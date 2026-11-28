// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Adapt M-027 schedules, recorder-subordinate daily time/attendance and the production calendar to PostgreSQL.
// SCOPE: Work-schedule, daily-work-time, daily-attendance and production-calendar repositories only.
// DEPENDS: M-002 PgExecutor; M-060 work_schedules/work_schedule_days/daily_*/presence_events/production_calendar_days.
// LINKS: docs/modules/M-027.xml; docs/modules/M-062.xml; docs/verification/V-M-062.xml
// END_MODULE_CONTRACT

import type { PgExecutor, PgRow } from "../../foundation/index";
import type {
  DailyAttendanceRecord,
  DailyAttendanceRepository,
  DailyWorkTimeRecord,
  DailyWorkTimeRepository,
  PresenceEvent,
  ProductionCalendarDayRecord,
  ProductionCalendarRepository,
  ScheduleDay,
  SchedulePresenceType,
  ScheduleTimeValue,
  WorkSchedule,
  WorkScheduleRepository,
} from "../../../../domain/src/attendance/index";
import {
  asBigIntValue,
  asBoolean,
  asDateOnly,
  asInt,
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
  jsonParam,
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

const TIME_PATTERN = /^\d{2}:\d{2}$/;
const PRESENCE_PREFIX = "presence:";

/** Composite schedule slot encoding: "HH:mm" for a time, "presence:<type>" for a presence slot. */
export function encodeScheduleTime(value: ScheduleTimeValue, field: string): string {
  const record = requireRecord(value, field);
  const kind = record["kind"];
  if (kind === "time") {
    const time = asText(record["time"], `${field}.time`);
    if (!TIME_PATTERN.test(time)) {
      failInvalid(`${field}.time`, "must be a whole-minute HH:mm time.");
    }
    return time;
  }
  if (kind === "presence") {
    return `${PRESENCE_PREFIX}${requireBoundedText(record["presenceType"], `${field}.presenceType`, 64)}`;
  }
  return failInvalid(`${field}.kind`, "must be time or presence.");
}

function encodeOptionalScheduleTime(value: ScheduleTimeValue | null, field: string): string | null {
  return value === null ? null : encodeScheduleTime(value, field);
}

export function decodeScheduleTime(value: unknown, field: string): ScheduleTimeValue {
  const text = asText(value, field);
  if (text.startsWith(PRESENCE_PREFIX)) {
    return Object.freeze({
      kind: "presence" as const,
      presenceType: text.slice(PRESENCE_PREFIX.length) as SchedulePresenceType,
    });
  }
  if (!TIME_PATTERN.test(text)) {
    return failInvalid(`row.${field}`, "was not a schedule time value returned by PostgreSQL.");
  }
  return Object.freeze({ kind: "time" as const, time: text });
}

function decodeOptionalScheduleTime(value: unknown, field: string): ScheduleTimeValue | null {
  return value === null || value === undefined ? null : decodeScheduleTime(value, field);
}

// ---------------------------------------------------------------------------
// Work schedules
// ---------------------------------------------------------------------------

export const WORK_SCHEDULE_COLUMNS = Object.freeze([
  "id", "tenant_id", "version", "created_at", "updated_at",
  "is_deleted", "deleted_at", "deleted_by",
  "employee_id", "period_month", "source_number", "source_key",
] as const);

const WORK_SCHEDULE_UPDATE_COLUMNS = Object.freeze(
  WORK_SCHEDULE_COLUMNS.filter((column) => column !== "id" && column !== "tenant_id" && column !== "created_at"),
);

const INSERT_WORK_SCHEDULE_SQL = buildInsert("work_schedules", WORK_SCHEDULE_COLUMNS);
const UPDATE_WORK_SCHEDULE_SQL = buildVersionedUpdate("work_schedules", WORK_SCHEDULE_UPDATE_COLUMNS);

function scheduleValues(record: WorkSchedule): Readonly<Record<string, unknown>> {
  return {
    id: requireUuid(record.id, "schedule.id"),
    tenant_id: requireUuid(record.tenantId, "schedule.tenantId"),
    version: record.version,
    created_at: record.createdAt,
    updated_at: record.updatedAt,
    is_deleted: record.isDeleted,
    deleted_at: record.deletedAt,
    deleted_by: requireOptionalUuid(record.deletedBy, "schedule.deletedBy"),
    employee_id: requireUuid(record.employeeId, "schedule.employeeId"),
    period_month: requireBoundedText(record.periodMonth, "schedule.periodMonth", 16),
    source_number: record.sourceNumber,
    source_key: requireBoundedText(record.sourceKey, "schedule.sourceKey", 128),
  };
}

async function loadScheduleDays(
  executor: PgExecutor,
  tenantId: string,
  scheduleIds: readonly string[],
): Promise<ReadonlyMap<string, readonly ScheduleDay[]>> {
  const days = new Map<string, ScheduleDay[]>();
  for (const scheduleId of scheduleIds) {
    days.set(scheduleId, []);
  }
  if (scheduleIds.length === 0) {
    return days;
  }
  const rows = await queryRows<PgRow>(
    executor,
    "SELECT schedule_id, work_date, planned_arrival, planned_departure, actual_arrival, actual_departure, presence_type, comment FROM work_schedule_days WHERE tenant_id = $1 AND schedule_id = ANY($2::uuid[]) ORDER BY schedule_id ASC, work_date ASC",
    [tenantId, scheduleIds],
  );
  for (const row of rows) {
    days.get(asText(row["schedule_id"], "schedule_id"))?.push(
      Object.freeze({
        date: asDateOnly(row["work_date"], "work_date"),
        plannedArrival: decodeScheduleTime(row["planned_arrival"], "planned_arrival"),
        plannedDeparture: decodeScheduleTime(row["planned_departure"], "planned_departure"),
        actualArrival: decodeOptionalScheduleTime(row["actual_arrival"], "actual_arrival"),
        actualDeparture: decodeOptionalScheduleTime(row["actual_departure"], "actual_departure"),
        presenceType: (asOptionalText(row["presence_type"]) ?? null) as SchedulePresenceType | null,
        comment: asOptionalText(row["comment"]),
      }),
    );
  }
  return days;
}

function mapSchedule(row: PgRow, days: readonly ScheduleDay[]): WorkSchedule {
  return Object.freeze({
    id: requireUuid(row["id"], "schedule.id"),
    tenantId: requireUuid(row["tenant_id"], "schedule.tenant_id"),
    employeeId: requireUuid(row["employee_id"], "schedule.employee_id"),
    periodMonth: asText(row["period_month"], "period_month"),
    sourceNumber: asOptionalText(row["source_number"]),
    days: Object.freeze([...days]),
    sourceKey: asText(row["source_key"], "source_key"),
    version: asBigIntValue(row["version"], "version"),
    isDeleted: asBoolean(row["is_deleted"], "is_deleted"),
    deletedAt: asOptionalUtcTimestamp(row["deleted_at"], "deleted_at"),
    deletedBy: asOptionalText(row["deleted_by"]),
    createdAt: asUtcTimestamp(row["created_at"], "created_at"),
    updatedAt: asUtcTimestamp(row["updated_at"], "updated_at"),
  });
}

async function replaceScheduleDays(executor: PgExecutor, record: WorkSchedule): Promise<void> {
  const tenantId = requireUuid(record.tenantId, "schedule.tenantId");
  const scheduleId = requireUuid(record.id, "schedule.id");
  await executeStatement(executor, "DELETE FROM work_schedule_days WHERE tenant_id = $1 AND schedule_id = $2", [tenantId, scheduleId]);
  const days = record.days;
  if (days.length === 0) {
    return;
  }
  const payload = days.map((day) => ({
    date: requireDateOnly(day.date, "schedule.days[].date"),
    plannedArrival: encodeScheduleTime(day.plannedArrival, "schedule.days[].plannedArrival"),
    plannedDeparture: encodeScheduleTime(day.plannedDeparture, "schedule.days[].plannedDeparture"),
    actualArrival: encodeOptionalScheduleTime(day.actualArrival, "schedule.days[].actualArrival"),
    actualDeparture: encodeOptionalScheduleTime(day.actualDeparture, "schedule.days[].actualDeparture"),
    presenceType: day.presenceType,
    comment: day.comment,
  }));
  await executeStatement(
    executor,
    "INSERT INTO work_schedule_days (tenant_id, schedule_id, work_date, planned_arrival, planned_departure, actual_arrival, actual_departure, presence_type, comment) SELECT $1::uuid, $2::uuid, (value->>'date')::date, value->>'plannedArrival', value->>'plannedDeparture', value->>'actualArrival', value->>'actualDeparture', value->>'presenceType', value->>'comment' FROM jsonb_array_elements($3::jsonb) AS value",
    [tenantId, scheduleId, jsonParam(payload)],
  );
}

// START_CONTRACT: createWorkScheduleRepository
// INPUTS: Transaction-bound executor and repository scope.
// OUTPUTS: WorkScheduleRepository with day slots preserved as time-or-presence composite values.
// ERRORS: POSTGRESDELIVERY_* typed errors; zero versioned rows raise a version conflict.
// END_CONTRACT: createWorkScheduleRepository
export function createWorkScheduleRepository(
  executor: PgExecutor,
  options: ResolvedDeliveryOptions,
): WorkScheduleRepository {
  const hydrate = async (rows: readonly PgRow[]): Promise<readonly WorkSchedule[]> => {
    const days = await loadScheduleDays(executor, options.tenantId, rows.map((row) => asText(row["id"], "id")));
    return Object.freeze(rows.map((row) => mapSchedule(row, days.get(asText(row["id"], "id")) ?? [])));
  };

  const findById = async (id: string): Promise<WorkSchedule | null> => {
    await openScope(executor, options);
    const rows = await queryRows<PgRow>(
      executor,
      `SELECT ${WORK_SCHEDULE_COLUMNS.join(", ")} FROM work_schedules WHERE tenant_id = $1 AND id = $2 LIMIT 1`,
      [options.tenantId, requireUuid(id, "scheduleId")],
    );
    const hydrated = await hydrate(rows);
    return hydrated[0] ?? null;
  };

  const findBySourceKey = async (tenantId: string, sourceKey: string): Promise<WorkSchedule | null> => {
    const tenant = assertTenantInScope(tenantId, options, "tenantId");
    await openScope(executor, options);
    const rows = await queryRows<PgRow>(
      executor,
      `SELECT ${WORK_SCHEDULE_COLUMNS.join(", ")} FROM work_schedules WHERE tenant_id = $1 AND source_key = $2 ORDER BY id ASC LIMIT 1`,
      [tenant, requireBoundedText(sourceKey, "sourceKey", 128)],
    );
    const hydrated = await hydrate(rows);
    return hydrated[0] ?? null;
  };

  const listByTenant = async (tenantId: string): Promise<readonly WorkSchedule[]> => {
    const tenant = assertTenantInScope(tenantId, options, "tenantId");
    await openScope(executor, options);
    const rows = await queryRows<PgRow>(
      executor,
      `SELECT ${WORK_SCHEDULE_COLUMNS.join(", ")} FROM work_schedules WHERE tenant_id = $1 ORDER BY employee_id ASC, period_month ASC, id ASC`,
      [tenant],
    );
    return hydrate(rows);
  };

  const listByEmployee = async (tenantId: string, employeeId: string): Promise<readonly WorkSchedule[]> => {
    const tenant = assertTenantInScope(tenantId, options, "tenantId");
    await openScope(executor, options);
    const rows = await queryRows<PgRow>(
      executor,
      `SELECT ${WORK_SCHEDULE_COLUMNS.join(", ")} FROM work_schedules WHERE tenant_id = $1 AND employee_id = $2 ORDER BY period_month ASC, id ASC`,
      [tenant, requireUuid(employeeId, "employeeId")],
    );
    return hydrate(rows);
  };

  const insert = async (record: WorkSchedule): Promise<void> => {
    assertTenantInScope(record.tenantId, options, "schedule.tenantId");
    await openScope(executor, options);
    await executeStatement(executor, INSERT_WORK_SCHEDULE_SQL, valuesOf(WORK_SCHEDULE_COLUMNS, scheduleValues(record)));
    await replaceScheduleDays(executor, record);
  };

  const save = async (record: WorkSchedule, expectedVersion: bigint): Promise<void> => {
    assertTenantInScope(record.tenantId, options, "schedule.tenantId");
    await openScope(executor, options);
    await executeVersioned(
      executor,
      UPDATE_WORK_SCHEDULE_SQL,
      [record.tenantId, record.id, ...valuesOf(WORK_SCHEDULE_UPDATE_COLUMNS, scheduleValues(record)), expectedVersion],
      "schedule.version",
    );
    await replaceScheduleDays(executor, record);
  };

  return Object.freeze({ findById, findBySourceKey, listByTenant, listByEmployee, insert, save });
}

// ---------------------------------------------------------------------------
// Recorder-subordinate daily records
// ---------------------------------------------------------------------------

const DAILY_WORK_TIME_COLUMNS = Object.freeze([
  "id", "tenant_id", "version", "created_at", "updated_at",
  "employee_id", "work_date", "planned_arrival", "planned_departure",
  "recorder_id", "source_key", "recorded_by_actor_id",
] as const);

const DAILY_WORK_TIME_UPDATE_COLUMNS = Object.freeze(
  DAILY_WORK_TIME_COLUMNS.filter((column) => column !== "id" && column !== "tenant_id" && column !== "created_at"),
);

const INSERT_DAILY_WORK_TIME_SQL = buildInsert("daily_work_time", DAILY_WORK_TIME_COLUMNS);
const UPDATE_DAILY_WORK_TIME_SQL = buildVersionedUpdate("daily_work_time", DAILY_WORK_TIME_UPDATE_COLUMNS);

function dailyWorkTimeValues(record: DailyWorkTimeRecord): Readonly<Record<string, unknown>> {
  return {
    id: requireUuid(record.id, "dailyWorkTime.id"),
    tenant_id: requireUuid(record.tenantId, "dailyWorkTime.tenantId"),
    version: record.version,
    created_at: record.createdAt,
    updated_at: record.updatedAt,
    employee_id: requireUuid(record.employeeId, "dailyWorkTime.employeeId"),
    work_date: requireDateOnly(record.workDate, "dailyWorkTime.workDate"),
    planned_arrival: encodeScheduleTime(record.plannedArrival, "dailyWorkTime.plannedArrival"),
    planned_departure: encodeScheduleTime(record.plannedDeparture, "dailyWorkTime.plannedDeparture"),
    recorder_id: requireBoundedText(record.recorderId, "dailyWorkTime.recorderId", 128),
    source_key: requireBoundedText(record.sourceKey, "dailyWorkTime.sourceKey", 128),
    recorded_by_actor_id: requireUuid(record.recordedByActorId, "dailyWorkTime.recordedByActorId"),
  };
}

function mapDailyWorkTime(row: PgRow): DailyWorkTimeRecord {
  return Object.freeze({
    id: requireUuid(row["id"], "dailyWorkTime.id"),
    tenantId: requireUuid(row["tenant_id"], "dailyWorkTime.tenant_id"),
    employeeId: requireUuid(row["employee_id"], "employee_id"),
    workDate: asDateOnly(row["work_date"], "work_date"),
    plannedArrival: decodeScheduleTime(row["planned_arrival"], "planned_arrival"),
    plannedDeparture: decodeScheduleTime(row["planned_departure"], "planned_departure"),
    recorderId: asText(row["recorder_id"], "recorder_id"),
    sourceKey: asText(row["source_key"], "source_key"),
    recordedByActorId: requireUuid(row["recorded_by_actor_id"], "recorded_by_actor_id"),
    version: asBigIntValue(row["version"], "version"),
    createdAt: asUtcTimestamp(row["created_at"], "created_at"),
    updatedAt: asUtcTimestamp(row["updated_at"], "updated_at"),
  });
}

// START_CONTRACT: createDailyWorkTimeRepository
// INPUTS: Transaction-bound executor and repository scope.
// OUTPUTS: DailyWorkTimeRepository with recorder attribution and employee/day/range reads.
// ERRORS: POSTGRESDELIVERY_* typed errors; zero versioned rows raise a version conflict.
// END_CONTRACT: createDailyWorkTimeRepository
export function createDailyWorkTimeRepository(
  executor: PgExecutor,
  options: ResolvedDeliveryOptions,
): DailyWorkTimeRepository {
  const findById = async (id: string): Promise<DailyWorkTimeRecord | null> => {
    await openScope(executor, options);
    const rows = await queryRows<PgRow>(
      executor,
      `SELECT ${DAILY_WORK_TIME_COLUMNS.join(", ")} FROM daily_work_time WHERE tenant_id = $1 AND id = $2 LIMIT 1`,
      [options.tenantId, requireUuid(id, "recordId")],
    );
    const row = rows[0];
    return row === undefined ? null : mapDailyWorkTime(row);
  };

  const findBySourceKey = async (tenantId: string, sourceKey: string): Promise<DailyWorkTimeRecord | null> => {
    const tenant = assertTenantInScope(tenantId, options, "tenantId");
    await openScope(executor, options);
    const rows = await queryRows<PgRow>(
      executor,
      `SELECT ${DAILY_WORK_TIME_COLUMNS.join(", ")} FROM daily_work_time WHERE tenant_id = $1 AND source_key = $2 ORDER BY id ASC LIMIT 1`,
      [tenant, requireBoundedText(sourceKey, "sourceKey", 128)],
    );
    const row = rows[0];
    return row === undefined ? null : mapDailyWorkTime(row);
  };

  const findByEmployeeDay = async (
    tenantId: string,
    employeeId: string,
    workDate: string,
  ): Promise<DailyWorkTimeRecord | null> => {
    const tenant = assertTenantInScope(tenantId, options, "tenantId");
    await openScope(executor, options);
    const rows = await queryRows<PgRow>(
      executor,
      `SELECT ${DAILY_WORK_TIME_COLUMNS.join(", ")} FROM daily_work_time WHERE tenant_id = $1 AND employee_id = $2 AND work_date = $3 LIMIT 1`,
      [tenant, requireUuid(employeeId, "employeeId"), requireDateOnly(workDate, "workDate")],
    );
    const row = rows[0];
    return row === undefined ? null : mapDailyWorkTime(row);
  };

  const listByEmployeeRange = async (
    tenantId: string,
    employeeId: string,
    from: string,
    to: string,
  ): Promise<readonly DailyWorkTimeRecord[]> => {
    const tenant = assertTenantInScope(tenantId, options, "tenantId");
    await openScope(executor, options);
    const rows = await queryRows<PgRow>(
      executor,
      `SELECT ${DAILY_WORK_TIME_COLUMNS.join(", ")} FROM daily_work_time WHERE tenant_id = $1 AND employee_id = $2 AND work_date >= $3 AND work_date <= $4 ORDER BY work_date ASC, id ASC`,
      [tenant, requireUuid(employeeId, "employeeId"), requireDateOnly(from, "from"), requireDateOnly(to, "to")],
    );
    return Object.freeze(rows.map((row) => mapDailyWorkTime(row)));
  };

  const insert = async (record: DailyWorkTimeRecord): Promise<void> => {
    assertTenantInScope(record.tenantId, options, "dailyWorkTime.tenantId");
    await openScope(executor, options);
    await executeStatement(executor, INSERT_DAILY_WORK_TIME_SQL, valuesOf(DAILY_WORK_TIME_COLUMNS, dailyWorkTimeValues(record)));
  };

  const save = async (record: DailyWorkTimeRecord, expectedVersion: bigint): Promise<void> => {
    assertTenantInScope(record.tenantId, options, "dailyWorkTime.tenantId");
    await openScope(executor, options);
    await executeVersioned(
      executor,
      UPDATE_DAILY_WORK_TIME_SQL,
      [record.tenantId, record.id, ...valuesOf(DAILY_WORK_TIME_UPDATE_COLUMNS, dailyWorkTimeValues(record)), expectedVersion],
      "dailyWorkTime.version",
    );
  };

  return Object.freeze({ findById, findBySourceKey, findByEmployeeDay, listByEmployeeRange, insert, save });
}

const DAILY_ATTENDANCE_COLUMNS = Object.freeze([
  "id", "tenant_id", "version", "created_at", "updated_at",
  "employee_id", "work_date", "recorder_id", "source_key", "recorded_by_actor_id", "summary",
] as const);

const DAILY_ATTENDANCE_UPDATE_COLUMNS = Object.freeze(
  DAILY_ATTENDANCE_COLUMNS.filter((column) => column !== "id" && column !== "tenant_id" && column !== "created_at"),
);

const INSERT_DAILY_ATTENDANCE_SQL = buildInsert("daily_attendance", DAILY_ATTENDANCE_COLUMNS);
const UPDATE_DAILY_ATTENDANCE_SQL = buildVersionedUpdate("daily_attendance", DAILY_ATTENDANCE_UPDATE_COLUMNS);

function attendanceValues(record: DailyAttendanceRecord): Readonly<Record<string, unknown>> {
  return {
    id: requireUuid(record.id, "attendance.id"),
    tenant_id: requireUuid(record.tenantId, "attendance.tenantId"),
    version: record.version,
    created_at: record.createdAt,
    updated_at: record.updatedAt,
    employee_id: requireUuid(record.employeeId, "attendance.employeeId"),
    work_date: requireDateOnly(record.workDate, "attendance.workDate"),
    recorder_id: requireBoundedText(record.recorderId, "attendance.recorderId", 128),
    source_key: requireBoundedText(record.sourceKey, "attendance.sourceKey", 128),
    recorded_by_actor_id: requireUuid(record.recordedByActorId, "attendance.recordedByActorId"),
    summary: jsonParam({ eventCount: record.events.length }),
  };
}

async function loadPresenceEvents(
  executor: PgExecutor,
  tenantId: string,
  attendanceIds: readonly string[],
): Promise<ReadonlyMap<string, readonly PresenceEvent[]>> {
  const events = new Map<string, PresenceEvent[]>();
  for (const attendanceId of attendanceIds) {
    events.set(attendanceId, []);
  }
  if (attendanceIds.length === 0) {
    return events;
  }
  const rows = await queryRows<PgRow>(
    executor,
    "SELECT attendance_id, at, presence_type, presence_place_id FROM presence_events WHERE tenant_id = $1 AND attendance_id = ANY($2::uuid[]) ORDER BY attendance_id ASC, at ASC, presence_type ASC, presence_place_id ASC",
    [tenantId, attendanceIds],
  );
  for (const row of rows) {
    events.get(asText(row["attendance_id"], "attendance_id"))?.push(
      Object.freeze({
        at: asUtcTimestamp(row["at"], "at"),
        presenceType: asText(row["presence_type"], "presence_type") as PresenceEvent["presenceType"],
        presencePlaceId: asText(row["presence_place_id"], "presence_place_id"),
      }),
    );
  }
  return events;
}

function mapAttendance(row: PgRow, events: readonly PresenceEvent[]): DailyAttendanceRecord {
  return Object.freeze({
    id: requireUuid(row["id"], "attendance.id"),
    tenantId: requireUuid(row["tenant_id"], "attendance.tenant_id"),
    employeeId: requireUuid(row["employee_id"], "employee_id"),
    workDate: asDateOnly(row["work_date"], "work_date"),
    events: Object.freeze([...events]),
    recorderId: asText(row["recorder_id"], "recorder_id"),
    sourceKey: asText(row["source_key"], "source_key"),
    recordedByActorId: requireUuid(row["recorded_by_actor_id"], "recorded_by_actor_id"),
    version: asBigIntValue(row["version"], "version"),
    createdAt: asUtcTimestamp(row["created_at"], "created_at"),
    updatedAt: asUtcTimestamp(row["updated_at"], "updated_at"),
  });
}

async function replacePresenceEvents(executor: PgExecutor, record: DailyAttendanceRecord): Promise<void> {
  const tenantId = requireUuid(record.tenantId, "attendance.tenantId");
  const attendanceId = requireUuid(record.id, "attendance.id");
  await executeStatement(executor, "DELETE FROM presence_events WHERE tenant_id = $1 AND attendance_id = $2", [tenantId, attendanceId]);
  if (record.events.length === 0) {
    return;
  }
  const payload = record.events.map((event) => ({
    at: asUtcTimestamp(event.at, "attendance.events[].at"),
    presenceType: requireBoundedText(event.presenceType, "attendance.events[].presenceType", 64),
    presencePlaceId: requireBoundedText(event.presencePlaceId, "attendance.events[].presencePlaceId", 128),
  }));
  await executeStatement(
    executor,
    "INSERT INTO presence_events (tenant_id, attendance_id, at, presence_type, presence_place_id) SELECT $1::uuid, $2::uuid, (value->>'at')::timestamptz, value->>'presenceType', value->>'presencePlaceId' FROM jsonb_array_elements($3::jsonb) AS value",
    [tenantId, attendanceId, jsonParam(payload)],
  );
}

// START_CONTRACT: createDailyAttendanceRepository
// INPUTS: Transaction-bound executor and repository scope.
// OUTPUTS: DailyAttendanceRepository with second-precision presence events and recorder attribution.
// ERRORS: POSTGRESDELIVERY_* typed errors; zero versioned rows raise a version conflict.
// END_CONTRACT: createDailyAttendanceRepository
export function createDailyAttendanceRepository(
  executor: PgExecutor,
  options: ResolvedDeliveryOptions,
): DailyAttendanceRepository {
  const hydrate = async (rows: readonly PgRow[]): Promise<readonly DailyAttendanceRecord[]> => {
    const events = await loadPresenceEvents(executor, options.tenantId, rows.map((row) => asText(row["id"], "id")));
    return Object.freeze(rows.map((row) => mapAttendance(row, events.get(asText(row["id"], "id")) ?? [])));
  };

  const findById = async (id: string): Promise<DailyAttendanceRecord | null> => {
    await openScope(executor, options);
    const rows = await queryRows<PgRow>(
      executor,
      `SELECT ${DAILY_ATTENDANCE_COLUMNS.join(", ")} FROM daily_attendance WHERE tenant_id = $1 AND id = $2 LIMIT 1`,
      [options.tenantId, requireUuid(id, "recordId")],
    );
    const hydrated = await hydrate(rows);
    return hydrated[0] ?? null;
  };

  const findBySourceKey = async (tenantId: string, sourceKey: string): Promise<DailyAttendanceRecord | null> => {
    const tenant = assertTenantInScope(tenantId, options, "tenantId");
    await openScope(executor, options);
    const rows = await queryRows<PgRow>(
      executor,
      `SELECT ${DAILY_ATTENDANCE_COLUMNS.join(", ")} FROM daily_attendance WHERE tenant_id = $1 AND source_key = $2 ORDER BY id ASC LIMIT 1`,
      [tenant, requireBoundedText(sourceKey, "sourceKey", 128)],
    );
    const hydrated = await hydrate(rows);
    return hydrated[0] ?? null;
  };

  const findByEmployeeDay = async (
    tenantId: string,
    employeeId: string,
    workDate: string,
  ): Promise<DailyAttendanceRecord | null> => {
    const tenant = assertTenantInScope(tenantId, options, "tenantId");
    await openScope(executor, options);
    const rows = await queryRows<PgRow>(
      executor,
      `SELECT ${DAILY_ATTENDANCE_COLUMNS.join(", ")} FROM daily_attendance WHERE tenant_id = $1 AND employee_id = $2 AND work_date = $3 LIMIT 1`,
      [tenant, requireUuid(employeeId, "employeeId"), requireDateOnly(workDate, "workDate")],
    );
    const hydrated = await hydrate(rows);
    return hydrated[0] ?? null;
  };

  const listByEmployeeRange = async (
    tenantId: string,
    employeeId: string,
    from: string,
    to: string,
  ): Promise<readonly DailyAttendanceRecord[]> => {
    const tenant = assertTenantInScope(tenantId, options, "tenantId");
    await openScope(executor, options);
    const rows = await queryRows<PgRow>(
      executor,
      `SELECT ${DAILY_ATTENDANCE_COLUMNS.join(", ")} FROM daily_attendance WHERE tenant_id = $1 AND employee_id = $2 AND work_date >= $3 AND work_date <= $4 ORDER BY work_date ASC, id ASC`,
      [tenant, requireUuid(employeeId, "employeeId"), requireDateOnly(from, "from"), requireDateOnly(to, "to")],
    );
    return hydrate(rows);
  };

  const insert = async (record: DailyAttendanceRecord): Promise<void> => {
    assertTenantInScope(record.tenantId, options, "attendance.tenantId");
    await openScope(executor, options);
    await executeStatement(executor, INSERT_DAILY_ATTENDANCE_SQL, valuesOf(DAILY_ATTENDANCE_COLUMNS, attendanceValues(record)));
    await replacePresenceEvents(executor, record);
  };

  const save = async (record: DailyAttendanceRecord, expectedVersion: bigint): Promise<void> => {
    assertTenantInScope(record.tenantId, options, "attendance.tenantId");
    await openScope(executor, options);
    await executeVersioned(
      executor,
      UPDATE_DAILY_ATTENDANCE_SQL,
      [record.tenantId, record.id, ...valuesOf(DAILY_ATTENDANCE_UPDATE_COLUMNS, attendanceValues(record)), expectedVersion],
      "attendance.version",
    );
    await replacePresenceEvents(executor, record);
  };

  return Object.freeze({ findById, findBySourceKey, findByEmployeeDay, listByEmployeeRange, insert, save });
}

// ---------------------------------------------------------------------------
// Production calendar
// ---------------------------------------------------------------------------

const PRODUCTION_CALENDAR_COLUMNS = Object.freeze([
  "id", "tenant_id", "version", "created_at", "updated_at",
  "calendar_date", "day_type", "working_day", "week", "month", "quarter", "year", "source_key",
] as const);

const INSERT_PRODUCTION_CALENDAR_SQL = buildInsert("production_calendar_days", PRODUCTION_CALENDAR_COLUMNS);
const UPSERT_PRODUCTION_CALENDAR_SQL = `INSERT INTO production_calendar_days (${PRODUCTION_CALENDAR_COLUMNS.join(", ")})
VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
ON CONFLICT (tenant_id, calendar_date) DO UPDATE SET
  day_type = EXCLUDED.day_type, working_day = EXCLUDED.working_day, week = EXCLUDED.week,
  month = EXCLUDED.month, quarter = EXCLUDED.quarter, year = EXCLUDED.year,
  source_key = EXCLUDED.source_key, updated_at = EXCLUDED.updated_at,
  version = production_calendar_days.version + 1`;

function mapCalendarDay(row: PgRow): ProductionCalendarDayRecord {
  return Object.freeze({
    id: requireUuid(row["id"], "calendar.id"),
    tenantId: requireUuid(row["tenant_id"], "calendar.tenant_id"),
    date: asDateOnly(row["calendar_date"], "calendar_date"),
    dayType: asText(row["day_type"], "day_type") as ProductionCalendarDayRecord["dayType"],
    workingDay: asBoolean(row["working_day"], "working_day"),
    week: asText(row["week"], "week"),
    month: asInt(row["month"], "month"),
    quarter: asInt(row["quarter"], "quarter"),
    year: asInt(row["year"], "year"),
    version: asBigIntValue(row["version"], "version"),
    createdAt: asUtcTimestamp(row["created_at"], "created_at"),
    updatedAt: asUtcTimestamp(row["updated_at"], "updated_at"),
  });
}

function calendarValues(record: ProductionCalendarDayRecord): Readonly<Record<string, unknown>> {
  return {
    id: requireUuid(record.id, "calendar.id"),
    tenant_id: requireUuid(record.tenantId, "calendar.tenantId"),
    version: record.version,
    created_at: record.createdAt,
    updated_at: record.updatedAt,
    calendar_date: requireDateOnly(record.date, "calendar.date"),
    day_type: requireBoundedText(record.dayType, "calendar.dayType", 64),
    working_day: record.workingDay,
    week: requireBoundedText(record.week, "calendar.week", 32),
    month: record.month,
    quarter: record.quarter,
    year: record.year,
    source_key: null,
  };
}

// START_CONTRACT: createProductionCalendarRepository
// INPUTS: Transaction-bound executor and repository scope.
// OUTPUTS: ProductionCalendarRepository with idempotent per-date upsert for billing-day exclusion.
// ERRORS: POSTGRESDELIVERY_* typed errors; invalid dates are rejected before execution.
// END_CONTRACT: createProductionCalendarRepository
export function createProductionCalendarRepository(
  executor: PgExecutor,
  options: ResolvedDeliveryOptions,
): ProductionCalendarRepository {
  const findByDate = async (
    tenantId: string,
    date: string,
  ): Promise<ProductionCalendarDayRecord | null> => {
    const tenant = assertTenantInScope(tenantId, options, "tenantId");
    await openScope(executor, options);
    const rows = await queryRows<PgRow>(
      executor,
      `SELECT ${PRODUCTION_CALENDAR_COLUMNS.join(", ")} FROM production_calendar_days WHERE tenant_id = $1 AND calendar_date = $2 LIMIT 1`,
      [tenant, requireDateOnly(date, "date")],
    );
    const row = rows[0];
    return row === undefined ? null : mapCalendarDay(row);
  };

  const listRange = async (
    tenantId: string,
    from: string,
    to: string,
  ): Promise<readonly ProductionCalendarDayRecord[]> => {
    const tenant = assertTenantInScope(tenantId, options, "tenantId");
    await openScope(executor, options);
    const rows = await queryRows<PgRow>(
      executor,
      `SELECT ${PRODUCTION_CALENDAR_COLUMNS.join(", ")} FROM production_calendar_days WHERE tenant_id = $1 AND calendar_date >= $2 AND calendar_date <= $3 ORDER BY calendar_date ASC`,
      [tenant, requireDateOnly(from, "from"), requireDateOnly(to, "to")],
    );
    return Object.freeze(rows.map((row) => mapCalendarDay(row)));
  };

  const upsert = async (record: ProductionCalendarDayRecord): Promise<void> => {
    assertTenantInScope(record.tenantId, options, "calendar.tenantId");
    await openScope(executor, options);
    const values = valuesOf(PRODUCTION_CALENDAR_COLUMNS, calendarValues(record));
    await executeStatement(executor, UPSERT_PRODUCTION_CALENDAR_SQL, values);
  };

  return Object.freeze({ findByDate, listRange, upsert });
}

export const ATTENDANCE_SQL_CONTRACT = Object.freeze({
  insertSchedule: INSERT_WORK_SCHEDULE_SQL,
  updateSchedule: UPDATE_WORK_SCHEDULE_SQL,
  insertDailyWorkTime: INSERT_DAILY_WORK_TIME_SQL,
  insertDailyAttendance: INSERT_DAILY_ATTENDANCE_SQL,
  upsertCalendar: UPSERT_PRODUCTION_CALENDAR_SQL,
  insertCalendar: INSERT_PRODUCTION_CALENDAR_SQL,
});
