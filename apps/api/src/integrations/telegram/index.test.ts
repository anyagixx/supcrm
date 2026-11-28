// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Verify M-042 Telegram integration behaviour against V-M-042 scenarios.
// SCOPE: Start-link binding (one-time, TTL, tenant/kind, replay), command routing, approval
//        callbacks through the real M-021 transition policy, M-040 delivery idempotency/retries,
//        M-044 authorized media, token-rotation guard, canonical permissions and log hygiene.
// DEPENDS: M-042 module, M-021 transition policy, M-044 in-memory files services, M-040 types.
// LINKS: docs/modules/M-042.xml; docs/verification/V-M-042.xml; UC-015.
// END_MODULE_CONTRACT

import { createHash } from "node:crypto";
import { describe, expect, test } from "bun:test";
import {
  createFilesServices,
  createInMemoryFilesStore,
  createInMemoryFilesVisibilityPort,
  createInMemoryObjectStorage,
  createInMemoryVirusScanPort,
} from "@sup/domain/files";
import { IDENTITY_PERMISSIONS } from "@sup/domain/identity";
import { createRfcTransitionPolicy, type RfcStatus } from "@sup/domain/rfc";
import {
  NotificationChannelError,
  type NotificationTelegramDeliveryRequest,
} from "@sup/domain/notifications";
import { toUtcTimestamp, type Clock } from "@sup/data/foundation";
import {
  COMPROMISED_LEGACY_TELEGRAM_BOT_TOKEN_SHA256,
  DEFAULT_START_TOKEN_TTL_MINUTES,
  TELEGRAM_APPROVAL_DOCUMENT_NAMES,
  TELEGRAM_CANONICAL_PERMISSIONS,
  TELEGRAM_LOG_MARKERS,
  TELEGRAM_POLLING_INTERVAL_SECONDS,
  TelegramApprovalError,
  TelegramBotApiError,
  assertTelegramBotTokenNotCompromised,
  buildTelegramApprovalCallbackData,
  buildTelegramApprovalKeyboard,
  createInMemoryTelegramBotClient,
  createInMemoryTelegramDeliveryLedger,
  createInMemoryTelegramEmployeeDirectory,
  createInMemoryTelegramHistoryRepository,
  createInMemoryTelegramLinkRepository,
  createInMemoryTelegramMediaPort,
  createInMemoryTelegramSecretResolver,
  createInMemoryTelegramUpdateSource,
  createTelegramIntegration,
  createTelegramNotificationSender,
  isTelegramIntegrationError,
  parseTelegramApprovalCallback,
  validateTelegramBotToken,
  type InMemoryTelegramBotClient,
  type InMemoryTelegramDeliveryLedger,
  type InMemoryTelegramEmployeeDirectory,
  type InMemoryTelegramHistoryRepository,
  type InMemoryTelegramLinkRepository,
  type InMemoryTelegramUpdateSource,
  type TelegramActor,
  type TelegramApprovalDecisionInput,
  type TelegramApprovalPort,
  type TelegramBotProfile,
  type TelegramEmployeeKind,
  type TelegramIntegration,
  type TelegramMediaPort,
  type TelegramSecretVaultReference,
  type TelegramStartTokenRecord,
  type TelegramIntegrationErrorCode,
  type TelegramUpdateResult,
} from "./index";

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const TENANT_A = "tenant-a";
const TENANT_B = "tenant-b";
const CHAT_A = "100000001";
const CHAT_B = "100000002";
const SYNTHETIC_TOKEN =
  "123456789:AAHtest_synthetic_token_value_1234567890";
const SECRET_REFERENCE: TelegramSecretVaultReference = Object.freeze({
  vault: "vault",
  path: "secret/sup/telegram/bot-token",
});
const PROFILE: TelegramBotProfile = Object.freeze({
  tenantId: TENANT_A,
  botUsername: "SUP_Genzis_bot",
  startLinkBaseUrl: "https://t.me/SUP_Genzis_bot",
  employeeKinds: Object.freeze(["employee", "client-employee"] as const),
  updateMode: "polling" as const,
});
const FIXED_NOW = "2026-11-28T10:00:00.000Z";

interface TestClock extends Clock {
  readonly advance: (milliseconds: number) => void;
}

function createTestClock(start = FIXED_NOW): TestClock {
  let current = Date.parse(start);
  return {
    now: () => new Date(current),
    advance: (milliseconds: number) => {
      current += milliseconds;
    },
  };
}

function fixedClock(start = FIXED_NOW): Clock {
  return { now: () => new Date(start) };
}

function sha256Hex(value: string | Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}

function adminActor(overrides: Partial<TelegramActor> = {}): TelegramActor {
  return {
    id: "actor-admin",
    kind: "internal",
    employerId: TENANT_A,
    roles: ["administrator"],
    permissions: [...TELEGRAM_CANONICAL_PERMISSIONS],
    employeeId: "employee-admin",
    ...overrides,
  };
}

function telegramEmployee(
  overrides: Partial<{
    employeeId: string;
    tenantId: string;
    employeeKind: TelegramEmployeeKind;
    active: boolean;
    userRef: string | null;
    displayName: string | null;
  }> = {},
): {
  readonly employeeId: string;
  readonly tenantId: string;
  readonly employeeKind: TelegramEmployeeKind;
  readonly active: boolean;
  readonly userRef: string | null;
  readonly displayName: string | null;
} {
  return {
    employeeId: "employee-a",
    tenantId: TENANT_A,
    employeeKind: "employee",
    active: true,
    userRef: "user-a",
    displayName: "Иван Петров",
    ...overrides,
  };
}

interface PolicyApprovalHarness {
  readonly port: TelegramApprovalPort;
  readonly applied: () => readonly TelegramApprovalDecisionInput[];
  readonly status: () => RfcStatus;
}

function createPolicyApprovalHarness(
  authorizedActorIds: ReadonlySet<string>,
): PolicyApprovalHarness {
  const policy = createRfcTransitionPolicy();
  let status: RfcStatus = "НаСогласованииМС";
  const applied: TelegramApprovalDecisionInput[] = [];
  const port: TelegramApprovalPort = Object.freeze({
    resolveDocument: async (input: {
      readonly tenantId: string;
      readonly documentKind: "rfc" | "task";
      readonly displayNumber: string;
    }) =>
      input.tenantId === TENANT_A &&
      input.documentKind === "rfc" &&
      input.displayNumber === "RFC-001"
        ? Object.freeze({
            kind: "rfc" as const,
            documentId: "rfc-1",
            displayNumber: "RFC-001",
            version: 1n,
            status,
          })
        : null,
    applyDecision: async (
      input: TelegramApprovalDecisionInput,
    ): Promise<{ readonly applied: boolean; readonly status: string }> => {
      if (!authorizedActorIds.has(input.actor.actorId)) {
        throw new TelegramApprovalError("POLICY_VIOLATION");
      }
      const requestedStatus: RfcStatus =
        input.decision === "approve" ? "СогласованиеБюджета" : "Аннулирован";
      const decision = policy.evaluate({
        current: {
          status,
          isDeleted: false,
          paymentByRfc: false,
          budgetControlEnabled: false,
        },
        requestedStatus,
        childTasks: [],
        billingLock: null,
      });
      if (!decision.allowed) {
        throw new TelegramApprovalError("INVALID_TRANSITION");
      }
      status = decision.targetStatus;
      applied.push(Object.freeze({ ...input }));
      return Object.freeze({ applied: true, status });
    },
  });
  return {
    port,
    applied: () => Object.freeze([...applied]),
    status: () => status,
  };
}

interface HarnessOptions {
  readonly employeeKinds?: readonly TelegramEmployeeKind[];
  readonly authorizedActorIds?: ReadonlySet<string>;
  readonly media?: TelegramMediaPort;
  readonly startTokenTtlMinutes?: number;
  readonly extraCompromisedTokenSha256?: string;
  readonly token?: string;
}

interface Harness {
  readonly integration: TelegramIntegration;
  readonly links: InMemoryTelegramLinkRepository;
  readonly history: InMemoryTelegramHistoryRepository;
  readonly bot: InMemoryTelegramBotClient;
  readonly source: InMemoryTelegramUpdateSource;
  readonly employees: InMemoryTelegramEmployeeDirectory;
  readonly ledger: InMemoryTelegramDeliveryLedger;
  readonly logs: string[];
  readonly clock: TestClock;
  readonly approval: PolicyApprovalHarness;
  readonly notifications: TelegramNotificationDispatchResultLike[];
  readonly adminActor: TelegramActor;
}

interface TelegramNotificationDispatchResultLike {
  readonly attempted: number;
  readonly sent: number;
  readonly retried: number;
  readonly failed: number;
  readonly skipped: number;
}

async function createHarness(options: HarnessOptions = {}): Promise<Harness> {
  const clock = createTestClock();
  const logs: string[] = [];
  const links = createInMemoryTelegramLinkRepository();
  const history = createInMemoryTelegramHistoryRepository();
  const bot = createInMemoryTelegramBotClient();
  const source = createInMemoryTelegramUpdateSource();
  const employees = createInMemoryTelegramEmployeeDirectory([
    telegramEmployee(),
    telegramEmployee({
      employeeId: "employee-b",
      userRef: "user-b",
      displayName: "Пётр Иванов",
    }),
    telegramEmployee({
      employeeId: "client-employee-1",
      employeeKind: "client-employee",
      userRef: "user-client",
      displayName: "Клиент",
    }),
    telegramEmployee({
      employeeId: "employee-foreign",
      tenantId: TENANT_B,
      userRef: "user-foreign",
    }),
  ]);
  const approval = createPolicyApprovalHarness(
    options.authorizedActorIds ?? new Set(["user-a"]),
  );
  const media =
    options.media ??
    createInMemoryTelegramMediaPort([], {
      denyUnlessPermission: "task:read",
    });
  const ledger = createInMemoryTelegramDeliveryLedger();
  const notifications: TelegramNotificationDispatchResultLike[] = [];
  let idCounter = 0;
  const integration = await createTelegramIntegration({
    profile: {
      ...PROFILE,
      ...(options.employeeKinds === undefined
        ? {}
        : { employeeKinds: options.employeeKinds }),
    },
    botTokenSecret: SECRET_REFERENCE,
    secrets: createInMemoryTelegramSecretResolver(
      options.token ?? SYNTHETIC_TOKEN,
    ),
    bot,
    updateSource: source,
    links,
    history,
    employees,
    approvals: approval.port,
    media,
    notifications: {
      dispatchDue: async (_input) => {
        notifications.push(
          Object.freeze({
            attempted: 1,
            sent: 1,
            retried: 0,
            failed: 0,
            skipped: 0,
          }),
        );
        return Object.freeze({
          attempted: 1,
          sent: 1,
          retried: 0,
          failed: 0,
          skipped: 0,
        });
      },
    },
    deliveryLedger: ledger,
    clock,
    logger: {
      info: (message: string) => {
        logs.push(message);
      },
      warn: (message: string) => {
        logs.push(message);
      },
    },
    idGenerator: () => {
      idCounter += 1;
      return `history-${idCounter}`;
    },
    retryDelay: async () => undefined,
    ...(options.startTokenTtlMinutes === undefined
      ? {}
      : { startTokenTtlMinutes: options.startTokenTtlMinutes }),
    ...(options.extraCompromisedTokenSha256 === undefined
      ? {}
      : {
          extraCompromisedTokenSha256: options.extraCompromisedTokenSha256,
        }),
  });
  return {
    integration,
    links,
    history,
    bot,
    source,
    employees,
    ledger,
    logs,
    clock,
    approval,
    notifications,
    adminActor: adminActor(),
  };
}

let updateSequence = 0;
function nextUpdateId(): number {
  updateSequence += 1;
  return updateSequence;
}

function startUpdate(
  updateId: number,
  chatId: string,
  text: string,
): Record<string, unknown> {
  return {
    update_id: updateId,
    message: {
      message_id: updateId,
      chat: { id: Number(chatId), first_name: "Иван", last_name: "Петров" },
      text,
    },
  };
}

function callbackUpdate(
  updateId: number,
  chatId: string,
  callbackId: string,
  data: string,
): Record<string, unknown> {
  return {
    update_id: updateId,
    callback_query: {
      id: callbackId,
      data,
      message: {
        message_id: 10,
        chat: { id: Number(chatId) },
      },
    },
  };
}

async function bindChat(
  harness: Harness,
  employeeId = "employee-a",
  chatId = CHAT_A,
  employeeKind: TelegramEmployeeKind = "employee",
): Promise<void> {
  const link = await harness.integration.links.issueStartToken(
    harness.adminActor,
    { employeeId, employeeKind },
  );
  const result = await harness.integration.bot.processUpdate(
    startUpdate(nextUpdateId(), chatId, `/start ${link.token}`),
  );
  expect(result.outcome).toBe("chat-linked");
  expect(await harness.links.findLinkByChatId(chatId)).not.toBeNull();
}

function manualToken(input: {
  readonly token: string;
  readonly tenantId?: string;
  readonly employeeId?: string;
  readonly employeeKind?: TelegramEmployeeKind;
  readonly expiresAt?: string;
}): TelegramStartTokenRecord {
  return Object.freeze({
    tokenHash: sha256Hex(input.token),
    tenantId: input.tenantId ?? TENANT_A,
    employeeId: input.employeeId ?? "employee-a",
    employeeKind: input.employeeKind ?? "employee",
    issuedByActorId: "actor-admin",
    issuedAt: toUtcTimestamp(new Date(FIXED_NOW)),
    expiresAt: toUtcTimestamp(
      new Date(
        input.expiresAt === undefined
          ? Date.parse(FIXED_NOW) + 60_000
          : Date.parse(input.expiresAt),
      ),
    ),
    usedAt: null,
    usedChatId: null,
  });
}

async function captureError(
  operation: () => Promise<unknown>,
): Promise<unknown> {
  try {
    await operation();
  } catch (error) {
    return error;
  }
  throw new Error("Expected the operation to fail.");
}

function expectUpdateRejected(
  result: TelegramUpdateResult,
  code: TelegramIntegrationErrorCode,
): void {
  expect(result.outcome).toBe("rejected");
  expect(result.errorCode).toBe(code);
}

// ---------------------------------------------------------------------------
// Dump vocabulary and configuration
// ---------------------------------------------------------------------------

describe("M-042 dump vocabulary", () => {
  test("accepts only the confirmed commands and dump callback format", () => {
    expect(buildTelegramApprovalCallbackData({
      decision: "approve",
      documentKind: "rfc",
      displayNumber: "RFC-001",
    })).toBe("/да|Задание|RFC-001");
    expect(buildTelegramApprovalCallbackData({
      decision: "reject",
      documentKind: "task",
      displayNumber: "TASK-7",
    })).toBe("/нет|Задача|TASK-7");
    expect(parseTelegramApprovalCallback("/да|Задание|RFC-001")).toEqual({
      command: "да",
      decision: "approve",
      documentKind: "rfc",
      displayNumber: "RFC-001",
    });
    expect(parseTelegramApprovalCallback("/нет|Задача|TASK-7")).toEqual({
      command: "нет",
      decision: "reject",
      documentKind: "task",
      displayNumber: "TASK-7",
    });
    expect(parseTelegramApprovalCallback("/да|Задание")).toBeNull();
    expect(parseTelegramApprovalCallback("/может|Задание|1")).toBeNull();
    expect(parseTelegramApprovalCallback("/да|Неизвестный|1")).toBeNull();
  });

  test("builds one inline row with да/нет buttons", () => {
    const keyboard = buildTelegramApprovalKeyboard({
      decision: "approve",
      documentKind: "rfc",
      displayNumber: "RFC-001",
    });
    expect(keyboard).toHaveLength(1);
    expect(keyboard[0]).toHaveLength(2);
    expect(keyboard[0]?.[0]?.callbackData).toBe("/да|Задание|RFC-001");
    expect(keyboard[0]?.[1]?.callbackData).toBe("/нет|Задание|RFC-001");
    expect(TELEGRAM_APPROVAL_DOCUMENT_NAMES.rfc).toBe("Задание");
    expect(TELEGRAM_POLLING_INTERVAL_SECONDS).toBe(300);
    expect(DEFAULT_START_TOKEN_TTL_MINUTES).toBe(15);
  });

  test("mirrors the canonical M-003 13-permission vocabulary exactly", () => {
    expect([...TELEGRAM_CANONICAL_PERMISSIONS]).toEqual([
      ...IDENTITY_PERMISSIONS,
    ]);
    expect(TELEGRAM_CANONICAL_PERMISSIONS).toHaveLength(13);
  });
});

// ---------------------------------------------------------------------------
// Chat identity binding
// ---------------------------------------------------------------------------

describe("M-042 chat identity binding", () => {
  test("a valid start payload links the chat to the intended employee exactly once", async () => {
    const harness = await createHarness();
    const link = await harness.integration.links.issueStartToken(
      harness.adminActor,
      { employeeId: "employee-a" },
    );
    expect(link.url).toBe(
      `https://t.me/SUP_Genzis_bot?start=${link.token}`,
    );
    const update = startUpdate(
      nextUpdateId(),
      CHAT_A,
      `/start ${link.token}`,
    );
    const first = await harness.integration.bot.processUpdate(update);
    expect(first.outcome).toBe("chat-linked");
    expect(first.errorCode).toBeNull();
    const bound = await harness.links.findLinkByChatId(CHAT_A);
    expect(bound?.employeeId).toBe("employee-a");
    expect(harness.links.linkCount()).toBe(1);

    const replay = await harness.integration.bot.processUpdate(
      startUpdate(nextUpdateId(), CHAT_A, `/start ${link.token}`),
    );
    expectUpdateRejected(
      replay,
      "TELEGRAMINTEGRATION_TOKEN_REPLAYED",
    );
    expect(harness.links.linkCount()).toBe(1);
    expect((await harness.links.findLinkByChatId(CHAT_A))?.employeeId).toBe(
      "employee-a",
    );
  });

  test("rejects malformed, expired and foreign start payloads", async () => {
    const harness = await createHarness();
    const malformed = await harness.integration.bot.processUpdate(
      startUpdate(nextUpdateId(), CHAT_A, "/start not-a-uuid"),
    );
    expectUpdateRejected(
      malformed,
      "TELEGRAMINTEGRATION_TOKEN_INVALID",
    );

    const expiredToken = await harness.integration.links.issueStartToken(
      harness.adminActor,
      { employeeId: "employee-a", ttlMinutes: 1 },
    );
    harness.clock.advance(61_000);
    const expired = await harness.integration.bot.processUpdate(
      startUpdate(nextUpdateId(), CHAT_B, `/start ${expiredToken.token}`),
    );
    expectUpdateRejected(
      expired,
      "TELEGRAMINTEGRATION_TOKEN_EXPIRED",
    );
    expect(harness.links.linkCount()).toBe(0);

    const foreignToken = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
    await harness.links.createStartToken(
      manualToken({ token: foreignToken, tenantId: TENANT_B }),
    );
    const foreign = await harness.integration.bot.processUpdate(
      startUpdate(nextUpdateId(), CHAT_A, `/start ${foreignToken}`),
    );
    expectUpdateRejected(
      foreign,
      "TELEGRAMINTEGRATION_TOKEN_FOREIGN",
    );
    expect(harness.links.linkCount()).toBe(0);
  });

  test("rejects a token whose employee kind is not enabled for the bot", async () => {
    const harness = await createHarness({ employeeKinds: ["employee"] });
    const clientToken = "bbbbbbbb-cccc-4ddd-8eee-ffffffffffff";
    await harness.links.createStartToken(
      manualToken({
        token: clientToken,
        employeeId: "client-employee-1",
        employeeKind: "client-employee",
      }),
    );
    const result = await harness.integration.bot.processUpdate(
      startUpdate(nextUpdateId(), CHAT_A, `/start ${clientToken}`),
    );
    expectUpdateRejected(result, "TELEGRAMINTEGRATION_TOKEN_FOREIGN");
    expect(harness.links.linkCount()).toBe(0);
  });

  test("rejects a chat already bound to another employee and an employee bound to another chat", async () => {
    const harness = await createHarness();
    await bindChat(harness, "employee-a", CHAT_A);
    const secondToken = await harness.integration.links.issueStartToken(
      harness.adminActor,
      { employeeId: "employee-b" },
    );
    const chatConflict = await harness.integration.bot.processUpdate(
      startUpdate(nextUpdateId(), CHAT_A, `/start ${secondToken.token}`),
    );
    expectUpdateRejected(
      chatConflict,
      "TELEGRAMINTEGRATION_CHAT_CONFLICT",
    );
    expect(harness.links.linkCount()).toBe(1);

    const thirdToken = await harness.integration.links.issueStartToken(
      harness.adminActor,
      { employeeId: "employee-a" },
    );
    const employeeConflict = await harness.integration.bot.processUpdate(
      startUpdate(nextUpdateId(), CHAT_B, `/start ${thirdToken.token}`),
    );
    expectUpdateRejected(
      employeeConflict,
      "TELEGRAMINTEGRATION_EMPLOYEE_CONFLICT",
    );
    expect(harness.links.linkCount()).toBe(1);
  });

  test("issues bounded-TTL tokens and forbids non-canonical or missing user:manage", async () => {
    const harness = await createHarness();
    const zeroTtl = await captureError(() =>
      harness.integration.links.issueStartToken(harness.adminActor, {
        employeeId: "employee-a",
        ttlMinutes: 0,
      }),
    );
    expect(
      isTelegramIntegrationError(
        zeroTtl,
        "TELEGRAMINTEGRATION_INVALID_INPUT",
      ),
    ).toBe(true);
    const overTtl = await captureError(() =>
      harness.integration.links.issueStartToken(harness.adminActor, {
        employeeId: "employee-a",
        ttlMinutes: 2000,
      }),
    );
    expect(
      isTelegramIntegrationError(
        overTtl,
        "TELEGRAMINTEGRATION_INVALID_INPUT",
      ),
    ).toBe(true);
    const adHoc = await captureError(() =>
      harness.integration.links.issueStartToken(
        adminActor({ permissions: ["telegram:send" as never] }),
        { employeeId: "employee-a" },
      ),
    );
    expect(
      isTelegramIntegrationError(
        adHoc,
        "TELEGRAMINTEGRATION_POLICY_VIOLATION",
      ),
    ).toBe(true);
    const viewer = adminActor({
      permissions: ["task:read"],
      roles: ["viewer"],
    });
    const denied = await captureError(() =>
      harness.integration.links.issueStartToken(viewer, {
        employeeId: "employee-a",
      }),
    );
    expect(
      isTelegramIntegrationError(
        denied,
        "TELEGRAMINTEGRATION_POLICY_VIOLATION",
      ),
    ).toBe(true);
  });

  test("refuses a start token for an inactive employee", async () => {
    const harness = await createHarness();
    harness.employees.upsert(
      telegramEmployee({ employeeId: "employee-a", active: false }),
    );
    const error = await captureError(() =>
      harness.integration.links.issueStartToken(harness.adminActor, {
        employeeId: "employee-a",
      }),
    );
    expect(
      isTelegramIntegrationError(
        error,
        "TELEGRAMINTEGRATION_NOT_FOUND",
      ),
    ).toBe(true);
  });

  test("unbinds on request with user:manage and never returns a stale link", async () => {
    const harness = await createHarness();
    await bindChat(harness);
    const unbound = await harness.integration.links.unbind(harness.adminActor, {
      employeeId: "employee-a",
    });
    expect(unbound.unlinked).toBe(true);
    expect(harness.links.linkCount()).toBe(0);
    const again = await harness.integration.links.unbind(harness.adminActor, {
      employeeId: "employee-a",
    });
    expect(again.unlinked).toBe(false);
    expect(
      await harness.integration.links.getLink(harness.adminActor, {
        employeeId: "employee-a",
      }),
    ).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Approval callbacks
// ---------------------------------------------------------------------------

describe("M-042 approval callbacks", () => {
  test("applies the same RFC transition policy as the web UI and is idempotent on replay", async () => {
    const harness = await createHarness();
    await bindChat(harness);
    const data = buildTelegramApprovalCallbackData({
      decision: "approve",
      documentKind: "rfc",
      displayNumber: "RFC-001",
    });
    const first = await harness.integration.bot.processUpdate(
      callbackUpdate(nextUpdateId(), CHAT_A, "callback-1", data),
    );
    expect(first.outcome).toBe("approval-approved");
    expect(first.errorCode).toBeNull();
    expect(harness.approval.applied()).toHaveLength(1);
    expect(harness.approval.applied()[0]?.actor.actorId).toBe("user-a");
    expect(harness.approval.applied()[0]?.actor.tenantId).toBe(TENANT_A);
    expect(harness.approval.applied()[0]?.actor.employeeId).toBe("employee-a");
    expect(harness.approval.applied()[0]?.document).toMatchObject({
      kind: "rfc",
      documentId: "rfc-1",
      displayNumber: "RFC-001",
      version: 1n,
    });
    expect(harness.approval.applied()[0]?.callbackId).toBe("callback-1");
    expect(harness.approval.status()).toBe("СогласованиеБюджета");
    expect(harness.bot.answers().at(-1)?.text).toBe("Документ согласован.");

    // The direct M-021 policy evaluation over the same state yields the same target status.
    const policy = createRfcTransitionPolicy();
    const direct = policy.evaluate({
      current: {
        status: "НаСогласованииМС",
        isDeleted: false,
        paymentByRfc: false,
        budgetControlEnabled: false,
      },
      requestedStatus: "СогласованиеБюджета",
      childTasks: [],
      billingLock: null,
    });
    expect(direct.allowed).toBe(true);
    expect(direct.targetStatus).toBe(harness.approval.status());

    const replay = await harness.integration.bot.processUpdate(
      callbackUpdate(nextUpdateId(), CHAT_A, "callback-1", data),
    );
    expect(replay.outcome).toBe("approval-replayed");
    expect(harness.approval.applied()).toHaveLength(1);
    expect(
      harness.logs.some((line) =>
        line.includes(TELEGRAM_LOG_MARKERS.replayApproval),
      ),
    ).toBe(true);
  });

  test("denies an unauthorized callback without applying the transition", async () => {
    const harness = await createHarness({
      authorizedActorIds: new Set(["user-manager"]),
    });
    await bindChat(harness);
    const result = await harness.integration.bot.processUpdate(
      callbackUpdate(
        nextUpdateId(),
        CHAT_A,
        "callback-denied",
        buildTelegramApprovalCallbackData({
          decision: "approve",
          documentKind: "rfc",
          displayNumber: "RFC-001",
        }),
      ),
    );
    expectUpdateRejected(
      result,
      "TELEGRAMINTEGRATION_POLICY_VIOLATION",
    );
    expect(harness.approval.applied()).toHaveLength(0);
    expect(harness.approval.status()).toBe("НаСогласованииМС");
    expect(harness.bot.answers().at(-1)?.text).toBe(
      "Недостаточно прав для согласования документа.",
    );
  });

  test("rejects callbacks from unlinked chats, invalid data and unknown commands", async () => {
    const harness = await createHarness();
    const unlinked = await harness.integration.bot.processUpdate(
      callbackUpdate(nextUpdateId(), CHAT_A, "callback-unlinked", "/да|Задание|RFC-001"),
    );
    expectUpdateRejected(
      unlinked,
      "TELEGRAMINTEGRATION_CHAT_UNLINKED",
    );

    await bindChat(harness);
    const invalid = await harness.integration.bot.processUpdate(
      callbackUpdate(nextUpdateId(), CHAT_A, "callback-invalid", "/да|Задание"),
    );
    expectUpdateRejected(
      invalid,
      "TELEGRAMINTEGRATION_INVALID_CALLBACK",
    );

    const unknown = await harness.integration.bot.processUpdate(
      startUpdate(nextUpdateId(), CHAT_A, "привет"),
    );
    expectUpdateRejected(
      unknown,
      "TELEGRAMINTEGRATION_UNKNOWN_COMMAND",
    );
    expect(harness.bot.sentMessages().at(-1)?.text).toBe(
      "Неизвестная команда",
    );

    const contextless = await harness.integration.bot.processUpdate(
      startUpdate(nextUpdateId(), CHAT_A, "/да"),
    );
    expectUpdateRejected(
      contextless,
      "TELEGRAMINTEGRATION_INVALID_COMMAND",
    );
  });
});

// ---------------------------------------------------------------------------
// Notifications
// ---------------------------------------------------------------------------

function notificationRequest(
  clock: Clock,
  overrides: Partial<NotificationTelegramDeliveryRequest> = {},
): NotificationTelegramDeliveryRequest {
  return {
    notificationId: "notification-1",
    deliveryKey: "notification:notification-1",
    dedupeKey: "dedupe-1",
    kind: "task.status-changed",
    subject: { kind: "task", id: "task-1", displayNumber: "TASK-1" },
    payload: {},
    attempt: 1,
    scheduledAt: toUtcTimestamp(clock.now()),
    subjectLine: "Задача TASK-1",
    body: "Текст уведомления",
    telegramUserId: CHAT_A,
    ...overrides,
  };
}

describe("M-042 notification delivery", () => {
  test("delivers with the M-040 delivery key exactly once", async () => {
    const harness = await createHarness();
    await bindChat(harness);
    const sender = createTelegramNotificationSender({
      bot: harness.bot,
      links: harness.links,
      history: harness.integration.history,
      ledger: harness.ledger,
      clock: harness.clock,
      logger: { info: (message) => harness.logs.push(message) },
      retryDelay: async () => undefined,
    });
    const request = notificationRequest(harness.clock);
    const baseline = harness.bot.sentMessages().length;
    await sender.send(request);
    await sender.send(request);
    expect(harness.bot.sentMessages()).toHaveLength(baseline + 1);
    expect(harness.ledger.records()).toHaveLength(1);
    const outbound = harness.history
      .records()
      .filter(
        (record) =>
          record.direction === "outbound" &&
          record.messageText === "Задача TASK-1",
      );
    expect(outbound).toHaveLength(1);
  });

  test("retries bounded retryable failures and surfaces only bounded codes", async () => {
    const harness = await createHarness();
    await bindChat(harness);
    const retried = createTelegramNotificationSender({
      bot: harness.bot,
      links: harness.links,
      history: harness.integration.history,
      ledger: harness.ledger,
      retryDelay: async () => undefined,
      maxAttempts: 3,
    });
    harness.bot.failNextMessage(
      new TelegramBotApiError("TELEGRAM_RATE_LIMITED", { retryable: true }),
    );
    const baseline = harness.bot.sentMessages().length;
    await retried.send(notificationRequest(harness.clock));
    expect(harness.bot.sentMessages()).toHaveLength(baseline + 1);

    const exhausted = createInMemoryTelegramBotClient();
    const failing = createTelegramNotificationSender({
      bot: exhausted,
      links: harness.links,
      history: harness.integration.history,
      ledger: harness.ledger,
      retryDelay: async () => undefined,
      maxAttempts: 2,
    });
    exhausted.failNextMessage(
      new TelegramBotApiError("TELEGRAM_PROVIDER_UNAVAILABLE", {
        retryable: true,
      }),
    );
    exhausted.failNextMessage(
      new TelegramBotApiError("TELEGRAM_PROVIDER_UNAVAILABLE", {
        retryable: true,
      }),
    );
    const error = await captureError(() =>
      failing.send(
        notificationRequest(harness.clock, {
          notificationId: "notification-2",
          deliveryKey: "notification:notification-2",
        }),
      ),
    );
    expect(error).toBeInstanceOf(NotificationChannelError);
    expect((error as NotificationChannelError).code).toBe(
      "TELEGRAM_PROVIDER_UNAVAILABLE",
    );
    expect(exhausted.sentMessages()).toHaveLength(0);
    expect(harness.ledger.records()).toHaveLength(1);

    const nonRetryable = createInMemoryTelegramBotClient();
    const strict = createTelegramNotificationSender({
      bot: nonRetryable,
      links: harness.links,
      history: harness.integration.history,
      ledger: harness.ledger,
      retryDelay: async () => undefined,
      maxAttempts: 3,
    });
    nonRetryable.failNextMessage(
      new TelegramBotApiError("TELEGRAM_BAD_REQUEST"),
    );
    const strictError = await captureError(() =>
      strict.send(
        notificationRequest(harness.clock, {
          notificationId: "notification-3",
          deliveryKey: "notification:notification-3",
        }),
      ),
    );
    expect((strictError as NotificationChannelError).code).toBe(
      "TELEGRAM_BAD_REQUEST",
    );
    expect(nonRetryable.sentMessages()).toHaveLength(0);
  });

  test("refuses an unlinked chat and never echoes provider detail", async () => {
    const harness = await createHarness();
    const sender = createTelegramNotificationSender({
      bot: harness.bot,
      links: harness.links,
      history: harness.integration.history,
      ledger: harness.ledger,
      retryDelay: async () => undefined,
    });
    const error = await captureError(() =>
      sender.send(
        notificationRequest(harness.clock, { telegramUserId: "999999999" }),
      ),
    );
    expect((error as NotificationChannelError).code).toBe(
      "TELEGRAM_CHAT_UNLINKED",
    );
    expect(harness.bot.sentMessages()).toHaveLength(0);
    expect(String((error as Error).message)).toBe("Channel delivery failed.");
  });

  test("dispatches the M-040 queue through the injected dispatch port", async () => {
    const harness = await createHarness();
    const result = await harness.integration.notifications.dispatchQueued({
      limit: 7,
    });
    expect(result.sent).toBe(1);
    expect(harness.notifications).toHaveLength(1);
    expect(
      harness.logs.some((line) =>
        line.includes(TELEGRAM_LOG_MARKERS.dispatchQueue),
      ),
    ).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Media
// ---------------------------------------------------------------------------

interface MediaHarness {
  readonly services: ReturnType<typeof createFilesServices>;
  readonly attachmentId: string;
  readonly documentAttachmentId: string;
}

async function createMediaHarness(): Promise<MediaHarness> {
  const store = createInMemoryFilesStore();
  const storage = createInMemoryObjectStorage();
  const visibility = createInMemoryFilesVisibilityPort([
    {
      owner: { kind: "comment", id: "comment-1" },
      tenantId: TENANT_A,
      counterpartyId: null,
    },
  ]);
  let id = 0;
  const services = createFilesServices({
    transactions: store,
    clock: fixedClock(),
    logger: { info: () => undefined },
    idGenerator: () => {
      id += 1;
      return `attachment-${id}`;
    },
    storage,
    visibility,
    virusScanner: createInMemoryVirusScanPort(),
  });
  const owner = { kind: "comment" as const, id: "comment-1" };
  const photo = await services.attachments.upload(adminActor(), {
    owner,
    filename: "photo.jpg",
    content: new TextEncoder().encode("photo-bytes"),
  });
  const document = await services.attachments.upload(adminActor(), {
    owner,
    filename: "report.xlsx",
    content: new TextEncoder().encode("report-bytes"),
  });
  return {
    services,
    attachmentId: photo.attachment.id,
    documentAttachmentId: document.attachment.id,
  };
}

describe("M-042 media", () => {
  test("sends authorized M-044 attachments as photo or document", async () => {
    const media = await createMediaHarness();
    const harness = await createHarness({ media: media.services.downloads });
    await bindChat(harness);
    const photo = await harness.integration.bot.sendMedia(harness.adminActor, {
      employeeId: "employee-a",
      locator: { attachmentId: media.attachmentId },
      caption: "Фото",
    });
    expect(photo.kind).toBe("photo");
    expect(harness.bot.sentMedia()).toHaveLength(1);
    expect(harness.bot.sentMedia()[0]?.media.kind).toBe("photo");
    expect(harness.bot.sentMedia()[0]?.media.filename).toBe("photo.jpg");

    const document = await harness.integration.bot.sendMedia(
      harness.adminActor,
      {
        employeeId: "employee-a",
        locator: { attachmentId: media.documentAttachmentId },
      },
    );
    expect(document.kind).toBe("document");
    expect(harness.bot.sentMedia()).toHaveLength(2);
  });

  test("ignores any caller-supplied chat id and only uses the bound chat", async () => {
    const media = await createMediaHarness();
    const harness = await createHarness({ media: media.services.downloads });
    await bindChat(harness);
    await harness.integration.bot.sendMedia(harness.adminActor, {
      employeeId: "employee-a",
      chatId: "999999999",
      locator: { attachmentId: media.attachmentId },
    });
    expect(harness.bot.sentMedia()[0]?.chatId).toBe(CHAT_A);
  });

  test("denies media when M-044 object authorization fails", async () => {
    const media = await createMediaHarness();
    const harness = await createHarness({ media: media.services.downloads });
    await bindChat(harness);
    const viewer = adminActor({
      roles: [],
      permissions: ["project:read"],
    });
    const error = await captureError(() =>
      harness.integration.bot.sendMedia(viewer, {
        employeeId: "employee-a",
        locator: { attachmentId: media.attachmentId },
      }),
    );
    expect(
      isTelegramIntegrationError(
        error,
        "TELEGRAMINTEGRATION_ATTACHMENT_FORBIDDEN",
      ),
    ).toBe(true);
    expect(harness.bot.sentMedia()).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// Security, updates and permission vocabulary
// ---------------------------------------------------------------------------

describe("M-042 security", () => {
  test("refuses a configured token matching a known compromised digest", async () => {
    expect(COMPROMISED_LEGACY_TELEGRAM_BOT_TOKEN_SHA256).toMatch(
      /^[0-9a-f]{64}$/,
    );
    const error = await captureError(async () =>
      assertTelegramBotTokenNotCompromised(
        SYNTHETIC_TOKEN,
        sha256Hex(SYNTHETIC_TOKEN),
      ),
    );
    expect(
      isTelegramIntegrationError(
        error,
        "TELEGRAMINTEGRATION_COMPROMISED_TOKEN",
      ),
    ).toBe(true);
    expect((error as Error).message).toContain("Rotate");
    expect((error as Error).message).not.toContain(SYNTHETIC_TOKEN);

    const factoryError = await captureError(() =>
      createHarness({
        extraCompromisedTokenSha256: sha256Hex(SYNTHETIC_TOKEN),
      }),
    );
    expect(
      isTelegramIntegrationError(
        factoryError,
        "TELEGRAMINTEGRATION_COMPROMISED_TOKEN",
      ),
    ).toBe(true);
  });

  test("validates the vault-resolved token shape and never accepts a raw value", () => {
    expect(() => validateTelegramBotToken(SYNTHETIC_TOKEN)).not.toThrow();
    expect(() => validateTelegramBotToken("")).toThrow();
    expect(() => validateTelegramBotToken("not-a-token")).toThrow();
    expect(() =>
      assertTelegramBotTokenNotCompromised(""),
    ).toThrow();
  });

  test("keeps logs marker-only and history free of the start token", async () => {
    const harness = await createHarness();
    const link = await harness.integration.links.issueStartToken(
      harness.adminActor,
      { employeeId: "employee-a" },
    );
    await harness.integration.bot.processUpdate(
      startUpdate(nextUpdateId(), CHAT_A, `/start ${link.token}`),
    );
    await harness.integration.bot.processUpdate(
      callbackUpdate(
        nextUpdateId(),
        CHAT_A,
        "callback-hygiene",
        buildTelegramApprovalCallbackData({
          decision: "approve",
          documentKind: "rfc",
          displayNumber: "RFC-001",
        }),
      ),
    );
    const joined = harness.logs.join("\n");
    expect(joined).toContain(TELEGRAM_LOG_MARKERS.linkChat);
    expect(joined).toContain(TELEGRAM_LOG_MARKERS.applyApproval);
    expect(joined).not.toContain(link.token);
    expect(joined).not.toContain(SYNTHETIC_TOKEN);
    expect(joined).not.toContain(CHAT_A);
    expect(joined).not.toContain("RFC-001");
    expect(joined).not.toContain("Документ согласован");
    expect(joined).not.toContain("Регистрация завершена");
    const inbound = harness.history
      .records()
      .filter(
        (record) => record.direction === "inbound" && record.command === "start",
      );
    expect(inbound[0]?.messageText).toBe("/start");
    expect(inbound[0]?.messageText).not.toContain(link.token);
  });

  test("denies ad-hoc permissions wherever an actor is required", async () => {
    const harness = await createHarness();
    const adHoc = adminActor({
      permissions: ["telegram:admin" as never],
    });
    const error = await captureError(() =>
      harness.integration.links.issueStartToken(adHoc, {
        employeeId: "employee-a",
      }),
    );
    expect(
      isTelegramIntegrationError(
        error,
        "TELEGRAMINTEGRATION_POLICY_VIOLATION",
      ),
    ).toBe(true);
  });

  test("deduplicates polling updates and exposes the dump cadence", async () => {
    const harness = await createHarness();
    const link = await harness.integration.links.issueStartToken(
      harness.adminActor,
      { employeeId: "employee-a" },
    );
    const update = startUpdate(
      nextUpdateId(),
      CHAT_A,
      `/start ${link.token}`,
    );
    harness.source.push([update]);
    const first = await harness.integration.bot.pollOnce({ limit: 10 });
    expect(first.fetched).toBe(1);
    expect(first.processed).toBe(1);
    harness.source.push([update]);
    const second = await harness.integration.bot.pollOnce({ limit: 10 });
    expect(second.duplicates).toBe(1);
    expect(harness.links.linkCount()).toBe(1);
    expect(TELEGRAM_POLLING_INTERVAL_SECONDS).toBe(300);
  });

  test("records inbound and outbound history behind canonical user:manage", async () => {
    const harness = await createHarness();
    await bindChat(harness);
    const records = await harness.integration.history.list(
      harness.adminActor,
      { employeeId: "employee-a" },
    );
    expect(records.length).toBeGreaterThan(0);
    expect(records.some((record) => record.direction === "inbound")).toBe(
      true,
    );
    expect(records.some((record) => record.direction === "outbound")).toBe(
      true,
    );
    const viewer = adminActor({
      roles: ["viewer"],
      permissions: ["task:read"],
    });
    const error = await captureError(() =>
      harness.integration.history.list(viewer, {
        employeeId: "employee-a",
      }),
    );
    expect(
      isTelegramIntegrationError(
        error,
        "TELEGRAMINTEGRATION_POLICY_VIOLATION",
      ),
    ).toBe(true);
  });

  test("does not send to a chat that was never bound", async () => {
    const harness = await createHarness();
    const error = await captureError(() =>
      harness.integration.bot.sendMedia(harness.adminActor, {
        employeeId: "employee-b",
        locator: { attachmentId: "attachment-1" },
      }),
    );
    expect(
      isTelegramIntegrationError(
        error,
        "TELEGRAMINTEGRATION_NOT_FOUND",
      ),
    ).toBe(true);
  });
});
