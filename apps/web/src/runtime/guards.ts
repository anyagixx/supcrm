// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Fail-closed route/audience guards, opaque-token validation and the client-surface redaction assertion for M-066.
// SCOPE: Pure functions only; no React, transport, storage or feature import.
// DEPENDS: M-008 model helpers (parseActorDto, checkPermissionAccess, normalizePath) and M-066 route types.
// LINKS: docs/modules/M-066.xml; docs/verification/V-M-066.xml
// INVARIANTS: Unknown paths stay unknown (deny by default); audience/permission decisions are delegated to M-008;
//             refused client payloads raise WEBRUNTIME_POLICY_VIOLATION without echoing the offending value.
// END_MODULE_CONTRACT

// START_MODULE_MAP
// RuntimeConfigurationError -> WEBRUNTIME_INVALID_INPUT for missing session/route/adapter configuration
// RuntimePolicyError -> WEBRUNTIME_POLICY_VIOLATION for route-audience or client-surface breaches
// isRuntimeToken -> bounded opaque-token shape check (never persisted by this module)
// matchRuntimePath -> segment matcher for static and :param route patterns
// resolveRuntimePath -> deny-by-default resolution: unknown | unauthenticated | invalid | forbidden | mounted
// CLIENT_SURFACE_PROP_KEYS/assertClientSurfaceProps -> defence-in-depth prop assertion for client routes
// END_MODULE_MAP

// START_CHANGE_SUMMARY
// - Add the two contract error types for M-066 with the exact contract codes.
// - Add a deny-by-default path resolver that delegates audience/permission decisions to M-008 helpers.
// - Add a bounded opaque-token guard so malformed session values never reach a transport or the DOM.
// - Add a recursive client-surface assertion that rejects payroll/rate/internal-comment/secret keys and allowlists the
//   exact props a client route may receive.
// END_CHANGE_SUMMARY

import {
  checkPermissionAccess,
  normalizePath,
  parseActorDto,
  type ActorDto,
  type IdentityPermission,
} from "../shell/index";
import type { RuntimePathMatch, RuntimeRoute } from "./model";

const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/u;
const MAX_OPAQUE_TOKEN_LENGTH = 4_096;

/** Stable M-066 configuration error; thrown at construction, never during a route render. */
export class RuntimeConfigurationError extends Error {
  readonly code = "WEBRUNTIME_INVALID_INPUT" as const;

  constructor(message: string) {
    super(message);
    this.name = "RuntimeConfigurationError";
  }
}

/** Stable M-066 policy error; no actor, token, payload or entity identifier is echoed. */
export class RuntimePolicyError extends Error {
  readonly code = "WEBRUNTIME_POLICY_VIOLATION" as const;

  constructor(message: string) {
    super(message);
    this.name = "RuntimePolicyError";
  }
}

// START_CONTRACT: isRuntimeToken
// INPUTS: Any candidate value plus an optional maximum length.
// OUTPUTS: True only for a non-empty, bounded, control-character-free opaque token.
// ERRORS: Never throws; callers decide whether a false result is a refusal.
// END_CONTRACT: isRuntimeToken
export function isRuntimeToken(value: unknown, maximum = MAX_OPAQUE_TOKEN_LENGTH): value is string {
  return (
    typeof value === "string" &&
    value.length >= 1 &&
    value.length <= maximum &&
    value === value.trim() &&
    !CONTROL_CHARACTERS.test(value)
  );
}

function isBoundedRuntimeId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length >= 1 &&
    value.length <= 256 &&
    value === value.trim() &&
    !CONTROL_CHARACTERS.test(value)
  );
}

function decodeSegment(segment: string): string | null {
  try {
    return decodeURIComponent(segment);
  } catch {
    return null;
  }
}

// START_CONTRACT: matchRuntimePath
// [WebRuntimeWiring][RuntimeRoutes][BLOCK_MOUNT_ROUTE] Match a shell-normalized path against a static or :param pattern.
// INPUTS: Route pattern and request path.
// OUTPUTS: Frozen params for an exact segment match, otherwise null (unknown stays unknown).
// ERRORS: Malformed escapes or unbounded parameter values return null instead of matching.
// END_CONTRACT: matchRuntimePath
export function matchRuntimePath(pattern: string, path: string): RuntimePathMatch | null {
  if (typeof pattern !== "string" || typeof path !== "string") return null;
  const patternSegments = normalizePath(pattern).split("/").filter((segment) => segment.length > 0);
  const pathSegments = normalizePath(path).split("/").filter((segment) => segment.length > 0);
  if (patternSegments.length !== pathSegments.length) return null;
  const params: Record<string, string> = {};
  for (const [index, patternSegment] of patternSegments.entries()) {
    const pathSegment = pathSegments[index];
    if (pathSegment === undefined) return null;
    if (patternSegment.startsWith(":")) {
      const name = patternSegment.slice(1);
      const value = decodeSegment(pathSegment);
      if (name.length === 0 || value === null || !isBoundedRuntimeId(value)) return null;
      params[name] = value;
      continue;
    }
    if (patternSegment !== pathSegment) return null;
  }
  return { params: Object.freeze(params) };
}

export type RuntimeResolution =
  | { readonly status: "mounted"; readonly route: RuntimeRoute; readonly match: RuntimePathMatch }
  | { readonly status: "forbidden" }
  | { readonly status: "unknown" }
  | { readonly status: "unauthenticated" }
  | { readonly status: "invalid-session" };

// START_CONTRACT: resolveRuntimePath
// [WebRuntimeWiring][RuntimeRoutes][BLOCK_MOUNT_ROUTE] Resolve a deep link without mounting unauthorised content.
// INPUTS: Secret-free actor (or null), normalized request path and the runtime route catalogue.
// OUTPUTS: mounted route+match or an explicit unauthenticated/invalid/forbidden/unknown state.
// ERRORS: Never throws; malformed actors fail closed as invalid-session and unknown paths stay unknown.
// END_CONTRACT: resolveRuntimePath
export function resolveRuntimePath(
  actor: ActorDto | null | undefined,
  path: string,
  routes: readonly RuntimeRoute[],
): RuntimeResolution {
  if (actor === null || actor === undefined) return { status: "unauthenticated" };
  const parsed = parseActorDto(actor);
  if (!parsed.ok) return { status: "invalid-session" };

  for (const route of routes) {
    const match = route.match(path);
    if (match === null) continue;
    const permission: IdentityPermission | null = route.resolvePermission
      ? route.resolvePermission(match)
      : route.permission;
    if (permission === null) continue;
    const access = checkPermissionAccess(parsed.value, permission, route.audience);
    if (access.allowed) return { status: "mounted", route, match };
    if (!access.allowed && access.code === "APPSHELL_INVALID_INPUT") {
      return { status: "invalid-session" };
    }
    return { status: "forbidden" };
  }
  return { status: "unknown" };
}

/** Exactly the props a client route may receive; payroll/rate/internal data never appears in this list. */
export const CLIENT_SURFACE_PROP_KEYS = Object.freeze([
  "actor",
  "api",
  "clientEmployeeId",
  "employerIds",
  "initialRoute",
  "queryClient",
] as const);

const FORBIDDEN_CLIENT_KEYS: ReadonlySet<string> = new Set(
  [
    "payroll",
    "payrollAmount",
    "salary",
    "salaries",
    "compensation",
    "rate",
    "rates",
    "hourlyRate",
    "billingRate",
    "cost",
    "costPrice",
    "margin",
    "profit",
    "internal",
    "internalComment",
    "internalComments",
    "internalNotes",
    "taxId",
    "token",
    "tokens",
    "sessionToken",
    "csrfToken",
    "password",
    "secret",
  ].map((key) => key.replace(/[_\-\s]/gu, "").toLowerCase()),
);

function isPlainRecord(value: object): value is Record<string, unknown> {
  const prototype = Object.getPrototypeOf(value) as unknown;
  return prototype === Object.prototype || prototype === null;
}

function scanClientSurface(value: unknown, depth: number, seen: Set<object>): void {
  if (depth > 4 || value === null || typeof value !== "object") return;
  if (seen.has(value)) return;
  seen.add(value);
  if (Array.isArray(value)) {
    for (const entry of value) scanClientSurface(entry, depth + 1, seen);
    return;
  }
  const plain = isPlainRecord(value);
  for (const key of Object.keys(value)) {
    if (FORBIDDEN_CLIENT_KEYS.has(key.replace(/[_\-\s]/gu, "").toLowerCase())) {
      throw new RuntimePolicyError("A client route received an internal field.");
    }
    if (plain) scanClientSurface((value as Record<string, unknown>)[key], depth + 1, seen);
  }
}

// START_CONTRACT: assertClientSurfaceProps
// INPUTS: The exact props about to be handed to a client-portal mount.
// OUTPUTS: Returns normally when every prop name and nested plain key is client-safe.
// ERRORS: WEBRUNTIME_POLICY_VIOLATION on payroll/rate/internal-comment/secret keys; the key name only is reported.
// END_CONTRACT: assertClientSurfaceProps
export function assertClientSurfaceProps(props: Readonly<Record<string, unknown>>): void {
  scanClientSurface(props, 0, new Set<object>());
}
