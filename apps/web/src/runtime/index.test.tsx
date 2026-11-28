import { afterAll, afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { JSDOM } from "jsdom";
import { createElement as h, type ReactElement } from "react";
import { QueryClient } from "@tanstack/react-query";
import {
  APP_ROUTES,
  findRoute,
  type ActorDto,
  type IdentityPermission,
  type IdentityRole,
} from "../shell/index";
import {
  CLIENT_SURFACE_PROP_KEYS,
  DomainHttpTransportError,
  RUNTIME_AUDIT_MARKERS,
  RuntimeConfigurationError,
  RuntimePolicyError,
  RuntimeRoutes,
  assertClientSurfaceProps,
  createHttpClientPortalApi,
  createHttpEntityApi,
  createHttpWorkbenchApi,
  createRuntimeRoutes,
  createRuntimeSession,
  type DomainHttpTransport,
  type DomainHttpTransportRequest,
  type RuntimeAuditEvent,
  type RuntimeFetch,
  type RuntimeRouteContext,
} from "./index";

// ---------------------------------------------------------------------------
// jsdom harness (mirrors the other web suites and reuses an existing document)
// ---------------------------------------------------------------------------

let dom: JSDOM;
let render: typeof import("@testing-library/react").render;
let cleanup: typeof import("@testing-library/react").cleanup;
let screen: typeof import("@testing-library/react").screen;
let waitFor: typeof import("@testing-library/react").waitFor;
let userEvent: typeof import("@testing-library/user-event").default;

type MediaListener = (event: MediaQueryListEvent) => void;
const mediaListeners = new Set<MediaListener>();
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
  installGlobal("localStorage", dom.window.localStorage);
  installGlobal("sessionStorage", dom.window.sessionStorage);
  installGlobal("HTMLElement", dom.window.HTMLElement);
  installGlobal("HTMLButtonElement", dom.window.HTMLButtonElement);
  installGlobal("HTMLAnchorElement", dom.window.HTMLAnchorElement);
  installGlobal("Node", dom.window.Node);
  installGlobal("Event", dom.window.Event);
  installGlobal("KeyboardEvent", dom.window.KeyboardEvent);
  installGlobal("MouseEvent", dom.window.MouseEvent);
  installGlobal("MutationObserver", dom.window.MutationObserver);
  installGlobal("getComputedStyle", dom.window.getComputedStyle.bind(dom.window));
  installGlobal("requestAnimationFrame", dom.window.requestAnimationFrame.bind(dom.window));
  installGlobal("cancelAnimationFrame", dom.window.cancelAnimationFrame.bind(dom.window));
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

  Object.defineProperty(dom.window, "matchMedia", {
    configurable: true,
    value: (query: string): MediaQueryList => ({
      get matches() {
        return false;
      },
      media: query,
      onchange: null,
      addListener(listener: MediaListener) {
        mediaListeners.add(listener);
      },
      removeListener(listener: MediaListener) {
        mediaListeners.delete(listener);
      },
      addEventListener(_type: string, listener: EventListenerOrEventListenerObject) {
        if (typeof listener === "function") mediaListeners.add(listener as MediaListener);
      },
      removeEventListener(_type: string, listener: EventListenerOrEventListenerObject) {
        if (typeof listener === "function") mediaListeners.delete(listener as MediaListener);
      },
      dispatchEvent() {
        return true;
      },
    }),
  });

  const testingLibrary = await import("@testing-library/react");
  render = testingLibrary.render;
  cleanup = testingLibrary.cleanup;
  screen = testingLibrary.screen;
  waitFor = testingLibrary.waitFor;
  userEvent = (await import("@testing-library/user-event")).default;
}

await setupDom();

beforeEach(() => {
  dom.window.localStorage.clear();
  dom.window.sessionStorage.clear();
});

afterEach(() => {
  cleanup();
  for (const client of queryClients.splice(0)) client.clear();
});

afterAll(() => {
  mediaListeners.clear();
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
  kind: "internal" | "client",
  roles: readonly IdentityRole[],
  permissions: readonly IdentityPermission[],
): ActorDto {
  return {
    id: `actor-${kind}-${roles[0] ?? "anonymous"}`,
    kind,
    employerId: "employer-test",
    roles,
    permissions,
    projectAssignments: [],
  };
}

const MANAGER = makeActor("internal", ["manager"], [
  "project:read",
  "project:update",
  "task:read",
  "task:comment",
  "task:update",
  "rate:read",
  "internalComment:read",
]);

const DEVELOPER = makeActor("internal", ["executor"], [
  "task:read",
  "task:comment",
  "task:update",
  "project:read",
]);

const SUPPORT = makeActor("internal", ["initiator"], ["task:read", "task:comment"]);

const CLIENT = makeActor("client", ["client_member"], [
  "task:read",
  "task:create",
  "task:comment",
  "project:read",
]);

function newSession(token = "runtime-test-token") {
  const session = createRuntimeSession();
  session.setTokens({ token, csrfToken: "runtime-test-csrf" });
  return session;
}

interface RecordedTransport {
  readonly transport: DomainHttpTransport;
  readonly requests: DomainHttpTransportRequest[];
}

function pendingTransport(): RecordedTransport {
  const requests: DomainHttpTransportRequest[] = [];
  return {
    requests,
    transport: {
      request: <T,>(request: DomainHttpTransportRequest): Promise<T> => {
        requests.push(request);
        return new Promise<T>(() => undefined);
      },
    },
  };
}

function failingTransport(error: unknown): RecordedTransport {
  const requests: DomainHttpTransportRequest[] = [];
  return {
    requests,
    transport: {
      request: async <T,>(request: DomainHttpTransportRequest): Promise<T> => {
        requests.push(request);
        throw error;
      },
    },
  };
}

function recordingTransport(handler?: (request: DomainHttpTransportRequest) => unknown): RecordedTransport {
  const requests: DomainHttpTransportRequest[] = [];
  return {
    requests,
    transport: {
      request: async <T,>(request: DomainHttpTransportRequest): Promise<T> => {
        requests.push(request);
        return (handler?.(request) ?? {}) as T;
      },
    },
  };
}

interface HttpCall {
  readonly url: string;
  readonly init: RequestInit | undefined;
}

function createHttpStub(
  handler: (url: string, init: RequestInit | undefined) => Promise<Response>,
): { http: RuntimeFetch; calls: HttpCall[] } {
  const calls: HttpCall[] = [];
  const http: RuntimeFetch = async (url, init) => {
    calls.push({ url, init });
    return handler(url, init);
  };
  return { http, calls };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function pendingResponse(): Promise<Response> {
  return new Promise<Response>(() => undefined);
}

interface RenderOptions {
  readonly path?: string;
  readonly actor?: ActorDto | null;
  readonly session?: ReturnType<typeof newSession>;
  readonly transport?: DomainHttpTransport;
  readonly http?: RuntimeFetch;
  readonly clientEmployeeId?: string;
  readonly employerIds?: readonly string[];
  readonly employeeId?: string | null;
}

function renderRuntime(options: RenderOptions = {}) {
  const session = options.session ?? newSession();
  const events: RuntimeAuditEvent[] = [];
  const onAudit = (event: RuntimeAuditEvent): void => {
    events.push(event);
  };
  const onNavigate = mock((_path: string) => undefined);
  const defaultTransport =
    options.transport === undefined && options.http === undefined
      ? pendingTransport().transport
      : undefined;
  const props = {
    session,
    path: options.path ?? "/workspace/manager",
    onNavigate,
    actor: options.actor === undefined ? MANAGER : options.actor,
    employeeId: options.employeeId === undefined ? "employee-1" : options.employeeId,
    onAudit,
    ...(options.transport === undefined
      ? defaultTransport === undefined
        ? {}
        : { transport: defaultTransport }
      : { transport: options.transport }),
    ...(options.http === undefined ? {} : { http: options.http }),
    ...(options.clientEmployeeId === undefined
      ? {}
      : { clientEmployeeId: options.clientEmployeeId }),
    ...(options.employerIds === undefined ? {} : { employerIds: options.employerIds }),
  };
  const result = render(h(RuntimeRoutes, props));
  return { ...result, props, session, events, onNavigate };
}

function captureError(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }
  throw new Error("expected the call to fail");
}

function query<T extends Element>(selector: string): T | null {
  return document.querySelector<T>(selector);
}

// ---------------------------------------------------------------------------
// Route mounting and guards
// ---------------------------------------------------------------------------

describe("RuntimeRoutes route mounting", () => {
  test("mounts each role workspace, editors, client portal and the reporting placeholder", () => {
    const scenarios: readonly {
      readonly label: string;
      readonly path: string;
      readonly actor: ActorDto;
      readonly selector: string;
    }[] = [
      { label: "manager", path: "/workspace/manager", actor: MANAGER, selector: '[data-runtime-route="manager-workbench"]' },
      { label: "developer", path: "/workspace/developer", actor: DEVELOPER, selector: '[data-runtime-route="developer-workbench"]' },
      { label: "support", path: "/workspace/support", actor: SUPPORT, selector: '[data-runtime-route="support-workbench"]' },
      { label: "tasks", path: "/tasks", actor: DEVELOPER, selector: '[data-runtime-route="tasks-workbench"]' },
      { label: "editor", path: "/editor/task/task-1", actor: MANAGER, selector: '[data-runtime-route="editor-task"]' },
      { label: "client", path: "/workspace/client", actor: CLIENT, selector: '[data-runtime-route="client-workspace"]' },
      { label: "client-root", path: "/client", actor: CLIENT, selector: '[data-runtime-route="client-portal"]' },
      { label: "client-requests", path: "/client/requests", actor: CLIENT, selector: '[data-runtime-route="client-requests"]' },
    ];

    for (const scenario of scenarios) {
      const { container } = renderRuntime({
        path: scenario.path,
        actor: scenario.actor,
        clientEmployeeId: "client-employee-1",
      });
      expect(`${scenario.label}:${container.querySelector(scenario.selector) !== null}`).toBe(`${scenario.label}:true`);
      expect(container.querySelector('[data-runtime-feature]')?.getAttribute("data-runtime-feature")).toBeTruthy();
      cleanup();
    }

    const finance = renderRuntime({ path: "/workspace/finance", actor: makeActor("internal", ["auditor"], ["payroll:read", "rate:read"]) });
    expect(query('[data-runtime-unavailable="M-053"]')).toBeTruthy();
    expect(screen.getByText("Раздел пока недоступен")).toBeTruthy();
    expect(finance.container.querySelector('[data-runtime-route="finance-workspace"]')).toBeTruthy();
    const placeholder = finance.container.querySelector('[data-runtime-unavailable="M-053"]');
    expect(placeholder?.querySelector("table")).toBeNull();
    expect(placeholder?.querySelectorAll("li").length).toBe(0);
  });

  test("reroutes the root path to the persona landing route", async () => {
    const { onNavigate } = renderRuntime({ path: "/", actor: MANAGER });
    await waitFor(() => expect(onNavigate).toHaveBeenCalledWith("/workspace/manager"));
    expect(query('[data-runtime-route="manager-workbench"]')).toBeTruthy();
  });

  test("denies unknown and forbidden deep links without leaking labels", () => {
    const unknown = renderRuntime({ path: "/workspace/unknown", actor: MANAGER });
    expect(unknown.container.querySelector('[data-runtime-state="not-found"]')).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Страница не найдена" })).toBeTruthy();
    cleanup();

    const forbidden = renderRuntime({ path: "/workspace/admin", actor: MANAGER });
    expect(forbidden.container.querySelector('[data-runtime-state="forbidden"]')).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Доступ запрещён" })).toBeTruthy();
    expect(screen.queryByText("Панель администратора")).toBeNull();
    cleanup();

    const clientOnEmployeeRoute = renderRuntime({ path: "/workspace/manager", actor: CLIENT });
    expect(clientOnEmployeeRoute.container.querySelector('[data-runtime-state="forbidden"]')).toBeTruthy();
    cleanup();

    const clientOnEditor = renderRuntime({ path: "/editor/task/task-1", actor: CLIENT });
    expect(clientOnEditor.container.querySelector('[data-runtime-state="forbidden"]')).toBeTruthy();
    cleanup();

    const unknownEntity = renderRuntime({ path: "/editor/payroll/task-1", actor: MANAGER });
    expect(unknownEntity.container.querySelector('[data-runtime-state="not-found"]')).toBeTruthy();
    cleanup();

    const unauthenticated = renderRuntime({ path: "/workspace/manager", actor: null });
    expect(unauthenticated.container.querySelector('[data-runtime-state="login"]')).toBeTruthy();
    expect(document.body.textContent).not.toContain("runtime-test-token");
  });

  test("keeps every shell path mountable and delegates audience/permission to the shell", () => {
    const wiring = createRuntimeRoutes({ session: newSession(), transport: pendingTransport().transport });
    for (const shellRoute of APP_ROUTES) {
      const matched = wiring.routes.some((route) => route.match(shellRoute.path) !== null);
      expect(`${shellRoute.path}:${matched}`).toBe(`${shellRoute.path}:true`);
    }
    for (const route of wiring.routes) {
      const shellRoute = findRoute(route.path, APP_ROUTES);
      if (shellRoute === undefined) continue;
      expect(`${route.id}:${route.permission}:${route.audience}`).toBe(
        `${route.id}:${shellRoute.permission}:${shellRoute.audience}`,
      );
    }
  });
});

// ---------------------------------------------------------------------------
// Client redaction
// ---------------------------------------------------------------------------

describe("client surface redaction", () => {
  test("client mounts receive only allowlisted props and reject internal fields", () => {
    const wiring = createRuntimeRoutes({ session: newSession(), transport: pendingTransport().transport });
    const clientRoute = wiring.routes.find((route) => route.id === "client-portal");
    expect(clientRoute).toBeTruthy();
    const match = clientRoute?.match("/client");
    expect(match).toBeTruthy();
    const clientForQuery = new QueryClient();
    queryClients.push(clientForQuery);
    const context: RuntimeRouteContext = {
      actor: CLIENT,
      adapters: wiring.adapters,
      clientEmployeeId: "client-employee-1",
      employerIds: ["employer-test"],
      queryClient: clientForQuery,
      onNavigate: () => undefined,
    };
    const element = clientRoute?.render(match!, context) as ReactElement<Record<string, unknown>> | undefined;
    expect(element).toBeTruthy();
    const props = element?.props ?? {};
    for (const key of Object.keys(props)) {
      expect(`${key}:${(CLIENT_SURFACE_PROP_KEYS as readonly string[]).includes(key)}`).toBe(`${key}:true`);
    }
    expect(props.employeeId).toBeUndefined();
    expect(props.payroll).toBeUndefined();
    expect(props.rate).toBeUndefined();
    assertClientSurfaceProps(props);

    const direct = captureError(() => assertClientSurfaceProps({ payroll: [{ amount: 10 }] }));
    expect(direct).toBeInstanceOf(RuntimePolicyError);
    expect((direct as RuntimePolicyError).code).toBe("WEBRUNTIME_POLICY_VIOLATION");

    const nested = captureError(() => assertClientSurfaceProps({ meta: { internalComments: ["x"] } }));
    expect(nested).toBeInstanceOf(RuntimePolicyError);

    const rateValue = captureError(() => assertClientSurfaceProps({ summary: { hourly_rate: 100 } }));
    expect(rateValue).toBeInstanceOf(RuntimePolicyError);
  });
});

// ---------------------------------------------------------------------------
// Session and error surfaces
// ---------------------------------------------------------------------------

describe("runtime session surfaces", () => {
  test("replaces the surface with a re-login panel after 401 and stores only issued tokens", async () => {
    const issuedActor = MANAGER;
    const issued = {
      token: "issued-runtime-token",
      csrfToken: "issued-csrf-token",
      expiresAt: "2026-11-29T00:00:00.000Z",
      actor: issuedActor,
    };
    let authenticated = false;
    const { http, calls } = createHttpStub(async (url) => {
      if (url === "/api/v1/session/login") {
        authenticated = true;
        return jsonResponse(issued);
      }
      if (!authenticated) {
        return jsonResponse({ error: { code: "DOMAINHTTP_UNAUTHENTICATED", message: "expired" } }, 401);
      }
      return pendingResponse();
    });

    const user = userEvent.setup();
    const { session, events } = renderRuntime({ session: newSession(), http });
    expect(await screen.findByRole("heading", { name: "Сеанс истёк" })).toBeTruthy();
    expect(session.getToken()).toBeNull();
    expect(document.body.textContent).not.toContain("runtime-test-token");

    await user.type(screen.getByLabelText("Организация"), "employer-test");
    await user.type(screen.getByLabelText("Логин"), "manager-1");
    await user.type(screen.getByLabelText("Пароль"), "correct-horse");
    screen.getByRole("button", { name: "Войти" }).focus();
    await user.keyboard("{Enter}");

    await waitFor(() => expect(query('[data-runtime-route="manager-workbench"]')).toBeTruthy());
    expect(session.getToken()).toBe("issued-runtime-token");
    expect(document.body.textContent).not.toContain("issued-runtime-token");

    const loginCall = calls.find((call) => call.url === "/api/v1/session/login");
    expect(loginCall?.init?.method).toBe("POST");
    const body = JSON.parse(String(loginCall?.init?.body)) as Record<string, unknown>;
    expect(body.kind).toBe("internal");
    expect(body.employerId).toBe("employer-test");
    expect(body.login).toBe("manager-1");
    expect(body.password).toBe("correct-horse");
    expect(events.some((event) => event.outcome === "login-issued")).toBe(true);
    expect(events.some((event) => event.outcome === "session-expired")).toBe(true);
  });

  test("shows a generic credential error and never echoes the server message", async () => {
    const { http } = createHttpStub(async (url) => {
      if (url === "/api/v1/session/login") {
        return jsonResponse(
          { error: { code: "DOMAINHTTP_UNAUTHENTICATED", message: "Invalid login or password for alice" } },
          401,
        );
      }
      return jsonResponse({ error: { code: "DOMAINHTTP_UNAUTHENTICATED", message: "expired" } }, 401);
    });
    const user = userEvent.setup();
    const { events } = renderRuntime({ session: newSession(), http });
    expect(await screen.findByRole("heading", { name: "Сеанс истёк" })).toBeTruthy();

    await user.type(screen.getByLabelText("Организация"), "employer-test");
    await user.type(screen.getByLabelText("Логин"), "alice");
    await user.type(screen.getByLabelText("Пароль"), "wrong-password");
    await user.click(screen.getByRole("button", { name: "Войти" }));

    expect(await screen.findByText("Неверный логин или пароль.")).toBeTruthy();
    expect(screen.queryByText(/alice/u)).toBeNull();
    expect(events.some((event) => event.outcome === "login-failed")).toBe(true);
  });

  test("offers an explicit retry when the API is unreachable", async () => {
    let online = false;
    const { http } = createHttpStub(async () => {
      if (!online) throw new TypeError("network down");
      return pendingResponse();
    });
    const user = userEvent.setup();
    renderRuntime({ session: newSession(), http });

    expect(await screen.findByRole("heading", { name: "Сервер недоступен" })).toBeTruthy();
    online = true;
    await user.click(screen.getByRole("button", { name: "Повторить" }));

    await waitFor(() => expect(query('[data-runtime-route="manager-workbench"]')).toBeTruthy());
  });

  test("requires a session seam and reports configuration errors with the contract code", () => {
    const error = captureError(() => createRuntimeRoutes(undefined as never));
    expect(error).toBeInstanceOf(RuntimeConfigurationError);
    expect((error as RuntimeConfigurationError).code).toBe("WEBRUNTIME_INVALID_INPUT");
  });
});

// ---------------------------------------------------------------------------
// Adapter wiring
// ---------------------------------------------------------------------------

describe("HTTP adapter wiring", () => {
  test("binds the workbench, editor and client-portal adapters to /api/v1 paths", async () => {
    const { transport, requests } = recordingTransport((request) => {
      if (request.path.endsWith("/transition")) return { ok: true, task: {} };
      return {};
    });
    const events: RuntimeAuditEvent[] = [];
    const wiring = createRuntimeRoutes({
      session: newSession(),
      transport,
      onAudit: (event) => {
        events.push(event);
      },
    });

    await wiring.adapters.workbench.listTasks({
      role: "manager",
      employeeId: "employee-1",
      executorScope: "current",
      statuses: ["ВРаботе"],
      search: "",
      sort: { columnId: "name", direction: "asc" },
      page: 1,
      pageSize: 20,
    });
    await wiring.adapters.workbench.listBoardTasks({
      role: "manager",
      employeeId: "employee-1",
      executorScope: "current",
      statuses: ["ВРаботе"],
      search: "",
      sort: { columnId: "name", direction: "asc" },
      page: 1,
      pageSize: 20,
    });
    await wiring.adapters.workbench.loadKpis({
      role: "manager",
      employeeId: "employee-1",
      statuses: ["ВРаботе"],
      search: "",
    });
    await wiring.adapters.workbench.requestTransition({
      taskId: "task-1",
      columnId: "in-work",
      fromStatus: "ПостановкаЗадачи",
      toStatus: "ВРаботе",
      expectedVersion: "3",
    });
    await wiring.adapters.entity.loadEditor({ entityType: "task", entityId: "task-1", mode: "internal" });
    await wiring.adapters.entity.saveEditor({
      entityType: "task",
      entityId: "task-1",
      mode: "internal",
      expectedVersion: "3",
      values: { name: "Задача" },
    });
    await wiring.adapters.clientPortal.listProjects({
      scope: { employerId: "employer-test", clientEmployeeId: "client-employee-1", canCreateTask: true },
    });
    await wiring.adapters.clientPortal.loadProject({
      scope: { employerId: "employer-test", clientEmployeeId: "client-employee-1", canCreateTask: true },
      id: "project-1",
    });
    await wiring.adapters.clientPortal.listTasks({
      scope: { employerId: "employer-test", clientEmployeeId: "client-employee-1", canCreateTask: true },
      page: 1,
      pageSize: 20,
    });

    expect(requests.map((request) => `${request.method} ${request.path}`)).toEqual([
      "GET /api/v1/tasks",
      "GET /api/v1/tasks/board",
      "GET /api/v1/tasks/kpis",
      "POST /api/v1/tasks/task-1/transition",
      "GET /api/v1/editor/task/task-1",
      "PUT /api/v1/editor/task/task-1",
      "GET /api/v1/client/projects",
      "GET /api/v1/client/projects/project-1",
      "GET /api/v1/client/tasks",
    ]);
    expect(requests[0]?.query?.role).toBe("manager");
    expect(requests[0]?.query?.sortColumn).toBe("name");
    expect(requests[3]?.headers?.["if-match"]).toBe("3");
    expect(requests[3]?.headers?.["idempotency-key"]).toBeTruthy();
    expect(requests[4]?.query?.mode).toBe("internal");
    expect(requests[5]?.headers?.["if-match"]).toBe("3");
    expect(events).toContainEqual({
      marker: "[WebRuntimeWiring][HttpAdapters][BLOCK_MAP_DTO]",
      outcome: "mapped",
    });

    const standalone = recordingTransport(() => ({}));
    const workbenchAdapter = createHttpWorkbenchApi({
      session: newSession(),
      transport: standalone.transport,
    });
    await workbenchAdapter.listTimelineTasks({
      role: "developer",
      employeeId: "employee-1",
      executorScope: "current",
      statuses: ["ВРаботе"],
      search: "",
      sort: { columnId: "name", direction: "asc" },
      page: 1,
      pageSize: 20,
    });
    const entityAdapter = createHttpEntityApi({
      session: newSession(),
      transport: standalone.transport,
    });
    await entityAdapter.loadEditor({ entityType: "project", entityId: "project-1", mode: "internal" });
    const portalAdapter = createHttpClientPortalApi({
      session: newSession(),
      transport: standalone.transport,
    });
    await portalAdapter.listProblems({
      scope: { employerId: "employer-test", clientEmployeeId: "client-employee-1", canCreateTask: false },
    });
    expect(standalone.requests.map((request) => request.path)).toEqual([
      "/api/v1/tasks/timeline",
      "/api/v1/editor/project/project-1",
      "/api/v1/client/problems",
    ]);
  });

  test("exchanges demo credentials through POST /api/v1/session/login", async () => {
    const { http, calls } = createHttpStub(async () =>
      jsonResponse({
        token: "login-token-value",
        csrfToken: "login-csrf-value",
        expiresAt: "2026-11-29T00:00:00.000Z",
        actor: MANAGER,
      }),
    );
    const wiring = createRuntimeRoutes({ session: newSession(), http });
    const issued = await wiring.login({
      kind: "internal",
      employerId: "employer-test",
      login: "manager-1",
      password: "secret-value",
    });
    expect(issued.actor.id).toBe(MANAGER.id);
    expect(issued.tokens.token).toBe("login-token-value");
    expect(calls[0]?.url).toBe("/api/v1/session/login");
    expect(calls[0]?.init?.method).toBe("POST");

    const refused = createHttpStub(async () => jsonResponse({ error: { code: "DOMAINHTTP_UNAUTHENTICATED" } }, 401));
    const refusedWiring = createRuntimeRoutes({ session: newSession(), http: refused.http });
    const failure = await refusedWiring.login({
      kind: "internal",
      employerId: "employer-test",
      login: "manager-1",
      password: "wrong",
    }).then(
      () => null,
      (error: unknown) => error,
    );
    expect(failure).toBeTruthy();
    expect((failure as { code?: string }).code).toBe("WEBRUNTIME_AUTH_FAILED");
  });

  test("maps a 401 transport failure to the expired surface without leaking the token", async () => {
    const { transport } = failingTransport(
      new DomainHttpTransportError(401, "DOMAINHTTP_UNAUTHENTICATED", "expired"),
    );
    const { session, events } = renderRuntime({ session: newSession(), transport });
    expect(await screen.findByRole("heading", { name: "Сеанс истёк" })).toBeTruthy();
    expect(session.getToken()).toBeNull();
    expect(query('[data-runtime-state="expired"]')).toBeTruthy();
    expect(events.some((event) => event.outcome === "session-expired")).toBe(true);
    expect(document.body.textContent).not.toContain("runtime-test-token");
  });
});

// ---------------------------------------------------------------------------
// Accessibility, markers and source hygiene
// ---------------------------------------------------------------------------

describe("runtime accessibility and audit", () => {
  test("keeps shell landmarks/skip link and moves focus to the runtime region on route change", () => {
    const { props, rerender } = renderRuntime({ path: "/workspace/manager", actor: MANAGER });
    expect(screen.getByRole("link", { name: "Перейти к содержимому" })).toBeTruthy();
    expect(screen.getByRole("banner")).toBeTruthy();
    expect(screen.getByRole("navigation", { name: "Основная навигация" })).toBeTruthy();
    expect(screen.getByRole("main")).toBeTruthy();
    const content = query<HTMLElement>("[data-runtime-content]");
    expect(content).toBeTruthy();
    expect(document.activeElement).toBe(content);

    const navLink = screen.getByRole("link", { name: "Задачи" });
    navLink.focus();
    expect(document.activeElement).toBe(navLink);

    rerender(h(RuntimeRoutes, { ...props, path: "/workspace/developer", actor: DEVELOPER }));
    expect(query('[data-runtime-route="developer-workbench"]')).toBeTruthy();
    expect(document.activeElement).toBe(query<HTMLElement>("[data-runtime-content]"));
  });

  test("emits exactly the two V-M-066 markers with payload-free events", () => {
    const { transport } = pendingTransport();
    const adapterEvents: RuntimeAuditEvent[] = [];
    const wiring = createRuntimeRoutes({
      session: newSession(),
      transport,
      onAudit: (event) => {
        adapterEvents.push(event);
      },
    });
    expect(wiring.routes.length).toBeGreaterThan(10);
    const { events: mountEvents } = renderRuntime({ session: newSession(), transport });
    const events = [...adapterEvents, ...mountEvents];
    expect(events.some((event) => event.marker === RUNTIME_AUDIT_MARKERS[0])).toBe(true);
    expect(events.some((event) => event.marker === RUNTIME_AUDIT_MARKERS[1])).toBe(true);
    const serialized = JSON.stringify(events);
    expect(serialized).not.toContain("runtime-test-token");
    expect(serialized).not.toContain("runtime-test-csrf");
    for (const event of events) {
      expect(Object.keys(event).sort()).toEqual(["marker", "outcome"]);
    }
  });

  test("runtime sources never call fetch, use localStorage or render unsafe HTML", () => {
    const directory = new URL(".", import.meta.url);
    const files = readdirSync(directory).filter(
      (name) => /\.(ts|tsx)$/u.test(name) && name !== "index.test.tsx",
    );
    expect(files.length).toBeGreaterThanOrEqual(6);
    const sources = new Map(files.map((file) => [file, readFileSync(new URL(file, directory), "utf8")]));
    const stripComments = (source: string): string =>
      source.replace(/\/\*[\s\S]*?\*\//gu, "").replace(/^\s*\/\/.*$/gmu, "");
    for (const [file, rawSource] of sources) {
      const source = stripComments(rawSource);
      expect(`${file}:fetch:${/\bfetch\s*\(/u.test(source)}`).toBe(`${file}:fetch:false`);
      expect(`${file}:localStorage:${/localStorage\s*[.[]/u.test(source)}`).toBe(`${file}:localStorage:false`);
      expect(`${file}:unsafeHtml:${/dangerouslySetInnerHTML|innerHTML\s*=|document\.write|\beval\s*\(/u.test(source)}`).toBe(
        `${file}:unsafeHtml:false`,
      );
      if (file !== "session.ts") {
        expect(`${file}:sessionStorage:${/sessionStorage/u.test(source)}`).toBe(`${file}:sessionStorage:false`);
      }
    }
    const combined = [...sources.values()].join("\n");
    expect(combined).toContain("[WebRuntimeWiring][RuntimeRoutes][BLOCK_MOUNT_ROUTE]");
    expect(combined).toContain("[WebRuntimeWiring][HttpAdapters][BLOCK_MAP_DTO]");
  });
});
