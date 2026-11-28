import { afterAll, afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { act, createElement as h } from "react";
import {
  AppRoutes,
  CLIENT_IDENTITY_ROLES,
  DesignSystem,
  IDENTITY_PERMISSIONS,
  IDENTITY_ROLES,
  INTERNAL_IDENTITY_ROLES,
  PERSONA_ALIASES,
  PermissionGate,
} from "./index";
import {
  APP_ROUTES,
  PERSONA_ALIAS_LABELS,
  checkPermissionAccess,
  checkRouteAccess,
  findRoute,
  getPermittedNavigation,
  hasPermission,
  parseActorDto,
  resolveActorPersona,
  resolveLandingPath,
  type ActorDto,
  type ActorKind,
  type AuthAdapter,
  type IdentityPermission,
  type IdentityRole,
  type ShellAuditEvent,
} from "./model";

let dom: JSDOM;
let viewportWidth = 1_280;
let render: typeof import("@testing-library/react").render;
let cleanup: typeof import("@testing-library/react").cleanup;
let screen: typeof import("@testing-library/react").screen;
let within: typeof import("@testing-library/react").within;
let waitFor: typeof import("@testing-library/react").waitFor;
let userEvent: typeof import("@testing-library/user-event").default;

type MediaListener = (event: MediaQueryListEvent) => void;
const mediaListeners = new Set<MediaListener>();
const originalGlobalDescriptors = new Map<string, PropertyDescriptor | undefined>();

function installGlobal(name: string, value: unknown): void {
  originalGlobalDescriptors.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
  Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
}

function setViewport(width: number): void {
  viewportWidth = width;
  Object.defineProperty(dom.window, "innerWidth", { configurable: true, writable: true, value: width });
  for (const listener of mediaListeners) {
    listener({ matches: width <= 760, media: "(max-width: 760px)" } as MediaQueryListEvent);
  }
}

let ownsDom = false;

async function setupDom(): Promise<void> {
  const existing = (globalThis as { window?: Window }).window;
  if (existing && existing.document) {
    // Another web suite may have installed a shared JSDOM first; reuse it so the
    // testing-library singleton keeps pointing at the document tests render into.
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
      get matches() { return query === "(max-width: 760px)" && viewportWidth <= 760; },
      media: query,
      onchange: null,
      addListener(listener: MediaListener) { mediaListeners.add(listener); },
      removeListener(listener: MediaListener) { mediaListeners.delete(listener); },
      addEventListener(_type: string, listener: EventListenerOrEventListenerObject) {
        if (typeof listener === "function") mediaListeners.add(listener as MediaListener);
      },
      removeEventListener(_type: string, listener: EventListenerOrEventListenerObject) {
        if (typeof listener === "function") mediaListeners.delete(listener as MediaListener);
      },
      dispatchEvent() { return true; },
    }),
  });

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
  act(() => setViewport(1_280));
  dom.window.localStorage.clear();
  dom.window.sessionStorage.clear();
});

afterEach(() => {
  cleanup();
  mock.restore();
});

afterAll(() => {
  mediaListeners.clear();
  if (ownsDom) dom.window.close();
  for (const [name, descriptor] of originalGlobalDescriptors) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else Reflect.deleteProperty(globalThis, name);
  }
});

function makeActor(roles: readonly IdentityRole[], permissions: readonly IdentityPermission[], kind: ActorKind = "internal"): ActorDto {
  return {
    id: `actor-${kind}-${roles[0] ?? "permission-only"}`,
    kind,
    employerId: "employer-test",
    roles,
    permissions,
    projectAssignments: [],
  };
}

/** Test-only mirror of M-003 ROLE_PERMISSIONS so actors carry realistic server-effective grants. */
const ROLE_EFFECTIVE_PERMISSIONS = {
  administrator: IDENTITY_PERMISSIONS,
  manager: ["task:read", "task:create", "task:update", "task:comment", "task:assign", "project:read", "project:update", "rate:read", "internalComment:read"],
  responsible: ["task:read", "task:update", "task:comment"],
  executor: ["task:read", "task:update", "task:comment"],
  initiator: ["task:read", "task:comment"],
  curator: ["task:read", "task:update", "task:comment", "internalComment:read"],
  auditor: ["task:read", "project:read", "payroll:read", "rate:read", "taxId:read", "internalComment:read"],
  viewer: ["task:read", "project:read"],
  client_administrator: ["task:read", "task:create", "task:comment", "project:read"],
  client_manager: ["task:read", "task:create", "task:comment", "project:read"],
  client_member: ["task:read", "task:create", "task:comment", "project:read"],
  client_viewer: ["task:read", "project:read"],
} as const satisfies Readonly<Record<IdentityRole, readonly IdentityPermission[]>>;

function rolePermissions(...roles: readonly IdentityRole[]): readonly IdentityPermission[] {
  return [...new Set(roles.flatMap((role) => ROLE_EFFECTIVE_PERMISSIONS[role]))];
}

const roleScenarios = [
  {
    role: "manager",
    actorRole: "manager",
    kind: "internal",
    permissions: ["project:read"],
    path: "/workspace/manager",
    heading: "Рабочее место руководителя",
    visible: ["Рабочее место руководителя", "Проекты"],
  },
  {
    role: "developer",
    actorRole: "executor",
    kind: "internal",
    permissions: ["task:read"],
    path: "/workspace/developer",
    heading: "Рабочее место разработчика",
    visible: ["Рабочее место разработчика", "Задачи"],
  },
  {
    role: "first-line support",
    actorRole: "initiator",
    kind: "internal",
    permissions: rolePermissions("initiator"),
    path: "/workspace/support",
    heading: "Первая линия поддержки",
    visible: ["Рабочее место разработчика", "Рабочее место поддержки", "Задачи", "Сервис-деск"],
  },
  {
    role: "client",
    actorRole: "client_member",
    kind: "client",
    permissions: ["project:read"],
    path: "/workspace/client",
    heading: "Кабинет клиента",
    visible: ["Кабинет клиента"],
  },
  {
    role: "finance",
    actorRole: "auditor",
    kind: "internal",
    permissions: ["payroll:read", "rate:read"],
    path: "/workspace/finance",
    heading: "Рабочее место финансов",
    visible: ["Рабочее место финансов", "Биллинг", "Зарплаты"],
  },
  {
    role: "administrator",
    actorRole: "administrator",
    kind: "internal",
    permissions: ["user:manage", "internalComment:read"],
    path: "/workspace/admin",
    heading: "Панель администратора",
    visible: ["Рабочее место администратора", "Пользователи и доступ", "Аудит"],
  },
] as const;

describe("M-008 role landing and permission-aware navigation", () => {
  for (const scenario of roleScenarios) {
    test(`${scenario.role} lands on the authorized workspace with only permitted links`, () => {
      const actor = makeActor([scenario.actorRole], scenario.permissions, scenario.kind);
      const onNavigate = mock((_path: string) => undefined);
      render(h(AppRoutes, { actor, path: "/", onNavigate }));

      expect(screen.getByRole("heading", { level: 1, name: scenario.heading })).toBeTruthy();
      expect(onNavigate).toHaveBeenCalledWith(scenario.path);

      const navigation = screen.getByRole("navigation", { name: "Основная навигация" });
      const links = within(navigation).getAllByRole("link");
      expect(links.map((link) => link.textContent?.trim())).toEqual([...scenario.visible]);
      expect(links.find((link) => link.getAttribute("href") === scenario.path)?.getAttribute("aria-current")).toBe("page");

      for (const route of APP_ROUTES) {
        if (!(scenario.visible as readonly string[]).includes(route.label)) {
          expect(within(navigation).queryByRole("link", { name: route.label })).toBeNull();
        }
      }
    });
  }

  test("a role name without its server-effective permission cannot grant access or a persona", () => {
    const actor = makeActor(["administrator"], []);
    render(h(AppRoutes, { actor, path: "/workspace/admin", onNavigate: () => undefined }));

    expect(screen.getByRole("heading", { level: 1, name: "Доступ запрещён" })).toBeTruthy();
    expect(screen.getByText("APPSHELL_POLICY_VIOLATION")).toBeTruthy();
    expect(screen.getByText("Нет доступных разделов.")).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Рабочее место администратора" })).toBeNull();
    expect(resolveActorPersona(actor)).toBeUndefined();
    expect(resolveLandingPath(actor)).toBeUndefined();
  });

  test("an explicit permission can select a landing even when no role claim is present", () => {
    const actor = makeActor(["viewer"], ["task:read"]);
    const onNavigate = mock((_path: string) => undefined);
    render(h(AppRoutes, { actor, path: "/", onNavigate }));

    expect(screen.getByRole("heading", { level: 1, name: "Рабочее место разработчика" })).toBeTruthy();
    expect(onNavigate).toHaveBeenCalledWith("/workspace/developer");
  });

  test("canonical initiator and curator actors reach support with realistic task:comment permissions", () => {
    for (const role of ["initiator", "curator"] as const) {
      const actor = makeActor([role], rolePermissions(role));
      expect(actor.permissions).toContain("task:comment");
      expect(resolveActorPersona(actor)?.alias).toBe("support");
      expect(resolveLandingPath(actor)).toBe("/workspace/support");
      const view = render(h(AppRoutes, { actor, path: "/", onNavigate: () => undefined }));
      expect(screen.getByRole("heading", { level: 1, name: "Первая линия поддержки" })).toBeTruthy();
      view.unmount();
    }
  });

  test("multi-role persona priority is deterministic and route eyebrows always belong to the route", () => {
    const managerAndExecutor = makeActor(["manager", "executor"], rolePermissions("manager", "executor"));
    const executorAndCurator = makeActor(["executor", "curator"], rolePermissions("executor", "curator"));
    expect(resolveActorPersona(makeActor(["executor"], rolePermissions("executor")))?.alias).toBe("developer");
    expect(resolveActorPersona(executorAndCurator)?.alias).toBe("developer");
    expect(resolveActorPersona(managerAndExecutor)?.alias).toBe("manager");
    expect(resolveLandingPath(managerAndExecutor)).toBe("/workspace/manager");

    const onNavigate = () => undefined;
    const view = render(h(AppRoutes, { actor: managerAndExecutor, path: "/workspace/developer", onNavigate }));
    const main = screen.getByRole("main");
    expect(within(main).getByRole("heading", { level: 1, name: "Рабочее место разработчика" })).toBeTruthy();
    expect(within(main).getByText(PERSONA_ALIAS_LABELS.developer, { selector: ".sup-eyebrow" })).toBeTruthy();
    expect(within(main).queryByText(PERSONA_ALIAS_LABELS.manager, { selector: ".sup-eyebrow" })).toBeNull();

    view.rerender(h(AppRoutes, { actor: managerAndExecutor, path: "/workspace/support", onNavigate }));
    expect(within(main).getByRole("heading", { level: 1, name: "Первая линия поддержки" })).toBeTruthy();
    expect(within(main).getByText(PERSONA_ALIAS_LABELS.support, { selector: ".sup-eyebrow" })).toBeTruthy();
    expect(within(main).queryByText(PERSONA_ALIAS_LABELS.manager, { selector: ".sup-eyebrow" })).toBeNull();
  });
});

describe("M-008 denied routes and experience isolation", () => {
  test("a denied known route renders an accessible 403 without leaking its navigation", () => {
    const actor = makeActor(["manager"], ["project:read"]);
    render(h(AppRoutes, { actor, path: "/workspace/finance", onNavigate: () => undefined }));

    const alert = screen.getByRole("alert");
    expect(within(alert).getByRole("heading", { level: 1, name: "Доступ запрещён" })).toBeTruthy();
    expect(within(alert).getByText("APPSHELL_POLICY_VIOLATION")).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Рабочее место финансов" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Рабочее место финансов" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Биллинг" })).toBeNull();
  });

  for (const role of ["manager", "curator", "auditor"] as const) {
    test(`${role} cannot open /admin/audit with internalComment:read but without user:manage`, () => {
      const actor = makeActor([role], rolePermissions(role));
      const auditRoute = findRoute("/admin/audit")!;
      expect(actor.permissions).toContain("internalComment:read");
      expect(actor.permissions).not.toContain("user:manage");
      expect(auditRoute.permission).toBe("user:manage");
      expect(checkRouteAccess(actor, auditRoute)).toEqual({
        allowed: false,
        code: "APPSHELL_POLICY_VIOLATION",
        reason: "missing-permission",
      });

      render(h(AppRoutes, { actor, path: "/admin/audit", onNavigate: () => undefined }));
      expect(screen.getByRole("heading", { level: 1, name: "Доступ запрещён" })).toBeTruthy();
      expect(screen.queryByRole("link", { name: "Аудит" })).toBeNull();
      expect(screen.queryByRole("heading", { level: 1, name: "Аудит" })).toBeNull();
    });
  }

  test("an administrator with effective user:manage can open /admin/audit", async () => {
    const actor = makeActor(["administrator"], rolePermissions("administrator"));
    const user = userEvent.setup();
    render(h(AppRoutes, { actor, path: "/admin/audit", onNavigate: () => undefined }));

    expect(screen.getByRole("heading", { level: 1, name: "Аудит" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Аудит" }).getAttribute("aria-current")).toBe("page");
    await user.click(screen.getByRole("button", { name: "Показать сведения о доступе" }));
    expect(screen.getByRole("region", { name: "Сведения о доступе" }).textContent).toContain("user:manage");
  });

  const isolationCases = [
    { name: "client cannot enter employee workspace", actor: makeActor(["client_member"], ["project:read"], "client"), path: "/workspace/manager", hidden: "Рабочее место руководителя" },
    { name: "client cannot enter finance workspace", actor: makeActor(["client_member"], ["payroll:read"], "client"), path: "/workspace/finance", hidden: "Рабочее место финансов" },
    { name: "client cannot enter admin workspace", actor: makeActor(["client_member"], ["user:manage"], "client"), path: "/workspace/admin", hidden: "Рабочее место администратора" },
    { name: "finance cannot enter admin workspace", actor: makeActor(["auditor"], ["payroll:read"]), path: "/workspace/admin", hidden: "Рабочее место администратора" },
    { name: "finance cannot enter client portal", actor: makeActor(["auditor"], ["payroll:read", "project:read"]), path: "/workspace/client", hidden: "Кабинет клиента" },
    { name: "admin cannot enter client portal", actor: makeActor(["administrator"], ["user:manage", "project:read"]), path: "/workspace/client", hidden: "Кабинет клиента" },
    { name: "admin without a finance permission cannot enter finance workspace", actor: makeActor(["administrator"], ["user:manage"]), path: "/workspace/finance", hidden: "Рабочее место финансов" },
  ] as const;

  for (const scenario of isolationCases) {
    test(scenario.name, () => {
      render(h(AppRoutes, { actor: scenario.actor, path: scenario.path, onNavigate: () => undefined }));
      expect(screen.getByRole("heading", { level: 1, name: "Доступ запрещён" })).toBeTruthy();
      expect(screen.queryByRole("link", { name: scenario.hidden })).toBeNull();
    });
  }

  test("actor kind remains an isolation boundary even if a client DTO contains internal permissions", () => {
    const actor = makeActor(["client_member"], ["project:read", "payroll:read", "user:manage"], "client");
    render(h(AppRoutes, { actor, path: "/workspace/finance", onNavigate: () => undefined }));

    expect(screen.getByRole("heading", { name: "Доступ запрещён" })).toBeTruthy();
    const navigation = screen.getByRole("navigation", { name: "Основная навигация" });
    expect(within(navigation).getAllByRole("link").map((link) => link.textContent?.trim())).toEqual(["Кабинет клиента", "Мои запросы"].filter((label) => {
      return actor.permissions.includes(label === "Кабинет клиента" ? "project:read" : "task:read");
    }));
  });

  test("PermissionGate denies a missing explicit permission and does not mount hidden content", () => {
    const actor = makeActor(["manager"], ["project:read"]);
    render(
      h(PermissionGate, {
        actor,
        permission: "payroll:read",
        audience: "finance",
        children: h("p", null, "Скрытое финансовое содержимое"),
      }),
    );
    expect(screen.getByRole("heading", { name: "Доступ запрещён" })).toBeTruthy();
    expect(screen.queryByText("Скрытое финансовое содержимое")).toBeNull();
  });

  test("PermissionGate fails closed for an invented shell permission without mounting content", () => {
    const actor = makeActor(["administrator"], [...IDENTITY_PERMISSIONS]);
    render(
      h(PermissionGate, {
        actor,
        permission: "shell.finance.workspace.read",
        audience: "finance",
        children: h("p", null, "Содержимое по вымышленному разрешению"),
      }),
    );
    expect(screen.getByRole("heading", { name: "Сессия недействительна" })).toBeTruthy();
    expect(screen.getByText("APPSHELL_INVALID_INPUT")).toBeTruthy();
    expect(screen.queryByText("Содержимое по вымышленному разрешению")).toBeNull();
    expect(hasPermission(actor, "shell.finance.workspace.read" as IdentityPermission)).toBe(false);
  });

  test("invalid actor input renders a typed session error without echoing the payload", () => {
    const invalid = {
      ...makeActor(["manager"], ["project:read"]),
      id: "raw-secret-value",
      roles: "manager",
    } as unknown as ActorDto;
    render(h(AppRoutes, { actor: invalid, path: "/workspace/manager", onNavigate: () => undefined }));

    expect(screen.getByRole("heading", { name: "Сессия недействительна" })).toBeTruthy();
    expect(screen.getByText("APPSHELL_INVALID_INPUT")).toBeTruthy();
    expect(screen.queryByText("raw-secret-value")).toBeNull();
  });

  test("a valid actor with no permitted routes gets an explicit no-access state at / instead of 404", () => {
    const actor = makeActor(["viewer"], []);
    const onNavigate = mock((_path: string) => undefined);
    render(h(AppRoutes, { actor, path: "/", onNavigate }));

    expect(screen.getByRole("heading", { level: 1, name: "Нет доступных разделов" })).toBeTruthy();
    expect(screen.getByText("403")).toBeTruthy();
    expect(screen.getByText("APPSHELL_POLICY_VIOLATION")).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Страница не найдена" })).toBeNull();
    expect(screen.getByText("Нет доступных разделов.")).toBeTruthy();
    expect(within(screen.getByRole("navigation", { name: "Основная навигация" })).queryAllByRole("link")).toEqual([]);
    expect(onNavigate).not.toHaveBeenCalled();
  });

  test("unauthenticated / gets a safe 401 sign-in state without route metadata", () => {
    const onNavigate = mock((_path: string) => undefined);
    render(h(AppRoutes, { actor: null, path: "/", onNavigate }));

    expect(screen.getByRole("heading", { level: 1, name: "Требуется вход" })).toBeTruthy();
    expect(screen.getByText("401")).toBeTruthy();
    expect(screen.getByText("Войдите в систему, чтобы открыть разделы, доступные вашей учётной записи.")).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Страница не найдена" })).toBeNull();
    expect(within(screen.getByRole("navigation", { name: "Основная навигация" })).queryAllByRole("link")).toEqual([]);
    expect(onNavigate).not.toHaveBeenCalled();
  });

  test("an unknown route renders 404 rather than disclosing route metadata", () => {
    const actor = makeActor(["manager"], ["project:read"]);
    render(h(AppRoutes, { actor, path: "/unknown/private-route-name", onNavigate: () => undefined }));
    expect(screen.getByRole("heading", { name: "Страница не найдена" })).toBeTruthy();
    expect(screen.queryByText("private-route-name")).toBeNull();
  });
});

describe("M-008 canonical M-003 DTO and permission contract", () => {
  test("the browser model mirrors exactly the 12 canonical roles and 13 effective permissions", () => {
    expect([...IDENTITY_ROLES]).toEqual([
      "administrator", "manager", "responsible", "executor", "initiator", "curator", "auditor", "viewer",
      "client_administrator", "client_manager", "client_member", "client_viewer",
    ]);
    expect([...INTERNAL_IDENTITY_ROLES]).toHaveLength(8);
    expect([...CLIENT_IDENTITY_ROLES]).toHaveLength(4);
    expect([...IDENTITY_PERMISSIONS]).toEqual([
      "task:read", "task:create", "task:update", "task:comment", "task:assign",
      "project:read", "project:create", "project:update", "user:manage", "payroll:read",
      "rate:read", "taxId:read", "internalComment:read",
    ]);
    expect([...PERSONA_ALIASES]).toEqual(["manager", "developer", "support", "client", "finance", "administrator"]);
    expect(APP_ROUTES.every((route) => (IDENTITY_PERMISSIONS as readonly string[]).includes(route.permission))).toBe(true);
    expect(APP_ROUTES.every((route) => !String(route.permission).startsWith("shell."))).toBe(true);
  });

  test("every canonical role parses only for its actor kind and exposes only permission-gated navigation", () => {
    for (const role of IDENTITY_ROLES) {
      const kind: ActorKind = role.startsWith("client_") ? "client" : "internal";
      const permissions = [...IDENTITY_PERMISSIONS];
      const actor = makeActor([role], permissions, kind);
      expect(parseActorDto(actor).ok).toBe(true);
      const navigation = getPermittedNavigation(actor);
      expect(navigation.length).toBeGreaterThan(0);
      expect(navigation.every((route) => route.audience === "client" ? kind === "client" : kind === "internal")).toBe(true);
      expect(resolveLandingPath(actor)).toBeTruthy();
      expect(navigation.some((route) => route.path === resolveLandingPath(actor))).toBe(true);
    }
  });

  test("canonical roles, duplicates, kind mismatches and invented permissions fail closed", () => {
    const invalidActors = [
      makeActor(["developer" as IdentityRole], ["task:read"]),
      makeActor(["client" as IdentityRole], ["task:read"], "client"),
      makeActor(["administrator"], ["user:manage"], "client"),
      makeActor(["manager", "manager"], ["task:read"]),
      makeActor(["manager"], ["task:read", "task:read"]),
      makeActor(["manager"], ["shell.tasks.read" as IdentityPermission]),
    ];
    for (const actor of invalidActors) {
      expect(parseActorDto(actor)).toEqual({ ok: false, code: "APPSHELL_INVALID_INPUT" });
      expect(checkRouteAccess(actor, findRoute("/workspace/manager")!)).toEqual({
        allowed: false,
        code: "APPSHELL_INVALID_INPUT",
        reason: "invalid-actor",
      });
      expect(getPermittedNavigation(actor)).toEqual([]);
    }
  });

  test("personas require both a canonical role and a relevant effective permission", () => {
    expect(resolveActorPersona(makeActor(["manager"], ["project:read"]))?.label).toBe(PERSONA_ALIAS_LABELS.manager);
    expect(resolveActorPersona(makeActor(["executor"], ["task:read"]))?.label).toBe(PERSONA_ALIAS_LABELS.developer);
    expect(resolveActorPersona(makeActor(["initiator"], ["task:comment"]))?.label).toBe(PERSONA_ALIAS_LABELS.support);
    expect(resolveActorPersona(makeActor(["curator"], ["task:comment"]))?.label).toBe(PERSONA_ALIAS_LABELS.support);
    expect(resolveActorPersona(makeActor(["executor"], ["task:comment"]))).toBeUndefined();
    expect(resolveActorPersona(makeActor(["client_manager"], ["project:read"], "client"))?.label).toBe(PERSONA_ALIAS_LABELS.client);
    expect(resolveActorPersona(makeActor(["auditor"], ["payroll:read"]))?.label).toBe(PERSONA_ALIAS_LABELS.finance);
    expect(resolveActorPersona(makeActor(["administrator"], ["user:manage"]))?.label).toBe(PERSONA_ALIAS_LABELS.administrator);
    expect(resolveActorPersona(makeActor(["manager"], []))).toBeUndefined();
    expect(resolveActorPersona(makeActor(["auditor"], ["payroll:read"], "client"))).toBeUndefined();
  });

  test("permission and route checks default-deny unknown values while preserving actor-kind isolation", () => {
    const actor = makeActor(["auditor"], ["payroll:read"]);
    expect(checkPermissionAccess(actor, "shell.finance.workspace.read", "finance")).toEqual({
      allowed: false,
      code: "APPSHELL_INVALID_INPUT",
      reason: "unknown-permission",
    });
    expect(checkPermissionAccess(null, "shell.finance.workspace.read", "finance")).toEqual({
      allowed: false,
      code: "APPSHELL_INVALID_INPUT",
      reason: "unknown-permission",
    });
    expect(checkPermissionAccess(makeActor(["client_member"], ["payroll:read"], "client"), "payroll:read", "finance")).toEqual({
      allowed: false,
      code: "APPSHELL_POLICY_VIOLATION",
      reason: "audience-mismatch",
    });
    expect(checkPermissionAccess(actor, "payroll:read", "finance")).toEqual({ allowed: true });
  });
});

describe("M-008 keyboard and responsive semantics", () => {
  test("keyboard-only users can skip content, operate notifications and use the primary action with visible focus", async () => {
    const actor = makeActor(["manager"], ["project:read"]);
    const user = userEvent.setup();
    render(h(AppRoutes, { actor, path: "/workspace/manager", onNavigate: () => undefined }));

    await user.tab();
    const skipLink = screen.getByRole("link", { name: "Перейти к содержимому" });
    expect(document.activeElement).toBe(skipLink);
    expect(getComputedStyle(skipLink).outlineStyle).toBe("solid");
    expect(getComputedStyle(skipLink).outlineWidth).toBe("3px");

    const notificationButton = screen.getByRole("button", { name: "Уведомления: нет новых" });
    for (let index = 0; index < 12 && document.activeElement !== notificationButton; index += 1) {
      await user.tab();
    }
    expect(document.activeElement).toBe(notificationButton);
    await user.keyboard("{Enter}");
    const notificationPanel = screen.getByRole("region", { name: "Центр уведомлений" });
    expect(notificationButton.getAttribute("aria-expanded")).toBe("true");

    const closeNotifications = within(notificationPanel).getByRole("button", { name: "Закрыть центр уведомлений" });
    await user.tab();
    expect(document.activeElement).toBe(closeNotifications);
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("region", { name: "Центр уведомлений" })).toBeNull();
    expect(document.activeElement).toBe(notificationButton);

    const primaryAction = screen.getByRole("button", { name: "Показать сведения о доступе" });
    for (let index = 0; index < 16 && document.activeElement !== primaryAction; index += 1) {
      await user.tab();
    }
    expect(document.activeElement).toBe(primaryAction);
    expect(getComputedStyle(primaryAction).outlineStyle).toBe("solid");
    await user.keyboard("{Enter}");
    expect(screen.getByRole("region", { name: "Сведения о доступе" })).toBeTruthy();
    expect(primaryAction.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByRole("region", { name: "Сведения о доступе" }).textContent).toContain("project:read");
  });

  test("a narrow viewport exposes semantic mobile navigation, preserves focus and wraps long labels", async () => {
    act(() => setViewport(390));
    const longLabel = `Раздел${"безпереносов".repeat(24)}`;
    const longRoute = { ...APP_ROUTES[0]!, label: longLabel };
    const actor = makeActor(["manager"], ["project:read"]);
    const user = userEvent.setup();
    render(h(AppRoutes, { actor, path: "/workspace/manager", routes: [longRoute], onNavigate: () => undefined }));

    const menuButton = screen.getByRole("button", { name: "Открыть навигацию" });
    expect(menuButton.getAttribute("aria-expanded")).toBe("false");
    expect(menuButton.getAttribute("aria-controls")).toBeTruthy();
    expect(screen.queryByRole("navigation", { name: "Основная навигация" })).toBeNull();

    menuButton.focus();
    await user.keyboard("{Enter}");
    const navigation = screen.getByRole("navigation", { name: "Основная навигация" });
    expect(menuButton.getAttribute("aria-expanded")).toBe("true");
    const navigationLink = within(navigation).getByRole("link", { name: longLabel });
    expect(navigationLink.textContent).toBe(longLabel);

    const main = screen.getByRole("main");
    expect(main.id).toBe("sup-main-content");
    expect(getComputedStyle(main).overflowWrap).toBe("anywhere");
    expect(getComputedStyle(navigationLink).overflowWrap).toBe("anywhere");
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.getByRole("banner")).toBeTruthy();
    expect(screen.getByRole("contentinfo")).toBeTruthy();

    for (let index = 0; index < 6 && document.activeElement !== navigationLink; index += 1) {
      await user.tab();
    }
    expect(document.activeElement).toBe(navigationLink);
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("navigation", { name: "Основная навигация" })).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(menuButton));
  });

  test("the narrow notification panel stays anchored below its wrapped header-actions container", async () => {
    act(() => setViewport(390));
    const actor = makeActor(["manager"], rolePermissions("manager"));
    const user = userEvent.setup();
    render(h(AppRoutes, { actor, path: "/workspace/manager", onNavigate: () => undefined }));

    const notificationButton = screen.getByRole("button", { name: "Уведомления: нет новых" });
    await user.click(notificationButton);
    const panel = screen.getByRole("region", { name: "Центр уведомлений" });
    const notificationContainer = notificationButton.parentElement;
    expect(panel.classList.contains("sup-notification__panel")).toBe(true);
    expect(notificationContainer?.classList.contains("sup-notification")).toBe(true);
    expect(notificationContainer?.parentElement?.classList.contains("sup-header__actions")).toBe(true);
    expect(panel.parentElement).toBe(notificationContainer);

    const panelStyle = getComputedStyle(panel);
    const verticalAnchor = `${panelStyle.top} ${panelStyle.insetBlockStart}`;
    expect(panelStyle.position).toBe("absolute");
    expect(verticalAnchor).toContain("100%");
    expect(verticalAnchor).not.toContain("5.5rem");
    expect(notificationButton.getAttribute("aria-expanded")).toBe("true");
  });
});

describe("M-008 session boundary, design system and audit markers", () => {
  test("sign-out is delegated to the auth adapter and never writes tokens or payloads to Web Storage", async () => {
    const actor = makeActor(["manager"], ["project:read"]);
    const getCurrentSession = mock(async (): Promise<{ actor: ActorDto } | null> => ({ actor }));
    const signOut = mock(async (): Promise<void> => undefined);
    const authAdapter: AuthAdapter = { getCurrentSession, signOut };
    const storageWrite = spyOn(dom.window.Storage.prototype, "setItem");
    const user = userEvent.setup();

    render(h(AppRoutes, { actor, path: "/workspace/manager", authAdapter, onNavigate: () => undefined }));
    await user.click(screen.getByRole("button", { name: "Выйти" }));
    await waitFor(() => expect(signOut).toHaveBeenCalledTimes(1));

    expect(getCurrentSession).not.toHaveBeenCalled();
    expect(storageWrite).not.toHaveBeenCalled();
    expect(dom.window.localStorage.length).toBe(0);
    expect(dom.window.sessionStorage.length).toBe(0);

    const implementationSources = ["model.ts", "AppShell.tsx", "AppRoutes.tsx", "design-system.tsx", "styles.ts", "index.tsx"]
      .map((file) => readFileSync(new URL(file, import.meta.url), "utf8"))
      .join("\n");
    expect(implementationSources).not.toMatch(/\b(?:localStorage|sessionStorage)\b/u);

    const forbiddenBrowserImport = /\b(?:from\s*|import\s*(?:\(\s*)?)["'](?:node:|@sup\/(?:api|domain|runtime)|drizzle|postgres)/u;
    expect(implementationSources).not.toMatch(forbiddenBrowserImport);
    for (const source of [
      'import { runtime } from "@sup/runtime";',
      'import("@sup/api");',
      'import "node:fs";',
      'import "@sup/domain";',
    ]) {
      expect(source).toMatch(forbiddenBrowserImport);
    }

    const testSource = readFileSync(new URL("index.test.ts", import.meta.url), "utf8");
    expect(testSource).toMatch(/\bfrom\s+["']node:fs["']/u);
    expect(testSource).toMatch(/\bfrom\s+["']jsdom["']/u);
    expect('import { JSDOM } from "jsdom";').not.toMatch(forbiddenBrowserImport);
  });

  test("design-system primitives expose Russian labels, badges and a keyboard-native primary button", async () => {
    const action = mock(() => undefined);
    const user = userEvent.setup();
    render(h(DesignSystem, { onPrimaryAction: action }));

    expect(screen.getByRole("heading", { name: "Единый визуальный язык" })).toBeTruthy();
    expect(screen.getByText("Доступно")).toBeTruthy();
    expect(screen.getByText("Требует внимания")).toBeTruthy();
    const primary = screen.getByRole("button", { name: "Основное действие" });
    primary.focus();
    await user.keyboard("{Enter}");
    expect(action).toHaveBeenCalledTimes(1);
  });

  test("required audit markers contain only fixed marker and outcome fields", () => {
    const audit = mock((_event: ShellAuditEvent) => undefined);
    const actor = makeActor(["manager"], ["project:read"]);
    render(h(AppRoutes, { actor, path: "/workspace/manager", onNavigate: () => undefined, onAudit: audit }));

    const events = audit.mock.calls.map(([event]) => event);
    expect(events).toContainEqual({ marker: "[AppShell][PermissionGate][BLOCK_CHECK_ROUTE]", outcome: "allowed" });
    expect(events).toContainEqual({ marker: "[AppShell][AppRoutes][BLOCK_RENDER_SHELL]", outcome: "rendered" });
    for (const event of events) {
      expect(Object.keys(event).sort()).toEqual(["marker", "outcome"]);
    }
  });

  test("the shell render marker is emitted once for each authorized route change", () => {
    const audit = mock((_event: ShellAuditEvent) => undefined);
    const actor = makeActor(["manager", "executor"], rolePermissions("manager", "executor"));
    const onNavigate = () => undefined;
    const view = render(h(AppRoutes, { actor, path: "/workspace/manager", onNavigate, onAudit: audit }));
    const renderMarker = "[AppShell][AppRoutes][BLOCK_RENDER_SHELL]";
    const renderMarkerCount = () => audit.mock.calls.filter(([event]) => event.marker === renderMarker).length;

    expect(renderMarkerCount()).toBe(1);
    view.rerender(h(AppRoutes, { actor, path: "/projects", onNavigate, onAudit: audit }));
    expect(screen.getByRole("heading", { level: 1, name: "Проекты" })).toBeTruthy();
    expect(renderMarkerCount()).toBe(2);

    view.rerender(h(AppRoutes, { actor, path: "/projects", onNavigate, onAudit: audit }));
    expect(renderMarkerCount()).toBe(2);
  });

  test("audit markers report denied outcomes without actor or route payloads", () => {
    const audit = mock((_event: ShellAuditEvent) => undefined);
    const actor = makeActor(["manager"], ["project:read"]);
    render(h(AppRoutes, { actor, path: "/workspace/finance", onNavigate: () => undefined, onAudit: audit }));

    const events = audit.mock.calls.map(([event]) => event);
    expect(events).toContainEqual({ marker: "[AppShell][PermissionGate][BLOCK_CHECK_ROUTE]", outcome: "denied" });
    expect(events).toContainEqual({ marker: "[AppShell][AppRoutes][BLOCK_RENDER_SHELL]", outcome: "rendered" });
    for (const event of events) {
      expect(Object.keys(event).sort()).toEqual(["marker", "outcome"]);
    }
  });
});
