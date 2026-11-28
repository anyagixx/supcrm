// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Manage employees, positions, user links, deputies, curators and notification preferences.
// SCOPE: Employee aggregate with dump hierarchy (parentId/isGroup/name), employment status, hire
//        date, whole-minute planned daily load, deputy/curator links, an M-003 actor link kept
//        distinct from the 1C source-user link, an access version for session revocation and soft
//        deletion with inbound-reference and hierarchy flags; curator/deputy resolution with
//        explicit-only fallbacks; effective email/Telegram notification scheduling where the
//        configured window is the PERMITTED DELIVERY WINDOW (legacy РасчитатьДатуВремяОтправки),
//        Telegram staying immediate; async repository ports, transactional multi-entity writes,
//        optimistic versioning, typed errors and in-memory adapters.
// DEPENDS: M-002 Clock/DatabaseLogger/IdGenerator/UtcTimestamp conventions; M-003 canonical
//          13-permission vocabulary, internal role names and numeric access-version revocation,
//          structurally mirrored so the module never imports Node-only identity code; M-005
//          source-user crosswalk (the dump's CatalogRef.Пользователи link is stored opaquely and
//          never used as an actor id); M-010 directory conventions; M-014-owned dictionaries are
//          referenced as opaque identifiers only. No direct PostgreSQL, filesystem or Node-only
//          imports; every persistence, clock, business-time and logging dependency is injected.
// LINKS: docs/modules/M-011.xml; docs/verification/V-M-011.xml; UC-001, UC-011, UC-012, ADR-1.
// END_MODULE_CONTRACT

// START_MODULE_MAP
// EmployeeService -> employee create/read/update/soft-delete/restore, field-level write authority and the login denial hook.
// Employee -> tenant-scoped versioned employee/folder aggregate with manager/deputy/curator links, access version and orphan flags.
// NotificationPreferenceService -> effective per-channel delivery scheduling (permitted delivery window) plus preference updates.
// CuratorResolver -> explicit-only curator resolution, legacy curator relation and trainee-work relationship authorization.
// DeputyResolver -> direct deputy resolution with explicitly marked manager/curator fallbacks.
// EmployeeRepository/NotificationPreferenceRepository -> async PostgreSQL-ready persistence ports.
// WorkforceTransactionManager -> all-or-nothing write unit of work plus read-only repository access.
// createInMemoryWorkforceStore -> deterministic test adapter with commit/rollback snapshots and nested-run detection.
// createInMemoryIdentityUserReferencePort/createInMemoryPositionReferencePort -> injected opaque reference checks.
// createBusinessTimePort -> Intl-backed timezone evaluation behind an injected port.
// END_MODULE_MAP

// START_CHANGE_SUMMARY
// 2026-11-28 | M-011 initial implementation. Dump evidence: Сatalog.Сотрудники is hierarchical
//            (HierarchyFoldersAndItems, CodeLength 9, DescriptionLength 100) with Фамилия/Имя/
//            Отчество (20), НомерТелефона (20), ПочтовыйЯщик -> CatalogRef.ПочтовыеЯщики,
//            Фото -> ValueStorage, Должность -> CatalogRef.Должности, ПользовательИБ ->
//            CatalogRef.Пользователи, Заместитель/Куратор -> CatalogRef.Сотрудники, Стажер,
//            ПлановаяЗагрузкаВДень (decimal digits 2, fraction 0, nonnegative), УволенныйСотрудник,
//            ДатаПринятияНаРаботу (date-only), Телеграмм/Скайп (25), ОповещатьОКомментарияхПоEmail/
//            ПоTelegram, ОповещениеРазВремяНач/Кон and ОповещениеЕжеднВремя (time-only). The object
//            module requires Куратор when Стажер is true; the item form defaults the windows to
//            09:00/18:00 and the digest to 02:00. Catalog.Пользователи and
//            Catalog.ВнешниеПользователи are represented only by opaque references.
// 2026-11-28 | M-011 parity/authority review fixes.
// - HIGH-1 delivery window replaces the inverted quiet-hours model. Legacy
//   ОбщийЗадачи.РасчитатьДатуВремяОтправки(пВремяНач, пВремяКон) builds today's start/end and
//   returns: now when start <= now <= end, the start when now < start, and start + 24h when
//   now > end. ОповещениеРазВремяНач/Кон is therefore the PERMITTED DELIVERY WINDOW. The module now
//   implements exactly that on a circular day (inside -> now, before -> start, after -> next
//   start), merges/normalizes overlapping or touching windows deterministically and exposes
//   nextEligibleAt as an absolute UTC instant (plus local minute/time and dayOffset). Legacy builds
//   both bounds from the current date, so an overnight window degenerates; the brief's day rollover
//   is stricter than legacy and is kept (documented deviation). Minute granularity makes the end
//   minute the first eligible instant of the next start, i.e. end-exclusive at minute resolution
//   (legacy compares timestamps, so only the exact end instant differs).
// - HIGH-1 channels: legacy schedules mail with ДатаОтправки via РаботаСПочтой, but sends Telegram
//   immediately through Telegram_Сервер.ОтправитьСообщениеПользователю without consulting the date.
//   Telegram is therefore modelled as legacy-immediate (no scheduling) while email follows the
//   delivery window; the decision is per channel (scheduling + nextEligibleAt).
// - HIGH-1 absent windows mean "no restriction" (immediate): the dump leaves the time fields unset
//   for accounts without a window and legacy's formula is undefined for unset values, so the
//   brief's stricter rule applies. A union that covers the whole day collapses to "no restriction"
//   because it is behaviourally identical.
// - HIGH-1 daily digest: legacy ОповещениеЕжеднВремя is consumed by ЕжедневныйОтчетПоЗадачам
//   (РАЗНОСТЬДАТ within 0..5 minutes) and is independent of the delivery window. The previously
//   invented "shift the digest out of quiet hours" adjustment is removed; the digest reports the
//   configured minute and whether it falls inside a window (informational only).
// - HIGH-2 plannedDailyLoadMinutes writes now require an internal actor plus canonical payroll:read,
//   like reads. The whole-minute 0..1440 unit is a MIGRATION CONVERSION of the dump's two-digit
//   non-negative ПлановаяЗагрузкаВДень, not a dump-native unit; no dump value is copied verbatim. The
//   payroll gate is applied to EVERY reader and writer, including the employee reading their own
//   card; the legacy item form showed the field to the current employee (line 84), so this is the
//   brief's stricter rule, documented rather than silently relaxed.
// - HIGH-3 field-level write authority: employmentStatus, userRef, sourceUserRef, isTrainee,
//   managerId, deputyId, curatorId, parentId, isGroup, sourceCode and sourceUuid are privileged and
//   require user:manage/administrator. A manager role with an active manager-ancestor relationship
//   may edit non-privileged profile fields of descendants, and an employee may edit their own
//   non-privileged fields (legacy self-edit, item form line 84 excludes the current employee from
//   read-only). plannedDailyLoadMinutes additionally requires payroll:read. Legacy form lines 91-95
//   make Наименование/Код and the left (name) column read-only for the manager role, so a manager
//   patch that touches name/lastName/firstName/middleName denies with reason manager-readonly
//   (the self and administrator paths keep them editable); the dump presentation name is derived
//   from Фамилия/Имя/Отчество whenever those parts change and no explicit name is supplied.
// - MEDIUM-3 read projection: names/displayName/name/phone/mailboxRef/photoRef/telegramAccount/
//   skype/userRef/sourceUserRef are visible only to the employee themself, an administrator or a
//   payroll:read holder; client actors never see them (and never reach the internal directory).
//   The projectEmployee marker is now emitted on every projection.
// - MEDIUM-4 explicit-only fallbacks: resolveCurator still reports a manager substitution for
//   attribution but always sets fallbackApplied, and authorizeTraineeWork never authorizes through
//   a substituted relation - it uses the configured curator only (legacy
//   УправлениеДоступом.ПолучитьДоступныхСотрудниковКуратору allows ANY employee whose configured
//   curator is the actor, not only trainees) or the independently verified manager-ancestor
//   relation, and returns fallbackApplied so callers can see that attribution relied on a fallback.
// - MEDIUM-5 dismissal/identity changes bump a numeric accessVersion (M-003 access-version
//   revocation); assertCanStartSession accepts the live session's accessVersion and denies a stale
//   one. Clearing userRef is refused (a null identity link let the login gate pass as "unlinked").
// - MEDIUM-6 userRef stays the authoritative M-003 actor id consumed by the login gate; the dump's
//   CatalogRef.Пользователи/ВнешниеПользователи link is stored separately as sourceUserRef. They
//   live in different namespaces: userRef is validated by the injected identity port, sourceUserRef
//   is an opaque 1C reference that migration must resolve through the M-005 crosswalk. Never copy a
//   dump user reference into userRef.
// - MEDIUM-8 dump hierarchy preserved: parentId/isGroup/name model HierarchyFoldersAndItems; folder
//   nodes are not employees (no identity, relations, load or session), parent cycles and non-folder
//   parents are rejected, and listEmployees hides folders by default. managerId remains an explicit
//   modelled relation and is NOT dump-derived (the dump has no manager attribute; the chain is
//   derived from subordinate links/roles during migration).
// - MEDIUM-9 uniqueness checks ignore soft-deleted rows, so a returning person can be rehired and a
//   deleted record can be restored (restoreEmployee). Soft deletion flags inbound
//   managerId/curatorId/deputyId references in Employee.orphanedReferences (attribution is kept,
//   authorization already ignores inactive targets) and restore clears the flags. Flagging bumps the
//   inbound row's version inside the same transaction, so clients observing it see the change.
// - LOW-10 reads use WorkforceTransactionManager.read (read-only repositories, no write transaction);
//   InMemoryWorkforceStore.run throws on a nested run instead of deadlocking (single writer: a
//   concurrent run is rejected with reason transaction-busy rather than silently queued).
// - LOW-11 every public operation carries START_CONTRACT, all declared markers are emitted, and
//   cross-tenant access denies as NOT_FOUND so the directory cannot be used as an existence oracle.
// 2026-11-28 | M-011 reviewed-findings remediation.
// - Input ownership: every command/actor/options record must be a plain object whose data is held
//   in own data properties. Inherited/accessor or symbol fields are rejected before validation, so
//   an inherited plannedDailyLoadMinutes cannot bypass the payroll:read gate and inherited actor
//   permissions cannot grant authority. Normalization therefore reads only own property values.
// - Schedule boundary: a scheduled nextEligibleAt is computed from the local evaluation-minute
//   boundary, so it lands exactly on the window start minute (11:59:30.250 -> 12:00:00.000) for the
//   DeliveryWindowResolution and every per-channel resolution; an inside-window delivery still
//   reports the evaluation instant.
// - Folder lifecycle: soft deletion refuses live children; parentId joins the orphan flags and is
//   cleared during restore repair; parent/isGroup consistency is validated on every write, and a
//   folder with live children cannot be flipped to an employee.
// - Marker anchoring: the CuratorResolver BLOCK_RESOLVE_RELATION marker is emitted inside a
//   START/END block pair, and a test proves the declared verification markers name anchored blocks.
// - Deliberately deferred dump fields (documented, never invented): СогласующийОтпуска, ДатаРождения,
//   ВысылатьСсылкуДляТонкогоКлиента, ОповещатьОСвоихКомментариях, ИнтерфейсТаксиПоУмолчанию,
//   ИспользоватьТакси, ИспользованиеОтдельныхОкон, НеТребуетсяЗаполнятьГрафик,
//   ОповещатьОМероприятияхПоTelegram, Партнер; tabular sections ОповещенияОтвественный,
//   ОповещенияИсполнитель, ОповещенияИнициатор, ОповещенияЕжедневные, ЗапретПересечений,
//   ОповещенияRFCОтвественный, ОповещенияRFCИнициатор, Партнерство; predefined employee Гость;
//   binary ValueStorage/photo bytes and the ПочтовыеЯщики address catalog (mailboxRef stays opaque;
//   the raw email address is never stored or logged here).
// END_CHANGE_SUMMARY

import {
  SYSTEM_CLOCK,
  toUtcTimestamp,
} from "../../../data/src/foundation/index";
import type {
  Clock,
  DatabaseLogger,
  IdGenerator,
  UtcTimestamp,
} from "../../../data/src/foundation/index";

// ---------------------------------------------------------------------------
// Typed errors
// ---------------------------------------------------------------------------

export type WorkforceDirectoryErrorCode =
  | "WORKFORCEDIRECTORY_INVALID_INPUT"
  | "WORKFORCEDIRECTORY_POLICY_VIOLATION"
  | "WORKFORCEDIRECTORY_NOT_FOUND"
  | "WORKFORCEDIRECTORY_UNKNOWN_REFERENCE"
  | "WORKFORCEDIRECTORY_VERSION_CONFLICT"
  | "WORKFORCEDIRECTORY_HIERARCHY_CYCLE"
  | "WORKFORCEDIRECTORY_TRANSACTION_FAILED";

export interface WorkforceDirectoryErrorOptions {
  readonly field?: string;
  readonly entity?: string;
  readonly reason?: string;
  readonly expectedVersion?: bigint;
  readonly actualVersion?: bigint;
  /** Expected M-003 access version of the live session, when the denial is a revocation signal. */
  readonly expectedAccessVersion?: number;
  /** Access version currently committed for the employee. */
  readonly actualAccessVersion?: number;
  readonly cause?: unknown;
}

export class WorkforceDirectoryError extends Error {
  readonly code: WorkforceDirectoryErrorCode;
  readonly field: string | undefined;
  readonly entity: string | undefined;
  readonly reason: string | undefined;
  readonly expectedVersion: bigint | undefined;
  readonly actualVersion: bigint | undefined;
  readonly expectedAccessVersion: number | undefined;
  readonly actualAccessVersion: number | undefined;
  override readonly cause: unknown;

  constructor(
    code: WorkforceDirectoryErrorCode,
    message: string,
    options: WorkforceDirectoryErrorOptions = {},
  ) {
    super(message);
    this.name = "WorkforceDirectoryError";
    this.code = code;
    this.field = options.field;
    this.entity = options.entity;
    this.reason = options.reason;
    this.expectedVersion = options.expectedVersion;
    this.actualVersion = options.actualVersion;
    this.expectedAccessVersion = options.expectedAccessVersion;
    this.actualAccessVersion = options.actualAccessVersion;
    this.cause = options.cause;
  }
}

export function isWorkforceDirectoryError(
  value: unknown,
): value is WorkforceDirectoryError {
  return value instanceof WorkforceDirectoryError;
}

// ---------------------------------------------------------------------------
// Canonical M-003 authority vocabulary (structurally mirrored)
// ---------------------------------------------------------------------------

/**
 * Exact canonical M-003 identity permission vocabulary. This module accepts no
 * other permission string: an unknown or ad-hoc value (for example
 * employee:read or personalData:read) fails closed with
 * WORKFORCEDIRECTORY_POLICY_VIOLATION. The vocabulary is mirrored instead of
 * imported because M-003 pulls Node-only credential code into the module graph.
 */
export const WORKFORCE_PERMISSIONS = Object.freeze([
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

export type WorkforcePermission = (typeof WORKFORCE_PERMISSIONS)[number];

const PERMISSION_SET: ReadonlySet<string> = new Set(WORKFORCE_PERMISSIONS);

/** Canonical M-003 role grants, mirrored so no role acquires extra authority. */
const ROLE_PERMISSIONS: Readonly<
  Record<string, readonly WorkforcePermission[]>
> = Object.freeze({
  administrator: WORKFORCE_PERMISSIONS,
  manager: Object.freeze([
    "task:read",
    "task:create",
    "task:update",
    "task:comment",
    "task:assign",
    "project:read",
    "project:update",
    "rate:read",
    "internalComment:read",
  ] as const),
  responsible: Object.freeze([
    "task:read",
    "task:update",
    "task:comment",
  ] as const),
  executor: Object.freeze([
    "task:read",
    "task:update",
    "task:comment",
  ] as const),
  initiator: Object.freeze(["task:read", "task:comment"] as const),
  curator: Object.freeze([
    "task:read",
    "task:update",
    "task:comment",
    "internalComment:read",
  ] as const),
  auditor: Object.freeze([
    "task:read",
    "project:read",
    "payroll:read",
    "rate:read",
    "taxId:read",
    "internalComment:read",
  ] as const),
  viewer: Object.freeze(["task:read", "project:read"] as const),
  client_administrator: Object.freeze([
    "task:read",
    "task:create",
    "task:comment",
    "project:read",
  ] as const),
  client_manager: Object.freeze([
    "task:read",
    "task:create",
    "task:comment",
    "project:read",
  ] as const),
  client_member: Object.freeze([
    "task:read",
    "task:create",
    "task:comment",
    "project:read",
  ] as const),
  client_viewer: Object.freeze(["task:read", "project:read"] as const),
});

export interface WorkforceActor {
  readonly id: string;
  readonly kind: "internal" | "client";
  /** Internal users carry the tenant id; client users carry their own counterparty id. */
  readonly employerId: string;
  readonly roles: readonly string[];
  readonly permissions: readonly string[];
}

// ---------------------------------------------------------------------------
// Aggregates, views and commands
// ---------------------------------------------------------------------------

export const EMPLOYMENT_STATUSES = Object.freeze([
  "active",
  "dismissed",
] as const);

export type EmploymentStatus = (typeof EMPLOYMENT_STATUSES)[number];

export const NOTIFICATION_CHANNELS = Object.freeze([
  "email",
  "telegram",
] as const);

export type NotificationChannel = (typeof NOTIFICATION_CHANNELS)[number];

/**
 * PERMITTED DELIVERY WINDOW (dump ОповещениеРазВремяНач/ОповещениеРазВремяКон), not quiet hours.
 * Both bounds are local minutes of day; startInclusive/endExclusive at minute resolution and
 * startMinute > endMinute describes an overnight window (for example 22:00 -> 08:00).
 */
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

export interface NotificationPreferenceInput {
  readonly commentEmail?: boolean;
  readonly commentTelegram?: boolean;
  readonly deliveryWindows?: readonly DeliveryWindow[];
  readonly dailyDigestMinute?: number | null;
}

export interface NotificationPreference {
  readonly employeeId: string;
  readonly tenantId: string;
  readonly version: bigint;
  readonly commentEmail: boolean;
  readonly commentTelegram: boolean;
  /** Normalized, merged permitted delivery windows; empty means "no restriction". */
  readonly deliveryWindows: readonly DeliveryWindow[];
  readonly dailyDigestMinute: number | null;
  readonly createdAt: UtcTimestamp;
  readonly updatedAt: UtcTimestamp;
  readonly updatedBy: string;
}

export interface NotificationPreferenceView {
  readonly employeeId: string;
  readonly version: bigint;
  readonly commentEmail: boolean;
  readonly commentTelegram: boolean;
  readonly deliveryWindows: readonly DeliveryWindowView[];
  readonly dailyDigestMinute: number | null;
  readonly dailyDigestTime: string | null;
  readonly updatedAt: UtcTimestamp;
  readonly updatedBy: string;
}

export type NotificationChannelUnavailableReason =
  | "enabled"
  | "disabled"
  | "missing-address"
  | "inactive";

/** `delivery-window` channels follow the permitted window; Telegram is legacy-immediate. */
export type NotificationChannelScheduling = "immediate" | "delivery-window";

export type NotificationDeliveryState =
  | "immediate"
  | "scheduled"
  | "suppressed";

export interface NotificationChannelResolution {
  readonly channel: NotificationChannel;
  readonly enabled: boolean;
  readonly addressConfigured: boolean;
  readonly available: boolean;
  readonly reason: NotificationChannelUnavailableReason;
  readonly scheduling: NotificationChannelScheduling;
  readonly deliveryState: NotificationDeliveryState;
  /**
   * Absolute instant at which this channel becomes deliverable, or null when the channel is
   * immediate (Telegram) or unavailable. For a windowed channel it is the evaluation instant when
   * the current local minute is inside the window and the next window start otherwise.
   */
  readonly nextEligibleAt: UtcTimestamp | null;
  readonly nextEligibleTime: string | null;
  /** 0 = the next eligible instant is today, 1 = tomorrow (business timezone). */
  readonly dayOffset: number | null;
}

export interface DeliveryWindowResolution {
  /** Deterministic normalization of the configured windows (overlaps merged). */
  readonly windows: readonly DeliveryWindowView[];
  readonly activeWindow: DeliveryWindowView | null;
  readonly inside: boolean;
  readonly nextEligibleAt: UtcTimestamp;
  readonly nextEligibleMinute: number;
  readonly nextEligibleTime: string;
  readonly dayOffset: number;
}

export interface DailyDigestResolution {
  readonly configuredMinute: number | null;
  readonly effectiveMinute: number | null;
  readonly effectiveTime: string | null;
  /** Informational only: legacy never moves the digest out of the delivery window. */
  readonly withinDeliveryWindow: boolean;
}

export interface EffectiveNotificationSchedule {
  readonly employeeId: string;
  readonly timeZone: string;
  readonly evaluatedAt: UtcTimestamp;
  readonly localDate: string;
  readonly localTime: string;
  readonly minutesOfDay: number;
  readonly employeeActive: boolean;
  readonly channels: readonly NotificationChannel[];
  readonly channelDetails: readonly NotificationChannelResolution[];
  /** Permitted delivery window state for windowed channels (email and future channels). */
  readonly deliveryWindow: DeliveryWindowResolution;
  readonly dailyDigest: DailyDigestResolution;
  /** `immediate` only when every available channel can deliver now; else `scheduled`. */
  readonly deliveryState: NotificationDeliveryState;
  /** Earliest absolute instant across available channels that must wait, else null. */
  readonly nextEligibleAt: UtcTimestamp | null;
  readonly suppressed: boolean;
}

/** Explicitly modelled relationships plus the dump hierarchy parent reference. */
export type EmployeeRelationField =
  | "managerId"
  | "curatorId"
  | "deputyId"
  | "parentId";

const EMPLOYEE_RELATION_FIELDS: readonly EmployeeRelationField[] = Object.freeze([
  "managerId",
  "curatorId",
  "deputyId",
  "parentId",
]);

export interface Employee {
  readonly id: string;
  readonly tenantId: string;
  readonly version: bigint;
  /**
   * Numeric access/revocation version consumed by M-003 session revocation
   * (`StoredIdentitySession.accessVersion`). Incremented whenever employment status, the identity
   * link, the source-user link, the trainee flag or the deletion flag change.
   */
  readonly accessVersion: number;
  /** Dump Code (9 characters); unique per tenant among live rows. */
  readonly sourceCode: string | null;
  readonly sourceUuid: string | null;
  /** Dump Наименование/Description (100); folders require it and items default to the full name. */
  readonly name: string | null;
  readonly lastName: string;
  readonly firstName: string;
  readonly middleName: string | null;
  readonly phone: string | null;
  /** Opaque CatalogRef.ПочтовыеЯщики; the raw email address is never stored here. */
  readonly mailboxRef: string | null;
  /** Opaque ValueStorage object key; binary photo bytes are owned by M-044. */
  readonly photoRef: string | null;
  /** Opaque CatalogRef.Должности, validated by the injected position port. */
  readonly positionRef: string | null;
  /**
   * Authoritative M-003 actor id used by the login gate and every authorization decision. It is
   * NOT a dump value: migration must resolve it through the M-005 actor crosswalk.
   */
  readonly userRef: string | null;
  /**
   * Opaque dump link CatalogRef.Пользователи/ВнешниеПользователи. It never authorizes anything;
   * mapping sourceUserRef -> userRef is the responsibility of the M-005 metadata crosswalk.
   */
  readonly sourceUserRef: string | null;
  /** Explicitly modelled manager chain (NOT dump-derived); only for catalog items. */
  readonly managerId: string | null;
  readonly deputyId: string | null;
  readonly curatorId: string | null;
  readonly isTrainee: boolean;
  /** Dump hierarchy (HierarchyFoldersAndItems): parent catalog node, folder or item group. */
  readonly parentId: string | null;
  /** True for a catalog folder node; folders are not employees and never authorize. */
  readonly isGroup: boolean;
  readonly employmentStatus: EmploymentStatus;
  /** Date-only ISO value (YYYY-MM-DD) matching the dump's DateFractions=Date. */
  readonly hireDate: string | null;
  /**
   * Whole minutes per day, 0..1440. MIGRATION CONVERSION of the dump's two-digit non-negative
   * ПлановаяЗагрузкаВДень (decimal 2, fraction 0); the dump unit is not minutes, so no dump value
   * may be copied verbatim. Payroll-adjacent: read and write require canonical payroll:read.
   */
  readonly plannedDailyLoadMinutes: number | null;
  readonly telegramAccount: string | null;
  readonly skype: string | null;
  /** Relation fields whose target is soft-deleted; authorization ignores such targets. */
  readonly orphanedReferences: readonly EmployeeRelationField[];
  readonly isDeleted: boolean;
  readonly deletedAt: UtcTimestamp | null;
  readonly deletedBy: string | null;
  readonly createdAt: UtcTimestamp;
  readonly updatedAt: UtcTimestamp;
}

type EmployeePrivateField =
  | "lastName"
  | "firstName"
  | "middleName"
  | "phone"
  | "mailboxRef"
  | "photoRef"
  | "telegramAccount"
  | "skype"
  | "plannedDailyLoadMinutes"
  | "name"
  | "userRef"
  | "sourceUserRef";

export interface EmployeeView
  extends Omit<Employee, EmployeePrivateField> {
  readonly displayName?: string;
  readonly name?: string | null;
  readonly lastName?: string;
  readonly firstName?: string;
  readonly middleName?: string | null;
  readonly phone?: string | null;
  readonly mailboxRef?: string | null;
  readonly photoRef?: string | null;
  readonly telegramAccount?: string | null;
  readonly skype?: string | null;
  readonly plannedDailyLoadMinutes?: number | null;
  readonly userRef?: string | null;
  readonly sourceUserRef?: string | null;
  readonly redactedFields: readonly string[];
}

export interface CreateEmployeeInput {
  readonly name?: string | null;
  readonly lastName?: string;
  readonly firstName?: string;
  readonly middleName?: string | null;
  readonly phone?: string | null;
  readonly mailboxRef?: string | null;
  readonly photoRef?: string | null;
  readonly positionRef?: string | null;
  readonly userRef?: string | null;
  readonly sourceUserRef?: string | null;
  readonly managerId?: string | null;
  readonly deputyId?: string | null;
  readonly curatorId?: string | null;
  readonly isTrainee?: boolean;
  readonly parentId?: string | null;
  readonly isGroup?: boolean;
  readonly employmentStatus?: EmploymentStatus;
  readonly hireDate?: string | null;
  readonly plannedDailyLoadMinutes?: number | null;
  readonly telegramAccount?: string | null;
  readonly skype?: string | null;
  readonly sourceCode?: string | null;
  readonly sourceUuid?: string | null;
  readonly notificationPreferences?: NotificationPreferenceInput;
}

export interface UpdateEmployeeInput {
  readonly employeeId: string;
  readonly expectedVersion: bigint;
  readonly name?: string | null;
  readonly lastName?: string;
  readonly firstName?: string;
  readonly middleName?: string | null;
  readonly phone?: string | null;
  readonly mailboxRef?: string | null;
  readonly photoRef?: string | null;
  readonly positionRef?: string | null;
  readonly userRef?: string | null;
  readonly sourceUserRef?: string | null;
  readonly managerId?: string | null;
  readonly deputyId?: string | null;
  readonly curatorId?: string | null;
  readonly isTrainee?: boolean;
  readonly parentId?: string | null;
  readonly isGroup?: boolean;
  readonly employmentStatus?: EmploymentStatus;
  readonly hireDate?: string | null;
  readonly plannedDailyLoadMinutes?: number | null;
  readonly telegramAccount?: string | null;
  readonly skype?: string | null;
  readonly sourceCode?: string | null;
  readonly sourceUuid?: string | null;
}

export interface SoftDeleteEmployeeInput {
  readonly employeeId: string;
  readonly expectedVersion: bigint;
}

export interface RestoreEmployeeInput {
  readonly employeeId: string;
  readonly expectedVersion: bigint;
}

export interface ListEmployeesOptions {
  readonly includeDeleted?: boolean;
  readonly includeDismissed?: boolean;
  /** Catalog folder nodes are hidden by default (they are not employees). */
  readonly includeGroups?: boolean;
}

export interface SessionStartCheckInput {
  readonly tenantId: string;
  readonly employeeId?: string;
  readonly userRef?: string;
  /**
   * Access version recorded on the live session. When supplied and stale, the session is revoked
   * by M-003 semantics and the check denies with reason `access-version`.
   */
  readonly accessVersion?: number;
}

export interface SessionStartDecision {
  readonly employeeId: string | null;
  /** Access version the consumer must persist on the new session for later revocation checks. */
  readonly accessVersion: number | null;
}

export interface UpdateNotificationPreferencesInput {
  readonly employeeId: string;
  readonly expectedVersion: bigint;
  readonly commentEmail?: boolean;
  readonly commentTelegram?: boolean;
  readonly deliveryWindows?: readonly DeliveryWindow[];
  readonly dailyDigestMinute?: number | null;
}

export type CuratorRelation = "explicit" | "manager" | "none";

export interface CuratorResolution {
  readonly employeeId: string;
  readonly curatorId: string | null;
  readonly curatorUserRef: string | null;
  readonly relation: CuratorRelation;
  /** The configured dump Куратор value, whether or not it is still active. */
  readonly configuredCuratorId: string | null;
  /** True when curatorId came from a substitution instead of the configured relation. */
  readonly fallbackApplied: boolean;
}

export type TraineeWorkRelation = "curator" | "manager" | "administrator";

export interface TraineeWorkGrant {
  readonly employeeId: string;
  readonly permission: WorkforcePermission;
  readonly relation: TraineeWorkRelation;
  readonly curatorUserRef: string | null;
  readonly configuredCuratorId: string | null;
  /** True when curator attribution came from a fallback rather than the configured curator. */
  readonly fallbackApplied: boolean;
}

export type DeputyRelation = "direct" | "manager" | "curator" | "none";

export interface DeputyResolution {
  readonly employeeId: string;
  readonly deputyId: string | null;
  readonly deputyUserRef: string | null;
  readonly relation: DeputyRelation;
  readonly configuredDeputyId: string | null;
  /** True when deputyId came from a substitution instead of the configured deputy. */
  readonly fallbackApplied: boolean;
}

// ---------------------------------------------------------------------------
// Injected ports
// ---------------------------------------------------------------------------

/**
 * Driver-neutral employee persistence boundary; a PostgreSQL adapter can implement it later.
 * `findByUserRef` must prefer a live (non-deleted) row when several rows shared the link across a
 * hire/delete/rehire cycle so the login gate never evaluates a deleted predecessor.
 */
export interface EmployeeRepository {
  readonly findById: (id: string) => Promise<Employee | null>;
  readonly findByUserRef: (
    tenantId: string,
    userRef: string,
  ) => Promise<Employee | null>;
  readonly findBySourceCode: (
    tenantId: string,
    sourceCode: string,
  ) => Promise<Employee | null>;
  readonly listByTenant: (tenantId: string) => Promise<readonly Employee[]>;
  readonly insert: (record: Employee) => Promise<void>;
  readonly save: (record: Employee, expectedVersion: bigint) => Promise<void>;
}

export interface NotificationPreferenceRepository {
  readonly findByEmployeeId: (
    employeeId: string,
  ) => Promise<NotificationPreference | null>;
  readonly insert: (record: NotificationPreference) => Promise<void>;
  readonly save: (
    record: NotificationPreference,
    expectedVersion: bigint,
  ) => Promise<void>;
}

export interface WorkforceRepositories {
  readonly employees: EmployeeRepository;
  readonly notificationPreferences: NotificationPreferenceRepository;
}

export interface WorkforceTransaction extends WorkforceRepositories {
  readonly id: string;
}

/** PostgreSQL-ready unit of work; services never hold a pool. */
export interface WorkforceTransactionManager {
  /** Write unit of work: all-or-nothing, optimistic versioning, commit/rollback markers. */
  readonly run: <TResult>(
    operation: (transaction: WorkforceTransaction) => Promise<TResult>,
  ) => Promise<TResult>;
  /**
   * Read-only access. Implementations must not open a write transaction and must not accept
   * mutations; every read operation of this module uses this entry point.
   */
  readonly read: <TResult>(
    operation: (repositories: WorkforceRepositories) => Promise<TResult>,
  ) => Promise<TResult>;
}

/** Validates an opaque identity-user reference; credentials and login data never cross it. */
export interface IdentityUserReferencePort {
  readonly exists: (input: {
    readonly tenantId: string;
    readonly userRef: string;
  }) => Promise<boolean>;
}

export interface PositionReferencePort {
  readonly exists: (input: {
    readonly tenantId: string;
    readonly positionRef: string;
  }) => Promise<boolean>;
}

// START_CONTRACT: createInMemoryIdentityUserReferencePort
// INPUTS: A list of known opaque identity-user references (M-003 actor ids).
// OUTPUTS: A frozen reference port resolving existence per tenant-independent reference.
// ERRORS: WORKFORCEDIRECTORY_INVALID_INPUT for a non-array or blank reference value.
// END_CONTRACT: createInMemoryIdentityUserReferencePort
export function createInMemoryIdentityUserReferencePort(
  userRefs: readonly string[],
): IdentityUserReferencePort {
  const known = requireKnownReferenceList(userRefs, "userRefs");
  return Object.freeze({
    exists: async (input: {
      readonly tenantId: string;
      readonly userRef: string;
    }): Promise<boolean> => known.has(input.userRef),
  });
}

// START_CONTRACT: createInMemoryPositionReferencePort
// INPUTS: A list of known opaque position references (M-014 dictionary ids).
// OUTPUTS: A frozen reference port resolving existence per tenant-independent reference.
// ERRORS: WORKFORCEDIRECTORY_INVALID_INPUT for a non-array or blank reference value.
// END_CONTRACT: createInMemoryPositionReferencePort
export function createInMemoryPositionReferencePort(
  positionRefs: readonly string[],
): PositionReferencePort {
  const known = requireKnownReferenceList(positionRefs, "positionRefs");
  return Object.freeze({
    exists: async (input: {
      readonly tenantId: string;
      readonly positionRef: string;
    }): Promise<boolean> => known.has(input.positionRef),
  });
}

// ---------------------------------------------------------------------------
// Timezone-aware business time (injected port)
// ---------------------------------------------------------------------------

export interface ZonedTimeParts {
  readonly timeZone: string;
  readonly isoDate: string;
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly hour: number;
  readonly minute: number;
  readonly second: number;
  /** 0 = Sunday .. 6 = Saturday. */
  readonly weekday: number;
  readonly minutesOfDay: number;
}

export interface WorkforceBusinessTimePort {
  readonly timeZone: string;
  readonly now: () => Date;
  readonly toZonedTime: (instant: Date) => ZonedTimeParts;
}

export interface CreateBusinessTimePortOptions {
  readonly timeZone: string;
  readonly clock?: Clock;
}

const WEEKDAY_INDEX: Readonly<Record<string, number>> = Object.freeze({
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
});

// START_CONTRACT: createBusinessTimePort
// INPUTS: An IANA time zone and an optional injected clock.
// OUTPUTS: A frozen port returning instants and zoned time parts (ISO date, minute of day, weekday).
// ERRORS: WORKFORCEDIRECTORY_INVALID_INPUT for a blank/oversized zone or an invalid IANA zone.
// END_CONTRACT: createBusinessTimePort
export function createBusinessTimePort(
  options: CreateBusinessTimePortOptions,
): WorkforceBusinessTimePort {
  if (options === null || typeof options !== "object") {
    failInvalid("options", "must be an object.");
  }
  const timeZone = requireBoundedString(options.timeZone, "timeZone", 128);
  let formatter: Intl.DateTimeFormat;
  try {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone,
      calendar: "gregory",
      numberingSystem: "latn",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      weekday: "short",
      hourCycle: "h23",
    });
  } catch {
    failInvalid("timeZone", "must be a valid IANA time zone.");
  }
  const clock = options.clock ?? SYSTEM_CLOCK;
  return Object.freeze({
    timeZone,
    now: (): Date => new Date(toUtcTimestamp(clock.now())),
    toZonedTime: (instant: Date): ZonedTimeParts =>
      zonedTimeParts(formatter, timeZone, instant),
  });
}

function zonedTimeParts(
  formatter: Intl.DateTimeFormat,
  timeZone: string,
  instant: Date,
): ZonedTimeParts {
  const date = requireDate(instant, "instant");
  const parts: Record<string, string> = {};
  for (const part of formatter.formatToParts(date)) {
    if (part.type !== "literal") {
      parts[part.type] = part.value;
    }
  }
  const year = parsePartNumber(parts.year, "year");
  const month = parsePartNumber(parts.month, "month");
  const day = parsePartNumber(parts.day, "day");
  const rawHour = parsePartNumber(parts.hour, "hour");
  const hour = rawHour === 24 ? 0 : rawHour;
  const minute = parsePartNumber(parts.minute, "minute");
  const second = parsePartNumber(parts.second, "second");
  const weekdayValue = parts.weekday;
  if (weekdayValue === undefined) {
    failInvalid("businessTime", "did not return a weekday part.");
  }
  const weekday = WEEKDAY_INDEX[weekdayValue];
  if (weekday === undefined) {
    failInvalid("businessTime", "returned an unknown weekday part.");
  }
  return Object.freeze({
    timeZone,
    isoDate: `${padNumber(year, 4)}-${padNumber(month, 2)}-${padNumber(day, 2)}`,
    year,
    month,
    day,
    hour,
    minute,
    second,
    weekday,
    minutesOfDay: hour * 60 + minute,
  });
}

function parsePartNumber(value: string | undefined, field: string): number {
  if (value === undefined) {
    failInvalid("businessTime", `did not return a ${field} part.`);
  }
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 0) {
    failInvalid("businessTime", `returned an invalid ${field} part.`);
  }
  return parsed;
}

// ---------------------------------------------------------------------------
// Services
// ---------------------------------------------------------------------------

export interface EmployeeService {
  readonly createEmployee: (
    actor: WorkforceActor,
    input: CreateEmployeeInput,
  ) => Promise<EmployeeView>;
  readonly updateEmployee: (
    actor: WorkforceActor,
    input: UpdateEmployeeInput,
  ) => Promise<EmployeeView>;
  readonly getEmployee: (
    actor: WorkforceActor,
    employeeId: string,
  ) => Promise<EmployeeView>;
  readonly listEmployees: (
    actor: WorkforceActor,
    options?: ListEmployeesOptions,
  ) => Promise<readonly EmployeeView[]>;
  readonly softDeleteEmployee: (
    actor: WorkforceActor,
    input: SoftDeleteEmployeeInput,
  ) => Promise<EmployeeView>;
  /** Reverses a soft delete (rehire/restore); requires user:manage. */
  readonly restoreEmployee: (
    actor: WorkforceActor,
    input: RestoreEmployeeInput,
  ) => Promise<EmployeeView>;
  /**
   * Login denial hook for M-003/M-007 composition. A dismissed or soft-deleted linked employee is
   * refused, a stale access version invalidates a live session, and a user without a linked
   * employee is not restricted by this module. It never returns personal data.
   */
  readonly assertCanStartSession: (
    input: SessionStartCheckInput,
  ) => Promise<SessionStartDecision>;
}

export interface NotificationPreferenceService {
  readonly getNotificationPreferences: (
    actor: WorkforceActor,
    employeeId: string,
  ) => Promise<NotificationPreferenceView>;
  readonly updateNotificationPreferences: (
    actor: WorkforceActor,
    input: UpdateNotificationPreferencesInput,
  ) => Promise<NotificationPreferenceView>;
  /** Trusted internal composition entry point used by notification delivery services. */
  readonly resolveEffectiveSchedule: (
    employeeId: string,
    at?: Date,
  ) => Promise<EffectiveNotificationSchedule>;
}

export interface CuratorResolver {
  readonly resolveCurator: (employeeId: string) => Promise<CuratorResolution>;
  /**
   * Relationship check for any employee (legacy curator visibility is not trainee-only): a
   * canonical permission plus the configured curator, an active manager ancestor or an
   * administrator. A substituted curator never authorizes.
   */
  readonly authorizeTraineeWork: (
    actor: WorkforceActor,
    employeeId: string,
    permission?: WorkforcePermission,
  ) => Promise<TraineeWorkGrant>;
}

export interface DeputyResolver {
  readonly resolveDeputy: (employeeId: string) => Promise<DeputyResolution>;
}

export interface WorkforceDirectory {
  readonly employees: EmployeeService;
  readonly notificationPreferences: NotificationPreferenceService;
  readonly curators: CuratorResolver;
  readonly deputies: DeputyResolver;
}

export interface CreateWorkforceDirectoryOptions {
  readonly transactions: WorkforceTransactionManager;
  readonly clock?: Clock;
  readonly logger?: DatabaseLogger;
  readonly idGenerator?: IdGenerator;
  readonly businessTime?: WorkforceBusinessTimePort;
  /** Used only when businessTime is omitted; defaults to Europe/Moscow. */
  readonly timeZone?: string;
  readonly identityUsers?: IdentityUserReferencePort;
  readonly positions?: PositionReferencePort;
}

// ---------------------------------------------------------------------------
// Log markers and small validation helpers
// ---------------------------------------------------------------------------

export const WORKFORCE_LOG_MARKERS = Object.freeze({
  createEmployee:
    "[WorkforceDirectory][EmployeeService][BLOCK_CREATE_EMPLOYEE]",
  updateEmployee:
    "[WorkforceDirectory][EmployeeService][BLOCK_UPDATE_EMPLOYEE]",
  deleteEmployee:
    "[WorkforceDirectory][EmployeeService][BLOCK_DELETE_EMPLOYEE]",
  restoreEmployee:
    "[WorkforceDirectory][EmployeeService][BLOCK_RESTORE_EMPLOYEE]",
  projectEmployee:
    "[WorkforceDirectory][EmployeeService][BLOCK_PROJECT_EMPLOYEE]",
  sessionStart:
    "[WorkforceDirectory][EmployeeService][BLOCK_SESSION_START]",
  resolveCurator:
    "[WorkforceDirectory][CuratorResolver][BLOCK_RESOLVE_RELATION]",
  resolveDeputy:
    "[WorkforceDirectory][DeputyResolver][BLOCK_RESOLVE_DEPUTY]",
  resolveChannels:
    "[WorkforceDirectory][NotificationPreferenceService][BLOCK_RESOLVE_CHANNELS]",
  updatePreferences:
    "[WorkforceDirectory][NotificationPreferenceService][BLOCK_UPDATE_PREFERENCES]",
  commit:
    "[WorkforceDirectory][WorkforceUnitOfWork][BLOCK_COMMIT]",
  rollback:
    "[WorkforceDirectory][WorkforceUnitOfWork][BLOCK_ROLLBACK]",
});

const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MINUTES_PER_DAY = 1_440;
const MAX_DELIVERY_WINDOWS = 24;
/** Upper bound of the migration-converted whole-minute planned load. */
const MAX_PLANNED_LOAD_MINUTES = MINUTES_PER_DAY;

/**
 * Fields that only user:manage/administrator may change. The brief's security-critical core is
 * employmentStatus/userRef/managerId/curatorId/deputyId; the identity (sourceUserRef), structural
 * (isTrainee/parentId/isGroup) and migration-key (sourceCode/sourceUuid) fields are grouped with
 * them because each one either re-links identity or invalidates a hierarchy/curator invariant.
 */
const PRIVILEGED_EMPLOYEE_FIELDS: readonly string[] = Object.freeze([
  "employmentStatus",
  "userRef",
  "sourceUserRef",
  "isTrainee",
  "managerId",
  "deputyId",
  "curatorId",
  "parentId",
  "isGroup",
  "sourceCode",
  "sourceUuid",
]);

/** Fields a manager ancestor or the employee themself may patch (non-privileged profile). */
const EMPLOYEE_PATCH_FIELDS: readonly string[] = Object.freeze([
  ...PRIVILEGED_EMPLOYEE_FIELDS,
  "name",
  "lastName",
  "firstName",
  "middleName",
  "phone",
  "mailboxRef",
  "photoRef",
  "positionRef",
  "hireDate",
  "plannedDailyLoadMinutes",
  "telegramAccount",
  "skype",
]);

/**
 * Legacy item form parity: for the manager role the presentation and name fields are read-only
 * (Элементы.НаименованиеКод/ЛеваяКолонка.ТолькоПросмотр = Истина), while the current employee and a
 * user administrator may still edit them.
 */
const MANAGER_READ_ONLY_FIELDS: readonly string[] = Object.freeze([
  "name",
  "lastName",
  "firstName",
  "middleName",
]);

const GROUP_FORBIDDEN_STRING_FIELDS = Object.freeze([
  "userRef",
  "sourceUserRef",
  "managerId",
  "deputyId",
  "curatorId",
  "positionRef",
  "hireDate",
] as const);

const PII_FIELDS: readonly string[] = Object.freeze([
  "displayName",
  "name",
  "lastName",
  "firstName",
  "middleName",
  "phone",
  "mailboxRef",
  "photoRef",
  "telegramAccount",
  "skype",
]);

const IDENTITY_REFERENCE_FIELDS: readonly string[] = Object.freeze([
  "userRef",
  "sourceUserRef",
]);

function failInvalid(field: string, requirement: string): never {
  throw new WorkforceDirectoryError(
    "WORKFORCEDIRECTORY_INVALID_INPUT",
    `${field} ${requirement}`,
    { field },
  );
}

function failPolicy(
  message: string,
  field: string,
  reason: string,
): never {
  throw new WorkforceDirectoryError(
    "WORKFORCEDIRECTORY_POLICY_VIOLATION",
    message,
    { field, reason },
  );
}

function failNotFound(entity: string, field = "id"): never {
  throw new WorkforceDirectoryError(
    "WORKFORCEDIRECTORY_NOT_FOUND",
    `The ${entity} does not exist.`,
    { field, entity },
  );
}

function failUnknownReference(field: string, entity: string): never {
  throw new WorkforceDirectoryError(
    "WORKFORCEDIRECTORY_UNKNOWN_REFERENCE",
    `${field} does not reference a known active ${entity}.`,
    { field, entity },
  );
}

function failVersionConflict(
  entity: string,
  expectedVersion: bigint,
  actualVersion: bigint,
): never {
  throw new WorkforceDirectoryError(
    "WORKFORCEDIRECTORY_VERSION_CONFLICT",
    "The record changed before the expected version.",
    { field: "expectedVersion", entity, expectedVersion, actualVersion },
  );
}

function failAccessVersion(
  expectedAccessVersion: number,
  actualAccessVersion: number,
): never {
  throw new WorkforceDirectoryError(
    "WORKFORCEDIRECTORY_POLICY_VIOLATION",
    "The session was issued for an older access version and must be revoked.",
    {
      field: "accessVersion",
      reason: "access-version",
      expectedAccessVersion,
      actualAccessVersion,
    },
  );
}

function failCycle(field = "managerId"): never {
  throw new WorkforceDirectoryError(
    "WORKFORCEDIRECTORY_HIERARCHY_CYCLE",
    "The employee hierarchy would contain a cycle.",
    { field, reason: "cycle" },
  );
}

/**
 * Every command/actor/options value must be a plain object whose data lives exclusively in its own
 * properties. Inherited or accessor-backed fields are rejected instead of silently read through the
 * prototype chain: normalizeEmployeeCreate reads fields directly and a prototype value would bypass
 * the planned-load payroll gate (and any other field-level authority check). The returned snapshot is
 * built from own property values only, so even an Object.prototype pollution cannot reach validation.
 */
function requirementRecord(
  value: unknown,
  field: string,
): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    failInvalid(field, "must be an object.");
  }
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== null && prototype !== Object.prototype) {
    failInvalid(
      field,
      "must be a plain object with own input fields only.",
    );
  }
  const snapshot: Record<string, unknown> = {};
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== "string") {
      failInvalid(field, "must not contain symbol input fields.");
    }
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor === undefined) {
      continue;
    }
    if (!("value" in descriptor)) {
      failInvalid(field, "must not contain accessor input fields.");
    }
    snapshot[key] = descriptor.value;
  }
  return Object.freeze(snapshot) as Record<string, unknown>;
}

function requireBoundedString(
  value: unknown,
  field: string,
  maxLength: number,
): string {
  if (typeof value !== "string") {
    failInvalid(field, "must be a string.");
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    failInvalid(field, "must not be empty.");
  }
  if (trimmed.length > maxLength) {
    failInvalid(field, `must be no longer than ${maxLength} characters.`);
  }
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) {
    failInvalid(field, "must not contain control characters.");
  }
  return trimmed;
}

function optionalBoundedValue(
  value: unknown,
  field: string,
  maxLength: number,
): string | null {
  if (value === undefined || value === null) {
    return null;
  }
  return requireBoundedString(value, field, maxLength);
}

function requireIdValue(value: unknown, field: string): string {
  return requireBoundedString(value, field, 256);
}

function requireWholeNumber(
  value: unknown,
  field: string,
  maximum: number,
  unit: string,
): number {
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < 0 ||
    value > maximum
  ) {
    failInvalid(field, `must be a whole ${unit} from 0 through ${maximum}.`);
  }
  return value;
}

function optionalAccessVersionValue(value: unknown): number | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  return requireWholeNumber(value, "accessVersion", Number.MAX_SAFE_INTEGER, "number");
}

function optionalBoolean(
  record: Record<string, unknown>,
  field: string,
  fallback: boolean,
): boolean {
  const value = record[field];
  if (value === undefined || value === null) {
    return fallback;
  }
  return requireBoolean(value, field);
}

function requireBoolean(value: unknown, field: string): boolean {
  if (typeof value !== "boolean") {
    failInvalid(field, "must be a boolean.");
  }
  return value;
}

function requireMinute(value: unknown, field: string): number {
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < 0 ||
    value > MINUTES_PER_DAY - 1
  ) {
    failInvalid(field, "must be a whole minute of day from 0 through 1439.");
  }
  return value;
}

function optionalMinuteValue(value: unknown, field: string): number | null {
  if (value === undefined || value === null) {
    return null;
  }
  return requireMinute(value, field);
}

function optionalWholeMinutesValue(
  value: unknown,
  field: string,
): number | null {
  if (value === undefined || value === null) {
    return null;
  }
  return requireWholeNumber(value, field, MAX_PLANNED_LOAD_MINUTES, "minute");
}

function optionalDateOnlyValue(value: unknown, field: string): string | null {
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value !== "string" || !ISO_DATE_PATTERN.test(value)) {
    failInvalid(field, "must be an ISO date in YYYY-MM-DD form.");
  }
  const parsed = new Date(`${value}T00:00:00.000Z`);
  if (
    !Number.isFinite(parsed.getTime()) ||
    parsed.toISOString().slice(0, 10) !== value
  ) {
    failInvalid(field, "must be a real calendar date.");
  }
  return value;
}

function optionalUuidValue(value: unknown, field: string): string | null {
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value !== "string" || !UUID_PATTERN.test(value)) {
    failInvalid(field, "must be a canonical UUID when provided.");
  }
  return value;
}

function requireExpectedVersion(value: unknown): bigint {
  if (typeof value !== "bigint" || value < 0n) {
    failInvalid("expectedVersion", "must be a non-negative bigint.");
  }
  return value;
}

function requireEmploymentStatus(value: unknown): EmploymentStatus {
  if (value !== "active" && value !== "dismissed") {
    failInvalid("employmentStatus", "must be active or dismissed.");
  }
  return value;
}

function optionalEmploymentStatus(
  record: Record<string, unknown>,
  field: string,
  fallback: EmploymentStatus,
): EmploymentStatus {
  const value = record[field];
  if (value === undefined || value === null) {
    return fallback;
  }
  return requireEmploymentStatus(value);
}

function hasOwn(record: object, key: string): boolean {
  return Object.hasOwn(record, key);
}

function compareStrings(left: string, right: string): number {
  if (left === right) {
    return 0;
  }
  return left < right ? -1 : 1;
}

function padNumber(value: number, width: number): string {
  return String(value).padStart(width, "0");
}

function formatMinutesOfDay(minute: number): string {
  return `${padNumber(Math.floor(minute / 60), 2)}:${padNumber(minute % 60, 2)}`;
}

function requireDate(value: unknown, field: string): Date {
  if (!(value instanceof Date) || !Number.isFinite(value.getTime())) {
    failInvalid(field, "must be a valid Date.");
  }
  return value;
}

function logSafely(
  logger: DatabaseLogger,
  level: "info" | "warn" | "error",
  message: string,
): void {
  try {
    logger[level]?.(message);
  } catch {
    // Logging must never change transaction state.
  }
}

function requireKnownReferenceList(
  values: readonly string[],
  field: string,
): ReadonlySet<string> {
  if (!Array.isArray(values)) {
    failInvalid(field, "must be an array of known references.");
  }
  const known = new Set<string>();
  for (const value of values) {
    known.add(requireBoundedString(value, `${field}[]`, 256));
  }
  return known;
}

function sameStringList(
  left: readonly string[],
  right: readonly string[],
): boolean {
  if (left.length !== right.length) {
    return false;
  }
  return left.every((value, index) => value === right[index]);
}

// ---------------------------------------------------------------------------
// Actor, relationship and DTO policy
// ---------------------------------------------------------------------------

function requireActor(value: unknown): WorkforceActor {
  const record = requirementRecord(value, "actor");
  const id = requireBoundedString(record.id, "actor.id", 256);
  const employerId = requireBoundedString(
    record.employerId,
    "actor.employerId",
    256,
  );
  const kind = record.kind;
  if (kind !== "internal" && kind !== "client") {
    failInvalid("actor.kind", "must be internal or client.");
  }
  if (!Array.isArray(record.roles)) {
    failInvalid("actor.roles", "must be an array.");
  }
  if (!Array.isArray(record.permissions)) {
    failInvalid("actor.permissions", "must be an array.");
  }
  const roles: string[] = [];
  for (const role of record.roles) {
    roles.push(requireBoundedString(role, "actor.roles", 64));
  }
  const permissions: string[] = [];
  for (const permission of record.permissions) {
    const validated = requireBoundedString(
      permission,
      "actor.permissions",
      64,
    );
    if (!PERMISSION_SET.has(validated)) {
      failPolicy(
        "actor.permissions contains a permission outside the canonical identity set.",
        "actor.permissions",
        "permission",
      );
    }
    permissions.push(validated);
  }
  return Object.freeze({
    id,
    kind,
    employerId,
    roles: Object.freeze(roles),
    permissions: Object.freeze(permissions),
  });
}

function requireCanonicalPermission(value: unknown): WorkforcePermission {
  if (typeof value !== "string") {
    failInvalid("permission", "must be a string.");
  }
  if (!PERMISSION_SET.has(value)) {
    failPolicy(
      "The permission is outside the canonical identity set.",
      "permission",
      "permission",
    );
  }
  return value as WorkforcePermission;
}

function actorHasPermission(
  actor: WorkforceActor,
  permission: WorkforcePermission,
): boolean {
  if (!PERMISSION_SET.has(permission)) {
    return false;
  }
  if (actor.permissions.includes(permission)) {
    return true;
  }
  return actor.roles.some(
    (role) => ROLE_PERMISSIONS[role]?.includes(permission) === true,
  );
}

function actorHasRole(actor: WorkforceActor, role: string): boolean {
  return actor.roles.includes(role);
}

function requireInternalActor(actor: WorkforceActor): void {
  if (actor.kind !== "internal") {
    failPolicy(
      "Client users cannot access the internal workforce directory.",
      "actor.kind",
      "actor-kind",
    );
  }
}

/** user:manage (or the administrator role, which owns every canonical permission). */
function canManageDirectory(actor: WorkforceActor): boolean {
  return (
    actorHasRole(actor, "administrator") ||
    actorHasPermission(actor, "user:manage")
  );
}

function assertDirectoryManage(actor: WorkforceActor): void {
  if (!canManageDirectory(actor)) {
    failPolicy(
      "The actor is not permitted to manage the workforce directory.",
      "actor",
      "permission",
    );
  }
}

/** Planned load is payroll-adjacent: reads AND writes require canonical payroll:read. */
function canReadPlannedLoad(actor: WorkforceActor): boolean {
  return (
    actor.kind === "internal" &&
    actorHasPermission(actor, "payroll:read")
  );
}

function assertPlannedLoadAccess(actor: WorkforceActor): void {
  if (!canReadPlannedLoad(actor)) {
    failPolicy(
      "The actor does not hold the canonical payroll:read permission required for the planned load.",
      "plannedDailyLoadMinutes",
      "permission",
    );
  }
}

function isActiveEmployee(employee: Employee): boolean {
  return (
    !employee.isDeleted &&
    !employee.isGroup &&
    employee.employmentStatus === "active"
  );
}

function isSelf(actor: WorkforceActor, record: Employee): boolean {
  return actor.kind === "internal" && record.userRef !== null && record.userRef === actor.id;
}

/**
 * Personal data (names, phone, mailbox, photo, telegram, skype) and the identity references are
 * visible only to the employee themself, an administrator/user:manage holder or a payroll:read
 * holder. Client actors never reach the internal directory and always get redacted views.
 */
function canSeePrivateData(actor: WorkforceActor, record: Employee): boolean {
  if (actor.kind !== "internal") {
    return false;
  }
  if (canManageDirectory(actor) || canReadPlannedLoad(actor)) {
    return true;
  }
  return isSelf(actor, record);
}

async function findActorEmployee(
  repositories: WorkforceRepositories,
  actor: WorkforceActor,
): Promise<Employee | null> {
  return repositories.employees.findByUserRef(actor.employerId, actor.id);
}

async function isManagerAncestor(
  repositories: WorkforceRepositories,
  actorEmployeeId: string,
  target: Employee,
): Promise<boolean> {
  const visited = new Set<string>();
  let currentId = target.managerId;
  while (currentId !== null) {
    if (visited.has(currentId)) {
      return false;
    }
    visited.add(currentId);
    if (currentId === actorEmployeeId) {
      return true;
    }
    const manager = await repositories.employees.findById(currentId);
    if (manager === null || manager.tenantId !== target.tenantId) {
      return false;
    }
    currentId = manager.managerId;
  }
  return false;
}

async function resolveActiveManager(
  repositories: WorkforceRepositories,
  target: Employee,
): Promise<Employee | null> {
  const visited = new Set<string>();
  let currentId = target.managerId;
  while (currentId !== null) {
    if (visited.has(currentId)) {
      return null;
    }
    visited.add(currentId);
    const manager = await repositories.employees.findById(currentId);
    if (manager === null || manager.tenantId !== target.tenantId) {
      return null;
    }
    if (isActiveEmployee(manager) && manager.id !== target.id) {
      return manager;
    }
    currentId = manager.managerId;
  }
  return null;
}

async function assertManagerCycle(
  repositories: WorkforceRepositories,
  tenantId: string,
  employeeId: string,
  managerId: string,
): Promise<void> {
  if (managerId === employeeId) {
    failCycle();
  }
  const visited = new Set<string>([employeeId]);
  let currentId: string | null = managerId;
  while (currentId !== null) {
    if (visited.has(currentId)) {
      failCycle();
    }
    visited.add(currentId);
    const manager = await repositories.employees.findById(currentId);
    if (manager === null || manager.tenantId !== tenantId) {
      return;
    }
    currentId = manager.managerId;
  }
}

async function assertParentHierarchy(
  repositories: WorkforceRepositories,
  tenantId: string,
  employeeId: string | null,
  parentId: string | null,
): Promise<void> {
  if (parentId === null) {
    return;
  }
  if (employeeId !== null && parentId === employeeId) {
    failCycle("parentId");
  }
  const visited = new Set<string>();
  let currentId: string | null = parentId;
  while (currentId !== null) {
    if (employeeId !== null && currentId === employeeId) {
      failCycle("parentId");
    }
    if (visited.has(currentId)) {
      failCycle("parentId");
    }
    visited.add(currentId);
    const parent = await repositories.employees.findById(currentId);
    if (
      parent === null ||
      parent.tenantId !== tenantId ||
      parent.isDeleted
    ) {
      failUnknownReference("parentId", "catalog folder");
    }
    if (!parent.isGroup) {
      failInvalid(
        "parentId",
        "must reference a catalog folder (group) node.",
      );
    }
    currentId = parent.parentId;
  }
}

/** Live catalog nodes directly referencing `parentId`; soft-deleted children never block a lifecycle change. */
async function findLiveChildren(
  repositories: WorkforceRepositories,
  tenantId: string,
  parentId: string,
): Promise<readonly Employee[]> {
  const records = await repositories.employees.listByTenant(tenantId);
  return Object.freeze(
    records.filter(
      (record) => !record.isDeleted && record.parentId === parentId,
    ),
  );
}

/**
 * Field-level write authority. Privileged fields require user:manage/administrator; otherwise the
 * actor must either be the employee themself (legacy self-edit) or a manager role with an active
 * manager-ancestor relationship to the target. plannedDailyLoadMinutes additionally requires
 * payroll:read.
 */
async function assertEmployeePatchAuthority(
  repositories: WorkforceRepositories,
  actor: WorkforceActor,
  target: Employee,
  command: Record<string, unknown>,
): Promise<void> {
  const touched = EMPLOYEE_PATCH_FIELDS.filter((field) => hasOwn(command, field));
  if (canManageDirectory(actor)) {
    if (touched.includes("plannedDailyLoadMinutes")) {
      assertPlannedLoadAccess(actor);
    }
    return;
  }
  let relationship: "self" | "manager" | null = null;
  if (isSelf(actor, target)) {
    relationship = "self";
  } else if (actorHasRole(actor, "manager")) {
    const actorEmployee = await findActorEmployee(repositories, actor);
    if (
      actorEmployee !== null &&
      isActiveEmployee(actorEmployee) &&
      (await isManagerAncestor(repositories, actorEmployee.id, target))
    ) {
      relationship = "manager";
    }
  }
  if (relationship === null) {
    failPolicy(
      "The actor has no self or manager relationship to this employee.",
      "actor",
      "relationship",
    );
  }
  const privileged = touched.find((field) =>
    PRIVILEGED_EMPLOYEE_FIELDS.includes(field),
  );
  if (privileged !== undefined) {
    failPolicy(
      "Only a user administrator may change identity, status, hierarchy or relation fields.",
      privileged,
      "privileged-field",
    );
  }
  if (touched.includes("plannedDailyLoadMinutes")) {
    assertPlannedLoadAccess(actor);
  }
  if (relationship === "manager") {
    const readOnly = touched.find((field) =>
      MANAGER_READ_ONLY_FIELDS.includes(field),
    );
    if (readOnly !== undefined) {
      failPolicy(
        "A manager may not change the employee's presentation or name fields.",
        readOnly,
        "manager-readonly",
      );
    }
  }
}

async function assertPreferenceReadAccess(
  repositories: WorkforceRepositories,
  actor: WorkforceActor,
  employee: Employee,
): Promise<void> {
  if (canManageDirectory(actor)) {
    return;
  }
  if (isSelf(actor, employee)) {
    return;
  }
  const actorEmployee = await findActorEmployee(repositories, actor);
  if (actorEmployee !== null && isActiveEmployee(actorEmployee)) {
    if (await isManagerAncestor(repositories, actorEmployee.id, employee)) {
      return;
    }
    if (employee.curatorId === actorEmployee.id) {
      return;
    }
  }
  failPolicy(
    "The actor has no relationship to these notification preferences.",
    "actor",
    "relationship",
  );
}

function assertPreferenceUpdateAccess(
  actor: WorkforceActor,
  employee: Employee,
): void {
  if (canManageDirectory(actor)) {
    return;
  }
  if (isSelf(actor, employee)) {
    return;
  }
  failPolicy(
    "Only the employee or a user administrator may change notification preferences.",
    "actor",
    "relationship",
  );
}

function projectEmployee(
  actor: WorkforceActor,
  record: Employee,
  logger: DatabaseLogger,
): EmployeeView {
  const view: Record<string, unknown> = {
    id: record.id,
    tenantId: record.tenantId,
    version: record.version,
    accessVersion: record.accessVersion,
    sourceCode: record.sourceCode,
    sourceUuid: record.sourceUuid,
    positionRef: record.positionRef,
    managerId: record.managerId,
    deputyId: record.deputyId,
    curatorId: record.curatorId,
    isTrainee: record.isTrainee,
    parentId: record.parentId,
    isGroup: record.isGroup,
    employmentStatus: record.employmentStatus,
    hireDate: record.hireDate,
    orphanedReferences: record.orphanedReferences,
    isDeleted: record.isDeleted,
    deletedAt: record.deletedAt,
    deletedBy: record.deletedBy,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
  const redacted: string[] = [];
  const privateDataVisible = canSeePrivateData(actor, record);
  if (record.isGroup) {
    // A catalog folder label is directory structure, not personal data.
    view.name = record.name;
    view.displayName = record.name ?? record.id;
    redacted.push(
      "lastName",
      "firstName",
      "middleName",
      "phone",
      "mailboxRef",
      "photoRef",
      "telegramAccount",
      "skype",
    );
  } else if (privateDataVisible) {
    view.displayName = [record.lastName, record.firstName, record.middleName]
      .filter((part): part is string => part !== null && part !== "")
      .join(" ");
    view.name = record.name;
    view.lastName = record.lastName;
    view.firstName = record.firstName;
    view.middleName = record.middleName;
    view.phone = record.phone;
    view.mailboxRef = record.mailboxRef;
    view.photoRef = record.photoRef;
    view.telegramAccount = record.telegramAccount;
    view.skype = record.skype;
  } else {
    redacted.push(...PII_FIELDS);
  }
  if (privateDataVisible) {
    view.userRef = record.userRef;
    view.sourceUserRef = record.sourceUserRef;
  } else {
    redacted.push(...IDENTITY_REFERENCE_FIELDS);
  }
  if (canReadPlannedLoad(actor)) {
    view.plannedDailyLoadMinutes = record.plannedDailyLoadMinutes;
  } else {
    redacted.push("plannedDailyLoadMinutes");
  }
  view.redactedFields = Object.freeze(redacted);
  logSafely(
    logger,
    "info",
    `${WORKFORCE_LOG_MARKERS.projectEmployee} Employee projected.`,
  );
  return Object.freeze(view) as unknown as EmployeeView;
}

function viewNotificationPreferences(
  record: NotificationPreference,
): NotificationPreferenceView {
  const deliveryWindows = record.deliveryWindows.map((window) =>
    deliveryWindowView(window),
  );
  return Object.freeze({
    employeeId: record.employeeId,
    version: record.version,
    commentEmail: record.commentEmail,
    commentTelegram: record.commentTelegram,
    deliveryWindows: Object.freeze(deliveryWindows),
    dailyDigestMinute: record.dailyDigestMinute,
    dailyDigestTime:
      record.dailyDigestMinute === null
        ? null
        : formatMinutesOfDay(record.dailyDigestMinute),
    updatedAt: record.updatedAt,
    updatedBy: record.updatedBy,
  });
}

function deliveryWindowView(window: DeliveryWindow): DeliveryWindowView {
  return Object.freeze({
    startMinute: window.startMinute,
    endMinute: window.endMinute,
    startTime: formatMinutesOfDay(window.startMinute),
    endTime: formatMinutesOfDay(window.endMinute),
  });
}

// ---------------------------------------------------------------------------
// Permitted delivery windows (legacy РасчитатьДатуВремяОтправки)
// ---------------------------------------------------------------------------

interface LinearSegment {
  start: number;
  end: number;
}

function isMinuteInWindow(minute: number, window: DeliveryWindow): boolean {
  if (window.startMinute < window.endMinute) {
    return minute >= window.startMinute && minute < window.endMinute;
  }
  return minute >= window.startMinute || minute < window.endMinute;
}

/**
 * Validates, merges and normalizes delivery windows into a deterministic set of disjoint windows.
 * Touching or overlapping windows are fused; a window crossing midnight is emitted in overnight
 * form (startMinute > endMinute); a union covering the whole day collapses to the empty set, which
 * means "no restriction" everywhere in this module.
 */
function normalizeDeliveryWindows(value: unknown): readonly DeliveryWindow[] {
  if (value === undefined || value === null) {
    return Object.freeze([]);
  }
  if (!Array.isArray(value)) {
    failInvalid("deliveryWindows", "must be an array.");
  }
  if (value.length > MAX_DELIVERY_WINDOWS) {
    failInvalid(
      "deliveryWindows",
      `must contain at most ${MAX_DELIVERY_WINDOWS} windows.`,
    );
  }
  const segments: LinearSegment[] = [];
  for (let index = 0; index < value.length; index += 1) {
    const entry = requirementRecord(
      value[index],
      `deliveryWindows[${index}]`,
    );
    const startMinute = requireMinute(
      entry.startMinute,
      `deliveryWindows[${index}].startMinute`,
    );
    const endMinute = requireMinute(
      entry.endMinute,
      `deliveryWindows[${index}].endMinute`,
    );
    if (startMinute === endMinute) {
      failInvalid(
        `deliveryWindows[${index}]`,
        "must define a non-empty window (start and end differ).",
      );
    }
    if (startMinute < endMinute) {
      segments.push({ start: startMinute, end: endMinute });
    } else {
      segments.push({ start: 0, end: endMinute });
      segments.push({ start: startMinute, end: MINUTES_PER_DAY });
    }
  }
  const usable = segments.filter((segment) => segment.start < segment.end);
  if (usable.length === 0) {
    return Object.freeze([]);
  }
  usable.sort(
    (left, right) => left.start - right.start || left.end - right.end,
  );
  const merged: LinearSegment[] = [];
  for (const segment of usable) {
    const last = merged[merged.length - 1];
    if (last !== undefined && segment.start <= last.end) {
      if (segment.end > last.end) {
        last.end = segment.end;
      }
      continue;
    }
    merged.push({ start: segment.start, end: segment.end });
  }
  const first = merged[0];
  const last = merged[merged.length - 1];
  if (first === undefined || last === undefined) {
    return Object.freeze([]);
  }
  if (merged.length === 1 && first.start === 0 && first.end === MINUTES_PER_DAY) {
    return Object.freeze([]);
  }
  const windows: DeliveryWindow[] = [];
  if (first.start === 0 && last.end === MINUTES_PER_DAY && merged.length > 1) {
    windows.push(
      Object.freeze({ startMinute: last.start, endMinute: first.end }),
    );
    for (let index = 1; index < merged.length - 1; index += 1) {
      const segment = merged[index];
      if (segment !== undefined) {
        windows.push(
          Object.freeze({ startMinute: segment.start, endMinute: segment.end }),
        );
      }
    }
  } else {
    for (const segment of merged) {
      windows.push(
        Object.freeze({ startMinute: segment.start, endMinute: segment.end }),
      );
    }
  }
  windows.sort(
    (left, right) =>
      left.startMinute - right.startMinute ||
      left.endMinute - right.endMinute,
  );
  return Object.freeze(windows);
}

interface DeliveryWindowSchedule {
  readonly windows: readonly DeliveryWindow[];
  readonly activeWindow: DeliveryWindow | null;
  readonly minutesUntilEligible: number;
  readonly nextEligibleMinute: number;
  readonly nextEligibleAt: UtcTimestamp;
  readonly dayOffset: number;
}

/**
 * Legacy semantics on a circular day: inside the window -> deliver now; before the window ->
 * deliver at the start; otherwise -> deliver at the next window start (day rollover). Absolute
 * timestamps advance from the evaluation minute's exact boundary (`minuteStart`), so a scheduled
 * nextEligibleAt always lands on the window start minute instead of inheriting the evaluation
 * instant's seconds/milliseconds.
 */
function resolveDeliveryWindowSchedule(
  windows: readonly DeliveryWindow[],
  minuteOfDay: number,
  instant: Date,
  minuteStart: Date,
): DeliveryWindowSchedule {
  if (windows.length === 0) {
    return Object.freeze({
      windows,
      activeWindow: null,
      minutesUntilEligible: 0,
      nextEligibleMinute: minuteOfDay,
      nextEligibleAt: toUtcTimestamp(instant),
      dayOffset: 0,
    });
  }
  const activeWindow =
    windows.find((window) => isMinuteInWindow(minuteOfDay, window)) ?? null;
  if (activeWindow !== null) {
    return Object.freeze({
      windows,
      activeWindow,
      minutesUntilEligible: 0,
      nextEligibleMinute: minuteOfDay,
      nextEligibleAt: toUtcTimestamp(instant),
      dayOffset: 0,
    });
  }
  let bestDelta = Number.POSITIVE_INFINITY;
  let bestStart = minuteOfDay;
  for (const window of windows) {
    const delta =
      ((window.startMinute - minuteOfDay) % MINUTES_PER_DAY +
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
      windows,
      activeWindow: null,
      minutesUntilEligible: 0,
      nextEligibleMinute: minuteOfDay,
      nextEligibleAt: toUtcTimestamp(instant),
      dayOffset: 0,
    });
  }
  return Object.freeze({
    windows,
    activeWindow: null,
    minutesUntilEligible: bestDelta,
    nextEligibleMinute: bestStart,
    nextEligibleAt: toUtcTimestamp(
      new Date(minuteStart.getTime() + bestDelta * 60_000),
    ),
    dayOffset: Math.floor((minuteOfDay + bestDelta) / MINUTES_PER_DAY),
  });
}

// ---------------------------------------------------------------------------
// Command normalization
// ---------------------------------------------------------------------------

interface NormalizedNotificationPreferences {
  readonly commentEmail: boolean;
  readonly commentTelegram: boolean;
  readonly deliveryWindows: readonly DeliveryWindow[];
  readonly dailyDigestMinute: number | null;
}

interface NormalizedEmployeeCreate {
  readonly sourceCode: string | null;
  readonly sourceUuid: string | null;
  readonly name: string | null;
  readonly lastName: string;
  readonly firstName: string;
  readonly middleName: string | null;
  readonly phone: string | null;
  readonly mailboxRef: string | null;
  readonly photoRef: string | null;
  readonly positionRef: string | null;
  readonly userRef: string | null;
  readonly sourceUserRef: string | null;
  readonly managerId: string | null;
  readonly deputyId: string | null;
  readonly curatorId: string | null;
  readonly isTrainee: boolean;
  readonly parentId: string | null;
  readonly isGroup: boolean;
  readonly employmentStatus: EmploymentStatus;
  readonly hireDate: string | null;
  readonly plannedDailyLoadMinutes: number | null;
  readonly telegramAccount: string | null;
  readonly skype: string | null;
  readonly notificationPreferences:
    | NormalizedNotificationPreferences
    | undefined;
}

function composeEmployeeName(
  lastName: string,
  firstName: string,
  middleName: string | null,
): string {
  return [lastName, firstName, middleName]
    .filter((part): part is string => part !== null && part !== "")
    .join(" ");
}

function normalizeEmployeeCreate(value: unknown): NormalizedEmployeeCreate {
  const record = requirementRecord(value, "employee");
  const isGroup = optionalBoolean(record, "isGroup", false);
  if (isGroup) {
    // Folder nodes are not employees: rejecting provided fields is explicit, never silent.
    for (const field of GROUP_FORBIDDEN_STRING_FIELDS) {
      if (record[field] !== undefined && record[field] !== null) {
        failInvalid(
          field,
          "must not be set on a catalog folder (group) node.",
        );
      }
    }
    if (
      record.plannedDailyLoadMinutes !== undefined &&
      record.plannedDailyLoadMinutes !== null
    ) {
      failInvalid(
        "plannedDailyLoadMinutes",
        "must not be set on a catalog folder (group) node.",
      );
    }
    if (record.isTrainee === true) {
      failInvalid(
        "isTrainee",
        "must not be set on a catalog folder (group) node.",
      );
    }
    if (
      record.employmentStatus !== undefined &&
      record.employmentStatus !== null &&
      record.employmentStatus !== "active"
    ) {
      failInvalid(
        "employmentStatus",
        "must be active on a catalog folder (group) node.",
      );
    }
  }
  const notificationPreferences = record.notificationPreferences;
  const lastName = isGroup
    ? ""
    : requireBoundedString(record.lastName, "lastName", 20);
  const firstName = isGroup
    ? ""
    : requireBoundedString(record.firstName, "firstName", 20);
  const middleName = isGroup
    ? null
    : optionalBoundedValue(record.middleName, "middleName", 20);
  const explicitName = optionalBoundedValue(record.name, "name", 100);
  return Object.freeze({
    sourceCode: optionalBoundedValue(record.sourceCode, "sourceCode", 9),
    sourceUuid: optionalUuidValue(record.sourceUuid, "sourceUuid"),
    name: explicitName ?? (isGroup ? null : composeEmployeeName(lastName, firstName, middleName)),
    lastName,
    firstName,
    middleName,
    phone: isGroup ? null : optionalBoundedValue(record.phone, "phone", 20),
    mailboxRef: isGroup
      ? null
      : optionalBoundedValue(record.mailboxRef, "mailboxRef", 256),
    photoRef: isGroup
      ? null
      : optionalBoundedValue(record.photoRef, "photoRef", 256),
    positionRef: isGroup
      ? null
      : optionalBoundedValue(record.positionRef, "positionRef", 256),
    userRef: isGroup
      ? null
      : optionalBoundedValue(record.userRef, "userRef", 256),
    sourceUserRef: isGroup
      ? null
      : optionalBoundedValue(record.sourceUserRef, "sourceUserRef", 256),
    managerId: isGroup
      ? null
      : optionalBoundedValue(record.managerId, "managerId", 256),
    deputyId: isGroup
      ? null
      : optionalBoundedValue(record.deputyId, "deputyId", 256),
    curatorId: isGroup
      ? null
      : optionalBoundedValue(record.curatorId, "curatorId", 256),
    isTrainee: isGroup ? false : optionalBoolean(record, "isTrainee", false),
    parentId: optionalBoundedValue(record.parentId, "parentId", 256),
    isGroup,
    employmentStatus: isGroup
      ? "active"
      : optionalEmploymentStatus(record, "employmentStatus", "active"),
    hireDate: isGroup
      ? null
      : optionalDateOnlyValue(record.hireDate, "hireDate"),
    plannedDailyLoadMinutes: isGroup
      ? null
      : optionalWholeMinutesValue(
          record.plannedDailyLoadMinutes,
          "plannedDailyLoadMinutes",
        ),
    telegramAccount: isGroup
      ? null
      : optionalBoundedValue(record.telegramAccount, "telegramAccount", 25),
    skype: isGroup ? null : optionalBoundedValue(record.skype, "skype", 25),
    notificationPreferences:
      notificationPreferences === undefined ||
      notificationPreferences === null
        ? undefined
        : normalizeNotificationPreferences(notificationPreferences),
  });
}

function normalizeNotificationPreferences(
  value: unknown,
): NormalizedNotificationPreferences {
  const record = requirementRecord(value, "notificationPreferences");
  return Object.freeze({
    commentEmail: optionalBoolean(record, "commentEmail", false),
    commentTelegram: optionalBoolean(record, "commentTelegram", false),
    deliveryWindows: normalizeDeliveryWindows(record.deliveryWindows),
    dailyDigestMinute: optionalMinuteValue(
      record.dailyDigestMinute,
      "dailyDigestMinute",
    ),
  });
}

function mergeEmployeePatch(
  existing: Employee,
  record: Record<string, unknown>,
): Employee {
  const merged = Object.freeze({
    ...existing,
    sourceCode: hasOwn(record, "sourceCode")
      ? optionalBoundedValue(record.sourceCode, "sourceCode", 9)
      : existing.sourceCode,
    sourceUuid: hasOwn(record, "sourceUuid")
      ? optionalUuidValue(record.sourceUuid, "sourceUuid")
      : existing.sourceUuid,
    name: hasOwn(record, "name")
      ? (optionalBoundedValue(record.name, "name", 100) ??
        (existing.isGroup
          ? null
          : composeEmployeeName(
              existing.lastName,
              existing.firstName,
              existing.middleName,
            )))
      : existing.name,
    lastName: hasOwn(record, "lastName")
      ? requireBoundedString(record.lastName, "lastName", 20)
      : existing.lastName,
    firstName: hasOwn(record, "firstName")
      ? requireBoundedString(record.firstName, "firstName", 20)
      : existing.firstName,
    middleName: hasOwn(record, "middleName")
      ? optionalBoundedValue(record.middleName, "middleName", 20)
      : existing.middleName,
    phone: hasOwn(record, "phone")
      ? optionalBoundedValue(record.phone, "phone", 20)
      : existing.phone,
    mailboxRef: hasOwn(record, "mailboxRef")
      ? optionalBoundedValue(record.mailboxRef, "mailboxRef", 256)
      : existing.mailboxRef,
    photoRef: hasOwn(record, "photoRef")
      ? optionalBoundedValue(record.photoRef, "photoRef", 256)
      : existing.photoRef,
    positionRef: hasOwn(record, "positionRef")
      ? optionalBoundedValue(record.positionRef, "positionRef", 256)
      : existing.positionRef,
    userRef: hasOwn(record, "userRef")
      ? optionalBoundedValue(record.userRef, "userRef", 256)
      : existing.userRef,
    sourceUserRef: hasOwn(record, "sourceUserRef")
      ? optionalBoundedValue(record.sourceUserRef, "sourceUserRef", 256)
      : existing.sourceUserRef,
    managerId: hasOwn(record, "managerId")
      ? optionalBoundedValue(record.managerId, "managerId", 256)
      : existing.managerId,
    deputyId: hasOwn(record, "deputyId")
      ? optionalBoundedValue(record.deputyId, "deputyId", 256)
      : existing.deputyId,
    curatorId: hasOwn(record, "curatorId")
      ? optionalBoundedValue(record.curatorId, "curatorId", 256)
      : existing.curatorId,
    isTrainee: hasOwn(record, "isTrainee")
      ? requireBoolean(record.isTrainee, "isTrainee")
      : existing.isTrainee,
    parentId: hasOwn(record, "parentId")
      ? optionalBoundedValue(record.parentId, "parentId", 256)
      : existing.parentId,
    isGroup: hasOwn(record, "isGroup")
      ? requireBoolean(record.isGroup, "isGroup")
      : existing.isGroup,
    employmentStatus: hasOwn(record, "employmentStatus")
      ? requireEmploymentStatus(record.employmentStatus)
      : existing.employmentStatus,
    hireDate: hasOwn(record, "hireDate")
      ? optionalDateOnlyValue(record.hireDate, "hireDate")
      : existing.hireDate,
    plannedDailyLoadMinutes: hasOwn(record, "plannedDailyLoadMinutes")
      ? optionalWholeMinutesValue(
          record.plannedDailyLoadMinutes,
          "plannedDailyLoadMinutes",
        )
      : existing.plannedDailyLoadMinutes,
    telegramAccount: hasOwn(record, "telegramAccount")
      ? optionalBoundedValue(record.telegramAccount, "telegramAccount", 25)
      : existing.telegramAccount,
    skype: hasOwn(record, "skype")
      ? optionalBoundedValue(record.skype, "skype", 25)
      : existing.skype,
  });
  if (
    !hasOwn(record, "name") &&
    !merged.isGroup &&
    (merged.lastName !== existing.lastName ||
      merged.firstName !== existing.firstName ||
      merged.middleName !== existing.middleName)
  ) {
    return Object.freeze({
      ...merged,
      name: composeEmployeeName(
        merged.lastName,
        merged.firstName,
        merged.middleName,
      ),
    });
  }
  return merged;
}

function mergeNotificationPreferences(
  existing: NotificationPreference,
  record: Record<string, unknown>,
): NotificationPreference {
  return Object.freeze({
    ...existing,
    commentEmail: hasOwn(record, "commentEmail")
      ? requireBoolean(record.commentEmail, "commentEmail")
      : existing.commentEmail,
    commentTelegram: hasOwn(record, "commentTelegram")
      ? requireBoolean(record.commentTelegram, "commentTelegram")
      : existing.commentTelegram,
    deliveryWindows: hasOwn(record, "deliveryWindows")
      ? normalizeDeliveryWindows(record.deliveryWindows)
      : existing.deliveryWindows,
    dailyDigestMinute: hasOwn(record, "dailyDigestMinute")
      ? optionalMinuteValue(record.dailyDigestMinute, "dailyDigestMinute")
      : existing.dailyDigestMinute,
  });
}

// ---------------------------------------------------------------------------
// Reference, uniqueness and final-state validation inside a transaction
// ---------------------------------------------------------------------------

async function assertIdentityUserReference(
  runtime: WorkforceRuntime,
  tenantId: string,
  userRef: string | null,
): Promise<void> {
  if (userRef === null) {
    return;
  }
  const exists = await runtime.identityUsers.exists({ tenantId, userRef });
  if (!exists) {
    failUnknownReference("userRef", "identity user");
  }
}

async function assertPositionReference(
  runtime: WorkforceRuntime,
  tenantId: string,
  positionRef: string | null,
): Promise<void> {
  if (positionRef === null) {
    return;
  }
  const exists = await runtime.positions.exists({ tenantId, positionRef });
  if (!exists) {
    failUnknownReference("positionRef", "position");
  }
}

/**
 * Uniqueness applies to live rows only: a soft-deleted predecessor never blocks a rehire or a
 * restore, and the deleted row keeps its historical link.
 */
async function findLiveDuplicates(
  repositories: WorkforceRepositories,
  tenantId: string,
  field: "userRef" | "sourceCode",
  value: string,
  excludeEmployeeId: string | null,
): Promise<Employee[]> {
  const records = await repositories.employees.listByTenant(tenantId);
  return records.filter(
    (record) =>
      !record.isDeleted &&
      record.id !== excludeEmployeeId &&
      record[field] === value,
  );
}

async function assertUniqueUserReference(
  repositories: WorkforceRepositories,
  tenantId: string,
  userRef: string | null,
  excludeEmployeeId: string | null,
): Promise<void> {
  if (userRef === null) {
    return;
  }
  const duplicates = await findLiveDuplicates(
    repositories,
    tenantId,
    "userRef",
    userRef,
    excludeEmployeeId,
  );
  if (duplicates.length > 0) {
    failInvalid(
      "userRef",
      "must not link the same identity user to more than one live employee.",
    );
  }
}

async function assertUniqueSourceCode(
  repositories: WorkforceRepositories,
  tenantId: string,
  sourceCode: string | null,
  excludeEmployeeId: string | null,
): Promise<void> {
  if (sourceCode === null) {
    return;
  }
  const duplicates = await findLiveDuplicates(
    repositories,
    tenantId,
    "sourceCode",
    sourceCode,
    excludeEmployeeId,
  );
  if (duplicates.length > 0) {
    failInvalid("sourceCode", "must be unique within the tenant.");
  }
}

/** Loads a relation target: only a live catalog item may be a manager, deputy or curator. */
async function loadActiveEmployeeReference(
  repositories: WorkforceRepositories,
  tenantId: string,
  employeeRef: string,
  field: string,
): Promise<Employee> {
  const record = await repositories.employees.findById(employeeRef);
  if (
    record === null ||
    record.tenantId !== tenantId ||
    !isActiveEmployee(record)
  ) {
    failUnknownReference(field, "employee");
  }
  return record;
}

/** Relation fields whose target is missing, cross-tenant, soft-deleted or otherwise unusable. */
async function resolveOrphanedReferences(
  repositories: WorkforceRepositories,
  record: Employee,
): Promise<readonly EmployeeRelationField[]> {
  const flagged: EmployeeRelationField[] = [];
  for (const field of EMPLOYEE_RELATION_FIELDS) {
    const reference = record[field];
    if (reference === null) {
      continue;
    }
    const target = await repositories.employees.findById(reference);
    if (
      target === null ||
      target.tenantId !== record.tenantId ||
      target.isDeleted ||
      (field === "parentId" && !target.isGroup)
    ) {
      flagged.push(field);
    }
  }
  return Object.freeze(flagged);
}

function assertGroupShape(record: Employee): void {
  if (!record.isGroup) {
    return;
  }
  if (record.name === null || record.name.trim().length === 0) {
    failInvalid("name", "is required for a catalog folder (group) node.");
  }
  for (const field of GROUP_FORBIDDEN_STRING_FIELDS) {
    if (record[field] !== null) {
      failInvalid(field, "must not be set on a catalog folder (group) node.");
    }
  }
  if (record.plannedDailyLoadMinutes !== null) {
    failInvalid(
      "plannedDailyLoadMinutes",
      "must not be set on a catalog folder (group) node.",
    );
  }
  if (record.isTrainee) {
    failInvalid("isTrainee", "must not be set on a catalog folder (group) node.");
  }
  if (record.employmentStatus !== "active") {
    failInvalid(
      "employmentStatus",
      "must be active on a catalog folder (group) node.",
    );
  }
}

async function assertCreateReferences(
  runtime: WorkforceRuntime,
  transaction: WorkforceTransaction,
  tenantId: string,
  input: NormalizedEmployeeCreate,
): Promise<void> {
  await assertUniqueUserReference(transaction, tenantId, input.userRef, null);
  await assertUniqueSourceCode(
    transaction,
    tenantId,
    input.sourceCode,
    null,
  );
  await assertIdentityUserReference(runtime, tenantId, input.userRef);
  await assertPositionReference(runtime, tenantId, input.positionRef);
  if (input.managerId !== null) {
    await loadActiveEmployeeReference(
      transaction,
      tenantId,
      input.managerId,
      "managerId",
    );
  }
  if (input.deputyId !== null) {
    await loadActiveEmployeeReference(
      transaction,
      tenantId,
      input.deputyId,
      "deputyId",
    );
  }
  if (input.curatorId !== null) {
    await loadActiveEmployeeReference(
      transaction,
      tenantId,
      input.curatorId,
      "curatorId",
    );
  }
  if (input.isTrainee && input.curatorId === null) {
    failInvalid("curatorId", "is required for a trainee.");
  }
  await assertParentHierarchy(transaction, tenantId, null, input.parentId);
}

async function assertFinalEmployeeState(
  runtime: WorkforceRuntime,
  repositories: WorkforceRepositories,
  tenantId: string,
  existing: Employee,
  next: Employee,
): Promise<void> {
  assertGroupShape(next);
  if (next.isTrainee && next.curatorId === null) {
    failInvalid("curatorId", "is required for a trainee.");
  }
  if (next.curatorId === next.id) {
    failInvalid("curatorId", "must not reference the employee itself.");
  }
  if (next.deputyId === next.id) {
    failInvalid("deputyId", "must not reference the employee itself.");
  }
  if (next.managerId === next.id) {
    failCycle();
  }
  if (next.managerId !== existing.managerId && next.managerId !== null) {
    await loadActiveEmployeeReference(
      repositories,
      tenantId,
      next.managerId,
      "managerId",
    );
    await assertManagerCycle(
      repositories,
      tenantId,
      next.id,
      next.managerId,
    );
  }
  if (next.deputyId !== existing.deputyId && next.deputyId !== null) {
    await loadActiveEmployeeReference(
      repositories,
      tenantId,
      next.deputyId,
      "deputyId",
    );
  }
  if (next.curatorId !== existing.curatorId && next.curatorId !== null) {
    await loadActiveEmployeeReference(
      repositories,
      tenantId,
      next.curatorId,
      "curatorId",
    );
  }
  // Hierarchy consistency is validated on every write, not only when parentId changes: a folder
  // can be deleted or re-typed between reads, and an isGroup flip must not strand live children.
  if (next.parentId !== null) {
    await assertParentHierarchy(
      repositories,
      tenantId,
      next.id,
      next.parentId,
    );
  }
  if (!next.isGroup) {
    const liveChildren = await findLiveChildren(
      repositories,
      tenantId,
      next.id,
    );
    if (liveChildren.length > 0) {
      failPolicy(
        "A catalog node with live child nodes cannot become an employee.",
        "isGroup",
        "live-children",
      );
    }
  }
  if (next.userRef !== existing.userRef) {
    // The identity link is the login gate's only authoritative join: clearing it would make the
    // gate treat the dismissed person as an unlinked (allowed) user.
    if (existing.userRef !== null && next.userRef === null) {
      failPolicy(
        "The identity link must not be cleared; revoke the identity mapping explicitly.",
        "userRef",
        "identity-unlink",
      );
    }
    await assertIdentityUserReference(runtime, tenantId, next.userRef);
    await assertUniqueUserReference(
      repositories,
      tenantId,
      next.userRef,
      next.id,
    );
  }
  if (next.sourceCode !== existing.sourceCode) {
    await assertUniqueSourceCode(
      repositories,
      tenantId,
      next.sourceCode,
      next.id,
    );
  }
  if (next.positionRef !== existing.positionRef) {
    await assertPositionReference(runtime, tenantId, next.positionRef);
  }
}

/** Access version consumed by M-003 session revocation; bumps on identity/access changes. */
function nextAccessVersion(existing: Employee, next: Employee): number {
  const changed =
    next.employmentStatus !== existing.employmentStatus ||
    next.userRef !== existing.userRef ||
    next.sourceUserRef !== existing.sourceUserRef ||
    next.isTrainee !== existing.isTrainee ||
    next.isDeleted !== existing.isDeleted;
  return changed ? existing.accessVersion + 1 : existing.accessVersion;
}

// ---------------------------------------------------------------------------
// Record construction
// ---------------------------------------------------------------------------

function buildEmployee(
  actor: WorkforceActor,
  input: NormalizedEmployeeCreate,
  id: string,
  now: UtcTimestamp,
): Employee {
  return Object.freeze({
    id,
    tenantId: actor.employerId,
    version: 1n,
    accessVersion: 1,
    sourceCode: input.sourceCode,
    sourceUuid: input.sourceUuid,
    name: input.name,
    lastName: input.lastName,
    firstName: input.firstName,
    middleName: input.middleName,
    phone: input.phone,
    mailboxRef: input.mailboxRef,
    photoRef: input.photoRef,
    positionRef: input.positionRef,
    userRef: input.userRef,
    sourceUserRef: input.sourceUserRef,
    managerId: input.managerId,
    deputyId: input.deputyId,
    curatorId: input.curatorId,
    isTrainee: input.isTrainee,
    parentId: input.parentId,
    isGroup: input.isGroup,
    employmentStatus: input.employmentStatus,
    hireDate: input.hireDate,
    plannedDailyLoadMinutes: input.plannedDailyLoadMinutes,
    telegramAccount: input.telegramAccount,
    skype: input.skype,
    orphanedReferences: Object.freeze([]),
    isDeleted: false,
    deletedAt: null,
    deletedBy: null,
    createdAt: now,
    updatedAt: now,
  });
}

function buildNotificationPreferences(
  actor: WorkforceActor,
  employeeId: string,
  input: NormalizedNotificationPreferences | undefined,
  now: UtcTimestamp,
): NotificationPreference {
  return Object.freeze({
    employeeId,
    tenantId: actor.employerId,
    version: 1n,
    commentEmail: input?.commentEmail ?? false,
    commentTelegram: input?.commentTelegram ?? false,
    deliveryWindows: input?.deliveryWindows ?? Object.freeze([]),
    dailyDigestMinute: input?.dailyDigestMinute ?? null,
    createdAt: now,
    updatedAt: now,
    updatedBy: actor.id,
  });
}

// ---------------------------------------------------------------------------
// Runtime and transactional helpers
// ---------------------------------------------------------------------------

interface WorkforceRuntime {
  readonly transactions: WorkforceTransactionManager;
  readonly clock: Clock;
  readonly logger: DatabaseLogger;
  readonly idGenerator: IdGenerator;
  readonly businessTime: WorkforceBusinessTimePort;
  readonly identityUsers: IdentityUserReferencePort;
  readonly positions: PositionReferencePort;
}

async function runInTransaction<TResult>(
  runtime: WorkforceRuntime,
  operation: (transaction: WorkforceTransaction) => Promise<TResult>,
): Promise<TResult> {
  try {
    return await runtime.transactions.run(operation);
  } catch (error) {
    if (error instanceof WorkforceDirectoryError) {
      throw error;
    }
    throw new WorkforceDirectoryError(
      "WORKFORCEDIRECTORY_TRANSACTION_FAILED",
      "The workforce transaction could not be completed.",
      { cause: error },
    );
  }
}

/** Read path: never opens a write transaction and never accepts a mutation. */
async function runRead<TResult>(
  runtime: WorkforceRuntime,
  operation: (repositories: WorkforceRepositories) => Promise<TResult>,
): Promise<TResult> {
  try {
    return await runtime.transactions.read(operation);
  } catch (error) {
    if (error instanceof WorkforceDirectoryError) {
      throw error;
    }
    throw new WorkforceDirectoryError(
      "WORKFORCEDIRECTORY_TRANSACTION_FAILED",
      "The workforce read could not be completed.",
      { cause: error },
    );
  }
}

function currentTimestamp(clock: Clock): UtcTimestamp {
  try {
    return toUtcTimestamp(clock.now());
  } catch {
    throw new WorkforceDirectoryError(
      "WORKFORCEDIRECTORY_INVALID_INPUT",
      "The injected clock returned an invalid timestamp.",
      { field: "clock" },
    );
  }
}

function nextId(runtime: WorkforceRuntime): string {
  return requireIdValue(runtime.idGenerator(), "id");
}

// ---------------------------------------------------------------------------
// Employee service
// ---------------------------------------------------------------------------

/** Inbound relation flags after a soft delete: attribution is kept, authorization ignores it. */
async function refreshInboundReferenceFlags(
  transaction: WorkforceTransaction,
  tenantId: string,
  changedEmployeeId: string,
  now: UtcTimestamp,
): Promise<void> {
  const records = await transaction.employees.listByTenant(tenantId);
  for (const record of records) {
    if (record.id === changedEmployeeId || record.isDeleted) {
      continue;
    }
    const referencesChanged = EMPLOYEE_RELATION_FIELDS.some(
      (field) => record[field] === changedEmployeeId,
    );
    if (!referencesChanged) {
      continue;
    }
    const nextFlags = await resolveOrphanedReferences(transaction, record);
    if (sameStringList(record.orphanedReferences, nextFlags)) {
      continue;
    }
    await transaction.employees.save(
      Object.freeze({
        ...record,
        orphanedReferences: nextFlags,
        version: record.version + 1n,
        updatedAt: now,
      }),
      record.version,
    );
  }
}

class DefaultEmployeeService implements EmployeeService {
  constructor(private readonly runtime: WorkforceRuntime) {}

  // START_CONTRACT: createEmployee
  // INPUTS: An internal actor holding user:manage plus a validated employee/folder command and optional preferences.
  // OUTPUTS: The projected employee (permission-gated personal data) after employee + preferences commit together.
  // ERRORS: INVALID_INPUT for malformed fields/trainee without curator/parent problems; POLICY_VIOLATION for actor-kind, missing user:manage, planned-load without payroll:read; NOT_FOUND for cross-tenant reads; UNKNOWN_REFERENCE for user/position/relation targets; VERSION/HIERARCHY/TRANSACTION codes.
  // END_CONTRACT: createEmployee
  createEmployee = async (
    actorInput: WorkforceActor,
    input: CreateEmployeeInput,
  ): Promise<EmployeeView> => {
    const actor = requireActor(actorInput);
    requireInternalActor(actor);
    assertDirectoryManage(actor);
    const command = requirementRecord(input, "employee");
    if (hasOwn(command, "plannedDailyLoadMinutes")) {
      assertPlannedLoadAccess(actor);
    }
    const normalized = normalizeEmployeeCreate(command);
    return runInTransaction(this.runtime, async (transaction) => {
      const tenantId = actor.employerId;
      await assertCreateReferences(
        this.runtime,
        transaction,
        tenantId,
        normalized,
      );
      const now = currentTimestamp(this.runtime.clock);
      const record = buildEmployee(
        actor,
        normalized,
        nextId(this.runtime),
        now,
      );
      assertGroupShape(record);
      await transaction.employees.insert(record);
      const preferences = buildNotificationPreferences(
        actor,
        record.id,
        normalized.notificationPreferences,
        now,
      );
      await transaction.notificationPreferences.insert(preferences);
      logSafely(
        this.runtime.logger,
        "info",
        `${WORKFORCE_LOG_MARKERS.createEmployee} Employee created.`,
      );
      return projectEmployee(actor, record, this.runtime.logger);
    });
  };

  // START_CONTRACT: updateEmployee
  // INPUTS: An internal actor, a versioned patch and the target employee id.
  // OUTPUTS: The projected updated employee with recomputed access version and orphaned-reference flags.
  // ERRORS: INVALID_INPUT/POLICY_VIOLATION for field authority (privileged fields, payroll:read for the planned load, identity unlink); NOT_FOUND for unknown or cross-tenant employees; VERSION_CONFLICT, HIERARCHY_CYCLE, UNKNOWN_REFERENCE, TRANSACTION_FAILED.
  // END_CONTRACT: updateEmployee
  updateEmployee = async (
    actorInput: WorkforceActor,
    input: UpdateEmployeeInput,
  ): Promise<EmployeeView> => {
    const actor = requireActor(actorInput);
    requireInternalActor(actor);
    const command = requirementRecord(input, "employee");
    const employeeId = requireIdValue(command.employeeId, "employeeId");
    const expectedVersion = requireExpectedVersion(command.expectedVersion);
    return runInTransaction(this.runtime, async (transaction) => {
      const existing = await transaction.employees.findById(employeeId);
      if (existing === null || existing.tenantId !== actor.employerId) {
        failNotFound("employee");
      }
      if (existing.isDeleted) {
        failPolicy(
          "A soft-deleted employee cannot be updated; restore it first.",
          "employee.isDeleted",
          "deleted",
        );
      }
      await assertEmployeePatchAuthority(
        transaction,
        actor,
        existing,
        command,
      );
      const merged = mergeEmployeePatch(existing, command);
      await assertFinalEmployeeState(
        this.runtime,
        transaction,
        actor.employerId,
        existing,
        merged,
      );
      const orphanedReferences = await resolveOrphanedReferences(
        transaction,
        merged,
      );
      const updated = Object.freeze({
        ...merged,
        orphanedReferences,
        version: existing.version + 1n,
        accessVersion: nextAccessVersion(existing, merged),
        updatedAt: currentTimestamp(this.runtime.clock),
      });
      await transaction.employees.save(updated, expectedVersion);
      logSafely(
        this.runtime.logger,
        "info",
        `${WORKFORCE_LOG_MARKERS.updateEmployee} Employee updated.`,
      );
      return projectEmployee(actor, updated, this.runtime.logger);
    });
  };

  // START_CONTRACT: getEmployee
  // INPUTS: An internal actor and an employee id.
  // OUTPUTS: A permission-projected employee; personal data and identity references stay gated.
  // ERRORS: NOT_FOUND for an unknown or cross-tenant employee (no existence oracle); POLICY_VIOLATION for client actors.
  // END_CONTRACT: getEmployee
  getEmployee = async (
    actorInput: WorkforceActor,
    employeeIdInput: string,
  ): Promise<EmployeeView> => {
    const actor = requireActor(actorInput);
    requireInternalActor(actor);
    const employeeId = requireIdValue(employeeIdInput, "employeeId");
    return runRead(this.runtime, async (repositories) => {
      const record = await repositories.employees.findById(employeeId);
      if (record === null || record.tenantId !== actor.employerId) {
        failNotFound("employee");
      }
      return projectEmployee(actor, record, this.runtime.logger);
    });
  };

  // START_CONTRACT: listEmployees
  // INPUTS: An internal actor plus visibility options (deleted, dismissed, folder nodes).
  // OUTPUTS: A deterministically sorted, permission-projected directory listing.
  // ERRORS: POLICY_VIOLATION for client actors; INVALID_INPUT for malformed options.
  // END_CONTRACT: listEmployees
  listEmployees = async (
    actorInput: WorkforceActor,
    options: ListEmployeesOptions = {},
  ): Promise<readonly EmployeeView[]> => {
    const actor = requireActor(actorInput);
    requireInternalActor(actor);
    const optionRecord = requirementRecord(options, "options");
    const includeDeleted = optionalBoolean(
      optionRecord,
      "includeDeleted",
      false,
    );
    const includeDismissed = optionalBoolean(
      optionRecord,
      "includeDismissed",
      false,
    );
    const includeGroups = optionalBoolean(optionRecord, "includeGroups", false);
    return runRead(this.runtime, async (repositories) => {
      const records = await repositories.employees.listByTenant(
        actor.employerId,
      );
      const visible = records.filter((record) => {
        if (!includeGroups && record.isGroup) {
          return false;
        }
        if (!includeDeleted && record.isDeleted) {
          return false;
        }
        if (!includeDismissed && record.employmentStatus === "dismissed") {
          return false;
        }
        return true;
      });
      visible.sort(
        (left, right) =>
          compareStrings(left.lastName, right.lastName) ||
          compareStrings(left.firstName, right.firstName) ||
          compareStrings(left.id, right.id),
      );
      return Object.freeze(
        visible.map((record) =>
          projectEmployee(actor, record, this.runtime.logger),
        ),
      );
    });
  };

  // START_CONTRACT: softDeleteEmployee
  // INPUTS: An internal user:manage actor, an employee id and its expected version.
  // OUTPUTS: The soft-deleted projection; inbound manager/curator/deputy/parent references are flagged.
  // ERRORS: POLICY_VIOLATION for missing user:manage, an already deleted row or live child nodes; NOT_FOUND for unknown/cross-tenant rows; VERSION_CONFLICT, TRANSACTION_FAILED.
  // END_CONTRACT: softDeleteEmployee
  softDeleteEmployee = async (
    actorInput: WorkforceActor,
    input: SoftDeleteEmployeeInput,
  ): Promise<EmployeeView> => {
    const actor = requireActor(actorInput);
    requireInternalActor(actor);
    assertDirectoryManage(actor);
    const command = requirementRecord(input, "employee");
    const employeeId = requireIdValue(command.employeeId, "employeeId");
    const expectedVersion = requireExpectedVersion(command.expectedVersion);
    return runInTransaction(this.runtime, async (transaction) => {
      const existing = await transaction.employees.findById(employeeId);
      if (existing === null || existing.tenantId !== actor.employerId) {
        failNotFound("employee");
      }
      if (existing.isDeleted) {
        failPolicy(
          "The employee is already soft-deleted.",
          "employee.isDeleted",
          "deleted",
        );
      }
      const liveChildren = await findLiveChildren(
        transaction,
        existing.tenantId,
        existing.id,
      );
      if (liveChildren.length > 0) {
        failPolicy(
          "A catalog node with live child nodes cannot be soft-deleted; move or delete the children first.",
          "employeeId",
          "live-children",
        );
      }
      const now = currentTimestamp(this.runtime.clock);
      const updated = Object.freeze({
        ...existing,
        isDeleted: true,
        deletedAt: now,
        deletedBy: actor.id,
        version: existing.version + 1n,
        accessVersion: existing.accessVersion + 1,
        updatedAt: now,
      });
      await transaction.employees.save(updated, expectedVersion);
      await refreshInboundReferenceFlags(
        transaction,
        existing.tenantId,
        existing.id,
        now,
      );
      logSafely(
        this.runtime.logger,
        "info",
        `${WORKFORCE_LOG_MARKERS.deleteEmployee} Employee soft-deleted.`,
      );
      return projectEmployee(actor, updated, this.runtime.logger);
    });
  };

  // START_CONTRACT: restoreEmployee
  // INPUTS: An internal user:manage actor, a soft-deleted employee id and its expected version.
  // OUTPUTS: The restored projection with cleared orphan flags and a bumped access version.
  // ERRORS: POLICY_VIOLATION when the row is not deleted or the actor lacks user:manage; NOT_FOUND for unknown/cross-tenant rows; INVALID_INPUT for a trainee whose curator is gone or a duplicate live identity/source link; VERSION_CONFLICT.
  // END_CONTRACT: restoreEmployee
  restoreEmployee = async (
    actorInput: WorkforceActor,
    input: RestoreEmployeeInput,
  ): Promise<EmployeeView> => {
    const actor = requireActor(actorInput);
    requireInternalActor(actor);
    assertDirectoryManage(actor);
    const command = requirementRecord(input, "employee");
    const employeeId = requireIdValue(command.employeeId, "employeeId");
    const expectedVersion = requireExpectedVersion(command.expectedVersion);
    return runInTransaction(this.runtime, async (transaction) => {
      const existing = await transaction.employees.findById(employeeId);
      if (existing === null || existing.tenantId !== actor.employerId) {
        failNotFound("employee");
      }
      if (!existing.isDeleted) {
        failPolicy(
          "Only a soft-deleted employee can be restored.",
          "employee.isDeleted",
          "not-deleted",
        );
      }
      await assertUniqueUserReference(
        transaction,
        existing.tenantId,
        existing.userRef,
        existing.id,
      );
      await assertUniqueSourceCode(
        transaction,
        existing.tenantId,
        existing.sourceCode,
        existing.id,
      );
      const restoredBase = Object.freeze({
        ...existing,
        isDeleted: false,
        deletedAt: null,
        deletedBy: null,
      });
      const sanitized = await clearInactiveRelations(
        transaction,
        existing.tenantId,
        restoredBase,
      );
      await assertFinalEmployeeState(
        this.runtime,
        transaction,
        existing.tenantId,
        existing,
        sanitized,
      );
      const orphanedReferences = await resolveOrphanedReferences(
        transaction,
        sanitized,
      );
      const now = currentTimestamp(this.runtime.clock);
      const restored = Object.freeze({
        ...sanitized,
        orphanedReferences,
        version: existing.version + 1n,
        accessVersion: nextAccessVersion(existing, sanitized),
        updatedAt: now,
      });
      await transaction.employees.save(restored, expectedVersion);
      await refreshInboundReferenceFlags(
        transaction,
        existing.tenantId,
        existing.id,
        now,
      );
      logSafely(
        this.runtime.logger,
        "info",
        `${WORKFORCE_LOG_MARKERS.restoreEmployee} Employee restored.`,
      );
      return projectEmployee(actor, restored, this.runtime.logger);
    });
  };

  // START_CONTRACT: assertCanStartSession
  // INPUTS: Tenant id plus an employee id, an opaque user reference, or both, and optionally the live session access version.
  // OUTPUTS: The linked employee id and its access version (or null when the user has no workforce record); active employees pass.
  // ERRORS: POLICY_VIOLATION with reason access-version for a stale live session, then deleted/dismissed denials; NOT_FOUND for an unknown or cross-tenant employee id; INVALID_INPUT for an inconsistent id/userRef pair.
  // END_CONTRACT: assertCanStartSession
  assertCanStartSession = async (
    input: SessionStartCheckInput,
  ): Promise<SessionStartDecision> => {
    const command = requirementRecord(input, "sessionStart");
    const tenantId = requireIdValue(command.tenantId, "tenantId");
    const employeeIdValue = command.employeeId;
    const userRefValue = command.userRef;
    const hasEmployeeId =
      employeeIdValue !== undefined && employeeIdValue !== null;
    const hasUserRef = userRefValue !== undefined && userRefValue !== null;
    if (!hasEmployeeId && !hasUserRef) {
      failInvalid(
        "employeeId",
        "one of employeeId or userRef is required.",
      );
    }
    const employeeId = hasEmployeeId
      ? requireIdValue(employeeIdValue, "employeeId")
      : null;
    const userRef = hasUserRef
      ? requireIdValue(userRefValue, "userRef")
      : null;
    const sessionAccessVersion = optionalAccessVersionValue(
      command.accessVersion,
    );
    return runRead(this.runtime, async (repositories) => {
      let employee: Employee | null = null;
      if (employeeId !== null) {
        employee = await repositories.employees.findById(employeeId);
        if (
          employee === null ||
          employee.tenantId !== tenantId ||
          employee.isGroup
        ) {
          failNotFound("employee");
        }
        if (userRef !== null && employee.userRef !== userRef) {
          failInvalid(
            "userRef",
            "does not match the employee identity link.",
          );
        }
      } else if (userRef !== null) {
        employee = await repositories.employees.findByUserRef(
          tenantId,
          userRef,
        );
      }
      if (employee !== null) {
        if (
          sessionAccessVersion !== undefined &&
          sessionAccessVersion !== employee.accessVersion
        ) {
          failAccessVersion(sessionAccessVersion, employee.accessVersion);
        }
        if (employee.isDeleted) {
          failPolicy(
            "A soft-deleted employee cannot start a session.",
            "employee.isDeleted",
            "deleted",
          );
        }
        if (employee.employmentStatus === "dismissed") {
          failPolicy(
            "A dismissed employee cannot start a session.",
            "employee.employmentStatus",
            "dismissed",
          );
        }
      }
      logSafely(
        this.runtime.logger,
        "info",
        `${WORKFORCE_LOG_MARKERS.sessionStart} Session start evaluated.`,
      );
      return Object.freeze({
        employeeId: employee === null ? null : employee.id,
        accessVersion: employee === null ? null : employee.accessVersion,
      });
    });
  };
}

/**
 * A restored employee may still point at a relation or hierarchy target that was deleted meanwhile.
 * Manager and deputy links are cleared (no invariant depends on them); a parent folder is cleared
 * when it is gone, cross-tenant, deleted, no longer a folder or self-referencing; a trainee whose
 * curator is gone fails validation with the canonical curator error so the caller repairs the
 * relation explicitly.
 */
async function clearInactiveRelations(
  repositories: WorkforceRepositories,
  tenantId: string,
  record: Employee,
): Promise<Employee> {
  let managerId = record.managerId;
  let deputyId = record.deputyId;
  let curatorId = record.curatorId;
  let parentId = record.parentId;
  const manager = managerId === null
    ? null
    : await repositories.employees.findById(managerId);
  if (
    manager === null ||
    manager.tenantId !== tenantId ||
    !isActiveEmployee(manager)
  ) {
    managerId = null;
  }
  const deputy = deputyId === null
    ? null
    : await repositories.employees.findById(deputyId);
  if (
    deputy === null ||
    deputy.tenantId !== tenantId ||
    !isActiveEmployee(deputy)
  ) {
    deputyId = null;
  }
  const curator = curatorId === null
    ? null
    : await repositories.employees.findById(curatorId);
  if (
    curator === null ||
    curator.tenantId !== tenantId ||
    !isActiveEmployee(curator)
  ) {
    curatorId = null;
  }
  const parent = parentId === null
    ? null
    : await repositories.employees.findById(parentId);
  if (
    parent === null ||
    parent.tenantId !== tenantId ||
    parent.isDeleted ||
    !parent.isGroup ||
    parent.id === record.id
  ) {
    parentId = null;
  }
  return Object.freeze({
    ...record,
    managerId,
    deputyId,
    curatorId,
    parentId,
  });
}

// ---------------------------------------------------------------------------
// Notification preference service (permitted delivery window scheduling)
// ---------------------------------------------------------------------------

function resolveNotificationChannel(
  channel: NotificationChannel,
  enabled: boolean,
  addressConfigured: boolean,
  employeeActive: boolean,
  schedule: DeliveryWindowSchedule,
): NotificationChannelResolution {
  const reason: NotificationChannelUnavailableReason = !employeeActive
    ? "inactive"
    : !enabled
      ? "disabled"
      : !addressConfigured
        ? "missing-address"
        : "enabled";
  const available = reason === "enabled";
  // Legacy sends Telegram immediately (ОбщийЗадачи: ОтправитьСообщениеПользователю without
  // ДатаОтправки) while mail is scheduled with the computed ДатаОтправки.
  const scheduling: NotificationChannelScheduling =
    channel === "telegram" ? "immediate" : "delivery-window";
  if (!available) {
    return Object.freeze({
      channel,
      enabled,
      addressConfigured,
      available,
      reason,
      scheduling,
      deliveryState: "suppressed",
      nextEligibleAt: null,
      nextEligibleTime: null,
      dayOffset: null,
    });
  }
  if (scheduling === "immediate") {
    return Object.freeze({
      channel,
      enabled,
      addressConfigured,
      available,
      reason,
      scheduling,
      deliveryState: "immediate",
      nextEligibleAt: null,
      nextEligibleTime: null,
      dayOffset: null,
    });
  }
  const immediate = schedule.minutesUntilEligible === 0;
  return Object.freeze({
    channel,
    enabled,
    addressConfigured,
    available,
    reason,
    scheduling,
    deliveryState: immediate ? "immediate" : "scheduled",
    nextEligibleAt: schedule.nextEligibleAt,
    nextEligibleTime: formatMinutesOfDay(schedule.nextEligibleMinute),
    dayOffset: schedule.dayOffset,
  });
}

class DefaultNotificationPreferenceService
  implements NotificationPreferenceService {
  constructor(private readonly runtime: WorkforceRuntime) {}

  // START_CONTRACT: getNotificationPreferences
  // INPUTS: An internal actor and an employee id.
  // OUTPUTS: The employee's notification preferences with normalized delivery windows.
  // ERRORS: NOT_FOUND for unknown/cross-tenant employees or missing preferences; POLICY_VIOLATION for client actors or an unrelated actor.
  // END_CONTRACT: getNotificationPreferences
  getNotificationPreferences = async (
    actorInput: WorkforceActor,
    employeeIdInput: string,
  ): Promise<NotificationPreferenceView> => {
    const actor = requireActor(actorInput);
    requireInternalActor(actor);
    const employeeId = requireIdValue(employeeIdInput, "employeeId");
    return runRead(this.runtime, async (repositories) => {
      const employee = await repositories.employees.findById(employeeId);
      if (employee === null || employee.tenantId !== actor.employerId) {
        failNotFound("employee");
      }
      await assertPreferenceReadAccess(repositories, actor, employee);
      const preferences =
        await repositories.notificationPreferences.findByEmployeeId(
          employeeId,
        );
      if (preferences === null) {
        failNotFound("notificationPreferences", "employeeId");
      }
      return viewNotificationPreferences(preferences);
    });
  };

  // START_CONTRACT: updateNotificationPreferences
  // INPUTS: An internal self/administrator actor, the employee id, expected version and preference patch.
  // OUTPUTS: The updated preferences with merged/normalized delivery windows and a bumped version.
  // ERRORS: NOT_FOUND for unknown/cross-tenant rows; POLICY_VIOLATION for client actors, unrelated actors or a deleted employee; INVALID_INPUT for malformed windows; VERSION_CONFLICT, TRANSACTION_FAILED.
  // END_CONTRACT: updateNotificationPreferences
  updateNotificationPreferences = async (
    actorInput: WorkforceActor,
    input: UpdateNotificationPreferencesInput,
  ): Promise<NotificationPreferenceView> => {
    const actor = requireActor(actorInput);
    requireInternalActor(actor);
    const command = requirementRecord(
      input,
      "notificationPreferences",
    );
    const employeeId = requireIdValue(command.employeeId, "employeeId");
    const expectedVersion = requireExpectedVersion(command.expectedVersion);
    return runInTransaction(this.runtime, async (transaction) => {
      const employee = await transaction.employees.findById(employeeId);
      if (employee === null || employee.tenantId !== actor.employerId) {
        failNotFound("employee");
      }
      if (employee.isDeleted) {
        failPolicy(
          "Notification preferences of a soft-deleted employee cannot change.",
          "employee.isDeleted",
          "deleted",
        );
      }
      assertPreferenceUpdateAccess(actor, employee);
      const existing =
        await transaction.notificationPreferences.findByEmployeeId(
          employeeId,
        );
      if (existing === null) {
        failNotFound("notificationPreferences", "employeeId");
      }
      const merged = mergeNotificationPreferences(existing, command);
      const updated = Object.freeze({
        ...merged,
        version: existing.version + 1n,
        updatedAt: currentTimestamp(this.runtime.clock),
        updatedBy: actor.id,
      });
      await transaction.notificationPreferences.save(
        updated,
        expectedVersion,
      );
      logSafely(
        this.runtime.logger,
        "info",
        `${WORKFORCE_LOG_MARKERS.updatePreferences} Notification preferences updated.`,
      );
      return viewNotificationPreferences(updated);
    });
  };

  // START_CONTRACT: resolveEffectiveSchedule
  // INPUTS: An employee id and an optional evaluation instant; the injected business-time port supplies the timezone.
  // OUTPUTS: Deterministic per-channel delivery state, normalized permitted windows, absolute nextEligibleAt, digest information.
  // ERRORS: WORKFORCEDIRECTORY_NOT_FOUND for unknown employees or preferences; INVALID_INPUT for an invalid instant.
  // END_CONTRACT: resolveEffectiveSchedule
  // START_BLOCK_RESOLVE_CHANNELS
  resolveEffectiveSchedule = async (
    employeeIdInput: string,
    at?: Date,
  ): Promise<EffectiveNotificationSchedule> => {
    const employeeId = requireIdValue(employeeIdInput, "employeeId");
    const businessTime = this.runtime.businessTime;
    const instant =
      at === undefined ? businessTime.now() : requireDate(at, "at");
    let zoned: ZonedTimeParts;
    try {
      zoned = businessTime.toZonedTime(instant);
    } catch (error) {
      if (error instanceof WorkforceDirectoryError) {
        throw error;
      }
      throw new WorkforceDirectoryError(
        "WORKFORCEDIRECTORY_INVALID_INPUT",
        "The injected business-time port could not interpret the instant.",
        { field: "at", cause: error },
      );
    }
    // Local minute boundary of the evaluation instant: scheduled instants must snap to the window
    // start minute, never carry the evaluation second/millisecond forward.
    const minuteStart = new Date(
      instant.getTime() -
        zoned.second * 1_000 -
        instant.getMilliseconds(),
    );
    return runRead(this.runtime, async (repositories) => {
      const employee = await repositories.employees.findById(employeeId);
      if (employee === null) {
        failNotFound("employee");
      }
      const preferences =
        await repositories.notificationPreferences.findByEmployeeId(
          employeeId,
        );
      if (preferences === null) {
        failNotFound("notificationPreferences", "employeeId");
      }
      const employeeActive = isActiveEmployee(employee);
      const windowSchedule = resolveDeliveryWindowSchedule(
        preferences.deliveryWindows,
        zoned.minutesOfDay,
        instant,
        minuteStart,
      );
      const channelDetails: NotificationChannelResolution[] = [
        resolveNotificationChannel(
          "email",
          preferences.commentEmail,
          employee.mailboxRef !== null,
          employeeActive,
          windowSchedule,
        ),
        resolveNotificationChannel(
          "telegram",
          preferences.commentTelegram,
          employee.telegramAccount !== null,
          employeeActive,
          windowSchedule,
        ),
      ];
      const availableDetails = channelDetails.filter(
        (detail) => detail.available,
      );
      const channels = availableDetails.map((detail) => detail.channel);
      const deliveryState: NotificationDeliveryState =
        availableDetails.length === 0
          ? "suppressed"
          : availableDetails.every(
                (detail) => detail.deliveryState === "immediate",
              )
            ? "immediate"
            : "scheduled";
      // The schedule-level nextEligibleAt is the first instant a channel must wait for.
      const waitingInstants = availableDetails
        .filter((detail) => detail.deliveryState === "scheduled")
        .map((detail) => detail.nextEligibleAt)
        .filter((value): value is UtcTimestamp => value !== null);
      waitingInstants.sort(compareStrings);
      const nextEligibleAt = waitingInstants[0] ?? null;
      const digestMinute = preferences.dailyDigestMinute;
      const digestInsideWindow =
        digestMinute !== null &&
        preferences.deliveryWindows.some((window) =>
          isMinuteInWindow(digestMinute, window),
        );
      logSafely(
        this.runtime.logger,
        "info",
        `${WORKFORCE_LOG_MARKERS.resolveChannels} Effective notification schedule resolved.`,
      );
      return Object.freeze({
        employeeId: employee.id,
        timeZone: zoned.timeZone,
        evaluatedAt: toUtcTimestamp(instant),
        localDate: zoned.isoDate,
        localTime: formatMinutesOfDay(zoned.minutesOfDay),
        minutesOfDay: zoned.minutesOfDay,
        employeeActive,
        channels: Object.freeze(channels),
        channelDetails: Object.freeze(channelDetails),
        deliveryWindow: Object.freeze({
          windows: Object.freeze(
            preferences.deliveryWindows.map((window) =>
              deliveryWindowView(window),
            ),
          ),
          activeWindow:
            windowSchedule.activeWindow === null
              ? null
              : deliveryWindowView(windowSchedule.activeWindow),
          inside: windowSchedule.minutesUntilEligible === 0,
          nextEligibleAt: windowSchedule.nextEligibleAt,
          nextEligibleMinute: windowSchedule.nextEligibleMinute,
          nextEligibleTime: formatMinutesOfDay(
            windowSchedule.nextEligibleMinute,
          ),
          dayOffset: windowSchedule.dayOffset,
        }),
        dailyDigest: Object.freeze({
          configuredMinute: digestMinute,
          effectiveMinute: digestMinute,
          effectiveTime:
            digestMinute === null
              ? null
              : formatMinutesOfDay(digestMinute),
          withinDeliveryWindow: digestInsideWindow,
        }),
        deliveryState,
        nextEligibleAt,
        suppressed: channels.length === 0,
      });
    });
  };
  // END_BLOCK_RESOLVE_CHANNELS
}

// ---------------------------------------------------------------------------
// Curator and deputy resolvers
// ---------------------------------------------------------------------------

class DefaultCuratorResolver implements CuratorResolver {
  constructor(private readonly runtime: WorkforceRuntime) {}

  // START_CONTRACT: resolveCurator
  // INPUTS: An employee id (trainee or any curator-linked employee).
  // OUTPUTS: The explicit curator when active, otherwise an explicitly marked manager fallback; fallbackApplied is always set.
  // ERRORS: NOT_FOUND for an unknown employee; INVALID_INPUT for a malformed id.
  // END_CONTRACT: resolveCurator
  resolveCurator = async (
    employeeIdInput: string,
  ): Promise<CuratorResolution> => {
    const employeeId = requireIdValue(employeeIdInput, "employeeId");
    return runRead(this.runtime, async (repositories) => {
      const target = await repositories.employees.findById(employeeId);
      if (target === null) {
        failNotFound("employee");
      }
      // START_BLOCK_RESOLVE_RELATION
      const resolution = await this.resolveInRepositories(
        repositories,
        target,
      );
      logSafely(
        this.runtime.logger,
        "info",
        `${WORKFORCE_LOG_MARKERS.resolveCurator} Curator relation resolved.`,
      );
      return resolution;
      // END_BLOCK_RESOLVE_RELATION
    });
  };

  // START_CONTRACT: authorizeTraineeWork
  // INPUTS: A validated actor, an employee id and one canonical permission (default task:read).
  // OUTPUTS: A grant for the configured curator, an active manager ancestor or an administrator, with configuredCuratorId and fallbackApplied attribution.
  // ERRORS: POLICY_VIOLATION for non-canonical/unheld permissions, tenant mismatch, relation denial or fallback-only authorization; NOT_FOUND for an unknown employee.
  // END_CONTRACT: authorizeTraineeWork
  authorizeTraineeWork = async (
    actorInput: WorkforceActor,
    employeeIdInput: string,
    permissionInput: WorkforcePermission = "task:read",
  ): Promise<TraineeWorkGrant> => {
    const actor = requireActor(actorInput);
    requireInternalActor(actor);
    const permission = requireCanonicalPermission(permissionInput);
    if (!actorHasPermission(actor, permission)) {
      failPolicy(
        "The actor does not hold the canonical permission required for this work.",
        "permission",
        "permission",
      );
    }
    const employeeId = requireIdValue(employeeIdInput, "employeeId");
    return runRead(this.runtime, async (repositories) => {
      const target = await repositories.employees.findById(employeeId);
      if (target === null || target.tenantId !== actor.employerId) {
        failNotFound("employee");
      }
      // START_BLOCK_RESOLVE_RELATION
      const resolution = await this.resolveInRepositories(
        repositories,
        target,
      );
      logSafely(
        this.runtime.logger,
        "info",
        `${WORKFORCE_LOG_MARKERS.resolveCurator} Curator relation resolved.`,
      );
      let relation: TraineeWorkRelation;
      if (actorHasRole(actor, "administrator")) {
        relation = "administrator";
      } else {
        const actorEmployee = await findActorEmployee(repositories, actor);
        if (actorEmployee === null || !isActiveEmployee(actorEmployee)) {
          failPolicy(
            "The actor has no active employee relationship to this employee.",
            "actor",
            "relationship",
          );
        }
        const explicitCurator = await this.resolveConfiguredCurator(
          repositories,
          target,
        );
        if (explicitCurator !== null && explicitCurator.id === actorEmployee.id) {
          // Legacy УправлениеДоступом.ПолучитьДоступныхСотрудниковКуратору: ANY employee whose
          // configured Куратор is the actor, not only trainees.
          relation = "curator";
        } else if (
          await isManagerAncestor(repositories, actorEmployee.id, target)
        ) {
          // Independently verified modelled relation, not a curator substitution.
          relation = "manager";
        } else if (
          resolution.fallbackApplied &&
          resolution.curatorId === actorEmployee.id
        ) {
          failPolicy(
            "A substituted curator relation never authorizes work.",
            "actor",
            "fallback-relation",
          );
        } else {
          failPolicy(
            "The actor is neither the configured curator nor an active manager ancestor.",
            "actor",
            "relationship",
          );
        }
      }
      return Object.freeze({
        employeeId: target.id,
        permission,
        relation,
        curatorUserRef: resolution.curatorUserRef,
        configuredCuratorId: target.curatorId,
        fallbackApplied: resolution.fallbackApplied,
      });
      // END_BLOCK_RESOLVE_RELATION
    });
  };

  /** Only the configured, still active curator; never a substituted relation. */
  private resolveConfiguredCurator = async (
    repositories: WorkforceRepositories,
    target: Employee,
  ): Promise<Employee | null> => {
    if (target.curatorId === null || target.curatorId === target.id) {
      return null;
    }
    const candidate = await repositories.employees.findById(target.curatorId);
    if (
      candidate === null ||
      candidate.tenantId !== target.tenantId ||
      !isActiveEmployee(candidate)
    ) {
      return null;
    }
    return candidate;
  };

  private resolveInRepositories = async (
    repositories: WorkforceRepositories,
    target: Employee,
  ): Promise<CuratorResolution> => {
    const explicit = await this.resolveConfiguredCurator(repositories, target);
    if (explicit !== null) {
      return Object.freeze({
        employeeId: target.id,
        curatorId: explicit.id,
        curatorUserRef: explicit.userRef,
        relation: "explicit",
        configuredCuratorId: target.curatorId,
        fallbackApplied: false,
      });
    }
    const manager = await resolveActiveManager(repositories, target);
    if (manager !== null) {
      return Object.freeze({
        employeeId: target.id,
        curatorId: manager.id,
        curatorUserRef: manager.userRef,
        relation: "manager",
        configuredCuratorId: target.curatorId,
        fallbackApplied: target.curatorId !== null,
      });
    }
    return Object.freeze({
      employeeId: target.id,
      curatorId: null,
      curatorUserRef: null,
      relation: "none",
      configuredCuratorId: target.curatorId,
      fallbackApplied: target.curatorId !== null,
    });
  };
}

class DefaultDeputyResolver implements DeputyResolver {
  constructor(private readonly runtime: WorkforceRuntime) {}

  // START_CONTRACT: resolveDeputy
  // INPUTS: An employee id.
  // OUTPUTS: The configured active deputy, otherwise an explicitly marked manager/curator fallback; fallbackApplied is always set.
  // ERRORS: NOT_FOUND for an unknown employee; INVALID_INPUT for a malformed id.
  // END_CONTRACT: resolveDeputy
  resolveDeputy = async (
    employeeIdInput: string,
  ): Promise<DeputyResolution> => {
    const employeeId = requireIdValue(employeeIdInput, "employeeId");
    return runRead(this.runtime, async (repositories) => {
      const target = await repositories.employees.findById(employeeId);
      if (target === null) {
        failNotFound("employee");
      }
      const configuredDeputyId = target.deputyId;
      const direct = await this.resolveActiveTarget(
        repositories,
        target,
        configuredDeputyId,
      );
      let resolution: DeputyResolution;
      if (direct !== null) {
        resolution = Object.freeze({
          employeeId: target.id,
          deputyId: direct.id,
          deputyUserRef: direct.userRef,
          relation: "direct",
          configuredDeputyId,
          fallbackApplied: false,
        });
      } else {
        const manager = await resolveActiveManager(repositories, target);
        if (manager !== null) {
          resolution = Object.freeze({
            employeeId: target.id,
            deputyId: manager.id,
            deputyUserRef: manager.userRef,
            relation: "manager",
            configuredDeputyId,
            fallbackApplied: configuredDeputyId !== null,
          });
        } else {
          const curator = await this.resolveActiveTarget(
            repositories,
            target,
            target.curatorId,
          );
          resolution =
            curator === null
              ? Object.freeze({
                  employeeId: target.id,
                  deputyId: null,
                  deputyUserRef: null,
                  relation: "none",
                  configuredDeputyId,
                  fallbackApplied: configuredDeputyId !== null,
                })
              : Object.freeze({
                  employeeId: target.id,
                  deputyId: curator.id,
                  deputyUserRef: curator.userRef,
                  relation: "curator",
                  configuredDeputyId,
                  fallbackApplied: configuredDeputyId !== null,
                });
        }
      }
      logSafely(
        this.runtime.logger,
        "info",
        `${WORKFORCE_LOG_MARKERS.resolveDeputy} Deputy relation resolved.`,
      );
      return resolution;
    });
  };

  private resolveActiveTarget = async (
    repositories: WorkforceRepositories,
    target: Employee,
    reference: string | null,
  ): Promise<Employee | null> => {
    if (reference === null || reference === target.id) {
      return null;
    }
    const candidate = await repositories.employees.findById(reference);
    if (
      candidate === null ||
      candidate.tenantId !== target.tenantId ||
      !isActiveEmployee(candidate)
    ) {
      return null;
    }
    return candidate;
  };
}

// ---------------------------------------------------------------------------
// In-memory adapter
// ---------------------------------------------------------------------------

interface WorkforceState {
  readonly employees: Map<string, Employee>;
  readonly notificationPreferences: Map<string, NotificationPreference>;
}

export interface WorkforceSnapshot {
  readonly employees: readonly Employee[];
  readonly notificationPreferences: readonly NotificationPreference[];
}

export interface InMemoryWorkforceStoreOptions {
  readonly logger?: DatabaseLogger;
}

function emptyState(): WorkforceState {
  return {
    employees: new Map(),
    notificationPreferences: new Map(),
  };
}

function cloneState(state: WorkforceState): WorkforceState {
  return {
    employees: new Map(state.employees),
    notificationPreferences: new Map(state.notificationPreferences),
  };
}

/**
 * Uniqueness applies to live rows only so a soft-deleted predecessor never blocks a rehire or a
 * restore; the deleted row keeps its historical identity link.
 */
function assertUniqueEmployeeFields(
  state: WorkforceState,
  record: Employee,
): void {
  if (record.isDeleted) {
    return;
  }
  for (const other of state.employees.values()) {
    if (other.id === record.id || other.isDeleted) {
      continue;
    }
    if (other.tenantId !== record.tenantId) {
      continue;
    }
    if (record.userRef !== null && other.userRef === record.userRef) {
      failInvalid(
        "userRef",
        "must not link the same identity user to more than one live employee.",
      );
    }
    if (
      record.sourceCode !== null &&
      other.sourceCode === record.sourceCode
    ) {
      failInvalid("sourceCode", "must be unique within the tenant.");
    }
  }
}

function saveVersioned<TRecord extends {
  readonly tenantId: string;
  readonly version: bigint;
}>(
  map: Map<string, TRecord>,
  key: string,
  record: TRecord,
  expectedVersion: bigint,
  entity: string,
  beforeStore?: (existing: TRecord, next: TRecord) => void,
): void {
  const existing = map.get(key);
  if (existing === undefined) {
    failNotFound(entity);
  }
  if (existing.tenantId !== record.tenantId) {
    failPolicy(
      "The record belongs to a different tenant.",
      "tenantId",
      "tenant",
    );
  }
  if (existing.version !== expectedVersion) {
    failVersionConflict(entity, expectedVersion, existing.version);
  }
  if (record.version !== existing.version + 1n) {
    failInvalid("version", "must advance exactly one version.");
  }
  beforeStore?.(existing, record);
  map.set(key, record);
}

/** Prefers a live row so a rehire never evaluates a deleted predecessor in the login gate. */
function findByUserRefInState(
  state: WorkforceState,
  tenantId: string,
  userRef: string,
): Employee | null {
  let deletedMatch: Employee | null = null;
  for (const record of state.employees.values()) {
    if (record.tenantId !== tenantId || record.userRef !== userRef) {
      continue;
    }
    if (!record.isDeleted) {
      return record;
    }
    deletedMatch ??= record;
  }
  return deletedMatch;
}

function readOnlyWriteGuard(): never {
  throw new WorkforceDirectoryError(
    "WORKFORCEDIRECTORY_POLICY_VIOLATION",
    "The injected repository access is read-only.",
    { field: "transaction", reason: "read-only" },
  );
}

/** Committed-state read access: no clone, no commit and no mutating repository method. */
function createReadOnlyRepositories(
  state: WorkforceState,
): WorkforceRepositories {
  const employees: EmployeeRepository = Object.freeze({
    findById: async (recordId: string): Promise<Employee | null> =>
      state.employees.get(recordId) ?? null,
    findByUserRef: async (
      tenantId: string,
      userRef: string,
    ): Promise<Employee | null> => findByUserRefInState(state, tenantId, userRef),
    findBySourceCode: async (
      tenantId: string,
      sourceCode: string,
    ): Promise<Employee | null> => {
      for (const record of state.employees.values()) {
        if (
          record.tenantId === tenantId &&
          record.sourceCode === sourceCode &&
          !record.isDeleted
        ) {
          return record;
        }
      }
      return null;
    },
    listByTenant: async (
      tenantId: string,
    ): Promise<readonly Employee[]> =>
      Object.freeze(
        [...state.employees.values()].filter(
          (record) => record.tenantId === tenantId,
        ),
      ),
    insert: async (): Promise<void> => readOnlyWriteGuard(),
    save: async (): Promise<void> => readOnlyWriteGuard(),
  });
  const notificationPreferences: NotificationPreferenceRepository =
    Object.freeze({
      findByEmployeeId: async (
        employeeId: string,
      ): Promise<NotificationPreference | null> =>
        state.notificationPreferences.get(employeeId) ?? null,
      insert: async (): Promise<void> => readOnlyWriteGuard(),
      save: async (): Promise<void> => readOnlyWriteGuard(),
    });
  return Object.freeze({ employees, notificationPreferences });
}

function createInMemoryTransaction(
  state: WorkforceState,
  id: string,
): WorkforceTransaction {
  const employees: EmployeeRepository = Object.freeze({
    findById: async (recordId: string): Promise<Employee | null> =>
      state.employees.get(recordId) ?? null,
    findByUserRef: async (
      tenantId: string,
      userRef: string,
    ): Promise<Employee | null> => findByUserRefInState(state, tenantId, userRef),
    findBySourceCode: async (
      tenantId: string,
      sourceCode: string,
    ): Promise<Employee | null> => {
      for (const record of state.employees.values()) {
        if (
          record.tenantId === tenantId &&
          record.sourceCode === sourceCode &&
          !record.isDeleted
        ) {
          return record;
        }
      }
      return null;
    },
    listByTenant: async (
      tenantId: string,
    ): Promise<readonly Employee[]> =>
      Object.freeze(
        [...state.employees.values()].filter(
          (record) => record.tenantId === tenantId,
        ),
      ),
    insert: async (record: Employee): Promise<void> => {
      if (state.employees.has(record.id)) {
        failInvalid("id", "must be unique.");
      }
      assertUniqueEmployeeFields(state, record);
      state.employees.set(record.id, record);
    },
    save: async (
      record: Employee,
      expectedVersion: bigint,
    ): Promise<void> => {
      saveVersioned(
        state.employees,
        record.id,
        record,
        expectedVersion,
        "employee",
        (_existing, nextRecord) => {
          assertUniqueEmployeeFields(state, nextRecord);
        },
      );
    },
  });

  const notificationPreferences: NotificationPreferenceRepository =
    Object.freeze({
      findByEmployeeId: async (
        employeeId: string,
      ): Promise<NotificationPreference | null> =>
        state.notificationPreferences.get(employeeId) ?? null,
      insert: async (record: NotificationPreference): Promise<void> => {
        const employee = state.employees.get(record.employeeId);
        if (employee === undefined) {
          failInvalid(
            "employeeId",
            "must reference an existing employee.",
          );
        }
        if (employee.tenantId !== record.tenantId) {
          failPolicy(
            "The record belongs to a different tenant.",
            "tenantId",
            "tenant",
          );
        }
        if (state.notificationPreferences.has(record.employeeId)) {
          failInvalid(
            "employeeId",
            "must have at most one notification preference record.",
          );
        }
        state.notificationPreferences.set(record.employeeId, record);
      },
      save: async (
        record: NotificationPreference,
        expectedVersion: bigint,
      ): Promise<void> => {
        const employee = state.employees.get(record.employeeId);
        if (employee === undefined) {
          failInvalid(
            "employeeId",
            "must reference an existing employee.",
          );
        }
        saveVersioned(
          state.notificationPreferences,
          record.employeeId,
          record,
          expectedVersion,
          "notificationPreferences",
        );
      },
    });

  return Object.freeze({
    id,
    employees,
    notificationPreferences,
  });
}

/**
 * In-memory adapter for tests and local composition. Writes clone the whole state, commit by
 * swapping the clone and roll back by discarding it. The adapter is a single writer: a nested
 * `run()` (or a concurrent one) is rejected with reason `transaction-busy` instead of queueing and
 * deadlocking. Reads use `read()` and never open a write transaction.
 */
export class InMemoryWorkforceStore
  implements WorkforceTransactionManager {
  #state: WorkforceState = emptyState();
  #writing = false;
  #transactionCounter = 0;
  readonly #logger: DatabaseLogger;

  constructor(options: InMemoryWorkforceStoreOptions = {}) {
    this.#logger = resolveLogger(options.logger);
  }

  // START_CONTRACT: InMemoryWorkforceStore.run
  // INPUTS: A write operation over a transactional repository set.
  // OUTPUTS: The operation result after the draft state is committed atomically.
  // ERRORS: INVALID_INPUT for a non-function operation or a nested/concurrent run (reason transaction-busy); any typed service error, with rollback and a rollback marker.
  // END_CONTRACT: InMemoryWorkforceStore.run
  run = async <TResult>(
    operation: (transaction: WorkforceTransaction) => Promise<TResult>,
  ): Promise<TResult> => {
    if (typeof operation !== "function") {
      failInvalid("operation", "must be a function.");
    }
    if (this.#writing) {
      throw new WorkforceDirectoryError(
        "WORKFORCEDIRECTORY_INVALID_INPUT",
        "A nested or concurrent write transaction is not supported.",
        { field: "transactions", reason: "transaction-busy" },
      );
    }
    this.#writing = true;
    const draft = cloneState(this.#state);
    this.#transactionCounter += 1;
    try {
      const result = await operation(
        createInMemoryTransaction(
          draft,
          `tx-${this.#transactionCounter}`,
        ),
      );
      this.#state = draft;
      logSafely(
        this.#logger,
        "info",
        `${WORKFORCE_LOG_MARKERS.commit} Transaction committed.`,
      );
      return result;
    } catch (error) {
      logSafely(
        this.#logger,
        "info",
        `${WORKFORCE_LOG_MARKERS.rollback} Transaction rolled back.`,
      );
      throw error;
    } finally {
      this.#writing = false;
    }
  };

  // START_CONTRACT: InMemoryWorkforceStore.read
  // INPUTS: A read operation over read-only repositories.
  // OUTPUTS: The operation result computed from committed state; no clone, commit or marker.
  // ERRORS: INVALID_INPUT for a non-function operation; POLICY_VIOLATION (reason read-only) if the operation attempts a write.
  // END_CONTRACT: InMemoryWorkforceStore.read
  read = async <TResult>(
    operation: (repositories: WorkforceRepositories) => Promise<TResult>,
  ): Promise<TResult> => {
    if (typeof operation !== "function") {
      failInvalid("operation", "must be a function.");
    }
    return operation(createReadOnlyRepositories(this.#state));
  };

  // START_CONTRACT: InMemoryWorkforceStore.snapshot
  // INPUTS: None.
  // OUTPUTS: A frozen copy of the committed employees and notification preferences.
  // ERRORS: None.
  // END_CONTRACT: InMemoryWorkforceStore.snapshot
  snapshot = (): WorkforceSnapshot =>
    Object.freeze({
      employees: Object.freeze([...this.#state.employees.values()]),
      notificationPreferences: Object.freeze([
        ...this.#state.notificationPreferences.values(),
      ]),
    });
}

// START_CONTRACT: createInMemoryWorkforceStore
// INPUTS: An optional injected logger.
// OUTPUTS: A single-writer in-memory transaction manager for tests and local composition.
// ERRORS: WORKFORCEDIRECTORY_INVALID_INPUT for a malformed logger.
// END_CONTRACT: createInMemoryWorkforceStore
export function createInMemoryWorkforceStore(
  options: InMemoryWorkforceStoreOptions = {},
): InMemoryWorkforceStore {
  return new InMemoryWorkforceStore(options);
}

// ---------------------------------------------------------------------------
// Composition
// ---------------------------------------------------------------------------

function resolveClock(clock: Clock | undefined): Clock {
  if (clock === undefined) {
    return SYSTEM_CLOCK;
  }
  if (
    clock === null ||
    typeof clock !== "object" ||
    typeof clock.now !== "function"
  ) {
    failInvalid("clock", "must provide a now() function.");
  }
  return Object.freeze({ now: clock.now.bind(clock) });
}

function resolveLogger(
  logger: DatabaseLogger | undefined,
): DatabaseLogger {
  if (logger === undefined) {
    return Object.freeze({ info: () => undefined });
  }
  if (
    logger === null ||
    typeof logger !== "object" ||
    typeof logger.info !== "function"
  ) {
    failInvalid("logger", "must provide an info() function.");
  }
  return logger;
}

function defaultIdGenerator(): string {
  const cryptoApi = globalThis.crypto;
  if (
    cryptoApi === undefined ||
    typeof cryptoApi.randomUUID !== "function"
  ) {
    throw new WorkforceDirectoryError(
      "WORKFORCEDIRECTORY_INVALID_INPUT",
      "A secure UUID generator is required.",
      { field: "idGenerator" },
    );
  }
  return cryptoApi.randomUUID();
}

function resolveIdGenerator(
  idGenerator: IdGenerator | undefined,
): IdGenerator {
  if (idGenerator === undefined) {
    return defaultIdGenerator;
  }
  if (typeof idGenerator !== "function") {
    failInvalid("idGenerator", "must be a function.");
  }
  return idGenerator;
}

function resolveIdentityUsers(
  port: IdentityUserReferencePort | undefined,
): IdentityUserReferencePort {
  if (port === undefined) {
    return Object.freeze({
      exists: async (): Promise<boolean> => false,
    });
  }
  if (
    port === null ||
    typeof port !== "object" ||
    typeof port.exists !== "function"
  ) {
    failInvalid("identityUsers", "must provide an exists() function.");
  }
  return port;
}

function resolvePositions(
  port: PositionReferencePort | undefined,
): PositionReferencePort {
  if (port === undefined) {
    return Object.freeze({
      exists: async (): Promise<boolean> => false,
    });
  }
  if (
    port === null ||
    typeof port !== "object" ||
    typeof port.exists !== "function"
  ) {
    failInvalid("positions", "must provide an exists() function.");
  }
  return port;
}

function resolveBusinessTime(
  port: WorkforceBusinessTimePort | undefined,
  timeZone: string | undefined,
  clock: Clock,
): WorkforceBusinessTimePort {
  if (port !== undefined) {
    if (
      port === null ||
      typeof port !== "object" ||
      typeof port.timeZone !== "string" ||
      typeof port.now !== "function" ||
      typeof port.toZonedTime !== "function"
    ) {
      failInvalid(
        "businessTime",
        "must provide timeZone, now() and toZonedTime().",
      );
    }
    return port;
  }
  const zone =
    timeZone === undefined
      ? "Europe/Moscow"
      : requireBoundedString(timeZone, "timeZone", 128);
  return createBusinessTimePort({ timeZone: zone, clock });
}

// START_CONTRACT: createWorkforceDirectory
// INPUTS: Injected transaction manager (write + read), clock, logger, id generator, business-time and reference ports.
// OUTPUTS: A frozen WorkforceDirectory facade; no global connection, clock or logger is resolved.
// ERRORS: WORKFORCEDIRECTORY_INVALID_INPUT for missing or malformed injected ports.
// END_CONTRACT: createWorkforceDirectory
export function createWorkforceDirectory(
  options: CreateWorkforceDirectoryOptions,
): WorkforceDirectory {
  if (options === null || typeof options !== "object") {
    failInvalid("options", "must be an object.");
  }
  const transactions = options.transactions;
  if (
    transactions === null ||
    typeof transactions !== "object" ||
    typeof transactions.run !== "function" ||
    typeof transactions.read !== "function"
  ) {
    failInvalid(
      "transactions",
      "must provide run() and read() functions.",
    );
  }
  const clock = resolveClock(options.clock);
  const runtime: WorkforceRuntime = Object.freeze({
    transactions,
    clock,
    logger: resolveLogger(options.logger),
    idGenerator: resolveIdGenerator(options.idGenerator),
    businessTime: resolveBusinessTime(
      options.businessTime,
      options.timeZone,
      clock,
    ),
    identityUsers: resolveIdentityUsers(options.identityUsers),
    positions: resolvePositions(options.positions),
  });
  return Object.freeze({
    employees: new DefaultEmployeeService(runtime),
    notificationPreferences: new DefaultNotificationPreferenceService(
      runtime,
    ),
    curators: new DefaultCuratorResolver(runtime),
    deputies: new DefaultDeputyResolver(runtime),
  });
}
