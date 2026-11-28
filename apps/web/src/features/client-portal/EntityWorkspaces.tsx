// START_CONTRACT: Client entity workspaces
/**
 * Master-detail workspaces for Projects, RFCs, Problems and LUVr documents. Each list and detail
 * is loaded through the injected ClientPortalApi; server payloads are re-projected to the approved
 * client field surface and every row from another employer is dropped before rendering.
 */
import { useQuery, type UseQueryResult } from "@tanstack/react-query";
import type { ClientPortalApi } from "./api";
import { ClientCommentView } from "./ClientCommentView";
import {
  CLIENT_LUVR_COLUMNS,
  CLIENT_PROBLEM_COLUMNS,
  CLIENT_PROJECT_COLUMNS,
  CLIENT_RFC_COLUMNS,
  CLIENT_TASK_COLUMNS,
  projectClientLuvr,
  projectClientProblem,
  projectClientProject,
  projectClientProjectDetail,
  projectClientRfc,
  projectClientRfcDetail,
  projectClientTaskRow,
  projectVisibleRows,
  formatAmount,
  formatDate,
  formatMinutes,
  type ClientComment,
  type ClientLuvrRow,
  type ClientPortalAuditEvent,
  type ClientPortalRoute,
  type ClientPortalScope,
  type ClientTaskRow,
} from "./model";
import { ClientDetail, ClientTable, DetailFields, MasterTable, PortalStateMessage, useDetailFocus } from "./ui";

export interface ClientWorkspaceProps {
  readonly api: ClientPortalApi;
  readonly scope: ClientPortalScope;
  readonly route: ClientPortalRoute;
  readonly onNavigate: (route: ClientPortalRoute) => void;
  readonly onAudit?: ((event: ClientPortalAuditEvent) => void) | undefined;
}

interface EntityComments {
  readonly comments: readonly ClientComment[] | null;
  readonly isLoading: boolean;
  readonly isError: boolean;
  readonly refetch: () => void;
}

function useEntityComments(
  api: ClientPortalApi,
  scope: ClientPortalScope,
  subjectType: "project" | "rfc" | "problem",
  subjectId: string,
  enabled: boolean,
): EntityComments {
  const query = useQuery({
    queryKey: ["client-portal", scope.employerId, scope.clientEmployeeId, "comments", subjectType, subjectId],
    queryFn: () => api.listComments({ scope, subjectType, id: subjectId }),
    enabled,
  });
  return {
    comments: query.data ?? null,
    isLoading: query.isPending,
    isError: query.isError,
    refetch: () => {
      void query.refetch();
    },
  };
}

function scopeKey(scope: ClientPortalScope): readonly [string, string] {
  return [scope.employerId, scope.clientEmployeeId] as const;
}

// ---------------------------------------------------------------------------
// Projects (master list + detail with RFCs)
// ---------------------------------------------------------------------------

export function ProjectsWorkspace({ api, scope, route, onNavigate, onAudit }: ClientWorkspaceProps) {
  const entityId = route.entityId;
  const { detailRef, masterRef } = useDetailFocus(entityId);
  const key = scopeKey(scope);

  const listQuery = useQuery({
    queryKey: ["client-portal", ...key, "projects"],
    queryFn: () => api.listProjects({ scope }),
  });
  const rows = projectVisibleRows(scope, listQuery.data, projectClientProject);

  const detailQuery = useQuery({
    queryKey: ["client-portal", ...key, "projects", entityId],
    queryFn: () => api.loadProject({ scope, id: entityId ?? "" }),
    enabled: entityId !== null,
  });
  const comments = useEntityComments(api, scope, "project", entityId ?? "", entityId !== null);

  if (entityId === null) {
    return (
      <MasterTable
        title="Проекты"
        caption="Проекты клиента"
        columns={CLIENT_PROJECT_COLUMNS}
        rows={rows}
        rowRoute={(row) => ({ workspace: "projects", entityId: row.id, creating: false })}
        onNavigate={onNavigate}
        emptyMessage="Проектов пока нет."
        isLoading={listQuery.isPending}
        error={listQuery.isError ? "Не удалось загрузить проекты." : null}
        onRetry={() => {
          void listQuery.refetch();
        }}
        headingRef={masterRef}
      />
    );
  }

  return (
    <ClientDetail
      heading="Карточка проекта"
      workspace="projects"
      entityId={entityId}
      isBusy={detailQuery.isPending}
      onNavigate={onNavigate}
      detailRef={detailRef}
    >
      <ProjectDetail
        query={detailQuery}
        scope={scope}
        comments={comments}
        onNavigate={onNavigate}
        onAudit={onAudit}
      />
    </ClientDetail>
  );
}

interface ProjectDetailProps {
  readonly query: UseQueryResult<Awaited<ReturnType<ClientPortalApi["loadProject"]>>, Error>;
  readonly scope: ClientPortalScope;
  readonly comments: EntityComments;
  readonly onNavigate: (route: ClientPortalRoute) => void;
  readonly onAudit?: ((event: ClientPortalAuditEvent) => void) | undefined;
}

function ProjectDetail({ query, scope, comments, onNavigate, onAudit }: ProjectDetailProps) {
  if (query.isPending) return <PortalStateMessage kind="loading" message="Загрузка проекта…" />;
  if (query.isError) {
    return (
      <PortalStateMessage
        kind="error"
        message="Не удалось загрузить проект."
        onRetry={() => {
          void query.refetch();
        }}
      />
    );
  }
  if (!query.data || query.data.kind !== "ok") {
    return query.data?.kind === "forbidden"
      ? <PortalStateMessage kind="forbidden" message="Запись недоступна или не существует." code="CLIENTPORTAL_POLICY_VIOLATION" />
      : <PortalStateMessage kind="not-found" message="Запись недоступна или не существует." />;
  }
  const project = projectClientProjectDetail(query.data.entity.project);
  if (!project) return <PortalStateMessage kind="not-found" message="Запись недоступна или не существует." />;
  if (project.employerId !== scope.employerId) {
    return <PortalStateMessage kind="forbidden" message="Запись недоступна или не существует." code="CLIENTPORTAL_POLICY_VIOLATION" />;
  }
  const rfcs = projectVisibleRows(scope, query.data.entity.rfcs, projectClientRfc);

  return (
    <>
      <DetailFields
        fields={[
          { id: "number", label: "Номер", value: project.number },
          { id: "date", label: "Дата", value: formatDate(project.date) },
          { id: "status", label: "Статус", value: project.statusLabel },
          { id: "name", label: "Наименование", value: project.name },
          { id: "responsible", label: "Ответственный", value: project.responsibleName },
          { id: "initiator", label: "Инициатор", value: project.initiatorName },
          { id: "author", label: "Автор", value: project.authorName },
          { id: "actualTime", label: "Отработано минут", value: formatMinutes(project.actualMinutes) },
          { id: "description", label: "Описание", value: project.description, wide: true },
        ]}
      />
      <section className="sup-client-subsection" aria-labelledby="client-project-rfcs">
        <h3 id="client-project-rfcs" className="sup-client-subtitle">RFC по проекту</h3>
        <ClientTable
          caption="RFC по проекту"
          columns={CLIENT_RFC_COLUMNS}
          rows={rfcs}
          rowRoute={(row) => ({ workspace: "rfcs", entityId: row.id, creating: false })}
          onNavigate={onNavigate}
          emptyMessage="RFC по проекту не найдены."
        />
      </section>
      <ClientCommentView
        comments={comments.comments}
        scope={scope}
        isLoading={comments.isLoading}
        isError={comments.isError}
        onRetry={comments.refetch}
        onAudit={onAudit}
      />
    </>
  );
}

// ---------------------------------------------------------------------------
// RFCs (master list + detail with tasks)
// ---------------------------------------------------------------------------

export function RfcsWorkspace({ api, scope, route, onNavigate, onAudit }: ClientWorkspaceProps) {
  const entityId = route.entityId;
  const { detailRef, masterRef } = useDetailFocus(entityId);
  const key = scopeKey(scope);

  const listQuery = useQuery({
    queryKey: ["client-portal", ...key, "rfcs"],
    queryFn: () => api.listRfcs({ scope }),
  });
  const rows = projectVisibleRows(scope, listQuery.data, projectClientRfc);

  const detailQuery = useQuery({
    queryKey: ["client-portal", ...key, "rfcs", entityId],
    queryFn: () => api.loadRfc({ scope, id: entityId ?? "" }),
    enabled: entityId !== null,
  });
  const comments = useEntityComments(api, scope, "rfc", entityId ?? "", entityId !== null);

  if (entityId === null) {
    return (
      <MasterTable
        title="RFC"
        caption="RFC клиента"
        columns={CLIENT_RFC_COLUMNS}
        rows={rows}
        rowRoute={(row) => ({ workspace: "rfcs", entityId: row.id, creating: false })}
        onNavigate={onNavigate}
        emptyMessage="RFC пока нет."
        isLoading={listQuery.isPending}
        error={listQuery.isError ? "Не удалось загрузить RFC." : null}
        onRetry={() => {
          void listQuery.refetch();
        }}
        headingRef={masterRef}
      />
    );
  }

  return (
    <ClientDetail
      heading="Карточка RFC"
      workspace="rfcs"
      entityId={entityId}
      isBusy={detailQuery.isPending}
      onNavigate={onNavigate}
      detailRef={detailRef}
    >
      <RfcDetail
        query={detailQuery}
        scope={scope}
        comments={comments}
        onAudit={onAudit}
      />
    </ClientDetail>
  );
}

interface RfcDetailProps {
  readonly query: UseQueryResult<Awaited<ReturnType<ClientPortalApi["loadRfc"]>>, Error>;
  readonly scope: ClientPortalScope;
  readonly comments: EntityComments;
  readonly onAudit?: ((event: ClientPortalAuditEvent) => void) | undefined;
}

function RfcDetail({ query, scope, comments, onAudit }: RfcDetailProps) {
  if (query.isPending) return <PortalStateMessage kind="loading" message="Загрузка RFC…" />;
  if (query.isError) {
    return (
      <PortalStateMessage
        kind="error"
        message="Не удалось загрузить RFC."
        onRetry={() => {
          void query.refetch();
        }}
      />
    );
  }
  if (!query.data || query.data.kind !== "ok") {
    return query.data?.kind === "forbidden"
      ? <PortalStateMessage kind="forbidden" message="Запись недоступна или не существует." code="CLIENTPORTAL_POLICY_VIOLATION" />
      : <PortalStateMessage kind="not-found" message="Запись недоступна или не существует." />;
  }
  const rfc = projectClientRfcDetail(query.data.entity.rfc);
  if (!rfc) return <PortalStateMessage kind="not-found" message="Запись недоступна или не существует." />;
  if (rfc.employerId !== scope.employerId) {
    return <PortalStateMessage kind="forbidden" message="Запись недоступна или не существует." code="CLIENTPORTAL_POLICY_VIOLATION" />;
  }
  const tasks: readonly ClientTaskRow[] = projectVisibleRows(scope, query.data.entity.tasks, projectClientTaskRow);

  return (
    <>
      <DetailFields
        fields={[
          { id: "number", label: "Номер", value: rfc.number },
          { id: "date", label: "Дата", value: formatDate(rfc.date) },
          { id: "status", label: "Статус", value: rfc.statusLabel },
          { id: "name", label: "Наименование", value: rfc.name },
          { id: "project", label: "Проект", value: rfc.projectName },
          { id: "initiator", label: "Инициатор", value: rfc.initiatorName },
          { id: "responsible", label: "Ответственный", value: rfc.responsibleName },
          { id: "system", label: "Система", value: rfc.systemName },
          { id: "requiredDate", label: "Требуемая дата", value: formatDate(rfc.requiredDate) },
          { id: "description", label: "Описание", value: rfc.description, wide: true },
        ]}
      />
      <section className="sup-client-subsection" aria-labelledby="client-rfc-tasks">
        <h3 id="client-rfc-tasks" className="sup-client-subtitle">Задачи по RFC</h3>
        <ClientTable
          caption="Задачи по RFC"
          columns={CLIENT_TASK_COLUMNS}
          rows={tasks}
          emptyMessage="Задач по RFC нет."
        />
      </section>
      <ClientCommentView
        comments={comments.comments}
        scope={scope}
        isLoading={comments.isLoading}
        isError={comments.isError}
        onRetry={comments.refetch}
        onAudit={onAudit}
      />
    </>
  );
}

// ---------------------------------------------------------------------------
// Problems (master list + detail)
// ---------------------------------------------------------------------------

export function ProblemsWorkspace({ api, scope, route, onNavigate, onAudit }: ClientWorkspaceProps) {
  const entityId = route.entityId;
  const { detailRef, masterRef } = useDetailFocus(entityId);
  const key = scopeKey(scope);

  const listQuery = useQuery({
    queryKey: ["client-portal", ...key, "problems"],
    queryFn: () => api.listProblems({ scope }),
  });
  const rows = projectVisibleRows(scope, listQuery.data, projectClientProblem);

  const detailQuery = useQuery({
    queryKey: ["client-portal", ...key, "problems", entityId],
    queryFn: () => api.loadProblem({ scope, id: entityId ?? "" }),
    enabled: entityId !== null,
  });
  const comments = useEntityComments(api, scope, "problem", entityId ?? "", entityId !== null);

  if (entityId === null) {
    return (
      <MasterTable
        title="Проблемы"
        caption="Проблемы клиента"
        columns={CLIENT_PROBLEM_COLUMNS}
        rows={rows}
        rowRoute={(row) => ({ workspace: "problems", entityId: row.id, creating: false })}
        onNavigate={onNavigate}
        emptyMessage="Проблем пока нет."
        isLoading={listQuery.isPending}
        error={listQuery.isError ? "Не удалось загрузить проблемы." : null}
        onRetry={() => {
          void listQuery.refetch();
        }}
        headingRef={masterRef}
      />
    );
  }

  return (
    <ClientDetail
      heading="Карточка проблемы"
      workspace="problems"
      entityId={entityId}
      isBusy={detailQuery.isPending}
      onNavigate={onNavigate}
      detailRef={detailRef}
    >
      <ProblemDetail query={detailQuery} scope={scope} comments={comments} onAudit={onAudit} />
    </ClientDetail>
  );
}

interface ProblemDetailProps {
  readonly query: UseQueryResult<Awaited<ReturnType<ClientPortalApi["loadProblem"]>>, Error>;
  readonly scope: ClientPortalScope;
  readonly comments: EntityComments;
  readonly onAudit?: ((event: ClientPortalAuditEvent) => void) | undefined;
}

function ProblemDetail({ query, scope, comments, onAudit }: ProblemDetailProps) {
  if (query.isPending) return <PortalStateMessage kind="loading" message="Загрузка проблемы…" />;
  if (query.isError) {
    return (
      <PortalStateMessage
        kind="error"
        message="Не удалось загрузить проблему."
        onRetry={() => {
          void query.refetch();
        }}
      />
    );
  }
  if (!query.data || query.data.kind !== "ok") {
    return query.data?.kind === "forbidden"
      ? <PortalStateMessage kind="forbidden" message="Запись недоступна или не существует." code="CLIENTPORTAL_POLICY_VIOLATION" />
      : <PortalStateMessage kind="not-found" message="Запись недоступна или не существует." />;
  }
  const problem = projectClientProblem(query.data.entity);
  if (!problem) return <PortalStateMessage kind="not-found" message="Запись недоступна или не существует." />;
  if (problem.employerId !== scope.employerId) {
    return <PortalStateMessage kind="forbidden" message="Запись недоступна или не существует." code="CLIENTPORTAL_POLICY_VIOLATION" />;
  }

  return (
    <>
      <DetailFields
        fields={[
          { id: "number", label: "Номер", value: problem.number },
          { id: "date", label: "Дата", value: formatDate(problem.date) },
          { id: "status", label: "Статус", value: problem.statusLabel },
          { id: "name", label: "Наименование", value: problem.name },
          { id: "system", label: "Система", value: problem.systemName },
          { id: "responsible", label: "Ответственный", value: problem.responsibleName },
          { id: "class", label: "Класс проблемы", value: problem.classLabel },
          { id: "description", label: "Описание проблемы", value: problem.description, wide: true },
          { id: "solution", label: "Описание решения проблемы", value: problem.solutionDescription, wide: true },
          { id: "comment", label: "Комментарий", value: problem.comment, wide: true },
        ]}
      />
      <ClientCommentView
        comments={comments.comments}
        scope={scope}
        isLoading={comments.isLoading}
        isError={comments.isError}
        onRetry={comments.refetch}
        onAudit={onAudit}
      />
    </>
  );
}

// ---------------------------------------------------------------------------
// LUVr documents (master list + detail; visible amounts only)
// ---------------------------------------------------------------------------

export function LuvrWorkspace({ api, scope, route, onNavigate }: ClientWorkspaceProps) {
  const entityId = route.entityId;
  const { detailRef, masterRef } = useDetailFocus(entityId);
  const key = scopeKey(scope);

  const listQuery = useQuery({
    queryKey: ["client-portal", ...key, "luvr"],
    queryFn: () => api.listLuvrDocuments({ scope }),
  });
  const rows = projectVisibleRows(scope, listQuery.data, projectClientLuvr);

  const detailQuery = useQuery({
    queryKey: ["client-portal", ...key, "luvr", entityId],
    queryFn: () => api.loadLuvrDocument({ scope, id: entityId ?? "" }),
    enabled: entityId !== null,
  });

  if (entityId === null) {
    return (
      <MasterTable
        title="ЛУВРы"
        caption="ЛУВРы клиента"
        columns={CLIENT_LUVR_COLUMNS}
        rows={rows}
        rowRoute={(row) => ({ workspace: "luvr", entityId: row.id, creating: false })}
        onNavigate={onNavigate}
        emptyMessage="ЛУВРов пока нет."
        isLoading={listQuery.isPending}
        error={listQuery.isError ? "Не удалось загрузить ЛУВРы." : null}
        onRetry={() => {
          void listQuery.refetch();
        }}
        headingRef={masterRef}
      />
    );
  }

  return (
    <ClientDetail
      heading="Карточка ЛУВР"
      workspace="luvr"
      entityId={entityId}
      isBusy={detailQuery.isPending}
      onNavigate={onNavigate}
      detailRef={detailRef}
    >
      <LuvrDetail query={detailQuery} scope={scope} />
    </ClientDetail>
  );
}

interface LuvrDetailProps {
  readonly query: UseQueryResult<Awaited<ReturnType<ClientPortalApi["loadLuvrDocument"]>>, Error>;
  readonly scope: ClientPortalScope;
}

function LuvrDetail({ query, scope }: LuvrDetailProps) {
  if (query.isPending) return <PortalStateMessage kind="loading" message="Загрузка ЛУВР…" />;
  if (query.isError) {
    return (
      <PortalStateMessage
        kind="error"
        message="Не удалось загрузить ЛУВР."
        onRetry={() => {
          void query.refetch();
        }}
      />
    );
  }
  if (!query.data || query.data.kind !== "ok") {
    return query.data?.kind === "forbidden"
      ? <PortalStateMessage kind="forbidden" message="Запись недоступна или не существует." code="CLIENTPORTAL_POLICY_VIOLATION" />
      : <PortalStateMessage kind="not-found" message="Запись недоступна или не существует." />;
  }
  const luvr: ClientLuvrRow | null = projectClientLuvr(query.data.entity);
  if (!luvr) return <PortalStateMessage kind="not-found" message="Запись недоступна или не существует." />;
  if (luvr.employerId !== scope.employerId) {
    return <PortalStateMessage kind="forbidden" message="Запись недоступна или не существует." code="CLIENTPORTAL_POLICY_VIOLATION" />;
  }

  return <ClientDocumentView document={luvr} />;
}

export interface ClientDocumentViewProps {
  readonly document: ClientLuvrRow;
}

// START_CONTRACT: ClientDocumentView
/** Read-only LUVr card restricted to the six authored client columns; no earned, rate or ledger value is rendered. */
export function ClientDocumentView({ document }: ClientDocumentViewProps) {
  return (
    <DetailFields
      fields={[
        { id: "number", label: "Номер", value: document.number },
        { id: "date", label: "Дата", value: formatDate(document.date) },
        { id: "status", label: "Статус", value: document.statusLabel },
        { id: "periodStart", label: "Период приёмки (начало)", value: formatDate(document.acceptancePeriodStart) },
        { id: "periodEnd", label: "Период приёмки (конец)", value: formatDate(document.acceptancePeriodEnd) },
        { id: "amount", label: "Сумма", value: formatAmount(document.invoicedAmount) },
      ]}
    />
  );
}
// END_CONTRACT: ClientDocumentView
