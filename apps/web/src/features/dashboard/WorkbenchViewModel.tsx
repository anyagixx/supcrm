// START_CONTRACT: WorkbenchViewModel
/**
 * Container for the injected M-050 API. It resolves exactly one role dashboard, loads grid,
 * board, timeline and KPI data with TanStack Query, owns the optimistic Kanban transition and
 * its rollback, and projects client payloads to the five client-safe fields before rendering.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import {
  QueryClient,
  QueryClientProvider,
  useMutation,
  useQuery,
  useQueryClient,
  type QueryKey,
} from "@tanstack/react-query";
import { Badge } from "@sup/web/shell";
import type { ActorDto } from "@sup/web/shell";
import {
  WorkbenchTransitionError,
  isWorkbenchTransitionError,
  type KanbanTransitionRequest,
  type TaskListRequest,
  type WorkbenchApi,
} from "./api";
import {
  CLIENT_TASK_COLUMNS,
  CLIENT_WORKBENCH_CONFIG,
  DEFAULT_PAGE_SIZE,
  DEFAULT_TASK_SORT,
  WORKBENCH_AUDIT_MARKERS,
  WORKBENCH_ERROR_CODES,
  buildKpiCards,
  createInitialGridState,
  getInternalRoleConfig,
  isSortableColumn,
  isTaskStatus,
  nextSort,
  projectClientTask,
  resolveSelectedStatuses,
  resolveWorkbenchRole,
  toggleFilterSelection,
  type ClientTaskRow,
  type ExecutorScope,
  type GanttZoom,
  type KpiCardModel,
  type WorkbenchAuditEvent,
  type WorkbenchErrorCode,
  type WorkbenchGridState,
  type WorkbenchRole,
  type WorkbenchRoleResolution,
  type WorkbenchTab,
  type WorkbenchTaskRow,
} from "./model";
import { GanttView } from "./GanttView";
import { KanbanBoard, type KanbanRejection } from "./KanbanBoard";
import { KpiCard } from "./KpiCard";
import { TaskGrid } from "./TaskGrid";
import { WORKBENCH_STYLES } from "./styles";

export interface WorkbenchViewModelProps {
  readonly actor: ActorDto | null;
  /** M-003 employee crosswalk supplied by the controller (required for internal roles). */
  readonly employeeId?: string | null | undefined;
  readonly api: WorkbenchApi;
  readonly queryClient?: QueryClient | undefined;
  readonly onAudit?: ((event: WorkbenchAuditEvent) => void) | undefined;
  readonly title?: string | undefined;
  readonly initialTab?: WorkbenchTab | undefined;
  readonly pageSize?: number | undefined;
}

const WORKBENCH_QUERY_ROOT = ["workbench"] as const;
const TASK_LOAD_ERROR = "Не удалось загрузить задачи.";
const KPI_LOAD_ERROR = "Не удалось загрузить показатели.";

const TAB_LABELS: Readonly<Record<WorkbenchTab, string>> = Object.freeze({
  grid: "Список задач",
  kanban: "Канбан",
  gantt: "Диаграмма Ганта",
});

const ROLE_DESCRIPTIONS: Readonly<Record<WorkbenchRole, string>> = Object.freeze({
  developer: "Личные задачи, сгруппированные статусы и планируемые даты.",
  manager: "Задачи, сроки и загрузка команды; переходы подтверждает сервер.",
  client: "Ваши задачи и клиентское время без внутренних полей.",
  "first-line": "Входящие задачи в постановке; фильтр статуса закреплён.",
});

const ROLE_FAILURE_TEXT: Readonly<Record<string, string>> = Object.freeze({
  unauthenticated: "Войдите в систему, чтобы открыть рабочее место.",
  "invalid-actor": "Не удалось подтвердить данные сеанса. Обновите страницу или войдите повторно.",
  "missing-permission": "У вашей учётной записи нет разрешения на просмотр задач.",
  "no-workbench-role": "Для вашей роли рабочее место не предусмотрено.",
  "missing-employee": "Не удалось определить текущего сотрудника. Обратитесь к администратору.",
});

type SuccessfulResolution = Extract<WorkbenchRoleResolution, { readonly ok: true }>;

// START_CONTRACT: WorkbenchViewModel
export function WorkbenchViewModel({
  actor,
  employeeId,
  api,
  queryClient,
  onAudit,
  title,
  initialTab = "grid",
  pageSize = DEFAULT_PAGE_SIZE,
}: WorkbenchViewModelProps) {
  const [fallbackClient] = useState(
    () => new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 0, refetchOnWindowFocus: false } } }),
  );
  const client = queryClient ?? fallbackClient;
  const resolution = useMemo(() => resolveWorkbenchRole({ actor, employeeId }), [actor, employeeId]);

  return (
    <div className="sup-page sup-workbench">
      <style>{WORKBENCH_STYLES}</style>
      {resolution.ok ? (
        <QueryClientProvider client={client}>
          {resolution.role === "client" ? (
            <ClientWorkbench api={api} title={title ?? CLIENT_WORKBENCH_CONFIG.title} pageSize={pageSize} />
          ) : (
            <InternalWorkbench
              api={api}
              resolution={resolution}
              title={title}
              initialTab={initialTab}
              pageSize={pageSize}
              onAudit={onAudit}
            />
          )}
        </QueryClientProvider>
      ) : (
        <RoleFailure code={resolution.code} reason={resolution.reason} />
      )}
    </div>
  );
}
// END_CONTRACT: WorkbenchViewModel

function RoleFailure({ code, reason }: { readonly code: WorkbenchErrorCode; readonly reason: string }) {
  return (
    <section className="sup-state sup-state--denied" role="alert" aria-label="Рабочее место недоступно">
      <Badge tone="neutral">403</Badge>
      <h1 className="sup-title">Рабочее место недоступно</h1>
      <p className="sup-description">{ROLE_FAILURE_TEXT[reason] ?? ROLE_FAILURE_TEXT["no-workbench-role"]}</p>
      <code className="sup-state__code">{code}</code>
    </section>
  );
}

interface InternalWorkbenchProps {
  readonly api: WorkbenchApi;
  readonly resolution: SuccessfulResolution;
  readonly title: string | undefined;
  readonly initialTab: WorkbenchTab;
  readonly pageSize: number;
  readonly onAudit: ((event: WorkbenchAuditEvent) => void) | undefined;
}

function InternalWorkbench({ api, resolution, title, initialTab, pageSize, onAudit }: InternalWorkbenchProps) {
  const config = getInternalRoleConfig(resolution.role as Exclude<WorkbenchRole, "client">);
  const queryClient = useQueryClient();
  const auditRef = useRef(onAudit);
  auditRef.current = onAudit;

  const availableTabs = useMemo<readonly WorkbenchTab[]>(
    () => [
      "grid",
      ...(config.showsKanban ? (["kanban"] as const) : []),
      ...(config.showsGantt ? (["gantt"] as const) : []),
    ],
    [config],
  );
  const [tab, setTab] = useState<WorkbenchTab>(availableTabs.includes(initialTab) ? initialTab : "grid");
  const [grid, setGrid] = useState<WorkbenchGridState>(() => createInitialGridState(resolution.role));
  const [zoom, setZoom] = useState<GanttZoom>("week");
  const [rejection, setRejection] = useState<KanbanRejection | null>(null);

  const statuses = useMemo(
    () => resolveSelectedStatuses(config.filters, grid.selectedFilterIds),
    [config.filters, grid.selectedFilterIds],
  );

  const listRequest = useMemo<TaskListRequest>(
    () => ({
      role: resolution.role,
      employeeId: resolution.employeeId,
      executorScope: grid.executorScope,
      statuses,
      search: grid.search.trim(),
      sort: grid.sort,
      page: grid.page,
      pageSize,
    }),
    [grid.executorScope, grid.page, grid.search, grid.sort, pageSize, resolution.employeeId, resolution.role, statuses],
  );

  const boardRequest = useMemo<TaskListRequest>(() => ({ ...listRequest, page: 1 }), [listRequest]);

  const tasksQuery = useQuery({
    queryKey: ["workbench", "tasks", listRequest],
    queryFn: () => api.listTasks(listRequest),
    enabled: tab === "grid",
  });

  const boardQuery = useQuery({
    queryKey: ["workbench", "board", boardRequest],
    queryFn: () => api.listBoardTasks(boardRequest),
    enabled: tab === "kanban" && config.showsKanban,
  });

  const timelineQuery = useQuery({
    queryKey: ["workbench", "timeline", boardRequest],
    queryFn: () => api.listTimelineTasks(boardRequest),
    enabled: tab === "gantt" && config.showsGantt,
  });

  const kpiRequest = useMemo(
    () => ({
      role: resolution.role,
      employeeId: resolution.employeeId,
      statuses,
      search: listRequest.search,
    }),
    [listRequest.search, resolution.employeeId, resolution.role, statuses],
  );

  const kpiQuery = useQuery({
    queryKey: ["workbench", "kpi", kpiRequest],
    queryFn: () => api.loadKpis(kpiRequest),
    enabled: config.showsKpi,
  });

  const kpiCards = useMemo(
    () => buildKpiCards(resolution.role, kpiQuery.data ?? []),
    [kpiQuery.data, resolution.role],
  );

  useEffect(() => {
    if (!config.showsKpi) return;
    // [WorkbenchUI][WorkbenchViewModel][BLOCK_BUILD_KPI] Fixed marker/outcome only; never metric values.
    auditRef.current?.({ marker: WORKBENCH_AUDIT_MARKERS.buildKpi, outcome: "built" });
  }, [config.showsKpi, kpiCards]);

  const transition = useMutation<
    WorkbenchTaskRow,
    Error,
    KanbanTransitionRequest,
    { readonly snapshot: readonly (readonly [QueryKey, unknown])[] }
  >({
    mutationFn: async (request) => {
      const outcome = await api.requestTransition(request);
      if (!outcome.ok) throw new WorkbenchTransitionError(outcome.code, outcome.message);
      return outcome.task;
    },
    onMutate: async (request) => {
      await queryClient.cancelQueries({ queryKey: WORKBENCH_QUERY_ROOT });
      const snapshot = queryClient.getQueriesData<unknown>({ queryKey: WORKBENCH_QUERY_ROOT });
      queryClient.setQueriesData({ queryKey: ["workbench", "board"] }, (data: unknown) =>
        patchTaskCollection(data, request.taskId, request.toStatus),
      );
      queryClient.setQueriesData({ queryKey: ["workbench", "tasks"] }, (data: unknown) =>
        patchTaskCollection(data, request.taskId, request.toStatus),
      );
      return { snapshot };
    },
    onError: (error, request, context) => {
      if (context) {
        for (const [key, data] of context.snapshot) queryClient.setQueryData(key, data);
      }
      const code = isWorkbenchTransitionError(error) ? error.code : WORKBENCH_ERROR_CODES.POLICY_VIOLATION;
      setRejection({
        taskId: request.taskId,
        columnId: request.columnId,
        code,
        message: isWorkbenchTransitionError(error)
          ? error.message
          : "Сервер не подтвердил переход. Изменения отменены.",
      });
      auditRef.current?.({ marker: WORKBENCH_AUDIT_MARKERS.requestTransition, outcome: "rolled-back" });
    },
    onSuccess: () => {
      setRejection(null);
      auditRef.current?.({ marker: WORKBENCH_AUDIT_MARKERS.requestTransition, outcome: "committed" });
      void queryClient.invalidateQueries({ queryKey: WORKBENCH_QUERY_ROOT });
    },
  });

  function changeSort(columnId: string) {
    if (!isSortableColumn(config.columns, columnId)) return;
    setGrid((current) => ({ ...current, sort: nextSort(current.sort, columnId), page: 1 }));
  }

  function toggleFilter(filterId: string) {
    if (config.filterMode === "fixed") return;
    setGrid((current) => ({
      ...current,
      selectedFilterIds: toggleFilterSelection(current.selectedFilterIds, filterId),
      page: 1,
    }));
  }

  function changeSearch(value: string) {
    setGrid((current) => ({ ...current, search: value, page: 1 }));
  }

  function changeScope(scope: ExecutorScope) {
    setGrid((current) => ({ ...current, executorScope: scope, page: 1 }));
  }

  function changePage(page: number) {
    setGrid((current) => ({ ...current, page: Math.max(1, page) }));
  }

  return (
    <>
      <div className="sup-page__header">
        <p className="sup-eyebrow">M-050 · Рабочее место</p>
        <h1 className="sup-title">{title ?? config.title}</h1>
        <p className="sup-description">{ROLE_DESCRIPTIONS[resolution.role]}</p>
      </div>

      {config.showsKpi ? (
        <KpiSection
          cards={kpiCards}
          isLoading={kpiQuery.isPending}
          isError={kpiQuery.isError}
          onRetry={() => {
            void kpiQuery.refetch();
          }}
        />
      ) : null}

      <div className="sup-workbench__views">
        <nav className="sup-workbench__tabs" aria-label="Представления рабочего места">
          {availableTabs.map((candidate) => (
            <button
              key={candidate}
              type="button"
              className={`sup-button ${tab === candidate ? "sup-button--primary" : "sup-button--secondary"}`}
              aria-pressed={tab === candidate}
              onClick={() => setTab(candidate)}
            >
              {TAB_LABELS[candidate]}
            </button>
          ))}
        </nav>
        {config.showsExecutorScope ? (
          <div className="sup-workbench__scope" role="group" aria-label="Область задач">
            <p className="sup-workbench__scope-label">Область:</p>
            <button
              type="button"
              className={`sup-button ${grid.executorScope === "current" ? "sup-button--primary" : "sup-button--secondary"}`}
              aria-pressed={grid.executorScope === "current"}
              onClick={() => changeScope("current")}
            >
              Мои задачи
            </button>
            <button
              type="button"
              className={`sup-button ${grid.executorScope === "all" ? "sup-button--primary" : "sup-button--secondary"}`}
              aria-pressed={grid.executorScope === "all"}
              onClick={() => changeScope("all")}
            >
              Все задачи
            </button>
          </div>
        ) : null}
      </div>

      {tab === "grid" ? (
        <TaskGrid
          title={config.gridTitle}
          columns={config.columns}
          rows={tasksQuery.data?.rows ?? []}
          total={tasksQuery.data?.total ?? 0}
          page={grid.page}
          pageSize={pageSize}
          sort={grid.sort}
          onSortChange={changeSort}
          search={
            config.showsSearch
              ? {
                  label: "Поиск по задачам",
                  value: grid.search,
                  placeholder: "Номер или описание",
                  onChange: changeSearch,
                }
              : undefined
          }
          statusFilters={
            config.filterMode === "none"
              ? undefined
              : {
                  legend: "Статусы задач",
                  mode: config.filterMode,
                  groups: config.filters,
                  selectedIds: grid.selectedFilterIds,
                  onToggle: toggleFilter,
                }
          }
          onPageChange={changePage}
          isLoading={tasksQuery.isPending}
          error={tasksQuery.isError ? TASK_LOAD_ERROR : null}
          onRetry={() => {
            void tasksQuery.refetch();
          }}
          emptyMessage="Задачи не найдены."
        />
      ) : null}

      {tab === "kanban" ? (
        <KanbanBoard
          tasks={boardQuery.data ?? []}
          pendingTaskId={transition.isPending ? (transition.variables?.taskId ?? null) : null}
          rejection={rejection}
          onRequestTransition={(request) => {
            if (transition.isPending) return;
            setRejection(null);
            transition.mutate(request);
          }}
          onAudit={onAudit}
          isLoading={boardQuery.isPending}
          error={boardQuery.isError ? TASK_LOAD_ERROR : null}
          onRetry={() => {
            void boardQuery.refetch();
          }}
          emptyMessage="На доске нет задач."
        />
      ) : null}

      {tab === "gantt" ? (
        <GanttView
          tasks={timelineQuery.data ?? []}
          zoom={zoom}
          onZoomChange={setZoom}
          isLoading={timelineQuery.isPending}
          error={timelineQuery.isError ? TASK_LOAD_ERROR : null}
          onRetry={() => {
            void timelineQuery.refetch();
          }}
          emptyMessage="Нет задач для диаграммы."
        />
      ) : null}
    </>
  );
}

interface KpiSectionProps {
  readonly cards: readonly KpiCardModel[];
  readonly isLoading: boolean;
  readonly isError: boolean;
  readonly onRetry: () => void;
}

function KpiSection({ cards, isLoading, isError, onRetry }: KpiSectionProps) {
  return (
    <section className="sup-workbench__kpi" aria-label="Показатели">
      <h2 className="sup-card__title">Показатели</h2>
      {isLoading ? <p className="sup-grid__state" role="status">Загрузка показателей…</p> : null}
      {!isLoading && isError ? (
        <div className="sup-grid__state sup-grid__state--error" role="alert">
          <p>{KPI_LOAD_ERROR}</p>
          <button type="button" className="sup-button sup-button--secondary" onClick={onRetry}>Повторить</button>
        </div>
      ) : null}
      {!isLoading && !isError ? (
        cards.length > 0 ? (
          <div className="sup-kpi-grid">
            {cards.map((card) => (
              <KpiCard key={card.id} metric={card} />
            ))}
          </div>
        ) : (
          <p className="sup-grid__state" role="status">Показатели недоступны.</p>
        )
      ) : null}
    </section>
  );
}

interface ClientWorkbenchProps {
  readonly api: WorkbenchApi;
  readonly title: string;
  readonly pageSize: number;
}

function ClientWorkbench({ api, title, pageSize }: ClientWorkbenchProps) {
  const [page, setPage] = useState(1);
  const [sort, setSort] = useState(DEFAULT_TASK_SORT);

  const clientQuery = useQuery({
    queryKey: ["workbench", "client", page, sort, pageSize],
    queryFn: async () => {
      const result = await api.listClientTasks({ page, pageSize, sort });
      const rows = result.rows
        .map((row) => projectClientTask(row))
        .filter((row): row is ClientTaskRow => row !== null);
      return { rows, total: result.total, page: result.page, pageSize: result.pageSize };
    },
  });

  function changeSort(columnId: string) {
    if (!isSortableColumn(CLIENT_TASK_COLUMNS, columnId)) return;
    setSort((current) => nextSort(current, columnId));
    setPage(1);
  }

  return (
    <>
      <div className="sup-page__header">
        <p className="sup-eyebrow">M-050 · Рабочее место</p>
        <h1 className="sup-title">{title}</h1>
        <p className="sup-description">{ROLE_DESCRIPTIONS.client}</p>
      </div>

      <TaskGrid
        title={CLIENT_WORKBENCH_CONFIG.gridTitle}
        columns={CLIENT_TASK_COLUMNS}
        rows={clientQuery.data?.rows ?? []}
        total={clientQuery.data?.total ?? 0}
        page={clientQuery.data?.page ?? page}
        pageSize={pageSize}
        sort={sort}
        onSortChange={changeSort}
        onPageChange={setPage}
        isLoading={clientQuery.isPending}
        error={clientQuery.isError ? TASK_LOAD_ERROR : null}
        onRetry={() => {
          void clientQuery.refetch();
        }}
        emptyMessage="Задачи не найдены."
      />
    </>
  );
}

function isTaskRow(value: unknown): value is WorkbenchTaskRow {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { id?: unknown }).id === "string" &&
    isTaskStatus((value as { status?: unknown }).status)
  );
}

function patchTaskCollection(data: unknown, taskId: string, status: WorkbenchTaskRow["status"]): unknown {
  if (Array.isArray(data)) {
    return data.map((entry) => (isTaskRow(entry) && entry.id === taskId ? { ...entry, status } : entry));
  }
  if (typeof data === "object" && data !== null && "rows" in data) {
    const page = data as { rows?: unknown };
    if (Array.isArray(page.rows)) {
      return {
        ...(data as object),
        rows: page.rows.map((entry) => (isTaskRow(entry) && entry.id === taskId ? { ...entry, status } : entry)),
      };
    }
  }
  return data;
}
