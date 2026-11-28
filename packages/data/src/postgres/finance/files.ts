// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Implement the M-044 attachment metadata and PostgreSQL full-text search storage ports.
// SCOPE: files/file_revisions CRUD with soft delete and version guards; search_documents upsert/removal and
//        tsvector/trigram candidate selection with caller-supplied permission predicates.
// DEPENDS: M-002 PgExecutor/UtcTimestamp; M-044 files ports; M-060 files/file_revisions/search_documents.
// LINKS: docs/modules/M-063.xml; docs/verification/V-M-063.xml
// END_MODULE_CONTRACT

// START_MODULE_MAP
// createAttachmentRepository -> AttachmentRepository over files + file_revisions
// createSearchRepository -> SearchRepository plus searchText FTS extension (websearch_to_tsquery)
// mapAttachment/mapRevision -> metadata-only conversion (bytes and credentials never enter the adapter)
// END_MODULE_MAP

// START_CHANGE_SUMMARY
// - Add attachment metadata CRUD with soft-delete tombstones and optimistic version guards.
// - Add search_documents upsert/removal and an FTS candidate query using the schema's simple tsvector index.
// - Permission filtering is only what the caller passes (tenant and counterparty); no policy is invented here.
// END_CHANGE_SUMMARY

import type {
  Attachment,
  AttachmentOwner,
  AttachmentOwnerKind,
  AttachmentRepository,
  AttachmentRevision,
  AttachedFileType,
  FileStorageMethod,
  FilesActorKind,
  SearchDocument,
  SearchRepository,
  SearchSourceKind,
} from "../../../../domain/src/files/index";
import type { UtcTimestamp } from "../../foundation/index";
import {
  financeNotFound,
  financeVersionConflict,
  invalidFinanceInput,
  logFinanceMarker,
  POSTGRES_FINANCE_LOG_MARKERS,
} from "./errors";
import {
  rowInteger,
  rowJson,
  rowString,
  rowStringOrNull,
  rowTimestamp,
  rowTimestampOrNull,
  type SqlRow,
} from "./mapping";
import {
  requireRecordId,
  resolveFinanceOptions,
  resolveScope,
  runInScope,
  type FinanceRepositoryOptions,
  type ResolvedFinanceOptions,
} from "./options";

const ATTACHMENT_COLUMNS = `id, tenant_id, uuid, owner_kind, owner_id, filename, content_type, size_bytes,
  storage_method, storage_key, checksum_sha256, file_type, image_id, source_key, author_actor_id,
  author_kind, author_employee_id, saved_at, virus_scan, deleted_at, deleted_by, version, created_at,
  updated_at`;

const REVISION_COLUMNS = `revision_number, size_bytes, checksum_sha256, storage_key, author_actor_id,
  created_at`;

const SEARCH_COLUMNS = `id, tenant_id, counterparty_id, source_kind, source_id, owner_kind, owner_id,
  title, body, updated_at`;

function ownerOf(row: SqlRow): AttachmentOwner {
  return {
    kind: rowString(row, "owner_kind") as AttachmentOwnerKind,
    id: rowString(row, "owner_id"),
  };
}

function mapRevision(row: SqlRow, attachment: {
  readonly filename: string;
  readonly contentType: string;
  readonly storageMethod: FileStorageMethod;
  readonly deletedAt: UtcTimestamp | null;
}): AttachmentRevision {
  const revisionNumber = rowInteger(row, "revision_number");
  return {
    version: BigInt(revisionNumber),
    action: revisionNumber <= 1 ? "created" : "updated",
    actorId: rowString(row, "author_actor_id"),
    at: rowTimestamp(row, "created_at"),
    filename: attachment.filename,
    contentType: attachment.contentType,
    sizeBytes: rowInteger(row, "size_bytes"),
    storageMethod: attachment.storageMethod,
    deletedAt: attachment.deletedAt,
  };
}

function mapAttachment(row: SqlRow, revisions: readonly SqlRow[]): Attachment {
  const deletedAt = rowTimestampOrNull(row, "deleted_at");
  const base = {
    id: rowString(row, "id"),
    tenantId: rowString(row, "tenant_id"),
    owner: ownerOf(row),
    uuid: rowString(row, "uuid"),
    filename: rowString(row, "filename"),
    contentType: rowString(row, "content_type"),
    sizeBytes: rowInteger(row, "size_bytes"),
    storageMethod: rowString(row, "storage_method") as FileStorageMethod,
    storageKey: rowString(row, "storage_key"),
    checksumSha256: rowString(row, "checksum_sha256"),
    fileType: rowString(row, "file_type") as AttachedFileType,
    imageId: rowStringOrNull(row, "image_id"),
    sourceKey: rowStringOrNull(row, "source_key"),
    authorActorId: rowString(row, "author_actor_id"),
    authorKind: rowString(row, "author_kind") as FilesActorKind,
    authorEmployeeId: rowStringOrNull(row, "author_employee_id"),
    savedAt: rowTimestamp(row, "saved_at"),
    virusScan: rowJson(row, "virus_scan") as Attachment["virusScan"],
    deletedAt,
    deletedByActorId: rowStringOrNull(row, "deleted_by"),
    version: BigInt(rowInteger(row, "version")),
    createdAt: rowTimestamp(row, "created_at"),
    updatedAt: rowTimestamp(row, "updated_at"),
  } satisfies Omit<Attachment, "revisions">;
  return {
    ...base,
    revisions: Object.freeze(revisions.map((revision) => mapRevision(revision, base))),
  };
}

function mapSearchDocument(row: SqlRow): SearchDocument {
  return {
    id: rowString(row, "id"),
    tenantId: rowString(row, "tenant_id"),
    counterpartyId: rowStringOrNull(row, "counterparty_id"),
    sourceKind: rowString(row, "source_kind") as SearchSourceKind,
    sourceId: rowString(row, "source_id"),
    owner: ownerOf(row),
    title: rowString(row, "title"),
    text: rowString(row, "body"),
    updatedAt: rowTimestamp(row, "updated_at"),
  };
}

async function loadRevisions(
  executor: import("../../foundation/index").PgExecutor,
  tenantId: string,
  fileId: string,
): Promise<readonly SqlRow[]> {
  const result = await executor.query<SqlRow>(
    `SELECT ${REVISION_COLUMNS} FROM file_revisions
      WHERE tenant_id = $1 AND file_id = $2
      ORDER BY revision_number ASC`,
    [tenantId, fileId],
  );
  return result.rows;
}

async function insertRevision(
  executor: import("../../foundation/index").PgExecutor,
  attachment: Attachment,
  revisionNumber: number,
): Promise<void> {
  await executor.query(
    `INSERT INTO file_revisions
      (id, tenant_id, version, created_at, updated_at, file_id, revision_number, size_bytes,
       checksum_sha256, storage_key, author_actor_id)
     VALUES (gen_random_uuid(), $1, 1, $2, $2, $3, $4, $5, $6, $7, $8)
     ON CONFLICT (tenant_id, file_id, revision_number) DO NOTHING`,
    [
      attachment.tenantId,
      attachment.updatedAt,
      attachment.id,
      revisionNumber,
      attachment.sizeBytes,
      attachment.checksumSha256,
      attachment.storageKey,
      attachment.authorActorId,
    ],
  );
}

// START_CONTRACT: createAttachmentRepository
// INPUTS: Injected client/executor and default tenant scope.
// OUTPUTS: AttachmentRepository with metadata-only records, soft deletion and optimistic versions.
// ERRORS: POSTGRESFINANCE_INVALID_INPUT/NOT_FOUND/VERSION_CONFLICT.
// END_CONTRACT: createAttachmentRepository
// START_BLOCK_ATTACHMENTS
export function createAttachmentRepository(
  rawOptions: FinanceRepositoryOptions,
): AttachmentRepository {
  const options: ResolvedFinanceOptions = resolveFinanceOptions(rawOptions);

  const readAttachment = async (
    executor: import("../../foundation/index").PgExecutor,
    tenantId: string,
    predicate: string,
    params: readonly unknown[],
  ): Promise<Attachment | null> => {
    const header = await executor.query<SqlRow>(
      `SELECT ${ATTACHMENT_COLUMNS} FROM files
        WHERE tenant_id = $1 AND ${predicate}
        ORDER BY saved_at ASC, id ASC LIMIT 1`,
      [tenantId, ...params],
    );
    const row = header.rows[0];
    if (row === undefined) {
      return null;
    }
    const id = rowString(row, "id");
    const revisions = await loadRevisions(executor, tenantId, id);
    return mapAttachment(row, revisions);
  };

  return Object.freeze({
    findById: async (id: string): Promise<Attachment | null> => {
      const scope = resolveScope(options);
      const attachmentId = requireRecordId(id, "id");
      return runInScope(options, scope, "read", (executor) =>
        readAttachment(executor, scope.tenantId, "id = $2", [attachmentId]),
      );
    },

    findByUuid: async (uuid: string): Promise<Attachment | null> => {
      const scope = resolveScope(options);
      const value = requireRecordId(uuid, "uuid");
      return runInScope(options, scope, "read", (executor) =>
        readAttachment(executor, scope.tenantId, "uuid = $2", [value]),
      );
    },

    findBySourceKey: async (input: {
      readonly tenantId: string;
      readonly owner: AttachmentOwner;
      readonly sourceKey: string;
    }): Promise<Attachment | null> => {
      const scope = resolveScope(options, input.tenantId);
      const sourceKey = requireRecordId(input.sourceKey, "sourceKey");
      return runInScope(options, scope, "read", (executor) =>
        readAttachment(executor, scope.tenantId, "owner_kind = $2 AND owner_id = $3 AND source_key = $4", [
          input.owner.kind,
          input.owner.id,
          sourceKey,
        ]),
      );
    },

    listByOwner: async (input: {
      readonly tenantId: string;
      readonly owner: AttachmentOwner;
      readonly includeDeleted: boolean;
    }): Promise<readonly Attachment[]> => {
      const scope = resolveScope(options, input.tenantId);
      return runInScope(options, scope, "read", async (executor) => {
        const headers = await executor.query<SqlRow>(
          `SELECT ${ATTACHMENT_COLUMNS} FROM files
            WHERE tenant_id = $1 AND owner_kind = $2 AND owner_id = $3
              AND ($4::boolean OR deleted_at IS NULL)
            ORDER BY saved_at DESC, id ASC`,
          [scope.tenantId, input.owner.kind, input.owner.id, input.includeDeleted],
        );
        const attachments: Attachment[] = [];
        for (const row of headers.rows) {
          const id = rowString(row, "id");
          const revisions = await loadRevisions(executor, scope.tenantId, id);
          attachments.push(mapAttachment(row, revisions));
        }
        return Object.freeze(attachments);
      });
    },

    insert: async (attachment: Attachment): Promise<void> => {
      const scope = resolveScope(options, attachment.tenantId);
      await runInScope(options, scope, "write", async (executor) => {
        await executor.query(
          `INSERT INTO files
            (id, tenant_id, version, created_at, updated_at, owner_kind, owner_id, uuid, filename,
             content_type, size_bytes, storage_method, storage_key, checksum_sha256, file_type, image_id,
             source_key, author_actor_id, author_kind, author_employee_id, saved_at, virus_scan,
             is_deleted, deleted_at, deleted_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22::jsonb,
                   $23,$24,$25)`,
          [
            requireRecordId(attachment.id, "attachment.id"),
            scope.tenantId,
            attachment.version,
            attachment.createdAt,
            attachment.updatedAt,
            attachment.owner.kind,
            attachment.owner.id,
            attachment.uuid,
            attachment.filename,
            attachment.contentType,
            attachment.sizeBytes,
            attachment.storageMethod,
            attachment.storageKey,
            attachment.checksumSha256,
            attachment.fileType,
            attachment.imageId,
            attachment.sourceKey,
            attachment.authorActorId,
            attachment.authorKind,
            attachment.authorEmployeeId,
            attachment.savedAt,
            JSON.stringify(attachment.virusScan),
            attachment.deletedAt !== null,
            attachment.deletedAt,
            attachment.deletedByActorId,
          ],
        );
        await insertRevision(executor, attachment, Number(attachment.version));
      });
    },

    save: async (attachment: Attachment, expectedVersion: bigint): Promise<void> => {
      const scope = resolveScope(options, attachment.tenantId);
      const id = requireRecordId(attachment.id, "attachment.id");
      if (typeof expectedVersion !== "bigint" || expectedVersion < 0n) {
        invalidFinanceInput("expectedVersion", "must be a non-negative bigint.");
      }
      await runInScope(options, scope, "write", async (executor) => {
        const updated = await executor.query(
          `UPDATE files SET version = $3, updated_at = $4, filename = $5, content_type = $6,
                  size_bytes = $7, storage_method = $8, storage_key = $9, checksum_sha256 = $10,
                  file_type = $11, image_id = $12, source_key = $13, author_actor_id = $14,
                  author_kind = $15, author_employee_id = $16, saved_at = $17, virus_scan = $18::jsonb,
                  is_deleted = $19, deleted_at = $20, deleted_by = $21
            WHERE tenant_id = $1 AND id = $2 AND version = $22`,
          [
            scope.tenantId,
            id,
            attachment.version,
            attachment.updatedAt,
            attachment.filename,
            attachment.contentType,
            attachment.sizeBytes,
            attachment.storageMethod,
            attachment.storageKey,
            attachment.checksumSha256,
            attachment.fileType,
            attachment.imageId,
            attachment.sourceKey,
            attachment.authorActorId,
            attachment.authorKind,
            attachment.authorEmployeeId,
            attachment.savedAt,
            JSON.stringify(attachment.virusScan),
            attachment.deletedAt !== null,
            attachment.deletedAt,
            attachment.deletedByActorId,
            expectedVersion,
          ],
        );
        if ((updated.rowCount ?? 0) === 0) {
          const exists = await executor.query<SqlRow>(
            "SELECT id FROM files WHERE tenant_id = $1 AND id = $2",
            [scope.tenantId, id],
          );
          if (exists.rows[0] === undefined) {
            financeNotFound("attachment");
          }
          financeVersionConflict("attachment");
        }
        await insertRevision(executor, attachment, Number(attachment.version));
      });
    },
  });
}
// END_BLOCK_ATTACHMENTS

export interface PostgresSearchRepository extends SearchRepository {
  /**
   * FTS candidate query. The caller passes the permission predicates (tenant and/or counterparty);
   * this adapter applies them verbatim and never derives authorization on its own.
   */
  readonly searchText: (input: {
    readonly tenantId?: string | undefined;
    readonly counterpartyId?: string | undefined;
    readonly sourceKinds?: readonly SearchSourceKind[] | undefined;
    readonly query: string;
    readonly limit: number;
  }) => Promise<readonly SearchDocument[]>;
}

const FTS_EXPRESSION =
  "to_tsvector('simple', coalesce(title, '') || ' ' || coalesce(body, ''))";

// START_CONTRACT: createSearchRepository
// INPUTS: Injected client/executor and default tenant scope.
// OUTPUTS: SearchRepository plus an FTS candidate extension using the schema's expression index.
// ERRORS: POSTGRESFINANCE_INVALID_INPUT for malformed ids/limits/queries.
// END_CONTRACT: createSearchRepository
// START_BLOCK_SEARCH
export function createSearchRepository(
  rawOptions: FinanceRepositoryOptions,
): PostgresSearchRepository {
  const options = resolveFinanceOptions(rawOptions);

  const list = async (
    executor: import("../../foundation/index").PgExecutor,
    filters: {
      readonly tenantId?: string | undefined;
      readonly counterpartyId?: string | undefined;
      readonly sourceKinds?: readonly SearchSourceKind[] | undefined;
      readonly limit: number;
      readonly query?: string | undefined;
    },
  ): Promise<readonly SearchDocument[]> => {
    if (!Number.isInteger(filters.limit) || filters.limit <= 0 || filters.limit > 1_000) {
      invalidFinanceInput("limit", "must be an integer from 1 through 1000.");
    }
    if (filters.tenantId === undefined && filters.counterpartyId === undefined) {
      invalidFinanceInput("tenantId", "must pass a tenant or counterparty permission predicate.");
    }
    const params: unknown[] = [];
    const clauses: string[] = [];
    let index = 1;
    if (filters.tenantId !== undefined) {
      clauses.push(`tenant_id = $${String(index)}::uuid`);
      params.push(filters.tenantId);
      index += 1;
    }
    if (filters.counterpartyId !== undefined) {
      clauses.push(`counterparty_id = $${String(index)}::uuid`);
      params.push(filters.counterpartyId);
      index += 1;
    }
    if (filters.sourceKinds !== undefined && filters.sourceKinds.length > 0) {
      clauses.push(`source_kind = ANY($${String(index)}::text[])`);
      params.push([...filters.sourceKinds]);
      index += 1;
    }
    if (filters.query !== undefined) {
      if (typeof filters.query !== "string" || filters.query.trim().length === 0) {
        invalidFinanceInput("query", "must be a non-empty search query.");
      }
      clauses.push(`${FTS_EXPRESSION} @@ websearch_to_tsquery('simple', $${String(index)})`);
      params.push(filters.query.trim());
      index += 1;
    }
    params.push(filters.limit);
    const order = filters.query === undefined
      ? "updated_at DESC, source_kind ASC, source_id ASC"
      : `ts_rank_cd(${FTS_EXPRESSION}, websearch_to_tsquery('simple', $${String(index - 1)})) DESC,
         updated_at DESC, source_kind ASC, source_id ASC`;
    const result = await executor.query<SqlRow>(
      `SELECT ${SEARCH_COLUMNS} FROM search_documents
        WHERE ${clauses.join(" AND ")}
        ORDER BY ${order}
        LIMIT $${String(index)}`,
      params,
    );
    return Object.freeze(result.rows.map(mapSearchDocument));
  };

  return Object.freeze({
    find: async (input: {
      readonly sourceKind: SearchSourceKind;
      readonly sourceId: string;
    }): Promise<SearchDocument | null> => {
      const scope = resolveScope(options);
      return runInScope(options, scope, "read", async (executor) => {
        const result = await executor.query<SqlRow>(
          `SELECT ${SEARCH_COLUMNS} FROM search_documents
            WHERE tenant_id = $1 AND source_kind = $2 AND source_id = $3`,
          [scope.tenantId, input.sourceKind, input.sourceId],
        );
        const row = result.rows[0];
        return row === undefined ? null : mapSearchDocument(row);
      });
    },

    listForSearch: async (input: {
      readonly tenantId?: string | undefined;
      readonly counterpartyId?: string | undefined;
      readonly sourceKinds?: readonly SearchSourceKind[] | undefined;
      readonly limit: number;
    }): Promise<readonly SearchDocument[]> => {
      const scope = resolveScope(options, input.tenantId);
      return runInScope(options, scope, "read", async (executor) => {
        const documents = await list(executor, {
          tenantId: input.tenantId,
          counterpartyId: input.counterpartyId,
          sourceKinds: input.sourceKinds,
          limit: input.limit,
        });
        return documents;
      });
    },

    upsert: async (document: SearchDocument): Promise<void> => {
      const scope = resolveScope(options, document.tenantId);
      await runInScope(options, scope, "write", async (executor) => {
        await executor.query(
          `INSERT INTO search_documents
            (id, tenant_id, version, created_at, updated_at, counterparty_id, author_client_employee_id,
             source_kind, source_id, owner_kind, owner_id, title, body)
           VALUES ($1,$2,1,now(),$3,$4,NULL,$5,$6,$7,$8,$9,$10)
           ON CONFLICT (tenant_id, source_kind, source_id)
           DO UPDATE SET title = EXCLUDED.title, body = EXCLUDED.body,
                         counterparty_id = EXCLUDED.counterparty_id,
                         updated_at = EXCLUDED.updated_at, version = search_documents.version + 1`,
          [
            requireRecordId(document.id, "document.id"),
            scope.tenantId,
            document.updatedAt,
            document.counterpartyId,
            document.sourceKind,
            document.sourceId,
            document.owner.kind,
            document.owner.id,
            document.title,
            document.text,
          ],
        );
      });
    },

    remove: async (input: {
      readonly sourceKind: SearchSourceKind;
      readonly sourceId: string;
    }): Promise<void> => {
      const scope = resolveScope(options);
      await runInScope(options, scope, "write", async (executor) => {
        await executor.query(
          "DELETE FROM search_documents WHERE tenant_id = $1 AND source_kind = $2 AND source_id = $3",
          [scope.tenantId, input.sourceKind, input.sourceId],
        );
      });
    },

    searchText: async (input: {
      readonly tenantId?: string | undefined;
      readonly counterpartyId?: string | undefined;
      readonly sourceKinds?: readonly SearchSourceKind[] | undefined;
      readonly query: string;
      readonly limit: number;
    }): Promise<readonly SearchDocument[]> => {
      const scope = resolveScope(options, input.tenantId);
      return runInScope(options, scope, "read", async (executor) => {
        const documents = await list(executor, {
          tenantId: input.tenantId,
          counterpartyId: input.counterpartyId,
          sourceKinds: input.sourceKinds,
          limit: input.limit,
          query: input.query,
        });
        logFinanceMarker(
          options.logger,
          POSTGRES_FINANCE_LOG_MARKERS.search,
          "FTS candidate query executed",
        );
        return documents;
      });
    },
  });
}
// END_BLOCK_SEARCH
