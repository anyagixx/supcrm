// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Give the M-065 domain HTTP surface one stable, secret-free typed-error vocabulary and JSON envelope.
// SCOPE: DOMAINHTTP_* codes, domain/identity error mapping, sanitized field details and the OpenAPI error schema.
// DEPENDS: M-007 API env/error envelope conventions and the M-003/M-020..M-054 domain error codes (structural, not SQL).
// LINKS: docs/modules/M-065.xml; docs/verification/V-M-065.xml
// END_MODULE_CONTRACT

// START_MODULE_MAP
// DomainHttpError -> typed error carrying a DOMAINHTTP_* code, HTTP status and safe details
// DOMAIN_HTTP_ERROR_CODES/DOMAIN_HTTP_LOG_MARKERS -> stable vocabulary and marker-only logging contract
// toDomainHttpError -> domain/identity/Zod/database error mapping without stack traces or SQL
// createDomainErrorEnvelope -> the sole JSON error shape returned by M-065
// domainErrorFromZod -> bounded sanitized validation details
// END_MODULE_MAP

// START_CHANGE_SUMMARY
// - Add the M-065 DOMAINHTTP_* typed error surface and stable JSON envelope.
// - Map every domain module's INVALID_INPUT/POLICY_VIOLATION/NOT_FOUND/VERSION_CONFLICT/… codes.
// - Sanitize validation details, never serialize stack traces, SQL, credentials or payloads.
// - Add the two verification log markers for task transition commits and client scope derivation.
// END_CHANGE_SUMMARY

import { ZodError } from "zod";

export const DOMAIN_HTTP_ERROR_CODES = Object.freeze([
  "DOMAINHTTP_INVALID_INPUT",
  "DOMAINHTTP_UNAUTHENTICATED",
  "DOMAINHTTP_POLICY_VIOLATION",
  "DOMAINHTTP_VERSION_CONFLICT",
  "DOMAINHTTP_NOT_FOUND",
  "DOMAINHTTP_INTERNAL",
] as const);

export type DomainHttpErrorCode = (typeof DOMAIN_HTTP_ERROR_CODES)[number];

export const DOMAIN_HTTP_LOG_MARKERS = Object.freeze({
  invalidInput: "[DomainHttpApi][createDomainRoutes][BLOCK_VALIDATE_REQUEST]",
  rejected: "[DomainHttpApi][createDomainRoutes][BLOCK_REQUEST_ERROR]",
  commitTransition: "[DomainHttpApi][TaskRoutes][BLOCK_COMMIT_TRANSITION]",
  scopeClient: "[DomainHttpApi][ClientPortalRoutes][BLOCK_SCOPE_CLIENT]",
  idempotentReplay: "[DomainHttpApi][createDomainRoutes][BLOCK_IDEMPOTENT_REPLAY]",
} as const);

const STATUS_BY_CODE: Readonly<Record<DomainHttpErrorCode, number>> = Object.freeze({
  DOMAINHTTP_INVALID_INPUT: 400,
  DOMAINHTTP_UNAUTHENTICATED: 401,
  DOMAINHTTP_POLICY_VIOLATION: 403,
  DOMAINHTTP_VERSION_CONFLICT: 409,
  DOMAINHTTP_NOT_FOUND: 404,
  DOMAINHTTP_INTERNAL: 500,
});

const MESSAGES: Readonly<Record<DomainHttpErrorCode, string>> = Object.freeze({
  DOMAINHTTP_INVALID_INPUT: "Request validation failed.",
  DOMAINHTTP_UNAUTHENTICATED: "Authentication is required.",
  DOMAINHTTP_POLICY_VIOLATION: "The request is not permitted.",
  DOMAINHTTP_VERSION_CONFLICT: "The resource changed or no longer exists for the expected version.",
  DOMAINHTTP_NOT_FOUND: "The requested resource was not found.",
  DOMAINHTTP_INTERNAL: "The request could not be completed.",
});

export interface DomainHttpErrorDetail {
  readonly path: string;
  readonly message: string;
}

export interface DomainErrorEnvelope {
  readonly error: {
    readonly code: DomainHttpErrorCode;
    readonly message: string;
    readonly correlationId: string;
    readonly field?: string;
    readonly details?: readonly DomainHttpErrorDetail[];
  };
}

export class DomainHttpError extends Error {
  readonly code: DomainHttpErrorCode;
  readonly status: number;
  readonly field: string | undefined;
  readonly details: readonly DomainHttpErrorDetail[] | undefined;

  constructor(
    code: DomainHttpErrorCode,
    options: {
      readonly message?: string;
      readonly field?: string;
      readonly details?: readonly DomainHttpErrorDetail[];
    } = {},
  ) {
    super(options.message ?? MESSAGES[code]);
    this.name = "DomainHttpError";
    this.code = code;
    this.status = STATUS_BY_CODE[code];
    this.field = options.field;
    this.details = options.details;
  }
}

export function isDomainHttpError(value: unknown): value is DomainHttpError {
  return value instanceof DomainHttpError;
}

function safeText(value: string, maximum: number): string {
  const normalized = value.replace(/[\u0000-\u001f\u007f]/gu, " ").trim();
  return normalized.length <= maximum ? normalized : `${normalized.slice(0, maximum)}…`;
}

function safeIssuePath(path: readonly PropertyKey[]): string {
  const parts = path.map((part) => {
    if (typeof part === "number" && Number.isSafeInteger(part) && part >= 0) {
      return String(part);
    }
    if (typeof part === "string" && /^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/.test(part)) {
      return part;
    }
    return "request";
  });
  return parts.length === 0 ? "request" : `/${parts.join("/")}`;
}

// START_CONTRACT: domainErrorFromZod
// INPUTS: A Zod validation failure with schema paths and fixed messages.
// OUTPUTS: A bounded DOMAINHTTP_INVALID_INPUT with sanitized path/message details.
// ERRORS: Never echoes raw request values.
// END_CONTRACT: domainErrorFromZod
export function domainErrorFromZod(error: ZodError): DomainHttpError {
  return new DomainHttpError("DOMAINHTTP_INVALID_INPUT", {
    details: error.issues.slice(0, 20).map((issue) => ({
      path: safeIssuePath(issue.path),
      message: safeText(issue.message, 240),
    })),
  });
}

function codeOf(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null) {
    return undefined;
  }
  const code = (error as { readonly code?: unknown }).code;
  return typeof code === "string" ? code : undefined;
}

function detailsOf(error: unknown): readonly DomainHttpErrorDetail[] | undefined {
  if (typeof error !== "object" || error === null) {
    return undefined;
  }
  const violations = (error as { readonly violations?: unknown }).violations;
  if (!Array.isArray(violations)) {
    return undefined;
  }
  const details: DomainHttpErrorDetail[] = [];
  for (const violation of violations.slice(0, 20)) {
    if (typeof violation !== "object" || violation === null) {
      continue;
    }
    const field = (violation as { readonly field?: unknown }).field;
    const message = (violation as { readonly message?: unknown }).message;
    if (
      typeof field === "string" &&
      /^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/.test(field) &&
      typeof message === "string"
    ) {
      details.push({ path: `/${field}`, message: safeText(message, 240) });
    }
  }
  return details.length === 0 ? undefined : details;
}

function fieldOf(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null) {
    return undefined;
  }
  const field = (error as { readonly field?: unknown }).field;
  return typeof field === "string" && /^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/.test(field)
    ? field
    : undefined;
}

function mapByIdentityCode(code: string): DomainHttpErrorCode | undefined {
  if (!code.startsWith("IDENTITYACCESS_")) {
    return undefined;
  }
  if (
    code === "IDENTITYACCESS_INVALID_CREDENTIALS" ||
    code === "IDENTITYACCESS_SESSION_INVALID"
  ) {
    return "DOMAINHTTP_UNAUTHENTICATED";
  }
  if (code === "IDENTITYACCESS_CSRF_INVALID" || code === "IDENTITYACCESS_POLICY_VIOLATION") {
    return "DOMAINHTTP_POLICY_VIOLATION";
  }
  if (code === "IDENTITYACCESS_INVALID_INPUT") {
    return "DOMAINHTTP_INVALID_INPUT";
  }
  return "DOMAINHTTP_INTERNAL";
}

function mapByDomainCode(code: string): DomainHttpErrorCode | undefined {
  if (code === "VERSION_CONFLICT") {
    return "DOMAINHTTP_VERSION_CONFLICT";
  }
  if (code === "DATABASEFOUNDATION_INVALID_INPUT") {
    return "DOMAINHTTP_INVALID_INPUT";
  }
  if (!/^[A-Z][A-Z0-9]+_[A-Z0-9_]+$/.test(code)) {
    return undefined;
  }
  if (code.endsWith("_VERSION_CONFLICT")) {
    return "DOMAINHTTP_VERSION_CONFLICT";
  }
  if (code.endsWith("_NOT_FOUND")) {
    return "DOMAINHTTP_NOT_FOUND";
  }
  if (
    code.endsWith("_INVALID_INPUT") ||
    code.endsWith("_UNKNOWN_REFERENCE") ||
    code.endsWith("_DUPLICATE_SOURCE") ||
    code.endsWith("_DUPLICATE_RFC") ||
    code.endsWith("_INVALID_SOURCE") ||
    code.endsWith("_VALIDATION_FAILED")
  ) {
    return "DOMAINHTTP_INVALID_INPUT";
  }
  if (
    code.endsWith("_POLICY_VIOLATION") ||
    code.endsWith("_INVALID_TRANSITION") ||
    code.endsWith("_OPEN_CHILD_TASKS") ||
    code.endsWith("_HOURS_OVER_LIMIT") ||
    code.endsWith("_BILLING_LOCKED") ||
    code.endsWith("_TERMINAL_STATUS_LOCKED") ||
    code.endsWith("_POSTED_LOCK") ||
    code.endsWith("_ZERO_CLIENT_TIME") ||
    code.endsWith("_NO_EFFECTIVE_RATE") ||
    code.endsWith("_NO_CLOUD_PRICE") ||
    code.endsWith("_ILLEGAL_TRANSITION") ||
    code.endsWith("_INSUFFICIENT_BALANCE") ||
    code.endsWith("_CALENDAR_INCOMPLETE") ||
    code.endsWith("_MISSING_FACTOR") ||
    code.endsWith("_LINK_ACCESS_DENIED") ||
    code.endsWith("_REPORT_UNAVAILABLE") ||
    code.endsWith("_EXPORT_UNSUPPORTED")
  ) {
    return "DOMAINHTTP_POLICY_VIOLATION";
  }
  if (code.endsWith("_TRANSACTION_FAILED") || code.endsWith("_UNAVAILABLE")) {
    return "DOMAINHTTP_INTERNAL";
  }
  return undefined;
}

// START_CONTRACT: toDomainHttpError
// INPUTS: Any thrown value from request validation, authentication, middleware, adapters or domain services.
// OUTPUTS: A fixed DOMAINHTTP_* error with a generic message; only sanitized field paths/messages survive.
// ERRORS: Unknown values become DOMAINHTTP_INTERNAL and never serialize names, stacks, SQL or payloads.
// END_CONTRACT: toDomainHttpError
export function toDomainHttpError(error: unknown): DomainHttpError {
  if (error instanceof DomainHttpError) {
    return error;
  }
  if (error instanceof ZodError) {
    return domainErrorFromZod(error);
  }
  if (error instanceof SyntaxError) {
    return new DomainHttpError("DOMAINHTTP_INVALID_INPUT", {
      message: "The request body must be valid JSON.",
    });
  }
  const status = (error as { readonly status?: unknown } | null)?.status;
  if (typeof status === "number" && !(error instanceof Error && "code" in error)) {
    if (status === 400 || status === 415 || status === 422) {
      return new DomainHttpError("DOMAINHTTP_INVALID_INPUT");
    }
    if (status === 401) return new DomainHttpError("DOMAINHTTP_UNAUTHENTICATED");
    if (status === 403) return new DomainHttpError("DOMAINHTTP_POLICY_VIOLATION");
    if (status === 404) return new DomainHttpError("DOMAINHTTP_NOT_FOUND");
    if (status === 409) return new DomainHttpError("DOMAINHTTP_VERSION_CONFLICT");
  }
  const code = codeOf(error);
  if (code !== undefined) {
    const mapped = mapByIdentityCode(code) ?? mapByDomainCode(code);
    if (mapped !== undefined) {
      const field = fieldOf(error);
      const details = detailsOf(error);
      return new DomainHttpError(mapped, {
        ...(field === undefined ? {} : { field }),
        ...(details === undefined ? {} : { details }),
      });
    }
  }
  return new DomainHttpError("DOMAINHTTP_INTERNAL");
}

// START_CONTRACT: createDomainErrorEnvelope
// INPUTS: A mapped DomainHttpError and the request correlation id.
// OUTPUTS: The sole JSON error shape returned by M-065, including safe details only when present.
// ERRORS: No thrown value, request payload, SQL or stack trace is copied into the envelope.
// END_CONTRACT: createDomainErrorEnvelope
export function createDomainErrorEnvelope(
  error: DomainHttpError,
  correlationId: string,
): DomainErrorEnvelope {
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

export function domainHttpStatus(error: DomainHttpError): number {
  return error.status;
}

export function invalidInput(field: string, message = MESSAGES.DOMAINHTTP_INVALID_INPUT): DomainHttpError {
  return new DomainHttpError("DOMAINHTTP_INVALID_INPUT", { message, field });
}

export function unauthenticated(): DomainHttpError {
  return new DomainHttpError("DOMAINHTTP_UNAUTHENTICATED");
}

export function policyViolation(message?: string): DomainHttpError {
  return new DomainHttpError("DOMAINHTTP_POLICY_VIOLATION", {
    ...(message === undefined ? {} : { message }),
  });
}

export function notFound(message?: string): DomainHttpError {
  return new DomainHttpError("DOMAINHTTP_NOT_FOUND", {
    ...(message === undefined ? {} : { message }),
  });
}

export function versionConflict(): DomainHttpError {
  return new DomainHttpError("DOMAINHTTP_VERSION_CONFLICT");
}

export function domainHttpMessage(code: DomainHttpErrorCode): string {
  return MESSAGES[code];
}
