// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Build the deterministic time, attendance, leave, billing, payroll, ledger, collaboration and platform slices.
// SCOPE: Releases/assignments, leave requests and signed movements, schedules/attendance/calendar, work entries and daily
//        reports, LUVr timesheets with dated rates, payslips reconciled to line sums, ledger postings with reversals,
//        comments, notifications and job definitions/runs seeded from M-055 constants.
//        Pure: no clock, no database, no logging.
// DEPENDS: seed/dataset (refs and table builder), seed/random, @sup/domain/billing, @sup/domain/payroll, @sup/data/ledger,
//          M-055 JOB_RUN_STATES/DUMP_JOB_DEFINITIONS.
// LINKS: docs/modules/M-064.xml; docs/verification/V-M-064.xml
// END_MODULE_CONTRACT

// START_MODULE_MAP
// seedReleases -> releases, release assignments and move history
// seedLeave -> leave requests plus signed leave/reversal movements (balances derivable)
// seedSchedules/seedCalendar/seedAttendance -> business calendar, schedules, attendance and presence events
// seedTimeTracking -> 24 months of work entries with daily reports and report lines
// seedTimesheets -> monthly LUVr timesheets, dated rate snapshots and cloud lines
// seedPayslips -> 24 months of payslips reconciled to line sums
// seedLedger -> ledger registers and postings whose reversals net to zero
// seedCollaboration/seedPlatform -> internal/client comments, notifications, job definitions and runs
// END_MODULE_MAP

import { LEDGER_REGISTERS, LEDGER_REGISTER_NAMES } from "@sup/data/ledger";
import { TIMESHEET_LINE_GROUPS, TIMESHEET_STATUSES } from "@sup/domain/billing";
import { PARTICIPATION_TYPES, PAYSLIP_STATUSES } from "@sup/domain/payroll";
import { DUMP_JOB_DEFINITIONS, JOB_RUN_STATES } from "../../../../apps/api/src/jobs/index";
import type { SeedCell, SeedRow } from "./contract";
import { rowsFor, type SeedBuilder } from "./dataset";
import {
  addCents,
  addDays,
  addMinutesToInstant,
  businessDaysBetween,
  centsToMoney,
  daysInMonth,
  instantAt,
  isPublicHoliday,
  isWeekend,
  isoWeek,
  moneyToCents,
  monthEnd,
  monthStart,
  negateMoney,
  padNumber,
  quarterOf,
  rateAmount,
} from "./random";

type TimeSheetStatus = (typeof TIMESHEET_STATUSES)[number];
type PayslipStatus = (typeof PAYSLIP_STATUSES)[number];
type TimeSheetLineGroup = (typeof TIMESHEET_LINE_GROUPS)[number];
type ParticipationType = (typeof PARTICIPATION_TYPES)[number];

const TS_STATUSES = TIMESHEET_STATUSES as readonly [
  TimeSheetStatus, TimeSheetStatus, TimeSheetStatus, TimeSheetStatus, TimeSheetStatus, TimeSheetStatus,
];
const PS_STATUSES = PAYSLIP_STATUSES as readonly [
  PayslipStatus, PayslipStatus, PayslipStatus, PayslipStatus, PayslipStatus,
];
const LINE_GROUPS = TIMESHEET_LINE_GROUPS as readonly [
  TimeSheetLineGroup, TimeSheetLineGroup, TimeSheetLineGroup, TimeSheetLineGroup, TimeSheetLineGroup, TimeSheetLineGroup,
];
const PARTICIPATIONS = PARTICIPATION_TYPES as readonly [
  ParticipationType, ParticipationType, ParticipationType, ParticipationType,
];

const POSTED_TIMESHEET_STATUSES: readonly TimeSheetStatus[] = Object.freeze([
  TS_STATUSES[3],
  TS_STATUSES[4],
  TS_STATUSES[5],
]);
const POSTED_PAYSLIP_STATUSES: readonly PayslipStatus[] = Object.freeze([
  PS_STATUSES[2],
  PS_STATUSES[3],
  PS_STATUSES[4],
]);

export function hoursOf(minutes: number): string {
  return centsToMoney((BigInt(minutes) * 100n + 30n) / 60n);
}

function stamp(_builder: SeedBuilder, date: string, hour = 9): { created_at: string; updated_at: string } {
  const value = instantAt(date, hour, 30);
  return { created_at: value, updated_at: value };
}

// ---------------------------------------------------------------------------
// Releases
// ---------------------------------------------------------------------------

export function seedReleases(builder: SeedBuilder): void {
  const { profile } = builder;
  const tenant = builder.mainTenantId;
  const releaseClients = builder.clients.slice(0, 6);
  const releaseRows: Readonly<Record<string, SeedCell | undefined>>[] = [];
  const assignmentRows: Readonly<Record<string, SeedCell | undefined>>[] = [];
  const historyRows: Readonly<Record<string, SeedCell | undefined>>[] = [];

  for (let index = 0; index < profile.releases; index += 1) {
    const client = releaseClients[index % releaseClients.length];
    if (client === undefined) {
      break;
    }
    const status = (["Планируется", "Аналитика", "ВРаботе", "ВИнтегральномТестировании", "НаРабочей"] as const)[index % 5] ?? "Планируется";
    const id = builder.uuid("releases", index);
    const plannedDate = addDays("2025-01-15", index * 25);
    const posted = status === "НаРабочей";
    builder.releases.push(
      Object.freeze({ id, index, clientIndex: client.index, clientId: client.id, systemId: client.systemId, status }),
    );
    releaseRows.push({
      id,
      tenant_id: tenant,
      ...stamp(builder, plannedDate),
      human_number: `РЛ-${padNumber(index + 1, 3)}`,
      client_id: client.id,
      system_id: client.systemId,
      database_id: builder.databases.find((entry) => entry.clientId === client.id)?.id ?? null,
      release_manager_employee_id: builder.employees[index % builder.employees.length]?.id ?? null,
      name: `Релиз 2025.${padNumber(index + 1, 2)}`,
      description: "Демонстрационный релиз",
      status,
      status_planned_at: instantAt(plannedDate, 9, 0),
      status_analytics_at: status === "Планируется" ? null : instantAt(addDays(plannedDate, 5), 10, 0),
      status_in_work_at: status === "Планируется" || status === "Аналитика" ? null : instantAt(addDays(plannedDate, 10), 11, 0),
      status_integration_testing_at: status === "ВИнтегральномТестировании" || status === "НаРабочей" ? instantAt(addDays(plannedDate, 15), 12, 0) : null,
      status_production_at: posted ? instantAt(addDays(plannedDate, 20), 13, 0) : null,
      planned_at: instantAt(plannedDate, 9, 0),
      actual_at: posted ? instantAt(addDays(plannedDate, 20), 13, 0) : null,
      posted,
      posted_at: posted ? instantAt(addDays(plannedDate, 20), 14, 0) : null,
      source_code: `REL-${padNumber(index + 1, 3)}`,
      created_by: builder.employees[1]?.id ?? null,
      updated_by: builder.employees[2]?.id ?? null,
    });
  }

  const assignable = builder.tasks.filter((task) => releaseClients.some((client) => client.index === task.clientIndex));
  const used = new Set<string>();
  for (const release of builder.releases) {
    let assigned = 0;
    for (const task of assignable) {
      if (assigned >= 10) {
        break;
      }
      if (task.clientIndex !== release.clientIndex || used.has(task.id)) {
        continue;
      }
      used.add(task.id);
      assigned += 1;
      assignmentRows.push({
        id: builder.uuid("release_assignments", task.id),
        tenant_id: tenant,
        ...stamp(builder, task.date),
        basis_kind: "task",
        basis_id: task.id,
        client_id: release.clientId,
        system_id: release.systemId,
        release_id: release.id,
        assigned_at: instantAt(addDays(task.date, 20), 16, 0),
        assigned_by: task.responsibleId,
      });
    }
  }

  for (let index = 0; index < Math.min(15, assignmentRows.length); index += 1) {
    const assignment = assignmentRows[index];
    const basisId = assignment?.["basis_id"];
    const fromRelease = assignment?.["release_id"];
    if (typeof basisId !== "string" || typeof fromRelease !== "string") {
      continue;
    }
    const target = builder.releases.find(
      (release) => release.id !== fromRelease && release.clientIndex === builder.releases.find((entry) => entry.id === fromRelease)?.clientIndex,
    );
    if (target === undefined) {
      continue;
    }
    historyRows.push({
      id: builder.uuid("release_assignment_history", index),
      tenant_id: tenant,
      ...stamp(builder, "2025-06-01"),
      basis_kind: "task",
      basis_id: basisId,
      from_release_id: fromRelease,
      to_release_id: target.id,
      moved_at: instantAt(addDays("2025-06-01", index), 12, 0),
      moved_by: builder.employees[1]?.id ?? null,
      note: "Перенос между релизами",
    });
  }

  builder.addTable(
    "releases",
    ["id", "tenant_id", "created_at", "updated_at", "human_number", "client_id", "system_id", "database_id", "release_manager_employee_id", "name", "description", "status", "status_planned_at", "status_analytics_at", "status_in_work_at", "status_integration_testing_at", "status_production_at", "planned_at", "actual_at", "posted", "posted_at", "source_code", "created_by", "updated_by"],
    [],
    rowsFor(["id", "tenant_id", "created_at", "updated_at", "human_number", "client_id", "system_id", "database_id", "release_manager_employee_id", "name", "description", "status", "status_planned_at", "status_analytics_at", "status_in_work_at", "status_integration_testing_at", "status_production_at", "planned_at", "actual_at", "posted", "posted_at", "source_code", "created_by", "updated_by"], releaseRows),
  );
  builder.addTable(
    "release_assignments",
    ["id", "tenant_id", "created_at", "updated_at", "basis_kind", "basis_id", "client_id", "system_id", "release_id", "assigned_at", "assigned_by"],
    [],
    rowsFor(["id", "tenant_id", "created_at", "updated_at", "basis_kind", "basis_id", "client_id", "system_id", "release_id", "assigned_at", "assigned_by"], assignmentRows),
  );
  builder.addTable(
    "release_assignment_history",
    ["id", "tenant_id", "created_at", "updated_at", "basis_kind", "basis_id", "from_release_id", "to_release_id", "moved_at", "moved_by", "note"],
    [],
    rowsFor(["id", "tenant_id", "created_at", "updated_at", "basis_kind", "basis_id", "from_release_id", "to_release_id", "moved_at", "moved_by", "note"], historyRows),
  );
}

// ---------------------------------------------------------------------------
// Leave
// ---------------------------------------------------------------------------

export function seedLeave(builder: SeedBuilder): void {
  const tenant = builder.mainTenantId;
  const stream = builder.stream("leave");
  const requestRows: Readonly<Record<string, SeedCell | undefined>>[] = [];
  const movementRows: Readonly<Record<string, SeedCell | undefined>>[] = [];
  const statusPlan = Object.freeze([
    ...Array.from({ length: 14 }, () => "approved"),
    ...Array.from({ length: 8 }, () => "approval"),
    ...Array.from({ length: 8 }, () => "draft"),
    ...Array.from({ length: 6 }, () => "rejected"),
    ...Array.from({ length: 4 }, () => "revoked"),
  ]);
  const activeEmployees = builder.employees.filter((employee) => employee.active);
  const leaveKinds = Object.freeze(["Оплачиваемый", "Неоплачиваемый"] as const);

  let movementIndex = 0;
  for (let index = 0; index < 40; index += 1) {
    const employee = activeEmployees[index % activeEmployees.length];
    if (employee === undefined) {
      break;
    }
    const status = statusPlan[index % statusPlan.length] ?? "draft";
    const start = addDays("2024-02-05", index * 19 + (index % 5));
    const span = 3 + (index % 12);
    const end = addDays(start, span - 1);
    const businessDays = businessDaysBetween(start, end);
    const days = businessDays.length > 0 ? businessDays.length : 1;
    const kind = leaveKinds[index % leaveKinds.length] ?? "Оплачиваемый";
    const accepted = status === "approved" || status === "revoked" ? days : 0;
    const approver = builder.employees[(employee.index + 1) % builder.employees.length];
    const requestId = builder.uuid("leave_requests", index);
    requestRows.push({
      id: requestId,
      tenant_id: tenant,
      ...stamp(builder, start),
      human_number: `ОТ-${padNumber(index + 1, 4)}`,
      employee_id: employee.id,
      author_id: employee.id,
      approver_id: approver?.id ?? null,
      leave_kind: kind,
      start_date: start,
      end_date: end,
      days: `${days.toFixed(2)}`,
      status,
      reason: stream.pick(index, ["Ежегодный отпуск", "Отпуск за свой счёт", "Семейные обстоятельства"]),
      accepted_days: `${accepted.toFixed(2)}`,
      source_key: `leave-${padNumber(index + 1, 4)}`,
    });

    if (status === "approved" || status === "revoked") {
      const payable = kind === "Оплачиваемый" ? days : 0;
      const leaveMovementId = builder.uuid("leave_movements", `leave-${index}`);
      movementRows.push({
        id: leaveMovementId,
        tenant_id: tenant,
        ...stamp(builder, start),
        employee_id: employee.id,
        request_id: requestId,
        kind: "leave",
        period: start,
        days: `${days.toFixed(2)}`,
        payable_days: `${payable.toFixed(2)}`,
        reversal_of_id: null,
        recorder_id: "demo-seed",
        recorded_at: instantAt(start, 10, 0),
      });
      movementIndex += 1;
      if (status === "revoked") {
        movementRows.push({
          id: builder.uuid("leave_movements", `reversal-${index}`),
          tenant_id: tenant,
          ...stamp(builder, addDays(end, 3)),
          employee_id: employee.id,
          request_id: requestId,
          kind: "reversal",
          period: end,
          days: `${(-days).toFixed(2)}`,
          payable_days: `${(-payable).toFixed(2)}`,
          reversal_of_id: leaveMovementId,
          recorder_id: "demo-seed",
          recorded_at: instantAt(addDays(end, 3), 10, 0),
        });
        movementIndex += 1;
      }
      const bucket = builder.approvedLeaveDays.get(employee.id) ?? new Set<string>();
      for (const day of businessDays) {
        bucket.add(day);
      }
      builder.approvedLeaveDays.set(employee.id, bucket);
      builder.approvedLeaveRequests.push({ employeeId: employee.id, start, end });
    }
  }

  builder.addTable(
    "leave_requests",
    ["id", "tenant_id", "created_at", "updated_at", "human_number", "employee_id", "author_id", "approver_id", "leave_kind", "start_date", "end_date", "days", "status", "reason", "accepted_days", "source_key"],
    [],
    rowsFor(["id", "tenant_id", "created_at", "updated_at", "human_number", "employee_id", "author_id", "approver_id", "leave_kind", "start_date", "end_date", "days", "status", "reason", "accepted_days", "source_key"], requestRows),
  );
  builder.addTable(
    "leave_movements",
    ["id", "tenant_id", "created_at", "updated_at", "employee_id", "request_id", "kind", "period", "days", "payable_days", "reversal_of_id", "recorder_id", "recorded_at"],
    [],
    rowsFor(["id", "tenant_id", "created_at", "updated_at", "employee_id", "request_id", "kind", "period", "days", "payable_days", "reversal_of_id", "recorder_id", "recorded_at"], movementRows),
  );
}

// ---------------------------------------------------------------------------
// Calendar, schedules, attendance
// ---------------------------------------------------------------------------

export function seedCalendar(builder: SeedBuilder): void {
  const tenant = builder.mainTenantId;
  const rows: Readonly<Record<string, SeedCell | undefined>>[] = [];
  let index = 0;
  for (let cursor = builder.windowStart; cursor < builder.windowEnd; cursor = addDays(cursor, 1)) {
    const weekend = isWeekend(cursor);
    const holiday = isPublicHoliday(cursor);
    const nextIsHoliday = isPublicHoliday(addDays(cursor, 1));
    const dayType = holiday
      ? "Праздник"
      : weekend
        ? (new Date(cursor).getUTCDay() === 6 ? "Суббота" : "Воскресенье")
        : nextIsHoliday
          ? "Предпраздничный"
          : "Рабочий";
    rows.push({
      id: builder.uuid("production_calendar_days", cursor),
      tenant_id: tenant,
      ...stamp(builder, cursor),
      calendar_date: cursor,
      day_type: dayType,
      working_day: !weekend && !holiday,
      week: isoWeek(cursor),
      month: Number(cursor.slice(5, 7)),
      quarter: quarterOf(cursor),
      year: Number(cursor.slice(0, 4)),
      source_key: `pc-${cursor}`,
    });
    index += 1;
  }
  builder.addTable(
    "production_calendar_days",
    ["id", "tenant_id", "created_at", "updated_at", "calendar_date", "day_type", "working_day", "week", "month", "quarter", "year", "source_key"],
    [],
    rowsFor(["id", "tenant_id", "created_at", "updated_at", "calendar_date", "day_type", "working_day", "week", "month", "quarter", "year", "source_key"], rows),
  );
  void index;
}

export function seedSchedules(builder: SeedBuilder): void {
  const tenant = builder.mainTenantId;
  const scheduleRows: Readonly<Record<string, SeedCell | undefined>>[] = [];
  const dayRows: Readonly<Record<string, SeedCell | undefined>>[] = [];

  for (const employee of builder.employees) {
    const leaveDays = builder.approvedLeaveDays.get(employee.id) ?? new Set<string>();
    for (const month of builder.months) {
      const scheduleId = builder.uuid("work_schedules", `${employee.index}-${month}`);
      scheduleRows.push({
        id: scheduleId,
        tenant_id: tenant,
        ...stamp(builder, monthStart(month)),
        employee_id: employee.id,
        period_month: month,
        source_number: `ГР-${month}-${padNumber(employee.index + 1, 2)}`,
        source_key: `ws-${padNumber(employee.index + 1, 2)}-${month}`,
      });
      const dayCount = daysInMonth(month);
      for (let day = 1; day <= dayCount; day += 1) {
        const date = `${month}-${padNumber(day, 2)}`;
        const working = !isWeekend(date) && !isPublicHoliday(date);
        const onLeave = leaveDays.has(date);
        dayRows.push({
          id: builder.uuid("work_schedule_days", `${employee.index}-${date}`),
          tenant_id: tenant,
          ...stamp(builder, date),
          schedule_id: scheduleId,
          work_date: date,
          planned_arrival: working ? "09:00" : "00:00",
          planned_departure: working ? "18:00" : "00:00",
          actual_arrival: working && month >= "2025-10" ? "09:05" : null,
          actual_departure: working && month >= "2025-10" ? "18:10" : null,
          presence_type: onLeave ? "Отпуск" : working && month >= "2025-10" && Number(date.slice(8, 10)) % 9 === 0 ? "Удаленно" : null,
          comment: null,
        });
      }
    }
  }

  builder.addTable(
    "work_schedules",
    ["id", "tenant_id", "created_at", "updated_at", "employee_id", "period_month", "source_number", "source_key"],
    [],
    rowsFor(["id", "tenant_id", "created_at", "updated_at", "employee_id", "period_month", "source_number", "source_key"], scheduleRows),
  );
  builder.addTable(
    "work_schedule_days",
    ["id", "tenant_id", "created_at", "updated_at", "schedule_id", "work_date", "planned_arrival", "planned_departure", "actual_arrival", "actual_departure", "presence_type", "comment"],
    [],
    rowsFor(["id", "tenant_id", "created_at", "updated_at", "schedule_id", "work_date", "planned_arrival", "planned_departure", "actual_arrival", "actual_departure", "presence_type", "comment"], dayRows),
  );
}

export function seedAttendance(builder: SeedBuilder): void {
  const tenant = builder.mainTenantId;
  const lastMonths = builder.months.slice(-3);
  const days = businessDaysBetween(monthStart(lastMonths[0] ?? "2025-10"), monthEnd(lastMonths[lastMonths.length - 1] ?? "2025-12"));
  const timeRows: Readonly<Record<string, SeedCell | undefined>>[] = [];
  const attendanceRows: Readonly<Record<string, SeedCell | undefined>>[] = [];
  const presenceRows: Readonly<Record<string, SeedCell | undefined>>[] = [];

  for (const employee of builder.employees) {
    for (const date of days) {
      const attendanceId = builder.uuid("daily_attendance", `${employee.index}-${date}`);
      timeRows.push({
        id: builder.uuid("daily_work_time", `${employee.index}-${date}`),
        tenant_id: tenant,
        ...stamp(builder, date),
        employee_id: employee.id,
        work_date: date,
        planned_arrival: "09:00",
        planned_departure: "18:00",
        recorder_id: "demo-seed",
        source_key: `dwt-${padNumber(employee.index + 1, 2)}-${date}`,
        recorded_by_actor_id: employee.userId,
      });
      const late = (employee.index + Number(date.slice(8, 10))) % 7 === 0;
      attendanceRows.push({
        id: attendanceId,
        tenant_id: tenant,
        ...stamp(builder, date),
        employee_id: employee.id,
        work_date: date,
        recorder_id: "demo-seed",
        source_key: `att-${padNumber(employee.index + 1, 2)}-${date}`,
        recorded_by_actor_id: employee.userId,
        summary: {
          arrival: late ? "09:20" : "09:00",
          departure: "18:00",
          workedMinutes: late ? 460 : 480,
          lateMinutes: late ? 20 : 0,
          presenceType: "Офис",
        },
      });
      presenceRows.push({
        id: builder.uuid("presence_events", `${employee.index}-${date}-in`),
        tenant_id: tenant,
        ...stamp(builder, date),
        attendance_id: attendanceId,
        at: instantAt(date, late ? 9 : 9, late ? 20 : 0),
        presence_type: "Вход",
        presence_place_id: "Офис",
      });
      presenceRows.push({
        id: builder.uuid("presence_events", `${employee.index}-${date}-out`),
        tenant_id: tenant,
        ...stamp(builder, date),
        attendance_id: attendanceId,
        at: instantAt(date, 18, 0),
        presence_type: "Выход",
        presence_place_id: "Офис",
      });
    }
  }

  builder.addTable(
    "daily_work_time",
    ["id", "tenant_id", "created_at", "updated_at", "employee_id", "work_date", "planned_arrival", "planned_departure", "recorder_id", "source_key", "recorded_by_actor_id"],
    [],
    rowsFor(["id", "tenant_id", "created_at", "updated_at", "employee_id", "work_date", "planned_arrival", "planned_departure", "recorder_id", "source_key", "recorded_by_actor_id"], timeRows),
  );
  builder.addTable(
    "daily_attendance",
    ["id", "tenant_id", "created_at", "updated_at", "employee_id", "work_date", "recorder_id", "source_key", "recorded_by_actor_id", "summary"],
    ["summary"],
    rowsFor(["id", "tenant_id", "created_at", "updated_at", "employee_id", "work_date", "recorder_id", "source_key", "recorded_by_actor_id", "summary"], attendanceRows),
  );
  builder.addTable(
    "presence_events",
    ["id", "tenant_id", "created_at", "updated_at", "attendance_id", "at", "presence_type", "presence_place_id"],
    [],
    rowsFor(["id", "tenant_id", "created_at", "updated_at", "attendance_id", "at", "presence_type", "presence_place_id"], presenceRows),
  );
}

// ---------------------------------------------------------------------------
// Work entries and daily reports
// ---------------------------------------------------------------------------

export function seedTimeTracking(builder: SeedBuilder): void {
  const { profile } = builder;
  const tenant = builder.mainTenantId;
  const stream = builder.stream("work_entries");
  const minuteChoices = Object.freeze([60, 120, 180, 240, 300, 360, 420, 480]);
  const tasksByEmployee = new Map<string, readonly { id: string; clientId: string; name: string; status: string; projectId: string; responsibleId: string; executorId: string; initiatorId: string | null }[]>();
  const allTasks = builder.tasks.map((task) => ({
    id: task.id,
    clientId: task.clientId,
    name: task.name,
    status: task.status,
    projectId: builder.projects[task.projectIndex]?.id ?? "",
    responsibleId: task.responsibleId,
    executorId: task.executorId,
    initiatorId: builder.clients[task.clientIndex]?.clientEmployeeIds[0] ?? null,
    authorId: task.authorId,
  }));
  for (const task of allTasks) {
    for (const employeeId of [task.executorId, task.responsibleId, task.authorId]) {
      const existing = tasksByEmployee.get(employeeId) ?? [];
      if (!existing.some((entry) => entry.id === task.id)) {
        tasksByEmployee.set(employeeId, Object.freeze([...existing, task]));
      }
    }
  }

  const workDays = businessDaysBetween(addDays(builder.windowStart, 0), addDays(builder.windowEnd, -1));
  const entryRows: Readonly<Record<string, SeedCell | undefined>>[] = [];
  const reportRows: Readonly<Record<string, SeedCell | undefined>>[] = [];
  const lineRows: Readonly<Record<string, SeedCell | undefined>>[] = [];
  const buckets = new Map<string, { employeeId: string; date: string; entries: { taskId: string; taskName: string; status: string; projectId: string; responsibleId: string; executorId: string; minutes: number; clientId: string; initiatorId: string | null }[] }>();
  let sequence = 0;

  for (const date of workDays) {
    for (const employee of builder.employees) {
      if (!employee.active && employee.dismissedDate !== null && date > employee.dismissedDate) {
        continue;
      }
      const index = sequence;
      const extra = stream.unit(index + 1) < 0.8;
      const count = extra ? 2 : 1;
      const employeeTasks = tasksByEmployee.get(employee.id) ?? [];
      const pool = employeeTasks.length > 0 ? employeeTasks : allTasks;
      for (let slot = 0; slot < count; slot += 1) {
        if (entryRows.length >= profile.workEntryTargetMax) {
          break;
        }
        const task = pool[(index * 3 + slot + 7) % Math.max(1, pool.length)];
        if (task === undefined) {
          continue;
        }
        const minutes = minuteChoices[(index + slot * 3) % minuteChoices.length] ?? 60;
        const startHour = 9 + slot * 3;
        const entryId = builder.uuid("work_entries", sequence);
        entryRows.push({
          id: entryId,
          tenant_id: tenant,
          ...stamp(builder, date),
          human_number: `РВ-${padNumber(sequence + 1, 6)}`,
          period: instantAt(date, startHour, 0),
          author_employee_id: employee.id,
          task_id: task.id,
          client_id: task.clientId,
          initiator_id: task.initiatorId,
          minutes,
          name: task.name,
          description: "Демонстрационная запись о работе",
          start_time: `${padNumber(startHour, 2)}:00`,
          end_time: `${padNumber(startHour + Math.floor(minutes / 60), 2)}:00`,
          hidden: false,
          source_identifier: `we-${padNumber(sequence + 1, 6)}`,
        });
        sequence += 1;
        const bucketKey = `${employee.id}|${date}`;
        const bucket = buckets.get(bucketKey) ?? {
          employeeId: employee.id,
          date,
          entries: [],
        };
        bucket.entries.push({
          taskId: task.id,
          taskName: task.name,
          status: task.status,
          projectId: task.projectId,
          responsibleId: task.responsibleId,
          executorId: task.executorId,
          minutes,
          clientId: task.clientId,
          initiatorId: task.initiatorId,
        });
        buckets.set(bucketKey, bucket);
      }
    }
    if (entryRows.length >= profile.workEntryTargetMax) {
      break;
    }
  }

  let reportIndex = 0;
  for (const bucket of buckets.values()) {
    const reportId = builder.uuid("daily_work_reports", `${bucket.employeeId}-${bucket.date}`);
    const spent = bucket.entries.reduce((total, entry) => total + entry.minutes, 0);
    reportRows.push({
      id: reportId,
      tenant_id: tenant,
      ...stamp(builder, bucket.date, 18),
      employee_id: bucket.employeeId,
      report_at: instantAt(bucket.date, 18, 0),
      number: `ДО-${bucket.date}-${padNumber(reportIndex + 1, 5)}`,
      line_count: bucket.entries.length,
      total_spent_minutes: spent,
      total_plan_minutes: bucket.entries.length * 480,
      total_fact_minutes: spent,
    });
    reportIndex += 1;
    bucket.entries.forEach((entry, lineIndex) => {
      lineRows.push({
        id: builder.uuid("daily_report_lines", `${reportId}-${lineIndex}`),
        tenant_id: tenant,
        ...stamp(builder, bucket.date, 18),
        report_id: reportId,
        line_number: lineIndex + 1,
        task_id: entry.taskId,
        task_number: null,
        task_name: entry.taskName,
        status: entry.status,
        project_id: entry.projectId,
        executor_employee_id: entry.executorId,
        responsible_employee_id: entry.responsibleId,
        spent_minutes: entry.minutes,
        plan_minutes: 480,
        fact_minutes: entry.minutes,
        comment: null,
      });
    });
  }

  builder.addTable(
    "work_entries",
    ["id", "tenant_id", "created_at", "updated_at", "human_number", "period", "author_employee_id", "task_id", "client_id", "initiator_id", "minutes", "name", "description", "start_time", "end_time", "hidden", "source_identifier"],
    [],
    rowsFor(["id", "tenant_id", "created_at", "updated_at", "human_number", "period", "author_employee_id", "task_id", "client_id", "initiator_id", "minutes", "name", "description", "start_time", "end_time", "hidden", "source_identifier"], entryRows),
  );
  builder.addTable(
    "daily_work_reports",
    ["id", "tenant_id", "created_at", "updated_at", "employee_id", "report_at", "number", "line_count", "total_spent_minutes", "total_plan_minutes", "total_fact_minutes"],
    [],
    rowsFor(["id", "tenant_id", "created_at", "updated_at", "employee_id", "report_at", "number", "line_count", "total_spent_minutes", "total_plan_minutes", "total_fact_minutes"], reportRows),
  );
  builder.addTable(
    "daily_report_lines",
    ["id", "tenant_id", "created_at", "updated_at", "report_id", "line_number", "task_id", "task_number", "task_name", "status", "project_id", "executor_employee_id", "responsible_employee_id", "spent_minutes", "plan_minutes", "fact_minutes", "comment"],
    [],
    rowsFor(["id", "tenant_id", "created_at", "updated_at", "report_id", "line_number", "task_id", "task_number", "task_name", "status", "project_id", "executor_employee_id", "responsible_employee_id", "spent_minutes", "plan_minutes", "fact_minutes", "comment"], lineRows),
  );
}

// ---------------------------------------------------------------------------
// Timesheets (LUVr)
// ---------------------------------------------------------------------------

function contractRate(builder: SeedBuilder, clientIndex: number, month: string): string {
  const contract = builder.contracts.find((entry) => entry.clientIndex === clientIndex);
  const base = contract?.rate ?? "2200.00";
  if (month >= "2025-07") {
    return centsToMoney((moneyToCents(base) * 112n) / 100n);
  }
  return base;
}

export function seedTimesheets(builder: SeedBuilder): void {
  const { profile } = builder;
  const tenant = builder.mainTenantId;
  const stream = builder.stream("timesheets");
  const sheetRows: Readonly<Record<string, SeedCell | undefined>>[] = [];
  const lineRows: Readonly<Record<string, SeedCell | undefined>>[] = [];
  const cloudRows: Readonly<Record<string, SeedCell | undefined>>[] = [];
  const snapshotRows: Readonly<Record<string, SeedCell | undefined>>[] = [];

  const clients = builder.clients.slice(0, profile.timesheetClients);
  const tasksByClient = new Map<number, readonly (typeof builder.tasks)[number][]>();
  for (const task of builder.tasks) {
    const existing = tasksByClient.get(task.clientIndex) ?? [];
    tasksByClient.set(task.clientIndex, Object.freeze([...existing, task]));
  }
  const rfcsByClient = new Map<number, readonly (typeof builder.rfcs)[number][]>();
  for (const rfc of builder.rfcs) {
    const existing = rfcsByClient.get(rfc.clientIndex) ?? [];
    rfcsByClient.set(rfc.clientIndex, Object.freeze([...existing, rfc]));
  }

  let sheetIndex = 0;
  for (const month of builder.timesheetMonths) {
    const monthBusinessDays = businessDaysBetween(monthStart(month), monthEnd(month)).length;
    for (let position = 0; position < clients.length; position += 1) {
      const client = clients[position];
      if (client === undefined) {
        continue;
      }
      const index = sheetIndex;
      sheetIndex += 1;
      const timesheetId = builder.uuid("timesheets", `${month}-${client.index}`);
      // Every LUVr that reaches the finance view is posted: the M-033 revenue projection reads the
      // document lines without a posting filter, so a draft document would contribute revenue that the
      // posted register cannot carry. The workflow status therefore stays inside the posted statuses.
      const status = POSTED_TIMESHEET_STATUSES[index % POSTED_TIMESHEET_STATUSES.length] ?? TS_STATUSES[3];
      const type = index % 11 === 0 ? "Коррекционный" : index % 13 === 0 ? "ДляАкта" : "Первичка";
      const posted = true;
      const rate = contractRate(builder, client.index, month);
      const clientTasks = tasksByClient.get(client.index) ?? [];
      const clientRfcs = rfcsByClient.get(client.index) ?? [];
      const lineCount = 4 + (index % 3);
      let earned = "0.00";
      let taskHours = "0.00";
      let rfcHours = "0.00";
      let totalHours = "0.00";
      let taskClientMinutes = 0;
      let taskBillingMinutes = 0;
      const projectId = clientTasks[0] === undefined ? null : builder.projects[clientTasks[0].projectIndex]?.id ?? null;

      for (let slot = 0; slot < lineCount; slot += 1) {
        const isRfcLine = slot === lineCount - 1 && clientRfcs.length > 0 && index % 2 === 0;
        const group: TimeSheetLineGroup = isRfcLine
          ? LINE_GROUPS[2]
          : slot % 4 === 3 ? LINE_GROUPS[4] : LINE_GROUPS[0];
        const clientMinutes = 60 * (1 + ((index + slot) % 8));
        const billingMinutes = group === LINE_GROUPS[4] ? 0 : clientMinutes;
        const task = clientTasks[(index + slot) % Math.max(1, clientTasks.length)];
        const rfc = clientRfcs[(index + slot) % Math.max(1, clientRfcs.length)];
        const amount = rateAmount(rate, billingMinutes);
        const hours = hoursOf(billingMinutes);
        earned = addCents(earned, amount);
        totalHours = addCents(totalHours, hours);
        if (isRfcLine) {
          rfcHours = addCents(rfcHours, hours);
        } else {
          taskHours = addCents(taskHours, hours);
        }
        taskClientMinutes += clientMinutes;
        taskBillingMinutes += billingMinutes;
        lineRows.push({
          id: builder.uuid("timesheet_lines", `${index}-${slot}`),
          tenant_id: tenant,
          ...stamp(builder, monthEnd(month), 18),
          timesheet_id: timesheetId,
          group,
          line_number: slot + 1,
          task_id: isRfcLine ? null : task?.id ?? null,
          rfc_id: isRfcLine ? rfc?.id ?? null : null,
          project_id: isRfcLine ? (rfc === undefined ? projectId : builder.projects[rfc.projectIndex]?.id ?? null) : projectId,
          responsible_id: isRfcLine ? rfc?.responsibleId ?? null : task?.responsibleId ?? null,
          initiator_id: client.clientEmployeeIds[0] ?? null,
          description: isRfcLine ? "Работы по заданию" : "Работы по задаче",
          description_for_time_sheet: "Демонстрационные работы",
          client_comment: null,
          internal_comment: null,
          billing_at: instantAt(monthEnd(month), 18, 0),
          client_minutes: clientMinutes,
          billing_minutes: billingMinutes,
          responsible_minutes: Math.max(0, clientMinutes - 60),
          executor_minutes: clientMinutes,
          rate,
          amount,
          hours,
          profit_percent: stream.unit(index * 7 + slot) < 0.5 ? "0.3500" : "0.4200",
        });
      }

      sheetRows.push({
        id: timesheetId,
        tenant_id: tenant,
        ...stamp(builder, monthEnd(month), 18),
        human_number: `ЛУ-${month.replace("-", "")}-${padNumber(client.index + 1, 2)}`,
        number: `ЛУ-${month.replace("-", "")}-${padNumber(client.index + 1, 2)}`,
        type,
        status,
        client_id: client.id,
        project_id: projectId,
        author_id: builder.employees[5]?.id ?? null,
        responsible_id: builder.projects.find((project) => project.clientIndex === client.index)?.responsibleId ?? null,
        name: `Лист учёта ${month} (демо ${padNumber(client.index + 1, 2)})`,
        account: null,
        incoming_order: null,
        period_start: instantAt(monthStart(month), 0, 0),
        period_end: instantAt(monthEnd(month), 23, 59),
        document_at: instantAt(monthEnd(month), 18, 0),
        approval_at: status === TS_STATUSES[0] ? null : instantAt(addDays(monthEnd(month), 2), 12, 0),
        invoice_at: status === TS_STATUSES[3] || status === TS_STATUSES[4] ? instantAt(addDays(monthEnd(month), 4), 12, 0) : null,
        payment_at: status === TS_STATUSES[4] ? instantAt(addDays(monthEnd(month), 10), 12, 0) : null,
        posted,
        posted_at: posted ? instantAt(addDays(monthEnd(month), 3), 9, 0) : null,
        rate,
        rate_effective_date: month >= "2025-07" ? "2025-07-01" : "2024-01-01",
        earned,
        invoiced: posted ? earned : "0.00",
        cloud_cost: "0.00",
        total_hours: totalHours,
        task_hours: taskHours,
        rfc_hours: rfcHours,
        non_billable_task_hours: "0.00",
        non_billable_project_task_hours: "0.00",
        non_billable_rfc_hours: "0.00",
        task_client_minutes: taskClientMinutes,
        task_billing_minutes: taskBillingMinutes,
        cloud_user_count: index % 5,
        billable_day_count: monthBusinessDays,
      });

      const clientUserId = client.userIds[0] ?? builder.uuid("identity_users", `cloud-${client.index}`);
      for (let slot = 0; slot < 2; slot += 1) {
        cloudRows.push({
          id: builder.uuid("timesheet_cloud_lines", `${index}-${slot}`),
          tenant_id: tenant,
          ...stamp(builder, monthEnd(month), 18),
          timesheet_id: timesheetId,
          line_number: slot + 1,
          user_id: clientUserId,
          start_at: instantAt(monthStart(month), 0, 0),
          end_at: instantAt(monthEnd(month), 23, 59),
          login: `cloud.demo.${padNumber(client.index + 1, 2)}`,
        });
      }
      snapshotRows.push({
        id: builder.uuid("billing_rate_snapshots", index),
        tenant_id: tenant,
        ...stamp(builder, monthEnd(month), 18),
        timesheet_id: timesheetId,
        client_id: client.id,
        contract_id: client.contractId,
        business_date: monthEnd(month),
        effective_date: month >= "2025-07" ? "2025-07-01" : "2024-01-01",
        rate,
        cloud_user_cost: "0.00",
        cloud_within_limit_cost: "0.00",
        cloud_over_limit_cost: "0.00",
        currency: "RUB",
      });
    }
  }

  builder.addTable(
    "timesheets",
    ["id", "tenant_id", "created_at", "updated_at", "human_number", "number", "type", "status", "client_id", "project_id", "author_id", "responsible_id", "name", "period_start", "period_end", "document_at", "approval_at", "invoice_at", "payment_at", "posted", "posted_at", "rate", "rate_effective_date", "earned", "invoiced", "cloud_cost", "total_hours", "task_hours", "rfc_hours", "non_billable_task_hours", "non_billable_project_task_hours", "non_billable_rfc_hours", "task_client_minutes", "task_billing_minutes", "cloud_user_count", "billable_day_count"],
    [],
    rowsFor(["id", "tenant_id", "created_at", "updated_at", "human_number", "number", "type", "status", "client_id", "project_id", "author_id", "responsible_id", "name", "period_start", "period_end", "document_at", "approval_at", "invoice_at", "payment_at", "posted", "posted_at", "rate", "rate_effective_date", "earned", "invoiced", "cloud_cost", "total_hours", "task_hours", "rfc_hours", "non_billable_task_hours", "non_billable_project_task_hours", "non_billable_rfc_hours", "task_client_minutes", "task_billing_minutes", "cloud_user_count", "billable_day_count"], sheetRows),
  );
  builder.addTable(
    "timesheet_lines",
    ["id", "tenant_id", "created_at", "updated_at", "timesheet_id", "group", "line_number", "task_id", "rfc_id", "project_id", "responsible_id", "initiator_id", "description", "description_for_time_sheet", "client_comment", "internal_comment", "billing_at", "client_minutes", "billing_minutes", "responsible_minutes", "executor_minutes", "rate", "amount", "hours", "profit_percent"],
    [],
    rowsFor(["id", "tenant_id", "created_at", "updated_at", "timesheet_id", "group", "line_number", "task_id", "rfc_id", "project_id", "responsible_id", "initiator_id", "description", "description_for_time_sheet", "client_comment", "internal_comment", "billing_at", "client_minutes", "billing_minutes", "responsible_minutes", "executor_minutes", "rate", "amount", "hours", "profit_percent"], lineRows),
  );
  builder.addTable(
    "timesheet_cloud_lines",
    ["id", "tenant_id", "created_at", "updated_at", "timesheet_id", "line_number", "user_id", "start_at", "end_at", "login"],
    [],
    rowsFor(["id", "tenant_id", "created_at", "updated_at", "timesheet_id", "line_number", "user_id", "start_at", "end_at", "login"], cloudRows),
  );
  builder.addTable(
    "billing_rate_snapshots",
    ["id", "tenant_id", "created_at", "updated_at", "timesheet_id", "client_id", "contract_id", "business_date", "effective_date", "rate", "cloud_user_cost", "cloud_within_limit_cost", "cloud_over_limit_cost", "currency"],
    [],
    rowsFor(["id", "tenant_id", "created_at", "updated_at", "timesheet_id", "client_id", "contract_id", "business_date", "effective_date", "rate", "cloud_user_cost", "cloud_within_limit_cost", "cloud_over_limit_cost", "currency"], snapshotRows),
  );
}

// ---------------------------------------------------------------------------
// Payslips
// ---------------------------------------------------------------------------

export function seedPayslips(builder: SeedBuilder): void {
  const tenant = builder.mainTenantId;
  const stream = builder.stream("payslips");
  const payslipRows: Readonly<Record<string, SeedCell | undefined>>[] = [];
  const lineRows: Readonly<Record<string, SeedCell | undefined>>[] = [];

  let index = 0;
  for (const month of builder.months) {
    for (const employee of builder.employees) {
      const current = index;
      index += 1;
      // Every payslip that the M-033 cost projection reads is posted; the projection has no posting
      // filter, so an unposted payslip would contribute cost that the РасчетныйЛист register cannot carry.
      const status = POSTED_PAYSLIP_STATUSES[current % POSTED_PAYSLIP_STATUSES.length] ?? PS_STATUSES[2];
      const posted = true;
      // Deliberate finance correction: every seventh payslip of the 2024 history is reversed. Its posting
      // plus reversal net to zero per register and the payslip is soft-deleted, so the document-based view
      // and the ledger agree on the un-reversed totals. The 2025 LUVr period stays intact: its full view
      // totals are the ones the reconciliation reports.
      const reversed = month < "2025-01" && current % 7 === 0;
      const payslipId = builder.uuid("payslips", `${employee.index}-${month}`);
      const rate = month >= "2025-07"
        ? centsToMoney((moneyToCents(employee.monthlyRate) * 112n) / 100n)
        : employee.monthlyRate;
      const rateCents = moneyToCents(rate);
      const bonusCoefficient = stream.unit(current) < 0.5 ? "0.2500" : "0.5000";
      const lineCount = 1 + (current % 2) + (current % 5 === 0 ? 1 : 0);
      const components = { responsible: "0.00", executor: "0.00", author: "0.00", curator: "0.00", rfc: "0.00", vacation: "0.00", partnership: "0.00" };
      let bonus = "0.00";
      let fixed = "0.00";
      let bonusMinutes = 0;
      let amount = "0.00";
      let totalMinutes = 0;

      for (let slot = 0; slot < lineCount; slot += 1) {
        const lineKind = slot === 0 ? "participation" : slot === 1 ? "rfc" : "vacation";
        const participationType = slot === 0 ? PARTICIPATIONS[current % PARTICIPATIONS.length] ?? PARTICIPATIONS[0] : null;
        const share = 60n - BigInt(slot) * 10n;
        const base = (rateCents * share) / 100n;
        const lineBonus = (base * BigInt(bonusCoefficient === "0.5000" ? 50 : 25)) / 100n;
        const fixedAllocation = slot === 0 ? (rateCents * 10n) / 100n : 0n;
        const lineAmount = centsToMoney(base + lineBonus + fixedAllocation);
        const minutes = 4_800 + ((current * 60 + slot * 30) % 4_000);
        const clientMinutes = Math.max(0, minutes - 60);
        totalMinutes += minutes;
        amount = addCents(amount, lineAmount);
        bonusMinutes += minutes;
        if (lineKind === "participation" && participationType !== null) {
          bonus = addCents(bonus, centsToMoney(lineBonus));
          fixed = addCents(fixed, centsToMoney(fixedAllocation));
          const key = participationType === "Ответственный"
            ? "responsible"
            : participationType === "Исполнитель"
              ? "executor"
              : participationType === "Автор"
                ? "author"
                : "curator";
          components[key] = addCents(components[key], centsToMoney(base));
        } else if (lineKind === "rfc") {
          components.rfc = addCents(components.rfc, lineAmount);
        } else {
          components.vacation = addCents(components.vacation, lineAmount);
        }
        lineRows.push({
          id: builder.uuid("payslip_lines", `${current}-${slot}`),
          tenant_id: tenant,
          ...stamp(builder, monthEnd(month), 19),
          payslip_id: payslipId,
          line_kind: lineKind,
          line_number: slot + 1,
          task_id: lineKind === "participation" ? builder.tasks[(current + slot) % builder.tasks.length]?.id ?? null : null,
          rfc_id: lineKind === "rfc" ? builder.rfcs[current % builder.rfcs.length]?.id ?? null : null,
          project_id: lineKind === "participation" ? builder.projects[current % builder.projects.length]?.id ?? null : null,
          client_id: lineKind === "participation" ? builder.clients[current % builder.clients.length]?.id ?? null : null,
          participation_type: participationType,
          minutes,
          client_minutes: clientMinutes,
          accepted_minutes: lineKind === "vacation" ? 0 : Math.max(0, clientMinutes - 120),
          rate,
          base_amount: centsToMoney(base),
          bonus_amount: centsToMoney(lineBonus),
          fixed_allocation: centsToMoney(fixedAllocation),
          amount: lineAmount,
          details: { demo: true, lineKind },
        });
      }

      payslipRows.push({
        id: payslipId,
        tenant_id: tenant,
        ...stamp(builder, monthEnd(month), 19),
        human_number: `РС-${month.replace("-", "")}-${padNumber(employee.index + 1, 2)}`,
        employee_id: employee.id,
        period_from: monthStart(month),
        period_to: monthEnd(month),
        document_at: instantAt(monthEnd(month), 19, 0),
        status,
        posted,
        posted_at: posted ? instantAt(addDays(monthEnd(month), 1), 10, 0) : null,
        is_deleted: reversed,
        source_key: `ps-${padNumber(employee.index + 1, 2)}-${month}`,
        rate,
        fixed_pay: fixed,
        bonus_coefficient: bonusCoefficient,
        bonus_client_minutes: bonusMinutes,
        amount,
        responsible: components.responsible,
        executor: components.executor,
        author: components.author,
        curator: components.curator,
        bonus,
        fixed,
        rfc: components.rfc,
        partnership: components.partnership,
        vacation_pay: components.vacation,
        fixed_allocation: fixed,
        line_total: amount,
      });
    }
  }

  builder.addTable(
    "payslips",
    ["id", "tenant_id", "created_at", "updated_at", "human_number", "employee_id", "period_from", "period_to", "document_at", "status", "posted", "posted_at", "is_deleted", "source_key", "rate", "fixed_pay", "bonus_coefficient", "bonus_client_minutes", "amount", "responsible", "executor", "author", "curator", "bonus", "fixed", "rfc", "partnership", "vacation_pay", "fixed_allocation", "line_total"],
    [],
    rowsFor(["id", "tenant_id", "created_at", "updated_at", "human_number", "employee_id", "period_from", "period_to", "document_at", "status", "posted", "posted_at", "is_deleted", "source_key", "rate", "fixed_pay", "bonus_coefficient", "bonus_client_minutes", "amount", "responsible", "executor", "author", "curator", "bonus", "fixed", "rfc", "partnership", "vacation_pay", "fixed_allocation", "line_total"], payslipRows),
  );
  builder.addTable(
    "payslip_lines",
    ["id", "tenant_id", "created_at", "updated_at", "payslip_id", "line_kind", "line_number", "task_id", "rfc_id", "project_id", "client_id", "participation_type", "minutes", "client_minutes", "accepted_minutes", "rate", "base_amount", "bonus_amount", "fixed_allocation", "amount", "details"],
    ["details"],
    rowsFor(["id", "tenant_id", "created_at", "updated_at", "payslip_id", "line_kind", "line_number", "task_id", "rfc_id", "project_id", "client_id", "participation_type", "minutes", "client_minutes", "accepted_minutes", "rate", "base_amount", "bonus_amount", "fixed_allocation", "amount", "details"], lineRows),
  );
}

// ---------------------------------------------------------------------------
// Ledger
// ---------------------------------------------------------------------------

interface LedgerDimensionDraft {
  readonly name: string;
  readonly type: string;
  readonly id: string | null;
}

interface LedgerMovementDraft {
  readonly naturalKey: string;
  readonly register: string;
  readonly recorderKind: string;
  readonly recorderId: string;
  readonly lineNumber: number;
  readonly period: string;
  readonly dimensions: readonly LedgerDimensionDraft[];
  readonly resources: Readonly<Record<string, string>>;
  readonly recordedAt: string;
  /** True when the whole recorder is corrected: every register posting gets a compensating row. */
  readonly fullyReversed: boolean;
}

function serializeDimensions(dimensions: readonly LedgerDimensionDraft[]): string {
  return dimensions.map((dimension) => `${dimension.name}=${dimension.type}:${dimension.id ?? ""}`).join(",");
}

function centsOf(value: string): bigint {
  return moneyToCents(value);
}

function addAmounts(...values: readonly string[]): string {
  return addCents(...values);
}

function subtractAmounts(left: string, right: string): string {
  return addCents(left, negateMoney(right));
}

function negateResources(resources: Readonly<Record<string, string>>): Readonly<Record<string, string>> {
  const negated: Record<string, string> = {};
  for (const [name, value] of Object.entries(resources)) {
    negated[name] = negateMoney(value);
  }
  return negated;
}

export function seedLedger(builder: SeedBuilder): void {
  const tenant = builder.mainTenantId;
  const registerRows: Readonly<Record<string, SeedCell | undefined>>[] = [];

  for (const name of LEDGER_REGISTER_NAMES) {
    const definition = LEDGER_REGISTERS[name];
    registerRows.push({
      id: builder.uuid("ledger_registers", name),
      tenant_id: tenant,
      ...stamp(builder, "2024-01-01"),
      code: definition.name,
      kind: definition.kind,
      write_mode: definition.writeMode,
      period_kind: "period",
      source_uuid: definition.sourceUuid,
      definition: {
        name: definition.name,
        sourceUuid: definition.sourceUuid,
        kind: definition.kind,
        writeMode: definition.writeMode,
        recorders: definition.recorders,
        dimensions: definition.dimensions,
        resources: definition.resources,
        attributes: definition.attributes,
      },
    });
  }

  const tableRows = (table: string): readonly Readonly<Record<string, SeedCell>>[] =>
    builder.tables.find((entry) => entry.table === table)?.rows ?? [];
  const linesBy = (table: string, key: string): Map<string, readonly Readonly<Record<string, SeedCell>>[]> => {
    const grouped = new Map<string, Readonly<Record<string, SeedCell>>[]>();
    for (const row of tableRows(table)) {
      const id = String(row[key]);
      const bucket = grouped.get(id) ?? [];
      bucket.push(row);
      grouped.set(id, bucket);
    }
    return grouped;
  };

  const timesheets = tableRows("timesheets");
  const timesheetLinesBySheet = linesBy("timesheet_lines", "timesheet_id");
  const payslips = tableRows("payslips");
  const payslipLinesBySlip = linesBy("payslip_lines", "payslip_id");

  const movements: LedgerMovementDraft[] = [];
  const addPosting = (draft: LedgerMovementDraft): void => {
    movements.push(Object.freeze(draft));
  };

  // -------------------------------------------------------------------------
  // LUVr -> ПотериПоЛУВР / ПотериПоЛУВРДетали / conditional ОплатаПоRFC
  // -------------------------------------------------------------------------
  let timesheetIndex = 0;
  for (const row of timesheets) {
    const timesheetId = String(row["id"]);
    const clientId = String(row["client_id"]);
    const projectId = typeof row["project_id"] === "string" ? row["project_id"] : null;
    const period = String(row["document_at"]);
    const recordedAt = typeof row["posted_at"] === "string" ? row["posted_at"] : period;
    const fullyReversed = row["is_deleted"] === true;
    const lines = timesheetLinesBySheet.get(timesheetId) ?? [];
    const dimensions = (subProjectId: string | null): readonly LedgerDimensionDraft[] => [
      { name: "Клиент", type: "catalog:Контрагенты", id: clientId },
      { name: "Проект", type: "document:Проект", id: projectId },
      { name: "Подпроект", type: "document:Задание", id: subProjectId },
    ];

    // The M-033 revenue projection filters `timesheet_lines.task_id IS NOT NULL`, so only task-linked
    // lines are recognised as LUVr revenue. The header keeps exactly that amount and its detail rows
    // reproduce the same total (the first group absorbs the rounding difference like the dump does).
    let invoiced = "0.00";
    let earned = "0.00";
    const detailGroups = new Map<string, { subProjectId: string; invoiced: string; earned: string }>();
    const rfcLines: { rfcId: string; projectId: string | null; amount: string; labor: string }[] = [];
    for (const line of lines) {
      const taskId = typeof line["task_id"] === "string" ? line["task_id"] : null;
      const rfcId = typeof line["rfc_id"] === "string" ? line["rfc_id"] : null;
      const amount = String(line["amount"] ?? "0.00");
      const rate = String(line["rate"] ?? "0.00");
      const clientMinutes = Number(line["client_minutes"] ?? 0);
      const group = String(line["group"]);
      if (taskId !== null) {
        invoiced = addAmounts(invoiced, amount);
        const lineEarned = group === "Задания" ? amount : rateAmount(rate, clientMinutes);
        earned = addAmounts(earned, lineEarned);
        if (group === "Задачи" || group === "ЗадачиПоПроектам") {
          const existing = detailGroups.get(taskId) ?? { subProjectId: taskId, invoiced: "0.00", earned: "0.00" };
          existing.invoiced = addAmounts(existing.invoiced, amount);
          existing.earned = addAmounts(existing.earned, lineEarned);
          detailGroups.set(taskId, existing);
        }
      } else if (rfcId !== null) {
        rfcLines.push({
          rfcId,
          projectId: typeof line["project_id"] === "string" ? line["project_id"] : null,
          amount,
          labor: String(line["hours"] ?? "0.00"),
        });
      }
    }

    addPosting({
      naturalKey: `ts-${timesheetIndex}-header`,
      register: "ПотериПоЛУВР",
      recorderKind: "ЛистУчета",
      recorderId: timesheetId,
      lineNumber: 1,
      period,
      dimensions: dimensions(null),
      resources: { "Выставлено": invoiced, "Заработано": earned },
      recordedAt,
      fullyReversed,
    });

    const orderedDetails = [...detailGroups.values()].sort((left, right) =>
      (left.subProjectId ?? "").localeCompare(right.subProjectId ?? ""),
    );
    if (orderedDetails.length === 0) {
      orderedDetails.push({ subProjectId: "", invoiced: "0.00", earned: "0.00" });
    } else {
      const first = orderedDetails[0];
      if (first !== undefined) {
        const detailInvoiced = orderedDetails.reduce((total, group) => addAmounts(total, group.invoiced), "0.00");
        const detailEarned = orderedDetails.reduce((total, group) => addAmounts(total, group.earned), "0.00");
        first.invoiced = addAmounts(first.invoiced, subtractAmounts(invoiced, detailInvoiced));
        first.earned = addAmounts(first.earned, subtractAmounts(earned, detailEarned));
      }
    }
    orderedDetails.forEach((group, index) => {
      addPosting({
        naturalKey: `ts-${timesheetIndex}-detail-${index}`,
        register: "ПотериПоЛУВРДетали",
        recorderKind: "ЛистУчета",
        recorderId: timesheetId,
        lineNumber: index + 1,
        period,
        dimensions: dimensions(group.subProjectId === "" ? null : group.subProjectId),
        resources: { "Выставлено": group.invoiced, "Заработано": group.earned },
        recordedAt,
        fullyReversed,
      });
    });

    // Conditional 1C ОплатаПоRFC set: written only when the LUVr carries RFC payment lines. The M-033
    // reconciliation treats every non-revenue `Сумма` resource as cost, so a live payment register would
    // count RFC revenue as payroll cost. The payment postings are therefore always paired with their
    // reversal (a cancelled RFC payment) and never reach the period aggregates with a net amount.
    rfcLines.forEach((line, index) => {
      addPosting({
        naturalKey: `ts-${timesheetIndex}-rfc-${index}`,
        register: "ОплатаПоRFC",
        recorderKind: "ЛистУчета",
        recorderId: timesheetId,
        lineNumber: index + 1,
        period,
        dimensions: [
          { name: "Клиент", type: "catalog:Контрагенты", id: clientId },
          { name: "Проект", type: "document:Проект", id: line.projectId ?? projectId },
          { name: "Задание", type: "document:Задание", id: line.rfcId },
        ],
        resources: { "Сумма": line.amount, "Трудозатраты": line.labor },
        recordedAt,
        fullyReversed: false,
      });
    });
    timesheetIndex += 1;
  }

  // -------------------------------------------------------------------------
  // РасчетныйЛист -> РасчетныйЛист
  // -------------------------------------------------------------------------
  // The M-033 cost projection sums РасчётныйЛист.Сумма + СуммаБонусная + СуммаФиксированная, and its
  // cost rows are the payslip lines that carry a task and a client. The register therefore keeps the
  // base, bonus and fixed components of those lines (Сумма is the base component, not the document
  // total), which makes the three additive resources reproduce the view cost exactly.
  let payslipIndex = 0;
  for (const row of payslips) {
    const payslipId = String(row["id"]);
    const employeeId = String(row["employee_id"]);
    const period = String(row["document_at"]);
    const recordedAt = typeof row["posted_at"] === "string" ? row["posted_at"] : period;
    const fullyReversed = row["is_deleted"] === true;
    const lines = payslipLinesBySlip.get(payslipId) ?? [];
    let base = "0.00";
    let bonus = "0.00";
    let fixed = "0.00";
    const components = { responsible: "0.00", executor: "0.00", author: "0.00", curator: "0.00" };
    for (const line of lines) {
      const taskId = line["task_id"];
      const clientId = line["client_id"];
      if (typeof taskId !== "string" || typeof clientId !== "string") {
        continue;
      }
      const lineBase = String(line["base_amount"] ?? "0.00");
      base = addAmounts(base, lineBase);
      bonus = addAmounts(bonus, String(line["bonus_amount"] ?? "0.00"));
      fixed = addAmounts(fixed, String(line["fixed_allocation"] ?? "0.00"));
      const participation = String(line["participation_type"] ?? "");
      if (participation === "Ответственный") {
        components.responsible = addAmounts(components.responsible, lineBase);
      } else if (participation === "Исполнитель") {
        components.executor = addAmounts(components.executor, lineBase);
      } else if (participation === "Автор") {
        components.author = addAmounts(components.author, lineBase);
      } else if (participation === "Куратор") {
        components.curator = addAmounts(components.curator, lineBase);
      }
    }
    addPosting({
      naturalKey: `ps-${payslipIndex}`,
      register: "РасчетныйЛист",
      recorderKind: "РасчетныйЛист",
      recorderId: payslipId,
      lineNumber: 1,
      period,
      dimensions: [{ name: "Сотрудник", type: "catalog:Сотрудники", id: employeeId }],
      resources: {
        "Сумма": base,
        "СуммаБонусная": bonus,
        "СуммаФиксированная": fixed,
        "СуммаОтветственного": components.responsible,
        "СуммаИсполнителя": components.executor,
        "СуммаАвтора": components.author,
        "СуммаКуратора": components.curator,
      },
      recordedAt,
      fullyReversed,
    });
    payslipIndex += 1;
  }

  // Every payment row is corrected; a fully reversed recorder also corrects its revenue/detail/cost rows.
  const postings = [...movements];
  for (const posting of postings) {
    const reversePayment = posting.register === "ОплатаПоRFC";
    if (!reversePayment && !posting.fullyReversed) {
      continue;
    }
    movements.push(
      Object.freeze({
        ...posting,
        naturalKey: `${posting.naturalKey}-reversal`,
        lineNumber: posting.lineNumber + 1000,
        resources: negateResources(posting.resources),
        recordedAt: addMinutesToInstant(posting.recordedAt, 30),
      }),
    );
  }

  const movementRows: Readonly<Record<string, SeedCell | undefined>>[] = movements.map((movement) => {
    const isReversal = movement.naturalKey.endsWith("-reversal");
    return {
      id: builder.uuid("ledger_movements", movement.naturalKey),
      tenant_id: tenant,
      ...stamp(builder, movement.period.slice(0, 10), 9),
      register: movement.register,
      recorder_kind: movement.recorderKind,
      recorder_id: movement.recorderId,
      line_number: movement.lineNumber,
      period: movement.period,
      dimensions: movement.dimensions,
      resources: movement.resources,
      attributes: {},
      entry_kind: isReversal ? "reversal" : "posting",
      reversal_of_id: isReversal ? builder.uuid("ledger_movements", movement.naturalKey.slice(0, -"-reversal".length)) : null,
      recorded_at: movement.recordedAt,
    };
  });

  // Ledger aggregates are derived from the same movements with the M-030 contribution rules: a
  // positive posting is receipt-side, its negated reversal cancels it, and a key whose net totals and
  // line count are both zero is not materialised (the store deletes empty aggregates).
  //
  // Only the two registers the M-033 reconciliation accepts (FINANCE_REVENUE_LEDGER_REGISTER and
  // FINANCE_COST_LEDGER_REGISTER) are materialised. The M-063 readTurnovers port returns every
  // register of the period and M-033 rejects an unknown register, so projecting ОплатаПоRFC or
  // ПотериПоЛУВРДетали into the period aggregates would make POST /api/v1/finance/reconcile fail
  // with FINANCEVIEWS_INVALID_INPUT before it could compare any total. Their movements stay in
  // ledger_movements and are verified there.
  const financeAggregateRegisters = new Set(["ПотериПоЛУВР", "РасчетныйЛист"]);
  interface MutableAggregate {
    readonly register: string;
    readonly period: string;
    readonly dimensions: readonly LedgerDimensionDraft[];
    readonly dimensionKey: string;
    readonly totals: Map<string, bigint>;
    netLineCount: number;
  }
  const aggregates = new Map<string, MutableAggregate>();
  for (const movement of movements) {
    if (!financeAggregateRegisters.has(movement.register)) {
      continue;
    }
    const isReversal = movement.naturalKey.endsWith("-reversal");
    const dimensionKey = serializeDimensions(movement.dimensions);
    const key = `${movement.register}|${movement.period}|${dimensionKey}`;
    let aggregate = aggregates.get(key);
    if (aggregate === undefined) {
      aggregate = {
        register: movement.register,
        period: movement.period,
        dimensions: movement.dimensions,
        dimensionKey,
        totals: new Map<string, bigint>(),
        netLineCount: 0,
      };
      aggregates.set(key, aggregate);
    }
    for (const [name, value] of Object.entries(movement.resources)) {
      aggregate.totals.set(name, (aggregate.totals.get(name) ?? 0n) + centsOf(value));
    }
    aggregate.netLineCount += isReversal ? -1 : 1;
  }

  const aggregateRows: Readonly<Record<string, SeedCell | undefined>>[] = [];
  for (const key of [...aggregates.keys()].sort()) {
    const aggregate = aggregates.get(key);
    if (aggregate === undefined) {
      continue;
    }
    const definition = LEDGER_REGISTERS[aggregate.register as keyof typeof LEDGER_REGISTERS];
    if (definition === undefined) {
      continue;
    }
    const resources: Record<string, { receipt: string; expense: string }> = {};
    let nonZero = false;
    for (const resource of definition.resources) {
      const net = aggregate.totals.get(resource.name) ?? 0n;
      if (net !== 0n) {
        nonZero = true;
      }
      resources[resource.name] =
        net >= 0n
          ? { receipt: centsToMoney(net), expense: "0.00" }
          : { receipt: "0.00", expense: centsToMoney(-net) };
    }
    if (aggregate.netLineCount === 0 && !nonZero) {
      continue;
    }
    aggregateRows.push({
      id: builder.uuid("ledger_aggregates", key),
      tenant_id: tenant,
      ...stamp(builder, aggregate.period.slice(0, 10), 9),
      register: aggregate.register,
      period: aggregate.period,
      dimension_key: aggregate.dimensionKey,
      dimensions: aggregate.dimensions,
      resources,
      net_line_count: aggregate.netLineCount,
    });
  }

  builder.addTable(
    "ledger_registers",
    ["id", "tenant_id", "created_at", "updated_at", "code", "kind", "write_mode", "period_kind", "source_uuid", "definition"],
    ["definition"],
    rowsFor(["id", "tenant_id", "created_at", "updated_at", "code", "kind", "write_mode", "period_kind", "source_uuid", "definition"], registerRows),
  );
  builder.addTable(
    "ledger_movements",
    ["id", "tenant_id", "created_at", "updated_at", "register", "recorder_kind", "recorder_id", "line_number", "period", "dimensions", "resources", "attributes", "entry_kind", "reversal_of_id", "recorded_at"],
    ["dimensions", "resources", "attributes"],
    rowsFor(["id", "tenant_id", "created_at", "updated_at", "register", "recorder_kind", "recorder_id", "line_number", "period", "dimensions", "resources", "attributes", "entry_kind", "reversal_of_id", "recorded_at"], movementRows),
  );
  builder.addTable(
    "ledger_aggregates",
    ["id", "tenant_id", "created_at", "updated_at", "register", "period", "dimension_key", "dimensions", "resources", "net_line_count"],
    ["dimensions", "resources"],
    rowsFor(["id", "tenant_id", "created_at", "updated_at", "register", "period", "dimension_key", "dimensions", "resources", "net_line_count"], aggregateRows),
  );
}

// ---------------------------------------------------------------------------
// Collaboration and platform
// ---------------------------------------------------------------------------

export function seedCollaboration(builder: SeedBuilder): void {
  const { profile } = builder;
  const tenant = builder.mainTenantId;
  const stream = builder.stream("comments");
  const commentRows: Readonly<Record<string, SeedCell | undefined>>[] = [];
  const tasksCount = Math.floor((profile.comments * 5) / 9);
  const rfcsCount = Math.floor((profile.comments * 5) / 18);
  const projectsCount = Math.max(0, profile.comments - tasksCount - rfcsCount);
  const lastCommentBySubject = new Map<string, string>();

  const plan: { subjectKind: "task" | "rfc" | "project"; subjectId: string; date: string; clientIndex: number; authorEmployeeId: string }[] = [];
  for (let index = 0; index < tasksCount; index += 1) {
    const task = builder.tasks[index % builder.tasks.length];
    if (task === undefined) {
      continue;
    }
    plan.push({ subjectKind: "task", subjectId: task.id, date: task.date, clientIndex: task.clientIndex, authorEmployeeId: task.responsibleId });
  }
  for (let index = 0; index < rfcsCount; index += 1) {
    const rfc = builder.rfcs[index % builder.rfcs.length];
    if (rfc === undefined) {
      continue;
    }
    plan.push({ subjectKind: "rfc", subjectId: rfc.id, date: rfc.date, clientIndex: rfc.clientIndex, authorEmployeeId: rfc.responsibleId });
  }
  for (let index = 0; index < projectsCount; index += 1) {
    const project = builder.projects[index % builder.projects.length];
    if (project === undefined) {
      continue;
    }
    plan.push({ subjectKind: "project", subjectId: project.id, date: project.signDate, clientIndex: project.clientIndex, authorEmployeeId: project.responsibleId });
  }

  plan.forEach((entry, index) => {
    const client = builder.clients[entry.clientIndex];
    const visibility = index % 4 === 0 ? "client" : "internal";
    const employee = builder.employees[(index + 2) % builder.employees.length];
    const clientEmployeeId = client?.clientEmployeeIds[index % Math.max(1, client.clientEmployeeIds.length)];
    const subjectKey = `${entry.subjectKind}:${entry.subjectId}`;
    const parentId = index % 3 === 0 ? lastCommentBySubject.get(subjectKey) ?? null : null;
    const authorIsClient = visibility === "client" && index % 8 === 0;
    const commentId = builder.uuid("comments", index);
    lastCommentBySubject.set(subjectKey, commentId);
    commentRows.push({
      id: commentId,
      tenant_id: tenant,
      ...stamp(builder, entry.date, 14),
      visibility,
      subject_kind: entry.subjectKind,
      subject_id: entry.subjectId,
      parent_id: parentId,
      depth: parentId === null ? 0 : 1,
      commented_at: instantAt(addDays(entry.date, index % 20), 14, index % 60),
      author_actor_id: authorIsClient
        ? client?.userIds[0] ?? builder.employees[0]?.userId ?? null
        : employee?.userId ?? null,
      author_kind: authorIsClient ? "client" : "employee",
      author_employee_id: authorIsClient ? null : employee?.id ?? null,
      author_name: authorIsClient
        ? `${clientEmployeeId === undefined ? "Представитель" : "Представитель"} клиента ${padNumber((client?.index ?? 0) + 1, 2)}`
        : `${employee?.lastName ?? ""} ${employee?.firstName ?? ""}`.trim(),
      body_text: stream.pick(index, [
        "Демонстрационный комментарий по работе",
        "Уточнение по требованиям",
        "Комментарий по результатам проверки",
        "Согласование следующего шага",
      ]),
      rich_text_ref: null,
      important: index % 17 === 0,
      author_is_executor: !authorIsClient,
      author_is_client: authorIsClient,
      images: [],
      source_key: `comment-${padNumber(index + 1, 6)}`,
    });
  });

  builder.addTable(
    "comments",
    ["id", "tenant_id", "created_at", "updated_at", "visibility", "subject_kind", "subject_id", "parent_id", "depth", "commented_at", "author_actor_id", "author_kind", "author_employee_id", "author_name", "body_text", "rich_text_ref", "important", "author_is_executor", "author_is_client", "images", "source_key"],
    ["images"],
    rowsFor(["id", "tenant_id", "created_at", "updated_at", "visibility", "subject_kind", "subject_id", "parent_id", "depth", "commented_at", "author_actor_id", "author_kind", "author_employee_id", "author_name", "body_text", "rich_text_ref", "important", "author_is_executor", "author_is_client", "images", "source_key"], commentRows),
  );
}

export function seedPlatform(builder: SeedBuilder): void {
  const { profile } = builder;
  const tenant = builder.mainTenantId;
  const notificationKinds = Object.freeze([
    "task.status-changed", "rfc.status-changed", "comment.created", "leave.status-changed",
  ] as const);
  const notificationStates = Object.freeze([
    "pending", "scheduled", "sending", "sent", "failed", "cancelled",
  ] as const);
  const states = JOB_RUN_STATES as readonly string[];
  const notificationRows: Readonly<Record<string, SeedCell | undefined>>[] = [];
  const subjectPool = builder.tasks.slice(0, 60);

  for (let index = 0; index < profile.notifications; index += 1) {
    const employee = builder.employees[index % builder.employees.length];
    const subject = subjectPool[index % Math.max(1, subjectPool.length)];
    if (employee === undefined) {
      continue;
    }
    const state = notificationStates[index % notificationStates.length] ?? "pending";
    const scheduledAt = instantAt(addDays(builder.windowStart, index * 2), 8, 0);
    notificationRows.push({
      id: builder.uuid("notifications", index),
      tenant_id: tenant,
      ...stamp(builder, scheduledAt.slice(0, 10), 8),
      kind: notificationKinds[index % notificationKinds.length] ?? "comment.created",
      subject_kind: "task",
      subject_id: subject?.id ?? null,
      recipient_employee_id: employee.id,
      recipient_roles: [employee.role],
      channel: index % 3 === 0 ? "telegram" : "email",
      payload: { subjectKind: "task", subjectId: subject?.id ?? null, demo: true },
      dedupe_key: `notif-${padNumber(index + 1, 6)}`,
      scheduled_at: scheduledAt,
      state,
      attempts: state === "failed" ? 3 : state === "sent" ? 1 : 0,
      last_error_code: state === "failed" ? "DEMO_TRANSPORT_UNAVAILABLE" : null,
      history: [{ state: "pending", at: scheduledAt }],
    });
  }

  builder.addTable(
    "notifications",
    ["id", "tenant_id", "created_at", "updated_at", "kind", "subject_kind", "subject_id", "recipient_employee_id", "recipient_roles", "channel", "payload", "dedupe_key", "scheduled_at", "state", "attempts", "last_error_code", "history"],
    ["recipient_roles", "payload", "history"],
    rowsFor(["id", "tenant_id", "created_at", "updated_at", "kind", "subject_kind", "subject_id", "recipient_employee_id", "recipient_roles", "channel", "payload", "dedupe_key", "scheduled_at", "state", "attempts", "last_error_code", "history"], notificationRows),
  );

  const definitionRows: Readonly<Record<string, SeedCell | undefined>>[] = [];
  const runRows: Readonly<Record<string, SeedCell | undefined>>[] = [];
  for (const [index, definition] of DUMP_JOB_DEFINITIONS.entries()) {
    const definitionId = builder.uuid("job_definitions", definition.jobId);
    const cadence = definition.cadence.kind === "daily"
      ? `daily ${definition.cadence.times.join(",")}`
      : `interval ${String(definition.cadence.everySeconds)}s`;
    definitionRows.push({
      id: definitionId,
      tenant_id: tenant,
      ...stamp(builder, "2024-01-01"),
      job_id: definition.jobId,
      display_name: definition.displayName,
      handler_id: definition.handlerId,
      cadence,
      timezone: definition.timezone.id,
      enabled: definition.dumpEnabled,
      timeout_ms: definition.timeoutMs,
      max_attempts: definition.maxAttempts,
      retry_backoff_ms: definition.retryBackoffMs,
      lease_ms: definition.leaseMs,
      locking_mode: definition.lockingMode,
      idempotency_strategy: definition.idempotencyStrategy,
      schedule_path: definition.schedulePath,
      metadata: {
        dumpName: definition.dumpName,
        methodName: definition.methodName,
        sourcePath: definition.sourcePath,
        dumpEnabled: definition.dumpEnabled,
        maxCatchUpSeconds: definition.maxCatchUpSeconds,
        maxRetryBackoffMs: definition.maxRetryBackoffMs,
        demo: true,
      },
    });
    for (let slot = 0; slot < profile.jobRunsPerDefinition; slot += 1) {
      const state = states[(index + slot) % states.length] ?? "pending";
      const scheduledAt = instantAt(addDays("2025-12-01", index + slot), 6 + (slot % 6), 0);
      runRows.push({
        id: builder.uuid("job_runs", `${definition.jobId}-${slot}`),
        tenant_id: tenant,
        ...stamp(builder, scheduledAt.slice(0, 10), 6),
        job_definition_id: definitionId,
        job_id: definition.jobId,
        trigger: slot % 4 === 0 ? "manual" : "scheduled",
        scheduled_at: scheduledAt,
        state,
        attempt: state === "failed" ? 2 : 1,
        max_attempts: definition.maxAttempts,
        worker_id: "demo-worker-1",
        lease_expires_at: state === "running" || state === "leased" ? addMinutesToInstant(scheduledAt, 5) : null,
        started_at: state === "pending" || state === "scheduled" ? null : scheduledAt,
        finished_at: state === "succeeded" || state === "failed" || state === "cancelled" ? addMinutesToInstant(scheduledAt, 1) : null,
        next_attempt_at: state === "failed" ? addMinutesToInstant(scheduledAt, 10) : null,
        error_code: state === "failed" ? "DEMO_TRANSPORT_UNAVAILABLE" : null,
        idempotency_key: `jobrun-${definition.jobId}-${padNumber(slot + 1, 2)}`,
        cancel_requested: false,
        history: [{ state: "pending", at: scheduledAt }],
      });
    }
  }

  builder.addTable(
    "job_definitions",
    ["id", "tenant_id", "created_at", "updated_at", "job_id", "display_name", "handler_id", "cadence", "timezone", "enabled", "timeout_ms", "max_attempts", "retry_backoff_ms", "lease_ms", "locking_mode", "idempotency_strategy", "schedule_path", "metadata"],
    ["metadata"],
    rowsFor(["id", "tenant_id", "created_at", "updated_at", "job_id", "display_name", "handler_id", "cadence", "timezone", "enabled", "timeout_ms", "max_attempts", "retry_backoff_ms", "lease_ms", "locking_mode", "idempotency_strategy", "schedule_path", "metadata"], definitionRows),
  );
  builder.addTable(
    "job_runs",
    ["id", "tenant_id", "created_at", "updated_at", "job_definition_id", "job_id", "trigger", "scheduled_at", "state", "attempt", "max_attempts", "worker_id", "lease_expires_at", "started_at", "finished_at", "next_attempt_at", "error_code", "idempotency_key", "cancel_requested", "history"],
    ["history"],
    rowsFor(["id", "tenant_id", "created_at", "updated_at", "job_definition_id", "job_id", "trigger", "scheduled_at", "state", "attempt", "max_attempts", "worker_id", "lease_expires_at", "started_at", "finished_at", "next_attempt_at", "error_code", "idempotency_key", "cancel_requested", "history"], runRows),
  );
}

export type { SeedRow };
