// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Provide the responsive Russian-language application shell, modern design system and permission-aware navigation for M-008.
// SCOPE: Browser-safe M-003 DTO validation, canonical-role persona presentation, explicit-permission route gates, accessible shell primitives and jsdom coverage.
// DEPENDS: M-007 (secret-free actor/current-session DTO boundary); React and TypeScript web runtime. M-003 constants are mirrored without server imports.
// LINKS: docs/modules/M-008.xml; docs/verification/V-M-008.xml; apps/web/src/shell/index.test.ts.
// INVARIANTS: Navigation and content share one permission gate; actor kind remains the client/employee boundary; aliases never grant access; no server code, credentials or tokens enter browser state or storage.
// END_MODULE_CONTRACT

// START_MODULE_MAP
// AppShell -> AppShell.tsx::AppShell [BLOCK_RESPONSIVE_NAVIGATION]
// PermissionGate -> AppRoutes.tsx::PermissionGate [BLOCK_CHECK_ROUTE]
// AppRoutes -> AppRoutes.tsx::AppRoutes [BLOCK_RENDER_SHELL]
// DesignSystem -> design-system.tsx::DesignSystem
// NotificationCenter -> design-system.tsx::NotificationCenter
// DTO/route policy -> model.ts::{ActorDto,AuthAdapter,IDENTITY_PERMISSIONS,IDENTITY_ROLES,APP_ROUTES,checkRouteAccess,resolveActorPersona,resolveLandingPath}
// Visual tokens -> styles.ts::SHELL_STYLES
// Verification -> index.test.ts; jsdom.d.ts (test-only module declaration)
// END_MODULE_MAP

// START_CHANGE_SUMMARY
// Added a controlled React/TypeScript shell with Russian semantic landmarks, skip link, keyboard focus treatment and responsive navigation.
// Added browser-safe actor/session view models and an injected auth-adapter seam; issued-session token DTOs are deliberately excluded.
// Aligned DTO validation and every route with the exact 13 M-003 permissions and 12 canonical roles; client/employee isolation remains explicit.
// Derived manager/developer/support/client/finance/administrator personas from canonical roles plus effective permissions for presentation and landing priority only.
// Added permission-aware persona labels, accessible 403/404 states and fail-closed handling of unknown permissions and actor-kind/role mismatches.
// Added reusable cards, badges, buttons, notification-centre placeholder and token-driven modern styling with narrow-width wrapping.
// Added Bun/jsdom/Testing Library scenarios for canonical roles/personas, exact permissions, denied routes, keyboard use, mobile semantics, audit markers, storage safety and no server imports.
// Required user:manage for audit, explicit root no-access/401 states, realistic support personas and route-owned alias headings.
// Anchored mobile notifications to their container, made Escape work from inside disclosures and emitted shell markers on route changes.
// Broadened the browser import guard for @sup/runtime plus dynamic/side-effect server imports while retaining test-only node:fs/jsdom.
// Documentation, indexes, manifests, main.tsx and non-shell modules were not modified.
// END_CHANGE_SUMMARY

// START_BLOCK_PUBLIC_API
export { AppShell, type AppShellProps } from "./AppShell";
export { AppRoutes, PermissionGate, type AppRoutesProps, type PermissionGateProps } from "./AppRoutes";
export { Badge, Button, Card, DesignSystem, NotificationCenter } from "./design-system";
export type { BadgeProps, ButtonProps, CardProps, DesignSystemProps, NotificationCenterProps } from "./design-system";
export { SHELL_STYLES } from "./styles";
export {
  APP_ROUTES,
  CLIENT_IDENTITY_ROLES,
  IDENTITY_PERMISSIONS,
  IDENTITY_ROLES,
  INTERNAL_IDENTITY_ROLES,
  PERSONA_ALIASES,
  PERSONA_ALIAS_LABELS,
  PERSONA_DEFINITIONS,
  checkPermissionAccess,
  checkRouteAccess,
  findRoute,
  getPermittedNavigation,
  hasPermission,
  normalizePath,
  parseActorDto,
  resolveActorPersona,
  resolveLandingPath,
} from "./model";
export type {
  ActorDto,
  ActorDtoParseResult,
  ActorKind,
  ActorPersona,
  AppRoute,
  AuthAdapter,
  ClientIdentityRole,
  CurrentSessionDto,
  IdentityPermission,
  IdentityRole,
  InternalIdentityRole,
  PermissionCheckResult,
  PersonaAlias,
  PersonaDefinition,
  ProjectAssignmentDto,
  ProjectScope,
  RouteAccess,
  RouteAudience,
  ShellAuditEvent,
  ShellAuditOutcome,
} from "./model";

import { AppRoutes as DefaultAppRoutes } from "./AppRoutes";
export default DefaultAppRoutes;
// END_BLOCK_PUBLIC_API
