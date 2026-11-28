// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Run scheduled snapshots, mail, Telegram, search indexing, reminders and operational jobs with retries and locking.
// SCOPE: Parity-first SUP 2.05 background-jobs module derived from read-only sup_conf_xml:
//        ScheduledJobs/*.xml (twelve declared jobs, MethodName and Use flags), each job's
//        Ext/Schedule.xml (interval or daily cadence, BeginTime, RepeatPeriodInDay and
//        RepeatPause), and CommonModules/РегламентныеЗаданияСервер/Ext/Module.bsl (sequential
//        scheduling, "already running" suppression, restart-on-failure count/interval, manual
//        execution gated by administration rights, and the daily task-slice handler).
//        Every declared schedule is ported as data: dump name, method, source path, cadence,
//        timezone, timeout, bounded retry policy, exclusive lease locking and scheduled-instant
//        idempotency. All definitions import DISABLED (enabled=false) even when the dump Use flag
//        is true; enabling is an explicit, audited administrator action. The scheduler enqueues
//        due runs only for enabled jobs and deduplicates by (job, scheduled instant). The runner
//        claims due runs through an injected JobLockStore port (PostgreSQL FOR UPDATE SKIP LOCKED
//        semantics), holds a renewable lease, executes the registered handler under a timeout,
//        then records exactly one of succeeded/failed/retrying/dead-letter/cancelled with bounded
//        exponential backoff. An expired lease is recovered for another worker; a worker that
//        lost its lease can no longer release the run. Run state and immutable history are kept
//        on the run aggregate; terminal failure after max attempts becomes dead-letter. Manual
//        triggers and cancellation require the canonical M-003 thirteen-permission vocabulary and
//        the administrator role; the only manual permission is user:manage and ad-hoc permission
//        strings fail closed. Notification dispatch (M-040), mail sync/send (M-041), Telegram,
//        reminder and search-index maintenance are injected narrow ports/hooks. Daily snapshot
//        totals (plan minutes, fact minutes, closed task count) are written idempotently per
//        business date by SnapshotService. Typed BACKGROUNDJOBS_* errors and marker-only logging
//        without payloads, identities, raw errors or secrets.
// DEPENDS: M-002 Clock, DatabaseLogger, IdGenerator, Minutes, UtcTimestamp and canonical
//          UTC timestamp primitives only. M-040/M-041/M-042/M-044 behavior arrives through
//          injected ports; no network, PostgreSQL driver or Node-only import enters this module.
//          The canonical M-003 permission/role vocabulary is mirrored structurally so this module
//          stays dependency-compatible with the approved M-055 graph (no M-003 import).
// LINKS: docs/modules/M-055.xml; docs/verification/V-M-055.xml; UC-015, UC-016, UC-017, ADR-1.
// END_MODULE_CONTRACT

// START_MODULE_MAP
// BackgroundJobsError/BACKGROUND_JOBS_ERROR_CODES -> typed closed input/policy failure surface.
// JobHandlerError/JOB_RUN_ERROR_CODES -> bounded run-failure codes; raw handler text never crosses.
// JobActor/JOB_PERMISSIONS/JOB_INTERNAL_ROLES/requireJobAdministrator -> mirrored canonical admin gate.
// JOB_LOG_MARKERS/JobLogger/logMarker -> fixed [BackgroundJobs][...][BLOCK_...] markers only.
// JobScheduleDefinition/DUMP_JOB_DEFINITIONS/resolveJobDefinitions -> twelve dump-derived definitions, disabled on import.
// computeScheduledInstants/computeNextJobRuns/businessDateOf -> deterministic timezone-aware schedule math.
// JobRunRecord/JobRunState/JobRunHistoryEntry/JobLease -> run aggregate with immutable history and lease.
// JobRunRepository/JobLockStore/JobStore -> persistence and transactional claim/release ports.
// createInMemoryJobStore -> lock-safe deterministic store with SKIP LOCKED-style claim semantics.
// DailySnapshotTotals/DailySnapshot/DailySnapshotStore/SnapshotService -> per-business-date snapshot totals.
// createInMemorySnapshotStore/createSnapshotService -> idempotent snapshot writer (BLOCK_WRITE_SNAPSHOT).
// MailSyncPort/MailSendPort/TelegramPollPort/NotificationDispatchPort/ReminderDispatchPort/SearchIndexPort -> injected adapters.
// JobHandler/JobHandlersRegistry/createJobHandlersRegistry/createJobHandlers -> handler registry and default dump mapping.
// createNoopJobHandlerDependencies -> deterministic local/test adapter bundle (all hooks are no-ops).
// JobScheduler/JobRunner/JobTickResult/JobInspection/BackgroundJobs -> enqueue, execute, reclaim, cancel and ops inspection.
// createBackgroundJobs -> composition root wiring scheduler and runner over injected ports.
// END_MODULE_MAP

// START_CHANGE_SUMMARY
// 2026-11-28 | M-055 initial implementation. Dump evidence (read-only sup_conf_xml):
// - ScheduledJobs/*.xml: twelve declared jobs. Use=true for TelegramПолучениеДанныхОтБота,
//   ЕжедневныйОтчетОСтатусахЗадач, ЗаполнитьЕжедневныйСрезПоЗадачам, КонтрольЖурналаРегистрации,
//   ОбновлениеИндексаППД, ПочтовыйКлиент, ПроверитьКомментарийКОпозданиямСотрудников,
//   СлияниеИндексаППД and СрезПлановогоВремени; Use=false for
//   ЗаполнениеДанныхДляОграниченияДоступа, ОтправитьНапоминанияОМероприятиях and
//   ОтправитьУведомленияПоНезаполненномуГрафику. RestartCountOnFailure=3 and
//   RestartIntervalOnFailure=10 on every job become maxAttempts=4 and a 10s bounded
//   exponential retry base. The dump Use flag is preserved as dumpEnabled, while every imported
//   definition starts enabled=false (parity rule 1) until an explicit administrator enable.
// - ScheduledJobs/*/Ext/Schedule.xml: Telegram 300s interval; daily status report 300s interval;
//   access-restriction fill 60s period with 60s pause (disabled); daily task slice 23:50;
//   registration-log control 09:00 and 18:00; search index update 60s from 08:00; mail client
//   60s from 00:00:01; late-comment check 21:00; index merge 01:00; status snapshot 17:10.
//   ОтправитьНапоминанияОМероприятиях and ОтправитьУведомленияПоНезаполненномуГрафику have no
//   Ext/Schedule.xml, so they retain the 1C default daily 00:00 cadence and stay disabled.
// - CommonModules/РегламентныеЗаданияСервер/Ext/Module.bsl: sequential dispatch with an
//   "already active" suppression (lock), schedule.TребуетсяВыполнение(last start/end) due checks,
//   emergency restart count/interval after abnormal completion, manual execution denied without
//   administration rights and reporting an already-running procedure, and
//   ЗаполнитьЕжедневныйСрезПоЗадачам writing one document per business day. These semantics map to
//   the exclusive claim/lease, retry/dead-letter, manual idempotency and SnapshotService below.
// Implementation notes: no PostgreSQL/network adapter is created here; the JobStore port documents
// the required SELECT ... FOR UPDATE SKIP LOCKED statement, and the in-memory store serializes all
// claims through one mutex so concurrent workers always receive different runs. Timezone math uses
// the fixed Europe/Moscow +03:00 offset (Russia has no DST since 2014) for deterministic tests.
// Audit records carry operational identifiers only (job/run/actor ids) and never payloads; logs are
// fixed markers only. Deferred: real PostgreSQL JobStore migration and SQL, M-007 composition wiring
// of the M-040/M-041/M-042/M-044 ports, transactional audit/outbox persistence, alert delivery on
// dead-letter, multi-tenant schedule ownership, and real handlers for the operational jobs whose
// owner modules are still planned.
// END_CHANGE_SUMMARY

import {
  parseMinutes,
  toUtcTimestamp,
  SYSTEM_CLOCK,
} from "@sup/data/foundation";
import type {
  Clock,
  DatabaseLogger,
  IdGenerator,
  Minutes,
  UtcTimestamp,
} from "@sup/data/foundation";

// ---------------------------------------------------------------------------
// Failure surface
// ---------------------------------------------------------------------------

export const BACKGROUND_JOBS_ERROR_CODES = Object.freeze([
  "BACKGROUNDJOBS_INVALID_INPUT",
  "BACKGROUNDJOBS_POLICY_VIOLATION",
] as const);

export type BackgroundJobsErrorCode =
  (typeof BACKGROUND_JOBS_ERROR_CODES)[number];

export interface BackgroundJobsErrorOptions {
  readonly field?: string | null | undefined;
  readonly reason?: string | null | undefined;
  readonly cause?: unknown;
}

export class BackgroundJobsError extends Error {
  readonly code: BackgroundJobsErrorCode;
  readonly field: string | null;
  readonly reason: string | null;
  override readonly cause: unknown;

  constructor(
    code: BackgroundJobsErrorCode,
    message: string,
    options: BackgroundJobsErrorOptions = {},
  ) {
    super(message);
    this.name = new.target.name;
    this.code = code;
    this.field = options.field ?? null;
    this.reason = options.reason ?? null;
    this.cause = options.cause;
  }
}

export function isBackgroundJobsError(
  value: unknown,
  code?: BackgroundJobsErrorCode,
): value is BackgroundJobsError {
  return (
    value instanceof BackgroundJobsError &&
    (code === undefined || value.code === code)
  );
}

function failInvalid(field: string, reason: string): never {
  throw new BackgroundJobsError(
    "BACKGROUNDJOBS_INVALID_INPUT",
    "The background-jobs input is invalid.",
    { field, reason },
  );
}

function failPolicy(field: string, reason: string): never {
  throw new BackgroundJobsError(
    "BACKGROUNDJOBS_POLICY_VIOLATION",
    "The background-jobs policy denies the operation.",
    { field, reason },
  );
}

/**
 * Bounded run-failure vocabulary. A handler may only contribute one of these codes; anything else
 * (including a raw error message) collapses to JOB_HANDLER_FAILED before persistence or logging.
 */
export const JOB_RUN_ERROR_CODES = Object.freeze([
  "JOB_TIMEOUT",
  "JOB_HANDLER_FAILED",
  "JOB_HANDLER_MISSING",
  "JOB_LEASE_EXPIRED",
  "JOB_CANCELLED",
  "JOB_POLICY_REJECTED",
] as const);

export type JobRunErrorCode = (typeof JOB_RUN_ERROR_CODES)[number];

const JOB_RUN_ERROR_CODE_SET: ReadonlySet<string> = new Set(JOB_RUN_ERROR_CODES);

export function isJobRunErrorCode(value: unknown): value is JobRunErrorCode {
  return typeof value === "string" && JOB_RUN_ERROR_CODE_SET.has(value);
}

export class JobHandlerError extends Error {
  readonly code: JobRunErrorCode;
  readonly retryable: boolean;

  constructor(
    code: JobRunErrorCode,
    options: { readonly retryable?: boolean | undefined } = {},
  ) {
    super("Job handler failed.");
    this.name = new.target.name;
    this.code = isJobRunErrorCode(code) ? code : "JOB_HANDLER_FAILED";
    this.retryable = options.retryable ?? true;
  }
}

function boundedRunFailure(error: unknown): {
  readonly code: JobRunErrorCode;
  readonly retryable: boolean;
} {
  if (error instanceof JobHandlerError) {
    return {
      code: isJobRunErrorCode(error.code) ? error.code : "JOB_HANDLER_FAILED",
      retryable: error.retryable,
    };
  }
  return { code: "JOB_HANDLER_FAILED", retryable: true };
}

// ---------------------------------------------------------------------------
// Canonical M-003 vocabulary (mirrored structurally; no M-003 import in M-055)
// ---------------------------------------------------------------------------

/** Exact canonical M-003 permission vocabulary (thirteen values). */
export const JOB_PERMISSIONS = Object.freeze([
  "task:read",
  "task:create",
  "task:update",
  "task:comment",
  "task:assign",
  "project:read",
  "project:create",
  "project:update",
  "user:manage",
  "payroll:read",
  "rate:read",
  "taxId:read",
  "internalComment:read",
] as const);

export type JobPermission = (typeof JOB_PERMISSIONS)[number];

/** Exact canonical M-003 internal role vocabulary (eight values). */
export const JOB_INTERNAL_ROLES = Object.freeze([
  "administrator",
  "manager",
  "responsible",
  "executor",
  "initiator",
  "curator",
  "auditor",
  "viewer",
] as const);

export type JobRole = (typeof JOB_INTERNAL_ROLES)[number];

const JOB_PERMISSION_SET: ReadonlySet<string> = new Set(JOB_PERMISSIONS);
const JOB_ROLE_SET: ReadonlySet<string> = new Set(JOB_INTERNAL_ROLES);

/**
 * The dump gates manual scheduled-job execution on administration rights and has no job-specific
 * permission. M-054's job control uses the canonical administrator permission, so manual trigger,
 * cancellation, enable/disable and ops inspection require user:manage plus the administrator role.
 */
export const JOB_MANUAL_PERMISSION: JobPermission = "user:manage";

export interface JobActor {
  readonly id: string;
  readonly roles: readonly string[];
  readonly permissions: readonly string[];
}

function requireJobAdministrator(value: unknown): JobActor {
  const record = requireObject(value, "actor");
  assertAllowedKeys(record, ["id", "roles", "permissions"], "actor");
  const id = requireIdentifier(record["id"], "actor.id");
  const roles = requireStringArray(record["roles"], "actor.roles");
  const permissions = requireStringArray(
    record["permissions"],
    "actor.permissions",
  );
  for (const role of roles) {
    if (!JOB_ROLE_SET.has(role)) {
      failPolicy("actor.roles", "non-canonical-role");
    }
  }
  for (const permission of permissions) {
    if (!JOB_PERMISSION_SET.has(permission)) {
      failPolicy("actor.permissions", "non-canonical-permission");
    }
  }
  if (!roles.includes("administrator")) {
    failPolicy("actor.roles", "administrator-required");
  }
  if (!permissions.includes(JOB_MANUAL_PERMISSION)) {
    failPolicy("actor.permissions", "user-manage-required");
  }
  return Object.freeze({
    id,
    roles: Object.freeze([...roles]),
    permissions: Object.freeze([...permissions]),
  });
}

// ---------------------------------------------------------------------------
// Marker-only logging
// ---------------------------------------------------------------------------

export const JOB_LOG_MARKERS = Object.freeze({
  executeJob: "[BackgroundJobs][JobRunner][BLOCK_EXECUTE_JOB]",
  writeSnapshot: "[BackgroundJobs][SnapshotService][BLOCK_WRITE_SNAPSHOT]",
  claimRun: "[BackgroundJobs][JobLockStore][BLOCK_CLAIM_RUN]",
  recoverLease: "[BackgroundJobs][JobRunner][BLOCK_RECOVER_LEASE]",
  renewLease: "[BackgroundJobs][JobRunner][BLOCK_RENEW_LEASE]",
  completeJob: "[BackgroundJobs][JobRunner][BLOCK_COMPLETE_JOB]",
  retryJob: "[BackgroundJobs][JobRunner][BLOCK_RETRY_JOB]",
  deadLetter: "[BackgroundJobs][JobRunner][BLOCK_DEAD_LETTER]",
  cancelJob: "[BackgroundJobs][JobRunner][BLOCK_CANCEL_JOB]",
  enqueueDue: "[BackgroundJobs][JobScheduler][BLOCK_ENQUEUE_DUE]",
  triggerManual: "[BackgroundJobs][JobScheduler][BLOCK_TRIGGER_MANUAL]",
  permissionDenied:
    "[BackgroundJobs][JobScheduler][BLOCK_PERMISSION_DENIED]",
  inspect: "[BackgroundJobs][JobScheduler][BLOCK_INSPECT]",
} as const);

export type JobLogger = DatabaseLogger;

const NOOP_JOB_LOGGER: JobLogger = Object.freeze({
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
});

function logMarker(
  logger: JobLogger,
  level: "info" | "warn" | "error",
  marker: string,
): void {
  try {
    if (level === "error" && logger.error) {
      logger.error(marker);
      return;
    }
    if (level === "warn" && logger.warn) {
      logger.warn(marker);
      return;
    }
    logger.info(marker);
  } catch {
    // Logging must never change job state or expose an injected error.
  }
}

export interface CapturingJobLogger {
  readonly logger: JobLogger;
  readonly entries: readonly string[];
}

/** Deterministic logger for tests and local composition; records fixed markers only. */
export function createCapturingJobLogger(): CapturingJobLogger {
  const entries: string[] = [];
  return {
    logger: {
      info: (message: string) => {
        entries.push(message);
      },
      warn: (message: string) => {
        entries.push(message);
      },
      error: (message: string) => {
        entries.push(message);
      },
    },
    entries,
  };
}

// ---------------------------------------------------------------------------
// Schedule model
// ---------------------------------------------------------------------------

export interface JobTimezone {
  readonly id: string;
  /** Fixed offset; Europe/Moscow stays +03:00 all year (no DST since 2014). */
  readonly utcOffsetMinutes: number;
}

export const SUP_BUSINESS_TIMEZONE: JobTimezone = Object.freeze({
  id: "Europe/Moscow",
  utcOffsetMinutes: 180,
});

export type JobCadence =
  | {
      readonly kind: "interval";
      readonly everySeconds: number;
      /** Local seconds-of-day of the first run; repeat continues every `everySeconds`. */
      readonly anchorSecondsOfDay: number;
      /** 1C RepeatPause: idle seconds after each run (0 when absent). */
      readonly repeatPauseSeconds: number;
    }
  | {
      readonly kind: "daily";
      /** Canonical local HH:MM times, at least one. */
      readonly times: readonly string[];
    };

export type JobLockingMode = "exclusive-lease";
export type JobIdempotencyStrategy = "scheduled-instant" | "explicit-key";
export type JobRunTrigger = "scheduled" | "manual";

export interface JobScheduleDefinition {
  readonly jobId: string;
  readonly dumpName: string;
  readonly displayName: string;
  readonly methodName: string;
  readonly handlerId: string;
  readonly sourcePath: string;
  readonly schedulePath: string | null;
  readonly dumpEnabled: boolean;
  readonly cadence: JobCadence;
  readonly timezone: JobTimezone;
  readonly timeoutMs: number;
  readonly maxAttempts: number;
  readonly retryBackoffMs: number;
  readonly maxRetryBackoffMs: number;
  readonly leaseMs: number;
  readonly maxCatchUpSeconds: number;
  readonly lockingMode: JobLockingMode;
  readonly idempotencyStrategy: JobIdempotencyStrategy;
}

interface JobDefinitionInput {
  readonly jobId: string;
  readonly dumpName: string;
  readonly displayName: string;
  readonly methodName: string;
  readonly handlerId: string;
  readonly sourcePath: string;
  readonly schedulePath?: string | null;
  readonly dumpEnabled: boolean;
  readonly cadence: JobCadence;
  readonly timeoutMs?: number;
  readonly maxAttempts?: number;
  readonly retryBackoffMs?: number;
  readonly maxRetryBackoffMs?: number;
  readonly leaseMs?: number;
  readonly maxCatchUpSeconds?: number;
}

const DEFAULT_TIMEOUT_MS = 300_000;
/**
 * The dump sets RestartCountOnFailure=3 and RestartIntervalOnFailure=10 on every job. 1C performs
 * the first attempt plus three restarts; the bounded exponential base is the 10s restart interval.
 */
const DEFAULT_MAX_ATTEMPTS = 4;
const DEFAULT_RETRY_BACKOFF_MS = 10_000;
const DEFAULT_MAX_RETRY_BACKOFF_MS = 600_000;

function defineJob(input: JobDefinitionInput): JobScheduleDefinition {
  const timeoutMs = input.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const everySeconds =
    input.cadence.kind === "interval"
      ? input.cadence.everySeconds + input.cadence.repeatPauseSeconds
      : 0;
  const maxCatchUpSeconds =
    input.maxCatchUpSeconds ??
    (input.cadence.kind === "daily" ? 93_600 : Math.max(300, everySeconds * 2));
  return Object.freeze({
    jobId: input.jobId,
    dumpName: input.dumpName,
    displayName: input.displayName,
    methodName: input.methodName,
    handlerId: input.handlerId,
    sourcePath: input.sourcePath,
    schedulePath: input.schedulePath ?? null,
    dumpEnabled: input.dumpEnabled,
    cadence: freezeCadence(input.cadence),
    timezone: SUP_BUSINESS_TIMEZONE,
    timeoutMs,
    maxAttempts: input.maxAttempts ?? DEFAULT_MAX_ATTEMPTS,
    retryBackoffMs: input.retryBackoffMs ?? DEFAULT_RETRY_BACKOFF_MS,
    maxRetryBackoffMs:
      input.maxRetryBackoffMs ?? DEFAULT_MAX_RETRY_BACKOFF_MS,
    leaseMs: input.leaseMs ?? Math.max(60_000, timeoutMs + 30_000),
    maxCatchUpSeconds,
    lockingMode: "exclusive-lease",
    idempotencyStrategy: "scheduled-instant",
  });
}

function freezeCadence(cadence: JobCadence): JobCadence {
  if (cadence.kind === "daily") {
    return Object.freeze({
      kind: "daily",
      times: Object.freeze([...cadence.times]),
    });
  }
  return Object.freeze({
    kind: "interval",
    everySeconds: cadence.everySeconds,
    anchorSecondsOfDay: cadence.anchorSecondsOfDay,
    repeatPauseSeconds: cadence.repeatPauseSeconds,
  });
}

const DUMP_ROOT = "sup_conf_xml/ScheduledJobs";

/**
 * All twelve jobs declared in sup_conf_xml/ScheduledJobs, including the three dump-disabled ones.
 * `dumpEnabled` mirrors the dump Use flag for parity evidence; runtime `enabled` is always false on
 * import and must be flipped explicitly by an administrator.
 */
export const DUMP_JOB_DEFINITIONS: readonly JobScheduleDefinition[] =
  Object.freeze([
    defineJob({
      jobId: "access-restriction-data-fill",
      dumpName: "ЗаполнениеДанныхДляОграниченияДоступа",
      displayName: "Fill data for access restriction",
      methodName:
        "CommonModule.УправлениеДоступом.ЗаполнениеДанныхДляОграниченияДоступаОбработчикЗадания",
      handlerId: "access.fill-restriction-data",
      sourcePath: `${DUMP_ROOT}/ЗаполнениеДанныхДляОграниченияДоступа.xml`,
      schedulePath: `${DUMP_ROOT}/ЗаполнениеДанныхДляОграниченияДоступа/Ext/Schedule.xml`,
      dumpEnabled: false,
      cadence: {
        kind: "interval",
        everySeconds: 60,
        anchorSecondsOfDay: 0,
        repeatPauseSeconds: 60,
      },
      timeoutMs: 600_000,
    }),
    defineJob({
      jobId: "daily-status-report",
      dumpName: "ЕжедневныйОтчетОСтатусахЗадач",
      displayName: "Daily task status report",
      methodName: "CommonModule.ОбщийЗадачи.ЕжедневныйОтчетПоЗадачам",
      handlerId: "notifications.daily-status-report",
      sourcePath: `${DUMP_ROOT}/ЕжедневныйОтчетОСтатусахЗадач.xml`,
      schedulePath: `${DUMP_ROOT}/ЕжедневныйОтчетОСтатусахЗадач/Ext/Schedule.xml`,
      dumpEnabled: true,
      cadence: {
        kind: "interval",
        everySeconds: 300,
        anchorSecondsOfDay: 0,
        repeatPauseSeconds: 0,
      },
      timeoutMs: 300_000,
    }),
    defineJob({
      jobId: "daily-task-slice",
      dumpName: "ЗаполнитьЕжедневныйСрезПоЗадачам",
      displayName: "Daily task slice",
      methodName:
        "CommonModule.РегламентныеЗаданияСервер.ЗаполнитьЕжедневныйСрезПоЗадачам",
      handlerId: "snapshot.daily-task-slice",
      sourcePath: `${DUMP_ROOT}/ЗаполнитьЕжедневныйСрезПоЗадачам.xml`,
      schedulePath: `${DUMP_ROOT}/ЗаполнитьЕжедневныйСрезПоЗадачам/Ext/Schedule.xml`,
      dumpEnabled: true,
      cadence: { kind: "daily", times: ["23:50"] },
      timeoutMs: 900_000,
    }),
    defineJob({
      jobId: "event-reminders",
      dumpName: "ОтправитьНапоминанияОМероприятиях",
      displayName: "Send event reminders",
      methodName:
        "CommonModule.РегламентныеЗаданияСервер.ОтправитьНапоминанияОМероприятиях",
      handlerId: "reminders.event-reminders",
      sourcePath: `${DUMP_ROOT}/ОтправитьНапоминанияОМероприятиях.xml`,
      schedulePath: null,
      dumpEnabled: false,
      cadence: { kind: "daily", times: ["00:00"] },
      timeoutMs: 300_000,
    }),
    defineJob({
      jobId: "late-comment-check",
      dumpName: "ПроверитьКомментарийКОпозданиямСотрудников",
      displayName: "Check late-arrival comments",
      methodName:
        "CommonModule.РегламентныеЗаданияСервер.ПроверитьКомментарийКОпозданиямСотрудников",
      handlerId: "attendance.late-comment-check",
      sourcePath: `${DUMP_ROOT}/ПроверитьКомментарийКОпозданиямСотрудников.xml`,
      schedulePath: `${DUMP_ROOT}/ПроверитьКомментарийКОпозданиямСотрудников/Ext/Schedule.xml`,
      dumpEnabled: true,
      cadence: { kind: "daily", times: ["21:00"] },
      timeoutMs: 300_000,
    }),
    defineJob({
      jobId: "mail-client",
      dumpName: "ПочтовыйКлиент",
      displayName: "Mail client",
      methodName: "CommonModule.РаботаСПочтой.МассоваяОтправкаПисем",
      handlerId: "mail.send-queued",
      sourcePath: `${DUMP_ROOT}/ПочтовыйКлиент.xml`,
      schedulePath: `${DUMP_ROOT}/ПочтовыйКлиент/Ext/Schedule.xml`,
      dumpEnabled: true,
      cadence: {
        kind: "interval",
        everySeconds: 60,
        anchorSecondsOfDay: 1,
        repeatPauseSeconds: 0,
      },
      timeoutMs: 120_000,
    }),
    defineJob({
      jobId: "registration-log-control",
      dumpName: "КонтрольЖурналаРегистрации",
      displayName: "Registration log control",
      methodName:
        "CommonModule.КонтрольЖурналаРегистрации.ОбработкаРегламентногоЗадания_КонтрольОшибокВЖурналеРегистрации",
      handlerId: "audit.registration-log-control",
      sourcePath: `${DUMP_ROOT}/КонтрольЖурналаРегистрации.xml`,
      schedulePath: `${DUMP_ROOT}/КонтрольЖурналаРегистрации/Ext/Schedule.xml`,
      dumpEnabled: true,
      cadence: { kind: "daily", times: ["09:00", "18:00"] },
      timeoutMs: 300_000,
    }),
    defineJob({
      jobId: "schedule-gap-notifications",
      dumpName: "ОтправитьУведомленияПоНезаполненномуГрафику",
      displayName: "Send schedule-gap notifications",
      methodName:
        "CommonModule.РегламентныеЗаданияСервер.ОтправитьУведомленияПоНезаполненномуГрафику",
      handlerId: "notifications.schedule-gap",
      sourcePath: `${DUMP_ROOT}/ОтправитьУведомленияПоНезаполненномуГрафику.xml`,
      schedulePath: null,
      dumpEnabled: false,
      cadence: { kind: "daily", times: ["00:00"] },
      timeoutMs: 300_000,
    }),
    defineJob({
      jobId: "search-index-merge",
      dumpName: "СлияниеИндексаППД",
      displayName: "Search index merge",
      methodName: "CommonModule.ПолнотекстовыйПоискСервер.СлияниеИндексаППД",
      handlerId: "search.merge-index",
      sourcePath: `${DUMP_ROOT}/СлияниеИндексаППД.xml`,
      schedulePath: `${DUMP_ROOT}/СлияниеИндексаППД/Ext/Schedule.xml`,
      dumpEnabled: true,
      cadence: { kind: "daily", times: ["01:00"] },
      timeoutMs: 900_000,
    }),
    defineJob({
      jobId: "search-index-update",
      dumpName: "ОбновлениеИндексаППД",
      displayName: "Search index update",
      methodName:
        "CommonModule.ПолнотекстовыйПоискСервер.ОбновлениеИндексаППД",
      handlerId: "search.update-index",
      sourcePath: `${DUMP_ROOT}/ОбновлениеИндексаППД.xml`,
      schedulePath: `${DUMP_ROOT}/ОбновлениеИндексаППД/Ext/Schedule.xml`,
      dumpEnabled: true,
      cadence: {
        kind: "interval",
        everySeconds: 60,
        anchorSecondsOfDay: 8 * 3600,
        repeatPauseSeconds: 0,
      },
      timeoutMs: 600_000,
    }),
    defineJob({
      jobId: "status-snapshot",
      dumpName: "СрезПлановогоВремени",
      displayName: "Planned-time status snapshot",
      methodName: "CommonModule.ОбщийЗадачи.СделатьСрезСтатусов",
      handlerId: "snapshot.status-slice",
      sourcePath: `${DUMP_ROOT}/СрезПлановогоВремени.xml`,
      schedulePath: `${DUMP_ROOT}/СрезПлановогоВремени/Ext/Schedule.xml`,
      dumpEnabled: true,
      cadence: { kind: "daily", times: ["17:10"] },
      timeoutMs: 600_000,
    }),
    defineJob({
      jobId: "telegram-bot-poll",
      dumpName: "TelegramПолучениеДанныхОтБота",
      displayName: "Telegram bot poll",
      methodName:
        "CommonModule.Telegram_Сервер.РегламентныйОпросБотаНаНовыеСообщения",
      handlerId: "telegram.poll-bot",
      sourcePath: `${DUMP_ROOT}/TelegramПолучениеДанныхОтБота.xml`,
      schedulePath: `${DUMP_ROOT}/TelegramПолучениеДанныхОтБота/Ext/Schedule.xml`,
      dumpEnabled: true,
      cadence: {
        kind: "interval",
        everySeconds: 300,
        anchorSecondsOfDay: 0,
        repeatPauseSeconds: 0,
      },
      timeoutMs: 60_000,
    }),
  ]);

export function resolveJobDefinitions(
  input?: readonly JobScheduleDefinition[] | undefined,
): readonly JobScheduleDefinition[] {
  const definitions = input ?? DUMP_JOB_DEFINITIONS;
  validateJobDefinitions(definitions);
  return Object.freeze(
    definitions.map((definition) =>
      Object.freeze({
        ...definition,
        cadence: freezeCadence(definition.cadence),
        timezone: Object.freeze({ ...definition.timezone }),
      }),
    ),
  );
}

function validateJobDefinitions(
  definitions: readonly JobScheduleDefinition[],
): void {
  if (!Array.isArray(definitions)) {
    failInvalid("definitions", "must-be-array");
  }
  const seen = new Set<string>();
  for (const definition of definitions) {
    const jobId = requireIdentifier(definition.jobId, "definitions.jobId");
    if (seen.has(jobId)) {
      failInvalid("definitions", "duplicate-job-id");
    }
    seen.add(jobId);
    requireBoundedText(definition.dumpName, "definitions.dumpName", 256);
    requireBoundedText(definition.displayName, "definitions.displayName", 256);
    requireBoundedText(definition.methodName, "definitions.methodName", 512);
    requireIdentifier(definition.handlerId, "definitions.handlerId");
    requireBoundedText(definition.sourcePath, "definitions.sourcePath", 512);
    if (definition.schedulePath !== null) {
      requireBoundedText(
        definition.schedulePath,
        "definitions.schedulePath",
        512,
      );
    }
    if (typeof definition.dumpEnabled !== "boolean") {
      failInvalid("definitions.dumpEnabled", "must-be-boolean");
    }
    validateCadence(definition.cadence);
    if (
      typeof definition.timezone.id !== "string" ||
      definition.timezone.id.length === 0 ||
      !Number.isInteger(definition.timezone.utcOffsetMinutes) ||
      definition.timezone.utcOffsetMinutes < -720 ||
      definition.timezone.utcOffsetMinutes > 840
    ) {
      failInvalid("definitions.timezone", "invalid-timezone");
    }
    for (const field of [
      "timeoutMs",
      "maxAttempts",
      "retryBackoffMs",
      "maxRetryBackoffMs",
      "leaseMs",
      "maxCatchUpSeconds",
    ] as const) {
      const value = definition[field];
      if (!Number.isSafeInteger(value) || value <= 0) {
        failInvalid(`definitions.${field}`, "must-be-positive-integer");
      }
    }
    if (definition.maxRetryBackoffMs < definition.retryBackoffMs) {
      failInvalid(
        "definitions.maxRetryBackoffMs",
        "must-not-be-smaller-than-retryBackoffMs",
      );
    }
    if (definition.lockingMode !== "exclusive-lease") {
      failInvalid("definitions.lockingMode", "must-be-exclusive-lease");
    }
    if (
      definition.idempotencyStrategy !== "scheduled-instant" &&
      definition.idempotencyStrategy !== "explicit-key"
    ) {
      failInvalid("definitions.idempotencyStrategy", "invalid-strategy");
    }
  }
}

function validateCadence(cadence: JobCadence): void {
  if (cadence.kind === "daily") {
    if (!Array.isArray(cadence.times) || cadence.times.length === 0) {
      failInvalid("definitions.cadence.times", "must-not-be-empty");
    }
    if (cadence.times.length > 8) {
      failInvalid("definitions.cadence.times", "too-many-times");
    }
    for (const time of cadence.times) {
      if (timeToSeconds(time) < 0) {
        failInvalid("definitions.cadence.times", "invalid-local-time");
      }
    }
    return;
  }
  if (cadence.kind !== "interval") {
    failInvalid("definitions.cadence.kind", "must-be-interval-or-daily");
  }
  if (
    !Number.isSafeInteger(cadence.everySeconds) ||
    cadence.everySeconds < 1 ||
    cadence.everySeconds > 86_400 ||
    86_400 % cadence.everySeconds !== 0
  ) {
    failInvalid(
      "definitions.cadence.everySeconds",
      "must-be-a-positive-divisor-of-86400",
    );
  }
  if (
    !Number.isSafeInteger(cadence.anchorSecondsOfDay) ||
    cadence.anchorSecondsOfDay < 0 ||
    cadence.anchorSecondsOfDay >= 86_400
  ) {
    failInvalid("definitions.cadence.anchorSecondsOfDay", "invalid-anchor");
  }
  if (
    !Number.isSafeInteger(cadence.repeatPauseSeconds) ||
    cadence.repeatPauseSeconds < 0 ||
    cadence.repeatPauseSeconds > 86_400
  ) {
    failInvalid(
      "definitions.cadence.repeatPauseSeconds",
      "invalid-repeat-pause",
    );
  }
}

function timeToSeconds(value: string): number {
  const match = /^([01][0-9]|2[0-3]):([0-5][0-9])$/.exec(value);
  if (match === null) return -1;
  return Number(match[1]) * 3600 + Number(match[2]) * 60;
}

function secondsToTime(seconds: number): string {
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`;
}

export function formatCadence(cadence: JobCadence): string {
  if (cadence.kind === "daily") {
    return `daily at ${cadence.times.join(", ")}`;
  }
  const anchor =
    cadence.anchorSecondsOfDay === 0
      ? ""
      : ` from ${secondsToTime(cadence.anchorSecondsOfDay)}`;
  const pause =
    cadence.repeatPauseSeconds === 0
      ? ""
      : ` with ${cadence.repeatPauseSeconds}s pause`;
  return `every ${cadence.everySeconds}s${anchor}${pause}`;
}

// ---------------------------------------------------------------------------
// Deterministic schedule computation
// ---------------------------------------------------------------------------

const DAY_MS = 86_400_000;

function offsetMs(timezone: JobTimezone): number {
  return timezone.utcOffsetMinutes * 60_000;
}

// START_CONTRACT: computeScheduledInstants
// INPUTS: A validated definition, an exclusive lower bound and an inclusive upper bound.
// OUTPUTS: Sorted canonical UTC instants strictly after `after` and at or before `until`.
// ERRORS: BACKGROUNDJOBS_INVALID_INPUT for malformed bounds or an unusable definition.
// END_CONTRACT: computeScheduledInstants
export function computeScheduledInstants(
  definition: JobScheduleDefinition,
  after: UtcTimestamp,
  until: UtcTimestamp,
): readonly UtcTimestamp[] {
  const afterMs = Date.parse(requireTimestamp(after, "after"));
  const untilMs = Date.parse(requireTimestamp(until, "until"));
  if (untilMs <= afterMs) return Object.freeze([]);
  const offset = offsetMs(definition.timezone);
  const localAfter = afterMs + offset;
  const localUntil = untilMs + offset;
  const results: number[] = [];
  if (definition.cadence.kind === "interval") {
    const everyMs =
      (definition.cadence.everySeconds +
        definition.cadence.repeatPauseSeconds) *
      1000;
    const dayStartLocal = Math.floor(localAfter / DAY_MS) * DAY_MS;
    let firstAnchor =
      dayStartLocal + definition.cadence.anchorSecondsOfDay * 1000;
    if (firstAnchor <= localAfter) {
      firstAnchor +=
        (Math.floor((localAfter - firstAnchor) / everyMs) + 1) * everyMs;
    }
    const steps = Math.floor((localUntil - firstAnchor) / everyMs);
    for (let step = 0; step <= steps; step += 1) {
      results.push(firstAnchor + step * everyMs - offset);
    }
  } else {
    const dayStartLocal = Math.floor(localAfter / DAY_MS) * DAY_MS;
    const horizonDays = Math.min(
      367,
      Math.ceil((localUntil - dayStartLocal) / DAY_MS),
    );
    for (let day = 0; day <= horizonDays; day += 1) {
      for (const time of definition.cadence.times) {
        const candidate =
          dayStartLocal +
          day * DAY_MS +
          timeToSeconds(time) * 1000 -
          offset;
        if (candidate > afterMs && candidate <= untilMs) {
          results.push(candidate);
        }
      }
    }
  }
  results.sort((left, right) => left - right);
  return Object.freeze(
    results.map((instant) => toUtcTimestamp(new Date(instant))),
  );
}

// START_CONTRACT: computeNextJobRuns
// INPUTS: A definition, a strict lower bound and a bounded run count (1..50).
// OUTPUTS: The next canonical UTC run instants, deterministically ordered.
// ERRORS: BACKGROUNDJOBS_INVALID_INPUT for malformed bounds/count or schedule.
// END_CONTRACT: computeNextJobRuns
export function computeNextJobRuns(
  definition: JobScheduleDefinition,
  after: UtcTimestamp,
  count = 3,
): readonly UtcTimestamp[] {
  const normalized = requireTimestamp(after, "after");
  if (!Number.isSafeInteger(count) || count < 1 || count > 50) {
    failInvalid("count", "must-be-an-integer-between-1-and-50");
  }
  const afterMs = Date.parse(normalized);
  const perRunMs =
    definition.cadence.kind === "daily"
      ? DAY_MS / Math.max(1, definition.cadence.times.length)
      : (definition.cadence.everySeconds +
          definition.cadence.repeatPauseSeconds) *
        1000;
  const horizonMs = Math.min(
    400 * DAY_MS,
    Math.max(8 * DAY_MS, Math.ceil(count * perRunMs * 2)),
  );
  const until = toUtcTimestamp(new Date(afterMs + horizonMs));
  return Object.freeze(
    computeScheduledInstants(definition, normalized, until).slice(0, count),
  );
}

export function businessDateOf(
  instant: UtcTimestamp,
  timezone: JobTimezone,
): string {
  const localMs = Date.parse(requireTimestamp(instant, "instant")) + offsetMs(timezone);
  return new Date(localMs).toISOString().slice(0, 10);
}

// ---------------------------------------------------------------------------
// Run aggregate
// ---------------------------------------------------------------------------

export const JOB_RUN_STATES = Object.freeze([
  "pending",
  "running",
  "succeeded",
  "failed",
  "retrying",
  "dead-letter",
  "cancelled",
] as const);

export type JobRunState = (typeof JOB_RUN_STATES)[number];

const TERMINAL_JOB_RUN_STATES: ReadonlySet<JobRunState> = new Set([
  "succeeded",
  "failed",
  "dead-letter",
  "cancelled",
]);

export interface JobLease {
  readonly workerId: string;
  readonly expiresAt: UtcTimestamp;
}

export interface JobRunHistoryEntry {
  readonly state: JobRunState;
  readonly at: UtcTimestamp;
  readonly attempt: number;
  readonly workerId: string | null;
  readonly errorCode: JobRunErrorCode | null;
  /** Bounded operational reason (for example cancel-requested or lease-expired); never a message. */
  readonly reason: string | null;
}

export interface JobRunRecord {
  readonly id: string;
  readonly jobId: string;
  readonly trigger: JobRunTrigger;
  readonly scheduledInstant: UtcTimestamp | null;
  readonly state: JobRunState;
  readonly attempt: number;
  readonly maxAttempts: number;
  readonly retryBackoffMs: number;
  readonly maxRetryBackoffMs: number;
  readonly leaseMs: number;
  readonly workerId: string | null;
  readonly lease: JobLease | null;
  readonly startedAt: UtcTimestamp | null;
  readonly finishedAt: UtcTimestamp | null;
  readonly nextAttemptAt: UtcTimestamp | null;
  readonly errorCode: JobRunErrorCode | null;
  readonly idempotencyKey: string;
  readonly cancelRequested: boolean;
  readonly history: readonly JobRunHistoryEntry[];
  readonly createdAt: UtcTimestamp;
  readonly updatedAt: UtcTimestamp;
  readonly version: number;
}

export interface JobRunFilter {
  readonly jobId?: string | undefined;
  readonly state?: JobRunState | readonly JobRunState[] | undefined;
  readonly limit?: number | undefined;
}

export interface EnqueueJobRunInput {
  readonly id: string;
  readonly jobId: string;
  readonly trigger: JobRunTrigger;
  readonly scheduledInstant?: UtcTimestamp | null | undefined;
  readonly idempotencyKey: string;
  readonly maxAttempts: number;
  readonly retryBackoffMs: number;
  readonly maxRetryBackoffMs: number;
  readonly leaseMs: number;
  readonly at: UtcTimestamp;
}

export interface EnqueueJobRunResult {
  readonly run: JobRunRecord;
  readonly created: boolean;
}

export interface ClaimDueRunInput {
  readonly workerId: string;
  readonly at: UtcTimestamp;
  readonly jobIds?: readonly string[] | undefined;
}

export interface RenewJobLeaseInput {
  readonly runId: string;
  readonly workerId: string;
  readonly at: UtcTimestamp;
}

export interface ReleaseJobRunInput {
  readonly runId: string;
  readonly workerId: string;
  readonly at: UtcTimestamp;
  readonly outcome: "succeeded" | "failed";
  readonly errorCode?: JobRunErrorCode | null | undefined;
  readonly retryable?: boolean | undefined;
}

export interface RecoverExpiredLeasesInput {
  readonly at: UtcTimestamp;
}

export interface RequestJobCancellationInput {
  readonly runId: string;
  readonly at: UtcTimestamp;
  readonly actorId: string;
}

/**
 * Persistence port. A PostgreSQL adapter must implement `claimDueRun` as one transaction:
 *   SELECT id FROM job_runs
 *    WHERE state IN ('pending','retrying') AND (next_attempt_at IS NULL OR next_attempt_at <= $1)
 *    ORDER BY scheduled_instant NULLS LAST, created_at
 *    FOR UPDATE SKIP LOCKED LIMIT 1;
 * then update that row to running with worker/lease and insert history atomically. `releaseRun`
 * and `requestCancellation` apply the same row lock so two workers can never hold one run.
 */
export interface JobRunRepository {
  readonly findRun: (runId: string) => Promise<JobRunRecord | null>;
  readonly findRunBySchedule: (
    jobId: string,
    scheduledInstant: UtcTimestamp,
  ) => Promise<JobRunRecord | null>;
  readonly findRunByKey: (
    jobId: string,
    idempotencyKey: string,
  ) => Promise<JobRunRecord | null>;
  readonly listRuns: (
    filter?: JobRunFilter,
  ) => Promise<readonly JobRunRecord[]>;
}

export interface JobLockStore {
  readonly enqueueRun: (
    input: EnqueueJobRunInput,
  ) => Promise<EnqueueJobRunResult>;
  readonly claimDueRun: (
    input: ClaimDueRunInput,
  ) => Promise<JobRunRecord | null>;
  readonly renewLease: (
    input: RenewJobLeaseInput,
  ) => Promise<JobRunRecord | null>;
  readonly releaseRun: (
    input: ReleaseJobRunInput,
  ) => Promise<JobRunRecord>;
  readonly recoverExpiredLeases: (
    input: RecoverExpiredLeasesInput,
  ) => Promise<readonly JobRunRecord[]>;
  readonly requestCancellation: (
    input: RequestJobCancellationInput,
  ) => Promise<JobRunRecord>;
}

export interface JobStore extends JobRunRepository, JobLockStore {}

function emptyStateCounts(): Record<JobRunState, number> {
  return {
    pending: 0,
    running: 0,
    succeeded: 0,
    failed: 0,
    retrying: 0,
    "dead-letter": 0,
    cancelled: 0,
  };
}

function snapshotRun(run: JobRunRecord): JobRunRecord {
  return Object.freeze({
    ...run,
    lease: run.lease === null ? null : Object.freeze({ ...run.lease }),
    history: Object.freeze(
      run.history.map((entry) => Object.freeze({ ...entry })),
    ),
  });
}

function appendHistory(
  run: JobRunRecord,
  entry: JobRunHistoryEntry,
): readonly JobRunHistoryEntry[] {
  return Object.freeze([...run.history, Object.freeze({ ...entry })]);
}

function retryBackoffMs(run: JobRunRecord): number {
  const exponent = Math.max(0, run.attempt - 1);
  return Math.min(
    run.retryBackoffMs * 2 ** exponent,
    run.maxRetryBackoffMs,
  );
}

function isRunDue(run: JobRunRecord, nowMs: number): boolean {
  if (run.state === "pending") return true;
  if (run.state !== "retrying" || run.nextAttemptAt === null) return false;
  return Date.parse(run.nextAttemptAt) <= nowMs;
}

function compareRuns(left: JobRunRecord, right: JobRunRecord): number {
  const leftKey = left.scheduledInstant ?? left.createdAt;
  const rightKey = right.scheduledInstant ?? right.createdAt;
  if (leftKey !== rightKey) return leftKey < rightKey ? -1 : 1;
  if (left.createdAt !== right.createdAt) {
    return left.createdAt < right.createdAt ? -1 : 1;
  }
  if (left.id === right.id) return 0;
  return left.id < right.id ? -1 : 1;
}

class AsyncMutex {
  private tail: Promise<void> = Promise.resolve();

  async run<T>(operation: () => Promise<T> | T): Promise<T> {
    const previous = this.tail;
    let release: () => void = () => undefined;
    this.tail = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    try {
      return await operation();
    } finally {
      release();
    }
  }
}

// START_CONTRACT: createInMemoryJobStore
// INPUTS: None; every method validates its typed input at runtime.
// OUTPUTS: Lock-safe in-memory JobStore with unique (job, instant) and (job, key) indexes.
// ERRORS: BACKGROUNDJOBS_INVALID_INPUT / BACKGROUNDJOBS_POLICY_VIOLATION for invalid transitions.
// END_CONTRACT: createInMemoryJobStore
export function createInMemoryJobStore(): JobStore {
  const runs = new Map<string, JobRunRecord>();
  const scheduleIndex = new Map<string, string>();
  const idempotencyIndex = new Map<string, string>();
  const mutex = new AsyncMutex();

  const scheduleKey = (jobId: string, instant: UtcTimestamp): string =>
    `${jobId}\u0000${instant}`;
  const idempotencyKey = (jobId: string, key: string): string =>
    `${jobId}\u0000${key}`;

  const put = (run: JobRunRecord): JobRunRecord => {
    runs.set(run.id, run);
    if (run.scheduledInstant !== null) {
      scheduleIndex.set(scheduleKey(run.jobId, run.scheduledInstant), run.id);
    }
    idempotencyIndex.set(
      idempotencyKey(run.jobId, run.idempotencyKey),
      run.id,
    );
    return snapshotRun(run);
  };

  const requireExisting = (runId: string): JobRunRecord => {
    const run = runs.get(runId);
    if (run === undefined) {
      failInvalid("runId", "run-not-found");
    }
    return run;
  };

  return Object.freeze({
    findRun: async (runId: string): Promise<JobRunRecord | null> => {
      const run = runs.get(requireIdentifier(runId, "runId"));
      return run === undefined ? null : snapshotRun(run);
    },

    findRunBySchedule: async (
      jobId: string,
      scheduledInstant: UtcTimestamp,
    ): Promise<JobRunRecord | null> => {
      const normalizedJob = requireIdentifier(jobId, "jobId");
      const normalizedInstant = requireTimestamp(
        scheduledInstant,
        "scheduledInstant",
      );
      const runId = scheduleIndex.get(
        scheduleKey(normalizedJob, normalizedInstant),
      );
      const run = runId === undefined ? undefined : runs.get(runId);
      return run === undefined ? null : snapshotRun(run);
    },

    findRunByKey: async (
      jobId: string,
      key: string,
    ): Promise<JobRunRecord | null> => {
      const normalizedJob = requireIdentifier(jobId, "jobId");
      const normalizedKey = requireIdentifier(key, "idempotencyKey");
      const runId = idempotencyIndex.get(
        idempotencyKey(normalizedJob, normalizedKey),
      );
      const run = runId === undefined ? undefined : runs.get(runId);
      return run === undefined ? null : snapshotRun(run);
    },

    listRuns: async (
      filter: JobRunFilter = {},
    ): Promise<readonly JobRunRecord[]> => {
      const limit = normalizeLimit(filter.limit, 100, 500);
      const stateFilter =
        filter.state === undefined
          ? null
          : Array.isArray(filter.state)
            ? new Set(filter.state)
            : new Set([filter.state]);
      const matches = [...runs.values()]
        .filter(
          (run) =>
            (filter.jobId === undefined || run.jobId === filter.jobId) &&
            (stateFilter === null || stateFilter.has(run.state)),
        )
        .sort((left, right) => {
          if (left.createdAt !== right.createdAt) {
            return left.createdAt < right.createdAt ? 1 : -1;
          }
          return left.id < right.id ? 1 : left.id > right.id ? -1 : 0;
        })
        .slice(0, limit);
      return Object.freeze(matches.map(snapshotRun));
    },

    enqueueRun: async (
      input: EnqueueJobRunInput,
    ): Promise<EnqueueJobRunResult> =>
      mutex.run(async () => {
        const id = requireIdentifier(input.id, "id");
        const jobId = requireIdentifier(input.jobId, "jobId");
        const key = requireIdentifier(input.idempotencyKey, "idempotencyKey");
        const at = requireTimestamp(input.at, "at");
        const scheduledInstant =
          input.scheduledInstant === undefined ||
          input.scheduledInstant === null
            ? null
            : requireTimestamp(input.scheduledInstant, "scheduledInstant");
        if (input.trigger !== "scheduled" && input.trigger !== "manual") {
          failInvalid("trigger", "must-be-scheduled-or-manual");
        }
        if (input.trigger === "scheduled" && scheduledInstant === null) {
          failInvalid("scheduledInstant", "required-for-scheduled-run");
        }
        requirePositiveInteger(input.maxAttempts, "maxAttempts", 100);
        requirePositiveInteger(
          input.retryBackoffMs,
          "retryBackoffMs",
          Number.MAX_SAFE_INTEGER,
        );
        requirePositiveInteger(
          input.maxRetryBackoffMs,
          "maxRetryBackoffMs",
          Number.MAX_SAFE_INTEGER,
        );
        requirePositiveInteger(input.leaseMs, "leaseMs", Number.MAX_SAFE_INTEGER);
        if (runs.has(id)) {
          failInvalid("id", "duplicate-run-id");
        }
        if (scheduledInstant !== null) {
          const existingId = scheduleIndex.get(
            scheduleKey(jobId, scheduledInstant),
          );
          if (existingId !== undefined) {
            return {
              run: snapshotRun(requireExisting(existingId)),
              created: false,
            };
          }
        }
        const existingKeyId = idempotencyIndex.get(
          idempotencyKey(jobId, key),
        );
        if (existingKeyId !== undefined) {
          return {
            run: snapshotRun(requireExisting(existingKeyId)),
            created: false,
          };
        }
        const run: JobRunRecord = {
          id,
          jobId,
          trigger: input.trigger,
          scheduledInstant,
          state: "pending",
          attempt: 0,
          maxAttempts: input.maxAttempts,
          retryBackoffMs: input.retryBackoffMs,
          maxRetryBackoffMs: input.maxRetryBackoffMs,
          leaseMs: input.leaseMs,
          workerId: null,
          lease: null,
          startedAt: null,
          finishedAt: null,
          nextAttemptAt: null,
          errorCode: null,
          idempotencyKey: key,
          cancelRequested: false,
          history: Object.freeze([
            Object.freeze({
              state: "pending" as const,
              at,
              attempt: 0,
              workerId: null,
              errorCode: null,
              reason: null,
            }),
          ]),
          createdAt: at,
          updatedAt: at,
          version: 1,
        };
        return { run: put(run), created: true };
      }),

    claimDueRun: async (
      input: ClaimDueRunInput,
    ): Promise<JobRunRecord | null> =>
      mutex.run(async () => {
        // START_BLOCK_CLAIM_RUN
        const workerId = requireIdentifier(input.workerId, "workerId");
        const at = requireTimestamp(input.at, "at");
        const nowMs = Date.parse(at);
        const jobIds =
          input.jobIds === undefined
            ? null
            : new Set(input.jobIds.map((value) => requireIdentifier(value, "jobIds")));
        const candidate = [...runs.values()]
          .filter(
            (run) =>
              isRunDue(run, nowMs) &&
              (jobIds === null || jobIds.has(run.jobId)),
          )
          .sort(compareRuns)[0];
        if (candidate === undefined) return null;
        const attempt = candidate.attempt + 1;
        const next: JobRunRecord = {
          ...candidate,
          state: "running",
          attempt,
          workerId,
          lease: Object.freeze({
            workerId,
            expiresAt: toUtcTimestamp(new Date(nowMs + candidate.leaseMs)),
          }),
          startedAt: at,
          finishedAt: null,
          nextAttemptAt: null,
          errorCode: null,
          updatedAt: at,
          version: candidate.version + 1,
          history: appendHistory(candidate, {
            state: "running",
            at,
            attempt,
            workerId,
            errorCode: null,
            reason: null,
          }),
        };
        return put(next);
        // END_BLOCK_CLAIM_RUN
      }),

    renewLease: async (
      input: RenewJobLeaseInput,
    ): Promise<JobRunRecord | null> =>
      mutex.run(async () => {
        const runId = requireIdentifier(input.runId, "runId");
        const workerId = requireIdentifier(input.workerId, "workerId");
        const at = requireTimestamp(input.at, "at");
        const run = runs.get(runId);
        if (
          run === undefined ||
          run.state !== "running" ||
          run.lease === null ||
          run.lease.workerId !== workerId
        ) {
          return null;
        }
        if (Date.parse(at) >= Date.parse(run.lease.expiresAt)) {
          return null;
        }
        const next: JobRunRecord = {
          ...run,
          lease: Object.freeze({
            workerId,
            expiresAt: toUtcTimestamp(new Date(Date.parse(at) + run.leaseMs)),
          }),
          updatedAt: at,
          version: run.version + 1,
        };
        return put(next);
      }),

    releaseRun: async (
      input: ReleaseJobRunInput,
    ): Promise<JobRunRecord> =>
      mutex.run(async () => {
        const runId = requireIdentifier(input.runId, "runId");
        const workerId = requireIdentifier(input.workerId, "workerId");
        const at = requireTimestamp(input.at, "at");
        if (input.outcome !== "succeeded" && input.outcome !== "failed") {
          failInvalid("outcome", "must-be-succeeded-or-failed");
        }
        const run = requireExisting(runId);
        if (
          run.state !== "running" ||
          run.lease === null ||
          run.lease.workerId !== workerId
        ) {
          failPolicy("runId", "lease-not-held");
        }
        const errorCode =
          input.errorCode === undefined || input.errorCode === null
            ? null
            : input.errorCode;
        if (errorCode !== null && !isJobRunErrorCode(errorCode)) {
          failInvalid("errorCode", "not-a-bounded-run-error-code");
        }
        const retryable = input.retryable ?? true;
        let next: JobRunRecord;
        if (run.cancelRequested) {
          next = terminalRun(run, "cancelled", at, "JOB_CANCELLED", "cancelled");
        } else if (input.outcome === "succeeded") {
          next = terminalRun(run, "succeeded", at, null, null);
        } else if (!retryable) {
          next = terminalRun(
            run,
            "failed",
            at,
            errorCode ?? "JOB_HANDLER_FAILED",
            "non-retryable",
          );
        } else if (run.attempt >= run.maxAttempts) {
          next = terminalRun(
            run,
            "dead-letter",
            at,
            errorCode ?? "JOB_HANDLER_FAILED",
            "max-attempts-exhausted",
          );
        } else {
          const delay = retryBackoffMs(run);
          next = {
            ...run,
            state: "retrying",
            lease: null,
            nextAttemptAt: toUtcTimestamp(new Date(Date.parse(at) + delay)),
            finishedAt: null,
            errorCode: errorCode ?? "JOB_HANDLER_FAILED",
            updatedAt: at,
            version: run.version + 1,
            history: appendHistory(run, {
              state: "retrying",
              at,
              attempt: run.attempt,
              workerId,
              errorCode: errorCode ?? "JOB_HANDLER_FAILED",
              reason: "retry-scheduled",
            }),
          };
        }
        return put(next);
      }),

    recoverExpiredLeases: async (
      input: RecoverExpiredLeasesInput,
    ): Promise<readonly JobRunRecord[]> =>
      mutex.run(async () => {
        const at = requireTimestamp(input.at, "at");
        const nowMs = Date.parse(at);
        const recovered: JobRunRecord[] = [];
        for (const run of runs.values()) {
          if (run.state !== "running" || run.lease === null) continue;
          if (Date.parse(run.lease.expiresAt) > nowMs) continue;
          let next: JobRunRecord;
          if (run.cancelRequested) {
            next = terminalRun(
              run,
              "cancelled",
              at,
              "JOB_CANCELLED",
              "lease-expired",
            );
          } else if (run.attempt >= run.maxAttempts) {
            next = terminalRun(
              run,
              "dead-letter",
              at,
              "JOB_LEASE_EXPIRED",
              "lease-expired",
            );
          } else {
            next = {
              ...run,
              state: "retrying",
              lease: null,
              nextAttemptAt: at,
              finishedAt: null,
              errorCode: "JOB_LEASE_EXPIRED",
              updatedAt: at,
              version: run.version + 1,
              history: appendHistory(run, {
                state: "retrying",
                at,
                attempt: run.attempt,
                workerId: run.lease.workerId,
                errorCode: "JOB_LEASE_EXPIRED",
                reason: "lease-expired",
              }),
            };
          }
          recovered.push(put(next));
        }
        recovered.sort(compareRuns);
        return Object.freeze(recovered);
      }),

    requestCancellation: async (
      input: RequestJobCancellationInput,
    ): Promise<JobRunRecord> =>
      mutex.run(async () => {
        const runId = requireIdentifier(input.runId, "runId");
        const at = requireTimestamp(input.at, "at");
        requireIdentifier(input.actorId, "actorId");
        const run = requireExisting(runId);
        if (TERMINAL_JOB_RUN_STATES.has(run.state)) {
          failPolicy("runId", "run-terminal");
        }
        let next: JobRunRecord;
        if (run.state === "pending" || run.state === "retrying") {
          next = terminalRun(run, "cancelled", at, "JOB_CANCELLED", "cancelled");
        } else {
          next = {
            ...run,
            cancelRequested: true,
            updatedAt: at,
            version: run.version + 1,
            history: appendHistory(run, {
              state: "running",
              at,
              attempt: run.attempt,
              workerId: run.workerId,
              errorCode: null,
              reason: "cancel-requested",
            }),
          };
        }
        return put(next);
      }),
  });
}

function terminalRun(
  run: JobRunRecord,
  state: Extract<
    JobRunState,
    "succeeded" | "failed" | "dead-letter" | "cancelled"
  >,
  at: UtcTimestamp,
  errorCode: JobRunErrorCode | null,
  reason: string | null,
): JobRunRecord {
  return {
    ...run,
    state,
    lease: null,
    nextAttemptAt: null,
    finishedAt: at,
    errorCode,
    updatedAt: at,
    version: run.version + 1,
    history: appendHistory(run, {
      state,
      at,
      attempt: run.attempt,
      workerId: run.workerId,
      errorCode,
      reason,
    }),
  };
}

// ---------------------------------------------------------------------------
// Daily snapshots
// ---------------------------------------------------------------------------

export interface DailySnapshotTotals {
  readonly planMinutes: Minutes;
  readonly factMinutes: Minutes;
  readonly closedTaskCount: number;
}

export interface DailySnapshot {
  readonly businessDate: string;
  readonly planMinutes: Minutes;
  readonly factMinutes: Minutes;
  readonly closedTaskCount: number;
  readonly capturedAt: UtcTimestamp;
}

export interface SnapshotTotalsSource {
  readonly totalsFor: (input: {
    readonly businessDate: string;
    readonly at: UtcTimestamp;
  }) => Promise<DailySnapshotTotals>;
}

export interface DailySnapshotStore {
  readonly upsert: (snapshot: DailySnapshot) => Promise<{
    readonly snapshot: DailySnapshot;
    readonly created: boolean;
  }>;
  readonly find: (businessDate: string) => Promise<DailySnapshot | null>;
  readonly list: () => Promise<readonly DailySnapshot[]>;
}

export interface SnapshotService {
  readonly capture: (input: {
    readonly businessDate: string;
    readonly totals: DailySnapshotTotals;
    readonly at?: UtcTimestamp | undefined;
  }) => Promise<DailySnapshot>;
  readonly captureFromSource: (input: {
    readonly businessDate: string;
    readonly at: UtcTimestamp;
  }) => Promise<DailySnapshot>;
  readonly get: (businessDate: string) => Promise<DailySnapshot | null>;
}

const BUSINESS_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function requireBusinessDate(value: unknown): string {
  if (
    typeof value !== "string" ||
    !BUSINESS_DATE_PATTERN.test(value) ||
    new Date(`${value}T00:00:00.000Z`).toISOString().slice(0, 10) !== value
  ) {
    failInvalid("businessDate", "must-be-a-canonical-YYYY-MM-DD-date");
  }
  return value;
}

function requireClosedTaskCount(value: unknown): number {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < 0
  ) {
    failInvalid("closedTaskCount", "must-be-a-non-negative-safe-integer");
  }
  return value;
}

function normalizeSnapshotTotals(totals: DailySnapshotTotals): DailySnapshotTotals {
  try {
    return Object.freeze({
      planMinutes: parseMinutes(totals.planMinutes),
      factMinutes: parseMinutes(totals.factMinutes),
      closedTaskCount: requireClosedTaskCount(totals.closedTaskCount),
    });
  } catch (error) {
    if (isBackgroundJobsError(error)) throw error;
    throw new BackgroundJobsError(
      "BACKGROUNDJOBS_INVALID_INPUT",
      "The background-jobs input is invalid.",
      { field: "totals", reason: "invalid-snapshot-totals", cause: error },
    );
  }
}

export function createInMemorySnapshotStore(): DailySnapshotStore {
  const snapshots = new Map<string, DailySnapshot>();
  return Object.freeze({
    upsert: async (snapshot: DailySnapshot) => {
      const businessDate = requireBusinessDate(snapshot.businessDate);
      const existing = snapshots.get(businessDate);
      if (existing !== undefined) {
        return { snapshot: Object.freeze({ ...existing }), created: false };
      }
      const stored = Object.freeze({ ...normalizeSnapshotTotals(snapshot), businessDate, capturedAt: requireTimestamp(snapshot.capturedAt, "capturedAt") });
      snapshots.set(businessDate, stored);
      return { snapshot: Object.freeze({ ...stored }), created: true };
    },
    find: async (businessDate: string) => {
      const stored = snapshots.get(requireBusinessDate(businessDate));
      return stored === undefined ? null : Object.freeze({ ...stored });
    },
    list: async () =>
      Object.freeze(
        [...snapshots.values()]
          .sort((left, right) =>
            left.businessDate < right.businessDate ? -1 : 1,
          )
          .map((snapshot) => Object.freeze({ ...snapshot })),
      ),
  });
}

export interface SnapshotServiceOptions {
  readonly store: DailySnapshotStore;
  readonly source?: SnapshotTotalsSource | undefined;
  readonly clock?: Clock | undefined;
  readonly logger?: JobLogger | undefined;
}

// START_CONTRACT: createSnapshotService
// INPUTS: Injected snapshot store, optional totals source, clock and marker logger.
// OUTPUTS: Idempotent per-business-date snapshot writer/reader with only fixed log markers.
// ERRORS: BACKGROUNDJOBS_INVALID_INPUT for malformed dates/totals; POLICY for a missing source.
// END_CONTRACT: createSnapshotService
export function createSnapshotService(
  options: SnapshotServiceOptions,
): SnapshotService {
  const clock = options.clock ?? SYSTEM_CLOCK;
  const logger = options.logger ?? NOOP_JOB_LOGGER;

  const capture = async (input: {
    readonly businessDate: string;
    readonly totals: DailySnapshotTotals;
    readonly at?: UtcTimestamp | undefined;
  }): Promise<DailySnapshot> => {
    // START_BLOCK_WRITE_SNAPSHOT
    const businessDate = requireBusinessDate(input.businessDate);
    const totals = normalizeSnapshotTotals(input.totals);
    const at =
      input.at === undefined
        ? readClock(clock)
        : requireTimestamp(input.at, "at");
    const result = await options.store.upsert({
      businessDate,
      planMinutes: totals.planMinutes,
      factMinutes: totals.factMinutes,
      closedTaskCount: totals.closedTaskCount,
      capturedAt: at,
    });
    if (result.created) {
      logMarker(logger, "info", JOB_LOG_MARKERS.writeSnapshot);
    }
    return result.snapshot;
    // END_BLOCK_WRITE_SNAPSHOT
  };

  return Object.freeze({
    capture,
    captureFromSource: async (input: {
      readonly businessDate: string;
      readonly at: UtcTimestamp;
    }): Promise<DailySnapshot> => {
      if (options.source === undefined) {
        failPolicy("source", "snapshot-source-unavailable");
      }
      const businessDate = requireBusinessDate(input.businessDate);
      const at = requireTimestamp(input.at, "at");
      const totals = await options.source.totalsFor({ businessDate, at });
      return capture({ businessDate, totals, at });
    },
    get: async (businessDate: string) =>
      options.store.find(requireBusinessDate(businessDate)),
  });
}

// ---------------------------------------------------------------------------
// Injected handler ports and registry
// ---------------------------------------------------------------------------

export interface JobHandlerContext {
  readonly jobId: string;
  readonly runId: string;
  readonly trigger: JobRunTrigger;
  readonly scheduledInstant: UtcTimestamp | null;
  readonly businessDate: string;
  readonly attempt: number;
  readonly workerId: string;
  readonly startedAt: UtcTimestamp;
  readonly now: UtcTimestamp;
  readonly at: UtcTimestamp;
}

export type JobHandler = (context: JobHandlerContext) => Promise<void>;

export interface JobHandlersRegistry {
  readonly resolve: (handlerId: string) => JobHandler | null;
  readonly has: (handlerId: string) => boolean;
  readonly handlerIds: () => readonly string[];
}

export function createJobHandlersRegistry(
  entries: Readonly<Record<string, JobHandler>>,
): JobHandlersRegistry {
  const handlers = new Map<string, JobHandler>();
  for (const [handlerId, handler] of Object.entries(entries)) {
    requireIdentifier(handlerId, "handlerId");
    if (typeof handler !== "function") {
      failInvalid("handlers", "must-contain-functions");
    }
    handlers.set(handlerId, handler);
  }
  return Object.freeze({
    resolve: (handlerId: string) => handlers.get(handlerId) ?? null,
    has: (handlerId: string) => handlers.has(handlerId),
    handlerIds: () => Object.freeze([...handlers.keys()]),
  });
}

export interface JobHookInput {
  readonly jobId: string;
  readonly at: UtcTimestamp;
  readonly businessDate: string;
}

export type JobHook = (input: JobHookInput) => Promise<void>;

/** M-041 boundary: the adapter performs one bounded inbound-mail sync pass. */
export interface MailSyncPort {
  readonly syncDueMail: JobHook;
}

/** M-041 boundary: the adapter flushes due queued outbound mail (one-minute cadence). */
export interface MailSendPort {
  readonly sendQueuedMail: JobHook;
}

/** M-042 boundary: the adapter polls the Telegram bot for new messages. */
export interface TelegramPollPort {
  readonly pollBotUpdates: JobHook;
}

/** M-040 boundary: the adapter dispatches due outbox notifications. */
export interface NotificationDispatchPort {
  readonly dispatchDueNotifications: JobHook;
}

export interface ReminderDispatchPort {
  readonly dispatchDueReminders: JobHook;
}

/** M-044 boundary: search-index maintenance hooks. */
export interface SearchIndexPort {
  readonly updateIndex: JobHook;
  readonly mergeIndex: JobHook;
}

/** Operational jobs owned by planned modules; hooks stay narrow and payload-free. */
export interface OperationalJobPorts {
  readonly sendDailyStatusReport: JobHook;
  readonly fillAccessRestrictionData: JobHook;
  readonly controlRegistrationLog: JobHook;
  readonly sendScheduleGapNotifications: JobHook;
  readonly checkLateComments: JobHook;
}

export interface JobHandlerDependencies {
  readonly mailSync: MailSyncPort;
  readonly mailSend: MailSendPort;
  readonly telegram: TelegramPollPort;
  readonly notifications: NotificationDispatchPort;
  readonly reminders: ReminderDispatchPort;
  readonly searchIndex: SearchIndexPort;
  readonly operational: OperationalJobPorts;
  readonly snapshots: SnapshotService;
  readonly snapshotSource: SnapshotTotalsSource;
}

function createSnapshotHandler(
  snapshots: SnapshotService,
  source: SnapshotTotalsSource,
): JobHandler {
  return async (context: JobHandlerContext): Promise<void> => {
    const at = context.scheduledInstant ?? context.now;
    const totals = await source.totalsFor({
      businessDate: context.businessDate,
      at,
    });
    await snapshots.capture({
      businessDate: context.businessDate,
      totals,
      at,
    });
  };
}

// START_CONTRACT: createJobHandlers
// INPUTS: Injected M-040/M-041/M-042/M-044 and operational ports plus snapshot services.
// OUTPUTS: Registry covering every handler id referenced by DUMP_JOB_DEFINITIONS.
// ERRORS: BACKGROUNDJOBS_INVALID_INPUT when a dependency is missing or malformed.
// END_CONTRACT: createJobHandlers
export function createJobHandlers(
  dependencies: JobHandlerDependencies,
): JobHandlersRegistry {
  const snapshotHandler = createSnapshotHandler(
    dependencies.snapshots,
    dependencies.snapshotSource,
  );
  return createJobHandlersRegistry({
    "mail.send-queued": dependencies.mailSend.sendQueuedMail,
    "mail.sync-inbound": dependencies.mailSync.syncDueMail,
    "telegram.poll-bot": dependencies.telegram.pollBotUpdates,
    "notifications.daily-status-report":
      dependencies.operational.sendDailyStatusReport,
    "access.fill-restriction-data":
      dependencies.operational.fillAccessRestrictionData,
    "snapshot.daily-task-slice": snapshotHandler,
    "snapshot.status-slice": snapshotHandler,
    "audit.registration-log-control":
      dependencies.operational.controlRegistrationLog,
    "search.update-index": dependencies.searchIndex.updateIndex,
    "reminders.event-reminders": dependencies.reminders.dispatchDueReminders,
    "notifications.schedule-gap":
      dependencies.operational.sendScheduleGapNotifications,
    "attendance.late-comment-check":
      dependencies.operational.checkLateComments,
    "search.merge-index": dependencies.searchIndex.mergeIndex,
  });
}

/**
 * Deterministic no-op adapters for tests and local composition. Production wiring must inject the
 * real M-040/M-041/M-042/M-044 ports instead of these placeholders.
 */
export function createNoopJobHandlerDependencies(options: {
  readonly snapshots: SnapshotService;
  readonly snapshotSource?: SnapshotTotalsSource | undefined;
}): JobHandlerDependencies {
  const hook: JobHook = async () => undefined;
  return Object.freeze({
    mailSync: Object.freeze({ syncDueMail: hook }),
    mailSend: Object.freeze({ sendQueuedMail: hook }),
    telegram: Object.freeze({ pollBotUpdates: hook }),
    notifications: Object.freeze({ dispatchDueNotifications: hook }),
    reminders: Object.freeze({ dispatchDueReminders: hook }),
    searchIndex: Object.freeze({ updateIndex: hook, mergeIndex: hook }),
    operational: Object.freeze({
      sendDailyStatusReport: hook,
      fillAccessRestrictionData: hook,
      controlRegistrationLog: hook,
      sendScheduleGapNotifications: hook,
      checkLateComments: hook,
    }),
    snapshots: options.snapshots,
    snapshotSource:
      options.snapshotSource ??
      Object.freeze({
        totalsFor: async () => ({
          planMinutes: parseMinutes(0),
          factMinutes: parseMinutes(0),
          closedTaskCount: 0,
        }),
      }),
  });
}

// ---------------------------------------------------------------------------
// Audit
// ---------------------------------------------------------------------------

export const JOB_AUDIT_ACTIONS = Object.freeze([
  "job-run-enqueued",
  "job-run-claimed",
  "job-run-succeeded",
  "job-run-failed",
  "job-run-retrying",
  "job-run-dead-letter",
  "job-run-cancelled",
  "job-manual-triggered",
  "job-manual-rerun",
  "job-enabled",
  "job-disabled",
] as const);

export type JobAuditAction = (typeof JOB_AUDIT_ACTIONS)[number];

export interface JobAuditEntry {
  readonly action: JobAuditAction;
  readonly at: UtcTimestamp;
  readonly jobId: string;
  readonly runId: string | null;
  readonly actorId: string | null;
  readonly attempt: number | null;
  readonly errorCode: JobRunErrorCode | null;
}

export interface JobAuditSink {
  readonly record: (entry: JobAuditEntry) => Promise<void> | void;
}

export interface InMemoryJobAuditSink extends JobAuditSink {
  readonly entries: () => readonly JobAuditEntry[];
}

export function createInMemoryJobAuditSink(): InMemoryJobAuditSink {
  const entries: JobAuditEntry[] = [];
  return {
    record: (entry: JobAuditEntry) => {
      entries.push(Object.freeze({ ...entry }));
    },
    entries: () => Object.freeze([...entries]),
  };
}

// ---------------------------------------------------------------------------
// Public scheduler / runner surface
// ---------------------------------------------------------------------------

export interface JobScheduleView {
  readonly jobId: string;
  readonly dumpName: string;
  readonly displayName: string;
  readonly methodName: string;
  readonly handlerId: string;
  readonly sourcePath: string;
  readonly schedulePath: string | null;
  readonly cadence: JobCadence;
  readonly cadenceLabel: string;
  readonly timezone: JobTimezone;
  readonly dumpEnabled: boolean;
  readonly enabled: boolean;
  readonly timeoutMs: number;
  readonly maxAttempts: number;
  readonly retryBackoffMs: number;
  readonly maxRetryBackoffMs: number;
  readonly lockingMode: JobLockingMode;
  readonly idempotencyStrategy: JobIdempotencyStrategy;
  readonly nextRuns: readonly UtcTimestamp[];
}

export interface JobTickResult {
  readonly at: UtcTimestamp;
  readonly scannedJobs: number;
  readonly skippedDisabled: number;
  readonly enqueued: readonly JobRunRecord[];
}

export interface ManualTriggerInput {
  readonly jobId: string;
  readonly idempotencyKey?: string | undefined;
  readonly scheduledInstant?: UtcTimestamp | null | undefined;
}

export interface ManualTriggerResult {
  readonly run: JobRunRecord;
  readonly created: boolean;
}

export interface JobInspectionJob {
  readonly jobId: string;
  readonly dumpName: string;
  readonly enabled: boolean;
  readonly dumpEnabled: boolean;
  readonly cadenceLabel: string;
  readonly nextRuns: readonly UtcTimestamp[];
  readonly counts: Readonly<Record<JobRunState, number>>;
  readonly lastRun: JobRunRecord | null;
}

export interface JobInspection {
  readonly at: UtcTimestamp;
  readonly lastTickAt: UtcTimestamp | null;
  readonly totals: Readonly<Record<JobRunState, number>>;
  readonly jobs: readonly JobInspectionJob[];
}

export interface JobScheduler {
  readonly tick: () => Promise<JobTickResult>;
  readonly enable: (actor: JobActor, jobId: string) => Promise<JobScheduleView>;
  readonly disable: (actor: JobActor, jobId: string) => Promise<JobScheduleView>;
  readonly triggerManual: (
    actor: JobActor,
    input: ManualTriggerInput,
  ) => Promise<ManualTriggerResult>;
  readonly inspect: (actor: JobActor) => Promise<JobInspection>;
  readonly cancel: (
    actor: JobActor,
    input: { readonly runId: string },
  ) => Promise<JobRunRecord>;
  readonly listRuns: (
    actor: JobActor,
    filter?: JobRunFilter,
  ) => Promise<readonly JobRunRecord[]>;
  readonly getDefinition: (jobId: string) => JobScheduleView | null;
  readonly listDefinitions: () => readonly JobScheduleView[];
  readonly nextRuns: (
    jobId: string,
    after: UtcTimestamp,
    count?: number,
  ) => readonly UtcTimestamp[];
}

export interface JobRunner {
  readonly runDue: (
    workerId: string,
    options?: {
      readonly limit?: number | undefined;
      readonly jobIds?: readonly string[] | undefined;
    },
  ) => Promise<readonly JobRunRecord[]>;
  readonly recoverExpiredLeases: () => Promise<readonly JobRunRecord[]>;
  readonly cancel: (
    actor: JobActor,
    input: { readonly runId: string },
  ) => Promise<JobRunRecord>;
}

export interface BackgroundJobs {
  readonly scheduler: JobScheduler;
  readonly runner: JobRunner;
  readonly snapshots: SnapshotService;
  readonly store: JobStore;
  readonly definitions: readonly JobScheduleDefinition[];
}

export interface CreateBackgroundJobsOptions {
  readonly clock?: Clock | undefined;
  readonly logger?: JobLogger | undefined;
  readonly idGenerator: IdGenerator;
  readonly store: JobStore;
  readonly handlers: JobHandlersRegistry;
  readonly snapshots: SnapshotService;
  readonly audit?: JobAuditSink | undefined;
  readonly definitions?: readonly JobScheduleDefinition[] | undefined;
}

// START_CONTRACT: createBackgroundJobs
// INPUTS: Injected clock, logger, id generator, store, handlers, snapshots, audit and definitions.
// OUTPUTS: Scheduler (enqueue/inspect/manual) and runner (claim/execute/recover/cancel) composition.
// ERRORS: BACKGROUNDJOBS_INVALID_INPUT for malformed options; POLICY for unauthorized operations.
// END_CONTRACT: createBackgroundJobs
export function createBackgroundJobs(
  options: CreateBackgroundJobsOptions,
): BackgroundJobs {
  if (options === null || typeof options !== "object") {
    failInvalid("options", "must-be-an-object");
  }
  if (typeof options.idGenerator !== "function") {
    failInvalid("options.idGenerator", "must-be-a-function");
  }
  const clock = options.clock ?? SYSTEM_CLOCK;
  const logger = options.logger ?? NOOP_JOB_LOGGER;
  const definitions = resolveJobDefinitions(options.definitions);
  const definitionMap = new Map(
    definitions.map((definition) => [definition.jobId, definition]),
  );
  const enabled = new Map<string, boolean>(
    definitions.map((definition) => [definition.jobId, false]),
  );
  const enabledAt = new Map<string, UtcTimestamp>();
  const watermarks = new Map<string, UtcTimestamp>();
  let lastTickAt: UtcTimestamp | null = null;
  const auditSink = options.audit ?? null;

  const recordAudit = async (entry: JobAuditEntry): Promise<void> => {
    if (auditSink === null) return;
    try {
      await auditSink.record(entry);
    } catch {
      // Audit evidence is best-effort here; transactional audit is a later adapter concern.
    }
  };

  const requireAdmin = (value: unknown): JobActor => {
    try {
      return requireJobAdministrator(value);
    } catch (error) {
      logMarker(logger, "warn", JOB_LOG_MARKERS.permissionDenied);
      throw error;
    }
  };

  const definitionOf = (jobId: string): JobScheduleDefinition => {
    const definition = definitionMap.get(jobId);
    if (definition === undefined) {
      failPolicy("jobId", "unknown-job");
    }
    return definition;
  };

  const viewOf = (
    definition: JobScheduleDefinition,
    at: UtcTimestamp,
  ): JobScheduleView =>
    Object.freeze({
      jobId: definition.jobId,
      dumpName: definition.dumpName,
      displayName: definition.displayName,
      methodName: definition.methodName,
      handlerId: definition.handlerId,
      sourcePath: definition.sourcePath,
      schedulePath: definition.schedulePath,
      cadence: definition.cadence,
      cadenceLabel: formatCadence(definition.cadence),
      timezone: definition.timezone,
      dumpEnabled: definition.dumpEnabled,
      enabled: enabled.get(definition.jobId) === true,
      timeoutMs: definition.timeoutMs,
      maxAttempts: definition.maxAttempts,
      retryBackoffMs: definition.retryBackoffMs,
      maxRetryBackoffMs: definition.maxRetryBackoffMs,
      lockingMode: definition.lockingMode,
      idempotencyStrategy: definition.idempotencyStrategy,
      nextRuns: computeNextJobRuns(definition, at, 3),
    });

  const tick = async (): Promise<JobTickResult> => {
    const at = readClock(clock);
    const atMs = Date.parse(at);
    const enqueued: JobRunRecord[] = [];
    let scannedJobs = 0;
    let skippedDisabled = 0;
    for (const definition of definitions) {
      if (enabled.get(definition.jobId) !== true) {
        skippedDisabled += 1;
        continue;
      }
      scannedJobs += 1;
      const previous = watermarks.get(definition.jobId);
      const sinceEnabled = enabledAt.get(definition.jobId);
      const fromMs = Math.max(
        previous === undefined
          ? sinceEnabled === undefined
            ? atMs - 1
            : Date.parse(sinceEnabled) - 1
          : Date.parse(previous),
        atMs - definition.maxCatchUpSeconds * 1000,
      );
      if (fromMs >= atMs) {
        watermarks.set(definition.jobId, at);
        continue;
      }
      // START_BLOCK_ENQUEUE_DUE
      const instants = computeScheduledInstants(
        definition,
        toUtcTimestamp(new Date(fromMs)),
        at,
      );
      for (const scheduledInstant of instants) {
        const result = await options.store.enqueueRun({
          id: options.idGenerator(),
          jobId: definition.jobId,
          trigger: "scheduled",
          scheduledInstant,
          idempotencyKey: `scheduled:${definition.jobId}:${scheduledInstant}`,
          maxAttempts: definition.maxAttempts,
          retryBackoffMs: definition.retryBackoffMs,
          maxRetryBackoffMs: definition.maxRetryBackoffMs,
          leaseMs: definition.leaseMs,
          at,
        });
        if (result.created) {
          enqueued.push(result.run);
          logMarker(logger, "info", JOB_LOG_MARKERS.enqueueDue);
          await recordAudit({
            action: "job-run-enqueued",
            at,
            jobId: result.run.jobId,
            runId: result.run.id,
            actorId: null,
            attempt: result.run.attempt,
            errorCode: null,
          });
        }
      }
      // END_BLOCK_ENQUEUE_DUE
      watermarks.set(definition.jobId, at);
    }
    lastTickAt = at;
    return Object.freeze({
      at,
      scannedJobs,
      skippedDisabled,
      enqueued: Object.freeze(enqueued),
    });
  };

  const cancelRun = async (
    actor: JobActor,
    input: { readonly runId: string },
  ): Promise<JobRunRecord> => {
    const authorized = requireAdmin(actor);
    // START_BLOCK_CANCEL_JOB
    const record = requireObject(input, "input");
    assertAllowedKeys(record, ["runId"], "input");
    const runId = requireIdentifier(record["runId"], "runId");
    const at = readClock(clock);
    const cancelled = await options.store.requestCancellation({
      runId,
      at,
      actorId: authorized.id,
    });
    logMarker(logger, "info", JOB_LOG_MARKERS.cancelJob);
    await recordAudit({
      action: "job-run-cancelled",
      at: cancelled.updatedAt,
      jobId: cancelled.jobId,
      runId: cancelled.id,
      actorId: authorized.id,
      attempt: cancelled.attempt,
      errorCode: cancelled.errorCode,
    });
    return cancelled;
    // END_BLOCK_CANCEL_JOB
  };

  const scheduler: JobScheduler = Object.freeze({
    tick,
    cancel: cancelRun,

    enable: async (actor: JobActor, jobId: string): Promise<JobScheduleView> => {
      const authorized = requireAdmin(actor);
      const normalizedJobId = requireIdentifier(jobId, "jobId");
      const definition = definitionOf(normalizedJobId);
      enabled.set(normalizedJobId, true);
      const at = readClock(clock);
      enabledAt.set(normalizedJobId, at);
      watermarks.delete(normalizedJobId);
      await recordAudit({
        action: "job-enabled",
        at,
        jobId: normalizedJobId,
        runId: null,
        actorId: authorized.id,
        attempt: null,
        errorCode: null,
      });
      return viewOf(definition, at);
    },

    disable: async (actor: JobActor, jobId: string): Promise<JobScheduleView> => {
      const authorized = requireAdmin(actor);
      const normalizedJobId = requireIdentifier(jobId, "jobId");
      const definition = definitionOf(normalizedJobId);
      enabled.set(normalizedJobId, false);
      enabledAt.delete(normalizedJobId);
      watermarks.delete(normalizedJobId);
      const at = readClock(clock);
      await recordAudit({
        action: "job-disabled",
        at,
        jobId: normalizedJobId,
        runId: null,
        actorId: authorized.id,
        attempt: null,
        errorCode: null,
      });
      return viewOf(definition, at);
    },

    triggerManual: async (
      actor: JobActor,
      input: ManualTriggerInput,
    ): Promise<ManualTriggerResult> => {
      const authorized = requireAdmin(actor);
      // START_BLOCK_TRIGGER_MANUAL
      const record = requireObject(input, "input");
      assertAllowedKeys(
        record,
        ["jobId", "idempotencyKey", "scheduledInstant"],
        "input",
      );
      const jobId = requireIdentifier(record["jobId"], "jobId");
      const definition = definitionOf(jobId);
      const explicitKey =
        record["idempotencyKey"] === undefined ||
        record["idempotencyKey"] === null
          ? null
          : requireIdentifier(record["idempotencyKey"], "idempotencyKey");
      const scheduledInstant =
        record["scheduledInstant"] === undefined ||
        record["scheduledInstant"] === null
          ? null
          : requireTimestamp(record["scheduledInstant"], "scheduledInstant");
      const at = readClock(clock);
      const key =
        explicitKey === null
          ? `manual:${jobId}:${options.idGenerator()}`
          : `manual:${jobId}:${explicitKey}`;
      const existing = await options.store.findRunByKey(jobId, key);
      if (existing !== null) {
        logMarker(logger, "info", JOB_LOG_MARKERS.triggerManual);
        await recordAudit({
          action: "job-manual-rerun",
          at,
          jobId,
          runId: existing.id,
          actorId: authorized.id,
          attempt: existing.attempt,
          errorCode: existing.errorCode,
        });
        return Object.freeze({ run: existing, created: false });
      }
      const result = await options.store.enqueueRun({
        id: options.idGenerator(),
        jobId,
        trigger: "manual",
        scheduledInstant,
        idempotencyKey: key,
        maxAttempts: definition.maxAttempts,
        retryBackoffMs: definition.retryBackoffMs,
        maxRetryBackoffMs: definition.maxRetryBackoffMs,
        leaseMs: definition.leaseMs,
        at,
      });
      logMarker(logger, "info", JOB_LOG_MARKERS.triggerManual);
      await recordAudit({
        action: result.created ? "job-manual-triggered" : "job-manual-rerun",
        at,
        jobId,
        runId: result.run.id,
        actorId: authorized.id,
        attempt: result.run.attempt,
        errorCode: result.run.errorCode,
      });
      return Object.freeze({ run: result.run, created: result.created });
      // END_BLOCK_TRIGGER_MANUAL
    },

    inspect: async (actor: JobActor): Promise<JobInspection> => {
      requireAdmin(actor);
      // START_BLOCK_INSPECT
      const at = readClock(clock);
      const runs = await options.store.listRuns({ limit: 500 });
      const totals = emptyStateCounts();
      const countsByJob = new Map<string, Record<JobRunState, number>>();
      const lastRunByJob = new Map<string, JobRunRecord>();
      for (const run of runs) {
        totals[run.state] += 1;
        const counts = countsByJob.get(run.jobId) ?? emptyStateCounts();
        counts[run.state] += 1;
        countsByJob.set(run.jobId, counts);
        if (!lastRunByJob.has(run.jobId)) {
          lastRunByJob.set(run.jobId, run);
        }
      }
      logMarker(logger, "info", JOB_LOG_MARKERS.inspect);
      return Object.freeze({
        at,
        lastTickAt,
        totals: Object.freeze({ ...totals }),
        jobs: Object.freeze(
          definitions.map((definition) =>
            Object.freeze({
              jobId: definition.jobId,
              dumpName: definition.dumpName,
              enabled: enabled.get(definition.jobId) === true,
              dumpEnabled: definition.dumpEnabled,
              cadenceLabel: formatCadence(definition.cadence),
              nextRuns: computeNextJobRuns(definition, at, 3),
              counts: Object.freeze({
                ...(countsByJob.get(definition.jobId) ?? emptyStateCounts()),
              }),
              lastRun: lastRunByJob.get(definition.jobId) ?? null,
            }),
          ),
        ),
      });
      // END_BLOCK_INSPECT
    },

    listRuns: async (
      actor: JobActor,
      filter: JobRunFilter = {},
    ): Promise<readonly JobRunRecord[]> => {
      requireAdmin(actor);
      return options.store.listRuns(normalizeRunFilter(filter));
    },

    getDefinition: (jobId: string): JobScheduleView | null => {
      if (typeof jobId !== "string" || jobId.length === 0) return null;
      const definition = definitionMap.get(jobId);
      return definition === undefined
        ? null
        : viewOf(definition, readClock(clock));
    },

    listDefinitions: (): readonly JobScheduleView[] => {
      const at = readClock(clock);
      return Object.freeze(
        definitions.map((definition) => viewOf(definition, at)),
      );
    },

    nextRuns: (
      jobId: string,
      after: UtcTimestamp,
      count = 3,
    ): readonly UtcTimestamp[] => {
      const definition = definitionOf(requireIdentifier(jobId, "jobId"));
      return computeNextJobRuns(definition, after, count);
    },
  });

  const safeRelease = async (
    run: JobRunRecord,
    workerId: string,
    outcome: "succeeded" | "failed",
    errorCode: JobRunErrorCode | null,
    retryable: boolean,
  ): Promise<JobRunRecord> => {
    const at = readClock(clock);
    try {
      return await options.store.releaseRun({
        runId: run.id,
        workerId,
        at,
        outcome,
        errorCode,
        retryable,
      });
    } catch (error) {
      if (
        isBackgroundJobsError(error, "BACKGROUNDJOBS_POLICY_VIOLATION")
      ) {
        const current = await options.store.findRun(run.id);
        if (current !== null) {
          logMarker(logger, "warn", JOB_LOG_MARKERS.renewLease);
          return current;
        }
      }
      throw error;
    }
  };

  const finishRun = async (
    run: JobRunRecord,
    workerId: string,
    failure: { readonly code: JobRunErrorCode; readonly retryable: boolean },
  ): Promise<JobRunRecord> => {
    const finished = await safeRelease(
      run,
      workerId,
      "failed",
      failure.code,
      failure.retryable,
    );
    const action: JobAuditAction =
      finished.state === "dead-letter"
        ? "job-run-dead-letter"
        : finished.state === "retrying"
          ? "job-run-retrying"
          : "job-run-failed";
    if (finished.state === "retrying") {
      // START_BLOCK_RETRY_JOB
      logMarker(logger, "warn", JOB_LOG_MARKERS.retryJob);
      // END_BLOCK_RETRY_JOB
    } else if (finished.state === "dead-letter") {
      // START_BLOCK_DEAD_LETTER
      logMarker(logger, "error", JOB_LOG_MARKERS.deadLetter);
      // END_BLOCK_DEAD_LETTER
    } else {
      logMarker(logger, "warn", JOB_LOG_MARKERS.completeJob);
    }
    await recordAudit({
      action,
      at: finished.updatedAt,
      jobId: finished.jobId,
      runId: finished.id,
      actorId: null,
      attempt: finished.attempt,
      errorCode: finished.errorCode,
    });
    return finished;
  };

  const executeClaimedRun = async (
    run: JobRunRecord,
    workerId: string,
  ): Promise<JobRunRecord> => {
    const definition = definitionMap.get(run.jobId);
    const startedAt = run.startedAt ?? run.updatedAt;
    logMarker(logger, "info", JOB_LOG_MARKERS.executeJob);
    if (definition === undefined) {
      return finishRun(run, workerId, {
        code: "JOB_HANDLER_MISSING",
        retryable: false,
      });
    }
    const handler = options.handlers.resolve(definition.handlerId);
    if (handler === null) {
      return finishRun(run, workerId, {
        code: "JOB_HANDLER_MISSING",
        retryable: false,
      });
    }
    const context: JobHandlerContext = Object.freeze({
      jobId: run.jobId,
      runId: run.id,
      trigger: run.trigger,
      scheduledInstant: run.scheduledInstant,
      businessDate: businessDateOf(
        run.scheduledInstant ?? startedAt,
        definition.timezone,
      ),
      attempt: run.attempt,
      workerId,
      startedAt,
      now: startedAt,
      at: startedAt,
    });
    const renewal = startLeaseRenewal(run, workerId);
    // START_BLOCK_EXECUTE_JOB
    try {
      await runHandlerWithTimeout(handler, context, definition.timeoutMs);
      const finished = await safeRelease(
        run,
        workerId,
        "succeeded",
        null,
        true,
      );
      logMarker(logger, "info", JOB_LOG_MARKERS.completeJob);
      await recordAudit({
        action:
          finished.state === "cancelled"
            ? "job-run-cancelled"
            : "job-run-succeeded",
        at: finished.updatedAt,
        jobId: finished.jobId,
        runId: finished.id,
        actorId: null,
        attempt: finished.attempt,
        errorCode: finished.errorCode,
      });
      return finished;
    } catch (error) {
      return finishRun(run, workerId, boundedRunFailure(error));
    } finally {
      renewal.stop();
    }
    // END_BLOCK_EXECUTE_JOB
  };

  const startLeaseRenewal = (
    run: JobRunRecord,
    workerId: string,
  ): { readonly stop: () => void } => {
    const intervalMs = Math.max(25, Math.floor(run.leaseMs / 2));
    const timer = setInterval(() => {
      void (async () => {
        try {
          const at = readClock(clock);
          const renewed = await options.store.renewLease({
            runId: run.id,
            workerId,
            at,
          });
          if (renewed === null) {
            logMarker(logger, "warn", JOB_LOG_MARKERS.renewLease);
          }
        } catch {
          logMarker(logger, "warn", JOB_LOG_MARKERS.renewLease);
        }
      })();
    }, intervalMs);
    return {
      stop: () => {
        clearInterval(timer);
      },
    };
  };

  const runner: JobRunner = Object.freeze({
    runDue: async (
      workerId: string,
      runOptions: {
        readonly limit?: number | undefined;
        readonly jobIds?: readonly string[] | undefined;
      } = {},
    ): Promise<readonly JobRunRecord[]> => {
      const normalizedWorker = requireIdentifier(workerId, "workerId");
      const limit = normalizeLimit(runOptions.limit, 1, 50);
      const results: JobRunRecord[] = [];
      for (let index = 0; index < limit; index += 1) {
        const at = readClock(clock);
        const claimed = await options.store.claimDueRun({
          workerId: normalizedWorker,
          at,
          jobIds: runOptions.jobIds,
        });
        if (claimed === null) break;
        logMarker(logger, "info", JOB_LOG_MARKERS.claimRun);
        await recordAudit({
          action: "job-run-claimed",
          at,
          jobId: claimed.jobId,
          runId: claimed.id,
          actorId: null,
          attempt: claimed.attempt,
          errorCode: null,
        });
        results.push(await executeClaimedRun(claimed, normalizedWorker));
      }
      return Object.freeze(results);
    },

    recoverExpiredLeases: async (): Promise<readonly JobRunRecord[]> => {
      // START_BLOCK_RECOVER_LEASE
      const at = readClock(clock);
      const recovered = await options.store.recoverExpiredLeases({ at });
      if (recovered.length > 0) {
        logMarker(logger, "warn", JOB_LOG_MARKERS.recoverLease);
      }
      for (const run of recovered) {
        await recordAudit({
          action:
            run.state === "dead-letter"
              ? "job-run-dead-letter"
              : run.state === "cancelled"
                ? "job-run-cancelled"
                : "job-run-retrying",
          at: run.updatedAt,
          jobId: run.jobId,
          runId: run.id,
          actorId: null,
          attempt: run.attempt,
          errorCode: run.errorCode,
        });
      }
      return recovered;
      // END_BLOCK_RECOVER_LEASE
    },

    cancel: cancelRun,
  });

  return Object.freeze({
    scheduler,
    runner,
    snapshots: options.snapshots,
    store: options.store,
    definitions,
  });
}

// ---------------------------------------------------------------------------
// Runtime validation helpers
// ---------------------------------------------------------------------------

function readClock(clock: Clock): UtcTimestamp {
  try {
    return toUtcTimestamp(clock.now());
  } catch (error) {
    throw new BackgroundJobsError(
      "BACKGROUNDJOBS_INVALID_INPUT",
      "The background-jobs input is invalid.",
      { field: "clock", reason: "invalid-clock", cause: error },
    );
  }
}

function requireTimestamp(value: unknown, field: string): UtcTimestamp {
  try {
    return toUtcTimestamp(value);
  } catch (error) {
    throw new BackgroundJobsError(
      "BACKGROUNDJOBS_INVALID_INPUT",
      "The background-jobs input is invalid.",
      { field, reason: "invalid-timestamp", cause: error },
    );
  }
}

function requireObject(
  value: unknown,
  field: string,
): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    failInvalid(field, "must-be-an-object");
  }
  return value as Record<string, unknown>;
}

function assertAllowedKeys(
  record: Record<string, unknown>,
  allowed: readonly string[],
  field: string,
): void {
  const allowedSet = new Set(allowed);
  for (const key of Object.keys(record)) {
    if (!allowedSet.has(key)) {
      failInvalid(`${field}.${key}`, "unexpected-field");
    }
  }
}

function requireIdentifier(value: unknown, field: string): string {
  if (
    typeof value !== "string" ||
    !/^[A-Za-z][A-Za-z0-9._:-]{0,127}$/.test(value)
  ) {
    failInvalid(field, "must-be-a-bounded-identifier");
  }
  return value;
}

function requireBoundedText(
  value: unknown,
  field: string,
  maxLength: number,
): string {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > maxLength ||
    /[\u0000-\u001f\u007f]/.test(value)
  ) {
    failInvalid(field, "must-be-a-bounded-text");
  }
  return value;
}

function requireStringArray(value: unknown, field: string): string[] {
  if (!Array.isArray(value)) {
    failInvalid(field, "must-be-an-array");
  }
  const result: string[] = [];
  for (const item of value) {
    if (typeof item !== "string" || item.length === 0 || item.length > 128) {
      failInvalid(field, "must-contain-bounded-strings");
    }
    result.push(item);
  }
  return result;
}

function normalizeLimit(
  value: number | undefined,
  fallback: number,
  maximum: number,
): number {
  if (value === undefined) return fallback;
  if (!Number.isSafeInteger(value) || value < 1 || value > maximum) {
    failInvalid("limit", `must-be-an-integer-between-1-and-${maximum}`);
  }
  return value;
}

function requirePositiveInteger(
  value: unknown,
  field: string,
  maximum: number,
): number {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < 1 ||
    value > maximum
  ) {
    failInvalid(field, "must-be-a-positive-integer");
  }
  return value;
}

function normalizeRunFilter(filter: JobRunFilter): JobRunFilter {
  const record = requireObject(filter, "filter");
  assertAllowedKeys(record, ["jobId", "state", "limit"], "filter");
  const result: {
    jobId?: string;
    state?: JobRunState | readonly JobRunState[];
    limit?: number;
  } = {};
  if (record["jobId"] !== undefined) {
    result.jobId = requireIdentifier(record["jobId"], "filter.jobId");
  }
  if (record["state"] !== undefined) {
    const states = Array.isArray(record["state"])
      ? record["state"]
      : [record["state"]];
    for (const state of states) {
      if (
        typeof state !== "string" ||
        !(JOB_RUN_STATES as readonly string[]).includes(state)
      ) {
        failInvalid("filter.state", "must-be-a-known-run-state");
      }
    }
    result.state = record["state"] as JobRunState | readonly JobRunState[];
  }
  if (record["limit"] !== undefined) {
    result.limit = normalizeLimit(
      record["limit"] as number | undefined,
      100,
      500,
    );
  }
  return result;
}

async function runHandlerWithTimeout(
  handler: JobHandler,
  context: JobHandlerContext,
  timeoutMs: number,
): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const work = Promise.resolve().then(() => handler(context));
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new JobHandlerError("JOB_TIMEOUT", { retryable: true }));
    }, timeoutMs);
  });
  try {
    await Promise.race([work, timeout]);
  } finally {
    if (timer !== null) {
      clearTimeout(timer);
    }
    // A late handler rejection after the timeout must never become an unhandled rejection.
    work.catch(() => undefined);
  }
}
