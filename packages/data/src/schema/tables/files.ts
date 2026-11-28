// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Define attachment metadata, revisions, extracted inline images and search documents.
// SCOPE: File metadata only; binary objects live in private object storage and never in PostgreSQL.
// DEPENDS: conventions.ts, seeds.ts, clients, workforce.
// LINKS: docs/modules/M-044.xml
// END_MODULE_CONTRACT

import { index, jsonb, pgTable, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import {
  baseColumns,
  countColumn,
  enumCheck,
  instantColumn,
  softDeleteColumns,
  updatedAtColumn,
} from "../conventions";
import {
  ATTACHED_FILE_TYPES,
  ATTACHMENT_OWNER_KINDS,
  FILE_STORAGE_METHODS,
} from "../../../../domain/src/files/index";
import { counterparties, clientEmployees } from "./clients";
import { employees } from "./workforce";

export const files = pgTable(
  "files",
  {
    ...baseColumns(),
    ...softDeleteColumns(),
    ownerKind: text("owner_kind").notNull(),
    ownerId: uuid("owner_id").notNull(),
    uuid: text("uuid").notNull(),
    filename: text("filename").notNull(),
    contentType: text("content_type").notNull(),
    sizeBytes: countColumn("size_bytes").notNull(),
    storageMethod: text("storage_method").notNull(),
    storageKey: text("storage_key").notNull(),
    checksumSha256: text("checksum_sha256").notNull(),
    fileType: text("file_type").notNull(),
    imageId: text("image_id"),
    sourceKey: text("source_key"),
    authorActorId: uuid("author_actor_id").notNull(),
    authorKind: text("author_kind").notNull(),
    authorEmployeeId: uuid("author_employee_id").references(() => employees.id, {
      onDelete: "set null",
    }),
    savedAt: instantColumn("saved_at").notNull(),
    virusScan: jsonb("virus_scan").notNull(),
  },
  (table) => [
    uniqueIndex("ux_files_tenant_uuid").on(table.tenantId, table.uuid),
    uniqueIndex("ux_files_tenant_source_key").on(table.tenantId, table.sourceKey),
    index("ix_files_owner").on(table.tenantId, table.ownerKind, table.ownerId),
    index("ix_files_tenant_saved").on(table.tenantId, table.savedAt),
    enumCheck("files", table.ownerKind, ATTACHMENT_OWNER_KINDS),
    enumCheck("files", table.storageMethod, FILE_STORAGE_METHODS),
    enumCheck("files", table.fileType, ATTACHED_FILE_TYPES),
  ],
);

export const fileRevisions = pgTable(
  "file_revisions",
  {
    ...baseColumns(),
    fileId: uuid("file_id")
      .notNull()
      .references(() => files.id, { onDelete: "cascade" }),
    revisionNumber: countColumn("revision_number").notNull(),
    sizeBytes: countColumn("size_bytes").notNull(),
    checksumSha256: text("checksum_sha256").notNull(),
    storageKey: text("storage_key").notNull(),
    authorActorId: uuid("author_actor_id").notNull(),
  },
  (table) => [
    uniqueIndex("ux_file_revisions").on(table.tenantId, table.fileId, table.revisionNumber),
  ],
);

export const fileExtractedImages = pgTable(
  "file_extracted_images",
  {
    ...baseColumns(),
    fileId: uuid("file_id")
      .notNull()
      .references(() => files.id, { onDelete: "cascade" }),
    imageId: text("image_id").notNull(),
    mediaType: text("media_type").notNull(),
    extension: text("extension").notNull(),
    sha256: text("sha256").notNull(),
    byteSize: countColumn("byte_size").notNull(),
    storageKey: text("storage_key").notNull(),
  },
  (table) => [
    uniqueIndex("ux_file_extracted_images").on(table.tenantId, table.fileId, table.imageId),
  ],
);

export const searchDocuments = pgTable(
  "search_documents",
  {
    ...baseColumns(),
    counterpartyId: uuid("counterparty_id").references(() => counterparties.id, {
      onDelete: "cascade",
    }),
    authorClientEmployeeId: uuid("author_client_employee_id").references(() => clientEmployees.id, {
      onDelete: "set null",
    }),
    sourceKind: text("source_kind").notNull(),
    sourceId: uuid("source_id").notNull(),
    ownerKind: text("owner_kind").notNull(),
    ownerId: uuid("owner_id").notNull(),
    title: text("title").notNull(),
    body: text("body").notNull(),
    updatedAt: updatedAtColumn(),
  },
  (table) => [
    uniqueIndex("ux_search_documents_source").on(table.tenantId, table.sourceKind, table.sourceId),
    index("ix_search_documents_counterparty").on(table.tenantId, table.counterpartyId),
    enumCheck("search_documents", table.ownerKind, ATTACHMENT_OWNER_KINDS),
  ],
);

