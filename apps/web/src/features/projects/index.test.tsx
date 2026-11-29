import { afterAll, afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { JSDOM } from "jsdom";
import { act } from "react";
import { QueryClient } from "@tanstack/react-query";
import type { ActorDto, IdentityPermission, IdentityRole } from "@sup/web/shell";
import {
  PROJECTS_AUDIT_MARKERS,
  ProjectsApiError,
  ProjectsWorkspace,
  type ChangeProjectStatusRequest,
  type ChangeRfcStatusRequest,
  type CreateProjectRequest,
  type CreateRfcRequest,
  type ProjectRecord,
  type ProjectsApi,
  type ProjectsAuditEvent,
  type ProjectsOptions,
  type RfcRecord,
} from "./index";

let dom: JSDOM;
let render: typeof import("@testing-library/react").render;
let cleanup: typeof import("@testing-library/react").cleanup;
let screen: typeof import("@testing-library/react").screen;
let within: typeof import("@testing-library/react").within;
let waitFor: typeof import("@testing-library/react").waitFor;
let fireEvent: typeof import("@testing-library/react").fireEvent;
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
  installGlobal("HTMLSelectElement", dom.window.HTMLSelectElement);
  installGlobal("Node", dom.window.Node);
  installGlobal("Event", dom.window.Event);
  installGlobal("KeyboardEvent", dom.window.KeyboardEvent);
  installGlobal("MouseEvent", dom.window.MouseEvent);
  installGlobal("MutationObserver", dom.window.MutationObserver);
  installGlobal("getComputedStyle", dom.window.getComputedStyle.bind(dom.window));
  installGlobal("requestAnimationFrame", dom.window.requestAnimationFrame.bind(dom.window));
  installGlobal("cancelAnimationFrame", dom.window.cancelAnimationFrame.bind(dom.window));
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

  const testingLibrary = await import("@testing-library/react");
  render = testingLibrary.render;
  cleanup = testingLibrary.cleanup;
  screen = testingLibrary.screen;
  within = testingLibrary.within;
  waitFor = testingLibrary.waitFor;
  fireEvent = testingLibrary.fireEvent;
  userEvent = (await import("@testing-library/user-event")).default;
}

await setupDom();

beforeEach(() => {
  dom.window.document.body.innerHTML = "";
});

afterEach(async () => {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  cleanup();
  for (const client of queryClients.splice(0)) client.clear();
  mock.restore();
});

afterAll(() => {
  if (ownsDom) dom.window.close();
  for (const [name, descriptor] of originalGlobalDescriptors) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else Reflect.deleteProperty(globalThis, name);
  }
});

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

function makeActor(
  roles: readonly IdentityRole[],
  permissions: readonly IdentityPermission[],
  kind: ActorDto["kind"] = "internal",
): ActorDto {
  return {
    id: `actor-${kind}-${roles[0] ?? "none"}`,
    kind,
    employerId: kind === "client" ? "c1" : "tenant-test",
    roles,
    permissions,
    projectAssignments: [],
  };
}

const MANAGER = makeActor(
  ["manager"],
  ["project:read", "project:update", "task:read", "task:update", "task:create"],
);
const ADMIN = makeActor(
  ["administrator"],
  ["project:read", "project:create", "project:update", "task:read", "task:create", "task:update", "user:manage"],
);
const VIEWER = makeActor(["viewer"], ["project:read", "task:read"]);
const CLIENT = makeActor(["client_member"], ["project:read", "task:read", "task:create"], "client");

function makeProject(overrides: Partial<ProjectRecord> & { readonly id: string; readonly name: string }): ProjectRecord {
  return {
    clientId: "c1",
    description: "Описание проекта",
    status: "ВРаботе",
    statusDate: "2026-01-10",
    posted: false,
    requiredDate: "2026-02-01",
    initialRequiredDate: null,
    signingDate: null,
    nextContactDate: null,
    contractId: null,
    contactPersonId: null,
    sourceCode: null,
    sourceUuid: null,
    version: "7",
    isDeleted: false,
    deletedAt: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-10T00:00:00.000Z",
    responsibleEmployeeId: "emp-1",
    systemIds: ["s1"],
    redactedFields: [],
    budget: { agreedHours: "120.00", prepaidHours: "0.00", controlEnabled: false },
    team: {
      projectId: overrides.id,
      assignments: [
        { role: "manager", employeeId: "emp-1", source: "project", systemId: null },
        { role: "programmer", employeeId: "emp-2", source: "project", systemId: null },
      ],
      managerEmployeeId: "emp-1",
      initiatorClientEmployeeId: "emp-3",
      executorEmployeeIds: ["emp-2"],
    },
    ...overrides,
  };
}

const PROJECT_ERP = makeProject({ id: "p1", name: "Внедрение ERP" });
const PROJECT_SUPPORT = makeProject({
  id: "p2",
  name: "Поддержка портала",
  clientId: "c2",
  status: "Новый",
  statusDate: "2026-01-05",
  requiredDate: "2026-01-15",
  version: "3",
});
const PROJECT_AUDIT = makeProject({
  id: "p3",
  name: "Аудит интеграции",
  status: "Закрыт",
  requiredDate: "2026-03-01",
  version: "9",
  posted: true,
});

function makeRfc(overrides: Partial<RfcRecord> & { readonly id: string; readonly name: string }): RfcRecord {
  return {
    clientId: "c1",
    projectId: "p1",
    systemId: "s1",
    description: "Описание RFC",
    status: "ВРаботе",
    statusDate: "2026-01-12",
    requiredDate: "2026-02-10",
    plannedDate: null,
    typeRfc: null,
    clientApproved: false,
    agreedHours: "8.00",
    workLines: [],
    version: "2",
    isDeleted: false,
    deletedAt: null,
    createdAt: "2026-01-11T00:00:00.000Z",
    updatedAt: "2026-01-12T00:00:00.000Z",
    responsibleEmployeeId: "emp-1",
    redactedFields: [],
    ...overrides,
  };
}

const RFC_INTEGRATION = makeRfc({ id: "r1", name: "Согласовать интеграцию" });
const RFC_FOREIGN = makeRfc({ id: "r2", name: "RFC другого проекта", projectId: "p2", clientId: "c2" });

const OPTIONS: ProjectsOptions = {
  clients: [
    { id: "c1", label: "ООО Ромашка" },
    { id: "c2", label: "АО Вектор" },
  ],
  systems: [
    { id: "s1", label: "1С:ERP" },
    { id: "s2", label: "Портал" },
  ],
  employees: [
    { id: "emp-1", label: "Иванов И.И." },
    { id: "emp-2", label: "Петров П.П." },
    { id: "emp-3", label: "Сидоров С.С." },
  ],
  contracts: [{ id: "contract-1", label: "Договор №1" }],
  organizations: [{ id: "org-1", label: "ООО Ромашка" }],
};

interface Harness {
  readonly api: ProjectsApi;
  readonly calls: {
    listProjects: number;
    getProject: string[];
    listRfcs: number;
    createProject: CreateProjectRequest[];
    changeProjectStatus: ChangeProjectStatusRequest[];
    createRfc: CreateRfcRequest[];
    changeRfcStatus: ChangeRfcStatusRequest[];
  };
  readonly state: { projects: ProjectRecord[]; rfcs: RfcRecord[] };
}

interface ApiOptions {
  readonly projects?: readonly ProjectRecord[];
  readonly rfcs?: readonly RfcRecord[];
  readonly listError?: Error;
  readonly statusError?: Error;
  readonly createError?: Error;
  readonly listProjects?: () => Promise<readonly ProjectRecord[]>;
}

function makeApi(options: ApiOptions = {}): Harness {
  const state = {
    projects: [...(options.projects ?? [PROJECT_ERP, PROJECT_SUPPORT, PROJECT_AUDIT])],
    rfcs: [...(options.rfcs ?? [RFC_INTEGRATION, RFC_FOREIGN])],
  };
  const calls: Harness["calls"] = {
    listProjects: 0,
    getProject: [],
    listRfcs: 0,
    createProject: [],
    changeProjectStatus: [],
    createRfc: [],
    changeRfcStatus: [],
  };

  const api: ProjectsApi = {
    listProjects: async () => {
      calls.listProjects += 1;
      if (options.listProjects) return options.listProjects();
      if (options.listError) throw options.listError;
      return state.projects;
    },
    getProject: async (projectId) => {
      calls.getProject.push(projectId);
      const found = state.projects.find((project) => project.id === projectId);
      if (!found) throw new ProjectsApiError("PROJECTSWORKSPACE_POLICY_VIOLATION", "not-found");
      return found;
    },
    listRfcs: async () => {
      calls.listRfcs += 1;
      return state.rfcs;
    },
    createProject: async (request) => {
      calls.createProject.push(request);
      if (options.createError) throw options.createError;
      const created = makeProject({
        id: "p-new",
        name: request.body.name,
        clientId: request.body.clientId,
        description: request.body.description ?? null,
        status: request.body.status ?? "Новый",
        statusDate: "2026-03-01",
        requiredDate: request.body.requiredDate,
        version: "1",
        systemIds: request.body.systemIds ?? [],
        responsibleEmployeeId: request.body.responsibleEmployeeId ?? null,
      });
      state.projects = [...state.projects, created];
      return created;
    },
    changeProjectStatus: async (request) => {
      calls.changeProjectStatus.push(request);
      if (options.statusError) throw options.statusError;
      const found = state.projects.find((project) => project.id === request.projectId);
      if (!found) throw new ProjectsApiError("PROJECTSWORKSPACE_POLICY_VIOLATION", "not-found");
      const updated: ProjectRecord = { ...found, status: request.body.status, version: String(Number(found.version) + 1) };
      state.projects = state.projects.map((project) => (project.id === found.id ? updated : project));
      return updated;
    },
    createRfc: async (request) => {
      calls.createRfc.push(request);
      const created = makeRfc({
        id: "r-new",
        name: request.body.name,
        projectId: request.body.projectId ?? null,
        systemId: request.body.systemId,
        status: request.body.status ?? "ВПостановке",
        version: "1",
      });
      state.rfcs = [...state.rfcs, created];
      return created;
    },
    changeRfcStatus: async (request) => {
      calls.changeRfcStatus.push(request);
      const found = state.rfcs.find((rfc) => rfc.id === request.rfcId);
      if (!found) throw new ProjectsApiError("PROJECTSWORKSPACE_POLICY_VIOLATION", "not-found");
      const updated: RfcRecord = { ...found, status: request.body.status };
      state.rfcs = state.rfcs.map((rfc) => (rfc.id === found.id ? updated : rfc));
      return updated;
    },
  };
  return { api, calls, state };
}

interface RenderOptions {
  readonly options?: ProjectsOptions;
  readonly onAudit?: (event: ProjectsAuditEvent) => void;
  readonly pageSize?: number;
  readonly initialProjectId?: string;
  readonly initialTab?: "project" | "rfc";
}

function renderWorkspace(actor: ActorDto, api: ProjectsApi, renderOptions: RenderOptions = {}) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: 0, refetchOnWindowFocus: false } },
  });
  queryClients.push(queryClient);
  const result = render(
    <ProjectsWorkspace
      actor={actor}
      api={api}
      queryClient={queryClient}
      options={renderOptions.options ?? OPTIONS}
      onAudit={renderOptions.onAudit}
      pageSize={renderOptions.pageSize}
      initialProjectId={renderOptions.initialProjectId}
      initialTab={renderOptions.initialTab}
    />,
  );
  return { ...result, queryClient };
}

async function openFirstProject(): Promise<void> {
  const openButton = await screen.findByRole("button", { name: "Открыть проект «Внедрение ERP»" });
  await userEvent.setup().click(openButton);
  await screen.findByRole("heading", { name: "Внедрение ERP" });
}

function statusBadgeText(): string {
  const region = screen.getByRole("region", { name: "Статус проекта" });
  return region.querySelector(".sup-badge")?.textContent ?? "";
}

// ---------------------------------------------------------------------------
// List rendering and markers
// ---------------------------------------------------------------------------

describe("M-068 project list", () => {
  test("renders permitted rows from the injected API and emits a payload-free mount marker", async () => {
    const audit = mock((_event: ProjectsAuditEvent) => undefined);
    const harness = makeApi();
    renderWorkspace(MANAGER, harness.api, { onAudit: audit });

    const table = await screen.findByRole("table", { name: "Проекты" });
    expect(within(table).getByText("Внедрение ERP")).toBeTruthy();
    expect(within(table).getByText("Поддержка портала")).toBeTruthy();
    expect(within(table).getAllByText("ООО Ромашка").length).toBe(2);
    expect(harness.calls.listProjects).toBe(1);

    await waitFor(() => {
      expect(audit.mock.calls.map(([event]) => event)).toContainEqual({
        marker: PROJECTS_AUDIT_MARKERS.mountList,
        outcome: "rendered",
      });
    });
    for (const [event] of audit.mock.calls) {
      expect(Object.keys(event).sort()).toEqual(["marker", "outcome"]);
      expect(JSON.stringify(event)).not.toContain("Внедрение");
    }
  });

  test("filters by status and client without another list request", async () => {
    const user = userEvent.setup();
    const harness = makeApi();
    renderWorkspace(MANAGER, harness.api, { pageSize: 10 });
    await screen.findByRole("table", { name: "Проекты" });

    await user.selectOptions(screen.getByLabelText("Статус"), "ВРаботе");
    expect(screen.getByText("Внедрение ERP")).toBeTruthy();
    expect(screen.queryByText("Поддержка портала")).toBeNull();
    expect(screen.getByText("Найдено проектов: 1")).toBeTruthy();

    await user.selectOptions(screen.getByLabelText("Статус"), "all");
    await user.selectOptions(screen.getByLabelText("Клиент"), "c2");
    expect(screen.getByText("Поддержка портала")).toBeTruthy();
    expect(screen.queryByText("Внедрение ERP")).toBeNull();
    expect(harness.calls.listProjects).toBe(1);
  });

  test("pages the filtered view and sorts by the canonical columns", async () => {
    const user = userEvent.setup();
    const harness = makeApi();
    renderWorkspace(MANAGER, harness.api, { pageSize: 2 });
    await screen.findByRole("table", { name: "Проекты" });

    expect(screen.getByText("Записи 1–2 из 3")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Следующая страница" }));
    expect(screen.getByText("Записи 3–3 из 3")).toBeTruthy();
    expect(screen.getByText("Аудит интеграции")).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Сортировать по «Наименование»" }));
    const rows = within(screen.getByRole("table", { name: "Проекты" })).getAllByRole("row");
    expect(rows[1]?.textContent).toContain("Аудит интеграции");
    expect(screen.getByText("Записи 1–2 из 3")).toBeTruthy();
  });
});

// ---------------------------------------------------------------------------
// Detail and RFC tab
// ---------------------------------------------------------------------------

describe("M-068 project detail", () => {
  test("opens a project with fields, team and linked RFCs from the injected API", async () => {
    const user = userEvent.setup();
    const harness = makeApi();
    renderWorkspace(MANAGER, harness.api);

    await openFirstProject();
    expect(harness.calls.getProject).toEqual(["p1"]);
    expect(screen.getAllByText("Иванов И.И.").length).toBeGreaterThan(0);
    expect(screen.getByText("Петров П.П.")).toBeTruthy();
    expect(screen.getByText("Хронология статусов")).toBeTruthy();
    expect(screen.getByText(/Текущий статус:/u)).toBeTruthy();
    expect(statusBadgeText()).toBe("В работе");

    await user.click(screen.getByRole("tab", { name: "RFC" }));
    expect(await screen.findByText("Согласовать интеграцию")).toBeTruthy();
    expect(screen.queryByText("RFC другого проекта")).toBeNull();
    expect(harness.calls.listRfcs).toBe(1);
  });

  test("supports keyboard navigation between the detail tabs", async () => {
    const user = userEvent.setup();
    const harness = makeApi();
    renderWorkspace(MANAGER, harness.api);

    const openButton = await screen.findByRole("button", { name: "Открыть проект «Внедрение ERP»" });
    openButton.focus();
    await user.keyboard("{Enter}");
    await screen.findByRole("heading", { name: "Внедрение ERP" });

    const projectTab = screen.getByRole("tab", { name: "Проект" });
    projectTab.focus();
    await user.keyboard("{ArrowRight}");
    expect(screen.getByRole("tab", { name: "RFC" }).getAttribute("aria-selected")).toBe("true");
    expect(await screen.findByRole("heading", { name: "RFC проекта" })).toBeTruthy();
  });
});

// ---------------------------------------------------------------------------
// Create flow
// ---------------------------------------------------------------------------

describe("M-068 create project", () => {
  test("submits exactly createProjectBody with client, name, date and systems", async () => {
    const user = userEvent.setup();
    const harness = makeApi();
    renderWorkspace(ADMIN, harness.api);
    await screen.findByRole("table", { name: "Проекты" });

    await user.click(screen.getByRole("button", { name: "Создать проект" }));
    await user.selectOptions(screen.getByLabelText("Клиент *"), "c1");
    await user.type(screen.getByLabelText("Наименование *"), "Новый проект");
    fireEvent.change(screen.getByLabelText("Требуемая дата *"), { target: { value: "2026-03-01" } });
    await user.type(screen.getByLabelText("Описание"), "Описание");
    await user.click(screen.getByLabelText("1С:ERP"));
    await user.click(screen.getByRole("button", { name: "Создать" }));

    await waitFor(() => expect(harness.calls.createProject.length).toBe(1));
    const request = harness.calls.createProject[0];
    expect(request?.body).toEqual({
      clientId: "c1",
      name: "Новый проект",
      description: "Описание",
      requiredDate: "2026-03-01",
      systemIds: ["s1"],
    });
    expect(typeof request?.idempotencyKey).toBe("string");
    expect(request?.idempotencyKey.length).toBeGreaterThan(0);
    expect(await screen.findByRole("heading", { name: "Новый проект" })).toBeTruthy();
  });

  test("blocks an incomplete create locally with a typed refusal and no API call", async () => {
    const user = userEvent.setup();
    const harness = makeApi();
    renderWorkspace(ADMIN, harness.api);
    await screen.findByRole("table", { name: "Проекты" });

    await user.click(screen.getByRole("button", { name: "Создать проект" }));
    await user.click(screen.getByRole("button", { name: "Создать" }));

    expect(await screen.findByText("PROJECTSWORKSPACE_INVALID_INPUT")).toBeTruthy();
    expect(screen.getByText("Выберите клиента проекта.")).toBeTruthy();
    expect(harness.calls.createProject.length).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// Status commit
// ---------------------------------------------------------------------------

describe("M-068 status action", () => {
  test("commits an allowed status with If-Match version and an idempotency key", async () => {
    const user = userEvent.setup();
    const audit = mock((_event: ProjectsAuditEvent) => undefined);
    const harness = makeApi();
    renderWorkspace(MANAGER, harness.api, { onAudit: audit });
    await openFirstProject();

    await user.selectOptions(screen.getByLabelText("Новый статус"), "Сдан");
    await user.click(screen.getByRole("button", { name: "Применить статус" }));

    await waitFor(() => expect(harness.calls.changeProjectStatus.length).toBe(1));
    const request = harness.calls.changeProjectStatus[0];
    expect(request?.projectId).toBe("p1");
    expect(request?.body.status).toBe("Сдан");
    expect(request?.expectedVersion).toBe("7");
    expect(typeof request?.idempotencyKey).toBe("string");
    expect(request?.idempotencyKey.length).toBeGreaterThan(0);

    await waitFor(() => expect(statusBadgeText()).toBe("Сдан"));
    await waitFor(() => {
      expect(audit.mock.calls.map(([event]) => event)).toContainEqual({
        marker: PROJECTS_AUDIT_MARKERS.commitStatus,
        outcome: "committed",
      });
    });
    for (const [event] of audit.mock.calls) {
      expect(Object.keys(event).sort()).toEqual(["marker", "outcome"]);
    }
  });

  test("rolls the optimistic status back on a typed server refusal", async () => {
    const user = userEvent.setup();
    const audit = mock((_event: ProjectsAuditEvent) => undefined);
    const harness = makeApi({
      statusError: new ProjectsApiError("PROJECTSWORKSPACE_POLICY_VIOLATION", "version-conflict"),
    });
    renderWorkspace(MANAGER, harness.api, { onAudit: audit });
    await openFirstProject();
    expect(statusBadgeText()).toBe("В работе");

    await user.selectOptions(screen.getByLabelText("Новый статус"), "Сдан");
    await user.click(screen.getByRole("button", { name: "Применить статус" }));

    await waitFor(() => expect(harness.calls.changeProjectStatus.length).toBe(1));
    expect(await screen.findByText("PROJECTSWORKSPACE_POLICY_VIOLATION")).toBeTruthy();
    await waitFor(() => expect(statusBadgeText()).toBe("В работе"));
    await waitFor(() => {
      expect(audit.mock.calls.map(([event]) => event)).toContainEqual({
        marker: PROJECTS_AUDIT_MARKERS.commitStatus,
        outcome: "rolled-back",
      });
    });
  });

  test("denies actions without permission, renders a typed refusal and performs no call", async () => {
    const user = userEvent.setup();
    const harness = makeApi();
    renderWorkspace(VIEWER, harness.api);
    await screen.findByRole("table", { name: "Проекты" });

    fireEvent.click(screen.getByRole("button", { name: "Создать проект" }));
    expect(await screen.findByText("PROJECTSWORKSPACE_POLICY_VIOLATION")).toBeTruthy();
    expect(screen.getByText("У вашей учётной записи нет разрешения на это действие.")).toBeTruthy();
    expect(harness.calls.createProject.length).toBe(0);

    await user.click(screen.getByRole("button", { name: "Открыть проект «Внедрение ERP»" }));
    await screen.findByRole("heading", { name: "Внедрение ERP" });
    fireEvent.click(screen.getByRole("button", { name: "Применить статус" }));
    expect(await screen.findByText("PROJECTSWORKSPACE_POLICY_VIOLATION")).toBeTruthy();
    expect(harness.calls.changeProjectStatus.length).toBe(0);
  });

  test("refuses RFC writes for a client actor without calling the API", async () => {
    const user = userEvent.setup();
    const harness = makeApi();
    renderWorkspace(CLIENT, harness.api);
    await screen.findByRole("table", { name: "Проекты" });
    await user.click(screen.getByRole("button", { name: "Открыть проект «Внедрение ERP»" }));
    await screen.findByRole("heading", { name: "Внедрение ERP" });
    await user.click(screen.getByRole("tab", { name: "RFC" }));
    await screen.findByRole("heading", { name: "RFC проекта" });

    fireEvent.click(screen.getByRole("button", { name: "Создать RFC" }));
    expect(await screen.findByText("PROJECTSWORKSPACE_POLICY_VIOLATION")).toBeTruthy();
    expect(harness.calls.createRfc.length).toBe(0);
    expect(harness.calls.changeRfcStatus.length).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// Async states
// ---------------------------------------------------------------------------

describe("M-068 async states", () => {
  test("shows the loading state while the list request is pending", async () => {
    const harness = makeApi({ listProjects: () => new Promise<readonly ProjectRecord[]>(() => undefined) });
    renderWorkspace(MANAGER, harness.api);
    expect(await screen.findAllByText("Загрузка проектов…")).not.toHaveLength(0);
  });

  test("shows the empty state for an empty permitted scope", async () => {
    const harness = makeApi({ projects: [] });
    renderWorkspace(MANAGER, harness.api);
    expect(await screen.findByText("Проекты не найдены.")).toBeTruthy();
  });

  test("shows the error state and retries the list request", async () => {
    const user = userEvent.setup();
    const harness = makeApi({ listError: new ProjectsApiError("PROJECTSWORKSPACE_POLICY_VIOLATION", "server") });
    renderWorkspace(MANAGER, harness.api);
    expect(await screen.findByText("Не удалось загрузить проекты.")).toBeTruthy();
    expect(screen.getByRole("alert")).toBeTruthy();
    expect(harness.calls.listProjects).toBe(1);
    await user.click(screen.getByRole("button", { name: "Повторить" }));
    await waitFor(() => expect(harness.calls.listProjects).toBe(2));
  });
});

// ---------------------------------------------------------------------------
// Source and marker hygiene
// ---------------------------------------------------------------------------

describe("M-068 source hygiene", () => {
  test("components never use a network primitive or raw HTML injection", () => {
    const files = [
      "index.tsx",
      "api.ts",
      "model.ts",
      "ProjectsWorkspace.tsx",
      "ProjectList.tsx",
      "ProjectDetail.tsx",
      "ProjectCreateForm.tsx",
      "RfcPanel.tsx",
      "ui.tsx",
      "styles.ts",
    ];
    for (const file of files) {
      const source = readFileSync(join(import.meta.dir, file), "utf8");
      expect(source).not.toMatch(/\bfetch\s*\(/u);
      expect(source).not.toMatch(/\baxios\b/u);
      expect(source).not.toMatch(/dangerouslySetInnerHTML/u);
    }
  });

  test("audit markers are exactly the two required payload-free strings", () => {
    expect(PROJECTS_AUDIT_MARKERS.mountList).toBe("[ProjectsWorkspace][ProjectsWorkspace][BLOCK_MOUNT_LIST]");
    expect(PROJECTS_AUDIT_MARKERS.commitStatus).toBe("[ProjectsWorkspace][ProjectDetail][BLOCK_COMMIT_STATUS]");
    expect(Object.keys(PROJECTS_AUDIT_MARKERS).sort()).toEqual(["commitStatus", "mountList"]);
  });
});
