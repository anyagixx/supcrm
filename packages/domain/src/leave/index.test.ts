import { describe, expect, test } from "bun:test";
import {
  LEAVE_KINDS,
  LEAVE_LOG_MARKERS,
  LEAVE_PERMISSIONS,
  LEAVE_REQUEST_STATUSES,
  LEAVE_STATUS_TRANSITIONS,
  LeaveManagementError,
  calculateAccruedLeaveDays,
  calculatePayableLeaveDays,
  createInMemoryLeaveCalendarPort,
  createInMemoryLeaveEmployeePort,
  createInMemoryLeaveNotificationDelivery,
  createInMemoryLeaveStore,
  createInMemoryLeaveWorkTimePort,
  createLeaveManagement,
  createSequentialLeaveIdGenerator,
  isLeaveManagementError,
  resolveLeaveCalculationYearStart,
  type InMemoryLeaveCalendarRecord,
  type InMemoryLeaveStore,
  type CreateLeaveRequestInput,
  type LeaveActor,
  type LeaveManagementDependencies,
} from "./index";

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const TENANT = "tenant-1";
const TENANT_2 = "tenant-2";
const EMP1 = "employee-1";
const EMP2 = "employee-2";
const EMP3 = "employee-3";
const EMP_ADMIN = "employee-admin";
const EMP_FINANCE = "employee-finance";
const NOW = "2026-11-28T09:00:00.000Z";
const AS_OF = "2026-11-28";
const CALENDAR_FROM = "2025-01-01";
const CALENDAR_TO = "2027-12-31";

const HOLIDAYS: ReadonlySet<string> = new Set([
  "2025-12-31",
  "2026-01-01",
  "2026-01-02",
  "2026-01-03",
  "2026-01-07",
  "2026-02-23",
  "2026-03-08",
  "2026-05-01",
  "2026-05-09",
  "2026-06-12",
  "2026-11-04",
]);

function internalActor(
  employeeId: string,
  roles: readonly string[],
  permissions: readonly string[] = [],
  tenantId = TENANT,
): LeaveActor {
  return Object.freeze({
    id: `user-${employeeId}`,
    kind: "internal" as const,
    employerId: tenantId,
    employeeId,
    roles: Object.freeze([...roles]),
    permissions: Object.freeze([...permissions]),
  });
}

function clientActor(): LeaveActor {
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
const APPROVER = internalActor(EMP2, ["manager"]);
const OTHER_EMPLOYEE = internalActor(EMP3, ["executor"]);
const ADMIN = internalActor(EMP_ADMIN, ["administrator"]);
const FINANCE = internalActor(EMP_FINANCE, ["auditor"]);
const AD_HOC = internalActor(EMP1, ["executor"], ["leave:approve"]);
const TENANT_2_EMPLOYEE = internalActor(EMP1, ["executor"], [], TENANT_2);

function nextDay(date: string): string {
  return new Date(Date.parse(`${date}T00:00:00.000Z`) + 86_400_000)
    .toISOString()
    .slice(0, 10);
}

function buildCalendar(tenantId: string): InMemoryLeaveCalendarRecord[] {
  const records: InMemoryLeaveCalendarRecord[] = [];
  let cursor = CALENDAR_FROM;
  while (cursor <= CALENDAR_TO) {
    const weekday = new Date(`${cursor}T00:00:00.000Z`).getUTCDay();
    let dayType = "Рабочий";
    let workingDay = true;
    if (weekday === 6) {
      dayType = "Суббота";
      workingDay = false;
    } else if (weekday === 0) {
      dayType = "Воскресенье";
      workingDay = false;
    }
    if (HOLIDAYS.has(cursor)) {
      dayType = "Праздник";
      workingDay = false;
    }
    records.push({ tenantId, date: cursor, dayType, workingDay });
    cursor = nextDay(cursor);
  }
  return records;
}

function buildWorkTime(): readonly {
  readonly tenantId: string;
  readonly employeeId: string;
  readonly date: string;
  readonly minutes: number;
}[] {
  const records: {
    readonly tenantId: string;
    readonly employeeId: string;
    readonly date: string;
    readonly minutes: number;
  }[] = [];
  let cursor = "2026-11-01";
  while (cursor <= "2026-12-31") {
    const weekday = new Date(`${cursor}T00:00:00.000Z`).getUTCDay();
    if (weekday !== 0 && weekday !== 6) {
      records.push({
        tenantId: TENANT,
        employeeId: EMP1,
        date: cursor,
        minutes: 480,
      });
    }
    cursor = nextDay(cursor);
  }
  return records;
}

interface Harness {
  readonly store: InMemoryLeaveStore;
  readonly logs: string[];
  readonly service: ReturnType<typeof createLeaveManagement>;
  readonly delivery: ReturnType<typeof createInMemoryLeaveNotificationDelivery>;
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
  const store = createInMemoryLeaveStore({ logger });
  const delivery = createInMemoryLeaveNotificationDelivery();
  const dependencies: LeaveManagementDependencies = {
    transactions: store,
    clock,
    logger,
    ids: createSequentialLeaveIdGenerator("leave"),
    employees: createInMemoryLeaveEmployeePort([
      { employeeId: EMP1, hireDate: "2025-12-01", leaveApproverId: EMP2 },
      { employeeId: EMP2, hireDate: "2024-03-10", leaveApproverId: EMP_ADMIN },
      { employeeId: EMP3, hireDate: "2026-01-10", leaveApproverId: EMP_ADMIN },
      { employeeId: EMP_ADMIN, hireDate: "2023-05-01", leaveApproverId: null },
      { employeeId: EMP_FINANCE, hireDate: "2022-02-01", leaveApproverId: null },
    ]),
    calendar: createInMemoryLeaveCalendarPort([
      ...buildCalendar(TENANT),
      ...buildCalendar(TENANT_2),
    ]),
    workTime: createInMemoryLeaveWorkTimePort(buildWorkTime()),
    delivery: delivery.port,
    settings: {
      annualLeaveDays: 28,
      revocationRecipients: [
        { kind: "configured", ref: "user-head" },
        { kind: "configured", ref: "user-hr" },
      ],
      upcomingHorizonDays: 30,
    },
  };
  return {
    store,
    logs,
    service: createLeaveManagement(dependencies),
    delivery,
    setNow: (iso: string) => {
      nowIso = iso;
    },
  };
}

async function setup(): Promise<Harness> {
  const harness = createHarness();
  harness.logs.length = 0;
  return harness;
}

async function expectError<TResult>(
  operation: Promise<TResult>,
  code: LeaveManagementError["code"],
): Promise<LeaveManagementError> {
  try {
    await operation;
  } catch (error) {
    if (!isLeaveManagementError(error)) {
      throw error;
    }
    expect(error.code).toBe(code);
    return error;
  }
  throw new Error(`Expected ${code} but the operation succeeded.`);
}

async function createRequest(
  harness: Harness,
  actor: LeaveActor = EMPLOYEE,
  overrides: Partial<{
    employeeId: string;
    leaveKind: string;
    startDate: string;
    endDate: string;
    reason: string | null;
    sourceKey: string;
  }> = {},
) {
  const input: CreateLeaveRequestInput = {
    leaveKind: overrides.leaveKind ?? "Оплачиваемый",
    startDate: overrides.startDate ?? "2026-12-01",
    endDate: overrides.endDate ?? "2026-12-14",
    reason: overrides.reason ?? "family trip",
    ...(overrides.employeeId === undefined
      ? {}
      : { employeeId: overrides.employeeId }),
    ...(overrides.sourceKey === undefined
      ? {}
      : { sourceKey: overrides.sourceKey }),
  };
  return harness.service.requests.create(actor, input);
}

/** EMP1 leave inside the 2025-12-01..2026-12-01 calculation year. */
async function approvedInYear(harness: Harness) {
  const created = await createRequest(harness, EMPLOYEE, {
    startDate: "2026-11-02",
    endDate: "2026-11-15",
  });
  return harness.service.requests.approve(APPROVER, {
    requestId: created.request.id,
    expectedVersion: created.request.version,
  });
}

/** EMP3 leave inside the 2026-01-10..2027-01-10 calculation year with a future start. */
async function approvedRevocable(harness: Harness) {
  const created = await createRequest(harness, OTHER_EMPLOYEE, {
    startDate: "2026-12-07",
    endDate: "2026-12-20",
  });
  return harness.service.requests.approve(ADMIN, {
    requestId: created.request.id,
    expectedVersion: created.request.version,
  });
}

// ---------------------------------------------------------------------------
// Canonical values, day count and calendar (V-M-028 scenario 3)
// ---------------------------------------------------------------------------

describe("leave request aggregate", () => {
  test("accepts exactly the two canonical leave kinds", async () => {
    const harness = await setup();
    for (const [index, kind] of LEAVE_KINDS.entries()) {
      const created = await harness.service.requests.create(EMPLOYEE, {
        leaveKind: kind,
        startDate: "2026-12-01",
        endDate: "2026-12-02",
        sourceKey: `kind-${index}`,
      });
      expect(created.request.leaveKind).toBe(kind);
    }
    const error = await expectError(
      harness.service.requests.create(EMPLOYEE, {
        leaveKind: "Отгул",
        startDate: "2026-12-01",
        endDate: "2026-12-02",
      }),
      "LEAVEMANAGEMENT_INVALID_INPUT",
    );
    expect(error.field).toBe("leaveKind");
  });

  test("stores inclusive calendar days and projects production-calendar working days", async () => {
    const harness = await setup();
    const created = await createRequest(harness);
    // 2026-12-01 .. 2026-12-14 is 14 inclusive calendar days (dump day count).
    expect(created.request.dayCount).toBe(14);
    const sheet = await harness.service.sheets.sheet(ADMIN, {
      from: "2026-12-01",
      to: "2026-12-31",
    });
    expect(sheet.employees.length).toBe(1);
    const period = sheet.employees[0]?.periods[0];
    expect(period?.dayCount).toBe(14);
    // Two weekends and no holiday: the working-day projection is 10.
    expect(period?.workingDayCount).toBe(10);
    expect(period?.status).toBe("approval");
  });

  test("fails closed when the production calendar does not cover the request", async () => {
    const harness = await setup();
    const error = await expectError(
      createRequest(harness, EMPLOYEE, {
        startDate: "2028-01-03",
        endDate: "2028-01-05",
      }),
      "LEAVEMANAGEMENT_CALENDAR_INCOMPLETE",
    );
    expect(error.field).toBe("date");
  });

  test("rejects malformed dates, inverted ranges and unknown employees", async () => {
    const harness = await setup();
    await expectError(
      harness.service.requests.create(EMPLOYEE, {
        leaveKind: "Оплачиваемый",
        startDate: "2026-12-10",
        endDate: "2026-12-01",
      }),
      "LEAVEMANAGEMENT_INVALID_INPUT",
    );
    await expectError(
      harness.service.requests.create(EMPLOYEE, {
        leaveKind: "Оплачиваемый",
        startDate: "2026-02-30",
        endDate: "2026-03-01",
      }),
      "LEAVEMANAGEMENT_INVALID_INPUT",
    );
    await expectError(
      harness.service.requests.create(ADMIN, {
        employeeId: "employee-missing",
        leaveKind: "Оплачиваемый",
        startDate: "2026-12-01",
        endDate: "2026-12-02",
      }),
      "LEAVEMANAGEMENT_UNKNOWN_REFERENCE",
    );
  });

  test("soft deletes an open request and blocks a duplicate source key", async () => {
    const harness = await setup();
    const created = await createRequest(harness, EMPLOYEE, {
      sourceKey: "migration-1",
    });
    await expectError(
      harness.service.requests.create(EMPLOYEE, {
        leaveKind: "Оплачиваемый",
        startDate: "2026-12-01",
        endDate: "2026-12-02",
        sourceKey: "migration-1",
      }),
      "LEAVEMANAGEMENT_DUPLICATE_SOURCE",
    );
    const deleted = await harness.service.requests.softDelete(ADMIN, {
      requestId: created.request.id,
      expectedVersion: created.request.version,
    });
    expect(deleted.request.isDeleted).toBe(true);
    await expectError(
      harness.service.requests.get(EMPLOYEE, created.request.id),
      "LEAVEMANAGEMENT_NOT_FOUND",
    );
    const listed = await harness.service.requests.list(ADMIN, {
      includeDeleted: true,
    });
    expect(listed.length).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// Approval, rejection and revocation (V-M-028 scenarios 1 and 2)
// ---------------------------------------------------------------------------

describe("approval flow and balance ledger", () => {
  test("approval posts the capped movement and one notification", async () => {
    const harness = await setup();
    const created = await createRequest(harness);
    expect(created.request.status).toBe("approval");
    expect(created.request.acceptedDays).toBe(28);
    const approved = await harness.service.requests.approve(APPROVER, {
      requestId: created.request.id,
      expectedVersion: created.request.version,
    });
    expect(approved.request.status).toBe("approved");
    expect(approved.request.version).toBe(2n);
    expect(approved.movement.kind).toBe("leave");
    expect(approved.movement.days).toBe(14);
    expect(approved.movement.payableDays).toBe(14);
    expect(approved.movement.period).toBe("2026-12-01");
    expect(approved.movement.reversalOfId).toBeNull();
    expect(approved.insufficiency).toBeNull();
    expect(approved.balanceAfter.availableDays).toBe(14);
    expect(approved.notification.kind).toBe("leave-approved");
    expect(approved.notification.recipients).toEqual([
      { kind: "employee", ref: EMP1 },
    ]);
    expect(harness.delivery.deliveries.length).toBe(1);
    const snapshot = harness.store.snapshot();
    expect(snapshot.movements.length).toBe(1);
    expect(snapshot.notifications.length).toBe(1);
    const history = await harness.service.requests.history(ADMIN, created.request.id);
    expect(history.map((entry) => entry.operation)).toEqual([
      "create",
      "approve",
    ]);
    expect(history[1]?.before?.status).toBe("approval");
    expect(history[1]?.after.status).toBe("approved");
  });

  test("rejection writes no movement and no notification", async () => {
    const harness = await setup();
    const created = await createRequest(harness);
    const rejected = await harness.service.requests.reject(APPROVER, {
      requestId: created.request.id,
      expectedVersion: created.request.version,
    });
    expect(rejected.request.status).toBe("rejected");
    expect(harness.store.snapshot().movements.length).toBe(0);
    expect(harness.delivery.deliveries.length).toBe(0);
    const balance = await harness.service.balances.calculate(EMPLOYEE);
    expect(balance.usedDays).toBe(0);
    expect(balance.availableDays).toBe(28);
  });

  test("revocation reverses the movement and keeps every history row", async () => {
    const harness = await setup();
    const before = await harness.service.balances.calculate(ADMIN, {
      employeeId: EMP3,
    });
    const approved = await approvedRevocable(harness);
    const afterApprove = await harness.service.balances.calculate(ADMIN, {
      employeeId: EMP3,
    });
    expect(afterApprove.availableDays).toBe(before.availableDays - 14);
    const original = harness.store.snapshot().movements[0];
    expect(original?.payableDays).toBe(14);
    const revoked = await harness.service.requests.revoke(OTHER_EMPLOYEE, {
      requestId: approved.request.id,
      expectedVersion: approved.request.version,
    });
    expect(revoked.request.status).toBe("revoked");
    expect(revoked.reversal).not.toBeNull();
    expect(revoked.reversal?.kind).toBe("reversal");
    expect(revoked.reversal?.days).toBe(-14);
    expect(revoked.reversal?.payableDays).toBe(-14);
    expect(revoked.reversal?.reversalOfId).toBe(original?.id);
    expect(revoked.balanceAfter.availableDays).toBe(before.availableDays);
    expect(revoked.notification.kind).toBe("leave-revoked");
    expect(revoked.notification.recipients).toEqual([
      { kind: "configured", ref: "user-head" },
      { kind: "configured", ref: "user-hr" },
    ]);
    const snapshot = harness.store.snapshot();
    // The original movement is never deleted.
    expect(snapshot.movements.length).toBe(2);
    expect(snapshot.movements.some((movement) => movement.id === original?.id)).toBe(true);
    const history = await harness.service.requests.history(ADMIN, approved.request.id);
    expect(history.length).toBe(3);
    expect(history[2]?.before?.status).toBe("approved");
    expect(history[2]?.after.status).toBe("revoked");
  });

  test("draft revocation needs no movement and the 7-day lead guard applies to employees", async () => {
    const harness = await setup();
    const created = await createRequest(harness, EMPLOYEE, {
      startDate: "2026-12-03",
      endDate: "2026-12-04",
    });
    // 2026-12-03 is only 5 days after the business date.
    const error = await expectError(
      harness.service.requests.revoke(EMPLOYEE, {
        requestId: created.request.id,
        expectedVersion: created.request.version,
      }),
      "LEAVEMANAGEMENT_POLICY_VIOLATION",
    );
    expect(error.cause).toBe("revocation-lead");
    const revoked = await harness.service.requests.revoke(ADMIN, {
      requestId: created.request.id,
      expectedVersion: created.request.version,
    });
    expect(revoked.reversal).toBeNull();
    expect(revoked.request.status).toBe("revoked");
    expect(revoked.notification.kind).toBe("leave-revoked");
    expect(harness.store.snapshot().movements.length).toBe(0);
  });

  test("insufficient balance is a typed result and caps the payable days", async () => {
    const harness = await setup();
    const created = await createRequest(harness, EMPLOYEE, {
      startDate: "2026-12-01",
      endDate: "2027-01-09",
    });
    expect(created.request.dayCount).toBe(40);
    const check = await harness.service.balances.check(EMPLOYEE, { days: 40 });
    expect(check.sufficient).toBe(false);
    if (!check.sufficient) {
      expect(check.insufficiency.code).toBe(
        "LEAVEMANAGEMENT_INSUFFICIENT_BALANCE",
      );
      expect(check.insufficiency.availableDays).toBe(28);
      expect(check.insufficiency.shortfallDays).toBe(12);
    }
    const approved = await harness.service.requests.approve(APPROVER, {
      requestId: created.request.id,
      expectedVersion: created.request.version,
    });
    expect(approved.movement.payableDays).toBe(28);
    expect(approved.movement.days).toBe(40);
    expect(approved.insufficiency?.shortfallDays).toBe(12);
    expect(approved.balanceAfter.availableDays).toBe(0);
    const sufficient = await harness.service.balances.check(EMPLOYEE, { days: 0 });
    expect(sufficient.sufficient).toBe(true);
  });

  test("rejects every illegal status transition", async () => {
    const harness = await setup();
    const approved = await approvedRevocable(harness);
    await expectError(
      harness.service.requests.approve(ADMIN, {
        requestId: approved.request.id,
        expectedVersion: approved.request.version,
      }),
      "LEAVEMANAGEMENT_ILLEGAL_TRANSITION",
    );
    await expectError(
      harness.service.requests.reject(ADMIN, {
        requestId: approved.request.id,
        expectedVersion: approved.request.version,
      }),
      "LEAVEMANAGEMENT_ILLEGAL_TRANSITION",
    );
    await expectError(
      harness.service.requests.submit(ADMIN, {
        requestId: approved.request.id,
        expectedVersion: approved.request.version,
      }),
      "LEAVEMANAGEMENT_ILLEGAL_TRANSITION",
    );
    const revoked = await harness.service.requests.revoke(OTHER_EMPLOYEE, {
      requestId: approved.request.id,
      expectedVersion: approved.request.version,
    });
    await expectError(
      harness.service.requests.revoke(OTHER_EMPLOYEE, {
        requestId: revoked.request.id,
        expectedVersion: revoked.request.version,
      }),
      "LEAVEMANAGEMENT_ILLEGAL_TRANSITION",
    );
    await expectError(
      harness.service.requests.update(OTHER_EMPLOYEE, {
        requestId: revoked.request.id,
        expectedVersion: revoked.request.version,
        patch: { endDate: "2026-12-21" },
      }),
      "LEAVEMANAGEMENT_POLICY_VIOLATION",
    );
    expect(LEAVE_STATUS_TRANSITIONS.rejected).toEqual([]);
    expect(LEAVE_STATUS_TRANSITIONS.revoked).toEqual([]);
    expect(LEAVE_REQUEST_STATUSES).toEqual([
      "draft",
      "approval",
      "approved",
      "rejected",
      "revoked",
    ]);
  });

  test("a manager drafts, submits and the designated approver approves", async () => {
    const harness = await setup();
    const created = await harness.service.requests.create(APPROVER, {
      leaveKind: "Неоплачиваемый",
      startDate: "2027-01-11",
      endDate: "2027-01-15",
    });
    expect(created.request.status).toBe("draft");
    expect(created.request.approverId).toBe(EMP_ADMIN);
    const submitted = await harness.service.requests.submit(APPROVER, {
      requestId: created.request.id,
      expectedVersion: created.request.version,
    });
    expect(submitted.request.status).toBe("approval");
    const approved = await harness.service.requests.approve(ADMIN, {
      requestId: submitted.request.id,
      expectedVersion: submitted.request.version,
    });
    expect(approved.request.status).toBe("approved");
  });

  test("returns a typed version conflict on a stale expected version", async () => {
    const harness = await setup();
    const created = await createRequest(harness);
    await expectError(
      harness.service.requests.approve(APPROVER, {
        requestId: created.request.id,
        expectedVersion: 99,
      }),
      "LEAVEMANAGEMENT_VERSION_CONFLICT",
    );
    await harness.service.requests.approve(APPROVER, {
      requestId: created.request.id,
      expectedVersion: created.request.version,
    });
    await expectError(
      harness.service.requests.reject(APPROVER, {
        requestId: created.request.id,
        expectedVersion: created.request.version,
      }),
      "LEAVEMANAGEMENT_VERSION_CONFLICT",
    );
  });
});

// ---------------------------------------------------------------------------
// Balance formula
// ---------------------------------------------------------------------------

describe("leave balance", () => {
  test("accrues the calculation-year entitlement and subtracts prior movements", async () => {
    const harness = await setup();
    const balance = await harness.service.balances.calculate(EMPLOYEE);
    expect(balance.hireDate).toBe("2025-12-01");
    expect(balance.calculationYearStart).toBe("2025-12-01");
    expect(balance.calculationYearEnd).toBe("2026-12-01");
    expect(balance.elapsedDays).toBe(362);
    expect(balance.holidayDays).toBe(11);
    // (362 - 11) * 28 / 351 = 28 exactly.
    expect(balance.accruedDays).toBe(28);
    expect(balance.usedDays).toBe(0);
    expect(balance.availableDays).toBe(28);
    await approvedInYear(harness);
    const after = await harness.service.balances.calculate(EMPLOYEE);
    expect(after.usedDays).toBe(14);
    expect(after.availableDays).toBe(14);
    expect(after.movementCount).toBe(1);
  });

  test("resolves the calculation year exactly like the BSL", () => {
    // Pre-2018-08-01 hires use the fixed 1 August boundary.
    expect(resolveLeaveCalculationYearStart("2026-03-15", "2015-01-01")).toBe(
      "2025-08-01",
    );
    expect(resolveLeaveCalculationYearStart("2026-11-28", "2015-01-01")).toBe(
      "2026-08-01",
    );
    // Later hires use the month/day anniversary, comparing months only.
    expect(resolveLeaveCalculationYearStart("2026-03-15", "2020-05-10")).toBe(
      "2025-05-10",
    );
    expect(resolveLeaveCalculationYearStart("2026-11-28", "2020-05-10")).toBe(
      "2026-05-10",
    );
    // The anniversary can lie after today inside the same month (dump quirk).
    expect(resolveLeaveCalculationYearStart("2026-11-01", "2020-11-30")).toBe(
      "2026-11-30",
    );
    // Day overflow rolls into the next month exactly as the BSL date arithmetic does.
    expect(resolveLeaveCalculationYearStart("2026-03-15", "2020-02-29")).toBe(
      "2026-03-01",
    );
  });

  test("uses exact integer arithmetic for the accrual and the payable cap", () => {
    expect(
      calculateAccruedLeaveDays({
        elapsedDays: 351,
        holidayDays: 0,
        annualLeaveDays: 28,
      }),
    ).toBe(28);
    expect(
      calculateAccruedLeaveDays({
        elapsedDays: 17,
        holidayDays: 0,
        annualLeaveDays: 28,
      }),
    ).toBe(1);
    expect(
      calculateAccruedLeaveDays({
        elapsedDays: 6,
        holidayDays: 0,
        annualLeaveDays: 28,
      }),
    ).toBe(0);
    expect(
      calculateAccruedLeaveDays({
        elapsedDays: 0,
        holidayDays: 0,
        annualLeaveDays: 28,
      }),
    ).toBe(0);
    expect(calculatePayableLeaveDays(10, 4)).toBe(4);
    expect(calculatePayableLeaveDays(10, -3)).toBe(0);
    expect(calculatePayableLeaveDays(10, 12)).toBe(10);
  });

  test("blocks a balance for an employee without a hire date", async () => {
    const logs: string[] = [];
    const clock = Object.freeze({ now: () => new Date(NOW) });
    const service = createLeaveManagement({
      transactions: createInMemoryLeaveStore(),
      clock,
      logger: { info: (message: string) => logs.push(message) },
      ids: createSequentialLeaveIdGenerator("leave"),
      employees: createInMemoryLeaveEmployeePort([
        { employeeId: EMP1, hireDate: null },
      ]),
      calendar: createInMemoryLeaveCalendarPort(buildCalendar(TENANT)),
      workTime: createInMemoryLeaveWorkTimePort([]),
      delivery: createInMemoryLeaveNotificationDelivery().port,
      settings: { annualLeaveDays: 28 },
    });
    const error = await expectError(
      service.balances.calculate(EMPLOYEE),
      "LEAVEMANAGEMENT_INVALID_INPUT",
    );
    expect(error.field).toBe("employeeId");
  });
});

// ---------------------------------------------------------------------------
// Authorization
// ---------------------------------------------------------------------------

describe("authorization", () => {
  test("only the designated approver or a full-rights actor decides", async () => {
    const harness = await setup();
    const created = await createRequest(harness, EMPLOYEE);
    const error = await expectError(
      harness.service.requests.approve(OTHER_EMPLOYEE, {
        requestId: created.request.id,
        expectedVersion: created.request.version,
      }),
      "LEAVEMANAGEMENT_POLICY_VIOLATION",
    );
    expect(error.cause).toBe("approver-authority");
    await expectError(
      harness.service.requests.reject(OTHER_EMPLOYEE, {
        requestId: created.request.id,
        expectedVersion: created.request.version,
      }),
      "LEAVEMANAGEMENT_POLICY_VIOLATION",
    );
  });

  test("an employee reads only their own request, the approver may read it", async () => {
    const harness = await setup();
    const created = await createRequest(harness, EMPLOYEE);
    const own = await harness.service.requests.get(EMPLOYEE, created.request.id);
    expect(own.id).toBe(created.request.id);
    expect(own.redactedFields).toEqual([]);
    const approver = await harness.service.requests.get(
      APPROVER,
      created.request.id,
    );
    expect(approver.approverId).toBe(EMP2);
    const finance = await harness.service.requests.get(
      FINANCE,
      created.request.id,
    );
    expect(finance.id).toBe(created.request.id);
    const error = await expectError(
      harness.service.requests.get(OTHER_EMPLOYEE, created.request.id),
      "LEAVEMANAGEMENT_POLICY_VIOLATION",
    );
    expect(error.cause).toBe("row-scope");
    await expectError(
      harness.service.requests.history(EMPLOYEE, created.request.id),
      "LEAVEMANAGEMENT_POLICY_VIOLATION",
    );
    const history = await harness.service.requests.history(
      FINANCE,
      created.request.id,
    );
    expect(history.length).toBe(1);
  });

  test("never exposes leave data to a client actor", async () => {
    const harness = await setup();
    const created = await createRequest(harness, EMPLOYEE);
    await expectError(
      harness.service.requests.create(clientActor(), {
        leaveKind: "Оплачиваемый",
        startDate: "2026-12-01",
        endDate: "2026-12-02",
      }),
      "LEAVEMANAGEMENT_POLICY_VIOLATION",
    );
    await expectError(
      harness.service.requests.get(clientActor(), created.request.id),
      "LEAVEMANAGEMENT_POLICY_VIOLATION",
    );
    await expectError(
      harness.service.requests.list(clientActor()),
      "LEAVEMANAGEMENT_POLICY_VIOLATION",
    );
    await expectError(
      harness.service.balances.calculate(clientActor()),
      "LEAVEMANAGEMENT_POLICY_VIOLATION",
    );
    await expectError(
      harness.service.sheets.sheet(clientActor(), {
        from: "2026-12-01",
        to: "2026-12-31",
      }),
      "LEAVEMANAGEMENT_POLICY_VIOLATION",
    );
  });

  test("rejects ad-hoc permissions and keeps the canonical 13", async () => {
    const harness = await setup();
    expect(LEAVE_PERMISSIONS.length).toBe(13);
    const error = await expectError(
      harness.service.requests.create(AD_HOC, {
        leaveKind: "Оплачиваемый",
        startDate: "2026-12-01",
        endDate: "2026-12-02",
      }),
      "LEAVEMANAGEMENT_POLICY_VIOLATION",
    );
    expect(error.field).toBe("actor.permissions");
    await expectError(
      harness.service.requests.create(EMPLOYEE, {
        leaveKind: "Оплачиваемый",
        startDate: "2026-12-01",
        endDate: "2026-12-02",
        approverId: EMP3,
      }),
      "LEAVEMANAGEMENT_POLICY_VIOLATION",
    );
    const tenantTwo = createHarness();
    await expectError(
      tenantTwo.service.requests.get(
        internalActor(EMP3, ["executor"]),
        "leave-1",
      ),
      "LEAVEMANAGEMENT_NOT_FOUND",
    );
    expect(TENANT_2_EMPLOYEE.employerId).toBe(TENANT_2);
  });
});

// ---------------------------------------------------------------------------
// Sheets, projections, idempotency and observability
// ---------------------------------------------------------------------------

describe("leave sheets and notifications", () => {
  test("projects the payroll sheet with exact day and whole-minute semantics", async () => {
    const harness = await setup();
    const approved = await approvedInYear(harness);
    const projection = await harness.service.sheets.payrollProjection(ADMIN, {
      from: "2026-11-01",
      to: "2026-11-30",
    });
    expect(projection.lines.length).toBe(1);
    const line = projection.lines[0];
    expect(line?.requestId).toBe(approved.request.id);
    expect(line?.dayCount).toBe(14);
    // 2026-11-04 is a Праздник day, so 9 of the 14 calendar days are working days.
    expect(line?.workingDayCount).toBe(9);
    expect(line?.payableDays).toBe(14);
    // 9 working days x 480 planned minutes.
    expect(line?.minutes).toBe(4320);
    expect(line?.minutesComplete).toBe(true);
    expect(line?.remainingDays).toBe(14);
    expect(line?.calculationYearStart).toBe("2025-12-01");
    expect(line?.calculationYearEnd).toBe("2026-12-01");
    await expectError(
      harness.service.sheets.payrollProjection(EMPLOYEE, {
        from: "2026-12-01",
        to: "2026-12-31",
      }),
      "LEAVEMANAGEMENT_POLICY_VIOLATION",
    );
  });

  test("keeps rejected and revoked requests out of the vacation graph", async () => {
    const harness = await setup();
    const created = await createRequest(harness);
    await harness.service.requests.reject(APPROVER, {
      requestId: created.request.id,
      expectedVersion: created.request.version,
    });
    const sheet = await harness.service.sheets.sheet(ADMIN, {
      from: "2026-12-01",
      to: "2026-12-31",
    });
    expect(sheet.employees).toEqual([]);
    const own = await harness.service.sheets.sheet(EMPLOYEE, {
      from: "2026-12-01",
      to: "2026-12-31",
      employeeId: EMP1,
    });
    expect(own.employees).toEqual([]);
    await expectError(
      harness.service.sheets.sheet(EMPLOYEE, {
        from: "2026-12-01",
        to: "2026-12-31",
      }),
      "LEAVEMANAGEMENT_POLICY_VIOLATION",
    );
  });

  test("upserts idempotently by source key", async () => {
    const harness = await setup();
    const input = {
      leaveKind: "Оплачиваемый",
      startDate: "2026-12-01",
      endDate: "2026-12-14",
      reason: "migration",
      sourceKey: "migration-42",
    } as const;
    const first = await harness.service.requests.upsert(EMPLOYEE, input);
    expect(first.created).toBe(true);
    expect(first.changed).toBe(true);
    expect(first.request.version).toBe(1n);
    const replay = await harness.service.requests.upsert(EMPLOYEE, input);
    expect(replay.created).toBe(false);
    expect(replay.changed).toBe(false);
    expect(replay.request.version).toBe(1n);
    expect(replay.history).toBeNull();
    const changed = await harness.service.requests.upsert(EMPLOYEE, {
      ...input,
      endDate: "2026-12-15",
    });
    expect(changed.created).toBe(false);
    expect(changed.changed).toBe(true);
    expect(changed.request.version).toBe(2n);
    expect(changed.request.dayCount).toBe(15);
    const history = await harness.service.requests.history(
      ADMIN,
      first.request.id,
    );
    expect(history.map((entry) => entry.operation)).toEqual([
      "create",
      "upsert",
    ]);
  });

  test("deduplicates upcoming-vacation delivery on replay", async () => {
    const harness = await setup();
    await approvedRevocable(harness);
    const first = await harness.service.notifications.upcoming(ADMIN, {
      asOf: AS_OF,
      horizonDays: 30,
    });
    expect(first.created.length).toBe(1);
    expect(first.created[0]?.kind).toBe("leave-upcoming");
    expect(first.skipped).toBe(0);
    const replay = await harness.service.notifications.upcoming(ADMIN, {
      asOf: AS_OF,
      horizonDays: 30,
    });
    expect(replay.created.length).toBe(0);
    expect(replay.skipped).toBe(1);
    // The approval notification plus exactly one upcoming reminder.
    expect(harness.delivery.deliveries.length).toBe(2);
    const employeeView = await harness.service.notifications.list(
      OTHER_EMPLOYEE,
    );
    expect(employeeView.length).toBe(2);
    const otherView = await harness.service.notifications.list(EMPLOYEE);
    expect(otherView.length).toBe(0);
  });

  test("emits the required markers and never logs personal payloads", async () => {
    const harness = await setup();
    const approved = await approvedRevocable(harness);
    await harness.service.requests.revoke(OTHER_EMPLOYEE, {
      requestId: approved.request.id,
      expectedVersion: approved.request.version,
    });
    const joined = harness.logs.join("\n");
    expect(joined).toContain(
      "[LeaveManagement][LeaveBalanceService][BLOCK_CALCULATE_BALANCE]",
    );
    expect(joined).toContain(
      "[LeaveManagement][LeaveSheetService][BLOCK_POST_LEAVE]",
    );
    const markerPrefixes = Object.values(LEAVE_LOG_MARKERS).map((marker) =>
      marker.slice(0, marker.lastIndexOf("]") + 1),
    );
    for (const line of harness.logs) {
      expect(markerPrefixes.some((prefix) => line.startsWith(prefix))).toBe(true);
    }
    for (const forbidden of [
      EMP1,
      EMP2,
      EMP3,
      EMP_ADMIN,
      "family trip",
      "2026-12-07",
      "2026-12-20",
      "Оплачиваемый",
    ]) {
      expect(joined).not.toContain(forbidden);
    }
  });
});
