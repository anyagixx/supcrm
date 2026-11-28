// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Adapt M-028 leave requests, append-only signed movements and leave history to PostgreSQL.
// SCOPE: Request, movement and history repositories; balances stay derived by M-028.
// DEPENDS: M-002 PgExecutor; M-060 leave_requests/leave_movements/history_entries; M-028 ports.
// LINKS: docs/modules/M-028.xml; docs/modules/M-062.xml; docs/verification/V-M-062.xml
// END_MODULE_CONTRACT

import type { PgExecutor, PgRow } from "../../foundation/index";
import type {
  LeaveHistoryEntry,
  LeaveHistoryRepository,
  LeaveMovement,
  LeaveMovementRepository,
  LeaveRequest,
  LeaveRequestRepository,
  LeaveRequestSnapshot,
  LeaveWriteOperation,
} from "../../../../domain/src/leave/index";
import { appendHistoryRow, readHistoryRows } from "./history";
import {
  asBigIntValue,
  asBoolean,
  asDateOnly,
  asDecimal,
  asOptionalText,
  asOptionalUtcTimestamp,
  asText,
  asUtcTimestamp,
  assertTenantInScope,
  buildInsert,
  buildVersionedUpdate,
  executeStatement,
  executeVersioned,
  failInvalid,
  openScope,
  queryRows,
  requireBoundedText,
  requireDateOnly,
  requireOptionalUuid,
  requireRecord,
  requireUuid,
  valuesOf,
  type ResolvedDeliveryOptions,
} from "./sql";

/** Day quantities are whole integers in the dump but stored as numeric(7,2). */
export function dayQuantityText(value: unknown, field: string): string {
  if (typeof value !== "number" || !Number.isSafeInteger(value)) {
    return failInvalid(field, "must be a whole number of days.");
  }
  return `${value}.00`;
}

export function readDayQuantity(value: unknown, field: string): number {
  const decimal = asDecimal(value, field);
  const divisor = 10n ** BigInt(decimal.scale);
  if (decimal.coefficient % divisor !== 0n) {
    return failInvalid(`row.${field}`, "must be a whole day quantity.");
  }
  return Number(decimal.coefficient / divisor);
}

// ---------------------------------------------------------------------------
// Leave requests
// ---------------------------------------------------------------------------

export const LEAVE_REQUEST_COLUMNS = Object.freeze([
  "id", "tenant_id", "version", "created_at", "updated_at",
  "source_uuid", "source_ref", "human_number", "is_deleted", "deleted_at", "deleted_by",
  "employee_id", "author_id", "approver_id", "leave_kind", "start_date", "end_date",
  "days", "status", "reason", "organization_ref", "accepted_days", "source_key",
] as const);

const LEAVE_REQUEST_UPDATE_COLUMNS = Object.freeze(
  LEAVE_REQUEST_COLUMNS.filter((column) => column !== "id" && column !== "tenant_id" && column !== "created_at"),
);

export const INSERT_LEAVE_REQUEST_SQL = buildInsert("leave_requests", LEAVE_REQUEST_COLUMNS);
export const UPDATE_LEAVE_REQUEST_SQL = buildVersionedUpdate("leave_requests", LEAVE_REQUEST_UPDATE_COLUMNS);

function requestValues(record: LeaveRequest): Readonly<Record<string, unknown>> {
  return {
    id: requireUuid(record.id, "leaveRequest.id"),
    tenant_id: requireUuid(record.tenantId, "leaveRequest.tenantId"),
    version: record.version,
    created_at: record.createdAt,
    updated_at: record.updatedAt,
    source_uuid: requireOptionalUuid(record.sourceUuid, "leaveRequest.sourceUuid"),
    source_ref: null,
    human_number: record.sourceNumber,
    is_deleted: record.isDeleted,
    deleted_at: record.deletedAt,
    deleted_by: requireOptionalUuid(record.deletedBy, "leaveRequest.deletedBy"),
    employee_id: requireUuid(record.employeeId, "leaveRequest.employeeId"),
    author_id: requireUuid(record.authorId, "leaveRequest.authorId"),
    approver_id: requireUuid(record.approverId, "leaveRequest.approverId"),
    leave_kind: requireBoundedText(record.leaveKind, "leaveRequest.leaveKind", 64),
    start_date: requireDateOnly(record.startDate, "leaveRequest.startDate"),
    end_date: requireDateOnly(record.endDate, "leaveRequest.endDate"),
    days: dayQuantityText(record.dayCount, "leaveRequest.dayCount"),
    status: requireBoundedText(record.status, "leaveRequest.status", 64),
    reason: record.reason,
    organization_ref: record.organizationRef,
    accepted_days: dayQuantityText(record.acceptedDays, "leaveRequest.acceptedDays"),
    source_key: record.sourceKey,
  };
}

function mapRequest(row: PgRow): LeaveRequest {
  return Object.freeze({
    id: requireUuid(row["id"], "leaveRequest.id"),
    tenantId: requireUuid(row["tenant_id"], "leaveRequest.tenant_id"),
    employeeId: requireUuid(row["employee_id"], "employee_id"),
    authorId: requireUuid(row["author_id"], "author_id"),
    approverId: requireUuid(row["approver_id"], "approver_id"),
    leaveKind: asText(row["leave_kind"], "leave_kind") as LeaveRequest["leaveKind"],
    startDate: asDateOnly(row["start_date"], "start_date"),
    endDate: asDateOnly(row["end_date"], "end_date"),
    dayCount: readDayQuantity(row["days"], "days"),
    status: asText(row["status"], "status") as LeaveRequest["status"],
    reason: asOptionalText(row["reason"]),
    organizationRef: asOptionalText(row["organization_ref"]),
    acceptedDays: readDayQuantity(row["accepted_days"], "accepted_days"),
    sourceNumber: asOptionalText(row["human_number"]),
    sourceUuid: asOptionalText(row["source_uuid"]),
    sourceKey: asOptionalText(row["source_key"]),
    isDeleted: asBoolean(row["is_deleted"], "is_deleted"),
    deletedAt: asOptionalUtcTimestamp(row["deleted_at"], "deleted_at"),
    deletedBy: asOptionalText(row["deleted_by"]),
    version: asBigIntValue(row["version"], "version"),
    createdAt: asUtcTimestamp(row["created_at"], "created_at"),
    updatedAt: asUtcTimestamp(row["updated_at"], "updated_at"),
  });
}

// START_CONTRACT: createLeaveRequestRepository
// INPUTS: Transaction-bound executor and repository scope.
// OUTPUTS: LeaveRequestRepository with source-key idempotency and optimistic versions.
// ERRORS: POSTGRESDELIVERY_* typed errors; zero versioned rows raise a version conflict.
// END_CONTRACT: createLeaveRequestRepository
export function createLeaveRequestRepository(
  executor: PgExecutor,
  options: ResolvedDeliveryOptions,
): LeaveRequestRepository {
  const findById = async (id: string): Promise<LeaveRequest | null> => {
    await openScope(executor, options);
    const rows = await queryRows<PgRow>(
      executor,
      `SELECT ${LEAVE_REQUEST_COLUMNS.join(", ")} FROM leave_requests WHERE tenant_id = $1 AND id = $2 LIMIT 1`,
      [options.tenantId, requireUuid(id, "requestId")],
    );
    const row = rows[0];
    return row === undefined ? null : mapRequest(row);
  };

  const findBySourceKey = async (tenantId: string, sourceKey: string): Promise<LeaveRequest | null> => {
    const tenant = assertTenantInScope(tenantId, options, "tenantId");
    await openScope(executor, options);
    const rows = await queryRows<PgRow>(
      executor,
      `SELECT ${LEAVE_REQUEST_COLUMNS.join(", ")} FROM leave_requests WHERE tenant_id = $1 AND source_key = $2 ORDER BY id ASC LIMIT 1`,
      [tenant, requireBoundedText(sourceKey, "sourceKey", 128)],
    );
    const row = rows[0];
    return row === undefined ? null : mapRequest(row);
  };

  const listByTenant = async (tenantId: string): Promise<readonly LeaveRequest[]> => {
    const tenant = assertTenantInScope(tenantId, options, "tenantId");
    await openScope(executor, options);
    const rows = await queryRows<PgRow>(
      executor,
      `SELECT ${LEAVE_REQUEST_COLUMNS.join(", ")} FROM leave_requests WHERE tenant_id = $1 ORDER BY start_date ASC, id ASC`,
      [tenant],
    );
    return Object.freeze(rows.map((row) => mapRequest(row)));
  };

  const listByEmployee = async (tenantId: string, employeeId: string): Promise<readonly LeaveRequest[]> => {
    const tenant = assertTenantInScope(tenantId, options, "tenantId");
    await openScope(executor, options);
    const rows = await queryRows<PgRow>(
      executor,
      `SELECT ${LEAVE_REQUEST_COLUMNS.join(", ")} FROM leave_requests WHERE tenant_id = $1 AND employee_id = $2 ORDER BY start_date ASC, id ASC`,
      [tenant, requireUuid(employeeId, "employeeId")],
    );
    return Object.freeze(rows.map((row) => mapRequest(row)));
  };

  const insert = async (record: LeaveRequest): Promise<void> => {
    assertTenantInScope(record.tenantId, options, "leaveRequest.tenantId");
    await openScope(executor, options);
    await executeStatement(executor, INSERT_LEAVE_REQUEST_SQL, valuesOf(LEAVE_REQUEST_COLUMNS, requestValues(record)));
  };

  const save = async (record: LeaveRequest, expectedVersion: bigint): Promise<void> => {
    assertTenantInScope(record.tenantId, options, "leaveRequest.tenantId");
    await openScope(executor, options);
    await executeVersioned(
      executor,
      UPDATE_LEAVE_REQUEST_SQL,
      [record.tenantId, record.id, ...valuesOf(LEAVE_REQUEST_UPDATE_COLUMNS, requestValues(record)), expectedVersion],
      "leaveRequest.version",
    );
  };

  return Object.freeze({ findById, findBySourceKey, listByTenant, listByEmployee, insert, save });
}

// ---------------------------------------------------------------------------
// Leave movements (append-only, signed)
// ---------------------------------------------------------------------------

const LEAVE_MOVEMENT_COLUMNS = Object.freeze([
  "id", "tenant_id", "version", "created_at", "updated_at",
  "employee_id", "request_id", "kind", "period", "days", "payable_days",
  "reversal_of_id", "recorder_id", "recorded_at",
] as const);

export const INSERT_LEAVE_MOVEMENT_SQL = buildInsert("leave_movements", LEAVE_MOVEMENT_COLUMNS);

function movementValues(record: LeaveMovement): Readonly<Record<string, unknown>> {
  return {
    id: requireUuid(record.id, "leaveMovement.id"),
    tenant_id: requireUuid(record.tenantId, "leaveMovement.tenantId"),
    version: 1n,
    created_at: record.recordedAt,
    updated_at: record.recordedAt,
    employee_id: requireUuid(record.employeeId, "leaveMovement.employeeId"),
    request_id: requireUuid(record.requestId, "leaveMovement.requestId"),
    kind: requireBoundedText(record.kind, "leaveMovement.kind", 32),
    period: requireDateOnly(record.period, "leaveMovement.period"),
    days: dayQuantityText(record.days, "leaveMovement.days"),
    payable_days: dayQuantityText(record.payableDays, "leaveMovement.payableDays"),
    reversal_of_id: requireOptionalUuid(record.reversalOfId, "leaveMovement.reversalOfId"),
    recorder_id: requireBoundedText(record.recorderId, "leaveMovement.recorderId", 128),
    recorded_at: record.recordedAt,
  };
}

function mapMovement(row: PgRow): LeaveMovement {
  return Object.freeze({
    id: requireUuid(row["id"], "leaveMovement.id"),
    tenantId: requireUuid(row["tenant_id"], "leaveMovement.tenant_id"),
    employeeId: requireUuid(row["employee_id"], "employee_id"),
    requestId: requireUuid(row["request_id"], "request_id"),
    kind: asText(row["kind"], "kind") as LeaveMovement["kind"],
    period: asDateOnly(row["period"], "period"),
    days: readDayQuantity(row["days"], "days"),
    payableDays: readDayQuantity(row["payable_days"], "payable_days"),
    reversalOfId: asOptionalText(row["reversal_of_id"]),
    recorderId: asText(row["recorder_id"], "recorder_id"),
    recordedAt: asUtcTimestamp(row["recorded_at"], "recorded_at"),
  });
}

// START_CONTRACT: createLeaveMovementRepository
// INPUTS: Transaction-bound executor and repository scope.
// OUTPUTS: Append-only signed leave movements with request and employee-period reads.
// ERRORS: POSTGRESDELIVERY_* typed errors; duplicate movement ids roll the transaction back.
// END_CONTRACT: createLeaveMovementRepository
export function createLeaveMovementRepository(
  executor: PgExecutor,
  options: ResolvedDeliveryOptions,
): LeaveMovementRepository {
  const listByRequest = async (tenantId: string, requestId: string): Promise<readonly LeaveMovement[]> => {
    const tenant = assertTenantInScope(tenantId, options, "tenantId");
    await openScope(executor, options);
    const rows = await queryRows<PgRow>(
      executor,
      `SELECT ${LEAVE_MOVEMENT_COLUMNS.join(", ")} FROM leave_movements WHERE tenant_id = $1 AND request_id = $2 ORDER BY recorded_at ASC, id ASC`,
      [tenant, requireUuid(requestId, "requestId")],
    );
    return Object.freeze(rows.map((row) => mapMovement(row)));
  };

  const listByEmployeePeriod = async (
    tenantId: string,
    employeeId: string,
    from: string,
    to: string,
  ): Promise<readonly LeaveMovement[]> => {
    const tenant = assertTenantInScope(tenantId, options, "tenantId");
    await openScope(executor, options);
    const rows = await queryRows<PgRow>(
      executor,
      `SELECT ${LEAVE_MOVEMENT_COLUMNS.join(", ")} FROM leave_movements WHERE tenant_id = $1 AND employee_id = $2 AND period >= $3 AND period <= $4 ORDER BY period ASC, recorded_at ASC, id ASC`,
      [tenant, requireUuid(employeeId, "employeeId"), requireDateOnly(from, "from"), requireDateOnly(to, "to")],
    );
    return Object.freeze(rows.map((row) => mapMovement(row)));
  };

  const insert = async (record: LeaveMovement): Promise<void> => {
    assertTenantInScope(record.tenantId, options, "leaveMovement.tenantId");
    await openScope(executor, options);
    await executeStatement(executor, INSERT_LEAVE_MOVEMENT_SQL, valuesOf(LEAVE_MOVEMENT_COLUMNS, movementValues(record)));
  };

  return Object.freeze({ listByRequest, listByEmployeePeriod, insert });
}

// ---------------------------------------------------------------------------
// Leave history
// ---------------------------------------------------------------------------

// START_CONTRACT: createLeaveHistoryRepository
// INPUTS: Transaction-bound executor and repository scope.
// OUTPUTS: Append-only leave-request history ordered by sequence with before/after snapshots.
// ERRORS: Duplicate sequences raise a policy violation; malformed entries raise invalid input.
// END_CONTRACT: createLeaveHistoryRepository
export function createLeaveHistoryRepository(
  executor: PgExecutor,
  options: ResolvedDeliveryOptions,
): LeaveHistoryRepository {
  const listByRecord = async (tenantId: string, recordId: string): Promise<readonly LeaveHistoryEntry[]> => {
    assertTenantInScope(tenantId, options, "tenantId");
    await openScope(executor, options);
    const rows = await readHistoryRows(executor, tenantId, "leaveRequest", recordId);
    return Object.freeze(
      rows.map((row) => {
        const envelope = requireRecord(row.snapshot, "leaveHistory.snapshot");
        return Object.freeze({
          id: row.id,
          tenantId,
          recordKind: "leave-request" as const,
          recordId,
          sequence: Number(row.revision),
          operation: (row.operation ?? "update") as LeaveWriteOperation,
          actorId: requireUuid(row.actorId, "leaveHistory.changed_by"),
          occurredAt: row.occurredAt,
          version: row.version,
          before: (envelope["before"] ?? null) as LeaveRequestSnapshot | null,
          after: envelope["after"] as LeaveRequestSnapshot,
        });
      }),
    );
  };

  const append = async (entry: LeaveHistoryEntry): Promise<void> => {
    assertTenantInScope(entry.tenantId, options, "history.tenantId");
    await openScope(executor, options);
    await appendHistoryRow(executor, {
      id: entry.id,
      tenantId: entry.tenantId,
      entityKind: "leaveRequest",
      entityId: entry.recordId,
      revision: BigInt(entry.sequence),
      version: entry.version,
      operation: entry.operation,
      actorId: entry.actorId,
      occurredAt: entry.occurredAt,
      snapshot: { recordKind: entry.recordKind, before: entry.before, after: entry.after },
    });
  };

  return Object.freeze({ append, listByRecord });
}
