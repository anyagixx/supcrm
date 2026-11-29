// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Provide the browser-safe service-desk view model for M-069: status vocabulary, link kinds,
//          queue filters/pagination, permission decisions, typed refusals, audit markers and query keys.
// SCOPE: Pure data and policy helpers only; no React, no transport, no fetch and no server import.
// DEPENDS: M-008 shell actor/permission helpers; M-024 canonical statuses and link kinds mirrored here.
// LINKS: docs/modules/M-069.xml; docs/verification/V-M-069.xml; apps/web/src/features/support-desk/index.test.tsx.
// INVARIANTS: Only the four canonical problem statuses and the three canonical link object kinds are accepted;
//             permissions fail closed through M-008 helpers; audit events contain a marker and outcome only.
// END_MODULE_CONTRACT

import { hasPermission, type ActorDto } from "@sup/web/shell";

// ---------------------------------------------------------------------------
// Canonical vocabularies (mirrors of M-024, never re-derived from the dump here)
// ---------------------------------------------------------------------------

export const PROBLEM_STATUS_OPTIONS = Object.freeze([
  { value: "Формализация", label: "Формализация" },
  { value: "ОжиданиеРешения", label: "Ожидание решения" },
  { value: "Устраняется", label: "Устраняется" },
  { value: "Решена", label: "Решена" },
] as const);

export type ProblemStatus = (typeof PROBLEM_STATUS_OPTIONS)[number]["value"];

export const PROBLEM_STATUS_NAMES: readonly ProblemStatus[] = Object.freeze(
  PROBLEM_STATUS_OPTIONS.map((option) => option.value),
);

const PROBLEM_STATUS_SET: ReadonlySet<string> = new Set(PROBLEM_STATUS_NAMES);

export function isProblemStatus(value: unknown): value is ProblemStatus {
  return typeof value === "string" && PROBLEM_STATUS_SET.has(value);
}

export function problemStatusLabel(status: ProblemStatus): string {
  return PROBLEM_STATUS_OPTIONS.find((option) => option.value === status)?.label ?? status;
}

export const PROBLEM_LINK_KINDS = Object.freeze(["source", "solution"] as const);
export type ProblemLinkKind = (typeof PROBLEM_LINK_KINDS)[number];

export const PROBLEM_LINK_OBJECT_OPTIONS = Object.freeze([
  { value: "task", label: "Задача" },
  { value: "rfc", label: "RFC" },
  { value: "project", label: "Проект" },
] as const);

export type ProblemLinkObjectKind = (typeof PROBLEM_LINK_OBJECT_OPTIONS)[number]["value"];

const PROBLEM_LINK_OBJECT_SET: ReadonlySet<string> = new Set(
  PROBLEM_LINK_OBJECT_OPTIONS.map((option) => option.value),
);

export function isProblemLinkObjectKind(value: unknown): value is ProblemLinkObjectKind {
  return typeof value === "string" && PROBLEM_LINK_OBJECT_SET.has(value);
}

export function linkObjectKindLabel(objectKind: ProblemLinkObjectKind): string {
  return PROBLEM_LINK_OBJECT_OPTIONS.find((option) => option.value === objectKind)?.label ?? objectKind;
}

export function problemLinkKindLabel(linkKind: ProblemLinkKind): string {
  return linkKind === "source" ? "Источник" : "Решение";
}

// ---------------------------------------------------------------------------
// Typed errors, refusals and audit
// ---------------------------------------------------------------------------

export const SERVICE_DESK_ERROR_CODES = Object.freeze({
  invalidInput: "SERVICEDESKWORKSPACE_INVALID_INPUT",
  policyViolation: "SERVICEDESKWORKSPACE_POLICY_VIOLATION",
} as const);

export type ServiceDeskErrorCode =
  (typeof SERVICE_DESK_ERROR_CODES)[keyof typeof SERVICE_DESK_ERROR_CODES];

export interface ServiceDeskRefusal {
  readonly code: ServiceDeskErrorCode;
  readonly message: string;
}

export const SERVICE_DESK_AUDIT_MARKERS = Object.freeze({
  mountQueue: "[ServiceDeskWorkspace][ServiceDeskWorkspace][BLOCK_MOUNT_QUEUE]",
  commitStatus: "[ServiceDeskWorkspace][ProblemDetail][BLOCK_COMMIT_STATUS]",
} as const);

export type ServiceDeskAuditMarker =
  (typeof SERVICE_DESK_AUDIT_MARKERS)[keyof typeof SERVICE_DESK_AUDIT_MARKERS];

export type ServiceDeskAuditOutcome = "mounted" | "committed" | "rolled-back";

/** Payload-free audit event: fixed marker/outcome pair only, never problem data. */
export interface ServiceDeskAuditEvent {
  readonly marker: ServiceDeskAuditMarker;
  readonly outcome: ServiceDeskAuditOutcome;
}

export const SERVICE_DESK_MESSAGES = Object.freeze({
  loadProblems: "Не удалось загрузить проблемы.",
  loadProblem: "Не удалось загрузить проблему.",
  createFailed: "Не удалось создать проблему.",
  statusFailed: "Сервер не подтвердил изменение статуса.",
  linkFailed: "Сервер не подтвердил изменение связи.",
  emptyQueue: "Проблемы не найдены.",
  emptyLinks: "Связь не установлена.",
  invalidVersion: "Не удалось определить версию проблемы. Обновите данные.",
  deniedRead: "У вашей учётной записи нет разрешения на просмотр проблем.",
  deniedCreate: "У вашей учётной записи нет разрешения на создание проблем.",
  deniedUpdate: "У вашей учётной записи нет разрешения на изменение проблем.",
  unauthenticated: "Войдите в систему, чтобы открыть сервис-деск.",
} as const);

export function refusalFor(
  permission: "read" | "create" | "update" | "unauthenticated",
): ServiceDeskRefusal {
  if (permission === "unauthenticated") {
    return {
      code: SERVICE_DESK_ERROR_CODES.invalidInput,
      message: SERVICE_DESK_MESSAGES.unauthenticated,
    };
  }
  if (permission === "read") {
    return {
      code: SERVICE_DESK_ERROR_CODES.policyViolation,
      message: SERVICE_DESK_MESSAGES.deniedRead,
    };
  }
  if (permission === "create") {
    return {
      code: SERVICE_DESK_ERROR_CODES.policyViolation,
      message: SERVICE_DESK_MESSAGES.deniedCreate,
    };
  }
  return {
    code: SERVICE_DESK_ERROR_CODES.policyViolation,
    message: SERVICE_DESK_MESSAGES.deniedUpdate,
  };
}

// ---------------------------------------------------------------------------
// Permission gates (M-008 owns permission vocabulary and actor validity)
// ---------------------------------------------------------------------------

export function isInternalActor(actor: ActorDto | null | undefined): actor is ActorDto {
  return actor?.kind === "internal";
}

/** M-024 grants read access to task:read or task:update. */
export function canReadProblems(actor: ActorDto | null | undefined): boolean {
  return hasPermission(actor, "task:read") || hasPermission(actor, "task:update");
}

/** M-024 create requires an internal actor with task:create. */
export function canCreateProblem(actor: ActorDto | null | undefined): boolean {
  return isInternalActor(actor) && hasPermission(actor, "task:create");
}

/** M-024 status and link writes require an internal actor with task:update. */
export function canUpdateProblem(actor: ActorDto | null | undefined): boolean {
  return isInternalActor(actor) && hasPermission(actor, "task:update");
}

// ---------------------------------------------------------------------------
// Queue filters and pagination (the M-065 list endpoint returns the caller scope)
// ---------------------------------------------------------------------------

export interface ServiceDeskQueueFilters {
  readonly status: ProblemStatus | "";
  readonly systemId: string;
  readonly clientId: string;
  readonly search: string;
  readonly page: number;
}

export const DEFAULT_SERVICE_DESK_PAGE_SIZE = 10;

export function createQueueFilters(
  overrides: Partial<ServiceDeskQueueFilters> = {},
): ServiceDeskQueueFilters {
  return {
    status: overrides.status ?? "",
    systemId: overrides.systemId ?? "",
    clientId: overrides.clientId ?? "",
    search: overrides.search ?? "",
    page: overrides.page ?? 1,
  };
}

export interface FilterableProblem {
  readonly number: string;
  readonly name: string;
  readonly status: ProblemStatus;
  readonly systemId: string;
  readonly clientId?: string | undefined;
}

export function filterProblems<TProblem extends FilterableProblem>(
  problems: readonly TProblem[],
  filters: ServiceDeskQueueFilters,
): readonly TProblem[] {
  const search = filters.search.trim().toLowerCase();
  return problems.filter((problem) => {
    if (filters.status !== "" && problem.status !== filters.status) return false;
    if (filters.systemId !== "" && problem.systemId !== filters.systemId) return false;
    if (filters.clientId !== "" && (problem.clientId ?? "") !== filters.clientId) return false;
    if (search.length > 0 && !`${problem.number} ${problem.name}`.toLowerCase().includes(search)) {
      return false;
    }
    return true;
  });
}

export interface ProblemPage<TProblem> {
  readonly rows: readonly TProblem[];
  readonly total: number;
  readonly page: number;
  readonly pageSize: number;
  readonly pageCount: number;
}

export function paginateProblems<TProblem>(
  items: readonly TProblem[],
  page: number,
  pageSize: number,
): ProblemPage<TProblem> {
  const safeSize = Math.max(1, Math.trunc(pageSize));
  const total = items.length;
  const pageCount = Math.max(1, Math.ceil(total / safeSize));
  const safePage = Math.min(Math.max(1, Math.trunc(page)), pageCount);
  const start = (safePage - 1) * safeSize;
  return {
    rows: items.slice(start, start + safeSize),
    total,
    page: safePage,
    pageSize: safeSize,
    pageCount,
  };
}

export function collectSystemIds(
  problems: readonly { readonly systemId: string }[],
): readonly string[] {
  return Object.freeze(
    [...new Set(problems.map((problem) => problem.systemId))]
      .filter((value) => value.length > 0)
      .sort((left, right) => left.localeCompare(right, "ru")),
  );
}

export function collectClientIds(
  problems: readonly { readonly clientId?: string | undefined }[],
): readonly string[] {
  return Object.freeze(
    [...new Set(problems.map((problem) => problem.clientId ?? ""))]
      .filter((value) => value.length > 0)
      .sort((left, right) => left.localeCompare(right, "ru")),
  );
}

// ---------------------------------------------------------------------------
// Formatting
// ---------------------------------------------------------------------------

const DATE_TIME_FORMATTER = new Intl.DateTimeFormat("ru-RU", {
  dateStyle: "short",
  timeStyle: "short",
  timeZone: "UTC",
});

export function formatDateTime(value: string | null | undefined): string {
  if (typeof value !== "string" || value.trim().length === 0) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return DATE_TIME_FORMATTER.format(date);
}

export function displayOrDash(value: string | null | undefined): string {
  return typeof value === "string" && value.trim().length > 0 ? value : "—";
}

// ---------------------------------------------------------------------------
// Query keys and idempotency
// ---------------------------------------------------------------------------

export const SERVICE_DESK_QUERY_ROOT = ["service-desk"] as const;
export const SERVICE_DESK_PROBLEMS_QUERY_KEY = ["service-desk", "problems"] as const;

export function problemQueryKey(problemId: string): readonly ["service-desk", "problem", string] {
  return ["service-desk", "problem", problemId] as const;
}

let idempotencyCounter = 0;

/** One key per committed command; tests inject a deterministic factory instead. */
export function createDefaultIdempotencyKey(): string {
  const cryptoApi = globalThis.crypto;
  if (cryptoApi && typeof cryptoApi.randomUUID === "function") return cryptoApi.randomUUID();
  idempotencyCounter += 1;
  return `service-desk-${Date.now()}-${idempotencyCounter}`;
}
