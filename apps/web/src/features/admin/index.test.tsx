import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";
import { act } from "react";
import { QueryClient } from "@tanstack/react-query";
import type { ActorDto, IdentityPermission, IdentityRole } from "@sup/web/shell";
import {
  ADMIN_AUDIT_MARKERS,
  AdminApiError,
  AdminWorkspace,
  JobsPanel,
  buildAccessDerivation,
  createRerunIdempotencyKey,
  describeSecretReferences,
  formatAdminDateTime,
  isBoundedErrorCode,
  validateAuditFilter,
  type AdminAccessReport,
  type AdminAccessRequest,
  type AdminApi,
  type AdminAuditEntry,
  type AdminAuditFilter,
  type AdminJobInspectionJob,
  type AdminJobInspectionView,
  type AdminJobRerunResult,
  type AdminJobRunRequest,
  type AdminJobRunState,
  type AdminJobRunView,
  type AdminJobsRequest,
  type AdminUserRow,
  type AdminUsersRequest,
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
let ownsDom = false;

function installGlobal(name: string, value: unknown): void {
  originalGlobalDescriptors.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
  Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
}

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

const ADMIN = makeActor(["administrator"], ["user:manage", "task:read", "project:read", "payroll:read"]);
const MANAGER = makeActor(["manager"], ["task:read", "project:read"]);

function makeUser(overrides: Partial<AdminUserRow> & { readonly id: string; readonly login: string }): AdminUserRow {
  return {
    tenantId: "tenant-1",
    kind: "internal",
    displayName: "Пользователь",
    employerId: "employer-1",
    roleIds: ["role-1"],
    roleNames: ["Роль"],
    groupIds: [],
    disabled: false,
    version: 1,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-11-01T00:00:00.000Z",
    lastActivityAt: "2026-11-28T09:15:00.000Z",
    credentialReferences: { password: null, token: null },
    redactedFields: ["password", "passwordHash", "token", "tokenHash"],
    ...overrides,
  };
}

const USER_ACTIVE = makeUser({
  id: "user-1",
  login: "a.ivanov",
  displayName: "Алексей Иванов",
  roleIds: ["role-admin"],
  roleNames: ["Администратор"],
  groupIds: ["group-audit"],
  credentialReferences: {
    password: "vault://secrets/password/user-1",
    token: "vault://secrets/token/user-1",
  },
});

const USER_DISABLED = makeUser({
  id: "user-2",
  login: "client@example.test",
  displayName: "Клиентский пользователь",
  kind: "client",
  roleIds: ["role-client"],
  roleNames: ["Клиент"],
  disabled: true,
  lastActivityAt: null,
});

const ACCESS_REPORT: AdminAccessReport = {
  userId: "user-1",
  tenantId: "tenant-1",
  userLogin: "a.ivanov",
  userDisabled: false,
  subject: null,
  effectivePermissions: ["user:manage", "task:read"],
  deniedPermissions: ["payroll:read"],
  explanations: [
    {
      permission: "user:manage",
      granted: true,
      sources: [
        { kind: "role", id: "role-admin", name: "Администратор", active: true },
        { kind: "access-group", id: "group-audit", name: "Аудит", active: true },
      ],
      rowScope: { permission: "user:manage", allowed: true, scope: "tenant" },
      explanation: ["Роль «Администратор» выдаёт user:manage.", "Группа «Аудит» подтверждает доступ."],
    },
    {
      permission: "payroll:read",
      granted: false,
      sources: [],
      rowScope: null,
      explanation: ["Право не выдано."],
    },
  ],
  chain: [
    "Пользователь a.ivanov",
    "Роль «Администратор» → user:manage",
    "Группа «Аудит» → user:manage",
    "Область строк: организация",
  ],
  generatedAt: "2026-11-28T10:00:00.000Z",
  correlationId: "corr-access-1",
};

function emptyCounts(): Readonly<Record<AdminJobRunState, number>> {
  return {
    pending: 0,
    running: 0,
    succeeded: 0,
    failed: 0,
    retrying: 0,
    "dead-letter": 0,
    cancelled: 0,
  };
}

function makeRun(overrides: Partial<AdminJobRunView> & { readonly runId: string; readonly jobId: string }): AdminJobRunView {
  return {
    state: "succeeded",
    trigger: "scheduled",
    attempt: 1,
    maxAttempts: 3,
    scheduledInstant: "2026-11-28T09:00:00.000Z",
    startedAt: "2026-11-28T09:00:02.000Z",
    finishedAt: "2026-11-28T09:00:04.000Z",
    errorCode: null,
    createdAt: "2026-11-28T09:00:01.000Z",
    updatedAt: "2026-11-28T09:00:04.000Z",
    ...overrides,
  };
}

const RUN_SUCCEEDED = makeRun({ runId: "run-1", jobId: "job-reminders" });
const RUN_FAILED = makeRun({
  runId: "run-2",
  jobId: "job-mail",
  state: "failed",
  attempt: 3,
  startedAt: "2026-11-28T09:05:00.000Z",
  finishedAt: "2026-11-28T09:05:09.000Z",
  errorCode: "BACKGROUNDJOBS_HANDLER_FAILED",
});

function makeJob(
  jobId: string,
  displayName: string,
  enabled: boolean,
  runs: readonly AdminJobRunView[],
): AdminJobInspectionJob {
  const jobRuns = runs.filter((run) => run.jobId === jobId);
  return {
    jobId,
    displayName,
    enabled,
    dumpEnabled: enabled,
    cadenceLabel: "каждые 60 секунд",
    nextRuns: ["2026-11-29T09:00:00.000Z"],
    counts: emptyCounts(),
    lastRun: jobRuns[0] ?? null,
  };
}

function makeInspection(runs: readonly AdminJobRunView[]): AdminJobInspectionView {
  return {
    at: "2026-11-28T10:00:00.000Z",
    lastTickAt: "2026-11-28T09:59:00.000Z",
    totals: emptyCounts(),
    jobs: [
      makeJob("job-reminders", "Напоминания", true, runs),
      makeJob("job-mail", "Почтовые оповещения", false, runs),
    ],
  };
}

const AUDIT_JOB: AdminAuditEntry = {
  id: "audit-1",
  occurredAt: "2026-11-28T09:30:00.000Z",
  action: "job-rerun",
  outcome: "success",
  actorId: "admin-1",
  targetKind: "job",
  targetId: "job-reminders",
  reasonPresent: true,
};

const AUDIT_USER: AdminAuditEntry = {
  id: "audit-2",
  occurredAt: "2026-11-28T09:40:00.000Z",
  action: "user-updated",
  outcome: "failure",
  actorId: "admin-2",
  targetKind: "user",
  targetId: "user-1",
  reasonPresent: false,
};

// ---------------------------------------------------------------------------
// Fake injected API
// ---------------------------------------------------------------------------

type AdminMethod =
  | "listUsers"
  | "explainAccess"
  | "listJobs"
  | "listJobRuns"
  | "runJob"
  | "setJobEnabled"
  | "listAudit";

interface HarnessOptions {
  readonly users?: readonly AdminUserRow[] | undefined;
  readonly report?: AdminAccessReport | undefined;
  readonly inspection?: AdminJobInspectionView | undefined;
  readonly runs?: readonly AdminJobRunView[] | undefined;
  readonly audit?: readonly AdminAuditEntry[] | undefined;
  readonly fail?: Partial<Record<AdminMethod, AdminApiError>> | undefined;
}

interface ApiHarness {
  readonly api: AdminApi;
  readonly calls: {
    listUsers: AdminUsersRequest[];
    explainAccess: AdminAccessRequest[];
    listJobs: number;
    listJobRuns: AdminJobsRequest[];
    runJob: AdminJobRunRequest[];
    setJobEnabled: { readonly jobId: string; readonly enabled: boolean }[];
    listAudit: AdminAuditFilter[];
  };
  readonly state: {
    users: readonly AdminUserRow[];
    runs: readonly AdminJobRunView[];
    audit: readonly AdminAuditEntry[];
    inspection: AdminJobInspectionView;
    reruns: Map<string, AdminJobRerunResult>;
  };
}

function makeApi(options: HarnessOptions = {}): ApiHarness {
  const state: ApiHarness["state"] = {
    users: [...(options.users ?? [USER_ACTIVE, USER_DISABLED])],
    runs: [...(options.runs ?? [RUN_SUCCEEDED, RUN_FAILED])],
    audit: [...(options.audit ?? [AUDIT_JOB, AUDIT_USER])],
    inspection: options.inspection ?? makeInspection(options.runs ?? [RUN_SUCCEEDED, RUN_FAILED]),
    reruns: new Map<string, AdminJobRerunResult>(),
  };
  const calls: ApiHarness["calls"] = {
    listUsers: [],
    explainAccess: [],
    listJobs: 0,
    listJobRuns: [],
    runJob: [],
    setJobEnabled: [],
    listAudit: [],
  };

  function failIf(method: AdminMethod): void {
    const error = options.fail?.[method];
    if (error !== undefined) throw error;
  }

  const api: AdminApi = {
    listUsers: async (request: AdminUsersRequest = {}) => {
      calls.listUsers.push(request);
      failIf("listUsers");
      let result = [...state.users];
      if (request.search !== undefined) {
        const needle = request.search.toLowerCase();
        result = result.filter(
          (user) =>
            user.login.toLowerCase().includes(needle) || user.displayName.toLowerCase().includes(needle),
        );
      }
      if (request.disabled !== undefined) {
        result = result.filter((user) => user.disabled === request.disabled);
      }
      return result;
    },
    explainAccess: async (request) => {
      calls.explainAccess.push(request);
      failIf("explainAccess");
      const base = options.report ?? ACCESS_REPORT;
      return request.subjectKind === undefined || request.subjectId === undefined
        ? { ...base, subject: null }
        : { ...base, subject: { kind: request.subjectKind, id: request.subjectId } };
    },
    listJobs: async () => {
      calls.listJobs += 1;
      failIf("listJobs");
      return state.inspection;
    },
    listJobRuns: async (request: AdminJobsRequest = {}) => {
      calls.listJobRuns.push(request);
      failIf("listJobRuns");
      return request.state === undefined
        ? [...state.runs]
        : state.runs.filter((run) => run.state === request.state);
    },
    runJob: async (request: AdminJobRunRequest) => {
      calls.runJob.push(request);
      failIf("runJob");
      const existing = state.reruns.get(request.idempotencyKey);
      if (existing !== undefined) return { ...existing, created: false };
      const run = makeRun({
        runId: `rerun-${state.reruns.size + 1}`,
        jobId: request.jobId,
        trigger: "manual",
        state: "succeeded",
        attempt: 1,
      });
      const result: AdminJobRerunResult = {
        rerunOf: request.runId,
        run,
        created: true,
        idempotencyKey: request.idempotencyKey,
      };
      state.reruns.set(request.idempotencyKey, result);
      state.runs = [run, ...state.runs];
      return result;
    },
    setJobEnabled: async (request) => {
      calls.setJobEnabled.push(request);
      failIf("setJobEnabled");
      const job = state.inspection.jobs.find((entry) => entry.jobId === request.jobId);
      if (job === undefined) throw new AdminApiError("ADMINWORKSPACE_NOT_FOUND", "missing job");
      const updated = { ...job, enabled: request.enabled, dumpEnabled: request.enabled };
      state.inspection = {
        ...state.inspection,
        jobs: state.inspection.jobs.map((entry) => (entry.jobId === request.jobId ? updated : entry)),
      };
      return updated;
    },
    listAudit: async (filter: AdminAuditFilter = {}) => {
      calls.listAudit.push(filter);
      failIf("listAudit");
      let matched = [...state.audit];
      if (filter.action !== undefined) matched = matched.filter((entry) => entry.action === filter.action);
      if (filter.outcome !== undefined) matched = matched.filter((entry) => entry.outcome === filter.outcome);
      if (filter.targetKind !== undefined) {
        matched = matched.filter((entry) => entry.targetKind === filter.targetKind);
      }
      if (filter.targetId !== undefined) {
        matched = matched.filter((entry) => entry.targetId === filter.targetId);
      }
      if (filter.actorId !== undefined) {
        matched = matched.filter((entry) => entry.actorId === filter.actorId);
      }
      if (filter.from !== undefined) {
        matched = matched.filter((entry) => entry.occurredAt.slice(0, 10) >= filter.from!);
      }
      if (filter.to !== undefined) {
        matched = matched.filter((entry) => entry.occurredAt.slice(0, 10) <= filter.to!);
      }
      const limit = filter.limit ?? 25;
      const offset = filter.offset ?? 0;
      return {
        rows: matched.slice(offset, offset + limit),
        total: matched.length,
        limit,
        offset,
      };
    },
  };

  return { api, calls, state };
}

function renderAdmin(
  actor: ActorDto | null,
  harness: ApiHarness,
  options: {
    readonly initialTab?: "users" | "jobs" | "audit" | undefined;
    readonly onAudit?: ((event: { readonly marker: string; readonly outcome: string }) => void) | undefined;
  } = {},
) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: 0, refetchOnWindowFocus: false } },
  });
  queryClients.push(queryClient);
  const result = render(
    <AdminWorkspace
      actor={actor}
      api={harness.api}
      queryClient={queryClient}
      initialTab={options.initialTab}
      onAudit={options.onAudit as never}
    />,
  );
  return { ...result, queryClient };
}

function rowFor(table: HTMLElement, label: string): HTMLElement {
  const header = within(table).getByRole("rowheader", { name: label });
  const row = header.closest("tr");
  if (row === null) throw new Error(`No row for ${label}`);
  return row as HTMLElement;
}

async function openUsers(): Promise<void> {
  await waitFor(() => expect(screen.getByRole("table", { name: "Пользователи и доступ" })).toBeTruthy());
}

// ---------------------------------------------------------------------------
// Users
// ---------------------------------------------------------------------------

describe("AdminWorkspace users", () => {
  test("renders login, display name, kind, roles, activity and last activity without secrets", async () => {
    const harness = makeApi();
    renderAdmin(ADMIN, harness);
    await openUsers();

    const table = screen.getByRole("table", { name: "Пользователи и доступ" });
    expect(within(table).getByRole("columnheader", { name: "Логин" }).getAttribute("scope")).toBe("col");
    expect(within(table).getByRole("columnheader", { name: "Последняя активность" })).toBeTruthy();
    expect(within(table).getByRole("rowheader", { name: "a.ivanov" }).getAttribute("scope")).toBe("row");
    expect(screen.getByText("Алексей Иванов")).toBeTruthy();
    expect(screen.getAllByText("Сотрудник").length).toBeGreaterThan(0);
    expect(screen.getByText("Администратор")).toBeTruthy();
    expect(screen.getAllByText("Активен").length).toBeGreaterThan(0);
    expect(screen.getByText("28.11.2026, 09:15")).toBeTruthy();
    expect(screen.getByText(/пароль: ссылка на хранилище/)).toBeTruthy();

    const text = dom.window.document.body.textContent ?? "";
    expect(text).not.toContain("vault://");
    expect(text).not.toContain("hash-secret");
    expect(text).not.toContain("password-secret");
  });

  test("filters users by search through the injected API", async () => {
    const harness = makeApi();
    const user = userEvent.setup();
    renderAdmin(ADMIN, harness);
    await openUsers();

    await user.type(screen.getByLabelText("Поиск по логину или имени"), "client");
    await waitFor(() => expect(harness.calls.listUsers.at(-1)?.search).toBe("client"));
    await waitFor(() => expect(screen.queryByText("a.ivanov")).toBeNull());
    expect(screen.getByText("client@example.test")).toBeTruthy();
  });

  test("shows loading, empty and typed error states", async () => {
    const emptyHarness = makeApi({ users: [] });
    const first = renderAdmin(ADMIN, emptyHarness);
    expect(screen.getByText("Загрузка пользователей…")).toBeTruthy();
    await waitFor(() => expect(screen.getByText(/Пользователи не найдены/u)).toBeTruthy());
    first.unmount();

    const failing = makeApi({
      fail: { listUsers: new AdminApiError("ADMINWORKSPACE_UNAVAILABLE", "offline") },
    });
    renderAdmin(ADMIN, failing);
    await waitFor(() => expect(screen.getByText("ADMINWORKSPACE_UNAVAILABLE")).toBeTruthy());
    expect(screen.getByRole("button", { name: "Повторить" })).toBeTruthy();
  });
});

// ---------------------------------------------------------------------------
// Access explanation drawer
// ---------------------------------------------------------------------------

describe("AdminWorkspace access explanation", () => {
  test("renders role grants, group grants, row scope and the derivation chain", async () => {
    const harness = makeApi();
    const user = userEvent.setup();
    renderAdmin(ADMIN, harness);
    await openUsers();

    const trigger = screen.getByRole("button", { name: "Объяснить доступ для a.ivanov" });
    await user.click(trigger);

    const dialog = await screen.findByRole("dialog", { name: "Объяснение доступа" });
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    await waitFor(() => expect(harness.calls.explainAccess).toEqual([{ userId: "user-1" }]));

    const chain = within(dialog).getByRole("list", { name: "Цепочка вывода доступа" });
    expect(within(chain).getAllByRole("listitem").map((item) => item.textContent)).toContain(
      "Роль «Администратор» → user:manage",
    );

    const sources = within(dialog).getByRole("table", { name: "Источники прав доступа" });
    expect(within(sources).getByText("Администратор")).toBeTruthy();
    expect(within(sources).getByText("Аудит")).toBeTruthy();
    expect(within(sources).getByText("Организация")).toBeTruthy();
    expect(within(sources).getByText("payroll:read")).toBeTruthy();
    expect(within(dialog).getByText("Разрешено")).toBeTruthy();

    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.activeElement).toBe(trigger);
  });

  test("explains access for an optional subject record", async () => {
    const harness = makeApi();
    const user = userEvent.setup();
    renderAdmin(ADMIN, harness);
    await openUsers();
    await user.click(screen.getByRole("button", { name: "Объяснить доступ для a.ivanov" }));
    const dialog = await screen.findByRole("dialog", { name: "Объяснение доступа" });
    await waitFor(() => expect(harness.calls.explainAccess).toHaveLength(1));

    await user.selectOptions(within(dialog).getByLabelText("Тип объекта"), "project");
    await user.type(within(dialog).getByLabelText("Идентификатор объекта"), "project-7");
    await user.click(within(dialog).getByRole("button", { name: "Объяснить для объекта" }));

    await waitFor(() =>
      expect(harness.calls.explainAccess.at(-1)).toEqual({
        userId: "user-1",
        subjectKind: "project",
        subjectId: "project-7",
      }),
    );
    await waitFor(() => expect(within(dialog).getByText(/Проект · project-7/u)).toBeTruthy());
  });
});

// ---------------------------------------------------------------------------
// Jobs
// ---------------------------------------------------------------------------

describe("AdminWorkspace jobs", () => {
  test("renders definitions and runs with state, attempt and bounded error code", async () => {
    const harness = makeApi();
    renderAdmin(ADMIN, harness, { initialTab: "jobs" });

    await waitFor(() => expect(screen.getByRole("table", { name: "Задания и расписание" })).toBeTruthy());
    await waitFor(() => expect(screen.getByRole("table", { name: "Запуски заданий" })).toBeTruthy());

    const jobsTable = screen.getByRole("table", { name: "Задания и расписание" });
    expect(within(jobsTable).getByText("Почтовые оповещения")).toBeTruthy();
    expect(within(rowFor(jobsTable, "Напоминания")).getByText(/каждые 60 секунд/u)).toBeTruthy();

    const failedRow = within(screen.getByRole("table", { name: "Запуски заданий" }))
      .getAllByRole("row")
      .find((row) => row.textContent?.includes("BACKGROUNDJOBS_HANDLER_FAILED"));
    expect(failedRow).toBeDefined();
    expect(failedRow?.textContent).toContain("Ошибка");
    expect(failedRow?.textContent).toContain("3/3");
  });

  test("dispatches a rerun once with a stable idempotency key and shows the prior result on repeat", async () => {
    const harness = makeApi();
    const user = userEvent.setup();
    renderAdmin(ADMIN, harness, { initialTab: "jobs" });
    await waitFor(() => expect(screen.getByRole("table", { name: "Запуски заданий" })).toBeTruthy());

    await user.click(screen.getByRole("button", { name: "Перезапустить запуск run-1" }));
    await waitFor(() => expect(harness.calls.runJob).toHaveLength(1));
    expect(harness.calls.runJob[0]).toEqual({
      jobId: "job-reminders",
      runId: "run-1",
      idempotencyKey: "admin-rerun:run-1",
    });
    await screen.findByText(/Ручной перезапуск выполнен/u);

    await user.click(screen.getByRole("button", { name: "Перезапустить запуск run-1" }));
    await waitFor(() => expect(harness.calls.runJob).toHaveLength(2));
    expect(harness.calls.runJob[1]?.idempotencyKey).toBe(harness.calls.runJob[0]?.idempotencyKey);
    await screen.findByRole("heading", { name: "Ранее полученный результат" });
    expect(screen.getAllByText(/ранее полученный результат/u).length).toBeGreaterThan(0);
  });

  test("toggles job enabled state through the API and emits an audited marker", async () => {
    const harness = makeApi();
    const events: { readonly marker: string; readonly outcome: string }[] = [];
    const user = userEvent.setup();
    renderAdmin(ADMIN, harness, { initialTab: "jobs", onAudit: (event) => events.push(event) });
    await waitFor(() => expect(screen.getByRole("table", { name: "Задания и расписание" })).toBeTruthy());

    await user.click(screen.getByRole("button", { name: "Отключить задание Напоминания" }));
    await waitFor(() =>
      expect(harness.calls.setJobEnabled).toEqual([{ jobId: "job-reminders", enabled: false }]),
    );
    await screen.findByText(/отключено и аудировано/u);
    expect(events).toContainEqual({
      marker: ADMIN_AUDIT_MARKERS.setJobEnabled,
      outcome: "committed",
    });
    await waitFor(() => {
      const jobsTable = screen.getByRole("table", { name: "Задания и расписание" });
      const row = rowFor(jobsTable, "Напоминания");
      expect(within(row).getByText("Отключено")).toBeTruthy();
    });
  });

  test("keeps a refused rerun typed", async () => {
    const harness = makeApi({
      fail: { runJob: new AdminApiError("ADMINWORKSPACE_JOB_REFUSED", "refused") },
    });
    const user = userEvent.setup();
    renderAdmin(ADMIN, harness, { initialTab: "jobs" });
    await waitFor(() => expect(screen.getByRole("table", { name: "Запуски заданий" })).toBeTruthy());

    await user.click(screen.getByRole("button", { name: "Перезапустить запуск run-1" }));
    await screen.findByText(/ADMINWORKSPACE_JOB_REFUSED/u);
    expect(harness.calls.runJob).toHaveLength(1);
  });

  test("renders an accessible refusal for a denied action without calling the API", async () => {
    const harness = makeApi();
    const events: { readonly marker: string; readonly outcome: string }[] = [];
    const user = userEvent.setup();
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, staleTime: 0, refetchOnWindowFocus: false } },
    });
    queryClients.push(queryClient);

    render(
      <JobsPanel
        api={harness.api}
        queryClient={queryClient}
        canManage={false}
        onAudit={(event) => events.push(event)}
      />,
    );
    await waitFor(() => expect(screen.getByRole("table", { name: "Задания и расписание" })).toBeTruthy());

    await user.click(screen.getByRole("button", { name: "Отключить задание Напоминания" }));
    await screen.findByText("Недостаточно прав: требуется user:manage.");
    expect(harness.calls.setJobEnabled).toHaveLength(0);
    expect(events).toContainEqual({
      marker: ADMIN_AUDIT_MARKERS.setJobEnabled,
      outcome: "refused",
    });
  });
});

// ---------------------------------------------------------------------------
// Audit
// ---------------------------------------------------------------------------

describe("AdminWorkspace audit", () => {
  test("renders server rows, applies every filter and never exposes withheld payload fields", async () => {
    // Defence in depth: even if a transport leaked legacy M-054 snapshot/reason fields, the panel only renders
    // the typed payload-free columns and the server-side projection is asserted by the M-072 API tests.
    const unsafe = {
      ...AUDIT_JOB,
      before: { passwordHash: "hash-secret-value", token: "token-secret-value" },
      after: { login: "a.ivanov", password: "password-secret-value" },
      reason: "role-review-secret-text",
    } as unknown as AdminAuditEntry;
    const harness = makeApi({ audit: [unsafe, AUDIT_USER] });
    const user = userEvent.setup();
    renderAdmin(ADMIN, harness, { initialTab: "audit" });
    await waitFor(() => expect(screen.getByRole("table", { name: "Журнал аудита" })).toBeTruthy());
    expect(harness.calls.listAudit[0]).toEqual({ limit: 25, offset: 0 });

    const auditTable = screen.getByRole("table", { name: "Журнал аудита" });
    expect(within(auditTable).getByText("Задание перезапущено")).toBeTruthy();
    expect(within(auditTable).getByText("указана")).toBeTruthy();
    expect(within(auditTable).getByText("скрыта")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Открыть детали записи audit-1" }));
    await screen.findByRole("heading", { name: "Детали записи аудита" });
    expect(
      screen.getByText("Сервер не передаёт значения до и после: журнал не содержит полезной нагрузки."),
    ).toBeTruthy();

    const text = dom.window.document.body.textContent ?? "";
    expect(text).not.toContain("hash-secret-value");
    expect(text).not.toContain("token-secret-value");
    expect(text).not.toContain("password-secret-value");
    expect(text).not.toContain("passwordHash");
    expect(text).not.toContain("role-review-secret-text");

    await user.selectOptions(screen.getByLabelText("Действие"), "user-updated");
    await waitFor(() =>
      expect(harness.calls.listAudit.at(-1)).toEqual({
        action: "user-updated",
        limit: 25,
        offset: 0,
      }),
    );
    await waitFor(() =>
      expect(within(screen.getByRole("table", { name: "Журнал аудита" })).queryByText("Задание перезапущено")).toBeNull(),
    );
    expect(within(screen.getByRole("table", { name: "Журнал аудита" })).getByText("Пользователь изменён")).toBeTruthy();

    await user.selectOptions(screen.getByLabelText("Результат"), "failure");
    await user.selectOptions(screen.getByLabelText("Тип объекта"), "user");
    fireEvent.change(screen.getByLabelText("Идентификатор объекта"), { target: { value: "user-1" } });
    fireEvent.change(screen.getByLabelText("Инициатор (ID)"), { target: { value: "admin-2" } });
    fireEvent.change(screen.getByLabelText("С даты"), { target: { value: "2026-11-01" } });
    fireEvent.change(screen.getByLabelText("По дату"), { target: { value: "2026-11-30" } });
    await waitFor(() =>
      expect(harness.calls.listAudit.at(-1)).toEqual({
        action: "user-updated",
        outcome: "failure",
        targetKind: "user",
        targetId: "user-1",
        actorId: "admin-2",
        from: "2026-11-01",
        to: "2026-11-30",
        limit: 25,
        offset: 0,
      }),
    );
  });

  test("paginates deterministically over the server page", async () => {
    const many = Array.from({ length: 30 }, (_, index) => ({
      ...AUDIT_JOB,
      id: `audit-${String(index)}`,
      occurredAt: `2026-11-${String(28 - (index % 20)).padStart(2, "0")}T09:30:00.000Z`,
    }));
    const harness = makeApi({ audit: many });
    const user = userEvent.setup();
    renderAdmin(ADMIN, harness, { initialTab: "audit" });
    await waitFor(() => expect(screen.getByText("Записей: 30")).toBeTruthy());
    expect(screen.getByText("Показаны 1–25 из 30")).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Дальше" }));
    await waitFor(() =>
      expect(harness.calls.listAudit.at(-1)).toEqual({ limit: 25, offset: 25 }),
    );
    expect(screen.getByText("Показаны 26–30 из 30")).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Назад" }));
    await waitFor(() =>
      expect(harness.calls.listAudit.at(-1)).toEqual({ limit: 25, offset: 0 }),
    );
  });

  test("shows the empty state and a typed refusal for a non-administrator response", async () => {
    const empty = makeApi({ audit: [] });
    const first = renderAdmin(ADMIN, empty, { initialTab: "audit" });
    await waitFor(() => expect(screen.getByText(/Записи аудита не найдены/u)).toBeTruthy());
    first.unmount();

    const failing = makeApi({
      fail: { listAudit: new AdminApiError("ADMINWORKSPACE_POLICY_VIOLATION", "denied") },
    });
    renderAdmin(ADMIN, failing, { initialTab: "audit" });
    await waitFor(() => expect(screen.getByText("ADMINWORKSPACE_POLICY_VIOLATION")).toBeTruthy());
    expect(screen.queryByText(/Записи аудита не найдены/u)).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Permission denial
// ---------------------------------------------------------------------------

describe("AdminWorkspace permission gate", () => {
  test("gives a non-administrator a neutral denial with no payloads and no API call", async () => {
    const harness = makeApi();
    const events: { readonly marker: string; readonly outcome: string }[] = [];
    renderAdmin(MANAGER, harness, { onAudit: (event) => events.push(event) });

    const alert = screen.getByRole("alert");
    expect(alert.getAttribute("data-admin-state")).toBe("denied");
    expect(within(alert).getByText(/доступен только администратору/u)).toBeTruthy();
    expect(within(alert).getByText("ADMINWORKSPACE_POLICY_VIOLATION")).toBeTruthy();
    expect(harness.calls.listUsers).toHaveLength(0);
    expect(harness.calls.listJobs).toBe(0);
    expect(events).toHaveLength(0);

    const text = dom.window.document.body.textContent ?? "";
    expect(text).not.toContain("a.ivanov");
    expect(text).not.toContain("vault://");
    expect(text).not.toContain("Алексей Иванов");
  });

  test("denies a client actor even when it claims user:manage", async () => {
    const client = makeActor(["client_member"], ["user:manage"], "client");
    const harness = makeApi();
    renderAdmin(client, harness);
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toContain("ADMINWORKSPACE_POLICY_VIOLATION"),
    );
    expect(harness.calls.listUsers).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// Accessibility, markers and source guard
// ---------------------------------------------------------------------------

describe("AdminWorkspace accessibility and markers", () => {
  test("exposes landmarks, tab semantics, keyboard navigation and live status", async () => {
    const harness = makeApi();
    const user = userEvent.setup();
    renderAdmin(ADMIN, harness);
    await openUsers();

    expect(screen.getByRole("heading", { level: 1, name: "Панель администратора" })).toBeTruthy();
    const nav = screen.getByRole("navigation", { name: "Разделы администрирования" });
    const tablist = within(nav).getByRole("tablist", { name: "Разделы администрирования" });
    const usersTab = within(tablist).getByRole("tab", { name: "Пользователи" });
    expect(usersTab.getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("tabpanel").getAttribute("aria-labelledby")).toBe(usersTab.id);
    expect(screen.getByRole("status").textContent).toContain("Пользователей");

    usersTab.focus();
    await user.keyboard("{ArrowRight}");
    await waitFor(() =>
      expect(within(tablist).getByRole("tab", { name: "Задания" }).getAttribute("aria-selected")).toBe(
        "true",
      ),
    );
    await waitFor(() => expect(screen.getByRole("table", { name: "Задания и расписание" })).toBeTruthy());
  });

  test("emits fixed payload-free markers on mount and rerun", async () => {
    const harness = makeApi();
    const events: { readonly marker: string; readonly outcome: string }[] = [];
    const user = userEvent.setup();
    renderAdmin(ADMIN, harness, { initialTab: "jobs", onAudit: (event) => events.push(event) });

    await waitFor(() =>
      expect(events).toContainEqual({
        marker: ADMIN_AUDIT_MARKERS.mountUsers,
        outcome: "mounted",
      }),
    );
    await waitFor(() => expect(screen.getByRole("table", { name: "Запуски заданий" })).toBeTruthy());
    await user.click(screen.getByRole("button", { name: "Перезапустить запуск run-1" }));
    await waitFor(() =>
      expect(events).toContainEqual({ marker: ADMIN_AUDIT_MARKERS.runJob, outcome: "committed" }),
    );

    for (const event of events) {
      expect(Object.keys(event).sort()).toEqual(["marker", "outcome"]);
    }
    const serialized = JSON.stringify(events);
    expect(serialized).not.toContain("a.ivanov");
    expect(serialized).not.toContain("run-1");
    expect(serialized).not.toContain("password");
    expect(serialized).not.toContain("vault://");
  });

  test("keeps admin sources free of fetch and XMLHttpRequest", () => {
    const directory = fileURLToPath(new URL(".", import.meta.url));
    for (const name of readdirSync(directory)) {
      if (!name.endsWith(".ts") && !name.endsWith(".tsx")) continue;
      if (name === "index.test.tsx") continue;
      const source = readFileSync(join(directory, name), "utf8");
      expect(/\bfetch\s*\(/u.test(source)).toBe(false);
      expect(source.includes("XMLHttpRequest")).toBe(false);
    }
  });
});

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

describe("admin model helpers", () => {
  test("groups access sources and never exposes secret reference values", () => {
    const derivation = buildAccessDerivation(ACCESS_REPORT);
    expect(derivation).toHaveLength(2);
    expect(derivation[0]?.roleSources.map((source) => source.name)).toEqual(["Администратор"]);
    expect(derivation[0]?.groupSources.map((source) => source.name)).toEqual(["Аудит"]);
    expect(derivation[0]?.rowScope?.scope).toBe("tenant");

    const description = describeSecretReferences(USER_ACTIVE);
    expect(description).toContain("ссылка на хранилище");
    expect(description).not.toContain("vault://");
  });

  test("validates audit filters, formats dates and keeps idempotency keys stable", () => {
    expect(validateAuditFilter({ action: "job-rerun" })).toEqual({
      ok: true,
      filter: { action: "job-rerun" },
    });
    const invalid = validateAuditFilter({ limit: 0 });
    expect(invalid.ok).toBe(false);
    if (!invalid.ok) expect(invalid.code).toBe("ADMINWORKSPACE_INVALID_INPUT");

    expect(formatAdminDateTime("2026-11-28T09:15:00.000Z")).toBe("28.11.2026, 09:15");
    expect(formatAdminDateTime(null)).toBe("—");
    expect(isBoundedErrorCode("BAD code with spaces")).toBe("ADMINWORKSPACE_UNAVAILABLE");
    expect(isBoundedErrorCode("BACKGROUNDJOBS_HANDLER_FAILED")).toBe("BACKGROUNDJOBS_HANDLER_FAILED");
    expect(createRerunIdempotencyKey("run-1")).toBe(createRerunIdempotencyKey(" run-1 "));
  });
});
