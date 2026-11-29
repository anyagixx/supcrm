// START_CONTRACT: AdminWorkspace
/**
 * M-071 administration container. It gates the whole console on the shell `user:manage`
 * permission, exposes users / jobs / audit as a keyboard-navigable tab set and injects the
 * typed AdminApi plus TanStack Query client into every panel. A denied actor gets a neutral
 * refusal and no data request is issued.
 */
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { checkPermissionAccess, type ActorDto } from "@sup/web/shell";
import { Badge } from "@sup/web/shell";
import type { AdminApi } from "./api";
import {
  ADMIN_AUDIT_MARKERS,
  ADMIN_DENIED_TEXT,
  ADMIN_PERMISSION,
  ADMIN_TAB_LABELS,
  ADMIN_WORKSPACE_TABS,
  createAdminQueryClient,
  type AdminAuditEvent,
  type AdminWorkspaceTab,
} from "./model";
import { AuditPanel } from "./AuditPanel";
import { JobsPanel } from "./JobsPanel";
import { UsersPanel } from "./UsersPanel";
import { ADMIN_STYLES } from "./styles";

export interface AdminWorkspaceProps {
  readonly actor: ActorDto | null;
  readonly api: AdminApi;
  readonly queryClient?: QueryClient | undefined;
  readonly onAudit?: ((event: AdminAuditEvent) => void) | undefined;
  readonly title?: string | undefined;
  readonly initialTab?: AdminWorkspaceTab | undefined;
}

export function AdminWorkspace({
  actor,
  api,
  queryClient,
  onAudit,
  title = "Панель администратора",
  initialTab = "users",
}: AdminWorkspaceProps) {
  const [fallbackClient] = useState(() => createAdminQueryClient());
  const client = queryClient ?? fallbackClient;
  const [tab, setTab] = useState<AdminWorkspaceTab>(initialTab);
  const prefix = useId();
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const auditRef = useRef(onAudit);
  auditRef.current = onAudit;

  const access = useMemo(
    () => checkPermissionAccess(actor, ADMIN_PERMISSION, "admin"),
    [actor],
  );

  useEffect(() => {
    if (!access.allowed) return;
    auditRef.current?.({ marker: ADMIN_AUDIT_MARKERS.mountUsers, outcome: "mounted" });
  }, [access.allowed]);

  const selectTab = useCallback((next: AdminWorkspaceTab) => {
    setTab(next);
  }, []);

  function onTabKeyDown(event: React.KeyboardEvent<HTMLDivElement>): void {
    const index = ADMIN_WORKSPACE_TABS.indexOf(tab);
    let nextIndex: number | null = null;
    if (event.key === "ArrowRight") nextIndex = (index + 1) % ADMIN_WORKSPACE_TABS.length;
    else if (event.key === "ArrowLeft") nextIndex = (index - 1 + ADMIN_WORKSPACE_TABS.length) % ADMIN_WORKSPACE_TABS.length;
    else if (event.key === "Home") nextIndex = 0;
    else if (event.key === "End") nextIndex = ADMIN_WORKSPACE_TABS.length - 1;
    if (nextIndex === null) return;
    const next = ADMIN_WORKSPACE_TABS[nextIndex];
    if (next === undefined) return;
    event.preventDefault();
    setTab(next);
    tabRefs.current[nextIndex]?.focus();
  }

  if (!access.allowed) {
    const code =
      access.code === "APPSHELL_INVALID_INPUT"
        ? "ADMINWORKSPACE_INVALID_INPUT"
        : "ADMINWORKSPACE_POLICY_VIOLATION";
    return (
      <section
        className="sup-state sup-state--denied"
        role="alert"
        aria-labelledby={`${prefix}-denied`}
        data-admin-state="denied"
      >
        <Badge tone="neutral">403</Badge>
        <h1 id={`${prefix}-denied`} className="sup-title">
          Доступ к разделу ограничен
        </h1>
        <p className="sup-description">{ADMIN_DENIED_TEXT}</p>
        <code className="sup-state__code">{code}</code>
      </section>
    );
  }

  return (
    <div className="sup-page sup-admin">
      <style>{ADMIN_STYLES}</style>
      <header className="sup-admin__header">
        <p className="sup-admin__eyebrow">M-071 · Администрирование</p>
        <h1 className="sup-admin__title">{title}</h1>
        <p className="sup-admin__description">
          Пользователи, объяснение доступа, расписание заданий и журнал аудита. Все данные поступают через
          внедрённый административный клиент; пароли, токены и хеши не отображаются.
        </p>
      </header>

      <nav aria-label="Разделы администрирования">
        <div
          className="sup-admin__tablist"
          role="tablist"
          aria-label="Разделы администрирования"
          onKeyDown={onTabKeyDown}
        >
          {ADMIN_WORKSPACE_TABS.map((value, index) => (
            <button
              key={value}
              type="button"
              role="tab"
              id={`${prefix}-tab-${value}`}
              className="sup-admin__tab"
              aria-selected={tab === value}
              aria-controls={`${prefix}-panel-${value}`}
              tabIndex={tab === value ? 0 : -1}
              ref={(node) => {
                tabRefs.current[index] = node;
              }}
              onClick={() => selectTab(value)}
            >
              {ADMIN_TAB_LABELS[value]}
            </button>
          ))}
        </div>
      </nav>

      <QueryClientProvider client={client}>
        <div
          className="sup-admin__panel"
          role="tabpanel"
          id={`${prefix}-panel-${tab}`}
          aria-labelledby={`${prefix}-tab-${tab}`}
          tabIndex={0}
        >
          {tab === "users" ? (
            <UsersPanel api={api} queryClient={client} canManage={access.allowed} />
          ) : null}
          {tab === "jobs" ? (
            <JobsPanel api={api} queryClient={client} canManage={access.allowed} onAudit={onAudit} />
          ) : null}
          {tab === "audit" ? (
            <AuditPanel api={api} queryClient={client} canManage={access.allowed} />
          ) : null}
        </div>
      </QueryClientProvider>
    </div>
  );
}
// END_CONTRACT: AdminWorkspace
