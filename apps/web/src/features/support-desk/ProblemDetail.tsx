// START_CONTRACT: ProblemDetail
/**
 * M-069 problem detail: identity, class, description, solution, owner/client, one-to-one source/
 * solution links (read-only semantics), and the permission-gated status command with If-Match,
 * an idempotency key and optimistic rollback.
 */
import { useEffect, useRef, useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ActorDto } from "@sup/web/shell";
import {
  ServiceDeskRequestError,
  isServiceDeskRequestError,
  type ProblemLinkView,
  type ServiceDeskApi,
  type ServiceDeskProblem,
  type ServiceDeskWriteOutcome,
} from "./api";
import {
  PROBLEM_LINK_OBJECT_OPTIONS,
  PROBLEM_STATUS_OPTIONS,
  SERVICE_DESK_AUDIT_MARKERS,
  SERVICE_DESK_ERROR_CODES,
  SERVICE_DESK_MESSAGES,
  SERVICE_DESK_PROBLEMS_QUERY_KEY,
  SERVICE_DESK_QUERY_ROOT,
  canUpdateProblem,
  displayOrDash,
  formatDateTime,
  linkObjectKindLabel,
  problemLinkKindLabel,
  problemQueryKey,
  problemStatusLabel,
  refusalFor,
  type ProblemLinkKind,
  type ProblemLinkObjectKind,
  type ProblemStatus,
  type ServiceDeskAuditEvent,
  type ServiceDeskRefusal,
} from "./model";

export interface ProblemDetailProps {
  readonly problemId: string;
  readonly api: ServiceDeskApi;
  readonly actor: ActorDto | null;
  readonly onBack: () => void;
  readonly onAudit?: ((event: ServiceDeskAuditEvent) => void) | undefined;
  readonly createIdempotencyKey: () => string;
}

interface StatusCommand {
  readonly status: ProblemStatus;
  readonly expectedVersion: string;
  readonly idempotencyKey: string;
}

interface StatusSnapshot {
  readonly problem: ServiceDeskProblem | undefined;
  readonly list: readonly ServiceDeskProblem[] | undefined;
}

interface LinkCommand {
  readonly linkKind: ProblemLinkKind;
  readonly objectKind: ProblemLinkObjectKind;
  readonly objectId: string;
  readonly expectedVersion: string;
  readonly idempotencyKey: string;
}

function requireOutcome(outcome: ServiceDeskWriteOutcome): ServiceDeskProblem {
  if (!outcome.ok) throw new ServiceDeskRequestError(outcome.code, outcome.message);
  return outcome.problem;
}

// START_CONTRACT: ProblemDetail
// INPUTS: Problem id, injected API, actor and the audit/key seams.
// OUTPUTS: A landmark article; a successful status change emits the fixed commit marker and refreshes
//          the queue, a refusal restores the previous status and emits the rolled-back marker.
// ERRORS: Missing/blank version returns SERVICEDESKWORKSPACE_INVALID_INPUT without a transport call.
// END_CONTRACT: ProblemDetail
export function ProblemDetail({
  problemId,
  api,
  actor,
  onBack,
  onAudit,
  createIdempotencyKey,
}: ProblemDetailProps) {
  const queryClient = useQueryClient();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const canUpdate = canUpdateProblem(actor);
  const detailKey = problemQueryKey(problemId);

  const [statusSelection, setStatusSelection] = useState<ProblemStatus | "">("");
  const [statusRefusal, setStatusRefusal] = useState<ServiceDeskRefusal | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [linkKind, setLinkKind] = useState<ProblemLinkKind>("source");
  const [objectKind, setObjectKind] = useState<ProblemLinkObjectKind>("task");
  const [objectId, setObjectId] = useState("");
  const [linkRefusal, setLinkRefusal] = useState<ServiceDeskRefusal | null>(null);
  const [linkMessage, setLinkMessage] = useState<string | null>(null);

  const problemQuery = useQuery({
    queryKey: detailKey,
    queryFn: () => api.getProblem(problemId),
    retry: false,
  });

  const problem = problemQuery.data;

  useEffect(() => {
    if (problem === undefined) return;
    setStatusSelection(problem.status);
    headingRef.current?.focus();
  }, [problem]);

  // START_BLOCK_COMMIT_STATUS
  const statusMutation = useMutation<
    ServiceDeskProblem,
    ServiceDeskRequestError,
    StatusCommand,
    StatusSnapshot
  >({
    mutationFn: async (command) =>
      requireOutcome(
        await api.changeProblemStatus({
          problemId,
          status: command.status,
          expectedVersion: command.expectedVersion,
          idempotencyKey: command.idempotencyKey,
        }),
      ),
    onMutate: async (command) => {
      await queryClient.cancelQueries({ queryKey: SERVICE_DESK_QUERY_ROOT });
      const previousProblem = queryClient.getQueryData<ServiceDeskProblem>(detailKey);
      const previousList = queryClient.getQueryData<readonly ServiceDeskProblem[]>(
        SERVICE_DESK_PROBLEMS_QUERY_KEY,
      );
      if (previousProblem !== undefined) {
        queryClient.setQueryData<ServiceDeskProblem>(detailKey, {
          ...previousProblem,
          status: command.status,
        });
      }
      if (previousList !== undefined) {
        queryClient.setQueryData<readonly ServiceDeskProblem[]>(
          SERVICE_DESK_PROBLEMS_QUERY_KEY,
          previousList.map((candidate) =>
            candidate.id === problemId ? { ...candidate, status: command.status } : candidate,
          ),
        );
      }
      return { problem: previousProblem, list: previousList };
    },
    onError: (error, _command, context) => {
      if (context?.problem !== undefined) queryClient.setQueryData<ServiceDeskProblem>(detailKey, context.problem);
      if (context?.list !== undefined) {
        queryClient.setQueryData<readonly ServiceDeskProblem[]>(SERVICE_DESK_PROBLEMS_QUERY_KEY, context.list);
      }
      setStatusMessage(null);
      setStatusSelection(context?.problem?.status ?? "");
      setStatusRefusal({
        code: isServiceDeskRequestError(error)
          ? error.code
          : SERVICE_DESK_ERROR_CODES.policyViolation,
        message: isServiceDeskRequestError(error)
          ? error.message
          : SERVICE_DESK_MESSAGES.statusFailed,
      });
      onAudit?.({ marker: SERVICE_DESK_AUDIT_MARKERS.commitStatus, outcome: "rolled-back" });
    },
    onSuccess: (updated) => {
      queryClient.setQueryData<ServiceDeskProblem>(detailKey, updated);
      setStatusSelection(updated.status);
      setStatusRefusal(null);
      setStatusMessage(`Статус изменён: ${problemStatusLabel(updated.status)}.`);
      onAudit?.({ marker: SERVICE_DESK_AUDIT_MARKERS.commitStatus, outcome: "committed" });
      void queryClient.invalidateQueries({ queryKey: SERVICE_DESK_PROBLEMS_QUERY_KEY });
    },
  });
  // END_BLOCK_COMMIT_STATUS

  const linkMutation = useMutation<ServiceDeskProblem, ServiceDeskRequestError, LinkCommand>({
    mutationFn: async (command) => {
      const request = {
        problemId,
        objectKind: command.objectKind,
        objectId: command.objectId,
        expectedVersion: command.expectedVersion,
        idempotencyKey: command.idempotencyKey,
      };
      const outcome =
        command.linkKind === "source" ? await api.linkSource(request) : await api.linkSolution(request);
      return requireOutcome(outcome);
    },
    onSuccess: (updated) => {
      queryClient.setQueryData<ServiceDeskProblem>(detailKey, updated);
      setLinkRefusal(null);
      setLinkMessage("Связь обновлена.");
      setObjectId("");
      void queryClient.invalidateQueries({ queryKey: SERVICE_DESK_PROBLEMS_QUERY_KEY });
    },
    onError: (error) => {
      setLinkMessage(null);
      setLinkRefusal({
        code: isServiceDeskRequestError(error)
          ? error.code
          : SERVICE_DESK_ERROR_CODES.policyViolation,
        message: isServiceDeskRequestError(error) ? error.message : SERVICE_DESK_MESSAGES.linkFailed,
      });
    },
  });

  function currentVersion(): string | null {
    if (problem === undefined) return null;
    if (typeof problem.version !== "string" || problem.version.trim().length === 0) return null;
    return problem.version;
  }

  function submitStatus(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (!canUpdate) {
      setStatusRefusal(refusalFor("update"));
      return;
    }
    if (problem === undefined || statusSelection === "" || statusSelection === problem.status) return;
    const expectedVersion = currentVersion();
    if (expectedVersion === null) {
      setStatusRefusal({
        code: SERVICE_DESK_ERROR_CODES.invalidInput,
        message: SERVICE_DESK_MESSAGES.invalidVersion,
      });
      return;
    }
    setStatusRefusal(null);
    setStatusMessage(null);
    statusMutation.mutate({
      status: statusSelection,
      expectedVersion,
      idempotencyKey: createIdempotencyKey(),
    });
  }

  function submitLink(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (!canUpdate || problem === undefined) return;
    const expectedVersion = currentVersion();
    if (expectedVersion === null) {
      setLinkRefusal({
        code: SERVICE_DESK_ERROR_CODES.invalidInput,
        message: SERVICE_DESK_MESSAGES.invalidVersion,
      });
      return;
    }
    if (objectId.trim().length === 0) {
      setLinkRefusal({
        code: SERVICE_DESK_ERROR_CODES.invalidInput,
        message: "Укажите идентификатор связываемого объекта.",
      });
      return;
    }
    setLinkRefusal(null);
    setLinkMessage(null);
    linkMutation.mutate({
      linkKind,
      objectKind,
      objectId: objectId.trim(),
      expectedVersion,
      idempotencyKey: createIdempotencyKey(),
    });
  }

  return (
    <article className="sup-sd-detail" aria-labelledby="service-desk-detail-title">
      <div className="sup-sd-detail__head">
        <button type="button" className="sup-button sup-button--secondary" onClick={onBack}>
          Назад к очереди
        </button>
        {problem !== undefined ? (
          <>
            <p className="sup-sd-detail__eyebrow">Проблема {problem.number}</p>
            <h2 className="sup-sd-detail__title" id="service-desk-detail-title" ref={headingRef} tabIndex={-1}>
              {problem.name}
            </h2>
            <div className="sup-sd-detail__meta">
              <span className="sup-sd-badge">{problemStatusLabel(problem.status)}</span>
              <span className="sup-sd-note">Класс: {displayOrDash(problem.classId)}</span>
            </div>
          </>
        ) : (
          <h2 className="sup-sd-detail__title" id="service-desk-detail-title">
            Проблема
          </h2>
        )}
      </div>

      {problemQuery.isPending ? (
        <p className="sup-sd-state" role="status" aria-live="polite">
          Загрузка проблемы…
        </p>
      ) : problemQuery.isError ? (
        <div className="sup-sd-state sup-sd-state--error" role="alert">
          <p>{SERVICE_DESK_MESSAGES.loadProblem}</p>
          <button
            type="button"
            className="sup-button sup-button--secondary"
            onClick={() => {
              void problemQuery.refetch();
            }}
          >
            Повторить
          </button>
        </div>
      ) : problem !== undefined ? (
        <>
          <dl className="sup-sd-detail-list">
            <div>
              <dt>Класс проблемы</dt>
              <dd>{displayOrDash(problem.classId)}</dd>
            </div>
            <div>
              <dt>Статус</dt>
              <dd>{problemStatusLabel(problem.status)}</dd>
            </div>
            <div>
              <dt>Описание</dt>
              <dd>{displayOrDash(problem.description)}</dd>
            </div>
            <div>
              <dt>Решение</dt>
              <dd>{displayOrDash(problem.solutionDescription)}</dd>
            </div>
            <div>
              <dt>Ответственный</dt>
              <dd>{displayOrDash(problem.ownerEmployeeId)}</dd>
            </div>
            <div>
              <dt>Клиент</dt>
              <dd>{displayOrDash(problem.clientId)}</dd>
            </div>
            <div>
              <dt>Система</dt>
              <dd>{displayOrDash(problem.systemId)}</dd>
            </div>
            <div>
              <dt>Создана</dt>
              <dd>{formatDateTime(problem.createdAt)}</dd>
            </div>
            <div>
              <dt>Версия</dt>
              <dd>{displayOrDash(problem.version)}</dd>
            </div>
          </dl>

          <section className="sup-sd-links" aria-labelledby="service-desk-links-title">
            <h3 className="sup-sd-section-title" id="service-desk-links-title">
              Связи источника и решения
            </h3>
            <p className="sup-sd-note">
              Каждая проблема может иметь не более одной связи источника и одной связи решения. Сервер
              заменяет связь атомарно и освобождает объект у прежней проблемы. Эта семантика
              отображается только для чтения.
            </p>
            <div className="sup-sd-link-grid">
              <LinkCard linkKind="source" link={problem.source} />
              <LinkCard linkKind="solution" link={problem.solution} />
            </div>
            {canUpdate ? (
              <form className="sup-sd-action" onSubmit={submitLink} aria-label="Изменить связь проблемы">
                <p className="sup-sd-action__hint">
                  Одна замена за раз: выберите вид связи, тип объекта и идентификатор.
                </p>
                <div className="sup-sd-action__row">
                  <label className="sup-sd-field" htmlFor="service-desk-link-kind">
                    <span className="sup-sd-field__label">Вид связи</span>
                    <select
                      className="sup-sd-select"
                      id="service-desk-link-kind"
                      value={linkKind}
                      onChange={(event) => setLinkKind(event.currentTarget.value as ProblemLinkKind)}
                    >
                      <option value="source">Источник</option>
                      <option value="solution">Решение</option>
                    </select>
                  </label>
                  <label className="sup-sd-field" htmlFor="service-desk-object-kind">
                    <span className="sup-sd-field__label">Тип объекта</span>
                    <select
                      className="sup-sd-select"
                      id="service-desk-object-kind"
                      value={objectKind}
                      onChange={(event) =>
                        setObjectKind(event.currentTarget.value as ProblemLinkObjectKind)
                      }
                    >
                      {PROBLEM_LINK_OBJECT_OPTIONS.map((option) => (
                        <option key={option.value} value={option.value}>
                          {option.label}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="sup-sd-field" htmlFor="service-desk-object-id">
                    <span className="sup-sd-field__label">Идентификатор объекта</span>
                    <input
                      className="sup-sd-input"
                      id="service-desk-object-id"
                      type="text"
                      value={objectId}
                      autoComplete="off"
                      onChange={(event) => setObjectId(event.currentTarget.value)}
                    />
                  </label>
                  <button
                    type="submit"
                    className="sup-button sup-button--secondary"
                    disabled={linkMutation.isPending}
                  >
                    {linkMutation.isPending ? "Сохранение…" : "Связать"}
                  </button>
                </div>
              </form>
            ) : (
              <p className="sup-sd-note">Изменение связей недоступно для вашей учётной записи.</p>
            )}
            {linkRefusal !== null ? <RefusalBlock refusal={linkRefusal} /> : null}
            {linkMessage !== null ? (
              <p className="sup-sd-success" role="status" aria-live="polite">
                {linkMessage}
              </p>
            ) : null}
          </section>

          <section className="sup-sd-action" aria-labelledby="service-desk-status-title">
            <h3 className="sup-sd-section-title" id="service-desk-status-title">
              Изменение статуса
            </h3>
            <form onSubmit={submitStatus} noValidate>
              <div className="sup-sd-action__row">
                <label className="sup-sd-field" htmlFor="service-desk-status-action">
                  <span className="sup-sd-field__label">Новый статус</span>
                  <select
                    className="sup-sd-select"
                    id="service-desk-status-action"
                    value={statusSelection}
                    disabled={!canUpdate || statusMutation.isPending}
                    onChange={(event) =>
                      setStatusSelection(event.currentTarget.value as ProblemStatus)
                    }
                  >
                    {PROBLEM_STATUS_OPTIONS.map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                </label>
                <button
                  type="submit"
                  className="sup-button sup-button--primary"
                  disabled={
                    !canUpdate ||
                    statusMutation.isPending ||
                    statusSelection === "" ||
                    statusSelection === problem.status
                  }
                >
                  {statusMutation.isPending ? "Сохранение…" : "Изменить статус"}
                </button>
              </div>
            </form>
            <p className="sup-sd-action__hint">
              Изменение выполняется с If-Match версией и ключом идемпотентности; при отказе сервера
              прежний статус восстанавливается.
            </p>
            {!canUpdate ? <RefusalBlock refusal={refusalFor("update")} /> : null}
            {statusRefusal !== null ? <RefusalBlock refusal={statusRefusal} /> : null}
            {statusMessage !== null ? (
              <p className="sup-sd-success" role="status" aria-live="polite">
                {statusMessage}
              </p>
            ) : null}
          </section>
        </>
      ) : null}
    </article>
  );
}

function LinkCard({
  linkKind,
  link,
}: {
  readonly linkKind: ProblemLinkKind;
  readonly link: ProblemLinkView | undefined;
}) {
  return (
    <div className="sup-sd-link-card">
      <h4 className="sup-sd-link-card__title">{problemLinkKindLabel(linkKind)}</h4>
      {link === undefined ? (
        <p className="sup-sd-note">{SERVICE_DESK_MESSAGES.emptyLinks}</p>
      ) : (
        <dl>
          <div>
            <dt>Тип объекта</dt>
            <dd>{linkObjectKindLabel(link.objectKind)}</dd>
          </div>
          <div>
            <dt>Идентификатор</dt>
            <dd>{link.objectId}</dd>
          </div>
          <div>
            <dt>Связан</dt>
            <dd>{formatDateTime(link.linkedAt)}</dd>
          </div>
        </dl>
      )}
    </div>
  );
}

function RefusalBlock({ refusal }: { readonly refusal: ServiceDeskRefusal }) {
  return (
    <p className="sup-sd-refusal" role="alert">
      <span className="sup-sd-refusal__code">{refusal.code}</span>
      <span>{refusal.message}</span>
    </p>
  );
}
