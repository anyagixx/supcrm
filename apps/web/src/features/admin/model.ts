// START_CONTRACT: Admin view models and policy helpers
/**
 * Browser-safe presentation helpers for M-071. They contain no transport, server or
 * persistence import; the injected `AdminApi` stays the only data source. Helpers are pure so
 * the panels and the tests agree on labels, derivation grouping and idempotency semantics.
 */
import { QueryClient } from "@tanstack/react-query";
import { hasPermission, type ActorDto, type IdentityPermission } from "@sup/web/shell";
import {
  ADMIN_AUDIT_ACTIONS,
  ADMIN_AUDIT_MAX_LIMIT,
  ADMIN_AUDIT_OUTCOMES,
  ADMIN_AUDIT_TARGET_KINDS,
  ADMIN_JOB_RUN_STATES,
  ADMIN_SUBJECT_KINDS,
  type AdminAccessReport,
  type AdminAccessRequest,
  type AdminAuditAction,
  type AdminAuditEntry,
  type AdminAuditFilter,
  type AdminAuditOutcome,
  type AdminAuditTargetKind,
  type AdminJobRerunResult,
  type AdminJobRunState,
  type AdminJobRunView,
  type AdminPermission,
  type AdminPermissionSource,
  type AdminRowScope,
  type AdminRowScopeClaim,
  type AdminSubjectKind,
  type AdminUserRow,
} from "./api";

/** The one M-003 permission that gates every M-071 screen and action. */
export const ADMIN_PERMISSION: IdentityPermission = "user:manage";

export const ADMIN_QUERY_ROOT = ["admin"] as const;

export const ADMIN_ERROR_CODES = Object.freeze({
  invalidInput: "ADMINWORKSPACE_INVALID_INPUT",
  policyViolation: "ADMINWORKSPACE_POLICY_VIOLATION",
} as const);

export const ADMIN_AUDIT_MARKERS = Object.freeze({
  mountUsers: "[AdminWorkspace][AdminWorkspace][BLOCK_MOUNT_USERS]",
  runJob: "[AdminWorkspace][JobsPanel][BLOCK_RUN_JOB_OP]",
  setJobEnabled: "[AdminWorkspace][JobsPanel][BLOCK_SET_JOB_ENABLED]",
} as const);

export type AdminAuditMarker = (typeof ADMIN_AUDIT_MARKERS)[keyof typeof ADMIN_AUDIT_MARKERS];

/** Fixed, payload-free outcomes. An event never carries a login, id, run id or secret. */
export type AdminAuditOutcomeName = "mounted" | "requested" | "committed" | "refused";

export interface AdminAuditEvent {
  readonly marker: AdminAuditMarker;
  readonly outcome: AdminAuditOutcomeName;
}

export const ADMIN_WORKSPACE_TABS = Object.freeze(["users", "jobs", "audit"] as const);

export type AdminWorkspaceTab = (typeof ADMIN_WORKSPACE_TABS)[number];

export const ADMIN_TAB_LABELS: Readonly<Record<AdminWorkspaceTab, string>> = Object.freeze({
  users: "Пользователи",
  jobs: "Задания",
  audit: "Аудит",
});

export const ADMIN_USER_KIND_LABELS: Readonly<Record<AdminUserRow["kind"], string>> = Object.freeze({
  internal: "Сотрудник",
  client: "Клиент",
});

export const ADMIN_JOB_RUN_STATE_LABELS: Readonly<Record<AdminJobRunState, string>> = Object.freeze({
  pending: "Ожидает",
  running: "Выполняется",
  succeeded: "Успешно",
  failed: "Ошибка",
  retrying: "Повтор",
  "dead-letter": "Тупиковая очередь",
  cancelled: "Отменено",
});

export const ADMIN_JOB_TRIGGER_LABELS: Readonly<Record<AdminJobRunView["trigger"], string>> = Object.freeze({
  scheduled: "По расписанию",
  manual: "Вручную",
});

export const ADMIN_SUBJECT_KIND_LABELS: Readonly<Record<AdminSubjectKind, string>> = Object.freeze({
  task: "Задача",
  project: "Проект",
  user: "Пользователь",
  payroll: "Расчёт",
  rate: "Ставка",
});

export const ADMIN_ROW_SCOPE_LABELS: Readonly<Record<AdminRowScope, string>> = Object.freeze({
  tenant: "Организация",
  project: "Проект",
  owner: "Владелец",
  responsible: "Ответственный",
  executor: "Исполнитель",
  initiator: "Инициатор",
  curator: "Куратор",
  none: "Нет",
});

export const ADMIN_AUDIT_ACTION_LABELS: Readonly<Record<AdminAuditAction, string>> = Object.freeze({
  "user-created": "Пользователь создан",
  "user-updated": "Пользователь изменён",
  "user-deactivated": "Пользователь деактивирован",
  "user-roles-assigned": "Роли пользователя назначены",
  "user-groups-assigned": "Группы пользователя назначены",
  "role-created": "Роль создана",
  "role-updated": "Роль изменена",
  "role-deactivated": "Роль деактивирована",
  "access-group-created": "Группа доступа создана",
  "access-group-updated": "Группа доступа изменена",
  "access-group-deactivated": "Группа доступа деактивирована",
  "access-report-generated": "Отчёт о доступе сформирован",
  "job-enabled": "Задание включено",
  "job-disabled": "Задание отключено",
  "job-rerun": "Задание перезапущено",
  "import-rehearsed": "Импорт отрепетирован",
  "import-committed": "Импорт применён",
  "import-rolled-back": "Импорт откачен",
  "backup-created": "Резервная копия создана",
  "restore-dry-run": "Восстановление: пробный запуск",
  "restore-rehearsed": "Восстановление: репетиция",
  "restore-applied": "Восстановление применено",
  "restore-verified": "Восстановление проверено",
});

export const ADMIN_AUDIT_OUTCOME_LABELS: Readonly<Record<AdminAuditOutcome, string>> = Object.freeze({
  success: "Успешно",
  failure: "Ошибка",
  denied: "Отказано",
});

export const ADMIN_AUDIT_TARGET_LABELS: Readonly<Record<AdminAuditTargetKind, string>> = Object.freeze({
  user: "Пользователь",
  role: "Роль",
  "access-group": "Группа доступа",
  "access-report": "Отчёт о доступе",
  job: "Задание",
  "job-run": "Запуск задания",
  "import-batch": "Пакет импорта",
  backup: "Резервная копия",
  restore: "Восстановление",
});

export const ADMIN_DENIED_TEXT =
  "Раздел администрирования доступен только администратору с правом user:manage.";

/** Persisted actions may come from M-054 or M-055; unknown bounded codes render as-is, never dropped silently. */
export function auditActionLabel(action: string): string {
  return (ADMIN_AUDIT_ACTION_LABELS as Readonly<Record<string, string>>)[action] ?? action;
}

export function auditTargetLabel(targetKind: string): string {
  return (ADMIN_AUDIT_TARGET_LABELS as Readonly<Record<string, string>>)[targetKind] ?? targetKind;
}

export function canManageAdministration(actor: ActorDto | null | undefined): boolean {
  return hasPermission(actor, ADMIN_PERMISSION);
}

// START_CONTRACT: formatAdminDateTime
/** Deterministic dd.mm.yyyy[, hh:mm] formatting; never depends on the host time zone. */
export function formatAdminDateTime(value: string | null | undefined): string {
  if (value === null || value === undefined || value === "") return "—";
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}))?/u.exec(value);
  if (!match) return "—";
  const [, year, month, day, hour, minute] = match;
  const date = `${day}.${month}.${year}`;
  return hour === undefined || minute === undefined ? date : `${date}, ${hour}:${minute}`;
}
// END_CONTRACT: formatAdminDateTime

export function describeUserRoles(user: AdminUserRow): string {
  const roleNames = user.roleNames ?? [];
  if (roleNames.length > 0) return roleNames.join(", ");
  if (user.roleIds.length > 0) return user.roleIds.join(", ");
  return "—";
}

export function describeUserGroups(user: AdminUserRow): string {
  return user.groupIds.length > 0 ? user.groupIds.join(", ") : "—";
}

// START_CONTRACT: describeSecretReferences
/**
 * Describe credential presence without ever returning a reference value. Only the fact that a
 * vault reference exists is rendered; passwords, tokens, hashes and vault URIs stay hidden.
 */
export function describeSecretReferences(user: AdminUserRow): string {
  const password = user.credentialReferences.password === null ? "пароль не задан" : "пароль: ссылка на хранилище";
  const token = user.credentialReferences.token === null ? "токен не задан" : "токен: ссылка на хранилище";
  return `${password}; ${token}`;
}
// END_CONTRACT: describeSecretReferences

export function isBoundedErrorCode(value: string | null): string {
  if (value === null) return "—";
  return /^[A-Z][A-Z0-9_]{2,63}$/u.test(value) ? value : "ADMINWORKSPACE_UNAVAILABLE";
}

export function formatAttempt(run: AdminJobRunView): string {
  return `${run.attempt}/${run.maxAttempts}`;
}

// ---------------------------------------------------------------------------
// Access explanation derivation
// ---------------------------------------------------------------------------

export interface AdminAccessDerivationRow {
  readonly permission: AdminPermission;
  readonly granted: boolean;
  readonly roleSources: readonly AdminPermissionSource[];
  readonly groupSources: readonly AdminPermissionSource[];
  readonly rowScope: AdminRowScopeClaim | null;
  readonly explanation: readonly string[];
}

// START_CONTRACT: buildAccessDerivation
/**
 * Split each permission explanation into role grants, access-group grants and the row scope so
 * the drawer can render the full derivation chain in separate, testable columns.
 */
export function buildAccessDerivation(report: AdminAccessReport): readonly AdminAccessDerivationRow[] {
  return Object.freeze(
    report.explanations.map((explanation) =>
      Object.freeze({
        permission: explanation.permission,
        granted: explanation.granted,
        roleSources: Object.freeze(explanation.sources.filter((source) => source.kind === "role")),
        groupSources: Object.freeze(
          explanation.sources.filter((source) => source.kind === "access-group"),
        ),
        rowScope: explanation.rowScope,
        explanation: Object.freeze([...explanation.explanation]),
      }),
    ),
  );
}
// END_CONTRACT: buildAccessDerivation

export function describeSources(sources: readonly AdminPermissionSource[]): string {
  if (sources.length === 0) return "—";
  return sources
    .map((source) => `${source.name}${source.active ? "" : " (неактивна)"}`)
    .join(", ");
}

export function describeRowScope(claim: AdminRowScopeClaim | null): string {
  if (claim === null) return "—";
  const scope = ADMIN_ROW_SCOPE_LABELS[claim.scope];
  return claim.allowed ? scope : `${scope} · запрещено`;
}

// ---------------------------------------------------------------------------
// Request construction and validation
// ---------------------------------------------------------------------------

export interface AdminAccessRequestResult {
  readonly ok: true;
  readonly request: AdminAccessRequest;
}

export interface AdminAccessRequestFailure {
  readonly ok: false;
  readonly code: typeof ADMIN_ERROR_CODES.invalidInput;
  readonly message: string;
}

// START_CONTRACT: buildAccessRequest
/** Build the flat M-065 query; a subject needs both its kind and a bounded id or the request is refused. */
export function buildAccessRequest(
  userId: string,
  subjectKind: AdminSubjectKind | "none",
  subjectId: string,
): AdminAccessRequestResult | AdminAccessRequestFailure {
  const trimmedUser = userId.trim();
  if (trimmedUser === "") {
    return { ok: false, code: ADMIN_ERROR_CODES.invalidInput, message: "Не выбран пользователь." };
  }
  if (subjectKind === "none") {
    return { ok: true, request: { userId: trimmedUser } };
  }
  const trimmedSubject = subjectId.trim();
  if (trimmedSubject === "") {
    return {
      ok: false,
      code: ADMIN_ERROR_CODES.invalidInput,
      message: "Укажите идентификатор объекта или выберите «Без объекта».",
    };
  }
  return { ok: true, request: { userId: trimmedUser, subjectKind, subjectId: trimmedSubject } };
}
// END_CONTRACT: buildAccessRequest

export interface AdminFilterResolution {
  readonly ok: true;
  readonly filter: AdminAuditFilter;
}

export interface AdminFilterFailure {
  readonly ok: false;
  readonly code: typeof ADMIN_ERROR_CODES.invalidInput;
  readonly message: string;
}

// START_CONTRACT: validateAuditFilter
/** Validate every audit filter value against the persisted M-072 vocabularies before querying. */
export function validateAuditFilter(input: {
  readonly action?: string | undefined;
  readonly outcome?: string | undefined;
  readonly targetKind?: string | undefined;
  readonly targetId?: string | undefined;
  readonly actorId?: string | undefined;
  readonly from?: string | undefined;
  readonly to?: string | undefined;
  readonly limit?: number | undefined;
  readonly offset?: number | undefined;
}): AdminFilterResolution | AdminFilterFailure {
  const invalid = (message: string): AdminFilterFailure => ({
    ok: false,
    code: ADMIN_ERROR_CODES.invalidInput,
    message,
  });

  if (input.action !== undefined && !(ADMIN_AUDIT_ACTIONS as readonly string[]).includes(input.action)) {
    return invalid("Неизвестное действие аудита.");
  }
  if (input.outcome !== undefined && !(ADMIN_AUDIT_OUTCOMES as readonly string[]).includes(input.outcome)) {
    return invalid("Неизвестный результат аудита.");
  }
  if (
    input.targetKind !== undefined
    && !(ADMIN_AUDIT_TARGET_KINDS as readonly string[]).includes(input.targetKind)
  ) {
    return invalid("Неизвестный тип объекта аудита.");
  }
  const targetId = input.targetId?.trim();
  if (targetId !== undefined && targetId.length > 200) {
    return invalid("Идентификатор объекта аудита слишком длинный.");
  }
  const actorId = input.actorId?.trim();
  if (actorId !== undefined && actorId.length > 200) {
    return invalid("Идентификатор инициатора слишком длинный.");
  }
  const from = normalizeAuditDate(input.from);
  if (from === null) return invalid("Дата начала должна быть в формате ГГГГ-ММ-ДД.");
  const to = normalizeAuditDate(input.to);
  if (to === null) return invalid("Дата окончания должна быть в формате ГГГГ-ММ-ДД.");
  if (from !== undefined && to !== undefined && from > to) {
    return invalid("Дата начала не может быть позже даты окончания.");
  }
  if (
    input.limit !== undefined
    && (!Number.isInteger(input.limit) || input.limit < 1 || input.limit > ADMIN_AUDIT_MAX_LIMIT)
  ) {
    return invalid(`Лимит аудита должен быть целым числом от 1 до ${String(ADMIN_AUDIT_MAX_LIMIT)}.`);
  }
  if (
    input.offset !== undefined
    && (!Number.isInteger(input.offset) || input.offset < 0 || input.offset > 100_000)
  ) {
    return invalid("Смещение аудита должно быть целым неотрицательным числом.");
  }

  return {
    ok: true,
    filter: {
      ...(input.action === undefined ? {} : { action: input.action as AdminAuditAction }),
      ...(input.outcome === undefined ? {} : { outcome: input.outcome as AdminAuditOutcome }),
      ...(input.targetKind === undefined
        ? {}
        : { targetKind: input.targetKind as AdminAuditTargetKind }),
      ...(targetId === undefined || targetId.length === 0 ? {} : { targetId }),
      ...(actorId === undefined || actorId.length === 0 ? {} : { actorId }),
      ...(from === undefined ? {} : { from }),
      ...(to === undefined ? {} : { to }),
      ...(input.limit === undefined ? {} : { limit: input.limit }),
      ...(input.offset === undefined ? {} : { offset: input.offset }),
    },
  };
}

/** Return the trimmed ISO date, undefined for empty input, or null when the value is not a calendar date. */
function normalizeAuditDate(value: string | undefined): string | undefined | null {
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  if (trimmed.length === 0) return undefined;
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(trimmed)) return null;
  const [year, month, day] = trimmed.split("-").map(Number) as [number, number, number];
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year
    || date.getUTCMonth() !== month - 1
    || date.getUTCDate() !== day
  ) {
    return null;
  }
  return trimmed;
}
// END_CONTRACT: validateAuditFilter

// START_CONTRACT: createRerunIdempotencyKey
/**
 * Stable key for one run. A repeated manual rerun of the same run reuses the key, so the server
 * returns the prior execution (`created: false`) instead of duplicating the business effect.
 */
export function createRerunIdempotencyKey(runId: string): string {
  return `admin-rerun:${runId.trim()}`;
}
// END_CONTRACT: createRerunIdempotencyKey

export function buildRerunRequest(run: AdminJobRunView): {
  readonly jobId: string;
  readonly runId: string;
  readonly idempotencyKey: string;
} {
  return {
    jobId: run.jobId,
    runId: run.runId,
    idempotencyKey: createRerunIdempotencyKey(run.runId),
  };
}

export function isPriorRerunResult(result: AdminJobRerunResult): boolean {
  return !result.created;
}

export function countRunStates(
  runs: readonly AdminJobRunView[],
): Readonly<Record<AdminJobRunState, number>> {
  const counts = Object.fromEntries(ADMIN_JOB_RUN_STATES.map((state) => [state, 0])) as Record<
    AdminJobRunState,
    number
  >;
  for (const run of runs) counts[run.state] += 1;
  return Object.freeze(counts);
}

/**
 * Audit rows are payload-free by construction: the server projects only bounded metadata. The
 * summary therefore cannot describe before/after values, reason text or error codes.
 */
export function describeAuditEntry(entry: AdminAuditEntry): string {
  return `${auditActionLabel(entry.action)} · ${auditTargetLabel(entry.targetKind)} · ${
    ADMIN_AUDIT_OUTCOME_LABELS[entry.outcome]
  }`;
}

export function createAdminQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: 0, refetchOnWindowFocus: false },
      mutations: { retry: false },
    },
  });
}

/** Exhaustiveness guard used by label maps over closed vocabularies. */
export function assertNever(value: never): never {
  throw new Error(`Unexpected administration value: ${String(value)}`);
}

/** Subject kinds plus the drawer's "no subject" option. */
export const ADMIN_SUBJECT_OPTIONS = Object.freeze([
  "none",
  ...ADMIN_SUBJECT_KINDS,
] as const);

export type AdminSubjectOption = (typeof ADMIN_SUBJECT_OPTIONS)[number];
