import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { JSDOM } from "jsdom";
import { act } from "react";
import { QueryClient } from "@tanstack/react-query";
import type { ActorDto, IdentityPermission, IdentityRole } from "@sup/web/shell";
import {
  SERVICE_DESK_AUDIT_MARKERS,
  SERVICE_DESK_ERROR_CODES,
  ServiceDeskWorkspace,
  createServiceDeskApi,
  type ChangeProblemStatusRequest,
  type CreateProblemRequest,
  type LinkProblemRequest,
  type ServiceDeskApi,
  type ServiceDeskAuditEvent,
  type ServiceDeskProblem,
  type ServiceDeskTransport,
  type ServiceDeskTransportRequest,
  type ServiceDeskWriteOutcome,
} from "./index";

let dom: JSDOM;
let render: typeof import("@testing-library/react").render;
let cleanup: typeof import("@testing-library/react").cleanup;
let screen: typeof import("@testing-library/react").screen;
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
  installGlobal("HTMLSelectElement", dom.window.HTMLSelectElement);
  installGlobal("Node", dom.window.Node);
  installGlobal("Event", dom.window.Event);
  installGlobal("KeyboardEvent", dom.window.KeyboardEvent);
  installGlobal("MouseEvent", dom.window.MouseEvent);
  installGlobal("MutationObserver", dom.window.MutationObserver);
  installGlobal("getComputedStyle", dom.window.getComputedStyle.bind(dom.window));
  installGlobal("requestAnimationFrame", dom.window.requestAnimationFrame.bind(dom.window));
  installGlobal("cancelAnimationFrame", dom.window.cancelAnimationFrame.bind(dom.window));
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
    true;

  const testingLibrary = await import("@testing-library/react");
  render = testingLibrary.render;
  cleanup = testingLibrary.cleanup;
  screen = testingLibrary.screen;
  waitFor = testingLibrary.waitFor;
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
  permissions: readonly IdentityPermission[],
  kind: ActorDto["kind"] = "internal",
  roles: readonly IdentityRole[] = ["manager"],
): ActorDto {
  return {
    id: `actor-${kind}`,
    kind,
    employerId: "employer-test",
    roles,
    permissions,
    projectAssignments: [],
  };
}

const MANAGER = makeActor(["task:read", "task:create", "task:update"]);
const VIEWER = makeActor(["task:read"]);
const NO_ACCESS = makeActor([]);

const PROBLEM_FORMALIZATION: ServiceDeskProblem = {
  id: "p-1",
  number: "100",
  name: "Сбой выгрузки",
  description: "Выгрузка останавливается на середине.",
  solutionDescription: "Перезапустить очередь.",
  comment: "Внутренний комментарий.",
  status: "Формализация",
  classId: "class-1",
  systemId: "system-1",
  ownerEmployeeId: "emp-1",
  ownerOrganizationId: null,
  createdAt: "2026-01-20T10:00:00.000Z",
  redactedFields: [],
  clientId: "client-1",
  source: {
    objectKind: "task",
    objectId: "task-1",
    linkedAt: "2026-01-21T10:00:00.000Z",
    linkedBy: "emp-1",
  },
  version: "3",
};

const PROBLEM_IN_PROGRESS: ServiceDeskProblem = {
  id: "p-2",
  number: "101",
  name: "Медленная блокировка",
  description: "Блокировка держится дольше минуты.",
  solutionDescription: "",
  comment: "",
  status: "Устраняется",
  classId: "class-2",
  systemId: "system-2",
  ownerEmployeeId: "emp-2",
  ownerOrganizationId: null,
  createdAt: "2026-01-22T11:00:00.000Z",
  redactedFields: [],
  clientId: "client-2",
  solution: {
    objectKind: "rfc",
    objectId: "rfc-1",
    linkedAt: "2026-01-23T11:00:00.000Z",
    linkedBy: "emp-2",
  },
  version: "5",
};

const PROBLEM_RESOLVED: ServiceDeskProblem = {
  id: "p-3",
  number: "102",
  name: "Ошибка отчёта",
  description: "Отчёт падает на пустом периоде.",
  solutionDescription: "Добавлена проверка периода.",
  comment: "",
  status: "Решена",
  classId: "class-1",
  systemId: "system-1",
  ownerEmployeeId: "emp-1",
  ownerOrganizationId: null,
  createdAt: "2026-01-24T12:00:00.000Z",
  redactedFields: [],
  clientId: "client-1",
  version: "7",
};

const PROBLEMS: readonly ServiceDeskProblem[] = Object.freeze([
  PROBLEM_FORMALIZATION,
  PROBLEM_IN_PROGRESS,
  PROBLEM_RESOLVED,
]);

// ---------------------------------------------------------------------------
// Fake injected API
// ---------------------------------------------------------------------------

interface ApiHarness {
  readonly api: ServiceDeskApi;
  readonly calls: {
    readonly listProblems: number;
    readonly getProblem: string[];
    readonly createProblem: CreateProblemRequest[];
    readonly changeProblemStatus: ChangeProblemStatusRequest[];
    readonly linkSource: LinkProblemRequest[];
    readonly linkSolution: LinkProblemRequest[];
  };
  readonly state: { problems: ServiceDeskProblem[] };
}

interface MakeApiOptions {
  readonly problems?: readonly ServiceDeskProblem[];
  readonly failListTimes?: number;
  readonly failGetProblemTimes?: number;
  readonly listProblems?: () => Promise<readonly ServiceDeskProblem[]>;
  readonly createOutcome?: (request: CreateProblemRequest) => ServiceDeskWriteOutcome;
  readonly statusOutcome?: (request: ChangeProblemStatusRequest) => ServiceDeskWriteOutcome;
  readonly linkOutcome?: (request: LinkProblemRequest) => ServiceDeskWriteOutcome;
}

function makeApi(options: MakeApiOptions = {}): ApiHarness {
  const state = { problems: [...(options.problems ?? PROBLEMS)] };
  let listFailures = options.failListTimes ?? 0;
  let getFailures = options.failGetProblemTimes ?? 0;
  const calls: {
    listProblems: number;
    getProblem: string[];
    createProblem: CreateProblemRequest[];
    changeProblemStatus: ChangeProblemStatusRequest[];
    linkSource: LinkProblemRequest[];
    linkSolution: LinkProblemRequest[];
  } = {
    listProblems: 0,
    getProblem: [],
    createProblem: [],
    changeProblemStatus: [],
    linkSource: [],
    linkSolution: [],
  };

  function findProblem(problemId: string): ServiceDeskProblem | undefined {
    return state.problems.find((problem) => problem.id === problemId);
  }

  const api: ServiceDeskApi = {
    listProblems: async () => {
      calls.listProblems += 1;
      if (listFailures > 0) {
        listFailures -= 1;
        throw new Error("network unavailable");
      }
      if (options.listProblems !== undefined) return options.listProblems();
      return state.problems;
    },
    getProblem: async (problemId) => {
      calls.getProblem.push(problemId);
      if (getFailures > 0) {
        getFailures -= 1;
        throw new Error("problem unavailable");
      }
      const problem = findProblem(problemId);
      if (problem === undefined) throw new Error("problem not found");
      return problem;
    },
    createProblem: async (request) => {
      calls.createProblem.push(request);
      if (options.createOutcome !== undefined) return options.createOutcome(request);
      const created: ServiceDeskProblem = {
        id: "problem-created",
        number: request.number,
        name: request.name,
        description: request.description,
        solutionDescription: request.solutionDescription,
        comment: request.comment,
        status: request.status,
        classId: request.classId,
        systemId: request.systemId,
        ownerEmployeeId: request.ownerEmployeeId,
        ownerOrganizationId: null,
        createdAt: "2026-02-01T09:00:00.000Z",
        redactedFields: [],
        clientId: request.clientId,
        version: "1",
      };
      state.problems = [created, ...state.problems];
      return { ok: true, problem: created };
    },
    changeProblemStatus: async (request) => {
      calls.changeProblemStatus.push(request);
      if (options.statusOutcome !== undefined) return options.statusOutcome(request);
      const current = findProblem(request.problemId);
      if (current === undefined) {
        return {
          ok: false,
          code: SERVICE_DESK_ERROR_CODES.policyViolation,
          message: "Проблема не найдена.",
        };
      }
      const updated: ServiceDeskProblem = {
        ...current,
        status: request.status,
        version: String(Number(current.version ?? "0") + 1),
      };
      state.problems = state.problems.map((problem) =>
        problem.id === request.problemId ? updated : problem,
      );
      return { ok: true, problem: updated };
    },
    linkSource: async (request) => {
      calls.linkSource.push(request);
      if (options.linkOutcome !== undefined) return options.linkOutcome(request);
      return applyLink(request, "source");
    },
    linkSolution: async (request) => {
      calls.linkSolution.push(request);
      if (options.linkOutcome !== undefined) return options.linkOutcome(request);
      return applyLink(request, "solution");
    },
  };

  function applyLink(
    request: LinkProblemRequest,
    linkKind: "source" | "solution",
  ): ServiceDeskWriteOutcome {
    const current = findProblem(request.problemId);
    if (current === undefined) {
      return {
        ok: false,
        code: SERVICE_DESK_ERROR_CODES.policyViolation,
        message: "Проблема не найдена.",
      };
    }
    const link = {
      objectKind: request.objectKind,
      objectId: request.objectId,
      linkedAt: "2026-02-02T09:00:00.000Z",
      linkedBy: "emp-1",
    };
    const updated: ServiceDeskProblem = {
      ...current,
      ...(linkKind === "source" ? { source: link } : { solution: link }),
      version: String(Number(current.version ?? "0") + 1),
    };
    state.problems = state.problems.map((problem) =>
      problem.id === request.problemId ? updated : problem,
    );
    return { ok: true, problem: updated };
  }

  return { api, calls, state };
}

interface RenderOptions {
  readonly pageSize?: number;
  readonly onAudit?: (event: ServiceDeskAuditEvent) => void;
  readonly initialProblemId?: string;
}

function renderWorkspace(actor: ActorDto | null, api: ServiceDeskApi, options: RenderOptions = {}) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: 0, refetchOnWindowFocus: false } },
  });
  queryClients.push(queryClient);
  let keyCounter = 0;
  const createIdempotencyKey = (): string => {
    keyCounter += 1;
    return `idem-${keyCounter}`;
  };
  const result = render(
    <ServiceDeskWorkspace
      actor={actor}
      api={api}
      queryClient={queryClient}
      onAudit={options.onAudit}
      pageSize={options.pageSize}
      initialProblemId={options.initialProblemId}
      createIdempotencyKey={createIdempotencyKey}
    />,
  );
  return { ...result, queryClient };
}

async function openFirstProblem(name: RegExp = /Открыть проблему 100/): Promise<void> {
  const user = userEvent.setup();
  await user.click(await screen.findByRole("button", { name }));
}

function selectedValue(label: string): string {
  const element = screen.getByLabelText(label);
  if (!(element instanceof dom.window.HTMLSelectElement)) throw new Error(`select ${label} not found`);
  return element.value;
}

// ---------------------------------------------------------------------------
// Queue
// ---------------------------------------------------------------------------

describe("M-069 problem queue", () => {
  test("renders the caller-scoped queue and emits the payload-free mount marker", async () => {
    const harness = makeApi();
    const audit: ServiceDeskAuditEvent[] = [];
    renderWorkspace(MANAGER, harness.api, { onAudit: (event) => audit.push(event) });

    expect(await screen.findByRole("table", { name: "Очередь проблем" })).toBeTruthy();
    expect(screen.getByText("Сбой выгрузки")).toBeTruthy();
    expect(screen.getByText("Медленная блокировка")).toBeTruthy();
    expect(screen.getByText("Ошибка отчёта")).toBeTruthy();
    expect(harness.calls.listProblems).toBe(1);

    await waitFor(() =>
      expect(audit).toEqual([
        { marker: SERVICE_DESK_AUDIT_MARKERS.mountQueue, outcome: "mounted" },
      ]),
    );
    expect(Object.keys(audit[0] ?? {}).sort()).toEqual(["marker", "outcome"]);
  });

  test("filters by status, system, client and search", async () => {
    const user = userEvent.setup();
    const harness = makeApi();
    renderWorkspace(MANAGER, harness.api);
    await screen.findByRole("table", { name: "Очередь проблем" });

    await user.selectOptions(screen.getByLabelText("Статус проблемы"), "Устраняется");
    await waitFor(() => expect(screen.queryByText("Сбой выгрузки")).toBeNull());
    expect(screen.getByText("Медленная блокировка")).toBeTruthy();

    await user.selectOptions(screen.getByLabelText("Система"), "system-2");
    expect(screen.getByText("Медленная блокировка")).toBeTruthy();
    await user.selectOptions(screen.getByLabelText("Система"), "");

    await user.selectOptions(screen.getByLabelText("Клиент"), "client-2");
    expect(screen.getByText("Медленная блокировка")).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Сбросить фильтры" }));
    await user.type(screen.getByLabelText("Поиск"), "ошибка");
    await waitFor(() => expect(screen.queryByText("Сбой выгрузки")).toBeNull());
    expect(screen.getByText("Ошибка отчёта")).toBeTruthy();
  });

  test("paginates the filtered queue", async () => {
    const user = userEvent.setup();
    const harness = makeApi();
    renderWorkspace(MANAGER, harness.api, { pageSize: 2 });
    await screen.findByRole("table", { name: "Очередь проблем" });

    expect(screen.getByText("Страница 1 из 2 · всего 3")).toBeTruthy();
    expect(screen.queryByText("Ошибка отчёта")).toBeNull();

    await user.click(screen.getByRole("button", { name: "Следующая страница" }));
    await waitFor(() => expect(screen.getByText("Страница 2 из 2 · всего 3")).toBeTruthy());
    expect(screen.getByText("Ошибка отчёта")).toBeTruthy();
    expect(screen.queryByText("Сбой выгрузки")).toBeNull();
  });

  test("renders the empty queue state", async () => {
    const harness = makeApi({ problems: [] });
    renderWorkspace(MANAGER, harness.api);
    expect(await screen.findByText("Проблемы не найдены.")).toBeTruthy();
    expect(screen.queryByRole("table", { name: "Очередь проблем" })).toBeNull();
  });

  test("renders the error state and retries the list", async () => {
    const user = userEvent.setup();
    const harness = makeApi({ failListTimes: 1 });
    renderWorkspace(MANAGER, harness.api);

    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.getByText("Не удалось загрузить проблемы.")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Повторить" }));
    expect(await screen.findByRole("table", { name: "Очередь проблем" })).toBeTruthy();
    expect(harness.calls.listProblems).toBe(2);
  });

  test("renders the loading state before the list resolves", async () => {
    let resolveList: ((rows: readonly ServiceDeskProblem[]) => void) | null = null;
    const harness = makeApi({
      listProblems: () =>
        new Promise<readonly ServiceDeskProblem[]>((resolve) => {
          resolveList = resolve;
        }),
    });
    renderWorkspace(MANAGER, harness.api);

    expect(screen.getByText("Загрузка проблем…")).toBeTruthy();
    await act(async () => {
      resolveList?.([]);
    });
    expect(await screen.findByText("Проблемы не найдены.")).toBeTruthy();
  });

  test("navigates rows with the keyboard and opens the detail with Enter", async () => {
    const user = userEvent.setup();
    const harness = makeApi();
    renderWorkspace(MANAGER, harness.api);
    await screen.findByRole("table", { name: "Очередь проблем" });

    const buttons = screen.getAllByRole("button", { name: /Открыть проблему/ });
    expect(buttons).toHaveLength(3);
    buttons[0]?.focus();
    await user.keyboard("{ArrowDown}");
    expect(dom.window.document.activeElement).toBe(buttons[1] ?? null);
    await user.keyboard("{ArrowDown}");
    expect(dom.window.document.activeElement).toBe(buttons[2] ?? null);
    await user.keyboard("{Home}");
    expect(dom.window.document.activeElement).toBe(buttons[0] ?? null);
    await user.keyboard("{Enter}");
    expect(await screen.findByRole("heading", { name: "Сбой выгрузки" })).toBeTruthy();
  });
});

// ---------------------------------------------------------------------------
// Detail and links
// ---------------------------------------------------------------------------

describe("M-069 problem detail", () => {
  test("shows identity, class, owner, client and read-only one-to-one links", async () => {    const harness = makeApi();
    renderWorkspace(MANAGER, harness.api);
    await openFirstProblem();

    expect(await screen.findByRole("heading", { name: "Сбой выгрузки" })).toBeTruthy();
    expect(screen.getByText("class-1")).toBeTruthy();
    expect(screen.getByText("emp-1")).toBeTruthy();
    expect(screen.getByText("client-1")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Источник" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Решение" })).toBeTruthy();
    expect(screen.getByText("task-1")).toBeTruthy();
    expect(screen.getByText("Связь не установлена.")).toBeTruthy();
    expect(screen.getByText(/не более одной связи источника и одной связи решения/)).toBeTruthy();
    expect(harness.calls.getProblem).toEqual(["p-1"]);
  });

  test("renders the detail error state and retries the load", async () => {
    const user = userEvent.setup();
    const harness = makeApi({ failGetProblemTimes: 1 });
    renderWorkspace(MANAGER, harness.api);
    await openFirstProblem();

    expect(await screen.findByText("Не удалось загрузить проблему.")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Повторить" }));
    expect(await screen.findByRole("heading", { name: "Сбой выгрузки" })).toBeTruthy();
    expect(harness.calls.getProblem).toEqual(["p-1", "p-1"]);
  });

  test("commits an allowed status change with If-Match version and an idempotency key", async () => {
    const user = userEvent.setup();
    const harness = makeApi();
    const audit: ServiceDeskAuditEvent[] = [];
    renderWorkspace(MANAGER, harness.api, { onAudit: (event) => audit.push(event) });
    await openFirstProblem();
    await screen.findByRole("heading", { name: "Сбой выгрузки" });

    await user.selectOptions(screen.getByLabelText("Новый статус"), "Решена");
    await user.click(screen.getByRole("button", { name: "Изменить статус" }));

    await waitFor(() => expect(harness.calls.changeProblemStatus).toHaveLength(1));
    expect(harness.calls.changeProblemStatus[0]).toEqual({
      problemId: "p-1",
      status: "Решена",
      expectedVersion: "3",
      idempotencyKey: "idem-1",
    });
    expect(await screen.findByText("Статус изменён: Решена.")).toBeTruthy();
    await waitFor(() =>
      expect(audit).toContainEqual({
        marker: SERVICE_DESK_AUDIT_MARKERS.commitStatus,
        outcome: "committed",
      }),
    );
    expect(selectedValue("Новый статус")).toBe("Решена");
  });

  test("keeps the denied status action disabled and renders a typed refusal without a call", async () => {
    const harness = makeApi();
    renderWorkspace(VIEWER, harness.api);
    await openFirstProblem();
    await screen.findByRole("heading", { name: "Сбой выгрузки" });

    const button = screen.getByRole("button", { name: "Изменить статус" });
    expect(button.hasAttribute("disabled")).toBe(true);
    expect(screen.getAllByText(SERVICE_DESK_ERROR_CODES.policyViolation).length).toBeGreaterThan(0);
    expect(harness.calls.changeProblemStatus).toHaveLength(0);
  });

  test("rolls the optimistic status change back on a typed refusal", async () => {
    const user = userEvent.setup();
    const harness = makeApi({
      statusOutcome: () => ({
        ok: false,
        code: SERVICE_DESK_ERROR_CODES.policyViolation,
        message: "Недостаточно прав для изменения статуса.",
      }),
    });
    const audit: ServiceDeskAuditEvent[] = [];
    renderWorkspace(MANAGER, harness.api, { onAudit: (event) => audit.push(event) });
    await openFirstProblem();
    await screen.findByRole("heading", { name: "Сбой выгрузки" });

    await user.selectOptions(screen.getByLabelText("Новый статус"), "Решена");
    await user.click(screen.getByRole("button", { name: "Изменить статус" }));

    expect(await screen.findByText("Недостаточно прав для изменения статуса.")).toBeTruthy();
    expect(screen.getByText(SERVICE_DESK_ERROR_CODES.policyViolation)).toBeTruthy();
    await waitFor(() => expect(selectedValue("Новый статус")).toBe("Формализация"));
    expect(harness.calls.changeProblemStatus).toHaveLength(1);
    expect(audit).toContainEqual({
      marker: SERVICE_DESK_AUDIT_MARKERS.commitStatus,
      outcome: "rolled-back",
    });
    expect(harness.state.problems[0]?.status).toBe("Формализация");
  });

  test("rejects a status change without a problem version and makes no call", async () => {
    const user = userEvent.setup();
    const withoutVersion: ServiceDeskProblem = { ...PROBLEM_FORMALIZATION, version: undefined };
    const harness = makeApi({ problems: [withoutVersion] });
    renderWorkspace(MANAGER, harness.api);
    await openFirstProblem();
    await screen.findByRole("heading", { name: "Сбой выгрузки" });

    await user.selectOptions(screen.getByLabelText("Новый статус"), "Решена");
    await user.click(screen.getByRole("button", { name: "Изменить статус" }));

    expect(await screen.findByText(/Не удалось определить версию проблемы/)).toBeTruthy();
    expect(screen.getByText(SERVICE_DESK_ERROR_CODES.invalidInput)).toBeTruthy();
    expect(harness.calls.changeProblemStatus).toHaveLength(0);
  });

  test("replaces a source link with If-Match version and an idempotency key", async () => {
    const user = userEvent.setup();
    const harness = makeApi();
    renderWorkspace(MANAGER, harness.api);
    await openFirstProblem();
    await screen.findByRole("heading", { name: "Сбой выгрузки" });

    await user.clear(screen.getByLabelText("Идентификатор объекта"));
    await user.type(screen.getByLabelText("Идентификатор объекта"), "task-9");
    await user.click(screen.getByRole("button", { name: "Связать" }));

    await waitFor(() => expect(harness.calls.linkSource).toHaveLength(1));
    expect(harness.calls.linkSource[0]).toEqual({
      problemId: "p-1",
      objectKind: "task",
      objectId: "task-9",
      expectedVersion: "3",
      idempotencyKey: "idem-1",
    });
    expect(await screen.findByText("Связь обновлена.")).toBeTruthy();
    expect(screen.getByText("task-9")).toBeTruthy();
    expect(harness.calls.linkSolution).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// Create
// ---------------------------------------------------------------------------

describe("M-069 create problem", () => {
  test("submits exactly the permitted create payload and opens the created problem", async () => {
    const user = userEvent.setup();
    const harness = makeApi();
    renderWorkspace(MANAGER, harness.api);
    await screen.findByRole("table", { name: "Очередь проблем" });

    await user.click(screen.getByRole("button", { name: "Новая проблема" }));
    await screen.findByRole("heading", { name: "Новая проблема" });

    await user.type(screen.getByLabelText("Номер"), "200");
    await user.type(screen.getByLabelText("Название"), "Проблема из формы");
    await user.type(screen.getByLabelText("Класс проблемы"), "class-9");
    await user.type(screen.getByLabelText("Система"), "system-9");
    await user.type(screen.getByLabelText("Ответственный"), "emp-9");
    await user.type(screen.getByLabelText("Клиент"), "client-9");
    await user.type(screen.getByLabelText("Описание"), "Описание из формы");
    await user.click(screen.getByRole("button", { name: "Создать проблему" }));

    await waitFor(() => expect(harness.calls.createProblem).toHaveLength(1));
    expect(harness.calls.createProblem[0]).toEqual({
      number: "200",
      name: "Проблема из формы",
      description: "Описание из формы",
      solutionDescription: "",
      comment: "",
      systemId: "system-9",
      ownerEmployeeId: "emp-9",
      clientId: "client-9",
      classId: "class-9",
      status: "Формализация",
      idempotencyKey: "idem-1",
    });
    expect(await screen.findByRole("heading", { name: "Проблема из формы" })).toBeTruthy();
  });

  test("blocks an invalid form without calling the API", async () => {
    const user = userEvent.setup();
    const harness = makeApi();
    renderWorkspace(MANAGER, harness.api);
    await screen.findByRole("table", { name: "Очередь проблем" });

    await user.click(screen.getByRole("button", { name: "Новая проблема" }));
    await user.click(screen.getByRole("button", { name: "Создать проблему" }));

    expect(await screen.findByText("Проверьте обязательные поля формы.")).toBeTruthy();
    expect(screen.getByText(SERVICE_DESK_ERROR_CODES.invalidInput)).toBeTruthy();
    expect(screen.getByText("Заполните поле «Номер».")).toBeTruthy();
    expect(harness.calls.createProblem).toHaveLength(0);
  });

  test("renders a typed refusal and no form when create is denied", async () => {
    const harness = makeApi();
    renderWorkspace(VIEWER, harness.api);
    await screen.findByRole("table", { name: "Очередь проблем" });

    const button = screen.getByRole("button", { name: "Новая проблема" });
    expect(button.hasAttribute("disabled")).toBe(true);
    expect(screen.getAllByText(SERVICE_DESK_ERROR_CODES.policyViolation).length).toBeGreaterThan(0);
    expect(screen.queryByRole("heading", { name: "Новая проблема" })).toBeNull();
    expect(harness.calls.createProblem).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// Read denial
// ---------------------------------------------------------------------------

describe("M-069 read denial", () => {
  test("renders a typed refusal for an actor without problem read permission and makes no call", async () => {
    const harness = makeApi();
    renderWorkspace(NO_ACCESS, harness.api);

    expect(await screen.findByRole("heading", { name: "Сервис-деск недоступен" })).toBeTruthy();
    expect(screen.getByText(SERVICE_DESK_ERROR_CODES.policyViolation)).toBeTruthy();
    expect(harness.calls.listProblems).toBe(0);
  });

  test("treats a missing actor as invalid input without a call", async () => {
    const harness = makeApi();
    renderWorkspace(null, harness.api);

    expect(await screen.findByRole("heading", { name: "Сервис-деск недоступен" })).toBeTruthy();
    expect(screen.getByText(SERVICE_DESK_ERROR_CODES.invalidInput)).toBeTruthy();
    expect(harness.calls.listProblems).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// Transport adapter and source hygiene
// ---------------------------------------------------------------------------

describe("M-069 transport boundary", () => {
  test("maps status and link commands to the M-065 routes with If-Match and Idempotency-Key", async () => {
    const requests: ServiceDeskTransportRequest[] = [];
    const transport: ServiceDeskTransport = {
      request: async <T,>(request: ServiceDeskTransportRequest): Promise<T> => {
        requests.push(request);
        return PROBLEM_FORMALIZATION as T;
      },
    };
    const api = createServiceDeskApi(transport);

    const statusOutcome = await api.changeProblemStatus({
      problemId: "p-1",
      status: "Решена",
      expectedVersion: "3",
      idempotencyKey: "key-1",
    });
    expect(statusOutcome.ok).toBe(true);
    expect(requests[0]).toMatchObject({
      method: "POST",
      path: "/api/v1/problems/p-1/status",
      body: { status: "Решена" },
      headers: { "If-Match": "3", "Idempotency-Key": "key-1" },
    });

    await api.linkSolution({
      problemId: "p-1",
      objectKind: "rfc",
      objectId: "rfc-1",
      expectedVersion: "3",
      idempotencyKey: "key-2",
    });
    expect(requests[1]).toMatchObject({
      method: "POST",
      path: "/api/v1/problems/p-1/links",
      body: { linkKind: "solution", objectKind: "rfc", objectId: "rfc-1" },
      headers: { "If-Match": "3", "Idempotency-Key": "key-2" },
    });

    const invalidOutcome = await api.changeProblemStatus({
      problemId: "p-1",
      status: "Решена",
      expectedVersion: "",
      idempotencyKey: "key-3",
    });
    expect(invalidOutcome).toEqual({
      ok: false,
      code: SERVICE_DESK_ERROR_CODES.invalidInput,
      message: expect.any(String),
    });
    expect(requests).toHaveLength(2);
  });

  test("no feature source calls fetch or injects raw HTML", () => {
    const directory = new URL("./", import.meta.url);
    const sources = readdirSync(directory).filter(
      (name) => (name.endsWith(".ts") || name.endsWith(".tsx")) && !name.endsWith(".test.tsx"),
    );
    expect(sources.length).toBeGreaterThanOrEqual(7);
    for (const name of sources) {
      const source = readFileSync(new URL(name, directory), "utf8");
      expect(/\bfetch\(/.test(source)).toBe(false);
      expect(source.includes("dangerouslySetInnerHTML")).toBe(false);
      expect(source.includes("localStorage")).toBe(false);
    }
  });
});
