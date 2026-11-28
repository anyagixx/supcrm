import { describe, expect, test } from "bun:test";
import type { Clock, UtcTimestamp } from "@sup/data/foundation";
import { toUtcTimestamp } from "@sup/data/foundation";
import {
  DEPLOYMENT_LOG_MARKERS,
  DEPLOYMENT_PARITY_STAGES,
  DEPLOYMENT_ROLLBACK_STEP_ORDER,
  DEPLOYMENT_SMOKE_CHECK_KINDS,
  RELEASE_STEP_ORDER,
  createCapturingDeploymentLogger,
  createDeploymentService,
  createHealthCheckRegistry,
  createInMemoryApplicationPort,
  createInMemoryBackupService,
  createInMemoryDeltaImportOrchestrator,
  createInMemoryDeploymentAuditSink,
  createInMemoryEnvironmentConfigLoader,
  createInMemoryMetricsSink,
  createInMemoryMigrationRunner,
  createInMemoryParityGateProvider,
  createInMemoryRollbackExecutor,
  createInMemoryWriteFreezeSwitch,
  createReleasePlan,
  createSmokeTestRegistry,
  isDeclaredDeploymentMarker,
  isDeploymentCutoverError,
  planSecretProvisioning,
  reconcileDeploymentTotals,
  validateEnvironmentConfig,
  validateReleasePlan,
  type CutoverCommand,
  type DeploymentBackupEvidence,
  type DeploymentConfigEntry,
  type DeploymentCutoverError,
  type DeploymentEnvironmentConfig,
  type DeploymentMetricsSink,
  type DeploymentMigrationPlan,
  type DeploymentParityGateResult,
  type DeploymentReconciliationFigure,
  type DeploymentRollbackCommand,
  type DeploymentService,
  type HealthCheckDefinition,
  type InMemoryBackupService,
  type InMemoryDeploymentAuditSink,
  type InMemoryDeltaImportOrchestrator,
  type InMemoryMigrationRunner,
  type InMemoryParityGateProvider,
  type InMemoryRollbackExecutor,
  type InMemoryWriteFreezeSwitch,
  type ReleasePlan,
  type SmokeCheckDefinition,
} from "./index";

// ---------------------------------------------------------------------------
// Deterministic fixtures (no network, filesystem or timer IO)
// ---------------------------------------------------------------------------

const NOW = "2026-11-28T12:00:00.000Z";
const ENVIRONMENT = "staging" as const;
const VERSION = "2.5.0";
const REVIEW_REFERENCE = "CHG-2026-11-28-01";

const ACTOR = Object.freeze({
  id: "ops-user-1",
  kind: "internal" as const,
  roles: Object.freeze(["administrator"] as const),
  permissions: Object.freeze(["user:manage"] as const),
});

const CHECKPOINT_FIGURES: readonly DeploymentReconciliationFigure[] =
  Object.freeze([
    Object.freeze({ objectKind: "catalog", metric: "clients", value: "128" }),
    Object.freeze({ objectKind: "document", metric: "tasks", value: "512" }),
  ]);

const EXPECTED_TOTALS: readonly DeploymentReconciliationFigure[] = Object.freeze([
  Object.freeze({ objectKind: "catalog", metric: "clients", value: "128" }),
  Object.freeze({ objectKind: "document", metric: "tasks", value: "512" }),
]);

const DEFAULT_BATCH = Object.freeze({
  batchId: "delta-001",
  figures: EXPECTED_TOTALS,
});

const DEFAULT_BACKUP: DeploymentBackupEvidence = Object.freeze({
  backupId: "backup-001",
  environment: ENVIRONMENT,
  createdAt: "2026-11-28T06:00:00.000Z",
  checksum: "a".repeat(64),
  completed: true,
});

const DEFAULT_MIGRATION_PLAN: DeploymentMigrationPlan = Object.freeze({
  planId: "migration-001",
  crosswalkDigest: "b".repeat(64),
  steps: Object.freeze([{ id: "0001-foundation", checksum: "c".repeat(64) }]),
});

interface ClockHarness {
  readonly clock: Clock;
  advance: (milliseconds: number) => void;
}

function createClockHarness(start: string): ClockHarness {
  let current = Date.parse(start);
  return {
    clock: { now: () => new Date(current) },
    advance: (milliseconds: number) => {
      current += milliseconds;
    },
  };
}

function createConfigDocument(
  overrides: {
    readonly environment?: string;
    readonly version?: string;
    readonly entries?: readonly DeploymentConfigEntry[];
  } = {},
): unknown {
  const entries: DeploymentConfigEntry[] = [
    { key: "SUP_ENVIRONMENT", value: ENVIRONMENT, secretReference: null },
    { key: "SUP_VERSION", value: VERSION, secretReference: null },
    { key: "DATABASE_HOST", value: "db.internal", secretReference: null },
    { key: "DATABASE_NAME", value: "sup", secretReference: null },
    {
      key: "PUBLIC_BASE_URL",
      value: "https://staging.sup.example",
      secretReference: null,
    },
    {
      key: "OBJECT_STORAGE_BUCKET",
      value: "sup-staging",
      secretReference: null,
    },
    { key: "JOB_SCHEDULER_MODE", value: "in-process", secretReference: null },
    {
      key: "DATABASE_PASSWORD",
      value: null,
      secretReference: "vault://kv/sup/staging/database-password",
    },
    {
      key: "SESSION_SECRET",
      value: null,
      secretReference: "vault://kv/sup/staging/session-secret",
    },
  ];
  return {
    environment: overrides.environment ?? ENVIRONMENT,
    version: overrides.version ?? VERSION,
    reviewReference: REVIEW_REFERENCE,
    entries: overrides.entries ?? entries,
  };
}

function defaultHealthChecks(): readonly HealthCheckDefinition[] {
  return [
    {
      id: "health-liveness",
      timeoutMs: 1_000,
      run: async () => ({ ok: true }),
    },
  ];
}

function createSmokeDefinitions(
  overrides: Partial<Record<(typeof DEPLOYMENT_SMOKE_CHECK_KINDS)[number], boolean>> = {},
): readonly SmokeCheckDefinition[] {
  return DEPLOYMENT_SMOKE_CHECK_KINDS.map((kind) => ({
    id: `smoke-${kind}`,
    kind,
    timeoutMs: 1_000,
    run: async () => ({ ok: overrides[kind] ?? true }),
  }));
}

function failingParityGate(): DeploymentParityGateResult {
  return {
    passed: false,
    stages: DEPLOYMENT_PARITY_STAGES.map((stage) =>
      stage === "security"
        ? { stage, passed: false, failureCount: 2 }
        : { stage, passed: true, failureCount: 0 },
    ),
  };
}

interface Fixture {
  readonly service: DeploymentService;
  readonly clock: ClockHarness;
  readonly logger: readonly string[];
  readonly configLoader: ReturnType<typeof createInMemoryEnvironmentConfigLoader>;
  readonly backup: InMemoryBackupService;
  readonly parity: InMemoryParityGateProvider;
  readonly migration: InMemoryMigrationRunner;
  readonly delta: InMemoryDeltaImportOrchestrator;
  readonly freeze: InMemoryWriteFreezeSwitch;
  readonly application: ReturnType<typeof createInMemoryApplicationPort>;
  readonly rollback: InMemoryRollbackExecutor;
  readonly metrics: DeploymentMetricsSink;
  readonly audit: InMemoryDeploymentAuditSink;
}

interface FixtureOptions {
  readonly configDocument?: unknown;
  readonly backup?: DeploymentBackupEvidence | null;
  readonly backupVerificationValid?: boolean;
  readonly parityResult?: DeploymentParityGateResult;
  readonly migrationPlan?: DeploymentMigrationPlan | null;
  readonly healthChecks?: readonly HealthCheckDefinition[];
  readonly smokeDefinitions?: readonly SmokeCheckDefinition[];
  readonly restoredFigures?: readonly DeploymentReconciliationFigure[];
  readonly restored?: boolean;
}

function createFixture(options: FixtureOptions = {}): Fixture {
  const clock = createClockHarness(NOW);
  const capturing = createCapturingDeploymentLogger();
  const configLoader = createInMemoryEnvironmentConfigLoader(
    options.configDocument ?? createConfigDocument(),
  );
  const backup = createInMemoryBackupService({
    latest:
      options.backup === undefined ? DEFAULT_BACKUP : options.backup,
    verification: { valid: options.backupVerificationValid ?? true },
  });
  const parity = createInMemoryParityGateProvider(options.parityResult);
  const migration = createInMemoryMigrationRunner(
    options.migrationPlan === undefined
      ? DEFAULT_MIGRATION_PLAN
      : options.migrationPlan,
  );
  const delta = createInMemoryDeltaImportOrchestrator();
  const freeze = createInMemoryWriteFreezeSwitch(clock.clock);
  const application = createInMemoryApplicationPort();
  const rollback = createInMemoryRollbackExecutor({
    restoredFigures: options.restoredFigures ?? CHECKPOINT_FIGURES,
    restored: options.restored ?? true,
  });
  const metrics = createInMemoryMetricsSink();
  const audit = createInMemoryDeploymentAuditSink();
  const healthRegistry = createHealthCheckRegistry(
    options.healthChecks ?? defaultHealthChecks(),
  );
  const smoke = createSmokeTestRegistry(
    options.smokeDefinitions ?? createSmokeDefinitions(),
    clock.clock,
  );
  const service = createDeploymentService(
    {
      environmentConfig: configLoader,
      backup,
      parity,
      migration,
      deltaImport: delta,
      writeFreeze: freeze,
      application,
      healthChecks: healthRegistry,
      smokeTests: smoke,
      rollback,
      metrics,
      audit,
      clock: clock.clock,
      logger: capturing.logger,
    },
    { backupMaxAgeMs: 24 * 60 * 60 * 1000 },
  );
  return {
    service,
    clock,
    logger: capturing.entries,
    configLoader,
    backup,
    parity,
    migration,
    delta,
    freeze,
    application,
    rollback,
    metrics,
    audit,
  };
}

function createTestPlan(service: DeploymentService): ReleasePlan {
  return service.createPlan({
    planId: "plan-001",
    environment: ENVIRONMENT,
    version: VERSION,
  });
}

function createCommand(
  plan: ReleasePlan,
  overrides: Partial<CutoverCommand> = {},
): CutoverCommand {
  return {
    actor: ACTOR,
    plan,
    deltaBatches: [DEFAULT_BATCH],
    expectedTotals: EXPECTED_TOTALS,
    checkpoint: {
      checkpointId: "checkpoint-001",
      figures: CHECKPOINT_FIGURES,
    },
    correlationId: "corr-001",
    ...overrides,
  };
}

function createRollbackCommand(
  plan: ReleasePlan,
  overrides: Partial<DeploymentRollbackCommand> = {},
): DeploymentRollbackCommand {
  return {
    actor: ACTOR,
    plan,
    deployment: {
      deploymentId: "deployment-001",
      deployedVersion: VERSION,
    },
    checkpoint: {
      checkpointId: "checkpoint-001",
      figures: CHECKPOINT_FIGURES,
    },
    reason: "operator-request",
    ...overrides,
  };
}

async function captureError(
  run: () => Promise<unknown>,
): Promise<DeploymentCutoverError> {
  try {
    await run();
  } catch (error) {
    if (isDeploymentCutoverError(error)) return error;
    throw error;
  }
  throw new Error("Expected a DeploymentCutoverError.");
}

// ---------------------------------------------------------------------------
// Release plan
// ---------------------------------------------------------------------------

describe("DeploymentCutover release plan", () => {
  test("models the canonical eight steps with preconditions, timeouts and abort policy", () => {
    const plan = createReleasePlan({
      planId: "plan-001",
      environment: "staging",
      version: VERSION,
    });
    expect(plan.steps.map((step) => step.kind)).toEqual([
      ...RELEASE_STEP_ORDER,
    ]);
    expect(RELEASE_STEP_ORDER).toHaveLength(8);
    expect(plan.abortPolicy).toBe("rollback-after-mutation");
    expect(
      plan.steps.filter((step) => step.onFailure === "abort").map((step) => step.kind),
    ).toEqual(["preflight", "backup-verification", "migration", "unfreeze"]);
    for (const step of plan.steps) {
      expect(step.timeoutMs).toBeGreaterThan(0);
      expect(step.preconditions.length).toBeGreaterThan(0);
    }
    expect(plan.steps[0]?.preconditions).toEqual(["reviewed-environment-config"]);
    expect(plan.steps[7]?.preconditions).toEqual([
      "smoke-tests-passed",
      "reconciliation-passed",
    ]);
  });

  test("rejects reordered steps, a zero timeout and an abort-policy downgrade", async () => {
    const plan = createReleasePlan({
      planId: "plan-001",
      environment: "staging",
      version: VERSION,
    });
    const reordered = await captureError(async () =>
      validateReleasePlan({ ...plan, steps: [...plan.steps].reverse() }),
    );
    expect(reordered.code).toBe("DEPLOYMENTCUTOVER_INVALID_INPUT");
    expect(reordered.reason).toBe("step-order-mismatch");

    const zeroTimeout = await captureError(async () =>
      createReleasePlan({
        planId: "plan-001",
        environment: "staging",
        version: VERSION,
        timeouts: { preflight: 0 },
      }),
    );
    expect(zeroTimeout.reason).toBe("out-of-range");

    const downgraded = await captureError(async () =>
      validateReleasePlan({
        ...plan,
        steps: plan.steps.map((step) =>
          step.kind === "preflight" ? { ...step, onFailure: "rollback" } : step,
        ),
      }),
    );
    expect(downgraded.reason).toBe("abort-policy-downgrade");
  });
});

// ---------------------------------------------------------------------------
// Reviewed configuration
// ---------------------------------------------------------------------------

describe("DeploymentCutover configuration gate", () => {
  test("accepts a reviewed config and separates plain values from secret references", () => {
    const config: DeploymentEnvironmentConfig = validateEnvironmentConfig(
      createConfigDocument(),
    );
    expect(config.environment).toBe("staging");
    expect(config.version).toBe(VERSION);
    expect(config.reviewReference).toBe(REVIEW_REFERENCE);
    expect(config.values["SUP_ENVIRONMENT"]).toBe("staging");
    expect(config.secretReferences["DATABASE_PASSWORD"]).toBe(
      "vault://kv/sup/staging/database-password",
    );
    const passwordEntry = config.entries.find(
      (entry) => entry.key === "DATABASE_PASSWORD",
    );
    expect(passwordEntry?.value).toBeNull();
    expect(JSON.stringify(config)).not.toContain("hunter2");
  });

  test("rejects a raw credential value with a typed secret error", async () => {
    const document = createConfigDocument({
      entries: [
        { key: "SUP_ENVIRONMENT", value: ENVIRONMENT, secretReference: null },
        { key: "SUP_VERSION", value: VERSION, secretReference: null },
        { key: "DATABASE_HOST", value: "db.internal", secretReference: null },
        { key: "DATABASE_NAME", value: "sup", secretReference: null },
        {
          key: "PUBLIC_BASE_URL",
          value: "https://staging.sup.example",
          secretReference: null,
        },
        {
          key: "OBJECT_STORAGE_BUCKET",
          value: "sup-staging",
          secretReference: null,
        },
        { key: "JOB_SCHEDULER_MODE", value: "in-process", secretReference: null },
        {
          key: "DATABASE_PASSWORD",
          value: "hunter2",
          secretReference: null,
        },
        {
          key: "SESSION_SECRET",
          value: null,
          secretReference: "vault://kv/sup/staging/session-secret",
        },
      ],
    });
    const error = await captureError(async () =>
      validateEnvironmentConfig(document),
    );
    expect(error.code).toBe("DEPLOYMENTCUTOVER_SECRET_VALUE_REJECTED");
    expect(error.reason).toBe("raw-secret-value");
  });

  test("provisions production credentials as references only, never artifact values", () => {
    const productionEntries = createConfigDocument();
    const document = productionEntries as {
      readonly environment: string;
      readonly version: string;
      readonly reviewReference: string;
      readonly entries: readonly DeploymentConfigEntry[];
    };
    const entries = document.entries.map((entry) =>
      entry.key === "SUP_ENVIRONMENT"
        ? { ...entry, value: "production" }
        : entry,
    );
    const config = validateEnvironmentConfig({
      environment: "production",
      version: VERSION,
      reviewReference: REVIEW_REFERENCE,
      entries,
    });
    const provisioning = planSecretProvisioning(config);
    expect(provisioning.map((entry) => entry.key)).toEqual([
      "DATABASE_PASSWORD",
      "SESSION_SECRET",
    ]);
    expect(
      provisioning.every((entry) => entry.reference.startsWith("vault://")),
    ).toBe(true);
    const artifact = JSON.stringify(provisioning);
    expect(artifact).not.toContain("hunter2");
    expect(artifact).not.toContain("password=");
    expect(config.entries.every((entry) =>
      entry.secretReference === null ? entry.value !== null : entry.value === null,
    )).toBe(true);
  });

  test("rejects missing keys, a secret reference on a plain key and environment drift", async () => {
    const missing = createConfigDocument({
      entries: [
        { key: "SUP_ENVIRONMENT", value: ENVIRONMENT, secretReference: null },
        { key: "SUP_VERSION", value: VERSION, secretReference: null },
        { key: "DATABASE_NAME", value: "sup", secretReference: null },
        {
          key: "PUBLIC_BASE_URL",
          value: "https://staging.sup.example",
          secretReference: null,
        },
        {
          key: "OBJECT_STORAGE_BUCKET",
          value: "sup-staging",
          secretReference: null,
        },
        { key: "JOB_SCHEDULER_MODE", value: "in-process", secretReference: null },
        {
          key: "DATABASE_PASSWORD",
          value: null,
          secretReference: "vault://kv/sup/staging/database-password",
        },
        {
          key: "SESSION_SECRET",
          value: null,
          secretReference: "vault://kv/sup/staging/session-secret",
        },
      ],
    });
    const missingError = await captureError(async () =>
      validateEnvironmentConfig(missing),
    );
    expect(missingError.code).toBe("DEPLOYMENTCUTOVER_INVALID_INPUT");
    expect(missingError.reason).toBe("required-key-missing");

    const plainWithReference = createConfigDocument({
      entries: [
        { key: "SUP_ENVIRONMENT", value: ENVIRONMENT, secretReference: null },
        { key: "SUP_VERSION", value: VERSION, secretReference: null },
        {
          key: "DATABASE_HOST",
          value: null,
          secretReference: "vault://kv/sup/staging/database-host",
        },
        { key: "DATABASE_NAME", value: "sup", secretReference: null },
        {
          key: "PUBLIC_BASE_URL",
          value: "https://staging.sup.example",
          secretReference: null,
        },
        {
          key: "OBJECT_STORAGE_BUCKET",
          value: "sup-staging",
          secretReference: null,
        },
        { key: "JOB_SCHEDULER_MODE", value: "in-process", secretReference: null },
        {
          key: "DATABASE_PASSWORD",
          value: null,
          secretReference: "vault://kv/sup/staging/database-password",
        },
        {
          key: "SESSION_SECRET",
          value: null,
          secretReference: "vault://kv/sup/staging/session-secret",
        },
      ],
    });
    const plainError = await captureError(async () =>
      validateEnvironmentConfig(plainWithReference),
    );
    expect(plainError.reason).toBe("secret-reference-only-for-secret-keys");

    const environmentDrift = await captureError(async () =>
      validateEnvironmentConfig(
        createConfigDocument({ environment: "production" }),
      ),
    );
    expect(environmentDrift.reason).toBe("environment-entry-mismatch");
  });
});

// ---------------------------------------------------------------------------
// Preflight
// ---------------------------------------------------------------------------

describe("DeploymentCutover preflight", () => {
  test("blocks a stale backup and aborts before any mutation", async () => {
    const fixture = createFixture({
      backup: {
        ...DEFAULT_BACKUP,
        createdAt: "2026-11-26T12:00:00.000Z",
      },
    });
    const plan = createTestPlan(fixture.service);
    const command = createCommand(plan);

    const report = await fixture.service.runbook.verifyReadiness(command);
    expect(report.ready).toBe(false);
    expect(report.findings.map((finding) => finding.code)).toContain(
      "BACKUP_STALE",
    );

    const result = await fixture.service.runbook.execute(command);
    expect(result.outcome).toBe("aborted");
    expect(result.steps).toEqual([]);
    expect(fixture.migration.calls).not.toContain("apply");
    expect(fixture.delta.calls).toEqual([]);
    expect(fixture.freeze.calls).not.toContain("freeze");
    expect(fixture.freeze.calls).not.toContain("unfreeze");
    expect(fixture.application.calls).toEqual([]);
    expect(fixture.rollback.calls).toEqual([]);
  });

  test("blocks an invalid configuration with typed findings and no mutation", async () => {
    const fixture = createFixture({
      configDocument: createConfigDocument({
        entries: [
          { key: "SUP_ENVIRONMENT", value: ENVIRONMENT, secretReference: null },
          { key: "SUP_VERSION", value: VERSION, secretReference: null },
          { key: "DATABASE_HOST", value: "db.internal", secretReference: null },
          { key: "DATABASE_NAME", value: "sup", secretReference: null },
          {
            key: "PUBLIC_BASE_URL",
            value: "https://staging.sup.example",
            secretReference: null,
          },
          {
            key: "OBJECT_STORAGE_BUCKET",
            value: "sup-staging",
            secretReference: null,
          },
          {
            key: "JOB_SCHEDULER_MODE",
            value: "in-process",
            secretReference: null,
          },
          {
            key: "DATABASE_PASSWORD",
            value: "hunter2",
            secretReference: null,
          },
          {
            key: "SESSION_SECRET",
            value: null,
            secretReference: "vault://kv/sup/staging/session-secret",
          },
        ],
      }),
    });
    const plan = createTestPlan(fixture.service);
    const result = await fixture.service.runbook.execute(createCommand(plan));
    expect(result.outcome).toBe("aborted");
    expect(result.preflight.findings.map((finding) => finding.code)).toContain(
      "CONFIG_SECRET_VALUE_REJECTED",
    );
    expect(fixture.delta.calls).toEqual([]);
    expect(fixture.application.calls).toEqual([]);
    expect(fixture.rollback.calls).toEqual([]);
  });

  test("blocks a failed parity gate and missing migration plan", async () => {
    const parityFixture = createFixture({
      parityResult: failingParityGate(),
    });
    const parityPlan = createTestPlan(parityFixture.service);
    const parityResult = await parityFixture.service.runbook.execute(
      createCommand(parityPlan),
    );
    expect(parityResult.outcome).toBe("aborted");
    expect(
      parityResult.preflight.findings.map((finding) => finding.code),
    ).toEqual(
      expect.arrayContaining(["PARITY_GATE_FAILED", "PARITY_STAGE_FAILED"]),
    );
    expect(parityFixture.delta.calls).toEqual([]);

    const migrationFixture = createFixture({ migrationPlan: null });
    const migrationPlan = createTestPlan(migrationFixture.service);
    const migrationResult = await migrationFixture.service.runbook.execute(
      createCommand(migrationPlan),
    );
    expect(migrationResult.outcome).toBe("aborted");
    expect(
      migrationResult.preflight.findings.map((finding) => finding.code),
    ).toContain("MIGRATION_PLAN_MISSING");
  });
});

// ---------------------------------------------------------------------------
// Successful cutover
// ---------------------------------------------------------------------------

describe("DeploymentCutover staging cutover", () => {
  test("completes every step, freezes writes, reconciles exact totals and unfreezes", async () => {
    const fixture = createFixture();
    const plan = createTestPlan(fixture.service);
    const result = await fixture.service.runbook.execute(createCommand(plan));

    expect(result.outcome).toBe("deployed");
    expect(result.steps.map((step) => step.step)).toEqual([
      ...RELEASE_STEP_ORDER,
    ]);
    expect(result.steps.every((step) => step.status === "passed")).toBe(true);
    expect(result.reconciliation?.passed).toBe(true);
    expect(result.reconciliation?.differences).toEqual([]);
    expect(result.smoke?.passed).toBe(true);
    expect(result.health?.passed).toBe(true);
    expect(result.deploymentId).toBe("deployment-1");
    expect(result.frozen).toBe(false);

    expect(fixture.freeze.calls[0]).toBe("freeze");
    expect(fixture.freeze.calls).toContain("unfreeze");
    expect(fixture.freeze.calls.indexOf("freeze")).toBeLessThan(
      fixture.freeze.calls.indexOf("unfreeze"),
    );
    expect(fixture.delta.commits).toEqual(["delta-001"]);
    expect(fixture.application.calls).toEqual(["deploy"]);
    expect(fixture.rollback.calls).toEqual([]);

    expect(
      fixture.audit.entries.some(
        (entry) => entry.action === "cutover.completed" && entry.outcome === "success",
      ),
    ).toBe(true);
    expect(
      fixture.metrics
        .events()
        .some((event) => event.status === "completed"),
    ).toBe(true);

    const snapshot = await fixture.service.healthSnapshot();
    expect(snapshot.healthy).toBe(true);
    expect(snapshot.frozen).toBe(false);
    expect(snapshot.environment).toBe("staging");
    expect(snapshot.version).toBe(VERSION);
    expect(snapshot.deploymentId).toBe("deployment-1");
    expect(snapshot.checks.length).toBe(1);
  });

  test("replays the delta batch idempotently without duplicating effects", async () => {
    const delta = createInMemoryDeltaImportOrchestrator();
    const request = {
      batchId: "delta-001",
      environment: ENVIRONMENT,
      version: VERSION,
      figures: EXPECTED_TOTALS,
    };
    const first = await delta.importDelta(request);
    const second = await delta.importDelta(request);
    expect(first).toMatchObject({ replay: false, imported: 2, skipped: 0 });
    expect(second).toMatchObject({ replay: true, imported: 0, skipped: 2 });
    expect(second.figures).toEqual(first.figures);
    expect(delta.commits).toEqual(["delta-001"]);
    expect(delta.latestFigures()).toEqual(EXPECTED_TOTALS);
  });

  test("re-running the same cutover replays the delta batch without duplicating effects", async () => {
    const fixture = createFixture();
    const plan = createTestPlan(fixture.service);
    const first = await fixture.service.runbook.execute(createCommand(plan));
    const second = await fixture.service.runbook.execute(createCommand(plan));
    expect(first.outcome).toBe("deployed");
    expect(second.outcome).toBe("deployed");
    expect(fixture.delta.calls).toEqual(["delta-001", "delta-001"]);
    expect(fixture.delta.commits).toEqual(["delta-001"]);
    expect(second.reconciliation?.passed).toBe(true);
    expect(
      fixture.audit.entries.filter(
        (entry) => entry.action === "cutover.completed" && entry.outcome === "success",
      ).length,
    ).toBe(2);
  });

  test("zero-tolerance reconciliation rejects a single value difference", () => {
    const report = reconcileDeploymentTotals(EXPECTED_TOTALS, [
      { objectKind: "catalog", metric: "clients", value: "129" },
      { objectKind: "document", metric: "tasks", value: "512" },
    ]);
    expect(report.passed).toBe(false);
    expect(report.matched).toBe(1);
    expect(report.differences).toHaveLength(1);
    expect(report.differences[0]?.kind).toBe("value-mismatch");
    expect(report.differences[0]?.expected).toBe("128");
    expect(report.differences[0]?.actual).toBe("129");

    const extra = reconcileDeploymentTotals(EXPECTED_TOTALS, [
      ...EXPECTED_TOTALS,
      { objectKind: "catalog", metric: "contacts", value: "1" },
    ]);
    expect(extra.differences[0]?.kind).toBe("extra");
  });
});

// ---------------------------------------------------------------------------
// Failure -> documented rollback
// ---------------------------------------------------------------------------

describe("DeploymentCutover rollback on failed checks", () => {
  test("a failed smoke test triggers app rollback, verified restore and unfreeze", async () => {
    const fixture = createFixture({
      smokeDefinitions: createSmokeDefinitions({ storage: false }),
    });
    const plan = createTestPlan(fixture.service);
    const result = await fixture.service.runbook.execute(createCommand(plan));

    expect(result.outcome).toBe("rolled_back");
    expect(result.smoke?.passed).toBe(false);
    expect(result.rollback?.outcome).toBe("rolled_back");
    expect(result.rollback?.divergence.checked).toBe(true);
    expect(result.rollback?.divergence.diverged).toBe(false);
    expect(result.rollback?.steps.map((step) => step.step)).toEqual([
      ...DEPLOYMENT_ROLLBACK_STEP_ORDER,
    ]);
    expect(fixture.rollback.calls).toEqual([
      "rollbackApplication",
      "restoreData",
      "announce",
    ]);
    expect(result.frozen).toBe(false);
    expect(
      fixture.audit.entries.some(
        (entry) => entry.action === "rollback.completed",
      ),
    ).toBe(true);
    expect(fixture.logger).toContain(
      DEPLOYMENT_LOG_MARKERS.restoreCheckpoint,
    );
  });

  test("a failed health check triggers rollback and never unfreezes before the checks", async () => {
    const fixture = createFixture({
      healthChecks: [
        {
          id: "health-readiness",
          timeoutMs: 1_000,
          run: async () => ({ ok: false }),
        },
      ],
    });
    const plan = createTestPlan(fixture.service);
    const result = await fixture.service.runbook.execute(createCommand(plan));

    expect(result.outcome).toBe("rolled_back");
    expect(result.health?.passed).toBe(false);
    expect(result.rollback?.outcome).toBe("rolled_back");
    expect(result.rollback?.divergence.diverged).toBe(false);
    expect(fixture.rollback.calls).toEqual([
      "rollbackApplication",
      "restoreData",
      "announce",
    ]);
    expect(result.frozen).toBe(false);
  });

  test("a reconciliation mismatch triggers rollback and keeps the check evidence", async () => {
    const fixture = createFixture();
    const plan = createTestPlan(fixture.service);
    const result = await fixture.service.runbook.execute(
      createCommand(plan, {
        expectedTotals: [
          { objectKind: "catalog", metric: "clients", value: "129" },
          { objectKind: "document", metric: "tasks", value: "512" },
        ],
      }),
    );

    expect(result.outcome).toBe("rolled_back");
    expect(result.reconciliation?.passed).toBe(false);
    expect(result.reconciliation?.differences[0]?.kind).toBe("value-mismatch");
    expect(result.rollback?.outcome).toBe("rolled_back");
    expect(result.rollback?.divergence.checked).toBe(true);
    expect(result.frozen).toBe(false);
    const unfreezeIndex = fixture.freeze.calls.indexOf("unfreeze");
    expect(unfreezeIndex).toBeGreaterThan(-1);
  });
});

// ---------------------------------------------------------------------------
// Rollback safety and divergence
// ---------------------------------------------------------------------------

describe("DeploymentCutover rollback safety", () => {
  test("refuses rollback when writes are not frozen and explains the divergence risk", async () => {
    const fixture = createFixture();
    const plan = createTestPlan(fixture.service);
    const result = await fixture.service.rollbackService.rollback(
      createRollbackCommand(plan),
    );

    expect(result.outcome).toBe("refused");
    expect(result.refusals.map((entry) => entry.code)).toContain(
      "WRITES_NOT_FROZEN",
    );
    expect(result.refusals[0]?.message).toContain("diverge");
    expect(fixture.rollback.calls).toEqual([]);
  });

  test("refuses rollback when blocked write attempts were observed during the freeze", async () => {
    const fixture = createFixture();
    const plan = createTestPlan(fixture.service);
    await fixture.freeze.freeze("test-freeze");
    fixture.freeze.recordWriteAttempt();

    const result = await fixture.service.rollbackService.rollback(
      createRollbackCommand(plan),
    );
    expect(result.outcome).toBe("refused");
    expect(result.refusals.map((entry) => entry.code)).toContain(
      "WRITES_DETECTED_DURING_FREEZE",
    );
    expect(fixture.rollback.calls).toEqual([]);
  });

  test("refuses rollback without a checkpoint and does not touch the executor", async () => {
    const fixture = createFixture();
    const plan = createTestPlan(fixture.service);
    await fixture.freeze.freeze("test-freeze");

    const result = await fixture.service.rollbackService.rollback(
      createRollbackCommand(plan, { checkpoint: null }),
    );
    expect(result.outcome).toBe("refused");
    expect(result.refusals.map((entry) => entry.code)).toContain(
      "CHECKPOINT_UNAVAILABLE",
    );
    expect(fixture.rollback.calls).toEqual([]);
  });

  test("reports data divergence, stays frozen and never announces success", async () => {
    const fixture = createFixture({
      restoredFigures: [
        { objectKind: "catalog", metric: "clients", value: "999" },
        { objectKind: "document", metric: "tasks", value: "512" },
      ],
    });
    const plan = createTestPlan(fixture.service);
    await fixture.freeze.freeze("test-freeze");

    const result = await fixture.service.rollbackService.rollback(
      createRollbackCommand(plan),
    );
    expect(result.outcome).toBe("diverged");
    expect(result.divergence.checked).toBe(true);
    expect(result.divergence.diverged).toBe(true);
    expect(result.divergence.differences[0]?.kind).toBe("value-mismatch");
    expect(result.refusals.map((entry) => entry.code)).toContain(
      "RESTORED_TOTALS_DIVERGED",
    );
    expect(result.frozen).toBe(true);
    expect(fixture.freeze.calls).not.toContain("unfreeze");
    expect(fixture.rollback.calls).toEqual(["rollbackApplication", "restoreData"]);
    expect(
      fixture.audit.entries.some(
        (entry) => entry.action === "rollback.diverged",
      ),
    ).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Authorization and log hygiene
// ---------------------------------------------------------------------------

describe("DeploymentCutover authorization", () => {
  test("denies client actors, missing user:manage and ad-hoc permissions", async () => {
    const fixture = createFixture();
    const plan = createTestPlan(fixture.service);
    const command = createCommand(plan);

    const clientError = await captureError(async () =>
      fixture.service.runbook.execute({
        ...command,
        actor: { ...ACTOR, kind: "client" },
      }),
    );
    expect(clientError.code).toBe("DEPLOYMENTCUTOVER_POLICY_VIOLATION");
    expect(clientError.reason).toBe("client-actor-denied");

    const missingPermission = await captureError(async () =>
      fixture.service.runbook.execute({
        ...command,
        actor: { ...ACTOR, permissions: ["task:read"] },
      }),
    );
    expect(missingPermission.code).toBe("DEPLOYMENTCUTOVER_POLICY_VIOLATION");
    expect(missingPermission.reason).toBe("user-manage-required");

    const adHocPermission = await captureError(async () =>
      fixture.service.runbook.execute({
        ...command,
        actor: { ...ACTOR, permissions: ["deploy:admin"] },
      }),
    );
    expect(adHocPermission.code).toBe(
      "DEPLOYMENTCUTOVER_PERMISSION_NOT_CANONICAL",
    );
    expect(adHocPermission.reason).toBe("non-canonical-permission");
    expect(fixture.delta.calls).toEqual([]);
    expect(fixture.application.calls).toEqual([]);
  });
});

describe("DeploymentCutover log hygiene", () => {
  test("emits only declared markers and never identities, secrets or payloads", async () => {
    const fixture = createFixture();
    const plan = createTestPlan(fixture.service);
    await fixture.service.runbook.execute(createCommand(plan));

    expect(fixture.logger.length).toBeGreaterThan(0);
    expect(fixture.logger.every(isDeclaredDeploymentMarker)).toBe(true);
    expect(fixture.logger).toContain(
      DEPLOYMENT_LOG_MARKERS.verifyReadiness,
    );
    expect(fixture.logger).toContain(DEPLOYMENT_LOG_MARKERS.executeStep);
    expect(fixture.logger).toContain(DEPLOYMENT_LOG_MARKERS.freezeWrites);
    expect(fixture.logger).toContain(DEPLOYMENT_LOG_MARKERS.importDelta);
    expect(fixture.logger).toContain(DEPLOYMENT_LOG_MARKERS.runSmoke);
    expect(fixture.logger).toContain(DEPLOYMENT_LOG_MARKERS.reconcileTotals);
    expect(fixture.logger).toContain(DEPLOYMENT_LOG_MARKERS.checkHealth);

    const joined = fixture.logger.join("\n");
    expect(joined).not.toContain(ACTOR.id);
    expect(joined).not.toContain("ops-user");
    expect(joined).not.toContain("vault://");
    expect(joined).not.toContain("hunter2");
    expect(joined).not.toContain("delta-001");
    expect(joined).not.toContain(VERSION);
    for (const entry of fixture.logger) {
      expect(entry).toMatch(
        /^\[DeploymentCutover\]\[[A-Za-z]+\]\[BLOCK_[A-Z_]+\]$/,
      );
    }
  });

  test("exposes the required readiness marker on abort and the restore marker on rollback", async () => {
    const abortFixture = createFixture({
      backup: { ...DEFAULT_BACKUP, createdAt: "2026-11-01T00:00:00.000Z" },
    });
    const abortPlan = createTestPlan(abortFixture.service);
    await abortFixture.service.runbook.execute(createCommand(abortPlan));
    expect(abortFixture.logger).toContain(
      DEPLOYMENT_LOG_MARKERS.verifyReadiness,
    );

    const rollbackFixture = createFixture({
      smokeDefinitions: createSmokeDefinitions({ auth: false }),
    });
    const rollbackPlan = createTestPlan(rollbackFixture.service);
    await rollbackFixture.service.runbook.execute(createCommand(rollbackPlan));
    expect(rollbackFixture.logger).toContain(
      DEPLOYMENT_LOG_MARKERS.restoreCheckpoint,
    );
  });
});

// ---------------------------------------------------------------------------
// Deterministic port fakes
// ---------------------------------------------------------------------------

describe("DeploymentCutover test doubles", () => {
  test("runs against injected fakes with a canonical UTC clock and no real IO", async () => {
    const harness = createClockHarness(NOW);
    expect(toUtcTimestamp(harness.clock.now() as Date)).toBe(
      NOW as UtcTimestamp,
    );
    harness.advance(1_000);
    expect(toUtcTimestamp(harness.clock.now() as Date)).toBe(
      "2026-11-28T12:00:01.000Z" as UtcTimestamp,
    );
    const fixture = createFixture();
    const plan = createTestPlan(fixture.service);
    const result = await fixture.service.runbook.execute(createCommand(plan));
    expect(result.outcome).toBe("deployed");
    expect(fixture.backup.calls).toEqual(["latestBackup", "verifyBackup"]);
  });
});
