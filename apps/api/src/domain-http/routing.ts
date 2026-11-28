// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Register documented M-065 routes with bearer/CSRF authentication, If-Match, idempotency, stable errors and marker-only logging.
// SCOPE: Route helper, middleware, idempotency store and OpenAPI wiring; handlers stay in thin route modules.
// DEPENDS: M-007 ApiEnv/middleware conventions, M-065 errors/DTOs and the Hono zod-openapi library.
// LINKS: docs/modules/M-065.xml; docs/verification/V-M-065.xml
// END_MODULE_CONTRACT

// START_MODULE_MAP
// domainCorrelationMiddleware/domainAuthMiddleware -> request-local correlation and M-007-owned session verification
// parseExpectedVersion -> required If-Match for versioned commands
// InMemoryDomainIdempotencyStore/withIdempotency -> actor-scoped replay of successful mutations
// registerRoutes -> creates every OpenAPI route and wraps handlers with the shared middleware contract
// domainErrorHandler/domainNotFoundHandler -> the stable DOMAINHTTP_* envelope
// END_MODULE_MAP

// START_CHANGE_SUMMARY
// - Add the shared M-065 routing helper, correlation/auth middleware and OpenAPI response contract.
// - Require If-Match on versioned commands and reject malformed/missing preconditions as DOMAINHTTP_INVALID_INPUT.
// - Replay successful idempotent mutations; reject a reused key with a different request fingerprint.
// - Keep logs to fixed markers and map every failure through the stable envelope.
// END_CHANGE_SUMMARY

import { createHash } from "node:crypto";
import { createRoute, type OpenAPIHono } from "@hono/zod-openapi";
import type { Context, MiddlewareHandler } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import type { ZodType } from "zod";
import { z } from "zod";
import type { ApiEnv, ServerLogger } from "../api/http-types";
import type { DomainHttpActor, DomainHttpAuthPort } from "./contract";
import {
  DOMAIN_HTTP_LOG_MARKERS,
  DomainHttpError,
  createDomainErrorEnvelope,
  invalidInput,
  toDomainHttpError,
  unauthenticated,
} from "./errors";

export const DOMAIN_ERROR_ENVELOPE_SCHEMA = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
    correlationId: z.string(),
    field: z.string().optional(),
    details: z
      .array(z.object({ path: z.string(), message: z.string() }))
      .optional(),
  }),
});

const BEARER_PATTERN = /^Bearer ([A-Za-z0-9_-]{43})$/i;
const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9._:-]{8,128}$/;
const CORRELATION_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;

export interface DomainRouteInput {
  readonly actor: DomainHttpActor;
  readonly body: unknown;
  readonly query: unknown;
  readonly params: Readonly<Record<string, string>>;
  readonly expectedVersion: bigint | undefined;
  readonly idempotencyKey: string | undefined;
  readonly correlationId: string;
}

export interface DomainRouteSpec {
  readonly method: "get" | "post" | "patch" | "put" | "delete";
  readonly path: string;
  readonly tag: string;
  readonly summary: string;
  readonly body?: ZodType;
  readonly query?: ZodType;
  readonly response?: ZodType;
  readonly status?: 200 | 201 | 204;
  readonly versioned?: boolean;
  readonly idempotent?: boolean;
  readonly handler: (input: DomainRouteInput) => Promise<unknown>;
}

interface CachedIdempotentResult {
  readonly fingerprint: string;
  readonly result: unknown;
}

export class InMemoryDomainIdempotencyStore {
  private readonly entries = new Map<string, CachedIdempotentResult>();

  lookup(key: string): CachedIdempotentResult | undefined {
    return this.entries.get(key);
  }

  set(key: string, entry: CachedIdempotentResult): void {
    this.entries.set(key, entry);
  }

  clear(): void {
    this.entries.clear();
  }

  get size(): number {
    return this.entries.size;
  }
}

function logSafely(logger: ServerLogger | undefined, message: string): void {
  try {
    logger?.info(message);
  } catch {
    // Observability must never change the response.
  }
}

// START_CONTRACT: domainCorrelationMiddleware
// INPUTS: Optional bounded x-correlation-id or a parent M-007 correlation id.
// OUTPUTS: A validated request id on ApiVariables and every response.
// ERRORS: Malformed client ids are replaced by a generated id and never echoed.
// END_CONTRACT: domainCorrelationMiddleware
export function domainCorrelationMiddleware(): MiddlewareHandler<ApiEnv> {
  return async (c, next) => {
    const parent = c.get("correlationId");
    const supplied = c.req.header("x-correlation-id");
    const correlationId =
      parent ??
      (supplied !== undefined && CORRELATION_PATTERN.test(supplied)
        ? supplied
        : crypto.randomUUID());
    c.set("correlationId", correlationId);
    c.header("x-correlation-id", correlationId);
    await next();
  };
}

function bearerToken(c: Context<ApiEnv>): string {
  const header = c.req.header("authorization");
  const match = header === undefined ? undefined : BEARER_PATTERN.exec(header);
  const token = match?.[1];
  if (token === undefined) {
    c.header("www-authenticate", "Bearer");
    throw unauthenticated();
  }
  return token;
}

function requestCsrf(c: Context<ApiEnv>): string {
  return c.req.header("x-csrf-token") ?? "";
}

function isMutation(method: string): boolean {
  return method !== "GET" && method !== "HEAD" && method !== "OPTIONS";
}

// START_CONTRACT: domainAuthMiddleware
// INPUTS: Authorization bearer token and, for mutations, X-CSRF-Token; the M-007-owned auth port.
// OUTPUTS: A request-fresh actor in ApiVariables before any route validation or domain call.
// ERRORS: Missing/invalid sessions map later to DOMAINHTTP_UNAUTHENTICATED; CSRF failures to policy.
// END_CONTRACT: domainAuthMiddleware
export function domainAuthMiddleware(auth: DomainHttpAuthPort): MiddlewareHandler<ApiEnv> {
  return async (c, next) => {
    if (c.req.path.endsWith("/openapi.json")) {
      await next();
      return;
    }
    const token = bearerToken(c);
    const csrfToken = requestCsrf(c);
    const actor = isMutation(c.req.method)
      ? await auth.authenticateMutation(token, csrfToken)
      : await auth.authenticate(token, csrfToken);
    c.set("actor", actor);
    await next();
  };
}

// START_CONTRACT: parseExpectedVersion
// INPUTS: Required If-Match header with a quoted or unquoted non-negative bigint version.
// OUTPUTS: The expected bigint version for the domain command.
// ERRORS: Missing/malformed preconditions are DOMAINHTTP_INVALID_INPUT before any business call.
// END_CONTRACT: parseExpectedVersion
export function parseExpectedVersion(c: Context<ApiEnv>): bigint {
  const header = c.req.header("if-match");
  const match =
    header === undefined
      ? undefined
      : /^(?:"(0|[1-9][0-9]{0,127})"|(0|[1-9][0-9]{0,127}))$/.exec(header);
  const version = match?.[1] ?? match?.[2];
  if (version === undefined) {
    throw invalidInput("if-match", "A valid If-Match expected version is required.");
  }
  return BigInt(version);
}

function requestFingerprint(c: Context<ApiEnv>, actorId: string, body: unknown): string {
  const hash = createHash("sha256");
  hash.update(c.req.method);
  hash.update("\u0000");
  hash.update(c.req.path);
  hash.update("\u0000");
  hash.update(c.req.url.split("?", 2)[1] ?? "");
  hash.update("\u0000");
  hash.update(actorId);
  hash.update("\u0000");
  hash.update(c.req.header("if-match") ?? "");
  hash.update("\u0000");
  hash.update(JSON.stringify(body ?? null));
  return hash.digest("hex");
}

function requireIdempotencyKey(c: Context<ApiEnv>): string {
  const key = c.req.header("idempotency-key");
  if (key === undefined || !IDEMPOTENCY_KEY_PATTERN.test(key)) {
    throw invalidInput("idempotency-key", "A valid Idempotency-Key header is required.");
  }
  return key;
}

async function withIdempotency(
  c: Context<ApiEnv>,
  store: InMemoryDomainIdempotencyStore,
  logger: ServerLogger | undefined,
  actor: DomainHttpActor,
  body: unknown,
  execute: () => Promise<unknown>,
): Promise<unknown> {
  const suppliedKey = requireIdempotencyKey(c);
  const key = `${actor.id}\u0000${suppliedKey}`;
  const fingerprint = requestFingerprint(c, actor.id, body);
  const existing = store.lookup(key);
  if (existing !== undefined) {
    if (existing.fingerprint !== fingerprint) {
      throw invalidInput(
        "idempotency-key",
        "The idempotency key was already used for a different request.",
      );
    }
    logSafely(logger, `${DOMAIN_HTTP_LOG_MARKERS.idempotentReplay} Idempotent response replayed.`);
    return existing.result;
  }
  const result = await execute();
  store.set(key, { fingerprint, result });
  return result;
}

function errorResponses(): Record<number, unknown> {
  const headers = {
    "x-correlation-id": {
      description: "Request correlation id.",
      schema: { type: "string" },
    },
  };
  const response = (description: string, challenge = false) => ({
    description,
    headers: challenge
      ? {
          ...headers,
          "www-authenticate": {
            description: "Bearer authentication challenge.",
            required: true,
            schema: { type: "string" },
          },
        }
      : headers,
    content: { "application/json": { schema: DOMAIN_ERROR_ENVELOPE_SCHEMA } },
  });
  return {
    400: response("DOMAINHTTP_INVALID_INPUT: schema, query, header or precondition validation failed."),
    401: response("DOMAINHTTP_UNAUTHENTICATED: bearer session missing, invalid or expired.", true),
    403: response("DOMAINHTTP_POLICY_VIOLATION: domain permission, CSRF or scope denial."),
    404: response("DOMAINHTTP_NOT_FOUND: aggregate absent or invisible in the caller scope."),
    409: response("DOMAINHTTP_VERSION_CONFLICT: stale If-Match or incompatible idempotency reuse."),
    500: response("DOMAINHTTP_INTERNAL: the request could not be completed."),
  };
}

// START_CONTRACT: registerRoutes
// INPUTS: The OpenAPI Hono app, route specs, auth seam, idempotency store and safe logger.
// OUTPUTS: Documented routes whose handlers receive validated body/query, actor and expected version.
// ERRORS: Validation failures and domain refusals are mapped by the app error handler.
// END_CONTRACT: registerRoutes
export function registerRoutes(
  app: OpenAPIHono<ApiEnv>,
  specs: readonly DomainRouteSpec[],
  options: {
    readonly store: InMemoryDomainIdempotencyStore;
    readonly logger?: ServerLogger | undefined;
  },
): void {
  for (const spec of specs) {
    const request: Record<string, unknown> = {};
    if (spec.body !== undefined) {
      request.body = {
        required: true,
        content: { "application/json": { schema: spec.body } },
      };
    }
    if (spec.query !== undefined) {
      request.query = spec.query;
    }
    const successStatus = spec.status ?? 200;
    const success =
      successStatus === 204
        ? { description: "No content." }
        : {
            description: "Validated domain DTO.",
            headers: {
              "x-correlation-id": {
                description: "Request correlation id.",
                schema: { type: "string" },
              },
            },
            ...(spec.response === undefined
              ? {}
              : { content: { "application/json": { schema: spec.response } } }),
          };
    const route = createRoute({
      method: spec.method,
      path: spec.path,
      tags: [spec.tag],
      summary: spec.summary,
      ...(Object.keys(request).length === 0 ? {} : { request }),
      responses: {
        [successStatus]: success,
        ...errorResponses(),
      },
    } as never);

    app.openapi(route as never, (async (c: Context<ApiEnv>) => {
      const actor = c.get("actor") as DomainHttpActor | undefined;
      if (actor === undefined) {
        throw unauthenticated();
      }
      const expectedVersion = spec.versioned === true ? parseExpectedVersion(c) : undefined;
      const body = spec.body === undefined ? undefined : validated(c, "json");
      const query = spec.query === undefined ? undefined : validated(c, "query");
      const execute = async (): Promise<unknown> =>
        spec.handler({
          actor,
          body,
          query,
          params: c.req.param(),
          expectedVersion,
          idempotencyKey: c.req.header("idempotency-key"),
          correlationId: c.get("correlationId") ?? crypto.randomUUID(),
        });
      const result =
        spec.idempotent === true
          ? await withIdempotency(c, options.store, options.logger, actor, body, execute)
          : await execute();
      const status = spec.status ?? 200;
      if (status === 204) {
        return c.body(null, 204);
      }
      return c.json(result as never, status as never);
    }) as never);
  }
}

// START_CONTRACT: domainErrorHandler
// INPUTS: Any thrown value and the request context.
// OUTPUTS: The stable DOMAINHTTP_* JSON envelope with correlation id and security headers.
// ERRORS: Unknown values become DOMAINHTTP_INTERNAL; no stack, SQL or payload is serialized.
// END_CONTRACT: domainErrorHandler
export function domainErrorHandler(
  logger?: ServerLogger,
): (error: Error, c: Context<ApiEnv>) => Response {
  return (error, c) => {
    const mapped = toDomainHttpError(error);
    const correlationId = c.get("correlationId") ?? crypto.randomUUID();
    c.set("correlationId", correlationId);
    c.header("x-correlation-id", correlationId);
    c.header("x-content-type-options", "nosniff");
    if (mapped.code === "DOMAINHTTP_UNAUTHENTICATED") {
      c.header("www-authenticate", "Bearer");
    }
    logSafely(logger, `${DOMAIN_HTTP_LOG_MARKERS.rejected} Request rejected.`);
    return c.json(
      createDomainErrorEnvelope(mapped, correlationId),
      mapped.status as ContentfulStatusCode,
    );
  };
}

export function domainNotFoundHandler(
  logger?: ServerLogger,
): (c: Context<ApiEnv>) => Response {
  return (c) => {
    const correlationId = c.get("correlationId") ?? crypto.randomUUID();
    c.header("x-correlation-id", correlationId);
    logSafely(logger, `${DOMAIN_HTTP_LOG_MARKERS.rejected} Route not found.`);
    return c.json(
      createDomainErrorEnvelope(
        new DomainHttpError("DOMAINHTTP_NOT_FOUND", {
          message: "The requested route was not found.",
        }),
        correlationId,
      ),
      404,
    );
  };
}

function validated(c: Context<ApiEnv>, target: "json" | "query"): unknown {
  return (c.req as unknown as { valid: (name: string) => unknown }).valid(target);
}

export const PAGINATION_QUERY = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(20),
});

export function paginate<T>(
  rows: readonly T[],
  page: number,
  pageSize: number,
): { readonly rows: readonly T[]; readonly total: number } {
  const start = (page - 1) * pageSize;
  return { rows: rows.slice(start, start + pageSize), total: rows.length };
}

export function commaList(value: string | undefined): readonly string[] {
  return value === undefined || value.length === 0
    ? []
    : value.split(",").map((entry) => entry.trim()).filter((entry) => entry.length > 0);
}

export function parseIsoDate(value: unknown, field: string): string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw invalidInput(field, `${field} must be an ISO date (YYYY-MM-DD).`);
  }
  return value;
}
