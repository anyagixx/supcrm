// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Route task, RFC, comment, billing, payroll and leave notifications through a durable outbox.
// SCOPE: Dump-derived notification routing and durable delivery for the confirmed SUP notification
//        senders: CommonModules.ОбщийЗадачи.СоздатьОповещениеПоЗадаче (EventSubscription
//        ПередЗаписьюЗадачи), СоздатьОповещениеПоКомментарию (ПриСозданииКомментария),
//        ПриЗаписиRFCПриЗаписи (ПриЗаписиRFC) and the leave status senders
//        СоздатьОповещениеЗаявлениеНаОтпуск / СоздатьОповещениеПоЛУВР. The module owns
//        (1) participation role resolution with the dump's merged-employee/role order rule,
//        (2) per-role per-status channel preferences and per-employee comment preferences,
//        (3) the permitted delivery-window rule of РасчитатьДатуВремяОтправки for email (inside ->
//        now, before -> window start, after -> next day window start) while Telegram stays
//        legacy-immediate, (4) a durable outbox aggregate with pending/scheduled/sending/sent/
//        failed/cancelled states, attempts, lastErrorCode, immutable attempt history, optimistic
//        version, dedupe key and scheduled instant, (5) an idempotent enqueue API (one notification
//        per recipient/channel/kind/subject event), cancellation and rescheduling, (6) a
//        replay-safe dispatcher with bounded exponential retries, stable idempotent delivery keys
//        and no re-send of sent rows, (7) canonical M-003 13-permission authorization with client
//        actors and client employees excluded, (8) typed errors, marker-only logging and
//        secret-free payload validation. Injected async outbox repositories, transaction manager,
//        clock, logger, id generator, template renderer, email/Telegram sender ports, preference
//        and relationship ports plus deterministic in-memory adapters. No direct PostgreSQL or
//        Node-only import; no recipient address, body or payload is logged.
// DEPENDS: M-002 Clock/DatabaseLogger/IdGenerator/SYSTEM_CLOCK/UtcTimestamp conventions and
//          toUtcTimestamp only. M-003 canonical internal roles and the 13-permission vocabulary are
//          mirrored structurally so no Node-only identity code enters the module graph. M-011's
//          confirmed delivery-window semantics are re-implemented behind the preference port (the
//          production adapter composes M-011.resolveEffectiveSchedule); M-004/M-021/M-022/M-023
//          participants arrive as validated participation-role references, never as imports.
// LINKS: docs/modules/M-040.xml; docs/verification/V-M-040.xml; UC-015; ADR-1.
// END_MODULE_CONTRACT

// START_MODULE_MAP
// NotificationRouter -> resolves participation-role recipients, applies status/comment preferences and the permitted delivery window, merges duplicate employees (marker BLOCK_RESOLVE_RECIPIENTS).
// NotificationTemplateService -> channel template renderer port with a safe default renderer (no bodies, no secrets).
// OutboxEmitter -> idempotent enqueue of one durable outbox row per recipient/channel/kind/subject event (marker BLOCK_ENQUEUE_MESSAGE).
// QuietHourResolver -> legacy delivery-window resolver for email and immediate Telegram scheduling.
// NotificationDispatcher -> replay-safe due-message dispatch with bounded retry/backoff and final failed states.
// NotificationMessage -> durable outbox aggregate (state machine, dedupe key, scheduled instant, attempts, lastErrorCode, immutable history).
// NotificationKind/NotificationChannel/NotificationParticipationRole -> confirmed dump vocabulary only.
// NotificationOutboxRepository/NotificationTransaction/NotificationTransactionManager -> async PostgreSQL-ready persistence ports.
// NotificationPreferencePort/NotificationRelationshipPort -> injected preference and employee/contact/relationship ports.
// NotificationEmailSender/NotificationTelegramSender -> channel sender ports with stable delivery keys.
// createInMemoryNotificationStore/createInMemoryNotificationPreferencePort/createInMemoryNotificationRelationshipPort -> deterministic test adapters.
// createNotificationService -> composition root returning router, templates, quiet-hour resolver, emitter and dispatcher.
// END_MODULE_MAP

// START_CHANGE_SUMMARY
// 2026-11-28 | M-040 initial implementation. Dump evidence (read-only sup_conf_xml):
// - Task status sender: EventSubscriptions/ПередЗаписьюЗадачи.xml ->
//   CommonModule.ОбщийЗадачи.СоздатьОповещениеПоЗадаче. It only fires when the status changed,
//   adds exactly Исполнитель, Инициатор, Ответственный and Автор, looks up the employee's
//   role-section row for the current status (ОповещенияИсполнитель for executor, ОповещенияИнициатор
//   for initiator/author, ОповещенияОтвественный for responsible), requires ОповещатьПоEmail/
//   ОповещатьПоTelegram plus a contact, creates one row per employee (later roles only append the
//   role string, they never change the channel flags) and sets the email ДатаОтправки from
//   РасчитатьДатуВремяОтправки while sending Telegram inside the same loop with no date check.
// - Email scheduling: CommonModules/ОбщийЗадачи/Ext/Module.bsl РасчитатьДатуВремяОтправки returns
//   now inside the window, the same day's window start before it and the next day's window start
//   after it. РаботаСПочтой.МассоваяОтправкаПисем then sends ИсходящиеПисьма rows whose
//   ДатаВремяОтправки is due and Отправлено = Ложь, which is the durable queued-email analogue.
//   This module models it as the aggregate scheduledAt/state pair, not as quiet hours
//   (M-011 note 3: ОповещениеРазВремяНач/Кон is the permitted delivery window).
// - Comment sender: EventSubscriptions/ПриСозданииКомментария.xml ->
//   СоздатьОповещениеПоКомментарию. It returns immediately when ЭтоНовый is false, adds the task
//   executor for an internal comment (initiator for a client comment, author for RFC/project),
//   always adds responsible and author, merges employees, filters by ОповещатьОКомментарияхПоEmail/
//   ПоTelegram plus contact presence, and suppresses Telegram to the comment author unless
//   ОповещатьОСвоихКомментариях is set.
// - RFC sender: EventSubscriptions/ПриЗаписиRFC.xml -> ПриЗаписиRFCПриЗаписи with the same windowed
//   email and immediate Telegram behavior for Инициатор, Ответственный and Автор.
// - Leave senders: Documents/ЗаявлениеНаОтпуск ObjectModule calls
//   ОбщийЗадачи.СоздатьОповещениеЗаявлениеНаОтпуск for the Отозван transition, taking recipients
//   from Constants.ПолучателиУведомленияОтпускОтозван and sending Telegram only;
//   Documents/ЛистУчета form calls СоздатьОповещениеПоЛУВР for Согласование/Согласован and sends
//   Telegram only to the responsible.
// - Confirmed kinds are therefore task.status-changed, rfc.status-changed, comment.created and
//   leave.status-changed. No billing or payroll sender exists in the dump, so no billing/payroll
//   kind is invented: they are documented deferrals.
// - Deferred (documented, not silently implemented): incident-created notifications
//   (РаботаСПочтой.ОтправкаУведомленияОСозданииИнцидента writes Calendar reminders through
//   НапоминанияПользователя, i.e. the M-023/M-055 reminder path), the periodic task reminders in
//   НапоминанияПользователяВызовСервера.СоздатьНапоминаниеОИзмененииСтатусаЗадачи (the active
//   task-status subscription above is the confirmed notification path), comment body and image
//   delivery (M-023 defers bodies; parity rule 4 forbids internal comment content in messages),
//   the ИсходящиеПисьма letter lifecycle and real SMTP/Bot API calls (M-041/M-042), job scheduling
//   (M-055), the daily task report and the unfilled-schedule mailing (M-055), and the per-status
//   RFC/leave preference matrices beyond the dump's tabular sections.
// - Contract refinement under the approved implementation policy: the documented invalid-input and
//   policy-violation codes are kept, and NOTIFICATIONSERVICE_NOT_FOUND,
//   NOTIFICATIONSERVICE_VERSION_CONFLICT, NOTIFICATIONSERVICE_INVALID_TRANSITION,
//   NOTIFICATIONSERVICE_DUPLICATE and NOTIFICATIONSERVICE_TRANSACTION_FAILED were added so callers
//   can act on each condition. Kind -> required canonical permission is an implementation seam
//   (task:update, task:comment, user:manage), never an invented permission value.
// - Security: payloads accept only flat primitive, non-sensitive keys; client actors and client
//   employees never receive notifications; provider error text is never stored; logging is
//   marker-only with no recipients, addresses or payload values.
// - Implementation evidence: notifications test suite (task status recipient set once, replay,
//   delivery-window deferral with rollover, immediate Telegram, cancellation, retry/backoff,
//   no double send, failed code only, preference/relationship filtering, client exclusion,
//   canonical permission rejection, deterministic ordering, markers and log hygiene), strict
//   typecheck and canonical mygrace verify.
// END_CHANGE_SUMMARY

import {
  SYSTEM_CLOCK,
  toUtcTimestamp,
  type Clock,
  type DatabaseLogger,
  type IdGenerator,
  type UtcTimestamp,
} from "../../../data/src/foundation/index";

// ---------------------------------------------------------------------------
// Typed errors
// ---------------------------------------------------------------------------

export type NotificationServiceErrorCode =
  | "NOTIFICATIONSERVICE_INVALID_INPUT"
  | "NOTIFICATIONSERVICE_POLICY_VIOLATION"
  | "NOTIFICATIONSERVICE_NOT_FOUND"
  | "NOTIFICATIONSERVICE_VERSION_CONFLICT"
  | "NOTIFICATIONSERVICE_INVALID_TRANSITION"
  | "NOTIFICATIONSERVICE_DUPLICATE"
  | "NOTIFICATIONSERVICE_TRANSACTION_FAILED";

export interface NotificationServiceErrorOptions {
  readonly field?: string;
  readonly reason?: string;
  readonly cause?: unknown;
}

export class NotificationServiceError extends Error {
  readonly code: NotificationServiceErrorCode;
  readonly field: string | null;
  readonly reason: string | null;
  override readonly cause: unknown;

  constructor(
    code: NotificationServiceErrorCode,
    message: string,
    options: NotificationServiceErrorOptions = {},
  ) {
    super(message);
    this.name = new.target.name;
    this.code = code;
    this.field = options.field ?? null;
    this.reason = options.reason ?? null;
    this.cause = options.cause;
  }
}

export function isNotificationServiceError(
  value: unknown,
  code?: NotificationServiceErrorCode,
): value is NotificationServiceError {
  return (
    value instanceof NotificationServiceError &&
    (code === undefined || value.code === code)
  );
}

function failInvalid(field: string, requirement: string): never {
  throw new NotificationServiceError(
    "NOTIFICATIONSERVICE_INVALID_INPUT",
    `${field} ${requirement}`,
    { field },
  );
}

function failPolicy(
  message: string,
  field = "permission",
  reason = "policy",
): never {
  throw new NotificationServiceError(
    "NOTIFICATIONSERVICE_POLICY_VIOLATION",
    message,
    { field, reason },
  );
}

function failNotFound(field = "notificationId"): never {
  throw new NotificationServiceError(
    "NOTIFICATIONSERVICE_NOT_FOUND",
    "The notification was not found.",
    { field },
  );
}

function failVersionConflict(
  expected: bigint,
  actual: bigint,
): never {
  throw new NotificationServiceError(
    "NOTIFICATIONSERVICE_VERSION_CONFLICT",
    "The notification was modified concurrently; reload and retry.",
    {
      field: "expectedVersion",
      reason: "version-conflict",
      cause: Object.freeze({ expectedVersion: expected, actualVersion: actual }),
    },
  );
}

function failInvalidTransition(reason: string): never {
  throw new NotificationServiceError(
    "NOTIFICATIONSERVICE_INVALID_TRANSITION",
    "The requested notification state transition is not allowed.",
    { field: "state", reason },
  );
}

function failDuplicate(): never {
  throw new NotificationServiceError(
    "NOTIFICATIONSERVICE_DUPLICATE",
    "The notification dedupe key already exists.",
    { field: "dedupeKey", reason: "duplicate" },
  );
}

// ---------------------------------------------------------------------------
// Canonical M-003 authority vocabulary (structurally mirrored)
// ---------------------------------------------------------------------------

/**
 * Exact canonical M-003 identity permission vocabulary (thirteen values). An
 * unknown or ad-hoc value fails closed; this module never invents a permission.
 * Mirrored instead of imported because M-003 pulls Node-only credential code
 * into the module graph.
 */
export const NOTIFICATION_PERMISSIONS = Object.freeze([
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

export type NotificationPermission =
  (typeof NOTIFICATION_PERMISSIONS)[number];

const NOTIFICATION_PERMISSION_SET: ReadonlySet<string> = new Set(
  NOTIFICATION_PERMISSIONS,
);

/** Canonical M-003 internal roles; client roles are never accepted. */
export const NOTIFICATION_INTERNAL_ROLES = Object.freeze([
  "administrator",
  "manager",
  "responsible",
  "executor",
  "initiator",
  "curator",
  "auditor",
  "viewer",
] as const);

const NOTIFICATION_INTERNAL_ROLE_SET: ReadonlySet<string> = new Set(
  NOTIFICATION_INTERNAL_ROLES,
);

/** Canonical M-003 client roles; parsed only to produce one uniform client denial. */
export const NOTIFICATION_CLIENT_ROLES = Object.freeze([
  "client_administrator",
  "client_manager",
  "client_member",
  "client_viewer",
] as const);

const NOTIFICATION_CLIENT_ROLE_SET: ReadonlySet<string> = new Set(
  NOTIFICATION_CLIENT_ROLES,
);

// ---------------------------------------------------------------------------
// Confirmed vocabulary
// ---------------------------------------------------------------------------

export const NOTIFICATION_CHANNELS = Object.freeze([
  "email",
  "telegram",
] as const);

export type NotificationChannel = (typeof NOTIFICATION_CHANNELS)[number];

export const NOTIFICATION_KINDS = Object.freeze([
  "task.status-changed",
  "rfc.status-changed",
  "comment.created",
  "leave.status-changed",
] as const);

export type NotificationKind = (typeof NOTIFICATION_KINDS)[number];

const NOTIFICATION_KIND_SET: ReadonlySet<string> = new Set(
  NOTIFICATION_KINDS,
);

export const NOTIFICATION_PARTICIPATION_ROLES = Object.freeze([
  "executor",
  "initiator",
  "responsible",
  "author",
  "recipient",
] as const);

export type NotificationParticipationRole =
  (typeof NOTIFICATION_PARTICIPATION_ROLES)[number];

const PARTICIPATION_ROLE_ORDER: readonly NotificationParticipationRole[] =
  Object.freeze([
    "executor",
    "initiator",
    "responsible",
    "author",
    "recipient",
  ]);

const PARTICIPATION_ROLE_SET: ReadonlySet<string> = new Set(
  NOTIFICATION_PARTICIPATION_ROLES,
);

export const NOTIFICATION_SUBJECT_KINDS = Object.freeze([
  "task",
  "rfc",
  "comment",
  "leave-request",
] as const);

export type NotificationSubjectKind =
  (typeof NOTIFICATION_SUBJECT_KINDS)[number];

export type NotificationMessageState =
  | "pending"
  | "scheduled"
  | "sending"
  | "sent"
  | "failed"
  | "cancelled";

export const NOTIFICATION_MESSAGE_STATES = Object.freeze([
  "pending",
  "scheduled",
  "sending",
  "sent",
  "failed",
  "cancelled",
] as const);

export type NotificationPayloadValue = string | number | boolean;

export type NotificationPayload = Readonly<
  Record<string, NotificationPayloadValue>
>;

export interface NotificationSubject {
  readonly kind: NotificationSubjectKind;
  readonly id: string;
  /** Human-readable source number; never an internal identifier of a person. */
  readonly displayNumber: string | null;
}

export interface NotificationParticipant {
  readonly employeeId: string;
  readonly roles: readonly NotificationParticipationRole[];
}

export interface NotificationActor {
  readonly id: string;
  readonly kind: "internal" | "client";
  /** Internal users carry the tenant id; client users carry their counterparty id. */
  readonly employerId: string;
  readonly roles: readonly string[];
  readonly permissions: readonly string[];
  /** Composition-root crosswalk to Catalog.Сотрудники. */
  readonly employeeId?: string | null;
}

export interface NotificationAttempt {
  readonly sequence: number;
  readonly at: UtcTimestamp;
  readonly state: NotificationMessageState;
  readonly attempt: number;
  readonly errorCode: string | null;
}

/**
 * Durable outbox aggregate. It carries no recipient address, subject body or
 * provider message so the row itself is safe to persist and inspect.
 */
export interface NotificationMessage {
  readonly id: string;
  readonly tenantId: string;
  readonly kind: NotificationKind;
  readonly subject: NotificationSubject;
  readonly recipientEmployeeId: string;
  /** Merged participation roles preserved for auditability. */
  readonly recipientRoles: readonly NotificationParticipationRole[];
  readonly channel: NotificationChannel;
  readonly payload: NotificationPayload;
  readonly dedupeKey: string;
  readonly scheduledAt: UtcTimestamp;
  readonly state: NotificationMessageState;
  readonly attempts: number;
  /** Bounded provider-agnostic code; never the raw provider message. */
  readonly lastErrorCode: string | null;
  readonly version: bigint;
  readonly createdAt: UtcTimestamp;
  readonly updatedAt: UtcTimestamp;
  readonly history: readonly NotificationAttempt[];
}

// ---------------------------------------------------------------------------
// Injected ports
// ---------------------------------------------------------------------------

export interface DeliveryWindow {
  /** Inclusive local minute of day, 0..1439. */
  readonly startMinute: number;
  /** Exclusive local minute of day, 0..1439. startMinute > endMinute means overnight. */
  readonly endMinute: number;
}

export interface DeliveryWindowView {
  readonly startMinute: number;
  readonly endMinute: number;
  readonly startTime: string;
  readonly endTime: string;
}

export interface NotificationChannelPreference {
  readonly email: boolean;
  readonly telegram: boolean;
}

export interface NotificationPreferenceSnapshot {
  readonly employeeId: string;
  readonly commentEmail: boolean;
  readonly commentTelegram: boolean;
  readonly deliveryWindows: readonly DeliveryWindow[];
  readonly timeZone: string;
}

export interface NotificationPreferencePort {
  readonly resolvePreferences: (input: {
    readonly tenantId: string;
    readonly employeeId: string;
  }) => Promise<NotificationPreferenceSnapshot>;
  readonly resolveStatusPreference: (input: {
    readonly tenantId: string;
    readonly employeeId: string;
    readonly kind: "task.status-changed" | "rfc.status-changed";
    readonly role: NotificationParticipationRole;
    readonly statusCode: string;
  }) => Promise<NotificationChannelPreference>;
  readonly resolveCommentPreference: (input: {
    readonly tenantId: string;
    readonly employeeId: string;
  }) => Promise<NotificationChannelPreference>;
}

export interface NotificationEmployee {
  readonly employeeId: string;
  readonly tenantId: string;
  readonly kind: "internal" | "client";
  readonly active: boolean;
  readonly isGroup: boolean;
  readonly emailAddress: string | null;
  readonly telegramUserId: string | null;
  readonly notifyOnOwnComments: boolean;
}

export interface NotificationRelationshipPort {
  readonly getEmployee: (input: {
    readonly tenantId: string;
    readonly employeeId: string;
  }) => Promise<NotificationEmployee | null>;
}

export interface NotificationRenderedTemplate {
  readonly subject: string;
  readonly text: string;
}

export interface NotificationTemplateInput {
  readonly kind: NotificationKind;
  readonly channel: NotificationChannel;
  readonly subject: NotificationSubject;
  readonly payload: NotificationPayload;
}

export interface NotificationTemplateService {
  readonly render: (
    input: NotificationTemplateInput,
  ) => Promise<NotificationRenderedTemplate>;
}

export interface NotificationDeliveryRequest {
  readonly notificationId: string;
  /** Stable idempotent key: the provider must deduplicate on it. */
  readonly deliveryKey: string;
  readonly dedupeKey: string;
  readonly kind: NotificationKind;
  readonly subject: NotificationSubject;
  readonly payload: NotificationPayload;
  readonly attempt: number;
  readonly scheduledAt: UtcTimestamp;
  readonly subjectLine: string;
  readonly body: string;
}

export interface NotificationEmailDeliveryRequest
  extends NotificationDeliveryRequest {
  readonly recipientAddress: string;
}

export interface NotificationTelegramDeliveryRequest
  extends NotificationDeliveryRequest {
  readonly telegramUserId: string;
}

export interface NotificationEmailSender {
  readonly send: (
    request: NotificationEmailDeliveryRequest,
  ) => Promise<void>;
}

export interface NotificationTelegramSender {
  readonly send: (
    request: NotificationTelegramDeliveryRequest,
  ) => Promise<void>;
}

/**
 * Provider failures must carry a bounded machine code. The raw provider message
 * is deliberately ignored by the outbox.
 */
export class NotificationChannelError extends Error {
  readonly code: string;

  constructor(code: string) {
    super("Channel delivery failed.");
    this.name = new.target.name;
    this.code = code;
  }
}

export interface NotificationOutboxRepository {
  readonly findById: (id: string) => Promise<NotificationMessage | null>;
  readonly findByDedupeKey: (
    tenantId: string,
    dedupeKey: string,
  ) => Promise<NotificationMessage | null>;
  readonly listBySubject: (
    tenantId: string,
    subjectKind: NotificationSubjectKind,
    subjectId: string,
  ) => Promise<readonly NotificationMessage[]>;
  readonly listDue: (
    at: UtcTimestamp,
    limit: number,
  ) => Promise<readonly NotificationMessage[]>;
  readonly insert: (message: NotificationMessage) => Promise<void>;
  readonly save: (
    message: NotificationMessage,
    expectedVersion: bigint,
  ) => Promise<void>;
}

export interface NotificationRepositories {
  readonly outbox: NotificationOutboxRepository;
}

export interface NotificationTransaction extends NotificationRepositories {
  readonly id: string;
}

export interface NotificationTransactionManager {
  readonly run: <TResult>(
    operation: (transaction: NotificationTransaction) => Promise<TResult>,
  ) => Promise<TResult>;
  readonly read: <TResult>(
    operation: (repositories: NotificationRepositories) => Promise<TResult>,
  ) => Promise<TResult>;
}

// ---------------------------------------------------------------------------
// Router / emitter / dispatcher contracts
// ---------------------------------------------------------------------------

export interface NotificationEnqueueCommand {
  readonly tenantId: string;
  readonly kind: NotificationKind;
  readonly subject: NotificationSubject;
  readonly participants: readonly NotificationParticipant[];
  /** Business event instant; part of the derived dedupe key. */
  readonly occurredAt: UtcTimestamp;
  /** Required for task/rfc status kinds: the status whose preferences apply. */
  readonly statusCode?: string | null;
  readonly payload?: NotificationPayload;
  /** Optional event key (for example a domain event id) overriding occurredAt. */
  readonly eventKey?: string | null;
  /** Optional dedupe prefix; employee and channel are always appended. */
  readonly dedupeKey?: string | null;
}

export interface NotificationPlannedChannel {
  readonly channel: NotificationChannel;
  readonly scheduledAt: UtcTimestamp;
  readonly immediate: boolean;
  /** 0 = today, 1 = the next day (business timezone). */
  readonly dayOffset: number;
}

export interface NotificationRecipientPlan {
  readonly employeeId: string;
  readonly roles: readonly NotificationParticipationRole[];
  readonly channels: readonly NotificationPlannedChannel[];
}

export interface NotificationRoutingResult {
  readonly recipients: readonly NotificationRecipientPlan[];
  /** Eligible employees whose enabled channels were all unavailable/disabled. */
  readonly suppressed: number;
  /** Client, inactive or group employees that never receive internal notifications. */
  readonly excluded: number;
  /** Participants whose employee row could not be resolved. */
  readonly unresolved: number;
}

export interface NotificationEnqueueResult {
  readonly messages: readonly NotificationMessage[];
  readonly created: number;
  readonly duplicates: number;
  readonly suppressed: number;
  readonly excluded: number;
  readonly unresolved: number;
}

export interface NotificationDispatchInput {
  readonly at?: Date;
  readonly limit?: number;
}

export interface NotificationDispatchResult {
  readonly attempted: number;
  readonly sent: number;
  readonly retried: number;
  readonly failed: number;
  readonly skipped: number;
}

export interface NotificationCancelInput {
  readonly notificationId: string;
  readonly expectedVersion?: bigint;
  readonly reason?: string;
}

export interface NotificationRescheduleInput {
  readonly notificationId: string;
  readonly scheduledAt: Date;
  readonly expectedVersion?: bigint;
}

export interface NotificationRouter {
  readonly resolveRecipients: (
    actor: NotificationActor,
    command: NotificationEnqueueCommand,
  ) => Promise<NotificationRoutingResult>;
}

export interface OutboxEmitter {
  readonly enqueue: (
    actor: NotificationActor,
    command: NotificationEnqueueCommand,
  ) => Promise<NotificationEnqueueResult>;
}

export interface NotificationWindowResolution {
  readonly inside: boolean;
  readonly activeWindow: DeliveryWindowView | null;
  readonly nextEligibleAt: UtcTimestamp;
  readonly nextEligibleMinute: number;
  readonly nextEligibleTime: string;
  readonly dayOffset: number;
}

export interface NotificationChannelSchedule {
  readonly channel: NotificationChannel;
  readonly immediate: boolean;
  readonly scheduledAt: UtcTimestamp;
  readonly dayOffset: number;
}

export interface QuietHourResolver {
  readonly resolveWindow: (input: {
    readonly windows: readonly DeliveryWindow[];
    readonly timeZone: string;
    readonly at: Date;
  }) => NotificationWindowResolution;
  readonly schedule: (input: {
    readonly channel: NotificationChannel;
    readonly windows: readonly DeliveryWindow[];
    readonly timeZone: string;
    readonly at: Date;
  }) => NotificationChannelSchedule;
}

export interface NotificationService {
  readonly router: NotificationRouter;
  readonly templates: NotificationTemplateService;
  readonly quietHours: QuietHourResolver;
  readonly emitter: OutboxEmitter;
  readonly dispatchDue: (
    input?: NotificationDispatchInput,
  ) => Promise<NotificationDispatchResult>;
  readonly cancel: (
    actor: NotificationActor,
    input: NotificationCancelInput,
  ) => Promise<NotificationMessage>;
  readonly reschedule: (
    actor: NotificationActor,
    input: NotificationRescheduleInput,
  ) => Promise<NotificationMessage>;
  readonly get: (
    actor: NotificationActor,
    notificationId: string,
  ) => Promise<NotificationMessage>;
  readonly listBySubject: (
    actor: NotificationActor,
    subject: NotificationSubject,
  ) => Promise<readonly NotificationMessage[]>;
}

export interface CreateNotificationServiceOptions {
  readonly transactions: NotificationTransactionManager;
  readonly emailSender: NotificationEmailSender;
  readonly telegramSender: NotificationTelegramSender;
  readonly preferences: NotificationPreferencePort;
  readonly relationships: NotificationRelationshipPort;
  readonly clock?: Clock;
  readonly logger?: DatabaseLogger;
  readonly idGenerator: IdGenerator;
  readonly templateRenderer?: NotificationTemplateService;
  /** Bounded retry budget per message; defaults to 3. */
  readonly maxAttempts?: number;
  /** Base exponential backoff in milliseconds; defaults to 60000. */
  readonly retryBackoffMs?: number;
  /** Backoff ceiling in milliseconds; defaults to 3600000. */
  readonly maxRetryBackoffMs?: number;
}

// ---------------------------------------------------------------------------
// Log markers and constants
// ---------------------------------------------------------------------------

export const NOTIFICATION_LOG_MARKERS = Object.freeze({
  resolveRecipients:
    "[NotificationService][NotificationRouter][BLOCK_RESOLVE_RECIPIENTS]",
  enqueue: "[NotificationService][OutboxEmitter][BLOCK_ENQUEUE_MESSAGE]",
  dispatch: "[NotificationService][NotificationDispatcher][BLOCK_DISPATCH_ITEM]",
  cancel: "[NotificationService][NotificationDispatcher][BLOCK_CANCEL_MESSAGE]",
  reschedule:
    "[NotificationService][NotificationDispatcher][BLOCK_RESCHEDULE_MESSAGE]",
  commit: "[NotificationService][OutboxStore][BLOCK_COMMIT]",
  rollback: "[NotificationService][OutboxStore][BLOCK_ROLLBACK]",
});

const MAX_ID_LENGTH = 128;
const MAX_STATUS_LENGTH = 128;
const MAX_DISPLAY_NUMBER_LENGTH = 64;
const MAX_PAYLOAD_KEYS = 32;
const MAX_PAYLOAD_VALUE_LENGTH = 500;
const MAX_TEMPLATE_LENGTH = 2_000;
const MAX_DELIVERY_WINDOWS = 24;
const MAX_PARTICIPANTS = 500;
const MINUTES_PER_DAY = 1_440;
const DEFAULT_MAX_ATTEMPTS = 3;
const DEFAULT_RETRY_BACKOFF_MS = 60_000;
const DEFAULT_MAX_RETRY_BACKOFF_MS = 3_600_000;
const DEFAULT_DISPATCH_LIMIT = 100;
const MAX_DISPATCH_LIMIT = 500;
const DEFAULT_TIME_ZONE = "Europe/Moscow";
const MAX_TIME_ZONE_LENGTH = 128;
const CONTROL_CHARACTER_PATTERN = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
const LINE_BREAK_PATTERN = /[\r\n]/;
const PAYLOAD_KEY_PATTERN = /^[A-Za-z][A-Za-z0-9]{0,63}$/;
const SAFE_ERROR_CODE_PATTERN = /^[A-Z][A-Z0-9_]{0,63}$/;
const SAFE_RENDERED_TEXT_PATTERN = /^[^\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]*$/;

/**
 * Security denylist for payload keys. A notification may describe a task
 * number, status or priority, never credentials, compensation, contact data,
 * comment bodies or internal notes.
 */
const SENSITIVE_PAYLOAD_KEY_PATTERN =
  /(pass(word)?|pwd|secret|token|credential|authorization|cookie|session|hash|salt|salary|payroll|compensation|amount|rate|tax|comment|phone|email|mail|telegram|address|private|personal|internal)/i;

const KIND_POLICIES: Readonly<
  Record<
    NotificationKind,
    {
      readonly roles: readonly NotificationParticipationRole[];
      readonly requiredPermission: NotificationPermission;
      readonly preferenceSource: "status" | "comment" | "none";
      readonly channels: readonly NotificationChannel[];
    }
  >
> = Object.freeze({
  "task.status-changed": Object.freeze({
    roles: Object.freeze([
      "executor",
      "initiator",
      "responsible",
      "author",
    ] as const),
    requiredPermission: "task:update" as const,
    preferenceSource: "status" as const,
    channels: NOTIFICATION_CHANNELS,
  }),
  "rfc.status-changed": Object.freeze({
    roles: Object.freeze(["initiator", "responsible", "author"] as const),
    requiredPermission: "task:update" as const,
    preferenceSource: "status" as const,
    channels: NOTIFICATION_CHANNELS,
  }),
  "comment.created": Object.freeze({
    roles: Object.freeze([
      "executor",
      "initiator",
      "responsible",
      "author",
    ] as const),
    requiredPermission: "task:comment" as const,
    preferenceSource: "comment" as const,
    channels: NOTIFICATION_CHANNELS,
  }),
  "leave.status-changed": Object.freeze({
    roles: Object.freeze(["recipient"] as const),
    requiredPermission: "user:manage" as const,
    preferenceSource: "none" as const,
    channels: Object.freeze(["telegram"] as const),
  }),
});

// ---------------------------------------------------------------------------
// Small validation helpers
// ---------------------------------------------------------------------------

function requirementRecord(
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
): string {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value !== value.trim() ||
    CONTROL_CHARACTER_PATTERN.test(value) ||
    value.length > maxLength
  ) {
    failInvalid(
      field,
      "must be a non-empty bounded string without surrounding whitespace or control characters.",
    );
  }
  return value;
}

function nullableBoundedString(
  value: unknown,
  field: string,
  maxLength: number,
): string | null {
  if (value === undefined || value === null) {
    return null;
  }
  return requireBoundedString(value, field, maxLength);
}

function requireId(value: unknown, field: string): string {
  return requireBoundedString(value, field, MAX_ID_LENGTH);
}

function requireBoolean(value: unknown, field: string): boolean {
  if (typeof value !== "boolean") {
    failInvalid(field, "must be a boolean.");
  }
  return value;
}

function requireVersion(value: unknown, field = "expectedVersion"): bigint {
  if (typeof value !== "bigint" || value < 1n) {
    failInvalid(field, "must be a positive bigint.");
  }
  return value;
}

function requireUtc(value: unknown, field: string): UtcTimestamp {
  try {
    return toUtcTimestamp(value);
  } catch {
    failInvalid(field, "must be a canonical ISO UTC timestamp.");
  }
}

function requireDate(value: unknown, field: string): Date {
  if (!(value instanceof Date) || !Number.isFinite(value.getTime())) {
    failInvalid(field, "must be a valid Date.");
  }
  return value;
}

function requirePositiveInteger(
  value: unknown,
  field: string,
  min: number,
  max: number,
): number {
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < min ||
    value > max
  ) {
    failInvalid(field, `must be an integer between ${min} and ${max}.`);
  }
  return value;
}

function requireNonNegativeInteger(
  value: unknown,
  field: string,
  max: number,
): number {
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < 0 ||
    value > max
  ) {
    failInvalid(field, `must be an integer between 0 and ${max}.`);
  }
  return value;
}

function requireTimeZone(value: unknown, field: string): string {
  const timeZone = requireBoundedString(value, field, MAX_TIME_ZONE_LENGTH);
  try {
    getFormatter(timeZone);
  } catch {
    failInvalid(field, "must be a valid IANA time zone.");
  }
  return timeZone;
}

function padNumber(value: number, width: number): string {
  return String(value).padStart(width, "0");
}

function formatMinutesOfDay(minutes: number): string {
  return `${padNumber(Math.floor(minutes / 60), 2)}:${padNumber(minutes % 60, 2)}`;
}

function compareStrings(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

// ---------------------------------------------------------------------------
// Secret-free payload validation
// ---------------------------------------------------------------------------

// START_CONTRACT: sanitizeNotificationPayload
// INPUTS: An untrusted flat payload object.
// OUTPUTS: A frozen flat record of safe primitive values.
// ERRORS: NOTIFICATIONSERVICE_INVALID_INPUT for nested values, unbounded values or sensitive keys.
// END_CONTRACT: sanitizeNotificationPayload
export function sanitizeNotificationPayload(
  value: unknown,
  field = "payload",
): NotificationPayload {
  if (value === undefined || value === null) {
    return Object.freeze({});
  }
  const record = requirementRecord(value, field);
  const entries = Object.entries(record);
  if (entries.length > MAX_PAYLOAD_KEYS) {
    failInvalid(field, `must not exceed ${MAX_PAYLOAD_KEYS} keys.`);
  }
  const sanitized: Record<string, NotificationPayloadValue> = {};
  for (const [key, raw] of entries) {
    if (!PAYLOAD_KEY_PATTERN.test(key)) {
      failInvalid(
        `${field}.${key}`,
        "must be a camelCase ASCII key without separators.",
      );
    }
    if (SENSITIVE_PAYLOAD_KEY_PATTERN.test(key)) {
      failInvalid(
        `${field}.${key}`,
        "must not carry sensitive fields (credentials, compensation, contacts, comments or internals).",
      );
    }
    if (typeof raw === "string") {
      if (
        raw.length > MAX_PAYLOAD_VALUE_LENGTH ||
        CONTROL_CHARACTER_PATTERN.test(raw) ||
        LINE_BREAK_PATTERN.test(raw)
      ) {
        failInvalid(
          `${field}.${key}`,
          "must be a bounded single-line string without control characters.",
        );
      }
      sanitized[key] = raw;
      continue;
    }
    if (typeof raw === "boolean") {
      sanitized[key] = raw;
      continue;
    }
    if (typeof raw === "number") {
      if (!Number.isFinite(raw)) {
        failInvalid(`${field}.${key}`, "must be a finite number.");
      }
      sanitized[key] = raw;
      continue;
    }
    failInvalid(
      `${field}.${key}`,
      "must be a string, finite number or boolean.",
    );
  }
  return Object.freeze(sanitized);
}

// ---------------------------------------------------------------------------
// Delivery-window resolution (M-011 legacy semantics)
// ---------------------------------------------------------------------------

const FORMATTER_CACHE = new Map<string, Intl.DateTimeFormat>();

function getFormatter(timeZone: string): Intl.DateTimeFormat {
  const cached = FORMATTER_CACHE.get(timeZone);
  if (cached !== undefined) {
    return cached;
  }
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone,
    calendar: "gregory",
    numberingSystem: "latn",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
  FORMATTER_CACHE.set(timeZone, formatter);
  return formatter;
}

interface ZonedMinuteParts {
  readonly isoDate: string;
  readonly minutesOfDay: number;
  readonly second: number;
}

function zonedMinuteParts(
  timeZone: string,
  instant: Date,
): ZonedMinuteParts {
  const parts: Record<string, string> = {};
  for (const part of getFormatter(timeZone).formatToParts(instant)) {
    if (part.type !== "literal") {
      parts[part.type] = part.value;
    }
  }
  const year = Number(parts.year);
  const month = Number(parts.month);
  const day = Number(parts.day);
  const rawHour = Number(parts.hour);
  const hour = rawHour === 24 ? 0 : rawHour;
  const minute = Number(parts.minute);
  const second = Number(parts.second);
  if (
    !Number.isInteger(year) ||
    !Number.isInteger(month) ||
    !Number.isInteger(day) ||
    !Number.isInteger(hour) ||
    !Number.isInteger(minute) ||
    !Number.isInteger(second)
  ) {
    failInvalid("timeZone", "could not interpret the evaluation instant.");
  }
  return Object.freeze({
    isoDate: `${padNumber(year, 4)}-${padNumber(month, 2)}-${padNumber(day, 2)}`,
    minutesOfDay: hour * 60 + minute,
    second,
  });
}

function isMinuteInWindow(
  minuteOfDay: number,
  window: DeliveryWindow,
): boolean {
  if (window.startMinute < window.endMinute) {
    return (
      minuteOfDay >= window.startMinute && minuteOfDay < window.endMinute
    );
  }
  return (
    minuteOfDay >= window.startMinute || minuteOfDay < window.endMinute
  );
}

function deliveryWindowView(window: DeliveryWindow): DeliveryWindowView {
  return Object.freeze({
    startMinute: window.startMinute,
    endMinute: window.endMinute,
    startTime: formatMinutesOfDay(window.startMinute),
    endTime: formatMinutesOfDay(window.endMinute),
  });
}

// START_CONTRACT: normalizeDeliveryWindows
// INPUTS: An untrusted delivery-window list.
// OUTPUTS: A frozen, deterministically ordered list of validated windows.
// ERRORS: NOTIFICATIONSERVICE_INVALID_INPUT for non-integer/out-of-range bounds, equal bounds or too many windows.
// END_CONTRACT: normalizeDeliveryWindows
export function normalizeDeliveryWindows(
  value: unknown,
  field = "deliveryWindows",
): readonly DeliveryWindow[] {
  if (!Array.isArray(value)) {
    failInvalid(field, "must be an array.");
  }
  if (value.length > MAX_DELIVERY_WINDOWS) {
    failInvalid(field, `must not exceed ${MAX_DELIVERY_WINDOWS} windows.`);
  }
  const windows: DeliveryWindow[] = [];
  for (const [index, raw] of value.entries()) {
    const record = requirementRecord(raw, `${field}[${index}]`);
    const startMinute = requireNonNegativeInteger(
      record["startMinute"],
      `${field}[${index}].startMinute`,
      MINUTES_PER_DAY - 1,
    );
    const endMinute = requireNonNegativeInteger(
      record["endMinute"],
      `${field}[${index}].endMinute`,
      MINUTES_PER_DAY - 1,
    );
    if (startMinute === endMinute) {
      failInvalid(
        `${field}[${index}]`,
        "must not have equal start and end minutes.",
      );
    }
    windows.push(Object.freeze({ startMinute, endMinute }));
  }
  windows.sort(
    (left, right) =>
      left.startMinute - right.startMinute ||
      left.endMinute - right.endMinute,
  );
  return Object.freeze(windows);
}

// START_CONTRACT: createQuietHourResolver
// INPUTS: No configuration; times come from the injected evaluation instant.
// OUTPUTS: A frozen resolver applying the legacy permitted-delivery-window rule.
// ERRORS: NOTIFICATIONSERVICE_INVALID_INPUT for invalid windows, instants or zones.
// END_CONTRACT: createQuietHourResolver
export function createQuietHourResolver(): QuietHourResolver {
  // START_BLOCK_RESOLVE_DELIVERY_WINDOW
  const resolveWindow = (input: {
    readonly windows: readonly DeliveryWindow[];
    readonly timeZone: string;
    readonly at: Date;
  }): NotificationWindowResolution => {
    const record = requirementRecord(input, "input");
    const windows = normalizeDeliveryWindows(record["windows"], "windows");
    const timeZone = requireTimeZone(record["timeZone"], "timeZone");
    const at = requireDate(record["at"], "at");
    const zoned = zonedMinuteParts(timeZone, at);
    // Snap to the local minute boundary so a scheduled instant never inherits
    // the evaluation second/millisecond (M-011 semantics).
    const minuteStart = new Date(
      at.getTime() - zoned.second * 1_000 - at.getMilliseconds(),
    );
    if (windows.length === 0) {
      return Object.freeze({
        inside: true,
        activeWindow: null,
        nextEligibleAt: toUtcTimestamp(at),
        nextEligibleMinute: zoned.minutesOfDay,
        nextEligibleTime: formatMinutesOfDay(zoned.minutesOfDay),
        dayOffset: 0,
      });
    }
    const activeWindow =
      windows.find((window) => isMinuteInWindow(zoned.minutesOfDay, window)) ??
      null;
    if (activeWindow !== null) {
      return Object.freeze({
        inside: true,
        activeWindow: deliveryWindowView(activeWindow),
        nextEligibleAt: toUtcTimestamp(at),
        nextEligibleMinute: zoned.minutesOfDay,
        nextEligibleTime: formatMinutesOfDay(zoned.minutesOfDay),
        dayOffset: 0,
      });
    }
    let bestDelta = Number.POSITIVE_INFINITY;
    let bestStart = zoned.minutesOfDay;
    for (const window of windows) {
      const delta =
        ((window.startMinute - zoned.minutesOfDay) % MINUTES_PER_DAY +
          MINUTES_PER_DAY) %
        MINUTES_PER_DAY;
      if (delta > 0 && delta < bestDelta) {
        bestDelta = delta;
        bestStart = window.startMinute;
      }
    }
    if (!Number.isFinite(bestDelta)) {
      // Defensive: every minute is covered, treat as "no restriction".
      return Object.freeze({
        inside: true,
        activeWindow: null,
        nextEligibleAt: toUtcTimestamp(at),
        nextEligibleMinute: zoned.minutesOfDay,
        nextEligibleTime: formatMinutesOfDay(zoned.minutesOfDay),
        dayOffset: 0,
      });
    }
    return Object.freeze({
      inside: false,
      activeWindow: null,
      nextEligibleAt: toUtcTimestamp(
        new Date(minuteStart.getTime() + bestDelta * 60_000),
      ),
      nextEligibleMinute: bestStart,
      nextEligibleTime: formatMinutesOfDay(bestStart),
      dayOffset: Math.floor(
        (zoned.minutesOfDay + bestDelta) / MINUTES_PER_DAY,
      ),
    });
  };
  // END_BLOCK_RESOLVE_DELIVERY_WINDOW

  const schedule = (input: {
    readonly channel: NotificationChannel;
    readonly windows: readonly DeliveryWindow[];
    readonly timeZone: string;
    readonly at: Date;
  }): NotificationChannelSchedule => {
    const record = requirementRecord(input, "input");
    const channel = requireChannel(record["channel"], "channel");
    const at = requireDate(record["at"], "at");
    if (channel === "telegram") {
      // Confirmed legacy behavior: Telegram is sent immediately, independent of
      // the employee's permitted email delivery window.
      return Object.freeze({
        channel,
        immediate: true,
        scheduledAt: toUtcTimestamp(at),
        dayOffset: 0,
      });
    }
    const resolution = resolveWindow({
      windows: normalizeDeliveryWindows(record["windows"], "windows"),
      timeZone: requireTimeZone(record["timeZone"], "timeZone"),
      at,
    });
    return Object.freeze({
      channel,
      immediate: resolution.inside,
      scheduledAt: resolution.nextEligibleAt,
      dayOffset: resolution.dayOffset,
    });
  };

  return Object.freeze({ resolveWindow, schedule });
}

// ---------------------------------------------------------------------------
// Default template renderer (safe metadata only)
// ---------------------------------------------------------------------------

function payloadLabel(
  payload: NotificationPayload,
  key: string,
): string | null {
  const value = payload[key];
  if (value === undefined) {
    return null;
  }
  return String(value);
}

// START_CONTRACT: createNotificationTemplateService
// INPUTS: Optional overrides; the default renderer uses only safe metadata.
// OUTPUTS: A frozen renderer producing bounded subject/text values.
// ERRORS: NOTIFICATIONSERVICE_INVALID_INPUT for malformed renderer output.
// END_CONTRACT: createNotificationTemplateService
export function createNotificationTemplateService(): NotificationTemplateService {
  // START_BLOCK_RENDER_TEMPLATE
  const render = async (
    input: NotificationTemplateInput,
  ): Promise<NotificationRenderedTemplate> => {
    const record = requirementRecord(input, "input");
    const kind = requireKind(record["kind"], "kind");
    const channel = requireChannel(record["channel"], "channel");
    const subject = requireSubject(record["subject"], "subject");
    const payload = sanitizeNotificationPayload(record["payload"], "payload");
    const number = subject.displayNumber ?? "—";
    const title = payloadLabel(payload, "subjectTitle");
    const status = payloadLabel(payload, "statusLabel");
    const priority = payloadLabel(payload, "priorityLabel");
    let subjectLine: string;
    let text: string;
    switch (kind) {
      case "task.status-changed":
        subjectLine = "Уведомление об изменении статуса задачи";
        text = `Задача №${number}${title === null ? "" : ` (${title})`}: статус изменён на ${status ?? "—"}.`;
        break;
      case "rfc.status-changed":
        subjectLine = "Уведомление об изменении статуса RFC";
        text = `RFC №${number}${title === null ? "" : ` (${title})`}: статус изменён на ${status ?? "—"}.`;
        break;
      case "comment.created":
        subjectLine = "Уведомление о новом комментарии";
        text = `Задача №${number}${title === null ? "" : ` (${title})`}: новый комментарий.`;
        break;
      case "leave.status-changed":
        subjectLine = "Уведомление о статусе заявления на отпуск";
        text = `Заявление на отпуск №${number}: статус изменён на ${status ?? "—"}.`;
        break;
    }
    if (priority !== null) {
      text = `${text} Приоритет: ${priority}.`;
    }
    if (channel === "telegram") {
      // Telegram uses one message field; the subject is folded into the text.
      text = `${subjectLine}\n${text}`;
      subjectLine = "";
    }
    const rendered = Object.freeze({
      subject: requireTemplateText(subjectLine, "subject"),
      text: requireTemplateText(text, "text"),
    });
    return rendered;
  };
  // END_BLOCK_RENDER_TEMPLATE
  return Object.freeze({ render });
}

function requireTemplateText(value: unknown, field: string): string {
  if (typeof value !== "string") {
    failInvalid(`rendered.${field}`, "must be a string.");
  }
  if (
    value.length > MAX_TEMPLATE_LENGTH ||
    !SAFE_RENDERED_TEXT_PATTERN.test(value) ||
    (field === "subject" && LINE_BREAK_PATTERN.test(value))
  ) {
    failInvalid(
      `rendered.${field}`,
      "must be a bounded string without control characters or subject line breaks.",
    );
  }
  return value;
}

// ---------------------------------------------------------------------------
// Vocabulary validators
// ---------------------------------------------------------------------------

function requireChannel(value: unknown, field: string): NotificationChannel {
  if (value !== "email" && value !== "telegram") {
    failInvalid(field, "must be email or telegram.");
  }
  return value;
}

function requireKind(value: unknown, field: string): NotificationKind {
  if (typeof value !== "string" || !NOTIFICATION_KIND_SET.has(value)) {
    failInvalid(field, "must be one of the confirmed notification kinds.");
  }
  return value as NotificationKind;
}

function requireSubjectKind(
  value: unknown,
  field: string,
): NotificationSubjectKind {
  if (
    value !== "task" &&
    value !== "rfc" &&
    value !== "comment" &&
    value !== "leave-request"
  ) {
    failInvalid(field, "must be task, rfc, comment or leave-request.");
  }
  return value;
}

function requireSubject(
  value: unknown,
  field: string,
): NotificationSubject {
  const record = requirementRecord(value, field);
  return Object.freeze({
    kind: requireSubjectKind(record["kind"], `${field}.kind`),
    id: requireId(record["id"], `${field}.id`),
    displayNumber: nullableBoundedString(
      record["displayNumber"],
      `${field}.displayNumber`,
      MAX_DISPLAY_NUMBER_LENGTH,
    ),
  });
}

function requireParticipationRole(
  value: unknown,
  field: string,
): NotificationParticipationRole {
  if (typeof value !== "string" || !PARTICIPATION_ROLE_SET.has(value)) {
    failInvalid(field, "must be a confirmed participation role.");
  }
  return value as NotificationParticipationRole;
}

function requireParticipant(
  value: unknown,
  field: string,
): NotificationParticipant {
  const record = requirementRecord(value, field);
  const employeeId = requireId(record["employeeId"], `${field}.employeeId`);
  const rawRoles = record["roles"];
  if (!Array.isArray(rawRoles) || rawRoles.length === 0) {
    failInvalid(`${field}.roles`, "must be a non-empty array.");
  }
  const roles: NotificationParticipationRole[] = [];
  for (const [index, role] of rawRoles.entries()) {
    roles.push(
      requireParticipationRole(role, `${field}.roles[${index}]`),
    );
  }
  return Object.freeze({
    employeeId,
    roles: Object.freeze(roles),
  });
}

function requireActor(value: unknown): NotificationActor {
  const record = requirementRecord(value, "actor");
  const id = requireId(record["id"], "actor.id");
  const kind = record["kind"];
  if (kind !== "internal" && kind !== "client") {
    failInvalid("actor.kind", "must be internal or client.");
  }
  const employerId = requireId(record["employerId"], "actor.employerId");
  const rawRoles = record["roles"];
  if (!Array.isArray(rawRoles)) {
    failInvalid("actor.roles", "must be an array.");
  }
  const allowedRoles =
    kind === "internal"
      ? NOTIFICATION_INTERNAL_ROLE_SET
      : NOTIFICATION_CLIENT_ROLE_SET;
  const roles: string[] = [];
  for (const role of rawRoles) {
    const bounded = requireBoundedString(role, "actor.roles", 64);
    if (!allowedRoles.has(bounded)) {
      failPolicy(
        "actor.roles contains a role outside the canonical identity set for this actor kind.",
        "actor.roles",
        "role",
      );
    }
    roles.push(bounded);
  }
  const rawPermissions = record["permissions"];
  if (!Array.isArray(rawPermissions)) {
    failInvalid("actor.permissions", "must be an array.");
  }
  const permissions: NotificationPermission[] = [];
  for (const permission of rawPermissions) {
    if (
      typeof permission !== "string" ||
      !NOTIFICATION_PERMISSION_SET.has(permission)
    ) {
      failPolicy(
        "actor.permissions contains a permission outside the canonical identity set.",
        "actor.permissions",
        "permission",
      );
    }
    permissions.push(permission as NotificationPermission);
  }
  const employeeId = nullableBoundedString(
    record["employeeId"],
    "actor.employeeId",
    MAX_ID_LENGTH,
  );
  return Object.freeze({
    id,
    kind,
    employerId,
    roles: Object.freeze(roles),
    permissions: Object.freeze(permissions),
    employeeId,
  });
}

function actorHasPermission(
  actor: NotificationActor,
  permission: NotificationPermission,
): boolean {
  return actor.permissions.includes(permission);
}

function assertActorCanEnqueue(
  actor: NotificationActor,
  kind: NotificationKind,
): void {
  if (actor.kind !== "internal") {
    failPolicy(
      "Only internal actors may queue internal notifications.",
      "actor.kind",
      "internal-actor",
    );
  }
  const required = KIND_POLICIES[kind].requiredPermission;
  if (!actorHasPermission(actor, required)) {
    failPolicy(
      `The actor lacks the ${required} permission required for ${kind}.`,
      "actor.permissions",
      "permission",
    );
  }
}

function assertInternalActor(actor: NotificationActor): void {
  if (actor.kind !== "internal") {
    failPolicy(
      "Only internal actors may read or change notifications.",
      "actor.kind",
      "internal-actor",
    );
  }
}

interface NormalizedEnqueueCommand {
  readonly tenantId: string;
  readonly kind: NotificationKind;
  readonly subject: NotificationSubject;
  readonly participants: readonly NotificationParticipant[];
  readonly occurredAt: UtcTimestamp;
  readonly statusCode: string | null;
  readonly payload: NotificationPayload;
  readonly eventKey: string;
  readonly dedupeKey: string | null;
}

function requireEnqueueCommand(
  value: unknown,
): NormalizedEnqueueCommand {
  const record = requirementRecord(value, "command");
  const tenantId = requireId(record["tenantId"], "command.tenantId");
  const kind = requireKind(record["kind"], "command.kind");
  const subject = requireSubject(record["subject"], "command.subject");
  const rawParticipants = record["participants"];
  if (!Array.isArray(rawParticipants) || rawParticipants.length === 0) {
    failInvalid("command.participants", "must be a non-empty array.");
  }
  if (rawParticipants.length > MAX_PARTICIPANTS) {
    failInvalid(
      "command.participants",
      `must not exceed ${MAX_PARTICIPANTS} entries.`,
    );
  }
  const participants: NotificationParticipant[] = [];
  for (const [index, participant] of rawParticipants.entries()) {
    participants.push(
      requireParticipant(participant, `command.participants[${index}]`),
    );
  }
  const occurredAt = requireUtc(record["occurredAt"], "command.occurredAt");
  const statusCode = nullableBoundedString(
    record["statusCode"],
    "command.statusCode",
    MAX_STATUS_LENGTH,
  );
  if (
    KIND_POLICIES[kind].preferenceSource === "status" &&
    statusCode === null
  ) {
    failInvalid(
      "command.statusCode",
      "is required for status-change notification kinds.",
    );
  }
  const payload = sanitizeNotificationPayload(
    record["payload"],
    "command.payload",
  );
  const explicitEventKey = nullableBoundedString(
    record["eventKey"],
    "command.eventKey",
    MAX_ID_LENGTH,
  );
  const explicitDedupeKey = nullableBoundedString(
    record["dedupeKey"],
    "command.dedupeKey",
    MAX_ID_LENGTH,
  );
  const eventKey =
    explicitEventKey ??
    `${occurredAt}${statusCode === null ? "" : `#${statusCode}`}`;
  return Object.freeze({
    tenantId,
    kind,
    subject,
    participants: Object.freeze(participants),
    occurredAt,
    statusCode,
    payload,
    eventKey,
    dedupeKey: explicitDedupeKey,
  });
}

// ---------------------------------------------------------------------------
// Dedupe and history
// ---------------------------------------------------------------------------

// START_CONTRACT: deriveNotificationDedupeKey
// INPUTS: Tenant, kind, subject, event key, employee and channel.
// OUTPUTS: A stable, length-bounded idempotency key.
// ERRORS: NOTIFICATIONSERVICE_INVALID_INPUT for malformed inputs.
// END_CONTRACT: deriveNotificationDedupeKey
export function deriveNotificationDedupeKey(input: {
  readonly tenantId: string;
  readonly kind: NotificationKind;
  readonly subject: NotificationSubject;
  readonly eventKey: string;
  readonly employeeId: string;
  readonly channel: NotificationChannel;
}): string {
  const tenantId = requireId(input.tenantId, "tenantId");
  const kind = requireKind(input.kind, "kind");
  const subject = requireSubject(input.subject, "subject");
  const eventKey = requireBoundedString(input.eventKey, "eventKey", MAX_ID_LENGTH);
  const employeeId = requireId(input.employeeId, "employeeId");
  const channel = requireChannel(input.channel, "channel");
  const parts = [
    "notification",
    "v1",
    tenantId,
    kind,
    subject.kind,
    subject.id,
    eventKey,
    employeeId,
    channel,
  ].map((part) => encodeURIComponent(part));
  const key = parts.join(":");
  if (key.length > 1_024) {
    failInvalid("dedupeKey", "must not exceed 1024 characters.");
  }
  return key;
}

function appendAttempt(
  history: readonly NotificationAttempt[],
  at: UtcTimestamp,
  state: NotificationMessageState,
  attempt: number,
  errorCode: string | null,
): readonly NotificationAttempt[] {
  return Object.freeze([
    ...history,
    Object.freeze({
      sequence: history.length + 1,
      at,
      state,
      attempt,
      errorCode,
    }),
  ]);
}

function compareMessages(
  left: NotificationMessage,
  right: NotificationMessage,
): number {
  return (
    compareStrings(left.scheduledAt, right.scheduledAt) ||
    compareStrings(left.createdAt, right.createdAt) ||
    compareStrings(left.id, right.id)
  );
}

// ---------------------------------------------------------------------------
// Runtime
// ---------------------------------------------------------------------------

interface NotificationRuntime {
  readonly transactions: NotificationTransactionManager;
  readonly clock: Clock;
  readonly logger: DatabaseLogger;
  readonly idGenerator: IdGenerator;
  readonly templates: NotificationTemplateService;
  readonly quietHours: QuietHourResolver;
  readonly emailSender: NotificationEmailSender;
  readonly telegramSender: NotificationTelegramSender;
  readonly preferences: NotificationPreferencePort;
  readonly relationships: NotificationRelationshipPort;
  readonly maxAttempts: number;
  readonly retryBackoffMs: number;
  readonly maxRetryBackoffMs: number;
}

function resolveLogger(logger: DatabaseLogger): DatabaseLogger {
  if (
    logger === null ||
    typeof logger !== "object" ||
    typeof logger.info !== "function"
  ) {
    failInvalid("logger", "must provide an info() function.");
  }
  return logger;
}

function logSafely(
  logger: DatabaseLogger,
  level: "info" | "warn" | "error",
  message: string,
): void {
  try {
    logger[level]?.(message);
  } catch {
    // Logging must never change transaction state or expose an injected error.
  }
}

function requireSender<T extends { readonly send: unknown }>(
  value: unknown,
  field: string,
): T {
  if (
    value === null ||
    typeof value !== "object" ||
    typeof (value as { readonly send?: unknown }).send !== "function"
  ) {
    failInvalid(field, "must provide a send() function.");
  }
  return value as T;
}

function createRuntime(
  options: CreateNotificationServiceOptions,
): NotificationRuntime {
  const record = requirementRecord(options, "options");
  const transactions = record["transactions"];
  if (
    transactions === null ||
    typeof transactions !== "object" ||
    typeof (transactions as { readonly run?: unknown }).run !== "function" ||
    typeof (transactions as { readonly read?: unknown }).read !== "function"
  ) {
    failInvalid("options.transactions", "must provide a transaction manager.");
  }
  const emailSender = requireSender<NotificationEmailSender>(
    record["emailSender"],
    "options.emailSender",
  );
  const telegramSender = requireSender<NotificationTelegramSender>(
    record["telegramSender"],
    "options.telegramSender",
  );
  const preferences = record["preferences"];
  if (
    preferences === null ||
    typeof preferences !== "object" ||
    typeof (preferences as { readonly resolvePreferences?: unknown })
      .resolvePreferences !== "function"
  ) {
    failInvalid("options.preferences", "must provide a preference port.");
  }
  const relationships = record["relationships"];
  if (
    relationships === null ||
    typeof relationships !== "object" ||
    typeof (relationships as { readonly getEmployee?: unknown }).getEmployee !==
      "function"
  ) {
    failInvalid("options.relationships", "must provide a relationship port.");
  }
  if (typeof options.idGenerator !== "function") {
    failInvalid("options.idGenerator", "must provide an id generator function.");
  }
  const clock = options.clock ?? SYSTEM_CLOCK;
  if (
    clock === null ||
    typeof clock !== "object" ||
    typeof clock.now !== "function"
  ) {
    failInvalid("options.clock", "must provide a clock with a now() function.");
  }
  const templateRenderer = record["templateRenderer"];
  if (
    templateRenderer !== undefined &&
    (templateRenderer === null ||
      typeof templateRenderer !== "object" ||
      typeof (templateRenderer as { readonly render?: unknown }).render !==
        "function")
  ) {
    failInvalid(
      "options.templateRenderer",
      "must provide a render() function.",
    );
  }
  const templates =
    options.templateRenderer ?? createNotificationTemplateService();
  const maxAttempts =
    options.maxAttempts === undefined
      ? DEFAULT_MAX_ATTEMPTS
      : requirePositiveInteger(options.maxAttempts, "maxAttempts", 1, 10);
  const retryBackoffMs =
    options.retryBackoffMs === undefined
      ? DEFAULT_RETRY_BACKOFF_MS
      : requireNonNegativeInteger(
          options.retryBackoffMs,
          "retryBackoffMs",
          DEFAULT_MAX_RETRY_BACKOFF_MS,
        );
  const maxRetryBackoffMs =
    options.maxRetryBackoffMs === undefined
      ? DEFAULT_MAX_RETRY_BACKOFF_MS
      : requireNonNegativeInteger(
          options.maxRetryBackoffMs,
          "maxRetryBackoffMs",
          DEFAULT_MAX_RETRY_BACKOFF_MS,
        );
  if (maxRetryBackoffMs < retryBackoffMs) {
    failInvalid(
      "maxRetryBackoffMs",
      "must be greater than or equal to retryBackoffMs.",
    );
  }
  return Object.freeze({
    transactions: transactions as NotificationTransactionManager,
    clock,
    logger: resolveLogger(
      options.logger ?? Object.freeze({ info: () => undefined }),
    ),
    idGenerator: options.idGenerator,
    templates,
    quietHours: createQuietHourResolver(),
    emailSender,
    telegramSender,
    preferences: preferences as NotificationPreferencePort,
    relationships: relationships as NotificationRelationshipPort,
    maxAttempts,
    retryBackoffMs,
    maxRetryBackoffMs,
  });
}

function nowUtc(runtime: NotificationRuntime): UtcTimestamp {
  return requireUtc(runtime.clock.now(), "clock.now");
}

function nextId(runtime: NotificationRuntime): string {
  const generated = runtime.idGenerator();
  if (typeof generated !== "string" || generated.length === 0) {
    failInvalid("idGenerator", "must return a non-empty identifier.");
  }
  return requireId(generated, "idGenerator");
}

// ---------------------------------------------------------------------------
// Recipient planning (dump-derived)
// ---------------------------------------------------------------------------

interface MergedParticipant {
  readonly employeeId: string;
  readonly roles: readonly NotificationParticipationRole[];
  readonly effectiveRole: NotificationParticipationRole;
}

function mergeParticipants(
  participants: readonly NotificationParticipant[],
  allowedRoles: readonly NotificationParticipationRole[],
): readonly MergedParticipant[] {
  const allowed = new Set(allowedRoles);
  const merged = new Map<string, Set<NotificationParticipationRole>>();
  for (const participant of participants) {
    for (const role of participant.roles) {
      if (!allowed.has(role)) {
        continue;
      }
      const roles = merged.get(participant.employeeId) ?? new Set();
      roles.add(role);
      merged.set(participant.employeeId, roles);
    }
  }
  const result: MergedParticipant[] = [];
  for (const [employeeId, roles] of merged) {
    const ordered = PARTICIPATION_ROLE_ORDER.filter((role) =>
      roles.has(role),
    );
    const effectiveRole = ordered[0];
    if (effectiveRole === undefined) {
      continue;
    }
    result.push(
      Object.freeze({
        employeeId,
        roles: Object.freeze(ordered),
        effectiveRole,
      }),
    );
  }
  result.sort((left, right) => compareStrings(left.employeeId, right.employeeId));
  return Object.freeze(result);
}

// START_CONTRACT: planNotification
// INPUTS: A validated actor and command plus the injected preference/relationship ports.
// OUTPUTS: Deterministic recipient plans with channel-specific absolute schedules.
// ERRORS: NOTIFICATIONSERVICE_POLICY_VIOLATION for client actors, non-canonical authority or tenant mismatch.
// END_CONTRACT: planNotification
async function planNotification(
  runtime: NotificationRuntime,
  actorInput: unknown,
  commandInput: unknown,
): Promise<{
  readonly actor: NotificationActor;
  readonly command: NormalizedEnqueueCommand;
  readonly routing: NotificationRoutingResult;
}> {
  const actor = requireActor(actorInput);
  const command = requireEnqueueCommand(commandInput);
  assertActorCanEnqueue(actor, command.kind);
  if (actor.employerId !== command.tenantId) {
    failPolicy(
      "The actor tenant does not match the notification tenant.",
      "command.tenantId",
      "tenant",
    );
  }
  const policy = KIND_POLICIES[command.kind];
  const merged = mergeParticipants(command.participants, policy.roles);
  const now = nowUtc(runtime);
  const at = new Date(now);
  const recipients: NotificationRecipientPlan[] = [];
  let suppressed = 0;
  let excluded = 0;
  let unresolved = 0;
  for (const participant of merged) {
    const employee = await runtime.relationships.getEmployee({
      tenantId: command.tenantId,
      employeeId: participant.employeeId,
    });
    if (employee === null) {
      // An unresolvable participant is skipped instead of inventing a contact.
      unresolved += 1;
      continue;
    }
    if (
      employee.kind !== "internal" ||
      !employee.active ||
      employee.isGroup
    ) {
      // Clients, dismissed/deleted employees and hierarchy folders never
      // receive internal notifications.
      excluded += 1;
      continue;
    }
    let channelPreference: NotificationChannelPreference;
    if (policy.preferenceSource === "status") {
      const statusCode = command.statusCode;
      if (statusCode === null) {
        failInvalid(
          "command.statusCode",
          "is required for status-change notification kinds.",
        );
      }
      channelPreference = await runtime.preferences.resolveStatusPreference({
        tenantId: command.tenantId,
        employeeId: employee.employeeId,
        kind: command.kind as "task.status-changed" | "rfc.status-changed",
        role: participant.effectiveRole,
        statusCode,
      });
    } else if (policy.preferenceSource === "comment") {
      channelPreference = await runtime.preferences.resolveCommentPreference({
        tenantId: command.tenantId,
        employeeId: employee.employeeId,
      });
    } else {
      channelPreference = Object.freeze({ email: true, telegram: true });
    }
    const snapshot = await runtime.preferences.resolvePreferences({
      tenantId: command.tenantId,
      employeeId: employee.employeeId,
    });
    const channels: NotificationPlannedChannel[] = [];
    for (const channel of policy.channels) {
      if (channel === "email") {
        if (!channelPreference.email || employee.emailAddress === null) {
          continue;
        }
        const schedule = runtime.quietHours.schedule({
          channel: "email",
          windows: snapshot.deliveryWindows,
          timeZone: snapshot.timeZone,
          at,
        });
        channels.push(
          Object.freeze({
            channel: "email",
            scheduledAt: schedule.scheduledAt,
            immediate: schedule.immediate,
            dayOffset: schedule.dayOffset,
          }),
        );
        continue;
      }
      if (!channelPreference.telegram || employee.telegramUserId === null) {
        continue;
      }
      if (
        command.kind === "comment.created" &&
        actor.employeeId !== null &&
        actor.employeeId === employee.employeeId &&
        !employee.notifyOnOwnComments
      ) {
        // Dump parity: a Telegram copy of the actor's own comment is suppressed
        // unless ОповещатьОСвоихКомментариях is set.
        continue;
      }
      const schedule = runtime.quietHours.schedule({
        channel: "telegram",
        windows: snapshot.deliveryWindows,
        timeZone: snapshot.timeZone,
        at,
      });
      channels.push(
        Object.freeze({
          channel: "telegram",
          scheduledAt: schedule.scheduledAt,
          immediate: true,
          dayOffset: schedule.dayOffset,
        }),
      );
    }
    channels.sort(
      (left, right) =>
        NOTIFICATION_CHANNELS.indexOf(left.channel) -
        NOTIFICATION_CHANNELS.indexOf(right.channel),
    );
    if (channels.length === 0) {
      suppressed += 1;
      continue;
    }
    recipients.push(
      Object.freeze({
        employeeId: employee.employeeId,
        roles: participant.roles,
        channels: Object.freeze(channels),
      }),
    );
  }
  logSafely(
    runtime.logger,
    "info",
    `${NOTIFICATION_LOG_MARKERS.resolveRecipients} Notification recipients resolved.`,
  );
  return Object.freeze({
    actor,
    command,
    routing: Object.freeze({
      recipients: Object.freeze(recipients),
      suppressed,
      excluded,
      unresolved,
    }),
  });
}

// ---------------------------------------------------------------------------
// Message construction
// ---------------------------------------------------------------------------

function buildMessage(
  runtime: NotificationRuntime,
  command: NormalizedEnqueueCommand,
  recipient: NotificationRecipientPlan,
  channel: NotificationPlannedChannel,
  now: UtcTimestamp,
): NotificationMessage {
  const dedupeKey =
    command.dedupeKey === null
      ? deriveNotificationDedupeKey({
          tenantId: command.tenantId,
          kind: command.kind,
          subject: command.subject,
          eventKey: command.eventKey,
          employeeId: recipient.employeeId,
          channel: channel.channel,
        })
      : `${command.dedupeKey}:${encodeURIComponent(recipient.employeeId)}:${channel.channel}`;
  const state: NotificationMessageState =
    Date.parse(channel.scheduledAt) <= Date.parse(now)
      ? "pending"
      : "scheduled";
  const history = appendAttempt([], now, state, 0, null);
  return Object.freeze({
    id: nextId(runtime),
    tenantId: command.tenantId,
    kind: command.kind,
    subject: command.subject,
    recipientEmployeeId: recipient.employeeId,
    recipientRoles: recipient.roles,
    channel: channel.channel,
    payload: command.payload,
    dedupeKey,
    scheduledAt: channel.scheduledAt,
    state,
    attempts: 0,
    lastErrorCode: null,
    version: 1n,
    createdAt: now,
    updatedAt: now,
    history,
  });
}

// ---------------------------------------------------------------------------
// Enqueue
// ---------------------------------------------------------------------------

function sanitizeErrorMessageCode(error: unknown): string {
  if (error instanceof NotificationChannelError) {
    const code = error.code.trim();
    if (SAFE_ERROR_CODE_PATTERN.test(code)) {
      return code;
    }
  }
  return "PROVIDER_ERROR";
}

// START_CONTRACT: createNotificationService
// INPUTS: Injected outbox transaction manager, senders, preference/relationship ports, clock, logger, id generator and template renderer.
// OUTPUTS: A frozen service exposing router, templates, quiet-hour resolver, idempotent emitter, replay-safe dispatcher, cancellation, rescheduling and reads.
// ERRORS: Typed NOTIFICATIONSERVICE_* errors; provider text and payload values never leak.
// END_CONTRACT: createNotificationService
export function createNotificationService(
  options: CreateNotificationServiceOptions,
): NotificationService {
  const runtime = createRuntime(options);

  const router: NotificationRouter = Object.freeze({
    resolveRecipients: async (
      actor: NotificationActor,
      command: NotificationEnqueueCommand,
    ): Promise<NotificationRoutingResult> => {
      const planned = await planNotification(runtime, actor, command);
      return planned.routing;
    },
  });

  // START_BLOCK_ENQUEUE_MESSAGE
  const enqueue = async (
    actorInput: unknown,
    commandInput: unknown,
  ): Promise<NotificationEnqueueResult> => {
    const planned = await planNotification(runtime, actorInput, commandInput);
    const { command, routing } = planned;
    const now = nowUtc(runtime);
    logSafely(
      runtime.logger,
      "info",
      `${NOTIFICATION_LOG_MARKERS.enqueue} Notification message enqueued.`,
    );
    try {
      return await runtime.transactions.run(async (transaction) => {
        const created: NotificationMessage[] = [];
        let duplicates = 0;
        for (const recipient of routing.recipients) {
          for (const channel of recipient.channels) {
            const message = buildMessage(
              runtime,
              command,
              recipient,
              channel,
              now,
            );
            const existing = await transaction.outbox.findByDedupeKey(
              message.tenantId,
              message.dedupeKey,
            );
            if (existing !== null) {
              duplicates += 1;
              continue;
            }
            try {
              await transaction.outbox.insert(message);
            } catch (error) {
              if (isNotificationServiceError(error, "NOTIFICATIONSERVICE_DUPLICATE")) {
                duplicates += 1;
                continue;
              }
              throw error;
            }
            created.push(message);
          }
        }
        return Object.freeze({
          messages: Object.freeze(created),
          created: created.length,
          duplicates,
          suppressed: routing.suppressed,
          excluded: routing.excluded,
          unresolved: routing.unresolved,
        });
      });
    } catch (error) {
      if (error instanceof NotificationServiceError) {
        throw error;
      }
      throw new NotificationServiceError(
        "NOTIFICATIONSERVICE_TRANSACTION_FAILED",
        "The notification transaction failed and staged rows were discarded.",
        { cause: error },
      );
    }
  };
  // END_BLOCK_ENQUEUE_MESSAGE

  const emitter: OutboxEmitter = Object.freeze({ enqueue });

  const loadOwnedMessage = async (
    actor: NotificationActor,
    notificationId: string,
  ): Promise<NotificationMessage> => {
    const id = requireId(notificationId, "notificationId");
    const message = await runtime.transactions.read(async (repositories) =>
      repositories.outbox.findById(id),
    );
    if (message === null || message.tenantId !== actor.employerId) {
      // Cross-tenant access reports not-found so existence never leaks.
      failNotFound();
    }
    return message;
  };

  const cancel = async (
    actorInput: unknown,
    input: unknown,
  ): Promise<NotificationMessage> => {
    const actor = requireActor(actorInput);
    assertInternalActor(actor);
    const record = requirementRecord(input, "input");
    const message = await loadOwnedMessage(
      actor,
      requireId(record["notificationId"], "notificationId"),
    );
    const required = KIND_POLICIES[message.kind].requiredPermission;
    if (!actorHasPermission(actor, required)) {
      failPolicy(
        `The actor lacks the ${required} permission required to change this notification.`,
        "actor.permissions",
        "permission",
      );
    }
    if (message.state === "cancelled") {
      // Idempotent cancellation replay.
      return message;
    }
    if (message.state !== "pending" && message.state !== "scheduled") {
      failInvalidTransition(`${message.state}-notification`);
    }
    const expectedVersion =
      record["expectedVersion"] === undefined
        ? message.version
        : requireVersion(record["expectedVersion"]);
    const now = nowUtc(runtime);
    return runtime.transactions.run(async (transaction) => {
      const current = await transaction.outbox.findById(message.id);
      if (current === null || current.tenantId !== actor.employerId) {
        failNotFound();
      }
      if (current.state === "cancelled") {
        return current;
      }
      if (current.state !== "pending" && current.state !== "scheduled") {
        failInvalidTransition(`${current.state}-notification`);
      }
      const updated: NotificationMessage = Object.freeze({
        ...current,
        state: "cancelled" as const,
        version: current.version + 1n,
        updatedAt: now,
        history: appendAttempt(
          current.history,
          now,
          "cancelled",
          current.attempts,
          null,
        ),
      });
      try {
        await transaction.outbox.save(updated, expectedVersion);
      } catch (error) {
        if (error instanceof NotificationServiceError) {
          throw error;
        }
        throw new NotificationServiceError(
          "NOTIFICATIONSERVICE_TRANSACTION_FAILED",
          "The notification transaction failed and staged rows were discarded.",
          { cause: error },
        );
      }
      logSafely(
        runtime.logger,
        "info",
        `${NOTIFICATION_LOG_MARKERS.cancel} Notification cancelled.`,
      );
      return updated;
    });
  };

  const reschedule = async (
    actorInput: unknown,
    input: unknown,
  ): Promise<NotificationMessage> => {
    const actor = requireActor(actorInput);
    assertInternalActor(actor);
    const record = requirementRecord(input, "input");
    const message = await loadOwnedMessage(
      actor,
      requireId(record["notificationId"], "notificationId"),
    );
    const required = KIND_POLICIES[message.kind].requiredPermission;
    if (!actorHasPermission(actor, required)) {
      failPolicy(
        `The actor lacks the ${required} permission required to change this notification.`,
        "actor.permissions",
        "permission",
      );
    }
    if (message.state !== "pending" && message.state !== "scheduled") {
      failInvalidTransition(`${message.state}-notification`);
    }
    const scheduledAt = requireUtc(record["scheduledAt"], "scheduledAt");
    const expectedVersion =
      record["expectedVersion"] === undefined
        ? message.version
        : requireVersion(record["expectedVersion"]);
    const now = nowUtc(runtime);
    return runtime.transactions.run(async (transaction) => {
      const current = await transaction.outbox.findById(message.id);
      if (current === null || current.tenantId !== actor.employerId) {
        failNotFound();
      }
      if (current.state !== "pending" && current.state !== "scheduled") {
        failInvalidTransition(`${current.state}-notification`);
      }
      const state: NotificationMessageState =
        Date.parse(scheduledAt) <= Date.parse(now) ? "pending" : "scheduled";
      const updated: NotificationMessage = Object.freeze({
        ...current,
        scheduledAt,
        state,
        version: current.version + 1n,
        updatedAt: now,
        history: appendAttempt(
          current.history,
          now,
          state,
          current.attempts,
          null,
        ),
      });
      try {
        await transaction.outbox.save(updated, expectedVersion);
      } catch (error) {
        if (error instanceof NotificationServiceError) {
          throw error;
        }
        throw new NotificationServiceError(
          "NOTIFICATIONSERVICE_TRANSACTION_FAILED",
          "The notification transaction failed and staged rows were discarded.",
          { cause: error },
        );
      }
      logSafely(
        runtime.logger,
        "info",
        `${NOTIFICATION_LOG_MARKERS.reschedule} Notification rescheduled.`,
      );
      return updated;
    });
  };

  const get = async (
    actorInput: unknown,
    notificationId: unknown,
  ): Promise<NotificationMessage> => {
    const actor = requireActor(actorInput);
    assertInternalActor(actor);
    return loadOwnedMessage(
      actor,
      requireId(notificationId, "notificationId"),
    );
  };

  const listBySubject = async (
    actorInput: unknown,
    subjectInput: unknown,
  ): Promise<readonly NotificationMessage[]> => {
    const actor = requireActor(actorInput);
    assertInternalActor(actor);
    const subject = requireSubject(subjectInput, "subject");
    const messages = await runtime.transactions.read(async (repositories) =>
      repositories.outbox.listBySubject(
        actor.employerId,
        subject.kind,
        subject.id,
      ),
    );
    return Object.freeze([...messages].sort(compareMessages));
  };

  // START_BLOCK_DISPATCH_ITEM
  const dispatchOne = async (
    notificationId: string,
    at: Date,
  ): Promise<"sent" | "retried" | "failed" | "skipped"> => {
    const now = nowUtc(runtime);
    const claim = await runtime.transactions.run(async (transaction) => {
      const current = await transaction.outbox.findById(notificationId);
      if (current === null) {
        return null;
      }
      if (
        current.state !== "pending" &&
        current.state !== "scheduled"
      ) {
        return null;
      }
      if (Date.parse(current.scheduledAt) > at.getTime()) {
        return null;
      }
      const sending: NotificationMessage = Object.freeze({
        ...current,
        state: "sending" as const,
        attempts: current.attempts + 1,
        version: current.version + 1n,
        updatedAt: now,
        history: appendAttempt(
          current.history,
          now,
          "sending",
          current.attempts + 1,
          null,
        ),
      });
      try {
        await transaction.outbox.save(sending, current.version);
      } catch (error) {
        if (
          isNotificationServiceError(
            error,
            "NOTIFICATIONSERVICE_VERSION_CONFLICT",
          )
        ) {
          return null;
        }
        throw error;
      }
      return sending;
    });
    if (claim === null) {
      return "skipped";
    }
    const finalize = async (
      state: "sent" | "failed" | "scheduled",
      errorCode: string | null,
      retryAt: Date | null,
    ): Promise<void> => {
      await runtime.transactions.run(async (transaction) => {
        const current = await transaction.outbox.findById(claim.id);
        if (current === null || current.state !== "sending") {
          return;
        }
        const updatedAt = nowUtc(runtime);
        const nextScheduledAt =
          state === "failed"
            ? current.scheduledAt
            : retryAt === null
              ? current.scheduledAt
              : toUtcTimestamp(retryAt);
        const updated: NotificationMessage = Object.freeze({
          ...current,
          state,
          scheduledAt: nextScheduledAt,
          lastErrorCode: state === "sent" ? null : errorCode,
          version: current.version + 1n,
          updatedAt,
          history: appendAttempt(
            current.history,
            updatedAt,
            state,
            current.attempts,
            state === "sent" ? null : errorCode,
          ),
        });
        await transaction.outbox.save(updated, current.version);
      });
    };
    const employee = await runtime.relationships.getEmployee({
      tenantId: claim.tenantId,
      employeeId: claim.recipientEmployeeId,
    });
    if (
      employee === null ||
      employee.kind !== "internal" ||
      !employee.active ||
      employee.isGroup
    ) {
      await finalize("failed", "RECIPIENT_UNAVAILABLE", null);
      return "failed";
    }
    if (
      claim.channel === "email" &&
      employee.emailAddress === null
    ) {
      await finalize("failed", "RECIPIENT_UNAVAILABLE", null);
      return "failed";
    }
    if (
      claim.channel === "telegram" &&
      employee.telegramUserId === null
    ) {
      await finalize("failed", "RECIPIENT_UNAVAILABLE", null);
      return "failed";
    }
    let rendered: NotificationRenderedTemplate;
    try {
      rendered = await runtime.templates.render({
        kind: claim.kind,
        channel: claim.channel,
        subject: claim.subject,
        payload: claim.payload,
      });
    } catch {
      await finalize("failed", "TEMPLATE_ERROR", null);
      return "failed";
    }
    const deliveryRequest = Object.freeze({
      notificationId: claim.id,
      deliveryKey: `notification:${claim.id}`,
      dedupeKey: claim.dedupeKey,
      kind: claim.kind,
      subject: claim.subject,
      payload: claim.payload,
      attempt: claim.attempts,
      scheduledAt: claim.scheduledAt,
      subjectLine: rendered.subject,
      body: rendered.text,
    });
    let providerErrorCode: string | null = null;
    try {
      if (claim.channel === "email") {
        if (employee.emailAddress === null) {
          await finalize("failed", "RECIPIENT_UNAVAILABLE", null);
          return "failed";
        }
        await runtime.emailSender.send(
          Object.freeze({
            ...deliveryRequest,
            recipientAddress: employee.emailAddress,
          }),
        );
      } else {
        if (employee.telegramUserId === null) {
          await finalize("failed", "RECIPIENT_UNAVAILABLE", null);
          return "failed";
        }
        await runtime.telegramSender.send(
          Object.freeze({
            ...deliveryRequest,
            telegramUserId: employee.telegramUserId,
          }),
        );
      }
    } catch (error) {
      providerErrorCode = sanitizeErrorMessageCode(error);
    }
    if (providerErrorCode === null) {
      await finalize("sent", null, null);
      return "sent";
    }
    if (claim.attempts >= runtime.maxAttempts) {
      await finalize("failed", providerErrorCode, null);
      return "failed";
    }
    const factor = 2 ** Math.max(0, claim.attempts - 1);
    const delay = Math.min(
      runtime.retryBackoffMs * factor,
      runtime.maxRetryBackoffMs,
    );
    const retryAt = new Date(at.getTime() + delay);
    await finalize("scheduled", providerErrorCode, retryAt);
    return "retried";
  };

  const dispatchDue = async (
    input: NotificationDispatchInput = {},
  ): Promise<NotificationDispatchResult> => {
    const record = requirementRecord(input, "input");
    const at =
      record["at"] === undefined
        ? new Date(nowUtc(runtime))
        : requireDate(record["at"], "at");
    const limit =
      record["limit"] === undefined
        ? DEFAULT_DISPATCH_LIMIT
        : requirePositiveInteger(
            record["limit"],
            "limit",
            1,
            MAX_DISPATCH_LIMIT,
          );
    const due = await runtime.transactions.read(async (repositories) =>
      repositories.outbox.listDue(toUtcTimestamp(at), limit),
    );
    const ordered = [...due].sort(compareMessages);
    let sent = 0;
    let retried = 0;
    let failed = 0;
    let skipped = 0;
    let attempted = 0;
    for (const message of ordered) {
      const outcome = await dispatchOne(message.id, at);
      if (outcome === "skipped") {
        skipped += 1;
        continue;
      }
      attempted += 1;
      if (outcome === "sent") {
        sent += 1;
      } else if (outcome === "retried") {
        retried += 1;
      } else {
        failed += 1;
      }
      logSafely(
        runtime.logger,
        "info",
        `${NOTIFICATION_LOG_MARKERS.dispatch} Notification dispatch finished.`,
      );
    }
    return Object.freeze({ attempted, sent, retried, failed, skipped });
  };
  // END_BLOCK_DISPATCH_ITEM

  return Object.freeze({
    router,
    templates: runtime.templates,
    quietHours: runtime.quietHours,
    emitter,
    dispatchDue,
    cancel,
    reschedule,
    get,
    listBySubject,
  });
}

// ---------------------------------------------------------------------------
// In-memory outbox store (deterministic test adapter)
// ---------------------------------------------------------------------------

interface NotificationStoreState {
  readonly messages: Map<string, NotificationMessage>;
  readonly dedupe: Map<string, string>;
}

function emptyNotificationState(): NotificationStoreState {
  return { messages: new Map(), dedupe: new Map() };
}

function cloneNotificationState(
  state: NotificationStoreState,
): NotificationStoreState {
  // Messages are deeply frozen and replaced on every write, so a shallow map
  // copy is a fully isolated snapshot.
  return {
    messages: new Map(state.messages),
    dedupe: new Map(state.dedupe),
  };
}

function createRepositories(
  state: NotificationStoreState,
): NotificationRepositories {
  const outbox: NotificationOutboxRepository = Object.freeze({
    findById: async (id: string): Promise<NotificationMessage | null> => {
      return state.messages.get(id) ?? null;
    },
    findByDedupeKey: async (
      tenantId: string,
      dedupeKey: string,
    ): Promise<NotificationMessage | null> => {
      const id = state.dedupe.get(dedupeKey);
      if (id === undefined) {
        return null;
      }
      const message = state.messages.get(id) ?? null;
      return message !== null && message.tenantId === tenantId ? message : null;
    },
    listBySubject: async (
      tenantId: string,
      subjectKind: NotificationSubjectKind,
      subjectId: string,
    ): Promise<readonly NotificationMessage[]> => {
      return Object.freeze(
        [...state.messages.values()]
          .filter(
            (message) =>
              message.tenantId === tenantId &&
              message.subject.kind === subjectKind &&
              message.subject.id === subjectId,
          )
          .sort(compareMessages),
      );
    },
    listDue: async (
      at: UtcTimestamp,
      limit: number,
    ): Promise<readonly NotificationMessage[]> => {
      const atMs = Date.parse(at);
      return Object.freeze(
        [...state.messages.values()]
          .filter(
            (message) =>
              (message.state === "pending" ||
                message.state === "scheduled") &&
              Date.parse(message.scheduledAt) <= atMs,
          )
          .sort(compareMessages)
          .slice(0, limit),
      );
    },
    insert: async (message: NotificationMessage): Promise<void> => {
      if (state.messages.has(message.id)) {
        throw new NotificationServiceError(
          "NOTIFICATIONSERVICE_DUPLICATE",
          "The notification id already exists.",
          { field: "id", reason: "duplicate" },
        );
      }
      if (state.dedupe.has(message.dedupeKey)) {
        failDuplicate();
      }
      state.messages.set(message.id, message);
      state.dedupe.set(message.dedupeKey, message.id);
    },
    save: async (
      message: NotificationMessage,
      expectedVersion: bigint,
    ): Promise<void> => {
      const current = state.messages.get(message.id);
      if (current === undefined) {
        failNotFound();
      }
      if (current.version !== expectedVersion) {
        failVersionConflict(expectedVersion, current.version);
      }
      state.messages.set(message.id, message);
      state.dedupe.set(message.dedupeKey, message.id);
    },
  });
  return Object.freeze({ outbox });
}

export interface InMemoryNotificationStoreOptions {
  readonly logger?: DatabaseLogger;
}

// START_CONTRACT: createInMemoryNotificationStore
// INPUTS: Optional safe logger used for commit/rollback markers only.
// OUTPUTS: Serialized transaction manager with snapshot() and isolated drafts.
// ERRORS: NOTIFICATIONSERVICE_INVALID_INPUT for a nested transaction; typed errors from operations.
// END_CONTRACT: createInMemoryNotificationStore
export class InMemoryNotificationStore
  implements NotificationTransactionManager
{
  #state: NotificationStoreState = emptyNotificationState();
  #tail: Promise<void> = Promise.resolve();
  #depth = 0;
  #transactionCounter = 0;
  readonly #logger: DatabaseLogger;

  constructor(options: InMemoryNotificationStoreOptions = {}) {
    this.#logger = resolveLogger(
      options.logger ?? Object.freeze({ info: () => undefined }),
    );
  }

  run = async <TResult>(
    operation: (transaction: NotificationTransaction) => Promise<TResult>,
  ): Promise<TResult> => {
    if (typeof operation !== "function") {
      failInvalid("operation", "must be a function.");
    }
    if (this.#depth > 0) {
      failInvalid("transaction", "must not be nested.");
    }
    const previous = this.#tail;
    let release: (() => void) | undefined;
    this.#tail = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    const draft = cloneNotificationState(this.#state);
    this.#transactionCounter += 1;
    this.#depth += 1;
    try {
      const result = await operation(
        Object.freeze({
          ...createRepositories(draft),
          id: `tx-${this.#transactionCounter}`,
        }),
      );
      this.#state = draft;
      logSafely(
        this.#logger,
        "info",
        `${NOTIFICATION_LOG_MARKERS.commit} Transaction committed.`,
      );
      return result;
    } catch (error) {
      logSafely(
        this.#logger,
        "info",
        `${NOTIFICATION_LOG_MARKERS.rollback} Transaction rolled back.`,
      );
      throw error;
    } finally {
      this.#depth -= 1;
      release?.();
    }
  };

  read = async <TResult>(
    operation: (repositories: NotificationRepositories) => Promise<TResult>,
  ): Promise<TResult> => {
    if (typeof operation !== "function") {
      failInvalid("operation", "must be a function.");
    }
    return operation(createRepositories(cloneNotificationState(this.#state)));
  };

  snapshot = (): {
    readonly messages: readonly NotificationMessage[];
  } =>
    Object.freeze({
      messages: Object.freeze([...this.#state.messages.values()]),
    });
}

export function createInMemoryNotificationStore(
  options: InMemoryNotificationStoreOptions = {},
): InMemoryNotificationStore {
  return new InMemoryNotificationStore(options);
}

// ---------------------------------------------------------------------------
// In-memory preference and relationship ports
// ---------------------------------------------------------------------------

export interface InMemoryNotificationStatusPreference {
  readonly kind: "task.status-changed" | "rfc.status-changed";
  readonly role: NotificationParticipationRole;
  readonly statusCode: string;
  readonly email?: boolean;
  readonly telegram?: boolean;
}

export interface InMemoryNotificationPreferenceSeed {
  readonly tenantId: string;
  readonly employeeId: string;
  readonly commentEmail?: boolean;
  readonly commentTelegram?: boolean;
  readonly deliveryWindows?: readonly DeliveryWindow[];
  readonly timeZone?: string;
  readonly statusPreferences?: readonly InMemoryNotificationStatusPreference[];
}

// START_CONTRACT: createInMemoryNotificationPreferencePort
// INPUTS: Employee preference seeds (comment flags, permitted windows, status matrices).
// OUTPUTS: A frozen preference port; absent rows mean disabled channels, matching the dump's missing tab rows.
// ERRORS: NOTIFICATIONSERVICE_INVALID_INPUT for malformed seeds.
// END_CONTRACT: createInMemoryNotificationPreferencePort
export function createInMemoryNotificationPreferencePort(
  seeds: readonly InMemoryNotificationPreferenceSeed[],
): NotificationPreferencePort {
  if (!Array.isArray(seeds)) {
    failInvalid("seeds", "must be an array.");
  }
  const preferences = new Map<
    string,
    {
      readonly snapshot: NotificationPreferenceSnapshot;
      readonly status: Map<string, NotificationChannelPreference>;
      readonly comment: NotificationChannelPreference;
    }
  >();
  for (const [index, raw] of seeds.entries()) {
    const record = requirementRecord(raw, `seeds[${index}]`);
    const tenantId = requireId(record["tenantId"], `seeds[${index}].tenantId`);
    const employeeId = requireId(
      record["employeeId"],
      `seeds[${index}].employeeId`,
    );
    const commentEmail =
      record["commentEmail"] === undefined
        ? false
        : requireBoolean(record["commentEmail"], `seeds[${index}].commentEmail`);
    const commentTelegram =
      record["commentTelegram"] === undefined
        ? false
        : requireBoolean(
            record["commentTelegram"],
            `seeds[${index}].commentTelegram`,
          );
    const deliveryWindows = normalizeDeliveryWindows(
      record["deliveryWindows"] ?? [],
      `seeds[${index}].deliveryWindows`,
    );
    const timeZone =
      record["timeZone"] === undefined
        ? DEFAULT_TIME_ZONE
        : requireTimeZone(record["timeZone"], `seeds[${index}].timeZone`);
    const status = new Map<string, NotificationChannelPreference>();
    const rawStatus = record["statusPreferences"];
    if (rawStatus !== undefined) {
      if (!Array.isArray(rawStatus)) {
        failInvalid(`seeds[${index}].statusPreferences`, "must be an array.");
      }
      for (const [statusIndex, rawStatusRow] of rawStatus.entries()) {
        const row = requirementRecord(
          rawStatusRow,
          `seeds[${index}].statusPreferences[${statusIndex}]`,
        );
        const kind = row["kind"];
        if (kind !== "task.status-changed" && kind !== "rfc.status-changed") {
          failInvalid(
            `seeds[${index}].statusPreferences[${statusIndex}].kind`,
            "must be a status-change kind.",
          );
        }
        const role = requireParticipationRole(
          row["role"],
          `seeds[${index}].statusPreferences[${statusIndex}].role`,
        );
        const statusCode = requireBoundedString(
          row["statusCode"],
          `seeds[${index}].statusPreferences[${statusIndex}].statusCode`,
          MAX_STATUS_LENGTH,
        );
        const email =
          row["email"] === undefined
            ? false
            : requireBoolean(
                row["email"],
                `seeds[${index}].statusPreferences[${statusIndex}].email`,
              );
        const telegram =
          row["telegram"] === undefined
            ? false
            : requireBoolean(
                row["telegram"],
                `seeds[${index}].statusPreferences[${statusIndex}].telegram`,
              );
        status.set(
          `${kind}|${role}|${statusCode}`,
          Object.freeze({ email, telegram }),
        );
      }
    }
    preferences.set(`${tenantId}|${employeeId}`, Object.freeze({
      snapshot: Object.freeze({
        employeeId,
        commentEmail,
        commentTelegram,
        deliveryWindows,
        timeZone,
      }),
      status,
      comment: Object.freeze({
        email: commentEmail,
        telegram: commentTelegram,
      }),
    }));
  }
  const fallback = Object.freeze({
    employeeId: "",
    commentEmail: false,
    commentTelegram: false,
    deliveryWindows: Object.freeze([] as DeliveryWindow[]),
    timeZone: DEFAULT_TIME_ZONE,
  });
  return Object.freeze({
    resolvePreferences: async (input: {
      readonly tenantId: string;
      readonly employeeId: string;
    }): Promise<NotificationPreferenceSnapshot> => {
      const employeeId = requireId(input.employeeId, "employeeId");
      const found =
        preferences.get(
          `${requireId(input.tenantId, "tenantId")}|${employeeId}`,
        ) ?? null;
      return found === null ? fallback : found.snapshot;
    },
    resolveStatusPreference: async (input: {
      readonly tenantId: string;
      readonly employeeId: string;
      readonly kind: "task.status-changed" | "rfc.status-changed";
      readonly role: NotificationParticipationRole;
      readonly statusCode: string;
    }): Promise<NotificationChannelPreference> => {
      const found =
        preferences.get(
          `${requireId(input.tenantId, "tenantId")}|${requireId(
            input.employeeId,
            "employeeId",
          )}`,
        ) ?? null;
      return (
        found?.status.get(
          `${input.kind}|${input.role}|${input.statusCode}`,
        ) ?? Object.freeze({ email: false, telegram: false })
      );
    },
    resolveCommentPreference: async (input: {
      readonly tenantId: string;
      readonly employeeId: string;
    }): Promise<NotificationChannelPreference> => {
      const found =
        preferences.get(
          `${requireId(input.tenantId, "tenantId")}|${requireId(
            input.employeeId,
            "employeeId",
          )}`,
        ) ?? null;
      return found?.comment ?? Object.freeze({ email: false, telegram: false });
    },
  });
}

export interface InMemoryNotificationEmployeeSeed {
  readonly tenantId: string;
  readonly employeeId: string;
  readonly kind?: "internal" | "client";
  readonly active?: boolean;
  readonly isGroup?: boolean;
  readonly emailAddress?: string | null;
  readonly telegramUserId?: string | null;
  readonly notifyOnOwnComments?: boolean;
}

// START_CONTRACT: createInMemoryNotificationRelationshipPort
// INPUTS: Employee directory seeds (kind, activity, folder flag, contacts and own-comment preference).
// OUTPUTS: A frozen relationship port; unknown employees resolve to null.
// ERRORS: NOTIFICATIONSERVICE_INVALID_INPUT for malformed seeds.
// END_CONTRACT: createInMemoryNotificationRelationshipPort
export function createInMemoryNotificationRelationshipPort(
  seeds: readonly InMemoryNotificationEmployeeSeed[],
): NotificationRelationshipPort {
  if (!Array.isArray(seeds)) {
    failInvalid("seeds", "must be an array.");
  }
  const employees = new Map<string, NotificationEmployee>();
  for (const [index, raw] of seeds.entries()) {
    const record = requirementRecord(raw, `seeds[${index}]`);
    const tenantId = requireId(record["tenantId"], `seeds[${index}].tenantId`);
    const employeeId = requireId(
      record["employeeId"],
      `seeds[${index}].employeeId`,
    );
    const kind = record["kind"] ?? "internal";
    if (kind !== "internal" && kind !== "client") {
      failInvalid(`seeds[${index}].kind`, "must be internal or client.");
    }
    const active =
      record["active"] === undefined
        ? true
        : requireBoolean(record["active"], `seeds[${index}].active`);
    const isGroup =
      record["isGroup"] === undefined
        ? false
        : requireBoolean(record["isGroup"], `seeds[${index}].isGroup`);
    const emailAddress = nullableBoundedString(
      record["emailAddress"],
      `seeds[${index}].emailAddress`,
      MAX_ID_LENGTH,
    );
    const telegramUserId = nullableBoundedString(
      record["telegramUserId"],
      `seeds[${index}].telegramUserId`,
      MAX_ID_LENGTH,
    );
    const notifyOnOwnComments =
      record["notifyOnOwnComments"] === undefined
        ? false
        : requireBoolean(
            record["notifyOnOwnComments"],
            `seeds[${index}].notifyOnOwnComments`,
          );
    employees.set(`${tenantId}|${employeeId}`, Object.freeze({
      employeeId,
      tenantId,
      kind,
      active,
      isGroup,
      emailAddress,
      telegramUserId,
      notifyOnOwnComments,
    }));
  }
  return Object.freeze({
    getEmployee: async (input: {
      readonly tenantId: string;
      readonly employeeId: string;
    }): Promise<NotificationEmployee | null> => {
      return (
        employees.get(
          `${requireId(input.tenantId, "tenantId")}|${requireId(
            input.employeeId,
            "employeeId",
          )}`,
        ) ?? null
      );
    },
  });
}

// ---------------------------------------------------------------------------
// In-memory channel senders
// ---------------------------------------------------------------------------

export interface InMemoryNotificationChannelMessage {
  readonly notificationId: string;
  readonly deliveryKey: string;
  readonly dedupeKey: string;
  readonly kind: NotificationKind;
  readonly channel: NotificationChannel;
  readonly attempt: number;
  readonly subjectLine: string;
  readonly body: string;
}

export interface InMemoryNotificationChannelSender {
  readonly send: (
    request:
      | NotificationEmailDeliveryRequest
      | NotificationTelegramDeliveryRequest,
  ) => Promise<void>;
  readonly sent: () => readonly InMemoryNotificationChannelMessage[];
  readonly deliveries: () => readonly string[];
}

export interface InMemoryNotificationChannelSenderOptions {
  /** Deterministic failures by attempt number (1-based); the error is a NotificationChannelError code. */
  readonly failures?: ReadonlyMap<number, string>;
}

// START_CONTRACT: createInMemoryNotificationChannelSender
// INPUTS: Optional attempt-indexed failure codes.
// OUTPUTS: A recorder implementing both channel sender ports.
// ERRORS: NotificationChannelError when an attempt is configured to fail.
// END_CONTRACT: createInMemoryNotificationChannelSender
export function createInMemoryNotificationChannelSender(
  options: InMemoryNotificationChannelSenderOptions = {},
): InMemoryNotificationChannelSender {
  const failures = options.failures ?? new Map<number, string>();
  const records: InMemoryNotificationChannelMessage[] = [];
  const deliveries: string[] = [];
  const record = (
    channel: NotificationChannel,
    request: NotificationDeliveryRequest,
  ): void => {
    if (failures.has(request.attempt)) {
      const code = failures.get(request.attempt) ?? "PROVIDER_ERROR";
      throw new NotificationChannelError(code);
    }
    deliveries.push(request.deliveryKey);
    records.push(
      Object.freeze({
        notificationId: request.notificationId,
        deliveryKey: request.deliveryKey,
        dedupeKey: request.dedupeKey,
        kind: request.kind,
        channel,
        attempt: request.attempt,
        subjectLine: request.subjectLine,
        body: request.body,
      }),
    );
  };
  return Object.freeze({
    send: async (
      request: NotificationEmailDeliveryRequest | NotificationTelegramDeliveryRequest,
    ): Promise<void> => {
      const channel: NotificationChannel =
        "recipientAddress" in request ? "email" : "telegram";
      record(channel, request);
    },
    sent: (): readonly InMemoryNotificationChannelMessage[] =>
      Object.freeze([...records]),
    deliveries: (): readonly string[] => Object.freeze([...deliveries]),
  });
}
