// START_CONTRACT: Admin transport boundary
/**
 * Browser-safe transport seam for M-071. The container and every panel receive this typed
 * boundary as a prop; components never call fetch and never import a server, database or
 * persistence module. Shapes mirror the canonical M-054 administration projections:
 *
 * - `AdminUserView` is the exact M-054 user view (opaque vault references only).
 * - `AdminUserRow` adds the server-projected presentation fields the users table needs
 *   (`roleNames`, `lastActivityAt`); the adapter resolves them without ever exposing a secret.
 * - `AdminAccessReport`, `AdminJobInspectionView`, `AdminJobRunView` and `AdminJobScheduleView`
 *   mirror the M-054 read models.
 * - `AdminAuditEntry`/`AdminAuditPage` mirror the payload-free M-072 GET /api/v1/admin/audit page:
 *   before/after snapshots, reason text, secrets and hashes never cross this boundary.
 *
 * An adapter may throw `AdminApiError` for a typed refusal; the UI renders the bounded code.
 */
import type { IdentityPermission } from "@sup/web/shell";

/** The exact canonical M-003 / M-054 permission vocabulary. */
export type AdminPermission = IdentityPermission;

export type AdminUserKind = "internal" | "client";

export interface AdminCredentialReferences {
  /** Opaque `vault://` reference only; the value never crosses this boundary. */
  readonly password: string | null;
  /** Opaque `vault://` reference only; the value never crosses this boundary. */
  readonly token: string | null;
}

/** Exact M-054 `AdminUserView` projection. */
export interface AdminUserView {
  readonly id: string;
  readonly tenantId: string;
  readonly kind: AdminUserKind;
  readonly login: string;
  readonly displayName: string;
  readonly employerId: string;
  readonly roleIds: readonly string[];
  readonly groupIds: readonly string[];
  readonly disabled: boolean;
  readonly version: number;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly credentialReferences: AdminCredentialReferences;
  readonly redactedFields: readonly string[];
}

/**
 * Users-table row. `roleNames` and `lastActivityAt` are additive server projections; every
 * other field is the untouched M-054 view. Credential values are present only as references.
 */
export interface AdminUserRow extends AdminUserView {
  /** Optional server projection; when absent the table falls back to roleIds. */
  readonly roleNames?: readonly string[] | undefined;
  /** Optional server activity projection; when absent the table renders "Нет данных". */
  readonly lastActivityAt?: string | null | undefined;
}

export interface AdminUsersRequest {
  readonly search?: string | undefined;
  readonly disabled?: boolean | undefined;
  readonly roleId?: string | undefined;
  readonly groupId?: string | undefined;
  readonly limit?: number | undefined;
}

export const ADMIN_SUBJECT_KINDS = Object.freeze([
  "task",
  "project",
  "user",
  "payroll",
  "rate",
] as const);

export type AdminSubjectKind = (typeof ADMIN_SUBJECT_KINDS)[number];

export interface AdminAccessRequest {
  readonly userId: string;
  readonly subjectKind?: AdminSubjectKind | undefined;
  readonly subjectId?: string | undefined;
}

export type AdminRowScope =
  | "tenant"
  | "project"
  | "owner"
  | "responsible"
  | "executor"
  | "initiator"
  | "curator"
  | "none";

export interface AdminRowScopeClaim {
  readonly permission: AdminPermission;
  readonly allowed: boolean;
  readonly scope: AdminRowScope;
}

export interface AdminPermissionSource {
  readonly kind: "role" | "access-group";
  readonly id: string;
  readonly name: string;
  readonly active: boolean;
}

export interface AdminPermissionExplanation {
  readonly permission: AdminPermission;
  readonly granted: boolean;
  readonly sources: readonly AdminPermissionSource[];
  readonly rowScope: AdminRowScopeClaim | null;
  readonly explanation: readonly string[];
}

/** Exact M-054 `AdminAccessReport` projection (derivation chain, no secret values). */
export interface AdminAccessReport {
  readonly userId: string;
  readonly tenantId: string;
  readonly userLogin: string;
  readonly userDisabled: boolean;
  readonly subject: {
    readonly kind: AdminSubjectKind;
    readonly id: string;
  } | null;
  readonly effectivePermissions: readonly AdminPermission[];
  readonly deniedPermissions: readonly AdminPermission[];
  readonly explanations: readonly AdminPermissionExplanation[];
  readonly chain: readonly string[];
  readonly generatedAt: string;
  readonly correlationId: string;
}

export const ADMIN_JOB_RUN_STATES = Object.freeze([
  "pending",
  "running",
  "succeeded",
  "failed",
  "retrying",
  "dead-letter",
  "cancelled",
] as const);

export type AdminJobRunState = (typeof ADMIN_JOB_RUN_STATES)[number];

export type AdminJobRunTrigger = "scheduled" | "manual";

export interface AdminJobRunView {
  readonly runId: string;
  readonly jobId: string;
  readonly state: AdminJobRunState;
  readonly trigger: AdminJobRunTrigger;
  readonly attempt: number;
  readonly maxAttempts: number;
  readonly scheduledInstant: string | null;
  readonly startedAt: string | null;
  readonly finishedAt: string | null;
  /** Bounded machine code only; a handler message never crosses the boundary. */
  readonly errorCode: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface AdminJobScheduleView {
  readonly jobId: string;
  readonly displayName: string;
  readonly enabled: boolean;
  readonly dumpEnabled: boolean;
  readonly cadenceLabel: string;
  readonly nextRuns: readonly string[];
}

export interface AdminJobInspectionJob extends AdminJobScheduleView {
  readonly counts: Readonly<Record<AdminJobRunState, number>>;
  readonly lastRun: AdminJobRunView | null;
}

export interface AdminJobInspectionView {
  readonly at: string;
  readonly lastTickAt: string | null;
  readonly totals: Readonly<Record<AdminJobRunState, number>>;
  readonly jobs: readonly AdminJobInspectionJob[];
}

export interface AdminJobsRequest {
  readonly jobId?: string | undefined;
  readonly state?: AdminJobRunState | undefined;
  readonly limit?: number | undefined;
}

/** Manual rerun request. The stable key makes a repeated rerun return the prior result. */
export interface AdminJobRunRequest {
  readonly jobId: string;
  readonly runId: string;
  readonly idempotencyKey: string;
}

export interface AdminJobRerunResult {
  readonly rerunOf: string;
  readonly run: AdminJobRunView;
  readonly created: boolean;
  readonly idempotencyKey: string;
}

export interface AdminJobEnableRequest {
  readonly jobId: string;
  readonly enabled: boolean;
}

export const ADMIN_AUDIT_ACTIONS = Object.freeze([
  "user-created",
  "user-updated",
  "user-deactivated",
  "user-roles-assigned",
  "user-groups-assigned",
  "role-created",
  "role-updated",
  "role-deactivated",
  "access-group-created",
  "access-group-updated",
  "access-group-deactivated",
  "access-report-generated",
  "job-enabled",
  "job-disabled",
  "job-rerun",
  "import-rehearsed",
  "import-committed",
  "import-rolled-back",
  "backup-created",
  "restore-dry-run",
  "restore-rehearsed",
  "restore-applied",
  "restore-verified",
] as const);

export type AdminAuditAction = (typeof ADMIN_AUDIT_ACTIONS)[number];

export const ADMIN_AUDIT_OUTCOMES = Object.freeze([
  "success",
  "failure",
  "denied",
] as const);

export type AdminAuditOutcome = (typeof ADMIN_AUDIT_OUTCOMES)[number];

export const ADMIN_AUDIT_TARGET_KINDS = Object.freeze([
  "user",
  "role",
  "access-group",
  "access-report",
  "job",
  "job-run",
  "import-batch",
  "backup",
  "restore",
] as const);

export type AdminAuditTargetKind = (typeof ADMIN_AUDIT_TARGET_KINDS)[number];

/**
 * Payload-free M-072 audit row returned by GET /api/v1/admin/audit. The server never projects
 * before/after snapshots, reason text, secrets or hashes: only this bounded metadata crosses the boundary.
 * `action` and `targetKind` stay open strings because the persisted trail also records M-055 job evidence.
 */
export interface AdminAuditEntry {
  readonly id: string;
  readonly occurredAt: string;
  readonly actorId: string | null;
  readonly action: string;
  readonly outcome: AdminAuditOutcome;
  readonly targetKind: string;
  readonly targetId: string | null;
  readonly reasonPresent: boolean;
}

/** Deterministic audit page returned by the server: occurredAt DESC, id DESC. */
export interface AdminAuditPage {
  readonly rows: readonly AdminAuditEntry[];
  readonly total: number;
  readonly limit: number;
  readonly offset: number;
}

export const ADMIN_AUDIT_MAX_LIMIT = 200;
export const ADMIN_AUDIT_PAGE_SIZE = 25;

export interface AdminAuditFilter {
  readonly action?: AdminAuditAction | undefined;
  readonly outcome?: AdminAuditOutcome | undefined;
  readonly targetKind?: AdminAuditTargetKind | undefined;
  readonly targetId?: string | undefined;
  readonly actorId?: string | undefined;
  /** Inclusive business date (YYYY-MM-DD). */
  readonly from?: string | undefined;
  /** Inclusive business date (YYYY-MM-DD). */
  readonly to?: string | undefined;
  readonly limit?: number | undefined;
  readonly offset?: number | undefined;
}

/** Typed administration refusal. The UI renders `code` and a bounded local message only. */
export type AdminApiErrorCode =
  | "ADMINWORKSPACE_INVALID_INPUT"
  | "ADMINWORKSPACE_POLICY_VIOLATION"
  | "ADMINWORKSPACE_NOT_FOUND"
  | "ADMINWORKSPACE_CONFLICT"
  | "ADMINWORKSPACE_JOB_REFUSED"
  | "ADMINWORKSPACE_UNAVAILABLE";

export class AdminApiError extends Error {
  readonly code: AdminApiErrorCode;

  constructor(code: AdminApiErrorCode, message: string) {
    super(message);
    this.name = "AdminApiError";
    this.code = code;
  }
}

// START_CONTRACT: Admin API boundary
/**
 * Injected administration client. Authorization, idempotency and audit stay server-side; the
 * browser only asks for permitted reads and dispatches typed operations.
 */
export interface AdminApi {
  readonly listUsers: (request?: AdminUsersRequest) => Promise<readonly AdminUserRow[]>;
  readonly explainAccess: (request: AdminAccessRequest) => Promise<AdminAccessReport>;
  readonly listJobs: () => Promise<AdminJobInspectionView>;
  readonly listJobRuns: (request?: AdminJobsRequest) => Promise<readonly AdminJobRunView[]>;
  readonly runJob: (request: AdminJobRunRequest) => Promise<AdminJobRerunResult>;
  readonly setJobEnabled: (request: AdminJobEnableRequest) => Promise<AdminJobScheduleView>;
  readonly listAudit: (filter?: AdminAuditFilter) => Promise<AdminAuditPage>;
}
// END_CONTRACT: Admin API boundary

export function isAdminApiError(value: unknown): value is AdminApiError {
  return value instanceof AdminApiError;
}

const ERROR_MESSAGES: Readonly<Record<AdminApiErrorCode, string>> = Object.freeze({
  ADMINWORKSPACE_INVALID_INPUT: "Административный запрос отклонён: проверьте параметры.",
  ADMINWORKSPACE_POLICY_VIOLATION: "Недостаточно прав для административного действия.",
  ADMINWORKSPACE_NOT_FOUND: "Запись административного раздела не найдена.",
  ADMINWORKSPACE_CONFLICT: "Данные изменились: обновите раздел и повторите действие.",
  ADMINWORKSPACE_JOB_REFUSED: "Операция с заданием отклонена сервером.",
  ADMINWORKSPACE_UNAVAILABLE: "Административный сервис временно недоступен.",
});

export interface AdminErrorPresentation {
  readonly code: AdminApiErrorCode;
  readonly message: string;
}

// START_CONTRACT: presentAdminError
/** Map any thrown transport value to a bounded code/message pair; server text is never echoed. */
export function presentAdminError(value: unknown): AdminErrorPresentation {
  if (isAdminApiError(value)) {
    const known = Object.prototype.hasOwnProperty.call(ERROR_MESSAGES, value.code);
    const code: AdminApiErrorCode = known ? value.code : "ADMINWORKSPACE_UNAVAILABLE";
    return { code, message: ERROR_MESSAGES[code] };
  }
  return { code: "ADMINWORKSPACE_UNAVAILABLE", message: ERROR_MESSAGES.ADMINWORKSPACE_UNAVAILABLE };
}
// END_CONTRACT: presentAdminError
