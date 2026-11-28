// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Define employees, organization units, positions and notification preferences for the workforce context.
// SCOPE: Workforce tables only; personal data columns are persisted but never logged by this module.
// DEPENDS: conventions.ts, seeds.ts, identity tables.
// LINKS: docs/modules/M-011.xml
// END_MODULE_CONTRACT

import { index, jsonb, pgTable, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import {
  baseColumns,
  booleanColumn,
  countColumn,
  dateColumn,
  enumCheck,
  integerColumn,
  minutesColumn,
  provenanceColumns,
  softDeleteColumns,
} from "../conventions";
import { EMPLOYMENT_STATUSES } from "../../../../domain/src/workforce/index";
import { identityUsers } from "./identity";

export const departments = pgTable(
  "departments",
  {
    ...baseColumns(),
    parentId: uuid("parent_id"),
    code: text("code").notNull(),
    name: text("name").notNull(),
    kind: text("kind").notNull(),
    isActive: booleanColumn("is_active").notNull(),
  },
  (table) => [
    uniqueIndex("ux_departments_tenant_code").on(table.tenantId, table.code),
    index("ix_departments_parent").on(table.tenantId, table.parentId),
  ],
);

export const positions = pgTable(
  "positions",
  {
    ...baseColumns(),
    code: text("code").notNull(),
    name: text("name").notNull(),
    departmentId: uuid("department_id").references(() => departments.id, { onDelete: "set null" }),
    grade: text("grade"),
    isActive: booleanColumn("is_active").notNull(),
  },
  (table) => [
    uniqueIndex("ux_positions_tenant_code").on(table.tenantId, table.code),
    index("ix_positions_department").on(table.tenantId, table.departmentId),
  ],
);

export const employees = pgTable(
  "employees",
  {
    ...baseColumns(),
    ...provenanceColumns(),
    ...softDeleteColumns(),
    accessVersion: countColumn("access_version").notNull(),
    sourceCode: text("source_code"),
    name: text("name"),
    lastName: text("last_name").notNull(),
    firstName: text("first_name").notNull(),
    middleName: text("middle_name"),
    phone: text("phone"),
    mailboxRef: text("mailbox_ref"),
    photoRef: text("photo_ref"),
    positionId: uuid("position_id").references(() => positions.id, { onDelete: "set null" }),
    positionRef: text("position_ref"),
    departmentId: uuid("department_id").references(() => departments.id, { onDelete: "set null" }),
    userId: uuid("user_id").references(() => identityUsers.id, { onDelete: "set null" }),
    sourceUserRef: text("source_user_ref"),
    managerId: uuid("manager_id"),
    deputyId: uuid("deputy_id"),
    curatorId: uuid("curator_id"),
    parentId: uuid("parent_id"),
    isTrainee: booleanColumn("is_trainee").notNull(),
    isGroup: booleanColumn("is_group").notNull(),
    employmentStatus: text("employment_status").notNull(),
    hireDate: dateColumn("hire_date"),
    dismissalDate: dateColumn("dismissal_date"),
    plannedDailyMinutes: minutesColumn("planned_daily_minutes"),
  },
  (table) => [
    uniqueIndex("ux_employees_tenant_source_code").on(table.tenantId, table.sourceCode),
    index("ix_employees_tenant_status").on(table.tenantId, table.employmentStatus),
    index("ix_employees_manager").on(table.tenantId, table.managerId),
    index("ix_employees_department").on(table.tenantId, table.departmentId),
    index("ix_employees_user").on(table.tenantId, table.userId),
    enumCheck("employees", table.employmentStatus, EMPLOYMENT_STATUSES),
  ],
);

export const employeeDepartments = pgTable(
  "employee_departments",
  {
    ...baseColumns(),
    employeeId: uuid("employee_id")
      .notNull()
      .references(() => employees.id, { onDelete: "cascade" }),
    departmentId: uuid("department_id")
      .notNull()
      .references(() => departments.id, { onDelete: "restrict" }),
    isPrimary: booleanColumn("is_primary").notNull(),
  },
  (table) => [
    uniqueIndex("ux_employee_departments").on(table.tenantId, table.employeeId, table.departmentId),
    index("ix_employee_departments_department").on(table.tenantId, table.departmentId),
  ],
);

export const employeeNotificationPreferences = pgTable(
  "employee_notification_preferences",
  {
    ...baseColumns(),
    employeeId: uuid("employee_id")
      .notNull()
      .references(() => employees.id, { onDelete: "cascade" }),
    commentEmail: booleanColumn("comment_email").notNull(),
    commentTelegram: booleanColumn("comment_telegram").notNull(),
    deliveryWindows: jsonb("delivery_windows").notNull(),
    dailyDigestMinute: integerColumn("daily_digest_minute"),
    updatedBy: uuid("updated_by").notNull(),
  },
  (table) => [
    uniqueIndex("ux_employee_notification_preferences").on(table.tenantId, table.employeeId),
  ],
);
