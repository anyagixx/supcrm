// START_CONTRACT: Editor domain model
/**
 * Browser-safe M-051 model: dump-derived canonical enums, per-entity tab/field schemas,
 * server-policy resolution, status lock floors, client projection and draft validation.
 * No server, database or transport import lives here.
 */

// ---------------------------------------------------------------------------
// Shared read-model types (transport lives in api.ts)
// ---------------------------------------------------------------------------

/** The five dump documents this module edits. */
export type EditorEntityType = "task" | "rfc" | "project" | "luvr" | "workforce";
/** An internal employee editor or the redacted client projection of the same document. */
export type EditorMode = "internal" | "client";

export type EditorFieldValue = string | readonly string[] | boolean | null;
export type EditorValues = Readonly<Record<string, EditorFieldValue>>;

export interface EditorLinkOption {
  readonly value: string;
  readonly label: string;
}

export type EditorLinkOptions = Readonly<Record<string, readonly EditorLinkOption[]>>;

export interface EditorCommentRecord {
  readonly id: string;
  readonly visibility: "internal" | "client";
  readonly authorName: string;
  readonly createdAt: string;
  readonly body: string;
  readonly deleted?: boolean | undefined;
}

export interface EditorFileRecord {
  readonly id: string;
  readonly name: string;
  readonly kind: string;
  readonly sizeLabel: string;
  readonly uploadedAt: string;
  readonly authorName: string;
}

export interface EditorHistoryChange {
  readonly field: string;
  readonly label: string;
  readonly before: string;
  readonly after: string;
}

export interface EditorHistoryRevision {
  readonly version: string;
  readonly actorName: string;
  readonly changedAt: string;
  readonly summary: string;
  readonly changes: readonly EditorHistoryChange[];
}

export interface EditorRelatedRecord {
  readonly id: string;
  readonly entityLabel: string;
  readonly number: string;
  readonly title: string;
  readonly status: string;
}

export interface EditorWorkRecord {
  readonly id: string;
  readonly date: string;
  readonly employeeName: string;
  readonly minutes: string;
  readonly description: string;
}

export interface EditorReleaseRecord {
  readonly id: string;
  readonly number: string;
  readonly name: string;
  readonly status: string;
  readonly plannedDate: string;
}

export interface EditorTableRow {
  readonly id: string;
  readonly cells: readonly string[];
}

export interface EditorTable {
  readonly columns: readonly string[];
  readonly rows: readonly EditorTableRow[];
}

export type EditorTables = Readonly<Record<string, EditorTable>>;

export interface EditorRecord {
  readonly id: string;
  readonly entityType: EditorEntityType;
  readonly mode: EditorMode;
  /** Optimistic version the editor must echo back on save. */
  readonly version: string;
  readonly status: string | null;
  readonly posted: boolean;
  readonly title: string;
  readonly fields: EditorValues;
  readonly policy: EditorPolicyMap;
  readonly linkOptions: EditorLinkOptions;
  readonly comments: readonly EditorCommentRecord[];
  readonly files: readonly EditorFileRecord[];
  readonly history: readonly EditorHistoryRevision[];
  readonly related: readonly EditorRelatedRecord[];
  readonly work: readonly EditorWorkRecord[];
  readonly release: EditorReleaseRecord | null;
  readonly tables: EditorTables;
}

// ---------------------------------------------------------------------------
// Canonical enums (mirrored from the dump / M-014 through the public module APIs)
// ---------------------------------------------------------------------------

export interface EditorOption {
  readonly value: string;
  readonly label: string;
}

function options(table: readonly (readonly [string, string])[]): readonly EditorOption[] {
  return Object.freeze(table.map(([value, label]) => Object.freeze({ value, label })));
}

/** Enum.СтатусыЗадач — exactly twelve values in declaration order (M-022). */
export const TASK_STATUS_OPTIONS = options([
  ["Черновик", "Черновик"],
  ["ПостановкаЗадачи", "Постановка задачи"],
  ["ТребуютсяУточнения", "Требуются уточнения"],
  ["ВРаботе", "В работе"],
  ["Тестирование", "Тестирование"],
  ["Выполняется", "Выполняется"],
  ["Проверена", "Проверена"],
  ["УКлиента", "У клиента"],
  ["ОдобреннаНаТесте", "Одобрена на тесте"],
  ["Сделано", "Сделано"],
  ["Закрыто", "Закрыто"],
  ["Аннулирована", "Аннулирована"],
] as const);

/** Enum.СтатусыИнцидента — exactly ten RFC lifecycle values (M-021). */
export const RFC_STATUS_OPTIONS = options([
  ["ВПостановке", "Черновик"],
  ["НаСогласованииМС", "На согласовании у МС"],
  ["НаОценке", "На оценке"],
  ["СогласованиеБюджета", "Согласование бюджета"],
  ["ВРаботе", "Исполнение"],
  ["ОжидаетРелиз", "Ожидает релиз"],
  ["Сделан", "Ожидается оплата"],
  ["Закрыт", "Закрыт"],
  ["Аннулирован", "Отклонен"],
  ["Отложен", "Отложен"],
] as const);

/** Enum.СтатусыПроекта — exactly seven values (M-020). */
export const PROJECT_STATUS_OPTIONS = options([
  ["Новый", "Первый контакт"],
  ["Презентация", "Презентация"],
  ["ВРаботе", "В работе"],
  ["ЖдемОплату", "Ждем оплату"],
  ["Сдан", "Сдан"],
  ["Закрыт", "Закрыт"],
  ["Расторгнут", "Расторгнут"],
] as const);

/** Enum.ПриоритетыЗадач — the dump synonyms are the numbers 1–4. */
export const TASK_PRIORITY_OPTIONS = options([
  ["Высокий", "1"],
  ["Нормальный", "2"],
  ["Низкий", "3"],
  ["Отложено", "4"],
] as const);

/** Enum.ТипыЗадач — nine values with the authored synonyms (Баг is labelled "Инцидент"). */
export const TASK_TYPE_OPTIONS = options([
  ["Разработка", "Разработка"],
  ["Баг", "Инцидент"],
  ["Администрирование", "Администрирование"],
  ["Консультация", "Консультация"],
  ["Аналитика", "Аналитика"],
  ["СистемноеАдминистрирование", "Системное администрирование"],
  ["Встреча", "Встреча"],
  ["Интервью", "Интервью"],
  ["Другое", "Другое"],
] as const);

/** Enum.ТипыКонсультаций — three values. */
export const CONSULTATION_TYPE_OPTIONS = options([
  ["Звонок", "Звонок"],
  ["Письмо", "Письмо"],
  ["Мессенджер", "Мессенджер"],
] as const);

/** Enum.ПричиныАннулированияЗадачи — six values. */
export const CANCELLATION_REASON_OPTIONS = options([
  ["ОшибкаПроекта", "Ошибка проекта"],
  ["ОтказКлиента", "Отказ клиента"],
  ["Дубль", "Дубль"],
  ["ТехническиНевозможно", "Технически невозможно"],
  ["МоральноУстарела", "Морально устарела"],
  ["НайденаАльтернатива", "Найдена альтернатива"],
] as const);

/** Enum.СтатусыРасчетов — the LUVr document status (empty filter means "all"). */
export const LUVR_STATUS_OPTIONS = options([
  ["Черновик", "Черновик"],
  ["Согласование", "Согласование"],
  ["Согласован", "Согласован"],
  ["ВыставленСчет", "Выставлен счёт"],
  ["Оплачен", "Оплачен"],
  ["НеОплачен", "Не оплачен"],
] as const);

/** Enum.ТипыЛистовУчета — three values. */
export const LUVR_TYPE_OPTIONS = options([
  ["Первичка", "Первичка"],
  ["Коррекционный", "Коррекционный"],
  ["ДляАкта", "Для акта"],
] as const);

/** Enum.ВидыПротоколовВстречи — two values (meeting protocol tab is deferred by M-022). */
export const MEETING_PROTOCOL_OPTIONS = options([
  ["Интервью", "Интервью"],
  ["Совещание", "Совещание"],
] as const);

/** Statuses in which Документ.Задача is posted and the dump refuses any further write. */
export const TASK_POSTED_STATUSES: readonly string[] = Object.freeze(["Сделано", "Аннулирована"]);
export const TASK_CANCELLED_STATUS = "Аннулирована";
export const RFC_CLOSED_STATUS = "Закрыт";
export const RFC_CANCELLED_STATUS = "Аннулирован";
export const PROJECT_CLOSED_STATUS = "Закрыт";
export const LUVR_UNPAID_MODE_OPTIONS = options([
  ["Показать", "Показать"],
  ["Скрыть", "Скрыть"],
] as const);

// ---------------------------------------------------------------------------
// Tab and field definitions
// ---------------------------------------------------------------------------

export type EditorFieldKind =
  | "text"
  | "textarea"
  | "number"
  | "decimal"
  | "date"
  | "time"
  | "datetime"
  | "select"
  | "checkbox"
  | "entityLink"
  | "checklist"
  | "computed";

export type EditorTabId =
  | "main"
  | "comments"
  | "files"
  | "history"
  | "work"
  | "release"
  | "related"
  | "keyDates"
  | "finance"
  | "works"
  | "tasks"
  | "executors"
  | "additional"
  | "rfc"
  | "team"
  | "systems"
  | "reference"
  | "projects"
  | "clouds"
  | "nonBillableRfc"
  | "nonBillableWork"
  | "nonBillableProjectTasks"
  | "nonBillableProjectWork"
  | "workTime"
  | "notifications"
  | "forbidden"
  | "forbiddenRegister"
  | "interface"
  | "partnership";

export type EditorTabKind =
  | "form"
  | "comments"
  | "files"
  | "history"
  | "work"
  | "release"
  | "related"
  | "keyDates"
  | "table";

export interface EditorTabDefinition {
  readonly id: EditorTabId;
  readonly label: string;
  readonly kind: EditorTabKind;
  /** Panels are read-only by construction; form tabs read their state from the schema. */
  readonly readOnly?: boolean | undefined;
  /** Table tabs read `record.tables[id]`; keyed names allow several tables per tab in one panel. */
  readonly tableKeys?: readonly string[] | undefined;
}

export interface EditorVisibilityRule {
  /** Draft field name whose value gates visibility. */
  readonly field: string;
  readonly equals: readonly string[];
}

export interface EditorFieldDefinition {
  readonly key: string;
  readonly label: string;
  readonly kind: EditorFieldKind;
  readonly tab: EditorTabId;
  readonly options?: readonly EditorOption[] | undefined;
  /** Decimal scale for `decimal`/`number` fields; the dump's qualifiers are mirrored. */
  readonly scale?: number | undefined;
  readonly maxLength?: number | undefined;
  /** True when the dump form marks the control read-only (`ТолькоПросмотр`/`ReadOnly=true`). */
  readonly readOnlyByDump?: boolean | undefined;
  /** Static lock reason shown when `readOnlyByDump` applies. */
  readonly dumpReason?: string | undefined;
  /** Internal-only field: never projected to a client editor and never rendered in client mode. */
  readonly internal?: boolean | undefined;
  /** Extra visibility gate derived from the dump form's `Видимость` handler. */
  readonly visibleWhen?: EditorVisibilityRule | undefined;
  /** Checklist options are read from `record.linkOptions[key]`. */
  readonly checklistOptionsKey?: string | undefined;
  /** Computed fields read the same key from `record.fields` but render as `<output>`. */
  readonly unit?: string | undefined;
}

export interface EditorTabSet {
  readonly tabs: readonly EditorTabDefinition[];
  readonly fields: readonly EditorFieldDefinition[];
}

function field(definition: EditorFieldDefinition): EditorFieldDefinition {
  return Object.freeze(definition);
}

const TASK_MAIN_FIELDS: readonly EditorFieldDefinition[] = [
  field({ key: "number", label: "Номер", kind: "text", tab: "main", readOnlyByDump: true, dumpReason: "Номер присваивается при записи; в форме доступен только полным правам." }),
  field({ key: "status", label: "Статус", kind: "select", tab: "main", options: TASK_STATUS_OPTIONS }),
  field({ key: "priority", label: "Приоритет", kind: "select", tab: "main", options: TASK_PRIORITY_OPTIONS }),
  field({ key: "taskType", label: "Тип задачи", kind: "select", tab: "main", options: TASK_TYPE_OPTIONS }),
  field({ key: "consultationType", label: "Тип консультации", kind: "select", tab: "main", options: CONSULTATION_TYPE_OPTIONS, visibleWhen: { field: "taskType", equals: ["Консультация"] } }),
  field({ key: "client", label: "Клиент", kind: "entityLink", tab: "main" }),
  field({ key: "responsible", label: "Отв.", kind: "entityLink", tab: "main" }),
  field({ key: "plannedResponsibleMinutes", label: "План (ответственный), мин", kind: "number", tab: "main", scale: 0, unit: "мин" }),
  field({ key: "actualResponsibleMinutes", label: "Факт (ответственный), мин", kind: "number", tab: "main", scale: 0, unit: "мин" }),
  field({ key: "executor", label: "Исп.", kind: "entityLink", tab: "main" }),
  field({ key: "plannedExecutorMinutes", label: "План (исполнитель), мин", kind: "number", tab: "main", scale: 0, unit: "мин" }),
  field({ key: "actualExecutorMinutes", label: "Факт (исполнитель), мин", kind: "number", tab: "main", scale: 0, unit: "мин" }),
  field({ key: "author", label: "Автор", kind: "computed", tab: "main" }),
  field({ key: "actualAuthorMinutes", label: "Факт (автор), мин", kind: "number", tab: "main", scale: 0, unit: "мин" }),
  field({ key: "requestDate", label: "Дата / время обращения", kind: "datetime", tab: "main" }),
  field({ key: "reason", label: "Причина аннулирования", kind: "select", tab: "main", options: CANCELLATION_REASON_OPTIONS, visibleWhen: { field: "status", equals: [TASK_CANCELLED_STATUS] } }),
  field({ key: "requiredDate", label: "Тр. дата (статус)", kind: "datetime", tab: "main" }),
  field({ key: "clientRequiredDate", label: "Тр. дата (клиент)", kind: "datetime", tab: "main" }),
  field({ key: "initialRequiredDate", label: "Тр. дата (начальная)", kind: "datetime", tab: "main", readOnlyByDump: true, dumpReason: "Заполняется один раз при создании задачи." }),
  field({ key: "basis", label: "Основание", kind: "entityLink", tab: "main" }),
  field({ key: "system", label: "Система", kind: "entityLink", tab: "main" }),
  field({ key: "database", label: "База", kind: "entityLink", tab: "main" }),
  field({ key: "initiator", label: "Инициатор", kind: "entityLink", tab: "main" }),
  field({ key: "project", label: "Проект", kind: "computed", tab: "main" }),
  field({ key: "subproject", label: "Подпроект", kind: "computed", tab: "main" }),
  field({ key: "externalNumber", label: "НВСС", kind: "text", tab: "main", maxLength: 10 }),
  field({ key: "problem", label: "Проблема", kind: "entityLink", tab: "main" }),
  field({ key: "solvedProblem", label: "Решаемая проблема", kind: "entityLink", tab: "main" }),
  field({ key: "sourceLink", label: "Ссылка на источник", kind: "text", tab: "main", maxLength: 200 }),
  field({ key: "shortDescription", label: "Краткое описание", kind: "text", tab: "main", maxLength: 100 }),
  field({ key: "onTest", label: "На тесте", kind: "checkbox", tab: "main" }),
  field({ key: "onProduction", label: "На боевой", kind: "checkbox", tab: "main" }),
  field({ key: "urgent", label: "Срочная", kind: "checkbox", tab: "main" }),
  field({ key: "ourError", label: "Наша ошибка", kind: "checkbox", tab: "main" }),
  field({ key: "workAfterUpdate", label: "Доп. работа после обновления", kind: "checkbox", tab: "main" }),
  field({ key: "useForSite", label: "Использовать для сайта", kind: "checkbox", tab: "main" }),
  field({ key: "billingDate", label: "Биллинговая дата", kind: "datetime", tab: "main", internal: true }),
  field({ key: "problemDescription", label: "Описание проблемы", kind: "textarea", tab: "main" }),
  field({ key: "executorDescription", label: "Описание для исполнителя", kind: "textarea", tab: "main" }),
  field({ key: "clientDescription", label: "Описание для клиента", kind: "textarea", tab: "main" }),
];

const TASK_COMMENT_FIELDS: readonly EditorFieldDefinition[] = [
  field({ key: "finalCommentClient", label: "Итоговый комментарий (для клиента)", kind: "textarea", tab: "comments" }),
  field({ key: "finalCommentInternal", label: "Итоговый комментарий (внутренний)", kind: "textarea", tab: "comments", internal: true }),
];

const TASK_RELEASE_FIELDS: readonly EditorFieldDefinition[] = [
  field({ key: "release", label: "Релиз", kind: "entityLink", tab: "release", internal: true }),
  field({ key: "releaseDescription", label: "Описание для релиза", kind: "textarea", tab: "release" }),
];

const TASK_FINANCE_FIELDS: readonly EditorFieldDefinition[] = [
  field({ key: "payrollSheet", label: "Расчётный лист", kind: "entityLink", tab: "finance", internal: true }),
  field({ key: "luvrSheet", label: "Лист учёта", kind: "entityLink", tab: "finance", internal: true }),
];

const TASK_KEY_DATE_FIELDS: readonly EditorFieldDefinition[] = [
  field({ key: "createdAt", label: "Дата создания", kind: "computed", tab: "keyDates" }),
  field({ key: "handedToExecutorAt", label: "Дата передачи исполнителю", kind: "computed", tab: "keyDates" }),
  field({ key: "executedAt", label: "Дата исполнения", kind: "computed", tab: "keyDates" }),
  field({ key: "handedToClientAt", label: "Дата передачи клиенту", kind: "computed", tab: "keyDates" }),
  field({ key: "approvedOnTestAt", label: "Дата одобрения на тесте", kind: "computed", tab: "keyDates" }),
  field({ key: "acceptedAt", label: "Дата приемки", kind: "computed", tab: "keyDates" }),
  field({ key: "decisionAt", label: "Дата закрытия", kind: "computed", tab: "keyDates" }),
  field({ key: "postedAt", label: "Дата проведения", kind: "computed", tab: "keyDates" }),
  field({ key: "cancelledAt", label: "Дата аннулирования", kind: "computed", tab: "keyDates" }),
  field({ key: "programmerRated", label: "Признак оценки программиста", kind: "checkbox", tab: "keyDates" }),
  field({ key: "programmerRatingComment", label: "Коммент оценки программиста", kind: "text", tab: "keyDates" }),
  field({ key: "responsibleRated", label: "Признак оценки ответственного", kind: "checkbox", tab: "keyDates" }),
  field({ key: "responsibleRatingComment", label: "Коммент оценки ответственного", kind: "text", tab: "keyDates" }),
];

const TASK_TABS: readonly EditorTabDefinition[] = [
  { id: "main", label: "Основная", kind: "form" },
  { id: "comments", label: "Комментарии", kind: "comments" },
  { id: "files", label: "Файлы", kind: "files" },
  { id: "history", label: "История", kind: "history", readOnly: true },
  { id: "work", label: "Работы", kind: "work", tableKeys: ["works", "responsibleWorks", "executorWorks"] },
  { id: "release", label: "Релиз", kind: "release" },
  { id: "related", label: "Связанные документы", kind: "related" },
  { id: "keyDates", label: "Ключевые даты", kind: "keyDates" },
  { id: "finance", label: "Финансы", kind: "form" },
];

const TASK_CLIENT_TABS: readonly EditorTabDefinition[] = [
  { id: "main", label: "Основная", kind: "form" },
  { id: "comments", label: "Комментарии", kind: "comments" },
  { id: "keyDates", label: "Ключевые даты", kind: "keyDates" },
];

const TASK_CLIENT_FIELDS: readonly EditorFieldDefinition[] = [
  field({ key: "number", label: "Номер", kind: "text", tab: "main", readOnlyByDump: true, dumpReason: "Номер присваивается при записи." }),
  field({ key: "clientTimeMinutes", label: "Трудозатраты (мин.)", kind: "number", tab: "main", scale: 0, readOnlyByDump: true }),
  field({ key: "responsible", label: "Отв.", kind: "entityLink", tab: "main" }),
  field({ key: "plannedResponsibleMinutes", label: "План (ответственный), мин", kind: "number", tab: "main", scale: 0 }),
  field({ key: "actualResponsibleMinutes", label: "Факт (ответственный), мин", kind: "number", tab: "main", scale: 0 }),
  field({ key: "executor", label: "Исп.", kind: "entityLink", tab: "main" }),
  field({ key: "plannedExecutorMinutes", label: "План (исполнитель), мин", kind: "number", tab: "main", scale: 0 }),
  field({ key: "actualExecutorMinutes", label: "Факт (исполнитель), мин", kind: "number", tab: "main", scale: 0 }),
  field({ key: "initiator", label: "Инициатор", kind: "computed", tab: "main" }),
  field({ key: "status", label: "Статус", kind: "computed", tab: "main" }),
  field({ key: "taskType", label: "Тип задачи", kind: "computed", tab: "main" }),
  field({ key: "requestDate", label: "Дата / время обращения", kind: "datetime", tab: "main", readOnlyByDump: true }),
  field({ key: "onTest", label: "На тесте", kind: "checkbox", tab: "main" }),
  field({ key: "onProduction", label: "На боевой", kind: "checkbox", tab: "main" }),
  field({ key: "system", label: "Система", kind: "computed", tab: "main" }),
  field({ key: "sourceLink", label: "Ссылка на источник", kind: "text", tab: "main", readOnlyByDump: true }),
  field({ key: "shortDescription", label: "Краткое описание", kind: "text", tab: "main", readOnlyByDump: true }),
  field({ key: "problemDescription", label: "Описание проблемы", kind: "textarea", tab: "main" }),
  field({ key: "executorDescription", label: "Описание для исполнителя", kind: "textarea", tab: "main" }),
  field({ key: "finalCommentClient", label: "Итоговый комментарий (для клиента)", kind: "textarea", tab: "comments" }),
];

const RFC_MAIN_FIELDS: readonly EditorFieldDefinition[] = [
  field({ key: "number", label: "Документ №", kind: "text", tab: "main", readOnlyByDump: true, dumpReason: "Номер присваивается при записи." }),
  field({ key: "date", label: "Дата", kind: "date", tab: "main", readOnlyByDump: true }),
  field({ key: "status", label: "Статус", kind: "select", tab: "main", options: RFC_STATUS_OPTIONS }),
  field({ key: "statusDate", label: "Дата статуса", kind: "date", tab: "main" }),
  field({ key: "billingCloseDate", label: "Дата закрытия", kind: "date", tab: "main" }),
  field({ key: "name", label: "Наименование", kind: "text", tab: "main", maxLength: 150 }),
  field({ key: "bitrixNumber", label: "НВСС", kind: "text", tab: "main", maxLength: 10 }),
  field({ key: "type", label: "Тип RFC", kind: "select", tab: "main", options: TASK_TYPE_OPTIONS }),
  field({ key: "internal", label: "Вид RFC (внутренний)", kind: "checkbox", tab: "main", internal: true }),
  field({ key: "agreedHours", label: "Согласовано, часов", kind: "decimal", tab: "main", scale: 2 }),
  field({ key: "prepaidHours", label: "Предоплачено, часов", kind: "decimal", tab: "main", scale: 2 }),
  field({ key: "budgetControl", label: "Контроль бюджета", kind: "checkbox", tab: "main" }),
  field({ key: "tasksHours", label: "Кол-во часов по задачам", kind: "computed", tab: "main" }),
  field({ key: "planMinutes", label: "План", kind: "computed", tab: "main" }),
  field({ key: "factMinutes", label: "Факт", kind: "computed", tab: "main" }),
  field({ key: "closedMinutes", label: "Время закрытое", kind: "computed", tab: "main" }),
  field({ key: "client", label: "Клиент", kind: "entityLink", tab: "main" }),
  field({ key: "project", label: "Проект", kind: "entityLink", tab: "main" }),
  field({ key: "system", label: "Система", kind: "entityLink", tab: "main" }),
  field({ key: "responsible", label: "Ответственный", kind: "entityLink", tab: "main" }),
  field({ key: "initiator", label: "Инициатор", kind: "entityLink", tab: "main" }),
  field({ key: "dependency", label: "Зависит от", kind: "entityLink", tab: "main" }),
  field({ key: "plannedDate", label: "Дата оплаты/дата согласования", kind: "date", tab: "main" }),
  field({ key: "requiredDate", label: "Требуемая дата", kind: "date", tab: "main" }),
  field({ key: "initialRequiredDate", label: "Требуемая дата (начальная)", kind: "date", tab: "main", readOnlyByDump: true, dumpReason: "Заполняется один раз при создании RFC." }),
  field({ key: "problem", label: "Проблема", kind: "entityLink", tab: "main" }),
  field({ key: "solvedProblem", label: "Решаемая проблема", kind: "entityLink", tab: "main" }),
  field({ key: "sourceLink", label: "Источник", kind: "text", tab: "main", maxLength: 200 }),
  field({ key: "reason", label: "Причина аннулирования", kind: "select", tab: "main", options: CANCELLATION_REASON_OPTIONS, visibleWhen: { field: "status", equals: [RFC_CANCELLED_STATUS] } }),
  field({ key: "paymentByRfc", label: "Оплата по RFC", kind: "checkbox", tab: "main" }),
  field({ key: "clientApproved", label: "Согласовано клиентом", kind: "checkbox", tab: "main" }),
  field({ key: "useForSite", label: "Использовать для сайта", kind: "checkbox", tab: "main" }),
  field({ key: "description", label: "Описание", kind: "textarea", tab: "main" }),
  field({ key: "releaseDescription", label: "Описание для релиза", kind: "textarea", tab: "main" }),
  field({ key: "clientDescription", label: "Описание для ЛУВР", kind: "textarea", tab: "main" }),
];

const RFC_COMMENT_FIELDS: readonly EditorFieldDefinition[] = [
  field({ key: "clientComment", label: "Комментарий клиента", kind: "textarea", tab: "comments" }),
  field({ key: "internalComment", label: "Внутренний комментарий", kind: "textarea", tab: "comments", internal: true }),
];

const RFC_EXECUTOR_FIELDS: readonly EditorFieldDefinition[] = [
  field({ key: "executors", label: "Ответственные", kind: "checklist", tab: "executors", checklistOptionsKey: "executors" }),
];

const RFC_ADDITIONAL_FIELDS: readonly EditorFieldDefinition[] = [
  field({ key: "contract", label: "Договор", kind: "entityLink", tab: "additional" }),
  field({ key: "organization", label: "Фирма", kind: "entityLink", tab: "additional" }),
  field({ key: "additionalAgreementNumber", label: "Номер доп. соглашения", kind: "text", tab: "additional", maxLength: 25 }),
  field({ key: "additionalAgreementDate", label: "Дата доп. соглашения", kind: "date", tab: "additional" }),
  field({ key: "deadlineDays", label: "Срок исполнения", kind: "number", tab: "additional", scale: 0 }),
  field({ key: "author", label: "Автор", kind: "computed", tab: "additional" }),
  field({ key: "luvrLink", label: "Лист учёта", kind: "computed", tab: "additional" }),
];

const RFC_TABS: readonly EditorTabDefinition[] = [
  { id: "main", label: "Основная", kind: "form" },
  { id: "works", label: "Перечень работ", kind: "table", tableKeys: ["workLines"] },
  { id: "tasks", label: "Задачи", kind: "table", tableKeys: ["tasks"] },
  { id: "executors", label: "Ответственные", kind: "form" },
  { id: "work", label: "Трудозатраты", kind: "work", tableKeys: ["work"] },
  { id: "comments", label: "Комментарии", kind: "comments" },
  { id: "files", label: "Файлы", kind: "files" },
  { id: "history", label: "Лог", kind: "history", readOnly: true },
  { id: "related", label: "Связанные документы", kind: "related" },
  { id: "additional", label: "Дополнительно", kind: "form" },
];

const RFC_CLIENT_TABS: readonly EditorTabDefinition[] = [
  { id: "main", label: "Основная", kind: "form" },
  { id: "tasks", label: "Задачи", kind: "table", tableKeys: ["tasks"] },
  { id: "comments", label: "Комментарии", kind: "comments" },
];

const RFC_CLIENT_FIELDS: readonly EditorFieldDefinition[] = [
  field({ key: "number", label: "Документ №", kind: "text", tab: "main", readOnlyByDump: true }),
  field({ key: "date", label: "Дата", kind: "date", tab: "main", readOnlyByDump: true }),
  field({ key: "status", label: "Статус", kind: "computed", tab: "main" }),
  field({ key: "name", label: "Наименование", kind: "text", tab: "main", readOnlyByDump: true }),
  field({ key: "description", label: "Описание", kind: "textarea", tab: "main", readOnlyByDump: true }),
  field({ key: "initiator", label: "Инициатор", kind: "computed", tab: "main" }),
  field({ key: "responsible", label: "Ответственный", kind: "computed", tab: "main" }),
  field({ key: "system", label: "Система", kind: "computed", tab: "main" }),
  field({ key: "requiredDate", label: "Требуемая дата", kind: "date", tab: "main", readOnlyByDump: true }),
  field({ key: "factMinutes", label: "Отработано минут", kind: "computed", tab: "main" }),
  field({ key: "luvrLink", label: "Лист учёта", kind: "computed", tab: "main" }),
  field({ key: "clientComment", label: "Комментарий клиента", kind: "textarea", tab: "comments" }),
];

const PROJECT_MAIN_FIELDS: readonly EditorFieldDefinition[] = [
  field({ key: "number", label: "Документ №", kind: "text", tab: "main", readOnlyByDump: true, dumpReason: "Номер присваивается при записи." }),
  field({ key: "date", label: "Дата", kind: "date", tab: "main", readOnlyByDump: true }),
  field({ key: "status", label: "Статус", kind: "select", tab: "main", options: PROJECT_STATUS_OPTIONS }),
  field({ key: "statusDate", label: "Дата статуса", kind: "date", tab: "main" }),
  field({ key: "name", label: "Наименование", kind: "text", tab: "main", maxLength: 150 }),
  field({ key: "description", label: "Описание", kind: "textarea", tab: "main" }),
  field({ key: "problem", label: "Проблема", kind: "entityLink", tab: "main" }),
  field({ key: "solvedProblem", label: "Решаемая проблема", kind: "entityLink", tab: "main" }),
  field({ key: "client", label: "Клиент", kind: "entityLink", tab: "main" }),
  field({ key: "initiator", label: "Инициатор", kind: "entityLink", tab: "main" }),
  field({ key: "organization", label: "Фирма", kind: "entityLink", tab: "main" }),
  field({ key: "responsible", label: "Менеджер", kind: "entityLink", tab: "main" }),
  field({ key: "nextContactDate", label: "Дата следующего контакта", kind: "date", tab: "main" }),
  field({ key: "initialRequiredDate", label: "Требуемая дата (начальная)", kind: "date", tab: "main", readOnlyByDump: true, dumpReason: "Заполняется один раз при создании проекта." }),
  field({ key: "financeApproved", label: "Одобрено финконтролем", kind: "checkbox", tab: "main" }),
  field({ key: "finController", label: "Финконтролер", kind: "entityLink", tab: "main" }),
  field({ key: "contract", label: "Договор", kind: "entityLink", tab: "main" }),
  field({ key: "internal", label: "Вид проекта (внутренний)", kind: "checkbox", tab: "main", internal: true }),
  field({ key: "budgetControl", label: "Контроль бюджета", kind: "checkbox", tab: "main" }),
  field({ key: "agreedHours", label: "Согласовано часов", kind: "decimal", tab: "main", scale: 2 }),
  field({ key: "prepaidHours", label: "Предоплачено часов", kind: "decimal", tab: "main", scale: 2 }),
  field({ key: "tasksHours", label: "Кол-во часов по задачам", kind: "computed", tab: "main" }),
  field({ key: "planMinutes", label: "Плановое", kind: "computed", tab: "main" }),
  field({ key: "factMinutes", label: "Фактическое", kind: "computed", tab: "main" }),
  field({ key: "spentMinutes", label: "Текущее", kind: "computed", tab: "main" }),
  field({ key: "closedMinutes", label: "Время закрытое", kind: "computed", tab: "main" }),
  field({ key: "author", label: "Автор", kind: "computed", tab: "main" }),
  field({ key: "comment", label: "Комментарий", kind: "textarea", tab: "comments", internal: true }),
];

const PROJECT_TABS: readonly EditorTabDefinition[] = [
  { id: "main", label: "Проект", kind: "form" },
  { id: "rfc", label: "RFC", kind: "table", tableKeys: ["rfc"] },
  { id: "tasks", label: "Задачи", kind: "table", tableKeys: ["tasks"] },
  { id: "team", label: "Ответственные", kind: "form" },
  { id: "systems", label: "Системы", kind: "form" },
  { id: "comments", label: "Коммент клиента", kind: "comments" },
  { id: "files", label: "Файлы", kind: "files" },
  { id: "history", label: "Лог", kind: "history", readOnly: true },
];

const PROJECT_CLIENT_TABS: readonly EditorTabDefinition[] = [
  { id: "main", label: "Проект", kind: "form" },
  { id: "comments", label: "Комментарии", kind: "comments" },
  { id: "rfc", label: "Подпроекты", kind: "table", tableKeys: ["rfc"] },
  { id: "tasks", label: "Задачи", kind: "table", tableKeys: ["tasks"] },
];

const PROJECT_CLIENT_FIELDS: readonly EditorFieldDefinition[] = [
  field({ key: "number", label: "Документ №", kind: "text", tab: "main", readOnlyByDump: true }),
  field({ key: "date", label: "Дата", kind: "date", tab: "main", readOnlyByDump: true }),
  field({ key: "status", label: "Статус", kind: "computed", tab: "main" }),
  field({ key: "name", label: "Наименование", kind: "text", tab: "main", readOnlyByDump: true }),
  field({ key: "responsible", label: "Менеджер", kind: "computed", tab: "main" }),
  field({ key: "initiator", label: "Инициатор", kind: "computed", tab: "main" }),
  field({ key: "description", label: "Описание", kind: "textarea", tab: "main", readOnlyByDump: true }),
  field({ key: "factMinutes", label: "Отработано минут", kind: "computed", tab: "main" }),
];

const PROJECT_TEAM_FIELDS: readonly EditorFieldDefinition[] = [
  field({ key: "executors", label: "Ответственные", kind: "checklist", tab: "team", checklistOptionsKey: "executors" }),
];

const PROJECT_SYSTEM_FIELDS: readonly EditorFieldDefinition[] = [
  field({ key: "systems", label: "Системы", kind: "checklist", tab: "systems", checklistOptionsKey: "systems" }),
];

const LUVR_MAIN_FIELDS: readonly EditorFieldDefinition[] = [
  field({ key: "number", label: "Номер", kind: "text", tab: "main", readOnlyByDump: true, dumpReason: "Номер присваивается при записи." }),
  field({ key: "date", label: "Дата", kind: "date", tab: "main", readOnlyByDump: true }),
  field({ key: "client", label: "Клиент", kind: "entityLink", tab: "main" }),
  field({ key: "period", label: "Период", kind: "text", tab: "main" }),
  field({ key: "responsible", label: "Ответственный", kind: "entityLink", tab: "main" }),
  field({ key: "unpaidMode", label: "Неоплачиваемые часы", kind: "select", tab: "main", options: LUVR_UNPAID_MODE_OPTIONS }),
  field({ key: "luvrType", label: "Тип листа учёта", kind: "select", tab: "main", options: LUVR_TYPE_OPTIONS }),
  field({ key: "status", label: "Статус", kind: "select", tab: "main", options: LUVR_STATUS_OPTIONS }),
  field({ key: "name", label: "Наименование", kind: "text", tab: "main" }),
  field({ key: "totalMinutes", label: "Общее время", kind: "computed", tab: "main" }),
  field({ key: "totalRfcMinutes", label: "Общее время RFC", kind: "computed", tab: "main" }),
  field({ key: "totalRfcUnpaidMinutes", label: "Время RFC (неоплачиваемое)", kind: "computed", tab: "main" }),
  field({ key: "totalProjectTaskMinutes", label: "Время задач", kind: "computed", tab: "main" }),
  field({ key: "totalProjectTaskUnpaidMinutes", label: "Время задач (неоплачиваемые)", kind: "computed", tab: "main" }),
  field({ key: "totalProjectTasksUnpaidMinutes", label: "Время задач по проектам (неоплачиваемые)", kind: "computed", tab: "main" }),
  field({ key: "earned", label: "Заработано", kind: "computed", tab: "main", internal: true }),
  field({ key: "billed", label: "Выставлено, руб", kind: "decimal", tab: "main", scale: 2, internal: true }),
  field({ key: "profitPercent", label: "Процент прибыли", kind: "computed", tab: "main", internal: true }),
  field({ key: "cloudCost", label: "Стоимость облака", kind: "decimal", tab: "main", scale: 2, internal: true }),
];

const LUVR_REFERENCE_FIELDS: readonly EditorFieldDefinition[] = [
  field({ key: "receiptOrder", label: "Приходный ордер", kind: "text", tab: "reference" }),
  field({ key: "invoiceAccount", label: "Счет", kind: "text", tab: "reference" }),
  field({ key: "approvalDate", label: "Дата согласования", kind: "date", tab: "reference" }),
  field({ key: "invoiceDate", label: "Дата выставления счета", kind: "date", tab: "reference" }),
  field({ key: "paymentDate", label: "Дата поступления ДС", kind: "date", tab: "reference" }),
];

const LUVR_TABS: readonly EditorTabDefinition[] = [
  { id: "main", label: "Основная", kind: "form" },
  { id: "reference", label: "Справка", kind: "form" },
  { id: "rfc", label: "RFC", kind: "table", tableKeys: ["rfc"] },
  { id: "projects", label: "Проекты", kind: "table", tableKeys: ["projects"] },
  { id: "work", label: "Работы", kind: "work", tableKeys: ["work"] },
  { id: "clouds", label: "Облака", kind: "table", tableKeys: ["clouds"] },
  { id: "nonBillableRfc", label: "RFC (неоплачиваемые)", kind: "table", tableKeys: ["nonBillableRfc"] },
  { id: "nonBillableWork", label: "Работы (неоплачиваемые)", kind: "table", tableKeys: ["nonBillableWork"] },
  { id: "nonBillableProjectTasks", label: "Задачи по RFC (неоплачиваемые)", kind: "table", tableKeys: ["nonBillableProjectTasks"] },
  { id: "nonBillableProjectWork", label: "Задачи по проектам (неоплачиваемые)", kind: "table", tableKeys: ["nonBillableProjectWork"] },
];

const WORKFORCE_MAIN_FIELDS: readonly EditorFieldDefinition[] = [
  field({ key: "description", label: "Наименование", kind: "text", tab: "main" }),
  field({ key: "code", label: "Код", kind: "text", tab: "main" }),
  field({ key: "lastName", label: "Фамилия", kind: "text", tab: "main" }),
  field({ key: "firstName", label: "Имя", kind: "text", tab: "main" }),
  field({ key: "middleName", label: "Отчество", kind: "text", tab: "main" }),
  field({ key: "birthDate", label: "Дата рождения", kind: "date", tab: "main" }),
  field({ key: "ibUser", label: "Пользователь ИБ", kind: "entityLink", tab: "main" }),
  field({ key: "position", label: "Должность", kind: "entityLink", tab: "main" }),
  field({ key: "hireDate", label: "Дата принятия на работу", kind: "date", tab: "main" }),
  field({ key: "trainee", label: "Стажер", kind: "checkbox", tab: "main" }),
  field({ key: "curator", label: "Куратор", kind: "entityLink", tab: "main" }),
  field({ key: "deputy", label: "Заместитель", kind: "entityLink", tab: "main" }),
  field({ key: "phone", label: "Телефон", kind: "text", tab: "main" }),
  field({ key: "email", label: "Почтовый ящик", kind: "text", tab: "main" }),
  field({ key: "telegram", label: "Телеграмм", kind: "text", tab: "main" }),
  field({ key: "skype", label: "Скайп", kind: "text", tab: "main" }),
  field({ key: "plannedDailyLoad", label: "Плановая загрузка в день", kind: "decimal", tab: "main", scale: 2 }),
  field({ key: "vacationApprover", label: "Согласующий отпуска", kind: "entityLink", tab: "main" }),
  field({ key: "noScheduleRequired", label: "Не требуется заполнять график", kind: "checkbox", tab: "main" }),
  field({ key: "dismissed", label: "Уволенный сотрудник", kind: "checkbox", tab: "main" }),
  field({ key: "partner", label: "Партнер", kind: "checkbox", tab: "main" }),
];

const WORKFORCE_NOTIFICATION_FIELDS: readonly EditorFieldDefinition[] = [
  field({ key: "notifyFrom", label: "Оповещать с", kind: "time", tab: "notifications" }),
  field({ key: "notifyTo", label: "Оповещать по", kind: "time", tab: "notifications" }),
  field({ key: "telegramBotLink", label: "Ссылка на подключение бота", kind: "computed", tab: "notifications" }),
  field({ key: "notifyCommentsEmail", label: "Оповещать о комментариях по Email", kind: "checkbox", tab: "notifications" }),
  field({ key: "notifyCommentsTelegram", label: "Оповещать о комментариях по Telegram", kind: "checkbox", tab: "notifications" }),
  field({ key: "notifyOwnComments", label: "Оповещать о своих комментариях", kind: "checkbox", tab: "notifications" }),
  field({ key: "sendThinClientLink", label: "Высылать ссылку для тонкого клиента", kind: "checkbox", tab: "notifications" }),
  field({ key: "notifyEventsTelegram", label: "Оповещать о мероприятиях по Telegram", kind: "checkbox", tab: "notifications" }),
  field({ key: "dailyNotifyTime", label: "Оповещать в", kind: "time", tab: "notifications" }),
];

const WORKFORCE_INTERFACE_FIELDS: readonly EditorFieldDefinition[] = [
  field({ key: "separateWindows", label: "Открывать формы", kind: "checkbox", tab: "interface" }),
  field({ key: "useTaxi", label: "Использовать интерфейс", kind: "checkbox", tab: "interface" }),
  field({ key: "defaultTaxiInterface", label: "Интерфейс по умолчанию", kind: "number", tab: "interface", scale: 0 }),
];

const WORKFORCE_TABS: readonly EditorTabDefinition[] = [
  { id: "main", label: "Основная", kind: "form" },
  { id: "workTime", label: "Рабочее время", kind: "work", tableKeys: ["workTime", "schedules"] },
  { id: "notifications", label: "Почтовые оповещения", kind: "form" },
  { id: "forbidden", label: "Запрещенные", kind: "table", tableKeys: ["forbidden"] },
  { id: "forbiddenRegister", label: "Запрещенные пересечения", kind: "table", tableKeys: ["forbiddenRegister"] },
  { id: "interface", label: "Настройки интерфейса", kind: "form" },
  { id: "partnership", label: "Партнерство", kind: "table", tableKeys: ["partnership"] },
  { id: "files", label: "Файлы", kind: "files" },
];

// ---------------------------------------------------------------------------
// Dynamic form schema
// ---------------------------------------------------------------------------

export interface DynamicFormSchema {
  readonly entityType: EditorEntityType;
  readonly mode: EditorMode;
  readonly tabs: readonly EditorTabDefinition[];
  readonly fields: Readonly<Record<string, EditorFieldDefinition>>;
  readonly fieldsByTab: Readonly<Record<string, readonly EditorFieldDefinition[]>>;
}

interface EntitySchemaDefinition {
  readonly internal: EditorTabSet;
  readonly client?: EditorTabSet | undefined;
}

function tabSet(tabs: readonly EditorTabDefinition[], fields: readonly EditorFieldDefinition[]): EditorTabSet {
  return Object.freeze({ tabs: Object.freeze(tabs), fields: Object.freeze(fields) });
}

const ENTITY_SCHEMAS: Readonly<Record<EditorEntityType, EntitySchemaDefinition>> = Object.freeze({
  task: {
    internal: tabSet(TASK_TABS, [
      ...TASK_MAIN_FIELDS,
      ...TASK_COMMENT_FIELDS,
      ...TASK_RELEASE_FIELDS,
      ...TASK_FINANCE_FIELDS,
      ...TASK_KEY_DATE_FIELDS,
    ]),
    client: tabSet(TASK_CLIENT_TABS, TASK_CLIENT_FIELDS),
  },
  rfc: {
    internal: tabSet(RFC_TABS, [
      ...RFC_MAIN_FIELDS,
      ...RFC_COMMENT_FIELDS,
      ...RFC_EXECUTOR_FIELDS,
      ...RFC_ADDITIONAL_FIELDS,
    ]),
    client: tabSet(RFC_CLIENT_TABS, RFC_CLIENT_FIELDS),
  },
  project: {
    internal: tabSet(PROJECT_TABS, [
      ...PROJECT_MAIN_FIELDS,
      ...PROJECT_TEAM_FIELDS,
      ...PROJECT_SYSTEM_FIELDS,
    ]),
    client: tabSet(PROJECT_CLIENT_TABS, PROJECT_CLIENT_FIELDS),
  },
  luvr: {
    internal: tabSet(LUVR_TABS, [...LUVR_MAIN_FIELDS, ...LUVR_REFERENCE_FIELDS]),
  },
  workforce: {
    internal: tabSet(WORKFORCE_TABS, [
      ...WORKFORCE_MAIN_FIELDS,
      ...WORKFORCE_NOTIFICATION_FIELDS,
      ...WORKFORCE_INTERFACE_FIELDS,
    ]),
  },
});

/** Build the dump-derived tab/field schema for one entity in one editor mode. */
export function buildEditorSchema(entityType: EditorEntityType, mode: EditorMode): DynamicFormSchema {
  const definition = ENTITY_SCHEMAS[entityType];
  const set = mode === "client" ? definition.client : definition.internal;
  if (!set) {
    return Object.freeze({
      entityType,
      mode,
      tabs: Object.freeze([]),
      fields: Object.freeze({}),
      fieldsByTab: Object.freeze({}),
    });
  }
  const fields: Record<string, EditorFieldDefinition> = {};
  const byTab: Record<string, EditorFieldDefinition[]> = {};
  for (const tab of set.tabs) byTab[tab.id] = [];
  for (const definitionField of set.fields) {
    if (mode === "client" && definitionField.internal === true) continue;
    fields[definitionField.key] = definitionField;
    (byTab[definitionField.tab] ??= []).push(definitionField);
  }
  return Object.freeze({
    entityType,
    mode,
    tabs: set.tabs,
    fields: Object.freeze(fields),
    fieldsByTab: Object.freeze(
      Object.fromEntries(Object.entries(byTab).map(([id, list]) => [id, Object.freeze(list)])),
    ),
  });
}

export function isEditorTabVisible(schema: DynamicFormSchema, tabId: EditorTabId): boolean {
  return schema.tabs.some((tab) => tab.id === tabId);
}

// ---------------------------------------------------------------------------
// Server-provided field policy
// ---------------------------------------------------------------------------

export interface EditorFieldPolicy {
  readonly visible: boolean;
  readonly required: boolean;
  readonly editable: boolean;
  readonly reason?: string | undefined;
}

export type EditorPolicyMap = Readonly<Record<string, EditorFieldPolicy>>;

export interface EditorResolvedField {
  readonly definition: EditorFieldDefinition;
  readonly policy: EditorFieldPolicy | undefined;
  readonly visible: boolean;
  readonly required: boolean;
  readonly editable: boolean;
  readonly reason: string | undefined;
}

export interface EditorStatusLock {
  readonly reason: string;
  readonly tabs?: readonly EditorTabId[] | undefined;
  readonly except?: readonly string[] | undefined;
}

export interface EditorStatusSource {
  readonly status: string | null;
  readonly posted: boolean;
}

/**
 * Client-side lock floor mirroring the dump's posted/closed form behaviour. It can only remove
 * editability; the server policy remains authoritative and can never be widened by this function.
 */
export function deriveStatusLock(entityType: EditorEntityType, record: EditorStatusSource): EditorStatusLock | undefined {
  if (entityType === "task" && record.status !== null && TASK_POSTED_STATUSES.includes(record.status)) {
    return { reason: "Задача проведена: запись запрещена до отмены проведения." };
  }
  if (entityType === "rfc" && record.status === RFC_CLOSED_STATUS) {
    return { reason: "RFC закрыт: доступна только смена статуса.", except: ["status"] };
  }
  if (entityType === "project" && (record.posted || record.status === PROJECT_CLOSED_STATUS)) {
    return { reason: "Проект проведён: запись запрещена до отмены проведения." };
  }
  if (entityType === "luvr" && record.posted) {
    return {
      reason: "Лист учёта проведён: табличные части и облака только для чтения.",
      tabs: ["rfc", "projects", "work", "clouds", "nonBillableRfc", "nonBillableWork", "nonBillableProjectTasks", "nonBillableProjectWork"],
    };
  }
  return undefined;
}

function isValueEmpty(value: EditorFieldValue | undefined): boolean {
  return value === undefined || value === null || value === "" || (Array.isArray(value) && value.length === 0);
}

function satisfiesVisibility(definition: EditorFieldDefinition, values: EditorValues): boolean {
  if (!definition.visibleWhen) return true;
  const current = values[definition.visibleWhen.field];
  return typeof current === "string" && definition.visibleWhen.equals.includes(current);
}

/** Resolve one field: policy drives visibility/required/editability; the status lock can only narrow. */
export function resolveEditorField(
  definition: EditorFieldDefinition,
  policyMap: EditorPolicyMap,
  values: EditorValues,
  statusLock: EditorStatusLock | undefined,
): EditorResolvedField {
  const policy = policyMap[definition.key];
  const policyVisible = policy?.visible === true;
  const visible = policyVisible && satisfiesVisibility(definition, values);
  if (!visible) {
    return { definition, policy, visible: false, required: false, editable: false, reason: undefined };
  }
  const required = policy?.required === true;
  const lockedByStatus =
    statusLock !== undefined &&
    (statusLock.except?.includes(definition.key) !== true) &&
    (statusLock.tabs === undefined || statusLock.tabs.includes(definition.tab));
  const editable = policy?.editable === true && definition.readOnlyByDump !== true && !lockedByStatus;
  let reason: string | undefined;
  if (!editable) {
    if (lockedByStatus && statusLock !== undefined) reason = statusLock.reason;
    else if (policy?.reason !== undefined && policy.reason !== "") reason = policy.reason;
    else if (definition.readOnlyByDump === true) reason = definition.dumpReason ?? "Поле только для чтения в форме 1С.";
    else reason = "Изменение поля запрещено политикой сервера.";
  }
  return { definition, policy, visible: true, required, editable, reason };
}

export function resolveTabFields(
  schema: DynamicFormSchema,
  tabId: EditorTabId,
  policyMap: EditorPolicyMap,
  values: EditorValues,
  statusLock: EditorStatusLock | undefined,
): readonly EditorResolvedField[] {
  const definitions = schema.fieldsByTab[tabId] ?? [];
  return definitions.map((definition) => resolveEditorField(definition, policyMap, values, statusLock));
}

// ---------------------------------------------------------------------------
// Client projection
// ---------------------------------------------------------------------------

/**
 * Keys that must never reach a client editor. The server already redacts them (M-003 invariant 4);
 * this list is the browser's defence-in-depth floor and the DOM assertion source in the test suite.
 */
export const CLIENT_FORBIDDEN_FIELD_KEYS: readonly string[] = Object.freeze([
  "payrollSheet",
  "luvrSheet",
  "billingDate",
  "internal",
  "internalComment",
  "finalCommentInternal",
  "earned",
  "billed",
  "profitPercent",
  "cloudCost",
  "rate",
  "clientHourRate",
  "employeeRate",
  "partnerRate",
  "managerPercent",
  "salary",
  "tax",
]);

const FORBIDDEN_CLIENT_TOKENS: readonly string[] = Object.freeze([
  "payroll",
  "расчетн",
  "расчётн",
  "ставк",
  "зарплат",
  "оклад",
  "процентприбыли",
  "стоимостьоблака",
  "заработано",
  "выставлено",
  "rate",
  "salary",
  "tax",
  "internalcomment",
  "внутреннийкомментарий",
  "итоговыйкомментарийвнутренний",
]);

function normalizeKey(key: string): string {
  return key.replace(/[^\p{L}\p{N}]/gu, "").toLowerCase();
}

/** True when a payload key is forbidden to client editors, by name or by dump-derived word. */
export function isForbiddenClientKey(key: string): boolean {
  if (CLIENT_FORBIDDEN_FIELD_KEYS.includes(key)) return true;
  const normalized = normalizeKey(key);
  return FORBIDDEN_CLIENT_TOKENS.some((token) => normalized.includes(normalizeKey(token)));
}

export function isClientVisibleComment(comment: EditorCommentRecord): boolean {
  return comment.visibility === "client";
}

function pickAllowedValues(
  values: EditorValues,
  allowedKeys: ReadonlySet<string>,
): Record<string, EditorFieldValue> {
  const projected: Record<string, EditorFieldValue> = {};
  for (const [key, value] of Object.entries(values)) {
    if (!allowedKeys.has(key) || isForbiddenClientKey(key)) continue;
    projected[key] = value;
  }
  return projected;
}

/**
 * Defence-in-depth client projection. The API returns an already redacted payload (M-003 invariant 4);
 * this function drops anything outside the client schema and every forbidden payroll/rate/internal key,
 * and truncates panels the client form does not define.
 */
export function projectClientRecord(record: EditorRecord): EditorRecord {
  const schema = buildEditorSchema(record.entityType, "client");
  const allowedKeys = new Set(Object.keys(schema.fields));
  const policy: Record<string, EditorFieldPolicy> = {};
  for (const [key, value] of Object.entries(record.policy)) {
    if (allowedKeys.has(key) && !isForbiddenClientKey(key)) policy[key] = value;
  }
  const linkOptions: Record<string, readonly EditorLinkOption[]> = {};
  for (const [key, value] of Object.entries(record.linkOptions)) {
    if (allowedKeys.has(key) && !isForbiddenClientKey(key)) linkOptions[key] = value;
  }
  const tables: Record<string, EditorTable> = {};
  for (const tab of schema.tabs) {
    if (tab.kind !== "table") continue;
    for (const key of tab.tableKeys ?? []) {
      const table = record.tables[key];
      if (table) tables[key] = table;
    }
  }
  const hasTab = (kind: EditorTabDefinition["kind"]) => schema.tabs.some((tab) => tab.kind === kind);
  return Object.freeze({
    ...record,
    mode: "client",
    fields: Object.freeze(pickAllowedValues(record.fields, allowedKeys)),
    policy: Object.freeze(policy),
    linkOptions: Object.freeze(linkOptions),
    comments: Object.freeze(record.comments.filter(isClientVisibleComment)),
    files: hasTab("files") ? record.files : Object.freeze([]),
    history: hasTab("history") ? record.history : Object.freeze([]),
    related: hasTab("related") ? record.related : Object.freeze([]),
    work: hasTab("work") ? record.work : Object.freeze([]),
    release: hasTab("release") ? record.release : null,
    tables: Object.freeze(tables),
  });
}

/** Collect the values a save command may send: visible and editable fields only. */
export function collectSaveValues(
  schema: DynamicFormSchema,
  policyMap: EditorPolicyMap,
  values: EditorValues,
  statusLock: EditorStatusLock | undefined,
): Readonly<Record<string, EditorFieldValue>> {
  const projected: Record<string, EditorFieldValue> = {};
  for (const definition of Object.values(schema.fields)) {
    const resolved = resolveEditorField(definition, policyMap, values, statusLock);
    if (!resolved.visible || !resolved.editable) continue;
    projected[definition.key] = values[definition.key] ?? null;
  }
  return Object.freeze(projected);
}

// ---------------------------------------------------------------------------
// Draft validation and formatting
// ---------------------------------------------------------------------------

export interface EditorFieldError {
  readonly field: string;
  readonly message: string;
}

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const TIME_PATTERN = /^\d{2}:\d{2}(:\d{2})?$/;
const DATETIME_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/;

export function decimalScaleOf(value: string): number {
  const separator = value.indexOf(".");
  return separator < 0 ? 0 : value.length - separator - 1;
}

/** Validate the draft against the resolved policy. Requiredness and scale are policy/dump driven. */
export function validateEditorDraft(
  schema: DynamicFormSchema,
  policyMap: EditorPolicyMap,
  values: EditorValues,
  statusLock: EditorStatusLock | undefined,
): readonly EditorFieldError[] {
  const errors: EditorFieldError[] = [];
  for (const definition of Object.values(schema.fields)) {
    const resolved = resolveEditorField(definition, policyMap, values, statusLock);
    if (!resolved.visible || !resolved.editable) continue;
    const value = values[definition.key];
    if (resolved.required && isValueEmpty(value)) {
      errors.push({ field: definition.key, message: `Заполните поле «${definition.label}».` });
      continue;
    }
    if (typeof value !== "string" || value === "") continue;
    if (definition.maxLength !== undefined && value.length > definition.maxLength) {
      errors.push({ field: definition.key, message: `Не более ${definition.maxLength} символов.` });
      continue;
    }
    if (definition.kind === "decimal" || definition.kind === "number") {
      if (!/^-?\d+(\.\d+)?$/.test(value)) {
        errors.push({ field: definition.key, message: "Введите число." });
        continue;
      }
      const scale = definition.scale ?? 0;
      if (decimalScaleOf(value.replace(/^-/, "")) > scale) {
        errors.push({ field: definition.key, message: `Не более ${scale} знаков после запятой.` });
      }
      continue;
    }
    if (definition.kind === "date" && !DATE_PATTERN.test(value)) {
      errors.push({ field: definition.key, message: "Введите дату в формате ГГГГ-ММ-ДД." });
      continue;
    }
    if (definition.kind === "time" && !TIME_PATTERN.test(value)) {
      errors.push({ field: definition.key, message: "Введите время в формате ЧЧ:ММ." });
      continue;
    }
    if (definition.kind === "datetime" && !DATETIME_PATTERN.test(value)) {
      errors.push({ field: definition.key, message: "Введите дату и время." });
    }
  }
  return errors;
}

/** Render a decimal value with a fixed scale and Russian grouping separators (computed cells). */
export function formatDecimal(value: string | number | null | undefined, scale = 2): string {
  if (value === null || value === undefined || value === "") return "—";
  const numeric = typeof value === "number" ? value : Number(value.replace(",", "."));
  if (!Number.isFinite(numeric)) return String(value);
  return new Intl.NumberFormat("ru-RU", {
    minimumFractionDigits: scale,
    maximumFractionDigits: scale,
  }).format(numeric);
}

export function formatMinutes(value: string | number | null | undefined): string {
  if (value === null || value === undefined || value === "") return "—";
  const numeric = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(numeric)) return String(value);
  return `${new Intl.NumberFormat("ru-RU").format(numeric)} мин`;
}

/** Dates are shown as the dump does: dd.MM.yyyy; a raw ISO value is also accepted. */
export function formatDate(value: string | null | undefined): string {
  if (value === null || value === undefined || value === "") return "—";
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  if (!match) return value;
  return `${match[3]}.${match[2]}.${match[1]}`;
}

export function formatFieldValue(resolved: EditorResolvedField, value: EditorFieldValue | undefined): string {
  if (value === null || value === undefined) return "—";
  if (typeof value === "boolean") return value ? "Да" : "Нет";
  if (typeof value !== "string") return value.length === 0 ? "—" : value.join(", ");
  if (value === "") return "—";
  if (resolved.definition.kind === "decimal") return formatDecimal(value, resolved.definition.scale ?? 2);
  if (resolved.definition.kind === "number") return formatDecimal(value, resolved.definition.scale ?? 0);
  if (resolved.definition.kind === "date" || resolved.definition.kind === "datetime") return formatDate(value);
  const option = resolved.definition.options?.find((candidate) => candidate.value === value);
  return option?.label ?? value;
}

// ---------------------------------------------------------------------------
// Audit markers (fixed marker/outcome pairs only; never payloads or personal data)
// ---------------------------------------------------------------------------

export const EDITOR_AUDIT_MARKERS = Object.freeze({
  renderPolicy: "[EntityEditors][DynamicFormSchema][BLOCK_RENDER_POLICY]",
  renderDocument: "[EntityEditors][PrintDocumentView][BLOCK_RENDER_DOCUMENT]",
  save: "[EntityEditors][EntityEditorShell][BLOCK_SAVE]",
} as const);

export type EditorAuditMarker = (typeof EDITOR_AUDIT_MARKERS)[keyof typeof EDITOR_AUDIT_MARKERS];
export type EditorAuditOutcome = "rendered" | "requested" | "committed" | "rejected" | "conflict";

export interface EditorAuditEvent {
  readonly marker: EditorAuditMarker;
  readonly outcome: EditorAuditOutcome;
}
// END_CONTRACT: Editor domain model
