// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Map shell route paths/audiences to mounted M-050/M-051/M-052/M-068/M-069/M-070/M-071 feature components for M-066.
// SCOPE: Route catalogue and mount adapters only; no business rules, no data fetching and no shell edits.
// DEPENDS: M-008 shell route catalogue/paths, feature public APIs and the M-066 guards.
// LINKS: docs/modules/M-066.xml; docs/verification/V-M-066.xml
// INVARIANTS: Every shell path mount reuses the shell permission/audience (M-069 deliberately gates reads on task:read
//             instead of task:comment); client mounts receive only the allowlisted props; every feature path is mounted.
// END_MODULE_CONTRACT

// START_MODULE_MAP
// shellLabel -> route-owned labels from the M-008 catalogue
// renderWorkbench -> M-050 WorkbenchViewModel for manager/developer/support/tasks paths
// renderEditor -> M-051 EntityEditorFactory for /editor/<entityType>/<entityId> deep links
// renderClientPortal -> M-052 ClientPortal behind assertClientSurfaceProps
// renderProjects -> M-068 ProjectsWorkspace with the project/RFC adapter
// renderServiceDesk -> M-069 ServiceDeskWorkspace with the problem adapter
// renderFinance -> M-070 FinanceWorkspace with the overview/billing/payroll entry section
// renderAdmin -> M-071 AdminWorkspace with the users/audit entry tab
// buildRuntimeRoutes -> ordered runtime route catalogue (specific routes first, catch-all last)
// END_MODULE_MAP

// START_CHANGE_SUMMARY
// - Map the three workbench paths plus /tasks to the real M-050 workbench.
// - Map /editor/<type>/<id> to the real M-051 factory with a per-entity permission, and deny unknown entity types.
// - Map the client workspace/portal paths to the real M-052 portal with a prop-level redaction assertion.
// - Replace every "not yet available" placeholder with the real feature mounts: M-068 /projects, M-069 /service-desk,
//   M-070 /workspace/finance + /finance/billing + /finance/payroll (initialSection) and M-071 /workspace/admin +
//   /admin/users + /admin/audit (initialTab). Permissions stay the shell gates (billing = rate:read, payroll/finance
//   workspace = payroll:read, admin = user:manage); M-069 reads on task:read so read-only staff need no comment grant.
// END_CHANGE_SUMMARY

import type { ReactNode } from "react";
import {
  APP_ROUTES,
  findRoute,
  resolveLandingPath,
  type IdentityPermission,
} from "../shell/index";
import { AdminWorkspace } from "../features/admin/index";
import { ClientPortal } from "../features/client-portal/index";
import { WorkbenchViewModel, type WorkbenchRole } from "../features/dashboard/index";
import { EntityEditorFactory, type EditorEntityType } from "../features/editors/index";
import { FinanceWorkspace } from "../features/finance/index";
import { ProjectsWorkspace } from "../features/projects/index";
import { ServiceDeskWorkspace } from "../features/support-desk/index";
import { assertClientSurfaceProps, matchRuntimePath } from "./guards";
import type { RuntimePathMatch, RuntimeRoute, RuntimeRouteContext } from "./model";

const EDITOR_ENTITY_PERMISSIONS: Readonly<Record<EditorEntityType, IdentityPermission>> = Object.freeze({
  task: "task:read",
  rfc: "project:read",
  project: "project:read",
  luvr: "rate:read",
  workforce: "user:manage",
});

function shellLabel(path: string, fallback: string): string {
  return findRoute(path, APP_ROUTES)?.title ?? fallback;
}

function renderWorkbench(path: string, fallbackTitle: string) {
  return (_match: RuntimePathMatch, context: RuntimeRouteContext): ReactNode => (
    <WorkbenchViewModel
      actor={context.actor}
      employeeId={context.employeeId ?? null}
      api={context.adapters.workbench}
      queryClient={context.queryClient}
      title={shellLabel(path, fallbackTitle)}
    />
  );
}

function renderEditor(entityType: EditorEntityType) {
  return (match: RuntimePathMatch, context: RuntimeRouteContext): ReactNode => {
    const entityId = match.params.entityId ?? "";
    const backPath = resolveLandingPath(context.actor, APP_ROUTES) ?? "/";
    return (
      <EntityEditorFactory
        api={context.adapters.entity}
        entityType={entityType}
        entityId={entityId}
        mode="internal"
        onClose={() => context.onNavigate(backPath)}
      />
    );
  };
}

function renderClientPortal() {
  return (_match: RuntimePathMatch, context: RuntimeRouteContext): ReactNode => {
    // Defence in depth: the runtime asserts the exact client surface it is about to mount.
    const props = {
      actor: context.actor,
      ...(context.clientEmployeeId === undefined ? {} : { clientEmployeeId: context.clientEmployeeId }),
      ...(context.employerIds === undefined ? {} : { employerIds: context.employerIds }),
      api: context.adapters.clientPortal,
      queryClient: context.queryClient,
    };
    assertClientSurfaceProps(props);
    return <ClientPortal {...props} />;
  };
}

function renderProjects(path: string, fallbackTitle: string) {
  return (_match: RuntimePathMatch, context: RuntimeRouteContext): ReactNode => (
    <ProjectsWorkspace
      actor={context.actor}
      api={context.adapters.projects}
      queryClient={context.queryClient}
      title={shellLabel(path, fallbackTitle)}
    />
  );
}

function renderServiceDesk(path: string, fallbackTitle: string) {
  return (_match: RuntimePathMatch, context: RuntimeRouteContext): ReactNode => (
    <ServiceDeskWorkspace
      actor={context.actor}
      api={context.adapters.serviceDesk}
      queryClient={context.queryClient}
      title={shellLabel(path, fallbackTitle)}
    />
  );
}

function renderFinance(path: string, fallbackTitle: string, initialSection: "overview" | "billing" | "payroll") {
  return (_match: RuntimePathMatch, context: RuntimeRouteContext): ReactNode => (
    <FinanceWorkspace
      actor={context.actor}
      api={context.adapters.finance}
      queryClient={context.queryClient}
      title={shellLabel(path, fallbackTitle)}
      initialSection={initialSection}
    />
  );
}

function renderAdmin(path: string, fallbackTitle: string, initialTab: "users" | "jobs" | "audit") {
  return (_match: RuntimePathMatch, context: RuntimeRouteContext): ReactNode => (
    <AdminWorkspace
      actor={context.actor}
      api={context.adapters.admin}
      queryClient={context.queryClient}
      title={shellLabel(path, fallbackTitle)}
      initialTab={initialTab}
    />
  );
}

function defineRoute(
  input: Omit<RuntimeRoute, "match">,
): RuntimeRoute {
  return {
    ...input,
    match: (path: string) => matchRuntimePath(input.path, path),
  };
}

const workbenchRoleTitle: Readonly<Record<WorkbenchRole, string>> = Object.freeze({
  manager: "Рабочее место руководителя",
  developer: "Рабочее место разработчика",
  "first-line": "Первая линия поддержки",
  client: "Кабинет клиента",
});

// START_CONTRACT: buildRuntimeRoutes
// INPUTS: None; the catalogue is derived from the M-008 route paths and fixed feature interfaces.
// OUTPUTS: Ordered runtime routes; specific editor routes precede the deny-by-default editor catch-all.
// ERRORS: No throws; unknown paths are simply unmatched and resolved as 404 by the guard.
// END_CONTRACT: buildRuntimeRoutes
export function buildRuntimeRoutes(): readonly RuntimeRoute[] {
  const routes: RuntimeRoute[] = [
    defineRoute({
      id: "manager-workbench",
      path: "/workspace/manager",
      kind: "workbench",
      module: "M-050",
      audience: "employee",
      permission: "project:read",
      render: renderWorkbench("/workspace/manager", workbenchRoleTitle.manager),
    }),
    defineRoute({
      id: "developer-workbench",
      path: "/workspace/developer",
      kind: "workbench",
      module: "M-050",
      audience: "employee",
      permission: "task:read",
      render: renderWorkbench("/workspace/developer", workbenchRoleTitle.developer),
    }),
    defineRoute({
      id: "support-workbench",
      path: "/workspace/support",
      kind: "workbench",
      module: "M-050",
      audience: "employee",
      permission: "task:comment",
      render: renderWorkbench("/workspace/support", workbenchRoleTitle["first-line"]),
    }),
    defineRoute({
      id: "tasks-workbench",
      path: "/tasks",
      kind: "workbench",
      module: "M-050",
      audience: "employee",
      permission: "task:read",
      render: renderWorkbench("/tasks", "Задачи"),
    }),
    defineRoute({
      id: "client-workspace",
      path: "/workspace/client",
      kind: "client-portal",
      module: "M-052",
      audience: "client",
      permission: "project:read",
      render: renderClientPortal(),
    }),
    defineRoute({
      id: "client-requests",
      path: "/client/requests",
      kind: "client-portal",
      module: "M-052",
      audience: "client",
      permission: "task:read",
      render: renderClientPortal(),
    }),
    defineRoute({
      id: "client-portal",
      path: "/client",
      kind: "client-portal",
      module: "M-052",
      audience: "client",
      permission: "project:read",
      render: renderClientPortal(),
    }),
  ];

  for (const entityType of Object.keys(EDITOR_ENTITY_PERMISSIONS) as EditorEntityType[]) {
    const permission = EDITOR_ENTITY_PERMISSIONS[entityType];
    routes.push(
      defineRoute({
        id: `editor-${entityType}`,
        path: `/editor/${entityType}/:entityId`,
        kind: "editor",
        module: "M-051",
        audience: "employee",
        permission,
        render: renderEditor(entityType),
      }),
    );
  }

  routes.push(
    defineRoute({
      id: "editor-unknown",
      path: "/editor/:entityType/:entityId",
      kind: "editor",
      module: "M-051",
      audience: "employee",
      permission: "task:read",
      resolvePermission: () => null,
      render: () => null,
    }),
  );

  routes.push(
    defineRoute({
      id: "finance-workspace",
      path: "/workspace/finance",
      kind: "finance",
      module: "M-070",
      audience: "finance",
      permission: "payroll:read",
      render: renderFinance("/workspace/finance", "Рабочее место финансов", "overview"),
    }),
    defineRoute({
      id: "finance-billing",
      path: "/finance/billing",
      kind: "finance",
      module: "M-070",
      audience: "finance",
      permission: "rate:read",
      render: renderFinance("/finance/billing", "Биллинг", "billing"),
    }),
    defineRoute({
      id: "finance-payroll",
      path: "/finance/payroll",
      kind: "finance",
      module: "M-070",
      audience: "finance",
      permission: "payroll:read",
      render: renderFinance("/finance/payroll", "Зарплаты", "payroll"),
    }),
    defineRoute({
      id: "admin-workspace",
      path: "/workspace/admin",
      kind: "admin",
      module: "M-071",
      audience: "admin",
      permission: "user:manage",
      render: renderAdmin("/workspace/admin", "Панель администратора", "users"),
    }),
    defineRoute({
      id: "admin-users",
      path: "/admin/users",
      kind: "admin",
      module: "M-071",
      audience: "admin",
      permission: "user:manage",
      render: renderAdmin("/admin/users", "Пользователи и доступ", "users"),
    }),
    defineRoute({
      id: "admin-audit",
      path: "/admin/audit",
      kind: "admin",
      module: "M-071",
      audience: "admin",
      permission: "user:manage",
      render: renderAdmin("/admin/audit", "Аудит", "audit"),
    }),
    defineRoute({
      id: "projects",
      path: "/projects",
      kind: "projects",
      module: "M-068",
      audience: "employee",
      permission: "project:read",
      render: renderProjects("/projects", "Проекты"),
    }),
    defineRoute({
      id: "service-desk",
      path: "/service-desk",
      kind: "service-desk",
      module: "M-069",
      audience: "employee",
      // Reads need task:read only; write actions stay gated on task:update inside M-069.
      permission: "task:read",
      render: renderServiceDesk("/service-desk", "Сервис-деск"),
    }),
  );

  return Object.freeze(routes);
}
