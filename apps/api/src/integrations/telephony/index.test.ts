import { describe, expect, test } from "bun:test";
import { toUtcTimestamp } from "@sup/data/foundation";
import type { Clock, UtcTimestamp } from "@sup/data/foundation";
import {
  CALL_DIRECTION_SOURCE_CODES,
  CALL_DIRECTIONS,
  DEFAULT_PHONE_SUFFIX_DIGITS,
  TELEPHONY_LOG_MARKERS,
  TELEPHONY_PARITY_NOTES,
  TELEPHONY_PERMISSIONS,
  TelephonyIntegrationError,
  createCallDeduplicator,
  createCapturingTelephonyLogger,
  createInMemoryCallRepository,
  createInMemoryCdrParser,
  createInMemoryConsultationTaskLinkPort,
  createInMemoryRecordingSource,
  createInMemoryTelephonyAttachmentPort,
  createInMemoryTelephonyClientLookup,
  createInMemoryTelephonyEmployeeLookup,
  createInMemoryTelephonyProvider,
  createTelephoneCall,
  createTelephonyIntegration,
  deriveCallSourceCode,
  directionFromSourceCode,
  durationMinutesFromSeconds,
  maskPhoneNumber,
  normalizePhoneNumber,
  parseTelephonyProviderEvent,
  phoneMatchSuffix,
  type CallHistoryEntry,
  type CallLinkService,
  type CallRepository,
  type CallService,
  type CallUpdateLedgerEntry,
  type InMemoryCallRepository,
  type IngestCallEventResult,
  type InMemoryClientLookupEntry,
  type InMemoryConsultationTaskSeed,
  type InMemoryEmployeeLookupEntry,
  type InMemoryRecordingFile,
  type InMemoryTelephonyProvider,
  type RecordingService,
  type TelephonyActor,
  type TelephonyClientMatch,
  type TelephonyIntegration,
} from "./index";

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const NOW: UtcTimestamp = toUtcTimestamp("2026-11-28T10:00:00.000Z");
const NOW_PLUS: UtcTimestamp = toUtcTimestamp("2026-11-28T10:02:05.000Z");
const START_UNIX = Math.floor(Date.parse(NOW) / 1000);
const END_UNIX = Math.floor(Date.parse(NOW_PLUS) / 1000);
const TENANT = "tenant-a";
const RECORDING_REF = "https://records.example/1001.mp3";
const RECORDING_BYTES = new Uint8Array([1, 2, 3, 4, 5]);

const SERVICE: TelephonyActor = Object.freeze({
  id: "telephony-worker",
  kind: "service",
  tenantId: TENANT,
  permissions: Object.freeze([]),
});

const READER: TelephonyActor = Object.freeze({
  id: "reader",
  kind: "internal",
  tenantId: TENANT,
  permissions: Object.freeze(["task:read"]),
  employeeId: "emp-9",
});

const WRITER: TelephonyActor = Object.freeze({
  id: "writer",
  kind: "internal",
  tenantId: TENANT,
  permissions: Object.freeze(["task:update"]),
});

const CLIENT: TelephonyActor = Object.freeze({
  id: "client-user",
  kind: "client",
  tenantId: TENANT,
  permissions: Object.freeze(["task:read"]),
});

const CLIENT_MATCH: TelephonyClientMatch = Object.freeze({
  counterpartyId: "cp-1",
  counterpartyPresentation: "Ivanov (Acme)",
  clientEmployeeId: "ce-1",
  contactId: "contact-1",
});

const DEFAULT_CLIENTS: readonly InMemoryClientLookupEntry[] = Object.freeze([
  Object.freeze({ phone: "+7 (999) 123-45-67", match: CLIENT_MATCH }),
]);

const DEFAULT_EMPLOYEES: readonly InMemoryEmployeeLookupEntry[] = Object.freeze([
  Object.freeze({
    phone: "+7 (495) 000-11-22",
    employeeId: "emp-7",
    displayName: "Petrov",
  }),
]);

const DEFAULT_TASKS: readonly InMemoryConsultationTaskSeed[] = Object.freeze([
  Object.freeze({ taskId: "task-a", tenantId: TENANT, clientId: "cp-1" }),
  Object.freeze({ taskId: "task-b", tenantId: TENANT, clientId: "cp-1" }),
]);

const DEFAULT_RECORDINGS: readonly InMemoryRecordingFile[] = Object.freeze([
  Object.freeze({
    sourceRef: RECORDING_REF,
    bytes: RECORDING_BYTES,
    filename: "call.mp3",
    contentType: "audio/mpeg",
  }),
]);

interface ClockHarness {
  readonly clock: Clock;
  now(): UtcTimestamp;
  advance(milliseconds: number): void;
}

function createClock(start: string = NOW): ClockHarness {
  let current = Date.parse(start);
  return {
    clock: { now: () => new Date(current) },
    now: () => toUtcTimestamp(new Date(current)),
    advance: (milliseconds: number) => {
      current += milliseconds;
    },
  };
}

function baseEvent(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    providerCallId: "call-1001",
    updateId: "upd-1",
    kind: "started",
    direction: 0,
    fromNumber: "+7 (999) 123-45-67",
    toNumber: "+7 (495) 000-11-22",
    startedAtUnixSeconds: START_UNIX,
    endedAtUnixSeconds: null,
    durationSeconds: null,
    recordingSourceRef: null,
    comment: null,
    spam: false,
    ...overrides,
  };
}

function endedEvent(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return baseEvent({
    updateId: "upd-2",
    kind: "ended",
    endedAtUnixSeconds: END_UNIX,
    durationSeconds: 125,
    recordingSourceRef: RECORDING_REF,
    comment: "Follow up",
    ...overrides,
  });
}

function makeCallRecord(
  overrides: Record<string, unknown> = {},
): ReturnType<typeof createTelephoneCall> {
  return createTelephoneCall({
    id: "call-1",
    tenantId: TENANT,
    providerCallId: "p-1",
    sourceCode: null,
    sourceUuid: null,
    direction: "incoming",
    clientId: "cp-1",
    clientContactId: "ce-1",
    clientPresentation: "Ivanov (Acme)",
    employeeId: "emp-7",
    phoneFrom: "79991234567",
    phoneTo: "74950001122",
    contactPhone: "79991234567",
    startedAt: NOW,
    endedAt: NOW_PLUS,
    durationSeconds: 125n,
    recordingAttachmentId: null,
    recordingFilename: null,
    recordingSourceRef: null,
    comment: null,
    spam: false,
    linkedTaskId: null,
    version: 1n,
    isDeleted: false,
    deletedAt: null,
    deletedBy: null,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  });
}

interface Harness {
  readonly integration: TelephonyIntegration;
  readonly repo: InMemoryCallRepository;
  readonly provider: InMemoryTelephonyProvider;
  readonly tasks: ReturnType<typeof createInMemoryConsultationTaskLinkPort>;
  readonly attachments: ReturnType<typeof createInMemoryTelephonyAttachmentPort>;
  readonly recordings: ReturnType<typeof createInMemoryRecordingSource>;
  readonly capture: ReturnType<typeof createCapturingTelephonyLogger>;
  readonly clock: ClockHarness;
  readonly calls: CallService;
  readonly links: CallLinkService;
  readonly recordingService: RecordingService;
  readonly deduplicator: ReturnType<typeof createCallDeduplicator>;
}

interface SetupOptions {
  readonly tasks?: readonly InMemoryConsultationTaskSeed[];
  readonly access?: (
    actor: TelephonyActor,
    task: Readonly<{ taskId: string; tenantId: string; clientId: string }>,
  ) => boolean;
  readonly clients?: readonly InMemoryClientLookupEntry[];
  readonly employees?: readonly InMemoryEmployeeLookupEntry[];
  readonly recordings?: readonly InMemoryRecordingFile[];
  readonly calls?: readonly unknown[];
  readonly events?: readonly unknown[];
}

function setup(options: SetupOptions = {}): Harness {
  const clock = createClock();
  const repo = createInMemoryCallRepository({ calls: options.calls ?? [] });
  const provider = createInMemoryTelephonyProvider({
    events: options.events ?? [],
  });
  const taskSeeds = options.tasks ?? DEFAULT_TASKS;
  const tasks =
    options.access === undefined
      ? createInMemoryConsultationTaskLinkPort({ tasks: taskSeeds })
      : createInMemoryConsultationTaskLinkPort({
          tasks: taskSeeds,
          access: options.access,
        });
  const attachments = createInMemoryTelephonyAttachmentPort();
  const recordings = createInMemoryRecordingSource(
    options.recordings ?? DEFAULT_RECORDINGS,
  );
  const capture = createCapturingTelephonyLogger();
  let sequence = 0;
  const integration = createTelephonyIntegration({
    calls: repo,
    clients: createInMemoryTelephonyClientLookup(
      options.clients ?? DEFAULT_CLIENTS,
    ),
    employees: createInMemoryTelephonyEmployeeLookup(
      options.employees ?? DEFAULT_EMPLOYEES,
    ),
    taskLinks: tasks,
    attachments,
    provider,
    cdr: createInMemoryCdrParser(),
    recordings,
    clock: clock.clock,
    ids: () => {
      sequence += 1;
      return `id-${sequence}`;
    },
    logger: capture.logger,
  });
  return {
    integration,
    repo,
    provider,
    tasks,
    attachments,
    recordings,
    capture,
    clock,
    calls: integration.calls,
    links: integration.links,
    recordingService: integration.recordings,
    deduplicator: integration.deduplicator,
  };
}

async function ingest(
  harness: Harness,
  event: Record<string, unknown>,
  actor: TelephonyActor = SERVICE,
): Promise<IngestCallEventResult> {
  return harness.integration.ingest.ingestEvent(actor, event);
}

async function ingestFirstCall(
  harness: Harness,
  overrides: Record<string, unknown> = {},
): Promise<string> {
  const result = await ingest(harness, baseEvent(overrides));
  return result.callId;
}

// ---------------------------------------------------------------------------
// Ingest idempotency and enrichment
// ---------------------------------------------------------------------------

describe("M-043 ingest idempotency", () => {
  test("ingesting the same provider event twice creates exactly one call", async () => {
    const harness = setup();
    const first = await ingest(harness, baseEvent());
    expect(first).toMatchObject({
      providerCallId: "call-1001",
      duplicate: false,
      outcome: "created",
      version: 1n,
    });
    const second = await ingest(harness, baseEvent());
    expect(second).toMatchObject({
      duplicate: true,
      outcome: "ignored",
      version: 1n,
    });
    expect(second.callId).toBe(first.callId);
    expect(harness.repo.snapshot().calls).toHaveLength(1);
    expect(harness.repo.snapshot().history).toHaveLength(1);
    expect(harness.repo.snapshot().history[0]).toMatchObject({
      operation: "created",
      actorId: SERVICE.id,
      version: 1n,
      before: null,
    });
  });

  test("a replayed update id is ignored even when a new call id would be produced", async () => {
    const harness = setup();
    await ingest(harness, baseEvent());
    const replay = await ingest(
      harness,
      baseEvent({ providerCallId: "call-other" }),
    );
    expect(replay).toMatchObject({ duplicate: true, outcome: "ignored" });
    expect(harness.repo.snapshot().calls).toHaveLength(1);
  });

  test("an unchanged event with a new update id writes no history but records the update id", async () => {
    const harness = setup();
    await ingest(harness, baseEvent());
    const unchanged = await ingest(
      harness,
      baseEvent({ updateId: "upd-unchanged" }),
    );
    expect(unchanged).toMatchObject({ outcome: "unchanged", version: 1n });
    expect(harness.repo.snapshot().calls).toHaveLength(1);
    expect(harness.repo.snapshot().history).toHaveLength(1);
    expect(harness.repo.snapshot().processedUpdates).toHaveLength(2);
  });

  test("webhook payloads are de-duplicated by update id", async () => {
    const harness = setup();
    const batch = await harness.integration.ingest.ingestWebhook(SERVICE, {
      payload: [baseEvent(), baseEvent()],
    });
    expect(batch).toMatchObject({
      fetched: 2,
      created: 1,
      duplicates: 1,
      failed: 0,
    });
    const replay = await harness.integration.ingest.ingestWebhook(SERVICE, {
      payload: [baseEvent()],
    });
    expect(replay).toMatchObject({ created: 0, duplicates: 1 });
    expect(harness.repo.snapshot().calls).toHaveLength(1);
  });
});

describe("M-043 out-of-order enrichment", () => {
  test("a started call is enriched by the later ended event without duplication", async () => {
    const harness = setup();
    const created = await ingest(harness, baseEvent());
    expect(created.outcome).toBe("created");
    const hidden = await harness.calls.get(READER, created.callId);
    expect(hidden.durationSeconds).toBeNull();
    expect(hidden.recording).toBeNull();

    const enriched = await ingest(harness, endedEvent());
    expect(enriched).toMatchObject({
      duplicate: false,
      outcome: "enriched",
      version: 2n,
    });
    const call = await harness.calls.get(READER, created.callId);
    expect(call).toMatchObject({
      endedAt: NOW_PLUS,
      durationSeconds: "125",
      durationMinutes: "2",
      recording: null,
      comment: "Follow up",
      linkedTaskId: null,
    });
    expect(harness.repo.snapshot().calls[0]?.recordingSourceRef).toBe(
      RECORDING_REF,
    );
    expect(call.version).toBe("2");
    const history = await harness.calls.history(READER, created.callId);
    expect(history).toHaveLength(2);
    expect(history[1]).toMatchObject({
      operation: "enriched",
      version: 2n,
      before: { version: 1n, endedAt: null },
      after: { version: 2n, endedAt: NOW_PLUS },
    });
    const replay = await ingest(harness, endedEvent());
    expect(replay).toMatchObject({ duplicate: true, version: 2n });
    expect(harness.repo.snapshot().history).toHaveLength(2);
  });

  test("an ended event before the started event creates a partial call and later fills the start", async () => {
    const harness = setup();
    const partial = await ingest(
      harness,
      baseEvent({
        providerCallId: "call-2002",
        updateId: "u-2002-end",
        kind: "ended",
        startedAtUnixSeconds: null,
        endedAtUnixSeconds: END_UNIX,
        durationSeconds: 60,
      }),
    );
    expect(partial.outcome).toBe("created");
    let call = await harness.calls.get(READER, partial.callId);
    expect(call.startedAt).toBeNull();
    expect(call.endedAt).toBe(NOW_PLUS);

    const started = await ingest(
      harness,
      baseEvent({
        providerCallId: "call-2002",
        updateId: "u-2002-start",
        kind: "started",
        startedAtUnixSeconds: START_UNIX,
        endedAtUnixSeconds: null,
        durationSeconds: null,
      }),
    );
    expect(started).toMatchObject({ outcome: "enriched", version: 2n });
    call = await harness.calls.get(READER, partial.callId);
    expect(call.startedAt).toBe(NOW);
    expect(call.endedAt).toBe(NOW_PLUS);
    expect(call.durationSeconds).toBe("60");
  });

  test("a partial updated event keeps existing numbers and enriches only the comment", async () => {
    const harness = setup();
    const callId = await ingestFirstCall(harness);
    const updated = await ingest(
      harness,
      baseEvent({
        updateId: "upd-comment",
        kind: "updated",
        fromNumber: null,
        toNumber: null,
        startedAtUnixSeconds: null,
        endedAtUnixSeconds: null,
        comment: "Called back",
      }),
    );
    expect(updated).toMatchObject({ outcome: "enriched", version: 2n });
    const call = await harness.calls.get(READER, callId);
    expect(call.phoneFrom).toBe("79991234567");
    expect(call.phoneTo).toBe("74950001122");
    expect(call.comment).toBe("Called back");
  });

  test("CDR lines are parsed, replayed idempotently and bad lines become bounded failures", async () => {
    const harness = setup();
    const line = [
      "1001",
      "u-cdr-1",
      "ended",
      "0",
      "+7 (999) 123-45-67",
      "+7 (495) 000-11-22",
      String(START_UNIX),
      String(END_UNIX),
      "125",
      RECORDING_REF,
      "CDR import",
    ].join("|");
    const badLine = [
      "1002",
      "u-cdr-2",
      "bogus",
      "0",
      "+7 (999) 123-45-67",
      "+7 (495) 000-11-22",
      String(START_UNIX),
      String(END_UNIX),
      "10",
      "",
      "",
    ].join("|");
    const batch = await harness.integration.ingest.ingestCdr(SERVICE, {
      lines: [line, badLine],
    });
    expect(batch).toMatchObject({
      fetched: 2,
      created: 1,
      failed: 1,
    });
    expect(batch.failures[0]).toMatchObject({
      code: "TELEPHONYINTEGRATION_PROVIDER_FAILURE",
      reason: "PROVIDER_INVALID_EVENT",
    });
    const replay = await harness.integration.ingest.ingestCdr(SERVICE, {
      lines: [line],
    });
    expect(replay).toMatchObject({ duplicates: 1, created: 0 });
    expect(harness.repo.snapshot().calls).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// Direction, duration, phone normalization and identity
// ---------------------------------------------------------------------------

describe("M-043 direction and duration mapping", () => {
  test("the dump 0/1 direction maps to incoming/outgoing and attribution", async () => {
    expect(directionFromSourceCode(0)).toBe("incoming");
    expect(directionFromSourceCode("0")).toBe("incoming");
    expect(directionFromSourceCode(1)).toBe("outgoing");
    expect(directionFromSourceCode("1")).toBe("outgoing");
    expect(CALL_DIRECTION_SOURCE_CODES).toEqual({ incoming: 0, outgoing: 1 });
    expect(CALL_DIRECTIONS).toEqual(["incoming", "outgoing"]);
    expect(() => directionFromSourceCode(2)).toThrow(TelephonyIntegrationError);

    const harness = setup();
    const incoming = await ingest(harness, baseEvent());
    const incomingCall = await harness.calls.get(READER, incoming.callId);
    expect(incomingCall).toMatchObject({
      direction: "incoming",
      clientId: "cp-1",
      clientContactId: "ce-1",
      employeeId: "emp-7",
      phoneFrom: "79991234567",
      phoneTo: "74950001122",
      contactPhone: "79991234567",
    });

    const outgoing = await ingest(
      harness,
      baseEvent({
        providerCallId: "call-out",
        updateId: "upd-out",
        direction: 1,
        fromNumber: "+7 (495) 000-11-22",
        toNumber: "+7 (999) 123-45-67",
      }),
    );
    const outgoingCall = await harness.calls.get(READER, outgoing.callId);
    expect(outgoingCall).toMatchObject({
      direction: "outgoing",
      clientId: "cp-1",
      employeeId: "emp-7",
      contactPhone: "79991234567",
    });
  });

  test("duration is whole seconds and the link value is whole minutes", async () => {
    const harness = setup();
    const callId = await ingestFirstCall(harness);
    await ingest(harness, endedEvent());
    const call = await harness.calls.get(READER, callId);
    expect(call.durationSeconds).toBe("125");
    expect(call.durationMinutes).toBe("2");
    expect(durationMinutesFromSeconds(125n)).toBe(2n);
    expect(durationMinutesFromSeconds(null)).toBe(0n);
  });

  test("duration is derived from start and end when the provider omits it", async () => {
    const harness = setup();
    const result = await ingest(
      harness,
      baseEvent({
        updateId: "upd-derived",
        endedAtUnixSeconds: END_UNIX,
        durationSeconds: null,
      }),
    );
    const call = await harness.calls.get(READER, result.callId);
    expect(call.durationSeconds).toBe("125");
  });

  test("the dump ИДЗвонка composite is derived from the end instant and provider id", async () => {
    const endedAt = toUtcTimestamp(NOW_PLUS);
    const expected = `${String(END_UNIX).padStart(15, "0")}${"1001".padStart(15, "0")}`;
    expect(deriveCallSourceCode("1001", endedAt)).toBe(expected);
    expect(deriveCallSourceCode("1001", null)).toBeNull();
    expect(deriveCallSourceCode("call-1001", endedAt)).toBeNull();

    const harness = setup();
    const result = await ingest(
      harness,
      baseEvent({ providerCallId: "1001", updateId: "upd-numeric" }),
    );
    await ingest(
      harness,
      endedEvent({ providerCallId: "1001", updateId: "upd-numeric-end" }),
    );
    const call = await harness.calls.get(READER, result.callId);
    expect(call).toMatchObject({ id: result.callId });
    const stored = harness.repo.snapshot().calls[0];
    expect(stored?.sourceCode).toBe(expected);
  });

  test("phones are digits-only, suffix-matched and masked without leaking", async () => {
    expect(normalizePhoneNumber("+7 (999) 123-45-67")).toBe("79991234567");
    expect(phoneMatchSuffix("79991234567")).toBe("34567");
    expect(phoneMatchSuffix("79991234567", 10)).toBe("9991234567");
    expect(maskPhoneNumber("79991234567")).toBe("*******4567");
    expect(maskPhoneNumber("123")).toBe("***");
    expect(DEFAULT_PHONE_SUFFIX_DIGITS).toBe(5);
    expect(() => normalizePhoneNumber("no digits")).toThrow(
      TelephonyIntegrationError,
    );
    expect(() => normalizePhoneNumber("+1234567890123456")).toThrow(
      TelephonyIntegrationError,
    );

    const harness = setup({
      clients: [
        { phone: "79991234567", match: CLIENT_MATCH },
      ],
    });
    const result = await ingest(
      harness,
      baseEvent({ fromNumber: "8 999 123-45-67" }),
    );
    const call = await harness.calls.get(READER, result.callId);
    expect(call.clientId).toBe("cp-1");
  });

  test("the provider parser tolerates partial lifecycle fields and rejects bad kinds", () => {
    const partial = parseTelephonyProviderEvent(
      baseEvent({
        endedAtUnixSeconds: null,
        durationSeconds: null,
        recordingSourceRef: null,
        comment: null,
        spam: null,
      }),
    );
    expect(partial).toMatchObject({
      kind: "started",
      endedAt: null,
      durationSeconds: null,
      spam: null,
    });
    expect(() =>
      parseTelephonyProviderEvent(baseEvent({ kind: "unknown" })),
    ).toThrow(TelephonyIntegrationError);
    expect(() =>
      parseTelephonyProviderEvent(baseEvent({ endedAtUnixSeconds: START_UNIX - 10 })),
    ).toThrow(TelephonyIntegrationError);
  });
});

// ---------------------------------------------------------------------------
// Task correlation
// ---------------------------------------------------------------------------

describe("M-043 unique consultation task correlation", () => {
  test("one call links to at most one consultation task and reassignment moves it with history", async () => {
    const harness = setup();
    const callId = await ingestFirstCall(harness);
    const linked = await harness.links.link(WRITER, {
      callId,
      taskId: "task-a",
    });
    expect(linked).toMatchObject({
      callId,
      taskId: "task-a",
      callVersion: 2n,
      taskVersion: 2n,
      reassignedFromTaskId: null,
    });
    const taskA = harness.tasks.snapshot().find((task) => task.taskId === "task-a");
    expect(taskA?.callLinks).toHaveLength(1);
    expect(taskA?.callLinks[0]).toMatchObject({
      callId,
      durationMinutes: 0n,
    });

    const again = await harness.links.link(WRITER, {
      callId,
      taskId: "task-a",
    });
    expect(again.taskId).toBe("task-a");
    expect(again.callVersion).toBe(2n);

    await expect(
      harness.links.link(WRITER, { callId, taskId: "task-b" }),
    ).rejects.toMatchObject({
      code: "TELEPHONYINTEGRATION_ALREADY_LINKED",
      reason: "call-already-linked",
    });

    const reassigned = await harness.links.reassign(WRITER, {
      callId,
      taskId: "task-b",
    });
    expect(reassigned).toMatchObject({
      taskId: "task-b",
      reassignedFromTaskId: "task-a",
      callVersion: 3n,
    });
    const tasks = harness.tasks.snapshot();
    expect(tasks.find((task) => task.taskId === "task-a")?.callLinks).toHaveLength(0);
    expect(tasks.find((task) => task.taskId === "task-b")?.callLinks).toHaveLength(1);

    const call = await harness.calls.get(READER, callId);
    expect(call.linkedTaskId).toBe("task-b");
    const history = await harness.calls.history(READER, callId);
    expect(history.map((entry) => entry.operation)).toEqual([
      "created",
      "linked",
      "reassigned",
    ]);
    expect(history[2]?.relatedTaskId).toBe("task-a");

    const unlinked = await harness.links.unlink(WRITER, { callId });
    expect(unlinked).toMatchObject({ taskId: null, callVersion: 4n });
    expect(harness.tasks.snapshot().every((task) => task.callLinks.length === 0)).toBe(true);
    const after = await harness.calls.get(READER, callId);
    expect(after.linkedTaskId).toBeNull();
  });

  test("the task port mirrors the M-022 unique call-link evidence", async () => {
    const harness = setup({
      calls: [makeCallRecord({ id: "call-1", providerCallId: "p-1" })],
      tasks: [
        {
          taskId: "task-a",
          tenantId: TENANT,
          clientId: "cp-1",
          callLinks: [{ callId: "call-1" }],
        },
        { taskId: "task-b", tenantId: TENANT, clientId: "cp-1" },
      ],
    });
    await expect(
      harness.links.link(WRITER, { callId: "call-1", taskId: "task-b" }),
    ).rejects.toMatchObject({
      code: "TELEPHONYINTEGRATION_ALREADY_LINKED",
      reason: "duplicate-call-link",
    });
  });

  test("linking requires a consultation call task", async () => {
    const harness = setup({
      tasks: [
        { taskId: "task-a", tenantId: TENANT, clientId: "cp-1" },
        {
          taskId: "task-plain",
          tenantId: TENANT,
          clientId: "cp-1",
          type: "Задача",
          consultationType: null,
        },
      ],
    });
    const callId = await ingestFirstCall(harness);
    await expect(
      harness.links.link(WRITER, { callId, taskId: "task-plain" }),
    ).rejects.toMatchObject({
      code: "TELEPHONYINTEGRATION_TASK_INELIGIBLE",
      reason: "consultation-call-task-required",
    });
  });

  test("unauthorized task access is denied by the injected port", async () => {
    const harness = setup({
      access: (actor, task) =>
        !(actor.id === "blocked-writer" && task.taskId === "task-a"),
    });
    const blocked: TelephonyActor = Object.freeze({
      id: "blocked-writer",
      kind: "internal",
      tenantId: TENANT,
      permissions: Object.freeze(["task:update"]),
    });
    const callId = await ingestFirstCall(harness);
    await expect(
      harness.links.link(blocked, { callId, taskId: "task-a" }),
    ).rejects.toMatchObject({
      code: "TELEPHONYINTEGRATION_POLICY_VIOLATION",
      reason: "task-access-denied",
    });
    await expect(
      harness.links.link(SERVICE, { callId, taskId: "missing-task" }),
    ).rejects.toMatchObject({
      code: "TELEPHONYINTEGRATION_NOT_FOUND",
      reason: "task-not-found",
    });
    await expect(
      harness.links.link(CLIENT, { callId, taskId: "task-a" }),
    ).rejects.toMatchObject({
      code: "TELEPHONYINTEGRATION_POLICY_VIOLATION",
      reason: "client-telephony-access-denied",
    });
    expect(harness.repo.snapshot().calls[0]?.linkedTaskId).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Authorization, scoping and permissions
// ---------------------------------------------------------------------------

describe("M-043 authorization", () => {
  test("clients never see call records, history, links or recordings", async () => {
    const harness = setup();
    const callId = await ingestFirstCall(harness);
    const failures = [
      harness.calls.get(CLIENT, callId),
      harness.calls.list(CLIENT),
      harness.calls.history(CLIENT, callId),
      harness.links.getLink(CLIENT, callId),
      harness.recordingService.get(CLIENT, callId),
      harness.recordingService.download(CLIENT, { callId }),
    ];
    for (const failure of failures) {
      await expect(failure).rejects.toMatchObject({
        code: "TELEPHONYINTEGRATION_POLICY_VIOLATION",
        reason: "client-telephony-access-denied",
      });
    }
    const ownView = await harness.calls.get(READER, callId);
    expect(ownView.phoneFrom).toBe("79991234567");
  });

  test("only the canonical thirteen-permission vocabulary is accepted", async () => {
    expect(TELEPHONY_PERMISSIONS).toHaveLength(13);
    const harness = setup();
    const adHoc = {
      id: "adhoc",
      kind: "internal",
      tenantId: TENANT,
      permissions: ["telephony:read"],
    };
    await expect(harness.calls.list(adHoc)).rejects.toMatchObject({
      code: "TELEPHONYINTEGRATION_POLICY_VIOLATION",
      reason: "non-canonical-permission",
    });
    const serviceAdHoc = {
      id: "adhoc-service",
      kind: "service",
      tenantId: TENANT,
      permissions: ["call:read"],
    };
    await expect(
      harness.integration.ingest.ingestEvent(serviceAdHoc, baseEvent()),
    ).rejects.toMatchObject({
      code: "TELEPHONYINTEGRATION_POLICY_VIOLATION",
      reason: "non-canonical-permission",
    });
  });

  test("internal actors need task:read for reads and task:update for ingest and links", async () => {
    const harness = setup();
    const noPermissions: TelephonyActor = Object.freeze({
      id: "no-perms",
      kind: "internal",
      tenantId: TENANT,
      permissions: Object.freeze([]),
    });
    await expect(harness.calls.list(noPermissions)).rejects.toMatchObject({
      reason: "task-read-required",
    });
    await expect(
      harness.integration.ingest.ingestEvent(noPermissions, baseEvent()),
    ).rejects.toMatchObject({
      reason: "task-update-required",
    });
    const readerOnly: TelephonyActor = Object.freeze({
      id: "reader-only",
      kind: "internal",
      tenantId: TENANT,
      permissions: Object.freeze(["task:read"]),
    });
    await expect(
      harness.integration.ingest.ingestEvent(readerOnly, baseEvent()),
    ).rejects.toMatchObject({
      reason: "task-update-required",
    });
  });

  test("call records are tenant scoped and hidden by id across tenants", async () => {
    const harness = setup();
    const callId = await ingestFirstCall(harness);
    const otherTenant: TelephonyActor = Object.freeze({
      id: "reader-b",
      kind: "internal",
      tenantId: "tenant-b",
      permissions: Object.freeze(["task:read"]),
    });
    await expect(harness.calls.get(otherTenant, callId)).rejects.toMatchObject({
      code: "TELEPHONYINTEGRATION_NOT_FOUND",
    });
    expect(await harness.calls.list(otherTenant)).toHaveLength(0);
  });

  test("soft deletion keeps history and blocks linked calls", async () => {
    const harness = setup();
    const callId = await ingestFirstCall(harness);
    const deleted = await harness.calls.softDelete(WRITER, {
      callId,
      deleted: true,
    });
    expect(deleted.linkedTaskId).toBeNull();
    await expect(harness.calls.get(READER, callId)).rejects.toMatchObject({
      code: "TELEPHONYINTEGRATION_NOT_FOUND",
    });
    expect(await harness.calls.list(READER)).toHaveLength(0);
    expect(await harness.calls.list(READER, { includeDeleted: true })).toHaveLength(1);
    const history = await harness.calls.history(READER, callId);
    expect(history.at(-1)).toMatchObject({
      operation: "soft-deleted",
      after: { isDeleted: true },
    });
    const restored = await harness.calls.softDelete(WRITER, {
      callId,
      deleted: false,
    });
    expect(restored.id).toBe(callId);
    await expect(harness.calls.get(READER, callId)).resolves.toMatchObject({
      id: callId,
    });

    const secondId = await ingestFirstCall(harness, {
      providerCallId: "call-3003",
      updateId: "upd-3003",
    });
    await harness.links.link(WRITER, { callId: secondId, taskId: "task-a" });
    await expect(
      harness.calls.softDelete(WRITER, { callId: secondId, deleted: true }),
    ).rejects.toMatchObject({
      code: "TELEPHONYINTEGRATION_POLICY_VIOLATION",
      reason: "linked-call-cannot-be-deleted",
    });
  });
});

// ---------------------------------------------------------------------------
// Recordings
// ---------------------------------------------------------------------------

describe("M-043 recordings", () => {
  test("the recording is attached as an opaque M-044 reference and downloaded only by authorized actors", async () => {
    const harness = setup();
    const callId = await ingestFirstCall(harness);
    await ingest(harness, endedEvent());
    const attached = await harness.recordingService.attach(WRITER, { callId });
    expect(attached).toMatchObject({
      callId,
      created: true,
      callVersion: 3n,
    });
    expect(attached.attachmentId.length).toBeGreaterThan(0);
    const stored = harness.attachments.snapshot();
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({
      ownerCallId: callId,
      filename: "call.mp3",
    });

    const replay = await harness.recordingService.attach(WRITER, { callId });
    expect(replay).toMatchObject({
      attachmentId: attached.attachmentId,
      created: false,
      callVersion: 3n,
    });

    const download = await harness.recordingService.download(READER, { callId });
    expect(download).toMatchObject({
      callId,
      attachmentId: attached.attachmentId,
      filename: "call.mp3",
      contentType: "audio/mpeg",
      sizeBytes: RECORDING_BYTES.byteLength,
    });
    expect(Array.from(download.bytes)).toEqual(Array.from(RECORDING_BYTES));
    const history = await harness.calls.history(READER, callId);
    expect(history.at(-1)?.operation).toBe("recording-attached");
  });

  test("clients and actors without access to the linked task are denied the recording", async () => {
    const harness = setup({
      access: (actor, task) =>
        !(actor.id === READER.id && task.taskId === "task-a"),
    });
    const callId = await ingestFirstCall(harness);
    await ingest(harness, endedEvent());
    const attached = await harness.recordingService.attach(WRITER, { callId });
    expect(attached.created).toBe(true);

    await expect(
      harness.recordingService.download(READER, { callId }),
    ).resolves.toMatchObject({ callId });

    await harness.links.link(WRITER, { callId, taskId: "task-a" });
    await expect(
      harness.recordingService.download(READER, { callId }),
    ).rejects.toMatchObject({
      code: "TELEPHONYINTEGRATION_POLICY_VIOLATION",
      reason: "task-access-denied",
    });
    await expect(
      harness.recordingService.download(CLIENT, { callId }),
    ).rejects.toMatchObject({
      reason: "client-telephony-access-denied",
    });
    await expect(
      harness.recordingService.download(READER, {
        callId,
        attachmentId: "attachment-other",
      }),
    ).rejects.toMatchObject({
      reason: "recording-attachment-mismatch",
    });
  });

  test("attaching without a provider recording source fails as unavailable", async () => {
    const harness = setup();
    const callId = await ingestFirstCall(harness);
    await expect(
      harness.recordingService.attach(WRITER, { callId }),
    ).rejects.toMatchObject({
      code: "TELEPHONYINTEGRATION_RECORDING_UNAVAILABLE",
      reason: "recording-source-missing",
    });
  });

  test("a provider filename with a path is reduced to a safe basename", async () => {
    const harness = setup({
      recordings: [
        {
          sourceRef: RECORDING_REF,
          bytes: RECORDING_BYTES,
          filename: "../../secret/evil.mp3",
        },
      ],
    });
    const callId = await ingestFirstCall(harness);
    await ingest(harness, endedEvent());
    await harness.recordingService.attach(WRITER, { callId });
    const stored = harness.attachments.snapshot()[0];
    expect(stored?.filename).toBe("evil.mp3");
  });
});

// ---------------------------------------------------------------------------
// Optimistic concurrency
// ---------------------------------------------------------------------------

describe("M-043 concurrency", () => {
  test("a stale expected call version is refused before any task write", async () => {
    const harness = setup();
    const callId = await ingestFirstCall(harness);
    await expect(
      harness.links.link(WRITER, {
        callId,
        taskId: "task-a",
        expectedCallVersion: 99n,
      }),
    ).rejects.toMatchObject({
      code: "TELEPHONYINTEGRATION_VERSION_CONFLICT",
      reason: "version-conflict",
    });
    expect(harness.tasks.snapshot().every((task) => task.callLinks.length === 0)).toBe(true);
  });

  test("the repository refuses a stale optimistic write", async () => {
    const repo = createInMemoryCallRepository({ calls: [makeCallRecord()] });
    const call = repo.snapshot().calls[0];
    expect(call).toBeDefined();
    if (call === undefined) return;
    const next = makeCallRecord({
      id: call.id,
      providerCallId: call.providerCallId,
      version: call.version + 1n,
      comment: "changed",
    });
    const history: CallHistoryEntry = {
      id: "history-1",
      tenantId: call.tenantId,
      callId: call.id,
      operation: "enriched",
      actorId: SERVICE.id,
      at: NOW,
      version: next.version,
      before: call,
      after: next,
      relatedTaskId: null,
    };
    await expect(
      repo.commit({
        record: next,
        expectedVersion: 99n,
        history,
        processedUpdate: null,
      }),
    ).rejects.toMatchObject({
      code: "TELEPHONYINTEGRATION_VERSION_CONFLICT",
    });
  });

  test("the repository refuses a duplicate provider call id", async () => {
    const repo = createInMemoryCallRepository({ calls: [makeCallRecord()] });
    const duplicate = makeCallRecord({ id: "call-2" });
    const history: CallHistoryEntry = {
      id: "history-2",
      tenantId: TENANT,
      callId: duplicate.id,
      operation: "created",
      actorId: SERVICE.id,
      at: NOW,
      version: 1n,
      before: null,
      after: duplicate,
      relatedTaskId: null,
    };
    await expect(
      repo.commit({
        record: duplicate,
        expectedVersion: null,
        history,
        processedUpdate: null,
      }),
    ).rejects.toMatchObject({
      code: "TELEPHONYINTEGRATION_DUPLICATE_CALL",
    });
  });

  test("a concurrent update id is applied once", async () => {
    const harness = setup();
    await ingestFirstCall(harness);
    const update: CallUpdateLedgerEntry = {
      tenantId: TENANT,
      updateId: "upd-concurrent",
      providerCallId: "call-1001",
      recordedAt: NOW,
    };
    const call = harness.repo.snapshot().calls[0];
    expect(call).toBeDefined();
    if (call === undefined) return;
    const next = makeCallRecord({
      id: call.id,
      providerCallId: call.providerCallId,
      version: call.version + 1n,
      comment: "first",
    });
    const history: CallHistoryEntry = {
      id: "history-concurrent",
      tenantId: TENANT,
      callId: call.id,
      operation: "enriched",
      actorId: SERVICE.id,
      at: NOW,
      version: next.version,
      before: call,
      after: next,
      relatedTaskId: null,
    };
    await harness.repo.commit({
      record: next,
      expectedVersion: call.version,
      history,
      processedUpdate: update,
    });
    const second = await harness.repo.commit({
      record: makeCallRecord({
        id: call.id,
        providerCallId: call.providerCallId,
        version: next.version + 1n,
        comment: "second",
      }),
      expectedVersion: next.version,
      history: { ...history, id: "history-concurrent-2", version: next.version + 1n },
      processedUpdate: update,
    });
    expect(second.applied).toBe(false);
    expect(second.duplicateUpdate).toBe(true);
    expect(harness.repo.snapshot().calls[0]?.comment).toBe("first");
  });
});

// ---------------------------------------------------------------------------
// Provider failures and log hygiene
// ---------------------------------------------------------------------------

describe("M-043 provider failures", () => {
  test("provider transport failures map to bounded codes", async () => {
    const harness = setup();
    harness.provider.failNext("PROVIDER_RATE_LIMITED");
    await expect(
      harness.integration.ingest.pollOnce(SERVICE),
    ).rejects.toMatchObject({
      code: "TELEPHONYINTEGRATION_PROVIDER_FAILURE",
      reason: "PROVIDER_RATE_LIMITED",
    });
    harness.provider.failNext("PROVIDER_BAD_RESPONSE");
    await expect(
      harness.integration.ingest.ingestWebhook(SERVICE, { payload: {} }),
    ).rejects.toMatchObject({
      code: "TELEPHONYINTEGRATION_PROVIDER_FAILURE",
      reason: "PROVIDER_BAD_RESPONSE",
    });
  });

  test("an invalid event inside a batch is a bounded per-event failure", async () => {
    const harness = setup();
    const batch = await harness.integration.ingest.ingestWebhook(SERVICE, {
      payload: [baseEvent(), baseEvent({ kind: "bogus" })],
    });
    expect(batch).toMatchObject({ fetched: 2, created: 1, failed: 1 });
    expect(batch.failures[0]).toMatchObject({
      code: "TELEPHONYINTEGRATION_PROVIDER_FAILURE",
      reason: "PROVIDER_INVALID_EVENT",
    });
  });

  test("marker-only logs never contain phones, client names or recordings", async () => {
    const harness = setup();
    const callId = await ingestFirstCall(harness);
    await ingest(harness, endedEvent());
    await harness.links.link(WRITER, { callId, taskId: "task-a" });
    await harness.recordingService.attach(WRITER, { callId });
    await harness.recordingService.download(READER, { callId });

    const entries = harness.capture.entries;
    expect(entries).toContain(TELEPHONY_LOG_MARKERS.deduplicateCall);
    expect(entries).toContain(TELEPHONY_LOG_MARKERS.linkTask);
    expect(entries.length).toBeGreaterThan(4);
    for (const entry of entries) {
      expect(entry).not.toMatch(/\d{5,}/);
      expect(entry).not.toContain("79991234567");
      expect(entry).not.toContain("74950001122");
      expect(entry).not.toContain("Ivanov");
      expect(entry).not.toContain("Acme");
      expect(entry).not.toContain("records.example");
      expect(entry).not.toContain("attachment-");
      expect(entry).not.toContain("Follow up");
    }
    const allLogs = entries.join("\n");
    expect(allLogs).not.toMatch(/[0-9]{5,}/);
  });

  test("the deduplicator exposes a stable tenant/provider key", () => {
    const repo = createInMemoryCallRepository();
    const capture = createCapturingTelephonyLogger();
    const deduplicator = createCallDeduplicator(repo, capture.logger);
    expect(deduplicator.keyFor(TENANT, "call-1")).toBe(
      deduplicator.keyFor(TENANT, "call-1"),
    );
    expect(deduplicator.keyFor(TENANT, "call-1")).not.toBe(
      deduplicator.keyFor("tenant-b", "call-1"),
    );
    expect(capture.entries).toHaveLength(0);
  });

  test("parity notes document the known deferrals", () => {
    expect(TELEPHONY_PARITY_NOTES.length).toBeGreaterThan(5);
    expect(TELEPHONY_PARITY_NOTES.join(" ")).toContain("Catalogs/ТелефонныеЗвонки");
    expect(TELEPHONY_PARITY_NOTES.join(" ")).toContain("floor(seconds/60)");
  });
});

// ---------------------------------------------------------------------------
// Composition validation
// ---------------------------------------------------------------------------

describe("M-043 composition", () => {
  test("a missing injected port fails closed", () => {
    expect(() =>
      createTelephonyIntegration({
        calls: {} as CallRepository,
        clients: createInMemoryTelephonyClientLookup([]),
        employees: createInMemoryTelephonyEmployeeLookup([]),
        taskLinks: createInMemoryConsultationTaskLinkPort(),
        attachments: createInMemoryTelephonyAttachmentPort(),
        provider: createInMemoryTelephonyProvider(),
        cdr: createInMemoryCdrParser(),
        recordings: createInMemoryRecordingSource([]),
        clock: { now: () => new Date(NOW) },
        ids: () => "id",
      }),
    ).toThrow(TelephonyIntegrationError);
  });

  test("a call record rejects unknown or malformed fields", () => {
    expect(() =>
      createTelephoneCall({ ...makeCallRecord(), unknownField: true }),
    ).toThrow(TelephonyIntegrationError);
    expect(() =>
      createTelephoneCall({ ...makeCallRecord(), version: 0n }),
    ).toThrow(TelephonyIntegrationError);
    expect(() =>
      createTelephoneCall({
        ...makeCallRecord(),
        startedAt: NOW_PLUS,
        endedAt: NOW,
      }),
    ).toThrow(TelephonyIntegrationError);
  });

  test("a malformed actor is rejected without reading state", async () => {
    const harness = setup();
    await expect(
      harness.calls.list({ id: "x", kind: "internal" }),
    ).rejects.toMatchObject({
      code: "TELEPHONYINTEGRATION_INVALID_INPUT",
    });
  });
});
