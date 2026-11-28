import { describe, expect, test } from "bun:test";
import type { Clock } from "../../../data/src/foundation/index";
import { IDENTITY_PERMISSIONS } from "../identity/index";
import {
  createEnumCatalog,
  createStatusDictionaryService,
} from "../reference-data/index";
import {
  PROJECTS_LOG_MARKERS,
  PROJECTS_PERMISSIONS,
  PROJECT_STATUSES,
  PROJECT_STATUS_NAMES,
  PROJECT_TEAM_ROLES,
  ProjectManagementError,
  TASK_PLACEMENT_STATUS,
  createInMemoryClientEmployeeReferencePort,
  createInMemoryContractReferencePort,
  createInMemoryCounterpartyReferencePort,
  createInMemoryEmployeeReferencePort,
  createInMemoryOrganizationReferencePort,
  createInMemoryProjectsStore,
  createInMemorySystemReferencePort,
  createProjectManagement,
  createProjectTransitionPolicy,
  type CreateProjectInput,
  type ProjectManagementErrorCode,
  type ProjectView,
  type ProjectsActor,
  type ProjectsTransactionManager,
  type SystemTeamReference,
  type UpsertProjectInput,
} from "./index";

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const FIXED_NOW = "2026-11-28T09:00:00.000Z";

const EMPLOYEE_IDS = Object.freeze([
  "emp-manager",
  "emp-system-manager",
  "emp-programmer",
  "emp-analyst",
  "emp-curator",
  "emp-executor",
  "emp-author",
  "emp-fin-controller",
]);

const CLIENT_EMPLOYEE_IDS = Object.freeze(["client-emp-1"]);

const DEFAULT_SYSTEMS: readonly SystemTeamReference[] = Object.freeze([
  Object.freeze({
    systemId: "system-1",
    managerEmployeeId: "emp-system-manager",
    programmerEmployeeId: "emp-programmer",
    analystEmployeeId: "emp-analyst",
    curatorEmployeeId: "emp-curator",
    initiatorEmployeeId: "client-emp-1",
  }),
]);

function createClock(start = FIXED_NOW, stepMs = 1000): Clock {
  let current = new Date(start).getTime() - stepMs;
  return Object.freeze({
    now: (): Date => {
      current += stepMs;
      return new Date(current);
    },
  });
}

interface Harness {
  readonly store: ReturnType<typeof createInMemoryProjectsStore>;
  readonly management: ReturnType<typeof createProjectManagement>;
  readonly projects: ReturnType<typeof createProjectManagement>["projects"];
  readonly history: ReturnType<typeof createProjectManagement>["history"];
  readonly timeline: ReturnType<typeof createProjectManagement>["timeline"];
  readonly transitions: ReturnType<typeof createProjectManagement>["transitions"];
  readonly messages: readonly string[];
  readonly clock: Clock;
}

function createHarness(
  options: {
    readonly now?: string;
    readonly stepMs?: number;
    readonly systems?: readonly SystemTeamReference[];
    readonly transactions?: ProjectsTransactionManager;
  } = {},
): Harness {
  const messages: string[] = [];
  const logger = {
    info: (message: string): void => {
      messages.push(message);
    },
  };
  const store = createInMemoryProjectsStore({ logger });
  const clock = createClock(options.now ?? FIXED_NOW, options.stepMs ?? 1000);
  let idCounter = 0;
  const management = createProjectManagement({
    transactions: options.transactions ?? store,
    clock,
    logger,
    idGenerator: () => `id-${++idCounter}`,
    counterparties: createInMemoryCounterpartyReferencePort([
      "cp-1",
      "cp-2",
    ]),
    employees: createInMemoryEmployeeReferencePort(EMPLOYEE_IDS),
    clientEmployees:
      createInMemoryClientEmployeeReferencePort(CLIENT_EMPLOYEE_IDS),
    contracts: createInMemoryContractReferencePort(["contract-1"]),
    organizations: createInMemoryOrganizationReferencePort(["org-1"]),
    systems: createInMemorySystemReferencePort(
      options.systems ?? DEFAULT_SYSTEMS,
    ),
  });
  return {
    store,
    management,
    projects: management.projects,
    history: management.history,
    timeline: management.timeline,
    transitions: management.transitions,
    messages,
    clock,
  };
}

const admin: ProjectsActor = Object.freeze({
  id: "user-admin",
  kind: "internal",
  employerId: "tenant-1",
  roles: Object.freeze(["administrator"]),
  permissions: Object.freeze([]),
});

const manager: ProjectsActor = Object.freeze({
  id: "user-manager",
  kind: "internal",
  employerId: "tenant-1",
  roles: Object.freeze(["manager"]),
  permissions: Object.freeze([]),
});

const viewer: ProjectsActor = Object.freeze({
  id: "user-viewer",
  kind: "internal",
  employerId: "tenant-1",
  roles: Object.freeze(["viewer"]),
  permissions: Object.freeze([]),
});

const auditor: ProjectsActor = Object.freeze({
  id: "user-auditor",
  kind: "internal",
  employerId: "tenant-1",
  roles: Object.freeze(["auditor"]),
  permissions: Object.freeze([]),
});

const noAuthority: ProjectsActor = Object.freeze({
  id: "user-nobody",
  kind: "internal",
  employerId: "tenant-1",
  roles: Object.freeze([]),
  permissions: Object.freeze([]),
});

const clientOne: ProjectsActor = Object.freeze({
  id: "client-user-1",
  kind: "client",
  employerId: "cp-1",
  roles: Object.freeze(["client_manager"]),
  permissions: Object.freeze([]),
});

const clientTwo: ProjectsActor = Object.freeze({
  id: "client-user-2",
  kind: "client",
  employerId: "cp-2",
  roles: Object.freeze(["client_manager"]),
  permissions: Object.freeze([]),
});

function scopedResponsible(projectId: string): ProjectsActor {
  return Object.freeze({
    id: "user-responsible",
    kind: "internal",
    employerId: "tenant-1",
    roles: Object.freeze(["responsible"]),
    permissions: Object.freeze([]),
    projectAssignments: Object.freeze([
      Object.freeze({
        projectId,
        scopes: Object.freeze(["responsible" as const]),
      }),
    ]),
  });
}

function baseInput(
  overrides: Partial<CreateProjectInput> = {},
): CreateProjectInput {
  return {
    clientId: "cp-1",
    name: "Проект Альфа",
    description: "Описание проекта",
    requiredDate: "2026-12-31",
    responsibleEmployeeId: "emp-manager",
    ...overrides,
  };
}

function upsertInput(
  sourceCode: string,
  overrides: Partial<CreateProjectInput> = {},
): UpsertProjectInput {
  return { ...baseInput(overrides), sourceCode };
}

async function expectError(
  operation: () => Promise<unknown>,
  code: ProjectManagementErrorCode,
): Promise<ProjectManagementError> {
  try {
    await operation();
  } catch (error) {
    expect(error).toBeInstanceOf(ProjectManagementError);
    const typed = error as ProjectManagementError;
    expect(typed.code).toBe(code);
    return typed;
  }
  throw new Error(`Expected ${code}.`);
}

async function createProject(
  harness: Harness,
  actor: ProjectsActor = admin,
  overrides: Partial<CreateProjectInput> = {},
): Promise<ProjectView> {
  const result = await harness.projects.createProject(actor, baseInput(overrides));
  return result.project;
}

// ---------------------------------------------------------------------------
// Enumerations (must come exactly from M-014 canonical reference data)
// ---------------------------------------------------------------------------

describe("M-020 canonical project statuses", () => {
  test("mirrors exactly the seven Enum.СтатусыПроекта values from M-014 in order", () => {
    const catalog = createEnumCatalog();
    const canonical = catalog.valuesOf("СтатусыПроекта");
    expect(PROJECT_STATUSES.length).toBe(7);
    expect(canonical.map((value) => value.name)).toEqual([
      ...PROJECT_STATUS_NAMES,
    ]);
    expect(PROJECT_STATUSES.map((status) => status.label)).toEqual(
      canonical.map((value) => value.label),
    );
    expect(PROJECT_STATUSES.map((status) => status.sourceUuid)).toEqual(
      canonical.map((value) => value.sourceUuid),
    );
    expect(PROJECT_STATUSES.map((status) => status.ordinal)).toEqual([
      1, 2, 3, 4, 5, 6, 7,
    ]);
    expect(PROJECT_STATUS_NAMES).toEqual([
      "Новый",
      "Презентация",
      "ВРаботе",
      "ЖдемОплату",
      "Сдан",
      "Закрыт",
      "Расторгнут",
    ]);
    const dictionary = createStatusDictionaryService(catalog);
    expect(dictionary.listStatuses("project").map((value) => value.name)).toEqual(
      [...PROJECT_STATUS_NAMES],
    );
  });

  test("defines the five dump team roles and the canonical 13-permission vocabulary", () => {
    expect(PROJECT_TEAM_ROLES).toEqual([
      "manager",
      "programmer",
      "analyst",
      "curator",
      "initiator",
    ]);
    expect([...PROJECTS_PERMISSIONS]).toEqual([...IDENTITY_PERMISSIONS]);
    expect(PROJECTS_PERMISSIONS.length).toBe(13);
    expect(TASK_PLACEMENT_STATUS).toBe("ПостановкаЗадачи");
  });
});

// ---------------------------------------------------------------------------
// Lifecycle
// ---------------------------------------------------------------------------

describe("M-020 project lifecycle", () => {
  test("walks the approved open statuses and appends one history snapshot per write", async () => {
    const harness = createHarness();
    const created = await harness.projects.createProject(admin, baseInput());
    expect(created.project.status).toBe("Новый");
    expect(created.project.statusDate).toBe("2026-11-28");
    expect(created.project.version).toBe(1n);
    expect(created.history).not.toBeNull();
    expect(created.history?.revision).toBe(1);
    expect(created.history?.operation).toBe("create");
    expect(created.history?.beforeStatus).toBeNull();
    expect(created.history?.afterStatus).toBe("Новый");
    expect(created.history?.actorId).toBe("user-admin");

    let version = created.project.version;
    let projectId = created.project.id;
    const path: readonly ProjectView["status"][] = [
      "Презентация",
      "ВРаботе",
      "ЖдемОплату",
      "Сдан",
      "Расторгнут",
    ];
    for (const [index, status] of path.entries()) {
      const result = await harness.projects.changeStatus(admin, {
        projectId,
        expectedVersion: version,
        status: status as ProjectView["status"],
      });
      expect(result.project.status).toBe(status);
      expect(result.history?.revision).toBe(index + 2);
      const previous: ProjectView["status"] | undefined =
        index === 0 ? "Новый" : path[index - 1];
      expect(result.history?.beforeStatus).toBe(previous);
      expect(result.history?.afterStatus).toBe(status);
      version = result.project.version;
      projectId = result.project.id;
    }
    expect(harness.store.snapshot().history.length).toBe(6);
  });

  test("rejects illegal transitions and reports the typed policy reason", async () => {
    const harness = createHarness();
    const project = await createProject(harness, admin, {
      sourceCode: "000000001",
    });

    const closedDirect = await expectError(
      () =>
        harness.projects.changeStatus(admin, {
          projectId: project.id,
          expectedVersion: project.version,
          status: "Закрыт",
        }),
      "PROJECTMANAGEMENT_POLICY_VIOLATION",
    );
    expect(closedDirect.cause).toBe("CLOSED_REQUIRES_POSTING");

    await expectError(
      () =>
        harness.projects.changeStatus(admin, {
          projectId: project.id,
          expectedVersion: project.version,
          status: "Отменен" as ProjectView["status"],
        }),
      "PROJECTMANAGEMENT_INVALID_INPUT",
    );

    const reopenOpen = await expectError(
      () =>
        harness.projects.reopenProject(admin, {
          projectId: project.id,
          expectedVersion: project.version,
        }),
      "PROJECTMANAGEMENT_POLICY_VIOLATION",
    );
    expect(reopenOpen.cause).toBe("REOPEN_REQUIRES_CLOSED");

    const closed = await harness.projects.closeProject(admin, {
      projectId: project.id,
      expectedVersion: project.version,
    });
    expect(closed.project.status).toBe("Закрыт");
    expect(closed.project.posted).toBe(true);

    const lockedStatus = await expectError(
      () =>
        harness.projects.changeStatus(admin, {
          projectId: project.id,
          expectedVersion: closed.project.version,
          status: "ВРаботе",
        }),
      "PROJECTMANAGEMENT_POLICY_VIOLATION",
    );
    expect(lockedStatus.cause).toBe("POSTED_PROJECT_LOCKED");

    const lockedUpdate = await expectError(
      () =>
        harness.projects.updateProject(admin, {
          projectId: project.id,
          expectedVersion: closed.project.version,
          name: "Другое имя",
        }),
      "PROJECTMANAGEMENT_POLICY_VIOLATION",
    );
    expect(lockedUpdate.cause).toBe("project-posted");

    await expectError(
      () =>
        harness.projects.softDeleteProject(admin, {
          projectId: project.id,
          expectedVersion: closed.project.version,
        }),
      "PROJECTMANAGEMENT_POLICY_VIOLATION",
    );
    await expectError(
      () =>
        harness.projects.approveFinancials(admin, {
          projectId: project.id,
          expectedVersion: closed.project.version,
          approved: true,
        }),
      "PROJECTMANAGEMENT_POLICY_VIOLATION",
    );

    await harness.projects.reopenProject(admin, {
      projectId: project.id,
      expectedVersion: closed.project.version,
    });
    await harness.projects.softDeleteProject(admin, {
      projectId: project.id,
      expectedVersion: closed.project.version + 1n,
    });
    const deletedTransition = await expectError(
      () =>
        harness.projects.changeStatus(admin, {
          projectId: project.id,
          expectedVersion: closed.project.version + 2n,
          status: "Презентация",
        }),
      "PROJECTMANAGEMENT_POLICY_VIOLATION",
    );
    expect(deletedTransition.cause).toBe("project-deleted");
  });

  test("preserves posted-as-closed semantics and returns to ВРаботе on unposting", async () => {
    const harness = createHarness();
    const project = await createProject(harness, admin, {
      sourceCode: "000000002",
      signingDate: "2026-11-20",
    });
    const closed = await harness.projects.closeProject(admin, {
      projectId: project.id,
      expectedVersion: project.version,
    });
    expect(closed.project.status).toBe("Закрыт");
    expect(closed.project.posted).toBe(true);
    expect(closed.history?.operation).toBe("close");

    const repost = await harness.projects.closeProject(admin, {
      projectId: project.id,
      expectedVersion: closed.project.version,
    });
    expect(repost.project.status).toBe("Закрыт");
    expect(repost.project.version).toBe(closed.project.version);
    expect(repost.history).toBeNull();

    const reopened = await harness.projects.reopenProject(admin, {
      projectId: project.id,
      expectedVersion: closed.project.version,
    });
    expect(reopened.project.status).toBe("ВРаботе");
    expect(reopened.project.posted).toBe(false);
    // BSL ОбработкаУдаленияПроведения changes only Статус, so ДатаСтатуса stays.
    expect(reopened.project.statusDate).toBe(closed.project.statusDate);
    expect(reopened.history?.operation).toBe("reopen");

    const entries = await harness.history.list(admin, project.id);
    expect(entries.map((entry) => entry.operation)).toEqual([
      "create",
      "close",
      "reopen",
    ]);
    expect(entries.length).toBe(3);
  });

  test("allows posting a расторгнут project because the dump forces Закрыт on posting", async () => {
    const harness = createHarness();
    const project = await createProject(harness, admin, {
      sourceCode: "000000003",
    });
    const terminated = await harness.projects.changeStatus(admin, {
      projectId: project.id,
      expectedVersion: project.version,
      status: "Расторгнут",
    });
    const closed = await harness.projects.closeProject(admin, {
      projectId: project.id,
      expectedVersion: terminated.project.version,
    });
    expect(closed.project.status).toBe("Закрыт");
    expect(closed.project.posted).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// History
// ---------------------------------------------------------------------------

describe("M-020 immutable history", () => {
  test("records a frozen revision per write with before/after status, actor, timestamp and version", async () => {
    const harness = createHarness();
    // Only the canonical administrator role grants project:create (M-003 mirror).
    const created = await harness.projects.createProject(
      admin,
      baseInput({ name: "Первый" }),
    );
    const updated = await harness.projects.updateProject(manager, {
      projectId: created.project.id,
      expectedVersion: created.project.version,
      name: "Второй",
    });
    const closed = await harness.projects.closeProject(manager, {
      projectId: created.project.id,
      expectedVersion: updated.project.version,
    });

    const entries = await harness.history.list(admin, created.project.id);
    expect(entries.length).toBe(3);
    expect(entries.map((entry) => entry.revision)).toEqual([1, 2, 3]);
    expect(entries.map((entry) => entry.version)).toEqual([1n, 2n, 3n]);
    expect(entries[0]?.beforeStatus).toBeNull();
    expect(entries[0]?.afterStatus).toBe("Новый");
    expect(entries[1]?.beforeStatus).toBe("Новый");
    expect(entries[1]?.afterStatus).toBe("Новый");
    expect(entries[2]?.beforeStatus).toBe("Новый");
    expect(entries[2]?.afterStatus).toBe("Закрыт");
    expect(entries[0]?.snapshot.name).toBe("Первый");
    expect(entries[1]?.snapshot.name).toBe("Второй");
    expect(entries[0]!.occurredAt < entries[1]!.occurredAt).toBe(true);
    expect(entries[1]!.occurredAt < entries[2]!.occurredAt).toBe(true);
    for (const entry of entries) {
      expect(Object.isFrozen(entry)).toBe(true);
      expect(Object.isFrozen(entry.snapshot)).toBe(true);
      expect(Object.isFrozen(entry.snapshot.executorEmployeeIds)).toBe(true);
    }
    expect(closed.history?.operation).toBe("close");
  });

  test("keeps the internal history register closed to client actors", async () => {
    const harness = createHarness();
    const project = await createProject(harness);
    const denied = await expectError(
      () => harness.history.list(clientOne, project.id),
      "PROJECTMANAGEMENT_POLICY_VIOLATION",
    );
    expect(denied.cause).toBe("history-internal");
  });

  test("does not mutate earlier revisions when later writes commit", async () => {
    const harness = createHarness();
    const created = await createProject(harness);
    const before = await harness.history.list(admin, created.id);
    const firstRevision = before[0];
    expect(firstRevision).toBeDefined();
    await harness.projects.updateProject(admin, {
      projectId: created.id,
      expectedVersion: created.version,
      description: "Новое описание",
    });
    const after = await harness.history.list(admin, created.id);
    expect(after[0]).toEqual(firstRevision);
    expect(after.length).toBe(2);
  });
});

// ---------------------------------------------------------------------------
// Financial approval / task gate
// ---------------------------------------------------------------------------

describe("M-020 financial approval gate", () => {
  test("blocks task work outside the placement status until the project is approved", async () => {
    const harness = createHarness();
    const project = await createProject(harness);
    expect(project.financialApproval?.approved).toBe(false);
    expect(project.financialApproval?.approvedAt).toBeNull();

    const blocked = await harness.projects.checkTaskWorkEligibility(admin, {
      projectId: project.id,
      taskStatus: "ВРаботе",
    });
    expect(blocked).toEqual({
      projectId: project.id,
      allowed: false,
      reason: "FINANCIAL_APPROVAL_REQUIRED",
      financialApproved: false,
      taskStatus: "ВРаботе",
      placementStatus: TASK_PLACEMENT_STATUS,
    });

    const placement = await harness.projects.checkTaskWorkEligibility(admin, {
      projectId: project.id,
      taskStatus: TASK_PLACEMENT_STATUS,
    });
    expect(placement.allowed).toBe(true);
    expect(placement.reason).toBe("PLACEMENT_STATUS_EXEMPT");

    const approved = await harness.projects.approveFinancials(admin, {
      projectId: project.id,
      expectedVersion: project.version,
      approved: true,
      finControllerEmployeeId: "emp-fin-controller",
    });
    expect(approved.project.financialApproval?.approved).toBe(true);
    expect(approved.project.financialApproval?.approvedAt).not.toBeNull();
    expect(approved.project.financialApproval?.finControllerEmployeeId).toBe(
      "emp-fin-controller",
    );
    expect(approved.history?.operation).toBe("financial-approval");

    const allowed = await harness.projects.checkTaskWorkEligibility(admin, {
      projectId: project.id,
      taskStatus: "ВРаботе",
    });
    expect(allowed.allowed).toBe(true);
    expect(allowed.reason).toBe("FINANCIAL_APPROVAL_GRANTED");

    const idempotent = await harness.projects.approveFinancials(admin, {
      projectId: project.id,
      expectedVersion: approved.project.version,
      approved: true,
    });
    expect(idempotent.history).toBeNull();
    expect(idempotent.project.version).toBe(approved.project.version);
  });

  test("requires the full-rights administrator role for financial approval", async () => {
    const harness = createHarness();
    const project = await createProject(harness);
    const denied = await expectError(
      () =>
        harness.projects.approveFinancials(manager, {
          projectId: project.id,
          expectedVersion: project.version,
          approved: true,
        }),
      "PROJECTMANAGEMENT_POLICY_VIOLATION",
    );
    expect(denied.cause).toBe("administrator");
  });
});

// ---------------------------------------------------------------------------
// Projection, client isolation and role visibility
// ---------------------------------------------------------------------------

describe("M-020 visibility", () => {
  test("clients see only their own counterparty projects with financial, budget and team data redacted", async () => {
    const harness = createHarness();
    const own = await createProject(harness, admin, {
      name: "Клиентский проект",
      comment: "Внутренний комментарий",
      agreedHours: "10.00",
      systemIds: ["system-1"],
      executorEmployeeIds: ["emp-executor"],
      approvedByFinControl: true,
      isInternal: false,
    });
    const foreign = await createProject(harness, admin, {
      clientId: "cp-2",
      name: "Чужой проект",
    });
    const internal = await createProject(harness, admin, {
      name: "Внутренний проект",
      isInternal: true,
    });

    const view = await harness.projects.getProject(clientOne, own.id);
    expect(view.name).toBe("Клиентский проект");
    expect(view.budget).toBeUndefined();
    expect(view.financialApproval).toBeUndefined();
    expect(view.team).toBeUndefined();
    expect(view.isInternal).toBeUndefined();
    expect(view.responsibleEmployeeId).toBeUndefined();
    expect(view.comment).toBeUndefined();
    expect(view.executorEmployeeIds).toBeUndefined();
    expect(view.systemIds).toBeUndefined();
    expect(view.redactedFields).toEqual(
      expect.arrayContaining([
        "budget",
        "financialApproval",
        "team",
        "responsibleEmployeeId",
        "comment",
        "executorEmployeeIds",
        "systemIds",
      ]),
    );

    await expectError(
      () => harness.projects.getProject(clientTwo, own.id),
      "PROJECTMANAGEMENT_NOT_FOUND",
    );
    await expectError(
      () => harness.projects.getProject(clientOne, internal.id),
      "PROJECTMANAGEMENT_NOT_FOUND",
    );

    const listed = await harness.projects.listProjects(clientOne);
    expect(listed.map((project) => project.id)).toEqual([own.id]);
    expect(foreign.id).not.toBe(own.id);
  });

  test("client actors cannot mutate projects", async () => {
    const harness = createHarness();
    const project = await createProject(harness);
    const denied = await expectError(
      () =>
        harness.projects.updateProject(clientOne, {
          projectId: project.id,
          expectedVersion: project.version,
          name: "Клиентское изменение",
        }),
      "PROJECTMANAGEMENT_POLICY_VIOLATION",
    );
    expect(denied.cause).toBe("project-write");
    await expectError(
      () => harness.projects.createProject(clientOne, baseInput()),
      "PROJECTMANAGEMENT_POLICY_VIOLATION",
    );
  });

  test("internal visibility follows canonical role/permission authority", async () => {
    const harness = createHarness();
    const project = await createProject(harness, admin, {
      agreedHours: "12.50",
    });

    const viewerView = await harness.projects.getProject(viewer, project.id);
    expect(viewerView.budget).toBeUndefined();
    expect(viewerView.financialApproval).toBeUndefined();
    expect(viewerView.team).toBeUndefined();
    expect(viewerView.responsibleEmployeeId).toBe("emp-manager");
    expect(viewerView.redactedFields).toContain("budget");

    const auditorView = await harness.projects.getProject(auditor, project.id);
    expect(auditorView.budget).toEqual({
      agreedHours: "12.50",
      prepaidHours: "0.00",
      controlEnabled: true,
    });
    expect(auditorView.financialApproval?.approved).toBe(false);
    expect(auditorView.team?.managerEmployeeId).toBe("emp-manager");

    const managerView = await harness.projects.getProject(manager, project.id);
    expect(managerView.budget?.agreedHours).toBe("12.50");

    const responsible = scopedResponsible(project.id);
    const scopedList = await harness.projects.listProjects(responsible);
    expect(scopedList.map((entry) => entry.id)).toEqual([project.id]);
    const scopedView = await harness.projects.getProject(responsible, project.id);
    expect(scopedView.budget).toBeUndefined();

    expect(await harness.projects.listProjects(noAuthority)).toEqual([]);
    const denied = await expectError(
      () => harness.projects.getProject(noAuthority, project.id),
      "PROJECTMANAGEMENT_POLICY_VIOLATION",
    );
    expect(denied.cause).toBe("project-read");
  });

  test("derives the dump team roles from the project and its linked systems", async () => {
    const harness = createHarness();
    const project = await createProject(harness, admin, {
      systemIds: ["system-1"],
      initiatorClientEmployeeId: "client-emp-1",
      executorEmployeeIds: ["emp-executor"],
    });
    const view = await harness.projects.getProject(admin, project.id);
    const team = view.team;
    expect(team).toBeDefined();
    expect(team?.managerEmployeeId).toBe("emp-manager");
    expect(team?.executorEmployeeIds).toEqual(["emp-executor"]);
    const pairs = (team?.assignments ?? []).map(
      (assignment) => `${assignment.role}:${assignment.employeeId}`,
    );
    expect(pairs).toEqual(
      expect.arrayContaining([
        "manager:emp-manager",
        "manager:emp-system-manager",
        "programmer:emp-programmer",
        "analyst:emp-analyst",
        "curator:emp-curator",
        "initiator:client-emp-1",
      ]),
    );
    expect(
      (team?.assignments ?? []).filter(
        (assignment) => assignment.role === "initiator",
      ).length,
    ).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// Authority vocabulary
// ---------------------------------------------------------------------------

describe("M-020 canonical permissions", () => {
  test("rejects ad-hoc permissions and role-less actors", async () => {
    const harness = createHarness();
    const adHoc: ProjectsActor = Object.freeze({
      id: "user-adhoc",
      kind: "internal",
      employerId: "tenant-1",
      roles: Object.freeze(["manager"]),
      permissions: Object.freeze(["project:close"]),
    });
    const denied = await expectError(
      () => harness.projects.createProject(adHoc, baseInput()),
      "PROJECTMANAGEMENT_POLICY_VIOLATION",
    );
    expect(denied.field).toBe("actor.permissions");
    expect(denied.cause).toBe("permission");

    const wrongScope: ProjectsActor = Object.freeze({
      id: "user-scope",
      kind: "internal",
      employerId: "tenant-1",
      roles: Object.freeze(["manager"]),
      permissions: Object.freeze([]),
      projectAssignments: Object.freeze([
        Object.freeze({
          projectId: "p-1",
          scopes: Object.freeze(["owner" as never]),
        }),
      ]),
    });
    await expectError(
      () => harness.projects.listProjects(wrongScope),
      "PROJECTMANAGEMENT_POLICY_VIOLATION",
    );

    await expectError(
      () => harness.projects.createProject(noAuthority, baseInput()),
      "PROJECTMANAGEMENT_POLICY_VIOLATION",
    );
  });

  test("enforces the dump full-rights field authority", async () => {
    const harness = createHarness();
    const project = await createProject(harness, admin, {
      sourceCode: "000000004",
    });

    const budgetDenied = await expectError(
      () =>
        harness.projects.updateProject(manager, {
          projectId: project.id,
          expectedVersion: project.version,
          budgetControlEnabled: false,
        }),
      "PROJECTMANAGEMENT_POLICY_VIOLATION",
    );
    expect(budgetDenied.cause).toBe("administrator");

    await expectError(
      () =>
        harness.projects.updateProject(manager, {
          projectId: project.id,
          expectedVersion: project.version,
          contractId: "contract-1",
        }),
      "PROJECTMANAGEMENT_POLICY_VIOLATION",
    );

    const contractWithoutApproval = await expectError(
      () =>
        harness.projects.updateProject(admin, {
          projectId: project.id,
          expectedVersion: project.version,
          contractId: "contract-1",
        }),
      "PROJECTMANAGEMENT_POLICY_VIOLATION",
    );
    expect(contractWithoutApproval.cause).toBe("financial-approval");

    await expectError(
      () =>
        harness.projects.createProject(manager, baseInput({ sourceCode: "000000005" })),
      "PROJECTMANAGEMENT_POLICY_VIOLATION",
    );
    await expectError(
      () =>
        harness.projects.createProject(
          manager,
          baseInput({ approvedByFinControl: true }),
        ),
      "PROJECTMANAGEMENT_POLICY_VIOLATION",
    );
    await expectError(
      () =>
        harness.projects.createProject(manager, baseInput({ isInternal: true })),
      "PROJECTMANAGEMENT_POLICY_VIOLATION",
    );

    const approved = await harness.projects.approveFinancials(admin, {
      projectId: project.id,
      expectedVersion: project.version,
      approved: true,
    });
    const linked = await harness.projects.updateProject(admin, {
      projectId: project.id,
      expectedVersion: approved.project.version,
      contractId: "contract-1",
    });
    expect(linked.project.contractId).toBe("contract-1");
    expect(linked.history?.operation).toBe("update");
  });
});

// ---------------------------------------------------------------------------
// Optimistic versioning and idempotency
// ---------------------------------------------------------------------------

describe("M-020 versioning and idempotency", () => {
  test("rejects a stale optimistic version", async () => {
    const harness = createHarness();
    const project = await createProject(harness);
    const updated = await harness.projects.updateProject(admin, {
      projectId: project.id,
      expectedVersion: project.version,
      name: "Обновлено",
    });
    expect(updated.project.version).toBe(project.version + 1n);

    const conflict = await expectError(
      () =>
        harness.projects.updateProject(admin, {
          projectId: project.id,
          expectedVersion: project.version,
          name: "Устаревшая запись",
        }),
      "PROJECTMANAGEMENT_VERSION_CONFLICT",
    );
    expect(conflict.field).toBe("expectedVersion");

    await expectError(
      () =>
        harness.projects.changeStatus(admin, {
          projectId: project.id,
          expectedVersion: project.version,
          status: "Презентация",
        }),
      "PROJECTMANAGEMENT_VERSION_CONFLICT",
    );

    const snapshot = harness.store.snapshot();
    expect(snapshot.projects.length).toBe(1);
    expect(snapshot.projects[0]?.version).toBe(2n);
    expect(snapshot.history.length).toBe(2);
  });

  test("upserts idempotently by source key and never duplicates business effects", async () => {
    const harness = createHarness();
    const payload = upsertInput("000000010", { name: "Импорт" });
    const first = await harness.projects.upsertProject(admin, payload);
    expect(first.created).toBe(true);
    expect(first.changed).toBe(true);
    expect(first.project.version).toBe(1n);
    expect(first.history?.revision).toBe(1);

    const second = await harness.projects.upsertProject(admin, payload);
    expect(second.created).toBe(false);
    expect(second.changed).toBe(false);
    expect(second.history).toBeNull();
    expect(second.project.id).toBe(first.project.id);
    expect(second.project.version).toBe(1n);
    expect(harness.store.snapshot().history.length).toBe(1);

    const third = await harness.projects.upsertProject(
      admin,
      upsertInput("000000010", { name: "Импорт обновлён" }),
    );
    expect(third.created).toBe(false);
    expect(third.changed).toBe(true);
    expect(third.project.version).toBe(2n);
    expect(third.history?.revision).toBe(2);
    expect(third.project.name).toBe("Импорт обновлён");

    await expectError(
      () =>
        harness.projects.createProject(
          admin,
          baseInput({ sourceCode: "000000010" }),
        ),
      "PROJECTMANAGEMENT_DUPLICATE_SOURCE",
    );
    await expectError(
      () =>
        harness.projects.upsertProject(
          admin,
          { ...baseInput() } as unknown as UpsertProjectInput,
        ),
      "PROJECTMANAGEMENT_INVALID_INPUT",
    );
    const statusMove = await expectError(
      () =>
        harness.projects.upsertProject(
          admin,
          upsertInput("000000010", { status: "Презентация" }),
        ),
      "PROJECTMANAGEMENT_INVALID_INPUT",
    );
    expect(statusMove.field).toBe("status");
  });
});

  test("treats a repeated upsert of a closed project as an idempotent no-op", async () => {
    const harness = createHarness();
    const payload = upsertInput("000000011", { name: "Закрытый импорт" });
    const created = await harness.projects.upsertProject(admin, payload);
    const closed = await harness.projects.closeProject(admin, {
      projectId: created.project.id,
      expectedVersion: created.project.version,
    });
    const again = await harness.projects.upsertProject(admin, {
      ...payload,
      status: "Закрыт",
      posted: true,
    });
    expect(again.created).toBe(false);
    expect(again.changed).toBe(false);
    expect(again.history).toBeNull();
    expect(again.project.status).toBe("Закрыт");
    expect(again.project.version).toBe(closed.project.version);
  });

  test("keeps a repeated approved upsert idempotent without duplicating the approval instant", async () => {
    const harness = createHarness();
    const payload = upsertInput("000000012", { approvedByFinControl: true });
    const first = await harness.projects.upsertProject(admin, payload);
    expect(first.project.financialApproval?.approved).toBe(true);
    const approvalInstant = first.project.financialApproval?.approvedAt;
    expect(approvalInstant).not.toBeNull();
    const second = await harness.projects.upsertProject(admin, payload);
    expect(second.changed).toBe(false);
    expect(second.history).toBeNull();
    expect(second.project.financialApproval?.approvedAt).toBe(approvalInstant);
  });

// ---------------------------------------------------------------------------
// Budget decimals
// ---------------------------------------------------------------------------

describe("M-020 exact decimal budget", () => {
  test("keeps exact dump-decimal hours and rejects malformed values", async () => {
    const harness = createHarness();
    const project = await createProject(harness, admin, {
      agreedHours: "12.5",
      prepaidHours: "-3.25",
    });
    expect(project.budget?.agreedHours).toBe("12.50");
    expect(project.budget?.prepaidHours).toBe("-3.25");

    const updated = await harness.projects.updateProject(admin, {
      projectId: project.id,
      expectedVersion: project.version,
      agreedHours: "0.1",
    });
    expect(updated.project.budget?.agreedHours).toBe("0.10");
    expect(updated.project.budget?.prepaidHours).toBe("-3.25");

    await expectError(
      () =>
        harness.projects.createProject(admin, baseInput({ agreedHours: "1.234" })),
      "PROJECTMANAGEMENT_INVALID_INPUT",
    );
    await expectError(
      () =>
        harness.projects.createProject(
          admin,
          baseInput({ agreedHours: 12 as unknown as string }),
        ),
      "PROJECTMANAGEMENT_INVALID_INPUT",
    );
    await expectError(
      () =>
        harness.projects.createProject(
          admin,
          baseInput({ agreedHours: "100000000.00" }),
        ),
      "PROJECTMANAGEMENT_INVALID_INPUT",
    );
    await expectError(
      () =>
        harness.projects.createProject(admin, baseInput({ prepaidHours: "abc" })),
      "PROJECTMANAGEMENT_INVALID_INPUT",
    );
  });
});

// ---------------------------------------------------------------------------
// References, transactions and validation
// ---------------------------------------------------------------------------

describe("M-020 references and transactions", () => {
  test("validates opaque counterparty, employee, client-employee, contract and system references", async () => {
    const harness = createHarness();
    const cases: readonly [Partial<CreateProjectInput>, string][] = [
      [{ clientId: "cp-missing" }, "clientId"],
      [{ responsibleEmployeeId: "emp-missing" }, "employeeId"],
      [{ initiatorClientEmployeeId: "ce-missing" }, "initiatorClientEmployeeId"],
      [
        { contractId: "contract-missing", approvedByFinControl: true },
        "contractId",
      ],
      [{ systemIds: ["system-missing"] }, "systemIds"],
    ];
    for (const [overrides, field] of cases) {
      const error = await expectError(
        () => harness.projects.createProject(admin, baseInput(overrides)),
        "PROJECTMANAGEMENT_UNKNOWN_REFERENCE",
      );
      expect(error.field).toBe(field);
    }
    expect(harness.store.snapshot().projects.length).toBe(0);
    expect(harness.store.snapshot().history.length).toBe(0);
  });

  test("rolls the whole transaction back when a write fails after staging", async () => {
    const harness = createHarness();
    await harness.projects.createProject(admin, baseInput({ sourceCode: "000000020" }));
    const project = (
      await harness.projects.listProjects(admin)
    )[0] as ProjectView;
    await expectError(
      () =>
        harness.projects.updateProject(admin, {
          projectId: project.id,
          expectedVersion: project.version,
          systemIds: ["system-missing"],
        }),
      "PROJECTMANAGEMENT_UNKNOWN_REFERENCE",
    );
    const snapshot = harness.store.snapshot();
    expect(snapshot.projects.length).toBe(1);
    expect(snapshot.projects[0]?.version).toBe(1n);
    expect(snapshot.history.length).toBe(1);
  });

  test("wraps an unexpected unit-of-work failure as a typed transaction error", async () => {
    const failing: ProjectsTransactionManager = Object.freeze({
      run: async () => {
        throw new Error("connection reset");
      },
    });
    const harness = createHarness({ transactions: failing });
    const error = await expectError(
      () => harness.projects.createProject(admin, baseInput()),
      "PROJECTMANAGEMENT_TRANSACTION_FAILED",
    );
    expect(error.field).toBeUndefined();
  });

  test("rejects malformed input records", async () => {
    const harness = createHarness();
    await expectError(
      () => harness.projects.createProject(admin, baseInput({ name: "" })),
      "PROJECTMANAGEMENT_INVALID_INPUT",
    );
    await expectError(
      () =>
        harness.projects.createProject(
          admin,
          baseInput({ name: "x".repeat(151) }),
        ),
      "PROJECTMANAGEMENT_INVALID_INPUT",
    );
    await expectError(
      () =>
        harness.projects.createProject(
          admin,
          baseInput({ requiredDate: "2026-02-30" }),
        ),
      "PROJECTMANAGEMENT_INVALID_INPUT",
    );
    await expectError(
      () =>
        harness.projects.createProject(
          admin,
          baseInput({ status: "Отменен" as ProjectView["status"] }),
        ),
      "PROJECTMANAGEMENT_INVALID_INPUT",
    );
    await expectError(
      () =>
        harness.projects.createProject(admin, baseInput({ posted: true })),
      "PROJECTMANAGEMENT_INVALID_INPUT",
    );
    await expectError(
      () =>
        harness.projects.createProject(
          admin,
          baseInput({ status: "Закрыт" }),
        ),
      "PROJECTMANAGEMENT_INVALID_INPUT",
    );
    await expectError(
      () =>
        harness.projects.updateProject(admin, {
          projectId: "missing",
          expectedVersion: 0n,
        }),
      "PROJECTMANAGEMENT_INVALID_INPUT",
    );
    const inherited = Object.create({ clientId: "cp-1" }) as CreateProjectInput;
    await expectError(
      () => harness.projects.createProject(admin, inherited),
      "PROJECTMANAGEMENT_INVALID_INPUT",
    );
  });

  test("creates and reopens an already posted (imported) project", async () => {
    const harness = createHarness();
    const created = await harness.projects.createProject(
      admin,
      baseInput({
        status: "Закрыт",
        posted: true,
        sourceCode: "000000030",
        signingDate: "2026-10-01",
      }),
    );
    expect(created.project.status).toBe("Закрыт");
    expect(created.project.posted).toBe(true);
    const reopened = await harness.projects.reopenProject(admin, {
      projectId: created.project.id,
      expectedVersion: created.project.version,
    });
    expect(reopened.project.status).toBe("ВРаботе");
    expect(reopened.project.posted).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Soft deletion
// ---------------------------------------------------------------------------

describe("M-020 soft deletion", () => {
  test("marks the project deleted, hides it from lists and keeps history readable", async () => {
    const harness = createHarness();
    const project = await createProject(harness, admin, {
      sourceCode: "000000040",
    });
    const deleted = await harness.projects.softDeleteProject(admin, {
      projectId: project.id,
      expectedVersion: project.version,
    });
    expect(deleted.project.isDeleted).toBe(true);
    expect(deleted.project.deletedAt).not.toBeNull();
    expect(deleted.history?.operation).toBe("soft-delete");

    const list = await harness.projects.listProjects(admin);
    expect(list).toEqual([]);
    const withDeleted = await harness.projects.listProjects(admin, {
      includeDeleted: true,
    });
    expect(withDeleted.map((entry) => entry.id)).toEqual([project.id]);

    const entries = await harness.history.list(admin, project.id);
    expect(entries.length).toBe(2);

    await expectError(
      () => harness.projects.getProject(clientOne, project.id),
      "PROJECTMANAGEMENT_NOT_FOUND",
    );
  });
});

// ---------------------------------------------------------------------------
// Timeline
// ---------------------------------------------------------------------------

describe("M-020 timeline projection", () => {
  test("produces Gantt intervals from status history and the dump dates", async () => {
    const harness = createHarness();
    const created = await harness.projects.createProject(admin, baseInput());
    const presented = await harness.projects.changeStatus(admin, {
      projectId: created.project.id,
      expectedVersion: created.project.version,
      status: "Презентация",
    });
    const working = await harness.projects.changeStatus(admin, {
      projectId: created.project.id,
      expectedVersion: presented.project.version,
      status: "ВРаботе",
    });
    const timeline = await harness.timeline.getTimeline(auditor, created.project.id);
    expect(timeline.projectId).toBe(created.project.id);
    expect(timeline.status).toBe("ВРаботе");
    expect(timeline.requiredDate).toBe("2026-12-31");
    expect(timeline.posted).toBe(false);
    expect(timeline.intervals.length).toBe(3);
    expect(timeline.intervals[0]?.status).toBe("Новый");
    expect(timeline.intervals[1]?.status).toBe("Презентация");
    expect(timeline.intervals[2]?.status).toBe("ВРаботе");
    expect(timeline.intervals[0]?.to).toBe(timeline.intervals[1]?.from);
    expect(timeline.intervals[1]?.to).toBe(timeline.intervals[2]?.from);
    expect(timeline.intervals[2]?.to).toBeNull();
    expect(working.project.status).toBe("ВРаботе");

    const clientTimeline = await harness.timeline.getTimeline(
      clientOne,
      created.project.id,
    );
    expect(clientTimeline.intervals.length).toBe(3);
  });
});

// ---------------------------------------------------------------------------
// Transition policy (pure)
// ---------------------------------------------------------------------------

describe("M-020 transition policy", () => {
  test("evaluates and asserts lifecycle decisions with the declared marker", () => {
    const messages: string[] = [];
    const policy = createProjectTransitionPolicy({
      info: (message: string): void => {
        messages.push(message);
      },
    });
    const allowed = policy.evaluate({
      current: { status: "ВРаботе", posted: false, isDeleted: false },
      operation: "status",
      targetStatus: "Сдан",
    });
    expect(allowed).toEqual({
      allowed: true,
      code: "STATUS_CHANGE",
      targetStatus: "Сдан",
      posted: false,
      statusDateChanges: true,
      reason: null,
    });

    const denied = policy.evaluate({
      current: { status: "ВРаботе", posted: false, isDeleted: false },
      operation: "status",
      targetStatus: "Закрыт",
    });
    expect(denied.allowed).toBe(false);
    expect(denied.code).toBe("CLOSED_REQUIRES_POSTING");

    try {
      policy.assert({
        current: { status: "ВРаботе", posted: false, isDeleted: false },
        operation: "status",
        targetStatus: "Закрыт",
      });
      throw new Error("expected a policy violation");
    } catch (error) {
      expect(error).toBeInstanceOf(ProjectManagementError);
      const typed = error as ProjectManagementError;
      expect(typed.code).toBe("PROJECTMANAGEMENT_POLICY_VIOLATION");
      expect(typed.cause).toBe("CLOSED_REQUIRES_POSTING");
    }

    expect(messages.length).toBeGreaterThanOrEqual(2);
    expect(
      messages.every((message) => message.startsWith(PROJECTS_LOG_MARKERS.validateTransition)),
    ).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Markers and log hygiene
// ---------------------------------------------------------------------------

describe("M-020 markers and log hygiene", () => {
  test("emits the declared verification markers and never logs payloads or personal data", async () => {
    const harness = createHarness();
    const secretName = "Секретное Название Проекта";
    const secretDescription = "Иванов Иван Иванович, паспорт 1234 567890";
    const secretComment = "+7 900 000-00-00";
    const created = await harness.projects.createProject(
      admin,
      baseInput({
        sourceCode: "000000050",
        name: secretName,
        description: secretDescription,
        comment: secretComment,
        executorEmployeeIds: ["emp-executor"],
      }),
    );
    const project = created.project;
    await harness.projects.approveFinancials(admin, {
      projectId: project.id,
      expectedVersion: project.version,
      approved: true,
    });
    const working = await harness.projects.approveFinancials(admin, {
      projectId: project.id,
      expectedVersion: project.version + 1n,
      approved: true,
    });
    await harness.projects.changeStatus(admin, {
      projectId: project.id,
      expectedVersion: working.project.version,
      status: "ВРаботе",
    });
    await harness.projects.closeProject(admin, {
      projectId: project.id,
      expectedVersion: working.project.version + 1n,
    });

    const messages = harness.messages;
    expect(
      messages.some((message) =>
        message.startsWith(PROJECTS_LOG_MARKERS.validateTransition),
      ),
    ).toBe(true);
    expect(
      messages.some((message) =>
        message.startsWith(PROJECTS_LOG_MARKERS.appendSnapshot),
      ),
    ).toBe(true);
    expect(
      messages.some((message) => message.startsWith(PROJECTS_LOG_MARKERS.commit)),
    ).toBe(true);

    const joined = messages.join("\n");
    expect(joined).not.toContain(secretName);
    expect(joined).not.toContain(secretDescription);
    expect(joined).not.toContain(secretComment);
    expect(joined).not.toContain("Иванов");
    expect(joined).not.toContain("emp-executor");
    expect(joined).not.toContain("cp-1");
    for (const message of messages) {
      expect(message.startsWith("[ProjectManagement]")).toBe(true);
      expect(message).not.toMatch(/\d{3,}/);
    }
  });
});
