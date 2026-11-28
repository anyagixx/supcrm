// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Adapt M-024 problems, problem classes, one-to-one object links and append-only history to PostgreSQL.
// SCOPE: Problem/class repositories, source/solution link persistence, problem and link history repositories.
// DEPENDS: M-002 PgExecutor; M-060 problems/problem_classes/problem_object_links/history_entries; M-024 ports.
// LINKS: docs/modules/M-024.xml; docs/modules/M-062.xml; docs/verification/V-M-062.xml
// END_MODULE_CONTRACT

import type { PgExecutor, PgRow } from "../../foundation/index";
import type {
  Problem,
  ProblemClass,
  ProblemClassRepository,
  ProblemHistoryEntry,
  ProblemHistoryRepository,
  ProblemLinkHistoryEntry,
  ProblemLinkHistoryRepository,
  ProblemLinkKind,
  ProblemLinkObjectKind,
  ProblemLinkOwner,
  ProblemObjectLink,
  ProblemRepository,
  ProblemSnapshot,
  ProblemStatus,
  ProblemWriteOperation,
} from "../../../../domain/src/problems/index";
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
  openScope,
  queryRows,
  requireBoundedText,
  requireOptionalUuid,
  requireRecord,
  requireUuid,
  valuesOf,
  type ResolvedDeliveryOptions,
} from "./sql";

export const PROBLEM_COLUMNS = Object.freeze([
  "id", "tenant_id", "version", "created_at", "updated_at",
  "source_uuid", "source_ref", "human_number", "is_deleted", "deleted_at", "deleted_by",
  "number", "name", "description", "solution_description", "comment",
  "system_id", "owner_employee_id", "client_id", "class_id", "status",
] as const);

const PROBLEM_UPDATE_COLUMNS = Object.freeze(
  PROBLEM_COLUMNS.filter((column) => column !== "id" && column !== "tenant_id" && column !== "created_at"),
);

export const INSERT_PROBLEM_SQL = buildInsert("problems", PROBLEM_COLUMNS);
export const UPDATE_PROBLEM_SQL = buildVersionedUpdate("problems", PROBLEM_UPDATE_COLUMNS);

function problemValues(record: Problem): Readonly<Record<string, unknown>> {
  return {
    id: requireUuid(record.id, "problem.id"),
    tenant_id: requireUuid(record.tenantId, "problem.tenantId"),
    version: record.version,
    created_at: record.createdAt,
    updated_at: record.updatedAt,
    source_uuid: requireOptionalUuid(record.sourceUuid, "problem.sourceUuid"),
    source_ref: null,
    human_number: null,
    is_deleted: record.isDeleted,
    deleted_at: record.deletedAt,
    deleted_by: requireOptionalUuid(record.deletedBy, "problem.deletedBy"),
    number: requireBoundedText(record.number, "problem.number", 32),
    name: requireBoundedText(record.name, "problem.name", 300),
    description: record.description,
    solution_description: record.solutionDescription,
    comment: record.comment,
    system_id: requireUuid(record.systemId, "problem.systemId"),
    owner_employee_id: requireUuid(record.ownerEmployeeId, "problem.ownerEmployeeId"),
    client_id: requireUuid(record.clientId, "problem.clientId"),
    class_id: requireUuid(record.classId, "problem.classId"),
    status: requireBoundedText(record.status, "problem.status", 64),
  };
}

function mapProblem(row: PgRow, source: ProblemObjectLink | null, solution: ProblemObjectLink | null): Problem {
  return Object.freeze({
    id: requireUuid(row["id"], "problem.id"),
    tenantId: requireUuid(row["tenant_id"], "problem.tenant_id"),
    number: asText(row["number"], "number"),
    sourceUuid: asOptionalText(row["source_uuid"]),
    name: asText(row["name"], "name"),
    description: asText(row["description"], "description"),
    solutionDescription: asText(row["solution_description"], "solution_description"),
    comment: asText(row["comment"], "comment"),
    systemId: requireUuid(row["system_id"], "system_id"),
    ownerEmployeeId: requireUuid(row["owner_employee_id"], "owner_employee_id"),
    clientId: requireUuid(row["client_id"], "client_id"),
    classId: requireUuid(row["class_id"], "class_id"),
    status: asText(row["status"], "status") as ProblemStatus,
    source,
    solution,
    version: asBigIntValue(row["version"], "version"),
    isDeleted: asBoolean(row["is_deleted"], "is_deleted"),
    deletedAt: asOptionalUtcTimestamp(row["deleted_at"], "deleted_at"),
    deletedBy: asOptionalText(row["deleted_by"]),
    createdAt: asUtcTimestamp(row["created_at"], "created_at"),
    updatedAt: asUtcTimestamp(row["updated_at"], "updated_at"),
  });
}

function mapObjectLink(row: PgRow): ProblemObjectLink {
  return Object.freeze({
    objectKind: asText(row["object_kind"], "object_kind") as ProblemLinkObjectKind,
    objectId: requireUuid(row["object_id"], "object_id"),
    linkedAt: asUtcTimestamp(row["linked_at"], "linked_at"),
    linkedBy: requireUuid(row["linked_by"], "linked_by"),
  });
}

async function loadLinks(
  executor: PgExecutor,
  tenantId: string,
  problemIds: readonly string[],
): Promise<ReadonlyMap<string, { source: ProblemObjectLink | null; solution: ProblemObjectLink | null }>> {
  const result = new Map<string, { source: ProblemObjectLink | null; solution: ProblemObjectLink | null }>();
  for (const problemId of problemIds) {
    result.set(problemId, { source: null, solution: null });
  }
  if (problemIds.length === 0) {
    return result;
  }
  const rows = await queryRows<PgRow>(
    executor,
    "SELECT problem_id, link_kind, object_kind, object_id, linked_at, linked_by FROM problem_object_links WHERE tenant_id = $1 AND problem_id = ANY($2::uuid[]) ORDER BY problem_id ASC, link_kind ASC",
    [tenantId, problemIds],
  );
  for (const row of rows) {
    const entry = result.get(asText(row["problem_id"], "problem_id"));
    if (entry === undefined) {
      continue;
    }
    const kind = asText(row["link_kind"], "link_kind");
    if (kind === "source") {
      entry.source = mapObjectLink(row);
    } else if (kind === "solution") {
      entry.solution = mapObjectLink(row);
    }
  }
  return result;
}

async function replaceLinks(executor: PgExecutor, record: Problem): Promise<void> {
  const tenantId = requireUuid(record.tenantId, "problem.tenantId");
  const problemId = requireUuid(record.id, "problem.id");
  await executeStatement(executor, "DELETE FROM problem_object_links WHERE tenant_id = $1 AND problem_id = $2", [tenantId, problemId]);
  for (const [kind, link] of [
    ["source", record.source],
    ["solution", record.solution],
  ] as const) {
    if (link === null) {
      continue;
    }
    await executeStatement(
      executor,
      "INSERT INTO problem_object_links (tenant_id, problem_id, link_kind, object_kind, object_id, linked_at, linked_by) VALUES ($1, $2, $3, $4, $5, $6, $7)",
      [
        tenantId,
        problemId,
        kind,
        requireBoundedText(link.objectKind, "problem.link.objectKind", 32),
        requireUuid(link.objectId, "problem.link.objectId"),
        link.linkedAt,
        requireUuid(link.linkedBy, "problem.link.linkedBy"),
      ],
    );
  }
}

// START_CONTRACT: createProblemRepository
// INPUTS: Transaction-bound executor and repository scope.
// OUTPUTS: ProblemRepository with one-to-one source/solution links and optimistic versions.
// ERRORS: POSTGRESDELIVERY_* typed errors; zero versioned rows raise a version conflict.
// END_CONTRACT: createProblemRepository
export function createProblemRepository(
  executor: PgExecutor,
  options: ResolvedDeliveryOptions,
): ProblemRepository {
  const hydrate = async (rows: readonly PgRow[]): Promise<readonly Problem[]> => {
    const links = await loadLinks(executor, options.tenantId, rows.map((row) => asText(row["id"], "id")));
    return Object.freeze(
      rows.map((row) => {
        const link = links.get(asText(row["id"], "id"));
        return mapProblem(row, link?.source ?? null, link?.solution ?? null);
      }),
    );
  };

  const findById = async (id: string): Promise<Problem | null> => {
    await openScope(executor, options);
    const rows = await queryRows<PgRow>(
      executor,
      `SELECT ${PROBLEM_COLUMNS.join(", ")} FROM problems WHERE tenant_id = $1 AND id = $2 LIMIT 1`,
      [options.tenantId, requireUuid(id, "problemId")],
    );
    const hydrated = await hydrate(rows);
    return hydrated[0] ?? null;
  };

  const findByNumber = async (tenantId: string, number: string): Promise<Problem | null> => {
    const tenant = assertTenantInScope(tenantId, options, "tenantId");
    await openScope(executor, options);
    const rows = await queryRows<PgRow>(
      executor,
      `SELECT ${PROBLEM_COLUMNS.join(", ")} FROM problems WHERE tenant_id = $1 AND number = $2 ORDER BY id ASC LIMIT 1`,
      [tenant, requireBoundedText(number, "number", 32)],
    );
    const hydrated = await hydrate(rows);
    return hydrated[0] ?? null;
  };

  const findBySourceUuid = async (tenantId: string, sourceUuid: string): Promise<Problem | null> => {
    const tenant = assertTenantInScope(tenantId, options, "tenantId");
    await openScope(executor, options);
    const rows = await queryRows<PgRow>(
      executor,
      `SELECT ${PROBLEM_COLUMNS.join(", ")} FROM problems WHERE tenant_id = $1 AND source_uuid = $2 ORDER BY id ASC LIMIT 1`,
      [tenant, requireUuid(sourceUuid, "sourceUuid")],
    );
    const hydrated = await hydrate(rows);
    return hydrated[0] ?? null;
  };

  const findLinkOwner = async (input: {
    readonly tenantId: string;
    readonly linkKind: ProblemLinkKind;
    readonly objectKind: ProblemLinkObjectKind;
    readonly objectId: string;
  }): Promise<ProblemLinkOwner | null> => {
    const tenant = assertTenantInScope(input.tenantId, options, "tenantId");
    await openScope(executor, options);
    const rows = await queryRows<PgRow>(
      executor,
      "SELECT problem_id, link_kind, object_kind, object_id, linked_at, linked_by FROM problem_object_links WHERE tenant_id = $1 AND link_kind = $2 AND object_kind = $3 AND object_id = $4 ORDER BY problem_id ASC LIMIT 1",
      [
        tenant,
        requireBoundedText(input.linkKind, "linkKind", 32),
        requireBoundedText(input.objectKind, "objectKind", 32),
        requireUuid(input.objectId, "objectId"),
      ],
    );
    const row = rows[0];
    if (row === undefined) {
      return null;
    }
    return Object.freeze({
      problemId: requireUuid(row["problem_id"], "problem_id"),
      tenantId: tenant,
      linkKind: asText(row["link_kind"], "link_kind") as ProblemLinkKind,
      link: mapObjectLink(row),
    });
  };

  const listByTenant = async (tenantId: string): Promise<readonly Problem[]> => {
    const tenant = assertTenantInScope(tenantId, options, "tenantId");
    await openScope(executor, options);
    const rows = await queryRows<PgRow>(
      executor,
      `SELECT ${PROBLEM_COLUMNS.join(", ")} FROM problems WHERE tenant_id = $1 ORDER BY created_at ASC, id ASC`,
      [tenant],
    );
    return hydrate(rows);
  };

  const listByClient = async (clientId: string): Promise<readonly Problem[]> => {
    const client = requireUuid(clientId, "clientId");
    await openScope(executor, Object.freeze({ ...options, clientId: client }));
    const rows = await queryRows<PgRow>(
      executor,
      `SELECT ${PROBLEM_COLUMNS.join(", ")} FROM problems WHERE tenant_id = $1 AND client_id = $2 ORDER BY created_at ASC, id ASC`,
      [options.tenantId, client],
    );
    return hydrate(rows);
  };

  const countByClass = async (tenantId: string, classId: string): Promise<number> => {
    const tenant = assertTenantInScope(tenantId, options, "tenantId");
    await openScope(executor, options);
    const rows = await queryRows<PgRow>(
      executor,
      "SELECT COUNT(*) AS total FROM problems WHERE tenant_id = $1 AND class_id = $2",
      [tenant, requireUuid(classId, "classId")],
    );
    return Number(asBigIntValue(rows[0]?.["total"] ?? 0n, "total"));
  };

  const insert = async (record: Problem): Promise<void> => {
    assertTenantInScope(record.tenantId, options, "problem.tenantId");
    await openScope(executor, options);
    await executeStatement(executor, INSERT_PROBLEM_SQL, valuesOf(PROBLEM_COLUMNS, problemValues(record)));
    await replaceLinks(executor, record);
  };

  const save = async (record: Problem, expectedVersion: bigint): Promise<void> => {
    assertTenantInScope(record.tenantId, options, "problem.tenantId");
    await openScope(executor, options);
    await executeVersioned(
      executor,
      UPDATE_PROBLEM_SQL,
      [record.tenantId, record.id, ...valuesOf(PROBLEM_UPDATE_COLUMNS, problemValues(record)), expectedVersion],
      "problem.version",
    );
    await replaceLinks(executor, record);
  };

  return Object.freeze({
    findById,
    findByNumber,
    findBySourceUuid,
    findLinkOwner,
    listByTenant,
    listByClient,
    countByClass,
    insert,
    save,
  });
}

const PROBLEM_CLASS_COLUMNS = Object.freeze([
  "id", "tenant_id", "version", "created_at", "updated_at",
  "is_deleted", "deleted_at", "deleted_by", "code", "name", "parent_id",
] as const);

const PROBLEM_CLASS_UPDATE_COLUMNS = Object.freeze(
  PROBLEM_CLASS_COLUMNS.filter((column) => column !== "id" && column !== "tenant_id" && column !== "created_at"),
);

const INSERT_PROBLEM_CLASS_SQL = buildInsert("problem_classes", PROBLEM_CLASS_COLUMNS);
const UPDATE_PROBLEM_CLASS_SQL = buildVersionedUpdate("problem_classes", PROBLEM_CLASS_UPDATE_COLUMNS);

function mapProblemClass(row: PgRow): ProblemClass {
  return Object.freeze({
    id: requireUuid(row["id"], "problemClass.id"),
    tenantId: requireUuid(row["tenant_id"], "problemClass.tenant_id"),
    code: asText(row["code"], "code"),
    name: asText(row["name"], "name"),
    parentId: asOptionalText(row["parent_id"]),
    version: asBigIntValue(row["version"], "version"),
    isDeleted: asBoolean(row["is_deleted"], "is_deleted"),
    deletedAt: asOptionalUtcTimestamp(row["deleted_at"], "deleted_at"),
    deletedBy: asOptionalText(row["deleted_by"]),
    createdAt: asUtcTimestamp(row["created_at"], "created_at"),
    updatedAt: asUtcTimestamp(row["updated_at"], "updated_at"),
  });
}

// START_CONTRACT: createProblemClassRepository
// INPUTS: Transaction-bound executor and repository scope.
// OUTPUTS: ProblemClassRepository preserving the hierarchy parent and optimistic versions.
// ERRORS: POSTGRESDELIVERY_* typed errors; zero versioned rows raise a version conflict.
// END_CONTRACT: createProblemClassRepository
export function createProblemClassRepository(
  executor: PgExecutor,
  options: ResolvedDeliveryOptions,
): ProblemClassRepository {
  const findById = async (id: string): Promise<ProblemClass | null> => {
    await openScope(executor, options);
    const rows = await queryRows<PgRow>(
      executor,
      `SELECT ${PROBLEM_CLASS_COLUMNS.join(", ")} FROM problem_classes WHERE tenant_id = $1 AND id = $2 LIMIT 1`,
      [options.tenantId, requireUuid(id, "classId")],
    );
    const row = rows[0];
    return row === undefined ? null : mapProblemClass(row);
  };

  const findByCode = async (tenantId: string, code: string): Promise<ProblemClass | null> => {
    const tenant = assertTenantInScope(tenantId, options, "tenantId");
    await openScope(executor, options);
    const rows = await queryRows<PgRow>(
      executor,
      `SELECT ${PROBLEM_CLASS_COLUMNS.join(", ")} FROM problem_classes WHERE tenant_id = $1 AND code = $2 ORDER BY id ASC LIMIT 1`,
      [tenant, requireBoundedText(code, "code", 32)],
    );
    const row = rows[0];
    return row === undefined ? null : mapProblemClass(row);
  };

  const listByTenant = async (tenantId: string): Promise<readonly ProblemClass[]> => {
    const tenant = assertTenantInScope(tenantId, options, "tenantId");
    await openScope(executor, options);
    const rows = await queryRows<PgRow>(
      executor,
      `SELECT ${PROBLEM_CLASS_COLUMNS.join(", ")} FROM problem_classes WHERE tenant_id = $1 ORDER BY code ASC, id ASC`,
      [tenant],
    );
    return Object.freeze(rows.map((row) => mapProblemClass(row)));
  };

  const insert = async (record: ProblemClass): Promise<void> => {
    assertTenantInScope(record.tenantId, options, "problemClass.tenantId");
    await openScope(executor, options);
    await executeStatement(executor, INSERT_PROBLEM_CLASS_SQL, valuesOf(PROBLEM_CLASS_COLUMNS, {
      id: requireUuid(record.id, "problemClass.id"),
      tenant_id: requireUuid(record.tenantId, "problemClass.tenantId"),
      version: record.version,
      created_at: record.createdAt,
      updated_at: record.updatedAt ?? record.createdAt,
      is_deleted: record.isDeleted,
      deleted_at: record.deletedAt,
      deleted_by: requireOptionalUuid(record.deletedBy, "problemClass.deletedBy"),
      code: requireBoundedText(record.code, "problemClass.code", 32),
      name: requireBoundedText(record.name, "problemClass.name", 128),
      parent_id: requireOptionalUuid(record.parentId, "problemClass.parentId"),
    }));
  };

  const save = async (record: ProblemClass, expectedVersion: bigint): Promise<void> => {
    assertTenantInScope(record.tenantId, options, "problemClass.tenantId");
    await openScope(executor, options);
    await executeVersioned(
      executor,
      UPDATE_PROBLEM_CLASS_SQL,
      [
        record.tenantId,
        record.id,
        ...valuesOf(PROBLEM_CLASS_UPDATE_COLUMNS, {
          version: record.version,
          updated_at: record.updatedAt ?? record.createdAt,
          is_deleted: record.isDeleted,
          deleted_at: record.deletedAt,
          deleted_by: requireOptionalUuid(record.deletedBy, "problemClass.deletedBy"),
          code: requireBoundedText(record.code, "problemClass.code", 32),
          name: requireBoundedText(record.name, "problemClass.name", 128),
          parent_id: requireOptionalUuid(record.parentId, "problemClass.parentId"),
        }),
        expectedVersion,
      ],
      "problemClass.version",
    );
  };

  return Object.freeze({ findById, findByCode, listByTenant, insert, save });
}

// START_CONTRACT: createProblemHistoryRepository
// INPUTS: Transaction-bound executor and repository scope.
// OUTPUTS: Append-only problem history ordered by revision with before/after snapshots.
// ERRORS: Duplicate revisions raise a policy violation; malformed entries raise invalid input.
// END_CONTRACT: createProblemHistoryRepository
export function createProblemHistoryRepository(
  executor: PgExecutor,
  options: ResolvedDeliveryOptions,
): ProblemHistoryRepository {
  const listByProblem = async (tenantId: string, problemId: string): Promise<readonly ProblemHistoryEntry[]> => {
    assertTenantInScope(tenantId, options, "tenantId");
    await openScope(executor, options);
    const rows = await readHistoryRows(executor, tenantId, "problem", problemId);
    return Object.freeze(
      rows.map((row) => {
        const envelope = requireRecord(row.snapshot, "problemHistory.snapshot");
        return Object.freeze({
          id: row.id,
          tenantId,
          problemId,
          revision: Number(row.revision),
          version: row.version,
          operation: (row.operation ?? "update") as ProblemWriteOperation,
          actorId: requireUuid(row.actorId, "problemHistory.changed_by"),
          occurredAt: row.occurredAt,
          statusBefore: (envelope["statusBefore"] ?? null) as ProblemStatus | null,
          statusAfter: envelope["statusAfter"] as ProblemStatus,
          before: (envelope["before"] ?? null) as ProblemSnapshot | null,
          after: envelope["after"] as ProblemSnapshot,
        });
      }),
    );
  };

  const append = async (entry: ProblemHistoryEntry): Promise<void> => {
    assertTenantInScope(entry.tenantId, options, "history.tenantId");
    await openScope(executor, options);
    await appendHistoryRow(executor, {
      id: entry.id,
      tenantId: entry.tenantId,
      entityKind: "problem",
      entityId: entry.problemId,
      revision: BigInt(entry.revision),
      version: entry.version,
      operation: entry.operation,
      actorId: entry.actorId,
      occurredAt: entry.occurredAt,
      snapshot: {
        statusBefore: entry.statusBefore,
        statusAfter: entry.statusAfter,
        before: entry.before,
        after: entry.after,
      },
    });
  };

  return Object.freeze({ listByProblem, append });
}

// START_CONTRACT: createProblemLinkHistoryRepository
// INPUTS: Transaction-bound executor and repository scope.
// OUTPUTS: Append-only per-problem source/solution replacement history ordered by revision.
// ERRORS: Duplicate revisions raise a policy violation; malformed entries raise invalid input.
// END_CONTRACT: createProblemLinkHistoryRepository
export function createProblemLinkHistoryRepository(
  executor: PgExecutor,
  options: ResolvedDeliveryOptions,
): ProblemLinkHistoryRepository {
  const listByProblem = async (tenantId: string, problemId: string): Promise<readonly ProblemLinkHistoryEntry[]> => {
    assertTenantInScope(tenantId, options, "tenantId");
    await openScope(executor, options);
    const rows = await readHistoryRows(executor, tenantId, "problemLink", problemId);
    return Object.freeze(
      rows.map((row) => {
        const envelope = requireRecord(row.snapshot, "problemLinkHistory.snapshot");
        return Object.freeze({
          id: row.id,
          tenantId,
          problemId,
          revision: Number(row.revision),
          linkKind: envelope["linkKind"] as ProblemLinkHistoryEntry["linkKind"],
          change: envelope["change"] as ProblemLinkHistoryEntry["change"],
          previous: (envelope["previous"] ?? null) as ProblemObjectLink | null,
          next: (envelope["next"] ?? null) as ProblemObjectLink | null,
          actorId: requireUuid(row.actorId, "problemLinkHistory.changed_by"),
          occurredAt: row.occurredAt,
          version: row.version,
        });
      }),
    );
  };

  const append = async (entry: ProblemLinkHistoryEntry): Promise<void> => {
    assertTenantInScope(entry.tenantId, options, "history.tenantId");
    await openScope(executor, options);
    await appendHistoryRow(executor, {
      id: entry.id,
      tenantId: entry.tenantId,
      entityKind: "problemLink",
      entityId: entry.problemId,
      revision: BigInt(entry.revision),
      version: entry.version,
      operation: entry.change,
      actorId: entry.actorId,
      occurredAt: entry.occurredAt,
      snapshot: {
        linkKind: entry.linkKind,
        change: entry.change,
        previous: entry.previous,
        next: entry.next,
      },
    });
  };

  return Object.freeze({ listByProblem, append });
}
