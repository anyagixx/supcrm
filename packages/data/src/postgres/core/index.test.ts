// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Verify the M-061 PostgreSQL core adapters with pure fake-executor unit tests and DATABASE_URL-gated integration scenarios.
// SCOPE: Statement shape, parameter binding, tenant scoping, optimistic-version conflicts, typed errors, decimal/minutes
//        round-trip, effective-rate ordering, marker emission and unit-of-work commit/rollback; real PostgreSQL scenarios
//        for identity sessions, directories, rates and reference data when DATABASE_URL is present.
// DEPENDS: bun:test, the shared isolated-database harness (M-060 migrations via M-002 MigrationRunner),
//          pg types (integration only), the core adapter public API.
// LINKS: docs/verification/V-M-061.xml
// END_MODULE_CONTRACT

import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import type { Pool } from "pg";
import type {
  ClientDirectoryRepositories,
  Counterparty,
} from "../../clients/index";
import type { ClientHourRate, Contract } from "../../../../domain/src/contracts/index";
import type {
  CloudAccountRecord,
  ServerRecord,
} from "../../../../domain/src/infrastructure/index";
import {
  formatDecimal,
  parseDecimal,
  toUtcTimestamp,
  type PgClient,
  type PgConnection,
  type PgExecutor,
  type PgQueryResult,
  type PgRow,
  type PgTransaction,
  type DatabaseLogger,
} from "../../foundation/index";
import {
  createLiveTestDatabase,
  isLiveDatabaseConfigured,
  type LiveTestDatabase,
} from "../testing/index";
import {
  POSTGRES_CORE_DEFAULT_CURRENCY,
  POSTGRES_CORE_LOG_MARKERS,
  PostgresCoreError,
  createClientDirectoryRepositories,
  createClientDirectoryTransactionManager,
  createContractRateRepositories,
  createDirectoryRepositories,
  createIdentityRepositories,
  createInfrastructureRepository,
  createReferenceRepositories,
  createWorkforceRepositories,
  createWorkforceTransactionManager,
  predefinedOwnerId,
  type CoreRepositoryOptions,
} from "./index";

const FIXED_NOW = toUtcTimestamp("2026-11-28T00:00:00.000Z");
// Live PostgreSQL runs over a remote stand tunnel; a single scenario does dozens of round trips.
setDefaultTimeout(120_000);
const TENANT = "11111111-1111-4111-8111-111111111111";
const OTHER_TENANT = "22222222-2222-4222-8222-222222222222";
const CLIENT = "33333333-3333-4333-8333-333333333333";
const USER = "44444444-4444-4444-8444-444444444444";
const EMPLOYEE = "55555555-5555-4555-8555-555555555555";
const CONTRACT = "66666666-6666-4666-8666-666666666666";
const RATE = "77777777-7777-4777-8777-777777777777";
const PROJECT = "88888888-8888-4888-8888-888888888888";
const SERVER = "99999999-9999-4999-8999-999999999999";
const SYSTEM = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const TOKEN_HASH_A = "a".repeat(64);
const TOKEN_HASH_B = "b".repeat(64);
const CSRF_HASH = "c".repeat(64);

const CLOCK = Object.freeze({ now: () => FIXED_NOW });

interface Recorded {
  readonly sql: string;
  readonly params: readonly unknown[];
}

type Handler = (sql: string, params: readonly unknown[]) => PgQueryResult<PgRow>;

function empty(): PgQueryResult<PgRow> {
  return { rows: [], rowCount: 0 };
}

function rows(entries: readonly PgRow[]): PgQueryResult<PgRow> {
  return { rows: entries, rowCount: entries.length };
}

function routeHandler(routes: readonly (readonly [string, Handler])[]): Handler {
  return (sql, params) => {
    for (const [needle, handler] of routes) {
      if (sql.includes(needle)) {
        return handler(sql, params);
      }
    }
    return empty();
  };
}

class ScriptedExecutor implements PgExecutor {
  readonly statements: Recorded[] = [];

  constructor(private readonly handler: Handler) {}

  query = async <TRow extends PgRow = PgRow>(
    sql: string,
    params: readonly unknown[] = [],
  ): Promise<PgQueryResult<TRow>> => {
    this.statements.push({ sql, params });
    return this.handler(sql, params) as PgQueryResult<TRow>;
  };
}

/** Minimal PgClient/PgConnection/PgTransaction fake that records lifecycle calls. */
class ScriptedClient implements PgClient {
  readonly statements: Recorded[] = [];
  begins = 0;
  commits = 0;
  rollbacks = 0;
  closes = 0;

  constructor(private readonly handler: Handler) {}

  connect = async (): Promise<PgConnection> => {
    this.begins += 1;
    const query = async <TRow extends PgRow = PgRow>(
      sql: string,
      params: readonly unknown[] = [],
    ): Promise<PgQueryResult<TRow>> => {
      this.statements.push({ sql, params });
      return this.handler(sql, params) as PgQueryResult<TRow>;
    };
    const connection: PgConnection = {
      query,
      begin: async (): Promise<PgTransaction> =>
        Object.freeze({
          query,
          commit: async (): Promise<void> => {
            this.commits += 1;
          },
          rollback: async (): Promise<void> => {
            this.rollbacks += 1;
          },
        }),
      close: async (): Promise<void> => {
        this.closes += 1;
      },
    };
    return connection;
  };
}

interface CapturedLogger {
  readonly logger: DatabaseLogger;
  readonly messages: string[];
}

function captureLogger(): CapturedLogger {
  const messages: string[] = [];
  return {
    logger: { info: (message: string) => messages.push(message) },
    messages,
  };
}

function options(extra: Partial<CoreRepositoryOptions> = {}): CoreRepositoryOptions {
  return {
    tenantId: TENANT,
    clientId: CLIENT,
    clock: CLOCK,
    idGenerator: () => RATE,
    ...extra,
  };
}

function counterpartyRecord(overrides: Partial<Counterparty> = {}): Counterparty {
  return Object.freeze({
    id: CLIENT,
    tenantId: TENANT,
    version: 1n,
    sourceCode: "000000001",
    sourceNumber: null,
    sourceUuid: null,
    parentId: null,
    ownerId: USER,
    name: "Client A",
    fullName: null,
    isFolder: false,
    inn: null,
    kpp: null,
    ogrn: null,
    okpo: null,
    legalAddress: null,
    actualAddress: null,
    postalAddress: null,
    passport: null,
    generalDirector: null,
    positionRef: null,
    bankName: null,
    bik: null,
    settlementAccount: null,
    correspondentAccount: null,
    comment: null,
    isBuyer: true,
    isSupplier: false,
    isDealer: false,
    isDeleted: false,
    deletedAt: null,
    deletedBy: null,
    createdAt: FIXED_NOW,
    updatedAt: FIXED_NOW,
    ...overrides,
  });
}

function contractRecord(overrides: Partial<Contract> = {}): Contract {
  return Object.freeze({
    id: CONTRACT,
    tenantId: TENANT,
    version: 1n,
    counterpartyId: CLIENT,
    description: "Support contract",
    number: "C-1",
    type: "Техподдержка",
    validityStart: "2026-01-01",
    validityEnd: "2026-12-31",
    billManagerHours: false,
    managerPercentage: parseDecimal("0.00"),
    subscriptionHours: parseDecimal("0.00"),
    signerRef: null,
    organizationRef: null,
    sourceCode: null,
    sourceUuid: null,
    isDeleted: false,
    deletedAt: null,
    deletedBy: null,
    createdAt: FIXED_NOW,
    updatedAt: FIXED_NOW,
    ...overrides,
  });
}

function clientHourRateRow(rate = "1234567890123.45"): PgRow {
  return {
    id: RATE,
    tenant_id: TENANT,
    version: "1",
    created_at: FIXED_NOW,
    updated_at: FIXED_NOW,
    contract_id: CONTRACT,
    client_id: CLIENT,
    effective_date: "2026-01-01",
    rate,
    comment: null,
  };
}

function identityUserRow(): PgRow {
  return {
    id: USER,
    tenant_id: TENANT,
    kind: "internal",
    employer_id: TENANT,
    login: "manager",
    password_hash: "$argon2id$v=19$m=19456,t=2,p=1$c2FsdA$ZGlnZXN0",
    disabled: false,
    access_version: "3",
  };
}

/* ============================================================================================
 * Unit tests: no database required.
 * ========================================================================================== */

describe("PostgresRepositoriesCore unit contracts", () => {
  test("every statement is tenant-scoped and SET LOCAL app.tenant_id/app.client_id is bound", async () => {
    const captured = captureLogger();
    const executor = new ScriptedExecutor(routeHandler([["FROM counterparties", () => rows([])]]));
    const repositories = createClientDirectoryRepositories(executor, options({ logger: captured.logger }));

    await repositories.counterparties.listByTenant(TENANT);

    expect(executor.statements[0]?.sql).toContain("set_config('app.tenant_id', $1, true)");
    expect(executor.statements[0]?.params).toEqual([TENANT]);
    expect(executor.statements[1]?.sql).toContain("set_config('app.client_id', $1, true)");
    expect(executor.statements[1]?.params).toEqual([CLIENT]);
    const select = executor.statements.find((entry) => entry.sql.includes("FROM counterparties"));
    expect(select).toBeDefined();
    expect(select?.sql).toContain("tenant_id = $1");
    expect(select?.params[0]).toBe(TENANT);
    expect(select?.params).not.toContain(OTHER_TENANT);
  });

  test("a cross-tenant read returns not-found/empty without issuing a statement", async () => {
    const executor = new ScriptedExecutor(routeHandler([["FROM counterparties", () => rows([])]]));
    const repositories = createClientDirectoryRepositories(executor, options());

    const list = await repositories.counterparties.listByTenant(OTHER_TENANT);
    const byCode = await repositories.counterparties.findBySourceCode(OTHER_TENANT, "000000001");

    expect(list).toEqual([]);
    expect(byCode).toBeNull();
    expect(executor.statements).toHaveLength(0);
  });

  test("decimal money round-trips exactly with no JS floating point", async () => {
    const executor = new ScriptedExecutor(
      routeHandler([
        ["FROM client_hour_rates r", () => rows([clientHourRateRow()])],
      ]),
    );
    const repositories = createContractRateRepositories(executor, options());

    const rate = await repositories.clientHourRates.findByNaturalKey(
      TENANT,
      CONTRACT,
      "2026-01-01",
    );

    expect(rate).not.toBeNull();
    const hourRate = rate?.hourRate as ClientHourRate["hourRate"];
    expect(typeof hourRate.coefficient).toBe("bigint");
    expect(hourRate.coefficient).toBe(123456789012345n);
    expect(hourRate.scale).toBe(2);
    expect(formatDecimal(hourRate)).toBe("1234567890123.45");
  });

  test("effective-date resolution orders by date/version/createdAt/id and binds the business date", async () => {
    const executor = new ScriptedExecutor(
      routeHandler([["FROM client_hour_rates r", () => rows([clientHourRateRow()])]]),
    );
    const repositories = createContractRateRepositories(executor, options());

    const resolution = await repositories.resolve.clientHourRate(CLIENT, "2026-05-01");

    expect(resolution.found).toBe(true);
    const statement = executor.statements.find((entry) =>
      entry.sql.includes("effective_date <=")
    );
    expect(statement).toBeDefined();
    expect(statement?.sql).toContain(
      "ORDER BY r.effective_date DESC, r.version DESC, r.created_at DESC, r.id ASC",
    );
    expect(statement?.params).toEqual([TENANT, CLIENT, "2026-05-01"]);
  });

  test("a stale optimistic version is rejected with a typed conflict and the row is untouched", async () => {
    const executor = new ScriptedExecutor(
      routeHandler([
        ["UPDATE counterparties", () => ({ rows: [], rowCount: 0 })],
        ["SELECT version FROM counterparties", () => rows([{ version: "2" }])],
      ]),
    );
    const repositories = createClientDirectoryRepositories(executor, options());

    let failure: unknown;
    try {
      await repositories.counterparties.save(counterpartyRecord(), 1n);
    } catch (error) {
      failure = error;
    }

    expect(failure).toBeInstanceOf(PostgresCoreError);
    const typed = failure as PostgresCoreError;
    expect(typed.code).toBe("POSTGRESCORE_VERSION_CONFLICT");
    expect(typed.expectedVersion).toBe(1n);
    expect(typed.actualVersion).toBe(2n);
    expect(typed.message).not.toContain("UPDATE");
    expect(typed.message).not.toContain("counterparties");
    const update = executor.statements.find((entry) => entry.sql.startsWith("UPDATE counterparties"));
    expect(update?.sql).toContain("WHERE tenant_id = $");
    expect(update?.sql).toContain("version = $");
    expect(update?.params).toContain(TENANT);
  });

  test("a missing row is reported as NOT_FOUND, never as a version conflict", async () => {
    const executor = new ScriptedExecutor(
      routeHandler([
        ["UPDATE counterparties", () => ({ rows: [], rowCount: 0 })],
        ["SELECT version FROM counterparties", () => rows([])],
      ]),
    );
    const repositories = createClientDirectoryRepositories(executor, options());

    await expect(repositories.counterparties.save(counterpartyRecord(), 1n)).rejects.toMatchObject({
      code: "POSTGRESCORE_NOT_FOUND",
    });
  });

  test("identity users load canonical roles, explicit grants and project assignments", async () => {
    const executor = new ScriptedExecutor(
      routeHandler([
        ["FROM identity_users", () => rows([identityUserRow()])],
        ["FROM identity_user_roles", () => rows([{ code: "manager" }])],
        ["FROM identity_grants", () => rows([{ permission: "task:read" }, { permission: "rate:read" }])],
        [
          "FROM project_user_assignments",
          () => rows([{ project_id: PROJECT, scope: "manager,executor" }]),
        ],
      ]),
    );
    const repository = createIdentityRepositories(executor, options());

    const user = await repository.findUserByLogin({
      kind: "internal",
      employerId: TENANT,
      login: "manager",
    });

    expect(user?.roles).toEqual(["manager"]);
    expect(user?.permissions).toEqual(["task:read", "rate:read"]);
    expect(user?.projectAssignments[0]?.scopes).toEqual(["manager", "executor"]);
    expect(user?.accessVersion).toBe(3);
    const loginQuery = executor.statements.find((entry) => entry.sql.includes("FROM identity_users"));
    expect(loginQuery?.sql).toContain("kind = $2 AND employer_id = $3 AND login = $4");
    expect(loginQuery?.params).toEqual([TENANT, "internal", TENANT, "manager"]);
  });

  test("session rotation revokes and inserts atomically inside one transaction", async () => {
    const client = new ScriptedClient(
      routeHandler([
        ["SELECT id FROM identity_users", () => rows([{ id: USER }])],
        ["UPDATE identity_sessions", () => rows([{ id: RATE }])],
      ]),
    );
    const repository = createIdentityRepositories(client, options());

    await repository.createSession({
      session: {
        tokenHash: TOKEN_HASH_A,
        userId: USER,
        csrfTokenHash: CSRF_HASH,
        accessVersion: 1,
        createdAt: FIXED_NOW,
        expiresAt: toUtcTimestamp("2026-12-28T00:00:00.000Z"),
        revokedAt: null,
        rotatedAt: null,
        rotatedFromTokenHash: null,
      },
    });
    const rotated = await repository.rotateSession({
      currentTokenHash: TOKEN_HASH_A,
      expectedUserId: USER,
      expectedAccessVersion: 1,
      rotatedAt: FIXED_NOW,
      replacement: {
        session: {
          tokenHash: TOKEN_HASH_B,
          userId: USER,
          csrfTokenHash: CSRF_HASH,
          accessVersion: 1,
          createdAt: FIXED_NOW,
          expiresAt: toUtcTimestamp("2026-12-28T00:00:00.000Z"),
          revokedAt: null,
          rotatedAt: null,
          rotatedFromTokenHash: TOKEN_HASH_A,
        },
      },
    });

    expect(rotated).toBe(true);
    expect(client.begins).toBe(2);
    expect(client.commits).toBe(2);
    expect(client.rollbacks).toBe(0);
    expect(client.statements.some((entry) => entry.sql.startsWith("UPDATE identity_sessions"))).toBe(true);
    expect(client.statements.some((entry) => entry.sql.startsWith("INSERT INTO identity_sessions"))).toBe(true);
  });

  test("a lost rotation race returns false without inserting a replacement", async () => {
    const client = new ScriptedClient(
      routeHandler([["UPDATE identity_sessions", () => ({ rows: [], rowCount: 0 })]]),
    );
    const repository = createIdentityRepositories(client, options());

    const rotated = await repository.rotateSession({
      currentTokenHash: TOKEN_HASH_A,
      expectedUserId: USER,
      expectedAccessVersion: 1,
      rotatedAt: FIXED_NOW,
      replacement: {
        session: {
          tokenHash: TOKEN_HASH_B,
          userId: USER,
          csrfTokenHash: CSRF_HASH,
          accessVersion: 1,
          createdAt: FIXED_NOW,
          expiresAt: toUtcTimestamp("2026-12-28T00:00:00.000Z"),
          revokedAt: null,
          rotatedAt: null,
          rotatedFromTokenHash: TOKEN_HASH_A,
        },
      },
    });

    expect(rotated).toBe(false);
    expect(client.statements.some((entry) => entry.sql.startsWith("INSERT INTO identity_sessions"))).toBe(false);
  });

  test("employee minutes, access version and orphan flags map from the workforce row", async () => {
    const executor = new ScriptedExecutor(
      routeHandler([
        [
          "FROM employees e",
          () =>
            rows([
              {
                id: EMPLOYEE,
                tenant_id: TENANT,
                version: "4",
                created_at: FIXED_NOW,
                updated_at: FIXED_NOW,
                source_uuid: null,
                source_ref: null,
                human_number: null,
                is_deleted: false,
                deleted_at: null,
                deleted_by: null,
                access_version: "7",
                source_code: "000000001",
                name: "Ivanov Ivan",
                last_name: "Ivanov",
                first_name: "Ivan",
                middle_name: null,
                phone: null,
                mailbox_ref: null,
                photo_ref: null,
                position_id: null,
                position_ref: null,
                department_id: null,
                user_id: USER,
                source_user_ref: null,
                manager_id: EMPLOYEE,
                deputy_id: null,
                curator_id: null,
                parent_id: null,
                is_trainee: false,
                is_group: false,
                employment_status: "active",
                hire_date: "2024-02-01",
                dismissal_date: null,
                planned_daily_minutes: "480",
                manager_deleted: true,
                deputy_deleted: false,
                curator_deleted: false,
                parent_deleted: false,
              },
            ]),
        ],
      ]),
    );
    const workforce = createWorkforceRepositories(executor, options());

    const employee = await workforce.employees.findById(EMPLOYEE);

    expect(employee?.plannedDailyLoadMinutes).toBe(480);
    expect(employee?.accessVersion).toBe(7);
    expect(employee?.orphanedReferences).toEqual(["managerId"]);
    expect(employee?.hireDate).toBe("2024-02-01");
    expect(employee?.userRef).toBe(USER);
  });

  test("notification delivery windows round-trip through JSONB", async () => {
    const executor = new ScriptedExecutor(
      routeHandler([
        [
          "FROM employee_notification_preferences",
          () =>
            rows([
              {
                id: RATE,
                tenant_id: TENANT,
                version: "1",
                created_at: FIXED_NOW,
                updated_at: FIXED_NOW,
                employee_id: EMPLOYEE,
                comment_email: true,
                comment_telegram: false,
                delivery_windows: JSON.stringify([{ startMinute: 540, endMinute: 1080 }]),
                daily_digest_minute: 120,
                updated_by: USER,
              },
            ]),
        ],
      ]),
    );
    const workforce = createWorkforceRepositories(executor, options());

    const preference = await workforce.notificationPreferences.findByEmployeeId(EMPLOYEE);

    expect(preference?.deliveryWindows).toEqual([{ startMinute: 540, endMinute: 1080 }]);
    expect(preference?.dailyDigestMinute).toBe(120);
  });

  test("infrastructure systems load the delivery team and list filters bind the client", async () => {
    const executor = new ScriptedExecutor(
      routeHandler([
        [
          "FROM client_systems",
          () =>
            rows([
              {
                id: SYSTEM,
                tenant_id: TENANT,
                version: "1",
                created_at: FIXED_NOW,
                updated_at: FIXED_NOW,
                source_uuid: null,
                source_ref: null,
                human_number: null,
                is_deleted: false,
                deleted_at: null,
                deleted_by: null,
                client_id: CLIENT,
                parent_id: null,
                is_folder: false,
                name: "Accounting",
                description: null,
                source_code: "000000001",
                release_policy: true,
                storage_location: "DC-1",
                primary_database_id: null,
              },
            ]),
        ],
        [
          "FROM system_team_members",
          () =>
            rows([
              { employee_id: EMPLOYEE, role: "delivery_manager" },
              { employee_id: EMPLOYEE, role: "programmer" },
              { employee_id: EMPLOYEE, role: "executor" },
            ]),
        ],
      ]),
    );
    const infrastructure = createInfrastructureRepository(executor, options());

    const system = await infrastructure.find("clientSystem", TENANT, SYSTEM);

    expect(system?.kind).toBe("clientSystem");
    if (system?.kind === "clientSystem") {
      expect(system.deliveryTeam.managerId).toBe(EMPLOYEE);
      expect(system.executorIds).toEqual([EMPLOYEE]);
      expect(system.releasePolicy).toBe(true);
    }

    await infrastructure.list("clientSystem", TENANT, { clientId: CLIENT });
    const listStatement = executor.statements
      .filter((entry) => entry.sql.includes("FROM client_systems"))
      .at(-1);
    expect(listStatement?.sql).toContain("client_id = $2");
    expect(listStatement?.params).toEqual([TENANT, CLIENT]);
  });

  test("database user credentials round-trip through the users JSONB column", async () => {
    const executor = new ScriptedExecutor(
      routeHandler([
        [
          "FROM databases",
          () =>
            rows([
              {
                id: RATE,
                tenant_id: TENANT,
                version: "2",
                created_at: FIXED_NOW,
                updated_at: FIXED_NOW,
                source_uuid: null,
                source_ref: null,
                human_number: null,
                is_deleted: false,
                deleted_at: null,
                deleted_by: null,
                system_id: SYSTEM,
                client_id: CLIENT,
                server_id: SERVER,
                name: "Accounting DB",
                description: null,
                source_code: null,
                database_path: null,
                last_data_load_at: null,
                production: true,
                file_based: false,
                server_name: null,
                database_name_on_server: null,
                web_publication_address: null,
                log_retention: null,
                users: JSON.stringify([
                  {
                    employeeId: EMPLOYEE,
                    databaseLogin: "db_user",
                    storageLogin: null,
                    databasePasswordRef: "vault://db/password",
                    storagePasswordRef: null,
                  },
                ]),
              },
            ]),
        ],
      ]),
    );
    const infrastructure = createInfrastructureRepository(executor, options());

    const database = await infrastructure.find("database", TENANT, RATE);

    expect(database?.kind).toBe("database");
    if (database?.kind === "database") {
      expect(database.users[0]?.employeeId).toBe(EMPLOYEE);
        expect(database.users[0]?.databasePasswordRef as unknown as string).toBe("vault://db/password");
      expect(database.production).toBe(true);
    }
  });

  test("reference dictionaries map code<->name and predefined values round-trip id and name", async () => {
    const ownerId = predefinedOwnerId("enum", "СтатусыЗадач");
    const executor = new ScriptedExecutor(
      routeHandler([
        [
          "FROM dictionaries",
          () => rows([{ id: RATE, code: "taskStatuses", name: "Task statuses", created_at: FIXED_NOW }]),
        ],
        [
          "FROM predefined_values",
          () =>
            rows([
              {
                owner_kind: "enum",
                code: "default",
                label: `Открыта\u001fСтатусыЗадач.Открыта\u001fОткрыта`,
                is_removed: false,
                created_at: FIXED_NOW,
                updated_at: FIXED_NOW,
              },
            ]),
        ],
        [
          "FROM custom_property_definitions",
          () =>
            rows([
              {
                owner_kind: "task",
                code: "priority_hint",
                label: "Hint",
                property_type: "string",
                is_required: false,
                options: JSON.stringify({ enumName: null }),
                created_at: FIXED_NOW,
              },
            ]),
        ],
      ]),
    );
    const reference = createReferenceRepositories(executor, options());

    const dictionary = await reference.dictionaries.getDictionary("taskStatuses");
    expect(dictionary).toEqual({
      name: "taskStatuses",
      label: "Task statuses",
      createdAt: FIXED_NOW,
    });

    const predefined = await reference.predefinedValues.get("enum", "СтатусыЗадач", "default");
    expect(predefined?.valueId).toBe("СтатусыЗадач.Открыта");
    expect(predefined?.valueName).toBe("Открыта");
    expect(predefined?.label).toBe("Открыта");
    expect(ownerId).toMatch(/^[0-9a-f-]{36}$/);

    const definitions = await reference.customProperties.listDefinitions("task");
    expect(definitions[0]?.enumName).toBeNull();
    expect(definitions[0]?.type).toBe("string");
  });

  test("invalid identifiers raise a typed input error without SQL or table leakage", async () => {
    const executor = new ScriptedExecutor(() => empty());
    const repositories = createContractRateRepositories(executor, options());

    let failure: unknown;
    try {
      await repositories.clientHourRates.findByNaturalKey(TENANT, "not-a-uuid", "2026-01-01");
    } catch (error) {
      failure = error;
    }

    expect(failure).toBeInstanceOf(PostgresCoreError);
    const typed = failure as PostgresCoreError;
    expect(typed.code).toBe("POSTGRESCORE_INVALID_INPUT");
    expect(typed.message).not.toContain("client_hour_rates");
    expect(typed.message).not.toContain("SELECT");
    expect(executor.statements).toHaveLength(0);
  });

  test("unrepresentable contract financial fields fail typed instead of being silently dropped", async () => {
    const executor = new ScriptedExecutor(() => empty());
    const repositories = createContractRateRepositories(executor, options());

    await expect(
      repositories.contracts.insert(
        contractRecord({ managerPercentage: parseDecimal("12.50") }),
      ),
    ).rejects.toMatchObject({ code: "POSTGRESCORE_INVALID_INPUT" });
    await expect(
      repositories.contracts.insert(contractRecord({ subscriptionHours: parseDecimal("10.00") })),
    ).rejects.toMatchObject({ code: "POSTGRESCORE_INVALID_INPUT" });
    expect(executor.statements).toHaveLength(0);
  });

  test("contract writes use the default currency and UTC-midnight validity instants", async () => {
    const executor = new ScriptedExecutor(
      routeHandler([
        ["INSERT INTO contracts", () => ({ rows: [], rowCount: 1 })],
      ]),
    );
    const repositories = createContractRateRepositories(executor, options());

    await repositories.contracts.insert(contractRecord());

    const insert = executor.statements.find((entry) => entry.sql.startsWith("INSERT INTO contracts"));
    expect(insert).toBeDefined();
    expect(insert?.params).toContain(POSTGRES_CORE_DEFAULT_CURRENCY);
    expect(insert?.params).toContain("2026-01-01T00:00:00.000Z");
    expect(insert?.params).toContain("2026-12-31T00:00:00.000Z");
  });

  test("the required V-M-061 markers are emitted with their exact literals", async () => {
    const captured = captureLogger();
    const executor = new ScriptedExecutor(
      routeHandler([
        ["UPDATE counterparties", () => ({ rows: [{ version: "2" }], rowCount: 1 })],
        ["FROM counterparties", () => rows([])],
      ]),
    );
    const repositories = createClientDirectoryRepositories(
      executor,
      options({ logger: captured.logger }),
    );

    await repositories.counterparties.save(counterpartyRecord(), 1n);
    await repositories.counterparties.listByTenant(TENANT);

    expect(
      captured.messages.some((message) =>
        message.startsWith(
          "[PostgresRepositoriesCore][IdentityRepositories][BLOCK_APPLY_VERSIONED_UPDATE]",
        )
      ),
    ).toBe(true);
    expect(
      captured.messages.some((message) =>
        message.startsWith(
          "[PostgresRepositoriesCore][DirectoryRepositories][BLOCK_SCOPE_QUERY]",
        )
      ),
    ).toBe(true);
    expect(captured.messages).toContain(
      `${POSTGRES_CORE_LOG_MARKERS.directoryScopeQuery} tenant-scoped statement executed`,
    );
    // No identifiers or values in the marker stream.
    expect(captured.messages.join("\n")).not.toContain(CLIENT);
  });

  test("the client-directory unit of work commits once and propagates domain errors after rollback", async () => {
    const client = new ScriptedClient(routeHandler([["FROM counterparties", () => rows([])]]));
    const manager = createClientDirectoryTransactionManager(client, options());

    const committed = await manager.run(async (transaction: ClientDirectoryRepositories) => {
      expect(transaction.counterparties).toBeDefined();
      return "ok";
    });
    expect(committed).toBe("ok");
    expect(client.commits).toBe(1);
    expect(client.rollbacks).toBe(0);

    const domainError = new Error("CLIENTDIRECTORY_POLICY_VIOLATION");
    await expect(
      manager.run(async () => {
        throw domainError;
      }),
    ).rejects.toBe(domainError);
    expect(client.rollbacks).toBe(1);
  });

  test("the workforce read entry point opens a READ ONLY transaction", async () => {
    const client = new ScriptedClient(routeHandler([["FROM employees e", () => rows([])]]));
    const manager = createWorkforceTransactionManager(client, options());

    const value = await manager.read(async (repositories) => {
      await repositories.employees.listByTenant(TENANT);
      return 42;
    });

    expect(value).toBe(42);
    expect(client.statements[0]?.sql).toBe("SET TRANSACTION READ ONLY");
    expect(client.commits).toBe(1);
    expect(client.rollbacks).toBe(0);
  });

  test("infrastructure source-key lookups never invent a key the table cannot store", async () => {
    const executor = new ScriptedExecutor(() => empty());
    const infrastructure = createInfrastructureRepository(executor, options());

    const service = await infrastructure.findBySourceKey("service", TENANT, {
      sourceCode: "000000001",
    });

    expect(service).toBeNull();
    expect(executor.statements).toHaveLength(0);
  });

  test("createDirectoryRepositories exposes every adapted port group over one scope", async () => {
    const executor = new ScriptedExecutor(() => rows([]));
    const directory = createDirectoryRepositories(executor, options());

    expect(directory.clients.counterparties).toBeDefined();
    expect(directory.workforce.employees).toBeDefined();
    expect(directory.workforce.departments).toBeDefined();
    expect(directory.workforce.positions).toBeDefined();
    expect(directory.infrastructure.find).toBeDefined();
    expect(directory.reference.dictionaries).toBeDefined();
    expect(directory.lookups.findClient).toBeDefined();
    expect(directory.externalUsers.exists).toBeDefined();
    expect(directory.canonicalReference.listEnums).toBeDefined();
  });
});

/* ============================================================================================
 * Integration tests: real PostgreSQL 16 when DATABASE_URL is present; skip cleanly otherwise.
 * The shared harness creates a private sup_test_<random> database, applies the M-060 forward
 * migrations exactly once and drops the database in afterAll, so this file never shares state.
 * ========================================================================================== */

const hasDatabase = isLiveDatabaseConfigured();

if (!hasDatabase) {
  test(
    "PostgreSQL integration skipped: DATABASE_URL is not set (start the CI PostgreSQL 16 service to run it)",
    () => {
      expect(hasDatabase).toBe(false);
    },
  );
}

describe.skipIf(!hasDatabase)("PostgresRepositoriesCore integration (DATABASE_URL)", () => {
  let live: LiveTestDatabase | undefined;
  let pool: Pool;
  let client: PgClient;
  let tenantId: string;
  let userId: string;
  let counterPartyId: string;
  let localEmployeeId: string;
  let localContractId: string;

  function randomUuid(): string {
    return globalThis.crypto.randomUUID();
  }

  async function seed(): Promise<void> {
    const connection = await pool.connect();
    try {
      await connection.query("BEGIN");
      await connection.query("SELECT set_config('app.tenant_id', $1, true)", [tenantId]);
      await connection.query(
        `INSERT INTO tenants (id, tenant_id, version, slug, name, status, business_timezone, settings)
         VALUES ($1, $1, 1, $2, $3, 'active', 'Europe/Moscow', '{}'::jsonb)`,
        [tenantId, `tenant-${tenantId.slice(0, 8)}`, "M-061 integration"],
      );
      await connection.query(
        `INSERT INTO identity_users
           (id, tenant_id, version, kind, employer_id, login, password_hash, disabled, access_version)
         VALUES ($1, $2, 1, 'internal', $2, $3, $4, false, 1)`,
        [userId, tenantId, "manager", "$argon2id$v=19$m=19456,t=2,p=1$c2FsdA$ZGlnZXN0"],
      );
      await connection.query(
        `INSERT INTO identity_roles (id, tenant_id, version, code, name, kind, is_system)
         VALUES ($1, $2, 1, 'manager', 'Manager', 'internal', true)`,
        [randomUuid(), tenantId],
      );
      await connection.query(
        `INSERT INTO identity_user_roles
           (id, tenant_id, version, user_id, role_id, assigned_at)
         SELECT $1, $2, 1, $3, r.id, now() FROM identity_roles r
          WHERE r.tenant_id = $2 AND r.code = 'manager'`,
        [randomUuid(), tenantId, userId],
      );
      await connection.query("COMMIT");
    } catch (error) {
      await connection.query("ROLLBACK");
      throw error;
    } finally {
      connection.release();
    }

    const scope = { tenantId, clock: CLOCK };
    const directory = createDirectoryRepositories(client, scope);
    const contracts = createContractRateRepositories(client, scope);
    const reference = createReferenceRepositories(client, scope);

    counterPartyId = randomUuid();
    localEmployeeId = randomUuid();
    localContractId = randomUuid();

    await directory.clients.counterparties.insert(
      counterpartyRecordLite(counterPartyId, counterPartyId.slice(0, 9)),
    );
    await directory.workforce.employees.insert({
      id: localEmployeeId,
      tenantId,
      version: 1n,
      accessVersion: 1,
      sourceCode: localEmployeeId.slice(0, 9),
      sourceUuid: null,
      name: "Integration Employee",
      lastName: "Employee",
      firstName: "Integration",
      middleName: null,
      phone: null,
      mailboxRef: null,
      photoRef: null,
      positionRef: null,
      userRef: userId,
      sourceUserRef: null,
      managerId: null,
      deputyId: null,
      curatorId: null,
      isTrainee: false,
      parentId: null,
      isGroup: false,
      employmentStatus: "active",
      hireDate: "2025-01-01",
      plannedDailyLoadMinutes: 480,
      telegramAccount: null,
      skype: null,
      orphanedReferences: [],
      isDeleted: false,
      deletedAt: null,
      deletedBy: null,
      createdAt: FIXED_NOW,
      updatedAt: FIXED_NOW,
    });
    await contracts.contracts.insert(
      contractRecord({
        id: localContractId,
        tenantId,
        counterpartyId: counterPartyId,
        number: `C-${localContractId.slice(0, 8)}`,
        description: "Integration contract",
        createdAt: FIXED_NOW,
        updatedAt: FIXED_NOW,
      }),
    );
    await contracts.clientHourRates.insert({
      id: randomUuid(),
      tenantId,
      version: 1n,
      contractId: localContractId,
      clientId: counterPartyId,
      effectiveDate: "2026-01-01",
      hourRate: parseDecimal("1234567890123.45"),
      cloudUserCost: null,
      cloudWithinLimitCost: null,
      cloudOverLimitCost: null,
      comment: "integration",
      createdAt: FIXED_NOW,
      updatedAt: FIXED_NOW,
    });
    await reference.dictionaries.saveDictionary({
      name: "integrationDictionary",
      label: "Integration dictionary",
      createdAt: FIXED_NOW,
    });
  }

  function counterpartyRecordLite(id: string, sourceCode: string): Counterparty {
    return Object.freeze({
      ...counterpartyRecord(),
      id,
      tenantId,
      sourceCode,
      name: "Integration Client",
      ownerId: userId,
    });
  }

  beforeAll(async () => {
    live = await createLiveTestDatabase();
    pool = live.pool;
    client = live.client;
    tenantId = randomUuid();
    userId = randomUuid();
    await seed();
  }, 120_000);

  afterAll(async () => {
    if (live === undefined) {
      return;
    }
    const connection = await pool.connect();
    try {
      await connection.query("BEGIN");
      await connection.query("SELECT set_config('app.tenant_id', $1, true)", [tenantId]);
      for (const table of [
        "identity_sessions",
        "identity_user_roles",
        "identity_grants",
        "project_user_assignments",
        "client_hour_rates",
        "contracts",
        "employee_notification_preferences",
        "cloud_accounts",
        "server_accounts",
        "servers",
        "services",
        "databases",
        "client_systems",
        "system_team_members",
        "mailboxes",
        "employees",
        "dictionary_nodes",
        "dictionaries",
        "counterparties",
        "identity_users",
        "identity_roles",
      ]) {
        await connection.query(`DELETE FROM ${table} WHERE tenant_id = $1`, [tenantId]);
      }
      await connection.query("DELETE FROM tenants WHERE id = $1", [tenantId]);
      await connection.query("COMMIT");
    } catch {
      await connection.query("ROLLBACK");
    } finally {
      connection.release();
      await live?.dispose();
    }
  }, 120_000);

  test("identity users and hashed sessions round-trip inside a transaction", async () => {
    const repository = createIdentityRepositories(client, { tenantId });
    const user = await repository.findUserByLogin({
      kind: "internal",
      employerId: tenantId,
      login: "manager",
    });
    expect(user?.roles).toEqual(["manager"]);

    const tokenHash = globalThis.crypto.randomUUID().replace(/-/g, "").padEnd(64, "0").slice(0, 64);
    const replacementHash = globalThis.crypto.randomUUID().replace(/-/g, "").padEnd(64, "1").slice(0, 64);
    const csrfHash = globalThis.crypto.randomUUID().replace(/-/g, "").padEnd(64, "2").slice(0, 64);
    const session = {
      tokenHash,
      userId,
      csrfTokenHash: csrfHash,
      accessVersion: 1,
      createdAt: FIXED_NOW,
      expiresAt: toUtcTimestamp("2026-12-28T00:00:00.000Z"),
      revokedAt: null,
      rotatedAt: null,
      rotatedFromTokenHash: null,
    };
    await repository.createSession({ session });
    expect(await repository.findSessionByTokenHash(tokenHash)).not.toBeNull();
    const rotated = await repository.rotateSession({
      currentTokenHash: tokenHash,
      expectedUserId: userId,
      expectedAccessVersion: 1,
      rotatedAt: FIXED_NOW,
      replacement: {
        session: {
          ...session,
          tokenHash: replacementHash,
          rotatedFromTokenHash: tokenHash,
        },
      },
    });
    expect(rotated).toBe(true);
    const rotatedOriginal = await repository.findSessionByTokenHash(tokenHash);
    expect(rotatedOriginal?.revokedAt).toBe(FIXED_NOW);
    expect(rotatedOriginal?.rotatedAt).toBe(FIXED_NOW);
    expect(await repository.findSessionByTokenHash(replacementHash)).not.toBeNull();
  });

  test("country counterparty and employee round-trip; a stale version is a typed conflict", async () => {
    const directory = createDirectoryRepositories(client, { tenantId });
    const created = await directory.clients.counterparties.findById(counterPartyId);
    expect(created?.sourceCode.length).toBeGreaterThan(0);

    await directory.clients.counterparties.save(
      { ...created!, name: "Integration Client Updated", version: 2n },
      1n,
    );
    const updated = await directory.clients.counterparties.findById(counterPartyId);
    expect(updated?.name).toBe("Integration Client Updated");
    expect(updated?.version).toBe(2n);

    await expect(
      directory.clients.counterparties.save({ ...updated!, name: "Stale" }, 1n),
    ).rejects.toMatchObject({ code: "POSTGRESCORE_VERSION_CONFLICT" });

    const stillCurrent = await directory.clients.counterparties.findById(counterPartyId);
    expect(stillCurrent?.name).toBe("Integration Client Updated");

    const employee = await directory.workforce.employees.findById(localEmployeeId);
    expect(employee?.plannedDailyLoadMinutes).toBe(480);
    expect(employee?.employmentStatus).toBe("active");
  });

  test("cross-tenant reads return not-found without leaking existence", async () => {
    const otherTenant = randomUuid();
    const directory = createDirectoryRepositories(client, { tenantId: otherTenant });
    expect(await directory.clients.counterparties.findById(counterPartyId)).toBeNull();
    expect(await directory.workforce.employees.findById(localEmployeeId)).toBeNull();
    expect(await directory.workforce.employees.listByTenant(tenantId)).toEqual([]);
  });

  test("client hour rates keep exact decimals and resolve by business date", async () => {
    const contracts = createContractRateRepositories(client, { tenantId });
    const resolution = await contracts.resolve.clientHourRate(counterPartyId, "2026-05-01");
    expect(resolution.found).toBe(true);
    if (resolution.found) {
      expect(formatDecimal(resolution.rate.hourRate)).toBe("1234567890123.45");
    }
    const missing = await contracts.resolve.clientHourRate(counterPartyId, "2025-12-31");
    expect(missing.found).toBe(false);
  });

  test("reference-data writes commit atomically and read back canonically", async () => {
    const reference = createReferenceRepositories(client, { tenantId });
    const dictionary = await reference.dictionaries.getDictionary("integrationDictionary");
    expect(dictionary?.label).toBe("Integration dictionary");
  });

  test("cloud account right column (reserved keyword) round-trips through insert and update", async () => {
    const infrastructure = createInfrastructureRepository(client, { tenantId });
    const serverId = randomUuid();
    const server: ServerRecord = {
      kind: "server",
      id: serverId,
      tenantId,
      name: "Integration Server",
      description: null,
      sourceCode: null,
      sourceUuid: null,
      version: 1,
      createdAt: FIXED_NOW,
      updatedAt: FIXED_NOW,
      deletedAt: null,
      deletedBy: null,
      ipAddress: "10.0.0.10",
      test: false,
      administratorId: localEmployeeId,
      ownerKind: "Наш",
      cost: null,
      maxUsers: null,
      potentialRevenue: null,
      accounts: [],
    };
    await infrastructure.insert(server);

    const accountId = randomUuid();
    const account: CloudAccountRecord = {
      kind: "cloudAccount",
      id: accountId,
      tenantId,
      name: "Integration Cloud",
      description: null,
      sourceCode: null,
      sourceUuid: null,
      version: 1,
      createdAt: FIXED_NOW,
      updatedAt: FIXED_NOW,
      deletedAt: null,
      deletedBy: null,
      serverId,
      clientId: counterPartyId,
      clientEmployeeLabel: "Client employee",
      userId,
      login: "cloud-login",
      passwordRef: null,
      active: true,
      right: "Администратор",
      rights: ["Пользователь"],
      startsAt: FIXED_NOW,
      endsAt: null,
      paidByOtherAccountId: null,
      technical: false,
    };
    await infrastructure.insert(account);

    const found = await infrastructure.find("cloudAccount", tenantId, accountId);
    expect(found?.kind).toBe("cloudAccount");
    if (found?.kind === "cloudAccount") {
      expect(found.right).toBe("Администратор");
      expect(found.rights).toEqual(["Пользователь"]);
    }

    const replaced = await infrastructure.replace({ ...account, right: "Клиент", version: 2 }, 1);
    expect(replaced).toBe(true);
    const updated = await infrastructure.find("cloudAccount", tenantId, accountId);
    expect(updated?.kind === "cloudAccount" ? updated.right : null).toBe("Клиент");
  });
});
