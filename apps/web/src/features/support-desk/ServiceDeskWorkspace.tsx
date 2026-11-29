// START_CONTRACT: ServiceDeskWorkspace
/**
 * M-069 container: injects one typed ServiceDeskApi and one QueryClient, gates read/create/update
 * through M-008 helpers, owns the queue/detail/create views, emits the payload-free mount marker and
 * delegates the status commit (If-Match + idempotency + optimistic rollback) to ProblemDetail.
 */
import { useEffect, useRef, useState } from "react";
import { QueryClient, QueryClientProvider, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ActorDto } from "@sup/web/shell";
import type { ServiceDeskApi, ServiceDeskProblem } from "./api";
import { CreateProblemForm } from "./CreateProblemForm";
import { ProblemDetail } from "./ProblemDetail";
import { ProblemQueue } from "./ProblemQueue";
import {
  DEFAULT_SERVICE_DESK_PAGE_SIZE,
  SERVICE_DESK_AUDIT_MARKERS,
  SERVICE_DESK_MESSAGES,
  SERVICE_DESK_PROBLEMS_QUERY_KEY,
  canCreateProblem,
  canReadProblems,
  createDefaultIdempotencyKey,
  createQueueFilters,
  problemQueryKey,
  refusalFor,
  type ServiceDeskAuditEvent,
  type ServiceDeskQueueFilters,
  type ServiceDeskRefusal,
} from "./model";
import { SERVICE_DESK_STYLES } from "./styles";

export interface ServiceDeskWorkspaceProps {
  readonly actor: ActorDto | null;
  /** Injected transport boundary; components never call fetch. */
  readonly api: ServiceDeskApi;
  readonly queryClient?: QueryClient | undefined;
  readonly onAudit?: ((event: ServiceDeskAuditEvent) => void) | undefined;
  readonly title?: string | undefined;
  readonly pageSize?: number | undefined;
  readonly initialProblemId?: string | null | undefined;
  readonly createIdempotencyKey?: (() => string) | undefined;
}

type ServiceDeskView =
  | { readonly kind: "queue" }
  | { readonly kind: "create" }
  | { readonly kind: "detail"; readonly problemId: string };

// START_CONTRACT: ServiceDeskWorkspace
// INPUTS: Authenticated actor, injected API, optional QueryClient and the audit/idempotency seams.
// OUTPUTS: Queue, detail and create screens; a denied actor sees a typed refusal and no request.
// END_CONTRACT: ServiceDeskWorkspace
export function ServiceDeskWorkspace({
  actor,
  api,
  queryClient,
  onAudit,
  title,
  pageSize = DEFAULT_SERVICE_DESK_PAGE_SIZE,
  initialProblemId = null,
  createIdempotencyKey = createDefaultIdempotencyKey,
}: ServiceDeskWorkspaceProps) {
  const [fallbackClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: { queries: { retry: false, staleTime: 0, refetchOnWindowFocus: false } },
      }),
  );
  const client = queryClient ?? fallbackClient;

  return (
    <div className="sup-page sup-service-desk">
      <style>{SERVICE_DESK_STYLES}</style>
      <QueryClientProvider client={client}>
        <ServiceDeskContent
          actor={actor}
          api={api}
          onAudit={onAudit}
          title={title}
          pageSize={pageSize}
          initialProblemId={initialProblemId}
          createIdempotencyKey={createIdempotencyKey}
        />
      </QueryClientProvider>
    </div>
  );
}

interface ServiceDeskContentProps {
  readonly actor: ActorDto | null;
  readonly api: ServiceDeskApi;
  readonly onAudit: ((event: ServiceDeskAuditEvent) => void) | undefined;
  readonly title: string | undefined;
  readonly pageSize: number;
  readonly initialProblemId: string | null;
  readonly createIdempotencyKey: () => string;
}

function ServiceDeskContent({
  actor,
  api,
  onAudit,
  title,
  pageSize,
  initialProblemId,
  createIdempotencyKey,
}: ServiceDeskContentProps) {
  const queryClient = useQueryClient();
  const auditRef = useRef(onAudit);
  auditRef.current = onAudit;

  const canRead = canReadProblems(actor);
  const canCreate = canCreateProblem(actor);
  const [filters, setFilters] = useState<ServiceDeskQueueFilters>(() => createQueueFilters());
  const [view, setView] = useState<ServiceDeskView>(() =>
    initialProblemId === null ? { kind: "queue" } : { kind: "detail", problemId: initialProblemId },
  );

  const problemsQuery = useQuery({
    queryKey: SERVICE_DESK_PROBLEMS_QUERY_KEY,
    queryFn: () => api.listProblems(),
    enabled: canRead,
    retry: false,
  });

  // START_BLOCK_MOUNT_QUEUE
  useEffect(() => {
    if (!canRead) return;
    // [ServiceDeskWorkspace][ServiceDeskWorkspace][BLOCK_MOUNT_QUEUE] Marker/outcome only.
    auditRef.current?.({ marker: SERVICE_DESK_AUDIT_MARKERS.mountQueue, outcome: "mounted" });
  }, [canRead]);
  // END_BLOCK_MOUNT_QUEUE

  function changeFilters(patch: Partial<ServiceDeskQueueFilters>): void {
    setFilters((current) => ({
      ...current,
      ...patch,
      // Any filter edit starts again at the first page; an explicit page patch wins.
      page: patch.page ?? 1,
    }));
  }

  function handleCreated(problem: ServiceDeskProblem): void {
    queryClient.setQueryData(problemQueryKey(problem.id), problem);
    void queryClient.invalidateQueries({ queryKey: SERVICE_DESK_PROBLEMS_QUERY_KEY });
    setView({ kind: "detail", problemId: problem.id });
  }

  function retryProblems(): void {
    void problemsQuery.refetch();
  }

  if (!canRead) {
    const refusal: ServiceDeskRefusal =
      actor === null ? refusalFor("unauthenticated") : refusalFor("read");
    return (
      <section className="sup-sd-detail" role="alert" aria-labelledby="service-desk-title">
        <h1 className="sup-sd-detail__title" id="service-desk-title">
          Сервис-деск недоступен
        </h1>
        <p className="sup-sd-refusal" role="status">
          <span className="sup-sd-refusal__code">{refusal.code}</span>
          <span>{refusal.message}</span>
        </p>
      </section>
    );
  }

  return (
    <section className="sup-sd-detail" aria-labelledby="service-desk-title">
      <header className="sup-sd-detail__head">
        <p className="sup-sd-detail__eyebrow">M-069 · Сервис-деск</p>
        <h1 className="sup-sd-detail__title" id="service-desk-title">
          {title ?? "Проблемы клиентов"}
        </h1>
        <p className="sup-sd-note">
          Очередь проблем, карточка с историей связей и создание проблемы. Действия ограничены
          правами вашей учётной записи.
        </p>
        <div className="sup-sd-toolbar__actions">
          <button
            type="button"
            className="sup-button sup-button--primary"
            disabled={!canCreate || view.kind === "create"}
            onClick={() => setView({ kind: "create" })}
          >
            Новая проблема
          </button>
          {view.kind !== "queue" ? (
            <button
              type="button"
              className="sup-button sup-button--secondary"
              onClick={() => setView({ kind: "queue" })}
            >
              К очереди
            </button>
          ) : null}
        </div>
        {!canCreate ? (
          <p className="sup-sd-refusal" role="status">
            <span className="sup-sd-refusal__code">{refusalFor("create").code}</span>
            <span>{refusalFor("create").message}</span>
          </p>
        ) : null}
      </header>

      {view.kind === "create" ? (
        <CreateProblemForm
          api={api}
          actor={actor}
          onCancel={() => setView({ kind: "queue" })}
          onCreated={handleCreated}
          createIdempotencyKey={createIdempotencyKey}
        />
      ) : view.kind === "detail" ? (
        <ProblemDetail
          problemId={view.problemId}
          api={api}
          actor={actor}
          onBack={() => setView({ kind: "queue" })}
          onAudit={onAudit}
          createIdempotencyKey={createIdempotencyKey}
        />
      ) : (
        <ProblemQueue
          problems={problemsQuery.data ?? []}
          filters={filters}
          pageSize={pageSize}
          isLoading={problemsQuery.isPending}
          error={problemsQuery.isError ? SERVICE_DESK_MESSAGES.loadProblems : null}
          onFiltersChange={changeFilters}
          onOpen={(problemId) => setView({ kind: "detail", problemId })}
          onRetry={retryProblems}
        />
      )}
    </section>
  );
}
