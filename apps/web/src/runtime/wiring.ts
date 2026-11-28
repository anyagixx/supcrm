// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Compose the M-066 runtime: route catalogue + HTTP-backed feature adapters + demo login client.
// SCOPE: Construction/validation only; adapters come from M-065 and business rules stay in the features/domain.
// DEPENDS: M-065 adapters and the M-066 model, session, transport and route catalogue.
// LINKS: docs/modules/M-066.xml; docs/verification/V-M-066.xml
// INVARIANTS: Missing session/adapter configuration fails at construction with WEBRUNTIME_INVALID_INPUT;
//             every adapter shares one transport; no token is copied outside the session seam.
// END_MODULE_CONTRACT

// START_MODULE_MAP
// CreateRuntimeOptions -> session + injected fetch/transport + optional failure/audit callbacks
// RuntimeWiring -> routes + adapters + login client handed to RuntimeRoutes
// createRuntimeRoutes -> validates input, builds the transport/adapters, emits the HttpAdapters marker
// END_MODULE_MAP

// START_CHANGE_SUMMARY
// - Add the documented createRuntimeRoutes(options) entry point returning RuntimeRoute[] and RuntimeAdapters.
// - Reuse the M-065 fetch transport (or a host-supplied transport) so components never call fetch.
// - Emit [WebRuntimeWiring][HttpAdapters][BLOCK_MAP_DTO] once when the three adapters are mapped.
// END_CHANGE_SUMMARY

import type { DomainHttpTransport } from "../../../api/src/domain-http/adapters";
import { RuntimeConfigurationError } from "./guards";
import {
  createRuntimeAdapters,
  createRuntimeLoginClient,
  createRuntimeTransport,
} from "./http";
import {
  RUNTIME_AUDIT_MARKERS,
  type RuntimeAdapters,
  type RuntimeAuditHandler,
  type RuntimeFetch,
  type RuntimeLoginClient,
  type RuntimeRoute,
  type RuntimeSession,
} from "./model";
import { buildRuntimeRoutes } from "./routes";

export interface CreateRuntimeOptions {
  readonly session: RuntimeSession;
  /** Fetch-like client injected by the host for both login and the domain adapters. */
  readonly http?: RuntimeFetch | undefined;
  /** Pre-built M-065 transport (tests/stand composition); takes precedence over http/baseUrl. */
  readonly transport?: DomainHttpTransport | undefined;
  /** Base URL for the M-065 fetch transport; defaults to same-origin and keeps /api/v1 paths. */
  readonly baseUrl?: string | undefined;
  readonly loginPath?: string | undefined;
  readonly onAudit?: RuntimeAuditHandler | undefined;
  readonly onAuthExpired?: (() => void) | undefined;
  readonly onUnavailable?: (() => void) | undefined;
}

export interface RuntimeWiring {
  readonly routes: readonly RuntimeRoute[];
  readonly adapters: RuntimeAdapters;
  readonly login: RuntimeLoginClient;
}

function requireSession(session: unknown): RuntimeSession {
  if (session === null || session === undefined || typeof session !== "object") {
    throw new RuntimeConfigurationError("createRuntimeRoutes requires a RuntimeSession.");
  }
  const candidate = session as Partial<RuntimeSession>;
  if (typeof candidate.getToken !== "function" || typeof candidate.getCsrfToken !== "function") {
    throw new RuntimeConfigurationError("RuntimeSession must provide getToken() and getCsrfToken().");
  }
  if (typeof candidate.setTokens !== "function" || typeof candidate.clear !== "function") {
    throw new RuntimeConfigurationError("RuntimeSession must provide setTokens() and clear().");
  }
  return candidate as RuntimeSession;
}

// START_CONTRACT: createRuntimeRoutes
// [WebRuntimeWiring][HttpAdapters][BLOCK_MAP_DTO] Compose the route table with HTTP-backed feature adapters.
// INPUTS: Runtime session plus the host-supplied fetch/transport and optional audit/failure callbacks.
// OUTPUTS: { routes, adapters, login } ready for RuntimeRoutes; routes cover workbench, editors, client portal and placeholders.
// ERRORS: WEBRUNTIME_INVALID_INPUT when the session or configuration is missing/malformed.
// END_CONTRACT: createRuntimeRoutes
export function createRuntimeRoutes(options: CreateRuntimeOptions): RuntimeWiring {
  if (options === null || options === undefined || typeof options !== "object") {
    throw new RuntimeConfigurationError("createRuntimeRoutes requires options.");
  }
  const session = requireSession(options.session);
  if (options.onAudit !== undefined && typeof options.onAudit !== "function") {
    throw new RuntimeConfigurationError("onAudit must be a function.");
  }
  // START_BLOCK_MAP_DTO
  // [WebRuntimeWiring][HttpAdapters][BLOCK_MAP_DTO] Map the three feature APIs onto one M-065 transport without copying tokens.
  const transport = createRuntimeTransport({
    session,
    ...(options.http === undefined ? {} : { http: options.http }),
    ...(options.transport === undefined ? {} : { transport: options.transport }),
    ...(options.baseUrl === undefined ? {} : { baseUrl: options.baseUrl }),
    ...(options.onAuthExpired === undefined ? {} : { onAuthExpired: options.onAuthExpired }),
    ...(options.onUnavailable === undefined ? {} : { onUnavailable: options.onUnavailable }),
  });
  const adapters = createRuntimeAdapters(transport);
  options.onAudit?.({ marker: RUNTIME_AUDIT_MARKERS[1], outcome: "mapped" });
  // END_BLOCK_MAP_DTO
  const login = createRuntimeLoginClient({
    ...(options.http === undefined ? {} : { http: options.http }),
    ...(options.loginPath === undefined ? {} : { loginPath: options.loginPath }),
  });
  return Object.freeze({
    routes: buildRuntimeRoutes(),
    adapters: Object.freeze(adapters),
    login,
  });
}
