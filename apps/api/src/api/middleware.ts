// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Enforce HTTP boundaries for correlation, authentication, CSRF, authorization, body limits, idempotency and versions.
// SCOPE: Hono middleware and request-local state for M-007; no persistence entities or secret-bearing context.
// DEPENDS: M-001 AppContext, M-003 IdentityAccess/SessionService and M-007 API error/types contracts.
// LINKS: docs/modules/M-007.xml; docs/verification/V-M-007.xml
// END_MODULE_CONTRACT

// START_MODULE_MAP
// correlationMiddleware -> validated request correlation ID
// bearerAuthenticationMiddleware/createCsrfMiddleware -> M-003 session boundary
// createAuthorizationMiddleware -> fresh M-003 policy decision
// validateJsonBody/readBoundedText -> streaming-safe bounded JSON validation
// createIdempotencyMiddleware/createLoginIdempotencyMiddleware -> single-flight replay
// requireExpectedVersionMiddleware/assertExpectedVersion -> optimistic command guard
// END_MODULE_MAP

// START_CHANGE_SUMMARY
// - Add streaming-safe request limits and parser-only malformed JSON handling.
// - Add production login/session idempotency with rotate replay after token revocation.
// - Add Bearer challenge, authorization, CSRF and expected-version guards.
// - Keep tokens, payloads and connection details out of logs and AppContext.
// END_CHANGE_SUMMARY

import { createHash } from "node:crypto";
import type { Context, MiddlewareHandler } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import type { AppContext } from "@sup/runtime";
import type {
  AuthorizationResourceRef,
  IdentityPermission,
} from "@sup/domain/identity";
import type { SessionService } from "@sup/domain/identity";
import type { ZodType } from "zod";
import {
  API_REALTIME_LOG_MARKERS,
  ApiRealtimeError,
  errorFromZod,
  logSafely,
} from "./errors";
import type { ApiEnv, ServerLogger } from "./http-types";

const CORRELATION_ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;
const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9._:-]{8,128}$/;
const SESSION_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
export const MAX_JSON_BODY_BYTES = 65_536;
const DEFAULT_IDEMPOTENCY_TTL_MS = 900_000;
const DEFAULT_IDEMPOTENCY_MAX_ENTRIES = 1_000;

function invalidInput(field: string, message: string): never {
  throw new ApiRealtimeError(
    "APIREALTIME_INVALID_INPUT",
    message,
    400,
    { field },
  );
}

function authenticationRequired(c?: Context<ApiEnv>): never {
  c?.header("www-authenticate", "Bearer");
  throw new ApiRealtimeError(
    "APIREALTIME_UNAUTHENTICATED",
    "Authentication is required.",
    401,
    { field: "authorization" },
  );
}

export function applySecurityHeaders(c: Context<ApiEnv>): void {
  c.header("x-content-type-options", "nosniff");
  c.header("x-frame-options", "DENY");
  c.header("referrer-policy", "no-referrer");
  c.header("cross-origin-resource-policy", "same-origin");
  c.header(
    "content-security-policy",
    "default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
  );
  c.header(
    "permissions-policy",
    "camera=(), microphone=(), geolocation=()",
  );
  c.header("cache-control", "no-store");
}

// START_CONTRACT: correlationMiddleware
// INPUTS: Secret-free AppContext plus an optional bounded x-correlation-id request header.
// OUTPUTS: A validated request id in ApiVariables and every response, including failures.
// ERRORS: Malformed client ids are rejected without echoing the header value.
// END_CONTRACT: correlationMiddleware
export function correlationMiddleware(
  appContext: AppContext,
): MiddlewareHandler<ApiEnv> {
  return async (c, next) => {
    const supplied = c.req.header("x-correlation-id");
    if (supplied !== undefined && !CORRELATION_ID_PATTERN.test(supplied)) {
      invalidInput("x-correlation-id", "The correlation id is invalid.");
    }
    const correlationId = supplied ?? appContext.correlation.createId();
    c.set("correlationId", correlationId);
    c.header("x-correlation-id", correlationId);
    await next();
  };
}

export function securityHeadersMiddleware(): MiddlewareHandler<ApiEnv> {
  return async (c, next) => {
    applySecurityHeaders(c);
    await next();
  };
}

// START_CONTRACT: bearerAuthenticationMiddleware
// INPUTS: Authorization Bearer header containing an opaque M-003 token.
// OUTPUTS: Request-local bearerToken only; the token is never placed in AppContext or logs.
// ERRORS: Missing or malformed credentials receive a generic 401 before domain work.
// END_CONTRACT: bearerAuthenticationMiddleware
export const bearerAuthenticationMiddleware: MiddlewareHandler<ApiEnv> = async (
  c,
  next,
) => {
  const header = c.req.header("authorization");
  const match = header === undefined
    ? undefined
    : /^Bearer ([A-Za-z0-9_-]{43})$/i.exec(header);
  if (match?.[1] === undefined) {
    authenticationRequired(c);
  }
  c.set("bearerToken", match[1]);
  await next();
};

export function requestBearerToken(c: Context<ApiEnv>): string {
  const token = c.get("bearerToken");
  if (token === undefined) {
    authenticationRequired(c);
  }
  return token;
}

export function requestCsrfToken(c: Context<ApiEnv>): string {
  const token = c.req.header("x-csrf-token");
  return token !== undefined && SESSION_TOKEN_PATTERN.test(token) ? token : "";
}

// START_CONTRACT: createCsrfMiddleware
// INPUTS: Active bearer token and candidate X-CSRF-Token header.
// OUTPUTS: Fresh M-003 actor after server-side session and constant-time CSRF verification.
// ERRORS: M-003 session/CSRF errors are preserved and no token value is echoed.
// END_CONTRACT: createCsrfMiddleware
export function createCsrfMiddleware(
  sessionService: SessionService,
): MiddlewareHandler<ApiEnv> {
  return async (c, next) => {
    const actor = await sessionService.verifyCsrf({
      token: requestBearerToken(c),
      csrfToken: requestCsrfToken(c),
    });
    c.set("actor", actor);
    await next();
  };
}

// START_CONTRACT: createAuthorizationMiddleware
// INPUTS: SessionService, one allowlisted permission and an authoritative resource reference.
// OUTPUTS: Fresh actor/decision in request-local state after authentication, tenant, scope and CSRF checks.
// ERRORS: Every denial remains a generic M-003 typed error and occurs before the protected handler.
// END_CONTRACT: createAuthorizationMiddleware
export function createAuthorizationMiddleware(options: {
  readonly sessionService: SessionService;
  readonly permission: IdentityPermission;
  readonly resource: AuthorizationResourceRef;
}): MiddlewareHandler<ApiEnv> {
  return async (c, next) => {
    const decision = await options.sessionService.authorize({
      token: requestBearerToken(c),
      permission: options.permission,
      resource: options.resource,
      csrfToken: requestCsrfToken(c),
    });
    c.set("actor", decision.actor);
    c.set("authorization", decision);
    await next();
  };
}

// START_CONTRACT: requireExpectedVersionMiddleware
// INPUTS: Required If-Match header containing a quoted or unquoted non-negative bigint version.
// OUTPUTS: Parsed expectedVersion in request-local state before a mutation handler executes.
// ERRORS: Missing, malformed or unbounded preconditions receive a stable 400.
// END_CONTRACT: requireExpectedVersionMiddleware
// START_BLOCK_VALIDATE_EXPECTED_VERSION
export function requireExpectedVersionMiddleware(): MiddlewareHandler<ApiEnv> {
  return async (c, next) => {
    const header = c.req.header("if-match");
    const match = header === undefined
      ? undefined
      : /^(?:"(0|[1-9][0-9]{0,127})"|(0|[1-9][0-9]{0,127}))$/.exec(header);
    const version = match?.[1] ?? match?.[2];
    if (version === undefined) {
      invalidInput("if-match", "A valid If-Match expected version is required.");
    }
    c.set("expectedVersion", BigInt(version));
    await next();
  };
}
// END_BLOCK_VALIDATE_EXPECTED_VERSION

// START_CONTRACT: assertExpectedVersion
// INPUTS: Server-held current bigint version and the validated request expectation.
// OUTPUTS: No value when equal; otherwise a typed 409 before any business mutation.
// ERRORS: Malformed server state is an internal input error; stale state is APIREALTIME_VERSION_CONFLICT.
// END_CONTRACT: assertExpectedVersion
export function assertExpectedVersion(
  currentVersion: unknown,
  expectedVersion: bigint | undefined,
): void {
  if (expectedVersion === undefined) {
    invalidInput("if-match", "A valid If-Match expected version is required.");
  }
  let current: bigint;
  if (typeof currentVersion === "bigint") {
    current = currentVersion;
  } else if (
    typeof currentVersion === "number" &&
    Number.isSafeInteger(currentVersion) &&
    currentVersion >= 0
  ) {
    current = BigInt(currentVersion);
  } else if (
    typeof currentVersion === "string" &&
    /^(0|[1-9][0-9]{0,127})$/.test(currentVersion)
  ) {
    current = BigInt(currentVersion);
  } else {
    throw new ApiRealtimeError(
      "APIREALTIME_INTERNAL",
      "The current resource version is invalid.",
      500,
    );
  }
  if (current !== expectedVersion) {
    throw new ApiRealtimeError(
      "APIREALTIME_VERSION_CONFLICT",
      "The resource changed or no longer exists for the expected version.",
      409,
      { field: "if-match" },
    );
  }
}

interface BoundedBodyRequest {
  readonly headers: { readonly get: (name: string) => string | null };
  readonly body: ReadableStream<Uint8Array> | null;
}

async function readBoundedText(request: BoundedBodyRequest): Promise<string> {
  const contentLength = request.headers.get("content-length");
  if (
    contentLength !== null &&
    (!/^[0-9]{1,10}$/.test(contentLength) ||
      Number(contentLength) > MAX_JSON_BODY_BYTES)
  ) {
    invalidInput("body", "The JSON body exceeds the allowed size.");
  }
  if (request.body === null) {
    return "";
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      if (value.byteLength > MAX_JSON_BODY_BYTES - totalBytes) {
        await reader.cancel().catch(() => undefined);
        invalidInput("body", "The JSON body exceeds the allowed size.");
      }
      chunks.push(value);
      totalBytes += value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }

  const bytes = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    invalidInput("body", "The request body must be valid JSON.");
  }
}

// START_CONTRACT: validateJsonBody
// INPUTS: A Zod schema and a bounded JSON request body.
// OUTPUTS: Validated data in Hono's validated-request store and a bounded replacement raw body for downstream framework parsing.
// ERRORS: Malformed JSON, oversized bodies and schema failures return APIREALTIME_INVALID_INPUT without domain mutation.
// END_CONTRACT: validateJsonBody
// START_BLOCK_VALIDATE_REQUEST
export function validateJsonBody<TSchema extends ZodType<Record<string, unknown>>>(
  schema: TSchema,
  logger?: ServerLogger,
): MiddlewareHandler<ApiEnv> {
  return async (c, next) => {
    let value: unknown;
    let bodyText: string;
    try {
      bodyText = await readBoundedText(c.req.raw);
      value = JSON.parse(bodyText) as unknown;
    } catch (error) {
      if (error instanceof ApiRealtimeError) {
        throw error;
      }
      logSafely(logger, `${API_REALTIME_LOG_MARKERS.validateRequest} Request body validation failed.`);
      invalidInput("body", "The request body must be valid JSON.");
    }
    c.set(
      "bodyFingerprint",
      createHash("sha256").update(bodyText).digest("hex"),
    );
    const result = schema.safeParse(value);
    if (!result.success) {
      logSafely(logger, `${API_REALTIME_LOG_MARKERS.validateRequest} Request schema validation failed.`);
      const mapped = errorFromZod(result.error);
      throw new ApiRealtimeError(
        "APIREALTIME_INVALID_INPUT",
        mapped.message,
        mapped.status,
        { ...(mapped.details === undefined ? {} : { details: mapped.details }) },
      );
    }
    const rawRequest = c.req.raw;
    const replacement = new Request(rawRequest.url, {
      method: rawRequest.method,
      headers: rawRequest.headers,
      ...(rawRequest.method === "GET" || rawRequest.method === "HEAD"
        ? {}
        : { body: bodyText }),
    });
    c.req.raw = replacement as typeof rawRequest;
    c.req.addValidatedData("json", result.data);
    c.set("validatedJson", result.data);
    await next();
  };
}
// END_BLOCK_VALIDATE_REQUEST

interface CachedIdempotencyResponse {
  readonly status: number;
  readonly headers: readonly (readonly [string, string])[];
  readonly body: string;
}

export interface IdempotencyEntry {
  readonly key: string;
  readonly fingerprint: string;
  createdAt: number;
  readonly pending: Promise<CachedIdempotencyResponse | undefined>;
  readonly resolve: (response: CachedIdempotencyResponse | undefined) => void;
  readonly reject: (error: unknown) => void;
  settled: boolean;
}

export interface InMemoryIdempotencyStoreOptions {
  readonly now?: () => number;
  readonly ttlMs?: number;
  readonly maxEntries?: number;
}

// START_CONTRACT: InMemoryIdempotencyStore
// INPUTS: Actor, pre-auth body or token-hash/method/path-scoped hashed keys, bounded TTL and capacity.
// OUTPUTS: Single-flight successful response replay with fingerprint conflict detection and cleanup.
// ERRORS: Capacity exhaustion is a fixed 503; expired settled entries are removed and pending entries are never evicted.
// END_CONTRACT: InMemoryIdempotencyStore
export class InMemoryIdempotencyStore {
  private readonly entries = new Map<string, IdempotencyEntry>();
  private readonly now: () => number;
  private readonly ttlMs: number;
  private readonly maxEntries: number;

  constructor(options: InMemoryIdempotencyStoreOptions = {}) {
    this.now = options.now ?? Date.now;
    this.ttlMs = options.ttlMs ?? DEFAULT_IDEMPOTENCY_TTL_MS;
    this.maxEntries = options.maxEntries ?? DEFAULT_IDEMPOTENCY_MAX_ENTRIES;
    if (
      typeof this.now !== "function" ||
      !Number.isSafeInteger(this.ttlMs) ||
      this.ttlMs <= 0 ||
      !Number.isSafeInteger(this.maxEntries) ||
      this.maxEntries <= 0
    ) {
      invalidInput("idempotencyStore", "The idempotency store options are invalid.");
    }
  }

  get size(): number {
    return this.entries.size;
  }

  lookup(key: string): IdempotencyEntry | undefined {
    const entry = this.entries.get(key);
    if (
      entry !== undefined &&
      entry.settled &&
      this.now() - entry.createdAt >= this.ttlMs
    ) {
      this.entries.delete(key);
      return undefined;
    }
    return entry;
  }

  begin(key: string, fingerprint: string): IdempotencyEntry {
    if (this.entries.has(key)) {
      throw new ApiRealtimeError(
        "APIREALTIME_IDEMPOTENCY_UNAVAILABLE",
        "The idempotency operation is already being processed.",
        503,
      );
    }
    if (this.entries.size >= this.maxEntries) {
      let oldestKey: string | undefined;
      let oldestTime = Number.POSITIVE_INFINITY;
      for (const [candidateKey, candidate] of this.entries) {
        if (candidate.settled && candidate.createdAt < oldestTime) {
          oldestKey = candidateKey;
          oldestTime = candidate.createdAt;
        }
      }
      if (oldestKey === undefined) {
        throw new ApiRealtimeError(
          "APIREALTIME_IDEMPOTENCY_UNAVAILABLE",
          "The idempotency store is temporarily at capacity.",
          503,
        );
      }
      this.entries.delete(oldestKey);
    }

    let resolve!: IdempotencyEntry["resolve"];
    let reject!: IdempotencyEntry["reject"];
    const pending = new Promise<CachedIdempotencyResponse | undefined>(
      (resolvePromise, rejectPromise) => {
        resolve = resolvePromise;
        reject = rejectPromise;
      },
    );
    // A first request may fail before a concurrent retry attaches; suppress only the unhandled-rejection warning.
    void pending.catch(() => undefined);
    const entry: IdempotencyEntry = {
      key,
      fingerprint,
      createdAt: this.now(),
      pending,
      resolve,
      reject,
      settled: false,
    };
    this.entries.set(key, entry);
    return entry;
  }

  settle(entry: IdempotencyEntry, response: CachedIdempotencyResponse | undefined): void {
    if (entry.settled) {
      return;
    }
    entry.settled = true;
    entry.createdAt = this.now();
    entry.resolve(response);
  }

  discard(key: string): void {
    this.entries.delete(key);
  }

  close(): void {
    this.entries.clear();
  }
}

function hashParts(parts: readonly string[]): string {
  const hash = createHash("sha256");
  for (const part of parts) {
    hash.update(part);
    hash.update("\u0000");
  }
  return hash.digest("hex");
}

async function bodyFingerprint(c: Context<ApiEnv>): Promise<string> {
  const existing = c.get("bodyFingerprint");
  if (existing !== undefined) {
    return existing;
  }
  const bodyText = await readBoundedText(c.req.raw.clone());
  const fingerprint = createHash("sha256").update(bodyText).digest("hex");
  c.set("bodyFingerprint", fingerprint);
  return fingerprint;
}

async function requestFingerprint(c: Context<ApiEnv>, actorId: string): Promise<string> {
  const authorization = c.get("authorization");
  return hashParts([
    c.req.method,
    c.req.path,
    c.req.url.split("?", 2)[1] ?? "",
    actorId,
    authorization?.permission ?? "",
    authorization === undefined ? "" : authorization.resource.kind,
    authorization === undefined ? "" : authorization.resource.id,
    await bodyFingerprint(c),
  ]);
}

function requireIdempotencyKey(c: Context<ApiEnv>): string {
  const suppliedKey = c.req.header("idempotency-key");
  if (suppliedKey === undefined || !IDEMPOTENCY_KEY_PATTERN.test(suppliedKey)) {
    invalidInput("idempotency-key", "A valid Idempotency-Key header is required.");
  }
  return suppliedKey;
}

function idempotencyConflict(): never {
  throw new ApiRealtimeError(
    "APIREALTIME_IDEMPOTENCY_CONFLICT",
    "The idempotency key was already used for a different request.",
    409,
    { field: "idempotency-key" },
  );
}

function replayIdempotentResponse(
  c: Context<ApiEnv>,
  cached: CachedIdempotencyResponse,
): Response {
  const headerEntries: [string, string][] = cached.headers.map(
    ([name, value]) => [name, value],
  );
  const headers = new Headers(headerEntries);
  headers.delete("content-length");
  headers.delete("x-correlation-id");
  applySecurityHeaders(c);
  headers.set("x-correlation-id", c.get("correlationId") ?? crypto.randomUUID());
  const body = cached.status === 204 || cached.status === 205 || cached.status === 304
    ? null
    : cached.body;
  return c.newResponse(
    body,
    cached.status as ContentfulStatusCode,
    Object.fromEntries(headers.entries()),
  );
}

async function replayExistingIdempotencyEntry(
  c: Context<ApiEnv>,
  entry: IdempotencyEntry,
  fingerprint: string,
): Promise<Response> {
  if (entry.fingerprint !== fingerprint) {
    idempotencyConflict();
  }
  const cached = await entry.pending;
  if (cached === undefined) {
    throw new ApiRealtimeError(
      "APIREALTIME_IDEMPOTENCY_UNAVAILABLE",
      "The idempotent operation did not complete successfully.",
      503,
    );
  }
  return replayIdempotentResponse(c, cached);
}

async function executeIdempotently(
  c: Context<ApiEnv>,
  next: () => Promise<void>,
  store: InMemoryIdempotencyStore,
  key: string,
  fingerprint: string,
  alias?: { readonly key: string },
): Promise<Response> {
  if (alias !== undefined) {
    const existingAlias = store.lookup(alias.key);
    if (existingAlias !== undefined) {
      return replayExistingIdempotencyEntry(c, existingAlias, fingerprint);
    }
  }
  const existing = store.lookup(key);
  if (existing !== undefined) {
    return replayExistingIdempotencyEntry(c, existing, fingerprint);
  }

  const entry = store.begin(key, fingerprint);
  let aliasEntry: IdempotencyEntry | undefined;
  if (alias !== undefined) {
    try {
      aliasEntry = store.begin(alias.key, fingerprint);
    } catch (error) {
      store.discard(key);
      entry.reject(error);
      throw error;
    }
  }

  try {
    await next();
    let cached: CachedIdempotencyResponse | undefined;
    if (c.res.status >= 200 && c.res.status < 300) {
      cached = {
        status: c.res.status,
        headers: Array.from(c.res.headers.entries()),
        body: await c.res.clone().text(),
      };
    }
    store.settle(entry, cached);
    if (aliasEntry !== undefined) {
      store.settle(aliasEntry, cached);
    }
    return c.res;
  } catch (error) {
    store.discard(key);
    entry.reject(error);
    if (alias !== undefined && aliasEntry !== undefined) {
      store.discard(alias.key);
      aliasEntry.reject(error);
    }
    throw error;
  }
}

// START_CONTRACT: createIdempotencyMiddleware
// INPUTS: A prior authentication/authorization decision and required Idempotency-Key header.
// OUTPUTS: One business execution for concurrent/sequential retries of the same actor-scoped request fingerprint.
// ERRORS: Missing keys are 400, same-key/different-payload is 409, and successful responses replay without re-running domain work.
// END_CONTRACT: createIdempotencyMiddleware
// START_BLOCK_IDEMPOTENT_REPLAY
export function createIdempotencyMiddleware(
  store: InMemoryIdempotencyStore = new InMemoryIdempotencyStore(),
): MiddlewareHandler<ApiEnv> {
  return async (c, next) => {
    const suppliedKey = requireIdempotencyKey(c);
    const actor = c.get("actor");
    const authorization = c.get("authorization");
    if (actor === undefined || authorization === undefined) {
      throw new ApiRealtimeError(
        "APIREALTIME_POLICY_VIOLATION",
        "Authentication and authorization are required before idempotent mutation.",
        403,
      );
    }

    const fingerprint = await requestFingerprint(c, actor.id);
    const key = hashParts(["domain-mutation", actor.employerId, actor.id, suppliedKey]);
    c.set("idempotencyKey", suppliedKey);
    return await executeIdempotently(c, next, store, key, fingerprint);
  };
}

// START_CONTRACT: createLoginIdempotencyMiddleware
// INPUTS: A bounded, validated login body and required Idempotency-Key header; no authenticated actor exists yet.
// OUTPUTS: Body-scoped single-flight login whose successful token response can be replayed without another authentication.
// ERRORS: Missing keys are 400, same-key/different-body is 409, and credentials remain only in a SHA-256 body fingerprint.
// END_CONTRACT: createLoginIdempotencyMiddleware
export function createLoginIdempotencyMiddleware(
  store: InMemoryIdempotencyStore = new InMemoryIdempotencyStore(),
): MiddlewareHandler<ApiEnv> {
  return async (c, next) => {
    const suppliedKey = requireIdempotencyKey(c);
    const fingerprint = await requestFingerprint(c, "pre-auth-login");
    const key = hashParts(["pre-auth-login", suppliedKey]);
    c.set("idempotencyKey", suppliedKey);
    return await executeIdempotently(c, next, store, key, fingerprint);
  };
}

function sessionReplayKey(c: Context<ApiEnv>, suppliedKey: string): string {
  const tokenHash = createHash("sha256").update(requestBearerToken(c)).digest("hex");
  return hashParts([
    "session-replay",
    tokenHash,
    c.req.method,
    c.req.path,
    suppliedKey,
  ]);
}

async function sessionMutationFingerprint(c: Context<ApiEnv>): Promise<string> {
  const csrfHash = createHash("sha256").update(requestCsrfToken(c)).digest("hex");
  return hashParts([
    "session-mutation",
    c.req.method,
    c.req.path,
    c.req.url.split("?", 2)[1] ?? "",
    await bodyFingerprint(c),
    csrfHash,
  ]);
}

// START_CONTRACT: createSessionReplayMiddleware
// INPUTS: A syntactically valid bearer token, original CSRF token and required Idempotency-Key header.
// OUTPUTS: Pre-CSRF replay of an already-successful logout/rotation using a bounded token-hash alias.
// ERRORS: Unknown keys continue to CSRF; mismatched fingerprints are 409 and raw tokens are never stored.
// END_CONTRACT: createSessionReplayMiddleware
export function createSessionReplayMiddleware(
  store: InMemoryIdempotencyStore = new InMemoryIdempotencyStore(),
): MiddlewareHandler<ApiEnv> {
  return async (c, next) => {
    const suppliedKey = requireIdempotencyKey(c);
    const key = sessionReplayKey(c, suppliedKey);
    const fingerprint = await sessionMutationFingerprint(c);
    c.set("idempotencyKey", suppliedKey);
    const existing = store.lookup(key);
    if (existing !== undefined) {
      return await replayExistingIdempotencyEntry(c, existing, fingerprint);
    }
    await next();
    return c.res;
  };
}

// START_CONTRACT: createSessionIdempotencyMiddleware
// INPUTS: The fresh actor established by CSRF plus a required Idempotency-Key header.
// OUTPUTS: Actor-scoped single-flight execution and a token-hash replay alias for retries after rotation/revocation.
// ERRORS: Missing CSRF actor is 403; conflicts are 409 and successful replacement tokens replay without rerunning M-003.
// END_CONTRACT: createSessionIdempotencyMiddleware
export function createSessionIdempotencyMiddleware(
  store: InMemoryIdempotencyStore = new InMemoryIdempotencyStore(),
): MiddlewareHandler<ApiEnv> {
  return async (c, next) => {
    const suppliedKey = requireIdempotencyKey(c);
    const actor = c.get("actor");
    if (actor === undefined) {
      throw new ApiRealtimeError(
        "APIREALTIME_POLICY_VIOLATION",
        "CSRF authentication is required before an idempotent session mutation.",
        403,
      );
    }
    const fingerprint = await sessionMutationFingerprint(c);
    const key = hashParts([
      "session-mutation",
      actor.employerId,
      actor.id,
      suppliedKey,
    ]);
    const alias = { key: sessionReplayKey(c, suppliedKey) };
    c.set("idempotencyKey", suppliedKey);
    return await executeIdempotently(c, next, store, key, fingerprint, alias);
  };
}
// END_BLOCK_IDEMPOTENT_REPLAY
