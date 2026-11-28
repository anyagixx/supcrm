// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Implement the M-032 payslip aggregate/history and RFC payment-register SQL ports.
// SCOPE: Payslips, typed payslip lines, immutable history snapshots and the RFCДляОплаты link projection,
//        all with exact money/minutes and version guards.
// DEPENDS: M-002 PgExecutor/Decimal; M-032 payroll ports; M-060 payslips/payslip_lines/history_entries/
//          rfc_payment_registrations tables.
// LINKS: docs/modules/M-063.xml; docs/verification/V-M-063.xml
// END_MODULE_CONTRACT

// START_MODULE_MAP
// createPayslipRepository -> PayslipRepository with typed line kinds and exact numeric mapping
// createPayslipHistoryRepository -> PayslipHistoryRepository over append-only history_entries
// createPayrollRfcPaymentPort -> PayrollRfcPaymentPort; links persist on payslip RFC lines because the
//                                fixed schema has no payslip pointer on rfc_payment_registrations
// mapPayslip / insertPayslipLines -> deterministic aggregate conversion and persistence
// END_MODULE_MAP

// START_CHANGE_SUMMARY
// - Add the PostgreSQL payslip repository with exact decimal totals and bigint participation minutes.
// - Persist all four line kinds via payslip_lines.details JSONB while preserving line ordering.
// - Store RFC payment links as a bounded marker on the payslip RFC line and update only existing
//   rfc_payment_registrations rows, matching the dump's missing-row guard; document the schema-constrained
//   projection (M-060 has no payslip column on the register).
// END_CHANGE_SUMMARY

import type {
  ParticipationType,
  PayrollRateField,
  PayrollRfcPaymentChange,
  PayrollRfcPaymentLink,
  PayrollRfcPaymentPort,
  PayrollRfcPaymentTransaction,
  Payslip,
  PayslipHistoryEntry,
  PayslipHistoryRepository,
  PayslipParticipationLine,
  PayslipPartnershipLine,
  PayslipRepository,
  PayslipRfcLine,
  PayslipStatus,
  PayslipVacationLine,
} from "../../../../domain/src/payroll/index";
import type { PgExecutor } from "../../foundation/index";
import { formatDecimal, parseDecimal } from "../../foundation/index";
import {
  financeNotFound,
  financePolicyViolation,
  financeVersionConflict,
  invalidFinanceInput,
  POSTGRES_FINANCE_LOG_MARKERS,
  logFinanceMarker,
} from "./errors";
import {
  rowBigInt,
  rowBoolean,
  rowDateString,
  rowDecimal,
  rowJson,
  rowString,
  rowStringOrNull,
  rowTimestamp,
  rowTimestampOrNull,
  type SqlRow,
} from "./mapping";
import {
  applyTenantScope,
  requireRecordId,
  resolveFinanceOptions,
  resolveScope,
  runInScope,
  type FinanceRepositoryOptions,
} from "./options";

const PAYSLIP_COLUMNS = `id, tenant_id, version, employee_id, period_from, period_to, document_at, status,
  posted, posted_at, source_key, source_ref, source_uuid, rate, fixed_pay, bonus_coefficient,
  bonus_client_minutes, amount, responsible, executor, author, curator, bonus, fixed, rfc, partnership,
  vacation_pay, fixed_allocation, line_total, is_deleted, deleted_at, deleted_by, created_at, updated_at`;

const PAYSLIP_LINE_COLUMNS = `id, line_kind, line_number, task_id, rfc_id, project_id, client_id,
  participation_type, minutes, client_minutes, accepted_minutes, rate, base_amount, bonus_amount,
  fixed_allocation, amount, details`;

interface LineDetails {
  readonly rateField?: PayrollRateField;
  readonly roundingCorrection?: string;
  readonly appliedToLineId?: string | null;
  readonly counterpartyId?: string;
  readonly hours?: string;
  readonly leaveSheetId?: string;
  readonly startDate?: string;
  readonly endDate?: string;
  readonly overlapDays?: number;
  readonly totalDays?: number;
  readonly workingDays?: number;
  readonly payableAmount?: string;
  readonly paymentLink?: string | null;
}

function detailsOf(row: SqlRow): LineDetails {
  return rowJson(row, "details") as LineDetails;
}

function readRoundingCorrection(
  rows: readonly SqlRow[],
  participation: readonly PayslipParticipationLine[],
): { readonly amount: import("../../foundation/index").Decimal; readonly appliedToLineId: string | null } {
  for (const row of rows) {
    if (rowString(row, "line_kind") !== "participation") {
      continue;
    }
    const details = detailsOf(row);
    if (details.roundingCorrection !== undefined) {
      try {
        return Object.freeze({
          amount: parseDecimal(details.roundingCorrection),
          appliedToLineId: details.appliedToLineId ?? participation[0]?.id ?? null,
        });
      } catch {
        invalidFinanceInput("details.roundingCorrection", "must be an exact decimal string.");
      }
    }
  }
  return Object.freeze({ amount: parseDecimal("0.00"), appliedToLineId: participation[0]?.id ?? null });
}

function mapParticipation(row: SqlRow): PayslipParticipationLine {
  const details = detailsOf(row);
  if (details.rateField === undefined) {
    invalidFinanceInput("details.rateField", "must be stored for a participation line.");
  }
  return {
    id: rowString(row, "id"),
    taskId: rowString(row, "task_id"),
    projectId: rowStringOrNull(row, "project_id"),
    clientId: rowStringOrNull(row, "client_id"),
    type: rowString(row, "participation_type") as ParticipationType,
    minutes: rowBigInt(row, "minutes"),
    clientMinutes: rowBigInt(row, "client_minutes"),
    acceptedMinutes: row["accepted_minutes"] === null ? null : rowBigInt(row, "accepted_minutes"),
    rateField: details.rateField,
    rate: rowDecimal(row, "rate"),
    baseAmount: rowDecimal(row, "base_amount"),
    bonusAmount: rowDecimal(row, "bonus_amount"),
    fixedAllocation: rowDecimal(row, "fixed_allocation"),
    amount: rowDecimal(row, "amount"),
  };
}

function mapRfcLine(row: SqlRow): PayslipRfcLine {
  return {
    id: rowString(row, "id"),
    rfcId: rowString(row, "rfc_id"),
    clientId: rowStringOrNull(row, "client_id"),
    minutes: rowBigInt(row, "minutes"),
    rate: rowDecimal(row, "rate"),
    amount: rowDecimal(row, "amount"),
  };
}

function mapPartnershipLine(row: SqlRow): PayslipPartnershipLine {
  const details = detailsOf(row);
  if (details.counterpartyId === undefined || details.hours === undefined) {
    invalidFinanceInput("details", "must store the partnership counterparty and hours.");
  }
  return {
    id: rowString(row, "id"),
    counterpartyId: details.counterpartyId,
    hours: rowDecimalFromText(details.hours, "details.hours"),
    amount: rowDecimal(row, "amount"),
  };
}

function mapVacationLine(row: SqlRow): PayslipVacationLine {
  const details = detailsOf(row);
  if (
    details.leaveSheetId === undefined ||
    details.startDate === undefined ||
    details.endDate === undefined ||
    details.overlapDays === undefined ||
    details.totalDays === undefined ||
    details.workingDays === undefined ||
    details.payableAmount === undefined
  ) {
    invalidFinanceInput("details", "must store the vacation accrual fields.");
  }
  return {
    id: rowString(row, "id"),
    leaveSheetId: details.leaveSheetId,
    startDate: details.startDate,
    endDate: details.endDate,
    payableAmount: rowDecimalFromText(details.payableAmount, "details.payableAmount"),
    overlapDays: details.overlapDays,
    totalDays: details.totalDays,
    workingDays: details.workingDays,
    amount: rowDecimal(row, "amount"),
  };
}

function rowDecimalFromText(value: string, field: string) {
  const result = rowDecimal({ value }, field);
  return result;
}

function mapPayslip(header: SqlRow, lines: readonly SqlRow[]): Payslip {
  const participation: PayslipParticipationLine[] = [];
  const rfc: PayslipRfcLine[] = [];
  const partnership: PayslipPartnershipLine[] = [];
  const vacation: PayslipVacationLine[] = [];
  for (const line of lines) {
    switch (rowString(line, "line_kind")) {
      case "participation":
        participation.push(mapParticipation(line));
        break;
      case "rfc":
        rfc.push(mapRfcLine(line));
        break;
      case "partnership":
        partnership.push(mapPartnershipLine(line));
        break;
      case "vacation":
        vacation.push(mapVacationLine(line));
        break;
      default:
        invalidFinanceInput("line_kind", "must be a known payslip line kind.");
    }
  }
  const amount = rowDecimal(header, "amount");
  return {
    id: rowString(header, "id"),
    tenantId: rowString(header, "tenant_id"),
    version: rowBigInt(header, "version"),
    employeeId: rowString(header, "employee_id"),
    periodFrom: rowDateString(header, "period_from"),
    periodTo: rowDateString(header, "period_to"),
    documentDate: rowTimestamp(header, "document_at"),
    status: rowString(header, "status") as PayslipStatus,
    posted: rowBoolean(header, "posted"),
    postedAt: rowTimestampOrNull(header, "posted_at"),
    sourceKey: rowString(header, "source_key"),
    sourceCode: rowStringOrNull(header, "source_ref"),
    sourceUuid: rowStringOrNull(header, "source_uuid"),
    rate: {
      employeeId: rowString(header, "employee_id"),
      effectiveDate: rowDateString(header, "period_from"),
      // M-060 persists one document rate snapshot; the three participation rates share it.
      executorRate: rowDecimal(header, "rate"),
      responsibleRate: rowDecimal(header, "rate"),
      traineeRate: rowDecimal(header, "rate"),
      fixedPay: rowDecimal(header, "fixed_pay"),
      rfcRate: rowDecimal(header, "rate"),
    },
    fixedPay: rowDecimal(header, "fixed_pay"),
    bonusCoefficient: rowDecimal(header, "bonus_coefficient"),
    bonusClientMinutes: rowBigInt(header, "bonus_client_minutes"),
    lines: Object.freeze(participation),
    rfcLines: Object.freeze(rfc),
    partnershipLines: Object.freeze(partnership),
    vacationLines: Object.freeze(vacation),
    totals: {
      amount,
      responsible: rowDecimal(header, "responsible"),
      executor: rowDecimal(header, "executor"),
      author: rowDecimal(header, "author"),
      curator: rowDecimal(header, "curator"),
      bonus: rowDecimal(header, "bonus"),
      fixed: rowDecimal(header, "fixed"),
      rfc: rowDecimal(header, "rfc"),
      partnership: rowDecimal(header, "partnership"),
      vacationPay: rowDecimal(header, "vacation_pay"),
      fixedAllocation: rowDecimal(header, "fixed_allocation"),
      lineTotal: rowDecimal(header, "line_total"),
    },
    roundingCorrection: readRoundingCorrection(lines, participation),
    isDeleted: rowBoolean(header, "is_deleted"),
    deletedAt: rowTimestampOrNull(header, "deleted_at"),
    deletedBy: rowStringOrNull(header, "deleted_by"),
    createdAt: rowTimestamp(header, "created_at"),
    updatedAt: rowTimestamp(header, "updated_at"),
  };
}

async function loadPayslipLines(
  executor: PgExecutor,
  tenantId: string,
  payslipId: string,
): Promise<readonly SqlRow[]> {
  const result = await executor.query<SqlRow>(
    `SELECT ${PAYSLIP_LINE_COLUMNS}
       FROM payslip_lines
      WHERE tenant_id = $1 AND payslip_id = $2
      ORDER BY line_number ASC, id ASC`,
    [tenantId, payslipId],
  );
  return result.rows;
}

async function insertPayslipLines(
  executor: PgExecutor,
  payslip: Payslip,
): Promise<void> {
  let lineNumber = 0;
  const write = async (
    id: string,
    lineKind: string,
    fields: {
      readonly taskId?: string | null;
      readonly rfcId?: string | null;
      readonly projectId?: string | null;
      readonly clientId?: string | null;
      readonly participationType?: string | null;
      readonly minutes: bigint;
      readonly clientMinutes: bigint;
      readonly acceptedMinutes?: bigint | null;
      readonly rate: string;
      readonly baseAmount: string;
      readonly bonusAmount: string;
      readonly fixedAllocation: string;
      readonly amount: string;
      readonly details: LineDetails;
    },
  ): Promise<void> => {
    lineNumber += 1;
    await executor.query(
      `INSERT INTO payslip_lines
        (id, tenant_id, version, created_at, updated_at, payslip_id, line_kind, line_number, task_id, rfc_id,
         project_id, client_id, participation_type, minutes, client_minutes, accepted_minutes, rate,
         base_amount, bonus_amount, fixed_allocation, amount, details)
       VALUES ($1,$2,1,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21::jsonb)`,
      [
        id,
        payslip.tenantId,
        payslip.createdAt,
        payslip.updatedAt,
        payslip.id,
        lineKind,
        lineNumber,
        fields.taskId ?? null,
        fields.rfcId ?? null,
        fields.projectId ?? null,
        fields.clientId ?? null,
        fields.participationType ?? null,
        fields.minutes,
        fields.clientMinutes,
        fields.acceptedMinutes ?? null,
        fields.rate,
        fields.baseAmount,
        fields.bonusAmount,
        fields.fixedAllocation,
        fields.amount,
        JSON.stringify(fields.details),
      ],
    );
  };

  for (const line of payslip.lines) {
    await write(line.id, "participation", {
      taskId: line.taskId,
      projectId: line.projectId,
      clientId: line.clientId,
      participationType: line.type,
      minutes: line.minutes,
      clientMinutes: line.clientMinutes,
      acceptedMinutes: line.acceptedMinutes,
      rate: formatDecimal(line.rate),
      baseAmount: formatDecimal(line.baseAmount),
      bonusAmount: formatDecimal(line.bonusAmount),
      fixedAllocation: formatDecimal(line.fixedAllocation),
      amount: formatDecimal(line.amount),
      details: {
        rateField: line.rateField,
        roundingCorrection: formatDecimal(payslip.roundingCorrection.amount),
        appliedToLineId: payslip.roundingCorrection.appliedToLineId,
      },
    });
  }
  for (const line of payslip.rfcLines) {
    await write(line.id, "rfc", {
      rfcId: line.rfcId,
      clientId: line.clientId,
      minutes: line.minutes,
      clientMinutes: line.minutes,
      rate: formatDecimal(line.rate),
      baseAmount: formatDecimal(line.amount),
      bonusAmount: "0.00",
      fixedAllocation: "0.00",
      amount: formatDecimal(line.amount),
      details: {},
    });
  }
  for (const line of payslip.partnershipLines) {
    await write(line.id, "partnership", {
      minutes: 0n,
      clientMinutes: 0n,
      rate: "0.00",
      baseAmount: formatDecimal(line.amount),
      bonusAmount: "0.00",
      fixedAllocation: "0.00",
      amount: formatDecimal(line.amount),
      details: {
        counterpartyId: line.counterpartyId,
        hours: formatDecimal(line.hours),
      },
    });
  }
  for (const line of payslip.vacationLines) {
    await write(line.id, "vacation", {
      minutes: 0n,
      clientMinutes: 0n,
      rate: formatDecimal(line.payableAmount),
      baseAmount: formatDecimal(line.amount),
      bonusAmount: "0.00",
      fixedAllocation: "0.00",
      amount: formatDecimal(line.amount),
      details: {
        leaveSheetId: line.leaveSheetId,
        startDate: line.startDate,
        endDate: line.endDate,
        overlapDays: line.overlapDays,
        totalDays: line.totalDays,
        workingDays: line.workingDays,
        payableAmount: formatDecimal(line.payableAmount),
      },
    });
  }
}

// START_CONTRACT: createPayslipRepository
// INPUTS: Injected M-002 client/executor and default tenant scope.
// OUTPUTS: PayslipRepository with exact decimal totals, all four line kinds and optimistic versions.
// ERRORS: POSTGRESFINANCE_INVALID_INPUT/NOT_FOUND/VERSION_CONFLICT.
// END_CONTRACT: createPayslipRepository
// START_BLOCK_PAYSLIP_REPOSITORY
export function createPayslipRepository(
  rawOptions: FinanceRepositoryOptions,
): PayslipRepository {
  const options = resolveFinanceOptions(rawOptions);

  const loadById = async (
    executor: PgExecutor,
    tenantId: string,
    id: string,
  ): Promise<Payslip | null> => {
    const header = await executor.query<SqlRow>(
      `SELECT ${PAYSLIP_COLUMNS} FROM payslips WHERE tenant_id = $1 AND id = $2`,
      [tenantId, id],
    );
    const row = header.rows[0];
    if (row === undefined) {
      return null;
    }
    const lines = await loadPayslipLines(executor, tenantId, id);
    return mapPayslip(row, lines);
  };

  return Object.freeze({
    findById: async (id: string): Promise<Payslip | null> => {
      const scope = resolveScope(options);
      const payslipId = requireRecordId(id, "id");
      return runInScope(options, scope, "read", (executor) =>
        loadById(executor, scope.tenantId, payslipId),
      );
    },

    findBySourceKey: async (
      tenantId: string,
      sourceKey: string,
    ): Promise<Payslip | null> => {
      const scope = resolveScope(options, tenantId);
      const key = requireRecordId(sourceKey, "sourceKey");
      return runInScope(options, scope, "read", async (executor) => {
        const header = await executor.query<SqlRow>(
          `SELECT ${PAYSLIP_COLUMNS} FROM payslips
            WHERE tenant_id = $1 AND source_key = $2
            ORDER BY created_at ASC, id ASC LIMIT 1`,
          [scope.tenantId, key],
        );
        const row = header.rows[0];
        if (row === undefined) {
          return null;
        }
        const payslipId = rowString(row, "id");
        const lines = await loadPayslipLines(executor, scope.tenantId, payslipId);
        return mapPayslip(row, lines);
      });
    },

    listByTenant: async (tenantId: string): Promise<readonly Payslip[]> => {
      const scope = resolveScope(options, tenantId);
      return runInScope(options, scope, "read", async (executor) => {
        const headers = await executor.query<SqlRow>(
          `SELECT ${PAYSLIP_COLUMNS} FROM payslips
            WHERE tenant_id = $1
            ORDER BY period_from DESC, document_at DESC, id ASC`,
          [scope.tenantId],
        );
        const records: Payslip[] = [];
        for (const row of headers.rows) {
          const payslipId = rowString(row, "id");
          const lines = await loadPayslipLines(executor, scope.tenantId, payslipId);
          records.push(mapPayslip(row, lines));
        }
        return Object.freeze(records);
      });
    },

    insert: async (record: Payslip): Promise<void> => {
      const scope = resolveScope(options, record.tenantId);
      await runInScope(options, scope, "write", async (executor) => {
        await executor.query(
          `INSERT INTO payslips
            (id, tenant_id, version, created_at, updated_at, employee_id, period_from, period_to, document_at,
             status, posted, posted_at, source_key, source_ref, source_uuid, rate, fixed_pay, bonus_coefficient,
             bonus_client_minutes, amount, responsible, executor, author, curator, bonus, fixed, rfc,
             partnership, vacation_pay, fixed_allocation, line_total, is_deleted, deleted_at, deleted_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,
                   $25,$26,$27,$28,$29,$30,$31,$32,$33,$34)`,
          [
            requireRecordId(record.id, "record.id"),
            scope.tenantId,
            record.version,
            record.createdAt,
            record.updatedAt,
            record.employeeId,
            record.periodFrom,
            record.periodTo,
            record.documentDate,
            record.status,
            record.posted,
            record.postedAt,
            record.sourceKey,
            record.sourceCode,
            record.sourceUuid,
            formatDecimal(record.rate.fixedPay),
            formatDecimal(record.fixedPay),
            formatDecimal(record.bonusCoefficient),
            record.bonusClientMinutes,
            formatDecimal(record.totals.amount),
            formatDecimal(record.totals.responsible),
            formatDecimal(record.totals.executor),
            formatDecimal(record.totals.author),
            formatDecimal(record.totals.curator),
            formatDecimal(record.totals.bonus),
            formatDecimal(record.totals.fixed),
            formatDecimal(record.totals.rfc),
            formatDecimal(record.totals.partnership),
            formatDecimal(record.totals.vacationPay),
            formatDecimal(record.totals.fixedAllocation),
            formatDecimal(record.totals.lineTotal),
            record.isDeleted,
            record.deletedAt,
            record.deletedBy,
          ],
        );
        await insertPayslipLines(executor, record);
      });
    },

    save: async (record: Payslip, expectedVersion: bigint): Promise<void> => {
      const scope = resolveScope(options, record.tenantId);
      const payslipId = requireRecordId(record.id, "record.id");
      if (typeof expectedVersion !== "bigint" || expectedVersion < 0n) {
        invalidFinanceInput("expectedVersion", "must be a non-negative bigint.");
      }
      await runInScope(options, scope, "write", async (executor) => {
        const updated = await executor.query(
          `UPDATE payslips SET
             version = $3, updated_at = $4, employee_id = $5, period_from = $6, period_to = $7,
             document_at = $8, status = $9, posted = $10, posted_at = $11, source_key = $12,
             source_ref = $13, source_uuid = $14, rate = $15, fixed_pay = $16, bonus_coefficient = $17,
             bonus_client_minutes = $18, amount = $19, responsible = $20, executor = $21, author = $22,
             curator = $23, bonus = $24, fixed = $25, rfc = $26, partnership = $27, vacation_pay = $28,
             fixed_allocation = $29, line_total = $30, is_deleted = $31, deleted_at = $32, deleted_by = $33
           WHERE tenant_id = $1 AND id = $2 AND version = $34`,
          [
            scope.tenantId,
            payslipId,
            record.version,
            record.updatedAt,
            record.employeeId,
            record.periodFrom,
            record.periodTo,
            record.documentDate,
            record.status,
            record.posted,
            record.postedAt,
            record.sourceKey,
            record.sourceCode,
            record.sourceUuid,
            formatDecimal(record.rate.fixedPay),
            formatDecimal(record.fixedPay),
            formatDecimal(record.bonusCoefficient),
            record.bonusClientMinutes,
            formatDecimal(record.totals.amount),
            formatDecimal(record.totals.responsible),
            formatDecimal(record.totals.executor),
            formatDecimal(record.totals.author),
            formatDecimal(record.totals.curator),
            formatDecimal(record.totals.bonus),
            formatDecimal(record.totals.fixed),
            formatDecimal(record.totals.rfc),
            formatDecimal(record.totals.partnership),
            formatDecimal(record.totals.vacationPay),
            formatDecimal(record.totals.fixedAllocation),
            formatDecimal(record.totals.lineTotal),
            record.isDeleted,
            record.deletedAt,
            record.deletedBy,
            expectedVersion,
          ],
        );
        if ((updated.rowCount ?? 0) === 0) {
          logFinanceMarker(
            options.logger,
            POSTGRES_FINANCE_LOG_MARKERS.versionGuard,
            "version guard rejected a payslip update",
          );
          const exists = await executor.query<SqlRow>(
            "SELECT id FROM payslips WHERE tenant_id = $1 AND id = $2",
            [scope.tenantId, payslipId],
          );
          if (exists.rows[0] === undefined) {
            financeNotFound("payslip");
          }
          financeVersionConflict("payslip");
        }
        const markers = await executor.query<SqlRow>(
          `SELECT rfc_id, payslip_id FROM payslip_lines
            WHERE tenant_id = $1 AND payslip_id = $2 AND line_kind = 'rfc'
              AND details->'paymentLink'->>'payslipId' IS NOT NULL`,
          [scope.tenantId, payslipId],
        );
        await executor.query(
          "DELETE FROM payslip_lines WHERE tenant_id = $1 AND payslip_id = $2",
          [scope.tenantId, payslipId],
        );
        await insertPayslipLines(executor, record);
        for (const marker of markers.rows) {
          await executor.query(
            `UPDATE payslip_lines
                SET details = jsonb_set(details, '{paymentLink}', jsonb_build_object('payslipId', $3::text), true)
              WHERE tenant_id = $1 AND payslip_id = $2 AND line_kind = 'rfc' AND rfc_id = $4`,
            [scope.tenantId, payslipId, rowString(marker, "payslip_id"), rowString(marker, "rfc_id")],
          );
        }
      });
    },
  });
}
// END_BLOCK_PAYSLIP_REPOSITORY

export function createPayslipHistoryRepository(
  rawOptions: FinanceRepositoryOptions,
): PayslipHistoryRepository {
  const options = resolveFinanceOptions(rawOptions);
  return Object.freeze({
    append: async (entry: PayslipHistoryEntry): Promise<void> => {
      const scope = resolveScope(options, entry.tenantId);
      await runInScope(options, scope, "write", async (executor) => {
        await executor.query(
          `INSERT INTO history_entries
            (id, tenant_id, version, created_at, updated_at, entity_kind, entity_id, revision, snapshot,
             changed_by, changed_at, change_reason)
           VALUES ($1,$2,1,$3,$3,'payslip',$4,$5,$6::jsonb,$7,$8,$9)
           ON CONFLICT (tenant_id, entity_kind, entity_id, revision) DO NOTHING`,
          [
            requireRecordId(entry.id, "history.id"),
            scope.tenantId,
            entry.occurredAt,
            entry.payslipId,
            entry.version,
            JSON.stringify(entry.snapshot),
            entry.actorId,
            entry.occurredAt,
            entry.operation,
          ],
        );
      });
    },

    listByPayslip: async (
      tenantId: string,
      payslipId: string,
    ): Promise<readonly PayslipHistoryEntry[]> => {
      const scope = resolveScope(options, tenantId);
      const id = requireRecordId(payslipId, "payslipId");
      return runInScope(options, scope, "read", async (executor) => {
        const result = await executor.query<SqlRow>(
          `SELECT id, entity_id, revision, changed_by, changed_at, change_reason, snapshot
             FROM history_entries
            WHERE tenant_id = $1 AND entity_kind = 'payslip' AND entity_id = $2
            ORDER BY revision ASC, changed_at ASC, id ASC`,
          [scope.tenantId, id],
        );
        return Object.freeze(
          result.rows.map((row) => ({
            id: rowString(row, "id"),
            tenantId: scope.tenantId,
            payslipId: rowString(row, "entity_id"),
            version: rowBigInt(row, "revision"),
            operation: rowString(row, "change_reason") as PayslipHistoryEntry["operation"],
            actorId: rowString(row, "changed_by"),
            occurredAt: rowTimestamp(row, "changed_at"),
            snapshot: rowJson(row, "snapshot") as PayslipHistoryEntry["snapshot"],
          })),
        );
      });
    },
  });
}

function requireCallerExecutor(
  options: ReturnType<typeof resolveFinanceOptions>,
): PgExecutor {
  const executor = options.executor;
  if (executor === null) {
    financePolicyViolation(
      "transaction",
      "RFC payment-register operations must run inside the caller payroll transaction.",
    );
  }
  return executor;
}

function normalizeRfcIds(rfcIds: readonly string[]): readonly string[] {
  if (!Array.isArray(rfcIds)) {
    invalidFinanceInput("rfcIds", "must be an array.");
  }
  const unique = new Set<string>();
  for (const rfcId of rfcIds) {
    unique.add(requireRecordId(rfcId, "rfcIds[]"));
  }
  return Object.freeze([...unique].sort());
}

// START_CONTRACT: createPayrollRfcPaymentPort
// INPUTS: Injected client plus a transaction-bound executor from the payroll unit of work.
// OUTPUTS: PayrollRfcPaymentPort whose links live on payslip RFC lines and only touch existing register rows.
// ERRORS: POSTGRESFINANCE_POLICY_VIOLATION without a caller executor; INVALID_INPUT for malformed RFC ids.
// END_CONTRACT: createPayrollRfcPaymentPort
export function createPayrollRfcPaymentPort(
  rawOptions: FinanceRepositoryOptions,
): PayrollRfcPaymentPort {
  const options = resolveFinanceOptions(rawOptions);

  const currentLinks = async (
    executor: PgExecutor,
    tenantId: string,
    rfcIds: readonly string[],
  ): Promise<ReadonlyMap<string, string | null>> => {
    const result = await executor.query<SqlRow>(
      `SELECT r.rfc_id, pl.payslip_id
         FROM rfc_payment_registrations r
         LEFT JOIN LATERAL (
           SELECT link.payslip_id
             FROM payslip_lines link
            WHERE link.tenant_id = r.tenant_id AND link.rfc_id = r.rfc_id
              AND link.line_kind = 'rfc'
              AND link.details->'paymentLink'->>'payslipId' = link.payslip_id::text
            ORDER BY link.payslip_id ASC
            LIMIT 1
         ) AS pl ON TRUE
        WHERE r.tenant_id = $1 AND r.rfc_id = ANY($2::uuid[])
        ORDER BY r.rfc_id ASC`,
      [tenantId, rfcIds],
    );
    const links = new Map<string, string | null>();
    for (const row of result.rows) {
      links.set(rowString(row, "rfc_id"), rowStringOrNull(row, "payslip_id"));
    }
    return links;
  };

  return Object.freeze({
    listLinks: async (
      _transaction: PayrollRfcPaymentTransaction,
      input: {
        readonly tenantId: string;
        readonly rfcIds: readonly string[];
      },
    ): Promise<readonly PayrollRfcPaymentLink[]> => {
      const executor = requireCallerExecutor(options);
      const scope = resolveScope(options, input.tenantId);
      const rfcIds = normalizeRfcIds(input.rfcIds);
      await applyTenantScope(executor, scope);
      if (rfcIds.length === 0) {
        return Object.freeze([]);
      }
      const links = await currentLinks(executor, scope.tenantId, rfcIds);
      const rows: PayrollRfcPaymentLink[] = [];
      for (const rfcId of rfcIds) {
        if (links.has(rfcId)) {
          rows.push(
            Object.freeze({
              tenantId: scope.tenantId,
              rfcId,
              payslipId: links.get(rfcId) ?? null,
            }),
          );
        }
      }
      return Object.freeze(rows);
    },

    applyPostedLinks: async (
      _transaction: PayrollRfcPaymentTransaction,
      input: {
        readonly tenantId: string;
        readonly payslipId: string;
        readonly rfcIds: readonly string[];
      },
    ): Promise<readonly PayrollRfcPaymentChange[]> => {
      const executor = requireCallerExecutor(options);
      const scope = resolveScope(options, input.tenantId);
      const payslipId = requireRecordId(input.payslipId, "payslipId");
      const rfcIds = normalizeRfcIds(input.rfcIds);
      await applyTenantScope(executor, scope);
      const previous = await currentLinks(executor, scope.tenantId, rfcIds);
      await executor.query(
        `UPDATE payslip_lines
            SET details = details #- '{paymentLink}'
          WHERE tenant_id = $1 AND payslip_id = $2 AND line_kind = 'rfc'`,
        [scope.tenantId, payslipId],
      );
      if (rfcIds.length > 0) {
        await executor.query(
          `UPDATE payslip_lines pl
              SET details = jsonb_set(pl.details, '{paymentLink}', jsonb_build_object('payslipId', $3::text), true)
            WHERE pl.tenant_id = $1 AND pl.payslip_id = $2 AND pl.line_kind = 'rfc'
              AND pl.rfc_id = ANY($4::uuid[])
              AND EXISTS (
                SELECT 1 FROM rfc_payment_registrations r
                 WHERE r.tenant_id = pl.tenant_id AND r.rfc_id = pl.rfc_id
              )`,
          [scope.tenantId, payslipId, payslipId, rfcIds],
        );
      }
      const changes: PayrollRfcPaymentChange[] = [];
      for (const rfcId of rfcIds) {
        const prior = previous.get(rfcId) ?? null;
        if (prior === payslipId) {
          continue;
        }
        changes.push(
          Object.freeze({
            rfcId,
            kind: "linked" as const,
            previousPayslipId: prior,
            payslipId,
          }),
        );
      }
      return Object.freeze(changes);
    },

    clearPostedLinks: async (
      _transaction: PayrollRfcPaymentTransaction,
      input: {
        readonly tenantId: string;
        readonly payslipId: string;
      },
    ): Promise<readonly PayrollRfcPaymentChange[]> => {
      const executor = requireCallerExecutor(options);
      const scope = resolveScope(options, input.tenantId);
      const payslipId = requireRecordId(input.payslipId, "payslipId");
      await applyTenantScope(executor, scope);
      const cleared = await executor.query<SqlRow>(
        `UPDATE payslip_lines
            SET details = details #- '{paymentLink}'
          WHERE tenant_id = $1 AND payslip_id::text = $2 AND line_kind = 'rfc'
            AND details->'paymentLink'->>'payslipId' = $2
          RETURNING rfc_id`,
        [scope.tenantId, payslipId],
      );
      const rfcIds = [...new Set(cleared.rows.map((row) => rowString(row, "rfc_id")))].sort();
      return Object.freeze(
        rfcIds.map((rfcId) =>
          Object.freeze({
            rfcId,
            kind: "cleared" as const,
            previousPayslipId: payslipId,
            payslipId: null,
          }),
        ),
      );
    },
  });
}
