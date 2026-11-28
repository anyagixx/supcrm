import { Pool } from "pg";
import type {
  PgClient,
  PgConnection,
  PgExecutor,
  PgTransaction,
} from "@sup/data/foundation";

/** Server-boundary pool contract; PgClient alone intentionally has no lifecycle ownership. */
export interface ServerPgPool extends Pick<Pool, "connect"> {
  readonly end: () => Promise<void>;
}

export type PgPoolFactory = (connectionString: string) => ServerPgPool;

// START_CONTRACT: createPgClientAdapter
// INPUTS: A server-boundary pg-compatible pool with connect(); no URL or credential enters the adapter.
// OUTPUTS: Driver-neutral PgClient whose connections expose BEGIN/COMMIT/ROLLBACK and idempotent release.
// ERRORS: Driver errors propagate to M-002, which maps them to fixed transaction failures without logging parameters.
// END_CONTRACT: createPgClientAdapter
// START_BLOCK_CREATE_PG_ADAPTER
export function createPgClientAdapter(
  pool: Pick<Pool, "connect">,
): PgClient {
  if (pool === null || typeof pool !== "object" || typeof pool.connect !== "function") {
    throw new TypeError("A pg-compatible pool is required.");
  }

  return Object.freeze({
    connect: async (): Promise<PgConnection> => {
      const client = await pool.connect();
      const query = client.query.bind(client) as PgExecutor["query"];
      let released = false;
      const release = async (): Promise<void> => {
        if (released) {
          return;
        }
        released = true;
        client.release();
      };
      const begin = async (): Promise<PgTransaction> => {
        await query("BEGIN");
        return Object.freeze({
          query,
          commit: async () => {
            await query("COMMIT");
          },
          rollback: async () => {
            await query("ROLLBACK");
          },
        });
      };
      return Object.freeze({ query, begin, close: release });
    },
  });
}
// END_BLOCK_CREATE_PG_ADAPTER

// START_CONTRACT: createPostgresPool
// INPUTS: Validated server-only DATABASE_URL at the M-007 composition boundary.
// OUTPUTS: A lazily connecting Pool; construction opens no socket and the URL is never returned or logged.
// ERRORS: Invalid pool configuration fails during construction without exposing the connection string.
// END_CONTRACT: createPostgresPool
// START_BLOCK_CREATE_POOL
export function createPostgresPool(connectionString: string): ServerPgPool {
  return new Pool({
    connectionString,
    max: 10,
    connectionTimeoutMillis: 5_000,
    idleTimeoutMillis: 30_000,
  });
}
// END_BLOCK_CREATE_POOL
