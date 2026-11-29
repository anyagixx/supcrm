// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Define the browser-safe M-066 runtime vocabulary: session seam, audit markers, adapter bundle and route mounts.
// SCOPE: Types/constants only — no transport, storage, React state or feature implementation.
// DEPENDS: M-008 public shell DTO/route types and the fixed M-050/M-051/M-052/M-068/M-069/M-070/M-071 API interfaces (type-only).
// LINKS: docs/modules/M-066.xml; docs/verification/V-M-066.xml
// INVARIANTS: Audit events carry a fixed marker and outcome only; sessions carry opaque tokens and never credentials.
// END_MODULE_CONTRACT

// START_MODULE_MAP
// RuntimeTokens/RuntimeSession/RuntimeSessionSnapshot -> injected token + CSRF provider seam
// RUNTIME_AUDIT_MARKERS/RuntimeAuditEvent -> the two V-M-066 markers and payload-free outcomes
// RuntimeAdapters -> Workbench/Entity/ClientPortal/Projects/ServiceDesk/Finance/Admin APIs bound to the domain HTTP transport
// RuntimeRoute/RuntimeRouteContext -> typed route mount table used by RuntimeRoutes
// RuntimeLoginInput/IssuedRuntimeSession/RuntimeLoginClient -> pre-auth login exchange vocabulary
// END_MODULE_MAP

// START_CHANGE_SUMMARY
// - Add the M-066 runtime session seam (token + CSRF provider) without any credential defaults.
// - Add the fixed V-M-066 audit markers/outcomes; events never carry actor, route, token or payload data.
// - Add the typed route catalogue contract and adapter bundle shared by the wiring and the React component.
// - Add the login exchange vocabulary for POST /api/v1/session/login; the password only travels in the request body.
// - Extend the adapter bundle and mount kinds with the M-068/M-069/M-070/M-071 workspaces mounted by M-066.
// END_CHANGE_SUMMARY

import type { ReactNode } from "react";
import type { QueryClient } from "@tanstack/react-query";
import type {
  ActorDto,
  IdentityPermission,
  RouteAudience,
} from "../shell/index";
import type { AdminApi } from "../features/admin/index";
import type { ClientPortalApi } from "../features/client-portal/index";
import type { WorkbenchApi } from "../features/dashboard/index";
import type { EntityApi } from "../features/editors/index";
import type { FinanceApi } from "../features/finance/index";
import type { ProjectsApi } from "../features/projects/index";
import type { ServiceDeskApi } from "../features/support-desk/index";

/** Opaque session credentials. They are never rendered, logged, audited or stored outside the injected seam. */
export interface RuntimeTokens {
  readonly token: string;
  readonly csrfToken: string;
}

export interface RuntimeSessionSnapshot {
  readonly token: string | null;
  readonly csrfToken: string | null;
}

/**
 * Host-injected session seam. The runtime never reads cookies or credentials itself; it asks this
 * provider for the current bearer/CSRF pair and writes back only issued session tokens.
 */
export interface RuntimeSession {
  readonly getToken: () => string | null;
  readonly getCsrfToken: () => string | null;
  readonly setTokens: (tokens: RuntimeTokens) => void;
  readonly clear: () => void;
  /** Optional reactivity: hosts backed by Web Storage notify the runtime after an external change. */
  readonly subscribe?: ((listener: () => void) => () => void) | undefined;
  readonly getSnapshot?: (() => RuntimeSessionSnapshot) | undefined;
}

export const RUNTIME_AUDIT_MARKERS = Object.freeze([
  "[WebRuntimeWiring][RuntimeRoutes][BLOCK_MOUNT_ROUTE]",
  "[WebRuntimeWiring][HttpAdapters][BLOCK_MAP_DTO]",
] as const);

export type RuntimeAuditMarker = (typeof RUNTIME_AUDIT_MARKERS)[number];

export const RUNTIME_AUDIT_OUTCOMES = Object.freeze([
  "mounted",
  "denied",
  "not-found",
  "unauthenticated",
  "invalid-session",
  "login-issued",
  "login-failed",
  "session-expired",
  "server-unavailable",
  "signed-out",
  "mapped",
] as const);

export type RuntimeAuditOutcome = (typeof RUNTIME_AUDIT_OUTCOMES)[number];

/** Payload-free audit event: marker + outcome only, by construction. */
export interface RuntimeAuditEvent {
  readonly marker: RuntimeAuditMarker;
  readonly outcome: RuntimeAuditOutcome;
}

export type RuntimeAuditHandler = (event: RuntimeAuditEvent) => void;

/** The seven feature API boundaries the runtime binds to one HTTP transport. */
export interface RuntimeAdapters {
  readonly workbench: WorkbenchApi;
  readonly entity: EntityApi;
  readonly clientPortal: ClientPortalApi;
  readonly projects: ProjectsApi;
  readonly serviceDesk: ServiceDeskApi;
  readonly finance: FinanceApi;
  readonly admin: AdminApi;
}

export type RuntimeMountKind =
  | "workbench"
  | "editor"
  | "client-portal"
  | "projects"
  | "service-desk"
  | "finance"
  | "admin"
  | "unavailable";

export interface RuntimePathMatch {
  readonly params: Readonly<Record<string, string>>;
}

export interface RuntimeRouteContext {
  readonly actor: ActorDto;
  readonly adapters: RuntimeAdapters;
  readonly employeeId?: string | null | undefined;
  readonly clientEmployeeId?: string | null | undefined;
  readonly employerIds?: readonly string[] | null | undefined;
  readonly queryClient: QueryClient;
  readonly onNavigate: (path: string) => void;
}

export interface RuntimeRoute {
  readonly id: string;
  readonly path: string;
  readonly kind: RuntimeMountKind;
  readonly module: string;
  readonly audience: RouteAudience;
  readonly permission: IdentityPermission;
  /** Optional per-match permission (editor entity types); null means the path is unknown and must stay denied. */
  readonly resolvePermission?: ((match: RuntimePathMatch) => IdentityPermission | null) | undefined;
  readonly match: (path: string) => RuntimePathMatch | null;
  readonly render: (match: RuntimePathMatch, context: RuntimeRouteContext) => ReactNode;
}

/** Login request DTO mirrored from the M-007 LoginRequest schema; no value is embedded. */
export interface RuntimeLoginInput {
  readonly kind: "internal" | "client";
  readonly employerId: string;
  readonly login: string;
  readonly password: string;
}

/** Issued-session DTO projection; the actor must already be validated by the shell DTO parser. */
export interface IssuedRuntimeSession {
  readonly tokens: RuntimeTokens;
  readonly actor: ActorDto;
  readonly expiresAt: string | null;
}

export type RuntimeLoginFailureCode =
  | "WEBRUNTIME_INVALID_INPUT"
  | "WEBRUNTIME_AUTH_FAILED"
  | "WEBRUNTIME_UNAVAILABLE";

export type RuntimeLoginClient = (input: RuntimeLoginInput) => Promise<IssuedRuntimeSession>;

/** Fetch-like transport injected by the host; components never call the global fetch directly. */
export type RuntimeFetch = (input: string, init?: RequestInit) => Promise<Response>;

/** Raw HTTP request shape re-exported from M-065 so hosts can inject a deterministic transport. */
export type {
  DomainHttpTransport,
  DomainHttpTransportRequest,
} from "../../../api/src/domain-http/adapters";
