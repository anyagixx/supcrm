// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Implement the M-031 time-sheet aggregate, RFC closure and billing-time SQL ports.
// SCOPE: LUVr headers/lines/cloud lines/history persistence with exact money and whole minutes;
//        RFC lookup/closure inside the caller transaction; ЗадачиДляОплаты client-time read.
// DEPENDS: M-002 PgExecutor/Decimal/UtcTimestamp; M-031 billing ports; M-060 timesheets/timesheet_lines/
//          timesheet_cloud_lines/history_entries/rfcs/tasks tables.
// LINKS: docs/modules/M-063.xml; docs/verification/V-M-063.xml
// END_MODULE_CONTRACT

// START_MODULE_MAP
// createTimeSheetRepository -> TimeSheetRepository over timesheets, lines, cloud lines and history_entries
// createBillingRfcPort -> BillingRfcPort findById/closeRfc with FOR UPDATE and bounded closure status
// createBillingTimePort -> BillingTimePort reading ЗадачиДляОплаты.КлиентскоеВремя
// mapTimeSheetAggregate -> exact row-to-aggregate conversion (no floats, deterministic child ordering)
// END_MODULE_MAP

// START_CHANGE_SUMMARY
// - Add the PostgreSQL LUVr repository with exact numeric(15,2) totals and bigint minute columns.
// - Persist child lines deterministically (line_number ascending) and version-guard every save.
// - Quote the reserved-word timesheet_lines.group column in the read projection and insert.
// - Close RFCs only inside the caller ledger transaction; never open an independent transaction there.
// - History snapshots serialize BigInt aggregate versions as exact decimal strings instead of throwing
//   ("JSON.stringify cannot serialize BigInt"), which previously aborted every timesheet create/post/unpost.
// END_CHANGE_SUMMARY

import type {
  BillingRfcClosure,
  BillingRfcPort,
  BillingRfcRecord,
  BillingTimePort,
  TimeSheet,
  TimeSheetBillingTransaction,
  TimeSheetCloudLine,
  TimeSheetHistoryEntry,
  TimeSheetLine,
  TimeSheetLineGroup,
  TimeSheetRepository,
  TimeSheetStatus,
  TimeSheetTotals,
  TimeSheetType,
} from "../../../../domain/src/billing/index";
import type { Decimal, PgExecutor, UtcTimestamp } from "../../foundation/index";
import { formatDecimal, toUtcTimestamp } from "../../foundation/index";
import {
  financeNotFound,
  financePolicyViolation,
  financeVersionConflict,
  invalidFinanceInput,
  POSTGRES_FINANCE_LOG_MARKERS,
  logFinanceMarker,
} from "./errors";
import {
  rowBoolean,
  rowDateStringOrNull,
  rowDecimal,
  rowDecimalOrNull,
  rowInteger,
  rowMinutesNumber,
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
  type ResolvedFinanceOptions,
} from "./options";

const RFC_CLOSED_STATUS = "Закрыт";

const TIMESHEET_COLUMNS = `id, tenant_id, number, type, status, client_id, project_id, author_id, responsible_id,
  name, account, incoming_order, period_start, period_end, document_at, approval_at, invoice_at, payment_at,
  posted, posted_at, rate, rate_effective_date, earned, invoiced, cloud_cost, total_hours, task_hours,
  rfc_hours, non_billable_task_hours, non_billable_project_task_hours, non_billable_rfc_hours,
  task_client_minutes, task_billing_minutes, cloud_user_count, billable_day_count, source_ref, source_uuid,
  version, is_deleted, deleted_at, created_at, updated_at`;

const LINE_COLUMNS = `id, "group", line_number, task_id, rfc_id, project_id, sub_project_id, responsible_id,
  initiator_id, description, description_for_time_sheet, client_comment, internal_comment, billing_at,
  client_minutes, billing_minutes, responsible_minutes, executor_minutes, rate, amount, hours, profit_percent,
  created_at`;

const CLOUD_LINE_COLUMNS = `id, line_number, user_id, start_at, end_at, login`;

/** JSON-safe snapshot: BigInt values (aggregate versions) become exact decimal strings. */
function serializeSnapshot(value: unknown): string {
  return JSON.stringify(value, (_key, candidate: unknown) =>
    typeof candidate === "bigint" ? candidate.toString() : candidate,
  );
}

function decimalText(value: Decimal): string {
  return formatDecimal(value);
}

function mapTotals(row: SqlRow): TimeSheetTotals {
  return {
    rate: rowDecimal(row, "rate"),
    rateEffectiveDate: rowDateStringOrNull(row, "rate_effective_date"),
    earned: rowDecimal(row, "earned"),
    invoiced: rowDecimal(row, "invoiced"),
    cloudCost: rowDecimal(row, "cloud_cost"),
    totalHours: rowDecimal(row, "total_hours"),
    taskHours: rowDecimal(row, "task_hours"),
    rfcHours: rowDecimal(row, "rfc_hours"),
    nonBillableTaskHours: rowDecimal(row, "non_billable_task_hours"),
    nonBillableProjectTaskHours: rowDecimal(row, "non_billable_project_task_hours"),
    nonBillableRfcHours: rowDecimal(row, "non_billable_rfc_hours"),
    taskClientMinutes: rowMinutesNumber(row, "task_client_minutes"),
    taskBillingMinutes: rowMinutesNumber(row, "task_billing_minutes"),
    cloudUserCount: rowInteger(row, "cloud_user_count"),
    billableDayCount: rowInteger(row, "billable_day_count"),
  };
}

function mapLine(row: SqlRow): TimeSheetLine {
  return {
    id: rowString(row, "id"),
    group: rowString(row, "group") as TimeSheetLineGroup,
    lineNumber: rowInteger(row, "line_number"),
    taskId: rowStringOrNull(row, "task_id"),
    rfcId: rowStringOrNull(row, "rfc_id"),
    projectId: rowStringOrNull(row, "project_id"),
    subProjectId: rowStringOrNull(row, "sub_project_id"),
    responsibleId: rowStringOrNull(row, "responsible_id"),
    initiatorId: rowStringOrNull(row, "initiator_id"),
    description: rowStringOrNull(row, "description"),
    descriptionForTimeSheet: rowStringOrNull(row, "description_for_time_sheet"),
    clientComment: rowStringOrNull(row, "client_comment"),
    internalComment: rowStringOrNull(row, "internal_comment"),
    createdAt: rowTimestampOrNull(row, "created_at"),
    billingDate: rowTimestampOrNull(row, "billing_at"),
    clientMinutes: rowMinutesNumber(row, "client_minutes"),
    billingMinutes: rowMinutesNumber(row, "billing_minutes"),
    responsibleMinutes: rowMinutesNumber(row, "responsible_minutes"),
    executorMinutes: rowMinutesNumber(row, "executor_minutes"),
    rate: rowDecimalOrNull(row, "rate"),
    amount: rowDecimalOrNull(row, "amount"),
    hours: rowDecimalOrNull(row, "hours"),
    profitPercent: rowDecimalOrNull(row, "profit_percent"),
  };
}

function mapCloudLine(row: SqlRow): TimeSheetCloudLine {
  return {
    id: rowString(row, "id"),
    lineNumber: rowInteger(row, "line_number"),
    userId: rowString(row, "user_id"),
    startDate: rowTimestampOrNull(row, "start_at"),
    endDate: rowTimestampOrNull(row, "end_at"),
    login: rowStringOrNull(row, "login"),
  };
}

function mapAggregate(
  header: SqlRow,
  lines: readonly SqlRow[],
  cloudLines: readonly SqlRow[],
): TimeSheet {
  return {
    id: rowString(header, "id"),
    tenantId: rowString(header, "tenant_id"),
    number: rowStringOrNull(header, "number"),
    type: rowString(header, "type") as TimeSheetType,
    status: rowString(header, "status") as TimeSheetStatus,
    clientId: rowString(header, "client_id"),
    projectId: rowStringOrNull(header, "project_id"),
    authorId: rowString(header, "author_id"),
    responsibleId: rowString(header, "responsible_id"),
    name: rowStringOrNull(header, "name"),
    account: rowStringOrNull(header, "account"),
    incomingOrder: rowStringOrNull(header, "incoming_order"),
    periodStart: rowTimestamp(header, "period_start"),
    periodEnd: rowTimestamp(header, "period_end"),
    documentDate: rowTimestamp(header, "document_at"),
    approvalDate: rowTimestampOrNull(header, "approval_at"),
    invoiceDate: rowTimestampOrNull(header, "invoice_at"),
    paymentDate: rowTimestampOrNull(header, "payment_at"),
    lines: Object.freeze(lines.map(mapLine)),
    cloudLines: Object.freeze(cloudLines.map(mapCloudLine)),
    totals: mapTotals(header),
    posted: rowBoolean(header, "posted"),
    postedAt: rowTimestampOrNull(header, "posted_at"),
    sourceCode: rowStringOrNull(header, "source_ref"),
    sourceUuid: rowStringOrNull(header, "source_uuid"),
    version: rowInteger(header, "version") === 0 ? 1n : BigInt(rowInteger(header, "version")),
    isDeleted: rowBoolean(header, "is_deleted"),
    deletedAt: rowTimestampOrNull(header, "deleted_at"),
    createdAt: rowTimestamp(header, "created_at"),
    updatedAt: rowTimestamp(header, "updated_at"),
  };
}

function requireDocumentId(value: unknown, field: string): string {
  return requireRecordId(value, field);
}

async function loadLines(
  executor: PgExecutor,
  tenantId: string,
  documentId: string,
): Promise<readonly SqlRow[]> {
  const lines = await executor.query<SqlRow>(
    `SELECT ${LINE_COLUMNS}
       FROM timesheet_lines
      WHERE tenant_id = $1 AND timesheet_id = $2
      ORDER BY line_number ASC, id ASC`,
    [tenantId, documentId],
  );
  return lines.rows;
}

async function loadCloudLines(
  executor: PgExecutor,
  tenantId: string,
  documentId: string,
): Promise<readonly SqlRow[]> {
  const cloud = await executor.query<SqlRow>(
    `SELECT ${CLOUD_LINE_COLUMNS}
       FROM timesheet_cloud_lines
      WHERE tenant_id = $1 AND timesheet_id = $2
      ORDER BY line_number ASC, id ASC`,
    [tenantId, documentId],
  );
  return cloud.rows;
}

async function insertLines(
  executor: PgExecutor,
  tenantId: string,
  document: TimeSheet,
): Promise<void> {
  for (const line of document.lines) {
    await executor.query(
      `INSERT INTO timesheet_lines
        (id, tenant_id, version, created_at, updated_at, timesheet_id, "group", line_number, task_id, rfc_id,
         project_id, sub_project_id, responsible_id, initiator_id, description, description_for_time_sheet,
         client_comment, internal_comment, billing_at, client_minutes, billing_minutes, responsible_minutes,
         executor_minutes, rate, amount, hours, profit_percent)
       VALUES ($1,$2,1,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26)`,
      [
        line.id,
        tenantId,
        document.createdAt,
        document.updatedAt,
        document.id,
        line.group,
        line.lineNumber,
        line.taskId,
        line.rfcId,
        line.projectId,
        line.subProjectId,
        line.responsibleId,
        line.initiatorId,
        line.description,
        line.descriptionForTimeSheet,
        line.clientComment,
        line.internalComment,
        line.billingDate,
        line.clientMinutes,
        line.billingMinutes,
        line.responsibleMinutes,
        line.executorMinutes,
        line.rate === null ? null : decimalText(line.rate),
        line.amount === null ? null : decimalText(line.amount),
        line.hours === null ? null : decimalText(line.hours),
        line.profitPercent === null ? null : decimalText(line.profitPercent),
      ],
    );
  }
  for (const item of document.cloudLines) {
    await executor.query(
      `INSERT INTO timesheet_cloud_lines
        (id, tenant_id, version, created_at, updated_at, timesheet_id, line_number, user_id, start_at, end_at, login)
       VALUES ($1,$2,1,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [
        item.id,
        tenantId,
        document.createdAt,
        document.updatedAt,
        document.id,
        item.lineNumber,
        item.userId,
        item.startDate,
        item.endDate,
        item.login,
      ],
    );
  }
}

// START_CONTRACT: createTimeSheetRepository
// INPUTS: Injected M-002 client/executor and the default tenant scope.
// OUTPUTS: TimeSheetRepository with exact decimal/minute conversion and deterministic child ordering.
// ERRORS: POSTGRESFINANCE_INVALID_INPUT/POLICY_VIOLATION/NOT_FOUND/VERSION_CONFLICT.
// END_CONTRACT: createTimeSheetRepository
// START_BLOCK_TIME_SHEET_REPOSITORY
export function createTimeSheetRepository(
  rawOptions: FinanceRepositoryOptions,
): TimeSheetRepository {
  const options: ResolvedFinanceOptions = resolveFinanceOptions(rawOptions);

  const loadById = async (
    executor: PgExecutor,
    tenantId: string,
    id: string,
  ): Promise<TimeSheet | null> => {
    const header = await executor.query<SqlRow>(
      `SELECT ${TIMESHEET_COLUMNS}
         FROM timesheets
        WHERE tenant_id = $1 AND id = $2`,
      [tenantId, id],
    );
    const row = header.rows[0];
    if (row === undefined) {
      return null;
    }
    const lines = await loadLines(executor, tenantId, id);
    const cloud = await loadCloudLines(executor, tenantId, id);
    return mapAggregate(row, lines, cloud);
  };

  return Object.freeze({
    findById: async (tenantId: string, id: string): Promise<TimeSheet | null> => {
      const scope = resolveScope(options, tenantId);
      const documentId = requireDocumentId(id, "id");
      return runInScope(options, scope, "read", (executor) =>
        loadById(executor, scope.tenantId, documentId),
      );
    },

    findBySourceKey: async (
      tenantId: string,
      key: { readonly sourceCode: string | null; readonly sourceUuid: string | null },
    ): Promise<TimeSheet | null> => {
      const scope = resolveScope(options, tenantId);
      if (
        (key.sourceCode === null || key.sourceCode === undefined) &&
        (key.sourceUuid === null || key.sourceUuid === undefined)
      ) {
        invalidFinanceInput("sourceKey", "must carry a source code or source uuid.");
      }
      return runInScope(options, scope, "read", async (executor) => {
        const header = await executor.query<SqlRow>(
          `SELECT ${TIMESHEET_COLUMNS}
             FROM timesheets
            WHERE tenant_id = $1
              AND (($2::text IS NOT NULL AND source_ref = $2) OR ($3::text IS NOT NULL AND source_uuid = $3))
            ORDER BY created_at ASC, id ASC
            LIMIT 1`,
          [scope.tenantId, key.sourceCode ?? null, key.sourceUuid ?? null],
        );
        const row = header.rows[0];
        if (row === undefined) {
          return null;
        }
        const documentId = rowString(row, "id");
        const lines = await loadLines(executor, scope.tenantId, documentId);
        const cloud = await loadCloudLines(executor, scope.tenantId, documentId);
        return mapAggregate(row, lines, cloud);
      });
    },

    listByTenant: async (tenantId: string): Promise<readonly TimeSheet[]> => {
      const scope = resolveScope(options, tenantId);
      return runInScope(options, scope, "read", async (executor) => {
        const headers = await executor.query<SqlRow>(
          `SELECT ${TIMESHEET_COLUMNS}
             FROM timesheets
            WHERE tenant_id = $1
            ORDER BY document_at DESC, id ASC`,
          [scope.tenantId],
        );
        const documents: TimeSheet[] = [];
        for (const row of headers.rows) {
          const documentId = rowString(row, "id");
          const lines = await loadLines(executor, scope.tenantId, documentId);
          const cloud = await loadCloudLines(executor, scope.tenantId, documentId);
          documents.push(mapAggregate(row, lines, cloud));
        }
        return Object.freeze(documents);
      });
    },

    findRfcUsage: async (
      tenantId: string,
      rfcId: string,
      excludeDocumentId: string | null,
    ): Promise<{ readonly documentId: string; readonly documentNumber: string | null } | null> => {
      const scope = resolveScope(options, tenantId);
      const rfc = requireRecordId(rfcId, "rfcId");
      const excluded =
        excludeDocumentId === null ? null : requireDocumentId(excludeDocumentId, "excludeDocumentId");
      return runInScope(options, scope, "read", async (executor) => {
        const result = await executor.query<SqlRow>(
          `SELECT t.id AS document_id, COALESCE(t.number, t.human_number) AS document_number
             FROM timesheet_lines l
             JOIN timesheets t ON t.id = l.timesheet_id AND t.tenant_id = l.tenant_id
            WHERE l.tenant_id = $1 AND l.rfc_id = $2 AND t.is_deleted = false
              AND ($3::uuid IS NULL OR t.id <> $3::uuid)
            ORDER BY t.document_at ASC, t.id ASC
            LIMIT 1`,
          [scope.tenantId, rfc, excluded],
        );
        const row = result.rows[0];
        if (row === undefined) {
          return null;
        }
        return Object.freeze({
          documentId: rowString(row, "document_id"),
          documentNumber: rowStringOrNull(row, "document_number"),
        });
      });
    },

    insert: async (document: TimeSheet): Promise<void> => {
      const scope = resolveScope(options, document.tenantId);
      const id = requireDocumentId(document.id, "document.id");
      await runInScope(options, scope, "write", async (executor) => {
        await executor.query(
          `INSERT INTO timesheets
            (id, tenant_id, version, created_at, updated_at, number, type, status, client_id, project_id,
             author_id, responsible_id, name, account, incoming_order, period_start, period_end, document_at,
             approval_at, invoice_at, payment_at, posted, posted_at, rate, rate_effective_date, earned, invoiced,
             cloud_cost, total_hours, task_hours, rfc_hours, non_billable_task_hours,
             non_billable_project_task_hours, non_billable_rfc_hours, task_client_minutes, task_billing_minutes,
             cloud_user_count, billable_day_count, source_ref, source_uuid, human_number, is_deleted)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,
                   $25,$26,$27,$28,$29,$30,$31,$32,$33,$34,$35,$36,$37,$38,$39,$40,$41,$42)`,
          [
            id,
            scope.tenantId,
            document.version,
            document.createdAt,
            document.updatedAt,
            document.number,
            document.type,
            document.status,
            document.clientId,
            document.projectId,
            document.authorId,
            document.responsibleId,
            document.name,
            document.account,
            document.incomingOrder,
            document.periodStart,
            document.periodEnd,
            document.documentDate,
            document.approvalDate,
            document.invoiceDate,
            document.paymentDate,
            document.posted,
            document.postedAt,
            decimalText(document.totals.rate),
            document.totals.rateEffectiveDate,
            decimalText(document.totals.earned),
            decimalText(document.totals.invoiced),
            decimalText(document.totals.cloudCost),
            decimalText(document.totals.totalHours),
            decimalText(document.totals.taskHours),
            decimalText(document.totals.rfcHours),
            decimalText(document.totals.nonBillableTaskHours),
            decimalText(document.totals.nonBillableProjectTaskHours),
            decimalText(document.totals.nonBillableRfcHours),
            document.totals.taskClientMinutes,
            document.totals.taskBillingMinutes,
            document.totals.cloudUserCount,
            document.totals.billableDayCount,
            document.sourceCode,
            document.sourceUuid,
            document.number,
            document.isDeleted,
          ],
        );
        await insertLines(executor, scope.tenantId, document);
      });
    },

    save: async (document: TimeSheet, expectedVersion: bigint): Promise<void> => {
      const scope = resolveScope(options, document.tenantId);
      const id = requireDocumentId(document.id, "document.id");
      if (typeof expectedVersion !== "bigint" || expectedVersion < 0n) {
        invalidFinanceInput("expectedVersion", "must be a non-negative bigint.");
      }
      await runInScope(options, scope, "write", async (executor) => {
        const updated = await executor.query(
          `UPDATE timesheets SET
             version = $3, updated_at = $4, number = $5, type = $6, status = $7, client_id = $8, project_id = $9,
             author_id = $10, responsible_id = $11, name = $12, account = $13, incoming_order = $14,
             period_start = $15, period_end = $16, document_at = $17, approval_at = $18, invoice_at = $19,
             payment_at = $20, posted = $21, posted_at = $22, rate = $23, rate_effective_date = $24,
             earned = $25, invoiced = $26, cloud_cost = $27, total_hours = $28, task_hours = $29,
             rfc_hours = $30, non_billable_task_hours = $31, non_billable_project_task_hours = $32,
             non_billable_rfc_hours = $33, task_client_minutes = $34, task_billing_minutes = $35,
             cloud_user_count = $36, billable_day_count = $37, source_ref = $38, source_uuid = $39,
             human_number = $40, is_deleted = $41, deleted_at = $42
           WHERE tenant_id = $1 AND id = $2 AND version = $43`,
          [
            scope.tenantId,
            id,
            document.version,
            document.updatedAt,
            document.number,
            document.type,
            document.status,
            document.clientId,
            document.projectId,
            document.authorId,
            document.responsibleId,
            document.name,
            document.account,
            document.incomingOrder,
            document.periodStart,
            document.periodEnd,
            document.documentDate,
            document.approvalDate,
            document.invoiceDate,
            document.paymentDate,
            document.posted,
            document.postedAt,
            decimalText(document.totals.rate),
            document.totals.rateEffectiveDate,
            decimalText(document.totals.earned),
            decimalText(document.totals.invoiced),
            decimalText(document.totals.cloudCost),
            decimalText(document.totals.totalHours),
            decimalText(document.totals.taskHours),
            decimalText(document.totals.rfcHours),
            decimalText(document.totals.nonBillableTaskHours),
            decimalText(document.totals.nonBillableProjectTaskHours),
            decimalText(document.totals.nonBillableRfcHours),
            document.totals.taskClientMinutes,
            document.totals.taskBillingMinutes,
            document.totals.cloudUserCount,
            document.totals.billableDayCount,
            document.sourceCode,
            document.sourceUuid,
            document.number,
            document.isDeleted,
            document.deletedAt,
            expectedVersion,
          ],
        );
        if ((updated.rowCount ?? 0) === 0) {
          logFinanceMarker(
            options.logger,
            POSTGRES_FINANCE_LOG_MARKERS.versionGuard,
            "version guard rejected an update",
          );
          const exists = await executor.query<SqlRow>(
            "SELECT id FROM timesheets WHERE tenant_id = $1 AND id = $2",
            [scope.tenantId, id],
          );
          if (exists.rows[0] === undefined) {
            financeNotFound("timesheet");
          }
          financeVersionConflict("timesheet");
        }
        await executor.query(
          "DELETE FROM timesheet_cloud_lines WHERE tenant_id = $1 AND timesheet_id = $2",
          [scope.tenantId, id],
        );
        await executor.query(
          "DELETE FROM timesheet_lines WHERE tenant_id = $1 AND timesheet_id = $2",
          [scope.tenantId, id],
        );
        await insertLines(executor, scope.tenantId, document);
      });
    },

    appendHistory: async (entry: TimeSheetHistoryEntry): Promise<void> => {
      const scope = resolveScope(options, entry.tenantId);
      await runInScope(options, scope, "write", async (executor) => {
        await executor.query(
          `INSERT INTO history_entries
            (id, tenant_id, version, created_at, updated_at, entity_kind, entity_id, revision, snapshot,
             changed_by, changed_at, change_reason)
           VALUES ($1,$2,1,$3,$3,'timesheet',$4,$5,$6::jsonb,$7,$8,$9)
           ON CONFLICT (tenant_id, entity_kind, entity_id, revision) DO NOTHING`,
          [
            requireRecordId(entry.id, "history.id"),
            scope.tenantId,
            entry.at,
            entry.documentId,
            entry.version,
            serializeSnapshot({
              action: entry.action,
              before: entry.before,
              after: entry.after,
              closedRfcIds: entry.closedRfcIds,
            }),
            entry.actorId,
            entry.at,
            entry.action,
          ],
        );
      });
    },

    listHistory: async (
      tenantId: string,
      documentId: string,
    ): Promise<readonly TimeSheetHistoryEntry[]> => {
      const scope = resolveScope(options, tenantId);
      const id = requireDocumentId(documentId, "documentId");
      return runInScope(options, scope, "read", async (executor) => {
        const result = await executor.query<SqlRow>(
          `SELECT id, entity_id, revision, changed_by, changed_at, snapshot
             FROM history_entries
            WHERE tenant_id = $1 AND entity_kind = 'timesheet' AND entity_id = $2
            ORDER BY revision ASC, changed_at ASC, id ASC`,
          [scope.tenantId, id],
        );
        const entries: TimeSheetHistoryEntry[] = [];
        for (const row of result.rows) {
          const snapshot = rowRecordSnapshot(row);
          entries.push({
            id: rowString(row, "id"),
            tenantId: scope.tenantId,
            documentId: rowString(row, "entity_id"),
            version: rowBigIntRevision(row),
            action: snapshot.action as TimeSheetHistoryEntry["action"],
            actorId: rowString(row, "changed_by"),
            at: rowTimestamp(row, "changed_at"),
            before: (snapshot.before ?? null) as TimeSheetHistoryEntry["before"],
            after: snapshot.after as TimeSheetHistoryEntry["after"],
            closedRfcIds: Object.freeze((snapshot.closedRfcIds ?? []) as string[]),
          });
        }
        return Object.freeze(entries);
      });
    },
  });
}
// END_BLOCK_TIME_SHEET_REPOSITORY

interface HistorySnapshot {
  readonly action: string;
  readonly before?: unknown;
  readonly after?: unknown;
  readonly closedRfcIds?: readonly string[];
}

function rowRecordSnapshot(row: SqlRow): HistorySnapshot {
  const value = row["snapshot"];
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    invalidFinanceInput("snapshot", "must be a JSON object.");
  }
  return value as unknown as HistorySnapshot;
}

function rowBigIntRevision(row: SqlRow): bigint {
  const value = row["revision"];
  if (typeof value === "bigint") {
    return value;
  }
  if (typeof value === "number" && Number.isSafeInteger(value)) {
    return BigInt(value);
  }
  if (typeof value === "string" && /^\d+$/.test(value)) {
    return BigInt(value);
  }
  return invalidFinanceInput("revision", "must be a database bigint value.");
}

// START_CONTRACT: createBillingRfcPort
// INPUTS: Injected client/executor; findById is tenant-scoped and closeRfc runs on the caller ledger executor.
// OUTPUTS: BillingRfcPort with RFC status projection and idempotent Закрыт closure.
// ERRORS: POSTGRESFINANCE_* typed errors; closure never opens an independent transaction.
// END_CONTRACT: createBillingRfcPort
export function createBillingRfcPort(
  rawOptions: FinanceRepositoryOptions,
): BillingRfcPort {
  const options = resolveFinanceOptions(rawOptions);

  const readRecord = async (
    executor: PgExecutor,
    tenantId: string,
    rfcId: string,
  ): Promise<BillingRfcRecord | null> => {
    const result = await executor.query<SqlRow>(
      `SELECT id, tenant_id, client_id, number, project_id, responsible_employee_id, initiator_id,
              description, agreed_hours, payment_by_rfc, status, is_deleted
         FROM rfcs
        WHERE tenant_id = $1 AND id = $2`,
      [tenantId, rfcId],
    );
    const row = result.rows[0];
    if (row === undefined) {
      return null;
    }
    return {
      id: rowString(row, "id"),
      tenantId: rowString(row, "tenant_id"),
      clientId: rowString(row, "client_id"),
      number: rowStringOrNull(row, "number"),
      projectId: rowStringOrNull(row, "project_id"),
      responsibleId: rowStringOrNull(row, "responsible_employee_id"),
      initiatorId: rowStringOrNull(row, "initiator_id"),
      description: rowStringOrNull(row, "description"),
      agreedHours: decimalText(rowDecimal(row, "agreed_hours")),
      payByRfc: rowBoolean(row, "payment_by_rfc"),
      closed: rowString(row, "status") === RFC_CLOSED_STATUS,
      deleted: rowBoolean(row, "is_deleted"),
    };
  };

  return Object.freeze({
    findById: async (tenantId: string, rfcId: string): Promise<BillingRfcRecord | null> => {
      const scope = resolveScope(options, tenantId);
      const id = requireRecordId(rfcId, "rfcId");
      return runInScope(options, scope, "read", (executor) =>
        readRecord(executor, scope.tenantId, id),
      );
    },

    closeRfc: async (
      transaction: TimeSheetBillingTransaction,
      input: {
        readonly tenantId: string;
        readonly rfcId: string;
        readonly actorId: string;
        readonly closedAt: UtcTimestamp;
      },
    ): Promise<BillingRfcClosure> => {
      const executor = transaction.ledger?.executor ?? options.executor;
      if (executor === null || executor === undefined) {
        financePolicyViolation(
          "transaction",
          "closeRfc must run inside the caller billing/ledger transaction.",
        );
      }
      const scope = resolveScope(options, input.tenantId);
      const rfcId = requireRecordId(input.rfcId, "rfcId");
      const closedAt = toUtcTimestamp(input.closedAt);
      await applyTenantScope(executor, scope);
      const locked = await executor.query<SqlRow>(
        `SELECT id, number, status
           FROM rfcs
          WHERE tenant_id = $1 AND id = $2 AND is_deleted = false
          FOR UPDATE`,
        [scope.tenantId, rfcId],
      );
      const row = locked.rows[0];
      if (row === undefined) {
        financeNotFound("rfc");
      }
      if (rowString(row, "status") === RFC_CLOSED_STATUS) {
        return Object.freeze({
          rfcId,
          status: "already-closed" as const,
          number: rowStringOrNull(row, "number"),
        });
      }
      const updated = await executor.query<SqlRow>(
        `UPDATE rfcs SET status = $3, status_date = $4, billing_close_date = $4,
                         version = version + 1, updated_at = $5
          WHERE tenant_id = $1 AND id = $2
          RETURNING number`,
        [scope.tenantId, rfcId, RFC_CLOSED_STATUS, closedAt.slice(0, 10), closedAt],
      );
      return Object.freeze({
        rfcId,
        status: "closed" as const,
        number: rowStringOrNull(updated.rows[0] ?? {}, "number"),
      });
    },
  });
}

// START_CONTRACT: createBillingTimePort
// INPUTS: Injected client/executor plus tenant/task/billing date query.
// OUTPUTS: BillingTimePort reading ЗадачиДляОплаты.КлиентскоеВремя in whole minutes; null when absent.
// ERRORS: POSTGRESFINANCE_INVALID_INPUT for malformed identifiers.
// END_CONTRACT: createBillingTimePort
export function createBillingTimePort(
  rawOptions: FinanceRepositoryOptions,
): BillingTimePort {
  const options = resolveFinanceOptions(rawOptions);
  return Object.freeze({
    getBilledClientMinutes: async (query: {
      readonly tenantId: string;
      readonly taskId: string;
      readonly billingDate: string | null;
    }): Promise<number | null> => {
      const scope = resolveScope(options, query.tenantId);
      const taskId = requireRecordId(query.taskId, "taskId");
      if (query.billingDate !== null && query.billingDate !== undefined) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(query.billingDate)) {
          invalidFinanceInput("billingDate", "must be a YYYY-MM-DD date.");
        }
      }
      return runInScope(options, scope, "read", async (executor) => {
        const result = await executor.query<SqlRow>(
          `SELECT client_time_minutes
             FROM tasks
            WHERE tenant_id = $1 AND id = $2 AND is_deleted = false`,
          [scope.tenantId, taskId],
        );
        const row = result.rows[0];
        return row === undefined ? null : rowMinutesNumber(row, "client_time_minutes");
      });
    },
  });
}
