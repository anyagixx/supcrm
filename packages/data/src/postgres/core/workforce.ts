// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Bind the M-011 workforce ports (employees, notification preferences and opaque reference checks) to PostgreSQL.
// SCOPE: Tenant-scoped employee reads/writes with access versions and orphan flags, notification-preference persistence,
//        department/position catalog adapters and the identity/position reference ports. Business rules stay in M-011.
// DEPENDS: M-002 PgClient/PgExecutor and exact-value helpers; M-011 EmployeeRepository/NotificationPreferenceRepository and
//          reference ports; M-014-owned positions referenced by id or code.
// LINKS: docs/modules/M-061.xml; docs/modules/M-011.xml; docs/verification/V-M-061.xml
// END_MODULE_CONTRACT

// START_MODULE_MAP
// createWorkforceRepositories -> EmployeeRepository + NotificationPreferenceRepository + department/position adapters
// mapEmployee -> Employee with bigint minutes, access version and computed orphanedReferences
// EMPLOYEE_COLUMNS/PREFERENCE_COLUMNS/... -> internal allowlists for versioned updates
// deliveryWindows -> JSONB <-> readonly DeliveryWindow[] (no other dynamic JSONB use)
// createIdentityUserReferencePort/createPositionReferencePort -> M-011 opaque reference checks
// END_MODULE_MAP

// START_CHANGE_SUMMARY
// - Adapt M-011 to employees, employee_notification_preferences, departments and positions.
// - Keep access_version numeric for M-003 session revocation and map planned_daily_minutes as exact bigint minutes.
// - Prefer a live (non-deleted) employee for findByUserRef so a rehire never evaluates a deleted predecessor.
// - Compute orphanedReferences from joined soft-deletion flags of manager/deputy/curator/parent rows.
// - telegramAccount/skype have no M-060 column: reads return null and writes carrying a value are rejected with
//   POSTGRESCORE_INVALID_INPUT instead of silently dropping directory data (reported deferral).
// - Department/position catalog adapters are a bounded add-on for the M-011 directory and reference ports.
// END_CHANGE_SUMMARY

import {
  EMPLOYMENT_STATUSES,
} from "../../../../domain/src/workforce/index";
import type {
  DeliveryWindow,
  Employee,
  EmployeeRelationField,
  EmployeeRepository,
  EmploymentStatus,
  IdentityUserReferencePort,
  NotificationPreference,
  NotificationPreferenceRepository,
  PositionReferencePort,
  WorkforceRepositories,
} from "../../../../domain/src/workforce/index";
import type { PgExecutor, PgRow, UtcTimestamp } from "../../foundation/index";
import { PostgresCoreInputError, PostgresCorePolicyError } from "./errors";
import {
  type CoreConnection,
  type CoreRepositoryOptions,
  applyVersionedUpdate,
  assertUuid,
  isUuid,
  optionalBoundedString,
  queryScoped,
  requireBoundedString,
  resolveCoreOptions,
  runScoped,
  tenantMatches,
  toBigInt,
  toBoolean,
  toJsonValue,
  toNullableDateOnly,
  toNullableTimestamp,
  toTimestamp,
} from "./scope";

const EMPLOYMENT_STATUS_SET: ReadonlySet<string> = new Set(EMPLOYMENT_STATUSES);

const EMPLOYEE_COLUMNS = Object.freeze([
  "source_uuid",
  "is_deleted",
  "deleted_at",
  "deleted_by",
  "source_code",
  "name",
  "last_name",
  "first_name",
  "middle_name",
  "phone",
  "mailbox_ref",
  "photo_ref",
  "position_id",
  "position_ref",
  "department_id",
  "user_id",
  "source_user_ref",
  "manager_id",
  "deputy_id",
  "curator_id",
  "parent_id",
  "is_trainee",
  "is_group",
  "employment_status",
  "hire_date",
  "dismissal_date",
  "planned_daily_minutes",
  "access_version",
] as const);

const PREFERENCE_COLUMNS = Object.freeze([
  "comment_email",
  "comment_telegram",
  "delivery_windows",
  "daily_digest_minute",
  "updated_by",
] as const);

const DEPARTMENT_COLUMNS = Object.freeze([
  "parent_id",
  "code",
  "name",
  "kind",
  "is_active",
] as const);

const POSITION_COLUMNS = Object.freeze([
  "code",
  "name",
  "department_id",
  "grade",
  "is_active",
] as const);

const EMPLOYEE_SELECT = `SELECT e.id, e.tenant_id, e.version, e.created_at, e.updated_at,
         e.source_uuid, e.source_ref, e.human_number, e.is_deleted, e.deleted_at, e.deleted_by,
         e.access_version, e.source_code, e.name, e.last_name, e.first_name, e.middle_name,
         e.phone, e.mailbox_ref, e.photo_ref, e.position_id, e.position_ref, e.department_id,
         e.user_id, e.source_user_ref, e.manager_id, e.deputy_id, e.curator_id, e.parent_id,
         e.is_trainee, e.is_group, e.employment_status, e.hire_date, e.dismissal_date,
         e.planned_daily_minutes,
         (e.manager_id IS NOT NULL AND COALESCE(m.is_deleted, false)) AS manager_deleted,
         (e.deputy_id IS NOT NULL AND COALESCE(d.is_deleted, false)) AS deputy_deleted,
         (e.curator_id IS NOT NULL AND COALESCE(c.is_deleted, false)) AS curator_deleted,
         (e.parent_id IS NOT NULL AND COALESCE(p.is_deleted, false)) AS parent_deleted
    FROM employees e
    LEFT JOIN employees m ON m.tenant_id = e.tenant_id AND m.id = e.manager_id
    LEFT JOIN employees d ON d.tenant_id = e.tenant_id AND d.id = e.deputy_id
    LEFT JOIN employees c ON c.tenant_id = e.tenant_id AND c.id = e.curator_id
    LEFT JOIN employees p ON p.tenant_id = e.tenant_id AND p.id = e.parent_id`;

function requireEmploymentStatus(value: unknown): EmploymentStatus {
  if (typeof value !== "string" || !EMPLOYMENT_STATUS_SET.has(value)) {
    throw new PostgresCoreInputError("A stored employment status is invalid.", {
      field: "employment_status",
    });
  }
  return value as EmploymentStatus;
}

function relationOrphans(row: PgRow): readonly EmployeeRelationField[] {
  const orphaned: EmployeeRelationField[] = [];
  if (row.manager_deleted === true) {
    orphaned.push("managerId");
  }
  if (row.curator_deleted === true) {
    orphaned.push("curatorId");
  }
  if (row.deputy_deleted === true) {
    orphaned.push("deputyId");
  }
  if (row.parent_deleted === true) {
    orphaned.push("parentId");
  }
  return Object.freeze(orphaned);
}

function mapEmployee(row: PgRow): Employee {
  const accessVersion = Number(toBigInt(row.access_version, "access_version"));
  if (!Number.isSafeInteger(accessVersion) || accessVersion < 0) {
    throw new PostgresCoreInputError("The stored access version is unsupported.", {
      field: "access_version",
    });
  }
  const minutes = row.planned_daily_minutes === null || row.planned_daily_minutes === undefined
    ? null
    : Number(toBigInt(row.planned_daily_minutes, "planned_daily_minutes"));
  if (minutes !== null && (!Number.isSafeInteger(minutes) || minutes < 0 || minutes > 1440)) {
    throw new PostgresCoreInputError("The stored planned daily load is invalid.", {
      field: "planned_daily_minutes",
    });
  }
  return Object.freeze({
    id: assertUuid(row.id, "id"),
    tenantId: assertUuid(row.tenant_id, "tenant_id"),
    version: toBigInt(row.version, "version"),
    accessVersion,
    sourceCode: optionalBoundedString(row.source_code, "source_code", 9),
    sourceUuid: optionalBoundedString(row.source_uuid, "source_uuid", 64),
    name: optionalBoundedString(row.name, "name", 256),
    lastName: requireBoundedString(row.last_name, "last_name", 256),
    firstName: requireBoundedString(row.first_name, "first_name", 256),
    middleName: optionalBoundedString(row.middle_name, "middle_name", 256),
    phone: optionalBoundedString(row.phone, "phone", 64),
    mailboxRef: optionalBoundedString(row.mailbox_ref, "mailbox_ref", 256),
    photoRef: optionalBoundedString(row.photo_ref, "photo_ref", 256),
    positionRef: optionalBoundedString(row.position_ref, "position_ref", 256) ??
      (isUuid(row.position_id) ? row.position_id : null),
    userRef: isUuid(row.user_id) ? row.user_id : null,
    sourceUserRef: optionalBoundedString(row.source_user_ref, "source_user_ref", 256),
    managerId: isUuid(row.manager_id) ? row.manager_id : null,
    deputyId: isUuid(row.deputy_id) ? row.deputy_id : null,
    curatorId: isUuid(row.curator_id) ? row.curator_id : null,
    isTrainee: toBoolean(row.is_trainee, "is_trainee"),
    parentId: isUuid(row.parent_id) ? row.parent_id : null,
    isGroup: toBoolean(row.is_group, "is_group"),
    employmentStatus: requireEmploymentStatus(row.employment_status),
    hireDate: toNullableDateOnly(row.hire_date, "hire_date"),
    plannedDailyLoadMinutes: minutes,
    telegramAccount: null,
    skype: null,
    orphanedReferences: relationOrphans(row),
    isDeleted: toBoolean(row.is_deleted, "is_deleted"),
    deletedAt: toNullableTimestamp(row.deleted_at, "deleted_at"),
    deletedBy: optionalBoundedString(row.deleted_by, "deleted_by", 64),
    createdAt: toTimestamp(row.created_at, "created_at"),
    updatedAt: toTimestamp(row.updated_at, "updated_at"),
  });
}

function rejectUnrepresentableEmployee(record: Employee): void {
  if (record.telegramAccount !== null) {
    throw new PostgresCoreInputError(
      "telegramAccount cannot be persisted by the current persistence schema.",
      { entity: "employee", field: "telegramAccount" },
    );
  }
  if (record.skype !== null) {
    throw new PostgresCoreInputError(
      "skype cannot be persisted by the current persistence schema.",
      { entity: "employee", field: "skype" },
    );
  }
}

function employeeValues(record: Employee): Readonly<Record<string, unknown>> {
  return {
    source_uuid: record.sourceUuid,
    is_deleted: record.isDeleted,
    deleted_at: record.deletedAt,
    deleted_by: record.deletedBy,
    source_code: record.sourceCode,
    name: record.name,
    last_name: record.lastName,
    first_name: record.firstName,
    middle_name: record.middleName,
    phone: record.phone,
    mailbox_ref: record.mailboxRef,
    photo_ref: record.photoRef,
    position_id: null,
    position_ref: record.positionRef,
    department_id: null,
    user_id: record.userRef,
    source_user_ref: record.sourceUserRef,
    manager_id: record.managerId,
    deputy_id: record.deputyId,
    curator_id: record.curatorId,
    parent_id: record.parentId,
    is_trainee: record.isTrainee,
    is_group: record.isGroup,
    employment_status: record.employmentStatus,
    hire_date: record.hireDate,
    dismissal_date: null,
    planned_daily_minutes: record.plannedDailyLoadMinutes === null
      ? null
      : BigInt(record.plannedDailyLoadMinutes),
    access_version: BigInt(record.accessVersion),
  };
}

function mapDeliveryWindows(value: unknown): readonly DeliveryWindow[] {
  const parsed = toJsonValue(value, "delivery_windows");
  if (parsed === null) {
    return Object.freeze([]);
  }
  if (!Array.isArray(parsed)) {
    throw new PostgresCoreInputError("Stored delivery windows are invalid.", {
      field: "delivery_windows",
    });
  }
  const windows: DeliveryWindow[] = [];
  for (const entry of parsed) {
    if (entry === null || typeof entry !== "object") {
      throw new PostgresCoreInputError("A stored delivery window is invalid.", {
        field: "delivery_windows",
      });
    }
    const record = entry as { readonly startMinute?: unknown; readonly endMinute?: unknown };
    if (
      typeof record.startMinute !== "number" ||
      typeof record.endMinute !== "number" ||
      !Number.isInteger(record.startMinute) ||
      !Number.isInteger(record.endMinute) ||
      record.startMinute < 0 ||
      record.startMinute > 1439 ||
      record.endMinute < 0 ||
      record.endMinute > 1439
    ) {
      throw new PostgresCoreInputError("A stored delivery window is invalid.", {
        field: "delivery_windows",
      });
    }
    windows.push(
      Object.freeze({ startMinute: record.startMinute, endMinute: record.endMinute }),
    );
  }
  return Object.freeze(windows);
}

function mapPreference(row: PgRow): NotificationPreference {
  const digest = row.daily_digest_minute;
  if (
    digest !== null &&
    digest !== undefined &&
    (typeof digest !== "number" || !Number.isInteger(digest) || digest < 0 || digest > 1439)
  ) {
    throw new PostgresCoreInputError("The stored digest minute is invalid.", {
      field: "daily_digest_minute",
    });
  }
  return Object.freeze({
    employeeId: assertUuid(row.employee_id, "employee_id"),
    tenantId: assertUuid(row.tenant_id, "tenant_id"),
    version: toBigInt(row.version, "version"),
    commentEmail: toBoolean(row.comment_email, "comment_email"),
    commentTelegram: toBoolean(row.comment_telegram, "comment_telegram"),
    deliveryWindows: mapDeliveryWindows(row.delivery_windows),
    dailyDigestMinute: digest === undefined ? null : (digest as number | null),
    createdAt: toTimestamp(row.created_at, "created_at"),
    updatedAt: toTimestamp(row.updated_at, "updated_at"),
    updatedBy: assertUuid(row.updated_by, "updated_by"),
  });
}

function preferenceValues(record: NotificationPreference): Readonly<Record<string, unknown>> {
  return {
    comment_email: record.commentEmail,
    comment_telegram: record.commentTelegram,
    delivery_windows: JSON.stringify(
      record.deliveryWindows.map((window) => ({
        startMinute: window.startMinute,
        endMinute: window.endMinute,
      })),
    ),
    daily_digest_minute: record.dailyDigestMinute,
    updated_by: record.updatedBy,
  };
}

export interface DepartmentRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly version: bigint;
  readonly parentId: string | null;
  readonly code: string;
  readonly name: string;
  readonly kind: string;
  readonly isActive: boolean;
  readonly createdAt: UtcTimestamp;
  readonly updatedAt: UtcTimestamp;
}

export interface PositionRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly version: bigint;
  readonly code: string;
  readonly name: string;
  readonly departmentId: string | null;
  readonly grade: string | null;
  readonly isActive: boolean;
  readonly createdAt: UtcTimestamp;
  readonly updatedAt: UtcTimestamp;
}

export interface DepartmentRepository {
  readonly findById: (id: string) => Promise<DepartmentRecord | null>;
  readonly listByTenant: (tenantId: string) => Promise<readonly DepartmentRecord[]>;
  readonly insert: (record: DepartmentRecord) => Promise<void>;
  readonly save: (record: DepartmentRecord, expectedVersion: bigint) => Promise<void>;
}

export interface PositionRepository {
  readonly findById: (id: string) => Promise<PositionRecord | null>;
  readonly listByTenant: (tenantId: string) => Promise<readonly PositionRecord[]>;
  readonly insert: (record: PositionRecord) => Promise<void>;
  readonly save: (record: PositionRecord, expectedVersion: bigint) => Promise<void>;
}

export interface BoundWorkforceRepositories extends WorkforceRepositories {
  readonly departments: DepartmentRepository;
  readonly positions: PositionRepository;
  readonly identityUsers: IdentityUserReferencePort;
  readonly positionReference: PositionReferencePort;
}

function mapDepartment(row: PgRow): DepartmentRecord {
  return Object.freeze({
    id: assertUuid(row.id, "id"),
    tenantId: assertUuid(row.tenant_id, "tenant_id"),
    version: toBigInt(row.version, "version"),
    parentId: isUuid(row.parent_id) ? row.parent_id : null,
    code: requireBoundedString(row.code, "code", 64),
    name: requireBoundedString(row.name, "name", 256),
    kind: requireBoundedString(row.kind, "kind", 64),
    isActive: toBoolean(row.is_active, "is_active"),
    createdAt: toTimestamp(row.created_at, "created_at"),
    updatedAt: toTimestamp(row.updated_at, "updated_at"),
  });
}

function mapPosition(row: PgRow): PositionRecord {
  return Object.freeze({
    id: assertUuid(row.id, "id"),
    tenantId: assertUuid(row.tenant_id, "tenant_id"),
    version: toBigInt(row.version, "version"),
    code: requireBoundedString(row.code, "code", 64),
    name: requireBoundedString(row.name, "name", 256),
    departmentId: isUuid(row.department_id) ? row.department_id : null,
    grade: optionalBoundedString(row.grade, "grade", 64),
    isActive: toBoolean(row.is_active, "is_active"),
    createdAt: toTimestamp(row.created_at, "created_at"),
    updatedAt: toTimestamp(row.updated_at, "updated_at"),
  });
}

// START_BLOCK_WORKFORCE_REPOSITORIES
export function createWorkforceRepositories(
  connection: CoreConnection,
  options: CoreRepositoryOptions,
): BoundWorkforceRepositories {
  const resolved = resolveCoreOptions(options);

  async function readEmployee(
    executor: PgExecutor,
    predicate: string,
    params: readonly unknown[],
    order: string,
  ): Promise<Employee | null> {
    const result = await queryScoped<PgRow>(
      executor,
      resolved,
      `${EMPLOYEE_SELECT} WHERE e.tenant_id = $1 AND ${predicate} ${order} LIMIT 1`,
      [resolved.scope.tenantId, ...params],
    );
    const row = result.rows[0];
    return row === undefined ? null : mapEmployee(row);
  }

  const employees: EmployeeRepository = Object.freeze({
    findById: async (id: string): Promise<Employee | null> => {
      const employeeId = assertUuid(id, "id");
      return runScoped(connection, resolved, "employee", (executor) =>
        readEmployee(executor, "e.id = $2", [employeeId], ""),
      );
    },

    findByUserRef: async (tenantId: string, userRef: string): Promise<Employee | null> => {
      if (!tenantMatches(resolved, tenantId)) {
        return null;
      }
      const actorId = assertUuid(userRef, "userRef");
      return runScoped(connection, resolved, "employee", (executor) =>
        readEmployee(
          executor,
          "e.user_id = $2",
          [actorId],
          "ORDER BY e.is_deleted ASC, e.created_at DESC, e.id DESC",
        ),
      );
    },

    findBySourceCode: async (
      tenantId: string,
      sourceCode: string,
    ): Promise<Employee | null> => {
      if (!tenantMatches(resolved, tenantId)) {
        return null;
      }
      const code = requireBoundedString(sourceCode, "sourceCode", 9);
      return runScoped(connection, resolved, "employee", (executor) =>
        readEmployee(
          executor,
          "e.source_code = $2 AND e.is_deleted = false",
          [code],
          "ORDER BY e.created_at DESC, e.id DESC",
        ),
      );
    },

    listByTenant: async (tenantId: string): Promise<readonly Employee[]> => {
      if (!tenantMatches(resolved, tenantId)) {
        return Object.freeze([]);
      }
      return runScoped(connection, resolved, "employee", async (executor) => {
        const result = await queryScoped<PgRow>(
          executor,
          resolved,
          `${EMPLOYEE_SELECT} WHERE e.tenant_id = $1 ORDER BY e.source_code, e.name, e.id`,
          [resolved.scope.tenantId],
        );
        return Object.freeze(result.rows.map(mapEmployee));
      });
    },

    insert: async (record: Employee): Promise<void> => {
      if (record === null || typeof record !== "object") {
        throw new PostgresCoreInputError("An employee record is required.", { field: "record" });
      }
      if (record.tenantId !== resolved.scope.tenantId) {
        throw new PostgresCorePolicyError("The employee belongs to a different tenant.", {
          entity: "employee",
          field: "tenantId",
        });
      }
      rejectUnrepresentableEmployee(record);
      await runScoped(connection, resolved, "employee", async (executor) => {
        await queryScoped(
          executor,
          resolved,
          `INSERT INTO employees (
             id, tenant_id, version, created_at, updated_at, source_uuid, source_ref, human_number,
             is_deleted, deleted_at, deleted_by, access_version, source_code, name, last_name,
             first_name, middle_name, phone, mailbox_ref, photo_ref, position_id, position_ref,
             department_id, user_id, source_user_ref, manager_id, deputy_id, curator_id, parent_id,
             is_trainee, is_group, employment_status, hire_date, dismissal_date, planned_daily_minutes
           ) VALUES (
             $1, $2, $3, $4, $5, $6, NULL, NULL,
             $7, $8, $9, $10, $11, $12, $13,
             $14, $15, $16, $17, $18, NULL, $19,
             NULL, $20, $21, $22, $23, $24, $25,
             $26, $27, $28, $29, NULL, $30
           )`,
          [
            assertUuid(record.id, "id"),
            resolved.scope.tenantId,
            toBigInt(record.version, "version").toString(),
            record.createdAt,
            record.updatedAt,
            record.sourceUuid,
            record.isDeleted,
            record.deletedAt,
            record.deletedBy,
            BigInt(record.accessVersion),
            record.sourceCode,
            record.name,
            record.lastName,
            record.firstName,
            record.middleName,
            record.phone,
            record.mailboxRef,
            record.photoRef,
            record.positionRef,
            record.userRef,
            record.sourceUserRef,
            record.managerId,
            record.deputyId,
            record.curatorId,
            record.parentId,
            record.isTrainee,
            record.isGroup,
            record.employmentStatus,
            record.hireDate,
            record.plannedDailyLoadMinutes === null
              ? null
              : BigInt(record.plannedDailyLoadMinutes),
          ],
        );
      });
    },

    save: async (record: Employee, expectedVersion: bigint): Promise<void> => {
      if (record === null || typeof record !== "object") {
        throw new PostgresCoreInputError("An employee record is required.", { field: "record" });
      }
      if (record.tenantId !== resolved.scope.tenantId) {
        throw new PostgresCorePolicyError("The employee belongs to a different tenant.", {
          entity: "employee",
          field: "tenantId",
        });
      }
      rejectUnrepresentableEmployee(record);
      await runScoped(connection, resolved, "employee", async (executor) => {
        await applyVersionedUpdate(executor, {
          table: "employees",
          columns: EMPLOYEE_COLUMNS,
          options: resolved,
          id: record.id,
          expectedVersion: toBigInt(expectedVersion, "expectedVersion"),
          values: employeeValues(record),
          entity: "employee",
          missing: "throw",
        });
      });
    },
  });

  const notificationPreferences: NotificationPreferenceRepository = Object.freeze({
    findByEmployeeId: async (
      employeeId: string,
    ): Promise<NotificationPreference | null> => {
      const id = assertUuid(employeeId, "employeeId");
      return runScoped(connection, resolved, "notificationPreference", async (executor) => {
        const result = await queryScoped<PgRow>(
          executor,
          resolved,
          `SELECT id, tenant_id, version, created_at, updated_at, employee_id, comment_email,
                  comment_telegram, delivery_windows, daily_digest_minute, updated_by
             FROM employee_notification_preferences
            WHERE tenant_id = $1 AND employee_id = $2
            ORDER BY created_at, id LIMIT 1`,
          [resolved.scope.tenantId, id],
        );
        const row = result.rows[0];
        return row === undefined ? null : mapPreference(row);
      });
    },

    insert: async (record: NotificationPreference): Promise<void> => {
      if (record === null || typeof record !== "object") {
        throw new PostgresCoreInputError("A notification preference is required.", {
          field: "record",
        });
      }
      if (record.tenantId !== resolved.scope.tenantId) {
        throw new PostgresCorePolicyError("The preference belongs to a different tenant.", {
          entity: "notificationPreference",
          field: "tenantId",
        });
      }
      await runScoped(connection, resolved, "notificationPreference", async (executor) => {
        await queryScoped(
          executor,
          resolved,
          `INSERT INTO employee_notification_preferences (
             id, tenant_id, version, created_at, updated_at, employee_id, comment_email,
             comment_telegram, delivery_windows, daily_digest_minute, updated_by
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
          [
            assertUuid(resolved.ids(), "notificationPreference.id"),
            resolved.scope.tenantId,
            toBigInt(record.version, "version").toString(),
            record.createdAt,
            record.updatedAt,
            assertUuid(record.employeeId, "employeeId"),
            record.commentEmail,
            record.commentTelegram,
            JSON.stringify(record.deliveryWindows),
            record.dailyDigestMinute,
            assertUuid(record.updatedBy, "updatedBy"),
          ],
        );
      });
    },

    save: async (
      record: NotificationPreference,
      expectedVersion: bigint,
    ): Promise<void> => {
      if (record === null || typeof record !== "object") {
        throw new PostgresCoreInputError("A notification preference is required.", {
          field: "record",
        });
      }
      if (record.tenantId !== resolved.scope.tenantId) {
        throw new PostgresCorePolicyError("The preference belongs to a different tenant.", {
          entity: "notificationPreference",
          field: "tenantId",
        });
      }
      assertUuid(record.employeeId, "employeeId");
      await runScoped(connection, resolved, "notificationPreference", async (executor) => {
        const result = await queryScoped<PgRow>(
          executor,
          resolved,
          `SELECT id FROM employee_notification_preferences
            WHERE tenant_id = $1 AND employee_id = $2 ORDER BY created_at, id LIMIT 1`,
          [resolved.scope.tenantId, record.employeeId],
        );
        const id = result.rows[0]?.id;
        if (!isUuid(id)) {
          throw new PostgresCoreInputError("A preference row is required before an update.", {
            entity: "notificationPreference",
            field: "employeeId",
          });
        }
        await applyVersionedUpdate(executor, {
          table: "employee_notification_preferences",
          columns: PREFERENCE_COLUMNS,
          options: resolved,
          id,
          expectedVersion: toBigInt(expectedVersion, "expectedVersion"),
          values: preferenceValues(record),
          entity: "notificationPreference",
          missing: "throw",
        });
      });
    },
  });

  const departments: DepartmentRepository = Object.freeze({
    findById: async (id: string): Promise<DepartmentRecord | null> => {
      const departmentId = assertUuid(id, "id");
      return runScoped(connection, resolved, "department", async (executor) => {
        const result = await queryScoped<PgRow>(
          executor,
          resolved,
          `SELECT id, tenant_id, version, created_at, updated_at, parent_id, code, name, kind, is_active
             FROM departments WHERE tenant_id = $1 AND id = $2 LIMIT 1`,
          [resolved.scope.tenantId, departmentId],
        );
        const row = result.rows[0];
        return row === undefined ? null : mapDepartment(row);
      });
    },

    listByTenant: async (tenantId: string): Promise<readonly DepartmentRecord[]> => {
      if (!tenantMatches(resolved, tenantId)) {
        return Object.freeze([]);
      }
      return runScoped(connection, resolved, "department", async (executor) => {
        const result = await queryScoped<PgRow>(
          executor,
          resolved,
          `SELECT id, tenant_id, version, created_at, updated_at, parent_id, code, name, kind, is_active
             FROM departments WHERE tenant_id = $1 ORDER BY code, id`,
          [resolved.scope.tenantId],
        );
        return Object.freeze(result.rows.map(mapDepartment));
      });
    },

    insert: async (record: DepartmentRecord): Promise<void> => {
      if (record.tenantId !== resolved.scope.tenantId) {
        throw new PostgresCorePolicyError("The department belongs to a different tenant.", {
          entity: "department",
          field: "tenantId",
        });
      }
      await runScoped(connection, resolved, "department", async (executor) => {
        await queryScoped(
          executor,
          resolved,
          `INSERT INTO departments (
             id, tenant_id, version, created_at, updated_at, parent_id, code, name, kind, is_active
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
          [
            assertUuid(record.id, "id"),
            resolved.scope.tenantId,
            toBigInt(record.version, "version").toString(),
            record.createdAt,
            record.updatedAt,
            record.parentId,
            record.code,
            record.name,
            record.kind,
            record.isActive,
          ],
        );
      });
    },

    save: async (record: DepartmentRecord, expectedVersion: bigint): Promise<void> => {
      if (record.tenantId !== resolved.scope.tenantId) {
        throw new PostgresCorePolicyError("The department belongs to a different tenant.", {
          entity: "department",
          field: "tenantId",
        });
      }
      await runScoped(connection, resolved, "department", async (executor) => {
        await applyVersionedUpdate(executor, {
          table: "departments",
          columns: DEPARTMENT_COLUMNS,
          options: resolved,
          id: record.id,
          expectedVersion: toBigInt(expectedVersion, "expectedVersion"),
          values: {
            parent_id: record.parentId,
            code: record.code,
            name: record.name,
            kind: record.kind,
            is_active: record.isActive,
          },
          entity: "department",
          missing: "throw",
        });
      });
    },
  });

  const positions: PositionRepository = Object.freeze({
    findById: async (id: string): Promise<PositionRecord | null> => {
      const positionId = assertUuid(id, "id");
      return runScoped(connection, resolved, "position", async (executor) => {
        const result = await queryScoped<PgRow>(
          executor,
          resolved,
          `SELECT id, tenant_id, version, created_at, updated_at, code, name, department_id, grade, is_active
             FROM positions WHERE tenant_id = $1 AND id = $2 LIMIT 1`,
          [resolved.scope.tenantId, positionId],
        );
        const row = result.rows[0];
        return row === undefined ? null : mapPosition(row);
      });
    },

    listByTenant: async (tenantId: string): Promise<readonly PositionRecord[]> => {
      if (!tenantMatches(resolved, tenantId)) {
        return Object.freeze([]);
      }
      return runScoped(connection, resolved, "position", async (executor) => {
        const result = await queryScoped<PgRow>(
          executor,
          resolved,
          `SELECT id, tenant_id, version, created_at, updated_at, code, name, department_id, grade, is_active
             FROM positions WHERE tenant_id = $1 ORDER BY code, id`,
          [resolved.scope.tenantId],
        );
        return Object.freeze(result.rows.map(mapPosition));
      });
    },

    insert: async (record: PositionRecord): Promise<void> => {
      if (record.tenantId !== resolved.scope.tenantId) {
        throw new PostgresCorePolicyError("The position belongs to a different tenant.", {
          entity: "position",
          field: "tenantId",
        });
      }
      await runScoped(connection, resolved, "position", async (executor) => {
        await queryScoped(
          executor,
          resolved,
          `INSERT INTO positions (
             id, tenant_id, version, created_at, updated_at, code, name, department_id, grade, is_active
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
          [
            assertUuid(record.id, "id"),
            resolved.scope.tenantId,
            toBigInt(record.version, "version").toString(),
            record.createdAt,
            record.updatedAt,
            record.code,
            record.name,
            record.departmentId,
            record.grade,
            record.isActive,
          ],
        );
      });
    },

    save: async (record: PositionRecord, expectedVersion: bigint): Promise<void> => {
      if (record.tenantId !== resolved.scope.tenantId) {
        throw new PostgresCorePolicyError("The position belongs to a different tenant.", {
          entity: "position",
          field: "tenantId",
        });
      }
      await runScoped(connection, resolved, "position", async (executor) => {
        await applyVersionedUpdate(executor, {
          table: "positions",
          columns: POSITION_COLUMNS,
          options: resolved,
          id: record.id,
          expectedVersion: toBigInt(expectedVersion, "expectedVersion"),
          values: {
            code: record.code,
            name: record.name,
            department_id: record.departmentId,
            grade: record.grade,
            is_active: record.isActive,
          },
          entity: "position",
          missing: "throw",
        });
      });
    },
  });

  const identityUsers: IdentityUserReferencePort = Object.freeze({
    exists: async (input: {
      readonly tenantId: string;
      readonly userRef: string;
    }): Promise<boolean> => {
      if (!tenantMatches(resolved, input.tenantId)) {
        return false;
      }
      const userRef = assertUuid(input.userRef, "userRef");
      return runScoped(connection, resolved, "identityUser", async (executor) => {
        const result = await queryScoped<PgRow>(
          executor,
          resolved,
          `SELECT id FROM identity_users WHERE tenant_id = $1 AND id = $2 LIMIT 1`,
          [resolved.scope.tenantId, userRef],
        );
        return result.rows.length > 0;
      });
    },
  });

  const positionReference: PositionReferencePort = Object.freeze({
    exists: async (input: {
      readonly tenantId: string;
      readonly positionRef: string;
    }): Promise<boolean> => {
      if (!tenantMatches(resolved, input.tenantId)) {
        return false;
      }
      const reference = requireBoundedString(input.positionRef, "positionRef", 256);
      return runScoped(connection, resolved, "position", async (executor) => {
        const result = await queryScoped<PgRow>(
          executor,
          resolved,
          `SELECT id FROM positions
            WHERE tenant_id = $1 AND (id::text = $2 OR code = $2)
            LIMIT 1`,
          [resolved.scope.tenantId, reference],
        );
        return result.rows.length > 0;
      });
    },
  });

  return Object.freeze({
    employees,
    notificationPreferences,
    departments,
    positions,
    identityUsers,
    positionReference,
  });
}
// END_BLOCK_WORKFORCE_REPOSITORIES

