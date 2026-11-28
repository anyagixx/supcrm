// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Adapt the M-021 RFC aggregate, payment registration and append-only history to tenant-scoped PostgreSQL.
// SCOPE: RFC repository, work lines/executors children, payment-registration repository and history repository.
// DEPENDS: M-002 PgExecutor; M-060 rfcs/rfc_* /history_entries; M-021 ports.
// LINKS: docs/modules/M-021.xml; docs/modules/M-062.xml; docs/verification/V-M-062.xml
// END_MODULE_CONTRACT

import type { PgExecutor, PgRow } from "../../foundation/index";
import { formatDecimal } from "../../foundation/index";
import type {
  Rfc,
  RfcHistoryEntry,
  RfcHistoryRepository,
  RfcHistorySnapshot,
  RfcPaymentRegistration,
  RfcPaymentRegistrationRepository,
  RfcRepository,
  RfcStatus,
  RfcWriteOperation,
} from "../../../../domain/src/rfc/index";
import { appendHistoryRow, readHistoryRows } from "./history";
import {
  asBigIntValue,
  asBoolean,
  asDateOnly,
  asDecimal,
  asOptionalDateOnly,
  asOptionalText,
  asOptionalUtcTimestamp,
  asText,
  asUtcTimestamp,
  assertClientInScope,
  assertTenantInScope,
  buildInsert,
  buildVersionedUpdate,
  clientScopeClause,
  decimalText,
  decimalTextFromString,
  executeStatement,
  executeVersioned,
  openScope,
  queryRows,
  requireBoundedText,
  requireDateOnly,
  requireOptionalDateOnly,
  requireOptionalUuid,
  requireRecord,
  requireUuid,
  requireWholeMinutes,
  valuesOf,
  wholeMinutesText,
  type ResolvedDeliveryOptions,
} from "./sql";

export const RFC_COLUMNS = Object.freeze([
  "id", "tenant_id", "version", "created_at", "updated_at",
  "is_deleted", "deleted_at", "deleted_by",
  "client_id", "project_id", "basis_document_id", "system_id", "contract_id", "organization_id",
  "responsible_employee_id", "author_id", "initiator_id", "user_id",
  "status", "status_date", "type_rfc", "name", "description",
  "required_date", "planned_date", "initial_required_date",
  "comment", "client_comment", "description_for_luvr", "description_for_release",
  "payment_by_rfc", "budget_control_enabled", "client_approved", "is_internal", "use_for_site",
  "cause", "dependency", "bitrix_task_number", "bitrix_url", "source_url",
  "agreed_hours", "prepaid_hours", "execution_term_days",
  "additional_agreement_number", "additional_agreement_date", "billing_close_date",
  "source_uuid", "human_number",
] as const);

export const RFC_UPDATE_COLUMNS = Object.freeze(
  RFC_COLUMNS.filter((column) => column !== "id" && column !== "tenant_id" && column !== "created_at"),
);

export const INSERT_RFC_SQL = buildInsert("rfcs", RFC_COLUMNS);
export const UPDATE_RFC_SQL = buildVersionedUpdate("rfcs", RFC_UPDATE_COLUMNS);

function rfcValues(record: Rfc): Readonly<Record<string, unknown>> {
  return {
    id: requireUuid(record.id, "rfc.id"),
    tenant_id: requireUuid(record.tenantId, "rfc.tenantId"),
    version: record.version,
    created_at: record.createdAt,
    updated_at: record.updatedAt,
    is_deleted: record.isDeleted,
    deleted_at: record.deletedAt,
    deleted_by: requireOptionalUuid(record.deletedBy, "rfc.deletedBy"),
    client_id: requireUuid(record.clientId, "rfc.clientId"),
    project_id: requireOptionalUuid(record.projectId, "rfc.projectId"),
    basis_document_id: requireOptionalUuid(record.basisDocumentId, "rfc.basisDocumentId"),
    system_id: requireUuid(record.systemId, "rfc.systemId"),
    contract_id: requireOptionalUuid(record.contractId, "rfc.contractId"),
    organization_id: requireOptionalUuid(record.organizationId, "rfc.organizationId"),
    responsible_employee_id: requireOptionalUuid(record.responsibleEmployeeId, "rfc.responsibleEmployeeId"),
    author_id: requireOptionalUuid(record.authorId, "rfc.authorId"),
    initiator_id: requireOptionalUuid(record.initiatorId, "rfc.initiatorId"),
    user_id: requireOptionalUuid(record.userId, "rfc.userId"),
    status: requireBoundedText(record.status, "rfc.status", 64),
    status_date: requireDateOnly(record.statusDate, "rfc.statusDate"),
    type_rfc: record.typeRfc,
    name: requireBoundedText(record.name, "rfc.name", 300),
    description: record.description,
    required_date: requireOptionalDateOnly(record.requiredDate, "rfc.requiredDate"),
    planned_date: requireOptionalDateOnly(record.plannedDate, "rfc.plannedDate"),
    initial_required_date: requireOptionalDateOnly(record.initialRequiredDate, "rfc.initialRequiredDate"),
    comment: record.comment,
    client_comment: record.clientComment,
    description_for_luvr: record.descriptionForLuvr,
    description_for_release: record.descriptionForRelease,
    payment_by_rfc: record.paymentByRfc,
    budget_control_enabled: record.budgetControlEnabled,
    client_approved: record.clientApproved,
    is_internal: record.isInternal,
    use_for_site: record.useForSite,
    cause: record.cause,
    dependency: record.dependency,
    bitrix_task_number: record.bitrixTaskNumber,
    bitrix_url: record.bitrixUrl,
    source_url: record.sourceUrl,
    agreed_hours: decimalText(record.agreedHours, "rfc.agreedHours"),
    prepaid_hours: decimalText(record.prepaidHours, "rfc.prepaidHours"),
    execution_term_days: record.executionTermDays,
    additional_agreement_number: record.additionalAgreementNumber,
    additional_agreement_date: requireOptionalDateOnly(record.additionalAgreementDate, "rfc.additionalAgreementDate"),
    billing_close_date: requireOptionalDateOnly(record.billingCloseDate, "rfc.billingCloseDate"),
    source_uuid: requireOptionalUuid(record.sourceUuid, "rfc.sourceUuid"),
    human_number: record.sourceCode,
  };
}

function mapRfc(row: PgRow, workLines: readonly { shortDescription: string }[], executorIds: readonly string[]): Rfc {
  return Object.freeze({
    id: requireUuid(row["id"], "rfc.id"),
    tenantId: requireUuid(row["tenant_id"], "rfc.tenant_id"),
    version: asBigIntValue(row["version"], "version"),
    clientId: requireUuid(row["client_id"], "rfc.client_id"),
    projectId: asOptionalText(row["project_id"]),
    basisDocumentId: asOptionalText(row["basis_document_id"]),
    systemId: requireUuid(row["system_id"], "rfc.system_id"),
    typeRfc: asOptionalText(row["type_rfc"]),
    name: asText(row["name"], "name"),
    description: asText(row["description"], "description"),
    requiredDate: asOptionalDateOnly(row["required_date"], "required_date"),
    plannedDate: asOptionalDateOnly(row["planned_date"], "planned_date"),
    initialRequiredDate: asOptionalDateOnly(row["initial_required_date"], "initial_required_date"),
    responsibleEmployeeId: asOptionalText(row["responsible_employee_id"]),
    authorId: asOptionalText(row["author_id"]),
    initiatorId: asOptionalText(row["initiator_id"]),
    executorEmployeeIds: Object.freeze([...executorIds]),
    contractId: asOptionalText(row["contract_id"]),
    organizationId: asOptionalText(row["organization_id"]),
    comment: asOptionalText(row["comment"]),
    clientComment: asOptionalText(row["client_comment"]),
    descriptionForLuvr: asOptionalText(row["description_for_luvr"]),
    descriptionForRelease: asOptionalText(row["description_for_release"]),
    paymentByRfc: asBoolean(row["payment_by_rfc"], "payment_by_rfc"),
    budgetControlEnabled: asBoolean(row["budget_control_enabled"], "budget_control_enabled"),
    clientApproved: asBoolean(row["client_approved"], "client_approved"),
    isInternal: asBoolean(row["is_internal"], "is_internal"),
    useForSite: asBoolean(row["use_for_site"], "use_for_site"),
    cause: asOptionalText(row["cause"]),
    dependency: asOptionalText(row["dependency"]),
    bitrixTaskNumber: asOptionalText(row["bitrix_task_number"]),
    bitrixUrl: asOptionalText(row["bitrix_url"]),
    sourceUrl: asOptionalText(row["source_url"]),
    userId: asOptionalText(row["user_id"]),
    agreedHours: asDecimal(row["agreed_hours"], "agreed_hours"),
    prepaidHours: asDecimal(row["prepaid_hours"], "prepaid_hours"),
    executionTermDays: row["execution_term_days"] === null || row["execution_term_days"] === undefined
      ? null
      : asBigIntValue(row["execution_term_days"], "execution_term_days"),
    additionalAgreementNumber: asOptionalText(row["additional_agreement_number"]),
    additionalAgreementDate: asOptionalDateOnly(row["additional_agreement_date"], "additional_agreement_date"),
    billingCloseDate: asOptionalDateOnly(row["billing_close_date"], "billing_close_date"),
    workLines: Object.freeze([...workLines]),
    sourceCode: asOptionalText(row["human_number"]),
    sourceUuid: asOptionalText(row["source_uuid"]),
    status: asText(row["status"], "status") as RfcStatus,
    statusDate: asDateOnly(row["status_date"], "status_date"),
    isDeleted: asBoolean(row["is_deleted"], "is_deleted"),
    deletedAt: asOptionalUtcTimestamp(row["deleted_at"], "deleted_at"),
    deletedBy: asOptionalText(row["deleted_by"]),
    createdAt: asUtcTimestamp(row["created_at"], "created_at"),
    updatedAt: asUtcTimestamp(row["updated_at"], "updated_at"),
  });
}

interface RfcChildren {
  readonly workLines: readonly { shortDescription: string }[];
  readonly executorEmployeeIds: readonly string[];
}

async function loadChildren(
  executor: PgExecutor,
  tenantId: string,
  rfcIds: readonly string[],
): Promise<ReadonlyMap<string, RfcChildren>> {
  const lines = new Map<string, { shortDescription: string }[]>();
  const executors = new Map<string, string[]>();
  for (const rfcId of rfcIds) {
    lines.set(rfcId, []);
    executors.set(rfcId, []);
  }
  if (rfcIds.length === 0) {
    return new Map();
  }
  const lineRows = await queryRows<PgRow>(
    executor,
    "SELECT rfc_id, short_description FROM rfc_work_lines WHERE tenant_id = $1 AND rfc_id = ANY($2::uuid[]) ORDER BY rfc_id ASC, line_number ASC",
    [tenantId, rfcIds],
  );
  for (const row of lineRows) {
    lines.get(asText(row["rfc_id"], "rfc_id"))?.push(Object.freeze({ shortDescription: asText(row["short_description"], "short_description") }));
  }
  const executorRows = await queryRows<PgRow>(
    executor,
    "SELECT rfc_id, employee_id FROM rfc_executors WHERE tenant_id = $1 AND rfc_id = ANY($2::uuid[]) ORDER BY rfc_id ASC, employee_id ASC",
    [tenantId, rfcIds],
  );
  for (const row of executorRows) {
    executors.get(asText(row["rfc_id"], "rfc_id"))?.push(requireUuid(row["employee_id"], "employee_id"));
  }
  const result = new Map<string, RfcChildren>();
  for (const rfcId of rfcIds) {
    result.set(
      rfcId,
      Object.freeze({
        workLines: Object.freeze([...(lines.get(rfcId) ?? [])]),
        executorEmployeeIds: Object.freeze([...(executors.get(rfcId) ?? [])]),
      }),
    );
  }
  return result;
}

async function replaceChildren(executor: PgExecutor, record: Rfc): Promise<void> {
  const tenantId = requireUuid(record.tenantId, "rfc.tenantId");
  const rfcId = requireUuid(record.id, "rfc.id");
  await executeStatement(executor, "DELETE FROM rfc_work_lines WHERE tenant_id = $1 AND rfc_id = $2", [tenantId, rfcId]);
  await executeStatement(executor, "DELETE FROM rfc_executors WHERE tenant_id = $1 AND rfc_id = $2", [tenantId, rfcId]);
  if (record.workLines.length > 0) {
    await executeStatement(
      executor,
      "INSERT INTO rfc_work_lines (tenant_id, rfc_id, line_number, short_description) SELECT $1::uuid, $2::uuid, ordinal::int, value FROM unnest($3::text[]) WITH ORDINALITY AS t(value, ordinal)",
      [tenantId, rfcId, record.workLines.map((line) => requireBoundedText(line.shortDescription, "rfc.workLines[].shortDescription", 300))],
    );
  }
  if (record.executorEmployeeIds.length > 0) {
    await executeStatement(
      executor,
      "INSERT INTO rfc_executors (tenant_id, rfc_id, employee_id) SELECT $1::uuid, $2::uuid, value::uuid FROM unnest($3::text[]) AS value",
      [tenantId, rfcId, record.executorEmployeeIds.map((value) => requireUuid(value, "rfc.executorEmployeeIds[]"))],
    );
  }
}

// START_CONTRACT: createRfcRepository
// INPUTS: Transaction-bound executor and repository scope.
// OUTPUTS: RfcRepository with work-line/executor children and optimistic versioning.
// ERRORS: POSTGRESDELIVERY_* typed errors; zero versioned rows raise a version conflict.
// END_CONTRACT: createRfcRepository
export function createRfcRepository(
  executor: PgExecutor,
  options: ResolvedDeliveryOptions,
): RfcRepository {
  const hydrate = async (rows: readonly PgRow[]): Promise<readonly Rfc[]> => {
    const children = await loadChildren(executor, options.tenantId, rows.map((row) => asText(row["id"], "id")));
    return Object.freeze(
      rows.map((row) => {
        const child = children.get(asText(row["id"], "id"));
        return mapRfc(row, child?.workLines ?? [], child?.executorEmployeeIds ?? []);
      }),
    );
  };

  const findById = async (id: string): Promise<Rfc | null> => {
    await openScope(executor, options);
    const params: unknown[] = [options.tenantId, requireUuid(id, "rfcId")];
    const sql = `SELECT ${RFC_COLUMNS.join(", ")} FROM rfcs WHERE tenant_id = $1 AND id = $2${clientScopeClause(options, params)} LIMIT 1`;
    const hydrated = await hydrate(await queryRows<PgRow>(executor, sql, params));
    return hydrated[0] ?? null;
  };

  const findBySourceCode = async (tenantId: string, sourceCode: string): Promise<Rfc | null> => {
    const tenant = assertTenantInScope(tenantId, options, "tenantId");
    await openScope(executor, options);
    const params: unknown[] = [tenant, requireBoundedText(sourceCode, "sourceCode", 64)];
    const sql = `SELECT ${RFC_COLUMNS.join(", ")} FROM rfcs WHERE tenant_id = $1 AND human_number = $2${clientScopeClause(options, params)} ORDER BY id ASC LIMIT 1`;
    const hydrated = await hydrate(await queryRows<PgRow>(executor, sql, params));
    return hydrated[0] ?? null;
  };

  const listByTenant = async (tenantId: string): Promise<readonly Rfc[]> => {
    const tenant = assertTenantInScope(tenantId, options, "tenantId");
    await openScope(executor, options);
    const params: unknown[] = [tenant];
    const sql = `SELECT ${RFC_COLUMNS.join(", ")} FROM rfcs WHERE tenant_id = $1${clientScopeClause(options, params)} ORDER BY created_at ASC, id ASC`;
    return hydrate(await queryRows<PgRow>(executor, sql, params));
  };

  const listByClient = async (clientId: string): Promise<readonly Rfc[]> => {
    const client = requireUuid(clientId, "clientId");
    await openScope(executor, Object.freeze({ ...options, clientId: client }));
    const rows = await queryRows<PgRow>(
      executor,
      `SELECT ${RFC_COLUMNS.join(", ")} FROM rfcs WHERE tenant_id = $1 AND client_id = $2 ORDER BY created_at ASC, id ASC`,
      [options.tenantId, client],
    );
    return hydrate(rows);
  };

  const insert = async (record: Rfc): Promise<void> => {
    assertTenantInScope(record.tenantId, options, "rfc.tenantId");
    assertClientInScope(record.clientId, options, "rfc.clientId");
    await openScope(executor, options);
    await executeStatement(executor, INSERT_RFC_SQL, valuesOf(RFC_COLUMNS, rfcValues(record)));
    await replaceChildren(executor, record);
  };

  const save = async (record: Rfc, expectedVersion: bigint): Promise<void> => {
    assertTenantInScope(record.tenantId, options, "rfc.tenantId");
    assertClientInScope(record.clientId, options, "rfc.clientId");
    await openScope(executor, options);
    await executeVersioned(
      executor,
      UPDATE_RFC_SQL,
      [record.tenantId, record.id, ...valuesOf(RFC_UPDATE_COLUMNS, rfcValues(record)), expectedVersion],
      "rfc.version",
    );
    await replaceChildren(executor, record);
  };

  return Object.freeze({ findById, findBySourceCode, listByTenant, listByClient, insert, save });
}

// START_CONTRACT: createRfcHistoryRepository
// INPUTS: Transaction-bound executor and repository scope.
// OUTPUTS: Append-only RFC history ordered by revision.
// ERRORS: Duplicate revisions raise a policy violation; malformed entries raise invalid input.
// END_CONTRACT: createRfcHistoryRepository
export function createRfcHistoryRepository(
  executor: PgExecutor,
  options: ResolvedDeliveryOptions,
): RfcHistoryRepository {
  const listByRfc = async (tenantId: string, rfcId: string): Promise<readonly RfcHistoryEntry[]> => {
    assertTenantInScope(tenantId, options, "tenantId");
    await openScope(executor, options);
    const rows = await readHistoryRows(executor, tenantId, "rfc", rfcId);
    return Object.freeze(
      rows.map((row) => {
        const envelope = requireRecord(row.snapshot, "rfcHistory.snapshot");
        return Object.freeze({
          id: row.id,
          tenantId,
          rfcId,
          revision: Number(row.revision),
          version: row.version,
          operation: (row.operation ?? "update") as RfcWriteOperation,
          beforeStatus: (envelope["beforeStatus"] ?? null) as RfcStatus | null,
          afterStatus: envelope["afterStatus"] as RfcStatus,
          actorId: requireUuid(row.actorId, "rfcHistory.changed_by"),
          occurredAt: row.occurredAt,
          snapshot: envelope["snapshot"] as RfcHistorySnapshot,
        });
      }),
    );
  };

  const append = async (entry: RfcHistoryEntry): Promise<void> => {
    assertTenantInScope(entry.tenantId, options, "history.tenantId");
    await openScope(executor, options);
    await appendHistoryRow(executor, {
      id: entry.id,
      tenantId: entry.tenantId,
      entityKind: "rfc",
      entityId: entry.rfcId,
      revision: BigInt(entry.revision),
      version: entry.version,
      operation: entry.operation,
      actorId: entry.actorId,
      occurredAt: entry.occurredAt,
      snapshot: {
        beforeStatus: entry.beforeStatus,
        afterStatus: entry.afterStatus,
        snapshot: entry.snapshot,
      },
    });
  };

  return Object.freeze({ listByRfc, append });
}

const RFC_PAYMENT_COLUMNS = Object.freeze([
  "id", "tenant_id", "version", "created_at", "updated_at", "rfc_id",
  "responsible_employee_id", "client_id", "agreed_hours",
  "responsible_time_for_rfc_minutes", "client_minutes", "responsible_actual_minutes",
  "executor_actual_minutes", "curator_actual_minutes",
] as const);

const UPSERT_RFC_PAYMENT_SQL = `INSERT INTO rfc_payment_registrations (${RFC_PAYMENT_COLUMNS.join(", ")})
VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
ON CONFLICT (tenant_id, rfc_id) DO UPDATE SET
  responsible_employee_id = EXCLUDED.responsible_employee_id,
  client_id = EXCLUDED.client_id,
  agreed_hours = EXCLUDED.agreed_hours,
  responsible_time_for_rfc_minutes = EXCLUDED.responsible_time_for_rfc_minutes,
  client_minutes = EXCLUDED.client_minutes,
  responsible_actual_minutes = EXCLUDED.responsible_actual_minutes,
  executor_actual_minutes = EXCLUDED.executor_actual_minutes,
  curator_actual_minutes = EXCLUDED.curator_actual_minutes,
  updated_at = EXCLUDED.updated_at,
  version = rfc_payment_registrations.version + 1`;

function mapPaymentRegistration(row: PgRow): RfcPaymentRegistration {
  return Object.freeze({
    tenantId: requireUuid(row["tenant_id"], "rfcPayment.tenant_id"),
    rfcId: requireUuid(row["rfc_id"], "rfcPayment.rfc_id"),
    responsibleEmployeeId: asOptionalText(row["responsible_employee_id"]),
    clientId: requireUuid(row["client_id"], "rfcPayment.client_id"),
    updatedAt: asUtcTimestamp(row["updated_at"], "rfcPayment.updated_at"),
    agreedHours: formatDecimal(asDecimal(row["agreed_hours"], "agreed_hours")),
    responsibleTimeForRfcMinutes: wholeMinutesText(asBigIntValue(row["responsible_time_for_rfc_minutes"], "responsible_time_for_rfc_minutes")),
    clientMinutes: wholeMinutesText(asBigIntValue(row["client_minutes"], "client_minutes")),
    responsibleActualMinutes: wholeMinutesText(asBigIntValue(row["responsible_actual_minutes"], "responsible_actual_minutes")),
    executorActualMinutes: wholeMinutesText(asBigIntValue(row["executor_actual_minutes"], "executor_actual_minutes")),
    curatorActualMinutes: wholeMinutesText(asBigIntValue(row["curator_actual_minutes"], "curator_actual_minutes")),
  });
}

// START_CONTRACT: createRfcPaymentRegistrationRepository
// INPUTS: Transaction-bound executor and repository scope.
// OUTPUTS: Payment-registration get/upsert/clear/list preserving exact hours and minute resources.
// ERRORS: POSTGRESDELIVERY_* typed errors; exact decimal and whole-minute validation.
// END_CONTRACT: createRfcPaymentRegistrationRepository
export function createRfcPaymentRegistrationRepository(
  executor: PgExecutor,
  options: ResolvedDeliveryOptions,
): RfcPaymentRegistrationRepository {
  const get = async (tenantId: string, rfcId: string): Promise<RfcPaymentRegistration | null> => {
    const tenant = assertTenantInScope(tenantId, options, "tenantId");
    await openScope(executor, options);
    const rows = await queryRows<PgRow>(
      executor,
      `SELECT ${RFC_PAYMENT_COLUMNS.join(", ")} FROM rfc_payment_registrations WHERE tenant_id = $1 AND rfc_id = $2 LIMIT 1`,
      [tenant, requireUuid(rfcId, "rfcId")],
    );
    const row = rows[0];
    return row === undefined ? null : mapPaymentRegistration(row);
  };

  const upsert = async (record: RfcPaymentRegistration): Promise<void> => {
    const tenant = assertTenantInScope(record.tenantId, options, "rfcPayment.tenantId");
    await openScope(executor, options);
    const hours = decimalTextFromString(record.agreedHours, "rfcPayment.agreedHours");
    await executeStatement(executor, UPSERT_RFC_PAYMENT_SQL, [
      options.idGenerator(),
      tenant,
      1n,
      record.updatedAt,
      record.updatedAt,
      requireUuid(record.rfcId, "rfcPayment.rfcId"),
      requireOptionalUuid(record.responsibleEmployeeId, "rfcPayment.responsibleEmployeeId"),
      requireUuid(record.clientId, "rfcPayment.clientId"),
      hours,
      requireWholeMinutes(record.responsibleTimeForRfcMinutes, "rfcPayment.responsibleTimeForRfcMinutes"),
      requireWholeMinutes(record.clientMinutes, "rfcPayment.clientMinutes"),
      requireWholeMinutes(record.responsibleActualMinutes, "rfcPayment.responsibleActualMinutes"),
      requireWholeMinutes(record.executorActualMinutes, "rfcPayment.executorActualMinutes"),
      requireWholeMinutes(record.curatorActualMinutes, "rfcPayment.curatorActualMinutes"),
    ]);
  };

  const clear = async (tenantId: string, rfcId: string): Promise<void> => {
    const tenant = assertTenantInScope(tenantId, options, "tenantId");
    await openScope(executor, options);
    await executeStatement(
      executor,
      "DELETE FROM rfc_payment_registrations WHERE tenant_id = $1 AND rfc_id = $2",
      [tenant, requireUuid(rfcId, "rfcId")],
    );
  };

  const listByTenant = async (tenantId: string): Promise<readonly RfcPaymentRegistration[]> => {
    const tenant = assertTenantInScope(tenantId, options, "tenantId");
    await openScope(executor, options);
    const rows = await queryRows<PgRow>(
      executor,
      `SELECT ${RFC_PAYMENT_COLUMNS.join(", ")} FROM rfc_payment_registrations WHERE tenant_id = $1 ORDER BY rfc_id ASC`,
      [tenant],
    );
    return Object.freeze(rows.map((row) => mapPaymentRegistration(row)));
  };

  return Object.freeze({ get, upsert, clear, listByTenant });
}
