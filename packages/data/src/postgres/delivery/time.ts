// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Adapt M-026 work entries, daily work reports and append-only work-entry history to PostgreSQL.
// SCOPE: Work-entry repository (including task/client windows), daily-report repository and history repository.
// DEPENDS: M-002 PgExecutor; M-060 work_entries/daily_work_reports/daily_report_lines/history_entries; M-026 ports.
// LINKS: docs/modules/M-026.xml; docs/modules/M-062.xml; docs/verification/V-M-062.xml
// END_MODULE_CONTRACT

import type { PgExecutor, PgRow } from "../../foundation/index";
import type {
  DailyReportLine,
  DailyReportRepository,
  DailyWorkReport,
  WorkEntry,
  WorkEntryHistoryEntry,
  WorkEntryHistoryRepository,
  WorkEntryRepository,
  WorkEntrySnapshot,
  WorkEntryWriteOperation,
} from "../../../../domain/src/time-tracking/index";
import { appendHistoryRow, readHistoryRows } from "./history";
import {
  asBigIntValue,
  asBoolean,
  asOptionalText,
  asOptionalUtcTimestamp,
  asText,
  asUtcTimestamp,
  assertTenantInScope,
  buildInsert,
  buildVersionedUpdate,
  executeStatement,
  clientScopeClause,
  executeVersioned,
  jsonParam,
  openScope,
  queryRows,
  requireBoundedText,
  requireOptionalUuid,
  requireRecord,
  requireUuid,
  requireUtcTimestamp,
  requireWholeMinutes,
  valuesOf,
  type ResolvedDeliveryOptions,
} from "./sql";

export const WORK_ENTRY_COLUMNS = Object.freeze([
  "id", "tenant_id", "version", "created_at", "updated_at",
  "source_uuid", "source_ref", "human_number", "is_deleted", "deleted_at", "deleted_by",
  "period", "author_employee_id", "task_id", "client_id", "initiator_id", "minutes",
  "name", "description", "start_time", "end_time", "hidden", "source_identifier", "source_code",
] as const);

const WORK_ENTRY_UPDATE_COLUMNS = Object.freeze(
  WORK_ENTRY_COLUMNS.filter((column) => column !== "id" && column !== "tenant_id" && column !== "created_at"),
);

export const INSERT_WORK_ENTRY_SQL = buildInsert("work_entries", WORK_ENTRY_COLUMNS);
export const UPDATE_WORK_ENTRY_SQL = buildVersionedUpdate("work_entries", WORK_ENTRY_UPDATE_COLUMNS);

function workEntryValues(record: WorkEntry): Readonly<Record<string, unknown>> {
  return {
    id: requireUuid(record.id, "workEntry.id"),
    tenant_id: requireUuid(record.tenantId, "workEntry.tenantId"),
    version: record.version,
    created_at: record.createdAt,
    updated_at: record.updatedAt,
    source_uuid: null,
    source_ref: null,
    human_number: null,
    is_deleted: record.isDeleted,
    deleted_at: record.deletedAt,
    deleted_by: requireOptionalUuid(record.deletedBy, "workEntry.deletedBy"),
    period: requireUtcTimestamp(record.period, "workEntry.period"),
    author_employee_id: requireUuid(record.authorEmployeeId, "workEntry.authorEmployeeId"),
    task_id: requireOptionalUuid(record.taskId, "workEntry.taskId"),
    client_id: requireUuid(record.clientId, "workEntry.clientId"),
    initiator_id: requireOptionalUuid(record.initiatorId, "workEntry.initiatorId"),
    minutes: requireWholeMinutes(record.minutes, "workEntry.minutes"),
    name: requireBoundedText(record.name, "workEntry.name", 200),
    description: record.description,
    start_time: record.startTime,
    end_time: record.endTime,
    hidden: record.hidden,
    source_identifier: requireBoundedText(record.sourceIdentifier, "workEntry.sourceIdentifier", 128),
    source_code: record.sourceCode,
  };
}

function mapWorkEntry(row: PgRow): WorkEntry {
  return Object.freeze({
    id: requireUuid(row["id"], "workEntry.id"),
    tenantId: requireUuid(row["tenant_id"], "workEntry.tenant_id"),
    period: asUtcTimestamp(row["period"], "period"),
    authorEmployeeId: requireUuid(row["author_employee_id"], "author_employee_id"),
    taskId: asOptionalText(row["task_id"]),
    clientId: requireUuid(row["client_id"], "client_id"),
    initiatorId: asOptionalText(row["initiator_id"]),
    minutes: requireWholeMinutes(row["minutes"], "minutes"),
    name: asText(row["name"], "name"),
    description: asText(row["description"], "description"),
    startTime: asOptionalText(row["start_time"]),
    endTime: asOptionalText(row["end_time"]),
    hidden: asBoolean(row["hidden"], "hidden"),
    sourceIdentifier: asText(row["source_identifier"], "source_identifier"),
    sourceCode: asOptionalText(row["source_code"]),
    version: asBigIntValue(row["version"], "version"),
    isDeleted: asBoolean(row["is_deleted"], "is_deleted"),
    deletedAt: asOptionalUtcTimestamp(row["deleted_at"], "deleted_at"),
    deletedBy: asOptionalText(row["deleted_by"]),
    createdAt: asUtcTimestamp(row["created_at"], "created_at"),
    updatedAt: asUtcTimestamp(row["updated_at"], "updated_at"),
  });
}

// START_CONTRACT: createWorkEntryRepository
// INPUTS: Transaction-bound executor and repository scope.
// OUTPUTS: WorkEntryRepository with tenant/task/client/employee-window reads and optimistic versions.
// ERRORS: POSTGRESDELIVERY_* typed errors; zero versioned rows raise a version conflict.
// END_CONTRACT: createWorkEntryRepository
export function createWorkEntryRepository(
  executor: PgExecutor,
  options: ResolvedDeliveryOptions,
): WorkEntryRepository {
  const list = async (
    where: string,
    params: readonly unknown[],
    scope: ResolvedDeliveryOptions = options,
  ): Promise<readonly WorkEntry[]> => {
    await openScope(executor, scope);
    const scopedParams = [...params];
    const clause = clientScopeClause(scope, scopedParams);
    const rows = await queryRows<PgRow>(
      executor,
      `SELECT ${WORK_ENTRY_COLUMNS.join(", ")} FROM work_entries WHERE ${where}${clause} ORDER BY period ASC, id ASC`,
      scopedParams,
    );
    return Object.freeze(rows.map((row) => mapWorkEntry(row)));
  };

  const findById = async (id: string): Promise<WorkEntry | null> => {
    await openScope(executor, options);
    const params: unknown[] = [options.tenantId, requireUuid(id, "workEntryId")];
    const rows = await queryRows<PgRow>(
      executor,
      `SELECT ${WORK_ENTRY_COLUMNS.join(", ")} FROM work_entries WHERE tenant_id = $1 AND id = $2${clientScopeClause(options, params)} LIMIT 1`,
      params,
    );
    const row = rows[0];
    return row === undefined ? null : mapWorkEntry(row);
  };

  const findBySourceKey = async (tenantId: string, sourceIdentifier: string): Promise<WorkEntry | null> => {
    const tenant = assertTenantInScope(tenantId, options, "tenantId");
    await openScope(executor, options);
    const params: unknown[] = [tenant, requireBoundedText(sourceIdentifier, "sourceIdentifier", 128)];
    const rows = await queryRows<PgRow>(
      executor,
      `SELECT ${WORK_ENTRY_COLUMNS.join(", ")} FROM work_entries WHERE tenant_id = $1 AND source_identifier = $2${clientScopeClause(options, params)} ORDER BY id ASC LIMIT 1`,
      params,
    );
    const row = rows[0];
    return row === undefined ? null : mapWorkEntry(row);
  };

  const listByTenant = async (tenantId: string): Promise<readonly WorkEntry[]> => {
    const tenant = assertTenantInScope(tenantId, options, "tenantId");
    return list("tenant_id = $1", [tenant]);
  };

  const listByTask = async (tenantId: string, taskId: string): Promise<readonly WorkEntry[]> => {
    const tenant = assertTenantInScope(tenantId, options, "tenantId");
    return list("tenant_id = $1 AND task_id = $2", [tenant, requireUuid(taskId, "taskId")]);
  };

  const listByClient = async (tenantId: string, clientId: string): Promise<readonly WorkEntry[]> => {
    const tenant = assertTenantInScope(tenantId, options, "tenantId");
    const client = requireUuid(clientId, "clientId");
    return list("tenant_id = $1 AND client_id = $2", [tenant, client], {
      ...options,
      clientId: client,
    });
  };

  const listByCounterparty = async (clientId: string): Promise<readonly WorkEntry[]> => {
    const client = requireUuid(clientId, "clientId");
    return list("tenant_id = $1 AND client_id = $2", [options.tenantId, client], {
      ...options,
      clientId: client,
    });
  };

  const listByEmployeeWindow = async (
    tenantId: string,
    employeeId: string,
    fromInclusive: string,
    toExclusive: string,
  ): Promise<readonly WorkEntry[]> => {
    const tenant = assertTenantInScope(tenantId, options, "tenantId");
    return list(
      "tenant_id = $1 AND author_employee_id = $2 AND period >= $3 AND period < $4",
      [
        tenant,
        requireUuid(employeeId, "employeeId"),
        requireUtcTimestamp(fromInclusive, "fromInclusive"),
        requireUtcTimestamp(toExclusive, "toExclusive"),
      ],
    );
  };

  const insert = async (record: WorkEntry): Promise<void> => {
    assertTenantInScope(record.tenantId, options, "workEntry.tenantId");
    await openScope(executor, options);
    await executeStatement(executor, INSERT_WORK_ENTRY_SQL, valuesOf(WORK_ENTRY_COLUMNS, workEntryValues(record)));
  };

  const save = async (record: WorkEntry, expectedVersion: bigint): Promise<void> => {
    assertTenantInScope(record.tenantId, options, "workEntry.tenantId");
    await openScope(executor, options);
    await executeVersioned(
      executor,
      UPDATE_WORK_ENTRY_SQL,
      [record.tenantId, record.id, ...valuesOf(WORK_ENTRY_UPDATE_COLUMNS, workEntryValues(record)), expectedVersion],
      "workEntry.version",
    );
  };

  return Object.freeze({
    findById,
    findBySourceKey,
    listByTenant,
    listByTask,
    listByClient,
    listByCounterparty,
    listByEmployeeWindow,
    insert,
    save,
  });
}

// START_CONTRACT: createWorkEntryHistoryRepository
// INPUTS: Transaction-bound executor and repository scope.
// OUTPUTS: Append-only work-entry history ordered by sequence.
// ERRORS: Duplicate sequences raise a policy violation; malformed entries raise invalid input.
// END_CONTRACT: createWorkEntryHistoryRepository
export function createWorkEntryHistoryRepository(
  executor: PgExecutor,
  options: ResolvedDeliveryOptions,
): WorkEntryHistoryRepository {
  const listByWorkEntry = async (
    tenantId: string,
    workEntryId: string,
  ): Promise<readonly WorkEntryHistoryEntry[]> => {
    assertTenantInScope(tenantId, options, "tenantId");
    await openScope(executor, options);
    const rows = await readHistoryRows(executor, tenantId, "workEntry", workEntryId);
    return Object.freeze(
      rows.map((row) => {
        const envelope = requireRecord(row.snapshot, "workEntryHistory.snapshot");
        return Object.freeze({
          id: row.id,
          tenantId,
          workEntryId,
          sequence: Number(row.revision),
          operation: (row.operation ?? "update") as WorkEntryWriteOperation,
          actorId: requireUuid(row.actorId, "workEntryHistory.changed_by"),
          occurredAt: row.occurredAt,
          version: row.version,
          before: (envelope["before"] ?? null) as WorkEntrySnapshot | null,
          after: envelope["after"] as WorkEntrySnapshot,
        });
      }),
    );
  };

  const append = async (entry: WorkEntryHistoryEntry): Promise<void> => {
    assertTenantInScope(entry.tenantId, options, "history.tenantId");
    await openScope(executor, options);
    await appendHistoryRow(executor, {
      id: entry.id,
      tenantId: entry.tenantId,
      entityKind: "workEntry",
      entityId: entry.workEntryId,
      revision: BigInt(entry.sequence),
      version: entry.version,
      operation: entry.operation,
      actorId: entry.actorId,
      occurredAt: entry.occurredAt,
      snapshot: { before: entry.before, after: entry.after },
    });
  };

  return Object.freeze({ listByWorkEntry, append });
}

const DAILY_REPORT_COLUMNS = Object.freeze([
  "id", "tenant_id", "version", "created_at", "updated_at",
  "employee_id", "report_at", "number", "line_count",
  "total_spent_minutes", "total_plan_minutes", "total_fact_minutes",
] as const);

const DAILY_REPORT_UPDATE_COLUMNS = Object.freeze(
  DAILY_REPORT_COLUMNS.filter((column) => column !== "id" && column !== "tenant_id" && column !== "created_at"),
);

const INSERT_DAILY_REPORT_SQL = buildInsert("daily_work_reports", DAILY_REPORT_COLUMNS);
const UPDATE_DAILY_REPORT_SQL = buildVersionedUpdate("daily_work_reports", DAILY_REPORT_UPDATE_COLUMNS);

function reportValues(record: DailyWorkReport): Readonly<Record<string, unknown>> {
  return {
    id: requireUuid(record.id, "dailyReport.id"),
    tenant_id: requireUuid(record.tenantId, "dailyReport.tenantId"),
    version: record.version,
    created_at: record.createdAt,
    updated_at: record.updatedAt,
    employee_id: requireUuid(record.employeeId, "dailyReport.employeeId"),
    report_at: requireUtcTimestamp(record.reportDate, "dailyReport.reportDate"),
    number: record.number,
    line_count: record.lineCount,
    total_spent_minutes: requireWholeMinutes(record.totalSpentMinutes, "dailyReport.totalSpentMinutes"),
    total_plan_minutes: requireWholeMinutes(record.totalPlanMinutes, "dailyReport.totalPlanMinutes"),
    total_fact_minutes: requireWholeMinutes(record.totalFactMinutes, "dailyReport.totalFactMinutes"),
  };
}

async function loadReportLines(
  executor: PgExecutor,
  tenantId: string,
  reportIds: readonly string[],
): Promise<ReadonlyMap<string, readonly DailyReportLine[]>> {
  const lines = new Map<string, DailyReportLine[]>();
  for (const reportId of reportIds) {
    lines.set(reportId, []);
  }
  if (reportIds.length === 0) {
    return lines;
  }
  const rows = await queryRows<PgRow>(
    executor,
    "SELECT report_id, line_number, task_id, task_number, task_name, status, project_id, executor_employee_id, responsible_employee_id, spent_minutes, plan_minutes, fact_minutes, comment FROM daily_report_lines WHERE tenant_id = $1 AND report_id = ANY($2::uuid[]) ORDER BY report_id ASC, line_number ASC",
    [tenantId, reportIds],
  );
  for (const row of rows) {
    lines.get(asText(row["report_id"], "report_id"))?.push(
      Object.freeze({
        lineNumber: Number(asBigIntValue(row["line_number"], "line_number")),
        taskId: asOptionalText(row["task_id"]),
        taskNumber: asOptionalText(row["task_number"]),
        taskName: asText(row["task_name"], "task_name"),
        status: asOptionalText(row["status"]) as DailyReportLine["status"],
        projectId: asOptionalText(row["project_id"]),
        executorEmployeeId: asOptionalText(row["executor_employee_id"]),
        responsibleEmployeeId: asOptionalText(row["responsible_employee_id"]),
        spentMinutes: requireWholeMinutes(row["spent_minutes"], "spent_minutes"),
        planMinutes: requireWholeMinutes(row["plan_minutes"], "plan_minutes"),
        factMinutes: requireWholeMinutes(row["fact_minutes"], "fact_minutes"),
        comment: asOptionalText(row["comment"]),
      }),
    );
  }
  return lines;
}

function mapReport(row: PgRow, lines: readonly DailyReportLine[]): DailyWorkReport {
  return Object.freeze({
    id: requireUuid(row["id"], "dailyReport.id"),
    tenantId: requireUuid(row["tenant_id"], "dailyReport.tenant_id"),
    employeeId: requireUuid(row["employee_id"], "employee_id"),
    reportDate: asUtcTimestamp(row["report_at"], "report_at"),
    number: asOptionalText(row["number"]),
    lines: Object.freeze([...lines]),
    lineCount: Number(asBigIntValue(row["line_count"], "line_count")),
    totalSpentMinutes: requireWholeMinutes(row["total_spent_minutes"], "total_spent_minutes"),
    totalPlanMinutes: requireWholeMinutes(row["total_plan_minutes"], "total_plan_minutes"),
    totalFactMinutes: requireWholeMinutes(row["total_fact_minutes"], "total_fact_minutes"),
    version: asBigIntValue(row["version"], "version"),
    createdAt: asUtcTimestamp(row["created_at"], "created_at"),
    updatedAt: asUtcTimestamp(row["updated_at"], "updated_at"),
  });
}

async function replaceReportLines(executor: PgExecutor, record: DailyWorkReport): Promise<void> {
  const tenantId = requireUuid(record.tenantId, "dailyReport.tenantId");
  const reportId = requireUuid(record.id, "dailyReport.id");
  await executeStatement(executor, "DELETE FROM daily_report_lines WHERE tenant_id = $1 AND report_id = $2", [tenantId, reportId]);
  if (record.lines.length === 0) {
    return;
  }
  const payload = record.lines.map((line) => ({
    lineNumber: line.lineNumber,
    taskId: line.taskId === null ? null : requireUuid(line.taskId, "dailyReport.lines[].taskId"),
    taskNumber: line.taskNumber,
    taskName: requireBoundedText(line.taskName, "dailyReport.lines[].taskName", 300),
    status: line.status,
    projectId: line.projectId === null ? null : requireUuid(line.projectId, "dailyReport.lines[].projectId"),
    executorEmployeeId: line.executorEmployeeId === null ? null : requireUuid(line.executorEmployeeId, "dailyReport.lines[].executorEmployeeId"),
    responsibleEmployeeId: line.responsibleEmployeeId === null ? null : requireUuid(line.responsibleEmployeeId, "dailyReport.lines[].responsibleEmployeeId"),
    spentMinutes: requireWholeMinutes(line.spentMinutes, "dailyReport.lines[].spentMinutes").toString(),
    planMinutes: requireWholeMinutes(line.planMinutes, "dailyReport.lines[].planMinutes").toString(),
    factMinutes: requireWholeMinutes(line.factMinutes, "dailyReport.lines[].factMinutes").toString(),
    comment: line.comment,
  }));
  await executeStatement(
    executor,
    "INSERT INTO daily_report_lines (tenant_id, report_id, line_number, task_id, task_number, task_name, status, project_id, executor_employee_id, responsible_employee_id, spent_minutes, plan_minutes, fact_minutes, comment) SELECT $1::uuid, $2::uuid, (value->>'lineNumber')::int, (value->>'taskId')::uuid, value->>'taskNumber', value->>'taskName', value->>'status', (value->>'projectId')::uuid, (value->>'executorEmployeeId')::uuid, (value->>'responsibleEmployeeId')::uuid, (value->>'spentMinutes')::bigint, (value->>'planMinutes')::bigint, (value->>'factMinutes')::bigint, value->>'comment' FROM jsonb_array_elements($3::jsonb) AS value",
    [tenantId, reportId, jsonParam(payload)],
  );
}

// START_CONTRACT: createDailyReportRepository
// INPUTS: Transaction-bound executor and repository scope.
// OUTPUTS: DailyReportRepository with employee/day lookup, report lines and optimistic versions.
// ERRORS: POSTGRESDELIVERY_* typed errors; zero versioned rows raise a version conflict.
// END_CONTRACT: createDailyReportRepository
export function createDailyReportRepository(
  executor: PgExecutor,
  options: ResolvedDeliveryOptions,
): DailyReportRepository {
  const hydrate = async (rows: readonly PgRow[]): Promise<readonly DailyWorkReport[]> => {
    const lines = await loadReportLines(executor, options.tenantId, rows.map((row) => asText(row["id"], "id")));
    return Object.freeze(
      rows.map((row) => mapReport(row, lines.get(asText(row["id"], "id")) ?? [])),
    );
  };

  const findByEmployeeDay = async (
    tenantId: string,
    employeeId: string,
    reportDate: string,
  ): Promise<DailyWorkReport | null> => {
    const tenant = assertTenantInScope(tenantId, options, "tenantId");
    await openScope(executor, options);
    const rows = await queryRows<PgRow>(
      executor,
      `SELECT ${DAILY_REPORT_COLUMNS.join(", ")} FROM daily_work_reports WHERE tenant_id = $1 AND employee_id = $2 AND report_at = $3 LIMIT 1`,
      [tenant, requireUuid(employeeId, "employeeId"), requireUtcTimestamp(reportDate, "reportDate")],
    );
    const hydrated = await hydrate(rows);
    return hydrated[0] ?? null;
  };

  const listByTenant = async (tenantId: string): Promise<readonly DailyWorkReport[]> => {
    const tenant = assertTenantInScope(tenantId, options, "tenantId");
    await openScope(executor, options);
    const rows = await queryRows<PgRow>(
      executor,
      `SELECT ${DAILY_REPORT_COLUMNS.join(", ")} FROM daily_work_reports WHERE tenant_id = $1 ORDER BY report_at ASC, employee_id ASC`,
      [tenant],
    );
    return hydrate(rows);
  };

  const insert = async (record: DailyWorkReport): Promise<void> => {
    assertTenantInScope(record.tenantId, options, "dailyReport.tenantId");
    await openScope(executor, options);
    await executeStatement(executor, INSERT_DAILY_REPORT_SQL, valuesOf(DAILY_REPORT_COLUMNS, reportValues(record)));
    await replaceReportLines(executor, record);
  };

  const save = async (record: DailyWorkReport, expectedVersion: bigint): Promise<void> => {
    assertTenantInScope(record.tenantId, options, "dailyReport.tenantId");
    await openScope(executor, options);
    await executeVersioned(
      executor,
      UPDATE_DAILY_REPORT_SQL,
      [record.tenantId, record.id, ...valuesOf(DAILY_REPORT_UPDATE_COLUMNS, reportValues(record)), expectedVersion],
      "dailyReport.version",
    );
    await replaceReportLines(executor, record);
  };

  return Object.freeze({ findByEmployeeDay, listByTenant, insert, save });
}

/** Exposed for tests: optional minutes nullability helper is intentionally unused by reports. */
export const TIME_TRACKING_SQL_CONTRACT = Object.freeze({
  insertWorkEntry: INSERT_WORK_ENTRY_SQL,
  updateWorkEntry: UPDATE_WORK_ENTRY_SQL,
  insertReport: INSERT_DAILY_REPORT_SQL,
  updateReport: UPDATE_DAILY_REPORT_SQL,
});
