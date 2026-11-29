// START_CONTRACT: ProjectDetail
/**
 * Project detail screen: master fields, team, canonical status timeline, the "Проект"/"RFC" tabs
 * and the permitted status action. The status action sends the record version as If-Match plus an
 * idempotency key, applies the new status optimistically and restores the snapshot on a typed
 * refusal. It emits the fixed [ProjectsWorkspace][ProjectDetail][BLOCK_COMMIT_STATUS] marker.
 */
import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Badge, type ActorDto } from "@sup/web/shell";
import type { ProjectRecord, ProjectsApi, RfcRecord } from "./api";
import {
  PROJECTS_AUDIT_MARKERS,
  PROJECT_STATUS_DEFINITIONS,
  buildProjectTimeline,
  collectTeamMembers,
  createIdempotencyKey,
  formatDate,
  formatHours,
  invalidInputRefusal,
  optionLabel,
  presentAccessRefusal,
  presentProjectsError,
  projectStatusLabel,
  resolveActionAccess,
  teamRoleLabel,
  type ProjectStatus,
  type ProjectsAuditEvent,
  type ProjectsErrorPresentation,
  type ProjectsOptions,
  type ProjectsViewer,
} from "./model";
import { RfcPanel } from "./RfcPanel";
import { ProjectsRefusal } from "./ui";

export type ProjectDetailTab = "project" | "rfc";

export interface ProjectDetailProps {
  readonly actor: ActorDto | null;
  readonly api: ProjectsApi;
  readonly projectId: string;
  readonly rfcs: readonly RfcRecord[];
  readonly rfcLoading: boolean;
  readonly rfcError: string | null;
  readonly options: ProjectsOptions | undefined;
  readonly viewer: ProjectsViewer;
  readonly initialTab?: ProjectDetailTab | undefined;
  readonly onClose: () => void;
  readonly onAudit?: ((event: ProjectsAuditEvent) => void) | undefined;
  readonly onRetryRfcs: () => void;
}

const TAB_LABELS: Readonly<Record<ProjectDetailTab, string>> = Object.freeze({
  project: "Проект",
  rfc: "RFC",
});

const TIMELINE_STATE_LABELS: Readonly<Record<"passed" | "current" | "upcoming", string>> = Object.freeze({
  passed: "Пройден",
  current: "Текущий",
  upcoming: "Предстоит",
});

function statusTone(status: ProjectStatus): "neutral" | "info" | "success" | "warning" {
  if (status === "Сдан" || status === "Закрыт") return "success";
  if (status === "Расторгнут") return "warning";
  if (status === "ВРаботе") return "info";
  return "neutral";
}

interface StatusMutationContext {
  readonly snapshot: ProjectRecord | undefined;
}

export function ProjectDetail({
  actor,
  api,
  projectId,
  rfcs,
  rfcLoading,
  rfcError,
  options,
  viewer,
  initialTab = "project",
  onClose,
  onAudit,
  onRetryRfcs,
}: ProjectDetailProps) {
  const baseId = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const tabRefs = useRef<Record<ProjectDetailTab, HTMLButtonElement | null>>({ project: null, rfc: null });
  const auditRef = useRef(onAudit);
  auditRef.current = onAudit;
  const queryClient = useQueryClient();
  const detailKey = ["projects", "detail", projectId] as const;
  const [tab, setTab] = useState<ProjectDetailTab>(initialTab);
  const [targetStatus, setTargetStatus] = useState<ProjectStatus | null>(null);
  const [statusRefusal, setStatusRefusal] = useState<ProjectsErrorPresentation | null>(null);

  const projectQuery = useQuery({
    queryKey: detailKey,
    queryFn: () => api.getProject(projectId),
  });
  const project = projectQuery.data;
  const loaded = project !== undefined;

  useEffect(() => {
    if (loaded) headingRef.current?.focus();
  }, [loaded, projectId]);

  // START_BLOCK_COMMIT_STATUS
  const statusMutation = useMutation<ProjectRecord, Error, { readonly status: ProjectStatus; readonly expectedVersion: string }, StatusMutationContext>({
    mutationFn: (variables) =>
      api.changeProjectStatus({
        projectId,
        body: { status: variables.status },
        expectedVersion: variables.expectedVersion,
        idempotencyKey: createIdempotencyKey("project-status"),
      }),
    onMutate: async (variables) => {
      await queryClient.cancelQueries({ queryKey: detailKey });
      const snapshot = queryClient.getQueryData<ProjectRecord>(detailKey);
      queryClient.setQueryData<ProjectRecord>(detailKey, (current) =>
        current === undefined ? current : { ...current, status: variables.status },
      );
      return { snapshot };
    },
    onError: (error, _variables, context) => {
      if (context?.snapshot !== undefined) queryClient.setQueryData(detailKey, context.snapshot);
      setStatusRefusal(presentProjectsError(error));
      auditRef.current?.({ marker: PROJECTS_AUDIT_MARKERS.commitStatus, outcome: "rolled-back" });
    },
    onSuccess: (updated) => {
      queryClient.setQueryData(detailKey, updated);
      setStatusRefusal(null);
      auditRef.current?.({ marker: PROJECTS_AUDIT_MARKERS.commitStatus, outcome: "committed" });
      void queryClient.invalidateQueries({ queryKey: ["projects", "list"] });
    },
  });

  function commitStatus(): void {
    if (!project) return;
    const access = resolveActionAccess(actor, "project:update");
    if (!access.allowed) {
      setStatusRefusal(presentAccessRefusal(access));
      auditRef.current?.({ marker: PROJECTS_AUDIT_MARKERS.commitStatus, outcome: "denied" });
      return;
    }
    const target = targetStatus ?? project.status;
    if (target === project.status) {
      setStatusRefusal(invalidInputRefusal("Выберите статус, отличный от текущего."));
      return;
    }
    setStatusRefusal(null);
    statusMutation.mutate({ status: target, expectedVersion: project.version });
  }
  // END_BLOCK_COMMIT_STATUS

  function handleTabKeyDown(event: KeyboardEvent<HTMLButtonElement>): void {
    if (event.key !== "ArrowRight" && event.key !== "ArrowLeft" && event.key !== "Home" && event.key !== "End") return;
    event.preventDefault();
    const order: readonly ProjectDetailTab[] = ["project", "rfc"];
    const index = order.indexOf(tab);
    let nextIndex = index;
    if (event.key === "ArrowRight") nextIndex = (index + 1) % order.length;
    if (event.key === "ArrowLeft") nextIndex = (index - 1 + order.length) % order.length;
    if (event.key === "Home") nextIndex = 0;
    if (event.key === "End") nextIndex = order.length - 1;
    const next = order[nextIndex];
    if (next === undefined) return;
    setTab(next);
    tabRefs.current[next]?.focus();
  }

  const team = project ? collectTeamMembers(project) : [];
  const timeline = project ? buildProjectTimeline(project) : [];
  const projectRfcs = rfcs.filter((rfc) => rfc.projectId === projectId);

  return (
    <section className="sup-projects__detail" aria-label="Проект">
      <div className="sup-projects__detail-header">
        <button type="button" className="sup-button sup-button--secondary" onClick={onClose}>
          Назад к списку
        </button>
      </div>

      {projectQuery.isPending ? <p className="sup-projects__state" role="status">Загрузка проекта…</p> : null}

      {!projectQuery.isPending && projectQuery.isError ? (
        <div className="sup-projects__state sup-projects__state--error" role="alert">
          <p>Не удалось загрузить проект.</p>
          <button
            type="button"
            className="sup-button sup-button--secondary"
            onClick={() => { void projectQuery.refetch(); }}
          >
            Повторить
          </button>
        </div>
      ) : null}

      {project ? (
        <>
          <div className="sup-page__header">
            <p className="sup-eyebrow">Проект</p>
            <h2 ref={headingRef} tabIndex={-1} className="sup-title">{project.name}</h2>
            <p className="sup-description">{project.description ?? "Описание не заполнено."}</p>
          </div>

          <div className="sup-projects__tabs" role="tablist" aria-label="Разделы проекта">
            {(["project", "rfc"] as const).map((candidate) => (
              <button
                key={candidate}
                ref={(element) => { tabRefs.current[candidate] = element; }}
                type="button"
                role="tab"
                id={`${baseId}-tab-${candidate}`}
                aria-selected={tab === candidate}
                aria-controls={`${baseId}-panel-${candidate}`}
                tabIndex={tab === candidate ? 0 : -1}
                className={`sup-button ${tab === candidate ? "sup-button--primary" : "sup-button--secondary"}`}
                onClick={() => setTab(candidate)}
                onKeyDown={handleTabKeyDown}
              >
                {TAB_LABELS[candidate]}
              </button>
            ))}
          </div>

          {tab === "project" ? (
            <div
              role="tabpanel"
              id={`${baseId}-panel-project`}
              aria-labelledby={`${baseId}-tab-project`}
              className="sup-projects__panel"
            >
              <section className="sup-projects__status" aria-label="Статус проекта">
                <p className="sup-projects__current-status" aria-live="polite">
                  Текущий статус: <Badge tone={statusTone(project.status)}>{projectStatusLabel(project.status)}</Badge>
                </p>
                {project.posted ? (
                  <p className="sup-projects__hint">Проект проведён: поля доступны только для чтения.</p>
                ) : null}
                <div className="sup-projects__status-action" role="group" aria-label="Изменение статуса проекта">
                  <label className="sup-projects__label" htmlFor={`${baseId}-status`}>Новый статус</label>
                  <select
                    id={`${baseId}-status`}
                    className="sup-projects__input"
                    value={targetStatus ?? project.status}
                    disabled={statusMutation.isPending}
                    onChange={(event) => setTargetStatus(event.currentTarget.value as ProjectStatus)}
                  >
                    {PROJECT_STATUS_DEFINITIONS.map((definition) => (
                      <option key={definition.name} value={definition.name}>{definition.label}</option>
                    ))}
                  </select>
                  <button
                    type="button"
                    className="sup-button sup-button--primary"
                    aria-disabled={!viewer.canUpdate}
                    disabled={statusMutation.isPending}
                    onClick={commitStatus}
                  >
                    {statusMutation.isPending ? "Сохранение…" : "Применить статус"}
                  </button>
                </div>
                {statusRefusal ? <ProjectsRefusal presentation={statusRefusal} title="Статус не изменён" /> : null}
              </section>

              <section className="sup-projects__fields" aria-labelledby={`${baseId}-fields-title`}>
                <h3 id={`${baseId}-fields-title`} className="sup-projects__section-title">Поля проекта</h3>
                <dl className="sup-projects__definition-list">
                  <dt>Клиент</dt>
                  <dd>{optionLabel(options?.clients, project.clientId)}</dd>
                  <dt>Дата статуса</dt>
                  <dd>{formatDate(project.statusDate)}</dd>
                  <dt>Требуемая дата</dt>
                  <dd>{formatDate(project.requiredDate)}</dd>
                  <dt>Ответственный</dt>
                  <dd>{optionLabel(options?.employees, project.responsibleEmployeeId ?? project.team?.managerEmployeeId ?? null)}</dd>
                  <dt>Инициатор</dt>
                  <dd>{optionLabel(options?.employees, project.team?.initiatorClientEmployeeId ?? null)}</dd>
                  {viewer.fullRights && project.contractId ? (
                    <>
                      <dt>Договор</dt>
                      <dd>{optionLabel(options?.contracts, project.contractId)}</dd>
                    </>
                  ) : null}
                  {viewer.fullRights && project.organizationId ? (
                    <>
                      <dt>Организация</dt>
                      <dd>{optionLabel(options?.organizations, project.organizationId)}</dd>
                    </>
                  ) : null}
                  {viewer.fullRights && project.financialApproval ? (
                    <>
                      <dt>Одобрено финконтролем</dt>
                      <dd>{project.financialApproval.approved ? "Да" : "Нет"}</dd>
                    </>
                  ) : null}
                  {project.budget ? (
                    <>
                      <dt>Согласованные часы</dt>
                      <dd>{formatHours(project.budget.agreedHours)}</dd>
                      <dt>Предоплаченные часы</dt>
                      <dd>{formatHours(project.budget.prepaidHours)}</dd>
                      <dt>Контроль бюджета</dt>
                      <dd>{project.budget.controlEnabled ? "Включён" : "Выключен"}</dd>
                    </>
                  ) : null}
                  <dt>Следующий контакт</dt>
                  <dd>{formatDate(project.nextContactDate)}</dd>
                  {project.comment ? (
                    <>
                      <dt>Комментарий</dt>
                      <dd>{project.comment}</dd>
                    </>
                  ) : null}
                  {project.redactedFields.length > 0 ? (
                    <>
                      <dt>Доступ</dt>
                      <dd>Часть полей скрыта политикой доступа.</dd>
                    </>
                  ) : null}
                </dl>
              </section>

              <section className="sup-projects__team" aria-labelledby={`${baseId}-team-title`}>
                <h3 id={`${baseId}-team-title`} className="sup-projects__section-title">Команда</h3>
                {team.length === 0 ? <p className="sup-projects__hint">Команда не назначена.</p> : null}
                {team.length > 0 ? (
                  <ul className="sup-projects__team-list">
                    {team.map((member) => (
                      <li key={`${member.role}:${member.employeeId}:${member.source}`} className="sup-projects__team-item">
                        <span className="sup-projects__team-role">{teamRoleLabel(member.role)}</span>
                        <span>{optionLabel(options?.employees, member.employeeId)}</span>
                        <span className="sup-projects__team-source">
                          {member.source === "system" ? "из системы" : "из проекта"}
                        </span>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </section>

              <section className="sup-projects__timeline-section" aria-labelledby={`${baseId}-timeline-title`}>
                <h3 id={`${baseId}-timeline-title`} className="sup-projects__section-title">Хронология статусов</h3>
                <ol className="sup-projects__timeline" aria-label="Хронология статусов проекта">
                  {timeline.map((step) => (
                    <li
                      key={step.status}
                      className={`sup-projects__timeline-step sup-projects__timeline-step--${step.state}`}
                      {...(step.state === "current" ? { "aria-current": "step" as const } : {})}
                    >
                      <span className="sup-projects__timeline-label">{step.label}</span>
                      <span className="sup-projects__timeline-state">{TIMELINE_STATE_LABELS[step.state]}</span>
                      {step.date ? <time dateTime={step.date}>{formatDate(step.date)}</time> : null}
                    </li>
                  ))}
                </ol>
              </section>
            </div>
          ) : (
            <div
              role="tabpanel"
              id={`${baseId}-panel-rfc`}
              aria-labelledby={`${baseId}-tab-rfc`}
              className="sup-projects__panel"
            >
              <RfcPanel
                actor={actor}
                api={api}
                project={project}
                rfcs={projectRfcs}
                options={options}
                isLoading={rfcLoading}
                error={rfcError}
                onRetry={onRetryRfcs}
              />
            </div>
          )}
        </>
      ) : null}
    </section>
  );
}
// END_CONTRACT: ProjectDetail
