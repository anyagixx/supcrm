// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Define PostgreSQL schema conventions, transactions, migrations, clocks, decimals and transactional outbox primitives.
// SCOPE: Driver-neutral database access, transaction-bound units of work, optimistic versioning, forward-only migrations, exact values and outbox enqueueing.
// DEPENDS: M-001 secret-free AppContext metadata; Bun/Node standard library only.
// LINKS: docs/modules/M-002.xml; docs/verification/V-M-002.xml
// END_MODULE_CONTRACT

// START_MODULE_MAP
// createDatabaseFoundation -> injected PgClient factory; never resolves or logs a global database client
// withTransaction -> BEGIN, operation, COMMIT, commit marker, rollback-on-failure, guaranteed close and post-commit close warning
// updateVersioned -> allowlisted atomic optimistic update with typed version conflicts
// MigrationRunner -> advisory-locked immutable forward-only migrations with checksum ledger
// OutboxStore -> transaction-bound idempotent enqueue using tenant plus dedupe key
// Decimal/Money/Minutes/UtcTimestamp -> exact branded value parsing, arithmetic and validation
// END_MODULE_MAP

// START_CHANGE_SUMMARY
// - Add driver-neutral PostgreSQL executor, connection, transaction and client contracts.
// - Bind units of work and outbox stores to one transaction and reject nested independent transactions.
// - Add exact bigint-backed decimal, currency-checked money, whole-minute and canonical UTC values.
// - Add allowlisted optimistic updates, immutable checksum migrations and atomic outbox deduplication.
// - Enforce column-aware exact values, complete forward plans and prototype-safe canonical outbox JSON.
// - Treat post-commit close failures as fixed operational warnings while preserving committed success.
// - Keep logs to fixed markers without SQL parameters, credentials, payloads or raw error messages.
// END_CHANGE_SUMMARY

import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import type { AppContext } from "../../../runtime/src/index";

export type DatabaseFoundationErrorCode =
  | "DATABASEFOUNDATION_INVALID_INPUT"
  | "DATABASEFOUNDATION_POLICY_VIOLATION"
  | "VERSION_CONFLICT"
  | "TRANSACTION_FAILED"
  | "MIGRATION_FAILED";

export class DatabaseFoundationError extends Error {
  readonly code: DatabaseFoundationErrorCode;
  readonly field: string | undefined;
  override readonly cause: unknown;

  constructor(
    code: DatabaseFoundationErrorCode,
    message: string,
    field?: string,
    cause?: unknown,
  ) {
    super(message);
    this.name = new.target.name;
    this.code = code;
    this.field = field;
    this.cause = cause;
  }
}

export class OptimisticVersionConflictError extends DatabaseFoundationError {
  readonly table: VersionedTable;
  readonly tenantId: string;
  readonly id: string;
  readonly expectedVersion: bigint;

  constructor(input: VersionedUpdateInput) {
    super(
      "VERSION_CONFLICT",
      "The row changed or no longer exists for the expected tenant, id and version.",
      "expectedVersion",
    );
    this.table = input.table;
    this.tenantId = input.tenantId;
    this.id = input.id;
    this.expectedVersion = input.expectedVersion;
  }
}

export class TransactionFailedError extends DatabaseFoundationError {
  constructor(message: string, cause?: unknown) {
    super("TRANSACTION_FAILED", message, undefined, cause);
  }
}

export class MigrationFailedError extends DatabaseFoundationError {
  readonly migrationId: string | undefined;

  constructor(message: string, migrationId?: string, cause?: unknown) {
    super("MIGRATION_FAILED", message, "migrations", cause);
    this.migrationId = migrationId;
  }
}

export class OutboxConflictError extends DatabaseFoundationError {
  readonly tenantId: string;
  readonly dedupeKey: string;

  constructor(tenantId: string, dedupeKey: string) {
    super(
      "DATABASEFOUNDATION_POLICY_VIOLATION",
      "The dedupe key already exists with a different outbox envelope.",
      "dedupeKey",
    );
    this.tenantId = tenantId;
    this.dedupeKey = dedupeKey;
  }
}

function failInvalid(field: string, requirement: string): never {
  throw new DatabaseFoundationError(
    "DATABASEFOUNDATION_INVALID_INPUT",
    `${field} ${requirement}`,
    field,
  );
}

function requireRecord(value: unknown, field: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    failInvalid(field, "must be an object.");
  }
  return value as Record<string, unknown>;
}

function requireNonEmptyString(
  value: unknown,
  field: string,
  maxLength = 512,
): string {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value !== value.trim() ||
    /[\u0000-\u001f\u007f]/.test(value) ||
    value.length > maxLength
  ) {
    failInvalid(field, "must be a non-empty bounded string without surrounding whitespace or control characters.");
  }
  return value;
}

export interface Clock {
  readonly now: () => Date | string;
}

export type IdGenerator = () => string;

export interface DatabaseLogger {
  readonly info: (message: string) => void;
  readonly warn?: (message: string) => void;
  readonly error?: (message: string) => void;
}

export const SYSTEM_CLOCK: Clock = Object.freeze({ now: () => new Date() });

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

function logCommittedCloseFailure(
  logger: DatabaseLogger,
  marker: string,
  message: string,
): void {
  const safeMessage = `${marker} ${message}`;
  if (typeof logger.warn === "function") {
    logSafely(logger, "warn", safeMessage);
  } else {
    logSafely(logger, "info", safeMessage);
  }
}

const decimalBrand: unique symbol = Symbol("sup.data.decimal");
const minutesBrand: unique symbol = Symbol("sup.data.minutes");
const utcTimestampBrand: unique symbol = Symbol("sup.data.utc-timestamp");
const moneyBrand: unique symbol = Symbol("sup.data.money");

export interface Decimal {
  readonly coefficient: bigint;
  readonly scale: number;
  readonly [decimalBrand]: true;
}

export type Minutes = bigint & { readonly [minutesBrand]: true };
export type UtcTimestamp = string & { readonly [utcTimestampBrand]: true };

export interface Money {
  readonly amount: Decimal;
  readonly currency: string;
  readonly [moneyBrand]: true;
}

const PLAIN_DECIMAL_PATTERN = /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/;
const CANONICAL_UTC_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const CURRENCY_PATTERN = /^[A-Z]{3}$/;
const MAX_DECIMAL_SCALE = 1_000;

// START_CONTRACT: parseDecimal
// INPUTS: A plain decimal string only; JS numbers, exponent notation, non-finite values and whitespace are rejected.
// OUTPUTS: Frozen Decimal with an exact bigint coefficient and non-negative scale.
// ERRORS: DATABASEFOUNDATION_INVALID_INPUT identifies malformed or unsupported decimal input.
// END_CONTRACT: parseDecimal
// START_BLOCK_VALIDATE_DECIMAL
export function parseDecimal(value: unknown): Decimal {
  if (typeof value !== "string") {
    failInvalid("decimal", "must be a plain decimal string; JS numbers are not accepted.");
  }
  if (value !== value.trim() || !PLAIN_DECIMAL_PATTERN.test(value)) {
    failInvalid("decimal", "must use plain decimal notation without whitespace, exponents, NaN or Infinity.");
  }

  const negative = value.startsWith("-");
  const unsigned = value.replace(/^[+-]/, "");
  const [whole = "", fraction = ""] = unsigned.split(".");
  if (fraction.length > MAX_DECIMAL_SCALE) {
    failInvalid("decimal", `has more than ${MAX_DECIMAL_SCALE} fractional digits.`);
  }
  const digits = `${whole || "0"}${fraction}`;
  const coefficient = BigInt(digits);
  return decimalFromParts(negative ? -coefficient : coefficient, fraction.length);
}
// END_BLOCK_VALIDATE_DECIMAL

// START_CONTRACT: decimalFromParts
// INPUTS: A bigint coefficient and non-negative integer scale no greater than 1000.
// OUTPUTS: Frozen branded Decimal without normalization or rounding.
// ERRORS: DATABASEFOUNDATION_INVALID_INPUT for invalid coefficient or scale.
// END_CONTRACT: decimalFromParts
export function decimalFromParts(coefficient: bigint, scale: number): Decimal {
  if (typeof coefficient !== "bigint") {
    failInvalid("decimal.coefficient", "must be a bigint.");
  }
  if (!Number.isInteger(scale) || scale < 0 || scale > MAX_DECIMAL_SCALE) {
    failInvalid("decimal.scale", `must be an integer from 0 through ${MAX_DECIMAL_SCALE}.`);
  }
  return Object.freeze({ coefficient, scale, [decimalBrand]: true }) as Decimal;
}

function assertDecimal(value: unknown, field: string): Decimal {
  if (
    value === null ||
    typeof value !== "object" ||
    (value as Partial<Decimal>)[decimalBrand] !== true ||
    typeof (value as Partial<Decimal>).coefficient !== "bigint" ||
    !Number.isInteger((value as Partial<Decimal>).scale) ||
    ((value as Partial<Decimal>).scale ?? -1) < 0 ||
    ((value as Partial<Decimal>).scale ?? MAX_DECIMAL_SCALE + 1) > MAX_DECIMAL_SCALE
  ) {
    failInvalid(field, "must be a Decimal created by parseDecimal or decimalFromParts.");
  }
  return value as Decimal;
}

// START_CONTRACT: formatDecimal
// INPUTS: A branded Decimal.
// OUTPUTS: Canonical plain decimal text preserving scale and never using exponent notation.
// ERRORS: DATABASEFOUNDATION_INVALID_INPUT for an unbranded or malformed value.
// END_CONTRACT: formatDecimal
export function formatDecimal(value: Decimal): string {
  const decimal = assertDecimal(value, "decimal");
  const negative = decimal.coefficient < 0n;
  const digits = (negative ? -decimal.coefficient : decimal.coefficient).toString();
  if (decimal.scale === 0) {
    return `${negative ? "-" : ""}${digits}`;
  }
  const padded = digits.padStart(decimal.scale + 1, "0");
  const whole = padded.slice(0, -decimal.scale);
  const fraction = padded.slice(-decimal.scale);
  return `${negative ? "-" : ""}${whole}.${fraction}`;
}

function alignDecimals(left: Decimal, right: Decimal): readonly [bigint, bigint, number] {
  const scale = Math.max(left.scale, right.scale);
  return [
    left.coefficient * 10n ** BigInt(scale - left.scale),
    right.coefficient * 10n ** BigInt(scale - right.scale),
    scale,
  ];
}

// START_CONTRACT: addDecimal
// INPUTS: Two branded Decimals.
// OUTPUTS: Exact sum at the greater input scale; no rounding occurs.
// ERRORS: DATABASEFOUNDATION_INVALID_INPUT for malformed operands.
// END_CONTRACT: addDecimal
export function addDecimal(left: Decimal, right: Decimal): Decimal {
  const a = assertDecimal(left, "left");
  const b = assertDecimal(right, "right");
  const [leftCoefficient, rightCoefficient, scale] = alignDecimals(a, b);
  return decimalFromParts(leftCoefficient + rightCoefficient, scale);
}

// START_CONTRACT: subtractDecimal
// INPUTS: Two branded Decimals.
// OUTPUTS: Exact difference at the greater input scale; no rounding occurs.
// ERRORS: DATABASEFOUNDATION_INVALID_INPUT for malformed operands.
// END_CONTRACT: subtractDecimal
export function subtractDecimal(left: Decimal, right: Decimal): Decimal {
  const a = assertDecimal(left, "left");
  const b = assertDecimal(right, "right");
  const [leftCoefficient, rightCoefficient, scale] = alignDecimals(a, b);
  return decimalFromParts(leftCoefficient - rightCoefficient, scale);
}

// START_CONTRACT: multiplyDecimal
// INPUTS: Two branded Decimals.
// OUTPUTS: Exact product whose scale is the sum of operand scales.
// ERRORS: DATABASEFOUNDATION_INVALID_INPUT for malformed operands or excessive result scale.
// END_CONTRACT: multiplyDecimal
export function multiplyDecimal(left: Decimal, right: Decimal): Decimal {
  const a = assertDecimal(left, "left");
  const b = assertDecimal(right, "right");
  return decimalFromParts(a.coefficient * b.coefficient, a.scale + b.scale);
}

function greatestCommonDivisor(left: bigint, right: bigint): bigint {
  let a = left < 0n ? -left : left;
  let b = right < 0n ? -right : right;
  while (b !== 0n) {
    const remainder = a % b;
    a = b;
    b = remainder;
  }
  return a;
}

// START_CONTRACT: divideDecimal
// INPUTS: Two branded Decimals with a non-zero divisor.
// OUTPUTS: Exact quotient only when its reduced denominator contains factors of 2 and 5; non-terminating division is rejected rather than rounded.
// ERRORS: DATABASEFOUNDATION_INVALID_INPUT for zero divisors, malformed operands or non-terminating quotients.
// END_CONTRACT: divideDecimal
// START_BLOCK_VALIDATE_EXACT_DIVISION
export function divideDecimal(left: Decimal, right: Decimal): Decimal {
  const a = assertDecimal(left, "left");
  const b = assertDecimal(right, "right");
  if (b.coefficient === 0n) {
    failInvalid("right", "must not be zero.");
  }

  let numerator = a.coefficient * 10n ** BigInt(b.scale);
  let denominator = 10n ** BigInt(a.scale) * b.coefficient;
  if (denominator < 0n) {
    numerator = -numerator;
    denominator = -denominator;
  }
  const divisor = greatestCommonDivisor(numerator, denominator);
  numerator /= divisor;
  denominator /= divisor;

  let twos = 0;
  let fives = 0;
  let remainder = denominator;
  while (remainder % 2n === 0n) {
    remainder /= 2n;
    twos += 1;
  }
  while (remainder % 5n === 0n) {
    remainder /= 5n;
    fives += 1;
  }
  if (remainder !== 1n) {
    failInvalid("right", "produces a non-terminating decimal quotient; no implicit rounding is allowed.");
  }

  const scale = Math.max(twos, fives);
  numerator *= 2n ** BigInt(scale - twos) * 5n ** BigInt(scale - fives);
  return decimalFromParts(numerator, scale);
}
// END_BLOCK_VALIDATE_EXACT_DIVISION

// START_CONTRACT: compareDecimal
// INPUTS: Two branded Decimals.
// OUTPUTS: -1, 0 or 1 using exact aligned coefficients.
// ERRORS: DATABASEFOUNDATION_INVALID_INPUT for malformed operands.
// END_CONTRACT: compareDecimal
export function compareDecimal(left: Decimal, right: Decimal): -1 | 0 | 1 {
  const a = assertDecimal(left, "left");
  const b = assertDecimal(right, "right");
  const [leftCoefficient, rightCoefficient] = alignDecimals(a, b);
  return leftCoefficient < rightCoefficient ? -1 : leftCoefficient > rightCoefficient ? 1 : 0;
}

// START_CONTRACT: createMoney
// INPUTS: Branded Decimal or plain decimal string plus an uppercase three-letter currency code.
// OUTPUTS: Frozen Money preserving the exact amount and currency.
// ERRORS: DATABASEFOUNDATION_INVALID_INPUT for invalid amount or currency.
// END_CONTRACT: createMoney
export function createMoney(amount: Decimal | string, currency: string): Money {
  if (typeof currency !== "string" || !CURRENCY_PATTERN.test(currency)) {
    failInvalid("currency", "must be an uppercase three-letter currency code.");
  }
  const exactAmount = typeof amount === "string" ? parseDecimal(amount) : assertDecimal(amount, "amount");
  return Object.freeze({ amount: exactAmount, currency, [moneyBrand]: true }) as Money;
}

function assertMoney(value: unknown, field: string): Money {
  if (
    value === null ||
    typeof value !== "object" ||
    (value as Partial<Money>)[moneyBrand] !== true ||
    typeof (value as Partial<Money>).currency !== "string"
  ) {
    failInvalid(field, "must be Money created by createMoney.");
  }
  assertDecimal((value as Partial<Money>).amount, `${field}.amount`);
  return value as Money;
}

function requireMatchingCurrency(left: Money, right: Money): void {
  if (left.currency !== right.currency) {
    failInvalid("currency", "must match for money arithmetic; currency conversion is not implicit.");
  }
}

export function addMoney(left: Money, right: Money): Money {
  const a = assertMoney(left, "left");
  const b = assertMoney(right, "right");
  requireMatchingCurrency(a, b);
  return createMoney(addDecimal(a.amount, b.amount), a.currency);
}

export function subtractMoney(left: Money, right: Money): Money {
  const a = assertMoney(left, "left");
  const b = assertMoney(right, "right");
  requireMatchingCurrency(a, b);
  return createMoney(subtractDecimal(a.amount, b.amount), a.currency);
}

function decimalMultiplier(value: Decimal | string | bigint): Decimal {
  if (typeof value === "bigint") {
    return decimalFromParts(value, 0);
  }
  return typeof value === "string" ? parseDecimal(value) : assertDecimal(value, "multiplier");
}

export function multiplyMoney(money: Money, multiplier: Decimal | string | bigint): Money {
  const exactMoney = assertMoney(money, "money");
  return createMoney(multiplyDecimal(exactMoney.amount, decimalMultiplier(multiplier)), exactMoney.currency);
}

export function divideMoney(money: Money, divisor: Decimal | string | bigint): Money {
  const exactMoney = assertMoney(money, "money");
  return createMoney(divideDecimal(exactMoney.amount, decimalMultiplier(divisor)), exactMoney.currency);
}

export function compareMoney(left: Money, right: Money): -1 | 0 | 1 {
  const a = assertMoney(left, "left");
  const b = assertMoney(right, "right");
  requireMatchingCurrency(a, b);
  return compareDecimal(a.amount, b.amount);
}

// START_CONTRACT: parseMinutes
// INPUTS: Non-negative bigint, safe non-negative integer, or digit-only string representing whole minutes.
// OUTPUTS: Branded non-negative bigint Minutes; fractional, negative, exponent and whitespace forms are rejected.
// ERRORS: DATABASEFOUNDATION_INVALID_INPUT for invalid intervals.
// END_CONTRACT: parseMinutes
export function parseMinutes(value: unknown): Minutes {
  let minutes: bigint;
  if (typeof value === "bigint") {
    minutes = value;
  } else if (typeof value === "number") {
    if (!Number.isSafeInteger(value)) {
      failInvalid("minutes", "must be a safe whole number of minutes when supplied as a JS number.");
    }
    minutes = BigInt(value);
  } else if (typeof value === "string" && /^\d+$/.test(value)) {
    minutes = BigInt(value);
  } else {
    failInvalid("minutes", "must be a non-negative whole-minute bigint, safe integer, or digit-only string.");
  }
  if (minutes < 0n) {
    failInvalid("minutes", "must not be negative.");
  }
  return minutes as Minutes;
}

export function formatMinutes(value: Minutes): string {
  return parseMinutes(value).toString();
}

export function addMinutes(left: Minutes, right: Minutes): Minutes {
  return parseMinutes(parseMinutes(left) + parseMinutes(right));
}

export function subtractMinutes(left: Minutes, right: Minutes): Minutes {
  return parseMinutes(parseMinutes(left) - parseMinutes(right));
}

export function compareMinutes(left: Minutes, right: Minutes): -1 | 0 | 1 {
  const a = parseMinutes(left);
  const b = parseMinutes(right);
  return a < b ? -1 : a > b ? 1 : 0;
}

// START_CONTRACT: minutesBetween
// INPUTS: Canonical UTC start and end timestamps.
// OUTPUTS: Non-negative whole Minutes only when the exact interval is divisible by one minute.
// ERRORS: DATABASEFOUNDATION_INVALID_INPUT for reversed or fractional-minute intervals.
// END_CONTRACT: minutesBetween
export function minutesBetween(start: UtcTimestamp, end: UtcTimestamp): Minutes {
  const startDate = new Date(toUtcTimestamp(start));
  const endDate = new Date(toUtcTimestamp(end));
  const elapsed = endDate.getTime() - startDate.getTime();
  if (elapsed < 0) {
    failInvalid("end", "must not be earlier than start.");
  }
  if (elapsed % 60_000 !== 0) {
    failInvalid("minutes", "interval must contain whole minutes; fractional-minute intervals are not accepted.");
  }
  return parseMinutes(BigInt(elapsed / 60_000));
}

// START_CONTRACT: toUtcTimestamp
// INPUTS: A valid Date or canonical YYYY-MM-DDTHH:mm:ss.sssZ string.
// OUTPUTS: Frozen-primitive branded UtcTimestamp in UTC; business timezone metadata never shifts the value.
// ERRORS: DATABASEFOUNDATION_INVALID_INPUT for invalid dates, ISO years outside 0000-9999, offsets or non-canonical strings.
// END_CONTRACT: toUtcTimestamp
// START_BLOCK_VALIDATE_UTC
export function toUtcTimestamp(value: unknown): UtcTimestamp {
  if (value instanceof Date) {
    if (!Number.isFinite(value.getTime())) {
      failInvalid("timestamp", "must be a valid Date.");
    }
    const timestamp = value.toISOString();
    if (!CANONICAL_UTC_PATTERN.test(timestamp)) {
      failInvalid("timestamp", "must have an ISO year from 0000 through 9999.");
    }
    return timestamp as UtcTimestamp;
  }
  if (
    typeof value !== "string" ||
    !CANONICAL_UTC_PATTERN.test(value) ||
    Number.isNaN(new Date(value).getTime()) ||
    new Date(value).toISOString() !== value
  ) {
    failInvalid("timestamp", "must be a canonical ISO UTC timestamp ending in Z with millisecond precision.");
  }
  return value as UtcTimestamp;
}
// END_BLOCK_VALIDATE_UTC

export function formatUtcTimestamp(value: UtcTimestamp): string {
  return toUtcTimestamp(value);
}

export type PgRow = Record<string, unknown>;

export interface PgQueryResult<TRow extends PgRow = PgRow> {
  readonly rows: readonly TRow[];
  readonly rowCount: number | null;
}

export interface PgExecutor {
  readonly query: <TRow extends PgRow = PgRow>(
    sql: string,
    params?: readonly unknown[],
  ) => Promise<PgQueryResult<TRow>>;
}

export interface PgTransaction extends PgExecutor {
  readonly commit: () => Promise<void>;
  readonly rollback: () => Promise<void>;
}

export interface PgConnection extends PgExecutor {
  readonly begin: () => Promise<PgTransaction>;
  readonly close: () => Promise<void>;
}

export interface PgClient {
  readonly connect: () => Promise<PgConnection>;
}

export interface OutboxMessageInput {
  readonly tenantId: string;
  readonly dedupeKey: string;
  readonly eventType: string;
  readonly payload: Readonly<Record<string, unknown>>;
}

export interface OutboxMessage {
  readonly id: string;
  readonly tenantId: string;
  readonly dedupeKey: string;
  readonly eventType: string;
  readonly payload: Readonly<Record<string, unknown>>;
  readonly createdAt: UtcTimestamp;
}

export interface OutboxStore {
  readonly enqueue: (input: OutboxMessageInput) => Promise<OutboxMessage>;
}

export interface VersionedRow {
  readonly id: string;
  readonly tenantId: string;
  readonly version: bigint;
  readonly createdAt: UtcTimestamp;
  readonly updatedAt: UtcTimestamp;
  readonly isDeleted: boolean;
  readonly sourceUuid: string | null;
  readonly sourceRef: string | null;
  readonly humanNumber: string | null;
}

const COMMON_VERSIONED_COLUMNS = Object.freeze([
  "name",
  "description",
  "status",
  "notes",
  "source_uuid",
  "source_ref",
  "human_number",
  "is_deleted",
] as const);

export const VERSIONED_TABLE_COLUMNS = Object.freeze({
  clients: Object.freeze([...COMMON_VERSIONED_COLUMNS, "legal_name"]),
  employees: Object.freeze([...COMMON_VERSIONED_COLUMNS, "position"]),
  infrastructure_objects: Object.freeze([...COMMON_VERSIONED_COLUMNS, "serial_number"]),
  contracts: Object.freeze([...COMMON_VERSIONED_COLUMNS, "rate", "currency", "starts_at", "ends_at"]),
  projects: Object.freeze([...COMMON_VERSIONED_COLUMNS, "starts_at", "ends_at"]),
  rfcs: Object.freeze([...COMMON_VERSIONED_COLUMNS, "project_id", "priority"]),
  tasks: Object.freeze([...COMMON_VERSIONED_COLUMNS, "title", "project_id", "assignee_id", "estimate_minutes"]),
  time_entries: Object.freeze([...COMMON_VERSIONED_COLUMNS, "task_id", "employee_id", "work_date", "minutes"]),
  ledger_entries: Object.freeze([...COMMON_VERSIONED_COLUMNS, "account_id", "amount", "currency", "posting_date"]),
} satisfies Record<string, readonly string[]>);

export type VersionedTable = keyof typeof VERSIONED_TABLE_COLUMNS;

export interface VersionedUpdateInput {
  readonly table: VersionedTable;
  readonly tenantId: string;
  readonly id: string;
  readonly expectedVersion: bigint;
  readonly values: Readonly<Record<string, unknown>>;
}

export interface UnitOfWork extends PgExecutor {
  readonly id: string;
  readonly clock: Clock;
  readonly context: AppContext | undefined;
  readonly outbox: OutboxStore;
  readonly updateVersioned: (input: VersionedUpdateInput) => Promise<VersionedRow>;
}

export interface DatabaseFoundation {
  readonly withTransaction: <TResult>(
    operation: (unitOfWork: UnitOfWork) => Promise<TResult>,
    context?: AppContext,
  ) => Promise<TResult>;
  readonly createMigrationRunner: (
    migrations: readonly Migration[],
    options?: MigrationRunnerClockOptions,
  ) => MigrationRunner;
  readonly migrationRunner: (
    migrations: readonly Migration[],
    options?: MigrationRunnerClockOptions,
  ) => MigrationRunner;
}

export interface CreateDatabaseFoundationOptions {
  readonly client: PgClient;
  readonly clock?: Clock;
  readonly idGenerator?: IdGenerator;
  readonly logger?: DatabaseLogger;
}

export const DATABASE_FOUNDATION_LOG_MARKERS = Object.freeze({
  commit: "[DatabaseFoundation][withTransaction][BLOCK_COMMIT]",
  rollback: "[DatabaseFoundation][withTransaction][BLOCK_ROLLBACK]",
  closeFailure: "[DatabaseFoundation][withTransaction][BLOCK_CLOSE]",
  migrate: "[DatabaseFoundation][MigrationRunner][BLOCK_MIGRATE]",
  migrationCloseFailure: "[DatabaseFoundation][MigrationRunner][BLOCK_CLOSE]",
});

export const DATABASE_SQL_CONVENTIONS = Object.freeze({
  id: "id",
  tenantId: "tenant_id",
  version: "version",
  createdAt: "created_at",
  updatedAt: "updated_at",
  isDeleted: "is_deleted",
  sourceUuid: "source_uuid",
  sourceRef: "source_ref",
  humanNumber: "human_number",
});

export const OUTBOX_SCHEMA_SQL = `CREATE TABLE IF NOT EXISTS outbox_messages (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  dedupe_key text NOT NULL,
  event_type text NOT NULL,
  payload jsonb NOT NULL,
  created_at timestamptz NOT NULL,
  CONSTRAINT outbox_messages_tenant_dedupe_key_unique UNIQUE (tenant_id, dedupe_key)
)`;

export const MIGRATION_LEDGER_SCHEMA_SQL = `CREATE TABLE IF NOT EXISTS database_migrations (
  id text PRIMARY KEY,
  checksum text NOT NULL,
  applied_at timestamptz NOT NULL
)`;

const IDENTIFIER_PATTERN = /^[a-z][a-z0-9_]*$/;
const MIGRATION_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;
const CHECKSUM_PATTERN = /^[a-f0-9]{64}$/;
const transactionScope = new AsyncLocalStorage<UnitOfWork>();

function resolveClock(clock: Clock | undefined): Clock {
  if (clock === undefined) {
    return SYSTEM_CLOCK;
  }
  if (clock === null || typeof clock !== "object" || typeof clock.now !== "function") {
    failInvalid("clock", "must provide a now() function.");
  }
  return Object.freeze({ now: clock.now.bind(clock) });
}

function resolveIdGenerator(idGenerator: IdGenerator | undefined): IdGenerator {
  if (idGenerator === undefined) {
    return () => crypto.randomUUID();
  }
  if (typeof idGenerator !== "function") {
    failInvalid("idGenerator", "must be a function.");
  }
  return () => requireNonEmptyString(idGenerator(), "idGenerator result", 256);
}

function resolveLogger(logger: DatabaseLogger | undefined): DatabaseLogger {
  if (logger === undefined) {
    return console;
  }
  if (logger === null || typeof logger !== "object" || typeof logger.info !== "function") {
    failInvalid("logger", "must provide an info(message) function.");
  }
  return logger;
}

function validateClient(client: PgClient): PgClient {
  if (client === null || typeof client !== "object" || typeof client.connect !== "function") {
    failInvalid("client", "must provide a connect() function.");
  }
  return client;
}

function currentUtcTimestamp(clock: Clock): UtcTimestamp {
  return toUtcTimestamp(clock.now());
}

function isDecimal(value: unknown): value is Decimal {
  return (
    value !== null &&
    typeof value === "object" &&
    (value as Partial<Decimal>)[decimalBrand] === true
  );
}

function databaseValue(value: unknown, field: string): unknown {
  if (isDecimal(value)) {
    return formatDecimal(value);
  }
  if (typeof value === "bigint") {
    return value.toString();
  }
  if (value instanceof Date) {
    return formatUtcTimestamp(toUtcTimestamp(value));
  }
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean" ||
    (typeof value === "number" && Number.isFinite(value))
  ) {
    return value;
  }
  failInvalid(field, "must be a scalar database value, Decimal, Minutes, UtcTimestamp or Date.");
}

const DECIMAL_VALUE_COLUMNS: ReadonlySet<string> = new Set(["rate", "amount"]);
const MINUTES_VALUE_COLUMNS: ReadonlySet<string> = new Set(["estimate_minutes", "minutes"]);
const TIMESTAMP_VALUE_COLUMNS: ReadonlySet<string> = new Set(["starts_at", "ends_at"]);
const DATE_VALUE_COLUMNS: ReadonlySet<string> = new Set(["work_date", "posting_date"]);
const CANONICAL_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function versionedColumnValue(value: unknown, column: string, field: string): unknown {
  if (DECIMAL_VALUE_COLUMNS.has(column)) {
    return formatDecimal(assertDecimal(value, field));
  }
  if (MINUTES_VALUE_COLUMNS.has(column)) {
    if (typeof value !== "bigint" || value < 0n) {
      failInvalid(field, "must be non-negative whole Minutes supplied as a bigint.");
    }
    return value.toString();
  }
  if (TIMESTAMP_VALUE_COLUMNS.has(column)) {
    if (typeof value !== "string") {
      failInvalid(field, "must be an UtcTimestamp in canonical UTC.");
    }
    return toUtcTimestamp(value);
  }
  if (DATE_VALUE_COLUMNS.has(column)) {
    if (typeof value !== "string" || !CANONICAL_DATE_PATTERN.test(value)) {
      failInvalid(field, "must be a canonical YYYY-MM-DD date.");
    }
    const timestamp = new Date(`${value}T00:00:00.000Z`);
    if (Number.isNaN(timestamp.getTime()) || timestamp.toISOString().slice(0, 10) !== value) {
      failInvalid(field, "must be a valid canonical YYYY-MM-DD date.");
    }
    return value;
  }
  return databaseValue(value, field);
}

function canonicalJson(value: unknown, ancestors: Set<object> = new Set()): unknown {
  if (value === null || typeof value === "string" || typeof value === "boolean") {
    return value;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      failInvalid("payload", "must not contain NaN or Infinity.");
    }
    return value;
  }
  if (typeof value === "bigint") {
    return value.toString();
  }
  if (isDecimal(value)) {
    return formatDecimal(value);
  }
  if (value instanceof Date) {
    return formatUtcTimestamp(toUtcTimestamp(value));
  }
  if (typeof value !== "object") {
    failInvalid("payload", "must contain only JSON-compatible values, decimals, minutes, timestamps and dates.");
  }
  if (ancestors.has(value)) {
    failInvalid("payload", "must not contain circular references.");
  }
  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      return value.map((entry) => canonicalJson(entry, ancestors));
    }
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
      failInvalid("payload", "must contain only plain objects and arrays.");
    }
    const record = value as Record<string, unknown>;
    const normalized = Object.create(null) as Record<string, unknown>;
    for (const key of Object.keys(record).sort()) {
      const entry = record[key];
      if (entry === undefined || typeof entry === "function" || typeof entry === "symbol") {
        failInvalid(`payload.${key}`, "must be JSON-compatible.");
      }
      normalized[key] = canonicalJson(entry, ancestors);
    }
    return normalized;
  } finally {
    ancestors.delete(value);
  }
}

function canonicalEnvelope(input: OutboxMessageInput): {
  readonly tenantId: string;
  readonly dedupeKey: string;
  readonly eventType: string;
  readonly payload: Readonly<Record<string, unknown>>;
  readonly json: string;
} {
  const record = requireRecord(input, "outbox");
  const tenantId = requireNonEmptyString(record.tenantId, "outbox.tenantId", 256);
  const dedupeKey = requireNonEmptyString(record.dedupeKey, "outbox.dedupeKey", 256);
  const eventType = requireNonEmptyString(record.eventType, "outbox.eventType", 256);
  const payloadRecord = requireRecord(record.payload, "outbox.payload");
  const payload = canonicalJson(payloadRecord) as Readonly<Record<string, unknown>>;
  const json = JSON.stringify({ eventType, payload });
  return Object.freeze({ tenantId, dedupeKey, eventType, payload, json });
}

function rowString(value: unknown, field: string): string {
  if (typeof value !== "string") {
    throw new DatabaseFoundationError(
      "DATABASEFOUNDATION_INVALID_INPUT",
      "The database returned an invalid row shape.",
      field,
    );
  }
  return value;
}

function mapOutboxRow(row: PgRow): OutboxMessage {
  let payload: unknown = row.payload;
  if (typeof payload === "string") {
    try {
      payload = JSON.parse(payload) as unknown;
    } catch (cause) {
      throw new TransactionFailedError("The database returned invalid outbox JSON.", cause);
    }
  }
  return {
    id: rowString(row.id, "id"),
    tenantId: rowString(row.tenant_id, "tenant_id"),
    dedupeKey: rowString(row.dedupe_key, "dedupe_key"),
    eventType: rowString(row.event_type, "event_type"),
    payload: canonicalJson(payload) as Readonly<Record<string, unknown>>,
    createdAt: toUtcTimestamp(row.created_at),
  };
}

class ActiveUnitOfWork implements UnitOfWork {
  readonly outbox: OutboxStore;
  private active = true;

  constructor(
    private readonly transaction: PgTransaction,
    readonly id: string,
    readonly clock: Clock,
    readonly context: AppContext | undefined,
    idGenerator: IdGenerator,
    logger: DatabaseLogger,
  ) {
    this.outbox = createOutboxStore(this, transaction, idGenerator, logger);
  }

  assertActive(): void {
    if (!this.active) {
      throw new DatabaseFoundationError(
        "DATABASEFOUNDATION_POLICY_VIOLATION",
        "The unit of work is no longer active.",
        "unitOfWork",
      );
    }
  }

  deactivate(): void {
    this.active = false;
  }

  query: PgExecutor["query"] = async <TRow extends PgRow = PgRow>(
    sql: string,
    params?: readonly unknown[],
  ): Promise<PgQueryResult<TRow>> => {
    this.assertActive();
    return this.transaction.query<TRow>(sql, params);
  };

  updateVersioned = async (input: VersionedUpdateInput): Promise<VersionedRow> => {
    this.assertActive();
    return updateVersioned(this, input, this.clock);
  };
}

// START_CONTRACT: createOutboxStore
// INPUTS: An active transaction-bound UnitOfWork plus its transaction, id generator and safe logger.
// OUTPUTS: OutboxStore whose enqueue operation is usable only while that UnitOfWork is active.
// ERRORS: OutboxConflictError for a changed envelope; invalid-input errors for malformed envelopes.
// END_CONTRACT: createOutboxStore
// START_BLOCK_OUTBOX_ENQUEUE
function createOutboxStore(
  unitOfWork: UnitOfWork,
  transaction: PgTransaction,
  idGenerator: IdGenerator,
  logger: DatabaseLogger,
): OutboxStore {
  return Object.freeze({
    enqueue: async (input: OutboxMessageInput): Promise<OutboxMessage> => {
      if (unitOfWork instanceof ActiveUnitOfWork) {
        unitOfWork.assertActive();
      }
      const envelope = canonicalEnvelope(input);
      const { tenantId, dedupeKey } = envelope;
      const id = idGenerator();
      const createdAt = currentUtcTimestamp(unitOfWork.clock);
      const inserted = await transaction.query<PgRow>(
        `INSERT INTO outbox_messages
          (id, tenant_id, dedupe_key, event_type, payload, created_at)
         VALUES ($1, $2, $3, $4, $5::jsonb, $6)
         ON CONFLICT (tenant_id, dedupe_key) DO NOTHING
         RETURNING id, tenant_id, dedupe_key, event_type, payload, created_at`,
        [id, tenantId, dedupeKey, envelope.eventType, JSON.stringify(envelope.payload), createdAt],
      );
      const insertedRow = inserted.rows[0];
      if (insertedRow !== undefined) {
        return mapOutboxRow(insertedRow);
      }

      const existing = await transaction.query<PgRow>(
        `SELECT id, tenant_id, dedupe_key, event_type, payload, created_at
           FROM outbox_messages
          WHERE tenant_id = $1 AND dedupe_key = $2`,
        [tenantId, dedupeKey],
      );
      const existingRow = existing.rows[0];
      if (existingRow === undefined) {
        throw new TransactionFailedError("The outbox dedupe conflict could not be resolved.");
      }
      const existingMessage = mapOutboxRow(existingRow);
      const existingJson = JSON.stringify({
        eventType: existingMessage.eventType,
        payload: existingMessage.payload,
      });
      if (existingJson !== envelope.json) {
        logSafely(
          logger,
          "warn",
          "[DatabaseFoundation][OutboxStore][BLOCK_CONFLICT] Outbox dedupe conflict detected.",
        );
        throw new OutboxConflictError(tenantId, dedupeKey);
      }
      return existingMessage;
    },
  });
}
// END_BLOCK_OUTBOX_ENQUEUE

function requireVersionedTable(value: unknown): VersionedTable {
  if (typeof value !== "string" || !Object.hasOwn(VERSIONED_TABLE_COLUMNS, value)) {
    failInvalid("table", "must be one of the explicitly allowlisted versioned tables.");
  }
  return value as VersionedTable;
}

function versionRowValue(value: unknown, field: string): bigint {
  if (typeof value === "bigint") {
    return value;
  }
  if (typeof value === "number" && Number.isSafeInteger(value)) {
    return BigInt(value);
  }
  if (typeof value === "string" && /^\d+$/.test(value)) {
    return BigInt(value);
  }
  throw new DatabaseFoundationError(
    "DATABASEFOUNDATION_INVALID_INPUT",
    "The database returned an invalid numeric value.",
    field,
  );
}

function mapVersionedRow(row: PgRow): VersionedRow {
  return {
    id: rowString(row.id, "id"),
    tenantId: rowString(row.tenant_id, "tenant_id"),
    version: versionRowValue(row.version, "version"),
    createdAt: toUtcTimestamp(row.created_at),
    updatedAt: toUtcTimestamp(row.updated_at),
    isDeleted: row.is_deleted === true,
    sourceUuid: typeof row.source_uuid === "string" ? row.source_uuid : null,
    sourceRef: typeof row.source_ref === "string" ? row.source_ref : null,
    humanNumber: typeof row.human_number === "string" ? row.human_number : null,
  };
}

// START_CONTRACT: updateVersioned
// INPUTS: Active UnitOfWork, allowlisted table/columns, tenant/id/expected bigint version and patch values.
// OUTPUTS: Atomic version increment and updated audit timestamp, or typed OptimisticVersionConflictError on zero rows.
// ERRORS: DATABASEFOUNDATION_INVALID_INPUT rejects unknown identifiers, identity/tenant/version/audit patches and values that violate column-specific exact-value types.
// END_CONTRACT: updateVersioned
// START_BLOCK_OPTIMISTIC_UPDATE
export async function updateVersioned(
  unitOfWork: UnitOfWork,
  input: VersionedUpdateInput,
  clock: Clock = unitOfWork.clock,
): Promise<VersionedRow> {
  if (unitOfWork instanceof ActiveUnitOfWork) {
    unitOfWork.assertActive();
  }
  const record = requireRecord(input, "update");
  const table = requireVersionedTable(record.table);
  const tenantId = requireNonEmptyString(record.tenantId, "tenantId", 256);
  const id = requireNonEmptyString(record.id, "id", 256);
  if (typeof record.expectedVersion !== "bigint" || record.expectedVersion < 0n) {
    failInvalid("expectedVersion", "must be a non-negative bigint.");
  }
  const expectedVersion = record.expectedVersion;
  const values = requireRecord(record.values, "values");
  const entries = Object.entries(values);
  if (entries.length === 0) {
    failInvalid("values", "must contain at least one patch column.");
  }
  const allowedColumns = VERSIONED_TABLE_COLUMNS[table] as readonly string[];
  for (const [column, value] of entries) {
    if (!IDENTIFIER_PATTERN.test(column) || !allowedColumns.includes(column)) {
      failInvalid(`values.${column}`, "is not an allowlisted patch column; identity, tenant, version and audit fields cannot be patched.");
    }
    if (value === undefined) {
      failInvalid(`values.${column}`, "must not be undefined.");
    }
  }

  const params: unknown[] = entries.map(([column, value]) =>
    versionedColumnValue(value, column, `values.${column}`),
  );
  let placeholder = 1;
  const assignments = entries.map(([column]) => {
    const assignment = `${column} = $${placeholder}`;
    placeholder += 1;
    return assignment;
  });
  assignments.push(`version = version + 1`, `updated_at = $${placeholder}`);
  params.push(currentUtcTimestamp(clock));
  params.push(id, tenantId, expectedVersion.toString());
  const idIndex = params.length - 2;
  const tenantIndex = params.length - 1;
  const versionIndex = params.length;

  const result = await unitOfWork.query<PgRow>(
    `UPDATE ${table}
        SET ${assignments.join(", ")}
      WHERE id = $${idIndex} AND tenant_id = $${tenantIndex} AND version = $${versionIndex}
      RETURNING id, tenant_id, version, created_at, updated_at, is_deleted,
                source_uuid, source_ref, human_number`,
    params,
  );
  const row = result.rows[0];
  if (row === undefined) {
    throw new OptimisticVersionConflictError({
      table,
      tenantId,
      id,
      expectedVersion,
      values,
    });
  }
  return mapVersionedRow(row);
}
// END_BLOCK_OPTIMISTIC_UPDATE

// START_CONTRACT: withTransaction
// INPUTS: Async operation receiving one active transaction-bound UnitOfWork and optional secret-free AppContext metadata.
// OUTPUTS: Operation result only after COMMIT; commit marker follows COMMIT and post-commit close failure emits a fixed warning without changing success.
// ERRORS: Operation errors are preserved; boundary/commit failures use TRANSACTION_FAILED; nested independent transactions are rejected.
// END_CONTRACT: withTransaction
// START_BLOCK_BEGIN
async function runInTransaction<TResult>(
  client: PgClient,
  clock: Clock,
  idGenerator: IdGenerator,
  logger: DatabaseLogger,
  operation: (unitOfWork: UnitOfWork) => Promise<TResult>,
  context?: AppContext,
): Promise<TResult> {
  if (transactionScope.getStore() !== undefined) {
    throw new DatabaseFoundationError(
      "DATABASEFOUNDATION_POLICY_VIOLATION",
      "Nested independent transactions are not allowed; reuse the active UnitOfWork.",
      "withTransaction",
    );
  }

  let connection: PgConnection | undefined;
  let transaction: PgTransaction | undefined;
  let unitOfWork: ActiveUnitOfWork | undefined;
  let result: TResult | undefined;
  let failure: unknown;
  let hasFailure = false;
  let committed = false;

  try {
    try {
      connection = await client.connect();
    } catch (cause) {
      throw new TransactionFailedError("Could not connect to PostgreSQL.", cause);
    }
    try {
      transaction = await connection.begin();
    } catch (cause) {
      throw new TransactionFailedError("Could not begin a PostgreSQL transaction.", cause);
    }
    const activeUnitOfWork = new ActiveUnitOfWork(
      transaction,
      idGenerator(),
      clock,
      context,
      idGenerator,
      logger,
    );
    unitOfWork = activeUnitOfWork;
    result = await transactionScope.run(activeUnitOfWork, async () => operation(activeUnitOfWork));
    activeUnitOfWork.deactivate();
    // START_BLOCK_COMMIT
    try {
      await transaction.commit();
      committed = true;
    } catch (cause) {
      throw new TransactionFailedError("Could not commit the PostgreSQL transaction.", cause);
    }
    logSafely(logger, "info", `${DATABASE_FOUNDATION_LOG_MARKERS.commit} Transaction committed.`);
    // END_BLOCK_COMMIT
  } catch (error) {
    failure = error;
    hasFailure = true;
  } finally {
    unitOfWork?.deactivate();
    if (transaction !== undefined && !committed) {
      try {
        await transaction.rollback();
        logSafely(logger, "info", `${DATABASE_FOUNDATION_LOG_MARKERS.rollback} Transaction rolled back.`);
      } catch {
        logSafely(logger, "error", `${DATABASE_FOUNDATION_LOG_MARKERS.rollback} Rollback failed.`);
      }
    }
    if (connection !== undefined) {
      try {
        await connection.close();
      } catch (cause) {
        if (committed) {
          logCommittedCloseFailure(
            logger,
            DATABASE_FOUNDATION_LOG_MARKERS.closeFailure,
            "Transaction committed; the PostgreSQL connection could not be closed.",
          );
        } else if (!hasFailure) {
          failure = new TransactionFailedError("The PostgreSQL connection could not be closed.", cause);
          hasFailure = true;
        }
      }
    }
  }

  if (hasFailure) {
    throw failure;
  }
  return result as TResult;
}
// END_BLOCK_BEGIN

export interface Migration {
  readonly id: string;
  readonly checksum: string;
  readonly sql: string | readonly string[];
}

export interface MigrationInput {
  readonly id: string;
  readonly sql: string | readonly string[];
  readonly checksum?: string;
}

export interface MigrationResult {
  readonly id: string;
  readonly checksum: string;
  readonly status: "applied" | "skipped";
  readonly appliedAt: UtcTimestamp | null;
}

export interface MigrationRunnerClockOptions {
  readonly clock?: Clock;
  readonly logger?: DatabaseLogger;
}

export interface MigrationRunnerOptions extends MigrationRunnerClockOptions {
  readonly client: PgClient;
  readonly migrations: readonly Migration[];
}

function migrationStatements(sql: string | readonly string[]): readonly string[] {
  const statements = typeof sql === "string" ? [sql] : [...sql];
  if (statements.length === 0) {
    failInvalid("migration.sql", "must contain at least one forward SQL statement.");
  }
  for (const statement of statements) {
    if (
      typeof statement !== "string" ||
      statement.trim().length === 0 ||
      statement !== statement.trim() ||
      /[\u0000\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(statement)
    ) {
      failInvalid("migration.sql", "statements must be non-empty bounded SQL text without control characters.");
    }
  }
  return Object.freeze(statements);
}

export function calculateMigrationChecksum(sql: string | readonly string[]): string {
  return createHash("sha256").update(migrationStatements(sql).join("\n;\n")).digest("hex");
}

// START_CONTRACT: defineMigration
// INPUTS: Unique migration id, one or more forward SQL statements and optional SHA-256 checksum.
// OUTPUTS: Deeply immutable Migration; omitted checksum is derived from ordered SQL text and a supplied checksum must match it.
// ERRORS: DATABASEFOUNDATION_INVALID_INPUT for malformed id, SQL or mismatched checksum; down migrations are not part of the contract.
// END_CONTRACT: defineMigration
export function defineMigration(input: MigrationInput): Migration {
  const record = requireRecord(input, "migration");
  const id = requireNonEmptyString(record.id, "migration.id", 128);
  if (!MIGRATION_ID_PATTERN.test(id)) {
    failInvalid("migration.id", "must start with a letter or number and contain only letters, numbers, dots, underscores or hyphens.");
  }
  const sql = migrationStatements(record.sql as string | readonly string[]);
  const calculatedChecksum = calculateMigrationChecksum(sql);
  const checksum = record.checksum === undefined
    ? calculatedChecksum
    : requireNonEmptyString(record.checksum, "migration.checksum", 64);
  if (!CHECKSUM_PATTERN.test(checksum)) {
    failInvalid("migration.checksum", "must be a lowercase SHA-256 hex digest.");
  }
  if (checksum !== calculatedChecksum) {
    failInvalid("migration.checksum", "must equal the checksum calculated from the ordered SQL statements.");
  }
  return Object.freeze({ id, checksum, sql });
}

function immutableMigrations(migrations: readonly Migration[]): readonly Migration[] {
  if (!Array.isArray(migrations)) {
    failInvalid("migrations", "must be an array.");
  }
  const seen = new Set<string>();
  const frozen = migrations.map((migration, index) => {
    const record = requireRecord(migration, `migrations[${index}]`);
    const id = requireNonEmptyString(record.id, `migrations[${index}].id`, 128);
    if (!MIGRATION_ID_PATTERN.test(id) || seen.has(id)) {
      failInvalid(`migrations[${index}].id`, "must be valid and unique; supplied order is immutable.");
    }
    seen.add(id);
    const checksum = requireNonEmptyString(record.checksum, `migrations[${index}].checksum`, 64);
    if (!CHECKSUM_PATTERN.test(checksum)) {
      failInvalid(`migrations[${index}].checksum`, "must be a lowercase SHA-256 hex digest.");
    }
    const sql = migrationStatements(record.sql as string | readonly string[]);
    const calculatedChecksum = calculateMigrationChecksum(sql);
    if (checksum !== calculatedChecksum) {
      failInvalid(
        `migrations[${index}].checksum`,
        "must equal the checksum calculated from the ordered SQL statements.",
      );
    }
    return Object.freeze({ id, checksum, sql });
  });
  return Object.freeze(frozen);
}

interface MigrationLedgerRow extends PgRow {
  readonly id: string;
  readonly checksum: string;
  readonly applied_at: string;
}

// START_CONTRACT: MigrationRunner
// INPUTS: Injected PgClient and immutable ordered forward-only migrations with SHA-256 checksums.
// OUTPUTS: Ordered applied/skipped ledger statuses for a complete forward plan; advisory lock serializes runners and markers follow COMMIT.
// ERRORS: MIGRATION_FAILED for plan/drift or SQL/ledger failures; failed batches roll back, while post-commit close failure warns and preserves success.
// END_CONTRACT: MigrationRunner
// START_BLOCK_MIGRATE
export class MigrationRunner {
  private readonly client: PgClient;
  private readonly migrations: readonly Migration[];
  private readonly clock: Clock;
  private readonly logger: DatabaseLogger;

  constructor(options: MigrationRunnerOptions);
  constructor(
    client: PgClient,
    migrations: readonly Migration[],
    options?: MigrationRunnerClockOptions,
  );
  constructor(
    optionsOrClient: MigrationRunnerOptions | PgClient,
    migrations?: readonly Migration[],
    clockOptions: MigrationRunnerClockOptions = {},
  ) {
    if (Array.isArray(migrations)) {
      this.client = validateClient(optionsOrClient as PgClient);
      this.migrations = immutableMigrations(migrations);
      this.clock = resolveClock(clockOptions.clock);
      this.logger = resolveLogger(clockOptions.logger);
      return;
    }
    const options = requireRecord(optionsOrClient, "migrationRunner") as unknown as MigrationRunnerOptions;
    this.client = validateClient(options.client);
    this.migrations = immutableMigrations(options.migrations);
    this.clock = resolveClock(options.clock);
    this.logger = resolveLogger(options.logger);
  }

  // START_CONTRACT: MigrationRunner.run
  // INPUTS: No mutable migration state; the constructor-frozen ordered list is the complete forward plan.
  // OUTPUTS: Applied/skipped results after one advisory-locked transaction commits.
  // ERRORS: Incomplete/out-of-order plans, checksum drift, duplicate ids, SQL failures and ledger failures produce MIGRATION_FAILED and rollback.
  // END_CONTRACT: MigrationRunner.run
  async run(): Promise<readonly MigrationResult[]> {
    let connection: PgConnection | undefined;
    let transaction: PgTransaction | undefined;
    let results: readonly MigrationResult[] = [];
    let failure: unknown;
    let hasFailure = false;
    let committed = false;

    try {
      try {
        connection = await this.client.connect();
      } catch (cause) {
        throw new MigrationFailedError("Could not connect to PostgreSQL for migrations.", undefined, cause);
      }
      try {
        transaction = await connection.begin();
      } catch (cause) {
        throw new MigrationFailedError("Could not begin a migration transaction.", undefined, cause);
      }

      await transaction.query("SELECT pg_advisory_xact_lock($1)", [0x5355504d49475241n]);
      await transaction.query(MIGRATION_LEDGER_SCHEMA_SQL);
      const ledger = await transaction.query<MigrationLedgerRow>(
        "SELECT id, checksum, applied_at FROM database_migrations ORDER BY id",
      );
      const applied = new Map(ledger.rows.map((row) => [row.id, row]));
      const planIds = new Set(this.migrations.map((migration) => migration.id));
      for (const existing of ledger.rows) {
        if (!planIds.has(existing.id)) {
          throw new MigrationFailedError(
            "The applied migration ledger contains an id absent from the supplied forward plan.",
            existing.id,
          );
        }
      }
      let hasUnappliedPredecessor = false;
      for (const migration of this.migrations) {
        const existing = applied.get(migration.id);
        if (existing === undefined) {
          hasUnappliedPredecessor = true;
          continue;
        }
        if (existing.checksum !== migration.checksum) {
          throw new MigrationFailedError(
            "An applied migration checksum differs from the immutable migration definition.",
            migration.id,
          );
        }
        if (hasUnappliedPredecessor) {
          throw new MigrationFailedError(
            "An applied migration follows an unapplied predecessor in the supplied forward plan.",
            migration.id,
          );
        }
      }
      const runResults: MigrationResult[] = [];

      for (const migration of this.migrations) {
        const existing = applied.get(migration.id);
        if (existing !== undefined) {
          runResults.push({
            id: migration.id,
            checksum: migration.checksum,
            status: "skipped",
            appliedAt: toUtcTimestamp(existing.applied_at),
          });
          continue;
        }

        try {
          const statements = typeof migration.sql === "string" ? [migration.sql] : migration.sql;
          for (const statement of statements) {
            await transaction.query(statement);
          }
          const appliedAt = currentUtcTimestamp(this.clock);
          await transaction.query(
            `INSERT INTO database_migrations (id, checksum, applied_at)
             VALUES ($1, $2, $3)`,
            [migration.id, migration.checksum, appliedAt],
          );
          runResults.push({
            id: migration.id,
            checksum: migration.checksum,
            status: "applied",
            appliedAt,
          });
        } catch (cause) {
          if (cause instanceof MigrationFailedError) {
            throw cause;
          }
          throw new MigrationFailedError("A forward migration failed.", migration.id, cause);
        }
      }

      results = Object.freeze(runResults);
      try {
        await transaction.commit();
        committed = true;
      } catch (cause) {
        throw new MigrationFailedError("Could not commit the migration batch.", undefined, cause);
      }
      logSafely(this.logger, "info", `${DATABASE_FOUNDATION_LOG_MARKERS.migrate} Migration batch committed.`);
    } catch (error) {
      failure = error instanceof MigrationFailedError
        ? error
        : new MigrationFailedError("The migration batch failed.", undefined, error);
      hasFailure = true;
    } finally {
      if (transaction !== undefined && !committed) {
        try {
          await transaction.rollback();
        } catch {
          logSafely(this.logger, "error", "[DatabaseFoundation][MigrationRunner][BLOCK_ROLLBACK] Migration rollback failed.");
        }
      }
      if (connection !== undefined) {
        try {
          await connection.close();
        } catch (cause) {
          if (committed) {
            logCommittedCloseFailure(
              this.logger,
              DATABASE_FOUNDATION_LOG_MARKERS.migrationCloseFailure,
              "Migration batch committed; the PostgreSQL connection could not be closed.",
            );
          } else if (!hasFailure) {
            failure = new MigrationFailedError("The migration connection could not be closed.", undefined, cause);
            hasFailure = true;
          }
        }
      }
    }

    if (hasFailure) {
      throw failure;
    }
    return results;
  }
}
// END_BLOCK_MIGRATE

// START_CONTRACT: createDatabaseFoundation
// INPUTS: Injected PgClient plus optional clock, id generator and safe logger; no database URL or secret is accepted.
// OUTPUTS: Foundation exposing transaction and migration-runner factories only; M-007 owns server composition.
// ERRORS: DATABASEFOUNDATION_INVALID_INPUT for malformed injection contracts.
// END_CONTRACT: createDatabaseFoundation
// START_BLOCK_CREATE_FOUNDATION
export function createDatabaseFoundation(
  options: CreateDatabaseFoundationOptions,
): DatabaseFoundation {
  const record = requireRecord(options, "options");
  const client = validateClient(record.client as PgClient);
  const clock = resolveClock(record.clock as Clock | undefined);
  const idGenerator = resolveIdGenerator(record.idGenerator as IdGenerator | undefined);
  const logger = resolveLogger(record.logger as DatabaseLogger | undefined);

  const withTransaction: DatabaseFoundation["withTransaction"] = (operation, context) => {
    if (typeof operation !== "function") {
      failInvalid("operation", "must be a function accepting a UnitOfWork.");
    }
    return runInTransaction(client, clock, idGenerator, logger, operation, context);
  };
  const createMigrationRunner: DatabaseFoundation["createMigrationRunner"] = (migrations, runnerOptions) =>
    new MigrationRunner(client, migrations, {
      clock: runnerOptions?.clock ?? clock,
      logger: runnerOptions?.logger ?? logger,
    });

  return Object.freeze({
    withTransaction,
    createMigrationRunner,
    migrationRunner: createMigrationRunner,
  });
}
// END_BLOCK_CREATE_FOUNDATION
