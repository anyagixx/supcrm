// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Bind the M-013 contract and effective-dated rate repositories, plus SQL effective-rate resolution, to PostgreSQL.
// SCOPE: Contracts, client hour rates, employee rates, partner rates and cloud prices with exact decimals, tenant scoping,
//        optimistic versioning and latest-row-not-later-than-business-date resolution. Pricing semantics stay in M-013.
// DEPENDS: M-002 PgClient/PgExecutor/Decimal helpers; M-013 repository ports, aggregates and resolution result shapes.
// LINKS: docs/modules/M-061.xml; docs/modules/M-013.xml; docs/verification/V-M-061.xml
// END_MODULE_CONTRACT

// START_MODULE_MAP
// createContractRateRepositories -> ContractRepository, three rate repositories, cloud price repository and resolvers
// mapContract/mapClientHourRate/mapEmployeeRate/mapPartnerRate/mapCloudPrice -> exact row mapping
// assertRepresentableContract/assertRepresentableEmployeeRate -> typed rejection of fields the M-060 tables cannot store
// resolveClientHourRate/resolveEmployeeRate/resolvePartnerRate/resolveCloudPrice -> ORDER BY effective_date DESC, ...
// END_MODULE_MAP

// START_CHANGE_SUMMARY
// - Adapt M-013 to contracts/client_hour_rates/employee_rates/partner_rates/cloud_prices without changing the ports.
// - M-060 stores a reduced contract model. Representable columns map 1:1 (name<->description, contract_type, number,
//   client_id, organization_id, validity dates<->starts_at/ends_at at UTC midnight, source_uuid and sourceCode<->source_ref).
//   The table has no subscription hours, manager percentage, bill-manager flag or signer column, so reads surface the
//   M-013 defaults (0.00/0.00/false/null) and writes carrying any other value fail with POSTGRESCORE_INVALID_INPUT
//   instead of silently losing financial data. This is a reported schema-gap deferral, not a semantic change.
// - Client hour rates keep the exact hour rate; the table has no cloud-cost columns, so non-null cloud costs are
//   rejected on write and surfaced as null on read; cloud costs live in cloud_prices and are resolved separately.
// - Employee rates keep executorRate in the single rate column; other resources must be zero (explicit typed rejection)
//   and partner rates resolve partner_name from the owning counterparty at insert time.
// - Rate resolution mirrors M-013 ordering: latest effective_date <= business date, then version, createdAt and id.
// - Money is always formatted from Decimal and parsed from numeric text; JS floats never participate.
// END_CHANGE_SUMMARY

import { CONTRACT_TYPES } from "../../../../domain/src/contracts/index";
import type {
  ClientHourRate,
  ClientHourRateRepository,
  CloudPriceResolution,
  CloudPriceView,
  Contract,
  ContractRepository,
  ContractsRatesRepositories,
  EmployeeRate,
  EmployeeRateRepository,
  PartnerRate,
  PartnerRateRepository,
  RateResolution,
} from "../../../../domain/src/contracts/index";
import { compareDecimal, formatDecimal, parseDecimal } from "../../foundation/index";
import type { Decimal, PgExecutor, PgRow } from "../../foundation/index";
import { PostgresCoreInputError } from "./errors";
import {
  type CoreConnection,
  type CoreRepositoryOptions,
  applyVersionedUpdate,
  assertUuid,
  isUuid,
  optionalBoundedString,
  queryScoped,
  requireBoundedString,
  resolveCoreOptions,
  runScoped,
  tenantMatches,
  toBigInt,
  toBoolean,
  toDateOnly,
  toDecimal,
  toNullableTimestamp,
  toTimestamp,
} from "./scope";

const CONTRACT_TYPE_SET: ReadonlySet<string> = new Set(CONTRACT_TYPES);
const ZERO = parseDecimal("0.00");
const DEFAULT_STATUS = "active";
const DEFAULT_CURRENCY = "RUB";

const CONTRACT_COLUMNS = Object.freeze([
  "client_id",
  "organization_id",
  "contract_type",
  "number",
  "name",
  "starts_at",
  "ends_at",
  "source_uuid",
  "source_ref",
  "is_deleted",
  "deleted_at",
  "deleted_by",
] as const);

const CLIENT_HOUR_RATE_COLUMNS = Object.freeze(["rate", "comment"] as const);
const EMPLOYEE_RATE_COLUMNS = Object.freeze(["rate", "comment"] as const);
const PARTNER_RATE_COLUMNS = Object.freeze(["partner_id", "rate"] as const);
const CONTRACT_SELECT = `SELECT id, tenant_id, version, created_at, updated_at, source_uuid, source_ref,
         human_number, is_deleted, deleted_at, deleted_by, client_id, organization_id,
         contract_type, number, name, signed_on, starts_at, ends_at, status, currency, rate, comment
    FROM contracts`;

const CLIENT_HOUR_RATE_SELECT = `SELECT r.id, r.tenant_id, r.version, r.created_at, r.updated_at,
         r.contract_id, c.client_id, r.effective_date, r.rate, r.comment
    FROM client_hour_rates r
    JOIN contracts c ON c.id = r.contract_id AND c.tenant_id = r.tenant_id`;

const EMPLOYEE_RATE_SELECT = `SELECT id, tenant_id, version, created_at, updated_at, employee_id,
         effective_date, rate, comment
    FROM employee_rates`;

const PARTNER_RATE_SELECT = `SELECT id, tenant_id, version, created_at, updated_at, partner_id,
         partner_name, effective_date, rate, comment
    FROM partner_rates`;

const CLOUD_PRICE_SELECT = `SELECT id, tenant_id, version, created_at, updated_at, client_id,
         effective_date, currency, cloud_user_cost, cloud_within_limit_cost, cloud_over_limit_cost
    FROM cloud_prices`;

function requireContractType(value: unknown): (typeof CONTRACT_TYPES)[number] {
  if (typeof value !== "string" || !CONTRACT_TYPE_SET.has(value)) {
    throw new PostgresCoreInputError("The contract type is invalid.", { field: "contract_type" });
  }
  return value as (typeof CONTRACT_TYPES)[number];
}

function requireDate(value: unknown, field: string): string {
  return toDateOnly(value, field);
}

function dateToInstant(value: string, field: string): string {
  return `${requireDate(value, field)}T00:00:00.000Z`;
}

function instantToDate(value: unknown, field: string): string {
  const timestamp = toNullableTimestamp(value, field);
  return timestamp === null ? "0001-01-01" : timestamp.slice(0, 10);
}

function assertRepresentableContract(record: Contract): void {
  if (record.billManagerHours) {
    throw new PostgresCoreInputError(
      "billManagerHours cannot be persisted by the current persistence schema.",
      { entity: "contract", field: "billManagerHours" },
    );
  }
  if (compareDecimal(record.managerPercentage, ZERO) !== 0) {
    throw new PostgresCoreInputError(
      "managerPercentage cannot be persisted by the current persistence schema.",
      { entity: "contract", field: "managerPercentage" },
    );
  }
  if (compareDecimal(record.subscriptionHours, ZERO) !== 0) {
    throw new PostgresCoreInputError(
      "subscriptionHours cannot be persisted by the current persistence schema.",
      { entity: "contract", field: "subscriptionHours" },
    );
  }
  if (record.signerRef !== null) {
    throw new PostgresCoreInputError(
      "signerRef cannot be persisted by the current persistence schema.",
      { entity: "contract", field: "signerRef" },
    );
  }
}

function assertRepresentableClientRate(record: ClientHourRate): void {
  if (
    record.cloudUserCost !== null ||
    record.cloudWithinLimitCost !== null ||
    record.cloudOverLimitCost !== null
  ) {
    throw new PostgresCoreInputError(
      "Client hour cloud costs cannot be persisted by the current persistence schema; use the cloud price adapter.",
      { entity: "clientHourRate", field: "cloudUserCost" },
    );
  }
}

function assertRepresentableEmployeeRate(record: EmployeeRate): void {
  const resources: readonly (readonly [string, Decimal])[] = [
    ["responsibleRate", record.responsibleRate],
    ["traineeRate", record.traineeRate],
    ["fixedPay", record.fixedPay],
    ["rfcRate", record.rfcRate],
  ];
  for (const [field, value] of resources) {
    if (compareDecimal(value, ZERO) !== 0) {
      throw new PostgresCoreInputError(
        "This employee-rate resource cannot be persisted by the current persistence schema.",
        { entity: "employeeRate", field },
      );
    }
  }
}

function mapContract(row: PgRow): Contract {
  return Object.freeze({
    id: assertUuid(row.id, "id"),
    tenantId: assertUuid(row.tenant_id, "tenant_id"),
    version: toBigInt(row.version, "version"),
    counterpartyId: assertUuid(row.client_id, "client_id"),
    description: requireBoundedString(row.name, "name", 256),
    number: requireBoundedString(row.number, "number", 50),
    type: requireContractType(row.contract_type),
    validityStart: instantToDate(row.starts_at, "starts_at"),
    validityEnd: instantToDate(row.ends_at, "ends_at"),
    billManagerHours: false,
    managerPercentage: ZERO,
    subscriptionHours: ZERO,
    signerRef: null,
    organizationRef: isUuid(row.organization_id) ? row.organization_id : null,
    sourceCode: optionalBoundedString(row.source_ref, "source_ref", 64),
    sourceUuid: optionalBoundedString(row.source_uuid, "source_uuid", 64),
    isDeleted: toBoolean(row.is_deleted, "is_deleted"),
    deletedAt: toNullableTimestamp(row.deleted_at, "deleted_at"),
    deletedBy: optionalBoundedString(row.deleted_by, "deleted_by", 64),
    createdAt: toTimestamp(row.created_at, "created_at"),
    updatedAt: toTimestamp(row.updated_at, "updated_at"),
  });
}

function mapClientHourRate(row: PgRow): ClientHourRate {
  return Object.freeze({
    id: assertUuid(row.id, "id"),
    tenantId: assertUuid(row.tenant_id, "tenant_id"),
    version: toBigInt(row.version, "version"),
    contractId: assertUuid(row.contract_id, "contract_id"),
    clientId: assertUuid(row.client_id, "client_id"),
    effectiveDate: requireDate(row.effective_date, "effective_date"),
    hourRate: toDecimal(row.rate, "rate"),
    cloudUserCost: null,
    cloudWithinLimitCost: null,
    cloudOverLimitCost: null,
    comment: optionalBoundedString(row.comment, "comment", 250),
    createdAt: toTimestamp(row.created_at, "created_at"),
    updatedAt: toTimestamp(row.updated_at, "updated_at"),
  });
}

function mapEmployeeRate(row: PgRow): EmployeeRate {
  return Object.freeze({
    id: assertUuid(row.id, "id"),
    tenantId: assertUuid(row.tenant_id, "tenant_id"),
    version: toBigInt(row.version, "version"),
    employeeId: assertUuid(row.employee_id, "employee_id"),
    effectiveDate: requireDate(row.effective_date, "effective_date"),
    executorRate: toDecimal(row.rate, "rate"),
    responsibleRate: ZERO,
    traineeRate: ZERO,
    fixedPay: ZERO,
    rfcRate: ZERO,
    comment: optionalBoundedString(row.comment, "comment", 512),
    createdAt: toTimestamp(row.created_at, "created_at"),
    updatedAt: toTimestamp(row.updated_at, "updated_at"),
  });
}

function mapPartnerRate(row: PgRow): PartnerRate {
  return Object.freeze({
    id: assertUuid(row.id, "id"),
    tenantId: assertUuid(row.tenant_id, "tenant_id"),
    version: toBigInt(row.version, "version"),
    counterpartyId: assertUuid(row.partner_id, "partner_id"),
    effectiveDate: requireDate(row.effective_date, "effective_date"),
    rate: toDecimal(row.rate, "rate"),
    createdAt: toTimestamp(row.created_at, "created_at"),
    updatedAt: toTimestamp(row.updated_at, "updated_at"),
  });
}

export interface CloudPriceRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly version: bigint;
  readonly clientId: string;
  readonly effectiveDate: string;
  readonly currency: string;
  readonly userCost: Decimal;
  readonly withinLimitCost: Decimal;
  readonly overLimitCost: Decimal;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface CloudPriceRepository {
  readonly findById: (id: string) => Promise<CloudPriceRecord | null>;
  readonly findEffective: (
    clientId: string,
    businessDate: string,
  ) => Promise<CloudPriceRecord | null>;
  readonly listByClient: (clientId: string) => Promise<readonly CloudPriceRecord[]>;
  readonly upsert: (record: CloudPriceRecord) => Promise<void>;
}

function mapCloudPrice(row: PgRow): CloudPriceRecord {
  return Object.freeze({
    id: assertUuid(row.id, "id"),
    tenantId: assertUuid(row.tenant_id, "tenant_id"),
    version: toBigInt(row.version, "version"),
    clientId: assertUuid(row.client_id, "client_id"),
    effectiveDate: requireDate(row.effective_date, "effective_date"),
    currency: requireBoundedString(row.currency, "currency", 3),
    userCost: toDecimal(row.cloud_user_cost, "cloud_user_cost"),
    withinLimitCost: toDecimal(row.cloud_within_limit_cost, "cloud_within_limit_cost"),
    overLimitCost: toDecimal(row.cloud_over_limit_cost, "cloud_over_limit_cost"),
    createdAt: toTimestamp(row.created_at, "created_at"),
    updatedAt: toTimestamp(row.updated_at, "updated_at"),
  });
}

export interface BoundContractRateRepositories extends ContractsRatesRepositories {
  readonly cloudPrices: CloudPriceRepository;
  readonly resolve: {
    readonly clientHourRate: (
      clientId: string,
      businessDate: string,
    ) => Promise<RateResolution<"clientHour", ClientHourRate>>;
    readonly employeeRate: (
      employeeId: string,
      businessDate: string,
    ) => Promise<RateResolution<"employee", EmployeeRate>>;
    readonly partnerRate: (
      counterpartyId: string,
      businessDate: string,
    ) => Promise<RateResolution<"partner", PartnerRate>>;
    readonly cloudPrice: (
      clientId: string,
      businessDate: string,
    ) => Promise<CloudPriceResolution>;
  };
}

// START_BLOCK_CONTRACT_RATE_REPOSITORIES
export function createContractRateRepositories(
  connection: CoreConnection,
  options: CoreRepositoryOptions,
): BoundContractRateRepositories {
  const resolved = resolveCoreOptions(options);

  async function readContract(
    executor: PgExecutor,
    predicate: string,
    params: readonly unknown[],
    order = "",
  ): Promise<Contract | null> {
    const result = await queryScoped<PgRow>(
      executor,
      resolved,
      `${CONTRACT_SELECT} WHERE tenant_id = $1 AND ${predicate} ${order} LIMIT 1`,
      [resolved.scope.tenantId, ...params],
    );
    const row = result.rows[0];
    return row === undefined ? null : mapContract(row);
  }

  const contracts: ContractRepository = Object.freeze({
    findById: async (id: string): Promise<Contract | null> => {
      const contractId = assertUuid(id, "id");
      return runScoped(connection, resolved, "contract", (executor) =>
        readContract(executor, "id = $2", [contractId]),
      );
    },

    findBySourceCode: async (
      tenantId: string,
      sourceCode: string,
    ): Promise<Contract | null> => {
      if (!tenantMatches(resolved, tenantId)) {
        return null;
      }
      const code = requireBoundedString(sourceCode, "sourceCode", 64);
      return runScoped(connection, resolved, "contract", (executor) =>
        readContract(
          executor,
          "source_ref = $2 AND is_deleted = false",
          [code],
          "ORDER BY created_at, id",
        ),
      );
    },

    listByTenant: async (tenantId: string): Promise<readonly Contract[]> => {
      if (!tenantMatches(resolved, tenantId)) {
        return Object.freeze([]);
      }
      return runScoped(connection, resolved, "contract", async (executor) => {
        const result = await queryScoped<PgRow>(
          executor,
          resolved,
          `${CONTRACT_SELECT} WHERE tenant_id = $1 ORDER BY number, id`,
          [resolved.scope.tenantId],
        );
        return Object.freeze(result.rows.map(mapContract));
      });
    },

    listByCounterparty: async (counterpartyId: string): Promise<readonly Contract[]> => {
      const clientId = assertUuid(counterpartyId, "counterpartyId");
      return runScoped(connection, resolved, "contract", async (executor) => {
        const result = await queryScoped<PgRow>(
          executor,
          resolved,
          `${CONTRACT_SELECT} WHERE tenant_id = $1 AND client_id = $2 ORDER BY number, id`,
          [resolved.scope.tenantId, clientId],
        );
        return Object.freeze(result.rows.map(mapContract));
      });
    },

    insert: async (record: Contract): Promise<void> => {
      if (record === null || typeof record !== "object") {
        throw new PostgresCoreInputError("A contract record is required.", { field: "record" });
      }
      if (record.tenantId !== resolved.scope.tenantId) {
        throw new PostgresCoreInputError("The contract belongs to a different tenant.", {
          entity: "contract",
          field: "tenantId",
        });
      }
      assertRepresentableContract(record);
      await runScoped(connection, resolved, "contract", async (executor) => {
        await queryScoped(
          executor,
          resolved,
          `INSERT INTO contracts (
             id, tenant_id, version, created_at, updated_at, source_uuid, source_ref, human_number,
             is_deleted, deleted_at, deleted_by, client_id, organization_id, contract_type,
             number, name, signed_on, starts_at, ends_at, status, currency, rate, comment
           ) VALUES (
             $1, $2, $3, $4, $5, $6, $7, NULL,
             $8, $9, $10, $11, $12, $13,
             $14, $15, NULL, $16, $17, $18, $19, NULL, NULL
           )`,
          [
            assertUuid(record.id, "id"),
            resolved.scope.tenantId,
            toBigInt(record.version, "version").toString(),
            record.createdAt,
            record.updatedAt,
            record.sourceUuid,
            record.sourceCode,
            record.isDeleted,
            record.deletedAt,
            record.deletedBy,
            assertUuid(record.counterpartyId, "counterpartyId"),
            record.organizationRef,
            requireContractType(record.type),
            requireBoundedString(record.number, "number", 50),
            requireBoundedString(record.description, "description", 75),
            dateToInstant(record.validityStart, "validityStart"),
            dateToInstant(record.validityEnd, "validityEnd"),
            DEFAULT_STATUS,
            DEFAULT_CURRENCY,
          ],
        );
      });
    },

    save: async (record: Contract, expectedVersion: bigint): Promise<void> => {
      if (record === null || typeof record !== "object") {
        throw new PostgresCoreInputError("A contract record is required.", { field: "record" });
      }
      if (record.tenantId !== resolved.scope.tenantId) {
        throw new PostgresCoreInputError("The contract belongs to a different tenant.", {
          entity: "contract",
          field: "tenantId",
        });
      }
      assertRepresentableContract(record);
      await runScoped(connection, resolved, "contract", async (executor) => {
        await applyVersionedUpdate(executor, {
          table: "contracts",
          columns: CONTRACT_COLUMNS,
          options: resolved,
          id: record.id,
          expectedVersion: toBigInt(expectedVersion, "expectedVersion"),
          values: {
            client_id: record.counterpartyId,
            organization_id: record.organizationRef,
            contract_type: record.type,
            number: record.number,
            name: record.description,
            starts_at: dateToInstant(record.validityStart, "validityStart"),
            ends_at: dateToInstant(record.validityEnd, "validityEnd"),
            source_uuid: record.sourceUuid,
            source_ref: record.sourceCode,
            is_deleted: record.isDeleted,
            deleted_at: record.deletedAt,
            deleted_by: record.deletedBy,
          },
          entity: "contract",
          missing: "throw",
        });
      });
    },
  });

  const clientHourRates: ClientHourRateRepository = Object.freeze({
    findByNaturalKey: async (
      tenantId: string,
      contractId: string,
      effectiveDate: string,
    ): Promise<ClientHourRate | null> => {
      if (!tenantMatches(resolved, tenantId)) {
        return null;
      }
      const contract = assertUuid(contractId, "contractId");
      const date = requireDate(effectiveDate, "effectiveDate");
      return runScoped(connection, resolved, "clientHourRate", async (executor) => {
        const result = await queryScoped<PgRow>(
          executor,
          resolved,
          `${CLIENT_HOUR_RATE_SELECT}
            WHERE r.tenant_id = $1 AND r.contract_id = $2 AND r.effective_date = $3
            LIMIT 1`,
          [resolved.scope.tenantId, contract, date],
        );
        const row = result.rows[0];
        return row === undefined ? null : mapClientHourRate(row);
      });
    },

    listByClient: async (
      tenantId: string,
      clientId: string,
    ): Promise<readonly ClientHourRate[]> => {
      if (!tenantMatches(resolved, tenantId)) {
        return Object.freeze([]);
      }
      const client = assertUuid(clientId, "clientId");
      return runScoped(connection, resolved, "clientHourRate", async (executor) => {
        const result = await queryScoped<PgRow>(
          executor,
          resolved,
          `${CLIENT_HOUR_RATE_SELECT}
            WHERE r.tenant_id = $1 AND c.client_id = $2
            ORDER BY r.effective_date, r.contract_id, r.id`,
          [resolved.scope.tenantId, client],
        );
        return Object.freeze(result.rows.map(mapClientHourRate));
      });
    },

    listByContract: async (
      tenantId: string,
      contractId: string,
    ): Promise<readonly ClientHourRate[]> => {
      if (!tenantMatches(resolved, tenantId)) {
        return Object.freeze([]);
      }
      const contract = assertUuid(contractId, "contractId");
      return runScoped(connection, resolved, "clientHourRate", async (executor) => {
        const result = await queryScoped<PgRow>(
          executor,
          resolved,
          `${CLIENT_HOUR_RATE_SELECT}
            WHERE r.tenant_id = $1 AND r.contract_id = $2
            ORDER BY r.effective_date, r.id`,
          [resolved.scope.tenantId, contract],
        );
        return Object.freeze(result.rows.map(mapClientHourRate));
      });
    },

    insert: async (record: ClientHourRate): Promise<void> => {
      if (record === null || typeof record !== "object") {
        throw new PostgresCoreInputError("A client hour rate is required.", { field: "record" });
      }
      if (record.tenantId !== resolved.scope.tenantId) {
        throw new PostgresCoreInputError("The rate belongs to a different tenant.", {
          entity: "clientHourRate",
          field: "tenantId",
        });
      }
      assertRepresentableClientRate(record);
      await runScoped(connection, resolved, "clientHourRate", async (executor) => {
        await queryScoped(
          executor,
          resolved,
          `INSERT INTO client_hour_rates (
             id, tenant_id, version, created_at, updated_at, contract_id, effective_date,
             rate, currency, comment
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
          [
            assertUuid(record.id, "id"),
            resolved.scope.tenantId,
            toBigInt(record.version, "version").toString(),
            record.createdAt,
            record.updatedAt,
            assertUuid(record.contractId, "contractId"),
            requireDate(record.effectiveDate, "effectiveDate"),
            formatDecimal(record.hourRate),
            DEFAULT_CURRENCY,
            record.comment,
          ],
        );
      });
    },

    save: async (record: ClientHourRate, expectedVersion: bigint): Promise<void> => {
      if (record === null || typeof record !== "object") {
        throw new PostgresCoreInputError("A client hour rate is required.", { field: "record" });
      }
      if (record.tenantId !== resolved.scope.tenantId) {
        throw new PostgresCoreInputError("The rate belongs to a different tenant.", {
          entity: "clientHourRate",
          field: "tenantId",
        });
      }
      assertRepresentableClientRate(record);
      await runScoped(connection, resolved, "clientHourRate", async (executor) => {
        await applyVersionedUpdate(executor, {
          table: "client_hour_rates",
          columns: CLIENT_HOUR_RATE_COLUMNS,
          options: resolved,
          id: record.id,
          expectedVersion: toBigInt(expectedVersion, "expectedVersion"),
          values: {
            rate: formatDecimal(record.hourRate),
            comment: record.comment,
          },
          entity: "clientHourRate",
          missing: "throw",
        });
      });
    },
  });

  const employeeRates: EmployeeRateRepository = Object.freeze({
    findByNaturalKey: async (
      tenantId: string,
      employeeId: string,
      effectiveDate: string,
    ): Promise<EmployeeRate | null> => {
      if (!tenantMatches(resolved, tenantId)) {
        return null;
      }
      const employee = assertUuid(employeeId, "employeeId");
      const date = requireDate(effectiveDate, "effectiveDate");
      return runScoped(connection, resolved, "employeeRate", async (executor) => {
        const result = await queryScoped<PgRow>(
          executor,
          resolved,
          `${EMPLOYEE_RATE_SELECT}
            WHERE tenant_id = $1 AND employee_id = $2 AND effective_date = $3 LIMIT 1`,
          [resolved.scope.tenantId, employee, date],
        );
        const row = result.rows[0];
        return row === undefined ? null : mapEmployeeRate(row);
      });
    },

    listByEmployee: async (
      tenantId: string,
      employeeId: string,
    ): Promise<readonly EmployeeRate[]> => {
      if (!tenantMatches(resolved, tenantId)) {
        return Object.freeze([]);
      }
      const employee = assertUuid(employeeId, "employeeId");
      return runScoped(connection, resolved, "employeeRate", async (executor) => {
        const result = await queryScoped<PgRow>(
          executor,
          resolved,
          `${EMPLOYEE_RATE_SELECT}
            WHERE tenant_id = $1 AND employee_id = $2
            ORDER BY effective_date, id`,
          [resolved.scope.tenantId, employee],
        );
        return Object.freeze(result.rows.map(mapEmployeeRate));
      });
    },

    insert: async (record: EmployeeRate): Promise<void> => {
      if (record === null || typeof record !== "object") {
        throw new PostgresCoreInputError("An employee rate is required.", { field: "record" });
      }
      if (record.tenantId !== resolved.scope.tenantId) {
        throw new PostgresCoreInputError("The rate belongs to a different tenant.", {
          entity: "employeeRate",
          field: "tenantId",
        });
      }
      assertRepresentableEmployeeRate(record);
      await runScoped(connection, resolved, "employeeRate", async (executor) => {
        await queryScoped(
          executor,
          resolved,
          `INSERT INTO employee_rates (
             id, tenant_id, version, created_at, updated_at, employee_id, effective_date,
             rate, currency, comment
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
          [
            assertUuid(record.id, "id"),
            resolved.scope.tenantId,
            toBigInt(record.version, "version").toString(),
            record.createdAt,
            record.updatedAt,
            assertUuid(record.employeeId, "employeeId"),
            requireDate(record.effectiveDate, "effectiveDate"),
            formatDecimal(record.executorRate),
            DEFAULT_CURRENCY,
            record.comment,
          ],
        );
      });
    },

    save: async (record: EmployeeRate, expectedVersion: bigint): Promise<void> => {
      if (record === null || typeof record !== "object") {
        throw new PostgresCoreInputError("An employee rate is required.", { field: "record" });
      }
      if (record.tenantId !== resolved.scope.tenantId) {
        throw new PostgresCoreInputError("The rate belongs to a different tenant.", {
          entity: "employeeRate",
          field: "tenantId",
        });
      }
      assertRepresentableEmployeeRate(record);
      await runScoped(connection, resolved, "employeeRate", async (executor) => {
        await applyVersionedUpdate(executor, {
          table: "employee_rates",
          columns: EMPLOYEE_RATE_COLUMNS,
          options: resolved,
          id: record.id,
          expectedVersion: toBigInt(expectedVersion, "expectedVersion"),
          values: {
            rate: formatDecimal(record.executorRate),
            comment: record.comment,
          },
          entity: "employeeRate",
          missing: "throw",
        });
      });
    },
  });

  const partnerRates: PartnerRateRepository = Object.freeze({
    findByNaturalKey: async (
      tenantId: string,
      counterpartyId: string,
      effectiveDate: string,
    ): Promise<PartnerRate | null> => {
      if (!tenantMatches(resolved, tenantId)) {
        return null;
      }
      const partner = assertUuid(counterpartyId, "counterpartyId");
      const date = requireDate(effectiveDate, "effectiveDate");
      return runScoped(connection, resolved, "partnerRate", async (executor) => {
        const result = await queryScoped<PgRow>(
          executor,
          resolved,
          `${PARTNER_RATE_SELECT}
            WHERE tenant_id = $1 AND partner_id = $2 AND effective_date = $3 LIMIT 1`,
          [resolved.scope.tenantId, partner, date],
        );
        const row = result.rows[0];
        return row === undefined ? null : mapPartnerRate(row);
      });
    },

    listByCounterparty: async (
      tenantId: string,
      counterpartyId: string,
    ): Promise<readonly PartnerRate[]> => {
      if (!tenantMatches(resolved, tenantId)) {
        return Object.freeze([]);
      }
      const partner = assertUuid(counterpartyId, "counterpartyId");
      return runScoped(connection, resolved, "partnerRate", async (executor) => {
        const result = await queryScoped<PgRow>(
          executor,
          resolved,
          `${PARTNER_RATE_SELECT}
            WHERE tenant_id = $1 AND partner_id = $2
            ORDER BY effective_date, id`,
          [resolved.scope.tenantId, partner],
        );
        return Object.freeze(result.rows.map(mapPartnerRate));
      });
    },

    insert: async (record: PartnerRate): Promise<void> => {
      if (record === null || typeof record !== "object") {
        throw new PostgresCoreInputError("A partner rate is required.", { field: "record" });
      }
      if (record.tenantId !== resolved.scope.tenantId) {
        throw new PostgresCoreInputError("The rate belongs to a different tenant.", {
          entity: "partnerRate",
          field: "tenantId",
        });
      }
      await runScoped(connection, resolved, "partnerRate", async (executor) => {
        const inserted = await queryScoped(
          executor,
          resolved,
          `INSERT INTO partner_rates (
             id, tenant_id, version, created_at, updated_at, partner_id, partner_name,
             effective_date, rate, currency, comment
           )
           SELECT $1, $2, $3, $4, $5, c.id, c.name, $6, $7, $8, NULL
             FROM counterparties c
            WHERE c.tenant_id = $2 AND c.id = $9 AND c.is_deleted = false`,
          [
            assertUuid(record.id, "id"),
            resolved.scope.tenantId,
            toBigInt(record.version, "version").toString(),
            record.createdAt,
            record.updatedAt,
            requireDate(record.effectiveDate, "effectiveDate"),
            formatDecimal(record.rate),
            DEFAULT_CURRENCY,
            assertUuid(record.counterpartyId, "counterpartyId"),
          ],
        );
        if (resultCount(inserted) === 0) {
          throw new PostgresCoreInputError("The partner counterparty does not exist.", {
            entity: "partnerRate",
            field: "counterpartyId",
          });
        }
      });
    },

    save: async (record: PartnerRate, expectedVersion: bigint): Promise<void> => {
      if (record === null || typeof record !== "object") {
        throw new PostgresCoreInputError("A partner rate is required.", { field: "record" });
      }
      if (record.tenantId !== resolved.scope.tenantId) {
        throw new PostgresCoreInputError("The rate belongs to a different tenant.", {
          entity: "partnerRate",
          field: "tenantId",
        });
      }
      await runScoped(connection, resolved, "partnerRate", async (executor) => {
        await applyVersionedUpdate(executor, {
          table: "partner_rates",
          columns: PARTNER_RATE_COLUMNS,
          options: resolved,
          id: record.id,
          expectedVersion: toBigInt(expectedVersion, "expectedVersion"),
          values: {
            partner_id: record.counterpartyId,
            rate: formatDecimal(record.rate),
          },
          entity: "partnerRate",
          missing: "throw",
        });
      });
    },
  });

  const cloudPrices: CloudPriceRepository = Object.freeze({
    findById: async (id: string): Promise<CloudPriceRecord | null> => {
      const recordId = assertUuid(id, "id");
      return runScoped(connection, resolved, "cloudPrice", async (executor) => {
        const result = await queryScoped<PgRow>(
          executor,
          resolved,
          `${CLOUD_PRICE_SELECT} WHERE tenant_id = $1 AND id = $2 LIMIT 1`,
          [resolved.scope.tenantId, recordId],
        );
        const row = result.rows[0];
        return row === undefined ? null : mapCloudPrice(row);
      });
    },

    findEffective: async (
      clientId: string,
      businessDate: string,
    ): Promise<CloudPriceRecord | null> => {
      const client = assertUuid(clientId, "clientId");
      const date = requireDate(businessDate, "businessDate");
      return runScoped(connection, resolved, "cloudPrice", async (executor) => {
        const result = await queryScoped<PgRow>(
          executor,
          resolved,
          `${CLOUD_PRICE_SELECT}
            WHERE tenant_id = $1 AND client_id = $2 AND effective_date <= $3
            ORDER BY effective_date DESC, version DESC, created_at DESC, id ASC
            LIMIT 1`,
          [resolved.scope.tenantId, client, date],
        );
        const row = result.rows[0];
        return row === undefined ? null : mapCloudPrice(row);
      });
    },

    listByClient: async (clientId: string): Promise<readonly CloudPriceRecord[]> => {
      const client = assertUuid(clientId, "clientId");
      return runScoped(connection, resolved, "cloudPrice", async (executor) => {
        const result = await queryScoped<PgRow>(
          executor,
          resolved,
          `${CLOUD_PRICE_SELECT}
            WHERE tenant_id = $1 AND client_id = $2 ORDER BY effective_date, id`,
          [resolved.scope.tenantId, client],
        );
        return Object.freeze(result.rows.map(mapCloudPrice));
      });
    },

    upsert: async (record: CloudPriceRecord): Promise<void> => {
      if (record === null || typeof record !== "object") {
        throw new PostgresCoreInputError("A cloud price is required.", { field: "record" });
      }
      if (record.tenantId !== resolved.scope.tenantId) {
        throw new PostgresCoreInputError("The price belongs to a different tenant.", {
          entity: "cloudPrice",
          field: "tenantId",
        });
      }
      await runScoped(connection, resolved, "cloudPrice", async (executor) => {
        await queryScoped(
          executor,
          resolved,
          `INSERT INTO cloud_prices (
             id, tenant_id, version, created_at, updated_at, client_id, effective_date,
             currency, cloud_user_cost, cloud_within_limit_cost, cloud_over_limit_cost
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
           ON CONFLICT (tenant_id, client_id, effective_date)
           DO UPDATE SET currency = EXCLUDED.currency,
                         cloud_user_cost = EXCLUDED.cloud_user_cost,
                         cloud_within_limit_cost = EXCLUDED.cloud_within_limit_cost,
                         cloud_over_limit_cost = EXCLUDED.cloud_over_limit_cost,
                         version = cloud_prices.version + 1,
                         updated_at = EXCLUDED.updated_at`,
          [
            assertUuid(record.id, "id"),
            resolved.scope.tenantId,
            toBigInt(record.version, "version").toString(),
            record.createdAt,
            record.updatedAt,
            assertUuid(record.clientId, "clientId"),
            requireDate(record.effectiveDate, "effectiveDate"),
            requireBoundedString(record.currency, "currency", 3),
            formatDecimal(record.userCost),
            formatDecimal(record.withinLimitCost),
            formatDecimal(record.overLimitCost),
          ],
        );
      });
    },
  });

  const resolveClientHourRate = async (
    clientId: string,
    businessDate: string,
  ): Promise<RateResolution<"clientHour", ClientHourRate>> => {
    const client = assertUuid(clientId, "clientId");
    const date = requireDate(businessDate, "businessDate");
    return runScoped(connection, resolved, "clientHourRate", async (executor) => {
      const result = await queryScoped<PgRow>(
        executor,
        resolved,
        `${CLIENT_HOUR_RATE_SELECT}
          WHERE r.tenant_id = $1 AND c.client_id = $2 AND r.effective_date <= $3
          ORDER BY r.effective_date DESC, r.version DESC, r.created_at DESC, r.id ASC
          LIMIT 1`,
        [resolved.scope.tenantId, client, date],
      );
      const row = result.rows[0];
      if (row === undefined) {
        return Object.freeze({
          found: false as const,
          kind: "clientHour" as const,
          businessDate: date,
          scopeId: client,
          reason: "NO_EFFECTIVE_RATE" as const,
        });
      }
      return Object.freeze({
        found: true as const,
        kind: "clientHour" as const,
        businessDate: date,
        rate: mapClientHourRate(row),
      });
    });
  };

  const resolveEmployeeRate = async (
    employeeId: string,
    businessDate: string,
  ): Promise<RateResolution<"employee", EmployeeRate>> => {
    const employee = assertUuid(employeeId, "employeeId");
    const date = requireDate(businessDate, "businessDate");
    return runScoped(connection, resolved, "employeeRate", async (executor) => {
      const result = await queryScoped<PgRow>(
        executor,
        resolved,
        `${EMPLOYEE_RATE_SELECT}
          WHERE tenant_id = $1 AND employee_id = $2 AND effective_date <= $3
          ORDER BY effective_date DESC, version DESC, created_at DESC, id ASC
          LIMIT 1`,
        [resolved.scope.tenantId, employee, date],
      );
      const row = result.rows[0];
      if (row === undefined) {
        return Object.freeze({
          found: false as const,
          kind: "employee" as const,
          businessDate: date,
          scopeId: employee,
          reason: "NO_EFFECTIVE_RATE" as const,
        });
      }
      return Object.freeze({
        found: true as const,
        kind: "employee" as const,
        businessDate: date,
        rate: mapEmployeeRate(row),
      });
    });
  };

  const resolvePartnerRate = async (
    counterpartyId: string,
    businessDate: string,
  ): Promise<RateResolution<"partner", PartnerRate>> => {
    const partner = assertUuid(counterpartyId, "counterpartyId");
    const date = requireDate(businessDate, "businessDate");
    return runScoped(connection, resolved, "partnerRate", async (executor) => {
      const result = await queryScoped<PgRow>(
        executor,
        resolved,
        `${PARTNER_RATE_SELECT}
          WHERE tenant_id = $1 AND partner_id = $2 AND effective_date <= $3
          ORDER BY effective_date DESC, version DESC, created_at DESC, id ASC
          LIMIT 1`,
        [resolved.scope.tenantId, partner, date],
      );
      const row = result.rows[0];
      if (row === undefined) {
        return Object.freeze({
          found: false as const,
          kind: "partner" as const,
          businessDate: date,
          scopeId: partner,
          reason: "NO_EFFECTIVE_RATE" as const,
        });
      }
      return Object.freeze({
        found: true as const,
        kind: "partner" as const,
        businessDate: date,
        rate: mapPartnerRate(row),
      });
    });
  };

  const resolveCloudPrice = async (
    clientId: string,
    businessDate: string,
  ): Promise<CloudPriceResolution> => {
    const client = assertUuid(clientId, "clientId");
    const date = requireDate(businessDate, "businessDate");
    return runScoped(connection, resolved, "cloudPrice", async (executor) => {
      const priceRows = await queryScoped<PgRow>(
        executor,
        resolved,
        `${CLOUD_PRICE_SELECT}
          WHERE tenant_id = $1 AND client_id = $2 AND effective_date <= $3
          ORDER BY effective_date DESC, version DESC, created_at DESC, id ASC
          LIMIT 1`,
        [resolved.scope.tenantId, client, date],
      );
      const priceRow = priceRows.rows[0];
      if (priceRow === undefined) {
        return Object.freeze({
          found: false as const,
          kind: "cloud" as const,
          businessDate: date,
          scopeId: client,
          reason: "NO_EFFECTIVE_RATE" as const,
        });
      }
      const rateRows = await queryScoped<PgRow>(
        executor,
        resolved,
        `${CLIENT_HOUR_RATE_SELECT}
          WHERE r.tenant_id = $1 AND c.client_id = $2 AND r.effective_date <= $3
          ORDER BY r.effective_date DESC, r.version DESC, r.created_at DESC, r.id ASC
          LIMIT 1`,
        [resolved.scope.tenantId, client, date],
      );
      const rateRow = rateRows.rows[0];
      if (rateRow === undefined) {
        return Object.freeze({
          found: false as const,
          kind: "cloud" as const,
          businessDate: date,
          scopeId: client,
          reason: "NO_CLOUD_PRICE_ON_EFFECTIVE_RATE" as const,
        });
      }
      const price = mapCloudPrice(priceRow);
      const rate = mapClientHourRate(rateRow);
      const view: CloudPriceView = Object.freeze({
        clientId: client,
        contractId: rate.contractId,
        effectiveDate: price.effectiveDate,
        userCost: formatDecimal(price.userCost),
        withinLimitCost: formatDecimal(price.withinLimitCost),
        overLimitCost: formatDecimal(price.overLimitCost),
      });
      return Object.freeze({
        found: true as const,
        kind: "cloud" as const,
        businessDate: date,
        price: view,
      });
    });
  };

  return Object.freeze({
    contracts,
    clientHourRates,
    employeeRates,
    partnerRates,
    cloudPrices,
    resolve: Object.freeze({
      clientHourRate: resolveClientHourRate,
      employeeRate: resolveEmployeeRate,
      partnerRate: resolvePartnerRate,
      cloudPrice: resolveCloudPrice,
    }),
  });
}
// END_BLOCK_CONTRACT_RATE_REPOSITORIES

function resultCount(result: { readonly rows: readonly unknown[]; readonly rowCount: number | null }): number {
  return result.rowCount ?? result.rows.length;
}
