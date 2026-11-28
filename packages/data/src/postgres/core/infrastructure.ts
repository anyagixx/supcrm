// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Bind the M-012 InfrastructureRepository and DirectoryLookupPort to the PostgreSQL infrastructure tables.
// SCOPE: Client systems (+delivery team), databases (+JSONB user credentials), servers (+account rows), services,
//        cloud accounts and mailboxes; plus counterparty/employee/client-employee lookups used by M-012.
//        Secret references remain opaque strings; no business validation is duplicated.
// DEPENDS: M-002 PgClient/PgExecutor and exact-value helpers; M-012 ports, records and canonical enum values.
// LINKS: docs/modules/M-061.xml; docs/modules/M-012.xml; docs/verification/V-M-061.xml
// END_MODULE_CONTRACT

// START_MODULE_MAP
// createInfrastructureRepository -> InfrastructureRepository over the six M-012 kinds
// createInfrastructureLookups -> DirectoryLookupPort (counterparty, employee, client employee)
// mapClientSystem/mapDatabase/mapServer/mapService/mapCloudAccount/mapMailbox -> exact record mapping
// teamRoleRows/readTeam/readServerAccounts -> child-row persistence for systems and servers
// SOURCE_KEY_KINDS -> kinds whose M-060 table declares source_code/source_uuid
// END_MODULE_MAP

// START_CHANGE_SUMMARY
// - Adapt all six M-012 kinds to client_systems/system_team_members, databases, servers/server_accounts,
//   services, cloud_accounts and mailboxes.
// - Preserve exact money (numeric text <-> string), integer max users, timestamptz instants and JSONB only for the
//   schema's dynamic payloads (database user credentials, server accounts, cloud rights and mailbox protocol config).
// - Keep M-012 `replace` boolean semantics: a missing row or stale version returns false instead of throwing.
// - Documented column gaps: services/cloud accounts/mailboxes have no source-code columns (their source keys cannot be
//   looked up), server_accounts has no client-employee label/active flag (active is derived from the validity dates),
//   and mailbox client ownership stays deferred to M-041.
// - Lookups are tenant-scoped; a mismatched tenant returns null/false without revealing existence.
// - Quote the reserved-word cloud_accounts.right column in SELECT/INSERT so PostgreSQL 16 parses the statements.
// END_CHANGE_SUMMARY

import {
  INFRASTRUCTURE_ENUM_VALUES,
} from "../../../../domain/src/infrastructure/index";
import type {
  ClientEmployeeReference,
  ClientReference,
  ClientSystemRecord,
  CloudAccountRecord,
  DatabaseLogRetention,
  DatabaseRecord,
  DatabaseUserCredential,
  DirectoryLookupPort,
  EmployeeReference,
  InfrastructureEntity,
  InfrastructureEntityKind,
  InfrastructureListFilter,
  InfrastructureRecordBase,
  InfrastructureRepository,
  InfrastructureSourceKey,
  MailboxImapConfig,
  MailboxProtocolConfig,
  MailboxRecord,
  MailboxSmtpConfig,
  SecretReference,
  ServerAccount,
  ServerOwnerKind,
  ServerRecord,
  ServerRight,
  ServiceRecord,
  SmtpAuthentication,
  SystemDeliveryTeam,
} from "../../../../domain/src/infrastructure/index";
import { formatDecimal } from "../../foundation/index";
import type { PgExecutor, PgRow } from "../../foundation/index";
import { PostgresCoreInputError } from "./errors";
import {
  type CoreConnection,
  type CoreRepositoryOptions,
  type ResolvedCoreOptions,
  applyVersionedUpdate,
  assertUuid,
  isUuid,
  optionalBoundedString,
  queryScoped,
  requireBoundedString,
  resolveCoreOptions,
  runScoped,
  tenantMatches,
  toBigInt,
  toBoolean,
  toJsonValue,
  toNullableDecimal,
  toNullableTimestamp,
  toTimestamp,
  toVersionNumber,
} from "./scope";

const SERVER_OWNER_KINDS: ReadonlySet<string> = new Set(INFRASTRUCTURE_ENUM_VALUES.serverOwner);
const SERVER_RIGHTS: ReadonlySet<string> = new Set(INFRASTRUCTURE_ENUM_VALUES.serverRight);
const LOG_RETENTIONS: ReadonlySet<string> = new Set(INFRASTRUCTURE_ENUM_VALUES.logRetention);
const SMTP_AUTHENTICATIONS: ReadonlySet<string> =
  new Set(INFRASTRUCTURE_ENUM_VALUES.smtpAuthentication);

const INFRASTRUCTURE_KINDS: readonly InfrastructureEntityKind[] = Object.freeze([
  "clientSystem",
  "database",
  "server",
  "service",
  "cloudAccount",
  "mailbox",
]);

const CLIENT_SYSTEM_COLUMNS = Object.freeze([
  "is_deleted",
  "deleted_at",
  "deleted_by",
  "client_id",
  "parent_id",
  "is_folder",
  "name",
  "description",
  "source_code",
  "source_uuid",
  "release_policy",
  "storage_location",
  "primary_database_id",
] as const);

const DATABASE_COLUMNS = Object.freeze([
  "is_deleted",
  "deleted_at",
  "deleted_by",
  "system_id",
  "client_id",
  "server_id",
  "name",
  "description",
  "source_code",
  "source_uuid",
  "database_path",
  "last_data_load_at",
  "production",
  "file_based",
  "server_name",
  "database_name_on_server",
  "web_publication_address",
  "log_retention",
  "users",
] as const);

const SERVER_COLUMNS = Object.freeze([
  "is_deleted",
  "deleted_at",
  "deleted_by",
  "name",
  "description",
  "source_code",
  "ip_address",
  "test",
  "administrator_id",
  "owner_kind",
  "cost",
  "max_users",
  "potential_revenue",
] as const);

const SERVICE_COLUMNS = Object.freeze([
  "is_deleted",
  "deleted_at",
  "deleted_by",
  "client_id",
  "name",
  "description",
  "address",
  "login",
  "password_ref",
  "administrator_id",
] as const);

const CLOUD_ACCOUNT_COLUMNS = Object.freeze([
  "is_deleted",
  "deleted_at",
  "deleted_by",
  "server_id",
  "client_id",
  "name",
  "description",
  "client_employee_label",
  "user_id",
  "login",
  "password_ref",
  "active",
  "right",
  "rights",
  "starts_at",
  "ends_at",
  "paid_by_other_account_id",
  "technical",
] as const);

const MAILBOX_COLUMNS = Object.freeze([
  "is_deleted",
  "deleted_at",
  "deleted_by",
  "name",
  "description",
  "email",
  "internet_mail_timeout",
  "imap",
  "pop3",
  "smtp",
] as const);

const SOURCE_KEY_KINDS: ReadonlySet<InfrastructureEntityKind> = new Set([
  "clientSystem",
  "database",
  "server",
]);

function requireKind(value: unknown): InfrastructureEntityKind {
  if (typeof value !== "string" || !INFRASTRUCTURE_KINDS.includes(value as InfrastructureEntityKind)) {
    throw new PostgresCoreInputError("The infrastructure entity kind is invalid.", { field: "kind" });
  }
  return value as InfrastructureEntityKind;
}

function optionalEnum<T extends string>(
  value: unknown,
  allowed: ReadonlySet<string>,
  field: string,
): T | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value !== "string" || !allowed.has(value)) {
    throw new PostgresCoreInputError("The database returned an unsupported enum value.", { field });
  }
  return value as T;
}

function optionalSecret(value: unknown, field: string): SecretReference | null {
  const text = optionalBoundedString(value, field, 256);
  return text === null ? null : (text as SecretReference);
}

function baseFields(row: PgRow, kind: InfrastructureEntityKind): InfrastructureRecordBase {
  const hasSourceCode = kind === "clientSystem" || kind === "database" || kind === "server";
  return Object.freeze({
    id: assertUuid(row.id, "id"),
    tenantId: assertUuid(row.tenant_id, "tenant_id"),
    kind,
    name: requireBoundedString(row.name, "name", 256),
    description: optionalBoundedString(row.description, "description", 1024),
    sourceCode: hasSourceCode ? optionalBoundedString(row.source_code, "source_code", 64) : null,
    sourceUuid: kind === "clientSystem" || kind === "database"
      ? optionalBoundedString(row.source_uuid, "source_uuid", 64)
      : null,
    version: toVersionNumber(row.version, "version"),
    createdAt: toTimestamp(row.created_at, "created_at"),
    updatedAt: toTimestamp(row.updated_at, "updated_at"),
    deletedAt: toNullableTimestamp(row.deleted_at, "deleted_at"),
    deletedBy: optionalBoundedString(row.deleted_by, "deleted_by", 64),
  });
}

const CLIENT_SYSTEM_SELECT = `SELECT id, tenant_id, version, created_at, updated_at,
         source_uuid, source_ref, human_number, is_deleted, deleted_at, deleted_by,
         client_id, parent_id, is_folder, name, description, source_code,
         release_policy, storage_location, primary_database_id
    FROM client_systems`;

const DATABASE_SELECT = `SELECT id, tenant_id, version, created_at, updated_at,
         source_uuid, source_ref, human_number, is_deleted, deleted_at, deleted_by,
         system_id, client_id, server_id, name, description, source_code, database_path,
         last_data_load_at, production, file_based, server_name, database_name_on_server,
         web_publication_address, log_retention, users
    FROM databases`;

const SERVER_SELECT = `SELECT id, tenant_id, version, created_at, updated_at,
         is_deleted, deleted_at, deleted_by, name, description, source_code, ip_address,
         test, administrator_id, owner_kind, cost, max_users, potential_revenue
    FROM servers`;

const SERVICE_SELECT = `SELECT id, tenant_id, version, created_at, updated_at,
         is_deleted, deleted_at, deleted_by, client_id, name, description, address,
         login, password_ref, administrator_id
    FROM services`;

const CLOUD_ACCOUNT_SELECT = `SELECT id, tenant_id, version, created_at, updated_at,
         is_deleted, deleted_at, deleted_by, server_id, client_id, name, description,
         client_employee_label, user_id, login, password_ref, active, "right", rights,
         starts_at, ends_at, paid_by_other_account_id, technical
    FROM cloud_accounts`;

const MAILBOX_SELECT = `SELECT id, tenant_id, version, created_at, updated_at,
         is_deleted, deleted_at, deleted_by, name, description, email,
         internet_mail_timeout, imap, pop3, smtp
    FROM mailboxes`;

type TeamRole =
  | "delivery_manager"
  | "programmer"
  | "analyst"
  | "initiator"
  | "curator"
  | "rfc_approval_manager"
  | "executor"
  | "manager_member";

async function readTeam(
  executor: PgExecutor,
  options: ResolvedCoreOptions,
  systemId: string,
): Promise<SystemDeliveryTeam & {
  readonly executorIds: readonly string[];
  readonly managerIds: readonly string[];
}> {
  const result = await queryScoped<PgRow>(
    executor,
    options,
    `SELECT employee_id, role FROM system_team_members
      WHERE tenant_id = $1 AND system_id = $2 ORDER BY role, employee_id`,
    [options.scope.tenantId, systemId],
  );
  const byRole = new Map<string, string[]>();
  for (const row of result.rows) {
    const role = requireBoundedString(row.role, "role", 64);
    const employeeId = assertUuid(row.employee_id, "employee_id");
    const list = byRole.get(role) ?? [];
    list.push(employeeId);
    byRole.set(role, list);
  }
  const single = (role: TeamRole): string | null => byRole.get(role)?.[0] ?? null;
  const managerId = single("delivery_manager");
  const programmerId = single("programmer");
  if (managerId === null || programmerId === null) {
    throw new PostgresCoreInputError("The stored delivery team is incomplete.", {
      field: "deliveryTeam",
    });
  }
  return Object.freeze({
    managerId,
    programmerId,
    analystId: single("analyst"),
    initiatorId: single("initiator"),
    curatorId: single("curator"),
    rfcApprovalManagerId: single("rfc_approval_manager"),
    executorIds: Object.freeze(byRole.get("executor") ?? []),
    managerIds: Object.freeze(byRole.get("manager_member") ?? []),
  });
}

async function writeTeam(
  executor: PgExecutor,
  options: ResolvedCoreOptions,
  system: ClientSystemRecord,
): Promise<void> {
  await executor.query(
    `DELETE FROM system_team_members WHERE tenant_id = $1 AND system_id = $2`,
    [options.scope.tenantId, system.id],
  );
  const entries: readonly (readonly [TeamRole, string])[] = [
    ["delivery_manager", system.deliveryTeam.managerId],
    ["programmer", system.deliveryTeam.programmerId],
    ...(system.deliveryTeam.analystId === null ? [] : [["analyst", system.deliveryTeam.analystId] as const]),
    ...(system.deliveryTeam.initiatorId === null ? [] : [["initiator", system.deliveryTeam.initiatorId] as const]),
    ...(system.deliveryTeam.curatorId === null ? [] : [["curator", system.deliveryTeam.curatorId] as const]),
    ...(system.deliveryTeam.rfcApprovalManagerId === null
      ? []
      : [["rfc_approval_manager", system.deliveryTeam.rfcApprovalManagerId] as const]),
    ...system.executorIds.map((id) => ["executor", id] as const),
    ...system.managerIds.map((id) => ["manager_member", id] as const),
  ];
  for (const [role, employeeId] of entries) {
    await executor.query(
      `INSERT INTO system_team_members (id, tenant_id, version, created_at, updated_at, system_id, employee_id, role)
       VALUES ($1, $2, 1, $3, $3, $4, $5, $6)`,
      [
        assertUuid(options.ids(), "systemTeamMember.id"),
        options.scope.tenantId,
        system.createdAt,
        system.id,
        assertUuid(employeeId, "team.employeeId"),
        role,
      ],
    );
  }
}

function mapClientSystem(
  row: PgRow,
  team: SystemDeliveryTeam & {
    readonly executorIds: readonly string[];
    readonly managerIds: readonly string[];
  },
): ClientSystemRecord {
  return Object.freeze({
    ...baseFields(row, "clientSystem"),
    kind: "clientSystem" as const,
    clientId: assertUuid(row.client_id, "client_id"),
    isFolder: toBoolean(row.is_folder, "is_folder"),
    parentId: isUuid(row.parent_id) ? row.parent_id : null,
    releasePolicy: toBoolean(row.release_policy, "release_policy"),
    storageLocation: requireBoundedString(row.storage_location, "storage_location", 512),
    deliveryTeam: Object.freeze({
      managerId: team.managerId,
      programmerId: team.programmerId,
      analystId: team.analystId,
      initiatorId: team.initiatorId,
      curatorId: team.curatorId,
      rfcApprovalManagerId: team.rfcApprovalManagerId,
    }),
    executorIds: team.executorIds,
    managerIds: team.managerIds,
    primaryDatabaseId: isUuid(row.primary_database_id) ? row.primary_database_id : null,
  });
}

function mapDatabaseUser(value: unknown, index: number): DatabaseUserCredential {
  if (value === null || typeof value !== "object") {
    throw new PostgresCoreInputError("A stored database user is invalid.", {
      field: `users[${String(index)}]`,
    });
  }
  const record = value as Record<string, unknown>;
  return Object.freeze({
    employeeId: assertUuid(record.employeeId, `users[${String(index)}].employeeId`),
    databaseLogin: optionalBoundedString(record.databaseLogin, "databaseLogin", 128),
    storageLogin: optionalBoundedString(record.storageLogin, "storageLogin", 128),
    databasePasswordRef: optionalSecret(record.databasePasswordRef, "databasePasswordRef"),
    storagePasswordRef: optionalSecret(record.storagePasswordRef, "storagePasswordRef"),
  });
}

function mapDatabaseUsers(value: unknown): readonly DatabaseUserCredential[] {
  const parsed = toJsonValue(value, "users");
  if (parsed === null) {
    return Object.freeze([]);
  }
  if (!Array.isArray(parsed)) {
    throw new PostgresCoreInputError("Stored database users are invalid.", { field: "users" });
  }
  return Object.freeze(parsed.map(mapDatabaseUser));
}

function databaseUsersJson(users: readonly DatabaseUserCredential[]): string {
  return JSON.stringify(
    users.map((user) => ({
      employeeId: user.employeeId,
      databaseLogin: user.databaseLogin,
      storageLogin: user.storageLogin,
      databasePasswordRef: user.databasePasswordRef,
      storagePasswordRef: user.storagePasswordRef,
    })),
  );
}

function mapDatabase(row: PgRow): DatabaseRecord {
  return Object.freeze({
    ...baseFields(row, "database"),
    kind: "database" as const,
    systemId: assertUuid(row.system_id, "system_id"),
    clientId: assertUuid(row.client_id, "client_id"),
    serverId: assertUuid(row.server_id, "server_id"),
    databasePath: optionalBoundedString(row.database_path, "database_path", 512),
    lastDataLoadAt: toNullableTimestamp(row.last_data_load_at, "last_data_load_at"),
    production: toBoolean(row.production, "production"),
    fileBased: toBoolean(row.file_based, "file_based"),
    serverName: optionalBoundedString(row.server_name, "server_name", 256),
    databaseNameOnServer: optionalBoundedString(
      row.database_name_on_server,
      "database_name_on_server",
      256,
    ),
    webPublicationAddress: optionalBoundedString(
      row.web_publication_address,
      "web_publication_address",
      512,
    ),
    logRetention: optionalEnum<DatabaseLogRetention>(
      row.log_retention,
      LOG_RETENTIONS,
      "log_retention",
    ),
    users: mapDatabaseUsers(row.users),
  });
}

function mapServerAccount(row: PgRow, now: string): ServerAccount {
  const startsAt = toNullableTimestamp(row.starts_at, "starts_at");
  const endsAt = toNullableTimestamp(row.ends_at, "ends_at");
  return Object.freeze({
    clientEmployeeLabel: null,
    userId: assertUuid(row.employee_id, "employee_id"),
    login: optionalBoundedString(row.login, "login", 128),
    passwordRef: optionalSecret(row.password_ref, "password_ref"),
    active: endsAt === null || endsAt > now,
    right: optionalEnum<ServerRight>(row.role, SERVER_RIGHTS, "role"),
    startsAt,
    endsAt,
  });
}

async function readServerAccounts(
  executor: PgExecutor,
  options: ResolvedCoreOptions,
  serverId: string,
  now: string,
): Promise<readonly ServerAccount[]> {
  const result = await queryScoped<PgRow>(
    executor,
    options,
    `SELECT employee_id, login, password_ref, role, starts_at, ends_at
       FROM server_accounts
      WHERE tenant_id = $1 AND server_id = $2
      ORDER BY login, employee_id`,
    [options.scope.tenantId, serverId],
  );
  return Object.freeze(result.rows.map((row) => mapServerAccount(row, now)));
}

function mapServer(
  row: PgRow,
  accounts: readonly ServerAccount[],
): ServerRecord {
  const cost = toNullableDecimal(row.cost, "cost");
  const potentialRevenue = toNullableDecimal(row.potential_revenue, "potential_revenue");
  const maxUsers = row.max_users === null || row.max_users === undefined
    ? null
    : String(toBigInt(row.max_users, "max_users"));
  return Object.freeze({
    ...baseFields(row, "server"),
    kind: "server" as const,
    ipAddress: requireBoundedString(row.ip_address, "ip_address", 128),
    test: toBoolean(row.test, "test"),
    administratorId: assertUuid(row.administrator_id, "administrator_id"),
    ownerKind: optionalEnum<ServerOwnerKind>(row.owner_kind, SERVER_OWNER_KINDS, "owner_kind"),
    cost: cost === null ? null : formatDecimal(cost),
    maxUsers,
    potentialRevenue: potentialRevenue === null ? null : formatDecimal(potentialRevenue),
    accounts,
  });
}

function mapService(row: PgRow): ServiceRecord {
  return Object.freeze({
    ...baseFields(row, "service"),
    kind: "service" as const,
    clientId: assertUuid(row.client_id, "client_id"),
    address: requireBoundedString(row.address, "address", 512),
    login: optionalBoundedString(row.login, "login", 128),
    passwordRef: optionalSecret(row.password_ref, "password_ref"),
    administratorId: isUuid(row.administrator_id) ? row.administrator_id : null,
  });
}

function readRights(value: unknown): readonly ServerRight[] {
  const parsed = toJsonValue(value, "rights");
  if (parsed === null) {
    return Object.freeze([]);
  }
  if (!Array.isArray(parsed)) {
    throw new PostgresCoreInputError("Stored cloud rights are invalid.", { field: "rights" });
  }
  return Object.freeze(
    parsed.map((entry) => {
      if (typeof entry !== "string" || !SERVER_RIGHTS.has(entry)) {
        throw new PostgresCoreInputError("A stored cloud right is invalid.", { field: "rights" });
      }
      return entry as ServerRight;
    }),
  );
}

function mapCloudAccount(row: PgRow): CloudAccountRecord {
  return Object.freeze({
    ...baseFields(row, "cloudAccount"),
    kind: "cloudAccount" as const,
    serverId: assertUuid(row.server_id, "server_id"),
    clientId: assertUuid(row.client_id, "client_id"),
    clientEmployeeLabel: optionalBoundedString(
      row.client_employee_label,
      "client_employee_label",
      256,
    ),
    userId: assertUuid(row.user_id, "user_id"),
    login: requireBoundedString(row.login, "login", 128),
    passwordRef: optionalSecret(row.password_ref, "password_ref"),
    active: toBoolean(row.active, "active"),
    right: optionalEnum<ServerRight>(row.right, SERVER_RIGHTS, "right"),
    rights: readRights(row.rights),
    startsAt: toTimestamp(row.starts_at, "starts_at"),
    endsAt: toNullableTimestamp(row.ends_at, "ends_at"),
    paidByOtherAccountId: isUuid(row.paid_by_other_account_id)
      ? row.paid_by_other_account_id
      : null,
    technical: toBoolean(row.technical, "technical"),
  });
}

function mapImap(value: unknown): MailboxImapConfig | null {
  const parsed = toJsonValue(value, "imap");
  if (parsed === null) {
    return null;
  }
  if (typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new PostgresCoreInputError("Stored IMAP configuration is invalid.", { field: "imap" });
  }
  const record = parsed as Record<string, unknown>;
  return Object.freeze({
    enabled: toBoolean(record.enabled, "imap.enabled"),
    ssl: toBoolean(record.ssl, "imap.ssl"),
    port: optionalBoundedString(record.port, "imap.port", 16),
    serverAddress: optionalBoundedString(record.serverAddress, "imap.serverAddress", 256),
    user: optionalBoundedString(record.user, "imap.user", 256),
    passwordRef: optionalSecret(record.passwordRef, "imap.passwordRef"),
    incomingFolder: optionalBoundedString(record.incomingFolder, "imap.incomingFolder", 256),
    outgoingFolder: optionalBoundedString(record.outgoingFolder, "imap.outgoingFolder", 256),
  });
}

function mapProtocol(value: unknown, field: string): MailboxProtocolConfig | null {
  const parsed = toJsonValue(value, field);
  if (parsed === null) {
    return null;
  }
  if (typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new PostgresCoreInputError("Stored mailbox protocol configuration is invalid.", { field });
  }
  const record = parsed as Record<string, unknown>;
  return Object.freeze({
    port: optionalBoundedString(record.port, `${field}.port`, 16),
    serverAddress: optionalBoundedString(record.serverAddress, `${field}.serverAddress`, 256),
    user: optionalBoundedString(record.user, `${field}.user`, 256),
    passwordRef: optionalSecret(record.passwordRef, `${field}.passwordRef`),
  });
}

function mapSmtp(value: unknown): MailboxSmtpConfig | null {
  const base = mapProtocol(value, "smtp");
  if (base === null) {
    return null;
  }
  const record = toJsonValue(value, "smtp") as Record<string, unknown>;
  return Object.freeze({
    ...base,
    authentication: optionalEnum<SmtpAuthentication>(
      record.authentication,
      SMTP_AUTHENTICATIONS,
      "smtp.authentication",
    ),
  });
}

function mapMailbox(row: PgRow): MailboxRecord {
  const timeout = row.internet_mail_timeout === null || row.internet_mail_timeout === undefined
    ? null
    : String(toBigInt(row.internet_mail_timeout, "internet_mail_timeout"));
  return Object.freeze({
    ...baseFields(row, "mailbox"),
    kind: "mailbox" as const,
    email: requireBoundedString(row.email, "email", 320),
    internetMailTimeout: timeout,
    imap: mapImap(row.imap),
    pop3: mapProtocol(row.pop3, "pop3"),
    smtp: mapSmtp(row.smtp),
  });
}

function isDeletedEntity(entity: InfrastructureEntity): boolean {
  return entity.deletedAt !== null;
}

function entityBaseValues(entity: InfrastructureEntity): Readonly<Record<string, unknown>> {
  return {
    is_deleted: isDeletedEntity(entity),
    deleted_at: entity.deletedAt,
    deleted_by: entity.deletedBy,
  };
}

function entityValues(entity: InfrastructureEntity): Readonly<Record<string, unknown>> {
  switch (entity.kind) {
    case "clientSystem":
      return {
        ...entityBaseValues(entity),
        client_id: entity.clientId,
        parent_id: entity.parentId,
        is_folder: entity.isFolder,
        name: entity.name,
        description: entity.description,
        source_code: entity.sourceCode,
        source_uuid: entity.sourceUuid,
        release_policy: entity.releasePolicy,
        storage_location: entity.storageLocation,
        primary_database_id: entity.primaryDatabaseId,
      };
    case "database":
      return {
        ...entityBaseValues(entity),
        system_id: entity.systemId,
        client_id: entity.clientId,
        server_id: entity.serverId,
        name: entity.name,
        description: entity.description,
        source_code: entity.sourceCode,
        source_uuid: entity.sourceUuid,
        database_path: entity.databasePath,
        last_data_load_at: entity.lastDataLoadAt,
        production: entity.production,
        file_based: entity.fileBased,
        server_name: entity.serverName,
        database_name_on_server: entity.databaseNameOnServer,
        web_publication_address: entity.webPublicationAddress,
        log_retention: entity.logRetention,
        users: databaseUsersJson(entity.users),
      };
    case "server":
      return {
        ...entityBaseValues(entity),
        name: entity.name,
        description: entity.description,
        source_code: entity.sourceCode,
        ip_address: entity.ipAddress,
        test: entity.test,
        administrator_id: entity.administratorId,
        owner_kind: entity.ownerKind,
        cost: entity.cost,
        max_users: entity.maxUsers === null ? null : BigInt(entity.maxUsers),
        potential_revenue: entity.potentialRevenue,
      };
    case "service":
      return {
        ...entityBaseValues(entity),
        client_id: entity.clientId,
        name: entity.name,
        description: entity.description,
        address: entity.address,
        login: entity.login,
        password_ref: entity.passwordRef,
        administrator_id: entity.administratorId,
      };
    case "cloudAccount":
      return {
        ...entityBaseValues(entity),
        server_id: entity.serverId,
        client_id: entity.clientId,
        name: entity.name,
        description: entity.description,
        client_employee_label: entity.clientEmployeeLabel,
        user_id: entity.userId,
        login: entity.login,
        password_ref: entity.passwordRef,
        active: entity.active,
        right: entity.right,
        rights: JSON.stringify(entity.rights),
        starts_at: entity.startsAt,
        ends_at: entity.endsAt,
        paid_by_other_account_id: entity.paidByOtherAccountId,
        technical: entity.technical,
      };
    case "mailbox":
      return {
        ...entityBaseValues(entity),
        name: entity.name,
        description: entity.description,
        email: entity.email,
        internet_mail_timeout: entity.internetMailTimeout === null
          ? null
          : BigInt(entity.internetMailTimeout),
        imap: entity.imap === null ? null : JSON.stringify(entity.imap),
        pop3: entity.pop3 === null ? null : JSON.stringify(entity.pop3),
        smtp: entity.smtp === null ? null : JSON.stringify(entity.smtp),
      };
  }
}

const ENTITY_TABLES: Readonly<Record<InfrastructureEntityKind, string>> = Object.freeze({
  clientSystem: "client_systems",
  database: "databases",
  server: "servers",
  service: "services",
  cloudAccount: "cloud_accounts",
  mailbox: "mailboxes",
});

const ENTITY_COLUMNS: Readonly<Record<InfrastructureEntityKind, readonly string[]>> = Object.freeze({
  clientSystem: CLIENT_SYSTEM_COLUMNS,
  database: DATABASE_COLUMNS,
  server: SERVER_COLUMNS,
  service: SERVICE_COLUMNS,
  cloudAccount: CLOUD_ACCOUNT_COLUMNS,
  mailbox: MAILBOX_COLUMNS,
});

function filterClause(
  kind: InfrastructureEntityKind,
  filter: InfrastructureListFilter | undefined,
  params: unknown[],
): string {
  if (filter === undefined) {
    return "";
  }
  const clauses: string[] = [];
  const add = (column: string, value: string | null | undefined): void => {
    if (value === undefined) {
      return;
    }
    params.push(value);
    clauses.push(`${column} = $${String(params.length)}`);
  };
  if (kind === "clientSystem" || kind === "database" || kind === "service" || kind === "cloudAccount") {
    add("client_id", filter.clientId);
  }
  if (kind === "database") {
    add("system_id", filter.systemId);
  }
  if (kind === "cloudAccount") {
    add("server_id", filter.serverId);
  }
  if (kind === "clientSystem") {
    add("primary_database_id", filter.primaryDatabaseId);
    if (filter.parentId !== undefined) {
      add("parent_id", filter.parentId);
    }
  }
  if (kind === "cloudAccount") {
    add("paid_by_other_account_id", filter.paidByOtherAccountId);
  }
  return clauses.length === 0 ? "" : ` AND ${clauses.join(" AND ")}`;
}

async function readEntity(
  executor: PgExecutor,
  options: ResolvedCoreOptions,
  kind: InfrastructureEntityKind,
  row: PgRow,
  now: string,
): Promise<InfrastructureEntity> {
  switch (kind) {
    case "clientSystem": {
      const id = assertUuid(row.id, "id");
      return mapClientSystem(row, await readTeam(executor, options, id));
    }
    case "database":
      return mapDatabase(row);
    case "server": {
      const id = assertUuid(row.id, "id");
      return mapServer(row, await readServerAccounts(executor, options, id, now));
    }
    case "service":
      return mapService(row);
    case "cloudAccount":
      return mapCloudAccount(row);
    case "mailbox":
      return mapMailbox(row);
  }
}

function selectFor(kind: InfrastructureEntityKind): string {
  switch (kind) {
    case "clientSystem":
      return CLIENT_SYSTEM_SELECT;
    case "database":
      return DATABASE_SELECT;
    case "server":
      return SERVER_SELECT;
    case "service":
      return SERVICE_SELECT;
    case "cloudAccount":
      return CLOUD_ACCOUNT_SELECT;
    case "mailbox":
      return MAILBOX_SELECT;
  }
}

// START_BLOCK_INFRASTRUCTURE_REPOSITORY
export function createInfrastructureRepository(
  connection: CoreConnection,
  options: CoreRepositoryOptions,
): InfrastructureRepository {
  const resolved = resolveCoreOptions(options);

  const repository: InfrastructureRepository = Object.freeze({
    find: async (
      kind: InfrastructureEntityKind,
      tenantId: string,
      id: string,
    ): Promise<InfrastructureEntity | null> => {
      const entityKind = requireKind(kind);
      if (!tenantMatches(resolved, tenantId)) {
        return null;
      }
      const recordId = assertUuid(id, "id");
      return runScoped(connection, resolved, "infrastructure", async (executor) => {
        const result = await queryScoped<PgRow>(
          executor,
          resolved,
          `${selectFor(entityKind)} WHERE tenant_id = $1 AND id = $2 AND is_deleted = false LIMIT 1`,
          [resolved.scope.tenantId, recordId],
        );
        const row = result.rows[0];
        if (row === undefined) {
          return null;
        }
        return readEntity(executor, resolved, entityKind, row, nowIso(resolved));
      });
    },

    findBySourceKey: async (
      kind: InfrastructureEntityKind,
      tenantId: string,
      key: InfrastructureSourceKey,
    ): Promise<InfrastructureEntity | null> => {
      const entityKind = requireKind(kind);
      if (!tenantMatches(resolved, tenantId) || !SOURCE_KEY_KINDS.has(entityKind)) {
        return null;
      }
      const sourceCode = optionalBoundedString(key?.sourceCode, "sourceCode", 64);
      const sourceUuid = optionalBoundedString(key?.sourceUuid, "sourceUuid", 64);
      // servers declares source_code only; a uuid-only lookup cannot be answered by that table.
      const effectiveUuid = entityKind === "server" ? null : sourceUuid;
      if (sourceCode === null && effectiveUuid === null) {
        return null;
      }
      return runScoped(connection, resolved, "infrastructure", async (executor) => {
        const params: unknown[] = [resolved.scope.tenantId];
        const clauses: string[] = [];
        if (sourceCode !== null) {
          params.push(sourceCode);
          clauses.push(`source_code = $${String(params.length)}`);
        }
        if (effectiveUuid !== null) {
          params.push(effectiveUuid);
          clauses.push(`source_uuid = $${String(params.length)}`);
        }
        const result = await queryScoped<PgRow>(
          executor,
          resolved,
          `${selectFor(entityKind)}
            WHERE tenant_id = $1 AND (${clauses.join(" OR ")}) AND is_deleted = false
            ORDER BY created_at, id LIMIT 2`,
          params,
        );
        const ids = new Set(result.rows.map((row) => assertUuid(row.id, "id")));
        if (ids.size > 1) {
          throw new PostgresCoreInputError("The source key matches more than one record.", {
            entity: entityKind,
            field: "sourceKey",
          });
        }
        const row = result.rows[0];
        if (row === undefined) {
          return null;
        }
        return readEntity(executor, resolved, entityKind, row, nowIso(resolved));
      });
    },

    list: async (
      kind: InfrastructureEntityKind,
      tenantId: string,
      filter?: InfrastructureListFilter,
    ): Promise<readonly InfrastructureEntity[]> => {
      const entityKind = requireKind(kind);
      if (!tenantMatches(resolved, tenantId)) {
        return Object.freeze([]);
      }
      const includeDeleted = filter?.includeDeleted ?? false;
      const params: unknown[] = [resolved.scope.tenantId];
      const filters = filterClause(entityKind, filter, params);
      const deletedClause = includeDeleted ? "" : " AND is_deleted = false";
      return runScoped(connection, resolved, "infrastructure", async (executor) => {
        const result = await queryScoped<PgRow>(
          executor,
          resolved,
          `${selectFor(entityKind)} WHERE tenant_id = $1${deletedClause}${filters} ORDER BY id`,
          params,
        );
        const entities: InfrastructureEntity[] = [];
        for (const row of result.rows) {
          entities.push(await readEntity(executor, resolved, entityKind, row, nowIso(resolved)));
        }
        return Object.freeze(entities);
      });
    },

    insert: async (entity: InfrastructureEntity): Promise<void> => {
      if (entity === null || typeof entity !== "object") {
        throw new PostgresCoreInputError("An infrastructure entity is required.", {
          field: "entity",
        });
      }
      const entityKind = requireKind(entity.kind);
      if (entity.tenantId !== resolved.scope.tenantId) {
        throw new PostgresCoreInputError("The entity belongs to a different tenant.", {
          entity: entityKind,
          field: "tenantId",
        });
      }
      await runScoped(connection, resolved, "infrastructure", async (executor) => {
        await insertEntityRow(executor, resolved, entity);
        await writeChildren(executor, resolved, entity);
      });
    },

    replace: async (
      entity: InfrastructureEntity,
      expectedVersion: number,
    ): Promise<boolean> => {
      if (entity === null || typeof entity !== "object") {
        throw new PostgresCoreInputError("An infrastructure entity is required.", {
          field: "entity",
        });
      }
      const entityKind = requireKind(entity.kind);
      if (entity.tenantId !== resolved.scope.tenantId) {
        return false;
      }
      if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 0) {
        return false;
      }
      if (entity.version !== expectedVersion + 1) {
        return false;
      }
      return runScoped(connection, resolved, "infrastructure", async (executor) => {
        const outcome = await applyVersionedUpdate(executor, {
          table: ENTITY_TABLES[entityKind],
          columns: ENTITY_COLUMNS[entityKind],
          options: resolved,
          id: entity.id,
          expectedVersion: BigInt(expectedVersion),
          values: entityValues(entity),
          entity: entityKind,
          missing: "false",
        });
        if (!outcome.updated) {
          return false;
        }
        await writeChildren(executor, resolved, entity);
        return true;
      });
    },
  });

  return repository;
}
// END_BLOCK_INFRASTRUCTURE_REPOSITORY

function nowIso(options: ResolvedCoreOptions): string {
  return toTimestamp(options.clock.now(), "now");
}

async function writeChildren(
  executor: PgExecutor,
  options: ResolvedCoreOptions,
  entity: InfrastructureEntity,
): Promise<void> {
  if (entity.kind === "clientSystem") {
    await writeTeam(executor, options, entity);
  }
  if (entity.kind === "server") {
    await executor.query(
      `DELETE FROM server_accounts WHERE tenant_id = $1 AND server_id = $2`,
      [options.scope.tenantId, entity.id],
    );
    for (const account of entity.accounts) {
      await executor.query(
        `INSERT INTO server_accounts
           (id, tenant_id, version, created_at, updated_at, server_id, login, password_ref, employee_id, role, starts_at, ends_at)
         VALUES ($1, $2, 1, $3, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [
          assertUuid(options.ids(), "serverAccount.id"),
          options.scope.tenantId,
          entity.createdAt,
          entity.id,
          account.login,
          account.passwordRef,
          account.userId,
          account.right,
          account.startsAt,
          account.endsAt,
        ],
      );
    }
  }
}

async function insertEntityRow(
  executor: PgExecutor,
  options: ResolvedCoreOptions,
  entity: InfrastructureEntity,
): Promise<void> {
  const tenantId = options.scope.tenantId;
  switch (entity.kind) {
    case "clientSystem":
      await queryScoped(
        executor,
        options,
        `INSERT INTO client_systems (
           id, tenant_id, version, created_at, updated_at, source_uuid, source_ref, human_number,
           is_deleted, deleted_at, deleted_by, client_id, parent_id, is_folder, name, description,
           source_code, release_policy, storage_location, primary_database_id
         ) VALUES (
           $1, $2, $3, $4, $5, $6, NULL, NULL,
           $7, $8, $9, $10, $11, $12, $13, $14,
           $15, $16, $17, $18
         )`,
        [
          assertUuid(entity.id, "id"),
          tenantId,
          BigInt(entity.version).toString(),
          entity.createdAt,
          entity.updatedAt,
          entity.sourceUuid,
          isDeletedEntity(entity),
          entity.deletedAt,
          entity.deletedBy,
          assertUuid(entity.clientId, "clientId"),
          entity.parentId,
          entity.isFolder,
          entity.name,
          entity.description,
          entity.sourceCode,
          entity.releasePolicy,
          entity.storageLocation,
          entity.primaryDatabaseId,
        ],
      );
      return;
    case "database":
      await queryScoped(
        executor,
        options,
        `INSERT INTO databases (
           id, tenant_id, version, created_at, updated_at, source_uuid, source_ref, human_number,
           is_deleted, deleted_at, deleted_by, system_id, client_id, server_id, name, description,
           source_code, database_path, last_data_load_at, production, file_based, server_name,
           database_name_on_server, web_publication_address, log_retention, users
         ) VALUES (
           $1, $2, $3, $4, $5, $6, NULL, NULL,
           $7, $8, $9, $10, $11, $12, $13, $14,
           $15, $16, $17, $18, $19, $20,
           $21, $22, $23, $24
         )`,
        [
          assertUuid(entity.id, "id"),
          tenantId,
          BigInt(entity.version).toString(),
          entity.createdAt,
          entity.updatedAt,
          entity.sourceUuid,
          isDeletedEntity(entity),
          entity.deletedAt,
          entity.deletedBy,
          assertUuid(entity.systemId, "systemId"),
          assertUuid(entity.clientId, "clientId"),
          assertUuid(entity.serverId, "serverId"),
          entity.name,
          entity.description,
          entity.sourceCode,
          entity.databasePath,
          entity.lastDataLoadAt,
          entity.production,
          entity.fileBased,
          entity.serverName,
          entity.databaseNameOnServer,
          entity.webPublicationAddress,
          entity.logRetention,
          databaseUsersJson(entity.users),
        ],
      );
      return;
    case "server":
      await queryScoped(
        executor,
        options,
        `INSERT INTO servers (
           id, tenant_id, version, created_at, updated_at,
           is_deleted, deleted_at, deleted_by, name, description, source_code, ip_address,
           test, administrator_id, owner_kind, cost, max_users, potential_revenue
         ) VALUES (
           $1, $2, $3, $4, $5,
           $6, $7, $8, $9, $10, $11, $12,
           $13, $14, $15, $16, $17, $18
         )`,
        [
          assertUuid(entity.id, "id"),
          tenantId,
          BigInt(entity.version).toString(),
          entity.createdAt,
          entity.updatedAt,
          isDeletedEntity(entity),
          entity.deletedAt,
          entity.deletedBy,
          entity.name,
          entity.description,
          entity.sourceCode,
          entity.ipAddress,
          entity.test,
          assertUuid(entity.administratorId, "administratorId"),
          entity.ownerKind,
          entity.cost,
          entity.maxUsers === null ? null : BigInt(entity.maxUsers),
          entity.potentialRevenue,
        ],
      );
      return;
    case "service":
      await queryScoped(
        executor,
        options,
        `INSERT INTO services (
           id, tenant_id, version, created_at, updated_at,
           is_deleted, deleted_at, deleted_by, client_id, name, description, address,
           login, password_ref, administrator_id
         ) VALUES (
           $1, $2, $3, $4, $5,
           $6, $7, $8, $9, $10, $11, $12,
           $13, $14, $15
         )`,
        [
          assertUuid(entity.id, "id"),
          tenantId,
          BigInt(entity.version).toString(),
          entity.createdAt,
          entity.updatedAt,
          isDeletedEntity(entity),
          entity.deletedAt,
          entity.deletedBy,
          assertUuid(entity.clientId, "clientId"),
          entity.name,
          entity.description,
          entity.address,
          entity.login,
          entity.passwordRef,
          entity.administratorId,
        ],
      );
      return;
    case "cloudAccount":
      await queryScoped(
        executor,
        options,
        `INSERT INTO cloud_accounts (
           id, tenant_id, version, created_at, updated_at,
           is_deleted, deleted_at, deleted_by, server_id, client_id, name, description,
           client_employee_label, user_id, login, password_ref, active, "right", rights,
           starts_at, ends_at, paid_by_other_account_id, technical
         ) VALUES (
           $1, $2, $3, $4, $5,
           $6, $7, $8, $9, $10, $11, $12,
           $13, $14, $15, $16, $17, $18, $19,
           $20, $21, $22, $23
         )`,
        [
          assertUuid(entity.id, "id"),
          tenantId,
          BigInt(entity.version).toString(),
          entity.createdAt,
          entity.updatedAt,
          isDeletedEntity(entity),
          entity.deletedAt,
          entity.deletedBy,
          assertUuid(entity.serverId, "serverId"),
          assertUuid(entity.clientId, "clientId"),
          entity.name,
          entity.description,
          entity.clientEmployeeLabel,
          assertUuid(entity.userId, "userId"),
          entity.login,
          entity.passwordRef,
          entity.active,
          entity.right,
          JSON.stringify(entity.rights),
          entity.startsAt,
          entity.endsAt,
          entity.paidByOtherAccountId,
          entity.technical,
        ],
      );
      return;
    case "mailbox":
      await queryScoped(
        executor,
        options,
        `INSERT INTO mailboxes (
           id, tenant_id, version, created_at, updated_at,
           is_deleted, deleted_at, deleted_by, name, description, email,
           internet_mail_timeout, imap, pop3, smtp
         ) VALUES (
           $1, $2, $3, $4, $5,
           $6, $7, $8, $9, $10, $11,
           $12, $13, $14, $15
         )`,
        [
          assertUuid(entity.id, "id"),
          tenantId,
          BigInt(entity.version).toString(),
          entity.createdAt,
          entity.updatedAt,
          isDeletedEntity(entity),
          entity.deletedAt,
          entity.deletedBy,
          entity.name,
          entity.description,
          entity.email,
          entity.internetMailTimeout === null ? null : BigInt(entity.internetMailTimeout),
          entity.imap === null ? null : JSON.stringify(entity.imap),
          entity.pop3 === null ? null : JSON.stringify(entity.pop3),
          entity.smtp === null ? null : JSON.stringify(entity.smtp),
        ],
      );
      return;
  }
}

// START_BLOCK_INFRASTRUCTURE_LOOKUPS
export function createInfrastructureLookups(
  connection: CoreConnection,
  options: CoreRepositoryOptions,
): DirectoryLookupPort {
  const resolved = resolveCoreOptions(options);
  return Object.freeze({
    findClient: async (tenantId: string, clientId: string): Promise<ClientReference | null> => {
      if (!tenantMatches(resolved, tenantId)) {
        return null;
      }
      const id = assertUuid(clientId, "clientId");
      return runScoped(connection, resolved, "counterparty", async (executor) => {
        const result = await queryScoped<PgRow>(
          executor,
          resolved,
          `SELECT id, tenant_id, name FROM counterparties
            WHERE tenant_id = $1 AND id = $2 AND is_deleted = false LIMIT 1`,
          [resolved.scope.tenantId, id],
        );
        const row = result.rows[0];
        if (row === undefined) {
          return null;
        }
        return Object.freeze({
          id: assertUuid(row.id, "id"),
          tenantId: assertUuid(row.tenant_id, "tenant_id"),
          name: requireBoundedString(row.name, "name", 256),
          active: true,
        });
      });
    },

    findEmployee: async (
      tenantId: string,
      employeeId: string,
    ): Promise<EmployeeReference | null> => {
      if (!tenantMatches(resolved, tenantId)) {
        return null;
      }
      const id = assertUuid(employeeId, "employeeId");
      return runScoped(connection, resolved, "employee", async (executor) => {
        const result = await queryScoped<PgRow>(
          executor,
          resolved,
          `SELECT id, tenant_id, employment_status FROM employees
            WHERE tenant_id = $1 AND id = $2 AND is_deleted = false LIMIT 1`,
          [resolved.scope.tenantId, id],
        );
        const row = result.rows[0];
        if (row === undefined) {
          return null;
        }
        return Object.freeze({
          id: assertUuid(row.id, "id"),
          tenantId: assertUuid(row.tenant_id, "tenant_id"),
          active: row.employment_status === "active",
        });
      });
    },

    findClientEmployee: async (
      tenantId: string,
      clientEmployeeId: string,
    ): Promise<ClientEmployeeReference | null> => {
      if (!tenantMatches(resolved, tenantId)) {
        return null;
      }
      const id = assertUuid(clientEmployeeId, "clientEmployeeId");
      return runScoped(connection, resolved, "clientEmployee", async (executor) => {
        const result = await queryScoped<PgRow>(
          executor,
          resolved,
          `SELECT id, tenant_id, counterparty_id FROM client_employees
            WHERE tenant_id = $1 AND id = $2 AND is_deleted = false LIMIT 1`,
          [resolved.scope.tenantId, id],
        );
        const row = result.rows[0];
        if (row === undefined) {
          return null;
        }
        return Object.freeze({
          id: assertUuid(row.id, "id"),
          tenantId: assertUuid(row.tenant_id, "tenant_id"),
          active: true,
          clientId: assertUuid(row.counterparty_id, "counterparty_id"),
        });
      });
    },
  });
}
// END_BLOCK_INFRASTRUCTURE_LOOKUPS
