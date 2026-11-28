// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Store attachments, sanitize rich text, extract images and provide permission-aware full-text search.
// SCOPE: Tenant-scoped attachment aggregate derived from the SUP dump file-storage objects:
//        InformationRegister.ПрисоединенныеФайлы (dimensions ОбъектВладелец over
//        DocumentRef.Задание|Проект|Инцидент|ИсходящиеПисьма|Задача|Проблема|ОтчетОРаботе|
//        ТелефонныйЗвонок|ВходящиеПисьма and CatalogRef.Контрагенты|Сотрудники plus Идентификатор
//        v8:UUID; resources ИмяФайла xs:string and ДанныеФайла v8:ValueStorage; attributes ТипФайла
//        EnumRef.ТипыПрикрепленныхФайлов {ФайлСообщения, ФайлКартинкиСообщения, ДругойФайл,
//        ФайлРазговора}, ДатаСохранения xs:dateTime, ИдентификаторКартинки xs:string(10),
//        НомерЗадачи xs:string(11), ПометкаУдаления xs:boolean, СпособХраненияФайла
//        EnumRef.СпособыХраненияФайлов {НаДиске, ВБазе}, АвторФайла CatalogRef.Сотрудники and
//        ИдентификаторРаботы v8:UUID). Storage method comes from the canonical
//        Enum.СпособыХраненияФайлов mirrored from M-014; the dump read path defaults a blank
//        method to ВБазе. Owner kinds mirror the register's ОбъектВладелец type union; "comment" is
//        the derived owner for rich-text images extracted from Catalog.КомментарииИсполнителя /
//        КомментарииКлиента (their КартинкиКомментария {Имя, Значение} tabular section and
//        КомментарийHTML field). A conservative allowlist rich-text sanitizer keeps paragraphs and
//        basic emphasis and drops scripts, styles, event handlers, dangerous URLs and every image
//        tag; data-URI images are extracted into separately authorized attachment records with
//        ТипФайла=ФайлКартинкиСообщения and ИдентификаторКартинки, and are stripped from the
//        returned HTML. Attachment records keep only opaque storage keys, never bytes or
//        credentials; the sha256 checksum and byte size are verified on read. Deterministic
//        storage-key derivation, injected object storage, visibility/authorization and virus-scan
//        ports, canonical M-003 13-permission authorization, client counterparty isolation,
//        optimistic versioning with one immutable history snapshot per write, source-key/UUID
//        idempotent upserts, soft deletion with attribution, marker-only logging (never filenames,
//        bodies or payloads) and permission-filtered deterministic paginated search. Async
//        repository ports, transaction manager, clock, logger and id generator are injected;
//        in-memory adapters exist for tests. No direct PostgreSQL, driver or platform import
//        beyond safe crypto helpers.
// DEPENDS: M-002 Clock/DatabaseLogger/IdGenerator/UtcTimestamp conventions and toUtcTimestamp only;
//          M-003 canonical roles and the 13-permission vocabulary mirrored structurally so no
//          Node-only identity code enters this module; M-023 rich-text comments are the source of
//          comment text/images through the injected owner-visibility port and the search index
//          (never imported). Object storage, virus scanning, authorization rows, clock, id
//          generation and logging are injected by the composition root.
// LINKS: docs/modules/M-044.xml; docs/verification/V-M-044.xml; UC-019, ADR-1.
// END_MODULE_CONTRACT

// START_MODULE_MAP
// AttachmentService -> attachment aggregate write/read model, validation, idempotent upsert, soft deletion and history.
// FileDownloadService -> authorized byte retrieval with checksum and size verification (marker BLOCK_AUTHORIZE_DOWNLOAD/BLOCK_VERIFY_CHECKSUM).
// RichTextService -> allowlist HTML sanitization, plain-text extraction and inline-image extraction into separate attachments (marker BLOCK_SANITIZE_HTML).
// SearchService -> permission-filtered deterministic paginated full-text search over attachment/comment text.
// sanitizeRichText -> pure conservative allowlist sanitizer for the dump formatted-text fields.
// deriveStorageKey/deriveRichTextKey -> deterministic opaque object-storage keys.
// AttachmentRepository/SearchRepository -> async PostgreSQL-ready ports; records never hold bytes.
// ObjectStoragePort/VirusScanPort/FilesVisibilityPort -> injected storage, scanning and owner-authorization boundaries.
// FilesTransactionManager -> all-or-nothing write unit of work over the repositories.
// createInMemoryFilesStore -> deterministic test adapter with commit/rollback snapshots.
// createInMemoryObjectStorage/createInMemoryVirusScanPort/createInMemoryFilesVisibilityPort -> injected test adapters.
// createAttachmentService/createFileDownloadService/createRichTextService/createSearchService -> composed services.
// createFilesServices -> composition root returning all four services over one runtime and port set.
// END_MODULE_MAP

// START_CHANGE_SUMMARY
// 2026-11-28 | M-044 initial implementation. Dump evidence (read-only sup_conf_xml):
// - InformationRegister.ПрисоединенныеФайлы.xml: owner dimension over eleven reference types,
//   Идентификатор UUID, ИмяФайла/ДанныеФайла resources, ТипФайла, ДатаСохранения,
//   ИдентификаторКартинки (10 chars), НомерЗадачи, ПометкаУдаления, СпособХраненияФайла,
//   АвторФайла (Сотрудники) and ИдентификаторРаботы. RecordSetModule fills НомерЗадачи from
//   ОбъектВладелец.Номер/.Код. The list form stores/loads bytes from ДанныеФайла when the method is
//   ВБазе or the configured storage directory is empty, otherwise from
//   КаталогХраненияФайлов\<НомерЗадачи>\<ИмяФайла> with (N) collision suffixes; a blank method is
//   read as ВБазе; save stamps ДатаСохранения=ТекущаяДата(), АвторФайла=current employee and a
//   fresh UUID; the list form toggles ПометкаУдаления.
// - Enums/СпособыХраненияФайлов.xml: exactly НаДиске (dff044a9-…) and ВБазе (86e5f198-…);
//   Constants/СпособХраненияФайлов.xml types the system-wide default. M-014 mirrors the same two
//   canonical values.
// - Enums/ТипыПрикрепленныхФайлов.xml: ФайлСообщения, ФайлКартинкиСообщения, ДругойФайл,
//   ФайлРазговора.
// - CommonModules/РаботаСПочтой: HTML message images are written as ПрисоединенныеФайлы rows with
//   ТипФайла=ФайлКартинкиСообщения, a fresh UUID, ИдентификаторКартинки=the inline content id and
//   ДанныеФайла=ХранилищеЗначения; the HTML is rewritten to reference the stored data. This module
//   applies the same rule to data-URI images found in rich text.
// - Catalogs/КомментарииИсполнителя: Комментарий v8:ValueStorage, КомментарийHTML xs:string,
//   КомментарийТекст plain text and КартинкиКомментария {Имя, Значение}; the form derives
//   КартинкиКомментария from ПолучитьHTML and restores them with УстановитьHTML.
// Implementation notes: MIME/content type is derived deterministically from the filename extension
// because the dump stores only ИмяФайла (no MIME field). Attachment bytes live only in the injected
// object-storage port; records keep storage keys, checksum and size. Storage methods are represented
// by the same opaque key in both modes (the КаталогХраненияФайлов\<НомерЗадачи>\<ИмяФайла> layout and
// its (N) collision suffixes are a storage-adapter concern). Rich-text HTML is stored as an object and
// only its opaque reference is returned. Parsed constructor/timestamp defaults follow the dump, not
// invented fields.
// END_CHANGE_SUMMARY

import { createHash, randomUUID } from "node:crypto";
import {
  toUtcTimestamp,
  type Clock,
  type DatabaseLogger,
  type IdGenerator,
  type UtcTimestamp,
} from "../../../data/src/foundation/index";

// ---------------------------------------------------------------------------
// Typed errors
// ---------------------------------------------------------------------------

export type FilesRichTextSearchErrorCode =
  | "FILESRICHTEXTSEARCH_INVALID_INPUT"
  | "FILESRICHTEXTSEARCH_POLICY_VIOLATION"
  | "FILESRICHTEXTSEARCH_ACCESS_DENIED"
  | "FILESRICHTEXTSEARCH_NOT_FOUND"
  | "FILESRICHTEXTSEARCH_VERSION_CONFLICT"
  | "FILESRICHTEXTSEARCH_DUPLICATE_SOURCE"
  | "FILESRICHTEXTSEARCH_SIZE_LIMIT_EXCEEDED"
  | "FILESRICHTEXTSEARCH_CHECKSUM_MISMATCH"
  | "FILESRICHTEXTSEARCH_SCAN_REJECTED"
  | "FILESRICHTEXTSEARCH_SCAN_UNAVAILABLE"
  | "FILESRICHTEXTSEARCH_STORAGE_FAILED"
  | "FILESRICHTEXTSEARCH_TRANSACTION_FAILED";

export interface FilesErrorOptions {
  readonly field?: string | undefined;
  readonly reason?: string | undefined;
  readonly cause?: unknown;
  readonly expectedVersion?: bigint | undefined;
  readonly actualVersion?: bigint | undefined;
}

export class FilesRichTextSearchError extends Error {
  readonly code: FilesRichTextSearchErrorCode;
  readonly field: string | null;
  readonly reason: string | null;
  readonly expectedVersion: bigint | null;
  readonly actualVersion: bigint | null;
  override readonly cause: unknown;

  constructor(
    code: FilesRichTextSearchErrorCode,
    message: string,
    options: FilesErrorOptions = {},
  ) {
    super(message);
    this.name = new.target.name;
    this.code = code;
    this.field = options.field ?? null;
    this.reason = options.reason ?? null;
    this.expectedVersion = options.expectedVersion ?? null;
    this.actualVersion = options.actualVersion ?? null;
    this.cause = options.cause;
  }
}

export function isFilesRichTextSearchError(
  value: unknown,
): value is FilesRichTextSearchError {
  return value instanceof FilesRichTextSearchError;
}

function failInvalid(field: string, requirement: string): never {
  throw new FilesRichTextSearchError(
    "FILESRICHTEXTSEARCH_INVALID_INPUT",
    `${field} ${requirement}`,
    { field },
  );
}

function failPolicy(
  message: string,
  field = "permission",
  reason = "policy",
): never {
  throw new FilesRichTextSearchError(
    "FILESRICHTEXTSEARCH_POLICY_VIOLATION",
    message,
    { field, reason },
  );
}

/**
 * One uniform denial for a missing, soft-deleted, foreign-tenant or unauthorized
 * attachment/owner. Code, message, field and reason are identical in every case,
 * so the error surface never reveals whether the record exists.
 */
function failAccessDenied(): never {
  throw new FilesRichTextSearchError(
    "FILESRICHTEXTSEARCH_ACCESS_DENIED",
    "The requested attachment is not available to this actor.",
    { field: "attachment", reason: "attachment-unavailable" },
  );
}

function failNotFound(entity: string, field = "id"): never {
  throw new FilesRichTextSearchError(
    "FILESRICHTEXTSEARCH_NOT_FOUND",
    `${entity} was not found.`,
    { field },
  );
}

function failVersionConflict(
  entity: string,
  expected: bigint,
  actual: bigint,
): never {
  throw new FilesRichTextSearchError(
    "FILESRICHTEXTSEARCH_VERSION_CONFLICT",
    `${entity} was modified concurrently; reload and retry with the current version.`,
    {
      field: "expectedVersion",
      reason: "version-conflict",
      expectedVersion: expected,
      actualVersion: actual,
    },
  );
}

function failDuplicateSource(field = "sourceKey"): never {
  throw new FilesRichTextSearchError(
    "FILESRICHTEXTSEARCH_DUPLICATE_SOURCE",
    `${field} already identifies a different attachment.`,
    { field, reason: "duplicate-source" },
  );
}

function failSize(field: string, message: string): never {
  throw new FilesRichTextSearchError(
    "FILESRICHTEXTSEARCH_SIZE_LIMIT_EXCEEDED",
    message,
    { field, reason: "size-limit" },
  );
}

function failChecksum(reason: string): never {
  throw new FilesRichTextSearchError(
    "FILESRICHTEXTSEARCH_CHECKSUM_MISMATCH",
    "The stored object failed its integrity check.",
    { field: "storage", reason },
  );
}

function failScanUnavailable(cause?: unknown): never {
  throw new FilesRichTextSearchError(
    "FILESRICHTEXTSEARCH_SCAN_UNAVAILABLE",
    "The attachment could not be scanned; the upload is refused.",
    { field: "content", reason: "scan-unavailable", cause },
  );
}

function failStorage(cause?: unknown): never {
  throw new FilesRichTextSearchError(
    "FILESRICHTEXTSEARCH_STORAGE_FAILED",
    "The object storage operation failed.",
    { field: "storage", reason: "storage-failed", cause },
  );
}

function failTransaction(cause?: unknown): never {
  throw new FilesRichTextSearchError(
    "FILESRICHTEXTSEARCH_TRANSACTION_FAILED",
    "The files transaction failed and staged records were discarded.",
    { cause },
  );
}

// ---------------------------------------------------------------------------
// Canonical M-003 authority vocabulary (structurally mirrored)
// ---------------------------------------------------------------------------

/**
 * Exact canonical M-003 identity permission vocabulary (thirteen values). An
 * unknown or ad-hoc value fails closed: this module never invents a files
 * permission and clients stay restricted to their counterparty. Mirrored
 * instead of imported because M-003 pulls Node-only credential code into the
 * module graph.
 */
export const FILES_PERMISSIONS = Object.freeze([
  "task:read",
  "task:create",
  "task:update",
  "task:comment",
  "task:assign",
  "project:read",
  "project:create",
  "project:update",
  "user:manage",
  "payroll:read",
  "rate:read",
  "taxId:read",
  "internalComment:read",
] as const);

export type FilesPermission = (typeof FILES_PERMISSIONS)[number];

const PERMISSION_SET: ReadonlySet<string> = new Set(FILES_PERMISSIONS);

/** Canonical M-003 role grants, mirrored so no role acquires extra authority. */
export const FILES_ROLE_PERMISSIONS: Readonly<
  Record<string, readonly FilesPermission[]>
> = Object.freeze({
  administrator: FILES_PERMISSIONS,
  manager: Object.freeze([
    "task:read",
    "task:create",
    "task:update",
    "task:comment",
    "task:assign",
    "project:read",
    "project:update",
    "rate:read",
    "internalComment:read",
  ] as const),
  responsible: Object.freeze([
    "task:read",
    "task:update",
    "task:comment",
  ] as const),
  executor: Object.freeze(["task:read", "task:update", "task:comment"] as const),
  initiator: Object.freeze(["task:read", "task:comment"] as const),
  curator: Object.freeze([
    "task:read",
    "task:update",
    "task:comment",
    "internalComment:read",
  ] as const),
  auditor: Object.freeze([
    "task:read",
    "project:read",
    "payroll:read",
    "rate:read",
    "taxId:read",
    "internalComment:read",
  ] as const),
  viewer: Object.freeze(["task:read", "project:read"] as const),
  client_administrator: Object.freeze([
    "task:read",
    "task:create",
    "task:comment",
    "project:read",
  ] as const),
  client_manager: Object.freeze([
    "task:read",
    "task:create",
    "task:comment",
    "project:read",
  ] as const),
  client_member: Object.freeze([
    "task:read",
    "task:create",
    "task:comment",
    "project:read",
  ] as const),
  client_viewer: Object.freeze(["task:read", "project:read"] as const),
});

// ---------------------------------------------------------------------------
// Dump vocabularies
// ---------------------------------------------------------------------------

/**
 * Enum.СпособыХраненияФайлов, canonical values and source UUIDs mirrored from
 * the M-014 reference-data catalog. Order and spelling are the dump's.
 */
export const FILE_STORAGE_METHODS = Object.freeze(["НаДиске", "ВБазе"] as const);

export type FileStorageMethod = (typeof FILE_STORAGE_METHODS)[number];

const STORAGE_METHOD_SET: ReadonlySet<string> = new Set(FILE_STORAGE_METHODS);

export const FILE_STORAGE_METHOD_SOURCE_UUIDS: Readonly<
  Record<FileStorageMethod, string>
> = Object.freeze({
  НаДиске: "dff044a9-8543-465d-a8e6-b8faec1eda3e",
  ВБазе: "86e5f198-c559-4848-a083-cad67adaaf86",
});

/** Enum.ТипыПрикрепленныхФайлов membership. */
export const ATTACHED_FILE_TYPES = Object.freeze([
  "ФайлСообщения",
  "ФайлКартинкиСообщения",
  "ДругойФайл",
  "ФайлРазговора",
] as const);

export type AttachedFileType = (typeof ATTACHED_FILE_TYPES)[number];

const FILE_TYPE_SET: ReadonlySet<string> = new Set(ATTACHED_FILE_TYPES);

/**
 * InformationRegister.ПрисоединенныеФайлы.ОбъектВладелец type union:
 * DocumentRef.Задание (rfc), Проект, Инцидент, ИсходящиеПисьма, Задача,
 * Проблема, ОтчетОРаботе, ТелефонныйЗвонок, ВходящиеПисьма and
 * CatalogRef.Контрагенты, Сотрудники. "comment" is the derived owner for
 * rich-text images extracted from the comment catalogs (their images live in
 * КартинкиКомментария rather than in the register). The brief's "user" owner
 * maps to CatalogRef.Сотрудники (employee); Catalog.Пользователи is not an
 * attachment owner in the dump.
 */
export const ATTACHMENT_OWNER_KINDS = Object.freeze([
  "task",
  "rfc",
  "project",
  "problem",
  "incident",
  "workReport",
  "outgoingLetter",
  "incomingLetter",
  "phoneCall",
  "counterparty",
  "employee",
  "comment",
] as const);

export type AttachmentOwnerKind = (typeof ATTACHMENT_OWNER_KINDS)[number];

const OWNER_KIND_SET: ReadonlySet<string> = new Set(ATTACHMENT_OWNER_KINDS);

export interface AttachmentOwner {
  readonly kind: AttachmentOwnerKind;
  readonly id: string;
}

/**
 * Canonical permission required to read/write an attachment of each owner kind.
 * The injected visibility port remains the authoritative row check; this table
 * only names the canonical M-003 permission gate for the owner family.
 */
export const FILES_OWNER_PERMISSIONS: Readonly<
  Record<AttachmentOwnerKind, { readonly read: FilesPermission; readonly write: FilesPermission }>
> = Object.freeze({
  task: { read: "task:read", write: "task:update" },
  rfc: { read: "task:read", write: "task:update" },
  project: { read: "project:read", write: "project:update" },
  problem: { read: "task:read", write: "task:update" },
  incident: { read: "task:read", write: "task:update" },
  workReport: { read: "task:read", write: "task:update" },
  outgoingLetter: { read: "task:read", write: "task:update" },
  incomingLetter: { read: "task:read", write: "task:update" },
  phoneCall: { read: "task:read", write: "task:update" },
  counterparty: { read: "project:read", write: "project:update" },
  employee: { read: "task:read", write: "user:manage" },
  comment: { read: "task:read", write: "task:comment" },
});

// ---------------------------------------------------------------------------
// Attachments
// ---------------------------------------------------------------------------

export type FilesActorKind = "internal" | "client";

export interface FilesActor {
  readonly id: string;
  readonly kind: FilesActorKind;
  /** Internal users carry the tenant id; client users carry their counterparty id. */
  readonly employerId: string;
  readonly roles: readonly string[];
  readonly permissions: readonly string[];
  /** Composition-root crosswalk to Catalog.Сотрудники/СотрудникиКлиента. */
  readonly employeeId?: string | null;
}

/** One immutable per-write snapshot; never contains bytes. */
export interface AttachmentRevision {
  readonly version: bigint;
  readonly action: "created" | "updated" | "deleted" | "restored";
  readonly actorId: string;
  readonly at: UtcTimestamp;
  readonly filename: string;
  readonly contentType: string;
  readonly sizeBytes: number;
  readonly storageMethod: FileStorageMethod;
  readonly deletedAt: UtcTimestamp | null;
}

/** Virus-scan evidence for an accepted upload. */
export interface VirusScanRecord {
  readonly status: "clean";
  readonly engine: string;
  readonly scannedAt: UtcTimestamp;
}

/**
 * InformationRegister.ПрисоединенныеФайлы record plus audit metadata. Bytes and
 * credentials never appear here: only the opaque storage key, sha256 checksum
 * and size are kept.
 */
export interface Attachment {
  readonly id: string;
  readonly tenantId: string;
  readonly owner: AttachmentOwner;
  /** Идентификатор: opaque UUID (never derived from the filename). */
  readonly uuid: string;
  /** ИмяФайла. */
  readonly filename: string;
  /** Derived deterministically from the filename extension (dump has no MIME field). */
  readonly contentType: string;
  readonly sizeBytes: number;
  /** СпособХраненияФайла. */
  readonly storageMethod: FileStorageMethod;
  /** Opaque object-storage key; never a filename, path or credential. */
  readonly storageKey: string;
  readonly checksumSha256: string;
  /** ТипФайла. */
  readonly fileType: AttachedFileType;
  /** ИдентификаторКартинки (≤10 characters) for inline images, otherwise null. */
  readonly imageId: string | null;
  /** Idempotency key supplied by the import/integration source. */
  readonly sourceKey: string | null;
  readonly authorActorId: string;
  readonly authorKind: FilesActorKind;
  /** АвторФайла -> CatalogRef.Сотрудники; clients have no such reference in the dump. */
  readonly authorEmployeeId: string | null;
  /** ДатаСохранения. */
  readonly savedAt: UtcTimestamp;
  readonly virusScan: VirusScanRecord;
  /** ПометкаУдаления plus attribution. */
  readonly deletedAt: UtcTimestamp | null;
  readonly deletedByActorId: string | null;
  readonly version: bigint;
  readonly createdAt: UtcTimestamp;
  readonly updatedAt: UtcTimestamp;
  readonly revisions: readonly AttachmentRevision[];
}

export interface AttachmentWriteResult {
  readonly attachment: Attachment;
  readonly created: boolean;
}

export interface AttachmentMutation {
  readonly attachment: Attachment;
  readonly changed: boolean;
}

export type AttachmentLocator =
  | { readonly attachmentId: string }
  | { readonly uuid: string };

export interface UploadAttachmentInput {
  readonly owner: AttachmentOwner;
  readonly filename: string;
  readonly content: Uint8Array;
  /** Defaults to the configured Константы.СпособХраненияФайлов value. */
  readonly storageMethod?: FileStorageMethod;
  readonly fileType?: AttachedFileType;
  readonly imageId?: string | null;
  readonly sourceKey?: string | null;
  /** Import crosswalk for the 1C Идентификатор value. */
  readonly uuid?: string | null;
}

export interface UpdateAttachmentInput {
  readonly attachmentId: string;
  readonly expectedVersion: bigint;
  readonly filename?: string;
  readonly fileType?: AttachedFileType;
}

export interface SoftDeleteAttachmentInput {
  readonly attachmentId: string;
  readonly expectedVersion: bigint;
  readonly deleted: boolean;
}

export interface ListAttachmentsInput {
  readonly owner: AttachmentOwner;
  readonly includeDeleted?: boolean;
}

export interface AttachmentListQueryResult {
  readonly attachments: readonly Attachment[];
}

// ---------------------------------------------------------------------------
// Rich text
// ---------------------------------------------------------------------------

export interface ExtractedInlineImage {
  readonly mediaType: string;
  readonly extension: string;
  readonly bytes: Uint8Array;
  readonly sha256: string;
  /** ≤10 characters, mirroring xs:string(10) ИдентификаторКартинки. */
  readonly imageId: string;
}

export interface SanitizedRichText {
  readonly html: string;
  readonly text: string;
  readonly inlineImages: readonly ExtractedInlineImage[];
  readonly droppedImageCount: number;
  readonly droppedElementCount: number;
}

export interface SanitizeRichTextOptions {
  readonly maxInlineImageBytes?: number;
  readonly maxInlineImages?: number;
}

export interface ProcessRichTextInput {
  readonly owner: AttachmentOwner;
  readonly html: string;
  /** Idempotency key for the document and its extracted images. */
  readonly sourceKey?: string | null;
}

export interface RichTextProcessResult {
  readonly html: string;
  readonly text: string;
  readonly images: readonly Attachment[];
  readonly createdImageCount: number;
  /** Opaque storage reference to the sanitized HTML (never inline bytes). */
  readonly richTextRef: string;
  readonly richTextChecksumSha256: string;
  readonly richTextSizeBytes: number;
}

// ---------------------------------------------------------------------------
// Search
// ---------------------------------------------------------------------------

export const SEARCH_SOURCE_KINDS = Object.freeze(["attachment", "comment"] as const);

export type SearchSourceKind = (typeof SEARCH_SOURCE_KINDS)[number];

const SEARCH_SOURCE_KIND_SET: ReadonlySet<string> = new Set(SEARCH_SOURCE_KINDS);

export interface SearchDocument {
  readonly id: string;
  readonly tenantId: string;
  /** Counterparty of the owning object; null when the owner has no client. */
  readonly counterpartyId: string | null;
  readonly sourceKind: SearchSourceKind;
  readonly sourceId: string;
  readonly owner: AttachmentOwner;
  readonly title: string;
  /** Plain searchable text; never rich-text HTML. */
  readonly text: string;
  readonly updatedAt: UtcTimestamp;
}

export interface IndexSearchDocumentInput {
  readonly sourceKind: SearchSourceKind;
  readonly sourceId: string;
  readonly owner: AttachmentOwner;
  readonly title: string;
  readonly text: string;
}

export interface RemoveSearchDocumentInput {
  readonly sourceKind: SearchSourceKind;
  readonly sourceId: string;
}

export interface SearchQuery {
  readonly query: string;
  readonly sourceKinds?: readonly SearchSourceKind[];
  readonly offset?: number;
  readonly limit?: number;
}

export interface SearchHit {
  readonly sourceKind: SearchSourceKind;
  readonly sourceId: string;
  readonly owner: AttachmentOwner;
  readonly title: string;
  readonly updatedAt: UtcTimestamp;
}

export interface SearchResult {
  readonly hits: readonly SearchHit[];
  readonly total: number;
  readonly offset: number;
  readonly limit: number;
  readonly scanned: number;
}

// ---------------------------------------------------------------------------
// Persistence and infrastructure ports
// ---------------------------------------------------------------------------

export interface AttachmentRepository {
  readonly findById: (id: string) => Promise<Attachment | null>;
  /** Opaque globally unique Идентификатор; authorization happens after lookup. */
  readonly findByUuid: (uuid: string) => Promise<Attachment | null>;
  readonly findBySourceKey: (input: {
    readonly tenantId: string;
    readonly owner: AttachmentOwner;
    readonly sourceKey: string;
  }) => Promise<Attachment | null>;
  readonly listByOwner: (input: {
    readonly tenantId: string;
    readonly owner: AttachmentOwner;
    readonly includeDeleted: boolean;
  }) => Promise<readonly Attachment[]>;
  readonly insert: (attachment: Attachment) => Promise<void>;
  readonly save: (attachment: Attachment, expectedVersion: bigint) => Promise<void>;
}

export interface SearchRepository {
  readonly find: (input: {
    readonly sourceKind: SearchSourceKind;
    readonly sourceId: string;
  }) => Promise<SearchDocument | null>;
  readonly listForSearch: (input: {
    readonly tenantId?: string;
    readonly counterpartyId?: string;
    readonly sourceKinds?: readonly SearchSourceKind[];
    readonly limit: number;
  }) => Promise<readonly SearchDocument[]>;
  readonly upsert: (document: SearchDocument) => Promise<void>;
  readonly remove: (input: {
    readonly sourceKind: SearchSourceKind;
    readonly sourceId: string;
  }) => Promise<void>;
}

export interface FilesRepositories {
  readonly attachments: AttachmentRepository;
  readonly search: SearchRepository;
}

export interface FilesTransaction extends FilesRepositories {
  readonly id: string;
}

/** PostgreSQL-ready unit of work; services never hold a pool. */
export interface FilesTransactionManager {
  readonly run: <TResult>(
    operation: (transaction: FilesTransaction) => Promise<TResult>,
  ) => Promise<TResult>;
}

/** Bytes live here only; the domain keeps keys and checksums. */
export interface ObjectStoragePort {
  readonly put: (input: {
    readonly key: string;
    readonly bytes: Uint8Array;
    readonly contentType: string;
  }) => Promise<void>;
  readonly get: (key: string) => Promise<Uint8Array | null>;
  readonly delete: (key: string) => Promise<void>;
}

export interface VirusScanVerdict {
  readonly clean: boolean;
  readonly engine?: string;
}

export interface VirusScanInput {
  readonly filename: string;
  readonly contentType: string;
  readonly sizeBytes: number;
  readonly checksumSha256: string;
  readonly bytes: Uint8Array;
}

export interface VirusScanPort {
  readonly scan: (input: VirusScanInput) => Promise<VirusScanVerdict>;
}

/**
 * Narrow read-only projection supplied by the owning module's row
 * authorization (M-020/M-021/M-022/M-023 directories and comments). The port
 * decides who may see the object; this module additionally enforces tenant and
 * client counterparty isolation and the canonical permission gate.
 */
export interface FilesOwnerAuthority {
  readonly tenantId: string;
  /** Контрагенты link; null when the owning object has no client. */
  readonly counterpartyId: string | null;
  readonly readable: boolean;
  readonly writable: boolean;
}

export interface FilesVisibilityPort {
  readonly resolveOwner: (input: {
    readonly tenantId: string | null;
    readonly owner: AttachmentOwner;
  }) => Promise<FilesOwnerAuthority | null>;
}

// ---------------------------------------------------------------------------
// Log markers (never include filenames, bodies, identities or payloads)
// ---------------------------------------------------------------------------

export const FILES_LOG_MARKERS = Object.freeze({
  sanitizeHtml: "[FilesRichTextSearch][RichTextService][BLOCK_SANITIZE_HTML]",
  extractImages: "[FilesRichTextSearch][RichTextService][BLOCK_EXTRACT_IMAGES]",
  authorizeDownload:
    "[FilesRichTextSearch][FileDownloadService][BLOCK_AUTHORIZE_DOWNLOAD]",
  verifyChecksum:
    "[FilesRichTextSearch][FileDownloadService][BLOCK_VERIFY_CHECKSUM]",
  authorizeRead: "[FilesRichTextSearch][AttachmentService][BLOCK_AUTHORIZE_READ]",
  authorizeWrite:
    "[FilesRichTextSearch][AttachmentService][BLOCK_AUTHORIZE_WRITE]",
  uploadAttachment:
    "[FilesRichTextSearch][AttachmentService][BLOCK_UPLOAD_ATTACHMENT]",
  updateAttachment:
    "[FilesRichTextSearch][AttachmentService][BLOCK_UPDATE_ATTACHMENT]",
  softDelete: "[FilesRichTextSearch][AttachmentService][BLOCK_SOFT_DELETE]",
  listAttachments:
    "[FilesRichTextSearch][AttachmentService][BLOCK_LIST_ATTACHMENTS]",
  indexSearch: "[FilesRichTextSearch][SearchService][BLOCK_INDEX_SEARCH]",
  filterSearch: "[FilesRichTextSearch][SearchService][BLOCK_FILTER_SEARCH]",
  commit: "[FilesRichTextSearch][FilesUnitOfWork][BLOCK_COMMIT]",
  rollback: "[FilesRichTextSearch][FilesUnitOfWork][BLOCK_ROLLBACK]",
});

/** Honest parity/deferral notes surfaced to the composition root and docs. */
export const FILES_PARITY_NOTES: readonly string[] = Object.freeze([
  "Owner kinds mirror InformationRegister.ПрисоединенныеФайлы.ОбъектВладелец; comment owners are derived from the comment catalogs' rich-text images.",
  "Storage methods are the canonical Enum.СпособыХраненияФайлов values mirrored from M-014; a blank configured method is read as ВБазе.",
  "The dump has no MIME field, so contentType is derived deterministically from the filename extension.",
  "Attachment bytes never enter a record; only opaque storage keys, sha256 and size are stored, and both are verified on read.",
  "Rich-text HTML is sanitized with a conservative allowlist; data-URI images become ФайлКартинкиСообщения attachments and are stripped from the returned HTML.",
  "Binary text extraction for attachment content is deferred; only filenames and comment text are indexed.",
  "The КаталогХраненияФайлов\\<НомерЗадачи>\\<ИмяФайла> disk layout and its (N) collision suffixes are storage-adapter concerns.",
  "Rich-text object checksum verification on load is deferred because M-023 comments have no checksum column; the service returns the checksum for persistence.",
  "Orphan object cleanup after a partially failed multi-image write is deferred to the background-jobs module.",
  "Re-processing a rich-text document under the same sourceKey with a changed inline image is refused as a duplicate source; callers must use a new key or delete the previous image.",
  "Search scans a bounded tenant/counterparty window in memory; a PostgreSQL tsvector adapter with database-side permission predicates is deferred.",
  "The dump's comment HTML may carry 1C placeholder keys resolved through КартинкиКомментария; only data-URI/inline images are extracted here, so placeholder-key images must be handed over as data URIs or explicit imports.",
  "The extracted imageId is a stable hash-derived 10-character value because a data URI has no Content-ID; imported mail images can supply the original ИдентификаторКартинки explicitly.",
  "Comment search documents should use owner kind comment: the composition root supplies comment visibility through the port and client authors may index them with task:comment; a task owner would require task:update.",
  "Employee-owned attachments require user:manage to write; self-service employee file writes are deferred.",
  "Attachment domain events/outbox evidence are not emitted by this increment; the transaction boundary is ready for composition-root outbox wiring.",
]);

// ---------------------------------------------------------------------------
// Validation helpers
// ---------------------------------------------------------------------------

const MAX_ID_LENGTH = 128;
const MAX_FILENAME_LENGTH = 255;
const MAX_IMAGE_ID_LENGTH = 10;
const MAX_SOURCE_KEY_LENGTH = 256;
const MAX_REF_LENGTH = 512;
const MAX_CONTENT_TYPE_LENGTH = 128;
const MAX_TITLE_LENGTH = 300;
const MAX_SEARCH_TEXT_LENGTH = 1_000_000;
const MAX_RICH_TEXT_LENGTH = 1_000_000;
const MAX_SEARCH_QUERY_LENGTH = 256;
const MAX_SEARCH_TERMS = 8;
const MAX_SEARCH_OFFSET = 10_000;
const SEARCH_DEFAULT_LIMIT = 20;
const SEARCH_MAX_LIMIT = 100;
const SEARCH_SCAN_LIMIT = 5_000;
const MAX_HREF_LENGTH = 2_048;

export const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;
export const MAX_INLINE_IMAGE_BYTES = 5 * 1024 * 1024;
export const MAX_INLINE_IMAGES = 20;

const CONTROL_CHARACTER_PATTERN = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
const BIDI_CONTROL_PATTERN = /[\u202a-\u202e\u2066-\u2069\u200b-\u200f\ufeff]/;
const FORBIDDEN_FILENAME_PATTERN = /[/\\\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/;
const BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/;
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * Every command/actor/options value must be a plain object whose data lives
 * exclusively in its own properties. Inherited or accessor-backed fields are
 * rejected instead of silently read through the prototype chain.
 */
function requireInputRecord(
  value: unknown,
  field: string,
): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    failInvalid(field, "must be an object.");
  }
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== null && prototype !== Object.prototype) {
    failInvalid(field, "must be a plain object with own input fields only.");
  }
  const snapshot: Record<string, unknown> = {};
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== "string") {
      failInvalid(field, "must not contain symbol input fields.");
    }
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor === undefined) {
      continue;
    }
    if (!("value" in descriptor)) {
      failInvalid(field, "must not contain accessor input fields.");
    }
    snapshot[key] = descriptor.value;
  }
  return Object.freeze(snapshot) as Record<string, unknown>;
}

function has(record: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(record, key);
}

function requireBoundedString(
  value: unknown,
  field: string,
  maxLength: number,
): string {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value !== value.trim() ||
    CONTROL_CHARACTER_PATTERN.test(value) ||
    value.length > maxLength
  ) {
    failInvalid(
      field,
      "must be a non-empty bounded string without surrounding whitespace or control characters.",
    );
  }
  return value;
}

function requireId(value: unknown, field: string): string {
  return requireBoundedString(value, field, MAX_ID_LENGTH);
}

function requireText(value: unknown, field: string, maxLength: number): string {
  if (typeof value !== "string" || value.length > maxLength) {
    failInvalid(field, "must be a bounded text value.");
  }
  if (
    CONTROL_CHARACTER_PATTERN.test(value) ||
    BIDI_CONTROL_PATTERN.test(value)
  ) {
    failInvalid(field, "must not contain control characters.");
  }
  return value;
}

function requireBoolean(value: unknown, field: string): boolean {
  if (typeof value !== "boolean") {
    failInvalid(field, "must be a boolean.");
  }
  return value;
}

function requireVersion(value: unknown, field = "expectedVersion"): bigint {
  if (typeof value !== "bigint" || value < 1n) {
    failInvalid(field, "must be a positive bigint.");
  }
  return value;
}

function requireUtc(value: unknown, field: string): UtcTimestamp {
  try {
    return toUtcTimestamp(value);
  } catch {
    failInvalid(field, "must be a canonical ISO UTC timestamp.");
  }
}

function requirePositiveInteger(value: unknown, field: string): number {
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value <= 0 ||
    !Number.isSafeInteger(value)
  ) {
    failInvalid(field, "must be a positive safe integer.");
  }
  return value;
}

function requireNonNegativeInteger(value: unknown, field: string): number {
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < 0 ||
    !Number.isSafeInteger(value)
  ) {
    failInvalid(field, "must be a non-negative safe integer.");
  }
  return value;
}

function requireFilename(value: unknown, field: string): string {
  if (typeof value !== "string") {
    failInvalid(field, "must be a string.");
  }
  if (
    value.length === 0 ||
    value.length > MAX_FILENAME_LENGTH ||
    value !== value.trim() ||
    FORBIDDEN_FILENAME_PATTERN.test(value) ||
    value === "." ||
    value === ".."
  ) {
    failInvalid(
      field,
      "must be a plain file name without path separators, control characters or surrounding whitespace.",
    );
  }
  return value;
}

function requireUuid(value: unknown, field: string): string {
  if (typeof value !== "string") {
    failInvalid(field, "must be a UUID string.");
  }
  const normalized = value.toLowerCase();
  if (!UUID_PATTERN.test(normalized)) {
    failInvalid(field, "must be a canonical 8-4-4-4-12 hexadecimal UUID.");
  }
  return normalized;
}

function requireStorageMethod(value: unknown, field: string): FileStorageMethod {
  if (typeof value !== "string" || !STORAGE_METHOD_SET.has(value)) {
    failInvalid(
      field,
      "must be one of the canonical СпособыХраненияФайлов values (НаДиске, ВБазе).",
    );
  }
  return value as FileStorageMethod;
}

function requireFileType(value: unknown, field: string): AttachedFileType {
  if (typeof value !== "string" || !FILE_TYPE_SET.has(value)) {
    failInvalid(
      field,
      "must be one of the canonical ТипыПрикрепленныхФайлов values.",
    );
  }
  return value as AttachedFileType;
}

function requireOwner(value: unknown, field: string): AttachmentOwner {
  const record = requireInputRecord(value, field);
  const kind = record["kind"];
  if (typeof kind !== "string" || !OWNER_KIND_SET.has(kind)) {
    failInvalid(
      `${field}.kind`,
      "must be one of the canonical ПрисоединенныеФайлы owner kinds.",
    );
  }
  return Object.freeze({
    kind: kind as AttachmentOwnerKind,
    id: requireId(record["id"], `${field}.id`),
  });
}

function requireImageId(value: unknown, field: string): string {
  const imageId = requireBoundedString(value, field, MAX_IMAGE_ID_LENGTH);
  if (/\s/.test(imageId)) {
    failInvalid(field, "must not contain whitespace.");
  }
  return imageId;
}

function nullableImageId(value: unknown, field: string): string | null {
  if (value === undefined || value === null) {
    return null;
  }
  return requireImageId(value, field);
}

function nullableSourceKey(value: unknown, field: string): string | null {
  if (value === undefined || value === null) {
    return null;
  }
  return requireBoundedString(value, field, MAX_SOURCE_KEY_LENGTH);
}

function requireBytes(value: unknown, field: string): Uint8Array {
  if (!(value instanceof Uint8Array)) {
    failInvalid(field, "must be a Uint8Array of file bytes.");
  }
  return new Uint8Array(value);
}

function requireContentType(value: unknown, field: string): string {
  const contentType = requireBoundedString(
    value,
    field,
    MAX_CONTENT_TYPE_LENGTH,
  ).toLowerCase();
  // A canonical media type with an optional charset/parameter suffix; the
  // attachment aggregate always stores the bare type, object storage may carry
  // a charset for text documents.
  if (
    !/^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*(?:;\s*[a-z0-9!#$&^_.+-]+=[a-z0-9!#$&^_.+-]+)*$/.test(
      contentType,
    )
  ) {
    failInvalid(field, "must be a canonical lower-case MIME type.");
  }
  return contentType;
}

function requireActor(value: unknown): FilesActor {
  const record = requireInputRecord(value, "actor");
  const id = requireId(record["id"], "actor.id");
  const kind = record["kind"];
  if (kind !== "internal" && kind !== "client") {
    failInvalid("actor.kind", "must be internal or client.");
  }
  const employerId = requireId(record["employerId"], "actor.employerId");
  const employeeId =
    record["employeeId"] === undefined || record["employeeId"] === null
      ? null
      : requireId(record["employeeId"], "actor.employeeId");
  const rawRoles = record["roles"];
  if (!Array.isArray(rawRoles)) {
    failInvalid("actor.roles", "must be an array.");
  }
  const roles: string[] = [];
  for (const role of rawRoles) {
    roles.push(requireBoundedString(role, "actor.roles", 64));
  }
  const rawPermissions = record["permissions"];
  if (!Array.isArray(rawPermissions)) {
    failInvalid("actor.permissions", "must be an array.");
  }
  const permissions: string[] = [];
  for (const permission of rawPermissions) {
    if (typeof permission !== "string" || !PERMISSION_SET.has(permission)) {
      failPolicy(
        "actor.permissions contains a permission outside the canonical identity set.",
        "actor.permissions",
        "permission",
      );
    }
    permissions.push(permission);
  }
  return Object.freeze({
    id,
    kind,
    employerId,
    employeeId,
    roles: Object.freeze(roles),
    permissions: Object.freeze(permissions),
  });
}

function actorHasPermission(
  actor: FilesActor,
  permission: FilesPermission,
): boolean {
  if (actor.permissions.includes(permission)) {
    return true;
  }
  return actor.roles.some(
    (role) => FILES_ROLE_PERMISSIONS[role]?.includes(permission) === true,
  );
}

function requireAttachmentLocator(value: unknown): AttachmentLocator {
  const record = requireInputRecord(value, "locator");
  const hasAttachmentId =
    has(record, "attachmentId") &&
    record["attachmentId"] !== undefined &&
    record["attachmentId"] !== null;
  const hasUuid =
    has(record, "uuid") && record["uuid"] !== undefined && record["uuid"] !== null;
  if (hasAttachmentId === hasUuid) {
    failInvalid(
      "locator",
      "must provide exactly one of attachmentId or uuid.",
    );
  }
  if (hasAttachmentId) {
    return Object.freeze({
      attachmentId: requireId(record["attachmentId"], "locator.attachmentId"),
    });
  }
  return Object.freeze({ uuid: requireUuid(record["uuid"], "locator.uuid") });
}

interface ParsedUpload {
  readonly owner: AttachmentOwner;
  readonly filename: string;
  readonly content: Uint8Array;
  readonly storageMethod: FileStorageMethod | null;
  readonly fileType: AttachedFileType | null;
  readonly imageId: string | null;
  readonly sourceKey: string | null;
  readonly uuid: string | null;
}

function requireUploadInput(value: unknown): ParsedUpload {
  const record = requireInputRecord(value, "input");
  const storageMethod = has(record, "storageMethod")
    ? requireStorageMethod(record["storageMethod"], "storageMethod")
    : null;
  const fileType = has(record, "fileType")
    ? requireFileType(record["fileType"], "fileType")
    : null;
  const uuid = has(record, "uuid") && record["uuid"] !== null
    ? requireUuid(record["uuid"], "uuid")
    : null;
  return Object.freeze({
    owner: requireOwner(record["owner"], "owner"),
    filename: requireFilename(record["filename"], "filename"),
    content: requireBytes(record["content"], "content"),
    storageMethod,
    fileType,
    imageId: nullableImageId(record["imageId"], "imageId"),
    sourceKey: nullableSourceKey(record["sourceKey"], "sourceKey"),
    uuid,
  });
}

interface ParsedUpdate {
  readonly attachmentId: string;
  readonly expectedVersion: bigint;
  readonly filename: string | null;
  readonly fileType: AttachedFileType | null;
}

function requireUpdateInput(value: unknown): ParsedUpdate {
  const record = requireInputRecord(value, "input");
  const filename = has(record, "filename")
    ? requireFilename(record["filename"], "filename")
    : null;
  const fileType = has(record, "fileType")
    ? requireFileType(record["fileType"], "fileType")
    : null;
  if (filename === null && fileType === null) {
    failInvalid("filename", "must change at least one mutable attachment field.");
  }
  return Object.freeze({
    attachmentId: requireId(record["attachmentId"], "attachmentId"),
    expectedVersion: requireVersion(record["expectedVersion"]),
    filename,
    fileType,
  });
}

function requireSoftDeleteInput(value: unknown): {
  readonly attachmentId: string;
  readonly expectedVersion: bigint;
  readonly deleted: boolean;
} {
  const record = requireInputRecord(value, "input");
  return Object.freeze({
    attachmentId: requireId(record["attachmentId"], "attachmentId"),
    expectedVersion: requireVersion(record["expectedVersion"]),
    deleted: requireBoolean(record["deleted"], "deleted"),
  });
}

function requireListInput(value: unknown): {
  readonly owner: AttachmentOwner;
  readonly includeDeleted: boolean;
} {
  const record = requireInputRecord(value, "input");
  const includeDeleted = has(record, "includeDeleted")
    ? requireBoolean(record["includeDeleted"], "includeDeleted")
    : false;
  return Object.freeze({
    owner: requireOwner(record["owner"], "owner"),
    includeDeleted,
  });
}

function requireProcessRichTextInput(value: unknown): {
  readonly owner: AttachmentOwner;
  readonly html: string;
  readonly sourceKey: string | null;
} {
  const record = requireInputRecord(value, "input");
  const html = requireText(record["html"], "html", MAX_RICH_TEXT_LENGTH);
  return Object.freeze({
    owner: requireOwner(record["owner"], "owner"),
    html,
    sourceKey: nullableSourceKey(record["sourceKey"], "sourceKey"),
  });
}

// ---------------------------------------------------------------------------
// Content-type derivation (dump has no MIME field)
// ---------------------------------------------------------------------------

const CONTENT_TYPES: Readonly<Record<string, string>> = Object.freeze({
  pdf: "application/pdf",
  txt: "text/plain",
  log: "text/plain",
  md: "text/markdown",
  csv: "text/csv",
  json: "application/json",
  xml: "application/xml",
  html: "text/html",
  htm: "text/html",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  bmp: "image/bmp",
  svg: "image/svg+xml",
  ico: "image/x-icon",
  tif: "image/tiff",
  tiff: "image/tiff",
  zip: "application/zip",
  rar: "application/vnd.rar",
  "7z": "application/x-7z-compressed",
  gz: "application/gzip",
  tar: "application/x-tar",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xls: "application/vnd.ms-excel",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ppt: "application/vnd.ms-powerpoint",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  odt: "application/vnd.oasis.opendocument.text",
  ods: "application/vnd.oasis.opendocument.spreadsheet",
  rtf: "application/rtf",
  mp3: "audio/mpeg",
  wav: "audio/wav",
  ogg: "audio/ogg",
  mp4: "video/mp4",
  webm: "video/webm",
  mov: "video/quicktime",
});

export function deriveContentType(filename: string): string {
  const dot = filename.lastIndexOf(".");
  if (dot <= 0 || dot >= filename.length - 1) {
    return "application/octet-stream";
  }
  const extension = filename.slice(dot + 1).toLowerCase();
  return CONTENT_TYPES[extension] ?? "application/octet-stream";
}

// ---------------------------------------------------------------------------
// Deterministic opaque keys and checksums
// ---------------------------------------------------------------------------

function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function constantTimeEqualHex(left: string, right: string): boolean {
  if (left.length !== right.length) {
    return false;
  }
  let difference = 0;
  for (let index = 0; index < left.length; index += 1) {
    difference |= left.charCodeAt(index) ^ right.charCodeAt(index);
  }
  return difference === 0;
}

// START_CONTRACT: deriveStorageKey
// INPUTS: Tenant, owner reference and the aggregate's opaque UUID.
// OUTPUTS: Deterministic "att/<sha256>" key with no filename, path or identity.
// ERRORS: FILESRICHTEXTSEARCH_INVALID_INPUT for malformed inputs.
// END_CONTRACT: deriveStorageKey
// START_BLOCK_DERIVE_STORAGE_KEY
export function deriveStorageKey(input: {
  readonly tenantId: string;
  readonly owner: AttachmentOwner;
  readonly uuid: string;
}): string {
  const record = requireInputRecord(input, "storageKeyInput");
  const tenantId = requireId(record["tenantId"], "storageKeyInput.tenantId");
  const owner = requireOwner(record["owner"], "storageKeyInput.owner");
  const uuid = requireUuid(record["uuid"], "storageKeyInput.uuid");
  const digest = sha256Hex(
    new TextEncoder().encode(`${tenantId}|${owner.kind}|${owner.id}|${uuid}`),
  );
  return `att/${digest}`;
}
// END_BLOCK_DERIVE_STORAGE_KEY

// START_CONTRACT: deriveRichTextKey
// INPUTS: Tenant, owner reference and an opaque document reference.
// OUTPUTS: Deterministic "rt/<sha256>" key with no filename, path or identity.
// ERRORS: FILESRICHTEXTSEARCH_INVALID_INPUT for malformed inputs.
// END_CONTRACT: deriveRichTextKey
export function deriveRichTextKey(input: {
  readonly tenantId: string;
  readonly owner: AttachmentOwner;
  readonly reference: string;
}): string {
  const record = requireInputRecord(input, "richTextKeyInput");
  const tenantId = requireId(record["tenantId"], "richTextKeyInput.tenantId");
  const owner = requireOwner(record["owner"], "richTextKeyInput.owner");
  const reference = requireBoundedString(
    record["reference"],
    "richTextKeyInput.reference",
    MAX_REF_LENGTH,
  );
  const digest = sha256Hex(
    new TextEncoder().encode(
      `${tenantId}|${owner.kind}|${owner.id}|${reference}`,
    ),
  );
  return `rt/${digest}`;
}

// ---------------------------------------------------------------------------
// Rich-text sanitizer (pure, conservative allowlist)
// ---------------------------------------------------------------------------

const ALLOWED_TAGS: ReadonlySet<string> = new Set([
  "p",
  "br",
  "strong",
  "b",
  "em",
  "i",
  "u",
  "s",
  "ul",
  "ol",
  "li",
  "blockquote",
  "a",
]);

const BLOCK_TAGS: ReadonlySet<string> = new Set([
  "p",
  "ul",
  "ol",
  "li",
  "blockquote",
]);

/**
 * Elements whose entire content is removed. Scripts, styles, embedded
 * documents, form controls, media and SVG/MathML can execute or exfiltrate, so
 * they are dropped with their children.
 */
const DROPPED_CONTENT_TAGS: ReadonlySet<string> = new Set([
  "script",
  "style",
  "iframe",
  "frame",
  "frameset",
  "object",
  "embed",
  "applet",
  "svg",
  "math",
  "template",
  "noscript",
  "title",
  "head",
  "textarea",
  "select",
  "option",
  "form",
  "button",
  "audio",
  "video",
  "canvas",
  "xmp",
  "plaintext",
  "listing",
]);

const ENTITY_MAP: Readonly<Record<string, string>> = Object.freeze({
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: "\u00a0",
  colon: ":",
  sol: "/",
  period: ".",
  lpar: "(",
  rpar: ")",
  num: "#",
  excl: "!",
  quest: "?",
  equals: "=",
  tab: "\t",
  newline: "\n",
});

const DATA_IMAGE_PATTERN =
  /^data:(image\/(?:png|jpe?g|gif|webp|bmp));base64,([A-Za-z0-9+/=\s]+)$/i;
const SAFE_HREF_PREFIX_PATTERN = /^(?:https?:\/\/|mailto:)/i;
const TAG_NAME_PATTERN = /^\/?\s*([a-zA-Z][a-zA-Z0-9-]*)/;
const ATTRIBUTE_PATTERN =
  /([a-zA-Z_:][-a-zA-Z0-9_:.]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;

function decodeHtmlEntities(value: string): string {
  return value.replace(
    /&(#[xX][0-9a-fA-F]+|#\d+|[a-zA-Z][a-zA-Z0-9]*);/g,
    (match, body: string) => {
      const lower = body.toLowerCase();
      if (lower.startsWith("#x")) {
        const codePoint = Number.parseInt(lower.slice(2), 16);
        return isSafeCodePoint(codePoint) ? String.fromCodePoint(codePoint) : match;
      }
      if (lower.startsWith("#")) {
        const codePoint = Number.parseInt(lower.slice(1), 10);
        return isSafeCodePoint(codePoint) ? String.fromCodePoint(codePoint) : match;
      }
      return ENTITY_MAP[lower] ?? match;
    },
  );
}

function isSafeCodePoint(codePoint: number): boolean {
  return (
    Number.isInteger(codePoint) &&
    codePoint > 0 &&
    codePoint <= 0x10ffff &&
    !(codePoint >= 0xd800 && codePoint <= 0xdfff)
  );
}

function escapeHtmlText(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#x27;");
}

function escapeHtmlAttribute(value: string): string {
  return escapeHtmlText(value).replace(/`/g, "&#x60;");
}

function stripControlCharacters(value: string): string {
  return value
    .replace(
      /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g,
      "",
    )
    .replace(/\u00a0/g, " ");
}

function findTagEnd(html: string, start: number): number {
  let quote: string | null = null;
  for (let index = start + 1; index < html.length; index += 1) {
    const character = html[index];
    if (quote !== null) {
      if (character === quote) {
        quote = null;
      }
      continue;
    }
    if (character === '"' || character === "'") {
      quote = character;
      continue;
    }
    if (character === ">") {
      return index;
    }
  }
  return -1;
}

interface ParsedTag {
  readonly closing: boolean;
  readonly selfClosing: boolean;
  readonly name: string;
  readonly attributes: ReadonlyMap<string, string>;
}

function parseTag(raw: string): ParsedTag | null {
  const inner = raw.slice(1, raw.endsWith(">") ? -1 : undefined).trim();
  if (inner.length === 0) {
    return null;
  }
  const nameMatch = TAG_NAME_PATTERN.exec(inner);
  if (nameMatch === null) {
    return null;
  }
  const nameToken = nameMatch[1] ?? "";
  const name = nameToken.toLowerCase();
  if (name.length === 0) {
    return null;
  }
  const closing = inner.startsWith("/");
  const nameEnd = (nameMatch[0] ?? "").length;
  const attributes = new Map<string, string>();
  if (!closing) {
    const attributeText = inner.slice(nameEnd);
    ATTRIBUTE_PATTERN.lastIndex = 0;
    let match = ATTRIBUTE_PATTERN.exec(attributeText);
    while (match !== null) {
      const attributeName = (match[1] ?? "").toLowerCase();
      const attributeValue = match[2] ?? match[3] ?? match[4] ?? "";
      if (attributeName.length > 0 && !attributes.has(attributeName)) {
        attributes.set(attributeName, attributeValue);
      }
      match = ATTRIBUTE_PATTERN.exec(attributeText);
    }
  }
  return Object.freeze({
    closing,
    selfClosing: !closing && /\/\s*$/.test(inner) && name !== "br",
    name,
    attributes,
  });
}

function safeHref(raw: string): string | null {
  const decoded = decodeHtmlEntities(raw).trim();
  if (decoded.length === 0 || decoded.length > MAX_HREF_LENGTH) {
    return null;
  }
  if (CONTROL_CHARACTER_PATTERN.test(decoded) || BIDI_CONTROL_PATTERN.test(decoded)) {
    return null;
  }
  const probe = decoded.replace(/[\u0000-\u0020\u007f]+/g, "");
  if (probe.length === 0) {
    return null;
  }
  if (probe.startsWith("//")) {
    return null;
  }
  if (/^\/[^/]/.test(probe) || probe === "/") {
    return decoded;
  }
  if (!SAFE_HREF_PREFIX_PATTERN.test(probe)) {
    return null;
  }
  return decoded;
}

function decodeBase64(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

function normalizeMediaType(mediaType: string): {
  readonly mediaType: string;
  readonly extension: string;
} {
  const lower = mediaType.toLowerCase();
  if (lower === "image/jpg" || lower === "image/jpeg") {
    return Object.freeze({ mediaType: "image/jpeg", extension: "jpg" });
  }
  return Object.freeze({ mediaType: lower, extension: lower.slice("image/".length) });
}

// START_CONTRACT: sanitizeRichText
// INPUTS: Untrusted HTML from a formatted-text field plus optional inline-image bounds.
// OUTPUTS: Allowlisted HTML, its plain text, extracted data-URI images and drop counts.
// ERRORS: FILESRICHTEXTSEARCH_INVALID_INPUT for non-string/oversized HTML or too many
//         inline images; FILESRICHTEXTSEARCH_SIZE_LIMIT_EXCEEDED for an oversized image.
// END_CONTRACT: sanitizeRichText
// START_BLOCK_SANITIZE_HTML
export function sanitizeRichText(
  input: unknown,
  options: SanitizeRichTextOptions = {},
): SanitizedRichText {
  if (typeof input !== "string") {
    failInvalid("html", "must be a string.");
  }
  if (input.length > MAX_RICH_TEXT_LENGTH) {
    failInvalid("html", "must be a bounded rich-text document.");
  }
  const maxInlineImageBytes =
    options.maxInlineImageBytes === undefined
      ? MAX_INLINE_IMAGE_BYTES
      : requirePositiveInteger(
          options.maxInlineImageBytes,
          "options.maxInlineImageBytes",
        );
  const maxInlineImages =
    options.maxInlineImages === undefined
      ? MAX_INLINE_IMAGES
      : requirePositiveInteger(options.maxInlineImages, "options.maxInlineImages");

  const html = input;
  const parts: string[] = [];
  const textParts: string[] = [];
  const inlineImages: ExtractedInlineImage[] = [];
  const seenImageHashes = new Set<string>();
  let droppedImageCount = 0;
  let droppedElementCount = 0;
  let skipTag: string | null = null;
  let skipDepth = 0;
  let cursor = 0;

  const pushText = (raw: string): void => {
    // Text inside a dropped-content element (script/style/iframe/...) is never
    // emitted, so its body can never reach the sanitized output or plain text.
    if (skipTag !== null || raw.length === 0) {
      return;
    }
    const decoded = stripControlCharacters(decodeHtmlEntities(raw));
    parts.push(escapeHtmlText(decoded));
    textParts.push(decoded);
  };

  while (cursor < html.length) {
    const tagStart = html.indexOf("<", cursor);
    if (tagStart === -1) {
      pushText(html.slice(cursor));
      break;
    }
    if (tagStart > cursor) {
      pushText(html.slice(cursor, tagStart));
    }
    if (html.startsWith("<!--", tagStart)) {
      const commentEnd = html.indexOf("-->", tagStart + 4);
      cursor = commentEnd === -1 ? html.length : commentEnd + 3;
      continue;
    }
    if (html.startsWith("<![CDATA[", tagStart)) {
      const cdataEnd = html.indexOf("]]>", tagStart + 9);
      const end = cdataEnd === -1 ? html.length : cdataEnd;
      pushText(html.slice(tagStart + 9, end));
      cursor = cdataEnd === -1 ? html.length : cdataEnd + 3;
      continue;
    }
    if (html.startsWith("<!", tagStart)) {
      const declarationEnd = findTagEnd(html, tagStart);
      cursor = declarationEnd === -1 ? html.length : declarationEnd + 1;
      continue;
    }
    const tagEnd = findTagEnd(html, tagStart);
    if (tagEnd === -1) {
      pushText(html.slice(tagStart));
      break;
    }
    const rawTag = html.slice(tagStart, tagEnd + 1);
    cursor = tagEnd + 1;
    const tag = parseTag(rawTag);
    if (tag === null) {
      droppedElementCount += 1;
      continue;
    }
    if (skipTag !== null) {
      if (tag.name === skipTag) {
        if (tag.closing) {
          skipDepth -= 1;
          if (skipDepth <= 0) {
            skipTag = null;
            skipDepth = 0;
          }
        } else if (!tag.selfClosing) {
          skipDepth += 1;
        }
      }
      continue;
    }
    if (tag.name === "img") {
      if (tag.closing) {
        continue;
      }
      const source = tag.attributes.get("src");
      const dataUri = source === undefined ? null : DATA_IMAGE_PATTERN.exec(source.trim());
      if (dataUri === null) {
        droppedImageCount += 1;
        continue;
      }
      const media = normalizeMediaType(dataUri[1] ?? "image/png");
      const payload = (dataUri[2] ?? "").replace(/\s+/g, "");
      if (!BASE64_PATTERN.test(payload) || payload.length % 4 !== 0) {
        droppedImageCount += 1;
        continue;
      }
      let bytes: Uint8Array;
      try {
        bytes = decodeBase64(payload);
      } catch {
        droppedImageCount += 1;
        continue;
      }
      if (bytes.length > maxInlineImageBytes) {
        failSize(
          "html",
          "An inline image exceeds the maximum allowed size.",
        );
      }
      const digest = sha256Hex(bytes);
      if (!seenImageHashes.has(digest)) {
        if (inlineImages.length >= maxInlineImages) {
          failInvalid(
            "html",
            `must not contain more than ${maxInlineImages} inline images.`,
          );
        }
        seenImageHashes.add(digest);
        inlineImages.push(
          Object.freeze({
            mediaType: media.mediaType,
            extension: media.extension,
            bytes,
            sha256: digest,
            imageId: `img${digest.slice(0, 7)}`,
          }),
        );
      }
      continue;
    }
    if (!tag.closing && DROPPED_CONTENT_TAGS.has(tag.name)) {
      droppedElementCount += 1;
      if (!tag.selfClosing) {
        skipTag = tag.name;
        skipDepth = 1;
      }
      continue;
    }
    if (!ALLOWED_TAGS.has(tag.name)) {
      droppedElementCount += 1;
      continue;
    }
    if (tag.closing) {
      if (tag.name === "br") {
        continue;
      }
      parts.push(`</${tag.name}>`);
      if (BLOCK_TAGS.has(tag.name)) {
        textParts.push("\n");
      }
      continue;
    }
    if (tag.name === "br") {
      parts.push("<br>");
      textParts.push("\n");
      continue;
    }
    if (tag.name === "a") {
      const rawHref = tag.attributes.get("href");
      const href = rawHref === undefined ? null : safeHref(rawHref);
      parts.push(href === null ? "<a>" : `<a href="${escapeHtmlAttribute(href)}">`);
      continue;
    }
    parts.push(`<${tag.name}>`);
    if (BLOCK_TAGS.has(tag.name)) {
      textParts.push("\n");
    }
  }

  const text = textParts
    .join("")
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  return Object.freeze({
    html: parts.join(""),
    text,
    inlineImages: Object.freeze(inlineImages),
    droppedImageCount,
    droppedElementCount,
  });
}
// END_BLOCK_SANITIZE_HTML

// ---------------------------------------------------------------------------
// Logging
// ---------------------------------------------------------------------------

function resolveLogger(logger: DatabaseLogger): DatabaseLogger {
  if (
    logger === null ||
    typeof logger !== "object" ||
    typeof logger.info !== "function"
  ) {
    failInvalid("logger", "must provide an info() function.");
  }
  return logger;
}

function logSafely(
  logger: DatabaseLogger,
  level: "info" | "warn" | "error",
  message: string,
): void {
  try {
    logger[level]?.(message);
  } catch {
    // Logging must never change transaction state or expose an injected error.
  }
}

// ---------------------------------------------------------------------------
// Runtime composition
// ---------------------------------------------------------------------------

export interface FilesServiceOptions {
  readonly transactions: FilesTransactionManager;
  readonly clock: Clock;
  readonly logger: DatabaseLogger;
  readonly idGenerator: IdGenerator;
  readonly storage: ObjectStoragePort;
  readonly visibility: FilesVisibilityPort;
  readonly virusScanner: VirusScanPort;
  /** Upload byte limit; defaults to 25 MiB (dump has no explicit limit). */
  readonly maxAttachmentBytes?: number;
  /** Inline rich-text image limit; defaults to 5 MiB per image. */
  readonly maxInlineImageBytes?: number;
  /** Inline rich-text image count limit; defaults to 20 per document. */
  readonly maxInlineImages?: number;
  /** Константы.СпособХраненияФайлов; the dump reads a blank value as ВБазе. */
  readonly defaultStorageMethod?: FileStorageMethod;
}

interface FilesRuntime {
  readonly transactions: FilesTransactionManager;
  readonly clock: Clock;
  readonly logger: DatabaseLogger;
  readonly idGenerator: IdGenerator;
  readonly storage: ObjectStoragePort;
  readonly visibility: FilesVisibilityPort;
  readonly virusScanner: VirusScanPort;
  readonly maxAttachmentBytes: number;
  readonly maxInlineImageBytes: number;
  readonly maxInlineImages: number;
  readonly defaultStorageMethod: FileStorageMethod;
}

function createRuntime(options: FilesServiceOptions): FilesRuntime {
  const record = requireInputRecord(options, "options");
  const transactions = record["transactions"];
  if (
    transactions === null ||
    typeof transactions !== "object" ||
    typeof (transactions as { run?: unknown }).run !== "function"
  ) {
    failInvalid("options.transactions", "must provide a transaction manager.");
  }
  const clock = record["clock"];
  if (
    clock === null ||
    typeof clock !== "object" ||
    typeof (clock as { now?: unknown }).now !== "function"
  ) {
    failInvalid("options.clock", "must provide a clock with now().");
  }
  if (typeof record["idGenerator"] !== "function") {
    failInvalid("options.idGenerator", "must provide an id generator function.");
  }
  const storage = record["storage"];
  if (
    storage === null ||
    typeof storage !== "object" ||
    typeof (storage as { put?: unknown }).put !== "function" ||
    typeof (storage as { get?: unknown }).get !== "function" ||
    typeof (storage as { delete?: unknown }).delete !== "function"
  ) {
    failInvalid("options.storage", "must provide an object storage port.");
  }
  const visibility = record["visibility"];
  if (
    visibility === null ||
    typeof visibility !== "object" ||
    typeof (visibility as { resolveOwner?: unknown }).resolveOwner !== "function"
  ) {
    failInvalid("options.visibility", "must provide a visibility port.");
  }
  const virusScanner = record["virusScanner"];
  if (
    virusScanner === null ||
    typeof virusScanner !== "object" ||
    typeof (virusScanner as { scan?: unknown }).scan !== "function"
  ) {
    failInvalid("options.virusScanner", "must provide a virus-scan port.");
  }
  const maxAttachmentBytes =
    record["maxAttachmentBytes"] === undefined
      ? MAX_ATTACHMENT_BYTES
      : requirePositiveInteger(
          record["maxAttachmentBytes"],
          "options.maxAttachmentBytes",
        );
  const maxInlineImageBytes =
    record["maxInlineImageBytes"] === undefined
      ? MAX_INLINE_IMAGE_BYTES
      : requirePositiveInteger(
          record["maxInlineImageBytes"],
          "options.maxInlineImageBytes",
        );
  const maxInlineImages =
    record["maxInlineImages"] === undefined
      ? MAX_INLINE_IMAGES
      : requirePositiveInteger(record["maxInlineImages"], "options.maxInlineImages");
  const defaultStorageMethod =
    record["defaultStorageMethod"] === undefined
      ? "ВБазе"
      : requireStorageMethod(
          record["defaultStorageMethod"],
          "options.defaultStorageMethod",
        );
  return Object.freeze({
    transactions: options.transactions,
    clock: options.clock,
    logger: resolveLogger(options.logger),
    idGenerator: options.idGenerator,
    storage: options.storage,
    visibility: options.visibility,
    virusScanner: options.virusScanner,
    maxAttachmentBytes,
    maxInlineImageBytes,
    maxInlineImages,
    defaultStorageMethod,
  });
}

function nowUtc(runtime: FilesRuntime): UtcTimestamp {
  return requireUtc(runtime.clock.now(), "clock.now");
}

function nextId(runtime: FilesRuntime): string {
  const generated = runtime.idGenerator();
  if (typeof generated !== "string" || generated.length === 0) {
    failInvalid("idGenerator", "must return a non-empty identifier.");
  }
  return requireId(generated, "idGenerator");
}

async function runTransaction<TResult>(
  runtime: FilesRuntime,
  operation: (transaction: FilesTransaction) => Promise<TResult>,
): Promise<TResult> {
  try {
    return await runtime.transactions.run(operation);
  } catch (error) {
    if (isFilesRichTextSearchError(error)) {
      throw error;
    }
    failTransaction(error);
  }
}

// ---------------------------------------------------------------------------
// Owner authorization (injected oracle + tenant/counterparty isolation)
// ---------------------------------------------------------------------------

function requireAuthorityProjection(
  value: unknown,
): FilesOwnerAuthority | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  const record = value as Record<string, unknown>;
  const tenantId = record["tenantId"];
  const counterpartyId = record["counterpartyId"];
  const readable = record["readable"];
  const writable = record["writable"];
  if (
    typeof tenantId !== "string" ||
    tenantId.length === 0 ||
    tenantId.length > MAX_ID_LENGTH ||
    CONTROL_CHARACTER_PATTERN.test(tenantId) ||
    (counterpartyId !== null &&
      (typeof counterpartyId !== "string" ||
        counterpartyId.length === 0 ||
        counterpartyId.length > MAX_ID_LENGTH)) ||
    typeof readable !== "boolean" ||
    typeof writable !== "boolean"
  ) {
    return null;
  }
  return Object.freeze({
    tenantId,
    counterpartyId: counterpartyId as string | null,
    readable,
    writable,
  });
}

async function resolveOwnerAuthority(
  runtime: FilesRuntime,
  actor: FilesActor,
  owner: AttachmentOwner,
): Promise<FilesOwnerAuthority | null> {
  try {
    const projection = await runtime.visibility.resolveOwner({
      tenantId: actor.kind === "internal" ? actor.employerId : null,
      owner,
    });
    return requireAuthorityProjection(projection);
  } catch {
    // A port failure is indistinguishable from an unavailable owner.
    return null;
  }
}

function ownerScopeMatches(
  actor: FilesActor,
  authority: FilesOwnerAuthority,
): boolean {
  if (actor.kind === "internal") {
    return authority.tenantId === actor.employerId;
  }
  return (
    authority.counterpartyId !== null &&
    authority.counterpartyId === actor.employerId
  );
}

/**
 * Read access is one uniform ACCESS_DENIED for missing, forbidden and
 * cross-tenant owners. Write access is a POLICY_VIOLATION because the actor is
 * acting on a known object and needs an actionable refusal.
 */
async function requireOwnerAccess(
  runtime: FilesRuntime,
  actor: FilesActor,
  owner: AttachmentOwner,
  access: "read" | "write",
): Promise<FilesOwnerAuthority> {
  const authority = await resolveOwnerAuthority(runtime, actor, owner);
  const permission = FILES_OWNER_PERMISSIONS[owner.kind][access];
  if (
    authority === null ||
    !ownerScopeMatches(actor, authority) ||
    !actorHasPermission(actor, permission) ||
    (access === "read" && !authority.readable) ||
    (access === "write" && !authority.writable)
  ) {
    // One denial for every unavailable/forbidden owner in both directions, so
    // the error surface never reveals whether the owner or record exists.
    failAccessDenied();
  }
  logSafely(
    runtime.logger,
    "info",
    `${
      access === "read"
        ? FILES_LOG_MARKERS.authorizeRead
        : FILES_LOG_MARKERS.authorizeWrite
    } Owner access granted.`,
  );
  return authority;
}

// ---------------------------------------------------------------------------
// Attachment persistence internals
// ---------------------------------------------------------------------------

function buildRevision(input: {
  readonly version: bigint;
  readonly action: AttachmentRevision["action"];
  readonly actorId: string;
  readonly at: UtcTimestamp;
  readonly filename: string;
  readonly contentType: string;
  readonly sizeBytes: number;
  readonly storageMethod: FileStorageMethod;
  readonly deletedAt: UtcTimestamp | null;
}): AttachmentRevision {
  return Object.freeze({ ...input });
}

interface PersistAttachmentInput {
  readonly tenantId: string;
  readonly owner: AttachmentOwner;
  readonly filename: string;
  readonly contentType: string;
  readonly bytes: Uint8Array;
  readonly storageMethod: FileStorageMethod;
  readonly fileType: AttachedFileType;
  readonly imageId: string | null;
  readonly sourceKey: string | null;
  readonly uuid: string | null;
  readonly author: {
    readonly actorId: string;
    readonly kind: FilesActorKind;
    readonly employeeId: string | null;
  };
  readonly authority: FilesOwnerAuthority;
  readonly indexSearch: boolean;
}

async function persistAttachment(
  runtime: FilesRuntime,
  transaction: FilesTransaction,
  input: PersistAttachmentInput,
): Promise<Attachment> {
  const checksum = sha256Hex(input.bytes);
  const scanned = await scanContent(runtime, {
    filename: input.filename,
    contentType: input.contentType,
    sizeBytes: input.bytes.length,
    checksumSha256: checksum,
    bytes: input.bytes,
  });
  const now = nowUtc(runtime);
  const uuid =
    input.uuid === null ? requireUuid(randomUUID(), "uuid") : input.uuid;
  const storageKey = deriveStorageKey({
    tenantId: input.tenantId,
    owner: input.owner,
    uuid,
  });
  try {
    await runtime.storage.put({
      key: storageKey,
      bytes: input.bytes,
      contentType: input.contentType,
    });
  } catch (error) {
    failStorage(error);
  }
  try {
    const attachment: Attachment = Object.freeze({
      id: nextId(runtime),
      tenantId: input.tenantId,
      owner: input.owner,
      uuid,
      filename: input.filename,
      contentType: input.contentType,
      sizeBytes: input.bytes.length,
      storageMethod: input.storageMethod,
      storageKey,
      checksumSha256: checksum,
      fileType: input.fileType,
      imageId: input.imageId,
      sourceKey: input.sourceKey,
      authorActorId: input.author.actorId,
      authorKind: input.author.kind,
      authorEmployeeId: input.author.employeeId,
      savedAt: now,
      virusScan: scanned,
      deletedAt: null,
      deletedByActorId: null,
      version: 1n,
      createdAt: now,
      updatedAt: now,
      revisions: Object.freeze([
        buildRevision({
          version: 1n,
          action: "created",
          actorId: input.author.actorId,
          at: now,
          filename: input.filename,
          contentType: input.contentType,
          sizeBytes: input.bytes.length,
          storageMethod: input.storageMethod,
          deletedAt: null,
        }),
      ]),
    });
    await transaction.attachments.insert(attachment);
    await syncAttachmentSearch(
      transaction,
      attachment,
      input.authority,
      now,
      input.indexSearch,
    );
    return attachment;
  } catch (error) {
    // Best-effort orphan cleanup; the transaction has already discarded rows.
    try {
      await runtime.storage.delete(storageKey);
    } catch {
      // Deferred orphan-object cleanup is a background-jobs concern.
    }
    throw error;
  }
}

async function scanContent(
  runtime: FilesRuntime,
  input: VirusScanInput,
): Promise<VirusScanRecord> {
  let verdict: unknown;
  try {
    verdict = await runtime.virusScanner.scan(input);
  } catch (error) {
    failScanUnavailable(error);
  }
  if (
    verdict === null ||
    typeof verdict !== "object" ||
    typeof (verdict as { clean?: unknown }).clean !== "boolean"
  ) {
    failScanUnavailable();
  }
  const clean = (verdict as { clean: boolean }).clean;
  if (!clean) {
    throw new FilesRichTextSearchError(
      "FILESRICHTEXTSEARCH_SCAN_REJECTED",
      "The uploaded content was rejected by the virus scan.",
      { field: "content", reason: "virus-detected" },
    );
  }
  const engineValue = (verdict as { engine?: unknown }).engine;
  const engine =
    typeof engineValue === "string" &&
    engineValue.length > 0 &&
    engineValue.length <= 64 &&
    !CONTROL_CHARACTER_PATTERN.test(engineValue)
      ? engineValue
      : "unknown";
  return Object.freeze({
    status: "clean" as const,
    engine,
    scannedAt: nowUtc(runtime),
  });
}

function searchDocumentId(
  sourceKind: SearchSourceKind,
  sourceId: string,
): string {
  return `${sourceKind}:${sourceId}`;
}

async function syncAttachmentSearch(
  transaction: FilesTransaction,
  attachment: Attachment,
  authority: FilesOwnerAuthority,
  at: UtcTimestamp,
  index: boolean,
): Promise<void> {
  if (!index || attachment.fileType === "ФайлКартинкиСообщения") {
    await transaction.search.remove({
      sourceKind: "attachment",
      sourceId: attachment.id,
    });
    return;
  }
  await transaction.search.upsert(
    Object.freeze({
      id: searchDocumentId("attachment", attachment.id),
      tenantId: attachment.tenantId,
      counterpartyId: authority.counterpartyId,
      sourceKind: "attachment" as const,
      sourceId: attachment.id,
      owner: attachment.owner,
      title: attachment.filename,
      text: attachment.filename,
      updatedAt: at,
    }),
  );
}

async function getObject(
  runtime: FilesRuntime,
  key: string,
): Promise<Uint8Array | null> {
  try {
    const value = await runtime.storage.get(key);
    if (value === null) {
      return null;
    }
    if (!(value instanceof Uint8Array)) {
      failStorage();
    }
    return value;
  } catch (error) {
    if (isFilesRichTextSearchError(error)) {
      throw error;
    }
    failStorage(error);
  }
}

async function findAttachment(
  transaction: FilesTransaction,
  locator: AttachmentLocator,
): Promise<Attachment | null> {
  if ("attachmentId" in locator) {
    return transaction.attachments.findById(locator.attachmentId);
  }
  return transaction.attachments.findByUuid(locator.uuid);
}

// ---------------------------------------------------------------------------
// Public services
// ---------------------------------------------------------------------------

export interface AttachmentService {
  /** Create an attachment or replay the committed one by sourceKey/UUID. */
  readonly upload: (
    actor: unknown,
    input: UploadAttachmentInput,
  ) => Promise<AttachmentWriteResult>;
  readonly update: (
    actor: unknown,
    input: UpdateAttachmentInput,
  ) => Promise<AttachmentMutation>;
  /** ПометкаУдаления with attribution; `deleted=false` restores. */
  readonly softDelete: (
    actor: unknown,
    input: SoftDeleteAttachmentInput,
  ) => Promise<AttachmentMutation>;
  readonly get: (
    actor: unknown,
    locator: AttachmentLocator,
  ) => Promise<Attachment>;
  readonly list: (
    actor: unknown,
    input: ListAttachmentsInput,
  ) => Promise<AttachmentListQueryResult>;
}

export interface FileDownloadService {
  readonly download: (
    actor: unknown,
    locator: AttachmentLocator,
  ) => Promise<DownloadedFile>;
}

export interface DownloadedFile {
  readonly attachment: Attachment;
  readonly bytes: Uint8Array;
  readonly filename: string;
  readonly contentType: string;
  readonly sizeBytes: number;
  readonly checksumSha256: string;
  /** Always a download, never inline (SVG/HTML must not execute in the app origin). */
  readonly disposition: "attachment";
}

export interface RichTextService {
  /** Sanitize and persist a formatted-text document, extracting inline images. */
  readonly process: (
    actor: unknown,
    input: ProcessRichTextInput,
  ) => Promise<RichTextProcessResult>;
  /** Pure allowlist sanitizer exposed for callers and tests. */
  readonly sanitize: (html: unknown) => SanitizedRichText;
}

export interface SearchService {
  readonly index: (
    actor: unknown,
    input: IndexSearchDocumentInput,
  ) => Promise<SearchDocument>;
  readonly remove: (
    actor: unknown,
    input: RemoveSearchDocumentInput,
  ) => Promise<void>;
  readonly search: (actor: unknown, query: SearchQuery) => Promise<SearchResult>;
}

// START_CONTRACT: uploadAttachment
// INPUTS: Authenticated actor, owner reference, filename, bytes and optional
//         storage method/file type/UUID/source key.
// OUTPUTS: Committed attachment and whether it was newly created (replay returns created=false).
// ERRORS: canonical FILESRICHTEXTSEARCH_* errors; background/cross-tenant owners
//         are denied without distinguishing missing from forbidden.
// END_CONTRACT: uploadAttachment
// START_BLOCK_UPLOAD_ATTACHMENT
async function uploadAttachment(
  runtime: FilesRuntime,
  actorInput: unknown,
  inputInput: unknown,
): Promise<AttachmentWriteResult> {
  const actor = requireActor(actorInput);
  const parsed = requireUploadInput(inputInput);
  if (parsed.content.length > runtime.maxAttachmentBytes) {
    failSize(
      "content",
      "The attachment exceeds the maximum allowed size.",
    );
  }
  return runTransaction(runtime, async (transaction) => {
    const authority = await requireOwnerAccess(runtime, actor, parsed.owner, "write");
    const checksum = sha256Hex(parsed.content);
    const existing = await findReplayAttachment(transaction, {
      tenantId: authority.tenantId,
      owner: parsed.owner,
      sourceKey: parsed.sourceKey,
      uuid: parsed.uuid,
      checksum,
      sizeBytes: parsed.content.length,
    });
    if (existing !== null) {
      logSafely(
        runtime.logger,
        "info",
        `${FILES_LOG_MARKERS.uploadAttachment} Attachment replay returned the committed record.`,
      );
      return Object.freeze({ attachment: existing, created: false });
    }
    const attachment = await persistAttachment(runtime, transaction, {
      tenantId: authority.tenantId,
      owner: parsed.owner,
      filename: parsed.filename,
      contentType: deriveContentType(parsed.filename),
      bytes: parsed.content,
      storageMethod: parsed.storageMethod ?? runtime.defaultStorageMethod,
      fileType: parsed.fileType ?? "ДругойФайл",
      imageId: parsed.imageId,
      sourceKey: parsed.sourceKey,
      uuid: parsed.uuid,
      author: {
        actorId: actor.id,
        kind: actor.kind,
        employeeId: actor.employeeId ?? null,
      },
      authority,
      indexSearch: true,
    });
    logSafely(
      runtime.logger,
      "info",
      `${FILES_LOG_MARKERS.uploadAttachment} Attachment stored with scan evidence.`,
    );
    return Object.freeze({ attachment, created: true });
  });
}
// END_BLOCK_UPLOAD_ATTACHMENT

async function findReplayAttachment(
  transaction: FilesTransaction,
  input: {
    readonly tenantId: string;
    readonly owner: AttachmentOwner;
    readonly sourceKey: string | null;
    readonly uuid: string | null;
    readonly checksum: string;
    readonly sizeBytes: number;
  },
): Promise<Attachment | null> {
  let existing: Attachment | null = null;
  if (input.sourceKey !== null) {
    existing = await transaction.attachments.findBySourceKey({
      tenantId: input.tenantId,
      owner: input.owner,
      sourceKey: input.sourceKey,
    });
  }
  if (existing === null && input.uuid !== null) {
    existing = await transaction.attachments.findByUuid(input.uuid);
  }
  if (existing === null) {
    return null;
  }
  const sameRecord =
    existing.tenantId === input.tenantId &&
    existing.owner.kind === input.owner.kind &&
    existing.owner.id === input.owner.id &&
    existing.checksumSha256 === input.checksum &&
    existing.sizeBytes === input.sizeBytes &&
    (input.uuid === null || existing.uuid === input.uuid);
  if (!sameRecord) {
    failDuplicateSource(input.sourceKey === null ? "uuid" : "sourceKey");
  }
  return existing;
}

async function updateAttachment(
  runtime: FilesRuntime,
  actorInput: unknown,
  inputInput: unknown,
): Promise<AttachmentMutation> {
  const actor = requireActor(actorInput);
  const parsed = requireUpdateInput(inputInput);
  return runTransaction(runtime, async (transaction) => {
    const current = await transaction.attachments.findById(parsed.attachmentId);
    if (current === null) {
      failAccessDenied();
    }
    const authority = await requireOwnerAccess(
      runtime,
      actor,
      current.owner,
      "write",
    );
    if (current.deletedAt !== null) {
      failPolicy(
        "A soft-deleted attachment must be restored before it can be updated.",
        "attachmentId",
        "attachment-deleted",
      );
    }
    const filename = parsed.filename ?? current.filename;
    const contentType =
      parsed.filename === null
        ? current.contentType
        : deriveContentType(filename);
    const fileType = parsed.fileType ?? current.fileType;
    const now = nowUtc(runtime);
    const version = current.version + 1n;
    const updated: Attachment = Object.freeze({
      ...current,
      filename,
      contentType,
      fileType,
      version,
      updatedAt: now,
      revisions: Object.freeze([
        ...current.revisions,
        buildRevision({
          version,
          action: "updated",
          actorId: actor.id,
          at: now,
          filename,
          contentType,
          sizeBytes: current.sizeBytes,
          storageMethod: current.storageMethod,
          deletedAt: current.deletedAt,
        }),
      ]),
    });
    await transaction.attachments.save(updated, parsed.expectedVersion);
    await syncAttachmentSearch(transaction, updated, authority, now, true);
    logSafely(
      runtime.logger,
      "info",
      `${FILES_LOG_MARKERS.updateAttachment} Attachment metadata updated with a history snapshot.`,
    );
    return Object.freeze({ attachment: updated, changed: true });
  });
}

// START_CONTRACT: softDeleteAttachment
// INPUTS: Authenticated actor, attachment id, expected version and the desired
//         ПометкаУдаления state.
// OUTPUTS: The marked/restored attachment; replay of the same state is changed=false.
// ERRORS: FILESRICHTEXTSEARCH_* typed errors, including VERSION_CONFLICT.
// END_CONTRACT: softDeleteAttachment
// START_BLOCK_SOFT_DELETE
async function softDeleteAttachment(
  runtime: FilesRuntime,
  actorInput: unknown,
  inputInput: unknown,
): Promise<AttachmentMutation> {
  const actor = requireActor(actorInput);
  const parsed = requireSoftDeleteInput(inputInput);
  return runTransaction(runtime, async (transaction) => {
    const current = await transaction.attachments.findById(parsed.attachmentId);
    if (current === null) {
      failAccessDenied();
    }
    const authority = await requireOwnerAccess(
      runtime,
      actor,
      current.owner,
      "write",
    );
    const alreadyMarked = current.deletedAt !== null;
    if (parsed.deleted === alreadyMarked) {
      return Object.freeze({ attachment: current, changed: false });
    }
    const now = nowUtc(runtime);
    const version = current.version + 1n;
    const deletedAt = parsed.deleted ? now : null;
    const deletedByActorId = parsed.deleted ? actor.id : null;
    const updated: Attachment = Object.freeze({
      ...current,
      deletedAt,
      deletedByActorId,
      version,
      updatedAt: now,
      revisions: Object.freeze([
        ...current.revisions,
        buildRevision({
          version,
          action: parsed.deleted ? "deleted" : "restored",
          actorId: actor.id,
          at: now,
          filename: current.filename,
          contentType: current.contentType,
          sizeBytes: current.sizeBytes,
          storageMethod: current.storageMethod,
          deletedAt,
        }),
      ]),
    });
    await transaction.attachments.save(updated, parsed.expectedVersion);
    await syncAttachmentSearch(
      transaction,
      updated,
      authority,
      now,
      !parsed.deleted,
    );
    logSafely(
      runtime.logger,
      "info",
      `${FILES_LOG_MARKERS.softDelete} ${
        parsed.deleted ? "Attachment marked for deletion" : "Attachment deletion mark cleared"
      } with attribution.`,
    );
    return Object.freeze({ attachment: updated, changed: true });
  });
}
// END_BLOCK_SOFT_DELETE

// START_CONTRACT: getAttachment
// INPUTS: Authenticated actor and an attachment id or opaque UUID.
// OUTPUTS: Permission-projected attachment metadata with its history.
// ERRORS: One uniform ACCESS_DENIED for missing, deleted, forbidden or foreign-tenant records.
// END_CONTRACT: getAttachment
async function getAttachment(
  runtime: FilesRuntime,
  actorInput: unknown,
  locatorInput: unknown,
): Promise<Attachment> {
  const actor = requireActor(actorInput);
  const locator = requireAttachmentLocator(locatorInput);
  return runTransaction(runtime, async (transaction) => {
    const attachment = await findAttachment(transaction, locator);
    if (attachment === null) {
      failAccessDenied();
    }
    await requireOwnerAccess(runtime, actor, attachment.owner, "read");
    if (attachment.deletedAt !== null) {
      failAccessDenied();
    }
    return attachment;
  });
}

// START_CONTRACT: listAttachments
// INPUTS: Authenticated actor, owner reference and an include-deleted filter.
// OUTPUTS: Deterministically ordered attachment metadata for the owner.
// ERRORS: One uniform ACCESS_DENIED when the owner is unavailable or forbidden.
// END_CONTRACT: listAttachments
// START_BLOCK_LIST_ATTACHMENTS
async function listAttachments(
  runtime: FilesRuntime,
  actorInput: unknown,
  inputInput: unknown,
): Promise<AttachmentListQueryResult> {
  const actor = requireActor(actorInput);
  const parsed = requireListInput(inputInput);
  return runTransaction(runtime, async (transaction) => {
    const authority = await requireOwnerAccess(runtime, actor, parsed.owner, "read");
    const records = await transaction.attachments.listByOwner({
      tenantId: authority.tenantId,
      owner: parsed.owner,
      includeDeleted: parsed.includeDeleted,
    });
    const visible = records
      .filter((attachment) => attachment.tenantId === authority.tenantId)
      .sort((left, right) => {
        if (left.savedAt !== right.savedAt) {
          return left.savedAt < right.savedAt ? 1 : -1;
        }
        return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
      });
    logSafely(
      runtime.logger,
      "info",
      `${FILES_LOG_MARKERS.listAttachments} Attachment metadata listed.`,
    );
    return Object.freeze({ attachments: Object.freeze(visible) });
  });
}
// END_BLOCK_LIST_ATTACHMENTS

// START_CONTRACT: downloadAttachment
// INPUTS: Authenticated actor and an attachment id or opaque UUID.
// OUTPUTS: Authorized bytes with filename, content type, size and sha256; always attachment disposition.
// ERRORS: Uniform ACCESS_DENIED without existence leak; CHECKSUM_MISMATCH when bytes
//         were corrupted; STORAGE_FAILED when the object is missing or unreadable.
// END_CONTRACT: downloadAttachment
// START_BLOCK_AUTHORIZE_DOWNLOAD
async function downloadAttachment(
  runtime: FilesRuntime,
  actorInput: unknown,
  locatorInput: unknown,
): Promise<DownloadedFile> {
  const actor = requireActor(actorInput);
  const locator = requireAttachmentLocator(locatorInput);
  return runTransaction(runtime, async (transaction) => {
    const attachment = await findAttachment(transaction, locator);
    if (attachment === null) {
      failAccessDenied();
    }
    await requireOwnerAccess(runtime, actor, attachment.owner, "read");
    if (attachment.deletedAt !== null) {
      failAccessDenied();
    }
    logSafely(
      runtime.logger,
      "info",
      `${FILES_LOG_MARKERS.authorizeDownload} Object-level download authorization succeeded.`,
    );
    const bytes = await getObject(runtime, attachment.storageKey);
    if (bytes === null) {
      failStorage();
    }
    if (bytes.length !== attachment.sizeBytes) {
      failChecksum("size-mismatch");
    }
    const actual = sha256Hex(bytes);
    if (!constantTimeEqualHex(actual, attachment.checksumSha256)) {
      failChecksum("checksum-mismatch");
    }
    logSafely(
      runtime.logger,
      "info",
      `${FILES_LOG_MARKERS.verifyChecksum} Stored object integrity verified.`,
    );
    return Object.freeze({
      attachment,
      bytes,
      filename: attachment.filename,
      contentType: attachment.contentType,
      sizeBytes: attachment.sizeBytes,
      checksumSha256: attachment.checksumSha256,
      disposition: "attachment" as const,
    });
  });
}
// END_BLOCK_AUTHORIZE_DOWNLOAD

// START_CONTRACT: processRichText
// INPUTS: Authenticated actor, owner reference, untrusted HTML and an optional source key.
// OUTPUTS: Sanitized HTML, plain text, extracted image attachments, and the stored rich-text reference.
// ERRORS: FILESRICHTEXTSEARCH_* typed errors (policy, size, storage, duplicate source).
// END_CONTRACT: processRichText
// START_BLOCK_EXTRACT_IMAGES
async function processRichText(
  runtime: FilesRuntime,
  actorInput: unknown,
  inputInput: unknown,
): Promise<RichTextProcessResult> {
  const actor = requireActor(actorInput);
  const parsed = requireProcessRichTextInput(inputInput);
  return runTransaction(runtime, async (transaction) => {
    const authority = await requireOwnerAccess(runtime, actor, parsed.owner, "write");
    logSafely(
      runtime.logger,
      "info",
      `${FILES_LOG_MARKERS.sanitizeHtml} Rich-text document sanitized with the allowlist policy.`,
    );
    const sanitized = sanitizeRichText(parsed.html, {
      maxInlineImageBytes: runtime.maxInlineImageBytes,
      maxInlineImages: runtime.maxInlineImages,
    });
    const images: Attachment[] = [];
    let createdImageCount = 0;
    for (const [index, image] of sanitized.inlineImages.entries()) {
      const filename = `image-${index + 1}.${image.extension}`;
      const sourceKey =
        parsed.sourceKey === null
          ? null
          : `${parsed.sourceKey}#image-${index + 1}`;
      if (sourceKey !== null) {
        const existing = await transaction.attachments.findBySourceKey({
          tenantId: authority.tenantId,
          owner: parsed.owner,
          sourceKey,
        });
        if (existing !== null) {
          if (existing.checksumSha256 !== image.sha256) {
            failDuplicateSource("sourceKey");
          }
          images.push(existing);
          continue;
        }
      }
      const attachment = await persistAttachment(runtime, transaction, {
        tenantId: authority.tenantId,
        owner: parsed.owner,
        filename,
        contentType: requireContentType(image.mediaType, "image.mediaType"),
        bytes: image.bytes,
        // The dump stores inline message images in ДанныеФайла and reads a blank
        // СпособХраненияФайла as ВБазе, so extracted images always use ВБазе.
        storageMethod: "ВБазе",
        fileType: "ФайлКартинкиСообщения",
        imageId: image.imageId,
        sourceKey,
        uuid: null,
        author: {
          actorId: actor.id,
          kind: actor.kind,
          employeeId: actor.employeeId ?? null,
        },
        authority,
        indexSearch: false,
      });
      images.push(attachment);
      createdImageCount += 1;
    }
    const richTextReference = parsed.sourceKey ?? randomUUID();
    const richTextRef = deriveRichTextKey({
      tenantId: authority.tenantId,
      owner: parsed.owner,
      reference: richTextReference,
    });
    const richTextBytes = new TextEncoder().encode(sanitized.html);
    try {
      await runtime.storage.put({
        key: richTextRef,
        bytes: richTextBytes,
        contentType: "text/html; charset=utf-8",
      });
    } catch (error) {
      failStorage(error);
    }
    logSafely(
      runtime.logger,
      "info",
      `${FILES_LOG_MARKERS.extractImages} Inline images extracted into separately authorized attachments.`,
    );
    return Object.freeze({
      html: sanitized.html,
      text: sanitized.text,
      images: Object.freeze(images),
      createdImageCount,
      richTextRef,
      richTextChecksumSha256: sha256Hex(richTextBytes),
      richTextSizeBytes: richTextBytes.length,
    });
  });
}
// END_BLOCK_EXTRACT_IMAGES

// START_CONTRACT: indexSearchDocument
// INPUTS: Authenticated actor, source kind/id, owner reference, title and plain text.
// OUTPUTS: Committed search document with tenant and counterparty scope.
// ERRORS: FILESRICHTEXTSEARCH_POLICY_VIOLATION when the actor may not write the owner.
// END_CONTRACT: indexSearchDocument
async function indexSearchDocument(
  runtime: FilesRuntime,
  actorInput: unknown,
  inputInput: unknown,
): Promise<SearchDocument> {
  const actor = requireActor(actorInput);
  const parsed = requireSearchIndexInput(inputInput);
  return runTransaction(runtime, async (transaction) => {
    const authority = await requireOwnerAccess(runtime, actor, parsed.owner, "write");
    const now = nowUtc(runtime);
    const document: SearchDocument = Object.freeze({
      id: searchDocumentId(parsed.sourceKind, parsed.sourceId),
      tenantId: authority.tenantId,
      counterpartyId: authority.counterpartyId,
      sourceKind: parsed.sourceKind,
      sourceId: parsed.sourceId,
      owner: parsed.owner,
      title: parsed.title,
      text: parsed.text,
      updatedAt: now,
    });
    await transaction.search.upsert(document);
    logSafely(
      runtime.logger,
      "info",
      `${FILES_LOG_MARKERS.indexSearch} Search document indexed without secret fields.`,
    );
    return document;
  });
}

interface ParsedSearchIndexInput {
  readonly sourceKind: SearchSourceKind;
  readonly sourceId: string;
  readonly owner: AttachmentOwner;
  readonly title: string;
  readonly text: string;
}

function requireSearchIndexInput(value: unknown): ParsedSearchIndexInput {
  const record = requireInputRecord(value, "input");
  const sourceKind = record["sourceKind"];
  if (
    typeof sourceKind !== "string" ||
    !SEARCH_SOURCE_KIND_SET.has(sourceKind)
  ) {
    failInvalid(
      "sourceKind",
      "must be one of the canonical search source kinds (attachment, comment).",
    );
  }
  return Object.freeze({
    sourceKind: sourceKind as SearchSourceKind,
    sourceId: requireId(record["sourceId"], "sourceId"),
    owner: requireOwner(record["owner"], "owner"),
    title: requireText(record["title"], "title", MAX_TITLE_LENGTH),
    text: requireText(record["text"], "text", MAX_SEARCH_TEXT_LENGTH),
  });
}

// START_CONTRACT: removeSearchDocument
// INPUTS: Authenticated actor and a source kind/id.
// OUTPUTS: Idempotent removal of the indexed document.
// ERRORS: FILESRICHTEXTSEARCH_* policy errors when the actor may not write the owner.
// END_CONTRACT: removeSearchDocument
async function removeSearchDocument(
  runtime: FilesRuntime,
  actorInput: unknown,
  inputInput: unknown,
): Promise<void> {
  const actor = requireActor(actorInput);
  const record = requireInputRecord(inputInput, "input");
  const sourceKind = record["sourceKind"];
  if (typeof sourceKind !== "string" || !SEARCH_SOURCE_KIND_SET.has(sourceKind)) {
    failInvalid(
      "sourceKind",
      "must be one of the canonical search source kinds (attachment, comment).",
    );
  }
  const sourceId = requireId(record["sourceId"], "sourceId");
  await runTransaction(runtime, async (transaction) => {
    const document = await transaction.search.find({
      sourceKind: sourceKind as SearchSourceKind,
      sourceId,
    });
    if (document === null) {
      return;
    }
    await requireOwnerAccess(runtime, actor, document.owner, "write");
    await transaction.search.remove({
      sourceKind: document.sourceKind,
      sourceId: document.sourceId,
    });
    logSafely(
      runtime.logger,
      "info",
      `${FILES_LOG_MARKERS.indexSearch} Search document removed.`,
    );
  });
}

interface ParsedSearchQuery {
  readonly terms: readonly string[];
  readonly sourceKinds: readonly SearchSourceKind[] | null;
  readonly offset: number;
  readonly limit: number;
}

function requireSearchQuery(value: unknown): ParsedSearchQuery {
  const record = requireInputRecord(value, "query");
  const rawQuery = requireBoundedString(
    record["query"],
    "query",
    MAX_SEARCH_QUERY_LENGTH,
  );
  const terms = rawQuery
    .normalize("NFC")
    .toLowerCase()
    .split(/\s+/)
    .filter((term) => term.length > 0);
  if (terms.length === 0) {
    failInvalid("query", "must contain at least one search term.");
  }
  if (terms.length > MAX_SEARCH_TERMS) {
    failInvalid(
      "query",
      `must not contain more than ${MAX_SEARCH_TERMS} search terms.`,
    );
  }
  let sourceKinds: readonly SearchSourceKind[] | null = null;
  if (has(record, "sourceKinds")) {
    const rawKinds = record["sourceKinds"];
    if (!Array.isArray(rawKinds) || rawKinds.length === 0) {
      failInvalid("sourceKinds", "must be a non-empty array.");
    }
    const kinds: SearchSourceKind[] = [];
    for (const kind of rawKinds) {
      if (typeof kind !== "string" || !SEARCH_SOURCE_KIND_SET.has(kind)) {
        failInvalid(
          "sourceKinds",
          "must contain only attachment or comment.",
        );
      }
      if (!kinds.includes(kind as SearchSourceKind)) {
        kinds.push(kind as SearchSourceKind);
      }
    }
    sourceKinds = Object.freeze(kinds);
  }
  const offset = has(record, "offset")
    ? requireNonNegativeInteger(record["offset"], "offset")
    : 0;
  if (offset > MAX_SEARCH_OFFSET) {
    failInvalid("offset", `must not exceed ${MAX_SEARCH_OFFSET}.`);
  }
  const limit = has(record, "limit")
    ? requirePositiveInteger(record["limit"], "limit")
    : SEARCH_DEFAULT_LIMIT;
  if (limit > SEARCH_MAX_LIMIT) {
    failInvalid("limit", `must not exceed ${SEARCH_MAX_LIMIT}.`);
  }
  return Object.freeze({
    terms: Object.freeze(terms),
    sourceKinds,
    offset,
    limit,
  });
}

function searchDocumentMatches(
  document: SearchDocument,
  terms: readonly string[],
): boolean {
  const haystack = `${document.title}\n${document.text}`.normalize("NFC").toLowerCase();
  return terms.every((term) => haystack.includes(term));
}

function compareSearchDocuments(
  left: SearchDocument,
  right: SearchDocument,
): number {
  if (left.updatedAt !== right.updatedAt) {
    return left.updatedAt < right.updatedAt ? 1 : -1;
  }
  if (left.sourceKind !== right.sourceKind) {
    return left.sourceKind < right.sourceKind ? -1 : 1;
  }
  if (left.sourceId !== right.sourceId) {
    return left.sourceId < right.sourceId ? -1 : 1;
  }
  return 0;
}

// START_CONTRACT: searchAttachmentsAndComments
// INPUTS: Authenticated actor and a normalized multi-term query with optional source filter and pagination.
// OUTPUTS: Permission-filtered hits with deterministic ordering and total/offset/limit/scan counts.
// ERRORS: FILESRICHTEXTSEARCH_INVALID_INPUT for malformed queries; authorization failures are
//         silently filtered so tenants and counterparties never learn about each other.
// END_CONTRACT: searchAttachmentsAndComments
// START_BLOCK_FILTER_SEARCH
async function searchAttachmentsAndComments(
  runtime: FilesRuntime,
  actorInput: unknown,
  queryInput: unknown,
): Promise<SearchResult> {
  const actor = requireActor(actorInput);
  const parsed = requireSearchQuery(queryInput);
  return runTransaction(runtime, async (transaction) => {
    const candidates =
      actor.kind === "internal"
        ? await transaction.search.listForSearch({
            tenantId: actor.employerId,
            ...(parsed.sourceKinds === null
              ? {}
              : { sourceKinds: parsed.sourceKinds }),
            limit: SEARCH_SCAN_LIMIT,
          })
        : await transaction.search.listForSearch({
            counterpartyId: actor.employerId,
            ...(parsed.sourceKinds === null
              ? {}
              : { sourceKinds: parsed.sourceKinds }),
            limit: SEARCH_SCAN_LIMIT,
          });
    const authorityCache = new Map<string, FilesOwnerAuthority | null>();
    const permitted: SearchDocument[] = [];
    for (const document of candidates) {
      if (
        actor.kind === "internal"
          ? document.tenantId !== actor.employerId
          : document.counterpartyId === null ||
            document.counterpartyId !== actor.employerId
      ) {
        continue;
      }
      const ownerKey = `${document.owner.kind}:${document.owner.id}`;
      let authority = authorityCache.get(ownerKey);
      if (authority === undefined) {
        authority = await resolveOwnerAuthority(runtime, actor, document.owner);
        authorityCache.set(ownerKey, authority);
      }
      if (authority === null || !ownerScopeMatches(actor, authority)) {
        continue;
      }
      if (!authority.readable) {
        continue;
      }
      if (!actorHasPermission(actor, FILES_OWNER_PERMISSIONS[document.owner.kind].read)) {
        continue;
      }
      if (!searchDocumentMatches(document, parsed.terms)) {
        continue;
      }
      permitted.push(document);
    }
    permitted.sort(compareSearchDocuments);
    const total = permitted.length;
    const hits = permitted
      .slice(parsed.offset, parsed.offset + parsed.limit)
      .map((document) =>
        Object.freeze({
          sourceKind: document.sourceKind,
          sourceId: document.sourceId,
          owner: document.owner,
          title: document.title,
          updatedAt: document.updatedAt,
        }),
      );
    logSafely(
      runtime.logger,
      "info",
      `${FILES_LOG_MARKERS.filterSearch} Search candidates filtered by owner permissions.`,
    );
    return Object.freeze({
      hits: Object.freeze(hits),
      total,
      offset: parsed.offset,
      limit: parsed.limit,
      scanned: candidates.length,
    });
  });
}
// END_BLOCK_FILTER_SEARCH

// ---------------------------------------------------------------------------
// In-memory adapters
// ---------------------------------------------------------------------------

export interface InMemoryFilesStoreSnapshot {
  readonly attachments: readonly Attachment[];
  readonly searchDocuments: readonly SearchDocument[];
}

export interface InMemoryFilesStoreOptions {
  readonly logger?: DatabaseLogger;
}

function cloneAttachment(attachment: Attachment): Attachment {
  return Object.freeze({
    ...attachment,
    owner: Object.freeze({ ...attachment.owner }),
    virusScan: Object.freeze({ ...attachment.virusScan }),
    revisions: Object.freeze(
      attachment.revisions.map((revision) => Object.freeze({ ...revision })),
    ),
  });
}

function cloneSearchDocument(document: SearchDocument): SearchDocument {
  return Object.freeze({
    ...document,
    owner: Object.freeze({ ...document.owner }),
  });
}

interface FilesState {
  readonly attachments: Map<string, Attachment>;
  readonly search: Map<string, SearchDocument>;
}

function emptyFilesState(): FilesState {
  return {
    attachments: new Map<string, Attachment>(),
    search: new Map<string, SearchDocument>(),
  };
}

function cloneFilesState(state: FilesState): FilesState {
  const attachments = new Map<string, Attachment>();
  for (const [id, attachment] of state.attachments) {
    attachments.set(id, cloneAttachment(attachment));
  }
  const search = new Map<string, SearchDocument>();
  for (const [id, document] of state.search) {
    search.set(id, cloneSearchDocument(document));
  }
  return { attachments, search };
}

function createFilesRepositories(state: FilesState): FilesRepositories {
  const attachments: AttachmentRepository = Object.freeze({
    findById: async (id: string): Promise<Attachment | null> =>
      state.attachments.get(id) ?? null,
    findByUuid: async (uuid: string): Promise<Attachment | null> => {
      for (const attachment of state.attachments.values()) {
        if (attachment.uuid === uuid) {
          return attachment;
        }
      }
      return null;
    },
    findBySourceKey: async (input: {
      readonly tenantId: string;
      readonly owner: AttachmentOwner;
      readonly sourceKey: string;
    }): Promise<Attachment | null> => {
      for (const attachment of state.attachments.values()) {
        if (
          attachment.tenantId === input.tenantId &&
          attachment.owner.kind === input.owner.kind &&
          attachment.owner.id === input.owner.id &&
          attachment.sourceKey === input.sourceKey
        ) {
          return attachment;
        }
      }
      return null;
    },
    listByOwner: async (input: {
      readonly tenantId: string;
      readonly owner: AttachmentOwner;
      readonly includeDeleted: boolean;
    }): Promise<readonly Attachment[]> =>
      Object.freeze(
        [...state.attachments.values()].filter(
          (attachment) =>
            attachment.tenantId === input.tenantId &&
            attachment.owner.kind === input.owner.kind &&
            attachment.owner.id === input.owner.id &&
            (input.includeDeleted || attachment.deletedAt === null),
        ),
      ),
    insert: async (attachment: Attachment): Promise<void> => {
      if (state.attachments.has(attachment.id)) {
        failInvalid("attachment.id", "must be unique.");
      }
      // Mirrors the expected PostgreSQL unique constraints: one UUID and one
      // source key per (tenant, owner) can never identify two attachments.
      for (const existing of state.attachments.values()) {
        if (existing.uuid === attachment.uuid) {
          failDuplicateSource("uuid");
        }
        if (
          attachment.sourceKey !== null &&
          existing.tenantId === attachment.tenantId &&
          existing.owner.kind === attachment.owner.kind &&
          existing.owner.id === attachment.owner.id &&
          existing.sourceKey === attachment.sourceKey
        ) {
          failDuplicateSource("sourceKey");
        }
      }
      state.attachments.set(attachment.id, attachment);
    },
    save: async (
      attachment: Attachment,
      expectedVersion: bigint,
    ): Promise<void> => {
      const current = state.attachments.get(attachment.id);
      if (current === undefined || current.tenantId !== attachment.tenantId) {
        failNotFound("attachment");
      }
      if (current.version !== expectedVersion) {
        failVersionConflict("attachment", expectedVersion, current.version);
      }
      state.attachments.set(attachment.id, attachment);
    },
  });

  const search: SearchRepository = Object.freeze({
    find: async (input: {
      readonly sourceKind: SearchSourceKind;
      readonly sourceId: string;
    }): Promise<SearchDocument | null> =>
      state.search.get(searchDocumentId(input.sourceKind, input.sourceId)) ??
      null,
    listForSearch: async (input: {
      readonly tenantId?: string;
      readonly counterpartyId?: string;
      readonly sourceKinds?: readonly SearchSourceKind[];
      readonly limit: number;
    }): Promise<readonly SearchDocument[]> => {
      const hasTenant = input.tenantId !== undefined;
      const hasCounterparty = input.counterpartyId !== undefined;
      if (hasTenant === hasCounterparty) {
        failInvalid(
          "search.scope",
          "must provide exactly one of tenantId or counterpartyId.",
        );
      }
      const limit = requirePositiveInteger(input.limit, "search.limit");
      const kinds = input.sourceKinds;
      const documents = [...state.search.values()]
        .filter(
          (document) =>
            (input.tenantId === undefined ||
              document.tenantId === input.tenantId) &&
            (input.counterpartyId === undefined ||
              document.counterpartyId === input.counterpartyId) &&
            (kinds === undefined || kinds.includes(document.sourceKind)),
        )
        .sort(compareSearchDocuments)
        .slice(0, limit);
      return Object.freeze(documents);
    },
    upsert: async (document: SearchDocument): Promise<void> => {
      state.search.set(document.id, document);
    },
    remove: async (input: {
      readonly sourceKind: SearchSourceKind;
      readonly sourceId: string;
    }): Promise<void> => {
      state.search.delete(searchDocumentId(input.sourceKind, input.sourceId));
    },
  });

  return Object.freeze({ attachments, search });
}

// START_CONTRACT: createInMemoryFilesStore
// INPUTS: Optional safe logger used for the commit/rollback markers only.
// OUTPUTS: Transaction manager with serialized write transactions, a snapshot() and isolated drafts.
// ERRORS: FILESRICHTEXTSEARCH_INVALID_INPUT for a nested run and typed errors raised by operations.
// END_CONTRACT: createInMemoryFilesStore
export class InMemoryFilesStore implements FilesTransactionManager {
  #state: FilesState = emptyFilesState();
  #tail: Promise<void> = Promise.resolve();
  #depth = 0;
  #transactionCounter = 0;
  readonly #logger: DatabaseLogger;

  constructor(options: InMemoryFilesStoreOptions = {}) {
    this.#logger = resolveLogger(
      options.logger ?? Object.freeze({ info: () => undefined }),
    );
  }

  run = async <TResult>(
    operation: (transaction: FilesTransaction) => Promise<TResult>,
  ): Promise<TResult> => {
    if (typeof operation !== "function") {
      failInvalid("operation", "must be a function.");
    }
    if (this.#depth > 0) {
      failInvalid("transaction", "must not be nested.");
    }
    const previous = this.#tail;
    let release: (() => void) | undefined;
    this.#tail = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    const draft = cloneFilesState(this.#state);
    this.#transactionCounter += 1;
    this.#depth += 1;
    try {
      const result = await operation(
        Object.freeze({
          ...createFilesRepositories(draft),
          id: `tx-${this.#transactionCounter}`,
        }),
      );
      this.#state = draft;
      logSafely(
        this.#logger,
        "info",
        `${FILES_LOG_MARKERS.commit} Transaction committed.`,
      );
      return result;
    } catch (error) {
      logSafely(
        this.#logger,
        "info",
        `${FILES_LOG_MARKERS.rollback} Transaction rolled back.`,
      );
      throw error;
    } finally {
      this.#depth -= 1;
      release?.();
    }
  };

  snapshot = (): InMemoryFilesStoreSnapshot =>
    Object.freeze({
      attachments: Object.freeze([...this.#state.attachments.values()]),
      searchDocuments: Object.freeze([...this.#state.search.values()]),
    });
}

export function createInMemoryFilesStore(
  options: InMemoryFilesStoreOptions = {},
): InMemoryFilesStore {
  return new InMemoryFilesStore(options);
}

export interface InMemoryObjectStorage extends ObjectStoragePort {
  readonly keys: () => readonly string[];
  readonly size: () => number;
  /** Test-only: replace stored bytes without touching the attachment checksum. */
  readonly tamper: (key: string, bytes: Uint8Array) => void;
}

export function createInMemoryObjectStorage(): InMemoryObjectStorage {
  const files = new Map<string, Uint8Array>();
  return Object.freeze({
    put: async (input: {
      readonly key: string;
      readonly bytes: Uint8Array;
      readonly contentType: string;
    }): Promise<void> => {
      requireBoundedString(input.key, "storage.key", MAX_REF_LENGTH);
      if (!(input.bytes instanceof Uint8Array)) {
        failInvalid("storage.bytes", "must be a Uint8Array.");
      }
      requireContentType(input.contentType, "storage.contentType");
      files.set(input.key, new Uint8Array(input.bytes));
    },
    get: async (key: string): Promise<Uint8Array | null> => {
      const stored = files.get(key);
      return stored === undefined ? null : new Uint8Array(stored);
    },
    delete: async (key: string): Promise<void> => {
      files.delete(key);
    },
    keys: (): readonly string[] => Object.freeze([...files.keys()]),
    size: (): number => files.size,
    tamper: (key: string, bytes: Uint8Array): void => {
      if (!files.has(key)) {
        failNotFound("storage object", "storage.key");
      }
      files.set(key, new Uint8Array(bytes));
    },
  });
}

export interface InMemoryVirusScanOptions {
  readonly infectedChecksums?: readonly string[];
  readonly infectedFilenames?: readonly string[];
  readonly unavailable?: boolean;
  readonly engine?: string;
}

export function createInMemoryVirusScanPort(
  options: InMemoryVirusScanOptions = {},
): VirusScanPort {
  const infectedChecksums = new Set(options.infectedChecksums ?? []);
  const infectedFilenames = new Set(options.infectedFilenames ?? []);
  const engine = options.engine ?? "in-memory-scan";
  return Object.freeze({
    scan: async (input: VirusScanInput): Promise<VirusScanVerdict> => {
      if (options.unavailable === true) {
        throw new Error("scanner unavailable");
      }
      const clean =
        !infectedChecksums.has(input.checksumSha256) &&
        !infectedFilenames.has(input.filename);
      return Object.freeze({ clean, engine });
    },
  });
}

export interface InMemoryOwnerGrant {
  readonly owner: AttachmentOwner;
  readonly tenantId: string;
  readonly counterpartyId?: string | null;
  readonly readable?: boolean;
  readonly writable?: boolean;
}

export function createInMemoryFilesVisibilityPort(
  grants: readonly InMemoryOwnerGrant[],
): FilesVisibilityPort {
  const byOwner = new Map<string, FilesOwnerAuthority>();
  for (const grant of grants) {
    const tenantId = requireId(grant.tenantId, "grant.tenantId");
    byOwner.set(`${grant.owner.kind}:${grant.owner.id}`, Object.freeze({
      tenantId,
      counterpartyId: grant.counterpartyId ?? null,
      readable: grant.readable ?? true,
      writable: grant.writable ?? true,
    }));
  }
  return Object.freeze({
    resolveOwner: async (input: {
      readonly tenantId: string | null;
      readonly owner: AttachmentOwner;
    }): Promise<FilesOwnerAuthority | null> => {
      const authority =
        byOwner.get(`${input.owner.kind}:${input.owner.id}`) ?? null;
      if (authority === null) {
        return null;
      }
      if (input.tenantId !== null && authority.tenantId !== input.tenantId) {
        return null;
      }
      return authority;
    },
  });
}

// ---------------------------------------------------------------------------
// Service composition
// ---------------------------------------------------------------------------

export interface FilesServices {
  readonly attachments: AttachmentService;
  readonly richText: RichTextService;
  readonly search: SearchService;
  readonly downloads: FileDownloadService;
}

export function createAttachmentService(
  options: FilesServiceOptions,
): AttachmentService {
  const runtime = createRuntime(options);
  return Object.freeze({
    upload: (actor: unknown, input: UploadAttachmentInput) =>
      uploadAttachment(runtime, actor, input),
    update: (actor: unknown, input: UpdateAttachmentInput) =>
      updateAttachment(runtime, actor, input),
    softDelete: (actor: unknown, input: SoftDeleteAttachmentInput) =>
      softDeleteAttachment(runtime, actor, input),
    get: (actor: unknown, locator: AttachmentLocator) =>
      getAttachment(runtime, actor, locator),
    list: (actor: unknown, input: ListAttachmentsInput) =>
      listAttachments(runtime, actor, input),
  });
}

export function createFileDownloadService(
  options: FilesServiceOptions,
): FileDownloadService {
  const runtime = createRuntime(options);
  return Object.freeze({
    download: (actor: unknown, locator: AttachmentLocator) =>
      downloadAttachment(runtime, actor, locator),
  });
}

export function createRichTextService(
  options: FilesServiceOptions,
): RichTextService {
  const runtime = createRuntime(options);
  return Object.freeze({
    process: (actor: unknown, input: ProcessRichTextInput) =>
      processRichText(runtime, actor, input),
    sanitize: (html: unknown) => sanitizeRichText(html),
  });
}

export function createSearchService(options: FilesServiceOptions): SearchService {
  const runtime = createRuntime(options);
  return Object.freeze({
    index: (actor: unknown, input: IndexSearchDocumentInput) =>
      indexSearchDocument(runtime, actor, input),
    remove: (actor: unknown, input: RemoveSearchDocumentInput) =>
      removeSearchDocument(runtime, actor, input),
    search: (actor: unknown, query: SearchQuery) =>
      searchAttachmentsAndComments(runtime, actor, query),
  });
}

// START_CONTRACT: createFilesServices
// INPUTS: Shared injected transactions, clock, logger, id generator, storage, visibility and scan ports.
// OUTPUTS: The four M-044 services over one runtime and port set.
// ERRORS: FILESRICHTEXTSEARCH_INVALID_INPUT for a malformed options object.
// END_CONTRACT: createFilesServices
export function createFilesServices(options: FilesServiceOptions): FilesServices {
  const runtime = createRuntime(options);
  return Object.freeze({
    attachments: Object.freeze({
      upload: (actor: unknown, input: UploadAttachmentInput) =>
        uploadAttachment(runtime, actor, input),
      update: (actor: unknown, input: UpdateAttachmentInput) =>
        updateAttachment(runtime, actor, input),
      softDelete: (actor: unknown, input: SoftDeleteAttachmentInput) =>
        softDeleteAttachment(runtime, actor, input),
      get: (actor: unknown, locator: AttachmentLocator) =>
        getAttachment(runtime, actor, locator),
      list: (actor: unknown, input: ListAttachmentsInput) =>
        listAttachments(runtime, actor, input),
    }),
    richText: Object.freeze({
      process: (actor: unknown, input: ProcessRichTextInput) =>
        processRichText(runtime, actor, input),
      sanitize: (html: unknown) => sanitizeRichText(html),
    }),
    search: Object.freeze({
      index: (actor: unknown, input: IndexSearchDocumentInput) =>
        indexSearchDocument(runtime, actor, input),
      remove: (actor: unknown, input: RemoveSearchDocumentInput) =>
        removeSearchDocument(runtime, actor, input),
      search: (actor: unknown, query: SearchQuery) =>
        searchAttachmentsAndComments(runtime, actor, query),
    }),
    downloads: Object.freeze({
      download: (actor: unknown, locator: AttachmentLocator) =>
        downloadAttachment(runtime, actor, locator),
    }),
  });
}
