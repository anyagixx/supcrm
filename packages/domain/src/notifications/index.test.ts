import { describe, expect, test } from "bun:test";
import {
  toUtcTimestamp,
  type UtcTimestamp,
} from "../../../data/src/foundation/index";
import { IDENTITY_PERMISSIONS } from "../identity/index";
import {
  NOTIFICATION_LOG_MARKERS,
  NOTIFICATION_PERMISSIONS,
  NotificationChannelError,
  NotificationServiceError,
  createInMemoryNotificationChannelSender,
  createInMemoryNotificationPreferencePort,
  createInMemoryNotificationRelationshipPort,
  createInMemoryNotificationStore,
  createNotificationService,
  sanitizeNotificationPayload,
  type DeliveryWindow,
  type InMemoryNotificationChannelSender,
  type InMemoryNotificationEmployeeSeed,
  type InMemoryNotificationPreferenceSeed,
  type InMemoryNotificationStatusPreference,
  type InMemoryNotificationStore,
  type NotificationActor,
  type NotificationChannel,
  type NotificationEnqueueCommand,
  type NotificationEmailSender,
  type NotificationEnqueueResult,
  type NotificationKind,
  type NotificationMessage,
  type NotificationParticipant,
  type NotificationService,
  type NotificationTelegramSender,
} from "./index";

// ---------------------------------------------------------------------------
// Fixtures and harness
// ---------------------------------------------------------------------------

const TENANT = "tenant-1";
const NOW = "2026-11-28T09:00:00.000Z";
const NOW_TS: UtcTimestamp = toUtcTimestamp(NOW);
/** Europe/Moscow is UTC+3: 09:00Z = 12:00 local, 20:00Z = 23:00 local. */
const MOSCOW_WINDOW: readonly DeliveryWindow[] = Object.freeze([
  Object.freeze({ startMinute: 9 * 60, endMinute: 18 * 60 }),
]);

function createClock(initial: string): {
  readonly clock: { readonly now: () => Date };
  readonly advance: (milliseconds: number) => void;
  readonly at: () => string;
} {
  let current = initial;
  return {
    clock: { now: () => new Date(current) },
    advance: (milliseconds: number): void => {
      current = new Date(Date.parse(current) + milliseconds).toISOString();
    },
    at: (): string => current,
  };
}

function createIds(prefix = "notification"): () => string {
  let counter = 0;
  return (): string => {
    counter += 1;
    return `${prefix}-${counter}`;
  };
}

function createLogger(): {
  readonly messages: string[];
  readonly logger: {
    readonly info: (message: string) => void;
    readonly warn: (message: string) => void;
    readonly error: (message: string) => void;
  };
} {
  const messages: string[] = [];
  return {
    messages,
    logger: {
      info: (message: string): void => {
        messages.push(message);
      },
      warn: (message: string): void => {
        messages.push(message);
      },
      error: (message: string): void => {
        messages.push(message);
      },
    },
  };
}

interface HarnessOptions {
  readonly employees: readonly InMemoryNotificationEmployeeSeed[];
  readonly preferences: readonly InMemoryNotificationPreferenceSeed[];
  readonly now?: string;
  readonly maxAttempts?: number;
  readonly retryBackoffMs?: number;
  readonly sender?: InMemoryNotificationChannelSender;
  readonly emailSender?: NotificationEmailSender;
  readonly telegramSender?: NotificationTelegramSender;
  readonly idGenerator?: () => string;
  readonly logger?: ReturnType<typeof createLogger>["logger"];
}

interface Harness {
  readonly store: InMemoryNotificationStore;
  readonly clock: ReturnType<typeof createClock>;
  readonly sender: InMemoryNotificationChannelSender;
  readonly service: NotificationService;
  readonly messages: () => readonly NotificationMessage[];
}

function createHarness(options: HarnessOptions): Harness {
  const store = createInMemoryNotificationStore();
  const clock = createClock(options.now ?? NOW);
  const sender = options.sender ?? createInMemoryNotificationChannelSender();
  const service = createNotificationService({
    transactions: store,
    emailSender: options.emailSender ?? sender,
    telegramSender: options.telegramSender ?? sender,
    preferences: createInMemoryNotificationPreferencePort(
      options.preferences,
    ),
    relationships: createInMemoryNotificationRelationshipPort(
      options.employees,
    ),
    clock: clock.clock,
    logger: options.logger ?? Object.freeze({ info: () => undefined }),
    idGenerator: options.idGenerator ?? createIds(),
    maxAttempts: options.maxAttempts ?? 3,
    retryBackoffMs: options.retryBackoffMs ?? 60_000,
  });
  return {
    store,
    clock,
    sender,
    service,
    messages: (): readonly NotificationMessage[] =>
      store.snapshot().messages,
  };
}

const ALL_NOTIFICATION_PERMISSIONS: readonly string[] = Object.freeze([
  ...IDENTITY_PERMISSIONS,
]);

function actor(overrides: Partial<NotificationActor> = {}): NotificationActor {
  const base: NotificationActor = {
    id: "user-1",
    kind: "internal",
    employerId: TENANT,
    roles: ["manager"],
    permissions: [...ALL_NOTIFICATION_PERMISSIONS],
  };
  return Object.freeze({ ...base, ...overrides });
}

function subject(
  kind: "task" | "rfc" | "comment" | "leave-request",
  id: string,
  displayNumber: string | null = null,
): NotificationEnqueueCommand["subject"] {
  return Object.freeze({ kind, id, displayNumber });
}

function participant(
  employeeId: string,
  roles: readonly NotificationParticipant["roles"][number][],
): NotificationParticipant {
  return Object.freeze({ employeeId, roles: Object.freeze([...roles]) });
}

interface CommandOverrides {
  readonly kind?: NotificationKind;
  readonly subject?: NotificationEnqueueCommand["subject"];
  readonly participants?: readonly NotificationParticipant[];
  readonly statusCode?: string | null;
  readonly payload?: NotificationEnqueueCommand["payload"];
  readonly occurredAt?: UtcTimestamp;
}

function command(
  overrides: CommandOverrides = {},
): NotificationEnqueueCommand {
  return Object.freeze({
    tenantId: TENANT,
    kind: overrides.kind ?? "task.status-changed",
    subject: overrides.subject ?? subject("task", "task-1", "SUP-1"),
    participants:
      overrides.participants ?? [participant("emp-executor", ["executor"])],
    statusCode:
      overrides.statusCode === undefined ? "ВРаботе" : overrides.statusCode,
    payload:
      overrides.payload ??
      Object.freeze({
        subjectNumber: "SUP-1",
        statusLabel: "ВРаботе",
        priorityLabel: "Высокий",
      }),
    occurredAt: overrides.occurredAt ?? NOW_TS,
  });
}

function employee(
  employeeId: string,
  overrides: Partial<InMemoryNotificationEmployeeSeed> = {},
): InMemoryNotificationEmployeeSeed {
  return Object.freeze({
    tenantId: TENANT,
    employeeId,
    kind: "internal",
    active: true,
    isGroup: false,
    emailAddress: `${employeeId}@example.com`,
    telegramUserId: `tg-${employeeId}`,
    notifyOnOwnComments: false,
    ...overrides,
  });
}

function statusPreference(
  employeeId: string,
  role: NotificationParticipant["roles"][number],
  statusCode: string,
  email: boolean,
  telegram: boolean,
): InMemoryNotificationStatusPreference {
  void employeeId;
  return Object.freeze({
    kind: "task.status-changed" as const,
    role,
    statusCode,
    email,
    telegram,
  });
}

async function expectServiceError(
  promise: Promise<unknown>,
  code: NotificationServiceError["code"],
): Promise<NotificationServiceError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof NotificationServiceError) {
      expect(error.code).toBe(code);
      return error;
    }
    throw error;
  }
  throw new Error(`Expected ${code}.`);
}

function channels(messages: readonly NotificationMessage[]): string[] {
  return messages
    .map((message) => `${message.recipientEmployeeId}:${message.channel}`)
    .sort();
}

function serialize(value: unknown): string {
  return JSON.stringify(value, (_key, raw: unknown) =>
    typeof raw === "bigint" ? raw.toString() : raw,
  );
}

function byId(
  messages: readonly NotificationMessage[],
  id: string,
): NotificationMessage {
  const found = messages.find((message) => message.id === id);
  if (found === undefined) {
    throw new Error(`Notification ${id} not found.`);
  }
  return found;
}

// ---------------------------------------------------------------------------
// Task status recipient set and replay idempotence
// ---------------------------------------------------------------------------

describe("task status participant routing", () => {
  const employees: readonly InMemoryNotificationEmployeeSeed[] = Object.freeze([
    employee("emp-executor"),
    employee("emp-initiator"),
    employee("emp-responsible"),
    employee("emp-author", { emailAddress: null }),
  ]);
  const preferences: readonly InMemoryNotificationPreferenceSeed[] =
    Object.freeze([
      Object.freeze({
        tenantId: TENANT,
        employeeId: "emp-executor",
        statusPreferences: [
          statusPreference("emp-executor", "executor", "ВРаботе", true, true),
        ],
      }),
      Object.freeze({
        tenantId: TENANT,
        employeeId: "emp-initiator",
        statusPreferences: [
          statusPreference("emp-initiator", "initiator", "ВРаботе", true, false),
        ],
      }),
      Object.freeze({
        tenantId: TENANT,
        employeeId: "emp-responsible",
        statusPreferences: [
          statusPreference(
            "emp-responsible",
            "responsible",
            "ВРаботе",
            false,
            false,
          ),
        ],
      }),
      Object.freeze({
        tenantId: TENANT,
        employeeId: "emp-author",
        statusPreferences: [
          statusPreference("emp-author", "author", "ВРаботе", false, true),
        ],
      }),
    ]);
  const actorCommand = command({
    participants: [
      participant("emp-executor", ["executor"]),
      participant("emp-initiator", ["initiator"]),
      participant("emp-responsible", ["responsible"]),
      participant("emp-author", ["author"]),
      // The executor also authored the task: the dump merges roles into one row.
      participant("emp-executor", ["author"]),
    ],
  });

  test("queues the expected participant set exactly once per recipient/channel", async () => {
    const harness = createHarness({ employees, preferences });
    const result = await harness.service.emitter.enqueue(actor(), actorCommand);
    expect(result.created).toBe(4);
    expect(result.suppressed).toBe(1);
    expect(channels(result.messages)).toEqual([
      "emp-author:telegram",
      "emp-executor:email",
      "emp-executor:telegram",
      "emp-initiator:email",
    ]);
    const executorEmail = result.messages.find(
      (message) =>
        message.recipientEmployeeId === "emp-executor" &&
        message.channel === "email",
    );
    expect(executorEmail?.recipientRoles).toEqual(["executor", "author"]);
    expect(executorEmail?.state).toBe("pending");
    expect(executorEmail?.attempts).toBe(0);
    expect(executorEmail?.lastErrorCode).toBeNull();
    expect(executorEmail?.version).toBe(1n);
    expect(executorEmail?.dedupeKey).toContain("task.status-changed");
    expect(Object.isFrozen(executorEmail?.history)).toBe(true);
  });

  test("replays idempotently and never duplicates the business event", async () => {
    const harness = createHarness({ employees, preferences });
    const first = await harness.service.emitter.enqueue(actor(), actorCommand);
    const replay = await harness.service.emitter.enqueue(actor(), actorCommand);
    expect(first.created).toBe(4);
    expect(replay.created).toBe(0);
    expect(replay.duplicates).toBe(4);
    expect(harness.messages()).toHaveLength(4);
    const dispatched = await harness.service.dispatchDue();
    expect(dispatched.sent).toBe(4);
    const replayDispatch = await harness.service.dispatchDue();
    expect(replayDispatch.attempted).toBe(0);
    expect(harness.sender.sent()).toHaveLength(4);
  });

  test("uses the first canonical role for the status channel preference (dump merge rule)", async () => {
    const harness = createHarness({
      employees: [employee("emp-mixed")],
      preferences: [
        Object.freeze({
          tenantId: TENANT,
          employeeId: "emp-mixed",
          statusPreferences: [
            statusPreference("emp-mixed", "executor", "ВРаботе", true, true),
            statusPreference("emp-mixed", "author", "ВРаботе", false, false),
          ],
        }),
      ],
    });
    // Input order is author-then-executor; canonical order must still pick executor.
    const result = await harness.service.emitter.enqueue(
      actor(),
      command({
        participants: [
          participant("emp-mixed", ["author"]),
          participant("emp-mixed", ["executor"]),
        ],
      }),
    );
    expect(result.created).toBe(2);
    expect(channels(result.messages)).toEqual([
      "emp-mixed:email",
      "emp-mixed:telegram",
    ]);
    expect(result.messages[0]?.recipientRoles).toEqual([
      "executor",
      "author",
    ]);
  });
});

// ---------------------------------------------------------------------------
// Delivery window and immediate Telegram
// ---------------------------------------------------------------------------

function commentCommand(
  employeeId: string,
  overrides: CommandOverrides = {},
): NotificationEnqueueCommand {
  return command({
    kind: "comment.created",
    subject: subject("comment", "comment-1", "SUP-2"),
    participants: [participant(employeeId, ["author"])],
    statusCode: null,
    payload: Object.freeze({ subjectNumber: "SUP-2" }),
    ...overrides,
  });
}

function commentEmployee(
  overrides: Partial<InMemoryNotificationEmployeeSeed> = {},
): InMemoryNotificationEmployeeSeed {
  return employee("emp-comment", overrides);
}

function commentPreferences(
  employeeId = "emp-comment",
  windows: readonly DeliveryWindow[] = MOSCOW_WINDOW,
): InMemoryNotificationPreferenceSeed {
  return Object.freeze({
    tenantId: TENANT,
    employeeId,
    commentEmail: true,
    commentTelegram: true,
    deliveryWindows: windows,
    timeZone: "Europe/Moscow",
  });
}

describe("delivery window scheduling", () => {
  test("defers email after the window to the next window start with day rollover", async () => {
    const harness = createHarness({
      employees: [commentEmployee()],
      preferences: [commentPreferences()],
      now: "2026-11-28T20:00:00.000Z",
    });
    const result = await harness.service.emitter.enqueue(
      actor(),
      commentCommand("emp-comment"),
    );
    const email = result.messages.find((message) => message.channel === "email");
    const telegram = result.messages.find(
      (message) => message.channel === "telegram",
    );
    expect(email?.state).toBe("scheduled");
    expect(email?.scheduledAt).toBe(toUtcTimestamp("2026-11-29T06:00:00.000Z"));
    expect(telegram?.state).toBe("pending");
    expect(telegram?.scheduledAt).toBe(toUtcTimestamp("2026-11-28T20:00:00.000Z"));

    const immediate = await harness.service.dispatchDue();
    expect(immediate.sent).toBe(1);
    expect(harness.sender.sent()[0]?.channel).toBe("telegram");

    harness.clock.advance(10 * 60 * 60 * 1000);
    const deferred = await harness.service.dispatchDue();
    expect(deferred.sent).toBe(1);
    expect(harness.sender.sent()[1]?.channel).toBe("email");
  });

  test("defers email before the window to the same-day window start", async () => {
    const harness = createHarness({
      employees: [commentEmployee()],
      preferences: [commentPreferences()],
      now: "2026-11-28T04:00:00.000Z",
    });
    const result = await harness.service.emitter.enqueue(
      actor(),
      commentCommand("emp-comment"),
    );
    const email = result.messages.find((message) => message.channel === "email");
    expect(email?.state).toBe("scheduled");
    expect(email?.scheduledAt).toBe(toUtcTimestamp("2026-11-28T06:00:00.000Z"));
  });

  test("sends email immediately inside the window while Telegram stays immediate", async () => {
    const harness = createHarness({
      employees: [commentEmployee()],
      preferences: [commentPreferences()],
      now: "2026-11-28T09:00:00.000Z",
    });
    const result = await harness.service.emitter.enqueue(
      actor(),
      commentCommand("emp-comment"),
    );
    for (const message of result.messages) {
      expect(message.state).toBe("pending");
      expect(message.scheduledAt).toBe(toUtcTimestamp("2026-11-28T09:00:00.000Z"));
    }
    const dispatched = await harness.service.dispatchDue();
    expect(dispatched.sent).toBe(2);
  });
});

// ---------------------------------------------------------------------------
// Cancellation and rescheduling
// ---------------------------------------------------------------------------

describe("cancellation and rescheduling", () => {
  function telegramOnlyHarness(): Harness {
    return createHarness({
      employees: [commentEmployee()],
      preferences: [
        Object.freeze({
          tenantId: TENANT,
          employeeId: "emp-comment",
          commentEmail: false,
          commentTelegram: true,
        }),
      ],
    });
  }

  test("cancels pending notifications and never dispatches them", async () => {
    const harness = telegramOnlyHarness();
    const result = await harness.service.emitter.enqueue(
      actor(),
      commentCommand("emp-comment"),
    );
    const message = result.messages[0];
    if (message === undefined) {
      throw new Error("Expected a queued telegram notification.");
    }
    const cancelled = await harness.service.cancel(actor(), {
      notificationId: message.id,
    });
    expect(cancelled.state).toBe("cancelled");
    expect(cancelled.history.at(-1)?.state).toBe("cancelled");
    expect(cancelled.version).toBe(2n);
    const replay = await harness.service.cancel(actor(), {
      notificationId: message.id,
    });
    expect(replay.state).toBe("cancelled");
    expect(replay.version).toBe(2n);
    const dispatched = await harness.service.dispatchDue();
    expect(dispatched.attempted).toBe(0);
    expect(harness.sender.sent()).toHaveLength(0);
    await expectServiceError(
      harness.service.reschedule(actor(), {
        notificationId: message.id,
        scheduledAt: new Date("2026-11-28T10:00:00.000Z"),
      }),
      "NOTIFICATIONSERVICE_INVALID_TRANSITION",
    );
  });

  test("refuses to cancel a sent notification", async () => {
    const harness = telegramOnlyHarness();
    const result = await harness.service.emitter.enqueue(
      actor(),
      commentCommand("emp-comment"),
    );
    const message = result.messages[0];
    if (message === undefined) {
      throw new Error("Expected a queued telegram notification.");
    }
    const dispatched = await harness.service.dispatchDue();
    expect(dispatched.sent).toBe(1);
    await expectServiceError(
      harness.service.cancel(actor(), { notificationId: message.id }),
      "NOTIFICATIONSERVICE_INVALID_TRANSITION",
    );
  });

  test("reschedules a scheduled notification and dispatches it at the new instant", async () => {
    const harness = createHarness({
      employees: [commentEmployee()],
      preferences: [commentPreferences()],
      now: "2026-11-28T20:00:00.000Z",
    });
    const result = await harness.service.emitter.enqueue(
      actor(),
      commentCommand("emp-comment"),
    );
    const email = result.messages.find((message) => message.channel === "email");
    if (email === undefined) {
      throw new Error("Expected a scheduled email notification.");
    }
    const rescheduled = await harness.service.reschedule(actor(), {
      notificationId: email.id,
      scheduledAt: new Date("2026-11-28T21:00:00.000Z"),
    });
    expect(rescheduled.state).toBe("scheduled");
    expect(rescheduled.scheduledAt).toBe(toUtcTimestamp("2026-11-28T21:00:00.000Z"));
    const early = await harness.service.dispatchDue();
    expect(early.attempted).toBe(1);
    expect(harness.sender.sent()).toHaveLength(1);
    expect(harness.sender.sent()[0]?.channel).toBe("telegram");
    harness.clock.advance(61 * 60 * 1000);
    const dispatched = await harness.service.dispatchDue();
    expect(dispatched.sent).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// Retry, failure and replay safety
// ---------------------------------------------------------------------------

describe("dispatch retries", () => {
  function emailOnlyHarness(
    failures: ReadonlyMap<number, string>,
    maxAttempts = 3,
  ): Harness {
    const sender = createInMemoryNotificationChannelSender({ failures });
    return createHarness({
      employees: [commentEmployee()],
      preferences: [
        Object.freeze({
          tenantId: TENANT,
          employeeId: "emp-comment",
          commentEmail: true,
          commentTelegram: false,
        }),
      ],
      sender,
      emailSender: sender,
      telegramSender: sender,
      maxAttempts,
      retryBackoffMs: 60_000,
    });
  }

  test("retries with backoff and never double-sends", async () => {
    const harness = emailOnlyHarness(new Map([[1, "SMTP_TIMEOUT"]]));
    const result = await harness.service.emitter.enqueue(
      actor(),
      commentCommand("emp-comment"),
    );
    const message = result.messages[0];
    if (message === undefined) {
      throw new Error("Expected a queued email notification.");
    }
    const first = await harness.service.dispatchDue();
    expect(first.retried).toBe(1);
    expect(first.sent).toBe(0);
    const retry = byId(harness.messages(), message.id);
    expect(retry.state).toBe("scheduled");
    expect(retry.attempts).toBe(1);
    expect(retry.lastErrorCode).toBe("SMTP_TIMEOUT");
    expect(retry.scheduledAt).toBe(toUtcTimestamp("2026-11-28T09:01:00.000Z"));
    expect(retry.history.map((entry) => entry.state)).toEqual([
      "pending",
      "sending",
      "scheduled",
    ]);
    expect(Object.isFrozen(retry.history)).toBe(true);

    const tooEarly = await harness.service.dispatchDue();
    expect(tooEarly.attempted).toBe(0);
    expect(harness.sender.sent()).toHaveLength(0);

    harness.clock.advance(61_000);
    const second = await harness.service.dispatchDue();
    expect(second.sent).toBe(1);
    expect(harness.sender.sent()).toHaveLength(1);
    expect(harness.sender.sent()[0]?.deliveryKey).toBe(
      `notification:${message.id}`,
    );
    const after = byId(harness.messages(), message.id);
    expect(after.state).toBe("sent");
    expect(after.attempts).toBe(2);
    expect(after.lastErrorCode).toBeNull();

    const replay = await harness.service.dispatchDue();
    expect(replay.attempted).toBe(0);
    expect(harness.sender.sent()).toHaveLength(1);
  });

  test("moves to failed after the bounded retry budget with an error code only", async () => {
    const failures = new Map<number, string>([
      [1, "SMTP_TIMEOUT"],
      [2, "SMTP_TIMEOUT"],
    ]);
    const harness = emailOnlyHarness(failures, 2);
    const result = await harness.service.emitter.enqueue(
      actor(),
      commentCommand("emp-comment"),
    );
    const message = result.messages[0];
    if (message === undefined) {
      throw new Error("Expected a queued email notification.");
    }
    await harness.service.dispatchDue();
    harness.clock.advance(61_000);
    const second = await harness.service.dispatchDue();
    expect(second.failed).toBe(1);
    const failed = byId(harness.messages(), message.id);
    expect(failed.state).toBe("failed");
    expect(failed.attempts).toBe(2);
    expect(failed.lastErrorCode).toBe("SMTP_TIMEOUT");
    expect(failed.history.at(-1)?.state).toBe("failed");
    expect(serialize(failed)).not.toContain("SMTP_TIMEOUT raw");
  });

  test("maps unknown provider errors to PROVIDER_ERROR without leaking the message", async () => {
    const harness = createHarness({
      employees: [commentEmployee()],
      preferences: [
        Object.freeze({
          tenantId: TENANT,
          employeeId: "emp-comment",
          commentEmail: true,
          commentTelegram: false,
        }),
      ],
      emailSender: {
        send: async (): Promise<void> => {
          throw new Error("raw provider secret");
        },
      },
      maxAttempts: 1,
    });
    const result = await harness.service.emitter.enqueue(
      actor(),
      commentCommand("emp-comment"),
    );
    const message = result.messages[0];
    if (message === undefined) {
      throw new Error("Expected a queued email notification.");
    }
    const dispatched = await harness.service.dispatchDue();
    expect(dispatched.failed).toBe(1);
    const failed = byId(harness.messages(), message.id);
    expect(failed.lastErrorCode).toBe("PROVIDER_ERROR");
    expect(serialize(failed)).not.toContain("raw provider secret");
  });
});

// ---------------------------------------------------------------------------
// Preference, relationship and client filtering
// ---------------------------------------------------------------------------

describe("preference and relationship filtering", () => {
  test("filters disabled comment channels, clients, inactive, groups and unresolved employees", async () => {
    const harness = createHarness({
      employees: [
        employee("emp-email"),
        employee("emp-telegram", { emailAddress: null }),
        employee("emp-client", { kind: "client" }),
        employee("emp-inactive", { active: false }),
        employee("emp-group", { isGroup: true }),
      ],
      preferences: [
        Object.freeze({
          tenantId: TENANT,
          employeeId: "emp-email",
          commentEmail: true,
          commentTelegram: false,
        }),
        Object.freeze({
          tenantId: TENANT,
          employeeId: "emp-telegram",
          commentEmail: false,
          commentTelegram: true,
        }),
      ],
    });
    const result = await harness.service.emitter.enqueue(
      actor(),
      commentCommand("emp-email", {
        participants: [
          participant("emp-email", ["author"]),
          participant("emp-telegram", ["responsible"]),
          participant("emp-client", ["initiator"]),
          participant("emp-inactive", ["executor"]),
          participant("emp-group", ["author"]),
          participant("emp-missing", ["author"]),
        ],
      }),
    );
    expect(result.created).toBe(2);
    expect(result.excluded).toBe(3);
    expect(result.unresolved).toBe(1);
    expect(channels(result.messages)).toEqual([
      "emp-email:email",
      "emp-telegram:telegram",
    ]);
  });

  test("suppresses Telegram to the actor's own comment unless the legacy flag is set", async () => {
    const preferences: readonly InMemoryNotificationPreferenceSeed[] =
      Object.freeze([
        Object.freeze({
          tenantId: TENANT,
          employeeId: "emp-own",
          commentEmail: false,
          commentTelegram: true,
        }),
      ]);
    const suppressed = createHarness({
      employees: [employee("emp-own")],
      preferences,
    });
    const own = await suppressed.service.emitter.enqueue(
      actor({ employeeId: "emp-own" }),
      commentCommand("emp-own"),
    );
    expect(own.created).toBe(0);
    expect(own.suppressed).toBe(1);

    const allowed = createHarness({
      employees: [employee("emp-own", { notifyOnOwnComments: true })],
      preferences,
    });
    const result = await allowed.service.emitter.enqueue(
      actor({ employeeId: "emp-own" }),
      commentCommand("emp-own"),
    );
    expect(result.created).toBe(1);
    expect(channels(result.messages)).toEqual(["emp-own:telegram"]);
  });

  test("leave status notifications are Telegram-only regardless of email preference", async () => {
    const harness = createHarness({
      employees: [employee("emp-leave")],
      preferences: [
        Object.freeze({
          tenantId: TENANT,
          employeeId: "emp-leave",
          commentEmail: true,
          commentTelegram: true,
        }),
      ],
    });
    const result = await harness.service.emitter.enqueue(
      actor(),
      command({
        kind: "leave.status-changed",
        subject: subject("leave-request", "leave-1", "ОТП-1"),
        participants: [participant("emp-leave", ["recipient"])],
        statusCode: null,
        payload: Object.freeze({
          subjectNumber: "ОТП-1",
          statusLabel: "Отозван",
        }),
      }),
    );
    expect(result.created).toBe(1);
    expect(result.messages[0]?.channel).toBe("telegram");
  });

  test("client actors cannot queue internal notifications", async () => {
    const harness = createHarness({
      employees: [employee("emp-comment")],
      preferences: [commentPreferences()],
    });
    const error = await expectServiceError(
      harness.service.emitter.enqueue(
        actor({
          kind: "client",
          employerId: "counterparty-1",
          roles: ["client_manager"],
        }),
        commentCommand("emp-comment"),
      ),
      "NOTIFICATIONSERVICE_POLICY_VIOLATION",
    );
    expect(error.field).toBe("actor.kind");
  });
});

// ---------------------------------------------------------------------------
// Authority and payload safety
// ---------------------------------------------------------------------------

describe("authority and payload safety", () => {
  test("rejects ad-hoc permissions and missing kind permissions", async () => {
    const harness = createHarness({
      employees: [employee("emp-executor")],
      preferences: [
        Object.freeze({
          tenantId: TENANT,
          employeeId: "emp-executor",
          statusPreferences: [
            statusPreference(
              "emp-executor",
              "executor",
              "ВРаботе",
              true,
              true,
            ),
          ],
        }),
      ],
    });
    const adHoc = await expectServiceError(
      harness.service.emitter.enqueue(
        actor({
          permissions: [
            ...NOTIFICATION_PERMISSIONS,
            "notification:send",
          ],
        }),
        command(),
      ),
      "NOTIFICATIONSERVICE_POLICY_VIOLATION",
    );
    expect(adHoc.field).toBe("actor.permissions");
    await expectServiceError(
      harness.service.emitter.enqueue(
        actor({ permissions: ["task:read"] }),
        command(),
      ),
      "NOTIFICATIONSERVICE_POLICY_VIOLATION",
    );
    const canonical = await harness.service.emitter.enqueue(
      actor({ permissions: [...IDENTITY_PERMISSIONS] }),
      command(),
    );
    expect(canonical.created).toBe(2);
  });

  test("rejects non-canonical roles", async () => {
    const harness = createHarness({
      employees: [employee("emp-executor")],
      preferences: [],
    });
    await expectServiceError(
      harness.service.emitter.enqueue(
        actor({ roles: ["superuser"] }),
        command(),
      ),
      "NOTIFICATIONSERVICE_POLICY_VIOLATION",
    );
  });

  test("rejects sensitive and nested payload fields", async () => {
    for (const payload of [
      { commentBody: "internal text" },
      { salary: 100 },
      { recipientEmail: "person@example.com" },
      { accessToken: "secret" },
      { nested: { a: 1 } },
      { "not-camel": "x" },
    ]) {
      await expectServiceError(
        (async () => sanitizeNotificationPayload(payload))(),
        "NOTIFICATIONSERVICE_INVALID_INPUT",
      );
    }
    const safe = sanitizeNotificationPayload({
      subjectNumber: "SUP-1",
      statusLabel: "ВРаботе",
      priorityLabel: "Высокий",
    });
    expect(safe).toEqual({
      subjectNumber: "SUP-1",
      statusLabel: "ВРаботе",
      priorityLabel: "Высокий",
    });
    const harness = createHarness({
      employees: [employee("emp-comment")],
      preferences: [commentPreferences()],
    });
    await expectServiceError(
      harness.service.emitter.enqueue(
        actor(),
        commentCommand("emp-comment", {
          payload: { commentBody: "internal text" },
        }),
      ),
      "NOTIFICATIONSERVICE_INVALID_INPUT",
    );
  });

  test("cross-tenant reads report not-found", async () => {
    const harness = createHarness({
      employees: [employee("emp-comment")],
      preferences: [commentPreferences()],
    });
    const result = await harness.service.emitter.enqueue(
      actor(),
      commentCommand("emp-comment"),
    );
    const message = result.messages[0];
    if (message === undefined) {
      throw new Error("Expected a queued notification.");
    }
    await expectServiceError(
      harness.service.get(
        actor({ employerId: "tenant-2" }),
        message.id,
      ),
      "NOTIFICATIONSERVICE_NOT_FOUND",
    );
  });
});

// ---------------------------------------------------------------------------
// Deterministic ordering, markers, rollback and history
// ---------------------------------------------------------------------------

describe("dispatch ordering and operational evidence", () => {
  test("dispatches in deterministic scheduledAt/createdAt/id order", async () => {
    const harness = createHarness({
      employees: [employee("emp-a"), employee("emp-b"), employee("emp-c")],
      preferences: ["emp-a", "emp-b", "emp-c"].map((employeeId) =>
        Object.freeze({
          tenantId: TENANT,
          employeeId,
          commentEmail: false,
          commentTelegram: true,
        }),
      ),
    });
    const enqueued: { readonly id: string; readonly label: string }[] = [];
    for (const [index, employeeId] of [
      "emp-a",
      "emp-b",
      "emp-c",
    ].entries()) {
      const result = await harness.service.emitter.enqueue(
        actor(),
        commentCommand(employeeId, {
          occurredAt: toUtcTimestamp(
            new Date(Date.parse(NOW) + index * 1_000).toISOString(),
          ),
          subject: subject("comment", `comment-${index}`, `SUP-${index}`),
        }),
      );
      const message = result.messages[0];
      if (message === undefined) {
        throw new Error("Expected a queued notification.");
      }
      enqueued.push({
        id: message.id,
        label: message.subject.displayNumber ?? "",
      });
      harness.clock.advance(1_000);
    }
    const dispatched = await harness.service.dispatchDue();
    expect(dispatched.sent).toBe(3);
    const byDeliveryKey = new Map(
      enqueued.map((entry) => [`notification:${entry.id}`, entry.label]),
    );
    expect(
      harness.sender
        .deliveries()
        .map((key) => byDeliveryKey.get(key)),
    ).toEqual(["SUP-0", "SUP-1", "SUP-2"]);
  });

  test("emits the required markers and never logs payload, recipient or address values", async () => {
    const logger = createLogger();
    const harness = createHarness({
      employees: [
        employee("emp-hidden", { emailAddress: "hidden@example.com" }),
      ],
      preferences: [
        Object.freeze({
          tenantId: TENANT,
          employeeId: "emp-hidden",
          commentEmail: true,
          commentTelegram: true,
        }),
      ],
      logger: logger.logger,
    });
    const result = await harness.service.emitter.enqueue(
      actor(),
      commentCommand("emp-hidden", {
        payload: Object.freeze({
          subjectNumber: "SUP-777",
          statusLabel: "СекретныйСтатус",
          subjectTitle: "ОченьСекретноеНазвание",
        }),
      }),
    );
    const message = result.messages[0];
    if (message === undefined) {
      throw new Error("Expected a queued notification.");
    }
    await harness.service.cancel(actor(), { notificationId: message.id });
    await harness.service.dispatchDue();
    const joined = logger.messages.join("\n");
    expect(joined).toContain(NOTIFICATION_LOG_MARKERS.resolveRecipients);
    expect(joined).toContain(NOTIFICATION_LOG_MARKERS.enqueue);
    expect(joined).toContain(NOTIFICATION_LOG_MARKERS.dispatch);
    expect(joined).toContain(NOTIFICATION_LOG_MARKERS.cancel);
    for (const secret of [
      "SUP-777",
      "СекретныйСтатус",
      "ОченьСекретноеНазвание",
      "emp-hidden",
      "hidden@example.com",
      "tg-emp-hidden",
    ]) {
      expect(joined).not.toContain(secret);
    }
  });

  test("rolls back the whole enqueue when an injected dependency fails", async () => {
    let calls = 0;
    const failingIds = (): string => {
      calls += 1;
      if (calls > 1) {
        throw new Error("id generator failure");
      }
      return "notification-1";
    };
    const harness = createHarness({
      employees: [commentEmployee()],
      preferences: [commentPreferences()],
      idGenerator: failingIds,
    });
    await expectServiceError(
      harness.service.emitter.enqueue(actor(), commentCommand("emp-comment")),
      "NOTIFICATIONSERVICE_TRANSACTION_FAILED",
    );
    expect(harness.store.snapshot().messages).toHaveLength(0);
  });

  test("keeps an immutable history for every state change", async () => {
    const harness = createHarness({
      employees: [commentEmployee()],
      preferences: [
        Object.freeze({
          tenantId: TENANT,
          employeeId: "emp-comment",
          commentEmail: false,
          commentTelegram: true,
        }),
      ],
    });
    const result = await harness.service.emitter.enqueue(
      actor(),
      commentCommand("emp-comment"),
    );
    const message = result.messages[0];
    if (message === undefined) {
      throw new Error("Expected a queued notification.");
    }
    const initialHistory = message.history;
    expect(initialHistory).toHaveLength(1);
    expect(Object.isFrozen(initialHistory)).toBe(true);
    expect(Object.isFrozen(initialHistory[0])).toBe(true);
    await harness.service.dispatchDue();
    const after = byId(harness.messages(), message.id);
    expect(after.history).toHaveLength(3);
    expect(initialHistory).toHaveLength(1);
    expect(after.history.map((entry) => entry.state)).toEqual([
      "pending",
      "sending",
      "sent",
    ]);
    expect(after.history.map((entry) => entry.sequence)).toEqual([1, 2, 3]);
  });
});

// ---------------------------------------------------------------------------
// Channel contract
// ---------------------------------------------------------------------------

describe("sender contract", () => {
  test("passes a stable idempotent delivery key to the channel sender", async () => {
    const deliveries: string[] = [];
    const sender: InMemoryNotificationChannelSender = {
      send: async (request): Promise<void> => {
        const channel: NotificationChannel =
          "recipientAddress" in request ? "email" : "telegram";
        deliveries.push(`${channel}:${request.deliveryKey}`);
      },
      sent: () => Object.freeze([]),
      deliveries: () => Object.freeze([...deliveries]),
    };
    const harness = createHarness({
      employees: [employee("emp-comment")],
      preferences: [commentPreferences()],
      emailSender: sender,
      telegramSender: sender,
    });
    const result = await harness.service.emitter.enqueue(
      actor(),
      commentCommand("emp-comment"),
    );
    await harness.service.dispatchDue();
    expect(deliveries).toHaveLength(2);
    for (const [index, delivery] of deliveries.entries()) {
      const message = result.messages[index];
      expect(delivery).toContain("notification:");
      expect(delivery).toContain(message?.id ?? "missing");
    }
  });

  test("channel errors carry a bounded code", () => {
    const error = new NotificationChannelError("SMTP_TIMEOUT");
    expect(error.code).toBe("SMTP_TIMEOUT");
    expect(error.message).toBe("Channel delivery failed.");
  });

  test("typed enqueue result exposes routing counters", async () => {
    const harness = createHarness({
      employees: [employee("emp-comment")],
      preferences: [commentPreferences()],
    });
    const result: NotificationEnqueueResult =
      await harness.service.emitter.enqueue(
        actor(),
        commentCommand("emp-comment"),
      );
    expect(result.created).toBe(2);
    expect(result.duplicates).toBe(0);
    expect(result.suppressed).toBe(0);
    expect(result.excluded).toBe(0);
    expect(result.unresolved).toBe(0);
  });
});
