// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Define leave requests and the append-only leave movement register.
// SCOPE: Leave tables only; balances are derived from movements by M-028, never stored here.
// DEPENDS: conventions.ts, seeds.ts, workforce.
// LINKS: docs/modules/M-028.xml
// END_MODULE_CONTRACT

import { index, pgTable, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import {
  baseColumns,
  dateColumn,
  daysColumn,
  enumCheck,
  instantColumn,
  provenanceColumns,
  softDeleteColumns,
} from "../conventions";
import { LEAVE_KINDS, LEAVE_REQUEST_STATUSES } from "../../../../domain/src/leave/index";
import { employees } from "./workforce";

export const LEAVE_MOVEMENT_KINDS = Object.freeze(["leave", "reversal"] as const);

export const leaveRequests = pgTable(
  "leave_requests",
  {
    ...baseColumns(),
    ...provenanceColumns(),
    ...softDeleteColumns(),
    employeeId: uuid("employee_id")
      .notNull()
      .references(() => employees.id, { onDelete: "restrict" }),
    authorId: uuid("author_id")
      .notNull()
      .references(() => employees.id, { onDelete: "restrict" }),
    approverId: uuid("approver_id")
      .notNull()
      .references(() => employees.id, { onDelete: "restrict" }),
    leaveKind: text("leave_kind").notNull(),
    startDate: dateColumn("start_date").notNull(),
    endDate: dateColumn("end_date").notNull(),
    days: daysColumn("days").notNull(),
    status: text("status").notNull(),
    reason: text("reason"),
    organizationRef: text("organization_ref"),
    acceptedDays: daysColumn("accepted_days").notNull(),
    sourceKey: text("source_key"),
  },
  (table) => [
    uniqueIndex("ux_leave_requests_source_key").on(table.tenantId, table.sourceKey),
    index("ix_leave_requests_employee").on(table.tenantId, table.employeeId, table.startDate),
    index("ix_leave_requests_status").on(table.tenantId, table.status),
    enumCheck("leave_requests", table.leaveKind, LEAVE_KINDS),
    enumCheck("leave_requests", table.status, LEAVE_REQUEST_STATUSES),
  ],
);

export const leaveMovements = pgTable(
  "leave_movements",
  {
    ...baseColumns(),
    employeeId: uuid("employee_id")
      .notNull()
      .references(() => employees.id, { onDelete: "restrict" }),
    requestId: uuid("request_id")
      .notNull()
      .references(() => leaveRequests.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(),
    period: dateColumn("period").notNull(),
    days: daysColumn("days").notNull(),
    payableDays: daysColumn("payable_days").notNull(),
    reversalOfId: uuid("reversal_of_id"),
    recorderId: text("recorder_id").notNull(),
    recordedAt: instantColumn("recorded_at").notNull(),
  },
  (table) => [
    index("ix_leave_movements_employee_period").on(
      table.tenantId,
      table.employeeId,
      table.period,
    ),
    index("ix_leave_movements_request").on(table.tenantId, table.requestId),
    enumCheck("leave_movements", table.kind, LEAVE_MOVEMENT_KINDS),
  ],
);

