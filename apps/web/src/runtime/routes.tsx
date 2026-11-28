// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Map shell route paths/audiences to mounted M-050/M-051/M-052 feature components for M-066.
// SCOPE: Route catalogue and mount adapters only; no business rules, no data fetching and no shell edits.
// DEPENDS: M-008 shell route catalogue/paths, feature public APIs and the M-066 guards.
// LINKS: docs/modules/M-066.xml; docs/verification/V-M-066.xml
// INVARIANTS: Every shell path mount reuses the shell permission/audience; client mounts receive only the allowlisted
//             props; reporting/finance/admin areas without a feature render the explicit unavailable placeholder.
// END_MODULE_CONTRACT

// START_MODULE_MAP
// shellLabel/shellDescription -> route-owned labels from the M-008 catalogue
// renderWorkbench -> M-050 WorkbenchViewModel for manager/developer/support/tasks paths
// renderEditor -> M-051 EntityEditorFactory for /editor/<entityType>/<entityId> deep links
// renderClientPortal -> M-052 ClientPortal behind assertClientSurfaceProps
// renderUnavailable -> explicit no-feature placeholder for reporting/finance/admin/projects/service desk
// buildRuntimeRoutes -> ordered runtime route catalogue (specific routes first, catch-all last)
// END_MODULE_MAP

// START_CHANGE_SUMMARY
// - Map the three workbench paths plus /tasks to the real M-050 workbench.
// - Map /editor/<type>/<id> to the real M-051 factory with a per-entity permission, and deny unknown entity types.
// - Map the client workspace/portal paths to the real M-052 portal with a prop-level redaction assertion.
// - Map finance/reporting/admin/project/service-desk paths to a typed "not yet available" surface; no data is faked.
// END_CHANGE_SUMMARY

import type { ReactNode } from "react";
import {
  APP_ROUTES,
  findRoute,
  resolveLandingPath,
  type IdentityPermission,
} from "../shell/index";
import { ClientPortal } from "../features/client-portal/index";
import { WorkbenchViewModel, type WorkbenchRole } from "../features/dashboard/index";
import { EntityEditorFactory, type EditorEntityType } from "../features/editors/index";
import { assertClientSurfaceProps, matchRuntimePath } from "./guards";
import type { RuntimePathMatch, RuntimeRoute, RuntimeRouteContext } from "./model";
import { RuntimeUnavailableFeature } from "./surfaces";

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

function shellDescription(path: string, fallback: string): string {
  return findRoute(path, APP_ROUTES)?.description ?? fallback;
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

function renderUnavailable(module: string, title: string, description: string) {
  return (): ReactNode => (
    <RuntimeUnavailableFeature module={module} title={title} description={description} />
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
      kind: "unavailable",
      module: "M-053",
      audience: "finance",
      permission: "payroll:read",
      render: renderUnavailable(
        "M-053",
        shellLabel("/workspace/finance", "Рабочее место финансов"),
        shellDescription("/workspace/finance", "Billing-сводки и финансовый контроль."),
      ),
    }),
    defineRoute({
      id: "finance-billing",
      path: "/finance/billing",
      kind: "unavailable",
      module: "M-053",
      audience: "finance",
      permission: "rate:read",
      render: renderUnavailable(
        "M-053",
        shellLabel("/finance/billing", "Биллинг"),
        shellDescription("/finance/billing", "Финансовый раздел подключается отдельным модулем."),
      ),
    }),
    defineRoute({
      id: "finance-payroll",
      path: "/finance/payroll",
      kind: "unavailable",
      module: "M-032",
      audience: "finance",
      permission: "payroll:read",
      render: renderUnavailable(
        "M-032",
        shellLabel("/finance/payroll", "Зарплаты"),
        shellDescription("/finance/payroll", "Payroll-раздел подключается отдельным модулем."),
      ),
    }),
    defineRoute({
      id: "admin-workspace",
      path: "/workspace/admin",
      kind: "unavailable",
      module: "M-054",
      audience: "admin",
      permission: "user:manage",
      render: renderUnavailable(
        "M-054",
        shellLabel("/workspace/admin", "Панель администратора"),
        shellDescription("/workspace/admin", "Управление доступом и операционное состояние."),
      ),
    }),
    defineRoute({
      id: "admin-users",
      path: "/admin/users",
      kind: "unavailable",
      module: "M-054",
      audience: "admin",
      permission: "user:manage",
      render: renderUnavailable(
        "M-054",
        shellLabel("/admin/users", "Пользователи и доступ"),
        shellDescription("/admin/users", "Административный раздел подключается отдельным модулем."),
      ),
    }),
    defineRoute({
      id: "admin-audit",
      path: "/admin/audit",
      kind: "unavailable",
      module: "M-054",
      audience: "admin",
      permission: "user:manage",
      render: renderUnavailable(
        "M-054",
        shellLabel("/admin/audit", "Аудит"),
        shellDescription("/admin/audit", "Раздел аудита подключается отдельным модулем."),
      ),
    }),
    defineRoute({
      id: "projects",
      path: "/projects",
      kind: "unavailable",
      module: "M-020",
      audience: "employee",
      permission: "project:read",
      render: renderUnavailable(
        "M-020",
        shellLabel("/projects", "Проекты"),
        shellDescription("/projects", "Раздел проектов подключается отдельным модулем."),
      ),
    }),
    defineRoute({
      id: "service-desk",
      path: "/service-desk",
      kind: "unavailable",
      module: "M-022",
      audience: "employee",
      permission: "task:comment",
      render: renderUnavailable(
        "M-022",
        shellLabel("/service-desk", "Сервис-деск"),
        shellDescription("/service-desk", "Раздел обращений подключается отдельным модулем."),
      ),
    }),
  );

  return Object.freeze(routes);
}
