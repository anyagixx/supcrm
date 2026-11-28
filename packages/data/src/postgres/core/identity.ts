// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Bind the M-003 IdentityRepository ports (users, roles, grants, sessions, resource lookup) to PostgreSQL.
// SCOPE: findUserByLogin/findUserById, findResource, hashed-session create/rotate/revoke, and updateUserAccess with
//        atomic session revocation. No authentication logic, password verification or policy evaluation is duplicated.
// DEPENDS: M-002 PgClient/PgExecutor/clock/ids/logger; M-003 IdentityRepository and its canonical role/scope vocabulary.
// LINKS: docs/modules/M-061.xml; docs/modules/M-003.xml; docs/verification/V-M-061.xml
// END_MODULE_CONTRACT

// START_MODULE_MAP
// createIdentityRepositories -> frozen IdentityRepository adapter over the bound tenant
// readUser/readRoles/readPermissions/readAssignments -> tenant-scoped identity reads
// mapUserRow -> IdentityUserRecord with canonical role/permission filtering
// findResource -> authoritative M-003 resources (task, project, user, payroll, rate) with employee->actor resolution
// createSession/rotateSession/revokeSession -> hashed session persistence with atomic rotation
// updateUserAccess -> access-version increment, grant rewrite and live-session revocation in one unit
// END_MODULE_MAP

// START_CHANGE_SUMMARY
// - Adapt M-003 to identity_users/identity_roles/identity_user_roles/identity_grants/identity_sessions and
//   project_user_assignments without changing the port.
// - Scope every statement by the repository tenant and disambiguate cross-tenant reads as not-found.
// - Store only hashes supplied by M-003; rotation revokes the current hash and inserts the replacement atomically.
// - Preserve the canonical 13-permission vocabulary and fail closed on unknown stored roles/permissions.
// - Encode the assignment scope list in project_user_assignments.scope (one row per project/user is the M-060 shape);
//   scopes are comma-separated, and an empty list is stored as an empty string so membership survives.
// - Resolve task/project/payroll employee references to identity user ids through employees.user_id so policy
//   comparisons use actor ids; unresolved references fall back to the employee id.
// - Resource employer ids follow the deployment resolver: tenant for internal, counterparty for client portals.
// END_CHANGE_SUMMARY

import {
  CLIENT_IDENTITY_ROLES,
  IDENTITY_PERMISSIONS,
  INTERNAL_IDENTITY_ROLES,
  PROJECT_SCOPES,
} from "../../../../domain/src/identity/index";
import type {
  AuthorizationResource,
  AuthorizationResourceKind,
  AuthorizationResourceRef,
  IdentityPermission,
  IdentityRepository,
  IdentityRole,
  IdentityUserKind,
  IdentityUserRecord,
  ProjectAssignment,
  ProjectScope,
  SessionCreation,
  SessionRotation,
  SessionRevocation,
  StoredIdentitySession,
  UserAccessUpdate,
} from "../../../../domain/src/identity/index";
import type { PgExecutor, PgRow } from "../../foundation/index";
import {
  PostgresCoreInputError,
  PostgresCoreNotFoundError,
} from "./errors";
import {
  type CoreConnection,
  type CoreRepositoryOptions,
  type ResolvedCoreOptions,
  assertUuid,
  isUuid,
  optionalBoundedString,
  queryScoped,
  requireBoundedString,
  resolveCoreOptions,
  runScoped,
  toBigInt,
  toBoolean,
  toNullableTimestamp,
  toTimestamp,
  toStringValue,
} from "./scope";

const INTERNAL_ROLE_SET: ReadonlySet<string> = new Set(INTERNAL_IDENTITY_ROLES);
const CLIENT_ROLE_SET: ReadonlySet<string> = new Set(CLIENT_IDENTITY_ROLES);
const PERMISSION_SET: ReadonlySet<string> = new Set(IDENTITY_PERMISSIONS);
const PROJECT_SCOPE_SET: ReadonlySet<string> = new Set(PROJECT_SCOPES);
const TOKEN_HASH_PATTERN = /^[a-f0-9]{64}$/;

const USER_COLUMNS =
  "id, tenant_id, kind, employer_id, login, password_hash, disabled, access_version";

function requireUserKind(value: unknown): IdentityUserKind {
  if (value !== "internal" && value !== "client") {
    throw new PostgresCoreInputError("The identity user kind is invalid.", { field: "kind" });
  }
  return value;
}

function requireResourceKind(value: unknown): AuthorizationResourceKind {
  if (
    value !== "task" &&
    value !== "project" &&
    value !== "user" &&
    value !== "payroll" &&
    value !== "rate"
  ) {
    throw new PostgresCoreInputError("The authorization resource kind is invalid.", {
      field: "kind",
    });
  }
  return value;
}

function requirePermission(value: unknown): IdentityPermission {
  if (typeof value !== "string" || !PERMISSION_SET.has(value)) {
    throw new PostgresCoreInputError("A stored permission is outside the canonical set.", {
      field: "permission",
    });
  }
  return value as IdentityPermission;
}

function requireRole(value: unknown, kind: IdentityUserKind): IdentityRole {
  const allowed = kind === "internal" ? INTERNAL_ROLE_SET : CLIENT_ROLE_SET;
  if (typeof value !== "string" || !allowed.has(value)) {
    throw new PostgresCoreInputError("A stored role is outside the canonical set.", {
      field: "role",
    });
  }
  return value as IdentityRole;
}

function requireProjectScope(value: unknown): ProjectScope {
  if (typeof value !== "string" || !PROJECT_SCOPE_SET.has(value)) {
    throw new PostgresCoreInputError("A project scope is outside the canonical set.", {
      field: "scope",
    });
  }
  return value as ProjectScope;
}

function readScopes(value: unknown): readonly ProjectScope[] {
  if (typeof value !== "string") {
    throw new PostgresCoreInputError("A stored project scope is invalid.", { field: "scope" });
  }
  if (value.length === 0) {
    return Object.freeze([]);
  }
  return Object.freeze(value.split(",").filter((entry) => entry.length > 0).map(requireProjectScope));
}

function encodeScopes(scopes: readonly ProjectScope[]): string {
  return scopes.join(",");
}

async function readRoles(
  executor: PgExecutor,
  options: ResolvedCoreOptions,
  userId: string,
  kind: IdentityUserKind,
): Promise<readonly IdentityRole[]> {
  const result = await queryScoped<PgRow>(
    executor,
    options,
    `SELECT r.code AS code
       FROM identity_user_roles ur
       JOIN identity_roles r ON r.id = ur.role_id AND r.tenant_id = ur.tenant_id
      WHERE ur.tenant_id = $1 AND ur.user_id = $2
      ORDER BY r.code`,
    [options.scope.tenantId, userId],
  );
  const roles: IdentityRole[] = [];
  for (const row of result.rows) {
    roles.push(requireRole(row.code, kind));
  }
  return Object.freeze(roles);
}

async function readPermissions(
  executor: PgExecutor,
  options: ResolvedCoreOptions,
  userId: string,
): Promise<readonly IdentityPermission[]> {
  const result = await queryScoped<PgRow>(
    executor,
    options,
    `SELECT permission
       FROM identity_grants
      WHERE tenant_id = $1 AND subject_kind = 'user' AND subject_id = $2 AND effect = 'allow'
      ORDER BY permission`,
    [options.scope.tenantId, userId],
  );
  const permissions: IdentityPermission[] = [];
  for (const row of result.rows) {
    permissions.push(requirePermission(row.permission));
  }
  return Object.freeze(permissions);
}

async function readAssignments(
  executor: PgExecutor,
  options: ResolvedCoreOptions,
  userId: string,
): Promise<readonly ProjectAssignment[]> {
  const result = await queryScoped<PgRow>(
    executor,
    options,
    `SELECT project_id, scope
       FROM project_user_assignments
      WHERE tenant_id = $1 AND user_id = $2
      ORDER BY project_id`,
    [options.scope.tenantId, userId],
  );
  const assignments: ProjectAssignment[] = result.rows.map((row) =>
    Object.freeze({
      projectId: assertUuid(row.project_id, "projectId"),
      scopes: readScopes(row.scope),
    }),
  );
  return Object.freeze(assignments);
}

function mapUserRow(
  row: PgRow,
  roles: readonly IdentityRole[],
  permissions: readonly IdentityPermission[],
  projectAssignments: readonly ProjectAssignment[],
): IdentityUserRecord {
  const kind = requireUserKind(row.kind);
  const accessVersion = Number(toBigInt(row.access_version, "access_version"));
  if (!Number.isSafeInteger(accessVersion) || accessVersion < 0) {
    throw new PostgresCoreInputError("The stored access version is unsupported.", {
      field: "access_version",
    });
  }
  return Object.freeze({
    id: assertUuid(row.id, "id"),
    kind,
    employerId: assertUuid(row.employer_id, "employer_id"),
    login: requireBoundedString(row.login, "login", 256),
    passwordHash: toStringValue(row.password_hash, "password_hash"),
    roles,
    permissions,
    projectAssignments,
    disabled: toBoolean(row.disabled, "disabled"),
    accessVersion,
  });
}

async function readUser(
  executor: PgExecutor,
  options: ResolvedCoreOptions,
  predicate: string,
  params: readonly unknown[],
): Promise<IdentityUserRecord | null> {
  const result = await queryScoped<PgRow>(
    executor,
    options,
    `SELECT ${USER_COLUMNS} FROM identity_users WHERE tenant_id = $1 AND ${predicate} LIMIT 1`,
    [options.scope.tenantId, ...params],
  );
  const row = result.rows[0];
  if (row === undefined) {
    return null;
  }
  const id = assertUuid(row.id, "id");
  const kind = requireUserKind(row.kind);
  const [roles, permissions, projectAssignments] = await Promise.all([
    readRoles(executor, options, id, kind),
    readPermissions(executor, options, id),
    readAssignments(executor, options, id),
  ]);
  return mapUserRow(row, roles, permissions, projectAssignments);
}

function mapSessionRow(row: PgRow): StoredIdentitySession {
  const accessVersion = Number(toBigInt(row.access_version, "access_version"));
  if (!Number.isSafeInteger(accessVersion) || accessVersion < 0) {
    throw new PostgresCoreInputError("The stored access version is unsupported.", {
      field: "access_version",
    });
  }
  return Object.freeze({
    tokenHash: requireBoundedString(row.token_hash, "token_hash", 64),
    userId: assertUuid(row.user_id, "user_id"),
    csrfTokenHash: requireBoundedString(row.csrf_token_hash, "csrf_token_hash", 64),
    accessVersion,
    createdAt: toTimestamp(row.created_at, "created_at"),
    expiresAt: toTimestamp(row.expires_at, "expires_at"),
    revokedAt: toNullableTimestamp(row.revoked_at, "revoked_at"),
    rotatedAt: toNullableTimestamp(row.rotated_at, "rotated_at"),
    rotatedFromTokenHash: optionalBoundedString(
      row.rotated_from_token_hash,
      "rotated_from_token_hash",
      64,
    ),
  });
}

function normalizeSession(session: StoredIdentitySession, field: string): StoredIdentitySession {
  if (session === null || typeof session !== "object") {
    throw new PostgresCoreInputError("A stored session is required.", { field });
  }
  if (!TOKEN_HASH_PATTERN.test(session.tokenHash)) {
    throw new PostgresCoreInputError("A session token hash is invalid.", { field: `${field}.tokenHash` });
  }
  if (!TOKEN_HASH_PATTERN.test(session.csrfTokenHash)) {
    throw new PostgresCoreInputError("A session CSRF hash is invalid.", { field: `${field}.csrfTokenHash` });
  }
  const userId = assertUuid(session.userId, `${field}.userId`);
  if (!Number.isSafeInteger(session.accessVersion) || session.accessVersion < 0) {
    throw new PostgresCoreInputError("A session access version is invalid.", {
      field: `${field}.accessVersion`,
    });
  }
  return Object.freeze({
    ...session,
    userId,
    createdAt: toTimestamp(session.createdAt, `${field}.createdAt`),
    expiresAt: toTimestamp(session.expiresAt, `${field}.expiresAt`),
    revokedAt: session.revokedAt === null ? null : toTimestamp(session.revokedAt, `${field}.revokedAt`),
    rotatedAt: session.rotatedAt === null ? null : toTimestamp(session.rotatedAt, `${field}.rotatedAt`),
  });
}

async function insertSession(
  executor: PgExecutor,
  options: ResolvedCoreOptions,
  session: StoredIdentitySession,
  rotatedFromTokenHash: string | null,
): Promise<void> {
  const created = toTimestamp(session.createdAt, "createdAt");
  await queryScoped(
    executor,
    options,
    `INSERT INTO identity_sessions (
       id, tenant_id, version, created_at, updated_at,
       token_hash, user_id, csrf_token_hash, access_version,
       expires_at, revoked_at, rotated_at, rotated_from_token_hash
     ) VALUES ($1, $2, 1, $3, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
    [
      assertUuid(options.ids(), "session.id"),
      options.scope.tenantId,
      created,
      session.tokenHash,
      session.userId,
      session.csrfTokenHash,
      BigInt(session.accessVersion),
      toTimestamp(session.expiresAt, "expiresAt"),
      session.revokedAt,
      session.rotatedAt,
      rotatedFromTokenHash,
    ],
  );
}

async function resolveActorId(
  executor: PgExecutor,
  options: ResolvedCoreOptions,
  employeeId: unknown,
): Promise<string | null> {
  if (!isUuid(employeeId)) {
    return null;
  }
  const result = await queryScoped<PgRow>(
    executor,
    options,
    `SELECT user_id FROM employees WHERE tenant_id = $1 AND id = $2 LIMIT 1`,
    [options.scope.tenantId, employeeId],
  );
  const userId = result.rows[0]?.user_id;
  return isUuid(userId) ? userId : employeeId;
}

async function resolveClientActorId(
  executor: PgExecutor,
  options: ResolvedCoreOptions,
  clientEmployeeId: unknown,
): Promise<string | null> {
  if (!isUuid(clientEmployeeId)) {
    return null;
  }
  const result = await queryScoped<PgRow>(
    executor,
    options,
    `SELECT user_id FROM client_employees WHERE tenant_id = $1 AND id = $2 LIMIT 1`,
    [options.scope.tenantId, clientEmployeeId],
  );
  const userId = result.rows[0]?.user_id;
  return isUuid(userId) ? userId : clientEmployeeId;
}

async function findTaskResource(
  executor: PgExecutor,
  options: ResolvedCoreOptions,
  id: string,
): Promise<AuthorizationResource | null> {
  const result = await queryScoped<PgRow>(
    executor,
    options,
    `SELECT id, tenant_id, client_id, project_id, responsible_employee_id, initiator_id
       FROM tasks
      WHERE tenant_id = $1 AND id = $2 AND is_deleted = false
      LIMIT 1`,
    [options.scope.tenantId, id],
  );
  const row = result.rows[0];
  if (row === undefined) {
    return null;
  }
  const executorRows = await queryScoped<PgRow>(
    executor,
    options,
    `SELECT employee_id FROM task_executors WHERE tenant_id = $1 AND task_id = $2 ORDER BY employee_id`,
    [options.scope.tenantId, id],
  );
  const executorIds: string[] = [];
  for (const entry of executorRows.rows) {
    const resolved = await resolveActorId(executor, options, entry.employee_id);
    if (resolved !== null) {
      executorIds.push(resolved);
    }
  }
  const clientId = isUuid(row.client_id) ? row.client_id : null;
  const resource: AuthorizationResource = {
    kind: "task",
    id,
    employerId: options.resolveResourceEmployer({
      tenantId: options.scope.tenantId,
      clientId,
    }),
    ...(isUuid(row.project_id) ? { projectId: row.project_id } : {}),
    ...(isUuid(row.responsible_employee_id)
      ? { responsibleId: (await resolveActorId(executor, options, row.responsible_employee_id)) ?? row.responsible_employee_id }
      : {}),
    ...(isUuid(row.initiator_id)
      ? { initiatorId: (await resolveActorId(executor, options, row.initiator_id)) ?? row.initiator_id }
      : {}),
    ...(executorIds.length > 0 ? { executorIds: Object.freeze(executorIds) } : {}),
  };
  return Object.freeze(resource);
}

async function findProjectResource(
  executor: PgExecutor,
  options: ResolvedCoreOptions,
  id: string,
): Promise<AuthorizationResource | null> {
  const result = await queryScoped<PgRow>(
    executor,
    options,
    `SELECT id, tenant_id, client_id, responsible_employee_id, initiator_client_employee_id
       FROM projects
      WHERE tenant_id = $1 AND id = $2 AND is_deleted = false
      LIMIT 1`,
    [options.scope.tenantId, id],
  );
  const row = result.rows[0];
  if (row === undefined) {
    return null;
  }
  const executorRows = await queryScoped<PgRow>(
    executor,
    options,
    `SELECT employee_id FROM project_executors WHERE tenant_id = $1 AND project_id = $2 ORDER BY employee_id`,
    [options.scope.tenantId, id],
  );
  const executorIds: string[] = [];
  for (const entry of executorRows.rows) {
    const resolved = await resolveActorId(executor, options, entry.employee_id);
    if (resolved !== null) {
      executorIds.push(resolved);
    }
  }
  const clientId = isUuid(row.client_id) ? row.client_id : null;
  const resource: AuthorizationResource = {
    kind: "project",
    id,
    employerId: options.resolveResourceEmployer({
      tenantId: options.scope.tenantId,
      clientId,
    }),
    projectId: id,
    ...(isUuid(row.responsible_employee_id)
      ? { responsibleId: (await resolveActorId(executor, options, row.responsible_employee_id)) ?? row.responsible_employee_id }
      : {}),
    ...(isUuid(row.initiator_client_employee_id)
      ? { initiatorId: (await resolveClientActorId(executor, options, row.initiator_client_employee_id)) ?? row.initiator_client_employee_id }
      : {}),
    ...(executorIds.length > 0 ? { executorIds: Object.freeze(executorIds) } : {}),
  };
  return Object.freeze(resource);
}

async function findRateResource(
  executor: PgExecutor,
  options: ResolvedCoreOptions,
  id: string,
): Promise<AuthorizationResource | null> {
  const clientRate = await queryScoped<PgRow>(
    executor,
    options,
    `SELECT r.id, c.client_id
       FROM client_hour_rates r
       JOIN contracts c ON c.id = r.contract_id AND c.tenant_id = r.tenant_id
      WHERE r.tenant_id = $1 AND r.id = $2
      LIMIT 1`,
    [options.scope.tenantId, id],
  );
  const clientRow = clientRate.rows[0];
  if (clientRow !== undefined) {
    const clientId = isUuid(clientRow.client_id) ? clientRow.client_id : null;
    return Object.freeze({
      kind: "rate" as const,
      id,
      employerId: options.resolveResourceEmployer({
        tenantId: options.scope.tenantId,
        clientId,
      })
    });
  }
  const employeeRate = await queryScoped<PgRow>(
    executor,
    options,
    `SELECT id FROM employee_rates WHERE tenant_id = $1 AND id = $2 LIMIT 1`,
    [options.scope.tenantId, id],
  );
  if (employeeRate.rows.length > 0) {
    return Object.freeze({
      kind: "rate" as const,
      id,
      employerId: options.scope.tenantId,
    });
  }
  const partnerRate = await queryScoped<PgRow>(
    executor,
    options,
    `SELECT id FROM partner_rates WHERE tenant_id = $1 AND id = $2 LIMIT 1`,
    [options.scope.tenantId, id],
  );
  if (partnerRate.rows.length > 0) {
    return Object.freeze({
      kind: "rate" as const,
      id,
      employerId: options.scope.tenantId,
    });
  }
  return null;
}

async function findPayrollResource(
  executor: PgExecutor,
  options: ResolvedCoreOptions,
  id: string,
): Promise<AuthorizationResource | null> {
  const result = await queryScoped<PgRow>(
    executor,
    options,
    `SELECT id, employee_id FROM payslips WHERE tenant_id = $1 AND id = $2 LIMIT 1`,
    [options.scope.tenantId, id],
  );
  const row = result.rows[0];
  if (row === undefined) {
    return null;
  }
  const actorId = await resolveActorId(executor, options, row.employee_id);
  return Object.freeze({
    kind: "payroll" as const,
    id,
    employerId: options.scope.tenantId,
    ...(isUuid(row.employee_id) ? { employeeId: row.employee_id } : {}),
    ...(actorId !== null ? { responsibleId: actorId } : {}),
  });
}

async function findUserResource(
  executor: PgExecutor,
  options: ResolvedCoreOptions,
  id: string,
): Promise<AuthorizationResource | null> {
  const result = await queryScoped<PgRow>(
    executor,
    options,
    `SELECT id, employer_id FROM identity_users WHERE tenant_id = $1 AND id = $2 LIMIT 1`,
    [options.scope.tenantId, id],
  );
  const row = result.rows[0];
  if (row === undefined) {
    return null;
  }
  return Object.freeze({
    kind: "user" as const,
    id,
    employerId: assertUuid(row.employer_id, "employer_id"),
  });
}

// START_BLOCK_IDENTITY_REPOSITORY
export function createIdentityRepositories(
  connection: CoreConnection,
  options: CoreRepositoryOptions,
): IdentityRepository {
  const resolved = resolveCoreOptions(options);

  const repository: IdentityRepository = Object.freeze({
    findUserByLogin: async (input: {
      readonly kind: IdentityUserKind;
      readonly employerId: string;
      readonly login: string;
    }): Promise<IdentityUserRecord | null> => {
      if (input === null || typeof input !== "object") {
        throw new PostgresCoreInputError("A login query is required.", { field: "query" });
      }
      const kind = requireUserKind(input.kind);
      const employerId = assertUuid(input.employerId, "employerId");
      const login = requireBoundedString(input.login, "login", 256);
      if (
        kind === "client" &&
        resolved.scope.clientId !== null &&
        employerId !== resolved.scope.clientId
      ) {
        // A client portal never reveals whether another counterparty's login exists.
        return null;
      }
      return runScoped(connection, resolved, "identityUser", (executor) =>
        readUser(executor, resolved, "kind = $2 AND employer_id = $3 AND login = $4", [
          kind,
          employerId,
          login,
        ]),
      );
    },

    findUserById: async (userId: string): Promise<IdentityUserRecord | null> => {
      const id = assertUuid(userId, "userId");
      return runScoped(connection, resolved, "identityUser", (executor) =>
        readUser(executor, resolved, "id = $2", [id]),
      );
    },

    findResource: async (
      ref: AuthorizationResourceRef,
    ): Promise<AuthorizationResource | null> => {
      if (ref === null || typeof ref !== "object") {
        throw new PostgresCoreInputError("An authorization resource reference is required.", {
          field: "ref",
        });
      }
      const kind = requireResourceKind(ref.kind);
      const id = assertUuid(ref.id, "ref.id");
      return runScoped(connection, resolved, "authorizationResource", async (executor) => {
        switch (kind) {
          case "task":
            return findTaskResource(executor, resolved, id);
          case "project":
            return findProjectResource(executor, resolved, id);
          case "user":
            return findUserResource(executor, resolved, id);
          case "payroll":
            return findPayrollResource(executor, resolved, id);
          case "rate":
            return findRateResource(executor, resolved, id);
        }
      });
    },

    findSessionByTokenHash: async (
      tokenHash: string,
    ): Promise<StoredIdentitySession | null> => {
      if (typeof tokenHash !== "string" || !TOKEN_HASH_PATTERN.test(tokenHash)) {
        return null;
      }
      return runScoped(connection, resolved, "identitySession", async (executor) => {
        const result = await queryScoped<PgRow>(
          executor,
          resolved,
          `SELECT token_hash, user_id, csrf_token_hash, access_version, created_at, expires_at,
                  revoked_at, rotated_at, rotated_from_token_hash
             FROM identity_sessions
            WHERE tenant_id = $1 AND token_hash = $2
            LIMIT 1`,
          [resolved.scope.tenantId, tokenHash],
        );
        const row = result.rows[0];
        return row === undefined ? null : mapSessionRow(row);
      });
    },

    createSession: async (creation: SessionCreation): Promise<void> => {
      if (creation === null || typeof creation !== "object") {
        throw new PostgresCoreInputError("A session creation is required.", {
          field: "creation",
        });
      }
      const session = normalizeSession(creation.session, "creation.session");
      await runScoped(connection, resolved, "identitySession", async (executor) => {
        const owner = await queryScoped<PgRow>(
          executor,
          resolved,
          `SELECT id FROM identity_users WHERE tenant_id = $1 AND id = $2 LIMIT 1`,
          [resolved.scope.tenantId, session.userId],
        );
        if (owner.rows.length === 0) {
          throw new PostgresCoreNotFoundError("The session user was not found in the repository scope.", {
            entity: "identityUser",
          });
        }
        await insertSession(executor, resolved, session, session.rotatedFromTokenHash);
      });
    },

    rotateSession: async (rotation: SessionRotation): Promise<boolean> => {
      if (rotation === null || typeof rotation !== "object") {
        throw new PostgresCoreInputError("A session rotation is required.", {
          field: "rotation",
        });
      }
      if (!TOKEN_HASH_PATTERN.test(rotation.currentTokenHash)) {
        return false;
      }
      const expectedUserId = assertUuid(rotation.expectedUserId, "rotation.expectedUserId");
      if (!Number.isSafeInteger(rotation.expectedAccessVersion) || rotation.expectedAccessVersion < 0) {
        throw new PostgresCoreInputError("The expected access version is invalid.", {
          field: "rotation.expectedAccessVersion",
        });
      }
      const rotatedAt = toTimestamp(rotation.rotatedAt, "rotation.rotatedAt");
      const replacement = normalizeSession(rotation.replacement.session, "rotation.replacement.session");
      if (
        replacement.tokenHash === rotation.currentTokenHash ||
        replacement.userId !== expectedUserId ||
        replacement.accessVersion !== rotation.expectedAccessVersion
      ) {
        return false;
      }
      return runScoped(connection, resolved, "identitySession", async (executor) => {
        const revoked = await executor.query<PgRow>(
          `UPDATE identity_sessions
              SET revoked_at = $1, rotated_at = $1, version = version + 1, updated_at = $1
            WHERE tenant_id = $2 AND token_hash = $3 AND user_id = $4
              AND access_version = $5 AND revoked_at IS NULL AND rotated_at IS NULL
            RETURNING id`,
          [
            rotatedAt,
            resolved.scope.tenantId,
            rotation.currentTokenHash,
            expectedUserId,
            BigInt(rotation.expectedAccessVersion),
          ],
        );
        if (revoked.rows.length === 0) {
          return false;
        }
        await insertSession(executor, resolved, replacement, rotation.currentTokenHash);
        return true;
      });
    },

    revokeSession: async (revocation: SessionRevocation): Promise<boolean> => {
      if (revocation === null || typeof revocation !== "object") {
        throw new PostgresCoreInputError("A session revocation is required.", {
          field: "revocation",
        });
      }
      if (!TOKEN_HASH_PATTERN.test(revocation.tokenHash)) {
        return false;
      }
      const expectedUserId = assertUuid(revocation.expectedUserId, "revocation.expectedUserId");
      const revokedAt = toTimestamp(revocation.revokedAt, "revocation.revokedAt");
      return runScoped(connection, resolved, "identitySession", async (executor) => {
        const result = await executor.query<PgRow>(
          `UPDATE identity_sessions
              SET revoked_at = $1, version = version + 1, updated_at = $1
            WHERE tenant_id = $2 AND token_hash = $3 AND user_id = $4
              AND revoked_at IS NULL AND rotated_at IS NULL
            RETURNING id`,
          [revokedAt, resolved.scope.tenantId, revocation.tokenHash, expectedUserId],
        );
        return result.rows.length > 0;
      });
    },

    updateUserAccess: async (update: UserAccessUpdate): Promise<void> => {
      if (update === null || typeof update !== "object") {
        throw new PostgresCoreInputError("A user access update is required.", {
          field: "update",
        });
      }
      const userId = assertUuid(update.userId, "update.userId");
      const changedAt = toTimestamp(update.changedAt, "update.changedAt");
      await runScoped(connection, resolved, "identityUser", async (executor) => {
        const current = await readUser(executor, resolved, "id = $2", [userId]);
        if (current === null) {
          throw new PostgresCoreNotFoundError("The identity user was not found in the repository scope.", {
            entity: "identityUser",
          });
        }
        const kind = current.kind;
        const roles = update.roles === undefined
          ? current.roles
          : update.roles.map((role) => requireRole(role, kind));
        if (roles.length === 0) {
          throw new PostgresCoreInputError("A user requires at least one role.", { field: "roles" });
        }
        const permissions = update.permissions === undefined
          ? current.permissions
          : update.permissions.map(requirePermission);
        const assignments = update.projectAssignments === undefined
          ? current.projectAssignments
          : update.projectAssignments.map((assignment) => {
            const projectId = assertUuid(assignment.projectId, "projectAssignments.projectId");
            return Object.freeze({
              projectId,
              scopes: Object.freeze(assignment.scopes.map(requireProjectScope)),
            });
          });
        const disabled = update.disabled === undefined ? current.disabled : update.disabled;
        if (typeof disabled !== "boolean") {
          throw new PostgresCoreInputError("The disabled flag is invalid.", { field: "disabled" });
        }

        const updated = await executor.query<PgRow>(
          `UPDATE identity_users
              SET disabled = $1, access_version = access_version + 1,
                  version = version + 1, updated_at = $2
            WHERE tenant_id = $3 AND id = $4
            RETURNING id`,
          [disabled, changedAt, resolved.scope.tenantId, userId],
        );
        if (updated.rows.length === 0) {
          throw new PostgresCoreNotFoundError("The identity user was not found in the repository scope.", {
            entity: "identityUser",
          });
        }

        const roleRows = await queryScoped<PgRow>(
          executor,
          resolved,
          `SELECT id, code FROM identity_roles WHERE tenant_id = $1 AND code = ANY($2::text[])`,
          [resolved.scope.tenantId, roles],
        );
        const roleIds = new Map<string, string>();
        for (const row of roleRows.rows) {
          roleIds.set(toStringValue(row.code, "code"), assertUuid(row.id, "id"));
        }
        for (const role of roles) {
          if (!roleIds.has(role)) {
            throw new PostgresCoreInputError("An assigned role is not registered for this tenant.", {
              field: "roles",
            });
          }
        }

        await executor.query(
          `DELETE FROM identity_user_roles WHERE tenant_id = $1 AND user_id = $2`,
          [resolved.scope.tenantId, userId],
        );
        for (const role of roles) {
          await executor.query(
            `INSERT INTO identity_user_roles (id, tenant_id, version, created_at, updated_at, user_id, role_id, assigned_at)
             VALUES ($1, $2, 1, $3, $3, $4, $5, $3)`,
            [assertUuid(resolved.ids(), "userRole.id"), resolved.scope.tenantId, changedAt, userId, roleIds.get(role)],
          );
        }

        await executor.query(
          `DELETE FROM identity_grants
            WHERE tenant_id = $1 AND subject_kind = 'user' AND subject_id = $2`,
          [resolved.scope.tenantId, userId],
        );
        for (const permission of permissions) {
          await executor.query(
            `INSERT INTO identity_grants (id, tenant_id, version, created_at, updated_at, subject_kind, subject_id, permission, effect)
             VALUES ($1, $2, 1, $3, $3, 'user', $4, $5, 'allow')`,
            [assertUuid(resolved.ids(), "grant.id"), resolved.scope.tenantId, changedAt, userId, permission],
          );
        }

        await executor.query(
          `DELETE FROM project_user_assignments WHERE tenant_id = $1 AND user_id = $2`,
          [resolved.scope.tenantId, userId],
        );
        for (const assignment of assignments) {
          await executor.query(
            `INSERT INTO project_user_assignments (id, tenant_id, version, created_at, updated_at, project_id, user_id, scope)
             VALUES ($1, $2, 1, $3, $3, $4, $5, $6)`,
            [
              assertUuid(resolved.ids(), "assignment.id"),
              resolved.scope.tenantId,
              changedAt,
              assignment.projectId,
              userId,
              encodeScopes(assignment.scopes),
            ],
          );
        }

        await executor.query(
          `UPDATE identity_sessions
              SET revoked_at = $1, version = version + 1, updated_at = $1
            WHERE tenant_id = $2 AND user_id = $3 AND revoked_at IS NULL`,
          [changedAt, resolved.scope.tenantId, userId],
        );
      });
    },
  });

  return repository;
}
// END_BLOCK_IDENTITY_REPOSITORY

