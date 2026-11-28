// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Mirror the M-050/M-051/M-052 browser view models and map M-020..M-054 domain views into those exact DTO shapes.
// SCOPE: Task/editor/client-portal DTO types, pure mappers and JSON-safe scalar conversion; no transport, storage or SQL.
// DEPENDS: The public domain view shapes (structural) and the fixed UI interfaces; no web-package import.
// LINKS: docs/modules/M-050.xml; docs/modules/M-051.xml; docs/modules/M-052.xml; docs/modules/M-065.xml
// END_MODULE_CONTRACT

// START_MODULE_MAP
// Workbench/Editor/ClientPortal DTO types -> byte-for-byte structural mirrors of the UI interfaces
// toWorkbenchTaskRow/toClientTaskRow -> permission-safe task projections
// toEditorRecord -> editor load DTO with server policy, client redaction and an empty panel floor
// toClientProjectRow/…/toClientLuvrRow -> client portal redacted projections
// jsonSafe -> bigint/Decimal/timestamp-safe JSON conversion for passthrough domain DTOs
// END_MODULE_MAP

// START_CHANGE_SUMMARY
// - Add the exact M-050/M-051/M-052 request/response shapes consumed by the web adapters.
// - Map domain views into workbench rows, editor records and client portal projections.
// - Keep every payroll, rate, budget, internal-comment and secret field out of client projections.
// - Convert bigint versions/minutes and exact Decimal values without losing precision or leaking objects.
// END_CHANGE_SUMMARY

import type { IdentityActor } from "@sup/domain/identity";

// ---------------------------------------------------------------------------
// Shared canonical status unions (mirrored from M-022/M-020/M-021/M-024/M-025)
// ---------------------------------------------------------------------------

export const TASK_STATUS_NAMES = Object.freeze([
  "Черновик",
  "ПостановкаЗадачи",
  "ТребуютсяУточнения",
  "ВРаботе",
  "Тестирование",
  "Выполняется",
  "Проверена",
  "УКлиента",
  "ОдобреннаНаТесте",
  "Сделано",
  "Закрыто",
  "Аннулирована",
] as const);

export type TaskStatus = (typeof TASK_STATUS_NAMES)[number];
export type TaskPriority = "Высокий" | "Нормальный" | "Низкий" | "Отложено";
export type WorkbenchRole = "developer" | "manager" | "client" | "first-line";
export type ExecutorScope = "current" | "all";
export type SortDirection = "asc" | "desc";
export type KanbanColumnId =
  | "draft"
  | "placement"
  | "clarification"
  | "in-work"
  | "testing"
  | "verified"
  | "at-client"
  | "test-approved"
  | "done"
  | "closed"
  | "cancelled";
export type WorkbenchErrorCode = "WORKBENCHUI_INVALID_INPUT" | "WORKBENCHUI_POLICY_VIOLATION";

export interface TaskSort {
  readonly columnId: string;
  readonly direction: SortDirection;
}

export interface TaskListRequest {
  readonly role: WorkbenchRole;
  readonly employeeId: string | null;
  readonly executorScope: ExecutorScope;
  readonly statuses: readonly TaskStatus[];
  readonly search: string;
  readonly sort: TaskSort;
  readonly page: number;
  readonly pageSize: number;
}

export interface WorkbenchClientTaskListRequest {
  readonly page: number;
  readonly pageSize: number;
  readonly sort: TaskSort;
}

export interface TaskPage<TRow> {
  readonly rows: readonly TRow[];
  readonly total: number;
  readonly page: number;
  readonly pageSize: number;
}

export type WorkbenchTaskPage = TaskPage<WorkbenchTaskRow>;
export type WorkbenchClientTaskPage = TaskPage<WorkbenchClientTaskRow>;

export interface KpiRequest {
  readonly role: WorkbenchRole;
  readonly employeeId: string | null;
  readonly statuses: readonly TaskStatus[];
  readonly search: string;
}

export interface KanbanTransitionRequest {
  readonly taskId: string;
  readonly columnId: KanbanColumnId;
  readonly fromStatus: TaskStatus;
  readonly toStatus: TaskStatus;
  readonly expectedVersion: string;
}

export type KanbanTransitionOutcome =
  | { readonly ok: true; readonly task: WorkbenchTaskRow }
  | { readonly ok: false; readonly code: WorkbenchErrorCode; readonly message: string };

export interface WorkbenchApi {
  readonly listTasks: (request: TaskListRequest) => Promise<WorkbenchTaskPage>;
  readonly listBoardTasks: (request: TaskListRequest) => Promise<readonly WorkbenchTaskRow[]>;
  readonly listTimelineTasks: (request: TaskListRequest) => Promise<readonly WorkbenchTaskRow[]>;
  readonly loadKpis: (request: KpiRequest) => Promise<readonly KpiReading[]>;
  readonly listClientTasks: (request: WorkbenchClientTaskListRequest) => Promise<WorkbenchClientTaskPage>;
  readonly requestTransition: (request: KanbanTransitionRequest) => Promise<KanbanTransitionOutcome>;
}

export interface TaskActionPermissions {
  readonly canTransition: boolean;
}

export interface WorkbenchTaskRow {
  readonly id: string;
  readonly version: string;
  readonly number: string;
  readonly name: string;
  readonly status: TaskStatus;
  readonly priority: TaskPriority | null;
  readonly urgent: boolean;
  readonly typeLabel: string | null;
  readonly requiredDate: string | null;
  readonly requiredClientDate: string | null;
  readonly createdAt: string;
  readonly appealDate: string | null;
  readonly executorHandoverDate: string | null;
  readonly executionDate: string | null;
  readonly acceptanceDate: string | null;
  readonly clientHandoverDate: string | null;
  readonly billingDate: string | null;
  readonly testApprovalDate: string | null;
  readonly decisionDate: string | null;
  readonly cancelDate: string | null;
  readonly plannedExecutorMinutes: string | null;
  readonly plannedResponsibleMinutes: string | null;
  readonly actualExecutorMinutes: string | null;
  readonly actualResponsibleMinutes: string | null;
  readonly actualAuthorMinutes: string | null;
  readonly clientTimeMinutes: string | null;
  readonly executorId: string | null;
  readonly responsibleId: string | null;
  readonly initiatorId: string | null;
  readonly authorId: string | null;
  readonly clientId: string;
  readonly projectId: string | null;
  readonly systemId: string | null;
  readonly basisId: string | null;
  readonly basisLabel: string | null;
  readonly basisStatusLabel: string | null;
  readonly basisRequiredDate: string | null;
  readonly releaseLabel: string | null;
  readonly finalComment: string | null;
  readonly description: string | null;
  readonly descriptionForTask: string | null;
  readonly timesheetLabel: string | null;
  readonly payslipLabel: string | null;
  readonly responsiblePayslipLabel: string | null;
  readonly authorPayslipLabel: string | null;
  readonly executorName: string | null;
  readonly responsibleName: string | null;
  readonly initiatorName: string | null;
  readonly authorName: string | null;
  readonly clientName: string | null;
  readonly projectName: string | null;
  readonly systemName: string | null;
  readonly permissions: TaskActionPermissions;
  readonly allowedTransitionStatuses: readonly TaskStatus[];
}

export interface WorkbenchClientTaskRow {
  readonly id: string;
  readonly number: string;
  readonly name: string;
  readonly clientTimeMinutes: string;
  readonly initiatorName: string | null;
  readonly status: TaskStatus;
}

export interface KpiReading {
  readonly metricId: string;
  readonly value: string;
}

// ---------------------------------------------------------------------------
// M-051 editor shapes
// ---------------------------------------------------------------------------

export type EditorEntityType = "task" | "rfc" | "project" | "luvr" | "workforce";
export type EditorMode = "internal" | "client";
export type EditorFieldValue = string | readonly string[] | boolean | null;
export type EditorValues = Readonly<Record<string, EditorFieldValue>>;

export interface EditorLinkOption {
  readonly value: string;
  readonly label: string;
}

export type EditorLinkOptions = Readonly<Record<string, readonly EditorLinkOption[]>>;

export interface EditorCommentRecord {
  readonly id: string;
  readonly visibility: "internal" | "client";
  readonly authorName: string;
  readonly createdAt: string;
  readonly body: string;
  readonly deleted?: boolean | undefined;
}

export interface EditorFileRecord {
  readonly id: string;
  readonly name: string;
  readonly kind: string;
  readonly sizeLabel: string;
  readonly uploadedAt: string;
  readonly authorName: string;
}

export interface EditorHistoryChange {
  readonly field: string;
  readonly label: string;
  readonly before: string;
  readonly after: string;
}

export interface EditorHistoryRevision {
  readonly version: string;
  readonly actorName: string;
  readonly changedAt: string;
  readonly summary: string;
  readonly changes: readonly EditorHistoryChange[];
}

export interface EditorRelatedRecord {
  readonly id: string;
  readonly entityLabel: string;
  readonly number: string;
  readonly title: string;
  readonly status: string;
}

export interface EditorWorkRecord {
  readonly id: string;
  readonly date: string;
  readonly employeeName: string;
  readonly minutes: string;
  readonly description: string;
}

export interface EditorReleaseRecord {
  readonly id: string;
  readonly number: string;
  readonly name: string;
  readonly status: string;
  readonly plannedDate: string;
}

export interface EditorTableRow {
  readonly id: string;
  readonly cells: readonly string[];
}

export interface EditorTable {
  readonly columns: readonly string[];
  readonly rows: readonly EditorTableRow[];
}

export type EditorTables = Readonly<Record<string, EditorTable>>;

export interface EditorFieldPolicy {
  readonly visible: boolean;
  readonly required: boolean;
  readonly editable: boolean;
  readonly reason?: string | undefined;
}

export type EditorPolicyMap = Readonly<Record<string, EditorFieldPolicy>>;

export interface EditorRecord {
  readonly id: string;
  readonly entityType: EditorEntityType;
  readonly mode: EditorMode;
  readonly version: string;
  readonly status: string | null;
  readonly posted: boolean;
  readonly title: string;
  readonly fields: EditorValues;
  readonly policy: EditorPolicyMap;
  readonly linkOptions: EditorLinkOptions;
  readonly comments: readonly EditorCommentRecord[];
  readonly files: readonly EditorFileRecord[];
  readonly history: readonly EditorHistoryRevision[];
  readonly related: readonly EditorRelatedRecord[];
  readonly work: readonly EditorWorkRecord[];
  readonly release: EditorReleaseRecord | null;
  readonly tables: EditorTables;
}

export interface EditorLoadRequest {
  readonly entityType: EditorEntityType;
  readonly entityId: string;
  readonly mode: EditorMode;
}

export interface EditorSaveRequest {
  readonly entityType: EditorEntityType;
  readonly entityId: string;
  readonly mode: EditorMode;
  readonly expectedVersion: string;
  readonly values: Readonly<Record<string, EditorFieldValue>>;
}

export type EditorErrorCode =
  | "ENTITYEDITORS_INVALID_INPUT"
  | "ENTITYEDITORS_POLICY_VIOLATION"
  | "ENTITYEDITORS_VALIDATION_FAILED"
  | "ENTITYEDITORS_VERSION_CONFLICT"
  | "ENTITYEDITORS_FORBIDDEN"
  | "ENTITYEDITORS_NOT_FOUND"
  | "ENTITYEDITORS_UNKNOWN_REFERENCE"
  | "ENTITYEDITORS_TRANSACTION_FAILED";

export interface EditorFieldError {
  readonly field: string;
  readonly message: string;
}

export type EditorSaveOutcome =
  | { readonly ok: true; readonly record: EditorRecord }
  | {
      readonly ok: false;
      readonly code: EditorErrorCode;
      readonly message: string;
      readonly fieldErrors?: readonly EditorFieldError[] | undefined;
    };

export interface EntityApi {
  readonly loadEditor: (request: EditorLoadRequest) => Promise<EditorRecord>;
  readonly saveEditor: (request: EditorSaveRequest) => Promise<EditorSaveOutcome>;
}

// ---------------------------------------------------------------------------
// M-052 client portal shapes
// ---------------------------------------------------------------------------

export interface ClientPortalScope {
  readonly employerId: string;
  readonly clientEmployeeId: string;
  readonly canCreateTask: boolean;
}

export interface ClientScopeRequest {
  readonly scope: ClientPortalScope;
}

export interface ClientEntityRequest extends ClientScopeRequest {
  readonly id: string;
}

export interface ClientTaskListRequest {
  readonly scope: ClientPortalScope;
  readonly page: number;
  readonly pageSize: number;
}

export type ClientCommentSubject = "project" | "rfc" | "problem" | "task";

export interface ClientCommentRequest extends ClientEntityRequest {
  readonly subjectType: ClientCommentSubject;
}

export type ClientEntityState<TEntity> =
  | { readonly kind: "ok"; readonly entity: TEntity }
  | { readonly kind: "not-found" }
  | { readonly kind: "forbidden" };

export interface ClientProjectBundle {
  readonly project: ClientProjectDetail;
  readonly rfcs: readonly ClientRfcRow[];
}

export interface ClientRfcBundle {
  readonly rfc: ClientRfcDetail;
  readonly tasks: readonly ClientTaskRow[];
}

export interface ClientTaskPage {
  readonly rows: readonly ClientTaskRow[];
  readonly total: number;
  readonly page: number;
  readonly pageSize: number;
}

export type ClientPortalErrorCode = "CLIENTPORTAL_INVALID_INPUT" | "CLIENTPORTAL_POLICY_VIOLATION";

export type ClientTaskCreateOutcome =
  | { readonly ok: true; readonly task: ClientTaskRow }
  | {
      readonly ok: false;
      readonly code: ClientPortalErrorCode;
      readonly message: string;
      readonly status?: ClientTaskStatus | undefined;
      readonly fieldErrors?: ClientTaskDraftErrors | undefined;
    };

export interface ClientPortalApi {
  readonly listProjects: (request: ClientScopeRequest) => Promise<readonly ClientProjectRow[]>;
  readonly loadProject: (request: ClientEntityRequest) => Promise<ClientEntityState<ClientProjectBundle>>;
  readonly listRfcs: (request: ClientScopeRequest) => Promise<readonly ClientRfcRow[]>;
  readonly loadRfc: (request: ClientEntityRequest) => Promise<ClientEntityState<ClientRfcBundle>>;
  readonly listProblems: (request: ClientScopeRequest) => Promise<readonly ClientProblemRow[]>;
  readonly loadProblem: (request: ClientEntityRequest) => Promise<ClientEntityState<ClientProblemRow>>;
  readonly listLuvrDocuments: (request: ClientScopeRequest) => Promise<readonly ClientLuvrRow[]>;
  readonly loadLuvrDocument: (request: ClientEntityRequest) => Promise<ClientEntityState<ClientLuvrRow>>;
  readonly listTasks: (request: ClientTaskListRequest) => Promise<ClientTaskPage>;
  readonly listComments: (request: ClientCommentRequest) => Promise<readonly ClientComment[]>;
  readonly loadTaskCreationOptions: (request: ClientScopeRequest) => Promise<ClientEntityState<ClientTaskCreationOptions>>;
  readonly createTask: (request: ClientTaskCreateInput) => Promise<ClientTaskCreateOutcome>;
}

export interface ClientScopedRow {
  readonly id: string;
  readonly employerId: string;
}

export interface ClientProjectRow extends ClientScopedRow {
  readonly name: string;
  readonly responsibleName: string | null;
  readonly statusLabel: string;
  readonly contractLabel: string | null;
}

export interface ClientProjectDetail extends ClientProjectRow {
  readonly number: string;
  readonly date: string | null;
  readonly initiatorName: string | null;
  readonly description: string | null;
  readonly actualMinutes: string | null;
  readonly authorName: string | null;
}

export interface ClientRfcRow extends ClientScopedRow {
  readonly number: string;
  readonly date: string | null;
  readonly statusLabel: string;
  readonly name: string;
}

export interface ClientRfcDetail extends ClientRfcRow {
  readonly description: string | null;
  readonly projectName: string | null;
  readonly initiatorName: string | null;
  readonly responsibleName: string | null;
  readonly systemName: string | null;
  readonly requiredDate: string | null;
}

export interface ClientProblemRow extends ClientScopedRow {
  readonly number: string;
  readonly date: string | null;
  readonly name: string;
  readonly systemName: string | null;
  readonly responsibleName: string | null;
  readonly statusLabel: string;
  readonly description: string | null;
  readonly solutionDescription: string | null;
  readonly classLabel: string | null;
  readonly comment: string | null;
}

export interface ClientLuvrRow extends ClientScopedRow {
  readonly number: string;
  readonly date: string | null;
  readonly statusLabel: string;
  readonly acceptancePeriodStart: string | null;
  readonly acceptancePeriodEnd: string | null;
  readonly invoicedAmount: string | null;
}

export interface ClientTaskRow extends ClientScopedRow {
  readonly number: string;
  readonly name: string;
  readonly clientTimeMinutes: string;
  readonly initiatorName: string | null;
  readonly status: ClientTaskStatus;
}

export interface ClientComment extends ClientScopedRow {
  readonly authorLabel: string;
  readonly body: string;
  readonly createdAt: string | null;
}

export interface ClientTaskSystemOption {
  readonly id: string;
  readonly label: string;
  readonly projectId: string | null;
  readonly projectLabel: string | null;
}

export interface ClientTaskCreationOptions {
  readonly employerId: string;
  readonly clientEmployeeId: string;
  readonly authorId: string;
  readonly initiatorId: string;
  readonly defaultStatus: ClientTaskStatus;
  readonly systems: readonly ClientTaskSystemOption[];
}

export type ClientTaskStatus = TaskStatus;

export interface ClientTaskDraftErrors {
  readonly name?: string;
  readonly description?: string;
  readonly requiredDate?: string;
  readonly sourceLink?: string;
  readonly systemId?: string;
}

export interface ClientTaskCreateInput {
  readonly employerId: string;
  readonly clientEmployeeId: string;
  readonly authorId: string;
  readonly initiatorId: string;
  readonly systemId: string | null;
  readonly projectId: string | null;
  readonly name: string;
  readonly description: string;
  readonly requiredDate: string | null;
  readonly sourceLink: string | null;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function decimalString(value: unknown): string | null {
  if (typeof value === "string") return value;
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (
    isRecord(value) &&
    typeof value.coefficient === "bigint" &&
    typeof value.scale === "number"
  ) {
    return decimalFromParts(value.coefficient, value.scale);
  }
  return null;
}

function decimalFromParts(coefficient: bigint, scale: number): string {
  const negative = coefficient < 0n;
  const digits = (negative ? -coefficient : coefficient).toString().padStart(scale + 1, "0");
  const integer = digits.slice(0, digits.length - scale) || "0";
  const fraction = scale === 0 ? "" : `.${digits.slice(digits.length - scale)}`;
  return `${negative ? "-" : ""}${integer}${fraction}`;
}

function boolean(value: unknown): boolean {
  return value === true;
}

// START_CONTRACT: jsonSafe
// INPUTS: A domain view possibly containing bigint, Decimal-like exact values or Date instances.
// OUTPUTS: A JSON-safe clone with bigint as decimal strings, Decimals as canonical strings and no undefined members.
// ERRORS: Circular structures are cut by the caller-owned depth budget; values are never re-interpreted as instructions.
// END_CONTRACT: jsonSafe
export function jsonSafe(value: unknown, depth = 0): unknown {
  if (depth > 32) return null;
  if (value === null || typeof value === "string" || typeof value === "boolean") {
    return value;
  }
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map((entry) => jsonSafe(entry, depth + 1));
  if (!isRecord(value)) return null;
  if (typeof value.coefficient === "bigint" && typeof value.scale === "number") {
    return decimalFromParts(value.coefficient, value.scale);
  }
  const result: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (entry === undefined) continue;
    result[key] = jsonSafe(entry, depth + 1);
  }
  return result;
}

// ---------------------------------------------------------------------------
// Task projections
// ---------------------------------------------------------------------------

export interface WorkbenchTaskSource {
  readonly id: string;
  readonly version: bigint | string | number;
  readonly sourceNumber?: string | null;
  readonly name: string;
  readonly status: string;
  readonly priority?: string | null;
  readonly urgent?: boolean;
  readonly type?: string | null;
  readonly requiredDate?: string | null;
  readonly requiredClientDate?: string | null;
  readonly createdAt: string;
  readonly appealDate?: string | null;
  readonly executorHandoverDate?: string | null;
  readonly executionDate?: string | null;
  readonly acceptanceDate?: string | null;
  readonly clientHandoverDate?: string | null;
  readonly billingDate?: string | null;
  readonly testApprovalDate?: string | null;
  readonly decisionDate?: string | null;
  readonly cancelDate?: string | null;
  readonly plannedExecutorMinutes?: string | null;
  readonly plannedResponsibleMinutes?: string | null;
  readonly actualExecutorMinutes?: string | null;
  readonly actualResponsibleMinutes?: string | null;
  readonly actualAuthorMinutes?: string | null;
  readonly clientTimeMinutes?: string | null;
  readonly executorEmployeeId?: string | null;
  readonly responsibleEmployeeId?: string | null;
  readonly initiatorId?: string | null;
  readonly authorId?: string | null;
  readonly clientId: string;
  readonly projectId?: string | null;
  readonly systemId?: string | null;
  readonly rfcId?: string | null;
  readonly finalComment?: string | null;
  readonly description?: string | null;
  readonly descriptionForTask?: string | null;
  readonly paymentEligibility?: unknown;
}

const TASK_STATUS_SET: ReadonlySet<string> = new Set(TASK_STATUS_NAMES);

export function isTaskStatus(value: unknown): value is TaskStatus {
  return typeof value === "string" && TASK_STATUS_SET.has(value);
}

// START_CONTRACT: toWorkbenchTaskRow
// INPUTS: A permission-projected M-022 task view plus an optional displayed-name map.
// OUTPUTS: The exact M-050 WorkbenchTaskRow shape; internal fields only appear when the actor is internal.
// ERRORS: Unknown status values fail closed to Черновик instead of inventing a UI column.
// END_CONTRACT: toWorkbenchTaskRow
export function toWorkbenchTaskRow(
  source: WorkbenchTaskSource,
  options: { readonly canTransition?: boolean; readonly names?: TaskDisplayNames } = {},
): WorkbenchTaskRow {
  const status = isTaskStatus(source.status) ? source.status : "Черновик";
  const names = options.names ?? {};
  return {
    id: source.id,
    version: String(source.version),
    number: text(source.sourceNumber) ?? source.id,
    name: source.name,
    status,
    priority: text(source.priority) as TaskPriority | null,
    urgent: boolean(source.urgent),
    typeLabel: text(source.type),
    requiredDate: text(source.requiredDate),
    requiredClientDate: text(source.requiredClientDate),
    createdAt: source.createdAt,
    appealDate: text(source.appealDate),
    executorHandoverDate: text(source.executorHandoverDate),
    executionDate: text(source.executionDate),
    acceptanceDate: text(source.acceptanceDate),
    clientHandoverDate: text(source.clientHandoverDate),
    billingDate: text(source.billingDate),
    testApprovalDate: text(source.testApprovalDate),
    decisionDate: text(source.decisionDate),
    cancelDate: text(source.cancelDate),
    plannedExecutorMinutes: decimalString(source.plannedExecutorMinutes),
    plannedResponsibleMinutes: decimalString(source.plannedResponsibleMinutes),
    actualExecutorMinutes: decimalString(source.actualExecutorMinutes),
    actualResponsibleMinutes: decimalString(source.actualResponsibleMinutes),
    actualAuthorMinutes: decimalString(source.actualAuthorMinutes),
    clientTimeMinutes: decimalString(source.clientTimeMinutes),
    executorId: text(source.executorEmployeeId),
    responsibleId: text(source.responsibleEmployeeId),
    initiatorId: text(source.initiatorId),
    authorId: text(source.authorId),
    clientId: source.clientId,
    projectId: text(source.projectId),
    systemId: text(source.systemId),
    basisId: text(source.rfcId),
    basisLabel: names.basisLabel ?? null,
    basisStatusLabel: names.basisStatusLabel ?? null,
    basisRequiredDate: names.basisRequiredDate ?? null,
    releaseLabel: names.releaseLabel ?? null,
    finalComment: text(source.finalComment),
    description: text(source.description),
    descriptionForTask: text(source.descriptionForTask),
    timesheetLabel: names.timesheetLabel ?? null,
    payslipLabel: names.payslipLabel ?? null,
    responsiblePayslipLabel: names.responsiblePayslipLabel ?? null,
    authorPayslipLabel: names.authorPayslipLabel ?? null,
    executorName: names.executorName ?? null,
    responsibleName: names.responsibleName ?? null,
    initiatorName: names.initiatorName ?? null,
    authorName: names.authorName ?? null,
    clientName: names.clientName ?? null,
    projectName: names.projectName ?? null,
    systemName: names.systemName ?? null,
    permissions: { canTransition: options.canTransition === true },
    allowedTransitionStatuses: TASK_STATUS_NAMES.filter((candidate) => candidate !== status),
  };
}

/** Display lookups are owned by the composition root; absent values stay null rather than being invented. */
export interface TaskDisplayNames {
  readonly basisLabel?: string | null;
  readonly basisStatusLabel?: string | null;
  readonly basisRequiredDate?: string | null;
  readonly releaseLabel?: string | null;
  readonly timesheetLabel?: string | null;
  readonly payslipLabel?: string | null;
  readonly responsiblePayslipLabel?: string | null;
  readonly authorPayslipLabel?: string | null;
  readonly executorName?: string | null;
  readonly responsibleName?: string | null;
  readonly initiatorName?: string | null;
  readonly authorName?: string | null;
  readonly clientName?: string | null;
  readonly projectName?: string | null;
  readonly systemName?: string | null;
}

/** M-050 client journal row: exactly the five canonical client fields. */
export function toWorkbenchClientTaskRow(source: WorkbenchTaskSource): WorkbenchClientTaskRow {
  return {
    id: source.id,
    number: text(source.sourceNumber) ?? source.id,
    name: source.name,
    clientTimeMinutes: decimalString(source.clientTimeMinutes) ?? "0",
    initiatorName: null,
    status: isTaskStatus(source.status) ? source.status : "Черновик",
  };
}

export function taskPage<TRow>(
  rows: readonly TRow[],
  total: number,
  page: number,
  pageSize: number,
): TaskPage<TRow> {
  return { rows, total, page, pageSize };
}

// ---------------------------------------------------------------------------
// Client portal projections (strict allowlists)
// ---------------------------------------------------------------------------

interface ScopedSource {
  readonly id: string;
  readonly clientId?: string | null;
}

function scoped(source: ScopedSource, employerId: string): ClientScopedRow {
  return { id: source.id, employerId };
}

export interface ClientProjectSource extends ScopedSource {
  readonly name: string;
  readonly status: string;
  readonly sourceCode?: string | null;
  readonly createdAt?: string | null;
  readonly updatedAt?: string | null;
  readonly contractId?: string | null;
  readonly initiatorClientEmployeeId?: string | null;
  readonly description?: string | null;
  readonly comment?: string | null;
}

const PROJECT_STATUS_LABELS: Readonly<Record<string, string>> = Object.freeze({
  Новый: "Первый контакт",
  Презентация: "Презентация",
  ВРаботе: "В работе",
  ЖдемОплату: "Ждем оплату",
  Сдан: "Сдан",
  Закрыт: "Закрыт",
  Расторгнут: "Расторгнут",
});

const RFC_STATUS_LABELS: Readonly<Record<string, string>> = Object.freeze({
  ВПостановке: "Черновик",
  НаСогласованииМС: "На согласовании у МС",
  НаОценке: "На оценке",
  СогласованиеБюджета: "Согласование бюджета",
  ВРаботе: "Исполнение",
  ОжидаетРелиз: "Ожидает релиз",
  Сделан: "Ожидается оплата",
  Закрыт: "Закрыт",
  Аннулирован: "Отклонен",
  Отложен: "Отложен",
});

const PROBLEM_STATUS_LABELS: Readonly<Record<string, string>> = Object.freeze({
  Формализация: "Формализация",
  ОжиданиеРешения: "Ожидание решения",
  Устраняется: "Устраняется",
  Решена: "Решена",
});

export function projectStatusLabel(status: string): string {
  return PROJECT_STATUS_LABELS[status] ?? status;
}

export function rfcStatusLabel(status: string): string {
  return RFC_STATUS_LABELS[status] ?? status;
}

export function problemStatusLabel(status: string): string {
  return PROBLEM_STATUS_LABELS[status] ?? status;
}

export function toClientProjectRow(source: ClientProjectSource, employerId: string): ClientProjectRow {
  return {
    ...scoped(source, employerId),
    name: source.name,
    responsibleName: null,
    statusLabel: projectStatusLabel(source.status),
    contractLabel: null,
  };
}

export function toClientProjectDetail(
  source: ClientProjectSource,
  employerId: string,
): ClientProjectDetail {
  return {
    ...toClientProjectRow(source, employerId),
    number: text(source.sourceCode) ?? source.id,
    date: text(source.createdAt),
    initiatorName: null,
    description: text(source.description),
    actualMinutes: null,
    authorName: null,
  };
}

export interface ClientRfcSource extends ScopedSource {
  readonly name: string;
  readonly status: string;
  readonly sourceCode?: string | null;
  readonly createdAt?: string | null;
  readonly description?: string | null;
  readonly projectId?: string | null;
  readonly systemId?: string | null;
  readonly requiredDate?: string | null;
}

export function toClientRfcRow(source: ClientRfcSource, employerId: string): ClientRfcRow {
  return {
    ...scoped(source, employerId),
    number: text(source.sourceCode) ?? source.id,
    date: text(source.createdAt),
    statusLabel: rfcStatusLabel(source.status),
    name: source.name,
  };
}

export function toClientRfcDetail(source: ClientRfcSource, employerId: string): ClientRfcDetail {
  return {
    ...toClientRfcRow(source, employerId),
    description: text(source.description),
    projectName: null,
    initiatorName: null,
    responsibleName: null,
    systemName: null,
    requiredDate: text(source.requiredDate),
  };
}

export interface ClientProblemSource extends ScopedSource {
  readonly number: string;
  readonly name: string;
  readonly status: string;
  readonly createdAt?: string | null;
  readonly systemId?: string | null;
  readonly ownerEmployeeId?: string | null;
  readonly description?: string | null;
  readonly solutionDescription?: string | null;
  readonly comment?: string | null;
  readonly classId?: string | null;
}

export function toClientProblemRow(
  source: ClientProblemSource,
  employerId: string,
): ClientProblemRow {
  return {
    ...scoped(source, employerId),
    number: source.number,
    date: text(source.createdAt),
    name: source.name,
    systemName: null,
    responsibleName: null,
    statusLabel: problemStatusLabel(source.status),
    description: text(source.description),
    solutionDescription: text(source.solutionDescription),
    classLabel: null,
    comment: text(source.comment),
  };
}

export interface ClientLuvrSource extends ScopedSource {
  readonly number?: string | null;
  readonly status: string;
  readonly createdAt?: string | null;
  readonly periodStart?: string | null;
  readonly periodEnd?: string | null;
  readonly totals?: { readonly invoiced?: unknown } | undefined;
}

export function toClientLuvrRow(source: ClientLuvrSource, employerId: string): ClientLuvrRow {
  return {
    ...scoped(source, employerId),
    number: text(source.number) ?? source.id,
    date: text(source.createdAt),
    statusLabel: source.status,
    acceptancePeriodStart: text(source.periodStart),
    acceptancePeriodEnd: text(source.periodEnd),
    invoicedAmount: decimalString(source.totals?.invoiced),
  };
}

// START_CONTRACT: toClientPortalTaskRow
// INPUTS: A permission-projected M-022 task view and the authenticated client employer.
// OUTPUTS: Exactly the M-052 client task journal row (id, employer, number, name, client time, initiator, status).
// ERRORS: Never throws; absent optional values stay null/zero.
// END_CONTRACT: toClientPortalTaskRow
export function toClientPortalTaskRow(
  source: WorkbenchTaskSource,
  employerId: string,
): ClientTaskRow {
  return {
    ...scoped(source, employerId),
    number: text(source.sourceNumber) ?? source.id,
    name: source.name,
    clientTimeMinutes: decimalString(source.clientTimeMinutes) ?? "0",
    initiatorName: null,
    status: isTaskStatus(source.status) ? source.status : "Черновик",
  };
}

// ---------------------------------------------------------------------------
// Editor records
// ---------------------------------------------------------------------------

const EDITOR_FIELDS: Readonly<Record<EditorEntityType, readonly string[]>> = Object.freeze({
  task: Object.freeze([
    "number", "status", "priority", "taskType", "consultationType", "client", "responsible",
    "plannedResponsibleMinutes", "actualResponsibleMinutes", "executor", "plannedExecutorMinutes",
    "actualExecutorMinutes", "author", "actualAuthorMinutes", "requestDate", "reason", "requiredDate",
    "clientRequiredDate", "initialRequiredDate", "basis", "system", "database", "initiator", "project",
    "subproject", "externalNumber", "problem", "solvedProblem", "sourceLink", "shortDescription",
    "onTest", "onProduction", "urgent", "ourError", "workAfterUpdate", "useForSite", "billingDate",
    "problemDescription", "executorDescription", "clientDescription", "finalCommentClient",
    "finalCommentInternal", "release", "releaseDescription", "payrollSheet", "luvrSheet", "createdAt",
    "handedToExecutorAt", "executedAt", "handedToClientAt", "approvedOnTestAt", "acceptedAt",
    "decisionAt", "postedAt", "cancelledAt", "programmerRated", "programmerRatingComment",
    "responsibleRated", "responsibleRatingComment",
  ]),
  rfc: Object.freeze([
    "number", "date", "status", "statusDate", "billingCloseDate", "name", "bitrixNumber", "type",
    "internal", "agreedHours", "prepaidHours", "budgetControl", "tasksHours", "planMinutes",
    "factMinutes", "closedMinutes", "client", "project", "system", "responsible", "initiator",
    "dependency", "plannedDate", "requiredDate", "initialRequiredDate", "problem", "solvedProblem",
    "sourceLink", "reason", "paymentByRfc", "clientApproved", "useForSite", "description",
    "releaseDescription", "clientDescription", "clientComment", "internalComment", "executors",
    "contract", "organization", "additionalAgreementNumber", "additionalAgreementDate",
    "deadlineDays", "author", "luvrLink",
  ]),
  project: Object.freeze([
    "number", "date", "status", "statusDate", "name", "description", "problem", "solvedProblem",
    "client", "initiator", "organization", "responsible", "nextContactDate", "initialRequiredDate",
    "financeApproved", "finController", "contract", "internal", "budgetControl", "agreedHours",
    "prepaidHours", "tasksHours", "planMinutes", "factMinutes", "spentMinutes", "closedMinutes",
    "author", "comment", "executors", "systems",
  ]),
  luvr: Object.freeze([
    "number", "date", "client", "period", "responsible", "unpaidMode", "luvrType", "status", "name",
    "totalMinutes", "totalRfcMinutes", "totalRfcUnpaidMinutes", "totalProjectTaskMinutes",
    "totalProjectTaskUnpaidMinutes", "totalProjectTasksUnpaidMinutes", "earned", "billed",
    "profitPercent", "cloudCost", "receiptOrder", "invoiceAccount", "approvalDate", "invoiceDate",
    "paymentDate",
  ]),
  workforce: Object.freeze([]),
});

const CLIENT_EDITOR_FIELDS: Readonly<Record<EditorEntityType, readonly string[]>> = Object.freeze({
  task: Object.freeze([
    "number", "clientTimeMinutes", "responsible", "plannedResponsibleMinutes",
    "actualResponsibleMinutes", "executor", "plannedExecutorMinutes", "actualExecutorMinutes",
    "initiator", "status", "taskType", "requestDate", "onTest", "onProduction", "system",
    "sourceLink", "shortDescription", "problemDescription", "executorDescription",
    "finalCommentClient",
  ]),
  rfc: Object.freeze([
    "number", "date", "status", "name", "description", "initiator", "responsible", "system",
    "requiredDate", "factMinutes", "luvrLink", "clientComment",
  ]),
  project: Object.freeze([
    "number", "date", "status", "name", "responsible", "initiator", "description", "factMinutes",
  ]),
  luvr: Object.freeze([]),
  workforce: Object.freeze([]),
});

const CLIENT_FORBIDDEN_FIELD_KEYS: ReadonlySet<string> = new Set([
  "payrollSheet", "luvrSheet", "billingDate", "internal", "internalComment",
  "finalCommentInternal", "earned", "billed", "profitPercent", "cloudCost", "rate",
  "clientHourRate", "employeeRate", "partnerRate", "managerPercent", "salary", "tax",
]);

const FORBIDDEN_CLIENT_TOKENS: readonly string[] = [
  "payroll", "расчетн", "расчётн", "ставк", "зарплат", "оклад", "процентприбыли",
  "стоимостьоблака", "заработано", "выставлено", "rate", "salary", "tax",
  "internalcomment", "внутреннийкомментарий", "итоговыйкомментарийвнутренний",
];

function normalizeKey(key: string): string {
  return key.replace(/[^\p{L}\p{N}]/gu, "").toLowerCase();
}

export function isForbiddenClientKey(key: string): boolean {
  if (CLIENT_FORBIDDEN_FIELD_KEYS.has(key)) return true;
  const normalized = normalizeKey(key);
  return FORBIDDEN_CLIENT_TOKENS.some((token) => normalized.includes(normalizeKey(token)));
}

function pickEditorFields(
  entityType: EditorEntityType,
  mode: EditorMode,
  fields: Readonly<Record<string, EditorFieldValue>>,
): Readonly<Record<string, EditorFieldValue>> {
  const allowed = new Set(
    mode === "client" ? CLIENT_EDITOR_FIELDS[entityType] : EDITOR_FIELDS[entityType],
  );
  const result: Record<string, EditorFieldValue> = {};
  for (const [key, value] of Object.entries(fields)) {
    if (!allowed.has(key) || (mode === "client" && isForbiddenClientKey(key))) continue;
    result[key] = value;
  }
  return result;
}

function buildPolicy(
  entityType: EditorEntityType,
  mode: EditorMode,
  values: Readonly<Record<string, EditorFieldValue>>,
  canEdit: boolean,
): EditorPolicyMap {
  const allowed = new Set(
    mode === "client" ? CLIENT_EDITOR_FIELDS[entityType] : EDITOR_FIELDS[entityType],
  );
  const policy: Record<string, EditorFieldPolicy> = {};
  for (const key of allowed) {
    if (mode === "client" && isForbiddenClientKey(key)) continue;
    policy[key] = {
      visible: true,
      required: false,
      editable: canEdit && key !== "number" && key !== "status" && key !== "createdAt",
      ...(canEdit ? {} : { reason: "Изменение поля запрещено политикой сервера." }),
    };
  }
  // Keep the map tied to the emitted field set so unknown server data cannot widen it.
  for (const key of Object.keys(values)) {
    policy[key] ??= { visible: true, required: false, editable: false };
  }
  return Object.freeze(policy);
}

function stringValue(value: unknown): EditorFieldValue {
  if (typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "bigint") return value.toString();
  if (typeof value === "number") return String(value);
  if (Array.isArray(value)) return value.filter((entry): entry is string => typeof entry === "string");
  return null;
}

function mapRecord(
  source: Record<string, unknown>,
  mapping: Readonly<Record<string, string>>,
): Record<string, EditorFieldValue> {
  const fields: Record<string, EditorFieldValue> = {};
  for (const [editorKey, sourceKey] of Object.entries(mapping)) {
    const value = stringValue(source[sourceKey]);
    if (value !== null) fields[editorKey] = value;
  }
  return fields;
}

const TASK_FIELD_MAP: Readonly<Record<string, string>> = Object.freeze({
  number: "sourceNumber",
  status: "status",
  priority: "priority",
  taskType: "type",
  consultationType: "consultationType",
  client: "clientId",
  responsible: "responsibleEmployeeId",
  plannedResponsibleMinutes: "plannedResponsibleMinutes",
  actualResponsibleMinutes: "actualResponsibleMinutes",
  executor: "executorEmployeeId",
  plannedExecutorMinutes: "plannedExecutorMinutes",
  actualExecutorMinutes: "actualExecutorMinutes",
  clientTimeMinutes: "clientTimeMinutes",
  author: "authorId",
  actualAuthorMinutes: "actualAuthorMinutes",
  requestDate: "appealDate",
  reason: "cancellationReason",
  requiredDate: "requiredDate",
  clientRequiredDate: "requiredClientDate",
  initialRequiredDate: "initialRequiredDate",
  basis: "rfcId",
  system: "systemId",
  database: "databaseId",
  initiator: "initiatorId",
  project: "projectId",
  subproject: "projectId",
  externalNumber: "sourceNumber",
  sourceLink: "sourceUrl",
  shortDescription: "name",
  onTest: "onTest",
  onProduction: "onProduction",
  urgent: "urgent",
  ourError: "ourMistake",
  workAfterUpdate: "workAfterUpdate",
  useForSite: "useForSite",
  billingDate: "billingDate",
  problemDescription: "description",
  executorDescription: "descriptionForTask",
  clientDescription: "descriptionForLuvr",
  finalCommentClient: "finalComment",
  finalCommentInternal: "internalFinalComment",
  release: "releaseId",
  releaseDescription: "descriptionForRelease",
  payrollSheet: "payrollDocumentId",
  luvrSheet: "timesheetId",
  createdAt: "createdAt",
  handedToExecutorAt: "executorHandoverDate",
  executedAt: "executionDate",
  handedToClientAt: "clientHandoverDate",
  approvedOnTestAt: "testApprovalDate",
  acceptedAt: "acceptanceDate",
  decisionAt: "decisionDate",
  postedAt: "statusDate",
  cancelledAt: "cancelDate",
});

const RFC_FIELD_MAP: Readonly<Record<string, string>> = Object.freeze({
  number: "sourceCode",
  date: "createdAt",
  status: "status",
  statusDate: "statusDate",
  billingCloseDate: "billingCloseDate",
  name: "name",
  bitrixNumber: "bitrixTaskNumber",
  type: "typeRfc",
  internal: "isInternal",
  agreedHours: "agreedHours",
  prepaidHours: "prepaidHours",
  budgetControl: "budgetControlEnabled",
  client: "clientId",
  project: "projectId",
  system: "systemId",
  responsible: "responsibleEmployeeId",
  initiator: "initiatorId",
  dependency: "dependency",
  plannedDate: "plannedDate",
  requiredDate: "requiredDate",
  initialRequiredDate: "initialRequiredDate",
  sourceLink: "sourceUrl",
  reason: "cause",
  paymentByRfc: "paymentByRfc",
  clientApproved: "clientApproved",
  useForSite: "useForSite",
  description: "description",
  releaseDescription: "descriptionForRelease",
  clientDescription: "descriptionForLuvr",
  clientComment: "clientComment",
  internalComment: "comment",
  contract: "contractId",
  organization: "organizationId",
  additionalAgreementNumber: "additionalAgreementNumber",
  additionalAgreementDate: "additionalAgreementDate",
  deadlineDays: "executionTermDays",
  author: "authorId",
});

const PROJECT_FIELD_MAP: Readonly<Record<string, string>> = Object.freeze({
  number: "sourceCode",
  date: "createdAt",
  status: "status",
  statusDate: "statusDate",
  name: "name",
  description: "description",
  client: "clientId",
  initiator: "initiatorClientEmployeeId",
  organization: "organizationId",
  responsible: "responsibleEmployeeId",
  nextContactDate: "nextContactDate",
  initialRequiredDate: "initialRequiredDate",
  financeApproved: "approvedByFinControl",
  finController: "finControllerEmployeeId",
  contract: "contractId",
  internal: "isInternal",
  budgetControl: "budgetControlEnabled",
  agreedHours: "agreedHours",
  prepaidHours: "prepaidHours",
  author: "authorEmployeeId",
  comment: "comment",
});

export function toEditorRecord(
  entityType: EditorEntityType,
  mode: EditorMode,
  source: Record<string, unknown>,
  options: { readonly canEdit: boolean; readonly actor: IdentityActor },
): EditorRecord {
  const fields =
    entityType === "task"
      ? mapRecord(source, TASK_FIELD_MAP)
      : entityType === "rfc"
        ? mapRecord(source, RFC_FIELD_MAP)
        : entityType === "project"
          ? mapRecord(source, PROJECT_FIELD_MAP)
          : entityType === "luvr"
            ? luvrEditorFields(source)
            : {};
  if (entityType === "project") {
    const budget = isRecord(source.budget) ? source.budget : {};
    const approval = isRecord(source.financialApproval) ? source.financialApproval : {};
    fields.date = stringValue(source.createdAt) ?? null;
    fields.agreedHours = stringValue(budget.agreedHours) ?? null;
    fields.prepaidHours = stringValue(budget.prepaidHours) ?? null;
    fields.budgetControl = budget.controlEnabled === true;
    fields.financeApproved = approval.approved === true;
    fields.finController = stringValue(approval.finControllerEmployeeId) ?? null;
    fields.executors = Array.isArray(source.executorEmployeeIds)
      ? source.executorEmployeeIds.filter((entry): entry is string => typeof entry === "string")
      : [];
    fields.systems = Array.isArray(source.systemIds)
      ? source.systemIds.filter((entry): entry is string => typeof entry === "string")
      : [];
  }
  if (entityType === "rfc") {
    fields.date = stringValue(source.createdAt) ?? null;
  }
  const projected = pickEditorFields(entityType, mode, fields);
  const posted =
    entityType === "task"
      ? typeof source.status === "string" && ["Сделано", "Аннулирована"].includes(source.status)
      : entityType === "project"
        ? source.posted === true
        : entityType === "luvr"
          ? source.posted === true
          : false;
  return {
    id: typeof source.id === "string" ? source.id : "",
    entityType,
    mode,
    version: String(source.version ?? "0"),
    status: typeof source.status === "string" ? source.status : null,
    posted,
    title:
      (typeof source.name === "string" && source.name.length > 0
        ? source.name
        : typeof source.sourceCode === "string" && source.sourceCode.length > 0
          ? source.sourceCode
          : typeof source.number === "string" && source.number.length > 0
            ? source.number
            : typeof source.id === "string"
              ? source.id
              : ""),
    fields: projected,
    policy: buildPolicy(entityType, mode, projected, options.canEdit && !posted),
    linkOptions: {},
    comments: [],
    files: [],
    history: [],
    related: [],
    work: [],
    release: null,
    tables: {},
  };
}

function luvrEditorFields(source: Record<string, unknown>): Record<string, EditorFieldValue> {
  const totals = isRecord(source.totals) ? source.totals : {};
  return mapRecord(
    {
      ...source,
      date: source.documentDate,
      client: source.clientId,
      period: source.periodStart,
      responsible: source.responsibleId,
      luvrType: source.type,
      earned: totals.earned,
      billed: totals.invoiced,
      totalMinutes: totals.totalHours,
      totalRfcMinutes: totals.rfcHours,
      taskMinutes: totals.taskHours,
      receiptOrder: source.incomingOrder,
      invoiceAccount: source.account,
    },
    {
      number: "number",
      date: "date",
      client: "client",
      period: "period",
      responsible: "responsible",
      unpaidMode: "unpaidMode",
      luvrType: "luvrType",
      status: "status",
      name: "name",
      totalMinutes: "totalMinutes",
      totalRfcMinutes: "totalRfcMinutes",
      totalProjectTaskMinutes: "taskMinutes",
      earned: "earned",
      billed: "billed",
      receiptOrder: "receiptOrder",
      invoiceAccount: "invoiceAccount",
      approvalDate: "approvalDate",
      invoiceDate: "invoiceDate",
      paymentDate: "paymentDate",
    },
  );
}

// ---------------------------------------------------------------------------
// Editor save mapping (editor keys -> M-020/M-021/M-022/M-031 command fields)
// ---------------------------------------------------------------------------

export interface EditorSaveMapping {
  readonly expectedVersion: bigint;
  readonly patch: Readonly<Record<string, unknown>>;
  readonly status: string | null;
}

export function buildEditorSaveMapping(
  entityType: EditorEntityType,
  mode: EditorMode,
  values: Readonly<Record<string, EditorFieldValue>>,
  expectedVersion: bigint,
): EditorSaveMapping {
  const allowed = new Set(
    mode === "client" ? CLIENT_EDITOR_FIELDS[entityType] : EDITOR_FIELDS[entityType],
  );
  const mapping =
    entityType === "task"
      ? TASK_FIELD_MAP
      : entityType === "rfc"
        ? RFC_FIELD_MAP
        : entityType === "project"
          ? PROJECT_FIELD_MAP
          : {};
  const patch: Record<string, unknown> = {};
  let status: string | null = null;
  for (const [key, value] of Object.entries(values)) {
    if (!allowed.has(key) || (mode === "client" && isForbiddenClientKey(key))) continue;
    if (key === "status" && typeof value === "string") {
      status = value;
      continue;
    }
    const domainKey = mapping[key];
    if (domainKey === undefined) {
      if (entityType === "luvr" && typeof value === "string") patch[key] = value;
      continue;
    }
    patch[domainKey] = editorValueToDomain(value);
  }
  return { expectedVersion, patch: Object.freeze(patch), status };
}

function editorValueToDomain(value: EditorFieldValue): unknown {
  if (typeof value === "string") {
    if (value === "true") return true;
    if (value === "false") return false;
    if (/^-?\d+(?:\.\d+)?$/.test(value)) return value;
    return value;
  }
  if (typeof value === "boolean") return value;
  if (Array.isArray(value)) return [...value];
  return null;
}

// ---------------------------------------------------------------------------
// Reporting/admin/simple view pass-through (jsonSafe keeps exact scalars)
// ---------------------------------------------------------------------------

export function toReportCatalogSummary(definition: unknown): unknown {
  return jsonSafe(definition);
}
