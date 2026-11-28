// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Bind the M-010 client-directory repositories (counterparties, organizations, contacts, client employees) to PostgreSQL.
// SCOPE: Tenant-scoped reads, source-code lookups, versioned inserts/updates and organization contact-information rows.
//        Authorization, redaction and service composition stay in M-010; this module only persists and maps records.
// DEPENDS: M-002 PgClient/PgExecutor and exact-value helpers; M-010 repository ports and record shapes.
// LINKS: docs/modules/M-061.xml; docs/modules/M-010.xml; docs/verification/V-M-061.xml
// END_MODULE_CONTRACT

// START_MODULE_MAP
// createClientDirectoryRepositories -> frozen CounterpartyRepository/OrganizationRepository/ContactRepository/ClientEmployeeRepository set
// COUNTERPARTY_COLUMNS/... -> internal allowlists for versioned updates
// mapCounterparty/mapOrganization/mapContact/mapClientEmployee -> exact row mapping with deleted/audit columns
// readOrganizations/readContacts/readClientEmployees -> tenant-scoped listings
// writeContactInformation -> organization contact-information persistence
// ownerEmployeeId -> best-effort M-010 owner -> employees.id resolution (M-060 owner_id is an employee FK)
// END_MODULE_MAP

// START_CHANGE_SUMMARY
// - Adapt the four M-010 ports to counterparties/organizations/organization_contact_information/contacts/client_employees.
// - Keep listByTenant/listByCounterparty inclusive of soft-deleted rows (the M-010 services filter), while
//   source-code lookups and point reads stay tenant-scoped.
// - Persist every dump-derived column that the M-060 tables declare; fields without a column are documented deferrals:
//   counterparty owner identity (owner_id is an employees FK while M-010 uses the actor/user id), organization
//   contact country/region/city (the table stores one kind/value pair per row), and email/phone are round-tripped
//   through that value/kind pair.
// - Encode organization contact information as kind=kind|type and value=presentation|email|phone|city.
// - Versioned updates use direct parameterised SQL; a stale version raises POSTGRESCORE_VERSION_CONFLICT.
// END_CHANGE_SUMMARY

import type {
  ClientEmployee,
  ClientEmployeeRepository,
  ClientDirectoryRepositories,
  ExternalUserReferencePort,
  Contact,
  ContactRepository,
  Counterparty,
  CounterpartyRepository,
  Organization,
  OrganizationContactInformation,
  OrganizationRepository,
} from "../../clients/index";
import type { PgExecutor, PgRow } from "../../foundation/index";
import { PostgresCoreInputError, PostgresCorePolicyError } from "./errors";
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
  toNullableTimestamp,
  toTimestamp,
} from "./scope";

const COUNTERPARTY_COLUMNS = Object.freeze([
  "source_uuid",
  "source_ref",
  "is_deleted",
  "deleted_at",
  "deleted_by",
  "source_code",
  "source_number",
  "parent_id",
  "owner_id",
  "name",
  "full_name",
  "is_folder",
  "inn",
  "kpp",
  "ogrn",
  "okpo",
  "legal_address",
  "actual_address",
  "postal_address",
  "passport",
  "general_director",
  "position_ref",
  "bank_name",
  "bik",
  "settlement_account",
  "correspondent_account",
  "comment",
  "is_buyer",
  "is_supplier",
  "is_dealer",
] as const);

const ORGANIZATION_COLUMNS = Object.freeze([
  "counterparty_id",
  "source_code",
  "source_uuid",
  "prefix",
  "name",
  "full_name",
  "inn",
  "kpp",
  "ogrn",
  "general_director",
  "position_ref",
  "bank_name",
  "bik",
  "settlement_account",
  "correspondent_account",
  "is_deleted",
  "deleted_at",
  "deleted_by",
] as const);

const CONTACT_COLUMNS = Object.freeze([
  "counterparty_id",
  "last_name",
  "first_name",
  "middle_name",
  "phone",
  "mailbox_ref",
  "comment",
  "is_deleted",
  "deleted_at",
  "deleted_by",
] as const);

const CLIENT_EMPLOYEE_COLUMNS = Object.freeze([
  "counterparty_id",
  "contact_id",
  "user_id",
  "last_name",
  "first_name",
  "middle_name",
  "phone",
  "mobile_phone",
  "mailbox_ref",
  "position_ref",
  "is_deleted",
  "deleted_at",
  "deleted_by",
] as const);

const COUNTERPARTY_SELECT = `SELECT id, tenant_id, version, created_at, updated_at,
         source_uuid, source_ref, human_number, is_deleted, deleted_at, deleted_by,
         source_code, source_number, parent_id, owner_id, name, full_name, is_folder,
         inn, kpp, ogrn, okpo, legal_address, actual_address, postal_address, passport,
         general_director, position_ref, bank_name, bik, settlement_account,
         correspondent_account, comment, is_buyer, is_supplier, is_dealer
    FROM counterparties`;

const ORGANIZATION_SELECT = `SELECT id, tenant_id, counterparty_id, version, created_at, updated_at,
         source_uuid, source_ref, human_number, is_deleted, deleted_at, deleted_by,
         source_code, prefix, name, full_name, inn, kpp, ogrn, general_director,
         position_ref, bank_name, bik, settlement_account, correspondent_account
    FROM organizations`;

const CONTACT_SELECT = `SELECT id, tenant_id, counterparty_id, version, created_at, updated_at,
         is_deleted, deleted_at, deleted_by, last_name, first_name, middle_name,
         phone, mailbox_ref, comment
    FROM contacts`;

const CLIENT_EMPLOYEE_SELECT = `SELECT id, tenant_id, counterparty_id, version, created_at, updated_at,
         is_deleted, deleted_at, deleted_by, contact_id, user_id, last_name, first_name,
         middle_name, phone, mobile_phone, mailbox_ref, position_ref
    FROM client_employees`;

function mapCounterparty(row: PgRow): Counterparty {
  return Object.freeze({
    id: assertUuid(row.id, "id"),
    tenantId: assertUuid(row.tenant_id, "tenant_id"),
    version: toBigInt(row.version, "version"),
    sourceCode: optionalBoundedString(row.source_code, "source_code", 9) ?? "",
    sourceNumber: optionalBoundedString(row.source_number, "source_number", 64),
    sourceUuid: optionalBoundedString(row.source_uuid, "source_uuid", 64),
    parentId: isUuid(row.parent_id) ? row.parent_id : null,
    ownerId: isUuid(row.owner_id) ? row.owner_id : assertUuid(row.tenant_id, "tenant_id"),
    name: requireBoundedString(row.name, "name", 256),
    fullName: optionalBoundedString(row.full_name, "full_name", 512),
    isFolder: toBoolean(row.is_folder, "is_folder"),
    inn: optionalBoundedString(row.inn, "inn", 32),
    kpp: optionalBoundedString(row.kpp, "kpp", 32),
    ogrn: optionalBoundedString(row.ogrn, "ogrn", 32),
    okpo: optionalBoundedString(row.okpo, "okpo", 32),
    legalAddress: optionalBoundedString(row.legal_address, "legal_address", 512),
    actualAddress: optionalBoundedString(row.actual_address, "actual_address", 512),
    postalAddress: optionalBoundedString(row.postal_address, "postal_address", 512),
    passport: optionalBoundedString(row.passport, "passport", 256),
    generalDirector: optionalBoundedString(row.general_director, "general_director", 256),
    positionRef: optionalBoundedString(row.position_ref, "position_ref", 256),
    bankName: optionalBoundedString(row.bank_name, "bank_name", 256),
    bik: optionalBoundedString(row.bik, "bik", 32),
    settlementAccount: optionalBoundedString(row.settlement_account, "settlement_account", 64),
    correspondentAccount: optionalBoundedString(
      row.correspondent_account,
      "correspondent_account",
      64,
    ),
    comment: optionalBoundedString(row.comment, "comment", 1024),
    isBuyer: toBoolean(row.is_buyer, "is_buyer"),
    isSupplier: toBoolean(row.is_supplier, "is_supplier"),
    isDealer: toBoolean(row.is_dealer, "is_dealer"),
    isDeleted: toBoolean(row.is_deleted, "is_deleted"),
    deletedAt: toNullableTimestamp(row.deleted_at, "deleted_at"),
    deletedBy: optionalBoundedString(row.deleted_by, "deleted_by", 64),
    createdAt: toTimestamp(row.created_at, "created_at"),
    updatedAt: toTimestamp(row.updated_at, "updated_at"),
  });
}

function mapContactInformation(rows: readonly PgRow[]): readonly OrganizationContactInformation[] {
  return Object.freeze(
    rows.map((row) => {
      const kind = optionalBoundedString(row.kind, "kind", 64);
      const value = optionalBoundedString(row.value, "value", 512);
      return Object.freeze({
        type: kind,
        kind,
        presentation: value,
        country: null,
        region: null,
        city: null,
        email: kind === "email" ? value : null,
        phone: kind === "phone" ? value : null,
      });
    }),
  );
}

function mapOrganization(
  row: PgRow,
  contactInformation: readonly OrganizationContactInformation[],
): Organization {
  return Object.freeze({
    id: assertUuid(row.id, "id"),
    tenantId: assertUuid(row.tenant_id, "tenant_id"),
    counterpartyId: assertUuid(row.counterparty_id, "counterparty_id"),
    version: toBigInt(row.version, "version"),
    sourceCode: optionalBoundedString(row.source_code, "source_code", 64),
    sourceNumber: optionalBoundedString(row.source_ref, "source_ref", 64),
    sourceUuid: optionalBoundedString(row.source_uuid, "source_uuid", 64),
    prefix: optionalBoundedString(row.prefix, "prefix", 8),
    name: requireBoundedString(row.name, "name", 512),
    fullName: optionalBoundedString(row.full_name, "full_name", 512),
    inn: optionalBoundedString(row.inn, "inn", 32),
    kpp: optionalBoundedString(row.kpp, "kpp", 32),
    ogrn: optionalBoundedString(row.ogrn, "ogrn", 32),
    generalDirector: optionalBoundedString(row.general_director, "general_director", 256),
    positionRef: optionalBoundedString(row.position_ref, "position_ref", 256),
    bankName: optionalBoundedString(row.bank_name, "bank_name", 256),
    bik: optionalBoundedString(row.bik, "bik", 32),
    settlementAccount: optionalBoundedString(row.settlement_account, "settlement_account", 64),
    correspondentAccount: optionalBoundedString(
      row.correspondent_account,
      "correspondent_account",
      64,
    ),
    contactInformation,
    isDeleted: toBoolean(row.is_deleted, "is_deleted"),
    deletedAt: toNullableTimestamp(row.deleted_at, "deleted_at"),
    deletedBy: optionalBoundedString(row.deleted_by, "deleted_by", 64),
    createdAt: toTimestamp(row.created_at, "created_at"),
    updatedAt: toTimestamp(row.updated_at, "updated_at"),
  });
}

function mapContact(row: PgRow): Contact {
  return Object.freeze({
    id: assertUuid(row.id, "id"),
    tenantId: assertUuid(row.tenant_id, "tenant_id"),
    counterpartyId: assertUuid(row.counterparty_id, "counterparty_id"),
    version: toBigInt(row.version, "version"),
    lastName: requireBoundedString(row.last_name, "last_name", 256),
    firstName: requireBoundedString(row.first_name, "first_name", 256),
    middleName: optionalBoundedString(row.middle_name, "middle_name", 256),
    phone: optionalBoundedString(row.phone, "phone", 64),
    mailboxRef: optionalBoundedString(row.mailbox_ref, "mailbox_ref", 256),
    comment: optionalBoundedString(row.comment, "comment", 1024),
    isDeleted: toBoolean(row.is_deleted, "is_deleted"),
    deletedAt: toNullableTimestamp(row.deleted_at, "deleted_at"),
    deletedBy: optionalBoundedString(row.deleted_by, "deleted_by", 64),
    createdAt: toTimestamp(row.created_at, "created_at"),
    updatedAt: toTimestamp(row.updated_at, "updated_at"),
  });
}

function mapClientEmployee(row: PgRow): ClientEmployee {
  return Object.freeze({
    id: assertUuid(row.id, "id"),
    tenantId: assertUuid(row.tenant_id, "tenant_id"),
    counterpartyId: assertUuid(row.counterparty_id, "counterparty_id"),
    version: toBigInt(row.version, "version"),
    lastName: requireBoundedString(row.last_name, "last_name", 256),
    firstName: requireBoundedString(row.first_name, "first_name", 256),
    middleName: optionalBoundedString(row.middle_name, "middle_name", 256),
    phone: optionalBoundedString(row.phone, "phone", 64),
    mobilePhone: optionalBoundedString(row.mobile_phone, "mobile_phone", 64),
    mailboxRef: optionalBoundedString(row.mailbox_ref, "mailbox_ref", 256),
    positionRef: optionalBoundedString(row.position_ref, "position_ref", 256),
    contactId: isUuid(row.contact_id) ? row.contact_id : null,
    userId: isUuid(row.user_id) ? row.user_id : null,
    isDeleted: toBoolean(row.is_deleted, "is_deleted"),
    deletedAt: toNullableTimestamp(row.deleted_at, "deleted_at"),
    deletedBy: optionalBoundedString(row.deleted_by, "deleted_by", 64),
    createdAt: toTimestamp(row.created_at, "created_at"),
    updatedAt: toTimestamp(row.updated_at, "updated_at"),
  });
}

function organizationContactRows(
  organization: Organization,
): readonly (readonly [string, string, number])[] {
  return organization.contactInformation.map((info, index) => {
    const value = info.presentation ?? info.email ?? info.phone ?? info.city ??
      info.region ?? info.country ?? "";
    const kind = info.kind ?? info.type ??
      (info.email !== null ? "email" : info.phone !== null ? "phone" : "other");
    return [kind, value, index] as const;
  });
}

async function readContactInformation(
  executor: PgExecutor,
  options: ResolvedCoreOptions,
  organizationId: string,
): Promise<readonly OrganizationContactInformation[]> {
  const rows = await queryScoped<PgRow>(
    executor,
    options,
    `SELECT kind, value, label, is_primary, sort_order
       FROM organization_contact_information
      WHERE tenant_id = $1 AND organization_id = $2
      ORDER BY sort_order, id`,
    [options.scope.tenantId, organizationId],
  );
  return mapContactInformation(rows.rows);
}

async function replaceContactInformation(
  executor: PgExecutor,
  options: ResolvedCoreOptions,
  organization: Organization,
): Promise<void> {
  await executor.query(
    `DELETE FROM organization_contact_information WHERE tenant_id = $1 AND organization_id = $2`,
    [options.scope.tenantId, organization.id],
  );
  for (const [kind, value, order] of organizationContactRows(organization)) {
    await executor.query(
      `INSERT INTO organization_contact_information
         (id, tenant_id, version, created_at, updated_at, organization_id, kind, value, label, is_primary, sort_order)
       VALUES ($1, $2, 1, $3, $3, $4, $5, $6, NULL, false, $7)`,
      [
        assertUuid(options.ids(), "organizationContactInformation.id"),
        options.scope.tenantId,
        organization.createdAt,
        organization.id,
        kind,
        value,
        order,
      ],
    );
  }
}

function counterpartyValues(record: Counterparty): Readonly<Record<string, unknown>> {
  return {
    source_uuid: record.sourceUuid,
    source_ref: null,
    is_deleted: record.isDeleted,
    deleted_at: record.deletedAt,
    deleted_by: record.deletedBy,
    source_code: record.sourceCode,
    source_number: record.sourceNumber,
    parent_id: record.parentId,
    owner_id: null,
    name: record.name,
    full_name: record.fullName,
    is_folder: record.isFolder,
    inn: record.inn,
    kpp: record.kpp,
    ogrn: record.ogrn,
    okpo: record.okpo,
    legal_address: record.legalAddress,
    actual_address: record.actualAddress,
    postal_address: record.postalAddress,
    passport: record.passport,
    general_director: record.generalDirector,
    position_ref: record.positionRef,
    bank_name: record.bankName,
    bik: record.bik,
    settlement_account: record.settlementAccount,
    correspondent_account: record.correspondentAccount,
    comment: record.comment,
    is_buyer: record.isBuyer,
    is_supplier: record.isSupplier,
    is_dealer: record.isDealer,
  };
}

function organizationValues(record: Organization): Readonly<Record<string, unknown>> {
  return {
    counterparty_id: record.counterpartyId,
    source_code: record.sourceCode,
    source_uuid: record.sourceUuid,
    source_ref: record.sourceNumber,
    prefix: record.prefix,
    name: record.name,
    full_name: record.fullName,
    inn: record.inn,
    kpp: record.kpp,
    ogrn: record.ogrn,
    general_director: record.generalDirector,
    position_ref: record.positionRef,
    bank_name: record.bankName,
    bik: record.bik,
    settlement_account: record.settlementAccount,
    correspondent_account: record.correspondentAccount,
    is_deleted: record.isDeleted,
    deleted_at: record.deletedAt,
    deleted_by: record.deletedBy,
  };
}

function contactValues(record: Contact): Readonly<Record<string, unknown>> {
  return {
    counterparty_id: record.counterpartyId,
    last_name: record.lastName,
    first_name: record.firstName,
    middle_name: record.middleName,
    phone: record.phone,
    mailbox_ref: record.mailboxRef,
    comment: record.comment,
    is_deleted: record.isDeleted,
    deleted_at: record.deletedAt,
    deleted_by: record.deletedBy,
  };
}

function clientEmployeeValues(record: ClientEmployee): Readonly<Record<string, unknown>> {
  return {
    counterparty_id: record.counterpartyId,
    contact_id: record.contactId,
    user_id: record.userId,
    last_name: record.lastName,
    first_name: record.firstName,
    middle_name: record.middleName,
    phone: record.phone,
    mobile_phone: record.mobilePhone,
    mailbox_ref: record.mailboxRef,
    position_ref: record.positionRef,
    is_deleted: record.isDeleted,
    deleted_at: record.deletedAt,
    deleted_by: record.deletedBy,
  };
}

function assertRecordTenant(
  options: ResolvedCoreOptions,
  tenantId: unknown,
  entity: string,
): string {
  const value = assertUuid(tenantId, "tenantId");
  if (value !== options.scope.tenantId) {
    throw new PostgresCorePolicyError("The record belongs to a different tenant.", {
      entity,
      field: "tenantId",
    });
  }
  return value;
}

// START_BLOCK_CLIENT_DIRECTORY_REPOSITORIES
export function createClientDirectoryRepositories(
  connection: CoreConnection,
  options: CoreRepositoryOptions,
): ClientDirectoryRepositories {
  const resolved = resolveCoreOptions(options);

  const counterparties: CounterpartyRepository = Object.freeze({
    findById: async (id: string): Promise<Counterparty | null> => {
      const recordId = assertUuid(id, "id");
      return runScoped(connection, resolved, "counterparty", async (executor) => {
        const result = await queryScoped<PgRow>(
          executor,
          resolved,
          `${COUNTERPARTY_SELECT} WHERE tenant_id = $1 AND id = $2 LIMIT 1`,
          [resolved.scope.tenantId, recordId],
        );
        const row = result.rows[0];
        return row === undefined ? null : mapCounterparty(row);
      });
    },

    findBySourceCode: async (
      tenantId: string,
      sourceCode: string,
    ): Promise<Counterparty | null> => {
      if (!tenantMatches(resolved, tenantId)) {
        return null;
      }
      const code = requireBoundedString(sourceCode, "sourceCode", 9);
      return runScoped(connection, resolved, "counterparty", async (executor) => {
        const result = await queryScoped<PgRow>(
          executor,
          resolved,
          `${COUNTERPARTY_SELECT}
            WHERE tenant_id = $1 AND source_code = $2 AND is_deleted = false
            ORDER BY created_at, id LIMIT 1`,
          [resolved.scope.tenantId, code],
        );
        const row = result.rows[0];
        return row === undefined ? null : mapCounterparty(row);
      });
    },

    listByTenant: async (tenantId: string): Promise<readonly Counterparty[]> => {
      if (!tenantMatches(resolved, tenantId)) {
        return Object.freeze([]);
      }
      return runScoped(connection, resolved, "counterparty", async (executor) => {
        const result = await queryScoped<PgRow>(
          executor,
          resolved,
          `${COUNTERPARTY_SELECT} WHERE tenant_id = $1 ORDER BY source_code, name, id`,
          [resolved.scope.tenantId],
        );
        return Object.freeze(result.rows.map(mapCounterparty));
      });
    },

    listByParent: async (
      tenantId: string,
      parentId: string,
    ): Promise<readonly Counterparty[]> => {
      if (!tenantMatches(resolved, tenantId)) {
        return Object.freeze([]);
      }
      const parent = assertUuid(parentId, "parentId");
      return runScoped(connection, resolved, "counterparty", async (executor) => {
        const result = await queryScoped<PgRow>(
          executor,
          resolved,
          `${COUNTERPARTY_SELECT} WHERE tenant_id = $1 AND parent_id = $2 ORDER BY source_code, name, id`,
          [resolved.scope.tenantId, parent],
        );
        return Object.freeze(result.rows.map(mapCounterparty));
      });
    },

    insert: async (record: Counterparty): Promise<void> => {
      if (record === null || typeof record !== "object") {
        throw new PostgresCoreInputError("A counterparty record is required.", { field: "record" });
      }
      const tenantId = assertRecordTenant(resolved, record.tenantId, "counterparty");
      const id = assertUuid(record.id, "id");
      const version = toBigInt(record.version, "version");
      await runScoped(connection, resolved, "counterparty", async (executor) => {
        await queryScoped(
          executor,
          resolved,
          `INSERT INTO counterparties (
             id, tenant_id, version, created_at, updated_at, source_uuid, source_ref, human_number,
             is_deleted, deleted_at, deleted_by, source_code, source_number, parent_id, owner_id,
             name, full_name, is_folder, inn, kpp, ogrn, okpo, legal_address, actual_address,
             postal_address, passport, general_director, position_ref, bank_name, bik,
             settlement_account, correspondent_account, comment, is_buyer, is_supplier, is_dealer
           ) VALUES (
             $1, $2, $3, $4, $5, $6, NULL, NULL,
             $7, $8, $9, $10, $11, $12, NULL,
             $13, $14, $15, $16, $17, $18, $19, $20, $21,
             $22, $23, $24, $25, $26, $27,
             $28, $29, $30, $31, $32, $33
           )`,
          [
            id,
            tenantId,
            version.toString(),
            record.createdAt,
            record.updatedAt,
            record.sourceUuid,
            record.isDeleted,
            record.deletedAt,
            record.deletedBy,
            record.sourceCode,
            record.sourceNumber,
            record.parentId,
            record.name,
            record.fullName,
            record.isFolder,
            record.inn,
            record.kpp,
            record.ogrn,
            record.okpo,
            record.legalAddress,
            record.actualAddress,
            record.postalAddress,
            record.passport,
            record.generalDirector,
            record.positionRef,
            record.bankName,
            record.bik,
            record.settlementAccount,
            record.correspondentAccount,
            record.comment,
            record.isBuyer,
            record.isSupplier,
            record.isDealer,
          ],
        );
      });
    },

    save: async (record: Counterparty, expectedVersion: bigint): Promise<void> => {
      if (record === null || typeof record !== "object") {
        throw new PostgresCoreInputError("A counterparty record is required.", { field: "record" });
      }
      assertRecordTenant(resolved, record.tenantId, "counterparty");
      await runScoped(connection, resolved, "counterparty", async (executor) => {
        await applyVersionedUpdate(executor, {
          table: "counterparties",
          columns: COUNTERPARTY_COLUMNS,
          options: resolved,
          id: record.id,
          expectedVersion: toBigInt(expectedVersion, "expectedVersion"),
          values: counterpartyValues(record),
          entity: "counterparty",
          missing: "throw",
        });

      });
    },
  });

  const organizations: OrganizationRepository = Object.freeze({
    findById: async (id: string): Promise<Organization | null> => {
      const recordId = assertUuid(id, "id");
      return runScoped(connection, resolved, "organization", async (executor) => {
        const result = await queryScoped<PgRow>(
          executor,
          resolved,
          `${ORGANIZATION_SELECT} WHERE tenant_id = $1 AND id = $2 LIMIT 1`,
          [resolved.scope.tenantId, recordId],
        );
        const row = result.rows[0];
        if (row === undefined) {
          return null;
        }
        return mapOrganization(row, await readContactInformation(executor, resolved, recordId));
      });
    },

    findBySourceCode: async (
      tenantId: string,
      sourceCode: string,
    ): Promise<Organization | null> => {
      if (!tenantMatches(resolved, tenantId)) {
        return null;
      }
      const code = requireBoundedString(sourceCode, "sourceCode", 64);
      return runScoped(connection, resolved, "organization", async (executor) => {
        const result = await queryScoped<PgRow>(
          executor,
          resolved,
          `${ORGANIZATION_SELECT}
            WHERE tenant_id = $1 AND source_code = $2 AND is_deleted = false
            ORDER BY created_at, id LIMIT 1`,
          [resolved.scope.tenantId, code],
        );
        const row = result.rows[0];
        if (row === undefined) {
          return null;
        }
        const id = assertUuid(row.id, "id");
        return mapOrganization(row, await readContactInformation(executor, resolved, id));
      });
    },

    listByCounterparty: async (
      counterpartyId: string,
    ): Promise<readonly Organization[]> => {
      const parentId = assertUuid(counterpartyId, "counterpartyId");
      return runScoped(connection, resolved, "organization", async (executor) => {
        const result = await queryScoped<PgRow>(
          executor,
          resolved,
          `${ORGANIZATION_SELECT}
            WHERE tenant_id = $1 AND counterparty_id = $2
            ORDER BY source_code, name, id`,
          [resolved.scope.tenantId, parentId],
        );
        const organizations: Organization[] = [];
        for (const row of result.rows) {
          const id = assertUuid(row.id, "id");
          organizations.push(
            mapOrganization(row, await readContactInformation(executor, resolved, id)),
          );
        }
        return Object.freeze(organizations);
      });
    },

    insert: async (record: Organization): Promise<void> => {
      if (record === null || typeof record !== "object") {
        throw new PostgresCoreInputError("An organization record is required.", { field: "record" });
      }
      const tenantId = assertRecordTenant(resolved, record.tenantId, "organization");
      await runScoped(connection, resolved, "organization", async (executor) => {
        await queryScoped(
          executor,
          resolved,
          `INSERT INTO organizations (
             id, tenant_id, version, created_at, updated_at, source_uuid, source_ref, human_number,
             is_deleted, deleted_at, deleted_by, counterparty_id, source_code, prefix, name,
             full_name, inn, kpp, ogrn, general_director, position_ref, bank_name, bik,
             settlement_account, correspondent_account
           ) VALUES (
             $1, $2, $3, $4, $5, $6, $7, NULL,
             $8, $9, $10, $11, $12, $13, $14,
             $15, $16, $17, $18, $19, $20, $21, $22,
             $23, $24
           )`,
          [
            assertUuid(record.id, "id"),
            tenantId,
            toBigInt(record.version, "version").toString(),
            record.createdAt,
            record.updatedAt,
            record.sourceUuid,
            record.sourceNumber,
            record.isDeleted,
            record.deletedAt,
            record.deletedBy,
            assertUuid(record.counterpartyId, "counterpartyId"),
            record.sourceCode,
            record.prefix,
            record.name,
            record.fullName,
            record.inn,
            record.kpp,
            record.ogrn,
            record.generalDirector,
            record.positionRef,
            record.bankName,
            record.bik,
            record.settlementAccount,
            record.correspondentAccount,
          ],
        );
        await replaceContactInformation(executor, resolved, record);
      });
    },

    save: async (record: Organization, expectedVersion: bigint): Promise<void> => {
      if (record === null || typeof record !== "object") {
        throw new PostgresCoreInputError("An organization record is required.", { field: "record" });
      }
      assertRecordTenant(resolved, record.tenantId, "organization");
      await runScoped(connection, resolved, "organization", async (executor) => {
        await applyVersionedUpdate(executor, {
          table: "organizations",
          columns: ORGANIZATION_COLUMNS,
          options: resolved,
          id: record.id,
          expectedVersion: toBigInt(expectedVersion, "expectedVersion"),
          values: organizationValues(record),
          entity: "organization",
          missing: "throw",
        });

        await replaceContactInformation(executor, resolved, record);
      });
    },
  });

  const contacts: ContactRepository = Object.freeze({
    findById: async (id: string): Promise<Contact | null> => {
      const recordId = assertUuid(id, "id");
      return runScoped(connection, resolved, "contact", async (executor) => {
        const result = await queryScoped<PgRow>(
          executor,
          resolved,
          `${CONTACT_SELECT} WHERE tenant_id = $1 AND id = $2 LIMIT 1`,
          [resolved.scope.tenantId, recordId],
        );
        const row = result.rows[0];
        return row === undefined ? null : mapContact(row);
      });
    },

    listByCounterparty: async (counterpartyId: string): Promise<readonly Contact[]> => {
      const parentId = assertUuid(counterpartyId, "counterpartyId");
      return runScoped(connection, resolved, "contact", async (executor) => {
        const result = await queryScoped<PgRow>(
          executor,
          resolved,
          `${CONTACT_SELECT}
            WHERE tenant_id = $1 AND counterparty_id = $2
            ORDER BY last_name, first_name, id`,
          [resolved.scope.tenantId, parentId],
        );
        return Object.freeze(result.rows.map(mapContact));
      });
    },

    insert: async (record: Contact): Promise<void> => {
      if (record === null || typeof record !== "object") {
        throw new PostgresCoreInputError("A contact record is required.", { field: "record" });
      }
      const tenantId = assertRecordTenant(resolved, record.tenantId, "contact");
      await runScoped(connection, resolved, "contact", async (executor) => {
        await queryScoped(
          executor,
          resolved,
          `INSERT INTO contacts (
             id, tenant_id, version, created_at, updated_at, source_uuid, source_ref, human_number,
             is_deleted, deleted_at, deleted_by, counterparty_id, last_name, first_name,
             middle_name, phone, mailbox_ref, comment
           ) VALUES (
             $1, $2, $3, $4, $5, NULL, NULL, NULL,
             $6, $7, $8, $9, $10, $11, $12, $13, $14, $15
           )`,
          [
            assertUuid(record.id, "id"),
            tenantId,
            toBigInt(record.version, "version").toString(),
            record.createdAt,
            record.updatedAt,
            record.isDeleted,
            record.deletedAt,
            record.deletedBy,
            assertUuid(record.counterpartyId, "counterpartyId"),
            record.lastName,
            record.firstName,
            record.middleName,
            record.phone,
            record.mailboxRef,
            record.comment,
          ],
        );
      });
    },

    save: async (record: Contact, expectedVersion: bigint): Promise<void> => {
      if (record === null || typeof record !== "object") {
        throw new PostgresCoreInputError("A contact record is required.", { field: "record" });
      }
      assertRecordTenant(resolved, record.tenantId, "contact");
      await runScoped(connection, resolved, "contact", async (executor) => {
        await applyVersionedUpdate(executor, {
          table: "contacts",
          columns: CONTACT_COLUMNS,
          options: resolved,
          id: record.id,
          expectedVersion: toBigInt(expectedVersion, "expectedVersion"),
          values: contactValues(record),
          entity: "contact",
          missing: "throw",
        });

      });
    },
  });

  const clientEmployees: ClientEmployeeRepository = Object.freeze({
    findById: async (id: string): Promise<ClientEmployee | null> => {
      const recordId = assertUuid(id, "id");
      return runScoped(connection, resolved, "clientEmployee", async (executor) => {
        const result = await queryScoped<PgRow>(
          executor,
          resolved,
          `${CLIENT_EMPLOYEE_SELECT} WHERE tenant_id = $1 AND id = $2 LIMIT 1`,
          [resolved.scope.tenantId, recordId],
        );
        const row = result.rows[0];
        return row === undefined ? null : mapClientEmployee(row);
      });
    },

    listByCounterparty: async (
      counterpartyId: string,
    ): Promise<readonly ClientEmployee[]> => {
      const parentId = assertUuid(counterpartyId, "counterpartyId");
      return runScoped(connection, resolved, "clientEmployee", async (executor) => {
        const result = await queryScoped<PgRow>(
          executor,
          resolved,
          `${CLIENT_EMPLOYEE_SELECT}
            WHERE tenant_id = $1 AND counterparty_id = $2
            ORDER BY last_name, first_name, id`,
          [resolved.scope.tenantId, parentId],
        );
        return Object.freeze(result.rows.map(mapClientEmployee));
      });
    },

    insert: async (record: ClientEmployee): Promise<void> => {
      if (record === null || typeof record !== "object") {
        throw new PostgresCoreInputError("A client employee record is required.", {
          field: "record",
        });
      }
      const tenantId = assertRecordTenant(resolved, record.tenantId, "clientEmployee");
      await runScoped(connection, resolved, "clientEmployee", async (executor) => {
        await queryScoped(
          executor,
          resolved,
          `INSERT INTO client_employees (
             id, tenant_id, version, created_at, updated_at, source_uuid, source_ref, human_number,
             is_deleted, deleted_at, deleted_by, counterparty_id, contact_id, user_id, last_name,
             first_name, middle_name, phone, mobile_phone, mailbox_ref, position_ref
           ) VALUES (
             $1, $2, $3, $4, $5, NULL, NULL, NULL,
             $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18
           )`,
          [
            assertUuid(record.id, "id"),
            tenantId,
            toBigInt(record.version, "version").toString(),
            record.createdAt,
            record.updatedAt,
            record.isDeleted,
            record.deletedAt,
            record.deletedBy,
            assertUuid(record.counterpartyId, "counterpartyId"),
            record.contactId,
            record.userId,
            record.lastName,
            record.firstName,
            record.middleName,
            record.phone,
            record.mobilePhone,
            record.mailboxRef,
            record.positionRef,
          ],
        );
      });
    },

    save: async (record: ClientEmployee, expectedVersion: bigint): Promise<void> => {
      if (record === null || typeof record !== "object") {
        throw new PostgresCoreInputError("A client employee record is required.", {
          field: "record",
        });
      }
      assertRecordTenant(resolved, record.tenantId, "clientEmployee");
      await runScoped(connection, resolved, "clientEmployee", async (executor) => {
        await applyVersionedUpdate(executor, {
          table: "client_employees",
          columns: CLIENT_EMPLOYEE_COLUMNS,
          options: resolved,
          id: record.id,
          expectedVersion: toBigInt(expectedVersion, "expectedVersion"),
          values: clientEmployeeValues(record),
          entity: "clientEmployee",
          missing: "throw",
        });

      });
    },
  });

  return Object.freeze({ counterparties, organizations, contacts, clientEmployees });
}
// END_BLOCK_CLIENT_DIRECTORY_REPOSITORIES


// START_BLOCK_EXTERNAL_USER_REFERENCE
/** M-010 external-user existence check: a live client employee of the same counterparty and tenant. */
export function createExternalUserReferencePort(
  connection: CoreConnection,
  options: CoreRepositoryOptions,
): ExternalUserReferencePort {
  const resolved = resolveCoreOptions(options);
  return Object.freeze({
    exists: async (input: {
      readonly tenantId: string;
      readonly counterpartyId: string;
      readonly userId: string;
    }): Promise<boolean> => {
      if (input === null || typeof input !== "object") {
        throw new PostgresCoreInputError("An external user query is required.", {
          field: "query",
        });
      }
      if (!tenantMatches(resolved, input.tenantId)) {
        return false;
      }
      const counterpartyId = assertUuid(input.counterpartyId, "counterpartyId");
      const userId = assertUuid(input.userId, "userId");
      return runScoped(connection, resolved, "clientEmployee", async (executor) => {
        const result = await queryScoped<PgRow>(
          executor,
          resolved,
          `SELECT id FROM client_employees
            WHERE tenant_id = $1 AND counterparty_id = $2 AND user_id = $3
              AND is_deleted = false
            LIMIT 1`,
          [resolved.scope.tenantId, counterpartyId, userId],
        );
        return result.rows.length > 0;
      });
    },
  });
}
// END_BLOCK_EXTERNAL_USER_REFERENCE

