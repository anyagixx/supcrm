import { describe, expect, test } from "bun:test";
import { toUtcTimestamp } from "../../../data/src/foundation/index";
import {
  SCHEDULE_ATTENDANCE_LOG_MARKERS,
  SCHEDULE_ATTENDANCE_PERMISSIONS,
  SCHEDULE_PRESENCE_TYPES,
  ScheduleAttendanceError,
  createAttendanceBusinessTimePort,
  createInMemoryAttendanceEmployeePort,
  createInMemoryAttendanceStore,
  createScheduleAttendance,
  createSequentialAttendanceIdGenerator,
  isScheduleAttendanceError,
  type InMemoryAttendanceStore,
  type ScheduleAttendanceActor,
  type CreateWorkScheduleInput,
  type ScheduleAttendanceDependencies,
  type ScheduleDayInput,
  type ScheduleTimeInput,
} from "./index";

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const TENANT = "tenant-1";
const TENANT_2 = "tenant-2";
const EMP1 = "employee-1";
const EMP2 = "employee-2";
const EMP_ADMIN = "employee-admin";
const EMP_FINANCE = "employee-finance";
const NOW = "2026-11-28T09:00:00.000Z";
const MONTH = "2026-11";

function internalActor(
  employeeId: string,
  roles: readonly string[],
  permissions: readonly string[] = [],
  tenantId = TENANT,
): ScheduleAttendanceActor {
  return Object.freeze({
    id: `user-${employeeId}`,
    kind: "internal" as const,
    employerId: tenantId,
    employeeId,
    roles: Object.freeze([...roles]),
    permissions: Object.freeze([...permissions]),
  });
}

function clientActor(): ScheduleAttendanceActor {
  return Object.freeze({
    id: "client-user-1",
    kind: "client" as const,
    employerId: "counterparty-1",
    employeeId: null,
    roles: Object.freeze(["client_viewer"]),
    permissions: Object.freeze([]),
  });
}

const EMPLOYEE = internalActor(EMP1, ["executor"]);
const OTHER_EMPLOYEE = internalActor(EMP2, ["executor"]);
const MANAGER = internalActor(EMP2, ["manager"]);
const ADMIN = internalActor(EMP_ADMIN, ["administrator"]);
const FINANCE = internalActor(EMP_FINANCE, ["auditor"]);
const AD_HOC = internalActor(EMP1, ["executor"], ["attendance:write"]);
const TENANT_2_ADMIN = internalActor(
  EMP_ADMIN,
  ["administrator"],
  [],
  TENANT_2,
);

function presence(presenceType: string): ScheduleTimeInput {
  return { kind: "presence", presenceType };
}

function scheduleDays(): readonly ScheduleDayInput[] {
  return [
    {
      date: "2026-11-02",
      plannedArrival: "09:00",
      plannedDeparture: "18:00",
      actualArrival: "09:05",
      actualDeparture: "18:10",
    },
    {
      date: "2026-11-03",
      plannedArrival: "09:00",
      plannedDeparture: "17:00",
    },
    {
      date: "2026-11-04",
      plannedArrival: presence("Отпуск"),
      plannedDeparture: presence("Отпуск"),
      actualArrival: presence("Отпуск"),
      actualDeparture: presence("Отпуск"),
    },
    {
      date: "2026-11-05",
      plannedArrival: presence("Больничный"),
      plannedDeparture: presence("Больничный"),
    },
    {
      date: "2026-11-06",
      plannedArrival: presence("Выезд"),
      plannedDeparture: presence("Выезд"),
    },
    {
      date: "2026-11-07",
      plannedArrival: presence("Отгул"),
      plannedDeparture: presence("Отгул"),
    },
    {
      date: "2026-11-08",
      plannedArrival: presence("Удаленно"),
      plannedDeparture: presence("Удаленно"),
    },
  ];
}

interface Harness {
  readonly store: InMemoryAttendanceStore;
  readonly logs: string[];
  readonly service: ReturnType<typeof createScheduleAttendance>;
  readonly clock: { now: () => Date };
  readonly businessTime: ReturnType<typeof createAttendanceBusinessTimePort>;
  readonly setNow: (iso: string) => void;
}

function createHarness(): Harness {
  const logs: string[] = [];
  const logger = Object.freeze({
    info: (message: string) => {
      logs.push(message);
    },
  });
  let nowIso = NOW;
  const clock = Object.freeze({ now: () => new Date(nowIso) });
  const store = createInMemoryAttendanceStore({ logger });
  const businessTime = createAttendanceBusinessTimePort({
    timeZone: "Europe/Moscow",
    clock,
  });
  const dependencies: ScheduleAttendanceDependencies = {
    transactions: store,
    clock,
    logger,
    ids: createSequentialAttendanceIdGenerator("att"),
    employees: createInMemoryAttendanceEmployeePort([
      { employeeId: EMP1 },
      { employeeId: EMP2 },
      { employeeId: EMP_ADMIN },
      { employeeId: EMP_FINANCE },
    ]),
    businessTime,
  };
  return {
    store,
    logs,
    service: createScheduleAttendance(dependencies),
    clock,
    businessTime,
    setNow: (iso: string) => {
      nowIso = iso;
    },
  };
}

const CALENDAR_SEED: readonly (readonly [string, string, boolean])[] =
  Object.freeze([
    ["2026-11-01", "Воскресенье", false],
    ["2026-11-02", "Рабочий", true],
    ["2026-11-03", "Предпраздничный", true],
    ["2026-11-04", "Праздник", false],
    ["2026-11-05", "Рабочий", true],
    ["2026-11-06", "Рабочий", true],
    ["2026-11-07", "Суббота", false],
    ["2026-11-08", "Воскресенье", false],
    ["2026-11-09", "Рабочий", true],
    ["2026-11-10", "Рабочий", true],
  ]);

async function setup(): Promise<Harness> {
  const harness = createHarness();
  for (const [date, dayType, workingDay] of CALENDAR_SEED) {
    await harness.service.productionCalendar.upsertDay(ADMIN, {
      date,
      dayType,
      workingDay,
    });
  }
  harness.logs.length = 0;
  return harness;
}

async function expectError<TResult>(
  operation: Promise<TResult>,
  code: ScheduleAttendanceError["code"],
): Promise<ScheduleAttendanceError> {
  try {
    await operation;
  } catch (error) {
    if (!isScheduleAttendanceError(error)) {
      throw error;
    }
    expect(error.code).toBe(code);
    return error;
  }
  throw new Error(`Expected ${code} but the operation succeeded.`);
}

async function createBaseSchedule(harness: Harness) {
  return harness.service.schedules.create(ADMIN, {
    employeeId: EMP1,
    periodMonth: MONTH,
    sourceNumber: "000000001",
    sourceKey: "schedule-base",
    days: scheduleDays(),
  });
}

async function createSecondSchedule(harness: Harness) {
  return harness.service.schedules.create(ADMIN, {
    employeeId: EMP2,
    periodMonth: MONTH,
    sourceKey: "schedule-second",
    days: [
      {
        date: "2026-11-02",
        plannedArrival: "10:00",
        plannedDeparture: "19:00",
      },
    ],
  });
}

// ---------------------------------------------------------------------------
// Work schedule aggregate (V-M-027 scenario 1)
// ---------------------------------------------------------------------------

describe("work schedule aggregate", () => {
  test("records planned and actual times with the correct presence type", async () => {
    const harness = await setup();
    const result = await createBaseSchedule(harness);

    expect(result.changed).toBe(true);
    expect(result.history?.operation).toBe("create");
    expect(result.schedule.version).toBe(1n);
    expect(result.schedule.days).toHaveLength(7);

    const workingDay = result.schedule.days.find(
      (day) => day.date === "2026-11-02",
    );
    expect(workingDay).toBeDefined();
    expect(workingDay?.plannedArrival).toEqual({
      kind: "time",
      time: "09:00",
    });
    expect(workingDay?.plannedDeparture).toEqual({
      kind: "time",
      time: "18:00",
    });
    expect(workingDay?.actualArrival).toEqual({
      kind: "time",
      time: "09:05",
    });
    expect(workingDay?.actualDeparture).toEqual({
      kind: "time",
      time: "18:10",
    });
    expect(workingDay?.presenceType).toBeNull();

    const vacation = result.schedule.days.find(
      (day) => day.date === "2026-11-04",
    );
    expect(vacation?.presenceType).toBe("Отпуск");
    expect(vacation?.plannedArrival).toEqual({
      kind: "presence",
      presenceType: "Отпуск",
    });
    expect(vacation?.actualDeparture).toEqual({
      kind: "presence",
      presenceType: "Отпуск",
    });
  });

  test("accepts exactly the five canonical presence exception values", async () => {
    const harness = await setup();
    const result = await createBaseSchedule(harness);
    const seen = new Set(
      result.schedule.days
        .map((day) => day.presenceType)
        .filter((value): value is NonNullable<typeof value> => value !== null),
    );
    expect([...seen].sort()).toEqual([...SCHEDULE_PRESENCE_TYPES].sort());
  });

  test("rejects an ad-hoc presence value and a mixed-presence day", async () => {
    const harness = await setup();
    for (const invalid of ["Отсутствие", "Прогул", "Смена", "отпуск"]) {
      await expectError(
        harness.service.schedules.create(ADMIN, {
          employeeId: EMP1,
          periodMonth: MONTH,
          sourceKey: `bad-${invalid}`,
          days: [
            {
              date: "2026-11-02",
              plannedArrival: presence(invalid),
              plannedDeparture: presence(invalid),
            },
          ],
        }),
        "SCHEDULEATTENDANCE_INVALID_INPUT",
      );
    }
    await expectError(
      harness.service.schedules.create(ADMIN, {
        employeeId: EMP1,
        periodMonth: MONTH,
        sourceKey: "mixed-presence",
        days: [
          {
            date: "2026-11-02",
            plannedArrival: presence("Отпуск"),
            plannedDeparture: presence("Больничный"),
          },
        ],
      }),
      "SCHEDULEATTENDANCE_INVALID_INPUT",
    );
  });

  test("rejects malformed days, months, times and source numbers", async () => {
    const harness = await setup();
    const cases: readonly CreateWorkScheduleInput[] = [
      {
        employeeId: EMP1,
        periodMonth: MONTH,
        sourceKey: "dup-days",
        days: [
          { date: "2026-11-02", plannedArrival: "09:00", plannedDeparture: "18:00" },
          { date: "2026-11-02", plannedArrival: "09:00", plannedDeparture: "18:00" },
        ],
      },
      {
        employeeId: EMP1,
        periodMonth: MONTH,
        sourceKey: "outside-month",
        days: [
          { date: "2026-12-02", plannedArrival: "09:00", plannedDeparture: "18:00" },
        ],
      },
      {
        employeeId: EMP1,
        periodMonth: MONTH,
        sourceKey: "bad-time",
        days: [
          { date: "2026-11-02", plannedArrival: "9:00", plannedDeparture: "18:00" },
        ],
      },
      {
        employeeId: EMP1,
        periodMonth: "2026-13",
        sourceKey: "bad-month",
        days: [],
      },
      {
        employeeId: EMP1,
        periodMonth: MONTH,
        sourceNumber: "0000000001",
        sourceKey: "bad-number",
        days: [],
      },
    ];
    for (const input of cases) {
      await expectError(
        harness.service.schedules.create(ADMIN, input),
        "SCHEDULEATTENDANCE_INVALID_INPUT",
      );
    }
  });

  test("rejects an unknown employee reference", async () => {
    const harness = await setup();
    await expectError(
      harness.service.schedules.create(ADMIN, {
        employeeId: "missing-employee",
        periodMonth: MONTH,
        sourceKey: "missing-employee",
        days: [],
      }),
      "SCHEDULEATTENDANCE_UNKNOWN_REFERENCE",
    );
  });

  test("allows an employee to read only their own schedule and redacts internals", async () => {
    const harness = await setup();
    const created = await createBaseSchedule(harness);
    await createSecondSchedule(harness);

    const own = await harness.service.schedules.get(
      EMPLOYEE,
      created.schedule.id,
    );
    expect(own.employeeId).toBe(EMP1);
    expect(own.sourceKey).toBeNull();
    expect(own.redactedFields).toContain("sourceKey");
    expect(own.days).toHaveLength(7);

    const list = await harness.service.schedules.list(EMPLOYEE);
    expect(list).toHaveLength(1);
    expect(list[0]?.employeeId).toBe(EMP1);

    const second = await harness.service.schedules.list(OTHER_EMPLOYEE);
    expect(second).toHaveLength(1);
    expect(second[0]?.employeeId).toBe(EMP2);

    await expectError(
      harness.service.schedules.get(MANAGER, created.schedule.id),
      "SCHEDULEATTENDANCE_POLICY_VIOLATION",
    );
    await expectError(
      harness.service.schedules.get(TENANT_2_ADMIN, created.schedule.id),
      "SCHEDULEATTENDANCE_NOT_FOUND",
    );
  });

  test("enforces the dump's actual-field authority on self writes", async () => {
    const harness = await setup();
    const created = await createBaseSchedule(harness);

    const plannedOnly = scheduleDays().map((day) =>
      day.date === "2026-11-02"
        ? { ...day, plannedArrival: "08:30" }
        : day,
    );
    const updated = await harness.service.schedules.update(EMPLOYEE, {
      scheduleId: created.schedule.id,
      expectedVersion: created.schedule.version,
      patch: { days: plannedOnly },
    });
    expect(updated.changed).toBe(true);
    expect(updated.schedule.version).toBe(2n);
    expect(updated.schedule.days[0]?.plannedArrival).toEqual({
      kind: "time",
      time: "08:30",
    });

    const withActual = plannedOnly.map((day) =>
      day.date === "2026-11-02"
        ? { ...day, actualArrival: "10:00" }
        : day,
    );
    await expectError(
      harness.service.schedules.update(EMPLOYEE, {
        scheduleId: created.schedule.id,
        expectedVersion: 2,
        patch: { days: withActual },
      }),
      "SCHEDULEATTENDANCE_POLICY_VIOLATION",
    );

    await expectError(
      harness.service.schedules.create(EMPLOYEE, {
        periodMonth: MONTH,
        sourceKey: "self-actual",
        days: [
          {
            date: "2026-11-09",
            plannedArrival: "09:00",
            plannedDeparture: "18:00",
            actualArrival: "09:05",
          },
        ],
      }),
      "SCHEDULEATTENDANCE_POLICY_VIOLATION",
    );
  });

  test("a manager cannot edit another team's schedule without authorized scope", async () => {
    const harness = await setup();
    const created = await createBaseSchedule(harness);
    await expectError(
      harness.service.schedules.update(MANAGER, {
        scheduleId: created.schedule.id,
        expectedVersion: 1,
        patch: { periodMonth: "2026-11" },
      }),
      "SCHEDULEATTENDANCE_POLICY_VIOLATION",
    );
    await expectError(
      harness.service.schedules.softDelete(MANAGER, {
        scheduleId: created.schedule.id,
        expectedVersion: 1,
      }),
      "SCHEDULEATTENDANCE_POLICY_VIOLATION",
    );
  });

  test("returns a typed version conflict on a stale expected version", async () => {
    const harness = await setup();
    const created = await createBaseSchedule(harness);
    const updateInput = {
      scheduleId: created.schedule.id,
      expectedVersion: 1,
      patch: { sourceNumber: "000000002" },
    };
    await harness.service.schedules.update(ADMIN, updateInput);
    await expectError(
      harness.service.schedules.update(ADMIN, updateInput),
      "SCHEDULEATTENDANCE_VERSION_CONFLICT",
    );
  });

  test("appends one history snapshot per write and keeps soft-deleted history", async () => {
    const harness = await setup();
    const created = await createBaseSchedule(harness);
    const updated = await harness.service.schedules.update(ADMIN, {
      scheduleId: created.schedule.id,
      expectedVersion: 1,
      patch: { sourceNumber: "000000002" },
    });
    expect(updated.history?.operation).toBe("update");
    const deleted = await harness.service.schedules.softDelete(ADMIN, {
      scheduleId: created.schedule.id,
      expectedVersion: 2,
    });
    expect(deleted.history?.operation).toBe("soft-delete");
    expect(deleted.schedule.isDeleted).toBe(true);

    const history = await harness.service.schedules.history(
      ADMIN,
      created.schedule.id,
    );
    expect(history).toHaveLength(3);
    expect(history.map((entry) => entry.operation)).toEqual([
      "create",
      "update",
      "soft-delete",
    ]);
    expect(history.map((entry) => entry.sequence)).toEqual([1, 2, 3]);
    expect(history[0]?.before).toBeNull();
    expect(history[1]?.before?.kind).toBe("work-schedule");
    expect(history[2]?.after.kind).toBe("work-schedule");

    const live = await harness.service.schedules.list(ADMIN);
    expect(live).toHaveLength(0);
    const all = await harness.service.schedules.list(ADMIN, {
      includeDeleted: true,
    });
    expect(all).toHaveLength(1);
    expect(all[0]?.isDeleted).toBe(true);
  });

  test("upserts idempotently by source key and bumps the version on change", async () => {
    const harness = await setup();
    const input = {
      employeeId: EMP1,
      periodMonth: MONTH,
      sourceKey: "schedule-upsert",
      days: [
        {
          date: "2026-11-09",
          plannedArrival: "10:00",
          plannedDeparture: "19:00",
        } satisfies ScheduleDayInput,
      ],
    };
    const first = await harness.service.schedules.upsert(ADMIN, input);
    expect(first.created).toBe(true);
    expect(first.changed).toBe(true);
    expect(first.schedule.version).toBe(1n);
    expect(first.history?.operation).toBe("upsert");

    const replay = await harness.service.schedules.upsert(ADMIN, input);
    expect(replay.created).toBe(false);
    expect(replay.changed).toBe(false);
    expect(replay.history).toBeNull();
    expect(replay.schedule.version).toBe(1n);
    expect(harness.store.snapshot().schedules).toHaveLength(1);

    const changed = await harness.service.schedules.upsert(ADMIN, {
      ...input,
      days: [
        {
          date: "2026-11-09",
          plannedArrival: "10:30",
          plannedDeparture: "19:00",
        },
      ],
    });
    expect(changed.created).toBe(false);
    expect(changed.changed).toBe(true);
    expect(changed.schedule.version).toBe(2n);
    expect(changed.history?.operation).toBe("upsert");
    expect(harness.store.snapshot().schedules).toHaveLength(1);

    await expectError(
      harness.service.schedules.upsert(ADMIN, {
        ...input,
        employeeId: EMP2,
      }),
      "SCHEDULEATTENDANCE_DUPLICATE_SOURCE",
    );
  });
});

// ---------------------------------------------------------------------------
// Recorder-subordinate daily records
// ---------------------------------------------------------------------------

async function seedDailyWorkTime(harness: Harness) {
  return harness.service.attendance.upsertWorkTime(ADMIN, {
    employeeId: EMP1,
    workDate: "2026-11-02",
    plannedArrival: "09:00",
    plannedDeparture: "18:00",
    recorderId: "recorder-1",
    sourceKey: "work-time-1",
  });
}

async function seedDailyAttendance(harness: Harness) {
  return harness.service.attendance.upsertAttendance(ADMIN, {
    employeeId: EMP1,
    workDate: "2026-11-02",
    recorderId: "recorder-1",
    sourceKey: "attendance-1",
    events: [
      {
        at: toUtcTimestamp("2026-11-02T15:00:00.000Z"),
        presenceType: "Выход",
        presencePlaceId: "place-office",
      },
      {
        at: toUtcTimestamp("2026-11-02T06:00:00.000Z"),
        presenceType: "Вход",
        presencePlaceId: "place-office",
      },
      {
        at: toUtcTimestamp("2026-11-02T06:00:00.000Z"),
        presenceType: "Вход",
        presencePlaceId: "place-office",
      },
    ],
  });
}

describe("recorder-subordinate daily records", () => {
  test("writes one idempotent work-time record per employee/day", async () => {
    const harness = await setup();
    const first = await seedDailyWorkTime(harness);
    expect(first.created).toBe(true);
    expect(first.changed).toBe(true);
    expect(first.record.version).toBe(1n);
    expect(first.record.recorderId).toBe("recorder-1");
    expect(first.record.plannedArrival).toEqual({
      kind: "time",
      time: "09:00",
    });
    expect(first.history?.recordKind).toBe("daily-work-time");

    const replay = await seedDailyWorkTime(harness);
    expect(replay.created).toBe(false);
    expect(replay.changed).toBe(false);
    expect(replay.record.version).toBe(1n);
    expect(replay.history).toBeNull();
    expect(harness.store.snapshot().dailyWorkTime).toHaveLength(1);

    const changed = await harness.service.attendance.upsertWorkTime(ADMIN, {
      employeeId: EMP1,
      workDate: "2026-11-02",
      plannedArrival: "09:00",
      plannedDeparture: "17:00",
      recorderId: "recorder-1",
      sourceKey: "work-time-1",
    });
    expect(changed.changed).toBe(true);
    expect(changed.record.version).toBe(2n);
    expect(harness.store.snapshot().dailyWorkTime).toHaveLength(1);
    const history = harness.store
      .snapshot()
      .history.filter((entry) => entry.recordKind === "daily-work-time");
    expect(history).toHaveLength(2);

    await expectError(
      harness.service.attendance.upsertWorkTime(ADMIN, {
        employeeId: EMP1,
        workDate: "2026-11-02",
        plannedArrival: "09:00",
        plannedDeparture: "18:00",
        sourceKey: "work-time-other",
      }),
      "SCHEDULEATTENDANCE_DUPLICATE_SOURCE",
    );
  });

  test("aggregates presence events into one attendance record per day", async () => {
    const harness = await setup();
    const result = await seedDailyAttendance(harness);
    expect(result.created).toBe(true);
    expect(result.record.events).toHaveLength(2);
    expect(result.record.events.map((event) => event.presenceType)).toEqual([
      "Вход",
      "Выход",
    ]);
    expect(result.record.firstEntryTime).toBe("09:00");
    expect(result.record.lastExitTime).toBe("18:00");
    expect(harness.store.snapshot().dailyAttendance).toHaveLength(1);

    const replay = await seedDailyAttendance(harness);
    expect(replay.changed).toBe(false);
    expect(replay.record.version).toBe(1n);
    expect(harness.store.snapshot().dailyAttendance).toHaveLength(1);

    const changed = await harness.service.attendance.upsertAttendance(ADMIN, {
      employeeId: EMP1,
      workDate: "2026-11-02",
      recorderId: "recorder-1",
      sourceKey: "attendance-1",
      events: [
        {
          at: toUtcTimestamp("2026-11-02T06:00:00.000Z"),
          presenceType: "Вход",
          presencePlaceId: "place-office",
        },
        {
          at: toUtcTimestamp("2026-11-02T15:00:00.000Z"),
          presenceType: "Выход",
          presencePlaceId: "place-office",
        },
        {
          at: toUtcTimestamp("2026-11-02T12:00:00.000Z"),
          presenceType: "Спам",
          presencePlaceId: "place-office",
        },
      ],
    });
    expect(changed.changed).toBe(true);
    expect(changed.record.version).toBe(2n);

    await expectError(
      harness.service.attendance.upsertAttendance(ADMIN, {
        employeeId: EMP1,
        workDate: "2026-11-02",
        sourceKey: "attendance-other",
        events: [],
      }),
      "SCHEDULEATTENDANCE_DUPLICATE_SOURCE",
    );
  });

  test("validates the business day, the canonical event type and the calendar-day authority", async () => {
    const harness = await setup();
    await expectError(
      harness.service.attendance.upsertAttendance(ADMIN, {
        employeeId: EMP1,
        workDate: "2026-11-02",
        sourceKey: "wrong-day",
        events: [
          {
            at: toUtcTimestamp("2026-11-02T22:00:00.000Z"),
            presenceType: "Вход",
            presencePlaceId: "place-office",
          },
        ],
      }),
      "SCHEDULEATTENDANCE_INVALID_INPUT",
    );
    await expectError(
      harness.service.attendance.upsertAttendance(ADMIN, {
        employeeId: EMP1,
        workDate: "2026-11-02",
        sourceKey: "bad-event",
        events: [
          {
            at: toUtcTimestamp("2026-11-02T06:00:00.000Z"),
            presenceType: "Обед",
            presencePlaceId: "place-office",
          },
        ],
      }),
      "SCHEDULEATTENDANCE_INVALID_INPUT",
    );
    await expectError(
      harness.service.attendance.upsertWorkTime(ADMIN, {
        employeeId: "missing-employee",
        workDate: "2026-11-02",
        plannedArrival: "09:00",
        plannedDeparture: "18:00",
        sourceKey: "missing-work-time",
      }),
      "SCHEDULEATTENDANCE_UNKNOWN_REFERENCE",
    );
  });

  test("restricts daily-record writes to full rights and redacts self reads", async () => {
    const harness = await setup();
    await seedDailyWorkTime(harness);
    await seedDailyAttendance(harness);

    await expectError(
      harness.service.attendance.upsertWorkTime(EMPLOYEE, {
        workDate: "2026-11-02",
        plannedArrival: "09:00",
        plannedDeparture: "18:00",
        sourceKey: "self-work-time",
      }),
      "SCHEDULEATTENDANCE_POLICY_VIOLATION",
    );

    const workTime = await harness.service.attendance.getWorkTime(EMPLOYEE, {
      workDate: "2026-11-02",
    });
    expect(workTime?.recorderId).toBeNull();
    expect(workTime?.recordedByActorId).toBeNull();
    expect(workTime?.sourceKey).toBeNull();
    expect(workTime?.redactedFields).toContain("recorderId");

    const attendance = await harness.service.attendance.getAttendance(
      EMPLOYEE,
      { workDate: "2026-11-02" },
    );
    expect(attendance?.firstEntryTime).toBe("09:00");
    expect(attendance?.events[0]?.presencePlaceId).toBeNull();
    expect(attendance?.recorderId).toBeNull();

    const privileged = await harness.service.attendance.getWorkTime(FINANCE, {
      employeeId: EMP1,
      workDate: "2026-11-02",
    });
    expect(privileged?.recorderId).toBe("recorder-1");

    await expectError(
      harness.service.attendance.getWorkTime(MANAGER, {
        employeeId: EMP1,
        workDate: "2026-11-02",
      }),
      "SCHEDULEATTENDANCE_POLICY_VIOLATION",
    );
  });

  test("lists daily records for the range in business-day order", async () => {
    const harness = await setup();
    await seedDailyWorkTime(harness);
    await harness.service.attendance.upsertWorkTime(ADMIN, {
      employeeId: EMP1,
      workDate: "2026-11-03",
      plannedArrival: "09:00",
      plannedDeparture: "17:00",
      sourceKey: "work-time-2",
    });
    const records = await harness.service.attendance.listWorkTime(ADMIN, {
      employeeId: EMP1,
      from: "2026-11-01",
      to: "2026-11-10",
    });
    expect(records.map((record) => record.workDate)).toEqual([
      "2026-11-02",
      "2026-11-03",
    ]);
  });
});

// ---------------------------------------------------------------------------
// Production calendar and billing exclusion (V-M-027 scenario 2)
// ---------------------------------------------------------------------------

describe("production calendar", () => {
  test("resolves working, shortened and non-working days", async () => {
    const harness = await setup();
    const working = await harness.service.productionCalendar.resolveDay(
      ADMIN,
      "2026-11-02",
    );
    expect(working.workingDay).toBe(true);
    expect(working.shortened).toBe(false);
    expect(working.nonWorking).toBe(false);
    expect(working.month).toBe(11);
    expect(working.quarter).toBe(4);
    expect(working.year).toBe(2026);
    expect(working.week).toMatch(/^\d+ \(2026-11-02 - 2026-11-08\)$/);

    const shortened = await harness.service.productionCalendar.resolveDay(
      ADMIN,
      "2026-11-03",
    );
    expect(shortened.workingDay).toBe(true);
    expect(shortened.shortened).toBe(true);
    expect(shortened.dayType).toBe("Предпраздничный");

    const holiday = await harness.service.productionCalendar.resolveDay(
      ADMIN,
      "2026-11-04",
    );
    expect(holiday.workingDay).toBe(false);
    expect(holiday.nonWorking).toBe(true);
    expect(holiday.dayType).toBe("Праздник");

    const saturday = await harness.service.productionCalendar.resolveDay(
      ADMIN,
      "2026-11-07",
    );
    expect(saturday.workingDay).toBe(false);
    expect(saturday.dayType).toBe("Суббота");
  });

  test("resolves a complete range and fails closed on a calendar gap", async () => {
    const harness = await setup();
    const days = await harness.service.productionCalendar.resolveRange(
      ADMIN,
      { from: "2026-11-02", to: "2026-11-08" },
    );
    expect(days).toHaveLength(7);
    expect(days.map((day) => day.date)).toEqual([
      "2026-11-02",
      "2026-11-03",
      "2026-11-04",
      "2026-11-05",
      "2026-11-06",
      "2026-11-07",
      "2026-11-08",
    ]);
    await expectError(
      harness.service.productionCalendar.resolveDay(ADMIN, "2026-12-01"),
      "SCHEDULEATTENDANCE_CALENDAR_INCOMPLETE",
    );
    await expectError(
      harness.service.productionCalendar.resolveRange(ADMIN, {
        from: "2026-11-02",
        to: "2026-12-01",
      }),
      "SCHEDULEATTENDANCE_CALENDAR_INCOMPLETE",
    );
    await expectError(
      harness.service.productionCalendar.resolveRange(ADMIN, {
        from: "2026-11-08",
        to: "2026-11-02",
      }),
      "SCHEDULEATTENDANCE_INVALID_INPUT",
    );
    expect(
      await harness.service.productionCalendar.getDay(ADMIN, "2026-12-01"),
    ).toBeNull();
  });

  test("validates day types through the canonical M-014 catalogue and requires full rights", async () => {
    const harness = await setup();
    await expectError(
      harness.service.productionCalendar.upsertDay(ADMIN, {
        date: "2026-11-11",
        dayType: "Выходной",
        workingDay: false,
      }),
      "SCHEDULEATTENDANCE_INVALID_INPUT",
    );
    await expectError(
      harness.service.productionCalendar.upsertDay(EMPLOYEE, {
        date: "2026-11-11",
        dayType: "Рабочий",
        workingDay: true,
      }),
      "SCHEDULEATTENDANCE_POLICY_VIOLATION",
    );
    const first = await harness.service.productionCalendar.upsertDay(ADMIN, {
      date: "2026-11-11",
      dayType: "Рабочий",
      workingDay: true,
    });
    expect(first.created).toBe(true);
    const replay = await harness.service.productionCalendar.upsertDay(
      ADMIN,
      { date: "2026-11-11", dayType: "Рабочий", workingDay: true },
    );
    expect(replay.created).toBe(false);
    expect(replay.changed).toBe(false);
    await expectError(
      harness.service.productionCalendar.upsertDay(ADMIN, {
        date: "2026-11-11",
        dayType: "Рабочий",
        workingDay: true,
        expectedVersion: 7,
      }),
      "SCHEDULEATTENDANCE_VERSION_CONFLICT",
    );
  });

  test("billing excludes every non-working production-calendar day", async () => {
    const harness = await setup();
    const billing = await harness.service.productionCalendar.queryBilling(
      FINANCE,
      { from: "2026-11-02", to: "2026-11-08" },
    );
    expect(billing.billableDays.map((day) => day.date)).toEqual([
      "2026-11-02",
      "2026-11-03",
      "2026-11-05",
      "2026-11-06",
    ]);
    expect(billing.excludedDays.map((day) => day.date)).toEqual([
      "2026-11-04",
      "2026-11-07",
      "2026-11-08",
    ]);
    expect(billing.billableDayCount).toBe(4);
    expect(billing.excludedDayCount).toBe(3);
    expect(
      billing.billableDays.some((day) => day.dayType === "Праздник"),
    ).toBe(false);
    expect(
      billing.billableDays.some((day) => day.date === "2026-11-07"),
    ).toBe(false);

    const billable = await harness.service.productionCalendar.listBillableDays(
      FINANCE,
      { from: "2026-11-02", to: "2026-11-08" },
    );
    expect(billable).toHaveLength(4);
    expect(
      await harness.service.productionCalendar.countBillableDays(FINANCE, {
        from: "2026-11-02",
        to: "2026-11-08",
      }),
    ).toBe(4);

    await expectError(
      harness.service.productionCalendar.queryBilling(EMPLOYEE, {
        from: "2026-11-02",
        to: "2026-11-08",
      }),
      "SCHEDULEATTENDANCE_POLICY_VIOLATION",
    );
  });

  test("exposes the actor-less billing calendar port for M-031", async () => {
    const harness = await setup();
    const dates = await harness.service.billingCalendar.listBillableDates(
      TENANT,
      "2026-11-02",
      "2026-11-08",
    );
    expect(dates).toEqual([
      "2026-11-02",
      "2026-11-03",
      "2026-11-05",
      "2026-11-06",
    ]);
    expect(
      await harness.service.billingCalendar.countBillableDays(
        TENANT,
        "2026-11-02",
        "2026-11-08",
      ),
    ).toBe(4);
    expect(
      await harness.service.billingCalendar.isWorkingDay(TENANT, "2026-11-04"),
    ).toBe(false);
    expect(
      await harness.service.billingCalendar.isWorkingDay(TENANT, "2026-11-02"),
    ).toBe(true);
    await expectError(
      harness.service.billingCalendar.isWorkingDay(TENANT, "2026-12-01"),
      "SCHEDULEATTENDANCE_CALENDAR_INCOMPLETE",
    );
  });
});

// ---------------------------------------------------------------------------
// Presence report
// ---------------------------------------------------------------------------

describe("presence report", () => {
  test("combines schedule, daily records and the billing exclusion flag", async () => {
    const harness = await setup();
    const schedule = await createBaseSchedule(harness);
    await seedDailyWorkTime(harness);
    await seedDailyAttendance(harness);

    const report = await harness.service.presenceReport.report(FINANCE, {
      employeeId: EMP1,
      from: "2026-11-02",
      to: "2026-11-08",
    });
    expect(report.days).toHaveLength(7);
    expect(report.billableDayCount).toBe(4);
    expect(report.excludedDayCount).toBe(3);

    const working = report.days.find((day) => day.date === "2026-11-02");
    expect(working?.billable).toBe(true);
    expect(working?.scheduled?.plannedArrival).toEqual({
      kind: "time",
      time: "09:00",
    });
    expect(working?.workTime?.plannedDeparture).toEqual({
      kind: "time",
      time: "18:00",
    });
    expect(working?.attendance?.firstEntryTime).toBe("09:00");
    expect(working?.attendance?.lastExitTime).toBe("18:00");

    const holiday = report.days.find((day) => day.date === "2026-11-04");
    expect(holiday?.dayType).toBe("Праздник");
    expect(holiday?.billable).toBe(false);
    expect(holiday?.billingExcluded).toBe(true);
    expect(holiday?.scheduled?.presenceType).toBe("Отпуск");

    expect(
      await harness.service.presenceReport.report(EMPLOYEE, {
        from: "2026-11-02",
        to: "2026-11-02",
      }),
    ).toMatchObject({ employeeId: EMP1 });

    await expectError(
      harness.service.presenceReport.report(MANAGER, {
        employeeId: EMP1,
        from: "2026-11-02",
        to: "2026-11-02",
      }),
      "SCHEDULEATTENDANCE_POLICY_VIOLATION",
    );

    expect(schedule.schedule.employeeId).toBe(EMP1);
  });
});

// ---------------------------------------------------------------------------
// Authorization, isolation, markers and business time
// ---------------------------------------------------------------------------

describe("authorization and observability", () => {
  test("rejects ad-hoc permissions and accepts only the canonical vocabulary", async () => {
    const harness = await setup();
    await expectError(
      harness.service.schedules.list(AD_HOC),
      "SCHEDULEATTENDANCE_POLICY_VIOLATION",
    );
    await expectError(
      harness.service.productionCalendar.resolveDay(AD_HOC, "2026-11-02"),
      "SCHEDULEATTENDANCE_POLICY_VIOLATION",
    );
    expect(SCHEDULE_ATTENDANCE_PERMISSIONS).toHaveLength(13);
    expect(
      await harness.service.productionCalendar.resolveDay(
        internalActor(EMP1, ["viewer"], ["task:read"]),
        "2026-11-02",
      ),
    ).toMatchObject({ date: "2026-11-02" });
  });

  test("never exposes internal attendance to a client actor", async () => {
    const harness = await setup();
    const client = clientActor();
    const errors = await Promise.all([
      expectError(
        harness.service.schedules.list(client),
        "SCHEDULEATTENDANCE_POLICY_VIOLATION",
      ),
      expectError(
        harness.service.schedules.get(client, "schedule-base"),
        "SCHEDULEATTENDANCE_POLICY_VIOLATION",
      ),
      expectError(
        harness.service.attendance.listWorkTime(client, {
          employeeId: EMP1,
          from: "2026-11-02",
          to: "2026-11-02",
        }),
        "SCHEDULEATTENDANCE_POLICY_VIOLATION",
      ),
      expectError(
        harness.service.attendance.getAttendance(client, {
          employeeId: EMP1,
          workDate: "2026-11-02",
        }),
        "SCHEDULEATTENDANCE_POLICY_VIOLATION",
      ),
      expectError(
        harness.service.productionCalendar.queryBilling(client, {
          from: "2026-11-02",
          to: "2026-11-02",
        }),
        "SCHEDULEATTENDANCE_POLICY_VIOLATION",
      ),
      expectError(
        harness.service.presenceReport.report(client, {
          employeeId: EMP1,
          from: "2026-11-02",
          to: "2026-11-02",
        }),
        "SCHEDULEATTENDANCE_POLICY_VIOLATION",
      ),
    ]);
    for (const error of errors) {
      expect(error.message).not.toContain(EMP1);
      expect(error.message).not.toContain("09:00");
    }
  });

  test("emits the required markers and never logs attendance payloads", async () => {
    const harness = await setup();
    harness.logs.length = 0;
    await harness.service.schedules.upsert(ADMIN, {
      employeeId: EMP1,
      periodMonth: MONTH,
      sourceKey: "schedule-log",
      days: [
        {
          date: "2026-11-09",
          plannedArrival: "10:00",
          plannedDeparture: "19:00",
        },
      ],
    });
    await harness.service.productionCalendar.resolveDay(ADMIN, "2026-11-02");
    await harness.service.attendance.upsertWorkTime(ADMIN, {
      employeeId: EMP1,
      workDate: "2026-11-09",
      plannedArrival: "10:00",
      plannedDeparture: "19:00",
      recorderId: "recorder-secret",
      sourceKey: "work-time-log",
    });
    await harness.service.attendance.upsertAttendance(ADMIN, {
      employeeId: EMP1,
      workDate: "2026-11-09",
      recorderId: "recorder-secret",
      sourceKey: "attendance-log",
      events: [
        {
          at: toUtcTimestamp("2026-11-09T06:00:00.000Z"),
          presenceType: "Вход",
          presencePlaceId: "place-secret",
        },
      ],
    });
    await harness.service.presenceReport.report(FINANCE, {
      employeeId: EMP1,
      from: "2026-11-02",
      to: "2026-11-03",
    });
    await harness.service.productionCalendar.queryBilling(FINANCE, {
      from: "2026-11-02",
      to: "2026-11-03",
    });

    const text = harness.logs.join("\n");
    expect(text).toContain(SCHEDULE_ATTENDANCE_LOG_MARKERS.validateDay);
    expect(text).toContain(SCHEDULE_ATTENDANCE_LOG_MARKERS.resolveDay);
    expect(text).toContain(SCHEDULE_ATTENDANCE_LOG_MARKERS.upsertWorkTime);
    expect(text).toContain(SCHEDULE_ATTENDANCE_LOG_MARKERS.upsertAttendance);
    expect(text).toContain(SCHEDULE_ATTENDANCE_LOG_MARKERS.billingExclusion);
    expect(text).toContain(SCHEDULE_ATTENDANCE_LOG_MARKERS.presenceReport);
    expect(text).not.toContain(EMP1);
    expect(text).not.toContain("09:00");
    expect(text).not.toContain("10:00");
    expect(text).not.toContain("Отпуск");
    expect(text).not.toContain("recorder-secret");
    expect(text).not.toContain("place-secret");
  });

  test("resolves business days in the injected time zone", async () => {
    const harness = await createHarness();
    expect(
      harness.businessTime.toBusinessDate(
        toUtcTimestamp("2026-11-02T22:30:00.000Z"),
      ),
    ).toBe("2026-11-03");
    expect(harness.businessTime.toZonedParts(
      toUtcTimestamp("2026-11-02T06:00:00.000Z"),
    )).toMatchObject({ hour: 9, minute: 0, isoDate: "2026-11-02" });
    expect(harness.businessTime.timeZone).toBe("Europe/Moscow");
  });
});
