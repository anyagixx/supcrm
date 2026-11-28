// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Apply a seed plan idempotently through an injected executor and report inserted/updated/skipped counts.
// SCOPE: Ordered multi-row upserts with deterministic ids, tenant GUC scoping, transactional batching, resumable tables
//        and marker-only logging. No SQL for schema creation and no connection string handling.
// DEPENDS: M-002 PgExecutor/PgTransaction; seed/contract.
// LINKS: docs/modules/M-064.xml; docs/verification/V-M-064.xml
// END_MODULE_CONTRACT

// START_MODULE_MAP
// runSeed -> transactional, idempotent plan application with per-table idempotency accounting
// buildUpsert -> parameterised INSERT ... ON CONFLICT (id) DO UPDATE ... WHERE row IS DISTINCT FROM excluded
// resolveExecutor -> accept a transaction-bound executor or open one transaction from a PgClient
// sanitizeDatabaseError -> keep constraint/table/column diagnostics, drop row values
// END_MODULE_MAP

import type { PgExecutor } from "../../../data/src/foundation/index";
import {
  DemoSeedError,
  isSeedClient,
  SEED_LOG_MARKERS,
  type RunSeedOptions,
  type SeedReport,
  type SeedRow,
  type SeedTableCounts,
  type SeedTablePlan,
} from "./contract";

const DEFAULT_BATCH_SIZE = 1000;
const MAX_BIND_PARAMETERS = 60_000;
const SEED_TABLE_LIMIT = 120;

interface ResolvedExecutor {
  readonly executor: PgExecutor;
  readonly transactional: boolean;
  readonly commit: () => Promise<void>;
  readonly rollback: () => Promise<void>;
  readonly close: () => Promise<void>;
}

function quoteIdentifier(value: string): string {
  if (!/^[a-z_][a-z0-9_]*$/u.test(value)) {
    throw new DemoSeedError("DEMOSEED_INVALID_INPUT", "Refusing an unsafe SQL identifier.", "identifier");
  }
  return `"${value}"`;
}

function sanitizeDatabaseError(error: unknown): string {
  if (typeof error !== "object" || error === null) {
    return "unknown database failure";
  }
  const record = error as Readonly<Record<string, unknown>>;
  const parts: string[] = [];
  for (const field of ["code", "table", "column", "constraint"] as const) {
    const value = record[field];
    if (typeof value === "string" && value.length > 0) {
      parts.push(`${field}=${value}`);
    }
  }
  return parts.length === 0 ? "database failure" : parts.join(" ");
}

async function resolveExecutor(options: RunSeedOptions): Promise<ResolvedExecutor> {
  const { executor } = options;
  if (isSeedClient(executor)) {
    const connection = await executor.connect();
    const transaction = await connection.begin();
    return {
      executor: transaction,
      transactional: true,
      commit: () => transaction.commit(),
      rollback: () => transaction.rollback(),
      close: async () => {
        await connection.close();
      },
    };
  }
  return {
    executor,
    transactional: false,
    commit: async () => undefined,
    rollback: async () => undefined,
    close: async () => undefined,
  };
}

function buildUpsert(
  table: SeedTablePlan,
  rows: readonly SeedRow[],
): { sql: string; values: readonly unknown[] } {
  const columns = table.columns;
  const jsonColumns = new Set(table.jsonColumns);
  const values: unknown[] = [];
  const tuples: string[] = [];
  for (const row of rows) {
    const placeholders: string[] = [];
    for (const column of columns) {
      const value = row[column] ?? null;
      if (jsonColumns.has(column)) {
        values.push(value === null ? null : JSON.stringify(value));
        placeholders.push(`$${String(values.length)}::jsonb`);
      } else {
        values.push(value);
        placeholders.push(`$${String(values.length)}`);
      }
    }
    tuples.push(`(${placeholders.join(", ")})`);
  }
  const columnList = columns.map(quoteIdentifier).join(", ");
  const updateList = columns
    .filter((column) => column !== "id")
    .map((column) => `${quoteIdentifier(column)} = excluded.${quoteIdentifier(column)}`)
    .join(", ");
  const differenceRight = columns.map((column) => `excluded.${quoteIdentifier(column)}`).join(", ");
  const qualified = `public.${quoteIdentifier(table.table)}`;
  const differenceLeft = columns.map((column) => `${qualified}.${quoteIdentifier(column)}`).join(", ");
  const sql = [
    `INSERT INTO public.${quoteIdentifier(table.table)} (${columnList})`,
    `VALUES ${tuples.join(", ")}`,
    `ON CONFLICT (${table.conflictTarget.map(quoteIdentifier).join(", ")})`,
    `DO UPDATE SET ${updateList}`,
    `WHERE (${differenceLeft}) IS DISTINCT FROM (${differenceRight})`,
    `RETURNING (xmax = 0) AS inserted`,
  ].join(" ");
  return { sql, values };
}

async function setTenantScope(executor: PgExecutor, tenantId: string, transactional: boolean): Promise<void> {
  await executor.query(`SELECT set_config('app.tenant_id', $1, ${transactional ? "true" : "false"})`, [tenantId]);
}

async function applyTable(
  executor: PgExecutor,
  table: SeedTablePlan,
  batchSize: number,
): Promise<SeedTableCounts> {
  let inserted = 0;
  let updated = 0;
  let returned = 0;
  const perStatement = Math.max(1, Math.min(batchSize, Math.floor(MAX_BIND_PARAMETERS / Math.max(1, table.columns.length))));
  for (let offset = 0; offset < table.rows.length; offset += perStatement) {
    const batch = table.rows.slice(offset, offset + perStatement);
    const { sql, values } = buildUpsert(table, batch);
    try {
      const result = await executor.query(sql, values);
      for (const row of result.rows) {
        returned += 1;
        if (row["inserted"] === true) {
          inserted += 1;
        } else {
          updated += 1;
        }
      }
    } catch (error) {
      throw new DemoSeedError(
        "DEMOSEED_EXECUTION_FAILED",
        `Seed failed while applying table ${table.table} (batch at row ${String(offset)}): ${sanitizeDatabaseError(error)}.`,
        table.table,
      );
    }
  }
  return Object.freeze({ inserted, updated, skipped: table.rows.length - returned });
}

// START_CONTRACT: runSeed
// INPUTS: plan plus an injected executor or PgClient and optional batch size/table filters.
// OUTPUTS: per-table inserted/updated/skipped counts and totals; the run is repeatable without duplicates.
// ERRORS: DEMOSEED_INVALID_INPUT for an empty plan; DEMOSEED_EXECUTION_FAILED with a sanitized database diagnostic.
// INVARIANTS: rows are upserted by deterministic id; unchanged rows are skipped, never rewritten; tenant scope is set.
// END_CONTRACT: runSeed
// START_BLOCK_APPLY_PLAN
export async function runSeed(options: RunSeedOptions): Promise<SeedReport> {
  const { plan } = options;
  if (plan.tables.length === 0 || plan.tables.length > SEED_TABLE_LIMIT) {
    throw new DemoSeedError("DEMOSEED_INVALID_INPUT", "The seed plan has an unexpected table count.", "plan");
  }
  const batchSize = options.batchSize ?? DEFAULT_BATCH_SIZE;
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 1000) {
    throw new DemoSeedError("DEMOSEED_INVALID_INPUT", "Batch size must be between 1 and 1000.", "batchSize");
  }
  const onlyTables = options.onlyTables === undefined ? null : new Set(options.onlyTables);
  const resumeFrom = options.resumeFrom ?? null;
  const tables: Record<string, SeedTableCounts> = {};
  let reachedResumePoint = resumeFrom === null;
  const totals = { inserted: 0, updated: 0, skipped: 0 };

  const resolved = await resolveExecutor(options);
  const logger = options.logger;
  try {
    await setTenantScope(resolved.executor, plan.mainTenant.tenantId, resolved.transactional);
    logger?.info(
      `${SEED_LOG_MARKERS.runner} start tables=${String(plan.tables.length)} rows=${String(plan.totalRows)}`,
    );

    const isolation = plan.isolationTenantRow;
    const isolationTable: SeedTablePlan = Object.freeze({
      table: "tenants",
      columns: Object.freeze(Object.keys(isolation)),
      jsonColumns: Object.freeze(["settings"]),
      conflictTarget: Object.freeze(["id"]),
      rows: Object.freeze([isolation]),
    });
    await setTenantScope(resolved.executor, plan.isolationTenant.tenantId, resolved.transactional);
    const isolationCounts = await applyTable(resolved.executor, isolationTable, 1);
    tables["tenants.isolation"] = isolationCounts;
    await setTenantScope(resolved.executor, plan.mainTenant.tenantId, resolved.transactional);

    for (const table of plan.tables) {
      if (!reachedResumePoint) {
        if (table.table === resumeFrom) {
          reachedResumePoint = true;
        } else {
          tables[table.table] = Object.freeze({ inserted: 0, updated: 0, skipped: table.rows.length });
          continue;
        }
      }
      if (onlyTables !== null && !onlyTables.has(table.table)) {
        tables[table.table] = Object.freeze({ inserted: 0, updated: 0, skipped: table.rows.length });
        continue;
      }
      const startedAt = Date.now();
      const counts = await applyTable(resolved.executor, table, batchSize);
      const durationMs = Date.now() - startedAt;
      tables[table.table] = counts;
      totals.inserted += counts.inserted;
      totals.updated += counts.updated;
      totals.skipped += counts.skipped;
      logger?.info(
        `${SEED_LOG_MARKERS.runner} table=${table.table} inserted=${String(counts.inserted)} updated=${String(counts.updated)} skipped=${String(counts.skipped)} ms=${String(durationMs)}`,
      );
    }
    totals.inserted += isolationCounts.inserted;
    totals.updated += isolationCounts.updated;
    totals.skipped += isolationCounts.skipped;
    await resolved.commit();
    logger?.info(
      `${SEED_LOG_MARKERS.runner} committed inserted=${String(totals.inserted)} updated=${String(totals.updated)} skipped=${String(totals.skipped)}`,
    );
    return Object.freeze({
      seedKey: plan.seedKey,
      profile: plan.profile.name,
      generatedAt: plan.generatedAt,
      planHash: plan.hash,
      tenantId: plan.mainTenant.tenantId,
      tables: Object.freeze(tables),
      totals: Object.freeze({ ...totals, planned: plan.totalRows + 1 }),
      resumedFrom: resumeFrom,
    });
  } catch (error) {
    try {
      await resolved.rollback();
    } catch {
      // The original failure is already surfaced; rollback outcome must not mask it.
    }
    logger?.info(`${SEED_LOG_MARKERS.runner} aborted`);
    throw error;
  } finally {
    await resolved.close();
  }
}
// END_BLOCK_APPLY_PLAN
