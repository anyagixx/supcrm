// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Link Telegram chats, poll or receive bot events, handle approvals and send media and
//          notifications securely.
// SCOPE: Dump-derived Telegram integration for the confirmed active 1C behaviour:
//        CommonModules.Telegram_Сервер (РегламентныйОпросБотаНаНовыеСообщения /
//        ПрочитатьСообщенияПользователя / ОтправитьСообщениеПользователю /
//        ОтправитьМедиаПользователю / ОбработатьОтветПользователя / ПолучитьIDПользователя /
//        ЗаписатьИсториюСообщений / ЗаписатьИсториюОтветов), InformationRegister
//        Telegram_Пользователи (ID_Пользователя <-> Сотрудники | СотрудникиКлиента),
//        InformationRegister Telegram_ИсторияСообщений (ID_сообщения, Пользователь, Команда,
//        ВидСообщения, Сообщение), Enum Telegram_ТипыКоманд (Сообщение, Согласование, Файл),
//        Enum Telegram_ВидСообщения (Входящее, Исходящее), Catalog Telegram_КомандыСистемы
//        (predefined start / да / нет) and ScheduledJob TelegramПолучениеДанныхОтБота with a
//        300-second repeat period. The module owns (1) server-side one-time start-link token
//        issuing and validation, (2) exactly-once chat-to-employee binding and unbinding,
//        (3) update polling/webhook ingestion with update-id de-duplication, (4) canonical
//        command routing (start / да / нет only; unknown commands are rejected, never invented),
//        (5) approval callback routing through injected M-021/M-022 approval ports so the same
//        domain authorization and transition policy as the web UI applies, with a callback
//        idempotency ledger, (6) inbound/outbound history recording, (7) media delivery through
//        an injected M-044 attachment port (photo/document selection, object authorization left
//        to M-044), (8) the M-040 Telegram sender adapter with stable delivery keys, bounded
//        retries and bounded provider error codes, (9) a channel consumer entry point for M-040's
//        queued notifications, (10) a startup guard that refuses a configured bot token whose
//        SHA-256 matches the known compromised legacy dump value, (11) canonical M-003
//        13-permission authorization for actor-bearing operations, (12) typed errors and
//        marker-only, secret-free logging. All adapters are injected; in-memory fakes are
//        provided; no real network call is made by the module or its tests.
// DEPENDS: M-002 Clock/DatabaseLogger/IdGenerator/SYSTEM_CLOCK/UtcTimestamp conventions;
//          M-003 canonical internal roles and the 13-permission vocabulary are mirrored
//          structurally so no Node-only identity code enters the module graph; M-021/M-022
//          approval services arrive as structural ports (their real transition policy is used by
//          the composition adapter and exercised by tests); M-040 OutboxEmitter/TelegramSender
//          contract; M-044 FileDownloadService arrives as a structural media port. M-044 is an
//          implementation dependency of M-042 and must be reflected in the module index by the
//          controller (this module does not edit docs/indexes). Graph-index dependencies
//          M-003/M-021/M-022/M-040 are otherwise unchanged.
// LINKS: docs/modules/M-042.xml; docs/verification/V-M-042.xml; UC-015; ADR-1.
// END_MODULE_CONTRACT

// START_MODULE_MAP
// TelegramBotService -> update ingestion (polling/webhook), start-link binding, media sending.
// ChatLinkService -> issues one-time opaque start tokens, lists and unbinds chat links.
// ApprovalCommandHandler -> parses dump-format yes/no callbacks and applies them through injected approval ports.
// TelegramHistoryService -> update de-duplication, approval ledger, inbound/outbound history.
// TelegramIntegration -> composition root returning bot, links, approvals, history and notification sender/consumer.
// TelegramLinkRepository/TelegramHistoryRepository/TelegramDeliveryLedger -> async persistence ports.
// TelegramBotApiClient -> bot API port (sendMessage, sendMedia, answerCallbackQuery); provider errors carry bounded codes only.
// TelegramSecretResolver -> vault-only bot token resolver; the token is never stored or logged.
// TelegramUpdateSource -> polling/webhook update feed port (default polling cadence 300 s).
// TelegramEmployeeDirectoryPort/TelegramApprovalPort/TelegramMediaPort/TelegramNotificationDispatchPort -> injected domain adapters.
// createInMemoryTelegram* -> deterministic fakes for every port.
// assertTelegramBotTokenNotCompromised -> checksum guard against the compromised legacy dump token.
// END_MODULE_MAP

// START_CHANGE_SUMMARY
// 2026-11-28 | M-042 initial implementation. Dump evidence (read-only sup_conf_xml):
// - CommonModules/Telegram_Сервер/Ext/Module.bsl:
//   РегламентныйОпросБотаНаНовыеСообщения calls ПрочитатьСообщенияПользователя("SUP_Genzis_bot"),
//   which GETs /getUpdates, skips update_id values already present in Telegram_ИсторияСообщений,
//   routes message.text through ВернутьКомандуTelegram, handles callback_query.data split by "|"
//   into [command, ИмяДокумента, Номер] and handles /start by taking the last 36 characters of the
//   text as the employee UUID. ОбработатьОтветПользователя maps start -> register chat in
//   Telegram_Пользователи (ID_Пользователя = chat.id, Пользователь = Сотрудники ref), да/нет ->
//   Документы[ИмяДокумента].НайтиПоНомеру(Номер) then Согласовать(Объект, Истина|Ложь), and replies
//   "Неизвестная команда" for anything else. ОтправитьСообщениеПользователю sends
//   /sendMessage with Markdown and builds inline buttons callback_data "/"+НРег(short)+"|"+metadata+"|"+number.
//   ОтправитьМедиаПользователю sends /sendPhoto multipart for comment images; a Файл-тип command
//   path sends /sendDocument report.xlsx. ЗаписатьИсториюСообщений/Ответов persist period, message,
//   command, ВидСообщения and ID_сообщения.
// - InformationRegisters/Telegram_Пользователи.xml: dimensions ID_Пользователя (decimal) and
//   resource Пользователь typed Сотрудники OR СотрудникиКлиента; ИмяПользователяТелеграм (255)
//   records the chat first/last name. There is no "used" flag, so the dump re-binds on every start.
// - InformationRegisters/Telegram_ИсторияСообщений.xml: dimensions Период + ID_сообщения,
//   resources Команда (CatalogRef.Telegram_КомандыСистемы), Сообщение (unbounded string),
//   Пользователь, ВидСообщения (Входящее/Исходящее).
// - Enums/Telegram_ТипыКоманд.xml holds exactly Сообщение, Согласование, Файл. The catalog dump
//   contains no predefined items, but code references only start, да and нет; no other command is
//   invented. The Файл command type and the report export (ОтправитьФайл) have no caller and are
//   deferred; Сообщение is the default type for start/service messages and unknown text.
// - ScheduledJobs/TelegramПолучениеДанныхОтБота.xml: Use=true, method
//   CommonModule.Telegram_Сервер.РегламентныйОпросБотаНаНовыеСообщения, Schedule
//   RepeatPeriodInDay=300 (seconds), all days. This is the confirmed polling cadence; webhook mode is
//   supported only through the injected update-source port and is deferred at composition.
// - Catalogs/Сотрудники and СотрудникиКлиента forms build
//   "https://t.me/SUP_Genzis_bot?start=" + ref.UniqueIdentifier(); the employee form emails the link on
//   demand and the client-employee form shows it under role checks. There is no Constants object for
//   the token or start link: the token is hard-coded in
//   ПолучитьНастройкиTelegram (the commented-out Telegram_Настройки register proves the intended
//   per-bot storage was never activated).
// - SECURITY: the hard-coded token is treated as compromised and is never copied into this module,
//   test fixtures, logs or docs. The file is read only through a redaction/checksum pipeline; the
//   constant below is its SHA-256 digest. Startup refuses that digest and requires rotation through
//   the injected vault resolver. The dump's raw employee UUID start payload is replaced by a
//   server-issued one-time UUID token with a bounded TTL, tenant and employee-kind binding; this is
//   the approved security hardening of the same UX (link still arrives as ?start=<uuid>).
// - Contract refinement under the approved implementation policy: the documented
//   TELEGRAMINTEGRATION_INVALID_INPUT and TELEGRAMINTEGRATION_POLICY_VIOLATION codes are kept and the
//   following actionable codes were added: NOT_FOUND, TOKEN_INVALID, TOKEN_EXPIRED, TOKEN_REPLAYED,
//   TOKEN_FOREIGN, CHAT_CONFLICT, EMPLOYEE_CONFLICT, IDENTITY_UNAVAILABLE, CHAT_UNLINKED,
//   UNKNOWN_COMMAND, INVALID_COMMAND, INVALID_CALLBACK, APPROVAL_DENIED, ATTACHMENT_FORBIDDEN,
//   PROVIDER_ERROR, COMPROMISED_TOKEN, TRANSACTION_FAILED.
// - Deferred (documented, not silently implemented): webhook registration/secret-token validation
//   (only the port exists; polling is the confirmed default), the unreferenced Файл command and
//   report export, Telegram stickers (the dump's two sticker ids are cosmetic), approval-prompt
//   delivery (the dump helper ВернутьСтруктуруСогласования iterates its own empty structure, is
//   never called and cannot run; the dump-compatible keyboard builder is exposed for composition),
//   the commented-out multi-bot Telegram_Настройки register, group chats (the dump stores private
//   chat.id only), durable/persistent offset and delivery-ledger adapters (PostgreSQL composition),
//   scheduler wiring (M-055), real Bot API HTTP transport and real vault client (composition), and a
//   channel-scoped M-040 queue listing (the public M-040 dispatcher is channel-agnostic; the
//   composition wires the email sender separately). The M-021/M-022 adapters also need a
//   display-number lookup export; resolution by number is an injected port method here.
// - Implementation evidence: Bun tests in apps/api/src/integrations/telegram/index.test.ts,
//   strict workspace typecheck and canonical mygrace verify.
// END_CHANGE_SUMMARY

import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import {
  SYSTEM_CLOCK,
  toUtcTimestamp,
  type Clock,
  type DatabaseLogger,
  type IdGenerator,
  type UtcTimestamp,
} from "@sup/data/foundation";
import {
  NotificationChannelError,
  type NotificationDispatchResult,
  type NotificationTelegramDeliveryRequest,
  type NotificationTelegramSender,
} from "@sup/domain/notifications";

// ---------------------------------------------------------------------------
// Typed errors (bounded codes only; never provider text, chat ids or payloads)
// ---------------------------------------------------------------------------

export const TELEGRAM_INTEGRATION_ERROR_CODES = Object.freeze([
  "TELEGRAMINTEGRATION_INVALID_INPUT",
  "TELEGRAMINTEGRATION_POLICY_VIOLATION",
  "TELEGRAMINTEGRATION_NOT_FOUND",
  "TELEGRAMINTEGRATION_TOKEN_INVALID",
  "TELEGRAMINTEGRATION_TOKEN_EXPIRED",
  "TELEGRAMINTEGRATION_TOKEN_REPLAYED",
  "TELEGRAMINTEGRATION_TOKEN_FOREIGN",
  "TELEGRAMINTEGRATION_CHAT_CONFLICT",
  "TELEGRAMINTEGRATION_EMPLOYEE_CONFLICT",
  "TELEGRAMINTEGRATION_IDENTITY_UNAVAILABLE",
  "TELEGRAMINTEGRATION_CHAT_UNLINKED",
  "TELEGRAMINTEGRATION_UNKNOWN_COMMAND",
  "TELEGRAMINTEGRATION_INVALID_COMMAND",
  "TELEGRAMINTEGRATION_INVALID_CALLBACK",
  "TELEGRAMINTEGRATION_APPROVAL_DENIED",
  "TELEGRAMINTEGRATION_ATTACHMENT_FORBIDDEN",
  "TELEGRAMINTEGRATION_PROVIDER_ERROR",
  "TELEGRAMINTEGRATION_COMPROMISED_TOKEN",
  "TELEGRAMINTEGRATION_TRANSACTION_FAILED",
] as const);

export type TelegramIntegrationErrorCode =
  (typeof TELEGRAM_INTEGRATION_ERROR_CODES)[number];

export interface TelegramIntegrationErrorOptions {
  readonly field?: string;
  readonly reason?: string;
  readonly providerCode?: TelegramProviderErrorCode;
  readonly cause?: unknown;
}

export class TelegramIntegrationError extends Error {
  readonly code: TelegramIntegrationErrorCode;
  readonly field: string | null;
  readonly reason: string | null;
  readonly providerCode: TelegramProviderErrorCode | null;
  override readonly cause: unknown;

  constructor(
    code: TelegramIntegrationErrorCode,
    message: string,
    options: TelegramIntegrationErrorOptions = {},
  ) {
    super(message);
    this.name = new.target.name;
    this.code = code;
    this.field = options.field ?? null;
    this.reason = options.reason ?? null;
    this.providerCode = options.providerCode ?? null;
    this.cause = options.cause;
  }
}

export function isTelegramIntegrationError(
  value: unknown,
  code?: TelegramIntegrationErrorCode,
): value is TelegramIntegrationError {
  return (
    value instanceof TelegramIntegrationError &&
    (code === undefined || value.code === code)
  );
}

// ---------------------------------------------------------------------------
// Confirmed dump vocabulary
// ---------------------------------------------------------------------------

/** Exact mirror of Enum.Telegram_ТипыКоманд (three values, never extended by code). */
export const TELEGRAM_COMMAND_TYPES = Object.freeze([
  "Сообщение",
  "Согласование",
  "Файл",
] as const);
export type TelegramCommandType = (typeof TELEGRAM_COMMAND_TYPES)[number];

/** Exact mirror of Enum.Telegram_ВидСообщения. */
export const TELEGRAM_MESSAGE_KINDS = Object.freeze([
  "Входящее",
  "Исходящее",
] as const);
export type TelegramMessageKind = (typeof TELEGRAM_MESSAGE_KINDS)[number];

/** Direction used by the history record; maps one-to-one to Telegram_ВидСообщения. */
export type TelegramHistoryDirection = "inbound" | "outbound";

/** Dump catalogs that can own a Telegram chat: Сотрудники and СотрудникиКлиента. */
export const TELEGRAM_EMPLOYEE_KINDS = Object.freeze([
  "employee",
  "client-employee",
] as const);
export type TelegramEmployeeKind = (typeof TELEGRAM_EMPLOYEE_KINDS)[number];

/**
 * Confirmed command names only: start, да (approve) and нет (reject). The catalog's predefined
 * items are absent from the dump, but these three are the only names referenced by
 * ВернутьКомандуTelegram / ОбработатьОтветПользователя. No command is invented.
 */
export const TELEGRAM_COMMAND_NAMES = Object.freeze([
  "start",
  "да",
  "нет",
] as const);
export type TelegramCommandName = (typeof TELEGRAM_COMMAND_NAMES)[number];

export interface TelegramCommandDefinition {
  readonly name: TelegramCommandName;
  readonly label: string;
  readonly type: TelegramCommandType;
  /** true when the command must arrive as an inline approval callback with document context. */
  readonly requiresCallbackContext: boolean;
}

export const TELEGRAM_COMMANDS: Readonly<
  Record<TelegramCommandName, TelegramCommandDefinition>
> = Object.freeze({
  start: Object.freeze({
    name: "start",
    label: "start",
    type: "Сообщение",
    requiresCallbackContext: false,
  }),
  да: Object.freeze({
    name: "да",
    label: "да",
    type: "Согласование",
    requiresCallbackContext: true,
  }),
  нет: Object.freeze({
    name: "нет",
    label: "нет",
    type: "Согласование",
    requiresCallbackContext: true,
  }),
});

/** Approval documents referenced by ИмяДокумента in the dump: Document.Задание / Document.Задача. */
export const TELEGRAM_APPROVAL_DOCUMENT_NAMES = Object.freeze({
  rfc: "Задание",
  task: "Задача",
} as const);
export type TelegramApprovalDocumentKind =
  keyof typeof TELEGRAM_APPROVAL_DOCUMENT_NAMES;

export const TELEGRAM_APPROVAL_DECISIONS = Object.freeze([
  "approve",
  "reject",
] as const);
export type TelegramApprovalDecision =
  (typeof TELEGRAM_APPROVAL_DECISIONS)[number];

/** Canonical M-003 permission vocabulary, mirrored (never extended). */
export const TELEGRAM_CANONICAL_PERMISSIONS = Object.freeze([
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
export type TelegramPermission =
  (typeof TELEGRAM_CANONICAL_PERMISSIONS)[number];

export const TELEGRAM_PROVIDER_ERROR_CODES = Object.freeze([
  "TELEGRAM_RATE_LIMITED",
  "TELEGRAM_BLOCKED_BY_USER",
  "TELEGRAM_CHAT_NOT_FOUND",
  "TELEGRAM_UNAUTHORIZED",
  "TELEGRAM_BAD_REQUEST",
  "TELEGRAM_PROVIDER_UNAVAILABLE",
  "TELEGRAM_UNKNOWN_ERROR",
  "TELEGRAM_CHAT_INVALID",
  "TELEGRAM_CHAT_UNLINKED",
] as const);
export type TelegramProviderErrorCode =
  (typeof TELEGRAM_PROVIDER_ERROR_CODES)[number];

export const TELEGRAM_APPROVAL_FAILURE_CODES = Object.freeze([
  "POLICY_VIOLATION",
  "NOT_FOUND",
  "VERSION_CONFLICT",
  "INVALID_TRANSITION",
] as const);
export type TelegramApprovalFailureCode =
  (typeof TELEGRAM_APPROVAL_FAILURE_CODES)[number];

// ---------------------------------------------------------------------------
// Limits, cadence and log markers
// ---------------------------------------------------------------------------

/** ScheduledJob TelegramПолучениеДанныхОтБота: RepeatPeriodInDay=300 seconds. */
export const TELEGRAM_POLLING_INTERVAL_SECONDS = 300;

export const DEFAULT_START_TOKEN_TTL_MINUTES = 15;
export const MAX_START_TOKEN_TTL_MINUTES = 24 * 60;
export const MAX_TELEGRAM_MESSAGE_CHARS = 4096;
export const MAX_TELEGRAM_PHOTO_BYTES = 10 * 1024 * 1024;
export const MAX_TELEGRAM_DOCUMENT_BYTES = 50 * 1024 * 1024;
export const MAX_TELEGRAM_CAPTION_CHARS = 1024;
export const DEFAULT_NOTIFICATION_MAX_ATTEMPTS = 3;
export const MAX_NOTIFICATION_MAX_ATTEMPTS = 5;

/**
 * SHA-256 of the bot token hard-coded in CommonModules/Telegram_Сервер/Ext/Module.bsl.
 * The value itself is compromised and MUST NOT be reproduced; only this digest is kept so the
 * startup guard can refuse the legacy value. Rotate the bot token before enabling the integration.
 */
export const COMPROMISED_LEGACY_TELEGRAM_BOT_TOKEN_SHA256 =
  "7e1bfe78383523f7606f8f642350eb9609df9ecdc6bc6f44a38c58a3ef4f878a";

export const TELEGRAM_LOG_MARKERS = Object.freeze({
  linkChat: "[TelegramIntegration][ChatLinkService][BLOCK_LINK_CHAT]",
  issueToken: "[TelegramIntegration][ChatLinkService][BLOCK_ISSUE_TOKEN]",
  unbindChat: "[TelegramIntegration][ChatLinkService][BLOCK_UNBIND_CHAT]",
  applyApproval:
    "[TelegramIntegration][ApprovalCommandHandler][BLOCK_APPLY_APPROVAL]",
  replayApproval:
    "[TelegramIntegration][ApprovalCommandHandler][BLOCK_REPLAY_APPROVAL]",
  sendNotification:
    "[TelegramIntegration][NotificationSender][BLOCK_SEND_NOTIFICATION]",
  dispatchQueue:
    "[TelegramIntegration][NotificationConsumer][BLOCK_DISPATCH_QUEUE]",
  sendMedia: "[TelegramIntegration][TelegramBotService][BLOCK_SEND_MEDIA]",
  pollUpdates: "[TelegramIntegration][TelegramBotService][BLOCK_POLL_UPDATES]",
  recordHistory:
    "[TelegramIntegration][TelegramHistoryService][BLOCK_RECORD_HISTORY]",
  tokenGuard: "[TelegramIntegration][BotCredentials][BLOCK_TOKEN_GUARD]",
});

// ---------------------------------------------------------------------------
// DTOs / shared contracts
// ---------------------------------------------------------------------------

export interface TelegramActor {
  readonly id: string;
  readonly kind: "internal" | "client";
  /** Internal users carry the tenant id; client users carry their counterparty id. */
  readonly employerId: string;
  readonly roles: readonly string[];
  readonly permissions: readonly TelegramPermission[];
  readonly employeeId?: string | null;
}

export interface TelegramStartTokenIssueInput {
  readonly employeeId: string;
  readonly employeeKind?: TelegramEmployeeKind;
  /** Defaults to the configured TTL; bounded by MAX_START_TOKEN_TTL_MINUTES. */
  readonly ttlMinutes?: number;
}

export interface TelegramStartLink {
  readonly token: string;
  readonly url: string;
  readonly tenantId: string;
  readonly employeeId: string;
  readonly employeeKind: TelegramEmployeeKind;
  readonly issuedAt: UtcTimestamp;
  readonly expiresAt: UtcTimestamp;
}

export interface TelegramStartTokenRecord {
  readonly tokenHash: string;
  readonly tenantId: string;
  readonly employeeId: string;
  readonly employeeKind: TelegramEmployeeKind;
  readonly issuedByActorId: string;
  readonly issuedAt: UtcTimestamp;
  readonly expiresAt: UtcTimestamp;
  readonly usedAt: UtcTimestamp | null;
  readonly usedChatId: string | null;
}

export interface TelegramChatLink {
  readonly chatId: string;
  readonly tenantId: string;
  readonly employeeId: string;
  readonly employeeKind: TelegramEmployeeKind;
  readonly telegramDisplayName: string | null;
  readonly boundByActorId: string | null;
  readonly boundAt: UtcTimestamp;
}

export interface TelegramChatLinkView {
  readonly chatId: string;
  readonly tenantId: string;
  readonly employeeId: string;
  readonly employeeKind: TelegramEmployeeKind;
  readonly telegramDisplayName: string | null;
  readonly boundAt: UtcTimestamp;
}

export interface TelegramBindChatInput {
  readonly tokenHash: string;
  readonly tenantId: string;
  readonly employeeId: string;
  readonly employeeKind: TelegramEmployeeKind;
  readonly chatId: string;
  readonly telegramDisplayName: string | null;
  readonly boundAt: UtcTimestamp;
}

export type TelegramBindOutcome =
  | { readonly status: "linked"; readonly link: TelegramChatLink }
  | { readonly status: "token-missing" }
  | { readonly status: "token-consumed" }
  | {
      readonly status: "chat-conflict";
      readonly link: TelegramChatLink;
    }
  | {
      readonly status: "employee-conflict";
      readonly link: TelegramChatLink;
    };

/** Persistence port for start tokens and chat links; production must bind atomically. */
export interface TelegramLinkRepository {
  readonly createStartToken: (
    record: TelegramStartTokenRecord,
  ) => Promise<void>;
  readonly findStartToken: (
    tokenHash: string,
  ) => Promise<TelegramStartTokenRecord | null>;
  /** Atomically validates the unused token and inserts the link without a partial bind. */
  readonly bindChat: (
    input: TelegramBindChatInput,
  ) => Promise<TelegramBindOutcome>;
  readonly findLinkByChatId: (
    chatId: string,
  ) => Promise<TelegramChatLink | null>;
  readonly findLinkByEmployee: (input: {
    readonly tenantId: string;
    readonly employeeId: string;
    readonly employeeKind: TelegramEmployeeKind;
  }) => Promise<TelegramChatLink | null>;
  readonly deleteLink: (input: {
    readonly tenantId: string;
    readonly employeeId: string;
    readonly employeeKind: TelegramEmployeeKind;
  }) => Promise<boolean>;
}

export interface TelegramEmployeeRef {
  readonly employeeId: string;
  readonly tenantId: string;
  readonly employeeKind: TelegramEmployeeKind;
  readonly active: boolean;
  readonly userRef: string | null;
  readonly displayName: string | null;
}

/** Trusted internal employee lookup (M-011 composition adapter). */
export interface TelegramEmployeeDirectoryPort {
  readonly resolveEmployee: (input: {
    readonly tenantId: string;
    readonly employeeId: string;
    readonly employeeKind: TelegramEmployeeKind;
  }) => Promise<TelegramEmployeeRef | null>;
}

export interface TelegramHistoryRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly employeeId: string | null;
  readonly direction: TelegramHistoryDirection;
  readonly updateId: string | null;
  readonly providerMessageId: string | null;
  readonly command: TelegramCommandName | null;
  readonly commandType: TelegramCommandType;
  readonly messageText: string;
  readonly createdAt: UtcTimestamp;
}

export interface TelegramApprovalLedgerRecord {
  readonly callbackId: string;
  readonly tenantId: string;
  readonly employeeId: string;
  readonly documentKind: TelegramApprovalDocumentKind;
  readonly documentId: string;
  readonly decision: TelegramApprovalDecision;
  readonly status: string;
  readonly recordedAt: UtcTimestamp;
}

export interface TelegramHistoryRepository {
  readonly hasUpdate: (updateId: string) => Promise<boolean>;
  /** Returns false when an inbound update id was already recorded (dedupe conflict). */
  readonly append: (record: TelegramHistoryRecord) => Promise<boolean>;
  readonly findApproval: (
    callbackId: string,
  ) => Promise<TelegramApprovalLedgerRecord | null>;
  readonly recordApproval: (
    record: TelegramApprovalLedgerRecord,
  ) => Promise<void>;
  readonly listByEmployee: (input: {
    readonly tenantId: string;
    readonly employeeId: string;
    readonly limit: number;
  }) => Promise<readonly TelegramHistoryRecord[]>;
}

export interface TelegramDeliveryRecord {
  readonly deliveryKey: string;
  readonly notificationId: string;
  readonly chatId: string;
  readonly providerMessageId: string;
  readonly deliveredAt: UtcTimestamp;
}

/** Durable idempotency ledger for outbound notifications (stable M-040 delivery keys). */
export interface TelegramDeliveryLedger {
  readonly findDelivered: (
    deliveryKey: string,
  ) => Promise<TelegramDeliveryRecord | null>;
  readonly markDelivered: (record: TelegramDeliveryRecord) => Promise<void>;
}

export interface TelegramInlineButton {
  readonly text: string;
  readonly callbackData: string;
}

export interface TelegramOutboundMedia {
  readonly kind: "photo" | "document";
  readonly filename: string;
  readonly contentType: string;
  readonly bytes: Uint8Array;
  readonly caption: string | null;
}

export interface TelegramSendMessageInput {
  readonly chatId: string;
  readonly text: string;
  readonly parseMode?: "Markdown" | "HTML" | null;
  readonly inlineKeyboard?: readonly (readonly TelegramInlineButton[])[] | null;
}

export interface TelegramSendMediaInput {
  readonly chatId: string;
  readonly media: TelegramOutboundMedia;
}

export interface TelegramAnswerCallbackInput {
  readonly callbackQueryId: string;
  readonly text?: string | null;
  readonly showAlert?: boolean;
}

export interface TelegramSentMessage {
  readonly messageId: string;
}

/** Bot API port. Implementations must never include raw provider text in errors. */
export interface TelegramBotApiClient {
  readonly sendMessage: (
    input: TelegramSendMessageInput,
  ) => Promise<TelegramSentMessage>;
  readonly sendMedia: (
    input: TelegramSendMediaInput,
  ) => Promise<TelegramSentMessage>;
  readonly answerCallbackQuery: (
    input: TelegramAnswerCallbackInput,
  ) => Promise<void>;
}

/** Bounded provider failure; the message intentionally carries no provider payload. */
export class TelegramBotApiError extends Error {
  readonly code: TelegramProviderErrorCode;
  readonly retryable: boolean;
  readonly retryAfterMs: number | null;

  constructor(
    code: TelegramProviderErrorCode,
    options: {
      readonly retryable?: boolean;
      readonly retryAfterMs?: number | null;
    } = {},
  ) {
    super("Telegram provider request failed.");
    this.name = new.target.name;
    this.code = code;
    this.retryable = options.retryable ?? false;
    this.retryAfterMs = options.retryAfterMs ?? null;
  }
}

export function isTelegramBotApiError(
  value: unknown,
): value is TelegramBotApiError {
  return value instanceof TelegramBotApiError;
}

export interface TelegramSecretVaultReference {
  readonly vault: "vault";
  readonly path: string;
}

/** Vault-only secret resolution. The resolved token is never stored on a service object. */
export interface TelegramSecretResolver {
  readonly resolveBotToken: (
    reference: TelegramSecretVaultReference,
  ) => Promise<string>;
}

export interface TelegramInlineKeyboardInput {
  readonly decision: TelegramApprovalDecision;
  readonly documentKind: TelegramApprovalDocumentKind;
  readonly displayNumber: string;
}

export interface TelegramApprovalCallback {
  readonly command: "да" | "нет";
  readonly decision: TelegramApprovalDecision;
  readonly documentKind: TelegramApprovalDocumentKind;
  readonly displayNumber: string;
}

export interface TelegramApprovalDocument {
  readonly kind: TelegramApprovalDocumentKind;
  readonly documentId: string;
  readonly displayNumber: string;
  readonly version: bigint;
  readonly status: string;
}

export interface TelegramApprovalActor {
  /** Authoritative M-003 actor id; never a chat id or a login. */
  readonly actorId: string;
  readonly kind: "internal" | "client";
  readonly tenantId: string;
  readonly employeeId: string;
}

export interface TelegramApprovalDecisionInput {
  readonly actor: TelegramApprovalActor;
  readonly document: TelegramApprovalDocument;
  readonly decision: TelegramApprovalDecision;
  readonly callbackId: string;
}

export interface TelegramApprovalDecisionResult {
  readonly applied: boolean;
  readonly status: string;
}

/** Thrown by the injected M-021/M-022 adapter; M-042 only maps the bounded code. */
export class TelegramApprovalError extends Error {
  readonly code: TelegramApprovalFailureCode;

  constructor(code: TelegramApprovalFailureCode) {
    super("Telegram approval was refused.");
    this.name = new.target.name;
    this.code = code;
  }
}

export function isTelegramApprovalError(
  value: unknown,
): value is TelegramApprovalError {
  return value instanceof TelegramApprovalError;
}

/**
 * Approval port. The composition adapter composes M-021 RfcService.changeStatus and
 * M-022 TaskService.changeStatus, so the same authorization and transition policy as the web UI
 * applies; this module never re-implements a transition.
 */
export interface TelegramApprovalPort {
  readonly resolveDocument: (input: {
    readonly tenantId: string;
    readonly documentKind: TelegramApprovalDocumentKind;
    readonly displayNumber: string;
  }) => Promise<TelegramApprovalDocument | null>;
  readonly applyDecision: (
    input: TelegramApprovalDecisionInput,
  ) => Promise<TelegramApprovalDecisionResult>;
}

export type TelegramAttachmentLocator =
  | { readonly attachmentId: string }
  | { readonly uuid: string };

export interface TelegramDownloadedMedia {
  readonly bytes: Uint8Array;
  readonly filename: string;
  readonly contentType: string;
  readonly sizeBytes: number;
  readonly checksumSha256: string;
}

/** M-044 FileDownloadService is structurally assignable to this port. */
export interface TelegramMediaPort {
  readonly download: (
    actor: TelegramActor,
    locator: TelegramAttachmentLocator,
  ) => Promise<TelegramDownloadedMedia>;
}

export interface TelegramSendMediaCommand {
  readonly employeeId: string;
  readonly employeeKind?: TelegramEmployeeKind;
  readonly locator: TelegramAttachmentLocator;
  readonly caption?: string | null;
}

export interface TelegramMediaSendResult {
  readonly messageId: string;
  readonly kind: "photo" | "document";
}

export interface TelegramUpdateBatch {
  readonly updates: readonly unknown[];
  readonly nextOffset: string | null;
}

/** Polling or webhook update feed. Webhook mode is only honoured by composition. */
export interface TelegramUpdateSource {
  readonly mode: "polling" | "webhook";
  readonly fetchUpdates: (input: {
    readonly limit: number;
    readonly offset: string | null;
  }) => Promise<TelegramUpdateBatch>;
}

export interface TelegramNotificationDispatchPort {
  readonly dispatchDue: (input?: {
    readonly at?: Date;
    readonly limit?: number;
  }) => Promise<NotificationDispatchResult>;
}

export interface TelegramUpdateResult {
  readonly updateId: string;
  readonly duplicate: boolean;
  readonly outcome:
    | "chat-linked"
    | "approval-approved"
    | "approval-rejected"
    | "approval-replayed"
    | "rejected"
    | "ignored";
  readonly errorCode: TelegramIntegrationErrorCode | null;
}

export interface TelegramPollingResult {
  readonly fetched: number;
  readonly processed: number;
  readonly duplicates: number;
  readonly rejected: number;
  readonly nextOffset: string | null;
}

export interface TelegramBotProfile {
  readonly tenantId: string;
  readonly botUsername: string;
  readonly startLinkBaseUrl: string;
  readonly employeeKinds: readonly TelegramEmployeeKind[];
  /** Polling is the confirmed default; webhook needs explicit composition approval. */
  readonly updateMode: "polling" | "webhook";
}

export interface TelegramBotService {
  readonly processUpdate: (update: unknown) => Promise<TelegramUpdateResult>;
  readonly pollOnce: (input?: {
    readonly limit?: number;
  }) => Promise<TelegramPollingResult>;
  readonly sendMedia: (
    actor: unknown,
    input: unknown,
  ) => Promise<TelegramMediaSendResult>;
}

export interface ChatLinkService {
  readonly issueStartToken: (
    actor: unknown,
    input: unknown,
  ) => Promise<TelegramStartLink>;
  readonly unbind: (
    actor: unknown,
    input: unknown,
  ) => Promise<{ readonly unlinked: boolean }>;
  readonly getLink: (
    actor: unknown,
    input: unknown,
  ) => Promise<TelegramChatLinkView | null>;
}

export interface TelegramHistoryService {
  readonly hasProcessedUpdate: (updateId: string) => Promise<boolean>;
  readonly recordInbound: (
    input: Omit<TelegramHistoryRecord, "id" | "createdAt" | "direction">,
  ) => Promise<boolean>;
  readonly recordOutbound: (
    input: Omit<TelegramHistoryRecord, "id" | "createdAt" | "direction">,
  ) => Promise<void>;
  readonly findApproval: (
    callbackId: string,
  ) => Promise<TelegramApprovalLedgerRecord | null>;
  readonly recordApproval: (
    input: Omit<TelegramApprovalLedgerRecord, "recordedAt">,
  ) => Promise<void>;
  readonly list: (
    actor: unknown,
    input: unknown,
  ) => Promise<readonly TelegramHistoryRecord[]>;
}

export interface ApprovalCommandHandler {
  /** Trusted update-source entry point: derives the chat only from the Telegram update. */
  readonly handleCallback: (update: unknown) => Promise<TelegramUpdateResult>;
}

export interface TelegramNotificationConsumer {
  readonly sender: NotificationTelegramSender;
  readonly dispatchQueued: (input?: {
    readonly at?: Date;
    readonly limit?: number;
  }) => Promise<NotificationDispatchResult>;
}

export interface TelegramIntegration {
  readonly bot: TelegramBotService;
  readonly links: ChatLinkService;
  readonly approvals: ApprovalCommandHandler;
  readonly history: TelegramHistoryService;
  readonly notifications: TelegramNotificationConsumer;
}

// ---------------------------------------------------------------------------
// Validation helpers (inputs are untrusted at the HTTP/bot boundary)
// ---------------------------------------------------------------------------

const TELEGRAM_PERMISSION_SET: ReadonlySet<string> = new Set(
  TELEGRAM_CANONICAL_PERMISSIONS,
);
const TELEGRAM_EMPLOYEE_KIND_SET: ReadonlySet<string> = new Set(
  TELEGRAM_EMPLOYEE_KINDS,
);
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CHAT_ID_PATTERN = /^-?[0-9]{1,20}$/;
const UPDATE_ID_PATTERN = /^[0-9]{1,20}$/;
const BOT_USERNAME_PATTERN = /^[A-Za-z][A-Za-z0-9_]{4,31}$/;
const BOT_TOKEN_PATTERN = /^[0-9]{6,12}:[A-Za-z0-9_-]{30,64}$/;
const UNSAFE_CONTROL_PATTERN = /[\u0000-\u0008\u000B\u000C\u000E-\u001F]/;

function fail(
  code: TelegramIntegrationErrorCode,
  message: string,
  options: TelegramIntegrationErrorOptions = {},
): never {
  throw new TelegramIntegrationError(code, message, options);
}

function failInvalid(field: string, requirement: string): never {
  fail(
    "TELEGRAMINTEGRATION_INVALID_INPUT",
    `${field} ${requirement}`,
    { field },
  );
}

function failPolicy(field: string, reason: string): never {
  fail(
    "TELEGRAMINTEGRATION_POLICY_VIOLATION",
    "The actor is not permitted to perform this Telegram operation.",
    { field, reason },
  );
}

function requireRecord(
  value: unknown,
  field: string,
): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    failInvalid(field, "must be an object.");
  }
  return value as Record<string, unknown>;
}

function requireBoundedString(
  value: unknown,
  field: string,
  maxLength: number,
  allowEmpty = false,
): string {
  if (typeof value !== "string") {
    failInvalid(field, "must be a string.");
  }
  if (value.length > maxLength) {
    failInvalid(field, "is too long.");
  }
  if (!allowEmpty && value.length === 0) {
    failInvalid(field, "must not be empty.");
  }
  if (UNSAFE_CONTROL_PATTERN.test(value)) {
    failInvalid(field, "must not contain control characters.");
  }
  return value;
}

function optionalBoundedString(
  value: unknown,
  field: string,
  maxLength: number,
): string | null {
  if (value === undefined || value === null) {
    return null;
  }
  return requireBoundedString(value, field, maxLength, true);
}

function requireStringArray(
  value: unknown,
  field: string,
  maxLength: number,
): readonly string[] {
  if (!Array.isArray(value)) {
    failInvalid(field, "must be an array.");
  }
  if (value.length > maxLength) {
    failInvalid(field, "has too many entries.");
  }
  return Object.freeze(
    value.map((entry, index) =>
      requireBoundedString(entry, `${field}[${index}]`, 128),
    ),
  );
}

function requireInteger(
  value: unknown,
  field: string,
  min: number,
  max: number,
): number {
  if (typeof value !== "number" || !Number.isInteger(value)) {
    failInvalid(field, "must be an integer.");
  }
  if (value < min || value > max) {
    failInvalid(field, `must be between ${min} and ${max}.`);
  }
  return value;
}

function requireNumericId(value: unknown, field: string): string {
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value)) {
      failInvalid(field, "must be a safe integer.");
    }
    return String(value);
  }
  return requireBoundedString(value, field, 20);
}

function requireChatId(value: unknown, field: string): string {
  const chatId = requireNumericId(value, field);
  if (!CHAT_ID_PATTERN.test(chatId)) {
    failInvalid(field, "must be a Telegram numeric chat id.");
  }
  return chatId;
}

function requireUpdateId(value: unknown, field: string): string {
  const updateId = requireNumericId(value, field);
  if (!UPDATE_ID_PATTERN.test(updateId)) {
    failInvalid(field, "must be a Telegram numeric update id.");
  }
  return updateId;
}

function requireTelegramActor(value: unknown): TelegramActor {
  const record = requireRecord(value, "actor");
  const kind = record["kind"];
  if (kind !== "internal" && kind !== "client") {
    failInvalid("actor.kind", "must be internal or client.");
  }
  const rawPermissions = record["permissions"];
  if (!Array.isArray(rawPermissions)) {
    failInvalid("actor.permissions", "must be an array.");
  }
  const permissions: TelegramPermission[] = [];
  for (const entry of rawPermissions) {
    if (typeof entry !== "string" || !TELEGRAM_PERMISSION_SET.has(entry)) {
      failPolicy("actor.permissions", "non-canonical-permission");
    }
    if (!permissions.includes(entry as TelegramPermission)) {
      permissions.push(entry as TelegramPermission);
    }
  }
  return Object.freeze({
    id: requireBoundedString(record["id"], "actor.id", 128),
    kind,
    employerId: requireBoundedString(
      record["employerId"],
      "actor.employerId",
      128,
    ),
    roles: requireStringArray(record["roles"], "actor.roles", 64),
    permissions: Object.freeze(permissions),
    employeeId:
      record["employeeId"] === undefined
        ? null
        : optionalBoundedString(record["employeeId"], "actor.employeeId", 128),
  });
}

function requirePermission(
  actor: TelegramActor,
  permission: TelegramPermission,
): void {
  if (!actor.permissions.includes(permission)) {
    failPolicy("actor.permissions", "missing-permission");
  }
}

function requireEmployeeKind(value: unknown, field: string): TelegramEmployeeKind {
  if (typeof value !== "string" || !TELEGRAM_EMPLOYEE_KIND_SET.has(value)) {
    failInvalid(field, "must be employee or client-employee.");
  }
  return value as TelegramEmployeeKind;
}

function nowTimestamp(clock: Clock): UtcTimestamp {
  return toUtcTimestamp(clock.now());
}

function logSafely(
  logger: DatabaseLogger,
  level: "info" | "warn" | "error",
  message: string,
): void {
  try {
    logger[level]?.(message);
  } catch {
    // Logging must never change integration state or expose an injected error.
  }
}

function sha256Hex(value: string | Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}

function constantTimeEqualHex(left: string, right: string): boolean {
  if (left.length !== right.length) {
    return false;
  }
  const leftBytes = Buffer.from(left, "utf8");
  const rightBytes = Buffer.from(right, "utf8");
  if (leftBytes.length !== rightBytes.length) {
    return false;
  }
  return timingSafeEqual(leftBytes, rightBytes);
}

// ---------------------------------------------------------------------------
// Bot token startup guard
// ---------------------------------------------------------------------------

// START_CONTRACT: assertTelegramBotTokenNotCompromised
// INPUTS: A configured token and an optional known-compromised SHA-256 digest.
// OUTPUTS: Nothing; throws TELEGRAMINTEGRATION_COMPROMISED_TOKEN on a match.
// ERRORS: Bounded error only; neither value appears in the message or logs.
// END_CONTRACT: assertTelegramBotTokenNotCompromised
export function assertTelegramBotTokenNotCompromised(
  token: string,
  knownCompromisedTokenSha256: string = COMPROMISED_LEGACY_TELEGRAM_BOT_TOKEN_SHA256,
): void {
  if (typeof token !== "string" || token.length === 0) {
    failInvalid("botToken", "must be a non-empty vault value.");
  }
  const digest = sha256Hex(token);
  if (constantTimeEqualHex(digest, knownCompromisedTokenSha256)) {
    fail(
      "TELEGRAMINTEGRATION_COMPROMISED_TOKEN",
      "The configured Telegram bot token matches a known compromised legacy value. Rotate the bot token, store the replacement in the server-side vault and restart.",
      { field: "botToken" },
    );
  }
}

// START_CONTRACT: validateTelegramBotToken
// INPUTS: The resolved vault token.
// OUTPUTS: Nothing when the token has the Telegram bot shape.
// ERRORS: TELEGRAMINTEGRATION_INVALID_INPUT for an empty, oversized or malformed token.
// END_CONTRACT: validateTelegramBotToken
export function validateTelegramBotToken(token: string): void {
  if (
    typeof token !== "string" ||
    token.length > 256 ||
    !BOT_TOKEN_PATTERN.test(token)
  ) {
    failInvalid("botToken", "is not a valid vault-resolved Telegram bot token.");
  }
}

// ---------------------------------------------------------------------------
// Approval callback helpers (dump format "/<да|нет>|<ИмяДокумента>|<Номер>")
// ---------------------------------------------------------------------------

function documentKindForName(
  name: string,
): TelegramApprovalDocumentKind | null {
  if (name === TELEGRAM_APPROVAL_DOCUMENT_NAMES.rfc) {
    return "rfc";
  }
  if (name === TELEGRAM_APPROVAL_DOCUMENT_NAMES.task) {
    return "task";
  }
  return null;
}

// START_CONTRACT: buildTelegramApprovalCallbackData
// INPUTS: Decision, canonical document kind and the human-readable document number.
// OUTPUTS: The dump-compatible callback data string (lowercase short command).
// ERRORS: TELEGRAMINTEGRATION_INVALID_INPUT for malformed parts.
// END_CONTRACT: buildTelegramApprovalCallbackData
export function buildTelegramApprovalCallbackData(
  input: TelegramInlineKeyboardInput,
): string {
  const record = requireRecord(input, "input");
  const decision = record["decision"];
  if (decision !== "approve" && decision !== "reject") {
    failInvalid("input.decision", "must be approve or reject.");
  }
  const documentKind = record["documentKind"];
  if (documentKind !== "rfc" && documentKind !== "task") {
    failInvalid("input.documentKind", "must be rfc or task.");
  }
  const displayNumber = requireBoundedString(
    record["displayNumber"],
    "input.displayNumber",
    64,
  );
  if (displayNumber.includes("|")) {
    failInvalid("input.displayNumber", "must not contain '|'.");
  }
  const command = decision === "approve" ? "да" : "нет";
  return `/${command}|${TELEGRAM_APPROVAL_DOCUMENT_NAMES[documentKind]}|${displayNumber}`;
}

// START_CONTRACT: buildTelegramApprovalKeyboard
// INPUTS: Decision/document metadata for one approvable document.
// OUTPUTS: One row with the dump-derived "да"/"нет" inline buttons.
// ERRORS: Propagated invalid-input errors from buildTelegramApprovalCallbackData.
// END_CONTRACT: buildTelegramApprovalKeyboard
export function buildTelegramApprovalKeyboard(
  input: TelegramInlineKeyboardInput,
): readonly (readonly TelegramInlineButton[])[] {
  const base = requireRecord(input, "input");
  const documentKind = base["documentKind"];
  const displayNumber = base["displayNumber"];
  const approve = buildTelegramApprovalCallbackData({
    decision: "approve",
    documentKind: documentKind as TelegramApprovalDocumentKind,
    displayNumber: displayNumber as string,
  });
  const reject = buildTelegramApprovalCallbackData({
    decision: "reject",
    documentKind: documentKind as TelegramApprovalDocumentKind,
    displayNumber: displayNumber as string,
  });
  return Object.freeze([
    Object.freeze([
      Object.freeze({ text: "Да", callbackData: approve }),
      Object.freeze({ text: "Нет", callbackData: reject }),
    ]),
  ]);
}

// START_CONTRACT: parseTelegramApprovalCallback
// INPUTS: Untrusted callback_query.data.
// OUTPUTS: Canonical callback context or null for an unknown/invalid shape.
// ERRORS: Never throws; invalid data is answered as INVALID_CALLBACK by the handler.
// END_CONTRACT: parseTelegramApprovalCallback
export function parseTelegramApprovalCallback(
  data: string,
): TelegramApprovalCallback | null {
  if (typeof data !== "string" || data.length === 0 || data.length > 256) {
    return null;
  }
  const parts = data.split("|");
  if (parts.length !== 3) {
    return null;
  }
  const head = parts[0];
  const documentName = parts[1];
  const displayNumber = parts[2];
  if (
    head === undefined ||
    documentName === undefined ||
    displayNumber === undefined ||
    head.length < 2 ||
    !head.startsWith("/")
  ) {
    return null;
  }
  const command = head.slice(1).toLowerCase();
  if (command !== "да" && command !== "нет") {
    return null;
  }
  const documentKind = documentKindForName(documentName);
  if (documentKind === null) {
    return null;
  }
  if (
    displayNumber.length === 0 ||
    displayNumber.length > 64 ||
    UNSAFE_CONTROL_PATTERN.test(displayNumber)
  ) {
    return null;
  }
  return Object.freeze({
    command,
    decision: command === "да" ? "approve" : "reject",
    documentKind,
    displayNumber,
  });
}

// ---------------------------------------------------------------------------
// Message parsing
// ---------------------------------------------------------------------------

interface ParsedTelegramUpdate {
  readonly updateId: string;
  readonly kind: "message" | "callback" | "unsupported";
  readonly chatId: string | null;
  readonly text: string | null;
  readonly callbackId: string | null;
  readonly callbackData: string | null;
  readonly displayName: string | null;
}

function parseTelegramUpdate(update: unknown): ParsedTelegramUpdate {
  const record = requireRecord(update, "update");
  const updateId = requireUpdateId(record["update_id"], "update.update_id");
  const message = record["message"];
  if (message !== undefined && message !== null) {
    const messageRecord = requireRecord(message, "update.message");
    const chat = requireRecord(messageRecord["chat"], "update.message.chat");
    const chatId = requireChatId(chat["id"], "update.message.chat.id");
    const text =
      messageRecord["text"] === undefined
        ? null
        : requireBoundedString(
            messageRecord["text"],
            "update.message.text",
            MAX_TELEGRAM_MESSAGE_CHARS,
            true,
          );
    const firstName = optionalBoundedString(
      chat["first_name"],
      "update.message.chat.first_name",
      128,
    );
    const lastName = optionalBoundedString(
      chat["last_name"],
      "update.message.chat.last_name",
      128,
    );
    const displayName =
      firstName === null && lastName === null
        ? null
        : `${firstName ?? ""} ${lastName ?? ""}`.trim();
    return Object.freeze({
      updateId,
      kind: "message",
      chatId,
      text,
      callbackId: null,
      callbackData: null,
      displayName: displayName === "" ? null : displayName,
    });
  }
  const callbackQuery = record["callback_query"];
  if (callbackQuery !== undefined && callbackQuery !== null) {
    const callbackRecord = requireRecord(
      callbackQuery,
      "update.callback_query",
    );
    const callbackId = requireBoundedString(
      callbackRecord["id"],
      "update.callback_query.id",
      128,
    );
    const data = optionalBoundedString(
      callbackRecord["data"],
      "update.callback_query.data",
      256,
    );
    const callbackMessage = callbackRecord["message"];
    if (callbackMessage === undefined || callbackMessage === null) {
      return Object.freeze({
        updateId,
        kind: "unsupported",
        chatId: null,
        text: null,
        callbackId,
        callbackData: data,
        displayName: null,
      });
    }
    const callbackMessageRecord = requireRecord(
      callbackMessage,
      "update.callback_query.message",
    );
    const chat = requireRecord(
      callbackMessageRecord["chat"],
      "update.callback_query.message.chat",
    );
    return Object.freeze({
      updateId,
      kind: "callback",
      chatId: requireChatId(
        chat["id"],
        "update.callback_query.message.chat.id",
      ),
      text: null,
      callbackId,
      callbackData: data,
      displayName: null,
    });
  }
  return Object.freeze({
    updateId,
    kind: "unsupported",
    chatId: null,
    text: null,
    callbackId: null,
    callbackData: null,
    displayName: null,
  });
}

function parseStartPayload(text: string): string | null {
  const trimmed = text.trim();
  if (!trimmed.startsWith("/")) {
    return null;
  }
  const [head, ...rest] = trimmed.split(/\s+/);
  if (head === undefined) {
    return null;
  }
  const token = head.slice(1).split("@")[0];
  if (token === undefined || token.toLowerCase() !== "start") {
    return null;
  }
  const payload = rest.join(" ").trim();
  return payload === "" ? null : payload;
}

function parseTextCommand(
  text: string,
): { readonly name: TelegramCommandName; readonly payload: string | null } | null {
  const trimmed = text.trim();
  if (!trimmed.startsWith("/")) {
    return null;
  }
  const [head] = trimmed.split(/\s+/);
  if (head === undefined) {
    return null;
  }
  const token = head.slice(1).split("@")[0]?.toLowerCase();
  if (token === "start") {
    return { name: "start", payload: parseStartPayload(trimmed) };
  }
  if (token === "да") {
    return { name: "да", payload: null };
  }
  if (token === "нет") {
    return { name: "нет", payload: null };
  }
  return null;
}

function sanitizeMessageText(text: string): string {
  const bounded = text.slice(0, MAX_TELEGRAM_MESSAGE_CHARS);
  return bounded.replace(UNSAFE_CONTROL_PATTERN, " ");
}

// ---------------------------------------------------------------------------
// Runtime
// ---------------------------------------------------------------------------

interface TelegramRuntime {
  readonly profile: TelegramBotProfile;
  readonly links: TelegramLinkRepository;
  readonly history: TelegramHistoryRepository;
  readonly employees: TelegramEmployeeDirectoryPort;
  readonly approvals: TelegramApprovalPort;
  readonly media: TelegramMediaPort;
  readonly bot: TelegramBotApiClient;
  readonly source: () => TelegramUpdateSource;
  readonly clock: Clock;
  readonly logger: DatabaseLogger;
  readonly idGenerator: IdGenerator;
  readonly startTokenTtlMinutes: number;
  readonly maxSendAttempts: number;
  readonly retryDelay: (
    attempt: number,
    error: TelegramBotApiError,
  ) => Promise<void>;
}

function requireProfile(value: unknown): TelegramBotProfile {
  const record = requireRecord(value, "profile");
  const botUsername = requireBoundedString(
    record["botUsername"],
    "profile.botUsername",
    32,
  );
  if (!BOT_USERNAME_PATTERN.test(botUsername)) {
    failInvalid("profile.botUsername", "is not a Telegram bot username.");
  }
  const startLinkBaseUrl = requireBoundedString(
    record["startLinkBaseUrl"],
    "profile.startLinkBaseUrl",
    256,
  );
  if (startLinkBaseUrl !== `https://t.me/${botUsername}`) {
    failInvalid(
      "profile.startLinkBaseUrl",
      `must be https://t.me/${botUsername}.`,
    );
  }
  const rawKinds = record["employeeKinds"];
  if (!Array.isArray(rawKinds) || rawKinds.length === 0) {
    failInvalid("profile.employeeKinds", "must list at least one employee kind.");
  }
  const employeeKinds: TelegramEmployeeKind[] = [];
  for (const entry of rawKinds) {
    const kind = requireEmployeeKind(entry, "profile.employeeKinds[]");
    if (!employeeKinds.includes(kind)) {
      employeeKinds.push(kind);
    }
  }
  const updateMode = record["updateMode"];
  if (updateMode !== "polling" && updateMode !== "webhook") {
    failInvalid("profile.updateMode", "must be polling or webhook.");
  }
  return Object.freeze({
    tenantId: requireBoundedString(record["tenantId"], "profile.tenantId", 128),
    botUsername,
    startLinkBaseUrl,
    employeeKinds: Object.freeze(employeeKinds),
    updateMode,
  });
}

function requireSecretReference(
  value: unknown,
): TelegramSecretVaultReference {
  const record = requireRecord(value, "botTokenSecret");
  if (record["vault"] !== "vault") {
    failInvalid("botTokenSecret.vault", "must be the server-side vault.");
  }
  return Object.freeze({
    vault: "vault",
    path: requireBoundedString(
      record["path"],
      "botTokenSecret.path",
      256,
    ),
  });
}

function requireNotificationDeliveryKey(request: unknown): {
  readonly request: NotificationTelegramDeliveryRequest;
  readonly chatId: string;
} {
  const record = requireRecord(request, "request");
  const deliveryKey = requireBoundedString(
    record["deliveryKey"],
    "request.deliveryKey",
    256,
  );
  const notificationId = requireBoundedString(
    record["notificationId"],
    "request.notificationId",
    256,
  );
  requireBoundedString(
    record["body"],
    "request.body",
    MAX_TELEGRAM_MESSAGE_CHARS,
  );
  requireBoundedString(
    record["subjectLine"],
    "request.subjectLine",
    MAX_TELEGRAM_MESSAGE_CHARS,
    true,
  );
  const chatId = requireChatId(
    record["telegramUserId"],
    "request.telegramUserId",
  );
  if (deliveryKey.length === 0 || notificationId.length === 0) {
    failInvalid("request", "must carry stable delivery identifiers.");
  }
  return {
    request: record as unknown as NotificationTelegramDeliveryRequest,
    chatId,
  };
}

// ---------------------------------------------------------------------------
// Chat link service
// ---------------------------------------------------------------------------

// START_CONTRACT: createChatLinkService
// INPUTS: Injected link repository, employee directory, clock, logger and profile.
// OUTPUTS: Token issuing, link lookup and unbinding over canonical user:manage authorization.
// ERRORS: Typed TELEGRAMINTEGRATION_* errors; tokens are never logged.
// END_CONTRACT: createChatLinkService
function createChatLinkService(
  runtime: TelegramRuntime,
): ChatLinkService {
  const issueStartToken = async (
    actorInput: unknown,
    inputInput: unknown,
  ): Promise<TelegramStartLink> => {
    const actor = requireTelegramActor(actorInput);
    requirePermission(actor, "user:manage");
    const input = requireRecord(inputInput, "input");
    const employeeId = requireBoundedString(
      input["employeeId"],
      "input.employeeId",
      128,
    );
    const employeeKind =
      input["employeeKind"] === undefined
        ? "employee"
        : requireEmployeeKind(input["employeeKind"], "input.employeeKind");
    if (actor.employerId !== runtime.profile.tenantId) {
      failPolicy("actor.employerId", "tenant-mismatch");
    }
    if (!runtime.profile.employeeKinds.includes(employeeKind)) {
      failInvalid(
        "input.employeeKind",
        "is not enabled for this bot profile.",
      );
    }
    const ttlMinutes =
      input["ttlMinutes"] === undefined
        ? runtime.startTokenTtlMinutes
        : requireInteger(
            input["ttlMinutes"],
            "input.ttlMinutes",
            1,
            MAX_START_TOKEN_TTL_MINUTES,
          );
    const employee = await runtime.employees.resolveEmployee({
      tenantId: actor.employerId,
      employeeId,
      employeeKind,
    });
    if (
      employee === null ||
      !employee.active ||
      employee.tenantId !== actor.employerId ||
      employee.employeeKind !== employeeKind
    ) {
      fail(
        "TELEGRAMINTEGRATION_NOT_FOUND",
        "The employee is unavailable for Telegram linking.",
        { field: "input.employeeId" },
      );
    }
    const issuedAt = nowTimestamp(runtime.clock);
    const expiresAt = toUtcTimestamp(
      new Date(Date.parse(issuedAt) + ttlMinutes * 60_000),
    );
    const token = randomUUID();
    await runtime.links.createStartToken(
      Object.freeze({
        tokenHash: sha256Hex(token),
        tenantId: actor.employerId,
        employeeId,
        employeeKind,
        issuedByActorId: actor.id,
        issuedAt,
        expiresAt,
        usedAt: null,
        usedChatId: null,
      }),
    );
    logSafely(
      runtime.logger,
      "info",
      `${TELEGRAM_LOG_MARKERS.issueToken} Start token issued.`,
    );
    return Object.freeze({
      token,
      url: `${runtime.profile.startLinkBaseUrl}?start=${token}`,
      tenantId: actor.employerId,
      employeeId,
      employeeKind,
      issuedAt,
      expiresAt,
    });
  };

  const unbind = async (
    actorInput: unknown,
    inputInput: unknown,
  ): Promise<{ readonly unlinked: boolean }> => {
    const actor = requireTelegramActor(actorInput);
    requirePermission(actor, "user:manage");
    const input = requireRecord(inputInput, "input");
    const employeeId = requireBoundedString(
      input["employeeId"],
      "input.employeeId",
      128,
    );
    const employeeKind =
      input["employeeKind"] === undefined
        ? "employee"
        : requireEmployeeKind(input["employeeKind"], "input.employeeKind");
    const unlinked = await runtime.links.deleteLink({
      tenantId: actor.employerId,
      employeeId,
      employeeKind,
    });
    logSafely(
      runtime.logger,
      "info",
      `${TELEGRAM_LOG_MARKERS.unbindChat} Chat link removal processed.`,
    );
    return Object.freeze({ unlinked });
  };

  const getLink = async (
    actorInput: unknown,
    inputInput: unknown,
  ): Promise<TelegramChatLinkView | null> => {
    const actor = requireTelegramActor(actorInput);
    requirePermission(actor, "user:manage");
    const input = requireRecord(inputInput, "input");
    const employeeId = requireBoundedString(
      input["employeeId"],
      "input.employeeId",
      128,
    );
    const employeeKind =
      input["employeeKind"] === undefined
        ? "employee"
        : requireEmployeeKind(input["employeeKind"], "input.employeeKind");
    const link = await runtime.links.findLinkByEmployee({
      tenantId: actor.employerId,
      employeeId,
      employeeKind,
    });
    return link === null ? null : toLinkView(link);
  };

  return Object.freeze({ issueStartToken, unbind, getLink });
}

function toLinkView(link: TelegramChatLink): TelegramChatLinkView {
  return Object.freeze({
    chatId: link.chatId,
    tenantId: link.tenantId,
    employeeId: link.employeeId,
    employeeKind: link.employeeKind,
    telegramDisplayName: link.telegramDisplayName,
    boundAt: link.boundAt,
  });
}

// ---------------------------------------------------------------------------
// History service
// ---------------------------------------------------------------------------

// START_CONTRACT: createTelegramHistoryService
// INPUTS: Injected history repository, clock, logger and id generator.
// OUTPUTS: Update de-duplication, approval ledger access and inbound/outbound recording.
// ERRORS: Typed TELEGRAMINTEGRATION_* errors; message text never enters logs.
// END_CONTRACT: createTelegramHistoryService
function createTelegramHistoryService(
  runtime: TelegramRuntime,
): TelegramHistoryService {
  const buildRecord = (
    input: Omit<TelegramHistoryRecord, "id" | "createdAt" | "direction">,
    direction: TelegramHistoryDirection,
  ): TelegramHistoryRecord => {
    const record = requireRecord(input, "history");
    return Object.freeze({
      id: runtime.idGenerator(),
      tenantId: requireBoundedString(record["tenantId"], "history.tenantId", 128),
      employeeId:
        record["employeeId"] === undefined || record["employeeId"] === null
          ? null
          : requireBoundedString(
              record["employeeId"],
              "history.employeeId",
              128,
            ),
      direction,
      updateId:
        record["updateId"] === undefined || record["updateId"] === null
          ? null
          : requireUpdateId(record["updateId"], "history.updateId"),
      providerMessageId:
        record["providerMessageId"] === undefined ||
        record["providerMessageId"] === null
          ? null
          : requireBoundedString(
              record["providerMessageId"],
              "history.providerMessageId",
              128,
            ),
      command: requireHistoryCommand(record["command"]),
      commandType: requireCommandType(record["commandType"]),
      messageText: requireBoundedString(
        record["messageText"],
        "history.messageText",
        MAX_TELEGRAM_MESSAGE_CHARS,
        true,
      ),
      createdAt: nowTimestamp(runtime.clock),
    });
  };

  return Object.freeze({
    hasProcessedUpdate: async (updateId: string): Promise<boolean> =>
      runtime.history.hasUpdate(requireUpdateId(updateId, "updateId")),
    recordInbound: async (
      input: Omit<TelegramHistoryRecord, "id" | "createdAt" | "direction">,
    ): Promise<boolean> => {
      const appended = await runtime.history.append(
        buildRecord(input, "inbound"),
      );
      logSafely(
        runtime.logger,
        "info",
        `${TELEGRAM_LOG_MARKERS.recordHistory} Inbound history processed.`,
      );
      return appended;
    },
    recordOutbound: async (
      input: Omit<TelegramHistoryRecord, "id" | "createdAt" | "direction">,
    ): Promise<void> => {
      await runtime.history.append(buildRecord(input, "outbound"));
      logSafely(
        runtime.logger,
        "info",
        `${TELEGRAM_LOG_MARKERS.recordHistory} Outbound history processed.`,
      );
    },
    findApproval: async (callbackId: string) =>
      runtime.history.findApproval(
        requireBoundedString(callbackId, "callbackId", 128),
      ),
    recordApproval: async (
      input: Omit<TelegramApprovalLedgerRecord, "recordedAt">,
    ): Promise<void> => {
      const record = requireRecord(input, "approval");
      await runtime.history.recordApproval(
        Object.freeze({
          callbackId: requireBoundedString(
            record["callbackId"],
            "approval.callbackId",
            128,
          ),
          tenantId: requireBoundedString(
            record["tenantId"],
            "approval.tenantId",
            128,
          ),
          employeeId: requireBoundedString(
            record["employeeId"],
            "approval.employeeId",
            128,
          ),
          documentKind: requireApprovalDocumentKind(
            record["documentKind"],
          ),
          documentId: requireBoundedString(
            record["documentId"],
            "approval.documentId",
            128,
          ),
          decision: requireApprovalDecision(record["decision"]),
          status: requireBoundedString(record["status"], "approval.status", 128),
          recordedAt: nowTimestamp(runtime.clock),
        }),
      );
    },
    list: async (
      actorInput: unknown,
      inputInput: unknown,
    ): Promise<readonly TelegramHistoryRecord[]> => {
      const actor = requireTelegramActor(actorInput);
      requirePermission(actor, "user:manage");
      const input = requireRecord(inputInput, "input");
      const employeeId = requireBoundedString(
        input["employeeId"],
        "input.employeeId",
        128,
      );
      const limit =
        input["limit"] === undefined
          ? 50
          : requireInteger(input["limit"], "input.limit", 1, 200);
      return runtime.history.listByEmployee({
        tenantId: actor.employerId,
        employeeId,
        limit,
      });
    },
  });
}

function requireHistoryCommand(value: unknown): TelegramCommandName | null {
  if (value === undefined || value === null) {
    return null;
  }
  if (value === "start" || value === "да" || value === "нет") {
    return value;
  }
  failInvalid("history.command", "must be a confirmed command or null.");
}

function requireCommandType(value: unknown): TelegramCommandType {
  if (value === "Сообщение" || value === "Согласование" || value === "Файл") {
    return value;
  }
  failInvalid("history.commandType", "must be a confirmed command type.");
}

function requireApprovalDocumentKind(
  value: unknown,
): TelegramApprovalDocumentKind {
  if (value === "rfc" || value === "task") {
    return value;
  }
  failInvalid("approval.documentKind", "must be rfc or task.");
}

function requireApprovalDecision(value: unknown): TelegramApprovalDecision {
  if (value === "approve" || value === "reject") {
    return value;
  }
  failInvalid("approval.decision", "must be approve or reject.");
}

// ---------------------------------------------------------------------------
// Update handling: start-link binding and approval callbacks
// ---------------------------------------------------------------------------

const LINK_FAILURE_REPLY =
  "Не удалось привязать чат. Обратитесь к администратору.";
const UNKNOWN_COMMAND_REPLY = "Неизвестная команда";
const APPROVAL_REPLAY_REPLY = "Это решение уже обработано.";
const APPROVAL_DENIED_REPLY = "Недостаточно прав для согласования документа.";

async function sendServiceMessage(
  runtime: TelegramRuntime,
  chatId: string,
  text: string,
): Promise<boolean> {
  try {
    await runtime.bot.sendMessage({
      chatId,
      text,
      parseMode: null,
      inlineKeyboard: null,
    });
    return true;
  } catch (error) {
    const provider = mapProviderError(error);
    logSafely(
      runtime.logger,
      "warn",
      `${TELEGRAM_LOG_MARKERS.linkChat} Service reply delivery failed (${provider.code}).`,
    );
    return false;
  }
}

function mapProviderError(error: unknown): TelegramBotApiError {
  if (isTelegramBotApiError(error)) {
    return error;
  }
  return new TelegramBotApiError("TELEGRAM_UNKNOWN_ERROR", {
    retryable: false,
  });
}

function classifyBindFailure(
  outcome: TelegramBindOutcome,
): TelegramIntegrationErrorCode {
  switch (outcome.status) {
    case "token-consumed":
      return "TELEGRAMINTEGRATION_TOKEN_REPLAYED";
    case "chat-conflict":
      return "TELEGRAMINTEGRATION_CHAT_CONFLICT";
    case "employee-conflict":
      return "TELEGRAMINTEGRATION_EMPLOYEE_CONFLICT";
    case "token-missing":
      return "TELEGRAMINTEGRATION_TOKEN_INVALID";
    case "linked":
      return "TELEGRAMINTEGRATION_INVALID_INPUT";
  }
}

function rejectUpdate(
  parsed: ParsedTelegramUpdate,
  errorCode: TelegramIntegrationErrorCode,
): TelegramUpdateResult {
  return Object.freeze({
    updateId: parsed.updateId,
    duplicate: false,
    outcome: "rejected",
    errorCode,
  });
}

// START_BLOCK_LINK_CHAT
async function handleStartUpdate(
  runtime: TelegramRuntime,
  history: TelegramHistoryService,
  parsed: ParsedTelegramUpdate,
): Promise<TelegramUpdateResult> {
  const chatId = parsed.chatId;
  if (chatId === null) {
    return rejectUpdate(parsed, "TELEGRAMINTEGRATION_INVALID_COMMAND");
  }
  const payload = parsed.text === null ? null : parseStartPayload(parsed.text);
  if (payload === null) {
    logSafely(
      runtime.logger,
      "info",
      `${TELEGRAM_LOG_MARKERS.linkChat} Start payload rejected.`,
    );
    await recordInboundStart(runtime, history, parsed, "start");
    await sendServiceMessage(runtime, chatId, LINK_FAILURE_REPLY);
    return rejectUpdate(parsed, "TELEGRAMINTEGRATION_INVALID_COMMAND");
  }
  if (!UUID_PATTERN.test(payload)) {
    logSafely(
      runtime.logger,
      "info",
      `${TELEGRAM_LOG_MARKERS.linkChat} Start payload rejected.`,
    );
    await recordInboundStart(runtime, history, parsed, "start");
    await sendServiceMessage(runtime, chatId, LINK_FAILURE_REPLY);
    return rejectUpdate(parsed, "TELEGRAMINTEGRATION_TOKEN_INVALID");
  }
  const tokenHash = sha256Hex(payload);
  const token = await runtime.links.findStartToken(tokenHash);
  if (token === null) {
    logSafely(
      runtime.logger,
      "info",
      `${TELEGRAM_LOG_MARKERS.linkChat} Start payload rejected.`,
    );
    await recordInboundStart(runtime, history, parsed, "start");
    await sendServiceMessage(runtime, chatId, LINK_FAILURE_REPLY);
    return rejectUpdate(parsed, "TELEGRAMINTEGRATION_TOKEN_INVALID");
  }
  if (
    token.tenantId !== runtime.profile.tenantId ||
    !runtime.profile.employeeKinds.includes(token.employeeKind)
  ) {
    logSafely(
      runtime.logger,
      "info",
      `${TELEGRAM_LOG_MARKERS.linkChat} Start payload rejected.`,
    );
    await recordInboundStart(runtime, history, parsed, "start");
    await sendServiceMessage(runtime, chatId, LINK_FAILURE_REPLY);
    return rejectUpdate(parsed, "TELEGRAMINTEGRATION_TOKEN_FOREIGN");
  }
  if (Date.parse(token.expiresAt) <= Date.parse(nowTimestamp(runtime.clock))) {
    logSafely(
      runtime.logger,
      "info",
      `${TELEGRAM_LOG_MARKERS.linkChat} Start payload rejected.`,
    );
    await recordInboundStart(runtime, history, parsed, "start");
    await sendServiceMessage(runtime, chatId, LINK_FAILURE_REPLY);
    return rejectUpdate(parsed, "TELEGRAMINTEGRATION_TOKEN_EXPIRED");
  }
  if (token.usedAt !== null) {
    logSafely(
      runtime.logger,
      "info",
      `${TELEGRAM_LOG_MARKERS.linkChat} Start payload rejected.`,
    );
    await recordInboundStart(runtime, history, parsed, "start");
    await sendServiceMessage(runtime, chatId, LINK_FAILURE_REPLY);
    return rejectUpdate(parsed, "TELEGRAMINTEGRATION_TOKEN_REPLAYED");
  }
  const employee = await runtime.employees.resolveEmployee({
    tenantId: token.tenantId,
    employeeId: token.employeeId,
    employeeKind: token.employeeKind,
  });
  if (employee === null || !employee.active) {
    logSafely(
      runtime.logger,
      "info",
      `${TELEGRAM_LOG_MARKERS.linkChat} Start payload rejected.`,
    );
    await recordInboundStart(runtime, history, parsed, "start");
    await sendServiceMessage(runtime, chatId, LINK_FAILURE_REPLY);
    return rejectUpdate(parsed, "TELEGRAMINTEGRATION_IDENTITY_UNAVAILABLE");
  }
  const outcome = await runtime.links.bindChat({
    tokenHash,
    tenantId: token.tenantId,
    employeeId: token.employeeId,
    employeeKind: token.employeeKind,
    chatId,
    telegramDisplayName: parsed.displayName,
    boundAt: nowTimestamp(runtime.clock),
  });
  await recordInboundStart(
    runtime,
    history,
    parsed,
    "start",
    outcome.status === "linked" ? outcome.link.employeeId : null,
  );
  if (outcome.status !== "linked") {
    logSafely(
      runtime.logger,
      "info",
      `${TELEGRAM_LOG_MARKERS.linkChat} Chat link rejected.`,
    );
    await sendServiceMessage(runtime, chatId, LINK_FAILURE_REPLY);
    return rejectUpdate(parsed, classifyBindFailure(outcome));
  }
  const reply =
    "Регистрация завершена. Вы будете получать уведомления в этом чате.";
  const delivered = await sendServiceMessage(runtime, chatId, reply);
  if (delivered) {
    await history.recordOutbound({
      tenantId: outcome.link.tenantId,
      employeeId: outcome.link.employeeId,
      updateId: null,
      providerMessageId: null,
      command: "start",
      commandType: "Сообщение",
      messageText: reply,
    });
  }
  logSafely(
    runtime.logger,
    "info",
    `${TELEGRAM_LOG_MARKERS.linkChat} Chat link bound.`,
  );
  return Object.freeze({
    updateId: parsed.updateId,
    duplicate: false,
    outcome: "chat-linked",
    errorCode: null,
  });
}
// END_BLOCK_LINK_CHAT

async function recordInboundStart(
  runtime: TelegramRuntime,
  history: TelegramHistoryService,
  parsed: ParsedTelegramUpdate,
  command: TelegramCommandName,
  employeeId: string | null = null,
): Promise<void> {
  await history.recordInbound({
    tenantId: runtime.profile.tenantId,
    employeeId,
    updateId: parsed.updateId,
    providerMessageId: null,
    command,
    commandType: "Сообщение",
    // The start payload is a live one-time secret; it must never be persisted or logged.
    messageText: "/start",
  });
}

// START_BLOCK_APPLY_APPROVAL
async function applyApprovalCallback(
  runtime: TelegramRuntime,
  history: TelegramHistoryService,
  parsed: ParsedTelegramUpdate,
): Promise<TelegramUpdateResult> {
  const chatId = parsed.chatId;
  const callbackId = parsed.callbackId;
  const data = parsed.callbackData;
  if (chatId === null || callbackId === null || data === null) {
    return rejectUpdate(parsed, "TELEGRAMINTEGRATION_INVALID_CALLBACK");
  }
  const reply = async (text: string): Promise<void> => {
    try {
      await runtime.bot.answerCallbackQuery({
        callbackQueryId: callbackId,
        text,
      });
    } catch (error) {
      const provider = mapProviderError(error);
      logSafely(
        runtime.logger,
        "warn",
        `${TELEGRAM_LOG_MARKERS.applyApproval} Callback answer failed (${provider.code}).`,
      );
    }
  };
  const link = await runtime.links.findLinkByChatId(chatId);
  if (link === null) {
    logSafely(
      runtime.logger,
      "info",
      `${TELEGRAM_LOG_MARKERS.applyApproval} Approval callback rejected.`,
    );
    await reply("Чат не привязан к сотруднику.");
    await recordInboundCallback(runtime, history, parsed);
    return rejectUpdate(parsed, "TELEGRAMINTEGRATION_CHAT_UNLINKED");
  }
  const existing = await history.findApproval(callbackId);
  if (existing !== null) {
    logSafely(
      runtime.logger,
      "info",
      `${TELEGRAM_LOG_MARKERS.replayApproval} Approval callback replayed.`,
    );
    await reply(APPROVAL_REPLAY_REPLY);
    await recordInboundCallback(runtime, history, parsed, link.employeeId);
    return Object.freeze({
      updateId: parsed.updateId,
      duplicate: false,
      outcome: "approval-replayed",
      errorCode: null,
    });
  }
  const callback = parseTelegramApprovalCallback(data);
  if (callback === null) {
    logSafely(
      runtime.logger,
      "info",
      `${TELEGRAM_LOG_MARKERS.applyApproval} Approval callback rejected.`,
    );
    await reply("Некорректная команда согласования.");
    await recordInboundCallback(runtime, history, parsed, link.employeeId);
    return rejectUpdate(parsed, "TELEGRAMINTEGRATION_INVALID_CALLBACK");
  }
  const employee = await runtime.employees.resolveEmployee({
    tenantId: link.tenantId,
    employeeId: link.employeeId,
    employeeKind: link.employeeKind,
  });
  if (employee === null || !employee.active || employee.userRef === null) {
    logSafely(
      runtime.logger,
      "info",
      `${TELEGRAM_LOG_MARKERS.applyApproval} Approval callback rejected.`,
    );
    await reply(APPROVAL_DENIED_REPLY);
    await recordInboundCallback(runtime, history, parsed, link.employeeId);
    return rejectUpdate(parsed, "TELEGRAMINTEGRATION_IDENTITY_UNAVAILABLE");
  }
  const document = await runtime.approvals.resolveDocument({
    tenantId: link.tenantId,
    documentKind: callback.documentKind,
    displayNumber: callback.displayNumber,
  });
  if (document === null) {
    logSafely(
      runtime.logger,
      "info",
      `${TELEGRAM_LOG_MARKERS.applyApproval} Approval callback rejected.`,
    );
    await reply("Документ не найден.");
    await recordInboundCallback(runtime, history, parsed, link.employeeId);
    return rejectUpdate(parsed, "TELEGRAMINTEGRATION_NOT_FOUND");
  }
  const actor: TelegramApprovalActor = Object.freeze({
    actorId: employee.userRef,
    kind: link.employeeKind === "client-employee" ? "client" : "internal",
    tenantId: link.tenantId,
    employeeId: link.employeeId,
  });
  let decision: TelegramApprovalDecisionResult;
  try {
    decision = await runtime.approvals.applyDecision({
      actor,
      document,
      decision: callback.decision,
      callbackId,
    });
  } catch (error) {
    if (!isTelegramApprovalError(error)) {
      throw error;
    }
    const code = mapApprovalFailure(error.code);
    logSafely(
      runtime.logger,
      "info",
      `${TELEGRAM_LOG_MARKERS.applyApproval} Approval callback refused.`,
    );
    await reply(
      code === "TELEGRAMINTEGRATION_POLICY_VIOLATION"
        ? APPROVAL_DENIED_REPLY
        : "Не удалось применить решение по документу.",
    );
    await recordInboundCallback(runtime, history, parsed, link.employeeId);
    return rejectUpdate(parsed, code);
  }
  await history.recordApproval({
    callbackId,
    tenantId: link.tenantId,
    employeeId: link.employeeId,
    documentKind: document.kind,
    documentId: document.documentId,
    decision: callback.decision,
    status: decision.status,
  });
  const approved = callback.decision === "approve";
  const replyText = decision.applied
    ? approved
      ? "Документ согласован."
      : "Документ отклонён."
    : APPROVAL_REPLAY_REPLY;
  await reply(replyText);
  const messageDelivered = await sendServiceMessage(
    runtime,
    chatId,
    replyText,
  );
  if (messageDelivered) {
    await history.recordOutbound({
      tenantId: link.tenantId,
      employeeId: link.employeeId,
      updateId: null,
      providerMessageId: null,
      command: approved ? "да" : "нет",
      commandType: "Согласование",
      messageText: replyText,
    });
  }
  await recordInboundCallback(runtime, history, parsed, link.employeeId);
  logSafely(
    runtime.logger,
    "info",
    `${TELEGRAM_LOG_MARKERS.applyApproval} Approval callback applied.`,
  );
  return Object.freeze({
    updateId: parsed.updateId,
    duplicate: false,
    outcome: approved ? "approval-approved" : "approval-rejected",
    errorCode: null,
  });
}
// END_BLOCK_APPLY_APPROVAL

function mapApprovalFailure(
  code: TelegramApprovalFailureCode,
): TelegramIntegrationErrorCode {
  switch (code) {
    case "POLICY_VIOLATION":
      return "TELEGRAMINTEGRATION_POLICY_VIOLATION";
    case "NOT_FOUND":
      return "TELEGRAMINTEGRATION_NOT_FOUND";
    case "VERSION_CONFLICT":
      return "TELEGRAMINTEGRATION_APPROVAL_DENIED";
    case "INVALID_TRANSITION":
      return "TELEGRAMINTEGRATION_APPROVAL_DENIED";
  }
}

async function recordInboundCallback(
  runtime: TelegramRuntime,
  history: TelegramHistoryService,
  parsed: ParsedTelegramUpdate,
  employeeId: string | null = null,
): Promise<void> {
  await history.recordInbound({
    tenantId: runtime.profile.tenantId,
    employeeId,
    updateId: parsed.updateId,
    providerMessageId: null,
    command: null,
    commandType: "Согласование",
    // Callback data is document metadata, not a message body; keep history body-free.
    messageText: "",
  });
}

// ---------------------------------------------------------------------------
// Approval handler
// ---------------------------------------------------------------------------

// START_CONTRACT: createApprovalCommandHandler
// INPUTS: Runtime (approval port, link repository, employee directory, clock/logger).
// OUTPUTS: A trusted callback handler used only by the update processor.
// ERRORS: Never throws for expected callback failures; returns typed outcome codes.
// END_CONTRACT: createApprovalCommandHandler
function createApprovalCommandHandler(
  runtime: TelegramRuntime,
  history: TelegramHistoryService,
): ApprovalCommandHandler {
  return Object.freeze({
    handleCallback: async (update: unknown): Promise<TelegramUpdateResult> => {
      const parsed = parseTelegramUpdate(update);
      if (parsed.kind !== "callback") {
        return rejectUpdate(
          parsed,
          "TELEGRAMINTEGRATION_INVALID_CALLBACK",
        );
      }
      return applyApprovalCallback(runtime, history, parsed);
    },
  });
}

// ---------------------------------------------------------------------------
// Telegram bot service
// ---------------------------------------------------------------------------

// START_CONTRACT: createTelegramBotService
// INPUTS: Runtime, history service and approval command handler.
// OUTPUTS: Update processing (polling/webhook), media sending and start-link binding.
// ERRORS: Typed TELEGRAMINTEGRATION_* errors; chat ids never reach logs.
// END_CONTRACT: createTelegramBotService
function createTelegramBotService(
  runtime: TelegramRuntime,
  history: TelegramHistoryService,
  approvals: ApprovalCommandHandler,
): TelegramBotService {
  let offset: string | null = null;

  const processUpdate = async (
    update: unknown,
  ): Promise<TelegramUpdateResult> => {
    const parsed = parseTelegramUpdate(update);
    if (parsed.kind === "unsupported") {
      return Object.freeze({
        updateId: parsed.updateId,
        duplicate: false,
        outcome: "ignored",
        errorCode: null,
      });
    }
    if (await history.hasProcessedUpdate(parsed.updateId)) {
      return Object.freeze({
        updateId: parsed.updateId,
        duplicate: true,
        outcome: "ignored",
        errorCode: null,
      });
    }
    if (parsed.kind === "callback") {
      if (parsed.callbackId === null || parsed.callbackData === null) {
        return rejectUpdate(parsed, "TELEGRAMINTEGRATION_INVALID_CALLBACK");
      }
      return approvals.handleCallback(update);
    }
    const text = parsed.text;
    if (text === null || text.trim() === "") {
      return Object.freeze({
        updateId: parsed.updateId,
        duplicate: false,
        outcome: "ignored",
        errorCode: null,
      });
    }
    const command = parseTextCommand(text);
    if (command === null) {
      const chatId = parsed.chatId;
      if (chatId !== null) {
        await sendServiceMessage(runtime, chatId, UNKNOWN_COMMAND_REPLY);
      }
      await history.recordInbound({
        tenantId: runtime.profile.tenantId,
        employeeId: null,
        updateId: parsed.updateId,
        providerMessageId: null,
        command: null,
        commandType: "Сообщение",
        messageText: sanitizeMessageText(text),
      });
      return rejectUpdate(parsed, "TELEGRAMINTEGRATION_UNKNOWN_COMMAND");
    }
    if (command.name === "start") {
      return handleStartUpdate(runtime, history, parsed);
    }
    // The dump only applies да/нет through callback buttons carrying the document context.
    const chatId = parsed.chatId;
    if (chatId !== null) {
      await sendServiceMessage(runtime, chatId, UNKNOWN_COMMAND_REPLY);
    }
    await history.recordInbound({
      tenantId: runtime.profile.tenantId,
      employeeId: null,
      updateId: parsed.updateId,
      providerMessageId: null,
      command: command.name,
      commandType: "Согласование",
      messageText: sanitizeMessageText(text),
    });
    return rejectUpdate(parsed, "TELEGRAMINTEGRATION_INVALID_COMMAND");
  };

  const pollOnce = async (
    input: { readonly limit?: number } = {},
  ): Promise<TelegramPollingResult> => {
    const limit =
      input.limit === undefined
        ? 100
        : requireInteger(input.limit, "input.limit", 1, 100);
    const batch = await runtime.source().fetchUpdates({ limit, offset });
    offset = batch.nextOffset;
    let processed = 0;
    let duplicates = 0;
    let rejected = 0;
    for (const update of batch.updates) {
      let result: TelegramUpdateResult;
      try {
        result = await processUpdate(update);
      } catch (error) {
        // A malformed update must not stop the confirmed polling cycle.
        const code = isTelegramIntegrationError(error)
          ? error.code
          : "TELEGRAMINTEGRATION_INVALID_INPUT";
        logSafely(
          runtime.logger,
          "warn",
          `${TELEGRAM_LOG_MARKERS.pollUpdates} Update skipped (${code}).`,
        );
        rejected += 1;
        continue;
      }
      if (result.duplicate) {
        duplicates += 1;
      } else if (result.outcome === "ignored") {
        continue;
      } else {
        processed += 1;
        if (result.outcome === "rejected") {
          rejected += 1;
        }
      }
    }
    logSafely(
      runtime.logger,
      "info",
      `${TELEGRAM_LOG_MARKERS.pollUpdates} Polling cycle processed.`,
    );
    return Object.freeze({
      fetched: batch.updates.length,
      processed,
      duplicates,
      rejected,
      nextOffset: batch.nextOffset,
    });
  };

  const sendMedia = async (
    actorInput: unknown,
    inputInput: unknown,
  ): Promise<TelegramMediaSendResult> => {
    const actor = requireTelegramActor(actorInput);
    const input = requireRecord(inputInput, "input");
    const employeeId = requireBoundedString(
      input["employeeId"],
      "input.employeeId",
      128,
    );
    const employeeKind =
      input["employeeKind"] === undefined
        ? "employee"
        : requireEmployeeKind(input["employeeKind"], "input.employeeKind");
    const locator = requireAttachmentLocator(input["locator"]);
    const caption = optionalBoundedString(
      input["caption"],
      "input.caption",
      MAX_TELEGRAM_CAPTION_CHARS,
    );
    const link = await runtime.links.findLinkByEmployee({
      tenantId: actor.employerId,
      employeeId,
      employeeKind,
    });
    if (link === null || link.tenantId !== actor.employerId) {
      fail(
        "TELEGRAMINTEGRATION_NOT_FOUND",
        "The employee has no Telegram chat link.",
        { field: "input.employeeId" },
      );
    }
    let downloaded: TelegramDownloadedMedia;
    try {
      downloaded = await runtime.media.download(actor, locator);
    } catch (error) {
      fail(
        "TELEGRAMINTEGRATION_ATTACHMENT_FORBIDDEN",
        "The attachment is not available to the actor.",
        { field: "input.locator", cause: error },
      );
    }
    const sizeBytes = downloaded.sizeBytes;
    if (
      !Number.isInteger(sizeBytes) ||
      sizeBytes <= 0 ||
      sizeBytes > MAX_TELEGRAM_DOCUMENT_BYTES ||
      downloaded.bytes.length !== sizeBytes
    ) {
      failInvalid("input.locator", "has an unsupported attachment size.");
    }
    const mediaKind: "photo" | "document" =
      downloaded.contentType.startsWith("image/") &&
      sizeBytes <= MAX_TELEGRAM_PHOTO_BYTES
        ? "photo"
        : "document";
    let messageId: string;
    try {
      const sent = await runtime.bot.sendMedia({
        chatId: link.chatId,
        media: Object.freeze({
          kind: mediaKind,
          filename: downloaded.filename,
          contentType: downloaded.contentType,
          bytes: downloaded.bytes,
          caption,
        }),
      });
      messageId = sent.messageId;
    } catch (error) {
      const provider = mapProviderError(error);
      logSafely(
        runtime.logger,
        "warn",
        `${TELEGRAM_LOG_MARKERS.sendMedia} Media delivery failed (${provider.code}).`,
      );
      fail(
        "TELEGRAMINTEGRATION_PROVIDER_ERROR",
        "Telegram media delivery failed.",
        { field: "input.locator", providerCode: provider.code, cause: error },
      );
    }
    await history.recordOutbound({
      tenantId: link.tenantId,
      employeeId: link.employeeId,
      updateId: null,
      providerMessageId: messageId,
      command: null,
      commandType: "Файл",
      messageText: caption ?? "",
    });
    logSafely(
      runtime.logger,
      "info",
      `${TELEGRAM_LOG_MARKERS.sendMedia} Media sent.`,
    );
    return Object.freeze({ messageId, kind: mediaKind });
  };

  return Object.freeze({ processUpdate, pollOnce, sendMedia });
}

function requireAttachmentLocator(value: unknown): TelegramAttachmentLocator {
  const record = requireRecord(value, "input.locator");
  if (record["attachmentId"] !== undefined) {
    return Object.freeze({
      attachmentId: requireBoundedString(
        record["attachmentId"],
        "input.locator.attachmentId",
        128,
      ),
    });
  }
  if (record["uuid"] !== undefined) {
    return Object.freeze({
      uuid: requireBoundedString(record["uuid"], "input.locator.uuid", 128),
    });
  }
  failInvalid("input.locator", "must carry attachmentId or uuid.");
}

// ---------------------------------------------------------------------------
// Notification sender (M-040 TelegramSender adapter)
// ---------------------------------------------------------------------------

export interface CreateTelegramNotificationSenderOptions {
  readonly bot: TelegramBotApiClient;
  readonly links: TelegramLinkRepository;
  readonly history: TelegramHistoryService;
  readonly ledger: TelegramDeliveryLedger;
  readonly clock?: Clock;
  readonly logger?: DatabaseLogger;
  readonly maxAttempts?: number;
  readonly retryDelay?: (
    attempt: number,
    error: TelegramBotApiError,
  ) => Promise<void>;
}

export interface TelegramNotificationSenderHandle
  extends NotificationTelegramSender {
  readonly delivered: (deliveryKey: string) => Promise<TelegramDeliveryRecord | null>;
}

async function defaultRetryDelay(
  attempt: number,
  error: TelegramBotApiError,
): Promise<void> {
  const delayFromProvider = error.retryAfterMs;
  const backoff = Math.min(250 * 2 ** Math.max(0, attempt - 1), 5_000);
  const delay =
    delayFromProvider !== null && delayFromProvider >= 0
      ? Math.min(delayFromProvider, 30_000)
      : backoff;
  await new Promise<void>((resolve) => {
    setTimeout(resolve, delay);
  });
}

// START_CONTRACT: createTelegramNotificationSender
// INPUTS: Bot port, link repository, history, delivery ledger, clock/logger and retry budget.
// OUTPUTS: M-040 NotificationTelegramSender with stable delivery-key idempotency.
// ERRORS: NotificationChannelError carrying a bounded TELEGRAM_* code; no provider text.
// END_CONTRACT: createTelegramNotificationSender
export function createTelegramNotificationSender(
  options: CreateTelegramNotificationSenderOptions,
): TelegramNotificationSenderHandle {
  const bot = options.bot;
  const links = options.links;
  const history = options.history;
  const ledger = options.ledger;
  const clock = options.clock ?? SYSTEM_CLOCK;
  const logger: DatabaseLogger = options.logger ?? { info: () => undefined };
  const maxAttempts =
    options.maxAttempts === undefined
      ? DEFAULT_NOTIFICATION_MAX_ATTEMPTS
      : requireInteger(
          options.maxAttempts,
          "options.maxAttempts",
          1,
          MAX_NOTIFICATION_MAX_ATTEMPTS,
        );
  const retryDelay = options.retryDelay ?? defaultRetryDelay;

  const send = async (
    requestInput: NotificationTelegramDeliveryRequest,
  ): Promise<void> => {
    let parsedRequest: {
      readonly request: NotificationTelegramDeliveryRequest;
      readonly chatId: string;
    };
    try {
      parsedRequest = requireNotificationDeliveryKey(requestInput);
    } catch {
      throw new NotificationChannelError("TELEGRAM_BAD_REQUEST");
    }
    const { request, chatId } = parsedRequest;
    const existing = await ledger.findDelivered(request.deliveryKey);
    if (existing !== null) {
      logSafely(
        logger,
        "info",
        `${TELEGRAM_LOG_MARKERS.sendNotification} Notification already delivered.`,
      );
      return;
    }
    const link = await links.findLinkByChatId(chatId);
    if (link === null) {
      throw new NotificationChannelError("TELEGRAM_CHAT_UNLINKED");
    }
    let lastError: TelegramBotApiError | null = null;
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      try {
        const sent = await bot.sendMessage({
          chatId,
          text: request.body,
          parseMode: "Markdown",
          inlineKeyboard: null,
        });
        const deliveredAt = nowTimestamp(clock);
        await ledger.markDelivered(
          Object.freeze({
            deliveryKey: request.deliveryKey,
            notificationId: request.notificationId,
            chatId,
            providerMessageId: sent.messageId,
            deliveredAt,
          }),
        );
        try {
          await history.recordOutbound({
            tenantId: link.tenantId,
            employeeId: link.employeeId,
            updateId: null,
            providerMessageId: sent.messageId,
            command: null,
            commandType: "Сообщение",
            // The notification body is deliberately not duplicated into history.
            messageText: request.subjectLine.slice(0, MAX_TELEGRAM_MESSAGE_CHARS),
          });
        } catch {
          logSafely(
            logger,
            "warn",
            `${TELEGRAM_LOG_MARKERS.recordHistory} Outbound history recording failed.`,
          );
        }
        logSafely(
          logger,
          "info",
          `${TELEGRAM_LOG_MARKERS.sendNotification} Notification delivered.`,
        );
        return;
      } catch (error) {
        const provider = mapProviderError(error);
        lastError = provider;
        if (!provider.retryable || attempt >= maxAttempts) {
          break;
        }
        await retryDelay(attempt, provider);
      }
    }
    const code = lastError?.code ?? "TELEGRAM_UNKNOWN_ERROR";
    logSafely(
      logger,
      "warn",
      `${TELEGRAM_LOG_MARKERS.sendNotification} Notification delivery failed (${code}).`,
    );
    throw new NotificationChannelError(code);
  };

  return Object.freeze({
    send,
    delivered: (deliveryKey: string) =>
      ledger.findDelivered(requireBoundedString(deliveryKey, "deliveryKey", 256)),
  });
}

// ---------------------------------------------------------------------------
// Composition root
// ---------------------------------------------------------------------------

export interface CreateTelegramIntegrationOptions {
  readonly profile: TelegramBotProfile;
  readonly botTokenSecret: TelegramSecretVaultReference;
  readonly secrets: TelegramSecretResolver;
  readonly bot: TelegramBotApiClient;
  readonly updateSource: TelegramUpdateSource;
  readonly links: TelegramLinkRepository;
  readonly history: TelegramHistoryRepository;
  readonly employees: TelegramEmployeeDirectoryPort;
  readonly approvals: TelegramApprovalPort;
  readonly media: TelegramMediaPort;
  readonly notifications: TelegramNotificationDispatchPort;
  readonly deliveryLedger: TelegramDeliveryLedger;
  readonly clock?: Clock;
  readonly logger?: DatabaseLogger;
  readonly idGenerator?: IdGenerator;
  readonly startTokenTtlMinutes?: number;
  readonly maxSendAttempts?: number;
  /** Additional rotation block, e.g. a historic leak; never a value, always a SHA-256 digest. */
  readonly extraCompromisedTokenSha256?: string;
  readonly retryDelay?: (
    attempt: number,
    error: TelegramBotApiError,
  ) => Promise<void>;
}

function requireFunction(
  value: unknown,
  field: string,
): (...args: never[]) => unknown {
  if (typeof value !== "function") {
    failInvalid(field, "must be a function.");
  }
  return value as (...args: never[]) => unknown;
}

// START_CONTRACT: createTelegramIntegration
// INPUTS: Profile, vault reference/resolver, bot/update/media/approval/notification adapters,
//         repositories, clock/logger/id generator and retry budget.
// OUTPUTS: Frozen bot, link, approval, history and notification services.
// ERRORS: TELEGRAMINTEGRATION_INVALID_INPUT / POLICY_VIOLATION / COMPROMISED_TOKEN /
//         TRANSACTION_FAILED; the resolved token is never stored or logged.
// END_CONTRACT: createTelegramIntegration
export async function createTelegramIntegration(
  options: CreateTelegramIntegrationOptions,
): Promise<TelegramIntegration> {
  const record = requireRecord(options, "options");
  const profile = requireProfile(record["profile"]);
  const secretReference = requireSecretReference(record["botTokenSecret"]);
  const secrets = record["secrets"];
  if (
    secrets === null ||
    typeof secrets !== "object" ||
    typeof (secrets as { resolveBotToken?: unknown }).resolveBotToken !==
      "function"
  ) {
    failInvalid("options.secrets", "must provide resolveBotToken.");
  }
  let token: string;
  try {
    token = await (secrets as TelegramSecretResolver).resolveBotToken(
      secretReference,
    );
  } catch {
    // Deliberately no cause: a resolver error could carry a credential in its message.
    fail(
      "TELEGRAMINTEGRATION_INVALID_INPUT",
      "The Telegram bot token could not be resolved from the vault.",
      { field: "options.secrets" },
    );
  }
  validateTelegramBotToken(token);
  assertTelegramBotTokenNotCompromised(token);
  const extraDigest = record["extraCompromisedTokenSha256"];
  if (extraDigest !== undefined) {
    const digest = requireBoundedString(
      extraDigest,
      "options.extraCompromisedTokenSha256",
      64,
    ).toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(digest)) {
      failInvalid(
        "options.extraCompromisedTokenSha256",
        "must be a lowercase SHA-256 hex digest.",
      );
    }
    assertTelegramBotTokenNotCompromised(token, digest);
  }
  logSafely(
    (record["logger"] as DatabaseLogger | undefined) ?? {
      info: () => undefined,
    },
    "info",
    `${TELEGRAM_LOG_MARKERS.tokenGuard} Bot credentials passed the rotation guard.`,
  );
  // The token is intentionally not retained after this guard: the injected bot port owns its
  // transport credential, and no service object, log line or error carries the value.
  const clock = (record["clock"] as Clock | undefined) ?? SYSTEM_CLOCK;
  const logger =
    (record["logger"] as DatabaseLogger | undefined) ?? {
      info: () => undefined,
    };
  const idGenerator =
    (record["idGenerator"] as IdGenerator | undefined) ??
    (() => randomUUID());
  const updateSource = record["updateSource"] as TelegramUpdateSource;
  requireFunction(updateSource.fetchUpdates, "options.updateSource.fetchUpdates");
  if (
    updateSource.mode !== profile.updateMode
  ) {
    failInvalid(
      "options.updateSource.mode",
      "must match the approved profile update mode.",
    );
  }
  const notifications = record[
    "notifications"
  ] as TelegramNotificationDispatchPort;
  requireFunction(
    notifications.dispatchDue,
    "options.notifications.dispatchDue",
  );
  const runtime: TelegramRuntime = {
    profile,
    links: record["links"] as TelegramLinkRepository,
    history: record["history"] as TelegramHistoryRepository,
    employees: record["employees"] as TelegramEmployeeDirectoryPort,
    approvals: record["approvals"] as TelegramApprovalPort,
    media: record["media"] as TelegramMediaPort,
    bot: record["bot"] as TelegramBotApiClient,
    clock,
    logger,
    idGenerator,
    startTokenTtlMinutes:
      record["startTokenTtlMinutes"] === undefined
        ? DEFAULT_START_TOKEN_TTL_MINUTES
        : requireInteger(
            record["startTokenTtlMinutes"],
            "options.startTokenTtlMinutes",
            1,
            MAX_START_TOKEN_TTL_MINUTES,
          ),
    maxSendAttempts:
      record["maxSendAttempts"] === undefined
        ? DEFAULT_NOTIFICATION_MAX_ATTEMPTS
        : requireInteger(
            record["maxSendAttempts"],
            "options.maxSendAttempts",
            1,
            MAX_NOTIFICATION_MAX_ATTEMPTS,
          ),
    retryDelay:
      (record["retryDelay"] as
        | ((attempt: number, error: TelegramBotApiError) => Promise<void>)
        | undefined) ?? defaultRetryDelay,
    source: () => updateSource,
  };
  requireFunction(runtime.links.bindChat, "options.links.bindChat");
  requireFunction(
    runtime.links.createStartToken,
    "options.links.createStartToken",
  );
  requireFunction(runtime.links.findStartToken, "options.links.findStartToken");
  requireFunction(
    runtime.links.findLinkByChatId,
    "options.links.findLinkByChatId",
  );
  requireFunction(
    runtime.links.findLinkByEmployee,
    "options.links.findLinkByEmployee",
  );
  requireFunction(runtime.links.deleteLink, "options.links.deleteLink");
  requireFunction(runtime.history.append, "options.history.append");
  const deliveryLedger = record["deliveryLedger"] as TelegramDeliveryLedger;
  requireFunction(
    deliveryLedger.findDelivered,
    "options.deliveryLedger.findDelivered",
  );
  requireFunction(
    deliveryLedger.markDelivered,
    "options.deliveryLedger.markDelivered",
  );
  requireFunction(
    runtime.employees.resolveEmployee,
    "options.employees.resolveEmployee",
  );
  requireFunction(
    runtime.approvals.applyDecision,
    "options.approvals.applyDecision",
  );
  requireFunction(runtime.media.download, "options.media.download");
  requireFunction(runtime.bot.sendMessage, "options.bot.sendMessage");
  requireFunction(runtime.bot.sendMedia, "options.bot.sendMedia");
  requireFunction(
    runtime.bot.answerCallbackQuery,
    "options.bot.answerCallbackQuery",
  );

  const history = createTelegramHistoryService(runtime);
  const links = createChatLinkService(runtime);
  const approvals = createApprovalCommandHandler(runtime, history);
  const bot = createTelegramBotService(runtime, history, approvals);
  const sender = createTelegramNotificationSender({
    bot: runtime.bot,
    links: runtime.links,
    history,
    ledger: deliveryLedger,
    clock,
    logger,
    maxAttempts: runtime.maxSendAttempts,
    retryDelay: runtime.retryDelay,
  });
  const notificationsConsumer: TelegramNotificationConsumer = Object.freeze({
    sender,
    dispatchQueued: async (input?: {
      readonly at?: Date;
      readonly limit?: number;
    }): Promise<NotificationDispatchResult> => {
      const result = await notifications.dispatchDue(input);
      logSafely(
        logger,
        "info",
        `${TELEGRAM_LOG_MARKERS.dispatchQueue} Notification queue dispatched.`,
      );
      return result;
    },
  });
  return Object.freeze({
    bot,
    links,
    approvals,
    history,
    notifications: notificationsConsumer,
  });
}

// ---------------------------------------------------------------------------
// In-memory fakes (deterministic; no network, no timers)
// ---------------------------------------------------------------------------

export interface InMemoryTelegramLinkRepositoryOptions {
  readonly startTokens?: readonly TelegramStartTokenRecord[];
  readonly links?: readonly TelegramChatLink[];
}

export interface InMemoryTelegramLinkRepository extends TelegramLinkRepository {
  readonly startTokenCount: () => number;
  readonly linkCount: () => number;
  readonly links: () => readonly TelegramChatLink[];
}

export function createInMemoryTelegramLinkRepository(
  options: InMemoryTelegramLinkRepositoryOptions = {},
): InMemoryTelegramLinkRepository {
  const tokens = new Map<string, TelegramStartTokenRecord>();
  for (const token of options.startTokens ?? []) {
    tokens.set(token.tokenHash, Object.freeze({ ...token }));
  }
  const byChat = new Map<string, TelegramChatLink>();
  const byEmployee = new Map<string, TelegramChatLink>();
  const employeeKey = (
    tenantId: string,
    employeeId: string,
    employeeKind: TelegramEmployeeKind,
  ): string => `${tenantId}\u0000${employeeId}\u0000${employeeKind}`;
  for (const link of options.links ?? []) {
    byChat.set(link.chatId, link);
    byEmployee.set(
      employeeKey(link.tenantId, link.employeeId, link.employeeKind),
      link,
    );
  }
  return Object.freeze({
    createStartToken: async (record: TelegramStartTokenRecord): Promise<void> => {
      tokens.set(record.tokenHash, Object.freeze({ ...record }));
    },
    findStartToken: async (tokenHash: string) =>
      tokens.get(tokenHash) ?? null,
    bindChat: async (input: TelegramBindChatInput): Promise<TelegramBindOutcome> => {
      const token = tokens.get(input.tokenHash);
      if (token === undefined) {
        return Object.freeze({ status: "token-missing" as const });
      }
      if (
        token.tenantId !== input.tenantId ||
        token.employeeId !== input.employeeId ||
        token.employeeKind !== input.employeeKind
      ) {
        return Object.freeze({ status: "token-missing" as const });
      }
      if (token.usedAt !== null) {
        return Object.freeze({ status: "token-consumed" as const });
      }
      const chatLink = byChat.get(input.chatId);
      if (chatLink !== undefined && chatLink.employeeId !== input.employeeId) {
        return Object.freeze({
          status: "chat-conflict" as const,
          link: chatLink,
        });
      }
      const existingEmployee = byEmployee.get(
        employeeKey(input.tenantId, input.employeeId, input.employeeKind),
      );
      if (
        existingEmployee !== undefined &&
        existingEmployee.chatId !== input.chatId
      ) {
        return Object.freeze({
          status: "employee-conflict" as const,
          link: existingEmployee,
        });
      }
      const link: TelegramChatLink = Object.freeze({
        chatId: input.chatId,
        tenantId: input.tenantId,
        employeeId: input.employeeId,
        employeeKind: input.employeeKind,
        telegramDisplayName: input.telegramDisplayName,
        boundByActorId: token.issuedByActorId,
        boundAt: input.boundAt,
      });
      tokens.set(
        input.tokenHash,
        Object.freeze({
          ...token,
          usedAt: input.boundAt,
          usedChatId: input.chatId,
        }),
      );
      byChat.set(input.chatId, link);
      byEmployee.set(
        employeeKey(input.tenantId, input.employeeId, input.employeeKind),
        link,
      );
      return Object.freeze({ status: "linked" as const, link });
    },
    findLinkByChatId: async (chatId: string) => byChat.get(chatId) ?? null,
    findLinkByEmployee: async (input: {
      readonly tenantId: string;
      readonly employeeId: string;
      readonly employeeKind: TelegramEmployeeKind;
    }) =>
      byEmployee.get(
        employeeKey(input.tenantId, input.employeeId, input.employeeKind),
      ) ?? null,
    deleteLink: async (input: {
      readonly tenantId: string;
      readonly employeeId: string;
      readonly employeeKind: TelegramEmployeeKind;
    }): Promise<boolean> => {
      const key = employeeKey(
        input.tenantId,
        input.employeeId,
        input.employeeKind,
      );
      const link = byEmployee.get(key);
      if (link === undefined) {
        return false;
      }
      byEmployee.delete(key);
      byChat.delete(link.chatId);
      return true;
    },
    startTokenCount: () => tokens.size,
    linkCount: () => byChat.size,
    links: () => Object.freeze([...byChat.values()]),
  });
}

export interface InMemoryTelegramHistoryRepository
  extends TelegramHistoryRepository {
  readonly records: () => readonly TelegramHistoryRecord[];
  readonly approvals: () => readonly TelegramApprovalLedgerRecord[];
}

export function createInMemoryTelegramHistoryRepository(): InMemoryTelegramHistoryRepository {
  const updates = new Set<string>();
  const records: TelegramHistoryRecord[] = [];
  const approvals = new Map<string, TelegramApprovalLedgerRecord>();
  return Object.freeze({
    hasUpdate: async (updateId: string) => updates.has(updateId),
    append: async (record: TelegramHistoryRecord): Promise<boolean> => {
      if (record.updateId !== null) {
        if (updates.has(record.updateId)) {
          return false;
        }
        updates.add(record.updateId);
      }
      records.push(Object.freeze({ ...record }));
      return true;
    },
    findApproval: async (callbackId: string) =>
      approvals.get(callbackId) ?? null,
    recordApproval: async (record: TelegramApprovalLedgerRecord): Promise<void> => {
      approvals.set(record.callbackId, Object.freeze({ ...record }));
    },
    listByEmployee: async (input: {
      readonly tenantId: string;
      readonly employeeId: string;
      readonly limit: number;
    }) =>
      Object.freeze(
        records
          .filter(
            (record) =>
              record.tenantId === input.tenantId &&
              record.employeeId === input.employeeId,
          )
          .slice(-input.limit),
      ),
    records: () => Object.freeze([...records]),
    approvals: () => Object.freeze([...approvals.values()]),
  });
}

export interface InMemoryTelegramDeliveryLedger extends TelegramDeliveryLedger {
  readonly records: () => readonly TelegramDeliveryRecord[];
}

export function createInMemoryTelegramDeliveryLedger(): InMemoryTelegramDeliveryLedger {
  const records = new Map<string, TelegramDeliveryRecord>();
  return Object.freeze({
    findDelivered: async (deliveryKey: string) =>
      records.get(deliveryKey) ?? null,
    markDelivered: async (record: TelegramDeliveryRecord): Promise<void> => {
      records.set(record.deliveryKey, Object.freeze({ ...record }));
    },
    records: () => Object.freeze([...records.values()]),
  });
}

export interface InMemoryTelegramBotClient extends TelegramBotApiClient {
  readonly sentMessages: () => readonly TelegramSendMessageInput[];
  readonly sentMedia: () => readonly TelegramSendMediaInput[];
  readonly answers: () => readonly TelegramAnswerCallbackInput[];
  readonly failNextMessage: (error: TelegramBotApiError) => void;
  readonly failNextMedia: (error: TelegramBotApiError) => void;
}

export function createInMemoryTelegramBotClient(): InMemoryTelegramBotClient {
  const messages: TelegramSendMessageInput[] = [];
  const media: TelegramSendMediaInput[] = [];
  const answers: TelegramAnswerCallbackInput[] = [];
  const messageFailures: TelegramBotApiError[] = [];
  const mediaFailures: TelegramBotApiError[] = [];
  let counter = 0;
  const nextId = (): string => {
    counter += 1;
    return `tg-message-${counter}`;
  };
  return Object.freeze({
    sendMessage: async (
      input: TelegramSendMessageInput,
    ): Promise<TelegramSentMessage> => {
      const failure = messageFailures.shift();
      if (failure !== undefined) {
        throw failure;
      }
      messages.push(Object.freeze({ ...input }));
      return Object.freeze({ messageId: nextId() });
    },
    sendMedia: async (
      input: TelegramSendMediaInput,
    ): Promise<TelegramSentMessage> => {
      const failure = mediaFailures.shift();
      if (failure !== undefined) {
        throw failure;
      }
      media.push(Object.freeze({ ...input }));
      return Object.freeze({ messageId: nextId() });
    },
    answerCallbackQuery: async (
      input: TelegramAnswerCallbackInput,
    ): Promise<void> => {
      answers.push(Object.freeze({ ...input }));
    },
    sentMessages: () => Object.freeze([...messages]),
    sentMedia: () => Object.freeze([...media]),
    answers: () => Object.freeze([...answers]),
    failNextMessage: (error: TelegramBotApiError): void => {
      messageFailures.push(error);
    },
    failNextMedia: (error: TelegramBotApiError): void => {
      mediaFailures.push(error);
    },
  });
}

export interface InMemoryTelegramUpdateSource extends TelegramUpdateSource {
  readonly push: (updates: readonly unknown[]) => void;
  readonly calls: () => number;
}

export function createInMemoryTelegramUpdateSource(
  mode: "polling" | "webhook" = "polling",
): InMemoryTelegramUpdateSource {
  const batches: unknown[][] = [];
  let offset = 0;
  let calls = 0;
  return Object.freeze({
    mode,
    fetchUpdates: async () => {
      calls += 1;
      const updates = batches.shift() ?? [];
      offset += updates.length;
      return Object.freeze({
        updates: Object.freeze(updates),
        nextOffset: String(offset),
      });
    },
    push: (updates: readonly unknown[]): void => {
      batches.push([...updates]);
    },
    calls: () => calls,
  });
}

export function createInMemoryTelegramSecretResolver(
  token: string,
): TelegramSecretResolver {
  return Object.freeze({
    resolveBotToken: async (reference: TelegramSecretVaultReference) => {
      requireSecretReference(reference);
      return token;
    },
  });
}

export interface InMemoryTelegramEmployeeDirectory
  extends TelegramEmployeeDirectoryPort {
  readonly upsert: (employee: TelegramEmployeeRef) => void;
}

export function createInMemoryTelegramEmployeeDirectory(
  employees: readonly TelegramEmployeeRef[] = [],
): InMemoryTelegramEmployeeDirectory {
  const byKey = new Map<string, TelegramEmployeeRef>();
  const key = (
    tenantId: string,
    employeeId: string,
    employeeKind: TelegramEmployeeKind,
  ): string => `${tenantId}\u0000${employeeId}\u0000${employeeKind}`;
  for (const employee of employees) {
    byKey.set(
      key(employee.tenantId, employee.employeeId, employee.employeeKind),
      employee,
    );
  }
  return Object.freeze({
    resolveEmployee: async (input: {
      readonly tenantId: string;
      readonly employeeId: string;
      readonly employeeKind: TelegramEmployeeKind;
    }) =>
      byKey.get(
        key(input.tenantId, input.employeeId, input.employeeKind),
      ) ?? null,
    upsert: (employee: TelegramEmployeeRef): void => {
      byKey.set(
        key(employee.tenantId, employee.employeeId, employee.employeeKind),
        employee,
      );
    },
  });
}

export interface InMemoryTelegramMediaFile extends TelegramDownloadedMedia {
  readonly attachmentId: string;
  readonly uuid: string;
  readonly tenantId: string;
}

export interface InMemoryTelegramMediaPort extends TelegramMediaPort {
  readonly files: () => readonly InMemoryTelegramMediaFile[];
}

export function createInMemoryTelegramMediaPort(
  files: readonly InMemoryTelegramMediaFile[] = [],
  options: { readonly denyUnlessPermission?: TelegramPermission } = {},
): InMemoryTelegramMediaPort {
  const stored = [...files];
  return Object.freeze({
    download: async (
      actor: TelegramActor,
      locator: TelegramAttachmentLocator,
    ): Promise<TelegramDownloadedMedia> => {
      const permission = options.denyUnlessPermission;
      if (permission !== undefined && !actor.permissions.includes(permission)) {
        throw new Error("attachment-access-denied");
      }
      const file = stored.find((entry) =>
        "attachmentId" in locator
          ? entry.attachmentId === locator.attachmentId
          : entry.uuid === locator.uuid,
      );
      if (file === undefined || file.tenantId !== actor.employerId) {
        throw new Error("attachment-access-denied");
      }
      return Object.freeze({
        bytes: file.bytes,
        filename: file.filename,
        contentType: file.contentType,
        sizeBytes: file.sizeBytes,
        checksumSha256: file.checksumSha256,
      });
    },
    files: () => Object.freeze([...stored]),
  });
}

export interface InMemoryTelegramApprovalPortOptions {
  readonly documents: readonly TelegramApprovalDocument[];
  /** Return true when the actor may change the document; the composition adapter mirrors M-021/M-022. */
  readonly authorize: (input: {
    readonly actor: TelegramApprovalActor;
    readonly document: TelegramApprovalDocument;
    readonly decision: TelegramApprovalDecision;
  }) => boolean;
}

export interface InMemoryTelegramApprovalPort extends TelegramApprovalPort {
  readonly applied: () => readonly TelegramApprovalDecisionInput[];
  readonly documents: () => readonly TelegramApprovalDocument[];
}

export function createInMemoryTelegramApprovalPort(
  options: InMemoryTelegramApprovalPortOptions,
): InMemoryTelegramApprovalPort {
  const documents = options.documents.map((document) =>
    Object.freeze({ ...document }),
  );
  const applied: TelegramApprovalDecisionInput[] = [];
  return Object.freeze({
    resolveDocument: async (input: {
      readonly tenantId: string;
      readonly documentKind: TelegramApprovalDocumentKind;
      readonly displayNumber: string;
    }) =>
      documents.find(
        (document) =>
          document.kind === input.documentKind &&
          document.displayNumber === input.displayNumber,
      ) ?? null,
    applyDecision: async (
      input: TelegramApprovalDecisionInput,
    ): Promise<TelegramApprovalDecisionResult> => {
      if (!options.authorize(input)) {
        throw new TelegramApprovalError("POLICY_VIOLATION");
      }
      applied.push(Object.freeze({ ...input }));
      return Object.freeze({
        applied: true,
        status: input.decision === "approve" ? "СогласованиеБюджета" : "Аннулирован",
      });
    },
    applied: () => Object.freeze([...applied]),
    documents: () => Object.freeze([...documents]),
  });
}
