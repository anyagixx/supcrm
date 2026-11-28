import { DatabaseFoundationError } from "@sup/data/foundation";
import { IdentityAccessError } from "@sup/domain/identity";
import type { Context } from "hono";
import type { ZodError } from "zod";
import type { ApiEnv, ServerLogger } from "./http-types";

export const API_REALTIME_ERROR_CODES = [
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
] as const;

export type ApiRealtimeErrorCode = typeof API_REALTIME_ERROR_CODES[number];

const IDENTITY_ACCESS_STATUS_BY_CODE = {
  IDENTITYACCESS_INVALID_INPUT: 400,
  IDENTITYACCESS_INVALID_CREDENTIALS: 401,
  IDENTITYACCESS_SESSION_INVALID: 401,
  IDENTITYACCESS_CSRF_INVALID: 403,
  IDENTITYACCESS_POLICY_VIOLATION: 403,
  IDENTITYACCESS_UNAVAILABLE: 503,
} as const satisfies Record<IdentityAccessError["code"], number>;

export type IdentityAccessErrorCode = keyof typeof IDENTITY_ACCESS_STATUS_BY_CODE;
export const IDENTITY_ACCESS_ERROR_CODES = Object.keys(
  IDENTITY_ACCESS_STATUS_BY_CODE,
) as unknown as readonly [IdentityAccessErrorCode, ...IdentityAccessErrorCode[]];
export type StableApiErrorCode = ApiRealtimeErrorCode | IdentityAccessErrorCode;

export interface ErrorDetail {
  readonly path: string;
  readonly message: string;
}

export interface ErrorEnvelope {
  readonly error: {
    readonly code: StableApiErrorCode;
    readonly message: string;
    readonly correlationId: string;
    readonly field?: string;
    readonly details?: readonly ErrorDetail[];
  };
}

export interface HttpError {
  readonly status: number;
  readonly code: StableApiErrorCode;
  readonly message: string;
  readonly field?: string;
  readonly details?: readonly ErrorDetail[];
}

export class ApiRealtimeError extends Error {
  readonly code: ApiRealtimeErrorCode;
  readonly status: number;
  readonly field: string | undefined;
  readonly details: readonly ErrorDetail[] | undefined;

  constructor(
    code: ApiRealtimeErrorCode,
    message: string,
    status: number,
    options: { readonly field?: string; readonly details?: readonly ErrorDetail[] } = {},
  ) {
    super(message);
    this.name = new.target.name;
    this.code = code;
    this.status = status;
    this.field = options.field;
    this.details = options.details;
  }
}

export const API_REALTIME_LOG_MARKERS = Object.freeze({
  validateRequest: "[ApiRealtime][createHttpServer][BLOCK_VALIDATE_REQUEST]",
  requestRejected: "[ApiRealtime][createHttpServer][BLOCK_REQUEST_ERROR]",
  notFound: "[ApiRealtime][createHttpServer][BLOCK_NOT_FOUND]",
  startupFailed: "[ApiRealtime][createCompositionRoot][BLOCK_STARTUP_ERROR]",
  shutdown: "[ApiRealtime][createCompositionRoot][BLOCK_SHUTDOWN]",
});

export function logSafely(logger: ServerLogger | undefined, message: string): void {
  try {
    logger?.info(message);
  } catch {
    // Logging is observational and must never change a response or expose an injected error.
  }
}

function safeText(value: string, maximum: number): string {
  const normalized = value.replace(/[\u0000-\u001f\u007f]/gu, " ").trim();
  return normalized.length <= maximum
    ? normalized
    : `${normalized.slice(0, maximum)}…`;
}

function safeIssuePath(path: readonly PropertyKey[]): string {
  const parts = path.map((part) => {
    if (typeof part === "number" && Number.isSafeInteger(part) && part >= 0) {
      return String(part);
    }
    if (
      typeof part === "string" &&
      /^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/.test(part)
    ) {
      return part;
    }
    return "request";
  });
  return parts.length === 0 ? "request" : `/${parts.join("/")}`;
}

// START_CONTRACT: errorFromZod
// INPUTS: A Zod validation failure containing schema paths and fixed messages, never raw request values.
// OUTPUTS: A bounded 400 HttpError suitable for the stable JSON envelope.
// ERRORS: Validation details are sanitized and capped before they reach a response.
// END_CONTRACT: errorFromZod
// START_BLOCK_VALIDATE_ERROR_DETAILS
export function errorFromZod(error: ZodError): HttpError {
  const details = error.issues.slice(0, 20).map((issue) => ({
    path: safeIssuePath(issue.path),
    message: safeText(issue.message, 240),
  }));
  return {
    status: 400,
    code: "APIREALTIME_INVALID_INPUT",
    message: "Request validation failed.",
    details,
  };
}
// END_BLOCK_VALIDATE_ERROR_DETAILS

// START_CONTRACT: toHttpError
// INPUTS: Any thrown value from validation, middleware, adapters or domain services.
// OUTPUTS: A fixed secret-free status/code/message mapping; M-003 credential errors retain their exact code and message.
// ERRORS: Unknown values, including downstream SyntaxError/HTTPException 400, become a generic 500 and are never serialized or logged; only the request parser emits malformed-JSON 400s.
// END_CONTRACT: toHttpError
// START_BLOCK_MAP_DOMAIN_ERROR
export function toHttpError(error: unknown): HttpError {
  if (error instanceof ApiRealtimeError) {
    return {
      status: error.status,
      code: error.code,
      message: error.message,
      ...(error.field === undefined ? {} : { field: error.field }),
      ...(error.details === undefined ? {} : { details: error.details }),
    };
  }

  if (error instanceof IdentityAccessError) {
    const status = IDENTITY_ACCESS_STATUS_BY_CODE[error.code];
    if (status === undefined) {
      return {
        status: 500,
        code: "APIREALTIME_INTERNAL",
        message: "The request could not be completed.",
      };
    }
    return {
      status,
      code: error.code,
      message: error.message,
      ...(error.field === undefined ? {} : { field: error.field }),
    };
  }

  if (error instanceof DatabaseFoundationError) {
    if (error.code === "VERSION_CONFLICT") {
      return {
        status: 409,
        code: "APIREALTIME_VERSION_CONFLICT",
        message: error.message,
        ...(error.field === undefined ? {} : { field: error.field }),
      };
    }
    if (error.code === "DATABASEFOUNDATION_INVALID_INPUT") {
      return {
        status: 400,
        code: "APIREALTIME_INVALID_INPUT",
        message: error.message,
        ...(error.field === undefined ? {} : { field: error.field }),
      };
    }
    return {
      status: 500,
      code: "APIREALTIME_INTERNAL",
      message: "The data operation could not be completed.",
      ...(error.field === undefined ? {} : { field: error.field }),
    };
  }

  return {
    status: 500,
    code: "APIREALTIME_INTERNAL",
    message: "The request could not be completed.",
  };
}
// END_BLOCK_MAP_DOMAIN_ERROR

// START_CONTRACT: createErrorEnvelope
// INPUTS: A mapped HttpError and the request correlation id.
// OUTPUTS: The sole JSON error shape returned by M-007, including validation details only when safe.
// ERRORS: No thrown value, request payload, credential, token or raw backend message is copied into the envelope.
// END_CONTRACT: createErrorEnvelope
export function createErrorEnvelope(
  error: HttpError,
  correlationId: string,
): ErrorEnvelope {
  return {
    error: {
      code: error.code,
      message: error.message,
      correlationId,
      ...(error.field === undefined ? {} : { field: error.field }),
      ...(error.details === undefined ? {} : { details: error.details }),
    },
  };
}

export function requestCorrelationId(c: Context<ApiEnv>): string {
  return c.get("correlationId") ?? crypto.randomUUID();
}
