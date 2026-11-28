// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Implement the M-055 job run repository and lock store with FOR UPDATE SKIP LOCKED claims.
// SCOPE: Idempotent keyed enqueue, leased claim inside a short transaction, lease renewal, guarded release,
//        expired-lease recovery, cancellation and deterministic inspection reads.
// DEPENDS: M-002 PgClient/PgExecutor/UtcTimestamp; M-055 JobStore port; M-060 job_definitions/job_runs.
// LINKS: docs/modules/M-063.xml; docs/verification/V-M-063.xml
// END_MODULE_CONTRACT

// START_MODULE_MAP
// createJobStore -> JobStore (JobRunRepository + JobLockStore)
// claimDueRun -> SELECT ... FOR UPDATE SKIP LOCKED then one running transition in the same transaction
// releaseRun/recoverExpiredLeases/requestCancellation -> version-guarded atomic state transitions
// serializeRunHistory -> run history entries plus per-run retry/lease configuration envelope
// END_MODULE_MAP

// START_CHANGE_SUMMARY
// - Add the PostgreSQL job store; claim uses FOR UPDATE SKIP LOCKED so two workers never hold one run.
// - Keyed enqueue is idempotent on (tenant, idempotency_key) and returns the existing run on replay.
// - Leases are explicit columns; every transition is guarded by the row version and the recorded worker.
// - Retry backoff, max backoff and lease duration are persisted per run in the history envelope because
//   M-060 job_runs carries no per-run configuration columns (fixed schema).
// END_CHANGE_SUMMARY

import type {
  ClaimDueRunInput,
  EnqueueJobRunInput,
  EnqueueJobRunResult,
  JobRunErrorCode,
  JobRunFilter,
  JobRunHistoryEntry,
  JobRunRecord,
  JobRunState,
  JobRunTrigger,
  JobStore,
  RecoverExpiredLeasesInput,
  ReleaseJobRunInput,
  RenewJobLeaseInput,
  RequestJobCancellationInput,
} from "../../../../../apps/api/src/jobs/index";
import type { PgExecutor } from "../../foundation/index";
import { toUtcTimestamp } from "../../foundation/index";
import {
  financeLockUnavailable,
  financeNotFound,
  financePolicyViolation,
  invalidFinanceInput,
  logFinanceMarker,
  POSTGRES_FINANCE_LOG_MARKERS,
} from "./errors";
import {
  rowBoolean,
  rowInteger,
  rowJson,
  rowString,
  rowStringOrNull,
  rowTimestamp,
  rowTimestampOrNull,
  type SqlRow,
} from "./mapping";
import {
  requireRecordId,
  requireTenantId,
  resolveFinanceOptions,
  runInScope,
  type FinanceRepositoryOptions,
  type ResolvedFinanceOptions,
} from "./options";

const JOB_RUN_COLUMNS = `id, job_id, trigger, scheduled_at, state, attempt, max_attempts, worker_id,
  lease_expires_at, started_at, finished_at, next_attempt_at, error_code, idempotency_key,
  cancel_requested, history, created_at, updated_at, version`;

const JOB_RUN_COLUMNS_QUALIFIED = `jr.id, jr.job_id, jr.trigger, jr.scheduled_at, jr.state, jr.attempt,
  jr.max_attempts, jr.worker_id, jr.lease_expires_at, jr.started_at, jr.finished_at, jr.next_attempt_at,
  jr.error_code, jr.idempotency_key, jr.cancel_requested, jr.history, jr.created_at, jr.updated_at,
  jr.version`;

const JOB_RUN_STATES: ReadonlySet<string> = new Set([
  "pending",
  "running",
  "succeeded",
  "failed",
  "retrying",
  "dead-letter",
  "cancelled",
]);

const TERMINAL_STATES: ReadonlySet<string> = new Set([
  "succeeded",
  "failed",
  "dead-letter",
  "cancelled",
]);

const BOUNDED_ERROR_CODES: ReadonlySet<string> = new Set([
  "JOB_TIMEOUT",
  "JOB_HANDLER_FAILED",
  "JOB_HANDLER_MISSING",
  "JOB_LEASE_EXPIRED",
  "JOB_CANCELLED",
  "JOB_POLICY_REJECTED",
]);

interface RunConfig {
  readonly retryBackoffMs: number;
  readonly maxRetryBackoffMs: number;
  readonly leaseMs: number;
}

interface HistoryEnvelope {
  readonly entries: readonly JobRunHistoryEntry[];
  readonly config: RunConfig;
}

function requireBoundedErrorCode(
  value: string | null | undefined,
  field: string,
): JobRunErrorCode | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value !== "string" || !BOUNDED_ERROR_CODES.has(value)) {
    invalidFinanceInput(field, "must be a bounded background-job error code.");
  }
  return value as JobRunErrorCode;
}

function requirePositiveInteger(value: unknown, field: string, max: number): number {
  if (!Number.isInteger(value) || (value as number) <= 0 || (value as number) > max) {
    invalidFinanceInput(field, `must be a positive integer no greater than ${String(max)}.`);
  }
  return value as number;
}

function runConfig(
  retryBackoffMs: number,
  maxRetryBackoffMs: number,
  leaseMs: number,
): RunConfig {
  return Object.freeze({
    retryBackoffMs: requirePositiveInteger(retryBackoffMs, "retryBackoffMs", Number.MAX_SAFE_INTEGER),
    maxRetryBackoffMs: requirePositiveInteger(maxRetryBackoffMs, "maxRetryBackoffMs", Number.MAX_SAFE_INTEGER),
    leaseMs: requirePositiveInteger(leaseMs, "leaseMs", Number.MAX_SAFE_INTEGER),
  });
}

function serializeEnvelope(envelope: HistoryEnvelope): string {
  return JSON.stringify({ entries: envelope.entries, config: envelope.config });
}

function parseHistory(row: SqlRow, fallbackConfig: RunConfig): HistoryEnvelope {
  const raw = rowJson(row, "history");
  if (Array.isArray(raw)) {
    return { entries: raw as readonly JobRunHistoryEntry[], config: fallbackConfig };
  }
  if (raw === null || typeof raw !== "object") {
    invalidFinanceInput("history", "must be a JSON array or envelope.");
  }
  const record = raw as Record<string, unknown>;
  const entries = record["entries"];
  const config = record["config"];
  if (!Array.isArray(entries)) {
    invalidFinanceInput("history.entries", "must be a JSON array.");
  }
  if (config === null || typeof config !== "object" || Array.isArray(config)) {
    return { entries: entries as readonly JobRunHistoryEntry[], config: fallbackConfig };
  }
  const configRecord = config as Record<string, unknown>;
  return {
    entries: entries as readonly JobRunHistoryEntry[],
    config: {
      retryBackoffMs: Number(configRecord["retryBackoffMs"]),
      maxRetryBackoffMs: Number(configRecord["maxRetryBackoffMs"]),
      leaseMs: Number(configRecord["leaseMs"]),
    },
  };
}

function mapRun(row: SqlRow): JobRunRecord {
  const fallbackConfig = runConfig(
    rowInteger(row, "definition_retry_backoff_ms"),
    Math.max(
      rowInteger(row, "definition_retry_backoff_ms"),
      rowInteger(row, "definition_retry_backoff_ms") *
        2 ** Math.min(30, Math.max(0, rowInteger(row, "max_attempts") - 1)),
    ),
    rowInteger(row, "definition_lease_ms"),
  );
  const envelope = parseHistory(row, fallbackConfig);
  const leaseExpiresAt = rowTimestampOrNull(row, "lease_expires_at");
  const workerId = rowStringOrNull(row, "worker_id");
  const state = rowString(row, "state");
  if (!JOB_RUN_STATES.has(state)) {
    invalidFinanceInput("state", "must be a known job run state.");
  }
  return {
    id: rowString(row, "id"),
    jobId: rowString(row, "job_id"),
    trigger: rowString(row, "trigger") as JobRunTrigger,
    scheduledInstant: rowTimestampOrNull(row, "scheduled_at"),
    state: state as JobRunState,
    attempt: rowInteger(row, "attempt"),
    maxAttempts: rowInteger(row, "max_attempts"),
    retryBackoffMs: envelope.config.retryBackoffMs,
    maxRetryBackoffMs: envelope.config.maxRetryBackoffMs,
    leaseMs: envelope.config.leaseMs,
    workerId,
    lease:
      workerId === null || leaseExpiresAt === null
        ? null
        : Object.freeze({ workerId, expiresAt: leaseExpiresAt }),
    startedAt: rowTimestampOrNull(row, "started_at"),
    finishedAt: rowTimestampOrNull(row, "finished_at"),
    nextAttemptAt: rowTimestampOrNull(row, "next_attempt_at"),
    errorCode: requireBoundedErrorCode(rowStringOrNull(row, "error_code"), "error_code"),
    idempotencyKey: rowString(row, "idempotency_key"),
    cancelRequested: rowBoolean(row, "cancel_requested"),
    history: Object.freeze(envelope.entries),
    createdAt: rowTimestamp(row, "created_at"),
    updatedAt: rowTimestamp(row, "updated_at"),
    version: rowInteger(row, "version"),
  } satisfies JobRunRecord;
}

function backoffOf(config: RunConfig, attempt: number): number {
  const exponent = Math.max(0, attempt - 1);
  return Math.min(config.retryBackoffMs * 2 ** exponent, config.maxRetryBackoffMs);
}

function appendHistory(
  run: JobRunRecord,
  config: RunConfig,
  entry: JobRunHistoryEntry,
): string {
  return serializeEnvelope({
    entries: Object.freeze([...run.history, Object.freeze({ ...entry })]),
    config,
  });
}

/**
 * Persists one state transition. The caller already holds the row lock, so a zero-row update means the
 * version guard or the worker/lease guard refused the transition.
 */
async function writeTransition(
  executor: PgExecutor,
  tenantId: string,
  run: JobRunRecord,
  next: {
    readonly state: JobRunState;
    readonly attempt: number;
    readonly workerId: string | null;
    readonly leaseExpiresAt: string | null;
    readonly startedAt: string | null;
    readonly finishedAt: string | null;
    readonly nextAttemptAt: string | null;
    readonly errorCode: JobRunErrorCode | null;
    readonly cancelRequested: boolean;
    readonly at: string;
    readonly history: string;
  },
): Promise<JobRunRecord> {
  const updated = await executor.query<SqlRow>(
    `UPDATE job_runs SET
       state = $3, attempt = $4, worker_id = $5, lease_expires_at = $6, started_at = $7, finished_at = $8,
       next_attempt_at = $9, error_code = $10, cancel_requested = $11, history = $12::jsonb,
       updated_at = $13, version = version + 1
     WHERE tenant_id = $1 AND id = $2 AND version = $14
     RETURNING ${JOB_RUN_COLUMNS}`,
    [
      tenantId,
      run.id,
      next.state,
      next.attempt,
      next.workerId,
      next.leaseExpiresAt,
      next.startedAt,
      next.finishedAt,
      next.nextAttemptAt,
      next.errorCode,
      next.cancelRequested,
      next.history,
      next.at,
      run.version,
    ],
  );
  const row = updated.rows[0];
  if (row === undefined) {
    financeLockUnavailable("The run transition lost its version or lease guard.");
  }
  return mapRun({
    ...row,
    definition_retry_backoff_ms: run.retryBackoffMs,
    definition_lease_ms: run.leaseMs,
  });
}

function terminalRun(
  run: JobRunRecord,
  state: Extract<JobRunState, "succeeded" | "failed" | "dead-letter" | "cancelled">,
  at: string,
  errorCode: JobRunErrorCode | null,
  reason: string,
  config: RunConfig,
): string {
  return appendHistory(run, config, {
    state,
    at: toUtcTimestamp(at),
    attempt: run.attempt,
    workerId: run.workerId,
    errorCode,
    reason,
  });
}

// START_CONTRACT: createJobStore
// INPUTS: Injected client/executor plus the owning tenant id (required: the port carries no tenant argument).
// OUTPUTS: JobStore with row-lock claims, lease columns and version-guarded transitions.
// ERRORS: POSTGRESFINANCE_INVALID_INPUT/POLICY_VIOLATION/NOT_FOUND/LOCK_UNAVAILABLE.
// END_CONTRACT: createJobStore
// START_BLOCK_JOB_STORE
export function createJobStore(rawOptions: FinanceRepositoryOptions): JobStore {
  const options: ResolvedFinanceOptions = resolveFinanceOptions(rawOptions);

  const tenantOf = (): string => {
    if (options.tenantId === null) {
      financePolicyViolation("tenantId", "The job store requires an explicit tenant scope.");
    }
    return requireTenantId(options.tenantId, "tenantId");
  };

  const loadRun = async (executor: PgExecutor, tenantId: string, runId: string) => {
    const result = await executor.query<SqlRow>(
      `SELECT ${JOB_RUN_COLUMNS_QUALIFIED}, jd.retry_backoff_ms AS definition_retry_backoff_ms,
              jd.lease_ms AS definition_lease_ms
         FROM job_runs jr
         JOIN job_definitions jd ON jd.id = jr.job_definition_id
        WHERE jr.tenant_id = $1 AND jr.id = $2`,
      [tenantId, runId],
    );
    const row = result.rows[0];
    return row === undefined ? null : mapRun(row);
  };

  const lockRun = async (
    executor: PgExecutor,
    tenantId: string,
    runId: string,
  ): Promise<JobRunRecord | null> => {
    const result = await executor.query<SqlRow>(
      `SELECT ${JOB_RUN_COLUMNS_QUALIFIED},
              jd.retry_backoff_ms AS definition_retry_backoff_ms,
              jd.lease_ms AS definition_lease_ms
         FROM job_runs jr
         JOIN job_definitions jd ON jd.id = jr.job_definition_id
        WHERE jr.tenant_id = $1 AND jr.id = $2
        FOR UPDATE OF jr`,
      [tenantId, runId],
    );
    const row = result.rows[0];
    return row === undefined ? null : mapRun(row);
  };

  return Object.freeze({
    findRun: async (runId: string): Promise<JobRunRecord | null> => {
      const tenantId = tenantOf();
      const id = requireRecordId(runId, "runId");
      return runInScope(options, { tenantId }, "read", (executor) =>
        loadRun(executor, tenantId, id),
      );
    },

    findRunBySchedule: async (
      jobId: string,
      scheduledInstant: string,
    ): Promise<JobRunRecord | null> => {
      const tenantId = tenantOf();
      return runInScope(options, { tenantId }, "read", async (executor) => {
        const result = await executor.query<SqlRow>(
          `SELECT ${JOB_RUN_COLUMNS_QUALIFIED},
                  jd.retry_backoff_ms AS definition_retry_backoff_ms,
                  jd.lease_ms AS definition_lease_ms
             FROM job_runs jr
             JOIN job_definitions jd ON jd.id = jr.job_definition_id
            WHERE jr.tenant_id = $1 AND jr.job_id = $2 AND jr.scheduled_at = $3
            ORDER BY jr.created_at ASC, jr.id ASC LIMIT 1`,
          [tenantId, requireRecordId(jobId, "jobId"), scheduledInstant],
        );
        const row = result.rows[0];
        return row === undefined ? null : mapRun(row);
      });
    },

    findRunByKey: async (
      jobId: string,
      idempotencyKey: string,
    ): Promise<JobRunRecord | null> => {
      const tenantId = tenantOf();
      return runInScope(options, { tenantId }, "read", async (executor) => {
        const result = await executor.query<SqlRow>(
          `SELECT ${JOB_RUN_COLUMNS_QUALIFIED},
                  jd.retry_backoff_ms AS definition_retry_backoff_ms,
                  jd.lease_ms AS definition_lease_ms
             FROM job_runs jr
             JOIN job_definitions jd ON jd.id = jr.job_definition_id
            WHERE jr.tenant_id = $1 AND jr.job_id = $2 AND jr.idempotency_key = $3
            ORDER BY jr.created_at ASC, jr.id ASC LIMIT 1`,
          [tenantId, requireRecordId(jobId, "jobId"), requireRecordId(idempotencyKey, "idempotencyKey")],
        );
        const row = result.rows[0];
        return row === undefined ? null : mapRun(row);
      });
    },

    listRuns: async (filter?: JobRunFilter): Promise<readonly JobRunRecord[]> => {
      const tenantId = tenantOf();
      const limit = filter?.limit === undefined
        ? 100
        : requirePositiveInteger(filter.limit, "limit", 1_000);
      const states =
        filter?.state === undefined
          ? null
          : Array.isArray(filter.state)
            ? [...filter.state]
            : [filter.state];
      if (states !== null) {
        for (const state of states) {
          if (!JOB_RUN_STATES.has(state)) {
            invalidFinanceInput("state", "must be a known job run state.");
          }
        }
      }
      return runInScope(options, { tenantId }, "read", async (executor) => {
        const result = await executor.query<SqlRow>(
          `SELECT ${JOB_RUN_COLUMNS_QUALIFIED},
                  jd.retry_backoff_ms AS definition_retry_backoff_ms,
                  jd.lease_ms AS definition_lease_ms
             FROM job_runs jr
             JOIN job_definitions jd ON jd.id = jr.job_definition_id
            WHERE jr.tenant_id = $1
              AND ($2::text IS NULL OR jr.job_id = $2)
              AND ($3::text[] IS NULL OR jr.state = ANY($3::text[]))
            ORDER BY jr.scheduled_at ASC NULLS LAST, jr.created_at ASC, jr.id ASC
            LIMIT $4`,
          [tenantId, filter?.jobId ?? null, states, limit],
        );
        return Object.freeze(result.rows.map(mapRun));
      });
    },

    enqueueRun: async (input: EnqueueJobRunInput): Promise<EnqueueJobRunResult> => {
      const tenantId = tenantOf();
      if (input.trigger !== "scheduled" && input.trigger !== "manual") {
        invalidFinanceInput("trigger", "must be scheduled or manual.");
      }
      const scheduledInstant =
        input.scheduledInstant === undefined || input.scheduledInstant === null
          ? null
          : toUtcTimestamp(input.scheduledInstant);
      if (input.trigger === "scheduled" && scheduledInstant === null) {
        invalidFinanceInput("scheduledInstant", "is required for a scheduled run.");
      }
      const at = toUtcTimestamp(input.at);
      const config = runConfig(input.retryBackoffMs, input.maxRetryBackoffMs, input.leaseMs);
      const initialHistory = serializeEnvelope({
        entries: Object.freeze([
          Object.freeze({
            state: "pending" as const,
            at,
            attempt: 0,
            workerId: null,
            errorCode: null,
            reason: null,
          }),
        ]),
        config,
      });
      return runInScope(options, { tenantId }, "write", async (executor) => {
        const inserted = await executor.query<SqlRow>(
          `INSERT INTO job_runs
            (id, tenant_id, version, created_at, updated_at, job_definition_id, job_id, trigger,
             scheduled_at, state, attempt, max_attempts, idempotency_key, cancel_requested, history)
           SELECT $1, $2, 1, $8, $8, jd.id, $3, $4, $5, 'pending', 0, $6, $7, FALSE, $9::jsonb
             FROM job_definitions jd
            WHERE jd.tenant_id = $2 AND jd.job_id = $3
           ON CONFLICT (tenant_id, idempotency_key) DO NOTHING
           RETURNING ${JOB_RUN_COLUMNS}`,
          [
            requireRecordId(input.id, "id"),
            tenantId,
            requireRecordId(input.jobId, "jobId"),
            input.trigger,
            scheduledInstant,
            requirePositiveInteger(input.maxAttempts, "maxAttempts", 100),
            requireRecordId(input.idempotencyKey, "idempotencyKey"),
            at,
            initialHistory,
          ],
        );
        const row = inserted.rows[0];
        if (row !== undefined) {
          return Object.freeze({
            run: mapRun({
              ...row,
              definition_retry_backoff_ms: config.retryBackoffMs,
              definition_lease_ms: config.leaseMs,
            }),
            created: true,
          });
        }
        const existing = await executor.query<SqlRow>(
          `SELECT ${JOB_RUN_COLUMNS_QUALIFIED},
                  jd.retry_backoff_ms AS definition_retry_backoff_ms,
                  jd.lease_ms AS definition_lease_ms
             FROM job_runs jr
             JOIN job_definitions jd ON jd.id = jr.job_definition_id
            WHERE jr.tenant_id = $1 AND jr.idempotency_key = $2
            LIMIT 1`,
          [tenantId, requireRecordId(input.idempotencyKey, "idempotencyKey")],
        );
        const existingRow = existing.rows[0];
        if (existingRow === undefined) {
          financeNotFound("job definition");
        }
        return Object.freeze({ run: mapRun(existingRow), created: false });
      });
    },

    claimDueRun: async (input: ClaimDueRunInput): Promise<JobRunRecord | null> => {
      const tenantId = tenantOf();
      const workerId = requireRecordId(input.workerId, "workerId");
      const at = toUtcTimestamp(input.at);
      const jobIds =
        input.jobIds === undefined ? null : input.jobIds.map((value) => requireRecordId(value, "jobIds[]"));
      return runInScope(options, { tenantId }, "write", async (executor) => {
        const selected = await executor.query<SqlRow>(
          `SELECT ${JOB_RUN_COLUMNS_QUALIFIED},
                  jd.retry_backoff_ms AS definition_retry_backoff_ms,
                  jd.lease_ms AS definition_lease_ms
             FROM job_runs jr
             JOIN job_definitions jd ON jd.id = jr.job_definition_id
            WHERE jr.tenant_id = $1
              AND jr.state IN ('pending', 'retrying')
              AND (jr.next_attempt_at IS NULL OR jr.next_attempt_at <= $2)
              AND jr.cancel_requested = FALSE
              AND ($3::text[] IS NULL OR jr.job_id = ANY($3::text[]))
            ORDER BY jr.scheduled_at ASC NULLS LAST, jr.created_at ASC, jr.id ASC
            LIMIT 1
            FOR UPDATE OF jr SKIP LOCKED`,
          [tenantId, at, jobIds],
        );
        const row = selected.rows[0];
        logFinanceMarker(
          options.logger,
          POSTGRES_FINANCE_LOG_MARKERS.claimRun,
          row === undefined ? "no due run available" : "due run locked and claimed",
        );
        if (row === undefined) {
          return null;
        }
        const run = mapRun(row);
        const attempt = run.attempt + 1;
        const leaseExpiresAt = new Date(Date.parse(at) + run.leaseMs).toISOString();
        const claimed = await writeTransition(executor, tenantId, run, {
          state: "running",
          attempt,
          workerId,
          leaseExpiresAt,
          startedAt: at,
          finishedAt: null,
          nextAttemptAt: null,
          errorCode: null,
          cancelRequested: run.cancelRequested,
          at,
          history: appendHistory(run, {
            retryBackoffMs: run.retryBackoffMs,
            maxRetryBackoffMs: run.maxRetryBackoffMs,
            leaseMs: run.leaseMs,
          }, {
            state: "running",
            at,
            attempt,
            workerId,
            errorCode: null,
            reason: null,
          }),
        });
        return claimed;
      });
    },

    renewLease: async (input: RenewJobLeaseInput): Promise<JobRunRecord | null> => {
      const tenantId = tenantOf();
      const runId = requireRecordId(input.runId, "runId");
      const workerId = requireRecordId(input.workerId, "workerId");
      const at = toUtcTimestamp(input.at);
      return runInScope(options, { tenantId }, "write", async (executor) => {
        const run = await lockRun(executor, tenantId, runId);
        if (
          run === null ||
          run.state !== "running" ||
          run.lease === null ||
          run.lease.workerId !== workerId ||
          Date.parse(at) >= Date.parse(run.lease.expiresAt)
        ) {
          return null;
        }
        const leaseExpiresAt = new Date(Date.parse(at) + run.leaseMs).toISOString();
        const updated = await executor.query<SqlRow>(
          `UPDATE job_runs SET lease_expires_at = $3, updated_at = $4, version = version + 1
            WHERE tenant_id = $1 AND id = $2 AND version = $5
            RETURNING ${JOB_RUN_COLUMNS}`,
          [tenantId, runId, leaseExpiresAt, at, run.version],
        );
        const updatedRow = updated.rows[0];
        if (updatedRow === undefined) {
          financeLockUnavailable("The lease renewal lost its version guard.");
        }
        return mapRun({
          ...updatedRow,
          definition_retry_backoff_ms: run.retryBackoffMs,
          definition_lease_ms: run.leaseMs,
        });
      });
    },

    releaseRun: async (input: ReleaseJobRunInput): Promise<JobRunRecord> => {
      const tenantId = tenantOf();
      const runId = requireRecordId(input.runId, "runId");
      const workerId = requireRecordId(input.workerId, "workerId");
      const at = toUtcTimestamp(input.at);
      if (input.outcome !== "succeeded" && input.outcome !== "failed") {
        invalidFinanceInput("outcome", "must be succeeded or failed.");
      }
      const errorCode = requireBoundedErrorCode(input.errorCode ?? null, "errorCode");
      return runInScope(options, { tenantId }, "write", async (executor) => {
        const run = await lockRun(executor, tenantId, runId);
        if (run === null) {
          financeNotFound("job run");
        }
        if (run.state !== "running" || run.lease === null || run.lease.workerId !== workerId) {
          financePolicyViolation("runId", "The worker does not hold the run lease.");
        }
        const config: RunConfig = {
          retryBackoffMs: run.retryBackoffMs,
          maxRetryBackoffMs: run.maxRetryBackoffMs,
          leaseMs: run.leaseMs,
        };
        if (run.cancelRequested) {
          return writeTransition(executor, tenantId, run, {
            state: "cancelled",
            attempt: run.attempt,
            workerId: run.workerId,
            leaseExpiresAt: null,
            startedAt: run.startedAt,
            finishedAt: at,
            nextAttemptAt: null,
            errorCode: "JOB_CANCELLED",
            cancelRequested: true,
            at,
            history: terminalRun(run, "cancelled", at, "JOB_CANCELLED", "cancelled", config),
          });
        }
        if (input.outcome === "succeeded") {
          return writeTransition(executor, tenantId, run, {
            state: "succeeded",
            attempt: run.attempt,
            workerId: run.workerId,
            leaseExpiresAt: null,
            startedAt: run.startedAt,
            finishedAt: at,
            nextAttemptAt: null,
            errorCode: null,
            cancelRequested: false,
            at,
            history: terminalRun(run, "succeeded", at, null, "succeeded", config),
          });
        }
        const retryable = input.retryable ?? true;
        if (!retryable) {
          return writeTransition(executor, tenantId, run, {
            state: "failed",
            attempt: run.attempt,
            workerId: run.workerId,
            leaseExpiresAt: null,
            startedAt: run.startedAt,
            finishedAt: at,
            nextAttemptAt: null,
            errorCode: errorCode ?? "JOB_HANDLER_FAILED",
            cancelRequested: false,
            at,
            history: terminalRun(run, "failed", at, errorCode ?? "JOB_HANDLER_FAILED", "non-retryable", config),
          });
        }
        if (run.attempt >= run.maxAttempts) {
          return writeTransition(executor, tenantId, run, {
            state: "dead-letter",
            attempt: run.attempt,
            workerId: run.workerId,
            leaseExpiresAt: null,
            startedAt: run.startedAt,
            finishedAt: at,
            nextAttemptAt: null,
            errorCode: errorCode ?? "JOB_HANDLER_FAILED",
            cancelRequested: false,
            at,
            history: terminalRun(run, "dead-letter", at, errorCode ?? "JOB_HANDLER_FAILED", "max-attempts-exhausted", config),
          });
        }
        const nextAttemptAt = new Date(Date.parse(at) + backoffOf(config, run.attempt)).toISOString();
        return writeTransition(executor, tenantId, run, {
          state: "retrying",
          attempt: run.attempt,
          workerId: null,
          leaseExpiresAt: null,
          startedAt: run.startedAt,
          finishedAt: null,
          nextAttemptAt,
          errorCode: errorCode ?? "JOB_HANDLER_FAILED",
          cancelRequested: false,
          at,
          history: appendHistory(run, config, {
            state: "retrying",
            at,
            attempt: run.attempt,
            workerId,
            errorCode: errorCode ?? "JOB_HANDLER_FAILED",
            reason: "retry-scheduled",
          }),
        });
      });
    },

    recoverExpiredLeases: async (
      input: RecoverExpiredLeasesInput,
    ): Promise<readonly JobRunRecord[]> => {
      const tenantId = tenantOf();
      const at = toUtcTimestamp(input.at);
      return runInScope(options, { tenantId }, "write", async (executor) => {
        const expired = await executor.query<SqlRow>(
          `SELECT ${JOB_RUN_COLUMNS_QUALIFIED},
                  jd.retry_backoff_ms AS definition_retry_backoff_ms,
                  jd.lease_ms AS definition_lease_ms
             FROM job_runs jr
             JOIN job_definitions jd ON jd.id = jr.job_definition_id
            WHERE jr.tenant_id = $1 AND jr.state = 'running' AND jr.lease_expires_at <= $2
            ORDER BY jr.scheduled_at ASC NULLS LAST, jr.created_at ASC, jr.id ASC
            FOR UPDATE OF jr SKIP LOCKED`,
          [tenantId, at],
        );
        const recovered: JobRunRecord[] = [];
        for (const row of expired.rows) {
          const run = mapRun(row);
          const config: RunConfig = {
            retryBackoffMs: run.retryBackoffMs,
            maxRetryBackoffMs: run.maxRetryBackoffMs,
            leaseMs: run.leaseMs,
          };
          if (run.cancelRequested) {
            recovered.push(
              await writeTransition(executor, tenantId, run, {
                state: "cancelled",
                attempt: run.attempt,
                workerId: run.workerId,
                leaseExpiresAt: null,
                startedAt: run.startedAt,
                finishedAt: at,
                nextAttemptAt: null,
                errorCode: "JOB_CANCELLED",
                cancelRequested: true,
                at,
                history: terminalRun(run, "cancelled", at, "JOB_CANCELLED", "lease-expired", config),
              }),
            );
            continue;
          }
          if (run.attempt >= run.maxAttempts) {
            recovered.push(
              await writeTransition(executor, tenantId, run, {
                state: "dead-letter",
                attempt: run.attempt,
                workerId: run.workerId,
                leaseExpiresAt: null,
                startedAt: run.startedAt,
                finishedAt: at,
                nextAttemptAt: null,
                errorCode: "JOB_LEASE_EXPIRED",
                cancelRequested: false,
                at,
                history: terminalRun(run, "dead-letter", at, "JOB_LEASE_EXPIRED", "lease-expired", config),
              }),
            );
            continue;
          }
          recovered.push(
            await writeTransition(executor, tenantId, run, {
              state: "retrying",
              attempt: run.attempt,
              workerId: null,
              leaseExpiresAt: null,
              startedAt: run.startedAt,
              finishedAt: null,
              nextAttemptAt: at,
              errorCode: "JOB_LEASE_EXPIRED",
              cancelRequested: false,
              at,
              history: appendHistory(run, config, {
                state: "retrying",
                at,
                attempt: run.attempt,
                workerId: run.workerId,
                errorCode: "JOB_LEASE_EXPIRED",
                reason: "lease-expired",
              }),
            }),
          );
        }
        return Object.freeze(recovered);
      });
    },

    requestCancellation: async (
      input: RequestJobCancellationInput,
    ): Promise<JobRunRecord> => {
      const tenantId = tenantOf();
      const runId = requireRecordId(input.runId, "runId");
      const at = toUtcTimestamp(input.at);
      requireRecordId(input.actorId, "actorId");
      return runInScope(options, { tenantId }, "write", async (executor) => {
        const run = await lockRun(executor, tenantId, runId);
        if (run === null) {
          financeNotFound("job run");
        }
        if (TERMINAL_STATES.has(run.state)) {
          financePolicyViolation("runId", "The job run is already terminal.");
        }
        const config: RunConfig = {
          retryBackoffMs: run.retryBackoffMs,
          maxRetryBackoffMs: run.maxRetryBackoffMs,
          leaseMs: run.leaseMs,
        };
        if (run.state === "pending" || run.state === "retrying") {
          return writeTransition(executor, tenantId, run, {
            state: "cancelled",
            attempt: run.attempt,
            workerId: run.workerId,
            leaseExpiresAt: null,
            startedAt: run.startedAt,
            finishedAt: at,
            nextAttemptAt: null,
            errorCode: "JOB_CANCELLED",
            cancelRequested: false,
            at,
            history: terminalRun(run, "cancelled", at, "JOB_CANCELLED", "cancelled", config),
          });
        }
        return writeTransition(executor, tenantId, run, {
          state: run.state,
          attempt: run.attempt,
          workerId: run.workerId,
          leaseExpiresAt: run.lease?.expiresAt ?? null,
          startedAt: run.startedAt,
          finishedAt: run.finishedAt,
          nextAttemptAt: run.nextAttemptAt,
          errorCode: run.errorCode,
          cancelRequested: true,
          at,
          history: appendHistory(run, config, {
            state: run.state,
            at,
            attempt: run.attempt,
            workerId: run.workerId,
            errorCode: null,
            reason: "cancel-requested",
          }),
        });
      });
    },
  });
}
// END_BLOCK_JOB_STORE
