// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Expose validated versioned HTTP APIs, OpenAPI contracts, domain errors and permission-scoped realtime events.
// SCOPE: Hono/OpenAPI server factory, session endpoints, request guards, stable errors, security/correlation headers, SSE hub and API-owned composition/lifecycle.
// DEPENDS: M-002 database foundation and PgClient contracts; M-003 IdentityAccess/SessionService/policy/DTO projection; M-001 secret-free AppContext.
// LINKS: docs/modules/M-007.xml; docs/verification/V-M-007.xml; docs/adr/ADR-2-injected-adapters-and-composition-root.md
// END_MODULE_CONTRACT

// START_MODULE_MAP
// createHttpServer -> OpenAPIHono factory with Zod validation, stable errors, correlation/security headers, health/readiness and session/SSE routes
// createCompositionRoot -> async ServerRuntimeConfig boundary that constructs the pg adapter/foundation, preserves secret-free AppContext and awaits owned shutdown/failure cleanup
// bearerAuthenticationMiddleware/createAuthorizationMiddleware/createCsrfMiddleware -> M-003 request-fresh authentication, authorization and CSRF
// requireExpectedVersionMiddleware/assertExpectedVersion -> validated bigint If-Match preconditions before mutation
// createIdempotencyMiddleware/createLoginIdempotencyMiddleware/createSessionIdempotencyMiddleware -> domain, pre-auth body-scoped and post-CSRF actor-scoped single-flight replay
// createSessionReplayMiddleware -> token-hash alias that replays rotate/logout responses after the original session is revoked
// SseHub -> tenant/object/permission channels, authorized publication, per-subscriber M-003 projection, heartbeat and cleanup
// schemas -> API-only DTOs separate from persistence/domain entities
// errors -> fixed secret-free JSON envelope and typed domain error mapping
// pg -> server-boundary pg Pool adapter for the M-002 driver-neutral client contract
// END_MODULE_MAP

// START_CHANGE_SUMMARY
// - Add the M-007 Hono/OpenAPI server factory and versioned health, readiness, OpenAPI and session routes.
// - Validate Zod requests before SessionService mutation and preserve generic M-003 credential errors.
// - Add request-local bearer/CSRF/authorization middleware plus expected-version and idempotency adapters.
// - Enforce streaming-safe JSON limits and wire body-scoped login plus actor-scoped logout/rotate idempotency, including revoked-token rotate replay.
// - Add stable JSON errors, correlation ids, security headers and explicit API DTO projections.
// - Add permission-scoped SSE with M-003 reauthorization/redaction, heartbeats and deterministic cleanup.
// - Add ADR-2 composition with injected IdentityAccess/PgClient, boundary-only Pool construction and owned shutdown.
// - Await and sanitize startup-failure cleanup; document the deliberate no-If-Match session lifecycle exception and stable error-code contract.
// - Keep credentials, tokens, payloads, database URLs and live clients out of AppContext and logs.
// END_CHANGE_SUMMARY

import { createRoute, OpenAPIHono } from "@hono/zod-openapi";
import { streamSSE } from "hono/streaming";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import {
  createAppContext,
  type AppContext,
  type ServerRuntimeConfig,
} from "@sup/runtime";
import {
  createDatabaseFoundation,
  SYSTEM_CLOCK,
  type Clock,
  type DatabaseFoundation,
  type PgClient,
} from "@sup/data/foundation";
import {
  SessionService,
  type AuthenticatedSession,
  type IdentityAccess,
  type IdentityActor,
} from "@sup/domain/identity";
import {
  API_REALTIME_LOG_MARKERS,
  ApiRealtimeError,
  createErrorEnvelope,
  errorFromZod,
  logSafely,
  requestCorrelationId,
  toHttpError,
} from "./errors";
import type { ApiEnv, ServerLogger } from "./http-types";
import {
  applySecurityHeaders,
  bearerAuthenticationMiddleware,
  correlationMiddleware,
  createCsrfMiddleware,
  createLoginIdempotencyMiddleware,
  createSessionIdempotencyMiddleware,
  createSessionReplayMiddleware,
  InMemoryIdempotencyStore,
  requestBearerToken,
  securityHeadersMiddleware,
  validateJsonBody,
} from "./middleware";
import {
  createPgClientAdapter,
  createPostgresPool,
  type PgPoolFactory,
  type ServerPgPool,
} from "./pg";
import {
  ActorDtoSchema,
  CurrentSessionDtoSchema,
  CurrentSessionQuerySchema,
  ErrorEnvelopeSchema,
  HealthResponseSchema,
  IssuedSessionDtoSchema,
  LoginRequestSchema,
  ReadyResponseSchema,
  SseQuerySchema,
  type ActorDto,
  type IssuedSessionDto,
} from "./schemas";
import { SseHub, type SseSubscription } from "./sse";

export type OpenApiRegistry = OpenAPIHono<ApiEnv>["openAPIRegistry"];

export const HTTP_SERVER_IDEMPOTENCY_STORE: unique symbol = Symbol(
  "sup.api.idempotency-store",
);
export type HttpServer = OpenAPIHono<ApiEnv> & {
  readonly [HTTP_SERVER_IDEMPOTENCY_STORE]: InMemoryIdempotencyStore;
};

const SSE_HEARTBEAT_MS = 15_000;
const JSON_ERROR_RESPONSES = {
  400: {
    description: "APIREALTIME_INVALID_INPUT or IDENTITYACCESS_INVALID_INPUT: validation failed before domain mutation.",
    headers: {
      "x-correlation-id": {
        description: "Request correlation id.",
        schema: { type: "string" },
      },
    },
    content: { "application/json": { schema: ErrorEnvelopeSchema } },
  },
  401: {
    description: "APIREALTIME_UNAUTHENTICATED, IDENTITYACCESS_INVALID_CREDENTIALS or IDENTITYACCESS_SESSION_INVALID.",
    headers: {
      "x-correlation-id": {
        description: "Request correlation id.",
        schema: { type: "string" },
      },
      "www-authenticate": {
        description: "Bearer authentication challenge.",
        required: true,
        schema: { type: "string", enum: ["Bearer"] as string[] },
      },
    },
    content: { "application/json": { schema: ErrorEnvelopeSchema } },
  },
  403: {
    description: "APIREALTIME_POLICY_VIOLATION, IDENTITYACCESS_CSRF_INVALID or IDENTITYACCESS_POLICY_VIOLATION.",
    content: { "application/json": { schema: ErrorEnvelopeSchema } },
  },
  409: {
    description: "APIREALTIME_VERSION_CONFLICT or APIREALTIME_IDEMPOTENCY_CONFLICT.",
    content: { "application/json": { schema: ErrorEnvelopeSchema } },
  },
  500: {
    description: "APIREALTIME_INTERNAL or another fixed server-side failure.",
    content: { "application/json": { schema: ErrorEnvelopeSchema } },
  },
  503: {
    description: "APIREALTIME_IDEMPOTENCY_UNAVAILABLE, APIREALTIME_NOT_READY or IDENTITYACCESS_UNAVAILABLE.",
    content: { "application/json": { schema: ErrorEnvelopeSchema } },
  },
} as const;

const CORRELATION_RESPONSE_HEADERS = {
  "x-correlation-id": {
    description: "Validated request correlation id or a newly generated id.",
    required: true,
    schema: { type: "string" },
  },
} as const;

const BEARER_SECURITY = [{ bearerAuth: [] }];
const CSRF_PARAMETER = {
  name: "X-CSRF-Token",
  in: "header",
  required: true,
  description: "Current opaque CSRF token issued by M-003; required for session mutations.",
  schema: { type: "string" },
} as const;
const IDEMPOTENCY_PARAMETER = {
  name: "Idempotency-Key",
  in: "header",
  required: true,
  description: "Bounded retry key. Login is body-scoped before authentication; logout/rotate are actor-scoped after CSRF with revoked-token replay.",
  schema: { type: "string", pattern: "^[A-Za-z0-9._:-]{8,128}$" },
} as const;
const SESSION_VERSION_EXCEPTION = "Session lifecycle commands have no resource version and deliberately do not require If-Match; CSRF and Idempotency-Key protect them. Versioned domain mutations still require If-Match.";

const healthRoute = createRoute({
  method: "get",
  path: "/health",
  tags: ["operations"],
  summary: "Liveness probe",
  responses: {
    200: {
      description: "The HTTP process is alive.",
      headers: CORRELATION_RESPONSE_HEADERS,
      content: { "application/json": { schema: HealthResponseSchema } },
    },
    500: JSON_ERROR_RESPONSES[500],
  },
});

const readyRoute = createRoute({
  method: "get",
  path: "/ready",
  tags: ["operations"],
  summary: "Readiness probe",
  responses: {
    200: {
      description: "The server dependencies are ready.",
      headers: CORRELATION_RESPONSE_HEADERS,
      content: { "application/json": { schema: ReadyResponseSchema } },
    },
    503: {
      description: "The server is not ready.",
      content: { "application/json": { schema: ErrorEnvelopeSchema } },
    },
  },
});

const loginRoute = createRoute({
  method: "post",
  path: "/v1/session/login",
  tags: ["session"],
  summary: "Create a revocable session",
  description: "Login is idempotent before authentication using a bounded body fingerprint and never accepts bearer or CSRF credentials. JSON bodies are streamed with a 65,536-byte limit before framework parsing.",
  parameters: [IDEMPOTENCY_PARAMETER],
  request: {
    body: {
      required: true,
      content: { "application/json": { schema: LoginRequestSchema } },
    },
  },
  responses: {
    200: {
      description: "A new session was issued after uniform credential verification.",
      headers: CORRELATION_RESPONSE_HEADERS,
      content: { "application/json": { schema: IssuedSessionDtoSchema } },
    },
    400: JSON_ERROR_RESPONSES[400],
    401: JSON_ERROR_RESPONSES[401],
    409: JSON_ERROR_RESPONSES[409],
    500: JSON_ERROR_RESPONSES[500],
    503: JSON_ERROR_RESPONSES[503],
  },
});

const logoutRoute = createRoute({
  method: "post",
  path: "/v1/session/logout",
  tags: ["session"],
  summary: "Revoke the current session",
  description: SESSION_VERSION_EXCEPTION,
  security: BEARER_SECURITY,
  parameters: [CSRF_PARAMETER, IDEMPOTENCY_PARAMETER],
  responses: {
    204: {
      description: "The current session was revoked.",
      headers: CORRELATION_RESPONSE_HEADERS,
    },
    400: JSON_ERROR_RESPONSES[400],
    401: JSON_ERROR_RESPONSES[401],
    403: JSON_ERROR_RESPONSES[403],
    409: JSON_ERROR_RESPONSES[409],
    500: JSON_ERROR_RESPONSES[500],
    503: JSON_ERROR_RESPONSES[503],
  },
});

const rotateRoute = createRoute({
  method: "post",
  path: "/v1/session/rotate",
  tags: ["session"],
  summary: "Atomically rotate the current session",
  description: `${SESSION_VERSION_EXCEPTION} A retry with the original bearer/CSRF tokens and Idempotency-Key replays the replacement tokens without rerunning rotation.`,
  security: BEARER_SECURITY,
  parameters: [CSRF_PARAMETER, IDEMPOTENCY_PARAMETER],
  responses: {
    200: {
      description: "Replacement tokens were issued and the old session was revoked atomically.",
      headers: CORRELATION_RESPONSE_HEADERS,
      content: { "application/json": { schema: IssuedSessionDtoSchema } },
    },
    400: JSON_ERROR_RESPONSES[400],
    401: JSON_ERROR_RESPONSES[401],
    403: JSON_ERROR_RESPONSES[403],
    409: JSON_ERROR_RESPONSES[409],
    500: JSON_ERROR_RESPONSES[500],
    503: JSON_ERROR_RESPONSES[503],
  },
});

const currentSessionRoute = createRoute({
  method: "get",
  path: "/v1/session",
  tags: ["session"],
  summary: "Read the current actor within an authorized scope",
  description: "M-003 has no bearer-only introspection port; this route performs a fresh read-authorization decision instead of caching session claims.",
  security: BEARER_SECURITY,
  request: { query: CurrentSessionQuerySchema },
  responses: {
    200: {
      description: "The current secret-free actor after a fresh read-authorization decision.",
      headers: CORRELATION_RESPONSE_HEADERS,
      content: { "application/json": { schema: CurrentSessionDtoSchema } },
    },
    400: JSON_ERROR_RESPONSES[400],
    401: JSON_ERROR_RESPONSES[401],
    403: JSON_ERROR_RESPONSES[403],
    500: JSON_ERROR_RESPONSES[500],
    503: JSON_ERROR_RESPONSES[503],
  },
});

const sseRoute = createRoute({
  method: "get",
  path: "/v1/events",
  tags: ["realtime"],
  summary: "Subscribe to permission-scoped object events",
  security: BEARER_SECURITY,
  request: { query: SseQuerySchema },
  responses: {
    200: {
      description: "SSE stream authorized for the requested tenant/object/read scope.",
      headers: {
        ...CORRELATION_RESPONSE_HEADERS,
        "content-type": {
          description: "Server-sent event stream.",
          schema: { type: "string" },
        },
      },
      content: { "text/event-stream": { schema: { type: "string" } } },
    },
    400: JSON_ERROR_RESPONSES[400],
    401: JSON_ERROR_RESPONSES[401],
    403: JSON_ERROR_RESPONSES[403],
    500: JSON_ERROR_RESPONSES[500],
    503: JSON_ERROR_RESPONSES[503],
  },
});

function requireRecord(value: unknown, field: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new ApiRealtimeError(
      "APIREALTIME_INVALID_INPUT",
      `${field} must be an object.`,
      400,
      { field },
    );
  }
  return value as Record<string, unknown>;
}

function requireIdentityAccess(value: IdentityAccess): IdentityAccess {
  const record = requireRecord(value, "identityAccess");
  const methods = [
    "authenticate",
    "authorize",
    "rotateSession",
    "revokeSession",
    "verifyCsrf",
    "projectApiDto",
  ] as const;
  if (methods.some((method) => typeof record[method] !== "function")) {
    throw new ApiRealtimeError(
      "APIREALTIME_INVALID_INPUT",
      "identityAccess must be a composed M-003 IdentityAccess instance.",
      400,
      { field: "identityAccess" },
    );
  }
  return value;
}

function requireLogger(value: ServerLogger | undefined): ServerLogger | undefined {
  if (value === undefined) {
    return undefined;
  }
  const record = requireRecord(value, "logger");
  if (typeof record.info !== "function") {
    throw new ApiRealtimeError(
      "APIREALTIME_INVALID_INPUT",
      "logger must provide info(message).",
      400,
      { field: "logger" },
    );
  }
  return value;
}

function requireClock(value: Clock | undefined): Clock {
  if (value === undefined) {
    return SYSTEM_CLOCK;
  }
  const record = requireRecord(value, "clock");
  if (typeof record.now !== "function") {
    throw new ApiRealtimeError(
      "APIREALTIME_INVALID_INPUT",
      "clock must provide now().",
      400,
      { field: "clock" },
    );
  }
  return value;
}

function requirePgClient(value: PgClient): PgClient {
  const record = requireRecord(value, "pgClient");
  if (typeof record.connect !== "function") {
    throw new ApiRealtimeError(
      "APIREALTIME_INVALID_INPUT",
      "pgClient must provide connect().",
      400,
      { field: "pgClient" },
    );
  }
  return value;
}

function requirePoolFactory(value: PgPoolFactory | undefined): PgPoolFactory {
  if (value === undefined) {
    return createPostgresPool;
  }
  if (typeof value !== "function") {
    throw new ApiRealtimeError(
      "APIREALTIME_INVALID_INPUT",
      "poolFactory must be a function.",
      400,
      { field: "poolFactory" },
    );
  }
  return value;
}

function requirePool(value: ServerPgPool): ServerPgPool {
  const record = requireRecord(value, "pool");
  if (typeof record.connect !== "function") {
    throw new ApiRealtimeError(
      "APIREALTIME_INVALID_INPUT",
      "The server pool must provide connect().",
      400,
      { field: "pool" },
    );
  }
  if (typeof record.end !== "function") {
    throw new ApiRealtimeError(
      "APIREALTIME_INVALID_INPUT",
      "The server pool must provide end().",
      400,
      { field: "pool" },
    );
  }
  return value;
}

function toActorDto(actor: IdentityActor): ActorDto {
  return {
    id: actor.id,
    kind: actor.kind,
    employerId: actor.employerId,
    roles: [...actor.roles],
    permissions: [...actor.permissions],
    projectAssignments: actor.projectAssignments.map((assignment) => ({
      projectId: assignment.projectId,
      scopes: [...assignment.scopes],
    })),
  };
}

function toIssuedSessionDto(session: AuthenticatedSession): IssuedSessionDto {
  return {
    token: session.token,
    csrfToken: session.csrfToken,
    expiresAt: session.expiresAt,
    actor: toActorDto(session.actor),
  };
}

export interface CreateHttpServerOptions {
  readonly identityAccess: IdentityAccess;
  readonly appContext: AppContext;
  readonly logger?: ServerLogger;
  readonly sseHub?: SseHub;
  readonly idempotencyStore?: InMemoryIdempotencyStore;
  readonly readinessCheck?: () => boolean | Promise<boolean>;
}

// START_CONTRACT: createHttpServer
// INPUTS: Composed M-003 IdentityAccess, secret-free AppContext and optional safe logger/SSE/idempotency/readiness seams.
// OUTPUTS: OpenAPIHono app with validated session routes, stable errors, correlation/security headers, probes and permission-scoped SSE.
// ERRORS: Zod/domain/adapter failures use the stable envelope; invalid payloads are rejected before SessionService mutation.
// END_CONTRACT: createHttpServer
// START_BLOCK_CREATE_HTTP_SERVER
export function createHttpServer(
  options: CreateHttpServerOptions,
): HttpServer {
  const record = requireRecord(options, "options");
  const identityAccess = requireIdentityAccess(record.identityAccess as IdentityAccess);
  const appContext = record.appContext as AppContext;
  if (
    appContext === null ||
    typeof appContext !== "object" ||
    typeof appContext.correlation?.createId !== "function"
  ) {
    throw new ApiRealtimeError(
      "APIREALTIME_INVALID_INPUT",
      "appContext must be a secret-free M-001 AppContext.",
      400,
      { field: "appContext" },
    );
  }
  const logger = requireLogger(record.logger as ServerLogger | undefined);
  const sessionService = new SessionService(identityAccess);
  const sseHub = record.sseHub instanceof SseHub
    ? record.sseHub
    : new SseHub(logger);
  const idempotencyStore = record.idempotencyStore instanceof InMemoryIdempotencyStore
    ? record.idempotencyStore
    : new InMemoryIdempotencyStore();
  const readinessCheck = record.readinessCheck as CreateHttpServerOptions["readinessCheck"];
  if (readinessCheck !== undefined && typeof readinessCheck !== "function") {
    throw new ApiRealtimeError(
      "APIREALTIME_INVALID_INPUT",
      "readinessCheck must be a function.",
      400,
      { field: "readinessCheck" },
    );
  }

  const app = new OpenAPIHono<ApiEnv>({
    // START_BLOCK_VALIDATE_REQUEST
    defaultHook: (result) => {
      if (!result.success) {
        logSafely(
          logger,
          `${API_REALTIME_LOG_MARKERS.validateRequest} Request schema validation failed.`,
        );
        const mapped = errorFromZod(result.error);
        throw new ApiRealtimeError(
          "APIREALTIME_INVALID_INPUT",
          mapped.message,
          mapped.status,
          { ...(mapped.details === undefined ? {} : { details: mapped.details }) },
        );
      }
    },
    // END_BLOCK_VALIDATE_REQUEST
  });

  app.use("*", securityHeadersMiddleware(), correlationMiddleware(appContext));
  app.use("/v1/session/login", validateJsonBody(LoginRequestSchema, logger));
  app.use("/v1/session/login", createLoginIdempotencyMiddleware(idempotencyStore));
  app.use(
    "/v1/session/logout",
    bearerAuthenticationMiddleware,
    createSessionReplayMiddleware(idempotencyStore),
    createCsrfMiddleware(sessionService),
    createSessionIdempotencyMiddleware(idempotencyStore),
  );
  app.use(
    "/v1/session/rotate",
    bearerAuthenticationMiddleware,
    createSessionReplayMiddleware(idempotencyStore),
    createCsrfMiddleware(sessionService),
    createSessionIdempotencyMiddleware(idempotencyStore),
  );
  app.use("/v1/session", bearerAuthenticationMiddleware);
  app.use("/v1/events", bearerAuthenticationMiddleware);

  app.onError((error, c) => {
    const mapped = toHttpError(error);
    const correlationId = requestCorrelationId(c);
    c.set("correlationId", correlationId);
    applySecurityHeaders(c);
    c.header("x-correlation-id", correlationId);
    if (mapped.status === 401) {
      c.header("www-authenticate", "Bearer");
    }
    logSafely(logger, `${API_REALTIME_LOG_MARKERS.requestRejected} Request rejected.`);
    return c.json(
      createErrorEnvelope(mapped, correlationId),
      mapped.status as ContentfulStatusCode,
    );
  });

  app.notFound((c) => {
    const correlationId = requestCorrelationId(c);
    c.set("correlationId", correlationId);
    applySecurityHeaders(c);
    c.header("x-correlation-id", correlationId);
    logSafely(logger, `${API_REALTIME_LOG_MARKERS.notFound} Route not found.`);
    return c.json(
      createErrorEnvelope({
        status: 404,
        code: "APIREALTIME_NOT_FOUND",
        message: "The requested route was not found.",
      }, correlationId),
      404,
    );
  });

  const registry = app.openAPIRegistry;
  registry.register("ActorDto", ActorDtoSchema);
  registry.register("IssuedSessionDto", IssuedSessionDtoSchema);
  registry.register("CurrentSessionDto", CurrentSessionDtoSchema);
  registry.register("LoginRequest", LoginRequestSchema);
  registry.register("ErrorEnvelope", ErrorEnvelopeSchema);
  registry.register("HealthResponse", HealthResponseSchema);
  registry.register("ReadyResponse", ReadyResponseSchema);
  registry.registerComponent("securitySchemes", "bearerAuth", {
    type: "http",
    scheme: "bearer",
    bearerFormat: "opaque",
  });

  app.openapi(healthRoute, (c) => c.json({ status: "ok" as const }, 200));

  app.openapi(readyRoute, async (c) => {
    let ready = readinessCheck === undefined;
    if (readinessCheck !== undefined) {
      try {
        ready = await readinessCheck();
      } catch {
        ready = false;
      }
    }
    if (!ready) {
      throw new ApiRealtimeError(
        "APIREALTIME_NOT_READY",
        "The server is not ready.",
        503,
      );
    }
    return c.json({ status: "ready" as const }, 200);
  });

  app.openapi(loginRoute, async (c) => {
    const input = c.req.valid("json");
    const session = await sessionService.create(input);
    return c.json(toIssuedSessionDto(session), 200);
  });

  app.openapi(logoutRoute, async (c) => {
    await sessionService.revoke({
      token: requestBearerToken(c),
      csrfToken: c.req.header("x-csrf-token") ?? "",
    });
    return c.body(null, 204);
  });

  app.openapi(rotateRoute, async (c) => {
    const session = await sessionService.rotate({
      token: requestBearerToken(c),
      csrfToken: c.req.header("x-csrf-token") ?? "",
    });
    return c.json(toIssuedSessionDto(session), 200);
  });

  app.openapi(currentSessionRoute, async (c) => {
    const query = c.req.valid("query");
    if (!query.permission.endsWith(":read")) {
      throw new ApiRealtimeError(
        "APIREALTIME_INVALID_INPUT",
        "A read permission is required.",
        400,
        { field: "permission" },
      );
    }
    const decision = await sessionService.authorize({
      token: requestBearerToken(c),
      permission: query.permission,
      resource: { kind: query.resourceKind, id: query.resourceId },
    });
    return c.json({ actor: toActorDto(decision.actor) }, 200);
  });

  app.openapi(sseRoute, async (c) => {
    const query = c.req.valid("query");
    if (!query.permission.endsWith(":read")) {
      throw new ApiRealtimeError(
        "APIREALTIME_INVALID_INPUT",
        "A read permission is required.",
        400,
        { field: "permission" },
      );
    }
    const token = requestBearerToken(c);
    const decision = await sessionService.authorize({
      token,
      permission: query.permission,
      resource: { kind: query.resourceKind, id: query.resourceId },
    });
    let subscription: SseSubscription | undefined;
    return streamSSE(c, async (stream) => {
      const closeStream = (): void => {
        subscription?.close();
        void stream.close().catch(() => undefined);
      };
      stream.onAbort(closeStream);
      subscription = sseHub.subscribe({
        decision,
        write: async (frame) => {
          await stream.write(frame);
        },
        project: async (data) => sessionService.projectApiDto({
          token,
          permission: decision.permission,
          resource: {
            kind: decision.resource.kind,
            id: decision.resource.id,
          },
          data,
        }),
        close: async () => {
          await stream.close();
        },
      });
      try {
        await stream.writeSSE({
          event: "ready",
          data: JSON.stringify({ status: "connected" }),
        });
        while (!stream.aborted && !stream.closed) {
          await stream.sleep(SSE_HEARTBEAT_MS);
          if (!stream.aborted && !stream.closed && subscription !== undefined) {
            await sseHub.heartbeat(subscription);
          }
        }
      } finally {
        subscription.close();
      }
    }, () => {
      subscription?.close();
      logSafely(logger, "[ApiRealtime][SseHub][BLOCK_STREAM_ERROR] SSE stream closed.");
    });
  });

  app.doc("/openapi.json", {
    openapi: "3.1.0",
    info: {
      title: "SUP API",
      version: "1.0.0",
      description: "Validated, authorized and permission-scoped SUP HTTP API.",
    },
    tags: [
      { name: "operations", description: "Liveness and readiness probes." },
      { name: "session", description: "Revocable M-003 session lifecycle." },
      { name: "realtime", description: "Permission-scoped server-sent events." },
    ],
  });

  Object.defineProperty(app, HTTP_SERVER_IDEMPOTENCY_STORE, {
    value: idempotencyStore,
  });
  return app as HttpServer;
}
// END_BLOCK_CREATE_HTTP_SERVER

export interface CreateCompositionRootOptions extends Omit<CreateHttpServerOptions, "appContext"> {
  readonly config: ServerRuntimeConfig;
  readonly clock?: Clock;
  readonly pgClient?: PgClient;
  readonly poolFactory?: PgPoolFactory;
}

export interface ServerCompositionRoot {
  readonly app: HttpServer;
  readonly registry: OpenApiRegistry;
  readonly appContext: AppContext;
  readonly foundation: DatabaseFoundation;
  readonly sessionService: SessionService;
  readonly sseHub: SseHub;
  readonly shutdown: () => Promise<void>;
}

// START_CONTRACT: createCompositionRoot
// INPUTS: ServerRuntimeConfig, injected M-003 IdentityAccess and optional PgClient/logger/clock plus explicit test/lifecycle seams.
// OUTPUTS: Promise of HTTP app, secret-free AppContext, M-002 foundation and idempotent shutdown owning any pool constructed here.
// ERRORS: Malformed injections fail before use; startup failures are fixed secret-free ApiRealtimeErrors after cleanup is awaited.
// END_CONTRACT: createCompositionRoot
// START_BLOCK_CREATE_COMPOSITION_ROOT
export async function createCompositionRoot(
  options: CreateCompositionRootOptions,
): Promise<ServerCompositionRoot> {
  const record = requireRecord(options, "options");
  const config = record.config as ServerRuntimeConfig;
  if (
    config === null ||
    typeof config !== "object" ||
    config.publicConfig === undefined ||
    typeof config.databaseUrl !== "string"
  ) {
    throw new ApiRealtimeError(
      "APIREALTIME_INVALID_INPUT",
      "config must be a validated ServerRuntimeConfig.",
      400,
      { field: "config" },
    );
  }
  const identityAccess = requireIdentityAccess(record.identityAccess as IdentityAccess);
  const logger = requireLogger(record.logger as ServerLogger | undefined);
  const clock = requireClock(record.clock as Clock | undefined);
  const poolFactory = requirePoolFactory(record.poolFactory as PgPoolFactory | undefined);
  const injectedClient = record.pgClient === undefined
    ? undefined
    : requirePgClient(record.pgClient as PgClient);
  const appContext = createAppContext(config.publicConfig, { now: clock.now() });

  const startupFailure = (): ApiRealtimeError => {
    logSafely(logger, `${API_REALTIME_LOG_MARKERS.startupFailed} Server startup failed.`);
    return new ApiRealtimeError(
      "APIREALTIME_STARTUP_FAILED",
      "The server could not be initialized.",
      500,
    );
  };
  const cleanupFailedStartup = async (
    poolToClose: ServerPgPool | undefined,
    hubToClose: SseHub | undefined,
    storeToClose: InMemoryIdempotencyStore | undefined,
  ): Promise<void> => {
    const cleanupTasks: Promise<unknown>[] = [];
    if (hubToClose !== undefined) {
      cleanupTasks.push(Promise.resolve().then(() => hubToClose.close()));
    }
    if (storeToClose !== undefined) {
      cleanupTasks.push(Promise.resolve().then(() => storeToClose.close()));
    }
    if (poolToClose !== undefined) {
      cleanupTasks.push(Promise.resolve().then(() => poolToClose.end()));
    }
    const results = await Promise.allSettled(cleanupTasks);
    if (results.some((result) => result.status === "rejected")) {
      logSafely(logger, `${API_REALTIME_LOG_MARKERS.startupFailed} Startup cleanup failed.`);
    }
  };

  let pool: ServerPgPool | undefined;
  let client: PgClient;
  if (injectedClient !== undefined) {
    client = injectedClient;
  } else {
    try {
      const candidate = poolFactory(config.databaseUrl);
      pool = candidate;
      pool = requirePool(candidate);
      client = createPgClientAdapter(pool);
    } catch {
      await cleanupFailedStartup(pool, undefined, undefined);
      throw startupFailure();
    }
  }

  let foundation: DatabaseFoundation;
  try {
    foundation = createDatabaseFoundation({
      client,
      clock,
      ...(logger === undefined ? {} : { logger }),
    });
  } catch {
    await cleanupFailedStartup(pool, undefined, undefined);
    throw startupFailure();
  }

  const sseHub = record.sseHub instanceof SseHub
    ? record.sseHub
    : new SseHub(logger);
  const idempotencyStore = record.idempotencyStore instanceof InMemoryIdempotencyStore
    ? record.idempotencyStore
    : new InMemoryIdempotencyStore();
  const configuredReadinessCheck = record.readinessCheck as CreateHttpServerOptions["readinessCheck"];
  const readinessCheck = configuredReadinessCheck ?? (async () => {
    const connection = await client.connect();
    try {
      return true;
    } finally {
      await connection.close();
    }
  });

  let app: HttpServer;
  try {
    app = createHttpServer({
      identityAccess,
      appContext,
      ...(logger === undefined ? {} : { logger }),
      sseHub,
      idempotencyStore,
      readinessCheck,
    });
  } catch {
    await cleanupFailedStartup(pool, sseHub, idempotencyStore);
    throw startupFailure();
  }

  let shutdownPromise: Promise<void> | undefined;
  const shutdown = (): Promise<void> => {
    shutdownPromise ??= (async () => {
      await sseHub.close();
      idempotencyStore.close();
      if (pool !== undefined) {
        try {
          await pool.end();
        } catch {
          logSafely(logger, `${API_REALTIME_LOG_MARKERS.shutdown} Pool shutdown failed.`);
          throw new ApiRealtimeError(
            "APIREALTIME_SHUTDOWN_FAILED",
            "The server pool could not be shut down.",
            500,
          );
        }
      }
      logSafely(logger, `${API_REALTIME_LOG_MARKERS.shutdown} Server resources shut down.`);
    })();
    return shutdownPromise;
  };

  return Object.freeze({
    app,
    registry: app.openAPIRegistry,
    appContext,
    foundation,
    sessionService: new SessionService(identityAccess),
    sseHub,
    shutdown,
  });
}
// END_BLOCK_CREATE_COMPOSITION_ROOT

export * from "./errors";
export * from "./http-types";
export * from "./middleware";
export * from "./pg";
export * from "./schemas";
export * from "./sse";
