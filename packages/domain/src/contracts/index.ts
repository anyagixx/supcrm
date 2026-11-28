// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Manage contracts, dated client hour rates, employee rates, partner rates and cloud pricing.
// SCOPE: Tenant-scoped, versioned contract aggregate (dump-derived description, type, validity
//        period, client owner, subscription hours, manager percentage, source number/code/UUID,
//        soft deletion); dated client-hour, employee, partner and cloud price records keyed by an
//        effective date-only value; effective-rate resolution that selects the latest rate not
//        later than an explicitly supplied business date and returns an explicit typed missing
//        result otherwise; client-hour/cloud resolution is client-scoped (the whole counterparty,
//        not one contract), while employee and partner resolution are scoped to that
//        employee/counterparty (INFO-1); exact bigint-backed decimal arithmetic with documented
//        rounding points for hour amounts, percentage fees and multi-line bills; canonical M-003
//        13-permission authorization that hides rates from clients and from non-finance internal
//        surfaces; async repository ports with a client-scoped counterparty read, transactional
//        multi-entity writes, optimistic versioning, idempotent upsert by source key and in-memory
//        adapters for tests. Contract writes replace the full normalised contract field set; rate
//        upserts are patches: an omitted employee/client-rate resource preserves the stored value,
//        an explicit null clears a nullable client cloud cost, and an explicit "0" writes zero. New
//        rate rows default omitted resources to zero/null. All financial values are normalised to
//        the dump column scale on write and compared with compareDecimal (value-wise).
// DEPENDS: M-002 Decimal/Money/UtcTimestamp/Clock/DatabaseLogger/IdGenerator conventions (imported
//          as pure helpers; no PostgreSQL driver); M-003 canonical roles and 13-permission
//          vocabulary structurally mirrored so no Node-only identity code enters this module;
//          M-010 counterparty/client ids and M-011 employee ids as opaque references validated
//          through injected ports; M-014 enum values are referenced by their dump names only.
//          No direct PostgreSQL, filesystem or Node-only imports: persistence, clock, id
//          generation, business time, logging and reference existence are injected.
// LINKS: docs/modules/M-013.xml; docs/verification/V-M-013.xml; UC-002, UC-013, UC-014, ADR-1.
// END_MODULE_CONTRACT

// START_MODULE_MAP
// ContractService -> contract create/upsert/update/read/soft-delete with permission projection and a contract+rate summary.
// RateResolver -> effective-date resolution for client-hour, employee, partner and cloud prices.
// ClientRateService/EmployeeRateService/PartnerRateService -> authorized dated-rate listing and idempotent upsert.
// Contract -> versioned contract aggregate derived from Catalog.Договоры.
// ClientHourRate -> dated client hour and cloud cost row derived from Договоры.СтоимостьКлиентскогоЧаса.
// EmployeeRate -> dated executor/responsible/trainee/fixed/RFC rates derived from Register.СтавкиСотрудников.
// PartnerRate -> dated partner rate derived from Register.ПартнерскаяСтавка.
// computeHourAmount/applyPercentage/calculateClientBill/roundDecimal -> exact decimal money helpers with explicit rounding points.
// ContractRepository/ClientHourRateRepository/EmployeeRateRepository/PartnerRateRepository -> async persistence ports.
// ContractsTransactionManager -> all-or-nothing unit of work; the in-memory adapter clones and swaps state.
// createInMemoryContractsRatesStore -> deterministic test adapter with commit/rollback snapshots.
// createContractsBusinessTimePort -> Intl-backed business date behind an injected port.
// createContractsRates -> composition root over injected transactions, clock, logger, ids and reference ports.
// END_MODULE_MAP

// START_CHANGE_SUMMARY
// 2026-11-28 | M-013 review fixes (MEDIUM-1/2/3, LOW-1/2/3/4, INFO-1/2):
// - Catalog.Договоры.Description (String 75, DefaultPresentation=AsDescription, first InputByString
//   field) is now modelled as a required, validated contract `description` (1..75 characters,
//   no surrounding whitespace/control characters) on create/update/upsert and is always projected;
//   it is the catalog's human identity and is never redacted.
// - Contract listing is scope-correct (MEDIUM-1): internal actors keep tenant listing; client
//   actors use the new client-scoped ContractRepository.listByCounterparty(counterpartyId), whose
//   adapter resolves the owning tenant from its repository scope, and the counterparty filter is
//   still applied. INFO-1: client-hour rate resolution remains client-scoped, not contract-scoped.
// - Rate upserts use patch semantics consistent with UpdateContractInput (MEDIUM-2): omitted
//   employee/client-rate resources preserve the stored value; explicit null clears a nullable
//   client cloud cost; explicit "0" writes zero. New rows still default omitted resources to
//   zero/null. Replace-vs-patch is documented in MODULE_CONTRACT.
// - Decimal values are compared with compareDecimal and normalised to the dump column scale on
//   write (LOW-3), so "12.5" and "12.50" are the same no-op value across contract, client,
//   employee and partner upserts.
// - Client-hour rate and manager-percentage visibility no longer accepts taxId:read (LOW-1);
//   only the finance/management `rate:read` and payroll `payroll:read` surfaces can see them.
// - Transaction failures crossing the injected unit of work are wrapped as
//   CONTRACTSRATES_TRANSACTION_FAILED with the raw cause retained but never logged (LOW-2), so the
//   declared vocabulary and behaviour agree.
// - START_CONTRACT error lists are aligned with the codes actually thrown (LOW-4).
// - INFO-2 deferred: a bulk per-client latest-rate surface (one query for many clients) is
//   intentionally not added; single-client resolution plus per-client/per-contract listing remain
//   the supported reads.
// 2026-11-28 | M-013 initial implementation. Dump evidence (read-only sup_conf_xml):
// - Catalog.Договоры is a non-hierarchical (HierarchyFoldersAndItems) catalog owned by
//   Catalog.Контрагенты (Owners), CodeLength 9, DescriptionLength 75. Attributes: ДатаНачала
//   (date-only, legacy duplicate of the validity start), Номер (string 50), ТипДоговора ->
//   Enum.ТипыДоговора (Разработка1С, РазработкаСайта, ПродвижениеSEO, Консультация, Дизайн,
//   Прочее, Техподдержка), Подписант -> Catalog.Сотрудники, Фирма -> Catalog.Организации,
//   ДатаНачалаДействия / ДатаОкончанияДействия (date-only), АбонентскиеЧасы (decimal 15,2, any
//   sign), ВыставлятьЧасыРуководителяПроекта (boolean), ПроцентРуководителяПроекта (decimal 5,2,
//   nonnegative). Tabular section СтоимостьКлиентскогоЧаса (LineNumberLength 5) with Дата
//   (date-only), Ставка (15,2), СтоимостьПользователяВОблаке (15,2), Комментарий (250),
//   СтоимостьВРамкахЛимита (15,2), СтоимостьСверхЛимита (15,2). This tabular section is the table
//   the active BSL reads (ОбщийЗадачи.ПоулчитьСтоимостьКлиентскогоЧаса selects MAX(Дата) filtered
//   by т.Дата <= &Дата per owner) and therefore backs client hour and cloud pricing here.
// - Register.СтавкиСотрудников (Periodicity Day, Independent) dimensions Сотрудник ->
//   Catalog.Сотрудники; resources СтавкаИсполнителя (6,2 nonnegative), СтавкаОтветственного
//   (6,2 nonnegative), СтавкаСтажера (6,2 any), ФиксированнаяОплата (15,2 nonnegative),
//   СтавкаПоRFC (10,2 any), Комментарий (512).
// - Register.ПартнерскаяСтавка (Periodicity Day, Independent) dimension Контрагент ->
//   Catalog.Контрагенты; resource Ставка (4,2 nonnegative).
// - Register.СтоимостьКлиентскогоЧаса (Periodicity Day) also exists with the same Ставка and
//   СтоимостьПользованияВОблаке resources; the active BSL reads the catalog tabular section, so
//   the register is treated as the legacy/duplicate source and is not modeled separately.
// - Catalog.Сервера.Стоимость (10,2 nonnegative) is a static server cost without an effective
//   date; it is not a dated rate and is deferred (see below).
// - Catalog.УчетныеЗаписиОблаков has no price attribute (only server, client, user, dates, active
//   flag, technical flag, pay-via-other-account and the ПраваНаСервере tabular section); it is an
//   account/assignment record, not pricing, so cloud pricing uses the dated
//   СтоимостьПользователяВОблаке value of the effective client rate row.
// - Canonical M-003 permissions are mirrored exactly (13); ad-hoc permission strings fail closed.
//   Clients never receive client-hour, employee, partner or cloud cost values (contract summary
//   redacts the rate). Client hour reads require an internal finance surface; employee rates
//   require payroll:read; client/partner/cloud rates require rate:read or payroll:read.
// - Cloud pricing is read only from the row that is effective on the business date: when that
//   row has no СтоимостьПользователяВОблаке value the result is
//   NO_CLOUD_PRICE_ON_EFFECTIVE_RATE; an older row is never substituted silently.
// - Contract refinement under the approved implementation policy: the canonical
//   INVALID_INPUT/POLICY_VIOLATION codes are kept and NOT_FOUND, UNKNOWN_REFERENCE,
//   VERSION_CONFLICT, DUPLICATE_SOURCE and TRANSACTION_FAILED were added so callers can act on each
//   condition. The legacy zero fallback (ЕСТЬNULL(..., 0)) is deliberately not preserved: the
//   module contract and V-M-013 require an explicit typed missing-rate result, never zero or today.
// - Deliberately deferred dump fields/sections (documented, never invented): Договоры.ДатаНачала
//   (legacy duplicate of ДатаНачалаДействия), tabular line numbers, the duplicate
//   Register.СтоимостьКлиентскогоЧаса, Catalog.Сервера.Стоимость (undated server cost), cloud
//   accounts (Сервер/СотрудникКлиент/Пользователь/Логин/Пароль/Активен/ПраваНаСервере/
//   ДатаНачалаПользования/ДатаОкончанияПользования/ОплатаПоДругойЗаписи/Техническая), and all
//   binary or credential artifacts. Currency is a composition option defaulting to RUB because the
//   dump stores currency-less numbers.
// END_CHANGE_SUMMARY

import {
  SYSTEM_CLOCK,
  addMoney,
  compareDecimal,
  createMoney,
  decimalFromParts,
  divideDecimal,
  formatDecimal,
  multiplyDecimal,
  parseDecimal,
  toUtcTimestamp,
} from "../../../data/src/foundation/index";
import type {
  Clock,
  DatabaseLogger,
  Decimal,
  IdGenerator,
  Money,
  UtcTimestamp,
} from "../../../data/src/foundation/index";

// ---------------------------------------------------------------------------
// Typed errors
// ---------------------------------------------------------------------------

export type ContractsRatesErrorCode =
  | "CONTRACTSRATES_INVALID_INPUT"
  | "CONTRACTSRATES_POLICY_VIOLATION"
  | "CONTRACTSRATES_NOT_FOUND"
  | "CONTRACTSRATES_UNKNOWN_REFERENCE"
  | "CONTRACTSRATES_VERSION_CONFLICT"
  | "CONTRACTSRATES_DUPLICATE_SOURCE"
  | "CONTRACTSRATES_TRANSACTION_FAILED";

export interface ContractsRatesErrorOptions {
  readonly field?: string;
  readonly cause?: unknown;
}

export class ContractsRatesError extends Error {
  readonly code: ContractsRatesErrorCode;
  readonly field: string | undefined;
  override readonly cause: unknown;

  constructor(
    code: ContractsRatesErrorCode,
    message: string,
    options: ContractsRatesErrorOptions = {},
  ) {
    super(message);
    this.name = new.target.name;
    this.code = code;
    this.field = options.field;
    this.cause = options.cause;
  }
}

export function isContractsRatesError(
  value: unknown,
): value is ContractsRatesError {
  return value instanceof ContractsRatesError;
}

function failInvalid(field: string, requirement: string): never {
  throw new ContractsRatesError(
    "CONTRACTSRATES_INVALID_INPUT",
    `${field} ${requirement}`,
    { field },
  );
}

function failPolicy(
  message: string,
  field = "permission",
  reason = "policy",
): never {
  throw new ContractsRatesError(
    "CONTRACTSRATES_POLICY_VIOLATION",
    message,
    { field, cause: reason },
  );
}

function failNotFound(entity: string, field = "id"): never {
  throw new ContractsRatesError(
    "CONTRACTSRATES_NOT_FOUND",
    `${entity} was not found.`,
    { field },
  );
}

function failUnknownReference(field: string, entity: string): never {
  throw new ContractsRatesError(
    "CONTRACTSRATES_UNKNOWN_REFERENCE",
    `${field} must reference an existing ${entity}.`,
    { field },
  );
}

function failVersionConflict(
  entity: string,
  expected: bigint,
  actual: bigint,
): never {
  throw new ContractsRatesError(
    "CONTRACTSRATES_VERSION_CONFLICT",
    `${entity} was modified concurrently; reload and retry with the current version.`,
    { field: "expectedVersion", cause: { expected, actual } },
  );
}

function failDuplicateSource(sourceCode: string): never {
  throw new ContractsRatesError(
    "CONTRACTSRATES_DUPLICATE_SOURCE",
    "sourceCode must be unique within the tenant.",
    { field: "sourceCode", cause: sourceCode },
  );
}

// ---------------------------------------------------------------------------
// Canonical M-003 authority vocabulary (structurally mirrored)
// ---------------------------------------------------------------------------

/**
 * Exact canonical M-003 identity permission vocabulary. This module accepts no
 * other permission string: an unknown or ad-hoc value (for example
 * employeeRate:read or rate:write) fails closed with
 * CONTRACTSRATES_POLICY_VIOLATION. The vocabulary is mirrored instead of
 * imported because M-003 pulls Node-only credential code into the module graph.
 */
export const CONTRACTS_RATES_PERMISSIONS = Object.freeze([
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

export type ContractsRatesPermission =
  (typeof CONTRACTS_RATES_PERMISSIONS)[number];

const PERMISSION_SET: ReadonlySet<string> = new Set(
  CONTRACTS_RATES_PERMISSIONS,
);

/** Canonical M-003 role grants, mirrored so no role acquires extra authority. */
const ROLE_PERMISSIONS: Readonly<
  Record<string, readonly ContractsRatesPermission[]>
> = Object.freeze({
  administrator: CONTRACTS_RATES_PERMISSIONS,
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

/** Internal roles allowed to write dated rates (finance/management surface). */
const RATE_WRITE_ROLES: ReadonlySet<string> = new Set([
  "manager",
  "administrator",
]);

export interface ContractsRatesActor {
  readonly id: string;
  readonly kind: "internal" | "client";
  /** Internal users carry the tenant id; client users carry their counterparty id. */
  readonly employerId: string;
  readonly roles: readonly string[];
  readonly permissions: readonly string[];
}

// ---------------------------------------------------------------------------
// Dump-derived value sets and aggregates
// ---------------------------------------------------------------------------

/** Exact Enum.ТипыДоговора value names from the dump, in declaration order. */
export const CONTRACT_TYPES = Object.freeze([
  "Разработка1С",
  "РазработкаСайта",
  "ПродвижениеSEO",
  "Консультация",
  "Дизайн",
  "Прочее",
  "Техподдержка",
] as const);

export type ContractType = (typeof CONTRACT_TYPES)[number];

const CONTRACT_TYPE_SET: ReadonlySet<string> = new Set(CONTRACT_TYPES);

export type RateKind = "clientHour" | "employee" | "partner" | "cloud";

export interface Contract {
  readonly id: string;
  readonly tenantId: string;
  readonly version: bigint;
  /** Owning client: Catalog.Договоры.Owners -> Catalog.Контрагенты. */
  readonly counterpartyId: string;
  /**
   * Catalog.Договоры.Description (String 75, DefaultPresentation=AsDescription): the
   * human identity of the contract in the catalog, required and non-secret.
   */
  readonly description: string;
  /** Catalog.Договоры.Номер (string 50). */
  readonly number: string;
  readonly type: ContractType;
  /** Catalog.Договоры.ДатаНачалаДействия, date-only. */
  readonly validityStart: string;
  /** Catalog.Договоры.ДатаОкончанияДействия, date-only. */
  readonly validityEnd: string;
  /** Catalog.Договоры.ВыставлятьЧасыРуководителяПроекта. */
  readonly billManagerHours: boolean;
  /** Catalog.Договоры.ПроцентРуководителяПроекта (percentage, 5,2, nonnegative). */
  readonly managerPercentage: Decimal;
  /** Catalog.Договоры.АбонентскиеЧасы (15,2). */
  readonly subscriptionHours: Decimal;
  /** Catalog.Договоры.Подписант -> Catalog.Сотрудники as an opaque reference. */
  readonly signerRef: string | null;
  /** Catalog.Договоры.Фирма -> Catalog.Организации as an opaque reference. */
  readonly organizationRef: string | null;
  readonly sourceCode: string | null;
  readonly sourceUuid: string | null;
  readonly isDeleted: boolean;
  readonly deletedAt: UtcTimestamp | null;
  readonly deletedBy: string | null;
  readonly createdAt: UtcTimestamp;
  readonly updatedAt: UtcTimestamp;
}

export interface ContractView {
  readonly id: string;
  readonly counterpartyId: string;
  /** Catalog.Договоры.Description; always visible, it is the human identity. */
  readonly description: string;
  readonly number: string;
  readonly type: ContractType;
  readonly validityStart: string;
  readonly validityEnd: string;
  readonly subscriptionHours: string;
  /** Internal finance/management projection only. */
  readonly billManagerHours?: boolean;
  /** Internal finance/management projection only. */
  readonly managerPercentage?: string;
  readonly signerRef?: string | null;
  readonly organizationRef?: string | null;
  readonly sourceCode?: string | null;
  readonly sourceUuid?: string | null;
  readonly isDeleted: boolean;
  readonly deletedAt: UtcTimestamp | null;
  readonly createdAt: UtcTimestamp;
  readonly updatedAt: UtcTimestamp;
  readonly redactedFields: readonly string[];
}

export interface ClientHourRate {
  readonly id: string;
  readonly tenantId: string;
  readonly version: bigint;
  readonly contractId: string;
  /** Contract owner (Catalog.Контрагенты); the rate is effective for this client. */
  readonly clientId: string;
  /** Catalog tabular row Дата, date-only. */
  readonly effectiveDate: string;
  /** Ставка (15,2). */
  readonly hourRate: Decimal;
  /** СтоимостьПользователяВОблаке (15,2). */
  readonly cloudUserCost: Decimal | null;
  /** СтоимостьВРамкахЛимита (15,2). */
  readonly cloudWithinLimitCost: Decimal | null;
  /** СтоимостьСверхЛимита (15,2). */
  readonly cloudOverLimitCost: Decimal | null;
  /** Комментарий (250). */
  readonly comment: string | null;
  readonly createdAt: UtcTimestamp;
  readonly updatedAt: UtcTimestamp;
}

export interface EmployeeRate {
  readonly id: string;
  readonly tenantId: string;
  readonly version: bigint;
  readonly employeeId: string;
  /** Register period (Periodicity Day), date-only. */
  readonly effectiveDate: string;
  /** СтавкаИсполнителя (6,2, nonnegative). */
  readonly executorRate: Decimal;
  /** СтавкаОтветственного (6,2, nonnegative). */
  readonly responsibleRate: Decimal;
  /** СтавкаСтажера (6,2). */
  readonly traineeRate: Decimal;
  /** ФиксированнаяОплата (15,2, nonnegative). */
  readonly fixedPay: Decimal;
  /** СтавкаПоRFC (10,2). */
  readonly rfcRate: Decimal;
  /** Комментарий (512). */
  readonly comment: string | null;
  readonly createdAt: UtcTimestamp;
  readonly updatedAt: UtcTimestamp;
}

export interface PartnerRate {
  readonly id: string;
  readonly tenantId: string;
  readonly version: bigint;
  readonly counterpartyId: string;
  /** Register period (Periodicity Day), date-only. */
  readonly effectiveDate: string;
  /** Ставка (4,2, nonnegative). */
  readonly rate: Decimal;
  readonly createdAt: UtcTimestamp;
  readonly updatedAt: UtcTimestamp;
}

export interface ClientHourRateView {
  readonly id: string;
  readonly contractId: string;
  readonly clientId: string;
  readonly effectiveDate: string;
  readonly hourRate: string;
  readonly cloudUserCost: string | null;
  readonly cloudWithinLimitCost: string | null;
  readonly cloudOverLimitCost: string | null;
  readonly comment: string | null;
  readonly createdAt: UtcTimestamp;
  readonly updatedAt: UtcTimestamp;
}

export interface EmployeeRateView {
  readonly id: string;
  readonly employeeId: string;
  readonly effectiveDate: string;
  readonly executorRate: string;
  readonly responsibleRate: string;
  readonly traineeRate: string;
  readonly fixedPay: string;
  readonly rfcRate: string;
  readonly comment: string | null;
  readonly createdAt: UtcTimestamp;
  readonly updatedAt: UtcTimestamp;
}

export interface PartnerRateView {
  readonly id: string;
  readonly counterpartyId: string;
  readonly effectiveDate: string;
  readonly rate: string;
  readonly createdAt: UtcTimestamp;
  readonly updatedAt: UtcTimestamp;
}

export interface CloudPriceView {
  readonly clientId: string;
  readonly contractId: string;
  readonly effectiveDate: string;
  readonly userCost: string;
  readonly withinLimitCost: string | null;
  readonly overLimitCost: string | null;
}

// ---------------------------------------------------------------------------
// Commands and resolution results
// ---------------------------------------------------------------------------

export interface CreateContractInput {
  readonly counterpartyId: string;
  /** Catalog.Договоры.Description (String 75); required human identity, 1..75 characters. */
  readonly description: string;
  readonly number: string;
  readonly type: ContractType;
  readonly validityStart: string;
  readonly validityEnd: string;
  readonly billManagerHours?: boolean;
  /** Percentage string such as "12.5"; at most 5 digits and 2 fraction digits, nonnegative. */
  readonly managerPercentage?: string;
  /** Exact decimal string; at most 15 digits and 2 fraction digits. */
  readonly subscriptionHours?: string;
  readonly signerRef?: string | null;
  readonly organizationRef?: string | null;
  /** 1C code (CodeLength 9). */
  readonly sourceCode?: string | null;
  readonly sourceUuid?: string | null;
}

export interface UpdateContractInput {
  readonly contractId: string;
  readonly expectedVersion: bigint;
  readonly counterpartyId?: string;
  readonly description?: string;
  readonly number?: string;
  readonly type?: ContractType;
  readonly validityStart?: string;
  readonly validityEnd?: string;
  readonly billManagerHours?: boolean;
  readonly managerPercentage?: string;
  readonly subscriptionHours?: string;
  readonly signerRef?: string | null;
  readonly organizationRef?: string | null;
  readonly sourceCode?: string | null;
  readonly sourceUuid?: string | null;
}

export interface SoftDeleteContractInput {
  readonly contractId: string;
  readonly expectedVersion: bigint;
}

export interface ListContractsOptions {
  readonly includeDeleted?: boolean;
}

/**
 * Client-hour rate upsert patch. On an existing (tenant, contract, effectiveDate)
 * row an omitted field preserves the stored value, `null` clears a nullable cloud
 * cost, and a string writes an explicit value (including "0"). A new row requires
 * `hourRate` and defaults omitted cloud costs/comment to null.
 */
export interface ClientHourRateInput {
  readonly contractId: string;
  readonly effectiveDate: string;
  /**
   * Required when creating a new dated row; omitted on an existing natural key
   * preserves the stored hour rate (patch semantics).
   */
  readonly hourRate?: string;
  /** Omitted preserves, null explicitly clears, a string writes the cloud cost. */
  readonly cloudUserCost?: string | null;
  readonly cloudWithinLimitCost?: string | null;
  readonly cloudOverLimitCost?: string | null;
  readonly comment?: string | null;
}

/**
 * Employee-rate upsert patch. Omitted resources preserve the stored value; an
 * explicit value (including "0") writes it. A new row defaults omitted resources
 * and comment to zero/null.
 */
export interface EmployeeRateInput {
  readonly employeeId: string;
  readonly effectiveDate: string;
  readonly executorRate?: string;
  readonly responsibleRate?: string;
  readonly traineeRate?: string;
  readonly fixedPay?: string;
  readonly rfcRate?: string;
  readonly comment?: string | null;
}

export interface PartnerRateInput {
  readonly counterpartyId: string;
  readonly effectiveDate: string;
  readonly rate: string;
}

/** Bundle seed for a new contract; the contract id is assigned by the transaction. */
export type ClientHourRateSeedInput = Omit<
  ClientHourRateInput,
  "contractId" | "hourRate"
> & {
  readonly hourRate: string;
};

export interface ContractWithRatesInput {
  readonly contract: CreateContractInput;
  readonly clientRates?: readonly ClientHourRateSeedInput[];
}

export interface ContractWithRatesResult {
  readonly contract: ContractView;
  readonly clientRates: readonly ClientHourRateView[];
}

export interface ContractSummaryInput {
  readonly contractId: string;
  /** Explicit business date; there is deliberately no default to "today". */
  readonly businessDate: string;
}

export interface ContractRateSummary {
  readonly contract: ContractView;
  readonly businessDate: string;
  /** Null when no effective rate exists or the actor may not see rate values. */
  readonly clientHourRate: ClientHourRateView | null;
  readonly rateFound: boolean;
  readonly redactedFields: readonly string[];
}

export interface RateResolutionInput {
  readonly scopeId: string;
  /** Explicit business date; there is deliberately no default to "today". */
  readonly businessDate: string;
}

export interface RateFound<TKind extends RateKind, TRate> {
  readonly found: true;
  readonly kind: TKind;
  readonly businessDate: string;
  readonly rate: TRate;
}

export interface RateMissing<TKind extends RateKind> {
  readonly found: false;
  readonly kind: TKind;
  readonly businessDate: string;
  readonly scopeId: string;
  readonly reason: "NO_EFFECTIVE_RATE";
}

export type RateResolution<TKind extends RateKind, TRate> =
  | RateFound<TKind, TRate>
  | RateMissing<TKind>;

export interface CloudPriceFound {
  readonly found: true;
  readonly kind: "cloud";
  readonly businessDate: string;
  readonly price: CloudPriceView;
}

export interface CloudPriceMissing {
  readonly found: false;
  readonly kind: "cloud";
  readonly businessDate: string;
  readonly scopeId: string;
  readonly reason:
    | "NO_EFFECTIVE_RATE"
    | "NO_CLOUD_PRICE_ON_EFFECTIVE_RATE";
}

export type CloudPriceResolution = CloudPriceFound | CloudPriceMissing;

// ---------------------------------------------------------------------------
// Money helpers: exact decimals with explicit rounding points
// ---------------------------------------------------------------------------

// START_CONTRACT: roundDecimal
// INPUTS: A branded Decimal, a non-negative integer scale and the fixed half-away-from-zero mode.
// OUTPUTS: A Decimal at exactly the requested scale; no binary float ever participates.
// ERRORS: CONTRACTSRATES_INVALID_INPUT for an unsupported mode or scale.
// END_CONTRACT: roundDecimal
/**
 * Round an exact Decimal to `scale` fraction digits.
 *
 * Rounding point: this is the only implicit-precision operation in the module
 * and it is always explicit at the call site. `half-away-from-zero` is used
 * (commercial rounding): a discarded remainder of at least half a unit rounds
 * away from zero, smaller remainders are truncated. Binary floats never occur.
 */
export function roundDecimal(
  value: Decimal,
  scale: number,
  mode: "half-away-from-zero" = "half-away-from-zero",
): Decimal {
  if (mode !== "half-away-from-zero") {
    failInvalid("mode", "must be half-away-from-zero.");
  }
  if (!Number.isInteger(scale) || scale < 0 || scale > 1_000) {
    failInvalid("scale", "must be an integer from 0 through 1000.");
  }
  if (value.scale <= scale) {
    return decimalFromParts(
      value.coefficient * 10n ** BigInt(scale - value.scale),
      scale,
    );
  }
  const divisor = 10n ** BigInt(value.scale - scale);
  const negative = value.coefficient < 0n;
  const absolute = negative ? -value.coefficient : value.coefficient;
  const quotient = absolute / divisor;
  const remainder = absolute % divisor;
  const rounded = remainder * 2n >= divisor ? quotient + 1n : quotient;
  return decimalFromParts(negative ? -rounded : rounded, scale);
}

function toDecimal(value: Decimal | string, field: string): Decimal {
  if (typeof value === "string") {
    try {
      return parseDecimal(value);
    } catch {
      failInvalid(
        field,
        "must be a plain decimal string without exponents, whitespace or non-finite values.",
      );
    }
  }
  if (
    value === null ||
    typeof value !== "object" ||
    typeof value.coefficient !== "bigint" ||
    !Number.isInteger(value.scale)
  ) {
    failInvalid(field, "must be a Decimal or plain decimal string.");
  }
  return value;
}

// START_CONTRACT: computeHourAmount
// INPUTS: Non-negative exact hours and a dated rate as Decimal or plain decimal strings.
// OUTPUTS: Currency-checked Money rounded once to 2 fraction digits (half away from zero).
// ERRORS: CONTRACTSRATES_INVALID_INPUT for malformed decimals or a negative hour count; a
//         DATABASEFOUNDATION_INVALID_INPUT from createMoney is propagated for an invalid currency.
// END_CONTRACT: computeHourAmount
/**
 * Exact hour amount with one explicit money rounding point.
 * `hours` must be nonnegative; the product is rounded once to 2 fraction digits
 * (half away from zero) and returned as currency-checked Money.
 */
export function computeHourAmount(
  hours: Decimal | string,
  rate: Decimal | string,
  currency = "RUB",
): Money {
  const exactHours = toDecimal(hours, "hours");
  const exactRate = toDecimal(rate, "rate");
  if (compareDecimal(exactHours, parseDecimal("0")) < 0) {
    failInvalid("hours", "must not be negative.");
  }
  const product = multiplyDecimal(exactHours, exactRate);
  return createMoney(roundDecimal(product, 2), currency);
}

// START_CONTRACT: applyPercentage
// INPUTS: Currency-checked Money and a non-negative exact percentage (12.5 means 12.5%).
// OUTPUTS: Money rounded once to 2 fraction digits after exact multiply/divide by 100.
// ERRORS: CONTRACTSRATES_INVALID_INPUT for malformed decimals or a negative percentage; a
//         DATABASEFOUNDATION_INVALID_INPUT from the Money helpers is propagated for invalid money.
// END_CONTRACT: applyPercentage
/**
 * Apply a percentage (12.5 means 12.5%) to a money amount.
 * The exact product is divided by 100 and rounded once to 2 fraction digits
 * (half away from zero). This is the documented, deterministic percentage point.
 */
export function applyPercentage(amount: Money, percentage: Decimal | string): Money {
  const exactPercentage = toDecimal(percentage, "percentage");
  if (compareDecimal(exactPercentage, parseDecimal("0")) < 0) {
    failInvalid("percentage", "must not be negative.");
  }
  const exact = divideDecimal(
    multiplyDecimal(amount.amount, exactPercentage),
    parseDecimal("100"),
  );
  return createMoney(roundDecimal(exact, 2), amount.currency);
}

export interface ClientBillLine {
  readonly hours: Decimal | string;
  readonly rate: Decimal | string;
}

export interface ClientBill {
  readonly currency: string;
  readonly lines: readonly Money[];
  readonly total: Money;
}

// START_CONTRACT: calculateClientBill
// INPUTS: One or more hours/rate lines and a currency.
// OUTPUTS: Per-line Money (one 2-digit rounding point each) and the exact sum of the rounded lines.
// ERRORS: CONTRACTSRATES_INVALID_INPUT for an empty/malformed line list; the
//         CONTRACTSRATES_INVALID_INPUT / DATABASEFOUNDATION_INVALID_INPUT errors raised by
//         computeHourAmount are propagated per line.
// END_CONTRACT: calculateClientBill
/**
 * Compute a multi-line client bill. Each line is rounded once to 2 fraction
 * digits (the explicit per-line money rounding point) and the total is the
 * exact sum of the rounded lines. The sum never uses binary floats.
 */
export function calculateClientBill(
  lines: readonly ClientBillLine[],
  currency = "RUB",
): ClientBill {
  if (!Array.isArray(lines) || lines.length === 0) {
    failInvalid("lines", "must be a non-empty array.");
  }
  const amounts: Money[] = [];
  for (const line of lines) {
    if (line === null || typeof line !== "object") {
      failInvalid("line", "must be an object with hours and rate.");
    }
    amounts.push(computeHourAmount(line.hours, line.rate, currency));
  }
  const [first, ...rest] = amounts;
  if (first === undefined) {
    failInvalid("lines", "must be a non-empty array.");
  }
  let total = first;
  for (const amount of rest) {
    total = addMoney(total, amount);
  }
  return Object.freeze({
    currency,
    lines: Object.freeze(amounts),
    total,
  });
}

// ---------------------------------------------------------------------------
// Injected ports
// ---------------------------------------------------------------------------

/** Driver-neutral contract persistence boundary; a PostgreSQL adapter can implement it later. */
export interface ContractRepository {
  readonly findById: (id: string) => Promise<Contract | null>;
  readonly findBySourceCode: (
    tenantId: string,
    sourceCode: string,
  ) => Promise<Contract | null>;
  readonly listByTenant: (tenantId: string) => Promise<readonly Contract[]>;
  /**
   * Client-scoped read: the adapter resolves the owning tenant from its repository
   * scope (tenant-bound connection / RLS session) and returns the contracts owned by
   * this counterparty. Counterparty ids reused across tenants fail closed.
   */
  readonly listByCounterparty: (
    counterpartyId: string,
  ) => Promise<readonly Contract[]>;
  readonly insert: (record: Contract) => Promise<void>;
  readonly save: (record: Contract, expectedVersion: bigint) => Promise<void>;
}

export interface ClientHourRateRepository {
  readonly findByNaturalKey: (
    tenantId: string,
    contractId: string,
    effectiveDate: string,
  ) => Promise<ClientHourRate | null>;
  readonly listByClient: (
    tenantId: string,
    clientId: string,
  ) => Promise<readonly ClientHourRate[]>;
  readonly listByContract: (
    tenantId: string,
    contractId: string,
  ) => Promise<readonly ClientHourRate[]>;
  readonly insert: (record: ClientHourRate) => Promise<void>;
  readonly save: (
    record: ClientHourRate,
    expectedVersion: bigint,
  ) => Promise<void>;
}

export interface EmployeeRateRepository {
  readonly findByNaturalKey: (
    tenantId: string,
    employeeId: string,
    effectiveDate: string,
  ) => Promise<EmployeeRate | null>;
  readonly listByEmployee: (
    tenantId: string,
    employeeId: string,
  ) => Promise<readonly EmployeeRate[]>;
  readonly insert: (record: EmployeeRate) => Promise<void>;
  readonly save: (
    record: EmployeeRate,
    expectedVersion: bigint,
  ) => Promise<void>;
}

export interface PartnerRateRepository {
  readonly findByNaturalKey: (
    tenantId: string,
    counterpartyId: string,
    effectiveDate: string,
  ) => Promise<PartnerRate | null>;
  readonly listByCounterparty: (
    tenantId: string,
    counterpartyId: string,
  ) => Promise<readonly PartnerRate[]>;
  readonly insert: (record: PartnerRate) => Promise<void>;
  readonly save: (
    record: PartnerRate,
    expectedVersion: bigint,
  ) => Promise<void>;
}

export interface ContractsRatesRepositories {
  readonly contracts: ContractRepository;
  readonly clientHourRates: ClientHourRateRepository;
  readonly employeeRates: EmployeeRateRepository;
  readonly partnerRates: PartnerRateRepository;
}

export interface ContractsTransaction extends ContractsRatesRepositories {
  readonly id: string;
}

/** PostgreSQL-ready unit of work; services never hold a pool. */
export interface ContractsTransactionManager {
  readonly run: <TResult>(
    operation: (transaction: ContractsTransaction) => Promise<TResult>,
  ) => Promise<TResult>;
}

/** Validates an opaque counterparty/client reference (M-010). */
export interface CounterpartyReferencePort {
  readonly exists: (input: {
    readonly tenantId: string;
    readonly counterpartyId: string;
  }) => Promise<boolean>;
}

/** Validates an opaque employee reference (M-011). */
export interface EmployeeReferencePort {
  readonly exists: (input: {
    readonly tenantId: string;
    readonly employeeId: string;
  }) => Promise<boolean>;
}

/** Validates an opaque organization reference. */
export interface OrganizationReferencePort {
  readonly exists: (input: {
    readonly tenantId: string;
    readonly organizationRef: string;
  }) => Promise<boolean>;
}

export function createInMemoryCounterpartyReferencePort(
  counterpartyIds: readonly string[],
): CounterpartyReferencePort {
  const known = requireKnownReferenceList(counterpartyIds, "counterpartyIds");
  return Object.freeze({
    exists: async (input: {
      readonly tenantId: string;
      readonly counterpartyId: string;
    }): Promise<boolean> => known.has(input.counterpartyId),
  });
}

export function createInMemoryEmployeeReferencePort(
  employeeIds: readonly string[],
): EmployeeReferencePort {
  const known = requireKnownReferenceList(employeeIds, "employeeIds");
  return Object.freeze({
    exists: async (input: {
      readonly tenantId: string;
      readonly employeeId: string;
    }): Promise<boolean> => known.has(input.employeeId),
  });
}

export function createInMemoryOrganizationReferencePort(
  organizationRefs: readonly string[],
): OrganizationReferencePort {
  const known = requireKnownReferenceList(organizationRefs, "organizationRefs");
  return Object.freeze({
    exists: async (input: {
      readonly tenantId: string;
      readonly organizationRef: string;
    }): Promise<boolean> => known.has(input.organizationRef),
  });
}

function requireKnownReferenceList(
  values: readonly string[],
  field: string,
): ReadonlySet<string> {
  if (!Array.isArray(values)) {
    failInvalid(field, "must be an array of strings.");
  }
  const known = new Set<string>();
  for (const value of values) {
    if (typeof value !== "string" || value.length === 0) {
      failInvalid(field, "must contain non-empty strings.");
    }
    known.add(value);
  }
  return known;
}

/** Permissive default used only when no reference port is injected. */
const ACCEPT_ALL_REFERENCE_PORT: CounterpartyReferencePort = Object.freeze({
  exists: async (): Promise<boolean> => true,
});

const ACCEPT_ALL_EMPLOYEE_REFERENCE_PORT: EmployeeReferencePort = Object.freeze({
  exists: async (): Promise<boolean> => true,
});

const ACCEPT_ALL_ORGANIZATION_REFERENCE_PORT: OrganizationReferencePort =
  Object.freeze({
    exists: async (): Promise<boolean> => true,
  });

// ---------------------------------------------------------------------------
// Business time port
// ---------------------------------------------------------------------------

export interface ContractsBusinessTimePort {
  readonly timeZone: string;
  readonly now: () => Date;
  /** Calendar date (YYYY-MM-DD) of the instant in the configured business zone. */
  readonly toBusinessDate: (instant?: Date) => string;
}

export interface CreateContractsBusinessTimePortOptions {
  readonly timeZone: string;
  readonly clock?: Clock;
}

export function createContractsBusinessTimePort(
  options: CreateContractsBusinessTimePortOptions,
): ContractsBusinessTimePort {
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
    });
  } catch {
    failInvalid("timeZone", "must be a valid IANA time zone.");
  }
  const clock = options.clock ?? SYSTEM_CLOCK;
  return Object.freeze({
    timeZone,
    now: (): Date => new Date(toUtcTimestamp(clock.now())),
    toBusinessDate: (instant?: Date): string => {
      const value = instant === undefined ? new Date(toUtcTimestamp(clock.now())) : requireDate(instant, "instant");
      const parts: Record<string, string> = {};
      for (const part of formatter.formatToParts(value)) {
        if (part.type !== "literal") {
          parts[part.type] = part.value;
        }
      }
      const year = requirePartNumber(parts.year, "year");
      const month = requirePartNumber(parts.month, "month");
      const day = requirePartNumber(parts.day, "day");
      return `${padNumber(year, 4)}-${padNumber(month, 2)}-${padNumber(day, 2)}`;
    },
  });
}

// ---------------------------------------------------------------------------
// Services
// ---------------------------------------------------------------------------

export interface ContractService {
  readonly createContract: (
    actor: ContractsRatesActor,
    input: CreateContractInput,
  ) => Promise<ContractView>;
  /** Idempotent create-or-update keyed by sourceCode when one is supplied. */
  readonly upsertContract: (
    actor: ContractsRatesActor,
    input: CreateContractInput,
  ) => Promise<ContractView>;
  readonly updateContract: (
    actor: ContractsRatesActor,
    input: UpdateContractInput,
  ) => Promise<ContractView>;
  readonly getContract: (
    actor: ContractsRatesActor,
    contractId: string,
  ) => Promise<ContractView>;
  readonly listContracts: (
    actor: ContractsRatesActor,
    options?: ListContractsOptions,
  ) => Promise<readonly ContractView[]>;
  readonly softDeleteContract: (
    actor: ContractsRatesActor,
    input: SoftDeleteContractInput,
  ) => Promise<ContractView>;
  /** Contract plus the client-hour rate effective on the supplied business date. */
  readonly getContractSummary: (
    actor: ContractsRatesActor,
    input: ContractSummaryInput,
  ) => Promise<ContractRateSummary>;
  /** Contract plus initial client-hour rates in one all-or-nothing transaction. */
  readonly createContractWithRates: (
    actor: ContractsRatesActor,
    input: ContractWithRatesInput,
  ) => Promise<ContractWithRatesResult>;
  readonly currentBusinessDate: () => string;
}

export interface RateResolver {
  readonly resolveClientHourRate: (
    actor: ContractsRatesActor,
    input: RateResolutionInput,
  ) => Promise<RateResolution<"clientHour", ClientHourRateView>>;
  readonly resolveCloudPrice: (
    actor: ContractsRatesActor,
    input: RateResolutionInput,
  ) => Promise<CloudPriceResolution>;
  readonly resolveEmployeeRate: (
    actor: ContractsRatesActor,
    input: RateResolutionInput,
  ) => Promise<RateResolution<"employee", EmployeeRateView>>;
  readonly resolvePartnerRate: (
    actor: ContractsRatesActor,
    input: RateResolutionInput,
  ) => Promise<RateResolution<"partner", PartnerRateView>>;
}

export interface ClientRateService {
  readonly upsertClientHourRate: (
    actor: ContractsRatesActor,
    input: ClientHourRateInput,
  ) => Promise<ClientHourRateView>;
  readonly listClientHourRates: (
    actor: ContractsRatesActor,
    clientId: string,
  ) => Promise<readonly ClientHourRateView[]>;
  readonly listContractRates: (
    actor: ContractsRatesActor,
    contractId: string,
  ) => Promise<readonly ClientHourRateView[]>;
}

export interface EmployeeRateService {
  readonly upsertEmployeeRate: (
    actor: ContractsRatesActor,
    input: EmployeeRateInput,
  ) => Promise<EmployeeRateView>;
  readonly listEmployeeRates: (
    actor: ContractsRatesActor,
    employeeId: string,
  ) => Promise<readonly EmployeeRateView[]>;
}

export interface PartnerRateService {
  readonly upsertPartnerRate: (
    actor: ContractsRatesActor,
    input: PartnerRateInput,
  ) => Promise<PartnerRateView>;
  readonly listPartnerRates: (
    actor: ContractsRatesActor,
    counterpartyId: string,
  ) => Promise<readonly PartnerRateView[]>;
}

export interface ContractsRates {
  readonly contracts: ContractService;
  readonly rates: RateResolver;
  readonly clientRates: ClientRateService;
  readonly employeeRates: EmployeeRateService;
  readonly partnerRates: PartnerRateService;
  /** Currency used by the exact Money helpers at the edges of this module. */
  readonly currency: string;
}

export interface CreateContractsRatesOptions {
  readonly transactions: ContractsTransactionManager;
  readonly clock?: Clock;
  readonly logger?: DatabaseLogger;
  readonly idGenerator?: IdGenerator;
  readonly businessTime?: ContractsBusinessTimePort;
  /** Used only when businessTime is omitted; defaults to Europe/Moscow. */
  readonly timeZone?: string;
  readonly counterparties?: CounterpartyReferencePort;
  readonly employees?: EmployeeReferencePort;
  readonly organizations?: OrganizationReferencePort;
  /** Currency for exact Money results; the dump stores currency-less amounts. */
  readonly currency?: string;
}

// ---------------------------------------------------------------------------
// Log markers
// ---------------------------------------------------------------------------

export const CONTRACTS_RATES_LOG_MARKERS = Object.freeze({
  validateContract:
    "[ContractsRates][ContractService][BLOCK_VALIDATE_CONTRACT]",
  selectEffectiveRate:
    "[ContractsRates][RateResolver][BLOCK_SELECT_EFFECTIVE_RATE]",
  createContract: "[ContractsRates][ContractService][BLOCK_CREATE_CONTRACT]",
  upsertContract: "[ContractsRates][ContractService][BLOCK_UPSERT_CONTRACT]",
  updateContract: "[ContractsRates][ContractService][BLOCK_UPDATE_CONTRACT]",
  softDeleteContract:
    "[ContractsRates][ContractService][BLOCK_SOFT_DELETE_CONTRACT]",
  projectContract:
    "[ContractsRates][ContractService][BLOCK_PROJECT_CONTRACT]",
  contractSummary:
    "[ContractsRates][ContractService][BLOCK_CONTRACT_SUMMARY]",
  upsertRate: "[ContractsRates][RateService][BLOCK_UPSERT_RATE]",
  listRates: "[ContractsRates][RateService][BLOCK_LIST_RATES]",
  commit: "[ContractsRates][ContractsUnitOfWork][BLOCK_COMMIT]",
  rollback: "[ContractsRates][ContractsUnitOfWork][BLOCK_ROLLBACK]",
});

// ---------------------------------------------------------------------------
// Validation helpers
// ---------------------------------------------------------------------------

const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_SOURCE_CODE_LENGTH = 9;
const MAX_DESCRIPTION_75 = 75;
const MAX_COMMENT_250 = 250;
const MAX_COMMENT_512 = 512;

function requirementRecord(value: unknown, field: string): Record<string, unknown> {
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
  if (
    typeof value !== "string" ||
    (!allowEmpty && value.length === 0) ||
    value.length > maxLength ||
    value !== value.trim() ||
    /[\u0000-\u001f\u007f]/.test(value)
  ) {
    failInvalid(
      field,
      `must be a non-empty string of at most ${maxLength} characters without surrounding whitespace or control characters.`,
    );
  }
  return value;
}

function requireId(value: unknown, field: string): string {
  return requireBoundedString(value, field, 128);
}

function optionalBoundedString(
  value: unknown,
  field: string,
  maxLength: number,
): string | null {
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value !== "string" || value.length > maxLength || value !== value.trim()) {
    failInvalid(field, `must be a string of at most ${maxLength} characters.`);
  }
  if (/[\u0000-\u001f\u007f]/.test(value)) {
    failInvalid(field, "must not contain control characters.");
  }
  return value;
}

function requireBoolean(value: unknown, field: string): boolean {
  if (typeof value !== "boolean") {
    failInvalid(field, "must be a boolean.");
  }
  return value;
}

function requireExpectedVersion(value: unknown): bigint {
  if (typeof value !== "bigint" || value < 1n) {
    failInvalid("expectedVersion", "must be a positive bigint.");
  }
  return value;
}

function requireDateOnly(value: unknown, field: string): string {
  if (typeof value !== "string" || !ISO_DATE_PATTERN.test(value)) {
    failInvalid(field, "must be a date-only string in YYYY-MM-DD format.");
  }
  const [yearText = "", monthText = "", dayText = ""] = value.split("-");
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    failInvalid(field, "must be a real calendar date.");
  }
  return value;
}

function requireContractType(value: unknown): ContractType {
  if (typeof value !== "string" || !CONTRACT_TYPE_SET.has(value)) {
    failInvalid("type", "must be one of the canonical Enum.ТипыДоговора values.");
  }
  return value as ContractType;
}

function requireSourceCode(value: unknown): string | null {
  if (value === undefined || value === null) {
    return null;
  }
  return requireBoundedString(value, "sourceCode", MAX_SOURCE_CODE_LENGTH);
}

function requireSourceUuid(value: unknown): string | null {
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value !== "string" || !UUID_PATTERN.test(value)) {
    failInvalid("sourceUuid", "must be a canonical UUID.");
  }
  return value.toLowerCase();
}

interface DecimalQualifiers {
  readonly digits: number;
  readonly fractionDigits: number;
  readonly nonNegative: boolean;
  readonly label: string;
}

const CLIENT_RATE_QUALIFIERS: DecimalQualifiers = Object.freeze({
  digits: 15,
  fractionDigits: 2,
  nonNegative: false,
  label: "decimal(15,2)",
});

const MANAGER_PERCENT_QUALIFIERS: DecimalQualifiers = Object.freeze({
  digits: 5,
  fractionDigits: 2,
  nonNegative: true,
  label: "decimal(5,2)",
});

const EMPLOYEE_RATE_QUALIFIERS: DecimalQualifiers = Object.freeze({
  digits: 6,
  fractionDigits: 2,
  nonNegative: true,
  label: "decimal(6,2)",
});

const EMPLOYEE_ANY_RATE_QUALIFIERS: DecimalQualifiers = Object.freeze({
  digits: 6,
  fractionDigits: 2,
  nonNegative: false,
  label: "decimal(6,2)",
});

const EMPLOYEE_FIXED_QUALIFIERS: DecimalQualifiers = Object.freeze({
  digits: 15,
  fractionDigits: 2,
  nonNegative: true,
  label: "decimal(15,2)",
});

const EMPLOYEE_RFC_QUALIFIERS: DecimalQualifiers = Object.freeze({
  digits: 10,
  fractionDigits: 2,
  nonNegative: false,
  label: "decimal(10,2)",
});

const PARTNER_RATE_QUALIFIERS: DecimalQualifiers = Object.freeze({
  digits: 4,
  fractionDigits: 2,
  nonNegative: true,
  label: "decimal(4,2)",
});

function checkDecimalQualifiers(
  decimal: Decimal,
  qualifiers: DecimalQualifiers,
  field: string,
): Decimal {
  if (decimal.scale > qualifiers.fractionDigits) {
    failInvalid(
      field,
      `must have at most ${qualifiers.fractionDigits} fraction digits (${qualifiers.label}); implicit rounding of inputs is not allowed.`,
    );
  }
  if (
    qualifiers.nonNegative &&
    compareDecimal(decimal, parseDecimal("0")) < 0
  ) {
    failInvalid(field, "must not be negative.");
  }
  const text = formatDecimal(decimal);
  const unsigned = text.startsWith("-") ? text.slice(1) : text;
  const integerPart = unsigned.split(".")[0] ?? "0";
  const significant = integerPart.replace(/^0+/, "") || "0";
  const allowedIntegerDigits = qualifiers.digits - qualifiers.fractionDigits;
  if (significant.length > allowedIntegerDigits) {
    failInvalid(
      field,
      `must have at most ${allowedIntegerDigits} integer digits (${qualifiers.label}).`,
    );
  }
  // Normalise to the dump column scale (the scale was validated above, so this is
  // an exact rescale and never an implicit round). "12.5" and "12.50" therefore
  // persist as the same value and later compareDecimal checks are meaningful.
  if (decimal.scale === qualifiers.fractionDigits) {
    return decimal;
  }
  return decimalFromParts(
    decimal.coefficient *
      10n ** BigInt(qualifiers.fractionDigits - decimal.scale),
    qualifiers.fractionDigits,
  );
}

function requireQualifiedDecimal(
  value: unknown,
  field: string,
  qualifiers: DecimalQualifiers,
): Decimal {
  if (typeof value !== "string") {
    failInvalid(
      field,
      `must be a plain decimal string matching ${qualifiers.label}; JS numbers are not accepted.`,
    );
  }
  let decimal: Decimal;
  try {
    decimal = parseDecimal(value);
  } catch {
    failInvalid(field, `must be a plain decimal string matching ${qualifiers.label}.`);
  }
  return checkDecimalQualifiers(decimal, qualifiers, field);
}

function optionalQualifiedDecimal(
  value: unknown,
  field: string,
  qualifiers: DecimalQualifiers,
): Decimal | null {
  if (value === undefined || value === null) {
    return null;
  }
  return requireQualifiedDecimal(value, field, qualifiers);
}

function requireComment(value: unknown, maxLength: number): string | null {
  return optionalBoundedString(value, "comment", maxLength);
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

// ---------------------------------------------------------------------------
// Authorization
// ---------------------------------------------------------------------------

function requireActor(value: unknown): ContractsRatesActor {
  const record = requirementRecord(value, "actor");
  const id = requireId(record.id, "actor.id");
  const kind = record.kind;
  if (kind !== "internal" && kind !== "client") {
    failInvalid("actor.kind", "must be internal or client.");
  }
  const employerId = requireId(record.employerId, "actor.employerId");
  if (!Array.isArray(record.roles)) {
    failInvalid("actor.roles", "must be an array.");
  }
  const roles: string[] = [];
  for (const role of record.roles) {
    roles.push(requireBoundedString(role, "actor.roles", 64));
  }
  if (!Array.isArray(record.permissions)) {
    failInvalid("actor.permissions", "must be an array.");
  }
  const permissions: string[] = [];
  for (const permission of record.permissions) {
    if (typeof permission !== "string" || !PERMISSION_SET.has(permission)) {
      failPolicy(
        "actor.permissions contains a permission outside the canonical identity set.",
        "actor.permissions",
        "permission",
      );
    }
    permissions.push(permission);
  }
  return Object.freeze({
    id,
    kind,
    employerId,
    roles: Object.freeze(roles),
    permissions: Object.freeze(permissions),
  });
}

function actorHasPermission(
  actor: ContractsRatesActor,
  permission: ContractsRatesPermission,
): boolean {
  if (actor.permissions.includes(permission)) {
    return true;
  }
  return actor.roles.some(
    (role) => ROLE_PERMISSIONS[role]?.includes(permission) === true,
  );
}

function actorHasAnyPermission(
  actor: ContractsRatesActor,
  permissions: readonly ContractsRatesPermission[],
): boolean {
  return permissions.some((permission) => actorHasPermission(actor, permission));
}

const CONTRACT_READ_PERMISSIONS = Object.freeze([
  "project:read",
  "project:update",
  "user:manage",
  "rate:read",
  "payroll:read",
] as const);

function assertCanReadContract(actor: ContractsRatesActor): void {
  if (actor.kind === "client") {
    return;
  }
  if (!actorHasAnyPermission(actor, CONTRACT_READ_PERMISSIONS)) {
    failPolicy(
      "The actor may not read contracts.",
      "permission",
      "contract-read",
    );
  }
}

function assertCanWriteContract(
  actor: ContractsRatesActor,
  operation: "create" | "update",
): void {
  if (actor.kind !== "internal") {
    failPolicy(
      "Client actors may not create or modify contracts.",
      "permission",
      "contract-write",
    );
  }
  const permitted =
    operation === "create"
      ? actorHasPermission(actor, "project:create") ||
        actorHasPermission(actor, "user:manage")
      : actorHasPermission(actor, "project:update") ||
        actorHasPermission(actor, "user:manage");
  if (!permitted) {
    failPolicy(
      "The actor may not create or modify contracts.",
      "permission",
      "contract-write",
    );
  }
}

function canReadClientHourRate(actor: ContractsRatesActor): boolean {
  // Finance/management (rate:read) and payroll surfaces only. taxId:read is a
  // personal tax-identifier permission and must never unlock rate or manager
  // percentage values.
  return (
    actor.kind === "internal" &&
    actorHasAnyPermission(actor, ["rate:read", "payroll:read"])
  );
}

function canReadEmployeeRate(actor: ContractsRatesActor): boolean {
  return actor.kind === "internal" && actorHasPermission(actor, "payroll:read");
}

function canReadPartnerRate(actor: ContractsRatesActor): boolean {
  return (
    actor.kind === "internal" &&
    actorHasAnyPermission(actor, ["rate:read", "payroll:read"])
  );
}

function canReadCloudPrice(actor: ContractsRatesActor): boolean {
  return (
    actor.kind === "internal" &&
    actorHasAnyPermission(actor, ["rate:read", "payroll:read"])
  );
}

function assertRateWrite(
  actor: ContractsRatesActor,
  kind: RateKind,
): void {
  if (actor.kind !== "internal") {
    failPolicy("Client actors may not write dated rates.", "permission", "rate-write");
  }
  const hasFinanceRole = actor.roles.some((role) =>
    RATE_WRITE_ROLES.has(role),
  );
  if (!hasFinanceRole) {
    failPolicy(
      "Only finance/management roles may write dated rates.",
      "permission",
      "rate-write",
    );
  }
  const required: ContractsRatesPermission =
    kind === "employee" ? "payroll:read" : "rate:read";
  if (!actorHasPermission(actor, required)) {
    failPolicy(
      "The actor does not hold the permission required to write this rate kind.",
      "permission",
      "rate-write",
    );
  }
}

function assertContractTenant(actor: ContractsRatesActor, contract: Contract): void {
  if (actor.kind === "client") {
    if (contract.counterpartyId !== actor.employerId) {
      failPolicy(
        "The contract belongs to a different counterparty.",
        "counterpartyId",
        "tenant",
      );
    }
    return;
  }
  if (contract.tenantId !== actor.employerId) {
    failPolicy(
      "The contract belongs to a different tenant.",
      "tenantId",
      "tenant",
    );
  }
}

// ---------------------------------------------------------------------------
// Projections
// ---------------------------------------------------------------------------

function projectClientHourRate(record: ClientHourRate): ClientHourRateView {
  return Object.freeze({
    id: record.id,
    contractId: record.contractId,
    clientId: record.clientId,
    effectiveDate: record.effectiveDate,
    hourRate: formatDecimal(record.hourRate),
    cloudUserCost:
      record.cloudUserCost === null ? null : formatDecimal(record.cloudUserCost),
    cloudWithinLimitCost:
      record.cloudWithinLimitCost === null
        ? null
        : formatDecimal(record.cloudWithinLimitCost),
    cloudOverLimitCost:
      record.cloudOverLimitCost === null
        ? null
        : formatDecimal(record.cloudOverLimitCost),
    comment: record.comment,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  });
}

function projectEmployeeRate(record: EmployeeRate): EmployeeRateView {
  return Object.freeze({
    id: record.id,
    employeeId: record.employeeId,
    effectiveDate: record.effectiveDate,
    executorRate: formatDecimal(record.executorRate),
    responsibleRate: formatDecimal(record.responsibleRate),
    traineeRate: formatDecimal(record.traineeRate),
    fixedPay: formatDecimal(record.fixedPay),
    rfcRate: formatDecimal(record.rfcRate),
    comment: record.comment,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  });
}

function projectPartnerRate(record: PartnerRate): PartnerRateView {
  return Object.freeze({
    id: record.id,
    counterpartyId: record.counterpartyId,
    effectiveDate: record.effectiveDate,
    rate: formatDecimal(record.rate),
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  });
}

function projectContract(
  actor: ContractsRatesActor,
  contract: Contract,
): ContractView {
  const base = {
    id: contract.id,
    counterpartyId: contract.counterpartyId,
    description: contract.description,
    number: contract.number,
    type: contract.type,
    validityStart: contract.validityStart,
    validityEnd: contract.validityEnd,
    subscriptionHours: formatDecimal(contract.subscriptionHours),
    isDeleted: contract.isDeleted,
    deletedAt: contract.deletedAt,
    createdAt: contract.createdAt,
    updatedAt: contract.updatedAt,
  } as const;
  if (actor.kind === "client") {
    return Object.freeze({
      ...base,
      redactedFields: Object.freeze([
        "billManagerHours",
        "managerPercentage",
        "signerRef",
        "organizationRef",
        "sourceCode",
        "sourceUuid",
      ]),
    });
  }
  if (!canReadClientHourRate(actor)) {
    return Object.freeze({
      ...base,
      redactedFields: Object.freeze([
        "billManagerHours",
        "managerPercentage",
        "signerRef",
        "organizationRef",
        "sourceCode",
        "sourceUuid",
      ]),
    });
  }
  return Object.freeze({
    ...base,
    billManagerHours: contract.billManagerHours,
    managerPercentage: formatDecimal(contract.managerPercentage),
    signerRef: contract.signerRef,
    organizationRef: contract.organizationRef,
    sourceCode: contract.sourceCode,
    sourceUuid: contract.sourceUuid,
    redactedFields: Object.freeze([]),
  });
}

// ---------------------------------------------------------------------------
// Effective-rate selection
// ---------------------------------------------------------------------------

interface DatedRate {
  readonly id: string;
  readonly effectiveDate: string;
  readonly version: bigint;
  readonly createdAt: UtcTimestamp;
}

// START_CONTRACT: selectEffectiveRate
// INPUTS: Dated rate candidates and an explicit business date (YYYY-MM-DD).
// OUTPUTS: The latest candidate whose effectiveDate <= businessDate, or null; ties resolve by
//          higher version, then newer createdAt, then lower id. Future-dated rows are excluded.
// ERRORS: None; callers must translate null into an explicit typed missing-rate result.
// END_CONTRACT: selectEffectiveRate
// START_BLOCK_SELECT_EFFECTIVE_RATE
/**
 * Parity rule: select the latest rate whose effective date is not later than
 * the requested business date. A future-dated rate can never win, and a
 * missing rate is never replaced by today's rate or zero.
 *
 * Deterministic tie-break for equal effective dates: higher version, then newer
 * createdAt, then lower id. The comparison is total, so repeated resolutions
 * over the same candidates always return the same record.
 */
function selectEffectiveRate<TRecord extends DatedRate>(
  candidates: readonly TRecord[],
  businessDate: string,
): TRecord | null {
  const eligible = candidates.filter(
    (record) => record.effectiveDate <= businessDate,
  );
  if (eligible.length === 0) {
    return null;
  }
  eligible.sort((left, right) => {
    if (left.effectiveDate !== right.effectiveDate) {
      return left.effectiveDate < right.effectiveDate ? 1 : -1;
    }
    if (left.version !== right.version) {
      return left.version < right.version ? 1 : -1;
    }
    if (left.createdAt !== right.createdAt) {
      return left.createdAt < right.createdAt ? 1 : -1;
    }
    return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
  });
  return eligible[0] ?? null;
}
// END_BLOCK_SELECT_EFFECTIVE_RATE

function missingResolution<TKind extends RateKind>(
  kind: TKind,
  businessDate: string,
  scopeId: string,
): RateMissing<TKind> {
  return Object.freeze({
    found: false as const,
    kind,
    businessDate,
    scopeId,
    reason: "NO_EFFECTIVE_RATE" as const,
  });
}

// ---------------------------------------------------------------------------
// Normalization helpers
// ---------------------------------------------------------------------------

interface NormalizedContract {
  readonly counterpartyId: string;
  readonly description: string;
  readonly number: string;
  readonly type: ContractType;
  readonly validityStart: string;
  readonly validityEnd: string;
  readonly billManagerHours: boolean;
  readonly managerPercentage: Decimal;
  readonly subscriptionHours: Decimal;
  readonly signerRef: string | null;
  readonly organizationRef: string | null;
  readonly sourceCode: string | null;
  readonly sourceUuid: string | null;
}

// START_BLOCK_VALIDATE_CONTRACT
function normalizeContractCreate(value: unknown): NormalizedContract {
  const record = requirementRecord(value, "contract");
  const counterpartyId = requireId(record.counterpartyId, "counterpartyId");
  const description = requireBoundedString(
    record.description,
    "description",
    MAX_DESCRIPTION_75,
  );
  const number = requireBoundedString(record.number, "number", 50);
  const type = requireContractType(record.type);
  const validityStart = requireDateOnly(record.validityStart, "validityStart");
  const validityEnd = requireDateOnly(record.validityEnd, "validityEnd");
  if (validityEnd < validityStart) {
    failInvalid("validityEnd", "must not be earlier than validityStart.");
  }
  const billManagerHours =
    record.billManagerHours === undefined
      ? false
      : requireBoolean(record.billManagerHours, "billManagerHours");
  const managerPercentage =
    record.managerPercentage === undefined
      ? parseDecimal("0.00")
      : requireQualifiedDecimal(
          record.managerPercentage,
          "managerPercentage",
          MANAGER_PERCENT_QUALIFIERS,
        );
  const subscriptionHours =
    record.subscriptionHours === undefined
      ? parseDecimal("0.00")
      : requireQualifiedDecimal(
          record.subscriptionHours,
          "subscriptionHours",
          CLIENT_RATE_QUALIFIERS,
        );
  const signerRef =
    record.signerRef === undefined || record.signerRef === null
      ? null
      : requireId(record.signerRef, "signerRef");
  const organizationRef =
    record.organizationRef === undefined || record.organizationRef === null
      ? null
      : requireId(record.organizationRef, "organizationRef");
  return Object.freeze({
    counterpartyId,
    description,
    number,
    type,
    validityStart,
    validityEnd,
    billManagerHours,
    managerPercentage,
    subscriptionHours,
    signerRef,
    organizationRef,
    sourceCode: requireSourceCode(record.sourceCode),
    sourceUuid: requireSourceUuid(record.sourceUuid),
  });
}
// END_BLOCK_VALIDATE_CONTRACT

interface NormalizedClientRate {
  readonly effectiveDate: string;
  readonly hourRate: Decimal;
  readonly cloudUserCost: Decimal | null;
  readonly cloudWithinLimitCost: Decimal | null;
  readonly cloudOverLimitCost: Decimal | null;
  readonly comment: string | null;
}

/**
 * Patch view of a client-rate upsert. `undefined` means "field omitted, preserve
 * the stored value", `null` is an explicit clear of a nullable cloud cost, and a
 * Decimal/host string is an explicit write (including "0").
 */
interface NormalizedClientRatePatch {
  readonly effectiveDate: string;
  readonly hourRate: Decimal | undefined;
  readonly cloudUserCost: Decimal | null | undefined;
  readonly cloudWithinLimitCost: Decimal | null | undefined;
  readonly cloudOverLimitCost: Decimal | null | undefined;
  readonly comment: string | null | undefined;
}

function normalizeClientRateCreate(value: unknown): NormalizedClientRate {
  const record = requirementRecord(value, "clientHourRate");
  return Object.freeze({
    effectiveDate: requireDateOnly(record.effectiveDate, "effectiveDate"),
    hourRate: requireQualifiedDecimal(
      record.hourRate,
      "hourRate",
      CLIENT_RATE_QUALIFIERS,
    ),
    cloudUserCost: optionalQualifiedDecimal(
      record.cloudUserCost,
      "cloudUserCost",
      CLIENT_RATE_QUALIFIERS,
    ),
    cloudWithinLimitCost: optionalQualifiedDecimal(
      record.cloudWithinLimitCost,
      "cloudWithinLimitCost",
      CLIENT_RATE_QUALIFIERS,
    ),
    cloudOverLimitCost: optionalQualifiedDecimal(
      record.cloudOverLimitCost,
      "cloudOverLimitCost",
      CLIENT_RATE_QUALIFIERS,
    ),
    comment: requireComment(record.comment, MAX_COMMENT_250),
  });
}

function normalizeClientRatePatch(value: unknown): NormalizedClientRatePatch {
  const record = requirementRecord(value, "clientHourRate");
  return Object.freeze({
    effectiveDate: requireDateOnly(record.effectiveDate, "effectiveDate"),
    hourRate:
      record.hourRate === undefined
        ? undefined
        : requireQualifiedDecimal(
            record.hourRate,
            "hourRate",
            CLIENT_RATE_QUALIFIERS,
          ),
    cloudUserCost: normalizeOptionalRateField(
      record.cloudUserCost,
      "cloudUserCost",
      CLIENT_RATE_QUALIFIERS,
    ),
    cloudWithinLimitCost: normalizeOptionalRateField(
      record.cloudWithinLimitCost,
      "cloudWithinLimitCost",
      CLIENT_RATE_QUALIFIERS,
    ),
    cloudOverLimitCost: normalizeOptionalRateField(
      record.cloudOverLimitCost,
      "cloudOverLimitCost",
      CLIENT_RATE_QUALIFIERS,
    ),
    comment:
      record.comment === undefined
        ? undefined
        : requireComment(record.comment, MAX_COMMENT_250),
  });
}

/** `undefined` = omitted, `null` = explicit clear, otherwise an explicit decimal. */
function normalizeOptionalRateField(
  value: unknown,
  field: string,
  qualifiers: DecimalQualifiers,
): Decimal | null | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (value === null) {
    return null;
  }
  return requireQualifiedDecimal(value, field, qualifiers);
}

interface NormalizedEmployeeRate {
  readonly effectiveDate: string;
  readonly executorRate: Decimal;
  readonly responsibleRate: Decimal;
  readonly traineeRate: Decimal;
  readonly fixedPay: Decimal;
  readonly rfcRate: Decimal;
  readonly comment: string | null;
}

/** Employee rate patch: `undefined` preserves the stored value, values replace it. */
interface NormalizedEmployeeRatePatch {
  readonly effectiveDate: string;
  readonly executorRate: Decimal | undefined;
  readonly responsibleRate: Decimal | undefined;
  readonly traineeRate: Decimal | undefined;
  readonly fixedPay: Decimal | undefined;
  readonly rfcRate: Decimal | undefined;
  readonly comment: string | null | undefined;
}

function normalizeEmployeeRatePatch(
  value: unknown,
): NormalizedEmployeeRatePatch {
  const record = requirementRecord(value, "employeeRate");
  return Object.freeze({
    effectiveDate: requireDateOnly(record.effectiveDate, "effectiveDate"),
    executorRate: optionalEmployeeRateField(
      record.executorRate,
      "executorRate",
      EMPLOYEE_RATE_QUALIFIERS,
    ),
    responsibleRate: optionalEmployeeRateField(
      record.responsibleRate,
      "responsibleRate",
      EMPLOYEE_RATE_QUALIFIERS,
    ),
    traineeRate: optionalEmployeeRateField(
      record.traineeRate,
      "traineeRate",
      EMPLOYEE_ANY_RATE_QUALIFIERS,
    ),
    fixedPay: optionalEmployeeRateField(
      record.fixedPay,
      "fixedPay",
      EMPLOYEE_FIXED_QUALIFIERS,
    ),
    rfcRate: optionalEmployeeRateField(
      record.rfcRate,
      "rfcRate",
      EMPLOYEE_RFC_QUALIFIERS,
    ),
    comment:
      record.comment === undefined
        ? undefined
        : requireComment(record.comment, MAX_COMMENT_512),
  });
}

function optionalEmployeeRateField(
  value: unknown,
  field: string,
  qualifiers: DecimalQualifiers,
): Decimal | undefined {
  return value === undefined
    ? undefined
    : requireQualifiedDecimal(value, field, qualifiers);
}

interface NormalizedPartnerRate {
  readonly effectiveDate: string;
  readonly rate: Decimal;
}

function normalizePartnerRate(value: unknown): NormalizedPartnerRate {
  const record = requirementRecord(value, "partnerRate");
  return Object.freeze({
    effectiveDate: requireDateOnly(record.effectiveDate, "effectiveDate"),
    rate: requireQualifiedDecimal(
      record.rate,
      "rate",
      PARTNER_RATE_QUALIFIERS,
    ),
  });
}

function mergeContractPatch(
  existing: Contract,
  patch: UpdateContractInput,
): NormalizedContract {
  const record = requirementRecord(patch, "patch");
  const type =
    record.type === undefined ? existing.type : requireContractType(record.type);
  const validityStart =
    record.validityStart === undefined
      ? existing.validityStart
      : requireDateOnly(record.validityStart, "validityStart");
  const validityEnd =
    record.validityEnd === undefined
      ? existing.validityEnd
      : requireDateOnly(record.validityEnd, "validityEnd");
  if (validityEnd < validityStart) {
    failInvalid("validityEnd", "must not be earlier than validityStart.");
  }
  return Object.freeze({
    counterpartyId:
      record.counterpartyId === undefined
        ? existing.counterpartyId
        : requireId(record.counterpartyId, "counterpartyId"),
    description:
      record.description === undefined
        ? existing.description
        : requireBoundedString(
            record.description,
            "description",
            MAX_DESCRIPTION_75,
          ),
    number:
      record.number === undefined
        ? existing.number
        : requireBoundedString(record.number, "number", 50),
    type,
    validityStart,
    validityEnd,
    billManagerHours:
      record.billManagerHours === undefined
        ? existing.billManagerHours
        : requireBoolean(record.billManagerHours, "billManagerHours"),
    managerPercentage:
      record.managerPercentage === undefined
        ? existing.managerPercentage
        : requireQualifiedDecimal(
            record.managerPercentage,
            "managerPercentage",
            MANAGER_PERCENT_QUALIFIERS,
          ),
    subscriptionHours:
      record.subscriptionHours === undefined
        ? existing.subscriptionHours
        : requireQualifiedDecimal(
            record.subscriptionHours,
            "subscriptionHours",
            CLIENT_RATE_QUALIFIERS,
          ),
    signerRef:
      record.signerRef === undefined
        ? existing.signerRef
        : record.signerRef === null
          ? null
          : requireId(record.signerRef, "signerRef"),
    organizationRef:
      record.organizationRef === undefined
        ? existing.organizationRef
        : record.organizationRef === null
          ? null
          : requireId(record.organizationRef, "organizationRef"),
    sourceCode:
      record.sourceCode === undefined
        ? existing.sourceCode
        : requireSourceCode(record.sourceCode),
    sourceUuid:
      record.sourceUuid === undefined
        ? existing.sourceUuid
        : requireSourceUuid(record.sourceUuid),
  });
}

function sameDecimalValue(left: Decimal, right: Decimal): boolean {
  return compareDecimal(left, right) === 0;
}

function sameOptionalDecimalValue(
  left: Decimal | null,
  right: Decimal | null,
): boolean {
  if (left === null || right === null) {
    return left === right;
  }
  return sameDecimalValue(left, right);
}

function sameContractContent(
  existing: Contract,
  next: NormalizedContract,
): boolean {
  return (
    existing.counterpartyId === next.counterpartyId &&
    existing.description === next.description &&
    existing.number === next.number &&
    existing.type === next.type &&
    existing.validityStart === next.validityStart &&
    existing.validityEnd === next.validityEnd &&
    existing.billManagerHours === next.billManagerHours &&
    sameDecimalValue(existing.managerPercentage, next.managerPercentage) &&
    sameDecimalValue(existing.subscriptionHours, next.subscriptionHours) &&
    existing.signerRef === next.signerRef &&
    existing.organizationRef === next.organizationRef &&
    existing.sourceCode === next.sourceCode &&
    existing.sourceUuid === next.sourceUuid
  );
}

function sameClientRateContent(
  existing: ClientHourRate,
  next: NormalizedClientRate,
): boolean {
  return (
    existing.effectiveDate === next.effectiveDate &&
    sameDecimalValue(existing.hourRate, next.hourRate) &&
    sameOptionalDecimalValue(existing.cloudUserCost, next.cloudUserCost) &&
    sameOptionalDecimalValue(
      existing.cloudWithinLimitCost,
      next.cloudWithinLimitCost,
    ) &&
    sameOptionalDecimalValue(
      existing.cloudOverLimitCost,
      next.cloudOverLimitCost,
    ) &&
    existing.comment === next.comment
  );
}

function sameEmployeeRateContent(
  existing: EmployeeRate,
  next: NormalizedEmployeeRate,
): boolean {
  return (
    existing.effectiveDate === next.effectiveDate &&
    sameDecimalValue(existing.executorRate, next.executorRate) &&
    sameDecimalValue(existing.responsibleRate, next.responsibleRate) &&
    sameDecimalValue(existing.traineeRate, next.traineeRate) &&
    sameDecimalValue(existing.fixedPay, next.fixedPay) &&
    sameDecimalValue(existing.rfcRate, next.rfcRate) &&
    existing.comment === next.comment
  );
}

function samePartnerRateContent(
  existing: PartnerRate,
  next: NormalizedPartnerRate,
): boolean {
  return (
    existing.effectiveDate === next.effectiveDate &&
    sameDecimalValue(existing.rate, next.rate)
  );
}

function mergeClientRatePatch(
  existing: ClientHourRate,
  patch: NormalizedClientRatePatch,
): NormalizedClientRate {
  return Object.freeze({
    effectiveDate: patch.effectiveDate,
    hourRate: patch.hourRate ?? existing.hourRate,
    cloudUserCost:
      patch.cloudUserCost === undefined
        ? existing.cloudUserCost
        : patch.cloudUserCost,
    cloudWithinLimitCost:
      patch.cloudWithinLimitCost === undefined
        ? existing.cloudWithinLimitCost
        : patch.cloudWithinLimitCost,
    cloudOverLimitCost:
      patch.cloudOverLimitCost === undefined
        ? existing.cloudOverLimitCost
        : patch.cloudOverLimitCost,
    comment: patch.comment === undefined ? existing.comment : patch.comment,
  });
}

function mergeEmployeeRatePatch(
  existing: EmployeeRate,
  patch: NormalizedEmployeeRatePatch,
): NormalizedEmployeeRate {
  return Object.freeze({
    effectiveDate: patch.effectiveDate,
    executorRate: patch.executorRate ?? existing.executorRate,
    responsibleRate: patch.responsibleRate ?? existing.responsibleRate,
    traineeRate: patch.traineeRate ?? existing.traineeRate,
    fixedPay: patch.fixedPay ?? existing.fixedPay,
    rfcRate: patch.rfcRate ?? existing.rfcRate,
    comment: patch.comment === undefined ? existing.comment : patch.comment,
  });
}

// ---------------------------------------------------------------------------
// Runtime and services
// ---------------------------------------------------------------------------

interface ContractsRatesRuntime {
  readonly transactions: ContractsTransactionManager;
  readonly clock: Clock;
  readonly logger: DatabaseLogger;
  readonly idGenerator: IdGenerator;
  readonly businessTime: ContractsBusinessTimePort;
  readonly counterparties: CounterpartyReferencePort;
  readonly employees: EmployeeReferencePort;
  readonly organizations: OrganizationReferencePort;
  readonly currency: string;
}

function currentTimestamp(clock: Clock): UtcTimestamp {
  return toUtcTimestamp(clock.now());
}

function nextId(runtime: ContractsRatesRuntime): string {
  const id = runtime.idGenerator();
  return requireId(id, "id");
}

function findContract(
  repositories: ContractsRatesRepositories,
  contractId: string,
): Promise<Contract | null> {
  return repositories.contracts.findById(contractId);
}

async function requireContract(
  repositories: ContractsRatesRepositories,
  actor: ContractsRatesActor,
  contractId: string,
): Promise<Contract> {
  const contract = await findContract(repositories, contractId);
  if (contract === null) {
    failNotFound("contract");
  }
  assertContractTenant(actor, contract);
  return contract;
}

async function assertReferences(
  runtime: ContractsRatesRuntime,
  tenantId: string,
  contract: NormalizedContract,
): Promise<void> {
  if (
    !(await runtime.counterparties.exists({
      tenantId,
      counterpartyId: contract.counterpartyId,
    }))
  ) {
    failUnknownReference("counterpartyId", "counterparty");
  }
  if (
    contract.signerRef !== null &&
    !(await runtime.employees.exists({
      tenantId,
      employeeId: contract.signerRef,
    }))
  ) {
    failUnknownReference("signerRef", "employee");
  }
  if (
    contract.organizationRef !== null &&
    !(await runtime.organizations.exists({
      tenantId,
      organizationRef: contract.organizationRef,
    }))
  ) {
    failUnknownReference("organizationRef", "organization");
  }
}

interface ContractBuildContext {
  readonly tenantId: string;
  readonly now: UtcTimestamp;
  readonly id: string;
}

function buildContract(
  context: ContractBuildContext,
  input: NormalizedContract,
): Contract {
  return Object.freeze({
    id: context.id,
    tenantId: context.tenantId,
    version: 1n,
    counterpartyId: input.counterpartyId,
    description: input.description,
    number: input.number,
    type: input.type,
    validityStart: input.validityStart,
    validityEnd: input.validityEnd,
    billManagerHours: input.billManagerHours,
    managerPercentage: input.managerPercentage,
    subscriptionHours: input.subscriptionHours,
    signerRef: input.signerRef,
    organizationRef: input.organizationRef,
    sourceCode: input.sourceCode,
    sourceUuid: input.sourceUuid,
    isDeleted: false,
    deletedAt: null,
    deletedBy: null,
    createdAt: context.now,
    updatedAt: context.now,
  });
}

function buildClientRate(
  context: ContractBuildContext,
  contract: Contract,
  input: NormalizedClientRate,
): ClientHourRate {
  return Object.freeze({
    id: context.id,
    tenantId: context.tenantId,
    version: 1n,
    contractId: contract.id,
    clientId: contract.counterpartyId,
    effectiveDate: input.effectiveDate,
    hourRate: input.hourRate,
    cloudUserCost: input.cloudUserCost,
    cloudWithinLimitCost: input.cloudWithinLimitCost,
    cloudOverLimitCost: input.cloudOverLimitCost,
    comment: input.comment,
    createdAt: context.now,
    updatedAt: context.now,
  });
}

function buildEmployeeRate(
  context: ContractBuildContext,
  employeeId: string,
  input: NormalizedEmployeeRate,
): EmployeeRate {
  return Object.freeze({
    id: context.id,
    tenantId: context.tenantId,
    version: 1n,
    employeeId,
    effectiveDate: input.effectiveDate,
    executorRate: input.executorRate,
    responsibleRate: input.responsibleRate,
    traineeRate: input.traineeRate,
    fixedPay: input.fixedPay,
    rfcRate: input.rfcRate,
    comment: input.comment,
    createdAt: context.now,
    updatedAt: context.now,
  });
}

function buildPartnerRate(
  context: ContractBuildContext,
  counterpartyId: string,
  input: NormalizedPartnerRate,
): PartnerRate {
  return Object.freeze({
    id: context.id,
    tenantId: context.tenantId,
    version: 1n,
    counterpartyId,
    effectiveDate: input.effectiveDate,
    rate: input.rate,
    createdAt: context.now,
    updatedAt: context.now,
  });
}

function createContractService(runtime: ContractsRatesRuntime): ContractService {
  const createContract = async (
    actor: ContractsRatesActor,
    input: CreateContractInput,
  ): Promise<ContractView> => {
    const exactActor = requireActor(actor);
    assertCanWriteContract(exactActor, "create");
    const normalized = normalizeContractCreate(input);
    logSafely(
      runtime.logger,
      "info",
      `${CONTRACTS_RATES_LOG_MARKERS.validateContract} Contract input validated.`,
    );
    return runtime.transactions.run(async (transaction) => {
      const tenantId = exactActor.employerId;
      await assertReferences(runtime, tenantId, normalized);
      if (normalized.sourceCode !== null) {
        const duplicate = await transaction.contracts.findBySourceCode(
          tenantId,
          normalized.sourceCode,
        );
        if (duplicate !== null) {
          failDuplicateSource(normalized.sourceCode);
        }
      }
      const now = currentTimestamp(runtime.clock);
      const contract = buildContract(
        {
          tenantId,
          now,
          id: nextId(runtime),
        },
        normalized,
      );
      await transaction.contracts.insert(contract);
      logSafely(
        runtime.logger,
        "info",
        `${CONTRACTS_RATES_LOG_MARKERS.createContract} Contract created.`,
      );
      return projectContract(exactActor, contract);
    });
  };

  const upsertContract = async (
    actor: ContractsRatesActor,
    input: CreateContractInput,
  ): Promise<ContractView> => {
    const exactActor = requireActor(actor);
    assertCanWriteContract(exactActor, "create");
    const normalized = normalizeContractCreate(input);
    logSafely(
      runtime.logger,
      "info",
      `${CONTRACTS_RATES_LOG_MARKERS.validateContract} Contract input validated.`,
    );
    return runtime.transactions.run(async (transaction) => {
      const tenantId = exactActor.employerId;
      await assertReferences(runtime, tenantId, normalized);
      if (normalized.sourceCode === null) {
        const now = currentTimestamp(runtime.clock);
        const contract = buildContract(
          {
            tenantId,
            now,
            id: nextId(runtime),
          },
          normalized,
        );
        await transaction.contracts.insert(contract);
        logSafely(
          runtime.logger,
          "info",
          `${CONTRACTS_RATES_LOG_MARKERS.upsertContract} Contract created.`,
        );
        return projectContract(exactActor, contract);
      }
      const existing = await transaction.contracts.findBySourceCode(
        tenantId,
        normalized.sourceCode,
      );
      if (existing === null) {
        const now = currentTimestamp(runtime.clock);
        const contract = buildContract(
          {
            tenantId,
            now,
            id: nextId(runtime),
          },
          normalized,
        );
        await transaction.contracts.insert(contract);
        logSafely(
          runtime.logger,
          "info",
          `${CONTRACTS_RATES_LOG_MARKERS.upsertContract} Contract created.`,
        );
        return projectContract(exactActor, contract);
      }
      if (sameContractContent(existing, normalized)) {
        logSafely(
          runtime.logger,
          "info",
          `${CONTRACTS_RATES_LOG_MARKERS.upsertContract} Contract unchanged.`,
        );
        return projectContract(exactActor, existing);
      }
      const next: Contract = Object.freeze({
        ...existing,
        ...normalized,
        version: existing.version + 1n,
        updatedAt: currentTimestamp(runtime.clock),
      });
      await transaction.contracts.save(next, existing.version);
      logSafely(
        runtime.logger,
        "info",
        `${CONTRACTS_RATES_LOG_MARKERS.upsertContract} Contract updated.`,
      );
      return projectContract(exactActor, next);
    });
  };

  const updateContract = async (
    actor: ContractsRatesActor,
    input: UpdateContractInput,
  ): Promise<ContractView> => {
    const exactActor = requireActor(actor);
    assertCanWriteContract(exactActor, "update");
    const record = requirementRecord(input, "input");
    const contractId = requireId(record.contractId, "contractId");
    const expectedVersion = requireExpectedVersion(record.expectedVersion);
    logSafely(
      runtime.logger,
      "info",
      `${CONTRACTS_RATES_LOG_MARKERS.validateContract} Contract input validated.`,
    );
    return runtime.transactions.run(async (transaction) => {
      const existing = await requireContract(transaction, exactActor, contractId);
      const normalized = mergeContractPatch(existing, input);
      await assertReferences(runtime, existing.tenantId, normalized);
      if (
        normalized.sourceCode !== null &&
        normalized.sourceCode !== existing.sourceCode
      ) {
        const duplicate = await transaction.contracts.findBySourceCode(
          existing.tenantId,
          normalized.sourceCode,
        );
        if (duplicate !== null && duplicate.id !== existing.id) {
          failDuplicateSource(normalized.sourceCode);
        }
      }
      if (existing.version !== expectedVersion) {
        failVersionConflict("contract", expectedVersion, existing.version);
      }
      if (sameContractContent(existing, normalized)) {
        return projectContract(exactActor, existing);
      }
      const next: Contract = Object.freeze({
        ...existing,
        ...normalized,
        version: existing.version + 1n,
        updatedAt: currentTimestamp(runtime.clock),
      });
      await transaction.contracts.save(next, expectedVersion);
      logSafely(
        runtime.logger,
        "info",
        `${CONTRACTS_RATES_LOG_MARKERS.updateContract} Contract updated.`,
      );
      return projectContract(exactActor, next);
    });
  };

  const getContract = async (
    actor: ContractsRatesActor,
    contractId: string,
  ): Promise<ContractView> => {
    const exactActor = requireActor(actor);
    const exactId = requireId(contractId, "contractId");
    assertCanReadContract(exactActor);
    return runtime.transactions.run(async (transaction) => {
      const contract = await requireContract(transaction, exactActor, exactId);
      logSafely(
        runtime.logger,
        "info",
        `${CONTRACTS_RATES_LOG_MARKERS.projectContract} Contract projected.`,
      );
      return projectContract(exactActor, contract);
    });
  };

  const listContracts = async (
    actor: ContractsRatesActor,
    options: ListContractsOptions = {},
  ): Promise<readonly ContractView[]> => {
    const exactActor = requireActor(actor);
    assertCanReadContract(exactActor);
    const includeDeleted = options.includeDeleted === true;
    return runtime.transactions.run(async (transaction) => {
      // Internal actors are tenant-scoped; client actors cannot know the tenant id
      // (employerId is their counterparty id), so the adapter resolves the tenant
      // from its repository scope and returns only this counterparty's contracts.
      const records =
        exactActor.kind === "client"
          ? await transaction.contracts.listByCounterparty(exactActor.employerId)
          : await transaction.contracts.listByTenant(exactActor.employerId);
      const visible = records.filter((contract) =>
        exactActor.kind === "client"
          ? contract.counterpartyId === exactActor.employerId
          : contract.tenantId === exactActor.employerId,
      );
      const filtered = includeDeleted
        ? visible
        : visible.filter((contract) => !contract.isDeleted);
      filtered.sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));
      return Object.freeze(
        filtered.map((contract) => projectContract(exactActor, contract)),
      );
    });
  };

  const softDeleteContract = async (
    actor: ContractsRatesActor,
    input: SoftDeleteContractInput,
  ): Promise<ContractView> => {
    const exactActor = requireActor(actor);
    assertCanWriteContract(exactActor, "update");
    const record = requirementRecord(input, "input");
    const contractId = requireId(record.contractId, "contractId");
    const expectedVersion = requireExpectedVersion(record.expectedVersion);
    return runtime.transactions.run(async (transaction) => {
      const existing = await requireContract(transaction, exactActor, contractId);
      if (existing.version !== expectedVersion) {
        failVersionConflict("contract", expectedVersion, existing.version);
      }
      if (existing.isDeleted) {
        return projectContract(exactActor, existing);
      }
      const now = currentTimestamp(runtime.clock);
      const next: Contract = Object.freeze({
        ...existing,
        version: existing.version + 1n,
        isDeleted: true,
        deletedAt: now,
        deletedBy: exactActor.id,
        updatedAt: now,
      });
      await transaction.contracts.save(next, expectedVersion);
      logSafely(
        runtime.logger,
        "info",
        `${CONTRACTS_RATES_LOG_MARKERS.softDeleteContract} Contract soft-deleted.`,
      );
      return projectContract(exactActor, next);
    });
  };

  const getContractSummary = async (
    actor: ContractsRatesActor,
    input: ContractSummaryInput,
  ): Promise<ContractRateSummary> => {
    const exactActor = requireActor(actor);
    assertCanReadContract(exactActor);
    const record = requirementRecord(input, "input");
    const contractId = requireId(record.contractId, "contractId");
    const businessDate = requireDateOnly(record.businessDate, "businessDate");
    return runtime.transactions.run(async (transaction) => {
      const contract = await requireContract(transaction, exactActor, contractId);
      const canReadRate = canReadClientHourRate(exactActor);
      if (!canReadRate) {
        logSafely(
          runtime.logger,
          "info",
          `${CONTRACTS_RATES_LOG_MARKERS.contractSummary} Summary projected without rate values.`,
        );
        return Object.freeze({
          contract: projectContract(exactActor, contract),
          businessDate,
          clientHourRate: null,
          rateFound: false,
          redactedFields: Object.freeze(["clientHourRate", "managerPercentage"]),
        });
      }
      const candidates = await transaction.clientHourRates.listByClient(
        contract.tenantId,
        contract.counterpartyId,
      );
      const selected = selectEffectiveRate(candidates, businessDate);
      logSafely(
        runtime.logger,
        "info",
        selected === null
          ? `${CONTRACTS_RATES_LOG_MARKERS.selectEffectiveRate} No effective rate.`
          : `${CONTRACTS_RATES_LOG_MARKERS.selectEffectiveRate} Effective rate selected.`,
      );
      return Object.freeze({
        contract: projectContract(exactActor, contract),
        businessDate,
        clientHourRate: selected === null ? null : projectClientHourRate(selected),
        rateFound: selected !== null,
        redactedFields: Object.freeze([]),
      });
    });
  };

  const createContractWithRates = async (
    actor: ContractsRatesActor,
    input: ContractWithRatesInput,
  ): Promise<ContractWithRatesResult> => {
    const exactActor = requireActor(actor);
    assertCanWriteContract(exactActor, "create");
    const record = requirementRecord(input, "input");
    const normalizedContract = normalizeContractCreate(record.contract);
    const rawRates = record.clientRates;
    if (rawRates !== undefined && !Array.isArray(rawRates)) {
      failInvalid("clientRates", "must be an array.");
    }
    const normalizedRates = (rawRates ?? []).map((rate) =>
      normalizeClientRateCreate(rate),
    );
    logSafely(
      runtime.logger,
      "info",
      `${CONTRACTS_RATES_LOG_MARKERS.validateContract} Contract bundle validated.`,
    );
    return runtime.transactions.run(async (transaction) => {
      const tenantId = exactActor.employerId;
      await assertReferences(runtime, tenantId, normalizedContract);
      if (normalizedContract.sourceCode !== null) {
        const duplicate = await transaction.contracts.findBySourceCode(
          tenantId,
          normalizedContract.sourceCode,
        );
        if (duplicate !== null) {
          failDuplicateSource(normalizedContract.sourceCode);
        }
      }
      const now = currentTimestamp(runtime.clock);
      const contract = buildContract(
        { tenantId, now, id: nextId(runtime) },
        normalizedContract,
      );
      await transaction.contracts.insert(contract);
      const rates: ClientHourRateView[] = [];
      for (const normalizedRate of normalizedRates) {
        const existing = await transaction.clientHourRates.findByNaturalKey(
          tenantId,
          contract.id,
          normalizedRate.effectiveDate,
        );
        if (existing !== null) {
          failInvalid(
            "clientRates.effectiveDate",
            "must be unique per contract.",
          );
        }
        const rate = buildClientRate(
          { tenantId, now, id: nextId(runtime) },
          contract,
          normalizedRate,
        );
        await transaction.clientHourRates.insert(rate);
        rates.push(projectClientHourRate(rate));
      }
      logSafely(
        runtime.logger,
        "info",
        `${CONTRACTS_RATES_LOG_MARKERS.createContract} Contract bundle created.`,
      );
      return Object.freeze({
        contract: projectContract(exactActor, contract),
        clientRates: Object.freeze(rates),
      });
    });
  };

  return Object.freeze({
    createContract,
    upsertContract,
    updateContract,
    getContract,
    listContracts,
    softDeleteContract,
    getContractSummary,
    createContractWithRates,
    currentBusinessDate: (): string => runtime.businessTime.toBusinessDate(),
  });
}

function createRateResolver(runtime: ContractsRatesRuntime): RateResolver {
  const resolveClientHourRate = async (
    actor: ContractsRatesActor,
    input: RateResolutionInput,
  ): Promise<RateResolution<"clientHour", ClientHourRateView>> => {
    const exactActor = requireActor(actor);
    if (!canReadClientHourRate(exactActor)) {
      failPolicy(
        "The actor may not read client hour rates.",
        "permission",
        "rate-read",
      );
    }
    const { scopeId, businessDate } = normalizeResolution(input);
    return runtime.transactions.run(async (transaction) => {
      const candidates = await transaction.clientHourRates.listByClient(
        exactActor.employerId,
        scopeId,
      );
      const selected = selectEffectiveRate(candidates, businessDate);
      logSafely(
        runtime.logger,
        "info",
        selected === null
          ? `${CONTRACTS_RATES_LOG_MARKERS.selectEffectiveRate} No effective rate.`
          : `${CONTRACTS_RATES_LOG_MARKERS.selectEffectiveRate} Effective rate selected.`,
      );
      if (selected === null) {
        return missingResolution("clientHour", businessDate, scopeId);
      }
      return Object.freeze({
        found: true as const,
        kind: "clientHour" as const,
        businessDate,
        rate: projectClientHourRate(selected),
      });
    });
  };

  const resolveCloudPrice = async (
    actor: ContractsRatesActor,
    input: RateResolutionInput,
  ): Promise<CloudPriceResolution> => {
    const exactActor = requireActor(actor);
    if (!canReadCloudPrice(exactActor)) {
      failPolicy(
        "The actor may not read cloud pricing.",
        "permission",
        "rate-read",
      );
    }
    const { scopeId, businessDate } = normalizeResolution(input);
    return runtime.transactions.run(async (transaction) => {
      const candidates = await transaction.clientHourRates.listByClient(
        exactActor.employerId,
        scopeId,
      );
      const selected = selectEffectiveRate(candidates, businessDate);
      logSafely(
        runtime.logger,
        "info",
        selected === null
          ? `${CONTRACTS_RATES_LOG_MARKERS.selectEffectiveRate} No effective rate.`
          : `${CONTRACTS_RATES_LOG_MARKERS.selectEffectiveRate} Effective rate selected.`,
      );
      if (selected === null) {
        return Object.freeze({
          found: false as const,
          kind: "cloud" as const,
          businessDate,
          scopeId,
          reason: "NO_EFFECTIVE_RATE" as const,
        });
      }
      if (selected.cloudUserCost === null) {
        return Object.freeze({
          found: false as const,
          kind: "cloud" as const,
          businessDate,
          scopeId,
          reason: "NO_CLOUD_PRICE_ON_EFFECTIVE_RATE" as const,
        });
      }
      return Object.freeze({
        found: true as const,
        kind: "cloud" as const,
        businessDate,
        price: Object.freeze({
          clientId: selected.clientId,
          contractId: selected.contractId,
          effectiveDate: selected.effectiveDate,
          userCost: formatDecimal(selected.cloudUserCost),
          withinLimitCost:
            selected.cloudWithinLimitCost === null
              ? null
              : formatDecimal(selected.cloudWithinLimitCost),
          overLimitCost:
            selected.cloudOverLimitCost === null
              ? null
              : formatDecimal(selected.cloudOverLimitCost),
        }),
      });
    });
  };

  const resolveEmployeeRate = async (
    actor: ContractsRatesActor,
    input: RateResolutionInput,
  ): Promise<RateResolution<"employee", EmployeeRateView>> => {
    const exactActor = requireActor(actor);
    if (!canReadEmployeeRate(exactActor)) {
      failPolicy(
        "The actor may not read employee rates.",
        "permission",
        "rate-read",
      );
    }
    const { scopeId, businessDate } = normalizeResolution(input);
    return runtime.transactions.run(async (transaction) => {
      const candidates = await transaction.employeeRates.listByEmployee(
        exactActor.employerId,
        scopeId,
      );
      const selected = selectEffectiveRate(candidates, businessDate);
      logSafely(
        runtime.logger,
        "info",
        selected === null
          ? `${CONTRACTS_RATES_LOG_MARKERS.selectEffectiveRate} No effective rate.`
          : `${CONTRACTS_RATES_LOG_MARKERS.selectEffectiveRate} Effective rate selected.`,
      );
      if (selected === null) {
        return missingResolution("employee", businessDate, scopeId);
      }
      return Object.freeze({
        found: true as const,
        kind: "employee" as const,
        businessDate,
        rate: projectEmployeeRate(selected),
      });
    });
  };

  const resolvePartnerRate = async (
    actor: ContractsRatesActor,
    input: RateResolutionInput,
  ): Promise<RateResolution<"partner", PartnerRateView>> => {
    const exactActor = requireActor(actor);
    if (!canReadPartnerRate(exactActor)) {
      failPolicy(
        "The actor may not read partner rates.",
        "permission",
        "rate-read",
      );
    }
    const { scopeId, businessDate } = normalizeResolution(input);
    return runtime.transactions.run(async (transaction) => {
      const candidates = await transaction.partnerRates.listByCounterparty(
        exactActor.employerId,
        scopeId,
      );
      const selected = selectEffectiveRate(candidates, businessDate);
      logSafely(
        runtime.logger,
        "info",
        selected === null
          ? `${CONTRACTS_RATES_LOG_MARKERS.selectEffectiveRate} No effective rate.`
          : `${CONTRACTS_RATES_LOG_MARKERS.selectEffectiveRate} Effective rate selected.`,
      );
      if (selected === null) {
        return missingResolution("partner", businessDate, scopeId);
      }
      return Object.freeze({
        found: true as const,
        kind: "partner" as const,
        businessDate,
        rate: projectPartnerRate(selected),
      });
    });
  };

  return Object.freeze({
    resolveClientHourRate,
    resolveCloudPrice,
    resolveEmployeeRate,
    resolvePartnerRate,
  });
}

function normalizeResolution(input: RateResolutionInput): {
  readonly scopeId: string;
  readonly businessDate: string;
} {
  const record = requirementRecord(input, "resolution");
  return Object.freeze({
    scopeId: requireId(record.scopeId, "scopeId"),
    businessDate: requireDateOnly(record.businessDate, "businessDate"),
  });
}

function createClientRateService(
  runtime: ContractsRatesRuntime,
): ClientRateService {
  const upsertClientHourRate = async (
    actor: ContractsRatesActor,
    input: ClientHourRateInput,
  ): Promise<ClientHourRateView> => {
    const exactActor = requireActor(actor);
    assertRateWrite(exactActor, "clientHour");
    const record = requirementRecord(input, "input");
    const contractId = requireId(record.contractId, "contractId");
    const patch = normalizeClientRatePatch(input);
    return runtime.transactions.run(async (transaction) => {
      const contract = await requireContract(transaction, exactActor, contractId);
      if (contract.isDeleted) {
        failPolicy(
          "A soft-deleted contract cannot receive new rates.",
          "contractId",
          "contract-deleted",
        );
      }
      const existing = await transaction.clientHourRates.findByNaturalKey(
        exactActor.employerId,
        contract.id,
        patch.effectiveDate,
      );
      if (existing === null) {
        const hourRate =
          patch.hourRate ??
          failInvalid(
            "hourRate",
            "is required when creating a new client-hour rate row.",
          );
        const rate = buildClientRate(
          {
            tenantId: exactActor.employerId,
            now: currentTimestamp(runtime.clock),
            id: nextId(runtime),
          },
          contract,
          {
            effectiveDate: patch.effectiveDate,
            hourRate,
            cloudUserCost:
              patch.cloudUserCost === undefined ? null : patch.cloudUserCost,
            cloudWithinLimitCost:
              patch.cloudWithinLimitCost === undefined
                ? null
                : patch.cloudWithinLimitCost,
            cloudOverLimitCost:
              patch.cloudOverLimitCost === undefined
                ? null
                : patch.cloudOverLimitCost,
            comment: patch.comment === undefined ? null : patch.comment,
          },
        );
        await transaction.clientHourRates.insert(rate);
        logSafely(
          runtime.logger,
          "info",
          `${CONTRACTS_RATES_LOG_MARKERS.upsertRate} Client rate created.`,
        );
        return projectClientHourRate(rate);
      }
      const merged = mergeClientRatePatch(existing, patch);
      if (sameClientRateContent(existing, merged)) {
        return projectClientHourRate(existing);
      }
      const next: ClientHourRate = Object.freeze({
        ...existing,
        hourRate: merged.hourRate,
        cloudUserCost: merged.cloudUserCost,
        cloudWithinLimitCost: merged.cloudWithinLimitCost,
        cloudOverLimitCost: merged.cloudOverLimitCost,
        comment: merged.comment,
        version: existing.version + 1n,
        updatedAt: currentTimestamp(runtime.clock),
      });
      await transaction.clientHourRates.save(next, existing.version);
      logSafely(
        runtime.logger,
        "info",
        `${CONTRACTS_RATES_LOG_MARKERS.upsertRate} Client rate updated.`,
      );
      return projectClientHourRate(next);
    });
  };

  const listClientHourRates = async (
    actor: ContractsRatesActor,
    clientId: string,
  ): Promise<readonly ClientHourRateView[]> => {
    const exactActor = requireActor(actor);
    if (!canReadClientHourRate(exactActor)) {
      failPolicy(
        "The actor may not read client hour rates.",
        "permission",
        "rate-read",
      );
    }
    const exactClientId = requireId(clientId, "clientId");
    return runtime.transactions.run(async (transaction) => {
      const records = await transaction.clientHourRates.listByClient(
        exactActor.employerId,
        exactClientId,
      );
      logSafely(
        runtime.logger,
        "info",
        `${CONTRACTS_RATES_LOG_MARKERS.listRates} Client rates listed.`,
      );
      return Object.freeze(records.map((record) => projectClientHourRate(record)));
    });
  };

  const listContractRates = async (
    actor: ContractsRatesActor,
    contractId: string,
  ): Promise<readonly ClientHourRateView[]> => {
    const exactActor = requireActor(actor);
    if (!canReadClientHourRate(exactActor)) {
      failPolicy(
        "The actor may not read client hour rates.",
        "permission",
        "rate-read",
      );
    }
    const exactContractId = requireId(contractId, "contractId");
    return runtime.transactions.run(async (transaction) => {
      await requireContract(transaction, exactActor, exactContractId);
      const records = await transaction.clientHourRates.listByContract(
        exactActor.employerId,
        exactContractId,
      );
      logSafely(
        runtime.logger,
        "info",
        `${CONTRACTS_RATES_LOG_MARKERS.listRates} Contract rates listed.`,
      );
      return Object.freeze(records.map((record) => projectClientHourRate(record)));
    });
  };

  return Object.freeze({
    upsertClientHourRate,
    listClientHourRates,
    listContractRates,
  });
}

function createEmployeeRateService(
  runtime: ContractsRatesRuntime,
): EmployeeRateService {
  const upsertEmployeeRate = async (
    actor: ContractsRatesActor,
    input: EmployeeRateInput,
  ): Promise<EmployeeRateView> => {
    const exactActor = requireActor(actor);
    assertRateWrite(exactActor, "employee");
    const record = requirementRecord(input, "input");
    const employeeId = requireId(record.employeeId, "employeeId");
    const patch = normalizeEmployeeRatePatch(input);
    return runtime.transactions.run(async (transaction) => {
      const exists = await runtime.employees.exists({
        tenantId: exactActor.employerId,
        employeeId,
      });
      if (!exists) {
        failUnknownReference("employeeId", "employee");
      }
      const existing = await transaction.employeeRates.findByNaturalKey(
        exactActor.employerId,
        employeeId,
        patch.effectiveDate,
      );
      if (existing === null) {
        const zero = parseDecimal("0.00");
        const rate = buildEmployeeRate(
          {
            tenantId: exactActor.employerId,
            now: currentTimestamp(runtime.clock),
            id: nextId(runtime),
          },
          employeeId,
          {
            effectiveDate: patch.effectiveDate,
            executorRate: patch.executorRate ?? zero,
            responsibleRate: patch.responsibleRate ?? zero,
            traineeRate: patch.traineeRate ?? zero,
            fixedPay: patch.fixedPay ?? zero,
            rfcRate: patch.rfcRate ?? zero,
            comment: patch.comment === undefined ? null : patch.comment,
          },
        );
        await transaction.employeeRates.insert(rate);
        logSafely(
          runtime.logger,
          "info",
          `${CONTRACTS_RATES_LOG_MARKERS.upsertRate} Employee rate created.`,
        );
        return projectEmployeeRate(rate);
      }
      const merged = mergeEmployeeRatePatch(existing, patch);
      if (sameEmployeeRateContent(existing, merged)) {
        return projectEmployeeRate(existing);
      }
      const next: EmployeeRate = Object.freeze({
        ...existing,
        executorRate: merged.executorRate,
        responsibleRate: merged.responsibleRate,
        traineeRate: merged.traineeRate,
        fixedPay: merged.fixedPay,
        rfcRate: merged.rfcRate,
        comment: merged.comment,
        version: existing.version + 1n,
        updatedAt: currentTimestamp(runtime.clock),
      });
      await transaction.employeeRates.save(next, existing.version);
      logSafely(
        runtime.logger,
        "info",
        `${CONTRACTS_RATES_LOG_MARKERS.upsertRate} Employee rate updated.`,
      );
      return projectEmployeeRate(next);
    });
  };

  const listEmployeeRates = async (
    actor: ContractsRatesActor,
    employeeId: string,
  ): Promise<readonly EmployeeRateView[]> => {
    const exactActor = requireActor(actor);
    if (!canReadEmployeeRate(exactActor)) {
      failPolicy(
        "The actor may not read employee rates.",
        "permission",
        "rate-read",
      );
    }
    const exactEmployeeId = requireId(employeeId, "employeeId");
    return runtime.transactions.run(async (transaction) => {
      const records = await transaction.employeeRates.listByEmployee(
        exactActor.employerId,
        exactEmployeeId,
      );
      logSafely(
        runtime.logger,
        "info",
        `${CONTRACTS_RATES_LOG_MARKERS.listRates} Employee rates listed.`,
      );
      return Object.freeze(records.map((record) => projectEmployeeRate(record)));
    });
  };

  return Object.freeze({ upsertEmployeeRate, listEmployeeRates });
}

function createPartnerRateService(
  runtime: ContractsRatesRuntime,
): PartnerRateService {
  const upsertPartnerRate = async (
    actor: ContractsRatesActor,
    input: PartnerRateInput,
  ): Promise<PartnerRateView> => {
    const exactActor = requireActor(actor);
    assertRateWrite(exactActor, "partner");
    const record = requirementRecord(input, "input");
    const counterpartyId = requireId(record.counterpartyId, "counterpartyId");
    const normalized = normalizePartnerRate(input);
    return runtime.transactions.run(async (transaction) => {
      const exists = await runtime.counterparties.exists({
        tenantId: exactActor.employerId,
        counterpartyId,
      });
      if (!exists) {
        failUnknownReference("counterpartyId", "counterparty");
      }
      const existing = await transaction.partnerRates.findByNaturalKey(
        exactActor.employerId,
        counterpartyId,
        normalized.effectiveDate,
      );
      if (existing === null) {
        const rate = buildPartnerRate(
          {
            tenantId: exactActor.employerId,
            now: currentTimestamp(runtime.clock),
            id: nextId(runtime),
          },
          counterpartyId,
          normalized,
        );
        await transaction.partnerRates.insert(rate);
        logSafely(
          runtime.logger,
          "info",
          `${CONTRACTS_RATES_LOG_MARKERS.upsertRate} Partner rate created.`,
        );
        return projectPartnerRate(rate);
      }
      if (samePartnerRateContent(existing, normalized)) {
        return projectPartnerRate(existing);
      }
      const next: PartnerRate = Object.freeze({
        ...existing,
        rate: normalized.rate,
        version: existing.version + 1n,
        updatedAt: currentTimestamp(runtime.clock),
      });
      await transaction.partnerRates.save(next, existing.version);
      logSafely(
        runtime.logger,
        "info",
        `${CONTRACTS_RATES_LOG_MARKERS.upsertRate} Partner rate updated.`,
      );
      return projectPartnerRate(next);
    });
  };

  const listPartnerRates = async (
    actor: ContractsRatesActor,
    counterpartyId: string,
  ): Promise<readonly PartnerRateView[]> => {
    const exactActor = requireActor(actor);
    if (!canReadPartnerRate(exactActor)) {
      failPolicy(
        "The actor may not read partner rates.",
        "permission",
        "rate-read",
      );
    }
    const exactCounterpartyId = requireId(counterpartyId, "counterpartyId");
    return runtime.transactions.run(async (transaction) => {
      const records = await transaction.partnerRates.listByCounterparty(
        exactActor.employerId,
        exactCounterpartyId,
      );
      logSafely(
        runtime.logger,
        "info",
        `${CONTRACTS_RATES_LOG_MARKERS.listRates} Partner rates listed.`,
      );
      return Object.freeze(records.map((record) => projectPartnerRate(record)));
    });
  };

  return Object.freeze({ upsertPartnerRate, listPartnerRates });
}

// ---------------------------------------------------------------------------
// In-memory adapters
// ---------------------------------------------------------------------------

interface ContractsRatesState {
  readonly contracts: Map<string, Contract>;
  readonly clientHourRates: Map<string, ClientHourRate>;
  readonly employeeRates: Map<string, EmployeeRate>;
  readonly partnerRates: Map<string, PartnerRate>;
}

export interface ContractsRatesSnapshot {
  readonly contracts: readonly Contract[];
  readonly clientHourRates: readonly ClientHourRate[];
  readonly employeeRates: readonly EmployeeRate[];
  readonly partnerRates: readonly PartnerRate[];
}

export interface InMemoryContractsRatesStoreOptions {
  readonly logger?: DatabaseLogger;
}

function emptyState(): ContractsRatesState {
  return {
    contracts: new Map(),
    clientHourRates: new Map(),
    employeeRates: new Map(),
    partnerRates: new Map(),
  };
}

function cloneState(state: ContractsRatesState): ContractsRatesState {
  return {
    contracts: new Map(state.contracts),
    clientHourRates: new Map(state.clientHourRates),
    employeeRates: new Map(state.employeeRates),
    partnerRates: new Map(state.partnerRates),
  };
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
  map.set(key, record);
}

function createInMemoryTransaction(
  state: ContractsRatesState,
  id: string,
): ContractsTransaction {
  const contracts: ContractRepository = Object.freeze({
    findById: async (recordId: string): Promise<Contract | null> =>
      state.contracts.get(recordId) ?? null,
    findBySourceCode: async (
      tenantId: string,
      sourceCode: string,
    ): Promise<Contract | null> => {
      for (const record of state.contracts.values()) {
        if (
          record.tenantId === tenantId &&
          record.sourceCode === sourceCode
        ) {
          return record;
        }
      }
      return null;
    },
    listByTenant: async (tenantId: string): Promise<readonly Contract[]> =>
      Object.freeze(
        [...state.contracts.values()].filter(
          (record) => record.tenantId === tenantId,
        ),
      ),
    listByCounterparty: async (
      counterpartyId: string,
    ): Promise<readonly Contract[]> => {
      const matches = [...state.contracts.values()].filter(
        (record) => record.counterpartyId === counterpartyId,
      );
      // The in-memory adapter has no external session scope, so it derives the
      // client scope from the stored rows. Reused counterparty ids across tenants
      // are ambiguous and must fail closed instead of leaking another tenant.
      const tenants = new Set(matches.map((record) => record.tenantId));
      if (tenants.size > 1) {
        failPolicy(
          "The counterparty scope is ambiguous across tenants.",
          "counterpartyId",
          "tenant",
        );
      }
      return Object.freeze(matches);
    },
    insert: async (record: Contract): Promise<void> => {
      if (state.contracts.has(record.id)) {
        failInvalid("id", "must be unique.");
      }
      if (record.sourceCode !== null) {
        for (const other of state.contracts.values()) {
          if (
            other.tenantId === record.tenantId &&
            other.sourceCode === record.sourceCode
          ) {
            failDuplicateSource(record.sourceCode);
          }
        }
      }
      state.contracts.set(record.id, record);
    },
    save: async (
      record: Contract,
      expectedVersion: bigint,
    ): Promise<void> => {
      saveVersioned(
        state.contracts,
        record.id,
        record,
        expectedVersion,
        "contract",
      );
    },
  });

  const clientHourRates: ClientHourRateRepository = Object.freeze({
    findByNaturalKey: async (
      tenantId: string,
      contractId: string,
      effectiveDate: string,
    ): Promise<ClientHourRate | null> => {
      for (const record of state.clientHourRates.values()) {
        if (
          record.tenantId === tenantId &&
          record.contractId === contractId &&
          record.effectiveDate === effectiveDate
        ) {
          return record;
        }
      }
      return null;
    },
    listByClient: async (
      tenantId: string,
      clientId: string,
    ): Promise<readonly ClientHourRate[]> =>
      Object.freeze(
        [...state.clientHourRates.values()].filter(
          (record) =>
            record.tenantId === tenantId && record.clientId === clientId,
        ),
      ),
    listByContract: async (
      tenantId: string,
      contractId: string,
    ): Promise<readonly ClientHourRate[]> =>
      Object.freeze(
        [...state.clientHourRates.values()].filter(
          (record) =>
            record.tenantId === tenantId && record.contractId === contractId,
        ),
      ),
    insert: async (record: ClientHourRate): Promise<void> => {
      if (state.clientHourRates.has(record.id)) {
        failInvalid("id", "must be unique.");
      }
      const contract = state.contracts.get(record.contractId);
      if (contract === undefined) {
        failInvalid("contractId", "must reference an existing contract.");
      }
      if (contract.tenantId !== record.tenantId) {
        failPolicy(
          "The record belongs to a different tenant.",
          "tenantId",
          "tenant",
        );
      }
      if (contract.counterpartyId !== record.clientId) {
        failInvalid("clientId", "must match the contract owner.");
      }
      state.clientHourRates.set(record.id, record);
    },
    save: async (
      record: ClientHourRate,
      expectedVersion: bigint,
    ): Promise<void> => {
      saveVersioned(
        state.clientHourRates,
        record.id,
        record,
        expectedVersion,
        "clientHourRate",
      );
    },
  });

  const employeeRates: EmployeeRateRepository = Object.freeze({
    findByNaturalKey: async (
      tenantId: string,
      employeeId: string,
      effectiveDate: string,
    ): Promise<EmployeeRate | null> => {
      for (const record of state.employeeRates.values()) {
        if (
          record.tenantId === tenantId &&
          record.employeeId === employeeId &&
          record.effectiveDate === effectiveDate
        ) {
          return record;
        }
      }
      return null;
    },
    listByEmployee: async (
      tenantId: string,
      employeeId: string,
    ): Promise<readonly EmployeeRate[]> =>
      Object.freeze(
        [...state.employeeRates.values()].filter(
          (record) =>
            record.tenantId === tenantId && record.employeeId === employeeId,
        ),
      ),
    insert: async (record: EmployeeRate): Promise<void> => {
      if (state.employeeRates.has(record.id)) {
        failInvalid("id", "must be unique.");
      }
      state.employeeRates.set(record.id, record);
    },
    save: async (
      record: EmployeeRate,
      expectedVersion: bigint,
    ): Promise<void> => {
      saveVersioned(
        state.employeeRates,
        record.id,
        record,
        expectedVersion,
        "employeeRate",
      );
    },
  });

  const partnerRates: PartnerRateRepository = Object.freeze({
    findByNaturalKey: async (
      tenantId: string,
      counterpartyId: string,
      effectiveDate: string,
    ): Promise<PartnerRate | null> => {
      for (const record of state.partnerRates.values()) {
        if (
          record.tenantId === tenantId &&
          record.counterpartyId === counterpartyId &&
          record.effectiveDate === effectiveDate
        ) {
          return record;
        }
      }
      return null;
    },
    listByCounterparty: async (
      tenantId: string,
      counterpartyId: string,
    ): Promise<readonly PartnerRate[]> =>
      Object.freeze(
        [...state.partnerRates.values()].filter(
          (record) =>
            record.tenantId === tenantId &&
            record.counterpartyId === counterpartyId,
        ),
      ),
    insert: async (record: PartnerRate): Promise<void> => {
      if (state.partnerRates.has(record.id)) {
        failInvalid("id", "must be unique.");
      }
      state.partnerRates.set(record.id, record);
    },
    save: async (
      record: PartnerRate,
      expectedVersion: bigint,
    ): Promise<void> => {
      saveVersioned(
        state.partnerRates,
        record.id,
        record,
        expectedVersion,
        "partnerRate",
      );
    },
  });

  return Object.freeze({
    id,
    contracts,
    clientHourRates,
    employeeRates,
    partnerRates,
  });
}

/**
 * In-memory adapter for tests and local composition. Each run clones the whole
 * state, commits by swapping the clone and rolls back by discarding it. Runs are
 * serialized so concurrent callers cannot lose committed writes.
 */
export class InMemoryContractsRatesStore
  implements ContractsTransactionManager
{
  #state: ContractsRatesState = emptyState();
  #tail: Promise<void> = Promise.resolve();
  #transactionCounter = 0;
  readonly #logger: DatabaseLogger;

  constructor(options: InMemoryContractsRatesStoreOptions = {}) {
    this.#logger = resolveLogger(options.logger);
  }

  run = async <TResult>(
    operation: (transaction: ContractsTransaction) => Promise<TResult>,
  ): Promise<TResult> => {
    if (typeof operation !== "function") {
      failInvalid("operation", "must be a function.");
    }
    const previous = this.#tail;
    let release: (() => void) | undefined;
    this.#tail = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    const draft = cloneState(this.#state);
    this.#transactionCounter += 1;
    try {
      const result = await operation(
        createInMemoryTransaction(draft, `tx-${this.#transactionCounter}`),
      );
      this.#state = draft;
      logSafely(
        this.#logger,
        "info",
        `${CONTRACTS_RATES_LOG_MARKERS.commit} Transaction committed.`,
      );
      return result;
    } catch (error) {
      logSafely(
        this.#logger,
        "info",
        `${CONTRACTS_RATES_LOG_MARKERS.rollback} Transaction rolled back.`,
      );
      throw error;
    } finally {
      release?.();
    }
  };

  snapshot = (): ContractsRatesSnapshot =>
    Object.freeze({
      contracts: Object.freeze([...this.#state.contracts.values()]),
      clientHourRates: Object.freeze([
        ...this.#state.clientHourRates.values(),
      ]),
      employeeRates: Object.freeze([...this.#state.employeeRates.values()]),
      partnerRates: Object.freeze([...this.#state.partnerRates.values()]),
    });
}

export function createInMemoryContractsRatesStore(
  options: InMemoryContractsRatesStoreOptions = {},
): InMemoryContractsRatesStore {
  return new InMemoryContractsRatesStore(options);
}

// ---------------------------------------------------------------------------
// Small helpers used by composition and validation
// ---------------------------------------------------------------------------

function requireDate(value: unknown, field: string): Date {
  if (!(value instanceof Date) || Number.isNaN(value.getTime())) {
    failInvalid(field, "must be a valid Date.");
  }
  return value;
}

function requirePartNumber(value: string | undefined, field: string): number {
  if (value === undefined) {
    failInvalid("businessTime", `did not return a ${field} part.`);
  }
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 0) {
    failInvalid("businessTime", `returned an invalid ${field} part.`);
  }
  return parsed;
}

function padNumber(value: number, width: number): string {
  return value.toString().padStart(width, "0");
}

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

function resolveLogger(logger: DatabaseLogger | undefined): DatabaseLogger {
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
    cryptoApi !== undefined &&
    typeof cryptoApi.randomUUID === "function"
  ) {
    return cryptoApi.randomUUID();
  }
  throw new ContractsRatesError(
    "CONTRACTSRATES_INVALID_INPUT",
    "idGenerator must be supplied when crypto.randomUUID is unavailable.",
    { field: "idGenerator" },
  );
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

function resolveBusinessTime(
  businessTime: ContractsBusinessTimePort | undefined,
  timeZone: string | undefined,
  clock: Clock,
): ContractsBusinessTimePort {
  if (businessTime === undefined) {
    return createContractsBusinessTimePort({
      timeZone: timeZone ?? "Europe/Moscow",
      clock,
    });
  }
  if (
    businessTime === null ||
    typeof businessTime !== "object" ||
    typeof businessTime.toBusinessDate !== "function"
  ) {
    failInvalid("businessTime", "must provide a toBusinessDate() function.");
  }
  return businessTime;
}

function resolveCurrency(currency: string | undefined): string {
  if (currency === undefined) {
    return "RUB";
  }
  if (typeof currency !== "string" || !/^[A-Z]{3}$/.test(currency)) {
    failInvalid("currency", "must be an uppercase three-letter currency code.");
  }
  return currency;
}

/**
 * Wrap the injected unit of work so an infrastructure failure (driver, connection,
 * unexpected adapter throw) surfaces as CONTRACTSRATES_TRANSACTION_FAILED. Our own
 * typed errors pass through unchanged. The raw cause is retained for callers but is
 * never logged or serialised by this module.
 */
function wrapTransactionBoundary(
  transactions: ContractsTransactionManager,
): ContractsTransactionManager {
  return Object.freeze({
    run: async <TResult>(
      operation: (transaction: ContractsTransaction) => Promise<TResult>,
    ): Promise<TResult> => {
      try {
        return await transactions.run(operation);
      } catch (error) {
        if (isContractsRatesError(error)) {
          throw error;
        }
        throw new ContractsRatesError(
          "CONTRACTSRATES_TRANSACTION_FAILED",
          "The contracts/rates transaction failed before a successful commit.",
          { cause: error },
        );
      }
    },
  });
}

// ---------------------------------------------------------------------------
// Composition
// ---------------------------------------------------------------------------

// START_CONTRACT: createContractsRates
// INPUTS: Injected transaction manager, optional clock/logger/id generator/business time and reference ports.
// OUTPUTS: Frozen contract, rate-resolver, client/employee/partner rate services and the money currency.
// ERRORS: CONTRACTSRATES_INVALID_INPUT for a malformed dependency or currency code. Operations run
//         through the returned services surface infrastructure failures as
//         CONTRACTSRATES_TRANSACTION_FAILED; typed domain errors pass through unchanged.
// END_CONTRACT: createContractsRates
export function createContractsRates(
  options: CreateContractsRatesOptions,
): ContractsRates {
  if (options === null || typeof options !== "object") {
    failInvalid("options", "must be an object.");
  }
  const transactions = options.transactions;
  if (
    transactions === null ||
    typeof transactions !== "object" ||
    typeof transactions.run !== "function"
  ) {
    failInvalid("transactions", "must provide a run() function.");
  }
  const clock = resolveClock(options.clock);
  const runtime: ContractsRatesRuntime = Object.freeze({
    transactions: wrapTransactionBoundary(transactions),
    clock,
    logger: resolveLogger(options.logger),
    idGenerator: resolveIdGenerator(options.idGenerator),
    businessTime: resolveBusinessTime(options.businessTime, options.timeZone, clock),
    counterparties: options.counterparties ?? ACCEPT_ALL_REFERENCE_PORT,
    employees:
      options.employees ?? ACCEPT_ALL_EMPLOYEE_REFERENCE_PORT,
    organizations:
      options.organizations ?? ACCEPT_ALL_ORGANIZATION_REFERENCE_PORT,
    currency: resolveCurrency(options.currency),
  });
  return Object.freeze({
    contracts: createContractService(runtime),
    rates: createRateResolver(runtime),
    clientRates: createClientRateService(runtime),
    employeeRates: createEmployeeRateService(runtime),
    partnerRates: createPartnerRateService(runtime),
    currency: runtime.currency,
  });
}
