// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Provide the shared execution, tenant-scope, optimistic-version and exact-value primitives for every core adapter.
// SCOPE: Scope validation, SET LOCAL app.tenant_id/app.client_id, one-transaction-per-operation execution, marker-only
//        logging, parameterised versioned updates and strict row-to-domain value mapping. No SQL for a domain aggregate.
// DEPENDS: M-002 PgClient/PgExecutor/PgTransaction, Clock, IdGenerator, DatabaseLogger and the exact Decimal/UtcTimestamp helpers.
// LINKS: docs/modules/M-061.xml; docs/verification/V-M-061.xml
// END_MODULE_CONTRACT

// START_MODULE_MAP
// CoreScope/CoreRepositoryOptions/ResolvedCoreOptions -> tenant (and optional client) bound repository scope
// POSTGRES_CORE_LOG_MARKERS -> the two V-M-061 required markers plus rollback/close markers
// runScoped -> one transaction per operation on an injected PgClient, or the caller executor when supplied
// openScopedTransaction -> BEGIN + SET LOCAL for the unit-of-work managers; never a driver connection
// queryScoped -> tenant-scoped statement execution with [PostgresRepositoriesCore][DirectoryRepositories][BLOCK_SCOPE_QUERY]
// applyVersionedUpdate -> UPDATE ... WHERE tenant_id/id/version with typed conflict and [BLOCK_APPLY_VERSIONED_UPDATE]
// toDecimal/toDateOnly/toTimestamp/toBigInt/... -> exact, float-free row mapping
// END_MODULE_MAP

// START_CHANGE_SUMMARY
// - Add an executor-first abstraction: adapters run on an injected PgExecutor or acquire a transaction from the injected
//   M-002 PgClient; no driver, pool, URL or environment access exists in this package.
// - Bind every statement to the repository tenant and set app.tenant_id (and app.client_id when scoped) with
//   transaction-local set_config so forced row-level security can resolve the caller.
// - Distinguish missing rows from stale versions with a follow-up probe and raise typed, SQL-free errors.
// - Quote every SET identifier in generated UPDATE SQL so reserved-word columns (e.g. cloud_accounts.right) stay legal.
// - Map numeric/bigint/date/timestamptz/jsonb values to the project exact primitives; JS floats are rejected.
// - Keep logs marker-only: no identifiers, values, SQL text or driver messages.
// END_CHANGE_SUMMARY

import {
  decimalFromParts,
  parseDecimal,
  toUtcTimestamp,
} from "../../foundation/index";
import type {
  Clock,
  DatabaseLogger,
  Decimal,
  IdGenerator,
  PgClient,
  PgConnection,
  PgExecutor,
  PgQueryResult,
  PgRow,
  PgTransaction,
  UtcTimestamp,
} from "../../foundation/index";
import {
  PostgresCoreInputError,
  PostgresCoreNotFoundError,
  PostgresCorePolicyError,
  PostgresCoreVersionConflictError,
  isPostgresCoreError,
} from "./errors";

export const POSTGRES_CORE_LOG_MARKERS = Object.freeze({
  identityApplyVersionedUpdate:
    "[PostgresRepositoriesCore][IdentityRepositories][BLOCK_APPLY_VERSIONED_UPDATE]",
  directoryScopeQuery:
    "[PostgresRepositoriesCore][DirectoryRepositories][BLOCK_SCOPE_QUERY]",
  transactionRollback:
    "[PostgresRepositoriesCore][UnitOfWork][BLOCK_ROLLBACK]",
  connectionClose:
    "[PostgresRepositoriesCore][UnitOfWork][BLOCK_CLOSE]",
});

export interface CoreScope {
  readonly tenantId: string;
  readonly clientId: string | null;
}

export type ResourceEmployerResolver = (input: {
  readonly tenantId: string;
  readonly clientId: string | null;
}) => string;

export interface CoreRepositoryOptions {
  /** Tenant that owns every row this repository instance may read or write. */
  readonly tenantId: string;
  /** Optional counterparty id; when set, app.client_id is bound and client-portal rows are scoped. */
  readonly clientId?: string | null;
  readonly clock?: Clock;
  readonly idGenerator?: IdGenerator;
  readonly logger?: DatabaseLogger;
  /**
   * Maps a row's owning tenant/client to the M-003 `employerId` compared by the policy engine.
   * Internal deployments keep the tenant id; client portals return the counterparty id.
   */
  readonly resolveResourceEmployer?: ResourceEmployerResolver;
}

export interface ResolvedCoreOptions {
  readonly scope: CoreScope;
  readonly clock: Clock;
  readonly ids: IdGenerator;
  readonly logger: DatabaseLogger;
  readonly resolveResourceEmployer: ResourceEmployerResolver;
}

/** Either the M-002 driver-neutral client or a transaction/executor bound by the caller. */
export type CoreConnection = PgClient | PgExecutor;

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_ONLY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const IDENTIFIER_PATTERN = /^[a-z][a-z0-9_]*$/;

/** Quotes an already allowlisted PostgreSQL identifier so reserved words (e.g. `right`) stay legal. */
function quoteIdentifier(name: string): string {
  return `"${name.replaceAll('"', '""')}"`;
}
const SET_TENANT_SQL = "SELECT set_config('app.tenant_id', $1, true)";
const SET_CLIENT_SQL = "SELECT set_config('app.client_id', $1, true)";

const SILENT_LOGGER: DatabaseLogger = Object.freeze({ info: () => undefined });

export function isUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_PATTERN.test(value);
}

export function assertUuid(value: unknown, field: string): string {
  if (!isUuid(value)) {
    throw new PostgresCoreInputError("A repository identifier is invalid.", { field });
  }
  return value;
}

export function requireBoundedString(
  value: unknown,
  field: string,
  maxLength = 512,
): string {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value !== value.trim() ||
    value.length > maxLength ||
    /[\u0000-\u001f\u007f]/.test(value)
  ) {
    throw new PostgresCoreInputError("A repository string value is invalid.", { field });
  }
  return value;
}

export function optionalBoundedString(
  value: unknown,
  field: string,
  maxLength = 512,
): string | null {
  return value === null || value === undefined
    ? null
    : requireBoundedString(value, field, maxLength);
}

export function logMarker(
  logger: DatabaseLogger,
  marker: string,
  message: string,
): void {
  try {
    logger.info(`${marker} ${message}`);
  } catch {
    // Logging must never change repository behaviour.
  }
}

export function resolveCoreOptions(options: CoreRepositoryOptions): ResolvedCoreOptions {
  if (options === null || typeof options !== "object") {
    throw new PostgresCoreInputError("Repository options are required.", { field: "options" });
  }
  const tenantId = assertUuid(options.tenantId, "options.tenantId");
  const clientId = options.clientId === undefined || options.clientId === null
    ? null
    : assertUuid(options.clientId, "options.clientId");
  const clock = options.clock ?? { now: () => new Date() };
  if (typeof clock.now !== "function") {
    throw new PostgresCoreInputError("The injected clock is invalid.", { field: "options.clock" });
  }
  const ids = options.idGenerator ?? (() => globalThis.crypto.randomUUID());
  if (typeof ids !== "function") {
    throw new PostgresCoreInputError("The injected id generator is invalid.", { field: "options.idGenerator" });
  }
  const logger = options.logger ?? SILENT_LOGGER;
  if (typeof logger.info !== "function") {
    throw new PostgresCoreInputError("The injected logger is invalid.", { field: "options.logger" });
  }
  const resolveResourceEmployer = options.resolveResourceEmployer ??
    ((input: { readonly tenantId: string; readonly clientId: string | null }) => input.tenantId);
  if (typeof resolveResourceEmployer !== "function") {
    throw new PostgresCoreInputError("The resource employer resolver is invalid.", {
      field: "options.resolveResourceEmployer",
    });
  }
  return Object.freeze({
    scope: Object.freeze({ tenantId, clientId }),
    clock,
    ids,
    logger,
    resolveResourceEmployer,
  });
}

export function nowTimestamp(options: ResolvedCoreOptions): UtcTimestamp {
  return toUtcTimestamp(options.clock.now());
}

/** True when a port-supplied tenant equals the bound repository scope. */
export function tenantMatches(
  options: ResolvedCoreOptions,
  tenantId: unknown,
  field = "tenantId",
): boolean {
  return assertUuid(tenantId, field) === options.scope.tenantId;
}

/** Writes must never silently cross tenants. */
export function requireTenant(
  options: ResolvedCoreOptions,
  tenantId: unknown,
  field = "tenantId",
): string {
  const resolved = assertUuid(tenantId, field);
  if (resolved !== options.scope.tenantId) {
    throw new PostgresCorePolicyError("The row belongs to a different tenant.", { field });
  }
  return resolved;
}

function executorOf(connection: CoreConnection): PgExecutor | null {
  if (connection === null || typeof connection !== "object") {
    return null;
  }
  const candidate = connection as Partial<PgExecutor>;
  return typeof candidate.query === "function" ? (candidate as PgExecutor) : null;
}

async function setTransactionScope(
  executor: PgExecutor,
  scope: CoreScope,
): Promise<void> {
  await executor.query(SET_TENANT_SQL, [scope.tenantId]);
  if (scope.clientId !== null) {
    await executor.query(SET_CLIENT_SQL, [scope.clientId]);
  }
}

/** Maps driver failures to the closed adapter vocabulary without leaking SQL or table names. */
export function mapDatabaseError(error: unknown, entity: string): never {
  if (isPostgresCoreError(error)) {
    throw error;
  }
  const driverCode = (error as { readonly code?: unknown } | null)?.code;
  if (driverCode === "42501") {
    throw new PostgresCorePolicyError(
      "The database policy rejected the operation for this scope.",
      { entity, cause: error },
    );
  }
  throw new PostgresCoreInputError(
    "The database rejected the repository operation.",
    { entity, cause: error },
  );
}

interface OpenedScope {
  readonly transaction: PgTransaction;
  commit(): Promise<void>;
  rollback(): Promise<void>;
  close(): Promise<void>;
}

/**
 * Opens exactly one transaction through the injected M-002 client. The adapter package never
 * constructs a driver or reads a connection URL; this is the only place a connection is acquired.
 */
export async function openScopedTransaction(
  client: PgClient,
  options: ResolvedCoreOptions,
  entity: string,
  mode: { readonly readOnly?: boolean } = {},
): Promise<OpenedScope> {
  if (client === null || typeof client !== "object" || typeof client.connect !== "function") {
    throw new PostgresCoreInputError("An injected PostgreSQL client is required.", {
      field: "client",
    });
  }
  let connection: PgConnection;
  try {
    connection = await client.connect();
  } catch (error) {
    mapDatabaseError(error, entity);
  }
  let transaction: PgTransaction | undefined;
  try {
    transaction = await connection.begin();
    if (mode.readOnly === true) {
      await transaction.query("SET TRANSACTION READ ONLY");
    }
    await setTransactionScope(transaction, options.scope);
  } catch (error) {
    if (transaction !== undefined) {
      try {
        await transaction.rollback();
      } catch {
        // The begin/scope failure is the actionable one.
      }
    }
    try {
      await connection.close();
    } catch {
      logMarker(
        options.logger,
        POSTGRES_CORE_LOG_MARKERS.connectionClose,
        "connection close failed after a rejected begin",
      );
    }
    mapDatabaseError(error, entity);
  }
  if (transaction === undefined) {
    throw new PostgresCoreInputError("The transaction could not be opened.", { entity });
  }
  let closed = false;
  const closeOnce = async (): Promise<void> => {
    if (closed) {
      return;
    }
    closed = true;
    try {
      await connection.close();
    } catch {
      logMarker(
        options.logger,
        POSTGRES_CORE_LOG_MARKERS.connectionClose,
        "connection close failed after commit",
      );
    }
  };
  return {
    transaction,
    commit: async (): Promise<void> => {
      try {
        await transaction.commit();
      } catch (error) {
        mapDatabaseError(error, entity);
      } finally {
        await closeOnce();
      }
    },
    rollback: async (): Promise<void> => {
      try {
        await transaction.rollback();
      } catch (error) {
        logMarker(
          options.logger,
          POSTGRES_CORE_LOG_MARKERS.transactionRollback,
          "rollback failed while unwinding a repository operation",
        );
        mapDatabaseError(error, entity);
      } finally {
        await closeOnce();
      }
    },
    close: closeOnce,
  };
}

/**
 * START_BLOCK_RUN_SCOPED
 * Executes one repository operation atomically. An injected executor keeps the caller's transaction;
 * an injected client supplies one transaction whose first statements bind the RLS scope.
 */
export async function runScoped<TResult>(
  connection: CoreConnection,
  options: ResolvedCoreOptions,
  entity: string,
  operation: (executor: PgExecutor) => Promise<TResult>,
): Promise<TResult> {
  const executor = executorOf(connection);
  if (executor !== null) {
    try {
      await setTransactionScope(executor, options.scope);
      return await operation(executor);
    } catch (error) {
      mapDatabaseError(error, entity);
    }
  }
  const opened = await openScopedTransaction(connection as PgClient, options, entity);
  try {
    const result = await operation(opened.transaction);
    await opened.commit();
    return result;
  } catch (error) {
    await opened.rollback();
    mapDatabaseError(error, entity);
  }
}
// END_BLOCK_RUN_SCOPED

// START_BLOCK_SCOPE_QUERY
/** Tenant-scoped statement execution; the marker is required by V-M-061. */
export async function queryScoped<TRow extends PgRow = PgRow>(
  executor: PgExecutor,
  options: ResolvedCoreOptions,
  sql: string,
  params: readonly unknown[] = [],
): Promise<PgQueryResult<TRow>> {
  logMarker(
    options.logger,
    POSTGRES_CORE_LOG_MARKERS.directoryScopeQuery,
    "tenant-scoped statement executed",
  );
  return executor.query<TRow>(sql, params);
}
// END_BLOCK_SCOPE_QUERY

function databaseValue(value: unknown, field: string): string | number | boolean | null {
  if (value === null) {
    return null;
  }
  if (typeof value === "string" || typeof value === "boolean") {
    return value;
  }
  if (typeof value === "bigint") {
    return value.toString();
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  throw new PostgresCoreInputError("A repository patch value is not a database scalar.", {
    field,
  });
}

export interface VersionedUpdateSpec {
  /** Internal constant table name; never assembled from caller input. */
  readonly table: string;
  /** Internal constant mutable column allowlist. */
  readonly columns: readonly string[];
  readonly options: ResolvedCoreOptions;
  readonly id: string;
  readonly expectedVersion: bigint;
  readonly values: Readonly<Record<string, unknown>>;
  readonly entity: string;
  /** `throw` reports missing rows as NOT_FOUND; `false` mirrors boolean port contracts. */
  readonly missing: "throw" | "false";
}

export type VersionedUpdateOutcome =
  | { readonly updated: true; readonly version: bigint }
  | { readonly updated: false };

// START_BLOCK_APPLY_VERSIONED_UPDATE
/**
 * Optimistic update with direct parameterised SQL (M-002's VERSIONED_TABLE_COLUMNS allowlist does not
 * match these physical names). Zero updated rows are disambiguated by a tenant-scoped version probe:
 * an absent row is NOT_FOUND (or `false`) and a present row is a typed version conflict.
 */
export async function applyVersionedUpdate(
  executor: PgExecutor,
  spec: VersionedUpdateSpec,
): Promise<VersionedUpdateOutcome> {
  if (!IDENTIFIER_PATTERN.test(spec.table)) {
    throw new PostgresCoreInputError("The repository table name is invalid.", { field: "table" });
  }
  const id = assertUuid(spec.id, "id");
  if (typeof spec.expectedVersion !== "bigint" || spec.expectedVersion < 0n) {
    throw new PostgresCoreInputError("The expected version is invalid.", {
      field: "expectedVersion",
    });
  }
  const entries = Object.entries(spec.values);
  if (entries.length === 0) {
    throw new PostgresCoreInputError("An update requires at least one mutable column.", {
      field: "values",
    });
  }
  for (const [column] of entries) {
    if (!IDENTIFIER_PATTERN.test(column) || !spec.columns.includes(column)) {
      throw new PostgresCoreInputError("An update column is not allowlisted.", {
        field: `values.${column}`,
      });
    }
  }

  const params: unknown[] = entries.map(([column, value]) =>
    databaseValue(value, `values.${column}`),
  );
  const assignments = entries.map(
    ([column], index) => `${quoteIdentifier(column)} = $${String(index + 1)}`,
  );
  const updatedAtIndex = params.length + 1;
  const tenantIndex = params.length + 2;
  const idIndex = params.length + 3;
  const versionIndex = params.length + 4;
  params.push(nowTimestamp(spec.options));
  params.push(spec.options.scope.tenantId, id, spec.expectedVersion.toString());

  const result = await executor.query<PgRow>(
    `UPDATE ${spec.table}
        SET ${assignments.join(", ")}, version = version + 1, updated_at = $${String(updatedAtIndex)}
      WHERE tenant_id = $${String(tenantIndex)} AND id = $${String(idIndex)} AND version = $${String(versionIndex)}
      RETURNING version`,
    params,
  );

  if (result.rows.length > 0) {
    logMarker(
      spec.options.logger,
      POSTGRES_CORE_LOG_MARKERS.identityApplyVersionedUpdate,
      "versioned update committed",
    );
    return Object.freeze({
      updated: true as const,
      version: toBigInt(result.rows[0]?.version, "version"),
    });
  }

  const probe = await executor.query<PgRow>(
    `SELECT version FROM ${spec.table} WHERE tenant_id = $1 AND id = $2 LIMIT 1`,
    [spec.options.scope.tenantId, id],
  );
  if (probe.rows.length === 0) {
    logMarker(
      spec.options.logger,
      POSTGRES_CORE_LOG_MARKERS.identityApplyVersionedUpdate,
      "versioned update found no row in scope",
    );
    if (spec.missing === "false") {
      return Object.freeze({ updated: false as const });
    }
    throw new PostgresCoreNotFoundError("The record was not found in the repository scope.", {
      entity: spec.entity,
    });
  }
  const actualVersion = toBigInt(probe.rows[0]?.version, "version");
  logMarker(
    spec.options.logger,
    POSTGRES_CORE_LOG_MARKERS.identityApplyVersionedUpdate,
    "versioned update rejected a stale version",
  );
  if (spec.missing === "false") {
    return Object.freeze({ updated: false as const });
  }
  throw new PostgresCoreVersionConflictError({
    entity: spec.entity,
    expectedVersion: spec.expectedVersion,
    actualVersion,
  });
}
// END_BLOCK_APPLY_VERSIONED_UPDATE

/* --------------------------------------------------------------------------------------------
 * Strict database-value mapping. Numeric columns must arrive as text (node-postgres behaviour);
 * JS numbers are never accepted for money so no binary float can enter the domain.
 * ------------------------------------------------------------------------------------------ */

export function toBoolean(value: unknown, field: string): boolean {
  if (typeof value !== "boolean") {
    throw new PostgresCoreInputError("The database returned an invalid boolean.", { field });
  }
  return value;
}

export function toNullableString(value: unknown, field: string): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value !== "string") {
    throw new PostgresCoreInputError("The database returned an invalid text value.", { field });
  }
  return value;
}

export function toStringValue(value: unknown, field: string): string {
  if (typeof value !== "string") {
    throw new PostgresCoreInputError("The database returned an invalid text value.", { field });
  }
  return value;
}

export function toBigInt(value: unknown, field: string): bigint {
  if (typeof value === "bigint") {
    return value;
  }
  if (typeof value === "string" && /^-?\d+$/.test(value)) {
    return BigInt(value);
  }
  if (typeof value === "number" && Number.isSafeInteger(value)) {
    return BigInt(value);
  }
  throw new PostgresCoreInputError("The database returned an invalid bigint.", { field });
}

export function toVersionNumber(value: unknown, field: string): number {
  const bigint = toBigInt(value, field);
  const number = Number(bigint);
  if (!Number.isSafeInteger(number) || number < 0) {
    throw new PostgresCoreInputError("The database returned an unsupported version.", { field });
  }
  return number;
}

export function toTimestamp(value: unknown, field: string): UtcTimestamp {
  if (value instanceof Date) {
    return toUtcTimestamp(value);
  }
  if (typeof value === "string") {
    if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) {
      return toUtcTimestamp(value);
    }
    const parsed = new Date(value);
    if (!Number.isNaN(parsed.getTime())) {
      return toUtcTimestamp(parsed);
    }
  }
  throw new PostgresCoreInputError("The database returned an invalid timestamp.", { field });
}

export function toNullableTimestamp(value: unknown, field: string): UtcTimestamp | null {
  return value === null || value === undefined ? null : toTimestamp(value, field);
}

export function toDateOnly(value: unknown, field: string): string {
  if (value instanceof Date) {
    if (!Number.isFinite(value.getTime())) {
      throw new PostgresCoreInputError("The database returned an invalid date.", { field });
    }
    return value.toISOString().slice(0, 10);
  }
  if (typeof value === "string") {
    const candidate = DATE_ONLY_PATTERN.test(value) ? value : value.slice(0, 10);
    if (DATE_ONLY_PATTERN.test(candidate)) {
      const parsed = new Date(`${candidate}T00:00:00.000Z`);
      if (!Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === candidate) {
        return candidate;
      }
    }
  }
  throw new PostgresCoreInputError("The database returned an invalid date.", { field });
}

export function toNullableDateOnly(value: unknown, field: string): string | null {
  return value === null || value === undefined ? null : toDateOnly(value, field);
}

export function toDecimal(value: unknown, field: string): Decimal {
  if (typeof value === "string") {
    return parseDecimal(value);
  }
  if (typeof value === "bigint") {
    return decimalFromParts(value, 0);
  }
  throw new PostgresCoreInputError(
    "The database returned a non-exact numeric value; money must be numeric text.",
    { field },
  );
}

export function toNullableDecimal(value: unknown, field: string): Decimal | null {
  return value === null || value === undefined ? null : toDecimal(value, field);
}

export function toJsonValue(value: unknown, field: string): unknown {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value === "string") {
    try {
      return JSON.parse(value) as unknown;
    } catch {
      throw new PostgresCoreInputError("The database returned invalid JSON.", { field });
    }
  }
  return value;
}

export function requireBoolean(value: unknown, field: string): boolean {
  if (typeof value !== "boolean") {
    throw new PostgresCoreInputError("A repository boolean value is invalid.", { field });
  }
  return value;
}

export function optionalDateOnly(value: unknown, field: string): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value !== "string" || !DATE_ONLY_PATTERN.test(value)) {
    throw new PostgresCoreInputError("A repository date value is invalid.", { field });
  }
  return value;
}
