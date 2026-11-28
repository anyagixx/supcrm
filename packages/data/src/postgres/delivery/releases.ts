// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Adapt M-025 releases, current task/RFC assignments and append-only release/assignment history to PostgreSQL.
// SCOPE: Release repository, assignment repository, release history and assignment history repositories.
// DEPENDS: M-002 PgExecutor; M-060 releases/release_assignments/history_entries; M-025 ports.
// LINKS: docs/modules/M-025.xml; docs/modules/M-062.xml; docs/verification/V-M-062.xml
// END_MODULE_CONTRACT

import type { PgExecutor, PgRow } from "../../foundation/index";
import type {
  Release,
  ReleaseAssignment,
  ReleaseAssignmentHistoryEntry,
  ReleaseAssignmentHistoryRepository,
  ReleaseAssignmentRepository,
  ReleaseBasisKind,
  ReleaseHistoryEntry,
  ReleaseHistoryRepository,
  ReleaseRepository,
  ReleaseSnapshot,
  ReleaseStatus,
  ReleaseStatusDates,
} from "../../../../domain/src/releases/index";
import { appendHistoryRow, readHistoryRows } from "./history";
import {
  asBigIntValue,
  asBoolean,
  asOptionalText,
  asOptionalUtcTimestamp,
  asText,
  asUtcTimestamp,
  assertTenantInScope,
  buildInsert,
  buildVersionedUpdate,
  executeStatement,
  executeVersioned,
  failNotFound,
  failVersionConflict,
  openScope,
  queryRows,
  requireBoundedText,
  requireOptionalUuid,
  requireRecord,
  requireUuid,
  valuesOf,
  type ResolvedDeliveryOptions,
} from "./sql";

export const RELEASE_COLUMNS = Object.freeze([
  "id", "tenant_id", "version", "created_at", "updated_at",
  "source_uuid", "source_ref", "human_number", "is_deleted", "deleted_at", "deleted_by",
  "client_id", "system_id", "database_id", "release_manager_employee_id",
  "name", "description", "status",
  "status_planned_at", "status_analytics_at", "status_in_work_at",
  "status_integration_testing_at", "status_production_at",
  "planned_at", "actual_at", "posted", "posted_at", "source_code", "created_by", "updated_by",
] as const);

const RELEASE_UPDATE_COLUMNS = Object.freeze(
  RELEASE_COLUMNS.filter((column) => column !== "id" && column !== "tenant_id" && column !== "created_at"),
);

export const INSERT_RELEASE_SQL = buildInsert("releases", RELEASE_COLUMNS);
export const UPDATE_RELEASE_SQL = buildVersionedUpdate("releases", RELEASE_UPDATE_COLUMNS);

function releaseValues(record: Release): Readonly<Record<string, unknown>> {
  return {
    id: requireUuid(record.id, "release.id"),
    tenant_id: requireUuid(record.tenantId, "release.tenantId"),
    version: record.version,
    created_at: record.createdAt,
    updated_at: record.updatedAt,
    source_uuid: requireOptionalUuid(record.sourceUuid, "release.sourceUuid"),
    source_ref: null,
    human_number: null,
    is_deleted: record.deletedAt !== null,
    deleted_at: record.deletedAt,
    deleted_by: requireOptionalUuid(record.deletedBy, "release.deletedBy"),
    client_id: requireUuid(record.clientId, "release.clientId"),
    system_id: requireUuid(record.systemId, "release.systemId"),
    database_id: requireOptionalUuid(record.databaseId, "release.databaseId"),
    release_manager_employee_id: requireUuid(record.releaseManagerEmployeeId, "release.releaseManagerEmployeeId"),
    name: requireBoundedText(record.name, "release.name", 300),
    description: record.description,
    status: requireBoundedText(record.status, "release.status", 64),
    status_planned_at: record.statusDates.planned,
    status_analytics_at: record.statusDates.analytics,
    status_in_work_at: record.statusDates.inWork,
    status_integration_testing_at: record.statusDates.integrationTesting,
    status_production_at: record.statusDates.production,
    planned_at: record.plannedDate,
    actual_at: record.actualDate,
    posted: record.posted,
    posted_at: record.postedAt,
    source_code: requireBoundedText(record.sourceCode, "release.sourceCode", 64),
    created_by: requireUuid(record.createdBy, "release.createdBy"),
    updated_by: requireUuid(record.updatedBy, "release.updatedBy"),
  };
}

function mapRelease(row: PgRow): Release {
  const statusDates: ReleaseStatusDates = Object.freeze({
    planned: asOptionalUtcTimestamp(row["status_planned_at"], "status_planned_at"),
    analytics: asOptionalUtcTimestamp(row["status_analytics_at"], "status_analytics_at"),
    inWork: asOptionalUtcTimestamp(row["status_in_work_at"], "status_in_work_at"),
    integrationTesting: asOptionalUtcTimestamp(row["status_integration_testing_at"], "status_integration_testing_at"),
    production: asOptionalUtcTimestamp(row["status_production_at"], "status_production_at"),
  });
  return Object.freeze({
    id: requireUuid(row["id"], "release.id"),
    tenantId: requireUuid(row["tenant_id"], "release.tenant_id"),
    clientId: requireUuid(row["client_id"], "release.client_id"),
    systemId: requireUuid(row["system_id"], "release.system_id"),
    databaseId: asOptionalText(row["database_id"]),
    releaseManagerEmployeeId: requireUuid(row["release_manager_employee_id"], "release.release_manager_employee_id"),
    name: asText(row["name"], "name"),
    description: asText(row["description"], "description"),
    status: asText(row["status"], "status") as ReleaseStatus,
    statusDates,
    plannedDate: asOptionalUtcTimestamp(row["planned_at"], "planned_at"),
    actualDate: asOptionalUtcTimestamp(row["actual_at"], "actual_at"),
    posted: asBoolean(row["posted"], "posted"),
    postedAt: asOptionalUtcTimestamp(row["posted_at"], "posted_at"),
    sourceCode: asText(row["source_code"], "source_code"),
    sourceUuid: asOptionalText(row["source_uuid"]),
    version: asBigIntValue(row["version"], "version"),
    createdAt: asUtcTimestamp(row["created_at"], "created_at"),
    createdBy: requireUuid(row["created_by"], "created_by"),
    updatedAt: asUtcTimestamp(row["updated_at"], "updated_at"),
    updatedBy: requireUuid(row["updated_by"], "updated_by"),
    deletedAt: asOptionalUtcTimestamp(row["deleted_at"], "deleted_at"),
    deletedBy: asOptionalText(row["deleted_by"]),
  });
}

// START_CONTRACT: createReleaseRepository
// INPUTS: Transaction-bound executor and repository scope.
// OUTPUTS: ReleaseRepository with per-stage status dates and optimistic versions.
// ERRORS: POSTGRESDELIVERY_* typed errors; zero versioned rows raise a version conflict.
// END_CONTRACT: createReleaseRepository
export function createReleaseRepository(
  executor: PgExecutor,
  options: ResolvedDeliveryOptions,
): ReleaseRepository {
  const findById = async (id: string): Promise<Release | null> => {
    await openScope(executor, options);
    const rows = await queryRows<PgRow>(
      executor,
      `SELECT ${RELEASE_COLUMNS.join(", ")} FROM releases WHERE tenant_id = $1 AND id = $2 LIMIT 1`,
      [options.tenantId, requireUuid(id, "releaseId")],
    );
    const row = rows[0];
    return row === undefined ? null : mapRelease(row);
  };

  const findBySourceCode = async (tenantId: string, sourceCode: string): Promise<Release | null> => {
    const tenant = assertTenantInScope(tenantId, options, "tenantId");
    await openScope(executor, options);
    const rows = await queryRows<PgRow>(
      executor,
      `SELECT ${RELEASE_COLUMNS.join(", ")} FROM releases WHERE tenant_id = $1 AND source_code = $2 ORDER BY id ASC LIMIT 1`,
      [tenant, requireBoundedText(sourceCode, "sourceCode", 64)],
    );
    const row = rows[0];
    return row === undefined ? null : mapRelease(row);
  };

  const findBySourceUuid = async (tenantId: string, sourceUuid: string): Promise<Release | null> => {
    const tenant = assertTenantInScope(tenantId, options, "tenantId");
    await openScope(executor, options);
    const rows = await queryRows<PgRow>(
      executor,
      `SELECT ${RELEASE_COLUMNS.join(", ")} FROM releases WHERE tenant_id = $1 AND source_uuid = $2 ORDER BY id ASC LIMIT 1`,
      [tenant, requireUuid(sourceUuid, "sourceUuid")],
    );
    const row = rows[0];
    return row === undefined ? null : mapRelease(row);
  };

  const listByTenant = async (tenantId: string): Promise<readonly Release[]> => {
    const tenant = assertTenantInScope(tenantId, options, "tenantId");
    await openScope(executor, options);
    const rows = await queryRows<PgRow>(
      executor,
      `SELECT ${RELEASE_COLUMNS.join(", ")} FROM releases WHERE tenant_id = $1 ORDER BY created_at ASC, id ASC`,
      [tenant],
    );
    return Object.freeze(rows.map((row) => mapRelease(row)));
  };

  const listByClient = async (clientId: string): Promise<readonly Release[]> => {
    const client = requireUuid(clientId, "clientId");
    await openScope(executor, Object.freeze({ ...options, clientId: client }));
    const rows = await queryRows<PgRow>(
      executor,
      `SELECT ${RELEASE_COLUMNS.join(", ")} FROM releases WHERE tenant_id = $1 AND client_id = $2 ORDER BY created_at ASC, id ASC`,
      [options.tenantId, client],
    );
    return Object.freeze(rows.map((row) => mapRelease(row)));
  };

  const insert = async (record: Release): Promise<void> => {
    assertTenantInScope(record.tenantId, options, "release.tenantId");
    await openScope(executor, options);
    await executeStatement(executor, INSERT_RELEASE_SQL, valuesOf(RELEASE_COLUMNS, releaseValues(record)));
  };

  const save = async (record: Release, expectedVersion: bigint): Promise<void> => {
    assertTenantInScope(record.tenantId, options, "release.tenantId");
    await openScope(executor, options);
    await executeVersioned(
      executor,
      UPDATE_RELEASE_SQL,
      [record.tenantId, record.id, ...valuesOf(RELEASE_UPDATE_COLUMNS, releaseValues(record)), expectedVersion],
      "release.version",
    );
  };

  return Object.freeze({ findById, findBySourceCode, findBySourceUuid, listByTenant, listByClient, insert, save });
}

const ASSIGNMENT_COLUMNS = Object.freeze([
  "id", "tenant_id", "version", "created_at", "updated_at",
  "basis_kind", "basis_id", "client_id", "system_id", "release_id", "assigned_at", "assigned_by",
] as const);

const ASSIGNMENT_UPDATE_COLUMNS = Object.freeze(
  ASSIGNMENT_COLUMNS.filter((column) => column !== "id" && column !== "tenant_id" && column !== "created_at"),
);

const INSERT_ASSIGNMENT_SQL = buildInsert("release_assignments", ASSIGNMENT_COLUMNS);
const UPDATE_ASSIGNMENT_SQL = buildVersionedUpdate("release_assignments", ASSIGNMENT_UPDATE_COLUMNS);

function assignmentValues(record: ReleaseAssignment): Readonly<Record<string, unknown>> {
  return {
    id: requireUuid(record.id, "assignment.id"),
    tenant_id: requireUuid(record.tenantId, "assignment.tenantId"),
    version: record.version,
    created_at: record.assignedAt,
    updated_at: record.assignedAt,
    basis_kind: requireBoundedText(record.basisKind, "assignment.basisKind", 16),
    basis_id: requireUuid(record.basisId, "assignment.basisId"),
    client_id: requireUuid(record.clientId, "assignment.clientId"),
    system_id: requireUuid(record.systemId, "assignment.systemId"),
    release_id: requireUuid(record.releaseId, "assignment.releaseId"),
    assigned_at: record.assignedAt,
    assigned_by: requireUuid(record.assignedBy, "assignment.assignedBy"),
  };
}

function mapAssignment(row: PgRow): ReleaseAssignment {
  return Object.freeze({
    id: requireUuid(row["id"], "assignment.id"),
    tenantId: requireUuid(row["tenant_id"], "assignment.tenant_id"),
    basisKind: asText(row["basis_kind"], "basis_kind") as ReleaseBasisKind,
    basisId: requireUuid(row["basis_id"], "basis_id"),
    clientId: requireUuid(row["client_id"], "client_id"),
    systemId: requireUuid(row["system_id"], "system_id"),
    releaseId: requireUuid(row["release_id"], "release_id"),
    assignedAt: asUtcTimestamp(row["assigned_at"], "assigned_at"),
    assignedBy: requireUuid(row["assigned_by"], "assigned_by"),
    version: asBigIntValue(row["version"], "version"),
  });
}

// START_CONTRACT: createReleaseAssignmentRepository
// INPUTS: Transaction-bound executor and repository scope.
// OUTPUTS: Current task/RFC assignment repository with versioned insert/save/remove.
// ERRORS: POSTGRESDELIVERY_* typed errors; zero versioned rows raise a version conflict.
// END_CONTRACT: createReleaseAssignmentRepository
export function createReleaseAssignmentRepository(
  executor: PgExecutor,
  options: ResolvedDeliveryOptions,
): ReleaseAssignmentRepository {
  const findCurrent = async (
    tenantId: string,
    basisKind: ReleaseBasisKind,
    basisId: string,
  ): Promise<ReleaseAssignment | null> => {
    const tenant = assertTenantInScope(tenantId, options, "tenantId");
    await openScope(executor, options);
    const rows = await queryRows<PgRow>(
      executor,
      `SELECT ${ASSIGNMENT_COLUMNS.join(", ")} FROM release_assignments WHERE tenant_id = $1 AND basis_kind = $2 AND basis_id = $3 LIMIT 1`,
      [tenant, requireBoundedText(basisKind, "basisKind", 16), requireUuid(basisId, "basisId")],
    );
    const row = rows[0];
    return row === undefined ? null : mapAssignment(row);
  };

  const listByRelease = async (tenantId: string, releaseId: string): Promise<readonly ReleaseAssignment[]> => {
    const tenant = assertTenantInScope(tenantId, options, "tenantId");
    await openScope(executor, options);
    const rows = await queryRows<PgRow>(
      executor,
      `SELECT ${ASSIGNMENT_COLUMNS.join(", ")} FROM release_assignments WHERE tenant_id = $1 AND release_id = $2 ORDER BY basis_kind ASC, basis_id ASC`,
      [tenant, requireUuid(releaseId, "releaseId")],
    );
    return Object.freeze(rows.map((row) => mapAssignment(row)));
  };

  const insert = async (record: ReleaseAssignment): Promise<void> => {
    assertTenantInScope(record.tenantId, options, "assignment.tenantId");
    await openScope(executor, options);
    await executeStatement(executor, INSERT_ASSIGNMENT_SQL, valuesOf(ASSIGNMENT_COLUMNS, assignmentValues(record)));
  };

  const save = async (record: ReleaseAssignment, expectedVersion: bigint): Promise<void> => {
    assertTenantInScope(record.tenantId, options, "assignment.tenantId");
    await openScope(executor, options);
    await executeVersioned(
      executor,
      UPDATE_ASSIGNMENT_SQL,
      [record.tenantId, record.id, ...valuesOf(ASSIGNMENT_UPDATE_COLUMNS, assignmentValues(record)), expectedVersion],
      "assignment.version",
    );
  };

  const remove = async (
    tenantId: string,
    basisKind: ReleaseBasisKind,
    basisId: string,
    expectedVersion: bigint,
  ): Promise<void> => {
    const tenant = assertTenantInScope(tenantId, options, "tenantId");
    await openScope(executor, options);
    const affected = await executeStatement(
      executor,
      "DELETE FROM release_assignments WHERE tenant_id = $1 AND basis_kind = $2 AND basis_id = $3 AND version = $4",
      [tenant, requireBoundedText(basisKind, "basisKind", 16), requireUuid(basisId, "basisId"), expectedVersion],
    );
    if (affected === 0) {
      const present = await queryRows<PgRow>(
        executor,
        "SELECT 1 AS present FROM release_assignments WHERE tenant_id = $1 AND basis_kind = $2 AND basis_id = $3 LIMIT 1",
        [tenant, basisKind, basisId],
      );
      if (present.length === 0) {
        failNotFound("releaseAssignment");
      }
      failVersionConflict("assignment.version");
    }
  };

  return Object.freeze({ findCurrent, listByRelease, insert, save, remove });
}

// START_CONTRACT: createReleaseHistoryRepository
// INPUTS: Transaction-bound executor and repository scope.
// OUTPUTS: Append-only release history ordered by revision (the release version).
// ERRORS: Duplicate revisions raise a policy violation; malformed entries raise invalid input.
// END_CONTRACT: createReleaseHistoryRepository
export function createReleaseHistoryRepository(
  executor: PgExecutor,
  options: ResolvedDeliveryOptions,
): ReleaseHistoryRepository {
  const listByRelease = async (tenantId: string, releaseId: string): Promise<readonly ReleaseHistoryEntry[]> => {
    assertTenantInScope(tenantId, options, "tenantId");
    await openScope(executor, options);
    const rows = await readHistoryRows(executor, tenantId, "release", releaseId);
    return Object.freeze(
      rows.map((row) => {
        const envelope = requireRecord(row.snapshot, "releaseHistory.snapshot");
        return Object.freeze({
          id: row.id,
          tenantId,
          releaseId,
          revision: row.revision,
          operation: (row.operation ?? "update") as ReleaseHistoryEntry["operation"],
          before: (envelope["before"] ?? null) as ReleaseSnapshot | null,
          after: envelope["after"] as ReleaseSnapshot,
          actorId: requireUuid(row.actorId, "releaseHistory.changed_by"),
          occurredAt: row.occurredAt,
        });
      }),
    );
  };

  const append = async (entry: ReleaseHistoryEntry): Promise<void> => {
    assertTenantInScope(entry.tenantId, options, "history.tenantId");
    await openScope(executor, options);
    await appendHistoryRow(executor, {
      id: entry.id,
      tenantId: entry.tenantId,
      entityKind: "release",
      entityId: entry.releaseId,
      revision: entry.revision,
      version: entry.revision,
      operation: entry.operation,
      actorId: entry.actorId,
      occurredAt: entry.occurredAt,
      snapshot: { before: entry.before, after: entry.after },
    });
  };

  return Object.freeze({ listByRelease, append });
}

// START_CONTRACT: createReleaseAssignmentHistoryRepository
// INPUTS: Transaction-bound executor and repository scope.
// OUTPUTS: Append-only periodic task/RFC release history ordered by per-basis sequence.
// ERRORS: Duplicate sequences raise a policy violation; malformed entries raise invalid input.
// END_CONTRACT: createReleaseAssignmentHistoryRepository
export function createReleaseAssignmentHistoryRepository(
  executor: PgExecutor,
  options: ResolvedDeliveryOptions,
): ReleaseAssignmentHistoryRepository {
  const listByBasis = async (
    tenantId: string,
    basisKind: ReleaseBasisKind,
    basisId: string,
  ): Promise<readonly ReleaseAssignmentHistoryEntry[]> => {
    assertTenantInScope(tenantId, options, "tenantId");
    await openScope(executor, options);
    const rows = await readHistoryRows(executor, tenantId, "releaseAssignment", basisId, {
      path: "basisKind",
      value: basisKind,
    });
    return Object.freeze(
      rows.map((row) => {
        const envelope = requireRecord(row.snapshot, "releaseAssignmentHistory.snapshot");
        return Object.freeze({
          id: row.id,
          tenantId,
          basisKind: envelope["basisKind"] as ReleaseBasisKind,
          basisId,
          clientId: requireUuid(envelope["clientId"], "history.clientId"),
          systemId: requireUuid(envelope["systemId"], "history.systemId"),
          releaseId: requireUuid(envelope["releaseId"], "history.releaseId"),
          period: asUtcTimestamp(envelope["period"], "history.period"),
          version: row.version,
          employeeId: envelope["employeeId"] === null || envelope["employeeId"] === undefined ? null : requireUuid(envelope["employeeId"], "history.employeeId"),
          registrarId: envelope["registrarId"] === null || envelope["registrarId"] === undefined ? null : requireUuid(envelope["registrarId"], "history.registrarId"),
          actorId: requireUuid(row.actorId, "releaseAssignmentHistory.changed_by"),
          recordedAt: row.occurredAt,
        });
      }),
    );
  };

  const append = async (entry: ReleaseAssignmentHistoryEntry): Promise<void> => {
    assertTenantInScope(entry.tenantId, options, "history.tenantId");
    await openScope(executor, options);
    await appendHistoryRow(executor, {
      id: entry.id,
      tenantId: entry.tenantId,
      entityKind: "releaseAssignment",
      entityId: entry.basisId,
      revision: entry.version,
      version: entry.version,
      operation: entry.basisKind,
      actorId: entry.actorId,
      occurredAt: entry.recordedAt,
      snapshot: {
        basisKind: entry.basisKind,
        releaseId: entry.releaseId,
        clientId: entry.clientId,
        systemId: entry.systemId,
        period: entry.period,
        employeeId: entry.employeeId,
        registrarId: entry.registrarId,
        recordedAt: entry.recordedAt,
      },
    });
  };

  return Object.freeze({ listByBasis, append });
}
