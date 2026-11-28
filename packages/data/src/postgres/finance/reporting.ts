// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Implement the M-033 finance-view and M-053 reporting read ports as read-only SQL projections.
// SCOPE: Revenue, cost, client work, payment, employee earning, rate, ledger turnover, task, RFC, project,
//        system, workforce and production-calendar projections with deterministic ordering and explicit columns.
// DEPENDS: M-002 PgExecutor/Decimal; M-033 finance ports; M-053 reporting ports; M-060 finance/delivery/
//          directory/time tables.
// LINKS: docs/modules/M-063.xml; docs/verification/V-M-063.xml
// END_MODULE_CONTRACT

// START_MODULE_MAP
// createFinanceViewReadPorts -> FinanceBillingPort/FinancePayrollPort/FinanceRatePort/FinanceLedgerPort
// createReportingReadPorts -> ReportingPorts (ledger, billing, payroll, finance, tasks, workforce, calendar)
// readRevenueRows/readClientWorkRows/readPaymentRows -> shared LUVr projections
// readLedgerTurnovers -> ledger_aggregates expansion with exact receipt-expense arithmetic
// END_MODULE_MAP

// START_CHANGE_SUMMARY
// - Add read-only finance/reporting projections with explicit column lists and stable ORDER BY clauses.
// - Parse every numeric as an exact decimal string and every minute as bigint; totals never use floating point.
// - Emit the required [ReportingPorts][BLOCK_READ_PROJECTION] marker without ids, names or amounts.
// - Ordering is fixed by business date, dimension id and primary key for every projection.
// END_CHANGE_SUMMARY

import type {
  FinanceBillingPort,
  FinanceClientRateQuery,
  FinanceClientWorkRow,
  FinanceCostRow,
  FinanceEmployeeEarningRow,
  FinanceLedgerPort,
  FinanceLedgerQuery,
  FinanceLedgerTurnoverRow,
  FinancePaymentRow,
  FinancePayrollPort,
  FinanceRatePort,
  FinanceRevenueRow,
  FinanceWindowQuery,
} from "../../../../domain/src/finance-views/index";
import type {
  ReportCalendarDay,
  ReportClientWorkRow,
  ReportCostRow,
  ReportEmployeeEarningRow,
  ReportEmployeeRow,
  ReportLedgerQuery,
  ReportLedgerRow,
  ReportParticipationRow,
  ReportPaymentRow,
  ReportProjectRow,
  ReportRevenueRow,
  ReportRfcRow,
  ReportSystemRow,
  ReportTaskRow,
  ReportingBillingPort,
  ReportingCalendarPort,
  ReportingFinancePort,
  ReportingLedgerPort,
  ReportingPayrollPort,
  ReportingPorts,
  ReportingTaskPort,
  ReportingRateQuery,
  ReportingWindowQuery,
  ReportingWorkforcePort,
} from "../../../../domain/src/reporting/index";
import type { LedgerDimensionValue, LedgerRegisterName } from "../../ledger/index";
import type { Decimal, PgExecutor } from "../../foundation/index";
import { parseDecimal, subtractDecimal } from "../../foundation/index";
import {
  invalidFinanceInput,
  logFinanceMarker,
  POSTGRES_FINANCE_LOG_MARKERS,
} from "./errors";
import {
  rowBigInt,
  rowBoolean,
  rowDateString,
  rowDateStringOrNull,
  rowDecimal,
  rowDecimalOrNull,
  rowJson,
  rowString,
  rowStringOrNull,
  rowTimestamp,
  rowTimestampOrNull,
  type SqlRow,
} from "./mapping";
import {
  resolveFinanceOptions,
  resolveScope,
  runInScope,
  type FinanceRepositoryOptions,
  type ResolvedFinanceOptions,
} from "./options";

const BILLING_DATE = "COALESCE(l.billing_at, t.document_at)";
const EARNED_EXPRESSION =
  "ROUND(l.client_minutes::numeric * COALESCE(l.rate, t.rate) / 60, 2)";

function requireWindow(query: { readonly from: string; readonly toExclusive: string }): {
  readonly from: string;
  readonly toExclusive: string;
} {
  if (
    query === null ||
    typeof query !== "object" ||
    typeof query.from !== "string" ||
    typeof query.toExclusive !== "string"
  ) {
    invalidFinanceInput("window", "must carry canonical from/toExclusive timestamps.");
  }
  return query;
}

// ---------------------------------------------------------------------------
// Finance views (M-033)
// ---------------------------------------------------------------------------

function mapRevenueRow(row: SqlRow): FinanceRevenueRow {
  return {
    tenantId: rowString(row, "tenant_id"),
    billingDate: rowTimestamp(row, "billing_date"),
    periodEnd: rowTimestamp(row, "period_end"),
    clientId: rowString(row, "client_id"),
    projectId: rowStringOrNull(row, "project_id"),
    taskId: rowString(row, "task_id"),
    billed: rowDecimal(row, "billed"),
    earned: rowDecimal(row, "earned"),
  };
}

function mapClientWorkRow(row: SqlRow): FinanceClientWorkRow {
  return {
    tenantId: rowString(row, "tenant_id"),
    billingDate: rowTimestamp(row, "billing_date"),
    taskId: rowString(row, "task_id"),
    clientId: rowString(row, "client_id"),
    projectId: rowStringOrNull(row, "project_id"),
    clientMinutes: rowBigInt(row, "client_minutes"),
    billedClientMinutes: rowBigInt(row, "billed_client_minutes"),
    hasTimesheet: rowBoolean(row, "has_timesheet"),
    timesheetStatus: (rowStringOrNull(row, "timesheet_status") ?? null) as FinanceClientWorkRow["timesheetStatus"],
    paidAmount: rowDecimal(row, "paid_amount"),
  };
}

function mapPaymentRow(row: SqlRow): FinancePaymentRow {
  return {
    tenantId: rowString(row, "tenant_id"),
    billingDate: rowTimestamp(row, "billing_date"),
    rfcId: rowStringOrNull(row, "rfc_id"),
    taskId: rowString(row, "task_id"),
    clientId: rowString(row, "client_id"),
    projectId: rowStringOrNull(row, "project_id"),
    timesheetStatus: rowStringOrNull(row, "timesheet_status") as FinancePaymentRow["timesheetStatus"],
    paid: rowBoolean(row, "paid"),
    rfcClosed: rowBoolean(row, "rfc_closed"),
    billed: rowDecimal(row, "billed"),
    paidAmount: rowDecimal(row, "paid_amount"),
    paidAt: rowTimestampOrNull(row, "paid_at"),
    employeeId: rowStringOrNull(row, "employee_id"),
    payrollStatus: rowStringOrNull(row, "payroll_status") as FinancePaymentRow["payrollStatus"],
    payrollAmount: rowDecimalOrNull(row, "payroll_amount"),
  };
}

const CLIENT_WORK_SELECT = `SELECT t.tenant_id,
       MIN(${BILLING_DATE}) AS billing_date,
       l.task_id,
       t.client_id,
       COALESCE(l.project_id, t.project_id) AS project_id,
       SUM(l.client_minutes)::bigint AS client_minutes,
       SUM(l.billing_minutes)::bigint AS billed_client_minutes,
       (ARRAY_AGG(t.status ORDER BY t.document_at DESC, t.id ASC))[1] AS timesheet_status,
       TRUE AS has_timesheet,
       COALESCE(SUM(CASE WHEN t.payment_at IS NOT NULL THEN COALESCE(l.amount, 0) ELSE 0 END), 0) AS paid_amount
  FROM timesheet_lines l
  JOIN timesheets t ON t.id = l.timesheet_id AND t.tenant_id = l.tenant_id
 WHERE t.tenant_id = $1 AND t.is_deleted = FALSE AND l.task_id IS NOT NULL
   AND ${BILLING_DATE} >= $2 AND ${BILLING_DATE} < $3
 GROUP BY t.tenant_id, l.task_id, t.client_id, COALESCE(l.project_id, t.project_id)
 ORDER BY billing_date ASC, t.client_id ASC, project_id ASC, l.task_id ASC`;

const PAYMENT_SELECT = `SELECT t.tenant_id,
       ${BILLING_DATE} AS billing_date,
       l.task_id,
       t.client_id,
       COALESCE(l.project_id, t.project_id) AS project_id,
       l.rfc_id,
       (r.id IS NOT NULL AND r.status = 'Закрыт') AS rfc_closed,
       t.status AS timesheet_status,
       (t.payment_at IS NOT NULL) AS paid,
       t.payment_at AS paid_at,
       COALESCE(l.amount, ${EARNED_EXPRESSION}) AS billed,
       CASE WHEN t.payment_at IS NOT NULL THEN COALESCE(l.amount, 0) ELSE 0 END AS paid_amount,
       lateral_payroll.employee_id,
       lateral_payroll.payroll_status,
       lateral_payroll.payroll_amount
  FROM timesheet_lines l
  JOIN timesheets t ON t.id = l.timesheet_id AND t.tenant_id = l.tenant_id
  LEFT JOIN rfcs r ON r.id = l.rfc_id AND r.tenant_id = l.tenant_id
  LEFT JOIN LATERAL (
    SELECT ps.employee_id,
           ps.status AS payroll_status,
           (pl.base_amount + pl.bonus_amount + pl.fixed_allocation) AS payroll_amount
      FROM payslip_lines pl
      JOIN payslips ps ON ps.id = pl.payslip_id AND ps.tenant_id = pl.tenant_id
     WHERE pl.tenant_id = t.tenant_id AND pl.task_id = l.task_id AND ps.is_deleted = FALSE
     ORDER BY ps.document_at DESC, ps.id ASC
     LIMIT 1
  ) AS lateral_payroll ON TRUE
 WHERE t.tenant_id = $1 AND t.is_deleted = FALSE AND l.task_id IS NOT NULL
   AND ${BILLING_DATE} >= $2 AND ${BILLING_DATE} < $3
 ORDER BY billing_date ASC, t.client_id ASC, project_id ASC, l.task_id ASC, l.line_number ASC`;

const COST_SELECT = `SELECT ps.tenant_id,
       (ps.period_to::timestamp AT TIME ZONE 'UTC') AS period_end,
       pl.client_id,
       pl.project_id,
       pl.task_id,
       ps.employee_id,
       pl.base_amount AS base,
       pl.bonus_amount AS bonus,
       pl.fixed_allocation AS fixed
  FROM payslip_lines pl
  JOIN payslips ps ON ps.id = pl.payslip_id AND ps.tenant_id = pl.tenant_id
 WHERE ps.tenant_id = $1 AND ps.is_deleted = FALSE
   AND (ps.period_to::timestamp AT TIME ZONE 'UTC') >= $2
   AND (ps.period_to::timestamp AT TIME ZONE 'UTC') < $3
   AND pl.task_id IS NOT NULL AND pl.client_id IS NOT NULL
 ORDER BY period_end ASC, ps.employee_id ASC, pl.task_id ASC, pl.id ASC`;

const EMPLOYEE_EARNING_SELECT = `SELECT ps.tenant_id,
       ps.document_at AS occurred_at,
       ps.employee_id,
       SUM(ps.amount) AS earned,
       SUM(CASE WHEN ps.posted THEN ps.amount ELSE 0 END) AS paid
  FROM payslips ps
 WHERE ps.tenant_id = $1 AND ps.is_deleted = FALSE
   AND ps.document_at >= $2 AND ps.document_at < $3
 GROUP BY ps.tenant_id, ps.id, ps.document_at, ps.employee_id
 ORDER BY occurred_at ASC, ps.employee_id ASC, ps.id ASC`;

function logProjection(options: ResolvedFinanceOptions): void {
  logFinanceMarker(
    options.logger,
    POSTGRES_FINANCE_LOG_MARKERS.readProjection,
    "read-only projection executed",
  );
}

// START_CONTRACT: createFinanceViewReadPorts
// INPUTS: Injected client/executor and default tenant scope.
// OUTPUTS: M-033 billing/payroll/rate/ledger read ports with exact decimals and deterministic ordering.
// ERRORS: POSTGRESFINANCE_INVALID_INPUT for malformed windows or identifiers.
// END_CONTRACT: createFinanceViewReadPorts
// START_BLOCK_FINANCE_VIEW_PORTS
export function createFinanceViewReadPorts(
  rawOptions: FinanceRepositoryOptions,
): {
  readonly billing: FinanceBillingPort;
  readonly payroll: FinancePayrollPort;
  readonly rates: FinanceRatePort;
  readonly ledger: FinanceLedgerPort;
} {
  const options = resolveFinanceOptions(rawOptions);

  const billing: FinanceBillingPort = Object.freeze({
    listRevenueRows: async (query: FinanceWindowQuery): Promise<readonly FinanceRevenueRow[]> => {
      const window = requireWindow(query);
      const scope = resolveScope(options, query.tenantId);
      return runInScope(options, scope, "read", async (executor) => {
        const result = await executor.query<SqlRow>(
          `SELECT t.tenant_id,
                  ${BILLING_DATE} AS billing_date,
                  t.period_end,
                  t.client_id,
                  COALESCE(l.project_id, t.project_id) AS project_id,
                  l.task_id,
                  COALESCE(l.amount, ${EARNED_EXPRESSION}) AS billed,
                  ${EARNED_EXPRESSION} AS earned
             FROM timesheet_lines l
             JOIN timesheets t ON t.id = l.timesheet_id AND t.tenant_id = l.tenant_id
            WHERE t.tenant_id = $1 AND t.is_deleted = FALSE AND l.task_id IS NOT NULL
              AND ${BILLING_DATE} >= $2 AND ${BILLING_DATE} < $3
            ORDER BY billing_date ASC, t.client_id ASC, project_id ASC, l.task_id ASC, l.line_number ASC`,
          [scope.tenantId, window.from, window.toExclusive],
        );
        logProjection(options);
        return Object.freeze(result.rows.map(mapRevenueRow));
      });
    },

    listClientWorkRows: async (
      query: FinanceWindowQuery,
    ): Promise<readonly FinanceClientWorkRow[]> => {
      const window = requireWindow(query);
      const scope = resolveScope(options, query.tenantId);
      return runInScope(options, scope, "read", async (executor) => {
        const result = await executor.query<SqlRow>(CLIENT_WORK_SELECT, [
          scope.tenantId,
          window.from,
          window.toExclusive,
        ]);
        logProjection(options);
        return Object.freeze(result.rows.map(mapClientWorkRow));
      });
    },

    listPaymentRows: async (query: FinanceWindowQuery): Promise<readonly FinancePaymentRow[]> => {
      const window = requireWindow(query);
      const scope = resolveScope(options, query.tenantId);
      return runInScope(options, scope, "read", async (executor) => {
        const result = await executor.query<SqlRow>(PAYMENT_SELECT, [
          scope.tenantId,
          window.from,
          window.toExclusive,
        ]);
        logProjection(options);
        return Object.freeze(result.rows.map(mapPaymentRow));
      });
    },
  });

  const payroll: FinancePayrollPort = Object.freeze({
    listCostRows: async (query: FinanceWindowQuery): Promise<readonly FinanceCostRow[]> => {
      const window = requireWindow(query);
      const scope = resolveScope(options, query.tenantId);
      return runInScope(options, scope, "read", async (executor) => {
        const result = await executor.query<SqlRow>(COST_SELECT, [
          scope.tenantId,
          window.from,
          window.toExclusive,
        ]);
        logProjection(options);
        return Object.freeze(
          result.rows.map((row) => ({
            tenantId: rowString(row, "tenant_id"),
            periodEnd: rowTimestamp(row, "period_end"),
            clientId: rowString(row, "client_id"),
            projectId: rowStringOrNull(row, "project_id"),
            taskId: rowString(row, "task_id"),
            employeeId: rowString(row, "employee_id"),
            base: rowDecimal(row, "base"),
            bonus: rowDecimal(row, "bonus"),
            fixed: rowDecimal(row, "fixed"),
          })),
        );
      });
    },

    listEmployeeEarningRows: async (
      query: FinanceWindowQuery,
    ): Promise<readonly FinanceEmployeeEarningRow[]> => {
      const window = requireWindow(query);
      const scope = resolveScope(options, query.tenantId);
      return runInScope(options, scope, "read", async (executor) => {
        const result = await executor.query<SqlRow>(EMPLOYEE_EARNING_SELECT, [
          scope.tenantId,
          window.from,
          window.toExclusive,
        ]);
        logProjection(options);
        return Object.freeze(
          result.rows.map((row) => ({
            tenantId: rowString(row, "tenant_id"),
            occurredAt: rowTimestamp(row, "occurred_at"),
            employeeId: rowString(row, "employee_id"),
            earned: rowDecimal(row, "earned"),
            paid: rowDecimal(row, "paid"),
          })),
        );
      });
    },
  });

  const rates: FinanceRatePort = Object.freeze({
    resolveClientHourRate: async (query: FinanceClientRateQuery) => {
      if (typeof query.businessDate !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(query.businessDate)) {
        invalidFinanceInput("businessDate", "must be a YYYY-MM-DD date.");
      }
      const scope = resolveScope(options, query.tenantId);
      return runInScope(options, scope, "read", async (executor) => {
        const result = await executor.query<SqlRow>(
          `SELECT chr.rate
             FROM client_hour_rates chr
             JOIN contracts c ON c.id = chr.contract_id AND c.tenant_id = chr.tenant_id
            WHERE chr.tenant_id = $1 AND c.client_id = $2 AND chr.effective_date <= $3
            ORDER BY chr.effective_date DESC, chr.id ASC
            LIMIT 1`,
          [scope.tenantId, query.clientId, query.businessDate],
        );
        logProjection(options);
        const row = result.rows[0];
        return row === undefined ? null : rowDecimal(row, "rate");
      });
    },
  });

  const ledger: FinanceLedgerPort = Object.freeze({
    readTurnovers: async (
      query: FinanceLedgerQuery,
    ): Promise<readonly FinanceLedgerTurnoverRow[]> => {
      const window = requireWindow(query);
      const scope = resolveScope(options, query.tenantId);
      return runInScope(options, scope, "read", async (executor) => {
        const result = await executor.query<SqlRow>(
          `SELECT tenant_id, register, period, dimensions, resources, net_line_count
             FROM ledger_aggregates
            WHERE tenant_id = $1 AND period >= $2 AND period < $3
            ORDER BY register ASC, period ASC, dimension_key ASC`,
          [scope.tenantId, window.from, window.toExclusive],
        );
        logProjection(options);
        const rows: FinanceLedgerTurnoverRow[] = [];
        for (const row of result.rows) {
          const dimensions = parseDimensions(row);
          if (
            (query.clientId !== undefined && dimensionId(dimensions, "Клиент") !== query.clientId) ||
            (query.projectId !== undefined && dimensionId(dimensions, "Проект") !== query.projectId)
          ) {
            continue;
          }
          const resources = resourceTotals(row);
          for (const resource of Object.keys(resources).sort()) {
            const totals = resources[resource];
            if (totals === undefined) {
              continue;
            }
            rows.push(
              Object.freeze({
                register: rowString(row, "register") as LedgerRegisterName,
                resource,
                net: subtractDecimal(totals.receipt, totals.expense),
                receipt: totals.receipt,
                expense: totals.expense,
                lineCount: rowIntegerValue(row, "net_line_count"),
              }),
            );
          }
        }
        return Object.freeze(rows);
      });
    },
  });

  return Object.freeze({ billing, payroll, rates, ledger });
}
// END_BLOCK_FINANCE_VIEW_PORTS

// ---------------------------------------------------------------------------
// Reporting ports (M-053)
// ---------------------------------------------------------------------------

function mapReportRevenueRow(row: SqlRow): ReportRevenueRow {
  return {
    tenantId: rowString(row, "tenant_id"),
    billingDate: rowTimestamp(row, "billing_date"),
    periodEnd: rowTimestamp(row, "period_end"),
    clientId: rowString(row, "client_id"),
    clientName: rowString(row, "client_name"),
    projectId: rowStringOrNull(row, "project_id"),
    projectName: rowStringOrNull(row, "project_name"),
    assignmentId: rowStringOrNull(row, "assignment_id"),
    assignmentName: rowStringOrNull(row, "assignment_name"),
    taskId: rowString(row, "task_id"),
    billed: rowDecimal(row, "billed"),
    earned: rowDecimal(row, "earned"),
  };
}

function mapReportCostRow(row: SqlRow): ReportCostRow {
  return {
    tenantId: rowString(row, "tenant_id"),
    periodEnd: rowTimestamp(row, "period_end"),
    clientId: rowString(row, "client_id"),
    projectId: rowStringOrNull(row, "project_id"),
    assignmentId: rowStringOrNull(row, "assignment_id"),
    taskId: rowString(row, "task_id"),
    employeeId: rowString(row, "employee_id"),
    base: rowDecimal(row, "base"),
    bonus: rowDecimal(row, "bonus"),
    fixed: rowDecimal(row, "fixed"),
  };
}

function mapReportEmployeeEarningRow(row: SqlRow): ReportEmployeeEarningRow {
  return {
    tenantId: rowString(row, "tenant_id"),
    billingDate: rowTimestamp(row, "billing_date"),
    employeeId: rowString(row, "employee_id"),
    employeeName: rowString(row, "employee_name"),
    participationType: rowString(row, "participation_type") as ReportEmployeeEarningRow["participationType"],
    timeWithoutPayslipHours: rowDecimal(row, "time_without_payslip_hours"),
    rate: rowDecimalOrNull(row, "rate"),
    earnedWithPayslip: rowDecimal(row, "earned_with_payslip"),
  };
}

function mapReportClientWorkRow(row: SqlRow): ReportClientWorkRow {
  return {
    ...mapClientWorkRow(row),
    clientName: rowString(row, "client_name"),
    projectName: rowStringOrNull(row, "project_name"),
  };
}

function mapReportPaymentRow(row: SqlRow): ReportPaymentRow {
  return {
    tenantId: rowString(row, "tenant_id"),
    billingDate: rowTimestamp(row, "billing_date"),
    timesheetId: rowStringOrNull(row, "timesheet_id"),
    taskId: rowString(row, "task_id"),
    clientId: rowString(row, "client_id"),
    clientName: rowString(row, "client_name"),
    projectId: rowStringOrNull(row, "project_id"),
    projectName: rowStringOrNull(row, "project_name"),
    rfcId: rowStringOrNull(row, "rfc_id"),
    rfcName: rowStringOrNull(row, "rfc_name"),
    rfcDescription: rowStringOrNull(row, "rfc_description"),
    rfcCreatedAt: rowTimestampOrNull(row, "rfc_created_at"),
    rfcResponsibleId: rowStringOrNull(row, "rfc_responsible_id"),
    rfcResponsibleName: rowStringOrNull(row, "rfc_responsible_name"),
    rfcStatus: rowStringOrNull(row, "rfc_status"),
    rfcSystemName: rowStringOrNull(row, "rfc_system_name"),
    rfcClosed: rowBoolean(row, "rfc_closed"),
    taskStatus: rowStringOrNull(row, "task_status"),
    timesheetStatus: rowStringOrNull(row, "timesheet_status") as ReportPaymentRow["timesheetStatus"],
    paid: rowBoolean(row, "paid"),
    payslipId: rowStringOrNull(row, "payslip_id"),
    payslipStatus: rowStringOrNull(row, "payslip_status"),
    billed: rowDecimal(row, "billed"),
    paidAmount: rowDecimal(row, "paid_amount"),
  };
}

function mapReportParticipationRow(row: SqlRow): ReportParticipationRow {
  return {
    tenantId: rowString(row, "tenant_id"),
    billingDate: rowTimestamp(row, "billing_date"),
    taskId: rowString(row, "task_id"),
    taskStatus: rowStringOrNull(row, "task_status"),
    employeeId: rowString(row, "employee_id"),
    participationType: rowString(row, "participation_type") as ReportParticipationRow["participationType"],
    minutes: rowBigInt(row, "minutes"),
    payslipId: rowStringOrNull(row, "payslip_id"),
    payslipStatus: rowStringOrNull(row, "payslip_status"),
  };
}

// START_CONTRACT: createReportingReadPorts
// INPUTS: Injected client/executor and default tenant scope.
// OUTPUTS: ReportingPorts whose statements are read-only SELECT projections with explicit columns.
// ERRORS: POSTGRESFINANCE_INVALID_INPUT for malformed windows/queries.
// END_CONTRACT: createReportingReadPorts
// START_BLOCK_REPORTING_PORTS
export function createReportingReadPorts(
  rawOptions: FinanceRepositoryOptions,
): ReportingPorts {
  const options = resolveFinanceOptions(rawOptions);

  const ledgerPort: ReportingLedgerPort = Object.freeze({
    listTurnovers: async (query: ReportLedgerQuery): Promise<readonly ReportLedgerRow[]> => {
      const window = requireWindow(query);
      if (!Array.isArray(query.resources) || typeof query.register !== "string") {
        invalidFinanceInput("ledgerQuery", "must carry a register and a resource list.");
      }
      const scope = resolveScope(options, query.tenantId);
      return runInScope(options, scope, "read", async (executor) => {
        const result = await executor.query<SqlRow>(
          `SELECT tenant_id, register, period, dimensions, resources, net_line_count
             FROM ledger_aggregates
            WHERE tenant_id = $1 AND register = $2 AND period >= $3 AND period < $4
            ORDER BY period ASC, dimension_key ASC`,
          [scope.tenantId, query.register, window.from, window.toExclusive],
        );
        const rows: ReportLedgerRow[] = [];
        const names = await resolveDimensionNames(executor, scope.tenantId, result.rows);
        for (const row of result.rows) {
          const dimensions = parseDimensions(row);
          const resources = resourceTotals(row);
          const clientId = dimensionId(dimensions, "Клиент");
          const projectId = dimensionId(dimensions, "Проект");
          for (const resource of [...query.resources].sort()) {
            const totals = resources[resource];
            if (totals === undefined) {
              continue;
            }
            rows.push(
              Object.freeze({
                tenantId: rowString(row, "tenant_id"),
                register: rowString(row, "register") as LedgerRegisterName,
                resource,
                clientId,
                clientName: clientId === null ? null : names.clients.get(clientId) ?? null,
                projectId,
                projectName: projectId === null ? null : names.projects.get(projectId) ?? null,
                periodEnd: rowTimestamp(row, "period"),
                amount: subtractDecimal(totals.receipt, totals.expense),
              }),
            );
          }
        }
        logProjection(options);
        return Object.freeze(rows);
      });
    },
  });

  const financePort: ReportingFinancePort = Object.freeze({
    listRevenueRows: async (
      query: ReportingWindowQuery,
    ): Promise<readonly ReportRevenueRow[]> => {
      const window = requireWindow(query);
      const scope = resolveScope(options, query.tenantId);
      return runInScope(options, scope, "read", async (executor) => {
        const result = await executor.query<SqlRow>(
          `SELECT t.tenant_id,
                  ${BILLING_DATE} AS billing_date,
                  t.period_end,
                  t.client_id,
                  c.name AS client_name,
                  COALESCE(l.project_id, t.project_id) AS project_id,
                  p.name AS project_name,
                  l.rfc_id AS assignment_id,
                  r.name AS assignment_name,
                  l.task_id,
                  COALESCE(l.amount, ${EARNED_EXPRESSION}) AS billed,
                  ${EARNED_EXPRESSION} AS earned
             FROM timesheet_lines l
             JOIN timesheets t ON t.id = l.timesheet_id AND t.tenant_id = l.tenant_id
             JOIN counterparties c ON c.id = t.client_id AND c.tenant_id = t.tenant_id
             LEFT JOIN projects p ON p.id = COALESCE(l.project_id, t.project_id) AND p.tenant_id = t.tenant_id
             LEFT JOIN rfcs r ON r.id = l.rfc_id AND r.tenant_id = l.tenant_id
            WHERE t.tenant_id = $1 AND t.is_deleted = FALSE AND l.task_id IS NOT NULL
              AND ${BILLING_DATE} >= $2 AND ${BILLING_DATE} < $3
            ORDER BY billing_date ASC, t.client_id ASC, project_id ASC, l.task_id ASC, l.line_number ASC`,
          [scope.tenantId, window.from, window.toExclusive],
        );
        logProjection(options);
        return Object.freeze(result.rows.map(mapReportRevenueRow));
      });
    },

    resolveClientHourRate: async (query: ReportingRateQuery) => {
      if (typeof query.businessDate !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(query.businessDate)) {
        invalidFinanceInput("businessDate", "must be a YYYY-MM-DD date.");
      }
      const scope = resolveScope(options, query.tenantId);
      return runInScope(options, scope, "read", async (executor) => {
        const result = await executor.query<SqlRow>(
          `SELECT chr.rate
             FROM client_hour_rates chr
             JOIN contracts c ON c.id = chr.contract_id AND c.tenant_id = chr.tenant_id
            WHERE chr.tenant_id = $1 AND c.client_id = $2 AND chr.effective_date <= $3
            ORDER BY chr.effective_date DESC, chr.id ASC
            LIMIT 1`,
          [scope.tenantId, query.clientId, query.businessDate],
        );
        logProjection(options);
        const row = result.rows[0];
        return row === undefined ? null : rowDecimal(row, "rate");
      });
    },
  });

  const billingPort: ReportingBillingPort = Object.freeze({
    listClientWorkRows: async (
      query: ReportingWindowQuery,
    ): Promise<readonly ReportClientWorkRow[]> => {
      const window = requireWindow(query);
      const scope = resolveScope(options, query.tenantId);
      return runInScope(options, scope, "read", async (executor) => {
        const result = await executor.query<SqlRow>(
          `SELECT t.tenant_id,
                  MIN(${BILLING_DATE}) AS billing_date,
                  l.task_id,
                  t.client_id,
                  c.name AS client_name,
                  COALESCE(l.project_id, t.project_id) AS project_id,
                  p.name AS project_name,
                  SUM(l.client_minutes)::bigint AS client_minutes,
                  SUM(l.billing_minutes)::bigint AS billed_client_minutes,
                  (ARRAY_AGG(t.status ORDER BY t.document_at DESC, t.id ASC))[1] AS timesheet_status,
                  TRUE AS has_timesheet,
                  COALESCE(SUM(CASE WHEN t.payment_at IS NOT NULL THEN COALESCE(l.amount, 0) ELSE 0 END), 0) AS paid_amount
             FROM timesheet_lines l
             JOIN timesheets t ON t.id = l.timesheet_id AND t.tenant_id = l.tenant_id
             JOIN counterparties c ON c.id = t.client_id AND c.tenant_id = t.tenant_id
             LEFT JOIN projects p ON p.id = COALESCE(l.project_id, t.project_id) AND p.tenant_id = t.tenant_id
            WHERE t.tenant_id = $1 AND t.is_deleted = FALSE AND l.task_id IS NOT NULL
              AND ${BILLING_DATE} >= $2 AND ${BILLING_DATE} < $3
            GROUP BY t.tenant_id, l.task_id, t.client_id, c.name, COALESCE(l.project_id, t.project_id), p.name
            ORDER BY billing_date ASC, t.client_id ASC, project_id ASC, l.task_id ASC`,
          [scope.tenantId, window.from, window.toExclusive],
        );
        logProjection(options);
        return Object.freeze(result.rows.map(mapReportClientWorkRow));
      });
    },

    listPaymentRows: async (
      query: ReportingWindowQuery,
    ): Promise<readonly ReportPaymentRow[]> => {
      const window = requireWindow(query);
      const scope = resolveScope(options, query.tenantId);
      return runInScope(options, scope, "read", async (executor) => {
        const result = await executor.query<SqlRow>(
          `SELECT t.tenant_id,
                  ${BILLING_DATE} AS billing_date,
                  t.id AS timesheet_id,
                  l.task_id,
                  t.client_id,
                  c.name AS client_name,
                  COALESCE(l.project_id, t.project_id) AS project_id,
                  p.name AS project_name,
                  l.rfc_id,
                  r.name AS rfc_name,
                  r.description AS rfc_description,
                  r.created_at AS rfc_created_at,
                  r.responsible_employee_id AS rfc_responsible_id,
                  re.name AS rfc_responsible_name,
                  r.status AS rfc_status,
                  s.name AS rfc_system_name,
                  (r.id IS NOT NULL AND r.status = 'Закрыт') AS rfc_closed,
                  tk.status AS task_status,
                  t.status AS timesheet_status,
                  (t.payment_at IS NOT NULL) AS paid,
                  lateral_payroll.payslip_id,
                  lateral_payroll.payslip_status,
                  COALESCE(l.amount, ${EARNED_EXPRESSION}) AS billed,
                  CASE WHEN t.payment_at IS NOT NULL THEN COALESCE(l.amount, 0) ELSE 0 END AS paid_amount
             FROM timesheet_lines l
             JOIN timesheets t ON t.id = l.timesheet_id AND t.tenant_id = l.tenant_id
             JOIN counterparties c ON c.id = t.client_id AND c.tenant_id = t.tenant_id
             LEFT JOIN projects p ON p.id = COALESCE(l.project_id, t.project_id) AND p.tenant_id = t.tenant_id
             LEFT JOIN tasks tk ON tk.id = l.task_id AND tk.tenant_id = t.tenant_id
             LEFT JOIN rfcs r ON r.id = l.rfc_id AND r.tenant_id = l.tenant_id
             LEFT JOIN client_systems s ON s.id = r.system_id AND s.tenant_id = r.tenant_id
             LEFT JOIN employees re ON re.id = r.responsible_employee_id AND re.tenant_id = r.tenant_id
             LEFT JOIN LATERAL (
               SELECT ps.id AS payslip_id, ps.status AS payslip_status
                 FROM payslip_lines pl
                 JOIN payslips ps ON ps.id = pl.payslip_id AND ps.tenant_id = pl.tenant_id
                WHERE pl.tenant_id = t.tenant_id AND pl.task_id = l.task_id AND ps.is_deleted = FALSE
                ORDER BY ps.document_at DESC, ps.id ASC
                LIMIT 1
             ) AS lateral_payroll ON TRUE
            WHERE t.tenant_id = $1 AND t.is_deleted = FALSE AND l.task_id IS NOT NULL
              AND ${BILLING_DATE} >= $2 AND ${BILLING_DATE} < $3
            ORDER BY billing_date ASC, t.client_id ASC, project_id ASC, l.task_id ASC, l.line_number ASC`,
          [scope.tenantId, window.from, window.toExclusive],
        );
        logProjection(options);
        return Object.freeze(result.rows.map(mapReportPaymentRow));
      });
    },

    listParticipationRows: async (
      query: ReportingWindowQuery,
    ): Promise<readonly ReportParticipationRow[]> => {
      const window = requireWindow(query);
      const scope = resolveScope(options, query.tenantId);
      return runInScope(options, scope, "read", async (executor) => {
        const result = await executor.query<SqlRow>(
          `SELECT t.tenant_id,
                  ${BILLING_DATE} AS billing_date,
                  l.task_id,
                  tk.status AS task_status,
                  l.responsible_id AS employee_id,
                  'Ответственный' AS participation_type,
                  l.responsible_minutes::bigint AS minutes,
                  lateral_payroll.payslip_id,
                  lateral_payroll.payslip_status
             FROM timesheet_lines l
             JOIN timesheets t ON t.id = l.timesheet_id AND t.tenant_id = l.tenant_id
             LEFT JOIN tasks tk ON tk.id = l.task_id AND tk.tenant_id = t.tenant_id
             LEFT JOIN LATERAL (
               SELECT ps.id AS payslip_id, ps.status AS payslip_status
                 FROM payslip_lines pl
                 JOIN payslips ps ON ps.id = pl.payslip_id AND ps.tenant_id = pl.tenant_id
                WHERE pl.tenant_id = t.tenant_id AND pl.task_id = l.task_id AND ps.is_deleted = FALSE
                ORDER BY ps.document_at DESC, ps.id ASC
                LIMIT 1
             ) AS lateral_payroll ON TRUE
            WHERE t.tenant_id = $1 AND t.is_deleted = FALSE AND l.task_id IS NOT NULL
              AND l.responsible_id IS NOT NULL AND l.responsible_minutes > 0
              AND ${BILLING_DATE} >= $2 AND ${BILLING_DATE} < $3
            UNION ALL
            SELECT t.tenant_id,
                   ${BILLING_DATE} AS billing_date,
                   l.task_id,
                   tk.status AS task_status,
                   tk.executor_employee_id AS employee_id,
                   'Исполнитель' AS participation_type,
                   l.executor_minutes::bigint AS minutes,
                   lateral_payroll.payslip_id,
                   lateral_payroll.payslip_status
             FROM timesheet_lines l
             JOIN timesheets t ON t.id = l.timesheet_id AND t.tenant_id = l.tenant_id
             LEFT JOIN tasks tk ON tk.id = l.task_id AND tk.tenant_id = t.tenant_id
             LEFT JOIN LATERAL (
               SELECT ps.id AS payslip_id, ps.status AS payslip_status
                 FROM payslip_lines pl
                 JOIN payslips ps ON ps.id = pl.payslip_id AND ps.tenant_id = pl.tenant_id
                WHERE pl.tenant_id = t.tenant_id AND pl.task_id = l.task_id AND ps.is_deleted = FALSE
                ORDER BY ps.document_at DESC, ps.id ASC
                LIMIT 1
             ) AS lateral_payroll ON TRUE
            WHERE t.tenant_id = $1 AND t.is_deleted = FALSE AND l.task_id IS NOT NULL
              AND tk.executor_employee_id IS NOT NULL AND l.executor_minutes > 0
              AND ${BILLING_DATE} >= $2 AND ${BILLING_DATE} < $3
            ORDER BY billing_date ASC, task_id ASC, participation_type ASC`,
          [scope.tenantId, window.from, window.toExclusive],
        );
        logProjection(options);
        return Object.freeze(result.rows.map(mapReportParticipationRow));
      });
    },
  });

  const payrollPort: ReportingPayrollPort = Object.freeze({
    listCostRows: async (query: ReportingWindowQuery): Promise<readonly ReportCostRow[]> => {
      const window = requireWindow(query);
      const scope = resolveScope(options, query.tenantId);
      return runInScope(options, scope, "read", async (executor) => {
        const result = await executor.query<SqlRow>(
          `SELECT ps.tenant_id,
                  (ps.period_to::timestamp AT TIME ZONE 'UTC') AS period_end,
                  pl.client_id,
                  pl.project_id,
                  pl.rfc_id AS assignment_id,
                  pl.task_id,
                  ps.employee_id,
                  pl.base_amount AS base,
                  pl.bonus_amount AS bonus,
                  pl.fixed_allocation AS fixed
             FROM payslip_lines pl
             JOIN payslips ps ON ps.id = pl.payslip_id AND ps.tenant_id = pl.tenant_id
            WHERE ps.tenant_id = $1 AND ps.is_deleted = FALSE
              AND (ps.period_to::timestamp AT TIME ZONE 'UTC') >= $2
              AND (ps.period_to::timestamp AT TIME ZONE 'UTC') < $3
              AND pl.task_id IS NOT NULL AND pl.client_id IS NOT NULL
            ORDER BY period_end ASC, ps.employee_id ASC, pl.task_id ASC, pl.id ASC`,
          [scope.tenantId, window.from, window.toExclusive],
        );
        logProjection(options);
        return Object.freeze(result.rows.map(mapReportCostRow));
      });
    },

    listEmployeeEarningRows: async (
      query: ReportingWindowQuery,
    ): Promise<readonly ReportEmployeeEarningRow[]> => {
      const window = requireWindow(query);
      const scope = resolveScope(options, query.tenantId);
      return runInScope(options, scope, "read", async (executor) => {
        const result = await executor.query<SqlRow>(
          `SELECT ps.tenant_id,
                  ps.document_at AS billing_date,
                  ps.employee_id,
                  COALESCE(e.name, e.last_name || ' ' || e.first_name) AS employee_name,
                  pl.participation_type,
                  ROUND(SUM(pl.minutes)::numeric / 60, 2) AS time_without_payslip_hours,
                  MAX(pl.rate) AS rate,
                  SUM(CASE WHEN ps.posted THEN 0 ELSE pl.base_amount + pl.bonus_amount + pl.fixed_allocation END) AS earned_with_payslip
             FROM payslip_lines pl
             JOIN payslips ps ON ps.id = pl.payslip_id AND ps.tenant_id = pl.tenant_id
             LEFT JOIN employees e ON e.id = ps.employee_id AND e.tenant_id = ps.tenant_id
            WHERE ps.tenant_id = $1 AND ps.is_deleted = FALSE
              AND pl.participation_type IS NOT NULL
              AND ps.document_at >= $2 AND ps.document_at < $3
            GROUP BY ps.tenant_id, ps.id, ps.document_at, ps.employee_id, e.name, e.last_name,
                     e.first_name, pl.participation_type
            ORDER BY billing_date ASC, ps.employee_id ASC, pl.participation_type ASC`,
          [scope.tenantId, window.from, window.toExclusive],
        );
        logProjection(options);
        return Object.freeze(result.rows.map(mapReportEmployeeEarningRow));
      });
    },
  });

  const tasksPort: ReportingTaskPort = Object.freeze({
    listTasks: async (query: ReportingWindowQuery): Promise<readonly ReportTaskRow[]> => {
      const window = requireWindow(query);
      const scope = resolveScope(options, query.tenantId);
      return runInScope(options, scope, "read", async (executor) => {
        const result = await executor.query<SqlRow>(
          `SELECT tk.tenant_id,
                  tk.id AS task_id,
                  tk.name AS task_name,
                  tk.client_id,
                  c.name AS client_name,
                  tk.project_id,
                  p.name AS project_name,
                  tk.rfc_id,
                  NULL::uuid AS sub_project_id,
                  tk.status,
                  tk.is_deleted AS deleted,
                  tk.author_id,
                  tk.responsible_employee_id AS responsible_id,
                  tk.executor_employee_id AS executor_id,
                  COALESCE(tk.billing_at, tk.created_at) AS billing_date,
                  tk.created_at,
                  COALESCE(
                    (SELECT ARRAY_AGG(DISTINCT t2.id ORDER BY t2.id)
                       FROM timesheet_lines l2
                       JOIN timesheets t2 ON t2.id = l2.timesheet_id AND t2.tenant_id = l2.tenant_id
                      WHERE l2.tenant_id = tk.tenant_id AND l2.task_id = tk.id AND t2.is_deleted = FALSE),
                    ARRAY[]::uuid[]
                  ) AS timesheet_ids
             FROM tasks tk
             JOIN counterparties c ON c.id = tk.client_id AND c.tenant_id = tk.tenant_id
             LEFT JOIN projects p ON p.id = tk.project_id AND p.tenant_id = tk.tenant_id
            WHERE tk.tenant_id = $1
              AND COALESCE(tk.billing_at, tk.created_at) >= $2
              AND COALESCE(tk.billing_at, tk.created_at) < $3
            ORDER BY billing_date ASC, tk.id ASC`,
          [scope.tenantId, window.from, window.toExclusive],
        );
        logProjection(options);
        return Object.freeze(
          result.rows.map((row) => ({
            tenantId: rowString(row, "tenant_id"),
            taskId: rowString(row, "task_id"),
            taskName: rowString(row, "task_name"),
            clientId: rowString(row, "client_id"),
            clientName: rowString(row, "client_name"),
            projectId: rowStringOrNull(row, "project_id"),
            projectName: rowStringOrNull(row, "project_name"),
            rfcId: rowStringOrNull(row, "rfc_id"),
            subProjectId: rowStringOrNull(row, "sub_project_id"),
            status: rowString(row, "status"),
            deleted: rowBoolean(row, "deleted"),
            authorId: rowStringOrNull(row, "author_id"),
            responsibleId: rowStringOrNull(row, "responsible_id"),
            executorId: rowStringOrNull(row, "executor_id"),
            billingDate: rowTimestampOrNull(row, "billing_date"),
            createdAt: rowTimestampOrNull(row, "created_at"),
            timesheetIds: Object.freeze(
              (rowJson(row, "timesheet_ids") as readonly string[]).map((value) => String(value)),
            ),
          })),
        );
      });
    },

    listRfcs: async (query: ReportingWindowQuery): Promise<readonly ReportRfcRow[]> => {
      const window = requireWindow(query);
      const scope = resolveScope(options, query.tenantId);
      return runInScope(options, scope, "read", async (executor) => {
        const result = await executor.query<SqlRow>(
          `SELECT r.tenant_id, r.id AS rfc_id, r.name, r.client_id, c.name AS client_name,
                  r.responsible_employee_id AS responsible_id,
                  e.name AS responsible_name,
                  r.status, r.is_deleted AS deleted, r.description, r.created_at,
                  s.name AS system_name
             FROM rfcs r
             JOIN counterparties c ON c.id = r.client_id AND c.tenant_id = r.tenant_id
             LEFT JOIN employees e ON e.id = r.responsible_employee_id AND e.tenant_id = r.tenant_id
             LEFT JOIN client_systems s ON s.id = r.system_id AND s.tenant_id = r.tenant_id
            WHERE r.tenant_id = $1 AND r.created_at >= $2 AND r.created_at < $3
            ORDER BY r.created_at ASC, r.id ASC`,
          [scope.tenantId, window.from, window.toExclusive],
        );
        logProjection(options);
        return Object.freeze(
          result.rows.map((row) => ({
            tenantId: rowString(row, "tenant_id"),
            rfcId: rowString(row, "rfc_id"),
            name: rowString(row, "name"),
            clientId: rowString(row, "client_id"),
            clientName: rowString(row, "client_name"),
            responsibleId: rowStringOrNull(row, "responsible_id"),
            responsibleName: rowStringOrNull(row, "responsible_name"),
            status: rowString(row, "status"),
            deleted: rowBoolean(row, "deleted"),
            description: rowStringOrNull(row, "description"),
            createdAt: rowTimestamp(row, "created_at"),
            systemName: rowStringOrNull(row, "system_name"),
          })),
        );
      });
    },

    listProjects: async (query: ReportingWindowQuery): Promise<readonly ReportProjectRow[]> => {
      const window = requireWindow(query);
      const scope = resolveScope(options, query.tenantId);
      return runInScope(options, scope, "read", async (executor) => {
        const result = await executor.query<SqlRow>(
          `SELECT p.tenant_id, p.id AS project_id,
                  COALESCE(p.human_number, p.name) AS number,
                  p.client_id, c.name AS client_name,
                  COALESCE(o.name, c.name) AS firm,
                  ct.contract_type,
                  e.name AS responsible_name,
                  p.required_date, p.description, p.status, p.status_date,
                  p.signing_date, p.next_contact_date
             FROM projects p
             JOIN counterparties c ON c.id = p.client_id AND c.tenant_id = p.tenant_id
             LEFT JOIN organizations o ON o.id = p.organization_id AND o.tenant_id = p.tenant_id
             LEFT JOIN contracts ct ON ct.id = p.contract_id AND ct.tenant_id = p.tenant_id
             LEFT JOIN employees e ON e.id = p.responsible_employee_id AND e.tenant_id = p.tenant_id
            WHERE p.tenant_id = $1 AND p.created_at >= $2 AND p.created_at < $3
            ORDER BY p.created_at ASC, p.id ASC`,
          [scope.tenantId, window.from, window.toExclusive],
        );
        logProjection(options);
        return Object.freeze(
          result.rows.map((row) => ({
            tenantId: rowString(row, "tenant_id"),
            projectId: rowString(row, "project_id"),
            number: rowString(row, "number"),
            clientId: rowString(row, "client_id"),
            clientName: rowString(row, "client_name"),
            firm: rowString(row, "firm"),
            contractType: rowStringOrNull(row, "contract_type"),
            responsibleName: rowStringOrNull(row, "responsible_name"),
            requiredDate: rowDateStringOrNull(row, "required_date"),
            description: rowStringOrNull(row, "description"),
            status: rowString(row, "status"),
            date: rowDateString(row, "status_date"),
            signedAt: rowDateStringOrNull(row, "signing_date"),
            nextContactAt: rowDateStringOrNull(row, "next_contact_date"),
          })),
        );
      });
    },

    listSystems: async (query: ReportingWindowQuery): Promise<readonly ReportSystemRow[]> => {
      const window = requireWindow(query);
      const scope = resolveScope(options, query.tenantId);
      return runInScope(options, scope, "read", async (executor) => {
        const result = await executor.query<SqlRow>(
          `SELECT s.tenant_id, s.id AS system_id, s.name AS system_name, s.client_id, c.name AS client_name,
                  member.employee_id AS responsible_id, e.name AS responsible_name,
                  (e.dismissal_date IS NOT NULL) AS manager_terminated
             FROM client_systems s
             JOIN counterparties c ON c.id = s.client_id AND c.tenant_id = s.tenant_id
             LEFT JOIN LATERAL (
               SELECT stm.employee_id
                 FROM system_team_members stm
                WHERE stm.tenant_id = s.tenant_id AND stm.system_id = s.id
                ORDER BY stm.role ASC, stm.employee_id ASC
                LIMIT 1
             ) AS member ON TRUE
             LEFT JOIN employees e ON e.id = member.employee_id AND e.tenant_id = s.tenant_id
            WHERE s.tenant_id = $1 AND s.created_at >= $2 AND s.created_at < $3
            ORDER BY s.created_at ASC, s.id ASC`,
          [scope.tenantId, window.from, window.toExclusive],
        );
        logProjection(options);
        return Object.freeze(
          result.rows.map((row) => ({
            tenantId: rowString(row, "tenant_id"),
            systemId: rowString(row, "system_id"),
            systemName: rowString(row, "system_name"),
            clientId: rowString(row, "client_id"),
            clientName: rowString(row, "client_name"),
            responsibleId: rowStringOrNull(row, "responsible_id"),
            responsibleName: rowStringOrNull(row, "responsible_name"),
            managerTerminated: rowBoolean(row, "manager_terminated"),
          })),
        );
      });
    },
  });

  const workforcePort: ReportingWorkforcePort = Object.freeze({
    listEmployees: async (
      query: Readonly<{ readonly tenantId: string }>,
    ): Promise<readonly ReportEmployeeRow[]> => {
      const scope = resolveScope(options, query.tenantId);
      return runInScope(options, scope, "read", async (executor) => {
        const result = await executor.query<SqlRow>(
          `SELECT tenant_id, id AS employee_id,
                  COALESCE(name, last_name || ' ' || first_name) AS name,
                  (dismissal_date IS NOT NULL) AS terminated
             FROM employees
            WHERE tenant_id = $1
            ORDER BY name ASC, id ASC`,
          [scope.tenantId],
        );
        logProjection(options);
        return Object.freeze(
          result.rows.map((row) => ({
            tenantId: rowString(row, "tenant_id"),
            employeeId: rowString(row, "employee_id"),
            name: rowString(row, "name"),
            terminated: rowBoolean(row, "terminated"),
          })),
        );
      });
    },
  });

  const calendarPort: ReportingCalendarPort = Object.freeze({
    resolveRange: async (query: Readonly<{
      readonly tenantId: string;
      readonly from: string;
      readonly to: string;
    }>): Promise<readonly ReportCalendarDay[]> => {
      if (
        typeof query.from !== "string" ||
        typeof query.to !== "string" ||
        !/^\d{4}-\d{2}-\d{2}$/.test(query.from) ||
        !/^\d{4}-\d{2}-\d{2}$/.test(query.to)
      ) {
        invalidFinanceInput("calendarRange", "must carry YYYY-MM-DD from/to dates.");
      }
      const scope = resolveScope(options, query.tenantId);
      return runInScope(options, scope, "read", async (executor) => {
        const result = await executor.query<SqlRow>(
          `SELECT calendar_date, day_type, working_day
             FROM production_calendar_days
            WHERE tenant_id = $1 AND calendar_date >= $2::date AND calendar_date <= $3::date
            ORDER BY calendar_date ASC`,
          [scope.tenantId, query.from, query.to],
        );
        logProjection(options);
        return Object.freeze(
          result.rows.map((row) => {
            const dayType = rowString(row, "day_type");
            const workingDay = rowBoolean(row, "working_day");
            return {
              date: rowDateString(row, "calendar_date"),
              dayType: dayType as ReportCalendarDay["dayType"],
              workingDay,
              shortened: dayType.includes("Сокращ"),
              nonWorking: !workingDay,
            };
          }),
        );
      });
    },
  });

  return Object.freeze({
    ledger: ledgerPort,
    billing: billingPort,
    payroll: payrollPort,
    finance: financePort,
    tasks: tasksPort,
    workforce: workforcePort,
    calendar: calendarPort,
  });
}
// END_BLOCK_REPORTING_PORTS

// ---------------------------------------------------------------------------
// Shared jsonb projection helpers
// ---------------------------------------------------------------------------

function parseDimensions(row: SqlRow): readonly LedgerDimensionValue[] {
  const raw = rowJson(row, "dimensions");
  if (!Array.isArray(raw)) {
    invalidFinanceInput("dimensions", "must be a JSON dimension array.");
  }
  return Object.freeze(
    raw.map((entry) => {
      if (entry === null || typeof entry !== "object" || Array.isArray(entry)) {
        invalidFinanceInput("dimensions", "must contain dimension objects.");
      }
      const record = entry as Record<string, unknown>;
      const id = record["id"];
      if (typeof record["name"] !== "string" || typeof record["type"] !== "string") {
        invalidFinanceInput("dimensions", "must contain named, typed dimensions.");
      }
      return Object.freeze({
        name: record["name"],
        type: record["type"] as LedgerDimensionValue["type"],
        id: (id === null || typeof id === "string" ? id : null) as string | null,
      });
    }),
  );
}

function dimensionId(
  dimensions: readonly LedgerDimensionValue[],
  name: string,
): string | null {
  for (const dimension of dimensions) {
    if (dimension.name === name) {
      return dimension.id;
    }
  }
  return null;
}

function resourceTotals(row: SqlRow): Readonly<Record<string, { receipt: Decimal; expense: Decimal }>> {
  const raw = rowJson(row, "resources");
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    invalidFinanceInput("resources", "must be a JSON resource totals object.");
  }
  const parsed: Record<string, { receipt: Decimal; expense: Decimal }> = {};
  for (const [name, value] of Object.entries(raw as Record<string, unknown>)) {
    if (value === null || typeof value !== "object" || Array.isArray(value)) {
      invalidFinanceInput("resources", "must contain receipt/expense totals.");
    }
    const record = value as Record<string, unknown>;
    if (typeof record["receipt"] !== "string" || typeof record["expense"] !== "string") {
      invalidFinanceInput("resources", "must contain exact receipt/expense strings.");
    }
    parsed[name] = {
      receipt: parseDecimal(record["receipt"]),
      expense: parseDecimal(record["expense"]),
    };
  }
  return Object.freeze(parsed);
}

function rowIntegerValue(row: SqlRow, key: string): number {
  const value = row[key];
  if (typeof value === "number" && Number.isInteger(value)) {
    return value;
  }
  if (typeof value === "string" && /^-?\d+$/.test(value)) {
    return Number.parseInt(value, 10);
  }
  return invalidFinanceInput(key, "must be a database integer value.");
}

async function resolveDimensionNames(
  executor: PgExecutor,
  tenantId: string,
  rows: readonly SqlRow[],
): Promise<{
  readonly clients: ReadonlyMap<string, string>;
  readonly projects: ReadonlyMap<string, string>;
}> {
  const clientIds = new Set<string>();
  const projectIds = new Set<string>();
  for (const row of rows) {
    const dimensions = parseDimensions(row);
    const clientId = dimensionId(dimensions, "Клиент");
    const projectId = dimensionId(dimensions, "Проект");
    if (clientId !== null) clientIds.add(clientId);
    if (projectId !== null) projectIds.add(projectId);
  }
  const clients = new Map<string, string>();
  const projects = new Map<string, string>();
  if (clientIds.size > 0) {
    const result = await executor.query<SqlRow>(
      "SELECT id, name FROM counterparties WHERE tenant_id = $1 AND id = ANY($2::uuid[]) ORDER BY id ASC",
      [tenantId, [...clientIds]],
    );
    for (const row of result.rows) {
      clients.set(rowString(row, "id"), rowString(row, "name"));
    }
  }
  if (projectIds.size > 0) {
    const result = await executor.query<SqlRow>(
      "SELECT id, name FROM projects WHERE tenant_id = $1 AND id = ANY($2::uuid[]) ORDER BY id ASC",
      [tenantId, [...projectIds]],
    );
    for (const row of result.rows) {
      projects.set(rowString(row, "id"), rowString(row, "name"));
    }
  }
  return Object.freeze({ clients, projects });
}
