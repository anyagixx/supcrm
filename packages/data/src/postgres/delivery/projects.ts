// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Adapt the M-020 project aggregate and its append-only history to tenant-scoped PostgreSQL.
// SCOPE: Project repository plus project history repository only; lifecycle policy stays in M-020.
// DEPENDS: M-002 PgExecutor; M-060 projects/project_executors/project_systems/history_entries; M-020 ports.
// LINKS: docs/modules/M-020.xml; docs/modules/M-062.xml; docs/verification/V-M-062.xml
// END_MODULE_CONTRACT

import type { PgExecutor, PgRow } from "../../foundation/index";
import type {
  Project,
  ProjectHistoryEntry,
  ProjectHistoryRepository,
  ProjectHistorySnapshot,
  ProjectRepository,
  ProjectStatus,
  ProjectWriteOperation,
} from "../../../../domain/src/projects/index";
import { appendHistoryRow, readHistoryRows } from "./history";
import {
  assertClientInScope,
  assertTenantInScope,
  asBigIntValue,
  asBoolean,
  asDateOnly,
  asDecimal,
  asOptionalDateOnly,
  asOptionalText,
  asOptionalUtcTimestamp,
  asText,
  asUtcTimestamp,
  decimalText,
  executeStatement,
  clientScopeClause,
  executeVersioned,
  openScope,
  queryRows,
  requireArray,
  requireBoundedText,
  requireDateOnly,
  requireNullableText,
  requireOptionalDateOnly,
  requireOptionalUuid,
  requireRecord,
  requireUuid,
  type ResolvedDeliveryOptions,
} from "./sql";

export const PROJECT_COLUMN_LIST = `id, tenant_id, version, created_at, updated_at,
  is_deleted, deleted_at, deleted_by, client_id, name, description, status, status_date, posted,
  agreed_hours, prepaid_hours, budget_control_enabled, financial_approved, approved_at,
  fin_controller_employee_id, contract_id, organization_id, contact_person_id,
  author_employee_id, responsible_employee_id, initiator_client_employee_id,
  basis_document_id, is_internal, required_date, initial_required_date, signing_date,
  next_contact_date, source_ref, source_uuid, human_number`;

export const INSERT_PROJECT_SQL = `INSERT INTO projects (${PROJECT_COLUMN_LIST}) VALUES (
  $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14,
  $15, $16, $17, $18, $19, $20, $21, $22, $23, $24,
  $25, $26, $27, $28, $29, $30, $31, $32, $33, $34, $35
)`;

export const UPDATE_PROJECT_SQL = `UPDATE projects SET
  is_deleted = $3, deleted_at = $4, deleted_by = $5, client_id = $6, name = $7, description = $8,
  status = $9, status_date = $10, posted = $11, agreed_hours = $12, prepaid_hours = $13,
  budget_control_enabled = $14, financial_approved = $15, approved_at = $16,
  fin_controller_employee_id = $17, contract_id = $18, organization_id = $19,
  contact_person_id = $20, author_employee_id = $21, responsible_employee_id = $22,
  initiator_client_employee_id = $23, basis_document_id = $24, is_internal = $25,
  required_date = $26, initial_required_date = $27, signing_date = $28, next_contact_date = $29,
  source_ref = $30, source_uuid = $31, human_number = $32, version = $33, updated_at = $34
WHERE tenant_id = $1 AND id = $2 AND version = $35`;

/** Values in PROJECT_COLUMN_LIST order (created_at/updated_at included). */
function insertParams(record: Project): readonly unknown[] {
  return [
    requireUuid(record.id, "project.id"),
    requireUuid(record.tenantId, "project.tenantId"),
    record.version,
    record.createdAt,
    record.updatedAt,
    record.isDeleted,
    record.deletedAt,
    requireOptionalUuid(record.deletedBy, "project.deletedBy"),
    requireUuid(record.clientId, "project.clientId"),
    requireBoundedText(record.name, "project.name", 300),
    record.description,
    requireBoundedText(record.status, "project.status", 64),
    requireDateOnly(record.statusDate, "project.statusDate"),
    record.posted,
    decimalText(record.budget.agreedHours, "project.agreedHours"),
    decimalText(record.budget.prepaidHours, "project.prepaidHours"),
    record.budget.controlEnabled,
    record.financialApproval.approved,
    record.financialApproval.approvedAt,
    requireOptionalUuid(
      record.financialApproval.finControllerEmployeeId,
      "project.finControllerEmployeeId",
    ),
    requireOptionalUuid(record.contractId, "project.contractId"),
    requireOptionalUuid(record.organizationId, "project.organizationId"),
    requireOptionalUuid(record.contactPersonId, "project.contactPersonId"),
    requireOptionalUuid(record.authorEmployeeId, "project.authorEmployeeId"),
    requireOptionalUuid(record.responsibleEmployeeId, "project.responsibleEmployeeId"),
    requireOptionalUuid(record.initiatorClientEmployeeId, "project.initiatorClientEmployeeId"),
    requireOptionalUuid(record.sourceDocumentId, "project.sourceDocumentId"),
    record.isInternal,
    requireDateOnly(record.requiredDate, "project.requiredDate"),
    requireOptionalDateOnly(record.initialRequiredDate, "project.initialRequiredDate"),
    requireOptionalDateOnly(record.signingDate, "project.signingDate"),
    requireOptionalDateOnly(record.nextContactDate, "project.nextContactDate"),
    requireNullableText(record.comment, "project.comment"),
    requireOptionalUuid(record.sourceUuid, "project.sourceUuid"),
    requireNullableText(record.sourceCode, "project.sourceCode"),
  ];
}

/** UPDATE_PROJECT_SQL parameter order; the expected optimistic version is last. */
export function updateProjectParams(
  record: Project,
  expectedVersion: bigint,
): readonly unknown[] {
  return [
    requireUuid(record.tenantId, "project.tenantId"),
    requireUuid(record.id, "project.id"),
    record.isDeleted,
    record.deletedAt,
    requireOptionalUuid(record.deletedBy, "project.deletedBy"),
    requireUuid(record.clientId, "project.clientId"),
    requireBoundedText(record.name, "project.name", 300),
    record.description,
    requireBoundedText(record.status, "project.status", 64),
    requireDateOnly(record.statusDate, "project.statusDate"),
    record.posted,
    decimalText(record.budget.agreedHours, "project.agreedHours"),
    decimalText(record.budget.prepaidHours, "project.prepaidHours"),
    record.budget.controlEnabled,
    record.financialApproval.approved,
    record.financialApproval.approvedAt,
    requireOptionalUuid(
      record.financialApproval.finControllerEmployeeId,
      "project.finControllerEmployeeId",
    ),
    requireOptionalUuid(record.contractId, "project.contractId"),
    requireOptionalUuid(record.organizationId, "project.organizationId"),
    requireOptionalUuid(record.contactPersonId, "project.contactPersonId"),
    requireOptionalUuid(record.authorEmployeeId, "project.authorEmployeeId"),
    requireOptionalUuid(record.responsibleEmployeeId, "project.responsibleEmployeeId"),
    requireOptionalUuid(record.initiatorClientEmployeeId, "project.initiatorClientEmployeeId"),
    requireOptionalUuid(record.sourceDocumentId, "project.sourceDocumentId"),
    record.isInternal,
    requireDateOnly(record.requiredDate, "project.requiredDate"),
    requireOptionalDateOnly(record.initialRequiredDate, "project.initialRequiredDate"),
    requireOptionalDateOnly(record.signingDate, "project.signingDate"),
    requireOptionalDateOnly(record.nextContactDate, "project.nextContactDate"),
    requireNullableText(record.comment, "project.comment"),
    requireOptionalUuid(record.sourceUuid, "project.sourceUuid"),
    requireNullableText(record.sourceCode, "project.sourceCode"),
    record.version,
    record.updatedAt,
    expectedVersion,
  ];
}

function mapProject(row: PgRow): Project {
  return Object.freeze({
    id: requireUuid(row["id"], "project.id"),
    tenantId: requireUuid(row["tenant_id"], "project.tenant_id"),
    version: asBigIntValue(row["version"], "version"),
    clientId: requireUuid(row["client_id"], "project.client_id"),
    name: asText(row["name"], "name"),
    description: asOptionalText(row["description"]),
    status: asText(row["status"], "status") as ProjectStatus,
    statusDate: asDateOnly(row["status_date"], "status_date"),
    posted: asBoolean(row["posted"], "posted"),
    budget: Object.freeze({
      agreedHours: asDecimal(row["agreed_hours"], "agreed_hours"),
      prepaidHours: asDecimal(row["prepaid_hours"], "prepaid_hours"),
      controlEnabled: asBoolean(row["budget_control_enabled"], "budget_control_enabled"),
    }),
    financialApproval: Object.freeze({
      approved: asBoolean(row["financial_approved"], "financial_approved"),
      approvedAt: asOptionalUtcTimestamp(row["approved_at"], "approved_at"),
      finControllerEmployeeId: asOptionalText(row["fin_controller_employee_id"]),
    }),
    contractId: asOptionalText(row["contract_id"]),
    organizationId: asOptionalText(row["organization_id"]),
    contactPersonId: asOptionalText(row["contact_person_id"]),
    authorEmployeeId: asOptionalText(row["author_employee_id"]),
    responsibleEmployeeId: asOptionalText(row["responsible_employee_id"]),
    initiatorClientEmployeeId: asOptionalText(row["initiator_client_employee_id"]),
    executorEmployeeIds: Object.freeze([]),
    systemIds: Object.freeze([]),
    isInternal: asBoolean(row["is_internal"], "is_internal"),
    requiredDate: asDateOnly(row["required_date"], "required_date"),
    initialRequiredDate: asOptionalDateOnly(row["initial_required_date"], "initial_required_date"),
    signingDate: asOptionalDateOnly(row["signing_date"], "signing_date"),
    nextContactDate: asOptionalDateOnly(row["next_contact_date"], "next_contact_date"),
    sourceDocumentId: asOptionalText(row["basis_document_id"]),
    sourceCode: asOptionalText(row["human_number"]),
    sourceUuid: asOptionalText(row["source_uuid"]),
    comment: asOptionalText(row["source_ref"]),
    isDeleted: asBoolean(row["is_deleted"], "is_deleted"),
    deletedAt: asOptionalUtcTimestamp(row["deleted_at"], "deleted_at"),
    deletedBy: asOptionalText(row["deleted_by"]),
    createdAt: asUtcTimestamp(row["created_at"], "created_at"),
    updatedAt: asUtcTimestamp(row["updated_at"], "updated_at"),
  });
}

interface ProjectChildren {
  readonly executorEmployeeIds: readonly string[];
  readonly systemIds: readonly string[];
}

async function loadChildren(
  executor: PgExecutor,
  tenantId: string,
  projectIds: readonly string[],
): Promise<ReadonlyMap<string, ProjectChildren>> {
  const executors = new Map<string, string[]>();
  const systems = new Map<string, string[]>();
  for (const projectId of projectIds) {
    executors.set(projectId, []);
    systems.set(projectId, []);
  }
  if (projectIds.length === 0) {
    return new Map();
  }
  const executorRows = await queryRows<PgRow>(
    executor,
    "SELECT project_id, employee_id FROM project_executors WHERE tenant_id = $1 AND project_id = ANY($2::uuid[]) ORDER BY project_id ASC, employee_id ASC",
    [tenantId, projectIds],
  );
  for (const row of executorRows) {
    executors.get(asText(row["project_id"], "project_id"))?.push(requireUuid(row["employee_id"], "employee_id"));
  }
  const systemRows = await queryRows<PgRow>(
    executor,
    "SELECT project_id, system_id FROM project_systems WHERE tenant_id = $1 AND project_id = ANY($2::uuid[]) ORDER BY project_id ASC, system_id ASC",
    [tenantId, projectIds],
  );
  for (const row of systemRows) {
    systems.get(asText(row["project_id"], "project_id"))?.push(requireUuid(row["system_id"], "system_id"));
  }
  const result = new Map<string, ProjectChildren>();
  for (const projectId of projectIds) {
    result.set(
      projectId,
      Object.freeze({
        executorEmployeeIds: Object.freeze([...(executors.get(projectId) ?? [])]),
        systemIds: Object.freeze([...(systems.get(projectId) ?? [])]),
      }),
    );
  }
  return result;
}

async function replaceChildren(executor: PgExecutor, record: Project): Promise<void> {
  const tenantId = requireUuid(record.tenantId, "project.tenantId");
  const projectId = requireUuid(record.id, "project.id");
  await executeStatement(executor, "DELETE FROM project_executors WHERE tenant_id = $1 AND project_id = $2", [tenantId, projectId]);
  await executeStatement(executor, "DELETE FROM project_systems WHERE tenant_id = $1 AND project_id = $2", [tenantId, projectId]);
  const executors = requireArray(record.executorEmployeeIds, "project.executorEmployeeIds");
  if (executors.length > 0) {
    await executeStatement(
      executor,
      "INSERT INTO project_executors (tenant_id, project_id, employee_id) SELECT $1::uuid, $2::uuid, value::uuid FROM unnest($3::text[]) AS value",
      [tenantId, projectId, executors.map((value) => requireUuid(value, "project.executorEmployeeIds[]"))],
    );
  }
  const systems = requireArray(record.systemIds, "project.systemIds");
  if (systems.length > 0) {
    await executeStatement(
      executor,
      "INSERT INTO project_systems (tenant_id, project_id, system_id) SELECT $1::uuid, $2::uuid, value::uuid FROM unnest($3::text[]) AS value",
      [tenantId, projectId, systems.map((value) => requireUuid(value, "project.systemIds[]"))],
    );
  }
}

// START_CONTRACT: createProjectRepository
// INPUTS: Transaction-bound M-002 executor and a tenant/client repository scope.
// OUTPUTS: ProjectRepository persisting the aggregate, its executor/system links and optimistic versions.
// ERRORS: POSTGRESDELIVERY_* typed errors; zero versioned rows raise a version conflict.
// END_CONTRACT: createProjectRepository
export function createProjectRepository(
  executor: PgExecutor,
  options: ResolvedDeliveryOptions,
): ProjectRepository {
  const hydrate = async (rows: readonly PgRow[]): Promise<readonly Project[]> => {
    const projects = rows.map((row) => mapProject(row));
    const children = await loadChildren(executor, options.tenantId, projects.map((project) => project.id));
    return Object.freeze(
      projects.map((project) => {
        const child = children.get(project.id);
        return Object.freeze({
          ...project,
          executorEmployeeIds: child?.executorEmployeeIds ?? Object.freeze([]),
          systemIds: child?.systemIds ?? Object.freeze([]),
        });
      }),
    );
  };

  const findById = async (id: string): Promise<Project | null> => {
    await openScope(executor, options);
    const params: unknown[] = [options.tenantId, requireUuid(id, "projectId")];
    const sql = `SELECT ${PROJECT_COLUMN_LIST} FROM projects WHERE tenant_id = $1 AND id = $2${clientScopeClause(options, params)} LIMIT 1`;
    const hydrated = await hydrate(await queryRows<PgRow>(executor, sql, params));
    return hydrated[0] ?? null;
  };

  const findBySourceCode = async (tenantId: string, sourceCode: string): Promise<Project | null> => {
    const tenant = assertTenantInScope(tenantId, options, "tenantId");
    await openScope(executor, options);
    const params: unknown[] = [tenant, requireBoundedText(sourceCode, "sourceCode", 64)];
    const sql = `SELECT ${PROJECT_COLUMN_LIST} FROM projects WHERE tenant_id = $1 AND human_number = $2${clientScopeClause(options, params)} ORDER BY id ASC LIMIT 1`;
    const hydrated = await hydrate(await queryRows<PgRow>(executor, sql, params));
    return hydrated[0] ?? null;
  };

  const listByTenant = async (tenantId: string): Promise<readonly Project[]> => {
    const tenant = assertTenantInScope(tenantId, options, "tenantId");
    await openScope(executor, options);
    const params: unknown[] = [tenant];
    const sql = `SELECT ${PROJECT_COLUMN_LIST} FROM projects WHERE tenant_id = $1${clientScopeClause(options, params)} ORDER BY created_at ASC, id ASC`;
    return hydrate(await queryRows<PgRow>(executor, sql, params));
  };

  const listByClient = async (clientId: string): Promise<readonly Project[]> => {
    const client = requireUuid(clientId, "clientId");
    await openScope(executor, Object.freeze({ ...options, clientId: client }));
    const params: unknown[] = [options.tenantId, client];
    const sql = `SELECT ${PROJECT_COLUMN_LIST} FROM projects WHERE tenant_id = $1 AND client_id = $2 ORDER BY created_at ASC, id ASC`;
    return hydrate(await queryRows<PgRow>(executor, sql, params));
  };

  const insert = async (record: Project): Promise<void> => {
    assertTenantInScope(record.tenantId, options, "project.tenantId");
    assertClientInScope(record.clientId, options, "project.clientId");
    await openScope(executor, options);
    await executeStatement(executor, INSERT_PROJECT_SQL, insertParams(record));
    await replaceChildren(executor, record);
  };

  const save = async (record: Project, expectedVersion: bigint): Promise<void> => {
    assertTenantInScope(record.tenantId, options, "project.tenantId");
    assertClientInScope(record.clientId, options, "project.clientId");
    await openScope(executor, options);
    await executeVersioned(executor, UPDATE_PROJECT_SQL, updateProjectParams(record, expectedVersion), "project.version");
    await replaceChildren(executor, record);
  };

  return Object.freeze({ findById, findBySourceCode, listByTenant, listByClient, insert, save });
}

// START_CONTRACT: createProjectHistoryRepository
// INPUTS: Transaction-bound executor and repository scope.
// OUTPUTS: Append-only project history ordered by revision with stored before/after statuses.
// ERRORS: Duplicate revisions raise a policy violation; malformed entries raise invalid input.
// END_CONTRACT: createProjectHistoryRepository
export function createProjectHistoryRepository(
  executor: PgExecutor,
  options: ResolvedDeliveryOptions,
): ProjectHistoryRepository {
  const listByProject = async (
    tenantId: string,
    projectId: string,
  ): Promise<readonly ProjectHistoryEntry[]> => {
    assertTenantInScope(tenantId, options, "tenantId");
    await openScope(executor, options);
    const rows = await readHistoryRows(executor, tenantId, "project", projectId);
    return Object.freeze(
      rows.map((row) => {
        const envelope = requireRecord(row.snapshot, "projectHistory.snapshot");
        return Object.freeze({
          id: row.id,
          tenantId,
          projectId,
          revision: Number(row.revision),
          version: row.version,
          operation: (row.operation ?? "update") as ProjectWriteOperation,
          beforeStatus: (envelope["beforeStatus"] ?? null) as ProjectStatus | null,
          afterStatus: envelope["afterStatus"] as ProjectStatus,
          actorId: requireUuid(row.actorId, "projectHistory.changed_by"),
          occurredAt: row.occurredAt,
          snapshot: envelope["snapshot"] as ProjectHistorySnapshot,
        });
      }),
    );
  };

  const append = async (entry: ProjectHistoryEntry): Promise<void> => {
    assertTenantInScope(entry.tenantId, options, "history.tenantId");
    await openScope(executor, options);
    await appendHistoryRow(executor, {
      id: entry.id,
      tenantId: entry.tenantId,
      entityKind: "project",
      entityId: entry.projectId,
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

  return Object.freeze({ listByProject, append });
}
