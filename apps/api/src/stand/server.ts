#!/usr/bin/env bun
// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Provide the demo stand's real HTTP entrypoint: environment loading, bounded database wait, migrations,
//          deterministic seed, demo users, M-007 composition, M-065 domain routes, /healthz and /readyz.
// SCOPE: Process bootstrap and lifecycle only. Configuration validation, deployment planning, smoke runs and reset live
//        in ./index.ts; repository/service wiring lives in ./composition.ts; identity bootstrap in ./demo-auth.ts.
// DEPENDS: M-001 runtime config, M-002 foundation, M-003 identity, M-007 createCompositionRoot, M-060 migrations,
//          M-061/M-062/M-063 repositories, M-064 seed plan, M-065 createDomainRoutes, M-067 stand modules.
// LINKS: docs/modules/M-067.xml; deploy/docker-compose.yml; deploy/README.md.
// INVARIANTS: No crash loop when PostgreSQL is absent (bounded wait, then a degraded process that reports /readyz 503);
//             no secret, token, hash or connection URL is logged; migrations and seed are idempotent; a boot flag can run
//             migrations or the seed as a one-shot container command.
// END_MODULE_CONTRACT

// START_MODULE_MAP
// readStandEnvironment -> env parsing with documented defaults and no secret echoing
// waitForDatabase -> bounded retry loop with marker-only logs
// runMigrations/runSeedStep -> M-060 forward migrations and the M-064 large/sup-stand-v1 dataset
// bootstrapStand -> composition root + domain routes + health probes
// startStandServer -> HTTP listener, degraded mode and graceful shutdown
// END_MODULE_MAP

// START_CHANGE_SUMMARY
// 2026-11-29 | M-077 domain-http wiring.
// - Pass the composition's M-074 directory display-name ports into createDomainRoutes so finance/report rows carry
//   employee/client/project names, and await the M-072 auditReady seed before the listener serves its first request.
// 2026-11-29 | M-067 stand entrypoint.
// - Load NODE_ENV/LOG_LEVEL/BUSINESS_TIME_ZONE/DATABASE_URL through M-001 loadRuntimeConfig (staging default) and keep
//   the database URL out of every log line.
// - Wait for PostgreSQL with bounded attempts; when it never answers, serve /healthz 200, /readyz 503 and a stable 503
//   envelope on /api/v1 rather than crash-looping, and keep retrying in the background.
// - Apply the 16 M-060 forward migrations when SUP_MIGRATE_ON_BOOT=1, seed the M-064 `large`/`sup-stand-v1` plan when
//   SUP_SEED_ON_BOOT=1, and always ensure the six documented demo users afterwards.
// - Mount createDomainRoutes with the PostgreSQL-composed services and the M-003 session auth port, expose /healthz,
//   /readyz, /api/v1/stand/demo (logins/employer ids only) and shut down gracefully on SIGTERM/SIGINT.
// - Support --migrate-only and --seed-only for the compose one-shot services.
// END_CHANGE_SUMMARY

import { serve } from "bun";
import { Hono } from "hono";
import { createPgClientAdapter, createPostgresPool } from "../api/pg";
import { createCompositionRoot } from "../api/index";
import { createDomainRoutes } from "../domain-http/index";
import {
  createIdentityAccess,
  type IdentityAccess,
} from "@sup/domain/identity";
import { listMigrations } from "@sup/data/schema";
import { SYSTEM_CLOCK, createDatabaseFoundation, type PgClient } from "@sup/data/foundation";
import { createIdentityRepositories } from "@sup/data/postgres/core";
import { loadRuntimeConfig, type ServerRuntimeConfig } from "@sup/runtime";
import { createSeedPlan, runSeed, verifySeed } from "../../../../packages/testing/src/seed/index";
import {
  STAND_SEED_KEY,
  STAND_SEED_PROFILE,
  DEMO_STAND_LOG_MARKERS,
  DemoStandError,
  isDemoStandError,
} from "./index";
import {
  DEMO_ACCOUNT_DEFINITIONS,
  ensureDemoAuth,
  resolveStandTenant,
  type DemoAuthSummary,
} from "./demo-auth";
import { createStandAuthPort, createStandServices } from "./composition";
import { createStandSql } from "./reference-ports";

/** Documented stand password; override with SUP_DEMO_PASSWORD. Never echoed to a log line. */
export const STAND_DEMO_PASSWORD_DEFAULT = "sup-stand-2026";
const API_PORT_DEFAULT = 3000;
const DB_WAIT_ATTEMPTS_DEFAULT = 30;
const DB_WAIT_DELAY_MS_DEFAULT = 2_000;

interface StandLogger {
  readonly info: (message: string) => void;
  readonly warn: (message: string) => void;
  readonly error: (message: string) => void;
}

function createStandLogger(): StandLogger {
  const write = (level: "info" | "warn" | "error", message: string): void => {
    const line = `[stand] ${message}`;
    if (level === "error") console.error(line);
    else if (level === "warn") console.warn(line);
    else console.info(line);
  };
  return {
    info: (message: string) => write("info", message),
    warn: (message: string) => write("warn", message),
    error: (message: string) => write("error", message),
  };
}

export interface StandEnvironment {
  readonly runtimeConfig: ServerRuntimeConfig;
  readonly port: number;
  readonly migrateOnBoot: boolean;
  readonly seedOnBoot: boolean;
  readonly seedKey: string;
  readonly seedProfile: typeof STAND_SEED_PROFILE;
  readonly demoPassword: string;
  /** True when SESSION_SECRET is present; M-003 sessions are opaque server-side tokens, so no signing key is derived. */
  readonly sessionSecretConfigured: boolean;
  readonly demoTenantId: string | null;
  readonly databaseWaitAttempts: number;
  readonly databaseWaitDelayMs: number;
  readonly mode: "serve" | "migrate-only" | "seed-only";
}

function parseBoolean(env: Readonly<Record<string, string | undefined>>, name: string, fallback: boolean): boolean {
  const raw = env[name];
  if (raw === undefined || raw.trim() === "") return fallback;
  return raw === "1" || raw.toLowerCase() === "true";
}

function parseInteger(
  env: Readonly<Record<string, string | undefined>>,
  name: string,
  fallback: number,
  minimum: number,
  maximum: number,
): number {
  const raw = env[name];
  if (raw === undefined || raw.trim() === "") return fallback;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < minimum || parsed > maximum) {
    throw new DemoStandError(
      "DEMOSTAND_INVALID_INPUT",
      `${name} must be an integer between ${String(minimum)} and ${String(maximum)}.`,
      name,
    );
  }
  return parsed;
}

// START_CONTRACT: readStandEnvironment
// INPUTS: Process environment and the CLI argv tail.
// OUTPUTS: Validated runtime configuration plus stand flags; secrets stay referenced, never copied into logs.
// ERRORS: DEMOSTAND_INVALID_INPUT for missing/invalid required values; the caller logs the field name only.
// END_CONTRACT: readStandEnvironment
export function readStandEnvironment(
  env: Readonly<Record<string, string | undefined>>,
  argv: readonly string[] = [],
): StandEnvironment {
  const mode = argv.includes("--migrate-only")
    ? "migrate-only"
    : argv.includes("--seed-only")
      ? "seed-only"
      : "serve";
  const runtimeConfig = loadRuntimeConfig({
    NODE_ENV: env["NODE_ENV"] ?? "staging",
    LOG_LEVEL: env["LOG_LEVEL"] ?? "info",
    BUSINESS_TIME_ZONE: env["BUSINESS_TIME_ZONE"] ?? "Europe/Moscow",
    DATABASE_URL: env["DATABASE_URL"],
    ...(env["MAIL_SECRET_REF"] === undefined ? {} : { MAIL_SECRET_REF: env["MAIL_SECRET_REF"] }),
    ...(env["TELEGRAM_SECRET_REF"] === undefined
      ? {}
      : { TELEGRAM_SECRET_REF: env["TELEGRAM_SECRET_REF"] }),
  });
  const port = parseInteger(env, "PORT", API_PORT_DEFAULT, 1, 65_535);
  const demoPassword =
    env["SUP_DEMO_PASSWORD"] === undefined || env["SUP_DEMO_PASSWORD"].trim() === ""
      ? STAND_DEMO_PASSWORD_DEFAULT
      : env["SUP_DEMO_PASSWORD"];
  if (demoPassword.length < 8) {
    throw new DemoStandError(
      "DEMOSTAND_INVALID_INPUT",
      "SUP_DEMO_PASSWORD must be at least 8 characters.",
      "SUP_DEMO_PASSWORD",
    );
  }
  const profile = env["SUP_SEED_PROFILE"] ?? STAND_SEED_PROFILE;
  if (profile !== STAND_SEED_PROFILE) {
    throw new DemoStandError(
      "DEMOSTAND_INVALID_INPUT",
      `SUP_SEED_PROFILE must be ${STAND_SEED_PROFILE}.`,
      "SUP_SEED_PROFILE",
    );
  }
  return Object.freeze({
    runtimeConfig,
    port,
    migrateOnBoot: parseBoolean(env, "SUP_MIGRATE_ON_BOOT", true),
    seedOnBoot: parseBoolean(env, "SUP_SEED_ON_BOOT", false),
    seedKey:
      env["SUP_SEED_KEY"] === undefined || env["SUP_SEED_KEY"].trim() === ""
        ? STAND_SEED_KEY
        : env["SUP_SEED_KEY"],
    seedProfile: STAND_SEED_PROFILE,
    demoPassword,
    sessionSecretConfigured:
      env["SESSION_SECRET"] !== undefined && env["SESSION_SECRET"].trim().length >= 16,
    demoTenantId:
      env["SUP_DEMO_TENANT"] === undefined || env["SUP_DEMO_TENANT"].trim() === ""
        ? null
        : env["SUP_DEMO_TENANT"],
    databaseWaitAttempts: parseInteger(
      env,
      "SUP_DB_WAIT_ATTEMPTS",
      DB_WAIT_ATTEMPTS_DEFAULT,
      1,
      600,
    ),
    databaseWaitDelayMs: parseInteger(
      env,
      "SUP_DB_WAIT_DELAY_MS",
      DB_WAIT_DELAY_MS_DEFAULT,
      100,
      60_000,
    ),
    mode,
  });
}

const sleep = (milliseconds: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, milliseconds);
  });

// START_CONTRACT: waitForDatabase
// INPUTS: PgClient, bounded attempt count/delay and the stand logger.
// OUTPUTS: true when `SELECT 1` answered, false after the bounded budget; only a safe marker is logged.
// ERRORS: Never throws; connection text is never logged.
// END_CONTRACT: waitForDatabase
export async function waitForDatabase(
  client: PgClient,
  attempts: number,
  delayMs: number,
  logger: StandLogger,
): Promise<boolean> {
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const connection = await client.connect();
      try {
        await connection.query("SELECT 1");
        return true;
      } finally {
        await connection.close();
      }
    } catch {
      logger.warn(
        `${DEMO_STAND_LOG_MARKERS.waitDatabase} database unavailable (attempt ${String(
          attempt,
        )}/${String(attempts)})`,
      );
      if (attempt < attempts) await sleep(delayMs);
    }
  }
  return false;
}

export interface StandBootstrapResult {
  readonly app: Hono;
  readonly shutdown: () => Promise<void>;
  readonly compositionRoot: Awaited<ReturnType<typeof createCompositionRoot>>;
  readonly demoAuth: DemoAuthSummary;
  readonly migrationCount: number;
  readonly seedTotals: { readonly inserted: number; readonly updated: number; readonly skipped: number };
}

// START_CONTRACT: bootstrapStand
// INPUTS: Loaded environment, an already-reachable PgClient, the stand logger and optional one-shot mode.
// OUTPUTS: The mounted HTTP app (M-007 + M-065 + health probes) and a graceful shutdown handle.
// ERRORS: Migrations or seeding abort startup with a typed DemoStandError; the process surfaces the reason once.
// END_CONTRACT: bootstrapStand
export async function bootstrapStand(options: {
  readonly environment: StandEnvironment;
  readonly pool: ReturnType<typeof createPostgresPool>;
  readonly client: PgClient;
  readonly logger: StandLogger;
}): Promise<StandBootstrapResult> {
  const { environment, client, logger } = options;
  const config = environment.runtimeConfig;
  const databaseLogger = {
    info: (message: string) => logger.info(message),
    warn: (message: string) => logger.warn(message),
    error: (message: string) => logger.error(message),
  };

  let migrationCount = 0;
  if (environment.migrateOnBoot || environment.mode !== "serve") {
    const migrations = listMigrations({ logger: databaseLogger });
    const runner = createDatabaseFoundation({
      client,
      clock: SYSTEM_CLOCK,
      logger: databaseLogger,
    });
    const results = await runner.createMigrationRunner(migrations, { logger: databaseLogger }).run();
    migrationCount = results.filter((result) => result.status === "applied").length;
    logger.info(
      `[DemoStandDeployment][StandServer][BLOCK_MIGRATE] migrations applied=${String(
        migrationCount,
      )} skipped=${String(results.length - migrationCount)}`,
    );
  }

  let seedPlan: ReturnType<typeof createSeedPlan> | null = null;
  const runSeedTotals = { inserted: 0, updated: 0, skipped: 0 };
  if (environment.seedOnBoot || environment.mode === "seed-only") {
    const plan = createSeedPlan(environment.seedProfile, environment.seedKey, {
      logger: databaseLogger,
    });
    seedPlan = plan;
    const report = await runSeed({ executor: client, plan, logger: databaseLogger });
    runSeedTotals.inserted = report.totals.inserted;
    runSeedTotals.updated = report.totals.updated;
    runSeedTotals.skipped = report.totals.skipped;
    logger.info(
      `[DemoStandDeployment][StandServer][BLOCK_SEED] seed inserted=${String(
        report.totals.inserted,
      )} updated=${String(report.totals.updated)} skipped=${String(report.totals.skipped)}`,
    );
  }

  const tenant = await resolveStandTenant(client, {
    tenantId: environment.demoTenantId ?? undefined,
    businessTimeZone: config.publicConfig.businessTimeZone,
    logger,
  });
  const demoAuth = await ensureDemoAuth(client, {
    tenant,
    password: environment.demoPassword,
    logger,
  });
  logger.info(
    `[DemoStandDeployment][StandServer][BLOCK_DEMO_USERS] demo logins: ${demoAuth.accounts
      .map((account) => account.login)
      .join(", ")}`,
  );

  // The deterministic seed verification runs after the demo bootstrap because the demo accounts are durable,
  // deterministic rows in the same tenant. Their exact deltas are added to the seeded expectations so a first boot
  // and a re-run of the one-shot seed service both verify identically.
  if (seedPlan !== null) {
    const internalAccounts = DEMO_ACCOUNT_DEFINITIONS.filter((account) => account.kind === "internal").length;
    const clientAccounts = DEMO_ACCOUNT_DEFINITIONS.filter((account) => account.kind === "client").length;
    const seedCounts = seedPlan.expectations.counts;
    const expectations = {
      ...seedPlan.expectations,
      counts: {
        ...seedCounts,
        identity_users: (seedCounts["identity_users"] ?? 0) + DEMO_ACCOUNT_DEFINITIONS.length,
        identity_user_roles: (seedCounts["identity_user_roles"] ?? 0) + DEMO_ACCOUNT_DEFINITIONS.length,
        employees: (seedCounts["employees"] ?? 0) + internalAccounts,
        client_employees: (seedCounts["client_employees"] ?? 0) + clientAccounts,
      },
    };
    const verification = await verifySeed({
      executor: client,
      plan: seedPlan,
      expectations,
      logger: databaseLogger,
    });
    if (!verification.ok) {
      throw new DemoStandError(
        "DEMOSTAND_PRECONDITION_FAILED",
        "The deterministic seed verification failed; the dataset is incomplete.",
        "seed",
        verification.failures.map((failure) => failure.name),
      );
    }
    logger.info(
      `[DemoStandDeployment][StandServer][BLOCK_VERIFY_SEED] verified ${String(
        verification.checks.length,
      )} checks`,
    );
  }

  const identityRepository = createIdentityRepositories(client, {
    tenantId: tenant.tenantId,
    clock: SYSTEM_CLOCK,
  });
  const identityAccess: IdentityAccess = createIdentityAccess({
    repository: identityRepository,
    clock: SYSTEM_CLOCK,
    logger: databaseLogger,
  });

  const compositionRoot = await createCompositionRoot({
    config,
    identityAccess,
    clock: SYSTEM_CLOCK,
    pgClient: client,
    logger: databaseLogger,
    readinessCheck: async () => {
      const connection = await client.connect();
      try {
        await connection.query("SELECT 1");
        return true;
      } finally {
        await connection.close();
      }
    },
  });

  const composition = createStandServices({
    pgClient: client,
    foundation: compositionRoot.foundation,
    tenantId: tenant.tenantId,
    clock: SYSTEM_CLOCK,
    logger: databaseLogger,
    businessTimeZone: config.publicConfig.businessTimeZone,
  });
  // M-072: resolve the empty-trail audit seed before the first request so /api/v1/admin/audit is never empty on load.
  const auditSeeded = await composition.auditReady;
  if (auditSeeded) {
    logger.info("[AdminAuditRead][StandServer][BLOCK_AUDIT_READY] audit evidence seeded");
  }
  const auth = createStandAuthPort({
    identityAccess,
    identityRepository: composition.repositories.identity,
    sql: createStandSql(client, tenant.tenantId),
    tenantId: tenant.tenantId,
  });

  const domainRoutes = createDomainRoutes({
    services: composition.services,
    auth,
    logger: databaseLogger,
    directories: composition.directories,
  });
  const app = new Hono();
  const startedAt = Date.now();
  app.get("/healthz", (context) =>
    context.json(
      {
        status: "ok" as const,
        service: "sup-api",
        uptimeSeconds: Math.round((Date.now() - startedAt) / 1000),
      },
      200,
    ),
  );
  app.get("/readyz", async (context) => {
    try {
      const connection = await client.connect();
      try {
        await connection.query("SELECT 1");
      } finally {
        await connection.close();
      }
      return context.json({ status: "ready" as const, seedKey: environment.seedKey }, 200);
    } catch {
      return context.json({ status: "not-ready" as const, reason: "database" }, 503);
    }
  });
  app.get("/api/v1/stand/demo", (context) =>
    context.json(
      {
        tenantId: tenant.tenantId,
        seedKey: environment.seedKey,
        passwordSource: "env:SUP_DEMO_PASSWORD",
        accounts: demoAuth.accounts.map((account) => ({
          role: account.role,
          login: account.login,
          kind: account.kind,
          employerId: account.employerId,
          // Crosswalk evidence (actor -> M-011 employee / M-020 client employee); not a credential.
          userId: account.userId,
          employeeId: account.employeeId,
        })),
      },
      200,
    ),
  );
  // Domain routes own absolute /api/v1 paths (mounted first so they win over the M-007 notFound handler);
  // M-007 session/probe routes are relative (/v1/session, /health, /ready) and are mounted under /api.
  app.route("/", domainRoutes);
  app.route("/api", compositionRoot.app);

  return Object.freeze({
    app,
    compositionRoot,
    demoAuth,
    migrationCount,
    seedTotals: runSeedTotals,
    shutdown: async () => {
      await compositionRoot.shutdown();
      try {
        await options.pool.end();
      } catch {
        logger.warn("[DemoStandDeployment][StandServer][BLOCK_SHUTDOWN] pool close failed");
      }
    },
  });
}

export interface StandServerHandle {
  readonly port: number;
  readonly stop: () => Promise<void>;
}

// START_CONTRACT: startStandServer
// INPUTS: Process environment, argv and an optional logger.
// OUTPUTS: A running HTTP listener; bootstrap retries in the background when the database is late.
// ERRORS: Configuration errors exit non-zero once; runtime unavailability keeps the process alive in degraded mode.
// END_CONTRACT: startStandServer
export async function startStandServer(
  env: Readonly<Record<string, string | undefined>> = process.env,
  argv: readonly string[] = process.argv.slice(2),
): Promise<StandServerHandle> {
  const logger = createStandLogger();
  const environment = readStandEnvironment(env, argv);
  const config = environment.runtimeConfig;
  logger.info(
    `[DemoStandDeployment][StandServer][BLOCK_BOOT] environment=${config.publicConfig.environment} mode=${environment.mode} port=${String(
      environment.port,
    )} timeZone=${config.publicConfig.businessTimeZone}`,
  );
  if (!environment.sessionSecretConfigured) {
    logger.warn(
      "[DemoStandDeployment][StandServer][BLOCK_BOOT] SESSION_SECRET is absent or shorter than 16 characters; the M-003 session service issues opaque server-side tokens and derives no signing key, so the stand runs with its development default — set SESSION_SECRET for production parity",
    );
  }
  if (environment.demoPassword === STAND_DEMO_PASSWORD_DEFAULT) {
    logger.warn(
      "[DemoStandDeployment][StandServer][BLOCK_BOOT] using the documented demo password (see deploy/README.md); set SUP_DEMO_PASSWORD to override",
    );
  }

  const pool = createPostgresPool(config.databaseUrl);
  const client = createPgClientAdapter(pool);

  let ready: StandBootstrapResult | null = null;
  let booting = false;
  let lastBootError: DemoStandError | null = null;

  const attemptBootstrap = async (): Promise<StandBootstrapResult | null> => {
    if (ready !== null || booting) return ready;
    booting = true;
    try {
      const reachable = await waitForDatabase(
        client,
        environment.databaseWaitAttempts,
        environment.databaseWaitDelayMs,
        logger,
      );
      if (!reachable) {
        logger.error(
          `${DEMO_STAND_LOG_MARKERS.waitDatabase} database unavailable after the bounded wait`,
        );
        return null;
      }
      const bootstrapped = await bootstrapStand({ environment, pool, client, logger });
      ready = bootstrapped;
      lastBootError = null;
      logger.info("[DemoStandDeployment][StandServer][BLOCK_READY] stand bootstrap completed");
      return bootstrapped;
    } catch (error) {
      lastBootError = isDemoStandError(error)
        ? error
        : new DemoStandError(
            "DEMOSTAND_PRECONDITION_FAILED",
            "The stand bootstrap failed; see the preceding markers.",
            "bootstrap",
          );
      logger.error(
        `[DemoStandDeployment][StandServer][BLOCK_BOOT] bootstrap failed: ${lastBootError.field ?? "unknown"} ${lastBootError.message}`,
      );
      return null;
    } finally {
      booting = false;
    }
  };

  // One-shot container modes must not bind a port: they only run migrations and/or the seed.
  if (environment.mode !== "serve") {
    const bootstrapped = await attemptBootstrap();
    if (bootstrapped === null) {
      logger.error("[DemoStandDeployment][StandServer][BLOCK_BOOT] one-shot step failed");
      process.exitCode = 1;
    } else {
      await bootstrapped.shutdown();
      logger.info("[DemoStandDeployment][StandServer][BLOCK_BOOT] one-shot step completed");
    }
    return Object.freeze({ port: 0, stop: async () => undefined });
  }

  const degraded = new Hono();
  degraded.get("/healthz", (context) =>
    context.json({ status: "ok" as const, service: "sup-api", degraded: true }, 200),
  );
  degraded.get("/readyz", (context) =>
    context.json(
      {
        status: "not-ready" as const,
        reason: lastBootError?.code ?? "booting",
      },
      503,
    ),
  );
  degraded.all("*", (context) =>
    context.json(
      {
        error: {
          code: "DEMOSTAND_PRECONDITION_FAILED",
          message: "The stand is starting or its database is unavailable.",
          correlationId: "stand-degraded",
        },
      },
      503,
    ),
  );

  const server = serve({
    port: environment.port,
    hostname: "0.0.0.0",
    fetch: (request: Request) => (ready === null ? degraded.fetch(request) : ready.app.fetch(request)),
  });

  const bootstrapped = await attemptBootstrap();
  void bootstrapped;

  // Keep retrying in the background so a late database heals the stand without a restart loop.
  const retryTimer = setInterval(() => {
    if (ready === null && !booting) {
      void attemptBootstrap();
    } else if (ready !== null) {
      clearInterval(retryTimer as unknown as number);
    }
  }, Math.max(environment.databaseWaitDelayMs * 5, 5_000));

  let stopping = false;
  const stop = async (): Promise<void> => {
    if (stopping) return;
    stopping = true;
    clearInterval(retryTimer as unknown as number);
    await server.stop();
    if (ready !== null) await ready.shutdown();
    else {
      try {
        await pool.end();
      } catch {
        logger.warn("[DemoStandDeployment][StandServer][BLOCK_SHUTDOWN] pool close failed");
      }
    }
  };

  const onSignal = (signal: string): void => {
    logger.info(`[DemoStandDeployment][StandServer][BLOCK_SHUTDOWN] received ${signal}`);
    void stop().finally(() => {
      process.exit(0);
    });
  };
  process.once("SIGTERM", () => onSignal("SIGTERM"));
  process.once("SIGINT", () => onSignal("SIGINT"));

  logger.info(
    `[DemoStandDeployment][StandServer][BLOCK_LISTEN] listening on 0.0.0.0:${String(
      environment.port,
    )} with /healthz and /readyz`,
  );
  return Object.freeze({ port: environment.port, stop });
}

if (import.meta.main) {
  startStandServer().catch((error: unknown) => {
    const message = isDemoStandError(error)
      ? `${error.code}: ${error.message}`
      : "The stand server failed to start.";
    console.error(`[stand] ${message}`);
    process.exitCode = 2;
  });
}

export {
  DEMO_ACCOUNT_DEFINITIONS,
  type DemoAuthSummary,
};
