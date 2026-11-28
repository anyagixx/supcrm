// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Bind the M-050/M-051/M-052 UI adapters to the M-065 HTTP transport and implement the M-066 login exchange.
// SCOPE: Session-aware transport wrapper, adapter bundle and POST /api/v1/session/login client; no React and no fetch call.
// DEPENDS: M-065 adapters/DomainHttpTransportError, M-066 session model and the bounded token guard.
// LINKS: docs/modules/M-066.xml; docs/verification/V-M-066.xml
// INVARIANTS: Requests are built only by M-065 adapters; the bearer/CSRF pair is read from the injected session;
//             the password only travels in the login request body and never appears in an error or audit event.
// END_MODULE_CONTRACT

// START_MODULE_MAP
// RuntimeLoginError -> typed login failure code without server detail or credentials
// createRuntimeTransport -> M-065 transport bound to the session token with 401/unreachable notification
// createRuntimeAdapters -> toWorkbenchApi + toEntityApi + toClientPortalApi over that transport
// createRuntimeLoginClient -> POST /api/v1/session/login exchange + DTO/actor validation
// END_MODULE_MAP

// START_CHANGE_SUMMARY
// - Add a thin session-aware transport: M-065 createFetchTransport stays the only request builder and the injected
//   fetch-like client is never called by a component.
// - Classify 401/DOMAINHTTP_UNAUTHENTICATED as an expired session and status 0/TRANSPORT_FAILED as unavailable.
// - Add the demo login client for the documented M-007 LoginRequest/IssuedSessionDto shapes, with a generic
//   credential error so the panel cannot be used to enumerate accounts.
// - Emit the HttpAdapters marker when the three feature adapters are mapped onto the transport.
// END_CHANGE_SUMMARY

import type { WorkbenchApi } from "../features/dashboard/index";
import type { EntityApi } from "../features/editors/index";
import type { ClientPortalApi } from "../features/client-portal/index";
import {
  DomainHttpTransportError,
  createFetchTransport,
  toClientPortalApi,
  toEntityApi,
  toWorkbenchApi,
  type DomainHttpTransport,
  type DomainHttpTransportRequest,
} from "../../../api/src/domain-http/adapters";
import { parseActorDto } from "../shell/index";
import { isRuntimeToken } from "./guards";
import type {
  IssuedRuntimeSession,
  RuntimeAdapters,
  RuntimeFetch,
  RuntimeLoginClient,
  RuntimeLoginFailureCode,
  RuntimeLoginInput,
  RuntimeSession,
  RuntimeTokens,
} from "./model";

/** Typed login refusal: carries a stable code and a generic message, never a credential or server payload. */
export class RuntimeLoginError extends Error {
  readonly code: RuntimeLoginFailureCode;

  constructor(code: RuntimeLoginFailureCode, message: string) {
    super(message);
    this.name = "RuntimeLoginError";
    this.code = code;
  }
}

function newRequestId(): string {
  const cryptoApi = globalThis.crypto;
  if (cryptoApi !== undefined && typeof cryptoApi.randomUUID === "function") {
    return cryptoApi.randomUUID();
  }
  return `runtime-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

export interface CreateRuntimeTransportOptions {
  readonly session: RuntimeSession;
  readonly http?: RuntimeFetch | undefined;
  readonly transport?: DomainHttpTransport | undefined;
  readonly baseUrl?: string | undefined;
  readonly onAuthExpired?: (() => void) | undefined;
  readonly onUnavailable?: (() => void) | undefined;
}

// START_CONTRACT: createRuntimeTransport
// INPUTS: Session seam, optional injected fetch/transport and failure callbacks.
// OUTPUTS: A DomainHttpTransport whose requests are produced by the M-065 adapter contract.
// ERRORS: Transport errors are rethrown unchanged; 401 and unreachable states only notify the runtime.
// END_CONTRACT: createRuntimeTransport
export function createRuntimeTransport(options: CreateRuntimeTransportOptions): DomainHttpTransport {
  const token = options.session.getToken();
  const csrfToken = options.session.getCsrfToken();
  const base =
    options.transport ??
    createFetchTransport({
      ...(options.baseUrl === undefined ? {} : { baseUrl: options.baseUrl }),
      token: token ?? "",
      ...(csrfToken === null || csrfToken.length === 0 ? {} : { csrfToken }),
      ...(options.http === undefined ? {} : { fetch: options.http as unknown as typeof fetch }),
    });

  const onAuthExpired = options.onAuthExpired;
  const onUnavailable = options.onUnavailable;
  if (onAuthExpired === undefined && onUnavailable === undefined) return base;
  return {
    request: async <T>(request: DomainHttpTransportRequest): Promise<T> => {
      try {
        return await base.request<T>(request);
      } catch (cause) {
        if (cause instanceof DomainHttpTransportError) {
          if (cause.status === 401 || cause.code === "DOMAINHTTP_UNAUTHENTICATED") {
            onAuthExpired?.();
          } else if (cause.status === 0 || cause.code === "DOMAINHTTP_TRANSPORT_FAILED") {
            onUnavailable?.();
          }
        }
        throw cause;
      }
    },
  };
}

export interface CreateRuntimeAdapterOptions {
  readonly session: RuntimeSession;
  readonly http?: RuntimeFetch | undefined;
  readonly transport?: DomainHttpTransport | undefined;
  readonly baseUrl?: string | undefined;
}

function adapterTransport(options: CreateRuntimeAdapterOptions): DomainHttpTransport {
  return createRuntimeTransport({
    session: options.session,
    ...(options.http === undefined ? {} : { http: options.http }),
    ...(options.transport === undefined ? {} : { transport: options.transport }),
    ...(options.baseUrl === undefined ? {} : { baseUrl: options.baseUrl }),
  });
}

// START_CONTRACT: createHttpWorkbenchApi
// [WebRuntimeWiring][HttpAdapters][BLOCK_MAP_DTO] Bind the M-050 WorkbenchApi to the HTTP transport.
// INPUTS: Session seam plus an optional fetch-like client or pre-built transport/base URL.
// OUTPUTS: The exact M-050 WorkbenchApi backed by the M-065 transport.
// END_CONTRACT: createHttpWorkbenchApi
export function createHttpWorkbenchApi(options: CreateRuntimeAdapterOptions): WorkbenchApi {
  return toWorkbenchApi(adapterTransport(options));
}

// START_CONTRACT: createHttpEntityApi
// INPUTS: Session seam plus an optional fetch-like client or pre-built transport/base URL.
// OUTPUTS: The exact M-051 EntityApi; mode/version/idempotency behaviour stays in M-065.
// ERRORS: EntityApiRequestError/EditorSaveOutcome preservation is M-065's.
// END_CONTRACT: createHttpEntityApi
export function createHttpEntityApi(options: CreateRuntimeAdapterOptions): EntityApi {
  return toEntityApi(adapterTransport(options));
}

// START_CONTRACT: createHttpClientPortalApi
// INPUTS: Session seam plus an optional fetch-like client or pre-built transport/base URL.
// OUTPUTS: The exact M-052 ClientPortalApi; employer scoping is derived server-side, never from query values.
// ERRORS: Typed ClientEntityState/ClientTaskCreateOutcome preservation is M-065's.
// END_CONTRACT: createHttpClientPortalApi
export function createHttpClientPortalApi(options: CreateRuntimeAdapterOptions): ClientPortalApi {
  return toClientPortalApi(adapterTransport(options));
}

// START_CONTRACT: createRuntimeAdapters
// INPUTS: One M-065 transport.
// OUTPUTS: The three fixed feature APIs, byte-for-byte the M-065 adapters.
// ERRORS: Adapter-specific typed outcomes are preserved; this function adds no policy of its own.
// END_CONTRACT: createRuntimeAdapters
export function createRuntimeAdapters(transport: DomainHttpTransport): RuntimeAdapters {
  return {
    workbench: toWorkbenchApi(transport),
    entity: toEntityApi(transport),
    clientPortal: toClientPortalApi(transport),
  };
}

export interface CreateRuntimeLoginOptions {
  readonly http?: RuntimeFetch | undefined;
  readonly loginPath?: string | undefined;
  readonly newIdempotencyKey?: (() => string) | undefined;
}

const LOGIN_FIELD_MAXIMUM = 256;
const PASSWORD_MAXIMUM = 1_024;

function requireLoginField(value: string, field: string): string {
  const trimmed = typeof value === "string" ? value.trim() : "";
  if (trimmed.length < 1 || trimmed.length > LOGIN_FIELD_MAXIMUM) {
    throw new RuntimeLoginError("WEBRUNTIME_INVALID_INPUT", `The ${field} field is invalid.`);
  }
  return trimmed;
}

function validateLoginInput(input: RuntimeLoginInput): RuntimeLoginInput {
  if (typeof input !== "object" || input === null) {
    throw new RuntimeLoginError("WEBRUNTIME_INVALID_INPUT", "Login input is invalid.");
  }
  if (input.kind !== "internal" && input.kind !== "client") {
    throw new RuntimeLoginError("WEBRUNTIME_INVALID_INPUT", "The account kind is invalid.");
  }
  const employerId = requireLoginField(input.employerId, "employerId");
  const login = requireLoginField(input.login, "login");
  const password = typeof input.password === "string" ? input.password : "";
  if (password.length < 1 || password.length > PASSWORD_MAXIMUM) {
    throw new RuntimeLoginError("WEBRUNTIME_INVALID_INPUT", "The password field is invalid.");
  }
  return { kind: input.kind, employerId, login, password };
}

function isFailureStatus(status: number): boolean {
  return status === 401 || status === 403;
}

// START_CONTRACT: createRuntimeLoginClient
// INPUTS: Optional injected fetch-like transport, login path (default /api/v1/session/login) and idempotency generator.
// OUTPUTS: A client that validates the LoginRequest, exchanges it and returns validated opaque tokens + actor.
// ERRORS: WEBRUNTIME_AUTH_FAILED for generic credential refusal, WEBRUNTIME_UNAVAILABLE for transport/server faults,
//         WEBRUNTIME_INVALID_INPUT for malformed input or an invalid issued-session DTO.
// END_CONTRACT: createRuntimeLoginClient
export function createRuntimeLoginClient(options: CreateRuntimeLoginOptions = {}): RuntimeLoginClient {
  const loginPath = options.loginPath ?? "/api/v1/session/login";
  const newIdempotencyKey = options.newIdempotencyKey ?? newRequestId;
  return async (input) => {
    const http = options.http;
    if (http === undefined) {
      throw new RuntimeLoginError(
        "WEBRUNTIME_UNAVAILABLE",
        "The demo stand did not inject a login transport.",
      );
    }
    const payload = validateLoginInput(input);
    let response: Response;
    try {
      response = await http(loginPath, {
        method: "POST",
        headers: {
          accept: "application/json",
          "content-type": "application/json",
          "idempotency-key": newIdempotencyKey(),
        },
        body: JSON.stringify(payload),
      });
    } catch {
      throw new RuntimeLoginError("WEBRUNTIME_UNAVAILABLE", "The API is unreachable.");
    }
    if (!response.ok) {
      if (isFailureStatus(response.status)) {
        throw new RuntimeLoginError("WEBRUNTIME_AUTH_FAILED", "The credentials were not accepted.");
      }
      if (response.status === 400 || response.status === 422) {
        throw new RuntimeLoginError("WEBRUNTIME_INVALID_INPUT", "The login data was rejected.");
      }
      throw new RuntimeLoginError("WEBRUNTIME_UNAVAILABLE", "The API is unavailable.");
    }
    let payloadValue: unknown;
    try {
      payloadValue = JSON.parse(await response.text()) as unknown;
    } catch {
      throw new RuntimeLoginError("WEBRUNTIME_INVALID_INPUT", "The issued session is invalid.");
    }
    if (typeof payloadValue !== "object" || payloadValue === null || Array.isArray(payloadValue)) {
      throw new RuntimeLoginError("WEBRUNTIME_INVALID_INPUT", "The issued session is invalid.");
    }
    const record = payloadValue as Record<string, unknown>;
    const tokenValue = record.token;
    const csrfValue = record.csrfToken;
    if (!isRuntimeToken(tokenValue) || !isRuntimeToken(csrfValue)) {
      throw new RuntimeLoginError("WEBRUNTIME_INVALID_INPUT", "The issued session is invalid.");
    }
    const tokens: RuntimeTokens = { token: tokenValue, csrfToken: csrfValue };
    const actor = parseActorDto(record.actor);
    if (!actor.ok) {
      throw new RuntimeLoginError("WEBRUNTIME_INVALID_INPUT", "The issued session is invalid.");
    }
    const expiresAt = typeof record.expiresAt === "string" ? record.expiresAt : null;
    return {
      tokens,
      actor: actor.value,
      expiresAt,
    } satisfies IssuedRuntimeSession;
  };
}
