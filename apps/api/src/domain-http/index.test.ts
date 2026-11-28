// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Prove the M-065 route contract, adapters, redaction, versioning, idempotency and OpenAPI registration without HTTP or DB.
// SCOPE: In-process Hono app.request() tests and recording-transport adapter conformance tests.
// DEPENDS: The M-065 app factory and the injected fake/in-memory domain services; no database or network.
// LINKS: docs/modules/M-065.xml; docs/verification/V-M-065.xml
// END_MODULE_CONTRACT

// START_MODULE_MAP
// createHarness -> deterministic fake services, auth seam, logger capture and OpenAPI app
// route contract tests -> success DTOs, validation, If-Match, idempotency, policy and redaction
// adapter conformance tests -> exact M-050/M-051/M-052 request construction
// END_MODULE_MAP

// START_CHANGE_SUMMARY
// - Add route contract tests for tasks/projects/RFCs/reports/client portal/admin registration.
// - Prove stale If-Match, missing preconditions, reused idempotency keys and permission denial envelopes.
// - Prove client portal payloads never contain payroll/rate/internal fields and never trust a body employer.
// - Prove the three UI adapters emit the exact expected method/path/query/headers/body.
// END_CHANGE_SUMMARY

import { describe, expect, test } from "bun:test";
import type { IdentityActor } from "@sup/domain/identity";
import { TaskManagementError, type TaskView } from "@sup/domain/tasks";
import { ProjectManagementError } from "@sup/domain/projects";
import type { TimeSheetView } from "@sup/domain/billing";
import type { ProblemView } from "@sup/domain/problems";
import type { RfcView } from "@sup/domain/rfc";
import type { ProjectView } from "@sup/domain/projects";
import type { AdminConsoleApi } from "../admin/index";
import type { DomainServices, DomainHttpActor, DomainHttpAuthPort } from "./contract";
import {
  DomainHttpTransportError,
  toClientPortalApi,
  toEntityApi,
  toWorkbenchApi,
  createDomainRoutes,
  createDomainHttpContext,
  type DomainHttpTransport,
  type DomainHttpTransportRequest,
} from "./index";

const TOKEN = "a".repeat(43);
const CSRF = "b".repeat(43);
const NOW = "2026-01-01T00:00:00.000Z";

function internalActor(overrides: Partial<DomainHttpActor> = {}): DomainHttpActor {
  return {
    id: "user-1",
    kind: "internal",
    employerId: "tenant-a",
    roles: ["manager"],
    permissions: ["task:read", "task:update", "task:create", "project:read", "rfc:read", "rfc:update", "project:update", "payroll:read", "user:manage"],
    projectAssignments: [],
    ...overrides,
  } as DomainHttpActor;
}

function clientActor(overrides: Partial<DomainHttpActor> = {}): DomainHttpActor {
  return {
    id: "client-user-1",
    kind: "client",
    employerId: "client-employer",
    roles: ["client_member"],
    permissions: ["task:read", "project:read", "task:create"],
    projectAssignments: [],
    clientEmployeeId: "client-employee-1",
    ...overrides,
  } as DomainHttpActor;
}

function taskView(overrides: Partial<TaskView> = {}): TaskView {
  return {
    id: "task-1",
    clientId: "tenant-a",
    rfcId: "rfc-1",
    projectId: "project-1",
    systemId: "system-1",
    name: "Fix the thing",
    description: "Description",
    status: "ВРаботе",
    statusDate: NOW,
    priority: "Нормальный",
    type: "Разработка",
    consultationType: null,
    requiredDate: NOW,
    requiredClientDate: NOW,
    clientTimeMinutes: "60",
    finalComment: "Client-visible final comment",
    acceptanceDate: null,
    executionDate: null,
    clientHandoverDate: null,
    cancelDate: null,
    version: 2n,
    isDeleted: false,
    deletedAt: null,
    createdAt: NOW,
    updatedAt: NOW,
    sourceNumber: "000000001",
    plannedExecutorMinutes: "120",
    plannedResponsibleMinutes: "30",
    actualExecutorMinutes: "60",
    actualResponsibleMinutes: "15",
    actualAuthorMinutes: "10",
    internalFinalComment: "INTERNAL-COMMENT-SECRET",
    executorEmployeeId: "employee-1",
    responsibleEmployeeId: "employee-2",
    initiatorId: "client-employee-1",
    authorId: "employee-1",
    redactedFields: [],
    ...overrides,
  } as TaskView;
}

function projectView(overrides: Partial<ProjectView> = {}): ProjectView {
  return {
    id: "project-1",
    clientId: "client-employer",
    name: "Client project",
    description: "Project description",
    status: "ВРаботе",
    statusDate: "2026-01-01",
    posted: false,
    requiredDate: "2026-02-01",
    initialRequiredDate: null,
    signingDate: null,
    nextContactDate: null,
    contractId: "contract-secret",
    contactPersonId: null,
    sourceCode: "42",
    sourceUuid: null,
    version: 1n,
    isDeleted: false,
    deletedAt: null,
    createdAt: NOW,
    updatedAt: NOW,
    redactedFields: [],
    ...overrides,
  } as unknown as ProjectView;
}

function rfcView(overrides: Partial<RfcView> = {}): RfcView {
  return {
    id: "rfc-1",
    clientId: "client-employer",
    projectId: "project-1",
    systemId: "system-1",
    name: "Client RFC",
    description: "RFC description",
    status: "ВРаботе",
    statusDate: "2026-01-01",
    requiredDate: "2026-02-01",
    plannedDate: null,
    typeRfc: "Разработка",
    clientApproved: true,
    agreedHours: "10.00",
    workLines: [],
    version: 1n,
    isDeleted: false,
    deletedAt: null,
    createdAt: NOW,
    updatedAt: NOW,
    redactedFields: [],
    ...overrides,
  } as unknown as RfcView;
}

function problemView(overrides: Partial<ProblemView> = {}): ProblemView {
  return {
    id: "problem-1",
    number: "P-1",
    name: "Client problem",
    description: "Problem description",
    solutionDescription: "Solution description",
    comment: "Client comment",
    status: "Устраняется",
    classId: "class-1",
    systemId: "system-1",
    ownerEmployeeId: "employee-1",
    ownerOrganizationId: null,
    createdAt: NOW,
    clientId: "client-employer",
    redactedFields: [],
    ...overrides,
  } as unknown as ProblemView;
}

function timeSheetView(overrides: Partial<TimeSheetView> = {}): TimeSheetView {
  return {
    id: "luvr-1",
    tenantId: "tenant-a",
    number: "L-1",
    type: "Первичка",
    status: "Оплачен",
    clientId: "client-employer",
    projectId: "project-1",
    authorId: "employee-1",
    responsibleId: "employee-1",
    name: "LUVr",
    account: null,
    incomingOrder: null,
    periodStart: NOW,
    periodEnd: NOW,
    documentDate: NOW,
    approvalDate: null,
    invoiceDate: null,
    paymentDate: null,
    lines: [],
    cloudLines: [],
    totals: {
      rate: "1000.00",
      rateEffectiveDate: null,
      currency: "RUB",
      earned: "900.00",
      invoiced: "1200.00",
      cloudCost: "0.00",
      totalHours: "1.00",
      taskHours: "1.00",
      rfcHours: "0.00",
      nonBillableTaskHours: "0.00",
      nonBillableProjectTaskHours: "0.00",
      nonBillableRfcHours: "0.00",
      taskClientMinutes: 60,
      taskBillingMinutes: 60,
      cloudUserCount: 0,
      billableDayCount: 1,
    },
    posted: true,
    postedAt: NOW,
    sourceCode: null,
    sourceUuid: null,
    version: 2n,
    isDeleted: false,
    deletedAt: null,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  } as unknown as TimeSheetView;
}

interface Harness {
  readonly app: ReturnType<typeof createDomainRoutes>;
  readonly logs: string[];
  readonly state: {
    actor: DomainHttpActor;
    createdTasks: Array<{ actor: unknown; input: Record<string, unknown> }>;
    updatedTasks: Array<{ actor: unknown; input: Record<string, unknown> }>;
    transitionCalls: Array<Record<string, unknown>>;
    denyProjects: boolean;
  };
}

function createHarness(): Harness {
  const logs: string[] = [];
  const state: Harness["state"] = {
    actor: internalActor(),
    createdTasks: [],
    updatedTasks: [],
    transitionCalls: [],
    denyProjects: false,
  };
  const auth: DomainHttpAuthPort = {
    authenticate: async (token) => {
      if (token !== TOKEN) throw new Error("invalid token");
      return state.actor;
    },
    authenticateMutation: async (token, csrf) => {
      if (token !== TOKEN || csrf !== CSRF) throw new Error("invalid session");
      return state.actor;
    },
  };

  const tasks = {
    tasks: {
      listTasks: async () => [taskView()],
      getTask: async (_actor: unknown, id: string) => {
        if (id === "missing") {
          throw new TaskManagementError("TASKMANAGEMENT_NOT_FOUND", "missing");
        }
        return taskView();
      },
      createTask: async (actor: unknown, input: Record<string, unknown>) => {
        state.createdTasks.push({ actor, input });
        return { task: taskView({ id: "task-new", clientId: String(input.clientId) }), history: null, event: null };
      },
      updateTask: async (actor: unknown, input: Record<string, unknown>) => {
        state.updatedTasks.push({ actor, input });
        if (input.expectedVersion !== 2n) {
          throw new TaskManagementError("TASKMANAGEMENT_VERSION_CONFLICT", "stale version");
        }
        return { task: taskView({ version: 3n }), history: null, event: null };
      },
      changeStatus: async (_actor: unknown, input: Record<string, unknown>) => {
        state.transitionCalls.push(input);
        return {
          task: taskView({ status: input.status as never, version: 3n }),
          history: null,
          event: null,
          decision: { allowed: true },
        };
      },
      softDeleteTask: async () => ({ task: taskView(), history: null, event: null }),
      createFromRfc: async () => ({ task: taskView(), history: null, event: null }),
      createFromProject: async () => ({ task: taskView(), history: null, event: null }),
      copyTask: async () => ({ task: taskView(), history: null, event: null }),
      upsertTask: async () => ({ task: taskView(), created: true, changed: true, history: null, event: null }),
    },
    validation: { validate: () => ({ valid: true }), assert: () => ({ valid: true }) },
    statuses: { evaluate: () => ({ allowed: true }), assert: () => ({ allowed: true }), apply: () => ({ allowed: true }) },
    history: { list: async () => [] },
  };

  const projects = {
    projects: {
      listProjects: async () => {
        if (state.denyProjects) {
          throw new ProjectManagementError("PROJECTMANAGEMENT_POLICY_VIOLATION", "denied");
        }
        return [projectView()];
      },
      getProject: async () => projectView(),
      createProject: async () => ({ project: projectView(), history: null }),
      updateProject: async () => ({ project: projectView(), history: null }),
      changeStatus: async () => ({ project: projectView(), history: null }),
      closeProject: async () => ({ project: projectView(), history: null }),
      reopenProject: async () => ({ project: projectView(), history: null }),
      approveFinancials: async () => ({ project: projectView(), history: null }),
      softDeleteProject: async () => ({ project: projectView(), history: null }),
      checkTaskWorkEligibility: async () => ({ eligible: true }),
    },
    transitions: {},
    timeline: { getTimeline: async () => ({}) },
    history: { list: async () => [] },
  };

  const rfcs = {
    rfcs: {
      listRfcs: async () => [rfcView()],
      getRfc: async () => rfcView(),
      createRfc: async () => ({ rfc: rfcView(), history: null }),
      updateRfc: async () => ({ rfc: rfcView({ version: 2n }), history: null }),
      changeStatus: async () => ({ rfc: rfcView(), history: null, decision: { allowed: true } }),
      createRfcFromProject: async () => ({ rfc: rfcView(), history: null }),
      copyRfc: async () => ({ rfc: rfcView(), history: null }),
      upsertRfc: async () => ({ rfc: rfcView(), created: true, changed: true, history: null }),
      softDeleteRfc: async () => ({ rfc: rfcView(), history: null }),
    },
    transitions: {},
    hours: {},
    history: { list: async () => [] },
  };

  const problems = {
    problems: {
      listProblems: async () => [problemView()],
      getProblem: async () => problemView(),
      createProblem: async () => ({ problem: problemView(), history: null }),
      updateProblem: async () => ({ problem: problemView(), history: null }),
      changeStatus: async () => ({ problem: problemView(), history: null }),
      softDeleteProblem: async () => ({ problem: problemView(), history: null }),
      upsertProblem: async () => ({ problem: problemView(), created: true, changed: true, history: null }),
    },
    links: { linkSource: async () => ({ problem: problemView(), history: null }), linkSolution: async () => ({ problem: problemView(), history: null }) },
    classes: {},
    history: { list: async () => [] },
  };

  const releases = {
    releases: {
      list: async () => [],
      get: async () => ({ id: "release-1", status: "ВРаботе", name: "Release", redactedFields: [] }),
      create: async () => ({ release: {}, history: null }),
      update: async () => ({ release: {}, history: null }),
      changeStatus: async () => ({ release: {}, history: null }),
      softDelete: async () => ({ release: {}, history: null }),
      upsert: async () => ({ release: {}, created: true, changed: true, history: null }),
    },
    policy: {},
    history: {},
    assignments: { assignTask: async () => ({}), assignRfc: async () => ({}) },
  };

  const timeTracking = {
    workEntries: { list: async () => [], create: async () => ({ workEntry: {}, history: null, changed: true }), update: async () => ({ workEntry: {}, history: null, changed: true }), softDelete: async () => ({ workEntry: {}, history: null, changed: true }) },
    dailyReports: {},
    workload: {},
    planFact: {},
    clientChange: {},
  };

  const leave = {
    requests: { list: async () => [], create: async () => ({ request: {}, history: null, changed: true }), approve: async () => ({ request: {}, history: null, changed: true }), reject: async () => ({ request: {}, history: null, changed: true }), revoke: async () => ({ request: {}, history: null, changed: true }) },
    balances: { calculate: async () => ({}), check: async () => ({}) },
    sheets: { sheet: async () => ({}), payrollProjection: async () => ({}) },
    notifications: {},
  };

  const billing = {
    timeSheets: {
      listTimeSheets: async () => [timeSheetView()],
      getTimeSheet: async () => timeSheetView(),
      createTimeSheet: async () => timeSheetView(),
      updateTimeSheet: async () => timeSheetView(),
      markPaid: async () => ({}),
      getHistory: async () => [],
      softDeleteTimeSheet: async () => timeSheetView(),
      upsertTimeSheet: async () => timeSheetView(),
    },
    posting: { post: async () => ({}), unpost: async () => ({}), calculateTotals: async () => ({}) },
    rates: {},
    rfcClosure: {},
  };

  const finance = {
    queries: { revenue: async () => ({}), cost: async () => ({}), margin: async () => ({}), employeeDebit: async () => ({}), reconcile: async () => ({}) },
    margin: { calculateMargin: async () => ({}) },
    clientCredit: { clientCredit: async () => ({}) },
    paymentStatus: { listUnpaid: async () => ({}), listPaidForClosure: async () => ({}), byStatus: async () => ({}) },
    resolvePeriod: () => ({}),
  };

  const reporting = {
    catalog: {
      list: () => [],
      get: () => null,
      listForActor: () => [{ id: "r1", title: "Report" }],
      checkCoverage: () => ({ ok: true }),
      stats: () => ({ total: 1 }),
    },
    queries: { execute: async () => ({ status: "ok" }) },
    exports: { describe: async () => ({ format: "csv" }) },
    savedSettings: {},
    resolvePeriod: async () => ({}),
  };

  const admin = {
    users: { listUsers: async () => [] },
    access: {},
    accessReports: { explainAccess: async () => ({ userId: "user-1" }) },
    jobs: { inspectJobs: async () => ({ jobs: [] }), listJobRuns: async () => [] },
    backupRestore: {},
  };

  const services = {
    tasks,
    projects,
    rfcs,
    problems,
    releases,
    timeTracking,
    leave,
    billing,
    finance,
    reporting,
    admin,
  } as unknown as DomainServices;

  const app = createDomainRoutes({
    services,
    auth,
    clientSupport: {
      resolveClientEmployeeId: async () => "client-employee-1",
      listComments: async () => [],
      listSystems: async () => [],
    },
    logger: { info: (message) => logs.push(message) },
  });
  return { app, logs, state };
}

function headers(mutation = false): Record<string, string> {
  return {
    authorization: `Bearer ${TOKEN}`,
    ...(mutation ? { "x-csrf-token": CSRF } : {}),
  };
}

async function json(response: Response): Promise<Record<string, unknown>> {
  return (await response.json()) as Record<string, unknown>;
}

describe("M-065 route contract", () => {
  test("lists workbench task rows with the exact UI shape", async () => {
    const harness = createHarness();
    const response = await harness.app.request("/api/v1/tasks", { headers: headers() });
    expect(response.status).toBe(200);
    const body = await json(response);
    expect(body.total).toBe(1);
    expect(body.page).toBe(1);
    expect(body.pageSize).toBe(20);
    const row = (body.rows as Record<string, unknown>[])[0]!;
    expect(row.id).toBe("task-1");
    expect(row.version).toBe("2");
    expect(row.status).toBe("ВРаботе");
    expect(row.permissions).toEqual({ canTransition: true });
    expect(Array.isArray(row.allowedTransitionStatuses)).toBe(true);
  });

  test("rejects an invalid payload with DOMAINHTTP_INVALID_INPUT", async () => {
    const harness = createHarness();
    const response = await harness.app.request("/api/v1/tasks", {
      method: "POST",
      headers: { ...headers(true), "idempotency-key": "idem-0001", "content-type": "application/json" },
      body: JSON.stringify({ name: "" }),
    });
    expect(response.status).toBe(400);
    const body = await json(response);
    expect((body.error as { code: string }).code).toBe("DOMAINHTTP_INVALID_INPUT");
  });


  test("maps a missing bearer session to DOMAINHTTP_UNAUTHENTICATED", async () => {
    const harness = createHarness();
    const response = await harness.app.request("/api/v1/tasks");
    expect(response.status).toBe(401);
    const body = await json(response);
    expect((body.error as { code: string }).code).toBe("DOMAINHTTP_UNAUTHENTICATED");
    expect(response.headers.get("www-authenticate")).toBe("Bearer");
  });

  test("maps a domain NOT_FOUND to a 404 envelope", async () => {
    const harness = createHarness();
    const response = await harness.app.request("/api/v1/tasks/missing", { headers: headers() });
    expect(response.status).toBe(404);
    const body = await json(response);
    expect((body.error as { code: string }).code).toBe("DOMAINHTTP_NOT_FOUND");
  });

  test("maps a stale If-Match to DOMAINHTTP_VERSION_CONFLICT", async () => {
    const harness = createHarness();
    const response = await harness.app.request("/api/v1/tasks/task-1", {
      method: "PATCH",
      headers: {
        ...headers(true),
        "if-match": "1",
        "idempotency-key": "idem-0002",
        "content-type": "application/json",
      },
      body: JSON.stringify({ name: "Renamed" }),
    });
    expect(response.status).toBe(409);
    const body = await json(response);
    expect((body.error as { code: string }).code).toBe("DOMAINHTTP_VERSION_CONFLICT");
  });

  test("requires If-Match on versioned commands", async () => {
    const harness = createHarness();
    const response = await harness.app.request("/api/v1/tasks/task-1/transition", {
      method: "POST",
      headers: { ...headers(true), "idempotency-key": "idem-0003", "content-type": "application/json" },
      body: JSON.stringify({ toStatus: "Тестирование" }),
    });
    expect(response.status).toBe(400);
    const body = await json(response);
    expect((body.error as { code: string }).code).toBe("DOMAINHTTP_INVALID_INPUT");
  });

  test("replays a successful idempotent mutation exactly once", async () => {
    const harness = createHarness();
    const request = {
      method: "POST",
      headers: { ...headers(true), "idempotency-key": "idem-0004", "content-type": "application/json" },
      body: JSON.stringify({
        clientId: "tenant-a",
        name: "Created",
        description: "Body",
        requiredDate: NOW,
      }),
    };
    const first = await harness.app.request("/api/v1/tasks", request);
    const second = await harness.app.request("/api/v1/tasks", request);
    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(harness.state.createdTasks).toHaveLength(1);
    expect(await json(first)).toEqual(await json(second));
  });

  test("rejects a reused idempotency key with a different body", async () => {
    const harness = createHarness();
    const base = {
      method: "POST",
      headers: { ...headers(true), "idempotency-key": "idem-0005", "content-type": "application/json" },
    };
    await harness.app.request("/api/v1/tasks", {
      ...base,
      body: JSON.stringify({ clientId: "tenant-a", name: "One", description: "Body" }),
    });
    const second = await harness.app.request("/api/v1/tasks", {
      ...base,
      body: JSON.stringify({ clientId: "tenant-a", name: "Two", description: "Body" }),
    });
    expect(second.status).toBe(400);
    const body = await json(second);
    expect((body.error as { code: string }).code).toBe("DOMAINHTTP_INVALID_INPUT");
    expect((body.error as { field: string }).field).toBe("idempotency-key");
  });

  test("maps a domain policy denial to a 403 envelope", async () => {
    const harness = createHarness();
    harness.state.denyProjects = true;
    const response = await harness.app.request("/api/v1/projects", { headers: headers() });
    expect(response.status).toBe(403);
    const body = await json(response);
    expect((body.error as { code: string }).code).toBe("DOMAINHTTP_POLICY_VIOLATION");
    expect(JSON.stringify(body)).not.toContain("PROJECTMANAGEMENT_POLICY_VIOLATION");
  });

  test("logs the required Kanban commit marker", async () => {
    const harness = createHarness();
    const response = await harness.app.request("/api/v1/tasks/task-1/transition", {
      method: "POST",
      headers: {
        ...headers(true),
        "if-match": "2",
        "idempotency-key": "idem-0006",
        "content-type": "application/json",
      },
      body: JSON.stringify({ toStatus: "Тестирование", fromStatus: "ВРаботе", columnId: "testing" }),
    });
    expect(response.status).toBe(200);
    expect(harness.logs).toContain("[DomainHttpApi][TaskRoutes][BLOCK_COMMIT_TRANSITION]");
    expect(harness.state.transitionCalls).toHaveLength(1);
  });

  test("redacts client task and LUVr payloads", async () => {
    const harness = createHarness();
    harness.state.actor = clientActor();
    const tasks = await harness.app.request("/api/v1/client/tasks", { headers: headers() });
    expect(tasks.status).toBe(200);
    const taskText = JSON.stringify(await json(tasks));
    expect(taskText).not.toContain("INTERNAL-COMMENT-SECRET");
    expect(taskText).not.toContain("internalFinalComment");
    expect(taskText).not.toContain("payroll");
    expect(taskText).not.toContain("rate");
    const luvr = await harness.app.request("/api/v1/client/luvr", { headers: headers() });
    expect(luvr.status).toBe(200);
    const luvrText = JSON.stringify(await json(luvr));
    expect(luvrText).toContain("invoicedAmount");
    expect(luvrText).not.toContain("earned");
    expect(luvrText).not.toContain("billed");
    expect(luvrText).not.toContain("rate");
    expect(harness.logs).toContain("[DomainHttpApi][ClientPortalRoutes][BLOCK_SCOPE_CLIENT]");
  });

  test("derives client task scope from the actor, never from the body", async () => {
    const harness = createHarness();
    harness.state.actor = clientActor();
    const response = await harness.app.request("/api/v1/client/tasks", {
      method: "POST",
      headers: { ...headers(true), "idempotency-key": "idem-0007", "content-type": "application/json" },
      body: JSON.stringify({
        employerId: "evil-employer",
        clientEmployeeId: "evil-employee",
        authorId: "evil-author",
        initiatorId: "evil-initiator",
        systemId: null,
        projectId: null,
        name: "Client task",
        description: "Description",
        requiredDate: null,
        sourceLink: null,
      }),
    });
    expect(response.status).toBe(201);
    expect(harness.state.createdTasks).toHaveLength(1);
    expect(harness.state.createdTasks[0]!.input.clientId).toBe("client-employer");
    expect(harness.state.createdTasks[0]!.input.authorId).toBe("client-employee-1");
    expect(JSON.stringify(harness.state.createdTasks[0]!.input, (_key, value) => (typeof value === "bigint" ? value.toString() : value))).not.toContain("evil-");
  });



  test("creates and transitions aggregates with validated DTOs", async () => {
    const harness = createHarness();
    const mutation = (key: string, version?: string) => ({
      method: "POST" as const,
      headers: {
        ...headers(true),
        "idempotency-key": key,
        "content-type": "application/json",
        ...(version === undefined ? {} : { "if-match": version }),
      },
    });
    const taskUpdate = await harness.app.request("/api/v1/tasks/task-1", {
      method: "PATCH",
      headers: { ...headers(true), "idempotency-key": "idem-update", "content-type": "application/json", "if-match": "2" },
      body: JSON.stringify({ name: "Renamed" }),
    });
    expect(taskUpdate.status).toBe(200);
    expect((await json(taskUpdate)).version).toBe("3");

    const project = await harness.app.request("/api/v1/projects", {
      ...mutation("idem-project"),
      body: JSON.stringify({ clientId: "tenant-a", name: "Project", requiredDate: "2026-02-01" }),
    });
    expect(project.status).toBe(201);
    expect((await json(project)).id).toBe("project-1");

    const closed = await harness.app.request("/api/v1/projects/project-1/close", mutation("idem-close", "1"));
    expect(closed.status).toBe(200);
    const reopened = await harness.app.request("/api/v1/projects/project-1/reopen", mutation("idem-reopen", "1"));
    expect(reopened.status).toBe(200);

    const rfc = await harness.app.request("/api/v1/rfcs", {
      ...mutation("idem-rfc"),
      body: JSON.stringify({ clientId: "tenant-a", systemId: "system-1", name: "RFC", description: "Body" }),
    });
    expect(rfc.status).toBe(201);
    expect((await json(rfc)).id).toBe("rfc-1");

    const problem = await harness.app.request("/api/v1/problems", {
      ...mutation("idem-problem"),
      body: JSON.stringify({
        number: "P-1",
        name: "Problem",
        systemId: "system-1",
        ownerEmployeeId: "employee-1",
        clientId: "tenant-a",
        classId: "class-1",
      }),
    });
    expect(problem.status).toBe(201);
    expect((await json(problem)).number).toBe("P-1");

    const release = await harness.app.request("/api/v1/releases", {
      ...mutation("idem-release"),
      body: JSON.stringify({
        name: "Release",
        clientId: "tenant-a",
        systemId: "system-1",
        releaseManagerEmployeeId: "employee-1",
      }),
    });
    expect(release.status).toBe(201);

    const leave = await harness.app.request("/api/v1/leave/requests", {
      ...mutation("idem-leave"),
      body: JSON.stringify({ leaveKind: "Оплачиваемый", startDate: "2026-02-01", endDate: "2026-02-10" }),
    });
    expect(leave.status).toBe(201);

    const timesheet = await harness.app.request("/api/v1/timesheets", {
      ...mutation("idem-timesheet"),
      body: JSON.stringify({ clientId: "tenant-a", periodStart: "2026-01-01", periodEnd: "2026-01-31" }),
    });
    expect(timesheet.status).toBe(201);
    expect((await json(timesheet)).id).toBe("luvr-1");

    const posted = await harness.app.request("/api/v1/timesheets/luvr-1/post", mutation("idem-post", "2"));
    expect(posted.status).toBe(200);

    const approved = await harness.app.request("/api/v1/leave/requests/leave-1/approve", mutation("idem-approve", "1"));
    expect(approved.status).toBe(200);
  });
  test("returns validated DTOs for the remaining route groups", async () => {
    const harness = createHarness();
    const auth = headers();
    for (const path of [
      "/api/v1/projects",
      "/api/v1/rfcs",
      "/api/v1/problems",
      "/api/v1/releases",
      "/api/v1/work-entries",
      "/api/v1/leave/requests",
      "/api/v1/leave/balance",
      "/api/v1/leave/sheet?from=2026-01-01&to=2026-01-31",
      "/api/v1/timesheets",
      "/api/v1/reports",
      "/api/v1/reports/catalog",
      "/api/v1/admin/users",
      "/api/v1/admin/jobs",
      "/api/v1/payroll/cost?from=2026-01-01&to=2026-01-31",
    ]) {
      const response = await harness.app.request(path, { headers: auth });
      expect(response.status, path).toBe(200);
    }
    const financeBodies: Record<string, unknown> = { from: "2026-01-01", to: "2026-01-31" };
    for (const path of [
      "/api/v1/finance/revenue",
      "/api/v1/finance/cost",
      "/api/v1/finance/margin",
      "/api/v1/finance/client-credit",
      "/api/v1/finance/payment-status",
    ]) {
      const response = await harness.app.request(path, {
        method: "POST",
        headers: { ...headers(true), "idempotency-key": `idem-${path}`, "content-type": "application/json" },
        body: JSON.stringify(financeBodies),
      });
      expect(response.status, path).toBe(200);
    }
    const workEntry = await harness.app.request("/api/v1/work-entries", {
      method: "POST",
      headers: { ...headers(true), "idempotency-key": "idem-work", "content-type": "application/json" },
      body: JSON.stringify({ clientId: "tenant-a", description: "Work" }),
    });
    expect(workEntry.status).toBe(201);
    const reportQuery = await harness.app.request("/api/v1/reports/query", {
      method: "POST",
      headers: { ...headers(true), "idempotency-key": "idem-report", "content-type": "application/json" },
      body: JSON.stringify({ reportId: "r1" }),
    });
    expect(reportQuery.status).toBe(200);
    expect((await json(reportQuery)).status).toBe("ok");
  });

  test("serves the client portal lists and options successfully", async () => {
    const harness = createHarness();
    harness.state.actor = clientActor();
    for (const path of [
      "/api/v1/client/projects",
      "/api/v1/client/rfcs",
      "/api/v1/client/problems",
      "/api/v1/client/luvr",
      "/api/v1/client/tasks",
      "/api/v1/client/comments?subjectType=task&id=task-1",
      "/api/v1/client/tasks/options",
    ]) {
      const response = await harness.app.request(path, { headers: headers() });
      expect(response.status, path).toBe(200);
    }
    const options = await harness.app.request("/api/v1/client/tasks/options", { headers: headers() });
    const body = await json(options);
    expect(body.employerId).toBe("client-employer");
    expect(body.clientEmployeeId).toBe("client-employee-1");
    expect(body.defaultStatus).toBe("Черновик");
  });
  test("registers every route group in the OpenAPI document", async () => {
    const harness = createHarness();
    const response = await harness.app.request("/api/v1/openapi.json");
    expect(response.status).toBe(200);
    const document = (await response.json()) as { paths?: Record<string, unknown> };
    const paths = Object.keys(document.paths ?? {});
    for (const path of [
      "/api/v1/tasks",
      "/api/v1/tasks/{taskId}/transition",
      "/api/v1/projects",
      "/api/v1/rfcs",
      "/api/v1/problems",
      "/api/v1/releases",
      "/api/v1/work-entries",
      "/api/v1/leave/requests",
      "/api/v1/timesheets",
      "/api/v1/finance/revenue",
      "/api/v1/payroll/cost",
      "/api/v1/reports",
      "/api/v1/reports/query",
      "/api/v1/client/projects",
      "/api/v1/client/tasks",
      "/api/v1/admin/users",
      "/api/v1/editor/{entityType}/{entityId}",
    ]) {
      expect(paths).toContain(path);
    }
  });
});

// ---------------------------------------------------------------------------
// Adapter conformance
// ---------------------------------------------------------------------------

interface RecordedRequest {
  readonly request: DomainHttpTransportRequest;
}

function recordingTransport(
  responses: readonly unknown[] = [],
): DomainHttpTransport & { readonly recorded: RecordedRequest[] } {
  const recorded: RecordedRequest[] = [];
  let index = 0;
  return {
    recorded,
    request: async <T>(request: DomainHttpTransportRequest): Promise<T> => {
      recorded.push({ request });
      const response = responses[index] ?? { ok: true };
      index += 1;
      return response as T;
    },
  };
}

describe("M-065 UI adapter conformance", () => {
  test("Workbench listTasks and transition emit the expected requests", async () => {
    const transport = recordingTransport([
      { rows: [], total: 0, page: 1, pageSize: 20 },
      { ok: true, task: { id: "task-1" } },
    ]);
    const api = toWorkbenchApi(transport, { newIdempotencyKey: () => "idem-fixed" });
    const request = {
      role: "manager" as const,
      employeeId: "employee-1",
      executorScope: "all" as const,
      statuses: ["ВРаботе"] as const,
      search: "fix",
      sort: { columnId: "number", direction: "asc" as const },
      page: 2,
      pageSize: 10,
    };
    await api.listTasks(request);
    await api.requestTransition({
      taskId: "task-1",
      columnId: "testing",
      fromStatus: "ВРаботе",
      toStatus: "Тестирование",
      expectedVersion: "2",
    });
    expect(transport.recorded[0]!.request).toMatchObject({
      method: "GET",
      path: "/api/v1/tasks",
      query: {
        role: "manager",
        employeeId: "employee-1",
        executorScope: "all",
        statuses: ["ВРаботе"],
        search: "fix",
        sortColumn: "number",
        sortDirection: "asc",
        page: 2,
        pageSize: 10,
      },
    });
    expect(transport.recorded[1]!.request).toMatchObject({
      method: "POST",
      path: "/api/v1/tasks/task-1/transition",
      headers: { "if-match": "2", "idempotency-key": "idem-fixed" },
      body: { columnId: "testing", fromStatus: "ВРаботе", toStatus: "Тестирование" },
    });
  });

  test("Entity saveEditor emits If-Match, idempotency and the exact value body", async () => {
    const transport = recordingTransport([
      {
        id: "task-1",
        entityType: "task",
        mode: "internal",
        version: "3",
        status: "ВРаботе",
        posted: false,
        title: "Task",
        fields: {},
        policy: {},
        linkOptions: {},
        comments: [],
        files: [],
        history: [],
        related: [],
        work: [],
        release: null,
        tables: {},
      },
    ]);
    const api = toEntityApi(transport);
    const outcome = await api.saveEditor({
      entityType: "task",
      entityId: "task-1",
      mode: "internal",
      expectedVersion: "2",
      values: { shortDescription: "Renamed" },
    });
    expect(outcome.ok).toBe(true);
    expect(transport.recorded[0]!.request).toMatchObject({
      method: "PUT",
      path: "/api/v1/editor/task/task-1",
      headers: { "if-match": "2" },
      body: {
        mode: "internal",
        expectedVersion: "2",
        values: { shortDescription: "Renamed" },
      },
    });
    const headers = transport.recorded[0]!.request.headers ?? {};
    expect(headers["idempotency-key"]).toBeTruthy();
  });


  test("Workbench board, timeline, KPIs and client task adapters use exact paths", async () => {
    const transport = recordingTransport([[], [], [], { rows: [], total: 0, page: 1, pageSize: 20 }]);
    const api = toWorkbenchApi(transport);
    const request = {
      role: "developer" as const,
      employeeId: "employee-1",
      executorScope: "current" as const,
      statuses: ["ВРаботе"] as const,
      search: "",
      sort: { columnId: "number", direction: "desc" as const },
      page: 1,
      pageSize: 20,
    };
    await api.listBoardTasks(request);
    await api.listTimelineTasks(request);
    await api.loadKpis(request);
    await api.listClientTasks({ page: 1, pageSize: 20, sort: request.sort });
    expect(transport.recorded.map((entry) => entry.request.path)).toEqual([
      "/api/v1/tasks/board",
      "/api/v1/tasks/timeline",
      "/api/v1/tasks/kpis",
      "/api/v1/client/tasks",
    ]);
    expect(transport.recorded[3]!.request.query).toMatchObject({
      page: 1,
      pageSize: 20,
      sortColumn: "number",
      sortDirection: "desc",
    });
  });

  test("ClientPortal remaining adapters use exact paths/queries", async () => {
    const transport = recordingTransport([[], [], [], { rows: [], total: 0, page: 1, pageSize: 20 }, [], { employerId: "client-employer" }]);
    const api = toClientPortalApi(transport);
    const scope = { employerId: "client-employer", clientEmployeeId: "client-employee-1", canCreateTask: true };
    await api.listRfcs({ scope });
    await api.listProblems({ scope });
    await api.listLuvrDocuments({ scope });
    await api.listTasks({ scope, page: 2, pageSize: 10 });
    await api.listComments({ scope, id: "task-1", subjectType: "task" });
    await api.loadTaskCreationOptions({ scope });
    expect(transport.recorded.map((entry) => entry.request.path)).toEqual([
      "/api/v1/client/rfcs",
      "/api/v1/client/problems",
      "/api/v1/client/luvr",
      "/api/v1/client/tasks",
      "/api/v1/client/comments",
      "/api/v1/client/tasks/options",
    ]);
    expect(transport.recorded[3]!.request.query).toEqual({ page: 2, pageSize: 10 });
    expect(transport.recorded[4]!.request.query).toEqual({ subjectType: "task", id: "task-1" });
  });
  test("Entity load maps 409 and 404 to typed outcomes/errors", async () => {
    const conflictTransport: DomainHttpTransport = {
      request: async () => {
        throw new DomainHttpTransportError(409, "DOMAINHTTP_VERSION_CONFLICT", "stale");
      },
    };
    const api = toEntityApi(conflictTransport);
    const outcome = await api.saveEditor({
      entityType: "task",
      entityId: "task-1",
      mode: "internal",
      expectedVersion: "1",
      values: { shortDescription: "x" },
    });
    expect(outcome).toMatchObject({ ok: false, code: "ENTITYEDITORS_VERSION_CONFLICT" });
    const missing: DomainHttpTransport = {
      request: async () => {
        throw new DomainHttpTransportError(404, "DOMAINHTTP_NOT_FOUND", "missing");
      },
    };
    await expect(
      toEntityApi(missing).loadEditor({ entityType: "task", entityId: "task-1", mode: "internal" }),
    ).rejects.toMatchObject({ code: "ENTITYEDITORS_NOT_FOUND" });
  });

  test("ClientPortal list/detail/createTask emit scoped requests and map refusals", async () => {
    const transport = recordingTransport([
      [],
      {
        kind: "ok",
        entity: { project: {}, rfcs: [] },
      },
      { ok: true, task: { id: "task-1" } },
    ]);
    const api = toClientPortalApi(transport);
    const scope = { employerId: "client-employer", clientEmployeeId: "client-employee-1", canCreateTask: true };
    await api.listProjects({ scope });
    await api.loadProject({ scope, id: "project-1" });
    await api.createTask({
      employerId: "client-employer",
      clientEmployeeId: "client-employee-1",
      authorId: "client-employee-1",
      initiatorId: "client-employee-1",
      systemId: null,
      projectId: null,
      name: "Client task",
      description: "Description",
      requiredDate: null,
      sourceLink: null,
    });
    expect(transport.recorded[0]!.request).toMatchObject({
      method: "GET",
      path: "/api/v1/client/projects",
    });
    expect(transport.recorded[0]!.request.query).toBeUndefined();
    expect(transport.recorded[1]!.request.path).toBe("/api/v1/client/projects/project-1");
    expect(transport.recorded[2]!.request).toMatchObject({
      method: "POST",
      path: "/api/v1/client/tasks",
      body: {
        employerId: "client-employer",
        clientEmployeeId: "client-employee-1",
        name: "Client task",
      },
    });
    const forbidden: DomainHttpTransport = {
      request: async () => {
        throw new DomainHttpTransportError(403, "DOMAINHTTP_POLICY_VIOLATION", "denied");
      },
    };
    await expect(
      toClientPortalApi(forbidden).loadProject({ scope, id: "project-1" }),
    ).resolves.toEqual({ kind: "forbidden" });
  });
});

test("createDomainHttpContext composes injected factories exactly once", () => {
  let calls = 0;
  const fake = { marker: true } as unknown as AdminConsoleApi;
  const context = createDomainHttpContext({
    factories: {
      tasks: () => {
        calls += 1;
        return fake as never;
      },
      projects: () => fake as never,
      rfcs: () => fake as never,
      problems: () => fake as never,
      releases: () => fake as never,
      timeTracking: () => fake as never,
      leave: () => fake as never,
      billing: () => fake as never,
      finance: () => fake as never,
      reporting: () => fake as never,
      admin: () => fake as never,
    },
    auth: {
      authenticate: async () => internalActor() as IdentityActor,
      authenticateMutation: async () => internalActor() as IdentityActor,
    },
  });
  expect(calls).toBe(1);
  expect(context.services.tasks as unknown).toBe(fake as unknown);
});
