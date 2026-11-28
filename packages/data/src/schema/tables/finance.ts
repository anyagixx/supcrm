// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Define LUVr time sheets, billing rate snapshots, ledger movements/aggregates and payslips.
// SCOPE: Finance context tables only; money is numeric(15,2) and minutes are bigint.
// DEPENDS: conventions.ts, seeds.ts, clients, workforce, delivery, contracts.
// LINKS: docs/modules/M-030.xml, M-031.xml, M-032.xml
// END_MODULE_CONTRACT

import { index, jsonb, pgTable, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import {
  baseColumns,
  booleanColumn,
  coefficientColumn,
  countColumn,
  dateColumn,
  enumCheck,
  instantColumn,
  integerColumn,
  minutesColumn,
  moneyColumn,
  provenanceColumns,
  softDeleteColumns,
} from "../conventions";
import {
  PAYSLIP_STATUSES,
  PARTICIPATION_TYPES,
} from "../../../../domain/src/payroll/index";
import {
  TIMESHEET_LINE_GROUPS,
  TIMESHEET_STATUSES,
  TIMESHEET_TYPES,
} from "../../../../domain/src/billing/index";
import { counterparties, clientEmployees } from "./clients";
import { employees } from "./workforce";
import { contracts } from "./contracts";
import { projects, rfcs, tasks } from "./delivery";

const LEDGER_ENTRY_KINDS = Object.freeze(["posting", "reversal"] as const);
const PAYSLIP_LINE_KINDS = Object.freeze(["participation", "rfc", "partnership", "vacation"] as const);

export const timesheets = pgTable(
  "timesheets",
  {
    ...baseColumns(),
    ...provenanceColumns(),
    ...softDeleteColumns(),
    number: text("number"),
    type: text("type").notNull(),
    status: text("status").notNull(),
    clientId: uuid("client_id")
      .notNull()
      .references(() => counterparties.id, { onDelete: "restrict" }),
    projectId: uuid("project_id").references(() => projects.id, { onDelete: "set null" }),
    authorId: uuid("author_id")
      .notNull()
      .references(() => employees.id, { onDelete: "restrict" }),
    responsibleId: uuid("responsible_id")
      .notNull()
      .references(() => employees.id, { onDelete: "restrict" }),
    name: text("name"),
    account: text("account"),
    incomingOrder: text("incoming_order"),
    periodStart: instantColumn("period_start").notNull(),
    periodEnd: instantColumn("period_end").notNull(),
    documentAt: instantColumn("document_at").notNull(),
    approvalAt: instantColumn("approval_at"),
    invoiceAt: instantColumn("invoice_at"),
    paymentAt: instantColumn("payment_at"),
    posted: booleanColumn("posted").notNull(),
    postedAt: instantColumn("posted_at"),
    rate: moneyColumn("rate").notNull(),
    rateEffectiveDate: dateColumn("rate_effective_date"),
    earned: moneyColumn("earned").notNull(),
    invoiced: moneyColumn("invoiced").notNull(),
    cloudCost: moneyColumn("cloud_cost").notNull(),
    totalHours: moneyColumn("total_hours").notNull(),
    taskHours: moneyColumn("task_hours").notNull(),
    rfcHours: moneyColumn("rfc_hours").notNull(),
    nonBillableTaskHours: moneyColumn("non_billable_task_hours").notNull(),
    nonBillableProjectTaskHours: moneyColumn("non_billable_project_task_hours").notNull(),
    nonBillableRfcHours: moneyColumn("non_billable_rfc_hours").notNull(),
    taskClientMinutes: minutesColumn("task_client_minutes").notNull(),
    taskBillingMinutes: minutesColumn("task_billing_minutes").notNull(),
    cloudUserCount: integerColumn("cloud_user_count").notNull(),
    billableDayCount: integerColumn("billable_day_count").notNull(),
  },
  (table) => [
    uniqueIndex("ux_timesheets_tenant_number").on(table.tenantId, table.number),
    index("ix_timesheets_tenant_client_period").on(
      table.tenantId,
      table.clientId,
      table.periodStart,
    ),
    index("ix_timesheets_tenant_status").on(table.tenantId, table.status),
    enumCheck("timesheets", table.type, TIMESHEET_TYPES),
    enumCheck("timesheets", table.status, TIMESHEET_STATUSES),
  ],
);

export const timesheetLines = pgTable(
  "timesheet_lines",
  {
    ...baseColumns(),
    timesheetId: uuid("timesheet_id")
      .notNull()
      .references(() => timesheets.id, { onDelete: "cascade" }),
    group: text("group").notNull(),
    lineNumber: integerColumn("line_number").notNull(),
    taskId: uuid("task_id").references(() => tasks.id, { onDelete: "set null" }),
    rfcId: uuid("rfc_id").references(() => rfcs.id, { onDelete: "set null" }),
    projectId: uuid("project_id").references(() => projects.id, { onDelete: "set null" }),
    subProjectId: uuid("sub_project_id").references(() => projects.id, { onDelete: "set null" }),
    responsibleId: uuid("responsible_id").references(() => employees.id, { onDelete: "set null" }),
    initiatorId: uuid("initiator_id").references(() => clientEmployees.id, {
      onDelete: "set null",
    }),
    description: text("description"),
    descriptionForTimeSheet: text("description_for_time_sheet"),
    clientComment: text("client_comment"),
    internalComment: text("internal_comment"),
    billingAt: instantColumn("billing_at"),
    clientMinutes: minutesColumn("client_minutes").notNull(),
    billingMinutes: minutesColumn("billing_minutes").notNull(),
    responsibleMinutes: minutesColumn("responsible_minutes").notNull(),
    executorMinutes: minutesColumn("executor_minutes").notNull(),
    rate: moneyColumn("rate"),
    amount: moneyColumn("amount"),
    hours: moneyColumn("hours"),
    profitPercent: coefficientColumn("profit_percent"),
  },
  (table) => [
    uniqueIndex("ux_timesheet_lines_number").on(
      table.tenantId,
      table.timesheetId,
      table.lineNumber,
    ),
    index("ix_timesheet_lines_task").on(table.tenantId, table.taskId),
    index("ix_timesheet_lines_rfc").on(table.tenantId, table.rfcId),
    enumCheck("timesheet_lines", table.group, TIMESHEET_LINE_GROUPS),
  ],
);

export const timesheetCloudLines = pgTable(
  "timesheet_cloud_lines",
  {
    ...baseColumns(),
    timesheetId: uuid("timesheet_id")
      .notNull()
      .references(() => timesheets.id, { onDelete: "cascade" }),
    lineNumber: integerColumn("line_number").notNull(),
    userId: uuid("user_id").notNull(),
    startAt: instantColumn("start_at"),
    endAt: instantColumn("end_at"),
    login: text("login"),
  },
  (table) => [
    uniqueIndex("ux_timesheet_cloud_lines_number").on(
      table.tenantId,
      table.timesheetId,
      table.lineNumber,
    ),
  ],
);

export const billingRateSnapshots = pgTable(
  "billing_rate_snapshots",
  {
    ...baseColumns(),
    timesheetId: uuid("timesheet_id")
      .notNull()
      .references(() => timesheets.id, { onDelete: "cascade" }),
    clientId: uuid("client_id")
      .notNull()
      .references(() => counterparties.id, { onDelete: "restrict" }),
    contractId: uuid("contract_id")
      .notNull()
      .references(() => contracts.id, { onDelete: "restrict" }),
    businessDate: dateColumn("business_date").notNull(),
    effectiveDate: dateColumn("effective_date").notNull(),
    rate: moneyColumn("rate").notNull(),
    cloudUserCost: moneyColumn("cloud_user_cost"),
    cloudWithinLimitCost: moneyColumn("cloud_within_limit_cost"),
    cloudOverLimitCost: moneyColumn("cloud_over_limit_cost"),
    currency: text("currency").notNull(),
  },
  (table) => [uniqueIndex("ux_billing_rate_snapshots").on(table.tenantId, table.timesheetId)],
);

export const ledgerRegisters = pgTable(
  "ledger_registers",
  {
    ...baseColumns(),
    code: text("code").notNull(),
    kind: text("kind").notNull(),
    writeMode: text("write_mode").notNull(),
    periodKind: text("period_kind").notNull(),
    sourceUuid: text("source_uuid"),
    definition: jsonb("definition").notNull(),
  },
  (table) => [uniqueIndex("ux_ledger_registers_tenant_code").on(table.tenantId, table.code)],
);

export const ledgerMovements = pgTable(
  "ledger_movements",
  {
    ...baseColumns(),
    register: text("register").notNull(),
    recorderKind: text("recorder_kind").notNull(),
    recorderId: uuid("recorder_id"),
    lineNumber: integerColumn("line_number").notNull(),
    period: instantColumn("period").notNull(),
    dimensions: jsonb("dimensions").notNull(),
    resources: jsonb("resources").notNull(),
    attributes: jsonb("attributes").notNull(),
    entryKind: text("entry_kind").notNull(),
    reversalOfId: uuid("reversal_of_id"),
    recordedAt: instantColumn("recorded_at").notNull(),
  },
  (table) => [
    index("ix_ledger_movements_tenant_register_period").on(
      table.tenantId,
      table.register,
      table.period,
    ),
    index("ix_ledger_movements_recorder").on(table.tenantId, table.recorderKind, table.recorderId),
    enumCheck("ledger_movements", table.entryKind, LEDGER_ENTRY_KINDS),
  ],
);

export const ledgerAggregates = pgTable(
  "ledger_aggregates",
  {
    ...baseColumns(),
    register: text("register").notNull(),
    period: instantColumn("period").notNull(),
    dimensionKey: text("dimension_key").notNull(),
    dimensions: jsonb("dimensions").notNull(),
    resources: jsonb("resources").notNull(),
    netLineCount: countColumn("net_line_count").notNull(),
  },
  (table) => [
    uniqueIndex("ux_ledger_aggregates").on(
      table.tenantId,
      table.register,
      table.period,
      table.dimensionKey,
    ),
    index("ix_ledger_aggregates_register").on(table.tenantId, table.register, table.period),
  ],
);

export const payslips = pgTable(
  "payslips",
  {
    ...baseColumns(),
    ...provenanceColumns(),
    ...softDeleteColumns(),
    employeeId: uuid("employee_id")
      .notNull()
      .references(() => employees.id, { onDelete: "restrict" }),
    periodFrom: dateColumn("period_from").notNull(),
    periodTo: dateColumn("period_to").notNull(),
    documentAt: instantColumn("document_at").notNull(),
    status: text("status").notNull(),
    posted: booleanColumn("posted").notNull(),
    postedAt: instantColumn("posted_at"),
    sourceKey: text("source_key").notNull(),
    rate: moneyColumn("rate").notNull(),
    fixedPay: moneyColumn("fixed_pay").notNull(),
    bonusCoefficient: coefficientColumn("bonus_coefficient").notNull(),
    bonusClientMinutes: minutesColumn("bonus_client_minutes").notNull(),
    amount: moneyColumn("amount").notNull(),
    responsible: moneyColumn("responsible").notNull(),
    executor: moneyColumn("executor").notNull(),
    author: moneyColumn("author").notNull(),
    curator: moneyColumn("curator").notNull(),
    bonus: moneyColumn("bonus").notNull(),
    fixed: moneyColumn("fixed").notNull(),
    rfc: moneyColumn("rfc").notNull(),
    partnership: moneyColumn("partnership").notNull(),
    vacationPay: moneyColumn("vacation_pay").notNull(),
    fixedAllocation: moneyColumn("fixed_allocation").notNull(),
    lineTotal: moneyColumn("line_total").notNull(),
  },
  (table) => [
    uniqueIndex("ux_payslips_source_key").on(table.tenantId, table.sourceKey),
    index("ix_payslips_employee_period").on(table.tenantId, table.employeeId, table.periodFrom),
    index("ix_payslips_status").on(table.tenantId, table.status),
    enumCheck("payslips", table.status, PAYSLIP_STATUSES),
  ],
);

export const payslipLines = pgTable(
  "payslip_lines",
  {
    ...baseColumns(),
    payslipId: uuid("payslip_id")
      .notNull()
      .references(() => payslips.id, { onDelete: "cascade" }),
    lineKind: text("line_kind").notNull(),
    lineNumber: integerColumn("line_number").notNull(),
    taskId: uuid("task_id").references(() => tasks.id, { onDelete: "set null" }),
    rfcId: uuid("rfc_id").references(() => rfcs.id, { onDelete: "set null" }),
    projectId: uuid("project_id").references(() => projects.id, { onDelete: "set null" }),
    clientId: uuid("client_id").references(() => counterparties.id, { onDelete: "set null" }),
    participationType: text("participation_type"),
    minutes: minutesColumn("minutes").notNull(),
    clientMinutes: minutesColumn("client_minutes").notNull(),
    acceptedMinutes: minutesColumn("accepted_minutes"),
    rate: moneyColumn("rate").notNull(),
    baseAmount: moneyColumn("base_amount").notNull(),
    bonusAmount: moneyColumn("bonus_amount").notNull(),
    fixedAllocation: moneyColumn("fixed_allocation").notNull(),
    amount: moneyColumn("amount").notNull(),
    details: jsonb("details").notNull(),
  },
  (table) => [
    uniqueIndex("ux_payslip_lines_number").on(table.tenantId, table.payslipId, table.lineNumber),
    index("ix_payslip_lines_task").on(table.tenantId, table.taskId),
    index("ix_payslip_lines_rfc").on(table.tenantId, table.rfcId),
    enumCheck("payslip_lines", table.lineKind, PAYSLIP_LINE_KINDS),
    enumCheck("payslip_lines", table.participationType, PARTICIPATION_TYPES),
  ],
);

