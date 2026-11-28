// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Build the deterministic reference, directory, delivery and problem slices of the demo dataset.
// SCOPE: Tenants, identity, departments, positions, employees/rates, clients/contacts, infrastructure, contracts,
//        projects/teams, RFCs, tasks (all twelve canonical statuses, lifecycle dates, billing-date rules) and problems.
//        Pure: no clock, no database, no logging.
// DEPENDS: @sup/domain/tasks, @sup/domain/identity, @sup/domain/billing, @sup/domain/payroll constants; seed/random.
// LINKS: docs/modules/M-064.xml; docs/verification/V-M-064.xml
// END_MODULE_CONTRACT

// START_MODULE_MAP
// createSeedBuilder -> ordered table plan, deterministic ids and cross-aggregate references
// seedIdentity/seedDirectories/seedInfrastructure/seedContracts/seedProjects/seedRfcs/seedTasks/seedProblems
// TASK_STATUS_DISTRIBUTION -> approved LARGE status mix covering all twelve canonical task statuses
// taskStage/billingAtForStatus -> M-022 lifecycle and billing-date rules used by the generator
// END_MODULE_MAP

import { CLIENT_IDENTITY_ROLES, INTERNAL_IDENTITY_ROLES } from "@sup/domain/identity";
import type { TaskStatus } from "@sup/domain/tasks";
import {
  TASK_STATUS_CANCELLED,
  TASK_STATUS_CLOSED,
  TASK_STATUS_DONE,
  TASK_STATUS_DRAFT,
  TASK_STATUS_IN_WORK,
  TASK_STATUS_NAMES,
  TASK_STATUS_PLACEMENT,
} from "@sup/domain/tasks";
import {
  DemoSeedError,
  type SeedCell,
  type SeedProfile,
  type SeedRow,
  type SeedTablePlan,
} from "./contract";
import {
  addDays,
  addMonths,
  centsToMoney,
  createSeedStream,
  deriveUuid,
  instantAt,
  monthKeys,
  padNumber,
} from "./random";

const TASK_STATUS_COUNTS: Record<TaskStatus, number> = {
  "Черновик": 20,
  "ПостановкаЗадачи": 45,
  "ТребуютсяУточнения": 25,
  "ВРаботе": 90,
  "Тестирование": 60,
  "Выполняется": 80,
  "Проверена": 55,
  "УКлиента": 55,
  "ОдобреннаНаТесте": 45,
  "Сделано": 110,
  "Закрыто": 120,
  "Аннулирована": 15,
};

export const TASK_STATUS_DISTRIBUTION: Readonly<Record<TaskStatus, number>> = Object.freeze(TASK_STATUS_COUNTS);

const TASK_STAGE_INDEX: Record<TaskStatus, number> = {
  "Черновик": 0,
  "ПостановкаЗадачи": 1,
  "ТребуютсяУточнения": 2,
  "ВРаботе": 3,
  "Тестирование": 4,
  "Выполняется": 5,
  "Проверена": 6,
  "УКлиента": 7,
  "ОдобреннаНаТесте": 8,
  "Сделано": 9,
  "Закрыто": 10,
  "Аннулирована": 11,
};

const TASK_STAGES: Readonly<Record<TaskStatus, number>> = Object.freeze(TASK_STAGE_INDEX);

export interface EmployeeRef {
  readonly id: string;
  readonly index: number;
  readonly userId: string;
  readonly login: string;
  readonly role: string;
  readonly departmentId: string;
  readonly positionId: string;
  readonly monthlyRate: string;
  readonly hourlyRate: string;
  readonly active: boolean;
  readonly hireDate: string;
  readonly dismissedDate: string | null;
  readonly firstName: string;
  readonly lastName: string;
  readonly middleName: string;
}

export interface ClientRef {
  readonly id: string;
  readonly index: number;
  readonly name: string;
  readonly contractId: string;
  readonly organizationId: string;
  readonly systemId: string;
  readonly contactIds: readonly string[];
  readonly clientEmployeeIds: readonly string[];
  readonly userIds: readonly string[];
}

export interface SystemRef {
  readonly id: string;
  readonly index: number;
  readonly clientIndex: number;
  readonly clientId: string;
}

export interface DatabaseRef {
  readonly id: string;
  readonly index: number;
  readonly systemIndex: number;
  readonly clientId: string;
}

export interface ProjectRef {
  readonly id: string;
  readonly index: number;
  readonly clientIndex: number;
  readonly clientId: string;
  readonly systemId: string;
  readonly contractId: string;
  readonly responsibleId: string;
  readonly executorIds: readonly string[];
  readonly signDate: string;
}

export interface RfcRef {
  readonly id: string;
  readonly index: number;
  readonly projectIndex: number;
  readonly projectId: string;
  readonly clientIndex: number;
  readonly clientId: string;
  readonly systemId: string;
  readonly status: string;
  readonly paymentByRfc: boolean;
  readonly agreedHours: string;
  readonly responsibleId: string;
  readonly date: string;
}

export interface TaskRef {
  readonly id: string;
  readonly index: number;
  readonly number: string;
  readonly rfcIndex: number;
  readonly projectIndex: number;
  readonly clientIndex: number;
  readonly clientId: string;
  readonly systemId: string;
  readonly status: TaskStatus;
  readonly name: string;
  readonly authorId: string;
  readonly responsibleId: string;
  readonly executorId: string;
  readonly date: string;
  readonly minutes: number;
}

export interface ReleaseRef {
  readonly id: string;
  readonly index: number;
  readonly clientIndex: number;
  readonly clientId: string;
  readonly systemId: string;
  readonly status: string;
}

export const LAST_NAMES = Object.freeze([
  "Александров", "Борисова", "Ветров", "Гаврилова", "Демьянов", "Ерёмина",
  "Жукова", "Зимин", "Ильина", "Кузнецов", "Лапина", "Морозов",
  "Никитина", "Орлов", "Петрова", "Романов", "Соколова", "Тихонов",
  "Ульянова", "Филиппов",
] as const);

export const FIRST_NAMES = Object.freeze([
  "Алексей", "Мария", "Денис", "Ольга", "Игорь", "Елена", "Павел", "Анна",
  "Сергей", "Ирина", "Артём", "Наталья", "Виктор", "Татьяна", "Роман", "Юлия",
  "Максим", "Светлана", "Андрей", "Ксения",
] as const);

const MIDDLE_NAMES = Object.freeze([
  "Александрович", "Петровна", "Сергеевич", "Ивановна", "Николаевич", "Андреевна",
  "Викторович", "Дмитриевна", "Олегович", "Сергеевна",
] as const);

const DEPARTMENTS = Object.freeze([
  { code: "DEV", name: "Разработка", kind: "department" },
  { code: "ANA", name: "Аналитика", kind: "department" },
  { code: "ADM", name: "Администрирование", kind: "department" },
  { code: "QA", name: "Тестирование", kind: "department" },
  { code: "FIN", name: "Финансы", kind: "department" },
  { code: "MGT", name: "Управление", kind: "department" },
] as const);

const POSITIONS = Object.freeze([
  { code: "DIR", name: "Директор", grade: "A" },
  { code: "PM", name: "Руководитель проектов", grade: "A" },
  { code: "DEV-LEAD", name: "Ведущий разработчик", grade: "B" },
  { code: "DEV", name: "Разработчик", grade: "C" },
  { code: "ANA", name: "Аналитик", grade: "B" },
  { code: "ADM", name: "Системный администратор", grade: "B" },
  { code: "QA", name: "Тестировщик", grade: "C" },
  { code: "ACC", name: "Бухгалтер", grade: "B" },
] as const);

const COMPANY_FORMS = Object.freeze(["ООО", "АО", "ООО «Демо»"] as const);
const CLIENT_TOPICS = Object.freeze([
  "Внедрение учётной системы", "Сопровождение инфраструктуры", "Разработка отчётности",
  "Миграция данных", "Интеграция с внешним сервисом", "Оптимизация производительности",
  "Автоматизация документооборота", "Обновление релиза платформы",
] as const);
const WORK_TYPE_REFS = Object.freeze(["Разработка", "Консультирование", "Тестирование", "Администрирование"] as const);
const TASK_TYPES = Object.freeze([
  "Разработка", "Баг", "Администрирование", "Консультация", "Аналитика",
  "СистемноеАдминистрирование", "Встреча", "Интервью", "Другое",
] as const);
const TASK_PRIORITIES = Object.freeze(["Высокий", "Нормальный", "Низкий", "Отложено"] as const);
const CONSULTATION_TYPES = Object.freeze(["Звонок", "Письмо", "Мессенджер"] as const);
const CANCELLATION_REASONS = Object.freeze([
  "ОшибкаПроекта", "ОтказКлиента", "Дубль", "ТехническиНевозможно", "МоральноУстарела", "НайденаАльтернатива",
] as const);

const PROJECT_STATUS_DISTRIBUTION = Object.freeze([
  "ВРаботе", "ВРаботе", "ВРаботе", "ВРаботе", "ВРаботе", "ВРаботе", "ВРаботе", "ВРаботе",
  "ВРаботе", "ВРаботе", "ВРаботе", "ВРаботе",
  "Сдан", "Сдан", "Сдан", "Сдан", "Сдан", "Сдан", "Сдан", "Сдан",
  "Закрыт", "Закрыт", "Закрыт", "Закрыт", "Закрыт", "Закрыт", "Закрыт", "Закрыт",
  "Новый", "Новый", "Новый", "Новый",
  "Презентация", "Презентация", "Презентация",
  "ЖдемОплату", "ЖдемОплату", "ЖдемОплату",
  "Расторгнут", "Расторгнут",
] as const);

const RFC_STATUS_DISTRIBUTION = Object.freeze([
  "ВРаботе", "ВРаботе", "ВРаботе", "ВРаботе", "ВРаботе", "ВРаботе", "ВРаботе", "ВРаботе",
  "ВРаботе", "ВРаботе", "ВРаботе", "ВРаботе", "ВРаботе", "ВРаботе", "ВРаботе", "ВРаботе",
  "ВРаботе", "ВРаботе", "ВРаботе", "ВРаботе", "ВРаботе", "ВРаботе", "ВРаботе", "ВРаботе",
  "Сделан", "Сделан", "Сделан", "Сделан", "Сделан", "Сделан", "Сделан", "Сделан",
  "Сделан", "Сделан", "Сделан", "Сделан", "Сделан", "Сделан", "Сделан", "Сделан", "Сделан", "Сделан",
  "Закрыт", "Закрыт", "Закрыт", "Закрыт", "Закрыт", "Закрыт", "Закрыт", "Закрыт",
  "Закрыт", "Закрыт", "Закрыт", "Закрыт", "Закрыт", "Закрыт", "Закрыт", "Закрыт", "Закрыт", "Закрыт",
  "ВПостановке", "ВПостановке", "ВПостановке", "ВПостановке", "ВПостановке", "ВПостановке",
  "ВПостановке", "ВПостановке", "ВПостановке", "ВПостановке", "ВПостановке", "ВПостановке",
  "ВПостановке", "ВПостановке",
  "НаСогласованииМС", "НаСогласованииМС", "НаСогласованииМС", "НаСогласованииМС",
  "НаСогласованииМС", "НаСогласованииМС", "НаСогласованииМС", "НаСогласованииМС",
  "НаСогласованииМС", "НаСогласованииМС",
  "НаОценке", "НаОценке", "НаОценке", "НаОценке", "НаОценке", "НаОценке", "НаОценке", "НаОценке",
  "НаОценке", "НаОценке",
  "СогласованиеБюджета", "СогласованиеБюджета", "СогласованиеБюджета", "СогласованиеБюджета",
  "СогласованиеБюджета", "СогласованиеБюджета", "СогласованиеБюджета", "СогласованиеБюджета",
  "ОжидаетРелиз", "ОжидаетРелиз", "ОжидаетРелиз", "ОжидаетРелиз", "ОжидаетРелиз", "ОжидаетРелиз",
  "ОжидаетРелиз", "ОжидаетРелиз",
  "Отложен", "Отложен", "Отложен", "Отложен", "Отложен", "Отложен",
  "Аннулирован", "Аннулирован", "Аннулирован", "Аннулирован",
] as const);


const PROBLEM_STATUSES = Object.freeze([
  "Формализация", "Формализация", "Формализация", "Формализация", "Формализация",
  "Формализация", "Формализация", "Формализация",
  "ОжиданиеРешения", "ОжиданиеРешения", "ОжиданиеРешения", "ОжиданиеРешения",
  "ОжиданиеРешения", "ОжиданиеРешения", "ОжиданиеРешения",
  "Устраняется", "Устраняется", "Устраняется", "Устраняется", "Устраняется",
  "Устраняется", "Устраняется", "Устраняется", "Устраняется", "Устраняется",
  "Решена", "Решена", "Решена", "Решена", "Решена",
] as const);

const PROBLEM_CLASSES = Object.freeze([
  "Производительность", "Интеграция", "Данные", "Доступ",
  "Отчётность", "Платформа", "Сеть", "Интерфейс",
] as const);

export function rowsFor(
  columns: readonly string[],
  values: readonly Readonly<Record<string, SeedCell | undefined>>[],
): readonly SeedRow[] {
  return Object.freeze(
    values.map((value) => {
      const row: Record<string, SeedCell> = {};
      for (const column of columns) {
        row[column] = value[column] ?? null;
      }
      return Object.freeze(row);
    }),
  );
}

export function taskStage(status: TaskStatus): number {
  return TASK_STAGES[status];
}

/** M-022 status-change side effects: billingDate exists only for Сделано/Закрыто and is null elsewhere. */
export function billingAtForStatus(status: TaskStatus, stageTimestamps: readonly string[]): string | null {
  if (status === TASK_STATUS_DONE) {
    return stageTimestamps[9] ?? null;
  }
  if (status === TASK_STATUS_CLOSED) {
    return stageTimestamps[10] ?? null;
  }
  return null;
}

export interface SeedBuilder {
  readonly seedKey: string;
  readonly profile: SeedProfile;
  readonly profileName: string;
  readonly generatedAt: string;
  readonly windowStart: string;
  readonly windowEnd: string;
  readonly months: readonly string[];
  readonly timesheetMonths: readonly string[];
  readonly mainTenantId: string;
  readonly isolationTenantId: string;
  readonly tables: SeedTablePlan[];
  readonly employees: EmployeeRef[];
  readonly clients: ClientRef[];
  readonly systems: SystemRef[];
  readonly databases: DatabaseRef[];
  readonly contracts: { readonly id: string; readonly clientIndex: number; readonly rate: string }[];
  readonly projects: ProjectRef[];
  readonly rfcs: RfcRef[];
  readonly tasks: TaskRef[];
  readonly releases: ReleaseRef[];
  readonly problemClasses: readonly string[];
  readonly approvedLeaveDays: Map<string, Set<string>>;
  readonly approvedLeaveRequests: { employeeId: string; start: string; end: string }[];
  addTable(table: string, columns: readonly string[], jsonColumns: readonly string[], rows: readonly SeedRow[]): void;
  uuid(entity: string, key: string | number): string;
  stream(entity: string): ReturnType<typeof createSeedStream>;
  rowCount(table: string): number;
}

export function createSeedBuilder(
  seedKey: string,
  profile: SeedProfile,
  generatedAt: string,
): SeedBuilder {
  const windowStart = addMonths(generatedAt.slice(0, 10), -profile.historyMonths);
  const months = monthKeys(windowStart.slice(0, 7), profile.historyMonths);
  const timesheetMonths = months.slice(months.length - profile.timesheetMonths);
  const mainTenantId = deriveUuid(seedKey, profile.name, "tenants", "sup-stand");
  const isolationTenantId = deriveUuid(seedKey, profile.name, "tenants", "sup-stand-isolation");

  const builder: SeedBuilder = {
    seedKey,
    profile,
    profileName: profile.name,
    generatedAt,
    windowStart,
    windowEnd: generatedAt.slice(0, 10),
    months,
    timesheetMonths,
    mainTenantId,
    isolationTenantId,
    tables: [],
    employees: [],
    clients: [],
    systems: [],
    databases: [],
    contracts: [],
    projects: [],
    rfcs: [],
    tasks: [],
    releases: [],
    problemClasses: PROBLEM_CLASSES,
    approvedLeaveDays: new Map<string, Set<string>>(),
    approvedLeaveRequests: [],
    addTable: (table, columns, jsonColumns, rows) => {
      const existing = builder.tables.find((entry) => entry.table === table);
      if (existing !== undefined) {
        if (existing.columns.join("|") !== columns.join("|")) {
          throw new DemoSeedError(
            "DEMOSEED_INVALID_INPUT",
            "A seed table was declared twice with different columns.",
            table,
          );
        }
        const position = builder.tables.indexOf(existing);
        builder.tables[position] = Object.freeze({
          ...existing,
          rows: Object.freeze([...existing.rows, ...rows]),
        });
        return;
      }
      builder.tables.push(
        Object.freeze({
          table,
          columns: Object.freeze([...columns]),
          jsonColumns: Object.freeze([...jsonColumns]),
          conflictTarget: Object.freeze(["id"]),
          rows,
        }),
      );
    },
    uuid: (entity, key) => deriveUuid(seedKey, profile.name, entity, key),
    stream: (entity) => createSeedStream(seedKey, profile.name, entity),
    rowCount: (table) => builder.tables.find((entry) => entry.table === table)?.rows.length ?? 0,
  };
  return builder;
}

function createdAt(_builder: SeedBuilder, date: string, hourUtc = 9): { created_at: string; updated_at: string } {
  const stamp = instantAt(date, hourUtc, 30);
  return { created_at: stamp, updated_at: stamp };
}

// ---------------------------------------------------------------------------
// Identity and directories
// ---------------------------------------------------------------------------

export function seedIdentity(builder: SeedBuilder): void {
  const { profile } = builder;
  const tenant = builder.mainTenantId;

  builder.addTable(
    "tenants",
    ["id", "tenant_id", "created_at", "updated_at", "slug", "name", "status", "business_timezone", "settings"],
    ["settings"],
    rowsFor(
      ["id", "tenant_id", "created_at", "updated_at", "slug", "name", "status", "business_timezone", "settings"],
      [
        {
          id: tenant,
          tenant_id: tenant,
          ...createdAt(builder, "2024-01-01"),
          slug: "sup-stand",
          name: "СУП — демонстрационный стенд",
          status: "active",
          business_timezone: "Europe/Moscow",
          settings: { demo: true, seedKey: builder.seedKey, profile: builder.profileName, locale: "ru-RU" },
        },
      ],
    ),
  );

  const departmentIds = DEPARTMENTS.map((department) => builder.uuid("departments", department.code));
  builder.addTable(
    "departments",
    ["id", "tenant_id", "created_at", "updated_at", "parent_id", "code", "name", "kind", "is_active"],
    [],
    rowsFor(
      ["id", "tenant_id", "created_at", "updated_at", "parent_id", "code", "name", "kind", "is_active"],
      DEPARTMENTS.map((department, index) => ({
        id: departmentIds[index],
        tenant_id: tenant,
        ...createdAt(builder, "2024-01-01"),
        parent_id: null,
        code: department.code,
        name: department.name,
        kind: department.kind,
        is_active: true,
      })),
    ),
  );

  const positionIds = POSITIONS.map((position) => builder.uuid("positions", position.code));
  builder.addTable(
    "positions",
    ["id", "tenant_id", "created_at", "updated_at", "code", "name", "department_id", "grade", "is_active"],
    [],
    rowsFor(
      ["id", "tenant_id", "created_at", "updated_at", "code", "name", "department_id", "grade", "is_active"],
      POSITIONS.slice(0, profile.positions).map((position, index) => ({
        id: positionIds[index],
        tenant_id: tenant,
        ...createdAt(builder, "2024-01-01"),
        code: position.code,
        name: position.name,
        department_id: departmentIds[index % departmentIds.length] ?? null,
        grade: position.grade,
        is_active: true,
      })),
    ),
  );

  const roleCodes = [...INTERNAL_IDENTITY_ROLES, ...CLIENT_IDENTITY_ROLES];
  const roleIds = new Map<string, string>();
  builder.addTable(
    "identity_roles",
    ["id", "tenant_id", "created_at", "updated_at", "code", "name", "kind", "is_system"],
    [],
    rowsFor(
      ["id", "tenant_id", "created_at", "updated_at", "code", "name", "kind", "is_system"],
      roleCodes.map((code) => {
        const id = builder.uuid("identity_roles", code);
        roleIds.set(code, id);
        const clientRole = (CLIENT_IDENTITY_ROLES as readonly string[]).includes(code);
        return {
          id,
          tenant_id: tenant,
          ...createdAt(builder, "2024-01-01"),
          code,
          name: code.replace(/_/gu, " "),
          kind: clientRole ? "client" : "internal",
          is_system: true,
        };
      }),
    ),
  );

  for (let index = 0; index < profile.employees; index += 1) {
    const stream = builder.stream("employees");
    const login = `demo.emp${padNumber(index + 1, 2)}`;
    const role = (INTERNAL_IDENTITY_ROLES as readonly string[])[index % INTERNAL_IDENTITY_ROLES.length] ?? "executor";
    const dismissed = index >= profile.employees - 2;
    builder.employees.push(
      Object.freeze({
        id: builder.uuid("employees", index),
        index,
        userId: builder.uuid("identity_users", login),
        login,
        role,
        departmentId: departmentIds[index % departmentIds.length] ?? "",
        positionId: positionIds[index % positionIds.length] ?? "",
        monthlyRate: centsToMoney(BigInt(90_000 + index * 5_000) * 100n),
        hourlyRate: centsToMoney((BigInt(90_000 + index * 5_000) * 100n) / 160n),
        active: !dismissed,
        hireDate: addDays("2018-01-15", index * 37),
        dismissedDate: dismissed ? "2025-07-31" : null,
        firstName: FIRST_NAMES[index % FIRST_NAMES.length] ?? "",
        lastName: LAST_NAMES[index % LAST_NAMES.length] ?? "",
        middleName: stream.pick(index + 100, MIDDLE_NAMES),
      }),
    );
  }

  const internalUsers = builder.employees.map((employee) => ({
    id: employee.userId,
    tenant_id: tenant,
    ...createdAt(builder, employee.hireDate),
    kind: "internal",
    employer_id: null,
    login: employee.login,
    password_hash: `demo-seed$${builder.uuid("password", employee.login).replace(/-/gu, "")}`,
    disabled: false,
    access_version: 1,
    last_login_at: null,
  }));
  builder.addTable(
    "identity_users",
    ["id", "tenant_id", "created_at", "updated_at", "kind", "employer_id", "login", "password_hash", "disabled", "access_version", "last_login_at"],
    [],
    rowsFor(
      ["id", "tenant_id", "created_at", "updated_at", "kind", "employer_id", "login", "password_hash", "disabled", "access_version", "last_login_at"],
      internalUsers,
    ),
  );

  builder.addTable(
    "employees",
    [
      "id", "tenant_id", "created_at", "updated_at", "human_number", "source_code", "name",
      "last_name", "first_name", "middle_name", "phone", "mailbox_ref", "position_id", "department_id",
      "user_id", "manager_id", "is_trainee", "is_group", "employment_status", "hire_date", "dismissal_date",
      "planned_daily_minutes", "access_version",
    ],
    [],
    rowsFor(
      [
        "id", "tenant_id", "created_at", "updated_at", "human_number", "source_code", "name",
        "last_name", "first_name", "middle_name", "phone", "mailbox_ref", "position_id", "department_id",
        "user_id", "manager_id", "is_trainee", "is_group", "employment_status", "hire_date", "dismissal_date",
        "planned_daily_minutes", "access_version",
      ],
      builder.employees.map((employee, index) => ({
        id: employee.id,
        tenant_id: tenant,
        ...createdAt(builder, employee.hireDate),
        human_number: `СОТ-${padNumber(index + 1, 4)}`,
        source_code: `EMP-${padNumber(index + 1, 4)}`,
        name: `${employee.lastName} ${employee.firstName} ${employee.middleName}`.trim(),
        last_name: employee.lastName,
        first_name: employee.firstName,
        middle_name: employee.middleName,
        phone: `+7 (495) ${padNumber(index + 10, 3)}-${padNumber(index + 1, 2)}-01`,
        mailbox_ref: `demo.emp${padNumber(index + 1, 2)}@example.test`,
        position_id: employee.positionId,
        department_id: employee.departmentId,
        user_id: employee.userId,
        manager_id: index === 0 ? null : (builder.employees[Math.floor(index / 4)]?.id ?? builder.employees[0]?.id ?? null),
        is_trainee: index % 9 === 0,
        is_group: false,
        employment_status: employee.active ? "active" : "dismissed",
        hire_date: employee.hireDate,
        dismissal_date: employee.dismissedDate,
        planned_daily_minutes: 480,
        access_version: 1,
      })),
    ),
  );

  builder.addTable(
    "employee_departments",
    ["id", "tenant_id", "created_at", "updated_at", "employee_id", "department_id", "is_primary"],
    [],
    rowsFor(
      ["id", "tenant_id", "created_at", "updated_at", "employee_id", "department_id", "is_primary"],
      builder.employees.map((employee, index) => ({
        id: builder.uuid("employee_departments", index),
        tenant_id: tenant,
        ...createdAt(builder, employee.hireDate),
        employee_id: employee.id,
        department_id: employee.departmentId,
        is_primary: true,
      })),
    ),
  );

  const rateRows: Readonly<Record<string, SeedCell | undefined>>[] = [];
  for (const employee of builder.employees) {
    const baseCents = BigInt(Math.round(Number(employee.monthlyRate.replace(".", "")))) ;
    rateRows.push({
      id: builder.uuid("employee_rates", `${employee.index}-2024`),
      tenant_id: tenant,
      ...createdAt(builder, "2024-01-01"),
      employee_id: employee.id,
      effective_date: "2024-01-01",
      rate: employee.monthlyRate,
      currency: "RUB",
      comment: "Демо-ставка",
    });
    rateRows.push({
      id: builder.uuid("employee_rates", `${employee.index}-2025`),
      tenant_id: tenant,
      ...createdAt(builder, "2025-07-01"),
      employee_id: employee.id,
      effective_date: "2025-07-01",
      rate: centsToMoney((baseCents * 112n) / 100n),
      currency: "RUB",
      comment: "Индексация",
    });
  }
  builder.addTable(
    "employee_rates",
    ["id", "tenant_id", "created_at", "updated_at", "employee_id", "effective_date", "rate", "currency", "comment"],
    [],
    rowsFor(
      ["id", "tenant_id", "created_at", "updated_at", "employee_id", "effective_date", "rate", "currency", "comment"],
      rateRows,
    ),
  );

  builder.addTable(
    "identity_user_roles",
    ["id", "tenant_id", "created_at", "updated_at", "user_id", "role_id", "assigned_at"],
    [],
    rowsFor(
      ["id", "tenant_id", "created_at", "updated_at", "user_id", "role_id", "assigned_at"],
      builder.employees.map((employee, index) => ({
        id: builder.uuid("identity_user_roles", `emp-${index}`),
        tenant_id: tenant,
        ...createdAt(builder, employee.hireDate),
        user_id: employee.userId,
        role_id: roleIds.get(employee.role) ?? null,
        assigned_at: instantAt(employee.hireDate, 9, 45),
      })),
    ),
  );
}

export function seedDirectories(builder: SeedBuilder): void {
  const { profile } = builder;
  const tenant = builder.mainTenantId;
  const stream = builder.stream("clients");

  const counterparties: Readonly<Record<string, SeedCell | undefined>>[] = [];
  const organizations: Readonly<Record<string, SeedCell | undefined>>[] = [];
  const contacts: Readonly<Record<string, SeedCell | undefined>>[] = [];
  const clientEmployeeRows: Record<string, SeedCell | undefined>[] = [];
  const clientUserRows: Readonly<Record<string, SeedCell | undefined>>[] = [];
  const clientUserRoles: Readonly<Record<string, SeedCell | undefined>>[] = [];
  const clientUserRoleCodes = CLIENT_IDENTITY_ROLES as readonly string[];

  for (let index = 0; index < profile.clients; index += 1) {
    const clientId = builder.uuid("counterparties", index);
    const organizationId = builder.uuid("organizations", index);
    const number = padNumber(index + 1, 2);
    const name = `${stream.pick(index, COMPANY_FORMS)} «Демо-Клиент ${number}»`;
    const inn = `7701${padNumber(index + 1, 6)}`;
    counterparties.push({
      id: clientId,
      tenant_id: tenant,
      ...createdAt(builder, "2024-01-05"),
      human_number: `К-${padNumber(index + 1, 4)}`,
      source_code: `CLI-${padNumber(index + 1, 4)}`,
      name,
      full_name: `${name}, демонстрационная организация`,
      is_folder: false,
      inn,
      kpp: `770101${padNumber(index + 1, 3)}`,
      ogrn: `1157746${padNumber(index + 1, 7)}`,
      legal_address: "г. Москва, ул. Демонстрационная, д. 1",
      actual_address: "г. Москва, ул. Демонстрационная, д. 1",
      postal_address: "г. Москва, ул. Демонстрационная, д. 1",
      general_director: `${LAST_NAMES[(index * 3) % LAST_NAMES.length] ?? ""} ${FIRST_NAMES[(index * 5) % FIRST_NAMES.length] ?? ""}`,
      bank_name: "Демо-Банк",
      bik: "044525000",
      settlement_account: `40702810${padNumber(index + 1, 12)}`,
      correspondent_account: "30101810000000000000",
      is_buyer: true,
      is_supplier: index % 5 === 0,
      is_dealer: false,
      owner_id: builder.employees[index % builder.employees.length]?.id ?? null,
    });
    organizations.push({
      id: organizationId,
      tenant_id: tenant,
      ...createdAt(builder, "2024-01-06"),
      counterparty_id: clientId,
      prefix: `ORG-${number}`,
      name: `${name} (организация)`,
      full_name: `${name}, демонстрационная организация`,
      inn,
      kpp: `770101${padNumber(index + 1, 3)}`,
      general_director: `${LAST_NAMES[(index * 3) % LAST_NAMES.length] ?? ""} ${FIRST_NAMES[(index * 5) % FIRST_NAMES.length] ?? ""}`,
      bank_name: "Демо-Банк",
      bik: "044525000",
      settlement_account: `40702810${padNumber(index + 1, 12)}`,
      correspondent_account: "30101810000000000000",
    });

    const contactIds: string[] = [];
    const clientEmployeeIds: string[] = [];
    let primaryClientEmployeeRow: Record<string, SeedCell | undefined> | null = null;
    const userIds: string[] = [];
    for (let slot = 0; slot < profile.contactsPerClient; slot += 1) {
      const contactIndex = index * profile.contactsPerClient + slot;
      const contactId = builder.uuid("contacts", contactIndex);
      const firstName = FIRST_NAMES[(index + slot * 7) % FIRST_NAMES.length] ?? "";
      const lastName = LAST_NAMES[(index + slot * 3) % LAST_NAMES.length] ?? "";
      contactIds.push(contactId);
      contacts.push({
        id: contactId,
        tenant_id: tenant,
        ...createdAt(builder, "2024-01-07"),
        counterparty_id: clientId,
        last_name: lastName,
        first_name: firstName,
        middle_name: MIDDLE_NAMES[(index + slot) % MIDDLE_NAMES.length] ?? null,
        phone: `+7 (495) ${padNumber(index + 21, 3)}-${padNumber(slot + 1, 2)}-02`,
        mailbox_ref: `client.${padNumber(index + 1, 2)}.${slot + 1}@example.test`,
        comment: "Демонстрационный контакт",
      });

      const clientEmployeeId = builder.uuid("client_employees", contactIndex);
      clientEmployeeIds.push(clientEmployeeId);
      const clientEmployeeRow: Record<string, SeedCell | undefined> = {
        id: clientEmployeeId,
        tenant_id: tenant,
        ...createdAt(builder, "2024-01-08"),
        counterparty_id: clientId,
        contact_id: contactId,
        user_id: null,
        last_name: lastName,
        first_name: firstName,
        middle_name: MIDDLE_NAMES[(index + slot) % MIDDLE_NAMES.length] ?? null,
        phone: `+7 (495) ${padNumber(index + 21, 3)}-${padNumber(slot + 1, 2)}-02`,
        mailbox_ref: `client.${padNumber(index + 1, 2)}.${slot + 1}@example.test`,
        position_ref: slot === 0 ? "Руководитель проекта" : "Специалист",
      };
      if (slot === 0) {
        primaryClientEmployeeRow = clientEmployeeRow;
      }
      clientEmployeeRows.push(clientEmployeeRow);
    }

    if (index < 10) {
      const login = `demo.client${padNumber(index + 1, 2)}`;
      const userId = builder.uuid("identity_users", login);
      userIds.push(userId);
      const roleCode = clientUserRoleCodes[index % clientUserRoleCodes.length] ?? "client_member";
      clientUserRows.push({
        id: userId,
        tenant_id: tenant,
        ...createdAt(builder, "2024-01-08"),
        kind: "client",
        employer_id: clientId,
        login,
        password_hash: `demo-seed$${builder.uuid("password", login).replace(/-/gu, "")}`,
        disabled: false,
        access_version: 1,
        last_login_at: null,
      });
      clientUserRoles.push({
        id: builder.uuid("identity_user_roles", `client-${index}`),
        tenant_id: tenant,
        ...createdAt(builder, "2024-01-08"),
        user_id: userId,
        role_id: builder.uuid("identity_roles", roleCode),
        assigned_at: instantAt("2024-01-08", 10, 0),
      });
      if (primaryClientEmployeeRow !== null) {
        primaryClientEmployeeRow["user_id"] = userId;
      }
    }

    builder.clients.push(
      Object.freeze({
        id: clientId,
        index,
        name,
        contractId: builder.uuid("contracts", index),
        organizationId,
        systemId: builder.uuid("client_systems", index),
        contactIds: Object.freeze(contactIds),
        clientEmployeeIds: Object.freeze(clientEmployeeIds),
        userIds: Object.freeze(userIds),
      }),
    );
  }

  builder.addTable(
    "counterparties",
    [
      "id", "tenant_id", "created_at", "updated_at", "human_number", "source_code", "name", "full_name",
      "is_folder", "inn", "kpp", "ogrn", "legal_address", "actual_address", "postal_address",
      "general_director", "bank_name", "bik", "settlement_account", "correspondent_account",
      "is_buyer", "is_supplier", "is_dealer", "owner_id",
    ],
    [],
    rowsFor(
      [
        "id", "tenant_id", "created_at", "updated_at", "human_number", "source_code", "name", "full_name",
        "is_folder", "inn", "kpp", "ogrn", "legal_address", "actual_address", "postal_address",
        "general_director", "bank_name", "bik", "settlement_account", "correspondent_account",
        "is_buyer", "is_supplier", "is_dealer", "owner_id",
      ],
      counterparties,
    ),
  );

  builder.addTable(
    "organizations",
    [
      "id", "tenant_id", "created_at", "updated_at", "counterparty_id", "prefix", "name", "full_name",
      "inn", "kpp", "general_director", "bank_name", "bik", "settlement_account", "correspondent_account",
    ],
    [],
    rowsFor(
      [
        "id", "tenant_id", "created_at", "updated_at", "counterparty_id", "prefix", "name", "full_name",
        "inn", "kpp", "general_director", "bank_name", "bik", "settlement_account", "correspondent_account",
      ],
      organizations,
    ),
  );

  builder.addTable(
    "contacts",
    [
      "id", "tenant_id", "created_at", "updated_at", "counterparty_id", "last_name", "first_name",
      "middle_name", "phone", "mailbox_ref", "comment",
    ],
    [],
    rowsFor(
      [
        "id", "tenant_id", "created_at", "updated_at", "counterparty_id", "last_name", "first_name",
        "middle_name", "phone", "mailbox_ref", "comment",
      ],
      contacts,
    ),
  );

  builder.addTable(
    "client_employees",
    [
      "id", "tenant_id", "created_at", "updated_at", "counterparty_id", "contact_id", "user_id",
      "last_name", "first_name", "middle_name", "phone", "mailbox_ref", "position_ref",
    ],
    [],
    rowsFor(
      [
        "id", "tenant_id", "created_at", "updated_at", "counterparty_id", "contact_id", "user_id",
        "last_name", "first_name", "middle_name", "phone", "mailbox_ref", "position_ref",
      ],
      clientEmployeeRows,
    ),
  );

  builder.addTable(
    "identity_users",
    ["id", "tenant_id", "created_at", "updated_at", "kind", "employer_id", "login", "password_hash", "disabled", "access_version", "last_login_at"],
    [],
    rowsFor(
      ["id", "tenant_id", "created_at", "updated_at", "kind", "employer_id", "login", "password_hash", "disabled", "access_version", "last_login_at"],
      clientUserRows,
    ),
  );

  builder.addTable(
    "identity_user_roles",
    ["id", "tenant_id", "created_at", "updated_at", "user_id", "role_id", "assigned_at"],
    [],
    rowsFor(
      ["id", "tenant_id", "created_at", "updated_at", "user_id", "role_id", "assigned_at"],
      clientUserRoles,
    ),
  );
}

export function seedInfrastructure(builder: SeedBuilder): void {
  const { profile } = builder;
  const tenant = builder.mainTenantId;
  const stream = builder.stream("infrastructure");

  const serverIds = Array.from({ length: profile.servers }, (_, index) => builder.uuid("servers", index));
  builder.addTable(
    "servers",
    ["id", "tenant_id", "created_at", "updated_at", "name", "description", "ip_address", "test", "administrator_id", "owner_kind", "cost", "max_users", "potential_revenue"],
    [],
    rowsFor(
      ["id", "tenant_id", "created_at", "updated_at", "name", "description", "ip_address", "test", "administrator_id", "owner_kind", "cost", "max_users", "potential_revenue"],
      serverIds.map((id, index) => ({
        id,
        tenant_id: tenant,
        ...createdAt(builder, "2024-01-10"),
        name: `srv-demo-${padNumber(index + 1, 2)}`,
        description: "Демонстрационный сервер",
        ip_address: `10.20.0.${String(index + 11)}`,
        test: false,
        administrator_id: builder.employees[5 + (index % 3)]?.id ?? null,
        owner_kind: index % 3 === 0 ? "Клиентский" : "Наш",
        cost: centsToMoney(BigInt(5_000 + index * 500) * 100n),
        max_users: 10 + index,
        potential_revenue: centsToMoney(BigInt(15_000 + index * 1_000) * 100n),
      })),
    ),
  );

  const systemClients = builder.clients.slice(0, profile.systems);
  builder.addTable(
    "client_systems",
    ["id", "tenant_id", "created_at", "updated_at", "client_id", "parent_id", "is_folder", "name", "description", "release_policy", "storage_location"],
    [],
    rowsFor(
      ["id", "tenant_id", "created_at", "updated_at", "client_id", "parent_id", "is_folder", "name", "description", "release_policy", "storage_location"],
      systemClients.map((client, index) => {
        builder.systems.push(Object.freeze({ id: client.systemId, index, clientIndex: client.index, clientId: client.id }));
        return {
          id: client.systemId,
          tenant_id: tenant,
          ...createdAt(builder, "2024-01-12"),
          client_id: client.id,
          parent_id: null,
          is_folder: false,
          name: `1С:${stream.pick(index, ["Бухгалтерия", "Зарплата", "УправлениеТорговлей"])} (Демо ${padNumber(index + 1, 2)})`,
          description: "Демонстрационная учётная система",
          release_policy: true,
          storage_location: "Москва, ЦОД-1",
        };
      }),
    ),
  );

  const databaseRows: Readonly<Record<string, SeedCell | undefined>>[] = [];
  for (let index = 0; index < profile.databases; index += 1) {
    const system = builder.systems[index % builder.systems.length];
    if (system === undefined) {
      break;
    }
    const id = builder.uuid("databases", index);
    builder.databases.push(Object.freeze({ id, index, systemIndex: system.index, clientId: system.clientId }));
    databaseRows.push({
      id,
      tenant_id: tenant,
      ...createdAt(builder, "2024-01-15"),
      human_number: `БД-${padNumber(index + 1, 3)}`,
      system_id: system.id,
      client_id: system.clientId,
      server_id: serverIds[index % serverIds.length] ?? null,
      name: `db_demo_${padNumber(index + 1, 2)}`,
      description: "Демонстрационная база",
      database_name_on_server: `sup_demo_${padNumber(index + 1, 2)}`,
      last_data_load_at: instantAt("2025-12-25", 22, 0),
      production: index % 3 !== 0,
      file_based: false,
      log_retention: "Год",
      users: [{ login: "demo", role: "Пользователь" }],
    });
  }
  builder.addTable(
    "databases",
    ["id", "tenant_id", "created_at", "updated_at", "human_number", "system_id", "client_id", "server_id", "name", "description", "database_name_on_server", "last_data_load_at", "production", "file_based", "log_retention", "users"],
    ["users"],
    rowsFor(
      ["id", "tenant_id", "created_at", "updated_at", "human_number", "system_id", "client_id", "server_id", "name", "description", "database_name_on_server", "last_data_load_at", "production", "file_based", "log_retention", "users"],
      databaseRows,
    ),
  );

  builder.addTable(
    "services",
    ["id", "tenant_id", "created_at", "updated_at", "client_id", "name", "description", "address", "administrator_id"],
    [],
    rowsFor(
      ["id", "tenant_id", "created_at", "updated_at", "client_id", "name", "description", "address", "administrator_id"],
      builder.clients.slice(0, profile.services).map((client, index) => ({
        id: builder.uuid("services", index),
        tenant_id: tenant,
        ...createdAt(builder, "2024-01-16"),
        client_id: client.id,
        name: `Сервис демо-${padNumber(index + 1, 2)}`,
        description: "Демонстрационный сервис",
        address: `г. Москва, ул. Демо, д. ${String(index + 1)}`,
        administrator_id: builder.employees[6 + (index % 2)]?.id ?? null,
      })),
    ),
  );

  const cloudRows: Readonly<Record<string, SeedCell | undefined>>[] = [];
  for (let index = 0; index < profile.cloudAccounts; index += 1) {
    const client = builder.clients[index % builder.clients.length];
    if (client === undefined) {
      break;
    }
    const clientUserId = client.userIds[0] ?? builder.uuid("identity_users", `cloud-${index}`);
    cloudRows.push({
      id: builder.uuid("cloud_accounts", index),
      tenant_id: tenant,
      ...createdAt(builder, "2024-02-01"),
      server_id: serverIds[index % serverIds.length] ?? null,
      client_id: client.id,
      name: `Облачный доступ ${padNumber(index + 1, 2)}`,
      description: "Демонстрационная учётная запись",
      user_id: clientUserId,
      login: `cloud.demo.${padNumber(index + 1, 2)}`,
      password_ref: "demo-secret-ref",
      active: true,
      right: index % 4 === 0 ? "Администратор" : "Пользователь",
      rights: { administrator: index % 4 === 0, user: true },
      starts_at: instantAt("2024-02-01", 9, 0),
      ends_at: instantAt("2025-12-31", 18, 0),
      technical: index % 5 === 0,
    });
  }
  builder.addTable(
    "cloud_accounts",
    ["id", "tenant_id", "created_at", "updated_at", "server_id", "client_id", "name", "description", "user_id", "login", "password_ref", "active", "right", "rights", "starts_at", "ends_at", "technical"],
    ["rights"],
    rowsFor(
      ["id", "tenant_id", "created_at", "updated_at", "server_id", "client_id", "name", "description", "user_id", "login", "password_ref", "active", "right", "rights", "starts_at", "ends_at", "technical"],
      cloudRows,
    ),
  );

  const teamRows: Readonly<Record<string, SeedCell | undefined>>[] = [];
  for (const system of builder.systems) {
    for (let slot = 0; slot < 2; slot += 1) {
      const employee = builder.employees[(system.index * 2 + slot) % builder.employees.length];
      if (employee === undefined) {
        continue;
      }
      teamRows.push({
        id: builder.uuid("system_team_members", `${system.index}-${slot}`),
        tenant_id: tenant,
        ...createdAt(builder, "2024-02-10"),
        system_id: system.id,
        employee_id: employee.id,
        role: slot === 0 ? "manager" : "executor",
      });
    }
  }
  builder.addTable(
    "system_team_members",
    ["id", "tenant_id", "created_at", "updated_at", "system_id", "employee_id", "role"],
    [],
    rowsFor(
      ["id", "tenant_id", "created_at", "updated_at", "system_id", "employee_id", "role"],
      teamRows,
    ),
  );
}

export function seedContracts(builder: SeedBuilder): void {
  const { profile } = builder;
  const tenant = builder.mainTenantId;
  const stream = builder.stream("contracts");

  const contractRows: Readonly<Record<string, SeedCell | undefined>>[] = [];
  const rateRows: Readonly<Record<string, SeedCell | undefined>>[] = [];
  for (let index = 0; index < profile.contracts; index += 1) {
    const client = builder.clients[index % builder.clients.length];
    if (client === undefined) {
      break;
    }
    const contractId = client.contractId;
    const baseCents = BigInt(2_200 + index * 40) * 100n;
    const rate = centsToMoney(baseCents);
    builder.contracts.push(Object.freeze({ id: contractId, clientIndex: client.index, rate }));
    contractRows.push({
      id: contractId,
      tenant_id: tenant,
      ...createdAt(builder, "2024-01-20"),
      human_number: `Д-${padNumber(index + 1, 3)}`,
      client_id: client.id,
      organization_id: client.organizationId,
      contract_type: stream.pick(index, ["Техподдержка", "Разработка1С"]),
      number: `Д-2024-${padNumber(index + 1, 3)}`,
      name: `Договор демонстрационный №${padNumber(index + 1, 3)}`,
      signed_on: "2024-01-20",
      starts_at: instantAt("2024-01-20", 0, 0),
      ends_at: instantAt("2025-12-31", 23, 59),
      status: "Действует",
      currency: "RUB",
      rate,
      comment: "Демонстрационный договор",
    });
    rateRows.push({
      id: builder.uuid("client_hour_rates", `${index}-2024`),
      tenant_id: tenant,
      ...createdAt(builder, "2024-01-20"),
      contract_id: contractId,
      effective_date: "2024-01-01",
      rate,
      currency: "RUB",
      comment: "Базовая ставка",
    });
    rateRows.push({
      id: builder.uuid("client_hour_rates", `${index}-2025`),
      tenant_id: tenant,
      ...createdAt(builder, "2025-07-01"),
      contract_id: contractId,
      effective_date: "2025-07-01",
      rate: centsToMoney((baseCents * 112n) / 100n),
      currency: "RUB",
      comment: "Индексация",
    });
  }
  builder.addTable(
    "contracts",
    ["id", "tenant_id", "created_at", "updated_at", "human_number", "client_id", "organization_id", "contract_type", "number", "name", "signed_on", "starts_at", "ends_at", "status", "currency", "rate", "comment"],
    [],
    rowsFor(
      ["id", "tenant_id", "created_at", "updated_at", "human_number", "client_id", "organization_id", "contract_type", "number", "name", "signed_on", "starts_at", "ends_at", "status", "currency", "rate", "comment"],
      contractRows,
    ),
  );
  builder.addTable(
    "client_hour_rates",
    ["id", "tenant_id", "created_at", "updated_at", "contract_id", "effective_date", "rate", "currency", "comment"],
    [],
    rowsFor(
      ["id", "tenant_id", "created_at", "updated_at", "contract_id", "effective_date", "rate", "currency", "comment"],
      rateRows,
    ),
  );
}

export function seedProjects(builder: SeedBuilder): void {
  const { profile } = builder;
  const tenant = builder.mainTenantId;
  const stream = builder.stream("projects");

  const projectRows: Readonly<Record<string, SeedCell | undefined>>[] = [];
  const executorRows: Readonly<Record<string, SeedCell | undefined>>[] = [];
  const assignmentRows: Readonly<Record<string, SeedCell | undefined>>[] = [];
  const systemRows: Readonly<Record<string, SeedCell | undefined>>[] = [];

  for (let index = 0; index < profile.projects; index += 1) {
    const client = builder.clients[index % Math.max(1, builder.systems.length)];
    if (client === undefined) {
      break;
    }
    const id = builder.uuid("projects", index);
    const status = PROJECT_STATUS_DISTRIBUTION[index % PROJECT_STATUS_DISTRIBUTION.length] ?? "ВРаботе";
    const posted = status === "Сдан" || status === "Закрыт";
    const signDate = addDays("2024-01-25", index * 6);
    const responsible = builder.employees[index % builder.employees.length];
    if (responsible === undefined) {
      break;
    }
    const executors = [0, 1, 2].map((slot) => {
      const employee = builder.employees[(index * 3 + slot + 1) % builder.employees.length];
      return employee;
    });
    const executorIds = executors
      .map((employee) => employee?.id)
      .filter((value): value is string => typeof value === "string");
    builder.projects.push(
      Object.freeze({
        id,
        index,
        clientIndex: client.index,
        clientId: client.id,
        systemId: client.systemId,
        contractId: client.contractId,
        responsibleId: responsible.id,
        executorIds: Object.freeze(executorIds),
        signDate,
      }),
    );
    const agreedHours = centsToMoney(BigInt(40 + (index % 9) * 20) * 100n);
    projectRows.push({
      id,
      tenant_id: tenant,
      ...createdAt(builder, signDate),
      human_number: `П-${padNumber(index + 1, 4)}`,
      client_id: client.id,
      organization_id: client.organizationId,
      contact_person_id: client.contactIds[0] ?? null,
      initiator_client_employee_id: client.clientEmployeeIds[0] ?? null,
      name: `${stream.pick(index, CLIENT_TOPICS)} №${padNumber(index + 1, 2)}`,
      description: "Демонстрационный проект внедрения",
      status,
      status_date: addDays(signDate, 30 + (index % 60)),
      posted,
      agreed_hours: agreedHours,
      prepaid_hours: index % 3 === 0 ? centsToMoney(BigInt(20 + (index % 5) * 10) * 100n) : "0.00",
      budget_control_enabled: index % 4 === 0,
      financial_approved: posted,
      approved_at: posted ? instantAt(addDays(signDate, 5), 12, 0) : null,
      fin_controller_employee_id: builder.employees[4]?.id ?? null,
      contract_id: client.contractId,
      author_employee_id: responsible.id,
      responsible_employee_id: responsible.id,
      is_internal: false,
      required_date: addDays(signDate, 120),
      initial_required_date: addDays(signDate, 120),
      signing_date: signDate,
      next_contact_date: addDays(signDate, 45),
    });

    for (const executor of executors) {
      if (executor === undefined) {
        continue;
      }
      executorRows.push({
        id: builder.uuid("project_executors", `${index}-${executor.index}`),
        tenant_id: tenant,
        ...createdAt(builder, signDate),
        project_id: id,
        employee_id: executor.id,
      });
    }
    assignmentRows.push({
      id: builder.uuid("project_user_assignments", `${index}-manager`),
      tenant_id: tenant,
      ...createdAt(builder, signDate),
      project_id: id,
      user_id: responsible.userId,
      scope: "manager",
    });
    for (const executor of executors) {
      if (executor === undefined || executor.id === responsible.id) {
        continue;
      }
      assignmentRows.push({
        id: builder.uuid("project_user_assignments", `${index}-${executor.index}`),
        tenant_id: tenant,
        ...createdAt(builder, signDate),
        project_id: id,
        user_id: executor.userId,
        scope: "member",
      });
    }
    systemRows.push({
      id: builder.uuid("project_systems", index),
      tenant_id: tenant,
      ...createdAt(builder, signDate),
      project_id: id,
      system_id: client.systemId,
    });
  }

  builder.addTable(
    "projects",
    ["id", "tenant_id", "created_at", "updated_at", "human_number", "client_id", "organization_id", "contact_person_id", "initiator_client_employee_id", "name", "description", "status", "status_date", "posted", "agreed_hours", "prepaid_hours", "budget_control_enabled", "financial_approved", "approved_at", "fin_controller_employee_id", "contract_id", "author_employee_id", "responsible_employee_id", "is_internal", "required_date", "initial_required_date", "signing_date", "next_contact_date"],
    [],
    rowsFor(
      ["id", "tenant_id", "created_at", "updated_at", "human_number", "client_id", "organization_id", "contact_person_id", "initiator_client_employee_id", "name", "description", "status", "status_date", "posted", "agreed_hours", "prepaid_hours", "budget_control_enabled", "financial_approved", "approved_at", "fin_controller_employee_id", "contract_id", "author_employee_id", "responsible_employee_id", "is_internal", "required_date", "initial_required_date", "signing_date", "next_contact_date"],
      projectRows,
    ),
  );
  builder.addTable(
    "project_executors",
    ["id", "tenant_id", "created_at", "updated_at", "project_id", "employee_id"],
    [],
    rowsFor(["id", "tenant_id", "created_at", "updated_at", "project_id", "employee_id"], executorRows),
  );
  builder.addTable(
    "project_user_assignments",
    ["id", "tenant_id", "created_at", "updated_at", "project_id", "user_id", "scope"],
    [],
    rowsFor(["id", "tenant_id", "created_at", "updated_at", "project_id", "user_id", "scope"], assignmentRows),
  );
  builder.addTable(
    "project_systems",
    ["id", "tenant_id", "created_at", "updated_at", "project_id", "system_id"],
    [],
    rowsFor(["id", "tenant_id", "created_at", "updated_at", "project_id", "system_id"], systemRows),
  );
}

export function seedRfcs(builder: SeedBuilder): void {
  const { profile } = builder;
  const tenant = builder.mainTenantId;
  const stream = builder.stream("rfcs");

  const rfcRows: Readonly<Record<string, SeedCell | undefined>>[] = [];
  const lineRows: Readonly<Record<string, SeedCell | undefined>>[] = [];
  const executorRows: Readonly<Record<string, SeedCell | undefined>>[] = [];
  const paymentRows: Readonly<Record<string, SeedCell | undefined>>[] = [];
  const topics = Object.freeze(["Доработка отчёта", "Новая печатная форма", "Интеграция обмена", "Исправление ошибки", "Настройка прав", "Оптимизация запроса"]);

  for (let index = 0; index < profile.rfcs; index += 1) {
    const project = builder.projects[index % builder.projects.length];
    if (project === undefined) {
      break;
    }
    const id = builder.uuid("rfcs", index);
    const status = RFC_STATUS_DISTRIBUTION[index % RFC_STATUS_DISTRIBUTION.length] ?? "ВПостановке";
    const date = addDays(project.signDate, 20 + (index % 180));
    const paymentByRfc = index % 3 === 0;
    const agreedHours = centsToMoney(BigInt(8 + (index % 12) * 4) * 100n);
    const client = builder.clients[project.clientIndex];
    const responsible = builder.employees[(project.clientIndex + index) % builder.employees.length];
    if (client === undefined || responsible === undefined) {
      break;
    }
    builder.rfcs.push(
      Object.freeze({
        id,
        index,
        projectIndex: project.index,
        projectId: project.id,
        clientIndex: project.clientIndex,
        clientId: project.clientId,
        systemId: project.systemId,
        status,
        paymentByRfc,
        agreedHours,
        responsibleId: responsible.id,
        date,
      }),
    );
    rfcRows.push({
      id,
      tenant_id: tenant,
      ...createdAt(builder, date),
      human_number: `Р-${padNumber(index + 1, 4)}`,
      client_id: project.clientId,
      project_id: project.id,
      system_id: project.systemId,
      contract_id: project.contractId,
      organization_id: client.organizationId,
      responsible_employee_id: responsible.id,
      author_id: responsible.id,
      initiator_id: client.clientEmployeeIds[0] ?? null,
      user_id: null,
      status,
      status_date: addDays(date, 10),
      type_rfc: stream.pick(index, ["Разработка", "Доработка", "Исправление", "Консультация"]),
      name: `${stream.pick(index, topics)} (демо ${padNumber(index + 1, 3)})`,
      description: "Демонстрационное задание на изменение",
      required_date: addDays(date, 60),
      planned_date: addDays(date, 45),
      initial_required_date: addDays(date, 60),
      comment: "Демонстрационное задание",
      client_comment: index % 2 === 0 ? "Согласовано с клиентом" : null,
      description_for_luvr: "Работы по заданию",
      description_for_release: "Включено в релиз",
      payment_by_rfc: paymentByRfc,
      budget_control_enabled: index % 4 === 0,
      client_approved: status === "Сделан" || status === "Закрыт",
      is_internal: false,
      use_for_site: index % 7 === 0,
      agreed_hours: agreedHours,
      prepaid_hours: "0.00",
      execution_term_days: 30 + (index % 30),
      billing_close_date: status === "Закрыт" ? addDays(date, 90) : null,
    });

    const lineCount = 1 + (index % 3);
    for (let slot = 0; slot < lineCount; slot += 1) {
      lineRows.push({
        id: builder.uuid("rfc_work_lines", `${index}-${slot}`),
        tenant_id: tenant,
        ...createdAt(builder, date),
        rfc_id: id,
        line_number: slot + 1,
        short_description: `Работа ${slot + 1} по заданию ${padNumber(index + 1, 3)}`,
      });
    }
    const executorCount = 1 + (index % 2);
    for (let slot = 0; slot < executorCount; slot += 1) {
      const executor = builder.employees[(index * 2 + slot) % builder.employees.length];
      if (executor === undefined) {
        continue;
      }
      executorRows.push({
        id: builder.uuid("rfc_executors", `${index}-${executor.index}`),
        tenant_id: tenant,
        ...createdAt(builder, date),
        rfc_id: id,
        employee_id: executor.id,
      });
    }
    if (paymentByRfc) {
      const clientMinutes = 600 + (index % 6) * 60;
      paymentRows.push({
        id: builder.uuid("rfc_payment_registrations", index),
        tenant_id: tenant,
        ...createdAt(builder, date),
        rfc_id: id,
        responsible_employee_id: responsible.id,
        client_id: project.clientId,
        agreed_hours: agreedHours,
        responsible_time_for_rfc_minutes: clientMinutes,
        client_minutes: clientMinutes,
        responsible_actual_minutes: clientMinutes - 60,
        executor_actual_minutes: clientMinutes - 120,
        curator_actual_minutes: 60,
      });
    }
  }

  builder.addTable(
    "rfcs",
    ["id", "tenant_id", "created_at", "updated_at", "human_number", "client_id", "project_id", "system_id", "contract_id", "organization_id", "responsible_employee_id", "author_id", "initiator_id", "user_id", "status", "status_date", "type_rfc", "name", "description", "required_date", "planned_date", "initial_required_date", "comment", "client_comment", "description_for_luvr", "description_for_release", "payment_by_rfc", "budget_control_enabled", "client_approved", "is_internal", "use_for_site", "agreed_hours", "prepaid_hours", "execution_term_days", "billing_close_date"],
    [],
    rowsFor(
      ["id", "tenant_id", "created_at", "updated_at", "human_number", "client_id", "project_id", "system_id", "contract_id", "organization_id", "responsible_employee_id", "author_id", "initiator_id", "user_id", "status", "status_date", "type_rfc", "name", "description", "required_date", "planned_date", "initial_required_date", "comment", "client_comment", "description_for_luvr", "description_for_release", "payment_by_rfc", "budget_control_enabled", "client_approved", "is_internal", "use_for_site", "agreed_hours", "prepaid_hours", "execution_term_days", "billing_close_date"],
      rfcRows,
    ),
  );
  builder.addTable(
    "rfc_work_lines",
    ["id", "tenant_id", "created_at", "updated_at", "rfc_id", "line_number", "short_description"],
    [],
    rowsFor(["id", "tenant_id", "created_at", "updated_at", "rfc_id", "line_number", "short_description"], lineRows),
  );
  builder.addTable(
    "rfc_executors",
    ["id", "tenant_id", "created_at", "updated_at", "rfc_id", "employee_id"],
    [],
    rowsFor(["id", "tenant_id", "created_at", "updated_at", "rfc_id", "employee_id"], executorRows),
  );
  builder.addTable(
    "rfc_payment_registrations",
    ["id", "tenant_id", "created_at", "updated_at", "rfc_id", "responsible_employee_id", "client_id", "agreed_hours", "responsible_time_for_rfc_minutes", "client_minutes", "responsible_actual_minutes", "executor_actual_minutes", "curator_actual_minutes"],
    [],
    rowsFor(
      ["id", "tenant_id", "created_at", "updated_at", "rfc_id", "responsible_employee_id", "client_id", "agreed_hours", "responsible_time_for_rfc_minutes", "client_minutes", "responsible_actual_minutes", "executor_actual_minutes", "curator_actual_minutes"],
      paymentRows,
    ),
  );
}

export function seedTasks(builder: SeedBuilder): void {
  const { profile } = builder;
  const tenant = builder.mainTenantId;
  const stream = builder.stream("tasks");
  const statuses: TaskStatus[] = [];
  for (const status of TASK_STATUS_NAMES) {
    const count = TASK_STATUS_DISTRIBUTION[status];
    for (let index = 0; index < count; index += 1) {
      statuses.push(status);
    }
  }

  const taskRows: Readonly<Record<string, SeedCell | undefined>>[] = [];
  const executorRows: Readonly<Record<string, SeedCell | undefined>>[] = [];
  const lineRows: Readonly<Record<string, SeedCell | undefined>>[] = [];
  const callRows: Readonly<Record<string, SeedCell | undefined>>[] = [];
  const topics = Object.freeze([
    "Исправить расчёт в отчёте", "Добавить печатную форму", "Настроить обмен данными",
    "Проверить права доступа", "Обновить релиз", "Разобрать обращение клиента",
    "Подготовить инструкцию", "Оптимизировать запрос", "Настроить резервное копирование",
  ]);

  for (let index = 0; index < profile.tasks; index += 1) {
    const rfc = builder.rfcs[index % builder.rfcs.length];
    if (rfc === undefined) {
      break;
    }
    const status = statuses[index % statuses.length] ?? TASK_STATUS_DRAFT;
    const stage = taskStage(status);
    const type = TASK_TYPES[index % TASK_TYPES.length] ?? "Разработка";
    const number = `З-${padNumber(index + 1, 5)}`;
    const id = builder.uuid("tasks", index);
    const taskName = `${stream.pick(index, topics)} (демо ${padNumber(index + 1, 3)})`;
    const client = builder.clients[rfc.clientIndex];
    const author = builder.employees[index % builder.employees.length];
    const responsible = builder.employees[(index + 3) % builder.employees.length];
    const executor = builder.employees[(index + 5) % builder.employees.length];
    const project = builder.projects[rfc.projectIndex];
    if (client === undefined || author === undefined || responsible === undefined || executor === undefined || project === undefined) {
      break;
    }
    const baseDate = addDays(project.signDate, 25 + (index % 240));
    const stageTimestamps: string[] = [];
    for (let step = 0; step < 12; step += 1) {
      stageTimestamps.push(instantAt(addDays(baseDate, step * 3 + (index % 3)), 10 + (step % 6), 15));
    }
    const cancelStage = Math.min(5, 2 + (index % 4));
    const statusAt = status === TASK_STATUS_CANCELLED
      ? (stageTimestamps[cancelStage] ?? stageTimestamps[0] ?? "")
      : (stageTimestamps[Math.min(stage, 10)] ?? stageTimestamps[0] ?? "");
    const executorHandoverAt = stage >= 3 || status === TASK_STATUS_CANCELLED
      ? (stageTimestamps[3] ?? null)
      : null;
    const executionAt = status === TASK_STATUS_CANCELLED ? null : stage >= 4 ? (stageTimestamps[4] ?? null) : null;
    const clientHandoverAt = stage >= 7 && status !== TASK_STATUS_CANCELLED ? (stageTimestamps[7] ?? null) : null;
    const testApprovalAt = stage >= 8 && status !== TASK_STATUS_CANCELLED ? (stageTimestamps[8] ?? null) : null;
    const acceptanceAt = status === TASK_STATUS_DONE ? (stageTimestamps[9] ?? null) : null;
    const decisionAt = status === TASK_STATUS_CLOSED ? (stageTimestamps[10] ?? null) : null;
    const cancelAt = status === TASK_STATUS_CANCELLED ? statusAt : null;
    const billingAt = status === TASK_STATUS_CANCELLED ? null : billingAtForStatus(status, stageTimestamps);

    const plannedResponsible = 60 + (index % 4) * 30;
    const plannedExecutor = 120 + (index % 7) * 60;
    const actualExecutor = stage >= 4 ? Math.max(30, plannedExecutor - (index % 3) * 30) : 0;
    const actualResponsible = stage >= 4 ? Math.max(30, plannedResponsible - (index % 2) * 30) : 0;
    const actualAuthor = stage >= 3 ? 30 : 0;
    const clientTime = stage >= 9 ? Math.ceil((actualExecutor + actualResponsible) / 60) * 60 : 0;

    builder.tasks.push(
      Object.freeze({
        id,
        index,
        number,
        rfcIndex: rfc.index,
        projectIndex: project.index,
        clientIndex: rfc.clientIndex,
        clientId: rfc.clientId,
        systemId: rfc.systemId,
        status,
        name: taskName,
        authorId: author.id,
        responsibleId: responsible.id,
        executorId: executor.id,
        date: baseDate,
        minutes: plannedExecutor,
      }),
    );

    taskRows.push({
      id,
      tenant_id: tenant,
      ...createdAt(builder, baseDate),
      human_number: number,
      client_id: rfc.clientId,
      rfc_id: rfc.id,
      project_id: project.id,
      system_id: rfc.systemId,
      database_id: builder.databases.find((entry) => entry.clientId === rfc.clientId)?.id ?? null,
      name: taskName,
      description: "Демонстрационная задача",
      description_for_task: "Описание для исполнителя",
      final_comment: stage >= 9 ? "Работа выполнена" : null,
      internal_final_comment: stage >= 10 ? "Проверено" : null,
      description_for_luvr: "Работы по задаче",
      description_for_release: "Включено в релиз",
      type,
      consultation_type: type === "Консультация" ? (CONSULTATION_TYPES[index % CONSULTATION_TYPES.length] ?? null) : null,
      priority: TASK_PRIORITIES[index % TASK_PRIORITIES.length] ?? "Нормальный",
      status,
      previous_status: stage === 0 ? null : stage === 11
        ? (index % 2 === 0 ? TASK_STATUS_IN_WORK : TASK_STATUS_PLACEMENT)
        : (TASK_STATUS_NAMES[stage - 1] ?? null),
      author_id: author.id,
      responsible_employee_id: responsible.id,
      executor_employee_id: executor.id,
      initiator_id: client.clientEmployeeIds[0] ?? null,
      planned_responsible_minutes: plannedResponsible,
      planned_executor_minutes: plannedExecutor,
      actual_author_minutes: actualAuthor,
      actual_executor_minutes: actualExecutor,
      actual_responsible_minutes: actualResponsible,
      client_time_minutes: clientTime,
      on_production: stage >= 8 && status !== TASK_STATUS_CANCELLED,
      on_test: stage >= 4 && stage <= 9 && status !== TASK_STATUS_CANCELLED,
      our_mistake: index % 13 === 0,
      urgent: index % 17 === 0,
      client_approved: stage >= 9 && status !== TASK_STATUS_CANCELLED,
      work_after_update: index % 23 === 0,
      use_for_site: index % 11 === 0,
      billing_at: billingAt,
      required_at: instantAt(addDays(baseDate, 30), 18, 0),
      required_client_at: instantAt(addDays(baseDate, 20), 18, 0),
      initial_required_at: instantAt(addDays(baseDate, 30), 18, 0),
      appeal_at: instantAt(addDays(baseDate, 2), 11, 0),
      cancellation_reason: status === TASK_STATUS_CANCELLED
        ? (CANCELLATION_REASONS[index % CANCELLATION_REASONS.length] ?? null)
        : null,
      status_at: statusAt,
      executor_handover_at: executorHandoverAt,
      execution_at: executionAt,
      acceptance_at: acceptanceAt,
      test_approval_at: testApprovalAt,
      client_handover_at: clientHandoverAt,
      decision_at: decisionAt,
      cancel_at: cancelAt,
    });

    for (const [role, employee] of [
      ["author", author],
      ["responsible", responsible],
      ["executor", executor],
    ] as const) {
      executorRows.push({
        id: builder.uuid("task_executors", `${index}-${role}`),
        tenant_id: tenant,
        ...createdAt(builder, baseDate),
        task_id: id,
        employee_id: employee.id,
        role,
      });
    }
    const lineCount = 1 + (index % 2);
    for (let slot = 0; slot < lineCount; slot += 1) {
      lineRows.push({
        id: builder.uuid("task_work_lines", `${index}-${slot}`),
        tenant_id: tenant,
        ...createdAt(builder, baseDate),
        task_id: id,
        line_number: slot + 1,
        work_type_ref: WORK_TYPE_REFS[(index + slot) % WORK_TYPE_REFS.length] ?? "Разработка",
        quantity: 1,
        minutes: 60 + (index % 4) * 30,
      });
    }
    if (type === "Консультация" && index % 2 === 0) {
      const callId = `call-${padNumber(index + 1, 5)}`;
      callRows.push({
        id: builder.uuid("task_call_links", index),
        tenant_id: tenant,
        ...createdAt(builder, baseDate),
        task_id: id,
        call_id: callId,
        client_employee_id: client.clientEmployeeIds[0] ?? null,
        started_at: instantAt(baseDate, 11, 0),
        ended_at: instantAt(baseDate, 11, 25),
        duration_minutes: 25,
      });
    }
  }

  builder.addTable(
    "tasks",
    ["id", "tenant_id", "created_at", "updated_at", "human_number", "client_id", "rfc_id", "project_id", "system_id", "database_id", "name", "description", "description_for_task", "final_comment", "internal_final_comment", "description_for_luvr", "description_for_release", "type", "consultation_type", "priority", "status", "previous_status", "author_id", "responsible_employee_id", "executor_employee_id", "initiator_id", "planned_responsible_minutes", "planned_executor_minutes", "actual_author_minutes", "actual_executor_minutes", "actual_responsible_minutes", "client_time_minutes", "on_production", "on_test", "our_mistake", "urgent", "client_approved", "work_after_update", "use_for_site", "billing_at", "required_at", "required_client_at", "initial_required_at", "appeal_at", "cancellation_reason", "status_at", "executor_handover_at", "execution_at", "acceptance_at", "test_approval_at", "client_handover_at", "decision_at", "cancel_at"],
    [],
    rowsFor(
      ["id", "tenant_id", "created_at", "updated_at", "human_number", "client_id", "rfc_id", "project_id", "system_id", "database_id", "name", "description", "description_for_task", "final_comment", "internal_final_comment", "description_for_luvr", "description_for_release", "type", "consultation_type", "priority", "status", "previous_status", "author_id", "responsible_employee_id", "executor_employee_id", "initiator_id", "planned_responsible_minutes", "planned_executor_minutes", "actual_author_minutes", "actual_executor_minutes", "actual_responsible_minutes", "client_time_minutes", "on_production", "on_test", "our_mistake", "urgent", "client_approved", "work_after_update", "use_for_site", "billing_at", "required_at", "required_client_at", "initial_required_at", "appeal_at", "cancellation_reason", "status_at", "executor_handover_at", "execution_at", "acceptance_at", "test_approval_at", "client_handover_at", "decision_at", "cancel_at"],
      taskRows,
    ),
  );
  builder.addTable(
    "task_executors",
    ["id", "tenant_id", "created_at", "updated_at", "task_id", "employee_id", "role"],
    [],
    rowsFor(["id", "tenant_id", "created_at", "updated_at", "task_id", "employee_id", "role"], executorRows),
  );
  builder.addTable(
    "task_work_lines",
    ["id", "tenant_id", "created_at", "updated_at", "task_id", "line_number", "work_type_ref", "quantity", "minutes"],
    [],
    rowsFor(["id", "tenant_id", "created_at", "updated_at", "task_id", "line_number", "work_type_ref", "quantity", "minutes"], lineRows),
  );
  builder.addTable(
    "task_call_links",
    ["id", "tenant_id", "created_at", "updated_at", "task_id", "call_id", "client_employee_id", "started_at", "ended_at", "duration_minutes"],
    [],
    rowsFor(["id", "tenant_id", "created_at", "updated_at", "task_id", "call_id", "client_employee_id", "started_at", "ended_at", "duration_minutes"], callRows),
  );
}

export function seedProblems(builder: SeedBuilder): void {
  const { profile } = builder;
  const tenant = builder.mainTenantId;
  const stream = builder.stream("problems");

  builder.addTable(
    "problem_classes",
    ["id", "tenant_id", "created_at", "updated_at", "code", "name", "parent_id"],
    [],
    rowsFor(
      ["id", "tenant_id", "created_at", "updated_at", "code", "name", "parent_id"],
      PROBLEM_CLASSES.map((name, index) => ({
        id: builder.uuid("problem_classes", index),
        tenant_id: tenant,
        ...createdAt(builder, "2024-02-01"),
        code: `PC-${padNumber(index + 1, 2)}`,
        name,
        parent_id: null,
      })),
    ),
  );

  const problemRows: Readonly<Record<string, SeedCell | undefined>>[] = [];
  const linkRows: Readonly<Record<string, SeedCell | undefined>>[] = [];
  for (let index = 0; index < profile.problems; index += 1) {
    const task = builder.tasks[(index * 7) % builder.tasks.length];
    if (task === undefined) {
      break;
    }
    const id = builder.uuid("problems", index);
    const status = PROBLEM_STATUSES[index % PROBLEM_STATUSES.length] ?? "Формализация";
    const classIndex = index % PROBLEM_CLASSES.length;
    problemRows.push({
      id,
      tenant_id: tenant,
      ...createdAt(builder, task.date),
      human_number: `ПР-${padNumber(index + 1, 4)}`,
      number: `ПР-${padNumber(index + 1, 4)}`,
      name: `Проблема: ${stream.pick(index, ["медленная работа", "ошибка обмена", "потеря данных", "ограничение доступа"])} (демо ${padNumber(index + 1, 2)})`,
      description: "Демонстрационное описание проблемы",
      solution_description: status === "Решена" ? "Демонстрационное решение" : "Решение в работе",
      comment: "Демонстрационный комментарий",
      system_id: task.systemId,
      owner_employee_id: task.responsibleId,
      client_id: task.clientId,
      class_id: builder.uuid("problem_classes", classIndex),
      status,
    });
    linkRows.push({
      id: builder.uuid("problem_object_links", `${index}-source`),
      tenant_id: tenant,
      ...createdAt(builder, task.date),
      problem_id: id,
      link_kind: "source",
      object_kind: "task",
      object_id: task.id,
      linked_at: instantAt(task.date, 12, 0),
      linked_by: task.authorId,
    });
    const solutionTask = builder.tasks[(index * 11 + 3) % builder.tasks.length];
    if (solutionTask !== undefined) {
      linkRows.push({
        id: builder.uuid("problem_object_links", `${index}-solution`),
        tenant_id: tenant,
        ...createdAt(builder, task.date),
        problem_id: id,
        link_kind: "solution",
        object_kind: "task",
        object_id: solutionTask.id,
        linked_at: instantAt(task.date, 13, 0),
        linked_by: task.responsibleId,
      });
    }
  }
  builder.addTable(
    "problems",
    ["id", "tenant_id", "created_at", "updated_at", "human_number", "number", "name", "description", "solution_description", "comment", "system_id", "owner_employee_id", "client_id", "class_id", "status"],
    [],
    rowsFor(["id", "tenant_id", "created_at", "updated_at", "human_number", "number", "name", "description", "solution_description", "comment", "system_id", "owner_employee_id", "client_id", "class_id", "status"], problemRows),
  );
  builder.addTable(
    "problem_object_links",
    ["id", "tenant_id", "created_at", "updated_at", "problem_id", "link_kind", "object_kind", "object_id", "linked_at", "linked_by"],
    [],
    rowsFor(["id", "tenant_id", "created_at", "updated_at", "problem_id", "link_kind", "object_kind", "object_id", "linked_at", "linked_by"], linkRows),
  );
}

