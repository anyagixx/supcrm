// START_CONTRACT: Workbench model
/**
 * Browser-safe view model for M-050. It mirrors the canonical M-022 task statuses, the
 * manager/developer form filters and the canonical eleven Kanban columns of
 * DataProcessor.ЗадачиМенеджера.Form.Форма (НайтиСоздатьГруппуКанбан, Module.bsl 997-1033).
 * No server, database or persistence import is allowed here.
 */
import { hasPermission, parseActorDto, type ActorDto } from "@sup/web/shell";

// ---------------------------------------------------------------------------
// Canonical Enum.СтатусыЗадач (exactly the twelve M-022 values, declaration order)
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

/** Enum synonyms from sup_conf_xml/Enums/СтатусыЗадач.xml. */
export const TASK_STATUS_LABELS: Readonly<Record<TaskStatus, string>> = Object.freeze({
  Черновик: "Черновик",
  ПостановкаЗадачи: "Постановка задачи",
  ТребуютсяУточнения: "Требуются уточнения",
  ВРаботе: "В работе",
  Тестирование: "Тестирование",
  Выполняется: "Выполняется",
  Проверена: "Проверена",
  УКлиента: "У клиента",
  ОдобреннаНаТесте: "Одобрена на тесте",
  Сделано: "Сделано",
  Закрыто: "Закрыто",
  Аннулирована: "Аннулирована",
});

/** Enum.ПриоритетыЗадач synonyms mirrored from M-022. */
export const TASK_PRIORITY_NAMES = Object.freeze(["Высокий", "Нормальный", "Низкий", "Отложено"] as const);
export type TaskPriority = (typeof TASK_PRIORITY_NAMES)[number];

const TASK_STATUS_SET: ReadonlySet<string> = new Set(TASK_STATUS_NAMES);

export function isTaskStatus(value: unknown): value is TaskStatus {
  return typeof value === "string" && TASK_STATUS_SET.has(value);
}

// ---------------------------------------------------------------------------
// Roles and precedence (Developer → Manager → Client → First-line)
// ---------------------------------------------------------------------------

export type WorkbenchRole = "developer" | "manager" | "client" | "first-line";

/** Deliberate form precedence from the approved M-050 parity rules. */
export const WORKBENCH_ROLE_PRECEDENCE = Object.freeze([
  "developer",
  "manager",
  "client",
  "first-line",
] as const satisfies readonly WorkbenchRole[]);

export const WORKBENCH_ERROR_CODES = Object.freeze({
  INVALID_INPUT: "WORKBENCHUI_INVALID_INPUT",
  POLICY_VIOLATION: "WORKBENCHUI_POLICY_VIOLATION",
} as const);

export type WorkbenchErrorCode = (typeof WORKBENCH_ERROR_CODES)[keyof typeof WORKBENCH_ERROR_CODES];

export type WorkbenchRoleFailureReason =
  | "unauthenticated"
  | "invalid-actor"
  | "missing-permission"
  | "no-workbench-role"
  | "missing-employee";

export type WorkbenchRoleResolution =
  | {
      readonly ok: true;
      readonly role: WorkbenchRole;
      readonly employeeId: string | null;
      readonly actor: ActorDto;
    }
  | {
      readonly ok: false;
      readonly code: WorkbenchErrorCode;
      readonly reason: WorkbenchRoleFailureReason;
    };

export interface WorkbenchRoleInput {
  readonly actor: ActorDto | null | undefined;
  /** Employee crosswalk supplied by the controller; required for internal workbenches. */
  readonly employeeId?: string | null | undefined;
}

const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/u;

function isBoundedId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length >= 1 &&
    value.length <= 256 &&
    value === value.trim() &&
    !CONTROL_CHARACTERS.test(value)
  );
}

function roleMatches(actor: ActorDto, role: WorkbenchRole): boolean {
  if (role === "client") {
    return actor.kind === "client" && actor.roles.some((candidate) => candidate.startsWith("client_"));
  }
  if (actor.kind !== "internal") return false;
  if (role === "developer") {
    return actor.roles.some((candidate) => candidate === "executor" || candidate === "responsible");
  }
  if (role === "manager") return actor.roles.some((candidate) => candidate === "manager");
  return actor.roles.some((candidate) => candidate === "initiator" || candidate === "curator");
}

// START_BLOCK_RESOLVE_ROLE
/**
 * [WorkbenchUI][WorkbenchViewModel][BLOCK_RESOLVE_ROLE]
 * Resolve exactly one dashboard with Developer → Manager → Client → First-line precedence.
 * A role label without its effective permission never grants a dashboard.
 */
export function resolveWorkbenchRole(input: WorkbenchRoleInput): WorkbenchRoleResolution {
  if (!input.actor) {
    return { ok: false, code: WORKBENCH_ERROR_CODES.POLICY_VIOLATION, reason: "unauthenticated" };
  }
  const parsed = parseActorDto(input.actor);
  if (!parsed.ok) {
    return { ok: false, code: WORKBENCH_ERROR_CODES.INVALID_INPUT, reason: "invalid-actor" };
  }
  const actor = parsed.value;
  if (!hasPermission(actor, "task:read")) {
    return { ok: false, code: WORKBENCH_ERROR_CODES.POLICY_VIOLATION, reason: "missing-permission" };
  }
  const role = WORKBENCH_ROLE_PRECEDENCE.find((candidate) => roleMatches(actor, candidate));
  if (!role) {
    return { ok: false, code: WORKBENCH_ERROR_CODES.POLICY_VIOLATION, reason: "no-workbench-role" };
  }
  if (role === "client") {
    return { ok: true, role, employeeId: null, actor };
  }
  if (!isBoundedId(input.employeeId)) {
    // Fail closed instead of showing every executor's tasks when the crosswalk is absent.
    return { ok: false, code: WORKBENCH_ERROR_CODES.INVALID_INPUT, reason: "missing-employee" };
  }
  return { ok: true, role, employeeId: input.employeeId, actor };
}
// END_BLOCK_RESOLVE_ROLE

// ---------------------------------------------------------------------------
// Kanban: canonical eleven columns and their exact manager-form order
// ---------------------------------------------------------------------------

export const KANBAN_COLUMN_IDS = Object.freeze([
  "draft",
  "placement",
  "clarification",
  "in-work",
  "testing",
  "verified",
  "at-client",
  "test-approved",
  "done",
  "closed",
  "cancelled",
] as const);

export type KanbanColumnId = (typeof KANBAN_COLUMN_IDS)[number];

export interface KanbanColumnDefinition {
  readonly id: KanbanColumnId;
  readonly label: string;
  readonly statuses: readonly TaskStatus[];
  /** Status written by the dump's drag handler for this column. */
  readonly targetStatus: TaskStatus;
  /** The dump disables dragging out of the cancelled column (Module.bsl 584-589). */
  readonly allowsDragOut: boolean;
}

/**
 * Exact ПоследовательностьКолонок of НайтиСоздатьГруппуКанбан
 * (sup_conf_xml/DataProcessors/ЗадачиМенеджера/Forms/Форма/Ext/Form/Module.bsl:1002-1013).
 * "В работе" groups ВРаботе + Выполняется, exactly like the manager status filter.
 */
export const KANBAN_COLUMNS: readonly KanbanColumnDefinition[] = Object.freeze([
  Object.freeze({ id: "draft", label: "Черновик", statuses: Object.freeze(["Черновик"] as const), targetStatus: "Черновик", allowsDragOut: true }),
  Object.freeze({ id: "placement", label: "Постановка", statuses: Object.freeze(["ПостановкаЗадачи"] as const), targetStatus: "ПостановкаЗадачи", allowsDragOut: true }),
  Object.freeze({ id: "clarification", label: "Требуются уточнения", statuses: Object.freeze(["ТребуютсяУточнения"] as const), targetStatus: "ТребуютсяУточнения", allowsDragOut: true }),
  Object.freeze({ id: "in-work", label: "В работе", statuses: Object.freeze(["ВРаботе", "Выполняется"] as const), targetStatus: "ВРаботе", allowsDragOut: true }),
  Object.freeze({ id: "testing", label: "Тестирование", statuses: Object.freeze(["Тестирование"] as const), targetStatus: "Тестирование", allowsDragOut: true }),
  Object.freeze({ id: "verified", label: "Проверена", statuses: Object.freeze(["Проверена"] as const), targetStatus: "Проверена", allowsDragOut: true }),
  Object.freeze({ id: "at-client", label: "У клиента", statuses: Object.freeze(["УКлиента"] as const), targetStatus: "УКлиента", allowsDragOut: true }),
  Object.freeze({ id: "test-approved", label: "Одобрена на тесте", statuses: Object.freeze(["ОдобреннаНаТесте"] as const), targetStatus: "ОдобреннаНаТесте", allowsDragOut: true }),
  Object.freeze({ id: "done", label: "Сделано", statuses: Object.freeze(["Сделано"] as const), targetStatus: "Сделано", allowsDragOut: true }),
  Object.freeze({ id: "closed", label: "Закрыто", statuses: Object.freeze(["Закрыто"] as const), targetStatus: "Закрыто", allowsDragOut: true }),
  Object.freeze({ id: "cancelled", label: "Аннулирована", statuses: Object.freeze(["Аннулирована"] as const), targetStatus: "Аннулирована", allowsDragOut: false }),
] satisfies readonly KanbanColumnDefinition[]);

export const KANBAN_COLUMN_BY_ID: ReadonlyMap<KanbanColumnId, KanbanColumnDefinition> = new Map(
  KANBAN_COLUMNS.map((column) => [column.id, column]),
);

const KANBAN_COLUMN_BY_STATUS: ReadonlyMap<TaskStatus, KanbanColumnDefinition> = new Map(
  KANBAN_COLUMNS.flatMap((column) => column.statuses.map((status) => [status, column] as const)),
);

export function findKanbanColumn(columnId: string): KanbanColumnDefinition | undefined {
  return (KANBAN_COLUMN_BY_ID as ReadonlyMap<string, KanbanColumnDefinition>).get(columnId);
}

// ---------------------------------------------------------------------------
// Status filters: manager flat order and developer grouped order from the forms
// ---------------------------------------------------------------------------

export interface StatusFilterGroupDefinition {
  readonly id: string;
  readonly label: string;
  readonly statuses: readonly TaskStatus[];
}

/**
 * Manager form checkbox order (ГруппаСтатусы in Form.xml): row one Постановка/Уточнение/
 * Тестирование, row two В работе/Проверена/У клиента/Одобрена, row three Сделано/Черновик/
 * Закрыто/Аннулирована. "В работе" covers both ВРаботе and Выполняется.
 */
export const MANAGER_STATUS_FILTERS: readonly StatusFilterGroupDefinition[] = Object.freeze([
  Object.freeze({ id: "placement", label: "Постановка", statuses: Object.freeze(["ПостановкаЗадачи"] as const) }),
  Object.freeze({ id: "clarification", label: "Уточнение", statuses: Object.freeze(["ТребуютсяУточнения"] as const) }),
  Object.freeze({ id: "testing", label: "Тестирование", statuses: Object.freeze(["Тестирование"] as const) }),
  Object.freeze({ id: "in-work", label: "В работе", statuses: Object.freeze(["ВРаботе", "Выполняется"] as const) }),
  Object.freeze({ id: "verified", label: "Проверена", statuses: Object.freeze(["Проверена"] as const) }),
  Object.freeze({ id: "at-client", label: "У клиента", statuses: Object.freeze(["УКлиента"] as const) }),
  Object.freeze({ id: "test-approved", label: "Одобрена", statuses: Object.freeze(["ОдобреннаНаТесте"] as const) }),
  Object.freeze({ id: "done", label: "Сделано", statuses: Object.freeze(["Сделано"] as const) }),
  Object.freeze({ id: "draft", label: "Черновик", statuses: Object.freeze(["Черновик"] as const) }),
  Object.freeze({ id: "closed", label: "Закрыто", statuses: Object.freeze(["Закрыто"] as const) }),
  Object.freeze({ id: "cancelled", label: "Аннулирована", statuses: Object.freeze(["Аннулирована"] as const) }),
]);

/**
 * Developer workstation grouped filters in form order (ЗадачиРазработчикаNew, ПолучитьДанные):
 * В работе → ВРаботе+Выполняется, Отклонена → Аннулирована+Черновик+ТребуютсяУточнения,
 * Тестирование → Тестирование+УКлиента, Проверена, Сделано. "В работе" is checked on creation.
 */
export const DEVELOPER_STATUS_FILTERS: readonly StatusFilterGroupDefinition[] = Object.freeze([
  Object.freeze({ id: "in-work", label: "В работе", statuses: Object.freeze(["ВРаботе", "Выполняется"] as const) }),
  Object.freeze({
    id: "rejected",
    label: "Отклонена",
    statuses: Object.freeze(["Аннулирована", "Черновик", "ТребуютсяУточнения"] as const),
  }),
  Object.freeze({ id: "testing", label: "Тестирование", statuses: Object.freeze(["Тестирование", "УКлиента"] as const) }),
  Object.freeze({ id: "verified", label: "Проверена", statuses: Object.freeze(["Проверена"] as const) }),
  Object.freeze({ id: "done", label: "Сделано", statuses: Object.freeze(["Сделано"] as const) }),
]);

/** First-line default: the manager list pins the placement status and hides the status group. */
export const FIRST_LINE_FIXED_FILTER: StatusFilterGroupDefinition = Object.freeze({
  id: "placement",
  label: "Постановка задачи",
  statuses: Object.freeze(["ПостановкаЗадачи"] as const),
});

export function resolveSelectedStatuses(
  filters: readonly StatusFilterGroupDefinition[],
  selectedIds: readonly string[],
): readonly TaskStatus[] {
  const selected = new Set(selectedIds);
  const statuses: TaskStatus[] = [];
  for (const filter of filters) {
    if (!selected.has(filter.id)) continue;
    for (const status of filter.statuses) {
      if (!statuses.includes(status)) statuses.push(status);
    }
  }
  return Object.freeze(statuses);
}

export function toggleFilterSelection(selectedIds: readonly string[], filterId: string): readonly string[] {
  return selectedIds.includes(filterId)
    ? Object.freeze(selectedIds.filter((id) => id !== filterId))
    : Object.freeze([...selectedIds, filterId]);
}

// ---------------------------------------------------------------------------
// Task grid rows and columns (ordered exactly like the source forms)
// ---------------------------------------------------------------------------

export interface TaskActionPermissions {
  /** Server-projected task:update authority for the transition intent. */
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
  /** Server policy targets for the Kanban intent; never inferred by the browser. */
  readonly allowedTransitionStatuses: readonly TaskStatus[];
}

export interface ClientTaskRow {
  readonly id: string;
  readonly number: string;
  readonly name: string;
  readonly clientTimeMinutes: string;
  readonly initiatorName: string | null;
  readonly status: TaskStatus;
}

export interface TaskGridColumn<TRow> {
  readonly id: string;
  /** Exact authored title, or the field synonym when the form defines no title. */
  readonly label: string;
  readonly sortable: boolean;
  readonly align?: "start" | "end";
  readonly format: (row: TRow) => string;
}

export type WorkbenchTaskColumn = TaskGridColumn<WorkbenchTaskRow>;
export type ClientTaskColumn = TaskGridColumn<ClientTaskRow>;

const EMPTY_CELL = "—";

function formatText(value: string | boolean | null): string {
  if (value === null) return EMPTY_CELL;
  if (typeof value === "boolean") return value ? "Да" : "Нет";
  return value.length > 0 ? value : EMPTY_CELL;
}

// START_CONTRACT: formatDate
/** Render the server UTC date as ДД.ММ.ГГГГ without locale or timezone drift. */
export function formatDate(value: string | null | undefined): string {
  if (!value) return EMPTY_CELL;
  const match = /^(\d{4})-(\d{2})-(\d{2})/u.exec(value);
  return match ? `${match[3]}.${match[2]}.${match[1]}` : EMPTY_CELL;
}
// END_CONTRACT: formatDate

const DECIMAL_PATTERN = /^-?\d+(?:\.\d+)?$/u;

function incrementDigits(digits: string): string {
  const chars = digits.split("");
  let carry = 1;
  for (let index = chars.length - 1; index >= 0 && carry === 1; index -= 1) {
    const digit = (chars[index] ?? "0").charCodeAt(0) - 48 + carry;
    chars[index] = String(digit % 10);
    carry = digit >= 10 ? 1 : 0;
  }
  return `${carry === 1 ? "1" : ""}${chars.join("")}`;
}

function groupDigits(integer: string): string {
  return integer.replace(/\B(?=(\d{3})+(?!\d))/gu, "\u00A0");
}

// START_CONTRACT: formatDecimal
/**
 * Exact one-based decimal formatting for form numbers: group thousands with a non-breaking
 * space, use a comma decimal separator, honour the dump's NumberQualifiers fraction digits and
 * render zero as "0" (the authored ЧН=0 rule). Malformed server values render as an em dash.
 */
export function formatDecimal(value: string | null | undefined, scale: 0 | 2): string {
  if (typeof value !== "string" || !DECIMAL_PATTERN.test(value)) return EMPTY_CELL;
  const negative = value.startsWith("-");
  const unsigned = negative ? value.slice(1) : value;
  const dot = unsigned.indexOf(".");
  const rawInteger = dot === -1 ? unsigned : unsigned.slice(0, dot);
  const rawFraction = dot === -1 ? "" : unsigned.slice(dot + 1);
  let integer = rawInteger.replace(/^0+(?=\d)/u, "");
  let fraction = "";

  if (scale === 0) {
    const firstFraction = rawFraction.charAt(0);
    if (firstFraction !== "" && firstFraction.charCodeAt(0) >= 53) integer = incrementDigits(integer);
  } else {
    fraction = `${rawFraction}00`.slice(0, scale);
    const next = rawFraction.charAt(scale);
    if (next !== "" && next.charCodeAt(0) >= 53) {
      const rounded = incrementDigits(`${integer}${fraction}`);
      integer = rounded.slice(0, rounded.length - scale) || "0";
      fraction = rounded.slice(rounded.length - scale);
    }
  }

  const isZero = /^0+$/u.test(integer) && (scale === 0 || /^0+$/u.test(fraction));
  if (isZero) return "0";
  const grouped = groupDigits(integer);
  const body = scale === 0 ? grouped : `${grouped},${fraction}`;
  return negative ? `-${body}` : body;
}
// END_CONTRACT: formatDecimal

// START_CONTRACT: formatMinutes
/** Task time fields are whole minutes (Number 3,0), so they render without a fraction. */
export function formatMinutes(value: string | null | undefined): string {
  return formatDecimal(value ?? null, 0);
}
// END_CONTRACT: formatMinutes

/**
 * Developer workstation columns in form order (ЗадачиРазработчикаNew, СписокЗадач).
 * Titles are the authored form titles; the rest use the Document.Задача synonyms.
 */
export const DEVELOPER_TASK_COLUMNS: readonly WorkbenchTaskColumn[] = Object.freeze([
  Object.freeze({ id: "number", label: "Номер", sortable: true, format: (row: WorkbenchTaskRow) => formatText(row.number) }),
  Object.freeze({ id: "plannedExecutorMinutes", label: "Время план", sortable: true, align: "end", format: (row: WorkbenchTaskRow) => formatMinutes(row.plannedExecutorMinutes) }),
  Object.freeze({ id: "actualExecutorMinutes", label: "Время факт", sortable: true, align: "end", format: (row: WorkbenchTaskRow) => formatMinutes(row.actualExecutorMinutes) }),
  Object.freeze({ id: "executorHandoverDate", label: "Дата передачи исполнителю", sortable: true, format: (row: WorkbenchTaskRow) => formatDate(row.executorHandoverDate) }),
  Object.freeze({ id: "requiredDate", label: "Требуемая дата", sortable: true, format: (row: WorkbenchTaskRow) => formatDate(row.requiredDate) }),
  Object.freeze({ id: "executionDate", label: "Дата исполнения", sortable: true, format: (row: WorkbenchTaskRow) => formatDate(row.executionDate) }),
  Object.freeze({ id: "priority", label: "Приоритет", sortable: true, format: (row: WorkbenchTaskRow) => formatText(row.priority) }),
  Object.freeze({ id: "urgent", label: "Срочная", sortable: true, format: (row: WorkbenchTaskRow) => formatText(row.urgent) }),
  Object.freeze({ id: "name", label: "Краткое описание", sortable: true, format: (row: WorkbenchTaskRow) => formatText(row.name) }),
  Object.freeze({ id: "description", label: "ОписаниеПроблемы", sortable: true, format: (row: WorkbenchTaskRow) => formatText(row.description) }),
  Object.freeze({ id: "descriptionForTask", label: "Описание для Исполнителя", sortable: true, format: (row: WorkbenchTaskRow) => formatText(row.descriptionForTask) }),
  Object.freeze({ id: "responsibleName", label: "Ответственный", sortable: true, format: (row: WorkbenchTaskRow) => formatText(row.responsibleName) }),
  Object.freeze({ id: "payslipLabel", label: "Расчетный лист исполнителя", sortable: true, format: (row: WorkbenchTaskRow) => formatText(row.payslipLabel) }),
  Object.freeze({ id: "systemName", label: "Система", sortable: true, format: (row: WorkbenchTaskRow) => formatText(row.systemName) }),
  Object.freeze({ id: "status", label: "Статус", sortable: true, format: (row: WorkbenchTaskRow) => TASK_STATUS_LABELS[row.status] }),
  Object.freeze({ id: "billingDate", label: "Биллинговая дата", sortable: true, format: (row: WorkbenchTaskRow) => formatDate(row.billingDate) }),
  Object.freeze({ id: "acceptanceDate", label: "ДатаПриемки", sortable: true, format: (row: WorkbenchTaskRow) => formatDate(row.acceptanceDate) }),
]);

/**
 * Manager list columns in form order (ЗадачиМенеджера, СписокЗадач) with the authored titles.
 * The duplicate basis-name column and the DefaultPicture decoration are deferred (no distinct
 * authored title, no image model); see the module CHANGE_SUMMARY.
 */
export const MANAGER_TASK_COLUMNS: readonly WorkbenchTaskColumn[] = Object.freeze([
  Object.freeze({ id: "priority", label: "!", sortable: true, format: (row: WorkbenchTaskRow) => formatText(row.priority) }),
  Object.freeze({ id: "urgent", label: "Срочная", sortable: true, format: (row: WorkbenchTaskRow) => formatText(row.urgent) }),
  Object.freeze({ id: "requiredClientDate", label: "Тр. дата Клиент", sortable: true, format: (row: WorkbenchTaskRow) => formatDate(row.requiredClientDate) }),
  Object.freeze({ id: "status", label: "Статус", sortable: true, format: (row: WorkbenchTaskRow) => TASK_STATUS_LABELS[row.status] }),
  Object.freeze({ id: "requiredDate", label: "Тр.дата Статус", sortable: true, format: (row: WorkbenchTaskRow) => formatDate(row.requiredDate) }),
  Object.freeze({ id: "number", label: "Номер", sortable: true, format: (row: WorkbenchTaskRow) => formatText(row.number) }),
  Object.freeze({ id: "type", label: "Тип задачи", sortable: true, format: (row: WorkbenchTaskRow) => formatText(row.typeLabel) }),
  Object.freeze({ id: "plannedExecutorMinutes", label: "Плановое время", sortable: true, align: "end", format: (row: WorkbenchTaskRow) => formatMinutes(row.plannedExecutorMinutes) }),
  Object.freeze({ id: "releaseLabel", label: "Релиз", sortable: true, format: (row: WorkbenchTaskRow) => formatText(row.releaseLabel) }),
  Object.freeze({ id: "name", label: "Краткое описание", sortable: true, format: (row: WorkbenchTaskRow) => formatText(row.name) }),
  Object.freeze({ id: "basisLabel", label: "Основание", sortable: true, format: (row: WorkbenchTaskRow) => formatText(row.basisLabel) }),
  Object.freeze({ id: "projectName", label: "Проект", sortable: true, format: (row: WorkbenchTaskRow) => formatText(row.projectName) }),
  Object.freeze({ id: "basisStatusLabel", label: "Статус основания", sortable: false, format: (row: WorkbenchTaskRow) => formatText(row.basisStatusLabel) }),
  Object.freeze({ id: "basisRequiredDate", label: "Требуемая дата RFC", sortable: false, format: (row: WorkbenchTaskRow) => formatDate(row.basisRequiredDate) }),
  Object.freeze({ id: "initiatorName", label: "Инициатор", sortable: true, format: (row: WorkbenchTaskRow) => formatText(row.initiatorName) }),
  Object.freeze({ id: "plannedExecutorMinutesSecondary", label: "Плановое время Исполнителя", sortable: false, align: "end", format: (row: WorkbenchTaskRow) => formatMinutes(row.plannedExecutorMinutes) }),
  Object.freeze({ id: "executorName", label: "Исполнитель", sortable: true, format: (row: WorkbenchTaskRow) => formatText(row.executorName) }),
  Object.freeze({ id: "actualExecutorMinutes", label: "t (исп)", sortable: true, align: "end", format: (row: WorkbenchTaskRow) => formatMinutes(row.actualExecutorMinutes) }),
  Object.freeze({ id: "responsibleName", label: "Ответственный", sortable: true, format: (row: WorkbenchTaskRow) => formatText(row.responsibleName) }),
  Object.freeze({ id: "clientName", label: "Клиент", sortable: true, format: (row: WorkbenchTaskRow) => formatText(row.clientName) }),
  Object.freeze({ id: "clientTimeMinutes", label: "t (клиент)", sortable: true, align: "end", format: (row: WorkbenchTaskRow) => formatMinutes(row.clientTimeMinutes) }),
  Object.freeze({ id: "finalComment", label: "Итоговый комментарий (для клиента)", sortable: true, format: (row: WorkbenchTaskRow) => formatText(row.finalComment) }),
  Object.freeze({ id: "payslipLabel", label: "Расчетный лист", sortable: true, format: (row: WorkbenchTaskRow) => formatText(row.payslipLabel) }),
  Object.freeze({ id: "responsiblePayslipLabel", label: "Расчетный лист ответственного", sortable: true, format: (row: WorkbenchTaskRow) => formatText(row.responsiblePayslipLabel) }),
  Object.freeze({ id: "authorPayslipLabel", label: "Расчетный лист автора", sortable: true, format: (row: WorkbenchTaskRow) => formatText(row.authorPayslipLabel) }),
  Object.freeze({ id: "description", label: "ОписаниеПроблемы", sortable: true, format: (row: WorkbenchTaskRow) => formatText(row.description) }),
  Object.freeze({ id: "timesheetLabel", label: "Лист учета", sortable: true, format: (row: WorkbenchTaskRow) => formatText(row.timesheetLabel) }),
  Object.freeze({ id: "typeSecondary", label: "Тип задачи", sortable: false, format: (row: WorkbenchTaskRow) => formatText(row.typeLabel) }),
  Object.freeze({ id: "createdAt", label: "Дата создания", sortable: true, format: (row: WorkbenchTaskRow) => formatDate(row.createdAt) }),
  Object.freeze({ id: "authorName", label: "Автор", sortable: true, format: (row: WorkbenchTaskRow) => formatText(row.authorName) }),
  Object.freeze({ id: "appealDate", label: "Дата обращения", sortable: true, format: (row: WorkbenchTaskRow) => formatDate(row.appealDate) }),
]);

/** Client journal columns in form order (ЗадачиКлиента.ФормаРабочийСтол, ЖурналЗадач). */
export const CLIENT_TASK_COLUMNS: readonly ClientTaskColumn[] = Object.freeze([
  Object.freeze({ id: "number", label: "Номер", sortable: true, format: (row: ClientTaskRow) => formatText(row.number) }),
  Object.freeze({ id: "clientTimeMinutes", label: "Клиентское время", sortable: true, align: "end", format: (row: ClientTaskRow) => formatMinutes(row.clientTimeMinutes) }),
  Object.freeze({ id: "name", label: "Краткое описание", sortable: true, format: (row: ClientTaskRow) => formatText(row.name) }),
  Object.freeze({ id: "initiatorName", label: "Инициатор", sortable: true, format: (row: ClientTaskRow) => formatText(row.initiatorName) }),
  Object.freeze({ id: "status", label: "Статус", sortable: true, format: (row: ClientTaskRow) => TASK_STATUS_LABELS[row.status] }),
]);

// ---------------------------------------------------------------------------
// Client projection: only the five client journal fields may reach a client view
// ---------------------------------------------------------------------------

export const CLIENT_TASK_FIELD_NAMES = Object.freeze([
  "id",
  "number",
  "name",
  "clientTimeMinutes",
  "initiatorName",
  "status",
] as const);

// START_CONTRACT: projectClientTask
/**
 * Rebuild a client row from an untrusted payload with exactly the client journal fields.
 * Internal comments, payroll-adjacent minutes, executors and billing data can never cross
 * this boundary even if the transport returns them.
 */
export function projectClientTask(input: unknown): ClientTaskRow | null {
  if (typeof input !== "object" || input === null || Array.isArray(input)) return null;
  const candidate = input as Record<string, unknown>;
  if (
    !isBoundedId(candidate.id) ||
    typeof candidate.number !== "string" ||
    candidate.number.length === 0 ||
    typeof candidate.name !== "string" ||
    typeof candidate.clientTimeMinutes !== "string" ||
    !DECIMAL_PATTERN.test(candidate.clientTimeMinutes) ||
    (candidate.initiatorName !== null && typeof candidate.initiatorName !== "string") ||
    !isTaskStatus(candidate.status)
  ) {
    return null;
  }
  return Object.freeze({
    id: candidate.id,
    number: candidate.number,
    name: candidate.name,
    clientTimeMinutes: candidate.clientTimeMinutes,
    initiatorName: candidate.initiatorName,
    status: candidate.status,
  });
}
// END_CONTRACT: projectClientTask

// ---------------------------------------------------------------------------
// KPI metrics: exact form blocks, labels, hints and scales; nothing invented
// ---------------------------------------------------------------------------

export interface KpiMetricDefinition {
  readonly id: string;
  readonly label: string;
  readonly hint: string;
  readonly scale: 0 | 2;
}

export interface KpiReading {
  readonly metricId: string;
  readonly value: string;
}

export interface KpiCardModel extends KpiMetricDefinition {
  readonly value: string | null;
}

/**
 * Manager "Время сотрудника" block plus the Kanban footer totals. Labels are the authored
 * form attribute titles (typos preserved for parity); hints are the authored tooltips.
 */
export const MANAGER_KPI_METRICS: readonly KpiMetricDefinition[] = Object.freeze([
  Object.freeze({ id: "manager.responsible.unpaid", label: "Время ответственного неоплаченное факт", hint: "Время ответственного по сделанным задачам, которое еще не оплачено.", scale: 2 }),
  Object.freeze({ id: "manager.responsible.plan", label: "Врема ответственного план", hint: "Плановое время ответственного по задачам в работе.", scale: 2 }),
  Object.freeze({ id: "manager.responsible.active", label: "Активное время ответственного план", hint: "Фактическое время ответственного текущего пользователя по задачам со всеми статусами, кроме: Постановка задачи, Сделано, Аннулировано", scale: 2 }),
  Object.freeze({ id: "manager.executor.unpaid", label: "Время исполнителя неоплаченное факт", hint: "Время исполнителя по сделанным задачам, которое еще не оплачено.", scale: 2 }),
  Object.freeze({ id: "manager.executor.plan", label: "Врема Исполнителя неоплаченное план", hint: "Плановое время исполнителя по задачам в работе.", scale: 2 }),
  Object.freeze({ id: "manager.executor.active", label: "Время исполнителя активное факт", hint: "Фактическое время исполнителя текущего пользователя по задачам со всеми статусами, кроме: Постановка задачи, Сделано, Аннулировано", scale: 2 }),
  Object.freeze({ id: "manager.curator.unpaid", label: "Время куратора неоплаченное факт", hint: "Время куратора по сделанным задачам, которое еще не оплачено.", scale: 2 }),
  Object.freeze({ id: "manager.curator.plan", label: "Врема куратора неоплаченное план", hint: "Плановое время куратора по задачам в работе.", scale: 2 }),
  Object.freeze({ id: "manager.client.unpaid", label: "Время клиента неоплаченное факт", hint: "Клиентское время по сделанным задачам, которое еще не оплачено.", scale: 2 }),
  Object.freeze({ id: "manager.client.plan", label: "Время клиента план", hint: "Плановое клиентское время по задачам в работе", scale: 2 }),
  Object.freeze({ id: "manager.client.active", label: "Время клиента активное факт", hint: "Клиентское время текущего пользователя по задачам со всеми статусами, кроме: Постановка задачи, Сделано, Аннулировано", scale: 2 }),
  Object.freeze({ id: "manager.responsible.rfc", label: "Время ответственного за RFC", hint: "", scale: 2 }),
  Object.freeze({ id: "manager.vacation.days", label: "Накопленные дни отпуска", hint: "Заработанные дни минус проведенные отпуска", scale: 0 }),
  Object.freeze({ id: "manager.efficiency.fact", label: "Процент эффектиности времени факт", hint: "% реализации рабочего времени. (часы авторские + часы исполнительские + часы ответственные)/кол-во часов в офисе за месяц *100", scale: 2 }),
  Object.freeze({ id: "manager.efficiency.plan", label: "Процент эффектиности времени план", hint: "Плановый % реализации рабочего времени. (плановые часы исполнительские + плановые часы ответственные)/плановое кол-во часов в офисе за месяц *100", scale: 2 }),
  Object.freeze({ id: "manager.kanban.totalTasks", label: "Всего задач", hint: "Всего задач по выбранным фильтрам", scale: 0 }),
  Object.freeze({ id: "manager.kanban.planHours", label: "План", hint: "План ответственного в задачах со статусами в постановке; в работе; требуются уточнения; тестирование + план исполнителя со статусами в постановке; в работе; требуются уточнения по выбранным фильтрам", scale: 2 }),
  Object.freeze({ id: "manager.kanban.factHours", label: "Факт", hint: "Факт ответственного в задачах со статусами проверена; у клиента; одобрена на тесте + факт исполнителя в задачах со статусами тестирование; проверена; у клиента; одобрена на тесте + клиентское время в задачах со статусом сделано по выбранным фильтрам", scale: 2 }),
  Object.freeze({ id: "manager.kanban.totalHours", label: "Всего", hint: "Сумма плановых и фактических часов по выбранным фильтрам", scale: 2 }),
  Object.freeze({ id: "manager.kanban.closedHours", label: "Закрыто", hint: "Клиентское время в задачах со статусом сделано по выбранным фильтрам", scale: 2 }),
]);

const NO_KPI_METRICS: readonly KpiMetricDefinition[] = Object.freeze([]);

/** Developer and client workstations define no KPI blocks in the dump; no metric is invented. */
export function getKpiMetrics(role: WorkbenchRole): readonly KpiMetricDefinition[] {
  return role === "manager" || role === "first-line" ? MANAGER_KPI_METRICS : NO_KPI_METRICS;
}

// START_CONTRACT: buildKpiCards
/**
 * [WorkbenchUI][WorkbenchViewModel][BLOCK_BUILD_KPI]
 * Intersect the role's authored metric set with the server readings; unknown metric ids are
 * ignored and missing readings stay explicit instead of being filled with invented zeros.
 */
export function buildKpiCards(role: WorkbenchRole, readings: readonly KpiReading[]): readonly KpiCardModel[] {
  const byId = new Map<string, string>();
  for (const reading of readings) {
    if (typeof reading.metricId === "string" && typeof reading.value === "string") {
      byId.set(reading.metricId, reading.value);
    }
  }
  return Object.freeze(
    getKpiMetrics(role).map((metric) =>
      Object.freeze({
        ...metric,
        value: byId.get(metric.id) ?? null,
      }),
    ),
  );
}
// END_CONTRACT: buildKpiCards

// ---------------------------------------------------------------------------
// Grid state and role configuration
// ---------------------------------------------------------------------------

export type WorkbenchTab = "grid" | "kanban" | "gantt";

export type SortDirection = "asc" | "desc";
export type ExecutorScope = "current" | "all";

export interface TaskSort {
  readonly columnId: string;
  readonly direction: SortDirection;
}

export interface WorkbenchGridState {
  readonly selectedFilterIds: readonly string[];
  readonly search: string;
  readonly sort: TaskSort;
  readonly page: number;
  readonly executorScope: ExecutorScope;
}

export const DEFAULT_PAGE_SIZE = 20;

/**
 * No authored default ordering exists in the dump's dynamic lists, so the grid starts on the
 * task number ascending; the user can change both column and direction.
 */
export const DEFAULT_TASK_SORT: TaskSort = Object.freeze({ columnId: "number", direction: "asc" });

// START_CONTRACT: createInitialGridState
/** Developer starts on "В работе" with the current-executor scope; first-line is pinned to placement. */
export function createInitialGridState(role: WorkbenchRole): WorkbenchGridState {
  if (role === "developer") {
    return Object.freeze({
      selectedFilterIds: Object.freeze(["in-work"] as const),
      search: "",
      sort: DEFAULT_TASK_SORT,
      page: 1,
      executorScope: "current" as const,
    });
  }
  if (role === "first-line") {
    return Object.freeze({
      selectedFilterIds: Object.freeze(["placement"] as const),
      search: "",
      sort: DEFAULT_TASK_SORT,
      page: 1,
      executorScope: "all" as const,
    });
  }
  return Object.freeze({
    selectedFilterIds: Object.freeze([] as const),
    search: "",
    sort: DEFAULT_TASK_SORT,
    page: 1,
    executorScope: "all" as const,
  });
}
// END_CONTRACT: createInitialGridState

export function isSortableColumn<TRow>(
  columns: readonly TaskGridColumn<TRow>[],
  columnId: string,
): boolean {
  return columns.some((column) => column.id === columnId && column.sortable);
}

export function nextSort(current: TaskSort, columnId: string): TaskSort {
  if (current.columnId !== columnId) return { columnId, direction: "asc" };
  return { columnId, direction: current.direction === "asc" ? "desc" : "asc" };
}

export type FilterMode = "flat" | "grouped" | "fixed" | "none";

export interface InternalRoleConfig {
  readonly role: Exclude<WorkbenchRole, "client">;
  readonly title: string;
  readonly gridTitle: string;
  readonly columns: readonly WorkbenchTaskColumn[];
  readonly filters: readonly StatusFilterGroupDefinition[];
  readonly filterMode: FilterMode;
  readonly defaultFilterIds: readonly string[];
  readonly showsKanban: boolean;
  readonly showsGantt: boolean;
  readonly showsKpi: boolean;
  readonly showsSearch: boolean;
  readonly showsExecutorScope: boolean;
  readonly kpis: readonly KpiMetricDefinition[];
}

const DEVELOPER_ROLE_CONFIG: InternalRoleConfig = Object.freeze({
  role: "developer",
  title: "Задачи разработчика",
  gridTitle: "Список задач",
  columns: DEVELOPER_TASK_COLUMNS,
  filters: DEVELOPER_STATUS_FILTERS,
  filterMode: "grouped",
  defaultFilterIds: Object.freeze(["in-work"] as const),
  showsKanban: false,
  showsGantt: true,
  showsKpi: false,
  showsSearch: true,
  showsExecutorScope: true,
  kpis: NO_KPI_METRICS,
});

const MANAGER_ROLE_CONFIG: InternalRoleConfig = Object.freeze({
  role: "manager",
  title: "Задачи менеджера",
  gridTitle: "Список задач",
  columns: MANAGER_TASK_COLUMNS,
  filters: MANAGER_STATUS_FILTERS,
  filterMode: "flat",
  defaultFilterIds: Object.freeze([] as const),
  showsKanban: true,
  showsGantt: true,
  showsKpi: true,
  showsSearch: true,
  showsExecutorScope: false,
  kpis: MANAGER_KPI_METRICS,
});

const FIRST_LINE_ROLE_CONFIG: InternalRoleConfig = Object.freeze({
  role: "first-line",
  title: "Первая линия поддержки",
  gridTitle: "Список задач",
  columns: MANAGER_TASK_COLUMNS,
  filters: Object.freeze([FIRST_LINE_FIXED_FILTER]),
  filterMode: "fixed",
  defaultFilterIds: Object.freeze(["placement"] as const),
  showsKanban: true,
  showsGantt: true,
  showsKpi: true,
  showsSearch: true,
  showsExecutorScope: false,
  kpis: MANAGER_KPI_METRICS,
});

export function getInternalRoleConfig(role: Exclude<WorkbenchRole, "client">): InternalRoleConfig {
  if (role === "developer") return DEVELOPER_ROLE_CONFIG;
  if (role === "manager") return MANAGER_ROLE_CONFIG;
  return FIRST_LINE_ROLE_CONFIG;
}

export const CLIENT_WORKBENCH_CONFIG = Object.freeze({
  title: "Рабочий стол клиента",
  gridTitle: "Задачи",
  columns: CLIENT_TASK_COLUMNS,
  showsKpi: false,
});

// ---------------------------------------------------------------------------
// Kanban helpers
// ---------------------------------------------------------------------------

export interface KanbanColumnView {
  readonly column: KanbanColumnDefinition;
  readonly tasks: readonly WorkbenchTaskRow[];
}

// START_CONTRACT: groupTasksByKanban
/** Bucket the loaded board rows into the canonical eleven columns, preserving server order. */
export function groupTasksByKanban(tasks: readonly WorkbenchTaskRow[]): readonly KanbanColumnView[] {
  const buckets = new Map<KanbanColumnId, WorkbenchTaskRow[]>(
    KANBAN_COLUMNS.map((column) => [column.id, [] as WorkbenchTaskRow[]]),
  );
  for (const task of tasks) {
    const column = KANBAN_COLUMN_BY_STATUS.get(task.status);
    if (column) buckets.get(column.id)?.push(task);
  }
  return Object.freeze(
    KANBAN_COLUMNS.map((column) => Object.freeze({ column, tasks: Object.freeze([...(buckets.get(column.id) ?? [])]) })),
  );
}
// END_CONTRACT: groupTasksByKanban

function parseWholeMinutes(value: string | null): number | null {
  if (value === null || !/^-?\d+$/u.test(value)) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

// START_CONTRACT: computeKanbanTimeMinutes
/**
 * The dump's per-column "Время" expression (ПолучитьТекстЗапросаКанбан, Module.bsl 791-800):
 * placement/clarification/in-work = plan executor + plan responsible + actual author;
 * testing = actual executor + plan responsible + actual author;
 * verified/at-client/test-approved = actual executor + actual responsible + actual author;
 * done = client time; cancelled = actual executor + actual responsible; otherwise 0.
 */
export function computeKanbanTimeMinutes(task: WorkbenchTaskRow): string | null {
  const sum = (...values: readonly (string | null)[]): string | null => {
    let total = 0;
    for (const value of values) {
      const minutes = parseWholeMinutes(value);
      if (minutes === null) return null;
      total += minutes;
    }
    return String(total);
  };
  switch (task.status) {
    case "ПостановкаЗадачи":
    case "ТребуютсяУточнения":
    case "ВРаботе":
    case "Выполняется":
      return sum(task.plannedExecutorMinutes, task.plannedResponsibleMinutes, task.actualAuthorMinutes);
    case "Тестирование":
      return sum(task.actualExecutorMinutes, task.plannedResponsibleMinutes, task.actualAuthorMinutes);
    case "Проверена":
    case "УКлиента":
    case "ОдобреннаНаТесте":
      return sum(task.actualExecutorMinutes, task.actualResponsibleMinutes, task.actualAuthorMinutes);
    case "Сделано":
      return task.clientTimeMinutes;
    case "Аннулирована":
      return sum(task.actualExecutorMinutes, task.actualResponsibleMinutes);
    default:
      return "0";
  }
}
// END_CONTRACT: computeKanbanTimeMinutes

/** The dump lets a task leave every column except Аннулирована; the server still decides. */
export function canStartDrag(task: WorkbenchTaskRow): boolean {
  const column = KANBAN_COLUMN_BY_STATUS.get(task.status);
  return Boolean(column?.allowsDragOut) && task.permissions.canTransition;
}

export type TransitionDecision =
  | { readonly allowed: true; readonly targetStatus: TaskStatus }
  | { readonly allowed: false; readonly code: WorkbenchErrorCode; readonly reason: "same-column" | "not-permitted" | "not-allowed-target" };

// START_CONTRACT: evaluateDropTarget
/** The board never infers authority: only the server-projected permission and target list count. */
export function evaluateDropTarget(task: WorkbenchTaskRow, columnId: string): TransitionDecision {
  const column = findKanbanColumn(columnId);
  if (!column) {
    return { allowed: false, code: WORKBENCH_ERROR_CODES.INVALID_INPUT, reason: "not-allowed-target" };
  }
  if (!task.permissions.canTransition) {
    return { allowed: false, code: WORKBENCH_ERROR_CODES.POLICY_VIOLATION, reason: "not-permitted" };
  }
  if (task.status === column.targetStatus) {
    return { allowed: false, code: WORKBENCH_ERROR_CODES.POLICY_VIOLATION, reason: "same-column" };
  }
  if (!task.allowedTransitionStatuses.includes(column.targetStatus)) {
    return { allowed: false, code: WORKBENCH_ERROR_CODES.POLICY_VIOLATION, reason: "not-allowed-target" };
  }
  return { allowed: true, targetStatus: column.targetStatus };
}
// END_CONTRACT: evaluateDropTarget

// ---------------------------------------------------------------------------
// Audit markers (fixed fields only; never task, actor or personal payloads)
// ---------------------------------------------------------------------------

export const WORKBENCH_AUDIT_MARKERS = Object.freeze({
  requestTransition: "[WorkbenchUI][KanbanBoard][BLOCK_REQUEST_TRANSITION]",
  buildKpi: "[WorkbenchUI][WorkbenchViewModel][BLOCK_BUILD_KPI]",
} as const);

export type WorkbenchAuditMarker = (typeof WORKBENCH_AUDIT_MARKERS)[keyof typeof WORKBENCH_AUDIT_MARKERS];

export type WorkbenchAuditOutcome =
  | "requested"
  | "rejected"
  | "committed"
  | "rolled-back"
  | "built";

export interface WorkbenchAuditEvent {
  readonly marker: WorkbenchAuditMarker;
  readonly outcome: WorkbenchAuditOutcome;
}

// ---------------------------------------------------------------------------
// Gantt
// ---------------------------------------------------------------------------

export type GanttZoom = "day" | "week" | "month";

export const GANTT_ZOOM_LEVELS: readonly { readonly id: GanttZoom; readonly label: string; readonly pixelsPerDay: number }[] =
  Object.freeze([
    Object.freeze({ id: "day", label: "День", pixelsPerDay: 24 }),
    Object.freeze({ id: "week", label: "Неделя", pixelsPerDay: 8 }),
    Object.freeze({ id: "month", label: "Месяц", pixelsPerDay: 3 }),
  ]);

export interface GanttMilestoneDefinition {
  readonly field:
    | "requiredDate"
    | "requiredClientDate"
    | "executorHandoverDate"
    | "executionDate"
    | "acceptanceDate"
    | "clientHandoverDate"
    | "billingDate"
    | "testApprovalDate"
    | "decisionDate"
    | "cancelDate";
  readonly label: string;
}

/** Lifecycle dates of Document.Задача with their authored synonyms; no new milestone is added. */
export const GANTT_MILESTONES: readonly GanttMilestoneDefinition[] = Object.freeze([
  Object.freeze({ field: "requiredDate", label: "Требуемая дата" }),
  Object.freeze({ field: "requiredClientDate", label: "Требуемая дата клиент" }),
  Object.freeze({ field: "executorHandoverDate", label: "Дата передачи исполнителю" }),
  Object.freeze({ field: "executionDate", label: "Дата исполнения" }),
  Object.freeze({ field: "acceptanceDate", label: "ДатаПриемки" }),
  Object.freeze({ field: "clientHandoverDate", label: "Дата передачи клиенту" }),
  Object.freeze({ field: "billingDate", label: "Биллинговая дата" }),
  Object.freeze({ field: "testApprovalDate", label: "Дата одобрения на тесте" }),
  Object.freeze({ field: "decisionDate", label: "Дата решения" }),
  Object.freeze({ field: "cancelDate", label: "Дата аннулирования" }),
]);

export interface GanttTaskModel {
  readonly task: WorkbenchTaskRow;
  readonly startDate: string;
  readonly endDate: string;
  readonly milestones: readonly { readonly label: string; readonly date: string }[];
}

const DAY_MS = 86_400_000;

function parseDay(value: string | null): number | null {
  if (!value) return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})/u.exec(value);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const time = Date.UTC(year, month - 1, day);
  return Number.isFinite(time) ? time : null;
}

function isoDay(time: number): string {
  return new Date(time).toISOString().slice(0, 10);
}

// START_CONTRACT: buildGanttModel
/**
 * Read-only planned timeline: the bar starts at creation (or hand-over when present) and ends
 * at the authored required date, falling back to the client required date. Milestones are the
 * authored lifecycle dates only.
 */
export function buildGanttModel(tasks: readonly WorkbenchTaskRow[]): readonly GanttTaskModel[] {
  return Object.freeze(
    tasks.flatMap((task) => {
      const created = parseDay(task.createdAt);
      const start = parseDay(task.executorHandoverDate) ?? created;
      const end = parseDay(task.requiredDate) ?? parseDay(task.requiredClientDate) ?? start;
      if (start === null || end === null) return [];
      const safeEnd = Math.max(start, end);
      const milestones = GANTT_MILESTONES.flatMap((milestone) => {
        const date = task[milestone.field];
        if (!date || parseDay(date) === null) return [];
        return [{ label: milestone.label, date }];
      });
      return [
        Object.freeze({
          task,
          startDate: isoDay(start),
          endDate: isoDay(safeEnd),
          milestones: Object.freeze(milestones),
        }),
      ];
    }),
  );
}
// END_CONTRACT: buildGanttModel

export interface GanttRange {
  readonly start: string;
  readonly end: string;
  readonly days: number;
}

// START_CONTRACT: computeGanttRange
/** Shared timeline range so every bar and milestone is drawn on one axis. */
export function computeGanttRange(model: readonly GanttTaskModel[]): GanttRange {
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  for (const row of model) {
    const start = parseDay(row.startDate);
    const end = parseDay(row.endDate);
    if (start !== null) min = Math.min(min, start);
    if (end !== null) max = Math.max(max, end);
    for (const milestone of row.milestones) {
      const date = parseDay(milestone.date);
      if (date !== null) max = Math.max(max, date);
    }
  }
  if (!Number.isFinite(min) || !Number.isFinite(max)) {
    const today = Date.now();
    return Object.freeze({ start: isoDay(today), end: isoDay(today), days: 1 });
  }
  const start = min;
  const end = Math.max(max, min);
  return Object.freeze({ start: isoDay(start), end: isoDay(end), days: Math.max(1, Math.round((end - start) / DAY_MS) + 1) });
}
// END_CONTRACT: computeGanttRange

export function ganttOffsetDays(range: GanttRange, date: string): number {
  const start = parseDay(range.start);
  const target = parseDay(date);
  if (start === null || target === null) return 0;
  return Math.max(0, Math.round((target - start) / DAY_MS));
}
