// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Provide atomic posting, reversal, payment bridges and balance queries equivalent to SUP accumulation registers.
// SCOPE: Declarative dump-derived register definitions, recorder-subordinate movement records keyed by recorder and line number, exact-decimal turnover aggregation in both directions, replace-by-recorder posting and unposting inside a caller transaction, audit-preserving reversal entries, protected-unpost policy, canonical-permission authorization for financial reads and mutations, and pure movement builders for the confirmed posting documents.
// DEPENDS: M-002 Clock/IdGenerator/DatabaseLogger, PgExecutor transaction port, exact Decimal and canonical UTC timestamp primitives; M-003 canonical 13-permission identity vocabulary and internal role grants (structurally mirrored, never imported and never extended, to avoid a data->domain package cycle); M-021/M-022 document identifiers are opaque reference ids, never redefined here.
// POLICY: Register semantics come only from sup_conf_xml AccumulationRegisters and the documents that list them in RegisterRecords. No register, dimension, resource, attribute or recorder is invented; every unknown name, reference type, scale, precision or sign fails closed with a typed error. Posting replaces one recorder's movements and mutates the period/dimension aggregates in the same caller transaction; replaying identical lines is a no-op. Unposting removes exactly that recorder's movements and is refused when a downstream dependency probe reports references. Reversal keeps the original rows and appends compensating entries. Logs are fixed markers without recorder ids, dimension values, decimals or payloads.
// LINKS: docs/modules/M-030.xml; docs/verification/V-M-030.xml
// END_MODULE_CONTRACT

// START_MODULE_MAP
// LEDGER_REGISTERS -> frozen registry of the five confirmed SUP accumulation registers with dump source UUIDs
// getRegisterDefinition -> fail-closed registry lookup by canonical Russian register name
// createLedgerService -> posting, unposting, reversal, bridge posting, balance, turnover and audit queries
// PostingService -> replace-by-recorder idempotent posting and protected unposting inside a caller transaction
// ReversalService -> audit-preserving compensating movements for one recorder
// BalanceQuery -> current net/receipt/expense totals and grouped turnovers by dimension set and period range
// LedgerStore/LedgerTransaction -> transaction-bound persistence port (M-002 PgExecutor) with in-memory adapters
// createInMemoryLedgerStore -> deterministic snapshot/rollback store with injectable fault seam for atomicity tests
// createInMemoryLedgerDependencyProbe -> downstream-dependency probe used by protected unpost
// buildLeaveSheetMovements -> ОтпускнойЛист -> РасчетОтпускныхДней movement builder
// buildTimesheetBridgeMovements -> ЛистУчета -> ОплатаПоRFC + ПотериПоЛУВР + ПотериПоЛУВРДетали bridge builders
// buildPayrollSheetMovements -> РасчетныйЛист -> РасчетныйЛист movement builder
// END_MODULE_MAP

// START_CHANGE_SUMMARY
// - Add the dump-derived registry for all five accumulation registers SUP posts: ОплатаПоRFC, ПотериПоЛУВР, ПотериПоЛУВРДетали, РасчетныйЛист and РасчетОтпускныхДней.
//   Evidence: sup_conf_xml/AccumulationRegisters/*.xml RegisterType=Turnovers, WriteMode omitted (1C default RecorderSubordinate; the dump writes WriteMode explicitly only for information registers: 47 Independent and 5 RecorderSubordinate), and RegisterRecords in Documents/ОтпускнойЛист.xml, Documents/ЛистУчета.xml and Documents/РасчетныйЛист.xml.
//   Dimensions keep their dump declaration order, reference type (CatalogRef.Сотрудники, CatalogRef.Контрагенты, DocumentRef.Проект, DocumentRef.Задание) and DenyIncompleteValues requiredness; resources keep exact Digits/FractionDigits/AllowedSign; the РасчетОтпускныхДней attribute СтоимостьДня is modelled as a non-aggregated typed attribute.
//   No independent accumulation register exists in the dump: WriteMode is still declared per definition so an independent register can never be silently posted as recorder-subordinate, and posting requires the dump-listed recorder.
// - Add the generic recorder-subordinate ledger: movements keyed by tenant + recorder reference + line number with canonical UTC period, ordered typed dimensions, exact normalized resources and optional attributes.
// - Add replace-by-recorder posting (identical replay is a no-op), unpost-by-recorder, and audit-preserving reversal entries that are appended and never overwrite history.
//   Documents declare RegisterRecordsDeletion=AutoDeleteOnUnpost and RegisterRecordsWritingOnPost=WriteSelected, which is why posting replaces one recorder's records and unposting removes them; reversal entries are the M-030 audit-preserving extension, built internally, so they may negate Nonnegative source resources.
// - Add maintained period/dimension aggregates updated with the movements inside the caller transaction, with receipt and expense totals kept in both directions and net = receipt - expense.
// - Add exact bigint-backed decimal accumulation with no floats, canonical scale normalization, precision/sign validation and deterministic ordering for balances, turnovers and audit listings.
// - Add protected-unpost refusal through an injected downstream dependency probe; the probe defaults to no dependencies and production wiring is deferred to M-031/M-032 integration.
// - Add pure movement builders for the dump posting procedures: ОтпускнойЛист (payable days = Max(Min(days, accumulated), 0)), ЛистУчета (conditional ОплатаПоRFC rows, ПотериПоЛУВР header and reconciled ПотериПоЛУВРДетали detail totals) and РасчетныйЛист (seven payroll resources).
//   The timesheet detail builder takes Клиент and Проект from the document exactly like the dump query and only varies Подпроект per row; the header/detail difference goes to the deterministic first subproject row, so the register totals match the dump even though 1C leaves the group order unspecified.
// - Support recorder-excluded balance and turnover reads, which mirror the 1C turnover query that excludes the recorder being posted and feeds the vacation-sheet payable-days calculation.
// - Mirror M-003's canonical 13-permission vocabulary and internal role grants structurally; financial reads need payroll:read and unpost/reversal additionally need the administrator or manager role. No ledger-specific permission is invented and client actors are denied.
// - Report to the controller: the contract's two error codes are kept and refined by a typed reason (unknown-register, unknown-dimension, unknown-resource, unknown-attribute, unknown-recorder, dimension-type-mismatch, resource-type-mismatch, resource-scale-mismatch, resource-sign-mismatch, required-dimension-missing, invalid-period, invalid-range, invalid-input/invalid-line, actor-invalid, permission-vocabulary, permission-denied, protected-unpost), and LEDGERENGINE_TRANSACTION_FAILED is added for store failures.
// - Deferred, never invented: the PostgreSQL LedgerStore adapter (the transaction-bound port is wired to M-002 PgExecutor and the in-memory adapter is fully tested), concurrency locking for the SQL adapter, tenant row-level security beyond the tenant key carried on every movement/aggregate, information-register projections written by the same documents (ЛистУчета, РасчетныйЛистПоЗадачам, RFCДляОплаты), the 1C status/notification side effects of posting, and the 1C conditional-write stale-movement quirk for ОплатаПоRFC when a client stops paying by RFC.
// END_CHANGE_SUMMARY

import type {
  Clock,
  DatabaseLogger,
  Decimal,
  IdGenerator,
  PgExecutor,
  UtcTimestamp,
} from "../foundation/index";
import {
  SYSTEM_CLOCK,
  addDecimal,
  compareDecimal,
  decimalFromParts,
  formatDecimal,
  parseDecimal,
  subtractDecimal,
  toUtcTimestamp,
} from "../foundation/index";

// ---------------------------------------------------------------------------
// Typed errors
// ---------------------------------------------------------------------------

export type LedgerEngineErrorCode =
  | "LEDGERENGINE_INVALID_INPUT"
  | "LEDGERENGINE_POLICY_VIOLATION"
  | "LEDGERENGINE_TRANSACTION_FAILED";

export type LedgerEngineErrorReason =
  | "unknown-register"
  | "unknown-dimension"
  | "unknown-resource"
  | "unknown-attribute"
  | "unknown-recorder"
  | "dimension-type-mismatch"
  | "resource-type-mismatch"
  | "resource-scale-mismatch"
  | "resource-sign-mismatch"
  | "required-dimension-missing"
  | "invalid-period"
  | "invalid-range"
  | "invalid-input"
  | "invalid-line"
  | "actor-invalid"
  | "permission-vocabulary"
  | "permission-denied"
  | "protected-unpost"
  | "store-failure";

export interface LedgerDependency {
  /** Stable kind of the downstream reference, for example "payrollSheet" or "timesheet". */
  readonly entity: string;
  readonly id: string;
  /** Human label that must never contain payroll amounts or personal data. */
  readonly label: string;
}

export interface LedgerEngineErrorOptions {
  readonly field?: string | undefined;
  readonly register?: string | undefined;
  readonly recorder?: LedgerRecorderRef | undefined;
  readonly dependencies?: readonly LedgerDependency[] | undefined;
  readonly cause?: unknown;
}

export class LedgerEngineError extends Error {
  readonly code: LedgerEngineErrorCode;
  readonly reason: LedgerEngineErrorReason;
  readonly field: string | undefined;
  readonly register: string | undefined;
  readonly recorder: LedgerRecorderRef | undefined;
  readonly dependencies: readonly LedgerDependency[];
  override readonly cause: unknown;

  constructor(
    code: LedgerEngineErrorCode,
    reason: LedgerEngineErrorReason,
    message: string,
    options: LedgerEngineErrorOptions = {},
  ) {
    super(message);
    this.name = "LedgerEngineError";
    this.code = code;
    this.reason = reason;
    this.field = options.field;
    this.register = options.register;
    this.recorder = options.recorder;
    this.dependencies = options.dependencies ?? Object.freeze([]);
    this.cause = options.cause;
  }
}

export const LEDGER_LOG_MARKERS = Object.freeze({
  validateMovements: "[LedgerEngine][PostingService][BLOCK_VALIDATE_MOVEMENTS]",
  postMovements: "[LedgerEngine][PostingService][BLOCK_POST_MOVEMENTS]",
  idempotentReplay: "[LedgerEngine][PostingService][BLOCK_IDEMPOTENT_REPLAY]",
  unpost: "[LedgerEngine][PostingService][BLOCK_UNPOST]",
  reversePosting: "[LedgerEngine][ReversalService][BLOCK_REVERSE_POSTING]",
  balance: "[LedgerEngine][BalanceService][BLOCK_BALANCE]",
  turnovers: "[LedgerEngine][BalanceService][BLOCK_TURNOVERS]",
  listMovements: "[LedgerEngine][BalanceService][BLOCK_LIST_MOVEMENTS]",
  storeCommit: "[LedgerEngine][InMemoryLedgerStore][BLOCK_COMMIT]",
  storeRollback: "[LedgerEngine][InMemoryLedgerStore][BLOCK_ROLLBACK]",
});

// ---------------------------------------------------------------------------
// Canonical M-003 permission vocabulary (structurally mirrored, never extended)
// ---------------------------------------------------------------------------

export const LEDGER_PERMISSIONS = Object.freeze([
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

export type LedgerPermission = (typeof LEDGER_PERMISSIONS)[number];

const PERMISSION_SET: ReadonlySet<string> = new Set(LEDGER_PERMISSIONS);

/**
 * Canonical role grants mirror M-003 exactly. A role can never acquire ledger
 * authority that M-003 does not grant it, and an unknown role grants nothing.
 */
const ROLE_PERMISSIONS: Readonly<Record<string, readonly LedgerPermission[]>> =
  Object.freeze({
    administrator: LEDGER_PERMISSIONS,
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

export interface LedgerActor {
  readonly id: string;
  readonly employerId: string;
  readonly kind: "internal" | "client";
  readonly roles: readonly string[];
  readonly permissions: readonly LedgerPermission[];
}

/** Canonical roles allowed to unpost or reverse financial register movements. */
export const LEDGER_FINANCIAL_MUTATION_ROLES = Object.freeze([
  "administrator",
  "manager",
] as const);

// ---------------------------------------------------------------------------
// Dump-derived register definitions
// ---------------------------------------------------------------------------

export const LEDGER_RECORDER_DOCUMENTS = Object.freeze([
  "ОтпускнойЛист",
  "ЛистУчета",
  "РасчетныйЛист",
] as const);

export type LedgerRecorderDocument = (typeof LEDGER_RECORDER_DOCUMENTS)[number];

export type LedgerReferenceType =
  | "catalog:Сотрудники"
  | "catalog:Контрагенты"
  | "document:Проект"
  | "document:Задание";

export interface LedgerReference {
  readonly type: LedgerReferenceType;
  readonly id: string;
}

export interface LedgerRecorderRef {
  readonly documentType: LedgerRecorderDocument;
  readonly id: string;
  readonly tenantId: string;
}

export interface LedgerDimensionDefinition {
  readonly name: string;
  readonly refType: LedgerReferenceType;
  readonly order: number;
  /** From DenyIncompleteValues: a required dimension may never be empty. */
  readonly required: boolean;
  readonly useInTotals: boolean;
}

export interface LedgerResourceDefinition {
  readonly name: string;
  readonly type: "decimal";
  /** 1C Digits: the total number of digits of the value. */
  readonly digits: number;
  /** 1C FractionDigits: the maximum number of fractional digits. */
  readonly scale: number;
  /** 1C AllowedSign for the resource type. */
  readonly allowedSign: "any" | "nonnegative";
  readonly order: number;
}

export interface LedgerAttributeDefinition {
  readonly name: string;
  readonly type: "decimal";
  readonly digits: number;
  readonly scale: number;
  readonly allowedSign: "any" | "nonnegative";
  readonly order: number;
}

export interface LedgerRegisterDefinition {
  readonly name: string;
  readonly sourceUuid: string;
  /** 1C RegisterType: all confirmed registers are Turnovers. */
  readonly kind: "turnovers";
  /** WriteMode: every confirmed register omits WriteMode, so the 1C default applies. */
  readonly writeMode: "recorder-subordinate" | "independent";
  /** Period standard attribute type: canonical UTC timestamps only. */
  readonly periodKind: "utc-timestamp";
  /** Documents listing this register in RegisterRecords, taken from the dump. */
  readonly recorders: readonly LedgerRecorderDocument[];
  readonly dimensions: readonly LedgerDimensionDefinition[];
  readonly resources: readonly LedgerResourceDefinition[];
  /** Non-aggregated register attributes (for example РасчетОтпускныхДней.СтоимостьДня). */
  readonly attributes: readonly LedgerAttributeDefinition[];
}

interface RawDimensionDefinition {
  readonly name: string;
  readonly refType: LedgerReferenceType;
  readonly required: boolean;
  readonly useInTotals: boolean;
}

interface RawResourceDefinition {
  readonly name: string;
  readonly digits: number;
  readonly scale: number;
  readonly allowedSign: "any" | "nonnegative";
}

type RawAttributeDefinition = RawResourceDefinition;

interface RawRegisterDefinition {
  readonly name: string;
  readonly sourceUuid: string;
  readonly kind: "turnovers";
  readonly writeMode: "recorder-subordinate" | "independent";
  readonly recorders: readonly LedgerRecorderDocument[];
  readonly dimensions: readonly RawDimensionDefinition[];
  readonly resources: readonly RawResourceDefinition[];
  readonly attributes: readonly RawAttributeDefinition[];
}

function assertUniqueNames(names: readonly string[], register: string): void {
  const seen = new Set<string>();
  for (const name of names) {
    if (seen.has(name)) {
      throw new Error(`Duplicate register field ${name} in ${register}.`);
    }
    seen.add(name);
  }
}

function defineLedgerRegister(
  raw: RawRegisterDefinition,
): LedgerRegisterDefinition {
  if (raw.dimensions.length === 0 || raw.resources.length === 0) {
    throw new Error(`Register ${raw.name} must declare dimensions and resources.`);
  }
  assertUniqueNames(
    [...raw.dimensions, ...raw.resources, ...raw.attributes].map(
      (field) => field.name,
    ),
    raw.name,
  );
  for (const resource of [...raw.resources, ...raw.attributes]) {
    if (
      !Number.isInteger(resource.digits) ||
      !Number.isInteger(resource.scale) ||
      resource.digits <= 0 ||
      resource.scale < 0 ||
      resource.scale > resource.digits
    ) {
      throw new Error(`Invalid number qualifiers for ${raw.name}.${resource.name}.`);
    }
  }
  const dimensions = raw.dimensions.map((dimension, index) =>
    Object.freeze({
      name: dimension.name,
      refType: dimension.refType,
      required: dimension.required,
      useInTotals: dimension.useInTotals,
      order: index + 1,
    }),
  );
  const resources = raw.resources.map((resource, index) =>
    Object.freeze({
      name: resource.name,
      type: "decimal" as const,
      digits: resource.digits,
      scale: resource.scale,
      allowedSign: resource.allowedSign,
      order: index + 1,
    }),
  );
  const attributes = raw.attributes.map((attribute, index) =>
    Object.freeze({
      name: attribute.name,
      type: "decimal" as const,
      digits: attribute.digits,
      scale: attribute.scale,
      allowedSign: attribute.allowedSign,
      order: index + 1,
    }),
  );
  return Object.freeze({
    name: raw.name,
    sourceUuid: raw.sourceUuid,
    kind: raw.kind,
    writeMode: raw.writeMode,
    periodKind: "utc-timestamp" as const,
    recorders: Object.freeze([...raw.recorders]),
    dimensions: Object.freeze(dimensions),
    resources: Object.freeze(resources),
    attributes: Object.freeze(attributes),
  });
}

export const LEDGER_REGISTER_NAMES = Object.freeze([
  "ОплатаПоRFC",
  "ПотериПоЛУВР",
  "ПотериПоЛУВРДетали",
  "РасчетныйЛист",
  "РасчетОтпускныхДней",
] as const);

export type LedgerRegisterName = (typeof LEDGER_REGISTER_NAMES)[number];

const CLIENT_DIMENSION = Object.freeze({
  name: "Клиент",
  refType: "catalog:Контрагенты" as const,
  required: true,
  useInTotals: true,
});
const PROJECT_DIMENSION = Object.freeze({
  name: "Проект",
  refType: "document:Проект" as const,
  required: false,
  useInTotals: true,
});
const EMPLOYEE_DIMENSION = Object.freeze({
  name: "Сотрудник",
  refType: "catalog:Сотрудники" as const,
  required: false,
  useInTotals: true,
});

export const LEDGER_REGISTERS: Readonly<
  Record<LedgerRegisterName, LedgerRegisterDefinition>
> = Object.freeze({
  ОплатаПоRFC: defineLedgerRegister({
    name: "ОплатаПоRFC",
    sourceUuid: "b7929d3f-116c-4a93-a2e3-b75eb9feb302",
    kind: "turnovers",
    writeMode: "recorder-subordinate",
    recorders: Object.freeze(["ЛистУчета"] as const),
    dimensions: Object.freeze([
      CLIENT_DIMENSION,
      PROJECT_DIMENSION,
      Object.freeze({
        name: "Задание",
        refType: "document:Задание" as const,
        required: false,
        useInTotals: true,
      }),
    ]),
    resources: Object.freeze([
      Object.freeze({ name: "Сумма", digits: 15, scale: 2, allowedSign: "nonnegative" as const }),
      Object.freeze({ name: "Трудозатраты", digits: 15, scale: 2, allowedSign: "nonnegative" as const }),
    ]),
    attributes: Object.freeze([]),
  }),
  ПотериПоЛУВР: defineLedgerRegister({
    name: "ПотериПоЛУВР",
    sourceUuid: "6f7df15f-d0fe-404b-b655-7a6a428ad027",
    kind: "turnovers",
    writeMode: "recorder-subordinate",
    recorders: Object.freeze(["ЛистУчета"] as const),
    dimensions: Object.freeze([
      CLIENT_DIMENSION,
      PROJECT_DIMENSION,
      Object.freeze({
        name: "Подпроект",
        refType: "document:Задание" as const,
        required: false,
        useInTotals: true,
      }),
    ]),
    resources: Object.freeze([
      Object.freeze({ name: "Выставлено", digits: 15, scale: 2, allowedSign: "nonnegative" as const }),
      Object.freeze({ name: "Заработано", digits: 15, scale: 2, allowedSign: "nonnegative" as const }),
    ]),
    attributes: Object.freeze([]),
  }),
  ПотериПоЛУВРДетали: defineLedgerRegister({
    name: "ПотериПоЛУВРДетали",
    sourceUuid: "5ebafdb7-fa45-4e8a-8552-19b35a027d34",
    kind: "turnovers",
    writeMode: "recorder-subordinate",
    recorders: Object.freeze(["ЛистУчета"] as const),
    dimensions: Object.freeze([
      CLIENT_DIMENSION,
      PROJECT_DIMENSION,
      Object.freeze({
        name: "Подпроект",
        refType: "document:Задание" as const,
        required: false,
        useInTotals: true,
      }),
    ]),
    resources: Object.freeze([
      Object.freeze({ name: "Выставлено", digits: 15, scale: 2, allowedSign: "nonnegative" as const }),
      Object.freeze({ name: "Заработано", digits: 15, scale: 2, allowedSign: "nonnegative" as const }),
    ]),
    attributes: Object.freeze([]),
  }),
  РасчетныйЛист: defineLedgerRegister({
    name: "РасчетныйЛист",
    sourceUuid: "7b857ae1-b758-4f07-a72c-d4a8174c2de9",
    kind: "turnovers",
    writeMode: "recorder-subordinate",
    recorders: Object.freeze(["РасчетныйЛист"] as const),
    dimensions: Object.freeze([EMPLOYEE_DIMENSION]),
    resources: Object.freeze([
      Object.freeze({ name: "Сумма", digits: 10, scale: 2, allowedSign: "nonnegative" as const }),
      Object.freeze({ name: "СуммаБонусная", digits: 10, scale: 2, allowedSign: "nonnegative" as const }),
      Object.freeze({ name: "СуммаФиксированная", digits: 10, scale: 2, allowedSign: "nonnegative" as const }),
      Object.freeze({ name: "СуммаОтветственного", digits: 10, scale: 2, allowedSign: "nonnegative" as const }),
      Object.freeze({ name: "СуммаИсполнителя", digits: 10, scale: 2, allowedSign: "nonnegative" as const }),
      Object.freeze({ name: "СуммаАвтора", digits: 10, scale: 2, allowedSign: "nonnegative" as const }),
      Object.freeze({ name: "СуммаКуратора", digits: 10, scale: 2, allowedSign: "nonnegative" as const }),
    ]),
    attributes: Object.freeze([]),
  }),
  РасчетОтпускныхДней: defineLedgerRegister({
    name: "РасчетОтпускныхДней",
    sourceUuid: "53953ca4-ab27-4b9a-aaaf-7045adf62871",
    kind: "turnovers",
    writeMode: "recorder-subordinate",
    recorders: Object.freeze(["ОтпускнойЛист"] as const),
    dimensions: Object.freeze([EMPLOYEE_DIMENSION]),
    resources: Object.freeze([
      Object.freeze({ name: "СуммаКОплате", digits: 15, scale: 2, allowedSign: "any" as const }),
      Object.freeze({ name: "КоличествоДней", digits: 10, scale: 0, allowedSign: "any" as const }),
      Object.freeze({ name: "КоличествоДнейОплачиваемых", digits: 10, scale: 0, allowedSign: "any" as const }),
    ]),
    attributes: Object.freeze([
      Object.freeze({ name: "СтоимостьДня", digits: 15, scale: 2, allowedSign: "any" as const }),
    ]),
  }),
});

// START_CONTRACT: getRegisterDefinition
// INPUTS: Canonical Russian accumulation-register name from the dump.
// OUTPUTS: Frozen dump-derived register definition.
// ERRORS: LEDGERENGINE_INVALID_INPUT with reason unknown-register for any other name.
// END_CONTRACT: getRegisterDefinition
export function getRegisterDefinition(name: unknown): LedgerRegisterDefinition {
  if (
    typeof name !== "string" ||
    !(LEDGER_REGISTER_NAMES as readonly string[]).includes(name)
  ) {
    fail(
      "LEDGERENGINE_INVALID_INPUT",
      "unknown-register",
      "The register is not a confirmed SUP accumulation register.",
      { field: "register" },
    );
  }
  return LEDGER_REGISTERS[name as LedgerRegisterName];
}

// ---------------------------------------------------------------------------
// Validation helpers
// ---------------------------------------------------------------------------

const CONTROL_CHARACTER_PATTERN = /[\u0000-\u001f\u007f]/;
const MAX_IDENTIFIER_LENGTH = 256;
const MAX_MOVEMENT_LINES = 10_000;
const EMPTY_RECORD: Readonly<Record<string, unknown>> = Object.freeze({});

function fail(
  code: LedgerEngineErrorCode,
  reason: LedgerEngineErrorReason,
  message: string,
  options: LedgerEngineErrorOptions = {},
): never {
  throw new LedgerEngineError(code, reason, message, options);
}

function requireRecord(value: unknown, field: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    fail("LEDGERENGINE_INVALID_INPUT", "invalid-input", `${field} must be an object.`, {
      field,
    });
  }
  return value as Record<string, unknown>;
}

function requireBoundedId(value: unknown, field: string): string {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > MAX_IDENTIFIER_LENGTH ||
    value !== value.trim() ||
    CONTROL_CHARACTER_PATTERN.test(value)
  ) {
    fail(
      "LEDGERENGINE_INVALID_INPUT",
      "invalid-input",
      `${field} must be a non-empty bounded identifier without control characters.`,
      { field },
    );
  }
  return value;
}

function canonicalTimestamp(value: unknown, field: string): UtcTimestamp {
  try {
    return toUtcTimestamp(value);
  } catch {
    fail(
      "LEDGERENGINE_INVALID_INPUT",
      "invalid-period",
      `${field} must be a canonical ISO UTC timestamp with millisecond precision.`,
      { field },
    );
  }
}

function asExactDecimal(value: unknown, field: string): Decimal {
  if (typeof value === "bigint") {
    return decimalFromParts(value, 0);
  }
  if (typeof value === "string") {
    try {
      return parseDecimal(value);
    } catch {
      fail(
        "LEDGERENGINE_INVALID_INPUT",
        "resource-type-mismatch",
        `${field} must be a plain decimal string without exponent or whitespace.`,
        { field },
      );
    }
  }
  if (typeof value === "object" && value !== null) {
    try {
      formatDecimal(value as Decimal);
      return value as Decimal;
    } catch {
      // fall through to the typed failure below
    }
  }
  fail(
    "LEDGERENGINE_INVALID_INPUT",
    "resource-type-mismatch",
    `${field} must be an exact Decimal, an integer bigint or a decimal string; JS numbers are not accepted.`,
    { field },
  );
}

function normalizeToScale(value: Decimal, scale: number): Decimal {
  if (value.scale === scale) {
    return value;
  }
  return decimalFromParts(
    value.coefficient * 10n ** BigInt(scale - value.scale),
    scale,
  );
}

function validateNumberQualifiers(
  value: Decimal,
  definition: { readonly name: string; readonly digits: number; readonly scale: number; readonly allowedSign: "any" | "nonnegative" },
  field: string,
): Decimal {
  if (value.scale > definition.scale) {
    fail(
      "LEDGERENGINE_INVALID_INPUT",
      "resource-scale-mismatch",
      `${field} allows at most ${definition.scale} fractional digits.`,
      { field },
    );
  }
  const digits = (value.coefficient < 0n ? -value.coefficient : value.coefficient)
    .toString()
    .length;
  const integerDigits = Math.max(1, digits - value.scale);
  if (integerDigits + definition.scale > definition.digits) {
    fail(
      "LEDGERENGINE_INVALID_INPUT",
      "resource-scale-mismatch",
      `${field} exceeds the declared ${definition.digits}.${definition.scale} precision.`,
      { field },
    );
  }
  if (definition.allowedSign === "nonnegative" && value.coefficient < 0n) {
    fail(
      "LEDGERENGINE_INVALID_INPUT",
      "resource-sign-mismatch",
      `${field} must not be negative.`,
      { field },
    );
  }
  return normalizeToScale(value, definition.scale);
}

function zeroAtScale(scale: number): Decimal {
  return decimalFromParts(0n, scale);
}

function magnitudeOf(value: Decimal): Decimal {
  return value.coefficient < 0n
    ? decimalFromParts(-value.coefficient, value.scale)
    : value;
}

function negateDecimal(value: Decimal): Decimal {
  return decimalFromParts(-value.coefficient, value.scale);
}

function compareText(left: string, right: string): -1 | 0 | 1 {
  return left < right ? -1 : left > right ? 1 : 0;
}

function isZero(value: Decimal): boolean {
  return value.coefficient === 0n;
}

function resolveClock(clock: Clock | undefined): Clock {
  if (clock === undefined) {
    return SYSTEM_CLOCK;
  }
  if (clock === null || typeof clock !== "object" || typeof clock.now !== "function") {
    fail("LEDGERENGINE_INVALID_INPUT", "invalid-input", "clock must provide a now() function.", {
      field: "clock",
    });
  }
  return Object.freeze({ now: clock.now.bind(clock) });
}

function resolveLogger(logger: DatabaseLogger | undefined): DatabaseLogger {
  if (logger === undefined) {
    return Object.freeze({ info: () => undefined });
  }
  if (logger === null || typeof logger !== "object" || typeof logger.info !== "function") {
    fail(
      "LEDGERENGINE_INVALID_INPUT",
      "invalid-input",
      "logger must provide an info() function.",
      { field: "logger" },
    );
  }
  return logger;
}

function defaultIdGenerator(): string {
  const cryptoApi = globalThis.crypto;
  if (cryptoApi === undefined || typeof cryptoApi.randomUUID !== "function") {
    fail(
      "LEDGERENGINE_INVALID_INPUT",
      "invalid-input",
      "A secure UUID generator is required.",
      { field: "idGenerator" },
    );
  }
  return cryptoApi.randomUUID();
}

function resolveIdGenerator(idGenerator: IdGenerator | undefined): IdGenerator {
  if (idGenerator === undefined) {
    return defaultIdGenerator;
  }
  if (typeof idGenerator !== "function") {
    fail(
      "LEDGERENGINE_INVALID_INPUT",
      "invalid-input",
      "idGenerator must be a function.",
      { field: "idGenerator" },
    );
  }
  return idGenerator;
}

function currentTimestamp(clock: Clock): UtcTimestamp {
  try {
    return toUtcTimestamp(clock.now());
  } catch {
    fail(
      "LEDGERENGINE_INVALID_INPUT",
      "invalid-period",
      "The injected clock returned an invalid timestamp.",
      { field: "clock" },
    );
  }
}

function nextId(idGenerator: IdGenerator): string {
  let generated: unknown;
  try {
    generated = idGenerator();
  } catch {
    fail(
      "LEDGERENGINE_INVALID_INPUT",
      "invalid-input",
      "The injected id generator failed.",
      { field: "idGenerator" },
    );
  }
  return requireBoundedId(generated, "id");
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

// ---------------------------------------------------------------------------
// Actor authorization
// ---------------------------------------------------------------------------

function requireActor(value: unknown): LedgerActor {
  const record = requireRecord(value, "actor");
  const id = requireBoundedId(record["id"], "actor.id");
  const employerId = requireBoundedId(record["employerId"], "actor.employerId");
  const kind = record["kind"];
  if (kind !== "internal" && kind !== "client") {
    fail(
      "LEDGERENGINE_INVALID_INPUT",
      "actor-invalid",
      "actor.kind must be internal or client.",
      { field: "actor.kind" },
    );
  }
  if (!Array.isArray(record["roles"])) {
    fail("LEDGERENGINE_INVALID_INPUT", "actor-invalid", "actor.roles must be an array.", {
      field: "actor.roles",
    });
  }
  if (!Array.isArray(record["permissions"])) {
    fail(
      "LEDGERENGINE_INVALID_INPUT",
      "actor-invalid",
      "actor.permissions must be an array.",
      { field: "actor.permissions" },
    );
  }
  const roles: string[] = [];
  for (const role of record["roles"]) {
    roles.push(requireBoundedId(role, "actor.roles"));
  }
  const permissions: LedgerPermission[] = [];
  for (const permission of record["permissions"]) {
    const validated = requireBoundedId(permission, "actor.permissions");
    if (!PERMISSION_SET.has(validated)) {
      fail(
        "LEDGERENGINE_POLICY_VIOLATION",
        "permission-vocabulary",
        "actor.permissions contains a permission outside the canonical identity set.",
        { field: "actor.permissions" },
      );
    }
    permissions.push(validated as LedgerPermission);
  }
  return Object.freeze({
    id,
    employerId,
    kind,
    roles: Object.freeze(roles),
    permissions: Object.freeze(permissions),
  });
}

function actorHasPermission(actor: LedgerActor, permission: LedgerPermission): boolean {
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

function hasFinancialMutationRole(actor: LedgerActor): boolean {
  return actor.roles.some((role) =>
    (LEDGER_FINANCIAL_MUTATION_ROLES as readonly string[]).includes(role),
  );
}

function assertFinancialRead(actor: LedgerActor): void {
  if (actor.kind !== "internal" || !actorHasPermission(actor, "payroll:read")) {
    fail(
      "LEDGERENGINE_POLICY_VIOLATION",
      "permission-denied",
      "Financial register reads require an internal actor holding payroll:read.",
      { field: "actor.permissions" },
    );
  }
}

function assertFinancialMutation(actor: LedgerActor): void {
  assertFinancialRead(actor);
  if (!hasFinancialMutationRole(actor)) {
    fail(
      "LEDGERENGINE_POLICY_VIOLATION",
      "permission-denied",
      "Unposting or reversing financial register movements requires the administrator or manager role.",
      { field: "actor.roles" },
    );
  }
}

// ---------------------------------------------------------------------------
// Movement and aggregate model
// ---------------------------------------------------------------------------

export interface LedgerDimensionValue {
  readonly name: string;
  readonly type: LedgerReferenceType;
  /** null is the 1C empty reference; only allowed for a non-required dimension. */
  readonly id: string | null;
}

export type LedgerDecimalInput = Decimal | string | bigint;

export interface LedgerMovementLineInput {
  readonly period: UtcTimestamp | string | Date;
  readonly dimensions: Readonly<Record<string, string | LedgerReference | null>>;
  readonly resources: Readonly<Record<string, LedgerDecimalInput>>;
  readonly attributes?: Readonly<Record<string, LedgerDecimalInput>> | undefined;
}

export interface LedgerMovement {
  readonly id: string;
  readonly register: LedgerRegisterName;
  readonly recorder: LedgerRecorderRef;
  readonly lineNumber: number;
  readonly period: UtcTimestamp;
  readonly dimensions: readonly LedgerDimensionValue[];
  readonly resources: Readonly<Record<string, Decimal>>;
  readonly attributes: Readonly<Record<string, Decimal | null>>;
  readonly entryKind: "posting" | "reversal";
  readonly reversalOf: string | null;
  readonly recordedAt: UtcTimestamp;
}

export interface LedgerResourceTotals {
  /** Signed receipt-side turnover accumulated from postings and compensating reversals. */
  readonly receipt: Decimal;
  /** Non-negative expense-side turnover magnitude. Net turnover is receipt - expense. */
  readonly expense: Decimal;
}

export interface LedgerAggregate {
  readonly tenantId: string;
  readonly register: LedgerRegisterName;
  readonly period: UtcTimestamp;
  readonly dimensions: readonly LedgerDimensionValue[];
  readonly resources: Readonly<Record<string, LedgerResourceTotals>>;
  /** Postings count plus one, reversal entries minus one. */
  readonly netLineCount: number;
}

export interface LedgerResourceBalance extends LedgerResourceTotals {
  readonly resource: string;
  readonly net: Decimal;
}

export interface LedgerPeriodRange {
  readonly from?: UtcTimestamp | string | Date | undefined;
  readonly to?: UtcTimestamp | string | Date | undefined;
}

export type LedgerDimensionFilter = Readonly<
  Record<string, string | LedgerReference | null>
>;

export interface LedgerPeriodWindow {
  readonly from: UtcTimestamp | null;
  readonly to: UtcTimestamp | null;
}

export interface LedgerBalanceResult {
  readonly register: LedgerRegisterName;
  readonly period: LedgerPeriodWindow;
  readonly totals: readonly LedgerResourceBalance[];
  readonly netLineCount: number;
}

export interface LedgerTurnoverGroup {
  readonly dimensions: readonly LedgerDimensionValue[];
  readonly totals: readonly LedgerResourceBalance[];
  readonly netLineCount: number;
}

export interface LedgerTurnoversResult {
  readonly register: LedgerRegisterName;
  readonly period: LedgerPeriodWindow;
  readonly groupBy: readonly string[];
  readonly groups: readonly LedgerTurnoverGroup[];
}

export interface PostMovementsInput {
  readonly register: string;
  readonly recorder: LedgerRecorderRef;
  readonly lines: readonly LedgerMovementLineInput[];
}

export interface PostingResult {
  readonly register: LedgerRegisterName;
  readonly recorder: LedgerRecorderRef;
  readonly status: "posted" | "unchanged";
  readonly lineCount: number;
  readonly replacedLineCount: number;
  readonly movements: readonly LedgerMovement[];
}

export interface UnpostInput {
  readonly register: string;
  readonly recorder: LedgerRecorderRef;
  readonly actor: LedgerActor;
}

export interface UnpostResult {
  readonly register: LedgerRegisterName;
  readonly recorder: LedgerRecorderRef;
  readonly status: "unposted" | "no-movements";
  readonly removedLineCount: number;
}

export interface ReversePostingInput {
  readonly register: string;
  readonly recorder: LedgerRecorderRef;
  readonly actor: LedgerActor;
}

export interface ReversalResult {
  readonly register: LedgerRegisterName;
  readonly recorder: LedgerRecorderRef;
  readonly status: "reversed" | "already-reversed" | "nothing-to-reverse";
  readonly reversalMovements: readonly LedgerMovement[];
}

export interface BalanceQuery {
  readonly register: string;
  readonly actor: LedgerActor;
  readonly dimensions?: LedgerDimensionFilter | undefined;
  readonly period?: LedgerPeriodRange | undefined;
  /** 1C posting queries exclude the recorder being posted; this mirrors that exclusion. */
  readonly excludeRecorder?: LedgerRecorderRef | undefined;
}

export interface TurnoverQuery extends BalanceQuery {
  /** Subset of declared dimension names; empty means a single overall turnover group. */
  readonly groupBy?: readonly string[] | undefined;
}

export interface MovementQuery {
  readonly register: string;
  readonly actor: LedgerActor;
  readonly recorder?: LedgerRecorderRef | undefined;
  readonly period?: LedgerPeriodRange | undefined;
  readonly dimensions?: LedgerDimensionFilter | undefined;
  readonly entryKind?: "posting" | "reversal" | undefined;
}

export interface BridgeRegisterPosting {
  readonly register: string;
  readonly recorder: LedgerRecorderRef;
  readonly lines: readonly LedgerMovementLineInput[];
}

export interface BridgePostingResult {
  /** "mixed" when at least one register changed and another was an identical replay. */
  readonly status: "posted" | "unchanged" | "mixed";
  readonly results: readonly PostingResult[];
}

// ---------------------------------------------------------------------------
// Transaction-bound persistence port
// ---------------------------------------------------------------------------

/**
 * Caller-owned transaction handle. The SQL adapter must execute every statement
 * through `executor`, which is M-002's PgExecutor (PgTransaction/UnitOfWork
 * satisfy it), so posting, aggregate maintenance and unposting share the
 * caller's transaction and roll back with it.
 */
export interface LedgerTransaction {
  readonly id: string;
  readonly executor: PgExecutor;
}

export type LedgerStoreOperation =
  | "readMovements"
  | "replaceRecorderMovements"
  | "appendMovements"
  | "readAggregates"
  | "applyAggregateChanges";

export interface LedgerAggregateChange {
  readonly key: string;
  /** null deletes the aggregate row because all totals returned to zero. */
  readonly aggregate: LedgerAggregate | null;
}

export interface LedgerAggregateReadOptions {
  readonly tenantId?: string | undefined;
  /** The SQL adapter must issue SELECT ... FOR UPDATE when true. */
  readonly forUpdate?: boolean | undefined;
}

export interface LedgerStore {
  readonly readMovements: (
    transaction: LedgerTransaction,
    register: LedgerRegisterName,
    recorder?: LedgerRecorderRef | undefined,
  ) => Promise<readonly LedgerMovement[]>;
  readonly replaceRecorderMovements: (
    transaction: LedgerTransaction,
    register: LedgerRegisterName,
    recorder: LedgerRecorderRef,
    movements: readonly LedgerMovement[],
  ) => Promise<void>;
  readonly appendMovements: (
    transaction: LedgerTransaction,
    register: LedgerRegisterName,
    movements: readonly LedgerMovement[],
  ) => Promise<void>;
  readonly readAggregates: (
    transaction: LedgerTransaction,
    register: LedgerRegisterName,
    options?: LedgerAggregateReadOptions | undefined,
  ) => Promise<readonly LedgerAggregate[]>;
  readonly applyAggregateChanges: (
    transaction: LedgerTransaction,
    register: LedgerRegisterName,
    changes: readonly LedgerAggregateChange[],
  ) => Promise<void>;
}

export function createLedgerTransaction(
  executor: PgExecutor,
  id = "caller",
): LedgerTransaction {
  if (
    executor === null ||
    typeof executor !== "object" ||
    typeof executor.query !== "function"
  ) {
    fail(
      "LEDGERENGINE_INVALID_INPUT",
      "invalid-input",
      "transaction must expose the M-002 PgExecutor query port.",
      { field: "transaction" },
    );
  }
  return Object.freeze({ id: requireBoundedId(id, "transaction.id"), executor });
}

// ---------------------------------------------------------------------------
// In-memory adapters
// ---------------------------------------------------------------------------

export type InMemoryLedgerStore = LedgerStore & {
  readonly transaction: LedgerTransaction;
  readonly withTransaction: <TResult>(
    operation: (transaction: LedgerTransaction) => Promise<TResult>,
  ) => Promise<TResult>;
};

export interface CreateInMemoryLedgerStoreOptions {
  readonly logger?: DatabaseLogger | undefined;
  /** Test seam: returns an error to fail the named store operation. */
  readonly fault?: ((operation: LedgerStoreOperation) => Error | undefined) | undefined;
}

function aggregateKeyOf(
  tenantId: string,
  register: LedgerRegisterName,
  period: UtcTimestamp,
  dimensions: readonly LedgerDimensionValue[],
): string {
  const dimensionKey = dimensions
    .map((dimension) => `${dimension.name}=${dimension.type}:${dimension.id ?? ""}`)
    .join(",");
  return `${tenantId}|${register}|${period}|${dimensionKey}`;
}

function movementAggregateKey(movement: LedgerMovement): string {
  return aggregateKeyOf(
    movement.recorder.tenantId,
    movement.register,
    movement.period,
    movement.dimensions,
  );
}

function compareMovements(left: LedgerMovement, right: LedgerMovement): number {
  return (
    compareText(left.recorder.tenantId, right.recorder.tenantId) ||
    compareText(left.recorder.documentType, right.recorder.documentType) ||
    compareText(left.recorder.id, right.recorder.id) ||
    left.lineNumber - right.lineNumber ||
    compareText(left.id, right.id)
  );
}

// START_CONTRACT: createInMemoryLedgerStore
// INPUTS: Optional logger and an optional fault seam per store operation.
// OUTPUTS: Deterministic LedgerStore whose withTransaction snapshots and restores movements and aggregates.
// ERRORS: The injected fault error is rethrown; no partial state survives a rolled-back transaction.
// END_CONTRACT: createInMemoryLedgerStore
export function createInMemoryLedgerStore(
  options: CreateInMemoryLedgerStoreOptions = {},
): InMemoryLedgerStore {
  const logger = resolveLogger(options.logger);
  const fault = options.fault;
  let movements: readonly LedgerMovement[] = Object.freeze([]);
  let aggregates: ReadonlyMap<string, LedgerAggregate> = new Map();

  const transaction: LedgerTransaction = Object.freeze({
    id: "in-memory",
    executor: Object.freeze({
      query: async (): Promise<never> => {
        throw new LedgerEngineError(
          "LEDGERENGINE_TRANSACTION_FAILED",
          "store-failure",
          "The in-memory ledger store does not execute SQL.",
        );
      },
    }) as PgExecutor,
  });

  const checkFault = (operation: LedgerStoreOperation): void => {
    const error = fault?.(operation);
    if (error !== undefined) {
      throw error;
    }
  };

  const store: InMemoryLedgerStore = {
    transaction,
    withTransaction: async <TResult,>(
      operation: (transaction: LedgerTransaction) => Promise<TResult>,
    ): Promise<TResult> => {
      const previousMovements = movements;
      const previousAggregates = aggregates;
      try {
        const result = await operation(transaction);
        logSafely(logger, "info", `${LEDGER_LOG_MARKERS.storeCommit} In-memory ledger transaction committed.`);
        return result;
      } catch (error) {
        movements = previousMovements;
        aggregates = previousAggregates;
        logSafely(logger, "info", `${LEDGER_LOG_MARKERS.storeRollback} In-memory ledger transaction rolled back.`);
        throw error;
      }
    },
    readMovements: async (
      _transaction,
      register,
      recorder,
    ): Promise<readonly LedgerMovement[]> => {
      checkFault("readMovements");
      const filtered = movements.filter(
        (movement) =>
          movement.register === register &&
          (recorder === undefined ||
            (movement.recorder.tenantId === recorder.tenantId &&
              movement.recorder.documentType === recorder.documentType &&
              movement.recorder.id === recorder.id)),
      );
      return Object.freeze([...filtered].sort(compareMovements));
    },
    replaceRecorderMovements: async (
      _transaction,
      register,
      recorder,
      replacement,
    ): Promise<void> => {
      checkFault("replaceRecorderMovements");
      const retained = movements.filter(
        (movement) =>
          !(
            movement.register === register &&
            movement.recorder.tenantId === recorder.tenantId &&
            movement.recorder.documentType === recorder.documentType &&
            movement.recorder.id === recorder.id
          ),
      );
      movements = Object.freeze(
        [...retained, ...replacement].sort(compareMovements),
      );
    },
    appendMovements: async (
      _transaction,
      _register,
      appended,
    ): Promise<void> => {
      checkFault("appendMovements");
      movements = Object.freeze(
        [...movements, ...appended].sort(compareMovements),
      );
    },
    readAggregates: async (
      _transaction,
      register,
      readOptions,
    ): Promise<readonly LedgerAggregate[]> => {
      checkFault("readAggregates");
      const tenantId = readOptions?.tenantId;
      const result = [...aggregates.values()].filter(
        (aggregate) =>
          aggregate.register === register &&
          (tenantId === undefined || aggregate.tenantId === tenantId),
      );
      result.sort((left, right) =>
        compareText(
          aggregateKeyOf(left.tenantId, left.register, left.period, left.dimensions),
          aggregateKeyOf(right.tenantId, right.register, right.period, right.dimensions),
        ),
      );
      return Object.freeze(result);
    },
    applyAggregateChanges: async (
      _transaction,
      _register,
      changes,
    ): Promise<void> => {
      checkFault("applyAggregateChanges");
      const next = new Map(aggregates);
      for (const change of changes) {
        if (change.aggregate === null) {
          next.delete(change.key);
        } else {
          next.set(change.key, change.aggregate);
        }
      }
      aggregates = next;
    },
  };

  return store;
}

// ---------------------------------------------------------------------------
// Downstream dependency probe
// ---------------------------------------------------------------------------

export interface LedgerDependencyQuery {
  readonly register: LedgerRegisterName;
  readonly recorder: LedgerRecorderRef;
  readonly transaction: LedgerTransaction;
}

export interface LedgerDependencyProbe {
  readonly findDependents: (
    query: LedgerDependencyQuery,
  ) => Promise<readonly LedgerDependency[]>;
}

export type InMemoryLedgerDependencyProbe = LedgerDependencyProbe & {
  readonly registerDependency: (input: {
    readonly register: LedgerRegisterName;
    readonly recorder: LedgerRecorderRef;
    readonly dependent: LedgerDependency;
  }) => void;
  readonly clear: () => void;
};

/**
 * Deterministic probe for tests and for callers that do not yet have a
 * persistent dependency query. Production wiring (M-031/M-032 payroll and
 * timesheet references) is deferred to the integration gate.
 */
export function createInMemoryLedgerDependencyProbe(): InMemoryLedgerDependencyProbe {
  const entries: Array<{
    readonly key: string;
    readonly dependent: LedgerDependency;
  }> = [];
  const recorderKey = (recorder: LedgerRecorderRef): string =>
    `${recorder.tenantId}|${recorder.documentType}|${recorder.id}`;
  return Object.freeze({
    findDependents: async (
      query: LedgerDependencyQuery,
    ): Promise<readonly LedgerDependency[]> => {
      const key = recorderKey(query.recorder);
      return Object.freeze(
        entries.filter((entry) => entry.key === key).map((entry) => entry.dependent),
      );
    },
    registerDependency: (input: {
      readonly register: LedgerRegisterName;
      readonly recorder: LedgerRecorderRef;
      readonly dependent: LedgerDependency;
    }): void => {
      entries.push({
        key: recorderKey(input.recorder),
        dependent: Object.freeze({
          entity: input.dependent.entity,
          id: input.dependent.id,
          label: input.dependent.label,
        }),
      });
    },
    clear: (): void => {
      entries.length = 0;
    },
  });
}

// ---------------------------------------------------------------------------
// Canonicalization
// ---------------------------------------------------------------------------

function canonicalRecorder(
  definition: LedgerRegisterDefinition,
  value: unknown,
): LedgerRecorderRef {
  const record = requireRecord(value, "recorder");
  const documentType = record["documentType"];
  if (
    typeof documentType !== "string" ||
    !(LEDGER_RECORDER_DOCUMENTS as readonly string[]).includes(documentType) ||
    !definition.recorders.includes(documentType as LedgerRecorderDocument)
  ) {
    fail(
      "LEDGERENGINE_INVALID_INPUT",
      "unknown-recorder",
      `The recorder document is not registered for ${definition.name}.`,
      { field: "recorder.documentType", register: definition.name },
    );
  }
  return Object.freeze({
    documentType: documentType as LedgerRecorderDocument,
    id: requireBoundedId(record["id"], "recorder.id"),
    tenantId: requireBoundedId(record["tenantId"], "recorder.tenantId"),
  });
}

function canonicalDimensions(
  definition: LedgerRegisterDefinition,
  value: unknown,
): readonly LedgerDimensionValue[] {
  const source: Record<string, unknown> =
    value === undefined ? EMPTY_RECORD : requireRecord(value, "dimensions");
  const declared = new Set(definition.dimensions.map((dimension) => dimension.name));
  const unknown = Object.keys(source)
    .filter((name) => !declared.has(name))
    .sort(compareText);
  const unknownName = unknown[0];
  if (unknownName !== undefined) {
    fail(
      "LEDGERENGINE_INVALID_INPUT",
      "unknown-dimension",
      `Dimension ${unknownName} is not declared for ${definition.name}.`,
      { field: `dimensions.${unknownName}`, register: definition.name },
    );
  }
  const dimensions: LedgerDimensionValue[] = [];
  for (const dimension of definition.dimensions) {
    const raw = source[dimension.name];
    if (raw === undefined || raw === null) {
      if (dimension.required) {
        fail(
          "LEDGERENGINE_INVALID_INPUT",
          "required-dimension-missing",
          `Dimension ${dimension.name} is required for ${definition.name}.`,
          { field: `dimensions.${dimension.name}`, register: definition.name },
        );
      }
      dimensions.push(
        Object.freeze({
          name: dimension.name,
          type: dimension.refType,
          id: null,
        }),
      );
      continue;
    }
    if (typeof raw === "string") {
      dimensions.push(
        Object.freeze({
          name: dimension.name,
          type: dimension.refType,
          id: requireBoundedId(raw, `dimensions.${dimension.name}`),
        }),
      );
      continue;
    }
    if (typeof raw === "object") {
      const reference = raw as Partial<LedgerReference>;
      if (reference.type !== dimension.refType) {
        fail(
          "LEDGERENGINE_INVALID_INPUT",
          "dimension-type-mismatch",
          `Dimension ${dimension.name} must reference ${dimension.refType}.`,
          { field: `dimensions.${dimension.name}`, register: definition.name },
        );
      }
      dimensions.push(
        Object.freeze({
          name: dimension.name,
          type: dimension.refType,
          id: requireBoundedId(reference.id, `dimensions.${dimension.name}`),
        }),
      );
      continue;
    }
    fail(
      "LEDGERENGINE_INVALID_INPUT",
      "invalid-line",
      `Dimension ${dimension.name} must be an id or a typed reference.`,
      { field: `dimensions.${dimension.name}`, register: definition.name },
    );
  }
  return Object.freeze(dimensions);
}

function canonicalResources(
  definition: LedgerRegisterDefinition,
  value: unknown,
): Readonly<Record<string, Decimal>> {
  const source: Record<string, unknown> =
    value === undefined ? EMPTY_RECORD : requireRecord(value, "resources");
  const declared = new Set(definition.resources.map((resource) => resource.name));
  const unknown = Object.keys(source)
    .filter((name) => !declared.has(name))
    .sort(compareText);
  const unknownName = unknown[0];
  if (unknownName !== undefined) {
    fail(
      "LEDGERENGINE_INVALID_INPUT",
      "unknown-resource",
      `Resource ${unknownName} is not declared for ${definition.name}.`,
      { field: `resources.${unknownName}`, register: definition.name },
    );
  }
  const resources: Record<string, Decimal> = {};
  for (const resource of definition.resources) {
    const raw = source[resource.name];
    const exact =
      raw === undefined
        ? zeroAtScale(resource.scale)
        : validateNumberQualifiers(
            asExactDecimal(raw, `resources.${resource.name}`),
            resource,
            `resources.${resource.name}`,
          );
    resources[resource.name] = exact;
  }
  return Object.freeze(resources);
}

function canonicalAttributes(
  definition: LedgerRegisterDefinition,
  value: unknown,
): Readonly<Record<string, Decimal | null>> {
  const source: Record<string, unknown> =
    value === undefined ? EMPTY_RECORD : requireRecord(value, "attributes");
  const declared = new Set(definition.attributes.map((attribute) => attribute.name));
  const unknown = Object.keys(source)
    .filter((name) => !declared.has(name))
    .sort(compareText);
  const unknownName = unknown[0];
  if (unknownName !== undefined) {
    fail(
      "LEDGERENGINE_INVALID_INPUT",
      "unknown-attribute",
      `Attribute ${unknownName} is not declared for ${definition.name}.`,
      { field: `attributes.${unknownName}`, register: definition.name },
    );
  }
  const attributes: Record<string, Decimal | null> = {};
  for (const attribute of definition.attributes) {
    const raw = source[attribute.name];
    attributes[attribute.name] =
      raw === undefined
        ? null
        : validateNumberQualifiers(
            asExactDecimal(raw, `attributes.${attribute.name}`),
            attribute,
            `attributes.${attribute.name}`,
          );
  }
  return Object.freeze(attributes);
}

function canonicalPeriod(value: unknown, index: number): UtcTimestamp {
  return canonicalTimestamp(value, `lines[${index}].period`);
}

interface PreparedLine {
  readonly period: UtcTimestamp;
  readonly dimensions: readonly LedgerDimensionValue[];
  readonly resources: Readonly<Record<string, Decimal>>;
  readonly attributes: Readonly<Record<string, Decimal | null>>;
}

function prepareLines(
  definition: LedgerRegisterDefinition,
  value: unknown,
): readonly PreparedLine[] {
  if (!Array.isArray(value)) {
    fail(
      "LEDGERENGINE_INVALID_INPUT",
      "invalid-line",
      "lines must be an array of movement lines.",
      { field: "lines", register: definition.name },
    );
  }
  if (value.length > MAX_MOVEMENT_LINES) {
    fail(
      "LEDGERENGINE_INVALID_INPUT",
      "invalid-line",
      `lines must not exceed ${MAX_MOVEMENT_LINES} entries.`,
      { field: "lines", register: definition.name },
    );
  }
  return Object.freeze(
    value.map((raw, index) => {
      const line = requireRecord(raw, `lines[${index}]`);
      return Object.freeze({
        period: canonicalPeriod(line["period"], index),
        dimensions: canonicalDimensions(definition, line["dimensions"]),
        resources: canonicalResources(definition, line["resources"]),
        attributes: canonicalAttributes(definition, line["attributes"]),
      });
    }),
  );
}

function movementSignature(movement: {
  readonly period: UtcTimestamp;
  readonly dimensions: readonly LedgerDimensionValue[];
  readonly resources: Readonly<Record<string, Decimal>>;
  readonly attributes: Readonly<Record<string, Decimal | null>>;
  readonly entryKind: "posting" | "reversal";
}): string {
  const dimensions = movement.dimensions
    .map((dimension) => `${dimension.name}=${dimension.type}:${dimension.id ?? ""}`)
    .join(",");
  const resources = Object.keys(movement.resources)
    .sort(compareText)
    .map((name) => `${name}=${formatDecimal(movement.resources[name] as Decimal)}`)
    .join(",");
  const attributes = Object.keys(movement.attributes)
    .sort(compareText)
    .map(
      (name) =>
        `${name}=${
          movement.attributes[name] === null
            ? ""
            : formatDecimal(movement.attributes[name] as Decimal)
        }`,
    )
    .join(",");
  return `${movement.entryKind}|${movement.period}|${dimensions}|${resources}|${attributes}`;
}

function isIdenticalReplay(
  existing: readonly LedgerMovement[],
  prepared: readonly PreparedLine[],
): boolean {
  if (existing.length !== prepared.length) {
    return false;
  }
  for (let index = 0; index < existing.length; index += 1) {
    const current = existing[index];
    const expected = prepared[index];
    if (current === undefined || expected === undefined) {
      return false;
    }
    if (current.entryKind !== "posting") {
      return false;
    }
    if (current.lineNumber !== index + 1) {
      return false;
    }
    if (movementSignature(current) !== movementSignature({ ...expected, entryKind: "posting" })) {
      return false;
    }
  }
  return true;
}

// ---------------------------------------------------------------------------
// Aggregate math
// ---------------------------------------------------------------------------

interface MutableAggregate {
  readonly key: string;
  readonly tenantId: string;
  readonly register: LedgerRegisterName;
  readonly period: UtcTimestamp;
  readonly dimensions: readonly LedgerDimensionValue[];
  readonly receipt: Record<string, Decimal>;
  readonly expense: Record<string, Decimal>;
  netLineCount: number;
}

function createMutableAggregate(
  definition: LedgerRegisterDefinition,
  tenantId: string,
  period: UtcTimestamp,
  dimensions: readonly LedgerDimensionValue[],
): MutableAggregate {
  const receipt: Record<string, Decimal> = {};
  const expense: Record<string, Decimal> = {};
  for (const resource of definition.resources) {
    receipt[resource.name] = zeroAtScale(resource.scale);
    expense[resource.name] = zeroAtScale(resource.scale);
  }
  return {
    key: aggregateKeyOf(tenantId, definition.name as LedgerRegisterName, period, dimensions),
    tenantId,
    register: definition.name as LedgerRegisterName,
    period,
    dimensions,
    receipt,
    expense,
    netLineCount: 0,
  };
}

function mutableFromAggregate(aggregate: LedgerAggregate): MutableAggregate {
  const receipt: Record<string, Decimal> = {};
  const expense: Record<string, Decimal> = {};
  for (const [name, totals] of Object.entries(aggregate.resources)) {
    receipt[name] = totals.receipt;
    expense[name] = totals.expense;
  }
  return {
    key: aggregateKeyOf(
      aggregate.tenantId,
      aggregate.register,
      aggregate.period,
      aggregate.dimensions,
    ),
    tenantId: aggregate.tenantId,
    register: aggregate.register,
    period: aggregate.period,
    dimensions: aggregate.dimensions,
    receipt,
    expense,
    netLineCount: aggregate.netLineCount,
  };
}

function applyMovementContribution(
  mutable: MutableAggregate,
  movement: LedgerMovement,
  direction: 1 | -1,
): void {
  const reversal = movement.entryKind === "reversal";
  // A reversal entry contributes the exact inverse of the posting it reverses,
  // so its direction sign is flipped relative to its own negated values.
  const effectiveDirection = direction * (reversal ? -1 : 1);
  for (const [name, value] of Object.entries(movement.resources)) {
    const currentReceipt = mutable.receipt[name];
    const currentExpense = mutable.expense[name];
    if (currentReceipt === undefined || currentExpense === undefined) {
      continue;
    }
    const magnitude = magnitudeOf(value);
    const receiptSide = reversal ? value.coefficient < 0n : value.coefficient >= 0n;
    const signed =
      effectiveDirection > 0 ? magnitude : negateDecimal(magnitude);
    if (receiptSide) {
      mutable.receipt[name] = addDecimal(currentReceipt, signed);
    } else {
      mutable.expense[name] = addDecimal(currentExpense, signed);
    }
  }
  const sign = movement.entryKind === "reversal" ? -1 : 1;
  mutable.netLineCount += direction * sign;
}

function materializeAggregate(mutable: MutableAggregate): LedgerAggregate {
  const resources: Record<string, LedgerResourceTotals> = {};
  for (const [name, receipt] of Object.entries(mutable.receipt)) {
    const expense = mutable.expense[name] ?? zeroAtScale(receipt.scale);
    resources[name] = Object.freeze({
      receipt,
      expense,
    });
  }
  return Object.freeze({
    tenantId: mutable.tenantId,
    register: mutable.register,
    period: mutable.period,
    dimensions: mutable.dimensions,
    resources: Object.freeze(resources),
    netLineCount: mutable.netLineCount,
  });
}

function aggregateIsEmpty(mutable: MutableAggregate): boolean {
  if (mutable.netLineCount !== 0) {
    return false;
  }
  for (const value of Object.values(mutable.receipt)) {
    if (!isZero(value)) {
      return false;
    }
  }
  for (const value of Object.values(mutable.expense)) {
    if (!isZero(value)) {
      return false;
    }
  }
  return true;
}

// START_BLOCK_AGGREGATE_DELTA
function computeAggregateChanges(
  definition: LedgerRegisterDefinition,
  existingAggregates: readonly LedgerAggregate[],
  removed: readonly LedgerMovement[],
  added: readonly LedgerMovement[],
): readonly LedgerAggregateChange[] {
  const affected = new Map<string, MutableAggregate>();
  const known = new Map<string, MutableAggregate>();
  for (const aggregate of existingAggregates) {
    known.set(
      aggregateKeyOf(
        aggregate.tenantId,
        aggregate.register,
        aggregate.period,
        aggregate.dimensions,
      ),
      mutableFromAggregate(aggregate),
    );
  }
  const touch = (movement: LedgerMovement): MutableAggregate => {
    const key = movementAggregateKey(movement);
    const fromKnown = known.get(key);
    if (fromKnown !== undefined) {
      affected.set(key, fromKnown);
      return fromKnown;
    }
    const created = affected.get(key);
    if (created !== undefined) {
      return created;
    }
    const next = createMutableAggregate(
      definition,
      movement.recorder.tenantId,
      movement.period,
      movement.dimensions,
    );
    affected.set(key, next);
    return next;
  };
  for (const movement of removed) {
    applyMovementContribution(touch(movement), movement, -1);
  }
  for (const movement of added) {
    applyMovementContribution(touch(movement), movement, 1);
  }
  const changes: LedgerAggregateChange[] = [];
  for (const [key, mutable] of affected) {
    changes.push(
      Object.freeze({
        key,
        aggregate: aggregateIsEmpty(mutable) ? null : materializeAggregate(mutable),
      }),
    );
  }
  changes.sort((left, right) => compareText(left.key, right.key));
  return Object.freeze(changes);
}
// END_BLOCK_AGGREGATE_DELTA

// ---------------------------------------------------------------------------
// Query helpers
// ---------------------------------------------------------------------------

function canonicalPeriodRange(range: LedgerPeriodRange | undefined): LedgerPeriodWindow {
  if (range === undefined) {
    return Object.freeze({ from: null, to: null });
  }
  const record = requireRecord(range, "period");
  const from =
    record["from"] === undefined || record["from"] === null
      ? null
      : canonicalTimestamp(record["from"], "period.from");
  const to =
    record["to"] === undefined || record["to"] === null
      ? null
      : canonicalTimestamp(record["to"], "period.to");
  if (from !== null && to !== null && compareText(from, to) > 0) {
    fail(
      "LEDGERENGINE_INVALID_INPUT",
      "invalid-range",
      "period.from must not be later than period.to.",
      { field: "period.from" },
    );
  }
  return Object.freeze({ from, to });
}

function periodMatches(period: UtcTimestamp, window: LedgerPeriodWindow): boolean {
  if (window.from !== null && compareText(period, window.from) < 0) {
    return false;
  }
  if (window.to !== null && compareText(period, window.to) > 0) {
    return false;
  }
  return true;
}

interface CanonicalDimensionFilter {
  readonly entries: readonly {
    readonly name: string;
    readonly id: string | null;
  }[];
}

function canonicalDimensionFilter(
  definition: LedgerRegisterDefinition,
  value: LedgerDimensionFilter | undefined,
): CanonicalDimensionFilter {
  if (value === undefined) {
    return Object.freeze({ entries: Object.freeze([]) });
  }
  const source = requireRecord(value, "dimensions");
  const declared = new Set(definition.dimensions.map((dimension) => dimension.name));
  const unknown = Object.keys(source)
    .filter((name) => !declared.has(name))
    .sort(compareText);
  const unknownName = unknown[0];
  if (unknownName !== undefined) {
    fail(
      "LEDGERENGINE_INVALID_INPUT",
      "unknown-dimension",
      `Dimension ${unknownName} is not declared for ${definition.name}.`,
      { field: `dimensions.${unknownName}`, register: definition.name },
    );
  }
  const entries: Array<{ readonly name: string; readonly id: string | null }> = [];
  for (const dimension of definition.dimensions) {
    const raw = source[dimension.name];
    if (raw === undefined) {
      continue;
    }
    if (raw === null) {
      entries.push(Object.freeze({ name: dimension.name, id: null }));
      continue;
    }
    if (typeof raw === "string") {
      entries.push(
        Object.freeze({
          name: dimension.name,
          id: requireBoundedId(raw, `dimensions.${dimension.name}`),
        }),
      );
      continue;
    }
    if (typeof raw === "object") {
      const reference = raw as Partial<LedgerReference>;
      if (reference.type !== dimension.refType) {
        fail(
          "LEDGERENGINE_INVALID_INPUT",
          "dimension-type-mismatch",
          `Dimension ${dimension.name} must reference ${dimension.refType}.`,
          { field: `dimensions.${dimension.name}`, register: definition.name },
        );
      }
      entries.push(
        Object.freeze({
          name: dimension.name,
          id: requireBoundedId(reference.id, `dimensions.${dimension.name}`),
        }),
      );
      continue;
    }
    fail(
      "LEDGERENGINE_INVALID_INPUT",
      "invalid-line",
      `Dimension ${dimension.name} must be an id or a typed reference.`,
      { field: `dimensions.${dimension.name}`, register: definition.name },
    );
  }
  return Object.freeze({ entries: Object.freeze(entries) });
}

function dimensionsMatch(
  dimensions: readonly LedgerDimensionValue[],
  filter: CanonicalDimensionFilter,
): boolean {
  for (const entry of filter.entries) {
    const actual = dimensions.find((dimension) => dimension.name === entry.name);
    if (actual === undefined || actual.id !== entry.id) {
      return false;
    }
  }
  return true;
}

function canonicalGroupBy(
  definition: LedgerRegisterDefinition,
  value: readonly string[] | undefined,
): readonly string[] {
  if (value === undefined) {
    return Object.freeze(definition.dimensions.map((dimension) => dimension.name));
  }
  if (!Array.isArray(value)) {
    fail(
      "LEDGERENGINE_INVALID_INPUT",
      "invalid-input",
      "groupBy must be an array of declared dimension names.",
      { field: "groupBy", register: definition.name },
    );
  }
  const declared = new Map(
    definition.dimensions.map((dimension) => [dimension.name, dimension]),
  );
  const seen = new Set<string>();
  const ordered: string[] = [];
  for (const name of value) {
    if (typeof name !== "string" || !declared.has(name)) {
      fail(
        "LEDGERENGINE_INVALID_INPUT",
        "unknown-dimension",
        `groupBy refers to an undeclared dimension for ${definition.name}.`,
        { field: "groupBy", register: definition.name },
      );
    }
    if (!seen.has(name)) {
      seen.add(name);
      ordered.push(name);
    }
  }
  const rank = (name: string): number => declared.get(name)?.order ?? 0;
  ordered.sort((left, right) => rank(left) - rank(right));
  return Object.freeze(ordered);
}

function selectDimensions(
  dimensions: readonly LedgerDimensionValue[],
  names: readonly string[],
): readonly LedgerDimensionValue[] {
  const selected: LedgerDimensionValue[] = [];
  for (const name of names) {
    const value = dimensions.find((dimension) => dimension.name === name);
    if (value !== undefined) {
      selected.push(value);
    }
  }
  return Object.freeze(selected);
}

function dimensionGroupKey(dimensions: readonly LedgerDimensionValue[]): string {
  return dimensions
    .map((dimension) => `${dimension.name}=${dimension.id ?? ""}`)
    .join("|");
}

function compareDimensionValues(
  left: readonly LedgerDimensionValue[],
  right: readonly LedgerDimensionValue[],
): number {
  const length = Math.max(left.length, right.length);
  for (let index = 0; index < length; index += 1) {
    const a = left[index];
    const b = right[index];
    if (a === undefined || b === undefined) {
      return a === undefined ? -1 : 1;
    }
    const nameOrder = compareText(a.name, b.name);
    if (nameOrder !== 0) {
      return nameOrder;
    }
    const aId = a.id ?? "";
    const bId = b.id ?? "";
    const idOrder = compareText(aId, bId);
    if (idOrder !== 0) {
      return idOrder;
    }
  }
  return 0;
}

interface GroupAccumulator {
  readonly key: string;
  readonly dimensions: readonly LedgerDimensionValue[];
  readonly receipt: Record<string, Decimal>;
  readonly expense: Record<string, Decimal>;
  netLineCount: number;
}

function createGroup(
  definition: LedgerRegisterDefinition,
  dimensions: readonly LedgerDimensionValue[],
): GroupAccumulator {
  const receipt: Record<string, Decimal> = {};
  const expense: Record<string, Decimal> = {};
  for (const resource of definition.resources) {
    receipt[resource.name] = zeroAtScale(resource.scale);
    expense[resource.name] = zeroAtScale(resource.scale);
  }
  return {
    key: dimensionGroupKey(dimensions),
    dimensions,
    receipt,
    expense,
    netLineCount: 0,
  };
}

function addAggregateToGroup(
  definition: LedgerRegisterDefinition,
  group: GroupAccumulator,
  aggregate: {
    readonly resources: Readonly<Record<string, LedgerResourceTotals>>;
    readonly netLineCount: number;
  },
): void {
  for (const resource of definition.resources) {
    const totals = aggregate.resources[resource.name];
    const currentReceipt = group.receipt[resource.name] ?? zeroAtScale(resource.scale);
    const currentExpense = group.expense[resource.name] ?? zeroAtScale(resource.scale);
    group.receipt[resource.name] =
      totals === undefined ? currentReceipt : addDecimal(currentReceipt, totals.receipt);
    group.expense[resource.name] =
      totals === undefined ? currentExpense : addDecimal(currentExpense, totals.expense);
  }
  group.netLineCount += aggregate.netLineCount;
}

function resourceBalances(
  definition: LedgerRegisterDefinition,
  receipt: Readonly<Record<string, Decimal>>,
  expense: Readonly<Record<string, Decimal>>,
): readonly LedgerResourceBalance[] {
  return Object.freeze(
    definition.resources.map((resource) =>
      Object.freeze({
        resource: resource.name,
        receipt: receipt[resource.name] ?? zeroAtScale(resource.scale),
        expense: expense[resource.name] ?? zeroAtScale(resource.scale),
        net: subtractDecimal(
          receipt[resource.name] ?? zeroAtScale(resource.scale),
          expense[resource.name] ?? zeroAtScale(resource.scale),
        ),
      }),
    ),
  );
}

// ---------------------------------------------------------------------------
// Ledger service
// ---------------------------------------------------------------------------

export interface PostingService {
  readonly postMovements: (
    input: PostMovementsInput,
    transaction: LedgerTransaction,
  ) => Promise<PostingResult>;
  readonly postBridge: (
    input: readonly BridgeRegisterPosting[],
    transaction: LedgerTransaction,
  ) => Promise<BridgePostingResult>;
  readonly unpost: (
    input: UnpostInput,
    transaction: LedgerTransaction,
  ) => Promise<UnpostResult>;
}

export interface ReversalService {
  readonly reversePosting: (
    input: ReversePostingInput,
    transaction: LedgerTransaction,
  ) => Promise<ReversalResult>;
}

export interface BalanceQueryService {
  readonly getBalance: (
    input: BalanceQuery,
    transaction: LedgerTransaction,
  ) => Promise<LedgerBalanceResult>;
  readonly getTurnovers: (
    input: TurnoverQuery,
    transaction: LedgerTransaction,
  ) => Promise<LedgerTurnoversResult>;
  readonly listMovements: (
    input: MovementQuery,
    transaction: LedgerTransaction,
  ) => Promise<readonly LedgerMovement[]>;
}

export interface LedgerService
  extends PostingService,
    ReversalService,
    BalanceQueryService {}

export interface CreateLedgerServiceOptions {
  readonly store: LedgerStore;
  readonly clock?: Clock | undefined;
  readonly idGenerator?: IdGenerator | undefined;
  readonly logger?: DatabaseLogger | undefined;
  readonly dependencyProbe?: LedgerDependencyProbe | undefined;
}

interface PreparedPosting {
  readonly definition: LedgerRegisterDefinition;
  readonly recorder: LedgerRecorderRef;
  readonly lines: readonly PreparedLine[];
}

// START_CONTRACT: createLedgerService
// INPUTS: Injected LedgerStore, M-002 clock/id generator/logger and an optional downstream dependency probe.
// OUTPUTS: Frozen LedgerService composing PostingService, ReversalService and BalanceQuery.
// ERRORS: LEDGERENGINE_INVALID_INPUT for a malformed store, clock, id generator or logger.
// END_CONTRACT: createLedgerService
export function createLedgerService(
  options: CreateLedgerServiceOptions,
): LedgerService {
  const storeOptions = requireRecord(options, "options");
  const store = storeOptions["store"] as LedgerStore | undefined;
  if (
    store === undefined ||
    store === null ||
    typeof store !== "object" ||
    typeof store.readMovements !== "function"
  ) {
    fail(
      "LEDGERENGINE_INVALID_INPUT",
      "invalid-input",
      "store must implement the ledger persistence port.",
      { field: "store" },
    );
  }
  const clock = resolveClock(options.clock);
  const idGenerator = resolveIdGenerator(options.idGenerator);
  const logger = resolveLogger(options.logger);
  const dependencyProbe = options.dependencyProbe;

  const withStore = async <TResult,>(
    operation: () => Promise<TResult>,
  ): Promise<TResult> => {
    try {
      return await operation();
    } catch (error) {
      if (error instanceof LedgerEngineError) {
        throw error;
      }
      throw new LedgerEngineError(
        "LEDGERENGINE_TRANSACTION_FAILED",
        "store-failure",
        "The ledger store operation failed; the caller must roll back the transaction.",
        { cause: error },
      );
    }
  };

  // START_BLOCK_VALIDATE_MOVEMENTS
  const preparePosting = (input: unknown): PreparedPosting => {
    const record = requireRecord(input, "posting");
    const definition = getRegisterDefinition(record["register"]);
    const recorder = canonicalRecorder(definition, record["recorder"]);
    const lines = prepareLines(definition, record["lines"]);
    logSafely(
      logger,
      "info",
      `${LEDGER_LOG_MARKERS.validateMovements} Register movement lines validated.`,
    );
    return Object.freeze({ definition, recorder, lines });
  };
  // END_BLOCK_VALIDATE_MOVEMENTS

  // START_CONTRACT: postMovements
  // INPUTS: Register name, tenant-scoped recorder reference and validated movement lines.
  // OUTPUTS: Posted or unchanged result with recorder-linked movements and replaced line count.
  // ERRORS: Ledger typed input errors; LEDGERENGINE_TRANSACTION_FAILED when the store fails.
  // END_CONTRACT: postMovements
  const executePosting = async (
    prepared: PreparedPosting,
    transaction: LedgerTransaction,
  ): Promise<PostingResult> => {
    const { definition, recorder, lines } = prepared;
    const register = definition.name as LedgerRegisterName;
    const existing = await withStore(() =>
      store.readMovements(transaction, register, recorder),
    );
    if (isIdenticalReplay(existing, lines)) {
      logSafely(
        logger,
        "info",
        `${LEDGER_LOG_MARKERS.idempotentReplay} Replayed recorder movements were identical; no writes were issued.`,
      );
      return Object.freeze({
        register,
        recorder,
        status: "unchanged",
        lineCount: existing.length,
        replacedLineCount: existing.length,
        movements: existing,
      });
    }
    // START_BLOCK_POST_MOVEMENTS
    const recordedAt = currentTimestamp(clock);
    const movements = Object.freeze(
      lines.map((line, index) =>
        Object.freeze({
          id: nextId(idGenerator),
          register,
          recorder,
          lineNumber: index + 1,
          period: line.period,
          dimensions: line.dimensions,
          resources: line.resources,
          attributes: line.attributes,
          entryKind: "posting" as const,
          reversalOf: null,
          recordedAt,
        }),
      ),
    );
    const aggregates = await withStore(() =>
      store.readAggregates(transaction, register, {
        tenantId: recorder.tenantId,
        forUpdate: true,
      }),
    );
    const changes = computeAggregateChanges(definition, aggregates, existing, movements);
    await withStore(() =>
      store.replaceRecorderMovements(transaction, register, recorder, movements),
    );
    await withStore(() =>
      store.applyAggregateChanges(transaction, register, changes),
    );
    // END_BLOCK_POST_MOVEMENTS
    logSafely(
      logger,
      "info",
      `${LEDGER_LOG_MARKERS.postMovements} Recorder movements and aggregates were written inside the caller transaction.`,
    );
    return Object.freeze({
      register,
      recorder,
      status: "posted",
      lineCount: movements.length,
      replacedLineCount: existing.length,
      movements,
    });
  };

  const postMovements = async (
    input: PostMovementsInput,
    transaction: LedgerTransaction,
  ): Promise<PostingResult> => executePosting(preparePosting(input), transaction);

  // START_CONTRACT: postBridge
  // INPUTS: One bridge document's register postings, all for the same tenant, plus the caller transaction.
  // OUTPUTS: Per-register posting results and a posted/unchanged/mixed status.
  // ERRORS: Validation errors before any write; a storage failure still requires the caller to roll back.
  // END_CONTRACT: postBridge
  const postBridge = async (
    input: readonly BridgeRegisterPosting[],
    transaction: LedgerTransaction,
  ): Promise<BridgePostingResult> => {
    if (!Array.isArray(input) || input.length === 0) {
      fail(
        "LEDGERENGINE_INVALID_INPUT",
        "invalid-input",
        "A bridge must contain at least one register posting.",
        { field: "bridge" },
      );
    }
    const prepared = input.map((entry) => preparePosting(entry));
    const tenantId = prepared[0]?.recorder.tenantId;
    if (
      tenantId === undefined ||
      prepared.some((entry) => entry.recorder.tenantId !== tenantId)
    ) {
      fail(
        "LEDGERENGINE_POLICY_VIOLATION",
        "permission-denied",
        "Every register posting of one bridge document must share the same tenant.",
        { field: "bridge" },
      );
    }
    const results: PostingResult[] = [];
    for (const entry of prepared) {
      results.push(await executePosting(entry, transaction));
    }
    const posted = results.filter((result) => result.status === "posted").length;
    const status =
      posted === results.length
        ? "posted"
        : posted === 0
          ? "unchanged"
          : "mixed";
    return Object.freeze({
      status,
      results: Object.freeze(results),
    });
  };

  // START_CONTRACT: unpost
  // INPUTS: Register name, recorder and an internal actor holding a canonical finance permission.
  // OUTPUTS: Unposted or no-movements result with the removed line count.
  // ERRORS: LEDGERENGINE_POLICY_VIOLATION for denied authority or protected downstream references.
  // END_CONTRACT: unpost
  const unpost = async (
    input: UnpostInput,
    transaction: LedgerTransaction,
  ): Promise<UnpostResult> => {
    const record = requireRecord(input, "unpost");
    const definition = getRegisterDefinition(record["register"]);
    const register = definition.name as LedgerRegisterName;
    const recorder = canonicalRecorder(definition, record["recorder"]);
    const actor = requireActor(record["actor"]);
    assertFinancialMutation(actor);
    const existing = await withStore(() =>
      store.readMovements(transaction, register, recorder),
    );
    if (existing.length === 0) {
      logSafely(
        logger,
        "info",
        `${LEDGER_LOG_MARKERS.unpost} Recorder has no movements; unpost was a no-op.`,
      );
      return Object.freeze({
        register,
        recorder,
        status: "no-movements",
        removedLineCount: 0,
      });
    }
    if (existing.some((movement) => movement.recorder.tenantId !== actor.employerId)) {
      fail(
        "LEDGERENGINE_POLICY_VIOLATION",
        "permission-denied",
        "An actor may only unpost movements of its own employer.",
        { field: "actor.employerId" },
      );
    }
    if (dependencyProbe !== undefined) {
      const dependencies = await withStore(() =>
        dependencyProbe.findDependents({
          register,
          recorder,
          transaction,
        }),
      );
      if (dependencies.length > 0) {
        fail(
          "LEDGERENGINE_POLICY_VIOLATION",
          "protected-unpost",
          "The recorder is referenced by downstream documents and must not be unposted.",
          {
            field: "recorder.id",
            register,
            recorder,
            dependencies,
          },
        );
      }
    }
    const aggregates = await withStore(() =>
      store.readAggregates(transaction, register, {
        tenantId: recorder.tenantId,
        forUpdate: true,
      }),
    );
    const changes = computeAggregateChanges(definition, aggregates, existing, []);
    await withStore(() =>
      store.replaceRecorderMovements(transaction, register, recorder, []),
    );
    await withStore(() =>
      store.applyAggregateChanges(transaction, register, changes),
    );
    logSafely(
      logger,
      "info",
      `${LEDGER_LOG_MARKERS.unpost} Recorder movements and aggregates were removed inside the caller transaction.`,
    );
    return Object.freeze({
      register,
      recorder,
      status: "unposted",
      removedLineCount: existing.length,
    });
  };

  // START_CONTRACT: reversePosting
  // INPUTS: Register name, recorder and an internal actor holding a canonical finance permission.
  // OUTPUTS: Reversed, already-reversed or nothing-to-reverse status with compensating movements.
  // ERRORS: LEDGERENGINE_POLICY_VIOLATION for denied authority; store failures become transaction errors.
  // END_CONTRACT: reversePosting
  const reversePosting = async (
    input: ReversePostingInput,
    transaction: LedgerTransaction,
  ): Promise<ReversalResult> => {
    const record = requireRecord(input, "reverse");
    const definition = getRegisterDefinition(record["register"]);
    const register = definition.name as LedgerRegisterName;
    const recorder = canonicalRecorder(definition, record["recorder"]);
    const actor = requireActor(record["actor"]);
    assertFinancialMutation(actor);
    const existing = await withStore(() =>
      store.readMovements(transaction, register, recorder),
    );
    if (existing.length === 0) {
      logSafely(
        logger,
        "info",
        `${LEDGER_LOG_MARKERS.reversePosting} Recorder has no movements; reversal was a no-op.`,
      );
      return Object.freeze({
        register,
        recorder,
        status: "nothing-to-reverse",
        reversalMovements: Object.freeze([]),
      });
    }
    if (existing.some((movement) => movement.recorder.tenantId !== actor.employerId)) {
      fail(
        "LEDGERENGINE_POLICY_VIOLATION",
        "permission-denied",
        "An actor may only reverse movements of its own employer.",
        { field: "actor.employerId" },
      );
    }
    if (existing.some((movement) => movement.entryKind === "reversal")) {
      logSafely(
        logger,
        "info",
        `${LEDGER_LOG_MARKERS.reversePosting} Recorder already carries reversal entries; no writes were issued.`,
      );
      return Object.freeze({
        register,
        recorder,
        status: "already-reversed",
        reversalMovements: Object.freeze(existing.filter((movement) => movement.entryKind === "reversal")),
      });
    }
    const recordedAt = currentTimestamp(clock);
    // START_BLOCK_REVERSE_POSTING
    const reversals = Object.freeze(
      existing.map((movement, index) => {
        const resources: Record<string, Decimal> = {};
        for (const [name, value] of Object.entries(movement.resources)) {
          resources[name] = negateDecimal(value);
        }
        return Object.freeze({
          id: nextId(idGenerator),
          register,
          recorder,
          lineNumber: existing.length + index + 1,
          period: movement.period,
          dimensions: movement.dimensions,
          resources: Object.freeze(resources),
          attributes: movement.attributes,
          entryKind: "reversal" as const,
          reversalOf: movement.id,
          recordedAt,
        });
      }),
    );
    const aggregates = await withStore(() =>
      store.readAggregates(transaction, register, {
        tenantId: recorder.tenantId,
        forUpdate: true,
      }),
    );
    const changes = computeAggregateChanges(definition, aggregates, [], reversals);
    await withStore(() =>
      store.appendMovements(transaction, register, reversals),
    );
    await withStore(() =>
      store.applyAggregateChanges(transaction, register, changes),
    );
    // END_BLOCK_REVERSE_POSTING
    logSafely(
      logger,
      "info",
      `${LEDGER_LOG_MARKERS.reversePosting} Compensating reversal entries and aggregates were written inside the caller transaction.`,
    );
    return Object.freeze({
      register,
      recorder,
      status: "reversed",
      reversalMovements: reversals,
    });
  };

  const readAggregatesForQuery = async (
    definition: LedgerRegisterDefinition,
    actor: LedgerActor,
    transaction: LedgerTransaction,
  ): Promise<readonly LedgerAggregate[]> =>
    withStore(() =>
      store.readAggregates(transaction, definition.name as LedgerRegisterName, {
        tenantId: actor.employerId,
      }),
    );

  const buildGroupedView = async (
    definition: LedgerRegisterDefinition,
    actor: LedgerActor,
    transaction: LedgerTransaction,
    canonicalFilter: CanonicalDimensionFilter,
    window: LedgerPeriodWindow,
    groupBy: readonly string[],
    excludeRecorder: LedgerRecorderRef | undefined,
  ): Promise<readonly GroupAccumulator[]> => {
    const aggregates = await readAggregatesForQuery(definition, actor, transaction);
    const groups = new Map<string, GroupAccumulator>();
    for (const aggregate of aggregates) {
      if (!periodMatches(aggregate.period, window)) {
        continue;
      }
      if (!dimensionsMatch(aggregate.dimensions, canonicalFilter)) {
        continue;
      }
      const groupedDimensions = selectDimensions(aggregate.dimensions, groupBy);
      const key = dimensionGroupKey(groupedDimensions);
      const group = groups.get(key) ?? createGroup(definition, groupedDimensions);
      addAggregateToGroup(definition, group, aggregate);
      groups.set(key, group);
    }
    if (excludeRecorder !== undefined) {
      const excluded = await withStore(() =>
        store.readMovements(
          transaction,
          definition.name as LedgerRegisterName,
          excludeRecorder,
        ),
      );
      for (const movement of excluded) {
        if (!periodMatches(movement.period, window)) {
          continue;
        }
        if (!dimensionsMatch(movement.dimensions, canonicalFilter)) {
          continue;
        }
        const groupedDimensions = selectDimensions(movement.dimensions, groupBy);
        const key = dimensionGroupKey(groupedDimensions);
        const group = groups.get(key) ?? createGroup(definition, groupedDimensions);
        const scratch: MutableAggregate = {
          key,
          tenantId: movement.recorder.tenantId,
          register: definition.name as LedgerRegisterName,
          period: movement.period,
          dimensions: groupedDimensions,
          receipt: group.receipt,
          expense: group.expense,
          netLineCount: group.netLineCount,
        };
        applyMovementContribution(scratch, movement, -1);
        group.netLineCount = scratch.netLineCount;
        groups.set(key, group);
      }
    }
    return Object.freeze(
      [...groups.values()].sort((left, right) =>
        compareDimensionValues(left.dimensions, right.dimensions),
      ),
    );
  };

  // START_CONTRACT: getBalance
  // INPUTS: Register, actor, optional dimension filter, period range and recorder exclusion.
  // OUTPUTS: Exact net/receipt/expense totals per declared resource in canonical order.
  // ERRORS: LEDGERENGINE_INVALID_INPUT for unknown dimensions/periods; policy error when unauthorized.
  // END_CONTRACT: getBalance
  const getBalance = async (
    input: BalanceQuery,
    transaction: LedgerTransaction,
  ): Promise<LedgerBalanceResult> => {
    const record = requireRecord(input, "balance");
    const definition = getRegisterDefinition(record["register"]);
    const actor = requireActor(record["actor"]);
    assertFinancialRead(actor);
    const filter = canonicalDimensionFilter(
      definition,
      record["dimensions"] as LedgerDimensionFilter | undefined,
    );
    const window = canonicalPeriodRange(
      record["period"] as LedgerPeriodRange | undefined,
    );
    const excludeRecorder =
      record["excludeRecorder"] === undefined
        ? undefined
        : canonicalRecorder(definition, record["excludeRecorder"]);
    if (
      excludeRecorder !== undefined &&
      excludeRecorder.tenantId !== actor.employerId
    ) {
      fail(
        "LEDGERENGINE_POLICY_VIOLATION",
        "permission-denied",
        "An actor may only exclude movements of its own employer.",
        { field: "excludeRecorder.tenantId" },
      );
    }
    const groups = await buildGroupedView(
      definition,
      actor,
      transaction,
      filter,
      window,
      Object.freeze([]),
      excludeRecorder,
    );
    const receipt: Record<string, Decimal> = {};
    const expense: Record<string, Decimal> = {};
    for (const resource of definition.resources) {
      receipt[resource.name] = zeroAtScale(resource.scale);
      expense[resource.name] = zeroAtScale(resource.scale);
    }
    let netLineCount = 0;
    for (const group of groups) {
      for (const [name, value] of Object.entries(group.receipt)) {
        receipt[name] = addDecimal(receipt[name] ?? value, value);
      }
      for (const [name, value] of Object.entries(group.expense)) {
        expense[name] = addDecimal(expense[name] ?? value, value);
      }
      netLineCount += group.netLineCount;
    }
    logSafely(
      logger,
      "info",
      `${LEDGER_LOG_MARKERS.balance} Balance totals were read from committed aggregates.`,
    );
    return Object.freeze({
      register: definition.name as LedgerRegisterName,
      period: window,
      totals: resourceBalances(definition, receipt, expense),
      netLineCount,
    });
  };

  // START_CONTRACT: getTurnovers
  // INPUTS: Register, actor, optional dimension filter, period range, group-by subset and recorder exclusion.
  // OUTPUTS: Deterministically ordered turnover groups with exact net/receipt/expense totals.
  // ERRORS: LEDGERENGINE_INVALID_INPUT for unknown dimensions, groups or periods; policy error when unauthorized.
  // END_CONTRACT: getTurnovers
  const getTurnovers = async (
    input: TurnoverQuery,
    transaction: LedgerTransaction,
  ): Promise<LedgerTurnoversResult> => {
    const record = requireRecord(input, "turnovers");
    const definition = getRegisterDefinition(record["register"]);
    const actor = requireActor(record["actor"]);
    assertFinancialRead(actor);
    const filter = canonicalDimensionFilter(
      definition,
      record["dimensions"] as LedgerDimensionFilter | undefined,
    );
    const window = canonicalPeriodRange(
      record["period"] as LedgerPeriodRange | undefined,
    );
    const groupBy = canonicalGroupBy(
      definition,
      record["groupBy"] as readonly string[] | undefined,
    );
    const excludeRecorder =
      record["excludeRecorder"] === undefined
        ? undefined
        : canonicalRecorder(definition, record["excludeRecorder"]);
    if (
      excludeRecorder !== undefined &&
      excludeRecorder.tenantId !== actor.employerId
    ) {
      fail(
        "LEDGERENGINE_POLICY_VIOLATION",
        "permission-denied",
        "An actor may only exclude movements of its own employer.",
        { field: "excludeRecorder.tenantId" },
      );
    }
    const groups = await buildGroupedView(
      definition,
      actor,
      transaction,
      filter,
      window,
      groupBy,
      excludeRecorder,
    );
    logSafely(
      logger,
      "info",
      `${LEDGER_LOG_MARKERS.turnovers} Grouped turnovers were read from committed aggregates.`,
    );
    return Object.freeze({
      register: definition.name as LedgerRegisterName,
      period: window,
      groupBy,
      groups: Object.freeze(
        groups.map((group) =>
          Object.freeze({
            dimensions: group.dimensions,
            totals: resourceBalances(definition, group.receipt, group.expense),
            netLineCount: group.netLineCount,
          }),
        ),
      ),
    });
  };

  // START_CONTRACT: listMovements
  // INPUTS: Register, actor, optional recorder, period range, dimension filter and entry kind.
  // OUTPUTS: Recorder movements ordered by tenant, document type, recorder id, line number and id.
  // ERRORS: LEDGERENGINE_INVALID_INPUT for malformed filters; policy error when unauthorized.
  // END_CONTRACT: listMovements
  const listMovements = async (
    input: MovementQuery,
    transaction: LedgerTransaction,
  ): Promise<readonly LedgerMovement[]> => {
    const record = requireRecord(input, "movements");
    const definition = getRegisterDefinition(record["register"]);
    const actor = requireActor(record["actor"]);
    assertFinancialRead(actor);
    const recorder =
      record["recorder"] === undefined
        ? undefined
        : canonicalRecorder(definition, record["recorder"]);
    const window = canonicalPeriodRange(
      record["period"] as LedgerPeriodRange | undefined,
    );
    const filter = canonicalDimensionFilter(
      definition,
      record["dimensions"] as LedgerDimensionFilter | undefined,
    );
    const entryKind = record["entryKind"];
    if (
      entryKind !== undefined &&
      entryKind !== "posting" &&
      entryKind !== "reversal"
    ) {
      fail(
        "LEDGERENGINE_INVALID_INPUT",
        "invalid-input",
        "entryKind must be posting or reversal.",
        { field: "entryKind" },
      );
    }
    const movements = await withStore(() =>
      store.readMovements(
        transaction,
        definition.name as LedgerRegisterName,
        recorder,
      ),
    );
    const result = movements.filter(
      (movement) =>
        movement.recorder.tenantId === actor.employerId &&
        periodMatches(movement.period, window) &&
        dimensionsMatch(movement.dimensions, filter) &&
        (entryKind === undefined || movement.entryKind === entryKind),
    );
    logSafely(
      logger,
      "info",
      `${LEDGER_LOG_MARKERS.listMovements} Recorder movements were listed in deterministic order.`,
    );
    return Object.freeze([...result]);
  };

  return Object.freeze({
    postMovements,
    postBridge,
    unpost,
    reversePosting,
    getBalance,
    getTurnovers,
    listMovements,
  });
}

// ---------------------------------------------------------------------------
// Movement builders for the confirmed posting documents
// ---------------------------------------------------------------------------

export interface LeaveSheetMovementInput {
  readonly recorder: LedgerRecorderRef;
  /** 1C ДатаНачала: the register Period of the vacation-sheet movement. */
  readonly startPeriod: UtcTimestamp | string | Date;
  readonly employeeId: string;
  /** 1C КоличествоДней. */
  readonly days: LedgerDecimalInput;
  /** 1C НакопленныеДниОтпуска read from the turnover query that excludes this recorder. */
  readonly accumulatedDays: LedgerDecimalInput;
  /** 1C СуммаКОплате. */
  readonly amountPayable: LedgerDecimalInput;
  /** 1C register attribute СтоимостьДня. */
  readonly dayCost: LedgerDecimalInput;
}

export interface LeaveSheetMovementResult {
  readonly register: "РасчетОтпускныхДней";
  readonly recorder: LedgerRecorderRef;
  readonly lines: readonly LedgerMovementLineInput[];
}

// START_CONTRACT: buildLeaveSheetMovements
// INPUTS: ОтпускнойЛист recorder, ДатаНачала period, employee, days, accumulated days, amount and day cost.
// OUTPUTS: One РасчетОтпускныхДней line with payable days = Max(Min(days, accumulated), 0).
// ERRORS: LEDGERENGINE_INVALID_INPUT for malformed decimals or integer days outside the 10.0 qualifiers.
// END_CONTRACT: buildLeaveSheetMovements
export function buildLeaveSheetMovements(
  input: LeaveSheetMovementInput,
): LeaveSheetMovementResult {
  const record = requireRecord(input, "leaveSheet");
  const days = validateNumberQualifiers(
    asExactDecimal(record["days"], "days"),
    { name: "КоличествоДней", digits: 10, scale: 0, allowedSign: "any" },
    "days",
  );
  const accumulated = asExactDecimal(record["accumulatedDays"], "accumulatedDays");
  const payableBeforeClamp =
    compareDecimal(days, accumulated) <= 0 ? days : accumulated;
  const payable =
    payableBeforeClamp.coefficient < 0n ? zeroAtScale(0) : payableBeforeClamp;
  return Object.freeze({
    register: "РасчетОтпускныхДней" as const,
    recorder: record["recorder"] as LedgerRecorderRef,
    lines: Object.freeze([
      Object.freeze({
        period: record["startPeriod"] as UtcTimestamp,
        dimensions: Object.freeze({ Сотрудник: record["employeeId"] as string }),
        resources: Object.freeze({
          СуммаКОплате: record["amountPayable"] as LedgerDecimalInput,
          КоличествоДней: days,
          КоличествоДнейОплачиваемых: payable,
        }),
        attributes: Object.freeze({
          СтоимостьДня: record["dayCost"] as LedgerDecimalInput,
        }),
      }),
    ]),
  });
}

export interface TimesheetRfcLine {
  readonly clientId: string;
  readonly projectId: string | null;
  readonly taskId: string;
  /** 1C Сумма: billing time divided by 60 and multiplied by the client-hour rate. */
  readonly amount: LedgerDecimalInput;
  /** 1C Трудозатраты: billing time in hours. */
  readonly laborCost: LedgerDecimalInput;
}

export interface TimesheetDetailLine {
  /**
   * 1C Задача.Подпроект. The dump posting query takes Клиент and Проект for every
   * detail row from the document itself, so they are not accepted per row here.
   */
  readonly subProjectId: string | null;
  /** 1C Выставлено, already converted to the paid amount by M-031. */
  readonly invoiced: LedgerDecimalInput;
  /** 1C Заработано, already converted to the paid amount by M-031. */
  readonly earned: LedgerDecimalInput;
}

export interface TimesheetBridgeInput {
  readonly recorder: LedgerRecorderRef;
  /** 1C document date; the Period of every resulting movement. */
  readonly documentPeriod: UtcTimestamp | string | Date;
  readonly clientId: string;
  readonly projectId: string | null;
  /** 1C Клиент.ОплатаПоRFC: the ОплатаПоRFC set is written only when true. */
  readonly payByRfc: boolean;
  /** 1C header totals Выставлено and Заработано. */
  readonly header: {
    readonly invoiced: LedgerDecimalInput;
    readonly earned: LedgerDecimalInput;
  };
  readonly rfcLines: readonly TimesheetRfcLine[];
  readonly detailLines: readonly TimesheetDetailLine[];
}

function decimalOrZero(value: LedgerDecimalInput | undefined, field: string): Decimal {
  return value === undefined ? zeroAtScale(2) : asExactDecimal(value, field);
}

// START_CONTRACT: buildTimesheetBridgeMovements
// INPUTS: ЛистУчета recorder, document date, client/project, header totals, RFC payment rows and detail rows.
// OUTPUTS: ПотериПоЛУВР header, reconciled ПотериПоЛУВРДетали rows and, only when payByRfc, ОплатаПоRFC rows.
// ERRORS: LEDGERENGINE_INVALID_INPUT for contradictory RFC data or malformed rows.
// END_CONTRACT: buildTimesheetBridgeMovements
export function buildTimesheetBridgeMovements(
  input: TimesheetBridgeInput,
): readonly BridgeRegisterPosting[] {
  const record = requireRecord(input, "timesheetBridge");
  const recorder = record["recorder"] as LedgerRecorderRef;
  const period = record["documentPeriod"] as UtcTimestamp;
  const payByRfc = record["payByRfc"] === true;
  const rfcLines = record["rfcLines"];
  const detailLines = record["detailLines"];
  if (!Array.isArray(rfcLines) || !Array.isArray(detailLines)) {
    fail(
      "LEDGERENGINE_INVALID_INPUT",
      "invalid-input",
      "Timesheet bridge rows must be arrays.",
      { field: "rfcLines" },
    );
  }
  if (!payByRfc && rfcLines.length > 0) {
    fail(
      "LEDGERENGINE_INVALID_INPUT",
      "invalid-input",
      "RFC payment rows require the client's ОплатаПоRFC flag.",
      { field: "rfcLines" },
    );
  }
  const header = requireRecord(record["header"], "header");
  const headerInvoiced = asExactDecimal(header["invoiced"], "header.invoiced");
  const headerEarned = asExactDecimal(header["earned"], "header.earned");
  const documentClientId = requireBoundedId(record["clientId"], "clientId");
  const rawProjectId = record["projectId"];
  const documentProjectId =
    rawProjectId === undefined || rawProjectId === null
      ? null
      : requireBoundedId(rawProjectId, "projectId");

  // 1C groups the detail query by the document client, the document project and
  // Задача.Подпроект, so only Подпроект varies between detail groups.
  const groups = new Map<
    string,
    {
      subProjectId: string | null;
      invoiced: Decimal;
      earned: Decimal;
    }
  >();
  for (const [index, raw] of detailLines.entries()) {
    const line = requireRecord(raw, `detailLines[${index}]`);
    const rawSubProjectId = line["subProjectId"];
    const subProjectId =
      rawSubProjectId === undefined || rawSubProjectId === null
        ? null
        : requireBoundedId(rawSubProjectId, `detailLines[${index}].subProjectId`);
    const key = subProjectId ?? "";
    const existing = groups.get(key);
    const invoiced = asExactDecimal(line["invoiced"], `detailLines[${index}].invoiced`);
    const earned = asExactDecimal(line["earned"], `detailLines[${index}].earned`);
    if (existing === undefined) {
      groups.set(key, { subProjectId, invoiced, earned });
    } else {
      existing.invoiced = addDecimal(existing.invoiced, invoiced);
      existing.earned = addDecimal(existing.earned, earned);
    }
  }
  const ordered = [...groups.values()].sort((left, right) =>
    compareText(left.subProjectId ?? "", right.subProjectId ?? ""),
  );
  let totalInvoiced = zeroAtScale(2);
  let totalEarned = zeroAtScale(2);
  for (const group of ordered) {
    totalInvoiced = addDecimal(totalInvoiced, group.invoiced);
    totalEarned = addDecimal(totalEarned, group.earned);
  }
  const first = ordered[0];
  if (first !== undefined) {
    // 1C adds the header/detail difference to the first detail row so the detail
    // totals always reconcile exactly with the header, which is the invariant.
    // 1C leaves the group order unspecified, so only the per-row distribution may
    // differ; this builder uses deterministic subproject order and the register
    // totals are identical either way.
    first.invoiced = addDecimal(first.invoiced, subtractDecimal(headerInvoiced, totalInvoiced));
    first.earned = addDecimal(first.earned, subtractDecimal(headerEarned, totalEarned));
  }
  const detailMovementLines: LedgerMovementLineInput[] = ordered.map((group) =>
    Object.freeze({
      period,
      dimensions: Object.freeze({
        Клиент: documentClientId,
        Проект: documentProjectId,
        Подпроект: group.subProjectId,
      }),
      resources: Object.freeze({
        Выставлено: group.invoiced,
        Заработано: group.earned,
      }),
    }),
  );
  const postings: BridgeRegisterPosting[] = [
    Object.freeze({
      register: "ПотериПоЛУВР" as const,
      recorder,
      lines: Object.freeze([
        Object.freeze({
          period,
          dimensions: Object.freeze({
            Клиент: documentClientId,
            Проект: documentProjectId,
            Подпроект: null,
          }),
          resources: Object.freeze({
            Выставлено: headerInvoiced,
            Заработано: headerEarned,
          }),
        }),
      ]),
    }),
    Object.freeze({
      register: "ПотериПоЛУВРДетали" as const,
      recorder,
      lines: Object.freeze(detailMovementLines),
    }),
  ];
  if (payByRfc) {
    postings.push(
      Object.freeze({
        register: "ОплатаПоRFC" as const,
        recorder,
        lines: Object.freeze(
          rfcLines.map((raw, index) => {
            const line = requireRecord(raw, `rfcLines[${index}]`);
            return Object.freeze({
              period,
              dimensions: Object.freeze({
                Клиент: requireBoundedId(line["clientId"], `rfcLines[${index}].clientId`),
                Проект:
                  line["projectId"] === undefined || line["projectId"] === null
                    ? null
                    : requireBoundedId(
                        line["projectId"],
                        `rfcLines[${index}].projectId`,
                      ),
                Задание: requireBoundedId(line["taskId"], `rfcLines[${index}].taskId`),
              }),
              resources: Object.freeze({
                Сумма: decimalOrZero(
                  line["amount"] as LedgerDecimalInput | undefined,
                  `rfcLines[${index}].amount`,
                ),
                Трудозатраты: decimalOrZero(
                  line["laborCost"] as LedgerDecimalInput | undefined,
                  `rfcLines[${index}].laborCost`,
                ),
              }),
            });
          }),
        ),
      }),
    );
  }
  return Object.freeze(postings);
}

export interface PayrollSheetMovementInput {
  readonly recorder: LedgerRecorderRef;
  /** 1C document date; the Period of the payroll movement. */
  readonly documentPeriod: UtcTimestamp | string | Date;
  readonly employeeId: string;
  readonly totals: {
    readonly amount: LedgerDecimalInput;
    readonly bonus: LedgerDecimalInput;
    readonly fixed: LedgerDecimalInput;
    readonly responsible: LedgerDecimalInput;
    readonly executor: LedgerDecimalInput;
    readonly author: LedgerDecimalInput;
    readonly curator: LedgerDecimalInput;
  };
}

export interface PayrollSheetMovementResult {
  readonly register: "РасчетныйЛист";
  readonly recorder: LedgerRecorderRef;
  readonly lines: readonly LedgerMovementLineInput[];
}

// START_CONTRACT: buildPayrollSheetMovements
// INPUTS: РасчетныйЛист recorder, document date, employee and the seven document totals.
// OUTPUTS: One РасчетныйЛист movement line with all seven dump resources.
// ERRORS: LEDGERENGINE_INVALID_INPUT for malformed employee ids; resource qualifiers are enforced on posting.
// END_CONTRACT: buildPayrollSheetMovements
export function buildPayrollSheetMovements(
  input: PayrollSheetMovementInput,
): PayrollSheetMovementResult {
  const record = requireRecord(input, "payrollSheet");
  const totals = requireRecord(record["totals"], "totals");
  const read = (field: string): LedgerDecimalInput =>
    totals[field] as LedgerDecimalInput;
  return Object.freeze({
    register: "РасчетныйЛист" as const,
    recorder: record["recorder"] as LedgerRecorderRef,
    lines: Object.freeze([
      Object.freeze({
        period: record["documentPeriod"] as UtcTimestamp,
        dimensions: Object.freeze({
          Сотрудник: requireBoundedId(record["employeeId"], "employeeId"),
        }),
        resources: Object.freeze({
          Сумма: read("amount"),
          СуммаБонусная: read("bonus"),
          СуммаФиксированная: read("fixed"),
          СуммаОтветственного: read("responsible"),
          СуммаИсполнителя: read("executor"),
          СуммаАвтора: read("author"),
          СуммаКуратора: read("curator"),
        }),
      }),
    ]),
  });
}
