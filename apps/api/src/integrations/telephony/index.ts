// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Ingest call events, match phone numbers, deduplicate calls, store recordings and link
//          calls to tasks.
// SCOPE: Parity-first SUP 2.05 telephony integration derived from read-only sup_conf_xml:
//        CommonModules/ПростыеЗвонки_ОбщийМодуль_Сервер (СоздатьДокументТелефонныйЗвонок,
//        СохранитьИсториюЗвонка, ПолучитьКлиентаПоНомеруТелефона,
//        ПолучитьПользователяПоНомеруТелефона, ПреобразоватьНомерТелефона,
//        ПриложитьФайлЗвонка, ПолучитьВремяИзUnixTimestamp, Направление=1 means outgoing),
//        CommonModules/ПростыеЗвонки_ОбщийМодуль_Клиент (ПриЗавершенииЗвонка passes callID, src,
//        dst, duration, start, end, direction, record and line; direction 0 = incoming),
//        Documents/ТелефонныйЗвонок (Спам, АбонентКакСвязаться, Входящий, АбонентКонтакт,
//        Автор, АбонентПредставление, ИДЗвонка, Комментарий; NumberType=String, NumberLength=9),
//        InformationRegisters/ПростыеЗвонки_ИсторияЗвонков (dimension УИД; resources
//        НомерТелефонаС, НомерТелефонаНа, Продолжительность decimal, ДатаВремяНачала,
//        ДатаВремяОкончания, НаправлениеЗвонка decimal, ПутьКФайлу, Контрагент, КонтактноеЛицо,
//        Пользователь), Documents/Задача tabular section ТелефонныеЗвонки (СотрудникКлиента,
//        ДатаВремяНачала, ДатаВремяОкончания, Продолжительность, ТелефонныйЗвонок),
//        Reports/ЗвонкиОтНеизвестногоАбонента (incoming calls whose АбонентКонтакт is the unknown
//        counterparty; НомерТелефона, Спам, Дата, count) and the unique call-link rule of
//        Document.Задача for ТипЗадачи=Консультация / ТипКонсультации=Звонок.
//        The module owns (1) a telephony provider port for polling or webhook events and a CDR
//        parser port, (2) an idempotent call ingest keyed by the provider call id, webhook update
//        id and the dump УИД composite (padded end timestamp + padded provider id), (3) tolerant
//        partial/out-of-order enrichment (end, duration, recording and comment arrive later),
//        (4) phone normalization (digits only) and last-N-digits counterparty/contact matching
//        with M-010, plus exact internal-number employee matching with M-011, (5) a call aggregate
//        with direction (dump 0 = incoming, 1 = outgoing), counterparty/contact and employee
//        attribution, both phone numbers, canonical UTC start/end, whole-second duration and the
//        derived whole-minute link value, an opaque M-044 recording attachment reference, comment,
//        spam flag, source code/UUID, optimistic version, soft deletion and one immutable history
//        snapshot per write, (6) at most one linked consultation task per call through an injected
//        M-022 task-link port that applies the same unique-call-link validation as the task module,
//        with unlink and reassignment, and (7) recording attachment and authorized download through
//        an injected M-044 port. Canonical M-003 thirteen-permission vocabulary only (ad-hoc
//        permissions fail closed); clients never see internal call records or recordings. Typed
//        TELEPHONYINTEGRATION_* errors, bounded provider failure codes and marker-only logging
//        without phone numbers, client names, recordings or credentials. All adapters are
//        injected; in-memory fakes are provided; no real network call is made by the module or its
//        tests.
// DEPENDS: M-002 Clock/DatabaseLogger/IdGenerator/UtcTimestamp conventions only; M-003 canonical
//          internal roles and the 13-permission vocabulary are mirrored structurally so no
//          Node-only identity code enters the module graph; M-010 counterparty/contact and M-011
//          employee lookups arrive as narrow structural ports; M-022 task linking arrives as a
//          structural port whose adapter must use the real task service (unique call links,
//          consultation tasks, actor access and version checks); M-044 recordings arrive as a
//          structural attachment port with owner kind phoneCall and file type ФайлРазговора.
//          Clock, ids, logger, repositories, provider, CDR parser and recording source are
//          injected. No direct PostgreSQL or Node-only import.
// LINKS: docs/modules/M-043.xml; docs/verification/V-M-043.xml; UC-015; ADR-1.
// END_MODULE_CONTRACT

// START_MODULE_MAP
// TelephonyIntegrationError/TELEPHONY_INTEGRATION_ERROR_CODES -> closed failure surface with bounded reasons.
// TelephonyProviderError/TELEPHONY_PROVIDER_ERROR_CODES -> bounded provider-agnostic failure codes (never raw provider text).
// TelephonyActor/TELEPHONY_PERMISSIONS/requireTelephonyActor -> canonical 13-permission gate; clients are denied before any read.
// normalizePhoneNumber/maskPhoneNumber -> dump ПреобразоватьНомерТелефона digits-only normalization and log-safe masking.
// directionFromSourceCode/CALL_DIRECTION_SOURCE_CODES -> canonical dump direction (0 incoming, 1 outgoing).
// deriveCallSourceCode/deriveCallUid -> dump ИДЗвонка composite (right-padded end timestamp + provider id).
// TelephoneCall/createTelephoneCall/createTelephoneCallView -> versioned call aggregate and permission-projected internal view.
// CallHistoryEntry/CallWriteOperation -> one immutable before/after snapshot per write.
// CallRepository/CallCommit/CallUpdateLedger -> async PostgreSQL-ready persistence port with unique provider id, optimistic version and update idempotency.
// TelephonyProviderPort/CdrParserPort/parseTelephonyProviderEvent -> polling/webhook/CDR ingestion inputs.
// TelephonyClientLookupPort/TelephonyEmployeeLookupPort -> M-010 counterparty/contact and M-011 employee attribution.
// ConsultationTaskLinkPort/ConsultationTaskLinkPortError -> M-022 consultation-task correlation with its unique-call validation.
// TelephonyAttachmentPort/RecordingSourcePort -> M-044 recording storage and authenticated provider download.
// CallDeduplicator/createCallDeduplicator -> provider call id and webhook update-id de-duplication (marker BLOCK_DEDUPLICATE_CALL).
// CallIngestService -> event/webhook/poll/CDR ingestion with typed results and bounded failures.
// CallService -> internal read, listing and soft deletion over the call aggregate.
// CallLinkService -> link/unlink/reassign at most one consultation task per call (marker BLOCK_LINK_TASK).
// RecordingService -> attach and authorized download of the call recording.
// createTelephonyIntegration -> composition root over every injected port.
// createInMemoryCallRepository/createInMemoryTelephonyProvider/createInMemoryCdrParser/
//   createInMemoryTelephonyClientLookup/createInMemoryTelephonyEmployeeLookup/
//   createInMemoryConsultationTaskLinkPort/createInMemoryTelephonyAttachmentPort/
//   createInMemoryRecordingSource/createCapturingTelephonyLogger -> deterministic fakes.
// END_MODULE_MAP

// START_CHANGE_SUMMARY
// 2026-11-28 | M-043 initial implementation. Dump evidence (read-only sup_conf_xml):
// - CommonModules/ПростыеЗвонки_ОбщийМодуль_Сервер/Ext/Module.bsl: СоздатьДокументТелефонныйЗвонок
//   treats Направление=1 as outgoing (client number = НомерНа, employee number = НомерС, document
//   Входящий stays false) and any other value as incoming (client = НомерС, employee = НомерНа,
//   Входящий=true). СохранитьИсториюЗвонка writes the register row and keys it by
//   УИД = Прав("000000000000000"+Строка(ДатаВремяОкончания),15) +
//   Прав("000000000000000"+Строка(ИД),15). ПолучитьВремяИзUnixTimestamp builds a 1C local time from
//   a Unix-seconds value, so provider timestamps are Unix seconds and are canonicalised to UTC here.
//   ПолучитьКлиентаПоНомеруТелефона strips all non-digits, tries СотрудникиКлиента exact
//   НомерТелефона/НомерТелефонаМобильный or LIKE %right-part (right part length from the
//   КоличествоПоследнихЦифрНомера setting, default 5), then Контрагенты.НомерТелефона, otherwise
//   the predefined НеизвестныйАбонент counterparty. ПолучитьПользователяПоНомеруТелефона matches
//   the internal ПростыеЗвонкиТелефон contact number exactly. ПриложитьФайлЗвонка downloads the
//   record over HTTPS and stores it in ПрисоединенныеФайлы with ТипФайла=ФайлРазговора,
//   filename Record_<ИДЗвонка>.mp3 and a new UUID; no bytes enter the call record.
// - CommonModules/ПростыеЗвонки_ОбщийМодуль_Клиент/Ext/Module.bsl: ПриЗавершенииЗвонка receives
//   callID, src, dst, duration, start, end, direction, record and line, and creates the document
//   and/or the register row only for the current user's own number; duration is handed to
//   `'00010101' + duration`, i.e. whole seconds, matching the decimal Продолжительность resource.
// - Documents/ТелефонныйЗвонок.xml: Спам boolean, АбонентКакСвязаться string, Входящий boolean,
//   АбонентКонтакт CatalogRef.Контрагенты, Автор CatalogRef.Пользователи, АбонентПредставление
//   string, ИДЗвонка string, Комментарий string; NumberType=String, NumberLength=9, Posting=Allow.
// - InformationRegisters/ПростыеЗвонки_ИсторияЗвонков.xml: independent non-periodical register with
//   dimension УИД and resources НомерТелефонаС, НомерТелефонаНа, Продолжительность decimal,
//   ДатаВремяНачала/ДатаВремяОкончания dateTime, НаправлениеЗвонка decimal, ПутьКФайлу,
//   Контрагент and КонтактноеЛицо. The prompt mentioned Catalogs/ТелефонныеЗвонки; no such catalog
//   exists in the dump (60 catalogs checked), so the document plus the register are the evidence.
// - Documents/Задача.xml tabular section ТелефонныеЗвонки: СотрудникКлиента,
//   ДатаВремяНачала/Окончания, Продолжительность, ТелефонныйЗвонок; the task forms show it only for
//   ТипЗадачи=Консультация and ТипКонсультации=Звонок, and the task module's unique call-link
//   validation refuses a call already linked to another task.
// - Reports/ЗвонкиОтНеизвестногоАбонента: incoming calls where АбонентКонтакт equals the unknown
//   counterparty; the call row exposes НомерТелефона (АбонентКакСвязаться), Спам and Дата.
// Implementation notes: duration is stored in whole seconds from the provider; the dump task
// tabular value is also seconds, while the M-022 port models whole minutes, so the link value is
// floor(seconds/60) and the fractional remainder is documented as a deferral. Direction is
// immutable after creation. Provider, CDR, lookup, task-link, attachment and recording-source
// adapters are injected; the in-memory fakes mirror the M-022 validation (consultation + Звонок,
// unique call link, actor access, version). Deferred: real provider HTTP/CDR adapters, provider
// signature verification, automatic recording fetch scheduling (M-055), the 1C document number
// allocation (NumberLength=9), the unknown-caller report wiring (M-053), migration of existing
// register/document rows, and a platform-level call-specific permission (the canonical vocabulary
// has none, so task:read/task:update gate the call surfaces as in the M-044 phoneCall owner).
// END_CHANGE_SUMMARY

import { toUtcTimestamp } from "@sup/data/foundation";
import type {
  Clock,
  DatabaseLogger,
  IdGenerator,
  UtcTimestamp,
} from "@sup/data/foundation";

// ---------------------------------------------------------------------------
// Failure surface
// ---------------------------------------------------------------------------

export const TELEPHONY_INTEGRATION_ERROR_CODES = Object.freeze([
  "TELEPHONYINTEGRATION_INVALID_INPUT",
  "TELEPHONYINTEGRATION_POLICY_VIOLATION",
  "TELEPHONYINTEGRATION_NOT_FOUND",
  "TELEPHONYINTEGRATION_VERSION_CONFLICT",
  "TELEPHONYINTEGRATION_DUPLICATE_CALL",
  "TELEPHONYINTEGRATION_ALREADY_LINKED",
  "TELEPHONYINTEGRATION_TASK_INELIGIBLE",
  "TELEPHONYINTEGRATION_TASK_LINK_FAILED",
  "TELEPHONYINTEGRATION_PROVIDER_FAILURE",
  "TELEPHONYINTEGRATION_RECORDING_UNAVAILABLE",
  "TELEPHONYINTEGRATION_ATTACHMENT_REJECTED",
  "TELEPHONYINTEGRATION_TRANSACTION_FAILED",
] as const);

export type TelephonyIntegrationErrorCode =
  (typeof TELEPHONY_INTEGRATION_ERROR_CODES)[number];

export interface TelephonyIntegrationErrorOptions {
  readonly field?: string | null;
  readonly reason?: string | null;
  readonly cause?: unknown;
}

export class TelephonyIntegrationError extends Error {
  readonly code: TelephonyIntegrationErrorCode;
  readonly field: string | null;
  readonly reason: string | null;
  override readonly cause: unknown;

  constructor(
    code: TelephonyIntegrationErrorCode,
    message: string,
    options: TelephonyIntegrationErrorOptions = {},
  ) {
    super(message);
    this.name = new.target.name;
    this.code = code;
    this.field = options.field ?? null;
    this.reason = options.reason ?? null;
    this.cause = options.cause;
  }
}

export function isTelephonyIntegrationError(
  value: unknown,
  code?: TelephonyIntegrationErrorCode,
): value is TelephonyIntegrationError {
  return (
    value instanceof TelephonyIntegrationError &&
    (code === undefined || value.code === code)
  );
}

function failInvalid(field: string, reason: string): never {
  throw new TelephonyIntegrationError(
    "TELEPHONYINTEGRATION_INVALID_INPUT",
    "The telephony input is invalid.",
    { field, reason },
  );
}

function failPolicy(field: string, reason: string): never {
  throw new TelephonyIntegrationError(
    "TELEPHONYINTEGRATION_POLICY_VIOLATION",
    "The telephony policy denies the operation.",
    { field, reason },
  );
}

function failNotFound(field = "callId"): never {
  throw new TelephonyIntegrationError(
    "TELEPHONYINTEGRATION_NOT_FOUND",
    "The requested call record was not found.",
    { field, reason: "not-found" },
  );
}

function failVersionConflict(): never {
  throw new TelephonyIntegrationError(
    "TELEPHONYINTEGRATION_VERSION_CONFLICT",
    "The call was modified concurrently; reload and retry.",
    { field: "expectedVersion", reason: "version-conflict" },
  );
}

function failDuplicateCall(): never {
  throw new TelephonyIntegrationError(
    "TELEPHONYINTEGRATION_DUPLICATE_CALL",
    "The provider call id is already stored.",
    { field: "providerCallId", reason: "duplicate-provider-call" },
  );
}

// ---------------------------------------------------------------------------
// Bounded provider failures
// ---------------------------------------------------------------------------

export const TELEPHONY_PROVIDER_ERROR_CODES = Object.freeze([
  "PROVIDER_UNAVAILABLE",
  "PROVIDER_TIMEOUT",
  "PROVIDER_UNAUTHORIZED",
  "PROVIDER_RATE_LIMITED",
  "PROVIDER_BAD_RESPONSE",
  "PROVIDER_INVALID_EVENT",
] as const);

export type TelephonyProviderErrorCode =
  (typeof TELEPHONY_PROVIDER_ERROR_CODES)[number];

const PROVIDER_ERROR_CODE_SET: ReadonlySet<string> = new Set(
  TELEPHONY_PROVIDER_ERROR_CODES,
);

/** Provider adapters wrap transport failures in this bounded, text-free error. */
export class TelephonyProviderError extends Error {
  readonly code: TelephonyProviderErrorCode;
  override readonly cause: unknown;

  constructor(code: TelephonyProviderErrorCode, cause?: unknown) {
    super("The telephony provider call failed.");
    this.name = new.target.name;
    this.code = code;
    this.cause = cause;
  }
}

function providerFailure(error: unknown): TelephonyIntegrationError {
  const code =
    error instanceof TelephonyProviderError &&
    PROVIDER_ERROR_CODE_SET.has(error.code)
      ? error.code
      : "PROVIDER_UNAVAILABLE";
  return new TelephonyIntegrationError(
    "TELEPHONYINTEGRATION_PROVIDER_FAILURE",
    "The telephony provider operation failed.",
    { field: "provider", reason: code, cause: error },
  );
}

// ---------------------------------------------------------------------------
// Canonical M-003 vocabulary and actor policy
// ---------------------------------------------------------------------------

/** Exact canonical M-003 permission vocabulary (thirteen values), mirrored structurally. */
export const TELEPHONY_PERMISSIONS = Object.freeze([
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

export type TelephonyPermission = (typeof TELEPHONY_PERMISSIONS)[number];

const TELEPHONY_PERMISSION_SET: ReadonlySet<string> = new Set(
  TELEPHONY_PERMISSIONS,
);

/**
 * The dump has no call-specific permission. Calls are task-adjacent (M-044's phoneCall owner is
 * gated by task:read/task:update), so the same canonical permissions gate ingest, reads and links;
 * no ad-hoc telephony permission is ever accepted.
 */
export const TELEPHONY_INGEST_PERMISSION: TelephonyPermission = "task:update";
export const TELEPHONY_LINK_PERMISSION: TelephonyPermission = "task:update";
export const TELEPHONY_READ_PERMISSION: TelephonyPermission = "task:read";

export type TelephonyActorKind = "service" | "internal" | "client";

export interface TelephonyActor {
  readonly id: string;
  readonly kind: TelephonyActorKind;
  readonly tenantId: string;
  /** Untrusted claims validated against the canonical M-003 vocabulary on every call. */
  readonly permissions: readonly string[];
  /** Composition-root crosswalk to Catalog.Сотрудники; never trusted as authority. */
  readonly employeeId?: string | null;
}

export type TelephonyOperation = "ingest" | "read" | "write";

const TELEPHONY_ACTOR_KEYS = Object.freeze([
  "id",
  "kind",
  "tenantId",
  "permissions",
  "employeeId",
] as const);

// START_CONTRACT: requireTelephonyActor
// INPUTS: Unknown actor DTO and the operation class (ingest/read/write).
// OUTPUTS: Frozen actor with canonical permissions only; clients are always denied.
// ERRORS: TELEPHONYINTEGRATION_INVALID_INPUT for malformed input and
//         TELEPHONYINTEGRATION_POLICY_VIOLATION for client actors, non-canonical permissions or a
//         missing task:read/task:update grant.
// END_CONTRACT: requireTelephonyActor
function requireTelephonyActor(
  value: unknown,
  operation: TelephonyOperation,
): TelephonyActor {
  const record = requirementRecord(value, "actor");
  assertAllowedKeys(record, TELEPHONY_ACTOR_KEYS, "actor");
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
    if (!TELEPHONY_PERMISSION_SET.has(raw)) {
      failPolicy("actor.permissions", "non-canonical-permission");
    }
    permissions.push(raw);
  }
  const employeeId = optionalIdentifier(record["employeeId"], "actor.employeeId");
  if (kind === "client") {
    failPolicy("actor.kind", "client-telephony-access-denied");
  }
  if (kind === "internal") {
    const required =
      operation === "read"
        ? TELEPHONY_READ_PERMISSION
        : operation === "ingest"
          ? TELEPHONY_INGEST_PERMISSION
          : TELEPHONY_LINK_PERMISSION;
    if (!permissions.includes(required)) {
      failPolicy(
        "actor.permissions",
        required === "task:read"
          ? "task-read-required"
          : "task-update-required",
      );
    }
  }
  return Object.freeze({
    id,
    kind,
    tenantId,
    permissions: Object.freeze(permissions),
    employeeId,
  });
}

// ---------------------------------------------------------------------------
// Limits, log markers and parity notes
// ---------------------------------------------------------------------------

export interface TelephonyLimits {
  readonly maxEventsPerPoll: number;
  readonly maxCdrLines: number;
}

export const DEFAULT_TELEPHONY_LIMITS: TelephonyLimits = Object.freeze({
  maxEventsPerPoll: 100,
  maxCdrLines: 500,
});

/** Last-digits window used by the dump's КоличествоПоследнихЦифрНомера setting (default 5). */
export const DEFAULT_PHONE_SUFFIX_DIGITS = 5;

export const TELEPHONY_LOG_MARKERS = Object.freeze({
  deduplicateCall:
    "[TelephonyIntegration][CallDeduplicator][BLOCK_DEDUPLICATE_CALL]",
  linkTask: "[TelephonyIntegration][CallLinkService][BLOCK_LINK_TASK]",
  unlinkTask: "[TelephonyIntegration][CallLinkService][BLOCK_UNLINK_TASK]",
  reassignTask: "[TelephonyIntegration][CallLinkService][BLOCK_REASSIGN_TASK]",
  parseEvent:
    "[TelephonyIntegration][CallIngestService][BLOCK_PARSE_EVENT]",
  applyEvent:
    "[TelephonyIntegration][CallIngestService][BLOCK_APPLY_EVENT]",
  ingestEvent:
    "[TelephonyIntegration][CallIngestService][BLOCK_INGEST_EVENT]",
  ingestBatch:
    "[TelephonyIntegration][CallIngestService][BLOCK_INGEST_BATCH]",
  mapView: "[TelephonyIntegration][CallService][BLOCK_MAP_VIEW]",
  authorizeRecording:
    "[TelephonyIntegration][RecordingService][BLOCK_AUTHORIZE_RECORDING]",
  attachRecording:
    "[TelephonyIntegration][RecordingService][BLOCK_ATTACH_RECORDING]",
  downloadRecording:
    "[TelephonyIntegration][RecordingService][BLOCK_DOWNLOAD_RECORDING]",
  commit: "[TelephonyIntegration][CallUnitOfWork][BLOCK_COMMIT]",
  rollback: "[TelephonyIntegration][CallUnitOfWork][BLOCK_ROLLBACK]",
} as const);

export type TelephonyLogger = DatabaseLogger;

/** Honest parity/deferral notes surfaced to the composition root and docs. */
export const TELEPHONY_PARITY_NOTES: readonly string[] = Object.freeze([
  "The dump encodes direction as НаправлениеЗвонка 0 (incoming) or 1 (outgoing); Document.Входящий is true only for 0.",
  "Provider timestamps are Unix seconds (ПолучитьВремяИзUnixTimestamp); the module canonicalises every instant to UTC ISO-8601.",
  "Продолжительность is whole seconds in the register and in the task tabular section; M-022 models the call link in whole minutes, so the link value is floor(seconds/60) and the remainder is not transported.",
  "The dump call id ИДЗвонка is the 15-character right-padded end timestamp followed by the 15-character right-padded provider id; it is derived only when both parts are known and numeric.",
  "The prompt's Catalogs/ТелефонныеЗвонки does not exist in the dump; the evidence is Document.ТелефонныйЗвонок plus InformationRegister.ПростыеЗвонки_ИсторияЗвонков.",
  "Counterparty matching uses the dump's digits-only normalization and the configurable last-N-digits window (default 5); the M-010 port must expose phone lookup because the M-010 Counterparty record has no phone field.",
  "Employee matching is an exact internal-number match on the M-011 employee phone; the dump's Catalog.Пользователи contact-kind lookup is a composition-adapter concern.",
  "Direction is immutable after creation; a later event never flips it.",
  "Recording bytes never enter the call aggregate; only the opaque M-044 attachment id, the dump filename and the opaque provider path reference are stored.",
  "Recordings and call records are internal-only: client actors are denied before any record is read, including by id.",
  "The unique call-link rule is the M-022 task validation (consultation type Звонок, one task per call); the port adapter must delegate to the real task service rather than re-implementing it in production.",
  "Reassignment is unlink-then-link with best-effort compensation; a production adapter should wrap both task writes in the M-022 transaction.",
  "A linked call must be unlinked before soft deletion so a consultation task never references a deleted call.",
  "The dump call has no direct project/RFC field; project and RFC correlation flows through the linked consultation task (M-022).",
  "The 1C document number (NumberLength=9) and automatic numbering are deferred; sourceCode is the provider/register identity, not the document number.",
  "Real provider HTTP/webhook signature verification, the unknown-caller report (M-053) and scheduled recording fetch (M-055) are deferred.",
]);

// ---------------------------------------------------------------------------
// Structural validation helpers
// ---------------------------------------------------------------------------

const MAX_ID_LENGTH = 128;
const MAX_PROVIDER_CALL_ID_LENGTH = 128;
const MAX_PHONE_DIGITS = 15;
const MAX_FILENAME_LENGTH = 255;
const MAX_COMMENT_LENGTH = 1_000_000;
const MAX_DURATION_SECONDS = 999_999_999_999n;
const MAX_VERSION = 9_223_372_036_854_775_807n;
const MAX_UNIX_SECONDS = 253_402_300_799;
const CONTROL_CHARACTER_PATTERN = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

function requirementRecord(
  value: unknown,
  field: string,
): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    failInvalid(field, "must be an object.");
  }
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== null && prototype !== Object.prototype) {
    failInvalid(field, "must be a plain object with own input fields only.");
  }
  const snapshot: Record<string, unknown> = {};
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== "string") {
      failInvalid(field, "must not contain symbol input fields.");
    }
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor === undefined || !("value" in descriptor)) {
      failInvalid(field, "must not contain accessor input fields.");
    }
    snapshot[key] = descriptor.value;
  }
  return snapshot;
}

function assertAllowedKeys(
  record: Record<string, unknown>,
  allowed: readonly string[],
  field: string,
): void {
  const allowedSet = new Set(allowed);
  for (const key of Object.keys(record)) {
    if (!allowedSet.has(key)) {
      failInvalid(`${field}.${key}`, "is not a recognised field.");
    }
  }
}

function requireIdentifier(value: unknown, field: string): string {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > MAX_ID_LENGTH ||
    value.trim() !== value ||
    CONTROL_CHARACTER_PATTERN.test(value)
  ) {
    failInvalid(field, "must be a non-empty bounded identifier.");
  }
  return value;
}

function optionalIdentifier(value: unknown, field: string): string | null {
  if (value === undefined || value === null) return null;
  return requireIdentifier(value, field);
}

function requireText(
  value: unknown,
  field: string,
  maxLength: number,
): string {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > maxLength ||
    CONTROL_CHARACTER_PATTERN.test(value)
  ) {
    failInvalid(field, "must be non-empty bounded text without control characters.");
  }
  return value;
}

function optionalText(
  value: unknown,
  field: string,
  maxLength: number,
): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") {
    failInvalid(field, "must be a string.");
  }
  if (value.length > maxLength || CONTROL_CHARACTER_PATTERN.test(value)) {
    failInvalid(field, "must be bounded text without control characters.");
  }
  return value;
}

function requireBoolean(value: unknown, field: string): boolean {
  if (typeof value !== "boolean") {
    failInvalid(field, "must be a boolean.");
  }
  return value;
}

function optionalBoolean(value: unknown, field: string): boolean | null {
  if (value === undefined || value === null) return null;
  return requireBoolean(value, field);
}

function requireVersion(value: unknown, field: string): bigint {
  if (typeof value === "bigint") {
    if (value < 1n || value > MAX_VERSION) {
      failInvalid(field, "must be a positive bounded version.");
    }
    return value;
  }
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value) || value < 1) {
      failInvalid(field, "must be a positive safe integer version.");
    }
    return BigInt(value);
  }
  if (typeof value === "string" && /^\d{1,19}$/.test(value)) {
    const parsed = BigInt(value);
    if (parsed < 1n || parsed > MAX_VERSION) {
      failInvalid(field, "must be a positive bounded version.");
    }
    return parsed;
  }
  failInvalid(field, "must be a version.");
}

function optionalVersion(value: unknown, field: string): bigint | null {
  if (value === undefined || value === null) return null;
  return requireVersion(value, field);
}

function requireDurationSeconds(value: unknown, field: string): bigint {
  let parsed: bigint;
  if (typeof value === "bigint") {
    parsed = value;
  } else if (typeof value === "number" && Number.isSafeInteger(value)) {
    parsed = BigInt(value);
  } else if (typeof value === "string" && /^\d{1,15}$/.test(value)) {
    parsed = BigInt(value);
  } else {
    failInvalid(field, "must be whole seconds.");
  }
  if (parsed < 0n || parsed > MAX_DURATION_SECONDS) {
    failInvalid(field, "must be non-negative bounded whole seconds.");
  }
  return parsed;
}

function optionalDurationSeconds(
  value: unknown,
  field: string,
): bigint | null {
  if (value === undefined || value === null) return null;
  return requireDurationSeconds(value, field);
}

function requireUnixSeconds(value: unknown, field: string): number {
  if (typeof value === "number") {
    if (
      !Number.isInteger(value) ||
      value < 0 ||
      value > MAX_UNIX_SECONDS
    ) {
      failInvalid(field, "must be bounded whole Unix seconds.");
    }
    return value;
  }
  if (typeof value === "string" && /^\d{1,12}$/.test(value)) {
    const parsed = Number(value);
    if (!Number.isInteger(parsed) || parsed > MAX_UNIX_SECONDS) {
      failInvalid(field, "must be bounded whole Unix seconds.");
    }
    return parsed;
  }
  failInvalid(field, "must be whole Unix seconds.");
}

function optionalUnixSeconds(value: unknown, field: string): number | null {
  if (value === undefined || value === null) return null;
  return requireUnixSeconds(value, field);
}

function requireTimestamp(value: unknown, field: string): UtcTimestamp {
  if (value === null || value === undefined) {
    failInvalid(field, "must be a timestamp.");
  }
  try {
    return toUtcTimestamp(value);
  } catch {
    failInvalid(field, "must be a canonical ISO UTC timestamp.");
  }
}

function optionalTimestamp(
  value: unknown,
  field: string,
): UtcTimestamp | null {
  if (value === undefined || value === null) return null;
  return requireTimestamp(value, field);
}

// ---------------------------------------------------------------------------
// Phone numbers (dump ПреобразоватьНомерТелефона) and masking
// ---------------------------------------------------------------------------

// START_CONTRACT: normalizePhoneNumber
// INPUTS: Any provider/dump phone text.
// OUTPUTS: Digits only (1..15), exactly as the dump's ПреобразоватьНомерТелефона does.
// ERRORS: TELEPHONYINTEGRATION_INVALID_INPUT when no digit or more than 15 digits remain.
// END_CONTRACT: normalizePhoneNumber
export function normalizePhoneNumber(value: unknown): string {
  if (typeof value !== "string") {
    failInvalid("phone", "must be a string.");
  }
  const digits = value.replace(/[^0-9]/g, "");
  if (digits.length === 0 || digits.length > MAX_PHONE_DIGITS) {
    failInvalid("phone", "must contain 1..15 digits.");
  }
  return digits;
}

/** Log-safe projection: every digit but the last four is replaced by '*'. */
export function maskPhoneNumber(value: unknown): string {
  const digits = normalizePhoneNumber(value);
  if (digits.length <= 4) {
    return "*".repeat(digits.length);
  }
  return `${"*".repeat(digits.length - 4)}${digits.slice(-4)}`;
}

/** Last-N-digits window used by the dump's right-part counterparty match. */
export function phoneMatchSuffix(
  value: unknown,
  digits = DEFAULT_PHONE_SUFFIX_DIGITS,
): string {
  if (!Number.isInteger(digits) || digits < 1 || digits > MAX_PHONE_DIGITS) {
    failInvalid("phoneSuffixDigits", "must be an integer between 1 and 15.");
  }
  const normalized = normalizePhoneNumber(value);
  return normalized.length <= digits
    ? normalized
    : normalized.slice(-digits);
}

// ---------------------------------------------------------------------------
// Canonical dump direction
// ---------------------------------------------------------------------------

export const CALL_DIRECTIONS = Object.freeze(["incoming", "outgoing"] as const);
export type CallDirection = (typeof CALL_DIRECTIONS)[number];

/** Dump НаправлениеЗвонка: 0 = incoming, 1 = outgoing (set by the client module). */
export const CALL_DIRECTION_SOURCE_CODES: Readonly<
  Record<CallDirection, 0 | 1>
> = Object.freeze({ incoming: 0, outgoing: 1 });

// START_CONTRACT: directionFromSourceCode
// INPUTS: Dump/provider direction as 0/1 (number or numeric string) or the canonical names.
// OUTPUTS: "incoming" for 0, "outgoing" for 1.
// ERRORS: TELEPHONYINTEGRATION_INVALID_INPUT for any other value.
// END_CONTRACT: directionFromSourceCode
export function directionFromSourceCode(value: unknown): CallDirection {
  if (value === 0 || value === "0" || value === "incoming") return "incoming";
  if (value === 1 || value === "1" || value === "outgoing") return "outgoing";
  failInvalid("direction", "must be the dump direction 0 (incoming) or 1 (outgoing).");
}

export function directionToSourceCode(direction: CallDirection): 0 | 1 {
  return CALL_DIRECTION_SOURCE_CODES[direction];
}

// ---------------------------------------------------------------------------
// Call identity and time helpers
// ---------------------------------------------------------------------------

/** Whole minutes transported to M-022, whose call link is modelled in minutes. */
export function durationMinutesFromSeconds(seconds: bigint | null): bigint {
  if (seconds === null) return 0n;
  return seconds / 60n;
}

// START_CONTRACT: deriveCallSourceCode
// INPUTS: Provider call id and the canonical end instant (may be unknown yet).
// OUTPUTS: The dump ИДЗвонка composite or null while the end instant/provider id is unknown.
// ERRORS: Never throws for well-typed input; unknown parts simply yield null.
// END_CONTRACT: deriveCallSourceCode
export function deriveCallSourceCode(
  providerCallId: string,
  endedAt: UtcTimestamp | null,
): string | null {
  if (endedAt === null || !/^\d{1,15}$/.test(providerCallId)) {
    return null;
  }
  const endSeconds = Math.floor(Date.parse(endedAt) / 1000);
  if (!Number.isFinite(endSeconds) || endSeconds < 0) {
    return null;
  }
  return `${String(endSeconds).padStart(15, "0").slice(-15)}${providerCallId
    .padStart(15, "0")
    .slice(-15)}`;
}

function timestampFromUnixSeconds(
  seconds: number | null,
  field: string,
): UtcTimestamp | null {
  if (seconds === null) return null;
  try {
    return toUtcTimestamp(new Date(seconds * 1000));
  } catch {
    failInvalid(field, "must be a representable Unix timestamp.");
  }
}

function wholeSecondsBetween(
  startedAt: UtcTimestamp | null,
  endedAt: UtcTimestamp | null,
): bigint | null {
  if (startedAt === null || endedAt === null) return null;
  const delta = Date.parse(endedAt) - Date.parse(startedAt);
  if (!Number.isFinite(delta) || delta < 0) return null;
  return BigInt(Math.floor(delta / 1000));
}

// ---------------------------------------------------------------------------
// Provider event model
// ---------------------------------------------------------------------------

export const CALL_EVENT_KINDS = Object.freeze([
  "started",
  "updated",
  "ended",
] as const);
export type CallEventKind = (typeof CALL_EVENT_KINDS)[number];

const CALL_EVENT_KIND_SET: ReadonlySet<string> = new Set(CALL_EVENT_KINDS);

/**
 * One normalized provider/CDR event. Optional lifecycle fields are deliberately nullable so a
 * partial event (for example a started event without end/duration/recording) is accepted and a
 * later event can enrich the same call.
 */
export interface TelephonyProviderEvent {
  readonly providerCallId: string;
  readonly updateId: string;
  readonly kind: CallEventKind;
  readonly direction: CallDirection;
  readonly fromNumber: string | null;
  readonly toNumber: string | null;
  readonly startedAt: UtcTimestamp | null;
  readonly endedAt: UtcTimestamp | null;
  readonly durationSeconds: bigint | null;
  readonly recordingSourceRef: string | null;
  readonly comment: string | null;
  /** null means the event said nothing about Спам; false is an explicit clear. */
  readonly spam: boolean | null;
  readonly employeeExtension: string | null;
}

const PROVIDER_EVENT_KEYS = Object.freeze([
  "providerCallId",
  "updateId",
  "kind",
  "direction",
  "fromNumber",
  "toNumber",
  "startedAtUnixSeconds",
  "endedAtUnixSeconds",
  "durationSeconds",
  "recordingSourceRef",
  "comment",
  "spam",
  "employeeExtension",
] as const);

// START_CONTRACT: parseTelephonyProviderEvent
// INPUTS: Raw provider/webhook/CDR event payload.
// OUTPUTS: Frozen normalized event; direction follows the dump 0/1 mapping and timestamps become UTC.
// ERRORS: TELEPHONYINTEGRATION_INVALID_INPUT for malformed fields or an unknown event kind; a
//         missing lifecycle field is tolerated.
// END_CONTRACT: parseTelephonyProviderEvent
export function parseTelephonyProviderEvent(
  value: unknown,
): TelephonyProviderEvent {
  const record = requirementRecord(value, "event");
  assertAllowedKeys(record, PROVIDER_EVENT_KEYS, "event");
  const providerCallId = requireIdentifier(
    record["providerCallId"],
    "event.providerCallId",
  );
  if (providerCallId.length > MAX_PROVIDER_CALL_ID_LENGTH) {
    failInvalid("event.providerCallId", "must be bounded.");
  }
  const updateId = requireIdentifier(record["updateId"], "event.updateId");
  const kind = record["kind"];
  if (typeof kind !== "string" || !CALL_EVENT_KIND_SET.has(kind)) {
    failInvalid("event.kind", "must be started, updated or ended.");
  }
  const direction = directionFromSourceCode(record["direction"]);
  const fromNumber =
    record["fromNumber"] === undefined || record["fromNumber"] === null
      ? null
      : normalizePhoneNumber(record["fromNumber"]);
  const toNumber =
    record["toNumber"] === undefined || record["toNumber"] === null
      ? null
      : normalizePhoneNumber(record["toNumber"]);
  const startedAtUnixSeconds = optionalUnixSeconds(
    record["startedAtUnixSeconds"],
    "event.startedAtUnixSeconds",
  );
  const endedAtUnixSeconds = optionalUnixSeconds(
    record["endedAtUnixSeconds"],
    "event.endedAtUnixSeconds",
  );
  const startedAt = timestampFromUnixSeconds(
    startedAtUnixSeconds,
    "event.startedAtUnixSeconds",
  );
  const endedAt = timestampFromUnixSeconds(
    endedAtUnixSeconds,
    "event.endedAtUnixSeconds",
  );
  if (startedAt !== null && endedAt !== null && Date.parse(startedAt) > Date.parse(endedAt)) {
    failInvalid("event.endedAtUnixSeconds", "must not precede the start instant.");
  }
  const durationSeconds = optionalDurationSeconds(
    record["durationSeconds"],
    "event.durationSeconds",
  );
  const recordingSourceRef = optionalText(
    record["recordingSourceRef"],
    "event.recordingSourceRef",
    2_048,
  );
  const comment = optionalText(
    record["comment"],
    "event.comment",
    MAX_COMMENT_LENGTH,
  );
  const spam = optionalBoolean(record["spam"], "event.spam");
  const employeeExtension =
    record["employeeExtension"] === undefined ||
    record["employeeExtension"] === null
      ? null
      : normalizePhoneNumber(record["employeeExtension"]);
  return Object.freeze({
    providerCallId,
    updateId,
    kind: kind as CallEventKind,
    direction,
    fromNumber,
    toNumber,
    startedAt,
    endedAt,
    durationSeconds,
    recordingSourceRef,
    comment,
    spam,
    employeeExtension,
  });
}

// ---------------------------------------------------------------------------
// Call aggregate (Document.ТелефонныйЗвонок + ПростыеЗвонки_ИсторияЗвонков)
// ---------------------------------------------------------------------------

export interface TelephoneCall {
  readonly id: string;
  readonly tenantId: string;
  /** Provider call id (1C ИД); the idempotent unique key within a tenant. */
  readonly providerCallId: string;
  /** Dump ИДЗвонка composite (padded end timestamp + padded provider id), once both are known. */
  readonly sourceCode: string | null;
  /** Imported DocumentRef UUID; never generated by this module. */
  readonly sourceUuid: string | null;
  /** НаправлениеЗвонка: 0 = incoming, 1 = outgoing. */
  readonly direction: CallDirection;
  /** Контрагент/АбонентКонтакт. */
  readonly clientId: string | null;
  /** КонтактноеЛицо in Document.Задача.ТелефонныеЗвонки / КонтактноеЛицо register resource. */
  readonly clientContactId: string | null;
  /** АбонентПредставление (contact + counterparty presentation), internal data only. */
  readonly clientPresentation: string | null;
  /** Пользователь/Автор crosswalk to M-011 Сотрудники. */
  readonly employeeId: string | null;
  /** НомерТелефонаС, digits only. */
  readonly phoneFrom: string;
  /** НомерТелефонаНа, digits only. */
  readonly phoneTo: string;
  /** АбонентКакСвязаться: the external party's number selected from the direction. */
  readonly contactPhone: string;
  readonly startedAt: UtcTimestamp | null;
  readonly endedAt: UtcTimestamp | null;
  /** Продолжительность in whole seconds (the dump register unit). */
  readonly durationSeconds: bigint | null;
  /** M-044 attachment id for the ФайлРазговора row; bytes never enter this aggregate. */
  readonly recordingAttachmentId: string | null;
  /** Record_<ИДЗвонка>.mp3 equivalent. */
  readonly recordingFilename: string | null;
  /** Opaque ПутьКФайлу provider reference; never logged or exposed to clients. */
  readonly recordingSourceRef: string | null;
  /** Комментарий. */
  readonly comment: string | null;
  /** Спам. */
  readonly spam: boolean;
  /** At most one consultation task may link this call. */
  readonly linkedTaskId: string | null;
  readonly version: bigint;
  readonly isDeleted: boolean;
  readonly deletedAt: UtcTimestamp | null;
  readonly deletedBy: string | null;
  readonly createdAt: UtcTimestamp;
  readonly updatedAt: UtcTimestamp;
}

const TELEPHONE_CALL_KEYS = Object.freeze([
  "id",
  "tenantId",
  "providerCallId",
  "sourceCode",
  "sourceUuid",
  "direction",
  "clientId",
  "clientContactId",
  "clientPresentation",
  "employeeId",
  "phoneFrom",
  "phoneTo",
  "contactPhone",
  "startedAt",
  "endedAt",
  "durationSeconds",
  "recordingAttachmentId",
  "recordingFilename",
  "recordingSourceRef",
  "comment",
  "spam",
  "linkedTaskId",
  "version",
  "isDeleted",
  "deletedAt",
  "deletedBy",
  "createdAt",
  "updatedAt",
] as const);

// START_CONTRACT: createTelephoneCall
// INPUTS: Fully specified call record (composition, migration and tests).
// OUTPUTS: Frozen validated aggregate with canonical direction, normalized phones and UTC instants.
// ERRORS: TELEPHONYINTEGRATION_INVALID_INPUT for any malformed field, unknown key, bad duration,
//         inverted instants, duplicate/blank identifiers or a non-positive version.
// END_CONTRACT: createTelephoneCall
export function createTelephoneCall(value: unknown): TelephoneCall {
  const record = requirementRecord(value, "call");
  assertAllowedKeys(record, TELEPHONE_CALL_KEYS, "call");
  const id = requireIdentifier(record["id"], "call.id");
  const tenantId = requireIdentifier(record["tenantId"], "call.tenantId");
  const providerCallId = requireIdentifier(
    record["providerCallId"],
    "call.providerCallId",
  );
  if (providerCallId.length > MAX_PROVIDER_CALL_ID_LENGTH) {
    failInvalid("call.providerCallId", "must be bounded.");
  }
  const sourceCode = optionalText(record["sourceCode"], "call.sourceCode", 32);
  const sourceUuid = optionalIdentifier(record["sourceUuid"], "call.sourceUuid");
  const direction = directionFromSourceCode(record["direction"]);
  const clientId = optionalIdentifier(record["clientId"], "call.clientId");
  const clientContactId = optionalIdentifier(
    record["clientContactId"],
    "call.clientContactId",
  );
  const clientPresentation = optionalText(
    record["clientPresentation"],
    "call.clientPresentation",
    512,
  );
  const employeeId = optionalIdentifier(record["employeeId"], "call.employeeId");
  const phoneFrom = normalizePhoneNumber(record["phoneFrom"]);
  const phoneTo = normalizePhoneNumber(record["phoneTo"]);
  const contactPhone = normalizePhoneNumber(record["contactPhone"]);
  const expectedContactPhone =
    direction === "incoming" ? phoneFrom : phoneTo;
  if (contactPhone !== expectedContactPhone) {
    failInvalid(
      "call.contactPhone",
      "must equal the external party number for the call direction.",
    );
  }
  const startedAt = optionalTimestamp(record["startedAt"], "call.startedAt");
  const endedAt = optionalTimestamp(record["endedAt"], "call.endedAt");
  if (
    startedAt !== null &&
    endedAt !== null &&
    Date.parse(startedAt) > Date.parse(endedAt)
  ) {
    failInvalid("call.endedAt", "must not precede call.startedAt.");
  }
  const durationSeconds = optionalDurationSeconds(
    record["durationSeconds"],
    "call.durationSeconds",
  );
  const recordingAttachmentId = optionalIdentifier(
    record["recordingAttachmentId"],
    "call.recordingAttachmentId",
  );
  const recordingFilename =
    record["recordingFilename"] === undefined ||
    record["recordingFilename"] === null
      ? null
      : requireText(
          record["recordingFilename"],
          "call.recordingFilename",
          MAX_FILENAME_LENGTH,
        );
  const recordingSourceRef = optionalText(
    record["recordingSourceRef"],
    "call.recordingSourceRef",
    2_048,
  );
  const comment = optionalText(record["comment"], "call.comment", MAX_COMMENT_LENGTH);
  const spam = requireBoolean(record["spam"], "call.spam");
  const linkedTaskId = optionalIdentifier(
    record["linkedTaskId"],
    "call.linkedTaskId",
  );
  const version = requireVersion(record["version"], "call.version");
  const isDeleted = requireBoolean(record["isDeleted"], "call.isDeleted");
  const deletedAt = optionalTimestamp(record["deletedAt"], "call.deletedAt");
  const deletedBy = optionalIdentifier(record["deletedBy"], "call.deletedBy");
  const createdAt = requireTimestamp(record["createdAt"], "call.createdAt");
  const updatedAt = requireTimestamp(record["updatedAt"], "call.updatedAt");
  if (isDeleted && deletedAt === null) {
    failInvalid("call.deletedAt", "must be set when the call is deleted.");
  }
  if (!isDeleted && deletedAt !== null) {
    failInvalid("call.deletedAt", "must be null while the call is live.");
  }
  return Object.freeze({
    id,
    tenantId,
    providerCallId,
    sourceCode,
    sourceUuid,
    direction,
    clientId,
    clientContactId,
    clientPresentation,
    employeeId,
    phoneFrom,
    phoneTo,
    contactPhone,
    startedAt,
    endedAt,
    durationSeconds,
    recordingAttachmentId,
    recordingFilename,
    recordingSourceRef,
    comment,
    spam,
    linkedTaskId,
    version,
    isDeleted,
    deletedAt,
    deletedBy,
    createdAt,
    updatedAt,
  });
}

/** Internal projection; there is no client projection because clients never see call records. */
export interface TelephoneCallView {
  readonly id: string;
  readonly direction: CallDirection;
  readonly clientId: string | null;
  readonly clientContactId: string | null;
  readonly clientPresentation: string | null;
  readonly employeeId: string | null;
  readonly phoneFrom: string;
  readonly phoneTo: string;
  readonly contactPhone: string;
  readonly startedAt: UtcTimestamp | null;
  readonly endedAt: UtcTimestamp | null;
  readonly durationSeconds: string | null;
  readonly durationMinutes: string;
  readonly recording: {
    readonly attachmentId: string;
    readonly filename: string | null;
  } | null;
  readonly comment: string | null;
  readonly spam: boolean;
  readonly linkedTaskId: string | null;
  readonly version: string;
  readonly createdAt: UtcTimestamp;
  readonly updatedAt: UtcTimestamp;
}

export function createTelephoneCallView(
  call: TelephoneCall,
): TelephoneCallView {
  return Object.freeze({
    id: call.id,
    direction: call.direction,
    clientId: call.clientId,
    clientContactId: call.clientContactId,
    clientPresentation: call.clientPresentation,
    employeeId: call.employeeId,
    phoneFrom: call.phoneFrom,
    phoneTo: call.phoneTo,
    contactPhone: call.contactPhone,
    startedAt: call.startedAt,
    endedAt: call.endedAt,
    durationSeconds:
      call.durationSeconds === null ? null : call.durationSeconds.toString(),
    durationMinutes: durationMinutesFromSeconds(call.durationSeconds).toString(),
    recording:
      call.recordingAttachmentId === null
        ? null
        : Object.freeze({
            attachmentId: call.recordingAttachmentId,
            filename: call.recordingFilename,
          }),
    comment: call.comment,
    spam: call.spam,
    linkedTaskId: call.linkedTaskId,
    version: call.version.toString(),
    createdAt: call.createdAt,
    updatedAt: call.updatedAt,
  });
}

// ---------------------------------------------------------------------------
// History
// ---------------------------------------------------------------------------

export const CALL_WRITE_OPERATIONS = Object.freeze([
  "created",
  "enriched",
  "linked",
  "unlinked",
  "reassigned",
  "recording-attached",
  "soft-deleted",
  "restored",
] as const);

export type CallWriteOperation = (typeof CALL_WRITE_OPERATIONS)[number];

export interface CallHistoryEntry {
  readonly id: string;
  readonly tenantId: string;
  readonly callId: string;
  readonly operation: CallWriteOperation;
  readonly actorId: string;
  readonly at: UtcTimestamp;
  readonly version: bigint;
  readonly before: TelephoneCall | null;
  readonly after: TelephoneCall;
  /** Target task for link/reassign and the previous task for unlink/reassign. */
  readonly relatedTaskId: string | null;
}

// ---------------------------------------------------------------------------
// Repository and idempotency ports
// ---------------------------------------------------------------------------

export interface CallUpdateLedgerEntry {
  readonly tenantId: string;
  readonly updateId: string;
  readonly providerCallId: string;
  readonly recordedAt: UtcTimestamp;
}

export interface CallCommit {
  readonly record: TelephoneCall;
  /** null inserts; a value updates with an optimistic version check. */
  readonly expectedVersion: bigint | null;
  readonly history: CallHistoryEntry;
  readonly processedUpdate: CallUpdateLedgerEntry | null;
}

export interface CallCommitResult {
  readonly applied: boolean;
  readonly record: TelephoneCall;
  readonly duplicateUpdate: boolean;
}

export interface CallRepository {
  readonly findById: (
    tenantId: string,
    callId: string,
  ) => Promise<TelephoneCall | null>;
  readonly findByProviderCallId: (
    tenantId: string,
    providerCallId: string,
  ) => Promise<TelephoneCall | null>;
  readonly listByTenant: (tenantId: string) => Promise<readonly TelephoneCall[]>;
  readonly listByClient: (
    tenantId: string,
    clientId: string,
  ) => Promise<readonly TelephoneCall[]>;
  /** Atomically applies the record, history snapshot and update-ledger entry. */
  readonly commit: (change: CallCommit) => Promise<CallCommitResult>;
  readonly hasProcessedUpdate: (
    tenantId: string,
    updateId: string,
  ) => Promise<boolean>;
  /** Records an update id that required no record write (unchanged replay). */
  readonly recordProcessedUpdate: (
    entry: CallUpdateLedgerEntry,
  ) => Promise<boolean>;
  readonly listHistory: (
    tenantId: string,
    callId: string,
  ) => Promise<readonly CallHistoryEntry[]>;
}

// ---------------------------------------------------------------------------
// Injected provider, parser and lookup ports
// ---------------------------------------------------------------------------

export interface TelephonyEventBatch {
  readonly events: readonly unknown[];
  readonly nextCursor: string | null;
}

/** Polling or webhook event feed. Webhook mode is only honoured by composition. */
export interface TelephonyProviderPort {
  readonly mode: "polling" | "webhook";
  readonly fetchCallEvents: (input: {
    readonly tenantId: string;
    readonly cursor: string | null;
    readonly limit: number;
  }) => Promise<TelephonyEventBatch>;
  /** Returns raw webhook events; the module validates each one. */
  readonly parseWebhook: (input: {
    readonly tenantId: string;
    readonly payload: unknown;
    readonly headers: Readonly<Record<string, string>> | null;
  }) => Promise<readonly unknown[]>;
}

/** Parses one provider/CDR line into a raw event (or null for an ignorable line). */
export interface CdrParserPort {
  readonly parse: (input: {
    readonly tenantId: string;
    readonly line: string;
    readonly lineNumber: number;
  }) => Promise<unknown | null>;
}

export interface TelephonyClientMatch {
  readonly counterpartyId: string;
  readonly counterpartyPresentation: string | null;
  readonly clientEmployeeId: string | null;
  readonly contactId: string | null;
}

/** M-010 adapter: dump digits-only exact and last-N-digits counterparty/contact match. */
export interface TelephonyClientLookupPort {
  readonly resolveByPhone: (input: {
    readonly tenantId: string;
    readonly phone: string;
    readonly phoneSuffix: string;
    readonly suffixDigits: number;
  }) => Promise<TelephonyClientMatch | null>;
}

export interface TelephonyEmployeeReference {
  readonly employeeId: string;
  readonly displayName: string | null;
}

/** M-011 adapter: exact internal-number employee match. */
export interface TelephonyEmployeeLookupPort {
  readonly resolveByPhone: (input: {
    readonly tenantId: string;
    readonly phone: string;
  }) => Promise<TelephonyEmployeeReference | null>;
}

// ---------------------------------------------------------------------------
// M-022 consultation-task link port
// ---------------------------------------------------------------------------

export const CONSULTATION_TASK_LINK_ERROR_CODES = Object.freeze([
  "TASK_NOT_FOUND",
  "TASK_ACCESS_DENIED",
  "TASK_INELIGIBLE",
  "DUPLICATE_CALL_LINK",
  "TASK_VERSION_CONFLICT",
] as const);

export type ConsultationTaskLinkErrorCode =
  (typeof CONSULTATION_TASK_LINK_ERROR_CODES)[number];

const CONSULTATION_TASK_LINK_ERROR_SET: ReadonlySet<string> = new Set(
  CONSULTATION_TASK_LINK_ERROR_CODES,
);

/**
 * Port-level failure raised by the M-022 adapter. The adapter maps the real task errors into these
 * codes; M-043 turns them into typed telephony errors.
 */
export class ConsultationTaskLinkPortError extends Error {
  readonly code: ConsultationTaskLinkErrorCode;

  constructor(code: ConsultationTaskLinkErrorCode) {
    super("The consultation task link operation failed.");
    this.name = new.target.name;
    this.code = code;
  }
}

export function isConsultationTaskLinkPortError(
  value: unknown,
): value is ConsultationTaskLinkPortError {
  return (
    value instanceof ConsultationTaskLinkPortError &&
    CONSULTATION_TASK_LINK_ERROR_SET.has(value.code)
  );
}

/** M-022 TaskCallLink row shape (its duration is whole minutes). */
export interface ConsultationTaskCallLink {
  readonly callId: string;
  readonly clientEmployeeId: string | null;
  readonly startedAt: UtcTimestamp | null;
  readonly endedAt: UtcTimestamp | null;
  readonly durationMinutes: bigint;
}

export interface ConsultationTaskLinkTarget {
  readonly taskId: string;
  readonly tenantId: string;
  readonly clientId: string;
  readonly type: string | null;
  readonly consultationType: string | null;
  readonly version: bigint;
  readonly callLinks: readonly ConsultationTaskCallLink[];
  readonly isDeleted: boolean;
}

export interface ConsultationTaskLinkRequest {
  readonly actor: TelephonyActor;
  readonly taskId: string;
  readonly expectedVersion: bigint;
  readonly callLink: ConsultationTaskCallLink;
}

export interface ConsultationTaskUnlinkRequest {
  readonly actor: TelephonyActor;
  readonly taskId: string;
  readonly expectedVersion: bigint;
  readonly callId: string;
}

export interface ConsultationTaskLinkWriteResult {
  readonly taskId: string;
  readonly version: bigint;
}

/**
 * Injected M-022 boundary. `load` performs the task module's actor authorization; `findCallLinkOwners`
 * is the same unique-call evidence the task module uses; `linkCall`/`unlinkCall` must apply the real
 * task validation (consultation type Звонок, unique call link, version) and return the new version.
 */
export interface ConsultationTaskLinkPort {
  readonly load: (
    actor: TelephonyActor,
    taskId: string,
  ) => Promise<ConsultationTaskLinkTarget | null>;
  readonly findCallLinkOwners: (input: {
    readonly tenantId: string;
    readonly excludeTaskId: string | null;
    readonly callIds: readonly string[];
  }) => Promise<readonly { readonly taskId: string; readonly callId: string }[]>;
  readonly linkCall: (
    request: ConsultationTaskLinkRequest,
  ) => Promise<ConsultationTaskLinkWriteResult>;
  readonly unlinkCall: (
    request: ConsultationTaskUnlinkRequest,
  ) => Promise<ConsultationTaskLinkWriteResult>;
}

// ---------------------------------------------------------------------------
// M-044 recording attachment port and provider recording source
// ---------------------------------------------------------------------------

export interface TelephonyFilesActor {
  readonly id: string;
  readonly kind: "internal";
  readonly employerId: string;
  readonly roles: readonly string[];
  readonly permissions: readonly string[];
  readonly employeeId: string | null;
}

export interface TelephonyAttachmentUploadInput {
  readonly ownerCallId: string;
  readonly filename: string;
  readonly content: Uint8Array;
  readonly fileType: "ФайлРазговора";
  readonly sourceKey: string;
  readonly uuid: string | null;
}

export interface TelephonyAttachmentUploadResult {
  readonly attachmentId: string;
  readonly created: boolean;
}

export interface TelephonyAttachmentDownload {
  readonly bytes: Uint8Array;
  readonly filename: string;
  readonly contentType: string;
  readonly sizeBytes: number;
  readonly checksumSha256: string;
}

/** M-044 adapter: owner kind phoneCall, file type ФайлРазговора, M-044 authorization remains authoritative. */
export interface TelephonyAttachmentPort {
  readonly upload: (
    actor: TelephonyFilesActor,
    input: TelephonyAttachmentUploadInput,
  ) => Promise<TelephonyAttachmentUploadResult>;
  readonly download: (
    actor: TelephonyFilesActor,
    attachmentId: string,
  ) => Promise<TelephonyAttachmentDownload>;
}

export interface RecordingSourceDownload {
  readonly bytes: Uint8Array;
  readonly filename: string | null;
  readonly contentType: string | null;
}

/** Authenticated HTTPS provider adapter (real network deferred to composition). */
export interface RecordingSourcePort {
  readonly download: (input: {
    readonly tenantId: string;
    readonly sourceRef: string;
  }) => Promise<RecordingSourceDownload | null>;
}

// ---------------------------------------------------------------------------
// Logging (marker-only; no phones, names, recordings or secrets)
// ---------------------------------------------------------------------------

function logMarker(
  logger: TelephonyLogger,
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
    // Logging must never break call processing.
  }
}

function filesActorFor(
  actor: TelephonyActor,
  permission: TelephonyPermission,
): TelephonyFilesActor {
  const permissions = TELEPHONY_PERMISSIONS.filter(
    (candidate) =>
      candidate === permission ||
      actor.permissions.includes(candidate),
  );
  return Object.freeze({
    id: `telephony:${actor.id}`,
    kind: "internal" as const,
    employerId: actor.tenantId,
    roles: Object.freeze(["administrator"]),
    permissions: Object.freeze(permissions),
    employeeId: actor.employeeId ?? null,
  });
}

// ---------------------------------------------------------------------------
// Runtime
// ---------------------------------------------------------------------------

interface TelephonyRuntime {
  readonly calls: CallRepository;
  readonly clients: TelephonyClientLookupPort;
  readonly employees: TelephonyEmployeeLookupPort;
  readonly taskLinks: ConsultationTaskLinkPort;
  readonly attachments: TelephonyAttachmentPort;
  readonly provider: TelephonyProviderPort;
  readonly cdr: CdrParserPort;
  readonly recordings: RecordingSourcePort;
  readonly clock: Clock;
  readonly ids: IdGenerator;
  readonly logger: TelephonyLogger;
  readonly limits: TelephonyLimits;
  readonly suffixDigits: number;
}

function nowTimestamp(runtime: TelephonyRuntime): UtcTimestamp {
  try {
    return toUtcTimestamp(runtime.clock.now());
  } catch {
    throw new TelephonyIntegrationError(
      "TELEPHONYINTEGRATION_INVALID_INPUT",
      "The injected clock returned an invalid timestamp.",
      { field: "clock", reason: "invalid-clock" },
    );
  }
}

function nextId(runtime: TelephonyRuntime): string {
  return requireIdentifier(runtime.ids(), "idGenerator");
}

function dedupeKey(tenantId: string, providerCallId: string): string {
  return `${tenantId}\u0000${providerCallId}`;
}

function updateKey(tenantId: string, updateId: string): string {
  return `${tenantId}\u0000${updateId}`;
}

// ---------------------------------------------------------------------------
// De-duplication
// ---------------------------------------------------------------------------

export interface CallDeduplicator {
  readonly isDuplicateUpdate: (input: {
    readonly tenantId: string;
    readonly updateId: string;
  }) => Promise<boolean>;
  readonly findExisting: (input: {
    readonly tenantId: string;
    readonly providerCallId: string;
  }) => Promise<TelephoneCall | null>;
  /** Stable idempotency key: tenant + provider call id (the dump ИД). */
  readonly keyFor: (tenantId: string, providerCallId: string) => string;
}

// START_CONTRACT: createCallDeduplicator
// INPUTS: Call repository and marker-only logger.
// OUTPUTS: Provider call-id and webhook update-id de-duplication facade.
// ERRORS: Repository failures propagate unchanged (typed by the repository adapter).
// END_CONTRACT: createCallDeduplicator
export function createCallDeduplicator(
  calls: CallRepository,
  logger: TelephonyLogger,
): CallDeduplicator {
  if (
    calls === null ||
    typeof calls !== "object" ||
    typeof calls.findByProviderCallId !== "function"
  ) {
    failInvalid("calls", "must be a call repository.");
  }
  return Object.freeze({
    isDuplicateUpdate: async (input: {
      readonly tenantId: string;
      readonly updateId: string;
    }): Promise<boolean> => {
      // START_BLOCK_DEDUPLICATE_CALL
      logMarker(logger, "info", TELEPHONY_LOG_MARKERS.deduplicateCall);
      const duplicate = await calls.hasProcessedUpdate(
        input.tenantId,
        input.updateId,
      );
      // END_BLOCK_DEDUPLICATE_CALL
      return duplicate;
    },
    findExisting: async (input: {
      readonly tenantId: string;
      readonly providerCallId: string;
    }): Promise<TelephoneCall | null> =>
      calls.findByProviderCallId(input.tenantId, input.providerCallId),
    keyFor: (tenantId: string, providerCallId: string): string =>
      dedupeKey(tenantId, providerCallId),
  });
}

// ---------------------------------------------------------------------------
// Attribution and record application
// ---------------------------------------------------------------------------

interface CallAttribution {
  readonly clientId: string | null;
  readonly clientContactId: string | null;
  readonly clientPresentation: string | null;
  readonly employeeId: string | null;
}

function externalPartyPhone(
  direction: CallDirection,
  fromNumber: string | null,
  toNumber: string | null,
): string | null {
  return direction === "incoming" ? fromNumber : toNumber;
}

function internalPartyPhone(
  direction: CallDirection,
  fromNumber: string | null,
  toNumber: string | null,
): string | null {
  return direction === "incoming" ? toNumber : fromNumber;
}

async function resolveAttribution(
  runtime: TelephonyRuntime,
  tenantId: string,
  event: TelephonyProviderEvent,
  existing: TelephoneCall | null,
): Promise<CallAttribution> {
  const external = externalPartyPhone(
    event.direction,
    event.fromNumber,
    event.toNumber,
  );
  const internal =
    internalPartyPhone(event.direction, event.fromNumber, event.toNumber) ??
    event.employeeExtension;
  let clientId = existing?.clientId ?? null;
  let clientContactId = existing?.clientContactId ?? null;
  let clientPresentation = existing?.clientPresentation ?? null;
  if (clientId === null && external !== null) {
    try {
      const match = await runtime.clients.resolveByPhone({
        tenantId,
        phone: external,
        phoneSuffix: phoneMatchSuffix(external, runtime.suffixDigits),
        suffixDigits: runtime.suffixDigits,
      });
      if (match !== null) {
        clientId = match.counterpartyId;
        clientContactId = match.clientEmployeeId ?? match.contactId ?? null;
        clientPresentation = match.counterpartyPresentation;
      }
    } catch {
      // Attribution lookup failures degrade to unknown attribution; the call is still stored.
    }
  }
  let employeeId = existing?.employeeId ?? null;
  if (employeeId === null && internal !== null) {
    try {
      const match = await runtime.employees.resolveByPhone({
        tenantId,
        phone: internal,
      });
      employeeId = match?.employeeId ?? null;
    } catch {
      // Attribution lookup failures degrade to unknown attribution.
    }
  }
  return Object.freeze({
    clientId,
    clientContactId,
    clientPresentation,
    employeeId,
  });
}

function buildCallFromEvent(
  runtime: TelephonyRuntime,
  tenantId: string,
  event: TelephonyProviderEvent,
  attribution: CallAttribution,
  at: UtcTimestamp,
): TelephoneCall {
  if (event.fromNumber === null || event.toNumber === null) {
    failInvalid(
      "event",
      "must carry both source and destination numbers to create a call.",
    );
  }
  const durationSeconds =
    event.durationSeconds ??
    wholeSecondsBetween(event.startedAt, event.endedAt);
  const contactPhone =
    externalPartyPhone(event.direction, event.fromNumber, event.toNumber) ??
    event.fromNumber;
  return createTelephoneCall({
    id: nextId(runtime),
    tenantId,
    providerCallId: event.providerCallId,
    sourceCode: deriveCallSourceCode(event.providerCallId, event.endedAt),
    sourceUuid: null,
    direction: event.direction,
    clientId: attribution.clientId,
    clientContactId: attribution.clientContactId,
    clientPresentation: attribution.clientPresentation,
    employeeId: attribution.employeeId,
    phoneFrom: event.fromNumber,
    phoneTo: event.toNumber,
    contactPhone,
    startedAt: event.startedAt,
    endedAt: event.endedAt,
    durationSeconds,
    recordingAttachmentId: null,
    recordingFilename: null,
    recordingSourceRef: event.recordingSourceRef,
    comment: event.comment,
    spam: event.spam ?? false,
    linkedTaskId: null,
    version: 1n,
    isDeleted: false,
    deletedAt: null,
    deletedBy: null,
    createdAt: at,
    updatedAt: at,
  });
}

function callContentEquals(
  left: TelephoneCall,
  right: TelephoneCall,
): boolean {
  return (
    left.sourceCode === right.sourceCode &&
    left.direction === right.direction &&
    left.clientId === right.clientId &&
    left.clientContactId === right.clientContactId &&
    left.clientPresentation === right.clientPresentation &&
    left.employeeId === right.employeeId &&
    left.phoneFrom === right.phoneFrom &&
    left.phoneTo === right.phoneTo &&
    left.contactPhone === right.contactPhone &&
    left.startedAt === right.startedAt &&
    left.endedAt === right.endedAt &&
    left.durationSeconds === right.durationSeconds &&
    left.recordingSourceRef === right.recordingSourceRef &&
    left.comment === right.comment &&
    left.spam === right.spam
  );
}

function enrichCallFromEvent(
  event: TelephonyProviderEvent,
  existing: TelephoneCall,
  attribution: CallAttribution,
  at: UtcTimestamp,
): TelephoneCall | null {
  const fromNumber = event.fromNumber ?? existing.phoneFrom;
  const toNumber = event.toNumber ?? existing.phoneTo;
  const startedAt = event.startedAt ?? existing.startedAt;
  const endedAt = event.endedAt ?? existing.endedAt;
  if (
    startedAt !== null &&
    endedAt !== null &&
    Date.parse(startedAt) > Date.parse(endedAt)
  ) {
    failInvalid("event.endedAtUnixSeconds", "must not precede the start instant.");
  }
  const durationSeconds =
    event.durationSeconds ??
    existing.durationSeconds ??
    wholeSecondsBetween(startedAt, endedAt);
  const next = createTelephoneCall({
    id: existing.id,
    tenantId: existing.tenantId,
    providerCallId: existing.providerCallId,
    sourceCode:
      deriveCallSourceCode(existing.providerCallId, endedAt) ??
      existing.sourceCode,
    sourceUuid: existing.sourceUuid,
    direction: existing.direction,
    clientId: attribution.clientId,
    clientContactId: attribution.clientContactId,
    clientPresentation: attribution.clientPresentation,
    employeeId: attribution.employeeId,
    phoneFrom: fromNumber,
    phoneTo: toNumber,
    contactPhone:
      externalPartyPhone(existing.direction, fromNumber, toNumber) ??
      existing.contactPhone,
    startedAt,
    endedAt,
    durationSeconds,
    recordingAttachmentId: existing.recordingAttachmentId,
    recordingFilename: existing.recordingFilename,
    recordingSourceRef:
      event.recordingSourceRef ?? existing.recordingSourceRef,
    comment: event.comment ?? existing.comment,
    spam: event.spam ?? existing.spam,
    linkedTaskId: existing.linkedTaskId,
    version: existing.version + 1n,
    isDeleted: existing.isDeleted,
    deletedAt: existing.deletedAt,
    deletedBy: existing.deletedBy,
    createdAt: existing.createdAt,
    updatedAt: at,
  });
  return callContentEquals(existing, next) ? null : next;
}

function historyEntry(
  runtime: TelephonyRuntime,
  input: {
    readonly call: TelephoneCall;
    readonly operation: CallWriteOperation;
    readonly actorId: string;
    readonly at: UtcTimestamp;
    readonly before: TelephoneCall | null;
    readonly relatedTaskId: string | null;
  },
): CallHistoryEntry {
  return Object.freeze({
    id: nextId(runtime),
    tenantId: input.call.tenantId,
    callId: input.call.id,
    operation: input.operation,
    actorId: input.actorId,
    at: input.at,
    version: input.call.version,
    before: input.before,
    after: input.call,
    relatedTaskId: input.relatedTaskId,
  });
}

function commitCall(
  runtime: TelephonyRuntime,
  change: CallCommit,
): Promise<CallCommitResult> {
  return (async (): Promise<CallCommitResult> => {
    try {
      const result = await runtime.calls.commit(change);
      logMarker(runtime.logger, "info", TELEPHONY_LOG_MARKERS.commit);
      return result;
    } catch (error) {
      logMarker(runtime.logger, "warn", TELEPHONY_LOG_MARKERS.rollback);
      if (
        error instanceof TelephonyIntegrationError &&
        (error.code === "TELEPHONYINTEGRATION_VERSION_CONFLICT" ||
          error.code === "TELEPHONYINTEGRATION_DUPLICATE_CALL")
      ) {
        throw error;
      }
      throw new TelephonyIntegrationError(
        "TELEPHONYINTEGRATION_TRANSACTION_FAILED",
        "The call write transaction failed.",
        { field: "call", reason: "transaction-failed", cause: error },
      );
    }
  })();
}

// ---------------------------------------------------------------------------
// Ingest service
// ---------------------------------------------------------------------------

export interface IngestCallEventResult {
  readonly callId: string;
  readonly providerCallId: string;
  readonly duplicate: boolean;
  readonly outcome: "created" | "enriched" | "unchanged" | "ignored";
  readonly version: bigint;
}

export interface TelephonyBatchFailure {
  readonly providerCallId: string | null;
  readonly code: TelephonyIntegrationErrorCode;
  readonly reason: string | null;
}

export interface TelephonyIngestBatchResult {
  readonly fetched: number;
  readonly created: number;
  readonly enriched: number;
  readonly unchanged: number;
  readonly duplicates: number;
  readonly failed: number;
  readonly failures: readonly TelephonyBatchFailure[];
  readonly nextCursor: string | null;
}

export interface TelephonyWebhookInput {
  readonly payload: unknown;
  readonly headers?: Readonly<Record<string, string>> | null;
}

export interface CallIngestService {
  readonly ingestEvent: (
    actor: unknown,
    event: unknown,
  ) => Promise<IngestCallEventResult>;
  readonly ingestWebhook: (
    actor: unknown,
    input: TelephonyWebhookInput,
  ) => Promise<TelephonyIngestBatchResult>;
  readonly pollOnce: (
    actor: unknown,
    input?: { readonly cursor?: string | null; readonly limit?: number },
  ) => Promise<TelephonyIngestBatchResult>;
  readonly ingestCdr: (
    actor: unknown,
    input: { readonly lines: readonly string[] },
  ) => Promise<TelephonyIngestBatchResult>;
}

function failureFor(error: unknown): TelephonyBatchFailure {
  if (error instanceof TelephonyIntegrationError) {
    if (error.code === "TELEPHONYINTEGRATION_INVALID_INPUT") {
      return Object.freeze({
        providerCallId: null,
        code: "TELEPHONYINTEGRATION_PROVIDER_FAILURE",
        reason: "PROVIDER_INVALID_EVENT",
      });
    }
    return Object.freeze({
      providerCallId: null,
      code: error.code,
      reason: error.reason,
    });
  }
  return Object.freeze({
    providerCallId: null,
    code: "TELEPHONYINTEGRATION_PROVIDER_FAILURE",
    reason: "PROVIDER_UNAVAILABLE",
  });
}

function createCallIngestService(
  runtime: TelephonyRuntime,
  deduplicator: CallDeduplicator,
): CallIngestService {
  const applyParsedEvent = async (
    actor: TelephonyActor,
    raw: unknown,
  ): Promise<IngestCallEventResult> => {
    // START_BLOCK_PARSE_EVENT
    logMarker(runtime.logger, "info", TELEPHONY_LOG_MARKERS.parseEvent);
    const event = parseTelephonyProviderEvent(raw);
    // END_BLOCK_PARSE_EVENT
    if (
      await deduplicator.isDuplicateUpdate({
        tenantId: actor.tenantId,
        updateId: event.updateId,
      })
    ) {
      const existing = await deduplicator.findExisting({
        tenantId: actor.tenantId,
        providerCallId: event.providerCallId,
      });
      return Object.freeze({
        callId: existing?.id ?? "",
        providerCallId: event.providerCallId,
        duplicate: true,
        outcome: "ignored",
        version: existing?.version ?? 0n,
      });
    }
    const ledger: CallUpdateLedgerEntry = Object.freeze({
      tenantId: actor.tenantId,
      updateId: event.updateId,
      providerCallId: event.providerCallId,
      recordedAt: nowTimestamp(runtime),
    });
    const existing = await deduplicator.findExisting({
      tenantId: actor.tenantId,
      providerCallId: event.providerCallId,
    });
    if (existing === null) {
      const at = ledger.recordedAt;
      const attribution = await resolveAttribution(
        runtime,
        actor.tenantId,
        event,
        null,
      );
      // START_BLOCK_APPLY_EVENT
      logMarker(runtime.logger, "info", TELEPHONY_LOG_MARKERS.applyEvent);
      const call = buildCallFromEvent(runtime, actor.tenantId, event, attribution, at);
      const history = historyEntry(runtime, {
        call,
        operation: "created",
        actorId: actor.id,
        at,
        before: null,
        relatedTaskId: null,
      });
      try {
        const result = await commitCall(runtime, {
          record: call,
          expectedVersion: null,
          history,
          processedUpdate: ledger,
        });
        if (!result.applied) {
          return Object.freeze({
            callId: result.record.id,
            providerCallId: event.providerCallId,
            duplicate: true,
            outcome: "ignored",
            version: result.record.version,
          });
        }
        return Object.freeze({
          callId: call.id,
          providerCallId: event.providerCallId,
          duplicate: false,
          outcome: "created",
          version: call.version,
        });
      } catch (error) {
        if (
          isTelephonyIntegrationError(
            error,
            "TELEPHONYINTEGRATION_DUPLICATE_CALL",
          )
        ) {
          const raced = await deduplicator.findExisting({
            tenantId: actor.tenantId,
            providerCallId: event.providerCallId,
          });
          if (raced !== null) {
            return applyEnrichment(actor, event, raced, ledger);
          }
        }
        throw error;
      }
      // END_BLOCK_APPLY_EVENT
    }
    return applyEnrichment(actor, event, existing, ledger);
  };

  const applyEnrichment = async (
    actor: TelephonyActor,
    event: TelephonyProviderEvent,
    existing: TelephoneCall,
    ledger: CallUpdateLedgerEntry,
  ): Promise<IngestCallEventResult> => {
    if (existing.isDeleted) {
      failInvalid("call", "a soft-deleted call cannot be enriched.");
    }
    const at = ledger.recordedAt;
    const attribution = await resolveAttribution(
      runtime,
      actor.tenantId,
      event,
      existing,
    );
    logMarker(runtime.logger, "info", TELEPHONY_LOG_MARKERS.applyEvent);
    const next = enrichCallFromEvent(event, existing, attribution, at);
    if (next === null) {
      await runtime.calls.recordProcessedUpdate(ledger);
      return Object.freeze({
        callId: existing.id,
        providerCallId: existing.providerCallId,
        duplicate: false,
        outcome: "unchanged",
        version: existing.version,
      });
    }
    const history = historyEntry(runtime, {
      call: next,
      operation: "enriched",
      actorId: actor.id,
      at,
      before: existing,
      relatedTaskId: null,
    });
    const result = await commitCall(runtime, {
      record: next,
      expectedVersion: existing.version,
      history,
      processedUpdate: ledger,
    });
    if (!result.applied) {
      return Object.freeze({
        callId: result.record.id,
        providerCallId: event.providerCallId,
        duplicate: true,
        outcome: "ignored",
        version: result.record.version,
      });
    }
    return Object.freeze({
      callId: next.id,
      providerCallId: event.providerCallId,
      duplicate: false,
      outcome: "enriched",
      version: next.version,
    });
  };

  const runBatch = async (
    actor: TelephonyActor,
    events: readonly unknown[],
    nextCursor: string | null,
  ): Promise<TelephonyIngestBatchResult> => {
    // START_BLOCK_INGEST_BATCH
    logMarker(runtime.logger, "info", TELEPHONY_LOG_MARKERS.ingestBatch);
    let created = 0;
    let enriched = 0;
    let unchanged = 0;
    let duplicates = 0;
    let failed = 0;
    const failures: TelephonyBatchFailure[] = [];
    for (const raw of events) {
      try {
        const result = await applyParsedEvent(actor, raw);
        if (result.duplicate) {
          duplicates += 1;
        } else if (result.outcome === "created") {
          created += 1;
        } else if (result.outcome === "enriched") {
          enriched += 1;
        } else {
          unchanged += 1;
        }
      } catch (error) {
        failed += 1;
        failures.push(failureFor(error));
      }
    }
    // END_BLOCK_INGEST_BATCH
    return Object.freeze({
      fetched: events.length,
      created,
      enriched,
      unchanged,
      duplicates,
      failed,
      failures: Object.freeze(failures),
      nextCursor,
    });
  };

  return Object.freeze({
    ingestEvent: async (
      actor: unknown,
      event: unknown,
    ): Promise<IngestCallEventResult> => {
      const normalized = requireTelephonyActor(actor, "ingest");
      logMarker(runtime.logger, "info", TELEPHONY_LOG_MARKERS.ingestEvent);
      return applyParsedEvent(normalized, event);
    },
    ingestWebhook: async (
      actor: unknown,
      input: TelephonyWebhookInput,
    ): Promise<TelephonyIngestBatchResult> => {
      const normalized = requireTelephonyActor(actor, "ingest");
      const record = requirementRecord(input, "webhook");
      assertAllowedKeys(record, ["payload", "headers"], "webhook");
      if (record["payload"] === undefined) {
        failInvalid("webhook.payload", "is required.");
      }
      const headers =
        record["headers"] === undefined || record["headers"] === null
          ? null
          : sanitizeHeaders(record["headers"]);
      let events: readonly unknown[];
      try {
        events = await runtime.provider.parseWebhook({
          tenantId: normalized.tenantId,
          payload: record["payload"],
          headers,
        });
      } catch (error) {
        throw providerFailure(error);
      }
      if (!Array.isArray(events)) {
        throw new TelephonyIntegrationError(
          "TELEPHONYINTEGRATION_PROVIDER_FAILURE",
          "The telephony provider operation failed.",
          { field: "provider", reason: "PROVIDER_BAD_RESPONSE" },
        );
      }
      const limited = events.slice(0, runtime.limits.maxEventsPerPoll);
      return runBatch(normalized, limited, null);
    },
    pollOnce: async (
      actor: unknown,
      input: { readonly cursor?: string | null; readonly limit?: number } = {},
    ): Promise<TelephonyIngestBatchResult> => {
      const normalized = requireTelephonyActor(actor, "ingest");
      const cursor = input.cursor ?? null;
      if (cursor !== null && (typeof cursor !== "string" || cursor.length > 2_048)) {
        failInvalid("cursor", "must be a bounded string.");
      }
      const limit = resolveLimit(
        input.limit,
        runtime.limits.maxEventsPerPoll,
        "limit",
      );
      let batch: TelephonyEventBatch;
      try {
        batch = await runtime.provider.fetchCallEvents({
          tenantId: normalized.tenantId,
          cursor,
          limit,
        });
      } catch (error) {
        throw providerFailure(error);
      }
      if (
        batch === null ||
        typeof batch !== "object" ||
        !Array.isArray(batch.events)
      ) {
        throw new TelephonyIntegrationError(
          "TELEPHONYINTEGRATION_PROVIDER_FAILURE",
          "The telephony provider operation failed.",
          { field: "provider", reason: "PROVIDER_BAD_RESPONSE" },
        );
      }
      return runBatch(normalized, batch.events.slice(0, limit), batch.nextCursor);
    },
    ingestCdr: async (
      actor: unknown,
      input: { readonly lines: readonly string[] },
    ): Promise<TelephonyIngestBatchResult> => {
      const normalized = requireTelephonyActor(actor, "ingest");
      const record = requirementRecord(input, "cdr");
      assertAllowedKeys(record, ["lines"], "cdr");
      const rawLines = record["lines"];
      if (!Array.isArray(rawLines)) {
        failInvalid("cdr.lines", "must be an array.");
      }
      if (rawLines.length > runtime.limits.maxCdrLines) {
        failInvalid("cdr.lines", "exceeds the configured limit.");
      }
      const events: unknown[] = [];
      const failures: TelephonyBatchFailure[] = [];
      let failed = 0;
      for (let index = 0; index < rawLines.length; index += 1) {
        const line = rawLines[index];
        if (typeof line !== "string") {
          failed += 1;
          failures.push(
            Object.freeze({
              providerCallId: null,
              code: "TELEPHONYINTEGRATION_PROVIDER_FAILURE",
              reason: "PROVIDER_INVALID_EVENT",
            }),
          );
          continue;
        }
        try {
          const parsed = await runtime.cdr.parse({
            tenantId: normalized.tenantId,
            line,
            lineNumber: index + 1,
          });
          if (parsed !== null && parsed !== undefined) {
            events.push(parsed);
          }
        } catch {
          failed += 1;
          failures.push(
            Object.freeze({
              providerCallId: null,
              code: "TELEPHONYINTEGRATION_PROVIDER_FAILURE",
              reason: "PROVIDER_INVALID_EVENT",
            }),
          );
        }
      }
      const batch = await runBatch(normalized, events, null);
      return Object.freeze({
        ...batch,
        fetched: batch.fetched + failed,
        failed: batch.failed + failed,
        failures: Object.freeze([...failures, ...batch.failures]),
      });
    },
  });
}

function sanitizeHeaders(
  value: unknown,
): Readonly<Record<string, string>> {
  const record = requirementRecord(value, "webhook.headers");
  const headers: Record<string, string> = {};
  for (const key of Object.keys(record)) {
    const raw = record[key];
    if (typeof raw !== "string" || raw.length > 4_096) {
      failInvalid("webhook.headers", "must contain bounded string values.");
    }
    if (CONTROL_CHARACTER_PATTERN.test(raw)) {
      failInvalid("webhook.headers", "must not contain control characters.");
    }
    headers[key] = raw;
  }
  return Object.freeze(headers);
}

function resolveLimit(
  value: unknown,
  fallback: number,
  field: string,
): number {
  if (value === undefined || value === null) return fallback;
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < 1 ||
    value > 1_000
  ) {
    failInvalid(field, "must be an integer between 1 and 1000.");
  }
  return value;
}

// ---------------------------------------------------------------------------
// Call query and soft deletion
// ---------------------------------------------------------------------------

export interface CallListOptions {
  readonly clientId?: string | null;
  readonly includeDeleted?: boolean;
}

export interface SoftDeleteCallInput {
  readonly callId: string;
  readonly expectedVersion?: bigint | string | number;
  readonly deleted: boolean;
}

export interface CallService {
  readonly get: (actor: unknown, callId: string) => Promise<TelephoneCallView>;
  readonly list: (
    actor: unknown,
    options?: CallListOptions,
  ) => Promise<readonly TelephoneCallView[]>;
  readonly history: (
    actor: unknown,
    callId: string,
  ) => Promise<readonly CallHistoryEntry[]>;
  readonly softDelete: (
    actor: unknown,
    input: SoftDeleteCallInput,
  ) => Promise<TelephoneCallView>;
}

async function loadCall(
  runtime: TelephonyRuntime,
  tenantId: string,
  callId: string,
): Promise<TelephoneCall | null> {
  return runtime.calls.findById(tenantId, requireIdentifier(callId, "callId"));
}

function createCallService(runtime: TelephonyRuntime): CallService {
  return Object.freeze({
    get: async (actor: unknown, callId: string): Promise<TelephoneCallView> => {
      const normalizedActor = requireTelephonyActor(actor, "read");
      const normalized = requireIdentifier(callId, "callId");
      const call = await loadCall(runtime, normalizedActor.tenantId, normalized);
      if (call === null || call.isDeleted) {
        failNotFound();
      }
      // START_BLOCK_MAP_VIEW
      logMarker(runtime.logger, "info", TELEPHONY_LOG_MARKERS.mapView);
      return createTelephoneCallView(call);
      // END_BLOCK_MAP_VIEW
    },
    list: async (
      actor: unknown,
      options: CallListOptions = {},
    ): Promise<readonly TelephoneCallView[]> => {
      const normalizedActor = requireTelephonyActor(actor, "read");
      const record = requirementRecord(options, "options");
      assertAllowedKeys(record, ["clientId", "includeDeleted"], "options");
      const clientId = optionalIdentifier(record["clientId"], "options.clientId");
      const includeDeleted =
        optionalBoolean(record["includeDeleted"], "options.includeDeleted") ??
        false;
      logMarker(runtime.logger, "info", TELEPHONY_LOG_MARKERS.mapView);
      const calls =
        clientId === null
          ? await runtime.calls.listByTenant(normalizedActor.tenantId)
          : await runtime.calls.listByClient(normalizedActor.tenantId, clientId);
      return Object.freeze(
        calls
          .filter((call) => includeDeleted || !call.isDeleted)
          .map((call) => createTelephoneCallView(call)),
      );
    },
    history: async (
      actor: unknown,
      callId: string,
    ): Promise<readonly CallHistoryEntry[]> => {
      const normalizedActor = requireTelephonyActor(actor, "read");
      const call = await loadCall(
        runtime,
        normalizedActor.tenantId,
        requireIdentifier(callId, "callId"),
      );
      if (call === null) {
        failNotFound();
      }
      return runtime.calls.listHistory(normalizedActor.tenantId, call.id);
    },
    softDelete: async (
      actor: unknown,
      input: SoftDeleteCallInput,
    ): Promise<TelephoneCallView> => {
      const normalizedActor = requireTelephonyActor(actor, "write");
      const record = requirementRecord(input, "input");
      assertAllowedKeys(record, ["callId", "expectedVersion", "deleted"], "input");
      const callId = requireIdentifier(record["callId"], "input.callId");
      const expectedVersion = optionalVersion(
        record["expectedVersion"],
        "input.expectedVersion",
      );
      const deleted = requireBoolean(record["deleted"], "input.deleted");
      const call = await loadCall(runtime, normalizedActor.tenantId, callId);
      if (call === null) {
        failNotFound();
      }
      if (deleted && call.linkedTaskId !== null) {
        failPolicy("callId", "linked-call-cannot-be-deleted");
      }
      if (call.isDeleted === deleted) {
        return createTelephoneCallView(call);
      }
      if (expectedVersion !== null && call.version !== expectedVersion) {
        failVersionConflict();
      }
      const at = nowTimestamp(runtime);
      const next = createTelephoneCall({
        id: call.id,
        tenantId: call.tenantId,
        providerCallId: call.providerCallId,
        sourceCode: call.sourceCode,
        sourceUuid: call.sourceUuid,
        direction: call.direction,
        clientId: call.clientId,
        clientContactId: call.clientContactId,
        clientPresentation: call.clientPresentation,
        employeeId: call.employeeId,
        phoneFrom: call.phoneFrom,
        phoneTo: call.phoneTo,
        contactPhone: call.contactPhone,
        startedAt: call.startedAt,
        endedAt: call.endedAt,
        durationSeconds: call.durationSeconds,
        recordingAttachmentId: call.recordingAttachmentId,
        recordingFilename: call.recordingFilename,
        recordingSourceRef: call.recordingSourceRef,
        comment: call.comment,
        spam: call.spam,
        linkedTaskId: call.linkedTaskId,
        version: call.version + 1n,
        isDeleted: deleted,
        deletedAt: deleted ? at : null,
        deletedBy: deleted ? normalizedActor.id : null,
        createdAt: call.createdAt,
        updatedAt: at,
      });
      const history = historyEntry(runtime, {
        call: next,
        operation: deleted ? "soft-deleted" : "restored",
        actorId: normalizedActor.id,
        at,
        before: call,
        relatedTaskId: call.linkedTaskId,
      });
      await commitCall(runtime, {
        record: next,
        expectedVersion: call.version,
        history,
        processedUpdate: null,
      });
      return createTelephoneCallView(next);
    },
  });
}

// ---------------------------------------------------------------------------
// Consultation task link service
// ---------------------------------------------------------------------------

export interface LinkCallInput {
  readonly callId: string;
  readonly taskId: string;
  readonly expectedCallVersion?: bigint | string | number | null;
}

export interface UnlinkCallInput {
  readonly callId: string;
  readonly expectedCallVersion?: bigint | string | number | null;
}

export interface CallLinkResult {
  readonly callId: string;
  readonly taskId: string | null;
  readonly callVersion: bigint;
  readonly taskVersion: bigint | null;
  readonly reassignedFromTaskId: string | null;
}

export interface CallLinkService {
  readonly link: (
    actor: unknown,
    input: LinkCallInput,
  ) => Promise<CallLinkResult>;
  readonly unlink: (
    actor: unknown,
    input: UnlinkCallInput,
  ) => Promise<CallLinkResult>;
  readonly reassign: (
    actor: unknown,
    input: LinkCallInput,
  ) => Promise<CallLinkResult>;
  readonly getLink: (
    actor: unknown,
    callId: string,
  ) => Promise<{ readonly callId: string; readonly taskId: string | null; readonly version: bigint }>;
}

function taskLinkFailure(error: unknown): TelephonyIntegrationError {
  if (isConsultationTaskLinkPortError(error)) {
    switch (error.code) {
      case "TASK_NOT_FOUND":
        return new TelephonyIntegrationError(
          "TELEPHONYINTEGRATION_NOT_FOUND",
          "The requested call record was not found.",
          { field: "taskId", reason: "task-not-found", cause: error },
        );
      case "TASK_ACCESS_DENIED":
        return new TelephonyIntegrationError(
          "TELEPHONYINTEGRATION_POLICY_VIOLATION",
          "The telephony policy denies the operation.",
          { field: "taskId", reason: "task-access-denied", cause: error },
        );
      case "TASK_INELIGIBLE":
        return new TelephonyIntegrationError(
          "TELEPHONYINTEGRATION_TASK_INELIGIBLE",
          "Only a consultation call task can link a telephone call.",
          { field: "taskId", reason: "consultation-call-task-required", cause: error },
        );
      case "DUPLICATE_CALL_LINK":
        return new TelephonyIntegrationError(
          "TELEPHONYINTEGRATION_ALREADY_LINKED",
          "The telephone call is already linked to another task.",
          { field: "callId", reason: "duplicate-call-link", cause: error },
        );
      case "TASK_VERSION_CONFLICT":
        return new TelephonyIntegrationError(
          "TELEPHONYINTEGRATION_VERSION_CONFLICT",
          "The task was modified concurrently; reload and retry.",
          { field: "taskId", reason: "task-version-conflict", cause: error },
        );
      default:
        break;
    }
  }
  return new TelephonyIntegrationError(
    "TELEPHONYINTEGRATION_TASK_LINK_FAILED",
    "The consultation task link operation failed.",
    { field: "taskId", reason: "task-link-failed", cause: error },
  );
}

function isConsultationCallTask(target: ConsultationTaskLinkTarget): boolean {
  return target.type === "Консультация" && target.consultationType === "Звонок";
}

function consultationTaskCallLink(call: TelephoneCall): ConsultationTaskCallLink {
  return Object.freeze({
    callId: call.id,
    clientEmployeeId: call.clientContactId,
    startedAt: call.startedAt,
    endedAt: call.endedAt,
    durationMinutes: durationMinutesFromSeconds(call.durationSeconds),
  });
}

function createCallLinkService(runtime: TelephonyRuntime): CallLinkService {
  const loadAuthorizedTask = async (
    actor: TelephonyActor,
    taskId: string,
  ): Promise<ConsultationTaskLinkTarget> => {
    let target: ConsultationTaskLinkTarget | null;
    try {
      target = await runtime.taskLinks.load(actor, taskId);
    } catch (error) {
      throw taskLinkFailure(error);
    }
    if (target === null || target.isDeleted) {
      throw new TelephonyIntegrationError(
        "TELEPHONYINTEGRATION_NOT_FOUND",
        "The requested call record was not found.",
        { field: "taskId", reason: "task-not-found" },
      );
    }
    return target;
  };

  const assertUniqueLink = async (
    tenantId: string,
    taskId: string,
    callId: string,
    allowedTaskId: string | null,
  ): Promise<void> => {
    let owners: readonly { readonly taskId: string; readonly callId: string }[];
    try {
      owners = await runtime.taskLinks.findCallLinkOwners({
        tenantId,
        excludeTaskId: taskId,
        callIds: Object.freeze([callId]),
      });
    } catch (error) {
      throw taskLinkFailure(error);
    }
    for (const owner of owners) {
      if (
        owner.callId === callId &&
        owner.taskId !== taskId &&
        owner.taskId !== allowedTaskId
      ) {
        throw new TelephonyIntegrationError(
          "TELEPHONYINTEGRATION_ALREADY_LINKED",
          "The telephone call is already linked to another task.",
          { field: "callId", reason: "duplicate-call-link" },
        );
      }
    }
  };

  const persistLink = async (
    actor: TelephonyActor,
    call: TelephoneCall,
    taskId: string | null,
    operation: CallWriteOperation,
    relatedTaskId: string | null,
  ): Promise<TelephoneCall> => {
    const at = nowTimestamp(runtime);
    const next = createTelephoneCall({
      id: call.id,
      tenantId: call.tenantId,
      providerCallId: call.providerCallId,
      sourceCode: call.sourceCode,
      sourceUuid: call.sourceUuid,
      direction: call.direction,
      clientId: call.clientId,
      clientContactId: call.clientContactId,
      clientPresentation: call.clientPresentation,
      employeeId: call.employeeId,
      phoneFrom: call.phoneFrom,
      phoneTo: call.phoneTo,
      contactPhone: call.contactPhone,
      startedAt: call.startedAt,
      endedAt: call.endedAt,
      durationSeconds: call.durationSeconds,
      recordingAttachmentId: call.recordingAttachmentId,
      recordingFilename: call.recordingFilename,
      recordingSourceRef: call.recordingSourceRef,
      comment: call.comment,
      spam: call.spam,
      linkedTaskId: taskId,
      version: call.version + 1n,
      isDeleted: call.isDeleted,
      deletedAt: call.deletedAt,
      deletedBy: call.deletedBy,
      createdAt: call.createdAt,
      updatedAt: at,
    });
    const history = historyEntry(runtime, {
      call: next,
      operation,
      actorId: actor.id,
      at,
      before: call,
      relatedTaskId,
    });
    await commitCall(runtime, {
      record: next,
      expectedVersion: call.version,
      history,
      processedUpdate: null,
    });
    return next;
  };

  const resolveCallForWrite = async (
    actor: TelephonyActor,
    callId: unknown,
    expectedVersion: unknown,
  ): Promise<TelephoneCall> => {
    const id = requireIdentifier(callId, "input.callId");
    const expected = optionalVersion(expectedVersion, "input.expectedCallVersion");
    const call = await loadCall(runtime, actor.tenantId, id);
    if (call === null || call.isDeleted) {
      failNotFound();
    }
    if (expected !== null && call.version !== expected) {
      failVersionConflict();
    }
    return call;
  };

  return Object.freeze({
    link: async (actor: unknown, input: LinkCallInput): Promise<CallLinkResult> => {
      const normalizedActor = requireTelephonyActor(actor, "write");
      // START_BLOCK_LINK_TASK
      logMarker(runtime.logger, "info", TELEPHONY_LOG_MARKERS.linkTask);
      const record = requirementRecord(input, "input");
      assertAllowedKeys(
        record,
        ["callId", "taskId", "expectedCallVersion"],
        "input",
      );
      const taskId = requireIdentifier(record["taskId"], "input.taskId");
      const call = await resolveCallForWrite(
        normalizedActor,
        record["callId"],
        record["expectedCallVersion"],
      );
      if (call.linkedTaskId === taskId) {
        return Object.freeze({
          callId: call.id,
          taskId,
          callVersion: call.version,
          taskVersion: null,
          reassignedFromTaskId: null,
        });
      }
      if (call.linkedTaskId !== null) {
        throw new TelephonyIntegrationError(
          "TELEPHONYINTEGRATION_ALREADY_LINKED",
          "The telephone call is already linked to another task.",
          { field: "callId", reason: "call-already-linked" },
        );
      }
      const target = await loadAuthorizedTask(normalizedActor, taskId);
      if (!isConsultationCallTask(target)) {
        throw new TelephonyIntegrationError(
          "TELEPHONYINTEGRATION_TASK_INELIGIBLE",
          "Only a consultation call task can link a telephone call.",
          { field: "taskId", reason: "consultation-call-task-required" },
        );
      }
      await assertUniqueLink(normalizedActor.tenantId, taskId, call.id, null);
      const callLink = consultationTaskCallLink(call);
      const alreadyOnTask = target.callLinks.some(
        (link) => link.callId === call.id,
      );
      let taskVersion = target.version;
      if (!alreadyOnTask) {
        try {
          const written = await runtime.taskLinks.linkCall({
            actor: normalizedActor,
            taskId,
            expectedVersion: target.version,
            callLink,
          });
          taskVersion = written.version;
        } catch (error) {
          throw taskLinkFailure(error);
        }
      }
      try {
        const next = await persistLink(
          normalizedActor,
          call,
          taskId,
          "linked",
          taskId,
        );
        return Object.freeze({
          callId: next.id,
          taskId,
          callVersion: next.version,
          taskVersion,
          reassignedFromTaskId: null,
        });
      } catch (error) {
        if (!alreadyOnTask) {
          try {
            await runtime.taskLinks.unlinkCall({
              actor: normalizedActor,
              taskId,
              expectedVersion: taskVersion,
              callId: call.id,
            });
          } catch {
            // Compensation is best effort; the typed call-write error is authoritative.
          }
        }
        throw error;
      }
      // END_BLOCK_LINK_TASK
    },
    unlink: async (
      actor: unknown,
      input: UnlinkCallInput,
    ): Promise<CallLinkResult> => {
      const normalizedActor = requireTelephonyActor(actor, "write");
      logMarker(runtime.logger, "info", TELEPHONY_LOG_MARKERS.unlinkTask);
      const record = requirementRecord(input, "input");
      assertAllowedKeys(record, ["callId", "expectedCallVersion"], "input");
      const call = await resolveCallForWrite(
        normalizedActor,
        record["callId"],
        record["expectedCallVersion"],
      );
      if (call.linkedTaskId === null) {
        return Object.freeze({
          callId: call.id,
          taskId: null,
          callVersion: call.version,
          taskVersion: null,
          reassignedFromTaskId: null,
        });
      }
      const taskId = call.linkedTaskId;
      const target = await loadAuthorizedTask(normalizedActor, taskId);
      const callLink =
        target.callLinks.find((link) => link.callId === call.id) ??
        consultationTaskCallLink(call);
      let taskVersion = target.version;
      try {
        const written = await runtime.taskLinks.unlinkCall({
          actor: normalizedActor,
          taskId,
          expectedVersion: target.version,
          callId: call.id,
        });
        taskVersion = written.version;
      } catch (error) {
        throw taskLinkFailure(error);
      }
      try {
        const next = await persistLink(
          normalizedActor,
          call,
          null,
          "unlinked",
          taskId,
        );
        return Object.freeze({
          callId: next.id,
          taskId: null,
          callVersion: next.version,
          taskVersion,
          reassignedFromTaskId: null,
        });
      } catch (error) {
        try {
          await runtime.taskLinks.linkCall({
            actor: normalizedActor,
            taskId,
            expectedVersion: taskVersion,
            callLink,
          });
        } catch {
          // Compensation is best effort; the typed call-write error is authoritative.
        }
        throw error;
      }
    },
    reassign: async (
      actor: unknown,
      input: LinkCallInput,
    ): Promise<CallLinkResult> => {
      const normalizedActor = requireTelephonyActor(actor, "write");
      logMarker(runtime.logger, "info", TELEPHONY_LOG_MARKERS.reassignTask);
      const record = requirementRecord(input, "input");
      assertAllowedKeys(
        record,
        ["callId", "taskId", "expectedCallVersion"],
        "input",
      );
      const taskId = requireIdentifier(record["taskId"], "input.taskId");
      const call = await resolveCallForWrite(
        normalizedActor,
        record["callId"],
        record["expectedCallVersion"],
      );
      if (call.linkedTaskId === null) {
        failInvalid("callId", "must be linked before it can be reassigned.");
      }
      const fromTaskId = call.linkedTaskId;
      if (fromTaskId === taskId) {
        return Object.freeze({
          callId: call.id,
          taskId,
          callVersion: call.version,
          taskVersion: null,
          reassignedFromTaskId: null,
        });
      }
      const target = await loadAuthorizedTask(normalizedActor, taskId);
      if (!isConsultationCallTask(target)) {
        throw new TelephonyIntegrationError(
          "TELEPHONYINTEGRATION_TASK_INELIGIBLE",
          "Only a consultation call task can link a telephone call.",
          { field: "taskId", reason: "consultation-call-task-required" },
        );
      }
      const source = await loadAuthorizedTask(normalizedActor, fromTaskId);
      const sourceLink =
        source.callLinks.find((link) => link.callId === call.id) ??
        consultationTaskCallLink(call);
      await assertUniqueLink(
        normalizedActor.tenantId,
        taskId,
        call.id,
        fromTaskId,
      );
      let sourceVersion = source.version;
      try {
        const unlinked = await runtime.taskLinks.unlinkCall({
          actor: normalizedActor,
          taskId: fromTaskId,
          expectedVersion: source.version,
          callId: call.id,
        });
        sourceVersion = unlinked.version;
      } catch (error) {
        throw taskLinkFailure(error);
      }
      let targetVersion = target.version;
      const alreadyOnTarget = target.callLinks.some(
        (link) => link.callId === call.id,
      );
      if (!alreadyOnTarget) {
        try {
          const linked = await runtime.taskLinks.linkCall({
            actor: normalizedActor,
            taskId,
            expectedVersion: target.version,
            callLink: sourceLink,
          });
          targetVersion = linked.version;
        } catch (error) {
          try {
            await runtime.taskLinks.linkCall({
              actor: normalizedActor,
              taskId: fromTaskId,
              expectedVersion: sourceVersion,
              callLink: sourceLink,
            });
          } catch {
            // Compensation is best effort.
          }
          throw taskLinkFailure(error);
        }
      }
      try {
        const next = await persistLink(
          normalizedActor,
          call,
          taskId,
          "reassigned",
          fromTaskId,
        );
        return Object.freeze({
          callId: next.id,
          taskId,
          callVersion: next.version,
          taskVersion: targetVersion,
          reassignedFromTaskId: fromTaskId,
        });
      } catch (error) {
        try {
          if (!alreadyOnTarget) {
            await runtime.taskLinks.unlinkCall({
              actor: normalizedActor,
              taskId,
              expectedVersion: targetVersion,
              callId: call.id,
            });
          }
          await runtime.taskLinks.linkCall({
            actor: normalizedActor,
            taskId: fromTaskId,
            expectedVersion: sourceVersion,
            callLink: sourceLink,
          });
        } catch {
          // Compensation is best effort; the typed call-write error is authoritative.
        }
        throw error;
      }
    },
    getLink: async (
      actor: unknown,
      callId: string,
    ): Promise<{ readonly callId: string; readonly taskId: string | null; readonly version: bigint }> => {
      const normalizedActor = requireTelephonyActor(actor, "read");
      const call = await loadCall(
        runtime,
        normalizedActor.tenantId,
        requireIdentifier(callId, "callId"),
      );
      if (call === null || call.isDeleted) {
        failNotFound();
      }
      return Object.freeze({
        callId: call.id,
        taskId: call.linkedTaskId,
        version: call.version,
      });
    },
  });
}

// ---------------------------------------------------------------------------
// Recording service
// ---------------------------------------------------------------------------

export interface AttachRecordingInput {
  readonly callId: string;
  readonly expectedCallVersion?: bigint | string | number | null;
}

export interface AttachRecordingResult {
  readonly callId: string;
  readonly attachmentId: string;
  readonly created: boolean;
  readonly callVersion: bigint;
}

export interface DownloadRecordingInput {
  readonly callId: string;
  readonly attachmentId?: string | null;
}

export interface RecordingService {
  readonly attach: (
    actor: unknown,
    input: AttachRecordingInput,
  ) => Promise<AttachRecordingResult>;
  readonly download: (
    actor: unknown,
    input: DownloadRecordingInput,
  ) => Promise<
    TelephonyAttachmentDownload & {
      readonly callId: string;
      readonly attachmentId: string;
    }
  >;
  readonly get: (
    actor: unknown,
    callId: string,
  ) => Promise<{
    readonly callId: string;
    readonly attachmentId: string;
    readonly filename: string | null;
  } | null>;
}

function sanitizeRecordingFilename(
  filename: string | null,
  fallbackBase: string,
): string {
  const base =
    filename === null
      ? null
      : filename.split(/[\\/]/).pop()?.replace(CONTROL_CHARACTER_PATTERN, "") ??
        null;
  const cleaned = base?.trim() ?? "";
  if (cleaned.length > 0 && cleaned.length <= MAX_FILENAME_LENGTH) {
    return cleaned;
  }
  const safeBase = fallbackBase.replace(/[^0-9A-Za-z._-]/g, "").slice(0, 64);
  return `Record_${safeBase.length === 0 ? "call" : safeBase}.mp3`;
}

function createRecordingService(runtime: TelephonyRuntime): RecordingService {
  const loadCallForActor = async (
    actor: TelephonyActor,
    callId: unknown,
  ): Promise<TelephoneCall> => {
    const call = await loadCall(
      runtime,
      actor.tenantId,
      requireIdentifier(callId, "input.callId"),
    );
    if (call === null) {
      failNotFound();
    }
    return call;
  };

  const assertRecordingTaskAccess = async (
    actor: TelephonyActor,
    call: TelephoneCall,
  ): Promise<void> => {
    if (call.linkedTaskId === null) return;
    try {
      const target = await runtime.taskLinks.load(actor, call.linkedTaskId);
      if (target === null || target.isDeleted) {
        failPolicy("callId", "task-access-denied");
      }
    } catch (error) {
      if (error instanceof TelephonyIntegrationError) throw error;
      throw taskLinkFailure(error);
    }
  };

  return Object.freeze({
    attach: async (
      actor: unknown,
      input: AttachRecordingInput,
    ): Promise<AttachRecordingResult> => {
      const normalizedActor = requireTelephonyActor(actor, "write");
      logMarker(runtime.logger, "info", TELEPHONY_LOG_MARKERS.attachRecording);
      const record = requirementRecord(input, "input");
      assertAllowedKeys(record, ["callId", "expectedCallVersion"], "input");
      const expectedVersion = optionalVersion(
        record["expectedCallVersion"],
        "input.expectedCallVersion",
      );
      const call = await loadCallForActor(normalizedActor, record["callId"]);
      if (call.isDeleted) {
        failNotFound();
      }
      if (call.recordingAttachmentId !== null) {
        return Object.freeze({
          callId: call.id,
          attachmentId: call.recordingAttachmentId,
          created: false,
          callVersion: call.version,
        });
      }
      if (expectedVersion !== null && call.version !== expectedVersion) {
        failVersionConflict();
      }
      if (call.recordingSourceRef === null) {
        throw new TelephonyIntegrationError(
          "TELEPHONYINTEGRATION_RECORDING_UNAVAILABLE",
          "The call recording is not available from the provider.",
          { field: "recording", reason: "recording-source-missing" },
        );
      }
      let source: RecordingSourceDownload | null;
      try {
        source = await runtime.recordings.download({
          tenantId: call.tenantId,
          sourceRef: call.recordingSourceRef,
        });
      } catch {
        throw new TelephonyIntegrationError(
          "TELEPHONYINTEGRATION_RECORDING_UNAVAILABLE",
          "The call recording is not available from the provider.",
          { field: "recording", reason: "recording-download-failed" },
        );
      }
      if (source === null) {
        throw new TelephonyIntegrationError(
          "TELEPHONYINTEGRATION_RECORDING_UNAVAILABLE",
          "The call recording is not available from the provider.",
          { field: "recording", reason: "recording-not-found" },
        );
      }
      const filename = sanitizeRecordingFilename(
        source.filename,
        call.sourceCode ?? call.providerCallId,
      );
      let uploaded: TelephonyAttachmentUploadResult;
      try {
        uploaded = await runtime.attachments.upload(
          filesActorFor(normalizedActor, TELEPHONY_LINK_PERMISSION),
          {
            ownerCallId: call.id,
            filename,
            content: source.bytes,
            fileType: "ФайлРазговора",
            sourceKey: `telephony:${call.tenantId}:${call.providerCallId}:recording`,
            uuid: call.sourceUuid,
          },
        );
      } catch (error) {
        throw new TelephonyIntegrationError(
          "TELEPHONYINTEGRATION_ATTACHMENT_REJECTED",
          "The recording attachment was rejected.",
          { field: "recording", reason: "attachment-rejected", cause: error },
        );
      }
      const at = nowTimestamp(runtime);
      const next = createTelephoneCall({
        id: call.id,
        tenantId: call.tenantId,
        providerCallId: call.providerCallId,
        sourceCode: call.sourceCode,
        sourceUuid: call.sourceUuid,
        direction: call.direction,
        clientId: call.clientId,
        clientContactId: call.clientContactId,
        clientPresentation: call.clientPresentation,
        employeeId: call.employeeId,
        phoneFrom: call.phoneFrom,
        phoneTo: call.phoneTo,
        contactPhone: call.contactPhone,
        startedAt: call.startedAt,
        endedAt: call.endedAt,
        durationSeconds: call.durationSeconds,
        recordingAttachmentId: uploaded.attachmentId,
        recordingFilename: filename,
        recordingSourceRef: call.recordingSourceRef,
        comment: call.comment,
        spam: call.spam,
        linkedTaskId: call.linkedTaskId,
        version: call.version + 1n,
        isDeleted: false,
        deletedAt: null,
        deletedBy: null,
        createdAt: call.createdAt,
        updatedAt: at,
      });
      const history = historyEntry(runtime, {
        call: next,
        operation: "recording-attached",
        actorId: normalizedActor.id,
        at,
        before: call,
        relatedTaskId: call.linkedTaskId,
      });
      await commitCall(runtime, {
        record: next,
        expectedVersion: call.version,
        history,
        processedUpdate: null,
      });
      return Object.freeze({
        callId: next.id,
        attachmentId: uploaded.attachmentId,
        created: uploaded.created,
        callVersion: next.version,
      });
    },
    download: async (
      actor: unknown,
      input: DownloadRecordingInput,
    ): Promise<
      TelephonyAttachmentDownload & {
        readonly callId: string;
        readonly attachmentId: string;
      }
    > => {
      const normalizedActor = requireTelephonyActor(actor, "read");
      // START_BLOCK_AUTHORIZE_RECORDING
      logMarker(runtime.logger, "info", TELEPHONY_LOG_MARKERS.authorizeRecording);
      const record = requirementRecord(input, "input");
      assertAllowedKeys(record, ["callId", "attachmentId"], "input");
      const requestedAttachmentId = optionalIdentifier(
        record["attachmentId"],
        "input.attachmentId",
      );
      const call = await loadCallForActor(normalizedActor, record["callId"]);
      if (call.isDeleted) {
        failNotFound();
      }
      if (call.recordingAttachmentId === null) {
        throw new TelephonyIntegrationError(
          "TELEPHONYINTEGRATION_RECORDING_UNAVAILABLE",
          "The call recording is not available from the provider.",
          { field: "recording", reason: "recording-not-attached" },
        );
      }
      if (
        requestedAttachmentId !== null &&
        requestedAttachmentId !== call.recordingAttachmentId
      ) {
        failPolicy("attachmentId", "recording-attachment-mismatch");
      }
      await assertRecordingTaskAccess(normalizedActor, call);
      // END_BLOCK_AUTHORIZE_RECORDING
      logMarker(runtime.logger, "info", TELEPHONY_LOG_MARKERS.downloadRecording);
      let download: TelephonyAttachmentDownload;
      try {
        download = await runtime.attachments.download(
          filesActorFor(normalizedActor, TELEPHONY_READ_PERMISSION),
          call.recordingAttachmentId,
        );
      } catch (error) {
        throw new TelephonyIntegrationError(
          "TELEPHONYINTEGRATION_POLICY_VIOLATION",
          "The telephony policy denies the operation.",
          { field: "recording", reason: "recording-access-denied", cause: error },
        );
      }
      return Object.freeze({
        ...download,
        callId: call.id,
        attachmentId: call.recordingAttachmentId,
      });
    },
    get: async (
      actor: unknown,
      callId: string,
    ): Promise<{
      readonly callId: string;
      readonly attachmentId: string;
      readonly filename: string | null;
    } | null> => {
      const normalizedActor = requireTelephonyActor(actor, "read");
      const call = await loadCallForActor(normalizedActor, callId);
      if (call.isDeleted || call.recordingAttachmentId === null) return null;
      return Object.freeze({
        callId: call.id,
        attachmentId: call.recordingAttachmentId,
        filename: call.recordingFilename,
      });
    },
  });
}

// ---------------------------------------------------------------------------
// Composition root
// ---------------------------------------------------------------------------

export interface TelephonyIntegration {
  readonly ingest: CallIngestService;
  readonly calls: CallService;
  readonly links: CallLinkService;
  readonly recordings: RecordingService;
  readonly deduplicator: CallDeduplicator;
}

export interface CreateTelephonyIntegrationOptions {
  readonly calls: CallRepository;
  readonly clients: TelephonyClientLookupPort;
  readonly employees: TelephonyEmployeeLookupPort;
  readonly taskLinks: ConsultationTaskLinkPort;
  readonly attachments: TelephonyAttachmentPort;
  readonly provider: TelephonyProviderPort;
  readonly cdr: CdrParserPort;
  readonly recordings: RecordingSourcePort;
  readonly clock: Clock;
  readonly ids: IdGenerator;
  readonly logger?: TelephonyLogger;
  readonly limits?: Partial<TelephonyLimits>;
  readonly phoneSuffixDigits?: number;
}

function requirePortMethods(
  value: unknown,
  field: string,
  methods: readonly string[],
): void {
  if (value === null || typeof value !== "object") {
    failInvalid(field, "must be an object.");
  }
  const record = value as Record<string, unknown>;
  for (const method of methods) {
    if (typeof record[method] !== "function") {
      failInvalid(`${field}.${method}`, "must be a function.");
    }
  }
}

function resolveLimits(limits: Partial<TelephonyLimits> | undefined): TelephonyLimits {
  if (limits === undefined) return DEFAULT_TELEPHONY_LIMITS;
  if (limits === null || typeof limits !== "object") {
    failInvalid("limits", "must be an object.");
  }
  const maxEventsPerPoll = resolveLimit(
    limits.maxEventsPerPoll,
    DEFAULT_TELEPHONY_LIMITS.maxEventsPerPoll,
    "limits.maxEventsPerPoll",
  );
  const maxCdrLines = resolveLimit(
    limits.maxCdrLines,
    DEFAULT_TELEPHONY_LIMITS.maxCdrLines,
    "limits.maxCdrLines",
  );
  return Object.freeze({ maxEventsPerPoll, maxCdrLines });
}

function resolveSuffixDigits(value: number | undefined): number {
  if (value === undefined) return DEFAULT_PHONE_SUFFIX_DIGITS;
  if (
    !Number.isInteger(value) ||
    value < 1 ||
    value > MAX_PHONE_DIGITS
  ) {
    failInvalid("phoneSuffixDigits", "must be an integer between 1 and 15.");
  }
  return value;
}

// START_CONTRACT: createTelephonyIntegration
// INPUTS: Injected repositories, M-010/M-011 lookup, M-022 task-link, M-044 attachment, recording
//         source, provider, CDR parser, clock, id generator and logger.
// OUTPUTS: Frozen ingest, call, link, recording and de-duplication services.
// ERRORS: TELEPHONYINTEGRATION_INVALID_INPUT for a malformed or incomplete injected port.
// END_CONTRACT: createTelephonyIntegration
export function createTelephonyIntegration(
  options: CreateTelephonyIntegrationOptions,
): TelephonyIntegration {
  if (options === null || typeof options !== "object") {
    failInvalid("options", "must be an object.");
  }
  requirePortMethods(options.calls, "calls", [
    "findById",
    "findByProviderCallId",
    "listByTenant",
    "listByClient",
    "commit",
    "hasProcessedUpdate",
    "recordProcessedUpdate",
    "listHistory",
  ]);
  requirePortMethods(options.clients, "clients", ["resolveByPhone"]);
  requirePortMethods(options.employees, "employees", ["resolveByPhone"]);
  requirePortMethods(options.taskLinks, "taskLinks", [
    "load",
    "findCallLinkOwners",
    "linkCall",
    "unlinkCall",
  ]);
  requirePortMethods(options.attachments, "attachments", [
    "upload",
    "download",
  ]);
  requirePortMethods(options.provider, "provider", [
    "fetchCallEvents",
    "parseWebhook",
  ]);
  requirePortMethods(options.cdr, "cdr", ["parse"]);
  requirePortMethods(options.recordings, "recordings", ["download"]);
  if (
    options.clock === null ||
    typeof options.clock !== "object" ||
    typeof options.clock.now !== "function"
  ) {
    failInvalid("clock", "must provide a now() function.");
  }
  if (typeof options.ids !== "function") {
    failInvalid("ids", "must be a function.");
  }
  const runtime: TelephonyRuntime = Object.freeze({
    calls: options.calls,
    clients: options.clients,
    employees: options.employees,
    taskLinks: options.taskLinks,
    attachments: options.attachments,
    provider: options.provider,
    cdr: options.cdr,
    recordings: options.recordings,
    clock: options.clock,
    ids: options.ids,
    logger: options.logger ?? NOOP_TELEPHONY_LOGGER,
    limits: resolveLimits(options.limits),
    suffixDigits: resolveSuffixDigits(options.phoneSuffixDigits),
  });
  const deduplicator = createCallDeduplicator(runtime.calls, runtime.logger);
  return Object.freeze({
    ingest: createCallIngestService(runtime, deduplicator),
    calls: createCallService(runtime),
    links: createCallLinkService(runtime),
    recordings: createRecordingService(runtime),
    deduplicator,
  });
}

const NOOP_TELEPHONY_LOGGER: TelephonyLogger = Object.freeze({
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
});

// ---------------------------------------------------------------------------
// In-memory adapters (deterministic tests and local composition)
// ---------------------------------------------------------------------------

export interface InMemoryCallRepository extends CallRepository {
  readonly snapshot: () => {
    readonly calls: readonly TelephoneCall[];
    readonly history: readonly CallHistoryEntry[];
    readonly processedUpdates: readonly string[];
  };
}

export interface InMemoryCallRepositoryOptions {
  readonly calls?: readonly unknown[];
  readonly processedUpdates?: readonly CallUpdateLedgerEntry[];
}

export function createInMemoryCallRepository(
  seed: InMemoryCallRepositoryOptions = {},
): InMemoryCallRepository {
  const records = new Map<string, TelephoneCall>();
  const byProvider = new Map<string, string>();
  const processed = new Set<string>();
  const histories = new Map<string, CallHistoryEntry[]>();
  const historyIds = new Set<string>();
  const recordKey = (tenantId: string, callId: string): string =>
    `${tenantId}\u0000${callId}`;
  for (const raw of seed.calls ?? []) {
    const call = createTelephoneCall(raw);
    records.set(recordKey(call.tenantId, call.id), call);
    byProvider.set(recordKey(call.tenantId, call.providerCallId), call.id);
  }
  for (const entry of seed.processedUpdates ?? []) {
    processed.add(updateKey(entry.tenantId, entry.updateId));
  }
  return Object.freeze({
    findById: async (tenantId: string, callId: string) =>
      records.get(recordKey(tenantId, callId)) ?? null,
    findByProviderCallId: async (tenantId: string, providerCallId: string) => {
      const id = byProvider.get(recordKey(tenantId, providerCallId));
      return id === undefined ? null : records.get(recordKey(tenantId, id)) ?? null;
    },
    listByTenant: async (tenantId: string) =>
      Object.freeze(
        [...records.values()]
          .filter((call) => call.tenantId === tenantId)
          .sort((left, right) => left.id.localeCompare(right.id)),
      ),
    listByClient: async (tenantId: string, clientId: string) =>
      Object.freeze(
        [...records.values()]
          .filter(
            (call) => call.tenantId === tenantId && call.clientId === clientId,
          )
          .sort((left, right) => left.id.localeCompare(right.id)),
      ),
    commit: async (change: CallCommit): Promise<CallCommitResult> => {
      const record = createTelephoneCall(change.record);
      const key = recordKey(record.tenantId, record.id);
      if (
        change.processedUpdate !== null &&
        processed.has(
          updateKey(change.processedUpdate.tenantId, change.processedUpdate.updateId),
        )
      ) {
        const existing = records.get(key);
        if (existing === undefined) failNotFound();
        return Object.freeze({
          applied: false,
          record: existing,
          duplicateUpdate: true,
        });
      }
      const existing = records.get(key);
      if (change.expectedVersion === null) {
        if (existing !== undefined) {
          failDuplicateCall();
        }
        if (
          byProvider.has(recordKey(record.tenantId, record.providerCallId))
        ) {
          failDuplicateCall();
        }
        records.set(key, record);
        byProvider.set(recordKey(record.tenantId, record.providerCallId), record.id);
      } else {
        if (existing === undefined) {
          failNotFound();
        }
        if (existing.version !== change.expectedVersion) {
          failVersionConflict();
        }
        const providerOwner = byProvider.get(
          recordKey(record.tenantId, record.providerCallId),
        );
        if (providerOwner !== undefined && providerOwner !== record.id) {
          failDuplicateCall();
        }
        records.set(key, record);
        byProvider.set(recordKey(record.tenantId, record.providerCallId), record.id);
      }
      if (historyIds.has(change.history.id)) {
        failInvalid("history.id", "must be unique.");
      }
      historyIds.add(change.history.id);
      const list = histories.get(recordKey(record.tenantId, record.id)) ?? [];
      list.push(change.history);
      histories.set(recordKey(record.tenantId, record.id), list);
      if (change.processedUpdate !== null) {
        processed.add(
          updateKey(
            change.processedUpdate.tenantId,
            change.processedUpdate.updateId,
          ),
        );
      }
      return Object.freeze({
        applied: true,
        record,
        duplicateUpdate: false,
      });
    },
    hasProcessedUpdate: async (tenantId: string, updateId: string) =>
      processed.has(updateKey(tenantId, updateId)),
    recordProcessedUpdate: async (entry: CallUpdateLedgerEntry) => {
      const key = updateKey(entry.tenantId, entry.updateId);
      if (processed.has(key)) return false;
      processed.add(key);
      return true;
    },
    listHistory: async (tenantId: string, callId: string) =>
      Object.freeze([
        ...(histories.get(recordKey(tenantId, callId)) ?? []),
      ]),
    snapshot: () =>
      Object.freeze({
        calls: Object.freeze([...records.values()]),
        history: Object.freeze([...histories.values()].flat()),
        processedUpdates: Object.freeze([...processed]),
      }),
  });
}

export interface InMemoryTelephonyProvider extends TelephonyProviderPort {
  readonly push: (events: readonly unknown[]) => void;
  readonly failNext: (code: TelephonyProviderErrorCode) => void;
  readonly pending: () => number;
}

export interface InMemoryTelephonyProviderOptions {
  readonly events?: readonly unknown[];
  readonly mode?: "polling" | "webhook";
}

export function createInMemoryTelephonyProvider(
  seed: InMemoryTelephonyProviderOptions = {},
): InMemoryTelephonyProvider {
  const events: unknown[] = [...(seed.events ?? [])];
  const mode = seed.mode ?? "polling";
  let pendingFailure: TelephonyProviderErrorCode | null = null;
  return Object.freeze({
    mode,
    fetchCallEvents: async (input: {
      readonly tenantId: string;
      readonly cursor: string | null;
      readonly limit: number;
    }): Promise<TelephonyEventBatch> => {
      if (pendingFailure !== null) {
        const code = pendingFailure;
        pendingFailure = null;
        throw new TelephonyProviderError(code);
      }
      const offset =
        input.cursor === null || input.cursor === ""
          ? 0
          : Number.parseInt(input.cursor, 10);
      const start = Number.isFinite(offset) && offset > 0 ? offset : 0;
      const batch = events.slice(start, start + input.limit);
      const next = start + batch.length;
      return Object.freeze({
        events: Object.freeze([...batch]),
        nextCursor: next >= events.length ? null : String(next),
      });
    },
    parseWebhook: async (input: {
      readonly tenantId: string;
      readonly payload: unknown;
      readonly headers: Readonly<Record<string, string>> | null;
    }): Promise<readonly unknown[]> => {
      if (pendingFailure !== null) {
        const code = pendingFailure;
        pendingFailure = null;
        throw new TelephonyProviderError(code);
      }
      if (Array.isArray(input.payload)) {
        return Object.freeze([...input.payload]);
      }
      if (
        input.payload !== null &&
        typeof input.payload === "object" &&
        Array.isArray((input.payload as Record<string, unknown>)["events"])
      ) {
        return Object.freeze([
          ...((input.payload as Record<string, unknown>)["events"] as unknown[]),
        ]);
      }
      throw new TelephonyProviderError("PROVIDER_BAD_RESPONSE");
    },
    push: (next: readonly unknown[]) => {
      events.push(...next);
    },
    failNext: (code: TelephonyProviderErrorCode) => {
      if (!PROVIDER_ERROR_CODE_SET.has(code)) {
        failInvalid("code", "must be a bounded provider code.");
      }
      pendingFailure = code;
    },
    pending: () => events.length,
  });
}

export interface InMemoryCdrParserOptions {
  readonly handler?: (input: {
    readonly tenantId: string;
    readonly line: string;
    readonly lineNumber: number;
  }) => unknown | null;
}

/**
 * Deterministic CDR fake. The default format is a pipe-separated provider line:
 * providerCallId|updateId|kind|direction|from|to|startUnix|endUnix|duration|recordingRef|comment
 */
export function createInMemoryCdrParser(
  options: InMemoryCdrParserOptions = {},
): CdrParserPort {
  return Object.freeze({
    parse: async (input: {
      readonly tenantId: string;
      readonly line: string;
      readonly lineNumber: number;
    }): Promise<unknown | null> => {
      if (options.handler !== undefined) {
        return options.handler(input);
      }
      const parts = input.line.split("|");
      if (parts.length < 7) return null;
      const [
        providerCallId,
        updateId,
        kind,
        direction,
        fromNumber,
        toNumber,
        startedAtUnixSeconds,
        endedAtUnixSeconds,
        durationSeconds,
        recordingSourceRef,
        comment,
      ] = parts;
      return Object.freeze({
        providerCallId,
        updateId,
        kind,
        direction,
        fromNumber,
        toNumber,
        startedAtUnixSeconds: emptyToNull(startedAtUnixSeconds),
        endedAtUnixSeconds: emptyToNull(endedAtUnixSeconds),
        durationSeconds: emptyToNull(durationSeconds),
        recordingSourceRef: emptyToNull(recordingSourceRef),
        comment: emptyToNull(comment),
      });
    },
  });
}

function emptyToNull(value: string | undefined): string | null {
  if (value === undefined || value.trim() === "") return null;
  return value;
}

export interface InMemoryClientLookupEntry {
  readonly phone: string;
  readonly match: TelephonyClientMatch;
}

export function createInMemoryTelephonyClientLookup(
  entries: readonly InMemoryClientLookupEntry[],
): TelephonyClientLookupPort {
  const normalized = entries.map((entry) =>
    Object.freeze({
      phone: normalizePhoneNumber(entry.phone),
      match: Object.freeze({
        counterpartyId: entry.match.counterpartyId,
        counterpartyPresentation: entry.match.counterpartyPresentation,
        clientEmployeeId: entry.match.clientEmployeeId,
        contactId: entry.match.contactId,
      }),
    }),
  );
  return Object.freeze({
    resolveByPhone: async (input: {
      readonly tenantId: string;
      readonly phone: string;
      readonly phoneSuffix: string;
      readonly suffixDigits: number;
    }): Promise<TelephonyClientMatch | null> => {
      const phone = normalizePhoneNumber(input.phone);
      const exact = normalized.find((entry) => entry.phone === phone);
      if (exact !== undefined) return exact.match;
      const suffix = phoneMatchSuffix(phone, input.suffixDigits);
      const bySuffix = normalized.find((entry) =>
        entry.phone.endsWith(suffix),
      );
      return bySuffix?.match ?? null;
    },
  });
}

export interface InMemoryEmployeeLookupEntry {
  readonly phone: string;
  readonly employeeId: string;
  readonly displayName?: string | null;
}

export function createInMemoryTelephonyEmployeeLookup(
  entries: readonly InMemoryEmployeeLookupEntry[],
): TelephonyEmployeeLookupPort {
  const byPhone = new Map<string, TelephonyEmployeeReference>();
  for (const entry of entries) {
    byPhone.set(
      normalizePhoneNumber(entry.phone),
      Object.freeze({
        employeeId: entry.employeeId,
        displayName: entry.displayName ?? null,
      }),
    );
  }
  return Object.freeze({
    resolveByPhone: async (input: {
      readonly tenantId: string;
      readonly phone: string;
    }): Promise<TelephonyEmployeeReference | null> =>
      byPhone.get(normalizePhoneNumber(input.phone)) ?? null,
  });
}

export interface InMemoryConsultationTask {
  readonly taskId: string;
  readonly tenantId: string;
  readonly clientId: string;
  readonly type: string | null;
  readonly consultationType: string | null;
  readonly version: bigint;
  readonly callLinks: readonly ConsultationTaskCallLink[];
  readonly isDeleted: boolean;
}

export interface InMemoryConsultationTaskSeed {
  readonly taskId: string;
  readonly tenantId: string;
  readonly clientId: string;
  readonly type?: string | null;
  readonly consultationType?: string | null;
  readonly version?: bigint | number | string;
  readonly callLinks?: readonly {
    readonly callId: string;
    readonly clientEmployeeId?: string | null;
    readonly startedAt?: UtcTimestamp | null;
    readonly endedAt?: UtcTimestamp | null;
    readonly durationMinutes?: bigint | number | string;
  }[];
  readonly isDeleted?: boolean;
}

export interface InMemoryConsultationTaskLinkOptions {
  readonly tasks?: readonly InMemoryConsultationTaskSeed[];
  /** Actor/task access check mirroring the task module's authorization; default allows internal. */
  readonly access?: (
    actor: TelephonyActor,
    task: Readonly<{
      taskId: string;
      tenantId: string;
      clientId: string;
    }>,
  ) => boolean;
}

export interface InMemoryConsultationTaskLinkPort
  extends ConsultationTaskLinkPort {
  readonly snapshot: () => readonly InMemoryConsultationTask[];
}

interface MutableTask {
  taskId: string;
  tenantId: string;
  clientId: string;
  type: string | null;
  consultationType: string | null;
  version: bigint;
  callLinks: ConsultationTaskCallLink[];
  isDeleted: boolean;
}

export function createInMemoryConsultationTaskLinkPort(
  options: InMemoryConsultationTaskLinkOptions = {},
): InMemoryConsultationTaskLinkPort {
  const tasks = new Map<string, MutableTask>();
  for (const seed of options.tasks ?? []) {
    tasks.set(seed.taskId, {
      taskId: requireIdentifier(seed.taskId, "task.taskId"),
      tenantId: requireIdentifier(seed.tenantId, "task.tenantId"),
      clientId: requireIdentifier(seed.clientId, "task.clientId"),
      type: seed.type ?? "Консультация",
      consultationType: seed.consultationType ?? "Звонок",
      version: seed.version === undefined ? 1n : requireVersion(seed.version, "task.version"),
      callLinks: (seed.callLinks ?? []).map((link) =>
        Object.freeze({
          callId: requireIdentifier(link.callId, "task.callLinks.callId"),
          clientEmployeeId: link.clientEmployeeId ?? null,
          startedAt: link.startedAt ?? null,
          endedAt: link.endedAt ?? null,
          durationMinutes: requireDurationSeconds(
            link.durationMinutes ?? 0n,
            "task.callLinks.durationMinutes",
          ),
        }),
      ),
      isDeleted: seed.isDeleted ?? false,
    });
  }
  const access =
    options.access ??
    ((actor: TelephonyActor): boolean => actor.kind !== "client");
  const requireTask = (actor: TelephonyActor, taskId: string): MutableTask => {
    const task = tasks.get(taskId);
    if (task === undefined || task.tenantId !== actor.tenantId) {
      throw new ConsultationTaskLinkPortError("TASK_NOT_FOUND");
    }
    if (!access(actor, task)) {
      throw new ConsultationTaskLinkPortError("TASK_ACCESS_DENIED");
    }
    return task;
  };
  return Object.freeze({
    load: async (actor: TelephonyActor, taskId: string) => {
      const task = tasks.get(taskId);
      if (task === undefined || task.tenantId !== actor.tenantId) return null;
      if (!access(actor, task)) {
        throw new ConsultationTaskLinkPortError("TASK_ACCESS_DENIED");
      }
      return Object.freeze({
        taskId: task.taskId,
        tenantId: task.tenantId,
        clientId: task.clientId,
        type: task.type,
        consultationType: task.consultationType,
        version: task.version,
        callLinks: Object.freeze([...task.callLinks]),
        isDeleted: task.isDeleted,
      });
    },
    findCallLinkOwners: async (input: {
      readonly tenantId: string;
      readonly excludeTaskId: string | null;
      readonly callIds: readonly string[];
    }) => {
      const wanted = new Set(input.callIds);
      const owners: { taskId: string; callId: string }[] = [];
      for (const task of tasks.values()) {
        if (
          task.tenantId !== input.tenantId ||
          task.taskId === input.excludeTaskId
        ) {
          continue;
        }
        for (const link of task.callLinks) {
          if (wanted.has(link.callId)) {
            owners.push(
              Object.freeze({ taskId: task.taskId, callId: link.callId }),
            );
          }
        }
      }
      return Object.freeze(owners);
    },
    linkCall: async (request: ConsultationTaskLinkRequest) => {
      const task = requireTask(request.actor, request.taskId);
      if (task.isDeleted) {
        throw new ConsultationTaskLinkPortError("TASK_NOT_FOUND");
      }
      if (task.version !== request.expectedVersion) {
        throw new ConsultationTaskLinkPortError("TASK_VERSION_CONFLICT");
      }
      if (
        task.type !== "Консультация" ||
        task.consultationType !== "Звонок"
      ) {
        throw new ConsultationTaskLinkPortError("TASK_INELIGIBLE");
      }
      for (const other of tasks.values()) {
        if (
          other.taskId !== task.taskId &&
          other.tenantId === task.tenantId &&
          other.callLinks.some(
            (link) => link.callId === request.callLink.callId,
          )
        ) {
          throw new ConsultationTaskLinkPortError("DUPLICATE_CALL_LINK");
        }
      }
      if (!task.callLinks.some((link) => link.callId === request.callLink.callId)) {
        task.callLinks.push(Object.freeze({ ...request.callLink }));
        task.version += 1n;
      }
      return Object.freeze({ taskId: task.taskId, version: task.version });
    },
    unlinkCall: async (request: ConsultationTaskUnlinkRequest) => {
      const task = requireTask(request.actor, request.taskId);
      if (task.version !== request.expectedVersion) {
        throw new ConsultationTaskLinkPortError("TASK_VERSION_CONFLICT");
      }
      const index = task.callLinks.findIndex(
        (link) => link.callId === request.callId,
      );
      if (index >= 0) {
        task.callLinks.splice(index, 1);
        task.version += 1n;
      }
      return Object.freeze({ taskId: task.taskId, version: task.version });
    },
    snapshot: (): readonly InMemoryConsultationTask[] =>
      Object.freeze(
        [...tasks.values()].map((task) =>
          Object.freeze({
            taskId: task.taskId,
            tenantId: task.tenantId,
            clientId: task.clientId,
            type: task.type,
            consultationType: task.consultationType,
            version: task.version,
            callLinks: Object.freeze([...task.callLinks]),
            isDeleted: task.isDeleted,
          }),
        ),
      ),
  });
}

export interface InMemoryTelephonyAttachmentsOptions {
  readonly attachments?: readonly {
    readonly attachmentId: string;
    readonly ownerCallId: string;
    readonly filename: string;
    readonly bytes: Uint8Array;
    readonly contentType?: string;
  }[];
}

export interface InMemoryTelephonyAttachment extends TelephonyAttachmentPort {
  readonly snapshot: () => readonly {
    readonly attachmentId: string;
    readonly ownerCallId: string;
    readonly filename: string;
    readonly bytes: Uint8Array;
  }[];
}

function checksumOf(bytes: Uint8Array): string {
  let hash = 0x811c9dc5;
  for (const byte of bytes) {
    hash ^= byte;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0").repeat(8);
}

export function createInMemoryTelephonyAttachmentPort(
  seed: InMemoryTelephonyAttachmentsOptions = {},
): InMemoryTelephonyAttachment {
  interface StoredAttachment {
    readonly attachmentId: string;
    readonly ownerCallId: string;
    readonly filename: string;
    readonly bytes: Uint8Array;
    readonly contentType: string;
  }
  const attachments = new Map<string, StoredAttachment>();
  const bySourceKey = new Map<string, string>();
  let counter = 0;
  for (const entry of seed.attachments ?? []) {
    attachments.set(entry.attachmentId, {
      attachmentId: entry.attachmentId,
      ownerCallId: entry.ownerCallId,
      filename: entry.filename,
      bytes: entry.bytes,
      contentType: entry.contentType ?? "audio/mpeg",
    });
  }
  return Object.freeze({
    upload: async (
      actor: TelephonyFilesActor,
      input: TelephonyAttachmentUploadInput,
    ): Promise<TelephonyAttachmentUploadResult> => {
      if (actor.kind !== "internal" || !actor.permissions.includes("task:update")) {
        throw new Error("attachment write denied");
      }
      if (!(input.content instanceof Uint8Array)) {
        throw new Error("attachment content must be bytes");
      }
      const existing = bySourceKey.get(input.sourceKey);
      if (existing !== undefined) {
        return Object.freeze({ attachmentId: existing, created: false });
      }
      counter += 1;
      const attachmentId = `attachment-${counter}`;
      attachments.set(attachmentId, {
        attachmentId,
        ownerCallId: input.ownerCallId,
        filename: input.filename,
        bytes: input.content,
        contentType: "audio/mpeg",
      });
      bySourceKey.set(input.sourceKey, attachmentId);
      return Object.freeze({ attachmentId, created: true });
    },
    download: async (
      actor: TelephonyFilesActor,
      attachmentId: string,
    ): Promise<TelephonyAttachmentDownload> => {
      if (actor.kind !== "internal" || !actor.permissions.includes("task:read")) {
        throw new Error("attachment read denied");
      }
      const stored = attachments.get(attachmentId);
      if (stored === undefined) {
        throw new Error("attachment not found");
      }
      return Object.freeze({
        bytes: stored.bytes,
        filename: stored.filename,
        contentType: stored.contentType,
        sizeBytes: stored.bytes.byteLength,
        checksumSha256: checksumOf(stored.bytes),
      });
    },
    snapshot: () =>
      Object.freeze(
        [...attachments.values()].map((stored) =>
          Object.freeze({
            attachmentId: stored.attachmentId,
            ownerCallId: stored.ownerCallId,
            filename: stored.filename,
            bytes: stored.bytes,
          }),
        ),
      ),
  });
}

export interface InMemoryRecordingFile {
  readonly sourceRef: string;
  readonly bytes: Uint8Array;
  readonly filename?: string | null;
  readonly contentType?: string | null;
}

export function createInMemoryRecordingSource(
  files: readonly InMemoryRecordingFile[],
): RecordingSourcePort {
  const byRef = new Map<string, RecordingSourceDownload>();
  for (const file of files) {
    byRef.set(
      file.sourceRef,
      Object.freeze({
        bytes: file.bytes,
        filename: file.filename ?? null,
        contentType: file.contentType ?? null,
      }),
    );
  }
  return Object.freeze({
    download: async (input: {
      readonly tenantId: string;
      readonly sourceRef: string;
    }): Promise<RecordingSourceDownload | null> =>
      byRef.get(input.sourceRef) ?? null,
  });
}

export interface CapturingTelephonyLogger {
  readonly logger: TelephonyLogger;
  readonly entries: readonly string[];
}

export function createCapturingTelephonyLogger(): CapturingTelephonyLogger {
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


