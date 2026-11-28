import { describe, expect, test } from "bun:test";

import {
  InvalidRuntimeConfigError,
  RuntimeConfigError,
  UnsafeProductionConfigError,
  createAppContext,
  createPublicRuntimeConfig,
  defineModule,
  loadRuntimeConfig,
} from "./index";
import type {
  PublicRuntimeConfigInput,
  RuntimeEnvironmentVariables,
} from "./index";

const DUMMY_DATABASE_URL =
  "postgresql://runtime_test_user:not-a-real-password@db.example.test:5432/sup_test?sslmode=require";
const EXAMPLE_DATABASE_CREDENTIALS =
  "postgresql://replace-with-local-user:replace-with-local-password@db.example.test:5432/sup_local?sslmode=require";
const EXAMPLE_SECRET_REFERENCES = {
  SESSION_SECRET_REF: "vault://replace-with-session-secret-path",
  ENCRYPTION_KEY_REF: "vault://replace-with-encryption-key-path",
  OBJECT_STORAGE_SECRET_ACCESS_KEY_REF:
    "vault://replace-with-object-storage-key-path",
} as const;

function validEnvironment(
  overrides: RuntimeEnvironmentVariables = {},
): RuntimeEnvironmentVariables {
  return {
    NODE_ENV: "test",
    LOG_LEVEL: "info",
    BUSINESS_TIME_ZONE: "Europe/Moscow",
    DATABASE_URL: DUMMY_DATABASE_URL,
    ...overrides,
  };
}

const PUBLIC_CONFIG_INPUT: PublicRuntimeConfigInput = {
  environment: "test",
  logLevel: "info",
  businessTimeZone: "Europe/Moscow",
};

function captureRuntimeError(operation: () => unknown): RuntimeConfigError {
  try {
    operation();
  } catch (error) {
    expect(error).toBeInstanceOf(RuntimeConfigError);
    return error as RuntimeConfigError;
  }
  throw new Error("Expected a RuntimeConfigError.");
}

function captureRuntimeLogs<T>(operation: () => T): {
  result: T;
  messages: string[];
} {
  const messages: string[] = [];
  const originalInfo = console.info;
  console.info = (...values: unknown[]): void => {
    messages.push(values.map(String).join(" "));
  };
  try {
    return { result: operation(), messages };
  } finally {
    console.info = originalInfo;
  }
}

function expectSingleRuntimeBrand(value: object): symbol {
  const brands = Object.getOwnPropertySymbols(value);
  expect(brands).toHaveLength(1);
  const brand = brands[0];
  if (brand === undefined) {
    throw new Error("Expected a runtime config brand symbol.");
  }
  expect(typeof brand).toBe("symbol");
  expect(Reflect.get(value, brand)).toBe(true);
  return brand;
}

describe("RuntimeTooling", () => {
  test("a valid environment creates secret-free context metadata", () => {
    const { result, messages } = captureRuntimeLogs(() => {
      const runtime = loadRuntimeConfig(validEnvironment());
      return createAppContext(runtime, {
        now: "2026-01-02T03:04:05.000Z",
        versions: {
          bun: "test-bun-version",
          node: "test-node-version",
          runtime: "test-runtime-version",
        },
        correlationId: "test-correlation-id",
      });
    });

    expect(result.environment).toBe("test");
    expect(result.timezone).toBe("Europe/Moscow");
    expect(result.startedAt).toBe("2026-01-02T03:04:05.000Z");
    expect(result.versions).toEqual({
      bun: "test-bun-version",
      node: "test-node-version",
      runtime: "test-runtime-version",
    });
    expect(result.correlation.headerName).toBe("x-correlation-id");
    expect(result.correlation.currentId).toBe("test-correlation-id");
    expect(result.correlation.createId()).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.config)).toBe(true);
    expect(Object.isFrozen(result.versions)).toBe(true);
    expect(Object.isFrozen(result.correlation)).toBe(true);

    const serializedContext = JSON.stringify(result);
    expect(serializedContext).not.toContain(DUMMY_DATABASE_URL);
    expect(serializedContext).not.toContain("not-a-real-password");
    expect(serializedContext).not.toContain("databaseUrl");
    expect(serializedContext).not.toContain("secretRefs");

    expect(messages).toContain(
      "[RuntimeTooling][loadRuntimeConfig][BLOCK_VALIDATE_ENV] Environment configuration validated.",
    );
    expect(messages).toContain(
      "[RuntimeTooling][createAppContext][BLOCK_CREATE_CONTEXT] Public application context created.",
    );
    expect(messages.join("\n")).not.toContain(DUMMY_DATABASE_URL);
    expect(messages.join("\n")).not.toContain("not-a-real-password");
  });

  test("runtime configs retain distinct real symbol brands", () => {
    const publicConfig = createPublicRuntimeConfig(PUBLIC_CONFIG_INPUT);
    const serverConfig = loadRuntimeConfig(validEnvironment());
    const serverContext = createAppContext(serverConfig);
    const publicContext = createAppContext(publicConfig);

    const publicBrand = expectSingleRuntimeBrand(publicConfig);
    const serverBrand = expectSingleRuntimeBrand(serverConfig);
    expect(serverBrand).not.toBe(publicBrand);
    expect(expectSingleRuntimeBrand(serverConfig.publicConfig)).toBe(
      publicBrand,
    );
    expect(expectSingleRuntimeBrand(serverContext.config)).toBe(publicBrand);
    expect(expectSingleRuntimeBrand(publicContext.config)).toBe(publicBrand);
    expect(Object.getOwnPropertySymbols(serverContext)).toHaveLength(0);
    expect(Object.getOwnPropertySymbols(publicContext)).toHaveLength(0);
  });

  test("a missing DATABASE_URL fails with an actionable typed error", () => {
    const environment: Record<string, string | undefined> = {
      ...validEnvironment(),
    };
    delete environment.DATABASE_URL;

    const error = captureRuntimeError(() => loadRuntimeConfig(environment));

    expect(error).toBeInstanceOf(InvalidRuntimeConfigError);
    expect(error.code).toBe("RUNTIMETOOLING_INVALID_INPUT");
    expect(error.field).toBe("DATABASE_URL");
    expect(error.message).toContain("DATABASE_URL");
    expect(error.message).toContain("PostgreSQL connection URL");
  });

  test("invalid required configuration fails with typed field errors", () => {
    const invalidCases = [
      {
        field: "NODE_ENV",
        overrides: { NODE_ENV: "invalid" },
      },
      {
        field: "LOG_LEVEL",
        overrides: { LOG_LEVEL: "verbose" },
      },
      {
        field: "BUSINESS_TIME_ZONE",
        overrides: { BUSINESS_TIME_ZONE: "Not/A_Time_Zone" },
      },
      {
        field: "DATABASE_URL",
        overrides: { DATABASE_URL: "https://db.example.test/sup" },
      },
    ] as const;

    for (const invalidCase of invalidCases) {
      const error = captureRuntimeError(() =>
        loadRuntimeConfig(validEnvironment(invalidCase.overrides)),
      );
      expect(error).toBeInstanceOf(InvalidRuntimeConfigError);
      expect(error.code).toBe("RUNTIMETOOLING_INVALID_INPUT");
      expect(error.field).toBe(invalidCase.field);
    }
  });

  test("production rejects unsafe defaults with a policy error", () => {
    const productionEnvironment = validEnvironment({
      NODE_ENV: "production",
      DATABASE_URL:
        "postgresql://runtime_user:not-a-real-password@localhost:5432/sup?sslmode=require",
    });

    const databaseError = captureRuntimeError(() =>
      loadRuntimeConfig(productionEnvironment),
    );
    expect(databaseError).toBeInstanceOf(UnsafeProductionConfigError);
    expect(databaseError.code).toBe("RUNTIMETOOLING_POLICY_VIOLATION");
    expect(databaseError.field).toBe("DATABASE_URL");

    const loggingError = captureRuntimeError(() =>
      loadRuntimeConfig(
        validEnvironment({
          NODE_ENV: "production",
          LOG_LEVEL: "debug",
        }),
      ),
    );
    expect(loggingError).toBeInstanceOf(UnsafeProductionConfigError);
    expect(loggingError.field).toBe("LOG_LEVEL");

    const tlsError = captureRuntimeError(() =>
      loadRuntimeConfig(
        validEnvironment({
          NODE_ENV: "production",
          DATABASE_URL:
            "postgresql://runtime_user:not-a-real-password@db.example.test:5432/sup?sslmode=disable",
        }),
      ),
    );
    expect(tlsError).toBeInstanceOf(UnsafeProductionConfigError);
    expect(tlsError.field).toBe("DATABASE_URL");
  });

  test("production rejects duplicate TLS query parameters", () => {
    const duplicateTlsUrls = [
      "postgresql://runtime_user:not-a-real-password@db.example.test:5432/sup?sslmode=require&sslmode=disable",
      "postgresql://runtime_user:not-a-real-password@db.example.test:5432/sup?ssl=true&ssl=false",
    ];

    for (const databaseUrl of duplicateTlsUrls) {
      const error = captureRuntimeError(() =>
        loadRuntimeConfig(
          validEnvironment({
            NODE_ENV: "production",
            DATABASE_URL: databaseUrl,
          }),
        ),
      );
      expect(error).toBeInstanceOf(UnsafeProductionConfigError);
      expect(error.code).toBe("RUNTIMETOOLING_POLICY_VIOLATION");
      expect(error.field).toBe("DATABASE_URL");
      expect(error.message).toContain("at most once");
    }
  });

  test("replace-with database credentials are rejected", () => {
    for (const environment of ["development", "production"] as const) {
      const error = captureRuntimeError(() =>
        loadRuntimeConfig(
          validEnvironment({
            NODE_ENV: environment,
            DATABASE_URL: EXAMPLE_DATABASE_CREDENTIALS,
          }),
        ),
      );
      expect(error).toBeInstanceOf(
        environment === "production"
          ? UnsafeProductionConfigError
          : InvalidRuntimeConfigError,
      );
      expect(error.field).toBe("DATABASE_URL");
      expect(error.message).toContain("placeholder credentials");
    }
  });

  test("replace-with secret references from .env.example are rejected", () => {
    for (const [field, reference] of Object.entries(
      EXAMPLE_SECRET_REFERENCES,
    )) {
      const error = captureRuntimeError(() =>
        loadRuntimeConfig(validEnvironment({ [field]: reference })),
      );
      expect(error).toBeInstanceOf(InvalidRuntimeConfigError);
      expect(error.code).toBe("RUNTIMETOOLING_INVALID_INPUT");
      expect(error.field).toBe(field);
    }
  });

  test("optional secret references are validated without becoming public", () => {
    const runtime = loadRuntimeConfig(
      validEnvironment({
        SESSION_SECRET_REF: "vault://runtime-test/session",
      }),
    );
    expect(runtime.secretRefs.SESSION_SECRET_REF).toBe(
      "vault://runtime-test/session",
    );
    expect(JSON.stringify(runtime.publicConfig)).not.toContain(
      "vault://runtime-test/session",
    );

    const error = captureRuntimeError(() =>
      loadRuntimeConfig(
        validEnvironment({
          SESSION_SECRET_REF: "replace-me",
        }),
      ),
    );
    expect(error).toBeInstanceOf(InvalidRuntimeConfigError);
    expect(error.field).toBe("SESSION_SECRET_REF");
  });

  test("public config contains no server-only values and rejects extras", () => {
    const publicConfig = createPublicRuntimeConfig(PUBLIC_CONFIG_INPUT);

    expect(Object.keys(publicConfig)).toEqual([
      "environment",
      "logLevel",
      "businessTimeZone",
    ]);
    expect("DATABASE_URL" in publicConfig).toBe(false);
    expect("databaseUrl" in publicConfig).toBe(false);
    expect("password" in publicConfig).toBe(false);
    expect("token" in publicConfig).toBe(false);
    expect("secretRefs" in publicConfig).toBe(false);
    expect(JSON.stringify(publicConfig)).not.toContain(DUMMY_DATABASE_URL);

    const unsafeInput = {
      ...PUBLIC_CONFIG_INPUT,
      DATABASE_URL: DUMMY_DATABASE_URL,
    };
    const error = captureRuntimeError(() =>
      createPublicRuntimeConfig(unsafeInput as never),
    );
    expect(error).toBeInstanceOf(InvalidRuntimeConfigError);
    expect(error.field).toBe("publicConfig");
    expect(error.message).toContain("DATABASE_URL");
  });

  test("the public config factory rejects server-only keys at compile time", () => {
    if (false) {
      const unsafeInput = {
        ...PUBLIC_CONFIG_INPUT,
        DATABASE_URL: DUMMY_DATABASE_URL,
      };
      // @ts-expect-error Public runtime config cannot structurally carry DATABASE_URL.
      createPublicRuntimeConfig(unsafeInput);
    }
  });

  test("defineModule preserves a typed descriptor and freezes it", () => {
    const descriptor = {
      id: "M-EXAMPLE",
      name: "Example Module",
      purpose: "Demonstrate typed module registration.",
      dependsOn: ["M-001"],
    } as const;

    const defined = defineModule(descriptor);

    expect(defined).toEqual(descriptor);
    expect(defined.id).toBe("M-EXAMPLE");
    expect(defined.dependsOn).toEqual(["M-001"]);
    expect(Object.isFrozen(defined)).toBe(true);
    expect(Object.isFrozen(defined.dependsOn)).toBe(true);
  });

  test("defineModule returns readonly dependencies for mutable input", () => {
    const dependencies = ["M-001"];
    const defined = defineModule({
      id: "M-EXAMPLE",
      name: "Example Module",
      purpose: "Demonstrate readonly dependency inference.",
      dependsOn: dependencies,
    });

    dependencies.push("M-002");
    expect(defined.dependsOn).not.toBe(dependencies);
    expect(defined.dependsOn).toEqual(["M-001"]);
    expect(Object.isFrozen(defined.dependsOn)).toBe(true);

    if (false) {
      // @ts-expect-error Returned dependencies are readonly even for mutable input.
      defined.dependsOn.push("M-003");
    }
  });

  test("defineModule reports malformed descriptors with a typed error", () => {
    const error = captureRuntimeError(() =>
      defineModule({
        id: "invalid-id",
        name: "Invalid Module",
        purpose: "Exercise descriptor validation.",
        dependsOn: [],
      }),
    );

    expect(error).toBeInstanceOf(InvalidRuntimeConfigError);
    expect(error.code).toBe("RUNTIMETOOLING_INVALID_INPUT");
    expect(error.field).toBe("module.id");
  });
});
