// START_CONTRACT: JobsPanel
/**
 * Scheduled-job panel: definitions with an audited enable toggle, run history with bounded error
 * codes and an idempotent manual rerun. A repeated rerun of the same run reuses the stable key,
 * so the server returns the prior execution and the panel displays it instead of duplicating it.
 */
import { useId, useMemo, useRef, useState } from "react";
import { QueryClientProvider, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { QueryClient } from "@tanstack/react-query";
import { Badge, Button } from "@sup/web/shell";
import {
  presentAdminError,
  type AdminApi,
  type AdminJobInspectionJob,
  type AdminJobRerunResult,
  type AdminJobRunRequest,
  type AdminJobRunState,
  type AdminJobRunView,
  type AdminJobsRequest,
} from "./api";
import {
  ADMIN_AUDIT_MARKERS,
  ADMIN_JOB_RUN_STATE_LABELS,
  ADMIN_JOB_TRIGGER_LABELS,
  ADMIN_QUERY_ROOT,
  buildRerunRequest,
  createAdminQueryClient,
  formatAdminDateTime,
  formatAttempt,
  isBoundedErrorCode,
  type AdminAuditEvent,
  type AdminAuditOutcomeName,
} from "./model";

export interface JobsPanelProps {
  readonly api: AdminApi;
  readonly queryClient?: QueryClient | undefined;
  /** Defence in depth: the workspace already gates the screen on user:manage. */
  readonly canManage: boolean;
  readonly onAudit?: ((event: AdminAuditEvent) => void) | undefined;
}

interface PanelNotice {
  readonly tone: "info" | "success" | "error";
  readonly text: string;
}

export function JobsPanel(props: JobsPanelProps) {
  const [fallbackClient] = useState(() => createAdminQueryClient());
  return (
    <QueryClientProvider client={props.queryClient ?? fallbackClient}>
      <JobsPanelBody {...props} />
    </QueryClientProvider>
  );
}

function JobsPanelBody({ api, canManage, onAudit }: JobsPanelProps) {
  const runsFilterId = useId();
  const [runState, setRunState] = useState<"all" | AdminJobRunState>("all");
  const [notice, setNotice] = useState<PanelNotice | null>(null);
  const [lastRerun, setLastRerun] = useState<AdminJobRerunResult | null>(null);
  const auditRef = useRef(onAudit);
  auditRef.current = onAudit;
  const queryClient = useQueryClient();

  function emit(marker: AdminAuditEvent["marker"], outcome: AdminAuditOutcomeName): void {
    auditRef.current?.({ marker, outcome });
  }

  const jobsQuery = useQuery({
    queryKey: [...ADMIN_QUERY_ROOT, "jobs"],
    queryFn: () => api.listJobs(),
    retry: false,
    staleTime: 0,
    refetchOnWindowFocus: false,
  });

  const runsRequest = useMemo<AdminJobsRequest>(
    () => (runState === "all" ? {} : { state: runState }),
    [runState],
  );

  const runsQuery = useQuery({
    queryKey: [...ADMIN_QUERY_ROOT, "job-runs", runsRequest],
    queryFn: () => api.listJobRuns(runsRequest),
    retry: false,
    staleTime: 0,
    refetchOnWindowFocus: false,
  });

  const jobNames = useMemo(() => {
    const map = new Map<string, string>();
    for (const job of jobsQuery.data?.jobs ?? []) map.set(job.jobId, job.displayName);
    return map;
  }, [jobsQuery.data]);

  const toggleMutation = useMutation({
    mutationFn: (job: AdminJobInspectionJob) =>
      api.setJobEnabled({ jobId: job.jobId, enabled: !job.enabled }),
    onSuccess: (schedule) => {
      emit(ADMIN_AUDIT_MARKERS.setJobEnabled, "committed");
      setNotice({
        tone: "success",
        text: schedule.enabled
          ? `Задание «${schedule.displayName}» включено и аудировано.`
          : `Задание «${schedule.displayName}» отключено и аудировано.`,
      });
      void queryClient.invalidateQueries({ queryKey: [...ADMIN_QUERY_ROOT, "jobs"] });
    },
    onError: (error) => {
      emit(ADMIN_AUDIT_MARKERS.setJobEnabled, "refused");
      setNotice({ tone: "error", text: presentAdminError(error).message });
    },
  });

  const rerunMutation = useMutation({
    mutationFn: (request: AdminJobRunRequest) => api.runJob(request),
    onSuccess: (result) => {
      emit(ADMIN_AUDIT_MARKERS.runJob, "committed");
      setLastRerun(result);
      setNotice(
        result.created
          ? {
              tone: "success",
              text: `Ручной перезапуск выполнен: ${result.run.runId} (${ADMIN_JOB_RUN_STATE_LABELS[result.run.state]}).`,
            }
          : {
              tone: "info",
              text: `Повторный перезапуск не создал нового выполнения: показан ранее полученный результат ${result.run.runId} (${ADMIN_JOB_RUN_STATE_LABELS[result.run.state]}).`,
            },
      );
      void queryClient.invalidateQueries({ queryKey: [...ADMIN_QUERY_ROOT, "job-runs"] });
      void queryClient.invalidateQueries({ queryKey: [...ADMIN_QUERY_ROOT, "jobs"] });
    },
    onError: (error) => {
      emit(ADMIN_AUDIT_MARKERS.runJob, "refused");
      const presentation = presentAdminError(error);
      setNotice({ tone: "error", text: `${presentation.message} (${presentation.code})` });
    },
  });

  function toggleJob(job: AdminJobInspectionJob): void {
    if (!canManage) {
      emit(ADMIN_AUDIT_MARKERS.setJobEnabled, "refused");
      setNotice({ tone: "error", text: "Недостаточно прав: требуется user:manage." });
      return;
    }
    if (toggleMutation.isPending) return;
    setNotice({ tone: "info", text: `Отправляем изменение задания «${job.displayName}»…` });
    toggleMutation.mutate(job);
  }

  function rerun(run: AdminJobRunView): void {
    if (!canManage) {
      emit(ADMIN_AUDIT_MARKERS.runJob, "refused");
      setNotice({ tone: "error", text: "Недостаточно прав: требуется user:manage." });
      return;
    }
    if (rerunMutation.isPending) return;
    setNotice({ tone: "info", text: `Отправляем ручной перезапуск ${run.runId}…` });
    rerunMutation.mutate(buildRerunRequest(run));
  }

  const announce = jobsQuery.isPending
    ? "Загрузка заданий."
    : jobsQuery.isError
      ? "Не удалось загрузить задания."
      : `Заданий: ${jobsQuery.data?.jobs.length ?? 0}.`;

  return (
    <section className="sup-admin__section" aria-labelledby="admin-jobs-title">
      <div className="sup-admin__section-header">
        <h2 id="admin-jobs-title" className="sup-admin__section-title">
          Задания и запуски
        </h2>
        <p className="sup-admin__count">
          {jobsQuery.data === undefined ? "Загрузка…" : `Заданий: ${jobsQuery.data.jobs.length}`}
        </p>
      </div>
      <p className="sup-admin__hint">
        Включение и отключение задания аудируется. Ручной перезапуск идемпотентен: повторный перезапуск того же
        запуска показывает ранее полученный результат и не создаёт дубль.
      </p>

      <p className="sup-admin__announce" role="status" aria-live="polite">
        {announce}
      </p>

      {notice === null ? null : (
        <p
          className={`sup-admin__notice sup-admin__notice--${notice.tone === "error" ? "error" : notice.tone === "success" ? "success" : "info"}`}
          role="status"
          aria-live="polite"
        >
          {notice.text}
        </p>
      )}

      <section className="sup-admin__section" aria-labelledby="admin-job-definitions-title">
        <h3 id="admin-job-definitions-title" className="sup-admin__section-title">
          Определения заданий
        </h3>

        {jobsQuery.isPending ? <p className="sup-admin__state">Загрузка заданий…</p> : null}

        {jobsQuery.isError ? (
          <div className="sup-admin__state sup-admin__state--error" role="alert">
            <p>{presentAdminError(jobsQuery.error).message}</p>
            <code className="sup-admin__code">{presentAdminError(jobsQuery.error).code}</code>
            <p>
              <Button variant="secondary" onClick={() => void jobsQuery.refetch()}>
                Повторить
              </Button>
            </p>
          </div>
        ) : null}

        {jobsQuery.data !== undefined && jobsQuery.data.jobs.length === 0 ? (
          <p className="sup-admin__state">Задания не найдены.</p>
        ) : null}

        {jobsQuery.data !== undefined && jobsQuery.data.jobs.length > 0 ? (
          <div className="sup-admin__table-wrapper">
            <table className="sup-admin__table">
              <caption>Задания и расписание</caption>
              <thead>
                <tr>
                  <th scope="col">Задание</th>
                  <th scope="col">Расписание</th>
                  <th scope="col">Включено</th>
                  <th scope="col">Следующий запуск</th>
                  <th scope="col">Последний запуск</th>
                  <th scope="col">Действия</th>
                </tr>
              </thead>
              <tbody>
                {jobsQuery.data.jobs.map((job) => (
                  <tr key={job.jobId} className="sup-admin__row">
                    <th scope="row">{job.displayName}</th>
                    <td>{job.cadenceLabel}</td>
                    <td>
                      <Badge tone={job.enabled ? "success" : "neutral"}>
                        {job.enabled ? "Включено" : "Отключено"}
                      </Badge>
                    </td>
                    <td className="sup-admin__numeric">
                      {job.nextRuns.length === 0 ? "—" : formatAdminDateTime(job.nextRuns[0])}
                    </td>
                    <td>
                      {job.lastRun === null
                        ? "Нет запусков"
                        : `${ADMIN_JOB_RUN_STATE_LABELS[job.lastRun.state]} · ${formatAdminDateTime(job.lastRun.startedAt)}`}
                    </td>
                    <td>
                      <div className="sup-admin__actions">
                        <Button
                          variant={job.enabled ? "secondary" : "primary"}
                          onClick={() => toggleJob(job)}
                          disabled={toggleMutation.isPending}
                          ariaLabel={`${job.enabled ? "Отключить" : "Включить"} задание ${job.displayName}`}
                        >
                          {job.enabled ? "Отключить" : "Включить"}
                        </Button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
      </section>

      <section className="sup-admin__section" aria-labelledby="admin-job-runs-title">
        <div className="sup-admin__section-header">
          <h3 id="admin-job-runs-title" className="sup-admin__section-title">
            Запуски заданий
          </h3>
          <div className="sup-admin__field">
            <label className="sup-admin__label" htmlFor={runsFilterId}>
              Состояние запуска
            </label>
            <select
              id={runsFilterId}
              className="sup-admin__select"
              value={runState}
              onChange={(event) => setRunState(event.target.value as "all" | AdminJobRunState)}
            >
              <option value="all">Все состояния</option>
              {Object.entries(ADMIN_JOB_RUN_STATE_LABELS).map(([state, label]) => (
                <option key={state} value={state}>
                  {label}
                </option>
              ))}
            </select>
          </div>
        </div>

        {runsQuery.isPending ? <p className="sup-admin__state">Загрузка запусков…</p> : null}

        {runsQuery.isError ? (
          <div className="sup-admin__state sup-admin__state--error" role="alert">
            <p>{presentAdminError(runsQuery.error).message}</p>
            <code className="sup-admin__code">{presentAdminError(runsQuery.error).code}</code>
            <p>
              <Button variant="secondary" onClick={() => void runsQuery.refetch()}>
                Повторить
              </Button>
            </p>
          </div>
        ) : null}

        {runsQuery.data !== undefined && runsQuery.data.length === 0 ? (
          <p className="sup-admin__state">Запуски не найдены.</p>
        ) : null}

        {runsQuery.data !== undefined && runsQuery.data.length > 0 ? (
          <div className="sup-admin__table-wrapper">
            <table className="sup-admin__table">
              <caption>Запуски заданий</caption>
              <thead>
                <tr>
                  <th scope="col">Задание</th>
                  <th scope="col">Состояние</th>
                  <th scope="col">Попытка</th>
                  <th scope="col">Ошибка</th>
                  <th scope="col">Триггер</th>
                  <th scope="col">Начало</th>
                  <th scope="col">Действия</th>
                </tr>
              </thead>
              <tbody>
                {runsQuery.data.map((run) => (
                  <tr key={run.runId} className="sup-admin__row">
                    <th scope="row">{jobNames.get(run.jobId) ?? run.jobId}</th>
                    <td>
                      <Badge tone={run.state === "failed" || run.state === "dead-letter" ? "warning" : "info"}>
                        {ADMIN_JOB_RUN_STATE_LABELS[run.state]}
                      </Badge>
                    </td>
                    <td className="sup-admin__numeric">{formatAttempt(run)}</td>
                    <td className="sup-admin__numeric">{isBoundedErrorCode(run.errorCode)}</td>
                    <td>{ADMIN_JOB_TRIGGER_LABELS[run.trigger]}</td>
                    <td className="sup-admin__numeric">{formatAdminDateTime(run.startedAt)}</td>
                    <td>
                      <div className="sup-admin__actions">
                        <Button
                          variant="secondary"
                          onClick={() => rerun(run)}
                          disabled={rerunMutation.isPending}
                          ariaLabel={`Перезапустить запуск ${run.runId}`}
                        >
                          Перезапустить
                        </Button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
      </section>

      {lastRerun === null || lastRerun.created ? null : (
        <section className="sup-admin__section" aria-labelledby="admin-job-prior-title">
          <h3 id="admin-job-prior-title" className="sup-admin__section-title">
            Ранее полученный результат
          </h3>
          <dl className="sup-admin__detail-list">
            <dt>Запуск</dt>
            <dd>{lastRerun.run.runId}</dd>
            <dt>Состояние</dt>
            <dd>{ADMIN_JOB_RUN_STATE_LABELS[lastRerun.run.state]}</dd>
            <dt>Попытка</dt>
            <dd>{formatAttempt(lastRerun.run)}</dd>
            <dt>Код ошибки</dt>
            <dd>{isBoundedErrorCode(lastRerun.run.errorCode)}</dd>
            <dt>Ключ идемпотентности</dt>
            <dd>{lastRerun.idempotencyKey}</dd>
          </dl>
        </section>
      )}
    </section>
  );
}
// END_CONTRACT: JobsPanel
