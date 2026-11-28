import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { toUtcTimestamp, type Clock } from "../../../data/src/foundation/index";
import { IDENTITY_PERMISSIONS } from "../identity/index";
import {
  ATTACHED_FILE_TYPES,
  ATTACHMENT_OWNER_KINDS,
  FILES_LOG_MARKERS,
  FILES_OWNER_PERMISSIONS,
  FILES_PARITY_NOTES,
  FILES_PERMISSIONS,
  FILE_STORAGE_METHODS,
  FILE_STORAGE_METHOD_SOURCE_UUIDS,
  FilesRichTextSearchError,
  createFilesServices,
  createInMemoryFilesStore,
  createInMemoryFilesVisibilityPort,
  createInMemoryObjectStorage,
  createInMemoryVirusScanPort,
  deriveStorageKey,
  sanitizeRichText,
  type Attachment,
  type AttachmentOwner,
  type AttachmentRevision,
  type AttachmentWriteResult,
  type FilesActor,
  type FilesOwnerAuthority,
  type FilesServices,
  type FilesTransaction,
  type InMemoryFilesStore,
  type InMemoryObjectStorage,
  type InMemoryOwnerGrant,
  type UploadAttachmentInput,
} from "./index";

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const TENANT_A = "tenant-a";
const TENANT_B = "tenant-b";
const COUNTERPARTY_A = "counterparty-a";
const COUNTERPARTY_B = "counterparty-b";
const FIXED_NOW = "2026-11-28T09:00:00.000Z";
const PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
const PNG_BYTES = Uint8Array.from(
  atob(PNG_BASE64),
  (character) => character.charCodeAt(0),
);

const TASK_OWNER: AttachmentOwner = Object.freeze({ kind: "task", id: "task-1" });
const OTHER_TASK_OWNER: AttachmentOwner = Object.freeze({
  kind: "task",
  id: "task-b",
});
const HIDDEN_TASK_OWNER: AttachmentOwner = Object.freeze({
  kind: "task",
  id: "task-hidden",
});
const RFC_OWNER: AttachmentOwner = Object.freeze({ kind: "rfc", id: "rfc-1" });
const PROJECT_OWNER: AttachmentOwner = Object.freeze({
  kind: "project",
  id: "project-1",
});
const COMMENT_OWNER: AttachmentOwner = Object.freeze({
  kind: "comment",
  id: "comment-1",
});

const BASE_GRANTS: readonly InMemoryOwnerGrant[] = Object.freeze([
  {
    owner: TASK_OWNER,
    tenantId: TENANT_A,
    counterpartyId: COUNTERPARTY_A,
  },
  {
    owner: OTHER_TASK_OWNER,
    tenantId: TENANT_B,
    counterpartyId: COUNTERPARTY_B,
  },
  {
    owner: HIDDEN_TASK_OWNER,
    tenantId: TENANT_A,
    counterpartyId: COUNTERPARTY_A,
    readable: false,
  },
  { owner: RFC_OWNER, tenantId: TENANT_A, counterpartyId: COUNTERPARTY_A },
  {
    owner: PROJECT_OWNER,
    tenantId: TENANT_A,
    counterpartyId: COUNTERPARTY_A,
  },
  {
    owner: COMMENT_OWNER,
    tenantId: TENANT_A,
    counterpartyId: COUNTERPARTY_A,
  },
]);

function textBytes(value: string): Uint8Array {
  return new TextEncoder().encode(value);
}

function createSteppingClock(start = FIXED_NOW, stepMs = 1_000): Clock {
  let current = Date.parse(start);
  return {
    now: () => {
      const value = new Date(current);
      current += stepMs;
      return value;
    },
  };
}

function fixedClock(now = FIXED_NOW): Clock {
  return { now: () => now };
}

function internalActor(
  permissions: readonly string[] = [],
  roles: readonly string[] = ["administrator"],
  employerId = TENANT_A,
): FilesActor {
  return {
    id: "actor-internal",
    kind: "internal",
    employerId,
    roles,
    permissions,
    employeeId: "employee-internal-1",
  };
}

function clientActor(
  counterpartyId = COUNTERPARTY_A,
  permissions: readonly string[] = [],
  roles: readonly string[] = ["client_manager"],
): FilesActor {
  return {
    id: `actor-client-${counterpartyId}`,
    kind: "client",
    employerId: counterpartyId,
    roles,
    permissions,
    employeeId: `employee-${counterpartyId}`,
  };
}

interface HarnessOptions {
  readonly clock?: Clock;
  readonly maxAttachmentBytes?: number;
  readonly maxInlineImageBytes?: number;
  readonly maxInlineImages?: number;
  readonly defaultStorageMethod?: "НаДиске" | "ВБазе";
  readonly grants?: readonly InMemoryOwnerGrant[];
  readonly infectedFilenames?: readonly string[];
  readonly infectedChecksums?: readonly string[];
  readonly scanUnavailable?: boolean;
}

interface Harness {
  readonly services: FilesServices;
  readonly store: InMemoryFilesStore;
  readonly storage: InMemoryObjectStorage;
  readonly logs: string[];
  readonly clock: Clock;
}

function createHarness(options: HarnessOptions = {}): Harness {
  const logs: string[] = [];
  const clock = options.clock ?? createSteppingClock();
  const store = createInMemoryFilesStore();
  const storage = createInMemoryObjectStorage();
  let counter = 0;
  const services = createFilesServices({
    transactions: store,
    clock,
    logger: { info: (message: string) => logs.push(message) },
    idGenerator: () => {
      counter += 1;
      return `att-${counter}`;
    },
    storage,
    visibility: createInMemoryFilesVisibilityPort(options.grants ?? BASE_GRANTS),
    virusScanner: createInMemoryVirusScanPort({
      ...(options.infectedFilenames === undefined
        ? {}
        : { infectedFilenames: options.infectedFilenames }),
      ...(options.infectedChecksums === undefined
        ? {}
        : { infectedChecksums: options.infectedChecksums }),
      ...(options.scanUnavailable === undefined
        ? {}
        : { unavailable: options.scanUnavailable }),
    }),
    ...(options.maxAttachmentBytes === undefined
      ? {}
      : { maxAttachmentBytes: options.maxAttachmentBytes }),
    ...(options.maxInlineImageBytes === undefined
      ? {}
      : { maxInlineImageBytes: options.maxInlineImageBytes }),
    ...(options.maxInlineImages === undefined
      ? {}
      : { maxInlineImages: options.maxInlineImages }),
    ...(options.defaultStorageMethod === undefined
      ? {}
      : { defaultStorageMethod: options.defaultStorageMethod }),
  });
  return { services, store, storage, logs, clock };
}

async function upload(
  harness: Harness,
  actor: FilesActor,
  overrides: Partial<UploadAttachmentInput> = {},
): Promise<AttachmentWriteResult> {
  return harness.services.attachments.upload(actor, {
    owner: TASK_OWNER,
    filename: "report.pdf",
    content: textBytes("pdf-bytes"),
    ...overrides,
  });
}

async function captureError(
  operation: () => Promise<unknown>,
): Promise<FilesRichTextSearchError> {
  try {
    await operation();
  } catch (error) {
    if (error instanceof FilesRichTextSearchError) {
      return error;
    }
    throw error;
  }
  throw new Error("Expected the operation to fail.");
}

function lastRevision(attachment: Attachment): AttachmentRevision | undefined {
  return attachment.revisions[attachment.revisions.length - 1];
}

// ---------------------------------------------------------------------------
// Attachment aggregate
// ---------------------------------------------------------------------------

describe("M-044 attachment aggregate", () => {
  test("derives the dump's attachment metadata exactly", async () => {
    const harness = createHarness({ clock: fixedClock() });
    const result = await upload(harness, internalActor(), {
      filename: "Отчёт.pdf",
      content: textBytes("pdf-bytes"),
      storageMethod: "НаДиске",
    });
    const attachment = result.attachment;
    expect(result.created).toBe(true);
    expect(attachment.tenantId).toBe(TENANT_A);
    expect(attachment.owner).toEqual(TASK_OWNER);
    expect(attachment.uuid).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    );
    expect(attachment.filename).toBe("Отчёт.pdf");
    expect(attachment.contentType).toBe("application/pdf");
    expect(attachment.sizeBytes).toBe(9);
    expect(attachment.storageMethod).toBe("НаДиске");
    expect(attachment.fileType).toBe("ДругойФайл");
    expect(attachment.imageId).toBeNull();
    expect(attachment.sourceKey).toBeNull();
    expect(attachment.authorActorId).toBe("actor-internal");
    expect(attachment.authorKind).toBe("internal");
    expect(attachment.authorEmployeeId).toBe("employee-internal-1");
    expect(attachment.savedAt).toBe(toUtcTimestamp(FIXED_NOW));
    expect(attachment.checksumSha256).toBe(
      createHash("sha256").update(textBytes("pdf-bytes")).digest("hex"),
    );
    expect(attachment.checksumSha256).toHaveLength(64);
    expect(attachment.storageKey).toBe(
      deriveStorageKey({
        tenantId: TENANT_A,
        owner: TASK_OWNER,
        uuid: attachment.uuid,
      }),
    );
    expect(attachment.storageKey).toMatch(/^att\/[0-9a-f]{64}$/);
    expect(attachment.storageKey).not.toContain("Отчёт");
    expect(attachment.storageKey).not.toContain("task-1");
    expect(attachment.virusScan.status).toBe("clean");
    expect(attachment.virusScan.engine).toBe("in-memory-scan");
    expect(attachment.deletedAt).toBeNull();
    expect(attachment.deletedByActorId).toBeNull();
    expect(attachment.version).toBe(1n);
    expect(attachment.revisions).toHaveLength(1);
    expect(attachment.revisions[0]?.action).toBe("created");
    expect(attachment.revisions[0]?.version).toBe(1n);
    expect("bytes" in attachment).toBe(false);
    expect(
      JSON.stringify(attachment, (_key, value: unknown) =>
        typeof value === "bigint" ? value.toString() : value,
      ),
    ).not.toContain("pdf-bytes");
  });

  test("uses the canonical СпособыХраненияФайлов vocabulary and defaults to ВБазе", async () => {
    expect([...FILE_STORAGE_METHODS]).toEqual(["НаДиске", "ВБазе"]);
    expect(FILE_STORAGE_METHOD_SOURCE_UUIDS).toEqual({
      НаДиске: "dff044a9-8543-465d-a8e6-b8faec1eda3e",
      ВБазе: "86e5f198-c559-4848-a083-cad67adaaf86",
    });
    const harness = createHarness();
    const defaulted = await upload(harness, internalActor());
    expect(defaulted.attachment.storageMethod).toBe("ВБазе");
    const explicit = await upload(harness, internalActor(), {
      filename: "archive.zip",
      content: textBytes("zip"),
      storageMethod: "НаДиске",
    });
    expect(explicit.attachment.storageMethod).toBe("НаДиске");
    const invalid = await captureError(() =>
      upload(harness, internalActor(), { storageMethod: "ВОблаке" as never }),
    );
    expect(invalid.code).toBe("FILESRICHTEXTSEARCH_INVALID_INPUT");
  });

  test("derives content types deterministically from the filename extension", async () => {
    const harness = createHarness();
    const binary = await upload(harness, internalActor(), {
      filename: "payload.bin",
      content: textBytes("bin"),
    });
    expect(binary.attachment.contentType).toBe("application/octet-stream");
    const text = await upload(harness, internalActor(), {
      filename: "notes.txt",
      content: textBytes("text"),
    });
    expect(text.attachment.contentType).toBe("text/plain");
    const image = await upload(harness, internalActor(), {
      filename: "photo.JPEG",
      content: textBytes("jpeg"),
    });
    expect(image.attachment.contentType).toBe("image/jpeg");
  });

  test("validates filenames against traversal, separators and control characters", async () => {
    const harness = createHarness();
    for (const filename of [
      "../secrets.pdf",
      "folder/file.pdf",
      "folder\\file.pdf",
      "..",
      ".",
      " padded.pdf",
      "nul\u0000byte.pdf",
      "bidi\u202e.pdf",
      `${"a".repeat(256)}.pdf`,
    ]) {
      const error = await captureError(() =>
        upload(harness, internalActor(), { filename }),
      );
      expect(error.code).toBe("FILESRICHTEXTSEARCH_INVALID_INPUT");
      expect(error.field).toBe("filename");
    }
    const valid = await upload(harness, internalActor(), {
      filename: "проект-договор 2026.pdf",
    });
    expect(valid.attachment.filename).toBe("проект-договор 2026.pdf");
  });

  test("rejects unknown owner kinds and canonical-permission violations", async () => {
    const harness = createHarness();
    const ownerError = await captureError(() =>
      upload(harness, internalActor(), {
        owner: { kind: "chat" as never, id: "chat-1" },
      }),
    );
    expect(ownerError.code).toBe("FILESRICHTEXTSEARCH_INVALID_INPUT");
    const permissionError = await captureError(() =>
      harness.services.attachments.list(
        { ...internalActor(), permissions: ["attachment:read"] },
        { owner: TASK_OWNER },
      ),
    );
    expect(permissionError.code).toBe("FILESRICHTEXTSEARCH_POLICY_VIOLATION");
    expect(permissionError.field).toBe("actor.permissions");
  });

  test("enforces the attachment size limit before storing bytes", async () => {
    const harness = createHarness({ maxAttachmentBytes: 8 });
    const error = await captureError(() =>
      upload(harness, internalActor(), { content: new Uint8Array(9) }),
    );
    expect(error.code).toBe("FILESRICHTEXTSEARCH_SIZE_LIMIT_EXCEEDED");
    expect(error.field).toBe("content");
    expect(harness.store.snapshot().attachments).toHaveLength(0);
    expect(harness.storage.size()).toBe(0);
  });

  test("runs the injected virus scan and fails closed", async () => {
    const infected = createHarness({ infectedFilenames: ["malware.exe"] });
    const rejected = await captureError(() =>
      upload(infected, internalActor(), {
        filename: "malware.exe",
        content: textBytes("MZ"),
      }),
    );
    expect(rejected.code).toBe("FILESRICHTEXTSEARCH_SCAN_REJECTED");
    expect(infected.store.snapshot().attachments).toHaveLength(0);
    expect(infected.storage.size()).toBe(0);

    const unavailable = createHarness({ scanUnavailable: true });
    const unavailableError = await captureError(() =>
      upload(unavailable, internalActor()),
    );
    expect(unavailableError.code).toBe("FILESRICHTEXTSEARCH_SCAN_UNAVAILABLE");
    expect(unavailable.storage.size()).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// Storage and integrity
// ---------------------------------------------------------------------------

describe("M-044 storage and integrity", () => {
  test("verifies size and checksum on download and returns attachment disposition", async () => {
    const harness = createHarness();
    const result = await upload(harness, internalActor(), {
      content: textBytes("payload"),
    });
    const download = await harness.services.downloads.download(internalActor(), {
      attachmentId: result.attachment.id,
    });
    expect(new TextDecoder().decode(download.bytes)).toBe("payload");
    expect(download.sizeBytes).toBe(7);
    expect(download.checksumSha256).toBe(result.attachment.checksumSha256);
    expect(download.contentType).toBe("application/pdf");
    expect(download.disposition).toBe("attachment");
    const byUuid = await harness.services.downloads.download(internalActor(), {
      uuid: result.attachment.uuid,
    });
    expect(byUuid.attachment.id).toBe(result.attachment.id);
  });

  test("detects corrupted stored bytes instead of serving them", async () => {
    const harness = createHarness();
    const result = await upload(harness, internalActor(), {
      content: textBytes("payload-9"),
    });
    const sameLength = textBytes("PAYLOAD-9");
    expect(sameLength).toHaveLength(9);
    harness.storage.tamper(result.attachment.storageKey, sameLength);
    const checksumError = await captureError(() =>
      harness.services.downloads.download(internalActor(), {
        attachmentId: result.attachment.id,
      }),
    );
    expect(checksumError.code).toBe("FILESRICHTEXTSEARCH_CHECKSUM_MISMATCH");
    expect(checksumError.reason).toBe("checksum-mismatch");

    harness.storage.tamper(result.attachment.storageKey, textBytes("short"));
    const sizeError = await captureError(() =>
      harness.services.downloads.download(internalActor(), {
        attachmentId: result.attachment.id,
      }),
    );
    expect(sizeError.code).toBe("FILESRICHTEXTSEARCH_CHECKSUM_MISMATCH");
    expect(sizeError.reason).toBe("size-mismatch");
  });

  test("reports a missing stored object as a typed storage failure", async () => {
    const harness = createHarness();
    const result = await upload(harness, internalActor());
    const keys = harness.storage.keys();
    expect(keys).toHaveLength(1);
    await harness.storage.delete(result.attachment.storageKey);
    const error = await captureError(() =>
      harness.services.downloads.download(internalActor(), {
        attachmentId: result.attachment.id,
      }),
    );
    expect(error.code).toBe("FILESRICHTEXTSEARCH_STORAGE_FAILED");
  });

  test("requires exactly one attachment locator", async () => {
    const harness = createHarness();
    const result = await upload(harness, internalActor());
    const both = await captureError(() =>
      harness.services.attachments.get(internalActor(), {
        attachmentId: result.attachment.id,
        uuid: result.attachment.uuid,
      } as never),
    );
    expect(both.code).toBe("FILESRICHTEXTSEARCH_INVALID_INPUT");
    const neither = await captureError(() =>
      harness.services.attachments.get(internalActor(), {} as never),
    );
    expect(neither.code).toBe("FILESRICHTEXTSEARCH_INVALID_INPUT");
  });

  test("rolls back the record and removes the orphan object when the transaction fails", async () => {
    const store = createInMemoryFilesStore();
    const storage = createInMemoryObjectStorage();
    const services = createFilesServices({
      transactions: {
        run: <TResult>(
          operation: (transaction: FilesTransaction) => Promise<TResult>,
        ): Promise<TResult> =>
          store.run((transaction) =>
            operation({
              ...transaction,
              search: {
                ...transaction.search,
                upsert: async () => {
                  throw new Error("search index unavailable");
                },
              },
            }),
          ),
      },
      clock: fixedClock(),
      logger: { info: () => undefined },
      idGenerator: () => "att-rollback",
      storage,
      visibility: createInMemoryFilesVisibilityPort(BASE_GRANTS),
      virusScanner: createInMemoryVirusScanPort(),
    });
    const error = await captureError(() =>
      services.attachments.upload(internalActor(), {
        owner: TASK_OWNER,
        filename: "rollback.pdf",
        content: textBytes("rollback"),
      }),
    );
    expect(error.code).toBe("FILESRICHTEXTSEARCH_TRANSACTION_FAILED");
    expect(store.snapshot().attachments).toHaveLength(0);
    expect(store.snapshot().searchDocuments).toHaveLength(0);
    expect(storage.size()).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// Authorization
// ---------------------------------------------------------------------------

describe("M-044 authorization", () => {
  test("denies an unauthorized download without leaking existence", async () => {
    const harness = createHarness();
    const result = await upload(harness, internalActor());
    const viewer = internalActor(["project:read"], []);
    const missing = await captureError(() =>
      harness.services.downloads.download(viewer, { attachmentId: "missing" }),
    );
    const forbidden = await captureError(() =>
      harness.services.downloads.download(viewer, {
        attachmentId: result.attachment.id,
      }),
    );
    expect(forbidden.code).toBe("FILESRICHTEXTSEARCH_ACCESS_DENIED");
    expect(missing.code).toBe(forbidden.code);
    expect(missing.message).toBe(forbidden.message);
    expect(missing.field).toBe(forbidden.field);
    expect(missing.reason).toBe(forbidden.reason);
  });

  test("requires the canonical owner read permission", async () => {
    const harness = createHarness();
    await upload(harness, internalActor());
    const projectOnly = internalActor(["project:read"], []);
    const taskDenied = await captureError(() =>
      harness.services.attachments.list(projectOnly, { owner: TASK_OWNER }),
    );
    expect(taskDenied.code).toBe("FILESRICHTEXTSEARCH_ACCESS_DENIED");
    const projectListing = await harness.services.attachments.list(projectOnly, {
      owner: PROJECT_OWNER,
    });
    expect(projectListing.attachments).toHaveLength(0);
  });

  test("restricts clients to their counterparty's objects", async () => {
    const harness = createHarness();
    const result = await upload(harness, internalActor());
    const ownClient = clientActor(COUNTERPARTY_A);
    const downloaded = await harness.services.downloads.download(ownClient, {
      attachmentId: result.attachment.id,
    });
    expect(downloaded.attachment.id).toBe(result.attachment.id);

    const foreignClient = clientActor(COUNTERPARTY_B);
    const crossCounterparty = await captureError(() =>
      harness.services.downloads.download(foreignClient, {
        attachmentId: result.attachment.id,
      }),
    );
    const missing = await captureError(() =>
      harness.services.downloads.download(foreignClient, {
        attachmentId: "missing",
      }),
    );
    expect(crossCounterparty.code).toBe("FILESRICHTEXTSEARCH_ACCESS_DENIED");
    expect(missing.code).toBe(crossCounterparty.code);
    expect(missing.message).toBe(crossCounterparty.message);

    const foreignUpload = await captureError(() =>
      upload(harness, foreignClient, {
        filename: "foreign.pdf",
        content: textBytes("x"),
      }),
    );
    expect(foreignUpload.code).toBe("FILESRICHTEXTSEARCH_ACCESS_DENIED");

    const clientUpload = await upload(harness, ownClient, {
      owner: COMMENT_OWNER,
      filename: "client-note.txt",
      content: textBytes("note"),
    });
    expect(clientUpload.created).toBe(true);
    const projectWrite = await captureError(() =>
      upload(harness, ownClient, {
        owner: PROJECT_OWNER,
        filename: "client-project.pdf",
        content: textBytes("x"),
      }),
    );
    expect(projectWrite.code).toBe("FILESRICHTEXTSEARCH_ACCESS_DENIED");
  });

  test("hides soft-deleted attachments from reads and listings", async () => {
    const harness = createHarness();
    const result = await upload(harness, internalActor());
    await harness.services.attachments.softDelete(internalActor(), {
      attachmentId: result.attachment.id,
      expectedVersion: 1n,
      deleted: true,
    });
    const downloadError = await captureError(() =>
      harness.services.downloads.download(internalActor(), {
        attachmentId: result.attachment.id,
      }),
    );
    expect(downloadError.code).toBe("FILESRICHTEXTSEARCH_ACCESS_DENIED");
    const getError = await captureError(() =>
      harness.services.attachments.get(internalActor(), {
        attachmentId: result.attachment.id,
      }),
    );
    expect(getError.code).toBe("FILESRICHTEXTSEARCH_ACCESS_DENIED");
    const visible = await harness.services.attachments.list(internalActor(), {
      owner: TASK_OWNER,
    });
    expect(visible.attachments).toHaveLength(0);
    const all = await harness.services.attachments.list(internalActor(), {
      owner: TASK_OWNER,
      includeDeleted: true,
    });
    expect(all.attachments).toHaveLength(1);
  });

  test("denies rich-text writes and search indexing without owner write access", async () => {
    const harness = createHarness();
    const foreignClient = clientActor(COUNTERPARTY_B);
    const richTextError = await captureError(() =>
      harness.services.richText.process(foreignClient, {
        owner: TASK_OWNER,
        html: "<p>secret</p>",
      }),
    );
    expect(richTextError.code).toBe("FILESRICHTEXTSEARCH_ACCESS_DENIED");
    expect(harness.storage.size()).toBe(0);

    const viewer = internalActor(["task:read"], []);
    const indexError = await captureError(() =>
      harness.services.search.index(viewer, {
        sourceKind: "comment",
        sourceId: "comment-1",
        owner: TASK_OWNER,
        title: "x",
        text: "y",
      }),
    );
    expect(indexError.code).toBe("FILESRICHTEXTSEARCH_ACCESS_DENIED");
  });
});

// ---------------------------------------------------------------------------
// Rich text
// ---------------------------------------------------------------------------

describe("M-044 rich text", () => {
  test("strips scripts, styles, event handlers and javascript URLs while keeping safe markup", () => {
    const sanitized = sanitizeRichText(
      '<p>Привет <b>мир</b></p><script>alert(1)</script><style>body{}</style>' +
        '<iframe src="https://evil.example"></iframe>' +
        '<a href="javascript:alert(1)" onclick="alert(2)">bad</a>' +
        '<a href="https://example.com/docs" onmouseover="steal()">ok</a>',
    );
    expect(sanitized.html).toContain("<p>Привет <b>мир</b></p>");
    expect(sanitized.html).toContain('<a href="https://example.com/docs">ok</a>');
    expect(sanitized.html).toContain("<a>bad</a>");
    expect(sanitized.html).not.toContain("<script");
    expect(sanitized.html).not.toContain("<style");
    expect(sanitized.html).not.toContain("<iframe");
    expect(sanitized.html).not.toContain("onclick");
    expect(sanitized.html).not.toContain("onmouseover");
    expect(sanitized.html).not.toContain("javascript:");
    expect(sanitized.html).not.toContain("alert(1)");
    expect(sanitized.html).not.toContain("body{}");
    expect(sanitized.text).toContain("Привет");
    expect(sanitized.text).toContain("мир");
    expect(sanitized.droppedElementCount).toBeGreaterThanOrEqual(3);
  });

  test("preserves plain text and escapes entities without executing them", () => {
    const sanitized = sanitizeRichText(
      'Текст & <b>жирный</b> > 0 &lt;script&gt;alert(1)&lt;/script&gt;',
    );
    expect(sanitized.html).toBe(
      "Текст &amp; <b>жирный</b> &gt; 0 &lt;script&gt;alert(1)&lt;/script&gt;",
    );
    expect(sanitized.text).toBe("Текст & жирный > 0 <script>alert(1)</script>");
  });

  test("blocks entity-obfuscated and data URLs", () => {
    const sanitized = sanitizeRichText(
      '<a href="jav&#x61;script:alert(1)">a</a>' +
        '<a href="java&#115;cript&#58;alert(1)">b</a>' +
        '<a href="data:text/html;base64,PHNjcmlwdD4=">c</a>' +
        '<a href="//evil.example/x">d</a>' +
        '<a href="/local/path">e</a>',
    );
    expect(sanitized.html).not.toContain("javascript");
    expect(sanitized.html).not.toContain("data:");
    expect(sanitized.html).not.toContain("//evil.example");
    expect(sanitized.html).toContain('<a href="/local/path">e</a>');
  });

  test("drops every image tag from the sanitized HTML", () => {
    const sanitized = sanitizeRichText(
      '<p>before</p><img src="https://evil.example/pixel.png" onerror="alert(1)"><p>after</p>',
    );
    expect(sanitized.html).toBe("<p>before</p><p>after</p>");
    expect(sanitized.droppedImageCount).toBe(1);
    expect(sanitized.inlineImages).toHaveLength(0);
  });

  test("extracts a data-URI image into a separate attachment and strips it from the HTML", async () => {
    const harness = createHarness();
    const result = await harness.services.richText.process(internalActor(), {
      owner: COMMENT_OWNER,
      html: `<p>Смотри <b>вложение</b></p><img src="data:image/png;base64,${PNG_BASE64}">`,
      sourceKey: "comment-1",
    });
    expect(result.html).toBe("<p>Смотри <b>вложение</b></p>");
    expect(result.html).not.toContain("<img");
    expect(result.text).toBe("Смотри вложение");
    expect(result.images).toHaveLength(1);
    expect(result.createdImageCount).toBe(1);
    const image = result.images[0]!;
    expect(image.owner).toEqual(COMMENT_OWNER);
    expect(image.fileType).toBe("ФайлКартинкиСообщения");
    expect(image.filename).toBe("image-1.png");
    expect(image.contentType).toBe("image/png");
    expect(image.storageMethod).toBe("ВБазе");
    expect(image.imageId).toHaveLength(10);
    expect(image.imageId?.startsWith("img")).toBe(true);
    expect(image.sizeBytes).toBe(PNG_BYTES.length);
    expect(image.checksumSha256).toBe(
      createHash("sha256").update(PNG_BYTES).digest("hex"),
    );
    expect(image.sourceKey).toBe("comment-1#image-1");
    expect(result.richTextRef).toMatch(/^rt\/[0-9a-f]{64}$/);
    expect(result.richTextSizeBytes).toBeGreaterThan(0);
    expect(result.richTextChecksumSha256).toHaveLength(64);
    const storedHtml = await harness.storage.get(result.richTextRef);
    expect(storedHtml).not.toBeNull();
    expect(new TextDecoder().decode(storedHtml!)).toBe(result.html);
    expect(harness.store.snapshot().attachments).toHaveLength(1);
  });

  test("makes extracted images separately authorized", async () => {
    const harness = createHarness();
    const result = await harness.services.richText.process(internalActor(), {
      owner: COMMENT_OWNER,
      html: `<p>image</p><img src="data:image/png;base64,${PNG_BASE64}">`,
      sourceKey: "comment-auth",
    });
    const image = result.images[0]!;
    const download = await harness.services.downloads.download(
      internalActor(["task:read"], []),
      { attachmentId: image.id },
    );
    expect(new Uint8Array(download.bytes)).toEqual(PNG_BYTES);
    expect(download.contentType).toBe("image/png");
    const foreignClient = clientActor(COUNTERPARTY_B);
    const denied = await captureError(() =>
      harness.services.downloads.download(foreignClient, {
        attachmentId: image.id,
      }),
    );
    expect(denied.code).toBe("FILESRICHTEXTSEARCH_ACCESS_DENIED");
  });

  test("replays extracted images idempotently for the same source key", async () => {
    const harness = createHarness();
    const html = `<p>image</p><img src="data:image/png;base64,${PNG_BASE64}">`;
    const first = await harness.services.richText.process(internalActor(), {
      owner: COMMENT_OWNER,
      html,
      sourceKey: "comment-replay",
    });
    const second = await harness.services.richText.process(internalActor(), {
      owner: COMMENT_OWNER,
      html,
      sourceKey: "comment-replay",
    });
    expect(first.createdImageCount).toBe(1);
    expect(second.createdImageCount).toBe(0);
    expect(second.images[0]?.id).toBe(first.images[0]?.id);
    expect(harness.store.snapshot().attachments).toHaveLength(1);
    expect(second.richTextRef).toBe(first.richTextRef);
  });

  test("rejects oversized inline images and too many images", async () => {
    const tiny = createHarness({ maxInlineImageBytes: 10 });
    const sizeError = await captureError(() =>
      tiny.services.richText.process(internalActor(), {
        owner: COMMENT_OWNER,
        html: `<img src="data:image/png;base64,${PNG_BASE64}">`,
      }),
    );
    expect(sizeError.code).toBe("FILESRICHTEXTSEARCH_SIZE_LIMIT_EXCEEDED");
    expect(tiny.store.snapshot().attachments).toHaveLength(0);

    const limited = createHarness({ maxInlineImages: 1 });
    const otherBase64 = btoa("second-image-bytes");
    const countError = await captureError(() =>
      limited.services.richText.process(internalActor(), {
        owner: COMMENT_OWNER,
        html:
          `<img src="data:image/png;base64,${PNG_BASE64}">` +
          `<img src="data:image/png;base64,${otherBase64}">`,
      }),
    );
    expect(countError.code).toBe("FILESRICHTEXTSEARCH_INVALID_INPUT");
  });

  test("rejects non-string rich text and unsafe anchors without throwing", () => {
    expect(() => sanitizeRichText(42 as never)).toThrow(FilesRichTextSearchError);
    const empty = sanitizeRichText("");
    expect(empty.html).toBe("");
    expect(empty.text).toBe("");
    const anchorOnly = sanitizeRichText('<a href="   ">x</a>');
    expect(anchorOnly.html).toBe("<a>x</a>");
  });
});

// ---------------------------------------------------------------------------
// Search
// ---------------------------------------------------------------------------

describe("M-044 search", () => {
  test("indexes attachments automatically and searches permitted text", async () => {
    const harness = createHarness();
    const result = await upload(harness, internalActor(), {
      filename: "Договор-2026.pdf",
      content: textBytes("contract"),
    });
    const found = await harness.services.search.search(internalActor(), {
      query: "договор",
    });
    expect(found.total).toBe(1);
    expect(found.hits[0]?.sourceKind).toBe("attachment");
    expect(found.hits[0]?.sourceId).toBe(result.attachment.id);
    expect(found.hits[0]?.owner).toEqual(TASK_OWNER);
    expect(found.scanned).toBe(1);
    const miss = await harness.services.search.search(internalActor(), {
      query: "нет-такого",
    });
    expect(miss.total).toBe(0);
  });

  test("filters results by tenant, counterparty and owner permission", async () => {
    const harness = createHarness();
    const internal = internalActor();
    await harness.services.search.index(internal, {
      sourceKind: "comment",
      sourceId: "comment-a",
      owner: TASK_OWNER,
      title: "Договор A",
      text: "текст договора для арендатора",
    });
    await harness.services.search.index(
      internalActor([], ["administrator"], TENANT_B),
      {
        sourceKind: "comment",
        sourceId: "comment-b",
        owner: OTHER_TASK_OWNER,
        title: "Договор B",
        text: "текст договора для арендатора",
      },
    );
    await harness.services.search.index(internal, {
      sourceKind: "comment",
      sourceId: "comment-hidden",
      owner: HIDDEN_TASK_OWNER,
      title: "Договор hidden",
      text: "текст договора",
    });
    const tenantA = await harness.services.search.search(internal, {
      query: "договор",
    });
    expect(tenantA.hits.map((hit) => hit.sourceId)).toEqual(["comment-a"]);
    const tenantB = await harness.services.search.search(
      internalActor([], ["administrator"], TENANT_B),
      { query: "договор" },
    );
    expect(tenantB.hits.map((hit) => hit.sourceId)).toEqual(["comment-b"]);
    const clientA = await harness.services.search.search(
      clientActor(COUNTERPARTY_A),
      { query: "договор" },
    );
    expect(clientA.hits.map((hit) => hit.sourceId)).toEqual(["comment-a"]);
    const clientB = await harness.services.search.search(
      clientActor(COUNTERPARTY_B),
      { query: "договор" },
    );
    expect(clientB.hits.map((hit) => hit.sourceId)).toEqual(["comment-b"]);
    const unprivileged = await harness.services.search.search(
      internalActor(["project:read"], []),
      { query: "договор" },
    );
    expect(unprivileged.total).toBe(0);
  });

  test("orders and paginates deterministically", async () => {
    const harness = createHarness({ clock: createSteppingClock() });
    for (const index of [1, 2, 3, 4, 5]) {
      await harness.services.search.index(internalActor(), {
        sourceKind: "comment",
        sourceId: `comment-${index}`,
        owner: TASK_OWNER,
        title: `Договор ${index}`,
        text: `текст договора ${index}`,
      });
    }
    const first = await harness.services.search.search(internalActor(), {
      query: "договор",
      limit: 2,
    });
    expect(first.total).toBe(5);
    expect(first.limit).toBe(2);
    expect(first.offset).toBe(0);
    expect(first.hits.map((hit) => hit.sourceId)).toEqual([
      "comment-5",
      "comment-4",
    ]);
    const second = await harness.services.search.search(internalActor(), {
      query: "договор",
      limit: 2,
      offset: 2,
    });
    expect(second.hits.map((hit) => hit.sourceId)).toEqual([
      "comment-3",
      "comment-2",
    ]);
    const third = await harness.services.search.search(internalActor(), {
      query: "договор",
      limit: 2,
      offset: 4,
    });
    expect(third.hits.map((hit) => hit.sourceId)).toEqual(["comment-1"]);
    const repeated = await harness.services.search.search(internalActor(), {
      query: "договор",
      limit: 2,
      offset: 2,
    });
    expect(repeated.hits.map((hit) => hit.sourceId)).toEqual([
      "comment-3",
      "comment-2",
    ]);
    const attachmentsOnly = await harness.services.search.search(
      internalActor(),
      { query: "договор", sourceKinds: ["attachment"] },
    );
    expect(attachmentsOnly.total).toBe(0);
  });

  test("excludes soft-deleted attachments and reindexes restored ones", async () => {
    const harness = createHarness();
    const result = await upload(harness, internalActor(), {
      filename: "Договор.pdf",
      content: textBytes("contract"),
    });
    expect(
      (
        await harness.services.search.search(internalActor(), {
          query: "договор",
        })
      ).total,
    ).toBe(1);
    await harness.services.attachments.softDelete(internalActor(), {
      attachmentId: result.attachment.id,
      expectedVersion: 1n,
      deleted: true,
    });
    expect(
      (
        await harness.services.search.search(internalActor(), {
          query: "договор",
        })
      ).total,
    ).toBe(0);
    await harness.services.attachments.softDelete(internalActor(), {
      attachmentId: result.attachment.id,
      expectedVersion: 2n,
      deleted: false,
    });
    expect(
      (
        await harness.services.search.search(internalActor(), {
          query: "договор",
        })
      ).total,
    ).toBe(1);
  });

  test("removes a search document idempotently", async () => {
    const harness = createHarness();
    await harness.services.search.index(internalActor(), {
      sourceKind: "comment",
      sourceId: "comment-remove",
      owner: TASK_OWNER,
      title: "Договор",
      text: "текст",
    });
    await harness.services.search.remove(internalActor(), {
      sourceKind: "comment",
      sourceId: "comment-remove",
    });
    await harness.services.search.remove(internalActor(), {
      sourceKind: "comment",
      sourceId: "comment-remove",
    });
    expect(
      (
        await harness.services.search.search(internalActor(), {
          query: "договор",
        })
      ).total,
    ).toBe(0);
  });

  test("validates search queries and pagination bounds", async () => {
    const harness = createHarness();
    const actor = internalActor();
    const empty = await captureError(() =>
      harness.services.search.search(actor, { query: "   " }),
    );
    expect(empty.code).toBe("FILESRICHTEXTSEARCH_INVALID_INPUT");
    const tooMany = await captureError(() =>
      harness.services.search.search(actor, {
        query: "a b c d e f g h i",
      }),
    );
    expect(tooMany.code).toBe("FILESRICHTEXTSEARCH_INVALID_INPUT");
    const tooLarge = await captureError(() =>
      harness.services.search.search(actor, { query: "x", limit: 101 }),
    );
    expect(tooLarge.code).toBe("FILESRICHTEXTSEARCH_INVALID_INPUT");
    const zeroLimit = await captureError(() =>
      harness.services.search.search(actor, { query: "x", limit: 0 }),
    );
    expect(zeroLimit.code).toBe("FILESRICHTEXTSEARCH_INVALID_INPUT");
    const badKind = await captureError(() =>
      harness.services.search.search(actor, {
        query: "x",
        sourceKinds: ["attachment", "secret" as never],
      }),
    );
    expect(badKind.code).toBe("FILESRICHTEXTSEARCH_INVALID_INPUT");
  });
});

// ---------------------------------------------------------------------------
// Lifecycle and idempotency
// ---------------------------------------------------------------------------

describe("M-044 lifecycle and idempotency", () => {
  test("appends a history snapshot and bumps the version on metadata update", async () => {
    const harness = createHarness();
    const created = await upload(harness, internalActor());
    const updated = await harness.services.attachments.update(internalActor(), {
      attachmentId: created.attachment.id,
      expectedVersion: 1n,
      filename: "renamed.txt",
    });
    expect(updated.changed).toBe(true);
    expect(updated.attachment.version).toBe(2n);
    expect(updated.attachment.filename).toBe("renamed.txt");
    expect(updated.attachment.contentType).toBe("text/plain");
    expect(updated.attachment.sizeBytes).toBe(9);
    expect(updated.attachment.revisions).toHaveLength(2);
    expect(lastRevision(updated.attachment)?.action).toBe("updated");
    expect(lastRevision(updated.attachment)?.version).toBe(2n);
    const listed = await harness.services.attachments.list(internalActor(), {
      owner: TASK_OWNER,
    });
    expect(listed.attachments[0]?.filename).toBe("renamed.txt");
    expect(harness.store.snapshot().attachments).toHaveLength(1);
  });

  test("rejects a stale expected version with both versions on the error", async () => {
    const harness = createHarness();
    const created = await upload(harness, internalActor());
    const error = await captureError(() =>
      harness.services.attachments.update(internalActor(), {
        attachmentId: created.attachment.id,
        expectedVersion: 2n,
        filename: "stale.txt",
      }),
    );
    expect(error.code).toBe("FILESRICHTEXTSEARCH_VERSION_CONFLICT");
    expect(error.expectedVersion).toBe(2n);
    expect(error.actualVersion).toBe(1n);
  });

  test("soft-deletes with attribution, replays idempotently and restores", async () => {
    const harness = createHarness({ clock: fixedClock() });
    const created = await upload(harness, internalActor());
    const deleted = await harness.services.attachments.softDelete(
      internalActor(),
      {
        attachmentId: created.attachment.id,
        expectedVersion: 1n,
        deleted: true,
      },
    );
    expect(deleted.changed).toBe(true);
    expect(deleted.attachment.deletedAt).toBe(toUtcTimestamp(FIXED_NOW));
    expect(deleted.attachment.deletedByActorId).toBe("actor-internal");
    expect(deleted.attachment.version).toBe(2n);
    expect(lastRevision(deleted.attachment)?.action).toBe("deleted");

    const replay = await harness.services.attachments.softDelete(
      internalActor(),
      {
        attachmentId: created.attachment.id,
        expectedVersion: 2n,
        deleted: true,
      },
    );
    expect(replay.changed).toBe(false);
    expect(replay.attachment.version).toBe(2n);

    const updateWhileDeleted = await captureError(() =>
      harness.services.attachments.update(internalActor(), {
        attachmentId: created.attachment.id,
        expectedVersion: 2n,
        filename: "blocked.txt",
      }),
    );
    expect(updateWhileDeleted.code).toBe(
      "FILESRICHTEXTSEARCH_POLICY_VIOLATION",
    );
    expect(updateWhileDeleted.reason).toBe("attachment-deleted");

    const restored = await harness.services.attachments.softDelete(
      internalActor(),
      {
        attachmentId: created.attachment.id,
        expectedVersion: 2n,
        deleted: false,
      },
    );
    expect(restored.changed).toBe(true);
    expect(restored.attachment.deletedAt).toBeNull();
    expect(restored.attachment.deletedByActorId).toBeNull();
    expect(restored.attachment.version).toBe(3n);
    expect(lastRevision(restored.attachment)?.action).toBe("restored");
    expect(restored.attachment.revisions).toHaveLength(3);
  });

  test("idempotently upserts by source key", async () => {
    const harness = createHarness();
    const first = await upload(harness, internalActor(), {
      filename: "mail-attachment.pdf",
      content: textBytes("same-bytes"),
      sourceKey: "mail-1",
    });
    const replay = await upload(harness, internalActor(), {
      filename: "mail-attachment.pdf",
      content: textBytes("same-bytes"),
      sourceKey: "mail-1",
    });
    expect(first.created).toBe(true);
    expect(replay.created).toBe(false);
    expect(replay.attachment.id).toBe(first.attachment.id);
    expect(replay.attachment.version).toBe(1n);
    expect(harness.store.snapshot().attachments).toHaveLength(1);
    expect(harness.storage.size()).toBe(1);
  });

  test("idempotently upserts by imported UUID", async () => {
    const harness = createHarness();
    const uuid = "11111111-2222-3333-4444-555555555555";
    const first = await upload(harness, internalActor(), {
      filename: "imported.pdf",
      content: textBytes("import-bytes"),
      uuid,
    });
    const replay = await upload(harness, internalActor(), {
      filename: "imported.pdf",
      content: textBytes("import-bytes"),
      uuid,
    });
    expect(first.attachment.uuid).toBe(uuid);
    expect(replay.created).toBe(false);
    expect(replay.attachment.id).toBe(first.attachment.id);
    expect(harness.store.snapshot().attachments).toHaveLength(1);
  });

  test("refuses the same source identity with different content", async () => {
    const harness = createHarness();
    await upload(harness, internalActor(), {
      content: textBytes("first"),
      sourceKey: "source-duplicate",
    });
    const sourceError = await captureError(() =>
      upload(harness, internalActor(), {
        content: textBytes("second"),
        sourceKey: "source-duplicate",
      }),
    );
    expect(sourceError.code).toBe("FILESRICHTEXTSEARCH_DUPLICATE_SOURCE");
    expect(sourceError.field).toBe("sourceKey");
    expect(harness.store.snapshot().attachments).toHaveLength(1);
  });

  test("lists attachments in deterministic newest-first order", async () => {
    const harness = createHarness({ clock: createSteppingClock() });
    const first = await upload(harness, internalActor(), {
      filename: "a.pdf",
      content: textBytes("a"),
    });
    const second = await upload(harness, internalActor(), {
      filename: "b.pdf",
      content: textBytes("b"),
    });
    const third = await upload(harness, internalActor(), {
      filename: "c.pdf",
      content: textBytes("c"),
    });
    const listed = await harness.services.attachments.list(internalActor(), {
      owner: TASK_OWNER,
    });
    expect(listed.attachments.map((attachment) => attachment.id)).toEqual([
      third.attachment.id,
      second.attachment.id,
      first.attachment.id,
    ]);
  });
});

// ---------------------------------------------------------------------------
// Markers and log hygiene
// ---------------------------------------------------------------------------

describe("M-044 markers and hygiene", () => {
  test("emits the verification markers required by V-M-044", async () => {
    expect(FILES_LOG_MARKERS.sanitizeHtml).toBe(
      "[FilesRichTextSearch][RichTextService][BLOCK_SANITIZE_HTML]",
    );
    expect(FILES_LOG_MARKERS.authorizeDownload).toBe(
      "[FilesRichTextSearch][FileDownloadService][BLOCK_AUTHORIZE_DOWNLOAD]",
    );
    const harness = createHarness();
    await harness.services.richText.process(internalActor(), {
      owner: COMMENT_OWNER,
      html: "<p>marker</p>",
    });
    const created = await upload(harness, internalActor());
    await harness.services.downloads.download(internalActor(), {
      attachmentId: created.attachment.id,
    });
    expect(harness.logs).toContain(FILES_LOG_MARKERS.sanitizeHtml + " Rich-text document sanitized with the allowlist policy.");
    expect(harness.logs).toContain(
      FILES_LOG_MARKERS.authorizeDownload +
        " Object-level download authorization succeeded.",
    );
    expect(harness.logs).toContain(
      FILES_LOG_MARKERS.verifyChecksum +
        " Stored object integrity verified.",
    );
    expect(harness.logs).toContain(
      FILES_LOG_MARKERS.uploadAttachment +
        " Attachment stored with scan evidence.",
    );
  });

  test("never logs filenames, content, identities or storage keys", async () => {
    const harness = createHarness();
    const created = await upload(harness, internalActor(), {
      filename: "secret-plan.pdf",
      content: textBytes("TOP-SECRET-CONTENT"),
    });
    await harness.services.richText.process(internalActor(), {
      owner: COMMENT_OWNER,
      html: "<p>TOP-SECRET-RICH-TEXT</p>",
      sourceKey: "comment-secret",
    });
    await harness.services.downloads.download(internalActor(), {
      attachmentId: created.attachment.id,
    });
    const joined = harness.logs.join("\n");
    expect(joined).not.toContain("secret-plan.pdf");
    expect(joined).not.toContain("TOP-SECRET-CONTENT");
    expect(joined).not.toContain("TOP-SECRET-RICH-TEXT");
    expect(joined).not.toContain(TENANT_A);
    expect(joined).not.toContain(COUNTERPARTY_A);
    expect(joined).not.toContain("employee-internal-1");
    expect(joined).not.toContain(created.attachment.storageKey);
    expect(joined).not.toContain(created.attachment.checksumSha256);
    expect(joined).not.toContain(created.attachment.id);
    expect(joined).not.toContain(COMMENT_OWNER.id);
  });
});

// ---------------------------------------------------------------------------
// Parity vocabularies
// ---------------------------------------------------------------------------

describe("M-044 parity vocabularies", () => {
  test("mirrors the exact canonical M-003 permission vocabulary", () => {
    expect(FILES_PERMISSIONS).toEqual(IDENTITY_PERMISSIONS);
    for (const mapping of Object.values(FILES_OWNER_PERMISSIONS)) {
      expect(FILES_PERMISSIONS).toContain(mapping.read);
      expect(FILES_PERMISSIONS).toContain(mapping.write);
    }
  });

  test("mirrors the dump's owner kinds and attached file types", () => {
    expect([...ATTACHMENT_OWNER_KINDS]).toEqual([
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
    ]);
    expect([...ATTACHED_FILE_TYPES]).toEqual([
      "ФайлСообщения",
      "ФайлКартинкиСообщения",
      "ДругойФайл",
      "ФайлРазговора",
    ]);
  });

  test("documents its parity deferrals", () => {
    expect(FILES_PARITY_NOTES.length).toBeGreaterThanOrEqual(5);
    expect(FILES_PARITY_NOTES.join(" ")).toContain("M-014");
    expect(FILES_PARITY_NOTES.join(" ")).toContain("ФайлКартинкиСообщения");
  });

  test("accepts only canonical permission values on every actor", async () => {
    const harness = createHarness();
    const authority: FilesOwnerAuthority = {
      tenantId: TENANT_A,
      counterpartyId: COUNTERPARTY_A,
      readable: true,
      writable: true,
    };
    expect(authority.readable).toBe(true);
    const error = await captureError(() =>
      harness.services.attachments.list(
        { ...internalActor(), permissions: ["task:read", "files:read"] },
        { owner: TASK_OWNER },
      ),
    );
    expect(error.code).toBe("FILESRICHTEXTSEARCH_POLICY_VIOLATION");
  });
});
