// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Provide the PostgreSQL M-030 LedgerStore: recorder-subordinate movements, aggregates, reversals and queries.
// SCOPE: The five LedgerStore operations only; posting policy, register definitions and aggregate math stay in M-030.
// DEPENDS: M-002 PgExecutor/Decimal; M-060 ledger_movements/ledger_aggregates; M-030 LedgerStore port.
// LINKS: docs/modules/M-030.xml; docs/modules/M-062.xml; docs/verification/V-M-062.xml
// END_MODULE_CONTRACT

import type { Clock, DatabaseLogger, Decimal, PgRow } from "../../foundation/index";
import { formatDecimal, parseDecimal } from "../../foundation/index";
import type {
  LedgerAggregate,
  LedgerAggregateChange,
  LedgerAggregateReadOptions,
  LedgerDimensionValue,
  LedgerMovement,
  LedgerRecorderRef,
  LedgerRegisterName,
  LedgerResourceTotals,
  LedgerStore,
  LedgerTransaction,
} from "../../ledger/index";
import {
  asInt,
  asText,
  asUtcTimestamp,
  applyScope,
  executeStatement,
  failInvalid,
  failPolicy,
  jsonParam,
  logMarker,
  queryRows,
  requireBoundedText,
  requireRecord,
  requireUuid,
} from "./sql";

export const POSTGRES_LEDGER_LOG_MARKERS = Object.freeze({
  postMovements: "[PostgresRepositoriesDelivery][LedgerStore][BLOCK_POST_MOVEMENTS]",
});

export interface PostgresLedgerStoreOptions {
  /** Optional tenant scope; required when a movement read omits the recorder filter. */
  readonly tenantId?: string;
  readonly clientId?: string | null;
  readonly clock?: Clock;
  readonly logger?: DatabaseLogger;
}

const SILENT_LOGGER: DatabaseLogger = Object.freeze({ info: () => undefined });

const MOVEMENT_COLUMNS = Object.freeze([
  "id", "tenant_id", "register", "recorder_kind", "recorder_id", "line_number", "period",
  "dimensions", "resources", "attributes", "entry_kind", "reversal_of_id", "recorded_at",
  "created_at", "updated_at",
] as const);

const AGGREGATE_COLUMNS = Object.freeze([
  "tenant_id", "register", "period", "dimension_key", "dimensions", "resources", "net_line_count",
] as const);

export function ledgerDimensionKey(dimensions: readonly LedgerDimensionValue[]): string {
  return dimensions
    .map((dimension) => `${dimension.name}=${dimension.type}:${dimension.id ?? ""}`)
    .join(",");
}

export function ledgerAggregateKey(
  tenantId: string,
  register: string,
  period: string,
  dimensions: readonly LedgerDimensionValue[],
): string {
  return `${tenantId}|${register}|${period}|${ledgerDimensionKey(dimensions)}`;
}

function serializeDimensions(dimensions: readonly LedgerDimensionValue[]): string {
  return jsonParam(
    dimensions.map((dimension) => ({
      name: requireBoundedText(dimension.name, "movement.dimensions[].name", 128),
      type: requireBoundedText(dimension.type, "movement.dimensions[].type", 64),
      id: dimension.id === null ? null : requireUuid(dimension.id, "movement.dimensions[].id"),
    })),
  );
}

function serializeResources(resources: Readonly<Record<string, Decimal>>): string {
  const entries: Record<string, string> = {};
  for (const [name, value] of Object.entries(resources)) {
    entries[requireBoundedText(name, "movement.resources.name", 128)] = formatDecimal(value);
  }
  return jsonParam(entries);
}

function serializeAttributes(attributes: Readonly<Record<string, Decimal | null>>): string {
  const entries: Record<string, string | null> = {};
  for (const [name, value] of Object.entries(attributes)) {
    entries[requireBoundedText(name, "movement.attributes.name", 128)] =
      value === null ? null : formatDecimal(value);
  }
  return jsonParam(entries);
}

function serializeAggregateResources(
  resources: Readonly<Record<string, LedgerResourceTotals>>,
): string {
  const entries: Record<string, { receipt: string; expense: string }> = {};
  for (const [name, value] of Object.entries(resources)) {
    entries[requireBoundedText(name, "aggregate.resources.name", 128)] = {
      receipt: formatDecimal(value.receipt),
      expense: formatDecimal(value.expense),
    };
  }
  return jsonParam(entries);
}

function parseDimensions(value: unknown): readonly LedgerDimensionValue[] {
  const parsed = typeof value === "string" ? JSON.parse(value) : value;
  if (!Array.isArray(parsed)) {
    return failInvalid("row.dimensions", "was not a dimension array.");
  }
  return Object.freeze(
    parsed.map((entry) => {
      const record = requireRecord(entry, "row.dimensions[]");
      return Object.freeze({
        name: asText(record["name"], "dimensions.name"),
        type: asText(record["type"], "dimensions.type") as LedgerDimensionValue["type"],
        id: record["id"] === null || record["id"] === undefined
          ? null
          : requireUuid(record["id"], "dimensions.id"),
      });
    }),
  );
}

function parseResources(value: unknown): Readonly<Record<string, Decimal>> {
  const parsed = typeof value === "string" ? JSON.parse(value) : value;
  const record = requireRecord(parsed, "row.resources");
  const result: Record<string, Decimal> = {};
  for (const [name, entry] of Object.entries(record)) {
    result[name] = parseDecimalValue(entry, `resources.${name}`);
  }
  return Object.freeze(result);
}

function parseAttributes(value: unknown): Readonly<Record<string, Decimal | null>> {
  const parsed = typeof value === "string" ? JSON.parse(value) : value;
  const record = requireRecord(parsed, "row.attributes");
  const result: Record<string, Decimal | null> = {};
  for (const [name, entry] of Object.entries(record)) {
    result[name] = entry === null ? null : parseDecimalValue(entry, `attributes.${name}`);
  }
  return Object.freeze(result);
}

function parseDecimalValue(value: unknown, field: string): Decimal {
  if (typeof value !== "string") {
    return failInvalid(`row.${field}`, "was not an exact decimal value.");
  }
  try {
    return parseDecimal(value);
  } catch {
    return failInvalid(`row.${field}`, "was not an exact decimal value.");
  }
}

function parseAggregateResources(
  value: unknown,
): Readonly<Record<string, LedgerResourceTotals>> {
  const parsed = typeof value === "string" ? JSON.parse(value) : value;
  const record = requireRecord(parsed, "row.resources");
  const result: Record<string, LedgerResourceTotals> = {};
  for (const [name, entry] of Object.entries(record)) {
    const totals = requireRecord(entry, `row.resources.${name}`);
    result[name] = Object.freeze({
      receipt: parseDecimalValue(totals["receipt"], "receipt"),
      expense: parseDecimalValue(totals["expense"], "expense"),
    });
  }
  return Object.freeze(result);
}

function mapMovement(row: PgRow): LedgerMovement {
  return Object.freeze({
    id: requireUuid(row["id"], "movement.id"),
    register: asText(row["register"], "register") as LedgerRegisterName,
    recorder: Object.freeze({
      documentType: asText(row["recorder_kind"], "recorder_kind") as LedgerRecorderRef["documentType"],
      id: requireUuid(row["recorder_id"], "recorder_id"),
      tenantId: requireUuid(row["tenant_id"], "movement.tenant_id"),
    }),
    lineNumber: asInt(row["line_number"], "line_number"),
    period: asUtcTimestamp(row["period"], "period"),
    dimensions: parseDimensions(row["dimensions"]),
    resources: parseResources(row["resources"]),
    attributes: parseAttributes(row["attributes"]),
    entryKind: asText(row["entry_kind"], "entry_kind") as LedgerMovement["entryKind"],
    reversalOf: row["reversal_of_id"] === null || row["reversal_of_id"] === undefined
      ? null
      : requireUuid(row["reversal_of_id"], "reversal_of_id"),
    recordedAt: asUtcTimestamp(row["recorded_at"], "recorded_at"),
  });
}

function mapAggregate(row: PgRow): LedgerAggregate {
  return Object.freeze({
    tenantId: requireUuid(row["tenant_id"], "aggregate.tenant_id"),
    register: asText(row["register"], "aggregate.register") as LedgerRegisterName,
    period: asUtcTimestamp(row["period"], "aggregate.period"),
    dimensions: parseDimensions(row["dimensions"]),
    resources: parseAggregateResources(row["resources"]),
    netLineCount: asInt(row["net_line_count"], "net_line_count"),
  });
}

function recorderMatches(movement: LedgerMovement, recorder: LedgerRecorderRef): boolean {
  return (
    movement.recorder.tenantId === recorder.tenantId &&
    movement.recorder.documentType === recorder.documentType &&
    movement.recorder.id === recorder.id
  );
}

function buildMovementInsert(movements: readonly LedgerMovement[]): {
  readonly sql: string;
  readonly params: readonly unknown[];
} {
  const params: unknown[] = [];
  const tuples = movements.map((movement) => {
    const values = [
      requireUuid(movement.id, "movement.id"),
      requireUuid(movement.recorder.tenantId, "movement.recorder.tenantId"),
      requireBoundedText(movement.register, "movement.register", 128),
      requireBoundedText(movement.recorder.documentType, "movement.recorder.documentType", 64),
      requireUuid(movement.recorder.id, "movement.recorder.id"),
      movement.lineNumber,
      movement.period,
      serializeDimensions(movement.dimensions),
      serializeResources(movement.resources),
      serializeAttributes(movement.attributes),
      requireBoundedText(movement.entryKind, "movement.entryKind", 16),
      movement.reversalOf === null ? null : requireUuid(movement.reversalOf, "movement.reversalOf"),
      movement.recordedAt,
      movement.recordedAt,
      movement.recordedAt,
    ];
    const start = params.length;
    params.push(...values);
    return `(${values.map((_, index) => `$${String(start + index + 1)}`).join(", ")})`;
  });
  const sql = `INSERT INTO ledger_movements (${MOVEMENT_COLUMNS.join(", ")}) VALUES ${tuples.join(", ")}`;
  return { sql, params };
}

function splitAggregateKey(key: string): {
  readonly tenantId: string;
  readonly register: string;
  readonly period: string;
  readonly dimensionKey: string;
} {
  const parts = key.split("|");
  if (parts.length !== 4) {
    return failInvalid("aggregate.key", "must be the canonical tenant|register|period|dimension key.");
  }
  return {
    tenantId: requireUuid(parts[0], "aggregate.key.tenantId"),
    register: requireBoundedText(parts[1], "aggregate.key.register", 128),
    period: requireBoundedText(parts[2], "aggregate.key.period", 64),
    dimensionKey: parts[3] ?? "",
  };
}

// START_CONTRACT: createPostgresLedgerStore
// INPUTS: Optional tenant scope, clock and marker logger.
// OUTPUTS: LedgerStore executing every operation through the caller transaction executor.
// ERRORS: POSTGRESDELIVERY_* typed errors; every write stays inside the caller transaction.
// END_CONTRACT: createPostgresLedgerStore
export function createPostgresLedgerStore(options: PostgresLedgerStoreOptions = {}): LedgerStore {
  const logger = options.logger ?? SILENT_LOGGER;
  const scopeTenant =
    options.tenantId === undefined ? null : requireUuid(options.tenantId, "scope.tenantId");
  const scopeClient =
    options.clientId === undefined || options.clientId === null
      ? null
      : requireUuid(options.clientId, "scope.clientId");

  const resolveTenant = (candidate: string | null, field: string): string => {
    if (candidate === null) {
      if (scopeTenant === null) {
        return failInvalid(field, "requires a tenant scope on the store or on the operation.");
      }
      return scopeTenant;
    }
    const exact = requireUuid(candidate, field);
    if (scopeTenant !== null && exact !== scopeTenant) {
      return failPolicy(field, "must match the ledger store tenant scope.");
    }
    return exact;
  };

  const resolveReadTenant = (
    readOptions: LedgerAggregateReadOptions | undefined,
  ): string => {
    const requested =
      readOptions?.tenantId === undefined
        ? scopeTenant
        : requireUuid(readOptions.tenantId, "aggregate.tenantId");
    return resolveTenant(requested, "aggregate.tenantId");
  };

  const readMovements = async (
    transaction: LedgerTransaction,
    register: LedgerRegisterName,
    recorder?: LedgerRecorderRef,
  ): Promise<readonly LedgerMovement[]> => {
    const tenantId = resolveTenant(recorder?.tenantId ?? null, "movement.tenantId");
    await applyScope(transaction.executor, tenantId, scopeClient ?? null);
    const params: unknown[] = [tenantId, requireBoundedText(register, "register", 128)];
    let sql = `SELECT ${MOVEMENT_COLUMNS.join(", ")} FROM ledger_movements WHERE tenant_id = $1 AND register = $2`;
    if (recorder !== undefined) {
      params.push(
        requireBoundedText(recorder.documentType, "recorder.documentType", 64),
        requireUuid(recorder.id, "recorder.id"),
      );
      sql += " AND recorder_kind = $3 AND recorder_id = $4";
    }
    sql += " ORDER BY recorder_kind ASC, recorder_id ASC, line_number ASC, id ASC";
    const rows = await queryRows<PgRow>(transaction.executor, sql, params);
    return Object.freeze(rows.map((row) => mapMovement(row)));
  };

  const insertMovements = async (
    transaction: LedgerTransaction,
    register: LedgerRegisterName,
    movements: readonly LedgerMovement[],
    tenantId: string,
  ): Promise<void> => {
    const validated = movements.map((movement) => {
      if (movement.register !== register) {
        return failInvalid("movement.register", "must match the target register.");
      }
      if (requireUuid(movement.recorder.tenantId, "movement.recorder.tenantId") !== tenantId) {
        return failPolicy("movement.recorder.tenantId", "must match the resolved tenant scope.");
      }
      return movement;
    });
    if (validated.length === 0) {
      return;
    }
    const { sql, params } = buildMovementInsert(validated);
    await executeStatement(transaction.executor, sql, params);
  };

  // START_BLOCK_POST_MOVEMENTS
  const replaceRecorderMovements = async (
    transaction: LedgerTransaction,
    register: LedgerRegisterName,
    recorder: LedgerRecorderRef,
    movements: readonly LedgerMovement[],
  ): Promise<void> => {
    const tenantId = resolveTenant(recorder.tenantId, "recorder.tenantId");
    await applyScope(transaction.executor, tenantId, scopeClient ?? null);
    for (const movement of movements) {
      if (!recorderMatches(movement, recorder)) {
        failInvalid("movement.recorder", "must match the recorder being replaced.");
      }
    }
    await executeStatement(
      transaction.executor,
      "DELETE FROM ledger_movements WHERE tenant_id = $1 AND register = $2 AND recorder_kind = $3 AND recorder_id = $4",
      [
        tenantId,
        requireBoundedText(register, "register", 128),
        requireBoundedText(recorder.documentType, "recorder.documentType", 64),
        requireUuid(recorder.id, "recorder.id"),
      ],
    );
    await insertMovements(transaction, register, movements, tenantId);
    logMarker(
      logger,
      POSTGRES_LEDGER_LOG_MARKERS.postMovements,
      "Recorder movements were replaced inside the caller transaction.",
    );
  };

  const appendMovements = async (
    transaction: LedgerTransaction,
    register: LedgerRegisterName,
    movements: readonly LedgerMovement[],
  ): Promise<void> => {
    const first = movements[0];
    const tenantId = resolveTenant(first?.recorder.tenantId ?? null, "movement.tenantId");
    await applyScope(transaction.executor, tenantId, scopeClient ?? null);
    await insertMovements(transaction, register, movements, tenantId);
    logMarker(
      logger,
      POSTGRES_LEDGER_LOG_MARKERS.postMovements,
      "Reversal movements were appended inside the caller transaction.",
    );
  };
  // END_BLOCK_POST_MOVEMENTS

  const readAggregates = async (
    transaction: LedgerTransaction,
    register: LedgerRegisterName,
    readOptions?: LedgerAggregateReadOptions,
  ): Promise<readonly LedgerAggregate[]> => {
    const tenantId = resolveReadTenant(readOptions);
    await applyScope(transaction.executor, tenantId, scopeClient ?? null);
    const lock = readOptions?.forUpdate === true ? " FOR UPDATE" : "";
    const rows = await queryRows<PgRow>(
      transaction.executor,
      `SELECT ${AGGREGATE_COLUMNS.join(", ")} FROM ledger_aggregates WHERE tenant_id = $1 AND register = $2 ORDER BY period ASC, dimension_key ASC${lock}`,
      [tenantId, requireBoundedText(register, "register", 128)],
    );
    return Object.freeze(rows.map((row) => mapAggregate(row)));
  };

  const applyAggregateChanges = async (
    transaction: LedgerTransaction,
    register: LedgerRegisterName,
    changes: readonly LedgerAggregateChange[],
  ): Promise<void> => {
    if (changes.length === 0) {
      return;
    }
    const first = changes[0];
    const tenantId = resolveTenant(
      first?.aggregate?.tenantId ?? (first === undefined ? null : splitAggregateKey(first.key).tenantId),
      "aggregate.tenantId",
    );
    await applyScope(transaction.executor, tenantId, scopeClient ?? null);
    for (const change of changes) {
      if (change.aggregate === null) {
        const key = splitAggregateKey(change.key);
        if (key.tenantId !== tenantId) {
          failPolicy("aggregate.key.tenantId", "must match the resolved tenant scope.");
        }
        await executeStatement(
          transaction.executor,
          "DELETE FROM ledger_aggregates WHERE tenant_id = $1 AND register = $2 AND period = $3 AND dimension_key = $4",
          [key.tenantId, key.register, key.period, key.dimensionKey],
        );
        continue;
      }
      const aggregate = change.aggregate;
      if (aggregate.register !== register) {
        failInvalid("aggregate.register", "must match the target register.");
      }
      if (requireUuid(aggregate.tenantId, "aggregate.tenantId") !== tenantId) {
        failPolicy("aggregate.tenantId", "must match the resolved tenant scope.");
      }
      const dimensionKey = ledgerDimensionKey(aggregate.dimensions);
      const expectedKey = ledgerAggregateKey(tenantId, register, aggregate.period, aggregate.dimensions);
      if (change.key !== expectedKey) {
        failInvalid("aggregate.key", "must match the aggregate tenant, register, period and dimensions.");
      }
      await executeStatement(
        transaction.executor,
        `INSERT INTO ledger_aggregates (${AGGREGATE_COLUMNS.join(", ")})
VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb, $7)
ON CONFLICT (tenant_id, register, period, dimension_key) DO UPDATE SET
  dimensions = EXCLUDED.dimensions, resources = EXCLUDED.resources,
  net_line_count = EXCLUDED.net_line_count,
  updated_at = now(), version = ledger_aggregates.version + 1`,
        [
          tenantId,
          requireBoundedText(register, "register", 128),
          aggregate.period,
          dimensionKey,
          serializeDimensions(aggregate.dimensions),
          serializeAggregateResources(aggregate.resources),
          aggregate.netLineCount,
        ],
      );
    }
  };

  return Object.freeze({
    readMovements,
    replaceRecorderMovements,
    appendMovements,
    readAggregates,
    applyAggregateChanges,
  });
}

/** Exposed for tests: canonical movement/aggregate column order. */
export const LEDGER_STORE_SQL_CONTRACT = Object.freeze({
  columns: MOVEMENT_COLUMNS,
  aggregateColumns: AGGREGATE_COLUMNS,
});
