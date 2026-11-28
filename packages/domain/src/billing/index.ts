// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Manage LUVr documents, billing lines, dated rates, earned/billed totals and paid RFC closure.
// SCOPE: Tenant-scoped, versioned ЛистУчета aggregate derived from Document.ЛистУчета (Posting=Allow,
//        RealTimePosting=Allow, RegisterRecords ПотериПоЛУВРДетали/ПотериПоЛУВР/ОплатаПоRFC and
//        InformationRegister.ЛистУчета): the canonical ТипыЛистовУчета (Первичка, Коррекционный,
//        ДляАкта) and СтатусыРасчетов (Черновик, Согласование, Согласован, ВыставленСчет, Оплачен,
//        НеОплачен) value sets, client/project/author/responsible, acceptance period, document date,
//        approval/invoice/payment dates, account/order strings, source code/UUID, optimistic version,
//        soft deletion and one immutable history snapshot per write; the six dump tabular sections that
//        carry billable work (Задачи, ЗадачиПоПроектам, Задания) and explicitly non-billable work
//        (ЗадачиНеоплачиваемые, ЗадачиПоПроектамНеоплачиваемые, ЗаданияНеоплачиваемые) plus the Облака
//        section; exact bigint-backed decimal earned/billed totals with the dump formulas
//        (Выставлено = (Задачи.БиллинговоеВремяКлиента/60 + Задания.КоличествоЧасов) * Ставка and
//        Заработано = Задания.Сумма + Задачи.ТрудозатратыКЛ/60 * Ставка) resolved through the M-013
//        client-hour rate effective on the document date; zero-client-time posting refusal for billable
//        non-company-error tasks, duplicate RFC-line refusal, posting through the M-030 timesheet bridge
//        in the caller transaction, unposting that removes those movements and restores Согласование,
//        and paid RFC closure (СтатусыЗадания.Выполнен) with typed guards; canonical M-003
//        13-permission vocabulary; async repository/transaction ports with deterministic in-memory
//        adapters for every port.
// DEPENDS: M-002 Decimal/UtcTimestamp/Clock/DatabaseLogger/IdGenerator conventions as pure helpers
//          (no PostgreSQL driver); M-003 canonical roles and the 13-permission vocabulary structurally
//          mirrored so no Node-only identity code enters this module; M-013 effective-dated client-hour
//          rate resolution through an injected port (the adapter composes RateResolver); M-020 project,
//          M-021 RFC, M-022 task, M-026 tracked time and M-027 production-calendar data through narrow
//          injected ports; M-030 pure timesheet bridge builder plus the ledger transaction/posting ports.
//          No direct PostgreSQL, filesystem or other Node-only import: persistence, clock, id generation,
//          logging, rates, references, calendar and ledger are injected.
// LINKS: docs/modules/M-031.xml; docs/verification/V-M-031.xml; UC-013, ADR-1.
// END_MODULE_CONTRACT

// START_MODULE_MAP
// TimeSheetService -> create, patch, idempotent source-key upsert, soft delete, read/list/history, markPaid.
// TimeSheetPostingService -> exact totals, zero-client-time guard, M-030 bridge posting and unposting (marker BLOCK_CALCULATE_BILLING).
// BillingRateService -> authorized effective-dated client rate snapshot resolution and persisted totals reads.
// RfcClosureService -> paid-timesheet RFC closure with typed guards (marker BLOCK_CLOSE_PAID_RFC).
// TimeSheet/TimeSheetLine/TimeSheetCloudLine/TimeSheetTotals -> versioned LUVr aggregate with exact decimals.
// TIMESHEET_TYPES/TIMESHEET_STATUSES/TIMESHEET_LINE_GROUPS -> canonical dump enums and the six line groups.
// calculateBillingTotals/calculateLineAmounts/calculateClientMinutesAmount/calculateRfcLineAmount/splitHoursAtLimit -> exact decimal helpers with documented rounding points.
// TimeSheetRepository/TimeSheetBillingTransactionManager -> async persistence and unit-of-work ports.
// BillingRatePort/BillingClientPort/BillingProjectPort/BillingRfcPort/BillingTaskPort/BillingTimePort/BillingCalendarPort/BillingLedgerPort -> injected data ports.
// createInMemoryTimeSheetBillingStore -> snapshot/rollback unit of work with ledger coordination.
// createInMemoryBillingClientPort/createInMemoryBillingProjectPort/createInMemoryBillingTaskPort/createInMemoryBillingRfcPort/
//   createInMemoryBillingTimePort/createInMemoryBillingCalendarPort -> deterministic test ports.
// createInMemoryBillingLedgerPort/createContractBillingRatePort -> M-030 ledger and M-013 rate adapters.
// createTimeSheetBilling -> composition root over transactions, clock, logger, id generator and all ports.
// END_MODULE_MAP

// START_CHANGE_SUMMARY
// 2026-11-28 | M-031 initial implementation. Dump evidence (read-only sup_conf_xml):
// - Documents/ЛистУчета.xml: Posting=Allow and RealTimePosting=Allow (properties), RegisterRecords
//   ПотериПоЛУВРДетали, ПотериПоЛУВР, ОплатаПоRFC and InformationRegister.ЛистУчета; attributes Автор,
//   Статус->Enum.СтатусыРасчетов, Клиент->Catalog.Контрагенты, ОбщееВремя, Счет, ПриходныйОрдер,
//   ТипЛУ->Enum.ТипыЛистовУчета, ПериодПриемкиНачало/Конец, ДатаСогласования, ДатаВыставленияСчета,
//   ДатаПоступленияДС, Наименование, Ответственный, Выставлено, Заработано, Проект, СтоимостьОблака and
//   the four non-billable hour attributes; tabular sections Задачи/ЗадачиПоПроектам/ЗадачиНеоплачиваемые/
//   ЗадачиПоПроектамНеоплачиваемые (Задача, Инициатор, ДатаСоздания, БилинговаяДата, Описание,
//   ТрудозатратыКЛ Number(3,0), КомментарийКлиента, КомментарийГензис, БиллинговоеВремяКлиента,
//   ВремяФактОтвественного, ВремяФактИсполнителя, Ответственный, Проект, Подпроект), Задания/
//   ЗаданияНеоплачиваемые (Задание, Проект, Ответственный, Инициатор, Описание, ОписаниеДляЛУВР,
//   КомментарийКлиента, Трудозатраты Number(15,2), Сумма Number(15,2) Nonnegative, Ставка Number(6,2),
//   КоличествоЧасов Number(10,2), ПроцентПрибыли Number(4,1)), Облака (Пользователь, ДатаНачала,
//   ДатаКонца, Логин) and СписокПроектов. The aggregate preserves these fields and groups exactly; line
//   numbers, 1C autonumbering, print/template artifacts, attachments and comment journals are deferred.
// - Enums/СтатусыРасчетов.xml: Черновик, Согласование, Согласован, ВыставленСчет, Оплачен, НеОплачен.
//   Enums/ТипыЛистовУчета.xml: Первичка, Коррекционный, ДляАкта. No other status or type is accepted.
// - Documents/ЛистУчета/Ext/ObjectModule.bsl:140-142 auto-posts the document when Статус=Оплачен.
//   179-247 ОбработкаПроведения selects ЗадачиПоПроектам when Клиент.ОплатаПоRFC otherwise Задачи,
//   takes Ставка from ОбщийЗадачи.ПоулчитьСтоимостьКлиентскогоЧаса(, Дата) (document date) and refuses
//   posting with "Для задачи <задача> необходимо обязательное указание времени для клиента" when
//   БиллинговоеВремяКлиента/60 = 0 and the task is not НашаОшибка (245-247).
//   279-341 computes Заработано = СУММА(ТрудозатратыКЛ/60*Ставка) and Выставлено =
//   СУММА(БиллинговоеВремяКлиента/60*Ставка) grouped by document client/project and Задача.Подпроект,
//   writes ПотериПоЛУВР header totals and reconciles the header/detail difference into the first detail
//   row. 346-354 unposting sets Статус=Согласование and removes ОплатаПоRFC movements. 356-368 ЗакрытьRFC
//   sets Задания.Статус=СтатусыЗадания.Выполнен after a paid write. 406-415 refuses deleting a document
//   whose billable work table is not empty. 436-484 refuses an RFC already present in another ЛистУчета.
//   ПриЗаписи 140-174 only closes RFCs when paid, not deleted and the write succeeded.
// - Documents/ЛистУчета/Forms/ФормаДокумента/Ext/Form/Module.bsl:205-225 default new internals to status
//   Согласование and type ДляАкта; 480-486 define ОбщееВремя = Задачи.БиллинговоеВремяКлиента/60 +
//   Задания.КоличествоЧасов and keep the non-billable hours in separate attributes; 526-527 define
//   Выставлено = ОбщееВремя * Ставка and Заработано = Задания.Итог("Сумма") +
//   Задачи.Итог("ТрудозатратыКЛ")/60*Ставка; 1059-1062 compute СтоимостьОблака as the effective
//   СтоимостьПользователяВОблаке times the distinct cloud users; 810-826 set
//   ДатаСогласования/ДатаВыставленияСчета on status change and contain the confirmed wrong-enum branch
//   that never sets ДатаПоступленияДС on payment (preserved as a parity note: the module only writes the
//   payment date when the caller supplies it explicitly).
// - CommonModules/ОбщийЗадачи/Ext/Module.bsl:683-760 ПоулчитьСтоимостьКлиентскогоЧаса selects
//   MAX(Дата) with т.Дата <= &Дата per contract owner. M-013 implements that resolution and this module
//   consumes it through BillingRatePort, never by re-deriving dates or falling back to zero/today.
// - The within-limit/over-limit cloud columns on Договоры.СтоимостьКлиентскогоЧаса exist in the dump but
//   no active LUVr BSL reads them; active cloud billing uses only СтоимостьПользователяВОблаке. The
//   exported splitHoursAtLimit helper models the documented subscription-hours split without applying it
//   to posting (documented deferral, never silently invented).
// - Authorization mapping: reads require payroll:read or rate:read; rate resolution requires rate:read
//   or payroll:read; mutations require payroll:read plus the administrator or manager role; client
//   actors are denied because billing is internal (M-033 owns the client-facing finance views). No
//   ad-hoc permission is accepted.
// - A document created or patched directly into status Оплачен auto-posts and closes its RFCs in the same
//   write, mirroring ObjectModule.ПриЗаписи 140-174, so there is no path that marks a timesheet paid
//   without its ledger movements and closure.
// - Integration note: createContractBillingRatePort composes an M-013 RateResolver with the supplied
//   composition actor, so the adapter is tenant/actor-scoped by the composition root; a multi-tenant
//   deployment must build one adapter per tenant scope. createTimeSheet accepts an optional source key
//   (a duplicate create with the same key is refused) while upsertTimeSheet requires one.
// - Runtime contract refinement under the approved implementation policy: the documented
//   TIMESHEETBILLING_INVALID_INPUT/POLICY_VIOLATION codes are kept and NOT_FOUND, UNKNOWN_REFERENCE,
//   VERSION_CONFLICT, DUPLICATE_SOURCE, DUPLICATE_RFC, ZERO_CLIENT_TIME, INVALID_TRANSITION, POSTED_LOCK,
//   NON_EMPTY_LINES, NO_EFFECTIVE_RATE, NO_CLOUD_PRICE and TRANSACTION_FAILED were added so callers can act
//   on each condition. Purpose, scope, dependencies and architecture are unchanged.
// - Atomic closure refinement: the dump catches a per-RFC closure failure and continues (ObjectModule
//   361-365); this module instead refuses the whole transaction with a typed error so a paid document can
//   never commit with a partially closed RFC set. Reported as a deliberate, documented divergence.
// - Deferred, never invented: 1C autonumbering and line numbers, posting-print forms, attachments and
//   comment journals, Nomenclature cloud-account pricing records, the unused within/over-limit cloud cost
//   columns in LUVr amounts, the InformationRegister.ЛистУчета and ЗадачиДляОплаты/RFCДляОплаты projections
//   (M-022 owns the task-side payment register; the time port reads the billed client minutes), the
//   status-duration register, the СписокПроектов annotation table, actor-to-employee crosswalk (opaque
//   ids supplied by the composition root), production PostgreSQL adapters, the legacy RFC Ставка
//   Number(6,2) width (rates above 9 999.99 stay exact in the aggregate instead of being clamped) and the
//   legacy stale-movement quirk.
// END_CHANGE_SUMMARY

import {
  addDecimal,
  compareDecimal,
  decimalFromParts,
  formatDecimal,
  parseDecimal,
  toUtcTimestamp,
  type Clock,
  type DatabaseLogger,
  type Decimal,
  type IdGenerator,
  type UtcTimestamp,
} from "../../../data/src/foundation/index";
import {
  buildTimesheetBridgeMovements,
  createLedgerService,
  type BridgePostingResult,
  type BridgeRegisterPosting,
  type InMemoryLedgerStore,
  type LedgerActor,
  type LedgerDependencyProbe,
  type LedgerRecorderRef,
  type LedgerService,
  type LedgerTransaction,
  type UnpostResult,
} from "../../../data/src/ledger/index";
import type {
  ContractsRatesActor,
  RateResolver,
} from "../contracts/index";

// ---------------------------------------------------------------------------
// Canonical dump value sets
// ---------------------------------------------------------------------------

/** Exact Enum.ТипыЛистовУчета value names from the dump, in declaration order. */
export const TIMESHEET_TYPES = Object.freeze([
  "Первичка",
  "Коррекционный",
  "ДляАкта",
] as const);

export type TimeSheetType = (typeof TIMESHEET_TYPES)[number];

/** Exact Enum.СтатусыРасчетов value names from the dump, in declaration order. */
export const TIMESHEET_STATUSES = Object.freeze([
  "Черновик",
  "Согласование",
  "Согласован",
  "ВыставленСчет",
  "Оплачен",
  "НеОплачен",
] as const);

export type TimeSheetStatus = (typeof TIMESHEET_STATUSES)[number];

/** The six dump tabular sections that carry work lines, named exactly as in Document.ЛистУчета. */
export const TIMESHEET_LINE_GROUPS = Object.freeze([
  "Задачи",
  "ЗадачиПоПроектам",
  "Задания",
  "ЗадачиНеоплачиваемые",
  "ЗадачиПоПроектамНеоплачиваемые",
  "ЗаданияНеоплачиваемые",
] as const);

export type TimeSheetLineGroup = (typeof TIMESHEET_LINE_GROUPS)[number];

export type TimeSheetTaskLineGroup = Extract<
  TimeSheetLineGroup,
  | "Задачи"
  | "ЗадачиПоПроектам"
  | "ЗадачиНеоплачиваемые"
  | "ЗадачиПоПроектамНеоплачиваемые"
>;

export type TimeSheetRfcLineGroup = Extract<
  TimeSheetLineGroup,
  "Задания" | "ЗаданияНеоплачиваемые"
>;

const TIMESHEET_TYPE_SET: ReadonlySet<string> = new Set(TIMESHEET_TYPES);
const TIMESHEET_STATUS_SET: ReadonlySet<string> = new Set(TIMESHEET_STATUSES);
const TIMESHEET_GROUP_SET: ReadonlySet<string> = new Set(TIMESHEET_LINE_GROUPS);

/** Groups whose earned/billed values enter the header totals (531 forms). */
export const TIMESHEET_BILLABLE_TASK_GROUPS = Object.freeze([
  "Задачи",
  "ЗадачиПоПроектам",
] as const);

export const TIMESHEET_BILLABLE_RFC_GROUPS = Object.freeze([
  "Задания",
] as const);

export const TIMESHEET_NON_BILLABLE_GROUPS = Object.freeze([
  "ЗадачиНеоплачиваемые",
  "ЗадачиПоПроектамНеоплачиваемые",
  "ЗаданияНеоплачиваемые",
] as const);

// ---------------------------------------------------------------------------
// Canonical M-003 authority vocabulary (structurally mirrored)
// ---------------------------------------------------------------------------

/** Exact canonical M-003 identity permission vocabulary; no ad-hoc value is accepted. */
export const TIMESHEET_BILLING_PERMISSIONS = Object.freeze([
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

export type TimeSheetBillingPermission =
  (typeof TIMESHEET_BILLING_PERMISSIONS)[number];

const PERMISSION_SET: ReadonlySet<string> = new Set(TIMESHEET_BILLING_PERMISSIONS);

/** Canonical M-003 role grants, mirrored so no role acquires extra authority. */
const ROLE_PERMISSIONS: Readonly<
  Record<string, readonly TimeSheetBillingPermission[]>
> = Object.freeze({
  administrator: TIMESHEET_BILLING_PERMISSIONS,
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

/** Internal roles allowed to mutate billing state (finance/management surface). */
export const TIMESHEET_BILLING_WRITE_ROLES = Object.freeze([
  "administrator",
  "manager",
] as const);

export interface TimeSheetBillingActor {
  readonly id: string;
  readonly kind: "internal" | "client";
  /** Internal users carry the tenant id; client users carry their counterparty id. */
  readonly employerId: string;
  readonly roles: readonly string[];
  readonly permissions: readonly string[];
}

// ---------------------------------------------------------------------------
// Log markers and parity notes
// ---------------------------------------------------------------------------

export const TIMESHEET_BILLING_LOG_MARKERS = Object.freeze({
  validate:
    "[TimeSheetBilling][TimeSheetService][BLOCK_VALIDATE_TIMESHEET]",
  calculate:
    "[TimeSheetBilling][TimeSheetPostingService][BLOCK_CALCULATE_BILLING]",
  post: "[TimeSheetBilling][TimeSheetPostingService][BLOCK_POST_MOVEMENTS]",
  unpost: "[TimeSheetBilling][TimeSheetPostingService][BLOCK_UNPOST]",
  closePaid:
    "[TimeSheetBilling][RfcClosureService][BLOCK_CLOSE_PAID_RFC]",
  resolveRate: "[TimeSheetBilling][BillingRateService][BLOCK_RESOLVE_RATE]",
});

export const TIMESHEET_BILLING_PARITY_NOTES = Object.freeze([
  "The document carries the 1C document date separately from the task billing dates; rates resolve on the document date exactly like ОбщийЗадачи.ПоулчитьСтоимостьКлиентскогоЧаса(, Дата).",
  "Header totals use Задачи.БиллинговоеВремяКлиента, Задачи.ТрудозатратыКЛ, Задания.КоличествоЧасов and Задания.Сумма only; ЗадачиПоПроектам rows feed the payment register and the posted detail rows, not the header formula.",
  "Non-billable tables contribute only to the four non-billable hour attributes and never to earned or billed totals.",
  "The dump never sets ДатаПоступленияДС from the status branch (it tests the wrong enum); this module only writes a payment date when the caller supplies it explicitly.",
  "Unposting restores Согласование and removes the posted movements; it does not reopen RFCs closed by an earlier paid write, exactly like ОбработкаУдаленияПроведения.",
  "Within-limit/over-limit cloud cost columns are read from the dated rate for traceability but are not applied because no active LUVr BSL consumes them; cloud cost is the effective cloud user cost times the distinct cloud users.",
  "RFC closure is atomic here while the dump logs and continues per RFC; a partial closure can therefore never commit.",
]);

const TIMESHEET_BILLING_CURRENCY = "RUB";

// ---------------------------------------------------------------------------
// Typed errors
// ---------------------------------------------------------------------------

export type TimeSheetBillingErrorCode =
  | "TIMESHEETBILLING_INVALID_INPUT"
  | "TIMESHEETBILLING_POLICY_VIOLATION"
  | "TIMESHEETBILLING_NOT_FOUND"
  | "TIMESHEETBILLING_UNKNOWN_REFERENCE"
  | "TIMESHEETBILLING_VERSION_CONFLICT"
  | "TIMESHEETBILLING_DUPLICATE_SOURCE"
  | "TIMESHEETBILLING_DUPLICATE_RFC"
  | "TIMESHEETBILLING_ZERO_CLIENT_TIME"
  | "TIMESHEETBILLING_INVALID_TRANSITION"
  | "TIMESHEETBILLING_POSTED_LOCK"
  | "TIMESHEETBILLING_NON_EMPTY_LINES"
  | "TIMESHEETBILLING_NO_EFFECTIVE_RATE"
  | "TIMESHEETBILLING_NO_CLOUD_PRICE"
  | "TIMESHEETBILLING_TRANSACTION_FAILED";

export interface TimeSheetBillingErrorOptions {
  readonly field?: string | undefined;
  readonly details?: Readonly<Record<string, string | number | boolean | null>> | undefined;
  readonly cause?: unknown;
}

export class TimeSheetBillingError extends Error {
  readonly code: TimeSheetBillingErrorCode;
  readonly field: string | undefined;
  readonly details: Readonly<Record<string, string | number | boolean | null>>;
  override readonly cause: unknown;

  constructor(
    code: TimeSheetBillingErrorCode,
    message: string,
    options: TimeSheetBillingErrorOptions = {},
  ) {
    super(message);
    this.name = new.target.name;
    this.code = code;
    this.field = options.field;
    this.details = Object.freeze({ ...(options.details ?? {}) });
    this.cause = options.cause;
  }
}

export function isTimeSheetBillingError(
  value: unknown,
): value is TimeSheetBillingError {
  return value instanceof TimeSheetBillingError;
}

function fail(
  code: TimeSheetBillingErrorCode,
  message: string,
  options: TimeSheetBillingErrorOptions = {},
): never {
  throw new TimeSheetBillingError(code, message, options);
}

// ---------------------------------------------------------------------------
// Aggregate and command types
// ---------------------------------------------------------------------------

export interface TimeSheetTaskLineInput {
  readonly group: TimeSheetTaskLineGroup;
  readonly taskId: string;
  readonly projectId?: string | null | undefined;
  readonly subProjectId?: string | null | undefined;
  readonly responsibleId?: string | null | undefined;
  readonly initiatorId?: string | null | undefined;
  readonly description?: string | null | undefined;
  readonly clientComment?: string | null | undefined;
  readonly internalComment?: string | null | undefined;
  readonly createdAt?: UtcTimestamp | string | Date | null | undefined;
  readonly billingDate?: UtcTimestamp | string | Date | null | undefined;
  readonly clientMinutes?: number | undefined;
  readonly billingMinutes?: number | undefined;
  readonly responsibleMinutes?: number | undefined;
  readonly executorMinutes?: number | undefined;
}

export interface TimeSheetRfcLineInput {
  readonly group: TimeSheetRfcLineGroup;
  readonly rfcId: string;
  readonly projectId?: string | null | undefined;
  readonly responsibleId?: string | null | undefined;
  readonly initiatorId?: string | null | undefined;
  readonly description?: string | null | undefined;
  readonly descriptionForTimeSheet?: string | null | undefined;
  readonly clientComment?: string | null | undefined;
  /** 1C КоличествоЧасов, Number(10,2). */
  readonly hours: string | number;
}

export type TimeSheetLineInput = TimeSheetTaskLineInput | TimeSheetRfcLineInput;

export interface TimeSheetCloudLineInput {
  readonly userId: string;
  readonly startDate?: UtcTimestamp | string | Date | null | undefined;
  readonly endDate?: UtcTimestamp | string | Date | null | undefined;
  readonly login?: string | null | undefined;
}

export interface CreateTimeSheetInput {
  readonly type?: TimeSheetType | undefined;
  readonly status?: TimeSheetStatus | undefined;
  readonly clientId: string;
  readonly projectId?: string | null | undefined;
  readonly authorId?: string | undefined;
  readonly responsibleId?: string | null | undefined;
  readonly name?: string | null | undefined;
  readonly account?: string | null | undefined;
  readonly incomingOrder?: string | null | undefined;
  readonly periodStart: UtcTimestamp | string | Date;
  readonly periodEnd: UtcTimestamp | string | Date;
  readonly documentDate?: UtcTimestamp | string | Date | undefined;
  readonly approvalDate?: UtcTimestamp | string | Date | null | undefined;
  readonly invoiceDate?: UtcTimestamp | string | Date | null | undefined;
  readonly paymentDate?: UtcTimestamp | string | Date | null | undefined;
  readonly lines?: readonly TimeSheetLineInput[] | undefined;
  readonly cloudLines?: readonly TimeSheetCloudLineInput[] | undefined;
  readonly sourceCode?: string | null | undefined;
  readonly sourceUuid?: string | null | undefined;
}

export interface UpdateTimeSheetInput {
  readonly documentId: string;
  readonly expectedVersion: bigint;
  readonly type?: TimeSheetType | undefined;
  readonly status?: TimeSheetStatus | undefined;
  readonly clientId?: string | undefined;
  readonly projectId?: string | null | undefined;
  readonly authorId?: string | undefined;
  readonly responsibleId?: string | null | undefined;
  readonly name?: string | null | undefined;
  readonly account?: string | null | undefined;
  readonly incomingOrder?: string | null | undefined;
  readonly periodStart?: UtcTimestamp | string | Date | undefined;
  readonly periodEnd?: UtcTimestamp | string | Date | undefined;
  readonly documentDate?: UtcTimestamp | string | Date | undefined;
  readonly approvalDate?: UtcTimestamp | string | Date | null | undefined;
  readonly invoiceDate?: UtcTimestamp | string | Date | null | undefined;
  readonly paymentDate?: UtcTimestamp | string | Date | null | undefined;
  readonly lines?: readonly TimeSheetLineInput[] | undefined;
  readonly cloudLines?: readonly TimeSheetCloudLineInput[] | undefined;
  readonly sourceCode?: string | null | undefined;
  readonly sourceUuid?: string | null | undefined;
}

export interface UpsertTimeSheetInput extends Omit<CreateTimeSheetInput, "sourceCode" | "sourceUuid"> {
  readonly sourceCode?: string | null | undefined;
  readonly sourceUuid?: string | null | undefined;
}

export interface SoftDeleteTimeSheetInput {
  readonly documentId: string;
  readonly expectedVersion: bigint;
}

export interface MarkTimeSheetPaidInput {
  readonly documentId: string;
  readonly expectedVersion: bigint;
  readonly paymentDate?: UtcTimestamp | string | Date | null | undefined;
}

export interface PostTimeSheetInput {
  readonly documentId: string;
  readonly expectedVersion: bigint;
}

export interface UnpostTimeSheetInput {
  readonly documentId: string;
  readonly expectedVersion: bigint;
}

export interface CloseLinkedRfcsInput {
  readonly documentId: string;
}

export interface ListTimeSheetsOptions {
  readonly clientId?: string | undefined;
  readonly status?: TimeSheetStatus | undefined;
  readonly includeDeleted?: boolean | undefined;
}

export interface RateResolutionQuery {
  readonly clientId: string;
  readonly businessDate: string;
}

export interface BillingTotalsInput {
  readonly rate: Decimal | string;
  readonly rateEffectiveDate?: string | null | undefined;
  /** Задачи.ТрудозатратыКЛ; whole minutes. */
  readonly taskClientMinutes: number;
  /** Задачи.БиллинговоеВремяКлиента; whole minutes. */
  readonly taskBillingMinutes: number;
  /** Задания rows; amount is derived from hours and the effective rate. */
  readonly rfcLines: readonly {
    readonly hours: Decimal | string;
  }[];
  readonly nonBillableTaskBillingMinutes?: number | undefined;
  readonly nonBillableProjectTaskBillingMinutes?: number | undefined;
  readonly nonBillableRfcHours?: Decimal | string | undefined;
  readonly cloudUserCount?: number | undefined;
  readonly cloudUserCost?: Decimal | string | null | undefined;
  readonly billableDayCount?: number | undefined;
}

export interface TimeSheetTotals {
  readonly rate: Decimal;
  readonly rateEffectiveDate: string | null;
  readonly earned: Decimal;
  readonly invoiced: Decimal;
  readonly cloudCost: Decimal;
  readonly totalHours: Decimal;
  readonly taskHours: Decimal;
  readonly rfcHours: Decimal;
  readonly nonBillableTaskHours: Decimal;
  readonly nonBillableProjectTaskHours: Decimal;
  readonly nonBillableRfcHours: Decimal;
  readonly taskClientMinutes: number;
  readonly taskBillingMinutes: number;
  readonly cloudUserCount: number;
  readonly billableDayCount: number;
}

export interface TimeSheetLine {
  readonly id: string;
  readonly group: TimeSheetLineGroup;
  readonly lineNumber: number;
  readonly taskId: string | null;
  readonly rfcId: string | null;
  readonly projectId: string | null;
  readonly subProjectId: string | null;
  readonly responsibleId: string | null;
  readonly initiatorId: string | null;
  readonly description: string | null;
  readonly descriptionForTimeSheet: string | null;
  readonly clientComment: string | null;
  readonly internalComment: string | null;
  readonly createdAt: UtcTimestamp | null;
  readonly billingDate: UtcTimestamp | null;
  readonly clientMinutes: number;
  readonly billingMinutes: number;
  readonly responsibleMinutes: number;
  readonly executorMinutes: number;
  readonly rate: Decimal | null;
  readonly amount: Decimal | null;
  readonly hours: Decimal | null;
  readonly profitPercent: Decimal | null;
}

export interface TimeSheetCloudLine {
  readonly id: string;
  readonly lineNumber: number;
  readonly userId: string;
  readonly startDate: UtcTimestamp | null;
  readonly endDate: UtcTimestamp | null;
  readonly login: string | null;
}

export interface TimeSheet {
  readonly id: string;
  readonly tenantId: string;
  readonly number: string | null;
  readonly type: TimeSheetType;
  readonly status: TimeSheetStatus;
  readonly clientId: string;
  readonly projectId: string | null;
  readonly authorId: string;
  readonly responsibleId: string;
  readonly name: string | null;
  readonly account: string | null;
  readonly incomingOrder: string | null;
  readonly periodStart: UtcTimestamp;
  readonly periodEnd: UtcTimestamp;
  readonly documentDate: UtcTimestamp;
  readonly approvalDate: UtcTimestamp | null;
  readonly invoiceDate: UtcTimestamp | null;
  readonly paymentDate: UtcTimestamp | null;
  readonly lines: readonly TimeSheetLine[];
  readonly cloudLines: readonly TimeSheetCloudLine[];
  readonly totals: TimeSheetTotals;
  readonly posted: boolean;
  readonly postedAt: UtcTimestamp | null;
  readonly sourceCode: string | null;
  readonly sourceUuid: string | null;
  readonly version: bigint;
  readonly isDeleted: boolean;
  readonly deletedAt: UtcTimestamp | null;
  readonly createdAt: UtcTimestamp;
  readonly updatedAt: UtcTimestamp;
}

export interface TimeSheetTotalsView {
  readonly rate: string;
  readonly rateEffectiveDate: string | null;
  readonly currency: string;
  readonly earned: string;
  readonly invoiced: string;
  readonly cloudCost: string;
  readonly totalHours: string;
  readonly taskHours: string;
  readonly rfcHours: string;
  readonly nonBillableTaskHours: string;
  readonly nonBillableProjectTaskHours: string;
  readonly nonBillableRfcHours: string;
  readonly taskClientMinutes: number;
  readonly taskBillingMinutes: number;
  readonly cloudUserCount: number;
  readonly billableDayCount: number;
}

export interface TimeSheetLineView {
  readonly id: string;
  readonly group: TimeSheetLineGroup;
  readonly lineNumber: number;
  readonly taskId: string | null;
  readonly rfcId: string | null;
  readonly projectId: string | null;
  readonly subProjectId: string | null;
  readonly responsibleId: string | null;
  readonly initiatorId: string | null;
  readonly description: string | null;
  readonly descriptionForTimeSheet: string | null;
  readonly clientComment: string | null;
  readonly internalComment: string | null;
  readonly createdAt: UtcTimestamp | null;
  readonly billingDate: UtcTimestamp | null;
  readonly clientMinutes: number;
  readonly billingMinutes: number;
  readonly responsibleMinutes: number;
  readonly executorMinutes: number;
  readonly rate: string | null;
  readonly amount: string | null;
  readonly hours: string | null;
  readonly profitPercent: string | null;
}

export interface TimeSheetCloudLineView {
  readonly id: string;
  readonly lineNumber: number;
  readonly userId: string;
  readonly startDate: UtcTimestamp | null;
  readonly endDate: UtcTimestamp | null;
  readonly login: string | null;
}

export interface TimeSheetView {
  readonly id: string;
  readonly tenantId: string;
  readonly number: string | null;
  readonly type: TimeSheetType;
  readonly status: TimeSheetStatus;
  readonly clientId: string;
  readonly projectId: string | null;
  readonly authorId: string;
  readonly responsibleId: string;
  readonly name: string | null;
  readonly account: string | null;
  readonly incomingOrder: string | null;
  readonly periodStart: UtcTimestamp;
  readonly periodEnd: UtcTimestamp;
  readonly documentDate: UtcTimestamp;
  readonly approvalDate: UtcTimestamp | null;
  readonly invoiceDate: UtcTimestamp | null;
  readonly paymentDate: UtcTimestamp | null;
  readonly lines: readonly TimeSheetLineView[];
  readonly cloudLines: readonly TimeSheetCloudLineView[];
  readonly totals: TimeSheetTotalsView;
  readonly posted: boolean;
  readonly postedAt: UtcTimestamp | null;
  readonly sourceCode: string | null;
  readonly sourceUuid: string | null;
  readonly version: bigint;
  readonly isDeleted: boolean;
  readonly deletedAt: UtcTimestamp | null;
  readonly createdAt: UtcTimestamp;
  readonly updatedAt: UtcTimestamp;
}

export type TimeSheetHistoryAction =
  | "created"
  | "updated"
  | "posted"
  | "unposted"
  | "paid"
  | "deleted"
  | "rfcs-closed";

export interface TimeSheetHistoryEntry {
  readonly id: string;
  readonly tenantId: string;
  readonly documentId: string;
  readonly version: bigint;
  readonly action: TimeSheetHistoryAction;
  readonly actorId: string;
  readonly at: UtcTimestamp;
  readonly before: TimeSheetView | null;
  readonly after: TimeSheetView;
  readonly closedRfcIds: readonly string[];
}

export interface BillingRateSnapshot {
  readonly clientId: string;
  readonly businessDate: string;
  readonly effectiveDate: string;
  readonly contractId: string;
  readonly rate: string;
  readonly cloudUserCost: string | null;
  readonly cloudWithinLimitCost: string | null;
  readonly cloudOverLimitCost: string | null;
}

export type BillingRateResolution =
  | { readonly found: true; readonly rate: BillingRateSnapshot }
  | {
      readonly found: false;
      readonly clientId: string;
      readonly businessDate: string;
      readonly reason: "NO_EFFECTIVE_RATE";
    };

export interface BillingRateView extends BillingRateSnapshot {
  readonly found: true;
}

export interface BillingClientRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly name?: string | null | undefined;
  readonly payByRfc: boolean;
  readonly deleted?: boolean | undefined;
}

export interface BillingProjectRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly clientId: string;
  readonly code?: string | null | undefined;
  readonly name?: string | null | undefined;
  readonly closed?: boolean | undefined;
}

export interface BillingTaskRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly clientId: string;
  readonly projectId?: string | null | undefined;
  readonly subProjectId?: string | null | undefined;
  readonly description?: string | null | undefined;
  readonly descriptionForTimeSheet?: string | null | undefined;
  readonly responsibleId?: string | null | undefined;
  readonly initiatorId?: string | null | undefined;
  readonly createdAt?: UtcTimestamp | null | undefined;
  readonly billingDate?: UtcTimestamp | null | undefined;
  /** 1C ВремяДляКлиента (ЗадачиДляОплаты.КлиентскоеВремя mirrors it). */
  readonly clientTimeMinutes?: number | undefined;
  /** 1C НашаОшибка: a company-error task is exempt from the zero-time posting guard. */
  readonly ourError?: boolean | undefined;
  readonly deleted?: boolean | undefined;
}

export interface BillingRfcRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly clientId: string;
  readonly number?: string | null | undefined;
  readonly projectId?: string | null | undefined;
  readonly responsibleId?: string | null | undefined;
  readonly initiatorId?: string | null | undefined;
  readonly description?: string | null | undefined;
  readonly agreedHours?: string | undefined;
  readonly payByRfc: boolean;
  readonly closed?: boolean | undefined;
  readonly deleted?: boolean | undefined;
}

export interface BillingTrackedTimeRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly taskId: string;
  readonly billingDate?: string | null | undefined;
  readonly minutes: number;
}

export interface BillingRfcClosure {
  readonly rfcId: string;
  readonly status: "closed" | "already-closed";
  readonly number: string | null;
}

export interface BillingPostingResult {
  readonly document: TimeSheetView;
  readonly status: "posted" | "unchanged";
  readonly ledger: BridgePostingResult;
}

export interface BillingUnpostResult {
  readonly document: TimeSheetView;
  readonly status: "unposted" | "no-movements";
  readonly ledger: readonly UnpostResult[];
}

export interface BillingPaidResult {
  readonly document: TimeSheetView;
  readonly status: "paid" | "unchanged";
  readonly ledger: BridgePostingResult | null;
  readonly closures: readonly BillingRfcClosure[];
  readonly closedRfcIds: readonly string[];
}

export interface BillingRfcClosureResult {
  readonly documentId: string;
  readonly status: "closed" | "already-paid";
  readonly closures: readonly BillingRfcClosure[];
  readonly closedRfcIds: readonly string[];
}

// ---------------------------------------------------------------------------
// Injected ports
// ---------------------------------------------------------------------------

/** Async, driver-neutral persistence boundary for the LUVr aggregate and its history. */
export interface TimeSheetRepository {
  readonly findById: (tenantId: string, id: string) => Promise<TimeSheet | null>;
  readonly findBySourceKey: (
    tenantId: string,
    key: { readonly sourceCode: string | null; readonly sourceUuid: string | null },
  ) => Promise<TimeSheet | null>;
  readonly listByTenant: (tenantId: string) => Promise<readonly TimeSheet[]>;
  /** Returns the first other document that already carries this billable RFC line. */
  readonly findRfcUsage: (
    tenantId: string,
    rfcId: string,
    excludeDocumentId: string | null,
  ) => Promise<{ readonly documentId: string; readonly documentNumber: string | null } | null>;
  readonly insert: (document: TimeSheet) => Promise<void>;
  /** Fails with TIMESHEETBILLING_VERSION_CONFLICT when the stored version differs. */
  readonly save: (document: TimeSheet, expectedVersion: bigint) => Promise<void>;
  readonly appendHistory: (entry: TimeSheetHistoryEntry) => Promise<void>;
  readonly listHistory: (
    tenantId: string,
    documentId: string,
  ) => Promise<readonly TimeSheetHistoryEntry[]>;
}

export interface TimeSheetBillingTransaction {
  readonly id: string;
  readonly repository: TimeSheetRepository;
  /** Shared M-030 transaction handle; posting and unposting run inside it. */
  readonly ledger: LedgerTransaction | null;
}

export interface TimeSheetBillingTransactionManager {
  readonly run: <TResult>(
    operation: (transaction: TimeSheetBillingTransaction) => Promise<TResult>,
  ) => Promise<TResult>;
}

export interface BillingRatePort {
  readonly resolveClientRate: (query: {
    readonly tenantId: string;
    readonly clientId: string;
    readonly businessDate: string;
  }) => Promise<BillingRateResolution>;
}

export interface BillingClientPort {
  readonly findById: (
    tenantId: string,
    clientId: string,
  ) => Promise<BillingClientRecord | null>;
}

export interface BillingProjectPort {
  readonly findById: (
    tenantId: string,
    projectId: string,
  ) => Promise<BillingProjectRecord | null>;
}

export interface BillingTaskPort {
  readonly findById: (
    tenantId: string,
    taskId: string,
  ) => Promise<BillingTaskRecord | null>;
}

export interface BillingRfcPort {
  readonly findById: (
    tenantId: string,
    rfcId: string,
  ) => Promise<BillingRfcRecord | null>;
  /** Must execute in the caller transaction; returns the new closure state. */
  readonly closeRfc: (
    transaction: TimeSheetBillingTransaction,
    input: {
      readonly tenantId: string;
      readonly rfcId: string;
      readonly actorId: string;
      readonly closedAt: UtcTimestamp;
    },
  ) => Promise<BillingRfcClosure>;
}

/** 1C ЗадачиДляОплаты.КлиентскоеВремя read; null when the task has no billing-time row. */
export interface BillingTimePort {
  readonly getBilledClientMinutes: (query: {
    readonly tenantId: string;
    readonly taskId: string;
    readonly billingDate: string | null;
  }) => Promise<number | null>;
}

/** Narrow M-027 production-calendar port; billing never re-derives working days. */
export interface BillingCalendarPort {
  readonly isWorkingDay: (tenantId: string, date: string) => Promise<boolean>;
  readonly listBillableDates: (
    tenantId: string,
    from: string,
    to: string,
  ) => Promise<readonly string[]>;
  readonly countBillableDays: (
    tenantId: string,
    from: string,
    to: string,
  ) => Promise<number>;
}

export interface BillingLedgerPort {
  readonly postBridge: (
    transaction: TimeSheetBillingTransaction,
    postings: readonly BridgeRegisterPosting[],
  ) => Promise<BridgePostingResult>;
  readonly unpost: (
    transaction: TimeSheetBillingTransaction,
    recorder: LedgerRecorderRef,
    actor: TimeSheetBillingActor,
  ) => Promise<readonly UnpostResult[]>;
}

export interface TimeSheetService {
  readonly createTimeSheet: (
    actor: TimeSheetBillingActor,
    input: CreateTimeSheetInput,
  ) => Promise<TimeSheetView>;
  readonly upsertTimeSheet: (
    actor: TimeSheetBillingActor,
    input: UpsertTimeSheetInput,
  ) => Promise<TimeSheetView>;
  readonly updateTimeSheet: (
    actor: TimeSheetBillingActor,
    input: UpdateTimeSheetInput,
  ) => Promise<TimeSheetView>;
  readonly getTimeSheet: (
    actor: TimeSheetBillingActor,
    documentId: string,
  ) => Promise<TimeSheetView>;
  readonly listTimeSheets: (
    actor: TimeSheetBillingActor,
    options?: ListTimeSheetsOptions,
  ) => Promise<readonly TimeSheetView[]>;
  readonly softDeleteTimeSheet: (
    actor: TimeSheetBillingActor,
    input: SoftDeleteTimeSheetInput,
  ) => Promise<TimeSheetView>;
  readonly getHistory: (
    actor: TimeSheetBillingActor,
    documentId: string,
  ) => Promise<readonly TimeSheetHistoryEntry[]>;
  readonly markPaid: (
    actor: TimeSheetBillingActor,
    input: MarkTimeSheetPaidInput,
  ) => Promise<BillingPaidResult>;
}

export interface TimeSheetPostingService {
  readonly calculateTotals: (
    actor: TimeSheetBillingActor,
    documentId: string,
  ) => Promise<TimeSheetTotalsView>;
  readonly post: (
    actor: TimeSheetBillingActor,
    input: PostTimeSheetInput,
  ) => Promise<BillingPostingResult>;
  readonly unpost: (
    actor: TimeSheetBillingActor,
    input: UnpostTimeSheetInput,
  ) => Promise<BillingUnpostResult>;
}

export interface BillingRateService {
  readonly resolveClientRate: (
    actor: TimeSheetBillingActor,
    query: RateResolutionQuery,
  ) => Promise<BillingRateView>;
}

export interface RfcClosureService {
  readonly closeLinkedRfcs: (
    actor: TimeSheetBillingActor,
    input: CloseLinkedRfcsInput,
  ) => Promise<BillingRfcClosureResult>;
}

export interface TimeSheetBilling {
  readonly timeSheets: TimeSheetService;
  readonly posting: TimeSheetPostingService;
  readonly rates: BillingRateService;
  readonly rfcClosure: RfcClosureService;
}

export interface CreateTimeSheetBillingOptions {
  readonly transactions: TimeSheetBillingTransactionManager;
  readonly clock?: Clock | undefined;
  readonly logger?: DatabaseLogger | undefined;
  readonly idGenerator: IdGenerator;
  readonly rates: BillingRatePort;
  readonly clients: BillingClientPort;
  readonly projects: BillingProjectPort;
  readonly tasks: BillingTaskPort;
  readonly rfcs: BillingRfcPort;
  readonly time: BillingTimePort;
  readonly calendar: BillingCalendarPort;
  readonly ledger: BillingLedgerPort;
}

// ---------------------------------------------------------------------------
// Exact decimal helpers (documented rounding points)
// ---------------------------------------------------------------------------

function toDecimal(value: Decimal | string, field: string): Decimal {
  if (typeof value === "string") {
    if (value.trim() !== value || value.length === 0) {
      fail("TIMESHEETBILLING_INVALID_INPUT", `${field} must be a plain decimal string.`, {
        field,
      });
    }
    try {
      return parseDecimal(value);
    } catch {
      fail(
        "TIMESHEETBILLING_INVALID_INPUT",
        `${field} must be a plain decimal string without exponents or spaces.`,
        { field },
      );
    }
  }
  if (
    value === null ||
    typeof value !== "object" ||
    typeof value.coefficient !== "bigint" ||
    !Number.isInteger(value.scale)
  ) {
    fail("TIMESHEETBILLING_INVALID_INPUT", `${field} must be a Decimal or plain decimal string.`, {
      field,
    });
  }
  return value;
}

/** Half-away-from-zero rational rounding into a fixed decimal scale. */
function roundRatio(
  numerator: bigint,
  denominator: bigint,
  scale: number,
): Decimal {
  if (denominator === 0n) {
    fail("TIMESHEETBILLING_INVALID_INPUT", "Scale divisor must not be zero.", {
      field: "rate",
    });
  }
  const factor = 10n ** BigInt(scale);
  const scaledNumerator = numerator * factor;
  const negative = (scaledNumerator < 0n) !== (denominator < 0n);
  const absoluteNumerator =
    scaledNumerator < 0n ? -scaledNumerator : scaledNumerator;
  const absoluteDenominator = denominator < 0n ? -denominator : denominator;
  const quotient = absoluteNumerator / absoluteDenominator;
  const remainder = absoluteNumerator % absoluteDenominator;
  const rounded = remainder * 2n >= absoluteDenominator ? quotient + 1n : quotient;
  return decimalFromParts(negative ? -rounded : rounded, scale);
}

function scale2(value: Decimal, _field?: string): Decimal {
  if (value.scale === 2) {
    return value;
  }
  if (value.scale > 2) {
    return roundRatio(value.coefficient, 10n ** BigInt(value.scale - 2), 2);
  }
  return decimalFromParts(value.coefficient * 10n ** BigInt(2 - value.scale), 2);
}

/** 1C money boundary: every amount is rounded once to Number(*,2). */
function amountFromCents(cents: bigint): Decimal {
  return decimalFromParts(cents, 2);
}

// START_CONTRACT: calculateClientMinutesAmount
// INPUTS: Whole client minutes and an exact client-hour rate.
// OUTPUTS: Money amount rounded once to 2 fraction digits (half away from zero).
// ERRORS: TIMESHEETBILLING_INVALID_INPUT for a non-integer minute count or malformed rate.
// END_CONTRACT: calculateClientMinutesAmount
export function calculateClientMinutesAmount(
  minutes: number,
  rate: Decimal | string,
): Decimal {
  if (!Number.isInteger(minutes)) {
    fail("TIMESHEETBILLING_INVALID_INPUT", "minutes must be a whole number.", {
      field: "minutes",
    });
  }
  const exactRate = toDecimal(rate, "rate");
  const numerator = BigInt(minutes) * exactRate.coefficient * 100n;
  const denominator = 10n ** BigInt(exactRate.scale) * 60n;
  return amountFromCents(roundRatio(numerator, denominator, 0).coefficient);
}

// START_CONTRACT: calculateRfcLineAmount
// INPUTS: Exact 1C КоличествоЧасов (scale 2) and an exact client-hour rate.
// OUTPUTS: The RFC line Сумма rounded once to 2 fraction digits.
// ERRORS: TIMESHEETBILLING_INVALID_INPUT for malformed values.
// END_CONTRACT: calculateRfcLineAmount
export function calculateRfcLineAmount(
  hours: Decimal | string,
  rate: Decimal | string,
): Decimal {
  const exactHours = scale2(toDecimal(hours, "hours"), "hours");
  const exactRate = toDecimal(rate, "rate");
  const numerator = exactHours.coefficient * exactRate.coefficient * 100n;
  const denominator = 100n * 10n ** BigInt(exactRate.scale);
  return amountFromCents(roundRatio(numerator, denominator, 0).coefficient);
}

/** Rounds an exact hours Decimal to the dump's 2-fraction-digit hour attributes. */
function hoursFromMinutes(minutes: number): Decimal {
  if (!Number.isInteger(minutes)) {
    fail("TIMESHEETBILLING_INVALID_INPUT", "minutes must be a whole number.", {
      field: "minutes",
    });
  }
  return roundRatio(BigInt(minutes), 60n, 2);
}

// START_CONTRACT: splitHoursAtLimit
// INPUTS: Non-negative exact hours and a non-negative subscription-hours limit.
// OUTPUTS: The within-limit and over-limit portions at the greater input scale.
// ERRORS: TIMESHEETBILLING_INVALID_INPUT for negative or malformed values.
// END_CONTRACT: splitHoursAtLimit
/**
 * Documented subscription-hours split. The dump defines the limit rate columns but
 * no active LUVr BSL consumes them, so posting deliberately keeps the single
 * Ставка semantics; this helper exposes the split for authorized future changes and
 * tests without silently changing earned/billed amounts.
 */
export function splitHoursAtLimit(
  hours: Decimal | string,
  subscriptionHours: Decimal | string,
): { readonly withinLimitHours: Decimal; readonly overLimitHours: Decimal } {
  const exactHours = toDecimal(hours, "hours");
  const limit = toDecimal(subscriptionHours, "subscriptionHours");
  if (compareDecimal(exactHours, parseDecimal("0")) < 0) {
    fail("TIMESHEETBILLING_INVALID_INPUT", "hours must not be negative.", {
      field: "hours",
    });
  }
  if (compareDecimal(limit, parseDecimal("0")) < 0) {
    fail("TIMESHEETBILLING_INVALID_INPUT", "subscriptionHours must not be negative.", {
      field: "subscriptionHours",
    });
  }
  if (compareDecimal(exactHours, limit) <= 0) {
    return Object.freeze({
      withinLimitHours: exactHours,
      overLimitHours: decimalFromParts(0n, Math.max(exactHours.scale, 0)),
    });
  }
  return Object.freeze({
    withinLimitHours: limit,
    overLimitHours: addDecimal(exactHours, decimalFromParts(-limit.coefficient, limit.scale)),
  });
}

// START_CONTRACT: calculateBillingTotals
// INPUTS: Effective rate snapshot, billable task minutes, RFC line hours and non-billable/cloud inputs.
// OUTPUTS: Earned/billed/cloud totals and hour attributes with the dump's single rounding points.
// ERRORS: TIMESHEETBILLING_INVALID_INPUT for malformed or negative counts.
// END_CONTRACT: calculateBillingTotals
export function calculateBillingTotals(input: BillingTotalsInput): TimeSheetTotals {
  const rate = toDecimal(input.rate, "rate");
  if (input.taskClientMinutes < 0 || input.taskBillingMinutes < 0) {
    fail("TIMESHEETBILLING_INVALID_INPUT", "task minutes must not be negative.", {
      field: "taskClientMinutes",
    });
  }
  const nonBillableTask = input.nonBillableTaskBillingMinutes ?? 0;
  const nonBillableProject = input.nonBillableProjectTaskBillingMinutes ?? 0;
  if (nonBillableTask < 0 || nonBillableProject < 0) {
    fail(
      "TIMESHEETBILLING_INVALID_INPUT",
      "non-billable minutes must not be negative.",
      { field: "nonBillableTaskBillingMinutes" },
    );
  }
  const rfcLines = input.rfcLines;
  if (!Array.isArray(rfcLines)) {
    fail("TIMESHEETBILLING_INVALID_INPUT", "rfcLines must be an array.", {
      field: "rfcLines",
    });
  }
  let rfcHoursCoefficient = 0n;
  let rfcAmountCents = 0n;
  for (const [index, line] of rfcLines.entries()) {
    if (line === null || typeof line !== "object") {
      fail("TIMESHEETBILLING_INVALID_INPUT", "rfcLines entries must be objects.", {
        field: `rfcLines[${index}]`,
      });
    }
    const hours = scale2(toDecimal(line.hours, `rfcLines[${index}].hours`), "hours");
    if (hours.coefficient < 0n) {
      fail("TIMESHEETBILLING_INVALID_INPUT", "RFC hours must not be negative.", {
        field: `rfcLines[${index}].hours`,
      });
    }
    rfcHoursCoefficient += hours.coefficient;
    rfcAmountCents += calculateRfcLineAmount(hours, rate).coefficient;
  }
  const nonBillableRfcHours =
    input.nonBillableRfcHours === undefined
      ? decimalFromParts(0n, 2)
      : scale2(toDecimal(input.nonBillableRfcHours, "nonBillableRfcHours"), "nonBillableRfcHours");

  // Выставлено = (Задачи.БиллинговоеВремяКлиента/60 + Задания.КоличествоЧасов) * Ставка,
  // rounded once at the Number(15,2) header attribute.
  const invoicedCents = roundRatio(
    rate.coefficient *
      (BigInt(input.taskBillingMinutes) * 100n + 60n * rfcHoursCoefficient) *
      100n,
    10n ** BigInt(rate.scale) * 6000n,
    0,
  ).coefficient;

  // Заработано = Задания.Итог("Сумма") + Задачи.ТрудозатратыКЛ/60 * Ставка, rounded once.
  const taskDenominator = 10n ** BigInt(rate.scale) * 60n;
  const earnedCents = roundRatio(
    rfcAmountCents * taskDenominator +
      rate.coefficient * BigInt(input.taskClientMinutes) * 100n,
    taskDenominator,
    0,
  ).coefficient;

  const cloudUserCount = input.cloudUserCount ?? 0;
  if (!Number.isInteger(cloudUserCount) || cloudUserCount < 0) {
    fail("TIMESHEETBILLING_INVALID_INPUT", "cloudUserCount must be a non-negative integer.", {
      field: "cloudUserCount",
    });
  }
  const cloudUserCost =
    input.cloudUserCost === undefined || input.cloudUserCost === null
      ? null
      : scale2(toDecimal(input.cloudUserCost, "cloudUserCost"), "cloudUserCost");
  const cloudCost =
    cloudUserCost === null
      ? amountFromCents(0n)
      : amountFromCents(cloudUserCost.coefficient * BigInt(cloudUserCount));

  const totalHours = roundRatio(
    BigInt(input.taskBillingMinutes) * 100n + 60n * rfcHoursCoefficient,
    6000n,
    2,
  );
  const taskHours = hoursFromMinutes(input.taskBillingMinutes);
  const rfcHours = decimalFromParts(rfcHoursCoefficient, 2);
  const nonBillableTaskHours = hoursFromMinutes(nonBillableTask);
  const nonBillableProjectTaskHours = hoursFromMinutes(nonBillableProject);

  return Object.freeze({
    rate,
    rateEffectiveDate: input.rateEffectiveDate ?? null,
    earned: amountFromCents(earnedCents),
    invoiced: amountFromCents(invoicedCents),
    cloudCost,
    totalHours,
    taskHours,
    rfcHours,
    nonBillableTaskHours,
    nonBillableProjectTaskHours,
    nonBillableRfcHours,
    taskClientMinutes: input.taskClientMinutes,
    taskBillingMinutes: input.taskBillingMinutes,
    cloudUserCount,
    billableDayCount: input.billableDayCount ?? 0,
  });
}

export interface TimeSheetLineAmounts {
  readonly earned: Decimal | null;
  readonly billed: Decimal | null;
}

// START_CONTRACT: calculateLineAmounts
// INPUTS: A line's canonical group, whole client/billing minutes, RFC hours/amount and the effective rate.
// OUTPUTS: Derived per-line earned/billed values; null for explicitly non-billable lines.
// ERRORS: TIMESHEETBILLING_INVALID_INPUT for a malformed group, minutes or rate.
// END_CONTRACT: calculateLineAmounts
/**
 * Derived per-line projection at the documented money rounding point. Task lines
 * use ТрудозатратыКЛ for earned and БиллинговоеВремяКлиента for billed; RFC lines
 * use their stored Сумма (or hours * rate). Non-billable groups return null because
 * the dump never includes them in earned/billed totals.
 */
export function calculateLineAmounts(
  line: Pick<
    TimeSheetLine,
    "group" | "clientMinutes" | "billingMinutes" | "hours" | "amount"
  >,
  rate: Decimal | string,
): TimeSheetLineAmounts {
  const group = canonicalValue(
    line.group,
    "group",
    TIMESHEET_LINE_GROUPS,
    TIMESHEET_GROUP_SET,
  );
  if (group === "Задания") {
    const amount =
      line.amount ??
      (line.hours === null ? null : calculateRfcLineAmount(line.hours, rate));
    return Object.freeze({ earned: amount, billed: amount });
  }
  if (group === "Задачи" || group === "ЗадачиПоПроектам") {
    return Object.freeze({
      earned: calculateClientMinutesAmount(line.clientMinutes, rate),
      billed: calculateClientMinutesAmount(line.billingMinutes, rate),
    });
  }
  return Object.freeze({ earned: null, billed: null });
}

// ---------------------------------------------------------------------------
// Runtime validation and authorization
// ---------------------------------------------------------------------------

interface BillingRuntime {
  readonly transactions: TimeSheetBillingTransactionManager;
  readonly clock: Clock;
  readonly logger: DatabaseLogger;
  readonly ids: IdGenerator;
  readonly rates: BillingRatePort;
  readonly clients: BillingClientPort;
  readonly projects: BillingProjectPort;
  readonly tasks: BillingTaskPort;
  readonly rfcs: BillingRfcPort;
  readonly time: BillingTimePort;
  readonly calendar: BillingCalendarPort;
  readonly ledger: BillingLedgerPort;
}

function assertRecord(
  value: unknown,
  field: string,
): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    fail("TIMESHEETBILLING_INVALID_INPUT", `${field} must be an object.`, { field });
  }
  return value as Record<string, unknown>;
}

function requireString(value: unknown, field: string, maxLength = 500): string {
  if (typeof value !== "string") {
    fail("TIMESHEETBILLING_INVALID_INPUT", `${field} must be a string.`, { field });
  }
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > maxLength) {
    fail(
      "TIMESHEETBILLING_INVALID_INPUT",
      `${field} must contain 1..${maxLength} non-whitespace characters.`,
      { field },
    );
  }
  return trimmed;
}

function requireId(value: unknown, field: string): string {
  return requireString(value, field, 200);
}

function optionalString(
  value: unknown,
  field: string,
  maxLength = 500,
): string | null {
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value !== "string") {
    fail("TIMESHEETBILLING_INVALID_INPUT", `${field} must be a string or null.`, {
      field,
    });
  }
  const trimmed = value.trim();
  if (trimmed.length > maxLength) {
    fail(
      "TIMESHEETBILLING_INVALID_INPUT",
      `${field} must contain at most ${maxLength} characters.`,
      { field },
    );
  }
  return trimmed.length === 0 ? null : trimmed;
}

function optionalTimestamp(
  value: unknown,
  field: string,
): UtcTimestamp | null {
  if (value === undefined || value === null) {
    return null;
  }
  try {
    return toUtcTimestamp(value as UtcTimestamp | string | Date);
  } catch {
    fail(
      "TIMESHEETBILLING_INVALID_INPUT",
      `${field} must be a canonical UTC timestamp.`,
      { field },
    );
  }
}

function requireTimestamp(value: unknown, field: string): UtcTimestamp {
  const timestamp = optionalTimestamp(value, field);
  if (timestamp === null) {
    fail("TIMESHEETBILLING_INVALID_INPUT", `${field} is required.`, { field });
  }
  return timestamp;
}

function requireDate(value: unknown, field: string): string {
  const text = requireString(value, field, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    fail("TIMESHEETBILLING_INVALID_INPUT", `${field} must be YYYY-MM-DD.`, {
      field,
    });
  }
  return text;
}

function requireMinutes(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isInteger(value)) {
    fail("TIMESHEETBILLING_INVALID_INPUT", `${field} must be whole minutes.`, {
      field,
    });
  }
  if (value < -999 || value > 999) {
    fail(
      "TIMESHEETBILLING_INVALID_INPUT",
      `${field} must fit the dump's Number(3,0) minute column.`,
      { field },
    );
  }
  return value;
}

function requireHourValue(value: unknown, field: string): Decimal {
  const decimal = scale2(toDecimal(value as Decimal | string, field), field);
  if (decimal.coefficient < 0n) {
    fail("TIMESHEETBILLING_INVALID_INPUT", `${field} must not be negative.`, {
      field,
    });
  }
  if (decimal.scale === 2 && decimal.coefficient >= 10n ** 10n) {
    fail(
      "TIMESHEETBILLING_INVALID_INPUT",
      `${field} must fit the dump's Number(10,2) hour column.`,
      { field },
    );
  }
  return decimal;
}

function canonicalValue<T extends string>(
  value: unknown,
  field: string,
  allowed: readonly T[],
  set: ReadonlySet<string>,
): T {
  if (typeof value !== "string" || !set.has(value)) {
    fail(
      "TIMESHEETBILLING_INVALID_INPUT",
      `${field} must be one of ${allowed.join(", ")}.`,
      { field },
    );
  }
  return value as T;
}

function effectivePermissions(
  actor: TimeSheetBillingActor,
): readonly TimeSheetBillingPermission[] {
  const granted = new Set<TimeSheetBillingPermission>();
  for (const permission of actor.permissions) {
    granted.add(permission as TimeSheetBillingPermission);
  }
  for (const role of actor.roles) {
    const roleGrants = ROLE_PERMISSIONS[role];
    if (roleGrants === undefined) {
      continue;
    }
    for (const permission of roleGrants) {
      granted.add(permission);
    }
  }
  return Object.freeze([...granted]);
}

function validateActor(actor: unknown): TimeSheetBillingActor {
  const record = assertRecord(actor, "actor");
  const id = requireId(record["id"], "actor.id");
  const kind = record["kind"];
  if (kind !== "internal" && kind !== "client") {
    fail(
      "TIMESHEETBILLING_POLICY_VIOLATION",
      "actor.kind must be internal or client.",
      { field: "actor.kind" },
    );
  }
  const employerId = requireId(record["employerId"], "actor.employerId");
  const roles = record["roles"];
  const permissions = record["permissions"];
  if (!Array.isArray(roles) || !Array.isArray(permissions)) {
    fail(
      "TIMESHEETBILLING_POLICY_VIOLATION",
      "actor roles and permissions must be arrays.",
      { field: "actor.permissions" },
    );
  }
  for (const role of roles) {
    if (typeof role !== "string") {
      fail(
        "TIMESHEETBILLING_POLICY_VIOLATION",
        "actor roles must be strings.",
        { field: "actor.roles" },
      );
    }
  }
  for (const permission of permissions) {
    if (typeof permission !== "string" || !PERMISSION_SET.has(permission)) {
      fail(
        "TIMESHEETBILLING_POLICY_VIOLATION",
        "Only the canonical M-003 13-permission vocabulary is accepted.",
        { field: "actor.permissions" },
      );
    }
  }
  return Object.freeze({
    id,
    kind,
    employerId,
    roles: Object.freeze([...roles] as string[]),
    permissions: Object.freeze([...permissions] as string[]),
  });
}

function requireInternalRead(actor: unknown): TimeSheetBillingActor {
  const validated = validateActor(actor);
  if (validated.kind !== "internal") {
    fail(
      "TIMESHEETBILLING_POLICY_VIOLATION",
      "Billing documents are internal; client actors never receive billing state.",
      { field: "actor.kind" },
    );
  }
  const permissions = effectivePermissions(validated);
  if (!permissions.includes("payroll:read") && !permissions.includes("rate:read")) {
    fail(
      "TIMESHEETBILLING_POLICY_VIOLATION",
      "Reading billing requires the canonical payroll:read or rate:read permission.",
      { field: "actor.permissions" },
    );
  }
  return validated;
}

function requireRateRead(actor: unknown): TimeSheetBillingActor {
  const validated = validateActor(actor);
  if (validated.kind !== "internal") {
    fail(
      "TIMESHEETBILLING_POLICY_VIOLATION",
      "Client-hour rates are internal finance data.",
      { field: "actor.kind" },
    );
  }
  const permissions = effectivePermissions(validated);
  if (!permissions.includes("rate:read") && !permissions.includes("payroll:read")) {
    fail(
      "TIMESHEETBILLING_POLICY_VIOLATION",
      "Resolving client rates requires rate:read or payroll:read.",
      { field: "actor.permissions" },
    );
  }
  return validated;
}

function requireMutation(actor: unknown): TimeSheetBillingActor {
  const validated = requireInternalRead(actor);
  if (!effectivePermissions(validated).includes("payroll:read")) {
    fail(
      "TIMESHEETBILLING_POLICY_VIOLATION",
      "Billing mutations require the canonical payroll:read permission.",
      { field: "actor.permissions" },
    );
  }
  const canMutate = validated.roles.some((role) =>
    (TIMESHEET_BILLING_WRITE_ROLES as readonly string[]).includes(role),
  );
  if (!canMutate) {
    fail(
      "TIMESHEETBILLING_POLICY_VIOLATION",
      "Billing mutations require the administrator or manager role.",
      { field: "actor.roles" },
    );
  }
  return validated;
}

function ledgerActor(actor: TimeSheetBillingActor): LedgerActor {
  return Object.freeze({
    id: actor.id,
    employerId: actor.employerId,
    kind: actor.kind,
    roles: actor.roles,
    permissions: effectivePermissions(actor),
  });
}

function resolveLogger(logger: DatabaseLogger | undefined): DatabaseLogger {
  if (logger === undefined) {
    return Object.freeze({ info: () => undefined });
  }
  if (logger === null || typeof logger.info !== "function") {
    fail("TIMESHEETBILLING_INVALID_INPUT", "logger must provide info().", {
      field: "logger",
    });
  }
  return logger;
}

function logSafely(
  logger: DatabaseLogger,
  level: "info" | "warn" | "error",
  message: string,
): void {
  try {
    if (level === "info") {
      logger.info(message);
      return;
    }
    if (level === "warn") {
      logger.warn?.(message);
      return;
    }
    logger.error?.(message);
  } catch {
    // Logging is best-effort and must never fail a committed domain operation.
  }
}

function resolveIdGenerator(ids: IdGenerator | undefined): IdGenerator {
  if (typeof ids !== "function") {
    fail(
      "TIMESHEETBILLING_INVALID_INPUT",
      "idGenerator must be an injected function.",
      { field: "idGenerator" },
    );
  }
  return ids;
}

// ---------------------------------------------------------------------------
// Projection helpers
// ---------------------------------------------------------------------------

function totalsView(totals: TimeSheetTotals): TimeSheetTotalsView {
  return Object.freeze({
    rate: formatDecimal(totals.rate),
    rateEffectiveDate: totals.rateEffectiveDate,
    currency: TIMESHEET_BILLING_CURRENCY,
    earned: formatDecimal(totals.earned),
    invoiced: formatDecimal(totals.invoiced),
    cloudCost: formatDecimal(totals.cloudCost),
    totalHours: formatDecimal(totals.totalHours),
    taskHours: formatDecimal(totals.taskHours),
    rfcHours: formatDecimal(totals.rfcHours),
    nonBillableTaskHours: formatDecimal(totals.nonBillableTaskHours),
    nonBillableProjectTaskHours: formatDecimal(totals.nonBillableProjectTaskHours),
    nonBillableRfcHours: formatDecimal(totals.nonBillableRfcHours),
    taskClientMinutes: totals.taskClientMinutes,
    taskBillingMinutes: totals.taskBillingMinutes,
    cloudUserCount: totals.cloudUserCount,
    billableDayCount: totals.billableDayCount,
  });
}

function lineView(line: TimeSheetLine): TimeSheetLineView {
  return Object.freeze({
    ...line,
    rate: line.rate === null ? null : formatDecimal(line.rate),
    amount: line.amount === null ? null : formatDecimal(line.amount),
    hours: line.hours === null ? null : formatDecimal(line.hours),
    profitPercent:
      line.profitPercent === null ? null : formatDecimal(line.profitPercent),
  });
}

export function timeSheetToView(document: TimeSheet): TimeSheetView {
  return Object.freeze({
    ...document,
    lines: Object.freeze(document.lines.map((line) => lineView(line))),
    cloudLines: Object.freeze(document.cloudLines.map((line) => Object.freeze({ ...line }))),
    totals: totalsView(document.totals),
  });
}

// ---------------------------------------------------------------------------
// Reference resolution
// ---------------------------------------------------------------------------

async function requireClient(
  runtime: BillingRuntime,
  tenantId: string,
  clientId: string,
): Promise<BillingClientRecord> {
  const id = requireId(clientId, "clientId");
  const client = await runtime.clients.findById(tenantId, id);
  if (client === null) {
    fail(
      "TIMESHEETBILLING_UNKNOWN_REFERENCE",
      `Client ${id} was not found in this tenant.`,
      { field: "clientId", details: { clientId: id } },
    );
  }
  if (client.deleted === true) {
    fail(
      "TIMESHEETBILLING_UNKNOWN_REFERENCE",
      `Client ${id} is deleted.`,
      { field: "clientId", details: { clientId: id } },
    );
  }
  return client;
}

async function validateProjectId(
  runtime: BillingRuntime,
  tenantId: string,
  projectId: string | null,
  clientId: string,
): Promise<string | null> {
  if (projectId === null) {
    return null;
  }
  const id = requireId(projectId, "projectId");
  const project = await runtime.projects.findById(tenantId, id);
  if (project === null) {
    fail(
      "TIMESHEETBILLING_UNKNOWN_REFERENCE",
      `Project ${id} was not found in this tenant.`,
      { field: "projectId", details: { projectId: id } },
    );
  }
  if (project.clientId !== clientId) {
    fail(
      "TIMESHEETBILLING_INVALID_INPUT",
      "The project does not belong to the timesheet client.",
      { field: "projectId", details: { projectId: id } },
    );
  }
  return id;
}

async function resolveRateSnapshot(
  runtime: BillingRuntime,
  tenantId: string,
  clientId: string,
  documentDate: UtcTimestamp,
): Promise<BillingRateSnapshot> {
  const businessDate = documentDate.slice(0, 10);
  const resolution = await runtime.rates.resolveClientRate({
    tenantId,
    clientId,
    businessDate,
  });
  if (!resolution.found) {
    fail(
      "TIMESHEETBILLING_NO_EFFECTIVE_RATE",
      `No client-hour rate is effective on ${businessDate}; add a dated Договоры.СтоимостьКлиентскогоЧаса row before billing.`,
      { field: "documentDate", details: { clientId, businessDate } },
    );
  }
  logSafely(
    runtime.logger,
    "info",
    `${TIMESHEET_BILLING_LOG_MARKERS.resolveRate} Effective client rate resolved for the document date.`,
  );
  return resolution.rate;
}

function parseOptionalMinutes(value: unknown, field: string): number | null {
  if (value === undefined || value === null) {
    return null;
  }
  return requireMinutes(value, field);
}

// ---------------------------------------------------------------------------
// Line normalization
// ---------------------------------------------------------------------------

interface LineContext {
  readonly runtime: BillingRuntime;
  readonly tenantId: string;
  readonly clientId: string;
  readonly rate: BillingRateSnapshot | null;
  readonly now: UtcTimestamp;
}

async function normalizeTaskLine(
  context: LineContext,
  raw: TimeSheetTaskLineInput,
  lineNumber: number,
  id: string,
): Promise<TimeSheetLine> {
  const group = canonicalValue(
    raw.group,
    "lines[].group",
    TIMESHEET_LINE_GROUPS,
    TIMESHEET_GROUP_SET,
  );
  const taskId = requireId(raw.taskId, "lines[].taskId");
  const task = await context.runtime.tasks.findById(context.tenantId, taskId);
  if (task === null || task.deleted === true) {
    fail(
      "TIMESHEETBILLING_UNKNOWN_REFERENCE",
      `Task ${taskId} was not found in this tenant.`,
      { field: "lines[].taskId", details: { taskId } },
    );
  }
  if (task.clientId !== context.clientId) {
    fail(
      "TIMESHEETBILLING_INVALID_INPUT",
      `Task ${taskId} belongs to another client; a timesheet cannot mix clients.`,
      { field: "lines[].taskId", details: { taskId } },
    );
  }
  const projectId = await validateProjectId(
    context.runtime,
    context.tenantId,
    raw.projectId === undefined ? task.projectId ?? null : raw.projectId,
    context.clientId,
  );
  const billingDate =
    optionalTimestamp(raw.billingDate, "lines[].billingDate") ??
    task.billingDate ??
    null;
  const clientMinutes =
    parseOptionalMinutes(raw.clientMinutes, "lines[].clientMinutes") ??
    task.clientTimeMinutes ??
    0;
  const explicitBillingMinutes = parseOptionalMinutes(
    raw.billingMinutes,
    "lines[].billingMinutes",
  );
  const billedFromTime =
    explicitBillingMinutes === null
      ? await context.runtime.time.getBilledClientMinutes({
          tenantId: context.tenantId,
          taskId,
          billingDate: billingDate === null ? null : billingDate.slice(0, 10),
        })
      : null;
  const billingMinutes =
    explicitBillingMinutes ??
    billedFromTime ??
    task.clientTimeMinutes ??
    0;
  return Object.freeze({
    id,
    group,
    lineNumber,
    taskId,
    rfcId: null,
    projectId,
    subProjectId:
      raw.subProjectId === undefined
        ? task.subProjectId ?? null
        : optionalString(raw.subProjectId, "lines[].subProjectId", 200),
    responsibleId:
      raw.responsibleId === undefined
        ? task.responsibleId ?? null
        : optionalString(raw.responsibleId, "lines[].responsibleId", 200),
    initiatorId:
      raw.initiatorId === undefined
        ? task.initiatorId ?? null
        : optionalString(raw.initiatorId, "lines[].initiatorId", 200),
    description:
      optionalString(raw.description, "lines[].description", 2000) ??
      task.descriptionForTimeSheet ??
      task.description ??
      null,
    descriptionForTimeSheet: task.descriptionForTimeSheet ?? null,
    clientComment: optionalString(raw.clientComment, "lines[].clientComment", 2000),
    internalComment: optionalString(raw.internalComment, "lines[].internalComment", 2000),
    createdAt:
      optionalTimestamp(raw.createdAt, "lines[].createdAt") ??
      task.createdAt ??
      null,
    billingDate,
    clientMinutes,
    billingMinutes,
    responsibleMinutes:
      parseOptionalMinutes(raw.responsibleMinutes, "lines[].responsibleMinutes") ?? 0,
    executorMinutes:
      parseOptionalMinutes(raw.executorMinutes, "lines[].executorMinutes") ?? 0,
    rate: null,
    amount: null,
    hours: null,
    profitPercent: null,
  });
}

function profitPercentFor(
  agreedHours: string | undefined,
  hours: Decimal,
): Decimal | null {
  if (agreedHours === undefined) {
    return null;
  }
  let agreed: Decimal;
  try {
    agreed = scale2(parseDecimal(agreedHours), "agreedHours");
  } catch {
    return null;
  }
  if (hours.coefficient === 0n) {
    return decimalFromParts(0n, 1);
  }
  const difference = addDecimal(
    agreed,
    decimalFromParts(-hours.coefficient, hours.scale),
  );
  const numerator = difference.coefficient * 100n;
  const denominator = hours.coefficient;
  return roundRatio(numerator, denominator, 1);
}

async function normalizeRfcLine(
  context: LineContext,
  raw: TimeSheetRfcLineInput,
  lineNumber: number,
  id: string,
): Promise<TimeSheetLine> {
  const group = canonicalValue(
    raw.group,
    "lines[].group",
    TIMESHEET_LINE_GROUPS,
    TIMESHEET_GROUP_SET,
  );
  const rfcId = requireId(raw.rfcId, "lines[].rfcId");
  const rfc = await context.runtime.rfcs.findById(context.tenantId, rfcId);
  if (rfc === null || rfc.deleted === true) {
    fail(
      "TIMESHEETBILLING_UNKNOWN_REFERENCE",
      `RFC ${rfcId} was not found in this tenant.`,
      { field: "lines[].rfcId", details: { rfcId } },
    );
  }
  if (rfc.clientId !== context.clientId) {
    fail(
      "TIMESHEETBILLING_INVALID_INPUT",
      `RFC ${rfcId} belongs to another client; a timesheet cannot mix clients.`,
      { field: "lines[].rfcId", details: { rfcId } },
    );
  }
  const hours = requireHourValue(raw.hours, "lines[].hours");
  const billable = group === "Задания";
  const rate = context.rate;
  if (rate === null && billable) {
    fail(
      "TIMESHEETBILLING_NO_EFFECTIVE_RATE",
      "Billable RFC lines require an effective client-hour rate on the document date.",
      { field: "documentDate", details: { rfcId } },
    );
  }
  const projectId = await validateProjectId(
    context.runtime,
    context.tenantId,
    raw.projectId === undefined ? rfc.projectId ?? null : raw.projectId,
    context.clientId,
  );
  const exactRate = rate === null ? null : parseDecimal(rate.rate);
  return Object.freeze({
    id,
    group,
    lineNumber,
    taskId: null,
    rfcId,
    projectId,
    subProjectId: null,
    responsibleId:
      raw.responsibleId === undefined
        ? rfc.responsibleId ?? null
        : optionalString(raw.responsibleId, "lines[].responsibleId", 200),
    initiatorId:
      raw.initiatorId === undefined
        ? rfc.initiatorId ?? null
        : optionalString(raw.initiatorId, "lines[].initiatorId", 200),
    description:
      optionalString(raw.description, "lines[].description", 2000) ??
      rfc.description ??
      null,
    descriptionForTimeSheet: optionalString(
      raw.descriptionForTimeSheet,
      "lines[].descriptionForTimeSheet",
      2000,
    ),
    clientComment: optionalString(raw.clientComment, "lines[].clientComment", 2000),
    internalComment: null,
    createdAt: null,
    billingDate: null,
    clientMinutes: 0,
    billingMinutes: 0,
    responsibleMinutes: 0,
    executorMinutes: 0,
    rate: exactRate,
    amount:
      exactRate === null ? null : calculateRfcLineAmount(hours, exactRate),
    hours,
    profitPercent: profitPercentFor(rfc.agreedHours, hours),
  });
}

async function normalizeLines(
  context: LineContext,
  inputs: readonly TimeSheetLineInput[],
  idGenerator: IdGenerator,
): Promise<readonly TimeSheetLine[]> {
  if (!Array.isArray(inputs)) {
    fail("TIMESHEETBILLING_INVALID_INPUT", "lines must be an array.", {
      field: "lines",
    });
  }
  const lines: TimeSheetLine[] = [];
  for (const [index, raw] of inputs.entries()) {
    const record = assertRecord(raw, `lines[${index}]`);
    const group = record["group"];
    if (typeof group !== "string" || !TIMESHEET_GROUP_SET.has(group)) {
      fail(
        "TIMESHEETBILLING_INVALID_INPUT",
        `lines[${index}].group must be one of ${TIMESHEET_LINE_GROUPS.join(", ")}.`,
        { field: `lines[${index}].group` },
      );
    }
    const id = idGenerator();
    if (group === "Задания" || group === "ЗаданияНеоплачиваемые") {
      lines.push(
        await normalizeRfcLine(
          context,
          record as unknown as TimeSheetRfcLineInput,
          index + 1,
          id,
        ),
      );
    } else {
      lines.push(
        await normalizeTaskLine(
          context,
          record as unknown as TimeSheetTaskLineInput,
          index + 1,
          id,
        ),
      );
    }
  }
  return Object.freeze(lines);
}

function normalizeCloudLines(
  inputs: readonly TimeSheetCloudLineInput[],
  idGenerator: IdGenerator,
): readonly TimeSheetCloudLine[] {
  if (!Array.isArray(inputs)) {
    fail("TIMESHEETBILLING_INVALID_INPUT", "cloudLines must be an array.", {
      field: "cloudLines",
    });
  }
  return Object.freeze(
    inputs.map((raw, index) => {
      const record = assertRecord(raw, `cloudLines[${index}]`);
      const startDate = optionalTimestamp(record["startDate"], `cloudLines[${index}].startDate`);
      const endDate = optionalTimestamp(record["endDate"], `cloudLines[${index}].endDate`);
      if (startDate !== null && endDate !== null && startDate > endDate) {
        fail(
          "TIMESHEETBILLING_INVALID_INPUT",
          `cloudLines[${index}] startDate must not be after endDate.`,
          { field: `cloudLines[${index}].startDate` },
        );
      }
      return Object.freeze({
        id: idGenerator(),
        lineNumber: index + 1,
        userId: requireId(record["userId"], `cloudLines[${index}].userId`),
        startDate,
        endDate,
        login: optionalString(record["login"], `cloudLines[${index}].login`, 200),
      });
    }),
  );
}

// ---------------------------------------------------------------------------
// Totals from an aggregate
// ---------------------------------------------------------------------------

function linesIn(
  document: Pick<TimeSheet, "lines">,
  group: TimeSheetLineGroup,
): readonly TimeSheetLine[] {
  return document.lines.filter((line) => line.group === group);
}

function totalsFromDocument(
  document: Pick<TimeSheet, "lines" | "cloudLines" | "periodStart" | "periodEnd">,
  rate: Decimal,
  rateEffectiveDate: string | null,
  billableDayCount: number,
): TimeSheetTotals {
  const taskLines = linesIn(document, "Задачи");
  const rfcLines = linesIn(document, "Задания");
  const nonBillableTaskLines = linesIn(document, "ЗадачиНеоплачиваемые");
  const nonBillableProjectLines = linesIn(document, "ЗадачиПоПроектамНеоплачиваемые");
  const nonBillableRfcLines = linesIn(document, "ЗаданияНеоплачиваемые");
  const cloudUserCount = new Set(document.cloudLines.map((line) => line.userId)).size;
  const nonBillableRfcHours = nonBillableRfcLines.reduce(
    (total, line) =>
      addDecimal(total, line.hours ?? decimalFromParts(0n, 2)),
    decimalFromParts(0n, 2),
  );
  return calculateBillingTotals({
    rate,
    rateEffectiveDate,
    taskClientMinutes: taskLines.reduce((total, line) => total + line.clientMinutes, 0),
    taskBillingMinutes: taskLines.reduce((total, line) => total + line.billingMinutes, 0),
    rfcLines: rfcLines.map((line) => ({ hours: line.hours ?? "0.00" })),
    nonBillableTaskBillingMinutes: nonBillableTaskLines.reduce(
      (total, line) => total + line.billingMinutes,
      0,
    ),
    nonBillableProjectTaskBillingMinutes: nonBillableProjectLines.reduce(
      (total, line) => total + line.billingMinutes,
      0,
    ),
    nonBillableRfcHours,
    cloudUserCount,
    cloudUserCost: null,
    billableDayCount,
  });
}

// The cloud user cost is applied separately because it comes from the rate snapshot.
function totalsWithCloudCost(
  totals: TimeSheetTotals,
  document: Pick<TimeSheet, "cloudLines">,
  cloudUserCost: string | null,
): TimeSheetTotals {
  const cloudUserCount = new Set(document.cloudLines.map((line) => line.userId)).size;
  if (cloudUserCount === 0) {
    return Object.freeze({ ...totals, cloudCost: decimalFromParts(0n, 2) });
  }
  if (cloudUserCost === null) {
    fail(
      "TIMESHEETBILLING_NO_CLOUD_PRICE",
      "The effective rate has no cloud user cost; Договоры.СтоимостьКлиентскогоЧаса must define СтоимостьПользователяВОблаке before billing cloud users.",
      { field: "cloudLines" },
    );
  }
  const cost = scale2(parseDecimal(cloudUserCost), "cloudUserCost");
  return Object.freeze({
    ...totals,
    cloudUserCount,
    cloudCost: amountFromCents(cost.coefficient * BigInt(cloudUserCount)),
  });
}

// ---------------------------------------------------------------------------
// Document building
// ---------------------------------------------------------------------------

interface BuildRequest {
  readonly input: UpdateTimeSheetInput | CreateTimeSheetInput;
  readonly existing: TimeSheet | null;
  readonly now: UtcTimestamp;
}

function pickValue<T>(next: T | undefined, previous: T): T {
  return next === undefined ? previous : next;
}

function resolveStatus(
  next: TimeSheetStatus | undefined,
  previous: TimeSheetStatus,
): TimeSheetStatus {
  if (next === undefined) {
    return previous;
  }
  return canonicalValue(next, "status", TIMESHEET_STATUSES, TIMESHEET_STATUS_SET);
}

function resolveType(
  next: TimeSheetType | undefined,
  previous: TimeSheetType,
): TimeSheetType {
  if (next === undefined) {
    return previous;
  }
  return canonicalValue(next, "type", TIMESHEET_TYPES, TIMESHEET_TYPE_SET);
}

function statusDates(
  status: TimeSheetStatus,
  existing: TimeSheet | null,
  input: UpdateTimeSheetInput | CreateTimeSheetInput,
  now: UtcTimestamp,
): {
  readonly approvalDate: UtcTimestamp | null;
  readonly invoiceDate: UtcTimestamp | null;
  readonly paymentDate: UtcTimestamp | null;
} {
  let approvalDate =
    optionalTimestamp(input.approvalDate, "approvalDate") ??
    existing?.approvalDate ??
    null;
  let invoiceDate =
    optionalTimestamp(input.invoiceDate, "invoiceDate") ??
    existing?.invoiceDate ??
    null;
  let paymentDate =
    optionalTimestamp(input.paymentDate, "paymentDate") ??
    existing?.paymentDate ??
    null;
  if (status === "Согласован") {
    approvalDate = now;
    invoiceDate = null;
    paymentDate = null;
  } else if (status === "ВыставленСчет") {
    invoiceDate = now;
    paymentDate = null;
  } else if (status === "Оплачен") {
    // The dump's payment branch tests the wrong enum, so no date is derived here;
    // an explicit payment date is the only documented way to record ДатаПоступленияДС.
    paymentDate = optionalTimestamp(input.paymentDate, "paymentDate") ?? existing?.paymentDate ?? null;
  }
  return Object.freeze({ approvalDate, invoiceDate, paymentDate });
}

async function daysInPeriod(
  runtime: BillingRuntime,
  tenantId: string,
  periodStart: UtcTimestamp,
  periodEnd: UtcTimestamp,
): Promise<number> {
  const from = periodStart.slice(0, 10);
  const to = periodEnd.slice(0, 10);
  const count = await runtime.calendar.countBillableDays(tenantId, from, to);
  if (!Number.isInteger(count) || count < 0) {
    fail(
      "TIMESHEETBILLING_INVALID_INPUT",
      "The production calendar returned an invalid billable-day count.",
      { field: "periodStart" },
    );
  }
  return count;
}

async function duplicateRfcFailure(
  tx: TimeSheetBillingTransaction,
  tenantId: string,
  documentId: string | null,
  lines: readonly TimeSheetLine[],
): Promise<void> {
  const seen = new Set<string>();
  for (const line of lines) {
    if (line.group !== "Задания" || line.rfcId === null) {
      continue;
    }
    if (seen.has(line.rfcId)) {
      fail(
        "TIMESHEETBILLING_DUPLICATE_RFC",
        `RFC ${line.rfcId} appears more than once in this timesheet.`,
        { field: "lines", details: { rfcId: line.rfcId } },
      );
    }
    seen.add(line.rfcId);
    const usage = await tx.repository.findRfcUsage(tenantId, line.rfcId, documentId);
    if (usage !== null) {
      fail(
        "TIMESHEETBILLING_DUPLICATE_RFC",
        `RFC ${line.rfcId} is already present in timesheet ${usage.documentId}.`,
        {
          field: "lines",
          details: {
            rfcId: line.rfcId,
            documentId: usage.documentId,
            documentNumber: usage.documentNumber,
          },
        },
      );
    }
  }
}

async function buildDocument(
  runtime: BillingRuntime,
  tx: TimeSheetBillingTransaction,
  actor: TimeSheetBillingActor,
  id: string,
  request: BuildRequest,
): Promise<TimeSheet> {
  const { input, existing, now } = request;
  const tenantId = actor.employerId;
  const clientId = requireId(
    pickValue((input as UpdateTimeSheetInput).clientId, existing?.clientId ?? ""),
    "clientId",
  );
  if (existing !== null && input.lines === undefined && existing.clientId !== clientId) {
    fail(
      "TIMESHEETBILLING_INVALID_INPUT",
      "clientId cannot change while the existing timesheet lines are preserved.",
      { field: "clientId" },
    );
  }
  await requireClient(runtime, tenantId, clientId);
  const type = resolveType(
    (input as UpdateTimeSheetInput).type,
    existing?.type ?? "ДляАкта",
  );
  const status = resolveStatus(
    (input as UpdateTimeSheetInput).status,
    existing?.status ?? "Согласование",
  );
  const periodStart = requireTimestamp(
    pickValue((input as UpdateTimeSheetInput).periodStart, existing?.periodStart),
    "periodStart",
  );
  const periodEnd = requireTimestamp(
    pickValue((input as UpdateTimeSheetInput).periodEnd, existing?.periodEnd),
    "periodEnd",
  );
  if (periodStart > periodEnd) {
    fail(
      "TIMESHEETBILLING_INVALID_INPUT",
      "periodStart must not be after periodEnd.",
      { field: "periodStart" },
    );
  }
  const documentDate = requireTimestamp(
    pickValue((input as UpdateTimeSheetInput).documentDate, existing?.documentDate ?? now),
    "documentDate",
  );
  const authorId = requireId(
    pickValue((input as UpdateTimeSheetInput).authorId, existing?.authorId ?? actor.id),
    "authorId",
  );
  const responsibleId = requireId(
    pickValue(
      (input as UpdateTimeSheetInput).responsibleId,
      existing?.responsibleId ?? authorId,
    ),
    "responsibleId",
  );
  const projectId = await validateProjectId(
    runtime,
    tenantId,
    pickValue((input as UpdateTimeSheetInput).projectId, existing?.projectId ?? null),
    clientId,
  );
  const { approvalDate, invoiceDate, paymentDate } = statusDates(
    status,
    existing,
    input,
    now,
  );
  const sourceCode =
    optionalString((input as UpdateTimeSheetInput).sourceCode, "sourceCode", 50) ??
    existing?.sourceCode ??
    null;
  const sourceUuid =
    optionalString((input as UpdateTimeSheetInput).sourceUuid, "sourceUuid", 36) ??
    existing?.sourceUuid ??
    null;

  const inputs = (input as UpdateTimeSheetInput).lines;
  const resettable = inputs !== undefined;
  const hasBillableLines =
    resettable || existing === null
      ? (inputs ?? []).some(
          (line) =>
            line.group === "Задачи" ||
            line.group === "ЗадачиПоПроектам" ||
            line.group === "Задания",
        )
      : existing.lines.some(
          (line) =>
            line.group === "Задачи" ||
            line.group === "ЗадачиПоПроектам" ||
            line.group === "Задания",
        );
  const cloudInputs = (input as UpdateTimeSheetInput).cloudLines;
  const cloudCount = cloudInputs === undefined
    ? existing?.cloudLines.length ?? 0
    : cloudInputs.length;
  const needsRate = hasBillableLines || cloudCount > 0;
  const rate =
    needsRate ? await resolveRateSnapshot(runtime, tenantId, clientId, documentDate) : null;

  let lines: readonly TimeSheetLine[];
  if (inputs === undefined) {
    lines = existing?.lines ?? Object.freeze([]);
  } else {
    lines = await normalizeLines(
      { runtime, tenantId, clientId, rate, now },
      inputs,
      runtime.ids,
    );
  }
  const cloudLines =
    cloudInputs === undefined
      ? existing?.cloudLines ?? Object.freeze([])
      : normalizeCloudLines(cloudInputs, runtime.ids);
  if (rate !== null) {
    const resolvedRate = parseDecimal(rate.rate);
    lines = Object.freeze(
      lines.map((line) => {
        if (line.group !== "Задания" || line.hours === null) {
          return line;
        }
        return Object.freeze({
          ...line,
          rate: resolvedRate,
          amount: calculateRfcLineAmount(line.hours, resolvedRate),
        });
      }),
    );
  }
  for (const line of lines) {
    if (line.projectId !== null) {
      await validateProjectId(runtime, tenantId, line.projectId, clientId);
    }
  }
  const rateDecimal = rate === null ? decimalFromParts(0n, 2) : parseDecimal(rate.rate);
  const billableDayCount = await daysInPeriod(runtime, tenantId, periodStart, periodEnd);
  const baseTotals = totalsFromDocument(
    { lines, cloudLines, periodStart, periodEnd },
    rateDecimal,
    rate?.effectiveDate ?? null,
    billableDayCount,
  );
  const totals = totalsWithCloudCost(
    baseTotals,
    { cloudLines },
    rate?.cloudUserCost ?? null,
  );
  await duplicateRfcFailure(tx, tenantId, existing?.id ?? null, lines);

  const createdAt = existing?.createdAt ?? now;
  return Object.freeze({
    id,
    tenantId,
    number: existing?.number ?? null,
    type,
    status,
    clientId,
    projectId,
    authorId,
    responsibleId,
    name: optionalString((input as UpdateTimeSheetInput).name, "name", 300) ?? existing?.name ?? null,
    account: optionalString((input as UpdateTimeSheetInput).account, "account", 100) ?? existing?.account ?? null,
    incomingOrder:
      optionalString((input as UpdateTimeSheetInput).incomingOrder, "incomingOrder", 100) ??
      existing?.incomingOrder ??
      null,
    periodStart,
    periodEnd,
    documentDate,
    approvalDate,
    invoiceDate,
    paymentDate,
    lines,
    cloudLines,
    totals,
    posted: existing?.posted ?? false,
    postedAt: existing?.postedAt ?? null,
    sourceCode,
    sourceUuid,
    version: existing === null ? 1n : existing.version + 1n,
    isDeleted: false,
    deletedAt: null,
    createdAt,
    updatedAt: now,
  });
}

// ---------------------------------------------------------------------------
// Posting preparation
// ---------------------------------------------------------------------------

interface PostingPreparation {
  readonly totals: TimeSheetTotals;
  readonly bridge: readonly BridgeRegisterPosting[];
  readonly recorder: LedgerRecorderRef;
  readonly payByRfc: boolean;
}

function postingTaskGroup(payByRfc: boolean): TimeSheetTaskLineGroup {
  return payByRfc ? "ЗадачиПоПроектам" : "Задачи";
}

function documentNeedsRate(document: TimeSheet): boolean {
  return (
    document.cloudLines.length > 0 ||
    document.lines.some(
      (line) =>
        line.group === "Задачи" ||
        line.group === "ЗадачиПоПроектам" ||
        line.group === "Задания",
    )
  );
}

async function preparePosting(
  runtime: BillingRuntime,
  document: TimeSheet,
  _actor: TimeSheetBillingActor,
): Promise<PostingPreparation> {
  const tenantId = document.tenantId;
  const client = await requireClient(runtime, tenantId, document.clientId);
  const payByRfc = client.payByRfc === true;
  const rate = documentNeedsRate(document)
    ? await resolveRateSnapshot(
        runtime,
        tenantId,
        document.clientId,
        document.documentDate,
      )
    : null;
  const rateDecimal = rate === null ? decimalFromParts(0n, 2) : parseDecimal(rate.rate);
  const billableDayCount = await daysInPeriod(
    runtime,
    tenantId,
    document.periodStart,
    document.periodEnd,
  );
  const baseTotals = totalsFromDocument(
    document,
    rateDecimal,
    rate?.effectiveDate ?? null,
    billableDayCount,
  );
  const totals = totalsWithCloudCost(
    baseTotals,
    document,
    rate?.cloudUserCost ?? null,
  );

  // START_BLOCK_VALIDATE_ZERO_CLIENT_TIME
  const group = postingTaskGroup(payByRfc);
  const postingLines = linesIn(document, group);
  // The invariant covers every billable task line, not only the table selected by
  // ОплатаПоRFC, so a stale row in the other billable table cannot slip through.
  const guardedLines = document.lines.filter(
    (line) => line.group === "Задачи" || line.group === "ЗадачиПоПроектам",
  );
  for (const line of guardedLines) {
    if (line.billingMinutes !== 0) {
      continue;
    }
    const taskId = line.taskId;
    if (taskId === null) {
      continue;
    }
    const task = await runtime.tasks.findById(tenantId, taskId);
    if (task === null || task.deleted === true) {
      fail(
        "TIMESHEETBILLING_UNKNOWN_REFERENCE",
        `Task ${taskId} was not found in this tenant.`,
        { field: "lines[].taskId", details: { taskId } },
      );
    }
    if (task.ourError === true) {
      continue;
    }
    fail(
      "TIMESHEETBILLING_ZERO_CLIENT_TIME",
      `Task ${taskId} has zero billable client time; add client time to the timesheet line or mark the task as our company error before posting.`,
      {
        field: `lines[${line.lineNumber}].billingMinutes`,
        details: { taskId, lineId: line.id, lineNumber: line.lineNumber },
      },
    );
  }
  // END_BLOCK_VALIDATE_ZERO_CLIENT_TIME

  // START_BLOCK_CALCULATE_BILLING
  const detailGroups = new Map<
    string,
    { readonly subProjectId: string | null; billingMinutes: number; clientMinutes: number }
  >();
  for (const line of postingLines) {
    const key = line.subProjectId ?? "";
    const existing = detailGroups.get(key);
    if (existing === undefined) {
      detailGroups.set(key, {
        subProjectId: line.subProjectId,
        billingMinutes: line.billingMinutes,
        clientMinutes: line.clientMinutes,
      });
    } else {
      detailGroups.set(key, {
        subProjectId: existing.subProjectId,
        billingMinutes: existing.billingMinutes + line.billingMinutes,
        clientMinutes: existing.clientMinutes + line.clientMinutes,
      });
    }
  }
  const detailLines = [...detailGroups.values()]
    .sort((left, right) =>
      (left.subProjectId ?? "").localeCompare(right.subProjectId ?? ""),
    )
    .map((group) =>
      Object.freeze({
        subProjectId: group.subProjectId,
        invoiced: formatDecimal(
          calculateClientMinutesAmount(group.billingMinutes, rateDecimal),
        ),
        earned: formatDecimal(
          calculateClientMinutesAmount(group.clientMinutes, rateDecimal),
        ),
      }),
    );
  const rfcLines = payByRfc
    ? linesIn(document, "Задания").map((line) =>
        Object.freeze({
          clientId: document.clientId,
          projectId: line.projectId,
          taskId: line.rfcId ?? line.id,
          amount: formatDecimal(line.amount ?? decimalFromParts(0n, 2)),
          laborCost: formatDecimal(line.hours ?? decimalFromParts(0n, 2)),
        }),
      )
    : [];
  const bridge = buildTimesheetBridgeMovements({
    recorder: {
      documentType: "ЛистУчета",
      id: document.id,
      tenantId,
    },
    documentPeriod: document.documentDate,
    clientId: document.clientId,
    projectId: document.projectId,
    payByRfc,
    header: {
      invoiced: formatDecimal(totals.invoiced),
      earned: formatDecimal(totals.earned),
    },
    rfcLines,
    detailLines,
  });
  logSafely(
    runtime.logger,
    "info",
    `${TIMESHEET_BILLING_LOG_MARKERS.calculate} Billing totals and ledger bridge were computed inside the caller transaction.`,
  );
  // END_BLOCK_CALCULATE_BILLING
  return Object.freeze({
    totals,
    bridge,
    recorder: Object.freeze({ documentType: "ЛистУчета", id: document.id, tenantId }),
    payByRfc,
  });
}

async function requireLedgerTransaction(
  transaction: TimeSheetBillingTransaction,
): Promise<LedgerTransaction> {
  if (transaction.ledger === null) {
    fail(
      "TIMESHEETBILLING_TRANSACTION_FAILED",
      "The unit of work did not provide the M-030 ledger transaction.",
      { field: "transactions" },
    );
  }
  return transaction.ledger;
}

// ---------------------------------------------------------------------------
// Asset persistence helpers
// ---------------------------------------------------------------------------

async function persistDocument(
  runtime: BillingRuntime,
  tx: TimeSheetBillingTransaction,
  actor: TimeSheetBillingActor,
  document: TimeSheet,
  action: TimeSheetHistoryAction,
  before: TimeSheet | null,
  closedRfcIds: readonly string[],
  at: UtcTimestamp,
): Promise<void> {
  if (before === null) {
    await tx.repository.insert(document);
  } else {
    await tx.repository.save(document, before.version);
  }
  await tx.repository.appendHistory(
    Object.freeze({
      id: runtime.ids(),
      tenantId: document.tenantId,
      documentId: document.id,
      version: document.version,
      action,
      actorId: actor.id,
      at,
      before: before === null ? null : timeSheetToView(before),
      after: timeSheetToView(document),
      closedRfcIds: Object.freeze([...closedRfcIds]),
    }),
  );
}

async function loadWritableDocument(
  tx: TimeSheetBillingTransaction,
  actor: TimeSheetBillingActor,
  documentId: string,
  expectedVersion: bigint,
): Promise<TimeSheet> {
  const id = requireId(documentId, "documentId");
  const document = await tx.repository.findById(actor.employerId, id);
  if (document === null || document.isDeleted) {
    fail(
      "TIMESHEETBILLING_NOT_FOUND",
      `Timesheet ${id} was not found.`,
      { field: "documentId", details: { documentId: id } },
    );
  }
  if (document.version !== expectedVersion) {
    fail(
      "TIMESHEETBILLING_VERSION_CONFLICT",
      `Timesheet ${id} has version ${document.version.toString()}, expected ${expectedVersion.toString()}.`,
      { field: "expectedVersion", details: { documentId: id } },
    );
  }
  return document;
}

async function closeRfcLines(
  runtime: BillingRuntime,
  tx: TimeSheetBillingTransaction,
  actor: TimeSheetBillingActor,
  document: TimeSheet,
  at: UtcTimestamp,
): Promise<{ readonly closures: readonly BillingRfcClosure[]; readonly closedRfcIds: readonly string[] }> {
  const rfcLines = linesIn(document, "Задания");
  if (rfcLines.length === 0) {
    return Object.freeze({ closures: Object.freeze([]), closedRfcIds: Object.freeze([]) });
  }
  // START_BLOCK_CLOSE_PAID_RFC
  const closures: BillingRfcClosure[] = [];
  const closedIds: string[] = [];
  for (const line of rfcLines) {
    if (line.rfcId === null) {
      continue;
    }
    const closure = await runtime.rfcs.closeRfc(tx, {
      tenantId: document.tenantId,
      rfcId: line.rfcId,
      actorId: actor.id,
      closedAt: at,
    });
    closures.push(closure);
    if (closure.status === "closed") {
      closedIds.push(closure.rfcId);
    }
  }
  logSafely(
    runtime.logger,
    "info",
    `${TIMESHEET_BILLING_LOG_MARKERS.closePaid} Linked RFCs were closed inside the paid timesheet transaction.`,
  );
  // END_BLOCK_CLOSE_PAID_RFC
  return Object.freeze({
    closures: Object.freeze(closures),
    closedRfcIds: Object.freeze(closedIds),
  });
}

async function finalizePaidDocument(
  runtime: BillingRuntime,
  tx: TimeSheetBillingTransaction,
  actor: TimeSheetBillingActor,
  document: TimeSheet,
  existing: TimeSheet | null,
  now: UtcTimestamp,
): Promise<TimeSheet> {
  const prepared = await preparePosting(runtime, document, actor);
  await requireLedgerTransaction(tx);
  await runtime.ledger.postBridge(tx, prepared.bridge);
  logSafely(
    runtime.logger,
    "info",
    `${TIMESHEET_BILLING_LOG_MARKERS.post} Timesheet movements were posted inside the caller transaction.`,
  );
  const closure = await closeRfcLines(runtime, tx, actor, document, now);
  const paid: TimeSheet = Object.freeze({
    ...document,
    totals: prepared.totals,
    posted: true,
    postedAt: document.postedAt ?? now,
  });
  await persistDocument(
    runtime,
    tx,
    actor,
    paid,
    "paid",
    existing,
    closure.closedRfcIds,
    now,
  );
  return paid;
}

// ---------------------------------------------------------------------------
// Service implementations
// ---------------------------------------------------------------------------

function transactionFailure(error: unknown): TimeSheetBillingError {
  if (error instanceof TimeSheetBillingError) {
    return error;
  }
  return new TimeSheetBillingError(
    "TIMESHEETBILLING_TRANSACTION_FAILED",
    "The timesheet billing transaction failed; staged rows and ledger movements were discarded.",
    { cause: error },
  );
}

function createTimeSheetService(runtime: BillingRuntime): TimeSheetService {
  const createTimeSheet = async (
    actorInput: TimeSheetBillingActor,
    input: CreateTimeSheetInput,
  ): Promise<TimeSheetView> => {
    const actor = requireMutation(actorInput);
    const record = assertRecord(input, "input");
    const sourceCode = optionalString(record["sourceCode"], "sourceCode", 50);
    const sourceUuid = optionalString(record["sourceUuid"], "sourceUuid", 36);
    return runtime.transactions
      .run(async (tx) => {
        const duplicate =
          sourceCode === null && sourceUuid === null
            ? null
            : await tx.repository.findBySourceKey(actor.employerId, {
                sourceCode,
                sourceUuid,
              });
        if (duplicate !== null) {
          fail(
            "TIMESHEETBILLING_DUPLICATE_SOURCE",
            "The source key already identifies another timesheet.",
            { field: "sourceCode", details: { documentId: duplicate.id } },
          );
        }
        const now = toUtcTimestamp(runtime.clock.now());
        const document = await buildDocument(runtime, tx, actor, runtime.ids(), {
          input,
          existing: null,
          now,
        });
        if (document.status === "Оплачен") {
          const paidDocument = await finalizePaidDocument(
            runtime,
            tx,
            actor,
            document,
            null,
            now,
          );
          return timeSheetToView(paidDocument);
        }
        await persistDocument(runtime, tx, actor, document, "created", null, [], now);
        logSafely(
          runtime.logger,
          "info",
          `${TIMESHEET_BILLING_LOG_MARKERS.validate} Timesheet state was validated and written inside the caller transaction.`,
        );
        return timeSheetToView(document);
      })
      .catch((error: unknown) => {
        throw transactionFailure(error);
      });
  };

  const updateDocument = async (
    actorInput: TimeSheetBillingActor,
    input: UpdateTimeSheetInput,
  ): Promise<TimeSheetView> => {
    const actor = requireMutation(actorInput);
    const record = assertRecord(input, "input");
    const documentId = requireId(record["documentId"], "documentId");
    if (typeof record["expectedVersion"] !== "bigint") {
      fail(
        "TIMESHEETBILLING_INVALID_INPUT",
        "expectedVersion must be a bigint.",
        { field: "expectedVersion" },
      );
    }
    const expectedVersion = record["expectedVersion"] as bigint;
    return runtime.transactions
      .run(async (tx) => {
        const existing = await loadWritableDocument(
          tx,
          actor,
          documentId,
          expectedVersion,
        );
        if (existing.posted) {
          fail(
            "TIMESHEETBILLING_POSTED_LOCK",
            "A posted timesheet is read-only; unpost it before editing.",
            { field: "documentId", details: { documentId } },
          );
        }
        const now = toUtcTimestamp(runtime.clock.now());
        const nextSourceCode = optionalString(record["sourceCode"], "sourceCode", 50);
        const nextSourceUuid = optionalString(record["sourceUuid"], "sourceUuid", 36);
        if (nextSourceCode !== null || nextSourceUuid !== null) {
          const duplicate = await tx.repository.findBySourceKey(actor.employerId, {
            sourceCode: nextSourceCode ?? existing.sourceCode,
            sourceUuid: nextSourceUuid ?? existing.sourceUuid,
          });
          if (duplicate !== null && duplicate.id !== existing.id) {
            fail(
              "TIMESHEETBILLING_DUPLICATE_SOURCE",
              "The source key already identifies another timesheet.",
              { field: "sourceCode", details: { documentId: duplicate.id } },
            );
          }
        }
        const document = await buildDocument(runtime, tx, actor, existing.id, {
          input,
          existing,
          now,
        });
        if (document.status === "Оплачен") {
          const paidDocument = await finalizePaidDocument(
            runtime,
            tx,
            actor,
            document,
            existing,
            now,
          );
          return timeSheetToView(paidDocument);
        }
        await persistDocument(runtime, tx, actor, document, "updated", existing, [], now);
        logSafely(
          runtime.logger,
          "info",
          `${TIMESHEET_BILLING_LOG_MARKERS.validate} Timesheet patch was validated and written inside the caller transaction.`,
        );
        return timeSheetToView(document);
      })
      .catch((error: unknown) => {
        throw transactionFailure(error);
      });
  };

  const upsertTimeSheet = async (
    actorInput: TimeSheetBillingActor,
    input: UpsertTimeSheetInput,
  ): Promise<TimeSheetView> => {
    const actor = requireMutation(actorInput);
    const record = assertRecord(input, "input");
    const sourceCode = optionalString(record["sourceCode"], "sourceCode", 50);
    const sourceUuid = optionalString(record["sourceUuid"], "sourceUuid", 36);
    if (sourceCode === null && sourceUuid === null) {
      fail(
        "TIMESHEETBILLING_INVALID_INPUT",
        "A sourceCode or sourceUuid is required for an idempotent upsert.",
        { field: "sourceCode" },
      );
    }
    return runtime.transactions
      .run(async (tx) => {
        const existing = await tx.repository.findBySourceKey(actor.employerId, {
          sourceCode,
          sourceUuid,
        });
        const now = toUtcTimestamp(runtime.clock.now());
        if (existing === null) {
          const document = await buildDocument(runtime, tx, actor, runtime.ids(), {
            input,
            existing: null,
            now,
          });
          if (document.status === "Оплачен") {
            const paidDocument = await finalizePaidDocument(
              runtime,
              tx,
              actor,
              document,
              null,
              now,
            );
            return timeSheetToView(paidDocument);
          }
          await persistDocument(runtime, tx, actor, document, "created", null, [], now);
          return timeSheetToView(document);
        }
        if (existing.posted) {
          fail(
            "TIMESHEETBILLING_POSTED_LOCK",
            "A posted timesheet is read-only; unpost it before upserting.",
            { field: "documentId", details: { documentId: existing.id } },
          );
        }
        const update: UpdateTimeSheetInput = {
          ...(input as CreateTimeSheetInput),
          documentId: existing.id,
          expectedVersion: existing.version,
        };
        const document = await buildDocument(runtime, tx, actor, existing.id, {
          input: update,
          existing,
          now,
        });
        if (document.status === "Оплачен") {
          const paidDocument = await finalizePaidDocument(
            runtime,
            tx,
            actor,
            document,
            existing,
            now,
          );
          return timeSheetToView(paidDocument);
        }
        await persistDocument(runtime, tx, actor, document, "updated", existing, [], now);
        return timeSheetToView(document);
      })
      .catch((error: unknown) => {
        throw transactionFailure(error);
      });
  };

  const getTimeSheet = async (
    actorInput: TimeSheetBillingActor,
    documentId: string,
  ): Promise<TimeSheetView> => {
    const actor = requireInternalRead(actorInput);
    const id = requireId(documentId, "documentId");
    return runtime.transactions.run(async (tx) => {
      const document = await tx.repository.findById(actor.employerId, id);
      if (document === null || document.isDeleted) {
        fail(
          "TIMESHEETBILLING_NOT_FOUND",
          `Timesheet ${id} was not found.`,
          { field: "documentId", details: { documentId: id } },
        );
      }
      return timeSheetToView(document);
    });
  };

  const listTimeSheets = async (
    actorInput: TimeSheetBillingActor,
    options: ListTimeSheetsOptions = {},
  ): Promise<readonly TimeSheetView[]> => {
    const actor = requireInternalRead(actorInput);
    const status =
      options.status === undefined
        ? null
        : canonicalValue(options.status, "status", TIMESHEET_STATUSES, TIMESHEET_STATUS_SET);
    const clientId =
      options.clientId === undefined ? null : requireId(options.clientId, "clientId");
    return runtime.transactions.run(async (tx) => {
      const documents = await tx.repository.listByTenant(actor.employerId);
      return Object.freeze(
        documents
          .filter((document) => options.includeDeleted === true || !document.isDeleted)
          .filter((document) => status === null || document.status === status)
          .filter((document) => clientId === null || document.clientId === clientId)
          .map((document) => timeSheetToView(document)),
      );
    });
  };

  const softDeleteTimeSheet = async (
    actorInput: TimeSheetBillingActor,
    input: SoftDeleteTimeSheetInput,
  ): Promise<TimeSheetView> => {
    const actor = requireMutation(actorInput);
    const record = assertRecord(input, "input");
    const documentId = requireId(record["documentId"], "documentId");
    if (typeof record["expectedVersion"] !== "bigint") {
      fail(
        "TIMESHEETBILLING_INVALID_INPUT",
        "expectedVersion must be a bigint.",
        { field: "expectedVersion" },
      );
    }
    const expectedVersion = record["expectedVersion"] as bigint;
    return runtime.transactions
      .run(async (tx) => {
        const existing = await loadWritableDocument(tx, actor, documentId, expectedVersion);
        if (existing.posted) {
          fail(
            "TIMESHEETBILLING_INVALID_TRANSITION",
            "Unpost the timesheet before deleting it.",
            { field: "documentId", details: { documentId } },
          );
        }
        const client = await requireClient(runtime, actor.employerId, existing.clientId);
        const hasBillableWork =
          client.payByRfc === true
            ? linesIn(existing, "ЗадачиПоПроектам").length > 0 ||
              linesIn(existing, "Задания").length > 0
            : linesIn(existing, "Задачи").length > 0;
        if (hasBillableWork) {
          fail(
            "TIMESHEETBILLING_NON_EMPTY_LINES",
            "Запрещено удалять Лист учета с непустой ТЧ: a timesheet with billable lines cannot be deleted.",
            { field: "documentId", details: { documentId } },
          );
        }
        const now = toUtcTimestamp(runtime.clock.now());
        const deleted: TimeSheet = Object.freeze({
          ...existing,
          isDeleted: true,
          deletedAt: now,
          version: existing.version + 1n,
          updatedAt: now,
        });
        await persistDocument(runtime, tx, actor, deleted, "deleted", existing, [], now);
        return timeSheetToView(deleted);
      })
      .catch((error: unknown) => {
        throw transactionFailure(error);
      });
  };

  const getHistory = async (
    actorInput: TimeSheetBillingActor,
    documentId: string,
  ): Promise<readonly TimeSheetHistoryEntry[]> => {
    const actor = requireInternalRead(actorInput);
    const id = requireId(documentId, "documentId");
    return runtime.transactions.run(async (tx) => {
      const document = await tx.repository.findById(actor.employerId, id);
      if (document === null) {
        fail(
          "TIMESHEETBILLING_NOT_FOUND",
          `Timesheet ${id} was not found.`,
          { field: "documentId", details: { documentId: id } },
        );
      }
      return tx.repository.listHistory(actor.employerId, id);
    });
  };

  const markPaid = async (
    actorInput: TimeSheetBillingActor,
    input: MarkTimeSheetPaidInput,
  ): Promise<BillingPaidResult> => {
    const actor = requireMutation(actorInput);
    const record = assertRecord(input, "input");
    const documentId = requireId(record["documentId"], "documentId");
    if (typeof record["expectedVersion"] !== "bigint") {
      fail(
        "TIMESHEETBILLING_INVALID_INPUT",
        "expectedVersion must be a bigint.",
        { field: "expectedVersion" },
      );
    }
    const expectedVersion = record["expectedVersion"] as bigint;
    const explicitPaymentDate = optionalTimestamp(record["paymentDate"], "paymentDate");
    return runtime.transactions
      .run(async (tx) => {
        const existing = await loadWritableDocument(tx, actor, documentId, expectedVersion);
        if (existing.status === "Оплачен" && existing.posted) {
          return Object.freeze({
            document: timeSheetToView(existing),
            status: "unchanged" as const,
            ledger: null,
            closures: Object.freeze([]),
            closedRfcIds: Object.freeze([]),
          });
        }
        const now = toUtcTimestamp(runtime.clock.now());
        const prepared = await preparePosting(runtime, existing, actor);
        await requireLedgerTransaction(tx);
        const ledgerResult = existing.posted
          ? null
          : await runtime.ledger.postBridge(tx, prepared.bridge);
        logSafely(
          runtime.logger,
          "info",
          `${TIMESHEET_BILLING_LOG_MARKERS.post} Timesheet movements were posted inside the caller transaction.`,
        );
        const closure = await closeRfcLines(runtime, tx, actor, existing, now);
        const paid: TimeSheet = Object.freeze({
          ...existing,
          status: "Оплачен",
          paymentDate: explicitPaymentDate ?? existing.paymentDate,
          totals: prepared.totals,
          posted: true,
          postedAt: existing.postedAt ?? now,
          version: existing.version + 1n,
          updatedAt: now,
        });
        await persistDocument(
          runtime,
          tx,
          actor,
          paid,
          "paid",
          existing,
          closure.closedRfcIds,
          now,
        );
        return Object.freeze({
          document: timeSheetToView(paid),
          status: "paid" as const,
          ledger: ledgerResult,
          closures: closure.closures,
          closedRfcIds: closure.closedRfcIds,
        });
      })
      .catch((error: unknown) => {
        throw transactionFailure(error);
      });
  };

  return Object.freeze({
    createTimeSheet,
    upsertTimeSheet,
    updateTimeSheet: updateDocument,
    getTimeSheet,
    listTimeSheets,
    softDeleteTimeSheet,
    getHistory,
    markPaid,
  });
}

function createPostingService(runtime: BillingRuntime): TimeSheetPostingService {
  const calculateTotals = async (
    actorInput: TimeSheetBillingActor,
    documentId: string,
  ): Promise<TimeSheetTotalsView> => {
    const actor = requireInternalRead(actorInput);
    const id = requireId(documentId, "documentId");
    return runtime.transactions.run(async (tx) => {
      const document = await tx.repository.findById(actor.employerId, id);
      if (document === null || document.isDeleted) {
        fail(
          "TIMESHEETBILLING_NOT_FOUND",
          `Timesheet ${id} was not found.`,
          { field: "documentId", details: { documentId: id } },
        );
      }
      return totalsView(document.totals);
    });
  };

  const post = async (
    actorInput: TimeSheetBillingActor,
    input: PostTimeSheetInput,
  ): Promise<BillingPostingResult> => {
    const actor = requireMutation(actorInput);
    const record = assertRecord(input, "input");
    const documentId = requireId(record["documentId"], "documentId");
    if (typeof record["expectedVersion"] !== "bigint") {
      fail(
        "TIMESHEETBILLING_INVALID_INPUT",
        "expectedVersion must be a bigint.",
        { field: "expectedVersion" },
      );
    }
    const expectedVersion = record["expectedVersion"] as bigint;
    return runtime.transactions
      .run(async (tx) => {
        const existing = await loadWritableDocument(tx, actor, documentId, expectedVersion);
        if (existing.posted) {
          const noop: BridgePostingResult = Object.freeze({
            status: "unchanged" as const,
            results: Object.freeze([]),
          });
          return Object.freeze({
            document: timeSheetToView(existing),
            status: "unchanged" as const,
            ledger: noop,
          });
        }
        const prepared = await preparePosting(runtime, existing, actor);
        await requireLedgerTransaction(tx);
        const ledgerResult = await runtime.ledger.postBridge(tx, prepared.bridge);
        const now = toUtcTimestamp(runtime.clock.now());
        const posted: TimeSheet = Object.freeze({
          ...existing,
          totals: prepared.totals,
          posted: true,
          postedAt: now,
          version: existing.version + 1n,
          updatedAt: now,
        });
        await persistDocument(runtime, tx, actor, posted, "posted", existing, [], now);
        logSafely(
          runtime.logger,
          "info",
          `${TIMESHEET_BILLING_LOG_MARKERS.post} Timesheet movements were posted inside the caller transaction.`,
        );
        return Object.freeze({
          document: timeSheetToView(posted),
          status: "posted" as const,
          ledger: ledgerResult,
        });
      })
      .catch((error: unknown) => {
        throw transactionFailure(error);
      });
  };

  const unpost = async (
    actorInput: TimeSheetBillingActor,
    input: UnpostTimeSheetInput,
  ): Promise<BillingUnpostResult> => {
    const actor = requireMutation(actorInput);
    const record = assertRecord(input, "input");
    const documentId = requireId(record["documentId"], "documentId");
    if (typeof record["expectedVersion"] !== "bigint") {
      fail(
        "TIMESHEETBILLING_INVALID_INPUT",
        "expectedVersion must be a bigint.",
        { field: "expectedVersion" },
      );
    }
    const expectedVersion = record["expectedVersion"] as bigint;
    return runtime.transactions
      .run(async (tx) => {
        const existing = await loadWritableDocument(tx, actor, documentId, expectedVersion);
        if (!existing.posted) {
          return Object.freeze({
            document: timeSheetToView(existing),
            status: "no-movements" as const,
            ledger: Object.freeze([]),
          });
        }
        const recorder: LedgerRecorderRef = Object.freeze({
          documentType: "ЛистУчета",
          id: existing.id,
          tenantId: existing.tenantId,
        });
        const ledgerResults = await runtime.ledger.unpost(tx, recorder, actor);
        const now = toUtcTimestamp(runtime.clock.now());
        const unposted: TimeSheet = Object.freeze({
          ...existing,
          status: "Согласование",
          posted: false,
          postedAt: null,
          version: existing.version + 1n,
          updatedAt: now,
        });
        await persistDocument(runtime, tx, actor, unposted, "unposted", existing, [], now);
        logSafely(
          runtime.logger,
          "info",
          `${TIMESHEET_BILLING_LOG_MARKERS.unpost} Timesheet movements and aggregates were removed inside the caller transaction.`,
        );
        return Object.freeze({
          document: timeSheetToView(unposted),
          status: "unposted" as const,
          ledger: ledgerResults,
        });
      })
      .catch((error: unknown) => {
        throw transactionFailure(error);
      });
  };

  return Object.freeze({ calculateTotals, post, unpost });
}

function createRateService(runtime: BillingRuntime): BillingRateService {
  const resolveClientRate = async (
    actorInput: TimeSheetBillingActor,
    query: RateResolutionQuery,
  ): Promise<BillingRateView> => {
    const actor = requireRateRead(actorInput);
    const record = assertRecord(query, "query");
    const clientId = requireId(record["clientId"], "clientId");
    const businessDate = requireDate(record["businessDate"], "businessDate");
    await requireClient(runtime, actor.employerId, clientId);
    const snapshot = await resolveRateSnapshot(
      runtime,
      actor.employerId,
      clientId,
      toUtcTimestamp(`${businessDate}T00:00:00.000Z`),
    );
    return Object.freeze({ found: true as const, ...snapshot });
  };
  return Object.freeze({ resolveClientRate });
}

function createRfcClosureService(runtime: BillingRuntime): RfcClosureService {
  const closeLinkedRfcs = async (
    actorInput: TimeSheetBillingActor,
    input: CloseLinkedRfcsInput,
  ): Promise<BillingRfcClosureResult> => {
    const actor = requireMutation(actorInput);
    const record = assertRecord(input, "input");
    const documentId = requireId(record["documentId"], "documentId");
    return runtime.transactions
      .run(async (tx) => {
        const document = await tx.repository.findById(actor.employerId, documentId);
        if (document === null || document.isDeleted) {
          fail(
            "TIMESHEETBILLING_NOT_FOUND",
            `Timesheet ${documentId} was not found.`,
            { field: "documentId", details: { documentId } },
          );
        }
        if (document.status !== "Оплачен" || !document.posted) {
          fail(
            "TIMESHEETBILLING_INVALID_TRANSITION",
            "Linked RFCs may only be closed by a posted timesheet in status Оплачен.",
            {
              field: "documentId",
              details: {
                documentId,
                status: document.status,
                posted: document.posted,
              },
            },
          );
        }
        const now = toUtcTimestamp(runtime.clock.now());
        const closure = await closeRfcLines(runtime, tx, actor, document, now);
        await tx.repository.appendHistory(
          Object.freeze({
            id: runtime.ids(),
            tenantId: document.tenantId,
            documentId: document.id,
            version: document.version,
            action: "rfcs-closed" as const,
            actorId: actor.id,
            at: now,
            before: timeSheetToView(document),
            after: timeSheetToView(document),
            closedRfcIds: closure.closedRfcIds,
          }),
        );
        return Object.freeze({
          documentId,
          status: "closed" as const,
          closures: closure.closures,
          closedRfcIds: closure.closedRfcIds,
        });
      })
      .catch((error: unknown) => {
        throw transactionFailure(error);
      });
  };
  return Object.freeze({ closeLinkedRfcs });
}

// ---------------------------------------------------------------------------
// Composition root
// ---------------------------------------------------------------------------

function validateRuntime(options: CreateTimeSheetBillingOptions): BillingRuntime {
  const record = assertRecord(options, "options");
  const transactions = record["transactions"];
  if (
    transactions === null ||
    typeof transactions !== "object" ||
    typeof (transactions as TimeSheetBillingTransactionManager).run !== "function"
  ) {
    fail("TIMESHEETBILLING_INVALID_INPUT", "transactions must provide run().", {
      field: "transactions",
    });
  }
  const clock = record["clock"];
  if (
    clock !== undefined &&
    (clock === null || typeof clock !== "object" || typeof (clock as Clock).now !== "function")
  ) {
    fail("TIMESHEETBILLING_INVALID_INPUT", "clock must provide now().", {
      field: "clock",
    });
  }
  const ports = [
    ["rates", "resolveClientRate"],
    ["clients", "findById"],
    ["projects", "findById"],
    ["tasks", "findById"],
    ["rfcs", "findById"],
    ["time", "getBilledClientMinutes"],
    ["calendar", "countBillableDays"],
    ["ledger", "postBridge"],
  ] as const;
  for (const [field, method] of ports) {
    const value = record[field];
    if (
      value === null ||
      typeof value !== "object" ||
      typeof (value as Record<string, unknown>)[method] !== "function"
    ) {
      fail(
        "TIMESHEETBILLING_INVALID_INPUT",
        `${field} must be an injected port exposing ${method}().`,
        { field },
      );
    }
  }
  return Object.freeze({
    transactions: transactions as TimeSheetBillingTransactionManager,
    clock: (clock as Clock | undefined) ?? Object.freeze({ now: () => new Date() }),
    logger: resolveLogger(record["logger"] as DatabaseLogger | undefined),
    ids: resolveIdGenerator(record["idGenerator"] as IdGenerator | undefined),
    rates: record["rates"] as BillingRatePort,
    clients: record["clients"] as BillingClientPort,
    projects: record["projects"] as BillingProjectPort,
    tasks: record["tasks"] as BillingTaskPort,
    rfcs: record["rfcs"] as BillingRfcPort,
    time: record["time"] as BillingTimePort,
    calendar: record["calendar"] as BillingCalendarPort,
    ledger: record["ledger"] as BillingLedgerPort,
  });
}

// START_CONTRACT: createTimeSheetBilling
// INPUTS: Injected unit of work, clock, logger, id generator and the rate/client/project/task/RFC/time/calendar/ledger ports.
// OUTPUTS: The TimeSheetService, TimeSheetPostingService, BillingRateService and RfcClosureService over one runtime.
// ERRORS: TIMESHEETBILLING_INVALID_INPUT for a malformed dependency object.
// END_CONTRACT: createTimeSheetBilling
export function createTimeSheetBilling(
  options: CreateTimeSheetBillingOptions,
): TimeSheetBilling {
  const runtime = validateRuntime(options);
  logSafely(
    runtime.logger,
    "info",
    `[TimeSheetBilling][createTimeSheetBilling][BLOCK_COMPOSE] ${TIMESHEET_BILLING_PARITY_NOTES.length} parity notes active.`,
  );
  return Object.freeze({
    timeSheets: createTimeSheetService(runtime),
    posting: createPostingService(runtime),
    rates: createRateService(runtime),
    rfcClosure: createRfcClosureService(runtime),
  });
}

// ---------------------------------------------------------------------------
// In-memory adapters (tests and composition without PostgreSQL)
// ---------------------------------------------------------------------------

export type InMemoryTimeSheetBillingStore = TimeSheetBillingTransactionManager & {
  readonly documents: () => readonly TimeSheet[];
  readonly history: () => readonly TimeSheetHistoryEntry[];
};

export interface CreateInMemoryTimeSheetBillingStoreOptions {
  readonly ledgerStore?: InMemoryLedgerStore | undefined;
  readonly idGenerator?: IdGenerator | undefined;
}

// START_CONTRACT: createInMemoryTimeSheetBillingStore
// INPUTS: Optional M-030 in-memory ledger store and id generator.
// OUTPUTS: Deterministic unit of work that snapshots documents/history and coordinates ledger rollback.
// ERRORS: TIMESHEETBILLING_VERSION_CONFLICT from save() when the stored version differs.
// END_CONTRACT: createInMemoryTimeSheetBillingStore
export function createInMemoryTimeSheetBillingStore(
  options: CreateInMemoryTimeSheetBillingStoreOptions = {},
): InMemoryTimeSheetBillingStore {
  const documents = new Map<string, TimeSheet>();
  const history: TimeSheetHistoryEntry[] = [];
  const ids = options.idGenerator ?? (() => `billing-tx-${serial + 1}`);
  let serial = 0;

  const repository: TimeSheetRepository = Object.freeze({
    findById: async (tenantId: string, id: string) => {
      const document = documents.get(id);
      return document !== undefined && document.tenantId === tenantId
        ? document
        : null;
    },
    findBySourceKey: async (
      tenantId: string,
      key: { readonly sourceCode: string | null; readonly sourceUuid: string | null },
    ) => {
      for (const document of documents.values()) {
        if (document.tenantId !== tenantId || document.isDeleted) {
          continue;
        }
        if (key.sourceCode !== null && document.sourceCode === key.sourceCode) {
          return document;
        }
        if (key.sourceUuid !== null && document.sourceUuid === key.sourceUuid) {
          return document;
        }
      }
      return null;
    },
    listByTenant: async (tenantId: string) =>
      Object.freeze(
        [...documents.values()]
          .filter((document) => document.tenantId === tenantId)
          .sort(
            (left, right) =>
              left.createdAt.localeCompare(right.createdAt) ||
              left.id.localeCompare(right.id),
          ),
      ),
    findRfcUsage: async (
      tenantId: string,
      rfcId: string,
      excludeDocumentId: string | null,
    ) => {
      for (const document of documents.values()) {
        if (document.tenantId !== tenantId || document.isDeleted) {
          continue;
        }
        if (excludeDocumentId !== null && document.id === excludeDocumentId) {
          continue;
        }
        if (
          document.lines.some(
            (line) => line.group === "Задания" && line.rfcId === rfcId,
          )
        ) {
          return Object.freeze({
            documentId: document.id,
            documentNumber: document.number,
          });
        }
      }
      return null;
    },
    insert: async (document: TimeSheet) => {
      if (documents.has(document.id)) {
        throw new TimeSheetBillingError(
          "TIMESHEETBILLING_DUPLICATE_SOURCE",
          "The timesheet id already exists.",
          { field: "documentId" },
        );
      }
      documents.set(document.id, document);
    },
    save: async (document: TimeSheet, expectedVersion: bigint) => {
      const stored = documents.get(document.id);
      if (stored === undefined) {
        throw new TimeSheetBillingError(
          "TIMESHEETBILLING_NOT_FOUND",
          "The timesheet no longer exists.",
          { field: "documentId" },
        );
      }
      if (stored.version !== expectedVersion) {
        throw new TimeSheetBillingError(
          "TIMESHEETBILLING_VERSION_CONFLICT",
          "The stored timesheet version no longer matches the expected version.",
          { field: "expectedVersion" },
        );
      }
      documents.set(document.id, document);
    },
    appendHistory: async (entry: TimeSheetHistoryEntry) => {
      history.push(entry);
    },
    listHistory: async (tenantId: string, documentId: string) =>
      Object.freeze(
        history.filter(
          (entry) => entry.tenantId === tenantId && entry.documentId === documentId,
        ),
      ),
  });

  const execute = async <TResult>(
    ledger: LedgerTransaction | null,
    operation: (transaction: TimeSheetBillingTransaction) => Promise<TResult>,
  ): Promise<TResult> => {
    const documentsSnapshot = new Map(documents);
    const historySnapshot = [...history];
    serial += 1;
    try {
      return await operation(
        Object.freeze({
          id: `${ids()}-${serial}`,
          repository,
          ledger,
        }),
      );
    } catch (error) {
      documents.clear();
      for (const [key, value] of documentsSnapshot) {
        documents.set(key, value);
      }
      history.splice(0, history.length, ...historySnapshot);
      throw error;
    }
  };

  const run = async <TResult>(
    operation: (transaction: TimeSheetBillingTransaction) => Promise<TResult>,
  ): Promise<TResult> => {
    const ledgerStore = options.ledgerStore;
    if (ledgerStore !== undefined) {
      return ledgerStore.withTransaction((ledger) => execute(ledger, operation));
    }
    return execute(null, operation);
  };

  return Object.freeze({
    run,
    documents: () =>
      Object.freeze(
        [...documents.values()].sort((left, right) => left.id.localeCompare(right.id)),
      ),
    history: () => Object.freeze([...history]),
  });
}

export function createInMemoryBillingClientPort(
  records: readonly BillingClientRecord[],
): BillingClientPort {
  const byId = new Map(records.map((record) => [record.id, record]));
  return Object.freeze({
    findById: async (tenantId: string, clientId: string) => {
      const record = byId.get(clientId);
      return record !== undefined && record.tenantId === tenantId ? record : null;
    },
  });
}

export function createInMemoryBillingProjectPort(
  records: readonly BillingProjectRecord[],
): BillingProjectPort {
  const byId = new Map(records.map((record) => [record.id, record]));
  return Object.freeze({
    findById: async (tenantId: string, projectId: string) => {
      const record = byId.get(projectId);
      return record !== undefined && record.tenantId === tenantId ? record : null;
    },
  });
}

export function createInMemoryBillingTaskPort(
  records: readonly BillingTaskRecord[],
): BillingTaskPort {
  const byId = new Map(records.map((record) => [record.id, record]));
  return Object.freeze({
    findById: async (tenantId: string, taskId: string) => {
      const record = byId.get(taskId);
      return record !== undefined && record.tenantId === tenantId ? record : null;
    },
  });
}

export type InMemoryBillingRfcPort = BillingRfcPort & {
  readonly records: () => readonly BillingRfcRecord[];
};

export function createInMemoryBillingRfcPort(
  records: readonly BillingRfcRecord[],
): InMemoryBillingRfcPort {
  const byId = new Map(records.map((record) => [record.id, record]));
  return Object.freeze({
    findById: async (tenantId: string, rfcId: string) => {
      const record = byId.get(rfcId);
      return record !== undefined && record.tenantId === tenantId ? record : null;
    },
    closeRfc: async (
      _transaction: TimeSheetBillingTransaction,
      input: {
        readonly tenantId: string;
        readonly rfcId: string;
        readonly actorId: string;
        readonly closedAt: UtcTimestamp;
      },
    ) => {
      const record = byId.get(input.rfcId);
      if (record === undefined || record.tenantId !== input.tenantId) {
        fail(
          "TIMESHEETBILLING_UNKNOWN_REFERENCE",
          `RFC ${input.rfcId} was not found in this tenant.`,
          { field: "rfcId", details: { rfcId: input.rfcId } },
        );
      }
      if (record.closed === true) {
        return Object.freeze({
          rfcId: record.id,
          status: "already-closed" as const,
          number: record.number ?? null,
        });
      }
      byId.set(record.id, Object.freeze({ ...record, closed: true }));
      return Object.freeze({
        rfcId: record.id,
        status: "closed" as const,
        number: record.number ?? null,
      });
    },
    records: () => Object.freeze([...byId.values()]),
  });
}

export function createInMemoryBillingTimePort(
  records: readonly BillingTrackedTimeRecord[],
): BillingTimePort {
  const entries = [...records];
  return Object.freeze({
    getBilledClientMinutes: async (query: {
      readonly tenantId: string;
      readonly taskId: string;
      readonly billingDate: string | null;
    }) => {
      const matching = entries.filter(
        (entry) =>
          entry.tenantId === query.tenantId &&
          entry.taskId === query.taskId &&
          (query.billingDate === null ||
            entry.billingDate === null ||
            entry.billingDate === undefined ||
            entry.billingDate === query.billingDate),
      );
      if (matching.length === 0) {
        return null;
      }
      return matching.reduce((total, entry) => total + entry.minutes, 0);
    },
  });
}

export interface CreateInMemoryBillingCalendarOptions {
  /** Explicit billable dates; when omitted Monday-Friday is billable. */
  readonly billableDates?: readonly string[] | undefined;
}

export function createInMemoryBillingCalendarPort(
  options: CreateInMemoryBillingCalendarOptions = {},
): BillingCalendarPort {
  const explicit =
    options.billableDates === undefined
      ? null
      : new Set(options.billableDates.map((date) => requireDate(date, "billableDates")));
  const isBillable = (date: string): boolean => {
    if (explicit !== null) {
      return explicit.has(date);
    }
    const weekday = new Date(`${date}T00:00:00.000Z`).getUTCDay();
    return weekday !== 0 && weekday !== 6;
  };
  const datesBetween = (from: string, to: string): readonly string[] => {
    if (from > to) {
      return Object.freeze([]);
    }
    const dates: string[] = [];
    let cursor = new Date(`${from}T00:00:00.000Z`);
    const end = new Date(`${to}T00:00:00.000Z`);
    while (cursor <= end) {
      dates.push(cursor.toISOString().slice(0, 10));
      cursor = new Date(cursor.getTime() + 86_400_000);
    }
    return Object.freeze(dates);
  };
  return Object.freeze({
    isWorkingDay: async (_tenantId: string, date: string) =>
      isBillable(requireDate(date, "date")),
    listBillableDates: async (_tenantId: string, from: string, to: string) =>
      Object.freeze(
        datesBetween(requireDate(from, "from"), requireDate(to, "to")).filter(
          (date) => isBillable(date),
        ),
      ),
    countBillableDays: async (_tenantId: string, from: string, to: string) =>
      datesBetween(requireDate(from, "from"), requireDate(to, "to")).filter(
        (date) => isBillable(date),
      ).length,
  });
}

export type InMemoryBillingLedgerPort = BillingLedgerPort & {
  readonly service: LedgerService;
};

export interface CreateInMemoryBillingLedgerPortOptions {
  readonly store: InMemoryLedgerStore;
  readonly clock?: Clock | undefined;
  readonly logger?: DatabaseLogger | undefined;
  readonly idGenerator?: IdGenerator | undefined;
  readonly dependencyProbe?: LedgerDependencyProbe | undefined;
}

const TIMESHEET_LEDGER_REGISTERS = Object.freeze([
  "ОплатаПоRFC",
  "ПотериПоЛУВР",
  "ПотериПоЛУВРДетали",
] as const);

export function createInMemoryBillingLedgerPort(
  options: CreateInMemoryBillingLedgerPortOptions,
): InMemoryBillingLedgerPort {
  const service = createLedgerService({
    store: options.store,
    ...(options.clock === undefined ? {} : { clock: options.clock }),
    ...(options.logger === undefined ? {} : { logger: options.logger }),
    ...(options.idGenerator === undefined
      ? {}
      : { idGenerator: options.idGenerator }),
    ...(options.dependencyProbe === undefined
      ? {}
      : { dependencyProbe: options.dependencyProbe }),
  });
  return Object.freeze({
    service,
    postBridge: async (
      transaction: TimeSheetBillingTransaction,
      postings: readonly BridgeRegisterPosting[],
    ) => {
      const ledger = await requireLedgerTransaction(transaction);
      return service.postBridge(postings, ledger);
    },
    unpost: async (
      transaction: TimeSheetBillingTransaction,
      recorder: LedgerRecorderRef,
      actor: TimeSheetBillingActor,
    ) => {
      const ledger = await requireLedgerTransaction(transaction);
      const results: UnpostResult[] = [];
      for (const register of TIMESHEET_LEDGER_REGISTERS) {
        results.push(
          await service.unpost(
            { register, recorder, actor: ledgerActor(actor) },
            ledger,
          ),
        );
      }
      return Object.freeze(results);
    },
  });
}

export function createContractBillingRatePort(options: {
  readonly rates: RateResolver;
  readonly actor: ContractsRatesActor;
}): BillingRatePort {
  if (
    options === null ||
    typeof options !== "object" ||
    options.rates === null ||
    typeof options.rates.resolveClientHourRate !== "function"
  ) {
    fail(
      "TIMESHEETBILLING_INVALID_INPUT",
      "createContractBillingRatePort requires an M-013 RateResolver.",
      { field: "rates" },
    );
  }
  return Object.freeze({
    resolveClientRate: async (query: {
      readonly tenantId: string;
      readonly clientId: string;
      readonly businessDate: string;
    }) => {
      const resolution = await options.rates.resolveClientHourRate(options.actor, {
        scopeId: query.clientId,
        businessDate: query.businessDate,
      });
      if (!resolution.found) {
        return Object.freeze({
          found: false as const,
          clientId: query.clientId,
          businessDate: query.businessDate,
          reason: "NO_EFFECTIVE_RATE" as const,
        });
      }
      return Object.freeze({
        found: true as const,
        rate: Object.freeze({
          clientId: resolution.rate.clientId,
          businessDate: query.businessDate,
          effectiveDate: resolution.rate.effectiveDate,
          contractId: resolution.rate.contractId,
          rate: resolution.rate.hourRate,
          cloudUserCost: resolution.rate.cloudUserCost,
          cloudWithinLimitCost: resolution.rate.cloudWithinLimitCost,
          cloudOverLimitCost: resolution.rate.cloudOverLimitCost,
        }),
      });
    },
  });
}
