// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Compose the PostgreSQL core adapters for M-003, M-010, M-011, M-012, M-013 and M-014 behind their existing ports.
// SCOPE: Repository factories, tenant-scoped unit-of-work managers, scope/error/marker exports and shared options.
//        No HTTP, migration, connection-pool or environment code; no domain business rule is duplicated here.
// DEPENDS: M-002 PgClient/PgExecutor/Clock/IdGenerator/DatabaseLogger and exact values; M-060 physical schema;
//          M-003/M-010/M-011/M-012/M-013/M-014 port interfaces (imported, never modified).
// LINKS: docs/modules/M-061.xml; docs/verification/V-M-061.xml
// END_MODULE_CONTRACT

// START_MODULE_MAP
// createIdentityRepositories -> M-003 IdentityRepository (users, grants, sessions, resources)
// createDirectoryRepositories -> M-010 clients, M-011 workforce, M-012 infrastructure, M-014 reference + lookups
// createContractRateRepositories -> M-013 contracts, client/employee/partner rates, cloud prices, effective resolution
// createCoreRepositories -> CoreRepositories aggregate for composition roots
// createClientDirectoryTransactionManager/createWorkforceTransactionManager/createContractsTransactionManager
//   -> BEGIN/SET LOCAL/COMMIT unit-of-work managers built on the injected PgClient; the workforce read entry point
//      opens a READ ONLY transaction
// POSTGRES_CORE_LOG_MARKERS -> [PostgresRepositoriesCore][IdentityRepositories][BLOCK_APPLY_VERSIONED_UPDATE] and
//                              [PostgresRepositoriesCore][DirectoryRepositories][BLOCK_SCOPE_QUERY]
// PostgresCoreError -> POSTGRESCORE_INVALID_INPUT/_POLICY_VIOLATION/_NOT_FOUND/_VERSION_CONFLICT
// END_MODULE_MAP

// START_CHANGE_SUMMARY
// - Add tenant-scoped PostgreSQL adapters for the six core port groups without changing any port interface.
// - Every statement runs through the M-002 executor abstraction; repositories accept a transaction-bound executor or
//   acquire one transaction from the injected PgClient, bind app.tenant_id/app.client_id and never touch a driver,
//   connection URL or environment variable.
// - Optimistic versioning uses direct parameterised UPDATE statements plus a tenant-scoped probe that distinguishes
//   NOT_FOUND from VERSION_CONFLICT. Exact decimals, bigint minutes, date-only values, timestamptz and uuid ids are
//   mapped explicitly; JS floating point is rejected.
// - Effective-dated rate resolution orders by effective_date DESC, version DESC, created_at DESC, id ASC and never
//   falls back to today or to a later row.
// - Logs are marker-only (no identifiers, values, SQL or driver text). The required V-M-061 markers are emitted by
//   the versioned-update and directory scope-query blocks.
// - Documented schema-gap deferrals: contract subscription hours/manager percentage/bill-manager flag/signer,
//   employee-rate resources other than the executor rate, client-hour cloud costs, employee telegram/skype,
//   organization contact country/region/city, counterparty owner (M-060 owner_id is an employees FK), predefined
//   value id/name columns and service/cloud/mailbox source keys. Unrepresentable financial values fail with a typed
//   error instead of being silently dropped.
// END_CHANGE_SUMMARY

import type {
  ClientDirectoryRepositories,
  ClientDirectoryTransaction,
  ClientDirectoryTransactionManager,
  ExternalUserReferencePort,
} from "../../clients/index";
import type {
  ContractsTransaction,
  ContractsTransactionManager,
} from "../../../../domain/src/contracts/index";
import type { IdentityRepository } from "../../../../domain/src/identity/index";
import type { DirectoryLookupPort, InfrastructureRepository } from "../../../../domain/src/infrastructure/index";
import type {
  WorkforceRepositories,
  WorkforceTransaction,
  WorkforceTransactionManager,
} from "../../../../domain/src/workforce/index";
import type { PgClient, PgExecutor } from "../../foundation/index";
import {
  POSTGRES_CORE_LOG_MARKERS as SCOPE_LOG_MARKERS,
  type CoreConnection,
  type CoreRepositoryOptions,
  openScopedTransaction,
  resolveCoreOptions,
} from "./scope";
import {
  createClientDirectoryRepositories,
  createExternalUserReferencePort,
} from "./clients";
import {
  type BoundContractRateRepositories,
  createContractRateRepositories,
} from "./contracts";
import { createIdentityRepositories } from "./identity";
import {
  createInfrastructureLookups,
  createInfrastructureRepository,
} from "./infrastructure";
import {
  createCanonicalReferenceReader,
  createReferenceRepositories,
  type CanonicalReferenceReader,
  type ReferenceRepositories,
} from "./reference";
import {
  createWorkforceRepositories,
  type BoundWorkforceRepositories,
} from "./workforce";

/** Stable markers required by V-M-061; the literals are part of the verification contract. */
export const POSTGRES_CORE_LOG_MARKERS = Object.freeze({
  ...SCOPE_LOG_MARKERS,
  identityApplyVersionedUpdate:
    "[PostgresRepositoriesCore][IdentityRepositories][BLOCK_APPLY_VERSIONED_UPDATE]",
  directoryScopeQuery:
    "[PostgresRepositoriesCore][DirectoryRepositories][BLOCK_SCOPE_QUERY]",
});

/** Currency written to the M-060 non-null currency columns while M-013 keeps no currency field. */
export const POSTGRES_CORE_DEFAULT_CURRENCY = "RUB";

export interface CoreRepositories {
  readonly identity: IdentityRepository;
  readonly clients: ClientDirectoryRepositories;
  readonly workforce: BoundWorkforceRepositories;
  readonly infrastructure: InfrastructureRepository;
  readonly reference: ReferenceRepositories;
  readonly contracts: BoundContractRateRepositories;
  readonly lookups: DirectoryLookupPort;
}

export interface DirectoryRepositories {
  readonly clients: ClientDirectoryRepositories;
  readonly workforce: BoundWorkforceRepositories;
  readonly infrastructure: InfrastructureRepository;
  readonly reference: ReferenceRepositories;
  readonly lookups: DirectoryLookupPort;
  readonly externalUsers: ExternalUserReferencePort;
  readonly canonicalReference: CanonicalReferenceReader;
}

// START_BLOCK_CREATE_CORE_REPOSITORIES
export function createDirectoryRepositories(
  connection: CoreConnection,
  options: CoreRepositoryOptions,
): DirectoryRepositories {
  return Object.freeze({
    clients: createClientDirectoryRepositories(connection, options),
    workforce: createWorkforceRepositories(connection, options),
    infrastructure: createInfrastructureRepository(connection, options),
    reference: createReferenceRepositories(connection, options),
    lookups: createInfrastructureLookups(connection, options),
    externalUsers: createExternalUserReferencePort(connection, options),
    canonicalReference: createCanonicalReferenceReader(connection, options),
  });
}

export function createCoreRepositories(
  connection: CoreConnection,
  options: CoreRepositoryOptions,
): CoreRepositories {
  const directory = createDirectoryRepositories(connection, options);
  return Object.freeze({
    identity: createIdentityRepositories(connection, options),
    clients: directory.clients,
    workforce: directory.workforce,
    infrastructure: directory.infrastructure,
    reference: directory.reference,
    contracts: createContractRateRepositories(connection, options),
    lookups: directory.lookups,
  });
}
// END_BLOCK_CREATE_CORE_REPOSITORIES

async function runUnitOfWork<TResult>(
  client: PgClient,
  options: CoreRepositoryOptions,
  entity: string,
  operation: (executor: PgExecutor) => Promise<TResult>,
): Promise<TResult> {
  const resolved = resolveCoreOptions(options);
  const opened = await openScopedTransaction(client, resolved, entity);
  try {
    const result = await operation(opened.transaction);
    await opened.commit();
    return result;
  } catch (error) {
    try {
      await opened.rollback();
    } catch {
      // Preserve the original failure; the rollback outcome is already logged.
    }
    throw error;
  }
}

async function runReadUnitOfWork<TResult>(
  client: PgClient,
  options: CoreRepositoryOptions,
  entity: string,
  operation: (executor: PgExecutor) => Promise<TResult>,
): Promise<TResult> {
  const resolved = resolveCoreOptions(options);
  const opened = await openScopedTransaction(client, resolved, entity, { readOnly: true });
  try {
    const result = await operation(opened.transaction);
    await opened.commit();
    return result;
  } catch (error) {
    try {
      await opened.rollback();
    } catch {
      // Preserve the original failure; the rollback outcome is already logged.
    }
    throw error;
  }
}

// START_BLOCK_UNIT_OF_WORK_MANAGERS
export function createClientDirectoryTransactionManager(
  client: PgClient,
  options: CoreRepositoryOptions,
): ClientDirectoryTransactionManager {
  const resolved = resolveCoreOptions(options);
  return Object.freeze({
    run: async <TResult>(
      operation: (transaction: ClientDirectoryTransaction) => Promise<TResult>,
    ): Promise<TResult> => {
      if (typeof operation !== "function") {
        throw new TypeError("A client-directory transaction operation is required.");
      }
      return runUnitOfWork(client, options, "clientDirectory", async (executor) => {
        const transaction: ClientDirectoryTransaction = {
          ...createClientDirectoryRepositories(executor, options),
          id: resolved.ids(),
        };
        return operation(transaction);
      });
    },
  });
}

export function createWorkforceTransactionManager(
  client: PgClient,
  options: CoreRepositoryOptions,
): WorkforceTransactionManager {
  const resolved = resolveCoreOptions(options);
  return Object.freeze({
    run: async <TResult>(
      operation: (transaction: WorkforceTransaction) => Promise<TResult>,
    ): Promise<TResult> => {
      if (typeof operation !== "function") {
        throw new TypeError("A workforce transaction operation is required.");
      }
      return runUnitOfWork(client, options, "workforce", async (executor) => {
        const transaction: WorkforceTransaction = {
          ...createWorkforceRepositories(executor, options),
          id: resolved.ids(),
        };
        return operation(transaction);
      });
    },
    read: async <TResult>(
      operation: (repositories: WorkforceRepositories) => Promise<TResult>,
    ): Promise<TResult> => {
      if (typeof operation !== "function") {
        throw new TypeError("A workforce read operation is required.");
      }
      return runReadUnitOfWork(client, options, "workforce", (executor) =>
        operation(createWorkforceRepositories(executor, options)),
      );
    },
  });
}

export function createContractsTransactionManager(
  client: PgClient,
  options: CoreRepositoryOptions,
): ContractsTransactionManager {
  const resolved = resolveCoreOptions(options);
  return Object.freeze({
    run: async <TResult>(
      operation: (transaction: ContractsTransaction) => Promise<TResult>,
    ): Promise<TResult> => {
      if (typeof operation !== "function") {
        throw new TypeError("A contracts transaction operation is required.");
      }
      return runUnitOfWork(client, options, "contracts", async (executor) => {
        const transaction: ContractsTransaction = {
          ...createContractRateRepositories(executor, options),
          id: resolved.ids(),
        };
        return operation(transaction);
      });
    },
  });
}
// END_BLOCK_UNIT_OF_WORK_MANAGERS

export {
  createClientDirectoryRepositories,
  createExternalUserReferencePort,
} from "./clients";
export {
  createContractRateRepositories,
  type BoundContractRateRepositories,
  type CloudPriceRecord,
  type CloudPriceRepository,
} from "./contracts";
export {
  PostgresCoreError,
  PostgresCoreInputError,
  PostgresCoreNotFoundError,
  PostgresCorePolicyError,
  PostgresCoreVersionConflictError,
  POSTGRES_CORE_ERROR_CODES,
  isPostgresCoreError,
} from "./errors";
export type { PostgresCoreErrorCode, PostgresCoreErrorOptions } from "./errors";
export { createIdentityRepositories } from "./identity";
export {
  createInfrastructureLookups,
  createInfrastructureRepository,
} from "./infrastructure";
export {
  createCanonicalReferenceReader,
  createReferenceRepositories,
  predefinedOwnerId,
  type CanonicalCodeIdentifier,
  type CanonicalEnumIdentifier,
  type CanonicalEnumValueIdentifier,
  type CanonicalReferenceReader,
  type ReferenceRepositories,
} from "./reference";
export {
  type CoreConnection,
  type CoreRepositoryOptions,
  type CoreScope,
  type ResolvedCoreOptions,
  type ResourceEmployerResolver,
  type VersionedUpdateOutcome,
  type VersionedUpdateSpec,
  applyVersionedUpdate,
  assertUuid,
  isUuid,
  openScopedTransaction,
  resolveCoreOptions,
  runScoped,
} from "./scope";
export {
  createWorkforceRepositories,
  type BoundWorkforceRepositories,
  type DepartmentRecord,
  type DepartmentRepository,
  type PositionRecord,
  type PositionRepository,
} from "./workforce";
