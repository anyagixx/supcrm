import { describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { z } from "zod";
import {
  createAppContext,
  createPublicRuntimeConfig,
  loadRuntimeConfig,
} from "@sup/runtime";
import type { Clock, PgClient } from "@sup/data/foundation";
import {
  SessionService,
  createIdentityAccess,
  createInMemoryIdentityRepository,
  type AuthenticatedSession,
  type IdentityAccess,
} from "@sup/domain/identity";
import {
  API_REALTIME_LOG_MARKERS,
  ApiRealtimeError,
  ErrorEnvelopeSchema,
  IssuedSessionDtoSchema,
  SseHub,
  applySecurityHeaders,
  assertExpectedVersion,
  bearerAuthenticationMiddleware,
  correlationMiddleware,
  createAuthorizationMiddleware,
  createCompositionRoot,
  createHttpServer,
  createErrorEnvelope,
  createIdempotencyMiddleware,
  InMemoryIdempotencyStore,
  MAX_JSON_BODY_BYTES,
  requestCorrelationId,
  requireExpectedVersionMiddleware,
  securityHeadersMiddleware,
  STABLE_API_ERROR_CODES,
  toHttpError,
  validateJsonBody,
  type ApiEnv,
  type ErrorEnvelope,
  type IssuedSessionDto,
  type PgPoolFactory,
} from "./index";

const FIXED_NOW = Date.parse("2026-11-28T00:00:00.000Z");
const PASSWORD_HASH = "$argon2id$fixture$valid";
const TEST_PASSWORD = "correct-password";

function createFixture(options: { readonly ready?: boolean } = {}) {
  let currentTime = FIXED_NOW;
  const clock: Clock = { now: () => new Date(currentTime) };
  const repository = createInMemoryIdentityRepository({
    users: [
      {
        id: "alice",
        kind: "internal",
        employerId: "tenant-a",
        login: "alice",
        passwordHash: PASSWORD_HASH,
        roles: ["administrator"],
        permissions: ["task:read", "task:update", "project:read", "payroll:read", "rate:read"],
        projectAssignments: [{ projectId: "project-a", scopes: ["manager"] }],
      },
      {
        id: "bob",
        kind: "internal",
        employerId: "tenant-b",
        login: "bob",
        passwordHash: PASSWORD_HASH,
        roles: ["administrator"],
        permissions: ["task:read", "task:update", "project:read"],
        projectAssignments: [{ projectId: "project-b", scopes: ["manager"] }],
      },
      {
        id: "carol",
        kind: "internal",
        employerId: "tenant-a",
        login: "carol",
        passwordHash: PASSWORD_HASH,
        roles: ["administrator"],
        permissions: ["task:read", "task:update", "project:read"],
        projectAssignments: [{ projectId: "project-a", scopes: ["manager"] }],
      },
      {
        id: "viewer",
        kind: "internal",
        employerId: "tenant-a",
        login: "viewer",
        passwordHash: PASSWORD_HASH,
        roles: ["viewer"],
        permissions: ["task:read", "project:read"],
        projectAssignments: [{ projectId: "project-a", scopes: ["member"] }],
      },
    ],
    resources: [
      {
        kind: "project",
        id: "project-a",
        employerId: "tenant-a",
      },
      {
        kind: "project",
        id: "project-b",
        employerId: "tenant-b",
      },
      {
        kind: "task",
        id: "task-a",
        employerId: "tenant-a",
        projectId: "project-a",
        responsibleId: "alice",
      },
      {
        kind: "task",
        id: "task-b",
        employerId: "tenant-b",
        projectId: "project-b",
        responsibleId: "bob",
      },
    ],
  });
  const baseAccess = createIdentityAccess({
    repository,
    clock,
    logger: { info: () => undefined },
    passwordVerifier: async (encodedHash, password) =>
      encodedHash === PASSWORD_HASH && password === TEST_PASSWORD,
  });
  let authenticationCalls = 0;
  let rotationCalls = 0;
  let revokeCalls = 0;
  const identityAccess: IdentityAccess = {
    ...baseAccess,
    authenticate: async (input) => {
      authenticationCalls += 1;
      return baseAccess.authenticate(input);
    },
    rotateSession: async (input) => {
      rotationCalls += 1;
      return baseAccess.rotateSession(input);
    },
    revokeSession: async (input) => {
      revokeCalls += 1;
      return baseAccess.revokeSession(input);
    },
  };
  const sessionService = new SessionService(identityAccess);
  const messages: string[] = [];
  const logger = { info: (message: string) => messages.push(message) };
  const appContext = createAppContext(
    createPublicRuntimeConfig({
      environment: "test",
      logLevel: "error",
      businessTimeZone: "UTC",
    }),
    { now: new Date(FIXED_NOW), correlationId: "fixture-startup" },
  );
  const sseHub = new SseHub(logger);
  const idempotencyStore = new InMemoryIdempotencyStore();
  const app = createHttpServer({
    identityAccess,
    appContext,
    logger,
    sseHub,
    idempotencyStore,
    readinessCheck: () => options.ready ?? true,
  });

  return {
    app,
    appContext,
    clock,
    identityAccess,
    logger,
    messages,
    repository,
    sessionService,
    sseHub,
    idempotencyStore,
    get authenticationCalls() {
      return authenticationCalls;
    },
    get rotationCalls() {
      return rotationCalls;
    },
    get revokeCalls() {
      return revokeCalls;
    },
    setNow: (time: number) => {
      currentTime = time;
    },
    login: (
      login = "alice",
      password = TEST_PASSWORD,
      employerId = "tenant-a",
    ) => sessionService.create({
      kind: "internal",
      employerId,
      login,
      password,
    }),
    cleanup: async () => {
      await sseHub.close();
      idempotencyStore.close();
    },
  };
}

function bearerHeaders(
  session: { readonly token: string },
  csrfToken?: string,
): Record<string, string> {
  return {
    authorization: `Bearer ${session.token}`,
    ...(csrfToken === undefined ? {} : { "x-csrf-token": csrfToken }),
  };
}

function currentSessionUrl(resourceId = "task-a"): string {
  return `/v1/session?permission=task:read&resourceKind=task&resourceId=${resourceId}`;
}

function sseUrl(resourceId = "task-a"): string {
  return `/v1/events?permission=task:read&resourceKind=task&resourceId=${resourceId}`;
}

function installTestErrorHandler(app: Hono<ApiEnv>): void {
  app.onError((error, c) => {
    const mapped = toHttpError(error);
    const correlationId = requestCorrelationId(c);
    c.set("correlationId", correlationId);
    applySecurityHeaders(c);
    c.header("x-correlation-id", correlationId);
    return c.json(
      createErrorEnvelope(mapped, correlationId),
      mapped.status as ContentfulStatusCode,
    );
  });
}

const mutationBodySchema = z.object({
  title: z.string().min(1).max(80),
});

function createMutationHarness(
  fixture: ReturnType<typeof createFixture>,
  currentVersion: bigint,
  delayMs = 0,
) {
  let mutations = 0;
  const app = new Hono<ApiEnv>();
  installTestErrorHandler(app);
  app.use("*", securityHeadersMiddleware(), correlationMiddleware(fixture.appContext));
  app.use("*", bearerAuthenticationMiddleware);
  app.use("*", createAuthorizationMiddleware({
    sessionService: fixture.sessionService,
    permission: "task:update",
    resource: { kind: "task", id: "task-a" },
  }));
  app.use("*", requireExpectedVersionMiddleware());
  app.use("*", validateJsonBody(mutationBodySchema, fixture.logger));
  app.use("*", createIdempotencyMiddleware(fixture.idempotencyStore));
  app.post("/v1/tasks/task-a", async (c) => {
    assertExpectedVersion(currentVersion, c.get("expectedVersion"));
    if (delayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
    const body = c.get("validatedJson") as { title: string };
    mutations += 1;
    return c.json({
      id: "task-a",
      title: body.title,
      version: Number(currentVersion) + 1,
    }, 200);
  });
  return {
    app,
    get mutations() {
      return mutations;
    },
  };
}

async function mutationRequest(
  app: Hono<ApiEnv>,
  session: AuthenticatedSession,
  input: {
    readonly key: string;
    readonly body: { readonly title: string };
    readonly version?: string;
  },
): Promise<Response> {
  return await app.request("/v1/tasks/task-a", {
    method: "POST",
    headers: {
      ...bearerHeaders(session, session.csrfToken),
      "content-type": "application/json",
      "idempotency-key": input.key,
      "if-match": input.version ?? "1",
      "x-correlation-id": "mutation-correlation",
    },
    body: JSON.stringify(input.body),
  });
}

function createFrameReader(response: Response) {
  if (response.body === null) {
    throw new Error("Expected an SSE response body.");
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffered = "";
  return {
    readFrame: async (): Promise<string> => {
      while (!buffered.includes("\n\n")) {
        const chunk = await reader.read();
        if (chunk.done) {
          return buffered;
        }
        buffered += decoder.decode(chunk.value, { stream: true });
      }
      const boundary = buffered.indexOf("\n\n");
      const frame = buffered.slice(0, boundary);
      buffered = buffered.slice(boundary + 2);
      return frame;
    },
    close: async () => {
      await reader.cancel();
      await new Promise((resolve) => setTimeout(resolve, 0));
    },
  };
}

describe("M-007 HTTP server", () => {
  test("documents probes, correlation, security headers and OpenAPI components", async () => {
    const fixture = createFixture();
    try {
      const health = await fixture.app.request("/health", {
        headers: { "x-correlation-id": "health-correlation" },
      });
      expect(health.status).toBe(200);
      expect(health.headers.get("x-correlation-id")).toBe("health-correlation");
      expect(health.headers.get("x-content-type-options")).toBe("nosniff");
      expect(health.headers.get("x-frame-options")).toBe("DENY");
      expect(health.headers.get("content-security-policy")).toContain("default-src 'none'");
      expect(health.headers.get("cache-control")).toBe("no-store");
      expect(await health.json()).toEqual({ status: "ok" });

      const ready = await fixture.app.request("/ready");
      expect(ready.status).toBe(200);
      expect(await ready.json()).toEqual({ status: "ready" });

      const openapiResponse = await fixture.app.request("/openapi.json");
      expect(openapiResponse.status).toBe(200);
      const document = await openapiResponse.json() as {
        paths: Record<string, {
          post?: {
            description?: string;
            parameters?: readonly { name: string; required?: boolean }[];
            responses: Record<string, {
              headers?: Record<string, unknown>;
            }>;
          };
        }>;
        components: {
          schemas: Record<string, {
            description?: string;
            properties?: {
              error?: {
                properties?: {
                  code?: { enum?: string[]; description?: string };
                };
              };
            };
          }>;
          securitySchemes: Record<string, unknown>;
        };
      };
      expect(document.paths["/health"]).toBeDefined();
      expect(document.paths["/ready"]).toBeDefined();
      const loginOperation = document.paths["/v1/session/login"]?.post;
      const rotateOperation = document.paths["/v1/session/rotate"]?.post;
      const logoutOperation = document.paths["/v1/session/logout"]?.post;
      expect(loginOperation?.responses["200"]?.headers)
        .toHaveProperty("x-correlation-id");
      expect(loginOperation?.parameters).toEqual(expect.arrayContaining([
        expect.objectContaining({ name: "Idempotency-Key", required: true }),
      ]));
      expect(rotateOperation).toBeDefined();
      expect(logoutOperation).toBeDefined();
      expect(rotateOperation?.description).toContain("no resource version");
      expect(rotateOperation?.description).toContain("replays the replacement tokens");
      expect(rotateOperation?.parameters).toEqual(expect.arrayContaining([
        expect.objectContaining({ name: "X-CSRF-Token", required: true }),
        expect.objectContaining({ name: "Idempotency-Key", required: true }),
      ]));
      expect(rotateOperation?.parameters?.some(
        (parameter) => parameter.name.toLowerCase() === "if-match",
      )).toBe(false);
      expect(rotateOperation?.responses["409"]).toBeDefined();
      expect(rotateOperation?.responses["503"]).toBeDefined();
      const challenge = loginOperation?.responses["401"]?.headers?.["www-authenticate"] as {
        required?: boolean;
        schema?: { enum?: string[] };
      };
      expect(challenge.required).toBe(true);
      expect(challenge.schema?.enum).toEqual(["Bearer"]);
      expect(document.paths["/v1/events"]).toBeDefined();

      const expectedErrorCodes = [
        "APIREALTIME_INVALID_INPUT",
        "APIREALTIME_POLICY_VIOLATION",
        "APIREALTIME_UNAUTHENTICATED",
        "APIREALTIME_NOT_FOUND",
        "APIREALTIME_VERSION_CONFLICT",
        "APIREALTIME_IDEMPOTENCY_CONFLICT",
        "APIREALTIME_IDEMPOTENCY_UNAVAILABLE",
        "APIREALTIME_NOT_READY",
        "APIREALTIME_STARTUP_FAILED",
        "APIREALTIME_SHUTDOWN_FAILED",
        "APIREALTIME_INTERNAL",
        "IDENTITYACCESS_INVALID_INPUT",
        "IDENTITYACCESS_INVALID_CREDENTIALS",
        "IDENTITYACCESS_SESSION_INVALID",
        "IDENTITYACCESS_CSRF_INVALID",
        "IDENTITYACCESS_POLICY_VIOLATION",
        "IDENTITYACCESS_UNAVAILABLE",
      ] as const;
      expect([...STABLE_API_ERROR_CODES]).toEqual([...expectedErrorCodes]);
      const errorSchema = document.components.schemas.ErrorEnvelope;
      const errorCodeSchema = errorSchema?.properties?.error?.properties?.code;
      expect(errorCodeSchema?.enum).toEqual([...expectedErrorCodes]);
      for (const code of expectedErrorCodes) {
        expect(errorSchema?.description).toContain(code);
        expect(ErrorEnvelopeSchema.safeParse({
          error: { code, message: "fixture", correlationId: "contract-correlation" },
        }).success).toBe(true);
      }
      expect(ErrorEnvelopeSchema.safeParse({
        error: { code: "UNDOCUMENTED_ERROR", message: "fixture", correlationId: "contract-correlation" },
      }).success).toBe(false);
      expect(document.components.schemas).toHaveProperty("IssuedSessionDto");
      expect(document.components.securitySchemes).toHaveProperty("bearerAuth");
    } finally {
      await fixture.cleanup();
    }
  });

  test("login returns the documented DTO/correlation and preserves generic credential errors", async () => {
    const fixture = createFixture();
    try {
      const response = await fixture.app.request("/v1/session/login", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "idempotency-key": "login-key-0001",
          "x-correlation-id": "login-correlation",
        },
        body: JSON.stringify({
          kind: "internal",
          employerId: "tenant-a",
          login: "alice",
          password: TEST_PASSWORD,
        }),
      });
      expect(response.status).toBe(200);
      expect(response.headers.get("x-correlation-id")).toBe("login-correlation");
      const body = await response.json() as IssuedSessionDto;
      expect(IssuedSessionDtoSchema.safeParse(body).success).toBe(true);
      expect(body.actor.id).toBe("alice");
      expect(body.actor).not.toHaveProperty("login");
      expect(body.actor).not.toHaveProperty("passwordHash");
      expect(body.actor).not.toHaveProperty("tokenHash");

      const wrongPassword = await fixture.app.request("/v1/session/login", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "idempotency-key": "wrong-password-key",
        },
        body: JSON.stringify({
          kind: "internal",
          employerId: "tenant-a",
          login: "alice",
          password: "wrong-password",
        }),
      });
      const unknownUser = await fixture.app.request("/v1/session/login", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "idempotency-key": "unknown-user-key-1",
        },
        body: JSON.stringify({
          kind: "internal",
          employerId: "tenant-a",
          login: "unknown",
          password: "wrong-password",
        }),
      });
      expect(wrongPassword.status).toBe(401);
      expect(wrongPassword.headers.get("www-authenticate")).toBe("Bearer");
      expect(unknownUser.status).toBe(401);
      const wrongBody = await wrongPassword.json() as ErrorEnvelope;
      const unknownBody = await unknownUser.json() as ErrorEnvelope;
      expect(wrongBody.error.code).toBe("IDENTITYACCESS_INVALID_CREDENTIALS");
      expect(wrongBody.error.message).toBe("Invalid credentials.");
      expect(unknownBody.error.code).toBe(wrongBody.error.code);
      expect(unknownBody.error.message).toBe(wrongBody.error.message);
      expect(ErrorEnvelopeSchema.safeParse(wrongBody).success).toBe(true);
      expect(fixture.messages.join("\n")).not.toContain(TEST_PASSWORD);
      expect(fixture.messages.join("\n")).not.toContain(body.token);
      expect(fixture.messages.join("\n")).not.toContain(body.csrfToken);
    } finally {
      await fixture.cleanup();
    }
  });

  test("real login route is pre-auth body-scoped, single-flight and replays without another authentication", async () => {
    const fixture = createFixture();
    const loginBody = {
      kind: "internal" as const,
      employerId: "tenant-a",
      login: "alice",
      password: TEST_PASSWORD,
    };
    const requestLogin = (
      key: string,
      body: typeof loginBody = loginBody,
      correlationId?: string,
    ) => fixture.app.request("/v1/session/login", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "idempotency-key": key,
        ...(correlationId === undefined ? {} : { "x-correlation-id": correlationId }),
      },
      body: JSON.stringify(body),
    });
    try {
      const first = await requestLogin("login-replay-key1", loginBody, "login-first");
      expect(first.status).toBe(200);
      const firstBody = await first.json() as IssuedSessionDto;
      expect(fixture.authenticationCalls).toBe(1);

      const replay = await requestLogin("login-replay-key1", loginBody, "login-retry");
      expect(replay.status).toBe(200);
      expect(await replay.json()).toEqual(firstBody);
      expect(replay.headers.get("x-correlation-id")).toBe("login-retry");
      expect(fixture.authenticationCalls).toBe(1);

      const conflict = await requestLogin("login-replay-key1", {
        ...loginBody,
        password: "different-password",
      });
      expect(conflict.status).toBe(409);
      expect((await conflict.json() as ErrorEnvelope).error.code)
        .toBe("APIREALTIME_IDEMPOTENCY_CONFLICT");
      expect(fixture.authenticationCalls).toBe(1);

      const independent = await requestLogin("login-independent-1", loginBody);
      expect(independent.status).toBe(200);
      const independentBody = await independent.json() as IssuedSessionDto;
      expect(independentBody.token).not.toBe(firstBody.token);
      expect(fixture.authenticationCalls).toBe(2);

      const [concurrentA, concurrentB] = await Promise.all([
        requestLogin("login-concurrent-1", loginBody),
        requestLogin("login-concurrent-1", loginBody),
      ]);
      expect(concurrentA.status).toBe(200);
      expect(concurrentB.status).toBe(200);
      expect(await concurrentB.json()).toEqual(await concurrentA.json());
      expect(fixture.authenticationCalls).toBe(3);
      expect(fixture.messages.join("\n")).not.toContain(TEST_PASSWORD);
      expect(fixture.messages.join("\n")).not.toContain(firstBody.token);
    } finally {
      await fixture.cleanup();
    }
  });

  test("login rejects declared and chunked oversized bodies before authentication or idempotency mutation", async () => {
    const fixture = createFixture();
    const loginBody = {
      kind: "internal",
      employerId: "tenant-a",
      login: "alice",
      password: "x".repeat(MAX_JSON_BODY_BYTES),
    };
    try {
      const declared = await fixture.app.request("/v1/session/login", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "idempotency-key": "oversized-declared-1",
          "content-length": String(MAX_JSON_BODY_BYTES + 1),
        },
        body: JSON.stringify(loginBody),
      });
      expect(declared.status).toBe(400);
      const declaredBody = await declared.json() as ErrorEnvelope;
      expect(declaredBody.error.code).toBe("APIREALTIME_INVALID_INPUT");
      expect(declaredBody.error.field).toBe("body");
      expect(fixture.authenticationCalls).toBe(0);
      expect(fixture.idempotencyStore.size).toBe(0);

      const bytes = new TextEncoder().encode(JSON.stringify(loginBody));
      let cancelCalls = 0;
      const streamingBody = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(bytes.slice(0, 20_000));
          controller.enqueue(bytes.slice(20_000, 40_000));
          controller.enqueue(bytes.slice(40_000, 60_000));
          controller.enqueue(bytes.slice(60_000));
        },
        cancel() {
          cancelCalls += 1;
        },
      });
      const streamingRequest = new Request("http://localhost/v1/session/login", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "idempotency-key": "oversized-streaming-1",
        },
        body: streamingBody,
      });
      expect(streamingRequest.headers.has("content-length")).toBe(false);
      const streaming = await fixture.app.request(streamingRequest);
      expect(streaming.status).toBe(400);
      const streamingBodyError = await streaming.json() as ErrorEnvelope;
      expect(streamingBodyError.error.code).toBe("APIREALTIME_INVALID_INPUT");
      expect(streamingBodyError.error.field).toBe("body");
      expect(cancelCalls).toBe(1);
      expect(fixture.authenticationCalls).toBe(0);
      expect(fixture.idempotencyStore.size).toBe(0);
      expect(fixture.messages.join("\n")).not.toContain(loginBody.password);
    } finally {
      await fixture.cleanup();
    }
  });

  test("missing, malformed and expired bearer credentials receive a Bearer challenge", async () => {
    const fixture = createFixture();
    try {
      const malformed = await fixture.app.request(currentSessionUrl(), {
        headers: { authorization: "Bearer too-short" },
      });
      expect(malformed.status).toBe(401);
      expect(malformed.headers.get("www-authenticate")).toBe("Bearer");
      expect((await malformed.json() as ErrorEnvelope).error.code)
        .toBe("APIREALTIME_UNAUTHENTICATED");

      const session = await fixture.login();
      fixture.setNow(FIXED_NOW + 24 * 60 * 60 * 1_000);
      const expired = await fixture.app.request(currentSessionUrl(), {
        headers: bearerHeaders(session),
      });
      expect(expired.status).toBe(401);
      expect(expired.headers.get("www-authenticate")).toBe("Bearer");
      expect((await expired.json() as ErrorEnvelope).error.code)
        .toBe("IDENTITYACCESS_SESSION_INVALID");
    } finally {
      await fixture.cleanup();
    }
  });

  test("only the request parser maps malformed JSON while downstream syntax and HTTP 400 errors become generic 500s", () => {
    const syntaxFailure = toHttpError(new SyntaxError("postgresql://user:secret@example.test/db"));
    expect(syntaxFailure).toEqual({
      status: 500,
      code: "APIREALTIME_INTERNAL",
      message: "The request could not be completed.",
    });
    const httpFailure = toHttpError(new HTTPException(400, {
      message: "downstream secret detail",
    }));
    expect(httpFailure).toEqual({
      status: 500,
      code: "APIREALTIME_INTERNAL",
      message: "The request could not be completed.",
    });
  });

  test("invalid and malformed login payloads return 400 before authentication mutation", async () => {
    const fixture = createFixture();
    try {
      const invalid = await fixture.app.request("/v1/session/login", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "idempotency-key": "invalid-login-key1",
          "x-correlation-id": "invalid-correlation",
        },
        body: JSON.stringify({
          kind: "internal",
          employerId: "tenant-a",
          login: "alice",
          password: "",
        }),
      });
      expect(invalid.status).toBe(400);
      expect(invalid.headers.get("x-correlation-id")).toBe("invalid-correlation");
      const invalidBody = await invalid.json() as ErrorEnvelope;
      expect(invalidBody.error.code).toBe("APIREALTIME_INVALID_INPUT");
      expect(invalidBody.error.details?.[0]?.path).toBe("/password");
      expect(fixture.authenticationCalls).toBe(0);

      const malformed = await fixture.app.request("/v1/session/login", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "idempotency-key": "malformed-login-key",
        },
        body: "{",
      });
      expect(malformed.status).toBe(400);
      expect(fixture.authenticationCalls).toBe(0);
      expect(fixture.messages.join("\n")).toContain(
        API_REALTIME_LOG_MARKERS.validateRequest,
      );
    } finally {
      await fixture.cleanup();
    }
  });

  test("unauthenticated, invalid-session and cross-tenant requests are denied before SSE subscription", async () => {
    const fixture = createFixture();
    try {
      const unauthenticated = await fixture.app.request(currentSessionUrl());
      expect(unauthenticated.status).toBe(401);
      expect(unauthenticated.headers.get("www-authenticate")).toBe("Bearer");
      const unauthenticatedBody = await unauthenticated.json() as ErrorEnvelope;
      expect(unauthenticatedBody.error.code).toBe("APIREALTIME_UNAUTHENTICATED");

      const alice = await fixture.login();
      const invalidSession = await fixture.app.request(currentSessionUrl(), {
        headers: { authorization: `Bearer ${"x".repeat(43)}` },
      });
      expect(invalidSession.status).toBe(401);
      expect(invalidSession.headers.get("www-authenticate")).toBe("Bearer");
      expect((await invalidSession.json() as ErrorEnvelope).error.code)
        .toBe("IDENTITYACCESS_SESSION_INVALID");

      const bob = await fixture.login("bob", TEST_PASSWORD, "tenant-b");
      const crossTenant = await fixture.app.request(sseUrl("task-a"), {
        headers: bearerHeaders(bob),
      });
      expect(crossTenant.status).toBe(403);
      expect((await crossTenant.json() as ErrorEnvelope).error.code)
        .toBe("IDENTITYACCESS_POLICY_VIOLATION");
      expect(fixture.sseHub.size).toBe(0);

      const current = await fixture.app.request(currentSessionUrl(), {
        headers: bearerHeaders(alice),
      });
      expect(current.status).toBe(200);
      expect((await current.json() as { actor: { id: string } }).actor.id).toBe("alice");
    } finally {
      await fixture.cleanup();
    }
  });

  test("session rotation/logout require CSRF and revoke old tokens atomically", async () => {
    const fixture = createFixture();
    try {
      const original = await fixture.login();
      const failedRotation = await fixture.app.request("/v1/session/rotate", {
        method: "POST",
        headers: {
          ...bearerHeaders(original, "wrong-csrf"),
          "idempotency-key": "failed-rotation-key",
        },
      });
      expect(failedRotation.status).toBe(403);
      expect((await failedRotation.json() as ErrorEnvelope).error.code)
        .toBe("IDENTITYACCESS_CSRF_INVALID");
      expect((await fixture.app.request(currentSessionUrl(), {
        headers: bearerHeaders(original),
      })).status).toBe(200);

      const rotation = await fixture.app.request("/v1/session/rotate", {
        method: "POST",
        headers: {
          ...bearerHeaders(original, original.csrfToken),
          "idempotency-key": "rotation-key-0001",
        },
      });
      expect(rotation.status).toBe(200);
      const rotated = await rotation.json() as IssuedSessionDto;
      expect(rotated.token).not.toBe(original.token);
      expect(rotated.csrfToken).not.toBe(original.csrfToken);
      expect((await fixture.app.request(currentSessionUrl(), {
        headers: bearerHeaders(original),
      })).status).toBe(401);
      expect((await fixture.app.request(currentSessionUrl(), {
        headers: bearerHeaders(rotated),
      })).status).toBe(200);

      const logout = await fixture.app.request("/v1/session/logout", {
        method: "POST",
        headers: {
          ...bearerHeaders(rotated, rotated.csrfToken),
          "idempotency-key": "logout-key-00001",
        },
      });
      expect(logout.status).toBe(204);
      expect((await fixture.app.request(currentSessionUrl(), {
        headers: bearerHeaders(rotated),
      })).status).toBe(401);
      expect(fixture.messages.join("\n")).not.toContain(original.token);
      expect(fixture.messages.join("\n")).not.toContain(rotated.token);
    } finally {
      await fixture.cleanup();
    }
  });

  test("real rotate/logout routes scope a shared key by actor and replay after the original token is revoked", async () => {
    const fixture = createFixture();
    try {
      const alice = await fixture.login();
      const viewer = await fixture.login("viewer");
      const sharedKey = "shared-session-key1";
      const [aliceRotation, viewerRotation] = await Promise.all([
        fixture.app.request("/v1/session/rotate", {
          method: "POST",
          headers: {
            ...bearerHeaders(alice, alice.csrfToken),
            "idempotency-key": sharedKey,
          },
        }),
        fixture.app.request("/v1/session/rotate", {
          method: "POST",
          headers: {
            ...bearerHeaders(viewer, viewer.csrfToken),
            "idempotency-key": sharedKey,
          },
        }),
      ]);
      expect(aliceRotation.status).toBe(200);
      expect(viewerRotation.status).toBe(200);
      const rotatedAlice = await aliceRotation.json() as IssuedSessionDto;
      const rotatedViewer = await viewerRotation.json() as IssuedSessionDto;
      expect(rotatedAlice.token).not.toBe(rotatedViewer.token);
      expect(fixture.rotationCalls).toBe(2);

      const rotateRetry = await fixture.app.request("/v1/session/rotate", {
        method: "POST",
        headers: {
          ...bearerHeaders(alice, alice.csrfToken),
          "idempotency-key": sharedKey,
          "x-correlation-id": "rotate-retry-correlation",
        },
      });
      expect(rotateRetry.status).toBe(200);
      expect(await rotateRetry.json()).toEqual(rotatedAlice);
      expect(rotateRetry.headers.get("x-correlation-id")).toBe("rotate-retry-correlation");
      expect(fixture.rotationCalls).toBe(2);

      const mismatchedCsrfRetry = await fixture.app.request("/v1/session/rotate", {
        method: "POST",
        headers: {
          ...bearerHeaders(alice, "wrong-csrf-token"),
          "idempotency-key": sharedKey,
        },
      });
      expect(mismatchedCsrfRetry.status).toBe(409);
      expect((await mismatchedCsrfRetry.json() as ErrorEnvelope).error.code)
        .toBe("APIREALTIME_IDEMPOTENCY_CONFLICT");
      expect(fixture.rotationCalls).toBe(2);

      const logout = await fixture.app.request("/v1/session/logout", {
        method: "POST",
        headers: {
          ...bearerHeaders(rotatedViewer, rotatedViewer.csrfToken),
          "idempotency-key": "viewer-logout-key1",
        },
      });
      expect(logout.status).toBe(204);
      const logoutRetry = await fixture.app.request("/v1/session/logout", {
        method: "POST",
        headers: {
          ...bearerHeaders(rotatedViewer, rotatedViewer.csrfToken),
          "idempotency-key": "viewer-logout-key1",
        },
      });
      expect(logoutRetry.status).toBe(204);
      expect(fixture.revokeCalls).toBe(1);
      expect((await fixture.app.request(currentSessionUrl(), {
        headers: bearerHeaders(rotatedAlice),
      })).status).toBe(200);
      expect((await fixture.app.request(currentSessionUrl(), {
        headers: bearerHeaders(rotatedViewer),
      })).status).toBe(401);
      expect(fixture.messages.join("\n")).not.toContain(alice.token);
      expect(fixture.messages.join("\n")).not.toContain(rotatedAlice.token);
    } finally {
      await fixture.cleanup();
    }
  });

  test("idempotent replay is actor-scoped, single-flight and rejects key reuse with another payload", async () => {
    const fixture = createFixture();
    try {
      const session = await fixture.login();
      const harness = createMutationHarness(fixture, 1n);
      const first = await mutationRequest(harness.app, session, {
        key: "replay-key-0001",
        body: { title: "first" },
      });
      const replay = await mutationRequest(harness.app, session, {
        key: "replay-key-0001",
        body: { title: "first" },
      });
      expect(first.status).toBe(200);
      expect(replay.status).toBe(200);
      expect(await replay.json()).toEqual(await first.json());
      expect(replay.headers.get("x-correlation-id")).toBe("mutation-correlation");
      expect(harness.mutations).toBe(1);

      const conflict = await mutationRequest(harness.app, session, {
        key: "replay-key-0001",
        body: { title: "different" },
      });
      expect(conflict.status).toBe(409);
      expect((await conflict.json() as ErrorEnvelope).error.code)
        .toBe("APIREALTIME_IDEMPOTENCY_CONFLICT");
      expect(harness.mutations).toBe(1);

      const carol = await fixture.login("carol");
      const actorHarness = createMutationHarness(fixture, 1n);
      const [aliceIndependent, carolIndependent] = await Promise.all([
        mutationRequest(actorHarness.app, session, {
          key: "shared-actor-key01",
          body: { title: "alice command" },
        }),
        mutationRequest(actorHarness.app, carol, {
          key: "shared-actor-key01",
          body: { title: "carol command" },
        }),
      ]);
      expect(aliceIndependent.status).toBe(200);
      expect(carolIndependent.status).toBe(200);
      expect(actorHarness.mutations).toBe(2);

      const concurrentHarness = createMutationHarness(fixture, 1n, 5);
      const [concurrentA, concurrentB] = await Promise.all([
        mutationRequest(concurrentHarness.app, session, {
          key: "concurrent-key-01",
          body: { title: "concurrent" },
        }),
        mutationRequest(concurrentHarness.app, session, {
          key: "concurrent-key-01",
          body: { title: "concurrent" },
        }),
      ]);
      expect(concurrentA.status).toBe(200);
      expect(concurrentB.status).toBe(200);
      expect(await concurrentB.json()).toEqual(await concurrentA.json());
      expect(concurrentHarness.mutations).toBe(1);

      const viewer = await fixture.login("viewer");
      const viewerHarness = createMutationHarness(fixture, 1n);
      const denied = await mutationRequest(viewerHarness.app, viewer, {
        key: "viewer-key-0001",
        body: { title: "denied" },
      });
      expect(denied.status).toBe(403);
      expect(viewerHarness.mutations).toBe(0);
    } finally {
      await fixture.cleanup();
    }
  });

  test("expected-version conflicts and invalid payloads do not mutate", async () => {
    const fixture = createFixture();
    try {
      const session = await fixture.login();
      const harness = createMutationHarness(fixture, 2n);
      const conflict = await mutationRequest(harness.app, session, {
        key: "version-key-0001",
        body: { title: "stale" },
        version: "1",
      });
      expect(conflict.status).toBe(409);
      expect((await conflict.json() as ErrorEnvelope).error.code)
        .toBe("APIREALTIME_VERSION_CONFLICT");
      expect(harness.mutations).toBe(0);

      const invalid = await mutationRequest(harness.app, session, {
        key: "version-key-0002",
        body: { title: "" },
        version: "2",
      });
      expect(invalid.status).toBe(400);
      expect((await invalid.json() as ErrorEnvelope).error.code)
        .toBe("APIREALTIME_INVALID_INPUT");
      expect(harness.mutations).toBe(0);

      const malformedVersion = await mutationRequest(harness.app, session, {
        key: "version-key-0003",
        body: { title: "valid" },
        version: "not-a-version",
      });
      expect(malformedVersion.status).toBe(400);
      expect(harness.mutations).toBe(0);

      const success = await mutationRequest(harness.app, session, {
        key: "version-key-0004",
        body: { title: "current" },
        version: "2",
      });
      expect(success.status).toBe(200);
      expect(harness.mutations).toBe(1);
    } finally {
      await fixture.cleanup();
    }
  });

  test("SSE isolates tenants, reauthorizes/projects each subscriber and supports heartbeat cleanup", async () => {
    const fixture = createFixture();
    try {
      const alice = await fixture.login();
      const viewer = await fixture.login("viewer");
      const bob = await fixture.login("bob", TEST_PASSWORD, "tenant-b");
      const viewerRead = await fixture.sessionService.authorize({
        token: viewer.token,
        permission: "task:read",
        resource: { kind: "task", id: "task-a" },
      });
      const aliceUpdate = await fixture.sessionService.authorize({
        token: alice.token,
        permission: "task:update",
        resource: { kind: "task", id: "task-a" },
        csrfToken: alice.csrfToken,
      });
      const bobRead = await fixture.sessionService.authorize({
        token: bob.token,
        permission: "task:read",
        resource: { kind: "task", id: "task-b" },
      });
      const aliceFrames: string[] = [];
      const bobFrames: string[] = [];
      let aliceClosed = 0;
      let bobClosed = 0;
      const aliceSubscription = fixture.sseHub.subscribe({
        decision: viewerRead,
        write: async (frame) => { aliceFrames.push(frame); },
        project: async (data) => fixture.sessionService.projectApiDto({
          token: viewer.token,
          permission: "task:read",
          resource: { kind: "task", id: "task-a" },
          data,
        }),
        close: () => { aliceClosed += 1; },
      });
      const bobSubscription = fixture.sseHub.subscribe({
        decision: bobRead,
        write: async (frame) => { bobFrames.push(frame); },
        project: async (data) => data,
        close: () => { bobClosed += 1; },
      });

      const delivered = await fixture.sseHub.publish({
        decision: aliceUpdate,
        event: {
          id: "event-0001",
          type: "task.updated",
          permission: "task:read",
          tenantId: "tenant-a",
          objectKind: "task",
          objectId: "task-a",
          data: {
            title: "updated title",
            salary: "sensitive-salary",
            password: "sensitive-password",
          },
        },
      });
      expect(delivered).toBe(1);
      expect(aliceFrames).toHaveLength(1);
      expect(aliceFrames[0]).toContain("task.updated");
      expect(aliceFrames[0]).toContain("updated title");
      expect(aliceFrames[0]).not.toContain("sensitive-salary");
      expect(aliceFrames[0]).not.toContain("sensitive-password");
      expect(bobFrames).toHaveLength(0);
      expect(fixture.messages.join("\n")).not.toContain("sensitive-salary");
      expect(fixture.messages.join("\n")).not.toContain("sensitive-password");

      expect(await fixture.sseHub.heartbeat(aliceSubscription)).toBe(1);
      expect(aliceFrames[1]).toBe(": heartbeat\n\n");
      expect(bobFrames).toHaveLength(0);

      await expect(fixture.sseHub.publish({
        decision: aliceUpdate,
        event: {
          type: "task.updated",
          permission: "task:read",
          tenantId: "tenant-b",
          objectKind: "task",
          objectId: "task-a",
          data: { title: "must not publish" },
        },
      })).rejects.toMatchObject({ code: "APIREALTIME_POLICY_VIOLATION" });
      expect(aliceFrames).toHaveLength(2);

      aliceSubscription.close();
      expect(fixture.sseHub.size).toBe(1);
      await fixture.sseHub.close();
      expect(fixture.sseHub.size).toBe(0);
      expect(aliceClosed).toBe(0);
      expect(bobClosed).toBe(1);
      bobSubscription.close();
    } finally {
      await fixture.cleanup();
    }
  });

  test("two same-channel Hono SSE subscribers receive different M-003 projections and clean up on cancel", async () => {
    const fixture = createFixture();
    try {
      const alice = await fixture.login();
      const viewer = await fixture.login("viewer");
      const update = await fixture.sessionService.authorize({
        token: alice.token,
        permission: "task:update",
        resource: { kind: "task", id: "task-a" },
        csrfToken: alice.csrfToken,
      });
      const aliceResponse = await fixture.app.request(sseUrl("task-a"), {
        headers: {
          ...bearerHeaders(alice),
          "x-correlation-id": "sse-alice-correlation",
        },
      });
      const viewerResponse = await fixture.app.request(sseUrl("task-a"), {
        headers: {
          ...bearerHeaders(viewer),
          "x-correlation-id": "sse-viewer-correlation",
        },
      });
      expect(aliceResponse.status).toBe(200);
      expect(viewerResponse.status).toBe(200);
      expect(aliceResponse.headers.get("content-type")).toContain("text/event-stream");
      expect(aliceResponse.headers.get("x-correlation-id")).toBe("sse-alice-correlation");
      expect(viewerResponse.headers.get("x-correlation-id")).toBe("sse-viewer-correlation");
      const aliceFrames = createFrameReader(aliceResponse);
      const viewerFrames = createFrameReader(viewerResponse);
      expect(await aliceFrames.readFrame()).toContain("event: ready");
      expect(await viewerFrames.readFrame()).toContain("event: ready");
      expect(fixture.sseHub.channelSize({
        tenantId: "tenant-a",
        objectKind: "task",
        objectId: "task-a",
        permission: "task:read",
      })).toBe(2);

      expect(await fixture.sseHub.publish({
        decision: update,
        event: {
          type: "task.updated",
          permission: "task:read",
          tenantId: "tenant-a",
          objectKind: "task",
          objectId: "task-a",
          data: {
            title: "stream title",
            salary: "alice-only-salary",
            internalNotes: "alice-only-notes",
            password: "never-visible-password",
          },
        },
      })).toBe(2);
      const aliceFrame = await aliceFrames.readFrame();
      const viewerFrame = await viewerFrames.readFrame();
      expect(aliceFrame).toContain("stream title");
      expect(aliceFrame).toContain("alice-only-salary");
      expect(aliceFrame).toContain("alice-only-notes");
      expect(aliceFrame).not.toContain("never-visible-password");
      expect(viewerFrame).toContain("stream title");
      expect(viewerFrame).not.toContain("alice-only-salary");
      expect(viewerFrame).not.toContain("alice-only-notes");
      expect(viewerFrame).not.toContain("never-visible-password");
      expect(viewerFrame).not.toBe(aliceFrame);
      await aliceFrames.close();
      await viewerFrames.close();
      expect(fixture.sseHub.size).toBe(0);
    } finally {
      await fixture.cleanup();
    }
  });

  test("readiness failures use the stable envelope", async () => {
    const fixture = createFixture({ ready: false });
    try {
      const response = await fixture.app.request("/ready", {
        headers: { "x-correlation-id": "not-ready-correlation" },
      });
      expect(response.status).toBe(503);
      expect(response.headers.get("x-correlation-id")).toBe("not-ready-correlation");
      const body = await response.json() as ErrorEnvelope;
      expect(body.error.code).toBe("APIREALTIME_NOT_READY");
      expect(ErrorEnvelopeSchema.safeParse(body).success).toBe(true);
    } finally {
      await fixture.cleanup();
    }
  });
});

describe("M-007 composition root", () => {
  test("constructs the foundation at the server boundary and owns pool shutdown without opening a socket", async () => {
    const fixture = createFixture();
    let endCalls = 0;
    let connectCalls = 0;
    const fakePool = {
      connect: async () => {
        connectCalls += 1;
        throw new Error("A socket must not be opened by this test.");
      },
      end: async () => {
        endCalls += 1;
      },
    };
    const config = loadRuntimeConfig({
      NODE_ENV: "test",
      LOG_LEVEL: "error",
      BUSINESS_TIME_ZONE: "UTC",
      DATABASE_URL: "postgresql://fixture_user:fixture-password@127.0.0.1:5432/sup_fixture",
    });
    try {
      const root = await createCompositionRoot({
        config,
        identityAccess: fixture.identityAccess,
        logger: fixture.logger,
        poolFactory: (() => fakePool) as unknown as PgPoolFactory,
      });
      expect(root.foundation.withTransaction).toBeFunction();
      expect(root.registry).toBeDefined();
      expect(root.appContext).not.toHaveProperty("databaseUrl");
      expect(root.appContext).not.toHaveProperty("secretRefs");
      expect(root.appContext).not.toHaveProperty("pgClient");
      expect(JSON.stringify(root.appContext)).not.toContain("fixture-password");
      expect(connectCalls).toBe(0);
      expect((await root.app.request("/health")).status).toBe(200);
      expect(connectCalls).toBe(0);

      await root.shutdown();
      await root.shutdown();
      expect(endCalls).toBe(1);
      expect(fixture.messages.join("\n")).not.toContain("fixture-password");
    } finally {
      await fixture.cleanup();
    }
  });

  test("uses an injected PgClient without constructing or owning a pool", async () => {
    const fixture = createFixture();
    const injectedClient: PgClient = {
      connect: async () => {
        throw new Error("The injected client must not connect in this test.");
      },
    };
    let factoryCalls = 0;
    const config = loadRuntimeConfig({
      NODE_ENV: "test",
      LOG_LEVEL: "error",
      BUSINESS_TIME_ZONE: "UTC",
      DATABASE_URL: "postgresql://fixture_user:fixture-password@127.0.0.1:5432/sup_fixture",
    });
    try {
      const root = await createCompositionRoot({
        config,
        identityAccess: fixture.identityAccess,
        pgClient: injectedClient,
        poolFactory: () => {
          factoryCalls += 1;
          throw new Error("The pool factory must not be called.");
        },
      });
      expect(factoryCalls).toBe(0);
      await root.shutdown();
      expect(factoryCalls).toBe(0);
    } finally {
      await fixture.cleanup();
    }
  });

  test("sanitizes pool factory failures without rethrowing URL-bearing adapter errors", async () => {
    const fixture = createFixture();
    const databaseUrl = "postgresql://fixture_user:fixture-password@127.0.0.1:5432/sup_fixture";
    const config = loadRuntimeConfig({
      NODE_ENV: "test",
      LOG_LEVEL: "error",
      BUSINESS_TIME_ZONE: "UTC",
      DATABASE_URL: databaseUrl,
    });
    try {
      const failure = await createCompositionRoot({
        config,
        identityAccess: fixture.identityAccess,
        logger: fixture.logger,
        poolFactory: () => {
          throw new Error(`Unable to construct pool for ${databaseUrl}`);
        },
      }).then(() => undefined, (error: unknown) => error);
      expect(failure).toBeInstanceOf(ApiRealtimeError);
      const apiFailure = failure as ApiRealtimeError;
      expect(apiFailure.code).toBe("APIREALTIME_STARTUP_FAILED");
      expect(apiFailure.status).toBe(500);
      expect(apiFailure.message).toBe("The server could not be initialized.");
      expect(String(apiFailure)).not.toContain(databaseUrl);
      expect(apiFailure.stack).not.toContain(databaseUrl);
      expect(JSON.stringify(apiFailure)).not.toContain("fixture-password");
      expect(fixture.messages.join("\n")).not.toContain(databaseUrl);
      expect(fixture.messages.join("\n")).not.toContain("fixture-password");
    } finally {
      await fixture.cleanup();
    }
  });

  test("awaits and sanitizes pool cleanup after a construction failure", async () => {
    const fixture = createFixture();
    const databaseUrl = "postgresql://fixture_user:fixture-password@127.0.0.1:5432/sup_fixture";
    const config = loadRuntimeConfig({
      NODE_ENV: "test",
      LOG_LEVEL: "error",
      BUSINESS_TIME_ZONE: "UTC",
      DATABASE_URL: databaseUrl,
    });
    let endCalls = 0;
    let cleanupFinished = false;
    const invalidPool = {
      end: async () => {
        endCalls += 1;
        await new Promise((resolve) => setTimeout(resolve, 10));
        cleanupFinished = true;
        throw new Error(`Cleanup failed for ${databaseUrl}`);
      },
    };
    try {
      const failure = await createCompositionRoot({
        config,
        identityAccess: fixture.identityAccess,
        logger: fixture.logger,
        poolFactory: (() => invalidPool) as unknown as PgPoolFactory,
      }).then(() => undefined, (error: unknown) => error);
      expect(failure).toBeInstanceOf(ApiRealtimeError);
      expect((failure as ApiRealtimeError).code).toBe("APIREALTIME_STARTUP_FAILED");
      expect(endCalls).toBe(1);
      expect(cleanupFinished).toBe(true);
      expect(String(failure)).not.toContain(databaseUrl);
      expect(fixture.messages.join("\n")).not.toContain(databaseUrl);
      expect(fixture.messages.join("\n")).not.toContain("fixture-password");
    } finally {
      await fixture.cleanup();
    }
  });

  test("awaits SSE, idempotency and pool cleanup when HTTP server construction fails", async () => {
    const fixture = createFixture();
    const databaseUrl = "postgresql://fixture_user:fixture-password@127.0.0.1:5432/sup_fixture";
    const config = loadRuntimeConfig({
      NODE_ENV: "test",
      LOG_LEVEL: "error",
      BUSINESS_TIME_ZONE: "UTC",
      DATABASE_URL: databaseUrl,
    });
    class ObservedSseHub extends SseHub {
      closed = false;
      override async close(): Promise<void> {
        await super.close();
        await new Promise((resolve) => setTimeout(resolve, 10));
        this.closed = true;
      }
    }
    const hub = new ObservedSseHub(fixture.logger);
    const store = new InMemoryIdempotencyStore();
    store.begin("pending-key", "pending-fingerprint");
    let poolCleaned = false;
    const fakePool = {
      connect: async () => {
        throw new Error("No connection should be opened during construction.");
      },
      end: async () => {
        await new Promise((resolve) => setTimeout(resolve, 10));
        poolCleaned = true;
      },
    };
    try {
      const failure = await createCompositionRoot({
        config,
        identityAccess: fixture.identityAccess,
        logger: fixture.logger,
        sseHub: hub,
        idempotencyStore: store,
        poolFactory: (() => fakePool) as unknown as PgPoolFactory,
        readinessCheck: 42 as unknown as () => boolean,
      }).then(() => undefined, (error: unknown) => error);
      expect(failure).toBeInstanceOf(ApiRealtimeError);
      expect((failure as ApiRealtimeError).code).toBe("APIREALTIME_STARTUP_FAILED");
      expect(hub.closed).toBe(true);
      expect(store.size).toBe(0);
      expect(poolCleaned).toBe(true);
      expect(fixture.messages.join("\n")).not.toContain(databaseUrl);
    } finally {
      await fixture.cleanup();
    }
  });

  test("maps M-002 version conflicts to the stable 409 envelope", () => {
    const mapped = toHttpError(new ApiRealtimeError(
      "APIREALTIME_VERSION_CONFLICT",
      "The resource changed or no longer exists for the expected version.",
      409,
      { field: "if-match" },
    ));
    expect(mapped.status).toBe(409);
    expect(mapped.code).toBe("APIREALTIME_VERSION_CONFLICT");
  });
});
