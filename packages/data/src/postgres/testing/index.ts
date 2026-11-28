// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Give every live PostgreSQL adapter suite its own throwaway database so suites never share migrations or fixtures.
// SCOPE: Admin create/drop of a uniquely named sup_test_* database, one M-060 migration pass through the M-002
//        MigrationRunner, a ready connection string/pool/client for the suite, and deterministic afterAll disposal.
//        No adapter behaviour, no business fixtures and no test assertions live here.
// DEPENDS: M-002 PgClient/MigrationRunner and exact connection types; M-060 listMigrations; the `pg` driver (tests only).
// LINKS: docs/modules/M-061.xml; docs/modules/M-062.xml; docs/modules/M-063.xml;
//        docs/verification/V-M-061.xml; docs/verification/V-M-062.xml; docs/verification/V-M-063.xml
// END_MODULE_CONTRACT

// START_MODULE_MAP
// isLiveDatabaseConfigured -> true only when DATABASE_URL is a non-empty string; suites use it for explicit skip tests
// createLiveTestDatabase -> CREATE DATABASE sup_test_<random>, migrate once, return URL/pool/client plus dispose()
// disposeLiveTestDatabase -> terminate suite backends, close the pool and DROP the isolated database (idempotent)
// createPoolBackedClient -> adapt a pg Pool to the M-002 PgClient contract with BEGIN/COMMIT/ROLLBACK and release
// LiveTestDatabaseError -> typed LIVE_TEST_DATABASE_* failures; preparation never silently skips when DATABASE_URL is set
// END_MODULE_MAP

// START_CHANGE_SUMMARY
// - Add the shared isolated-database harness for the M-061/M-062/M-063 live suites. Each test file gets a fresh
//   PostgreSQL database named sup_test_<random>, so concurrent files cannot observe each other's migrations,
//   fixture tenants, global due-row scans or cleanup deletes.
// - Apply the complete M-060 forward plan exactly once per suite through the M-002 MigrationRunner (advisory-locked,
//   checksum-ledgered) and hand the suite a connection string, pool and PgClient over that fresh database.
// - Dispose deterministically: terminate all suite backends, end the pool, then DROP DATABASE IF EXISTS from an
//   admin connection; dispose is idempotent and cleanup failures surface instead of being swallowed.
// - Fail loudly with typed errors when DATABASE_URL is set but the admin connection, CREATE DATABASE or migration
//   pass fails. Suites only skip when DATABASE_URL is absent, preserving the documented skip messages.
// - Never log or include connection strings, passwords or fixture payloads in error text; messages name the generated
//   database and the failing step only.
// END_CHANGE_SUMMARY

import { randomBytes } from "node:crypto";
import { Client, Pool } from "pg";
import type {
  Migration,
  PgClient,
  PgConnection,
  PgQueryResult,
  PgRow,
  PgTransaction,
} from "../../foundation/index";
import { MigrationRunner } from "../../foundation/index";
import { listMigrations } from "../../schema/index";

const LIVE_TEST_DATABASE_PREFIX = "sup_test_";
const LIVE_TEST_DATABASE_PATTERN = /^sup_test_[a-z0-9]{8,32}$/;
const DEFAULT_ADMIN_DATABASE = "postgres";
const DEFAULT_POOL_MAX = 4;
const DROP_ATTEMPTS = 3;
const DROP_RETRY_DELAY_MS = 100;

export type LiveTestDatabaseErrorCode =
  | "LIVE_TEST_DATABASE_MISSING_URL"
  | "LIVE_TEST_DATABASE_INVALID_URL"
  | "LIVE_TEST_DATABASE_ADMIN_CONNECT_FAILED"
  | "LIVE_TEST_DATABASE_CREATE_FAILED"
  | "LIVE_TEST_DATABASE_MIGRATION_FAILED"
  | "LIVE_TEST_DATABASE_DROP_FAILED";

export class LiveTestDatabaseError extends Error {
  readonly code: LiveTestDatabaseErrorCode;

  constructor(code: LiveTestDatabaseErrorCode, message: string, options?: { readonly cause?: unknown }) {
    super(message, options);
    this.name = "LiveTestDatabaseError";
    this.code = code;
  }
}

export interface LiveTestDatabase {
  /** Generated name; always matches sup_test_<random> and is safe to drop. */
  readonly databaseName: string;
  /** Connection string for the isolated database; the original URL's credentials and query options are preserved. */
  readonly connectionString: string;
  /** Pool bound to the isolated database, max 4 connections by default. Closed by dispose(). */
  readonly pool: Pool;
  /** M-002 PgClient adapter over the pool for adapters/foundation that accept an injected client. */
  readonly client: PgClient;
  /** Migration ids applied (fresh database: every migration in the M-060 plan). */
  readonly migrationsApplied: readonly string[];
  /** Idempotent cleanup: terminate backends, end the pool and DROP DATABASE. Throws LIVE_TEST_DATABASE_DROP_FAILED. */
  readonly dispose: () => Promise<void>;
}

export interface LiveTestDatabaseOptions {
  /** Admin database used only to run CREATE DATABASE/DROP DATABASE; defaults to postgres with fallbacks. */
  readonly adminDatabase?: string;
  readonly poolMax?: number;
  /** Forward plan to apply exactly once; defaults to the complete M-060 listMigrations() plan. */
  readonly migrations?: readonly Migration[];
}

export function isLiveDatabaseConfigured(
  env: Readonly<Record<string, string | undefined>> = process.env,
): boolean {
  const value = env.DATABASE_URL;
  return typeof value === "string" && value.trim().length > 0;
}

function requireDatabaseUrl(
  env: Readonly<Record<string, string | undefined>>,
): string {
  const value = env.DATABASE_URL;
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new LiveTestDatabaseError(
      "LIVE_TEST_DATABASE_MISSING_URL",
      "DATABASE_URL is not set; live PostgreSQL suites must skip explicitly instead of preparing a database.",
    );
  }
  return value.trim();
}

function parseDatabaseUrl(connectionString: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(connectionString);
  } catch (cause) {
    throw new LiveTestDatabaseError(
      "LIVE_TEST_DATABASE_INVALID_URL",
      "DATABASE_URL is not a valid PostgreSQL connection URI.",
      { cause },
    );
  }
  if (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") {
    throw new LiveTestDatabaseError(
      "LIVE_TEST_DATABASE_INVALID_URL",
      "DATABASE_URL must use the postgres:// or postgresql:// scheme.",
    );
  }
  return parsed;
}

function databaseNameFromUrl(parsed: URL): string {
  const name = decodeURIComponent(parsed.pathname.replace(/^\//, ""));
  return name.length > 0 ? name : DEFAULT_ADMIN_DATABASE;
}

function withDatabaseName(connectionString: string, databaseName: string): string {
  const parsed = parseDatabaseUrl(connectionString);
  parsed.pathname = `/${databaseName}`;
  return parsed.toString();
}

function generateDatabaseName(): string {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const name = `${LIVE_TEST_DATABASE_PREFIX}${randomBytes(8).toString("hex")}`;
    if (LIVE_TEST_DATABASE_PATTERN.test(name)) {
      return name;
    }
  }
  throw new LiveTestDatabaseError(
    "LIVE_TEST_DATABASE_CREATE_FAILED",
    "Could not generate a unique sup_test_* database name after 8 attempts.",
  );
}

function quoteDatabaseName(databaseName: string): string {
  if (!LIVE_TEST_DATABASE_PATTERN.test(databaseName)) {
    throw new LiveTestDatabaseError(
      "LIVE_TEST_DATABASE_CREATE_FAILED",
      "Refusing to quote a database name outside the sup_test_<random> namespace.",
    );
  }
  return `"${databaseName}"`;
}

async function connectAdmin(
  connectionString: string,
  options: LiveTestDatabaseOptions,
): Promise<{ readonly client: Client; readonly database: string }> {
  const parsed = parseDatabaseUrl(connectionString);
  const originalDatabase = databaseNameFromUrl(parsed);
  const candidates = [
    options.adminDatabase ?? DEFAULT_ADMIN_DATABASE,
    DEFAULT_ADMIN_DATABASE,
    "template1",
    originalDatabase,
  ].filter((value, index, all) => value.length > 0 && all.indexOf(value) === index);

  let lastError: unknown;
  for (const database of candidates) {
    const client = new Client({ connectionString: withDatabaseName(connectionString, database) });
    try {
      await client.connect();
      return { client, database };
    } catch (cause) {
      lastError = cause;
      try {
        await client.end();
      } catch {
        // The failed client is already unusable; the next candidate is independent.
      }
    }
  }
  throw new LiveTestDatabaseError(
    "LIVE_TEST_DATABASE_ADMIN_CONNECT_FAILED",
    `Could not connect to an admin database (${candidates.join(", ")}) to create the isolated test database.`,
    { cause: lastError },
  );
}

async function terminateBackends(admin: Client, databaseName: string): Promise<void> {
  await admin.query(
    "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()",
    [databaseName],
  );
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, milliseconds);
  });
}

async function dropDatabase(admin: Client, databaseName: string): Promise<void> {
  let lastError: unknown;
  for (let attempt = 0; attempt < DROP_ATTEMPTS; attempt += 1) {
    try {
      await terminateBackends(admin, databaseName);
      await admin.query(`DROP DATABASE IF EXISTS ${quoteDatabaseName(databaseName)}`);
      return;
    } catch (cause) {
      lastError = cause;
      if (attempt + 1 < DROP_ATTEMPTS) {
        await delay(DROP_RETRY_DELAY_MS * (attempt + 1));
      }
    }
  }
  throw new LiveTestDatabaseError(
    "LIVE_TEST_DATABASE_DROP_FAILED",
    `Could not drop isolated test database ${databaseName} after ${DROP_ATTEMPTS} attempts.`,
    { cause: lastError },
  );
}

// START_CONTRACT: createLiveTestDatabase
// INPUTS: Optional admin database, pool size and forward migration plan; DATABASE_URL supplies server credentials.
// OUTPUTS: A sup_test_<random> database migrated exactly once with a URL, pool, PgClient and idempotent dispose().
// ERRORS: LIVE_TEST_DATABASE_* typed failures when DATABASE_URL is set but the database cannot be prepared; never skips.
// END_CONTRACT: createLiveTestDatabase
export async function createLiveTestDatabase(
  options: LiveTestDatabaseOptions = {},
): Promise<LiveTestDatabase> {
  const sourceUrl = requireDatabaseUrl(process.env);
  const migrations = options.migrations ?? listMigrations();
  const databaseName = generateDatabaseName();
  const connectionString = withDatabaseName(sourceUrl, databaseName);

  let admin: { readonly client: Client; readonly database: string } | undefined;
  let pool: Pool | undefined;
  let created = false;
  let disposed = false;

  const dispose = async (): Promise<void> => {
    if (disposed) {
      return;
    }
    disposed = true;
    if (admin === undefined) {
      return;
    }
    const adminClient = admin.client;
    try {
      if (pool !== undefined) {
        try {
          await pool.end();
        } catch {
          // Pool shutdown must not prevent the isolated database from being dropped.
        }
        pool = undefined;
      }
      if (created) {
        await dropDatabase(adminClient, databaseName);
        created = false;
      }
    } finally {
      const client = adminClient;
      admin = undefined;
      try {
        await client.end();
      } catch {
        // Admin shutdown failure must not mask the real test outcome.
      }
    }
  };

  try {
    admin = await connectAdmin(sourceUrl, options);
    const quoted = quoteDatabaseName(databaseName);
    await admin.client.query(`CREATE DATABASE ${quoted} TEMPLATE template0 ENCODING 'UTF8'`);
    created = true;

    const isolatedPool = new Pool({
      connectionString,
      max: options.poolMax ?? DEFAULT_POOL_MAX,
    });
    pool = isolatedPool;
    const client = createPoolBackedClient(isolatedPool);
    const results = await new MigrationRunner({ client, migrations }).run();

    return Object.freeze({
      databaseName,
      connectionString,
      pool: isolatedPool,
      client,
      migrationsApplied: Object.freeze(
        results.filter((result) => result.status === "applied").map((result) => result.id),
      ),
      dispose,
    });
  } catch (cause) {
    await dispose().catch(() => undefined);
    if (cause instanceof LiveTestDatabaseError) {
      throw cause;
    }
    throw new LiveTestDatabaseError(
      "LIVE_TEST_DATABASE_CREATE_FAILED",
      `Could not prepare isolated test database ${databaseName}.`,
      { cause },
    );
  }
}

// START_CONTRACT: createPoolBackedClient
// INPUTS: A pg Pool bound to the isolated test database.
// OUTPUTS: M-002 PgClient whose connections run BEGIN/COMMIT/ROLLBACK on one checked-out client and release on close.
// ERRORS: Driver errors propagate unchanged; close rolls back an uncommitted transaction before releasing.
// END_CONTRACT: createPoolBackedClient
export function createPoolBackedClient(pool: Pool): PgClient {
  return {
    connect: async (): Promise<PgConnection> => {
      const connection = await pool.connect();
      let inTransaction = false;
      const query = async <TRow extends PgRow = PgRow>(
        sql: string,
        params: readonly unknown[] = [],
      ): Promise<PgQueryResult<TRow>> => {
        const result = await connection.query(sql, params as unknown[]);
        return { rows: result.rows as TRow[], rowCount: result.rowCount };
      };
      return {
        query,
        begin: async (): Promise<PgTransaction> => {
          await connection.query("BEGIN");
          inTransaction = true;
          return {
            query,
            commit: async (): Promise<void> => {
              await connection.query("COMMIT");
              inTransaction = false;
            },
            rollback: async (): Promise<void> => {
              await connection.query("ROLLBACK");
              inTransaction = false;
            },
          };
        },
        close: async (): Promise<void> => {
          if (inTransaction) {
            try {
              await connection.query("ROLLBACK");
            } catch {
              // Releasing after a failed rollback is still required to avoid leaking the pool slot.
            }
            inTransaction = false;
          }
          connection.release();
        },
      };
    },
  };
}
