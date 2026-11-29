// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Define the injected service/auth/insight ports for M-065 and compose domain services once for the route modules.
// SCOPE: Service bundle types, factory injection and actor projection; no environment, pool, SQL or session bootstrap.
// DEPENDS: M-020..M-054 public service interfaces, M-003 IdentityActor and M-007 ServerLogger/AppContext conventions.
// LINKS: docs/modules/M-065.xml; docs/verification/V-M-065.xml
// END_MODULE_CONTRACT

// START_MODULE_MAP
// DomainServiceFactories -> composition-root-owned factories that build services over M-061/M-062/M-063 repositories
// DomainServices -> already-composed service bundle handed to route modules
// DomainHttpAuthPort -> M-007-owned session verification seam (read + CSRF mutation)
// DomainHttpInsightsPort/DomainHttpClientSupportPort -> optional display/comment/crosswalk seams
// DomainHttpDirectoryPorts -> optional employee/client/project display-name read seams (M-074)
// createDomainHttpContext -> validates and freezes the service bundle, composing factory output exactly once
// toServiceActor -> projects an M-003 IdentityActor into each domain module's structural actor shape
// END_MODULE_MAP

// START_CHANGE_SUMMARY
// - Add the M-065 service/factory/auth seams so routes never read env, create connections or issue SQL.
// - Compose each injected factory lazily exactly once and freeze the resulting service bundle.
// - Project the request-fresh M-003 actor into the shared domain actor shape with the optional employee crosswalk.
// - Keep optional display/comment/crosswalk seams explicit rather than inventing data.
// - M-074: accept optional employee/client/project directory ports; absence is valid and resolves names to null.
// END_CHANGE_SUMMARY

import type { IdentityActor } from "@sup/domain/identity";
import type { TaskManagement, TaskActor } from "@sup/domain/tasks";
import type { ProjectManagement, ProjectsActor } from "@sup/domain/projects";
import type { RfcManagement, RfcActor } from "@sup/domain/rfc";
import type { ProblemManagement, ProblemActor } from "@sup/domain/problems";
import type { ReleaseManagement, ReleaseActor } from "@sup/domain/releases";
import type { TimeTracking, TimeTrackingActor } from "@sup/domain/time-tracking";
import type { LeaveManagement, LeaveActor } from "@sup/domain/leave";
import type { TimeSheetBilling, TimeSheetBillingActor } from "@sup/domain/billing";
import type { FinanceViews, FinanceActor } from "@sup/domain/finance-views";
import type { ReportingAnalytics, ReportingActor } from "@sup/domain/reporting";
import type { AdminConsoleApi } from "../admin/index";
import type { ClientComment, ClientTaskSystemOption, DirectoryNamePorts, KpiReading } from "./dto";

export interface DomainServiceFactories {
  readonly tasks: () => TaskManagement;
  readonly projects: () => ProjectManagement;
  readonly rfcs: () => RfcManagement;
  readonly problems: () => ProblemManagement;
  readonly releases: () => ReleaseManagement;
  readonly timeTracking: () => TimeTracking;
  readonly leave: () => LeaveManagement;
  readonly billing: () => TimeSheetBilling;
  readonly finance: () => FinanceViews;
  readonly reporting: () => ReportingAnalytics;
  readonly admin: () => AdminConsoleApi;
}

export interface DomainServices {
  readonly tasks: TaskManagement;
  readonly projects: ProjectManagement;
  readonly rfcs: RfcManagement;
  readonly problems: ProblemManagement;
  readonly releases: ReleaseManagement;
  readonly timeTracking: TimeTracking;
  readonly leave: LeaveManagement;
  readonly billing: TimeSheetBilling;
  readonly finance: FinanceViews;
  readonly reporting: ReportingAnalytics;
  readonly admin: AdminConsoleApi;
}

export type DomainHttpActor = IdentityActor & {
  readonly employeeId?: string | null;
  readonly clientEmployeeId?: string | null;
};

export interface DomainHttpAuthPort {
  /**
   * Verify a bearer session and return the fresh repository actor. The CSRF token is supplied on
   * every request so a composition root may implement this via M-003 SessionService.verifyCsrf;
   * an implementation with a dedicated read-only session introspection may ignore it.
   */
  readonly authenticate: (token: string, csrfToken: string) => Promise<DomainHttpActor>;
  /** Verify bearer + CSRF for a mutation and return the fresh repository actor. */
  readonly authenticateMutation: (token: string, csrfToken: string) => Promise<DomainHttpActor>;
}

export interface DomainHttpInsightsPort {
  /** Manager/developer KPI readings; the composition root owns the formula source. */
  readonly loadKpis: (actor: DomainHttpActor, request: KpiQuery) => Promise<readonly KpiReading[]>;
}

export interface KpiQuery {
  readonly role: string;
  readonly employeeId: string | null;
  readonly statuses: readonly string[];
  readonly search: string;
}

export interface DomainHttpClientSupportPort {
  /** M-003/M-011 crosswalk; never trusted from the request body. */
  readonly resolveClientEmployeeId: (actor: DomainHttpActor) => Promise<string | null>;
  readonly listComments: (
    actor: DomainHttpActor,
    subjectType: "project" | "rfc" | "problem" | "task",
    subjectId: string,
  ) => Promise<readonly ClientComment[]>;
  readonly listSystems: (actor: DomainHttpActor) => Promise<readonly ClientTaskSystemOption[]>;
}

export interface CreateDomainHttpContextOptions {
  readonly services?: DomainServices;
  readonly factories?: DomainServiceFactories;
  readonly auth: DomainHttpAuthPort;
  readonly insights?: DomainHttpInsightsPort;
  readonly clientSupport?: DomainHttpClientSupportPort;
  /** Optional M-074 name lookups; an absent port keeps the response valid with null names. */
  readonly directories?: DomainHttpDirectoryPorts;
}

/** Optional display-name seams owned by the composition root; each one may be absent. */
export type DomainHttpDirectoryPorts = DirectoryNamePorts;

const SERVICE_KEYS = Object.freeze([
  "tasks",
  "projects",
  "rfcs",
  "problems",
  "releases",
  "timeTracking",
  "leave",
  "billing",
  "finance",
  "reporting",
  "admin",
] as const);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requireRecord(value: unknown, field: string): Record<string, unknown> {
  if (!isRecord(value)) {
    throw new TypeError(`${field} must be an object.`);
  }
  return value;
}

function resolveServices(options: CreateDomainHttpContextOptions): DomainServices {
  const record = requireRecord(options, "createDomainHttpContext options");
  const supplied = record.services;
  if (isRecord(supplied)) {
    const services: Record<string, unknown> = {};
    for (const key of SERVICE_KEYS) {
      const value = supplied[key];
      if (!isRecord(value)) {
        throw new TypeError(`services.${key} must be a composed service.`);
      }
      services[key] = value;
    }
    return Object.freeze(services) as unknown as DomainServices;
  }
  const factories = record.factories;
  if (!isRecord(factories)) {
    throw new TypeError("createDomainHttpContext requires services or factories.");
  }
  const composed: Record<string, unknown> = {};
  for (const key of SERVICE_KEYS) {
    const factory = factories[key];
    if (typeof factory !== "function") {
      throw new TypeError(`factories.${key} must be a function.`);
    }
    composed[key] = (factory as () => unknown)();
  }
  return Object.freeze(composed) as unknown as DomainServices;
}

const DIRECTORY_PORT_KEYS = Object.freeze(["employees", "clients", "projects"] as const);

function resolveDirectoryPorts(value: unknown): DomainHttpDirectoryPorts {
  const record = requireRecord(value, "directories");
  const ports: Record<string, unknown> = {};
  for (const key of DIRECTORY_PORT_KEYS) {
    const port = record[key];
    if (port === undefined) continue;
    const portRecord = requireRecord(port, `directories.${key}`);
    if (typeof portRecord["findDisplayNameById"] !== "function") {
      throw new TypeError(`directories.${key} must provide findDisplayNameById().`);
    }
    ports[key] = portRecord;
  }
  return Object.freeze(ports) as unknown as DomainHttpDirectoryPorts;
}

// START_CONTRACT: createDomainHttpContext
// INPUTS: Already-composed services or composition-root factories plus the M-007 auth seam and optional display ports.
// OUTPUTS: A frozen bundle; factories execute exactly once and route modules only see composed services.
// ERRORS: Malformed DI throws at construction, never during a request.
// END_CONTRACT: createDomainHttpContext
export function createDomainHttpContext(
  options: CreateDomainHttpContextOptions,
): DomainHttpContext {
  const record = requireRecord(options, "createDomainHttpContext options");
  const auth = requireRecord(record.auth, "auth") as unknown as DomainHttpAuthPort;
  if (typeof auth.authenticate !== "function" || typeof auth.authenticateMutation !== "function") {
    throw new TypeError("auth must provide authenticate() and authenticateMutation().");
  }
  return Object.freeze({
    services: resolveServices(options),
    auth,
    ...(record.insights === undefined
      ? {}
      : { insights: requireRecord(record.insights, "insights") as unknown as DomainHttpInsightsPort }),
    ...(record.clientSupport === undefined
      ? {}
      : {
          clientSupport: requireRecord(
            record.clientSupport,
            "clientSupport",
          ) as unknown as DomainHttpClientSupportPort,
        }),
    ...(record.directories === undefined
      ? {}
      : { directories: resolveDirectoryPorts(record.directories) }),
  });
}

export interface DomainHttpContext {
  readonly services: DomainServices;
  readonly auth: DomainHttpAuthPort;
  readonly insights?: DomainHttpInsightsPort;
  readonly clientSupport?: DomainHttpClientSupportPort;
  readonly directories?: DomainHttpDirectoryPorts;
}

// START_CONTRACT: toServiceActor
// INPUTS: A request-fresh M-003 actor plus the optional composition-root employee crosswalks.
// OUTPUTS: The structural actor shape accepted by every domain module (roles/project scopes preserved).
// ERRORS: No value is invented; absent employee ids stay absent.
// END_CONTRACT: toServiceActor
export function toServiceActor(actor: DomainHttpActor): {
  readonly id: string;
  readonly kind: "internal" | "client";
  readonly employerId: string;
  readonly roles: readonly string[];
  readonly permissions: readonly string[];
  readonly employeeId?: string | null;
  readonly projectAssignments: readonly {
    readonly projectId: string;
    readonly scopes: readonly string[];
  }[];
} {
  return {
    id: actor.id,
    kind: actor.kind,
    employerId: actor.employerId,
    roles: [...actor.roles],
    permissions: [...actor.permissions],
    ...(actor.employeeId === undefined ? {} : { employeeId: actor.employeeId }),
    projectAssignments: actor.projectAssignments.map((assignment) => ({
      projectId: assignment.projectId,
      scopes: [...assignment.scopes],
    })),
  };
}

export function taskActor(actor: DomainHttpActor): TaskActor {
  return toServiceActor(actor) as unknown as TaskActor;
}

export function projectsActor(actor: DomainHttpActor): ProjectsActor {
  return toServiceActor(actor) as unknown as ProjectsActor;
}

export function rfcActor(actor: DomainHttpActor): RfcActor {
  return toServiceActor(actor) as unknown as RfcActor;
}

export function problemActor(actor: DomainHttpActor): ProblemActor {
  return toServiceActor(actor) as unknown as ProblemActor;
}

export function releaseActor(actor: DomainHttpActor): ReleaseActor {
  return toServiceActor(actor) as unknown as ReleaseActor;
}

export function timeTrackingActor(actor: DomainHttpActor): TimeTrackingActor {
  return toServiceActor(actor) as unknown as TimeTrackingActor;
}

export function leaveActor(actor: DomainHttpActor): LeaveActor {
  return toServiceActor(actor) as unknown as LeaveActor;
}

export function billingActor(actor: DomainHttpActor): TimeSheetBillingActor {
  return toServiceActor(actor) as unknown as TimeSheetBillingActor;
}

export function financeActor(actor: DomainHttpActor): FinanceActor {
  return {
    ...toServiceActor(actor),
    employeeId: actor.employeeId ?? null,
  } as unknown as FinanceActor;
}

export function reportingActor(actor: DomainHttpActor): ReportingActor {
  return {
    ...toServiceActor(actor),
    employeeId: actor.employeeId ?? null,
  } as unknown as ReportingActor;
}
