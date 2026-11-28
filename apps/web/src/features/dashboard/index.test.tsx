import { afterAll, afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { act } from "react";
import { QueryClient } from "@tanstack/react-query";
import type { ActorDto, IdentityPermission, IdentityRole } from "@sup/web/shell";
import {
  CLIENT_TASK_COLUMNS,
  CLIENT_TASK_FIELD_NAMES,
  DEVELOPER_STATUS_FILTERS,
  DEVELOPER_TASK_COLUMNS,
  KANBAN_COLUMNS,
  MANAGER_KPI_METRICS,
  MANAGER_STATUS_FILTERS,
  MANAGER_TASK_COLUMNS,
  TASK_STATUS_LABELS,
  TASK_STATUS_NAMES,
  WORKBENCH_AUDIT_MARKERS,
  WorkbenchViewModel,
  buildGanttModel,
  buildKpiCards,
  computeKanbanTimeMinutes,
  createInitialGridState,
  evaluateDropTarget,
  formatDate,
  formatDecimal,
  getInternalRoleConfig,
  groupTasksByKanban,
  projectClientTask,
  resolveSelectedStatuses,
  resolveWorkbenchRole,
  type ClientTaskListRequest,
  type KanbanTransitionOutcome,
  type KanbanTransitionRequest,
  type KpiReading,
  type KpiRequest,
  type TaskListRequest,
  type TaskPage,
  type TaskStatus,
  type WorkbenchApi,
  type WorkbenchAuditEvent,
  type WorkbenchTaskPage,
  type WorkbenchTaskRow,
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
    // Another web test suite may have installed the shared JSDOM first; reuse it so
    // every suite renders into the same document that @testing-library/react bound to.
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
  installGlobal("DragEvent", dom.window.Event);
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
    employerId: "employer-test",
    roles,
    permissions,
    projectAssignments: [],
  };
}

const MANAGER = makeActor(["manager"], ["task:read", "task:update", "project:read"]);
const DEVELOPER = makeActor(["executor"], ["task:read", "task:update"]);
const FIRST_LINE = makeActor(["initiator"], ["task:read", "task:comment"]);
const CLIENT = makeActor(["client_member"], ["task:read", "project:read"], "client");

function makeTask(overrides: Partial<WorkbenchTaskRow> & { readonly id: string; readonly number: string }): WorkbenchTaskRow {
  return {
    version: "1",
    name: "Проверить выгрузку",
    status: "ВРаботе",
    priority: "Нормальный",
    urgent: false,
    typeLabel: "Ошибка",
    requiredDate: "2026-01-20T00:00:00.000Z",
    requiredClientDate: "2026-01-25T00:00:00.000Z",
    createdAt: "2026-01-05T00:00:00.000Z",
    appealDate: null,
    executorHandoverDate: "2026-01-06T00:00:00.000Z",
    executionDate: "2026-01-15T00:00:00.000Z",
    acceptanceDate: "2026-01-18T00:00:00.000Z",
    clientHandoverDate: null,
    billingDate: null,
    testApprovalDate: null,
    decisionDate: null,
    cancelDate: null,
    plannedExecutorMinutes: "120",
    plannedResponsibleMinutes: "60",
    actualExecutorMinutes: "30",
    actualResponsibleMinutes: "45",
    actualAuthorMinutes: "15",
    clientTimeMinutes: "90",
    executorId: "emp-1",
    responsibleId: "emp-2",
    initiatorId: "emp-3",
    authorId: "emp-1",
    clientId: "client-1",
    projectId: "project-1",
    systemId: null,
    basisId: "rfc-1",
    basisLabel: "RFC-1",
    basisStatusLabel: "В работе",
    basisRequiredDate: "2026-01-30T00:00:00.000Z",
    releaseLabel: null,
    finalComment: null,
    description: "Описание",
    descriptionForTask: "Описание для исполнителя",
    timesheetLabel: null,
    payslipLabel: null,
    responsiblePayslipLabel: null,
    authorPayslipLabel: null,
    executorName: "Исполнитель",
    responsibleName: "Ответственный",
    initiatorName: "Инициатор",
    authorName: "Автор",
    clientName: "Клиент",
    projectName: "Проект",
    systemName: null,
    permissions: { canTransition: true },
    allowedTransitionStatuses: ["Проверена"],
    ...overrides,
  };
}

const TASK_IN_WORK = makeTask({ id: "t1", number: "100", status: "ВРаботе" });
const TASK_VERIFIED = makeTask({
  id: "t2",
  number: "101",
  status: "Проверена",
  name: "Согласовать макет",
  allowedTransitionStatuses: ["ВРаботе"],
});

const MANAGER_READINGS: readonly KpiReading[] = Object.freeze(
  MANAGER_KPI_METRICS.map((metric) => {
    if (metric.id === "manager.kanban.totalTasks") return { metricId: metric.id, value: "1234" };
    if (metric.id === "manager.kanban.planHours") return { metricId: metric.id, value: "1234.5" };
    if (metric.id === "manager.efficiency.fact") return { metricId: metric.id, value: "37.505" };
    if (metric.id === "manager.client.plan") return { metricId: metric.id, value: "0.00" };
    if (metric.id === "manager.vacation.days") return { metricId: metric.id, value: "12" };
    return { metricId: metric.id, value: "10.00" };
  }),
);

interface ApiHarness {
  readonly api: WorkbenchApi;
  readonly calls: {
    readonly listTasks: TaskListRequest[];
    readonly listBoardTasks: TaskListRequest[];
    readonly listTimelineTasks: TaskListRequest[];
    readonly loadKpis: KpiRequest[];
    readonly listClientTasks: ClientTaskListRequest[];
    readonly requestTransition: KanbanTransitionRequest[];
  };
  readonly state: { tasks: WorkbenchTaskRow[] };
}

function makeApi(options: {
  readonly tasks?: readonly WorkbenchTaskRow[];
  readonly kpis?: readonly KpiReading[];
  readonly clientRows?: readonly unknown[];
  readonly total?: number;
  readonly transition?: (request: KanbanTransitionRequest) => Promise<KanbanTransitionOutcome>;
  readonly listTasks?: (request: TaskListRequest) => Promise<WorkbenchTaskPage>;
} = {}): ApiHarness {
  const state = { tasks: [...(options.tasks ?? [TASK_IN_WORK, TASK_VERIFIED])] };
  const calls: ApiHarness["calls"] = {
    listTasks: [],
    listBoardTasks: [],
    listTimelineTasks: [],
    loadKpis: [],
    listClientTasks: [],
    requestTransition: [],
  };

  const api: WorkbenchApi = {
    listTasks: async (request) => {
      calls.listTasks.push(request);
      if (options.listTasks) return options.listTasks(request);
      return {
        rows: state.tasks,
        total: options.total ?? state.tasks.length,
        page: request.page,
        pageSize: request.pageSize,
      } satisfies TaskPage<WorkbenchTaskRow>;
    },
    listBoardTasks: async (request) => {
      calls.listBoardTasks.push(request);
      return state.tasks;
    },
    listTimelineTasks: async (request) => {
      calls.listTimelineTasks.push(request);
      return state.tasks;
    },
    loadKpis: async (request) => {
      calls.loadKpis.push(request);
      return options.kpis ?? MANAGER_READINGS;
    },
    listClientTasks: async (request) => {
      calls.listClientTasks.push(request);
      const rows = (options.clientRows ?? [
        {
          id: "c1",
          number: "C-1",
          name: "Клиентская задача",
          clientTimeMinutes: "45",
          initiatorName: "Клиентский инициатор",
          status: "ВРаботе" as TaskStatus,
        },
      ]) as readonly never[];
      return { rows, total: rows.length, page: request.page, pageSize: request.pageSize };
    },
    requestTransition: async (request) => {
      calls.requestTransition.push(request);
      if (options.transition) return options.transition(request);
      const current = state.tasks.find((task) => task.id === request.taskId);
      if (!current) {
        return { ok: false, code: "WORKBENCHUI_POLICY_VIOLATION", message: "Задача не найдена." };
      }
      const updated: WorkbenchTaskRow = { ...current, status: request.toStatus };
      state.tasks = state.tasks.map((task) => (task.id === request.taskId ? updated : task));
      return { ok: true, task: updated };
    },
  };
  return { api, calls, state };
}

interface RenderOptions {
  readonly employeeId?: string | null;
  readonly initialTab?: "grid" | "kanban" | "gantt";
  readonly onAudit?: (event: WorkbenchAuditEvent) => void;
  readonly pageSize?: number;
}

function renderWorkbench(actor: ActorDto | null, api: WorkbenchApi, options: RenderOptions = {}) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: 0, refetchOnWindowFocus: false } },
  });
  queryClients.push(queryClient);
  const result = render(
    <WorkbenchViewModel
      actor={actor}
      employeeId={options.employeeId === undefined ? "emp-1" : options.employeeId}
      api={api}
      queryClient={queryClient}
      onAudit={options.onAudit}
      initialTab={options.initialTab}
      pageSize={options.pageSize}
    />,
  );
  return { ...result, queryClient };
}

function column(columnId: string): HTMLElement {
  const element = dom.window.document.querySelector(`[data-column-id="${columnId}"]`);
  if (!(element instanceof dom.window.HTMLElement)) throw new Error(`column ${columnId} not found`);
  return element;
}

async function openKanban(actor: ActorDto, api: WorkbenchApi, options: RenderOptions = {}) {
  const view = renderWorkbench(actor, api, { ...options, initialTab: "kanban" });
  await screen.findByRole("list", { name: "Задачи в колонке «В работе»" });
  return view;
}

// ---------------------------------------------------------------------------
// Role precedence
// ---------------------------------------------------------------------------

describe("M-050 role precedence: Developer → Manager → Client → First-line", () => {
  test("overlapping roles resolve in the approved order", () => {
    const executorAndManager = makeActor(
      ["executor", "manager"],
      ["task:read", "task:update", "project:read"],
    );
    expect(resolveWorkbenchRole({ actor: executorAndManager, employeeId: "emp-1" })).toMatchObject({
      ok: true,
      role: "developer",
    });

    const managerAndSupport = makeActor(
      ["manager", "initiator"],
      ["task:read", "project:read", "task:comment"],
    );
    expect(resolveWorkbenchRole({ actor: managerAndSupport, employeeId: "emp-1" })).toMatchObject({
      ok: true,
      role: "manager",
    });

    const responsibleAndSupport = makeActor(
      ["responsible", "curator"],
      ["task:read", "task:update", "task:comment"],
    );
    expect(resolveWorkbenchRole({ actor: responsibleAndSupport, employeeId: "emp-1" })).toMatchObject({
      ok: true,
      role: "developer",
    });
    expect(resolveWorkbenchRole({ actor: FIRST_LINE, employeeId: "emp-1" })).toMatchObject({
      ok: true,
      role: "first-line",
    });
    expect(resolveWorkbenchRole({ actor: CLIENT, employeeId: null })).toMatchObject({
      ok: true,
      role: "client",
      employeeId: null,
    });
  });

  test("roles without a dashboard or without task:read fail closed with typed reasons", () => {
    const administrator = makeActor(["administrator"], ["task:read", "user:manage"]);
    expect(resolveWorkbenchRole({ actor: administrator, employeeId: "emp-1" })).toEqual({
      ok: false,
      code: "WORKBENCHUI_POLICY_VIOLATION",
      reason: "no-workbench-role",
    });
    const auditor = makeActor(["auditor"], ["task:read", "payroll:read"]);
    expect(resolveWorkbenchRole({ actor: auditor, employeeId: "emp-1" })).toEqual({
      ok: false,
      code: "WORKBENCHUI_POLICY_VIOLATION",
      reason: "no-workbench-role",
    });
    const managerWithoutRead = makeActor(["manager"], ["project:read"]);
    expect(resolveWorkbenchRole({ actor: managerWithoutRead, employeeId: "emp-1" })).toEqual({
      ok: false,
      code: "WORKBENCHUI_POLICY_VIOLATION",
      reason: "missing-permission",
    });
    expect(resolveWorkbenchRole({ actor: null, employeeId: "emp-1" })).toEqual({
      ok: false,
      code: "WORKBENCHUI_POLICY_VIOLATION",
      reason: "unauthenticated",
    });
  });

  test("invalid actors and a missing employee crosswalk never expose a workbench", () => {
    const invalid = { ...MANAGER, roles: "manager" } as unknown as ActorDto;
    expect(resolveWorkbenchRole({ actor: invalid, employeeId: "emp-1" })).toEqual({
      ok: false,
      code: "WORKBENCHUI_INVALID_INPUT",
      reason: "invalid-actor",
    });
    expect(resolveWorkbenchRole({ actor: MANAGER })).toEqual({
      ok: false,
      code: "WORKBENCHUI_INVALID_INPUT",
      reason: "missing-employee",
    });
  });

  test("the rendered workspace follows the resolved role", async () => {
    const multiRole = makeActor(["executor", "manager"], ["task:read", "task:update", "project:read"]);
    const harness = makeApi();
    renderWorkbench(multiRole, harness.api);

    expect(screen.getByRole("heading", { level: 1, name: "Задачи разработчика" })).toBeTruthy();
    await waitFor(() => expect(harness.calls.listTasks.length).toBeGreaterThan(0));
    const request = harness.calls.listTasks[0]!;
    expect(request.role).toBe("developer");
    expect(request.executorScope).toBe("current");
    expect(request.employeeId).toBe("emp-1");
    expect(screen.queryByRole("button", { name: "Канбан" })).toBeNull();
  });

  test("a missing employee crosswalk renders a typed refusal instead of every executor's tasks", () => {
    const harness = makeApi();
    renderWorkbench(MANAGER, harness.api, { employeeId: null });
    expect(screen.getByRole("heading", { level: 1, name: "Рабочее место недоступно" })).toBeTruthy();
    expect(screen.getByText("WORKBENCHUI_INVALID_INPUT")).toBeTruthy();
    expect(harness.calls.listTasks).toEqual([]);
    expect(harness.calls.loadKpis).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Grid: grouped developer filters, default scope, manager order, pagination
// ---------------------------------------------------------------------------

describe("M-050 task grid filters and default scope", () => {
  test("developer defaults to the grouped 'В работе' filter and the current-executor scope", async () => {
    const harness = makeApi({ tasks: [TASK_IN_WORK] });
    renderWorkbench(DEVELOPER, harness.api, { initialTab: "grid" });

    await waitFor(() => expect(harness.calls.listTasks.length).toBeGreaterThan(0));
    const request = harness.calls.listTasks[0]!;
    expect(request.statuses).toEqual(["ВРаботе", "Выполняется"]);
    expect(request.executorScope).toBe("current");
    expect(createInitialGridState("developer")).toEqual({
      selectedFilterIds: ["in-work"],
      search: "",
      sort: { columnId: "number", direction: "asc" },
      page: 1,
      executorScope: "current",
    });

    const filters = screen.getByRole("group", { name: "Статусы задач" });
    const checkboxes = within(filters).getAllByRole("checkbox");
    expect(checkboxes.map((box) => box.parentElement?.textContent?.trim())).toEqual(
      DEVELOPER_STATUS_FILTERS.map((filter) => filter.label),
    );
    expect(checkboxes[0]!.getAttribute("aria-checked")).not.toBe("true");
    expect((checkboxes[0] as HTMLInputElement).checked).toBe(true);
    expect((checkboxes[1] as HTMLInputElement).checked).toBe(false);
    expect(screen.getByRole("button", { name: "Мои задачи" }).getAttribute("aria-pressed")).toBe("true");
  });

  test("selecting the developer 'Отклонена' group adds its three statuses after the in-work group", async () => {
    const user = userEvent.setup();
    const harness = makeApi({ tasks: [TASK_IN_WORK] });
    renderWorkbench(DEVELOPER, harness.api, { initialTab: "grid" });
    await waitFor(() => expect(harness.calls.listTasks.length).toBeGreaterThan(0));

    await user.click(screen.getByRole("checkbox", { name: "Отклонена" }));
    await waitFor(() => {
      const last = harness.calls.listTasks.at(-1)!;
      expect(last.statuses).toEqual(["ВРаботе", "Выполняется", "Аннулирована", "Черновик", "ТребуютсяУточнения"]);
    });
  });

  test("manager filters keep the form order and start with no status preselection", async () => {
    const harness = makeApi({ tasks: [TASK_IN_WORK] });
    renderWorkbench(MANAGER, harness.api, { initialTab: "grid" });
    await waitFor(() => expect(harness.calls.listTasks.length).toBeGreaterThan(0));

    expect(harness.calls.listTasks[0]!.statuses).toEqual([]);
    const filters = screen.getByRole("group", { name: "Статусы задач" });
    const checkboxes = within(filters).getAllByRole("checkbox");
    expect(checkboxes.map((box) => box.parentElement?.textContent?.trim())).toEqual(
      MANAGER_STATUS_FILTERS.map((filter) => filter.label),
    );
    expect(checkboxes.every((box) => !(box as HTMLInputElement).checked)).toBe(true);
    expect(MANAGER_STATUS_FILTERS.map((filter) => filter.label)).toEqual([
      "Постановка",
      "Уточнение",
      "Тестирование",
      "В работе",
      "Проверена",
      "У клиента",
      "Одобрена",
      "Сделано",
      "Черновик",
      "Закрыто",
      "Аннулирована",
    ]);
  });

  test("first-line is pinned to the placement status and cannot change the status filter", async () => {
    const harness = makeApi({ tasks: [TASK_IN_WORK] });
    renderWorkbench(FIRST_LINE, harness.api, { initialTab: "grid" });
    await waitFor(() => expect(harness.calls.listTasks.length).toBeGreaterThan(0));

    expect(harness.calls.listTasks[0]!.statuses).toEqual(["ПостановкаЗадачи"]);
    const filters = screen.getByRole("group", { name: "Статусы задач" });
    expect(within(filters).queryAllByRole("checkbox")).toEqual([]);
    expect(within(filters).getByText("Постановка задачи")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Мои задачи" })).toBeNull();
  });

  test("sorting toggles the request direction and announces aria-sort", async () => {
    const user = userEvent.setup();
    const harness = makeApi({ tasks: [TASK_IN_WORK] });
    renderWorkbench(MANAGER, harness.api, { initialTab: "grid" });
    await screen.findByRole("table", { name: "Список задач" });

    const numberHeader = screen.getByRole("columnheader", { name: "Номер" });
    expect(numberHeader.getAttribute("aria-sort")).toBe("ascending");
    await user.click(screen.getByRole("button", { name: "Сортировать по «Номер»" }));
    await waitFor(() => {
      const last = harness.calls.listTasks.at(-1)!;
      expect(last.sort).toEqual({ columnId: "number", direction: "desc" });
    });
    expect(screen.getByRole("columnheader", { name: "Номер" }).getAttribute("aria-sort")).toBe("descending");
  });

  test("pagination reports the server total and requests the next page", async () => {
    const user = userEvent.setup();
    const harness = makeApi({ tasks: [TASK_IN_WORK, TASK_VERIFIED], total: 57 });
    renderWorkbench(MANAGER, harness.api, { initialTab: "grid", pageSize: 20 });
    await screen.findByText("Записи 1–20 из 57");

    await user.click(screen.getByRole("button", { name: "Следующая страница" }));
    await waitFor(() => expect(harness.calls.listTasks.at(-1)?.page).toBe(2));
  });

  test("manager and developer column sets are the exact form-derived catalogues", () => {
    expect(DEVELOPER_TASK_COLUMNS.map((column) => column.label)).toEqual([
      "Номер",
      "Время план",
      "Время факт",
      "Дата передачи исполнителю",
      "Требуемая дата",
      "Дата исполнения",
      "Приоритет",
      "Срочная",
      "Краткое описание",
      "ОписаниеПроблемы",
      "Описание для Исполнителя",
      "Ответственный",
      "Расчетный лист исполнителя",
      "Система",
      "Статус",
      "Биллинговая дата",
      "ДатаПриемки",
    ]);
    expect(DEVELOPER_TASK_COLUMNS).toHaveLength(17);
    expect(MANAGER_TASK_COLUMNS).toHaveLength(31);
    expect(MANAGER_TASK_COLUMNS.slice(0, 3).map((column) => column.label)).toEqual([
      "!",
      "Срочная",
      "Тр. дата Клиент",
    ]);
    expect(CLIENT_TASK_COLUMNS.map((column) => column.label)).toEqual([
      "Номер",
      "Клиентское время",
      "Краткое описание",
      "Инициатор",
      "Статус",
    ]);
  });
});

// ---------------------------------------------------------------------------
// Kanban
// ---------------------------------------------------------------------------

describe("M-050 eleven-column Kanban", () => {
  test("the canonical column order is exactly the dump's ПоследовательностьКолонок", () => {
    expect(KANBAN_COLUMNS.map((column) => column.id)).toEqual([
      "draft",
      "placement",
      "clarification",
      "in-work",
      "testing",
      "verified",
      "at-client",
      "test-approved",
      "done",
      "closed",
      "cancelled",
    ]);
    expect(KANBAN_COLUMNS.map((column) => column.label)).toEqual([
      "Черновик",
      "Постановка",
      "Требуются уточнения",
      "В работе",
      "Тестирование",
      "Проверена",
      "У клиента",
      "Одобрена на тесте",
      "Сделано",
      "Закрыто",
      "Аннулирована",
    ]);
    expect(KANBAN_COLUMNS.find((column) => column.id === "in-work")?.statuses).toEqual([
      "ВРаботе",
      "Выполняется",
    ]);
    expect(groupTasksByKanban([TASK_IN_WORK]).map((view) => view.tasks.length)).toEqual([
      0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0,
    ]);
  });

  test("the rendered board shows all eleven columns in order", async () => {
    const harness = makeApi();
    const view = await openKanban(MANAGER, harness.api);
    const columns = Array.from(view.container.querySelectorAll("[data-column-id]"));
    expect(columns).toHaveLength(11);
    expect(columns.map((element) => element.getAttribute("data-column-id"))).toEqual(
      KANBAN_COLUMNS.map((column) => column.id),
    );
    for (const definition of KANBAN_COLUMNS) {
      expect(within(column(definition.id)).getByRole("heading", { level: 3 })).toBeTruthy();
    }
  });

  test("a drag to an allowed column sends the typed intent and commits the move", async () => {
    const audit = mock((_event: WorkbenchAuditEvent) => undefined);
    const harness = makeApi({ tasks: [TASK_IN_WORK] });
    await openKanban(MANAGER, harness.api, { onAudit: audit });

    const card = within(column("in-work")).getByRole("listitem", { name: "Задача 100" });
    fireEvent.dragStart(card);
    fireEvent.drop(column("verified"));

    await waitFor(() => expect(harness.calls.requestTransition).toHaveLength(1));
    expect(harness.calls.requestTransition[0]).toEqual({
      taskId: "t1",
      columnId: "verified",
      fromStatus: "ВРаботе",
      toStatus: "Проверена",
      expectedVersion: "1",
    });
    await waitFor(() => {
      expect(within(column("verified")).getByRole("listitem", { name: "Задача 100" })).toBeTruthy();
    });
    expect(within(column("in-work")).queryByRole("listitem", { name: "Задача 100" })).toBeNull();
    expect(audit.mock.calls.map(([event]) => event)).toContainEqual({
      marker: WORKBENCH_AUDIT_MARKERS.requestTransition,
      outcome: "requested",
    });
    expect(audit.mock.calls.map(([event]) => event)).toContainEqual({
      marker: WORKBENCH_AUDIT_MARKERS.requestTransition,
      outcome: "committed",
    });
  });

  test("a locally disallowed drop is rejected visually without calling the server", async () => {
    const audit = mock((_event: WorkbenchAuditEvent) => undefined);
    const forbidden = makeTask({
      id: "t3",
      number: "102",
      permissions: { canTransition: true },
      allowedTransitionStatuses: ["Проверена"],
    });
    const harness = makeApi({ tasks: [forbidden] });
    await openKanban(MANAGER, harness.api, { onAudit: audit });

    fireEvent.dragStart(within(column("in-work")).getByRole("listitem", { name: "Задача 102" }));
    fireEvent.drop(column("done"));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("WORKBENCHUI_POLICY_VIOLATION");
    expect(alert.textContent).toContain("не разрешён сервером");
    expect(column("done").getAttribute("data-rejected")).toBe("true");
    expect(harness.calls.requestTransition).toEqual([]);
    expect(within(column("in-work")).getByRole("listitem", { name: "Задача 102" })).toBeTruthy();
    expect(audit.mock.calls.map(([event]) => event)).toContainEqual({
      marker: WORKBENCH_AUDIT_MARKERS.requestTransition,
      outcome: "rejected",
    });
  });

  test("a server typed refusal rolls the optimistic move back and displays the domain error", async () => {
    let resolveTransition: ((outcome: KanbanTransitionOutcome) => void) | undefined;
    const pending = new Promise<KanbanTransitionOutcome>((resolve) => {
      resolveTransition = resolve;
    });
    const audit = mock((_event: WorkbenchAuditEvent) => undefined);
    const harness = makeApi({ tasks: [TASK_IN_WORK], transition: () => pending });
    await openKanban(MANAGER, harness.api, { onAudit: audit });

    fireEvent.dragStart(within(column("in-work")).getByRole("listitem", { name: "Задача 100" }));
    fireEvent.drop(column("verified"));

    // Optimistic move is visible while the server call is pending.
    await waitFor(() => {
      expect(within(column("verified")).getByRole("listitem", { name: "Задача 100" })).toBeTruthy();
    });
    expect(within(column("verified")).getByRole("listitem", { name: "Задача 100" }).getAttribute("aria-busy")).toBe("true");

    await act(async () => {
      resolveTransition?.({ ok: false, code: "WORKBENCHUI_POLICY_VIOLATION", message: "Задача проведена: переход запрещён." });
      await pending;
    });

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Задача проведена: переход запрещён.");
    expect(alert.textContent).toContain("WORKBENCHUI_POLICY_VIOLATION");
    await waitFor(() => {
      expect(within(column("in-work")).getByRole("listitem", { name: "Задача 100" })).toBeTruthy();
    });
    expect(within(column("verified")).queryByRole("listitem", { name: "Задача 100" })).toBeNull();
    expect(audit.mock.calls.map(([event]) => event)).toContainEqual({
      marker: WORKBENCH_AUDIT_MARKERS.requestTransition,
      outcome: "rolled-back",
    });
  });

  test("the Kanban card time uses the dump's per-status expression", () => {
    expect(computeKanbanTimeMinutes(TASK_IN_WORK)).toBe("195");
    expect(computeKanbanTimeMinutes(TASK_VERIFIED)).toBe("90");
    expect(computeKanbanTimeMinutes({ ...TASK_IN_WORK, status: "Сделано" })).toBe("90");
    expect(computeKanbanTimeMinutes({ ...TASK_IN_WORK, status: "Создана" as TaskStatus })).toBe("0");
  });
});

// ---------------------------------------------------------------------------
// Gantt
// ---------------------------------------------------------------------------

describe("M-050 read-only Gantt", () => {
  test("renders planned bars and authored milestones with zoom", async () => {
    const user = userEvent.setup();
    const harness = makeApi({ tasks: [TASK_IN_WORK] });
    renderWorkbench(MANAGER, harness.api, { initialTab: "gantt" });

    const bar = await screen.findByRole("img", {
      name: /Задача 100: Проверить выгрузку, с 06\.01\.2026 по 20\.01\.2026/u,
    });
    expect(bar).toBeTruthy();
    expect(bar.getAttribute("style")).toContain("width");
    const weekWidth = (bar as HTMLElement).style.width;

    await user.click(screen.getByRole("button", { name: "День" }));
    const dayWidth = (screen.getByRole("img", { name: /Задача 100/u }) as HTMLElement).style.width;
    expect(dayWidth).not.toBe(weekWidth);
    expect(parseInt(dayWidth, 10)).toBeGreaterThan(parseInt(weekWidth, 10));

    const milestone = screen.getByRole("img", { name: "Требуемая дата: 20.01.2026" });
    expect(milestone).toBeTruthy();
  });

  test("the accessible fallback table lists every task and milestone", async () => {
    const user = userEvent.setup();
    const harness = makeApi({ tasks: [TASK_IN_WORK] });
    renderWorkbench(MANAGER, harness.api, { initialTab: "gantt" });
    await screen.findByRole("group", { name: "Диаграмма Ганта задач: плановые и требуемые даты" });

    await user.click(screen.getByText("Доступное представление диаграммы"));
    const table = screen.getByRole("table", { name: "Доступный список задач диаграммы Ганта" });
    expect(within(table).getByText("100 · Проверить выгрузку")).toBeTruthy();
    expect(within(table).getByText(/Требуемая дата: 20\.01\.2026/u)).toBeTruthy();
    expect(within(table).getByText("06.01.2026")).toBeTruthy();
    expect(within(table).getByText("20.01.2026")).toBeTruthy();
  });

  test("the Gantt model uses only authored lifecycle dates", () => {
    const model = buildGanttModel([TASK_IN_WORK]);
    expect(model).toHaveLength(1);
    expect(model[0]!.startDate).toBe("2026-01-06");
    expect(model[0]!.endDate).toBe("2026-01-20");
    expect(model[0]!.milestones.map((milestone) => milestone.label)).toContain("Требуемая дата");
    expect(model[0]!.milestones.map((milestone) => milestone.label)).toContain("ДатаПриемки");
    expect(formatDate("2026-01-20T00:00:00.000Z")).toBe("20.01.2026");
  });
});

// ---------------------------------------------------------------------------
// KPI cards
// ---------------------------------------------------------------------------

describe("M-050 KPI cards", () => {
  test("manager metrics use the authored set and exact decimal formatting", async () => {
    const harness = makeApi();
    renderWorkbench(MANAGER, harness.api, { initialTab: "grid" });
    await waitFor(() => expect(harness.calls.loadKpis.length).toBeGreaterThan(0));

    await waitFor(() => expect(screen.getAllByRole("article")).toHaveLength(MANAGER_KPI_METRICS.length));
    const totalTasks = screen.getByRole("article", { name: "Всего задач" });
    expect(totalTasks.textContent).toContain("1\u00A0234");
    const plan = screen.getByRole("article", { name: "План" });
    expect(plan.textContent).toContain("1\u00A0234,50");
    const efficiency = screen.getByRole("article", { name: "Процент эффектиности времени факт" });
    expect(efficiency.textContent).toContain("37,51");
    const zero = screen.getByRole("article", { name: "Время клиента план" });
    expect(zero.textContent).toContain("0");
    expect(zero.textContent).not.toContain("0,00");
  });

  test("unknown server metrics are ignored and the build marker has fixed fields only", async () => {
    const audit = mock((_event: WorkbenchAuditEvent) => undefined);
    const readings = [...MANAGER_READINGS, { metricId: "invented.metric", value: "999" }];
    const harness = makeApi({ kpis: readings });
    const cards = buildKpiCards("manager", readings);
    expect(cards).toHaveLength(MANAGER_KPI_METRICS.length);
    expect(cards.some((card) => card.id === "invented.metric")).toBe(false);

    renderWorkbench(MANAGER, harness.api, { initialTab: "grid", onAudit: audit });
    await waitFor(() =>
      expect(audit.mock.calls.map(([event]) => event)).toContainEqual({
        marker: WORKBENCH_AUDIT_MARKERS.buildKpi,
        outcome: "built",
      }),
    );
    for (const [event] of audit.mock.calls) {
      expect(Object.keys(event).sort()).toEqual(["marker", "outcome"]);
    }
    expect(JSON.stringify(audit.mock.calls)).not.toContain("1234");
  });

  test("developer and client workbenches define no KPI block", async () => {
    const developerApi = makeApi();
    const developerView = renderWorkbench(DEVELOPER, developerApi.api, { initialTab: "grid" });
    await screen.findByRole("table");
    expect(screen.queryByRole("heading", { name: "Показатели" })).toBeNull();
    expect(developerApi.calls.loadKpis).toEqual([]);
    developerView.unmount();

    const clientApi = makeApi();
    renderWorkbench(CLIENT, clientApi.api, { initialTab: "grid" });
    await screen.findByRole("table");
    expect(screen.queryByRole("heading", { name: "Показатели" })).toBeNull();
    expect(clientApi.calls.loadKpis).toEqual([]);
  });

  test("formatDecimal follows the dump's scale and zero rules", () => {
    expect(formatDecimal("1234.5", 2)).toBe("1\u00A0234,50");
    expect(formatDecimal("0.00", 2)).toBe("0");
    expect(formatDecimal("0", 2)).toBe("0");
    expect(formatDecimal("37.505", 2)).toBe("37,51");
    expect(formatDecimal("12", 0)).toBe("12");
    expect(formatDecimal("1234.5", 0)).toBe("1\u00A0235");
    expect(formatDecimal("-0.001", 2)).toBe("0");
    expect(formatDecimal("oops", 2)).toBe("—");
    expect(formatDecimal(null, 2)).toBe("—");
  });
});

// ---------------------------------------------------------------------------
// Loading, error and empty states
// ---------------------------------------------------------------------------

describe("M-050 loading, error and empty states", () => {
  test("loading resolves into the grid and an error offers retry", async () => {
    let attempt = 0;
    const tasks = [TASK_IN_WORK];
    const harness = makeApi({
      listTasks: async (request) => {
        attempt += 1;
        if (attempt === 1) {
          return await new Promise<WorkbenchTaskPage>((_resolve, reject) => {
            setTimeout(() => reject(new Error("network")), 0);
          });
        }
        return { rows: tasks, total: tasks.length, page: request.page, pageSize: request.pageSize };
      },
    });
    const user = userEvent.setup();
    renderWorkbench(MANAGER, harness.api, { initialTab: "grid" });

    expect(screen.getAllByText("Загрузка задач…").length).toBeGreaterThan(0);
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Не удалось загрузить задачи.");
    await user.click(screen.getByRole("button", { name: "Повторить" }));
    await screen.findByRole("cell", { name: "Проверить выгрузку" });
    expect(attempt).toBe(2);
  });

  test("an empty result renders an explicit empty state", async () => {
    const harness = makeApi({ tasks: [] });
    renderWorkbench(MANAGER, harness.api, { initialTab: "grid" });
    expect(await screen.findByText("Задачи не найдены.")).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
  });

  test("empty Kanban and Gantt states are explicit", async () => {
    const kanbanHarness = makeApi({ tasks: [] });
    const kanbanView = renderWorkbench(MANAGER, kanbanHarness.api, { initialTab: "kanban" });
    expect(await screen.findByText("На доске нет задач.")).toBeTruthy();
    kanbanView.unmount();

    const ganttHarness = makeApi({ tasks: [] });
    renderWorkbench(MANAGER, ganttHarness.api, { initialTab: "gantt" });
    expect(await screen.findByText("Нет задач для диаграммы.")).toBeTruthy();
  });
});

// ---------------------------------------------------------------------------
// Client redaction
// ---------------------------------------------------------------------------

describe("M-050 client redaction", () => {
  test("client views receive exactly the client journal fields and no internal values", async () => {
    const leakedRow = {
      id: "c9",
      number: "C-9",
      name: "Клиентская задача",
      clientTimeMinutes: "45",
      initiatorName: "Клиентский инициатор",
      status: "ВРаботе",
      internalFinalComment: "ВНУТРЕННИЙ КОММЕНТАРИЙ",
      plannedExecutorMinutes: "999",
      executorName: "Секретный исполнитель",
      billingDate: "2026-01-01T00:00:00.000Z",
    };
    const harness = makeApi({ clientRows: [leakedRow] });
    renderWorkbench(CLIENT, harness.api, { initialTab: "grid" });

    await screen.findByRole("cell", { name: "Клиентская задача" });
    expect(harness.calls.listClientTasks).toHaveLength(1);
    expect(harness.calls.listTasks).toEqual([]);
    expect(harness.calls.listBoardTasks).toEqual([]);
    expect(harness.calls.loadKpis).toEqual([]);
    expect(screen.queryByRole("button", { name: "Канбан" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Диаграмма Ганта" })).toBeNull();
    expect(screen.queryByRole("searchbox")).toBeNull();
    expect(screen.queryAllByRole("checkbox")).toEqual([]);

    const table = screen.getByRole("table", { name: "Задачи" });
    expect(within(table).getAllByRole("columnheader")).toHaveLength(5);
    expect(table.textContent).not.toContain("ВНУТРЕННИЙ КОММЕНТАРИЙ");
    expect(table.textContent).not.toContain("999");
    expect(table.textContent).not.toContain("Секретный исполнитель");
    expect(table.textContent).not.toContain("01.01.2026");
    expect(table.textContent).toContain("Клиентское время");
    expect(table.textContent).toContain("45");

    const projected = projectClientTask(leakedRow);
    expect(projected).not.toBeNull();
    expect(Object.keys(projected!).sort()).toEqual([...CLIENT_TASK_FIELD_NAMES].sort());
    expect(projectClientTask({ ...leakedRow, status: "НетТакого" })).toBeNull();
  });

  test("a client actor with internal permissions still resolves the client workspace", async () => {
    const actor = makeActor(["client_member"], ["task:read", "payroll:read", "user:manage"], "client");
    expect(resolveWorkbenchRole({ actor, employeeId: null })).toMatchObject({ ok: true, role: "client" });
    const harness = makeApi();
    renderWorkbench(actor, harness.api, { employeeId: null });
    expect(screen.getByRole("heading", { level: 1, name: "Рабочий стол клиента" })).toBeTruthy();
    await screen.findByRole("table");
    expect(harness.calls.listClientTasks).toHaveLength(1);
    expect(harness.calls.listTasks).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Accessibility and safety
// ---------------------------------------------------------------------------

describe("M-050 accessibility and safety", () => {
  test("keyboard users can open the move menu, reach the first allowed column and move", async () => {
    const user = userEvent.setup();
    const harness = makeApi({ tasks: [TASK_IN_WORK] });
    await openKanban(MANAGER, harness.api);

    const trigger = screen.getByRole("button", { name: "Переместить задачу 100" });
    trigger.focus();
    await user.keyboard("{Enter}");
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    const menu = screen.getByRole("group", { name: "Колонки для задачи 100" });
    expect(menu).toBeTruthy();
    await waitFor(() => {
      expect(dom.window.document.activeElement?.textContent).toBe("Проверена");
    });
    await user.keyboard("{Enter}");
    await waitFor(() => expect(harness.calls.requestTransition).toHaveLength(1));
    expect(harness.calls.requestTransition[0]!.toStatus).toBe("Проверена");
  });

  test("Escape closes the move menu and restores focus to its trigger", async () => {
    const user = userEvent.setup();
    const harness = makeApi({ tasks: [TASK_IN_WORK] });
    await openKanban(MANAGER, harness.api);

    const trigger = screen.getByRole("button", { name: "Переместить задачу 100" });
    trigger.focus();
    await user.keyboard("{Enter}");
    expect(screen.getByRole("group", { name: "Колонки для задачи 100" })).toBeTruthy();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("group", { name: "Колонки для задачи 100" })).toBeNull();
    expect(dom.window.document.activeElement).toBe(trigger);
  });

  test("semantic headings, table sort and per-column names are present", async () => {
    const harness = makeApi({ tasks: [TASK_IN_WORK] });
    renderWorkbench(MANAGER, harness.api, { initialTab: "grid" });
    await screen.findByRole("table");

    expect(screen.getByRole("heading", { level: 1, name: "Задачи менеджера" })).toBeTruthy();
    expect(screen.getByRole("heading", { level: 2, name: "Список задач" })).toBeTruthy();
    expect(screen.getByRole("heading", { level: 2, name: "Показатели" })).toBeTruthy();
    expect(screen.getByRole("columnheader", { name: "Номер" }).getAttribute("aria-sort")).toBe("ascending");
    expect(screen.getByRole("table", { name: "Список задач" })).toBeTruthy();
    expect(screen.getByRole("navigation", { name: "Постраничная навигация" })).toBeTruthy();
  });

  test("implementation sources contain no unsafe HTML, browser storage, fetch or server imports", () => {
    const files = [
      "index.tsx",
      "model.ts",
      "api.ts",
      "WorkbenchViewModel.tsx",
      "TaskGrid.tsx",
      "KanbanBoard.tsx",
      "GanttView.tsx",
      "KpiCard.tsx",
      "styles.ts",
    ];
    const sources = files.map((file) => readFileSync(new URL(file, import.meta.url), "utf8"));
    const combined = sources.join("\n");

    expect(combined).not.toMatch(/dangerouslySetInnerHTML/u);
    expect(combined).not.toMatch(/\.innerHTML\s*=/u);
    expect(combined).not.toMatch(/\beval\s*\(/u);
    expect(combined).not.toMatch(/new\s+Function/u);
    expect(combined).not.toMatch(/\b(?:localStorage|sessionStorage)\b/u);
    expect(combined).not.toMatch(/\bfetch\s*\(/u);
    expect(combined).not.toMatch(/\bXMLHttpRequest\b/u);
    expect(combined).not.toMatch(/\bfrom\s+["']@sup\/(?:api|domain|runtime)["']/u);
    expect(combined).toMatch(/\bfrom\s+["']@sup\/web\/shell["']/u);
    expect(combined).not.toMatch(/\bfrom\s+["']\.\.\/\.\.\/shell/u);
  });

  test("the API boundary is injected and no component performs transport calls", () => {
    const sources = ["WorkbenchViewModel.tsx", "TaskGrid.tsx", "KanbanBoard.tsx", "GanttView.tsx", "KpiCard.tsx"]
      .map((file) => readFileSync(new URL(file, import.meta.url), "utf8"))
      .join("\n");
    expect(sources).not.toMatch(/\bfetch\s*\(/u);
    expect(sources).toMatch(/api\.(?:listTasks|listBoardTasks|listTimelineTasks|loadKpis|listClientTasks|requestTransition)/u);
  });

  test("drop evaluation trusts only server-projected permissions and targets", () => {
    expect(evaluateDropTarget(TASK_IN_WORK, "verified")).toEqual({
      allowed: true,
      targetStatus: "Проверена",
    });
    expect(evaluateDropTarget(TASK_IN_WORK, "done")).toEqual({
      allowed: false,
      code: "WORKBENCHUI_POLICY_VIOLATION",
      reason: "not-allowed-target",
    });
    expect(evaluateDropTarget({ ...TASK_IN_WORK, permissions: { canTransition: false } }, "verified")).toEqual({
      allowed: false,
      code: "WORKBENCHUI_POLICY_VIOLATION",
      reason: "not-permitted",
    });
    expect(evaluateDropTarget(TASK_IN_WORK, "in-work")).toEqual({
      allowed: false,
      code: "WORKBENCHUI_POLICY_VIOLATION",
      reason: "same-column",
    });
    expect(evaluateDropTarget(TASK_IN_WORK, "unknown")).toEqual({
      allowed: false,
      code: "WORKBENCHUI_INVALID_INPUT",
      reason: "not-allowed-target",
    });
  });

  test("canonical statuses and labels mirror M-022 exactly", () => {
    expect(TASK_STATUS_NAMES).toHaveLength(12);
    expect(TASK_STATUS_NAMES).toEqual([
      "Черновик",
      "ПостановкаЗадачи",
      "ТребуютсяУточнения",
      "ВРаботе",
      "Тестирование",
      "Выполняется",
      "Проверена",
      "УКлиента",
      "ОдобреннаНаТесте",
      "Сделано",
      "Закрыто",
      "Аннулирована",
    ]);
    expect(TASK_STATUS_LABELS["Отсутствует" as TaskStatus]).toBeUndefined();
    expect(TASK_STATUS_LABELS.ОдобреннаНаТесте).toBe("Одобрена на тесте");
    expect(resolveSelectedStatuses(MANAGER_STATUS_FILTERS, ["in-work", "done"])).toEqual([
      "ВРаботе",
      "Выполняется",
      "Сделано",
    ]);
  });

  test("role configuration exposes the authored KPI and view composition", () => {
    expect(getInternalRoleConfig("developer")).toMatchObject({
      showsKanban: false,
      showsKpi: false,
      filterMode: "grouped",
    });
    expect(getInternalRoleConfig("manager")).toMatchObject({
      showsKanban: true,
      showsKpi: true,
      showsGantt: true,
      filterMode: "flat",
    });
    expect(getInternalRoleConfig("first-line")).toMatchObject({
      showsKanban: true,
      filterMode: "fixed",
    });
    expect(getInternalRoleConfig("first-line").kpis).toBe(MANAGER_KPI_METRICS);
    expect(MANAGER_KPI_METRICS).toHaveLength(20);
    expect(new Set(MANAGER_KPI_METRICS.map((metric) => metric.id)).size).toBe(20);
  });
});
