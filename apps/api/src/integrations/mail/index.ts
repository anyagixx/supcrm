// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Synchronize inbound mail and send queued outbound mail through configurable SMTP, IMAP and POP3 mailboxes.
// SCOPE: Parity-first SUP 2.05 mail integration derived from read-only
//        sup_conf_xml/Catalogs/ПочтовыеЯщики.xml (ИспользоватьIMAP, SSLIMAP, ПортIMAP,
//        АдресIMAPСервера, ПользовательIMAP, ПарольIMAP, ПочтовыйЯщикIMAPВходящие/Исходящие,
//        Email, ТаймаутИнтернетПочты, POP3/SMTP addresses, ports, users and passwords,
//        АутентификацияSMTP), Documents/ВходящиеПисьма.xml (Отправитель, Тема, Текст,
//        ВидСодержимого, Идентификатор, ПочтовыйЯщикIMAP, ПочтовыйЯщик, Прочитано, Задачи),
//        Documents/ИсходящиеПисьма.xml (Тема, ПочтовыйЯщик, Получатель, Содержимое, Текст,
//        ДатаВремяОтправки, Отправлено, Идентификатор, ПочтовыйЯщикIMAP, ВидСодержимого),
//        CommonModules/РаботаСПочтой (profile assembly, IMAP/POP3 selection, inbound dedupe by
//        stored Идентификатор across both letter documents, HTML/plain body selection, cid-image
//        extraction into ПрисоединенныеФайлы with ТипФайла=ФайлКартинкиСообщения and normal
//        attachments with ТипФайла=ФайлСообщения, SMTP send plus Sent/Outbox copy, bulk send of
//        ДатаВремяОтправки < now and Отправлено=false) and ScheduledJobs/ПочтовыйКлиент (repeating
//        mail-client job; the approved plan keeps the declared one-minute dispatch cadence).
//        Mailbox configuration keeps protocol settings, addresses and opaque vault references only;
//        raw passwords, tokens and connection strings are rejected in config, records, DTOs and logs.
//        Separate inbound and outbound capability flags select the enabled direction per mailbox.
//        Inbound fetch via injected IMAP/POP3 reader ports, RFC 5322 parsing (headers, from/to/cc,
//        subject, date, plain/HTML bodies and attachments with size/count/body limits), M-044 HTML
//        sanitization, one correspondence record per provider message id, replay-safe insertion by
//        provider id, M-044 attachment uploads under separate owner authorization and durable fetch
//        progress. Outbound dispatch takes due queued letters, renders an SMTP envelope, passes a
//        stable idempotency key, marks sent only after an explicit provider acceptance receipt,
//        retries transient transport failures with bounded exponential backoff, records only bounded
//        error codes and never re-sends an accepted message. A narrow M-040 notification dispatch
//        port can resolve the mailbox for queued notification email and a bridge emits M-040's
//        NotificationChannelError so the M-040 dispatcher keeps ownership of notification retries.
//        Canonical M-003 thirteen-permission vocabulary only (ad-hoc permissions fail closed),
//        service actors only for internal sync/send, internal/service actors only for configuration
//        reads, and no client-facing access to mail configuration. Typed MAILINTEGRATION_* errors
//        and marker-only logging without addresses, subjects, bodies, attachment names or secrets.
// DEPENDS: M-003 canonical 13-permission vocabulary (mirrored structurally so no Node-only
//          credential code enters this module); M-012 MailboxView/SecretReference/parseSecretReference
//          for vault-only mailbox configuration; M-040 NotificationEmailDeliveryRequest and
//          NotificationChannelError for the notification-email bridge (outbox/retry ownership stays
//          in M-040); M-044 AttachmentService/RichTextService shapes for sanitized bodies and
//          separately authorized attachment persistence/download. Clock, id generator, logger,
//          repositories, reader/sender ports and vault resolver are injected; in-memory adapters
//          exist for deterministic tests. No real network call is made by this module.
// LINKS: docs/modules/M-041.xml; docs/verification/V-M-041.xml; UC-015, ADR-1, ADR-2.
// END_MODULE_CONTRACT

// START_MODULE_MAP
// MailIntegrationError/MAIL_INTEGRATION_ERROR_CODES -> typed closed failure surface with bounded reasons.
// MailTransportError/MAIL_TRANSPORT_ERROR_CODES -> bounded provider-agnostic SMTP failure codes (never raw provider text).
// MailActor/MAIL_PERMISSIONS/requireMailActor -> canonical 13-permission gate, service-only internal operations, no client configuration access.
// MailboxConfiguration/createMailboxConfiguration -> dump-derived mailbox record with vault references and separate inbound/outbound flags.
// MailboxConfigurationView/createMailboxConfigurationView -> secret-free internal projection with credential reference ids only.
// createMailboxConfigurationFromView -> M-012 MailboxView adapter for composition.
// MailAddress/MailHeaders/ParsedInboundMessage/parseInboundMessage -> RFC 5322 header, address, date, body and attachment parsing with limits.
// InboundCorrespondenceRecord/OutboundMessageRecord -> dump correspondence aggregates for ВходящиеПисьма/ИсходящиеПисьма.
// MailboxRepository/MailMessageRepository -> async PostgreSQL-ready ports plus durable sync progress and outbound queue state.
// MailboxCredentialProvider/MailCredentialLease -> opaque vault lease port; no secret value crosses the boundary.
// MailboxReaderPort/SmtpSenderPort/MailAttachmentPort -> injected IMAP/POP3 readers, SMTP sender and M-044 attachment boundary.
// MessageDeduplicator/createMessageDeduplicator -> stable inbound provider-id and outbound idempotency keys.
// MailSyncService -> inbound fetch/parse/sanitize/deduplicate/attachment/progress pipeline (marker BLOCK_FETCH_MESSAGES).
// MailSendService -> outbound claim/render/send/receipt/retry pipeline and M-040 notification email bridge (marker BLOCK_SEND_QUEUED).
// MailboxConfigurationService -> internal-only configuration reads; clients are denied before any record is loaded.
// MailNotificationDispatchPort/createNotificationEmailSender -> M-040-compatible notification target resolution and error bridge.
// createInMemoryMailboxRepository/createInMemoryMailMessageRepository -> deterministic repository fakes with version and uniqueness enforcement.
// createInMemoryMailboxCredentialProvider/createCapturingMailLogger -> vault lease and marker-only log test adapters.
// createMailIntegration -> composition root returning configuration, sync, send, credentials and deduplicator.
// END_MODULE_MAP

// START_CHANGE_SUMMARY
// 2026-11-28 | M-041 initial implementation. Dump evidence (read-only sup_conf_xml):
// - Catalogs/ПочтовыеЯщики.xml: IMAP enabled/SSL/port/server/user/password, incoming/outgoing
//   IMAP folders, Email, internet-mail timeout, POP3 and SMTP servers/ports/users/passwords,
//   SMTP authentication enum {Нет, ПолучатьССервера, РучнаяНастройка}. The catalog has no owner
//   attribute; ownership stays deferred (M-012 note-2).
// - Documents/ВходящиеПисьма.xml and ИсходящиеПисьма.xml: correspondence fields match the record
//   shapes below (sender/recipient, subject, text, content kind {Текст, HTML}, provider identifier,
//   IMAP folder path, mailbox, sent flag and send timestamp).
// - CommonModules/РаботаСПочтой/Ext/Module.bsl: ПолучитьПрофиль reads the catalog fields and forces
//   SMTP SSL; ПолучитьНовыеПисьма chooses IMAP when ИспользоватьIMAP is true, otherwise POP3;
//   dedupe compares the stored Идентификатор of both letter documents for the mailbox; messages from
//   IMAP Sent/Outbox become outgoing letters; HTML bodies are preferred and cid images are stored as
//   ФайлКартинкиСообщения while other attachments are ФайлСообщения; each message is written in its
//   own transaction; ОтправитьПисьмо sends over SMTP with a Sent/Outbox IMAP copy and records the
//   provider identifier; МассоваяОтправкаПисем sends letters whose ДатаВремяОтправки is due and
//   Отправлено=false and marks Отправлено only after a successful send.
// - ScheduledJobs/ПочтовыйКлиент/Ext/Schedule.xml: repeating mail-client job; the approved plan keeps
//   the one-minute dispatch cadence from the module contract (the dump schedule declares a repeat
//   period without an explicit unit, so job wiring remains M-055's responsibility).
// Implementation notes: raw credentials never enter the module; credentials are opaque leases from
// the injected vault-reference provider. Inbound correspondence is keyed by (tenant, mailbox,
// provider message id) and replay returns the committed record without re-uploading attachments.
// Attachments are uploaded through M-044 with owner incomingLetter and stable source keys; M-044
// performs its own owner/actor authorization. Outbound claims are optimistic-version transitions
// from queued/retrying to sending before SMTP, so a replayed dispatch cannot send twice; the stable
// idempotency key is also handed to the provider for at-least-once recovery. Deferred: real
// IMAP/POP3/SMTP network adapters, M-012 mailbox composition (ownership/tenant binding), M-055 job
// scheduling and cadence, M-040 notification outbox persistence (the bridge only carries the sender
// contract), scripted migration of existing letters/attachments, exact 1C HTML wrapper and cid
// rewriting (M-044 sanitization deliberately drops img tags), outbound rich-text formatted documents
// beyond HTML/text, Sent/Outbox upload copies, multi-folder/Sent-document ingestion, and attachment
// orphan garbage collection after a partially failed message.
// END_CHANGE_SUMMARY

import { toUtcTimestamp } from "@sup/data/foundation";
import type {
  Clock,
  DatabaseLogger,
  IdGenerator,
  UtcTimestamp,
} from "@sup/data/foundation";
import {
  parseSecretReference,
  type MailboxView,
  type SecretReference,
  type SmtpAuthentication,
} from "@sup/domain/infrastructure";
import type {
  AttachedFileType,
  FilesActor,
  SanitizedRichText,
} from "@sup/domain/files";
import {
  NotificationChannelError,
} from "@sup/domain/notifications";
import type {
  NotificationEmailDeliveryRequest,
  NotificationEmailSender,
} from "@sup/domain/notifications";

// ---------------------------------------------------------------------------
// Failure surface
// ---------------------------------------------------------------------------

export const MAIL_INTEGRATION_ERROR_CODES = Object.freeze([
  "MAILINTEGRATION_INVALID_INPUT",
  "MAILINTEGRATION_POLICY_VIOLATION",
  "MAILINTEGRATION_CREDENTIAL_UNAVAILABLE",
  "MAILINTEGRATION_CONFIGURATION_DISABLED",
  "MAILINTEGRATION_NOT_FOUND",
  "MAILINTEGRATION_DUPLICATE_MESSAGE",
  "MAILINTEGRATION_VERSION_CONFLICT",
  "MAILINTEGRATION_TRANSPORT_FAILURE",
  "MAILINTEGRATION_ATTACHMENT_REJECTED",
  "MAILINTEGRATION_SIZE_LIMIT_EXCEEDED",
] as const);

export type MailIntegrationErrorCode =
  (typeof MAIL_INTEGRATION_ERROR_CODES)[number];

export interface MailIntegrationErrorOptions {
  readonly field?: string | null;
  readonly reason?: string | null;
  readonly cause?: unknown;
}

export class MailIntegrationError extends Error {
  readonly code: MailIntegrationErrorCode;
  readonly field: string | null;
  readonly reason: string | null;
  override readonly cause: unknown;

  constructor(
    code: MailIntegrationErrorCode,
    message: string,
    options: MailIntegrationErrorOptions = {},
  ) {
    super(message);
    this.name = new.target.name;
    this.code = code;
    this.field = options.field ?? null;
    this.reason = options.reason ?? null;
    this.cause = options.cause;
  }
}

export function isMailIntegrationError(
  value: unknown,
  code?: MailIntegrationErrorCode,
): value is MailIntegrationError {
  return (
    value instanceof MailIntegrationError &&
    (code === undefined || value.code === code)
  );
}

function failInvalid(field: string, reason: string): never {
  throw new MailIntegrationError(
    "MAILINTEGRATION_INVALID_INPUT",
    "The mail integration input is invalid.",
    { field, reason },
  );
}

function failPolicy(field: string, reason: string): never {
  throw new MailIntegrationError(
    "MAILINTEGRATION_POLICY_VIOLATION",
    "The mail integration policy denies the operation.",
    { field, reason },
  );
}

function failNotFound(field = "mailboxId"): never {
  throw new MailIntegrationError(
    "MAILINTEGRATION_NOT_FOUND",
    "The requested mailbox record was not found.",
    { field, reason: "not-found" },
  );
}

function failVersionConflict(): never {
  throw new MailIntegrationError(
    "MAILINTEGRATION_VERSION_CONFLICT",
    "The message was modified concurrently; reload and retry.",
    { field: "expectedVersion", reason: "version-conflict" },
  );
}

// ---------------------------------------------------------------------------
// Canonical M-003 vocabulary and actor policy
// ---------------------------------------------------------------------------

/** Exact canonical M-003 permission vocabulary (thirteen values), mirrored structurally. */
export const MAIL_PERMISSIONS = Object.freeze([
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

export type MailPermission = (typeof MAIL_PERMISSIONS)[number];

const MAIL_PERMISSION_SET: ReadonlySet<string> = new Set(MAIL_PERMISSIONS);

/**
 * The dump has no mail-specific permission. M-012 governs mailbox writes with user:manage, so the
 * same canonical permission gates mail configuration and internal sync/send; no ad-hoc mail
 * permission is ever accepted.
 */
export const MAIL_ADMIN_PERMISSION: MailPermission = "user:manage";

/** Permission used by the internal file actor; incomingLetter owner writes require task:update. */
const MAIL_FILE_PERMISSIONS: readonly MailPermission[] = Object.freeze([
  "task:read",
  "task:update",
  "user:manage",
]);

export type MailActorKind = "service" | "internal" | "client";

export interface MailActor {
  readonly id: string;
  readonly kind: MailActorKind;
  readonly tenantId: string;
  /** Untrusted claims validated against the canonical M-003 vocabulary on every call. */
  readonly permissions: readonly string[];
}

export type MailActorOperation = "configuration" | "internal";

function requireMailActor(value: unknown, operation: MailActorOperation): MailActor {
  const record = requireObject(value, "actor");
  assertAllowedKeys(record, ["id", "kind", "tenantId", "permissions"], "actor");
  const id = requireIdentifier(record["id"], "actor.id");
  const tenantId = requireIdentifier(record["tenantId"], "actor.tenantId");
  const kind = record["kind"];
  if (kind !== "service" && kind !== "internal" && kind !== "client") {
    failInvalid("actor.kind", "must be service, internal or client.");
  }
  const rawPermissions = record["permissions"];
  if (!Array.isArray(rawPermissions)) {
    failInvalid("actor.permissions", "must be an array.");
  }
  const permissions: string[] = [];
  for (const raw of rawPermissions) {
    if (typeof raw !== "string" || raw.length === 0) {
      failInvalid("actor.permissions", "must contain non-empty strings.");
    }
    if (!MAIL_PERMISSION_SET.has(raw)) {
      failPolicy("actor.permissions", "non-canonical-permission");
    }
    permissions.push(raw);
  }
  if (kind === "client") {
    failPolicy("actor.kind", "client-mail-access-denied");
  }
  if (operation === "internal" && kind !== "service") {
    failPolicy("actor.kind", "service-actor-required");
  }
  if (!permissions.includes(MAIL_ADMIN_PERMISSION)) {
    failPolicy("actor.permissions", "user-manage-required");
  }
  return Object.freeze({
    id,
    kind,
    tenantId,
    permissions: Object.freeze(permissions),
  });
}

function filesActorFor(actor: MailActor): FilesActor {
  return Object.freeze({
    id: `mail-service:${actor.id}`,
    kind: "internal" as const,
    employerId: actor.tenantId,
    roles: Object.freeze(["administrator"]),
    permissions: MAIL_FILE_PERMISSIONS,
    employeeId: null,
  });
}

// ---------------------------------------------------------------------------
// Limits, retry policy and log markers
// ---------------------------------------------------------------------------

export interface MailLimits {
  readonly maxMessagesPerFetch: number;
  readonly maxMessageBytes: number;
  readonly maxBodyBytes: number;
  readonly maxAttachmentsPerMessage: number;
  readonly maxAttachmentBytes: number;
  readonly maxTotalAttachmentBytes: number;
}

export interface MailRetryPolicy {
  readonly maxAttempts: number;
  readonly retryBackoffMs: number;
  readonly maxRetryBackoffMs: number;
}

export const DEFAULT_MAIL_LIMITS: MailLimits = Object.freeze({
  maxMessagesPerFetch: 100,
  maxMessageBytes: 25 * 1024 * 1024,
  maxBodyBytes: 2 * 1024 * 1024,
  maxAttachmentsPerMessage: 20,
  maxAttachmentBytes: 10 * 1024 * 1024,
  maxTotalAttachmentBytes: 25 * 1024 * 1024,
});

export const DEFAULT_MAIL_RETRY_POLICY: MailRetryPolicy = Object.freeze({
  maxAttempts: 5,
  retryBackoffMs: 30_000,
  maxRetryBackoffMs: 15 * 60_000,
});

export const MAIL_LOG_MARKERS = Object.freeze({
  fetchMessages: "[MailIntegration][MailSyncService][BLOCK_FETCH_MESSAGES]",
  sendQueued: "[MailIntegration][MailSendService][BLOCK_SEND_QUEUED]",
  mapMessage: "[MailIntegration][MailSyncService][BLOCK_MAP_MESSAGE]",
  sanitizeBody: "[MailIntegration][MailSyncService][BLOCK_SANITIZE_BODY]",
  storeAttachment: "[MailIntegration][MailSyncService][BLOCK_STORE_ATTACHMENT]",
  dedupeMessage: "[MailIntegration][MessageDeduplicator][BLOCK_DEDUPE_MESSAGE]",
  resolveCredential:
    "[MailIntegration][MailboxCredentialProvider][BLOCK_RESOLVE_CREDENTIAL]",
  claimMessage: "[MailIntegration][MailSendService][BLOCK_CLAIM_MESSAGE]",
  retryMessage: "[MailIntegration][MailSendService][BLOCK_RETRY_MESSAGE]",
  messageFailed: "[MailIntegration][MailSyncService][BLOCK_MESSAGE_FAILED]",
  transportFailed:
    "[MailIntegration][MailTransport][BLOCK_TRANSPORT_FAILED]",
} as const);

export type MailLogger = DatabaseLogger;

function logMarker(
  logger: MailLogger,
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
    // Logging must never break mail processing.
  }
}

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

export type MailProtocol = "imap" | "pop3";

export interface MailConnectionParameters {
  readonly serverAddress: string;
  /** Decimal port text from the dump; null means the 1C default port. */
  readonly port: string | null;
  readonly user: string | null;
  readonly ssl: boolean;
  /** ТаймаутИнтернетПочты text; the dump declares no unit. */
  readonly timeout: string | null;
}

export interface MailProtocolConfig extends MailConnectionParameters {
  /** Opaque vault reference only; the module never receives the secret value. */
  readonly passwordRef: SecretReference | null;
}

export interface MailImapConfig extends MailProtocolConfig {
  readonly enabled: boolean;
  readonly incomingFolder: string;
  readonly outgoingFolder: string | null;
}

export interface MailSmtpConfig extends MailProtocolConfig {
  /** ВидНастройкиАутентификацииSMTP: Нет | ПолучатьССервера | РучнаяНастройка. */
  readonly authentication: SmtpAuthentication | null;
}

export interface MailboxConfiguration {
  readonly id: string;
  readonly tenantId: string;
  readonly displayName: string | null;
  readonly email: string;
  readonly inboundEnabled: boolean;
  readonly outboundEnabled: boolean;
  readonly internetMailTimeout: string | null;
  readonly imap: MailImapConfig | null;
  readonly pop3: MailProtocolConfig | null;
  readonly smtp: MailSmtpConfig | null;
  readonly version: bigint;
}

const MAILBOX_KEYS = Object.freeze([
  "id",
  "tenantId",
  "displayName",
  "email",
  "inboundEnabled",
  "outboundEnabled",
  "internetMailTimeout",
  "imap",
  "pop3",
  "smtp",
  "version",
] as const);

const IMAP_KEYS = Object.freeze([
  "enabled",
  "ssl",
  "port",
  "serverAddress",
  "user",
  "passwordRef",
  "incomingFolder",
  "outgoingFolder",
] as const);

const POP3_KEYS = Object.freeze([
  "ssl",
  "port",
  "serverAddress",
  "user",
  "passwordRef",
] as const);

const SMTP_KEYS = Object.freeze([
  "port",
  "serverAddress",
  "user",
  "passwordRef",
  "authentication",
] as const);

const EMAIL_PATTERN = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]{2,}$/;
const PORT_PATTERN = /^[0-9]{1,5}$/;
const TIMEOUT_PATTERN = /^[0-9]{1,5}(?:\.[0-9]+)?$/;
const CONTROL_PATTERN = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

const RAW_SECRET_PATTERNS: readonly RegExp[] = Object.freeze([
  /^Bearer\s+\S+/i,
  /^Basic\s+[A-Za-z0-9+/=]{8,}$/i,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /^[A-Za-z][A-Za-z0-9+.-]*:\/\/[^\s/:@]+:[^\s/@]+@/,
  /(?:^|[;\s])(?:password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|connectionstring)\s*[:=]/i,
  /^[A-Za-z0-9+/=_-]{40,}$/,
]);

function looksLikeRawSecret(value: string): boolean {
  return RAW_SECRET_PATTERNS.some((pattern) => pattern.test(value));
}

function assertNoRawSecretMaterial(value: unknown, field: string): void {
  if (typeof value === "string") {
    if (looksLikeRawSecret(value)) {
      failInvalid(field, "raw-credential-material-rejected");
    }
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((entry, index) =>
      assertNoRawSecretMaterial(entry, `${field}[${index}]`),
    );
    return;
  }
  if (typeof value === "object" && value !== null) {
    for (const [key, entry] of Object.entries(value)) {
      assertNoRawSecretMaterial(entry, `${field}.${key}`);
    }
  }
}

function requireObject(
  value: unknown,
  field: string,
): Readonly<Record<string, unknown>> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    failInvalid(field, "must-be-an-object");
  }
  return value as Readonly<Record<string, unknown>>;
}

function assertAllowedKeys(
  record: Readonly<Record<string, unknown>>,
  allowed: readonly string[],
  field: string,
): void {
  const allowedSet = new Set(allowed);
  for (const key of Object.keys(record)) {
    if (!allowedSet.has(key)) {
      failInvalid(`${field}.${key}`, "unsupported-field");
    }
  }
}

function requireBoundedString(
  value: unknown,
  field: string,
  maxLength: number,
): string {
  if (typeof value !== "string") {
    failInvalid(field, "must-be-a-string");
  }
  if (value.length === 0 || value.length > maxLength) {
    failInvalid(field, "must-be-a-bounded-non-empty-string");
  }
  if (CONTROL_PATTERN.test(value)) {
    failInvalid(field, "must-not-contain-control-characters");
  }
  return value;
}

function requireIdentifier(value: unknown, field: string): string {
  const text = requireBoundedString(value, field, 128).trim();
  if (text.length === 0) {
    failInvalid(field, "must-not-be-blank");
  }
  return text;
}

function nullableString(
  value: unknown,
  field: string,
  maxLength: number,
): string | null {
  if (value === undefined || value === null) return null;
  const text = requireBoundedString(value, field, maxLength).trim();
  return text.length === 0 ? null : text;
}

function requireBoolean(value: unknown, field: string): boolean {
  if (typeof value !== "boolean") {
    failInvalid(field, "must-be-a-boolean");
  }
  return value;
}

function optionalBoolean(value: unknown, field: string, fallback: boolean): boolean {
  if (value === undefined || value === null) return fallback;
  return requireBoolean(value, field);
}

function requirePort(value: unknown, field: string): string | null {
  if (value === undefined || value === null) return null;
  const text =
    typeof value === "number"
      ? String(value)
      : typeof value === "string"
        ? value.trim()
        : null;
  if (text === null || text.length === 0 || text === "0") return null;
  if (!PORT_PATTERN.test(text)) {
    failInvalid(field, "must-be-a-decimal-port");
  }
  const port = Number(text);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    failInvalid(field, "must-be-a-valid-tcp-port");
  }
  return text;
}

function readTimeout(value: unknown, field: string): string | null {
  if (value === undefined || value === null) return null;
  const text =
    typeof value === "number"
      ? String(value)
      : typeof value === "string"
        ? value.trim()
        : null;
  if (text === null || text.length === 0) return null;
  if (!TIMEOUT_PATTERN.test(text)) {
    failInvalid(field, "must-be-decimal-text");
  }
  return text;
}

function readSecretReference(
  value: unknown,
  field: string,
): SecretReference | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string" || value.length === 0) {
    failInvalid(field, "must-be-a-vault-reference");
  }
  try {
    return parseSecretReference(value, field);
  } catch {
    failInvalid(field, "must-be-an-opaque-vault-reference");
  }
}

function readVersion(value: unknown, field: string): bigint {
  if (value === undefined || value === null) return 0n;
  if (typeof value === "bigint") {
    if (value < 0n) failInvalid(field, "must-be-non-negative");
    return value;
  }
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value) || value < 0) {
      failInvalid(field, "must-be-a-non-negative-integer");
    }
    return BigInt(value);
  }
  if (typeof value === "string" && /^[0-9]+$/.test(value)) {
    return BigInt(value);
  }
  failInvalid(field, "must-be-a-non-negative-integer");
}

function readSmtpAuthentication(
  value: unknown,
  field: string,
): SmtpAuthentication | null {
  if (value === undefined || value === null) return null;
  const allowed: readonly SmtpAuthentication[] = Object.freeze([
    "Нет",
    "ПолучатьССервера",
    "РучнаяНастройка",
  ]);
  if (typeof value !== "string" || !allowed.includes(value as SmtpAuthentication)) {
    failInvalid(field, "must-be-a-canonical-smtp-authentication-value");
  }
  return value as SmtpAuthentication;
}

function normalizeConnection(
  record: Readonly<Record<string, unknown>>,
  field: string,
  timeout: string | null,
): MailConnectionParameters {
  const serverAddress = requireBoundedString(
    record["serverAddress"],
    `${field}.serverAddress`,
    253,
  ).trim();
  if (
    serverAddress.length === 0 ||
    /[\s/]/.test(serverAddress) ||
    serverAddress.includes("://")
  ) {
    failInvalid(`${field}.serverAddress`, "must-be-a-host-or-ip-address");
  }
  return Object.freeze({
    serverAddress,
    port: requirePort(record["port"], `${field}.port`),
    user: nullableString(record["user"], `${field}.user`, 256),
    ssl: false,
    timeout,
  });
}

function normalizeImap(
  value: unknown,
  timeout: string | null,
): MailImapConfig | null {
  if (value === undefined || value === null) return null;
  const record = requireObject(value, "mailbox.imap");
  assertAllowedKeys(record, IMAP_KEYS, "mailbox.imap");
  const base = normalizeConnection(record, "mailbox.imap", timeout);
  const incomingFolder =
    nullableString(record["incomingFolder"], "mailbox.imap.incomingFolder", 128) ??
    "INBOX";
  return Object.freeze({
    ...base,
    ssl: optionalBoolean(record["ssl"], "mailbox.imap.ssl", true),
    passwordRef: readSecretReference(
      record["passwordRef"],
      "mailbox.imap.passwordRef",
    ),
    enabled: optionalBoolean(record["enabled"], "mailbox.imap.enabled", true),
    incomingFolder,
    outgoingFolder: nullableString(
      record["outgoingFolder"],
      "mailbox.imap.outgoingFolder",
      128,
    ),
  });
}

function normalizePop3(
  value: unknown,
  timeout: string | null,
): MailProtocolConfig | null {
  if (value === undefined || value === null) return null;
  const record = requireObject(value, "mailbox.pop3");
  assertAllowedKeys(record, POP3_KEYS, "mailbox.pop3");
  const base = normalizeConnection(record, "mailbox.pop3", timeout);
  return Object.freeze({
    ...base,
    ssl: false,
    passwordRef: readSecretReference(
      record["passwordRef"],
      "mailbox.pop3.passwordRef",
    ),
  });
}

function normalizeSmtp(
  value: unknown,
  timeout: string | null,
): MailSmtpConfig | null {
  if (value === undefined || value === null) return null;
  const record = requireObject(value, "mailbox.smtp");
  assertAllowedKeys(record, SMTP_KEYS, "mailbox.smtp");
  const base = normalizeConnection(record, "mailbox.smtp", timeout);
  return Object.freeze({
    ...base,
    // РаботаСПочтой sets ИспользоватьSSLSMTP = Истина unconditionally.
    ssl: true,
    passwordRef: readSecretReference(
      record["passwordRef"],
      "mailbox.smtp.passwordRef",
    ),
    authentication: readSmtpAuthentication(
      record["authentication"],
      "mailbox.smtp.authentication",
    ),
  });
}

// START_CONTRACT: createMailboxConfiguration
// INPUTS: Untrusted mailbox configuration with addresses, protocol settings, separate
//         inbound/outbound flags and opaque vault:// password references only.
// OUTPUTS: Frozen MailboxConfiguration with validated protocol selection inputs.
// ERRORS: MAILINTEGRATION_INVALID_INPUT for unknown fields, raw credential material, malformed
//         addresses/ports/timeouts or an enabled direction without its protocol configuration.
// END_CONTRACT: createMailboxConfiguration
export function createMailboxConfiguration(input: unknown): MailboxConfiguration {
  // START_BLOCK_VALIDATE_MAILBOX_CONFIGURATION
  const record = requireObject(input, "mailbox");
  assertAllowedKeys(record, MAILBOX_KEYS, "mailbox");
  assertNoRawSecretMaterial(record, "mailbox");
  const id = requireIdentifier(record["id"], "mailbox.id");
  const tenantId = requireIdentifier(record["tenantId"], "mailbox.tenantId");
  const email = requireBoundedString(record["email"], "mailbox.email", 320).trim();
  if (!EMAIL_PATTERN.test(email)) {
    failInvalid("mailbox.email", "must-be-a-valid-email-address");
  }
  const inboundEnabled = requireBoolean(
    record["inboundEnabled"],
    "mailbox.inboundEnabled",
  );
  const outboundEnabled = requireBoolean(
    record["outboundEnabled"],
    "mailbox.outboundEnabled",
  );
  const internetMailTimeout = readTimeout(
    record["internetMailTimeout"],
    "mailbox.internetMailTimeout",
  );
  const imap = normalizeImap(record["imap"], internetMailTimeout);
  const pop3 = normalizePop3(record["pop3"], internetMailTimeout);
  const smtp = normalizeSmtp(record["smtp"], internetMailTimeout);
  if (inboundEnabled) {
    const hasImap = imap !== null && imap.enabled;
    const hasPop3 = pop3 !== null;
    if (!hasImap && !hasPop3) {
      failInvalid(
        "mailbox.inboundEnabled",
        "requires-enabled-imap-or-pop3-configuration",
      );
    }
  }
  if (outboundEnabled && smtp === null) {
    failInvalid("mailbox.outboundEnabled", "requires-smtp-configuration");
  }
  if (imap === null && pop3 === null && smtp === null) {
    failInvalid("mailbox", "must-declare-at-least-one-protocol");
  }
  return Object.freeze({
    id,
    tenantId,
    displayName: nullableString(record["displayName"], "mailbox.displayName", 200),
    email,
    inboundEnabled,
    outboundEnabled,
    internetMailTimeout,
    imap,
    pop3,
    smtp,
    version: readVersion(record["version"], "mailbox.version"),
  });
  // END_BLOCK_VALIDATE_MAILBOX_CONFIGURATION
}

export interface MailboxConfigurationView {
  readonly id: string;
  readonly tenantId: string;
  readonly displayName: string | null;
  readonly email: string;
  readonly inboundEnabled: boolean;
  readonly outboundEnabled: boolean;
  readonly inboundProtocol: MailProtocol | null;
  readonly inboundConnection: MailConnectionParameters | null;
  readonly inboundFolder: string | null;
  readonly inboundCredentialReference: string | null;
  readonly outboundConnection: MailConnectionParameters | null;
  readonly outboundAuthentication: SmtpAuthentication | null;
  readonly outboundCredentialReference: string | null;
  readonly version: bigint;
  readonly redactedFields: readonly string[];
}

function connectionView(
  config: MailProtocolConfig,
  ssl: boolean,
): MailConnectionParameters {
  return Object.freeze({
    serverAddress: config.serverAddress,
    port: config.port,
    user: config.user,
    ssl,
    timeout: config.timeout,
  });
}

export function createMailboxConfigurationView(
  config: MailboxConfiguration,
): MailboxConfigurationView {
  const inboundProtocol: MailProtocol | null =
    config.inboundEnabled
      ? config.imap !== null && config.imap.enabled
        ? "imap"
        : config.pop3 !== null
          ? "pop3"
          : null
      : null;
  const redacted: string[] = [];
  if (config.imap?.passwordRef) redacted.push("imap.passwordRef");
  if (config.pop3?.passwordRef) redacted.push("pop3.passwordRef");
  if (config.smtp?.passwordRef) redacted.push("smtp.passwordRef");
  return Object.freeze({
    id: config.id,
    tenantId: config.tenantId,
    displayName: config.displayName,
    email: config.email,
    inboundEnabled: config.inboundEnabled,
    outboundEnabled: config.outboundEnabled,
    inboundProtocol,
    inboundConnection:
      inboundProtocol === "imap" && config.imap !== null
        ? connectionView(config.imap, config.imap.ssl)
        : inboundProtocol === "pop3" && config.pop3 !== null
          ? connectionView(config.pop3, false)
          : null,
    inboundFolder:
      inboundProtocol === "imap" && config.imap !== null
        ? config.imap.incomingFolder
        : inboundProtocol === "pop3"
          ? "INBOX"
          : null,
    inboundCredentialReference:
      inboundProtocol === "imap"
        ? (config.imap?.passwordRef ?? null)
        : inboundProtocol === "pop3"
          ? (config.pop3?.passwordRef ?? null)
          : null,
    outboundConnection:
      config.smtp !== null ? connectionView(config.smtp, true) : null,
    outboundAuthentication: config.smtp?.authentication ?? null,
    outboundCredentialReference: config.smtp?.passwordRef ?? null,
    version: config.version,
    redactedFields: Object.freeze(redacted),
  });
}

/** Compose an M-012 mailbox projection into the M-041 configuration shape. */
export function createMailboxConfigurationFromView(
  view: MailboxView,
  tenantId: string,
  options: {
    readonly inboundEnabled: boolean;
    readonly outboundEnabled: boolean;
  },
): MailboxConfiguration {
  const record = requireObject(view, "mailboxView");
  return createMailboxConfiguration({
    id: record["id"],
    tenantId,
    displayName: record["name"],
    email: record["email"],
    inboundEnabled: options.inboundEnabled,
    outboundEnabled: options.outboundEnabled,
    internetMailTimeout: record["internetMailTimeout"],
    imap:
      record["imap"] === null || record["imap"] === undefined
        ? null
        : {
            ...(record["imap"] as Readonly<Record<string, unknown>>),
          },
    pop3:
      record["pop3"] === null || record["pop3"] === undefined
        ? null
        : {
            ...(record["pop3"] as Readonly<Record<string, unknown>>),
          },
    smtp:
      record["smtp"] === null || record["smtp"] === undefined
        ? null
        : {
            ...(record["smtp"] as Readonly<Record<string, unknown>>),
          },
    version: record["version"],
  });
}

// ---------------------------------------------------------------------------
// Mail message model
// ---------------------------------------------------------------------------

export interface MailAddress {
  readonly address: string;
  readonly name: string | null;
}

export interface MailHeaders {
  readonly messageId: string | null;
  readonly inReplyTo: string | null;
  readonly references: readonly string[];
}

export interface RawMailMessage {
  /** Provider uid (IMAP UID) or equivalent stable id; required for inbound dedupe. */
  readonly providerMessageId: string;
  /** IMAP folder or POP3 marker supplied by the reader adapter. */
  readonly folder: string;
  /** Provider receive instant (ISO 8601). */
  readonly receivedAt: string;
  /** RFC 5322 bytes, including headers. */
  readonly raw: Uint8Array;
}

export interface MailFetchCursor {
  readonly mailboxId: string;
  readonly protocol: MailProtocol;
  readonly lastProviderMessageId: string | null;
  readonly lastUid: string | null;
  readonly uidValidity: string | null;
  readonly lastFetchedAt: UtcTimestamp;
}

export interface MailFetchBatch {
  readonly messages: readonly RawMailMessage[];
  readonly nextCursor: MailFetchCursor;
}

export interface ParsedAttachment {
  readonly filename: string;
  readonly content: Uint8Array;
  readonly contentType: string;
  readonly contentId: string | null;
}

export type MailBodyKind = "Текст" | "HTML";

export interface ParsedInboundMessage {
  readonly providerMessageId: string;
  readonly folder: string;
  readonly headers: MailHeaders;
  readonly from: MailAddress | null;
  readonly to: readonly MailAddress[];
  readonly cc: readonly MailAddress[];
  readonly subject: string;
  readonly sentAt: UtcTimestamp;
  readonly receivedAt: UtcTimestamp;
  readonly bodyKind: MailBodyKind;
  readonly bodyText: string;
  readonly bodyHtml: string | null;
  readonly attachments: readonly ParsedAttachment[];
}

export type MailAttachedFileType = Extract<
  AttachedFileType,
  "ФайлСообщения" | "ФайлКартинкиСообщения"
>;

export interface InboundAttachmentLink {
  readonly attachmentId: string;
  readonly filename: string;
  readonly fileType: MailAttachedFileType;
  readonly sizeBytes: number;
  readonly imageId: string | null;
}

export interface InboundCorrespondenceRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly mailboxId: string;
  readonly kind: "incomingLetter";
  readonly providerMessageId: string;
  readonly providerFolder: string;
  readonly imapMailboxPath: string;
  readonly headers: MailHeaders;
  readonly from: MailAddress | null;
  readonly to: readonly MailAddress[];
  readonly cc: readonly MailAddress[];
  readonly subject: string;
  readonly sentAt: UtcTimestamp;
  readonly receivedAt: UtcTimestamp;
  readonly bodyKind: MailBodyKind;
  readonly bodyText: string;
  readonly bodyHtml: string | null;
  readonly attachments: readonly InboundAttachmentLink[];
  readonly sourceKey: string;
  readonly createdAt: UtcTimestamp;
}

export type MailOutboundState =
  | "queued"
  | "sending"
  | "retrying"
  | "sent"
  | "failed";

export interface OutboundMessageRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly mailboxId: string;
  readonly kind: "outgoingLetter";
  readonly recipients: readonly string[];
  readonly cc: readonly string[];
  readonly subject: string;
  readonly bodyText: string;
  readonly bodyHtml: string | null;
  readonly bodyKind: MailBodyKind;
  readonly attachmentIds: readonly string[];
  /** ДатаВремяОтправки. */
  readonly sendAt: UtcTimestamp;
  readonly nextAttemptAt: UtcTimestamp;
  readonly state: MailOutboundState;
  readonly attempts: number;
  readonly lastErrorCode: string | null;
  readonly sentAt: UtcTimestamp | null;
  readonly providerMessageId: string | null;
  /** Stable provider idempotency key; never changes across retries. */
  readonly idempotencyKey: string;
  /** ПочтовыйЯщикIMAP copy path, when the dump recorded one. */
  readonly imapMailboxPath: string | null;
  readonly createdAt: UtcTimestamp;
  readonly updatedAt: UtcTimestamp;
  readonly version: bigint;
}

export interface MailboxSyncState {
  readonly tenantId: string;
  readonly mailboxId: string;
  readonly protocol: MailProtocol;
  readonly configVersion: bigint;
  readonly cursor: MailFetchCursor | null;
  readonly lastRunAt: UtcTimestamp | null;
  readonly lastSuccessAt: UtcTimestamp | null;
  readonly lastErrorCode: string | null;
  readonly processedCount: number;
  readonly disabledReason: string | null;
  readonly disabledAt: UtcTimestamp | null;
}

export interface InboundInsertResult {
  readonly record: InboundCorrespondenceRecord;
  readonly inserted: boolean;
}

// ---------------------------------------------------------------------------
// Ports
// ---------------------------------------------------------------------------

export interface MailboxRepository {
  readonly get: (
    tenantId: string,
    mailboxId: string,
  ) => Promise<MailboxConfiguration | null>;
  readonly list: (tenantId: string) => Promise<readonly MailboxConfiguration[]>;
  readonly getSyncState: (
    tenantId: string,
    mailboxId: string,
  ) => Promise<MailboxSyncState | null>;
  readonly saveSyncState: (state: MailboxSyncState) => Promise<void>;
}

export interface MailMessageRepository {
  readonly findInbound: (
    tenantId: string,
    mailboxId: string,
    providerMessageId: string,
  ) => Promise<InboundCorrespondenceRecord | null>;
  readonly insertInbound: (
    record: InboundCorrespondenceRecord,
  ) => Promise<InboundInsertResult>;
  readonly listInbound: (
    tenantId: string,
    mailboxId: string,
  ) => Promise<readonly InboundCorrespondenceRecord[]>;
  readonly getOutbound: (
    tenantId: string,
    messageId: string,
  ) => Promise<OutboundMessageRecord | null>;
  readonly insertOutbound: (record: OutboundMessageRecord) => Promise<void>;
  readonly listOutbound: (
    tenantId: string,
  ) => Promise<readonly OutboundMessageRecord[]>;
  readonly listDueOutbound: (
    tenantId: string,
    at: UtcTimestamp,
    limit: number,
  ) => Promise<readonly OutboundMessageRecord[]>;
  readonly saveOutbound: (
    record: OutboundMessageRecord,
    expectedVersion: bigint,
  ) => Promise<void>;
}

export interface MailCredentialLease {
  readonly reference: SecretReference;
  readonly leaseId: string;
  readonly provider: string;
  readonly expiresAt: UtcTimestamp | null;
}

/** Vault-facing port: only an opaque lease crosses the boundary, never a secret value. */
export interface MailboxCredentialProvider {
  readonly resolve: (
    reference: SecretReference,
  ) => Promise<MailCredentialLease | null>;
}

export interface MailboxReaderRequest {
  readonly mailboxId: string;
  readonly protocol: MailProtocol;
  readonly connection: MailConnectionParameters;
  readonly credential: MailCredentialLease;
  readonly folder: string;
  readonly cursor: MailFetchCursor | null;
  readonly maxMessages: number;
  readonly maxMessageBytes: number;
}

export interface MailboxReaderPort {
  readonly protocol: MailProtocol;
  readonly fetch: (request: MailboxReaderRequest) => Promise<MailFetchBatch>;
}

export interface SmtpSendRequest {
  readonly connection: MailConnectionParameters;
  readonly authentication: SmtpAuthentication | null;
  readonly credential: MailCredentialLease;
  readonly envelope: OutboundMailEnvelope;
  readonly idempotencyKey: string;
}

export interface SmtpSendReceipt {
  readonly accepted: true;
  readonly providerMessageId: string;
  readonly acceptedAt: UtcTimestamp;
}

export interface SmtpSenderPort {
  readonly send: (request: SmtpSendRequest) => Promise<SmtpSendReceipt>;
}

export interface OutboundMailEnvelope {
  readonly from: string;
  readonly to: readonly string[];
  readonly cc: readonly string[];
  readonly subject: string;
  readonly text: string;
  readonly html: string | null;
  readonly attachments: readonly OutboundAttachment[];
}

export interface OutboundAttachment {
  readonly filename: string;
  readonly content: Uint8Array;
}

export interface MailAttachmentWriteResult {
  readonly attachment: {
    readonly id: string;
    readonly filename: string;
    readonly fileType: AttachedFileType;
    readonly sizeBytes: number;
    readonly imageId: string | null;
  };
  readonly created: boolean;
}

export interface MailAttachmentDownload {
  readonly filename: string;
  readonly content: Uint8Array;
  readonly contentType: string;
}

/**
 * M-044 boundary. `upload` is AttachmentService.upload (owner authorization included);
 * `download` wraps FileDownloadService; `sanitize` is RichTextService.sanitize.
 */
export interface MailAttachmentPort {
  readonly upload: (
    actor: FilesActor,
    input: {
      readonly owner: { readonly kind: "incomingLetter"; readonly id: string };
      readonly filename: string;
      readonly content: Uint8Array;
      readonly fileType: MailAttachedFileType;
      readonly imageId: string | null;
      readonly sourceKey: string;
    },
  ) => Promise<MailAttachmentWriteResult>;
  readonly download: (
    actor: FilesActor,
    input: { readonly attachmentId: string },
  ) => Promise<MailAttachmentDownload>;
  readonly sanitize: (html: string) => SanitizedRichText;
}

export interface MailNotificationTarget {
  readonly tenantId: string;
  readonly mailboxId: string;
}

/** Narrow M-040 outbox/dispatch boundary: resolve the mailbox that owns a queued notification. */
export interface MailNotificationDispatchPort {
  readonly resolveMailbox: (
    request: NotificationEmailDeliveryRequest,
  ) => Promise<MailNotificationTarget | null>;
}

// ---------------------------------------------------------------------------
// Bounded SMTP transport failures
// ---------------------------------------------------------------------------

export const MAIL_TRANSPORT_ERROR_CODES = Object.freeze([
  "SMTP_AUTHENTICATION_FAILED",
  "SMTP_CONNECTION_FAILED",
  "SMTP_TIMEOUT",
  "SMTP_RATE_LIMITED",
  "SMTP_REJECTED",
  "SMTP_UNAVAILABLE",
  "SMTP_UNKNOWN",
] as const);

export type MailTransportErrorCode =
  (typeof MAIL_TRANSPORT_ERROR_CODES)[number];

const MAIL_TRANSPORT_CODE_SET: ReadonlySet<string> = new Set(
  MAIL_TRANSPORT_ERROR_CODES,
);

const TRANSIENT_TRANSPORT_CODES: ReadonlySet<MailTransportErrorCode> = new Set([
  "SMTP_CONNECTION_FAILED",
  "SMTP_TIMEOUT",
  "SMTP_RATE_LIMITED",
  "SMTP_UNAVAILABLE",
  "SMTP_UNKNOWN",
]);

function isMailTransportErrorCode(
  value: unknown,
): value is MailTransportErrorCode {
  return typeof value === "string" && MAIL_TRANSPORT_CODE_SET.has(value);
}

/**
 * Provider failures carry a bounded machine code. The raw provider message is deliberately ignored
 * and the fixed message is the only text that leaves the transport boundary.
 */
export class MailTransportError extends Error {
  readonly code: MailTransportErrorCode;
  readonly transient: boolean;

  constructor(
    code: string,
    options: { readonly transient?: boolean } = {},
  ) {
    super("Mail transport failed.");
    this.name = new.target.name;
    this.code = isMailTransportErrorCode(code) ? code : "SMTP_UNKNOWN";
    this.transient =
      options.transient ?? TRANSIENT_TRANSPORT_CODES.has(this.code);
  }
}

function boundedTransportFailure(error: unknown): {
  readonly code: MailTransportErrorCode;
  readonly transient: boolean;
} {
  if (error instanceof MailTransportError) {
    return {
      code: isMailTransportErrorCode(error.code) ? error.code : "SMTP_UNKNOWN",
      transient: error.transient,
    };
  }
  return { code: "SMTP_UNKNOWN", transient: true };
}

// ---------------------------------------------------------------------------
// RFC 5322 parsing
// ---------------------------------------------------------------------------

const BASE64_ALPHABET =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function bytesToBinaryString(bytes: Uint8Array): string {
  let result = "";
  const chunk = 8192;
  for (let index = 0; index < bytes.length; index += chunk) {
    const slice = bytes.subarray(index, Math.min(index + chunk, bytes.length));
    result += String.fromCharCode(...slice);
  }
  return result;
}

function binaryStringToBytes(value: string): Uint8Array {
  const bytes = new Uint8Array(value.length);
  for (let index = 0; index < value.length; index += 1) {
    bytes[index] = value.charCodeAt(index) & 0xff;
  }
  return bytes;
}

function decodeBase64(value: string): Uint8Array {
  const clean = value.replace(/[^A-Za-z0-9+/=]/g, "");
  const output: number[] = [];
  let buffer = 0;
  let bits = 0;
  for (const character of clean) {
    if (character === "=") break;
    const index = BASE64_ALPHABET.indexOf(character);
    if (index < 0) continue;
    buffer = (buffer << 6) | index;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      output.push((buffer >> bits) & 0xff);
      buffer &= (1 << bits) - 1;
    }
  }
  return Uint8Array.from(output);
}

function decodeQuotedPrintable(value: string): Uint8Array {
  const output: number[] = [];
  for (let index = 0; index < value.length; index += 1) {
    const character = value[index] ?? "";
    if (character === "=") {
      const next = value[index + 1] ?? "";
      const after = value[index + 2] ?? "";
      if (next === "\r" && after === "\n") {
        index += 2;
        continue;
      }
      if (next === "\n") {
        index += 1;
        continue;
      }
      if (/^[0-9A-Fa-f]{2}$/.test(`${next}${after}`)) {
        output.push(Number.parseInt(`${next}${after}`, 16));
        index += 2;
        continue;
      }
    }
    output.push(character.charCodeAt(0) & 0xff);
  }
  return Uint8Array.from(output);
}

function decodeCharset(bytes: Uint8Array, charset: string): string {
  try {
    return new TextDecoder(charset).decode(bytes);
  } catch {
    return new TextDecoder("utf-8").decode(bytes);
  }
}

function decodeMimeWords(value: string): string {
  let result = "";
  let lastIndex = 0;
  const pattern = /=\?([^?]+)\?([bBqQ])\?([^?]*)\?=/g;
  let match = pattern.exec(value);
  while (match !== null) {
    result += value.slice(lastIndex, match.index);
    const charset = match[1] ?? "utf-8";
    const encoding = (match[2] ?? "b").toUpperCase();
    const encoded = match[3] ?? "";
    const bytes =
      encoding === "B"
        ? decodeBase64(encoded)
        : decodeQuotedPrintable(encoded.replace(/_/g, " "));
    result += decodeCharset(bytes, charset);
    lastIndex = pattern.lastIndex;
    match = pattern.exec(value);
  }
  result += value.slice(lastIndex);
  return result;
}

function splitTopLevel(value: string, separator: string): string[] {
  const parts: string[] = [];
  let current = "";
  let quote = false;
  let angleDepth = 0;
  for (let index = 0; index < value.length; index += 1) {
    const character = value[index] ?? "";
    if (character === '"' && (index === 0 || value[index - 1] !== "\\")) {
      quote = !quote;
      current += character;
      continue;
    }
    if (!quote) {
      if (character === "<") angleDepth += 1;
      if (character === ">" && angleDepth > 0) angleDepth -= 1;
      if (character === separator && angleDepth === 0) {
        parts.push(current);
        current = "";
        continue;
      }
    }
    current += character;
  }
  parts.push(current);
  return parts;
}

function unquote(value: string): string {
  const trimmed = value.trim();
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return trimmed.slice(1, -1).replace(/\\(.)/g, "$1");
  }
  return trimmed;
}

function percentDecode(value: string): Uint8Array {
  const bytes: number[] = [];
  for (let index = 0; index < value.length; index += 1) {
    const character = value[index] ?? "";
    if (
      character === "%" &&
      /^[0-9A-Fa-f]{2}$/.test(value.slice(index + 1, index + 3))
    ) {
      bytes.push(Number.parseInt(value.slice(index + 1, index + 3), 16));
      index += 2;
      continue;
    }
    bytes.push(character.charCodeAt(0) & 0xff);
  }
  return Uint8Array.from(bytes);
}

function decodeExtendedParameter(value: string): string {
  const parts = value.split("'");
  if (parts.length >= 3) {
    const charset = parts[0] === "" ? "utf-8" : (parts[0] ?? "utf-8");
    const encoded = parts.slice(2).join("'");
    return decodeCharset(percentDecode(encoded), charset);
  }
  return decodeMimeWords(unquote(value));
}

function parseParameterized(value: string): {
  readonly value: string;
  readonly params: ReadonlyMap<string, string>;
} {
  const segments = splitTopLevel(value, ";");
  const main = unquote(segments[0] ?? "");
  const params = new Map<string, string>();
  for (const segment of segments.slice(1)) {
    const equals = segment.indexOf("=");
    if (equals <= 0) continue;
    const key = segment.slice(0, equals).trim().toLowerCase();
    const raw = segment.slice(equals + 1);
    if (key.endsWith("*")) {
      params.set(key.slice(0, -1), decodeExtendedParameter(raw));
    } else {
      params.set(key, decodeMimeWords(unquote(raw)));
    }
  }
  return { value: main, params };
}

function parseContentType(value: string | undefined): {
  readonly type: string;
  readonly subtype: string;
  readonly params: ReadonlyMap<string, string>;
} {
  const parsed = parseParameterized(value ?? "text/plain");
  const slash = parsed.value.indexOf("/");
  const type = (slash < 0 ? parsed.value : parsed.value.slice(0, slash))
    .trim()
    .toLowerCase();
  const subtype = (slash < 0 ? "" : parsed.value.slice(slash + 1))
    .trim()
    .toLowerCase();
  return { type, subtype, params: parsed.params };
}

function parseDisposition(value: string | undefined): {
  readonly kind: string;
  readonly filename: string | null;
} {
  if (value === undefined) return { kind: "", filename: null };
  const parsed = parseParameterized(value);
  return {
    kind: parsed.value.trim().toLowerCase(),
    filename: parsed.params.get("filename") ?? null,
  };
}

function parseHeaderBlock(value: string): ReadonlyMap<string, string> {
  const headers = new Map<string, string>();
  let current: string | null = null;
  for (const line of value.split(/\r?\n/)) {
    if (line.length === 0) continue;
    if (/^[ \t]/.test(line)) {
      if (current !== null) {
        headers.set(current, `${headers.get(current) ?? ""} ${line.trim()}`);
      }
      continue;
    }
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    current = line.slice(0, colon).trim().toLowerCase();
    const next = line.slice(colon + 1).trim();
    const previous = headers.get(current);
    headers.set(current, previous === undefined ? next : `${previous}, ${next}`);
  }
  return headers;
}

function splitHeaderBody(bytes: Uint8Array): {
  readonly headerText: string;
  readonly body: Uint8Array;
} {
  const binary = bytesToBinaryString(bytes);
  let index = binary.indexOf("\r\n\r\n");
  let separatorLength = 4;
  if (index < 0) {
    index = binary.indexOf("\n\n");
    separatorLength = 2;
  }
  if (index < 0) {
    return {
      headerText: new TextDecoder("utf-8").decode(bytes),
      body: new Uint8Array(),
    };
  }
  const headerText = new TextDecoder("utf-8").decode(bytes.subarray(0, index));
  return {
    headerText,
    body: bytes.subarray(index + separatorLength),
  };
}

function splitMultipart(
  body: Uint8Array,
  boundary: string,
): readonly Uint8Array[] {
  const binary = bytesToBinaryString(body);
  const marker = `--${boundary}`;
  const parts: Uint8Array[] = [];
  let cursor = binary.indexOf(marker);
  while (cursor >= 0) {
    const afterMarker = cursor + marker.length;
    if (binary.slice(afterMarker, afterMarker + 2) === "--") break;
    const lineBreak = binary.indexOf("\n", afterMarker);
    if (lineBreak < 0) break;
    const next = binary.indexOf(marker, lineBreak + 1);
    if (next < 0) break;
    let part = binary.slice(lineBreak + 1, next);
    part = part.replace(/\r?\n$/, "");
    parts.push(binaryStringToBytes(part));
    cursor = next;
  }
  return parts;
}

function parseAddress(value: string, field: string): MailAddress {
  const segment = value.trim();
  if (segment.length === 0) {
    failInvalid(field, "must-not-be-empty");
  }
  let address = segment;
  let name: string | null = null;
  const angleStart = segment.lastIndexOf("<");
  const angleEnd = segment.lastIndexOf(">");
  if (angleStart >= 0 && angleEnd > angleStart) {
    address = segment.slice(angleStart + 1, angleEnd).trim();
    const namePart = unquote(segment.slice(0, angleStart).trim());
    name = decodeMimeWords(namePart).trim() || null;
  }
  address = address.replace(/^<|>$/g, "").trim();
  if (!EMAIL_PATTERN.test(address)) {
    failInvalid(field, "contains-an-invalid-address");
  }
  return Object.freeze({ address, name });
}

function parseAddressList(value: string, field: string): readonly MailAddress[] {
  const addresses: MailAddress[] = [];
  for (const segment of splitTopLevel(value, ",")) {
    const trimmed = segment.trim();
    if (trimmed.length === 0) continue;
    // RFC 5322 group syntax (for example `undisclosed-recipients:;`) carries no address.
    if (/^[^@<>]+:\s*;?$/.test(trimmed)) continue;
    addresses.push(parseAddress(trimmed, field));
  }
  return Object.freeze(addresses);
}

function normalizeMessageId(value: string | undefined): string | null {
  if (value === undefined) return null;
  const normalized = value.replace(/^<|>$/g, "").trim();
  return normalized.length === 0 ? null : normalized;
}

function parseHeaderDate(value: string | undefined): UtcTimestamp | null {
  if (value === undefined || value.trim().length === 0) return null;
  const parsed = Date.parse(value);
  if (Number.isNaN(parsed)) return null;
  return toUtcTimestamp(new Date(parsed));
}

function decodeTransfer(body: Uint8Array, encoding: string): Uint8Array {
  const normalized = encoding.trim().toLowerCase();
  if (normalized === "base64") {
    return decodeBase64(bytesToBinaryString(body));
  }
  if (normalized === "quoted-printable") {
    return decodeQuotedPrintable(bytesToBinaryString(body));
  }
  return body;
}

function decodeBodyText(body: Uint8Array, charset: string): string {
  return decodeCharset(body, charset).replace(/\u0000/g, "");
}

function sanitizeFilename(
  value: string | null,
  fallback: string | null,
): string | null {
  const candidate = value ?? fallback;
  if (candidate === null) return null;
  const cleaned = candidate
    .replace(/[\\/]/g, "_")
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .trim()
    .slice(0, 255);
  return cleaned.length === 0 ? null : cleaned;
}

interface MimeParseState {
  readonly limits: MailLimits;
  plainText: string | null;
  html: string | null;
  readonly attachments: ParsedAttachment[];
  totalAttachmentBytes: number;
}

function failSize(field: string): never {
  throw new MailIntegrationError(
    "MAILINTEGRATION_SIZE_LIMIT_EXCEEDED",
    "The mail message exceeds a configured size limit.",
    { field, reason: "size-limit" },
  );
}

function addAttachment(
  state: MimeParseState,
  input: {
    readonly filename: string | null;
    readonly body: Uint8Array;
    readonly contentType: string;
    readonly contentId: string | null;
  },
): void {
  if (state.attachments.length >= state.limits.maxAttachmentsPerMessage) {
    failSize("attachmentCount");
  }
  const content = input.body;
  if (content.length > state.limits.maxAttachmentBytes) {
    failSize("attachmentBytes");
  }
  state.totalAttachmentBytes += content.length;
  if (state.totalAttachmentBytes > state.limits.maxTotalAttachmentBytes) {
    failSize("totalAttachmentBytes");
  }
  const fallback =
    input.contentId === null
      ? null
      : `inline-${String(state.attachments.length + 1)}`;
  const filename = sanitizeFilename(input.filename, fallback);
  if (filename === null) return;
  state.attachments.push(
    Object.freeze({
      filename,
      content,
      contentType:
        input.contentType.length > 0
          ? input.contentType
          : "application/octet-stream",
      contentId: input.contentId,
    }),
  );
}

function parseMimeEntity(
  headers: ReadonlyMap<string, string>,
  body: Uint8Array,
  state: MimeParseState,
  depth: number,
): void {
  const contentTypeHeader = headers.get("content-type");
  const contentType = parseContentType(contentTypeHeader);
  const disposition = parseDisposition(headers.get("content-disposition"));
  if (contentType.type === "multipart") {
    if (depth >= 5) {
      failInvalid("message.multipart", "nesting-depth-exceeded");
    }
    const boundary = contentType.params.get("boundary");
    if (boundary === undefined || boundary.length === 0) {
      failInvalid("message.multipart", "boundary-missing");
    }
    for (const part of splitMultipart(body, boundary)) {
      const entity = splitHeaderBody(part);
      parseMimeEntity(
        parseHeaderBlock(entity.headerText),
        entity.body,
        state,
        depth + 1,
      );
    }
    return;
  }
  const contentId = normalizeMessageId(headers.get("content-id"));
  const filename = disposition.filename ?? contentType.params.get("name") ?? null;
  const isText =
    contentType.type === "text" &&
    filename === null &&
    disposition.kind !== "attachment";
  const encoding = headers.get("content-transfer-encoding") ?? "7bit";
  const decoded = decodeTransfer(body, encoding);
  if (isText && (contentType.subtype === "plain" || contentType.subtype === "html")) {
    if (decoded.length > state.limits.maxBodyBytes) {
      failSize("bodyBytes");
    }
    const charset = contentType.params.get("charset") ?? "utf-8";
    const text = decodeBodyText(decoded, charset);
    if (contentType.subtype === "html") {
      if (state.html === null) state.html = text;
    } else if (state.plainText === null) {
      state.plainText = text;
    }
    return;
  }
  const isAttachment =
    filename !== null ||
    disposition.kind === "attachment" ||
    contentId !== null ||
    (contentType.type !== "text" &&
      contentType.type !== "multipart" &&
      contentType.type !== "message");
  if (!isAttachment) return;
  addAttachment(state, {
    filename,
    body: decoded,
    contentType:
      contentType.type.length === 0
        ? "application/octet-stream"
        : `${contentType.type}/${contentType.subtype}`,
    contentId,
  });
}

// START_CONTRACT: parseInboundMessage
// INPUTS: Raw RFC 5322 bytes, provider message id, folder and receive instant; optional size limits.
// OUTPUTS: Parsed headers, from/to/cc addresses, subject, dates, plain/HTML bodies and attachments.
// ERRORS: MAILINTEGRATION_INVALID_INPUT for malformed headers/addresses/multipart structure and
//         MAILINTEGRATION_SIZE_LIMIT_EXCEEDED for message/body/attachment count or byte limits.
// END_CONTRACT: parseInboundMessage
export function parseInboundMessage(
  message: RawMailMessage,
  limitsInput: Partial<MailLimits> = {},
): ParsedInboundMessage {
  const limits = resolveLimits(limitsInput);
  const folder = requireBoundedString(message.folder, "message.folder", 128).trim();
  if (folder.length === 0) {
    failInvalid("message.folder", "must-not-be-blank");
  }
  if (message.raw.length > limits.maxMessageBytes) {
    failSize("messageBytes");
  }
  const receivedAt = requireUtc(message.receivedAt, "message.receivedAt");
  const entity = splitHeaderBody(message.raw);
  const headers = parseHeaderBlock(entity.headerText);
  const state: MimeParseState = {
    limits,
    plainText: null,
    html: null,
    attachments: [],
    totalAttachmentBytes: 0,
  };
  parseMimeEntity(headers, entity.body, state, 0);
  const headerMessageId = normalizeMessageId(headers.get("message-id"));
  const providerMessageId =
    optionalProviderId(message.providerMessageId) ?? headerMessageId;
  if (providerMessageId === null) {
    failInvalid("message.providerMessageId", "must-be-present-or-in-message-id");
  }
  const subject = decodeMimeWords(headers.get("subject") ?? "")
    .replace(/\s+/g, " ")
    .trim();
  const fromList = parseAddressList(headers.get("from") ?? "", "message.from");
  const to = parseAddressList(headers.get("to") ?? "", "message.to");
  const cc = parseAddressList(headers.get("cc") ?? "", "message.cc");
  const referencesHeader = headers.get("references") ?? "";
  const references = referencesHeader
    .split(/\s+/)
    .map((entry) => normalizeMessageId(entry))
    .filter((entry): entry is string => entry !== null);
  const bodyKind: MailBodyKind = state.html !== null ? "HTML" : "Текст";
  return Object.freeze({
    providerMessageId,
    folder,
    headers: Object.freeze({
      messageId: headerMessageId,
      inReplyTo: normalizeMessageId(headers.get("in-reply-to")),
      references: Object.freeze(references),
    }),
    from: fromList.length === 0 ? null : (fromList[0] ?? null),
    to,
    cc,
    subject,
    sentAt: parseHeaderDate(headers.get("date")) ?? receivedAt,
    receivedAt,
    bodyKind,
    bodyText: state.plainText ?? "",
    bodyHtml: state.html,
    attachments: Object.freeze(state.attachments),
  });
}

function optionalProviderId(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const text = value.trim();
  if (text.length === 0) return null;
  if (text.length > 1024 || CONTROL_PATTERN.test(text)) {
    failInvalid("message.providerMessageId", "must-be-a-bounded-provider-id");
  }
  return text;
}

// ---------------------------------------------------------------------------
// Validation and small helpers
// ---------------------------------------------------------------------------

function requireUtc(value: unknown, field: string): UtcTimestamp {
  try {
    return toUtcTimestamp(value);
  } catch {
    failInvalid(field, "must-be-a-valid-instant");
  }
}

function nowUtc(clock: Clock): UtcTimestamp {
  return requireUtc(clock.now(), "clock.now");
}

function plusMs(value: UtcTimestamp, milliseconds: number): UtcTimestamp {
  return toUtcTimestamp(new Date(Date.parse(value) + milliseconds));
}

function resolveLimits(input: Partial<MailLimits>): MailLimits {
  const merged: MailLimits = { ...DEFAULT_MAIL_LIMITS };
  for (const key of Object.keys(merged) as (keyof MailLimits)[]) {
    const raw = input[key];
    if (raw === undefined) continue;
    if (!Number.isSafeInteger(raw) || raw <= 0) {
      failInvalid(`limits.${key}`, "must-be-a-positive-integer");
    }
  }
  return Object.freeze({
    maxMessagesPerFetch:
      input.maxMessagesPerFetch ?? DEFAULT_MAIL_LIMITS.maxMessagesPerFetch,
    maxMessageBytes: input.maxMessageBytes ?? DEFAULT_MAIL_LIMITS.maxMessageBytes,
    maxBodyBytes: input.maxBodyBytes ?? DEFAULT_MAIL_LIMITS.maxBodyBytes,
    maxAttachmentsPerMessage:
      input.maxAttachmentsPerMessage ??
      DEFAULT_MAIL_LIMITS.maxAttachmentsPerMessage,
    maxAttachmentBytes:
      input.maxAttachmentBytes ?? DEFAULT_MAIL_LIMITS.maxAttachmentBytes,
    maxTotalAttachmentBytes:
      input.maxTotalAttachmentBytes ??
      DEFAULT_MAIL_LIMITS.maxTotalAttachmentBytes,
  });
}

function resolveRetryPolicy(input: Partial<MailRetryPolicy>): MailRetryPolicy {
  const maxAttempts = input.maxAttempts ?? DEFAULT_MAIL_RETRY_POLICY.maxAttempts;
  const retryBackoffMs =
    input.retryBackoffMs ?? DEFAULT_MAIL_RETRY_POLICY.retryBackoffMs;
  const maxRetryBackoffMs =
    input.maxRetryBackoffMs ?? DEFAULT_MAIL_RETRY_POLICY.maxRetryBackoffMs;
  if (!Number.isSafeInteger(maxAttempts) || maxAttempts < 1) {
    failInvalid("retry.maxAttempts", "must-be-a-positive-integer");
  }
  if (!Number.isSafeInteger(retryBackoffMs) || retryBackoffMs < 0) {
    failInvalid("retry.retryBackoffMs", "must-be-a-non-negative-integer");
  }
  if (!Number.isSafeInteger(maxRetryBackoffMs) || maxRetryBackoffMs < 0) {
    failInvalid("retry.maxRetryBackoffMs", "must-be-a-non-negative-integer");
  }
  if (maxRetryBackoffMs < retryBackoffMs) {
    failInvalid("retry.maxRetryBackoffMs", "must-be-at-least-retryBackoffMs");
  }
  return Object.freeze({ maxAttempts, retryBackoffMs, maxRetryBackoffMs });
}

function attachmentSourceKey(
  tenantId: string,
  mailboxId: string,
  providerMessageId: string,
  index: number,
): string {
  const clean = providerMessageId.replace(/[^A-Za-z0-9@._+-]/g, "_");
  const compact =
    clean.length <= 140
      ? clean
      : `${clean.slice(0, 70)}_${clean.slice(-70)}`;
  const key = `mail:att:${stableHash(`${tenantId}\u0000${mailboxId}`)}:${compact}:${index}`;
  return key.length <= 256
    ? key
    : `mail:att:${stableHash(key)}:${index}`;
}

function stableHash(value: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

function protocolConnection(
  config: MailProtocolConfig,
  ssl: boolean,
): MailConnectionParameters {
  return Object.freeze({
    serverAddress: config.serverAddress,
    port: config.port,
    user: config.user,
    ssl,
    timeout: config.timeout,
  });
}

function imapPath(protocol: MailProtocol, folder: string): string {
  return protocol === "imap" ? `IMAP/${folder}` : "POP3";
}

function retryDelayMs(
  attemptsAfterFailure: number,
  policy: MailRetryPolicy,
): number {
  const factor = 2 ** Math.max(0, attemptsAfterFailure - 1);
  return Math.min(policy.retryBackoffMs * factor, policy.maxRetryBackoffMs);
}

// ---------------------------------------------------------------------------
// Deduplication
// ---------------------------------------------------------------------------

export interface InboundDedupeInput {
  readonly tenantId: string;
  readonly mailboxId: string;
  readonly providerMessageId: string;
}

export interface OutboundDedupeInput {
  readonly tenantId: string;
  readonly messageId: string;
}

export interface MessageDeduplicator {
  readonly inboundKey: (input: InboundDedupeInput) => string;
  readonly outboundKey: (input: OutboundDedupeInput) => string;
  readonly isInboundDuplicate: (input: InboundDedupeInput) => Promise<boolean>;
}

export function createMessageDeduplicator(
  messages: MailMessageRepository,
): MessageDeduplicator {
  return Object.freeze({
    inboundKey: (input: InboundDedupeInput): string =>
      `mail:in:${input.tenantId}:${input.mailboxId}:${input.providerMessageId}`,
    outboundKey: (input: OutboundDedupeInput): string =>
      `mail:out:${input.tenantId}:${input.messageId}`,
    isInboundDuplicate: async (input: InboundDedupeInput): Promise<boolean> => {
      const found = await messages.findInbound(
        input.tenantId,
        input.mailboxId,
        input.providerMessageId,
      );
      return found !== null;
    },
  });
}

// ---------------------------------------------------------------------------
// Service interfaces
// ---------------------------------------------------------------------------

export interface SyncMailboxInput {
  readonly mailboxId: string;
  readonly limit?: number;
}

export type MailSyncFailureCode =
  | "MAILINTEGRATION_INVALID_INPUT"
  | "MAILINTEGRATION_SIZE_LIMIT_EXCEEDED"
  | "MAILINTEGRATION_ATTACHMENT_REJECTED"
  | "MAILINTEGRATION_MESSAGE_FAILED";

export interface MailSyncResult {
  readonly mailboxId: string;
  readonly protocol: MailProtocol;
  readonly fetched: number;
  readonly created: number;
  readonly duplicates: number;
  readonly failed: number;
  readonly attachmentsStored: number;
  readonly cursorAdvanced: boolean;
  readonly failureCodes: readonly MailSyncFailureCode[];
}

export interface MailSyncService {
  readonly syncMailbox: (
    actor: MailActor,
    input: SyncMailboxInput,
  ) => Promise<MailSyncResult>;
}

export interface SendQueuedInput {
  readonly at?: UtcTimestamp;
  readonly limit?: number;
}

export type MailSendFailureCode =
  | "MAILBOX_NOT_FOUND"
  | "MAILBOX_OUTBOUND_DISABLED"
  | "CREDENTIAL_UNAVAILABLE"
  | "ATTACHMENT_UNAVAILABLE"
  | "ATTACHMENT_TOO_LARGE"
  | "MESSAGE_INVALID"
  | "SMTP_ACCEPTED_NOT_RECORDED"
  | MailTransportErrorCode;

export interface MailSendFailure {
  readonly messageId: string;
  readonly code: MailSendFailureCode;
}

export interface MailSendResult {
  readonly attempted: number;
  readonly sent: number;
  readonly retried: number;
  readonly failed: number;
  readonly skipped: number;
  readonly failures: readonly MailSendFailure[];
}

export interface MailSendService {
  readonly sendQueued: (
    actor: MailActor,
    input?: SendQueuedInput,
  ) => Promise<MailSendResult>;
  /** M-040 email-sender bridge; the M-040 dispatcher keeps retry/backoff ownership. */
  readonly sendNotificationEmail: (
    request: NotificationEmailDeliveryRequest,
  ) => Promise<void>;
}

export interface MailboxConfigurationService {
  readonly list: (
    actor: MailActor,
  ) => Promise<readonly MailboxConfigurationView[]>;
  readonly get: (
    actor: MailActor,
    mailboxId: string,
  ) => Promise<MailboxConfigurationView>;
}

export interface MailIntegration {
  readonly configuration: MailboxConfigurationService;
  readonly sync: MailSyncService;
  readonly send: MailSendService;
  readonly credentials: MailboxCredentialProvider;
  readonly deduplicator: MessageDeduplicator;
}

export interface MailIntegrationOptions {
  readonly mailboxes: MailboxRepository;
  readonly messages: MailMessageRepository;
  readonly attachments: MailAttachmentPort;
  readonly credentials: MailboxCredentialProvider;
  readonly imap: MailboxReaderPort;
  readonly pop3: MailboxReaderPort;
  readonly smtp: SmtpSenderPort;
  readonly clock: Clock;
  readonly ids: IdGenerator;
  readonly logger?: MailLogger;
  readonly limits?: Partial<MailLimits>;
  readonly retry?: Partial<MailRetryPolicy>;
  readonly notifications?: MailNotificationDispatchPort;
}

// ---------------------------------------------------------------------------
// Inbound sync
// ---------------------------------------------------------------------------

async function resolveLease(
  provider: MailboxCredentialProvider,
  reference: SecretReference | null,
  logger: MailLogger,
): Promise<MailCredentialLease | null> {
  // START_BLOCK_RESOLVE_CREDENTIAL
  if (reference === null) return null;
  logMarker(logger, "info", MAIL_LOG_MARKERS.resolveCredential);
  try {
    const lease = await provider.resolve(reference);
    if (
      lease === null ||
      lease.reference !== reference ||
      typeof lease.leaseId !== "string" ||
      lease.leaseId.length === 0 ||
      typeof lease.provider !== "string" ||
      lease.provider.length === 0
    ) {
      return null;
    }
    return lease;
  } catch {
    return null;
  }
  // END_BLOCK_RESOLVE_CREDENTIAL
}

function syncFailureCode(error: unknown): MailSyncFailureCode {
  if (error instanceof MailIntegrationError) {
    if (error.code === "MAILINTEGRATION_SIZE_LIMIT_EXCEEDED") {
      return "MAILINTEGRATION_SIZE_LIMIT_EXCEEDED";
    }
    if (error.code === "MAILINTEGRATION_ATTACHMENT_REJECTED") {
      return "MAILINTEGRATION_ATTACHMENT_REJECTED";
    }
    if (error.code === "MAILINTEGRATION_INVALID_INPUT") {
      return "MAILINTEGRATION_INVALID_INPUT";
    }
  }
  return "MAILINTEGRATION_MESSAGE_FAILED";
}

function createSyncService(
  options: MailIntegrationOptions,
  limits: MailLimits,
  logger: MailLogger,
): MailSyncService {
  const syncMailbox = async (
    actorInput: unknown,
    inputInput: unknown,
  ): Promise<MailSyncResult> => {
    const actor = requireMailActor(actorInput, "internal");
    const input = requireObject(inputInput, "input");
    assertAllowedKeys(input, ["mailboxId", "limit"], "input");
    const mailboxId = requireIdentifier(input["mailboxId"], "input.mailboxId");
    const limit =
      input["limit"] === undefined
        ? limits.maxMessagesPerFetch
        : requirePositiveInteger(
            input["limit"],
            "input.limit",
            1,
            limits.maxMessagesPerFetch,
          );
    const mailbox = await options.mailboxes.get(actor.tenantId, mailboxId);
    if (mailbox === null || mailbox.tenantId !== actor.tenantId) failNotFound();
    if (!mailbox.inboundEnabled) {
      throw new MailIntegrationError(
        "MAILINTEGRATION_CONFIGURATION_DISABLED",
        "Inbound mail is disabled for the mailbox.",
        { field: "mailbox.inboundEnabled", reason: "inbound-disabled" },
      );
    }
    const protocol: MailProtocol =
      mailbox.imap !== null && mailbox.imap.enabled ? "imap" : "pop3";
    if (protocol === "pop3" && mailbox.pop3 === null) {
      throw new MailIntegrationError(
        "MAILINTEGRATION_CONFIGURATION_DISABLED",
        "No inbound mail protocol is configured for the mailbox.",
        { field: "mailbox", reason: "protocol-unavailable" },
      );
    }
    const previous = await options.mailboxes.getSyncState(
      actor.tenantId,
      mailboxId,
    );
    if (
      previous !== null &&
      previous.disabledReason !== null &&
      previous.configVersion === mailbox.version
    ) {
      throw new MailIntegrationError(
        "MAILINTEGRATION_CREDENTIAL_UNAVAILABLE",
        "The mailbox adapter is disabled after a credential failure.",
        { field: "mailboxId", reason: "credential-disabled" },
      );
    }
    const protocolConfig =
      protocol === "imap" ? mailbox.imap : mailbox.pop3;
    if (protocolConfig === null) {
      failInvalid("mailbox", "protocol-configuration-missing");
    }
    const lease = await resolveLease(
      options.credentials,
      protocolConfig.passwordRef,
      logger,
    );
    const at = nowUtc(options.clock);
    if (lease === null) {
      logMarker(logger, "error", MAIL_LOG_MARKERS.resolveCredential);
      const disabledState: MailboxSyncState = Object.freeze({
        tenantId: actor.tenantId,
        mailboxId,
        protocol,
        configVersion: mailbox.version,
        cursor: previous?.cursor ?? null,
        lastRunAt: at,
        lastSuccessAt: previous?.lastSuccessAt ?? null,
        lastErrorCode: "MAILINTEGRATION_CREDENTIAL_UNAVAILABLE",
        processedCount: previous?.processedCount ?? 0,
        disabledReason: "CREDENTIAL_UNAVAILABLE",
        disabledAt: at,
      });
      await options.mailboxes.saveSyncState(disabledState);
      throw new MailIntegrationError(
        "MAILINTEGRATION_CREDENTIAL_UNAVAILABLE",
        "The mailbox credential is unavailable; the adapter is disabled.",
        { field: "mailboxId", reason: "credential-unavailable" },
      );
    }
    const reader = protocol === "imap" ? options.imap : options.pop3;
    if (reader.protocol !== protocol) {
      failInvalid("reader.protocol", "does-not-match-mailbox-protocol");
    }
    const folder =
      protocol === "imap" && mailbox.imap !== null
        ? mailbox.imap.incomingFolder
        : "INBOX";
    // START_BLOCK_FETCH_MESSAGES
    logMarker(logger, "info", MAIL_LOG_MARKERS.fetchMessages);
    let batch: MailFetchBatch;
    try {
      batch = await reader.fetch({
        mailboxId,
        protocol,
        connection:
          protocol === "imap" && mailbox.imap !== null
            ? protocolConnection(mailbox.imap, mailbox.imap.ssl)
            : protocolConnection(protocolConfig, false),
        credential: lease,
        folder,
        cursor: previous?.cursor ?? null,
        maxMessages: limit,
        maxMessageBytes: limits.maxMessageBytes,
      });
    } catch {
      logMarker(logger, "error", MAIL_LOG_MARKERS.transportFailed);
      const failureState: MailboxSyncState = Object.freeze({
        tenantId: actor.tenantId,
        mailboxId,
        protocol,
        configVersion: mailbox.version,
        cursor: previous?.cursor ?? null,
        lastRunAt: at,
        lastSuccessAt: previous?.lastSuccessAt ?? null,
        lastErrorCode: "MAILINTEGRATION_TRANSPORT_FAILURE",
        processedCount: previous?.processedCount ?? 0,
        disabledReason: null,
        disabledAt: null,
      });
      await options.mailboxes.saveSyncState(failureState);
      throw new MailIntegrationError(
        "MAILINTEGRATION_TRANSPORT_FAILURE",
        "The mailbox reader failed.",
        { field: "mailboxId", reason: "reader-failure" },
      );
    }
    const failureCodes: MailSyncFailureCode[] = [];
    let created = 0;
    let duplicates = 0;
    let failed = 0;
    let attachmentsStored = 0;
    const filesActor = filesActorFor(actor);
    for (const raw of batch.messages) {
      try {
        const parsed = parseInboundMessage(raw, limits);
        // START_BLOCK_DEDUPE_MESSAGE
        const duplicate = await options.messages.findInbound(
          actor.tenantId,
          mailboxId,
          parsed.providerMessageId,
        );
        if (duplicate !== null) {
          duplicates += 1;
          logMarker(logger, "info", MAIL_LOG_MARKERS.dedupeMessage);
          continue;
        }
        // END_BLOCK_DEDUPE_MESSAGE
        const id = requireIdentifier(options.ids(), "id");
        let bodyHtml: string | null = null;
        let bodyText = parsed.bodyText;
        // START_BLOCK_SANITIZE_BODY
        if (parsed.bodyHtml !== null) {
          try {
            const sanitized = options.attachments.sanitize(parsed.bodyHtml);
            bodyHtml = sanitized.html;
            bodyText =
              sanitized.text.length > 0 ? sanitized.text : parsed.bodyText;
            logMarker(logger, "info", MAIL_LOG_MARKERS.sanitizeBody);
          } catch {
            throw new MailIntegrationError(
              "MAILINTEGRATION_INVALID_INPUT",
              "The message body could not be sanitized.",
              { field: "message.bodyHtml", reason: "sanitize-failed" },
            );
          }
        }
        // END_BLOCK_SANITIZE_BODY
        const links: InboundAttachmentLink[] = [];
        // START_BLOCK_STORE_ATTACHMENT
        for (const [index, attachment] of parsed.attachments.entries()) {
          const sourceKey = attachmentSourceKey(
            actor.tenantId,
            mailboxId,
            parsed.providerMessageId,
            index,
          );
          const fileType: MailAttachedFileType =
            attachment.contentId === null
              ? "ФайлСообщения"
              : "ФайлКартинкиСообщения";
          const imageId =
            attachment.contentId === null
              ? null
              : attachment.contentId.slice(0, 10);
          let written: MailAttachmentWriteResult;
          try {
            written = await options.attachments.upload(filesActor, {
              owner: { kind: "incomingLetter", id },
              filename: attachment.filename,
              content: attachment.content,
              fileType,
              imageId,
              sourceKey,
            });
          } catch (error) {
            if (error instanceof MailIntegrationError) throw error;
            throw new MailIntegrationError(
              "MAILINTEGRATION_ATTACHMENT_REJECTED",
              "An inbound attachment was rejected by file authorization.",
              { field: "attachment", reason: "attachment-rejected" },
            );
          }
          links.push(
            Object.freeze({
              attachmentId: written.attachment.id,
              filename: written.attachment.filename,
              fileType,
              sizeBytes: written.attachment.sizeBytes,
              imageId,
            }),
          );
          attachmentsStored += 1;
          logMarker(logger, "info", MAIL_LOG_MARKERS.storeAttachment);
        }
        // END_BLOCK_STORE_ATTACHMENT
        const record: InboundCorrespondenceRecord = Object.freeze({
          id,
          tenantId: actor.tenantId,
          mailboxId,
          kind: "incomingLetter",
          providerMessageId: parsed.providerMessageId,
          providerFolder: parsed.folder,
          imapMailboxPath: imapPath(protocol, parsed.folder),
          headers: parsed.headers,
          from: parsed.from,
          to: parsed.to,
          cc: parsed.cc,
          subject: parsed.subject,
          sentAt: parsed.sentAt,
          receivedAt: parsed.receivedAt,
          bodyKind: parsed.bodyKind,
          bodyText,
          bodyHtml,
          attachments: Object.freeze(links),
          sourceKey: `${actor.tenantId}:${mailboxId}:${parsed.providerMessageId}`,
          createdAt: at,
        });
        const inserted = await options.messages.insertInbound(record);
        if (inserted.inserted) created += 1;
        else duplicates += 1;
        logMarker(logger, "info", MAIL_LOG_MARKERS.mapMessage);
      } catch (error) {
        failed += 1;
        const code = syncFailureCode(error);
        failureCodes.push(code);
        logMarker(logger, "error", MAIL_LOG_MARKERS.messageFailed);
      }
    }
    const cursorAdvanced = failed === 0;
    const nextState: MailboxSyncState = Object.freeze({
      tenantId: actor.tenantId,
      mailboxId,
      protocol,
      configVersion: mailbox.version,
      cursor:
        cursorAdvanced && batch.nextCursor !== undefined
          ? batch.nextCursor
          : (previous?.cursor ?? null),
      lastRunAt: at,
      lastSuccessAt: cursorAdvanced ? at : (previous?.lastSuccessAt ?? null),
      lastErrorCode: cursorAdvanced ? null : (failureCodes[0] ?? null),
      processedCount: (previous?.processedCount ?? 0) + created + duplicates,
      disabledReason: null,
      disabledAt: null,
    });
    await options.mailboxes.saveSyncState(nextState);
    // END_BLOCK_FETCH_MESSAGES
    return Object.freeze({
      mailboxId,
      protocol,
      fetched: batch.messages.length,
      created,
      duplicates,
      failed,
      attachmentsStored,
      cursorAdvanced,
      failureCodes: Object.freeze(failureCodes),
    });
  };
  return Object.freeze({ syncMailbox });
}

function requirePositiveInteger(
  value: unknown,
  field: string,
  min: number,
  max: number,
): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value)) {
    failInvalid(field, "must-be-an-integer");
  }
  if (value < min || value > max) {
    failInvalid(field, "is-out-of-range");
  }
  return value;
}

// ---------------------------------------------------------------------------
// Outbound send
// ---------------------------------------------------------------------------

function renderEnvelope(
  record: OutboundMessageRecord,
  mailbox: MailboxConfiguration,
  attachments: readonly OutboundAttachment[],
): OutboundMailEnvelope {
  const recipients = record.recipients.filter((entry) => entry.trim().length > 0);
  return Object.freeze({
    from: mailbox.email,
    to: Object.freeze(recipients),
    cc: Object.freeze(record.cc.filter((entry) => entry.trim().length > 0)),
    subject: record.subject,
    text: record.bodyText,
    html: record.bodyHtml,
    attachments: Object.freeze(attachments),
  });
}

function createSendService(
  options: MailIntegrationOptions,
  limits: MailLimits,
  retry: MailRetryPolicy,
  logger: MailLogger,
): MailSendService {
  const finalize = async (
    record: OutboundMessageRecord,
    state: MailOutboundState,
    errorCode: string | null,
    nextAttemptAt: UtcTimestamp,
    receipt: SmtpSendReceipt | null,
    at: UtcTimestamp,
  ): Promise<boolean> => {
    const updated: OutboundMessageRecord = Object.freeze({
      ...record,
      state,
      attempts: record.attempts + 1,
      lastErrorCode: errorCode,
      nextAttemptAt,
      sentAt: receipt === null ? record.sentAt : receipt.acceptedAt,
      providerMessageId:
        receipt === null ? record.providerMessageId : receipt.providerMessageId,
      updatedAt: at,
      version: record.version + 1n,
    });
    try {
      await options.messages.saveOutbound(updated, record.version);
      return true;
    } catch {
      // The provider may already have accepted the message; never attempt a second send in this
      // process. The stable idempotency key still protects an at-least-once replay.
      logMarker(logger, "error", MAIL_LOG_MARKERS.transportFailed);
      return false;
    }
  };

  const sendOne = async (
    record: OutboundMessageRecord,
    at: UtcTimestamp,
  ): Promise<
    | { readonly outcome: "sent" }
    | { readonly outcome: "retried"; readonly code: MailTransportErrorCode }
    | { readonly outcome: "failed"; readonly code: MailSendFailureCode }
    | { readonly outcome: "skipped" }
  > => {
    const mailbox = await options.mailboxes.get(record.tenantId, record.mailboxId);
    if (mailbox === null || mailbox.tenantId !== record.tenantId) {
      const done = await finalize(
        record,
        "failed",
        "MAILBOX_NOT_FOUND",
        at,
        null,
        at,
      );
      return done
        ? { outcome: "failed", code: "MAILBOX_NOT_FOUND" }
        : { outcome: "skipped" };
    }
    if (!mailbox.outboundEnabled || mailbox.smtp === null) {
      const done = await finalize(
        record,
        "failed",
        "MAILBOX_OUTBOUND_DISABLED",
        at,
        null,
        at,
      );
      return done
        ? { outcome: "failed", code: "MAILBOX_OUTBOUND_DISABLED" }
        : { outcome: "skipped" };
    }
    const claim: OutboundMessageRecord = Object.freeze({
      ...record,
      state: "sending",
      updatedAt: at,
      version: record.version + 1n,
    });
    logMarker(logger, "info", MAIL_LOG_MARKERS.claimMessage);
    // START_BLOCK_CLAIM_MESSAGE
    try {
      await options.messages.saveOutbound(claim, record.version);
    } catch {
      return { outcome: "skipped" };
    }
    // END_BLOCK_CLAIM_MESSAGE
    const lease = await resolveLease(
      options.credentials,
      mailbox.smtp.passwordRef,
      logger,
    );
    if (lease === null) {
      logMarker(logger, "error", MAIL_LOG_MARKERS.resolveCredential);
      const done = await finalize(
        claim,
        "failed",
        "CREDENTIAL_UNAVAILABLE",
        at,
        null,
        at,
      );
      return done
        ? { outcome: "failed", code: "CREDENTIAL_UNAVAILABLE" }
        : { outcome: "skipped" };
    }
    const filesActor = filesActorFor({
      id: "system",
      kind: "service",
      tenantId: record.tenantId,
      permissions: MAIL_FILE_PERMISSIONS,
    });
    const downloaded: OutboundAttachment[] = [];
    let totalBytes = 0;
    try {
      for (const attachmentId of record.attachmentIds) {
        const file = await options.attachments.download(filesActor, {
          attachmentId,
        });
        totalBytes += file.content.length;
        if (
          file.content.length > limits.maxAttachmentBytes ||
          totalBytes > limits.maxTotalAttachmentBytes
        ) {
          throw new MailIntegrationError(
            "MAILINTEGRATION_SIZE_LIMIT_EXCEEDED",
            "An outbound attachment exceeds a configured size limit.",
            { field: "attachmentId", reason: "size-limit" },
          );
        }
        downloaded.push(
          Object.freeze({
            filename: file.filename,
            content: file.content,
          }),
        );
      }
    } catch (error) {
      const code: MailSendFailureCode =
        error instanceof MailIntegrationError &&
        error.code === "MAILINTEGRATION_SIZE_LIMIT_EXCEEDED"
          ? "ATTACHMENT_TOO_LARGE"
          : "ATTACHMENT_UNAVAILABLE";
      const done = await finalize(claim, "failed", code, at, null, at);
      return done
        ? { outcome: "failed", code }
        : { outcome: "skipped" };
    }
    let envelope: OutboundMailEnvelope;
    try {
      let html: string | null = null;
      if (record.bodyHtml !== null) {
        html = options.attachments.sanitize(record.bodyHtml).html;
      }
      envelope = renderEnvelope(record, mailbox, downloaded);
      envelope = Object.freeze({ ...envelope, html });
    } catch {
      const done = await finalize(
        claim,
        "failed",
        "MESSAGE_INVALID",
        at,
        null,
        at,
      );
      return done
        ? { outcome: "failed", code: "MESSAGE_INVALID" }
        : { outcome: "skipped" };
    }
    if (envelope.to.length === 0 || envelope.subject.trim().length === 0) {
      const done = await finalize(
        claim,
        "failed",
        "MESSAGE_INVALID",
        at,
        null,
        at,
      );
      return done
        ? { outcome: "failed", code: "MESSAGE_INVALID" }
        : { outcome: "skipped" };
    }
    const idempotencyKey =
      record.idempotencyKey.trim().length > 0
        ? record.idempotencyKey
        : `mail:out:${stableHash(`${record.tenantId}\u0000${record.id}`)}`;
    let receipt: SmtpSendReceipt | null = null;
    let transportFailure: {
      readonly code: MailTransportErrorCode;
      readonly transient: boolean;
    } | null = null;
    try {
      const answer = await options.smtp.send({
        connection: protocolConnection(mailbox.smtp, true),
        authentication: mailbox.smtp.authentication,
        credential: lease,
        envelope,
        idempotencyKey,
      });
      if (
        answer === null ||
        answer.accepted !== true ||
        typeof answer.providerMessageId !== "string" ||
        answer.providerMessageId.length === 0
      ) {
        transportFailure = { code: "SMTP_REJECTED", transient: false };
      } else {
        let acceptedAt = at;
        try {
          acceptedAt = requireUtc(answer.acceptedAt, "receipt.acceptedAt");
        } catch {
          acceptedAt = at;
        }
        receipt = Object.freeze({
          accepted: true,
          providerMessageId: answer.providerMessageId,
          acceptedAt,
        });
      }
    } catch (error) {
      transportFailure = boundedTransportFailure(error);
    }
    if (receipt !== null) {
      const done = await finalize(claim, "sent", null, at, receipt, at);
      return done ? { outcome: "sent" } : { outcome: "skipped" };
    }
    const failure =
      transportFailure ?? { code: "SMTP_UNKNOWN" as const, transient: true };
    const attemptsAfterFailure = claim.attempts + 1;
    if (failure.transient && attemptsAfterFailure < retry.maxAttempts) {
      const nextAttemptAt = plusMs(
        at,
        retryDelayMs(attemptsAfterFailure, retry),
      );
      logMarker(logger, "warn", MAIL_LOG_MARKERS.retryMessage);
      // START_BLOCK_RETRY_MESSAGE
      const done = await finalize(
        claim,
        "retrying",
        failure.code,
        nextAttemptAt,
        null,
        at,
      );
      // END_BLOCK_RETRY_MESSAGE
      return done
        ? { outcome: "retried", code: failure.code }
        : { outcome: "skipped" };
    }
    logMarker(logger, "error", MAIL_LOG_MARKERS.transportFailed);
    const done = await finalize(claim, "failed", failure.code, at, null, at);
    return done
      ? { outcome: "failed", code: failure.code }
      : { outcome: "skipped" };
  };

  const sendQueued = async (
    actorInput: unknown,
    inputInput: unknown = {},
  ): Promise<MailSendResult> => {
    const actor = requireMailActor(actorInput, "internal");
    const input = requireObject(inputInput, "input");
    assertAllowedKeys(input, ["at", "limit"], "input");
    const at =
      input["at"] === undefined
        ? nowUtc(options.clock)
        : requireUtc(input["at"], "input.at");
    const limit =
      input["limit"] === undefined
        ? 50
        : requirePositiveInteger(input["limit"], "input.limit", 1, 200);
    // START_BLOCK_SEND_QUEUED
    logMarker(logger, "info", MAIL_LOG_MARKERS.sendQueued);
    const due = await options.messages.listDueOutbound(actor.tenantId, at, limit);
    let attempted = 0;
    let sent = 0;
    let retried = 0;
    let failed = 0;
    let skipped = 0;
    const failures: MailSendFailure[] = [];
    for (const record of due) {
      const result = await sendOne(record, at);
      if (result.outcome === "skipped") {
        skipped += 1;
        continue;
      }
      attempted += 1;
      if (result.outcome === "sent") {
        sent += 1;
      } else if (result.outcome === "retried") {
        retried += 1;
      } else {
        failed += 1;
        failures.push(
          Object.freeze({ messageId: record.id, code: result.code }),
        );
      }
    }
    // END_BLOCK_SEND_QUEUED
    return Object.freeze({
      attempted,
      sent,
      retried,
      failed,
      skipped,
      failures: Object.freeze(failures),
    });
  };

  const sendNotificationEmail = async (
    request: NotificationEmailDeliveryRequest,
  ): Promise<void> => {
    if (options.notifications === undefined) {
      failPolicy("notifications", "notification-dispatch-port-required");
    }
    const requestRecord = requireObject(request, "notification");
    const recipient = requireBoundedString(
      requestRecord["recipientAddress"],
      "notification.recipientAddress",
      320,
    ).trim();
    if (!EMAIL_PATTERN.test(recipient)) {
      failInvalid("notification.recipientAddress", "must-be-a-valid-email-address");
    }
    const subject = requireBoundedString(
      requestRecord["subjectLine"],
      "notification.subjectLine",
      998,
    );
    const body = requireBoundedString(
      requestRecord["body"],
      "notification.body",
      limits.maxBodyBytes,
    );
    const deliveryKey = requireBoundedString(
      requestRecord["deliveryKey"],
      "notification.deliveryKey",
      256,
    );
    const target = await options.notifications.resolveMailbox(request);
    if (target === null) {
      throw new MailIntegrationError(
        "MAILINTEGRATION_NOT_FOUND",
        "No mailbox is configured for the notification.",
        { field: "notification", reason: "mailbox-not-found" },
      );
    }
    const mailbox = await options.mailboxes.get(
      target.tenantId,
      target.mailboxId,
    );
    if (mailbox === null || mailbox.tenantId !== target.tenantId) failNotFound();
    if (!mailbox.outboundEnabled || mailbox.smtp === null) {
      throw new MailIntegrationError(
        "MAILINTEGRATION_CONFIGURATION_DISABLED",
        "Outbound mail is disabled for the mailbox.",
        { field: "mailbox.outboundEnabled", reason: "outbound-disabled" },
      );
    }
    const lease = await resolveLease(
      options.credentials,
      mailbox.smtp.passwordRef,
      logger,
    );
    if (lease === null) {
      throw new MailIntegrationError(
        "MAILINTEGRATION_CREDENTIAL_UNAVAILABLE",
        "The mailbox credential is unavailable.",
        { field: "mailboxId", reason: "credential-unavailable" },
      );
    }
    const envelope: OutboundMailEnvelope = Object.freeze({
      from: mailbox.email,
      to: Object.freeze([recipient]),
      cc: Object.freeze([]),
      subject,
      text: body,
      html: null,
      attachments: Object.freeze([]),
    });
    logMarker(logger, "info", MAIL_LOG_MARKERS.sendQueued);
    try {
      const receipt = await options.smtp.send({
        connection: protocolConnection(mailbox.smtp, true),
        authentication: mailbox.smtp.authentication,
        credential: lease,
        envelope,
        idempotencyKey: `notification:${deliveryKey}`,
      });
      if (
        receipt === null ||
        receipt.accepted !== true ||
        typeof receipt.providerMessageId !== "string" ||
        receipt.providerMessageId.length === 0
      ) {
        throw new MailTransportError("SMTP_REJECTED");
      }
    } catch (error) {
      const failure = boundedTransportFailure(error);
      throw new MailTransportError(failure.code, {
        transient: failure.transient,
      });
    }
  };

  return Object.freeze({ sendQueued, sendNotificationEmail });
}

function createConfigurationService(
  options: MailIntegrationOptions,
): MailboxConfigurationService {
  return Object.freeze({
    list: async (actorInput: unknown): Promise<readonly MailboxConfigurationView[]> => {
      const actor = requireMailActor(actorInput, "configuration");
      const records = await options.mailboxes.list(actor.tenantId);
      return Object.freeze(
        records
          .filter((record) => record.tenantId === actor.tenantId)
          .map((record) => createMailboxConfigurationView(record)),
      );
    },
    get: async (
      actorInput: unknown,
      mailboxIdInput: unknown,
    ): Promise<MailboxConfigurationView> => {
      const actor = requireMailActor(actorInput, "configuration");
      const mailboxId = requireIdentifier(mailboxIdInput, "mailboxId");
      const record = await options.mailboxes.get(actor.tenantId, mailboxId);
      if (record === null || record.tenantId !== actor.tenantId) failNotFound();
      return createMailboxConfigurationView(record);
    },
  });
}

// START_CONTRACT: createMailIntegration
// INPUTS: Injected mailbox/message repositories, vault credential provider, IMAP/POP3 readers,
//         SMTP sender, M-044 attachment port, clock, id generator, limits, retry policy and logger.
// OUTPUTS: Frozen MailIntegration with configuration, sync, send, credentials and deduplicator.
// ERRORS: MAILINTEGRATION_INVALID_INPUT when an injected reader protocol or option is inconsistent.
// END_CONTRACT: createMailIntegration
export function createMailIntegration(
  options: MailIntegrationOptions,
): MailIntegration {
  if (options.imap.protocol !== "imap") {
    failInvalid("options.imap.protocol", "must-be-imap");
  }
  if (options.pop3.protocol !== "pop3") {
    failInvalid("options.pop3.protocol", "must-be-pop3");
  }
  const limits = resolveLimits(options.limits ?? {});
  const retry = resolveRetryPolicy(options.retry ?? {});
  const logger = options.logger ?? NOOP_MAIL_LOGGER;
  return Object.freeze({
    configuration: createConfigurationService(options),
    sync: createSyncService(options, limits, logger),
    send: createSendService(options, limits, retry, logger),
    credentials: options.credentials,
    deduplicator: createMessageDeduplicator(options.messages),
  });
}

const NOOP_MAIL_LOGGER: MailLogger = Object.freeze({
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
});

/** M-040 bridge: convert bounded M-041 transport failures into M-040's channel error contract. */
export function createNotificationEmailSender(
  send: MailSendService,
): NotificationEmailSender {
  return Object.freeze({
    send: async (request: NotificationEmailDeliveryRequest): Promise<void> => {
      try {
        await send.sendNotificationEmail(request);
      } catch (error) {
        const failure = boundedTransportFailure(error);
        throw new NotificationChannelError(failure.code);
      }
    },
  });
}

// ---------------------------------------------------------------------------
// In-memory adapters (deterministic tests and local composition)
// ---------------------------------------------------------------------------

export interface InMemoryMailboxRepositoryOptions {
  readonly mailboxes?: readonly unknown[];
  readonly syncStates?: readonly MailboxSyncState[];
}

export function createInMemoryMailboxRepository(
  seed: InMemoryMailboxRepositoryOptions = {},
): MailboxRepository {
  const mailboxes = new Map<string, MailboxConfiguration>();
  const states = new Map<string, MailboxSyncState>();
  const mailboxKey = (tenantId: string, mailboxId: string): string =>
    `${tenantId}\u0000${mailboxId}`;
  for (const input of seed.mailboxes ?? []) {
    const config = createMailboxConfiguration(input);
    mailboxes.set(mailboxKey(config.tenantId, config.id), config);
  }
  for (const state of seed.syncStates ?? []) {
    states.set(mailboxKey(state.tenantId, state.mailboxId), state);
  }
  return Object.freeze({
    get: async (tenantId: string, mailboxId: string) =>
      mailboxes.get(mailboxKey(tenantId, mailboxId)) ?? null,
    list: async (tenantId: string) =>
      Object.freeze(
        [...mailboxes.values()]
          .filter((record) => record.tenantId === tenantId)
          .sort((left, right) => left.id.localeCompare(right.id)),
      ),
    getSyncState: async (tenantId: string, mailboxId: string) =>
      states.get(mailboxKey(tenantId, mailboxId)) ?? null,
    saveSyncState: async (state: MailboxSyncState) => {
      states.set(mailboxKey(state.tenantId, state.mailboxId), state);
    },
  });
}

export function createInMemoryMailMessageRepository(): MailMessageRepository {
  const inbound = new Map<string, InboundCorrespondenceRecord>();
  const outbound = new Map<string, OutboundMessageRecord>();
  const inboundKey = (
    tenantId: string,
    mailboxId: string,
    providerMessageId: string,
  ): string => `${tenantId}\u0000${mailboxId}\u0000${providerMessageId}`;
  return Object.freeze({
    findInbound: async (
      tenantId: string,
      mailboxId: string,
      providerMessageId: string,
    ) => inbound.get(inboundKey(tenantId, mailboxId, providerMessageId)) ?? null,
    insertInbound: async (record: InboundCorrespondenceRecord) => {
      const key = inboundKey(
        record.tenantId,
        record.mailboxId,
        record.providerMessageId,
      );
      const existing = inbound.get(key);
      if (existing !== undefined) {
        return Object.freeze({ record: existing, inserted: false });
      }
      inbound.set(key, record);
      return Object.freeze({ record, inserted: true });
    },
    listInbound: async (tenantId: string, mailboxId: string) =>
      Object.freeze(
        [...inbound.values()]
          .filter(
            (record) =>
              record.tenantId === tenantId && record.mailboxId === mailboxId,
          )
          .sort((left, right) => left.createdAt.localeCompare(right.createdAt)),
      ),
    getOutbound: async (tenantId: string, messageId: string) => {
      const record = outbound.get(messageId);
      return record !== undefined && record.tenantId === tenantId ? record : null;
    },
    insertOutbound: async (record: OutboundMessageRecord) => {
      if (outbound.has(record.id)) {
        throw new MailIntegrationError(
          "MAILINTEGRATION_DUPLICATE_MESSAGE",
          "The outbound message id already exists.",
          { field: "id", reason: "duplicate-outbound-id" },
        );
      }
      outbound.set(record.id, record);
    },
    listOutbound: async (tenantId: string) =>
      Object.freeze(
        [...outbound.values()]
          .filter((record) => record.tenantId === tenantId)
          .sort((left, right) => left.id.localeCompare(right.id)),
      ),
    listDueOutbound: async (tenantId: string, at: UtcTimestamp, limit: number) =>
      Object.freeze(
        [...outbound.values()]
          .filter(
            (record) =>
              record.tenantId === tenantId &&
              (record.state === "queued" || record.state === "retrying") &&
              Date.parse(record.sendAt) <= Date.parse(at) &&
              Date.parse(record.nextAttemptAt) <= Date.parse(at),
          )
          .sort(
            (left, right) =>
              left.nextAttemptAt.localeCompare(right.nextAttemptAt) ||
              left.id.localeCompare(right.id),
          )
          .slice(0, limit),
      ),
    saveOutbound: async (
      record: OutboundMessageRecord,
      expectedVersion: bigint,
    ) => {
      const current = outbound.get(record.id);
      if (current === undefined) {
        throw new MailIntegrationError(
          "MAILINTEGRATION_NOT_FOUND",
          "The outbound message was not found.",
          { field: "id", reason: "not-found" },
        );
      }
      if (current.version !== expectedVersion) {
        failVersionConflict();
      }
      outbound.set(record.id, record);
    },
  });
}

export interface SeededCredentialLease {
  readonly reference: string;
  readonly leaseId?: string;
  readonly provider?: string;
  readonly expiresAt?: UtcTimestamp | null;
}

export function createInMemoryMailboxCredentialProvider(
  leases: readonly SeededCredentialLease[],
): MailboxCredentialProvider {
  const byReference = new Map<string, MailCredentialLease>();
  for (const seed of leases) {
    const reference = parseSecretReference(seed.reference, "credential.reference");
    byReference.set(
      reference,
      Object.freeze({
        reference,
        leaseId: seed.leaseId ?? `lease-${stableHash(reference)}`,
        provider: seed.provider ?? "vault",
        expiresAt: seed.expiresAt ?? null,
      }),
    );
  }
  return Object.freeze({
    resolve: async (reference: SecretReference) =>
      byReference.get(reference) ?? null,
  });
}

export interface CapturingMailLogger {
  readonly logger: MailLogger;
  readonly entries: readonly string[];
}

export function createCapturingMailLogger(): CapturingMailLogger {
  const entries: string[] = [];
  return Object.freeze({
    logger: Object.freeze({
      info: (message: string) => {
        entries.push(message);
      },
      warn: (message: string) => {
        entries.push(message);
      },
      error: (message: string) => {
        entries.push(message);
      },
    }),
    entries,
  });
}

