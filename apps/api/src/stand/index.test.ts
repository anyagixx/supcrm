// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Verify the M-067 stand logic and the M-077 billing/directory wiring with injected fakes: configuration
//          validation, ordered plan with health gates, smoke failure reporting, reset idempotency, secret-free
//          artifacts, marker hygiene, the SQL-backed delivery reference ports, effective-dated rate resolution,
//          missing-rate refusal, atomic ledger post/replace/unpost and directory display-name lookups.
// SCOPE: Pure unit tests over apps/api/src/stand/index.ts, ./reference-ports.ts and ./composition.ts; no Docker, network,
//        PostgreSQL or filesystem access (the reference-port tests use a fake SQL client, the billing ports use the
//        M-030 in-memory LedgerStore).
// DEPENDS: M-067 and M-077 stand modules only.
// LINKS: docs/modules/M-067.xml; docs/verification/V-M-067.xml; docs/modules/M-077.xml; docs/verification/V-M-077.xml.
// END_MODULE_CONTRACT

import { describe, expect, test } from "bun:test";
import {
  createDatabaseFoundation,
  formatDecimal,
  parseDecimal,
  SYSTEM_CLOCK,
} from "@sup/data/foundation";
import {
  buildTimesheetBridgeMovements,
  createInMemoryLedgerStore,
  type BridgeRegisterPosting,
  type LedgerRecorderRef,
} from "@sup/data/ledger";
import {
  createInMemoryBillingCalendarPort,
  createInMemoryBillingClientPort,
  createInMemoryBillingProjectPort,
  createInMemoryBillingRfcPort,
  createInMemoryBillingTaskPort,
  createInMemoryBillingTimePort,
  createInMemoryTimeSheetBillingStore,
  createTimeSheetBilling,
  isTimeSheetBillingError,
  type CreateTimeSheetInput,
  type TimeSheetBilling,
  type TimeSheetBillingActor,
  type TimeSheetBillingTransaction,
} from "@sup/domain/billing";
import { createIdentityAccess, createInMemoryIdentityRepository } from "@sup/domain/identity";
import {
  createStandAuthPort,
  createStandBillingLedgerPort,
  createStandBillingRatePort,
  createStandDirectoryPorts,
  createStandServices,
} from "./composition";
import {
  createProblemReferencePorts,
  createProjectReferencePorts,
  createReleaseReferencePorts,
  createRfcReferencePorts,
  createStandSql,
  createTaskReferencePorts,
  type StandSql,
} from "./reference-ports";
import {
  DEMO_STAND_LOG_MARKERS,
  STAND_ERROR_CODES,
  STAND_SEED_KEY,
  STAND_SEED_PROFILE,
  DemoStandError,
  describeStandConfiguration,
  isDemoStandError,
  planStandDeployment,
  resetStandData,
  runStandSmoke,
  validateStandConfiguration,
  type StandConfiguration,
  type StandHttpRequest,
  type StandHttpResponse,
  type StandRuntime,
  type StandSmokeAccount,
} from "./index";

function baseConfiguration(overrides: Partial<StandConfiguration> = {}): StandConfiguration {
  return {
    environment: "staging",
    businessTimeZone: "Europe/Moscow",
    publicHost: "2.29.123.24",
    httpPort: 80,
    httpsPort: 443,
    tlsMode: "auto",
    databaseUrlRef: "env:DATABASE_URL",
    sessionSecretRef: "env:SESSION_SECRET",
    demoPasswordRef: "env:SUP_DEMO_PASSWORD",
    images: {
      api: "ghcr.io/sup/sup-api:0.1.0",
      web: "ghcr.io/sup/sup-web:0.1.0",
      postgres: "postgres:16-alpine",
      caddy: "caddy:2.10-alpine",
    },
    volumeName: "sup_pgdata",
    seedProfile: STAND_SEED_PROFILE,
    seedKey: STAND_SEED_KEY,
    migrateOnBoot: true,
    seedOnBoot: true,
    backupDirectory: "/var/backups/sup-stand",
    ...overrides,
  };
}

function expectDemoStandError(
  run: () => unknown,
  code: (typeof STAND_ERROR_CODES)[keyof typeof STAND_ERROR_CODES],
  field?: string,
): DemoStandError {
  try {
    run();
  } catch (error) {
    expect(isDemoStandError(error)).toBe(true);
    const typed = error as DemoStandError;
    expect(typed.code).toBe(code);
    if (field !== undefined) expect(typed.field).toBe(field);
    return typed;
  }
  throw new Error(`Expected DEMOSTAND error ${code}`);
}

async function expectAsyncDemoStandError(
  run: () => Promise<unknown>,
  code: (typeof STAND_ERROR_CODES)[keyof typeof STAND_ERROR_CODES],
): Promise<DemoStandError> {
  try {
    await run();
  } catch (error) {
    expect(isDemoStandError(error)).toBe(true);
    const typed = error as DemoStandError;
    expect(typed.code).toBe(code);
    return typed;
  }
  throw new Error(`Expected DEMOSTAND error ${code}`);
}

function capturingLogger(): { logger: { info: (message: string) => void }; lines: string[] } {
  const lines: string[] = [];
  return { logger: { info: (message: string) => lines.push(message) }, lines };
}

const DEMO_ACCOUNTS: readonly StandSmokeAccount[] = Object.freeze([
  Object.freeze({
    role: "manager",
    kind: "internal" as const,
    employerId: "11111111-1111-4111-8111-111111111111",
    login: "demo.manager",
    password: "sup-stand-2026",
  }),
  Object.freeze({
    role: "client",
    kind: "client" as const,
    employerId: "22222222-2222-4222-8222-222222222222",
    login: "demo.client",
    password: "sup-stand-2026",
  }),
]);

interface RecordedRequest {
  readonly request: StandHttpRequest;
}

function ok(body: unknown): StandHttpResponse {
  return { status: 200, body };
}

function createFakeProbe(
  overrides: Partial<Record<string, StandHttpResponse>> = {},
): {
  probe: (request: StandHttpRequest) => Promise<StandHttpResponse>;
  requests: RecordedRequest[];
} {
  const requests: RecordedRequest[] = [];
  const routes: Record<string, StandHttpResponse> = {
    "GET /healthz": ok({ status: "ok" }),
    "GET /readyz": ok({ status: "ready" }),
    "POST /api/v1/session/login": ok({
      token: "t".repeat(43),
      csrfToken: "c".repeat(43),
      expiresAt: "2026-01-01T00:00:00.000Z",
      actor: { id: "actor" },
    }),
    "GET /api/v1/tasks?page=1&pageSize=5": ok({
      rows: [
        {
          id: "33333333-3333-4333-8333-333333333333",
          version: "2",
          status: "ПостановкаЗадачи",
          name: "Демо-задача",
        },
      ],
      total: 1,
      page: 1,
      pageSize: 5,
    }),
    "GET /api/v1/tasks/board?page=1&pageSize=5": ok([]),
    "GET /api/v1/tasks/kpis?role=manager": ok([]),
    "GET /api/v1/client/projects": ok([]),
    "GET /api/v1/reports": ok([{ id: "manager.kanban" }]),
    "POST /api/v1/reports/query": ok({ rows: [] }),
    ...overrides,
  };
  return {
    requests,
    probe: async (request: StandHttpRequest): Promise<StandHttpResponse> => {
      requests.push({ request });
      if (request.method === "POST" && request.path.endsWith("/transition")) {
        return ok({ ok: true });
      }
      const route = `${request.method} ${request.path}`;
      const response = routes[route];
      if (response === undefined) {
        return { status: 404, body: { error: { code: "NOT_FOUND" } } };
      }
      return response;
    },
  };
}

/** No artifact, report or log line may contain a credential or a connection URL. */
function expectNoSecrets(serialized: string): void {
  expect(serialized).not.toMatch(/postgres(?:ql)?:\/\//i);
  expect(serialized).not.toMatch(/\$argon2(?:id|i|d)?\$/i);
  expect(serialized).not.toMatch(/sup-stand-\d{4}/i);
  expect(serialized).not.toContain("password=");
  expect(serialized).not.toContain("secret=");
}

describe("M-067 configuration validation", () => {
  test("accepts the documented stand configuration and returns a redacted digest", () => {
    const validated = validateStandConfiguration(baseConfiguration());
    expect(validated.configuration.seedProfile).toBe("large");
    expect(validated.configuration.seedKey).toBe("sup-stand-v1");
    expect(validated.digest).toMatch(/^[a-f0-9]{64}$/);
    expect(validated.warnings).toEqual([]);
    expect(Object.isFrozen(validated.configuration)).toBe(true);
  });

  test("rejects a raw database URL instead of an environment reference", () => {
    expectDemoStandError(
      () =>
        validateStandConfiguration(
          baseConfiguration({ databaseUrlRef: "postgres://sup:pw@db:5432/sup" }),
        ),
      STAND_ERROR_CODES.invalidInput,
      "databaseUrlRef",
    );
  });

  test("rejects an embedded demo password even inside an image tag", () => {
    expectDemoStandError(
      () =>
        validateStandConfiguration(
          baseConfiguration({
            images: {
              api: "ghcr.io/sup/sup-api:sup-stand-2026",
              web: "ghcr.io/sup/sup-web:0.1.0",
              postgres: "postgres:16-alpine",
              caddy: "caddy:2.10-alpine",
            },
          }),
        ),
      STAND_ERROR_CODES.invalidInput,
      "images.api",
    );
  });

  test("rejects a non-16 PostgreSQL major version as a precondition failure", () => {
    expectDemoStandError(
      () =>
        validateStandConfiguration(
          baseConfiguration({
            images: {
              api: "ghcr.io/sup/sup-api:0.1.0",
              web: "ghcr.io/sup/sup-web:0.1.0",
              postgres: "postgres:15-alpine",
              caddy: "caddy:2.10-alpine",
            },
          }),
        ),
      STAND_ERROR_CODES.preconditionFailed,
      "images.postgres",
    );
  });

  test("rejects seeding without migrating, TLS without a port and unsafe backups", () => {
    expectDemoStandError(
      () => validateStandConfiguration(baseConfiguration({ seedOnBoot: true, migrateOnBoot: false })),
      STAND_ERROR_CODES.invalidInput,
      "seedOnBoot",
    );
    expectDemoStandError(
      () => validateStandConfiguration(baseConfiguration({ tlsMode: "auto", httpsPort: null })),
      STAND_ERROR_CODES.invalidInput,
      "httpsPort",
    );
    expectDemoStandError(
      () => validateStandConfiguration(baseConfiguration({ backupDirectory: "/" })),
      STAND_ERROR_CODES.invalidInput,
      "backupDirectory",
    );
    expectDemoStandError(
      () => validateStandConfiguration(baseConfiguration({ publicHost: "https://2.29.123.24" })),
      STAND_ERROR_CODES.invalidInput,
      "publicHost",
    );
    expectDemoStandError(
      () => validateStandConfiguration(baseConfiguration({ volumeName: "Sup Volume" })),
      STAND_ERROR_CODES.invalidInput,
      "volumeName",
    );
  });

  test("the redacted configuration description carries references only", () => {
    const description = describeStandConfiguration(baseConfiguration());
    const serialized = JSON.stringify(description);
    expect(description["databaseUrlRef"]).toBe("env:DATABASE_URL");
    expect(description["demoPasswordRef"]).toBe("env:SUP_DEMO_PASSWORD");
    expectNoSecrets(serialized);
  });
});

describe("M-067 deployment plan", () => {
  test("plans the ordered postgres/migrate/seed/api/web/caddy chain with health gates", async () => {
    const { logger, lines } = capturingLogger();
    const plan = await planStandDeployment(baseConfiguration(), {}, { logger });
    expect(plan.serviceOrder).toEqual(["postgres", "migrate", "seed", "api", "web", "caddy"]);
    expect(plan.steps).toHaveLength(6);
    for (const step of plan.steps) {
      expect(step.healthGate.timeoutSeconds).toBeGreaterThan(0);
      expect(step.healthGate.remediation.length).toBeGreaterThan(0);
    }
    const postgres = plan.steps[0];
    const migrate = plan.steps[1];
    const seed = plan.steps[2];
    const api = plan.steps[3];
    const caddy = plan.steps[5];
    expect(postgres?.healthGate.kind).toBe("postgres-ready");
    expect(postgres?.volumes[0]).toBe("sup_pgdata:/var/lib/postgresql/data");
    expect(migrate?.kind).toBe("one-shot");
    expect(migrate?.dependsOn).toEqual(["postgres"]);
    expect(seed?.dependsOn).toEqual(["migrate"]);
    expect(api?.healthGate.path).toBe("/readyz");
    expect(api?.dependsOn).toEqual(["seed"]);
    expect(caddy?.dependsOn).toEqual(["api", "web"]);
    expect(plan.ports).toEqual([80, 443]);
    expect(Object.isFrozen(plan)).toBe(true);
    expect(lines).toContain(
      `${DEMO_STAND_LOG_MARKERS.validateConfiguration} validating stand configuration`,
    );
    expectNoSecrets(JSON.stringify(plan));
    expectNoSecrets(lines.join("\n"));
  });

  test("is deterministic for the same configuration and clock", async () => {
    const now = () => new Date("2026-01-01T00:00:00.000Z");
    const first = await planStandDeployment(baseConfiguration(), { now });
    const second = await planStandDeployment(baseConfiguration(), { now });
    expect(second.id).toBe(first.id);
    expect(second.configurationDigest).toBe(first.configurationDigest);
    expect(second.generatedAt).toBe("2026-01-01T00:00:00.000Z");
  });

  test("aborts before deployment when an image is missing", async () => {
    let probed = 0;
    const runtime: StandRuntime = {
      imageExists: async (image: string) => {
        probed += 1;
        return image !== "ghcr.io/sup/sup-web:0.1.0";
      },
    };
    const error = await expectAsyncDemoStandError(
      () => planStandDeployment(baseConfiguration(), runtime),
      STAND_ERROR_CODES.preconditionFailed,
    );
    expect(error.field).toBe("images");
    expect(error.details[0]).toBe("ghcr.io/sup/sup-web:0.1.0");
    expect(probed).toBe(3);
  });

  test("aborts before deployment when a published port is busy", async () => {
    const runtime: StandRuntime = { portAvailable: async (port: number) => port !== 443 };
    const error = await expectAsyncDemoStandError(
      () => planStandDeployment(baseConfiguration(), runtime),
      STAND_ERROR_CODES.preconditionFailed,
    );
    expect(error.field).toBe("ports");
    expect(error.details).toEqual(["443"]);
  });

  test("publishes the configured port in the public URL for non-default ports", async () => {
    const plan = await planStandDeployment(
      baseConfiguration({ tlsMode: "http", httpsPort: null, httpPort: 8080 }),
      {},
    );
    expect(plan.publicUrl).toBe("http://2.29.123.24:8080");
    expect(plan.ports).toEqual([8080]);
    const smokeTarget = await runStandSmoke({
      configuration: baseConfiguration({ tlsMode: "http", httpsPort: null, httpPort: 8080 }),
      runtime: { probe: createFakeProbe().probe },
      accounts: DEMO_ACCOUNTS,
    });
    expect(smokeTarget.publicUrl).toBe("http://2.29.123.24:8080");
  });

  test("rejects an invalid configuration before probing images", async () => {
    let probed = false;
    const runtime: StandRuntime = {
      imageExists: async () => {
        probed = true;
        return true;
      },
    };
    await expectAsyncDemoStandError(
      () => planStandDeployment(baseConfiguration({ environment: "nope" as never }), runtime),
      STAND_ERROR_CODES.invalidInput,
    );
    expect(probed).toBe(false);
  });
});

describe("M-067 smoke checks", () => {
  test("passes the full role-based walkthrough and logs the required marker", async () => {
    const { logger, lines } = capturingLogger();
    const fake = createFakeProbe();
    const report = await runStandSmoke({
      configuration: baseConfiguration(),
      runtime: { probe: fake.probe },
      accounts: DEMO_ACCOUNTS,
      logger,
    });
    expect(report.ok).toBe(true);
    expect(report.failures).toHaveLength(0);
    const ids = report.checks.map((check) => check.id);
    expect(ids).toEqual([
      "healthz",
      "readyz",
      "login:manager",
      "login:client",
      "tasks.list",
      "tasks.board",
      "tasks.kpis",
      "tasks.transition",
      "client.projects",
      "reports.list",
      "reports.query",
    ]);
    expect(lines.some((line) => line.startsWith(DEMO_STAND_LOG_MARKERS.runSmoke))).toBe(true);
    expectNoSecrets(JSON.stringify(report));
    expectNoSecrets(lines.join("\n"));

    const transition = fake.requests.find((entry) => entry.request.path.endsWith("/transition"));
    expect(transition?.request.headers["if-match"]).toBe('"2"');
    expect(transition?.request.headers["x-csrf-token"]).toBe("c".repeat(43));
    expect(transition?.request.headers["idempotency-key"]).toContain("smoke");
    const login = fake.requests.find((entry) => entry.request.path === "/api/v1/session/login");
    expect((login?.request.body as { password: string }).password).toBe("sup-stand-2026");
  });

  test("reports every failing check with remediation and throws DEMOSTAND_SMOKE_FAILED", async () => {
    const fake = createFakeProbe({
      "GET /readyz": { status: 503, body: { error: { code: "APIREALTIME_NOT_READY" } } },
      "POST /api/v1/session/login": { status: 401, body: { error: { code: "X" } } },
    });
    try {
      await runStandSmoke({
        configuration: baseConfiguration(),
        runtime: { probe: fake.probe },
        accounts: DEMO_ACCOUNTS,
      });
      throw new Error("Expected a smoke failure");
    } catch (error) {
      expect(isDemoStandError(error)).toBe(true);
      const typed = error as DemoStandError;
      expect(typed.code).toBe(STAND_ERROR_CODES.smokeFailed);
      expect(typed.details).toContain("readyz:503");
      expect(typed.details).toContain("login:manager:401");
      const healthz = typed.report?.checks.find((check) => check.id === "healthz");
      expect(healthz?.status).toBe("pass");
      expect(typed.report?.ok).toBe(false);
      expect(typed.report?.failures.every((check) => check.remediation !== null)).toBe(true);
    }
  });

  test("a missing probe or missing accounts is a precondition failure", async () => {
    await expectAsyncDemoStandError(
      () =>
        runStandSmoke({
          configuration: baseConfiguration(),
          runtime: {},
          accounts: DEMO_ACCOUNTS,
        }),
      STAND_ERROR_CODES.preconditionFailed,
    );
    await expectAsyncDemoStandError(
      () =>
        runStandSmoke({
          configuration: baseConfiguration(),
          runtime: { probe: createFakeProbe().probe },
          accounts: [],
        }),
      STAND_ERROR_CODES.preconditionFailed,
    );
  });
});

describe("M-067 reset", () => {
  function createResetRuntime(options: {
    readonly seedError?: boolean;
    readonly verifyFailures?: number;
  } = {}): {
    runtime: StandRuntime;
    calls: string[];
  } {
    const calls: string[] = [];
    return {
      calls,
      runtime: {
        reset: {
          dropSchema: async () => {
            calls.push("dropSchema");
          },
          migrate: async () => {
            calls.push("migrate");
            return { applied: 16, skipped: 0 };
          },
          seed: async () => {
            calls.push("seed");
            if (options.seedError === true) throw new Error("seed refused");
            return { inserted: 76_179, updated: 0, skipped: 0 };
          },
          verify: async () => {
            calls.push("verify");
            const failures = options.verifyFailures ?? 0;
            return { ok: failures === 0, failures };
          },
        },
      },
    };
  }

  test("resets deterministically and is idempotent across runs", async () => {
    const first = createResetRuntime();
    const reportA = await resetStandData({
      configuration: baseConfiguration(),
      runtime: first.runtime,
    });
    const second = createResetRuntime();
    const reportB = await resetStandData({
      configuration: baseConfiguration(),
      runtime: second.runtime,
    });
    expect(reportA.ok).toBe(true);
    expect(reportA.verified).toBe(true);
    expect(reportA.resetId).toBe(reportB.resetId);
    expect(reportA.totals).toEqual(reportB.totals);
    expect(reportA.steps.map((step) => step.id)).toEqual([
      "drop-schema",
      "migrate",
      "seed",
      "verify",
    ]);
    expect(first.calls).toEqual(["dropSchema", "migrate", "seed", "verify"]);
    expect(second.calls).toEqual(["dropSchema", "migrate", "seed", "verify"]);
  });

  test("refuses production and a missing reset port", async () => {
    const { runtime } = createResetRuntime();
    await expectAsyncDemoStandError(
      () =>
        resetStandData({
          configuration: baseConfiguration({ environment: "production" }),
          runtime,
        }),
      STAND_ERROR_CODES.preconditionFailed,
    );
    await expectAsyncDemoStandError(
      () => resetStandData({ configuration: baseConfiguration(), runtime: {} }),
      STAND_ERROR_CODES.preconditionFailed,
    );
  });

  test("a failed seed is reported and never verified", async () => {
    const { runtime, calls } = createResetRuntime({ seedError: true });
    const error = await expectAsyncDemoStandError(
      () => resetStandData({ configuration: baseConfiguration(), runtime }),
      STAND_ERROR_CODES.preconditionFailed,
    );
    expect(error.field).toBe("reset.seed");
    expect(calls).toEqual(["dropSchema", "migrate", "seed"]);
  });

  test("a failed verification surfaces the failing step and never reports ok", async () => {
    const { runtime } = createResetRuntime({ verifyFailures: 3 });
    const error = await expectAsyncDemoStandError(
      () => resetStandData({ configuration: baseConfiguration(), runtime }),
      STAND_ERROR_CODES.preconditionFailed,
    );
    expect(error.field).toBe("reset.verify");
    expect(error.details).toEqual(["verify:3"]);
  });

  test("verification can be skipped explicitly and is reported as skipped", async () => {
    const { runtime, calls } = createResetRuntime();
    const report = await resetStandData({
      configuration: baseConfiguration(),
      runtime,
      verify: false,
    });
    expect(report.steps.at(-1)).toEqual({
      id: "verify",
      status: "skipped",
      detail: "verification disabled by the caller",
    });
    expect(calls).not.toContain("verify");
    expect(report.ok).toBe(false);
    expectNoSecrets(JSON.stringify(report));
  });
});

describe("M-067 marker hygiene", () => {
  test("the required verification markers are exact literals", () => {
    expect(DEMO_STAND_LOG_MARKERS.validateConfiguration).toBe(
      "[DemoStandDeployment][StandPlanner][BLOCK_VALIDATE_CONFIGURATION]",
    );
    expect(DEMO_STAND_LOG_MARKERS.runSmoke).toBe(
      "[DemoStandDeployment][StandSmoke][BLOCK_RUN_SMOKE]",
    );
    for (const marker of Object.values(DEMO_STAND_LOG_MARKERS)) {
      expect(marker).toMatch(/^\[DemoStandDeployment\]\[[A-Za-z]+\]\[BLOCK_[A-Z_]+\]$/);
    }
  });

  test("validation markers are emitted once per validation without payload data", () => {
    const { logger, lines } = capturingLogger();
    validateStandConfiguration(baseConfiguration(), { logger });
    expect(lines).toHaveLength(2);
    for (const line of lines) {
      expect(line.startsWith(DEMO_STAND_LOG_MARKERS.validateConfiguration)).toBe(true);
      expectNoSecrets(line);
    }
  });
});

/**
 * Offline wiring check: the composition root must build every M-065 service from the M-061/062/063 factories without
 * opening a connection, and the auth port must fail closed on an unknown session. No Docker, no network, no PostgreSQL.
 */
describe("M-067 composition wiring (offline)", () => {
  function fakePgClient(): {
    connect: () => Promise<{
      query: () => Promise<{ rows: never[]; rowCount: number }>;
      commit: () => Promise<void>;
      rollback: () => Promise<void>;
      close: () => Promise<void>;
    }>;
  } {
    return {
      connect: async () => ({
        query: async () => ({ rows: [] as never[], rowCount: 0 }),
        commit: async () => undefined,
        rollback: async () => undefined,
        close: async () => undefined,
      }),
    };
  }

  test("builds all eleven domain services and rejects unknown sessions", async () => {
    const client = fakePgClient();
    const tenantId = "11111111-1111-4111-8111-111111111111";
    const foundation = createDatabaseFoundation({
      client: client as never,
      clock: SYSTEM_CLOCK,
    });
    const composition = createStandServices({
      pgClient: client as never,
      foundation,
      tenantId,
      clock: SYSTEM_CLOCK,
    });
    expect(Object.keys(composition.services)).toEqual([
      "tasks",
      "projects",
      "rfcs",
      "problems",
      "releases",
      "timeTracking",
      "leave",
      "billing",
      "finance",
      "reporting",
      "admin",
    ]);
    expect(typeof composition.services.tasks.tasks.listTasks).toBe("function");
    expect(typeof composition.services.reporting.queries.execute).toBe("function");
    expect(typeof composition.services.admin.users.listUsers).toBe("function");
    // M-077/M-074: every directory port is wired and exposes the display-name seam.
    expect(Object.keys(composition.directories)).toEqual(["employees", "clients", "projects"]);
    for (const port of Object.values(composition.directories)) {
      expect(port === undefined ? undefined : typeof port.findDisplayNameById).toBe("function");
    }

    const repository = createInMemoryIdentityRepository();
    const identityAccess = createIdentityAccess({ repository, clock: SYSTEM_CLOCK });
    const auth = createStandAuthPort({
      identityAccess,
      identityRepository: repository,
      sql: createStandSql(client as never, tenantId),
      tenantId,
    });
    await expect(auth.authenticate("a".repeat(43), "")).rejects.toMatchObject({
      code: "DOMAINHTTP_UNAUTHENTICATED",
    });
    await expect(auth.authenticateMutation("short", "")).rejects.toMatchObject({
      code: "DOMAINHTTP_UNAUTHENTICATED",
    });
  });
});

/**
 * Offline proof that the delivery reference ports translate seeded M-060 rows into the exact reference shapes the
 * M-020/M-021/M-022/M-024/M-025 domains expect. A fake SQL client records every statement; no PostgreSQL is opened.
 */
describe("M-067 delivery reference ports (SQL mapping)", () => {
  interface SqlCall {
    readonly sql: string;
    readonly params: readonly unknown[];
  }

  function fakeSql(
    handler: (statement: string, params: readonly unknown[]) => readonly Record<string, unknown>[],
  ): { readonly sql: StandSql; readonly calls: SqlCall[] } {
    const calls: SqlCall[] = [];
    const sql = {
      rows: async (statement: string, params: readonly unknown[] = []) => {
        calls.push({ sql: statement, params });
        return handler(statement, params);
      },
    } as unknown as StandSql;
    return { sql, calls };
  }

  const TENANT = "11111111-1111-4111-8111-111111111111";

  test("task ports map RFC, project, client, employee and system-team columns", async () => {
    const fake = fakeSql((statement, params) => {
      if (statement.includes("FROM client_systems s")) {
        return params[1] === "system-1"
          ? [
              { system_id: "system-1", role: "executor", employee_id: "emp-programmer" },
              { system_id: "system-1", role: "manager", employee_id: "emp-manager" },
            ]
          : [];
      }
      if (statement.includes("FROM rfcs")) {
        return [
          {
            id: "rfc-1",
            client_id: "cp-1",
            project_id: "project-1",
            system_id: "system-1",
            status: "ВРаботе",
          },
        ];
      }
      if (statement.includes("FROM projects")) {
        return [
          {
            id: "project-1",
            client_id: "cp-1",
            responsible_employee_id: "emp-manager",
            status: "ВРаботе",
            financial_approved: true,
          },
        ];
      }
      if (statement.includes("FROM employees")) {
        return [{ id: "emp-manager", is_trainee: true }];
      }
      if (statement.includes("FROM counterparties")) return [{ present: 1 }];
      if (statement.includes("FROM client_employees")) return [{ present: 1 }];
      if (statement.includes("FROM databases")) return [{ present: 1 }];
      if (statement.includes("FROM identity_users")) return [{ present: 1 }];
      return [];
    });
    const ports = createTaskReferencePorts(fake.sql);

    await expect(ports.rfcs.get({ tenantId: TENANT, rfcId: "rfc-1" })).resolves.toEqual({
      rfcId: "rfc-1",
      clientId: "cp-1",
      projectId: "project-1",
      systemId: "system-1",
      status: "ВРаботе",
    });
    await expect(ports.projects.get({ tenantId: TENANT, projectId: "project-1" })).resolves.toEqual({
      projectId: "project-1",
      clientId: "cp-1",
      responsibleEmployeeId: "emp-manager",
      status: "ВРаботе",
      financialApproved: true,
    });
    await expect(
      ports.systems.get({ tenantId: TENANT, systemId: "system-1" }),
    ).resolves.toEqual({
      systemId: "system-1",
      managerEmployeeId: "emp-manager",
      programmerEmployeeId: "emp-programmer",
      analystEmployeeId: null,
      curatorEmployeeId: null,
      initiatorEmployeeId: null,
    });
    // A missing system yields null (never a fabricated team), which is what made the transition fail before wiring.
    await expect(
      ports.systems.get({ tenantId: TENANT, systemId: "missing" }),
    ).resolves.toBeNull();
    await expect(ports.clients.exists({ tenantId: TENANT, clientId: "cp-1" })).resolves.toBe(true);
    await expect(
      ports.employees.get({ tenantId: TENANT, employeeId: "emp-manager" }),
    ).resolves.toEqual({ employeeId: "emp-manager", isTrainee: true });
    await expect(
      ports.clientEmployees.exists({ tenantId: TENANT, clientEmployeeId: "ce-1" }),
    ).resolves.toBe(true);
    await expect(
      ports.references.exists({ tenantId: TENANT, kind: "database", id: "db-1" }),
    ).resolves.toBe(true);
    await expect(
      ports.references.exists({ tenantId: TENANT, kind: "user", id: "user-1" }),
    ).resolves.toBe(true);

    const before = fake.calls.length;
    // Call/work-type dictionaries do not exist in M-060: the typed default accepts instead of blocking seeded writes.
    await expect(
      ports.references.exists({ tenantId: TENANT, kind: "call", id: "call-1" }),
    ).resolves.toBe(true);
    await expect(
      ports.references.exists({ tenantId: TENANT, kind: "workType", id: "work-1" }),
    ).resolves.toBe(true);
    expect(fake.calls).toHaveLength(before);

    for (const call of fake.calls) {
      expect(call.sql).toContain("tenant_id = $1");
      expect(call.params[0]).toBe(TENANT);
    }
  });

  test("project ports describe systems deterministically and check each seeded reference table", async () => {
    const fake = fakeSql((statement, params) => {
      if (statement.includes("ANY($2::uuid[])")) {
        return [
          { system_id: "system-b", role: "executor", employee_id: "emp-b" },
          { system_id: "system-a", role: "manager", employee_id: "emp-a" },
          { system_id: "system-a", role: "executor", employee_id: "emp-a2" },
        ];
      }
      if (statement.includes("FROM client_systems")) {
        return params[1] === "system-a" ? [{ present: 1 }] : [];
      }
      if (statement.includes("FROM counterparties")) return [{ present: 1 }];
      if (statement.includes("FROM employees")) return [{ present: 1 }];
      if (statement.includes("FROM client_employees")) return [{ present: 1 }];
      if (statement.includes("FROM contracts")) return [{ present: 1 }];
      if (statement.includes("FROM organizations")) return [{ present: 1 }];
      return [];
    });
    const ports = createProjectReferencePorts(fake.sql);

    const described = await ports.systems.describe({
      tenantId: TENANT,
      systemIds: ["system-b", "system-a"],
    });
    expect(described.map((row) => row.systemId)).toEqual(["system-a", "system-b"]);
    expect(described[0]).toEqual({
      systemId: "system-a",
      managerEmployeeId: "emp-a",
      programmerEmployeeId: "emp-a2",
      analystEmployeeId: null,
      curatorEmployeeId: null,
      initiatorEmployeeId: null,
    });
    expect(described[1]?.managerEmployeeId).toBeNull();
    await expect(
      ports.systems.describe({ tenantId: TENANT, systemIds: [] }),
    ).resolves.toEqual([]);
    await expect(
      ports.systems.exists({ tenantId: TENANT, systemId: "system-a" }),
    ).resolves.toBe(true);
    await expect(
      ports.systems.exists({ tenantId: TENANT, systemId: "system-c" }),
    ).resolves.toBe(false);
    for (const port of [
      ports.counterparties.exists({ tenantId: TENANT, counterpartyId: "cp-1" }),
      ports.employees.exists({ tenantId: TENANT, employeeId: "emp-1" }),
      ports.clientEmployees.exists({ tenantId: TENANT, clientEmployeeId: "ce-1" }),
      ports.contracts.exists({ tenantId: TENANT, contractId: "contract-1" }),
      ports.organizations.exists({ tenantId: TENANT, organizationId: "org-1" }),
    ]) {
      await expect(port).resolves.toBe(true);
    }
  });

  test("RFC ports map project hours/executors, child tasks and the documented counterparty default", async () => {
    const fake = fakeSql((statement, params) => {
      if (statement.includes("FROM projects p")) {
        return params[1] === "project-1"
          ? [
              {
                id: "project-1",
                client_id: "cp-1",
                contract_id: null,
                is_internal: false,
                financial_approved: true,
                agreed_hours: "10000.00",
                executor_ids: ["emp-1", "emp-2"],
              },
            ]
          : [];
      }
      if (statement.includes("FROM counterparties")) return [{ id: "cp-1" }];
      if (statement.includes("FROM employees")) return [{ present: 1 }];
      if (statement.includes("FROM client_systems")) return [{ present: 1 }];
      if (statement.includes("FROM contracts")) return [{ present: 1 }];
      if (statement.includes("FROM organizations")) return [{ present: 1 }];
      if (statement.includes("FROM identity_users")) return [{ present: 1 }];
      if (statement.includes("FROM tasks")) {
        return [
          {
            id: "task-1",
            rfc_id: "rfc-1",
            status: "ВРаботе",
            is_deleted: false,
            client_time_minutes: 90,
            actual_responsible_minutes: 30,
            actual_executor_minutes: 45,
          },
          {
            id: "task-2",
            rfc_id: "rfc-1",
            status: "Сделано",
            is_deleted: true,
            client_time_minutes: "0",
            actual_responsible_minutes: 0,
            actual_executor_minutes: 0,
          },
        ];
      }
      return [];
    });
    const ports = createRfcReferencePorts(fake.sql);

    const project = await ports.projects.get({ tenantId: TENANT, projectId: "project-1" });
    expect(project).toEqual({
      projectId: "project-1",
      clientId: "cp-1",
      contractId: null,
      isInternal: false,
      financialApproved: true,
      agreedHours: expect.objectContaining({ coefficient: 1_000_000n, scale: 2 }),
      executorEmployeeIds: ["emp-1", "emp-2"],
    });
    await expect(
      ports.projects.get({ tenantId: TENANT, projectId: "missing" }),
    ).resolves.toBeNull();
    await expect(
      ports.counterparties.get({ tenantId: TENANT, counterpartyId: "cp-1" }),
    ).resolves.toEqual({ counterpartyId: "cp-1", paymentByRfc: false });
    await expect(
      ports.employees.exists({ tenantId: TENANT, employeeId: "emp-1" }),
    ).resolves.toBe(true);
    await expect(
      ports.references.exists({ tenantId: TENANT, kind: "system", id: "system-1" }),
    ).resolves.toBe(true);
    await expect(
      ports.references.exists({ tenantId: TENANT, kind: "user", id: "user-1" }),
    ).resolves.toBe(true);

    const tasks = await ports.tasks.listByRfc({ tenantId: TENANT, rfcId: "rfc-1" });
    expect(tasks).toHaveLength(2);
    expect(tasks[0]).toEqual({
      taskId: "task-1",
      rfcId: "rfc-1",
      status: "ВРаботе",
      isDeleted: false,
      linkedBy: "basis",
      clientMinutes: 90n,
      responsibleActualMinutes: 30n,
      executorActualMinutes: 45n,
      curatorActualMinutes: 0n,
    });
    expect(tasks[1]?.isDeleted).toBe(true);
  });

  test("problem and release ports map activity, org gap and project system projections", async () => {
    const fake = fakeSql((statement, params) => {
      if (statement.includes("FROM tasks")) {
        return [
          {
            id: "task-1",
            client_id: "cp-1",
            system_id: "system-1",
            project_id: "project-1",
            type: null,
            status: "ВРаботе",
          },
        ];
      }
      if (statement.includes("FROM rfcs")) {
        return [
          { id: "rfc-1", client_id: "cp-1", system_id: "system-1", project_id: "project-1" },
        ];
      }
      if (statement.includes("FROM projects p")) {
        return params[1] === "project-no-system"
          ? [{ id: "project-no-system", client_id: "cp-1", system_id: null }]
          : [{ id: "project-1", client_id: "cp-1", system_id: "system-1" }];
      }
      if (statement.includes("FROM employees")) {
        if (params[1] === "emp-missing") return [];
        return params[1] === "emp-dismissed"
          ? [{ id: "emp-dismissed", employment_status: "dismissed" }]
          : [{ id: "emp-active", employment_status: "active" }];
      }
      if (statement.includes("FROM client_systems")) {
        return params[1] === "system-1"
          ? [{ id: "system-1", client_id: "cp-1", release_policy: true }]
          : [];
      }
      if (statement.includes("FROM counterparties")) return [{ present: 1 }];
      if (statement.includes("FROM databases")) return [{ present: 1 }];
      return [];
    });

    const problems = createProblemReferencePorts(fake.sql);
    await expect(
      problems.tasks.get({ tenantId: TENANT, taskId: "task-1" }),
    ).resolves.toEqual({
      taskId: "task-1",
      clientId: "cp-1",
      systemId: "system-1",
      projectId: "project-1",
    });
    await expect(
      problems.rfcs.get({ tenantId: TENANT, rfcId: "rfc-1" }),
    ).resolves.toEqual({
      rfcId: "rfc-1",
      clientId: "cp-1",
      systemId: "system-1",
      projectId: "project-1",
    });
    await expect(
      problems.projects.get({ tenantId: TENANT, projectId: "project-1" }),
    ).resolves.toEqual({ projectId: "project-1", clientId: "cp-1", systemId: "system-1" });
    await expect(
      problems.projects.get({ tenantId: TENANT, projectId: "project-no-system" }),
    ).resolves.toEqual({ projectId: "project-no-system", clientId: "cp-1", systemId: null });
    await expect(
      problems.employees.get({ tenantId: TENANT, employeeId: "emp-active" }),
    ).resolves.toEqual({ employeeId: "emp-active", organizationId: null, isActive: true });
    await expect(
      problems.employees.get({ tenantId: TENANT, employeeId: "emp-dismissed" }),
    ).resolves.toEqual({ employeeId: "emp-dismissed", organizationId: null, isActive: false });
    await expect(
      problems.references.exists({ tenantId: TENANT, kind: "counterparty", id: "cp-1" }),
    ).resolves.toBe(true);
    await expect(
      problems.references.exists({ tenantId: TENANT, kind: "system", id: "system-1" }),
    ).resolves.toBe(true);

    const releases = createReleaseReferencePorts(fake.sql);
    await expect(
      releases.systems.get({ tenantId: TENANT, systemId: "system-1" }),
    ).resolves.toEqual({ systemId: "system-1", clientId: "cp-1", releasePolicy: true });
    await expect(
      releases.systems.get({ tenantId: TENANT, systemId: "missing" }),
    ).resolves.toBeNull();
    await expect(
      releases.tasks.get({ tenantId: TENANT, taskId: "task-1" }),
    ).resolves.toEqual({
      taskId: "task-1",
      clientId: "cp-1",
      systemId: "system-1",
      projectId: "project-1",
      type: "",
      status: "ВРаботе",
    });
    await expect(
      releases.rfcs.get({ tenantId: TENANT, rfcId: "rfc-1" }),
    ).resolves.toEqual({
      rfcId: "rfc-1",
      clientId: "cp-1",
      systemId: "system-1",
      projectId: "project-1",
    });
    await expect(
      releases.projects.get({ tenantId: TENANT, projectId: "project-1" }),
    ).resolves.toEqual({ projectId: "project-1", clientId: "cp-1", systemId: "system-1" });
    // A project without a project_systems link is reported as "no reference" instead of an empty uuid.
    await expect(
      releases.projects.get({ tenantId: TENANT, projectId: "project-no-system" }),
    ).resolves.toBeNull();
    await expect(
      releases.references.exists({ tenantId: TENANT, kind: "client", id: "cp-1" }),
    ).resolves.toBe(true);
    await expect(
      releases.references.exists({ tenantId: TENANT, kind: "employee", id: "emp-missing" }),
    ).resolves.toBe(false);
    await expect(
      releases.references.exists({ tenantId: TENANT, kind: "database", id: "db-1" }),
    ).resolves.toBe(true);

    for (const call of fake.calls) {
      expect(call.sql).toContain("tenant_id = $1");
      expect(call.params[0]).toBe(TENANT);
    }
  });
});

/**
 * Offline proof of the M-077 rate port: effective-dated resolution is delegated to the M-061 client-hour-rate
 * resolver, mapped into the M-031 snapshot and never turned into a zero fallback when no row is effective.
 */
describe("M-077 billing rate port (offline)", () => {
  const TENANT = "11111111-1111-4111-8111-111111111111";
  const CLIENT = "22222222-2222-4222-8222-222222222222";
  const TASK = "44444444-4444-4444-8444-444444444444";
  const CONTRACT = "77777777-7777-4777-8777-777777777777";
  const ADMIN: TimeSheetBillingActor = Object.freeze({
    id: "66666666-6666-4666-8666-666666666666",
    kind: "internal" as const,
    employerId: TENANT,
    roles: Object.freeze(["administrator"]),
    permissions: Object.freeze(["payroll:read"]),
  });

  function documentInput(documentDate = "2025-05-15T00:00:00.000Z"): CreateTimeSheetInput {
    return {
      type: "ДляАкта",
      status: "Согласование",
      clientId: CLIENT,
      authorId: ADMIN.id,
      responsibleId: ADMIN.id,
      periodStart: "2025-05-01T00:00:00.000Z",
      periodEnd: "2025-05-31T23:59:59.000Z",
      documentDate,
      lines: [{ group: "Задачи", taskId: TASK, clientMinutes: 90, billingMinutes: 120 }],
    } as unknown as CreateTimeSheetInput;
  }

  function billingWithRate(ratePort: ReturnType<typeof createStandBillingRatePort>): {
    readonly billing: TimeSheetBilling;
    readonly documents: () => number;
  } {
    const ledgerStore = createInMemoryLedgerStore();
    const transactions = createInMemoryTimeSheetBillingStore({ ledgerStore });
    let sequence = 0;
    const billing = createTimeSheetBilling({
      transactions,
      clock: { now: () => new Date("2025-05-20T00:00:00.000Z") },
      idGenerator: () => `billing-${++sequence}`,
      rates: ratePort,
      clients: createInMemoryBillingClientPort([
        { id: CLIENT, tenantId: TENANT, payByRfc: false },
      ]),
      projects: createInMemoryBillingProjectPort([]),
      tasks: createInMemoryBillingTaskPort([
        {
          id: TASK,
          tenantId: TENANT,
          clientId: CLIENT,
          projectId: null,
          clientTimeMinutes: 120,
        },
      ]),
      rfcs: createInMemoryBillingRfcPort([]),
      time: createInMemoryBillingTimePort([]),
      calendar: createInMemoryBillingCalendarPort({}),
      ledger: createStandBillingLedgerPort({ tenantId: TENANT, store: ledgerStore }),
    });
    return { billing, documents: () => transactions.documents().length };
  }

  function clientHourRate(clientId: string, effectiveDate: string) {
    return Object.freeze({
      id: "88888888-8888-4888-8888-888888888888",
      tenantId: TENANT,
      version: 3n,
      contractId: CONTRACT,
      clientId,
      effectiveDate,
      hourRate: parseDecimal("1000.00"),
      cloudUserCost: parseDecimal("100.00"),
      cloudWithinLimitCost: null,
      cloudOverLimitCost: null,
      comment: null,
      createdAt: "2025-01-01T00:00:00.000Z" as never,
      updatedAt: "2025-01-01T00:00:00.000Z" as never,
    });
  }

  test("resolves the rate passed by M-031 for the document business date", async () => {
    const calls: Array<{ readonly clientId: string; readonly businessDate: string }> = [];
    const ratePort = createStandBillingRatePort({
      tenantId: TENANT,
      rateResolver: {
        resolveClientHourRate: async (clientId, businessDate) => {
          calls.push({ clientId, businessDate });
          return Object.freeze({
            found: true as const,
            kind: "clientHour" as const,
            businessDate,
            rate: clientHourRate(clientId, "2025-01-01"),
          });
        },
      },
    });
    const fixture = billingWithRate(ratePort);
    const view = await fixture.billing.timeSheets.createTimeSheet(ADMIN, documentInput());

    // The port received the document date (not "today") and returned the effective row's date.
    expect(calls).toEqual([{ clientId: CLIENT, businessDate: "2025-05-15" }]);
    expect(view.totals.rate).toBe("1000.00");
    expect(view.totals.rateEffectiveDate).toBe("2025-01-01");
    expect(view.totals.taskBillingMinutes).toBe(120);

    const mapped = await ratePort.resolveClientRate({
      tenantId: TENANT,
      clientId: CLIENT,
      businessDate: "2025-05-15",
    });
    expect(mapped).toEqual({
      found: true,
      rate: {
        clientId: CLIENT,
        businessDate: "2025-05-15",
        effectiveDate: "2025-01-01",
        contractId: CONTRACT,
        rate: "1000.00",
        cloudUserCost: "100.00",
        cloudWithinLimitCost: null,
        cloudOverLimitCost: null,
      },
    });
  });

  test("a missing effective rate is a typed refusal and never a zero fallback", async () => {
    const ratePort = createStandBillingRatePort({
      tenantId: TENANT,
      rateResolver: {
        resolveClientHourRate: async (clientId, businessDate) =>
          Object.freeze({
            found: false as const,
            kind: "clientHour" as const,
            businessDate,
            scopeId: clientId,
            reason: "NO_EFFECTIVE_RATE" as const,
          }),
      },
    });
    await expect(
      ratePort.resolveClientRate({
        tenantId: TENANT,
        clientId: CLIENT,
        businessDate: "2025-05-15",
      }),
    ).resolves.toEqual({
      found: false,
      clientId: CLIENT,
      businessDate: "2025-05-15",
      reason: "NO_EFFECTIVE_RATE",
    });

    const fixture = billingWithRate(ratePort);
    let failure: unknown = null;
    try {
      await fixture.billing.timeSheets.createTimeSheet(ADMIN, documentInput());
    } catch (error) {
      failure = error;
    }
    if (!isTimeSheetBillingError(failure)) {
      throw new Error("Expected TIMESHEETBILLING_NO_EFFECTIVE_RATE.");
    }
    expect(failure.code).toBe("TIMESHEETBILLING_NO_EFFECTIVE_RATE");
    // Nothing was persisted: a missing rate cannot produce a zero-priced document.
    expect(fixture.documents()).toBe(0);
  });

  test("rejects a cross-tenant query and a port without a resolver or client", async () => {
    const ratePort = createStandBillingRatePort({
      tenantId: TENANT,
      rateResolver: {
        resolveClientHourRate: async (clientId, businessDate) =>
          Object.freeze({
            found: true as const,
            kind: "clientHour" as const,
            businessDate,
            rate: clientHourRate(clientId, "2025-01-01"),
          }),
      },
    });
    await expect(
      ratePort.resolveClientRate({
        tenantId: "99999999-9999-4999-8999-999999999999",
        clientId: CLIENT,
        businessDate: "2025-05-15",
      }),
    ).rejects.toMatchObject({ code: "DEMOSTAND_INVALID_INPUT" });
    expect(() => createStandBillingRatePort({ tenantId: "" })).toThrow(
      /tenantId must be a non-empty trimmed string/u,
    );
    expect(() => createStandBillingRatePort({ tenantId: TENANT })).toThrow(
      /requires a PgClient or an M-061 client-hour-rate resolver/u,
    );
  });
});

/**
 * Offline proof of the M-077 ledger port over the M-030 ledger service and the in-memory LedgerStore: posting replaces
 * one recorder's movements together with aggregates, identical/updated replays never double totals, and unposting
 * removes all three timesheet registers.
 */
describe("M-077 billing ledger port (offline)", () => {
  const TENANT = "11111111-1111-4111-8111-111111111111";
  const CLIENT = "22222222-2222-4222-8222-222222222222";
  const PROJECT = "33333333-3333-4333-8333-333333333333";
  const RECORDER: LedgerRecorderRef = Object.freeze({
    documentType: "ЛистУчета",
    id: "55555555-5555-4555-8555-555555555555",
    tenantId: TENANT,
  });
  const ADMIN: TimeSheetBillingActor = Object.freeze({
    id: "66666666-6666-4666-8666-666666666666",
    kind: "internal" as const,
    employerId: TENANT,
    roles: Object.freeze(["administrator"]),
    permissions: Object.freeze(["payroll:read"]),
  });
  const MARKER = "[BillingWiring][StandBillingLedgerPort][BLOCK_POST]";

  function bridge(invoiced: string, earned: string): readonly BridgeRegisterPosting[] {
    return buildTimesheetBridgeMovements({
      recorder: RECORDER,
      documentPeriod: "2025-05-15T00:00:00.000Z",
      clientId: CLIENT,
      projectId: PROJECT,
      payByRfc: false,
      header: { invoiced, earned },
      rfcLines: [],
      detailLines: [{ subProjectId: null, invoiced, earned }],
    });
  }

  function fixture() {
    const store = createInMemoryLedgerStore();
    const transaction = Object.freeze({
      id: "billing-tx-1",
      repository: {},
      ledger: store.transaction,
    }) as unknown as TimeSheetBillingTransaction;
    const lines: string[] = [];
    let sequence = 0;
    const port = createStandBillingLedgerPort({
      tenantId: TENANT,
      store,
      idGenerator: () => `movement-${++sequence}`,
      logger: { info: (message: string) => lines.push(message) },
    });
    return { store, transaction, port, lines };
  }

  test("posts, replaces by recorder and unposts inside the caller transaction", async () => {
    const f = fixture();
    const first = await f.port.postBridge(f.transaction, bridge("1200.00", "1000.00"));
    expect(first.status).toBe("posted");
    expect(first.results.map((result) => result.register)).toEqual([
      "ПотериПоЛУВР",
      "ПотериПоЛУВРДетали",
    ]);
    expect(f.lines.some((line) => line.includes(MARKER))).toBe(true);

    const header = await f.store.readMovements(
      f.store.transaction,
      "ПотериПоЛУВР",
      RECORDER,
    );
    expect(header).toHaveLength(1);
    expect(formatDecimal(header[0]!.resources["Выставлено"]!)).toBe("1200.00");
    const details = await f.store.readMovements(
      f.store.transaction,
      "ПотериПоЛУВРДетали",
      RECORDER,
    );
    expect(details).toHaveLength(1);
    const aggregates = await f.store.readAggregates(
      f.store.transaction,
      "ПотериПоЛУВР",
    );
    expect(aggregates).toHaveLength(1);
    expect(formatDecimal(aggregates[0]!.resources["Выставлено"]!.receipt)).toBe("1200.00");
    expect(formatDecimal(aggregates[0]!.resources["Заработано"]!.receipt)).toBe("1000.00");

    // Replay with new amounts replaces the recorder rows instead of adding a second movement.
    const replaced = await f.port.postBridge(f.transaction, bridge("1300.00", "1100.00"));
    expect(replaced.status).toBe("posted");
    expect(replaced.results[0]!.replacedLineCount).toBe(1);
    const headerAfter = await f.store.readMovements(
      f.store.transaction,
      "ПотериПоЛУВР",
      RECORDER,
    );
    expect(headerAfter).toHaveLength(1);
    expect(formatDecimal(headerAfter[0]!.resources["Выставлено"]!)).toBe("1300.00");
    const aggregatesAfter = await f.store.readAggregates(
      f.store.transaction,
      "ПотериПоЛУВР",
    );
    expect(formatDecimal(aggregatesAfter[0]!.resources["Выставлено"]!.receipt)).toBe("1300.00");

    const unposted = await f.port.unpost(f.transaction, RECORDER, ADMIN);
    expect(unposted.map((result) => [result.register, result.status])).toEqual([
      ["ОплатаПоRFC", "no-movements"],
      ["ПотериПоЛУВР", "unposted"],
      ["ПотериПоЛУВРДетали", "unposted"],
    ]);
    for (const register of ["ОплатаПоRFC", "ПотериПоЛУВР", "ПотериПоЛУВРДетали"] as const) {
      await expect(
        f.store.readMovements(f.store.transaction, register, RECORDER),
      ).resolves.toHaveLength(0);
    }
    await expect(
      f.store.readAggregates(f.store.transaction, "ПотериПоЛУВР"),
    ).resolves.toHaveLength(0);
  });

  test("validates the whole bridge before any write", async () => {
    const f = fixture();
    const validHeader = bridge("1200.00", "1000.00")[0]!;
    const invalidDetail: BridgeRegisterPosting = {
      register: "ПотериПоЛУВРДетали",
      recorder: RECORDER,
      lines: [
        {
          period: "2025-05-15T00:00:00.000Z",
          dimensions: { Клиент: CLIENT, Проект: PROJECT, Подпроект: null },
          resources: { Выставлено: "-1.00", Заработано: "0.00" },
        },
      ],
    };
    await expect(
      f.port.postBridge(f.transaction, [validHeader, invalidDetail]),
    ).rejects.toMatchObject({
      code: "LEDGERENGINE_INVALID_INPUT",
      reason: "resource-sign-mismatch",
    });
    // The valid header was not persisted because validation runs before the first write.
    await expect(
      f.store.readMovements(f.store.transaction, "ПотериПоЛУВР", RECORDER),
    ).resolves.toHaveLength(0);
  });

  test("fails closed without a tenant or a ledger transaction", async () => {
    expect(() => createStandBillingLedgerPort({ tenantId: " " })).toThrow(
      /tenantId must be a non-empty trimmed string/u,
    );
    const f = fixture();
    const withoutLedger = Object.freeze({
      id: "billing-tx-2",
      repository: {},
      ledger: null,
    }) as unknown as TimeSheetBillingTransaction;
    await expect(
      f.port.postBridge(withoutLedger, bridge("1200.00", "1000.00")),
    ).rejects.toMatchObject({ code: "DEMOSTAND_PRECONDITION_FAILED" });
    await expect(
      f.port.unpost(
        { ...withoutLedger } as TimeSheetBillingTransaction,
        { ...RECORDER, tenantId: "99999999-9999-4999-8999-999999999999" },
        ADMIN,
      ),
    ).rejects.toMatchObject({ code: "DEMOSTAND_INVALID_INPUT" });
  });
});

/**
 * Offline proof of the M-074 directory ports: employee display names come from the M-061 workforce repository, client
 * names from counterparties, and project names from one tenant-scoped SQL read; unknown rows stay null.
 */
describe("M-077 directory ports (offline)", () => {
  const TENANT = "11111111-1111-4111-8111-111111111111";
  const CLIENT = "22222222-2222-4222-8222-222222222222";
  const PROJECT = "33333333-3333-4333-8333-333333333333";

  test("maps employee, counterparty and project display names", async () => {
    const projectCalls: Array<{ readonly sql: string; readonly params: readonly unknown[] }> = [];
    const ports = createStandDirectoryPorts({
      tenantId: TENANT,
      sql: {
        rows: async (statement: string, params: readonly unknown[] = []) => {
          projectCalls.push({ sql: statement, params });
          return params[1] === PROJECT ? [{ name: "Проект Альфа" }] : [];
        },
      } as unknown as StandSql,
      employees: {
        findById: async (id: string) =>
          id === "emp-name"
            ? ({ name: "Демо Менеджер", lastName: "Менеджеров", firstName: "Демо", middleName: null } as never)
            : id === "emp-composed"
              ? ({ name: null, lastName: "Иванов", firstName: "Иван", middleName: "Иванович" } as never)
              : null,
      } as never,
      counterparties: {
        findById: async (id: string) =>
          id === CLIENT ? ({ name: "ООО Ромашка" } as never) : null,
      } as never,
    });

    await expect(ports.employees?.findDisplayNameById("emp-name")).resolves.toBe("Демо Менеджер");
    await expect(ports.employees?.findDisplayNameById("emp-composed")).resolves.toBe(
      "Иванов Иван Иванович",
    );
    await expect(ports.employees?.findDisplayNameById("emp-missing")).resolves.toBeNull();
    await expect(ports.clients?.findDisplayNameById(CLIENT)).resolves.toBe("ООО Ромашка");
    await expect(ports.clients?.findDisplayNameById("missing")).resolves.toBeNull();
    await expect(ports.projects?.findDisplayNameById(PROJECT)).resolves.toBe("Проект Альфа");
    await expect(ports.projects?.findDisplayNameById("missing")).resolves.toBeNull();

    expect(projectCalls).toHaveLength(2);
    for (const call of projectCalls) {
      expect(call.sql).toContain("tenant_id = $1");
      expect(call.sql).toContain("is_deleted = false");
      expect(call.params[0]).toBe(TENANT);
    }
    expect(projectCalls[0]!.params[1]).toBe(PROJECT);
  });

  test("fails closed for a malformed tenant", () => {
    expect(() =>
      createStandDirectoryPorts({
        tenantId: "",
        sql: { rows: async () => [] } as unknown as StandSql,
        employees: { findById: async () => null } as never,
        counterparties: { findById: async () => null } as never,
      }),
    ).toThrow(/tenantId must be a non-empty trimmed string/u);
  });
});
