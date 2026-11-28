// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Calculate payslips by participation type, employee rates, bonuses, fixed allocation, partnership and vacation pay.
// SCOPE: Tenant-scoped, optimistic-versioned payslip aggregate transcribed from
//        Document.РасчетныйЛист: Сотрудник -> Catalog.Сотрудники, Статус -> canonical
//        Enum.СтатусыРасчетовСотр (НаПроверке, Согласование, Согласован, ДеньгиПереведены,
//        ОплатаПодтверждена), ПериодС/ПериодПо date-only, Сумма/СуммаИсполнителя/
//        СуммаОтветственного/СуммаАвтора/СуммаБонусная/СуммаФиксированная/СуммаКуратора
//        Number(10,2), СуммаОплатRFC Number(7,2), СуммаОтпускные Number(15,2), six tabular
//        sections (Ответственный, Исполнитель, Автор, Куратор, RFC, Партнерство) with their
//        dump columns and ПометкаУдаления as soft deletion. Participation minutes are the dump's
//        whole minutes (Трудозатраты/ТрудозатратыКЛ Number(3,0)); every money value is an exact
//        M-002 Decimal and JavaScript floats are rejected. The calculation is the active BSL:
//        responsible = СтавкаОтветственного * minutes / 60; executor = СтавкаИсполнителя *
//        minutes / 60; author = СтавкаОтветственного * minutes / 60; curator =
//        СтавкаСтажера * minutes / 60; responsible bonus = СтавкаОтветственного * clientMinutes
//        / 60 * coefficient where the posting BSL uses coefficient 1/2 when responsible client
//        hours are strictly greater than 70 and 1/4 otherwise (boundary exactly 70 keeps 1/4);
//        fixed allocation = minutes / total minutes * СуммаФиксированная (0 when total minutes is
//        0); RFC payment = СтавкаПоRFC * RFC minutes / 60; partnership sums are the manual
//        tabular values. The declared total is the dump's Макс(СуммаИсполнителя +
//        СуммаОтветственного + СуммаБонусная + СуммаАвтора + СуммаКуратора + СуммаОплатRFC +
//        Партнерство, СуммаФиксированная); vacation pay is the separate СуммаОтпускные field
//        (ОбщаяСумма excludes it) computed as СуммаКОплате * overlap calendar days / total
//        vacation days, rounded once to 2 digits per leave sheet. Rounding points are explicit:
//        each money line is rounded half-away-from-zero to 2 digits once, then the first
//        participation line absorbs the reconciliation difference so participation, RFC and
//        partnership line amounts equal the declared total exactly (ObjectModule.bsl:270-272).
//        Posting writes one РасчетныйЛист ledger movement with the seven dump resources through
//        M-030 in the caller transaction; it also links every RFC row of the payslip's RFC tabular
//        section in РегистрСведений.RFCДляОплаты by setting РасчетныйЛистОтвественного to this
//        payslip, exactly the ObjectModule.bsl:294-326 write (only existing register rows are
//        updated, never created). Unpost removes the ledger movement, restores НаПроверке and
//        clears every RFCДляОплаты link owned by the payslip (ОбработкаУдаленияПроведения,
//        ObjectModule.bsl:82-127); posted payslips are read-only. Async repository,
//        transaction-manager, clock, logger and id-generator ports; narrow employee, rate,
//        time, leave, calendar, ledger and RFC payment-link ports; in-memory adapters for tests;
//        the RFC payment-link port is called with the transaction-bound register handle and
//        therefore commits or rolls back with the posting. Canonical M-003
//        13-permission vocabulary with ad-hoc permissions rejected; payroll data is internal
//        and a client actor is always denied; no direct PostgreSQL or Node-only import.
// DEPENDS: M-002 exact Decimal/timestamp conventions, Clock, DatabaseLogger, IdGenerator,
//          PgExecutor and UtcTimestamp only; M-003 canonical roles and 13-permission vocabulary
//          mirrored structurally so no Node-only identity code enters this module; M-011
//          employees and M-013 employee rates are consumed through narrow injected ports;
//          M-026 and M-028 supply participation minutes and vacation accruals through narrow
//          actor-less ports owned by the composition root; M-030 supplies the pure
//          buildPayrollSheetMovements helper, LedgerService port types and the register
//          definitions; M-021 owns RFCДляОплаты registration and the payroll module reaches it
//          only through the injected PayrollRfcPaymentPort. Persistence, clock, id generation and
//          logging are injected.
// LINKS: docs/modules/M-032.xml; docs/verification/V-M-032.xml; UC-014; ADR-1.
// END_MODULE_CONTRACT

// START_MODULE_MAP
// PayslipService -> calculate, idempotent source-key upsert, post, unpost, soft delete, read, list and immutable history over one transaction.
// PayrollCalculator -> exact four-role participation formulas, requested/confirmed bonus coefficient, fixed allocation and BLOCK_RECONCILE_TOTAL correction.
// BonusAllocator -> dump bonus coefficient threshold (> 70 responsible client hours -> 1/2, otherwise 1/4) and BLOCK_CALCULATE_BONUS marker.
// VacationPayService -> dump СуммаОтпускные overlap-day formula with one explicit 2-digit rounding point per leave sheet.
// Payslip/PayslipHistoryEntry -> versioned aggregate with exact Decimal lines and an immutable snapshot per write.
// PayrollRfcPaymentPort -> transaction-bound РегистрСведений.RFCДляОплаты link port (post marks, unpost clears).
// PayrollRfcPaymentLink/PayrollRfcPaymentChange -> confirmed RFCДляОплаты.РасчетныйЛистОтвественного projection and change set.
// PayrollEmployeePort/PayrollRatePort/PayrollTimePort/PayrollLeavePort/PayrollCalendarPort/PayrollLedgerPort -> narrow actor-less ports owned by the composition root.
// PayslipRepository/PayslipHistoryRepository/PayrollTransactionManager -> async PostgreSQL-ready persistence ports.
// createInMemoryPayrollStore -> deterministic test adapter with commit/rollback snapshots and an optional shared M-030 ledger transaction.
// createInMemoryPayrollEmployeePort/createInMemoryPayrollRatePort/createInMemoryPayrollTimePort/createInMemoryPayrollLeavePort/createInMemoryPayrollCalendarPort/createPayrollLedgerPort/createInMemoryPayrollRfcPaymentPort/createSequentialPayrollIdGenerator -> injected test adapters.
// createPayrollCalculation -> composition root over transactions, clock, logger, id generator, ports, calculator, bonus allocator and vacation service.
// END_MODULE_MAP

// START_CHANGE_SUMMARY
// 2026-11-28 | M-032 initial implementation. Dump evidence (read-only sup_conf_xml):
// - Documents/РасчетныйЛист.xml: attributes АвторРЛ (86-124), Статус -> Enum.СтатусыРасчетовСотр
//   (125-163), Сотрудник (164-202), ОбщееВремяОтв/Исп/Авт and БонусноеВремя Number(7,2)
//   non-negative (203-378), НомерПеревода/РасходныйОрдер strings (379-464), ПериодС (465-506),
//   ПериодПо (507-548), ДатаСогласования/Перевода/Подтверждения date-time (549-674),
//   Сумма (675-718), СуммаИсполнителя (719-762), СуммаОтветственного (763-806), СуммаАвтора
//   (807-850), СуммаБонусная (851-894), СуммаФиксированная (895-938), СуммаКуратора (939-982),
//   ОбщееВремяКуратора (983-1026), ОбщееВремяRFC (1027-1070), СуммаОплатRFC (1071-1114),
//   СуммаОтпускные Number(15,2) (1115-1159). Six tabular sections: Ответственный (1163-1833),
//   Исполнитель (1834-2449), Автор (2450-3065), Куратор (3066-3723), RFC (3724-3984),
//   Партнерство (3985-4133). Each participation row carries Задача, Трудозатраты and
//   ТрудозатратыКЛ Number(3,0) and Сумма Number(10,2); RFC carries RFC/Клиент/Ответственный/
//   Трудозатраты; Партнерство carries Контрагент/Часы/Сумма.
// - Documents/РасчетныйЛист/Ext/ObjectModule.bsl:137-144 is ОбработкаПроведения; 138 sets the
//   bonus coefficient with the active hard-coded rule (? (responsible client minutes / 60 > 70,
//   1/2, 1/4)); 144 passes СуммаФиксированная; 149-155 responsible formula and fixed allocation;
//   172-177 executor; 194-199 author reuses СтавкаОтветственного; 216-221 curator uses
//   СтавкаСтажера; 240-244 groups by task/employee/type; 270-272 computes
//   РазницаФиксСумм = fixed + bonus + base - Сумма and subtracts it from the first movement's
//   СуммаФиксированная, the confirmed rounding correction; 278-290 writes the single
//   РегистрНакопления.РасчетныйЛист movement with Сумма, СуммаБонусная, СуммаФиксированная,
//   СуммаОтветственного, СуммаИсполнителя, СуммаАвтора and СуммаКуратора for the document
//   employee. 66-79 ПриЗаписи forces Проведен when the status is ОплатаПодтверждена and blocks
//   deleting a payslip with non-empty participation sections; 82-90 ОбработкаУдаленияПроведения
//   restores НаПроверке and clears the RFC payment links.
// - Documents/РасчетныйЛист/Forms/ФормаДокумента/Ext/Form/Module.bsl:207-227 defaults
//   СуммаФиксированная from the latest СтавкиСотрудников.ФиксированнаяОплата (0 when absent);
//   531-545 derives display hours and bonus hours from the tabular totals; 547-563 repeats the
//   rate formulas and rounds the bonus total to 2 digits; 620-622 defines the declared total as
//   Макс(СуммаИсполнителя + СуммаОтветственного + СуммаБонусная + СуммаАвтора + СуммаКуратора +
//   СуммаОплатRFC + Партнерство.Итог("Сумма"), СуммаФиксированная). 996-1028 computes
//   СуммаОтпускные as СУММА(ВЫРАЗИТЬ(СуммаКОплатеОборот * overlap calendar days / total vacation
//   calendar days КАК ЧИСЛО(15,2))) over РегистрНакопления.РасчетОтпускныхДней for the employee
//   and period; line 620 shows vacation pay is not part of the declared ОбщаяСумма, so it stays
//   a separate aggregate field exactly like the dump attribute.
// - Enums/СтатусыРасчетовСотр.xml:99-147 exactly НаПроверке, Согласование, Согласован,
//   ДеньгиПереведены, ОплатаПодтверждена. Enums/ТипыУчастияВЗадаче.xml:43-79 exactly
//   Ответственный, Исполнитель, Автор, Куратор.
// - AccumulationRegisters/РасчетныйЛист.xml:42 RegisterType=Turnovers; resources Сумма (162-201),
//   СуммаБонусная (202-241), СуммаФиксированная (242-281), СуммаОтветственного (282-321),
//   СуммаИсполнителя (322-361), СуммаАвтора (362-401), СуммаКуратора (402-441), every one
//   Number(10,2) non-negative; dimension Сотрудник (442-480). M-030 already transcribes this
//   definition and exposes buildPayrollSheetMovements for exactly these seven resources.
// - InformationRegisters/СтавкиСотрудников.xml: СтавкаИсполнителя (6,2, non-negative),
//   СтавкаОтветственного (6,2, non-negative), СтавкаСтажера (6,2), ФиксированнаяОплата (15,2,
//   non-negative), СтавкаПоRFC (10,2); the module resolves the latest rate whose effectiveDate is
//   not later than the document business date, exactly the dump's СрезПоследних(&Дата) rule used
//   by ObjectModule.bsl:148-221.
// - Constants/ГраницаБонусовВерхняя, ГраницаБонусовНижняя, КоэфицентБонуса1/2/3 and
//   СтавкаСтажера exist in the dump, but constant VALUES live in the infobase and are absent from
//   the configuration dump. The active posting BSL hard-codes the confirmed boundary (70 hours)
//   and coefficients (1/4, 1/2) and is the authority used here; the form constant path is
//   documented as the same rule with infobase values, not as an invented coefficient.
// - Contract refinement under the approved implementation policy: the documented
//   PAYROLLCALCULATION_INVALID_INPUT/POLICY_VIOLATION codes are kept and NOT_FOUND,
//   UNKNOWN_REFERENCE, VERSION_CONFLICT, POSTED_LOCK, TRANSACTION_FAILED,
//   LEDGER_MOVEMENT_FAILED and PAYMENT_LINK_FAILED were added so callers can act on each
//   condition. No purpose, scope, dependency or architecture changed.
// - Rounding points: every participation/RFC/partnership line is rounded once to 2 digits
//   (half away from zero); document header component sums are rounded once per field from the
//   exact rate*minute numerators, matching the form's per-field Окр; the first participation line
//   then absorbs declared - line sum, exactly the ObjectModule.bsl:270-272 correction. When
//   RFC/partnership values are present they are part of ОбщаяСумма, so reconciliation includes
//   those line amounts even though the dump's per-task correction formula names only the four
//   participation resources; the seven header resources stay exactly the document fields.
// - Parity deviations, recorded: (1) a missing effective EmployeeRate fails with a typed
//   UNKNOWN_REFERENCE instead of the dump's silent NULL/zero participation amounts, following the
//   approved M-013 explicit-resolution rule; (2) unpost removes the recorder movement through
//   M-030's unpost (the dump's auto-delete-on-unpost/WriteSelected semantics); M-030's
//   compensating reversal remains available for finance corrections but is not used here; (3)
//   the dump's seven ledger resources are the document header values, so Сумма may exceed the sum
//   of the four participation resources when RFC or partnership payments exist; this is preserved
//   rather than invented into a new register resource.
// - Deferred, never invented: 1C autonumbering and printed forms; automatic posting from
//   ПриЗаписи when the status becomes ОплатаПодтверждена (the explicit post command owns that
//   transition, so the module can keep one transaction boundary and test it); the
//   РегистрСведений.ЗадачиДляОплаты record-time payment marks (written by ПриЗаписи, not by
//   posting, and never cleared by the dump's unpost path); the
//   РегистрСведений.РасчетныйЛистПоЗадачим per-task turnover (recorder-subordinate, written by
//   ОбработкаПроведения; M-030 only exposes the seven-resource header movement); the deleted
//   marked-deletion guard
//   beyond posted/soft-delete immutability; e-mail approval notifications (M-040/M-041);
//   partnership partner-rate lookup (Партнерство.Сумма is the dump's manual row value);
//   per-leave-sheet ledger posting (M-030 leave movement is owned by M-028); the exact
//   Пользователи/Сотрудники crosswalk (the employee port supplies resolved ids); PostgreSQL
//   adapters (ports are wired to the composition root); payroll exposure to clients (never).
//   A declared total that differs from the line sum but has no participation line to carry the
//   source's first-line correction is refused with INVALID_INPUT (for example a fixed-only
//   payslip without participation rows); the composition root must supply those rows.
// - 2026-11-28 | V-M-032 scenario 3 gap closed: posting links RFC payment records. Dump
//   evidence (read-only): Documents/РасчетныйЛист/Ext/ObjectModule.bsl:294-326 runs inside
//   ОбработкаПроведения after the ledger movements; it calls УдалитьПроводки_RFCДляОплаты
//   (95-127), which clears RFCДляОплаты.РасчетныйЛистОтвественного on every register row owned
//   by this payslip, then for each RFC tabular row (column RFC: DocumentRef.Задание, which is the
//   register's Задание dimension) reads the existing RFCДляОплаты record and sets
//   РасчетныйЛистОтвественного = Ссылка. Missing register rows are skipped (320), so posting
//   never creates RFCДляОплаты rows; it only updates rows M-021 already registered. The register
//   definition (InformationRegisters/RFCДляОплаты.xml) confirms non-periodical Independent
//   records with dimension Задание and attribute РасчетныйЛистОтвественного.
//   ОбработкаУдаленияПроведения (82-93) restores НаПроверке and clears the same links (89).
//   Implementation: the injected PayrollRfcPaymentPort is called with the transaction-bound
//   PayrollRfcPaymentTransaction handle inside the posting/unposting transaction and exposes
//   listLinks/applyPostedLinks/clearPostedLinks. applyPostedLinks mirrors clear-then-mark, so a
//   replay produces no duplicate changes; unpost clears every link owned by the payslip. Port
//   errors are wrapped as PAYROLLCALCULATION_PAYMENT_LINK_FAILED and roll back payslip state,
//   history and the M-030 movement together; the in-memory port stages links per transaction and
//   discards them on rollback. Residual wording: scenario 3 says "updates linked RFC payment
//   records", while the dump only writes the single attribute РасчетныйЛистОтвественного (the
//   Исполнителя/Автора/Куратора attributes belong to other documents such as ЛистУчета), so the
//   port models exactly that one confirmed field and no more.
// END_CHANGE_SUMMARY

import {
  addDecimal,
  compareDecimal,
  decimalFromParts,
  formatDecimal,
  parseDecimal,
  subtractDecimal,
  toUtcTimestamp,
  type Clock,
  type DatabaseLogger,
  type Decimal,
  type IdGenerator,
  type UtcTimestamp,
} from "../../../data/src/foundation/index";
import {
  buildPayrollSheetMovements,
  createLedgerTransaction,
  type LedgerActor,
  type LedgerPermission,
  type LedgerService,
  type LedgerTransaction,
  type PostMovementsInput,
  type PostingResult,
  type UnpostInput,
  type UnpostResult,
} from "../../../data/src/ledger/index";

// ---------------------------------------------------------------------------
// Typed errors
// ---------------------------------------------------------------------------

export type PayrollCalculationErrorCode =
  | "PAYROLLCALCULATION_INVALID_INPUT"
  | "PAYROLLCALCULATION_POLICY_VIOLATION"
  | "PAYROLLCALCULATION_NOT_FOUND"
  | "PAYROLLCALCULATION_UNKNOWN_REFERENCE"
  | "PAYROLLCALCULATION_VERSION_CONFLICT"
  | "PAYROLLCALCULATION_POSTED_LOCK"
  | "PAYROLLCALCULATION_TRANSACTION_FAILED"
  | "PAYROLLCALCULATION_LEDGER_MOVEMENT_FAILED"
  | "PAYROLLCALCULATION_PAYMENT_LINK_FAILED";

export interface PayrollCalculationErrorOptions {
  readonly field?: string;
  readonly cause?: unknown;
}

export class PayrollCalculationError extends Error {
  readonly code: PayrollCalculationErrorCode;
  readonly field: string | undefined;
  override readonly cause: unknown;

  constructor(
    code: PayrollCalculationErrorCode,
    message: string,
    options: PayrollCalculationErrorOptions = {},
  ) {
    super(message);
    this.name = new.target.name;
    this.code = code;
    this.field = options.field;
    this.cause = options.cause;
  }
}

export function isPayrollCalculationError(
  value: unknown,
): value is PayrollCalculationError {
  return value instanceof PayrollCalculationError;
}

function failInvalid(field: string, requirement: string): never {
  throw new PayrollCalculationError(
    "PAYROLLCALCULATION_INVALID_INPUT",
    `${field} ${requirement}`,
    { field },
  );
}

function failPolicy(
  message: string,
  field = "permission",
  reason = "policy",
): never {
  throw new PayrollCalculationError(
    "PAYROLLCALCULATION_POLICY_VIOLATION",
    message,
    { field, cause: reason },
  );
}

function failNotFound(entity: string, field = "id"): never {
  throw new PayrollCalculationError(
    "PAYROLLCALCULATION_NOT_FOUND",
    `${entity} was not found.`,
    { field },
  );
}

function failUnknownReference(field: string, entity: string): never {
  throw new PayrollCalculationError(
    "PAYROLLCALCULATION_UNKNOWN_REFERENCE",
    `${field} must reference an existing ${entity}.`,
    { field },
  );
}

function failVersionConflict(
  entity: string,
  expected: bigint,
  actual: bigint,
): never {
  throw new PayrollCalculationError(
    "PAYROLLCALCULATION_VERSION_CONFLICT",
    `${entity} was modified concurrently; reload and retry with the current version.`,
    { field: "expectedVersion", cause: { expected, actual } },
  );
}

function failPostedLock(): never {
  throw new PayrollCalculationError(
    "PAYROLLCALCULATION_POSTED_LOCK",
    "A posted payslip is read-only; unpost it before changing or deleting it.",
    { field: "posted" },
  );
}

function failPaymentLink(operation: string, cause: unknown): never {
  throw new PayrollCalculationError(
    "PAYROLLCALCULATION_PAYMENT_LINK_FAILED",
    `The linked RFC payment records could not be ${operation}.`,
    { field: "rfcPayments", cause },
  );
}

// ---------------------------------------------------------------------------
// Canonical M-003 authority vocabulary (structurally mirrored)
// ---------------------------------------------------------------------------

/**
 * Exact canonical M-003 identity permission vocabulary. An ad-hoc value such as
 * payroll:write or payroll:calculate fails closed; this module never invents a
 * payroll permission. Mirrored instead of imported because M-003 pulls Node-only
 * credential code into the module graph.
 */
export const PAYROLL_PERMISSIONS = Object.freeze([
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

export type PayrollPermission = (typeof PAYROLL_PERMISSIONS)[number];

const PAYROLL_PERMISSION_SET: ReadonlySet<string> = new Set(
  PAYROLL_PERMISSIONS,
);

/**
 * M-003 has no payroll write permission. The dump distinguishes ПолныеПрава
 * (payroll administration) from finance readers, so privileged reads reuse
 * payroll:read and every payroll mutation reuses user:manage.
 */
export const PAYROLL_PERMISSION_POLICY = Object.freeze({
  calculate: "payroll:read",
  read: "payroll:read",
  historyRead: "payroll:read",
  write: "user:manage",
  posting: "user:manage",
} as const);

const ROLE_PERMISSIONS: Readonly<Record<string, readonly PayrollPermission[]>> =
  Object.freeze({
    administrator: PAYROLL_PERMISSIONS,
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

export type PayrollActorKind = "internal" | "client";

export interface PayrollActor {
  readonly id: string;
  readonly kind: PayrollActorKind;
  /** Internal users carry the tenant id; client users carry their counterparty id. */
  readonly employerId: string;
  readonly roles: readonly string[];
  readonly permissions: readonly string[];
  /** Composition-root crosswalk to Catalog.Сотрудники; never authorizes by itself. */
  readonly employeeId: string | null;
}

// ---------------------------------------------------------------------------
// Canonical dump values and confirmed coefficients
// ---------------------------------------------------------------------------

/** Exact Enum.СтатусыРасчетовСотр values in declaration order. */
export const PAYSLIP_STATUSES = Object.freeze([
  "НаПроверке",
  "Согласование",
  "Согласован",
  "ДеньгиПереведены",
  "ОплатаПодтверждена",
] as const);

export type PayslipStatus = (typeof PAYSLIP_STATUSES)[number];

const PAYSLIP_STATUS_SET: ReadonlySet<string> = new Set(PAYSLIP_STATUSES);

/** Exact Enum.ТипыУчастияВЗадаче values in declaration order. */
export const PARTICIPATION_TYPES = Object.freeze([
  "Ответственный",
  "Исполнитель",
  "Автор",
  "Куратор",
] as const);

export type ParticipationType = (typeof PARTICIPATION_TYPES)[number];

const PARTICIPATION_TYPE_SET: ReadonlySet<string> = new Set(
  PARTICIPATION_TYPES,
);

/** Confirmed posting boundary: strictly more than 70 responsible client hours. */
export const BONUS_THRESHOLD_HOURS = 70;
/** 70 hours in whole minutes, the dump's threshold unit after /60. */
export const BONUS_THRESHOLD_MINUTES = 70n * 60n;
/** Confirmed coefficients from ObjectModule.bsl:138 (1/4 and 1/2). */
export const BONUS_COEFFICIENT_LOW = parseDecimal("0.25");
export const BONUS_COEFFICIENT_HIGH = parseDecimal("0.50");
/** Minute divisor used by every dump participation formula. */
export const MINUTES_PER_HOUR = 60;
/** Money scale of every dump participation resource. */
export const PAYROLL_MONEY_SCALE = 2;
/** Whole-minute upper bound from the dump's Number(3,0) time columns. */
export const PAYROLL_MAX_MINUTES = 999n;
/** M-030 register that receives the posted payslip movement. */
export const PAYROLL_LEDGER_REGISTER = "РасчетныйЛист";
export const PAYROLL_RECORDER_DOCUMENT = "РасчетныйЛист";

/** Dump rate column used by each participation type (ObjectModule.bsl:149-221). */
export const PARTICIPATION_RATE_FIELD = Object.freeze({
  Ответственный: "responsibleRate",
  Исполнитель: "executorRate",
  Автор: "responsibleRate",
  Куратор: "traineeRate",
} as const satisfies Readonly<Record<ParticipationType, PayrollRateField>>);

export type PayrollRateField =
  | "executorRate"
  | "responsibleRate"
  | "traineeRate";

// ---------------------------------------------------------------------------
// Log markers (never include amounts, employees, dates or payloads)
// ---------------------------------------------------------------------------

export const PAYROLL_LOG_MARKERS = Object.freeze({
  validateCalculation:
    "[PayrollCalculation][PayrollCalculator][BLOCK_VALIDATE_CALCULATION]",
  calculateParticipation:
    "[PayrollCalculation][PayrollCalculator][BLOCK_CALCULATE_PARTICIPATION]",
  allocateFixed:
    "[PayrollCalculation][PayrollCalculator][BLOCK_ALLOCATE_FIXED]",
  reconcileTotal:
    "[PayrollCalculation][PayrollCalculator][BLOCK_RECONCILE_TOTAL]",
  calculateBonus:
    "[PayrollCalculation][BonusAllocator][BLOCK_CALCULATE_BONUS]",
  calculateVacation:
    "[PayrollCalculation][VacationPayService][BLOCK_CALCULATE_VACATION]",
  validateRequest:
    "[PayrollCalculation][PayslipService][BLOCK_VALIDATE_REQUEST]",
  upsertPayslip:
    "[PayrollCalculation][PayslipService][BLOCK_UPSERT_PAYSLIP]",
  postPayslip:
    "[PayrollCalculation][PayslipService][BLOCK_POST_PAYSLIP]",
  unpostPayslip:
    "[PayrollCalculation][PayslipService][BLOCK_UNPOST_PAYSLIP]",
  softDelete:
    "[PayrollCalculation][PayslipService][BLOCK_SOFT_DELETE]",
  appendHistory:
    "[PayrollCalculation][PayslipService][BLOCK_APPEND_HISTORY]",
  commit: "[PayrollCalculation][PayrollUnitOfWork][BLOCK_COMMIT]",
  rollback: "[PayrollCalculation][PayrollUnitOfWork][BLOCK_ROLLBACK]",
});

// ---------------------------------------------------------------------------
// Domain values
// ---------------------------------------------------------------------------

export interface PayrollEmployeeRate {
  readonly employeeId: string;
  /** Register period the rate is effective from (date-only). */
  readonly effectiveDate: string;
  /** СтавкаИсполнителя (6,2, non-negative). */
  readonly executorRate: Decimal;
  /** СтавкаОтветственного (6,2, non-negative). */
  readonly responsibleRate: Decimal;
  /** СтавкаСтажера (6,2). */
  readonly traineeRate: Decimal;
  /** ФиксированнаяОплата (15,2, non-negative). */
  readonly fixedPay: Decimal;
  /** СтавкаПоRFC (10,2). */
  readonly rfcRate: Decimal;
}

export interface PayrollParticipationInput {
  readonly taskId: string;
  readonly projectId: string | null;
  readonly clientId: string | null;
  readonly type: ParticipationType;
  readonly minutes: bigint;
  readonly clientMinutes: bigint;
  readonly acceptedMinutes: bigint | null;
}

export interface PayrollRfcInput {
  readonly rfcId: string;
  readonly clientId: string | null;
  readonly minutes: bigint;
}

export interface PayrollPartnershipInput {
  readonly counterpartyId: string;
  readonly hours: Decimal;
  readonly amount: Decimal;
}

export interface PayrollVacationAccrualInput {
  readonly leaveSheetId: string;
  readonly startDate: string;
  readonly endDate: string;
  /** Register resource СуммаКОплате for the whole leave sheet. */
  readonly payableAmount: Decimal;
}

export interface PayrollCalendarDay {
  readonly date: string;
  readonly workingDay: boolean;
  readonly dayType: string | null;
}

export interface PayslipParticipationLine {
  readonly id: string;
  readonly taskId: string;
  readonly projectId: string | null;
  readonly clientId: string | null;
  readonly type: ParticipationType;
  readonly minutes: bigint;
  readonly clientMinutes: bigint;
  readonly acceptedMinutes: bigint | null;
  readonly rateField: PayrollRateField;
  /** Rate snapshot used for this line. */
  readonly rate: Decimal;
  /** Rate * minutes / 60, rounded once to 2 digits. */
  readonly baseAmount: Decimal;
  /** Responsible-only rate * clientMinutes / 60 * coefficient, rounded once to 2 digits. */
  readonly bonusAmount: Decimal;
  /** minutes / total minutes * fixed amount, rounded once to 2 digits, then corrected. */
  readonly fixedAllocation: Decimal;
  /** baseAmount + bonusAmount + fixedAllocation after the reconciliation correction. */
  readonly amount: Decimal;
}

export interface PayslipRfcLine {
  readonly id: string;
  readonly rfcId: string;
  readonly clientId: string | null;
  readonly minutes: bigint;
  readonly rate: Decimal;
  /** Rate * minutes / 60, rounded once to 2 digits. */
  readonly amount: Decimal;
}

export interface PayslipPartnershipLine {
  readonly id: string;
  readonly counterpartyId: string;
  readonly hours: Decimal;
  /** Manual dump tabular value, rounded once to 2 digits. */
  readonly amount: Decimal;
}

export interface PayslipVacationLine {
  readonly id: string;
  readonly leaveSheetId: string;
  readonly startDate: string;
  readonly endDate: string;
  readonly payableAmount: Decimal;
  /** Inclusive calendar days of the leave sheet inside the payslip period. */
  readonly overlapDays: number;
  /** Inclusive calendar days of the whole leave sheet. */
  readonly totalDays: number;
  /** Derived production-calendar working days inside the overlap (informational only). */
  readonly workingDays: number;
  /** Payable * overlapDays / totalDays, rounded once to 2 digits. */
  readonly amount: Decimal;
}

export interface PayslipTotals {
  /** Declared Сумма, the reconciled payslip total. */
  readonly amount: Decimal;
  readonly responsible: Decimal;
  readonly executor: Decimal;
  readonly author: Decimal;
  readonly curator: Decimal;
  readonly bonus: Decimal;
  /** Document СуммаФиксированная (not the corrected allocation sum). */
  readonly fixed: Decimal;
  readonly rfc: Decimal;
  readonly partnership: Decimal;
  /** Separate СуммаОтпускные field; never part of the declared Сумма. */
  readonly vacationPay: Decimal;
  /** Sum of line fixed allocations after the reconciliation correction. */
  readonly fixedAllocation: Decimal;
  /** Sum of participation, RFC and partnership line amounts (equals amount). */
  readonly lineTotal: Decimal;
}

export interface PayslipRoundingCorrection {
  /** Declared total minus the pre-correction line sum. */
  readonly amount: Decimal;
  readonly appliedToLineId: string | null;
}

export interface Payslip {
  readonly id: string;
  readonly tenantId: string;
  readonly version: bigint;
  readonly employeeId: string;
  readonly periodFrom: string;
  readonly periodTo: string;
  readonly documentDate: UtcTimestamp;
  readonly status: PayslipStatus;
  readonly posted: boolean;
  readonly postedAt: UtcTimestamp | null;
  readonly sourceKey: string;
  readonly sourceCode: string | null;
  readonly sourceUuid: string | null;
  readonly rate: PayrollEmployeeRate;
  readonly fixedPay: Decimal;
  readonly bonusCoefficient: Decimal;
  readonly bonusClientMinutes: bigint;
  readonly lines: readonly PayslipParticipationLine[];
  readonly rfcLines: readonly PayslipRfcLine[];
  readonly partnershipLines: readonly PayslipPartnershipLine[];
  readonly vacationLines: readonly PayslipVacationLine[];
  readonly totals: PayslipTotals;
  readonly roundingCorrection: PayslipRoundingCorrection;
  readonly isDeleted: boolean;
  readonly deletedAt: UtcTimestamp | null;
  readonly deletedBy: string | null;
  readonly createdAt: UtcTimestamp;
  readonly updatedAt: UtcTimestamp;
}

/** Immutable history snapshot: the complete aggregate at the write's version. */
export type PayslipSnapshot = Payslip;

export type PayslipWriteOperation =
  | "create"
  | "update"
  | "post"
  | "unpost"
  | "soft-delete";

export interface PayslipHistoryEntry {
  readonly id: string;
  readonly tenantId: string;
  readonly payslipId: string;
  readonly version: bigint;
  readonly operation: PayslipWriteOperation;
  readonly actorId: string;
  readonly occurredAt: UtcTimestamp;
  readonly snapshot: PayslipSnapshot;
}

export interface PayslipCalculation {
  readonly employeeId: string;
  readonly periodFrom: string;
  readonly periodTo: string;
  readonly documentDate: UtcTimestamp;
  readonly rate: PayrollEmployeeRate;
  readonly fixedPay: Decimal;
  readonly bonusCoefficient: Decimal;
  readonly bonusClientMinutes: bigint;
  readonly lines: readonly PayslipParticipationLine[];
  readonly rfcLines: readonly PayslipRfcLine[];
  readonly partnershipLines: readonly PayslipPartnershipLine[];
  readonly vacationLines: readonly PayslipVacationLine[];
  readonly totals: PayslipTotals;
  readonly roundingCorrection: PayslipRoundingCorrection;
}

// ---------------------------------------------------------------------------
// Views (internal-only projection; payroll never reaches a client actor)
// ---------------------------------------------------------------------------

export interface PayslipParticipationLineView {
  readonly id: string;
  readonly taskId: string;
  readonly projectId: string | null;
  readonly clientId: string | null;
  readonly type: ParticipationType;
  readonly minutes: string;
  readonly clientMinutes: string;
  readonly acceptedMinutes: string | null;
  readonly rateField: PayrollRateField;
  readonly rate: string;
  readonly baseAmount: string;
  readonly bonusAmount: string;
  readonly fixedAllocation: string;
  readonly amount: string;
}

export interface PayslipRfcLineView {
  readonly id: string;
  readonly rfcId: string;
  readonly clientId: string | null;
  readonly minutes: string;
  readonly rate: string;
  readonly amount: string;
}

export interface PayslipPartnershipLineView {
  readonly id: string;
  readonly counterpartyId: string;
  readonly hours: string;
  readonly amount: string;
}

export interface PayslipVacationLineView {
  readonly id: string;
  readonly leaveSheetId: string;
  readonly startDate: string;
  readonly endDate: string;
  readonly payableAmount: string;
  readonly overlapDays: number;
  readonly totalDays: number;
  readonly workingDays: number;
  readonly amount: string;
}

export interface PayslipTotalsView {
  readonly amount: string;
  readonly responsible: string;
  readonly executor: string;
  readonly author: string;
  readonly curator: string;
  readonly bonus: string;
  readonly fixed: string;
  readonly rfc: string;
  readonly partnership: string;
  readonly vacationPay: string;
  readonly fixedAllocation: string;
  readonly lineTotal: string;
}

export interface PayslipView {
  readonly id: string;
  readonly version: string;
  readonly employeeId: string;
  readonly periodFrom: string;
  readonly periodTo: string;
  readonly documentDate: UtcTimestamp;
  readonly status: PayslipStatus;
  readonly posted: boolean;
  readonly postedAt: UtcTimestamp | null;
  readonly sourceKey: string;
  readonly sourceCode: string | null;
  readonly sourceUuid: string | null;
  readonly rate: Readonly<Record<PayrollRateField | "fixedPay" | "rfcRate", string>>;
  readonly fixedPay: string;
  readonly bonusCoefficient: string;
  readonly bonusClientMinutes: string;
  readonly lines: readonly PayslipParticipationLineView[];
  readonly rfcLines: readonly PayslipRfcLineView[];
  readonly partnershipLines: readonly PayslipPartnershipLineView[];
  readonly vacationLines: readonly PayslipVacationLineView[];
  readonly totals: PayslipTotalsView;
  readonly roundingCorrection: Readonly<{
    amount: string;
    appliedToLineId: string | null;
  }>;
  readonly isDeleted: boolean;
  readonly deletedAt: UtcTimestamp | null;
  readonly createdAt: UtcTimestamp;
  readonly updatedAt: UtcTimestamp;
}

// ---------------------------------------------------------------------------
// Command and result types
// ---------------------------------------------------------------------------

export interface CalculatePayslipInput {
  readonly employeeId: string;
  readonly periodFrom: string;
  readonly periodTo: string;
  readonly documentDate: UtcTimestamp | string | Date;
  /** Document СуммаФиксированная override; defaults to the rate's ФиксированнаяОплата. */
  readonly fixedPay?: Decimal | string;
  /** Declared document Сумма override; defaults to the dump's Макс(...) formula. */
  readonly declaredTotal?: Decimal | string;
  /** Explicit tabular rows; when omitted the injected time port supplies them. */
  readonly participation?: readonly PayrollParticipationInput[];
  readonly rfc?: readonly PayrollRfcInput[];
  readonly partnership?: readonly PayrollPartnershipInput[];
  /** When omitted the injected leave port supplies vacation accruals. */
  readonly vacation?: readonly PayrollVacationAccrualInput[];
}

export interface UpsertPayslipInput extends CalculatePayslipInput {
  /** Stable migration identity; defaults to sourceUuid, then sourceCode. */
  readonly sourceKey?: string;
  readonly sourceCode?: string;
  readonly sourceUuid?: string;
  readonly status?: PayslipStatus;
  /** Required to overwrite a different existing record; mismatch fails closed. */
  readonly expectedVersion?: bigint;
}

export interface PayslipVersionInput {
  readonly payslipId: string;
  readonly expectedVersion?: bigint;
}

export interface ListPayslipsFilter {
  readonly employeeId?: string;
  readonly status?: PayslipStatus;
  readonly periodFrom?: string;
  readonly periodTo?: string;
}

export type PayslipWriteStatus = "created" | "updated" | "unchanged";

export interface PayslipWriteResult {
  readonly status: PayslipWriteStatus;
  readonly payslip: PayslipView;
}

export interface PayslipPostResult {
  readonly status: "posted" | "unchanged";
  readonly payslip: PayslipView;
}

export interface PayslipUnpostResult {
  readonly status: "unposted" | "unchanged";
  readonly payslip: PayslipView;
}

// ---------------------------------------------------------------------------
// Persistence ports
// ---------------------------------------------------------------------------

export interface PayslipRepository {
  readonly findById: (id: string) => Promise<Payslip | null>;
  readonly findBySourceKey: (
    tenantId: string,
    sourceKey: string,
  ) => Promise<Payslip | null>;
  readonly listByTenant: (tenantId: string) => Promise<readonly Payslip[]>;
  readonly insert: (record: Payslip) => Promise<void>;
  readonly save: (record: Payslip, expectedVersion: bigint) => Promise<void>;
}

export interface PayslipHistoryRepository {
  readonly append: (entry: PayslipHistoryEntry) => Promise<void>;
  readonly listByPayslip: (
    tenantId: string,
    payslipId: string,
  ) => Promise<readonly PayslipHistoryEntry[]>;
}

export interface PayrollRepositories {
  readonly payslips: PayslipRepository;
  readonly history: PayslipHistoryRepository;
}

export interface PayrollTransaction extends PayrollRepositories {
  readonly id: string;
  /** Caller-owned M-030 ledger transaction; posting and persistence share it. */
  readonly ledger: LedgerTransaction;
  /** Transaction-bound РегистрСведений.RFCДляОплаты handle; links share the posting transaction. */
  readonly rfcPayments: PayrollRfcPaymentTransaction;
}

/** PostgreSQL-ready unit of work; services never hold a pool. */
export interface PayrollTransactionManager {
  readonly run: <TResult>(
    operation: (transaction: PayrollTransaction) => Promise<TResult>,
  ) => Promise<TResult>;
}

// ---------------------------------------------------------------------------
// Injected ports owned by the composition root
// ---------------------------------------------------------------------------

export interface PayrollEmployeeReference {
  readonly employeeId: string;
  readonly isDeleted: boolean;
  readonly employmentStatus: string | null;
}

export interface PayrollEmployeePort {
  readonly get: (input: {
    readonly tenantId: string;
    readonly employeeId: string;
  }) => Promise<PayrollEmployeeReference | null>;
}

export interface PayrollRatePort {
  /** Latest rate whose effectiveDate is not later than businessDate. */
  readonly resolveEmployeeRate: (input: {
    readonly tenantId: string;
    readonly employeeId: string;
    readonly businessDate: string;
  }) => Promise<PayrollEmployeeRate | null>;
}

export interface PayrollTimePort {
  readonly listParticipation: (input: {
    readonly tenantId: string;
    readonly employeeId: string;
    readonly periodFrom: string;
    readonly periodTo: string;
  }) => Promise<readonly PayrollParticipationInput[]>;
}

export interface PayrollLeavePort {
  readonly listVacationAccruals: (input: {
    readonly tenantId: string;
    readonly employeeId: string;
    readonly periodFrom: string;
    readonly periodTo: string;
  }) => Promise<readonly PayrollVacationAccrualInput[]>;
}

export interface PayrollCalendarPort {
  readonly listDays: (input: {
    readonly tenantId: string;
    readonly from: string;
    readonly to: string;
  }) => Promise<readonly PayrollCalendarDay[]>;
}

/** M-030 surface used by posting; the adapter never caches or bypasses the engine. */
export interface PayrollLedgerPort {
  readonly post: (
    input: PostMovementsInput,
    transaction: LedgerTransaction,
  ) => Promise<PostingResult>;
  readonly unpost: (
    input: UnpostInput,
    transaction: LedgerTransaction,
  ) => Promise<UnpostResult>;
}

// ---------------------------------------------------------------------------
// RFC payment-register port (РегистрСведений.RFCДляОплаты)
// ---------------------------------------------------------------------------

/**
 * One РегистрСведений.RFCДляОплаты row keyed by the Задание dimension.
 *
 * The payslip posting writes only РасчетныйЛистОтвественного
 * (ObjectModule.bsl:314-325); the other three payslip attributes are owned by
 * other documents and are intentionally not modelled here.
 */
export interface PayrollRfcPaymentLink {
  readonly tenantId: string;
  /** RFCДляОплаты.Задание, the payslip's RFC tabular column RFC. */
  readonly rfcId: string;
  /** RFCДляОплаты.РасчетныйЛистОтвественного; null when no payslip is linked. */
  readonly payslipId: string | null;
}

export type PayrollRfcPaymentChangeKind = "linked" | "cleared";

export interface PayrollRfcPaymentChange {
  readonly rfcId: string;
  readonly kind: PayrollRfcPaymentChangeKind;
  readonly previousPayslipId: string | null;
  readonly payslipId: string | null;
}

/** Caller-owned transaction handle for the payment register; never a pool. */
export interface PayrollRfcPaymentTransaction {
  readonly id: string;
}

/**
 * Transaction-bound RFC payment-register port owned by the composition root.
 *
 * applyPostedLinks mirrors ObjectModule.bsl:294-326 exactly: it clears every
 * link owned by this payslip, then updates only the existing register rows for
 * the supplied RFC ids (the dump skips missing rows at line 320, so nothing is
 * created). clearPostedLinks mirrors the same clear in
 * ОбработкаУдаленияПроведения (ObjectModule.bsl:89, 95-127).
 */
export interface PayrollRfcPaymentPort {
  readonly listLinks: (
    transaction: PayrollRfcPaymentTransaction,
    input: {
      readonly tenantId: string;
      readonly rfcIds: readonly string[];
    },
  ) => Promise<readonly PayrollRfcPaymentLink[]>;
  readonly applyPostedLinks: (
    transaction: PayrollRfcPaymentTransaction,
    input: {
      readonly tenantId: string;
      readonly payslipId: string;
      readonly rfcIds: readonly string[];
    },
  ) => Promise<readonly PayrollRfcPaymentChange[]>;
  readonly clearPostedLinks: (
    transaction: PayrollRfcPaymentTransaction,
    input: {
      readonly tenantId: string;
      readonly payslipId: string;
    },
  ) => Promise<readonly PayrollRfcPaymentChange[]>;
}

// ---------------------------------------------------------------------------
// Composed services
// ---------------------------------------------------------------------------

export interface BonusAllocationInput {
  readonly rate: Decimal;
  readonly clientMinutes: bigint;
}

export interface BonusAllocation {
  readonly coefficient: Decimal;
  readonly thresholdMinutes: bigint;
  readonly thresholdReached: boolean;
  readonly bonus: Decimal;
}

export interface BonusAllocator {
  readonly allocate: (input: BonusAllocationInput) => BonusAllocation;
}

export interface VacationPayCalculationInput {
  readonly periodFrom: string;
  readonly periodTo: string;
  readonly accruals: readonly PayrollVacationAccrualInput[];
  readonly workingDays: readonly PayrollCalendarDay[];
}

export interface VacationPayResult {
  readonly lines: readonly PayslipVacationLine[];
  readonly total: Decimal;
}

export interface VacationPayService {
  readonly calculate: (
    input: VacationPayCalculationInput,
  ) => VacationPayResult;
}

export interface PayrollCalculatorInput {
  readonly employeeId: string;
  readonly periodFrom: string;
  readonly periodTo: string;
  readonly documentDate: UtcTimestamp;
  readonly rate: PayrollEmployeeRate;
  readonly participation: readonly PayrollParticipationInput[];
  readonly rfc: readonly PayrollRfcInput[];
  readonly partnership: readonly PayrollPartnershipInput[];
  readonly vacation: readonly PayrollVacationAccrualInput[];
  /** null means the rate's ФиксированнаяОплата. */
  readonly fixedPay: Decimal | null;
  /** null means the dump's Макс(...) formula. */
  readonly declaredTotal: Decimal | null;
  readonly workingDays: readonly PayrollCalendarDay[];
}

export interface PayrollCalculator {
  readonly calculate: (input: PayrollCalculatorInput) => PayslipCalculation;
}

export interface PayslipService {
  readonly calculate: (
    actor: PayrollActor,
    input: CalculatePayslipInput,
  ) => Promise<PayslipCalculation>;
  readonly upsert: (
    actor: PayrollActor,
    input: UpsertPayslipInput,
  ) => Promise<PayslipWriteResult>;
  readonly post: (
    actor: PayrollActor,
    input: PayslipVersionInput,
  ) => Promise<PayslipPostResult>;
  readonly unpost: (
    actor: PayrollActor,
    input: PayslipVersionInput,
  ) => Promise<PayslipUnpostResult>;
  readonly softDelete: (
    actor: PayrollActor,
    input: PayslipVersionInput,
  ) => Promise<PayslipWriteResult>;
  readonly get: (
    actor: PayrollActor,
    payslipId: string,
  ) => Promise<PayslipView>;
  readonly list: (
    actor: PayrollActor,
    filter?: ListPayslipsFilter,
  ) => Promise<readonly PayslipView[]>;
  readonly history: (
    actor: PayrollActor,
    payslipId: string,
  ) => Promise<readonly PayslipHistoryEntry[]>;
}

export interface PayrollCalculationDependencies {
  readonly transactions: PayrollTransactionManager;
  readonly clock: Clock;
  readonly logger: DatabaseLogger;
  readonly ids: IdGenerator;
  readonly employees: PayrollEmployeePort;
  readonly rates: PayrollRatePort;
  readonly time: PayrollTimePort;
  readonly leave: PayrollLeavePort;
  readonly calendar: PayrollCalendarPort;
  readonly ledger: PayrollLedgerPort;
  readonly rfcPayments: PayrollRfcPaymentPort;
}

export interface PayrollCalculation {
  readonly payslips: PayslipService;
  readonly calculator: PayrollCalculator;
  readonly bonusAllocator: BonusAllocator;
  readonly vacationPay: VacationPayService;
}

// ---------------------------------------------------------------------------
// Validation helpers
// ---------------------------------------------------------------------------

const MAX_ID_LENGTH = 128;
const MAX_SOURCE_LENGTH = 128;

function hasOwn(value: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(value, key);
}

function present(
  value: Readonly<Record<string, unknown>>,
  key: string,
): boolean {
  return hasOwn(value, key) && value[key] !== undefined;
}

function requirementRecord(
  value: unknown,
  field: string,
): Readonly<Record<string, unknown>> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    failInvalid(field, "must be an object.");
  }
  return value as Readonly<Record<string, unknown>>;
}

function requireText(value: unknown, field: string, max: number): string {
  if (typeof value !== "string") {
    failInvalid(field, "must be a string.");
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    failInvalid(field, "must not be empty.");
  }
  if (trimmed.length > max) {
    failInvalid(field, `must be at most ${max} characters.`);
  }
  return trimmed;
}

function requireId(value: unknown, field: string): string {
  const text = requireText(value, field, MAX_ID_LENGTH);
  if (/[\u0000-\u001f\u007f]/.test(text)) {
    failInvalid(field, "must not contain control characters.");
  }
  return text;
}

function optionalId(value: unknown, field: string): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  return requireId(value, field);
}

function requireSource(value: unknown, field: string): string {
  return requireText(value, field, MAX_SOURCE_LENGTH);
}

function optionalSource(value: unknown, field: string): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  return requireSource(value, field);
}

function requireDecimal(
  value: unknown,
  field: string,
  options: { readonly scale?: number; readonly nonnegative?: boolean } = {},
): Decimal {
  let decimal: Decimal;
  if (typeof value === "string") {
    try {
      decimal = parseDecimal(value);
    } catch {
      failInvalid(
        field,
        "must be a plain decimal string without exponents or whitespace.",
      );
    }
  } else if (
    value === null ||
    typeof value !== "object" ||
    typeof (value as Decimal).coefficient !== "bigint" ||
    !Number.isInteger((value as Decimal).scale)
  ) {
    failInvalid(field, "must be a Decimal or plain decimal string.");
  } else {
    decimal = value as Decimal;
  }
  if (options.scale !== undefined && decimal.scale > options.scale) {
    failInvalid(field, `must have at most ${options.scale} fraction digits.`);
  }
  if (
    options.nonnegative === true &&
    compareDecimal(decimal, parseDecimal("0")) < 0
  ) {
    failInvalid(field, "must not be negative.");
  }
  return decimal;
}

function requireMoney(value: unknown, field: string): Decimal {
  return requireDecimal(value, field, {
    scale: PAYROLL_MONEY_SCALE,
    nonnegative: true,
  });
}

function requireMinutes(
  value: unknown,
  field: string,
  max = PAYROLL_MAX_MINUTES,
): bigint {
  let minutes: bigint;
  if (typeof value === "bigint") {
    minutes = value;
  } else if (typeof value === "number" && Number.isInteger(value)) {
    minutes = BigInt(value);
  } else {
    failInvalid(field, "must be a whole-minute integer.");
  }
  if (minutes < 0n) {
    failInvalid(field, "must not be negative.");
  }
  if (minutes > max) {
    failInvalid(field, `must be at most ${max.toString()} minutes.`);
  }
  return minutes;
}

function optionalMinutes(value: unknown, field: string): bigint | null {
  if (value === null || value === undefined) {
    return null;
  }
  return requireMinutes(value, field);
}

function requireBoolean(value: unknown, field: string): boolean {
  if (typeof value !== "boolean") {
    failInvalid(field, "must be a boolean.");
  }
  return value;
}

function requireExpectedVersion(value: unknown): bigint {
  if (typeof value === "bigint") {
    if (value < 0n) {
      failInvalid("expectedVersion", "must be a non-negative integer.");
    }
    return value;
  }
  if (typeof value === "number") {
    if (!Number.isInteger(value) || value < 0) {
      failInvalid("expectedVersion", "must be a non-negative integer.");
    }
    return BigInt(value);
  }
  failInvalid("expectedVersion", "must be a non-negative integer.");
}

function optionalExpectedVersion(value: unknown): bigint | null {
  if (value === null || value === undefined) {
    return null;
  }
  return requireExpectedVersion(value);
}

function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

function daysInMonth(year: number, month: number): number {
  if (month === 2) {
    return isLeapYear(year) ? 29 : 28;
  }
  if (month === 4 || month === 6 || month === 9 || month === 11) {
    return 30;
  }
  return 31;
}

function requireIsoDate(value: unknown, field: string): string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    failInvalid(field, "must be an ISO date (YYYY-MM-DD).");
  }
  const year = Number(value.slice(0, 4));
  const month = Number(value.slice(5, 7));
  const day = Number(value.slice(8, 10));
  if (month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) {
    failInvalid(field, "must be a real calendar date.");
  }
  return value;
}

function epochDayOf(date: string): number {
  return Math.floor(
    Date.UTC(
      Number(date.slice(0, 4)),
      Number(date.slice(5, 7)) - 1,
      Number(date.slice(8, 10)),
    ) / 86_400_000,
  );
}

function daysBetween(from: string, to: string): number {
  return epochDayOf(to) - epochDayOf(from);
}

function addDays(date: string, days: number): string {
  const shifted = epochDayOf(date) + days;
  const value = new Date(shifted * 86_400_000).toISOString().slice(0, 10);
  return value;
}

function requirePeriod(
  from: unknown,
  to: unknown,
): { readonly from: string; readonly to: string } {
  const periodFrom = requireIsoDate(from, "periodFrom");
  const periodTo = requireIsoDate(to, "periodTo");
  if (periodFrom > periodTo) {
    failInvalid("periodTo", "must not be earlier than periodFrom.");
  }
  return Object.freeze({ from: periodFrom, to: periodTo });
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
    // Logging must never break a committed domain operation.
  }
}

// ---------------------------------------------------------------------------
// Exact-decimal arithmetic helpers
// ---------------------------------------------------------------------------

/** Round half away from zero by a positive integer divisor with one explicit scale. */
function divideToScale(
  value: Decimal,
  divisor: bigint,
  scale: number,
): Decimal {
  if (divisor <= 0n) {
    failInvalid("divisor", "must be a positive integer.");
  }
  const negative = value.coefficient < 0n;
  const absolute = negative ? -value.coefficient : value.coefficient;
  const numerator = absolute * 10n ** BigInt(scale);
  const denominator = 10n ** BigInt(value.scale) * divisor;
  let quotient = numerator / denominator;
  const remainder = numerator % denominator;
  if (remainder * 2n >= denominator) {
    quotient += 1n;
  }
  return decimalFromParts(negative ? -quotient : quotient, scale);
}

function roundMoney(value: Decimal): Decimal {
  return divideToScale(value, 1n, PAYROLL_MONEY_SCALE);
}

function zeroMoney(): Decimal {
  return parseDecimal("0.00");
}

function sumMoney(values: readonly Decimal[]): Decimal {
  let total = zeroMoney();
  for (const value of values) {
    total = addDecimal(total, value);
  }
  return total;
}

function amountTimesMinutes(rate: Decimal, minutes: bigint): Decimal {
  return divideToScale(
    decimalFromParts(rate.coefficient * minutes, rate.scale),
    BigInt(MINUTES_PER_HOUR),
    PAYROLL_MONEY_SCALE,
  );
}

// ---------------------------------------------------------------------------
// Authority helpers
// ---------------------------------------------------------------------------

function requireActor(value: unknown): PayrollActor {
  const record = requirementRecord(value, "actor");
  const id = requireId(record["id"], "actor.id");
  const kind = record["kind"];
  if (kind !== "internal" && kind !== "client") {
    failInvalid("actor.kind", "must be internal or client.");
  }
  const employerId = requireId(record["employerId"], "actor.employerId");
  const employeeId = optionalId(record["employeeId"], "actor.employeeId");
  const rawRoles = record["roles"];
  if (!Array.isArray(rawRoles)) {
    failInvalid("actor.roles", "must be an array.");
  }
  const roles: string[] = [];
  for (const role of rawRoles) {
    roles.push(requireText(role, "actor.roles", 64));
  }
  const rawPermissions = record["permissions"];
  if (!Array.isArray(rawPermissions)) {
    failInvalid("actor.permissions", "must be an array.");
  }
  const permissions: string[] = [];
  for (const permission of rawPermissions) {
    if (
      typeof permission !== "string" ||
      !PAYROLL_PERMISSION_SET.has(permission)
    ) {
      failPolicy(
        "actor.permissions contains a permission outside the canonical identity set.",
        "actor.permissions",
        "permission-vocabulary",
      );
    }
    permissions.push(permission);
  }
  return Object.freeze({
    id,
    kind,
    employerId,
    employeeId,
    roles: Object.freeze(roles),
    permissions: Object.freeze(permissions),
  });
}

function actorHasPermission(
  actor: PayrollActor,
  permission: PayrollPermission,
): boolean {
  if (actor.permissions.includes(permission)) {
    return true;
  }
  return actor.roles.some(
    (role) => ROLE_PERMISSIONS[role]?.includes(permission) === true,
  );
}

function requirePermission(
  actor: PayrollActor,
  permission: PayrollPermission,
): void {
  if (!actorHasPermission(actor, permission)) {
    failPolicy(
      `The ${permission} permission is required.`,
      "permission",
      permission,
    );
  }
}

function requireInternalActor(actor: PayrollActor): string {
  if (actor.kind !== "internal") {
    failPolicy(
      "Payroll data is internal-only; a client actor is never authorized.",
      "actor.kind",
      "actor-kind",
    );
  }
  return actor.employerId;
}

function toLedgerActor(actor: PayrollActor): LedgerActor {
  return Object.freeze({
    id: actor.id,
    employerId: actor.employerId,
    kind: "internal" as const,
    roles: actor.roles,
    permissions: Object.freeze(
      actor.permissions.map((permission) => permission as LedgerPermission),
    ),
  });
}

// ---------------------------------------------------------------------------
// Bonus allocator (dump coefficient threshold)
// ---------------------------------------------------------------------------

// START_CONTRACT: createBonusAllocator
// INPUTS: Injected safe logger.
// OUTPUTS: BonusAllocator applying the active posting rule (> 70 responsible client hours -> 1/2,
//          otherwise 1/4) and one explicit 2-digit bonus rounding point.
// ERRORS: PAYROLLCALCULATION_INVALID_INPUT for malformed rate/clientMinutes input.
// END_CONTRACT: createBonusAllocator
function createBonusAllocator(logger: DatabaseLogger): BonusAllocator {
  const allocate = (input: BonusAllocationInput): BonusAllocation => {
    // START_BLOCK_CALCULATE_BONUS
    const record = requirementRecord(input, "bonusAllocation");
    const rate = requireDecimal(record["rate"], "rate", {
      scale: 2,
      nonnegative: true,
    });
    const clientMinutes = requireMinutes(
      record["clientMinutes"],
      "clientMinutes",
      1_000_000n,
    );
    const thresholdReached = clientMinutes > BONUS_THRESHOLD_MINUTES;
    const coefficient = thresholdReached
      ? BONUS_COEFFICIENT_HIGH
      : BONUS_COEFFICIENT_LOW;
    const divisor = thresholdReached ? 120n : 240n;
    const bonus = divideToScale(
      decimalFromParts(rate.coefficient * clientMinutes, rate.scale),
      divisor,
      PAYROLL_MONEY_SCALE,
    );
    logSafely(
      logger,
      "info",
      `${PAYROLL_LOG_MARKERS.calculateBonus} Bonus coefficient resolved.`,
    );
    // END_BLOCK_CALCULATE_BONUS
    return Object.freeze({
      coefficient,
      thresholdMinutes: BONUS_THRESHOLD_MINUTES,
      thresholdReached,
      bonus,
    });
  };
  return Object.freeze({ allocate });
}

// ---------------------------------------------------------------------------
// Vacation pay service (dump СуммаОтпускные formula)
// ---------------------------------------------------------------------------

function requireVacationAccruals(
  value: unknown,
): readonly PayrollVacationAccrualInput[] {
  if (!Array.isArray(value)) {
    failInvalid("vacation", "must be an array.");
  }
  const accruals: PayrollVacationAccrualInput[] = [];
  for (const raw of value) {
    const record = requirementRecord(raw, "vacation[]");
    const startDate = requireIsoDate(record["startDate"], "vacation[].startDate");
    const endDate = requireIsoDate(record["endDate"], "vacation[].endDate");
    if (startDate > endDate) {
      failInvalid("vacation[].endDate", "must not be earlier than startDate.");
    }
    accruals.push(
      Object.freeze({
        leaveSheetId: requireId(
          record["leaveSheetId"],
          "vacation[].leaveSheetId",
        ),
        startDate,
        endDate,
        payableAmount: requireDecimal(
          record["payableAmount"],
          "vacation[].payableAmount",
          { scale: PAYROLL_MONEY_SCALE },
        ),
      }),
    );
  }
  return Object.freeze(accruals);
}

// START_CONTRACT: createVacationPayService
// INPUTS: Injected safe logger and id generator.
// OUTPUTS: VacationPayService implementing the dump СуммаОтпускные overlap-day formula with one
//          2-digit rounding point per leave sheet; working days are an informational derivation.
// ERRORS: PAYROLLCALCULATION_INVALID_INPUT for malformed periods, dates or money values.
// END_CONTRACT: createVacationPayService
function createVacationPayService(
  logger: DatabaseLogger,
  ids: IdGenerator,
): VacationPayService {
  const calculate = (
    input: VacationPayCalculationInput,
  ): VacationPayResult => {
    // START_BLOCK_CALCULATE_VACATION
    const record = requirementRecord(input, "vacationPay");
    const periodFrom = requireIsoDate(record["periodFrom"], "periodFrom");
    const periodTo = requireIsoDate(record["periodTo"], "periodTo");
    if (periodFrom > periodTo) {
      failInvalid("periodTo", "must not be earlier than periodFrom.");
    }
    const accruals = requireVacationAccruals(record["accruals"]);
    const rawDays = record["workingDays"];
    if (!Array.isArray(rawDays)) {
      failInvalid("workingDays", "must be an array.");
    }
    const workingDayByDate = new Map<string, boolean>();
    for (const raw of rawDays) {
      const day = requirementRecord(raw, "workingDays[]");
      const date = requireIsoDate(day["date"], "workingDays[].date");
      workingDayByDate.set(
        date,
        requireBoolean(day["workingDay"], "workingDays[].workingDay"),
      );
    }

    const lines: PayslipVacationLine[] = [];
    for (const accrual of accruals) {
      const overlapStart =
        accrual.startDate < periodFrom ? periodFrom : accrual.startDate;
      const overlapEnd =
        accrual.endDate > periodTo ? periodTo : accrual.endDate;
      if (overlapStart > overlapEnd) {
        continue;
      }
      const overlapDays = daysBetween(overlapStart, overlapEnd) + 1;
      const totalDays = daysBetween(accrual.startDate, accrual.endDate) + 1;
      if (overlapDays <= 0 || totalDays <= 0) {
        continue;
      }
      let workingDays = 0;
      for (let offset = 0; offset < overlapDays; offset += 1) {
        const date = addDays(overlapStart, offset);
        if (workingDayByDate.get(date) === true) {
          workingDays += 1;
        }
      }
      const amount = divideToScale(
        decimalFromParts(
          accrual.payableAmount.coefficient * BigInt(overlapDays),
          accrual.payableAmount.scale,
        ),
        BigInt(totalDays),
        PAYROLL_MONEY_SCALE,
      );
      lines.push(
        Object.freeze({
          id: ids(),
          leaveSheetId: accrual.leaveSheetId,
          startDate: accrual.startDate,
          endDate: accrual.endDate,
          payableAmount: accrual.payableAmount,
          overlapDays,
          totalDays,
          workingDays,
          amount,
        }),
      );
    }
    lines.sort((left, right) =>
      left.leaveSheetId < right.leaveSheetId ? -1 : 1,
    );
    const total = sumMoney(lines.map((line) => line.amount));
    logSafely(
      logger,
      "info",
      `${PAYROLL_LOG_MARKERS.calculateVacation} Vacation pay lines resolved.`,
    );
    // END_BLOCK_CALCULATE_VACATION
    return Object.freeze({ lines: Object.freeze(lines), total });
  };
  return Object.freeze({ calculate });
}

// ---------------------------------------------------------------------------
// Participation / RFC / partnership normalization
// ---------------------------------------------------------------------------

function requireParticipationType(value: unknown, field: string): ParticipationType {
  if (typeof value !== "string" || !PARTICIPATION_TYPE_SET.has(value)) {
    failInvalid(
      field,
      "must be a canonical ТипыУчастияВЗадаче value (Ответственный, Исполнитель, Автор, Куратор).",
    );
  }
  return value as ParticipationType;
}

function requireParticipationInputs(
  value: unknown,
): readonly PayrollParticipationInput[] {
  if (!Array.isArray(value)) {
    failInvalid("participation", "must be an array.");
  }
  const rows: PayrollParticipationInput[] = [];
  for (const raw of value) {
    const record = requirementRecord(raw, "participation[]");
    rows.push(
      Object.freeze({
        taskId: requireId(record["taskId"], "participation[].taskId"),
        projectId: optionalId(record["projectId"], "participation[].projectId"),
        clientId: optionalId(record["clientId"], "participation[].clientId"),
        type: requireParticipationType(
          record["type"],
          "participation[].type",
        ),
        minutes: requireMinutes(record["minutes"], "participation[].minutes"),
        clientMinutes: requireMinutes(
          record["clientMinutes"],
          "participation[].clientMinutes",
        ),
        acceptedMinutes: optionalMinutes(
          record["acceptedMinutes"],
          "participation[].acceptedMinutes",
        ),
      }),
    );
  }
  return Object.freeze(rows);
}

function requireRfcInputs(value: unknown): readonly PayrollRfcInput[] {
  if (!Array.isArray(value)) {
    failInvalid("rfc", "must be an array.");
  }
  const rows: PayrollRfcInput[] = [];
  for (const raw of value) {
    const record = requirementRecord(raw, "rfc[]");
    rows.push(
      Object.freeze({
        rfcId: requireId(record["rfcId"], "rfc[].rfcId"),
        clientId: optionalId(record["clientId"], "rfc[].clientId"),
        minutes: requireMinutes(record["minutes"], "rfc[].minutes"),
      }),
    );
  }
  return Object.freeze(rows);
}

function requirePartnershipInputs(
  value: unknown,
): readonly PayrollPartnershipInput[] {
  if (!Array.isArray(value)) {
    failInvalid("partnership", "must be an array.");
  }
  const rows: PayrollPartnershipInput[] = [];
  for (const raw of value) {
    const record = requirementRecord(raw, "partnership[]");
    rows.push(
      Object.freeze({
        counterpartyId: requireId(
          record["counterpartyId"],
          "partnership[].counterpartyId",
        ),
        hours: requireDecimal(record["hours"], "partnership[].hours", {
          scale: 4,
          nonnegative: true,
        }),
        amount: requireDecimal(record["amount"], "partnership[].amount", {
          scale: PAYROLL_MONEY_SCALE,
          nonnegative: true,
        }),
      }),
    );
  }
  return Object.freeze(rows);
}

interface GroupedParticipation {
  readonly taskId: string;
  readonly projectId: string | null;
  readonly clientId: string | null;
  readonly type: ParticipationType;
  readonly minutes: bigint;
  readonly clientMinutes: bigint;
  readonly acceptedMinutes: bigint | null;
}

/**
 * Source query groups by Задача, Сотрудник and ТипУчастия (ObjectModule.bsl:233-249).
 * Interleaved rows of the same task/type are therefore one canonical line.
 */
function groupParticipation(
  rows: readonly PayrollParticipationInput[],
): readonly GroupedParticipation[] {
  const groups = new Map<string, GroupedParticipation>();
  for (const row of rows) {
    const key = `${row.type}\u0000${row.taskId}`;
    const existing = groups.get(key);
    if (existing === undefined) {
      groups.set(
        key,
        Object.freeze({
          taskId: row.taskId,
          projectId: row.projectId,
          clientId: row.clientId,
          type: row.type,
          minutes: row.minutes,
          clientMinutes: row.clientMinutes,
          acceptedMinutes: row.acceptedMinutes,
        }),
      );
      continue;
    }
    const accepted =
      existing.acceptedMinutes === null && row.acceptedMinutes === null
        ? null
        : (existing.acceptedMinutes ?? 0n) + (row.acceptedMinutes ?? 0n);
    groups.set(
      key,
      Object.freeze({
        taskId: existing.taskId,
        projectId: existing.projectId ?? row.projectId,
        clientId: existing.clientId ?? row.clientId,
        type: existing.type,
        minutes: existing.minutes + row.minutes,
        clientMinutes: existing.clientMinutes + row.clientMinutes,
        acceptedMinutes: accepted,
      }),
    );
  }
  const typeOrder = new Map<ParticipationType, number>(
    PARTICIPATION_TYPES.map((type, index) => [type, index]),
  );
  return Object.freeze(
    [...groups.values()].sort((left, right) => {
      const typeDelta =
        (typeOrder.get(left.type) ?? 0) - (typeOrder.get(right.type) ?? 0);
      if (typeDelta !== 0) {
        return typeDelta;
      }
      return left.taskId < right.taskId ? -1 : left.taskId > right.taskId ? 1 : 0;
    }),
  );
}

// ---------------------------------------------------------------------------
// Payroll calculator
// ---------------------------------------------------------------------------

interface CalculatorRuntime {
  readonly logger: DatabaseLogger;
  readonly ids: IdGenerator;
  readonly bonusAllocator: BonusAllocator;
  readonly vacationPay: VacationPayService;
}

function requireCalculatorInput(
  value: unknown,
): PayrollCalculatorInput {
  const record = requirementRecord(value, "calculation");
  const employeeId = requireId(record["employeeId"], "employeeId");
  const period = requirePeriod(record["periodFrom"], record["periodTo"]);
  const documentDate = toUtcTimestamp(record["documentDate"]);
  const rateRecord = requirementRecord(record["rate"], "rate");
  const rate: PayrollEmployeeRate = Object.freeze({
    employeeId,
    effectiveDate: requireIsoDate(rateRecord["effectiveDate"], "rate.effectiveDate"),
    executorRate: roundMoney(
      requireDecimal(rateRecord["executorRate"], "rate.executorRate", {
        scale: 2,
        nonnegative: true,
      }),
    ),
    responsibleRate: roundMoney(
      requireDecimal(rateRecord["responsibleRate"], "rate.responsibleRate", {
        scale: 2,
        nonnegative: true,
      }),
    ),
    traineeRate: roundMoney(
      requireDecimal(rateRecord["traineeRate"], "rate.traineeRate", {
        scale: 2,
      }),
    ),
    fixedPay: roundMoney(
      requireDecimal(rateRecord["fixedPay"], "rate.fixedPay", {
        scale: 2,
        nonnegative: true,
      }),
    ),
    rfcRate: roundMoney(
      requireDecimal(rateRecord["rfcRate"], "rate.rfcRate", {
        scale: 2,
      }),
    ),
  });
  if (rate.employeeId !== employeeId) {
    failInvalid("rate.employeeId", "must match the payslip employee.");
  }
  const fixedPay =
    record["fixedPay"] === null || record["fixedPay"] === undefined
      ? null
      : roundMoney(requireMoney(record["fixedPay"], "fixedPay"));
  const declaredTotal =
    record["declaredTotal"] === null || record["declaredTotal"] === undefined
      ? null
      : roundMoney(requireMoney(record["declaredTotal"], "declaredTotal"));
  const rawDays = record["workingDays"];
  if (!Array.isArray(rawDays)) {
    failInvalid("workingDays", "must be an array.");
  }
  const workingDays: PayrollCalendarDay[] = [];
  for (const raw of rawDays) {
    const day = requirementRecord(raw, "workingDays[]");
    workingDays.push(
      Object.freeze({
        date: requireIsoDate(day["date"], "workingDays[].date"),
        workingDay: requireBoolean(day["workingDay"], "workingDays[].workingDay"),
        dayType: optionalSource(day["dayType"], "workingDays[].dayType"),
      }),
    );
  }
  return Object.freeze({
    employeeId,
    periodFrom: period.from,
    periodTo: period.to,
    documentDate,
    rate,
    participation: requireParticipationInputs(record["participation"]),
    rfc: requireRfcInputs(record["rfc"]),
    partnership: requirePartnershipInputs(record["partnership"]),
    vacation: requireVacationAccruals(record["vacation"]),
    fixedPay,
    declaredTotal,
    workingDays: Object.freeze(workingDays),
  });
}

// START_CONTRACT: createPayrollCalculator
// INPUTS: Injected logger, id generator, BonusAllocator and VacationPayService.
// OUTPUTS: PayrollCalculator producing exact four-role lines, seven header component totals,
//          separate vacation pay and a first-line reconciliation correction.
// ERRORS: PAYROLLCALCULATION_INVALID_INPUT for malformed inputs, periods, minutes or money.
// END_CONTRACT: createPayrollCalculator
function createPayrollCalculator(runtime: CalculatorRuntime): PayrollCalculator {
  const calculate = (rawInput: PayrollCalculatorInput): PayslipCalculation => {
    // START_BLOCK_VALIDATE_CALCULATION
    logSafely(
      runtime.logger,
      "info",
      `${PAYROLL_LOG_MARKERS.validateCalculation} Calculation input validated.`,
    );
    const input = requireCalculatorInput(rawInput);
    // END_BLOCK_VALIDATE_CALCULATION
    // START_BLOCK_CALCULATE_PARTICIPATION
    const rate = input.rate;
    const fixedPay = roundMoney(input.fixedPay ?? rate.fixedPay);
    const grouped = groupParticipation(input.participation);
    const totalMinutes = grouped.reduce(
      (total, group) => total + group.minutes,
      0n,
    );
    const bonusClientMinutes = grouped.reduce(
      (total, group) =>
        group.type === "Ответственный"
          ? total + group.clientMinutes
          : total,
      0n,
    );
    const bonusAllocation = runtime.bonusAllocator.allocate({
      rate: rate.responsibleRate,
      clientMinutes: bonusClientMinutes,
    });

    const draftLines: PayslipParticipationLine[] = [];
    const baseNumerators = new Map<ParticipationType, bigint>();
    let bonusNumerator = 0n;
    for (const group of grouped) {
      const rateField = PARTICIPATION_RATE_FIELD[group.type];
      const lineRate = rate[rateField];
      const baseAmount = amountTimesMinutes(lineRate, group.minutes);
      const bonusAmount =
        group.type === "Ответственный"
          ? divideToScale(
              decimalFromParts(
                rate.responsibleRate.coefficient * group.clientMinutes,
                rate.responsibleRate.scale,
              ),
              bonusAllocation.thresholdReached ? 120n : 240n,
              PAYROLL_MONEY_SCALE,
            )
          : zeroMoney();
      const fixedAllocation =
        totalMinutes === 0n
          ? zeroMoney()
          : divideToScale(
              decimalFromParts(
                fixedPay.coefficient * group.minutes,
                fixedPay.scale,
              ),
              totalMinutes,
              PAYROLL_MONEY_SCALE,
            );
      baseNumerators.set(
        group.type,
        (baseNumerators.get(group.type) ?? 0n) + lineRate.coefficient * group.minutes,
      );
      if (group.type === "Ответственный") {
        bonusNumerator +=
          rate.responsibleRate.coefficient * group.clientMinutes;
      }
      draftLines.push(
        Object.freeze({
          id: runtime.ids(),
          taskId: group.taskId,
          projectId: group.projectId,
          clientId: group.clientId,
          type: group.type,
          minutes: group.minutes,
          clientMinutes: group.clientMinutes,
          acceptedMinutes: group.acceptedMinutes,
          rateField,
          rate: lineRate,
          baseAmount,
          bonusAmount,
          fixedAllocation,
          amount: addDecimal(addDecimal(baseAmount, bonusAmount), fixedAllocation),
        }),
      );
    }
    logSafely(
      runtime.logger,
      "info",
      `${PAYROLL_LOG_MARKERS.calculateParticipation} Participation lines calculated.`,
    );
    // END_BLOCK_CALCULATE_PARTICIPATION
    // START_BLOCK_ALLOCATE_FIXED
    logSafely(
      runtime.logger,
      "info",
      `${PAYROLL_LOG_MARKERS.allocateFixed} Fixed amount allocated.`,
    );
    // END_BLOCK_ALLOCATE_FIXED

    const rfcLines: PayslipRfcLine[] = input.rfc.map((row) =>
      Object.freeze({
        id: runtime.ids(),
        rfcId: row.rfcId,
        clientId: row.clientId,
        minutes: row.minutes,
        rate: rate.rfcRate,
        amount: amountTimesMinutes(rate.rfcRate, row.minutes),
      }),
    );
    rfcLines.sort((left, right) => (left.rfcId < right.rfcId ? -1 : 1));

    const partnershipLines: PayslipPartnershipLine[] = input.partnership.map(
      (row) =>
        Object.freeze({
          id: runtime.ids(),
          counterpartyId: row.counterpartyId,
          hours: row.hours,
          amount: roundMoney(row.amount),
        }),
    );
    partnershipLines.sort((left, right) =>
      left.counterpartyId < right.counterpartyId ? -1 : 1,
    );

    const vacation = runtime.vacationPay.calculate({
      periodFrom: input.periodFrom,
      periodTo: input.periodTo,
      accruals: input.vacation,
      workingDays: input.workingDays,
    });

    // Header components use one rounding point per document field, like the form;
    // per-line amounts are rounded once each and the correction reconciles them.
    const componentTotal = (type: ParticipationType): Decimal =>
      divideToScale(
        decimalFromParts(baseNumerators.get(type) ?? 0n, PAYROLL_MONEY_SCALE),
        BigInt(MINUTES_PER_HOUR),
        PAYROLL_MONEY_SCALE,
      );
    const responsible = componentTotal("Ответственный");
    const executor = componentTotal("Исполнитель");
    const author = componentTotal("Автор");
    const curator = componentTotal("Куратор");
    const bonus = divideToScale(
      decimalFromParts(bonusNumerator, PAYROLL_MONEY_SCALE),
      bonusAllocation.thresholdReached ? 120n : 240n,
      PAYROLL_MONEY_SCALE,
    );
    const rfcTotal = sumMoney(rfcLines.map((line) => line.amount));
    const partnershipTotal = sumMoney(
      partnershipLines.map((line) => line.amount),
    );
    const participationBase = addDecimal(
      addDecimal(responsible, executor),
      addDecimal(author, curator),
    );
    const nonFixedTotal = addDecimal(
      addDecimal(addDecimal(participationBase, bonus), rfcTotal),
      partnershipTotal,
    );
    const computedDeclared =
      compareDecimal(nonFixedTotal, fixedPay) >= 0 ? nonFixedTotal : fixedPay;
    const declaredTotal = input.declaredTotal ?? computedDeclared;
    // START_BLOCK_RECONCILE_TOTAL
    const preCorrectionTotal = addDecimal(
      addDecimal(
        sumMoney(draftLines.map((line) => line.amount)),
        rfcTotal,
      ),
      partnershipTotal,
    );
    let correction = subtractDecimal(declaredTotal, preCorrectionTotal);
    correction = roundMoney(correction);
    if (draftLines.length === 0 && correction.coefficient !== 0n) {
      failInvalid(
        "declaredTotal",
        "must equal the line total when the payslip has no participation lines.",
      );
    }
    let correctedLines: readonly PayslipParticipationLine[] = draftLines;
    let appliedToLineId: string | null = null;
    if (correction.coefficient !== 0n) {
      const [first, ...rest] = draftLines;
      if (first === undefined) {
        failInvalid(
          "declaredTotal",
          "must equal the line total when the payslip has no participation lines.",
        );
      }
      const correctedFixed = addDecimal(first.fixedAllocation, correction);
      const correctedAmount = addDecimal(first.amount, correction);
      const correctedFirst: PayslipParticipationLine = Object.freeze({
        ...first,
        fixedAllocation: correctedFixed,
        amount: correctedAmount,
      });
      correctedLines = Object.freeze([correctedFirst, ...rest]);
      appliedToLineId = first.id;
    }
    const fixedAllocation = sumMoney(
      correctedLines.map((line) => line.fixedAllocation),
    );
    const lineTotal = addDecimal(
      addDecimal(
        sumMoney(correctedLines.map((line) => line.amount)),
        rfcTotal,
      ),
      partnershipTotal,
    );
    logSafely(
      runtime.logger,
      "info",
      `${PAYROLL_LOG_MARKERS.reconcileTotal} Payslip total reconciled.`,
    );
    // END_BLOCK_RECONCILE_TOTAL
    return Object.freeze({
      employeeId: input.employeeId,
      periodFrom: input.periodFrom,
      periodTo: input.periodTo,
      documentDate: input.documentDate,
      rate,
      fixedPay,
      bonusCoefficient: bonusAllocation.coefficient,
      bonusClientMinutes,
      lines: Object.freeze(correctedLines),
      rfcLines: Object.freeze(rfcLines),
      partnershipLines: Object.freeze(partnershipLines),
      vacationLines: vacation.lines,
      totals: Object.freeze({
        amount: declaredTotal,
        responsible,
        executor,
        author,
        curator,
        bonus,
        fixed: fixedPay,
        rfc: rfcTotal,
        partnership: partnershipTotal,
        vacationPay: vacation.total,
        fixedAllocation,
        lineTotal,
      }),
      roundingCorrection: Object.freeze({
        amount: correction,
        appliedToLineId,
      }),
    });
  };
  return Object.freeze({ calculate });
}

// ---------------------------------------------------------------------------
// Payslip aggregate helpers
// ---------------------------------------------------------------------------

function freezeRate(rate: PayrollEmployeeRate): PayrollEmployeeRate {
  return Object.freeze({
    employeeId: rate.employeeId,
    effectiveDate: rate.effectiveDate,
    executorRate: rate.executorRate,
    responsibleRate: rate.responsibleRate,
    traineeRate: rate.traineeRate,
    fixedPay: rate.fixedPay,
    rfcRate: rate.rfcRate,
  });
}

function decimalText(value: Decimal): string {
  return formatDecimal(value);
}

function minuteText(value: bigint): string {
  return value.toString();
}

function projectParticipationLine(
  line: PayslipParticipationLine,
): PayslipParticipationLineView {
  return Object.freeze({
    id: line.id,
    taskId: line.taskId,
    projectId: line.projectId,
    clientId: line.clientId,
    type: line.type,
    minutes: minuteText(line.minutes),
    clientMinutes: minuteText(line.clientMinutes),
    acceptedMinutes:
      line.acceptedMinutes === null ? null : minuteText(line.acceptedMinutes),
    rateField: line.rateField,
    rate: decimalText(line.rate),
    baseAmount: decimalText(line.baseAmount),
    bonusAmount: decimalText(line.bonusAmount),
    fixedAllocation: decimalText(line.fixedAllocation),
    amount: decimalText(line.amount),
  });
}

// START_CONTRACT: projectPayslipView
// INPUTS: Internal payslip aggregate.
// OUTPUTS: Frozen internal-only view with exact decimals rendered as plain strings.
// ERRORS: None; the aggregate is already validated.
// END_CONTRACT: projectPayslipView
export function projectPayslipView(payslip: Payslip): PayslipView {
  return Object.freeze({
    id: payslip.id,
    version: payslip.version.toString(),
    employeeId: payslip.employeeId,
    periodFrom: payslip.periodFrom,
    periodTo: payslip.periodTo,
    documentDate: payslip.documentDate,
    status: payslip.status,
    posted: payslip.posted,
    postedAt: payslip.postedAt,
    sourceKey: payslip.sourceKey,
    sourceCode: payslip.sourceCode,
    sourceUuid: payslip.sourceUuid,
    rate: Object.freeze({
      executorRate: decimalText(payslip.rate.executorRate),
      responsibleRate: decimalText(payslip.rate.responsibleRate),
      traineeRate: decimalText(payslip.rate.traineeRate),
      fixedPay: decimalText(payslip.rate.fixedPay),
      rfcRate: decimalText(payslip.rate.rfcRate),
    }),
    fixedPay: decimalText(payslip.fixedPay),
    bonusCoefficient: decimalText(payslip.bonusCoefficient),
    bonusClientMinutes: minuteText(payslip.bonusClientMinutes),
    lines: Object.freeze(payslip.lines.map(projectParticipationLine)),
    rfcLines: Object.freeze(
      payslip.rfcLines.map((line) =>
        Object.freeze({
          id: line.id,
          rfcId: line.rfcId,
          clientId: line.clientId,
          minutes: minuteText(line.minutes),
          rate: decimalText(line.rate),
          amount: decimalText(line.amount),
        }),
      ),
    ),
    partnershipLines: Object.freeze(
      payslip.partnershipLines.map((line) =>
        Object.freeze({
          id: line.id,
          counterpartyId: line.counterpartyId,
          hours: decimalText(line.hours),
          amount: decimalText(line.amount),
        }),
      ),
    ),
    vacationLines: Object.freeze(
      payslip.vacationLines.map((line) =>
        Object.freeze({
          id: line.id,
          leaveSheetId: line.leaveSheetId,
          startDate: line.startDate,
          endDate: line.endDate,
          payableAmount: decimalText(line.payableAmount),
          overlapDays: line.overlapDays,
          totalDays: line.totalDays,
          workingDays: line.workingDays,
          amount: decimalText(line.amount),
        }),
      ),
    ),
    totals: Object.freeze({
      amount: decimalText(payslip.totals.amount),
      responsible: decimalText(payslip.totals.responsible),
      executor: decimalText(payslip.totals.executor),
      author: decimalText(payslip.totals.author),
      curator: decimalText(payslip.totals.curator),
      bonus: decimalText(payslip.totals.bonus),
      fixed: decimalText(payslip.totals.fixed),
      rfc: decimalText(payslip.totals.rfc),
      partnership: decimalText(payslip.totals.partnership),
      vacationPay: decimalText(payslip.totals.vacationPay),
      fixedAllocation: decimalText(payslip.totals.fixedAllocation),
      lineTotal: decimalText(payslip.totals.lineTotal),
    }),
    roundingCorrection: Object.freeze({
      amount: decimalText(payslip.roundingCorrection.amount),
      appliedToLineId: payslip.roundingCorrection.appliedToLineId,
    }),
    isDeleted: payslip.isDeleted,
    deletedAt: payslip.deletedAt,
    createdAt: payslip.createdAt,
    updatedAt: payslip.updatedAt,
  });
}

/**
 * Stable content fingerprint for idempotent upsert. It excludes ids, versions
 * and timestamps that a retry legitimately regenerates.
 */
function fingerprintOf(payslip: Payslip): string {
  return JSON.stringify({
    employeeId: payslip.employeeId,
    periodFrom: payslip.periodFrom,
    periodTo: payslip.periodTo,
    documentDate: payslip.documentDate,
    status: payslip.status,
    posted: payslip.posted,
    sourceKey: payslip.sourceKey,
    sourceCode: payslip.sourceCode,
    sourceUuid: payslip.sourceUuid,
    fixedPay: decimalText(payslip.fixedPay),
    bonusCoefficient: decimalText(payslip.bonusCoefficient),
    bonusClientMinutes: minuteText(payslip.bonusClientMinutes),
    rate: {
      effectiveDate: payslip.rate.effectiveDate,
      executorRate: decimalText(payslip.rate.executorRate),
      responsibleRate: decimalText(payslip.rate.responsibleRate),
      traineeRate: decimalText(payslip.rate.traineeRate),
      fixedPay: decimalText(payslip.rate.fixedPay),
      rfcRate: decimalText(payslip.rate.rfcRate),
    },
    lines: payslip.lines.map((line) => ({
      taskId: line.taskId,
      projectId: line.projectId,
      clientId: line.clientId,
      type: line.type,
      minutes: minuteText(line.minutes),
      clientMinutes: minuteText(line.clientMinutes),
      acceptedMinutes:
        line.acceptedMinutes === null ? null : minuteText(line.acceptedMinutes),
      rateField: line.rateField,
      rate: decimalText(line.rate),
      baseAmount: decimalText(line.baseAmount),
      bonusAmount: decimalText(line.bonusAmount),
      fixedAllocation: decimalText(line.fixedAllocation),
      amount: decimalText(line.amount),
    })),
    rfcLines: payslip.rfcLines.map((line) => ({
      rfcId: line.rfcId,
      clientId: line.clientId,
      minutes: minuteText(line.minutes),
      rate: decimalText(line.rate),
      amount: decimalText(line.amount),
    })),
    partnershipLines: payslip.partnershipLines.map((line) => ({
      counterpartyId: line.counterpartyId,
      hours: decimalText(line.hours),
      amount: decimalText(line.amount),
    })),
    vacationLines: payslip.vacationLines.map((line) => ({
      leaveSheetId: line.leaveSheetId,
      startDate: line.startDate,
      endDate: line.endDate,
      payableAmount: decimalText(line.payableAmount),
      overlapDays: line.overlapDays,
      totalDays: line.totalDays,
      workingDays: line.workingDays,
      amount: decimalText(line.amount),
    })),
    totals: {
      amount: decimalText(payslip.totals.amount),
      responsible: decimalText(payslip.totals.responsible),
      executor: decimalText(payslip.totals.executor),
      author: decimalText(payslip.totals.author),
      curator: decimalText(payslip.totals.curator),
      bonus: decimalText(payslip.totals.bonus),
      fixed: decimalText(payslip.totals.fixed),
      rfc: decimalText(payslip.totals.rfc),
      partnership: decimalText(payslip.totals.partnership),
      vacationPay: decimalText(payslip.totals.vacationPay),
      fixedAllocation: decimalText(payslip.totals.fixedAllocation),
      lineTotal: decimalText(payslip.totals.lineTotal),
    },
    correction: {
      amount: decimalText(payslip.roundingCorrection.amount),
      appliedToLineId: payslip.roundingCorrection.appliedToLineId,
    },
  });
}

// ---------------------------------------------------------------------------
// Payslip service
// ---------------------------------------------------------------------------

interface PayrollRuntime {
  readonly transactions: PayrollTransactionManager;
  readonly clock: Clock;
  readonly logger: DatabaseLogger;
  readonly ids: IdGenerator;
  readonly employees: PayrollEmployeePort;
  readonly rates: PayrollRatePort;
  readonly time: PayrollTimePort;
  readonly leave: PayrollLeavePort;
  readonly calendar: PayrollCalendarPort;
  readonly ledger: PayrollLedgerPort;
  readonly rfcPayments: PayrollRfcPaymentPort;
  readonly calculator: PayrollCalculator;
}

type PayrollBaseRuntime = Omit<PayrollRuntime, "calculator">;

function validateDependencies(
  dependencies: PayrollCalculationDependencies,
): PayrollBaseRuntime {
  const record = requirementRecord(dependencies, "dependencies");
  const transactions = record["transactions"];
  if (
    transactions === null ||
    typeof transactions !== "object" ||
    typeof (transactions as PayrollTransactionManager).run !== "function"
  ) {
    failInvalid("transactions", "must provide a run() function.");
  }
  const clock = record["clock"];
  if (
    clock === null ||
    typeof clock !== "object" ||
    typeof (clock as Clock).now !== "function"
  ) {
    failInvalid("clock", "must provide a now() function.");
  }
  if (typeof record["ids"] !== "function") {
    failInvalid("ids", "must be a function.");
  }
  const employees = record["employees"];
  if (
    employees === null ||
    typeof employees !== "object" ||
    typeof (employees as PayrollEmployeePort).get !== "function"
  ) {
    failInvalid("employees", "must provide a get() function.");
  }
  const rates = record["rates"];
  if (
    rates === null ||
    typeof rates !== "object" ||
    typeof (rates as PayrollRatePort).resolveEmployeeRate !== "function"
  ) {
    failInvalid("rates", "must provide a resolveEmployeeRate() function.");
  }
  const time = record["time"];
  if (
    time === null ||
    typeof time !== "object" ||
    typeof (time as PayrollTimePort).listParticipation !== "function"
  ) {
    failInvalid("time", "must provide a listParticipation() function.");
  }
  const leave = record["leave"];
  if (
    leave === null ||
    typeof leave !== "object" ||
    typeof (leave as PayrollLeavePort).listVacationAccruals !== "function"
  ) {
    failInvalid("leave", "must provide a listVacationAccruals() function.");
  }
  const calendar = record["calendar"];
  if (
    calendar === null ||
    typeof calendar !== "object" ||
    typeof (calendar as PayrollCalendarPort).listDays !== "function"
  ) {
    failInvalid("calendar", "must provide a listDays() function.");
  }
  const ledger = record["ledger"];
  if (
    ledger === null ||
    typeof ledger !== "object" ||
    typeof (ledger as PayrollLedgerPort).post !== "function" ||
    typeof (ledger as PayrollLedgerPort).unpost !== "function"
  ) {
    failInvalid("ledger", "must provide post() and unpost() functions.");
  }
  const rfcPayments = record["rfcPayments"];
  if (
    rfcPayments === null ||
    typeof rfcPayments !== "object" ||
    typeof (rfcPayments as PayrollRfcPaymentPort).listLinks !== "function" ||
    typeof (rfcPayments as PayrollRfcPaymentPort).applyPostedLinks !==
      "function" ||
    typeof (rfcPayments as PayrollRfcPaymentPort).clearPostedLinks !== "function"
  ) {
    failInvalid(
      "rfcPayments",
      "must provide listLinks(), applyPostedLinks() and clearPostedLinks() functions.",
    );
  }
  return Object.freeze({
    transactions: transactions as PayrollTransactionManager,
    clock: clock as Clock,
    logger: resolveLogger(record["logger"] as DatabaseLogger),
    ids: record["ids"] as IdGenerator,
    employees: employees as PayrollEmployeePort,
    rates: rates as PayrollRatePort,
    time: time as PayrollTimePort,
    leave: leave as PayrollLeavePort,
    calendar: calendar as PayrollCalendarPort,
    ledger: ledger as PayrollLedgerPort,
    rfcPayments: rfcPayments as PayrollRfcPaymentPort,
  });
}

async function runInTransaction<TResult>(
  runtime: PayrollRuntime,
  operation: (transaction: PayrollTransaction) => Promise<TResult>,
): Promise<TResult> {
  try {
    const result = await runtime.transactions.run(operation);
    logSafely(
      runtime.logger,
      "info",
      `${PAYROLL_LOG_MARKERS.commit} Transaction committed.`,
    );
    return result;
  } catch (error) {
    logSafely(
      runtime.logger,
      "info",
      `${PAYROLL_LOG_MARKERS.rollback} Transaction rolled back.`,
    );
    if (isPayrollCalculationError(error)) {
      throw error;
    }
    throw new PayrollCalculationError(
      "PAYROLLCALCULATION_TRANSACTION_FAILED",
      "The payroll transaction failed and staged rows were discarded.",
      { cause: error },
    );
  }
}

async function resolveCalculation(
  runtime: PayrollRuntime,
  actor: PayrollActor,
  input: CalculatePayslipInput,
): Promise<PayslipCalculation> {
  const tenantId = requireInternalActor(actor);
  requirePermission(actor, PAYROLL_PERMISSION_POLICY.calculate);
  const record = requirementRecord(input, "input");
  const employeeId = requireId(record["employeeId"], "employeeId");
  const period = requirePeriod(record["periodFrom"], record["periodTo"]);
  const documentDate = toUtcTimestamp(record["documentDate"]);
  const businessDate = documentDate.slice(0, 10);

  const employee = await runtime.employees.get({ tenantId, employeeId });
  if (employee === null || employee.isDeleted) {
    failUnknownReference("employeeId", "active employee");
  }
  const rate = await runtime.rates.resolveEmployeeRate({
    tenantId,
    employeeId,
    businessDate,
  });
  if (rate === null) {
    failUnknownReference("employeeId", "effective EmployeeRate");
  }
  if (rate.employeeId !== employeeId) {
    failUnknownReference("rate.employeeId", "requested employee");
  }

  const participation =
    record["participation"] === undefined
      ? await runtime.time.listParticipation({
          tenantId,
          employeeId,
          periodFrom: period.from,
          periodTo: period.to,
        })
      : requireParticipationInputs(record["participation"]);
  const vacation =
    record["vacation"] === undefined
      ? await runtime.leave.listVacationAccruals({
          tenantId,
          employeeId,
          periodFrom: period.from,
          periodTo: period.to,
        })
      : requireVacationAccruals(record["vacation"]);
  const workingDays = await runtime.calendar.listDays({
    tenantId,
    from: period.from,
    to: period.to,
  });

  const fixedPay =
    record["fixedPay"] === undefined
      ? null
      : roundMoney(requireMoney(record["fixedPay"], "fixedPay"));
  const declaredTotal =
    record["declaredTotal"] === undefined
      ? null
      : roundMoney(requireMoney(record["declaredTotal"], "declaredTotal"));
  const rfc =
    record["rfc"] === undefined
      ? Object.freeze([] as PayrollRfcInput[])
      : requireRfcInputs(record["rfc"]);
  const partnership =
    record["partnership"] === undefined
      ? Object.freeze([] as PayrollPartnershipInput[])
      : requirePartnershipInputs(record["partnership"]);

  return runtime.calculator.calculate({
    employeeId,
    periodFrom: period.from,
    periodTo: period.to,
    documentDate,
    rate,
    participation,
    rfc,
    partnership,
    vacation,
    fixedPay,
    declaredTotal,
    workingDays,
  });
}

function buildPayslip(
  runtime: PayrollRuntime,
  tenantId: string,
  input: UpsertPayslipInput,
  calculation: PayslipCalculation,
  existing: Payslip | null,
): Payslip {
  const now = toUtcTimestamp(runtime.clock.now());
  const status = requireStatus(input.status ?? existing?.status ?? "НаПроверке");
  const sourceCode =
    input.sourceCode === undefined
      ? (existing?.sourceCode ?? null)
      : optionalSource(input.sourceCode, "sourceCode");
  const sourceUuid =
    input.sourceUuid === undefined
      ? (existing?.sourceUuid ?? null)
      : optionalSource(input.sourceUuid, "sourceUuid");
  const sourceKey =
    input.sourceKey === undefined
      ? (sourceUuid ?? sourceCode)
      : requireSource(input.sourceKey, "sourceKey");
  if (sourceKey === null) {
    failInvalid(
      "sourceKey",
      "or sourceUuid/sourceCode must identify the payslip.",
    );
  }
  return Object.freeze({
    id: existing?.id ?? runtime.ids(),
    tenantId,
    version: existing === null ? 1n : existing.version + 1n,
    employeeId: calculation.employeeId,
    periodFrom: calculation.periodFrom,
    periodTo: calculation.periodTo,
    documentDate: calculation.documentDate,
    status,
    posted: existing?.posted ?? false,
    postedAt: existing?.postedAt ?? null,
    sourceKey,
    sourceCode,
    sourceUuid,
    rate: freezeRate(calculation.rate),
    fixedPay: calculation.fixedPay,
    bonusCoefficient: calculation.bonusCoefficient,
    bonusClientMinutes: calculation.bonusClientMinutes,
    lines: calculation.lines,
    rfcLines: calculation.rfcLines,
    partnershipLines: calculation.partnershipLines,
    vacationLines: calculation.vacationLines,
    totals: calculation.totals,
    roundingCorrection: calculation.roundingCorrection,
    isDeleted: existing?.isDeleted ?? false,
    deletedAt: existing?.deletedAt ?? null,
    deletedBy: existing?.deletedBy ?? null,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  });
}

function requireStatus(value: unknown): PayslipStatus {
  if (typeof value !== "string" || !PAYSLIP_STATUS_SET.has(value)) {
    failInvalid(
      "status",
      "must be a canonical СтатусыРасчетовСотр value.",
    );
  }
  return value as PayslipStatus;
}

function requireListFilter(value: unknown): ListPayslipsFilter {
  if (value === undefined || value === null) {
    return Object.freeze({});
  }
  const record = requirementRecord(value, "filter");
  return Object.freeze({
    ...(present(record, "employeeId")
      ? { employeeId: requireId(record["employeeId"], "filter.employeeId") }
      : {}),
    ...(present(record, "status")
      ? { status: requireStatus(record["status"]) }
      : {}),
    ...(present(record, "periodFrom")
      ? { periodFrom: requireIsoDate(record["periodFrom"], "filter.periodFrom") }
      : {}),
    ...(present(record, "periodTo")
      ? { periodTo: requireIsoDate(record["periodTo"], "filter.periodTo") }
      : {}),
  });
}

async function appendHistory(
  runtime: PayrollRuntime,
  transaction: PayrollTransaction,
  payslip: Payslip,
  operation: PayslipWriteOperation,
  actorId: string,
): Promise<void> {
  // START_BLOCK_APPEND_HISTORY
  await transaction.history.append(
    Object.freeze({
      id: runtime.ids(),
      tenantId: payslip.tenantId,
      payslipId: payslip.id,
      version: payslip.version,
      operation,
      actorId,
      occurredAt: toUtcTimestamp(runtime.clock.now()),
      snapshot: payslip,
    }),
  );
  logSafely(
    runtime.logger,
    "info",
    `${PAYROLL_LOG_MARKERS.appendHistory} Payslip history snapshot appended.`,
  );
  // END_BLOCK_APPEND_HISTORY
}

function buildLedgerMovement(payslip: Payslip) {
  return buildPayrollSheetMovements({
    recorder: Object.freeze({
      documentType: PAYROLL_RECORDER_DOCUMENT,
      id: payslip.id,
      tenantId: payslip.tenantId,
    }),
    documentPeriod: payslip.documentDate,
    employeeId: payslip.employeeId,
    totals: Object.freeze({
      amount: payslip.totals.amount,
      bonus: payslip.totals.bonus,
      fixed: payslip.totals.fixed,
      responsible: payslip.totals.responsible,
      executor: payslip.totals.executor,
      author: payslip.totals.author,
      curator: payslip.totals.curator,
    }),
  });
}

/**
 * ObjectModule.bsl:294-326: clear every RFCДляОплаты link owned by this
 * payslip, then set РасчетныйЛистОтвественного on the existing rows of the
 * payslip's RFC tabular section. Missing register rows are skipped, never
 * created (the dump's `Если МенЗап.Выбран()` guard at line 320).
 */
async function applyRfcPaymentLinks(
  runtime: PayrollRuntime,
  transaction: PayrollTransaction,
  payslip: Payslip,
): Promise<readonly PayrollRfcPaymentChange[]> {
  const rfcIds = Object.freeze([
    ...new Set(payslip.rfcLines.map((line) => line.rfcId)),
  ]);
  try {
    return await runtime.rfcPayments.applyPostedLinks(transaction.rfcPayments, {
      tenantId: payslip.tenantId,
      payslipId: payslip.id,
      rfcIds,
    });
  } catch (error) {
    if (isPayrollCalculationError(error)) {
      throw error;
    }
    failPaymentLink("linked", error);
  }
}

/** ObjectModule.bsl:82-93/95-127: unpost clears every RFC link owned by the payslip. */
async function clearRfcPaymentLinks(
  runtime: PayrollRuntime,
  transaction: PayrollTransaction,
  payslip: Payslip,
): Promise<readonly PayrollRfcPaymentChange[]> {
  try {
    return await runtime.rfcPayments.clearPostedLinks(transaction.rfcPayments, {
      tenantId: payslip.tenantId,
      payslipId: payslip.id,
    });
  } catch (error) {
    if (isPayrollCalculationError(error)) {
      throw error;
    }
    failPaymentLink("cleared", error);
  }
}

// START_CONTRACT: createPayslipService
// INPUTS: Validated payroll runtime (transaction manager, clock, logger, ids, ports, calculator).
// OUTPUTS: PayslipService with calculate, idempotent source-key upsert, post, unpost, soft delete,
//          read, list and history.
// ERRORS: Typed PAYROLLCALCULATION_* errors; posting failures roll back aggregate, history, the
//         M-030 ledger movement and the RFC payment links together.
// END_CONTRACT: createPayslipService
function createPayslipService(runtime: PayrollRuntime): PayslipService {
  const calculate = async (
    rawActor: PayrollActor,
    input: CalculatePayslipInput,
  ): Promise<PayslipCalculation> => {
    const actor = requireActor(rawActor);
    return resolveCalculation(runtime, actor, input);
  };

  const upsert = async (
    rawActor: PayrollActor,
    input: UpsertPayslipInput,
  ): Promise<PayslipWriteResult> => {
    const actor = requireActor(rawActor);
    const tenantId = requireInternalActor(actor);
    requirePermission(actor, PAYROLL_PERMISSION_POLICY.write);
    // START_BLOCK_VALIDATE_REQUEST
    logSafely(
      runtime.logger,
      "info",
      `${PAYROLL_LOG_MARKERS.validateRequest} Upsert request validated.`,
    );
    // END_BLOCK_VALIDATE_REQUEST
    const calculation = await resolveCalculation(runtime, actor, input);
    return runInTransaction(runtime, async (transaction) => {
      // START_BLOCK_UPSERT_PAYSLIP
      const sourceKey = resolveSourceKey(input);
      const existing = await transaction.payslips.findBySourceKey(
        tenantId,
        sourceKey,
      );
      if (existing !== null && existing.tenantId !== tenantId) {
        failNotFound("payslip");
      }
      if (existing !== null && existing.isDeleted) {
        failInvalid(
          "sourceKey",
          "identifies a soft-deleted payslip; restoration is not supported.",
        );
      }
      const candidate = buildPayslip(
        runtime,
        tenantId,
        input,
        calculation,
        existing,
      );
      if (existing === null) {
        const expected = optionalExpectedVersion(input.expectedVersion);
        if (expected !== null && expected !== 0n) {
          failVersionConflict("payslip", expected, 0n);
        }
        await transaction.payslips.insert(candidate);
        await appendHistory(runtime, transaction, candidate, "create", actor.id);
        logSafely(
          runtime.logger,
          "info",
          `${PAYROLL_LOG_MARKERS.upsertPayslip} Payslip created.`,
        );
        return Object.freeze({
          status: "created" as const,
          payslip: projectPayslipView(candidate),
        });
      }
      if (fingerprintOf(existing) === fingerprintOf(candidate)) {
        return Object.freeze({
          status: "unchanged" as const,
          payslip: projectPayslipView(existing),
        });
      }
      if (existing.posted) {
        failPostedLock();
      }
      const expected = optionalExpectedVersion(input.expectedVersion);
      if (expected === null || expected !== existing.version) {
        failVersionConflict(
          "payslip",
          expected ?? 0n,
          existing.version,
        );
      }
      await transaction.payslips.save(candidate, existing.version);
      await appendHistory(runtime, transaction, candidate, "update", actor.id);
      logSafely(
        runtime.logger,
        "info",
        `${PAYROLL_LOG_MARKERS.upsertPayslip} Payslip updated.`,
      );
      // END_BLOCK_UPSERT_PAYSLIP
      return Object.freeze({
        status: "updated" as const,
        payslip: projectPayslipView(candidate),
      });
    });
  };

  const post = async (
    rawActor: PayrollActor,
    input: PayslipVersionInput,
  ): Promise<PayslipPostResult> => {
    const actor = requireActor(rawActor);
    const tenantId = requireInternalActor(actor);
    requirePermission(actor, PAYROLL_PERMISSION_POLICY.posting);
    const payslipId = requireId(input.payslipId, "payslipId");
    return runInTransaction(runtime, async (transaction) => {
      // START_BLOCK_POST_PAYSLIP
      const existing = await transaction.payslips.findById(payslipId);
      if (
        existing === null ||
        existing.tenantId !== tenantId ||
        existing.isDeleted
      ) {
        failNotFound("payslip");
      }
      if (existing.posted) {
        return Object.freeze({
          status: "unchanged" as const,
          payslip: projectPayslipView(existing),
        });
      }
      const expected = optionalExpectedVersion(input.expectedVersion);
      if (expected !== null && expected !== existing.version) {
        failVersionConflict("payslip", expected, existing.version);
      }
      const movement = buildLedgerMovement(existing);
      try {
        await runtime.ledger.post(
          {
            register: movement.register,
            recorder: movement.recorder,
            lines: movement.lines,
          },
          transaction.ledger,
        );
      } catch (error) {
        if (isPayrollCalculationError(error)) {
          throw error;
        }
        throw new PayrollCalculationError(
          "PAYROLLCALCULATION_LEDGER_MOVEMENT_FAILED",
          "The РасчетныйЛист ledger movement could not be posted.",
          { field: "ledger", cause: error },
        );
      }
      const updated: Payslip = Object.freeze({
        ...existing,
        version: existing.version + 1n,
        posted: true,
        postedAt: toUtcTimestamp(runtime.clock.now()),
        updatedAt: toUtcTimestamp(runtime.clock.now()),
      });
      const links = await applyRfcPaymentLinks(runtime, transaction, existing);
      await transaction.payslips.save(updated, existing.version);
      await appendHistory(runtime, transaction, updated, "post", actor.id);
      logSafely(
        runtime.logger,
        "info",
        `${PAYROLL_LOG_MARKERS.postPayslip} Payslip posted; ${links.length} linked RFC payment record(s) updated.`,
      );
      // END_BLOCK_POST_PAYSLIP
      return Object.freeze({
        status: "posted" as const,
        payslip: projectPayslipView(updated),
      });
    });
  };

  const unpost = async (
    rawActor: PayrollActor,
    input: PayslipVersionInput,
  ): Promise<PayslipUnpostResult> => {
    const actor = requireActor(rawActor);
    const tenantId = requireInternalActor(actor);
    requirePermission(actor, PAYROLL_PERMISSION_POLICY.posting);
    const payslipId = requireId(input.payslipId, "payslipId");
    return runInTransaction(runtime, async (transaction) => {
      // START_BLOCK_UNPOST_PAYSLIP
      const existing = await transaction.payslips.findById(payslipId);
      if (
        existing === null ||
        existing.tenantId !== tenantId ||
        existing.isDeleted
      ) {
        failNotFound("payslip");
      }
      if (!existing.posted) {
        return Object.freeze({
          status: "unchanged" as const,
          payslip: projectPayslipView(existing),
        });
      }
      const expected = optionalExpectedVersion(input.expectedVersion);
      if (expected !== null && expected !== existing.version) {
        failVersionConflict("payslip", expected, existing.version);
      }
      try {
        await runtime.ledger.unpost(
          {
            register: PAYROLL_LEDGER_REGISTER,
            recorder: Object.freeze({
              documentType: PAYROLL_RECORDER_DOCUMENT,
              id: existing.id,
              tenantId: existing.tenantId,
            }),
            actor: toLedgerActor(actor),
          },
          transaction.ledger,
        );
      } catch (error) {
        if (isPayrollCalculationError(error)) {
          throw error;
        }
        throw new PayrollCalculationError(
          "PAYROLLCALCULATION_LEDGER_MOVEMENT_FAILED",
          "The РасчетныйЛист ledger movement could not be unposted.",
          { field: "ledger", cause: error },
        );
      }
      const updated: Payslip = Object.freeze({
        ...existing,
        version: existing.version + 1n,
        posted: false,
        postedAt: null,
        status: "НаПроверке" as const,
        updatedAt: toUtcTimestamp(runtime.clock.now()),
      });
      const cleared = await clearRfcPaymentLinks(runtime, transaction, existing);
      await transaction.payslips.save(updated, existing.version);
      await appendHistory(runtime, transaction, updated, "unpost", actor.id);
      logSafely(
        runtime.logger,
        "info",
        `${PAYROLL_LOG_MARKERS.unpostPayslip} Payslip unposted; ${cleared.length} linked RFC payment record(s) cleared.`,
      );
      // END_BLOCK_UNPOST_PAYSLIP
      return Object.freeze({
        status: "unposted" as const,
        payslip: projectPayslipView(updated),
      });
    });
  };

  const softDelete = async (
    rawActor: PayrollActor,
    input: PayslipVersionInput,
  ): Promise<PayslipWriteResult> => {
    const actor = requireActor(rawActor);
    const tenantId = requireInternalActor(actor);
    requirePermission(actor, PAYROLL_PERMISSION_POLICY.write);
    const payslipId = requireId(input.payslipId, "payslipId");
    return runInTransaction(runtime, async (transaction) => {
      // START_BLOCK_SOFT_DELETE
      const existing = await transaction.payslips.findById(payslipId);
      if (
        existing === null ||
        existing.tenantId !== tenantId ||
        existing.isDeleted
      ) {
        failNotFound("payslip");
      }
      if (existing.posted) {
        failPostedLock();
      }
      const expected = optionalExpectedVersion(input.expectedVersion);
      if (expected !== null && expected !== existing.version) {
        failVersionConflict("payslip", expected, existing.version);
      }
      const now = toUtcTimestamp(runtime.clock.now());
      const updated: Payslip = Object.freeze({
        ...existing,
        version: existing.version + 1n,
        isDeleted: true,
        deletedAt: now,
        deletedBy: actor.id,
        updatedAt: now,
      });
      await transaction.payslips.save(updated, existing.version);
      await appendHistory(runtime, transaction, updated, "soft-delete", actor.id);
      logSafely(
        runtime.logger,
        "info",
        `${PAYROLL_LOG_MARKERS.softDelete} Payslip soft-deleted.`,
      );
      // END_BLOCK_SOFT_DELETE
      return Object.freeze({
        status: "updated" as const,
        payslip: projectPayslipView(updated),
      });
    });
  };

  const get = async (
    rawActor: PayrollActor,
    payslipId: string,
  ): Promise<PayslipView> => {
    const actor = requireActor(rawActor);
    const tenantId = requireInternalActor(actor);
    requirePermission(actor, PAYROLL_PERMISSION_POLICY.read);
    const id = requireId(payslipId, "payslipId");
    return runtime.transactions.run(async (transaction) => {
      const record = await transaction.payslips.findById(id);
      if (record === null || record.tenantId !== tenantId || record.isDeleted) {
        failNotFound("payslip");
      }
      return projectPayslipView(record);
    });
  };

  const list = async (
    rawActor: PayrollActor,
    rawFilter?: ListPayslipsFilter,
  ): Promise<readonly PayslipView[]> => {
    const actor = requireActor(rawActor);
    const tenantId = requireInternalActor(actor);
    requirePermission(actor, PAYROLL_PERMISSION_POLICY.read);
    const filter = requireListFilter(rawFilter);
    const records = await runtime.transactions.run(async (transaction) =>
      transaction.payslips.listByTenant(tenantId),
    );
    const views: PayslipView[] = [];
    for (const record of records) {
      if (record.isDeleted) {
        continue;
      }
      if (filter.employeeId !== undefined && record.employeeId !== filter.employeeId) {
        continue;
      }
      if (filter.status !== undefined && record.status !== filter.status) {
        continue;
      }
      if (filter.periodFrom !== undefined && record.periodTo < filter.periodFrom) {
        continue;
      }
      if (filter.periodTo !== undefined && record.periodFrom > filter.periodTo) {
        continue;
      }
      views.push(projectPayslipView(record));
    }
    views.sort((left, right) => {
      if (left.documentDate !== right.documentDate) {
        return left.documentDate < right.documentDate ? -1 : 1;
      }
      return left.id < right.id ? -1 : 1;
    });
    return Object.freeze(views);
  };

  const history = async (
    rawActor: PayrollActor,
    payslipId: string,
  ): Promise<readonly PayslipHistoryEntry[]> => {
    const actor = requireActor(rawActor);
    const tenantId = requireInternalActor(actor);
    requirePermission(actor, PAYROLL_PERMISSION_POLICY.historyRead);
    const id = requireId(payslipId, "payslipId");
    return runtime.transactions.run(async (transaction) => {
      const record = await transaction.payslips.findById(id);
      if (record === null || record.tenantId !== tenantId) {
        failNotFound("payslip");
      }
      return transaction.history.listByPayslip(tenantId, id);
    });
  };

  return Object.freeze({
    calculate,
    upsert,
    post,
    unpost,
    softDelete,
    get,
    list,
    history,
  });
}

function resolveSourceKey(input: UpsertPayslipInput): string {
  const record = requirementRecord(input, "input");
  const sourceCode = optionalSource(record["sourceCode"], "sourceCode");
  const sourceUuid = optionalSource(record["sourceUuid"], "sourceUuid");
  const explicit =
    record["sourceKey"] === undefined
      ? null
      : requireSource(record["sourceKey"], "sourceKey");
  const sourceKey = explicit ?? sourceUuid ?? sourceCode;
  if (sourceKey === null) {
    failInvalid(
      "sourceKey",
      "or sourceUuid/sourceCode must identify the payslip.",
    );
  }
  return sourceKey;
}

// ---------------------------------------------------------------------------
// In-memory persistence adapter
// ---------------------------------------------------------------------------

interface PayrollState {
  readonly payslips: Map<string, Payslip>;
  readonly history: Map<string, PayslipHistoryEntry[]>;
}

function emptyPayrollState(): PayrollState {
  return { payslips: new Map(), history: new Map() };
}

function clonePayrollState(state: PayrollState): PayrollState {
  const history = new Map<string, PayslipHistoryEntry[]>();
  for (const [key, entries] of state.history) {
    history.set(key, [...entries]);
  }
  return {
    payslips: new Map(state.payslips),
    history,
  };
}

function createStateRepositories(state: PayrollState): PayrollRepositories {
  const payslips: PayslipRepository = Object.freeze({
    findById: async (id: string) => state.payslips.get(id) ?? null,
    findBySourceKey: async (tenantId: string, sourceKey: string) => {
      for (const record of state.payslips.values()) {
        if (
          record.tenantId === tenantId &&
          record.sourceKey === sourceKey
        ) {
          return record;
        }
      }
      return null;
    },
    listByTenant: async (tenantId: string) =>
      Object.freeze(
        [...state.payslips.values()]
          .filter((record) => record.tenantId === tenantId)
          .sort((left, right) => (left.id < right.id ? -1 : 1)),
      ),
    insert: async (record: Payslip) => {
      if (state.payslips.has(record.id)) {
        failInvalid("id", "already identifies another payslip.");
      }
      for (const candidate of state.payslips.values()) {
        if (
          candidate.tenantId === record.tenantId &&
          candidate.sourceKey === record.sourceKey
        ) {
          failInvalid("sourceKey", "already identifies another payslip.");
        }
      }
      state.payslips.set(record.id, record);
    },
    save: async (record: Payslip, expectedVersion: bigint) => {
      const current = state.payslips.get(record.id);
      if (current === undefined || current.tenantId !== record.tenantId) {
        failNotFound("payslip");
      }
      if (current.version !== expectedVersion) {
        failVersionConflict("payslip", expectedVersion, current.version);
      }
      state.payslips.set(record.id, record);
    },
  });

  const history: PayslipHistoryRepository = Object.freeze({
    append: async (entry: PayslipHistoryEntry) => {
      const key = `${entry.tenantId}:${entry.payslipId}`;
      const entries = state.history.get(key);
      if (entries === undefined) {
        state.history.set(key, [entry]);
        return;
      }
      entries.push(entry);
    },
    listByPayslip: async (tenantId: string, payslipId: string) =>
      Object.freeze([
        ...(state.history.get(`${tenantId}:${payslipId}`) ?? []),
      ]),
  });

  return Object.freeze({ payslips, history });
}

export interface InMemoryPayrollStoreOptions {
  readonly logger?: DatabaseLogger;
  /** Shared M-030 store: posting and persistence commit or roll back together. */
  readonly ledger?: {
    readonly withTransaction: <TResult>(
      operation: (transaction: LedgerTransaction) => Promise<TResult>,
    ) => Promise<TResult>;
  };
  /** Shared RFC payment-register store: links commit or roll back with the payslip transaction. */
  readonly rfcPayments?: {
    readonly withTransaction: <TResult>(
      operation: (transaction: PayrollRfcPaymentTransaction) => Promise<TResult>,
    ) => Promise<TResult>;
  };
}

export interface InMemoryPayrollSnapshot {
  readonly payslips: readonly Payslip[];
  readonly history: readonly PayslipHistoryEntry[];
}

function detachedLedgerTransaction(): LedgerTransaction {
  const executor = {
    query: async () => Object.freeze({ rows: Object.freeze([]), rowCount: 0 }),
  };
  return createLedgerTransaction(
    executor as unknown as Parameters<typeof createLedgerTransaction>[0],
    "payroll-in-memory",
  );
}

const DETACHED_LEDGER_TRANSACTION = detachedLedgerTransaction();
const DETACHED_RFC_PAYMENT_TRANSACTION: PayrollRfcPaymentTransaction =
  Object.freeze({ id: "payroll-detached-rfc-payments" });

// START_CONTRACT: createInMemoryPayrollStore
// INPUTS: Optional safe logger, an optional shared M-030 ledger store and an optional shared RFC
//         payment-register store.
// OUTPUTS: Deterministic PayrollTransactionManager with commit/rollback snapshots; when shared
//          stores are supplied, persistence, ledger movements and RFC payment links commit or
//          roll back together.
// ERRORS: PAYROLLCALCULATION_INVALID_INPUT for a nested run; typed errors raised by operations.
// END_CONTRACT: createInMemoryPayrollStore
export class InMemoryPayrollStore implements PayrollTransactionManager {
  #state: PayrollState = emptyPayrollState();
  #tail: Promise<void> = Promise.resolve();
  #depth = 0;
  #transactionCounter = 0;
  readonly #logger: DatabaseLogger;
  readonly #ledger: InMemoryPayrollStoreOptions["ledger"];
  readonly #rfcPayments: InMemoryPayrollStoreOptions["rfcPayments"];

  constructor(options: InMemoryPayrollStoreOptions = {}) {
    this.#logger = resolveLogger(
      options.logger ?? Object.freeze({ info: () => undefined }),
    );
    this.#ledger = options.ledger;
    this.#rfcPayments = options.rfcPayments;
  }

  run = async <TResult>(
    operation: (transaction: PayrollTransaction) => Promise<TResult>,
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
    const draft = clonePayrollState(this.#state);
    this.#transactionCounter += 1;
    const transactionId = `tx-${this.#transactionCounter}`;
    const execute = async (
      ledger: LedgerTransaction,
      rfcPayments: PayrollRfcPaymentTransaction,
    ): Promise<TResult> => {
      this.#depth += 1;
      try {
        return await operation(
          Object.freeze({
            ...createStateRepositories(draft),
            id: transactionId,
            ledger,
            rfcPayments,
          }),
        );
      } finally {
        this.#depth -= 1;
      }
    };
    const runLedger = async (
      rfcPayments: PayrollRfcPaymentTransaction,
    ): Promise<TResult> =>
      this.#ledger === undefined
        ? execute(DETACHED_LEDGER_TRANSACTION, rfcPayments)
        : this.#ledger.withTransaction((ledger) =>
            execute(ledger, rfcPayments),
          );
    try {
      const result =
        this.#rfcPayments === undefined
          ? await runLedger(DETACHED_RFC_PAYMENT_TRANSACTION)
          : await this.#rfcPayments.withTransaction(runLedger);
      this.#state = draft;
      logSafely(
        this.#logger,
        "info",
        `${PAYROLL_LOG_MARKERS.commit} In-memory transaction committed.`,
      );
      return result;
    } catch (error) {
      logSafely(
        this.#logger,
        "info",
        `${PAYROLL_LOG_MARKERS.rollback} In-memory transaction rolled back.`,
      );
      throw error;
    } finally {
      release?.();
    }
  };

  snapshot = (): InMemoryPayrollSnapshot =>
    Object.freeze({
      payslips: Object.freeze([...this.#state.payslips.values()]),
      history: Object.freeze(
        [...this.#state.history.values()].flatMap((entries) =>
          Object.freeze([...entries]),
        ),
      ),
    });
}

export function createInMemoryPayrollStore(
  options: InMemoryPayrollStoreOptions = {},
): InMemoryPayrollStore {
  return new InMemoryPayrollStore(options);
}

// ---------------------------------------------------------------------------
// In-memory reference ports
// ---------------------------------------------------------------------------

export interface InMemoryPayrollEmployeeRecord {
  readonly tenantId: string;
  readonly employeeId: string;
  readonly isDeleted?: boolean;
  readonly employmentStatus?: string | null;
}

export function createInMemoryPayrollEmployeePort(
  records: readonly InMemoryPayrollEmployeeRecord[],
): PayrollEmployeePort {
  if (!Array.isArray(records)) {
    failInvalid("employees", "must be an array.");
  }
  const byKey = new Map<string, PayrollEmployeeReference>();
  for (const raw of records) {
    const record = requirementRecord(raw, "employees[]");
    const tenantId = requireId(record["tenantId"], "employees[].tenantId");
    const employeeId = requireId(record["employeeId"], "employees[].employeeId");
    byKey.set(
      `${tenantId}:${employeeId}`,
      Object.freeze({
        employeeId,
        isDeleted: present(record, "isDeleted")
          ? requireBoolean(record["isDeleted"], "employees[].isDeleted")
          : false,
        employmentStatus: present(record, "employmentStatus")
          ? optionalSource(record["employmentStatus"], "employees[].employmentStatus")
          : null,
      }),
    );
  }
  return Object.freeze({
    get: async (input: {
      readonly tenantId: string;
      readonly employeeId: string;
    }) => {
      const tenantId = requireId(input.tenantId, "tenantId");
      const employeeId = requireId(input.employeeId, "employeeId");
      return byKey.get(`${tenantId}:${employeeId}`) ?? null;
    },
  });
}

export interface InMemoryPayrollRateRecord {
  readonly tenantId: string;
  readonly employeeId: string;
  readonly effectiveDate: string;
  readonly executorRate: Decimal | string;
  readonly responsibleRate: Decimal | string;
  readonly traineeRate: Decimal | string;
  readonly fixedPay: Decimal | string;
  readonly rfcRate: Decimal | string;
}

export function createInMemoryPayrollRatePort(
  records: readonly InMemoryPayrollRateRecord[],
): PayrollRatePort {
  if (!Array.isArray(records)) {
    failInvalid("rates", "must be an array.");
  }
  const byEmployee = new Map<string, PayrollEmployeeRate[]>();
  for (const raw of records) {
    const record = requirementRecord(raw, "rates[]");
    const tenantId = requireId(record["tenantId"], "rates[].tenantId");
    const employeeId = requireId(record["employeeId"], "rates[].employeeId");
    const rate: PayrollEmployeeRate = Object.freeze({
      employeeId,
      effectiveDate: requireIsoDate(
        record["effectiveDate"],
        "rates[].effectiveDate",
      ),
      executorRate: requireDecimal(
        record["executorRate"],
        "rates[].executorRate",
        { scale: 2, nonnegative: true },
      ),
      responsibleRate: requireDecimal(
        record["responsibleRate"],
        "rates[].responsibleRate",
        { scale: 2, nonnegative: true },
      ),
      traineeRate: requireDecimal(record["traineeRate"], "rates[].traineeRate", {
        scale: 2,
      }),
      fixedPay: requireDecimal(record["fixedPay"], "rates[].fixedPay", {
        scale: 2,
        nonnegative: true,
      }),
      rfcRate: requireDecimal(record["rfcRate"], "rates[].rfcRate", {
        scale: 2,
      }),
    });
    const key = `${tenantId}:${employeeId}`;
    const bucket = byEmployee.get(key);
    if (bucket === undefined) {
      byEmployee.set(key, [rate]);
    } else {
      bucket.push(rate);
    }
  }
  for (const bucket of byEmployee.values()) {
    bucket.sort((left, right) =>
      left.effectiveDate < right.effectiveDate ? -1 : 1,
    );
  }
  return Object.freeze({
    resolveEmployeeRate: async (input: {
      readonly tenantId: string;
      readonly employeeId: string;
      readonly businessDate: string;
    }) => {
      const key = `${requireId(input.tenantId, "tenantId")}:${requireId(
        input.employeeId,
        "employeeId",
      )}`;
      const businessDate = requireIsoDate(input.businessDate, "businessDate");
      const bucket = byEmployee.get(key);
      if (bucket === undefined) {
        return null;
      }
      let found: PayrollEmployeeRate | null = null;
      for (const rate of bucket) {
        if (rate.effectiveDate <= businessDate) {
          found = rate;
        }
      }
      return found;
    },
  });
}

export interface InMemoryPayrollTimeRecord extends PayrollParticipationInput {
  readonly tenantId: string;
  readonly employeeId: string;
}

export function createInMemoryPayrollTimePort(
  records: readonly InMemoryPayrollTimeRecord[],
): PayrollTimePort {
  if (!Array.isArray(records)) {
    failInvalid("time", "must be an array.");
  }
  const byEmployee = new Map<string, PayrollParticipationInput[]>();
  for (const raw of records) {
    const record = requirementRecord(raw, "time[]");
    const tenantId = requireId(record["tenantId"], "time[].tenantId");
    const employeeId = requireId(record["employeeId"], "time[].employeeId");
    const row: PayrollParticipationInput = Object.freeze({
      taskId: requireId(record["taskId"], "time[].taskId"),
      projectId: optionalId(record["projectId"], "time[].projectId"),
      clientId: optionalId(record["clientId"], "time[].clientId"),
      type: requireParticipationType(record["type"], "time[].type"),
      minutes: requireMinutes(record["minutes"], "time[].minutes"),
      clientMinutes: requireMinutes(
        record["clientMinutes"],
        "time[].clientMinutes",
      ),
      acceptedMinutes: optionalMinutes(
        record["acceptedMinutes"],
        "time[].acceptedMinutes",
      ),
    });
    const key = `${tenantId}:${employeeId}`;
    const bucket = byEmployee.get(key);
    if (bucket === undefined) {
      byEmployee.set(key, [row]);
    } else {
      bucket.push(row);
    }
  }
  return Object.freeze({
    listParticipation: async (input: {
      readonly tenantId: string;
      readonly employeeId: string;
      readonly periodFrom: string;
      readonly periodTo: string;
    }) => {
      const key = `${requireId(input.tenantId, "tenantId")}:${requireId(
        input.employeeId,
        "employeeId",
      )}`;
      requirePeriod(input.periodFrom, input.periodTo);
      return Object.freeze([...(byEmployee.get(key) ?? [])]);
    },
  });
}

export interface InMemoryPayrollLeaveRecord
  extends PayrollVacationAccrualInput {
  readonly tenantId: string;
  readonly employeeId: string;
}

export function createInMemoryPayrollLeavePort(
  records: readonly InMemoryPayrollLeaveRecord[],
): PayrollLeavePort {
  if (!Array.isArray(records)) {
    failInvalid("leave", "must be an array.");
  }
  const byEmployee = new Map<string, PayrollVacationAccrualInput[]>();
  for (const raw of records) {
    const record = requirementRecord(raw, "leave[]");
    const tenantId = requireId(record["tenantId"], "leave[].tenantId");
    const employeeId = requireId(record["employeeId"], "leave[].employeeId");
    const accrual = requireVacationAccruals([
      Object.freeze({
        leaveSheetId: record["leaveSheetId"],
        startDate: record["startDate"],
        endDate: record["endDate"],
        payableAmount: record["payableAmount"],
      }),
    ])[0];
    if (accrual === undefined) {
      failInvalid("leave[]", "must contain a vacation accrual.");
    }
    const key = `${tenantId}:${employeeId}`;
    const bucket = byEmployee.get(key);
    if (bucket === undefined) {
      byEmployee.set(key, [accrual]);
    } else {
      bucket.push(accrual);
    }
  }
  return Object.freeze({
    listVacationAccruals: async (input: {
      readonly tenantId: string;
      readonly employeeId: string;
      readonly periodFrom: string;
      readonly periodTo: string;
    }) => {
      const key = `${requireId(input.tenantId, "tenantId")}:${requireId(
        input.employeeId,
        "employeeId",
      )}`;
      requirePeriod(input.periodFrom, input.periodTo);
      return Object.freeze([...(byEmployee.get(key) ?? [])]);
    },
  });
}

export interface InMemoryPayrollCalendarRecord extends PayrollCalendarDay {
  readonly tenantId: string;
}

export function createInMemoryPayrollCalendarPort(
  records: readonly InMemoryPayrollCalendarRecord[],
): PayrollCalendarPort {
  if (!Array.isArray(records)) {
    failInvalid("calendar", "must be an array.");
  }
  const byTenant = new Map<string, PayrollCalendarDay[]>();
  for (const raw of records) {
    const record = requirementRecord(raw, "calendar[]");
    const tenantId = requireId(record["tenantId"], "calendar[].tenantId");
    const day: PayrollCalendarDay = Object.freeze({
      date: requireIsoDate(record["date"], "calendar[].date"),
      workingDay: requireBoolean(record["workingDay"], "calendar[].workingDay"),
      dayType: optionalSource(record["dayType"], "calendar[].dayType"),
    });
    const bucket = byTenant.get(tenantId);
    if (bucket === undefined) {
      byTenant.set(tenantId, [day]);
    } else {
      bucket.push(day);
    }
  }
  return Object.freeze({
    listDays: async (input: {
      readonly tenantId: string;
      readonly from: string;
      readonly to: string;
    }) => {
      const tenantId = requireId(input.tenantId, "tenantId");
      const period = requirePeriod(input.from, input.to);
      return Object.freeze(
        (byTenant.get(tenantId) ?? []).filter(
          (day) => day.date >= period.from && day.date <= period.to,
        ),
      );
    },
  });
}

export function createPayrollLedgerPort(
  ledger: Pick<LedgerService, "postMovements" | "unpost">,
): PayrollLedgerPort {
  if (
    ledger === null ||
    typeof ledger !== "object" ||
    typeof ledger.postMovements !== "function" ||
    typeof ledger.unpost !== "function"
  ) {
    failInvalid("ledger", "must provide postMovements() and unpost() functions.");
  }
  return Object.freeze({
    post: (input: PostMovementsInput, transaction: LedgerTransaction) =>
      ledger.postMovements(input, transaction),
    unpost: (input: UnpostInput, transaction: LedgerTransaction) =>
      ledger.unpost(input, transaction),
  });
}

// ---------------------------------------------------------------------------
// In-memory RFC payment-register adapter
// ---------------------------------------------------------------------------

export type PayrollRfcPaymentOperation =
  | "listLinks"
  | "applyPostedLinks"
  | "clearPostedLinks";

export interface InMemoryPayrollRfcPaymentPortOptions {
  /** Seed rows, exactly the RFCДляОплаты rows M-021 would already have registered. */
  readonly links?: readonly PayrollRfcPaymentLink[];
  /** Test seam: returns an error to fail the named register operation. */
  readonly fault?: (
    operation: PayrollRfcPaymentOperation,
  ) => Error | undefined;
}

export type InMemoryPayrollRfcPaymentPort = PayrollRfcPaymentPort & {
  /** Settled handle for direct reads outside a payroll transaction. */
  readonly transaction: PayrollRfcPaymentTransaction;
  readonly withTransaction: <TResult>(
    operation: (
      transaction: PayrollRfcPaymentTransaction,
    ) => Promise<TResult>,
  ) => Promise<TResult>;
  readonly links: () => readonly PayrollRfcPaymentLink[];
  /** Committed changes in application order; staging never leaks here. */
  readonly changes: () => readonly PayrollRfcPaymentChange[];
};

function rfcPaymentKey(tenantId: string, rfcId: string): string {
  return `${tenantId}:${rfcId}`;
}

export function createInMemoryPayrollRfcPaymentPort(
  options: InMemoryPayrollRfcPaymentPortOptions = {},
): InMemoryPayrollRfcPaymentPort {
  const fault = options.fault;
  let state = new Map<string, PayrollRfcPaymentLink>();
  for (const raw of options.links ?? []) {
    const record = requirementRecord(raw, "links[]");
    const tenantId = requireId(record["tenantId"], "links[].tenantId");
    const rfcId = requireId(record["rfcId"], "links[].rfcId");
    state.set(
      rfcPaymentKey(tenantId, rfcId),
      Object.freeze({
        tenantId,
        rfcId,
        payslipId:
          record["payslipId"] === null || record["payslipId"] === undefined
            ? null
            : requireId(record["payslipId"], "links[].payslipId"),
      }),
    );
  }
  const settled: PayrollRfcPaymentTransaction = Object.freeze({
    id: "payroll-rfc-payments",
  });
  const drafts = new Map<string, Map<string, PayrollRfcPaymentLink>>();
  const stagedChanges = new Map<string, PayrollRfcPaymentChange[]>();
  let committedChanges: PayrollRfcPaymentChange[] = [];
  let transactionCounter = 0;

  const checkFault = (operation: PayrollRfcPaymentOperation): void => {
    const error = fault?.(operation);
    if (error !== undefined) {
      throw error;
    }
  };

  const draftFor = (
    transaction: PayrollRfcPaymentTransaction,
  ): Map<string, PayrollRfcPaymentLink> => {
    if (transaction === null || typeof transaction !== "object") {
      failInvalid("transaction", "must be an object.");
    }
    return drafts.get(transaction.id) ?? state;
  };

  const recordChanges = (
    transaction: PayrollRfcPaymentTransaction,
    changes: readonly PayrollRfcPaymentChange[],
  ): void => {
    if (changes.length === 0) {
      return;
    }
    const bucket = stagedChanges.get(transaction.id);
    if (bucket === undefined) {
      committedChanges = [...committedChanges, ...changes];
      return;
    }
    bucket.push(...changes);
  };

  return Object.freeze({
    transaction: settled,
    withTransaction: async <TResult>(
      operation: (
        transaction: PayrollRfcPaymentTransaction,
      ) => Promise<TResult>,
    ): Promise<TResult> => {
      if (typeof operation !== "function") {
        failInvalid("operation", "must be a function.");
      }
      transactionCounter += 1;
      const transaction: PayrollRfcPaymentTransaction = Object.freeze({
        id: `rfc-tx-${transactionCounter}`,
      });
      const draft = new Map(state);
      drafts.set(transaction.id, draft);
      stagedChanges.set(transaction.id, []);
      try {
        const result = await operation(transaction);
        state = draft;
        committedChanges = [
          ...committedChanges,
          ...(stagedChanges.get(transaction.id) ?? []),
        ];
        return result;
      } finally {
        drafts.delete(transaction.id);
        stagedChanges.delete(transaction.id);
      }
    },
    links: () =>
      Object.freeze(
        [...state.values()].sort((left, right) =>
          left.tenantId === right.tenantId
            ? left.rfcId < right.rfcId
              ? -1
              : 1
            : left.tenantId < right.tenantId
              ? -1
              : 1,
        ),
      ),
    changes: () => Object.freeze([...committedChanges]),
    listLinks: async (
      transaction: PayrollRfcPaymentTransaction,
      input: {
        readonly tenantId: string;
        readonly rfcIds: readonly string[];
      },
    ) => {
      checkFault("listLinks");
      const tenantId = requireId(input.tenantId, "tenantId");
      if (!Array.isArray(input.rfcIds)) {
        failInvalid("rfcIds", "must be an array.");
      }
      const wanted = new Set(
        input.rfcIds.map((rfcId) => requireId(rfcId, "rfcIds[]")),
      );
      const draft = draftFor(transaction);
      return Object.freeze(
        [...draft.values()]
          .filter(
            (link) =>
              link.tenantId === tenantId && wanted.has(link.rfcId),
          )
          .sort((left, right) => (left.rfcId < right.rfcId ? -1 : 1)),
      );
    },
    applyPostedLinks: async (
      transaction: PayrollRfcPaymentTransaction,
      input: {
        readonly tenantId: string;
        readonly payslipId: string;
        readonly rfcIds: readonly string[];
      },
    ) => {
      checkFault("applyPostedLinks");
      const tenantId = requireId(input.tenantId, "tenantId");
      const payslipId = requireId(input.payslipId, "payslipId");
      if (!Array.isArray(input.rfcIds)) {
        failInvalid("rfcIds", "must be an array.");
      }
      const wanted = new Set(
        input.rfcIds.map((rfcId) => requireId(rfcId, "rfcIds[]")),
      );
      const draft = draftFor(transaction);
      const changes: PayrollRfcPaymentChange[] = [];
      // УдалитьПроводки_RFCДляОплаты (ObjectModule.bsl:95-127): clear every
      // link owned by this payslip before marking the current RFC list.
      for (const [key, link] of [...draft]) {
        if (
          link.tenantId === tenantId &&
          link.payslipId === payslipId &&
          !wanted.has(link.rfcId)
        ) {
          const cleared = Object.freeze({
            ...link,
            payslipId: null,
          });
          draft.set(key, cleared);
          changes.push(
            Object.freeze({
              rfcId: link.rfcId,
              kind: "cleared" as const,
              previousPayslipId: payslipId,
              payslipId: null,
            }),
          );
        }
      }
      // Posting updates only existing RFCДляОплаты rows; it never creates one
      // (the dump's `Если МенЗап.Выбран()` guard, ObjectModule.bsl:320).
      for (const rfcId of [...wanted].sort()) {
        const key = rfcPaymentKey(tenantId, rfcId);
        const link = draft.get(key);
        if (link === undefined || link.payslipId === payslipId) {
          continue;
        }
        draft.set(
          key,
          Object.freeze({ ...link, payslipId }),
        );
        changes.push(
          Object.freeze({
            rfcId,
            kind: "linked" as const,
            previousPayslipId: link.payslipId,
            payslipId,
          }),
        );
      }
      recordChanges(transaction, changes);
      return Object.freeze(changes);
    },
    clearPostedLinks: async (
      transaction: PayrollRfcPaymentTransaction,
      input: {
        readonly tenantId: string;
        readonly payslipId: string;
      },
    ) => {
      checkFault("clearPostedLinks");
      const tenantId = requireId(input.tenantId, "tenantId");
      const payslipId = requireId(input.payslipId, "payslipId");
      const draft = draftFor(transaction);
      const changes: PayrollRfcPaymentChange[] = [];
      for (const [key, link] of [...draft]) {
        if (link.tenantId === tenantId && link.payslipId === payslipId) {
          draft.set(key, Object.freeze({ ...link, payslipId: null }));
          changes.push(
            Object.freeze({
              rfcId: link.rfcId,
              kind: "cleared" as const,
              previousPayslipId: payslipId,
              payslipId: null,
            }),
          );
        }
      }
      recordChanges(transaction, changes);
      return Object.freeze(changes);
    },
  });
}

export function createSequentialPayrollIdGenerator(
  prefix = "payslip",
): IdGenerator {
  const safePrefix = requireId(prefix, "prefix");
  let counter = 0;
  return () => {
    counter += 1;
    return `${safePrefix}-${counter}`;
  };
}

// ---------------------------------------------------------------------------
// Composition root
// ---------------------------------------------------------------------------

// START_CONTRACT: createPayrollCalculation
// INPUTS: Injected transaction manager, clock, logger, id generator and employee/rate/time/leave/
//         calendar/ledger/RFC payment-register ports.
// OUTPUTS: PayslipService, PayrollCalculator, BonusAllocator and VacationPayService.
// ERRORS: PAYROLLCALCULATION_INVALID_INPUT for a malformed dependency object; typed domain
//         errors from the calculator, ports and transaction manager.
// END_CONTRACT: createPayrollCalculation
export function createPayrollCalculation(
  dependencies: PayrollCalculationDependencies,
): PayrollCalculation {
  const base = validateDependencies(dependencies);
  const logger = base.logger;
  const ids = base.ids;
  const bonusAllocator = createBonusAllocator(logger);
  const vacationPay = createVacationPayService(logger, ids);
  const calculator = createPayrollCalculator({
    logger,
    ids,
    bonusAllocator,
    vacationPay,
  });
  const runtime: PayrollRuntime = Object.freeze({
    ...base,
    calculator,
  });
  return Object.freeze({
    payslips: createPayslipService(runtime),
    calculator,
    bonusAllocator,
    vacationPay,
  });
}
