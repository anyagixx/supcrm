import { describe, expect, test } from "bun:test";
import type { Clock, UtcTimestamp } from "@sup/data/foundation";
import { toUtcTimestamp } from "@sup/data/foundation";
import { IDENTITY_PERMISSIONS } from "@sup/domain/identity";
import {
  createInMemorySecretReferenceResolver,
  parseSecretReference,
} from "@sup/domain/infrastructure";
import {
  ADMIN_AUDIT_ACTIONS,
  ADMIN_LOG_MARKERS,
  ADMIN_PERMISSIONS,
  ADMIN_ROW_SCOPES,
  ADMIN_SUBJECT_KINDS,
  AdminInvalidInputError,
  AdminOperationsError,
  type AdminAccessGroupSeed,
  type AdminActor,
  type AdminAuditEntry,
  type AdminConsoleApi,
  type AdminJobRunView,
  type AdminJobInspectionSeed,
  type AdminRepository,
  type AdminRoleSeed,
  type AdminUserRecord,
  type AdminUserSeed,
  type BackupRestorePort,
  type CreateAdminConsoleOptions,
  type ImportOrchestrationPort,
  type InMemoryAdminAuditSink,
  type InMemoryJobAdministrationPort,
  createAdminConsole,
  createCapturingAdminLogger,
  createInMemoryAdminAuditSink,
  createInMemoryAdminRepository,
  createInMemoryBackupRestorePort,
  createInMemoryEffectivePermissionResolver,
  createInMemoryImportOrchestrationPort,
  createInMemoryJobAdministrationPort,
  createJobAdministrationAdapter,
  isAdminOperationsError,
  toAdminUserView,
} from "./index";
import type { JobScheduler } from "../jobs/index";

// ---------------------------------------------------------------------------
// Fixtures and harness
// ---------------------------------------------------------------------------

const NOW = toUtcTimestamp("2026-11-28T12:00:00.000Z");
const TENANT_A = "tenant-a";
const TENANT_B = "tenant-b";
const PASSWORD_REF = "vault://kv/sup/users/target/password";

const ACTOR: AdminActor = Object.freeze({
  id: "admin-1",
  kind: "internal",
  tenantId: TENANT_A,
  roles: Object.freeze(["administrator"] as const),
  permissions: Object.freeze(["user:manage"] as const),
});

const CONTEXT = Object.freeze({
  correlationId: "corr-1",
  reason: "administrative change",
});

interface ClockHarness {
  readonly clock: Clock;
  now(): UtcTimestamp;
  advance(milliseconds: number): void;
}

function createClock(start: string): ClockHarness {
  let current = Date.parse(start);
  return {
    clock: { now: () => new Date(current) },
    now: () => new Date(current).toISOString() as UtcTimestamp,
    advance: (milliseconds: number) => {
      current += milliseconds;
    },
  };
}

function createIds(prefix = "id"): () => string {
  let next = 0;
  return () => {
    next += 1;
    return `${prefix}-${next}`;
  };
}

const ROLE_TECH: AdminRoleSeed = Object.freeze({
  id: "role-tech",
  tenantId: TENANT_A,
  name: "Tech support",
  permissions: Object.freeze([
    "task:read",
    "task:update",
    "project:read",
  ] as const),
});

const ROLE_PAYROLL: AdminRoleSeed = Object.freeze({
  id: "role-payroll",
  tenantId: TENANT_A,
  name: "Payroll",
  permissions: Object.freeze(["payroll:read"] as const),
});

const GROUP_MANAGERS: AdminAccessGroupSeed = Object.freeze({
  id: "group-managers",
  tenantId: TENANT_A,
  name: "Managers",
  permissions: Object.freeze(["project:read", "task:assign"] as const),
});

const USER_TARGET: AdminUserSeed = Object.freeze({
  id: "user-target",
  tenantId: TENANT_A,
  kind: "internal",
  login: "target",
  displayName: "Target User",
  employerId: "employer-a",
  roleIds: Object.freeze(["role-tech"]),
  groupIds: Object.freeze(["group-managers"]),
  passwordSecretRef: PASSWORD_REF,
});

interface HarnessOptions {
  readonly users?: readonly AdminUserSeed[];
  readonly roles?: readonly AdminRoleSeed[];
  readonly accessGroups?: readonly AdminAccessGroupSeed[];
  readonly claims?: Parameters<typeof createInMemoryEffectivePermissionResolver>[0];
  readonly jobs?: readonly AdminJobInspectionSeed[];
  readonly runs?: readonly AdminJobRunView[];
  readonly backups?: Parameters<typeof createInMemoryBackupRestorePort>[0]["backups"];
  readonly entityCounts?: Parameters<typeof createInMemoryBackupRestorePort>[0]["entityCounts"];
  readonly backupWrap?: (port: BackupRestorePort) => BackupRestorePort;
  readonly importOptions?: Omit<
    Parameters<typeof createInMemoryImportOrchestrationPort>[0],
    "idGenerator"
  >;
}

interface Harness {
  readonly admin: AdminConsoleApi;
  readonly repository: AdminRepository;
  readonly audit: InMemoryAdminAuditSink;
  readonly logs: ReturnType<typeof createCapturingAdminLogger>;
  readonly clock: ClockHarness;
  readonly jobs: InMemoryJobAdministrationPort;
  readonly backups: BackupRestorePort;
  readonly imports: ImportOrchestrationPort;
  readonly ids: () => string;
}

function createHarness(options: HarnessOptions = {}): Harness {
  const clock = createClock(NOW);
  const ids = createIds();
  const audit = createInMemoryAdminAuditSink();
  const logs = createCapturingAdminLogger();
  const repository = createInMemoryAdminRepository({
    users: options.users,
    roles: options.roles,
    accessGroups: options.accessGroups,
  });
  const secretResolver = createInMemorySecretReferenceResolver([
    {
      reference: parseSecretReference(PASSWORD_REF),
      provider: "kv",
      available: true,
    },
  ]);
  const effectivePermissions = createInMemoryEffectivePermissionResolver(
    options.claims ?? [],
  );
  const jobs = createInMemoryJobAdministrationPort({
    clock: clock.clock,
    idGenerator: ids,
    jobs: options.jobs,
    runs: options.runs,
  });
  const baseBackups = createInMemoryBackupRestorePort({
    clock: clock.clock,
    idGenerator: ids,
    backups: options.backups,
    entityCounts: options.entityCounts,
  });
  const backups = options.backupWrap?.(baseBackups) ?? baseBackups;
  const imports = createInMemoryImportOrchestrationPort({
    idGenerator: ids,
    ...(options.importOptions ?? {}),
  });
  const admin = createAdminConsole({
    clock: clock.clock,
    idGenerator: ids,
    repository,
    audit,
    effectivePermissions,
    jobs,
    importOrchestrator: imports,
    backups,
    secretResolver,
    logger: logs.logger,
  });
  return { admin, repository, audit, logs, clock, jobs, backups, imports, ids };
}

function auditEntries(
  harness: Harness,
  action: AdminAuditEntry["action"],
): readonly AdminAuditEntry[] {
  return harness.audit.entries().filter((entry) => entry.action === action);
}

async function expectAdminError(
  action: () => Promise<unknown>,
  code: AdminOperationsError["code"],
): Promise<AdminOperationsError> {
  try {
    await action();
  } catch (error) {
    expect(error).toBeInstanceOf(AdminOperationsError);
    const typed = error as AdminOperationsError;
    expect(typed.code).toBe(code);
    return typed;
  }
  throw new Error(`Expected ADMINOPERATIONS error ${code}, but no error was thrown.`);
}

function jobRun(overrides: Partial<AdminJobRunView> = {}): AdminJobRunView {
  return Object.freeze({
    runId: "run-1",
    jobId: "registration-log-control",
    state: "succeeded",
    trigger: "scheduled",
    attempt: 1,
    maxAttempts: 4,
    scheduledInstant: NOW,
    startedAt: NOW,
    finishedAt: NOW,
    errorCode: null,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  });
}

// ---------------------------------------------------------------------------
// Canonical vocabulary
// ---------------------------------------------------------------------------

describe("AdminOperations canonical vocabulary", () => {
  test("mirrors the exact M-003 thirteen-permission and role vocabulary", () => {
    expect(ADMIN_PERMISSIONS).toEqual([...IDENTITY_PERMISSIONS]);
    expect(ADMIN_PERMISSIONS).toHaveLength(13);
    expect(Object.isFrozen(ADMIN_PERMISSIONS)).toBe(true);
    expect(ADMIN_AUDIT_ACTIONS.length).toBeGreaterThan(20);
    expect(ADMIN_SUBJECT_KINDS).toEqual([
      "task",
      "project",
      "user",
      "payroll",
      "rate",
    ]);
    expect(ADMIN_ROW_SCOPES).toContain("responsible");
  });

  test("rejects ad-hoc permissions on roles and groups", async () => {
    const harness = createHarness();
    let error = await expectAdminError(
      () =>
        harness.admin.access.createRole(
          ACTOR,
          {
            name: "Bad role",
            permissions: ["task:read", "job:run"] as never,
          },
          CONTEXT,
        ),
      "ADMINOPERATIONS_PERMISSION_NOT_CANONICAL",
    );
    expect(error.field).toBe("command.permissions[1]");

    error = await expectAdminError(
      () =>
        harness.admin.access.createAccessGroup(
          ACTOR,
          {
            name: "Bad group",
            permissions: ["admin:everything"] as never,
          },
          CONTEXT,
        ),
      "ADMINOPERATIONS_PERMISSION_NOT_CANONICAL",
    );
    expect(harness.audit.entries().length).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// User administration
// ---------------------------------------------------------------------------

describe("AdminOperations user administration", () => {
  test("creates, updates and deactivates a user with audited before/after evidence", async () => {
    const harness = createHarness({ roles: [ROLE_TECH], accessGroups: [GROUP_MANAGERS] });
    const created = await harness.admin.users.createUser(
      ACTOR,
      {
        login: "new.user",
        displayName: "New User",
        kind: "internal",
        employerId: "employer-a",
        roleIds: ["role-tech"],
        groupIds: ["group-managers"],
        passwordSecretRef: PASSWORD_REF,
      },
      CONTEXT,
    );
    expect(created.login).toBe("new.user");
    expect(created.version).toBe(1);
    expect(created.disabled).toBe(false);
    expect(created.credentialReferences.password).toBe(PASSWORD_REF);
    expect(created.redactedFields).toContain("passwordHash");
    expect(Object.prototype.hasOwnProperty.call(created, "password")).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(created, "token")).toBe(false);

    const createdAudit = auditEntries(harness, "user-created");
    expect(createdAudit).toHaveLength(1);
    expect(createdAudit[0]?.actorId).toBe(ACTOR.id);
    expect(createdAudit[0]?.correlationId).toBe(CONTEXT.correlationId);
    expect(createdAudit[0]?.reason).toBe(CONTEXT.reason);
    expect(createdAudit[0]?.before).toBeNull();
    expect(createdAudit[0]?.after?.["login"]).toBe("new.user");
    expect(createdAudit[0]?.after?.["passwordReference"]).toBe(PASSWORD_REF);

    harness.clock.advance(60_000);
    const updated = await harness.admin.users.updateUser(
      ACTOR,
      {
        userId: created.id,
        expectedVersion: 1,
        displayName: "Updated User",
      },
      CONTEXT,
    );
    expect(updated.displayName).toBe("Updated User");
    expect(updated.version).toBe(2);
    const updateAudit = auditEntries(harness, "user-updated");
    expect(updateAudit).toHaveLength(1);
    expect(updateAudit[0]?.before?.["displayName"]).toBe("New User");
    expect(updateAudit[0]?.after?.["displayName"]).toBe("Updated User");

    const deactivated = await harness.admin.users.deactivateUser(
      ACTOR,
      { userId: created.id, expectedVersion: 2 },
      CONTEXT,
    );
    expect(deactivated.disabled).toBe(true);
    expect(deactivated.version).toBe(3);
    const deactivateAudit = auditEntries(harness, "user-deactivated");
    expect(deactivateAudit).toHaveLength(1);
    expect(deactivateAudit[0]?.before?.["disabled"]).toBe(false);
    expect(deactivateAudit[0]?.after?.["disabled"]).toBe(true);

    // Idempotent deactivation: no version bump, still audited as unchanged.
    const again = await harness.admin.users.deactivateUser(
      ACTOR,
      { userId: created.id, expectedVersion: 3 },
      CONTEXT,
    );
    expect(again.version).toBe(3);
    expect(auditEntries(harness, "user-deactivated")[1]?.outcome).toBe("unchanged");
  });

  test("rejects stale versions and leaves committed state unchanged", async () => {
    const harness = createHarness();
    const created = await harness.admin.users.createUser(
      ACTOR,
      {
        login: "versioned",
        displayName: "Versioned",
        kind: "internal",
        employerId: "employer-a",
      },
      CONTEXT,
    );
    const updated = await harness.admin.users.updateUser(
      ACTOR,
      { userId: created.id, expectedVersion: 1, displayName: "Second" },
      CONTEXT,
    );
    expect(updated.version).toBe(2);

    await expectAdminError(
      () =>
        harness.admin.users.updateUser(
          ACTOR,
          { userId: created.id, expectedVersion: 1, displayName: "Stale" },
          CONTEXT,
        ),
      "ADMINOPERATIONS_VERSION_CONFLICT",
    );
    const current = await harness.admin.users.getUser(ACTOR, created.id);
    expect(current.version).toBe(2);
    expect(current.displayName).toBe("Second");
  });

  test("treats an identical update as unchanged without bumping the version", async () => {
    const harness = createHarness();
    const created = await harness.admin.users.createUser(
      ACTOR,
      {
        login: "noop",
        displayName: "Noop",
        kind: "internal",
        employerId: "employer-a",
      },
      CONTEXT,
    );
    const same = await harness.admin.users.updateUser(
      ACTOR,
      { userId: created.id, expectedVersion: 1, displayName: "Noop" },
      CONTEXT,
    );
    expect(same.version).toBe(1);
    const entries = auditEntries(harness, "user-updated");
    expect(entries).toHaveLength(1);
    expect(entries[0]?.outcome).toBe("unchanged");
  });

  test("rejects duplicate logins and unknown role/group references", async () => {
    const harness = createHarness({ roles: [ROLE_TECH] });
    await harness.admin.users.createUser(
      ACTOR,
      {
        login: "duplicate",
        displayName: "Duplicate",
        kind: "internal",
        employerId: "employer-a",
      },
      CONTEXT,
    );
    await expectAdminError(
      () =>
        harness.admin.users.createUser(
          ACTOR,
          {
            login: "duplicate",
            displayName: "Duplicate 2",
            kind: "internal",
            employerId: "employer-a",
          },
          CONTEXT,
        ),
      "ADMINOPERATIONS_DUPLICATE",
    );
    await expectAdminError(
      () =>
        harness.admin.users.createUser(
          ACTOR,
          {
            login: "missing.role",
            displayName: "Missing Role",
            kind: "internal",
            employerId: "employer-a",
            roleIds: ["role-missing"],
          },
          CONTEXT,
        ),
      "ADMINOPERATIONS_NOT_FOUND",
    );
  });

  test("assigns roles and access groups and rejects inactive assignments", async () => {
    const harness = createHarness({
      roles: [ROLE_TECH, { ...ROLE_PAYROLL, disabled: true }],
      accessGroups: [GROUP_MANAGERS],
    });
    const created = await harness.admin.users.createUser(
      ACTOR,
      {
        login: "assigned",
        displayName: "Assigned",
        kind: "internal",
        employerId: "employer-a",
      },
      CONTEXT,
    );
    const roles = await harness.admin.users.assignRoles(
      ACTOR,
      { userId: created.id, expectedVersion: 1, roleIds: ["role-tech"] },
      CONTEXT,
    );
    expect(roles.roleIds).toEqual(["role-tech"]);
    const groups = await harness.admin.users.assignAccessGroups(
      ACTOR,
      { userId: created.id, expectedVersion: 2, groupIds: ["group-managers"] },
      CONTEXT,
    );
    expect(groups.groupIds).toEqual(["group-managers"]);
    expect(auditEntries(harness, "user-roles-assigned")).toHaveLength(1);
    expect(auditEntries(harness, "user-groups-assigned")).toHaveLength(1);

    await expectAdminError(
      () =>
        harness.admin.users.assignRoles(
          ACTOR,
          {
            userId: created.id,
            expectedVersion: 3,
            roleIds: ["role-payroll"],
          },
          CONTEXT,
        ),
      "ADMINOPERATIONS_POLICY_VIOLATION",
    );
  });

  test("lists and filters users within the actor tenant only", async () => {
    const harness = createHarness({
      users: [
        {
          id: "user-a",
          tenantId: TENANT_A,
          kind: "internal",
          login: "alpha",
          displayName: "Alpha",
          employerId: "employer-a",
        },
        {
          id: "user-b",
          tenantId: TENANT_A,
          kind: "internal",
          login: "beta",
          displayName: "Beta",
          employerId: "employer-a",
          disabled: true,
        },
        {
          id: "user-c",
          tenantId: TENANT_B,
          kind: "internal",
          login: "gamma",
          displayName: "Gamma",
          employerId: "employer-b",
        },
      ],
    });
    const enabled = await harness.admin.users.listUsers(ACTOR, {
      disabled: false,
    });
    expect(enabled.map((user) => user.login)).toEqual(["alpha"]);
    const all = await harness.admin.users.listUsers(ACTOR);
    expect(all.map((user) => user.login)).toEqual(["alpha", "beta"]);
    expect(all.some((user) => user.login === "gamma")).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Access administration and effective permissions
// ---------------------------------------------------------------------------

describe("AdminOperations access administration", () => {
  test("creates, updates and deactivates roles and groups with audit evidence", async () => {
    const harness = createHarness();
    const role = await harness.admin.access.createRole(
      ACTOR,
      {
        name: "Support",
        description: "Support role",
        permissions: ["task:read", "task:update", "project:read"],
      },
      CONTEXT,
    );
    expect(role.version).toBe(1);
    expect(role.permissions).toEqual(["task:read", "task:update", "project:read"]);
    expect(auditEntries(harness, "role-created")).toHaveLength(1);

    const updated = await harness.admin.access.updateRole(
      ACTOR,
      {
        roleId: role.id,
        expectedVersion: 1,
        permissions: ["task:read", "project:read"],
      },
      CONTEXT,
    );
    expect(updated.version).toBe(2);
    expect(updated.permissions).toEqual(["task:read", "project:read"]);
    expect(auditEntries(harness, "role-updated")[0]?.before?.["permissions"]).toEqual([
      "task:read",
      "task:update",
      "project:read",
    ]);

    const deactivated = await harness.admin.access.deactivateRole(
      ACTOR,
      { roleId: role.id, expectedVersion: 2 },
      CONTEXT,
    );
    expect(deactivated.disabled).toBe(true);
    expect(auditEntries(harness, "role-deactivated")).toHaveLength(1);

    const group = await harness.admin.access.createAccessGroup(
      ACTOR,
      {
        name: "Managers",
        permissions: ["project:read", "task:assign"],
      },
      CONTEXT,
    );
    expect(group.permissions).toEqual(["task:assign", "project:read"]);
    const groups = await harness.admin.access.listAccessGroups(ACTOR);
    expect(groups.map((entry) => entry.name)).toEqual(["Managers"]);
    expect(auditEntries(harness, "access-group-created")).toHaveLength(1);
  });

  test("rejects duplicate role names and cross-tenant role assignment", async () => {
    const harness = createHarness({
      roles: [
        ROLE_TECH,
        {
          id: "role-other",
          tenantId: TENANT_B,
          name: "Other tenant role",
          permissions: ["task:read"],
        },
      ],
    });
    await expectAdminError(
      () =>
        harness.admin.access.createRole(
          ACTOR,
          { name: "Tech support", permissions: ["task:read"] },
          CONTEXT,
        ),
      "ADMINOPERATIONS_DUPLICATE",
    );
    const user = await harness.admin.users.createUser(
      ACTOR,
      {
        login: "cross.tenant",
        displayName: "Cross Tenant",
        kind: "internal",
        employerId: "employer-a",
      },
      CONTEXT,
    );
    await expectAdminError(
      () =>
        harness.admin.users.assignRoles(
          ACTOR,
          {
            userId: user.id,
            expectedVersion: 1,
            roleIds: ["role-other"],
          },
          CONTEXT,
        ),
      "ADMINOPERATIONS_POLICY_VIOLATION",
    );
  });
});

describe("AdminOperations effective-permission reports", () => {
  const claims = [
    { permission: "task:read" as const, allowed: true, scope: "responsible" as const },
    { permission: "task:update" as const, allowed: true, scope: "responsible" as const },
    { permission: "project:read" as const, allowed: true, scope: "tenant" as const },
    { permission: "task:assign" as const, allowed: false, scope: "none" as const },
  ];

  function reportHarness(): Harness {
    return createHarness({
      users: [USER_TARGET],
      roles: [ROLE_TECH, ROLE_PAYROLL],
      accessGroups: [GROUP_MANAGERS],
      claims,
    });
  }

  test("explains role grants, group grants and row scope for one record", async () => {
    const harness = reportHarness();
    const report = await harness.admin.accessReports.explainAccess(
      ACTOR,
      {
        userId: "user-target",
        subject: {
          kind: "task",
          id: "task-1",
          tenantId: TENANT_A,
          responsibleId: "user-target",
        },
      },
      CONTEXT,
    );
    expect(report.userLogin).toBe("target");
    expect(report.subject).toEqual({ kind: "task", id: "task-1" });
    expect(report.effectivePermissions).toEqual([
      "task:read",
      "task:update",
      "project:read",
    ]);
    expect(report.deniedPermissions).toContain("task:assign");
    expect(report.deniedPermissions).toContain("payroll:read");
    expect(report.chain.join("\n")).toContain(
      'Role "Tech support" grants task:read.',
    );
    expect(report.chain.join("\n")).toContain(
      'Access group "Managers" grants project:read.',
    );
    expect(report.chain.join("\n")).toContain(
      'Row scope "responsible" allows task:update on task "task-1".',
    );
    expect(report.chain.join("\n")).toContain(
      'Row scope "none" denies task:assign on task "task-1".',
    );
    expect(harness.logs.entries).toContain(
      ADMIN_LOG_MARKERS.explainAccess,
    );
    const reportAudit = auditEntries(harness, "access-report-generated");
    expect(reportAudit).toHaveLength(1);
    expect(reportAudit[0]?.after?.["effectivePermissions"]).toEqual([
      "task:read",
      "task:update",
      "project:read",
    ]);
  });

  test("denies a subject without a row-scope claim and reports the reason", async () => {
    const harness = createHarness({
      users: [USER_TARGET],
      roles: [ROLE_TECH],
      accessGroups: [GROUP_MANAGERS],
      claims: [],
    });
    const report = await harness.admin.accessReports.explainAccess(
      ACTOR,
      {
        userId: "user-target",
        subject: {
          kind: "task",
          id: "task-2",
          tenantId: TENANT_A,
        },
      },
      CONTEXT,
    );
    expect(report.effectivePermissions).toEqual([]);
    expect(report.chain.join("\n")).toContain(
      'No row-scope claim covers task:read on task "task-2"; access is denied.',
    );
  });

  test("deactivated roles and groups stop granting and are explained", async () => {
    const harness = reportHarness();
    const role = await harness.admin.access.getRole(ACTOR, "role-tech");
    await harness.admin.access.deactivateRole(
      ACTOR,
      { roleId: role.id, expectedVersion: role.version },
      CONTEXT,
    );
    const group = await harness.admin.access.getAccessGroup(ACTOR, "group-managers");
    await harness.admin.access.deactivateAccessGroup(
      ACTOR,
      { groupId: group.id, expectedVersion: group.version },
      CONTEXT,
    );
    const report = await harness.admin.accessReports.explainAccess(
      ACTOR,
      { userId: "user-target" },
      CONTEXT,
    );
    expect(report.effectivePermissions).toEqual([]);
    expect(report.chain.join("\n")).toContain(
      'Role "Tech support" is deactivated and grants nothing.',
    );
    expect(report.chain.join("\n")).toContain(
      'Access group "Managers" is deactivated and grants nothing.',
    );
  });

  test("a deactivated user has no effective permissions", async () => {
    const harness = createHarness({
      users: [{ ...USER_TARGET, disabled: true }],
      roles: [ROLE_TECH],
      accessGroups: [GROUP_MANAGERS],
      claims,
    });
    const report = await harness.admin.accessReports.explainAccess(
      ACTOR,
      { userId: "user-target" },
      CONTEXT,
    );
    expect(report.userDisabled).toBe(true);
    expect(report.effectivePermissions).toEqual([]);
    expect(report.chain.join("\n")).toContain(
      'User "target" is deactivated; every permission is denied.',
    );
  });

  test("rejects cross-tenant subjects without leaking another tenant", async () => {
    const harness = reportHarness();
    const error = await expectAdminError(
      () =>
        harness.admin.accessReports.explainAccess(
          ACTOR,
          {
            userId: "user-target",
            subject: {
              kind: "task",
              id: "task-other",
              tenantId: TENANT_B,
            },
          },
          CONTEXT,
        ),
      "ADMINOPERATIONS_POLICY_VIOLATION",
    );
    expect(error.message).not.toContain("task-other");
  });

  test("rejects cross-tenant user reports", async () => {
    const harness = createHarness({
      users: [
        {
          id: "user-other",
          tenantId: TENANT_B,
          kind: "internal",
          login: "other",
          displayName: "Other",
          employerId: "employer-b",
        },
      ],
    });
    const error = await expectAdminError(
      () =>
        harness.admin.accessReports.explainAccess(
          ACTOR,
          { userId: "user-other" },
          CONTEXT,
        ),
      "ADMINOPERATIONS_POLICY_VIOLATION",
    );
    expect(error.message).not.toContain("other");
  });
});

// ---------------------------------------------------------------------------
// Authorization and tenancy
// ---------------------------------------------------------------------------

describe("AdminOperations authorization", () => {
  test("denies client actors, non-administrators and missing user:manage", async () => {
    const harness = createHarness();
    const client: AdminActor = {
      id: "client-1",
      kind: "client",
      tenantId: TENANT_A,
      roles: ["client_administrator"],
      permissions: ["user:manage"],
    };
    await expectAdminError(
      () =>
        harness.admin.users.createUser(
          client,
          {
            login: "client.user",
            displayName: "Client User",
            kind: "internal",
            employerId: "employer-a",
          },
          CONTEXT,
        ),
      "ADMINOPERATIONS_POLICY_VIOLATION",
    );

    const manager: AdminActor = {
      id: "manager-1",
      kind: "internal",
      tenantId: TENANT_A,
      roles: ["manager"],
      permissions: ["user:manage"],
    };
    await expectAdminError(
      () =>
        harness.admin.users.createUser(
          manager,
          {
            login: "manager.user",
            displayName: "Manager User",
            kind: "internal",
            employerId: "employer-a",
          },
          CONTEXT,
        ),
      "ADMINOPERATIONS_POLICY_VIOLATION",
    );

    const noPermission: AdminActor = {
      id: "admin-2",
      kind: "internal",
      tenantId: TENANT_A,
      roles: ["administrator"],
      permissions: [],
    };
    await expectAdminError(
      () =>
        harness.admin.users.createUser(
          noPermission,
          {
            login: "no.permission",
            displayName: "No Permission",
            kind: "internal",
            employerId: "employer-a",
          },
          CONTEXT,
        ),
      "ADMINOPERATIONS_POLICY_VIOLATION",
    );

    const adHoc: AdminActor = {
      id: "admin-3",
      kind: "internal",
      tenantId: TENANT_A,
      roles: ["administrator"],
      permissions: ["user:manage", "job:run"] as never,
    };
    const error = await expectAdminError(
      () => harness.admin.users.listUsers(adHoc),
      "ADMINOPERATIONS_POLICY_VIOLATION",
    );
    expect(error.details?.["reason"]).toBe("non-canonical-permission");
    expect(harness.audit.entries()).toHaveLength(0);
  });

  test("denies a second tenant and never lists its users", async () => {
    const harness = createHarness({
      users: [
        {
          id: "user-other",
          tenantId: TENANT_B,
          kind: "internal",
          login: "other",
          displayName: "Other",
          employerId: "employer-b",
        },
      ],
    });
    await expectAdminError(
      () => harness.admin.users.getUser(ACTOR, "user-other"),
      "ADMINOPERATIONS_POLICY_VIOLATION",
    );
    expect(await harness.admin.users.listUsers(ACTOR)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Job administration
// ---------------------------------------------------------------------------

describe("AdminOperations job administration", () => {
  const job: AdminJobInspectionSeed = {
    jobId: "registration-log-control",
    displayName: "Registration log control",
    enabled: true,
    dumpEnabled: true,
    cadenceLabel: "daily 09:00, 18:00",
  };

  test("inspects safe job and run views without handler internals", async () => {
    const harness = createHarness({ jobs: [job], runs: [jobRun()] });
    const inspection = await harness.admin.jobs.inspectJobs(ACTOR);
    expect(inspection.jobs).toHaveLength(1);
    expect(inspection.jobs[0]?.jobId).toBe("registration-log-control");
    expect(inspection.jobs[0]?.counts.succeeded).toBe(1);
    const serialized = JSON.stringify(inspection);
    expect(serialized).not.toContain("handlerId");
    expect(serialized).not.toContain("methodName");
    expect(serialized).not.toContain("sourcePath");
    expect(serialized).not.toContain("workerId");
    expect(serialized).not.toContain("lease");
    expect(serialized).not.toContain("idempotencyKey");

    const runs = await harness.admin.jobs.listJobRuns(ACTOR, {
      jobId: "registration-log-control",
    });
    expect(runs).toHaveLength(1);
    expect(runs[0]?.runId).toBe("run-1");
  });

  test("reruns a run idempotently and audits both attempts", async () => {
    const harness = createHarness({ jobs: [job], runs: [jobRun()] });
    const first = await harness.admin.jobs.rerunJob(
      ACTOR,
      { runId: "run-1" },
      CONTEXT,
    );
    expect(first.rerunOf).toBe("run-1");
    expect(first.created).toBe(true);
    expect(first.idempotencyKey).toBe("rerun:run-1");

    const second = await harness.admin.jobs.rerunJob(
      ACTOR,
      { runId: "run-1" },
      CONTEXT,
    );
    expect(second.created).toBe(false);
    expect(second.run.runId).toBe(first.run.runId);
    expect(harness.jobs.runs()).toHaveLength(2);
    const rerunAudit = auditEntries(harness, "job-rerun");
    expect(rerunAudit).toHaveLength(2);
    expect(rerunAudit[0]?.outcome).toBe("success");
    expect(rerunAudit[1]?.outcome).toBe("unchanged");
    expect(rerunAudit[1]?.reason).toBe(CONTEXT.reason);
  });

  test("rejects unknown runs and enables/disables jobs with audit evidence", async () => {
    const harness = createHarness({ jobs: [job] });
    await expectAdminError(
      () =>
        harness.admin.jobs.rerunJob(
          ACTOR,
          { runId: "run-missing" },
          CONTEXT,
        ),
      "ADMINOPERATIONS_JOB_RUN_NOT_FOUND",
    );
    const disabled = await harness.admin.jobs.disableJob(
      ACTOR,
      "registration-log-control",
      CONTEXT,
    );
    expect(disabled.enabled).toBe(false);
    expect(auditEntries(harness, "job-disabled")).toHaveLength(1);
    const enabled = await harness.admin.jobs.enableJob(
      ACTOR,
      "registration-log-control",
      CONTEXT,
    );
    expect(enabled.enabled).toBe(true);
    expect(auditEntries(harness, "job-enabled")).toHaveLength(1);
    await expectAdminError(
      () =>
        harness.admin.jobs.enableJob(
          ACTOR,
          "missing-job",
          CONTEXT,
        ),
      "ADMINOPERATIONS_JOB_NOT_FOUND",
    );
  });

  test("adapts the M-055 scheduler without exposing handler internals", async () => {
    const counts = {
      pending: 0,
      running: 0,
      succeeded: 1,
      failed: 0,
      retrying: 0,
      "dead-letter": 0,
      cancelled: 0,
    };
    const run = {
      id: "run-1",
      jobId: "registration-log-control",
      trigger: "scheduled",
      scheduledInstant: NOW,
      state: "succeeded",
      attempt: 1,
      maxAttempts: 4,
      retryBackoffMs: 1_000,
      maxRetryBackoffMs: 10_000,
      leaseMs: 60_000,
      workerId: "worker-secret",
      lease: { workerId: "worker-secret", expiresAt: NOW },
      startedAt: NOW,
      finishedAt: NOW,
      nextAttemptAt: null,
      errorCode: null,
      idempotencyKey: "secret-idempotency-key",
      cancelRequested: false,
      history: [
        {
          state: "succeeded",
          at: NOW,
          attempt: 1,
          workerId: "worker-secret",
          errorCode: null,
          reason: null,
        },
      ],
      createdAt: NOW,
      updatedAt: NOW,
      version: 1,
    };
    const scheduler = {
      listDefinitions: () => [
        {
          jobId: "registration-log-control",
          dumpName: "КонтрольЖурналаРегистрации",
          displayName: "Registration log control",
          methodName: "CommonModule.КонтрольЖурналаРегистрации.Handler",
          handlerId: "audit.registration-log-control",
          sourcePath: "sup_conf_xml/ScheduledJobs/КонтрольЖурналаРегистрации.xml",
          schedulePath: null,
          cadence: { kind: "daily", times: ["09:00", "18:00"] },
          cadenceLabel: "daily 09:00, 18:00",
          timezone: { name: "Europe/Moscow", offsetMinutes: 180 },
          dumpEnabled: true,
          enabled: true,
          timeoutMs: 300_000,
          maxAttempts: 4,
          retryBackoffMs: 1_000,
          maxRetryBackoffMs: 10_000,
          lockingMode: "exclusive-lease",
          idempotencyStrategy: "scheduled-instant",
          nextRuns: [NOW],
        },
      ],
      inspect: async () => ({
        at: NOW,
        lastTickAt: null,
        totals: counts,
        jobs: [
          {
            jobId: "registration-log-control",
            dumpName: "КонтрольЖурналаРегистрации",
            enabled: true,
            dumpEnabled: true,
            cadenceLabel: "daily 09:00, 18:00",
            nextRuns: [NOW],
            counts,
            lastRun: run,
          },
        ],
      }),
      listRuns: async () => [run],
      triggerManual: async () => ({ run, created: true }),
      enable: async () => ({
        jobId: "registration-log-control",
        displayName: "Registration log control",
        enabled: true,
        dumpEnabled: true,
        cadenceLabel: "daily 09:00, 18:00",
        nextRuns: [NOW],
      }),
      disable: async () => ({
        jobId: "registration-log-control",
        displayName: "Registration log control",
        enabled: false,
        dumpEnabled: true,
        cadenceLabel: "daily 09:00, 18:00",
        nextRuns: [NOW],
      }),
    } as unknown as JobScheduler;
    const adapter = createJobAdministrationAdapter(scheduler);
    const inspection = await adapter.inspect(ACTOR);
    const serialized = JSON.stringify(inspection);
    expect(serialized).not.toContain("handlerId");
    expect(serialized).not.toContain("methodName");
    expect(serialized).not.toContain("sourcePath");
    expect(serialized).not.toContain("worker-secret");
    expect(serialized).not.toContain("secret-idempotency-key");
    expect(inspection.jobs[0]?.displayName).toBe("Registration log control");
    expect(inspection.jobs[0]?.counts.succeeded).toBe(1);

    const runs = await adapter.listRuns(ACTOR);
    expect(runs[0]?.runId).toBe("run-1");
    expect(JSON.stringify(runs)).not.toContain("worker-secret");
  });
});

// ---------------------------------------------------------------------------
// Import, backup and restore
// ---------------------------------------------------------------------------

describe("AdminOperations import, backup and restore", () => {
  const backup = {
    backupId: "backup-1",
    tenantId: TENANT_A,
    label: "nightly",
    checksum: "checksum-1",
    entityCounts: [{ entityKind: "users", recordCount: 3 }],
    createdAt: NOW,
    createdBy: "admin-1",
  };

  test("restore is a dry run by default and never calls the destructive port", async () => {
    const restoreCalls: boolean[] = [];
    const harness = createHarness({
      backups: [backup],
      backupWrap: (base) => ({
        ...base,
        restoreBackup: async (input) => {
          restoreCalls.push(input.rehearsal);
          return base.restoreBackup(input);
        },
      }),
    });
    const result = await harness.admin.backupRestore.restore(
      ACTOR,
      { backupId: "backup-1" },
      CONTEXT,
    );
    expect(result.mode).toBe("dry-run");
    expect(result.applied).toBe(false);
    expect(result.restore).toBeNull();
    expect(restoreCalls).toEqual([]);
    expect(auditEntries(harness, "restore-dry-run")[0]?.outcome).toBe("dry-run");
  });

  test("apply requires an explicit overwrite acknowledgement", async () => {
    const restoreCalls: boolean[] = [];
    const harness = createHarness({
      backups: [backup],
      backupWrap: (base) => ({
        ...base,
        restoreBackup: async (input) => {
          restoreCalls.push(input.rehearsal);
          return base.restoreBackup(input);
        },
      }),
    });
    await expectAdminError(
      () =>
        harness.admin.backupRestore.restore(
          ACTOR,
          { backupId: "backup-1", mode: "apply" },
          CONTEXT,
        ),
      "ADMINOPERATIONS_RESTORE_CONFIRMATION_REQUIRED",
    );
    expect(restoreCalls).toEqual([]);
  });

  test("rehearsal restores the agreed dataset and passes integrity checks", async () => {
    const harness = createHarness({
      backups: [backup],
      entityCounts: [{ entityKind: "users", recordCount: 3 }],
    });
    const result = await harness.admin.backupRestore.restore(
      ACTOR,
      { backupId: "backup-1", mode: "rehearsal" },
      CONTEXT,
    );
    expect(result.mode).toBe("rehearsal");
    expect(result.applied).toBe(false);
    expect(result.restore?.mode).toBe("rehearsal");
    expect(result.verification?.verified).toBe(true);
    expect(result.verification?.issues).toEqual([]);
    expect(result.verification?.entityCounts).toEqual([
      { entityKind: "users", recordCount: 3 },
    ]);
    expect(harness.logs.entries).toContain(ADMIN_LOG_MARKERS.verifyRestore);
    expect(auditEntries(harness, "restore-rehearsed")).toHaveLength(1);
  });

  test("failed restore verification is a typed failure", async () => {
    const harness = createHarness({
      backups: [backup],
      backupWrap: (base) => ({
        ...base,
        verifyRestore: async (input) => {
          const result = await base.verifyRestore(input);
          return result === null
            ? null
            : { ...result, verified: false, issues: ["checksum-mismatch"] };
        },
      }),
    });
    await expectAdminError(
      () =>
        harness.admin.backupRestore.restore(
          ACTOR,
          { backupId: "backup-1", mode: "rehearsal" },
          CONTEXT,
        ),
      "ADMINOPERATIONS_RESTORE_VERIFICATION_FAILED",
    );
  });

  test("import dry-run rehearses without committing; commit needs acknowledgement", async () => {
    const importCalls: string[] = [];
    const harness = createHarness();
    const wrapped: ImportOrchestrationPort = {
      ...harness.imports,
      rehearse: async (input) => {
        importCalls.push("rehearse");
        return harness.imports.rehearse(input);
      },
      importBatch: async (input) => {
        importCalls.push("import");
        return harness.imports.importBatch(input);
      },
    };
    const admin = createAdminConsole({
      clock: harness.clock.clock,
      idGenerator: harness.ids,
      repository: harness.repository,
      audit: harness.audit,
      effectivePermissions: createInMemoryEffectivePermissionResolver(),
      jobs: harness.jobs,
      importOrchestrator: wrapped,
      backups: harness.backups,
      secretResolver: createInMemorySecretReferenceResolver([]),
      logger: harness.logs.logger,
    });
    const report = await admin.backupRestore.importBatch(
      ACTOR,
      { sourceDescriptor: { kind: "dt-backup", manifest: "x" }, dryRun: true },
      CONTEXT,
    );
    expect(report.status).toBe("rehearsed");
    expect(importCalls).toEqual(["rehearse"]);
    expect(auditEntries(harness, "import-rehearsed")[0]?.outcome).toBe("dry-run");

    await expectAdminError(
      () =>
        admin.backupRestore.importBatch(
          ACTOR,
          { sourceDescriptor: { kind: "dt-backup" }, dryRun: false },
          CONTEXT,
        ),
      "ADMINOPERATIONS_IMPORT_CONFIRMATION_REQUIRED",
    );
  });

  test("rejects invalid sources and unresolved references", async () => {
    const invalid = createHarness({
      importOptions: {
        validateSource: () => ({
          valid: false,
          sourceKind: "dt-backup",
          checksum: "x",
          batchId: null,
          issues: ["truncated-counts"],
        }),
      },
    });
    await expectAdminError(
      () =>
        invalid.admin.backupRestore.importBatch(
          ACTOR,
          { sourceDescriptor: { kind: "dt-backup" }, dryRun: true },
          CONTEXT,
        ),
      "ADMINOPERATIONS_IMPORT_SOURCE_REJECTED",
    );

    const unresolved = createHarness({
      importOptions: {
        importReport: {
          batchId: "batch-1",
          status: "committed",
          entityCounts: [],
          unresolvedReferences: 2,
          checksum: "x",
          digest: "y",
        },
      },
    });
    await expectAdminError(
      () =>
        unresolved.admin.backupRestore.importBatch(
          ACTOR,
          {
            sourceDescriptor: { kind: "dt-backup" },
            dryRun: false,
            acknowledgeImport: true,
          },
          CONTEXT,
        ),
      "ADMINOPERATIONS_POLICY_VIOLATION",
    );
  });

  test("creates backups and rolls back imports with audit evidence", async () => {
    const harness = createHarness({
      entityCounts: [{ entityKind: "users", recordCount: 1 }],
    });
    const created = await harness.admin.backupRestore.createBackup(
      ACTOR,
      { label: "pre-cutover" },
      CONTEXT,
    );
    expect(created.label).toBe("pre-cutover");
    expect(created.createdBy).toBe(ACTOR.id);
    expect(auditEntries(harness, "backup-created")).toHaveLength(1);

    const rollback = await harness.admin.backupRestore.rollbackImport(
      ACTOR,
      { batchId: "batch-1", allowCommittedRollback: true },
      CONTEXT,
    );
    expect(rollback.status).toBe("rolled_back");
    expect(auditEntries(harness, "import-rolled-back")).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// Secrets, logging and hygiene
// ---------------------------------------------------------------------------

describe("AdminOperations secret and log hygiene", () => {
  test("stores only vault references and rejects raw credential values", async () => {
    const harness = createHarness();
    await expectAdminError(
      () =>
        harness.admin.users.createUser(
          ACTOR,
          {
            login: "raw.secret",
            displayName: "Raw Secret",
            kind: "internal",
            employerId: "employer-a",
            passwordSecretRef: "hunter2",
          },
          CONTEXT,
        ),
      "ADMINOPERATIONS_SECRET_VALUE_REJECTED",
    );
    await expectAdminError(
      () =>
        harness.admin.users.createUser(
          ACTOR,
          {
            login: "missing.secret",
            displayName: "Missing Secret",
            kind: "internal",
            employerId: "employer-a",
            passwordSecretRef: "vault://kv/sup/missing",
          },
          CONTEXT,
        ),
      "ADMINOPERATIONS_SECRET_REFERENCE_INVALID",
    );

    const user = await harness.admin.users.createUser(
      ACTOR,
      {
        login: "vault.user",
        displayName: "Vault User",
        kind: "internal",
        employerId: "employer-a",
        passwordSecretRef: PASSWORD_REF,
      },
      CONTEXT,
    );
    const view = toAdminUserView(
      (await harness.repository.findUser(user.id)) as AdminUserRecord,
    );
    expect(view.credentialReferences.password).toBe(PASSWORD_REF);
    expect(JSON.stringify(view)).not.toContain("hunter2");
    expect(JSON.stringify(harness.audit.entries())).not.toContain("hunter2");
    expect(JSON.stringify(harness.logs.entries)).not.toContain("hunter2");
    expect(JSON.stringify(harness.logs.entries)).not.toContain(PASSWORD_REF);
  });

  test("emits only declared markers and never logs identities or payloads", async () => {
    const harness = createHarness({
      users: [USER_TARGET],
      roles: [ROLE_TECH],
      accessGroups: [GROUP_MANAGERS],
      claims: [
        {
          permission: "task:read",
          allowed: true,
          scope: "responsible",
        },
      ],
    });
    await harness.admin.users.getUser(ACTOR, "user-target");
    await harness.admin.accessReports.explainAccess(
      ACTOR,
      { userId: "user-target", subject: { kind: "task", id: "task-1", tenantId: TENANT_A } },
      CONTEXT,
    );
    const allowedMarkers = new Set(Object.values(ADMIN_LOG_MARKERS));
    for (const entry of harness.logs.entries) {
      expect(allowedMarkers.has(entry as (typeof ADMIN_LOG_MARKERS)[keyof typeof ADMIN_LOG_MARKERS])).toBe(true);
      expect(entry).not.toContain("target");
      expect(entry).not.toContain("task-1");
      expect(entry).not.toContain("tenant-a");
    }
    expect(harness.logs.entries).toContain(ADMIN_LOG_MARKERS.explainAccess);
  });
});

// ---------------------------------------------------------------------------
// Composition and validation
// ---------------------------------------------------------------------------

describe("AdminOperations composition", () => {
  test("rejects missing dependencies with a typed error", () => {
    expect(() =>
      createAdminConsole({} as unknown as CreateAdminConsoleOptions)).toThrow(
      AdminInvalidInputError,
    );
  });

  test("supports an injected clock and id generator", async () => {
    const harness = createHarness();
    harness.clock.advance(1_000);
    const user = await harness.admin.users.createUser(
      ACTOR,
      {
        login: "clocked",
        displayName: "Clocked",
        kind: "internal",
        employerId: "employer-a",
      },
      CONTEXT,
    );
    expect(user.createdAt).toBe(harness.clock.now());
    expect(user.id.startsWith("id-")).toBe(true);
  });

  test("exposes every required service on the console", () => {
    const harness = createHarness();
    expect(harness.admin.users).toBeDefined();
    expect(harness.admin.access).toBeDefined();
    expect(harness.admin.accessReports).toBeDefined();
    expect(harness.admin.jobs).toBeDefined();
    expect(harness.admin.backupRestore).toBeDefined();
    expect(isAdminOperationsError(new Error("nope"))).toBe(false);
    expect(isAdminOperationsError(new AdminInvalidInputError("x", "y"))).toBe(true);
  });
});
