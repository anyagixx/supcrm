// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Ensure the demo stand's role accounts (manager, developer, support, client, finance, admin) with real
//          Argon2id password hashes, canonical roles, explicit permission grants and the M-003 actor -> M-011 employee
//          crosswalk the web workbench needs.
// SCOPE: Idempotent identity bootstrap over the M-060 identity/employee tables through the injected M-002 PgClient.
//        No HTTP, no environment parsing (the caller passes the tenant and password), no password logging.
// DEPENDS: M-002 PgClient/Clock, M-003 canonical roles/permissions, M-060 identity_users/identity_roles/
//          identity_user_roles/identity_grants/employees/client_employees/counterparties/tenants, M-011 employee id.
// LINKS: docs/modules/M-067.xml; apps/api/src/stand/server.ts; apps/api/src/stand/index.ts.
// INVARIANTS: Re-running the ensure step is idempotent (deterministic ids + upserts); only Argon2id hashes are stored;
//             the password value never reaches a log line; every demo user has a deterministic crosswalk row.
// END_MODULE_CONTRACT

// START_MODULE_MAP
// DEMO_ACCOUNT_DEFINITIONS -> the six demo roles with their canonical identity role and permission set
// hashDemoPassword -> Argon2id PHC hash with the M-003 work factors
// resolveStandTenant -> existing seeded tenant or a deterministic stand tenant row
// ensureDemoAuth -> idempotent users/roles/grants/employees/client_employees bootstrap + summary
// END_MODULE_MAP

// START_CHANGE_SUMMARY
// 2026-11-29 | M-067 stand wiring.
// - Add the six documented demo accounts (internal manager/developer/support/finance/admin and the client portal user)
//   with deterministic UUIDs derived from the tenant and login so reseeding and restart are idempotent.
// - Hash the demo password with Argon2id at the same work factors M-003 verifies (memoryCost 19456, timeCost 2) using
//   Bun's native Argon2 implementation; the resulting PHC string is verified by the identity module's argon2.verify.
// - Grant only canonical M-003 permissions and replace stale grants, so access changes on every boot are intentional.
// - Create the employees row (internal) and client_employees row (client) that provide the actor -> employee crosswalk.
// - Never log the password, a hash, a login profile or an amount; only counts and role names.
// END_CHANGE_SUMMARY

import { createHash } from "node:crypto";
import type { PgClient, PgQueryResult } from "@sup/data/foundation";
import {
  IDENTITY_PERMISSIONS,
  type IdentityPermission,
  type IdentityRole,
  type IdentityUserKind,
} from "@sup/domain/identity";
import { STAND_DEMO_ROLES, type DemoStandLogger as StandDemoLogger, type StandDemoRole } from "./index";

export interface DemoAccountDefinition {
  readonly role: StandDemoRole;
  readonly login: string;
  readonly displayName: string;
  readonly kind: IdentityUserKind;
  readonly identityRole: IdentityRole;
  readonly permissions: readonly IdentityPermission[];
}

const TASK_WRITE: readonly IdentityPermission[] = Object.freeze([
  "task:read",
  "task:create",
  "task:update",
  "task:comment",
]);
const PROJECT_READ: readonly IdentityPermission[] = Object.freeze(["project:read"]);

function permissions(...values: readonly IdentityPermission[]): readonly IdentityPermission[] {
  return Object.freeze([...values]);
}

/** Documented stand accounts; the password is supplied separately and is never part of this table. */
export const DEMO_ACCOUNT_DEFINITIONS: readonly DemoAccountDefinition[] = Object.freeze([
  Object.freeze({
    role: "manager" as const,
    login: "demo.manager",
    displayName: "Демо Менеджер",
    kind: "internal" as const,
    identityRole: "manager" as const,
    permissions: permissions(
      ...TASK_WRITE,
      "task:assign",
      ...PROJECT_READ,
      "project:create",
      "project:update",
      "rate:read",
    ),
  }),
  Object.freeze({
    role: "developer" as const,
    login: "demo.developer",
    displayName: "Демо Разработчик",
    kind: "internal" as const,
    identityRole: "executor" as const,
    permissions: permissions(...TASK_WRITE, ...PROJECT_READ),
  }),
  Object.freeze({
    role: "support" as const,
    login: "demo.support",
    displayName: "Демо Поддержка",
    kind: "internal" as const,
    identityRole: "responsible" as const,
    permissions: permissions(...TASK_WRITE, "task:assign", ...PROJECT_READ),
  }),
  Object.freeze({
    role: "client" as const,
    login: "demo.client",
    displayName: "Демо Клиент",
    kind: "client" as const,
    identityRole: "client_manager" as const,
    permissions: permissions("task:read", "task:create", "task:comment", ...PROJECT_READ),
  }),
  Object.freeze({
    role: "finance" as const,
    login: "demo.finance",
    displayName: "Демо Финансист",
    kind: "internal" as const,
    identityRole: "auditor" as const,
    permissions: permissions("task:read", ...PROJECT_READ, "payroll:read", "rate:read"),
  }),
  Object.freeze({
    role: "admin" as const,
    login: "demo.admin",
    displayName: "Демо Администратор",
    kind: "internal" as const,
    identityRole: "administrator" as const,
    permissions: permissions(...IDENTITY_PERMISSIONS),
  }),
]);

if (DEMO_ACCOUNT_DEFINITIONS.length !== STAND_DEMO_ROLES.length) {
  throw new Error("Every documented stand role must have exactly one demo account.");
}

/** Argon2id work factors shared with M-003 (`ARGON2_OPTIONS`): 19 MiB, 2 iterations, single lane. */
export const DEMO_PASSWORD_ARGON2 = Object.freeze({
  algorithm: "argon2id" as const,
  memoryCost: 19_456,
  timeCost: 2,
});

// START_CONTRACT: hashDemoPassword
// INPUTS: A plain demo password.
// OUTPUTS: An Argon2id PHC hash verifiable by the identity module's argon2 verifier.
// ERRORS: DEMOSTAND_INVALID_INPUT for an empty or over-long password.
// END_CONTRACT: hashDemoPassword
export async function hashDemoPassword(password: string): Promise<string> {
  if (typeof password !== "string" || password.length < 8 || password.length > 1_024) {
    throw new Error("SUP_DEMO_PASSWORD must be a string of 8-1024 characters.");
  }
  return Bun.password.hash(password, DEMO_PASSWORD_ARGON2);
}

async function verifyDemoPassword(password: string, encoded: string): Promise<boolean> {
  try {
    return await Bun.password.verify(password, encoded);
  } catch {
    return false;
  }
}

/** Deterministic UUIDv4-shaped identifier from a seed string; stable across restarts and reseeds. */
export function stableUuid(seed: string): string {
  const hex = createHash("sha256").update(seed, "utf8").digest("hex").slice(0, 32);
  const versioned = `${hex.slice(0, 12)}4${hex.slice(13, 16)}8${hex.slice(17)}`;
  return [
    versioned.slice(0, 8),
    versioned.slice(8, 12),
    versioned.slice(12, 16),
    versioned.slice(16, 20),
    versioned.slice(20, 32),
  ].join("-");
}

/**
 * Runs one statement on a borrowed connection with `app.tenant_id` bound first, because every stand table has FORCEd
 * row-level security. A null tenantId is only used for the initial tenant discovery (the postgres image owner is a
 * superuser and bypasses RLS; a least-privilege deployment must provide SUP_DEMO_TENANT instead).
 */
async function query(
  client: PgClient,
  tenantId: string | null,
  sql: string,
  params: readonly unknown[] = [],
): Promise<PgQueryResult> {
  const connection = await client.connect();
  try {
    if (tenantId !== null) {
      await connection.query("SELECT set_config('app.tenant_id', $1, false)", [tenantId]);
    }
    return await connection.query(sql, params);
  } finally {
    await connection.close();
  }
}

export interface StandTenant {
  readonly tenantId: string;
  readonly clientEmployerId: string;
  readonly businessTimeZone: string;
  readonly created: boolean;
}

// START_CONTRACT: resolveStandTenant
// INPUTS: Injected PgClient, optional explicit tenant id (SUP_DEMO_TENANT) and the business time zone.
// OUTPUTS: The seeded tenant (or a created stand tenant) plus the deterministic client counterparty id.
// ERRORS: DEMOSTAND_PRECONDITION_FAILED when the identity tables are missing (migrations not applied).
// END_CONTRACT: resolveStandTenant
export async function resolveStandTenant(
  client: PgClient,
  options: {
    readonly tenantId?: string | undefined;
    readonly businessTimeZone: string;
    readonly logger?: StandDemoLogger | undefined;
  },
): Promise<StandTenant> {
  let tenantId = options.tenantId ?? null;
  let created = false;
  if (tenantId === null) {
    // The M-064 plan seeds `sup-stand` plus an empty `sup-stand-isolation` tenant for the isolation check;
    // prefer the documented main tenant so demo users never land in the empty isolation tenant.
    const existing = await query(
      client,
      null,
      "SELECT id FROM tenants ORDER BY (slug = 'sup-stand') DESC, created_at, id LIMIT 1",
    );
    const row = existing.rows[0];
    if (row !== undefined && typeof row["id"] === "string") {
      tenantId = row["id"];
    }
  }
  if (tenantId === null) {
    tenantId = stableUuid("sup-stand-tenant");
    await query(
      client,
      tenantId,
      `INSERT INTO tenants (id, tenant_id, slug, name, status, business_timezone, settings)
       VALUES ($1, $1, $2, $3, 'active', $4, '{}'::jsonb)
       ON CONFLICT (slug) DO UPDATE SET name = EXCLUDED.name, business_timezone = EXCLUDED.business_timezone`,
      [tenantId, "sup-stand-demo", "SUP demo stand", options.businessTimeZone],
    );
    created = true;
    options.logger?.info(
      "[DemoStandDeployment][DemoAuth][BLOCK_ENSURE_TENANT] created the stand tenant",
    );
  }
  const clientRows = await query(
    client,
    tenantId,
    `SELECT id FROM counterparties
      WHERE tenant_id = $1 AND is_deleted = false
      ORDER BY id
      LIMIT 1`,
    [tenantId],
  );
  const clientRow = clientRows.rows[0];
  const clientEmployerId =
    clientRow !== undefined && typeof clientRow["id"] === "string"
      ? clientRow["id"]
      : stableUuid(`sup-stand-client:${tenantId}`);
  if (clientRow === undefined) {
    await query(
      client,
      tenantId,
      `INSERT INTO counterparties
         (id, tenant_id, version, created_at, updated_at, human_number, source_code, name, full_name,
          is_folder, is_buyer, is_supplier, is_dealer, inn)
       VALUES ($1, $2, 1, now(), now(), 'К-ДЕМО', 'CLI-ДЕМО', 'Демо-Клиент',
               'Демо-Клиент, демонстрационная организация', false, true, false, false, '7701000000')
       ON CONFLICT (id) DO NOTHING`,
      [clientEmployerId, tenantId],
    );
  }
  return Object.freeze({ tenantId, clientEmployerId, businessTimeZone: options.businessTimeZone, created });
}

export interface EnsuredDemoAccount {
  readonly role: StandDemoRole;
  readonly login: string;
  readonly kind: IdentityUserKind;
  readonly employerId: string;
  readonly userId: string;
  readonly employeeId: string | null;
}

export interface DemoAuthSummary {
  readonly tenantId: string;
  readonly accounts: readonly EnsuredDemoAccount[];
  readonly insertedUsers: number;
  readonly updatedPasswords: number;
}

// START_CONTRACT: ensureDemoAuth
// INPUTS: Injected PgClient, resolved stand tenant, demo password and the business clock.
// OUTPUTS: Idempotent demo users with Argon2id hashes, canonical roles, exact permission grants and crosswalk rows.
// ERRORS: DEMOSTAND_PRECONDITION_FAILED when the identity/employee tables are not migrated.
// END_CONTRACT: ensureDemoAuth
export async function ensureDemoAuth(
  client: PgClient,
  options: {
    readonly tenant: StandTenant;
    readonly password: string;
    readonly logger?: StandDemoLogger | undefined;
    readonly now?: (() => Date) | undefined;
  },
): Promise<DemoAuthSummary> {
  const now = options.now ?? (() => new Date());
  const at = now().toISOString();
  const passwordHash = await hashDemoPassword(options.password);
  const accounts: EnsuredDemoAccount[] = [];
  let insertedUsers = 0;
  let updatedPasswords = 0;

  for (const definition of DEMO_ACCOUNT_DEFINITIONS) {
    const userId = stableUuid(`sup-stand:user:${options.tenant.tenantId}:${definition.login}`);
    const employerId =
      definition.kind === "client" ? options.tenant.clientEmployerId : options.tenant.tenantId;
    const roleId = stableUuid(`sup-stand:role:${options.tenant.tenantId}:${definition.identityRole}`);

    await query(
      client,
      options.tenant.tenantId,
      `INSERT INTO identity_roles (id, tenant_id, version, created_at, updated_at, code, name, kind, is_system)
       VALUES ($1, $2, 1, $3, $3, $4, $5, $6, true)
       ON CONFLICT (tenant_id, code) DO UPDATE SET name = EXCLUDED.name, updated_at = EXCLUDED.updated_at`,
      [
        roleId,
        options.tenant.tenantId,
        at,
        definition.identityRole,
        definition.identityRole.replace(/_/gu, " "),
        definition.kind,
      ],
    );
    const roleRows = await query(
      client,
      options.tenant.tenantId,
      "SELECT id FROM identity_roles WHERE tenant_id = $1 AND code = $2",
      [options.tenant.tenantId, definition.identityRole],
    );
    const resolvedRoleId =
      typeof roleRows.rows[0]?.["id"] === "string" ? (roleRows.rows[0]["id"] as string) : roleId;

    const existing = await query(
      client,
      options.tenant.tenantId,
      `SELECT id, password_hash FROM identity_users
        WHERE tenant_id = $1 AND login = $2
        LIMIT 1`,
      [options.tenant.tenantId, definition.login],
    );
    const existingRow = existing.rows[0];
    const needsPassword =
      existingRow === undefined ||
      typeof existingRow["password_hash"] !== "string" ||
      !(await verifyDemoPassword(options.password, existingRow["password_hash"]));
    if (needsPassword) {
      if (existingRow === undefined) insertedUsers += 1;
      else updatedPasswords += 1;
    }
    await query(
      client,
      options.tenant.tenantId,
      `INSERT INTO identity_users
         (id, tenant_id, version, created_at, updated_at, kind, employer_id, login, password_hash, disabled, access_version)
       VALUES ($1, $2, 1, $3, $3, $4, $5, $6, $7, false, 1)
       ON CONFLICT (tenant_id, login) DO UPDATE SET
         password_hash = CASE
           WHEN identity_users.password_hash = EXCLUDED.password_hash THEN identity_users.password_hash
           ELSE EXCLUDED.password_hash
         END,
         employer_id = EXCLUDED.employer_id,
         disabled = false,
         updated_at = EXCLUDED.updated_at
       WHERE identity_users.employer_id IS DISTINCT FROM EXCLUDED.employer_id
          OR identity_users.disabled
          OR identity_users.password_hash <> EXCLUDED.password_hash`,
      [
        userId,
        options.tenant.tenantId,
        at,
        definition.kind,
        employerId,
        definition.login,
        passwordHash,
      ],
    );
    const userRows = await query(
      client,
      options.tenant.tenantId,
      "SELECT id FROM identity_users WHERE tenant_id = $1 AND login = $2",
      [options.tenant.tenantId, definition.login],
    );
    const resolvedUserId =
      typeof userRows.rows[0]?.["id"] === "string" ? (userRows.rows[0]["id"] as string) : userId;

    await query(
      client,
      options.tenant.tenantId,
      `INSERT INTO identity_user_roles (id, tenant_id, version, created_at, updated_at, user_id, role_id, assigned_at)
       VALUES ($1, $2, 1, $3, $3, $4, $5, $3)
       ON CONFLICT (tenant_id, user_id, role_id) DO NOTHING`,
      [
        stableUuid(`sup-stand:user-role:${options.tenant.tenantId}:${definition.login}`),
        options.tenant.tenantId,
        at,
        resolvedUserId,
        resolvedRoleId,
      ],
    );

    await query(client, options.tenant.tenantId, "DELETE FROM identity_grants WHERE tenant_id = $1 AND subject_kind = 'user' AND subject_id = $2", [
      options.tenant.tenantId,
      resolvedUserId,
    ]);
    for (const permission of definition.permissions) {
      await query(
        client,
        options.tenant.tenantId,
        `INSERT INTO identity_grants
           (id, tenant_id, version, created_at, updated_at, subject_kind, subject_id, permission, effect)
         VALUES ($1, $2, 1, $3, $3, 'user', $4, $5, 'allow')
         ON CONFLICT (tenant_id, subject_kind, subject_id, permission) DO NOTHING`,
        [
          stableUuid(`sup-stand:grant:${options.tenant.tenantId}:${definition.login}:${permission}`),
          options.tenant.tenantId,
          at,
          resolvedUserId,
          permission,
        ],
      );
    }

    let employeeId: string | null = null;
    if (definition.kind === "internal") {
      const [lastName = "Демо", firstName = definition.role] = definition.displayName.split(" ");
      const employeeRowId = stableUuid(
        `sup-stand:employee:${options.tenant.tenantId}:${definition.login}`,
      );
      await query(
        client,
        options.tenant.tenantId,
        `INSERT INTO employees
           (id, tenant_id, version, created_at, updated_at, access_version, source_code, name,
            last_name, first_name, user_id, is_trainee, is_group, employment_status, planned_daily_minutes)
         VALUES ($1, $2, 1, $3, $3, 1, $4, $5, $6, $7, $8, false, false, 'active', 480)
         ON CONFLICT (tenant_id, source_code) DO UPDATE SET user_id = EXCLUDED.user_id, updated_at = EXCLUDED.updated_at`,
        [
          employeeRowId,
          options.tenant.tenantId,
          at,
          `DEMO-${definition.role.toUpperCase()}`,
          definition.displayName,
          lastName,
          firstName,
          resolvedUserId,
        ],
      );
      const employeeRows = await query(
        client,
        options.tenant.tenantId,
        "SELECT id FROM employees WHERE tenant_id = $1 AND user_id = $2 LIMIT 1",
        [options.tenant.tenantId, resolvedUserId],
      );
      employeeId =
        typeof employeeRows.rows[0]?.["id"] === "string"
          ? (employeeRows.rows[0]["id"] as string)
          : employeeRowId;
    } else {
      const clientEmployeeId = stableUuid(
        `sup-stand:client-employee:${options.tenant.tenantId}:${definition.login}`,
      );
      await query(
        client,
        options.tenant.tenantId,
        `INSERT INTO client_employees
           (id, tenant_id, version, created_at, updated_at, counterparty_id, user_id, last_name, first_name)
         VALUES ($1, $2, 1, $3, $3, $4, $5, $6, $7)
         ON CONFLICT (id) DO UPDATE SET user_id = EXCLUDED.user_id, updated_at = EXCLUDED.updated_at`,
        [
          clientEmployeeId,
          options.tenant.tenantId,
          at,
          options.tenant.clientEmployerId,
          resolvedUserId,
          "Демо",
          "Клиент",
        ],
      );
      employeeId = clientEmployeeId;
    }

    accounts.push(
      Object.freeze({
        role: definition.role,
        login: definition.login,
        kind: definition.kind,
        employerId,
        userId: resolvedUserId,
        employeeId,
      }),
    );
  }

  options.logger?.info(
    `[DemoStandDeployment][DemoAuth][BLOCK_ENSURE_USERS] ensured ${String(
      accounts.length,
    )} demo users (${String(insertedUsers)} inserted, ${String(updatedPasswords)} password updates)`,
  );
  return Object.freeze({
    tenantId: options.tenant.tenantId,
    accounts: Object.freeze(accounts),
    insertedUsers,
    updatedPasswords,
  });
}
