// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Package and operate the demo stand: configuration validation, deployment planning, HTTP smoke checks and an
//          idempotent reset procedure for M-067.
// SCOPE: Dependency-injected stand logic only — no Docker, network, database, environment or filesystem access. The
//        operator injects a StandRuntime (image/port probes, HTTP probe, one-shot runner and reset ports); every
//        decision, ordering rule, health gate, remediation message and typed error lives here and is unit-tested.
// DEPENDS: M-060 schema/migrations (reset contract), M-061/M-062/M-063 repositories (behind the reset port),
//          M-064 seed plan vocabulary, M-065 route paths and M-066 runtime expectations.
// LINKS: docs/modules/M-067.xml; docs/verification/V-M-067.xml; apps/api/src/stand/index.test.ts.
// INVARIANTS: Configurations carry environment references only — never a secret value; the deployment plan is ordered
//             and gated by health checks; a failed smoke check yields an unhealthy report with remediation; reset and
//             reseed are idempotent and refuse production; logs are marker-only and payload-free.
// END_MODULE_CONTRACT

// START_MODULE_MAP
// DemoStandError/STAND_ERROR_CODES/isDemoStandError -> typed DEMOSTAND_* surface
// StandConfiguration/StandImages/StandRuntime -> injected configuration and operator runtime contract
// validateStandConfiguration -> [BLOCK_VALIDATE_CONFIGURATION] refs, host, ports, images, timezone, seed and backup checks
// describeStandConfiguration -> frozen redacted dump safe for logs and artifacts
// planStandDeployment -> ordered, health-gated compose/stack plan with preconditions
// runStandSmoke -> [BLOCK_RUN_SMOKE] login/list/board/transition/KPI/portal/report checks with remediation
// resetStandData -> drop + migrate + seed + verify reset with idempotency evidence
// END_MODULE_MAP

// START_CHANGE_SUMMARY
// 2026-11-29 | M-067 initial implementation.
// - validateStandConfiguration rejects anything that could leak a secret into compose files, logs or the repository:
//   secret fields must be `env:NAME` references, and a second pass scans every string for connection URLs, Argon2 PHC
//   values, bearer headers, PEM blocks and the documented demo password literal.
// - planStandDeployment produces the deterministic postgres -> migrate -> seed -> api -> web -> caddy order with one
//   explicit health gate per step, a bounded timeout, a remediation line and only env references in the step env.
// - runStandSmoke executes real HTTP probes through the injected runtime (health, readiness, per-role login, task list,
//   Kanban board, one task transition, KPIs, client-portal projects and a report query), records per-check status and
//   remediation and throws DEMOSTAND_SMOKE_FAILED with the full report attached.
// - resetStandData refuses production, requires the reset port, and reports drop -> migrate -> seed -> verify steps so a
//   repeated reset produces the same evidence; a failed seed is reported instead of leaving a half-seeded database.
// - Deferred by design: no compose file generation here (deploy/ owns the static compose file) and no Docker SDK; the
//   runtime adapter is supplied by the operator entrypoint.
// END_CHANGE_SUMMARY

import { createHash } from "node:crypto";

// ---------------------------------------------------------------------------
// Typed errors and markers
// ---------------------------------------------------------------------------

export const STAND_ERROR_CODES = Object.freeze({
  invalidInput: "DEMOSTAND_INVALID_INPUT",
  preconditionFailed: "DEMOSTAND_PRECONDITION_FAILED",
  smokeFailed: "DEMOSTAND_SMOKE_FAILED",
} as const);

export type StandErrorCode = (typeof STAND_ERROR_CODES)[keyof typeof STAND_ERROR_CODES];

/** Required V-M-067 markers; the literals are part of the verification contract. */
export const DEMO_STAND_LOG_MARKERS = Object.freeze({
  validateConfiguration: "[DemoStandDeployment][StandPlanner][BLOCK_VALIDATE_CONFIGURATION]",
  planDeployment: "[DemoStandDeployment][StandPlanner][BLOCK_PLAN_DEPLOYMENT]",
  runSmoke: "[DemoStandDeployment][StandSmoke][BLOCK_RUN_SMOKE]",
  resetData: "[DemoStandDeployment][StandReset][BLOCK_RESET_DATA]",
  waitDatabase: "[DemoStandDeployment][StandServer][BLOCK_WAIT_DATABASE]",
} as const);

export type DemoStandLogMarker = (typeof DEMO_STAND_LOG_MARKERS)[keyof typeof DEMO_STAND_LOG_MARKERS];

export interface DemoStandLogger {
  readonly info: (message: string) => void;
  readonly warn?: (message: string) => void;
}

export class DemoStandError extends Error {
  readonly code: StandErrorCode;
  readonly field: string | undefined;
  readonly details: readonly string[];
  /** Full per-check report when a smoke run fails; null for other stand errors. */
  readonly report: StandSmokeReport | null;

  constructor(
    code: StandErrorCode,
    message: string,
    field?: string,
    details?: readonly string[],
    report?: StandSmokeReport | null,
  ) {
    super(message);
    this.name = "DemoStandError";
    this.code = code;
    this.field = field;
    this.details = Object.freeze([...(details ?? [])]);
    this.report = report ?? null;
  }
}

export function isDemoStandError(value: unknown): value is DemoStandError {
  return value instanceof DemoStandError;
}

function failInvalid(field: string, requirement: string): never {
  throw new DemoStandError(
    STAND_ERROR_CODES.invalidInput,
    `${field} ${requirement}`,
    field,
  );
}

function failPrecondition(field: string, message: string, details?: readonly string[]): never {
  throw new DemoStandError(
    STAND_ERROR_CODES.preconditionFailed,
    message,
    field,
    details,
  );
}

function logMarker(
  logger: DemoStandLogger | undefined,
  marker: DemoStandLogMarker,
  message: string,
): void {
  if (logger === undefined) return;
  try {
    logger.info(`${marker} ${message}`);
  } catch {
    // Marker logging must never change an operational outcome.
  }
}

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

export type StandEnvironment = "development" | "test" | "staging" | "production";
export type StandTlsMode = "auto" | "http";
export type StandSeedProfileName = "large";

export const STAND_ENVIRONMENTS: readonly StandEnvironment[] = Object.freeze([
  "development",
  "test",
  "staging",
  "production",
]);

export const STAND_SEED_PROFILE: StandSeedProfileName = "large";
export const STAND_SEED_KEY = "sup-stand-v1";
export const STAND_DEFAULT_HTTP_PORT = 80;
export const STAND_DEFAULT_HTTPS_PORT = 443;
export const STAND_DEFAULT_BACKUP_DIRECTORY = "/var/backups/sup-stand";

export interface StandImages {
  readonly api: string;
  readonly web: string;
  readonly postgres: string;
  readonly caddy: string;
}

/**
 * Secret-free stand configuration. Every secret-bearing field holds an environment *reference*
 * (`env:NAME`) and never a value; `validateStandConfiguration` enforces it.
 */
export interface StandConfiguration {
  readonly environment: StandEnvironment;
  readonly businessTimeZone: string;
  readonly publicHost: string;
  readonly httpPort: number;
  readonly httpsPort: number | null;
  readonly tlsMode: StandTlsMode;
  readonly databaseUrlRef: string;
  readonly sessionSecretRef: string;
  readonly demoPasswordRef: string;
  readonly images: StandImages;
  readonly volumeName: string;
  readonly seedProfile: StandSeedProfileName;
  readonly seedKey: string;
  readonly migrateOnBoot: boolean;
  readonly seedOnBoot: boolean;
  readonly backupDirectory: string;
}

export interface ValidatedStandConfiguration {
  readonly configuration: StandConfiguration;
  readonly warnings: readonly string[];
  /** SHA-256 over the canonical redacted configuration; stable identifier for plans and artifacts. */
  readonly digest: string;
}

const ENV_REFERENCE_PATTERN = /^env:[A-Z][A-Z0-9_]{1,63}$/;
const HOST_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9.-]{0,251}[A-Za-z0-9])?$/;
const VOLUME_PATTERN = /^[a-z0-9][a-z0-9_-]{1,62}$/;
const SEED_KEY_PATTERN = /^[a-z0-9][a-z0-9._-]{2,63}$/;
const IMAGE_PATTERN = /^[a-z0-9][a-z0-9._/-]*(?::[A-Za-z0-9._-]+)?(?:@sha256:[a-f0-9]{64})?$/;

/** Literals that must never appear in a configuration, a compose file, a plan or a log line. */
const FORBIDDEN_LITERAL_PATTERNS: readonly (readonly [string, RegExp])[] = Object.freeze([
  ["a PostgreSQL connection URL", /postgres(?:ql)?:\/\//i],
  ["an Argon2 password hash", /\$argon2(?:id|i|d)?\$/i],
  ["an HTTP authorization header", /\bbearer\s+[A-Za-z0-9._~+/-]{8,}/i],
  ["a PEM block", /-----BEGIN [A-Z ]+-----/],
  ["a password/secret assignment", /\b(?:password|passwd|secret|token|api[_-]?key)\s*[:=]\s*\S+/i],
  ["the documented stand password", /sup-stand-\d{4}/i],
]);

function assertEnvReference(field: string, value: unknown): string {
  if (typeof value !== "string") {
    failInvalid(field, "must be an environment reference string.");
  }
  if (!ENV_REFERENCE_PATTERN.test(value)) {
    failInvalid(
      field,
      "must be an `env:UPPER_SNAKE_CASE` reference; a secret value is never accepted in configuration.",
    );
  }
  return value;
}

function assertNoSecretLiteral(field: string, value: string): void {
  for (const [label, pattern] of FORBIDDEN_LITERAL_PATTERNS) {
    if (pattern.test(value)) {
      failInvalid(field, `must not embed ${label}; pass an environment reference instead.`);
    }
  }
}

function assertPort(field: string, value: unknown, allowNull: boolean): number | null {
  if (value === null && allowNull) return null;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 65_535) {
    failInvalid(field, "must be an integer TCP port between 1 and 65535.");
  }
  return value;
}

function imageRepositoryOf(image: string): string {
  const withoutDigest = image.split("@", 1)[0] ?? image;
  const lastSlash = withoutDigest.lastIndexOf("/");
  const lastColon = withoutDigest.lastIndexOf(":");
  return lastColon > lastSlash ? withoutDigest.slice(0, lastColon) : withoutDigest;
}

function imageBasenameOf(image: string): string {
  const repository = imageRepositoryOf(image);
  return repository.slice(repository.lastIndexOf("/") + 1);
}

function imageTagOf(image: string): string | null {
  const withoutDigest = image.split("@", 1)[0] ?? image;
  const lastSlash = withoutDigest.lastIndexOf("/");
  const lastColon = withoutDigest.lastIndexOf(":");
  if (lastColon <= lastSlash) return null;
  return withoutDigest.slice(lastColon + 1);
}

function assertImage(field: string, value: unknown, expectedRepository: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    failInvalid(field, "must be a non-empty image reference.");
  }
  const image = value.trim();
  if (!IMAGE_PATTERN.test(image)) {
    failInvalid(field, "must be a lowercase OCI image reference (repository[:tag][@sha256:digest]).");
  }
  const tag = imageTagOf(image);
  const pinnedByDigest = image.includes("@sha256:");
  if (tag === null && !pinnedByDigest) {
    failInvalid(field, "must be pinned to an explicit tag or digest; floating images are not reproducible.");
  }
  if (tag === "latest") {
    failInvalid(field, "must not use the mutable `latest` tag.");
  }
  if (imageBasenameOf(image) !== expectedRepository) {
    failInvalid(field, `must reference the ${expectedRepository} image.`);
  }
  return image;
}

function assertTimeZone(field: string, value: unknown): string {
  if (typeof value !== "string" || value.length === 0 || value.length > 64) {
    failInvalid(field, "must be an IANA time zone name.");
  }
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
  } catch {
    failInvalid(field, "must be an IANA time zone name the runtime can resolve.");
  }
  return value;
}

function assertPublicHost(field: string, value: unknown): string {
  if (typeof value !== "string" || value.length === 0) {
    failInvalid(field, "must be a host name or IPv4 address.");
  }
  if (value.includes("://") || value.includes("/") || value.includes(":")) {
    failInvalid(field, "must be a bare host name or IPv4 address without scheme, path or port.");
  }
  if (!HOST_PATTERN.test(value)) {
    failInvalid(field, "must be a valid host name or IPv4 address.");
  }
  return value;
}

function assertBackupDirectory(field: string, value: unknown): string {
  if (typeof value !== "string" || !value.startsWith("/") || value.trim() !== value) {
    failInvalid(field, "must be an absolute directory path.");
  }
  if (value === "/" || value.split("/").filter((part) => part.length > 0).length < 2) {
    failInvalid(field, "must be a dedicated backup directory, never the filesystem root.");
  }
  if (value.includes("..")) {
    failInvalid(field, "must not contain parent-directory segments.");
  }
  return value;
}

function assertBoolean(field: string, value: unknown): boolean {
  if (typeof value !== "boolean") {
    failInvalid(field, "must be a boolean.");
  }
  return value;
}

function canonicalConfiguration(configuration: StandConfiguration): string {
  return JSON.stringify({
    environment: configuration.environment,
    businessTimeZone: configuration.businessTimeZone,
    publicHost: configuration.publicHost,
    httpPort: configuration.httpPort,
    httpsPort: configuration.httpsPort,
    tlsMode: configuration.tlsMode,
    databaseUrlRef: configuration.databaseUrlRef,
    sessionSecretRef: configuration.sessionSecretRef,
    demoPasswordRef: configuration.demoPasswordRef,
    images: configuration.images,
    volumeName: configuration.volumeName,
    seedProfile: configuration.seedProfile,
    seedKey: configuration.seedKey,
    migrateOnBoot: configuration.migrateOnBoot,
    seedOnBoot: configuration.seedOnBoot,
    backupDirectory: configuration.backupDirectory,
  });
}

// START_CONTRACT: validateStandConfiguration
// INPUTS: A candidate StandConfiguration holding environment references only.
// OUTPUTS: The frozen configuration, warnings and a stable redacted digest.
// ERRORS: DEMOSTAND_INVALID_INPUT for malformed/reference-less/secret-bearing values and unsafe paths;
//         DEMOSTAND_PRECONDITION_FAILED when the PostgreSQL major version is not 16.
// END_CONTRACT: validateStandConfiguration
// START_BLOCK_VALIDATE_CONFIGURATION
export function validateStandConfiguration(
  configuration: StandConfiguration,
  options: { readonly logger?: DemoStandLogger } = {},
): ValidatedStandConfiguration {
  logMarker(
    options.logger,
    DEMO_STAND_LOG_MARKERS.validateConfiguration,
    "validating stand configuration",
  );
  if (configuration === null || typeof configuration !== "object") {
    failInvalid("configuration", "must be an object.");
  }
  const record = configuration as unknown as Record<string, unknown>;
  const warnings: string[] = [];

  const environment = record["environment"] as StandEnvironment;
  if (!STAND_ENVIRONMENTS.includes(environment)) {
    failInvalid("environment", "must be one of development, test, staging, production.");
  }
  const businessTimeZone = assertTimeZone("businessTimeZone", record["businessTimeZone"]);
  const publicHost = assertPublicHost("publicHost", record["publicHost"]);
  const tlsMode = record["tlsMode"] as StandTlsMode;
  if (tlsMode !== "auto" && tlsMode !== "http") {
    failInvalid("tlsMode", 'must be "auto" (Caddy-managed TLS) or "http".');
  }
  const httpPort = assertPort("httpPort", record["httpPort"], false) as number;
  const httpsPort = assertPort("httpsPort", record["httpsPort"], tlsMode === "http");
  if (tlsMode === "auto" && httpsPort === null) {
    failInvalid("httpsPort", "is required when tlsMode is auto.");
  }
  if (httpsPort !== null && httpsPort === httpPort) {
    failInvalid("httpsPort", "must differ from httpPort.");
  }

  const databaseUrlRef = assertEnvReference("databaseUrlRef", record["databaseUrlRef"]);
  const sessionSecretRef = assertEnvReference("sessionSecretRef", record["sessionSecretRef"]);
  const demoPasswordRef = assertEnvReference("demoPasswordRef", record["demoPasswordRef"]);
  if (new Set([databaseUrlRef, sessionSecretRef, demoPasswordRef]).size !== 3) {
    failInvalid("secretRefs", "must reference three distinct environment variables.");
  }

  const imagesRecord = record["images"] as Record<string, unknown> | undefined;
  if (imagesRecord === null || typeof imagesRecord !== "object") {
    failInvalid("images", "must provide api, web, postgres and caddy image references.");
  }
  const images: StandImages = Object.freeze({
    api: assertImage("images.api", imagesRecord["api"], "sup-api"),
    web: assertImage("images.web", imagesRecord["web"], "sup-web"),
    postgres: assertImage("images.postgres", imagesRecord["postgres"], "postgres"),
    caddy: assertImage("images.caddy", imagesRecord["caddy"], "caddy"),
  });
  const postgresMajor = (imageTagOf(images.postgres) ?? "").match(/^(\d+)/u)?.[1];
  if (postgresMajor !== "16") {
    failPrecondition(
      "images.postgres",
      "The stand requires PostgreSQL 16; pin the postgres image to the 16 major version.",
      [`received ${images.postgres}`],
    );
  }
  if (images.postgres !== "postgres:16-alpine") {
    warnings.push("The approved stand image is postgres:16-alpine; a different 16 variant is untested.");
  }

  const volumeName = record["volumeName"];
  if (typeof volumeName !== "string" || !VOLUME_PATTERN.test(volumeName)) {
    failInvalid("volumeName", "must be a lowercase Docker volume name (2-63 characters).");
  }
  const seedProfile = record["seedProfile"] as StandSeedProfileName;
  if (seedProfile !== STAND_SEED_PROFILE) {
    failInvalid("seedProfile", `must be the approved "${STAND_SEED_PROFILE}" profile.`);
  }
  const seedKey = record["seedKey"];
  if (typeof seedKey !== "string" || !SEED_KEY_PATTERN.test(seedKey)) {
    failInvalid("seedKey", "must be a lowercase deterministic seed key (3-64 characters).");
  }
  if (seedKey !== STAND_SEED_KEY) {
    warnings.push(`The documented stand dataset uses the seed key ${STAND_SEED_KEY}.`);
  }
  const migrateOnBoot = assertBoolean("migrateOnBoot", record["migrateOnBoot"]);
  const seedOnBoot = assertBoolean("seedOnBoot", record["seedOnBoot"]);
  if (seedOnBoot && !migrateOnBoot) {
    failInvalid("seedOnBoot", "requires migrateOnBoot; seeding schema-less tables cannot succeed.");
  }
  const backupDirectory = assertBackupDirectory("backupDirectory", record["backupDirectory"]);

  // Defence in depth: scan every string (including image and reference fields) for embedded secrets.
  for (const [field, value] of Object.entries({
    businessTimeZone,
    publicHost,
    databaseUrlRef,
    sessionSecretRef,
    demoPasswordRef,
    volumeName,
    seedKey,
    backupDirectory,
    "images.api": images.api,
    "images.web": images.web,
    "images.postgres": images.postgres,
    "images.caddy": images.caddy,
  })) {
    assertNoSecretLiteral(field, value);
  }

  if (tlsMode === "http") {
    warnings.push("TLS is disabled; this is acceptable only for a private review network.");
  }
  if (environment === "production") {
    warnings.push(
      "environment=production requires a TLS-enabled DATABASE_URL; the demo stand normally runs as staging.",
    );
  }
  if (environment === "production" && tlsMode === "http") {
    failInvalid("tlsMode", "must be auto when environment is production.");
  }

  const validated: StandConfiguration = Object.freeze({
    environment,
    businessTimeZone,
    publicHost,
    httpPort,
    httpsPort,
    tlsMode,
    databaseUrlRef,
    sessionSecretRef,
    demoPasswordRef,
    images,
    volumeName,
    seedProfile,
    seedKey,
    migrateOnBoot,
    seedOnBoot,
    backupDirectory,
  });
  const digest = createHash("sha256").update(canonicalConfiguration(validated)).digest("hex");
  logMarker(
    options.logger,
    DEMO_STAND_LOG_MARKERS.validateConfiguration,
    "configuration accepted",
  );
  return Object.freeze({
    configuration: validated,
    warnings: Object.freeze(warnings),
    digest,
  });
}
// END_BLOCK_VALIDATE_CONFIGURATION

// START_CONTRACT: describeStandConfiguration
// INPUTS: A validated stand configuration.
// OUTPUTS: A frozen, redacted description safe for logs, plans and deployment artifacts.
// ERRORS: Never throws for a validated configuration; unknown fields are ignored by construction.
// END_CONTRACT: describeStandConfiguration
export function describeStandConfiguration(
  configuration: StandConfiguration,
): Readonly<Record<string, string>> {
  const description: Record<string, string> = {
    environment: configuration.environment,
    businessTimeZone: configuration.businessTimeZone,
    publicHost: configuration.publicHost,
    httpPort: String(configuration.httpPort),
    httpsPort: configuration.httpsPort === null ? "none" : String(configuration.httpsPort),
    tlsMode: configuration.tlsMode,
    databaseUrlRef: configuration.databaseUrlRef,
    sessionSecretRef: configuration.sessionSecretRef,
    demoPasswordRef: configuration.demoPasswordRef,
    apiImage: configuration.images.api,
    webImage: configuration.images.web,
    postgresImage: configuration.images.postgres,
    caddyImage: configuration.images.caddy,
    volumeName: configuration.volumeName,
    seedProfile: configuration.seedProfile,
    seedKey: configuration.seedKey,
    migrateOnBoot: String(configuration.migrateOnBoot),
    seedOnBoot: String(configuration.seedOnBoot),
    backupDirectory: configuration.backupDirectory,
  };
  return Object.freeze(description);
}

// ---------------------------------------------------------------------------
// Deployment plan
// ---------------------------------------------------------------------------

export type StandHealthGateKind = "postgres-ready" | "one-shot" | "http";

export interface StandHealthGate {
  readonly kind: StandHealthGateKind;
  /** HTTP path probed by the operator (null for command/one-shot gates). */
  readonly path: string | null;
  /** Command gate (null for HTTP gates); never contains a credential. */
  readonly command: string | null;
  readonly expectStatus: readonly number[];
  readonly timeoutSeconds: number;
  readonly retries: number;
  readonly remediation: string;
}

export interface StandPortBinding {
  readonly published: number;
  readonly target: number;
  readonly protocol: "tcp";
}

export interface StandPlanStep {
  readonly id: string;
  readonly service: string;
  readonly image: string | null;
  readonly kind: "service" | "one-shot";
  readonly dependsOn: readonly string[];
  readonly healthGate: StandHealthGate;
  readonly restartPolicy: "no" | "on-failure" | "unless-stopped";
  readonly ports: readonly StandPortBinding[];
  readonly volumes: readonly string[];
  /** Environment references only; a resolved secret value never enters a plan. */
  readonly env: Readonly<Record<string, string>>;
}

export interface StandDeploymentPlan {
  readonly id: string;
  readonly configurationDigest: string;
  readonly generatedAt: string;
  readonly publicUrl: string;
  readonly steps: readonly StandPlanStep[];
  readonly serviceOrder: readonly string[];
  readonly ports: readonly number[];
  readonly volumeName: string;
  readonly secretRefs: readonly string[];
  readonly warnings: readonly string[];
}

export interface StandHttpRequest {
  readonly method: "GET" | "POST" | "PATCH";
  readonly path: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: unknown;
}

export interface StandHttpResponse {
  readonly status: number;
  readonly body: unknown;
}

export interface StandResetPorts {
  readonly dropSchema: () => Promise<void>;
  readonly migrate: () => Promise<{ readonly applied: number; readonly skipped: number }>;
  readonly seed: () => Promise<{
    readonly inserted: number;
    readonly updated: number;
    readonly skipped: number;
  }>;
  readonly verify: () => Promise<{ readonly ok: boolean; readonly failures: number }>;
}

export interface StandRuntime {
  readonly imageExists?: ((image: string) => Promise<boolean>) | undefined;
  readonly portAvailable?: ((port: number) => Promise<boolean>) | undefined;
  readonly probe?: ((request: StandHttpRequest) => Promise<StandHttpResponse>) | undefined;
  readonly reset?: StandResetPorts | undefined;
  readonly now?: (() => Date) | undefined;
}

function resolveNow(runtime: StandRuntime): Date {
  const now = runtime.now === undefined ? new Date() : runtime.now();
  if (!(now instanceof Date) || !Number.isFinite(now.getTime())) {
    failInvalid("runtime.now", "must return a valid Date.");
  }
  return now;
}

function publicUrlOf(configuration: StandConfiguration): string {
  const secure = configuration.tlsMode === "auto";
  const scheme = secure ? "https" : "http";
  const port = secure ? (configuration.httpsPort ?? STAND_DEFAULT_HTTPS_PORT) : configuration.httpPort;
  const isDefaultPort = port === STAND_DEFAULT_HTTP_PORT || port === STAND_DEFAULT_HTTPS_PORT;
  return `${scheme}://${configuration.publicHost}${isDefaultPort ? "" : `:${String(port)}`}`;
}

function httpGate(
  path: string,
  expectStatus: readonly number[],
  timeoutSeconds: number,
  remediation: string,
): StandHealthGate {
  return Object.freeze({
    kind: "http" as const,
    path,
    command: null,
    expectStatus: Object.freeze([...expectStatus]),
    timeoutSeconds,
    retries: 30,
    remediation,
  });
}

function assertPlanOrdering(steps: readonly StandPlanStep[]): void {
  const seen = new Set<string>();
  for (const step of steps) {
    for (const dependency of step.dependsOn) {
      if (!seen.has(dependency)) {
        failInvalid(
          "plan.steps",
          `places ${step.id} before its dependency ${dependency}; the plan must be topologically ordered.`,
        );
      }
    }
    if (seen.has(step.id)) {
      failInvalid("plan.steps", `declares the step ${step.id} twice.`);
    }
    if (step.healthGate.timeoutSeconds < 1 || step.healthGate.retries < 0) {
      failInvalid("plan.healthGate", `of ${step.id} must carry a bounded timeout and retry budget.`);
    }
    if (step.healthGate.kind === "http" && step.healthGate.path === null) {
      failInvalid("plan.healthGate.path", `of ${step.id} is required for an HTTP gate.`);
    }
    seen.add(step.id);
  }
}

async function assertPreconditions(
  configuration: StandConfiguration,
  runtime: StandRuntime,
): Promise<void> {
  const images = [
    configuration.images.postgres,
    configuration.images.api,
    configuration.images.web,
    configuration.images.caddy,
  ];
  if (runtime.imageExists !== undefined) {
    for (const image of images) {
      let exists = false;
      try {
        exists = await runtime.imageExists(image);
      } catch {
        exists = false;
      }
      if (!exists) {
        failPrecondition(
          "images",
          `The image ${image} is not available on the stand host.`,
          [image],
        );
      }
    }
  }
  if (runtime.portAvailable !== undefined) {
    const ports = [configuration.httpPort];
    if (configuration.httpsPort !== null) ports.push(configuration.httpsPort);
    for (const port of ports) {
      let free = false;
      try {
        free = await runtime.portAvailable(port);
      } catch {
        free = false;
      }
      if (!free) {
        failPrecondition("ports", `TCP port ${port} is already in use on the stand host.`, [
          String(port),
        ]);
      }
    }
  }
}

// START_BLOCK_PLAN_DEPLOYMENT
// START_CONTRACT: planStandDeployment
// INPUTS: A stand configuration and the operator runtime (image/port probes, clock).
// OUTPUTS: A frozen, deterministic, topologically ordered plan with one health gate per step.
// ERRORS: DEMOSTAND_INVALID_INPUT for an invalid configuration or plan; DEMOSTAND_PRECONDITION_FAILED when a
//         required image or TCP port is missing.
// END_CONTRACT: planStandDeployment
export function planStandDeployment(
  configuration: StandConfiguration,
  runtime: StandRuntime = {},
  options: { readonly logger?: DemoStandLogger } = {},
): Promise<StandDeploymentPlan> {
  return (async (): Promise<StandDeploymentPlan> => {
    logMarker(
      options.logger,
      DEMO_STAND_LOG_MARKERS.planDeployment,
      "planning stand deployment",
    );
    const validated = validateStandConfiguration(configuration, options);
    await assertPreconditions(validated.configuration, runtime);
    const config = validated.configuration;
    const generatedAt = resolveNow(runtime).toISOString();
    const publicUrl = publicUrlOf(config);
    const apiPort = 3000;

    const steps: StandPlanStep[] = [
      Object.freeze({
        id: "postgres",
        service: "postgres",
        image: config.images.postgres,
        kind: "service" as const,
        dependsOn: Object.freeze([]),
        healthGate: Object.freeze({
          kind: "postgres-ready" as const,
          path: null,
          command: "pg_isready -U $POSTGRES_USER -d $POSTGRES_DB",
          expectStatus: Object.freeze([]),
          timeoutSeconds: 120,
          retries: 30,
          remediation:
            "Inspect `docker compose logs postgres`; verify PGDATA permissions and the healthcheck command.",
        }),
        restartPolicy: "unless-stopped" as const,
        ports: Object.freeze([]),
        volumes: Object.freeze([`${config.volumeName}:/var/lib/postgresql/data`]),
        env: Object.freeze({
          POSTGRES_DB: "env:POSTGRES_DB",
          POSTGRES_USER: "env:POSTGRES_USER",
          POSTGRES_PASSWORD: "env:POSTGRES_PASSWORD",
        }),
      }),
      Object.freeze({
        id: "migrate",
        service: "migrate",
        image: config.images.api,
        kind: "one-shot" as const,
        dependsOn: Object.freeze(["postgres"]),
        healthGate: Object.freeze({
          kind: "one-shot" as const,
          path: null,
          command: "bun run apps/api/src/stand/server.ts --migrate-only",
          expectStatus: Object.freeze([0]),
          timeoutSeconds: 300,
          retries: 0,
          remediation:
            "Read the migrate container log; checksum drift or a failed statement leaves the ledger unchanged.",
        }),
        restartPolicy: "no" as const,
        ports: Object.freeze([]),
        volumes: Object.freeze([]),
        env: Object.freeze({
          DATABASE_URL: config.databaseUrlRef,
          SUP_MIGRATE_ON_BOOT: "1",
        }),
      }),
      Object.freeze({
        id: "seed",
        service: "seed",
        image: config.images.api,
        kind: "one-shot" as const,
        dependsOn: Object.freeze(["migrate"]),
        healthGate: Object.freeze({
          kind: "one-shot" as const,
          path: null,
          command: "bun run apps/api/src/stand/server.ts --seed-only",
          expectStatus: Object.freeze([0]),
          timeoutSeconds: 600,
          retries: 0,
          remediation:
            "Read the seed container log; run the reset procedure and reseed when the dataset is incompatible.",
        }),
        restartPolicy: "no" as const,
        ports: Object.freeze([]),
        volumes: Object.freeze([]),
        env: Object.freeze({
          DATABASE_URL: config.databaseUrlRef,
          SUP_SEED_ON_BOOT: "1",
          SUP_SEED_KEY: config.seedKey,
          SUP_SEED_PROFILE: config.seedProfile,
        }),
      }),
      Object.freeze({
        id: "api",
        service: "api",
        image: config.images.api,
        kind: "service" as const,
        dependsOn: Object.freeze(["seed"]),
        healthGate: httpGate(
          "/readyz",
          [200],
          180,
          "Run `docker compose logs api`; /readyz returns 503 until PostgreSQL answers and migrations are current.",
        ),
        restartPolicy: "unless-stopped" as const,
        ports: Object.freeze([]),
        volumes: Object.freeze([]),
        env: Object.freeze({
          DATABASE_URL: config.databaseUrlRef,
          SESSION_SECRET: config.sessionSecretRef,
          SUP_DEMO_PASSWORD: config.demoPasswordRef,
          BUSINESS_TIME_ZONE: config.businessTimeZone,
          SUP_MIGRATE_ON_BOOT: config.migrateOnBoot ? "1" : "0",
          SUP_SEED_ON_BOOT: config.seedOnBoot ? "1" : "0",
        }),
      }),
      Object.freeze({
        id: "web",
        service: "web",
        image: config.images.web,
        kind: "service" as const,
        dependsOn: Object.freeze([]),
        healthGate: httpGate(
          "/index.html",
          [200],
          60,
          "The web image must contain the Vite build output from apps/web/dist; rebuild with `docker compose build web`.",
        ),
        restartPolicy: "unless-stopped" as const,
        ports: Object.freeze([]),
        volumes: Object.freeze([]),
        env: Object.freeze({}),
      }),
      Object.freeze({
        id: "caddy",
        service: "caddy",
        image: config.images.caddy,
        kind: "service" as const,
        dependsOn: Object.freeze(["api", "web"]),
        healthGate: httpGate(
          "/api/v1/openapi.json",
          [200],
          120,
          "Check the Caddyfile upstream names (api:3000, web:80) and that ports 80/443 are free.",
        ),
        restartPolicy: "unless-stopped" as const,
        ports: Object.freeze(
          config.tlsMode === "auto"
            ? [
                Object.freeze({ published: config.httpPort, target: 80, protocol: "tcp" as const }),
                Object.freeze({
                  published: config.httpsPort ?? STAND_DEFAULT_HTTPS_PORT,
                  target: 443,
                  protocol: "tcp" as const,
                }),
              ]
            : [Object.freeze({ published: config.httpPort, target: 80, protocol: "tcp" as const })],
        ),
        volumes: Object.freeze(["caddy_data:/data", "caddy_config:/config"]),
        env: Object.freeze({ SUP_PUBLIC_HOST: "env:SUP_PUBLIC_HOST" }),
      }),
    ];

    assertPlanOrdering(steps);
    const portTargets = steps.flatMap((step) => step.ports.map((binding) => binding.published));
    if (steps.length !== 6) {
      failInvalid("plan.steps", "must contain exactly the six stand services.");
    }
    if (portTargets.length === 0) {
      failInvalid("plan.ports", "must publish at least the HTTP port.");
    }
    const plan: StandDeploymentPlan = Object.freeze({
      id: `sup-stand-${validated.digest.slice(0, 12)}`,
      configurationDigest: validated.digest,
      generatedAt,
      publicUrl,
      steps: Object.freeze(steps),
      serviceOrder: Object.freeze(steps.map((step) => step.service)),
      ports: Object.freeze(portTargets),
      volumeName: config.volumeName,
      secretRefs: Object.freeze([
        config.databaseUrlRef,
        config.sessionSecretRef,
        config.demoPasswordRef,
      ]),
      warnings: validated.warnings,
    });
    if (apiPort <= 0) {
      failInvalid("plan.apiPort", "must be positive.");
    }
    logMarker(
      options.logger,
      DEMO_STAND_LOG_MARKERS.planDeployment,
      `planned ${String(plan.steps.length)} steps`,
    );
    return plan;
  })();
}
// END_BLOCK_PLAN_DEPLOYMENT

// ---------------------------------------------------------------------------
// Smoke checks
// ---------------------------------------------------------------------------

export interface StandSmokeAccount {
  readonly role: string;
  readonly kind: "internal" | "client";
  readonly employerId: string;
  readonly login: string;
  /** Secret; supplied by the operator from the environment and never logged or returned. */
  readonly password: string;
}

export type StandSmokeCheckStatus = "pass" | "fail" | "skipped";

export interface StandSmokeCheckResult {
  readonly id: string;
  readonly label: string;
  readonly status: StandSmokeCheckStatus;
  readonly statusCode: number | null;
  readonly remediation: string | null;
}

export interface StandSmokeReport {
  readonly ok: boolean;
  readonly publicUrl: string;
  readonly startedAt: string;
  readonly finishedAt: string;
  readonly checks: readonly StandSmokeCheckResult[];
  readonly failures: readonly StandSmokeCheckResult[];
}

export interface StandSmokeOptions {
  readonly configuration: StandConfiguration;
  readonly runtime: StandRuntime;
  readonly accounts: readonly StandSmokeAccount[];
  readonly logger?: DemoStandLogger;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function asRows(value: unknown): readonly Record<string, unknown>[] {
  if (Array.isArray(value)) {
    return value.filter((row): row is Record<string, unknown> => asRecord(row) !== null);
  }
  const record = asRecord(value);
  const rows = record?.["rows"];
  if (Array.isArray(rows)) {
    return rows.filter((row): row is Record<string, unknown> => asRecord(row) !== null);
  }
  return [];
}

function idempotencyKey(prefix: string, index: number): string {
  return `${prefix}-${index.toString().padStart(4, "0")}-smoke`;
}

function chooseTransitionTarget(status: string): string {
  return status === "ПостановкаЗадачи" ? "ВРаботе" : "ПостановкаЗадачи";
}

function isTransitionable(status: string): boolean {
  return status !== "Сделано" && status !== "Закрыто" && status !== "Аннулирована";
}

interface SmokeSession {
  readonly account: StandSmokeAccount;
  readonly token: string;
  readonly csrfToken: string;
}

// START_BLOCK_RUN_SMOKE
// START_CONTRACT: runStandSmoke
// INPUTS: Validated configuration, operator runtime with an HTTP probe, demo accounts and a marker logger.
// OUTPUTS: A frozen report of per-check results; healthy report when every required check passed.
// ERRORS: DEMOSTAND_PRECONDITION_FAILED without a probe or accounts; DEMOSTAND_SMOKE_FAILED with the report attached
//         as `details` when any required check fails.
// END_CONTRACT: runStandSmoke
export function runStandSmoke(options: StandSmokeOptions): Promise<StandSmokeReport> {
  return (async (): Promise<StandSmokeReport> => {
    const logger = options.logger;
    logMarker(logger, DEMO_STAND_LOG_MARKERS.runSmoke, "running stand smoke checks");
    const validated = validateStandConfiguration(options.configuration, {
      ...(logger === undefined ? {} : { logger }),
    });
    const config = validated.configuration;
    const { runtime, accounts } = options;
    if (typeof runtime.probe !== "function") {
      failPrecondition(
        "runtime.probe",
        "The stand runtime must provide an HTTP probe to run smoke checks.",
      );
    }
    if (!Array.isArray(accounts) || accounts.length === 0) {
      failPrecondition("accounts", "At least one demo account is required for smoke checks.");
    }
    const probe = runtime.probe;
    const startedAt = resolveNow(runtime).toISOString();
    const publicUrl = publicUrlOf(config);
    const checks: StandSmokeCheckResult[] = [];
    const add = (
      id: string,
      label: string,
      status: StandSmokeCheckStatus,
      statusCode: number | null,
      remediation: string | null,
    ): void => {
      checks.push(Object.freeze({ id, label, status, statusCode, remediation }));
    };
    const call = async (
      request: StandHttpRequest,
    ): Promise<StandHttpResponse | null> => {
      try {
        return await probe(request);
      } catch {
        return null;
      }
    };
    const expect = async (
      id: string,
      label: string,
      request: StandHttpRequest,
      remediation: string,
    ): Promise<StandHttpResponse | null> => {
      const response = await call(request);
      if (response === null) {
        add(id, label, "fail", null, `${remediation} The probe could not reach ${publicUrl}.`);
        return null;
      }
      if (response.status !== 200) {
        add(id, label, "fail", response.status, remediation);
        return null;
      }
      add(id, label, "pass", response.status, null);
      return response;
    };

    await expect(
      "healthz",
      "Liveness probe /healthz",
      { method: "GET", path: "/healthz", headers: {}, body: null },
      "Start the API service and inspect `docker compose logs api`.",
    );
    await expect(
      "readyz",
      "Readiness probe /readyz",
      { method: "GET", path: "/readyz", headers: {}, body: null },
      "Readiness fails until PostgreSQL is reachable and migrations are applied.",
    );

    const sessions = new Map<string, SmokeSession>();
    let index = 0;
    for (const account of accounts) {
      index += 1;
      const response = await call({
        method: "POST",
        path: "/api/v1/session/login",
        headers: {
          "content-type": "application/json",
          accept: "application/json",
          "idempotency-key": idempotencyKey("login", index),
        },
        body: {
          kind: account.kind,
          employerId: account.employerId,
          login: account.login,
          password: account.password,
        },
      });
      const record = asRecord(response?.body);
      const token = typeof record?.["token"] === "string" ? record["token"] : null;
      const csrfToken =
        typeof record?.["csrfToken"] === "string" ? record["csrfToken"] : null;
      if (response === null || response.status !== 200 || token === null || csrfToken === null) {
        add(
          `login:${account.role}`,
          `Login as ${account.role}`,
          "fail",
          response?.status ?? null,
          "Verify SUP_DEMO_PASSWORD, the tenant id (employerId) and that the demo users were ensured on boot.",
        );
        continue;
      }
      sessions.set(account.role, Object.freeze({ account, token, csrfToken }));
      add(`login:${account.role}`, `Login as ${account.role}`, "pass", 200, null);
    }

    const internalRole =
      accounts.find((account) => account.kind === "internal")?.role ?? null;
    const clientRole =
      accounts.find((account) => account.kind === "client")?.role ?? null;
    const internal = internalRole === null ? undefined : sessions.get(internalRole);
    const client = clientRole === null ? undefined : sessions.get(clientRole);

    if (internal === undefined) {
      add(
        "tasks.list",
        "List tasks",
        "skipped",
        null,
        "No internal demo session was issued; the task checks cannot run.",
      );
    } else {
      const authHeaders = {
        authorization: `Bearer ${internal.token}`,
        accept: "application/json",
      };
      const listResponse = await expect(
        "tasks.list",
        "List tasks",
        {
          method: "GET",
          path: "/api/v1/tasks?page=1&pageSize=5",
          headers: authHeaders,
          body: null,
        },
        "Check the task service composition and the seed dataset.",
      );
      await expect(
        "tasks.board",
        "Open the Kanban board",
        {
          method: "GET",
          path: "/api/v1/tasks/board?page=1&pageSize=5",
          headers: authHeaders,
          body: null,
        },
        "Check the task service composition and the seed dataset.",
      );
      await expect(
        "tasks.kpis",
        "Read KPI readings",
        {
          method: "GET",
          path: "/api/v1/tasks/kpis?role=manager",
          headers: authHeaders,
          body: null,
        },
        "Check the task KPI projection; it must not require an optional insights port.",
      );

      const rows = asRows(listResponse?.body);
      const candidate = rows.find((row) => {
        const status = row["status"];
        const id = row["id"];
        const version = row["version"];
        return (
          typeof status === "string" &&
          isTransitionable(status) &&
          typeof id === "string" &&
          typeof version === "string"
        );
      });
      if (candidate === undefined) {
        add(
          "tasks.transition",
          "Transition one task",
          "fail",
          null,
          "No transitionable task was returned; reseed the stand with the large profile.",
        );
      } else {
        const status = candidate["status"] as string;
        const taskId = candidate["id"] as string;
        const version = candidate["version"] as string;
        await expect(
          "tasks.transition",
          "Transition one task",
          {
            method: "POST",
            path: `/api/v1/tasks/${taskId}/transition`,
            headers: {
              ...authHeaders,
              "content-type": "application/json",
              "if-match": `"${version}"`,
              "idempotency-key": idempotencyKey("transition", index + 1),
              "x-csrf-token": internal.csrfToken,
            },
            body: { status: chooseTransitionTarget(status) },
          },
          "The seed dataset may hold a posted task; pick another task or reseed.",
        );
      }
    }

    if (client === undefined) {
      add(
        "client.projects",
        "List client-portal projects",
        "skipped",
        null,
        "No client demo session was issued; the portal check cannot run.",
      );
    } else {
      await expect(
        "client.projects",
        "List client-portal projects",
        {
          method: "GET",
          path: "/api/v1/client/projects",
          headers: {
            authorization: `Bearer ${client.token}`,
            accept: "application/json",
          },
          body: null,
        },
        "The client demo user needs the client employee crosswalk and project:read/task:read grants.",
      );
    }

    if (internal === undefined) {
      add(
        "reports.query",
        "Execute a report query",
        "skipped",
        null,
        "No internal demo session was issued; the report check cannot run.",
      );
    } else {
      const catalog = await expect(
        "reports.list",
        "List report definitions",
        {
          method: "GET",
          path: "/api/v1/reports",
          headers: {
            authorization: `Bearer ${internal.token}`,
            accept: "application/json",
          },
          body: null,
        },
        "Check the reporting service composition.",
      );
      const reportId = asRows(catalog?.body)
        .map((row) => row["id"])
        .find((value): value is string => typeof value === "string");
      if (reportId === undefined) {
        add(
          "reports.query",
          "Execute a report query",
          "fail",
          null,
          "The report registry returned no definition for the demo manager role.",
        );
      } else {
        await expect(
          "reports.query",
          "Execute a report query",
          {
            method: "POST",
            path: "/api/v1/reports/query",
            headers: {
              authorization: `Bearer ${internal.token}`,
              accept: "application/json",
              "content-type": "application/json",
              "idempotency-key": idempotencyKey("report", index + 2),
            },
            body: { reportId, limit: 10 },
          },
          "Check the reporting read ports and the seeded period data.",
        );
      }
    }

    const failures = checks.filter((check) => check.status === "fail");
    const finishedAt = resolveNow(runtime).toISOString();
    const report: StandSmokeReport = Object.freeze({
      ok: failures.length === 0,
      publicUrl,
      startedAt,
      finishedAt,
      checks: Object.freeze([...checks]),
      failures: Object.freeze([...failures]),
    });
    logMarker(
      logger,
      DEMO_STAND_LOG_MARKERS.runSmoke,
      `smoke ${report.ok ? "passed" : "failed"} with ${String(failures.length)} failing checks`,
    );
    if (!report.ok) {
      throw new DemoStandError(
        STAND_ERROR_CODES.smokeFailed,
        `The demo stand smoke run failed: ${failures
          .map((check) => `${check.id} (${check.remediation ?? "no remediation recorded"})`)
          .join("; ")}`,
        "smoke",
        failures.map((check) => `${check.id}:${check.statusCode ?? "no-status"}`),
        report,
      );
    }
    return report;
  })();
}
// END_BLOCK_RUN_SMOKE

// ---------------------------------------------------------------------------
// Reset
// ---------------------------------------------------------------------------

export type StandResetStepStatus = "ok" | "failed" | "skipped";

export interface StandResetStepResult {
  readonly id: "drop-schema" | "migrate" | "seed" | "verify";
  readonly status: StandResetStepStatus;
  readonly detail: string;
}

export interface StandResetReport {
  readonly ok: boolean;
  readonly resetId: string;
  readonly seedProfile: StandSeedProfileName;
  readonly seedKey: string;
  readonly startedAt: string;
  readonly finishedAt: string;
  readonly steps: readonly StandResetStepResult[];
  readonly totals: {
    readonly migrated: number;
    readonly skippedMigrations: number;
    readonly inserted: number;
    readonly updated: number;
    readonly skipped: number;
  };
  readonly verified: boolean;
}

export interface StandResetOptions {
  readonly configuration: StandConfiguration;
  readonly runtime: StandRuntime;
  readonly logger?: DemoStandLogger;
  /** Skip the post-seed verification query (defaults to running it). */
  readonly verify?: boolean;
}

// START_BLOCK_RESET_DATA
// START_CONTRACT: resetStandData
// INPUTS: Validated configuration, operator runtime exposing the reset port and a marker logger.
// OUTPUTS: A frozen step report; a repeated reset produces the same structural evidence (idempotent).
// ERRORS: DEMOSTAND_PRECONDITION_FAILED for production environments, a missing reset port, a failed migration/seed or
//         a failed verification; the failing step is named in the error details.
// END_CONTRACT: resetStandData
export function resetStandData(options: StandResetOptions): Promise<StandResetReport> {
  return (async (): Promise<StandResetReport> => {
    const logger = options.logger;
    logMarker(logger, DEMO_STAND_LOG_MARKERS.resetData, "resetting stand data");
    const validated = validateStandConfiguration(options.configuration, {
      ...(logger === undefined ? {} : { logger }),
    });
    const config = validated.configuration;
    if (config.environment === "production") {
      failPrecondition(
        "environment",
        "The reset procedure is a demo-stand operation and refuses to run in production.",
      );
    }
    const reset = options.runtime.reset;
    if (reset === undefined) {
      failPrecondition(
        "runtime.reset",
        "The stand runtime must provide drop/migrate/seed/verify ports to reset data.",
      );
    }
    const startedAt = resolveNow(options.runtime).toISOString();
    const steps: StandResetStepResult[] = [];
    let migrated = 0;
    let skippedMigrations = 0;
    let inserted = 0;
    let updated = 0;
    let skipped = 0;
    let verified = false;

    try {
      await reset.dropSchema();
      steps.push(
        Object.freeze({
          id: "drop-schema" as const,
          status: "ok" as const,
          detail: "public schema recreated",
        }),
      );
    } catch {
      steps.push(
        Object.freeze({
          id: "drop-schema" as const,
          status: "failed" as const,
          detail: "DROP SCHEMA public CASCADE failed",
        }),
      );
      throw new DemoStandError(
        STAND_ERROR_CODES.preconditionFailed,
        "The stand reset could not recreate the public schema; no data was seeded.",
        "reset.dropSchema",
        ["drop-schema:failed"],
      );
    }

    try {
      const result = await reset.migrate();
      migrated = result.applied;
      skippedMigrations = result.skipped;
      steps.push(
        Object.freeze({
          id: "migrate" as const,
          status: "ok" as const,
          detail: `${String(migrated)} applied, ${String(skippedMigrations)} skipped`,
        }),
      );
    } catch {
      steps.push(
        Object.freeze({
          id: "migrate" as const,
          status: "failed" as const,
          detail: "forward migrations failed",
        }),
      );
      throw new DemoStandError(
        STAND_ERROR_CODES.preconditionFailed,
        "The stand reset failed while applying migrations; the database is unseeded.",
        "reset.migrate",
        ["migrate:failed"],
      );
    }

    try {
      const result = await reset.seed();
      inserted = result.inserted;
      updated = result.updated;
      skipped = result.skipped;
      steps.push(
        Object.freeze({
          id: "seed" as const,
          status: "ok" as const,
          detail: `${String(inserted)} inserted, ${String(updated)} updated, ${String(skipped)} skipped`,
        }),
      );
    } catch {
      steps.push(
        Object.freeze({
          id: "seed" as const,
          status: "failed" as const,
          detail: "idempotent seed refused an incompatible dataset",
        }),
      );
      throw new DemoStandError(
        STAND_ERROR_CODES.preconditionFailed,
        "The stand reset failed while seeding; rerun the reset until it completes.",
        "reset.seed",
        ["seed:failed"],
      );
    }

    if (options.verify === false) {
      steps.push(
        Object.freeze({
          id: "verify" as const,
          status: "skipped" as const,
          detail: "verification disabled by the caller",
        }),
      );
      verified = false;
    } else {
      try {
        const result = await reset.verify();
        verified = result.ok;
        steps.push(
          Object.freeze({
            id: "verify" as const,
            status: result.ok ? ("ok" as const) : ("failed" as const),
            detail: `${String(result.failures)} failing checks`,
          }),
        );
        if (!result.ok) {
          throw new DemoStandError(
            STAND_ERROR_CODES.preconditionFailed,
            "The reseeded stand failed deterministic verification.",
            "reset.verify",
            [`verify:${String(result.failures)}`],
          );
        }
      } catch (error) {
        if (isDemoStandError(error)) throw error;
        steps.push(
          Object.freeze({
            id: "verify" as const,
            status: "failed" as const,
            detail: "verification query failed",
          }),
        );
        throw new DemoStandError(
          STAND_ERROR_CODES.preconditionFailed,
          "The reseeded stand could not be verified.",
          "reset.verify",
          ["verify:unavailable"],
        );
      }
    }

    const finishedAt = resolveNow(options.runtime).toISOString();
    const report: StandResetReport = Object.freeze({
      ok: verified,
      resetId: `reset-${validated.digest.slice(0, 12)}`,
      seedProfile: config.seedProfile,
      seedKey: config.seedKey,
      startedAt,
      finishedAt,
      steps: Object.freeze([...steps]),
      totals: Object.freeze({
        migrated,
        skippedMigrations,
        inserted,
        updated,
        skipped,
      }),
      verified,
    });
    logMarker(
      logger,
      DEMO_STAND_LOG_MARKERS.resetData,
      `reset ${report.ok ? "completed" : "completed without verification"}`,
    );
    return report;
  })();
}
// END_BLOCK_RESET_DATA

/** Canonical demo accounts the stand ensures on boot; secret values are resolved from the environment. */
export const STAND_DEMO_ROLES = Object.freeze([
  "manager",
  "developer",
  "support",
  "client",
  "finance",
  "admin",
] as const);

export type StandDemoRole = (typeof STAND_DEMO_ROLES)[number];
