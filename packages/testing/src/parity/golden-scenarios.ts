// START_CONTRACT: GOLDEN_SCENARIOS / inventoryReconciliationFigures
// INPUTS: None for fixtures; an inventory for reconciliation figures.
// OUTPUTS: Representative active-rule golden scenarios with exact expected state/events/errors, plus
//          expected 1C figures derived from the dump inventory for migration reconciliation.
// ERRORS: None at module load; malformed scenarios fail when the runner validates them.
// INVARIANT: Every scenario asserts exact outcomes against real module ports.
// END_CONTRACT: GOLDEN_SCENARIOS / inventoryReconciliationFigures

import type { MetadataInventory } from "./inventory";
import type { ReconciliationFigure } from "./reconciliation";
import type { GoldenScenario } from "./scenarios";

const TENANT = "tenant-1";
const CLIENT_A = "cp-1";
const FIXED = "2026-11-28T09:00:00.000Z";

const given = (state: Readonly<Record<string, unknown>> = {}) =>
  Object.freeze({ tenantId: TENANT, state: Object.freeze({ ...state }) });

function taskChild(
  taskId: string,
  status: string,
  linkedBy: "basis" | "subproject" = "basis",
): Readonly<Record<string, unknown>> {
  return Object.freeze({
    taskId,
    rfcId: "rfc-1",
    status,
    isDeleted: false,
    linkedBy,
    clientMinutes: 0n,
    responsibleActualMinutes: 0n,
    executorActualMinutes: 0n,
    curatorActualMinutes: 0n,
  });
}

export const GOLDEN_SCENARIOS: readonly GoldenScenario[] = Object.freeze([
  Object.freeze({
    id: "task-status-lifecycle",
    moduleId: "M-022",
    title: "Task lifecycle applies the manager-module date side effects.",
    rule: "task.status-lifecycle",
    given: given({ task: "ПостановкаЗадачи" }),
    when: Object.freeze({
      operation: "task.change-status",
      payload: Object.freeze({
        steps: Object.freeze([
          Object.freeze({ status: "ВРаботе", actor: "admin" }),
          Object.freeze({ status: "Тестирование", actor: "admin" }),
        ]),
      }),
    }),
    then: Object.freeze({
      state: Object.freeze({
        status: "Тестирование",
        clientTimeMinutes: "45",
        executorHandoverDate: FIXED,
        executionDate: FIXED,
        acceptanceDate: null,
        decisionDate: null,
        billingDate: null,
        version: 3,
      }),
      events: Object.freeze(["task.created", "task.status-changed", "task.status-changed"]),
      errors: Object.freeze([]),
    }),
  }),
  Object.freeze({
    id: "task-done-invariants-blocked",
    moduleId: "M-022",
    title: "Done refuses a task without the author actual time and matching client time.",
    rule: "task.done-invariants",
    given: given({ actualAuthorMinutes: 0 }),
    when: Object.freeze({
      operation: "task.change-status",
      payload: Object.freeze({
        steps: Object.freeze([Object.freeze({ status: "Сделано", actor: "admin" })]),
      }),
    }),
    then: Object.freeze({
      state: Object.freeze({
        status: "ПостановкаЗадачи",
        clientTimeMinutes: "45",
        executorHandoverDate: null,
        executionDate: null,
        acceptanceDate: null,
        decisionDate: null,
        billingDate: null,
        version: 1,
      }),
      events: Object.freeze(["task.created"]),
      errors: Object.freeze([
        Object.freeze({ code: "TASKMANAGEMENT_VALIDATION_FAILED" }),
      ]),
    }),
  }),
  Object.freeze({
    id: "task-done-invariants-posted-lock",
    moduleId: "M-022",
    title: "Done succeeds with the confirmed time invariants and then locks the task.",
    rule: "task.done-invariants",
    given: given({ actualAuthorMinutes: 15, actualExecutorMinutes: 20, actualResponsibleMinutes: 10 }),
    when: Object.freeze({
      operation: "task.change-status",
      payload: Object.freeze({
        task: Object.freeze({
          actualAuthorMinutes: 15n,
          actualExecutorMinutes: 20n,
          actualResponsibleMinutes: 10n,
        }),
        steps: Object.freeze([
          Object.freeze({ status: "Сделано", actor: "admin" }),
          Object.freeze({ status: "ВРаботе", actor: "admin" }),
        ]),
      }),
    }),
    then: Object.freeze({
      state: Object.freeze({
        status: "Сделано",
        clientTimeMinutes: "45",
        executorHandoverDate: null,
        executionDate: null,
        acceptanceDate: FIXED,
        decisionDate: null,
        billingDate: FIXED,
        version: 2,
      }),
      events: Object.freeze(["task.created", "task.status-changed"]),
      errors: Object.freeze([
        Object.freeze({ code: "TASKMANAGEMENT_INVALID_TRANSITION" }),
      ]),
    }),
  }),
  Object.freeze({
    id: "task-client-view-redaction",
    moduleId: "M-022",
    title: "A client reads its own task with internal fields redacted.",
    rule: "task.client-isolation",
    given: given({ client: CLIENT_A }),
    when: Object.freeze({
      operation: "task.client-view",
      payload: Object.freeze({ actor: "clientA" }),
    }),
    then: Object.freeze({
      state: Object.freeze({
        visible: true,
        status: "ПостановкаЗадачи",
        hidesInternalComment: true,
        hidesBillingDate: true,
        hidesLuvrDescription: true,
      }),
      events: Object.freeze(["task.created"]),
      errors: Object.freeze([]),
    }),
  }),
  Object.freeze({
    id: "task-cross-client-denied",
    moduleId: "M-022",
    title: "Another counterparty client receives the not-found projection.",
    rule: "task.client-isolation",
    given: given({ client: CLIENT_A }),
    when: Object.freeze({
      operation: "task.client-view",
      payload: Object.freeze({ actor: "clientB" }),
    }),
    then: Object.freeze({
      state: Object.freeze({ visible: false }),
      events: Object.freeze(["task.created"]),
      errors: Object.freeze([Object.freeze({ code: "TASKMANAGEMENT_NOT_FOUND" })]),
    }),
  }),
  Object.freeze({
    id: "rfc-release-blocked-by-open-tasks",
    moduleId: "M-021",
    title: "An RFC cannot be closed while a basis child task is open.",
    rule: "rfc.placement-release",
    given: given({ rfc: "ВРаботе" }),
    when: Object.freeze({
      operation: "rfc.evaluate-transition",
      payload: Object.freeze({
        current: Object.freeze({
          status: "ВРаботе",
          paymentByRfc: true,
          budgetControlEnabled: false,
          isDeleted: false,
        }),
        requestedStatus: "Закрыт",
        childTasks: Object.freeze([taskChild("task-1", "ВРаботе")]),
      }),
    }),
    then: Object.freeze({
      state: Object.freeze({
        allowed: false,
        code: "OPEN_CHILD_TASKS",
        targetStatus: "ВРаботе",
        coerced: false,
        statusDateChanges: false,
        blockingChildTaskIds: Object.freeze(["task-1"]),
        billingDocuments: Object.freeze([]),
      }),
      events: Object.freeze([]),
      errors: Object.freeze([]),
    }),
  }),
  Object.freeze({
    id: "rfc-release-with-closed-tasks",
    moduleId: "M-021",
    title: "An RFC closes when every child task is done or cancelled.",
    rule: "rfc.placement-release",
    given: given({ rfc: "ВРаботе" }),
    when: Object.freeze({
      operation: "rfc.evaluate-transition",
      payload: Object.freeze({
        current: Object.freeze({
          status: "ВРаботе",
          paymentByRfc: true,
          budgetControlEnabled: false,
          isDeleted: false,
        }),
        requestedStatus: "Закрыт",
        childTasks: Object.freeze([
          taskChild("task-1", "Сделано"),
          taskChild("task-2", "Аннулирована"),
        ]),
      }),
    }),
    then: Object.freeze({
      state: Object.freeze({
        allowed: true,
        code: "STATUS_CHANGE",
        targetStatus: "Закрыт",
        coerced: false,
        statusDateChanges: true,
        blockingChildTaskIds: Object.freeze([]),
        billingDocuments: Object.freeze([]),
      }),
      events: Object.freeze([]),
      errors: Object.freeze([]),
    }),
  }),
  Object.freeze({
    id: "rfc-done-coerced-without-rfc-payment",
    moduleId: "M-021",
    title: "Done without RFC payment is coerced to the closed status.",
    rule: "rfc.placement-release",
    given: given({ rfc: "ОжидаетРелиз" }),
    when: Object.freeze({
      operation: "rfc.evaluate-transition",
      payload: Object.freeze({
        current: Object.freeze({
          status: "ОжидаетРелиз",
          paymentByRfc: false,
          budgetControlEnabled: false,
          isDeleted: false,
        }),
        requestedStatus: "Сделан",
      }),
    }),
    then: Object.freeze({
      state: Object.freeze({
        allowed: true,
        code: "PAYMENT_COERCION",
        targetStatus: "Закрыт",
        coerced: true,
        statusDateChanges: true,
        blockingChildTaskIds: Object.freeze([]),
        billingDocuments: Object.freeze([]),
      }),
      events: Object.freeze([]),
      errors: Object.freeze([]),
    }),
  }),
  Object.freeze({
    id: "rfc-placement-to-work",
    moduleId: "M-021",
    title: "Placement moves to work without inventing a transition matrix.",
    rule: "rfc.placement-release",
    given: given({ rfc: "ВПостановке" }),
    when: Object.freeze({
      operation: "rfc.evaluate-transition",
      payload: Object.freeze({
        current: Object.freeze({
          status: "ВПостановке",
          paymentByRfc: true,
          budgetControlEnabled: false,
          isDeleted: false,
        }),
        requestedStatus: "ВРаботе",
      }),
    }),
    then: Object.freeze({
      state: Object.freeze({
        allowed: true,
        code: "STATUS_CHANGE",
        targetStatus: "ВРаботе",
        coerced: false,
        statusDateChanges: true,
        blockingChildTaskIds: Object.freeze([]),
        billingDocuments: Object.freeze([]),
      }),
      events: Object.freeze([]),
      errors: Object.freeze([]),
    }),
  }),
  Object.freeze({
    id: "billing-zero-client-time-blocked",
    moduleId: "M-031",
    title: "Posting a billable timesheet with zero client time is refused and writes nothing.",
    rule: "billing.zero-client-time",
    given: given({ task: "task-1", taskClientMinutes: 90 }),
    when: Object.freeze({
      operation: "billing.post-timesheet",
      payload: Object.freeze({ taskId: "task-1", clientMinutes: 0, billingMinutes: 0 }),
    }),
    then: Object.freeze({
      state: Object.freeze({
        created: true,
        posted: false,
        lossMovements: 0,
        errorTaskId: "task-1",
      }),
      events: Object.freeze(["timesheet.created"]),
      errors: Object.freeze([
        Object.freeze({ code: "TIMESHEETBILLING_ZERO_CLIENT_TIME" }),
      ]),
    }),
  }),
  Object.freeze({
    id: "billing-billable-posting",
    moduleId: "M-031",
    title: "A billable timesheet with client time posts exact ledger movements.",
    rule: "billing.zero-client-time",
    given: given({ task: "task-1", taskClientMinutes: 90 }),
    when: Object.freeze({
      operation: "billing.post-timesheet",
      payload: Object.freeze({ taskId: "task-1", clientMinutes: 90, billingMinutes: 120 }),
    }),
    then: Object.freeze({
      state: Object.freeze({
        created: true,
        posted: true,
        lossMovements: 1,
        errorTaskId: null,
      }),
      events: Object.freeze(["timesheet.created"]),
      errors: Object.freeze([]),
    }),
  }),
  Object.freeze({
    id: "payroll-bonus-at-threshold",
    moduleId: "M-032",
    title: "Exactly 70 responsible client hours keeps the 1/4 bonus coefficient.",
    rule: "payroll.bonus-threshold",
    given: given({ thresholdMinutes: 4200 }),
    when: Object.freeze({
      operation: "payroll.allocate-bonus",
      payload: Object.freeze({ rate: "1000", clientMinutes: 4200 }),
    }),
    then: Object.freeze({
      state: Object.freeze({
        coefficient: "0.25",
        thresholdReached: false,
        thresholdMinutes: 4200,
        bonus: "17500.00",
        expectedThresholdMinutes: 4200,
      }),
      events: Object.freeze([]),
      errors: Object.freeze([]),
    }),
  }),
  Object.freeze({
    id: "payroll-bonus-above-threshold",
    moduleId: "M-032",
    title: "One minute above 70 responsible client hours switches to the 1/2 coefficient.",
    rule: "payroll.bonus-threshold",
    given: given({ thresholdMinutes: 4200 }),
    when: Object.freeze({
      operation: "payroll.allocate-bonus",
      payload: Object.freeze({ rate: "1000", clientMinutes: 4201 }),
    }),
    then: Object.freeze({
      state: Object.freeze({
        coefficient: "0.50",
        thresholdReached: true,
        thresholdMinutes: 4200,
        bonus: "35008.33",
        expectedThresholdMinutes: 4200,
      }),
      events: Object.freeze([]),
      errors: Object.freeze([]),
    }),
  }),
  Object.freeze({
    id: "leave-accrual-days",
    moduleId: "M-028",
    title: "Accrual rounds elapsed calendar days over the 351 divisor.",
    rule: "leave.accrual-revocation",
    given: given({ annualLeaveDays: 28 }),
    when: Object.freeze({
      operation: "leave.calculate-accrual",
      payload: Object.freeze({ elapsedDays: 120, holidayDays: 0, annualLeaveDays: 28 }),
    }),
    then: Object.freeze({
      state: Object.freeze({ accruedDays: 10 }),
      events: Object.freeze([]),
      errors: Object.freeze([]),
    }),
  }),
  Object.freeze({
    id: "leave-payable-caps-at-balance",
    moduleId: "M-028",
    title: "Insufficient balance caps the payable days at the available balance.",
    rule: "leave.accrual-revocation",
    given: given({ accruedDays: 10, approvedDays: 8 }),
    when: Object.freeze({
      operation: "leave.calculate-payable",
      payload: Object.freeze({ requestedDays: 10, availableDays: 2 }),
    }),
    then: Object.freeze({
      state: Object.freeze({ payableDays: 2 }),
      events: Object.freeze([]),
      errors: Object.freeze([]),
    }),
  }),
  Object.freeze({
    id: "leave-revocation-reverses-movement",
    moduleId: "M-028",
    title: "Revocation reverses the approved movement, keeps history and restores the balance.",
    rule: "leave.accrual-revocation",
    given: given({ employee: "employee-3", approvedDays: 14 }),
    when: Object.freeze({
      operation: "leave.revoke-request",
      payload: Object.freeze({ startDate: "2026-12-07", endDate: "2026-12-20" }),
    }),
    then: Object.freeze({
      state: Object.freeze({
        status: "revoked",
        reversalKind: "reversal",
        reversalDays: -14,
        reversalPayableDays: -14,
        availableRestored: true,
        movementCount: 2,
        notificationKind: "leave-revoked",
      }),
      events: Object.freeze(["leave.created", "leave.approved", "leave-revoked"]),
      errors: Object.freeze([]),
    }),
  }),
  Object.freeze({
    id: "leave-revocation-lead-guard",
    moduleId: "M-028",
    title: "An employee cannot revoke inside the 7-day lead window.",
    rule: "leave.accrual-revocation",
    given: given({ employee: "employee-1", businessDate: "2026-11-28" }),
    when: Object.freeze({
      operation: "leave.revoke-lead-guard",
      payload: Object.freeze({ startDate: "2026-11-30", endDate: "2026-12-01" }),
    }),
    then: Object.freeze({
      state: Object.freeze({ status: "draft" }),
      events: Object.freeze(["leave.created"]),
      errors: Object.freeze([
        Object.freeze({ code: "LEAVEMANAGEMENT_POLICY_VIOLATION" }),
      ]),
    }),
  }),
  Object.freeze({
    id: "ledger-posting-reversal",
    moduleId: "M-030",
    title: "Reversal keeps both audit rows and returns the register balance to zero.",
    rule: "ledger.posting-reversal",
    given: given({ register: "РасчетОтпускныхДней" }),
    when: Object.freeze({
      operation: "ledger.post-reverse",
      payload: Object.freeze({
        lines: Object.freeze([
          Object.freeze({
            amount: "600.00",
            days: "3",
            payableDays: "3",
            dayCost: "200.00",
            employeeId: "employee-1",
          }),
        ]),
      }),
    }),
    then: Object.freeze({
      state: Object.freeze({
        postStatus: "posted",
        lineCount: 1,
        reversalStatus: "reversed",
        reversalLineCount: 1,
        movementCount: 2,
        balanceNetLineCount: 0,
        netAmount: "0.00",
      }),
      events: Object.freeze([]),
      errors: Object.freeze([]),
    }),
  }),
  Object.freeze({
    id: "identity-tenant-denied",
    moduleId: "M-003",
    title: "A client from another counterparty is denied on the tenant check.",
    rule: "identity.client-isolation",
    given: given({ resourceEmployer: "cp-2" }),
    when: Object.freeze({
      operation: "identity.authorize",
      payload: Object.freeze({
        actor: "clientA",
        permission: "task:read",
        resource: Object.freeze({ kind: "task", id: "task-b-1", employerId: "cp-2" }),
      }),
    }),
    then: Object.freeze({
      state: Object.freeze({ allowed: false, reason: "tenant" }),
      events: Object.freeze([]),
      errors: Object.freeze([]),
    }),
  }),
  Object.freeze({
    id: "identity-internal-entity-denied",
    moduleId: "M-003",
    title: "A client cannot read an internal payroll entity with a task permission.",
    rule: "identity.permission-redaction",
    given: given({ resource: "payroll-1" }),
    when: Object.freeze({
      operation: "identity.authorize",
      payload: Object.freeze({
        actor: "clientA",
        permission: "task:read",
        resource: Object.freeze({ kind: "payroll", id: "payroll-1", employerId: "cp-1" }),
      }),
    }),
    then: Object.freeze({
      state: Object.freeze({ allowed: false, reason: "resource" }),
      events: Object.freeze([]),
      errors: Object.freeze([]),
    }),
  }),
  Object.freeze({
    id: "identity-payload-redaction",
    moduleId: "M-003",
    title: "Payroll, rate, tax and internal fields are removed from the client DTO.",
    rule: "identity.permission-redaction",
    given: given({ actor: "clientA" }),
    when: Object.freeze({
      operation: "identity.project-dto",
      payload: Object.freeze({
        actor: "clientA",
        data: Object.freeze({
          title: "Public task",
          status: "ВРаботе",
          payroll: Object.freeze({ amount: "100000" }),
          hourlyRate: "9000",
          taxId: "7700000000",
          internalComments: "private discussion",
          nested: Object.freeze({
            note: "public note",
            salary: "100000",
            billingRate: "12000",
          }),
        }),
      }),
    }),
    then: Object.freeze({
      state: Object.freeze({
        dto: Object.freeze({
          title: "Public task",
          status: "ВРаботе",
          nested: Object.freeze({ note: "public note" }),
        }),
      }),
      events: Object.freeze([]),
      errors: Object.freeze([]),
    }),
  }),
]);

/**
 * Expected 1C figures for migration reconciliation: the dump object count per kind plus the totals.
 * An importer must reproduce these exactly or the reconciliation fails with a typed discrepancy.
 */
export function inventoryReconciliationFigures(
  inventory: MetadataInventory,
): readonly ReconciliationFigure[] {
  const figures: ReconciliationFigure[] = inventory.kinds.map((kind) =>
    Object.freeze({
      objectKind: kind.metadataType,
      metric: "object-count",
      value: String(kind.objectCount),
    }),
  );
  figures.push(
    Object.freeze({
      objectKind: "Configuration",
      metric: "object-count",
      value: inventory.configurationObject === null ? "0" : "1",
    }),
    Object.freeze({
      objectKind: "SUP",
      metric: "metadata-object-total",
      value: String(inventory.objectTotal),
    }),
    Object.freeze({
      objectKind: "SUP",
      metric: "directory-total",
      value: String(inventory.directoryTotal),
    }),
    Object.freeze({
      objectKind: "SUP",
      metric: "file-total",
      value: String(inventory.fileTotal),
    }),
  );
  return Object.freeze(figures);
}
