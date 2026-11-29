// START_CONTRACT: Projects view model
/**
 * Browser-safe M-068 view model: canonical project/RFC status vocabularies mirrored from the
 * public domain APIs, permission gating through the M-008 shell helpers, list filter/sort/page
 * derivation, typed refusal presentation, create-body construction and payload-free markers.
 * It contains no transport, server, database or persistence import.
 */
import { checkPermissionAccess, type ActorDto } from "@sup/web/shell";
import type {
  CreateProjectBody,
  CreateRfcBody,
  ProjectRecord,
  ProjectsErrorCode,
  ProjectsRefusalReason,
} from "./api";
import { isProjectsApiError } from "./api";

// ---------------------------------------------------------------------------
// Canonical Enum.СтатусыПроекта (seven values, declaration order)
// ---------------------------------------------------------------------------

export type ProjectStatus =
  | "Новый"
  | "Презентация"
  | "ВРаботе"
  | "ЖдемОплату"
  | "Сдан"
  | "Закрыт"
  | "Расторгнут";

export interface ProjectStatusDefinition {
  readonly name: ProjectStatus;
  readonly label: string;
}

export const PROJECT_STATUS_DEFINITIONS: readonly ProjectStatusDefinition[] = Object.freeze([
  Object.freeze({ name: "Новый", label: "Первый контакт" }),
  Object.freeze({ name: "Презентация", label: "Презентация" }),
  Object.freeze({ name: "ВРаботе", label: "В работе" }),
  Object.freeze({ name: "ЖдемОплату", label: "Ждем оплату" }),
  Object.freeze({ name: "Сдан", label: "Сдан" }),
  Object.freeze({ name: "Закрыт", label: "Закрыт" }),
  Object.freeze({ name: "Расторгнут", label: "Расторгнут" }),
]);

export const PROJECT_STATUS_NAMES: readonly ProjectStatus[] = Object.freeze(
  PROJECT_STATUS_DEFINITIONS.map((definition) => definition.name),
);

const PROJECT_STATUS_LABELS: Readonly<Record<ProjectStatus, string>> = Object.freeze(
  Object.fromEntries(PROJECT_STATUS_DEFINITIONS.map((definition) => [definition.name, definition.label])) as Record<ProjectStatus, string>,
);

export function projectStatusLabel(status: ProjectStatus): string {
  return PROJECT_STATUS_LABELS[status] ?? status;
}

export function isProjectStatus(value: unknown): value is ProjectStatus {
  return typeof value === "string" && (PROJECT_STATUS_NAMES as readonly string[]).includes(value);
}

// ---------------------------------------------------------------------------
// Canonical Enum.СтатусыИнцидента (ten RFC values, declaration order)
// ---------------------------------------------------------------------------

export type RfcStatus =
  | "ВПостановке"
  | "НаСогласованииМС"
  | "НаОценке"
  | "СогласованиеБюджета"
  | "ВРаботе"
  | "ОжидаетРелиз"
  | "Сделан"
  | "Закрыт"
  | "Аннулирован"
  | "Отложен";

export interface RfcStatusDefinition {
  readonly name: RfcStatus;
  readonly label: string;
}

export const RFC_STATUS_DEFINITIONS: readonly RfcStatusDefinition[] = Object.freeze([
  Object.freeze({ name: "ВПостановке", label: "Черновик" }),
  Object.freeze({ name: "НаСогласованииМС", label: "На согласовании у МС" }),
  Object.freeze({ name: "НаОценке", label: "На оценке" }),
  Object.freeze({ name: "СогласованиеБюджета", label: "Согласование бюджета" }),
  Object.freeze({ name: "ВРаботе", label: "Исполнение" }),
  Object.freeze({ name: "ОжидаетРелиз", label: "Ожидает релиз" }),
  Object.freeze({ name: "Сделан", label: "Ожидается оплата" }),
  Object.freeze({ name: "Закрыт", label: "Закрыт" }),
  Object.freeze({ name: "Аннулирован", label: "Отклонен" }),
  Object.freeze({ name: "Отложен", label: "Отложен" }),
]);

export const RFC_STATUS_NAMES: readonly RfcStatus[] = Object.freeze(
  RFC_STATUS_DEFINITIONS.map((definition) => definition.name),
);

const RFC_STATUS_LABELS: Readonly<Record<RfcStatus, string>> = Object.freeze(
  Object.fromEntries(RFC_STATUS_DEFINITIONS.map((definition) => [definition.name, definition.label])) as Record<RfcStatus, string>,
);

export function rfcStatusLabel(status: RfcStatus): string {
  return RFC_STATUS_LABELS[status] ?? status;
}

// ---------------------------------------------------------------------------
// Permissions (M-008 shell helpers are the only gate)
// ---------------------------------------------------------------------------

export type ProjectsActionPermission =
  | "project:read"
  | "project:create"
  | "project:update"
  | "task:create"
  | "task:update"
  | "user:manage";

export type ProjectsActionAccess =
  | { readonly allowed: true }
  | {
      readonly allowed: false;
      readonly code: ProjectsErrorCode;
      readonly reason: ProjectsRefusalReason;
    };

// START_CONTRACT: resolveActionAccess
/** Delegate every gate to the shell helper; unknown or malformed permissions fail closed. */
export function resolveActionAccess(
  actor: ActorDto | null | undefined,
  permission: ProjectsActionPermission,
): ProjectsActionAccess {
  const result = checkPermissionAccess(actor, permission);
  if (result.allowed) return { allowed: true };
  return {
    allowed: false,
    code: result.code === "APPSHELL_INVALID_INPUT" ? "PROJECTSWORKSPACE_INVALID_INPUT" : "PROJECTSWORKSPACE_POLICY_VIOLATION",
    reason: result.reason,
  };
}
// END_CONTRACT: resolveActionAccess

export interface ProjectsViewer {
  readonly canView: boolean;
  readonly canCreate: boolean;
  readonly canUpdate: boolean;
  readonly canCreateRfc: boolean;
  readonly canUpdateRfc: boolean;
  /** Full-rights presentation gate for finance/contract/internal fields (user:manage). */
  readonly fullRights: boolean;
  readonly isInternal: boolean;
}

export function resolveProjectsViewer(actor: ActorDto | null | undefined): ProjectsViewer {
  const isInternal = actor?.kind === "internal";
  return {
    canView: resolveActionAccess(actor, "project:read").allowed,
    canCreate: resolveActionAccess(actor, "project:create").allowed,
    canUpdate: resolveActionAccess(actor, "project:update").allowed,
    canCreateRfc: isInternal && resolveActionAccess(actor, "task:create").allowed,
    canUpdateRfc: isInternal && resolveActionAccess(actor, "task:update").allowed,
    fullRights: resolveActionAccess(actor, "user:manage").allowed,
    isInternal,
  };
}

// START_CONTRACT: resolveRfcActionAccess
/** RFC writes are internal-only on the server; the shell gate is applied after that boundary. */
export function resolveRfcActionAccess(
  actor: ActorDto | null | undefined,
  action: "create" | "update",
): ProjectsActionAccess {
  if (actor?.kind !== "internal") {
    return { allowed: false, code: "PROJECTSWORKSPACE_POLICY_VIOLATION", reason: "audience-mismatch" };
  }
  return resolveActionAccess(actor, action === "create" ? "task:create" : "task:update");
}
// END_CONTRACT: resolveRfcActionAccess

// ---------------------------------------------------------------------------
// Typed refusals
// ---------------------------------------------------------------------------

export interface ProjectsErrorPresentation {
  readonly code: ProjectsErrorCode;
  readonly reason: ProjectsRefusalReason;
  readonly message: string;
  readonly retryable: boolean;
}

const REASON_MESSAGES: Readonly<Record<ProjectsRefusalReason, string>> = Object.freeze({
  unauthenticated: "Войдите в систему, чтобы открыть проекты.",
  "invalid-actor": "Не удалось подтвердить данные сеанса. Войдите повторно.",
  "unknown-permission": "Запрошенное действие не поддерживается политикой доступа.",
  "audience-mismatch": "Раздел недоступен для этого типа учётной записи.",
  "missing-permission": "У вашей учётной записи нет разрешения на это действие.",
  "version-conflict": "Проект изменён другим пользователем. Данные восстановлены; обновите и повторите.",
  forbidden: "Недостаточно прав для изменения проекта.",
  "not-found": "Проект или RFC не найден либо недоступен.",
  validation: "Сервер отклонил данные. Проверьте заполнение полей.",
  "unknown-reference": "Одно из связанных значений больше не существует.",
  server: "Сервер не подтвердил изменение. Повторите попытку.",
});

// START_CONTRACT: presentProjectsError
/** Map any transport failure to a stable, accessible message; raw server text is never rendered. */
export function presentProjectsError(error: unknown): ProjectsErrorPresentation {
  if (isProjectsApiError(error)) {
    return {
      code: error.code,
      reason: error.reason,
      message: REASON_MESSAGES[error.reason],
      retryable: error.reason === "version-conflict" || error.reason === "server" || error.reason === "not-found",
    };
  }
  return {
    code: "PROJECTSWORKSPACE_POLICY_VIOLATION",
    reason: "server",
    message: REASON_MESSAGES.server,
    retryable: true,
  };
}
// END_CONTRACT: presentProjectsError

/** Turn a denied access result into the same typed, accessible presentation. */
export function presentAccessRefusal(access: Exclude<ProjectsActionAccess, { readonly allowed: true }>): ProjectsErrorPresentation {
  return {
    code: access.code,
    reason: access.reason,
    message: access.code === "PROJECTSWORKSPACE_INVALID_INPUT"
      ? "Данные или разрешения запроса некорректны."
      : REASON_MESSAGES[access.reason],
    retryable: false,
  };
}

export function invalidInputRefusal(message: string): ProjectsErrorPresentation {
  return { code: "PROJECTSWORKSPACE_INVALID_INPUT", reason: "validation", message, retryable: false };
}

// ---------------------------------------------------------------------------
// List state: filters, sortable columns, pagination
// ---------------------------------------------------------------------------

export type ProjectSortColumn = "name" | "client" | "status" | "requiredDate";
export type ProjectColumnId = ProjectSortColumn | "responsible";
export type SortDirection = "asc" | "desc";

export interface ProjectSort {
  readonly column: ProjectSortColumn;
  readonly direction: SortDirection;
}

export interface ProjectColumnDefinition {
  readonly id: ProjectColumnId;
  readonly label: string;
  readonly sortable: boolean;
}

export const PROJECT_COLUMNS: readonly ProjectColumnDefinition[] = Object.freeze([
  Object.freeze({ id: "name", label: "Наименование", sortable: true }),
  Object.freeze({ id: "client", label: "Клиент", sortable: true }),
  Object.freeze({ id: "status", label: "Статус", sortable: true }),
  Object.freeze({ id: "requiredDate", label: "Требуемая дата", sortable: true }),
  Object.freeze({ id: "responsible", label: "Ответственный", sortable: false }),
]);

export const DEFAULT_PROJECT_SORT: ProjectSort = Object.freeze({ column: "requiredDate", direction: "asc" });
export const DEFAULT_PROJECT_PAGE_SIZE = 10;

export interface ProjectListFilters {
  readonly status: ProjectStatus | "all";
  readonly clientId: string | "all";
}

export const DEFAULT_PROJECT_FILTERS: ProjectListFilters = Object.freeze({ status: "all", clientId: "all" });

export interface ProjectsOption {
  readonly id: string;
  readonly label: string;
}

export interface ProjectsOptions {
  readonly clients?: readonly ProjectsOption[] | undefined;
  readonly systems?: readonly ProjectsOption[] | undefined;
  readonly employees?: readonly ProjectsOption[] | undefined;
  readonly contracts?: readonly ProjectsOption[] | undefined;
  readonly organizations?: readonly ProjectsOption[] | undefined;
}

export function optionLabel(options: readonly ProjectsOption[] | undefined, id: string | null | undefined): string {
  if (id === null || id === undefined || id === "") return "—";
  return options?.find((option) => option.id === id)?.label ?? id;
}

export function isProjectSortColumn(value: string): value is ProjectSortColumn {
  return value === "name" || value === "client" || value === "status" || value === "requiredDate";
}

// START_CONTRACT: filterProjects
/** Status/client filtering is a view concern; the server list endpoint returns the permitted scope. */
export function filterProjects(
  projects: readonly ProjectRecord[],
  filters: ProjectListFilters,
): readonly ProjectRecord[] {
  return projects.filter((project) => {
    if (filters.status !== "all" && project.status !== filters.status) return false;
    if (filters.clientId !== "all" && project.clientId !== filters.clientId) return false;
    return true;
  });
}
// END_CONTRACT: filterProjects

// START_CONTRACT: sortProjects
/** Stable Russian-locale ordering; status compares by canonical ordinal, dates by ISO value. */
export function sortProjects(
  projects: readonly ProjectRecord[],
  sort: ProjectSort,
  clientLabel?: ((clientId: string) => string) | undefined,
): readonly ProjectRecord[] {
  const factor = sort.direction === "asc" ? 1 : -1;
  const ordinalOf = (status: ProjectStatus): number => PROJECT_STATUS_NAMES.indexOf(status);
  const valueOf = (project: ProjectRecord): string => {
    switch (sort.column) {
      case "name":
        return project.name;
      case "client":
        return clientLabel ? clientLabel(project.clientId) : project.clientId;
      case "status":
        return String(ordinalOf(project.status)).padStart(2, "0");
      case "requiredDate":
        return project.requiredDate;
    }
  };
  return [...projects].sort((left, right) =>
    valueOf(left).localeCompare(valueOf(right), "ru") * factor,
  );
}
// END_CONTRACT: sortProjects

export interface ProjectPage {
  readonly rows: readonly ProjectRecord[];
  readonly total: number;
  readonly page: number;
  readonly pageSize: number;
  readonly lastPage: number;
  readonly from: number;
  readonly to: number;
}

// START_CONTRACT: paginateProjects
/** Page the already-filtered view and clamp an out-of-range page instead of rendering nothing. */
export function paginateProjects(
  projects: readonly ProjectRecord[],
  page: number,
  pageSize: number,
): ProjectPage {
  const safeSize = Math.max(1, Math.trunc(pageSize));
  const total = projects.length;
  const lastPage = Math.max(1, Math.ceil(total / safeSize));
  const safePage = Math.min(Math.max(1, Math.trunc(page) || 1), lastPage);
  const offset = (safePage - 1) * safeSize;
  const rows = projects.slice(offset, offset + safeSize);
  return {
    rows,
    total,
    page: safePage,
    pageSize: safeSize,
    lastPage,
    from: total === 0 ? 0 : offset + 1,
    to: Math.min(offset + safeSize, total),
  };
}
// END_CONTRACT: paginateProjects

export function nextProjectSort(current: ProjectSort, column: ProjectSortColumn): ProjectSort {
  if (current.column === column) {
    return { column, direction: current.direction === "asc" ? "desc" : "asc" };
  }
  return { column, direction: "asc" };
}

/** Client filter options: injected catalogue when present, otherwise the distinct row clients. */
export function collectClientOptions(
  projects: readonly ProjectRecord[],
  injected: readonly ProjectsOption[] | undefined,
): readonly ProjectsOption[] {
  if (injected && injected.length > 0) return injected;
  const seen = new Set<string>();
  const options: ProjectsOption[] = [];
  for (const project of projects) {
    if (seen.has(project.clientId)) continue;
    seen.add(project.clientId);
    options.push({ id: project.clientId, label: project.clientId });
  }
  return options;
}

// ---------------------------------------------------------------------------
// Formatting
// ---------------------------------------------------------------------------

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})/u;

/** Deterministic date-only rendering (no timezone shift). */
export function formatDate(value: string | null | undefined): string {
  if (value === null || value === undefined || value === "") return "—";
  const match = ISO_DATE.exec(value);
  if (!match) return value;
  return `${match[3]}.${match[2]}.${match[1]}`;
}

export function formatHours(value: string | null | undefined): string {
  if (value === null || value === undefined || value === "") return "—";
  return `${value} ч`;
}

const TEAM_ROLE_LABELS: Readonly<Record<string, string>> = Object.freeze({
  manager: "Менеджер",
  programmer: "Программист",
  analyst: "Аналитик",
  curator: "Куратор",
  initiator: "Инициатор",
});

export function teamRoleLabel(role: string): string {
  return TEAM_ROLE_LABELS[role] ?? role;
}

export interface TeamMemberView {
  readonly role: string;
  readonly employeeId: string;
  readonly source: "project" | "system";
}

/** Team rows from the server projection, with the responsible/executor fallbacks from the record. */
export function collectTeamMembers(project: ProjectRecord): readonly TeamMemberView[] {
  const members: TeamMemberView[] = [];
  const seen = new Set<string>();
  const push = (role: string, employeeId: string | null | undefined, source: "project" | "system"): void => {
    if (employeeId === null || employeeId === undefined || employeeId === "") return;
    const key = `${role}:${employeeId}`;
    if (seen.has(key)) return;
    seen.add(key);
    members.push({ role, employeeId, source });
  };
  for (const assignment of project.team?.assignments ?? []) {
    push(assignment.role, assignment.employeeId, assignment.source);
  }
  push("manager", project.team?.managerEmployeeId ?? project.responsibleEmployeeId, "project");
  push("initiator", project.team?.initiatorClientEmployeeId, "project");
  for (const employeeId of project.team?.executorEmployeeIds ?? project.executorEmployeeIds ?? []) {
    push("programmer", employeeId, "project");
  }
  return members;
}

// ---------------------------------------------------------------------------
// Status timeline
// ---------------------------------------------------------------------------

export type ProjectTimelineState = "passed" | "current" | "upcoming";

export interface ProjectTimelineStep {
  readonly status: ProjectStatus;
  readonly label: string;
  readonly state: ProjectTimelineState;
  /** Only the current step carries the server status date; earlier dates are not invented. */
  readonly date: string | null;
}

// START_CONTRACT: buildProjectTimeline
/** Derive passed/current/upcoming from the canonical order and the record's single status date. */
export function buildProjectTimeline(project: ProjectRecord): readonly ProjectTimelineStep[] {
  const currentIndex = PROJECT_STATUS_NAMES.indexOf(project.status);
  return PROJECT_STATUS_DEFINITIONS.map((definition, index) => ({
    status: definition.name,
    label: definition.label,
    state: index === currentIndex ? "current" : index < currentIndex ? "passed" : "upcoming",
    date: index === currentIndex ? project.statusDate : null,
  }));
}
// END_CONTRACT: buildProjectTimeline

// ---------------------------------------------------------------------------
// Create drafts and bodies
// ---------------------------------------------------------------------------

export interface ProjectCreateDraft {
  readonly clientId: string;
  readonly name: string;
  readonly description: string;
  readonly requiredDate: string;
  readonly status: ProjectStatus | "";
  readonly statusDate: string;
  readonly systemIds: readonly string[];
  readonly responsibleEmployeeId: string;
  readonly initiatorClientEmployeeId: string;
  readonly agreedHours: string;
  readonly prepaidHours: string;
  readonly nextContactDate: string;
  readonly comment: string;
  readonly contractId: string;
  readonly organizationId: string;
  readonly finControllerEmployeeId: string;
  readonly isInternal: boolean;
  readonly approvedByFinControl: boolean;
  readonly budgetControlEnabled: boolean;
}

export const EMPTY_PROJECT_DRAFT: ProjectCreateDraft = Object.freeze({
  clientId: "",
  name: "",
  description: "",
  requiredDate: "",
  status: "",
  statusDate: "",
  systemIds: Object.freeze([] as readonly string[]),
  responsibleEmployeeId: "",
  initiatorClientEmployeeId: "",
  agreedHours: "",
  prepaidHours: "",
  nextContactDate: "",
  comment: "",
  contractId: "",
  organizationId: "",
  finControllerEmployeeId: "",
  isInternal: false,
  approvedByFinControl: false,
  budgetControlEnabled: false,
});

const DECIMAL_TWO = /^-?\d+(?:\.\d{1,2})?$/u;

export type ProjectDraftValidation =
  | { readonly ok: true }
  | { readonly ok: false; readonly message: string };

// START_CONTRACT: validateProjectDraft
/** Validate only the fields the form actually renders; mirrors createProjectBody constraints. */
export function validateProjectDraft(draft: ProjectCreateDraft): ProjectDraftValidation {
  if (draft.clientId.trim() === "") return { ok: false, message: "Выберите клиента проекта." };
  const name = draft.name.trim();
  if (name === "") return { ok: false, message: "Укажите наименование проекта." };
  if (name.length > 150) return { ok: false, message: "Наименование не должно превышать 150 символов." };
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(draft.requiredDate)) {
    return { ok: false, message: "Укажите требуемую дату в формате ГГГГ-ММ-ДД." };
  }
  if (draft.agreedHours !== "" && !DECIMAL_TWO.test(draft.agreedHours.trim())) {
    return { ok: false, message: "Согласованные часы должны быть числом с точностью до двух знаков." };
  }
  if (draft.prepaidHours !== "" && !DECIMAL_TWO.test(draft.prepaidHours.trim())) {
    return { ok: false, message: "Предоплаченные часы должны быть числом с точностью до двух знаков." };
  }
  if (draft.statusDate !== "" && !/^\d{4}-\d{2}-\d{2}$/u.test(draft.statusDate)) {
    return { ok: false, message: "Дата статуса должна быть в формате ГГГГ-ММ-ДД." };
  }
  return { ok: true };
}
// END_CONTRACT: validateProjectDraft

function optionalText(value: string): string | undefined {
  const trimmed = value.trim();
  return trimmed === "" ? undefined : trimmed;
}

// START_CONTRACT: buildCreateProjectBody
/** Build exactly createProjectBody, dropping empty optional fields and finance fields without full rights. */
export function buildCreateProjectBody(
  draft: ProjectCreateDraft,
  fullRights: boolean,
): CreateProjectBody {
  const description = optionalText(draft.description);
  const responsibleEmployeeId = optionalText(draft.responsibleEmployeeId);
  const initiatorClientEmployeeId = optionalText(draft.initiatorClientEmployeeId);
  const agreedHours = optionalText(draft.agreedHours);
  const prepaidHours = optionalText(draft.prepaidHours);
  const nextContactDate = optionalText(draft.nextContactDate);
  const statusDate = optionalText(draft.statusDate);
  const comment = optionalText(draft.comment);
  return {
    clientId: draft.clientId.trim(),
    name: draft.name.trim(),
    requiredDate: draft.requiredDate,
    ...(description === undefined ? {} : { description }),
    ...(draft.status === "" ? {} : { status: draft.status }),
    ...(statusDate === undefined ? {} : { statusDate }),
    ...(draft.systemIds.length === 0 ? {} : { systemIds: [...draft.systemIds] }),
    ...(responsibleEmployeeId === undefined ? {} : { responsibleEmployeeId }),
    ...(initiatorClientEmployeeId === undefined ? {} : { initiatorClientEmployeeId }),
    ...(agreedHours === undefined ? {} : { agreedHours }),
    ...(prepaidHours === undefined ? {} : { prepaidHours }),
    ...(nextContactDate === undefined ? {} : { nextContactDate }),
    ...(comment === undefined ? {} : { comment }),
    ...(!fullRights
      ? {}
      : {
          ...(optionalText(draft.contractId) === undefined ? {} : { contractId: draft.contractId.trim() }),
          ...(optionalText(draft.organizationId) === undefined ? {} : { organizationId: draft.organizationId.trim() }),
          ...(optionalText(draft.finControllerEmployeeId) === undefined
            ? {}
            : { finControllerEmployeeId: draft.finControllerEmployeeId.trim() }),
          ...(draft.isInternal ? { isInternal: true } : {}),
          ...(draft.approvedByFinControl ? { approvedByFinControl: true } : {}),
          ...(draft.budgetControlEnabled ? { budgetControlEnabled: true } : {}),
        }),
  };
}
// END_CONTRACT: buildCreateProjectBody

export interface RfcCreateDraft {
  readonly name: string;
  readonly systemId: string;
  readonly description: string;
  readonly requiredDate: string;
}

export const EMPTY_RFC_DRAFT: RfcCreateDraft = Object.freeze({
  name: "",
  systemId: "",
  description: "",
  requiredDate: "",
});

export type RfcDraftValidation = ProjectDraftValidation;

export function validateRfcDraft(draft: RfcCreateDraft): RfcDraftValidation {
  if (draft.name.trim() === "") return { ok: false, message: "Укажите наименование RFC." };
  if (draft.name.trim().length > 150) return { ok: false, message: "Наименование RFC не должно превышать 150 символов." };
  if (draft.systemId.trim() === "") return { ok: false, message: "Выберите систему RFC." };
  if (draft.requiredDate !== "" && !/^\d{4}-\d{2}-\d{2}$/u.test(draft.requiredDate)) {
    return { ok: false, message: "Требуемая дата должна быть в формате ГГГГ-ММ-ДД." };
  }
  return { ok: true };
}

// START_CONTRACT: buildCreateRfcBody
/** Build createRfcBody from the project context and the permitted form fields only. */
export function buildCreateRfcBody(draft: RfcCreateDraft, project: ProjectRecord): CreateRfcBody {
  const requiredDate = optionalText(draft.requiredDate);
  return {
    clientId: project.clientId,
    projectId: project.id,
    systemId: draft.systemId.trim(),
    name: draft.name.trim(),
    description: draft.description.trim(),
    ...(requiredDate === undefined ? {} : { requiredDate }),
  };
}
// END_CONTRACT: buildCreateRfcBody

// ---------------------------------------------------------------------------
// Audit markers and idempotency
// ---------------------------------------------------------------------------

export const PROJECTS_AUDIT_MARKERS = Object.freeze({
  mountList: "[ProjectsWorkspace][ProjectsWorkspace][BLOCK_MOUNT_LIST]",
  commitStatus: "[ProjectsWorkspace][ProjectDetail][BLOCK_COMMIT_STATUS]",
} as const);

export type ProjectsAuditMarker = (typeof PROJECTS_AUDIT_MARKERS)[keyof typeof PROJECTS_AUDIT_MARKERS];

export type ProjectsAuditOutcome = "rendered" | "committed" | "rolled-back" | "denied";

/** Payload-free audit event: fixed marker plus a fixed outcome, never ids, names or values. */
export interface ProjectsAuditEvent {
  readonly marker: ProjectsAuditMarker;
  readonly outcome: ProjectsAuditOutcome;
}

let idempotencyCounter = 0;

// START_CONTRACT: createIdempotencyKey
/** Opaque key for one write attempt; no entity, user or payload data is embedded. */
export function createIdempotencyKey(scope: string): string {
  const randomUuid = globalThis.crypto?.randomUUID;
  if (typeof randomUuid === "function") {
    return `${scope}-${randomUuid.call(globalThis.crypto)}`;
  }
  idempotencyCounter += 1;
  return `${scope}-${Date.now().toString(36)}-${idempotencyCounter.toString(36)}`;
}
// END_CONTRACT: createIdempotencyKey
