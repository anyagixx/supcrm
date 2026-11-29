// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Define work entries, daily reports, schedules, daily attendance, presence events, the production calendar,
//          workload snapshots and the append-only attendance history register.
// SCOPE: Time and attendance tables only; durations are whole minutes and business days are date-only.
// DEPENDS: conventions.ts, clients, workforce, delivery.
// LINKS: docs/modules/M-026.xml, M-027.xml
// END_MODULE_CONTRACT

import { index, jsonb, pgTable, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import {
  baseColumns,
  booleanColumn,
  countColumn,
  dateColumn,
  enumCheck,
  instantColumn,
  integerColumn,
  jsonColumn,
  minutesColumn,
  provenanceColumns,
  softDeleteColumns,
} from "../conventions";
import {
  PRESENCE_EVENT_TYPES,
  PRODUCTION_DAY_TYPES,
  SCHEDULE_PRESENCE_TYPES,
} from "../../../../domain/src/attendance/index";
import { counterparties, clientEmployees } from "./clients";
import { employees } from "./workforce";
import { tasks } from "./delivery";

export const workEntries = pgTable(
  "work_entries",
  {
    ...baseColumns(),
    ...provenanceColumns(),
    ...softDeleteColumns(),
    period: instantColumn("period").notNull(),
    authorEmployeeId: uuid("author_employee_id")
      .notNull()
      .references(() => employees.id, { onDelete: "restrict" }),
    taskId: uuid("task_id").references(() => tasks.id, { onDelete: "set null" }),
    clientId: uuid("client_id")
      .notNull()
      .references(() => counterparties.id, { onDelete: "restrict" }),
    initiatorId: uuid("initiator_id").references(() => clientEmployees.id, {
      onDelete: "set null",
    }),
    minutes: minutesColumn("minutes").notNull(),
    name: text("name").notNull(),
    description: text("description").notNull(),
    startTime: text("start_time"),
    endTime: text("end_time"),
    hidden: booleanColumn("hidden").notNull(),
    sourceIdentifier: text("source_identifier").notNull(),
    sourceCode: text("source_code"),
  },
  (table) => [
    uniqueIndex("ux_work_entries_source_identifier").on(table.tenantId, table.sourceIdentifier),
    index("ix_work_entries_tenant_period").on(table.tenantId, table.period),
    index("ix_work_entries_task").on(table.tenantId, table.taskId, table.period),
    index("ix_work_entries_employee").on(table.tenantId, table.authorEmployeeId, table.period),
  ],
);

export const dailyWorkReports = pgTable(
  "daily_work_reports",
  {
    ...baseColumns(),
    employeeId: uuid("employee_id")
      .notNull()
      .references(() => employees.id, { onDelete: "cascade" }),
    reportAt: instantColumn("report_at").notNull(),
    number: text("number"),
    lineCount: integerColumn("line_count").notNull(),
    totalSpentMinutes: minutesColumn("total_spent_minutes").notNull(),
    totalPlanMinutes: minutesColumn("total_plan_minutes").notNull(),
    totalFactMinutes: minutesColumn("total_fact_minutes").notNull(),
  },
  (table) => [
    uniqueIndex("ux_daily_work_reports_employee_day").on(
      table.tenantId,
      table.employeeId,
      table.reportAt,
    ),
    index("ix_daily_work_reports_tenant_day").on(table.tenantId, table.reportAt),
  ],
);

export const dailyReportLines = pgTable(
  "daily_report_lines",
  {
    ...baseColumns(),
    reportId: uuid("report_id")
      .notNull()
      .references(() => dailyWorkReports.id, { onDelete: "cascade" }),
    lineNumber: integerColumn("line_number").notNull(),
    taskId: uuid("task_id").references(() => tasks.id, { onDelete: "set null" }),
    taskNumber: text("task_number"),
    taskName: text("task_name").notNull(),
    status: text("status"),
    projectId: uuid("project_id"),
    executorEmployeeId: uuid("executor_employee_id").references(() => employees.id, {
      onDelete: "set null",
    }),
    responsibleEmployeeId: uuid("responsible_employee_id").references(() => employees.id, {
      onDelete: "set null",
    }),
    spentMinutes: minutesColumn("spent_minutes").notNull(),
    planMinutes: minutesColumn("plan_minutes").notNull(),
    factMinutes: minutesColumn("fact_minutes").notNull(),
    comment: text("comment"),
  },
  (table) => [
    uniqueIndex("ux_daily_report_lines").on(table.tenantId, table.reportId, table.lineNumber),
  ],
);

export const workSchedules = pgTable(
  "work_schedules",
  {
    ...baseColumns(),
    ...softDeleteColumns(),
    employeeId: uuid("employee_id")
      .notNull()
      .references(() => employees.id, { onDelete: "cascade" }),
    periodMonth: text("period_month").notNull(),
    sourceNumber: text("source_number"),
    sourceKey: text("source_key").notNull(),
  },
  (table) => [
    uniqueIndex("ux_work_schedules_source_key").on(
      table.tenantId,
      table.employeeId,
      table.sourceKey,
    ),
    index("ix_work_schedules_employee_month").on(
      table.tenantId,
      table.employeeId,
      table.periodMonth,
    ),
  ],
);

export const workScheduleDays = pgTable(
  "work_schedule_days",
  {
    ...baseColumns(),
    scheduleId: uuid("schedule_id")
      .notNull()
      .references(() => workSchedules.id, { onDelete: "cascade" }),
    workDate: dateColumn("work_date").notNull(),
    plannedArrival: text("planned_arrival").notNull(),
    plannedDeparture: text("planned_departure").notNull(),
    actualArrival: text("actual_arrival"),
    actualDeparture: text("actual_departure"),
    presenceType: text("presence_type"),
    comment: text("comment"),
  },
  (table) => [
    uniqueIndex("ux_work_schedule_days").on(table.tenantId, table.scheduleId, table.workDate),
    index("ix_work_schedule_days_date").on(table.tenantId, table.workDate),
    enumCheck("work_schedule_days", table.presenceType, SCHEDULE_PRESENCE_TYPES),
  ],
);

export const dailyWorkTime = pgTable(
  "daily_work_time",
  {
    ...baseColumns(),
    employeeId: uuid("employee_id")
      .notNull()
      .references(() => employees.id, { onDelete: "cascade" }),
    workDate: dateColumn("work_date").notNull(),
    plannedArrival: text("planned_arrival").notNull(),
    plannedDeparture: text("planned_departure").notNull(),
    recorderId: text("recorder_id").notNull(),
    sourceKey: text("source_key").notNull(),
    recordedByActorId: uuid("recorded_by_actor_id").notNull(),
  },
  (table) => [
    uniqueIndex("ux_daily_work_time_employee_day").on(
      table.tenantId,
      table.employeeId,
      table.workDate,
    ),
    index("ix_daily_work_time_tenant_day").on(table.tenantId, table.workDate),
  ],
);

export const dailyAttendance = pgTable(
  "daily_attendance",
  {
    ...baseColumns(),
    employeeId: uuid("employee_id")
      .notNull()
      .references(() => employees.id, { onDelete: "cascade" }),
    workDate: dateColumn("work_date").notNull(),
    recorderId: text("recorder_id").notNull(),
    sourceKey: text("source_key").notNull(),
    recordedByActorId: uuid("recorded_by_actor_id").notNull(),
    summary: jsonb("summary").notNull(),
  },
  (table) => [
    uniqueIndex("ux_daily_attendance_employee_day").on(
      table.tenantId,
      table.employeeId,
      table.workDate,
    ),
    index("ix_daily_attendance_tenant_day").on(table.tenantId, table.workDate),
  ],
);

export const presenceEvents = pgTable(
  "presence_events",
  {
    ...baseColumns(),
    attendanceId: uuid("attendance_id")
      .notNull()
      .references(() => dailyAttendance.id, { onDelete: "cascade" }),
    at: instantColumn("at").notNull(),
    presenceType: text("presence_type").notNull(),
    presencePlaceId: text("presence_place_id").notNull(),
  },
  (table) => [
    uniqueIndex("ux_presence_events").on(
      table.tenantId,
      table.attendanceId,
      table.at,
      table.presenceType,
      table.presencePlaceId,
    ),
    index("ix_presence_events_at").on(table.tenantId, table.at),
    enumCheck("presence_events", table.presenceType, PRESENCE_EVENT_TYPES),
  ],
);

export const productionCalendarDays = pgTable(
  "production_calendar_days",
  {
    ...baseColumns(),
    calendarDate: dateColumn("calendar_date").notNull(),
    dayType: text("day_type").notNull(),
    workingDay: booleanColumn("working_day").notNull(),
    week: text("week").notNull(),
    month: integerColumn("month").notNull(),
    quarter: integerColumn("quarter").notNull(),
    year: integerColumn("year").notNull(),
    sourceKey: text("source_key"),
  },
  (table) => [
    uniqueIndex("ux_production_calendar_days_date").on(table.tenantId, table.calendarDate),
    index("ix_production_calendar_days_year").on(table.tenantId, table.year, table.month),
    enumCheck("production_calendar_days", table.dayType, PRODUCTION_DAY_TYPES),
  ],
);

/**
 * M-026 workload snapshots are a separate projection from raw work entries (parity rule 4).
 * The exact 5-decimal workload keeps its canonical decimal text so no scale is lost; the weighted
 * units and minute totals stay exact bigints. `fact_minutes` is reserved for the fact projection and
 * stays null until a domain port supplies it.
 */
export const workloadSnapshots = pgTable(
  "workload_snapshots",
  {
    ...baseColumns(),
    employeeId: uuid("employee_id")
      .notNull()
      .references(() => employees.id, { onDelete: "cascade" }),
    periodStart: instantColumn("period_start").notNull(),
    periodEnd: instantColumn("period_end").notNull(),
    workload: text("workload").notNull(),
    weightedUnits: countColumn("weighted_units").notNull(),
    plannedMinutes: minutesColumn("planned_minutes").notNull(),
    factMinutes: minutesColumn("fact_minutes"),
    closedTaskCount: countColumn("closed_task_count").notNull(),
    calculatedAt: instantColumn("calculated_at").notNull(),
  },
  (table) => [
    uniqueIndex("ux_workload_snapshots_natural_key").on(
      table.tenantId,
      table.employeeId,
      table.periodStart,
      table.periodEnd,
    ),
    index("ix_workload_snapshots_employee_period").on(
      table.tenantId,
      table.employeeId,
      table.periodStart,
    ),
  ],
);

/** Record kinds of the M-027 attendance history register; mirrors the domain union. */
export const ATTENDANCE_HISTORY_RECORD_KINDS = Object.freeze([
  "work-schedule",
  "daily-work-time",
  "daily-attendance",
] as const);

/** Write operations recorded by the M-027 attendance history register; mirrors the domain union. */
export const ATTENDANCE_HISTORY_OPERATIONS = Object.freeze([
  "create",
  "update",
  "soft-delete",
  "upsert",
] as const);

/**
 * Append-only attendance/schedule history. `record_id` is polymorphic across work_schedules,
 * daily_work_time and daily_attendance, so it is indexed but not a foreign key; `business_date`
 * stays null for a month-long work-schedule snapshot and carries the business day otherwise.
 */
export const attendanceHistoryEntries = pgTable(
  "attendance_history_entries",
  {
    ...baseColumns(),
    employeeId: uuid("employee_id")
      .notNull()
      .references(() => employees.id, { onDelete: "cascade" }),
    recordKind: text("record_kind").notNull(),
    recordId: uuid("record_id").notNull(),
    businessDate: dateColumn("business_date"),
    sequence: countColumn("sequence").notNull(),
    operation: text("operation").notNull(),
    payload: jsonColumn("payload").notNull(),
    recorderId: uuid("recorder_id").notNull(),
    occurredAt: instantColumn("occurred_at").notNull(),
  },
  (table) => [
    uniqueIndex("ux_attendance_history_entries_sequence").on(
      table.tenantId,
      table.recordKind,
      table.recordId,
      table.sequence,
    ),
    index("ix_attendance_history_entries_employee_date").on(
      table.tenantId,
      table.employeeId,
      table.businessDate,
    ),
    enumCheck("attendance_history_entries", table.recordKind, ATTENDANCE_HISTORY_RECORD_KINDS),
    enumCheck("attendance_history_entries", table.operation, ATTENDANCE_HISTORY_OPERATIONS),
  ],
);
