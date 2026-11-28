// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Adapt the M-022 task aggregate, history, outbox domain events, call links and number allocation to PostgreSQL.
// SCOPE: Task repository plus history/event repositories and the Document.Задача number allocator.
// DEPENDS: M-002 PgExecutor; M-060 tasks/task_work_lines/task_call_links/history_entries/outbox_messages; M-022 ports.
// LINKS: docs/modules/M-022.xml; docs/modules/M-062.xml; docs/verification/V-M-062.xml
// END_MODULE_CONTRACT

import type { PgExecutor, PgRow } from "../../foundation/index";
import type {
  Task,
  TaskCallLink,
  TaskCallLinkOwner,
  TaskDomainEvent,
  TaskEventRepository,
  TaskHistoryEntry,
  TaskHistoryRepository,
  TaskHistorySnapshot,
  TaskLifecycleDates,
  TaskNumberAllocator,
  TaskRepository,
  TaskStatus,
  TaskWorkLine,
  TaskWriteOperation,
} from "../../../../domain/src/tasks/index";
import { appendHistoryRow, readHistoryRows } from "./history";
import {
  asBigIntValue,
  asBoolean,
  asJson,
  asOptionalText,
  asOptionalUtcTimestamp,
  asText,
  asUtcTimestamp,
  assertClientInScope,
  assertTenantInScope,
  buildInsert,
  buildVersionedUpdate,
  clientScopeClause,
  executeStatement,
  executeVersioned,
  jsonParam,
  logMarker,
  openScope,
  queryRows,
  requireArray,
  requireBoundedText,
  requireOptionalUuid,
  requireRecord,
  requireUuid,
  requireWholeMinutes,
  valuesOf,
  type ResolvedDeliveryOptions,
} from "./sql";

export const DELIVERY_TASK_LOG_MARKERS = Object.freeze({
  applyTransition: "[PostgresRepositoriesDelivery][TaskRepositories][BLOCK_APPLY_TRANSITION]",
});

export const TASK_COLUMNS = Object.freeze([
  "id", "tenant_id", "version", "created_at", "updated_at",
  "is_deleted", "deleted_at", "deleted_by",
  "client_id", "rfc_id", "project_id", "system_id", "database_id",
  "name", "description", "description_for_task", "final_comment", "internal_final_comment",
  "description_for_luvr", "description_for_release",
  "type", "consultation_type", "priority", "status", "previous_status",
  "author_id", "responsible_employee_id", "executor_employee_id", "initiator_id",
  "planned_responsible_minutes", "planned_executor_minutes", "actual_author_minutes",
  "actual_executor_minutes", "actual_responsible_minutes", "client_time_minutes",
  "on_production", "on_test", "our_mistake", "urgent", "client_approved",
  "work_after_update", "use_for_site",
  "billing_at", "required_at", "required_client_at", "initial_required_at", "appeal_at",
  "cancellation_reason", "status_at", "executor_handover_at", "execution_at", "acceptance_at",
  "test_approval_at", "client_handover_at", "decision_at", "cancel_at",
  "source_url", "source_number", "source_uuid",
] as const);

export const TASK_UPDATE_COLUMNS = Object.freeze(
  TASK_COLUMNS.filter((column) => column !== "id" && column !== "tenant_id" && column !== "created_at"),
);

export const INSERT_TASK_SQL = buildInsert("tasks", TASK_COLUMNS);
export const UPDATE_TASK_SQL = buildVersionedUpdate("tasks", TASK_UPDATE_COLUMNS);

function taskValues(record: Task): Readonly<Record<string, unknown>> {
  return {
    id: requireUuid(record.id, "task.id"),
    tenant_id: requireUuid(record.tenantId, "task.tenantId"),
    version: record.version,
    created_at: record.createdAt,
    updated_at: record.updatedAt,
    is_deleted: record.isDeleted,
    deleted_at: record.deletedAt,
    deleted_by: requireOptionalUuid(record.deletedBy, "task.deletedBy"),
    client_id: requireUuid(record.clientId, "task.clientId"),
    rfc_id: requireOptionalUuid(record.rfcId, "task.rfcId"),
    project_id: requireOptionalUuid(record.projectId, "task.projectId"),
    system_id: requireOptionalUuid(record.systemId, "task.systemId"),
    database_id: requireOptionalUuid(record.databaseId, "task.databaseId"),
    name: requireBoundedText(record.name, "task.name", 200),
    description: record.description,
    description_for_task: record.descriptionForTask,
    final_comment: record.finalComment,
    internal_final_comment: record.internalFinalComment,
    description_for_luvr: record.descriptionForLuvr,
    description_for_release: record.descriptionForRelease,
    type: record.type,
    consultation_type: record.consultationType,
    priority: record.priority,
    status: requireBoundedText(record.status, "task.status", 64),
    previous_status: record.previousStatus,
    author_id: requireOptionalUuid(record.authorId, "task.authorId"),
    responsible_employee_id: requireOptionalUuid(record.responsibleEmployeeId, "task.responsibleEmployeeId"),
    executor_employee_id: requireOptionalUuid(record.executorEmployeeId, "task.executorEmployeeId"),
    initiator_id: requireOptionalUuid(record.initiatorId, "task.initiatorId"),
    planned_responsible_minutes: requireWholeMinutes(record.plannedResponsibleMinutes, "task.plannedResponsibleMinutes"),
    planned_executor_minutes: requireWholeMinutes(record.plannedExecutorMinutes, "task.plannedExecutorMinutes"),
    actual_author_minutes: requireWholeMinutes(record.actualAuthorMinutes, "task.actualAuthorMinutes"),
    actual_executor_minutes: requireWholeMinutes(record.actualExecutorMinutes, "task.actualExecutorMinutes"),
    actual_responsible_minutes: requireWholeMinutes(record.actualResponsibleMinutes, "task.actualResponsibleMinutes"),
    client_time_minutes: requireWholeMinutes(record.clientTimeMinutes, "task.clientTimeMinutes"),
    on_production: record.onProduction,
    on_test: record.onTest,
    our_mistake: record.ourMistake,
    urgent: record.urgent,
    client_approved: record.clientApproved,
    work_after_update: record.workAfterUpdate,
    use_for_site: record.useForSite,
    billing_at: record.billingDate,
    required_at: record.requiredDate,
    required_client_at: record.requiredClientDate,
    initial_required_at: record.initialRequiredDate,
    appeal_at: record.appealDate,
    cancellation_reason: record.cancellationReason,
    status_at: record.statusDate,
    executor_handover_at: record.executorHandoverDate,
    execution_at: record.executionDate,
    acceptance_at: record.acceptanceDate,
    test_approval_at: record.testApprovalDate,
    client_handover_at: record.clientHandoverDate,
    decision_at: record.decisionDate,
    cancel_at: record.cancelDate,
    source_url: record.sourceUrl,
    source_number: record.sourceNumber,
    source_uuid: requireOptionalUuid(record.sourceUuid, "task.sourceUuid"),
  };
}

function mapTask(row: PgRow, callLinks: readonly TaskCallLink[], workLines: readonly TaskWorkLine[]): Task {
  const lifecycle: TaskLifecycleDates = {
    statusDate: asUtcTimestamp(row["status_at"], "status_at"),
    executorHandoverDate: asOptionalUtcTimestamp(row["executor_handover_at"], "executor_handover_at"),
    executionDate: asOptionalUtcTimestamp(row["execution_at"], "execution_at"),
    acceptanceDate: asOptionalUtcTimestamp(row["acceptance_at"], "acceptance_at"),
    testApprovalDate: asOptionalUtcTimestamp(row["test_approval_at"], "test_approval_at"),
    clientHandoverDate: asOptionalUtcTimestamp(row["client_handover_at"], "client_handover_at"),
    decisionDate: asOptionalUtcTimestamp(row["decision_at"], "decision_at"),
    cancelDate: asOptionalUtcTimestamp(row["cancel_at"], "cancel_at"),
  };
  return Object.freeze({
    id: requireUuid(row["id"], "task.id"),
    tenantId: requireUuid(row["tenant_id"], "task.tenant_id"),
    version: asBigIntValue(row["version"], "version"),
    clientId: requireUuid(row["client_id"], "task.client_id"),
    rfcId: asOptionalText(row["rfc_id"]),
    projectId: asOptionalText(row["project_id"]),
    systemId: asOptionalText(row["system_id"]),
    databaseId: asOptionalText(row["database_id"]),
    name: asText(row["name"], "name"),
    description: asText(row["description"], "description"),
    descriptionForTask: asOptionalText(row["description_for_task"]),
    finalComment: asOptionalText(row["final_comment"]),
    internalFinalComment: asOptionalText(row["internal_final_comment"]),
    descriptionForLuvr: asOptionalText(row["description_for_luvr"]),
    descriptionForRelease: asOptionalText(row["description_for_release"]),
    type: asOptionalText(row["type"]) as Task["type"],
    consultationType: asOptionalText(row["consultation_type"]) as Task["consultationType"],
    priority: asOptionalText(row["priority"]) as Task["priority"],
    authorId: asOptionalText(row["author_id"]),
    responsibleEmployeeId: asOptionalText(row["responsible_employee_id"]),
    executorEmployeeId: asOptionalText(row["executor_employee_id"]),
    initiatorId: asOptionalText(row["initiator_id"]),
    plannedResponsibleMinutes: requireWholeMinutes(row["planned_responsible_minutes"], "planned_responsible_minutes"),
    plannedExecutorMinutes: requireWholeMinutes(row["planned_executor_minutes"], "planned_executor_minutes"),
    actualAuthorMinutes: requireWholeMinutes(row["actual_author_minutes"], "actual_author_minutes"),
    actualExecutorMinutes: requireWholeMinutes(row["actual_executor_minutes"], "actual_executor_minutes"),
    actualResponsibleMinutes: requireWholeMinutes(row["actual_responsible_minutes"], "actual_responsible_minutes"),
    clientTimeMinutes: requireWholeMinutes(row["client_time_minutes"], "client_time_minutes"),
    onProduction: asBoolean(row["on_production"], "on_production"),
    onTest: asBoolean(row["on_test"], "on_test"),
    ourMistake: asBoolean(row["our_mistake"], "our_mistake"),
    urgent: asBoolean(row["urgent"], "urgent"),
    clientApproved: asBoolean(row["client_approved"], "client_approved"),
    workAfterUpdate: asBoolean(row["work_after_update"], "work_after_update"),
    useForSite: asBoolean(row["use_for_site"], "use_for_site"),
    billingDate: asOptionalUtcTimestamp(row["billing_at"], "billing_at"),
    requiredDate: asOptionalUtcTimestamp(row["required_at"], "required_at"),
    requiredClientDate: asOptionalUtcTimestamp(row["required_client_at"], "required_client_at"),
    initialRequiredDate: asOptionalUtcTimestamp(row["initial_required_at"], "initial_required_at"),
    appealDate: asOptionalUtcTimestamp(row["appeal_at"], "appeal_at"),
    cancellationReason: asOptionalText(row["cancellation_reason"]) as Task["cancellationReason"],
    callLinks: Object.freeze([...callLinks]),
    workLines: Object.freeze([...workLines]),
    sourceUrl: asOptionalText(row["source_url"]),
    sourceNumber: asOptionalText(row["source_number"]),
    sourceUuid: asOptionalText(row["source_uuid"]),
    status: asText(row["status"], "status") as TaskStatus,
    previousStatus: (asOptionalText(row["previous_status"]) ?? null) as TaskStatus | null,
    isDeleted: asBoolean(row["is_deleted"], "is_deleted"),
    deletedAt: asOptionalUtcTimestamp(row["deleted_at"], "deleted_at"),
    deletedBy: asOptionalText(row["deleted_by"]),
    createdAt: asUtcTimestamp(row["created_at"], "created_at"),
    updatedAt: asUtcTimestamp(row["updated_at"], "updated_at"),
    ...lifecycle,
  });
}

interface TaskChildren {
  readonly callLinks: readonly TaskCallLink[];
  readonly workLines: readonly TaskWorkLine[];
}

async function loadChildren(
  executor: PgExecutor,
  tenantId: string,
  taskIds: readonly string[],
): Promise<ReadonlyMap<string, TaskChildren>> {
  const links = new Map<string, TaskCallLink[]>();
  const lines = new Map<string, TaskWorkLine[]>();
  for (const taskId of taskIds) {
    links.set(taskId, []);
    lines.set(taskId, []);
  }
  if (taskIds.length === 0) {
    return new Map();
  }
  const callRows = await queryRows<PgRow>(
    executor,
    "SELECT task_id, call_id, client_employee_id, started_at, ended_at, duration_minutes FROM task_call_links WHERE tenant_id = $1 AND task_id = ANY($2::uuid[]) ORDER BY task_id ASC, call_id ASC",
    [tenantId, taskIds],
  );
  for (const row of callRows) {
    links.get(asText(row["task_id"], "task_id"))?.push(
      Object.freeze({
        callId: asText(row["call_id"], "call_id"),
        clientEmployeeId: asOptionalText(row["client_employee_id"]),
        startedAt: asOptionalUtcTimestamp(row["started_at"], "started_at"),
        endedAt: asOptionalUtcTimestamp(row["ended_at"], "ended_at"),
        durationMinutes: requireWholeMinutes(row["duration_minutes"], "duration_minutes"),
      }),
    );
  }
  const lineRows = await queryRows<PgRow>(
    executor,
    "SELECT task_id, work_type_ref, quantity, minutes FROM task_work_lines WHERE tenant_id = $1 AND task_id = ANY($2::uuid[]) ORDER BY task_id ASC, line_number ASC",
    [tenantId, taskIds],
  );
  for (const row of lineRows) {
    lines.get(asText(row["task_id"], "task_id"))?.push(
      Object.freeze({
        workTypeId: asText(row["work_type_ref"], "work_type_ref"),
        quantity: asBigIntValue(row["quantity"], "quantity"),
        minutes: requireWholeMinutes(row["minutes"], "minutes"),
      }),
    );
  }
  const result = new Map<string, TaskChildren>();
  for (const taskId of taskIds) {
    result.set(
      taskId,
      Object.freeze({
        callLinks: Object.freeze([...(links.get(taskId) ?? [])]),
        workLines: Object.freeze([...(lines.get(taskId) ?? [])]),
      }),
    );
  }
  return result;
}

async function replaceChildren(executor: PgExecutor, record: Task): Promise<void> {
  const tenantId = requireUuid(record.tenantId, "task.tenantId");
  const taskId = requireUuid(record.id, "task.id");
  await executeStatement(executor, "DELETE FROM task_call_links WHERE tenant_id = $1 AND task_id = $2", [tenantId, taskId]);
  await executeStatement(executor, "DELETE FROM task_work_lines WHERE tenant_id = $1 AND task_id = $2", [tenantId, taskId]);
  const calls = requireArray(record.callLinks, "task.callLinks");
  if (calls.length > 0) {
    const values = calls.map((link) => {
      const record2 = requireRecord(link, "task.callLinks[]");
      return {
        callId: asText(record2["callId"], "callId"),
        clientEmployeeId: requireOptionalUuid(record2["clientEmployeeId"], "callLinks.clientEmployeeId"),
        startedAt: record2["startedAt"],
        endedAt: record2["endedAt"],
        durationMinutes: requireWholeMinutes(record2["durationMinutes"], "callLinks.durationMinutes").toString(),
      };
    });
    await executeStatement(
      executor,
      "INSERT INTO task_call_links (tenant_id, task_id, call_id, client_employee_id, started_at, ended_at, duration_minutes) SELECT $1::uuid, $2::uuid, value->>'callId', (value->>'clientEmployeeId')::uuid, (value->>'startedAt')::timestamptz, (value->>'endedAt')::timestamptz, (value->>'durationMinutes')::bigint FROM jsonb_array_elements($3::jsonb) AS value",
      [tenantId, taskId, jsonParam(values)],
    );
  }
  const workLines = requireArray(record.workLines, "task.workLines");
  if (workLines.length > 0) {
    await executeStatement(
      executor,
      "INSERT INTO task_work_lines (tenant_id, task_id, line_number, work_type_ref, quantity, minutes) SELECT $1::uuid, $2::uuid, ordinal::int, value->>'workTypeId', (value->>'quantity')::bigint, (value->>'minutes')::bigint FROM jsonb_array_elements($3::jsonb) WITH ORDINALITY AS t(value, ordinal)",
      [tenantId, taskId, jsonParam(workLines.map((line) => ({
        workTypeId: requireBoundedText((line as TaskWorkLine).workTypeId, "task.workLines[].workTypeId", 128),
        quantity: requireWholeMinutes((line as TaskWorkLine).quantity, "task.workLines[].quantity").toString(),
        minutes: requireWholeMinutes((line as TaskWorkLine).minutes, "task.workLines[].minutes").toString(),
      })))],
    );
  }
}

// START_CONTRACT: createTaskRepository
// INPUTS: Transaction-bound executor and repository scope.
// OUTPUTS: TaskRepository with call-link/work-line children, lifecycle dates and optimistic versions.
// ERRORS: POSTGRESDELIVERY_* typed errors; zero versioned rows raise a version conflict.
// END_CONTRACT: createTaskRepository
export function createTaskRepository(
  executor: PgExecutor,
  options: ResolvedDeliveryOptions,
): TaskRepository {
  const hydrate = async (rows: readonly PgRow[]): Promise<readonly Task[]> => {
    const children = await loadChildren(executor, options.tenantId, rows.map((row) => asText(row["id"], "id")));
    return Object.freeze(
      rows.map((row) => {
        const child = children.get(asText(row["id"], "id"));
        return mapTask(row, child?.callLinks ?? [], child?.workLines ?? []);
      }),
    );
  };

  const findById = async (id: string): Promise<Task | null> => {
    await openScope(executor, options);
    const params: unknown[] = [options.tenantId, requireUuid(id, "taskId")];
    const sql = `SELECT ${TASK_COLUMNS.join(", ")} FROM tasks WHERE tenant_id = $1 AND id = $2${clientScopeClause(options, params)} LIMIT 1`;
    const hydrated = await hydrate(await queryRows<PgRow>(executor, sql, params));
    return hydrated[0] ?? null;
  };

  const findBySourceNumber = async (tenantId: string, sourceNumber: string): Promise<Task | null> => {
    const tenant = assertTenantInScope(tenantId, options, "tenantId");
    await openScope(executor, options);
    const params: unknown[] = [tenant, requireBoundedText(sourceNumber, "sourceNumber", 64)];
    const sql = `SELECT ${TASK_COLUMNS.join(", ")} FROM tasks WHERE tenant_id = $1 AND source_number = $2${clientScopeClause(options, params)} ORDER BY id ASC LIMIT 1`;
    const hydrated = await hydrate(await queryRows<PgRow>(executor, sql, params));
    return hydrated[0] ?? null;
  };

  const listByTenant = async (tenantId: string): Promise<readonly Task[]> => {
    const tenant = assertTenantInScope(tenantId, options, "tenantId");
    await openScope(executor, options);
    const params: unknown[] = [tenant];
    const sql = `SELECT ${TASK_COLUMNS.join(", ")} FROM tasks WHERE tenant_id = $1${clientScopeClause(options, params)} ORDER BY created_at ASC, id ASC`;
    return hydrate(await queryRows<PgRow>(executor, sql, params));
  };

  const listByClient = async (clientId: string): Promise<readonly Task[]> => {
    const client = requireUuid(clientId, "clientId");
    await openScope(executor, Object.freeze({ ...options, clientId: client }));
    const rows = await queryRows<PgRow>(
      executor,
      `SELECT ${TASK_COLUMNS.join(", ")} FROM tasks WHERE tenant_id = $1 AND client_id = $2 ORDER BY created_at ASC, id ASC`,
      [options.tenantId, client],
    );
    return hydrate(rows);
  };

  const findCallLinkOwners = async (input: {
    readonly tenantId: string;
    readonly excludeTaskId: string | null;
    readonly callIds: readonly string[];
  }): Promise<readonly TaskCallLinkOwner[]> => {
    const tenant = assertTenantInScope(input.tenantId, options, "tenantId");
    const callIds = requireArray(input.callIds, "callIds").map((value) => requireBoundedText(value, "callIds[]", 128));
    if (callIds.length === 0) {
      return Object.freeze([]);
    }
    const excludeTaskId = input.excludeTaskId === null ? null : requireUuid(input.excludeTaskId, "excludeTaskId");
    await openScope(executor, options);
    const rows = await queryRows<PgRow>(
      executor,
      "SELECT task_id, call_id FROM task_call_links WHERE tenant_id = $1 AND call_id = ANY($2::text[]) AND ($3::uuid IS NULL OR task_id <> $3::uuid) ORDER BY task_id ASC, call_id ASC",
      [tenant, callIds, excludeTaskId],
    );
    return Object.freeze(
      rows.map((row) =>
        Object.freeze({
          taskId: requireUuid(row["task_id"], "task_id"),
          callId: asText(row["call_id"], "call_id"),
        }),
      ),
    );
  };

  const insert = async (record: Task): Promise<void> => {
    assertTenantInScope(record.tenantId, options, "task.tenantId");
    assertClientInScope(record.clientId, options, "task.clientId");
    await openScope(executor, options);
    await executeStatement(executor, INSERT_TASK_SQL, valuesOf(TASK_COLUMNS, taskValues(record)));
    await replaceChildren(executor, record);
  };

  const save = async (record: Task, expectedVersion: bigint): Promise<void> => {
    assertTenantInScope(record.tenantId, options, "task.tenantId");
    assertClientInScope(record.clientId, options, "task.clientId");
    await openScope(executor, options);
    await executeVersioned(
      executor,
      UPDATE_TASK_SQL,
      [record.tenantId, record.id, ...valuesOf(TASK_UPDATE_COLUMNS, taskValues(record)), expectedVersion],
      "task.version",
    );
    await replaceChildren(executor, record);
    // START_BLOCK_APPLY_TRANSITION
    logMarker(
      options.logger,
      DELIVERY_TASK_LOG_MARKERS.applyTransition,
      "Task row, lifecycle dates and links were applied inside the caller transaction.",
    );
    // END_BLOCK_APPLY_TRANSITION
  };

  return Object.freeze({
    findById,
    findBySourceNumber,
    listByTenant,
    listByClient,
    findCallLinkOwners,
    insert,
    save,
  });
}

// START_CONTRACT: createTaskHistoryRepository
// INPUTS: Transaction-bound executor and repository scope.
// OUTPUTS: Append-only task history with derived payment eligibility and lifecycle snapshot.
// ERRORS: Duplicate revisions raise a policy violation; malformed entries raise invalid input.
// END_CONTRACT: createTaskHistoryRepository
export function createTaskHistoryRepository(
  executor: PgExecutor,
  options: ResolvedDeliveryOptions,
): TaskHistoryRepository {
  const listByTask = async (tenantId: string, taskId: string): Promise<readonly TaskHistoryEntry[]> => {
    assertTenantInScope(tenantId, options, "tenantId");
    await openScope(executor, options);
    const rows = await readHistoryRows(executor, tenantId, "task", taskId);
    return Object.freeze(
      rows.map((row) => {
        const envelope = requireRecord(row.snapshot, "taskHistory.snapshot");
        return Object.freeze({
          id: row.id,
          tenantId,
          taskId,
          revision: Number(row.revision),
          version: row.version,
          operation: (row.operation ?? "update") as TaskWriteOperation,
          beforeStatus: (envelope["beforeStatus"] ?? null) as TaskStatus | null,
          afterStatus: envelope["afterStatus"] as TaskStatus,
          actorId: requireUuid(row.actorId, "taskHistory.changed_by"),
          occurredAt: row.occurredAt,
          snapshot: envelope["snapshot"] as TaskHistorySnapshot,
          paymentEligibility: envelope["paymentEligibility"] as TaskHistoryEntry["paymentEligibility"],
        });
      }),
    );
  };

  const append = async (entry: TaskHistoryEntry): Promise<void> => {
    assertTenantInScope(entry.tenantId, options, "history.tenantId");
    await openScope(executor, options);
    await appendHistoryRow(executor, {
      id: entry.id,
      tenantId: entry.tenantId,
      entityKind: "task",
      entityId: entry.taskId,
      revision: BigInt(entry.revision),
      version: entry.version,
      operation: entry.operation,
      actorId: entry.actorId,
      occurredAt: entry.occurredAt,
      snapshot: {
        beforeStatus: entry.beforeStatus,
        afterStatus: entry.afterStatus,
        snapshot: entry.snapshot,
        paymentEligibility: entry.paymentEligibility,
      },
    });
  };

  return Object.freeze({ listByTask, append });
}

const INSERT_TASK_EVENT_SQL = `INSERT INTO outbox_messages (id, tenant_id, dedupe_key, event_type, payload, created_at)
VALUES ($1, $2, $3, $4, $5::jsonb, $6)
ON CONFLICT (tenant_id, dedupe_key) DO NOTHING`;

// START_CONTRACT: createTaskEventRepository
// INPUTS: Transaction-bound executor and repository scope.
// OUTPUTS: Task domain events stored as deduplicated transactional-outbox rows.
// ERRORS: POSTGRESDELIVERY_INVALID_INPUT for malformed events.
// END_CONTRACT: createTaskEventRepository
export function createTaskEventRepository(
  executor: PgExecutor,
  options: ResolvedDeliveryOptions,
): TaskEventRepository {
  const listByTask = async (tenantId: string, taskId: string): Promise<readonly TaskDomainEvent[]> => {
    const tenant = assertTenantInScope(tenantId, options, "tenantId");
    await openScope(executor, options);
    const rows = await queryRows<PgRow>(
      executor,
      "SELECT id, tenant_id, payload FROM outbox_messages WHERE tenant_id = $1 AND payload->>'taskId' = $2 ORDER BY created_at ASC, id ASC",
      [tenant, requireUuid(taskId, "taskId")],
    );
    return Object.freeze(
      rows.map((row) => {
        const payload = requireRecord(asJson(row["payload"], "payload"), "outbox.payload");
        return Object.freeze({
          id: asText(row["id"], "id"),
          tenantId: requireUuid(row["tenant_id"], "tenant_id"),
          taskId: requireUuid(payload["taskId"], "payload.taskId"),
          type: asText(payload["type"], "payload.type") as TaskDomainEvent["type"],
          version: requireWholeMinutes(payload["version"], "payload.version"),
          status: asText(payload["status"], "payload.status") as TaskStatus,
          actorId: requireUuid(payload["actorId"], "payload.actorId"),
          occurredAt: asUtcTimestamp(payload["occurredAt"], "payload.occurredAt"),
        });
      }),
    );
  };

  const append = async (event: TaskDomainEvent): Promise<void> => {
    assertTenantInScope(event.tenantId, options, "event.tenantId");
    await openScope(executor, options);
    await executeStatement(executor, INSERT_TASK_EVENT_SQL, [
      requireBoundedText(event.id, "event.id", 128),
      event.tenantId,
      `${event.taskId}:${event.version.toString()}:${event.type}`,
      requireBoundedText(event.type, "event.type", 64),
      jsonParam({
        taskId: requireUuid(event.taskId, "event.taskId"),
        type: event.type,
        version: event.version.toString(),
        status: event.status,
        actorId: requireUuid(event.actorId, "event.actorId"),
        occurredAt: event.occurredAt,
      }),
      event.occurredAt,
    ]);
  };

  return Object.freeze({ listByTask, append });
}

const ADVISORY_LOCK_SQL = "SELECT pg_advisory_xact_lock(hashtext($1)::bigint) AS lock_acquired";
// CASE guarantees the numeric cast is only evaluated for digit-only numbers, so a
// non-numeric migration key can never abort allocation.
const MAX_TASK_NUMBER_SQL = `SELECT COALESCE(MAX(
  CASE WHEN source_number ~ '^[0-9]{1,11}$' THEN source_number::bigint ELSE 0 END
), 0) AS max_number
FROM tasks WHERE tenant_id = $1`;

// START_CONTRACT: createPostgresTaskNumberAllocator
// INPUTS: Transaction-bound executor and repository scope.
// OUTPUTS: Monotonic Document.Задача numbers serialized per tenant by a transaction advisory lock.
// ERRORS: POSTGRESDELIVERY_TRANSACTION_FAILED when the allocation statement fails.
// END_CONTRACT: createPostgresTaskNumberAllocator
export function createPostgresTaskNumberAllocator(
  executor: PgExecutor,
  options: ResolvedDeliveryOptions,
): TaskNumberAllocator {
  const allocate = async (input: { readonly tenantId: string }): Promise<string> => {
    const tenant = assertTenantInScope(input.tenantId, options, "tenantId");
    await openScope(executor, options);
    await queryRows<PgRow>(executor, ADVISORY_LOCK_SQL, [tenant]);
    const rows = await queryRows<PgRow>(executor, MAX_TASK_NUMBER_SQL, [tenant]);
    const max = rows[0]?.["max_number"] === undefined ? 0n : asBigIntValue(rows[0]?.["max_number"], "max_number");
    return (max + 1n).toString();
  };
  return Object.freeze({ allocate });
}

/** Exposed for tests: the exact allocator statements. */
export const TASK_NUMBER_SQL_CONTRACT = Object.freeze({
  lock: ADVISORY_LOCK_SQL,
  max: MAX_TASK_NUMBER_SQL,
});

