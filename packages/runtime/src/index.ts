// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Validate startup configuration and expose secret-free runtime metadata.
// SCOPE: Bun/TypeScript tooling, environment validation, public config, app context, and module descriptors.
// DEPENDS: Bun runtime and the TypeScript standard library only.
// LINKS: docs/modules/M-001.xml; docs/verification/V-M-001.xml
// END_MODULE_CONTRACT

// START_MODULE_MAP
// loadRuntimeConfig -> server-only validated configuration and public config factory
// createPublicRuntimeConfig -> structurally bounded, secret-free public configuration
// createAppContext -> immutable public runtime metadata and correlation support
// defineModule -> validated immutable descriptor for later domain modules
// END_MODULE_MAP

// START_CHANGE_SUMMARY
// - Add strict environment validation with actionable typed errors.
// - Keep DATABASE_URL and secret references out of public config and app context.
// - Add deterministic context metadata and typed module descriptor validation.
// - Freeze validation allowlists and preserve validated module descriptor values.
// - Reject example placeholders and duplicate production TLS query parameters.
// - Preserve runtime symbol brands and readonly inferred module dependencies.
// END_CHANGE_SUMMARY

export const RUNTIME_ENVIRONMENTS = Object.freeze([
  "development",
  "test",
  "staging",
  "production",
] as const);
export type RuntimeEnvironment = (typeof RUNTIME_ENVIRONMENTS)[number];

export const LOG_LEVELS = Object.freeze([
  "debug",
  "info",
  "warn",
  "error",
] as const);
export type LogLevel = (typeof LOG_LEVELS)[number];

export const SERVER_SECRET_REFERENCE_ENV_VARS = Object.freeze([
  "SESSION_SECRET_REF",
  "ENCRYPTION_KEY_REF",
  "OBJECT_STORAGE_SECRET_ACCESS_KEY_REF",
] as const);
export type ServerSecretReferenceEnvVar =
  (typeof SERVER_SECRET_REFERENCE_ENV_VARS)[number];

export type ServerSecretReferences = Readonly<
  Partial<Record<ServerSecretReferenceEnvVar, string>>
>;

export type RuntimeEnvironmentVariables = Readonly<
  Record<string, string | undefined>
>;

export type RuntimeToolingErrorCode =
  | "RUNTIMETOOLING_INVALID_INPUT"
  | "RUNTIMETOOLING_POLICY_VIOLATION";

export class RuntimeConfigError extends Error {
  readonly code: RuntimeToolingErrorCode;
  readonly field: string | undefined;

  constructor(
    code: RuntimeToolingErrorCode,
    message: string,
    field?: string,
  ) {
    super(message);
    this.name = new.target.name;
    this.code = code;
    this.field = field;
  }
}

export class InvalidRuntimeConfigError extends RuntimeConfigError {
  constructor(field: string, message: string) {
    super("RUNTIMETOOLING_INVALID_INPUT", message, field);
  }
}

export class UnsafeProductionConfigError extends RuntimeConfigError {
  constructor(field: string, message: string) {
    super("RUNTIMETOOLING_POLICY_VIOLATION", message, field);
  }
}

export { RuntimeConfigError as RuntimeToolingError };

export interface PublicRuntimeConfigInput {
  readonly environment: RuntimeEnvironment;
  readonly logLevel: LogLevel;
  readonly businessTimeZone: string;
}

const publicRuntimeConfigBrand: unique symbol = Symbol(
  "sup.runtime.public-config",
);
const serverRuntimeConfigBrand: unique symbol = Symbol(
  "sup.runtime.server-config",
);

export type PublicRuntimeConfig = Readonly<PublicRuntimeConfigInput> & {
  readonly [publicRuntimeConfigBrand]: true;
};

export interface ServerRuntimeConfig {
  readonly [serverRuntimeConfigBrand]: true;
  readonly publicConfig: PublicRuntimeConfig;
  /** Server-only. Never pass this object to browser code or log it. */
  readonly databaseUrl: string;
  readonly secretRefs: ServerSecretReferences;
}

export interface RuntimeVersions {
  readonly bun: string;
  readonly node: string;
  readonly runtime: string;
}

export interface CorrelationSupport {
  readonly headerName: "x-correlation-id";
  readonly currentId: string;
  readonly createId: () => string;
}

export interface AppContext {
  readonly config: PublicRuntimeConfig;
  readonly environment: RuntimeEnvironment;
  readonly versions: RuntimeVersions;
  readonly timezone: string;
  readonly startedAt: string;
  readonly correlation: CorrelationSupport;
}

export interface CreateAppContextOptions {
  readonly now?: Date | string;
  readonly versions?: RuntimeVersions;
  readonly correlationId?: string;
}

export interface ModuleDescriptor<
  TId extends string = string,
  TDependencies extends readonly string[] = readonly string[],
> {
  readonly id: TId;
  readonly name: string;
  readonly purpose: string;
  readonly dependsOn: TDependencies;
}

export const RUNTIME_TOOLING_LOG_MARKERS = Object.freeze({
  validateEnvironment:
    "[RuntimeTooling][loadRuntimeConfig][BLOCK_VALIDATE_ENV]",
  createContext: "[RuntimeTooling][createAppContext][BLOCK_CREATE_CONTEXT]",
});

export const RUNTIME_TOOLING_VERSION = "0.1.0" as const;

const PUBLIC_RUNTIME_CONFIG_KEYS = [
  "environment",
  "logLevel",
  "businessTimeZone",
] as const;
const LOCAL_HOSTNAMES = new Set([
  "localhost",
  "127.0.0.1",
  "0.0.0.0",
  "::1",
]);
const MODULE_ID_PATTERN = /^M-[A-Za-z0-9][A-Za-z0-9_-]*$/;
const CORRELATION_ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;
const PLACEHOLDER_VALUES = new Set([
  "changeme",
  "change-me",
  "replace-me",
  "placeholder",
  "password",
  "secret",
  "example",
]);
const REPLACE_WITH_PLACEHOLDER_PATTERN =
  /(?:^|[/:])replace-with-[a-z0-9][a-z0-9._-]*(?:$|[/?#])/i;

type NoExtraPublicConfigKeys<TInput> = {
  [Key in Exclude<keyof TInput, keyof PublicRuntimeConfigInput>]: never;
};

function failInvalid(field: string, requirement: string): never {
  throw new InvalidRuntimeConfigError(
    field,
    `${field} ${requirement}`,
  );
}

function requireRecord(value: unknown, field: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    failInvalid(field, "must be an object.");
  }
  return value as Record<string, unknown>;
}

function readRequiredString(
  record: Record<string, unknown>,
  field: string,
  requirement: string,
): string {
  const value = record[field];
  if (typeof value !== "string" || value.trim().length === 0) {
    failInvalid(field, requirement);
  }
  return value.trim();
}

function isOneOf<TValue extends string>(
  value: string,
  allowed: readonly TValue[],
): value is TValue {
  return (allowed as readonly string[]).includes(value);
}

function validateEnvironment(value: unknown): RuntimeEnvironment {
  const environment = readRequiredString(
    { NODE_ENV: value },
    "NODE_ENV",
    "is required; set it to development, test, staging, or production.",
  );
  if (!isOneOf(environment, RUNTIME_ENVIRONMENTS)) {
    failInvalid(
      "NODE_ENV",
      "is invalid; set it to development, test, staging, or production.",
    );
  }
  return environment;
}

function validateLogLevel(
  value: unknown,
  environment: RuntimeEnvironment,
): LogLevel {
  const logLevel = readRequiredString(
    { LOG_LEVEL: value },
    "LOG_LEVEL",
    "is required; set it to debug, info, warn, or error.",
  );
  if (!isOneOf(logLevel, LOG_LEVELS)) {
    failInvalid(
      "LOG_LEVEL",
      "is invalid; set it to debug, info, warn, or error.",
    );
  }
  if (environment === "production" && logLevel === "debug") {
    throw new UnsafeProductionConfigError(
      "LOG_LEVEL",
      "LOG_LEVEL=debug is unsafe for production; use info, warn, or error.",
    );
  }
  return logLevel;
}

function validateBusinessTimeZone(value: unknown): string {
  const timeZone = readRequiredString(
    { BUSINESS_TIME_ZONE: value },
    "BUSINESS_TIME_ZONE",
    "is required; set an IANA time zone such as Europe/Moscow or UTC.",
  );
  try {
    new Intl.DateTimeFormat("en-US", { timeZone }).format(new Date(0));
  } catch {
    failInvalid(
      "BUSINESS_TIME_ZONE",
      "is invalid; set an IANA time zone such as Europe/Moscow or UTC.",
    );
  }
  return timeZone;
}

function isLocalHostname(hostname: string): boolean {
  const normalized = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  return LOCAL_HOSTNAMES.has(normalized) || normalized.endsWith(".local");
}

function isPlaceholder(value: string): boolean {
  const normalized = value.trim().toLowerCase();
  return (
    PLACEHOLDER_VALUES.has(normalized) ||
    REPLACE_WITH_PLACEHOLDER_PATTERN.test(normalized) ||
    /^<.*>$/.test(normalized) ||
    /^x+$/.test(normalized)
  );
}

// START_BLOCK_VALIDATE_DATABASE_URL
function validateDatabaseUrl(
  value: unknown,
  environment: RuntimeEnvironment,
): string {
  const databaseUrl = readRequiredString(
    { DATABASE_URL: value },
    "DATABASE_URL",
    "is required; set a PostgreSQL connection URL with host, database, username, and password.",
  );

  let parsed: URL;
  try {
    parsed = new URL(databaseUrl);
  } catch {
    failInvalid(
      "DATABASE_URL",
      "is invalid; use a postgresql:// or postgres:// URL with host, database, username, and password.",
    );
  }

  if (parsed.protocol !== "postgresql:" && parsed.protocol !== "postgres:") {
    failInvalid(
      "DATABASE_URL",
      "must use the postgresql:// or postgres:// protocol.",
    );
  }
  if (
    parsed.hostname.length === 0 ||
    parsed.pathname.length <= 1 ||
    parsed.username.length === 0 ||
    parsed.password.length === 0
  ) {
    failInvalid(
      "DATABASE_URL",
      "must include a host, database name, username, and password.",
    );
  }

  let username: string;
  let password: string;
  try {
    username = decodeURIComponent(parsed.username);
    password = decodeURIComponent(parsed.password);
  } catch {
    failInvalid(
      "DATABASE_URL",
      "contains invalid percent-encoding in its credentials; recreate the URL safely.",
    );
  }

  const hasPlaceholderCredential =
    isPlaceholder(username) || isPlaceholder(password);
  if (hasPlaceholderCredential && environment !== "production") {
    failInvalid(
      "DATABASE_URL",
      "contains placeholder credentials; replace the example username and password.",
    );
  }

  if (environment !== "production") {
    return databaseUrl;
  }

  const sslModes = parsed.searchParams
    .getAll("sslmode")
    .map((value) => value.toLowerCase());
  const sslFlags = parsed.searchParams
    .getAll("ssl")
    .map((value) => value.toLowerCase());
  if (sslModes.length > 1 || sslFlags.length > 1) {
    throw new UnsafeProductionConfigError(
      "DATABASE_URL",
      "DATABASE_URL is unsafe for production; specify sslmode or ssl at most once.",
    );
  }

  const sslMode = sslModes[0];
  const sslFlag = sslFlags[0];
  const tlsEnabled =
    sslMode === "require" ||
    sslMode === "verify-ca" ||
    sslMode === "verify-full" ||
    sslFlag === "true";
  const tlsDisabled = sslMode === "disable" || sslFlag === "false";

  if (
    isLocalHostname(parsed.hostname) ||
    hasPlaceholderCredential ||
    !tlsEnabled ||
    tlsDisabled
  ) {
    throw new UnsafeProductionConfigError(
      "DATABASE_URL",
      "DATABASE_URL is unsafe for production; use a non-local host, non-placeholder credentials, and sslmode=require, verify-ca, or verify-full.",
    );
  }

  return databaseUrl;
}
// END_BLOCK_VALIDATE_DATABASE_URL

// START_BLOCK_VALIDATE_SECRET_REFERENCES
function validateSecretReferences(
  record: Record<string, unknown>,
): ServerSecretReferences {
  const references: Partial<Record<ServerSecretReferenceEnvVar, string>> = {};

  for (const field of SERVER_SECRET_REFERENCE_ENV_VARS) {
    const value = record[field];
    if (value === undefined) {
      continue;
    }
    if (typeof value === "string" && value !== value.trim()) {
      failInvalid(
        field,
        "is invalid; remove surrounding whitespace from the secret-manager reference.",
      );
    }
    const reference = readRequiredString(
      { [field]: value },
      field,
      "is present but empty; provide a non-placeholder secret-manager reference or unset it.",
    );
    if (
      reference.length < 8 ||
      reference.length > 512 ||
      /\s/.test(reference) ||
      isPlaceholder(reference)
    ) {
      failInvalid(
        field,
        "is invalid; provide a non-placeholder secret-manager reference without whitespace or unset it.",
      );
    }
    references[field] = reference;
  }

  return Object.freeze(references);
}
// END_BLOCK_VALIDATE_SECRET_REFERENCES

function logMarker(marker: string, message: string): void {
  console.info(`${marker} ${message}`);
}

// START_CONTRACT: createPublicRuntimeConfig
// INPUTS: Only environment, logLevel, and businessTimeZone; extra keys are rejected at type and runtime boundaries.
// OUTPUTS: Frozen branded PublicRuntimeConfig with no database URL, password, token, or secret reference.
// ERRORS: InvalidRuntimeConfigError or UnsafeProductionConfigError with an actionable field name.
// END_CONTRACT: createPublicRuntimeConfig
// START_BLOCK_VALIDATE_PUBLIC_CONFIG
export function createPublicRuntimeConfig<
  const TInput extends PublicRuntimeConfigInput,
>(
  input: TInput & NoExtraPublicConfigKeys<TInput>,
): PublicRuntimeConfig {
  const record = requireRecord(input, "publicConfig");
  const ownKeys = Object.getOwnPropertyNames(record);
  const unknownKey = ownKeys.find(
    (key) =>
      !(PUBLIC_RUNTIME_CONFIG_KEYS as readonly string[]).includes(key),
  );
  if (unknownKey !== undefined || Object.getOwnPropertySymbols(record).length > 0) {
    const safeKey =
      unknownKey !== undefined && /^[A-Za-z_][A-Za-z0-9_]*$/.test(unknownKey)
        ? ` ${unknownKey}`
        : "";
    failInvalid(
      "publicConfig",
      `cannot include${safeKey || " unsupported fields"}; pass only environment, logLevel, and businessTimeZone.`,
    );
  }

  const environment = validateEnvironment(record.environment);
  const logLevel = validateLogLevel(record.logLevel, environment);
  const businessTimeZone = validateBusinessTimeZone(record.businessTimeZone);
// END_BLOCK_VALIDATE_PUBLIC_CONFIG

// START_BLOCK_CREATE_PUBLIC_CONFIG
  const config = {
    environment,
    logLevel,
    businessTimeZone,
  } as PublicRuntimeConfig;
  Object.defineProperty(config, publicRuntimeConfigBrand, { value: true });
  return Object.freeze(config);
}
// END_BLOCK_CREATE_PUBLIC_CONFIG

// START_CONTRACT: loadRuntimeConfig
// INPUTS: Environment map containing required NODE_ENV, LOG_LEVEL, BUSINESS_TIME_ZONE, and DATABASE_URL values.
// OUTPUTS: Frozen ServerRuntimeConfig; its publicConfig is safe for non-server consumers.
// ERRORS: Typed actionable errors; production rejects local/placeholder/TLS-disabled database settings and debug logging.
// END_CONTRACT: loadRuntimeConfig
// START_BLOCK_VALIDATE_ENV
export function loadRuntimeConfig(
  env: RuntimeEnvironmentVariables = process.env,
): ServerRuntimeConfig {
  const record = requireRecord(env, "environment");
  const environment = validateEnvironment(record.NODE_ENV);
  const logLevel = validateLogLevel(record.LOG_LEVEL, environment);
  const businessTimeZone = validateBusinessTimeZone(
    record.BUSINESS_TIME_ZONE,
  );
  const databaseUrl = validateDatabaseUrl(record.DATABASE_URL, environment);
  const secretRefs = validateSecretReferences(record);
  const publicConfig = createPublicRuntimeConfig({
    environment,
    logLevel,
    businessTimeZone,
  });
  logMarker(
    RUNTIME_TOOLING_LOG_MARKERS.validateEnvironment,
    "Environment configuration validated.",
  );
// END_BLOCK_VALIDATE_ENV

// START_BLOCK_CREATE_RUNTIME_CONFIG
  const config = {
    publicConfig,
    databaseUrl,
    secretRefs,
  } as ServerRuntimeConfig;
  Object.defineProperty(config, serverRuntimeConfigBrand, { value: true });
  Object.freeze(config);
  return config;
}
// END_BLOCK_CREATE_RUNTIME_CONFIG

function isServerRuntimeConfig(
  config: ServerRuntimeConfig | PublicRuntimeConfig,
): config is ServerRuntimeConfig {
  return (
    (config as Partial<ServerRuntimeConfig>)[serverRuntimeConfigBrand] === true
  );
}

function resolveStartedAt(value: Date | string | undefined): string {
  if (value === undefined) {
    return new Date().toISOString();
  }
  if (!(value instanceof Date) && typeof value !== "string") {
    failInvalid(
      "options.now",
      "is invalid; provide a valid Date or ISO date-time string.",
    );
  }
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) {
    failInvalid(
      "options.now",
      "is invalid; provide a valid Date or ISO date-time string.",
    );
  }
  return date.toISOString();
}

function resolveVersions(value: RuntimeVersions | undefined): RuntimeVersions {
  const versions = value ?? {
    bun: typeof Bun === "undefined" ? "unknown" : Bun.version,
    node: process.versions.node ?? "unknown",
    runtime: RUNTIME_TOOLING_VERSION,
  };
  const record = requireRecord(versions, "options.versions");
  const bun = readRequiredString(
    record,
    "bun",
    "is required in options.versions.",
  );
  const node = readRequiredString(
    record,
    "node",
    "is required in options.versions.",
  );
  const runtime = readRequiredString(
    record,
    "runtime",
    "is required in options.versions.",
  );
  return Object.freeze({ bun, node, runtime });
}

function resolveCorrelationId(value: string | undefined): string {
  if (value === undefined) {
    return crypto.randomUUID();
  }
  if (typeof value !== "string" || !CORRELATION_ID_PATTERN.test(value)) {
    failInvalid(
      "options.correlationId",
      "is invalid; use 1-128 letters, numbers, dots, underscores, colons, or hyphens.",
    );
  }
  return value;
}

// START_CONTRACT: createAppContext
// INPUTS: Validated server or public runtime config plus optional deterministic clock, versions, and correlation ID.
// OUTPUTS: Frozen AppContext containing public config, environment, versions, timezone, startedAt, and correlation support.
// ERRORS: Typed validation errors for malformed deterministic options; server-only values are never copied or logged.
// END_CONTRACT: createAppContext
// START_BLOCK_CREATE_CONTEXT
export function createAppContext(
  config: ServerRuntimeConfig | PublicRuntimeConfig,
  options: CreateAppContextOptions = {},
): AppContext {
  if (config === null || typeof config !== "object") {
    failInvalid("config", "must be a validated runtime config.");
  }
  const optionRecord = requireRecord(options, "options");
  const source = isServerRuntimeConfig(config)
    ? config.publicConfig
    : config;
  const publicConfig = createPublicRuntimeConfig({
    environment: source.environment,
    logLevel: source.logLevel,
    businessTimeZone: source.businessTimeZone,
  });
  const startedAt = resolveStartedAt(
    optionRecord.now as Date | string | undefined,
  );
  const versions = resolveVersions(
    optionRecord.versions as RuntimeVersions | undefined,
  );
  const currentId = resolveCorrelationId(
    optionRecord.correlationId as string | undefined,
  );
  const correlation: CorrelationSupport = Object.freeze({
    headerName: "x-correlation-id",
    currentId,
    createId: () => crypto.randomUUID(),
  });

  const context: AppContext = Object.freeze({
    config: publicConfig,
    environment: publicConfig.environment,
    versions,
    timezone: publicConfig.businessTimeZone,
    startedAt,
    correlation,
  });
  logMarker(
    RUNTIME_TOOLING_LOG_MARKERS.createContext,
    "Public application context created.",
  );
  return context;
}
// END_BLOCK_CREATE_CONTEXT

// START_CONTRACT: defineModule
// INPUTS: Module id, display name, purpose, and dependency id list.
// OUTPUTS: Frozen descriptor preserving all supplied descriptor values.
// ERRORS: InvalidRuntimeConfigError identifies malformed ids, text, or duplicate dependencies.
// END_CONTRACT: defineModule
// START_BLOCK_VALIDATE_MODULE
export function defineModule<
  const TId extends string,
  const TDependencies extends readonly string[],
>(
  descriptor: ModuleDescriptor<TId, TDependencies>,
): ModuleDescriptor<TId, Readonly<TDependencies>> {
  const record = requireRecord(descriptor, "module");
  const id = readRequiredString(
    record,
    "id",
    "is required; use an id such as M-RUNTIME.",
  );
  if (record.id !== id || !MODULE_ID_PATTERN.test(id)) {
    failInvalid(
      "module.id",
      "is invalid; use M- followed by letters, numbers, underscores, or hyphens.",
    );
  }

  const name = readRequiredString(
    record,
    "name",
    "is required; provide a non-empty module name.",
  );
  if (name.length > 100 || /[\u0000-\u001f\u007f]/.test(name)) {
    failInvalid(
      "module.name",
      "is invalid; use at most 100 characters without control characters.",
    );
  }

  const purpose = readRequiredString(
    record,
    "purpose",
    "is required; provide a non-empty module purpose.",
  );
  if (purpose.length > 500 || /[\u0000-\u001f\u007f]/.test(purpose)) {
    failInvalid(
      "module.purpose",
      "is invalid; use at most 500 characters without control characters.",
    );
  }

  const dependencies = record.dependsOn;
  if (!Array.isArray(dependencies)) {
    failInvalid(
      "module.dependsOn",
      "is required; provide an array of module ids.",
    );
  }
  const seen = new Set<string>();
  for (const dependency of dependencies) {
    if (
      typeof dependency !== "string" ||
      !MODULE_ID_PATTERN.test(dependency)
    ) {
      failInvalid(
        "module.dependsOn",
        "contains an invalid id; use M- followed by letters, numbers, underscores, or hyphens.",
      );
    }
    if (seen.has(dependency)) {
      failInvalid(
        "module.dependsOn",
        "contains a duplicate module id; list each dependency once.",
      );
    }
    seen.add(dependency);
  }
// END_BLOCK_VALIDATE_MODULE

// START_BLOCK_CREATE_MODULE
  return Object.freeze({
    id,
    name: record.name as string,
    purpose: record.purpose as string,
    dependsOn: Object.freeze([...dependencies]),
  }) as ModuleDescriptor<TId, Readonly<TDependencies>>;
}
// END_BLOCK_CREATE_MODULE
