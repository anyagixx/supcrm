import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { act } from "react";
import { QueryClient } from "@tanstack/react-query";
import type { ActorDto, IdentityPermission, IdentityRole } from "@sup/web/shell";
import {
  CLIENT_PORTAL_AUDIT_MARKERS,
  CLIENT_PORTAL_ERROR_CODES,
  CLIENT_TASK_COLUMNS,
  CLIENT_TASK_REQUEST_FIELDS,
  ClientPortal,
  DEFAULT_CLIENT_PORTAL_ROUTE,
  EMPTY_CLIENT_TASK_DRAFT,
  buildClientTaskRequest,
  clientPortalHash,
  formatAmount,
  parseClientPortalRoute,
  projectClientLuvr,
  projectClientProject,
  projectClientTaskOptions,
  projectClientTaskRow,
  projectVisibleRows,
  resolveClientPortalScope,
  validateClientTaskDraft,
  type ClientComment,
  type ClientEntityState,
  type ClientLuvrRow,
  type ClientPortalApi,
  type ClientPortalAuditEvent,
  type ClientPortalRoute,
  type ClientPortalScope,
  type ClientProblemRow,
  type ClientProjectDetail,
  type ClientProjectRow,
  type ClientRfcDetail,
  type ClientRfcRow,
  type ClientTaskCreateOutcome,
  type ClientTaskCreationOptions,
  type ClientTaskRow,
  type ClientProjectBundle,
  type ClientRfcBundle,
} from "./index";

// ---------------------------------------------------------------------------
// jsdom harness (mirrors the other web suites; reuse an existing document)
// ---------------------------------------------------------------------------

let dom: JSDOM;
let render: typeof import("@testing-library/react").render;
let cleanup: typeof import("@testing-library/react").cleanup;
let screen: typeof import("@testing-library/react").screen;
let within: typeof import("@testing-library/react").within;
let waitFor: typeof import("@testing-library/react").waitFor;
let userEvent: typeof import("@testing-library/user-event").default;

const originalGlobalDescriptors = new Map<string, PropertyDescriptor | undefined>();
const queryClients: QueryClient[] = [];

function installGlobal(name: string, value: unknown): void {
  originalGlobalDescriptors.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
  Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
}

let ownsDom = false;

async function setupDom(): Promise<void> {
  const existing = (globalThis as { window?: Window }).window;
  if (existing && existing.document) {
    dom = existing as unknown as JSDOM;
    ownsDom = false;
  } else {
    dom = new JSDOM("<!doctype html><html lang='ru'><body></body></html>", {
      url: "http://localhost/",
      pretendToBeVisual: true,
    });
    ownsDom = true;
  }
  installGlobal("window", dom.window);
  installGlobal("document", dom.window.document);
  installGlobal("navigator", dom.window.navigator);
  installGlobal("HTMLElement", dom.window.HTMLElement);
  installGlobal("HTMLButtonElement", dom.window.HTMLButtonElement);
  installGlobal("HTMLInputElement", dom.window.HTMLInputElement);
  installGlobal("Node", dom.window.Node);
  installGlobal("Event", dom.window.Event);
  installGlobal("KeyboardEvent", dom.window.KeyboardEvent);
  installGlobal("MouseEvent", dom.window.MouseEvent);
  installGlobal("MutationObserver", dom.window.MutationObserver);
  installGlobal("getComputedStyle", dom.window.getComputedStyle.bind(dom.window));
  installGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    callback(0);
    return 1;
  });
  installGlobal("cancelAnimationFrame", () => undefined);
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

  const testingLibrary = await import("@testing-library/react");
  render = testingLibrary.render;
  cleanup = testingLibrary.cleanup;
  screen = testingLibrary.screen;
  within = testingLibrary.within;
  waitFor = testingLibrary.waitFor;
  userEvent = (await import("@testing-library/user-event")).default;
}

await setupDom();

beforeEach(() => {
  dom.window.document.body.innerHTML = "";
  dom.window.history.replaceState({}, "", "/");
});

afterEach(async () => {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  cleanup();
  for (const client of queryClients.splice(0)) client.clear();
});

afterAll(() => {
  if (ownsDom) dom.window.close();
  for (const [name, descriptor] of originalGlobalDescriptors) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else Reflect.deleteProperty(globalThis, name);
  }
});

// ---------------------------------------------------------------------------
// Fixtures: approved client fields plus deliberately leaked internal fields
// ---------------------------------------------------------------------------

const EMPLOYER_ID = "client-employer-1";
const OTHER_EMPLOYER_ID = "client-employer-other";
const CLIENT_EMPLOYEE_ID = "client-employee-1";

function makeActor(
  kind: ActorDto["kind"],
  roles: readonly IdentityRole[],
  permissions: readonly IdentityPermission[],
  employerId = EMPLOYER_ID,
): ActorDto {
  return {
    id: `actor-${kind}`,
    kind,
    employerId,
    roles,
    permissions,
    projectAssignments: [],
  };
}

const CLIENT_ACTOR = makeActor("client", ["client_member"], ["project:read", "task:read", "task:create"]);
const CLIENT_READER = makeActor("client", ["client_viewer"], ["project:read", "task:read"]);
const INTERNAL_ACTOR = makeActor("internal", ["manager"], ["project:read", "task:read", "task:update"]);

const PROJECT = {
  id: "project-1",
  employerId: EMPLOYER_ID,
  name: "Внедрение",
  number: "P-1",
  date: "2026-01-10T00:00:00.000Z",
  statusLabel: "В работе",
  responsibleName: "Иванов И.",
  contractLabel: "Техподдержка",
  initiatorName: "Петров П.",
  authorName: "Сидоров С.",
  description: "Описание проекта",
  actualMinutes: "120",
  // Leaked internal fields: must never render.
  budget: "999999.99",
  team: ["Секретный участник"],
  rate: "12345.67",
  internalComment: "СЕКРЕТНЫЙ_ВНУТРЕННИЙ_КОММЕНТАРИЙ",
};

const FOREIGN_PROJECT = {
  ...PROJECT,
  id: "foreign-project",
  employerId: OTHER_EMPLOYER_ID,
  name: "СЕКРЕТНЫЙ_ЧУЖОЙ_ПРОЕКТ",
  number: "PX-9",
};

const RFC = {
  id: "rfc-1",
  employerId: EMPLOYER_ID,
  number: "R-1",
  date: "2026-01-12T00:00:00.000Z",
  statusLabel: "Исполнение",
  name: "RFC согласование",
  description: "Описание RFC",
  projectName: "Внедрение",
  initiatorName: "Петров П.",
  responsibleName: "Иванов И.",
  systemName: "Система 1",
  requiredDate: "2026-02-01T00:00:00.000Z",
  agreedHours: "999",
  budget: "888888",
  rate: "777.77",
};

const FOREIGN_RFC = {
  ...RFC,
  id: "foreign-rfc",
  employerId: OTHER_EMPLOYER_ID,
  name: "СЕКРЕТНЫЙ_ЧУЖОЙ_RFC",
};

const PROBLEM = {
  id: "problem-1",
  employerId: EMPLOYER_ID,
  number: "PR-1",
  date: "2026-01-15T00:00:00.000Z",
  statusLabel: "Устраняется",
  name: "Проблема с обменом",
  systemName: "Система 1",
  responsibleName: "Иванов И.",
  description: "Описание проблемы",
  solutionDescription: "Описание решения",
  classLabel: "Интеграция",
  comment: "Комментарий проблемы",
  severity: "СЕКРЕТНАЯ_ВАЖНОСТЬ",
};

const LUVr = {
  id: "luvr-1",
  employerId: EMPLOYER_ID,
  number: "L-1",
  date: "2026-01-31T00:00:00.000Z",
  statusLabel: "Выставлен",
  acceptancePeriodStart: "2026-01-01T00:00:00.000Z",
  acceptancePeriodEnd: "2026-01-31T00:00:00.000Z",
  invoicedAmount: "1234.50",
  // Leaked monetary/internal fields: only Выставлено may render.
  earnedAmount: "999999.99",
  rate: "555.55",
  ledger: "СЕКРЕТНЫЙ_РЕГИСТР",
  cloudCost: "777.77",
};

const TASK: ClientTaskRow = {
  id: "task-1",
  employerId: EMPLOYER_ID,
  number: "T-1",
  name: "Настроить обмен",
  clientTimeMinutes: "45",
  initiatorName: "Петров П.",
  status: "ВРаботе",
};

const FOREIGN_TASK: ClientTaskRow = {
  ...TASK,
  id: "foreign-task",
  employerId: OTHER_EMPLOYER_ID,
  name: "СЕКРЕТНАЯ_ЧУЖАЯ_ЗАДАЧА",
};

const CLIENT_COMMENT = {
  id: "comment-1",
  employerId: EMPLOYER_ID,
  stream: "client",
  authorLabel: "Петров П.",
  body: "Видимый клиентский комментарий",
  createdAt: "2026-01-20T10:00:00.000Z",
};

const INTERNAL_COMMENT = {
  id: "comment-internal",
  employerId: EMPLOYER_ID,
  stream: "internal",
  authorLabel: "Внутренний автор",
  body: "СЕКРЕТНЫЙ_ВНУТРЕННИЙ_КОММЕНТАРИЙ",
  createdAt: "2026-01-20T11:00:00.000Z",
};

const FOREIGN_COMMENT = {
  ...CLIENT_COMMENT,
  id: "comment-foreign",
  employerId: OTHER_EMPLOYER_ID,
  body: "СЕКРЕТНЫЙ_ЧУЖОЙ_КОММЕНТАРИЙ",
};

const TASK_OPTIONS: ClientTaskCreationOptions = {
  employerId: EMPLOYER_ID,
  clientEmployeeId: CLIENT_EMPLOYEE_ID,
  authorId: CLIENT_EMPLOYEE_ID,
  initiatorId: CLIENT_EMPLOYEE_ID,
  defaultStatus: "Черновик",
  systems: [
    { id: "system-1", label: "Система 1", projectId: "project-1", projectLabel: "Внедрение" },
  ],
};

// ---------------------------------------------------------------------------
// API harness: typed seam with call recording and per-test overrides
// ---------------------------------------------------------------------------

interface ApiOverrides {
  readonly projects?: readonly unknown[];
  readonly rfcs?: readonly unknown[];
  readonly problems?: readonly unknown[];
  readonly luvr?: readonly unknown[];
  readonly tasks?: readonly unknown[];
  readonly comments?: readonly unknown[];
  readonly taskOptions?: unknown;
  readonly listProjects?: () => Promise<readonly unknown[]>;
  readonly loadProject?: (id: string) => Promise<ClientEntityState<ClientProjectBundle>>;
  readonly loadRfc?: (id: string) => Promise<ClientEntityState<ClientRfcBundle>>;
  readonly loadProblem?: (id: string) => Promise<ClientEntityState<ClientProblemRow>>;
  readonly loadLuvr?: (id: string) => Promise<ClientEntityState<ClientLuvrRow>>;
  readonly createTask?: (input: Parameters<ClientPortalApi["createTask"]>[0]) => Promise<ClientTaskCreateOutcome>;
}

interface ApiCalls {
  readonly listProjects: ClientPortalScope[];
  readonly loadProject: { readonly id: string; readonly scope: ClientPortalScope }[];
  readonly listRfcs: ClientPortalScope[];
  readonly listProblems: ClientPortalScope[];
  readonly listLuvr: ClientPortalScope[];
  readonly loadLuvr: { readonly id: string; readonly scope: ClientPortalScope }[];
  readonly listTasks: { readonly page: number; readonly scope: ClientPortalScope }[];
  readonly listComments: { readonly id: string; readonly subjectType: string; readonly scope: ClientPortalScope }[];
  readonly loadTaskOptions: ClientPortalScope[];
  readonly createTask: Parameters<ClientPortalApi["createTask"]>[0][];
}

interface ApiHarness {
  readonly api: ClientPortalApi;
  readonly calls: ApiCalls;
}

function makeApi(overrides: ApiOverrides = {}): ApiHarness {
  const projects = overrides.projects ?? [PROJECT];
  const rfcs = overrides.rfcs ?? [RFC];
  const problems = overrides.problems ?? [PROBLEM];
  const luvr = overrides.luvr ?? [LUVr];
  const tasks = overrides.tasks ?? [TASK];
  const comments = overrides.comments ?? [CLIENT_COMMENT];

  const calls: {
    listProjects: ClientPortalScope[];
    loadProject: { id: string; scope: ClientPortalScope }[];
    listRfcs: ClientPortalScope[];
    listProblems: ClientPortalScope[];
    listLuvr: ClientPortalScope[];
    loadLuvr: { id: string; scope: ClientPortalScope }[];
    listTasks: { page: number; scope: ClientPortalScope }[];
    listComments: { id: string; subjectType: string; scope: ClientPortalScope }[];
    loadTaskOptions: ClientPortalScope[];
    createTask: Parameters<ClientPortalApi["createTask"]>[0][];
  } = {
    listProjects: [],
    loadProject: [],
    listRfcs: [],
    listProblems: [],
    listLuvr: [],
    loadLuvr: [],
    listTasks: [],
    listComments: [],
    loadTaskOptions: [],
    createTask: [],
  };

  const api: ClientPortalApi = {
    listProjects: async (request) => {
      calls.listProjects.push(request.scope);
      return (overrides.listProjects ? await overrides.listProjects() : projects) as readonly ClientProjectRow[];
    },
    loadProject: async (request) => {
      calls.loadProject.push({ id: request.id, scope: request.scope });
      if (overrides.loadProject) return overrides.loadProject(request.id);
      const project = projects.find((entry) => (entry as { id?: unknown }).id === request.id);
      if (!project) return { kind: "not-found" } as const;
      return { kind: "ok", entity: { project: project as unknown as ClientProjectDetail, rfcs: rfcs as readonly ClientRfcRow[] } } as const;
    },
    listRfcs: async (request) => {
      calls.listRfcs.push(request.scope);
      return rfcs as readonly ClientRfcRow[];
    },
    loadRfc: async (request) => {
      if (overrides.loadRfc) return overrides.loadRfc(request.id);
      const rfc = rfcs.find((entry) => (entry as { id?: unknown }).id === request.id);
      if (!rfc) return { kind: "not-found" } as const;
      return { kind: "ok", entity: { rfc: rfc as unknown as ClientRfcDetail, tasks: [TASK] } } as const;
    },
    listProblems: async (request) => {
      calls.listProblems.push(request.scope);
      return problems as readonly ClientProblemRow[];
    },
    loadProblem: async (request) => {
      if (overrides.loadProblem) return overrides.loadProblem(request.id);
      const problem = problems.find((entry) => (entry as { id?: unknown }).id === request.id);
      return problem ? { kind: "ok", entity: problem as unknown as ClientProblemRow } : { kind: "not-found" };
    },
    listLuvrDocuments: async (request) => {
      calls.listLuvr.push(request.scope);
      return luvr as readonly ClientLuvrRow[];
    },
    loadLuvrDocument: async (request) => {
      calls.loadLuvr.push({ id: request.id, scope: request.scope });
      if (overrides.loadLuvr) return overrides.loadLuvr(request.id);
      const document = luvr.find((entry) => (entry as { id?: unknown }).id === request.id);
      return document ? { kind: "ok", entity: document as unknown as ClientLuvrRow } : { kind: "not-found" };
    },
    listTasks: async (request) => {
      calls.listTasks.push({ page: request.page, scope: request.scope });
      return {
        rows: tasks as readonly ClientTaskRow[],
        total: tasks.length,
        page: request.page,
        pageSize: request.pageSize,
      };
    },
    listComments: async (request) => {
      calls.listComments.push({ id: request.id, subjectType: request.subjectType, scope: request.scope });
      return comments as readonly ClientComment[];
    },
    loadTaskCreationOptions: async (request) => {
      calls.loadTaskOptions.push(request.scope);
      return { kind: "ok", entity: (overrides.taskOptions ?? TASK_OPTIONS) as ClientTaskCreationOptions };
    },
    createTask: async (input) => {
      calls.createTask.push(input);
      if (overrides.createTask) return overrides.createTask(input);
      return {
        ok: true,
        task: {
          id: "task-created",
          employerId: input.employerId,
          number: "T-100",
          name: input.name,
          clientTimeMinutes: "0",
          initiatorName: "Петров П.",
          status: "Черновик",
        },
      };
    },
  };

  return { api, calls };
}

interface RenderOptions {
  readonly clientEmployeeId?: string | null;
  readonly employerIds?: readonly string[] | null;
  readonly initialRoute?: ClientPortalRoute;
}

function renderPortal(actor: ActorDto | null, api: ClientPortalApi, options: RenderOptions = {}) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: 0, refetchOnWindowFocus: false } },
  });
  queryClients.push(queryClient);
  const audits: ClientPortalAuditEvent[] = [];
  const view = render(
    <ClientPortal
      actor={actor}
      clientEmployeeId={options.clientEmployeeId === undefined ? CLIENT_EMPLOYEE_ID : options.clientEmployeeId}
      employerIds={options.employerIds}
      api={api}
      queryClient={queryClient}
      onAudit={(event) => audits.push(event)}
      initialRoute={options.initialRoute}
    />,
  );
  return { ...view, audits, queryClient };
}

function route(workspace: ClientPortalRoute["workspace"], entityId: string | null = null): ClientPortalRoute {
  return { workspace, entityId, creating: false };
}

const bodyText = (): string => dom.window.document.body.textContent ?? "";

// ---------------------------------------------------------------------------
// Scope resolution
// ---------------------------------------------------------------------------

describe("M-052 scope resolution", () => {
  test("derives the authenticated client employer, permitted employee and creation gate", () => {
    const resolution = resolveClientPortalScope({ actor: CLIENT_ACTOR, clientEmployeeId: CLIENT_EMPLOYEE_ID });
    expect(resolution).toEqual({
      ok: true,
      scope: { employerId: EMPLOYER_ID, clientEmployeeId: CLIENT_EMPLOYEE_ID, canCreateTask: true },
    });
    expect(resolveClientPortalScope({ actor: CLIENT_READER, clientEmployeeId: CLIENT_EMPLOYEE_ID })).toMatchObject({
      ok: true,
      scope: { canCreateTask: false },
    });
  });

  test("refuses unauthenticated, non-client and under-permissioned actors with typed reasons", () => {
    expect(resolveClientPortalScope({ actor: null, clientEmployeeId: CLIENT_EMPLOYEE_ID })).toEqual({
      ok: false,
      code: CLIENT_PORTAL_ERROR_CODES.POLICY_VIOLATION,
      reason: "unauthenticated",
    });
    expect(resolveClientPortalScope({ actor: INTERNAL_ACTOR, clientEmployeeId: CLIENT_EMPLOYEE_ID })).toEqual({
      ok: false,
      code: CLIENT_PORTAL_ERROR_CODES.POLICY_VIOLATION,
      reason: "not-client",
    });
    const withoutProjectRead = makeActor("client", ["client_member"], ["task:read", "task:create"]);
    expect(resolveClientPortalScope({ actor: withoutProjectRead, clientEmployeeId: CLIENT_EMPLOYEE_ID })).toEqual({
      ok: false,
      code: CLIENT_PORTAL_ERROR_CODES.POLICY_VIOLATION,
      reason: "missing-permission",
    });
    const withoutTaskRead = makeActor("client", ["client_member"], ["project:read", "task:create"]);
    expect(resolveClientPortalScope({ actor: withoutTaskRead, clientEmployeeId: CLIENT_EMPLOYEE_ID })).toMatchObject({
      ok: false,
      reason: "missing-permission",
    });
  });

  test("refuses a missing or invalid client-employee crosswalk and an invalid actor DTO", () => {
    expect(resolveClientPortalScope({ actor: CLIENT_ACTOR })).toEqual({
      ok: false,
      code: CLIENT_PORTAL_ERROR_CODES.INVALID_INPUT,
      reason: "missing-client-employee",
    });
    expect(resolveClientPortalScope({ actor: CLIENT_ACTOR, clientEmployeeId: "  " })).toEqual({
      ok: false,
      code: CLIENT_PORTAL_ERROR_CODES.INVALID_INPUT,
      reason: "missing-client-employee",
    });
    const invalid = { ...CLIENT_ACTOR, roles: "client_member" } as unknown as ActorDto;
    expect(resolveClientPortalScope({ actor: invalid, clientEmployeeId: CLIENT_EMPLOYEE_ID })).toEqual({
      ok: false,
      code: CLIENT_PORTAL_ERROR_CODES.INVALID_INPUT,
      reason: "invalid-actor",
    });
  });

  test("refuses multi-employer ambiguity, a mismatched claim and an empty claim", () => {
    expect(
      resolveClientPortalScope({
        actor: CLIENT_ACTOR,
        clientEmployeeId: CLIENT_EMPLOYEE_ID,
        employerIds: [EMPLOYER_ID, OTHER_EMPLOYER_ID],
      }),
    ).toEqual({
      ok: false,
      code: CLIENT_PORTAL_ERROR_CODES.INVALID_INPUT,
      reason: "ambiguous-employer",
    });
    expect(
      resolveClientPortalScope({
        actor: CLIENT_ACTOR,
        clientEmployeeId: CLIENT_EMPLOYEE_ID,
        employerIds: [OTHER_EMPLOYER_ID],
      }),
    ).toEqual({
      ok: false,
      code: CLIENT_PORTAL_ERROR_CODES.POLICY_VIOLATION,
      reason: "employer-mismatch",
    });
    expect(
      resolveClientPortalScope({ actor: CLIENT_ACTOR, clientEmployeeId: CLIENT_EMPLOYEE_ID, employerIds: [] }),
    ).toEqual({
      ok: false,
      code: CLIENT_PORTAL_ERROR_CODES.INVALID_INPUT,
      reason: "missing-employer",
    });
    expect(
      resolveClientPortalScope({
        actor: CLIENT_ACTOR,
        clientEmployeeId: CLIENT_EMPLOYEE_ID,
        employerIds: [EMPLOYER_ID, EMPLOYER_ID],
      }),
    ).toEqual({
      ok: false,
      code: CLIENT_PORTAL_ERROR_CODES.INVALID_INPUT,
      reason: "invalid-employer-claims",
    });
  });

  test("a scope refusal renders a typed 403 and never calls the API", () => {
    const harness = makeApi();
    const view = renderPortal(INTERNAL_ACTOR, harness.api);
    expect(screen.getByRole("heading", { level: 1, name: "Кабинет клиента недоступен" })).toBeTruthy();
    expect(screen.getByText("CLIENTPORTAL_POLICY_VIOLATION")).toBeTruthy();
    expect(harness.calls.listProjects).toEqual([]);
    expect(harness.calls.listTasks).toEqual([]);
    expect(view.audits).toContainEqual({
      marker: CLIENT_PORTAL_AUDIT_MARKERS.scope,
      outcome: "refused",
    });
  });

  test("the scope audit marker contains no employer, employee or personal identifiers", () => {
    const harness = makeApi();
    const view = renderPortal(CLIENT_ACTOR, harness.api);
    expect(view.audits).toContainEqual({
      marker: CLIENT_PORTAL_AUDIT_MARKERS.scope,
      outcome: "resolved",
    });
    const serialized = JSON.stringify(view.audits);
    expect(serialized).not.toContain(EMPLOYER_ID);
    expect(serialized).not.toContain(CLIENT_EMPLOYEE_ID);
    expect(serialized).not.toContain("Петров");
    expect(serialized).not.toContain(CLIENT_ACTOR.id);
  });
});

// ---------------------------------------------------------------------------
// Deep links and navigation
// ---------------------------------------------------------------------------

describe("M-052 deep links", () => {
  test("parses and builds canonical client routes, ignoring malformed hashes", () => {
    expect(parseClientPortalRoute("#/client/projects")).toEqual(route("projects"));
    expect(parseClientPortalRoute("#/client/projects/project-1")).toEqual(route("projects", "project-1"));
    expect(parseClientPortalRoute("#/client/rfcs/rfc-1")).toEqual(route("rfcs", "rfc-1"));
    expect(parseClientPortalRoute("#/client/tasks/new")).toEqual({ workspace: "tasks", entityId: null, creating: true });
    expect(parseClientPortalRoute("#/client/tasks")).toEqual(route("tasks"));
    expect(parseClientPortalRoute("#/client/unknown")).toEqual(DEFAULT_CLIENT_PORTAL_ROUTE);
    expect(parseClientPortalRoute("#/client/projects/%E0%A4%A")).toEqual(DEFAULT_CLIENT_PORTAL_ROUTE);
    expect(parseClientPortalRoute(undefined)).toEqual(DEFAULT_CLIENT_PORTAL_ROUTE);

    expect(clientPortalHash(route("projects"))).toBe("#/client/projects");
    expect(clientPortalHash(route("rfcs", "rfc-1"))).toBe("#/client/rfcs/rfc-1");
    expect(clientPortalHash({ workspace: "tasks", entityId: null, creating: true })).toBe("#/client/tasks/new");
  });

  test("a URL deep link opens the requested project card and focuses it", async () => {
    const harness = makeApi();
    dom.window.history.replaceState({}, "", "/#/client/projects/project-1");
    renderPortal(CLIENT_ACTOR, harness.api);
    const region = await screen.findByRole("region", { name: "Карточка проекта" });
    await waitFor(() => expect(document.activeElement).toBe(region));
    expect(harness.calls.loadProject[0]?.id).toBe("project-1");
    expect(harness.calls.loadProject[0]?.scope.employerId).toBe(EMPLOYER_ID);
  });

  test("workspace navigation updates the hash, aria-current and the queried data", async () => {
    const user = userEvent.setup();
    const harness = makeApi();
    renderPortal(CLIENT_ACTOR, harness.api, { initialRoute: route("projects") });
    await screen.findByRole("table", { name: "Проекты клиента" });

    const nav = screen.getByRole("navigation", { name: "Разделы кабинета клиента" });
    await user.click(within(nav).getByRole("link", { name: "RFC" }));
    await waitFor(() => expect(dom.window.location.hash).toBe("#/client/rfcs"));
    expect(within(nav).getByRole("link", { name: "RFC" }).getAttribute("aria-current")).toBe("page");
    expect(await screen.findByRole("table", { name: "RFC клиента" })).toBeTruthy();
  });
});

// ---------------------------------------------------------------------------
// Client workspace data guards
// ---------------------------------------------------------------------------

describe("M-052 client workspace visibility", () => {
  test("projects list keeps only the authenticated employer and renders no internal fields", async () => {
    const harness = makeApi({ projects: [PROJECT, FOREIGN_PROJECT] });
    renderPortal(CLIENT_ACTOR, harness.api, { initialRoute: route("projects") });
    const table = await screen.findByRole("table", { name: "Проекты клиента" });
    expect(within(table).getByText("Внедрение")).toBeTruthy();
    expect(bodyText()).not.toContain("СЕКРЕТНЫЙ_ЧУЖОЙ_ПРОЕКТ");
    expect(bodyText()).not.toContain("999999.99");
    expect(bodyText()).not.toContain("Секретный участник");
    expect(bodyText()).not.toContain("СЕКРЕТНЫЙ_ВНУТРЕННИЙ_КОММЕНТАРИЙ");
    expect(harness.calls.listProjects[0]?.employerId).toBe(EMPLOYER_ID);
  });

  test("RFC, problem, LUVr and task lists each drop other-employer rows", async () => {
    const harness = makeApi({
      projects: [],
      rfcs: [RFC, FOREIGN_RFC],
      problems: [PROBLEM, { ...PROBLEM, id: "problem-foreign", employerId: OTHER_EMPLOYER_ID, name: "СЕКРЕТНАЯ_ЧУЖАЯ_ПРОБЛЕМА" }],
      luvr: [LUVr, { ...LUVr, id: "luvr-foreign", employerId: OTHER_EMPLOYER_ID, number: "СЕКРЕТНЫЙ_ЛУВР" }],
      tasks: [TASK, FOREIGN_TASK],
    });

    const first = renderPortal(CLIENT_ACTOR, harness.api, { initialRoute: route("rfcs") });
    const rfcTable = await screen.findByRole("table", { name: "RFC клиента" });
    expect(within(rfcTable).getByText("RFC согласование")).toBeTruthy();
    expect(bodyText()).not.toContain("СЕКРЕТНЫЙ_ЧУЖОЙ_RFC");
    first.unmount();

    const second = renderPortal(CLIENT_ACTOR, harness.api, { initialRoute: route("problems") });
    const problemTable = await screen.findByRole("table", { name: "Проблемы клиента" });
    expect(within(problemTable).getByText("Проблема с обменом")).toBeTruthy();
    expect(bodyText()).not.toContain("СЕКРЕТНАЯ_ЧУЖАЯ_ПРОБЛЕМА");
    second.unmount();

    const third = renderPortal(CLIENT_ACTOR, harness.api, { initialRoute: route("luvr") });
    const luvrTable = await screen.findByRole("table", { name: "ЛУВРы клиента" });
    expect(within(luvrTable).getByText("L-1")).toBeTruthy();
    expect(bodyText()).not.toContain("СЕКРЕТНЫЙ_ЛУВР");
    third.unmount();

    renderPortal(CLIENT_ACTOR, harness.api, { initialRoute: route("tasks") });
    const taskTable = await screen.findByRole("table", { name: "Журнал задач клиента" });
    expect(within(taskTable).getByText("Настроить обмен")).toBeTruthy();
    expect(bodyText()).not.toContain("СЕКРЕТНАЯ_ЧУЖАЯ_ЗАДАЧА");
  });

  test("a direct link to another employer's entity is forbidden without leaking metadata", async () => {
    const harness = makeApi({
      projects: [PROJECT],
      loadProject: async () => ({
        kind: "ok",
        entity: {
          project: FOREIGN_PROJECT as unknown as ClientProjectDetail,
          rfcs: [FOREIGN_RFC as unknown as ClientRfcRow],
        },
      }),
    });
    renderPortal(CLIENT_ACTOR, harness.api, { initialRoute: route("projects", "foreign-project") });
    await screen.findByText("Доступ ограничен");
    expect(screen.getByText("CLIENTPORTAL_POLICY_VIOLATION")).toBeTruthy();
    expect(bodyText()).not.toContain("СЕКРЕТНЫЙ_ЧУЖОЙ_ПРОЕКТ");
    expect(bodyText()).not.toContain("СЕКРЕТНЫЙ_ЧУЖОЙ_RFC");
    expect(bodyText()).not.toContain("foreign-project");
    expect(bodyText()).not.toContain(OTHER_EMPLOYER_ID);
    expect(harness.calls.loadProject[0]?.id).toBe("foreign-project");
  });

  test("a server-denied and an unknown entity render distinct typed states", async () => {
    const denied = makeApi({ loadProject: async () => ({ kind: "forbidden" }) });
    const first = renderPortal(CLIENT_ACTOR, denied.api, { initialRoute: route("projects", "hidden") });
    await screen.findByText("Доступ ограничен");
    expect(bodyText()).not.toContain("hidden");
    first.unmount();

    const missing = makeApi({ loadProject: async () => ({ kind: "not-found" }) });
    renderPortal(CLIENT_ACTOR, missing.api, { initialRoute: route("projects", "missing") });
    await screen.findByText("Запись не найдена");
    expect(bodyText()).not.toContain("missing");
  });

  test("project detail renders breadcrumbs, RFCs and focusable detail, then restores master focus", async () => {
    const user = userEvent.setup();
    const harness = makeApi({ rfcs: [RFC, FOREIGN_RFC] });
    renderPortal(CLIENT_ACTOR, harness.api, { initialRoute: route("projects", "project-1") });
    const region = await screen.findByRole("region", { name: "Карточка проекта" });
    await waitFor(() => expect(document.activeElement).toBe(region));

    const breadcrumbs = screen.getByRole("navigation", { name: "Хлебные крошки" });
    expect(within(breadcrumbs).getByText("Карточка")).toBeTruthy();
    expect(screen.getByText("RFC согласование")).toBeTruthy();
    expect(bodyText()).not.toContain("СЕКРЕТНЫЙ_ЧУЖОЙ_RFC");

    await user.click(screen.getByRole("link", { name: /Назад к списку/ }));
    const heading = await screen.findByRole("heading", { level: 2, name: "Проекты" });
    await waitFor(() => expect(document.activeElement).toBe(heading));
    expect(dom.window.location.hash).toBe("#/client/projects");
  });

  test("RFC detail shows child tasks in the five canonical journal columns", async () => {
    const harness = makeApi();
    renderPortal(CLIENT_ACTOR, harness.api, { initialRoute: route("rfcs", "rfc-1") });
    await screen.findByRole("region", { name: "Карточка RFC" });
    const table = await screen.findByRole("table", { name: "Задачи по RFC" });
    for (const label of ["Номер", "Клиентское время", "Краткое описание", "Инициатор", "Статус"]) {
      expect(within(table).getByRole("columnheader", { name: label })).toBeTruthy();
    }
    expect(within(table).getByText("Настроить обмен")).toBeTruthy();
  });

  test("problem detail renders the authored client fields and no invented severity", async () => {
    const harness = makeApi();
    renderPortal(CLIENT_ACTOR, harness.api, { initialRoute: route("problems", "problem-1") });
    await screen.findByRole("region", { name: "Карточка проблемы" });
    expect(await screen.findByText("Класс проблемы")).toBeTruthy();
    expect(screen.getByText("Описание решения")).toBeTruthy();
    expect(screen.getByText("Интеграция")).toBeTruthy();
    expect(bodyText()).not.toContain("СЕКРЕТНАЯ_ВАЖНОСТЬ");
  });

  test("LUVr detail exposes only the invoiced amount and the six client columns", async () => {
    const harness = makeApi({ luvr: [LUVr] });
    renderPortal(CLIENT_ACTOR, harness.api, { initialRoute: route("luvr", "luvr-1") });
    await screen.findByRole("region", { name: "Карточка ЛУВР" });
    expect(await screen.findByText(/1\s*234,50/u)).toBeTruthy();
    expect(screen.getByText("Сумма")).toBeTruthy();
    expect(screen.getByText("Выставлен")).toBeTruthy();
    expect(bodyText()).not.toContain(formatAmount("999999.99"));
    expect(bodyText()).not.toContain("555.55");
    expect(bodyText()).not.toContain("СЕКРЕТНЫЙ_РЕГИСТР");
    expect(harness.calls.loadLuvr[0]?.id).toBe("luvr-1");
  });

  test("loading, error/retry and empty states are explicit for the project master", async () => {
    let resolveList: ((rows: readonly unknown[]) => void) | undefined;
    const pending = new Promise<readonly unknown[]>((resolve) => {
      resolveList = resolve;
    });
    const loading = renderPortal(CLIENT_ACTOR, makeApi({ listProjects: () => pending }).api, {
      initialRoute: route("projects"),
    });
    expect(screen.getByText("Загрузка…")).toBeTruthy();
    await act(async () => {
      resolveList?.([PROJECT]);
      await pending;
    });
    expect(await screen.findByRole("table", { name: "Проекты клиента" })).toBeTruthy();
    loading.unmount();

    let shouldFail = true;
    const retryHarness = makeApi({
      listProjects: async () => {
        if (shouldFail) {
          shouldFail = false;
          throw new Error("offline");
        }
        return [PROJECT];
      },
    });
    renderPortal(CLIENT_ACTOR, retryHarness.api, { initialRoute: route("projects") });
    await screen.findByText("Не удалось загрузить проекты.");
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Повторить" }));
    expect(await screen.findByRole("table", { name: "Проекты клиента" })).toBeTruthy();
  });

  test("an empty client workspace states explicitly that there is no data", async () => {
    const harness = makeApi({ projects: [] });
    renderPortal(CLIENT_ACTOR, harness.api, { initialRoute: route("projects") });
    await screen.findByText("Проектов пока нет.");
  });
});

// ---------------------------------------------------------------------------
// Client comments
// ---------------------------------------------------------------------------

describe("M-052 client comments", () => {
  test("renders only the client stream and emits a payload-free render marker", async () => {
    const harness = makeApi({ comments: [CLIENT_COMMENT, INTERNAL_COMMENT, FOREIGN_COMMENT] });
    const view = renderPortal(CLIENT_ACTOR, harness.api, { initialRoute: route("projects", "project-1") });
    await screen.findByText("Видимый клиентский комментарий");
    expect(bodyText()).not.toContain("СЕКРЕТНЫЙ_ВНУТРЕННИЙ_КОММЕНТАРИЙ");
    expect(bodyText()).not.toContain("СЕКРЕТНЫЙ_ЧУЖОЙ_КОММЕНТАРИЙ");

    await waitFor(() =>
      expect(view.audits).toContainEqual({
        marker: CLIENT_PORTAL_AUDIT_MARKERS.renderComments,
        outcome: "rendered",
      }),
    );
    expect(harness.calls.listComments[0]).toMatchObject({
      id: "project-1",
      subjectType: "project",
      scope: { employerId: EMPLOYER_ID },
    });
    const serialized = JSON.stringify(view.audits);
    expect(serialized).not.toContain("Видимый клиентский комментарий");
    expect(serialized).not.toContain("Петров");
    expect(serialized).not.toContain(EMPLOYER_ID);
  });

  test("comments are rendered as text, never as markup", async () => {
    const markupComment = { ...CLIENT_COMMENT, id: "comment-markup", body: "<img src=x onerror=alert(1)>" };
    const harness = makeApi({ comments: [markupComment] });
    renderPortal(CLIENT_ACTOR, harness.api, { initialRoute: route("projects", "project-1") });
    const body = await screen.findByText("<img src=x onerror=alert(1)>");
    expect(body.textContent).toBe("<img src=x onerror=alert(1)>");
    expect(dom.window.document.querySelector("img")).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Task journal and creation
// ---------------------------------------------------------------------------

describe("M-052 client task journal", () => {
  test("uses exactly the five canonical journal columns in authored order", async () => {
    const harness = makeApi();
    renderPortal(CLIENT_ACTOR, harness.api, { initialRoute: route("tasks") });
    const table = await screen.findByRole("table", { name: "Журнал задач клиента" });
    expect(CLIENT_TASK_COLUMNS.map((column) => column.label)).toEqual([
      "Номер",
      "Клиентское время",
      "Краткое описание",
      "Инициатор",
      "Статус",
    ]);
    const headers = within(table).getAllByRole("columnheader");
    expect(headers.map((header) => header.textContent)).toEqual(CLIENT_TASK_COLUMNS.map((column) => column.label));
    expect(within(table).getByText("В работе")).toBeTruthy();
    expect(within(table).getByText("45")).toBeTruthy();
  });

  test("creation is disabled with an accessible explanation without task:create", async () => {
    const harness = makeApi();
    renderPortal(CLIENT_READER, harness.api, { initialRoute: route("tasks") });
    const button = await screen.findByRole("button", { name: "Создать задачу" });
    expect((button as HTMLButtonElement).disabled).toBe(true);
    const note = screen.getByText(/task:create/);
    expect(button.getAttribute("aria-describedby")).toBe(note.id);
    expect(screen.queryByRole("link", { name: "Создать задачу" })).toBeNull();
    expect(screen.queryByRole("form", { name: "Создание задачи" })).toBeNull();
  });
});

describe("M-052 client task creation", () => {
  test("defaults employer and client employee, and submits only the permitted fields", async () => {
    const user = userEvent.setup();
    const harness = makeApi();
    renderPortal(CLIENT_ACTOR, harness.api, { initialRoute: { workspace: "tasks", entityId: null, creating: true } });
    const form = await screen.findByRole("form", { name: "Создание задачи" });

    const employer = within(form).getByLabelText("Заказчик") as HTMLInputElement;
    const author = within(form).getByLabelText("Автор") as HTMLInputElement;
    const initiator = within(form).getByLabelText("Инициатор") as HTMLInputElement;
    const status = within(form).getByLabelText("Статус") as HTMLInputElement;
    for (const field of [employer, author, initiator, status]) {
      expect(field.disabled).toBe(true);
      expect(field.getAttribute("aria-describedby")).toBeTruthy();
    }
    expect(employer.value).toBe("Ваша организация");
    expect(status.value).toBe("Черновик");
    expect(screen.getByText(/определяются автоматически/)).toBeTruthy();

    const system = within(form).getByLabelText("Система") as HTMLSelectElement;
    expect(system.value).toBe("system-1");
    expect(screen.getByText("Проект: Внедрение")).toBeTruthy();

    await user.type(within(form).getByLabelText("Краткое описание"), "Новая клиентская задача");
    await user.click(within(form).getByRole("button", { name: "Создать задачу" }));

    await waitFor(() => expect(harness.calls.createTask).toHaveLength(1));
    const request = harness.calls.createTask[0]!;
    expect(Object.keys(request).sort()).toEqual([...CLIENT_TASK_REQUEST_FIELDS].sort());
    expect(request.employerId).toBe(EMPLOYER_ID);
    expect(request.clientEmployeeId).toBe(CLIENT_EMPLOYEE_ID);
    expect(request.authorId).toBe(CLIENT_EMPLOYEE_ID);
    expect(request.initiatorId).toBe(CLIENT_EMPLOYEE_ID);
    expect(request.systemId).toBe("system-1");
    expect(request.projectId).toBe("project-1");
    expect(request.name).toBe("Новая клиентская задача");
    expect(request.requiredDate).toBeNull();
    expect(request.sourceLink).toBeNull();
    expect(await screen.findByText(/Задача создана/)).toBeTruthy();
    expect(harness.calls.loadTaskOptions[0]?.employerId).toBe(EMPLOYER_ID);

    const scope: ClientPortalScope = {
      employerId: EMPLOYER_ID,
      clientEmployeeId: CLIENT_EMPLOYEE_ID,
      canCreateTask: true,
    };
    expect(projectClientTaskOptions(scope, { ...TASK_OPTIONS, authorId: "another-employee" })).toEqual({ kind: "forbidden" });
    expect(projectClientTaskOptions(scope, TASK_OPTIONS)).toMatchObject({ kind: "ok" });
  });

  test("client validation blocks an empty short description and focuses the field", async () => {
    const user = userEvent.setup();
    const harness = makeApi();
    renderPortal(CLIENT_ACTOR, harness.api, { initialRoute: { workspace: "tasks", entityId: null, creating: true } });
    const form = await screen.findByRole("form", { name: "Создание задачи" });
    await user.click(within(form).getByRole("button", { name: "Создать задачу" }));

    const name = within(form).getByLabelText("Краткое описание") as HTMLInputElement;
    expect(await screen.findByText("Укажите краткое описание задачи.")).toBeTruthy();
    expect(name.getAttribute("aria-invalid")).toBe("true");
    expect(document.activeElement).toBe(name);
    expect(harness.calls.createTask).toEqual([]);
  });

  test("the request builder derives employer and defaults and never accepts an actor-supplied employer", () => {
    const scope: ClientPortalScope = {
      employerId: EMPLOYER_ID,
      clientEmployeeId: CLIENT_EMPLOYEE_ID,
      canCreateTask: true,
    };
    const request = buildClientTaskRequest(scope, TASK_OPTIONS, {
      ...EMPTY_CLIENT_TASK_DRAFT,
      systemId: "system-1",
      name: "  Задача  ",
      description: "  Текст  ",
      requiredDate: "2026-03-01",
      sourceLink: " https://example.test ",
    });
    expect(request).toEqual({
      employerId: EMPLOYER_ID,
      clientEmployeeId: CLIENT_EMPLOYEE_ID,
      authorId: CLIENT_EMPLOYEE_ID,
      initiatorId: CLIENT_EMPLOYEE_ID,
      systemId: "system-1",
      projectId: "project-1",
      name: "Задача",
      description: "Текст",
      requiredDate: "2026-03-01",
      sourceLink: "https://example.test",
    });
    expect(Object.keys(request).sort()).toEqual([...CLIENT_TASK_REQUEST_FIELDS].sort());
    expect(validateClientTaskDraft({ ...EMPTY_CLIENT_TASK_DRAFT, name: "x".repeat(101) }, TASK_OPTIONS.systems).name).toBeDefined();
    expect(validateClientTaskDraft({ ...EMPTY_CLIENT_TASK_DRAFT, name: "ok", requiredDate: "2026-02-31" }, TASK_OPTIONS.systems).requiredDate).toBeDefined();
  });

  test("a typed server refusal is displayed with its code and field error", async () => {
    const user = userEvent.setup();
    const harness = makeApi({
      createTask: async () => ({
        ok: false,
        code: "CLIENTPORTAL_POLICY_VIOLATION",
        message: "Сервер отклонил создание задачи.",
        fieldErrors: { name: "Описание отклонено сервером." },
      }),
    });
    renderPortal(CLIENT_ACTOR, harness.api, { initialRoute: { workspace: "tasks", entityId: null, creating: true } });
    const form = await screen.findByRole("form", { name: "Создание задачи" });
    await user.type(within(form).getByLabelText("Краткое описание"), "Задача");
    await user.click(within(form).getByRole("button", { name: "Создать задачу" }));

    const alert = await screen.findByRole("alert");
    expect(within(alert).getByText("Сервер отклонил создание задачи.")).toBeTruthy();
    expect(within(alert).getByText("CLIENTPORTAL_POLICY_VIOLATION")).toBeTruthy();
    expect(await screen.findByText("Описание отклонено сервером.")).toBeTruthy();
    expect(harness.calls.createTask).toHaveLength(1);
  });

  test("server defaults from another employer refuse the form without leaking systems", async () => {
    const harness = makeApi({
      taskOptions: { ...TASK_OPTIONS, employerId: OTHER_EMPLOYER_ID },
    });
    renderPortal(CLIENT_ACTOR, harness.api, { initialRoute: { workspace: "tasks", entityId: null, creating: true } });
    await screen.findByText("Доступ ограничен");
    expect(screen.queryByRole("form", { name: "Создание задачи" })).toBeNull();
    expect(bodyText()).not.toContain("Система 1");
    expect(bodyText()).not.toContain(OTHER_EMPLOYER_ID);
  });
});

// ---------------------------------------------------------------------------
// Projections, formatting and safety
// ---------------------------------------------------------------------------

describe("M-052 projections and safety", () => {
  test("project and LUVr projections keep exactly the approved client fields", () => {
    const project = projectClientProject(PROJECT);
    expect(project).not.toBeNull();
    expect(Object.keys(project!).sort()).toEqual([
      "contractLabel",
      "employerId",
      "id",
      "name",
      "responsibleName",
      "statusLabel",
    ]);
    expect(JSON.stringify(project)).not.toContain("999999");
    expect(JSON.stringify(project)).not.toContain("Секретный участник");
    expect(projectClientProject({ ...PROJECT, employerId: "" })).toBeNull();
    expect(projectClientTaskRow({ ...TASK, status: "Неизвестно" })).toBeNull();
    expect(projectClientTaskRow({ ...TASK, clientTimeMinutes: "45,5" })).toBeNull();

    const luvr = projectClientLuvr(LUVr);
    expect(Object.keys(luvr!).sort()).toEqual([
      "acceptancePeriodEnd",
      "acceptancePeriodStart",
      "date",
      "employerId",
      "id",
      "invoicedAmount",
      "number",
      "statusLabel",
    ]);
    expect(JSON.stringify(luvr)).not.toContain("999999.99");
  });

  test("display guards drop malformed and cross-employer rows", () => {
    const scope: ClientPortalScope = {
      employerId: EMPLOYER_ID,
      clientEmployeeId: CLIENT_EMPLOYEE_ID,
      canCreateTask: true,
    };
    const rows = projectVisibleRows(scope, [PROJECT, FOREIGN_PROJECT, { id: "broken" }], projectClientProject);
    expect(rows.map((row) => row.id)).toEqual(["project-1"]);
  });

  test("workspace links are native, keyboard-reachable and expose deep-link hrefs", async () => {
    const user = userEvent.setup();
    const harness = makeApi();
    renderPortal(CLIENT_ACTOR, harness.api, { initialRoute: route("projects") });
    const table = await screen.findByRole("table", { name: "Проекты клиента" });
    const nav = screen.getByRole("navigation", { name: "Разделы кабинета клиента" });
    const navLinks = within(nav).getAllByRole("link");
    navLinks[0]!.focus();
    expect(document.activeElement).toBe(navLinks[0]!);
    await user.tab();
    expect(document.activeElement).toBe(navLinks[1]!);

    const rowLink = within(table).getByRole("link", { name: "Внедрение" });
    expect(rowLink.getAttribute("href")).toBe("#/client/projects/project-1");
    rowLink.focus();
    await user.keyboard("{Enter}");
    expect(await screen.findByRole("region", { name: "Карточка проекта" })).toBeTruthy();
  });

  test("no component uses unsafe HTML, fetch or non-shell server imports", () => {
    const directory = new URL(".", import.meta.url);
    const files = readdirSync(directory).filter((name) => /\.(ts|tsx)$/u.test(name) && name !== "index.test.tsx");
    expect(files.length).toBeGreaterThan(5);
    for (const file of files) {
      const source = readFileSync(new URL(file, directory), "utf8");
      expect(source).not.toMatch(/dangerouslySetInnerHTML/u);
      expect(source).not.toMatch(/\.innerHTML\s*=/u);
      expect(source).not.toMatch(/document\.write/u);
      expect(source).not.toMatch(/\beval\s*\(/u);
      expect(source).not.toMatch(/\bfetch\s*\(/u);
      expect(source).not.toMatch(/XMLHttpRequest/u);
      const imports = [...source.matchAll(/from\s+["']([^"']+)["']/gu)].map((match) => match[1] ?? "");
      for (const specifier of imports) {
        if (specifier.startsWith(".")) continue;
        expect(["react", "@tanstack/react-query", "@sup/web/shell"]).toContain(specifier);
      }
    }
  });
});
