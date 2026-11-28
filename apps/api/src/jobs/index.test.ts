import { describe, expect, test } from "bun:test";
import { parseMinutes, toUtcTimestamp } from "@sup/data/foundation";
import type { Clock, UtcTimestamp } from "@sup/data/foundation";
import {
  BACKGROUND_JOBS_ERROR_CODES,
  DUMP_JOB_DEFINITIONS,
  JOB_LOG_MARKERS,
  JOB_RUN_ERROR_CODES,
  JOB_RUN_STATES,
  BackgroundJobsError,
  JobHandlerError,
  businessDateOf,
  computeNextJobRuns,
  computeScheduledInstants,
  createBackgroundJobs,
  createCapturingJobLogger,
  createInMemoryJobAuditSink,
  createInMemoryJobStore,
  createInMemorySnapshotStore,
  createJobHandlers,
  createJobHandlersRegistry,
  createNoopJobHandlerDependencies,
  createSnapshotService,
  formatCadence,
  type DailySnapshotTotals,
  type JobActor,
  type JobHandler,
  type JobHandlersRegistry,
  type JobRunRecord,
  type JobScheduleDefinition,
  type SnapshotTotalsSource,
} from "./index";

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const NOW = toUtcTimestamp("2026-11-28T14:00:00.000Z");

const ADMIN: JobActor = Object.freeze({
  id: "admin-1",
  roles: Object.freeze(["administrator"]),
  permissions: Object.freeze(["user:manage"]),
});

const NON_ADMIN: JobActor = Object.freeze({
  id: "manager-1",
  roles: Object.freeze(["manager"]),
  permissions: Object.freeze(["user:manage"]),
});

const AD_HOC_PERMISSION: JobActor = Object.freeze({
  id: "admin-2",
  roles: Object.freeze(["administrator"]),
  permissions: Object.freeze(["user:manage", "job:run"]),
});

const NO_PERMISSION: JobActor = Object.freeze({
  id: "admin-3",
  roles: Object.freeze(["administrator"]),
  permissions: Object.freeze([]),
});

interface ClockHarness {
  readonly clock: Clock;
  now(): UtcTimestamp;
  advance(milliseconds: number): void;
}

function createClock(start: string): ClockHarness {
  let current = Date.parse(start);
  return {
    clock: { now: () => new Date(current) },
    now: () => new Date(current).toISOString() as UtcTimestamp,
    advance: (milliseconds: number) => {
      current += milliseconds;
    },
  };
}

function utc(...values: readonly string[]): readonly UtcTimestamp[] {
  return values.map((value) => toUtcTimestamp(value));
}

function definitionFor(jobId: string): JobScheduleDefinition {
  const definition = DUMP_JOB_DEFINITIONS.find(
    (candidate) => candidate.jobId === jobId,
  );
  if (definition === undefined) {
    throw new Error(`Unknown job definition: ${jobId}`);
  }
  return definition;
}

function tunedDefinition(
  jobId: string,
  patch: Partial<JobScheduleDefinition>,
): JobScheduleDefinition {
  return Object.freeze({ ...definitionFor(jobId), ...patch });
}

function registryFor(
  jobId: string,
  handler: JobHandler,
): JobHandlersRegistry {
  return createJobHandlersRegistry({
    [definitionFor(jobId).handlerId]: handler,
  });
}

interface FixtureOptions {
  readonly at?: string;
  readonly definitions?: readonly JobScheduleDefinition[];
  readonly handlers?: JobHandlersRegistry;
  readonly snapshotSource?: SnapshotTotalsSource;
}

function createFixture(options: FixtureOptions = {}) {
  const clock = createClock(options.at ?? NOW);
  const logs = createCapturingJobLogger();
  const audit = createInMemoryJobAuditSink();
  const store = createInMemoryJobStore();
  const snapshotStore = createInMemorySnapshotStore();
  const snapshotSource: SnapshotTotalsSource =
    options.snapshotSource ?? {
      totalsFor: async () => ({
        planMinutes: parseMinutes(120),
        factMinutes: parseMinutes(90),
        closedTaskCount: 7,
      }),
    };
  const snapshots = createSnapshotService({
    store: snapshotStore,
    source: snapshotSource,
    clock: clock.clock,
    logger: logs.logger,
  });
  const handlers =
    options.handlers ??
    createJobHandlers(
      createNoopJobHandlerDependencies({ snapshots, snapshotSource }),
    );
  let counter = 0;
  const jobs = createBackgroundJobs({
    clock: clock.clock,
    logger: logs.logger,
    idGenerator: () => `run-${++counter}`,
    store,
    handlers,
    snapshots,
    audit,
    definitions: options.definitions,
  });
  return {
    clock,
    logs,
    audit,
    store,
    snapshotStore,
    snapshots,
    handlers,
    jobs,
    scheduler: jobs.scheduler,
    runner: jobs.runner,
  };
}

function firstRun(runs: readonly JobRunRecord[]): JobRunRecord {
  const run = runs[0];
  if (run === undefined) {
    throw new Error("Expected a job run.");
  }
  return run;
}

async function rejectionOf(promise: Promise<unknown>): Promise<BackgroundJobsError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(BackgroundJobsError);
    return error as BackgroundJobsError;
  }
  throw new Error("Expected the operation to reject.");
}

async function waitForStart(signal: Promise<void>): Promise<void> {
  await signal;
}

// ---------------------------------------------------------------------------
// Dump parity: schedule registry and disabled-by-default
// ---------------------------------------------------------------------------

describe("BackgroundJobs schedule registry", () => {
  test("ports every declared dump schedule and imports all jobs disabled", () => {
    const fixture = createFixture();
    const views = fixture.scheduler.listDefinitions();

    expect(views).toHaveLength(12);
    expect(views.map((view) => view.jobId)).toEqual([
      "access-restriction-data-fill",
      "daily-status-report",
      "daily-task-slice",
      "event-reminders",
      "late-comment-check",
      "mail-client",
      "registration-log-control",
      "schedule-gap-notifications",
      "search-index-merge",
      "search-index-update",
      "status-snapshot",
      "telegram-bot-poll",
    ]);

    const expectedDumpNames = [
      "ЗаполнениеДанныхДляОграниченияДоступа",
      "ЕжедневныйОтчетОСтатусахЗадач",
      "ЗаполнитьЕжедневныйСрезПоЗадачам",
      "ОтправитьНапоминанияОМероприятиях",
      "ПроверитьКомментарийКОпозданиямСотрудников",
      "ПочтовыйКлиент",
      "КонтрольЖурналаРегистрации",
      "ОтправитьУведомленияПоНезаполненномуГрафику",
      "СлияниеИндексаППД",
      "ОбновлениеИндексаППД",
      "СрезПлановогоВремени",
      "TelegramПолучениеДанныхОтБота",
    ];
    expect(new Set(views.map((view) => view.dumpName))).toEqual(
      new Set(expectedDumpNames),
    );
    for (const view of views) {
      expect(view.sourcePath.startsWith("sup_conf_xml/ScheduledJobs/")).toBe(
        true,
      );
    }

    // The dump leaves three jobs disabled; the other nine were enabled in 1C.
    expect(views.filter((view) => view.dumpEnabled)).toHaveLength(9);
    expect(
      views
        .filter((view) => !view.dumpEnabled)
        .map((view) => view.jobId)
        .sort(),
    ).toEqual([
      "access-restriction-data-fill",
      "event-reminders",
      "schedule-gap-notifications",
    ]);

    // Parity rule 1: every definition imports disabled regardless of the dump flag.
    expect(views.every((view) => view.enabled === false)).toBe(true);

    // Two jobs have no Ext/Schedule.xml and retain the default daily 00:00 cadence.
    expect(
      views.find((view) => view.jobId === "event-reminders")?.schedulePath,
    ).toBeNull();
    expect(
      views.find((view) => view.jobId === "schedule-gap-notifications")
        ?.schedulePath,
    ).toBeNull();

    const cadenceByJob = new Map(
      views.map((view) => [view.jobId, view.cadenceLabel]),
    );
    expect(cadenceByJob.get("access-restriction-data-fill")).toBe(
      "every 60s with 60s pause",
    );
    expect(cadenceByJob.get("daily-status-report")).toBe("every 300s");
    expect(cadenceByJob.get("daily-task-slice")).toBe("daily at 23:50");
    expect(cadenceByJob.get("event-reminders")).toBe("daily at 00:00");
    expect(cadenceByJob.get("late-comment-check")).toBe("daily at 21:00");
    expect(cadenceByJob.get("mail-client")).toBe("every 60s from 00:00");
    expect(cadenceByJob.get("registration-log-control")).toBe(
      "daily at 09:00, 18:00",
    );
    expect(cadenceByJob.get("schedule-gap-notifications")).toBe(
      "daily at 00:00",
    );
    expect(cadenceByJob.get("search-index-merge")).toBe("daily at 01:00");
    expect(cadenceByJob.get("search-index-update")).toBe(
      "every 60s from 08:00",
    );
    expect(cadenceByJob.get("status-snapshot")).toBe("daily at 17:10");
    expect(cadenceByJob.get("telegram-bot-poll")).toBe("every 300s");

    for (const view of views) {
      expect(view.timezone.id).toBe("Europe/Moscow");
      expect(view.timezone.utcOffsetMinutes).toBe(180);
      expect(view.maxAttempts).toBe(4);
      expect(view.retryBackoffMs).toBe(10_000);
      expect(view.lockingMode).toBe("exclusive-lease");
      expect(view.idempotencyStrategy).toBe("scheduled-instant");
      expect(view.nextRuns.length).toBe(3);
    }
  });

  test("default handler registry covers every declared handler id", () => {
    const fixture = createFixture();
    const dependencies = createNoopJobHandlerDependencies({
      snapshots: fixture.snapshots,
    });
    const handlers = createJobHandlers(dependencies);
    for (const definition of DUMP_JOB_DEFINITIONS) {
      expect(handlers.has(definition.handlerId)).toBe(true);
    }
  });

  test("computes deterministic timezone-aware next runs", () => {
    expect(
      computeNextJobRuns(definitionFor("status-snapshot"), NOW, 3),
    ).toEqual(
      utc(
        "2026-11-28T14:10:00.000Z",
        "2026-11-29T14:10:00.000Z",
        "2026-11-30T14:10:00.000Z",
      ),
    );
    expect(
      computeNextJobRuns(definitionFor("daily-task-slice"), NOW, 2),
    ).toEqual(
      utc("2026-11-28T20:50:00.000Z", "2026-11-29T20:50:00.000Z"),
    );
    expect(
      computeNextJobRuns(definitionFor("daily-status-report"), NOW, 3),
    ).toEqual(
      utc(
        "2026-11-28T14:05:00.000Z",
        "2026-11-28T14:10:00.000Z",
        "2026-11-28T14:15:00.000Z",
      ),
    );
    expect(computeNextJobRuns(definitionFor("mail-client"), NOW, 3)).toEqual(
      utc(
        "2026-11-28T14:00:01.000Z",
        "2026-11-28T14:01:01.000Z",
        "2026-11-28T14:02:01.000Z",
      ),
    );
    expect(
      computeNextJobRuns(definitionFor("registration-log-control"), NOW, 3),
    ).toEqual(
      utc(
        "2026-11-28T15:00:00.000Z",
        "2026-11-29T06:00:00.000Z",
        "2026-11-29T15:00:00.000Z",
      ),
    );
    expect(
      computeNextJobRuns(definitionFor("search-index-update"), NOW, 2),
    ).toEqual(
      utc("2026-11-28T14:01:00.000Z", "2026-11-28T14:02:00.000Z"),
    );
    expect(
      computeNextJobRuns(definitionFor("access-restriction-data-fill"), NOW, 2),
    ).toEqual(
      utc("2026-11-28T14:02:00.000Z", "2026-11-28T14:04:00.000Z"),
    );

    expect(
      computeScheduledInstants(
        definitionFor("status-snapshot"),
        toUtcTimestamp("2026-11-28T14:00:00.000Z"),
        toUtcTimestamp("2026-11-28T14:10:00.000Z"),
      ),
    ).toEqual(utc("2026-11-28T14:10:00.000Z"));
    expect(
      computeScheduledInstants(
        definitionFor("status-snapshot"),
        toUtcTimestamp("2026-11-28T14:10:00.000Z"),
        toUtcTimestamp("2026-11-28T14:10:00.000Z"),
      ),
    ).toEqual([]);
  });

  test("formats cadence labels stable for ops inspection", () => {
    expect(
      formatCadence({ kind: "daily", times: ["09:00", "18:00"] }),
    ).toBe("daily at 09:00, 18:00");
    expect(
      formatCadence({
        kind: "interval",
        everySeconds: 60,
        anchorSecondsOfDay: 0,
        repeatPauseSeconds: 60,
      }),
    ).toBe("every 60s with 60s pause");
    expect(
      formatCadence({
        kind: "interval",
        everySeconds: 60,
        anchorSecondsOfDay: 8 * 3600,
        repeatPauseSeconds: 0,
      }),
    ).toBe("every 60s from 08:00");
  });
});

// ---------------------------------------------------------------------------
// Enqueue semantics
// ---------------------------------------------------------------------------

describe("BackgroundJobs scheduler enqueue", () => {
  test("disabled jobs never enqueue and due instances are deduplicated", async () => {
    const fixture = createFixture({ at: "2026-11-28T14:10:00.000Z" });

    const firstTick = await fixture.scheduler.tick();
    expect(firstTick.enqueued).toEqual([]);
    expect(firstTick.skippedDisabled).toBe(12);
    expect((await fixture.scheduler.listRuns(ADMIN)).length).toBe(0);

    await fixture.scheduler.enable(ADMIN, "status-snapshot");
    const secondTick = await fixture.scheduler.tick();
    expect(secondTick.enqueued).toHaveLength(1);
    expect(firstRun(secondTick.enqueued).scheduledInstant).toBe(
      toUtcTimestamp("2026-11-28T14:10:00.000Z"),
    );
    expect(firstRun(secondTick.enqueued).state).toBe("pending");

    const thirdTick = await fixture.scheduler.tick();
    expect(thirdTick.enqueued).toEqual([]);
    expect((await fixture.scheduler.listRuns(ADMIN)).length).toBe(1);

    // Next business day's 17:10 is a distinct (job, instant) instance.
    fixture.clock.advance(86_400_000);
    const fourthTick = await fixture.scheduler.tick();
    expect(fourthTick.enqueued).toHaveLength(1);
    expect(firstRun(fourthTick.enqueued).scheduledInstant).toBe(
      toUtcTimestamp("2026-11-29T14:10:00.000Z"),
    );

    // Disabling stops future enqueueing but never re-enables itself.
    await fixture.scheduler.disable(ADMIN, "status-snapshot");
    fixture.clock.advance(86_400_000);
    const fifthTick = await fixture.scheduler.tick();
    expect(fifthTick.enqueued).toEqual([]);
    expect((await fixture.scheduler.listRuns(ADMIN)).length).toBe(2);
  });

  test("manual triggers require the canonical administrator permission", async () => {
    const fixture = createFixture();

    const managerError = await rejectionOf(
      fixture.scheduler.triggerManual(NON_ADMIN, { jobId: "mail-client" }),
    );
    expect(managerError.code).toBe(
      BACKGROUND_JOBS_ERROR_CODES[1],
    );
    expect(managerError.reason).toBe("administrator-required");

    const adHocError = await rejectionOf(
      fixture.scheduler.triggerManual(AD_HOC_PERMISSION, {
        jobId: "mail-client",
      }),
    );
    expect(adHocError.reason).toBe("non-canonical-permission");

    const noPermissionError = await rejectionOf(
      fixture.scheduler.triggerManual(NO_PERMISSION, {
        jobId: "mail-client",
      }),
    );
    expect(noPermissionError.reason).toBe("user-manage-required");

    const inspectError = await rejectionOf(fixture.scheduler.inspect(NON_ADMIN));
    expect(inspectError.reason).toBe("administrator-required");

    expect(fixture.logs.entries).toContain(
      JOB_LOG_MARKERS.permissionDenied,
    );
  });

  test("manual trigger deduplicates by idempotency key and returns the prior result", async () => {
    let calls = 0;
    const fixture = createFixture({
      handlers: registryFor("mail-client", async () => {
        calls += 1;
      }),
    });

    const first = await fixture.scheduler.triggerManual(ADMIN, {
      jobId: "mail-client",
      idempotencyKey: "rerun-1",
    });
    expect(first.created).toBe(true);

    const duplicate = await fixture.scheduler.triggerManual(ADMIN, {
      jobId: "mail-client",
      idempotencyKey: "rerun-1",
    });
    expect(duplicate.created).toBe(false);
    expect(duplicate.run.id).toBe(first.run.id);

    const executed = await fixture.runner.runDue("worker-a");
    expect(firstRun(executed).state).toBe("succeeded");
    expect(calls).toBe(1);

    const afterExecution = await fixture.scheduler.triggerManual(ADMIN, {
      jobId: "mail-client",
      idempotencyKey: "rerun-1",
    });
    expect(afterExecution.created).toBe(false);
    expect(afterExecution.run.id).toBe(first.run.id);
    expect(afterExecution.run.state).toBe("succeeded");
    expect(calls).toBe(1);

    expect(
      fixture.audit.entries().filter((entry) => entry.action === "job-manual-triggered"),
    ).toHaveLength(1);
    expect(
      fixture.audit.entries().filter((entry) => entry.action === "job-manual-rerun"),
    ).toHaveLength(2);
  });
});

// ---------------------------------------------------------------------------
// Locking and leases
// ---------------------------------------------------------------------------

describe("BackgroundJobs locking", () => {
  test("two concurrent store claims receive different runs", async () => {
    const store = createInMemoryJobStore();
    const at = toUtcTimestamp("2026-11-28T14:00:00.000Z");
    await store.enqueueRun({
      id: "run-a",
      jobId: "mail-client",
      trigger: "scheduled",
      scheduledInstant: toUtcTimestamp("2026-11-28T14:00:01.000Z"),
      idempotencyKey: "scheduled:mail-client:2026-11-28T14:00:01.000Z",
      maxAttempts: 4,
      retryBackoffMs: 10_000,
      maxRetryBackoffMs: 600_000,
      leaseMs: 60_000,
      at,
    });
    await store.enqueueRun({
      id: "run-b",
      jobId: "mail-client",
      trigger: "scheduled",
      scheduledInstant: toUtcTimestamp("2026-11-28T14:01:01.000Z"),
      idempotencyKey: "scheduled:mail-client:2026-11-28T14:01:01.000Z",
      maxAttempts: 4,
      retryBackoffMs: 10_000,
      maxRetryBackoffMs: 600_000,
      leaseMs: 60_000,
      at,
    });

    const [left, right] = await Promise.all([
      store.claimDueRun({ workerId: "worker-a", at }),
      store.claimDueRun({ workerId: "worker-b", at }),
    ]);
    expect(left).not.toBeNull();
    expect(right).not.toBeNull();
    expect(left?.id).not.toBe(right?.id);
    expect(new Set([left?.id, right?.id]).size).toBe(2);
    expect(left?.state).toBe("running");
    expect(right?.state).toBe("running");
  });

  test("leases renew only for the owning worker and block foreign release", async () => {
    const store = createInMemoryJobStore();
    const at = toUtcTimestamp("2026-11-28T14:00:00.000Z");
    await store.enqueueRun({
      id: "run-lease",
      jobId: "mail-client",
      trigger: "manual",
      idempotencyKey: "manual:mail-client:lease",
      maxAttempts: 4,
      retryBackoffMs: 10_000,
      maxRetryBackoffMs: 600_000,
      leaseMs: 60_000,
      at,
    });
    const claimed = await store.claimDueRun({ workerId: "worker-a", at });
    expect(claimed?.lease?.workerId).toBe("worker-a");
    expect(claimed?.lease?.expiresAt).toBe(
      toUtcTimestamp("2026-11-28T14:01:00.000Z"),
    );

    const foreignRenewal = await store.renewLease({
      runId: "run-lease",
      workerId: "worker-b",
      at: toUtcTimestamp("2026-11-28T14:00:10.000Z"),
    });
    expect(foreignRenewal).toBeNull();

    const renewed = await store.renewLease({
      runId: "run-lease",
      workerId: "worker-a",
      at: toUtcTimestamp("2026-11-28T14:00:10.000Z"),
    });
    expect(renewed?.lease?.expiresAt).toBe(
      toUtcTimestamp("2026-11-28T14:01:10.000Z"),
    );

    // An expired lease cannot be renewed; recovery owns that transition.
    const expiredRenewal = await store.renewLease({
      runId: "run-lease",
      workerId: "worker-a",
      at: toUtcTimestamp("2026-11-28T14:02:00.000Z"),
    });
    expect(expiredRenewal).toBeNull();

    const foreignRelease = await rejectionOf(
      store.releaseRun({
        runId: "run-lease",
        workerId: "worker-b",
        at: toUtcTimestamp("2026-11-28T14:00:20.000Z"),
        outcome: "succeeded",
      }),
    );
    expect(foreignRelease.reason).toBe("lease-not-held");
  });

  test("two workers cannot execute the same run concurrently", async () => {
    let started = 0;
    let releaseGate: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      releaseGate = resolve;
    });
    let signalStarted: () => void = () => undefined;
    const startedSignal = new Promise<void>((resolve) => {
      signalStarted = resolve;
    });
    const definition = tunedDefinition("mail-client", {
      timeoutMs: 5_000,
      leaseMs: 60_000,
    });
    const fixture = createFixture({
      definitions: [definition],
      handlers: registryFor("mail-client", async () => {
        started += 1;
        signalStarted();
        await gate;
      }),
    });

    await fixture.scheduler.triggerManual(ADMIN, {
      jobId: "mail-client",
      idempotencyKey: "exclusive-1",
    });
    const firstExecution = fixture.runner.runDue("worker-a");
    await waitForStart(startedSignal);

    const secondExecution = await fixture.runner.runDue("worker-b");
    expect(secondExecution).toEqual([]);
    expect(started).toBe(1);

    releaseGate();
    const firstResult = firstRun(await firstExecution);
    expect(firstResult.state).toBe("succeeded");
    expect(firstResult.attempt).toBe(1);
    expect(firstResult.lease).toBeNull();
  });

  test("expired leases are recovered for another worker", async () => {
    let calls = 0;
    let releaseFirst: () => void = () => undefined;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let signalStarted: () => void = () => undefined;
    const startedSignal = new Promise<void>((resolve) => {
      signalStarted = resolve;
    });
    const definition = tunedDefinition("mail-client", {
      timeoutMs: 5_000,
      leaseMs: 1_000,
      maxAttempts: 3,
    });
    const fixture = createFixture({
      definitions: [definition],
      handlers: registryFor("mail-client", async () => {
        calls += 1;
        if (calls === 1) {
          signalStarted();
          await firstGate;
        }
      }),
    });

    await fixture.scheduler.triggerManual(ADMIN, {
      jobId: "mail-client",
      idempotencyKey: "lease-1",
    });
    const firstExecution = fixture.runner.runDue("worker-a");
    await waitForStart(startedSignal);

    fixture.clock.advance(2_000);
    const recovered = await fixture.runner.recoverExpiredLeases();
    expect(recovered).toHaveLength(1);
    expect(firstRun(recovered).state).toBe("retrying");
    expect(firstRun(recovered).errorCode).toBe("JOB_LEASE_EXPIRED");

    const secondExecution = await fixture.runner.runDue("worker-b");
    const secondRun = firstRun(secondExecution);
    expect(secondRun.state).toBe("succeeded");
    expect(secondRun.attempt).toBe(2);
    expect(calls).toBe(2);

    releaseFirst();
    const firstResult = firstRun(await firstExecution);
    // Worker A lost its lease; the store keeps the run that worker B completed.
    expect(firstResult.state).toBe("succeeded");
    expect(firstResult.id).toBe(secondRun.id);
    expect(firstResult.history.map((entry) => entry.state)).toEqual([
      "pending",
      "running",
      "retrying",
      "running",
      "succeeded",
    ]);
  });
});

// ---------------------------------------------------------------------------
// Timeout, retry and dead-letter
// ---------------------------------------------------------------------------

describe("BackgroundJobs failure handling", () => {
  test("a handler that exceeds its timeout retries then dead-letters", async () => {
    const definition = tunedDefinition("mail-client", {
      timeoutMs: 20,
      leaseMs: 1_000,
      maxAttempts: 2,
      retryBackoffMs: 10,
      maxRetryBackoffMs: 10,
    });
    const fixture = createFixture({
      definitions: [definition],
      handlers: registryFor(
        "mail-client",
        () => new Promise<void>(() => undefined),
      ),
    });

    await fixture.scheduler.triggerManual(ADMIN, {
      jobId: "mail-client",
      idempotencyKey: "timeout-1",
    });
    const firstExecution = firstRun(await fixture.runner.runDue("worker-a"));
    expect(firstExecution.state).toBe("retrying");
    expect(firstExecution.errorCode).toBe("JOB_TIMEOUT");
    expect(firstExecution.nextAttemptAt).toBe(
      toUtcTimestamp("2026-11-28T14:00:00.010Z"),
    );

    fixture.clock.advance(10);
    const deadLettered = firstRun(await fixture.runner.runDue("worker-a"));
    expect(deadLettered.state).toBe("dead-letter");
    expect(deadLettered.errorCode).toBe("JOB_TIMEOUT");
    expect(deadLettered.finishedAt).toBe(
      toUtcTimestamp("2026-11-28T14:00:00.010Z"),
    );
    expect(deadLettered.history.map((entry) => entry.state)).toEqual([
      "pending",
      "running",
      "retrying",
      "running",
      "dead-letter",
    ]);
    expect(fixture.logs.entries).toContain(JOB_LOG_MARKERS.deadLetter);
  });

  test("retry backoff doubles up to the configured ceiling and dead-letters", async () => {
    const definition = tunedDefinition("telegram-bot-poll", {
      timeoutMs: 1_000,
      leaseMs: 5_000,
      maxAttempts: 3,
      retryBackoffMs: 1_000,
      maxRetryBackoffMs: 1_500,
    });
    const fixture = createFixture({
      definitions: [definition],
      handlers: registryFor("telegram-bot-poll", async () => {
        throw new Error("raw provider payload hunter2");
      }),
    });

    await fixture.scheduler.triggerManual(ADMIN, {
      jobId: "telegram-bot-poll",
      idempotencyKey: "backoff-1",
    });
    const firstAttempt = firstRun(await fixture.runner.runDue("worker-a"));
    expect(firstAttempt.state).toBe("retrying");
    expect(firstAttempt.nextAttemptAt).toBe(
      toUtcTimestamp("2026-11-28T14:00:01.000Z"),
    );
    expect(firstAttempt.errorCode).toBe("JOB_HANDLER_FAILED");

    fixture.clock.advance(999);
    expect(await fixture.runner.runDue("worker-a")).toEqual([]);

    fixture.clock.advance(1);
    const secondAttempt = firstRun(await fixture.runner.runDue("worker-a"));
    expect(secondAttempt.state).toBe("retrying");
    // 1000ms * 2^1 = 2000ms, capped at the 1500ms ceiling.
    expect(secondAttempt.nextAttemptAt).toBe(
      toUtcTimestamp("2026-11-28T14:00:02.500Z"),
    );

    fixture.clock.advance(1_500);
    const thirdAttempt = firstRun(await fixture.runner.runDue("worker-a"));
    expect(thirdAttempt.state).toBe("dead-letter");
    expect(thirdAttempt.attempt).toBe(3);
    expect(thirdAttempt.errorCode).toBe("JOB_HANDLER_FAILED");

    const serialized = JSON.stringify(thirdAttempt);
    expect(serialized).not.toContain("hunter2");
    expect(serialized).not.toContain("raw provider payload");
    expect(fixture.logs.entries.join("\n")).not.toContain("hunter2");
  });

  test("non-retryable bounded handler errors fail immediately", async () => {
    const fixture = createFixture({
      handlers: registryFor("mail-client", async () => {
        throw new JobHandlerError("JOB_POLICY_REJECTED", { retryable: false });
      }),
    });

    await fixture.scheduler.triggerManual(ADMIN, {
      jobId: "mail-client",
      idempotencyKey: "policy-1",
    });
    const run = firstRun(await fixture.runner.runDue("worker-a"));
    expect(run.state).toBe("failed");
    expect(run.errorCode).toBe("JOB_POLICY_REJECTED");
    expect(run.attempt).toBe(1);
    expect(run.finishedAt).toBe(NOW);
    const boundedCode = run.errorCode;
    expect(boundedCode).not.toBeNull();
    if (boundedCode !== null) {
      expect(JOB_RUN_ERROR_CODES as readonly string[]).toContain(boundedCode);
    }
  });

  test("missing handlers produce a bounded failure without leaking configuration", async () => {
    const fixture = createFixture({
      definitions: [definitionFor("mail-client")],
      handlers: createJobHandlersRegistry({}),
    });
    await fixture.scheduler.triggerManual(ADMIN, {
      jobId: "mail-client",
      idempotencyKey: "missing-handler-1",
    });
    const run = firstRun(await fixture.runner.runDue("worker-a"));
    expect(run.state).toBe("failed");
    expect(run.errorCode).toBe("JOB_HANDLER_MISSING");
    expect(run.attempt).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// Cancellation
// ---------------------------------------------------------------------------

describe("BackgroundJobs cancellation", () => {
  test("pending runs cancel immediately and terminal runs cannot be cancelled", async () => {
    const fixture = createFixture();
    const manual = await fixture.scheduler.triggerManual(ADMIN, {
      jobId: "mail-client",
      idempotencyKey: "cancel-1",
    });

    const cancelled = await fixture.scheduler.cancel(ADMIN, {
      runId: manual.run.id,
    });
    expect(cancelled.state).toBe("cancelled");
    expect(cancelled.errorCode).toBe("JOB_CANCELLED");
    expect(cancelled.finishedAt).toBe(NOW);
    expect(cancelled.history.map((entry) => entry.state)).toEqual([
      "pending",
      "cancelled",
    ]);

    const terminalError = await rejectionOf(
      fixture.scheduler.cancel(ADMIN, { runId: manual.run.id }),
    );
    expect(terminalError.reason).toBe("run-terminal");
    expect(fixture.logs.entries).toContain(JOB_LOG_MARKERS.cancelJob);
  });

  test("a running cancellation is honoured after the handler returns", async () => {
    let releaseGate: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      releaseGate = resolve;
    });
    let signalStarted: () => void = () => undefined;
    const startedSignal = new Promise<void>((resolve) => {
      signalStarted = resolve;
    });
    const fixture = createFixture({
      definitions: [definitionFor("mail-client")],
      handlers: registryFor("mail-client", async () => {
        signalStarted();
        await gate;
      }),
    });
    const manual = await fixture.scheduler.triggerManual(ADMIN, {
      jobId: "mail-client",
      idempotencyKey: "cancel-running-1",
    });
    const execution = fixture.runner.runDue("worker-a");
    await waitForStart(startedSignal);

    const requested = await fixture.runner.cancel(ADMIN, {
      runId: manual.run.id,
    });
    expect(requested.state).toBe("running");
    expect(requested.cancelRequested).toBe(true);

    releaseGate();
    const finished = firstRun(await execution);
    expect(finished.state).toBe("cancelled");
    expect(finished.errorCode).toBe("JOB_CANCELLED");
    expect(finished.history.map((entry) => entry.state)).toEqual([
      "pending",
      "running",
      "running",
      "cancelled",
    ]);
  });
});

// ---------------------------------------------------------------------------
// Snapshots
// ---------------------------------------------------------------------------

describe("BackgroundJobs snapshots", () => {
  test("daily snapshots persist plan, fact and closed totals for the business date", async () => {
    const captured: string[] = [];
    const snapshotSource: SnapshotTotalsSource = {
      totalsFor: async ({ businessDate }): Promise<DailySnapshotTotals> => {
        captured.push(businessDate);
        return {
          planMinutes: parseMinutes(120),
          factMinutes: parseMinutes(90),
          closedTaskCount: 7,
        };
      },
    };
    const fixture = createFixture({
      at: "2026-11-28T20:50:00.000Z",
      snapshotSource,
    });

    await fixture.scheduler.enable(ADMIN, "daily-task-slice");
    const tick = await fixture.scheduler.tick();
    expect(tick.enqueued).toHaveLength(1);
    expect(firstRun(tick.enqueued).scheduledInstant).toBe(
      toUtcTimestamp("2026-11-28T20:50:00.000Z"),
    );

    const executed = firstRun(await fixture.runner.runDue("worker-a"));
    expect(executed.state).toBe("succeeded");
    expect(captured).toEqual(["2026-11-28"]);

    const snapshot = await fixture.snapshots.get("2026-11-28");
    expect(snapshot).not.toBeNull();
    expect(snapshot?.planMinutes).toBe(parseMinutes(120));
    expect(snapshot?.factMinutes).toBe(parseMinutes(90));
    expect(snapshot?.closedTaskCount).toBe(7);
    expect(snapshot?.capturedAt).toBe(
      toUtcTimestamp("2026-11-28T20:50:00.000Z"),
    );

    // Idempotent per business date: a later capture cannot overwrite the first totals.
    const repeated = await fixture.snapshots.capture({
      businessDate: "2026-11-28",
      totals: {
        planMinutes: parseMinutes(999),
        factMinutes: parseMinutes(1),
        closedTaskCount: 1,
      },
    });
    expect(repeated.planMinutes).toBe(parseMinutes(120));
    expect(repeated.closedTaskCount).toBe(7);

    expect(fixture.logs.entries).toContain(JOB_LOG_MARKERS.executeJob);
    expect(fixture.logs.entries).toContain(JOB_LOG_MARKERS.writeSnapshot);
    expect(fixture.logs.entries).toContain(JOB_LOG_MARKERS.completeJob);
  });

  test("business dates follow the Europe/Moscow offset", () => {
    const timezone = definitionFor("status-snapshot").timezone;
    expect(
      businessDateOf(toUtcTimestamp("2026-11-28T20:59:59.999Z"), timezone),
    ).toBe("2026-11-28");
    expect(businessDateOf(toUtcTimestamp("2026-11-28T21:00:00.000Z"), timezone)).toBe(
      "2026-11-29",
    );
  });
});

// ---------------------------------------------------------------------------
// Inspection, audit and hygiene
// ---------------------------------------------------------------------------

describe("BackgroundJobs ops inspection and logging", () => {
  test("inspection exposes schedule, counts, last run and next runs", async () => {
    const fixture = createFixture({ at: "2026-11-28T14:10:00.000Z" });
    await fixture.scheduler.enable(ADMIN, "status-snapshot");
    await fixture.scheduler.tick();
    const executed = firstRun(await fixture.runner.runDue("worker-a"));
    expect(executed.state).toBe("succeeded");

    const inspection = await fixture.scheduler.inspect(ADMIN);
    expect(inspection.lastTickAt).toBe(
      toUtcTimestamp("2026-11-28T14:10:00.000Z"),
    );
    expect(inspection.totals.succeeded).toBe(1);
    const job = inspection.jobs.find(
      (entry) => entry.jobId === "status-snapshot",
    );
    expect(job).toBeDefined();
    expect(job?.enabled).toBe(true);
    expect(job?.dumpEnabled).toBe(true);
    expect(job?.counts.succeeded).toBe(1);
    expect(job?.nextRuns).toHaveLength(3);
    expect(job?.nextRuns[0]).toBe(
      toUtcTimestamp("2026-11-29T14:10:00.000Z"),
    );
    expect(job?.lastRun?.id).toBe(executed.id);

    const succeeded = await fixture.scheduler.listRuns(ADMIN, {
      state: "succeeded",
    });
    expect(succeeded).toHaveLength(1);
    expect(succeeded[0]?.id).toBe(executed.id);

    expect(fixture.audit.entries().map((entry) => entry.action)).toEqual(
      expect.arrayContaining([
        "job-run-enqueued",
        "job-run-claimed",
        "job-run-succeeded",
        "job-enabled",
      ]),
    );
  });

  test("logs contain only fixed markers without identities or payloads", async () => {
    const fixture = createFixture({
      at: "2026-11-28T20:50:00.000Z",
      handlers: registryFor("daily-task-slice", async () => {
        throw new Error("secret payroll payload hunter2");
      }),
    });
    await fixture.scheduler.enable(ADMIN, "daily-task-slice");
    await fixture.scheduler.tick();
    const failed = firstRun(await fixture.runner.runDue("worker-a"));
    expect(failed.state).toBe("retrying");
    await fixture.scheduler.inspect(ADMIN);

    // Capture a snapshot deliberately so the required snapshot marker is exercised too.
    await fixture.snapshots.capture({
      businessDate: "2026-11-28",
      totals: {
        planMinutes: parseMinutes(1),
        factMinutes: parseMinutes(1),
        closedTaskCount: 0,
      },
    });

    expect(fixture.logs.entries.length).toBeGreaterThan(0);
    for (const entry of fixture.logs.entries) {
      expect(entry).toMatch(
        /^\[BackgroundJobs\]\[[A-Za-z]+\]\[BLOCK_[A-Z_]+\]$/,
      );
    }
    expect(fixture.logs.entries).toContain(JOB_LOG_MARKERS.executeJob);
    expect(fixture.logs.entries).toContain(JOB_LOG_MARKERS.writeSnapshot);

    const joined = fixture.logs.entries.join("\n");
    for (const forbidden of [
      "admin-1",
      "secret payroll payload",
      "hunter2",
      failed.id,
      "2026-11-28",
      "tenant-a",
    ]) {
      expect(joined).not.toContain(forbidden);
    }
  });

  test("run states use the declared closed vocabulary", async () => {
    const fixture = createFixture();
    const manual = await fixture.scheduler.triggerManual(ADMIN, {
      jobId: "mail-client",
      idempotencyKey: "vocabulary-1",
    });
    expect(JOB_RUN_STATES).toContain(manual.run.state);
    expect(manual.run.history.every((entry) => JOB_RUN_STATES.includes(entry.state))).toBe(
      true,
    );
    expect(Object.isFrozen(manual.run.history)).toBe(true);
  });
});
