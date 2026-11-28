// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Append and read immutable aggregate revision snapshots in platform.history_entries for the M-062 adapters.
// SCOPE: One append-only history row per committed write, ordered by revision; no aggregate logic lives here.
// DEPENDS: M-060 history_entries table; M-002 PgExecutor.
// LINKS: docs/modules/M-062.xml; docs/verification/V-M-062.xml
// END_MODULE_CONTRACT

import type { PgExecutor, PgRow, UtcTimestamp } from "../../foundation/index";
import {
  asBigIntValue,
  asJson,
  asOptionalText,
  asUtcTimestamp,
  executeStatement,
  failPolicy,
  jsonParam,
  queryRows,
  requireBoundedText,
  requireUuid,
} from "./sql";

/** Canonical entity kinds accepted by the history_entries enum check. */
export type HistoryEntityKind =
  | "project"
  | "rfc"
  | "task"
  | "problem"
  | "problemLink"
  | "release"
  | "releaseAssignment"
  | "workEntry"
  | "timesheet"
  | "payslip"
  | "leaveRequest";

export interface HistoryWrite {
  readonly id: string;
  readonly tenantId: string;
  readonly entityKind: HistoryEntityKind;
  readonly entityId: string;
  readonly revision: bigint;
  readonly version: bigint;
  /** Aggregate operation stored in change_reason; null only for derived link history. */
  readonly operation: string | null;
  /** Actor id; project/RFC/task/... history always carries one. */
  readonly actorId: string | null;
  readonly occurredAt: UtcTimestamp;
  readonly snapshot: unknown;
}

export interface HistoryRow {
  readonly id: string;
  readonly revision: bigint;
  readonly version: bigint;
  readonly operation: string | null;
  readonly actorId: string | null;
  readonly occurredAt: UtcTimestamp;
  readonly snapshot: unknown;
}

const APPEND_HISTORY_SQL = `INSERT INTO history_entries (
  id, tenant_id, entity_kind, entity_id, revision, snapshot,
  changed_by, changed_at, change_reason, version, created_at, updated_at
) VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9, $10, $8, $8)
ON CONFLICT (tenant_id, entity_kind, entity_id, revision) DO NOTHING`;

// START_CONTRACT: appendHistoryRow
// INPUTS: A resolved tenant, canonical entity kind/id, explicit revision, aggregate version and JSON snapshot.
// OUTPUTS: One immutable history row committed inside the caller transaction.
// ERRORS: POSTGRESDELIVERY_INVALID_INPUT for malformed ids/values; POSTGRESDELIVERY_POLICY_VIOLATION for a duplicate revision.
// END_CONTRACT: appendHistoryRow
export async function appendHistoryRow(
  executor: PgExecutor,
  write: HistoryWrite,
): Promise<void> {
  const id = requireUuid(write.id, "history.id");
  const tenantId = requireUuid(write.tenantId, "history.tenantId");
  const entityId = requireUuid(write.entityId, "history.entityId");
  const actorId =
    write.actorId === null ? null : requireUuid(write.actorId, "history.actorId");
  const affected = await executeStatement(executor, APPEND_HISTORY_SQL, [
    id,
    tenantId,
    write.entityKind,
    entityId,
    write.revision,
    jsonParam(write.snapshot),
    actorId,
    write.occurredAt,
    write.operation === null ? null : requireBoundedText(write.operation, "history.operation", 64),
    write.version,
  ]);
  if (affected === 0) {
    failPolicy("history.revision", "must be unique per tenant, entity kind and entity id.");
  }
}

const READ_HISTORY_SQL = `SELECT id, revision, snapshot, changed_by, changed_at, change_reason, version
FROM history_entries
WHERE tenant_id = $1 AND entity_kind = $2 AND entity_id = $3
ORDER BY revision ASC`;

const READ_HISTORY_FILTERED_SQL = `SELECT id, revision, snapshot, changed_by, changed_at, change_reason, version
FROM history_entries
WHERE tenant_id = $1 AND entity_kind = $2 AND entity_id = $3 AND snapshot->>$4 = $5
ORDER BY revision ASC`;

// START_CONTRACT: readHistoryRows
// INPUTS: Tenant, canonical entity kind/id and an optional snapshot discriminator (for basis-kind history).
// OUTPUTS: Rows ordered by ascending revision with the stored snapshot envelope.
// ERRORS: POSTGRESDELIVERY_INVALID_INPUT for malformed identifiers.
// END_CONTRACT: readHistoryRows
export async function readHistoryRows(
  executor: PgExecutor,
  tenantId: string,
  entityKind: HistoryEntityKind,
  entityId: string,
  snapshotFilter?: { readonly path: string; readonly value: string },
): Promise<readonly HistoryRow[]> {
  const params: unknown[] = [
    requireUuid(tenantId, "history.tenantId"),
    entityKind,
    requireUuid(entityId, "history.entityId"),
  ];
  let sql = READ_HISTORY_SQL;
  if (snapshotFilter !== undefined) {
    params.push(requireBoundedText(snapshotFilter.path, "history.filter.path", 64));
    params.push(snapshotFilter.value);
    sql = READ_HISTORY_FILTERED_SQL;
  }
  const rows = await queryRows<PgRow>(executor, sql, params);
  return Object.freeze(rows.map((row) => mapHistoryRow(row)));
}

function mapHistoryRow(row: PgRow): HistoryRow {
  return Object.freeze({
    id: requireUuid(row["id"], "history.id"),
    revision: asBigIntValue(row["revision"], "revision"),
    version: asBigIntValue(row["version"], "version"),
    operation: asOptionalText(row["change_reason"]),
    actorId:
      row["changed_by"] === null || row["changed_by"] === undefined
        ? null
        : requireUuid(row["changed_by"], "history.changed_by"),
    occurredAt: asUtcTimestamp(row["changed_at"], "changed_at"),
    snapshot: asJson(row["snapshot"], "snapshot"),
  });
}
