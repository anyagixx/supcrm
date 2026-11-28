import { describe, expect, test } from "bun:test";
import { toUtcTimestamp } from "@sup/data/foundation";
import type { Clock, UtcTimestamp } from "@sup/data/foundation";
import { sanitizeRichText } from "@sup/domain/files";
import type { FilesActor } from "@sup/domain/files";
import { IDENTITY_PERMISSIONS } from "@sup/domain/identity";
import { NotificationChannelError } from "@sup/domain/notifications";
import type { NotificationEmailDeliveryRequest } from "@sup/domain/notifications";
import {
  MAIL_LOG_MARKERS,
  MAIL_PERMISSIONS,
  MAIL_TRANSPORT_ERROR_CODES,
  MailIntegrationError,
  MailTransportError,
  createCapturingMailLogger,
  createInMemoryMailboxCredentialProvider,
  createInMemoryMailboxRepository,
  createInMemoryMailMessageRepository,
  createMailIntegration,
  createMailboxConfiguration,
  createMailboxConfigurationView,
  createNotificationEmailSender,
  type InboundCorrespondenceRecord,
  type MailActor,
  type MailAttachmentDownload,
  type MailAttachmentPort,
  type MailAttachedFileType,
  type MailFetchBatch,
  type MailLimits,
  type MailLogger,
  type MailNotificationDispatchPort,
  type MailboxReaderPort,
  type MailboxReaderRequest,
  type MailRetryPolicy,
  type OutboundMessageRecord,
  type RawMailMessage,
  type SendQueuedInput,
  type SmtpSendReceipt,
  type SmtpSendRequest,
  type SmtpSenderPort,
  type SyncMailboxInput,
} from "./index";

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const NOW = "2026-11-28T00:00:00.000Z";
const TENANT = "tenant-a";
const MAILBOX_ID = "mailbox-1";
const PASSWORD_REF = "vault://mail/firm-imap-password";
const SMTP_REF = "vault://mail/firm-smtp-password";

const SERVICE_ACTOR: MailActor = Object.freeze({
  id: "mail-worker",
  kind: "service",
  tenantId: TENANT,
  permissions: Object.freeze(["user:manage"]),
});

const CLIENT_ACTOR: MailActor = Object.freeze({
  id: "client-user",
  kind: "client",
  tenantId: TENANT,
  permissions: Object.freeze(["user:manage"]),
});

interface ClockHarness {
  readonly clock: Clock;
  now(): UtcTimestamp;
  advance(milliseconds: number): void;
}

function createClock(start: string = NOW): ClockHarness {
  let current = Date.parse(start);
  return {
    clock: { now: () => new Date(current) },
    now: () => toUtcTimestamp(new Date(current)),
    advance: (milliseconds: number) => {
      current += milliseconds;
    },
  };
}

function mailboxInput(
  options: {
    readonly protocol?: "imap" | "pop3";
    readonly inboundEnabled?: boolean;
    readonly outboundEnabled?: boolean;
    readonly passwordRef?: string | null;
    readonly smtpPasswordRef?: string | null;
  } = {},
): Record<string, unknown> {
  const protocol = options.protocol ?? "imap";
  const passwordRef =
    options.passwordRef === undefined ? PASSWORD_REF : options.passwordRef;
  const smtpPasswordRef =
    options.smtpPasswordRef === undefined ? SMTP_REF : options.smtpPasswordRef;
  return {
    id: MAILBOX_ID,
    tenantId: TENANT,
    displayName: "Firm Mail",
    email: "firm@example.com",
    inboundEnabled: options.inboundEnabled ?? true,
    outboundEnabled: options.outboundEnabled ?? true,
    internetMailTimeout: "30",
    imap: {
      enabled: protocol === "imap",
      ssl: true,
      port: "993",
      serverAddress: "imap.example.com",
      user: "firm",
      passwordRef,
      incomingFolder: "INBOX",
      outgoingFolder: "Sent",
    },
    pop3: {
      port: "995",
      serverAddress: "pop3.example.com",
      user: "firm",
      passwordRef,
    },
    smtp: {
      port: "465",
      serverAddress: "smtp.example.com",
      user: "firm",
      passwordRef: smtpPasswordRef,
      authentication: "РучнаяНастройка",
    },
  };
}

interface RawMessageOptions {
  readonly providerMessageId?: string;
  readonly from?: string;
  readonly to?: string;
  readonly cc?: string;
  readonly subject?: string;
  readonly messageId?: string;
  readonly html?: string;
  readonly text?: string;
  readonly attachment?: {
    readonly filename: string;
    readonly body: string;
    readonly contentType?: string;
    readonly contentId?: string | null;
  };
}

const DEFAULT_HTML =
  '<html><body><p>Hello <strong>world</strong></p><script>alert("secret-body")</script><img src="x" onerror="alert(1)"></body></html>';

function base64(value: string): string {
  return Buffer.from(value, "utf-8").toString("base64");
}

function rawMessage(options: RawMessageOptions = {}): RawMailMessage {
  const boundary = "boundary-41";
  const alternative = "alternative-41";
  const lines: string[] = [
    `From: ${options.from ?? "Sender Name <sender@example.com>"}`,
    `To: ${options.to ?? "firm@example.com, second@example.com"}`,
    `Cc: ${options.cc ?? "copy@example.com"}`,
    `Subject: ${options.subject ?? "Inbound subject"}`,
    `Date: ${NOW}`,
    `Message-ID: <${options.messageId ?? "message-1@example.com"}>`,
    "MIME-Version: 1.0",
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
    "",
    `--${boundary}`,
    `Content-Type: multipart/alternative; boundary="${alternative}"`,
    "",
    `--${alternative}`,
    "Content-Type: text/plain; charset=utf-8",
    "Content-Transfer-Encoding: 8bit",
    "",
    options.text ?? "Plain hello world",
    `--${alternative}`,
    "Content-Type: text/html; charset=utf-8",
    "Content-Transfer-Encoding: 8bit",
    "",
    options.html ?? DEFAULT_HTML,
    `--${alternative}--`,
  ];
  if (options.attachment !== undefined) {
    lines.push(
      `--${boundary}`,
      `Content-Type: ${options.attachment.contentType ?? "text/plain"}; name="${options.attachment.filename}"`,
      `Content-Disposition: attachment; filename="${options.attachment.filename}"`,
      ...(options.attachment.contentId === undefined ||
      options.attachment.contentId === null
        ? []
        : [`Content-ID: <${options.attachment.contentId}>`]),
      "Content-Transfer-Encoding: base64",
      "",
      base64(options.attachment.body),
    );
  }
  lines.push(`--${boundary}--`, "");
  return {
    providerMessageId: options.providerMessageId ?? "uid-1",
    folder: "INBOX",
    receivedAt: NOW,
    raw: new TextEncoder().encode(lines.join("\r\n")),
  };
}

interface ReaderHarness {
  readonly port: MailboxReaderPort;
  readonly requests: MailboxReaderRequest[];
}

function createReader(
  protocol: "imap" | "pop3",
  messages: readonly RawMailMessage[],
): ReaderHarness {
  const requests: MailboxReaderRequest[] = [];
  const port: MailboxReaderPort = {
    protocol,
    fetch: async (request: MailboxReaderRequest): Promise<MailFetchBatch> => {
      requests.push(request);
      const last = messages[messages.length - 1];
      return {
        messages,
        nextCursor: {
          mailboxId: request.mailboxId,
          protocol,
          lastProviderMessageId: last?.providerMessageId ?? null,
          lastUid: last?.providerMessageId ?? null,
          uidValidity: null,
          lastFetchedAt: toUtcTimestamp(NOW),
        },
      };
    },
  };
  return { port, requests };
}

interface SmtpHarness {
  readonly port: SmtpSenderPort;
  readonly requests: SmtpSendRequest[];
  readonly deliveries: number;
  enqueueFailure(error: unknown): void;
}

function createSmtpHarness(): SmtpHarness {
  const requests: SmtpSendRequest[] = [];
  const failures: unknown[] = [];
  const acceptedByKey = new Map<string, SmtpSendReceipt>();
  let deliveries = 0;
  const harness: SmtpHarness = {
    requests,
    get deliveries(): number {
      return deliveries;
    },
    enqueueFailure: (error: unknown) => {
      failures.push(error);
    },
    port: {
      send: async (request: SmtpSendRequest): Promise<SmtpSendReceipt> => {
        requests.push(request);
        const failure = failures.shift();
        if (failure !== undefined) throw failure;
        const existing = acceptedByKey.get(request.idempotencyKey);
        if (existing !== undefined) return existing;
        deliveries += 1;
        const receipt: SmtpSendReceipt = Object.freeze({
          accepted: true,
          providerMessageId: `provider-${deliveries}`,
          acceptedAt: toUtcTimestamp(NOW),
        });
        acceptedByKey.set(request.idempotencyKey, receipt);
        return receipt;
      },
    },
  };
  return harness;
}

interface UploadedAttachment {
  readonly actor: FilesActor;
  readonly input: {
    readonly owner: { readonly kind: "incomingLetter"; readonly id: string };
    readonly filename: string;
    readonly content: Uint8Array;
    readonly fileType: MailAttachedFileType;
    readonly imageId: string | null;
    readonly sourceKey: string;
  };
}

interface AttachmentHarness {
  readonly port: MailAttachmentPort;
  readonly uploads: UploadedAttachment[];
  readonly downloads: Map<string, MailAttachmentDownload>;
  setDeny(value: boolean): void;
}

function createAttachmentHarness(): AttachmentHarness {
  const uploads: UploadedAttachment[] = [];
  const downloads = new Map<string, MailAttachmentDownload>();
  let deny = false;
  const port: MailAttachmentPort = {
    upload: async (actor, input) => {
      if (deny) throw new Error("Files access denied for the service actor.");
      const attachment = {
        id: `attachment-${uploads.length + 1}`,
        filename: input.filename,
        fileType: input.fileType,
        sizeBytes: input.content.length,
        imageId: input.imageId,
      };
      uploads.push({ actor, input });
      return { attachment, created: true };
    },
    download: async (_actor, input) => {
      const found = downloads.get(input.attachmentId);
      if (found === undefined) throw new Error("attachment unavailable");
      return found;
    },
    sanitize: (html: string) => sanitizeRichText(html),
  };
  return { port, uploads, downloads, setDeny: (value) => { deny = value; } };
}

function outboundRecord(
  overrides: Partial<OutboundMessageRecord> = {},
): OutboundMessageRecord {
  const base: OutboundMessageRecord = {
    id: "out-1",
    tenantId: TENANT,
    mailboxId: MAILBOX_ID,
    kind: "outgoingLetter",
    recipients: Object.freeze(["client@example.com"]),
    cc: Object.freeze([]),
    subject: "Queued subject",
    bodyText: "Queued body",
    bodyHtml: "<p>Queued body</p>",
    bodyKind: "HTML",
    attachmentIds: Object.freeze([]),
    sendAt: toUtcTimestamp(NOW),
    nextAttemptAt: toUtcTimestamp(NOW),
    state: "queued",
    attempts: 0,
    lastErrorCode: null,
    sentAt: null,
    providerMessageId: null,
    idempotencyKey: "mail:out:test-1",
    imapMailboxPath: "IMAP/Sent",
    createdAt: toUtcTimestamp(NOW),
    updatedAt: toUtcTimestamp(NOW),
    version: 0n,
  };
  return Object.freeze({ ...base, ...overrides });
}

interface FixtureOptions {
  readonly protocol?: "imap" | "pop3";
  readonly messages?: readonly RawMailMessage[];
  readonly pop3Messages?: readonly RawMailMessage[];
  readonly mailbox?: Record<string, unknown>;
  readonly limits?: Partial<MailLimits>;
  readonly retry?: Partial<MailRetryPolicy>;
  readonly credentials?: readonly { readonly reference: string; readonly leaseId?: string }[];
  readonly notifications?: MailNotificationDispatchPort;
}

function createFixture(options: FixtureOptions = {}) {
  const clock = createClock();
  const mailboxes = createInMemoryMailboxRepository({
    mailboxes: [
      options.mailbox ??
        mailboxInput(
          options.protocol === undefined ? {} : { protocol: options.protocol },
        ),
    ],
  });
  const messages = createInMemoryMailMessageRepository();
  const attachments = createAttachmentHarness();
  const imap = createReader("imap", options.messages ?? []);
  const pop3 = createReader("pop3", options.pop3Messages ?? []);
  const smtp = createSmtpHarness();
  const logs = createCapturingMailLogger();
  const credentials = createInMemoryMailboxCredentialProvider(
    options.credentials ?? [
      { reference: PASSWORD_REF, leaseId: "lease-imap" },
      { reference: SMTP_REF, leaseId: "lease-smtp" },
    ],
  );
  let nextId = 0;
  const integration = createMailIntegration({
    mailboxes,
    messages,
    attachments: attachments.port,
    credentials,
    imap: imap.port,
    pop3: pop3.port,
    smtp: smtp.port,
    clock: clock.clock,
    ids: () => `generated-${String(++nextId)}`,
    logger: logs.logger satisfies MailLogger,
    ...(options.limits === undefined ? {} : { limits: options.limits }),
    ...(options.retry === undefined ? {} : { retry: options.retry }),
    ...(options.notifications === undefined
      ? {}
      : { notifications: options.notifications }),
  });
  return {
    integration,
    clock,
    mailboxes,
    messages,
    attachments,
    imap,
    pop3,
    smtp,
    logs,
  };
}

function syncInput(mailboxId: string = MAILBOX_ID): SyncMailboxInput {
  return { mailboxId };
}

function sendInput(at: string = NOW): SendQueuedInput {
  return { at: toUtcTimestamp(at) };
}

// ---------------------------------------------------------------------------
// Inbound sync
// ---------------------------------------------------------------------------

describe("MailIntegration inbound sync", () => {
  test("inbound message creates one correspondence with sanitized body and authorized attachments", async () => {
    const fixture = createFixture({
      messages: [
        rawMessage({
          attachment: { filename: "report.txt", body: "report body" },
        }),
      ],
    });
    const result = await fixture.integration.sync.syncMailbox(
      SERVICE_ACTOR,
      syncInput(),
    );
    expect(result).toMatchObject({
      fetched: 1,
      created: 1,
      duplicates: 0,
      failed: 0,
      attachmentsStored: 1,
      cursorAdvanced: true,
    });
    const records = await fixture.messages.listInbound(TENANT, MAILBOX_ID);
    expect(records).toHaveLength(1);
    const record = records[0] as InboundCorrespondenceRecord;
    expect(record.from).toEqual({
      address: "sender@example.com",
      name: "Sender Name",
    });
    expect(record.to.map((entry) => entry.address)).toEqual([
      "firm@example.com",
      "second@example.com",
    ]);
    expect(record.cc.map((entry) => entry.address)).toEqual([
      "copy@example.com",
    ]);
    expect(record.subject).toBe("Inbound subject");
    expect(record.bodyKind).toBe("HTML");
    expect(record.bodyText).toContain("Hello");
    expect(record.bodyText).not.toContain("secret-body");
    expect(record.bodyHtml).not.toBeNull();
    expect(record.bodyHtml ?? "").not.toContain("<script");
    expect(record.bodyHtml ?? "").not.toContain("onerror");
    expect(record.bodyHtml ?? "").not.toContain("<img");
    expect(record.imapMailboxPath).toBe("IMAP/INBOX");
    expect(record.attachments).toHaveLength(1);
    expect(record.attachments[0]).toMatchObject({
      filename: "report.txt",
      fileType: "ФайлСообщения",
      sizeBytes: "report body".length,
      imageId: null,
    });
    expect(fixture.attachments.uploads).toHaveLength(1);
    const upload = fixture.attachments.uploads[0] as UploadedAttachment;
    expect(upload.input.owner).toEqual({
      kind: "incomingLetter",
      id: record.id,
    });
    expect(upload.actor.kind).toBe("internal");
    expect(upload.actor.permissions).toContain("task:update");
    expect(upload.input.sourceKey.startsWith("mail:att:")).toBe(true);
    expect(fixture.imap.requests).toHaveLength(1);
    expect(fixture.imap.requests[0]?.credential.leaseId).toBe("lease-imap");
    const syncState = await fixture.mailboxes.getSyncState(TENANT, MAILBOX_ID);
    expect(syncState?.cursor?.lastProviderMessageId).toBe("uid-1");
    expect(syncState?.processedCount).toBe(1);
    expect(fixture.logs.entries).toContain(
      MAIL_LOG_MARKERS.fetchMessages,
    );
  });

  test("encodes RFC 2047 subjects and keeps inline image attachments separately typed", async () => {
    const encoded = Buffer.from("Привет", "utf-8").toString("base64");
    const fixture = createFixture({
      messages: [
        rawMessage({
          subject: `=?UTF-8?B?${encoded}?=`,
          attachment: {
            filename: "image.png",
            body: "png-bytes",
            contentType: "image/png",
            contentId: "image-1",
          },
        }),
      ],
    });
    await fixture.integration.sync.syncMailbox(SERVICE_ACTOR, syncInput());
    const record = (
      await fixture.messages.listInbound(TENANT, MAILBOX_ID)
    )[0] as InboundCorrespondenceRecord;
    expect(record.subject).toBe("Привет");
    expect(record.attachments[0]).toMatchObject({
      filename: "image.png",
      fileType: "ФайлКартинкиСообщения",
      imageId: "image-1",
    });
    expect(record.bodyHtml ?? "").not.toContain("<img");
  });

  test("replay by provider message id is idempotent and does not re-upload attachments", async () => {
    const fixture = createFixture({
      messages: [
        rawMessage({
          providerMessageId: "uid-replay",
          attachment: { filename: "one.txt", body: "one" },
        }),
      ],
    });
    const first = await fixture.integration.sync.syncMailbox(
      SERVICE_ACTOR,
      syncInput(),
    );
    const second = await fixture.integration.sync.syncMailbox(
      SERVICE_ACTOR,
      syncInput(),
    );
    expect(first.created).toBe(1);
    expect(second.created).toBe(0);
    expect(second.duplicates).toBe(1);
    expect(await fixture.messages.listInbound(TENANT, MAILBOX_ID)).toHaveLength(
      1,
    );
    expect(fixture.attachments.uploads).toHaveLength(1);
  });

  test("duplicate provider messages inside one batch create a single correspondence", async () => {
    const fixture = createFixture({
      messages: [
        rawMessage({ providerMessageId: "uid-duplicate" }),
        rawMessage({
          providerMessageId: "uid-duplicate",
          subject: "Second copy",
        }),
      ],
    });
    const result = await fixture.integration.sync.syncMailbox(
      SERVICE_ACTOR,
      syncInput(),
    );
    expect(result.created).toBe(1);
    expect(result.duplicates).toBe(1);
    expect(await fixture.messages.listInbound(TENANT, MAILBOX_ID)).toHaveLength(
      1,
    );
  });

  test("IMAP mailbox uses the IMAP reader; POP3 mailbox uses the POP3 reader", async () => {
    const imapFixture = createFixture({
      messages: [rawMessage({ providerMessageId: "uid-imap" })],
    });
    const imapResult = await imapFixture.integration.sync.syncMailbox(
      SERVICE_ACTOR,
      syncInput(),
    );
    expect(imapResult.protocol).toBe("imap");
    expect(imapFixture.imap.requests).toHaveLength(1);
    expect(imapFixture.pop3.requests).toHaveLength(0);
    expect(imapFixture.imap.requests[0]?.connection.ssl).toBe(true);
    const imapRecord = (
      await imapFixture.messages.listInbound(TENANT, MAILBOX_ID)
    )[0] as InboundCorrespondenceRecord;
    expect(imapRecord.imapMailboxPath).toBe("IMAP/INBOX");

    const pop3Fixture = createFixture({
      protocol: "pop3",
      pop3Messages: [rawMessage({ providerMessageId: "uid-pop3" })],
    });
    const pop3Result = await pop3Fixture.integration.sync.syncMailbox(
      SERVICE_ACTOR,
      syncInput(),
    );
    expect(pop3Result.protocol).toBe("pop3");
    expect(pop3Fixture.pop3.requests).toHaveLength(1);
    expect(pop3Fixture.imap.requests).toHaveLength(0);
    expect(pop3Fixture.pop3.requests[0]?.connection.ssl).toBe(false);
    const pop3Record = (
      await pop3Fixture.messages.listInbound(TENANT, MAILBOX_ID)
    )[0] as InboundCorrespondenceRecord;
    expect(pop3Record.imapMailboxPath).toBe("POP3");
  });

  test("attachment size limit fails the message without a partial correspondence", async () => {
    const fixture = createFixture({
      messages: [
        rawMessage({
          attachment: { filename: "large.bin", body: "report body" },
        }),
      ],
      limits: { maxAttachmentBytes: 4 },
    });
    const result = await fixture.integration.sync.syncMailbox(
      SERVICE_ACTOR,
      syncInput(),
    );
    expect(result.created).toBe(0);
    expect(result.failed).toBe(1);
    expect(result.failureCodes).toEqual([
      "MAILINTEGRATION_SIZE_LIMIT_EXCEEDED",
    ]);
    expect(result.cursorAdvanced).toBe(false);
    expect(await fixture.messages.listInbound(TENANT, MAILBOX_ID)).toHaveLength(
      0,
    );
    expect(fixture.attachments.uploads).toHaveLength(0);
    const state = await fixture.mailboxes.getSyncState(TENANT, MAILBOX_ID);
    expect(state?.cursor).toBeNull();
  });

  test("attachment authorization rejection fails the message with a bounded code", async () => {
    const fixture = createFixture({
      messages: [
        rawMessage({
          attachment: { filename: "denied.txt", body: "denied" },
        }),
      ],
    });
    fixture.attachments.setDeny(true);
    const result = await fixture.integration.sync.syncMailbox(
      SERVICE_ACTOR,
      syncInput(),
    );
    expect(result.created).toBe(0);
    expect(result.failed).toBe(1);
    expect(result.failureCodes).toEqual([
      "MAILINTEGRATION_ATTACHMENT_REJECTED",
    ]);
    expect(await fixture.messages.listInbound(TENANT, MAILBOX_ID)).toHaveLength(
      0,
    );
    expect(fixture.attachments.uploads).toHaveLength(0);
  });

  test("inbound and outbound capability flags are enforced independently", async () => {
    const inboundDisabled = createFixture({
      mailbox: { ...mailboxInput(), inboundEnabled: false },
    });
    await expect(
      inboundDisabled.integration.sync.syncMailbox(
        SERVICE_ACTOR,
        syncInput(),
      ),
    ).rejects.toMatchObject({
      code: "MAILINTEGRATION_CONFIGURATION_DISABLED",
      reason: "inbound-disabled",
    });
    expect(inboundDisabled.imap.requests).toHaveLength(0);

    const outboundDisabled = createFixture({
      mailbox: { ...mailboxInput(), outboundEnabled: false },
    });
    await outboundDisabled.messages.insertOutbound(outboundRecord());
    const result = await outboundDisabled.integration.send.sendQueued(
      SERVICE_ACTOR,
      sendInput(),
    );
    expect(result.failed).toBe(1);
    expect(result.failures[0]?.code).toBe("MAILBOX_OUTBOUND_DISABLED");
    expect(outboundDisabled.smtp.requests).toHaveLength(0);
  });

  test("credential failure disables the adapter and records an audited state", async () => {
    const fixture = createFixture({ credentials: [] });
    await expect(
      fixture.integration.sync.syncMailbox(SERVICE_ACTOR, syncInput()),
    ).rejects.toMatchObject({
      code: "MAILINTEGRATION_CREDENTIAL_UNAVAILABLE",
      reason: "credential-unavailable",
    });
    const state = await fixture.mailboxes.getSyncState(TENANT, MAILBOX_ID);
    expect(state?.disabledReason).toBe("CREDENTIAL_UNAVAILABLE");
    expect(state?.lastErrorCode).toBe(
      "MAILINTEGRATION_CREDENTIAL_UNAVAILABLE",
    );
    await expect(
      fixture.integration.sync.syncMailbox(SERVICE_ACTOR, syncInput()),
    ).rejects.toMatchObject({
      code: "MAILINTEGRATION_CREDENTIAL_UNAVAILABLE",
      reason: "credential-disabled",
    });
    expect(fixture.logs.entries).toContain(
      MAIL_LOG_MARKERS.resolveCredential,
    );
  });
});

// ---------------------------------------------------------------------------
// Outbound send
// ---------------------------------------------------------------------------

describe("MailIntegration outbound send", () => {
  test("send marks sent only after provider acceptance with a stable idempotency key", async () => {
    const fixture = createFixture();
    const record = outboundRecord();
    await fixture.messages.insertOutbound(record);
    const result = await fixture.integration.send.sendQueued(
      SERVICE_ACTOR,
      sendInput(),
    );
    expect(result).toMatchObject({ attempted: 1, sent: 1, retried: 0, failed: 0 });
    const stored = await fixture.messages.getOutbound(TENANT, record.id);
    expect(stored?.state).toBe("sent");
    expect(stored?.attempts).toBe(1);
    expect(stored?.providerMessageId).toBe("provider-1");
    expect(stored?.sentAt).toBe(toUtcTimestamp(NOW));
    expect(fixture.smtp.requests).toHaveLength(1);
    expect(fixture.smtp.requests[0]?.idempotencyKey).toBe(
      record.idempotencyKey,
    );
    expect(fixture.smtp.requests[0]?.envelope.to).toEqual([
      "client@example.com",
    ]);
    expect(fixture.logs.entries).toContain(MAIL_LOG_MARKERS.sendQueued);

    const replay = await fixture.integration.send.sendQueued(
      SERVICE_ACTOR,
      sendInput(),
    );
    expect(replay).toMatchObject({ attempted: 0, sent: 0, skipped: 0 });
    expect(fixture.smtp.requests).toHaveLength(1);
    expect(fixture.smtp.deliveries).toBe(1);
  });

  test("transient failure retries with bounded backoff and keeps the same idempotency key", async () => {
    const fixture = createFixture();
    await fixture.messages.insertOutbound(outboundRecord());
    fixture.smtp.enqueueFailure(
      new MailTransportError("SMTP_UNAVAILABLE", { transient: true }),
    );
    const first = await fixture.integration.send.sendQueued(
      SERVICE_ACTOR,
      sendInput(),
    );
    expect(first).toMatchObject({ attempted: 1, sent: 0, retried: 1, failed: 0 });
    const retrying = await fixture.messages.getOutbound(TENANT, "out-1");
    expect(retrying).toMatchObject({
      state: "retrying",
      attempts: 1,
      lastErrorCode: "SMTP_UNAVAILABLE",
    });
    expect(retrying?.nextAttemptAt).toBe(
      toUtcTimestamp("2026-11-28T00:00:30.000Z"),
    );
    expect(fixture.smtp.requests).toHaveLength(1);
    expect(fixture.smtp.deliveries).toBe(0);

    fixture.clock.advance(30_000);
    const second = await fixture.integration.send.sendQueued(
      SERVICE_ACTOR,
      sendInput(fixture.clock.now()),
    );
    expect(second).toMatchObject({ attempted: 1, sent: 1, retried: 0, failed: 0 });
    const sent = await fixture.messages.getOutbound(TENANT, "out-1");
    expect(sent).toMatchObject({
      state: "sent",
      attempts: 2,
      lastErrorCode: null,
      providerMessageId: "provider-1",
    });
    expect(fixture.smtp.requests).toHaveLength(2);
    expect(
      fixture.smtp.requests.every(
        (request) => request.idempotencyKey === "mail:out:test-1",
      ),
    ).toBe(true);
    expect(fixture.smtp.deliveries).toBe(1);
  });

  test("unknown provider errors become bounded SMTP_UNKNOWN codes without raw text", async () => {
    const fixture = createFixture();
    await fixture.messages.insertOutbound(
      outboundRecord({ id: "out-2", idempotencyKey: "mail:out:test-2" }),
    );
    fixture.smtp.enqueueFailure(
      new Error("provider said password=hunter2 and leaked body text"),
    );
    const result = await fixture.integration.send.sendQueued(
      SERVICE_ACTOR,
      sendInput(),
    );
    expect(result).toMatchObject({ retried: 1, failed: 0 });
    const stored = await fixture.messages.getOutbound(TENANT, "out-2");
    expect(stored?.lastErrorCode).toBe("SMTP_UNKNOWN");
    expect(
      MAIL_TRANSPORT_ERROR_CODES.includes(
        stored?.lastErrorCode as (typeof MAIL_TRANSPORT_ERROR_CODES)[number],
      ),
    ).toBe(true);
    const logs = fixture.logs.entries.join("\n");
    expect(logs).not.toContain("hunter2");
    expect(logs).not.toContain("provider said");
    expect(logs).not.toContain("leaked body");
  });

  test("a future send instant is not dispatched early", async () => {
    const fixture = createFixture();
    await fixture.messages.insertOutbound(
      outboundRecord({
        sendAt: toUtcTimestamp("2026-11-29T00:00:00.000Z"),
        nextAttemptAt: toUtcTimestamp("2026-11-29T00:00:00.000Z"),
      }),
    );
    const result = await fixture.integration.send.sendQueued(
      SERVICE_ACTOR,
      sendInput(),
    );
    expect(result).toMatchObject({ attempted: 0, sent: 0 });
    expect(fixture.smtp.requests).toHaveLength(0);
  });

  test("permanent provider rejection is recorded as failed without a retry", async () => {
    const fixture = createFixture();
    await fixture.messages.insertOutbound(outboundRecord());
    fixture.smtp.enqueueFailure(
      new MailTransportError("SMTP_REJECTED", { transient: false }),
    );
    const result = await fixture.integration.send.sendQueued(
      SERVICE_ACTOR,
      sendInput(),
    );
    expect(result).toMatchObject({ failed: 1, retried: 0 });
    const stored = await fixture.messages.getOutbound(TENANT, "out-1");
    expect(stored).toMatchObject({
      state: "failed",
      attempts: 1,
      lastErrorCode: "SMTP_REJECTED",
    });
    expect(fixture.smtp.requests).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// Configuration and credential policy
// ---------------------------------------------------------------------------

describe("MailIntegration configuration and credentials", () => {
  test("raw secrets are rejected in configuration and only vault references survive", () => {
    expect(() =>
      createMailboxConfiguration({
        ...mailboxInput(),
        smtp: {
          ...(mailboxInput()["smtp"] as Record<string, unknown>),
          passwordRef: "hunter2",
        },
      }),
    ).toThrow(MailIntegrationError);
    expect(() =>
      createMailboxConfiguration({
        ...mailboxInput(),
        smtp: {
          ...(mailboxInput()["smtp"] as Record<string, unknown>),
          password: "hunter2",
        },
      }),
    ).toThrow(MailIntegrationError);
    const config = createMailboxConfiguration(mailboxInput());
    expect(config.smtp?.passwordRef as string | null).toBe(SMTP_REF);
    expect(config.imap?.timeout).toBe("30");
    expect(config.smtp?.authentication).toBe("РучнаяНастройка");
    expect(
      Object.prototype.hasOwnProperty.call(config.smtp ?? {}, "password"),
    ).toBe(false);
    const view = createMailboxConfigurationView(config);
    expect(view.outboundCredentialReference).toBe(SMTP_REF);
    expect(
      Object.prototype.hasOwnProperty.call(view, "passwordRef"),
    ).toBe(false);
    const serialized = JSON.stringify(view, (_key, value) =>
      typeof value === "bigint" ? value.toString() : value,
    );
    expect(serialized).not.toContain("hunter2");
  });

  test("the credential provider receives only opaque references and adapters receive leases", async () => {
    const seen: string[] = [];
    const fixture = createFixture();
    const original = fixture.integration.credentials;
    const wrapped = {
      resolve: async (reference: Parameters<typeof original.resolve>[0]) => {
        seen.push(reference);
        return original.resolve(reference);
      },
    };
    const integration = createMailIntegration({
      mailboxes: fixture.mailboxes,
      messages: fixture.messages,
      attachments: fixture.attachments.port,
      credentials: wrapped,
      imap: fixture.imap.port,
      pop3: fixture.pop3.port,
      smtp: fixture.smtp.port,
      clock: fixture.clock.clock,
      ids: () => "generated-lease",
      logger: fixture.logs.logger,
    });
    await integration.sync.syncMailbox(SERVICE_ACTOR, syncInput());
    const request = fixture.imap.requests[0] as MailboxReaderRequest;
    expect(seen).toContain(PASSWORD_REF);
    expect(seen.every((reference) => reference.startsWith("vault://"))).toBe(
      true,
    );
    expect(
      Object.prototype.hasOwnProperty.call(request.credential, "password"),
    ).toBe(false);
    expect(request.credential.reference as string).toBe(PASSWORD_REF);
  });

  test("canonical 13-permission vocabulary is enforced and clients cannot read configuration", async () => {
    const fixture = createFixture();
    await expect(
      fixture.integration.sync.syncMailbox(
        { ...SERVICE_ACTOR, permissions: ["mail:send", "user:manage"] },
        syncInput(),
      ),
    ).rejects.toMatchObject({
      code: "MAILINTEGRATION_POLICY_VIOLATION",
      reason: "non-canonical-permission",
    });
    await expect(
      fixture.integration.send.sendQueued(
        { ...SERVICE_ACTOR, kind: "internal" },
        sendInput(),
      ),
    ).rejects.toMatchObject({
      code: "MAILINTEGRATION_POLICY_VIOLATION",
      reason: "service-actor-required",
    });
    await expect(
      fixture.integration.configuration.list(CLIENT_ACTOR),
    ).rejects.toMatchObject({
      code: "MAILINTEGRATION_POLICY_VIOLATION",
      reason: "client-mail-access-denied",
    });
    const views = await fixture.integration.configuration.list(SERVICE_ACTOR);
    expect(views).toHaveLength(1);
    expect(views[0]?.outboundCredentialReference).toBe(SMTP_REF);
    expect(Object.keys(views[0] ?? {})).not.toContain("passwordRef");
    expect([...MAIL_PERMISSIONS]).toEqual([...IDENTITY_PERMISSIONS]);
  });
});

// ---------------------------------------------------------------------------
// Observability
// ---------------------------------------------------------------------------

describe("MailIntegration logging", () => {
  test("logs only fixed markers without addresses, subjects, bodies or credentials", async () => {
    const fixture = createFixture({
      messages: [
        rawMessage({
          attachment: { filename: "secret-report.txt", body: "secret body" },
          subject: "Secret subject",
          from: "Sensitive Sender <sensitive@example.com>",
        }),
      ],
    });
    await fixture.integration.sync.syncMailbox(SERVICE_ACTOR, syncInput());
    await fixture.messages.insertOutbound(outboundRecord());
    await fixture.integration.send.sendQueued(SERVICE_ACTOR, sendInput());
    expect(fixture.logs.entries.length).toBeGreaterThan(0);
    for (const entry of fixture.logs.entries) {
      expect(entry.startsWith("[MailIntegration]")).toBe(true);
    }
    const logs = fixture.logs.entries.join("\n");
    for (const forbidden of [
      "sensitive@example.com",
      "Sensitive Sender",
      "Secret subject",
      "secret body",
      "secret-report.txt",
      "hunter2",
      PASSWORD_REF,
      SMTP_REF,
    ]) {
      expect(logs).not.toContain(forbidden);
    }
  });
});


// ---------------------------------------------------------------------------
// M-040 bridge
// ---------------------------------------------------------------------------

describe("MailIntegration notification bridge", () => {
  function notificationRequest(): NotificationEmailDeliveryRequest {
    return {
      notificationId: "notification-1",
      deliveryKey: "delivery-1",
      dedupeKey: "dedupe-1",
      kind: "task.status-changed",
      subject: { kind: "task", id: "task-1", displayNumber: "T-1" },
      payload: { status: "done" },
      attempt: 1,
      scheduledAt: toUtcTimestamp(NOW),
      subjectLine: "Task status changed",
      body: "Task body",
      recipientAddress: "client@example.com",
    };
  }

  test("M-040 email requests use the mailbox resolved by the dispatch port and a stable key", async () => {
    const fixture = createFixture({
      notifications: {
        resolveMailbox: async () => ({
          tenantId: TENANT,
          mailboxId: MAILBOX_ID,
        }),
      },
    });
    await fixture.integration.send.sendNotificationEmail(notificationRequest());
    expect(fixture.smtp.requests).toHaveLength(1);
    expect(fixture.smtp.requests[0]?.idempotencyKey).toBe(
      "notification:delivery-1",
    );
    expect(fixture.smtp.requests[0]?.envelope.to).toEqual([
      "client@example.com",
    ]);
  });

  test("the M-040 sender bridge emits NotificationChannelError with a bounded code", async () => {
    const fixture = createFixture({
      notifications: {
        resolveMailbox: async () => ({
          tenantId: TENANT,
          mailboxId: MAILBOX_ID,
        }),
      },
    });
    fixture.smtp.enqueueFailure(new Error("raw provider password=hunter2"));
    const sender = createNotificationEmailSender(fixture.integration.send);
    await expect(sender.send(notificationRequest())).rejects.toBeInstanceOf(
      NotificationChannelError,
    );
    const logs = fixture.logs.entries.join("\n");
    expect(logs).not.toContain("hunter2");
  });
});
