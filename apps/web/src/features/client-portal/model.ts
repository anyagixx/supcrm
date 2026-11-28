// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Provide the M-052 client workspace scope resolver, deep-link routes, client-safe projections, journal columns and task-creation validation.
// SCOPE: Employer/client-employee scope resolution with typed refusals, client-only DTO projections, display guards, route state and pure helpers.
// DEPENDS: The M-008 shell public actor DTO and permission gate only; no server, database or transport import lives in this file.
// LINKS: docs/modules/M-052.xml; docs/verification/V-M-052.xml; apps/web/src/features/client-portal/index.test.tsx.
// INVARIANTS: Scope comes only from the authenticated client actor, its employer claim and the permitted client employee; projections drop every
//             field outside the approved client surface; filters are display guards, never authorization; IDs and personal data never enter audit events.
// END_MODULE_CONTRACT

import { hasPermission, parseActorDto, type ActorDto } from "@sup/web/shell";

// ---------------------------------------------------------------------------
// Error vocabulary (the two canonical M-052 codes only)
// ---------------------------------------------------------------------------

export const CLIENT_PORTAL_ERROR_CODES = Object.freeze({
  INVALID_INPUT: "CLIENTPORTAL_INVALID_INPUT",
  POLICY_VIOLATION: "CLIENTPORTAL_POLICY_VIOLATION",
} as const);

export type ClientPortalErrorCode = (typeof CLIENT_PORTAL_ERROR_CODES)[keyof typeof CLIENT_PORTAL_ERROR_CODES];

export type ClientScopeFailureReason =
  | "unauthenticated"
  | "invalid-actor"
  | "not-client"
  | "missing-permission"
  | "missing-employer"
  | "ambiguous-employer"
  | "invalid-employer-claims"
  | "employer-mismatch"
  | "missing-client-employee";

export interface ClientPortalScope {
  /** The client counterparty (Контрагент) that owns every visible row. */
  readonly employerId: string;
  /** The permitted СотрудникиКлиента record used for author/initiator defaults. */
  readonly clientEmployeeId: string;
  /** Server-gated convenience flag; true only with the explicit M-003 task:create permission. */
  readonly canCreateTask: boolean;
}

export interface ClientScopeInput {
  readonly actor: ActorDto | null | undefined;
  readonly clientEmployeeId?: string | null | undefined;
  /** Optional server-issued employer claim set; more than one permitted employer is ambiguous and refused. */
  readonly employerIds?: readonly string[] | null | undefined;
}

export type ClientScopeResolution =
  | { readonly ok: true; readonly scope: ClientPortalScope }
  | { readonly ok: false; readonly code: ClientPortalErrorCode; readonly reason: ClientScopeFailureReason };

const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/u;

export function isBoundedId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length >= 1 &&
    value.length <= 256 &&
    value === value.trim() &&
    !CONTROL_CHARACTERS.test(value)
  );
}

// START_BLOCK_SCOPE_CLIENT
// START_CONTRACT: resolveClientPortalScope
// [ClientPortal][PortalViewModel][BLOCK_SCOPE_CLIENT]
/**
 * Derive the client workspace scope from the authenticated actor. The employer is exactly the
 * authenticated client's employer; a conflicting or multi-valued employer claim is refused instead
 * of guessed. The permitted client employee is required for author/initiator defaults.
 */
export function resolveClientPortalScope(input: ClientScopeInput): ClientScopeResolution {
  if (!input.actor) {
    return { ok: false, code: CLIENT_PORTAL_ERROR_CODES.POLICY_VIOLATION, reason: "unauthenticated" };
  }
  const parsed = parseActorDto(input.actor);
  if (!parsed.ok) {
    return { ok: false, code: CLIENT_PORTAL_ERROR_CODES.INVALID_INPUT, reason: "invalid-actor" };
  }
  const actor = parsed.value;
  if (actor.kind !== "client") {
    return { ok: false, code: CLIENT_PORTAL_ERROR_CODES.POLICY_VIOLATION, reason: "not-client" };
  }
  if (!hasPermission(actor, "project:read") || !hasPermission(actor, "task:read")) {
    return { ok: false, code: CLIENT_PORTAL_ERROR_CODES.POLICY_VIOLATION, reason: "missing-permission" };
  }

  const employerClaim = input.employerIds;
  if (employerClaim !== undefined && employerClaim !== null) {
    if (!Array.isArray(employerClaim) || employerClaim.length === 0) {
      return { ok: false, code: CLIENT_PORTAL_ERROR_CODES.INVALID_INPUT, reason: "missing-employer" };
    }
    if (!employerClaim.every(isBoundedId) || new Set(employerClaim).size !== employerClaim.length) {
      return { ok: false, code: CLIENT_PORTAL_ERROR_CODES.INVALID_INPUT, reason: "invalid-employer-claims" };
    }
    if (employerClaim.length > 1) {
      return { ok: false, code: CLIENT_PORTAL_ERROR_CODES.INVALID_INPUT, reason: "ambiguous-employer" };
    }
    if (employerClaim[0] !== actor.employerId) {
      return { ok: false, code: CLIENT_PORTAL_ERROR_CODES.POLICY_VIOLATION, reason: "employer-mismatch" };
    }
  }

  if (!isBoundedId(input.clientEmployeeId)) {
    return { ok: false, code: CLIENT_PORTAL_ERROR_CODES.INVALID_INPUT, reason: "missing-client-employee" };
  }

  return {
    ok: true,
    scope: Object.freeze({
      employerId: actor.employerId,
      clientEmployeeId: input.clientEmployeeId,
      canCreateTask: hasPermission(actor, "task:create"),
    }),
  };
}
// END_CONTRACT: resolveClientPortalScope
// END_BLOCK_SCOPE_CLIENT

export function isRowInScope(scope: ClientPortalScope, row: { readonly employerId: string } | null | undefined): boolean {
  return Boolean(row && row.employerId === scope.employerId);
}

// ---------------------------------------------------------------------------
// Deep-link routes: #/client/<workspace>[/<entity id>|/new]
// ---------------------------------------------------------------------------

export const CLIENT_PORTAL_WORKSPACES = Object.freeze([
  Object.freeze({ id: "projects", label: "Проекты" }),
  Object.freeze({ id: "rfcs", label: "RFC" }),
  Object.freeze({ id: "problems", label: "Проблемы" }),
  Object.freeze({ id: "luvr", label: "ЛУВРы" }),
  Object.freeze({ id: "tasks", label: "Задачи" }),
] as const);

export type ClientPortalWorkspace = (typeof CLIENT_PORTAL_WORKSPACES)[number]["id"];

export interface ClientPortalRoute {
  readonly workspace: ClientPortalWorkspace;
  /** Selected master row for the four entity workspaces; null on the master view. */
  readonly entityId: string | null;
  /** True for the client task creation form. */
  readonly creating: boolean;
}

export const DEFAULT_CLIENT_PORTAL_ROUTE: ClientPortalRoute = Object.freeze({
  workspace: "projects",
  entityId: null,
  creating: false,
});

const WORKSPACE_SET: ReadonlySet<string> = new Set(CLIENT_PORTAL_WORKSPACES.map((workspace) => workspace.id));

export function isClientPortalWorkspace(value: unknown): value is ClientPortalWorkspace {
  return typeof value === "string" && WORKSPACE_SET.has(value);
}

// START_CONTRACT: parseClientPortalRoute
/** Parse only known client routes; malformed hashes fall back to the master project list without echoing the input. */
export function parseClientPortalRoute(hash: unknown): ClientPortalRoute {
  if (typeof hash !== "string" || hash.length === 0 || hash.length > 2_048) return DEFAULT_CLIENT_PORTAL_ROUTE;
  const pathOnly = hash.split("?", 1)[0] ?? "";
  const cleaned = pathOnly.replace(/^#?\/?/u, "").replace(/\/+$/u, "");
  if (cleaned.length === 0) return DEFAULT_CLIENT_PORTAL_ROUTE;
  const parts = cleaned.split("/");
  if (parts[0] !== "client") return DEFAULT_CLIENT_PORTAL_ROUTE;
  const workspace = parts[1];
  if (!isClientPortalWorkspace(workspace)) return DEFAULT_CLIENT_PORTAL_ROUTE;
  if (workspace === "tasks") {
    if (parts.length > 3) return DEFAULT_CLIENT_PORTAL_ROUTE;
    return Object.freeze({ workspace, entityId: null, creating: parts[2] === "new" });
  }
  if (parts.length > 3) return DEFAULT_CLIENT_PORTAL_ROUTE;
  const encoded = parts[2];
  if (encoded === undefined) return Object.freeze({ workspace, entityId: null, creating: false });
  let entityId: string;
  try {
    entityId = decodeURIComponent(encoded);
  } catch {
    return DEFAULT_CLIENT_PORTAL_ROUTE;
  }
  if (!isBoundedId(entityId) || entityId.includes("/")) return DEFAULT_CLIENT_PORTAL_ROUTE;
  return Object.freeze({ workspace, entityId, creating: false });
}
// END_CONTRACT: parseClientPortalRoute

// START_CONTRACT: clientPortalHash
/** Build the canonical deep link for a client route. */
export function clientPortalHash(route: ClientPortalRoute): string {
  const base = `#/client/${route.workspace}`;
  if (route.workspace === "tasks") return route.creating ? `${base}/new` : base;
  return route.entityId ? `${base}/${encodeURIComponent(route.entityId)}` : base;
}
// END_CONTRACT: clientPortalHash

export function sameClientPortalRoute(left: ClientPortalRoute, right: ClientPortalRoute): boolean {
  return (
    left.workspace === right.workspace &&
    left.entityId === right.entityId &&
    left.creating === right.creating
  );
}

export function clientWorkspaceLabel(workspace: ClientPortalWorkspace): string {
  return CLIENT_PORTAL_WORKSPACES.find((candidate) => candidate.id === workspace)?.label ?? "Проекты";
}

// ---------------------------------------------------------------------------
// Canonical task statuses (mirrored M-022 dictionary; no server import)
// ---------------------------------------------------------------------------

export const CLIENT_TASK_STATUS_NAMES = Object.freeze([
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

export type ClientTaskStatus = (typeof CLIENT_TASK_STATUS_NAMES)[number];

export const CLIENT_TASK_STATUS_LABELS: Readonly<Record<ClientTaskStatus, string>> = Object.freeze({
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

const TASK_STATUS_SET: ReadonlySet<string> = new Set(CLIENT_TASK_STATUS_NAMES);

export function isClientTaskStatus(value: unknown): value is ClientTaskStatus {
  return typeof value === "string" && TASK_STATUS_SET.has(value);
}

// ---------------------------------------------------------------------------
// Client-safe view models (one projection per entity, exact client fields only)
// ---------------------------------------------------------------------------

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
  /** Выставлено: the only monetary value the client workspace displays. */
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

const MAX_TEXT = 50_000;
const DECIMAL_PATTERN = /^-?\d+(?:\.\d{1,6})?$/u;
const DATE_PREFIX_PATTERN = /^(\d{4})-(\d{2})-(\d{2})/u;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readText(value: unknown, maximum = MAX_TEXT): string | null {
  if (typeof value !== "string" || value.length === 0 || value.length > maximum) return null;
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value)) return null;
  return value;
}

function readOptionalText(value: unknown, maximum = MAX_TEXT): string | null {
  if (value === null || value === undefined) return null;
  return readText(value, maximum);
}

function readDate(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 40) return null;
  return DATE_PREFIX_PATTERN.test(value) ? value : null;
}

function readDecimal(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 32 || !DECIMAL_PATTERN.test(value)) return null;
  return value;
}

function readId(value: unknown): string | null {
  return isBoundedId(value) ? value : null;
}

function readBase(candidate: Record<string, unknown>): ClientScopedRow | null {
  const id = readId(candidate.id);
  const employerId = readId(candidate.employerId);
  return id && employerId ? { id, employerId } : null;
}

// START_CONTRACT: projectClientProject
/** Rebuild a project master row from an untrusted payload; budget, team and financial fields can never cross this boundary. */
export function projectClientProject(input: unknown): ClientProjectRow | null {
  if (!isRecord(input)) return null;
  const base = readBase(input);
  const name = readText(input.name, 512);
  const statusLabel = readText(input.statusLabel, 128);
  if (!base || !name || !statusLabel) return null;
  return Object.freeze({
    ...base,
    name,
    responsibleName: readOptionalText(input.responsibleName, 256),
    statusLabel,
    contractLabel: readOptionalText(input.contractLabel, 256),
  });
}
// END_CONTRACT: projectClientProject

// START_CONTRACT: projectClientProjectDetail
/** Detail projection: list fields plus the authored client-form fields only (no budget, team or financial data). */
export function projectClientProjectDetail(input: unknown): ClientProjectDetail | null {
  const base = projectClientProject(input);
  if (!base || !isRecord(input)) return null;
  const number = readText(input.number, 64);
  if (!number) return null;
  return Object.freeze({
    ...base,
    number,
    date: readDate(input.date),
    initiatorName: readOptionalText(input.initiatorName, 256),
    description: readOptionalText(input.description),
    actualMinutes: readDecimal(input.actualMinutes),
    authorName: readOptionalText(input.authorName, 256),
  });
}
// END_CONTRACT: projectClientProjectDetail

// START_CONTRACT: projectClientRfc
/** RFC master row projection; hours, budget and internal fields are never part of the client RFC surface. */
export function projectClientRfc(input: unknown): ClientRfcRow | null {
  if (!isRecord(input)) return null;
  const base = readBase(input);
  const number = readText(input.number, 64);
  const name = readText(input.name, 512);
  const statusLabel = readText(input.statusLabel, 128);
  if (!base || !number || !name || !statusLabel) return null;
  return Object.freeze({ ...base, number, date: readDate(input.date), statusLabel, name });
}
// END_CONTRACT: projectClientRfc

// START_CONTRACT: projectClientRfcDetail
export function projectClientRfcDetail(input: unknown): ClientRfcDetail | null {
  const base = projectClientRfc(input);
  if (!base || !isRecord(input)) return null;
  return Object.freeze({
    ...base,
    description: readOptionalText(input.description),
    projectName: readOptionalText(input.projectName, 512),
    initiatorName: readOptionalText(input.initiatorName, 256),
    responsibleName: readOptionalText(input.responsibleName, 256),
    systemName: readOptionalText(input.systemName, 256),
    requiredDate: readDate(input.requiredDate),
  });
}
// END_CONTRACT: projectClientRfcDetail

// START_CONTRACT: projectClientProblem
/** Problem projection across the exact client workspace columns; no internal severity or curator fields are invented. */
export function projectClientProblem(input: unknown): ClientProblemRow | null {
  if (!isRecord(input)) return null;
  const base = readBase(input);
  const number = readText(input.number, 64);
  const name = readText(input.name, 512);
  const statusLabel = readText(input.statusLabel, 128);
  if (!base || !number || !name || !statusLabel) return null;
  return Object.freeze({
    ...base,
    number,
    date: readDate(input.date),
    name,
    systemName: readOptionalText(input.systemName, 256),
    responsibleName: readOptionalText(input.responsibleName, 256),
    statusLabel,
    description: readOptionalText(input.description),
    solutionDescription: readOptionalText(input.solutionDescription),
    classLabel: readOptionalText(input.classLabel, 256),
    comment: readOptionalText(input.comment),
  });
}
// END_CONTRACT: projectClientProblem

// START_CONTRACT: projectClientLuvr
/**
 * LUVr projection with the six authored client columns. Only Выставлено is a visible amount;
 * earned values, rates, ledger and cloud-cost fields are dropped even when the transport over-returns them.
 */
export function projectClientLuvr(input: unknown): ClientLuvrRow | null {
  if (!isRecord(input)) return null;
  const base = readBase(input);
  const number = readText(input.number, 64);
  const statusLabel = readText(input.statusLabel, 128);
  if (!base || !number || !statusLabel) return null;
  return Object.freeze({
    ...base,
    number,
    date: readDate(input.date),
    statusLabel,
    acceptancePeriodStart: readDate(input.acceptancePeriodStart),
    acceptancePeriodEnd: readDate(input.acceptancePeriodEnd),
    invoicedAmount: readDecimal(input.invoicedAmount),
  });
}
// END_CONTRACT: projectClientLuvr

// START_CONTRACT: projectClientTaskRow
/** Client journal row: exactly the five canonical journal fields (plus the internal scope guard id). */
export function projectClientTaskRow(input: unknown): ClientTaskRow | null {
  if (!isRecord(input)) return null;
  const base = readBase(input);
  const number = readText(input.number, 64);
  const name = readText(input.name, 512);
  const clientTimeMinutes = readDecimal(input.clientTimeMinutes);
  if (!base || !number || !name || clientTimeMinutes === null || !isClientTaskStatus(input.status)) return null;
  return Object.freeze({
    ...base,
    number,
    name,
    clientTimeMinutes,
    initiatorName: readOptionalText(input.initiatorName, 256),
    status: input.status,
  });
}
// END_CONTRACT: projectClientTaskRow

// START_CONTRACT: projectClientComment
/** Client comment projection: only the client stream is accepted; internal-stream records are dropped entirely. */
export function projectClientComment(input: unknown): ClientComment | null {
  if (!isRecord(input)) return null;
  const base = readBase(input);
  const authorLabel = readText(input.authorLabel, 256);
  const body = readText(input.body);
  if (!base || !authorLabel || !body || input.stream !== "client") return null;
  return Object.freeze({ ...base, authorLabel, body, createdAt: readDate(input.createdAt) });
}
// END_CONTRACT: projectClientComment

// START_CONTRACT: projectVisibleRows
/**
 * Display guard over a server payload: project every row, drop malformed rows and drop rows whose
 * server-provided employer differs from the authenticated scope. This is a presentation guard only;
 * the server remains authoritative for row authorization.
 */
export function projectVisibleRows<T extends { readonly employerId: string }>(
  scope: ClientPortalScope,
  payload: readonly unknown[] | null | undefined,
  projector: (input: unknown) => T | null,
): readonly T[] {
  if (!Array.isArray(payload)) return Object.freeze([]);
  const visible: T[] = [];
  for (const entry of payload) {
    const projected = projector(entry);
    if (projected && projected.employerId === scope.employerId) visible.push(projected);
  }
  return Object.freeze(visible);
}
// END_CONTRACT: projectVisibleRows

// START_CONTRACT: projectVisibleComments
export function projectVisibleComments(
  scope: ClientPortalScope,
  payload: readonly unknown[] | null | undefined,
): readonly ClientComment[] {
  return projectVisibleRows(scope, payload, projectClientComment);
}
// END_CONTRACT: projectVisibleComments

// ---------------------------------------------------------------------------
// Task creation options, validation and request building
// ---------------------------------------------------------------------------

export type ClientTaskOptionsState =
  | { readonly kind: "ok"; readonly options: ClientTaskCreationOptions }
  | { readonly kind: "forbidden" };

// START_CONTRACT: projectClientTaskOptions
/**
 * Validate server-supplied creation defaults and require them to echo the resolved scope. A mismatch
 * is a typed forbidden state; no default, system label or employee id is rendered in that case.
 */
export function projectClientTaskOptions(scope: ClientPortalScope, input: unknown): ClientTaskOptionsState {
  if (!isRecord(input)) return { kind: "forbidden" };
  const employerId = readId(input.employerId);
  const clientEmployeeId = readId(input.clientEmployeeId);
  const authorId = readId(input.authorId);
  const initiatorId = readId(input.initiatorId);
  if (
    !employerId ||
    !clientEmployeeId ||
    !authorId ||
    !initiatorId ||
    employerId !== scope.employerId ||
    clientEmployeeId !== scope.clientEmployeeId ||
    authorId !== scope.clientEmployeeId ||
    initiatorId !== scope.clientEmployeeId ||
    !isClientTaskStatus(input.defaultStatus) ||
    !Array.isArray(input.systems) ||
    input.systems.length > 200
  ) {
    return { kind: "forbidden" };
  }
  const systems: ClientTaskSystemOption[] = [];
  for (const entry of input.systems) {
    if (!isRecord(entry)) return { kind: "forbidden" };
    const id = readId(entry.id);
    const label = readText(entry.label, 256);
    const projectId = entry.projectId === null || entry.projectId === undefined ? null : readId(entry.projectId);
    if (!id || !label) return { kind: "forbidden" };
    if (entry.projectId !== null && entry.projectId !== undefined && !projectId) return { kind: "forbidden" };
    systems.push(
      Object.freeze({
        id,
        label,
        projectId,
        projectLabel: readOptionalText(entry.projectLabel, 512),
      }),
    );
  }
  if (new Set(systems.map((system) => system.id)).size !== systems.length) {
    return { kind: "forbidden" };
  }
  return {
    kind: "ok",
    options: Object.freeze({
      employerId,
      clientEmployeeId,
      authorId,
      initiatorId,
      defaultStatus: input.defaultStatus,
      systems: Object.freeze(systems),
    }),
  };
}
// END_CONTRACT: projectClientTaskOptions

export const CLIENT_TASK_NAME_MAX = 100;
export const CLIENT_TASK_SOURCE_LINK_MAX = 200;
export const CLIENT_TASK_DESCRIPTION_MAX = 50_000;

export interface ClientTaskDraft {
  readonly name: string;
  readonly description: string;
  readonly requiredDate: string;
  readonly sourceLink: string;
  readonly systemId: string;
}

export interface ClientTaskDraftErrors {
  readonly name?: string;
  readonly description?: string;
  readonly requiredDate?: string;
  readonly sourceLink?: string;
  readonly systemId?: string;
}

export const EMPTY_CLIENT_TASK_DRAFT: ClientTaskDraft = Object.freeze({
  name: "",
  description: "",
  requiredDate: "",
  sourceLink: "",
  systemId: "",
});

function isValidIsoDate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

// START_CONTRACT: validateClientTaskDraft
/** Validate only the client-permitted task fields; messages are actionable and field-scoped. */
export function validateClientTaskDraft(
  draft: ClientTaskDraft,
  systems: readonly ClientTaskSystemOption[],
): ClientTaskDraftErrors {
  const errors: { name?: string; description?: string; requiredDate?: string; sourceLink?: string; systemId?: string } = {};
  const name = draft.name.trim();
  if (name.length === 0) errors.name = "Укажите краткое описание задачи.";
  else if (name.length > CLIENT_TASK_NAME_MAX) errors.name = `Краткое описание не должно превышать ${CLIENT_TASK_NAME_MAX} символов.`;
  if (draft.description.trim().length > CLIENT_TASK_DESCRIPTION_MAX) {
    errors.description = "Описание проблемы слишком длинное.";
  }
  if (draft.requiredDate.trim().length > 0 && !isValidIsoDate(draft.requiredDate.trim())) {
    errors.requiredDate = "Укажите корректную требуемую дату.";
  }
  if (draft.sourceLink.trim().length > CLIENT_TASK_SOURCE_LINK_MAX) {
    errors.sourceLink = `Ссылка на источник не должна превышать ${CLIENT_TASK_SOURCE_LINK_MAX} символов.`;
  }
  if (draft.systemId.length > 0 && !systems.some((system) => system.id === draft.systemId)) {
    errors.systemId = "Выберите систему из доступного списка.";
  }
  return Object.freeze(errors);
}
// END_CONTRACT: validateClientTaskDraft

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

/** Exact serialized request surface; no internal, billing, payroll or executor field may be added. */
export const CLIENT_TASK_REQUEST_FIELDS = Object.freeze([
  "employerId",
  "clientEmployeeId",
  "authorId",
  "initiatorId",
  "systemId",
  "projectId",
  "name",
  "description",
  "requiredDate",
  "sourceLink",
] as const);

// START_CONTRACT: buildClientTaskRequest
/**
 * Build the creation command from the resolved scope and server-provided defaults. Employer,
 * client employee, author and initiator can never be supplied by the form; the project is derived
 * from the selected server-issued system option.
 */
export function buildClientTaskRequest(
  scope: ClientPortalScope,
  options: ClientTaskCreationOptions,
  draft: ClientTaskDraft,
  systems: readonly ClientTaskSystemOption[] = options.systems,
): ClientTaskCreateInput {
  const selected = draft.systemId.length > 0 ? systems.find((system) => system.id === draft.systemId) : undefined;
  const requiredDate = draft.requiredDate.trim();
  const sourceLink = draft.sourceLink.trim();
  return Object.freeze({
    employerId: scope.employerId,
    clientEmployeeId: scope.clientEmployeeId,
    authorId: options.authorId,
    initiatorId: options.initiatorId,
    systemId: selected?.id ?? null,
    projectId: selected?.projectId ?? null,
    name: draft.name.trim(),
    description: draft.description.trim(),
    requiredDate: requiredDate.length > 0 ? requiredDate : null,
    sourceLink: sourceLink.length > 0 ? sourceLink : null,
  });
}
// END_CONTRACT: buildClientTaskRequest

export function defaultTaskSystemId(options: ClientTaskCreationOptions): string {
  return options.systems.length === 1 ? (options.systems[0]?.id ?? "") : "";
}

// ---------------------------------------------------------------------------
// Formatting and table column catalogues (authored client workspace order)
// ---------------------------------------------------------------------------

const EMPTY_CELL = "—";

export function formatDate(value: string | null | undefined): string {
  if (!value) return EMPTY_CELL;
  const match = DATE_PREFIX_PATTERN.exec(value);
  return match ? `${match[3]}.${match[2]}.${match[1]}` : EMPTY_CELL;
}

function groupDigits(integer: string): string {
  return integer.replace(/\B(?=(\d{3})+(?!\d))/gu, "\u00A0");
}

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

// START_CONTRACT: formatDecimal
/** Exact display formatting: non-breaking thousands, comma decimals, authored zero rule. */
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

export function formatMinutes(value: string | null | undefined): string {
  return formatDecimal(value ?? null, 0);
}

export function formatAmount(value: string | null | undefined): string {
  return formatDecimal(value ?? null, 2);
}

function textCell(value: string | null | undefined): string {
  return typeof value === "string" && value.length > 0 ? value : EMPTY_CELL;
}

export interface ClientTableColumn<T> {
  readonly id: string;
  readonly label: string;
  readonly align?: "start" | "end";
  readonly isLink?: boolean;
  readonly format: (row: T) => string;
}

export const CLIENT_PROJECT_COLUMNS: readonly ClientTableColumn<ClientProjectRow>[] = Object.freeze([
  Object.freeze({ id: "name", label: "Наименование", isLink: true, format: (row: ClientProjectRow) => textCell(row.name) }),
  Object.freeze({ id: "responsibleName", label: "Ответственный", format: (row: ClientProjectRow) => textCell(row.responsibleName) }),
  Object.freeze({ id: "statusLabel", label: "Статус", format: (row: ClientProjectRow) => textCell(row.statusLabel) }),
  Object.freeze({ id: "contractLabel", label: "Договор", format: (row: ClientProjectRow) => textCell(row.contractLabel) }),
]);

export const CLIENT_RFC_COLUMNS: readonly ClientTableColumn<ClientRfcRow>[] = Object.freeze([
  Object.freeze({ id: "name", label: "Наименование", isLink: true, format: (row: ClientRfcRow) => textCell(row.name) }),
  Object.freeze({ id: "statusLabel", label: "Статус", format: (row: ClientRfcRow) => textCell(row.statusLabel) }),
  Object.freeze({ id: "date", label: "Дата", format: (row: ClientRfcRow) => formatDate(row.date) }),
  Object.freeze({ id: "number", label: "Номер", format: (row: ClientRfcRow) => textCell(row.number) }),
]);

export const CLIENT_PROBLEM_COLUMNS: readonly ClientTableColumn<ClientProblemRow>[] = Object.freeze([
  Object.freeze({ id: "date", label: "Дата", format: (row: ClientProblemRow) => formatDate(row.date) }),
  Object.freeze({ id: "number", label: "Номер", format: (row: ClientProblemRow) => textCell(row.number) }),
  Object.freeze({ id: "name", label: "Наименование", isLink: true, format: (row: ClientProblemRow) => textCell(row.name) }),
  Object.freeze({ id: "systemName", label: "Система", format: (row: ClientProblemRow) => textCell(row.systemName) }),
  Object.freeze({ id: "responsibleName", label: "Ответственный", format: (row: ClientProblemRow) => textCell(row.responsibleName) }),
  Object.freeze({ id: "statusLabel", label: "Статус", format: (row: ClientProblemRow) => textCell(row.statusLabel) }),
  Object.freeze({ id: "description", label: "ОписаниеПроблемы", format: (row: ClientProblemRow) => textCell(row.description) }),
  Object.freeze({ id: "solutionDescription", label: "ОписаниеРешенияПроблемы", format: (row: ClientProblemRow) => textCell(row.solutionDescription) }),
  Object.freeze({ id: "classLabel", label: "КлассПроблемы", format: (row: ClientProblemRow) => textCell(row.classLabel) }),
  Object.freeze({ id: "comment", label: "Комментарий", format: (row: ClientProblemRow) => textCell(row.comment) }),
]);

export const CLIENT_LUVR_COLUMNS: readonly ClientTableColumn<ClientLuvrRow>[] = Object.freeze([
  Object.freeze({ id: "acceptancePeriodStart", label: "Период приёмки (начало)", format: (row: ClientLuvrRow) => formatDate(row.acceptancePeriodStart) }),
  Object.freeze({ id: "acceptancePeriodEnd", label: "Период приёмки (конец)", format: (row: ClientLuvrRow) => formatDate(row.acceptancePeriodEnd) }),
  Object.freeze({ id: "number", label: "Номер", isLink: true, format: (row: ClientLuvrRow) => textCell(row.number) }),
  Object.freeze({ id: "date", label: "Дата", format: (row: ClientLuvrRow) => formatDate(row.date) }),
  Object.freeze({ id: "statusLabel", label: "Статус", format: (row: ClientLuvrRow) => textCell(row.statusLabel) }),
  Object.freeze({ id: "invoicedAmount", label: "Сумма", align: "end", format: (row: ClientLuvrRow) => formatAmount(row.invoicedAmount) }),
]);

/** The client journal's five canonical columns, in authored order (ЗадачиКлиента.ФормаРабочийСтол). */
export const CLIENT_TASK_COLUMNS: readonly ClientTableColumn<ClientTaskRow>[] = Object.freeze([
  Object.freeze({ id: "number", label: "Номер", format: (row: ClientTaskRow) => textCell(row.number) }),
  Object.freeze({ id: "clientTimeMinutes", label: "Клиентское время", align: "end", format: (row: ClientTaskRow) => formatMinutes(row.clientTimeMinutes) }),
  Object.freeze({ id: "name", label: "Краткое описание", format: (row: ClientTaskRow) => textCell(row.name) }),
  Object.freeze({ id: "initiatorName", label: "Инициатор", format: (row: ClientTaskRow) => textCell(row.initiatorName) }),
  Object.freeze({ id: "status", label: "Статус", format: (row: ClientTaskRow) => CLIENT_TASK_STATUS_LABELS[row.status] }),
]);

export const CLIENT_TASK_JOURNAL_TITLE = "Задачи";
export const CLIENT_TASK_PAGE_SIZE = 20;

// ---------------------------------------------------------------------------
// Audit markers (fixed marker/outcome pairs only; no IDs, names or payloads)
// ---------------------------------------------------------------------------

export const CLIENT_PORTAL_AUDIT_MARKERS = Object.freeze({
  scope: "[ClientPortal][PortalViewModel][BLOCK_SCOPE_CLIENT]",
  renderComments: "[ClientPortal][ClientCommentView][BLOCK_RENDER_VISIBLE_COMMENTS]",
} as const);

export type ClientPortalAuditMarker = (typeof CLIENT_PORTAL_AUDIT_MARKERS)[keyof typeof CLIENT_PORTAL_AUDIT_MARKERS];

export type ClientPortalAuditOutcome = "resolved" | "refused" | "rendered" | "empty";

export interface ClientPortalAuditEvent {
  readonly marker: ClientPortalAuditMarker;
  readonly outcome: ClientPortalAuditOutcome;
}

export const CLIENT_SCOPE_FAILURE_TEXT: Readonly<Record<ClientScopeFailureReason, string>> = Object.freeze({
  unauthenticated: "Войдите в систему, чтобы открыть кабинет клиента.",
  "invalid-actor": "Не удалось подтвердить данные сеанса. Обновите страницу или войдите повторно.",
  "not-client": "Кабинет клиента доступен только клиентским учётным записям.",
  "missing-permission": "У вашей учётной записи нет разрешения на просмотр проектов и задач.",
  "missing-employer": "Не удалось определить организацию клиента. Обратитесь к администратору.",
  "ambiguous-employer": "Для учётной записи указано несколько организаций. Обратитесь к администратору.",
  "invalid-employer-claims": "Данные об организации клиента некорректны. Обратитесь к администратору.",
  "employer-mismatch": "Организация в сеансе не совпадает с разрешённой областью. Войдите повторно.",
  "missing-client-employee": "Не удалось определить сотрудника клиента для создания задач. Обратитесь к администратору.",
});
