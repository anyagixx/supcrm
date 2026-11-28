// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Compose the deterministic seed plan: ordered tables, expectations, plan hash and one-time demo credentials.
// SCOPE: Pure orchestration of the dataset builders plus expectation derivation; no database, no clock, no logging.
// DEPENDS: seed/contract, seed/dataset, seed/finance, seed/random.
// LINKS: docs/modules/M-064.xml; docs/verification/V-M-064.xml
// END_MODULE_CONTRACT

// START_MODULE_MAP
// createSeedPlan -> validated, frozen LARGE plan for a seed key with identical ids/counts/totals on every run
// buildExpectations -> table counts, status distributions, ledger nets, payroll totals and derivable leave balances
// buildCredentials -> deterministic demo logins and a one-time password (never part of the plan hash)
// hashPlanTables -> canonical SHA-256 over the ordered table payload
// END_MODULE_MAP

import {
  DEFAULT_SEED_CLOCK,
  DEFAULT_SEED_KEY,
  DemoSeedError,
  isSeedProfileName,
  SEED_LOG_MARKERS,
  SEED_PROFILES,
  type DemoCredentialAccount,
  type DemoCredentials,
  type SeedCell,
  type SeedExpectations,
  type SeedPlan,
  type SeedProfile,
  type SeedProfileName,
  type SeedStatusExpectation,
  type SeedLogger,
  type SeedTablePlan,
  type SeedTenant,
} from "./contract";
import {
  createSeedBuilder,
  seedContracts,
  seedDirectories,
  seedIdentity,
  seedInfrastructure,
  seedProblems,
  seedProjects,
  seedRfcs,
  seedTasks,
} from "./dataset";
import { seedAttendance, seedCalendar, seedCollaboration, seedLedger, seedLeave, seedPayslips, seedPlatform, seedReleases, seedSchedules, seedTimesheets, seedTimeTracking } from "./finance";
import { addCents, centsToMoney, moneyToCents, sha256Hex } from "./random";

const STATUS_COLUMNS = Object.freeze([
  { table: "tasks", column: "status" },
  { table: "rfcs", column: "status" },
  { table: "projects", column: "status" },
  { table: "releases", column: "status" },
  { table: "timesheets", column: "status" },
  { table: "payslips", column: "status" },
  { table: "leave_requests", column: "status" },
  { table: "problems", column: "status" },
  { table: "notifications", column: "state" },
  { table: "job_runs", column: "state" },
  { table: "work_entries", column: "hidden" },
] as const);

function tableRows(tables: readonly SeedTablePlan[], name: string): readonly Readonly<Record<string, SeedCell>>[] {
  return tables.find((table) => table.table === name)?.rows ?? [];
}

function hashPlanTables(seedKey: string, profileName: string, generatedAt: string, tables: readonly SeedTablePlan[]): string {
  const payload = {
    seedKey,
    profile: profileName,
    generatedAt,
    tables: tables.map((table) => {
      const columns = table.columns;
      return [table.table, table.jsonColumns.join("|"), ...table.rows.map((row) => columns.map((column) => row[column] ?? null))];
    }),
  };
  return sha256Hex(JSON.stringify(payload));
}

function buildExpectations(tables: readonly SeedTablePlan[]): SeedExpectations {
  const counts: Record<string, number> = {};
  for (const table of tables) {
    counts[table.table] = table.rows.length;
  }

  const statuses: SeedStatusExpectation[] = STATUS_COLUMNS.map((entry) => {
    const rows = tableRows(tables, entry.table);
    const distribution: Record<string, number> = {};
    for (const row of rows) {
      const value = row[entry.column];
      const key = typeof value === "boolean" ? String(value) : String(value ?? "null");
      distribution[key] = (distribution[key] ?? 0) + 1;
    }
    return Object.freeze({ table: entry.table, column: entry.column, counts: Object.freeze(distribution) });
  });
  const statusDistribution: Record<string, Readonly<Record<string, number>>> = {};
  for (const entry of statuses) {
    statusDistribution[`${entry.table}.${entry.column}`] = entry.counts;
  }

  const movements = tableRows(tables, "ledger_movements");
  const netByRegister: Record<string, string> = {};
  const postingsByRegister: Record<string, number> = {};
  const reversalsByRegister: Record<string, number> = {};
  const recorderNet = new Map<string, bigint>();
  const reversedRecorders = new Set<string>();
  let postingMovementCount = 0;
  let reversalMovementCount = 0;
  for (const row of movements) {
    const register = String(row["register"]);
    const resources = (row["resources"] ?? {}) as Readonly<Record<string, unknown>>;
    const sum = typeof resources["Сумма"] === "string" ? resources["Сумма"] : "0.00";
    netByRegister[register] = addCents(netByRegister[register] ?? "0.00", sum);
    const recorderId = String(row["recorder_id"]);
    recorderNet.set(recorderId, (recorderNet.get(recorderId) ?? 0n) + moneyToCents(sum));
    if (row["entry_kind"] === "reversal") {
      reversalMovementCount += 1;
      reversalsByRegister[register] = (reversalsByRegister[register] ?? 0) + 1;
      reversedRecorders.add(recorderId);
    } else {
      postingMovementCount += 1;
      postingsByRegister[register] = (postingsByRegister[register] ?? 0) + 1;
    }
  }
  let allReversedNetToZero = true;
  for (const recorderId of reversedRecorders) {
    if ((recorderNet.get(recorderId) ?? 0n) !== 0n) {
      allReversedNetToZero = false;
    }
  }
  void postingsByRegister;
  void reversalsByRegister;

  const payslipRows = tableRows(tables, "payslips");
  const payslipLineRows = tableRows(tables, "payslip_lines");
  let totalAmount = "0.00";
  let totalLineAmount = "0.00";
  let totalMinutes = 0;
  for (const row of payslipRows) {
    totalAmount = addCents(totalAmount, String(row["amount"]));
  }
  for (const row of payslipLineRows) {
    totalLineAmount = addCents(totalLineAmount, String(row["amount"]));
    totalMinutes += Number(row["minutes"] ?? 0);
  }

  const leaveMovementRows = tableRows(tables, "leave_movements");
  const balances = new Map<string, string>();
  for (const row of leaveMovementRows) {
    const employeeId = String(row["employee_id"]);
    balances.set(employeeId, addCents(balances.get(employeeId) ?? "0.00", String(row["days"])));
  }
  const balanceByEmployee: Record<string, string> = {};
  for (const [employeeId, value] of [...balances.entries()].sort((left, right) => (left[0] < right[0] ? -1 : 1))) {
    balanceByEmployee[employeeId] = value;
  }

  const reversedRecorderIds = new Set<string>();
  for (const row of movements) {
    if (row["entry_kind"] === "reversal") {
      reversedRecorderIds.add(String(row["recorder_id"]));
    }
  }
  let reversedPayslipAmount = "0.00";
  for (const row of payslipRows) {
    if (reversedRecorderIds.has(String(row["id"]))) {
      reversedPayslipAmount = addCents(reversedPayslipAmount, String(row["amount"]));
    }
  }

  return Object.freeze({
    counts: Object.freeze(counts),
    statuses: Object.freeze(statuses),
    statusDistribution: Object.freeze(statusDistribution),
    ledger: Object.freeze({
      registers: Object.freeze(Object.keys(netByRegister).sort()),
      reversedRecorderCount: reversedRecorders.size,
      postingMovementCount,
      reversalMovementCount,
      netByRegister: Object.freeze(netByRegister),
      reversedRecordersNetToZero: allReversedNetToZero,
    }),
    payroll: Object.freeze({
      payslips: payslipRows.length,
      lines: payslipLineRows.length,
      totalAmount,
      totalMinutes,
      totalLineAmount,
    }),
    leave: Object.freeze({
      balanceByEmployee: Object.freeze(balanceByEmployee),
      movementCount: leaveMovementRows.length,
    }),
    reversedPayslipAmount,
  });
}

function buildCredentials(seedKey: string, profileName: string, tables: readonly SeedTablePlan[]): DemoCredentials {
  const users = tableRows(tables, "identity_users");
  const roles = new Map(tableRows(tables, "identity_roles").map((row) => [String(row["id"]), String(row["code"])]));
  const userRoles = new Map<string, string>();
  for (const row of tableRows(tables, "identity_user_roles")) {
    const userId = String(row["user_id"]);
    if (!userRoles.has(userId)) {
      userRoles.set(userId, roles.get(String(row["role_id"])) ?? "viewer");
    }
  }
  const accounts: DemoCredentialAccount[] = users.map((row) => {
    const login = String(row["login"]);
    const kind = String(row["kind"]) === "client" ? "client" : "internal";
    const numberMatch = /emp(\d{2})/u.exec(login);
    return Object.freeze({
      login,
      role: userRoles.get(String(row["id"])) ?? (kind === "client" ? "client_member" : "executor"),
      kind,
      employeeNumber: kind === "internal" && numberMatch !== null ? `СОТ-${numberMatch[1]}` : null,
    });
  });
  const passwordDigest = sha256Hex(seedKey, profileName, "demo-password");
  return Object.freeze({
    demoPassword: `SupDemo!${passwordDigest.slice(0, 10)}`,
    accounts: Object.freeze(accounts),
  });
}

function tenantRef(tenantId: string, slug: string, name: string): SeedTenant {
  return Object.freeze({ tenantId, slug, name, businessTimezone: "Europe/Moscow" });
}

// START_CONTRACT: createSeedPlan
// INPUTS: profile name ("large") and a seed key (default sup-stand-v1); optional fixed generation instant.
// OUTPUTS: frozen plan with ordered tables, deterministic ids/counts/totals, expectations and one-time demo credentials.
// ERRORS: DEMOSEED_INVALID_INPUT for an unknown profile, an empty seed key, a non-UTC instant or a volume outside bounds.
// INVARIANTS: identical key+profile+instant => identical table payload and plan hash on any host and timezone.
// END_CONTRACT: createSeedPlan
// START_BLOCK_BUILD_PLAN
export function createSeedPlan(
  profile: SeedProfileName | SeedProfile = "large",
  seedKey: string = DEFAULT_SEED_KEY,
  options: { readonly generatedAt?: string; readonly logger?: SeedLogger } = {},
): SeedPlan {
  const profileName: SeedProfileName | null =
    typeof profile === "string" ? (isSeedProfileName(profile) ? profile : null) : profile.name;
  if (profileName === null) {
    throw new DemoSeedError(
      "DEMOSEED_INVALID_INPUT",
      "Unknown seed profile; the approved stand profile is \"large\".",
      "profile",
    );
  }
  const resolvedProfile = typeof profile === "string" ? SEED_PROFILES[profileName] : profile;
  if (typeof seedKey !== "string" || seedKey.trim().length === 0) {
    throw new DemoSeedError("DEMOSEED_INVALID_INPUT", "A non-empty seed key is required.", "seedKey");
  }
  const generatedAt = options.generatedAt ?? DEFAULT_SEED_CLOCK;
  const parsed = Date.parse(generatedAt);
  if (Number.isNaN(parsed)) {
    throw new DemoSeedError(
      "DEMOSEED_INVALID_INPUT",
      "The generation instant must be an ISO-8601 timestamp.",
      "generatedAt",
    );
  }
  const instant = new Date(parsed).toISOString();

  const builder = createSeedBuilder(seedKey, resolvedProfile, instant);
  seedIdentity(builder);
  seedDirectories(builder);
  seedInfrastructure(builder);
  seedContracts(builder);
  seedProjects(builder);
  seedRfcs(builder);
  seedTasks(builder);
  seedProblems(builder);
  seedReleases(builder);
  seedLeave(builder);
  seedCalendar(builder);
  seedSchedules(builder);
  seedAttendance(builder);
  seedTimeTracking(builder);
  seedTimesheets(builder);
  seedPayslips(builder);
  seedLedger(builder);
  seedCollaboration(builder);
  seedPlatform(builder);

  const tables = Object.freeze([...builder.tables]);
  const rowCounts: Record<string, number> = {};
  let totalRows = 0;
  for (const table of tables) {
    rowCounts[table.table] = table.rows.length;
    totalRows += table.rows.length;
  }
  const workEntries = rowCounts["work_entries"] ?? 0;
  if (workEntries < resolvedProfile.workEntryTargetMin || workEntries > resolvedProfile.workEntryTargetMax) {
    throw new DemoSeedError(
      "DEMOSEED_INVALID_INPUT",
      "Generated work-entry volume is outside the approved range for the profile.",
      "work_entries",
    );
  }
  const taskCount = rowCounts["tasks"] ?? 0;
  if (taskCount < 600 || taskCount > 900) {
    throw new DemoSeedError(
      "DEMOSEED_INVALID_INPUT",
      "Generated task volume must stay within 600-900 rows for the large profile.",
      "tasks",
    );
  }

  const expectations = buildExpectations(tables);
  const hash = hashPlanTables(seedKey, profileName, instant, tables);
  const isolationTenantId = builder.isolationTenantId;
  const plan: SeedPlan = Object.freeze({
    seedKey,
    profile: resolvedProfile,
    generatedAt: instant,
    hash,
    mainTenant: tenantRef(builder.mainTenantId, "sup-stand", "СУП — демонстрационный стенд"),
    isolationTenant: tenantRef(isolationTenantId, "sup-stand-isolation", "СУП — изолирующий тенант"),
    isolationTenantRow: Object.freeze({
      id: isolationTenantId,
      tenant_id: isolationTenantId,
      created_at: instant,
      updated_at: instant,
      slug: "sup-stand-isolation",
      name: "СУП — изолирующий тенант",
      status: "active",
      business_timezone: "Europe/Moscow",
      settings: { demo: true, isolationOnly: true },
    }),
    tables,
    rowCounts: Object.freeze(rowCounts),
    totalRows,
    expectations,
    credentials: buildCredentials(seedKey, profileName, tables),
  });
  options.logger?.info(
    `${SEED_LOG_MARKERS.planner} planned profile=${profileName} tables=${String(tables.length)} rows=${String(totalRows)} tasks=${String(taskCount)} workEntries=${String(workEntries)}`,
  );
  return plan;
}
// END_BLOCK_BUILD_PLAN

export { SEED_LOG_MARKERS, centsToMoney };
