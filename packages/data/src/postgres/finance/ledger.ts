// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Implement the M-030 LedgerStore SQL port over ledger_movements and ledger_aggregates.
// SCOPE: Transaction-bound movement replacement/append, aggregate reads with optional row locks and aggregate upserts.
// DEPENDS: M-002 PgExecutor/Decimal; M-030 LedgerStore port; M-060 ledger_movements/ledger_aggregates tables.
// LINKS: docs/modules/M-063.xml; docs/verification/V-M-063.xml
// END_MODULE_CONTRACT

// START_MODULE_MAP
// createLedgerStore -> LedgerStore bound to the caller LedgerTransaction.executor
// movementToParams / mapMovement -> exact JSON resource serialization without floating point
// mapAggregate -> resource totals parsed back into branded Decimals
// END_MODULE_MAP

// START_CHANGE_SUMMARY
// - Add the PostgreSQL LedgerStore adapter deferred by M-030, sharing the caller ledger transaction.
// - Serialize Decimal resources as exact strings and read them back through parseDecimal.
// - Issue SELECT ... FOR UPDATE for aggregate reads when the engine asks for write-time locking.
// END_CHANGE_SUMMARY

import type { Decimal } from "../../foundation/index";
import { formatDecimal, parseDecimal } from "../../foundation/index";
import type {
  LedgerAggregate,
  LedgerAggregateChange,
  LedgerAggregateReadOptions,
  LedgerDimensionValue,
  LedgerMovement,
  LedgerRecorderDocument,
  LedgerRecorderRef,
  LedgerRegisterName,
  LedgerResourceTotals,
  LedgerStore,
  LedgerTransaction,
} from "../../ledger/index";
import { financePolicyViolation, invalidFinanceInput } from "./errors";
import {
  rowInteger,
  rowJson,
  rowString,
  rowStringOrNull,
  rowTimestamp,
  type SqlRow,
} from "./mapping";
import {
  applyTenantScope,
  requireTenantId,
  resolveFinanceOptions,
  type FinanceRepositoryOptions,
} from "./options";

const MOVEMENT_COLUMNS = `id, register, recorder_kind, recorder_id, line_number, period, dimensions,
  resources, attributes, entry_kind, reversal_of_id, recorded_at`;

const AGGREGATE_COLUMNS = `tenant_id, register, period, dimension_key, dimensions, resources, net_line_count`;

function requireRecorder(recorder: LedgerRecorderRef): LedgerRecorderRef {
  if (
    recorder === null ||
    typeof recorder !== "object" ||
    typeof recorder.documentType !== "string" ||
    typeof recorder.id !== "string" ||
    typeof recorder.tenantId !== "string"
  ) {
    invalidFinanceInput("recorder", "must carry documentType, id and tenantId.");
  }
  return recorder;
}

function serializeDimensions(dimensions: readonly LedgerDimensionValue[]): string {
  return JSON.stringify(
    dimensions.map((dimension) => ({
      name: dimension.name,
      type: dimension.type,
      id: dimension.id,
    })),
  );
}

function serializeResourceTotals(
  resources: Readonly<Record<string, LedgerResourceTotals>>,
): string {
  const serialized: Record<string, { receipt: string; expense: string }> = {};
  for (const [name, totals] of Object.entries(resources)) {
    serialized[name] = {
      receipt: formatDecimal(totals.receipt),
      expense: formatDecimal(totals.expense),
    };
  }
  return JSON.stringify(serialized);
}

function serializeDecimalRecord(
  values: Readonly<Record<string, Decimal | null>>,
): string {
  const serialized: Record<string, string | null> = {};
  for (const [name, value] of Object.entries(values)) {
    serialized[name] = value === null ? null : formatDecimal(value);
  }
  return JSON.stringify(serialized);
}

function parseDimensions(value: unknown, field: string): readonly LedgerDimensionValue[] {
  if (!Array.isArray(value)) {
    invalidFinanceInput(field, "must be a JSON dimension array.");
  }
  return Object.freeze(
    value.map((entry) => {
      if (entry === null || typeof entry !== "object" || Array.isArray(entry)) {
        invalidFinanceInput(field, "must contain dimension objects.");
      }
      const record = entry as Record<string, unknown>;
      const id = record["id"];
      if (typeof record["name"] !== "string" || typeof record["type"] !== "string") {
        invalidFinanceInput(field, "must contain named, typed dimensions.");
      }
      if (id !== null && typeof id !== "string") {
        invalidFinanceInput(field, "must contain a string or null dimension id.");
      }
      return {
        name: record["name"],
        type: record["type"] as LedgerDimensionValue["type"],
        id: id as string | null,
      };
    }),
  );
}

function parseDecimalRecord(value: unknown, field: string): Readonly<Record<string, Decimal>> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    invalidFinanceInput(field, "must be a JSON resource object.");
  }
  const parsed: Record<string, Decimal> = {};
  for (const [name, raw] of Object.entries(value as Record<string, unknown>)) {
    if (typeof raw !== "string") {
      invalidFinanceInput(field, "must contain exact decimal strings.");
    }
    parsed[name] = parseDecimal(raw);
  }
  return Object.freeze(parsed);
}

function parseNullableDecimalRecord(
  value: unknown,
  field: string,
): Readonly<Record<string, Decimal | null>> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    invalidFinanceInput(field, "must be a JSON attribute object.");
  }
  const parsed: Record<string, Decimal | null> = {};
  for (const [name, raw] of Object.entries(value as Record<string, unknown>)) {
    if (raw === null) {
      parsed[name] = null;
      continue;
    }
    if (typeof raw !== "string") {
      invalidFinanceInput(field, "must contain exact decimal strings or null.");
    }
    parsed[name] = parseDecimal(raw);
  }
  return Object.freeze(parsed);
}

function parseResourceTotals(
  value: unknown,
  field: string,
): Readonly<Record<string, LedgerResourceTotals>> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    invalidFinanceInput(field, "must be a JSON resource-totals object.");
  }
  const totals: Record<string, LedgerResourceTotals> = {};
  for (const [name, raw] of Object.entries(value as Record<string, unknown>)) {
    if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
      invalidFinanceInput(field, "must contain receipt/expense totals.");
    }
    const record = raw as Record<string, unknown>;
    if (typeof record["receipt"] !== "string" || typeof record["expense"] !== "string") {
      invalidFinanceInput(field, "must contain exact receipt/expense strings.");
    }
    totals[name] = Object.freeze({
      receipt: parseDecimal(record["receipt"]),
      expense: parseDecimal(record["expense"]),
    });
  }
  return Object.freeze(totals);
}

function mapMovement(row: SqlRow, tenantId: string): LedgerMovement {
  return {
    id: rowString(row, "id"),
    register: rowString(row, "register") as LedgerRegisterName,
    recorder: {
      documentType: rowString(row, "recorder_kind") as LedgerRecorderDocument,
      id: rowString(row, "recorder_id"),
      tenantId,
    },
    lineNumber: rowInteger(row, "line_number"),
    period: rowTimestamp(row, "period"),
    dimensions: parseDimensions(rowJson(row, "dimensions"), "dimensions"),
    resources: parseDecimalRecord(rowJson(row, "resources"), "resources"),
    attributes: parseNullableDecimalRecord(rowJson(row, "attributes"), "attributes"),
    entryKind: rowString(row, "entry_kind") as LedgerMovement["entryKind"],
    reversalOf: rowStringOrNull(row, "reversal_of_id"),
    recordedAt: rowTimestamp(row, "recorded_at"),
  };
}

function mapAggregate(row: SqlRow): LedgerAggregate {
  return {
    tenantId: rowString(row, "tenant_id"),
    register: rowString(row, "register") as LedgerRegisterName,
    period: rowTimestamp(row, "period"),
    dimensions: parseDimensions(rowJson(row, "dimensions"), "dimensions"),
    resources: parseResourceTotals(rowJson(row, "resources"), "resources"),
    netLineCount: rowInteger(row, "net_line_count"),
  };
}

async function insertMovement(
  executor: LedgerTransaction["executor"],
  tenantId: string,
  movement: LedgerMovement,
): Promise<void> {
  await executor.query(
    `INSERT INTO ledger_movements
      (id, tenant_id, version, created_at, updated_at, register, recorder_kind, recorder_id, line_number,
       period, dimensions, resources, attributes, entry_kind, reversal_of_id, recorded_at)
     VALUES ($1,$2,1,$3,$3,$4,$5,$6,$7,$8,$9::jsonb,$10::jsonb,$11::jsonb,$12,$13,$14)`,
    [
      movement.id,
      tenantId,
      movement.recordedAt,
      movement.register,
      movement.recorder.documentType,
      movement.recorder.id,
      movement.lineNumber,
      movement.period,
      serializeDimensions(movement.dimensions),
      serializeDecimalRecord(movement.resources),
      serializeDecimalRecord(movement.attributes),
      movement.entryKind,
      movement.reversalOf,
      movement.recordedAt,
    ],
  );
}

// START_CONTRACT: createLedgerStore
// INPUTS: Injected M-002 client plus an optional default tenant; every operation uses transaction.executor.
// OUTPUTS: LedgerStore that never opens an independent transaction and preserves exact resources.
// ERRORS: POSTGRESFINANCE_INVALID_INPUT for malformed movements/aggregates or missing tenant scope.
// END_CONTRACT: createLedgerStore
export function createLedgerStore(
  rawOptions: FinanceRepositoryOptions,
): LedgerStore {
  const options = resolveFinanceOptions(rawOptions);

  return Object.freeze({
    readMovements: async (
      transaction: LedgerTransaction,
      register: LedgerRegisterName,
      recorder?: LedgerRecorderRef | undefined,
    ): Promise<readonly LedgerMovement[]> => {
      if (typeof register !== "string" || register.length === 0) {
        invalidFinanceInput("register", "must be a non-empty register name.");
      }
      const tenantId = recorder === undefined
        ? requireTenantId(options.tenantId, "tenantId")
        : requireTenantId(requireRecorder(recorder).tenantId, "recorder.tenantId");
      await applyTenantScope(transaction.executor, { tenantId });
      const result = await transaction.executor.query<SqlRow>(
        recorder === undefined
          ? `SELECT ${MOVEMENT_COLUMNS} FROM ledger_movements
              WHERE tenant_id = $1 AND register = $2
              ORDER BY line_number ASC, id ASC`
          : `SELECT ${MOVEMENT_COLUMNS} FROM ledger_movements
              WHERE tenant_id = $1 AND register = $2 AND recorder_kind = $3 AND recorder_id = $4
              ORDER BY line_number ASC, id ASC`,
        recorder === undefined
          ? [tenantId, register]
          : [tenantId, register, recorder.documentType, recorder.id],
      );
      return Object.freeze(result.rows.map((row) => mapMovement(row, tenantId)));
    },

    replaceRecorderMovements: async (
      transaction: LedgerTransaction,
      register: LedgerRegisterName,
      recorder: LedgerRecorderRef,
      movements: readonly LedgerMovement[],
    ): Promise<void> => {
      const ref = requireRecorder(recorder);
      const tenantId = requireTenantId(ref.tenantId, "recorder.tenantId");
      await applyTenantScope(transaction.executor, { tenantId });
      await transaction.executor.query(
        `DELETE FROM ledger_movements
          WHERE tenant_id = $1 AND register = $2 AND recorder_kind = $3 AND recorder_id = $4`,
        [tenantId, register, ref.documentType, ref.id],
      );
      for (const movement of movements) {
        await insertMovement(transaction.executor, tenantId, movement);
      }
    },

    appendMovements: async (
      transaction: LedgerTransaction,
      _register: LedgerRegisterName,
      movements: readonly LedgerMovement[],
    ): Promise<void> => {
      if (movements.length === 0) {
        return;
      }
      const tenantId = requireTenantId(
        movements[0]?.recorder.tenantId ?? options.tenantId,
        "tenantId",
      );
      await applyTenantScope(transaction.executor, { tenantId });
      for (const movement of movements) {
        await insertMovement(transaction.executor, tenantId, movement);
      }
    },

    readAggregates: async (
      transaction: LedgerTransaction,
      register: LedgerRegisterName,
      readOptions?: LedgerAggregateReadOptions | undefined,
    ): Promise<readonly LedgerAggregate[]> => {
      const tenantId = requireTenantId(
        readOptions?.tenantId ?? options.tenantId,
        "tenantId",
      );
      await applyTenantScope(transaction.executor, { tenantId });
      const lock = readOptions?.forUpdate === true ? " FOR UPDATE" : "";
      const result = await transaction.executor.query<SqlRow>(
        `SELECT ${AGGREGATE_COLUMNS} FROM ledger_aggregates
          WHERE tenant_id = $1 AND register = $2
          ORDER BY period ASC, dimension_key ASC${lock}`,
        [tenantId, register],
      );
      return Object.freeze(result.rows.map(mapAggregate));
    },

    applyAggregateChanges: async (
      transaction: LedgerTransaction,
      register: LedgerRegisterName,
      changes: readonly LedgerAggregateChange[],
    ): Promise<void> => {
      for (const change of changes) {
        const aggregate = change.aggregate;
        if (aggregate === null) {
          const part = changeKeyParts(change.key);
          const tenantId = requireTenantId(part.tenantId, "tenantId");
          await applyTenantScope(transaction.executor, { tenantId });
          await transaction.executor.query(
            `DELETE FROM ledger_aggregates
              WHERE tenant_id = $1 AND register = $2 AND period = $3 AND dimension_key = $4`,
            [tenantId, register, part.period, part.dimensionKey],
          );
          continue;
        }
        const tenantId = requireTenantId(aggregate.tenantId, "aggregate.tenantId");
        await applyTenantScope(transaction.executor, { tenantId });
        await transaction.executor.query(
          `INSERT INTO ledger_aggregates
            (id, tenant_id, version, created_at, updated_at, register, period, dimension_key, dimensions,
             resources, net_line_count)
           VALUES (gen_random_uuid(), $1, 1, now(), now(), $2, $3, $4, $5::jsonb, $6::jsonb, $7)
           ON CONFLICT (tenant_id, register, period, dimension_key)
           DO UPDATE SET resources = EXCLUDED.resources, dimensions = EXCLUDED.dimensions,
                         net_line_count = EXCLUDED.net_line_count, version = ledger_aggregates.version + 1,
                         updated_at = now()`,
          [
            tenantId,
            register,
            aggregate.period,
            serializeDimensionKey(aggregate.dimensions),
            serializeDimensions(aggregate.dimensions),
            serializeResourceTotals(aggregate.resources),
            aggregate.netLineCount,
          ],
        );
      }
    },
  });
}

interface AggregateKeyParts {
  readonly tenantId: string;
  readonly period: string;
  readonly dimensionKey: string;
}

/** M-030 aggregate keys are "tenant|register|period|name=type:id,...". */
function changeKeyParts(key: string): AggregateKeyParts {
  const parts = key.split("|");
  const tenantId = parts[0];
  const period = parts[2];
  if (
    tenantId === undefined ||
    period === undefined ||
    parts.length < 4 ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(period)
  ) {
    financePolicyViolation(
      "aggregate.key",
      "An emptied aggregate deletion requires the canonical tenant|register|period|dimensions key.",
    );
  }
  return Object.freeze({
    tenantId,
    period,
    dimensionKey: parts.slice(3).join("|"),
  });
}

function serializeDimensionKey(dimensions: readonly LedgerDimensionValue[]): string {
  return dimensions
    .map((dimension) => `${dimension.name}=${dimension.type}:${dimension.id ?? ""}`)
    .join(",");
}
