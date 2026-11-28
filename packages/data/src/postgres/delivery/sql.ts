// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Provide shared tenant-scoped SQL execution, row coercion and typed errors for the M-062 adapters.
// SCOPE: Session scope settings, query/execute wrappers, exact value coercion, deterministic ordering only.
// DEPENDS: M-002 PgExecutor/Decimal/timestamp/clock ports; M-060 schema conventions.
// LINKS: docs/modules/M-062.xml; docs/verification/V-M-062.xml
// END_MODULE_CONTRACT

import type {
  Clock,
  DatabaseLogger,
  Decimal,
  IdGenerator,
  PgExecutor,
  PgRow,
  UtcTimestamp,
} from "../../foundation/index";
import {
  SYSTEM_CLOCK,
  formatDecimal,
  parseDecimal,
} from "../../foundation/index";

// ---------------------------------------------------------------------------
// Typed errors (V-M-062 surface)
// ---------------------------------------------------------------------------

export type PostgresDeliveryErrorCode =
  | "POSTGRESDELIVERY_INVALID_INPUT"
  | "POSTGRESDELIVERY_POLICY_VIOLATION"
  | "POSTGRESDELIVERY_NOT_FOUND"
  | "POSTGRESDELIVERY_VERSION_CONFLICT"
  | "POSTGRESDELIVERY_TRANSACTION_FAILED";

/** Stable, payload-free messages per code so logs never carry identifiers or amounts. */
const ERROR_MESSAGES: Readonly<Record<PostgresDeliveryErrorCode, string>> = Object.freeze({
  POSTGRESDELIVERY_INVALID_INPUT: "The delivery adapter rejected malformed input before execution.",
  POSTGRESDELIVERY_POLICY_VIOLATION: "The delivery adapter rejected a tenant, client or participant scope violation.",
  POSTGRESDELIVERY_NOT_FOUND: "The aggregate is absent inside the caller scope.",
  POSTGRESDELIVERY_VERSION_CONFLICT: "The optimistic version no longer matches the committed row.",
  POSTGRESDELIVERY_TRANSACTION_FAILED: "A delivery statement failed and the caller transaction must roll back.",
});

export class PostgresDeliveryError extends Error {
  readonly code: PostgresDeliveryErrorCode;
  readonly field: string | undefined;
  override readonly cause: unknown;

  constructor(
    code: PostgresDeliveryErrorCode,
    message?: string,
    field?: string,
    cause?: unknown,
  ) {
    super(message ?? ERROR_MESSAGES[code]);
    this.name = "PostgresDeliveryError";
    this.code = code;
    this.field = field;
    this.cause = cause;
  }
}

export function isPostgresDeliveryError(value: unknown): value is PostgresDeliveryError {
  return value instanceof PostgresDeliveryError;
}

export function failInvalid(field: string, requirement: string): never {
  throw new PostgresDeliveryError(
    "POSTGRESDELIVERY_INVALID_INPUT",
    `${field} ${requirement}`,
    field,
  );
}

export function failPolicy(field: string, requirement: string): never {
  throw new PostgresDeliveryError(
    "POSTGRESDELIVERY_POLICY_VIOLATION",
    `${field} ${requirement}`,
    field,
  );
}

export function failNotFound(field: string): never {
  throw new PostgresDeliveryError("POSTGRESDELIVERY_NOT_FOUND", undefined, field);
}

export function failVersionConflict(field = "version"): never {
  throw new PostgresDeliveryError("POSTGRESDELIVERY_VERSION_CONFLICT", undefined, field);
}

export function failTransaction(cause: unknown): never {
  throw new PostgresDeliveryError(
    "POSTGRESDELIVERY_TRANSACTION_FAILED",
    undefined,
    undefined,
    cause,
  );
}

// ---------------------------------------------------------------------------
// Options and scope (RLS)
// ---------------------------------------------------------------------------

export interface DeliveryRepositoryOptions {
  /** Tenant-bound repository scope; every statement is filtered by it explicitly. */
  readonly tenantId: string;
  /** Client portal scope; when present, reads and writes fail closed to this counterparty. */
  readonly clientId?: string | null;
  readonly clock?: Clock;
  readonly idGenerator?: IdGenerator;
  readonly logger?: DatabaseLogger;
}

export interface ResolvedDeliveryOptions {
  readonly tenantId: string;
  readonly clientId: string | null;
  readonly clock: Clock;
  readonly idGenerator: IdGenerator;
  readonly logger: DatabaseLogger;
}

const SILENT_LOGGER: DatabaseLogger = Object.freeze({ info: () => undefined });

export function logMarker(
  logger: DatabaseLogger,
  marker: string,
  message: string,
): void {
  try {
    logger.info(`${marker} ${message}`);
  } catch {
    // Logging must never change persistence behaviour.
  }
}

export function resolveOptions(options: DeliveryRepositoryOptions): ResolvedDeliveryOptions {
  if (options === null || typeof options !== "object") {
    failInvalid("options", "must be an object.");
  }
  const tenantId = requireUuid(options.tenantId, "tenantId");
  const clientId =
    options.clientId === undefined || options.clientId === null
      ? null
      : requireUuid(options.clientId, "clientId");
  const clock = options.clock ?? SYSTEM_CLOCK;
  if (typeof clock.now !== "function") {
    failInvalid("clock.now", "must be a function returning a Date or timestamp string.");
  }
  const idGenerator = options.idGenerator ?? (() => crypto.randomUUID());
  if (typeof idGenerator !== "function") {
    failInvalid("idGenerator", "must be a function returning a string id.");
  }
  const logger = options.logger ?? SILENT_LOGGER;
  if (typeof logger.info !== "function") {
    failInvalid("logger.info", "must be a function accepting a message.");
  }
  return Object.freeze({ tenantId, clientId, clock, idGenerator, logger });
}

/** Single SET LOCAL statement so PostgreSQL RLS sees app.tenant_id/app.client_id. */
export const SCOPE_SQL =
  "SELECT set_config('app.tenant_id', $1, true) AS tenant_setting, set_config('app.client_id', $2, true) AS client_setting";

export async function applyScope(
  executor: PgExecutor,
  tenantId: string,
  clientId: string | null,
): Promise<void> {
  await queryRows(executor, SCOPE_SQL, [requireUuid(tenantId, "tenantId"), clientId]);
}

/** Applies the repository scope and returns the resolved tenant/client pair. */
export async function openScope(
  executor: PgExecutor,
  options: ResolvedDeliveryOptions,
): Promise<void> {
  await applyScope(executor, options.tenantId, options.clientId);
}

/** Tenant arguments supplied by port methods must match the repository scope (fail closed). */
export function assertTenantInScope(
  tenantId: string,
  options: ResolvedDeliveryOptions,
  field = "tenantId",
): string {
  const exact = requireUuid(tenantId, field);
  if (exact !== options.tenantId) {
    failPolicy(field, "must match the repository tenant scope.");
  }
  return exact;
}

/** Client-scoped repositories append one extra fail-closed predicate to every read. */
export function clientScopeClause(
  options: ResolvedDeliveryOptions,
  params: unknown[],
): string {
  if (options.clientId === null) {
    return "";
  }
  params.push(options.clientId);
  return ` AND client_id = $${String(params.length)}`;
}

/** Writes from a client scope may only touch rows of the same counterparty. */
export function assertClientInScope(
  clientId: string,
  options: ResolvedDeliveryOptions,
  field = "clientId",
): string {
  const exact = requireUuid(clientId, field);
  if (options.clientId !== null && exact !== options.clientId) {
    failPolicy(field, "must match the repository client scope.");
  }
  return exact;
}

// ---------------------------------------------------------------------------
// Statement execution
// ---------------------------------------------------------------------------

export async function queryRows<TRow extends PgRow = PgRow>(
  executor: PgExecutor,
  sql: string,
  params: readonly unknown[],
): Promise<readonly TRow[]> {
  try {
    const result = await executor.query<TRow>(sql, params);
    return result.rows;
  } catch (error) {
    if (isPostgresDeliveryError(error)) {
      throw error;
    }
    return failTransaction(error);
  }
}

export async function executeStatement(
  executor: PgExecutor,
  sql: string,
  params: readonly unknown[],
): Promise<number> {
  try {
    const result = await executor.query(sql, params);
    return result.rowCount ?? result.rows.length;
  } catch (error) {
    if (isPostgresDeliveryError(error)) {
      throw error;
    }
    return failTransaction(error);
  }
}

/** Versioned update that treats zero affected rows as a typed optimistic conflict. */
export async function executeVersioned(
  executor: PgExecutor,
  sql: string,
  params: readonly unknown[],
  field = "version",
): Promise<void> {
  const affected = await executeStatement(executor, sql, params);
  if (affected === 0) {
    failVersionConflict(field);
  }
}

// ---------------------------------------------------------------------------
// Deterministic statement shapes
// ---------------------------------------------------------------------------

/** Builds one parameterised INSERT from a fixed column list ($1..$n in column order). */
export function buildInsert(table: string, columns: readonly string[]): string {
  const placeholders = columns.map((_, index) => `$${String(index + 1)}`);
  return `INSERT INTO ${table} (${columns.join(", ")}) VALUES (${placeholders.join(", ")})`;
}

/** Builds the tenant/id/version guarded UPDATE used by every aggregate repository. */
export function buildVersionedUpdate(table: string, setColumns: readonly string[]): string {
  const assignments = setColumns.map(
    (column, index) => `${column} = $${String(index + 3)}`,
  );
  const expected = `$${String(setColumns.length + 3)}`;
  return `UPDATE ${table} SET ${assignments.join(", ")} WHERE tenant_id = $1 AND id = $2 AND version = ${expected}`;
}

/** Reads values in the exact column order; a missing column is a programming/input error. */
export function valuesOf(
  columns: readonly string[],
  values: Readonly<Record<string, unknown>>,
): readonly unknown[] {
  return columns.map((column) => {
    if (!Object.hasOwn(values, column)) {
      failInvalid(`values.${column}`, "must be present for the statement.");
    }
    return values[column];
  });
}

/** Whole-minute values are bigint everywhere: decimal text, JS numbers and 1C strings are normalized. */
export function requireWholeMinutes(value: unknown, field: string): bigint {
  if (typeof value === "bigint") {
    return value;
  }
  if (typeof value === "number" && Number.isSafeInteger(value)) {
    return BigInt(value);
  }
  if (typeof value === "string" && /^[+-]?\d+$/.test(value.trim())) {
    return BigInt(value.trim());
  }
  return failInvalid(field, "must be a whole number of minutes.");
}

export function requireOptionalWholeMinutes(value: unknown, field: string): bigint | null {
  return value === null || value === undefined ? null : requireWholeMinutes(value, field);
}

export function wholeMinutesText(value: bigint): string {
  return value.toString();
}

// ---------------------------------------------------------------------------
// Value coercion
// ---------------------------------------------------------------------------

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export function isUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_PATTERN.test(value);
}

export function requireUuid(value: unknown, field: string): string {
  if (!isUuid(value)) {
    failInvalid(field, "must be a canonical UUID.");
  }
  return value.toLowerCase();
}

export function requireOptionalUuid(value: unknown, field: string): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  return requireUuid(value, field);
}

export function requireBoundedText(
  value: unknown,
  field: string,
  maxLength = 4096,
): string {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > maxLength ||
    value !== value.trim() ||
    /[\u0000-\u001f\u007f]/.test(value)
  ) {
    failInvalid(field, "must be a non-empty bounded string without control characters.");
  }
  return value;
}

export function requireNullableText(
  value: unknown,
  field: string,
  maxLength = 65536,
): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value !== "string" || value.length > maxLength) {
    failInvalid(field, "must be a bounded string or null.");
  }
  return value;
}

function isRecordLike(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function asText(value: unknown, field: string): string {
  if (typeof value !== "string") {
    failInvalid(`row.${field}`, "was not a text value returned by PostgreSQL.");
  }
  return value;
}

export function asOptionalText(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

export function asBigIntValue(value: unknown, field: string): bigint {
  if (typeof value === "bigint") {
    return value;
  }
  if (typeof value === "number" && Number.isSafeInteger(value)) {
    return BigInt(value);
  }
  if (typeof value === "string" && /^[+-]?\d+$/.test(value.trim())) {
    return BigInt(value.trim());
  }
  return failInvalid(`row.${field}`, "was not an integer value returned by PostgreSQL.");
}

export function asInt(value: unknown, field: string): number {
  return Number(asBigIntValue(value, field));
}

export function asBoolean(value: unknown, field: string): boolean {
  if (typeof value === "boolean") {
    return value;
  }
  if (value === "t" || value === "true" || value === 1) {
    return true;
  }
  if (value === "f" || value === "false" || value === 0) {
    return false;
  }
  return failInvalid(`row.${field}`, "was not a boolean value returned by PostgreSQL.");
}

export function asDecimal(value: unknown, field: string): Decimal {
  const text =
    typeof value === "string"
      ? value
      : typeof value === "bigint"
        ? value.toString()
        : typeof value === "number" && Number.isFinite(value)
          ? value.toString()
          : null;
  if (text === null) {
    return failInvalid(`row.${field}`, "was not an exact decimal value returned by PostgreSQL.");
  }
  try {
    return parseDecimal(text);
  } catch {
    return failInvalid(`row.${field}`, "was not a plain decimal value returned by PostgreSQL.");
  }
}

export function asOptionalDecimal(value: unknown, field: string): Decimal | null {
  return value === null || value === undefined ? null : asDecimal(value, field);
}

export function decimalTextFromString(value: unknown, field: string): string {
  if (typeof value !== "string") {
    return failInvalid(field, "must be a plain decimal string.");
  }
  try {
    return formatDecimal(parseDecimal(value));
  } catch {
    return failInvalid(field, "must be a plain decimal string.");
  }
}

export function decimalText(value: Decimal, field: string): string {
  try {
    return formatDecimal(value);
  } catch {
    return failInvalid(field, "must be an exact M-002 Decimal value.");
  }
}

export function asUtcTimestamp(value: unknown, field: string): UtcTimestamp {
  const date =
    value instanceof Date
      ? value
      : typeof value === "string" || typeof value === "number"
        ? new Date(value)
        : null;
  if (date === null || Number.isNaN(date.getTime())) {
    return failInvalid(`row.${field}`, "was not a timestamp value returned by PostgreSQL.");
  }
  return date.toISOString() as UtcTimestamp;
}

export function asOptionalUtcTimestamp(value: unknown, field: string): UtcTimestamp | null {
  return value === null || value === undefined ? null : asUtcTimestamp(value, field);
}

export function requireUtcTimestamp(value: unknown, field: string): UtcTimestamp {
  if (typeof value !== "string" && !(value instanceof Date)) {
    failInvalid(field, "must be a canonical UTC timestamp.");
  }
  const parsed = new Date(value as string | Date);
  if (Number.isNaN(parsed.getTime())) {
    failInvalid(field, "must be a canonical UTC timestamp.");
  }
  return parsed.toISOString() as UtcTimestamp;
}

export function asDateOnly(value: unknown, field: string): string {
  if (value instanceof Date) {
    return value.toISOString().slice(0, 10);
  }
  if (typeof value === "string") {
    const candidate = value.slice(0, 10);
    if (DATE_PATTERN.test(candidate)) {
      return candidate;
    }
  }
  return failInvalid(`row.${field}`, "was not a date value returned by PostgreSQL.");
}

export function asOptionalDateOnly(value: unknown, field: string): string | null {
  return value === null || value === undefined ? null : asDateOnly(value, field);
}

export function requireDateOnly(value: unknown, field: string): string {
  if (typeof value !== "string" || !DATE_PATTERN.test(value)) {
    failInvalid(field, "must be an ISO date (YYYY-MM-DD).");
  }
  const parsed = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime())) {
    failInvalid(field, "must be a valid ISO date.");
  }
  return value;
}

export function requireOptionalDateOnly(value: unknown, field: string): string | null {
  return value === null || value === undefined ? null : requireDateOnly(value, field);
}

export function asJson(value: unknown, field: string): unknown {
  if (typeof value === "string") {
    try {
      return reviveTaggedBigInts(JSON.parse(value));
    } catch {
      return failInvalid(`row.${field}`, "was not valid JSON returned by PostgreSQL.");
    }
  }
  if (value === null || value === undefined) {
    return null;
  }
  return value;
}

/**
 * JSON parameters are serialized by the adapter so statement shape stays deterministic.
 * bigint values (whole-minute history snapshots) are tagged instead of throwing.
 */
export function jsonParam(value: unknown): string {
  const serialized = JSON.stringify(value, (_key: string, entry: unknown) =>
    typeof entry === "bigint" ? { __bigint: entry.toString() } : entry,
  );
  if (serialized === undefined) {
    failInvalid("json", "must be JSON-serializable.");
  }
  return serialized;
}

function reviveTaggedBigInts(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((entry) => reviveTaggedBigInts(entry));
  }
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record);
    if (keys.length === 1 && keys[0] === "__bigint" && typeof record["__bigint"] === "string") {
      return BigInt(record["__bigint"]);
    }
    const revived: Record<string, unknown> = {};
    for (const key of keys) {
      revived[key] = reviveTaggedBigInts(record[key]);
    }
    return revived;
  }
  return value;
}

export function requireArray(value: unknown, field: string): readonly unknown[] {
  if (!Array.isArray(value)) {
    failInvalid(field, "must be an array.");
  }
  return value;
}

export function requireRecord(value: unknown, field: string): Record<string, unknown> {
  if (!isRecordLike(value)) {
    failInvalid(field, "must be an object.");
  }
  return value;
}

