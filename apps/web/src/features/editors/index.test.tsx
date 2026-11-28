import { afterAll, afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { JSDOM } from "jsdom";
import { act, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  CLIENT_FORBIDDEN_FIELD_KEYS,
  EDITOR_AUDIT_MARKERS,
  EntityEditorFactory,
  LuvrEditor,
  PrintDocumentView,
  ProjectEditor,
  RfcEditor,
  TaskEditor,
  WorkforceEditor,
  buildEditorSchema,
  collectSaveValues,
  deriveStatusLock,
  formatDecimal,
  isForbiddenClientKey,
  presentEditorError,
  projectClientRecord,
  validateEditorDraft,
  type DynamicFormSchema,
  type EditorAuditEvent,
  type EditorCommentRecord,
  type EditorEntityType,
  type EditorFieldPolicy,
  type EditorFieldValue,
  type EditorFileRecord,
  type EditorHistoryRevision,
  type EditorMode,
  type EditorPolicyMap,
  type EditorRecord,
  type EditorRelatedRecord,
  type EditorSaveOutcome,
  type EditorSaveRequest,
  type EditorTable,
  type EntityApi,
} from "./index";

let dom: JSDOM;
let render: typeof import("@testing-library/react").render;
let cleanup: typeof import("@testing-library/react").cleanup;
let screen: typeof import("@testing-library/react").screen;
let waitFor: typeof import("@testing-library/react").waitFor;
let within: typeof import("@testing-library/react").within;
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
    // Another web suite may have installed the shared JSDOM first; reuse it.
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
  installGlobal("requestAnimationFrame", dom.window.requestAnimationFrame.bind(dom.window));
  installGlobal("cancelAnimationFrame", dom.window.cancelAnimationFrame.bind(dom.window));
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

  const testingLibrary = await import("@testing-library/react");
  render = testingLibrary.render;
  cleanup = testingLibrary.cleanup;
  screen = testingLibrary.screen;
  waitFor = testingLibrary.waitFor;
  within = testingLibrary.within;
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

const BASE_FIELDS: Readonly<Record<EditorEntityType, Readonly<Record<string, EditorFieldValue>>>> = {
  task: {
    number: "T-000123",
    status: "ВРаботе",
    priority: "Нормальный",
    taskType: "Разработка",
    client: "client-1",
    responsible: "emp-1",
    executor: "emp-2",
    shortDescription: "Проверить выгрузку",
    problemDescription: "Описание проблемы",
    executorDescription: "Описание для исполнителя",
    clientDescription: "Описание для клиента",
    plannedResponsibleMinutes: "60",
    actualResponsibleMinutes: "45",
    plannedExecutorMinutes: "120",
    actualExecutorMinutes: "90",
    requestDate: "2026-01-05T10:00",
    project: "Проект 1",
    author: "Автор документа",
    finalCommentClient: "Итог для клиента",
    finalCommentInternal: "Итог внутренний",
    release: "release-1",
    releaseDescription: "Описание для релиза",
    payrollSheet: "PL-77",
    luvrSheet: "LU-77",
    billingDate: "2026-02-01T10:00",
    createdAt: "2026-01-05T09:00",
    acceptedAt: "2026-01-18T12:00",
  },
  rfc: {
    number: "RFC-000450",
    date: "2026-01-10",
    status: "ВРаботе",
    name: "RFC по выгрузке",
    agreedHours: "12.50",
    prepaidHours: "4.00",
    description: "Описание RFC",
    clientComment: "Комментарий клиента",
    internalComment: "Внутренний комментарий RFC",
    executors: ["emp-1"],
    contract: "contract-1",
  },
  project: {
    number: "P-000200",
    date: "2026-01-01",
    status: "ВРаботе",
    name: "Проект выгрузки",
    description: "Описание проекта",
    agreedHours: "100.00",
    prepaidHours: "0.00",
    executors: ["emp-1"],
    systems: ["system-1"],
    comment: "Внутренний комментарий проекта",
  },
  luvr: {
    number: "LU-000310",
    date: "2026-01-31",
    status: "Согласован",
    client: "client-1",
    period: "Январь 2026",
    totalMinutes: "600",
    totalRfcMinutes: "300",
    totalProjectTaskMinutes: "300",
    earned: "987654.32",
    billed: "12345.67",
    profitPercent: "55.5",
    cloudCost: "1000.00",
    receiptOrder: "ORD-1",
    invoiceAccount: "ACC-1",
  },
  workforce: {
    description: "Иванов Иван",
    code: "000001",
    lastName: "Иванов",
    firstName: "Иван",
    middleName: "Иванович",
    position: "position-1",
    plannedDailyLoad: "8.00",
    notifyFrom: "09:00",
    notifyTo: "18:00",
    telegramBotLink: "https://t.me/example",
    defaultTaxiInterface: "1",
  },
};

function fullPolicy(
  schema: DynamicFormSchema,
  overrides: Readonly<Record<string, Partial<EditorFieldPolicy>>> = {},
): Record<string, EditorFieldPolicy> {
  const policy: Record<string, EditorFieldPolicy> = {};
  for (const key of Object.keys(schema.fields)) {
    const override = overrides[key];
    const base: EditorFieldPolicy = { visible: true, required: false, editable: true };
    policy[key] = override === undefined ? base : { ...base, ...override };
  }
  return policy;
}

function makeComment(overrides: Partial<EditorCommentRecord> & { readonly id: string }): EditorCommentRecord {
  return {
    visibility: "client",
    authorName: "Менеджер",
    createdAt: "2026-01-12T10:00",
    body: "Текст комментария",
    ...overrides,
  };
}

function makeFile(overrides: Partial<EditorFileRecord> & { readonly id: string }): EditorFileRecord {
  return {
    name: "act.pdf",
    kind: "PDF",
    sizeLabel: "120 КБ",
    uploadedAt: "2026-01-12T10:00",
    authorName: "Менеджер",
    ...overrides,
  };
}

function makeHistory(overrides: Partial<EditorHistoryRevision> & { readonly version: string }): EditorHistoryRevision {
  return {
    actorName: "Менеджер",
    changedAt: "2026-01-12T11:00",
    summary: "Изменение документа",
    changes: [{ field: "name", label: "Наименование", before: "Старое", after: "Новое" }],
    ...overrides,
  };
}

function makeRelated(overrides: Partial<EditorRelatedRecord> & { readonly id: string }): EditorRelatedRecord {
  return { entityLabel: "RFC", number: "RFC-1", title: "Связанный RFC", status: "В работе", ...overrides };
}

function makeTable(id: string, columns: readonly string[], rows: readonly (readonly string[])[]): EditorTable {
  return { columns, rows: rows.map((cells, index) => ({ id: `${id}-${index}`, cells })) };
}

interface RecordOptions {
  readonly mode?: EditorMode | undefined;
  readonly status?: string | null | undefined;
  readonly posted?: boolean | undefined;
  readonly version?: string | undefined;
  readonly fields?: Readonly<Record<string, EditorFieldValue>> | undefined;
  readonly policyOverrides?: Readonly<Record<string, Partial<EditorFieldPolicy>>> | undefined;
  readonly extraPolicy?: EditorPolicyMap | undefined;
  readonly comments?: readonly EditorCommentRecord[] | undefined;
  readonly files?: readonly EditorFileRecord[] | undefined;
  readonly history?: readonly EditorHistoryRevision[] | undefined;
  readonly related?: readonly EditorRelatedRecord[] | undefined;
  readonly tables?: Readonly<Record<string, EditorTable>> | undefined;
  readonly linkOptions?: Readonly<Record<string, readonly { readonly value: string; readonly label: string }[]>> | undefined;
}

function makeRecord(entityType: EditorEntityType, options: RecordOptions = {}): EditorRecord {
  const mode = options.mode ?? "internal";
  const schema = buildEditorSchema(entityType, mode);
  return {
    id: `${entityType}-1`,
    entityType,
    mode,
    version: options.version ?? "1",
    status: options.status === undefined ? ((BASE_FIELDS[entityType]["status"] as string | undefined) ?? null) : options.status,
    posted: options.posted ?? false,
    title: `${entityType} · тестовый документ`,
    fields: { ...BASE_FIELDS[entityType], ...options.fields },
    policy: { ...fullPolicy(schema, options.policyOverrides), ...options.extraPolicy },
    linkOptions: options.linkOptions ?? {
      executors: [{ value: "emp-1", label: "Иванов Иван" }],
      systems: [{ value: "system-1", label: "1С:Бухгалтерия" }],
      client: [{ value: "client-1", label: "ООО Ромашка" }],
      responsible: [{ value: "emp-1", label: "Иванов Иван" }],
    },
    comments: options.comments ?? [],
    files: options.files ?? [],
    history: options.history ?? [],
    related: options.related ?? [],
    work: [],
    release: null,
    tables: options.tables ?? {},
  };
}

interface Harness {
  readonly api: EntityApi;
  readonly loads: { entityType: EditorEntityType; entityId: string; mode: EditorMode }[];
  readonly saves: EditorSaveRequest[];
}

function makeHarness(record: EditorRecord, save?: (request: EditorSaveRequest) => Promise<EditorSaveOutcome>): Harness {
  const loads: Harness["loads"] = [];
  const saves: EditorSaveRequest[] = [];
  const api: EntityApi = {
    loadEditor: async (request) => {
      loads.push({ entityType: request.entityType, entityId: request.entityId, mode: request.mode });
      return record;
    },
    saveEditor: async (request) => {
      saves.push(request);
      if (save !== undefined) return save(request);
      return { ok: true, record: { ...record, version: "2", fields: { ...record.fields, ...request.values } } };
    },
  };
  return { api, loads, saves };
}

async function renderEditor(ui: ReactNode) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  queryClients.push(client);
  const result = render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
  await screen.findByRole("tablist");
  return result;
}

function tabLabels(): readonly string[] {
  return screen.getAllByRole("tab").map((tab) => (tab.textContent ?? "").replace("🔒", "").trim());
}

function tabAccessibleName(name: string): string {
  return name.replace("🔒", "").trim();
}

async function openTab(label: string) {
  const tab = screen.getByRole("tab", { name: (name) => tabAccessibleName(name) === label });
  await act(async () => {
    tab.click();
  });
}

function valueInput(key: string): HTMLElement {
  const field = document.querySelector<HTMLElement>(`[data-field-key="${key}"]`);
  if (field === null) throw new Error(`field ${key} not rendered`);
  const control = field.querySelector<HTMLElement>("input, textarea, select");
  if (control === null) throw new Error(`field ${key} has no control`);
  return control;
}

// ---------------------------------------------------------------------------
// Tab sets (dump-derived)
// ---------------------------------------------------------------------------

describe("M-051 tab sets", () => {
  test("task editor renders the nine dump-derived tabs in order", async () => {
    const record = makeRecord("task");
    await renderEditor(<TaskEditor api={makeHarness(record).api} entityId={record.id} />);
    expect(tabLabels()).toEqual([
      "Основная",
      "Комментарии",
      "Файлы",
      "История",
      "Работы",
      "Релиз",
      "Связанные документы",
      "Ключевые даты",
      "Финансы",
    ]);
  });

  test("RFC editor renders its ten dump tabs", async () => {
    const record = makeRecord("rfc");
    await renderEditor(<RfcEditor api={makeHarness(record).api} entityId={record.id} />);
    expect(tabLabels()).toEqual([
      "Основная",
      "Перечень работ",
      "Задачи",
      "Ответственные",
      "Трудозатраты",
      "Комментарии",
      "Файлы",
      "Лог",
      "Связанные документы",
      "Дополнительно",
    ]);
  });

  test("project editor renders its eight dump tabs", async () => {
    const record = makeRecord("project");
    await renderEditor(<ProjectEditor api={makeHarness(record).api} entityId={record.id} />);
    expect(tabLabels()).toEqual([
      "Проект",
      "RFC",
      "Задачи",
      "Ответственные",
      "Системы",
      "Коммент клиента",
      "Файлы",
      "Лог",
    ]);
  });

  test("finance/LUVr editor renders the dump tabs including the non-billable groups", async () => {
    const record = makeRecord("luvr");
    await renderEditor(<LuvrEditor api={makeHarness(record).api} entityId={record.id} />);
    expect(tabLabels()).toEqual([
      "Основная",
      "Справка",
      "RFC",
      "Проекты",
      "Работы",
      "Облака",
      "RFC (неоплачиваемые)",
      "Работы (неоплачиваемые)",
      "Задачи по RFC (неоплачиваемые)",
      "Задачи по проектам (неоплачиваемые)",
    ]);
  });

  test("workforce editor renders the dump catalog tabs", async () => {
    const record = makeRecord("workforce");
    await renderEditor(<WorkforceEditor api={makeHarness(record).api} entityId={record.id} />);
    expect(tabLabels()).toEqual([
      "Основная",
      "Рабочее время",
      "Почтовые оповещения",
      "Запрещенные",
      "Запрещенные пересечения",
      "Настройки интерфейса",
      "Партнерство",
      "Файлы",
    ]);
  });

  test("client task editor exposes only the client form tabs", async () => {
    const record = makeRecord("task", { mode: "client" });
    await renderEditor(<TaskEditor api={makeHarness(record).api} entityId={record.id} mode="client" />);
    expect(tabLabels()).toEqual(["Основная", "Комментарии", "Ключевые даты"]);
    expect(screen.queryByRole("tab", { name: /Работы|История|Финансы|Файлы/ })).toBeNull();
  });

  test("client RFC and project editors expose their client tabs only", async () => {
    const rfc = makeRecord("rfc", { mode: "client" });
    const rfcRender = await renderEditor(<RfcEditor api={makeHarness(rfc).api} entityId={rfc.id} mode="client" />);
    expect(tabLabels()).toEqual(["Основная", "Задачи", "Комментарии"]);
    rfcRender.unmount();
    dom.window.document.body.innerHTML = "";

    const project = makeRecord("project", { mode: "client" });
    await renderEditor(<ProjectEditor api={makeHarness(project).api} entityId={project.id} mode="client" />);
    expect(tabLabels()).toEqual(["Проект", "Комментарии", "Подпроекты", "Задачи"]);
  });

  test("the LUVR and workforce editors have no client form in the dump", async () => {
    const luvr = makeRecord("luvr", { mode: "client" });
    await renderEditor(<LuvrEditor api={makeHarness(luvr).api} entityId={luvr.id} mode="client" />);
    expect(screen.queryAllByRole("tab")).toHaveLength(0);
    expect(screen.getByText(/Форма для этого режима в конфигурации не определена/)).toBeTruthy();
  });
});

// ---------------------------------------------------------------------------
// Policy-driven field state
// ---------------------------------------------------------------------------

describe("M-051 server policy", () => {
  test("a field hidden by policy is not rendered at all", async () => {
    const record = makeRecord("task", { policyOverrides: { shortDescription: { visible: false } } });
    await renderEditor(<TaskEditor api={makeHarness(record).api} entityId={record.id} />);
    expect(document.querySelector('[data-field-key="shortDescription"]')).toBeNull();
    expect(document.querySelector('[data-field-key="number"]')).not.toBeNull();
  });

  test("policy requiredness drives aria-required and the required marker", async () => {
    const record = makeRecord("task", { policyOverrides: { shortDescription: { required: true } } });
    await renderEditor(<TaskEditor api={makeHarness(record).api} entityId={record.id} />);
    const input = valueInput("shortDescription");
    expect(input.getAttribute("aria-required")).toBe("true");
    expect(screen.getByText("Краткое описание").textContent).toContain("*");
  });

  test("a policy denial renders a locked control with an accessible reason", async () => {
    const record = makeRecord("task", {
      policyOverrides: { actualResponsibleMinutes: { editable: false, reason: "Доступно только полным правам." } },
    });
    await renderEditor(<TaskEditor api={makeHarness(record).api} entityId={record.id} />);
    const input = valueInput("actualResponsibleMinutes");
    expect(input.hasAttribute("readonly") || input.hasAttribute("disabled")).toBe(true);
    const reason = screen.getByText("Доступно только полным правам.");
    expect(input.getAttribute("aria-describedby")).toContain(reason.id);
  });

  test("posted task status locks every field with a status reason", async () => {
    const record = makeRecord("task", { status: "Сделано", posted: true });
    await renderEditor(<TaskEditor api={makeHarness(record).api} entityId={record.id} />);
    expect(valueInput("shortDescription").hasAttribute("readonly")).toBe(true);
    expect(screen.getAllByText("Задача проведена: запись запрещена до отмены проведения.").length).toBeGreaterThan(0);
  });

  test("closed RFC keeps only the status editable", async () => {
    const record = makeRecord("rfc", { status: "Закрыт" });
    await renderEditor(<RfcEditor api={makeHarness(record).api} entityId={record.id} />);
    expect(valueInput("name").hasAttribute("readonly")).toBe(true);
    expect(valueInput("status").hasAttribute("disabled")).toBe(false);
  });

  test("closed project locks all fields", async () => {
    const record = makeRecord("project", { status: "Закрыт", posted: true });
    await renderEditor(<ProjectEditor api={makeHarness(record).api} entityId={record.id} />);
    expect(valueInput("name").hasAttribute("readonly")).toBe(true);
  });

  test("read-only mode locks editing and offers only close", async () => {
    const user = userEvent.setup();
    const record = makeRecord("task");
    const onClose = mock(() => undefined);
    await renderEditor(<TaskEditor api={makeHarness(record).api} entityId={record.id} readOnly onClose={onClose} />);
    expect(screen.getByText(/Режим только для чтения/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Сохранить" })).toBeNull();
    expect(valueInput("shortDescription").hasAttribute("readonly")).toBe(true);
    await user.click(screen.getByRole("button", { name: "Закрыть" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  test("computed fields render an output, never an input", async () => {
    const record = makeRecord("task", { fields: { project: "Проект Альфа" } });
    await renderEditor(<TaskEditor api={makeHarness(record).api} entityId={record.id} />);
    const field = document.querySelector<HTMLElement>('[data-field-key="project"]');
    expect(field).not.toBeNull();
    expect(field?.querySelector("input, textarea, select")).toBeNull();
    expect(field?.querySelector("output")?.textContent).toBe("Проект Альфа");
  });

  test("entity link pickers use the server-provided options", async () => {
    const record = makeRecord("task", {
      linkOptions: { client: [{ value: "client-9", label: "ООО Ромашка" }] },
    });
    await renderEditor(<TaskEditor api={makeHarness(record).api} entityId={record.id} />);
    const select = valueInput("client") as HTMLSelectElement;
    expect(select.tagName).toBe("SELECT");
    const labels = [...select.options].map((option) => option.textContent);
    expect(labels).toContain("ООО Ромашка");
  });

  test("checklist fields toggle several linked values", async () => {
    const user = userEvent.setup();
    const record = makeRecord("project", {
      linkOptions: {
        executors: [
          { value: "emp-1", label: "Иванов Иван" },
          { value: "emp-2", label: "Петров Пётр" },
        ],
        systems: [{ value: "system-1", label: "1С:Бухгалтерия" }],
      },
    });
    await renderEditor(<ProjectEditor api={makeHarness(record).api} entityId={record.id} />);
    await openTab("Ответственные");
    const second = screen.getByRole("checkbox", { name: "Петров Пётр" }) as HTMLInputElement;
    expect(second.checked).toBe(false);
    await user.click(second);
    expect(second.checked).toBe(true);
    expect(screen.getByRole("checkbox", { name: "Иванов Иван" })).toBeTruthy();
  });

  test("policy denials and status locks remove fields from the save payload", () => {
    const schema = buildEditorSchema("task", "internal");
    const denied = fullPolicy(schema, { shortDescription: { editable: false } });
    const openDraft = { ...BASE_FIELDS.task, status: "Черновик" };
    const deniedPayload = collectSaveValues(
      schema,
      denied,
      openDraft,
      deriveStatusLock("task", { status: "Черновик", posted: false }),
    );
    expect(deniedPayload).not.toHaveProperty("shortDescription");
    expect(deniedPayload).toHaveProperty("executorDescription");

    const allowed = fullPolicy(schema);
    const postedPayload = collectSaveValues(
      schema,
      allowed,
      { ...BASE_FIELDS.task, status: "Сделано" },
      deriveStatusLock("task", { status: "Сделано", posted: true }),
    );
    expect(postedPayload).toEqual({});
  });
});

// ---------------------------------------------------------------------------
// Validation, save lifecycle and typed errors
// ---------------------------------------------------------------------------

describe("M-051 save lifecycle", () => {
  test("local requiredness blocks save and focuses the first invalid field", async () => {
    const user = userEvent.setup();
    const record = makeRecord("task", {
      fields: { shortDescription: "" },
      policyOverrides: { shortDescription: { required: true } },
    });
    const harness = makeHarness(record);
    await renderEditor(<TaskEditor api={harness.api} entityId={record.id} />);
    await user.type(valueInput("executorDescription"), "!");
    await user.click(screen.getByRole("button", { name: "Сохранить" }));
    expect(screen.getByText("Заполните поле «Краткое описание».")).toBeTruthy();
    expect(harness.saves).toHaveLength(0);
    expect(document.activeElement).toBe(valueInput("shortDescription"));
  });

  test("decimal scale violations are rejected before the API call", async () => {
    const user = userEvent.setup();
    const record = makeRecord("rfc");
    const harness = makeHarness(record);
    await renderEditor(<RfcEditor api={harness.api} entityId={record.id} />);
    await user.clear(valueInput("agreedHours"));
    await user.type(valueInput("agreedHours"), "1.234");
    await user.click(screen.getByRole("button", { name: "Сохранить" }));
    expect(screen.getByText("Не более 2 знаков после запятой.")).toBeTruthy();
    expect(harness.saves).toHaveLength(0);
  });

  test("save sends the typed payload with the optimistic version and shows the new version", async () => {
    const user = userEvent.setup();
    const record = makeRecord("task");
    const harness = makeHarness(record);
    await renderEditor(<TaskEditor api={harness.api} entityId={record.id} />);
    await user.type(valueInput("shortDescription"), " — обновлено");
    await user.click(screen.getByRole("button", { name: "Сохранить" }));
    await waitFor(() => expect(harness.saves).toHaveLength(1));
    const request = harness.saves[0]!;
    expect(request.expectedVersion).toBe("1");
    expect(request.entityType).toBe("task");
    expect(request.mode).toBe("internal");
    expect(request.values["shortDescription"]).toBe("Проверить выгрузку — обновлено");
    await waitFor(() => expect(screen.getByText(/Версия 2/)).toBeTruthy());
    expect(screen.getByText("Изменения сохранены.")).toBeTruthy();
  });

  test("validation errors returned by the server are mapped to their field", async () => {
    const user = userEvent.setup();
    const record = makeRecord("task");
    const harness = makeHarness(record, async () => ({
      ok: false,
      code: "ENTITYEDITORS_VALIDATION_FAILED",
      message: "Сервер отклонил сохранение.",
      fieldErrors: [{ field: "shortDescription", message: "Укажите краткое описание." }],
    }));
    await renderEditor(<TaskEditor api={harness.api} entityId={record.id} />);
    await user.type(valueInput("shortDescription"), "!");
    await user.click(screen.getByRole("button", { name: "Сохранить" }));
    await waitFor(() => expect(screen.getAllByText("Укажите краткое описание.").length).toBeGreaterThan(0));
    const input = valueInput("shortDescription");
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(input.getAttribute("aria-describedby")).toContain("error");
  });

  test("a version conflict offers a reload and does not report success", async () => {
    const user = userEvent.setup();
    const record = makeRecord("task");
    const harness = makeHarness(record, async () => ({
      ok: false,
      code: "ENTITYEDITORS_VERSION_CONFLICT",
      message: "Документ изменён другим пользователем.",
    }));
    await renderEditor(<TaskEditor api={harness.api} entityId={record.id} />);
    await user.type(valueInput("shortDescription"), "!");
    await user.click(screen.getByRole("button", { name: "Сохранить" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Загрузить актуальную версию" })).toBeTruthy());
    expect(screen.queryByText("Изменения сохранены.")).toBeNull();
    expect(screen.getByText("Документ изменён другим пользователем.")).toBeTruthy();
    expect(presentEditorError("ENTITYEDITORS_VERSION_CONFLICT").category).toBe("conflict");
  });

  test("a forbidden refusal maps to an explicit permission message", async () => {
    const user = userEvent.setup();
    const record = makeRecord("task");
    const harness = makeHarness(record, async () => ({
      ok: false,
      code: "ENTITYEDITORS_FORBIDDEN",
      message: "Недостаточно прав.",
    }));
    await renderEditor(<TaskEditor api={harness.api} entityId={record.id} />);
    await user.type(valueInput("shortDescription"), "!");
    await user.click(screen.getByRole("button", { name: "Сохранить" }));
    await waitFor(() => expect(screen.getByText("Недостаточно прав.")).toBeTruthy());
    expect(document.querySelector('[data-error-code="ENTITYEDITORS_FORBIDDEN"]')).not.toBeNull();
  });

  test("dirty-state guard: cancel asks first, dismiss keeps editing, confirm discards", async () => {
    const user = userEvent.setup();
    const record = makeRecord("task");
    const onClose = mock(() => undefined);
    const harness = makeHarness(record);
    await renderEditor(<TaskEditor api={harness.api} entityId={record.id} onClose={onClose} />);
    await user.type(valueInput("shortDescription"), "!");
    await user.click(screen.getByRole("button", { name: "Отмена" }));
    expect(screen.getByRole("alertdialog")).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Продолжить редактирование" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    expect((valueInput("shortDescription") as HTMLInputElement).value).toContain("!");

    await user.click(screen.getByRole("button", { name: "Отмена" }));
    await user.click(screen.getByRole("button", { name: "Отменить изменения" }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect((valueInput("shortDescription") as HTMLInputElement).value).not.toContain("!");
  });

  test("an unmodified form cancels without a guard", async () => {
    const user = userEvent.setup();
    const record = makeRecord("task");
    const onClose = mock(() => undefined);
    await renderEditor(<TaskEditor api={makeHarness(record).api} entityId={record.id} onClose={onClose} />);
    await user.click(screen.getByRole("button", { name: "Отмена" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

// ---------------------------------------------------------------------------
// Client projection
// ---------------------------------------------------------------------------

describe("M-051 client redaction", () => {
  test("client mode never renders internal comments, payroll, rate or margin data", async () => {
    const record = makeRecord("task", {
      fields: {
        payrollSheet: "PL-77",
        luvrSheet: "LU-77",
        earned: "987654.32",
        billed: "12345.67",
        profitPercent: "55.5",
        billingDate: "2026-02-01T10:00",
      },
      extraPolicy: {
        payrollSheet: { visible: true, required: false, editable: true },
        luvrSheet: { visible: true, required: false, editable: true },
        earned: { visible: true, required: false, editable: true },
        profitPercent: { visible: true, required: false, editable: true },
      },
      comments: [
        makeComment({ id: "c-client", visibility: "client", body: "Клиентский комментарий" }),
        makeComment({ id: "c-internal", visibility: "internal", body: "Секрет внутреннего комментария", authorName: "Скрытый Автор" }),
      ],
    });
    const harness = makeHarness(record);
    await renderEditor(<TaskEditor api={harness.api} entityId={record.id} mode="client" />);

    expect(harness.loads[0]?.mode).toBe("client");
    const html = dom.window.document.body.innerHTML;
    for (const key of CLIENT_FORBIDDEN_FIELD_KEYS) {
      expect(isForbiddenClientKey(key)).toBe(true);
      expect(html.includes(key)).toBe(false);
    }
    for (const forbidden of [
      "Расчётный лист",
      "Лист учёта",
      "Заработано",
      "Процент прибыли",
      "Ставка",
      "PL-77",
      "LU-77",
      "987654",
      "12345.67",
      "Секрет внутреннего комментария",
      "Скрытый Автор",
      "Внутренние комментарии",
    ]) {
      expect(html.includes(forbidden)).toBe(false);
    }
    expect(screen.queryByRole("tab", { name: /Финансы/ })).toBeNull();
    await openTab("Комментарии");
    expect(screen.getByText("Клиентский комментарий")).toBeTruthy();
    const commentHtml = dom.window.document.body.innerHTML;
    expect(commentHtml.includes("Секрет внутреннего комментария")).toBe(false);
    expect(commentHtml.includes("Скрытый Автор")).toBe(false);
  });

  test("projectClientRecord drops forbidden keys and truncates panels", () => {
    const record = makeRecord("project", {
      extraPolicy: { payrollSheet: { visible: true, required: false, editable: true } },
      fields: { payrollSheet: "PL-77" },
      files: [makeFile({ id: "f-1" })],
      history: [makeHistory({ version: "1" })],
      related: [makeRelated({ id: "r-1" })],
    });
    const client = projectClientRecord(record);
    expect(client.mode).toBe("client");
    expect(client.fields["payrollSheet"]).toBeUndefined();
    expect(client.policy["payrollSheet"]).toBeUndefined();
    expect(client.history).toHaveLength(0);
    expect(client.related).toHaveLength(0);
    expect(client.files).toHaveLength(0);
    for (const key of Object.keys(client.fields)) expect(isForbiddenClientKey(key)).toBe(false);
  });

  test("comments tab separates the client stream from the internal stream", async () => {
    const record = makeRecord("task", {
      comments: [
        makeComment({ id: "c1", visibility: "client", body: "Клиентский текст" }),
        makeComment({ id: "c2", visibility: "internal", body: "Внутренний текст" }),
      ],
    });
    await renderEditor(<TaskEditor api={makeHarness(record).api} entityId={record.id} />);
    await openTab("Комментарии");
    expect(screen.getByText("Клиентский текст")).toBeTruthy();
    expect(screen.getByText("Внутренний текст")).toBeTruthy();
    expect(screen.getByRole("region", { name: "Внутренние комментарии" })).toBeTruthy();
  });

  test("an internal comment author never appears in the client stream", async () => {
    const record = makeRecord("task", {
      mode: "client",
      comments: [makeComment({ id: "c2", visibility: "internal", body: "Внутренний текст", authorName: "Скрытый Автор" })],
    });
    await renderEditor(<TaskEditor api={makeHarness(record).api} entityId={record.id} mode="client" />);
    await openTab("Комментарии");
    expect(screen.queryByText("Внутренний текст")).toBeNull();
    expect(dom.window.document.body.innerHTML.includes("Скрытый Автор")).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// History, files, work, related
// ---------------------------------------------------------------------------

describe("M-051 read-only panels", () => {
  test("history tab renders immutable revisions and no inputs", async () => {
    const record = makeRecord("task", {
      history: [
        makeHistory({ version: "1" }),
        makeHistory({ version: "2", summary: "Смена статуса", changes: [{ field: "status", label: "Статус", before: "ВРаботе", after: "Сделано" }] }),
      ],
    });
    await renderEditor(<TaskEditor api={makeHarness(record).api} entityId={record.id} />);
    await openTab("История");
    expect(screen.getByText("Версия 2")).toBeTruthy();
    expect(screen.getByText("Версия 1")).toBeTruthy();
    expect(screen.getByText("История неизменяема и доступна только для чтения.")).toBeTruthy();
    const panel = screen.getByRole("tabpanel");
    expect(within(panel).queryAllByRole("textbox")).toHaveLength(0);
    expect(within(panel).queryAllByRole("button")).toHaveLength(0);
  });

  test("files tab lists attachments and shows an empty state", async () => {
    const record = makeRecord("task", { files: [makeFile({ id: "f-1", name: "акт.pdf" })] });
    await renderEditor(<TaskEditor api={makeHarness(record).api} entityId={record.id} />);
    await openTab("Файлы");
    expect(screen.getByText("акт.pdf")).toBeTruthy();
    expect(screen.getByText(/PDF · 120 КБ/)).toBeTruthy();
  });

  test("empty comments, files and related tabs render explicit empty states", async () => {
    const record = makeRecord("task");
    await renderEditor(<TaskEditor api={makeHarness(record).api} entityId={record.id} />);
    await openTab("Файлы");
    expect(screen.getByText("Прикреплённых файлов нет.")).toBeTruthy();
    await openTab("Связанные документы");
    expect(screen.getByText("Связанных документов нет.")).toBeTruthy();
    await openTab("Комментарии");
    expect(screen.getByText("Комментариев для клиента нет.")).toBeTruthy();
  });

  test("work and table tabs render server tables", async () => {
    const record = makeRecord("luvr", {
      tables: {
        work: makeTable("w", ["Задача", "Сотрудник", "Время"], [["T-1", "Иванов", "120"]]),
        rfc: makeTable("r", ["RFC", "Часы"], [["RFC-1", "4.00"]]),
      },
    });
    await renderEditor(<LuvrEditor api={makeHarness(record).api} entityId={record.id} />);
    await openTab("Работы");
    expect(screen.getByRole("table", { name: "Работы" })).toBeTruthy();
    expect(screen.getByText("T-1")).toBeTruthy();
    await openTab("RFC");
    expect(screen.getByRole("table", { name: "RFC" })).toBeTruthy();
    expect(screen.getByText("RFC-1")).toBeTruthy();
  });

  test("release tab shows the linked release or an empty state", async () => {
    const record = makeRecord("task");
    await renderEditor(<TaskEditor api={makeHarness(record).api} entityId={record.id} />);
    await openTab("Релиз");
    expect(screen.getByText("Релиз не назначен.")).toBeTruthy();
  });
});

// ---------------------------------------------------------------------------
// Print views
// ---------------------------------------------------------------------------

describe("M-051 print views", () => {
  test("billing print view renders approved fields, signatures and no input", async () => {
    const events: EditorAuditEvent[] = [];
    const record = makeRecord("luvr");
    const { container } = render(<PrintDocumentView record={record} onAudit={(event) => events.push(event)} />);
    expect(screen.getByText("Лист учёта · печатная форма документа")).toBeTruthy();
    expect(screen.getByText("Исполнитель")).toBeTruthy();
    expect(screen.getByText("Представитель заказчика")).toBeTruthy();
    expect(container.querySelectorAll("input, textarea, select")).toHaveLength(0);
    expect(events).toHaveLength(1);
    expect(events[0]?.marker).toBe(EDITOR_AUDIT_MARKERS.renderDocument);
  });

  test("the shell print action opens the print view and returns to the form", async () => {
    const user = userEvent.setup();
    const record = makeRecord("task");
    await renderEditor(<TaskEditor api={makeHarness(record).api} entityId={record.id} />);
    await user.click(screen.getByRole("button", { name: "Печать" }));
    expect(screen.getByText("Задача · стандартная печатная форма")).toBeTruthy();
    expect(document.querySelectorAll("input, textarea, select")).toHaveLength(0);
    await user.click(screen.getByRole("button", { name: "Вернуться к форме" }));
    expect(screen.getByRole("tablist")).toBeTruthy();
  });

  test("workforce has no print artifact and says so", () => {
    render(<PrintDocumentView record={makeRecord("workforce")} />);
    expect(screen.getByText(/печатная форма в конфигурации не определена/)).toBeTruthy();
  });
});

// ---------------------------------------------------------------------------
// Accessibility, safety and states
// ---------------------------------------------------------------------------

describe("M-051 accessibility and safety", () => {
  test("every rendered control has a programmatic label", async () => {
    const record = makeRecord("task");
    const { container } = await renderEditor(<TaskEditor api={makeHarness(record).api} entityId={record.id} />);
    const controls = [...container.querySelectorAll<HTMLElement>("input, textarea, select")];
    expect(controls.length).toBeGreaterThan(10);
    for (const control of controls) {
      expect(control.id).not.toBe("");
      const explicit = container.querySelector(`label[for="${control.id}"]`);
      const wrapped = control.closest("label");
      expect(explicit !== null || wrapped !== null).toBe(true);
    }
  });

  test("tabs support arrow, Home and End navigation with focus handoff", async () => {
    const record = makeRecord("task");
    await renderEditor(<TaskEditor api={makeHarness(record).api} entityId={record.id} />);
    const tabs = screen.getAllByRole("tab");
    expect(tabs[0]?.getAttribute("aria-selected")).toBe("true");
    expect(tabs[1]?.getAttribute("tabindex")).toBe("-1");

    const user = userEvent.setup();
    tabs[0]!.focus();
    await user.keyboard("{ArrowRight}");
    await waitFor(() => expect(screen.getAllByRole("tab")[1]?.getAttribute("aria-selected")).toBe("true"));
    await waitFor(() => expect(document.activeElement?.getAttribute("role")).toBe("tabpanel"));

    screen.getAllByRole("tab")[1]!.focus();
    await user.keyboard("{End}");
    await waitFor(() => expect(screen.getAllByRole("tab").at(-1)?.getAttribute("aria-selected")).toBe("true"));

    const last = screen.getAllByRole("tab").at(-1)!;
    last.focus();
    await user.keyboard("{Home}");
    await waitFor(() => expect(screen.getAllByRole("tab")[0]?.getAttribute("aria-selected")).toBe("true"));
  });

  test("tab selection exposes aria-controls and keeps one tab stop", async () => {
    const record = makeRecord("task");
    await renderEditor(<TaskEditor api={makeHarness(record).api} entityId={record.id} />);
    const tabs = screen.getAllByRole("tab");
    expect(tabs.filter((tab) => tab.getAttribute("tabindex") === "0")).toHaveLength(1);
    expect(tabs[0]?.getAttribute("aria-controls")).not.toBeNull();
    expect(tabs[1]?.getAttribute("aria-controls")).toBeNull();
    expect(screen.getByRole("tabpanel").getAttribute("aria-labelledby")).toBe(tabs[0]?.id ?? "");
  });

  test("rich text is rendered as text, never as HTML", async () => {
    const payload = '<img src=x onerror="alert(1)"><script>alert(2)</script>';
    const record = makeRecord("task", { fields: { problemDescription: payload } });
    const { container } = await renderEditor(<TaskEditor api={makeHarness(record).api} entityId={record.id} />);
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("script")).toBeNull();
    expect(screen.getByText(payload)).toBeTruthy();
    expect(container.innerHTML.includes("dangerouslySetInnerHTML")).toBe(false);
  });

  test("loading state is announced", async () => {
    const record = makeRecord("task");
    const api: EntityApi = {
      loadEditor: () => new Promise<EditorRecord>(() => undefined),
      saveEditor: async () => ({ ok: true, record }),
    };
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    queryClients.push(client);
    render(<QueryClientProvider client={client}><TaskEditor api={api} entityId="task-1" /></QueryClientProvider>);
    expect(screen.getByRole("status").textContent).toContain("Загрузка документа");
  });

  test("load errors are typed and retryable", async () => {
    const user = userEvent.setup();
    const record = makeRecord("task");
    let attempts = 0;
    const api: EntityApi = {
      loadEditor: async () => {
        attempts += 1;
        throw Object.assign(new Error("Документ не найден."), { name: "EditorApiError", code: "ENTITYEDITORS_NOT_FOUND" });
      },
      saveEditor: async () => ({ ok: true, record }),
    };
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    queryClients.push(client);
    render(<QueryClientProvider client={client}><TaskEditor api={api} entityId="task-1" /></QueryClientProvider>);
    await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy());
    expect(screen.getByText("Документ не найден.")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Повторить загрузку" }));
    await waitFor(() => expect(attempts).toBe(2));
  });

  test("components never call fetch", async () => {
    const user = userEvent.setup();
    const originalFetch = globalThis.fetch;
    const fetchSpy = mock(() => {
      throw new Error("fetch must not be called from M-051 components");
    });
    globalThis.fetch = fetchSpy as unknown as typeof fetch;
    try {
      const record = makeRecord("task");
      const harness = makeHarness(record);
      await renderEditor(<TaskEditor api={harness.api} entityId={record.id} />);
      await user.type(valueInput("shortDescription"), "!");
      await user.click(screen.getByRole("button", { name: "Сохранить" }));
      await waitFor(() => expect(harness.saves).toHaveLength(1));
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test("audit markers are fixed marker/outcome pairs without payload data", async () => {
    const user = userEvent.setup();
    const events: EditorAuditEvent[] = [];
    const record = makeRecord("task");
    const harness = makeHarness(record);
    await renderEditor(<TaskEditor api={harness.api} entityId={record.id} onAudit={(event) => events.push(event)} />);
    await user.type(valueInput("shortDescription"), "!");
    await user.click(screen.getByRole("button", { name: "Сохранить" }));
    await waitFor(() => expect(harness.saves).toHaveLength(1));

    const markers = events.map((event) => event.marker);
    expect(markers).toContain(EDITOR_AUDIT_MARKERS.renderPolicy);
    expect(markers).toContain(EDITOR_AUDIT_MARKERS.save);
    expect(events.every((event) => ["rendered", "requested", "committed", "rejected", "conflict"].includes(event.outcome))).toBe(true);
    const serialized = JSON.stringify(events);
    expect(serialized.includes("PL-77")).toBe(false);
    expect(serialized.includes("Иванов")).toBe(false);
    expect(serialized.includes("Проверить выгрузку")).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Import and rendering boundaries
// ---------------------------------------------------------------------------

describe("M-051 boundaries", () => {
  test("sources import only react, TanStack Query, the shell public API and local modules", async () => {
    const { readdirSync, readFileSync } = await import("node:fs");
    const { fileURLToPath } = await import("node:url");
    const directory = fileURLToPath(new URL("./", import.meta.url));
    const files = readdirSync(directory).filter(
      (file) => (file.endsWith(".ts") || file.endsWith(".tsx")) && !file.endsWith(".test.tsx"),
    );
    const allowed = new Set(["react", "@tanstack/react-query", "@sup/web/shell"]);
    const offenders: string[] = [];
    for (const file of files) {
      const source = readFileSync(`${directory}${file}`, "utf8");
      for (const match of source.matchAll(/from\s+"([^"]+)"/g)) {
        const specifier = match[1] ?? "";
        if (!allowed.has(specifier) && !specifier.startsWith("./") && !specifier.startsWith("node:")) {
          offenders.push(`${file} -> ${specifier}`);
        }
      }
      if (/dangerouslySetInnerHTML\s*[:=]/.test(source)) offenders.push(`${file} -> dangerouslySetInnerHTML`);
      if (/\bfetch\s*\(/.test(source)) offenders.push(`${file} -> fetch()`);
    }
    expect(offenders).toEqual([]);
    expect(files.length).toBeGreaterThanOrEqual(8);
  });
});

// ---------------------------------------------------------------------------
// Factory and model helpers
// ---------------------------------------------------------------------------

describe("M-051 factory and model", () => {
  test("EntityEditorFactory routes by entity type", async () => {
    const record = makeRecord("project");
    const harness = makeHarness(record);
    await renderEditor(<EntityEditorFactory api={harness.api} entityId={record.id} entityType="project" />);
    expect(tabLabels()[0]).toBe("Проект");
    expect(harness.loads[0]?.entityType).toBe("project");
  });

  test("schema derives field groups and mode filtering", () => {
    const internal = buildEditorSchema("task", "internal");
    const client = buildEditorSchema("task", "client");
    expect(internal.tabs.length).toBe(9);
    expect(client.tabs.length).toBe(3);
    expect(internal.fields["payrollSheet"]).toBeDefined();
    expect(client.fields["payrollSheet"]).toBeUndefined();
    expect(internal.fieldsByTab["finance"]?.map((definition) => definition.key)).toEqual(["payrollSheet", "luvrSheet"]);
  });

  test("decimal formatting and collection never widen policy", () => {
    const schema = buildEditorSchema("rfc", "internal");
    const policy = fullPolicy(schema, { agreedHours: { editable: false } });
    const values = { ...BASE_FIELDS.rfc };
    const errors = validateEditorDraft(schema, policy, values, deriveStatusLock("rfc", { status: "ВРаботе", posted: false }));
    expect(errors).toHaveLength(0);
    expect(formatDecimal("1234.5", 2).replace(/\u00A0/g, " ")).toBe("1 234,50");
  });
});
