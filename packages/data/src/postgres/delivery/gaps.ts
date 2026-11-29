// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Adapt the deferred M-026 workload-snapshot, M-027 attendance-history and M-028 leave-notification ports to PostgreSQL.
// SCOPE: Three tenant-scoped repositories over workload_snapshots, attendance_history_entries and leave_notifications.
//        Natural-key idempotency, optimistic snapshot versions, exact decimal text/bigints and marker-only logging belong here;
//        no HTTP, migrations, schema definition, delivery transport or business-data logging lives here.
// DEPENDS: M-002 PgExecutor; M-060 migration 017 tables; M-026/M-027/M-028 port interfaces.
// LINKS: docs/modules/M-075.xml; docs/verification/V-M-075.xml
// END_MODULE_CONTRACT

// START_MODULE_MAP
// PERSISTENCE_GAP_LOG_MARKERS -> fixed [PersistenceGaps][...][BLOCK_...] markers from V-M-075
// createWorkloadSnapshotRepository -> idempotent natural-key upsert plus per-employee reads of workload_snapshots
// createAttendanceHistoryRepository -> append-only attendance_history_entries read/append with duplicate-sequence protection
// createLeaveNotificationRepository -> dedupe-key idempotent leave_notifications intents with dispatch metadata defaults
// createGapRepositories -> the three ports bound to one caller transaction
// END_MODULE_MAP

// START_CHANGE_SUMMARY
// - Close the three documented M-062 persistence gaps now that migration 017 supplies the tables.
// - Workload snapshots upsert by (tenant, employee, period_start, period_end): a replay of the same version and
//   payload is an idempotent no-op, while any other version mismatch is a typed optimistic conflict.
// - Attendance history appends by (tenant, record_kind, record_id, sequence); an identical replay is a no-op and a
//   different payload for an occupied sequence is a typed policy violation (the register stays append-only).
// - Leave notifications insert by (tenant, dedupe_key): the first intent wins and a replay returns without a second row.
//   channel/state/scheduled_at/sent_at/error_code are dispatch metadata; the adapter records a pending, channel-less intent.
// - Every statement opens the RLS scope with set_config and filters tenant_id explicitly; logs stay marker-only.
// END_CHANGE_SUMMARY

import type { PgExecutor, PgRow } from "../../foundation/index";
import type {
  WorkloadSnapshot,
  WorkloadSnapshotRepository,
} from "../../../../domain/src/time-tracking/index";
import type {
  AttendanceHistoryEntry,
  AttendanceHistoryRepository,
  AttendanceHistorySnapshot,
  AttendanceRecordKind,
} from "../../../../domain/src/attendance/index";
import type {
  LeaveNotification,
  LeaveNotificationKind,
  LeaveNotificationRecipient,
  LeaveNotificationRepository,
} from "../../../../domain/src/leave/index";
import {
  ATTENDANCE_HISTORY_OPERATIONS,
  ATTENDANCE_HISTORY_RECORD_KINDS,
} from "../../schema/tables/time";
import { LEAVE_NOTIFICATION_KINDS } from "../../schema/tables/leave";
import {
  asBigIntValue,
  asDateOnly,
  asInt,
  asJson,
  asOptionalText,
  asText,
  asUtcTimestamp,
  assertTenantInScope,
  buildInsert,
  executeStatement,
  failInvalid,
  failPolicy,
  failTransaction,
  failVersionConflict,
  jsonParam,
  logMarker,
  openScope,
  queryRows,
  requireBoundedText,
  requireDateOnly,
  requireRecord,
  requireUuid,
  requireUtcTimestamp,
  requireWholeMinutes,
  resolveOptions,
  valuesOf,
  type DeliveryRepositoryOptions,
  type ResolvedDeliveryOptions,
} from "./sql";

export const PERSISTENCE_GAP_LOG_MARKERS = Object.freeze({
  upsertSnapshot: "[PersistenceGaps][WorkloadSnapshotRepository][BLOCK_UPSERT_SNAPSHOT]",
  appendAttendanceHistory: "[PersistenceGaps][AttendanceHistoryRepository][BLOCK_APPEND_HISTORY]",
  insertLeaveNotification: "[PersistenceGaps][LeaveNotificationRepository][BLOCK_INSERT_NOTIFICATION]",
});

// ---------------------------------------------------------------------------
// Shared exact-value helpers
// ---------------------------------------------------------------------------

/** Canonical plain decimal with at most five fractional digits (the workload projection scale). */
const WORKLOAD_PATTERN = /^-?(?:0|[1-9]\d*)(?:\.\d{1,5})?$/;

function requireWorkloadDecimal(value: unknown, field: string): string {
  if (typeof value !== "string" || !WORKLOAD_PATTERN.test(value)) {
    return failInvalid(field, "must be a canonical plain decimal with at most five fractional digits.");
  }
  return value;
}

function requireWholeCount(value: unknown, field: string): bigint {
  let exact: bigint;
  if (typeof value === "bigint") {
    exact = value;
  } else if (typeof value === "number" && Number.isSafeInteger(value)) {
    exact = BigInt(value);
  } else if (typeof value === "string" && /^[+-]?\d+$/.test(value.trim())) {
    exact = BigInt(value.trim());
  } else {
    return failInvalid(field, "must be a whole number.");
  }
  if (exact < 0n) {
    return failInvalid(field, "must not be negative.");
  }
  return exact;
}

function requireVersion(value: unknown, field: string): bigint {
  if (typeof value !== "bigint" || value < 1n) {
    return failInvalid(field, "must be a positive bigint version.");
  }
  return value;
}

function requireOneOf<T extends string>(
  value: unknown,
  allowed: readonly T[],
  field: string,
): T {
  if (typeof value !== "string" || !(allowed as readonly string[]).includes(value)) {
    return failInvalid(field, "must be one of the declared canonical values.");
  }
  return value as T;
}

// ---------------------------------------------------------------------------
// Workload snapshots (M-026)
// ---------------------------------------------------------------------------

export const WORKLOAD_SNAPSHOT_COLUMNS = Object.freeze([
  "id", "tenant_id", "version", "created_at", "updated_at",
  "employee_id", "period_start", "period_end", "workload", "weighted_units",
  "planned_minutes", "fact_minutes", "closed_task_count", "calculated_at",
] as const);

/** Natural-key upsert: only the immediately preceding version may update the committed row. */
export const UPSERT_WORKLOAD_SNAPSHOT_SQL = `INSERT INTO workload_snapshots (${WORKLOAD_SNAPSHOT_COLUMNS.join(", ")})
VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
ON CONFLICT (tenant_id, employee_id, period_start, period_end) DO UPDATE SET
  workload = EXCLUDED.workload,
  weighted_units = EXCLUDED.weighted_units,
  planned_minutes = EXCLUDED.planned_minutes,
  fact_minutes = EXCLUDED.fact_minutes,
  closed_task_count = EXCLUDED.closed_task_count,
  calculated_at = EXCLUDED.calculated_at,
  version = EXCLUDED.version,
  updated_at = EXCLUDED.updated_at
WHERE workload_snapshots.version = EXCLUDED.version - 1`;

const FIND_WORKLOAD_SNAPSHOT_SQL = `SELECT ${WORKLOAD_SNAPSHOT_COLUMNS.join(", ")}
FROM workload_snapshots
WHERE tenant_id = $1 AND employee_id = $2 AND period_start = $3 AND period_end = $4`;

const LIST_WORKLOAD_SNAPSHOTS_SQL = `SELECT ${WORKLOAD_SNAPSHOT_COLUMNS.join(", ")}
FROM workload_snapshots
WHERE tenant_id = $1 AND employee_id = $2
ORDER BY period_start ASC, id ASC`;

function snapshotValues(record: WorkloadSnapshot): Readonly<Record<string, unknown>> {
  const calculatedAt = requireUtcTimestamp(record.calculatedAt, "workloadSnapshot.calculatedAt");
  const periodStart = requireUtcTimestamp(record.periodStart, "workloadSnapshot.periodStart");
  const periodEnd = requireUtcTimestamp(record.periodEnd, "workloadSnapshot.periodEnd");
  if (new Date(periodEnd).getTime() < new Date(periodStart).getTime()) {
    failInvalid("workloadSnapshot.periodEnd", "must not precede the period start.");
  }
  return {
    id: requireUuid(record.id, "workloadSnapshot.id"),
    tenant_id: requireUuid(record.tenantId, "workloadSnapshot.tenantId"),
    version: requireVersion(record.version, "workloadSnapshot.version"),
    created_at: calculatedAt,
    updated_at: calculatedAt,
    employee_id: requireUuid(record.employeeId, "workloadSnapshot.employeeId"),
    period_start: periodStart,
    period_end: periodEnd,
    workload: requireWorkloadDecimal(record.workload, "workloadSnapshot.workload"),
    weighted_units: requireWholeCount(record.weightedUnits, "workloadSnapshot.weightedUnits"),
    planned_minutes: requireWholeMinutes(record.plannedMinutes, "workloadSnapshot.plannedMinutes"),
    fact_minutes: null,
    closed_task_count: requireWholeCount(record.taskCount, "workloadSnapshot.taskCount"),
    calculated_at: calculatedAt,
  };
}

function mapSnapshot(row: PgRow): WorkloadSnapshot {
  return Object.freeze({
    id: requireUuid(row["id"], "workloadSnapshot.id"),
    tenantId: requireUuid(row["tenant_id"], "workloadSnapshot.tenant_id"),
    employeeId: requireUuid(row["employee_id"], "workloadSnapshot.employee_id"),
    periodStart: asUtcTimestamp(row["period_start"], "period_start"),
    periodEnd: asUtcTimestamp(row["period_end"], "period_end"),
    workload: asText(row["workload"], "workload"),
    weightedUnits: asBigIntValue(row["weighted_units"], "weighted_units"),
    plannedMinutes: asBigIntValue(row["planned_minutes"], "planned_minutes"),
    taskCount: asInt(row["closed_task_count"], "closed_task_count"),
    calculatedAt: asUtcTimestamp(row["calculated_at"], "calculated_at"),
    version: asBigIntValue(row["version"], "version"),
  });
}

/**
 * Idempotency compares the committed row with the normalized statement values.
 * `calculated_at` is excluded on purpose: a retried command recomputes the clock but keeps its version.
 */
function matchesSnapshotValues(
  committed: WorkloadSnapshot,
  values: Readonly<Record<string, unknown>>,
): boolean {
  return (
    committed.employeeId === values["employee_id"] &&
    committed.periodStart === values["period_start"] &&
    committed.periodEnd === values["period_end"] &&
    committed.workload === values["workload"] &&
    committed.weightedUnits === values["weighted_units"] &&
    committed.plannedMinutes === values["planned_minutes"] &&
    committed.taskCount === Number(values["closed_task_count"]) &&
    committed.version === values["version"]
  );
}

// START_CONTRACT: createWorkloadSnapshotRepository
// INPUTS: Transaction-bound executor and the resolved tenant/client/clock/id/logger scope.
// OUTPUTS: WorkloadSnapshotRepository whose upsert is idempotent by (tenant, employee, period_start, period_end).
// ERRORS: POSTGRESDELIVERY_VERSION_CONFLICT for a stale or skipped version; POSTGRESDELIVERY_INVALID_INPUT otherwise.
// END_CONTRACT: createWorkloadSnapshotRepository
export function createWorkloadSnapshotRepository(
  executor: PgExecutor,
  options: ResolvedDeliveryOptions,
): WorkloadSnapshotRepository {
  const find = async (
    tenantId: string,
    employeeId: string,
    periodStart: string,
    periodEnd: string,
  ): Promise<WorkloadSnapshot | null> => {
    const tenant = assertTenantInScope(tenantId, options, "tenantId");
    await openScope(executor, options);
    const rows = await queryRows<PgRow>(executor, FIND_WORKLOAD_SNAPSHOT_SQL, [
      tenant,
      requireUuid(employeeId, "employeeId"),
      requireUtcTimestamp(periodStart, "periodStart"),
      requireUtcTimestamp(periodEnd, "periodEnd"),
    ]);
    const row = rows[0];
    return row === undefined ? null : mapSnapshot(row);
  };

  const listByEmployee = async (
    tenantId: string,
    employeeId: string,
  ): Promise<readonly WorkloadSnapshot[]> => {
    const tenant = assertTenantInScope(tenantId, options, "tenantId");
    await openScope(executor, options);
    const rows = await queryRows<PgRow>(executor, LIST_WORKLOAD_SNAPSHOTS_SQL, [
      tenant,
      requireUuid(employeeId, "employeeId"),
    ]);
    return Object.freeze(rows.map((row) => mapSnapshot(row)));
  };

  const upsert = async (record: WorkloadSnapshot): Promise<void> => {
    const tenant = assertTenantInScope(record.tenantId, options, "workloadSnapshot.tenantId");
    // Validation precedes the scope statement so malformed input never reaches SQL.
    const values = snapshotValues(record);
    await openScope(executor, options);
    const affected = await executeStatement(
      executor,
      UPSERT_WORKLOAD_SNAPSHOT_SQL,
      valuesOf(WORKLOAD_SNAPSHOT_COLUMNS, values),
    );
    if (affected > 0) {
      logMarker(options.logger, PERSISTENCE_GAP_LOG_MARKERS.upsertSnapshot, "persisted one workload snapshot");
      return;
    }
    // Zero rows means either an idempotent replay or a stale/skipped version; the committed row decides.
    const existing = await queryRows<PgRow>(executor, FIND_WORKLOAD_SNAPSHOT_SQL, [
      tenant,
      values["employee_id"] as string,
      values["period_start"] as string,
      values["period_end"] as string,
    ]);
    const row = existing[0];
    if (row === undefined) {
      return failTransaction("workload snapshot upsert matched no committed row");
    }
    const committed = mapSnapshot(row);
    if (!matchesSnapshotValues(committed, values)) {
      return failVersionConflict("workloadSnapshot.version");
    }
    logMarker(
      options.logger,
      PERSISTENCE_GAP_LOG_MARKERS.upsertSnapshot,
      "workload snapshot replay was already committed",
    );
  };

  return Object.freeze({ find, listByEmployee, upsert });
}

// ---------------------------------------------------------------------------
// Attendance history (M-027)
// ---------------------------------------------------------------------------

export const ATTENDANCE_HISTORY_COLUMNS = Object.freeze([
  "id", "tenant_id", "version", "created_at", "updated_at",
  "employee_id", "record_kind", "record_id", "business_date", "sequence",
  "operation", "payload", "recorder_id", "occurred_at",
] as const);

const INSERT_ATTENDANCE_HISTORY_SQL = buildInsert(
  "attendance_history_entries",
  ATTENDANCE_HISTORY_COLUMNS,
);
const APPEND_ATTENDANCE_HISTORY_SQL = `${INSERT_ATTENDANCE_HISTORY_SQL} ON CONFLICT DO NOTHING`;

const MATCH_ATTENDANCE_HISTORY_SQL = `SELECT id, payload
FROM attendance_history_entries
WHERE tenant_id = $1 AND record_kind = $2 AND record_id = $3 AND sequence = $4
  AND operation = $5 AND version = $6 AND payload = $7::jsonb`;

const STORED_ATTENDANCE_HISTORY_SQL = `SELECT id
FROM attendance_history_entries
WHERE tenant_id = $1 AND record_kind = $2 AND record_id = $3 AND sequence = $4`;

const STORED_ATTENDANCE_HISTORY_ID_SQL = `SELECT id
FROM attendance_history_entries
WHERE tenant_id = $1 AND id = $2`;

const LIST_ATTENDANCE_HISTORY_SQL = `SELECT id, tenant_id, version, record_kind, record_id, sequence,
  operation, payload, recorder_id, occurred_at
FROM attendance_history_entries
WHERE tenant_id = $1 AND record_kind = $2 AND record_id = $3
ORDER BY sequence ASC, id ASC`;

/** The employee and business day are derived from the post-write snapshot, never invented. */
function attendanceSnapshotFacts(
  after: AttendanceHistorySnapshot,
  field: string,
): { readonly employeeId: string; readonly businessDate: string | null } {
  const snapshot = requireRecord(after, field);
  const kind = requireOneOf(snapshot["kind"], ATTENDANCE_HISTORY_RECORD_KINDS, `${field}.kind`);
  const content = requireRecord(snapshot["content"], `${field}.content`);
  const employeeId = requireUuid(content["employeeId"], `${field}.content.employeeId`);
  if (kind === "work-schedule") {
    // A schedule snapshot covers a whole month, so it has no single business date.
    requireBoundedText(content["periodMonth"], `${field}.content.periodMonth`, 32);
    return { employeeId, businessDate: null };
  }
  return {
    employeeId,
    businessDate: requireDateOnly(content["workDate"], `${field}.content.workDate`),
  };
}

function attendancePayload(entry: AttendanceHistoryEntry): string {
  return jsonParam({
    recordKind: entry.recordKind,
    before: entry.before,
    after: entry.after,
  });
}

// START_CONTRACT: createAttendanceHistoryRepository
// INPUTS: Transaction-bound executor and the resolved repository scope.
// OUTPUTS: AttendanceHistoryRepository reading by record and appending uniquely-sequenced rows.
// ERRORS: POSTGRESDELIVERY_POLICY_VIOLATION for an occupied sequence with different content; INVALID_INPUT otherwise.
// END_CONTRACT: createAttendanceHistoryRepository
export function createAttendanceHistoryRepository(
  executor: PgExecutor,
  options: ResolvedDeliveryOptions,
): AttendanceHistoryRepository {
  const listByRecord = async (
    tenantId: string,
    recordKind: AttendanceRecordKind,
    recordId: string,
  ): Promise<readonly AttendanceHistoryEntry[]> => {
    const tenant = assertTenantInScope(tenantId, options, "tenantId");
    const kind = requireOneOf(recordKind, ATTENDANCE_HISTORY_RECORD_KINDS, "recordKind");
    await openScope(executor, options);
    const rows = await queryRows<PgRow>(executor, LIST_ATTENDANCE_HISTORY_SQL, [
      tenant,
      kind,
      requireUuid(recordId, "recordId"),
    ]);
    return Object.freeze(
      rows.map((row) => {
        const envelope = requireRecord(asJson(row["payload"], "payload"), "attendanceHistory.payload");
        const before = envelope["before"];
        return Object.freeze({
          id: requireUuid(row["id"], "attendanceHistory.id"),
          tenantId: requireUuid(row["tenant_id"], "attendanceHistory.tenant_id"),
          recordKind: requireOneOf(
            asText(row["record_kind"], "record_kind"),
            ATTENDANCE_HISTORY_RECORD_KINDS,
            "attendanceHistory.record_kind",
          ),
          recordId: requireUuid(row["record_id"], "record_id"),
          sequence: Number(asBigIntValue(row["sequence"], "sequence")),
          operation: requireOneOf(
            asText(row["operation"], "operation"),
            ATTENDANCE_HISTORY_OPERATIONS,
            "attendanceHistory.operation",
          ),
          actorId: requireUuid(row["recorder_id"], "recorder_id"),
          occurredAt: asUtcTimestamp(row["occurred_at"], "occurred_at"),
          version: asBigIntValue(row["version"], "version"),
          before:
            before === null || before === undefined
              ? null
              : (requireRecord(before, "attendanceHistory.payload.before") as unknown as AttendanceHistorySnapshot),
          after: requireRecord(
            envelope["after"],
            "attendanceHistory.payload.after",
          ) as unknown as AttendanceHistorySnapshot,
        });
      }),
    );
  };

  const append = async (entry: AttendanceHistoryEntry): Promise<void> => {
    const tenant = assertTenantInScope(entry.tenantId, options, "attendanceHistory.tenantId");
    const id = requireUuid(entry.id, "attendanceHistory.id");
    const recordKind = requireOneOf(
      entry.recordKind,
      ATTENDANCE_HISTORY_RECORD_KINDS,
      "attendanceHistory.recordKind",
    );
    const recordId = requireUuid(entry.recordId, "attendanceHistory.recordId");
    const operation = requireOneOf(
      entry.operation,
      ATTENDANCE_HISTORY_OPERATIONS,
      "attendanceHistory.operation",
    );
    const recorderId = requireUuid(entry.actorId, "attendanceHistory.actorId");
    if (!Number.isSafeInteger(entry.sequence) || entry.sequence < 1) {
      failInvalid("attendanceHistory.sequence", "must be a positive whole number.");
    }
    const version = requireVersion(entry.version, "attendanceHistory.version");
    const occurredAt = requireUtcTimestamp(entry.occurredAt, "attendanceHistory.occurredAt");
    const facts = attendanceSnapshotFacts(entry.after, "attendanceHistory.after");
    const after = requireRecord(entry.after, "attendanceHistory.after");
    if (requireOneOf(after["kind"], ATTENDANCE_HISTORY_RECORD_KINDS, "attendanceHistory.after.kind") !== recordKind) {
      failInvalid("attendanceHistory.after.kind", "must match the record kind being appended.");
    }
    if (entry.before !== null) {
      const before = requireRecord(entry.before, "attendanceHistory.before");
      if (
        requireOneOf(before["kind"], ATTENDANCE_HISTORY_RECORD_KINDS, "attendanceHistory.before.kind") !==
        recordKind
      ) {
        failInvalid("attendanceHistory.before.kind", "must match the record kind being appended.");
      }
    }
    const payload = attendancePayload(entry);
    await openScope(executor, options);
    const affected = await executeStatement(executor, APPEND_ATTENDANCE_HISTORY_SQL, [
      id,
      tenant,
      version,
      occurredAt,
      occurredAt,
      facts.employeeId,
      recordKind,
      recordId,
      facts.businessDate,
      BigInt(entry.sequence),
      operation,
      payload,
      recorderId,
      occurredAt,
    ]);
    if (affected > 0) {
      logMarker(
        options.logger,
        PERSISTENCE_GAP_LOG_MARKERS.appendAttendanceHistory,
        "appended one attendance history row",
      );
      return;
    }
    const replay = await queryRows<PgRow>(executor, MATCH_ATTENDANCE_HISTORY_SQL, [
      tenant,
      recordKind,
      recordId,
      BigInt(entry.sequence),
      operation,
      version,
      payload,
    ]);
    if (replay.length > 0) {
      logMarker(
        options.logger,
        PERSISTENCE_GAP_LOG_MARKERS.appendAttendanceHistory,
        "attendance history replay was already committed",
      );
      return;
    }
    const occupied = await queryRows<PgRow>(executor, STORED_ATTENDANCE_HISTORY_SQL, [
      tenant,
      recordKind,
      recordId,
      BigInt(entry.sequence),
    ]);
    if (occupied.length > 0) {
      failPolicy(
        "attendanceHistory.sequence",
        "is already occupied by a different history row; the register is append-only.",
      );
    }
    const duplicateId = await queryRows<PgRow>(executor, STORED_ATTENDANCE_HISTORY_ID_SQL, [
      tenant,
      id,
    ]);
    if (duplicateId.length > 0) {
      failPolicy("attendanceHistory.id", "is already used by another history row.");
    }
    failTransaction("attendance history insert matched no row and recorded no error");
  };

  return Object.freeze({ listByRecord, append });
}

// ---------------------------------------------------------------------------
// Leave notifications (M-028)
// ---------------------------------------------------------------------------

export const LEAVE_NOTIFICATION_COLUMNS = Object.freeze([
  "id", "tenant_id", "version", "created_at", "updated_at",
  "request_id", "request_number", "employee_id", "kind", "channel", "state",
  "recipients", "start_date", "end_date", "dedupe_key", "scheduled_at", "sent_at",
  "error_code", "occurred_at",
] as const);

const INSERT_LEAVE_NOTIFICATION_SQL = `${buildInsert(
  "leave_notifications",
  LEAVE_NOTIFICATION_COLUMNS,
)} ON CONFLICT (tenant_id, dedupe_key) DO NOTHING`;

const FIND_LEAVE_NOTIFICATION_SQL = `SELECT ${LEAVE_NOTIFICATION_COLUMNS.join(", ")}
FROM leave_notifications
WHERE tenant_id = $1 AND dedupe_key = $2`;

const LIST_LEAVE_NOTIFICATIONS_SQL = `SELECT ${LEAVE_NOTIFICATION_COLUMNS.join(", ")}
FROM leave_notifications
WHERE tenant_id = $1
ORDER BY occurred_at ASC, id ASC`;

const RECIPIENT_KINDS = Object.freeze(["employee", "user", "configured"] as const);

function readRecipients(value: unknown, field: string): readonly LeaveNotificationRecipient[] {
  if (!Array.isArray(value)) {
    return failInvalid(field, "must be an array of recipients.");
  }
  return Object.freeze(
    value.map((entry, index) => {
      const record = requireRecord(entry, `${field}[${String(index)}]`);
      return Object.freeze({
        kind: requireOneOf(record["kind"], RECIPIENT_KINDS, `${field}[${String(index)}].kind`),
        ref: requireBoundedText(record["ref"], `${field}[${String(index)}].ref`, 256),
      });
    }),
  );
}

function notificationValues(record: LeaveNotification): Readonly<Record<string, unknown>> {
  const occurredAt = requireUtcTimestamp(record.occurredAt, "leaveNotification.occurredAt");
  const createdAt = requireUtcTimestamp(record.createdAt, "leaveNotification.createdAt");
  return {
    id: requireUuid(record.id, "leaveNotification.id"),
    tenant_id: requireUuid(record.tenantId, "leaveNotification.tenantId"),
    version: 1n,
    created_at: createdAt,
    updated_at: createdAt,
    request_id: requireUuid(record.requestId, "leaveNotification.requestId"),
    request_number: record.requestNumber === null
      ? null
      : requireBoundedText(record.requestNumber, "leaveNotification.requestNumber", 64),
    employee_id: requireUuid(record.employeeId, "leaveNotification.employeeId"),
    kind: requireOneOf(record.kind, LEAVE_NOTIFICATION_KINDS, "leaveNotification.kind"),
    // Dispatch metadata is owned by M-040/M-042: the repository stores an unsent, channel-less intent.
    channel: null,
    state: "pending",
    recipients: jsonParam(readRecipients(record.recipients, "leaveNotification.recipients")),
    start_date: requireDateOnly(record.startDate, "leaveNotification.startDate"),
    end_date: requireDateOnly(record.endDate, "leaveNotification.endDate"),
    dedupe_key: requireBoundedText(record.dedupeKey, "leaveNotification.dedupeKey", 256),
    scheduled_at: occurredAt,
    sent_at: null,
    error_code: null,
    occurred_at: occurredAt,
  };
}

function mapNotification(row: PgRow): LeaveNotification {
  return Object.freeze({
    id: requireUuid(row["id"], "leaveNotification.id"),
    tenantId: requireUuid(row["tenant_id"], "leaveNotification.tenant_id"),
    requestId: requireUuid(row["request_id"], "request_id"),
    requestNumber: asOptionalText(row["request_number"]),
    employeeId: requireUuid(row["employee_id"], "employee_id"),
    kind: asText(row["kind"], "kind") as LeaveNotificationKind,
    recipients: readRecipients(asJson(row["recipients"], "recipients"), "leaveNotification.recipients"),
    startDate: asDateOnly(row["start_date"], "start_date"),
    endDate: asDateOnly(row["end_date"], "end_date"),
    dedupeKey: asText(row["dedupe_key"], "dedupe_key"),
    occurredAt: asUtcTimestamp(row["occurred_at"], "occurred_at"),
    createdAt: asUtcTimestamp(row["created_at"], "created_at"),
  });
}

// START_CONTRACT: createLeaveNotificationRepository
// INPUTS: Transaction-bound executor and the resolved repository scope.
// OUTPUTS: LeaveNotificationRepository with dedupe-key lookup, tenant listing and idempotent insert.
// ERRORS: POSTGRESDELIVERY_INVALID_INPUT for malformed payloads; TRANSACTION_FAILED only for impossible states.
// END_CONTRACT: createLeaveNotificationRepository
export function createLeaveNotificationRepository(
  executor: PgExecutor,
  options: ResolvedDeliveryOptions,
): LeaveNotificationRepository {
  const findByDedupeKey = async (
    tenantId: string,
    dedupeKey: string,
  ): Promise<LeaveNotification | null> => {
    const tenant = assertTenantInScope(tenantId, options, "tenantId");
    await openScope(executor, options);
    const rows = await queryRows<PgRow>(executor, FIND_LEAVE_NOTIFICATION_SQL, [
      tenant,
      requireBoundedText(dedupeKey, "dedupeKey", 256),
    ]);
    const row = rows[0];
    return row === undefined ? null : mapNotification(row);
  };

  const listByTenant = async (tenantId: string): Promise<readonly LeaveNotification[]> => {
    const tenant = assertTenantInScope(tenantId, options, "tenantId");
    await openScope(executor, options);
    const rows = await queryRows<PgRow>(executor, LIST_LEAVE_NOTIFICATIONS_SQL, [tenant]);
    return Object.freeze(rows.map((row) => mapNotification(row)));
  };

  const insert = async (record: LeaveNotification): Promise<void> => {
    const tenant = assertTenantInScope(record.tenantId, options, "leaveNotification.tenantId");
    // Validation precedes the scope statement so malformed input never reaches SQL.
    const values = notificationValues(record);
    await openScope(executor, options);
    const affected = await executeStatement(
      executor,
      INSERT_LEAVE_NOTIFICATION_SQL,
      valuesOf(LEAVE_NOTIFICATION_COLUMNS, values),
    );
    if (affected > 0) {
      logMarker(
        options.logger,
        PERSISTENCE_GAP_LOG_MARKERS.insertLeaveNotification,
        "inserted one leave notification intent",
      );
      return;
    }
    // The dedupe key already exists: first intent wins and the replay is a no-op.
    const existing = await queryRows<PgRow>(executor, FIND_LEAVE_NOTIFICATION_SQL, [
      tenant,
      values["dedupe_key"] as string,
    ]);
    if (existing.length === 0) {
      failTransaction("leave notification insert matched no row and recorded no error");
    }
    logMarker(
      options.logger,
      PERSISTENCE_GAP_LOG_MARKERS.insertLeaveNotification,
      "leave notification dedupe key was already committed",
    );
  };

  return Object.freeze({ findByDedupeKey, listByTenant, insert });
}

// ---------------------------------------------------------------------------
// Aggregate factory
// ---------------------------------------------------------------------------

export interface GapRepositories {
  readonly workloadSnapshots: WorkloadSnapshotRepository;
  readonly attendanceHistory: AttendanceHistoryRepository;
  readonly leaveNotifications: LeaveNotificationRepository;
}

// START_CONTRACT: createGapRepositories
// INPUTS: Transaction-bound executor and the public DeliveryRepositoryOptions (tenant/client/clock/ids/logger).
// OUTPUTS: The three previously deferred ports bound to the same caller transaction.
// ERRORS: POSTGRESDELIVERY_* typed errors from the individual repositories; malformed options fail before SQL.
// END_CONTRACT: createGapRepositories
export function createGapRepositories(
  executor: PgExecutor,
  options: DeliveryRepositoryOptions,
): GapRepositories {
  const resolved = resolveOptions(options);
  return Object.freeze({
    workloadSnapshots: createWorkloadSnapshotRepository(executor, resolved),
    attendanceHistory: createAttendanceHistoryRepository(executor, resolved),
    leaveNotifications: createLeaveNotificationRepository(executor, resolved),
  });
}
