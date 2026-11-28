// START_CONTRACT: ClientPortalViewModel
/**
 * Container for the injected M-052 API. It resolves the client scope (or a typed refusal), owns the
 * deep-link route, renders the workspace navigation and delegates the four entity workspaces and the
 * task journal to their own components. Audit events carry fixed markers and outcomes only.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Badge } from "@sup/web/shell";
import type { ActorDto } from "@sup/web/shell";
import type { ClientPortalApi } from "./api";
import {
  CLIENT_PORTAL_AUDIT_MARKERS,
  CLIENT_PORTAL_WORKSPACES,
  CLIENT_SCOPE_FAILURE_TEXT,
  DEFAULT_CLIENT_PORTAL_ROUTE,
  clientPortalHash,
  clientWorkspaceLabel,
  parseClientPortalRoute,
  resolveClientPortalScope,
  sameClientPortalRoute,
  type ClientPortalAuditEvent,
  type ClientPortalRoute,
  type ClientPortalScope,
  type ClientPortalWorkspace,
} from "./model";
import { LuvrWorkspace, ProblemsWorkspace, ProjectsWorkspace, RfcsWorkspace } from "./EntityWorkspaces";
import { TasksWorkspace } from "./TasksWorkspace";
import { PortalBreadcrumbs } from "./ui";
import { CLIENT_PORTAL_STYLES } from "./styles";

export interface ClientPortalProps {
  readonly actor: ActorDto | null;
  /** Server-issued СотрудникиКлиента crosswalk for the signed-in client user. */
  readonly clientEmployeeId?: string | null | undefined;
  /** Optional server-issued employer claim set; more than one permitted employer is refused. */
  readonly employerIds?: readonly string[] | null | undefined;
  readonly api: ClientPortalApi;
  readonly queryClient?: QueryClient | undefined;
  readonly onAudit?: ((event: ClientPortalAuditEvent) => void) | undefined;
  /** Deterministic starting route for embedding/tests; the hash remains the deep-link source afterwards. */
  readonly initialRoute?: ClientPortalRoute | undefined;
}

const WORKSPACE_DESCRIPTIONS: Readonly<Record<ClientPortalWorkspace, string>> = Object.freeze({
  projects: "Проекты вашей организации и связанные с ними RFC.",
  rfcs: "RFC вашей организации и задачи в их составе.",
  problems: "Проблемы, зарегистрированные по вашей организации.",
  luvr: "Листы учёта рабочего времени с доступными вам статусами и суммами.",
  tasks: "Журнал ваших задач в пяти канонических колонках.",
});

function readHashRoute(): ClientPortalRoute {
  if (typeof window === "undefined") return DEFAULT_CLIENT_PORTAL_ROUTE;
  return parseClientPortalRoute(window.location.hash);
}

// START_CONTRACT: ClientPortal
export function ClientPortal({
  actor,
  clientEmployeeId,
  employerIds,
  api,
  queryClient,
  onAudit,
  initialRoute,
}: ClientPortalProps) {
  const [fallbackClient] = useState(
    () => new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 0, refetchOnWindowFocus: false } } }),
  );
  const client = queryClient ?? fallbackClient;
  const resolution = useMemo(
    () => resolveClientPortalScope({ actor, clientEmployeeId, employerIds }),
    [actor, clientEmployeeId, employerIds],
  );
  const auditRef = useRef(onAudit);
  auditRef.current = onAudit;

  useEffect(() => {
    auditRef.current?.({
      marker: CLIENT_PORTAL_AUDIT_MARKERS.scope,
      outcome: resolution.ok ? "resolved" : "refused",
    });
  }, [resolution]);

  return (
    <div className="sup-page sup-client-portal">
      <style>{CLIENT_PORTAL_STYLES}</style>
      {resolution.ok ? (
        <QueryClientProvider client={client}>
          <ClientPortalRoutes scope={resolution.scope} api={api} initialRoute={initialRoute} onAudit={onAudit} />
        </QueryClientProvider>
      ) : (
        <section className="sup-state sup-state--denied" role="alert" aria-label="Кабинет клиента недоступен">
          <Badge tone="neutral">403</Badge>
          <h1 className="sup-title">Кабинет клиента недоступен</h1>
          <p className="sup-description">{CLIENT_SCOPE_FAILURE_TEXT[resolution.reason]}</p>
          <code className="sup-state__code">{resolution.code}</code>
        </section>
      )}
    </div>
  );
}
// END_CONTRACT: ClientPortal

interface ClientPortalRoutesProps {
  readonly scope: ClientPortalScope;
  readonly api: ClientPortalApi;
  readonly initialRoute: ClientPortalRoute | undefined;
  readonly onAudit: ((event: ClientPortalAuditEvent) => void) | undefined;
}

// START_CONTRACT: ClientPortalRoutes
/** Hash-driven route state shared by navigation, breadcrumbs and master-detail panels. */
export function ClientPortalRoutes({ scope, api, initialRoute, onAudit }: ClientPortalRoutesProps) {
  const [route, setRoute] = useState<ClientPortalRoute>(() => initialRoute ?? readHashRoute());
  const mainRef = useRef<HTMLElement>(null);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onHashChange = () => {
      const next = readHashRoute();
      setRoute((current) => (sameClientPortalRoute(current, next) ? current : next));
    };
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);

  const navigate = useCallback((next: ClientPortalRoute) => {
    setRoute((current) => (sameClientPortalRoute(current, next) ? current : next));
    if (typeof window !== "undefined") {
      const hash = clientPortalHash(next);
      if (window.location.hash !== hash) window.location.hash = hash;
    }
  }, []);

  const workspaceProps = { api, scope, route, onNavigate: navigate, onAudit };

  return (
    <>
      <header className="sup-client-header">
        <p className="sup-eyebrow">M-052 · Кабинет клиента</p>
        <h1 className="sup-title">Кабинет клиента</h1>
        <p className="sup-description">
          Ваши проекты, RFC, проблемы, ЛУВРы и задачи. Область ограничена организацией вашей учётной записи.
        </p>
      </header>

      <nav className="sup-client-nav" aria-label="Разделы кабинета клиента">
        <ul>
          {CLIENT_PORTAL_WORKSPACES.map((workspace) => (
            <li key={workspace.id}>
              <a
                href={clientPortalHash({ workspace: workspace.id, entityId: null, creating: false })}
                aria-current={route.workspace === workspace.id ? "page" : undefined}
                onClick={(event) => {
                  event.preventDefault();
                  navigate({ workspace: workspace.id, entityId: null, creating: false });
                }}
              >
                {workspace.label}
              </a>
            </li>
          ))}
        </ul>
      </nav>

      <PortalBreadcrumbs
        workspace={route.workspace}
        workspaceLabel={clientWorkspaceLabel(route.workspace)}
        detail={route.entityId !== null || route.creating}
        onNavigate={navigate}
      />

      <p className="sup-client-workspace-description" role="note">
        {WORKSPACE_DESCRIPTIONS[route.workspace]}
      </p>

      <main id="client-portal-main" ref={mainRef} tabIndex={-1} aria-label="Рабочая область кабинета клиента">
        {route.workspace === "projects" ? <ProjectsWorkspace {...workspaceProps} /> : null}
        {route.workspace === "rfcs" ? <RfcsWorkspace {...workspaceProps} /> : null}
        {route.workspace === "problems" ? <ProblemsWorkspace {...workspaceProps} /> : null}
        {route.workspace === "luvr" ? <LuvrWorkspace {...workspaceProps} /> : null}
        {route.workspace === "tasks" ? <TasksWorkspace {...workspaceProps} /> : null}
      </main>
    </>
  );
}
// END_CONTRACT: ClientPortalRoutes
