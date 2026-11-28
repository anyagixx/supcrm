import { describe, expect, test } from "bun:test";
import { toUtcTimestamp, type UtcTimestamp } from "../../../data/src/foundation/index";
import { IDENTITY_PERMISSIONS } from "../identity/index";
import {
  COLLABORATION_LOG_MARKERS,
  COLLABORATION_PERMISSIONS,
  COLLABORATION_PARITY_NOTES,
  CollaborationError,
  COMMENT_MAX_DEPTH,
  evaluateCommentAccess,
  createCollaboration,
  createInMemoryCollaborationActorPort,
  createInMemoryCollaborationEmployeePort,
  createInMemoryCollaborationProjectPort,
  createInMemoryCollaborationRfcPort,
  createInMemoryCollaborationStore,
  createInMemoryCollaborationSubjectVisibilityPort,
  createInMemoryCollaborationTaskPort,
  type ClientComment,
  type CollaborationActor,
  type CollaborationEmployeeSeed,
  type CollaborationErrorCode,
  type CollaborationSubjectSeed,
  type CommentSubject,
  type CreateClientCommentInput,
  type CreateInternalCommentInput,
  type InMemorySubjectAccessGrant,
  type InternalComment,
  type SubjectParticipants,
} from "./index";

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const TENANT = "tenant-1";
const FIXED_NOW = "2026-11-28T09:00:00.000Z";
const NOW_TS: UtcTimestamp = toUtcTimestamp(FIXED_NOW);
const DUE_TS: UtcTimestamp = toUtcTimestamp("2026-11-28T10:00:00.000Z");

const TASK_SUBJECT: CommentSubject = Object.freeze({
  kind: "task" as const,
  id: "task-1",
});

const RESPONSIBLE = Object.freeze({
  employeeId: "emp-responsible",
  kind: "internal" as const,
});
const EXECUTOR = Object.freeze({
  employeeId: "emp-executor",
  kind: "internal" as const,
});
const INTERNAL_AUTHOR = Object.freeze({
  employeeId: "emp-author",
  kind: "internal" as const,
});
const CLIENT_INITIATOR = Object.freeze({
  employeeId: "emp-client-initiator",
  kind: "client" as const,
});
const CLIENT_AUTHOR = Object.freeze({
  employeeId: "emp-client-author",
  kind: "client" as const,
});

const TASKS: readonly CollaborationSubjectSeed[] = Object.freeze([
  Object.freeze({
    id: "task-1",
    tenantId: TENANT,
    counterpartyId: "cp-1",
    responsible: RESPONSIBLE,
    executor: EXECUTOR,
    author: INTERNAL_AUTHOR,
    initiator: CLIENT_INITIATOR,
    status: "ВРаботе",
  }),
  Object.freeze({
    id: "task-2",
    tenantId: TENANT,
    counterpartyId: "cp-2",
    responsible: RESPONSIBLE,
    executor: EXECUTOR,
    author: INTERNAL_AUTHOR,
    initiator: Object.freeze({
      employeeId: "emp-client-other",
      kind: "client" as const,
    }),
    status: "ВРаботе",
  }),
  Object.freeze({
    id: "task-tenant-2",
    tenantId: "tenant-2",
    counterpartyId: "cp-9",
    responsible: null,
    executor: null,
    author: null,
    initiator: null,
    status: "ВРаботе",
  }),
]);

const RFCS: readonly CollaborationSubjectSeed[] = Object.freeze([
  Object.freeze({
    id: "rfc-1",
    tenantId: TENANT,
    counterpartyId: "cp-1",
    responsible: RESPONSIBLE,
    executor: null,
    author: CLIENT_AUTHOR,
    initiator: CLIENT_INITIATOR,
    status: "ВРаботе",
  }),
]);

const PROJECTS: readonly CollaborationSubjectSeed[] = Object.freeze([
  Object.freeze({
    id: "project-1",
    tenantId: TENANT,
    counterpartyId: "cp-1",
    responsible: RESPONSIBLE,
    executor: null,
    author: INTERNAL_AUTHOR,
    initiator: CLIENT_INITIATOR,
    status: "ВРаботе",
  }),
]);

const EMPLOYEES: readonly CollaborationEmployeeSeed[] = Object.freeze([
  Object.freeze({
    employeeId: "emp-admin",
    kind: "internal" as const,
    tenantId: TENANT,
    userId: "user-admin",
    displayName: "Администратор Системы",
  }),
  Object.freeze({
    employeeId: "emp-manager",
    kind: "internal" as const,
    tenantId: TENANT,
    userId: "user-manager",
    displayName: "Менеджер Проектов",
  }),
  Object.freeze({
    employeeId: "emp-responsible",
    kind: "internal" as const,
    tenantId: TENANT,
    userId: "user-responsible",
    displayName: "Ответственный Сотрудник",
  }),
  Object.freeze({
    employeeId: "emp-executor",
    kind: "internal" as const,
    tenantId: TENANT,
    userId: "user-executor",
    displayName: "Исполнитель Задач",
    notifyOnComments: false,
  }),
  Object.freeze({
    employeeId: "emp-author",
    kind: "internal" as const,
    tenantId: TENANT,
    userId: "user-author",
    displayName: "Автор Обращений",
  }),
  Object.freeze({
    employeeId: "emp-viewer",
    kind: "internal" as const,
    tenantId: TENANT,
    userId: "user-viewer",
    displayName: "Наблюдатель",
  }),
  Object.freeze({
    employeeId: "emp-auditor",
    kind: "internal" as const,
    tenantId: TENANT,
    userId: "user-auditor",
    displayName: "Аудитор",
  }),
  Object.freeze({
    employeeId: "emp-client-initiator",
    kind: "client" as const,
    tenantId: TENANT,
    userId: "user-client-1",
    counterpartyId: "cp-1",
    displayName: "Клиент Инициатор",
  }),
  Object.freeze({
    employeeId: "emp-client-author",
    kind: "client" as const,
    tenantId: TENANT,
    userId: "user-client-3",
    counterpartyId: "cp-1",
    displayName: "Клиент Автор",
  }),
  Object.freeze({
    employeeId: "emp-client-nonparticipant",
    kind: "client" as const,
    tenantId: TENANT,
    userId: "user-client-4",
    counterpartyId: "cp-1",
    displayName: "Клиент Наблюдатель",
  }),
  Object.freeze({
    employeeId: "emp-client-other",
    kind: "client" as const,
    tenantId: TENANT,
    userId: "user-client-2",
    counterpartyId: "cp-2",
    displayName: "Клиент Другой",
  }),
  Object.freeze({
    employeeId: "emp-tenant-2",
    kind: "internal" as const,
    tenantId: "tenant-2",
    userId: "user-tenant-2",
    displayName: "Сотрудник Другого Тенанта",
  }),
]);

const GRANTS: readonly InMemorySubjectAccessGrant[] = Object.freeze([
  Object.freeze({
    tenantId: TENANT,
    actorId: "user-author",
    subject: Object.freeze({ kind: "client", id: "cp-1" }),
  }),
  Object.freeze({
    tenantId: TENANT,
    actorId: "user-author",
    subject: Object.freeze({ kind: "task", id: "task-1" }),
  }),
  Object.freeze({
    tenantId: TENANT,
    actorId: "user-manager",
    subject: Object.freeze({ kind: "task", id: "task-1" }),
  }),
]);

const admin: CollaborationActor = Object.freeze({
  id: "user-admin",
  kind: "internal",
  employerId: TENANT,
  roles: Object.freeze(["administrator"]),
  permissions: Object.freeze([]),
  employeeId: "emp-admin",
});

const manager: CollaborationActor = Object.freeze({
  id: "user-manager",
  kind: "internal",
  employerId: TENANT,
  roles: Object.freeze(["manager"]),
  permissions: Object.freeze([]),
  employeeId: "emp-manager",
});

const responsible: CollaborationActor = Object.freeze({
  id: "user-responsible",
  kind: "internal",
  employerId: TENANT,
  roles: Object.freeze(["responsible"]),
  permissions: Object.freeze([]),
  employeeId: "emp-responsible",
});

const executor: CollaborationActor = Object.freeze({
  id: "user-executor",
  kind: "internal",
  employerId: TENANT,
  roles: Object.freeze(["executor"]),
  permissions: Object.freeze([]),
  employeeId: "emp-executor",
});

const author: CollaborationActor = Object.freeze({
  id: "user-author",
  kind: "internal",
  employerId: TENANT,
  roles: Object.freeze(["manager"]),
  permissions: Object.freeze([]),
  employeeId: "emp-author",
});

const viewer: CollaborationActor = Object.freeze({
  id: "user-viewer",
  kind: "internal",
  employerId: TENANT,
  roles: Object.freeze(["viewer"]),
  permissions: Object.freeze([]),
  employeeId: "emp-viewer",
});

const auditor: CollaborationActor = Object.freeze({
  id: "user-auditor",
  kind: "internal",
  employerId: TENANT,
  roles: Object.freeze(["auditor"]),
  permissions: Object.freeze([]),
  employeeId: "emp-auditor",
});

const clientInitiator: CollaborationActor = Object.freeze({
  id: "user-client-1",
  kind: "client",
  employerId: "cp-1",
  roles: Object.freeze(["client_manager"]),
  permissions: Object.freeze([]),
  employeeId: "emp-client-initiator",
});

const clientAuthor: CollaborationActor = Object.freeze({
  id: "user-client-3",
  kind: "client",
  employerId: "cp-1",
  roles: Object.freeze(["client_manager"]),
  permissions: Object.freeze([]),
  employeeId: "emp-client-author",
});

const clientNonParticipant: CollaborationActor = Object.freeze({
  id: "user-client-4",
  kind: "client",
  employerId: "cp-1",
  roles: Object.freeze(["client_viewer"]),
  permissions: Object.freeze([]),
  employeeId: "emp-client-nonparticipant",
});

const clientOther: CollaborationActor = Object.freeze({
  id: "user-client-2",
  kind: "client",
  employerId: "cp-2",
  roles: Object.freeze(["client_manager"]),
  permissions: Object.freeze([]),
  employeeId: "emp-client-other",
});

const tenantTwoUser: CollaborationActor = Object.freeze({
  id: "user-tenant-2",
  kind: "internal",
  employerId: "tenant-2",
  roles: Object.freeze(["administrator"]),
  permissions: Object.freeze([]),
  employeeId: "emp-tenant-2",
});

// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------

interface Harness {
  readonly store: ReturnType<typeof createInMemoryCollaborationStore>;
  readonly collaboration: ReturnType<typeof createCollaboration>;
  readonly messages: readonly string[];
  readonly advance: (milliseconds: number) => void;
}

function createHarness(now: string = FIXED_NOW): Harness {
  const messages: string[] = [];
  const logger = {
    info: (message: string): void => {
      messages.push(message);
    },
  };
  const store = createInMemoryCollaborationStore({ logger });
  let currentMs = Date.parse(now);
  const clock = {
    now: (): Date => new Date(currentMs),
  };
  let counter = 0;
  const collaboration = createCollaboration({
    transactions: store,
    clock,
    logger,
    idGenerator: () => `id-${++counter}`,
    tasks: createInMemoryCollaborationTaskPort(TASKS),
    rfcs: createInMemoryCollaborationRfcPort(RFCS),
    projects: createInMemoryCollaborationProjectPort(PROJECTS),
    subjectVisibility: createInMemoryCollaborationSubjectVisibilityPort(GRANTS),
    employees: createInMemoryCollaborationEmployeePort(EMPLOYEES),
    actors: createInMemoryCollaborationActorPort(EMPLOYEES),
  });
  return {
    store,
    collaboration,
    messages,
    advance: (milliseconds: number): void => {
      currentMs += milliseconds;
    },
  };
}

function clientInput(
  overrides: Partial<CreateClientCommentInput> = {},
): CreateClientCommentInput {
  return {
    subject: TASK_SUBJECT,
    bodyText: "Клиентский комментарий по задаче",
    richTextRef: "storage://rich/client-comment-1",
    ...overrides,
  };
}

function internalInput(
  overrides: Partial<CreateInternalCommentInput> = {},
): CreateInternalCommentInput {
  return {
    subject: TASK_SUBJECT,
    bodyText: "Внутренний комментарий исполнителя",
    richTextRef: "storage://rich/internal-comment-1",
    images: Object.freeze([
      Object.freeze({ name: "image001", imageRef: "storage://images/image-001" }),
    ]),
    ...overrides,
  };
}

async function captureError(
  operation: () => Promise<unknown>,
): Promise<CollaborationError> {
  try {
    await operation();
  } catch (error) {
    if (error instanceof CollaborationError) {
      return error;
    }
    throw error;
  }
  throw new Error("the operation was expected to fail with a CollaborationError");
}

async function expectError(
  operation: () => Promise<unknown>,
  code: CollaborationErrorCode,
  reason?: string,
): Promise<CollaborationError> {
  const error = await captureError(operation);
  expect(error.code).toBe(code);
  if (reason !== undefined) {
    expect(error.reason).toBe(reason);
  }
  return error;
}

function errorShape(error: CollaborationError): {
  readonly code: CollaborationErrorCode;
  readonly message: string;
  readonly field: string | null;
  readonly reason: string | null;
} {
  return {
    code: error.code,
    message: error.message,
    field: error.field,
    reason: error.reason,
  };
}

function participantsOf(subject: CommentSubject): Promise<SubjectParticipants> {
  const seed =
    subject.kind === "task"
      ? TASKS.find((candidate) => candidate.id === subject.id)
      : subject.kind === "rfc"
        ? RFCS.find((candidate) => candidate.id === subject.id)
        : PROJECTS.find((candidate) => candidate.id === subject.id);
  if (seed === undefined) {
    throw new Error("fixture subject is missing");
  }
  return Promise.resolve(
    Object.freeze({
      tenantId: seed.tenantId,
      counterpartyId: seed.counterpartyId,
      responsible: seed.responsible,
      executor: seed.executor,
      author: seed.author,
      initiator: seed.initiator,
      status: seed.status,
    }),
  );
}

// ---------------------------------------------------------------------------
// Comment stream visibility
// ---------------------------------------------------------------------------

describe("M-023 comment stream visibility", () => {
  test("a client comment is visible to permitted internal participants and always to its own counterparty", async () => {
    const harness = createHarness();
    const { comments } = harness.collaboration;
    const created = await comments.createClient(clientInitiator, clientInput());

    expect(created.created).toBe(true);
    expect(created.comment.visibility).toBe("client");
    expect(created.event?.kind).toBe("comment.created");

    // Permitted internal participants: responsible and executor of the subject.
    await expect(
      comments.get(responsible, created.comment.id),
    ).resolves.toMatchObject({ id: created.comment.id, visibility: "client" });
    await expect(
      comments.get(executor, created.comment.id),
    ).resolves.toMatchObject({ id: created.comment.id });

    // Its own counterparty participant (the initiator).
    await expect(
      comments.get(clientInitiator, created.comment.id),
    ).resolves.toMatchObject({ id: created.comment.id });

    // A non-participant internal auditor is opened by internalComment:read.
    await expect(
      comments.get(auditor, created.comment.id),
    ).resolves.toMatchObject({ id: created.comment.id });

    // The same counterparty but not a participant: uniform denial.
    await expectError(
      () => comments.get(clientNonParticipant, created.comment.id),
      "COLLABORATION_NOT_FOUND",
    );

    // Another counterparty is stopped at subject resolution with one uniform
    // denial, so neither the subject nor the comment becomes an existence oracle.
    await expectError(
      () => comments.get(clientOther, created.comment.id),
      "COLLABORATION_ACCESS_DENIED",
      "subject-unavailable",
    );

    // A plain internal viewer without internalComment:read is denied.
    await expectError(
      () => comments.get(viewer, created.comment.id),
      "COLLABORATION_ACCESS_DENIED",
      "participant",
    );
  });

  test("every counterparty participant of the comment's own subject can read it", async () => {
    const harness = createHarness();
    const { comments } = harness.collaboration;
    const rfcSubject: CommentSubject = Object.freeze({
      kind: "rfc" as const,
      id: "rfc-1",
    });
    const created = await comments.createClient(
      clientAuthor,
      clientInput({ subject: rfcSubject, bodyText: "Комментарий по RFC" }),
    );

    await expect(
      comments.get(clientAuthor, created.comment.id),
    ).resolves.toMatchObject({ id: created.comment.id });
    await expect(
      comments.get(clientInitiator, created.comment.id),
    ).resolves.toMatchObject({ id: created.comment.id });
    await expect(
      comments.get(responsible, created.comment.id),
    ).resolves.toMatchObject({ id: created.comment.id });
    await expectError(
      () => comments.get(clientOther, created.comment.id),
      "COLLABORATION_ACCESS_DENIED",
      "subject-unavailable",
    );
  });

  test("internal comments never reach clients and their client stream is separate", async () => {
    const harness = createHarness();
    const { comments, receipts } = harness.collaboration;
    const internal = await comments.createInternal(executor, internalInput());
    // Written by an internal employee, so the client has not read it yet.
    const client = await comments.createClient(
      manager,
      clientInput({ bodyText: "Видимый клиентский комментарий" }),
    );

    await expectError(
      () => comments.get(clientInitiator, internal.comment.id),
      "COLLABORATION_NOT_FOUND",
    );
    await expectError(
      () => comments.get(clientOther, client.comment.id),
      "COLLABORATION_ACCESS_DENIED",
      "subject-unavailable",
    );

    const clientList = await comments.list(clientInitiator, {
      subject: TASK_SUBJECT,
    });
    expect(clientList.length).toBe(1);
    expect(clientList.every((comment) => comment.visibility === "client")).toBe(
      true,
    );

    const internalList = await comments.list(responsible, {
      subject: TASK_SUBJECT,
    });
    expect(internalList.map((comment) => comment.visibility).sort()).toEqual([
      "client",
      "internal",
    ]);

    expect(
      await receipts.unreadCount(clientInitiator, { subject: TASK_SUBJECT }),
    ).toBe(1);
  });

  test("the two comment streams are structurally separated", async () => {
    const harness = createHarness();
    const { comments } = harness.collaboration;
    const internal = await comments.createInternal(executor, internalInput());
    const client = await comments.createClient(clientInitiator, clientInput());

    expect(internal.comment.visibility).toBe("internal");
    expect(client.comment.visibility).toBe("client");
    expect(Object.keys(internal.comment)).toContain("images");
    expect(Object.keys(internal.comment)).toContain("executorReadAt");
    expect(Object.keys(client.comment)).not.toContain("images");
    expect(Object.keys(client.comment)).not.toContain("executorReadAt");
    expect(Object.keys(client.comment)).toContain("clientReadAt");
    expect((internal.comment as InternalComment).images[0]?.imageRef).toBe(
      "storage://images/image-001",
    );
    expect((client.comment as ClientComment).clientReadAt).toBe(NOW_TS);
  });

  test("comment visibility reasons are explicit", async () => {
    const harness = createHarness();
    const { comments } = harness.collaboration;
    const participants = await participantsOf(TASK_SUBJECT);
    const internal = await comments.createInternal(executor, internalInput());

    expect(
      evaluateCommentAccess({
        actor: clientInitiator,
        comment: internal.comment,
        participants,
        readerEmployeeId: "emp-client-initiator",
        readerEmployeeKind: "client",
      }),
    ).toEqual({ allowed: false, reason: "stream" });
    expect(
      evaluateCommentAccess({
        actor: viewer,
        comment: internal.comment,
        participants,
        readerEmployeeId: "emp-viewer",
        readerEmployeeKind: "internal",
      }),
    ).toEqual({ allowed: false, reason: "participant" });
    expect(
      evaluateCommentAccess({
        actor: clientOther,
        comment: internal.comment,
        participants,
        readerEmployeeId: "emp-client-other",
        readerEmployeeKind: "client",
      }),
    ).toEqual({ allowed: false, reason: "stream" });
  });

  test("the internal comment stream is task-only, matching its dump catalog", async () => {
    const harness = createHarness();
    await expectError(
      () =>
        harness.collaboration.comments.createInternal(
          executor,
          internalInput({
            subject: Object.freeze({ kind: "rfc" as const, id: "rfc-1" }),
          }),
        ),
      "COLLABORATION_INVALID_INPUT",
    );
  });

  test("client comments accept task, RFC and project subjects", async () => {
    const harness = createHarness();
    const { comments } = harness.collaboration;
    for (const subject of [
      { kind: "task" as const, id: "task-1" },
      { kind: "rfc" as const, id: "rfc-1" },
      { kind: "project" as const, id: "project-1" },
    ]) {
      const created = await comments.createClient(
        clientInitiator,
        clientInput({ subject, bodyText: `Комментарий ${subject.kind}` }),
      );
      expect(created.comment.subject).toEqual(subject);
    }
  });
});

// ---------------------------------------------------------------------------
// Subject existence must not leak
// ---------------------------------------------------------------------------

describe("M-023 subject existence privacy", () => {
  test("an unknown subject and a foreign-counterparty subject are indistinguishable", async () => {
    const harness = createHarness();
    const { comments } = harness.collaboration;

    const unknown = await captureError(() =>
      comments.createClient(
        clientInitiator,
        clientInput({
          subject: Object.freeze({ kind: "task" as const, id: "task-missing" }),
        }),
      ),
    );
    const foreign = await captureError(() =>
      comments.createClient(
        clientInitiator,
        clientInput({ subject: Object.freeze({ kind: "task" as const, id: "task-2" }) }),
      ),
    );

    expect(errorShape(unknown)).toEqual(errorShape(foreign));
    expect(unknown.code).toBe("COLLABORATION_ACCESS_DENIED");
    expect(unknown.reason).toBe("subject-unavailable");

    // Reading by id also collapses both cases.
    const unknownRead = await captureError(() =>
      comments.list(clientInitiator, {
        subject: Object.freeze({ kind: "task" as const, id: "task-missing" }),
      }),
    );
    expect(errorShape(unknownRead)).toEqual(errorShape(unknown));
  });

  test("an unknown or unauthorized note subject is denied identically", async () => {
    const harness = createHarness();
    const { notes } = harness.collaboration;

    const unknown = await captureError(() =>
      notes.create(author, {
        subject: Object.freeze({ kind: "client", id: "cp-unknown" }),
        text: "Заметка",
      }),
    );
    const unauthorized = await captureError(() =>
      notes.create(author, {
        subject: Object.freeze({ kind: "client", id: "cp-2" }),
        text: "Заметка",
      }),
    );

    expect(unknown.code).toBe("COLLABORATION_ACCESS_DENIED");
    expect(errorShape(unknown)).toEqual(errorShape(unauthorized));
  });

  test("a foreign-tenant subject is denied like a missing subject", async () => {
    const harness = createHarness();
    const { comments } = harness.collaboration;
    const foreignTenant = await captureError(() =>
      comments.createClient(
        clientInitiator,
        clientInput({
          subject: Object.freeze({
            kind: "task" as const,
            id: "task-tenant-2",
          }),
        }),
      ),
    );
    const missing = await captureError(() =>
      comments.createClient(
        clientInitiator,
        clientInput({
          subject: Object.freeze({ kind: "task" as const, id: "task-missing" }),
        }),
      ),
    );
    expect(errorShape(foreignTenant)).toEqual(errorShape(missing));
  });
});

// ---------------------------------------------------------------------------
// Parent reply rules
// ---------------------------------------------------------------------------

describe("M-023 parent reply rules", () => {
  test("a reply keeps the parent link, depth and subject", async () => {
    const harness = createHarness();
    const { comments } = harness.collaboration;
    const parent = await comments.createInternal(
      responsible,
      internalInput({ bodyText: "Родительский комментарий" }),
    );
    const reply = await comments.createInternal(
      responsible,
      internalInput({
        bodyText: "Ответ на комментарий",
        parentId: parent.comment.id,
      }),
    );

    expect(reply.comment.parentId).toBe(parent.comment.id);
    expect(reply.comment.depth).toBe(2);
    expect(reply.comment.subject).toEqual(parent.comment.subject);
    expect(reply.comment.visibility).toBe("internal");
  });

  test("a parent must belong to the same stream and subject", async () => {
    const harness = createHarness();
    const { comments } = harness.collaboration;
    const internalParent = await comments.createInternal(
      responsible,
      internalInput(),
    );
    const otherSubjectParent = await comments.createInternal(
      responsible,
      internalInput({
        subject: Object.freeze({ kind: "task" as const, id: "task-2" }),
        bodyText: "Комментарий другой задачи",
      }),
    );

    await expectError(
      () =>
        comments.createClient(
          clientInitiator,
          clientInput({ parentId: internalParent.comment.id }),
        ),
      "COLLABORATION_INVALID_INPUT",
    );
    await expectError(
      () =>
        comments.createInternal(
          responsible,
          internalInput({ parentId: otherSubjectParent.comment.id }),
        ),
      "COLLABORATION_INVALID_INPUT",
    );
    await expectError(
      () =>
        comments.createInternal(
          responsible,
          internalInput({ parentId: "missing-parent" }),
        ),
      "COLLABORATION_INVALID_INPUT",
    );
  });

  test("a deleted parent rejects new replies", async () => {
    const harness = createHarness();
    const { comments } = harness.collaboration;
    const parent = await comments.createInternal(responsible, internalInput());
    const reply = await comments.createInternal(
      responsible,
      internalInput({ parentId: parent.comment.id }),
    );
    await comments.softDelete(responsible, {
      commentId: reply.comment.id,
      expectedVersion: reply.comment.version,
    });

    await expectError(
      () =>
        comments.createInternal(
          responsible,
          internalInput({ parentId: reply.comment.id }),
        ),
      "COLLABORATION_POLICY_VIOLATION",
      "parent-deleted",
    );
  });

  test("the reply chain is bounded and cycles are refused", async () => {
    const harness = createHarness();
    const { comments } = harness.collaboration;
    const root = await comments.createInternal(responsible, internalInput());
    let currentId = root.comment.id;
    for (let depth = 2; depth <= COMMENT_MAX_DEPTH; depth += 1) {
      const reply = await comments.createInternal(
        responsible,
        internalInput({ bodyText: `Уровень ${depth}`, parentId: currentId }),
      );
      expect(reply.comment.depth).toBe(depth);
      currentId = reply.comment.id;
    }
    await expectError(
      () =>
        comments.createInternal(
          responsible,
          internalInput({ parentId: currentId }),
        ),
      "COLLABORATION_POLICY_VIOLATION",
      "reply-depth",
    );

    // A corrupted cyclic chain must not be accepted.
    const template = root.comment as InternalComment;
    await harness.store.run(async (transaction) => {
      await transaction.comments.insert(
        Object.freeze({
          ...template,
          id: "cycle-a",
          parentId: "cycle-b",
          depth: 2,
        }),
      );
      await transaction.comments.insert(
        Object.freeze({
          ...template,
          id: "cycle-b",
          parentId: "cycle-a",
          depth: 2,
        }),
      );
    });
    await expectError(
      () =>
        comments.createInternal(
          responsible,
          internalInput({ parentId: "cycle-a" }),
        ),
      "COLLABORATION_POLICY_VIOLATION",
      "reply-cycle",
    );
  });
});

// ---------------------------------------------------------------------------
// Soft deletion
// ---------------------------------------------------------------------------

describe("M-023 comment soft deletion", () => {
  test("deletion keeps the audit metadata and hides the comment by default", async () => {
    const harness = createHarness();
    const { comments } = harness.collaboration;
    const created = await comments.createClient(clientInitiator, clientInput());
    const deleted = await comments.softDelete(clientInitiator, {
      commentId: created.comment.id,
      expectedVersion: created.comment.version,
    });

    expect(deleted.comment.deletedAt).toBe(NOW_TS);
    expect(deleted.comment.deletedByActorId).toBe("user-client-1");
    expect(deleted.comment.bodyText).toBe(created.comment.bodyText);
    expect(deleted.comment.version).toBe(2n);
    expect(deleted.event).toBeNull();

    const stored = harness.store
      .snapshot()
      .comments.find((comment) => comment.id === created.comment.id);
    expect(stored?.deletedAt).toBe(NOW_TS);

    await expectError(
      () => comments.get(clientInitiator, created.comment.id),
      "COLLABORATION_NOT_FOUND",
    );
    await expectError(
      () => comments.get(responsible, created.comment.id),
      "COLLABORATION_ACCESS_DENIED",
      "comment-deleted",
    );

    const defaultList = await comments.list(admin, { subject: TASK_SUBJECT });
    expect(defaultList.some((comment) => comment.id === created.comment.id)).toBe(
      false,
    );
    const auditList = await comments.list(admin, {
      subject: TASK_SUBJECT,
      includeDeleted: true,
    });
    expect(auditList.some((comment) => comment.id === created.comment.id)).toBe(
      true,
    );
    const audited = await comments.get(admin, created.comment.id, {
      includeDeleted: true,
    });
    expect(audited.deletedByActorId).toBe("user-client-1");
  });

  test("only the author or a full-rights actor may delete, and deletion is not repeatable", async () => {
    const harness = createHarness();
    const { comments } = harness.collaboration;
    const created = await comments.createClient(manager, clientInput());

    await expectError(
      () =>
        comments.softDelete(responsible, {
          commentId: created.comment.id,
          expectedVersion: created.comment.version,
        }),
      "COLLABORATION_POLICY_VIOLATION",
      "comment-author",
    );
    await comments.softDelete(admin, {
      commentId: created.comment.id,
      expectedVersion: created.comment.version,
    });
    const stored = harness.store
      .snapshot()
      .comments.find((comment) => comment.id === created.comment.id);
    await expectError(
      () =>
        comments.softDelete(admin, {
          commentId: created.comment.id,
          expectedVersion: stored?.version ?? 1n,
        }),
      "COLLABORATION_POLICY_VIOLATION",
      "comment-deleted",
    );
  });
});

// ---------------------------------------------------------------------------
// Notification semantics
// ---------------------------------------------------------------------------

describe("M-023 comment notifications", () => {
  test("a new comment emits exactly one event and edits never notify", async () => {
    const harness = createHarness();
    const { comments } = harness.collaboration;
    const created = await comments.createInternal(executor, internalInput());
    const event = created.event;
    expect(event).not.toBeNull();
    expect(event?.kind).toBe("comment.created");
    expect(event?.idempotencyKey).toBe(
      `comment.created:${created.comment.id}`,
    );
    expect(
      event?.audience.map((member) => member.employeeId).sort(),
    ).toEqual(["emp-author", "emp-executor", "emp-responsible"]);
    const executorMember = event?.audience.find(
      (member) => member.employeeId === "emp-executor",
    );
    expect(executorMember?.roles).toEqual(["executor"]);
    expect(executorMember?.notifyOnComments).toBe(false);
    expect(executorMember?.userId).toBe("user-executor");

    let events = harness.store
      .snapshot()
      .events.filter((item) => item.aggregateId === created.comment.id);
    expect(events.length).toBe(1);

    const updated = await comments.update(executor, {
      commentId: created.comment.id,
      bodyText: "Отредактированный комментарий",
      expectedVersion: created.comment.version,
    });
    expect(updated.event).toBeNull();
    expect(updated.comment.commentedAt).toBe(created.comment.commentedAt);
    expect(updated.comment.version).toBe(2n);
    expect(updated.comment.bodyText).toBe("Отредактированный комментарий");

    events = harness.store
      .snapshot()
      .events.filter((item) => item.aggregateId === created.comment.id);
    expect(events.length).toBe(1);
  });

  test("client comments merge roles for one employee and target the initiator", async () => {
    const harness = createHarness();
    const { comments } = harness.collaboration;
    const created = await comments.createClient(
      clientAuthor,
      clientInput({
        subject: Object.freeze({ kind: "rfc" as const, id: "rfc-1" }),
      }),
    );
    const event = created.event;
    expect(event?.audience.map((member) => member.employeeId).sort()).toEqual([
      "emp-client-author",
      "emp-responsible",
    ]);
    const merged = event?.audience.find(
      (member) => member.employeeId === "emp-client-author",
    );
    expect(merged?.roles).toEqual(["initiator", "author"]);
  });

  test("an idempotent source-key upsert does not duplicate the comment or its event", async () => {
    const harness = createHarness();
    const { comments } = harness.collaboration;
    const first = await comments.createClient(
      clientInitiator,
      clientInput({ sourceKey: "client-src-1" }),
    );
    const replay = await comments.createClient(
      clientInitiator,
      clientInput({ sourceKey: "client-src-1", bodyText: "Другой текст" }),
    );

    expect(replay.created).toBe(false);
    expect(replay.comment.id).toBe(first.comment.id);
    expect(replay.comment.bodyText).toBe(first.comment.bodyText);
    expect(replay.event).toBeNull();
    expect(
      harness.store
        .snapshot()
        .comments.filter((comment) => comment.sourceKey === "client-src-1")
        .length,
    ).toBe(1);
    expect(
      harness.store
        .snapshot()
        .events.filter((event) => event.aggregateId === first.comment.id).length,
    ).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// Read receipts and unread counts
// ---------------------------------------------------------------------------

describe("M-023 read receipts", () => {
  test("a receipt is recorded exactly once per actor and replays idempotently", async () => {
    const harness = createHarness();
    const { comments, receipts } = harness.collaboration;
    const created = await comments.createClient(clientInitiator, clientInput());

    const first = await receipts.markRead(executor, {
      entityKind: "comment",
      entityId: created.comment.id,
    });
    expect(first.created).toBe(true);
    expect(first.receipt.readerActorId).toBe("user-executor");
    expect(first.receipt.readerKind).toBe("internal");
    expect(first.receipt.readerRole).toBe("executor");
    expect(first.receipt.readAt).toBe(NOW_TS);
    expect(first.receipt.sourceKey).toBe(
      `comment:${created.comment.id}:user-executor`,
    );

    const replay = await receipts.markRead(executor, {
      entityKind: "comment",
      entityId: created.comment.id,
    });
    expect(replay.created).toBe(false);
    expect(replay.receipt.id).toBe(first.receipt.id);
    expect(
      harness.store
        .snapshot()
        .receipts.filter(
          (receipt) =>
            receipt.entityId === created.comment.id &&
            receipt.readerActorId === "user-executor",
        ).length,
    ).toBe(1);
  });

  test("the legacy role read slots are stamped once and internal/client receipts stay distinct", async () => {
    const harness = createHarness();
    const { comments, receipts } = harness.collaboration;
    // Written by an internal employee in the client stream: no client read yet.
    const created = await comments.createClient(manager, clientInput());
    const asClient = created.comment as ClientComment;
    expect(asClient.clientReadAt).toBeNull();

    const internal = await receipts.markRead(executor, {
      entityKind: "comment",
      entityId: created.comment.id,
    });
    expect(internal.receipt.readerKind).toBe("internal");
    expect(internal.receipt.readerRole).toBe("executor");
    const client = await receipts.markRead(clientInitiator, {
      entityKind: "comment",
      entityId: created.comment.id,
    });
    expect(client.created).toBe(true);
    expect(client.receipt.readerKind).toBe("client");
    expect(client.receipt.readerRole).toBe("initiator");

    const responsibleReceipt = await receipts.markRead(responsible, {
      entityKind: "comment",
      entityId: created.comment.id,
    });
    expect(responsibleReceipt.receipt.readerRole).toBe("responsible");
    const refreshed = (await comments.get(responsible, created.comment.id)) as
      | ClientComment
      | InternalComment;
    expect(refreshed.responsibleReadAt).toBe(NOW_TS);
    expect((refreshed as ClientComment).clientReadAt).toBe(NOW_TS);

    const all = await receipts.listForEntity(admin, {
      entityKind: "comment",
      entityId: created.comment.id,
    });
    expect(all.some((receipt) => receipt.readerKind === "internal")).toBe(true);
    expect(all.some((receipt) => receipt.readerKind === "client")).toBe(true);

    const clientView = await receipts.listForEntity(clientInitiator, {
      entityKind: "comment",
      entityId: created.comment.id,
    });
    expect(
      clientView.every(
        (receipt) => receipt.readerActorId === "user-client-1",
      ),
    ).toBe(true);
  });

  test("an internal comment stamps the executor read slot exactly once", async () => {
    const harness = createHarness();
    const { comments, receipts } = harness.collaboration;
    const created = await comments.createInternal(responsible, internalInput());
    const asInternal = created.comment as InternalComment;
    expect(asInternal.executorReadAt).toBeNull();

    await receipts.markRead(executor, {
      entityKind: "comment",
      entityId: created.comment.id,
    });
    const firstRead = (await comments.get(
      executor,
      created.comment.id,
    )) as InternalComment;
    expect(firstRead.executorReadAt).toBe(NOW_TS);
    const versionAfterFirstRead = firstRead.version;

    // The author already holds a receipt, so a second mark is a pure replay.
    const replay = await receipts.markRead(executor, {
      entityKind: "comment",
      entityId: created.comment.id,
    });
    expect(replay.created).toBe(false);
    const secondRead = (await comments.get(
      executor,
      created.comment.id,
    )) as InternalComment;
    expect(secondRead.version).toBe(versionAfterFirstRead);
  });

  test("notes and reminders also record exactly-once receipts", async () => {
    const harness = createHarness();
    const { notes, reminders, receipts } = harness.collaboration;
    const note = await notes.create(author, {
      subject: Object.freeze({ kind: "client", id: "cp-1" }),
      text: "Заметка для чтения",
    });
    const noteReceipt = await receipts.markRead(author, {
      entityKind: "note",
      entityId: note.note.id,
    });
    expect(noteReceipt.created).toBe(true);
    const reminder = await reminders.schedule(author, {
      eventAt: FIXED_NOW,
      dueAt: "2026-11-28T10:00:00.000Z",
      description: "Напоминание для чтения",
      mode: "ВУказанноеВремя",
    });
    const reminderReceipt = await receipts.markRead(author, {
      entityKind: "reminder",
      entityId: reminder.reminder.id,
    });
    expect(reminderReceipt.created).toBe(true);
    expect(
      (await receipts.markRead(author, {
        entityKind: "note",
        entityId: note.note.id,
      })).created,
    ).toBe(false);
  });

  test("unread counts derive from the visible stream minus the actor receipts", async () => {
    const harness = createHarness();
    const { comments, receipts } = harness.collaboration;
    await comments.createClient(manager, clientInput({ bodyText: "Первый" }));
    harness.advance(1000);
    await comments.createClient(manager, clientInput({ bodyText: "Второй" }));
    harness.advance(1000);
    await comments.createInternal(responsible, internalInput({ bodyText: "Третий" }));

    expect(
      await receipts.unreadCount(clientInitiator, { subject: TASK_SUBJECT }),
    ).toBe(2);
    expect(
      await receipts.unreadCount(responsible, { subject: TASK_SUBJECT }),
    ).toBe(2);
    expect(
      await receipts.unreadCount(manager, { subject: TASK_SUBJECT }),
    ).toBe(1);

    const clientList = await comments.list(clientInitiator, {
      subject: TASK_SUBJECT,
    });
    const firstComment = clientList[0];
    expect(firstComment).toBeDefined();
    await receipts.markRead(clientInitiator, {
      entityKind: "comment",
      entityId: firstComment?.id ?? "",
    });
    expect(
      await receipts.unreadCount(clientInitiator, { subject: TASK_SUBJECT }),
    ).toBe(1);
    expect(
      await receipts.unreadCount(responsible, { subject: TASK_SUBJECT }),
    ).toBe(2);
  });
});

// ---------------------------------------------------------------------------
// Notes
// ---------------------------------------------------------------------------

describe("M-023 notes", () => {
  test("a note keeps its owner, subject, colour and derived presentation", async () => {
    const harness = createHarness();
    const { notes } = harness.collaboration;
    const created = await notes.create(author, {
      subject: Object.freeze({ kind: "client", id: "cp-1" }),
      subjectPresentation: "ООО Клиент",
      text: "Первая строка заметки\nВторая строка",
      richTextRef: "storage://notes/rich-1",
      color: "Желтый",
      onDesktop: true,
    });

    expect(created.created).toBe(true);
    expect(created.note.ownerUserId).toBe("user-author");
    expect(created.note.ownerEmployeeId).toBe("emp-author");
    expect(created.note.tenantId).toBe(TENANT);
    expect(created.note.presentation).toBe("Первая строка заметки");
    expect(created.note.color).toBe("Желтый");
    expect(created.note.onDesktop).toBe(true);
    expect(created.note.subjectPresentation).toBe("ООО Клиент");
    expect(created.note.changedAt).toBe(NOW_TS);
  });

  test("notes are isolated per owner and tenant without an existence leak", async () => {
    const harness = createHarness();
    const { notes } = harness.collaboration;
    const created = await notes.create(author, { text: "Личная заметка" });

    await expectError(
      () => notes.get(manager, created.note.id),
      "COLLABORATION_NOT_FOUND",
    );
    await expectError(
      () =>
        notes.update(manager, {
          noteId: created.note.id,
          text: "Чужая правка",
          expectedVersion: created.note.version,
        }),
      "COLLABORATION_NOT_FOUND",
    );
    await expectError(
      () =>
        notes.softDelete(manager, {
          noteId: created.note.id,
          expectedVersion: created.note.version,
        }),
      "COLLABORATION_NOT_FOUND",
    );
    await expectError(
      () => notes.get(tenantTwoUser, created.note.id),
      "COLLABORATION_NOT_FOUND",
    );
    expect(await notes.list(manager)).toEqual([]);
    await expect(notes.list(author)).resolves.toHaveLength(1);
  });

  test("folders group notes of one owner and stay owner-scoped", async () => {
    const harness = createHarness();
    const { notes } = harness.collaboration;
    const folder = await notes.create(author, { isFolder: true });
    const child = await notes.create(author, {
      parentId: folder.note.id,
      text: "Заметка в папке",
    });

    expect(folder.note.isFolder).toBe(true);
    expect(folder.note.presentation).toBe("");
    expect(child.note.parentId).toBe(folder.note.id);
    await expectError(
      () =>
        notes.softDelete(author, {
          noteId: folder.note.id,
          expectedVersion: folder.note.version,
        }),
      "COLLABORATION_POLICY_VIOLATION",
      "note-folder-children",
    );
    await expectError(
      () =>
        notes.create(manager, {
          parentId: folder.note.id,
          text: "Чужая папка",
        }),
      "COLLABORATION_NOT_FOUND",
    );
  });

  test("notes support idempotent upserts, the empty-note fallback and the colour vocabulary", async () => {
    const harness = createHarness();
    const { notes } = harness.collaboration;
    const first = await notes.create(author, {
      text: "Исходный текст",
      sourceKey: "note-src-1",
    });
    const replay = await notes.create(author, {
      text: "Другой текст",
      sourceKey: "note-src-1",
    });
    expect(replay.created).toBe(false);
    expect(replay.note.id).toBe(first.note.id);
    expect(replay.note.text).toBe("Исходный текст");

    const empty = await notes.create(author, { text: "" });
    expect(empty.note.presentation).toBe("<Пустая заметка>");

    await expectError(
      () =>
        notes.create(author, {
          text: "Цвет",
          color: "Бирюзовый" as unknown as "Желтый",
        }),
      "COLLABORATION_INVALID_INPUT",
    );
  });

  test("clients cannot own notes and note updates are versioned", async () => {
    const harness = createHarness();
    const { notes } = harness.collaboration;
    await expectError(
      () => notes.create(clientInitiator, { text: "Клиентская заметка" }),
      "COLLABORATION_POLICY_VIOLATION",
      "note-owner",
    );
    const created = await notes.create(author, { text: "Версия" });
    const updated = await notes.update(author, {
      noteId: created.note.id,
      text: "Обновлено",
      color: "Зеленый",
      expectedVersion: created.note.version,
    });
    expect(updated.note.version).toBe(2n);
    expect(updated.note.color).toBe("Зеленый");
    await expectError(
      () =>
        notes.update(author, {
          noteId: created.note.id,
          text: "Устаревшая правка",
          expectedVersion: 1n,
        }),
      "COLLABORATION_VERSION_CONFLICT",
    );
  });
});

// ---------------------------------------------------------------------------
// Reminders
// ---------------------------------------------------------------------------

describe("M-023 reminders", () => {
  test("a reminder stores the canonical UTC due instant, audience and pending status", async () => {
    const harness = createHarness();
    const { reminders } = harness.collaboration;
    const created = await reminders.schedule(author, {
      eventAt: FIXED_NOW,
      dueAt: "2026-11-28T10:00:00.000Z",
      description: "Позвонить клиенту",
      mode: "ВУказанноеВремя",
      subject: Object.freeze({ kind: "task", id: "task-1" }),
      subjectPresentation: "Задача 1",
      sourceKey: "reminder-src-1",
    });

    expect(created.created).toBe(true);
    expect(created.reminder.status).toBe("pending");
    expect(created.reminder.dueAt).toBe(DUE_TS);
    expect(created.reminder.eventAt).toBe(NOW_TS);
    expect(created.reminder.audience).toEqual({
      userId: "user-author",
      kind: "owner",
    });
    expect(created.reminder.ownerUserId).toBe("user-author");
    expect(created.event).toBeNull();

    const replay = await reminders.schedule(author, {
      eventAt: FIXED_NOW,
      dueAt: "2026-11-28T10:00:00.000Z",
      description: "Другой текст",
      mode: "ВУказанноеВремя",
      sourceKey: "reminder-src-1",
    });
    expect(replay.created).toBe(false);
    expect(replay.reminder.id).toBe(created.reminder.id);

    expect(
      await reminders.due(author, { dueBefore: "2026-11-28T09:59:59.999Z" }),
    ).toHaveLength(0);
    expect(
      await reminders.due(author, { dueBefore: "2026-11-28T10:00:00.000Z" }),
    ).toHaveLength(1);
  });

  test("sending is idempotent and never duplicates the delivery event", async () => {
    const harness = createHarness();
    const { reminders } = harness.collaboration;
    const created = await reminders.schedule(author, {
      eventAt: FIXED_NOW,
      dueAt: "2026-11-28T10:00:00.000Z",
      description: "Отправить один раз",
      mode: "ВУказанноеВремя",
    });
    const sent = await reminders.markSent(author, {
      reminderId: created.reminder.id,
      expectedVersion: created.reminder.version,
    });
    expect(sent.reminder.status).toBe("sent");
    expect(sent.reminder.sentAt).toBe(NOW_TS);
    expect(sent.event?.kind).toBe("reminder.sent");
    expect(sent.event?.idempotencyKey).toBe(
      `reminder.sent:${created.reminder.id}`,
    );

    const replay = await reminders.markSent(author, {
      reminderId: created.reminder.id,
      expectedVersion: created.reminder.version,
    });
    expect(replay.created).toBe(false);
    expect(replay.event).toBeNull();
    expect(
      harness.store
        .snapshot()
        .events.filter((event) => event.kind === "reminder.sent").length,
    ).toBe(1);
    expect(
      await reminders.due(author, { dueBefore: "2026-11-28T23:59:59.999Z" }),
    ).toHaveLength(0);

    await expectError(
      () =>
        reminders.cancel(author, {
          reminderId: created.reminder.id,
          expectedVersion: sent.reminder.version,
        }),
      "COLLABORATION_INVALID_TRANSITION",
      "sent-reminder",
    );
  });

  test("cancellation is idempotent and a cancelled reminder cannot be sent", async () => {
    const harness = createHarness();
    const { reminders } = harness.collaboration;
    const created = await reminders.schedule(author, {
      eventAt: FIXED_NOW,
      dueAt: "2026-11-28T10:00:00.000Z",
      description: "Отменить",
      mode: "ВУказанноеВремя",
    });
    const cancelled = await reminders.cancel(author, {
      reminderId: created.reminder.id,
      expectedVersion: created.reminder.version,
    });
    expect(cancelled.reminder.status).toBe("cancelled");
    expect(cancelled.reminder.cancelledAt).toBe(NOW_TS);
    expect(cancelled.reminder.cancelledByActorId).toBe("user-author");

    const replay = await reminders.cancel(author, {
      reminderId: created.reminder.id,
      expectedVersion: created.reminder.version,
    });
    expect(replay.created).toBe(false);
    expect(replay.reminder.version).toBe(cancelled.reminder.version);
    await expectError(
      () =>
        reminders.markSent(author, {
          reminderId: created.reminder.id,
          expectedVersion: cancelled.reminder.version,
        }),
      "COLLABORATION_INVALID_TRANSITION",
      "cancelled-reminder",
    );
  });

  test("reminders are owner-isolated and an operator may deliver on behalf", async () => {
    const harness = createHarness();
    const { reminders } = harness.collaboration;
    const created = await reminders.schedule(author, {
      eventAt: FIXED_NOW,
      dueAt: "2026-11-28T10:00:00.000Z",
      description: "Доставка оператором",
      mode: "ВУказанноеВремя",
    });
    await expectError(
      () => reminders.get(manager, created.reminder.id),
      "COLLABORATION_NOT_FOUND",
    );
    await expectError(
      () => reminders.get(tenantTwoUser, created.reminder.id),
      "COLLABORATION_NOT_FOUND",
    );
    const sentByOperator = await reminders.markSent(admin, {
      reminderId: created.reminder.id,
      expectedVersion: created.reminder.version,
    });
    expect(sentByOperator.reminder.status).toBe("sent");
  });

  test("the reminder mode vocabulary and required fields are enforced", async () => {
    const harness = createHarness();
    const { reminders } = harness.collaboration;
    await expectError(
      () =>
        reminders.schedule(author, {
          eventAt: FIXED_NOW,
          description: "Без срока",
          mode: "ВУказанноеВремя",
        }),
      "COLLABORATION_INVALID_INPUT",
    );
    await expectError(
      () =>
        reminders.schedule(author, {
          eventAt: FIXED_NOW,
          description: "Периодическое без расписания",
          mode: "Периодически",
        }),
      "COLLABORATION_INVALID_INPUT",
    );
    await expectError(
      () =>
        reminders.schedule(author, {
          eventAt: FIXED_NOW,
          description: "Относительно предмета без реквизита",
          mode: "ОтносительноВремениПредмета",
          subject: Object.freeze({ kind: "task", id: "task-1" }),
        }),
      "COLLABORATION_INVALID_INPUT",
    );
    const periodic = await reminders.schedule(author, {
      eventAt: FIXED_NOW,
      description: "Периодическое",
      mode: "Периодически",
      scheduleRef: "storage://schedules/1",
    });
    expect(periodic.reminder.mode).toBe("Периодически");
    expect(periodic.reminder.scheduleRef).toBe("storage://schedules/1");
  });
});

// ---------------------------------------------------------------------------
// Authority, permissions and input hygiene
// ---------------------------------------------------------------------------

describe("M-023 authority and input hygiene", () => {
  test("only the canonical thirteen-permission vocabulary is accepted", async () => {
    const harness = createHarness();
    const { comments } = harness.collaboration;

    expect(COLLABORATION_PERMISSIONS).toEqual(IDENTITY_PERMISSIONS);
    expect(COLLABORATION_PERMISSIONS.length).toBe(13);

    const adHoc = {
      ...author,
      permissions: ["comment:manage"],
    } as CollaborationActor;
    await expectError(
      () => comments.list(adHoc, { subject: TASK_SUBJECT }),
      "COLLABORATION_POLICY_VIOLATION",
      "permission",
    );

    const badScope = {
      ...manager,
      projectAssignments: [{ projectId: "project-1", scopes: ["owner"] }],
    } as unknown as CollaborationActor;
    await expectError(
      () => comments.list(badScope, { subject: TASK_SUBJECT }),
      "COLLABORATION_POLICY_VIOLATION",
      "scope",
    );

    const allPermissions = {
      ...manager,
      permissions: [...COLLABORATION_PERMISSIONS],
    } as CollaborationActor;
    await expect(
      comments.list(allPermissions, { subject: TASK_SUBJECT }),
    ).resolves.toBeDefined();
  });

  test("a client cannot write the internal stream and needs task:comment", async () => {
    const harness = createHarness();
    const { comments } = harness.collaboration;
    await expectError(
      () => comments.createInternal(clientInitiator, internalInput()),
      "COLLABORATION_POLICY_VIOLATION",
      "internal-stream",
    );
    const readOnlyClient = {
      ...clientInitiator,
      roles: ["client_viewer"],
    } as CollaborationActor;
    await expectError(
      () => comments.createClient(readOnlyClient, clientInput()),
      "COLLABORATION_POLICY_VIOLATION",
      "task-comment",
    );
  });

  test("rich text and images stay opaque references and bodies are required", async () => {
    const harness = createHarness();
    const { comments } = harness.collaboration;
    await expectError(
      () =>
        comments.createInternal(
          executor,
          internalInput({ richTextRef: "data:text/html;base64,AAAA" }),
        ),
      "COLLABORATION_INVALID_INPUT",
    );
    await expectError(
      () =>
        comments.createInternal(
          executor,
          internalInput({
            images: [
              {
                name: "inline",
                imageRef: "storage://image;base64,AAAA",
              },
            ],
          }),
        ),
      "COLLABORATION_INVALID_INPUT",
    );
    await expectError(
      () =>
        comments.createInternal(executor, internalInput({ bodyText: "   " })),
      "COLLABORATION_INVALID_INPUT",
    );
    // The client catalog has no image tabular section.
    await expectError(
      () =>
        comments.createClient(clientInitiator, {
          ...clientInput(),
          images: [{ name: "image001", imageRef: "storage://images/1" }],
        } as unknown as CreateClientCommentInput),
      "COLLABORATION_INVALID_INPUT",
    );
  });

  test("mutations are versioned and failed writes roll back atomically", async () => {
    const harness = createHarness();
    const { comments } = harness.collaboration;
    const created = await comments.createInternal(responsible, internalInput());

    const conflict = await expectError(
      () =>
        comments.update(responsible, {
          commentId: created.comment.id,
          bodyText: "Конфликт версий",
          expectedVersion: 99n,
        }),
      "COLLABORATION_VERSION_CONFLICT",
    );
    expect(conflict.expectedVersion).toBe(99n);
    expect(conflict.actualVersion).toBe(1n);

    const before = harness.store.snapshot().comments.length;
    await expectError(
      () =>
        comments.createInternal(
          responsible,
          internalInput({ parentId: "missing-parent" }),
        ),
      "COLLABORATION_INVALID_INPUT",
    );
    expect(harness.store.snapshot().comments.length).toBe(before);
    expect(
      harness.messages.some((message) =>
        message.startsWith(COLLABORATION_LOG_MARKERS.rollback),
      ),
    ).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Markers and log hygiene
// ---------------------------------------------------------------------------

describe("M-023 markers and log hygiene", () => {
  test("emits the declared markers and never logs bodies, names, ids or references", async () => {
    const harness = createHarness();
    const { comments, receipts } = harness.collaboration;
    const secretBody =
      "Секретный текст комментария клиента Иванова Ивана Петровича";
    const secretPhone = "+7 900 000-00-00";
    const created = await comments.createClient(
      clientInitiator,
      clientInput({
        bodyText: `${secretBody} ${secretPhone}`,
        richTextRef: "storage://rich/secret-1",
      }),
    );
    await receipts.markRead(executor, {
      entityKind: "comment",
      entityId: created.comment.id,
    });
    await comments.update(clientInitiator, {
      commentId: created.comment.id,
      bodyText: "Изменённый секретный текст",
      expectedVersion: created.comment.version,
    });

    const messages = harness.messages;
    expect(
      messages.some((message) =>
        message.startsWith(COLLABORATION_LOG_MARKERS.validateVisibility),
      ),
    ).toBe(true);
    expect(
      messages.some((message) =>
        message.startsWith(COLLABORATION_LOG_MARKERS.markRead),
      ),
    ).toBe(true);
    expect(
      messages.some((message) =>
        message.startsWith(COLLABORATION_LOG_MARKERS.parityNotes),
      ),
    ).toBe(true);
    expect(messages.every((message) => message.startsWith("[Collaboration]["))).toBe(
      true,
    );
    for (const message of messages) {
      expect(message).not.toContain(secretBody);
      expect(message).not.toContain(secretPhone);
      expect(message).not.toContain("Клиент Инициатор");
      expect(message).not.toContain("Изменённый секретный текст");
      expect(message).not.toContain("task-1");
      expect(message).not.toContain("user-client-1");
      expect(message).not.toContain(created.comment.id);
      expect(message).not.toContain("storage://");
    }
    expect(COLLABORATION_PARITY_NOTES.length).toBeGreaterThan(0);
  });
});

