// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Resolve injected M-002 clients/executors and apply transaction-local tenant/client scope for M-063 adapters.
// SCOPE: Option validation, deterministic clocks/ids/logger defaults and scope execution helpers; no SQL of its own.
// DEPENDS: M-002 PgClient/PgExecutor/Clock/IdGenerator/DatabaseLogger; M-063 errors.
// LINKS: docs/modules/M-063.xml
// END_MODULE_CONTRACT

// START_MODULE_MAP
// FinanceRepositoryOptions -> injected client/executor, clock, id generator, logger and default scope
// resolveFinanceOptions -> validated, frozen options with defaults
// requireTenantId/requireClientId -> UUID validation before any SQL execution
// runInScope -> caller-transaction statements or a short owned transaction with set_config scope
// applyTenantScope -> SET LOCAL app.tenant_id (and app.client_id) through parameterized set_config
// END_MODULE_MAP

// START_CHANGE_SUMMARY
// - Add the injected-options contract shared by every M-063 repository.
// - Apply RLS scope through parameterized set_config so no identifier or value is interpolated into SQL.
// - Keep caller-owned executors commit-free; open a guaranteed-closed transaction only when no executor is injected.
// END_CHANGE_SUMMARY

import type {
  Clock,
  DatabaseLogger,
  IdGenerator,
  PgClient,
  PgConnection,
  PgExecutor,
  PgTransaction,
} from "../../foundation/index";
import { SYSTEM_CLOCK } from "../../foundation/index";
import { invalidFinanceInput, logFinanceMarker, POSTGRES_FINANCE_LOG_MARKERS } from "./errors";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface FinanceRepositoryOptions {
  readonly client: PgClient;
  readonly executor?: PgExecutor | undefined;
  readonly clock?: Clock | undefined;
  readonly idGenerator?: IdGenerator | undefined;
  readonly logger?: DatabaseLogger | undefined;
  /** Default tenant scope for ports whose signatures do not carry a tenant id. */
  readonly tenantId?: string | undefined;
  /** Optional client-portal scope; passed through to the FORCEd RLS client policy. */
  readonly clientId?: string | undefined;
}

export interface ResolvedFinanceOptions {
  readonly client: PgClient;
  readonly executor: PgExecutor | null;
  readonly clock: Clock;
  readonly idGenerator: IdGenerator;
  readonly logger: DatabaseLogger | undefined;
  readonly tenantId: string | null;
  readonly clientId: string | null;
}

export interface TenantScope {
  readonly tenantId: string;
  readonly clientId?: string | null | undefined;
}

export type ScopeMode = "write" | "read";

function requireClient(client: unknown): PgClient {
  if (
    client === null ||
    typeof client !== "object" ||
    typeof (client as PgClient).connect !== "function"
  ) {
    invalidFinanceInput("client", "must be an M-002 PgClient with connect().");
  }
  return client as PgClient;
}

function requireExecutor(executor: unknown): PgExecutor {
  if (
    executor === null ||
    typeof executor !== "object" ||
    typeof (executor as PgExecutor).query !== "function"
  ) {
    invalidFinanceInput("executor", "must be an M-002 PgExecutor with query().");
  }
  return executor as PgExecutor;
}

export function resolveFinanceOptions(
  options: FinanceRepositoryOptions,
): ResolvedFinanceOptions {
  if (options === null || typeof options !== "object") {
    invalidFinanceInput("options", "must be an object.");
  }
  const client = requireClient(options.client);
  const executor =
    options.executor === undefined ? null : requireExecutor(options.executor);
  const clock = options.clock ?? SYSTEM_CLOCK;
  if (typeof clock.now !== "function") {
    invalidFinanceInput("clock", "must provide a now() function.");
  }
  const idGenerator =
    options.idGenerator ?? (() => crypto.randomUUID());
  if (typeof idGenerator !== "function") {
    invalidFinanceInput("idGenerator", "must be a function returning a string id.");
  }
  const tenantId =
    options.tenantId === undefined ? null : requireTenantId(options.tenantId, "tenantId");
  const clientId =
    options.clientId === undefined ? null : requireClientId(options.clientId, "clientId");
  return Object.freeze({
    client,
    executor,
    clock: Object.freeze({ now: clock.now.bind(clock) }),
    idGenerator,
    logger: options.logger,
    tenantId,
    clientId,
  });
}

export function requireTenantId(value: unknown, field: string): string {
  if (typeof value !== "string" || !UUID_PATTERN.test(value)) {
    invalidFinanceInput(field, "must be a canonical UUID.");
  }
  return value;
}

export function requireClientId(value: unknown, field: string): string {
  if (typeof value !== "string" || !UUID_PATTERN.test(value)) {
    invalidFinanceInput(field, "must be a canonical UUID.");
  }
  return value;
}

export function requireRecordId(value: unknown, field: string): string {
  if (typeof value !== "string" || value.length === 0 || value.length > 200) {
    invalidFinanceInput(field, "must be a non-empty bounded id string.");
  }
  return value;
}

/** Applies the RLS scope with parameters only; `true` makes set_config transaction-local. */
export async function applyTenantScope(
  executor: PgExecutor,
  scope: TenantScope,
): Promise<void> {
  await executor.query("SELECT set_config('app.tenant_id', $1, true)", [
    scope.tenantId,
  ]);
  if (scope.clientId !== null && scope.clientId !== undefined) {
    await executor.query("SELECT set_config('app.client_id', $1, true)", [
      scope.clientId,
    ]);
  }
}

/**
 * Executes one adapter operation.
 *
 * - With an injected executor the statements run in the caller transaction; this helper never
 *   commits or rolls back, so outbox/notification writes commit with the business write.
 * - Without an executor a short owned transaction is opened (read-only for projections), scoped,
 *   committed/rolled back and always closed.
 */
export async function runInScope<TResult>(
  options: ResolvedFinanceOptions,
  scope: TenantScope,
  mode: ScopeMode,
  operation: (executor: PgExecutor) => Promise<TResult>,
): Promise<TResult> {
  if (options.executor !== null) {
    await applyTenantScope(options.executor, scope);
    return operation(options.executor);
  }

  let connection: PgConnection | undefined;
  let transaction: PgTransaction | undefined;
  let committed = false;
  try {
    connection = await options.client.connect();
    transaction = await connection.begin();
    if (mode === "read") {
      await transaction.query("SET TRANSACTION READ ONLY");
    }
    await applyTenantScope(transaction, scope);
    const result = await operation(transaction);
    await transaction.commit();
    committed = true;
    logFinanceMarker(
      options.logger,
      POSTGRES_FINANCE_LOG_MARKERS.tenantScope,
      mode === "read" ? "scoped read transaction committed" : "scoped write transaction committed",
    );
    return result;
  } catch (error) {
    if (!committed && transaction !== undefined) {
      try {
        await transaction.rollback();
      } catch {
        // A rollback failure must not replace the original typed failure.
      }
    }
    throw error;
  } finally {
    if (connection !== undefined) {
      try {
        await connection.close();
      } catch {
        // Connection release failures never change a committed result.
      }
    }
  }
}

export function resolveScope(
  options: ResolvedFinanceOptions,
  tenantId?: string | null,
  clientId?: string | null,
): TenantScope {
  const resolvedTenant = tenantId ?? options.tenantId;
  if (resolvedTenant === null || resolvedTenant === undefined) {
    invalidFinanceInput("tenantId", "is required for this repository operation.");
  }
  const resolvedClient = clientId ?? options.clientId;
  return {
    tenantId: requireTenantId(resolvedTenant, "tenantId"),
    clientId:
      resolvedClient === null || resolvedClient === undefined
        ? null
        : requireClientId(resolvedClient, "clientId"),
  };
}
