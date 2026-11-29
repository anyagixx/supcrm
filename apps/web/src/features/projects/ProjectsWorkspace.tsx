// START_CONTRACT: ProjectsWorkspace
/**
 * M-068 container: gates the /projects area through the shell permission helpers, loads the
 * permitted project/RFC scope through the injected ProjectsApi and TanStack Query, owns list
 * filter/sort/page and create state, and switches between list, create form and detail.
 * It emits the fixed [ProjectsWorkspace][ProjectsWorkspace][BLOCK_MOUNT_LIST] marker once.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { QueryClient, QueryClientProvider, useMutation, useQuery } from "@tanstack/react-query";
import { Badge, type ActorDto } from "@sup/web/shell";
import type { CreateProjectBody, ProjectRecord, ProjectsApi } from "./api";
import { ProjectCreateForm } from "./ProjectCreateForm";
import { ProjectDetail, type ProjectDetailTab } from "./ProjectDetail";
import { ProjectList } from "./ProjectList";
import {
  DEFAULT_PROJECT_FILTERS,
  DEFAULT_PROJECT_PAGE_SIZE,
  DEFAULT_PROJECT_SORT,
  PROJECTS_AUDIT_MARKERS,
  collectClientOptions,
  createIdempotencyKey,
  filterProjects,
  nextProjectSort,
  optionLabel,
  paginateProjects,
  presentAccessRefusal,
  presentProjectsError,
  resolveActionAccess,
  resolveProjectsViewer,
  sortProjects,
  type ProjectListFilters,
  type ProjectSort,
  type ProjectSortColumn,
  type ProjectsAuditEvent,
  type ProjectsErrorPresentation,
  type ProjectsOptions,
} from "./model";
import { PROJECTS_STYLES } from "./styles";

export interface ProjectsWorkspaceProps {
  readonly actor: ActorDto | null;
  readonly api: ProjectsApi;
  readonly queryClient?: QueryClient | undefined;
  readonly onAudit?: ((event: ProjectsAuditEvent) => void) | undefined;
  readonly options?: ProjectsOptions | undefined;
  readonly initialProjectId?: string | null | undefined;
  readonly initialTab?: ProjectDetailTab | undefined;
  readonly pageSize?: number | undefined;
  readonly title?: string | undefined;
}

const LIST_ERROR = "Не удалось загрузить проекты.";
const RFC_ERROR = "Не удалось загрузить RFC проекта.";

// START_CONTRACT: ProjectsWorkspace
export function ProjectsWorkspace({
  actor,
  api,
  queryClient,
  onAudit,
  options,
  initialProjectId,
  initialTab,
  pageSize = DEFAULT_PROJECT_PAGE_SIZE,
  title,
}: ProjectsWorkspaceProps) {
  const [fallbackClient] = useState(
    () => new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 0, refetchOnWindowFocus: false } } }),
  );
  const client = queryClient ?? fallbackClient;

  return (
    <div className="sup-page sup-projects">
      <style>{PROJECTS_STYLES}</style>
      <QueryClientProvider client={client}>
        <ProjectsWorkspaceBody
          actor={actor}
          api={api}
          onAudit={onAudit}
          options={options}
          initialProjectId={initialProjectId ?? null}
          initialTab={initialTab ?? "project"}
          pageSize={pageSize}
          title={title ?? "Проекты"}
        />
      </QueryClientProvider>
    </div>
  );
}
// END_CONTRACT: ProjectsWorkspace

interface ProjectsWorkspaceBodyProps {
  readonly actor: ActorDto | null;
  readonly api: ProjectsApi;
  readonly onAudit: ((event: ProjectsAuditEvent) => void) | undefined;
  readonly options: ProjectsOptions | undefined;
  readonly initialProjectId: string | null;
  readonly initialTab: ProjectDetailTab;
  readonly pageSize: number;
  readonly title: string;
}

function ProjectsWorkspaceBody({
  actor,
  api,
  onAudit,
  options,
  initialProjectId,
  initialTab,
  pageSize,
  title,
}: ProjectsWorkspaceBodyProps) {
  const viewer = useMemo(() => resolveProjectsViewer(actor), [actor]);
  const auditRef = useRef(onAudit);
  auditRef.current = onAudit;
  const [filters, setFilters] = useState<ProjectListFilters>(DEFAULT_PROJECT_FILTERS);
  const [sort, setSort] = useState<ProjectSort>(DEFAULT_PROJECT_SORT);
  const [pageIndex, setPageIndex] = useState(1);
  const [selectedId, setSelectedId] = useState<string | null>(initialProjectId);
  const [createOpen, setCreateOpen] = useState(false);
  const [listRefusal, setListRefusal] = useState<ProjectsErrorPresentation | null>(null);

  const listQuery = useQuery({
    queryKey: ["projects", "list"],
    queryFn: () => api.listProjects(),
    enabled: viewer.canView,
  });
  const rfcQuery = useQuery({
    queryKey: ["projects", "rfcs"],
    queryFn: () => api.listRfcs(),
    enabled: viewer.canView && selectedId !== null,
  });

  // START_BLOCK_MOUNT_LIST
  useEffect(() => {
    // [ProjectsWorkspace][ProjectsWorkspace][BLOCK_MOUNT_LIST] Fixed marker/outcome only.
    auditRef.current?.({
      marker: PROJECTS_AUDIT_MARKERS.mountList,
      outcome: viewer.canView ? "rendered" : "denied",
    });
  }, [viewer.canView]);
  // END_BLOCK_MOUNT_LIST

  const projects = listQuery.data ?? [];
  const clientOptions = useMemo(
    () => collectClientOptions(projects, options?.clients),
    [options?.clients, projects],
  );
  const filtered = useMemo(
    () =>
      sortProjects(
        filterProjects(projects, filters),
        sort,
        (clientId) => optionLabel(clientOptions, clientId),
      ),
    [clientOptions, filters, projects, sort],
  );
  const page = useMemo(
    () => paginateProjects(filtered, pageIndex, pageSize),
    [filtered, pageIndex, pageSize],
  );

  const createMutation = useMutation<ProjectRecord, Error, CreateProjectBody>({
    mutationFn: (body) =>
      api.createProject({ body, idempotencyKey: createIdempotencyKey("project") }),
    onSuccess: (created) => {
      void listQuery.refetch();
      setCreateOpen(false);
      setListRefusal(null);
      setSelectedId(created.id);
    },
    onError: (error) => {
      setListRefusal(presentProjectsError(error));
    },
  });

  function changeFilters(next: ProjectListFilters): void {
    setFilters(next);
    setPageIndex(1);
  }

  function changeSort(column: ProjectSortColumn): void {
    setSort((current) => nextProjectSort(current, column));
    setPageIndex(1);
  }

  function requestCreate(): void {
    const access = resolveActionAccess(actor, "project:create");
    if (!access.allowed) {
      setListRefusal(presentAccessRefusal(access));
      return;
    }
    setListRefusal(null);
    setCreateOpen(true);
  }

  function openProject(projectId: string): void {
    setSelectedId(projectId);
    setCreateOpen(false);
    setListRefusal(null);
  }

  if (!viewer.canView) {
    const access = resolveActionAccess(actor, "project:read");
    const denial = access.allowed
      ? { code: "PROJECTSWORKSPACE_POLICY_VIOLATION" as const, reason: "missing-permission" as const, message: "Раздел проектов недоступен.", retryable: false }
      : presentAccessRefusal(access);
    return (
      <section className="sup-state sup-state--denied" role="alert" aria-label="Проекты недоступны">
        <Badge tone="neutral">403</Badge>
        <h1 className="sup-title">Проекты недоступны</h1>
        <p className="sup-description">{denial.message}</p>
        <code className="sup-state__code">{denial.code}</code>
      </section>
    );
  }

  return (
    <>
      <div className="sup-page__header">
        <p className="sup-eyebrow">SUP · Проекты и RFC</p>
        <h1 className="sup-title">{title}</h1>
        <p className="sup-description">
          Проекты вашего контура: фильтры по статусу и клиенту, команда, RFC и смена статуса с проверкой версии.
        </p>
      </div>

      {createOpen ? (
        <ProjectCreateForm
          options={options ?? {}}
          fullRights={viewer.fullRights}
          pending={createMutation.isPending}
          refusal={createMutation.isError ? listRefusal : null}
          onSubmit={(body) => createMutation.mutate(body)}
          onCancel={() => {
            setCreateOpen(false);
            setListRefusal(null);
          }}
        />
      ) : selectedId !== null ? (
        <ProjectDetail
          actor={actor}
          api={api}
          projectId={selectedId}
          rfcs={rfcQuery.data ?? []}
          rfcLoading={rfcQuery.isPending}
          rfcError={rfcQuery.isError ? RFC_ERROR : null}
          options={options}
          viewer={viewer}
          initialTab={initialTab}
          onClose={() => setSelectedId(null)}
          onAudit={onAudit}
          onRetryRfcs={() => { void rfcQuery.refetch(); }}
        />
      ) : (
        <ProjectList
          page={page}
          filters={filters}
          sort={sort}
          clientOptions={clientOptions}
          options={options}
          canCreate={viewer.canCreate}
          isLoading={listQuery.isPending}
          error={listQuery.isError ? LIST_ERROR : null}
          refusal={listRefusal}
          onRetry={() => { void listQuery.refetch(); }}
          onFilterChange={changeFilters}
          onSortChange={changeSort}
          onPageChange={setPageIndex}
          onOpen={openProject}
          onCreate={requestCreate}
        />
      )}
    </>
  );
}
