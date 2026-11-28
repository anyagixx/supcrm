/**
 * Browser-safe view models for M-008. This file deliberately has no server,
 * database, credential or persistence imports.
 */

export type ActorKind = "internal" | "client";

export type ProjectScope = "member" | "manager" | "responsible" | "executor" | "initiator" | "curator";

/** Canonical M-003 roles. The web model mirrors the server boundary without importing server code. */
export const INTERNAL_IDENTITY_ROLES = Object.freeze([
  "administrator",
  "manager",
  "responsible",
  "executor",
  "initiator",
  "curator",
  "auditor",
  "viewer",
] as const);

export const CLIENT_IDENTITY_ROLES = Object.freeze([
  "client_administrator",
  "client_manager",
  "client_member",
  "client_viewer",
] as const);

export const IDENTITY_ROLES = Object.freeze([
  ...INTERNAL_IDENTITY_ROLES,
  ...CLIENT_IDENTITY_ROLES,
] as const);

export type InternalIdentityRole = (typeof INTERNAL_IDENTITY_ROLES)[number];
export type ClientIdentityRole = (typeof CLIENT_IDENTITY_ROLES)[number];
export type IdentityRole = InternalIdentityRole | ClientIdentityRole;

/** The only permission vocabulary accepted by M-008, mirroring M-003 exactly. */
export const IDENTITY_PERMISSIONS = Object.freeze([
  "task:read",
  "task:create",
  "task:update",
  "task:comment",
  "task:assign",
  "project:read",
  "project:create",
  "project:update",
  "user:manage",
  "payroll:read",
  "rate:read",
  "taxId:read",
  "internalComment:read",
] as const);

export type IdentityPermission = (typeof IDENTITY_PERMISSIONS)[number];

export interface ProjectAssignmentDto {
  readonly projectId: string;
  readonly scopes: readonly ProjectScope[];
}

/** Secret-free projection of the M-007 actor DTO. Tokens and credentials are not part of this type. */
export interface ActorDto {
  readonly id: string;
  readonly kind: ActorKind;
  readonly employerId: string;
  readonly roles: readonly IdentityRole[];
  readonly permissions: readonly IdentityPermission[];
  readonly projectAssignments: readonly ProjectAssignmentDto[];
}

/** Browser-safe current-session response. Issued-session token DTOs are intentionally not modelled here. */
export interface CurrentSessionDto {
  readonly actor: ActorDto;
}

/** Token acquisition, storage and refresh remain inside the injected adapter. */
export interface AuthAdapter {
  readonly getCurrentSession: () => Promise<CurrentSessionDto | null>;
  readonly signOut: () => Promise<void>;
}

/** Presentation-only aliases. Neither an alias nor a canonical role grants access. */
export type PersonaAlias = "manager" | "developer" | "support" | "client" | "finance" | "administrator";
export type RouteAudience = "employee" | "client" | "finance" | "admin";

export interface PersonaDefinition {
  readonly label: string;
  readonly internalRoles: readonly InternalIdentityRole[];
  readonly clientRoles: readonly ClientIdentityRole[];
  /** Priority is presentation-only; access still requires the route permission and actor kind. */
  readonly priority: number;
}

export const PERSONA_ALIASES = Object.freeze([
  "manager",
  "developer",
  "support",
  "client",
  "finance",
  "administrator",
] as const);

export const PERSONA_DEFINITIONS = Object.freeze({
  manager: Object.freeze({
    label: "Руководитель",
    internalRoles: Object.freeze(["manager"] as const),
    clientRoles: Object.freeze([] as const),
    priority: 10,
  }) satisfies PersonaDefinition,
  developer: Object.freeze({
    label: "Разработчик",
    internalRoles: Object.freeze(["executor", "responsible"] as const),
    clientRoles: Object.freeze([] as const),
    priority: 20,
  }) satisfies PersonaDefinition,
  support: Object.freeze({
    label: "Первая линия поддержки",
    internalRoles: Object.freeze(["initiator", "curator"] as const),
    clientRoles: Object.freeze([] as const),
    priority: 30,
  }) satisfies PersonaDefinition,
  client: Object.freeze({
    label: "Клиент",
    internalRoles: Object.freeze([] as const),
    clientRoles: Object.freeze(["client_administrator", "client_manager", "client_member", "client_viewer"] as const),
    priority: 0,
  }) satisfies PersonaDefinition,
  finance: Object.freeze({
    label: "Финансист",
    internalRoles: Object.freeze(["auditor"] as const),
    clientRoles: Object.freeze([] as const),
    priority: 40,
  }) satisfies PersonaDefinition,
  administrator: Object.freeze({
    label: "Администратор",
    internalRoles: Object.freeze(["administrator"] as const),
    clientRoles: Object.freeze([] as const),
    priority: 50,
  }) satisfies PersonaDefinition,
});

export const PERSONA_ALIAS_LABELS: Readonly<Record<PersonaAlias, string>> = Object.freeze(
  Object.fromEntries(PERSONA_ALIASES.map((alias) => [alias, PERSONA_DEFINITIONS[alias].label])) as Record<PersonaAlias, string>,
);

export interface AppRoute {
  readonly id: string;
  readonly label: string;
  readonly title: string;
  readonly description: string;
  readonly path: string;
  readonly permission: IdentityPermission;
  readonly audience: RouteAudience;
  readonly persona?: PersonaAlias | undefined;
  readonly badge?: "neutral" | "info" | "success" | "warning";
}

/** Route catalogue is presentation data. Every route is gated by a real M-003 permission and actor kind. */
export const APP_ROUTES: readonly AppRoute[] = Object.freeze([
  {
    id: "manager-workspace",
    label: "Рабочее место руководителя",
    title: "Рабочее место руководителя",
    description: "Обзор проектов, команды и решений — без подмены серверной авторизации.",
    path: "/workspace/manager",
    permission: "project:read",
    audience: "employee",
    persona: "manager",
    badge: "info",
  },
  {
    id: "developer-workspace",
    label: "Рабочее место разработчика",
    title: "Рабочее место разработчика",
    description: "Личные задачи, изменения и совместная работа над проектами.",
    path: "/workspace/developer",
    permission: "task:read",
    audience: "employee",
    persona: "developer",
    badge: "info",
  },
  {
    id: "support-workspace",
    label: "Рабочее место поддержки",
    title: "Первая линия поддержки",
    description: "Входящие обращения, диагностика и передача сложных вопросов.",
    path: "/workspace/support",
    permission: "task:comment",
    audience: "employee",
    persona: "support",
    badge: "warning",
  },
  {
    id: "client-workspace",
    label: "Кабинет клиента",
    title: "Кабинет клиента",
    description: "Ваши проекты, запросы и согласования в отдельном клиентском пространстве.",
    path: "/workspace/client",
    permission: "project:read",
    audience: "client",
    persona: "client",
    badge: "success",
  },
  {
    id: "finance-workspace",
    label: "Рабочее место финансов",
    title: "Рабочее место финансов",
    description: "Billing-сводки и финансовый контроль в изолированном разделе.",
    path: "/workspace/finance",
    permission: "payroll:read",
    audience: "finance",
    persona: "finance",
    badge: "warning",
  },
  {
    id: "admin-workspace",
    label: "Рабочее место администратора",
    title: "Панель администратора",
    description: "Управление доступом, безопасность и операционное состояние системы.",
    path: "/workspace/admin",
    permission: "user:manage",
    audience: "admin",
    persona: "administrator",
    badge: "neutral",
  },
  {
    id: "projects",
    label: "Проекты",
    title: "Проекты",
    description: "Раздел проектов будет подключён отдельным модулем.",
    path: "/projects",
    permission: "project:read",
    audience: "employee",
    badge: "neutral",
  },
  {
    id: "tasks",
    label: "Задачи",
    title: "Задачи",
    description: "Раздел задач будет подключён отдельным модулем.",
    path: "/tasks",
    permission: "task:read",
    audience: "employee",
    badge: "neutral",
  },
  {
    id: "service-desk",
    label: "Сервис-деск",
    title: "Сервис-деск",
    description: "Раздел обращений будет подключён отдельным модулем.",
    path: "/service-desk",
    permission: "task:comment",
    audience: "employee",
    badge: "neutral",
  },
  {
    id: "client-requests",
    label: "Мои запросы",
    title: "Мои запросы",
    description: "Раздел клиентских запросов будет подключён отдельным модулем.",
    path: "/client/requests",
    permission: "task:read",
    audience: "client",
    badge: "neutral",
  },
  {
    id: "billing",
    label: "Биллинг",
    title: "Биллинг",
    description: "Финансовый раздел будет подключён отдельным модулем.",
    path: "/finance/billing",
    permission: "rate:read",
    audience: "finance",
    badge: "neutral",
  },
  {
    id: "payroll",
    label: "Зарплаты",
    title: "Зарплаты",
    description: "Payroll-раздел будет подключён отдельным модулем.",
    path: "/finance/payroll",
    permission: "payroll:read",
    audience: "finance",
    badge: "neutral",
  },
  {
    id: "admin-users",
    label: "Пользователи и доступ",
    title: "Пользователи и доступ",
    description: "Административный раздел будет подключён отдельным модулем.",
    path: "/admin/users",
    permission: "user:manage",
    audience: "admin",
    badge: "neutral",
  },
  {
    id: "admin-audit",
    label: "Аудит",
    title: "Аудит",
    description: "Раздел аудита будет подключён отдельным модулем.",
    path: "/admin/audit",
    permission: "user:manage",
    audience: "admin",
    badge: "neutral",
  },
]);

export type ActorDtoParseResult =
  | { readonly ok: true; readonly value: ActorDto }
  | { readonly ok: false; readonly code: "APPSHELL_INVALID_INPUT" };

export type PermissionCheckResult =
  | { readonly allowed: true }
  | {
      readonly allowed: false;
      readonly code: "APPSHELL_INVALID_INPUT" | "APPSHELL_POLICY_VIOLATION";
      readonly reason: "unauthenticated" | "invalid-actor" | "unknown-permission" | "audience-mismatch" | "missing-permission";
    };

export type RouteAccess = PermissionCheckResult;

export type ShellAuditOutcome = "allowed" | "denied" | "invalid" | "rendered";

/** Audit events contain fixed markers and outcomes only; actor, route and permission payloads are excluded. */
export interface ShellAuditEvent {
  readonly marker: "[AppShell][PermissionGate][BLOCK_CHECK_ROUTE]" | "[AppShell][AppRoutes][BLOCK_RENDER_SHELL]";
  readonly outcome: ShellAuditOutcome;
}

export interface ActorPersona {
  readonly alias: PersonaAlias;
  readonly label: string;
}

const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/u;
const INTERNAL_ROLE_SET: ReadonlySet<string> = new Set(INTERNAL_IDENTITY_ROLES);
const CLIENT_ROLE_SET: ReadonlySet<string> = new Set(CLIENT_IDENTITY_ROLES);
const PERMISSION_SET: ReadonlySet<string> = new Set(IDENTITY_PERMISSIONS);
const PROJECT_SCOPE_SET: ReadonlySet<string> = new Set(["member", "manager", "responsible", "executor", "initiator", "curator"]);

function isBoundedId(value: unknown): value is string {
  return typeof value === "string"
    && value.length >= 1
    && value.length <= 256
    && value === value.trim()
    && !CONTROL_CHARACTERS.test(value);
}

function isUniqueStringArray(value: unknown, maximum: number): value is readonly string[] {
  return Array.isArray(value)
    && value.length > 0
    && value.length <= maximum
    && value.every((entry) => isBoundedId(entry))
    && new Set(value).size === value.length;
}

// START_CONTRACT: parseActorDto
/** Validate the secret-free browser DTO and reject unknown, duplicate or actor-kind-mismatched RBAC values. */
export function parseActorDto(input: unknown): ActorDtoParseResult {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    return { ok: false, code: "APPSHELL_INVALID_INPUT" };
  }

  const candidate = input as Record<string, unknown>;
  if (
    !isBoundedId(candidate.id)
    || (candidate.kind !== "internal" && candidate.kind !== "client")
    || !isBoundedId(candidate.employerId)
    || !isUniqueStringArray(candidate.roles, 32)
    || !Array.isArray(candidate.permissions)
    || candidate.permissions.length > IDENTITY_PERMISSIONS.length
    || !candidate.permissions.every((entry: unknown) => typeof entry === "string" && PERMISSION_SET.has(entry))
    || new Set(candidate.permissions).size !== candidate.permissions.length
    || !Array.isArray(candidate.projectAssignments)
    || candidate.projectAssignments.length > 256
  ) {
    return { ok: false, code: "APPSHELL_INVALID_INPUT" };
  }

  const roleSet = candidate.kind === "internal" ? INTERNAL_ROLE_SET : CLIENT_ROLE_SET;
  if (!candidate.roles.every((role) => roleSet.has(role))) {
    return { ok: false, code: "APPSHELL_INVALID_INPUT" };
  }

  const assignmentsAreValid = candidate.projectAssignments.every((entry: unknown) => {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) return false;
    const assignment = entry as Record<string, unknown>;
    return isBoundedId(assignment.projectId)
      && Array.isArray(assignment.scopes)
      && assignment.scopes.length > 0
      && assignment.scopes.length <= 6
      && assignment.scopes.every((scope: unknown) => typeof scope === "string" && PROJECT_SCOPE_SET.has(scope))
      && new Set(assignment.scopes).size === assignment.scopes.length;
  });
  const assignmentIds = candidate.projectAssignments.map((entry) => (entry as { projectId: string }).projectId);

  if (!assignmentsAreValid || new Set(assignmentIds).size !== assignmentIds.length) {
    return { ok: false, code: "APPSHELL_INVALID_INPUT" };
  }

  return {
    ok: true,
    value: Object.freeze({
      id: candidate.id,
      kind: candidate.kind,
      employerId: candidate.employerId,
      roles: Object.freeze([...candidate.roles]) as readonly IdentityRole[],
      permissions: Object.freeze([...candidate.permissions]) as readonly IdentityPermission[],
      projectAssignments: Object.freeze(candidate.projectAssignments.map((entry) => {
        const assignment = entry as { projectId: string; scopes: readonly string[] };
        return Object.freeze({ projectId: assignment.projectId, scopes: Object.freeze([...assignment.scopes]) as readonly ProjectScope[] });
      })),
    }),
  };
}
// END_CONTRACT: parseActorDto

// START_CONTRACT: hasPermission
/** Authorization consumes only explicit, validated, server-effective permission IDs. */
export function hasPermission(actor: ActorDto | null | undefined, permission: IdentityPermission): boolean {
  return Boolean(actor && PERMISSION_SET.has(permission) && actor.permissions.includes(permission));
}
// END_CONTRACT: hasPermission

function audienceMatches(actor: ActorDto, audience: RouteAudience | undefined): boolean {
  if (audience === undefined) return true;
  if (actor.kind === "client") return audience === "client";
  return audience === "employee" || audience === "finance" || audience === "admin";
}

// START_CONTRACT: checkPermissionAccess
/** Validate an optional audience plus one known permission. Unknown permissions fail closed as invalid input. */
export function checkPermissionAccess(
  actor: ActorDto | null | undefined,
  permission: unknown,
  audience?: RouteAudience | undefined,
): PermissionCheckResult {
  if (typeof permission !== "string" || !(IDENTITY_PERMISSIONS as readonly string[]).includes(permission)) {
    return { allowed: false, code: "APPSHELL_INVALID_INPUT", reason: "unknown-permission" };
  }
  if (!actor) return { allowed: false, code: "APPSHELL_POLICY_VIOLATION", reason: "unauthenticated" };
  const parsed = parseActorDto(actor);
  if (!parsed.ok) return { allowed: false, code: "APPSHELL_INVALID_INPUT", reason: "invalid-actor" };
  if (!audienceMatches(parsed.value, audience)) {
    return { allowed: false, code: "APPSHELL_POLICY_VIOLATION", reason: "audience-mismatch" };
  }
  if (!hasPermission(parsed.value, permission as IdentityPermission)) {
    return { allowed: false, code: "APPSHELL_POLICY_VIOLATION", reason: "missing-permission" };
  }
  return { allowed: true };
}
// END_CONTRACT: checkPermissionAccess

// START_CONTRACT: checkRouteAccess
// [AppShell][PermissionGate][BLOCK_CHECK_ROUTE] Evaluate DTO validity, experience boundary and explicit permission.
export function checkRouteAccess(actor: ActorDto | null | undefined, route: AppRoute): RouteAccess {
  if (!actor) return { allowed: false, code: "APPSHELL_POLICY_VIOLATION", reason: "unauthenticated" };
  if (!route || typeof route.permission !== "string" || !PERMISSION_SET.has(route.permission)) {
    return { allowed: false, code: "APPSHELL_INVALID_INPUT", reason: "unknown-permission" };
  }
  return checkPermissionAccess(actor, route.permission, route.audience);
}
// END_CONTRACT: checkRouteAccess

// START_CONTRACT: getPermittedNavigation
/** Hidden navigation is derived from the same route gate as route rendering. */
export function getPermittedNavigation(
  actor: ActorDto | null | undefined,
  routes: readonly AppRoute[] = APP_ROUTES,
): readonly AppRoute[] {
  return routes.filter((route) => checkRouteAccess(actor, route).allowed);
}
// END_CONTRACT: getPermittedNavigation

function personaPriority(actor: ActorDto, alias: PersonaAlias, permission: IdentityPermission): number | undefined {
  const definition = PERSONA_DEFINITIONS[alias];
  const roleMatches = actor.kind === "client"
    ? actor.roles.some((role) => (definition.clientRoles as readonly string[]).includes(role))
    : actor.roles.some((role) => (definition.internalRoles as readonly string[]).includes(role));
  if (!roleMatches || !hasPermission(actor, permission)) return undefined;
  return definition.priority;
}

// START_CONTRACT: resolveActorPersona
/** Choose a presentation persona only when both a canonical role and a relevant effective permission match. */
export function resolveActorPersona(actor: ActorDto | null | undefined): ActorPersona | undefined {
  if (!actor) return undefined;
  const parsed = parseActorDto(actor);
  if (!parsed.ok) return undefined;
  const permissionForAlias: Readonly<Record<PersonaAlias, IdentityPermission>> = {
    manager: "project:read",
    developer: "task:read",
    support: "task:comment",
    client: "project:read",
    finance: "payroll:read",
    administrator: "user:manage",
  };
  const ranked = PERSONA_ALIASES
    .map((alias) => ({ alias, priority: personaPriority(parsed.value, alias, permissionForAlias[alias]) }))
    .filter((entry): entry is { alias: PersonaAlias; priority: number } => entry.priority !== undefined)
    .sort((left, right) => left.priority - right.priority);
  const selected = ranked[0]?.alias;
  return selected ? { alias: selected, label: PERSONA_DEFINITIONS[selected].label } : undefined;
}
// END_CONTRACT: resolveActorPersona

// START_CONTRACT: resolveLandingPath
/** Persona and role labels prioritize already-authorized routes; they never grant access by themselves. */
export function resolveLandingPath(
  actor: ActorDto | null | undefined,
  routes: readonly AppRoute[] = APP_ROUTES,
): string | undefined {
  if (!actor) return undefined;
  const parsed = parseActorDto(actor);
  if (!parsed.ok) return undefined;
  const persona = resolveActorPersona(parsed.value);
  const prioritizedRoutes = persona
    ? [...routes].sort((left, right) => {
        const leftPersona = left.persona === persona.alias ? 0 : 1;
        const rightPersona = right.persona === persona.alias ? 0 : 1;
        return leftPersona - rightPersona;
      })
    : routes;
  return prioritizedRoutes.find((route) => checkRouteAccess(parsed.value, route).allowed)?.path;
}
// END_CONTRACT: resolveLandingPath

// START_CONTRACT: normalizePath
/** Normalize only the pathname; query strings and fragments are not route identity. */
export function normalizePath(path: string): string {
  if (typeof path !== "string" || path.length === 0 || path.length > 2_048) return "/";
  const pathOnly = path.split(/[?#]/u, 1)[0] ?? "/";
  if (!pathOnly.startsWith("/")) return `/${pathOnly}`;
  if (pathOnly.length > 1 && pathOnly.endsWith("/")) return pathOnly.slice(0, -1);
  return pathOnly;
}
// END_CONTRACT: normalizePath

// START_CONTRACT: findRoute
/** Resolve a known route without revealing its label to a denied actor. */
export function findRoute(path: string, routes: readonly AppRoute[] = APP_ROUTES): AppRoute | undefined {
  const normalized = normalizePath(path);
  return routes.find((route) => route.path === normalized);
}
// END_CONTRACT: findRoute
