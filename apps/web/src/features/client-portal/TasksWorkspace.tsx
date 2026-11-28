// START_CONTRACT: Client tasks workspace
/**
 * The client journal uses the five canonical columns and the creation form accepts only the
 * client-permitted fields. Employer, client employee, author and initiator are injected from the
 * resolved scope and server defaults; the form never offers them. Server refusals stay typed and
 * field-scoped.
 */
import { useId, useRef, useState, type FormEvent, type RefObject } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Badge, Button } from "@sup/web/shell";
import type { ClientPortalApi } from "./api";
import {
  CLIENT_TASK_COLUMNS,
  CLIENT_TASK_DESCRIPTION_MAX,
  CLIENT_TASK_JOURNAL_TITLE,
  CLIENT_TASK_NAME_MAX,
  CLIENT_TASK_PAGE_SIZE,
  CLIENT_TASK_SOURCE_LINK_MAX,
  EMPTY_CLIENT_TASK_DRAFT,
  buildClientTaskRequest,
  defaultTaskSystemId,
  projectClientTaskOptions,
  projectClientTaskRow,
  projectVisibleRows,
  validateClientTaskDraft,
  type ClientPortalAuditEvent,
  type ClientPortalRoute,
  type ClientPortalScope,
  type ClientTaskCreateInput,
  type ClientTaskCreationOptions,
  type ClientTaskDraft,
  type ClientTaskDraftErrors,
  type ClientTaskRow,
} from "./model";
import { ClientDetail, ClientTable, PortalStateMessage, useDetailFocus } from "./ui";

export interface TasksWorkspaceProps {
  readonly api: ClientPortalApi;
  readonly scope: ClientPortalScope;
  readonly route: ClientPortalRoute;
  readonly onNavigate: (route: ClientPortalRoute) => void;
  readonly onAudit?: ((event: ClientPortalAuditEvent) => void) | undefined;
}

interface TaskOptionsResolution {
  readonly kind: "pending" | "error" | "forbidden" | "ok";
  readonly options: ClientTaskCreationOptions | null;
  readonly retry: () => void;
}

function useTaskCreationOptions(api: ClientPortalApi, scope: ClientPortalScope, enabled: boolean): TaskOptionsResolution {
  const query = useQuery({
    queryKey: ["client-portal", scope.employerId, scope.clientEmployeeId, "task-options"],
    queryFn: () => api.loadTaskCreationOptions({ scope }),
    enabled,
  });
  if (query.isPending) return { kind: "pending", options: null, retry: () => { void query.refetch(); } };
  if (query.isError) return { kind: "error", options: null, retry: () => { void query.refetch(); } };
  if (!query.data || query.data.kind !== "ok") {
    return { kind: "forbidden", options: null, retry: () => { void query.refetch(); } };
  }
  const resolved = projectClientTaskOptions(scope, query.data.entity);
  if (resolved.kind !== "ok") return { kind: "forbidden", options: null, retry: () => { void query.refetch(); } };
  return { kind: "ok", options: resolved.options, retry: () => { void query.refetch(); } };
}

// START_CONTRACT: TasksWorkspace
export function TasksWorkspace({ api, scope, route, onNavigate }: TasksWorkspaceProps) {
  const creating = route.creating;
  const { detailRef, masterRef } = useDetailFocus(creating ? "new" : null);
  const optionsResolution = useTaskCreationOptions(api, scope, creating);

  if (creating) {
    return (
      <ClientDetail
        heading="Новая задача"
        workspace="tasks"
        entityId="new"
        isBusy={false}
        onNavigate={onNavigate}
        detailRef={detailRef}
      >
        <TaskCreatePage api={api} scope={scope} optionsResolution={optionsResolution} />
      </ClientDetail>
    );
  }

  return <TaskJournal api={api} scope={scope} onNavigate={onNavigate} masterRef={masterRef} />;
}
// END_CONTRACT: TasksWorkspace

interface TaskJournalProps {
  readonly api: ClientPortalApi;
  readonly scope: ClientPortalScope;
  readonly onNavigate: (route: ClientPortalRoute) => void;
  readonly masterRef: RefObject<HTMLHeadingElement | null>;
}

function TaskJournal({ api, scope, onNavigate, masterRef }: TaskJournalProps) {
  const headingId = useId();
  const [page, setPage] = useState(1);
  const query = useQuery({
    queryKey: ["client-portal", scope.employerId, scope.clientEmployeeId, "tasks", page, CLIENT_TASK_PAGE_SIZE],
    queryFn: () => api.listTasks({ scope, page, pageSize: CLIENT_TASK_PAGE_SIZE }),
  });
  const rows = projectVisibleRows(scope, query.data?.rows, projectClientTaskRow);
  const total = query.data?.total ?? 0;
  const lastPage = Math.max(1, Math.ceil(total / CLIENT_TASK_PAGE_SIZE));
  const from = total === 0 ? 0 : (page - 1) * CLIENT_TASK_PAGE_SIZE + 1;
  const to = Math.min(page * CLIENT_TASK_PAGE_SIZE, total);

  return (
    <section className="sup-client-master" aria-labelledby={headingId}>
      <div className="sup-client-master__bar">
        <h2 id={headingId} ref={masterRef} className="sup-client-section-title" tabIndex={-1}>
          {CLIENT_TASK_JOURNAL_TITLE}
        </h2>
        {scope.canCreateTask ? (
          <a
            className="sup-button sup-button--primary"
            href="#/client/tasks/new"
            onClick={(event) => {
              event.preventDefault();
              onNavigate({ workspace: "tasks", entityId: null, creating: true });
            }}
          >
            Создать задачу
          </a>
        ) : (
          <>
            <button type="button" className="sup-button sup-button--secondary" disabled aria-describedby={`${headingId}-create-note`}>
              Создать задачу
            </button>
            <p id={`${headingId}-create-note`} className="sup-client-note">
              Создание задач недоступно: у учётной записи нет разрешения task:create. Обратитесь к администратору.
            </p>
          </>
        )}
      </div>

      {query.isPending ? <p className="sup-client-state" role="status">Загрузка задач…</p> : null}
      {!query.isPending && query.isError ? (
        <div className="sup-client-state sup-client-state--error" role="alert">
          <p>Не удалось загрузить задачи.</p>
          <Button variant="secondary" onClick={() => { void query.refetch(); }}>Повторить</Button>
        </div>
      ) : null}
      {!query.isPending && !query.isError ? (
        <>
          <ClientTable
            caption="Журнал задач клиента"
            columns={CLIENT_TASK_COLUMNS}
            rows={rows}
            emptyMessage="Задач пока нет."
          />
          <nav className="sup-client-pagination" aria-label="Постраничная навигация задач">
            <Button
              variant="secondary"
              disabled={page <= 1}
              onClick={() => setPage((current) => Math.max(1, current - 1))}
              ariaLabel="Предыдущая страница"
            >
              Назад
            </Button>
            <p role="status">Записи {from}–{to} из {total}</p>
            <Button
              variant="secondary"
              disabled={page >= lastPage}
              onClick={() => setPage((current) => current + 1)}
              ariaLabel="Следующая страница"
            >
              Вперёд
            </Button>
          </nav>
        </>
      ) : null}
    </section>
  );
}

interface TaskCreatePageProps {
  readonly api: ClientPortalApi;
  readonly scope: ClientPortalScope;
  readonly optionsResolution: TaskOptionsResolution;
}

function TaskCreatePage({ api, scope, optionsResolution }: TaskCreatePageProps) {
  if (optionsResolution.kind === "pending") return <PortalStateMessage kind="loading" message="Подготовка формы…" />;
  if (optionsResolution.kind === "error") {
    return <PortalStateMessage kind="error" message="Не удалось получить параметры создания задачи." onRetry={optionsResolution.retry} />;
  }
  if (optionsResolution.kind === "forbidden" || !optionsResolution.options) {
    return (
      <PortalStateMessage
        kind="forbidden"
        message="Создание задачи недоступно для текущей области клиента."
        code="CLIENTPORTAL_POLICY_VIOLATION"
      />
    );
  }
  return <TaskCreateForm api={api} scope={scope} options={optionsResolution.options} />;
}

interface TaskCreateFormProps {
  readonly api: ClientPortalApi;
  readonly scope: ClientPortalScope;
  readonly options: ClientTaskCreationOptions;
}

function TaskCreateForm({ api, scope, options }: TaskCreateFormProps) {
  const formId = useId();
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState<ClientTaskDraft>(() => ({
    ...EMPTY_CLIENT_TASK_DRAFT,
    systemId: defaultTaskSystemId(options),
  }));
  const [fieldErrors, setFieldErrors] = useState<ClientTaskDraftErrors>({});
  const [serverError, setServerError] = useState<{ readonly message: string; readonly code: string } | null>(null);
  const [createdTask, setCreatedTask] = useState<ClientTaskRow | null>(null);
  const [createdFallback, setCreatedFallback] = useState(false);
  const alertRef = useRef<HTMLDivElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const systemRef = useRef<HTMLSelectElement>(null);
  const dateRef = useRef<HTMLInputElement>(null);
  const sourceRef = useRef<HTMLInputElement>(null);
  const descriptionRef = useRef<HTMLTextAreaElement>(null);

  const mutation = useMutation({
    mutationFn: (request: ClientTaskCreateInput) => api.createTask(request),
    onSuccess: (outcome) => {
      if (!outcome.ok) {
        setServerError({ message: outcome.message, code: outcome.code });
        setFieldErrors(outcome.fieldErrors ?? {});
        requestAnimationFrame(() => alertRef.current?.focus());
        return;
      }
      const projected = projectClientTaskRow(outcome.task);
      setCreatedTask(projected);
      setCreatedFallback(projected === null);
      setServerError(null);
      setFieldErrors({});
      setDraft({ ...EMPTY_CLIENT_TASK_DRAFT, systemId: defaultTaskSystemId(options) });
      void queryClient.invalidateQueries({ queryKey: ["client-portal"] });
    },
    onError: () => {
      setServerError({ message: "Не удалось отправить задачу. Повторите попытку.", code: "CLIENTPORTAL_POLICY_VIOLATION" });
      requestAnimationFrame(() => alertRef.current?.focus());
    },
  });

  const selectedSystem = options.systems.find((system) => system.id === draft.systemId);

  function update<K extends keyof ClientTaskDraft>(field: K, value: ClientTaskDraft[K]) {
    setDraft((current) => ({ ...current, [field]: value }));
  }

  function focusFirstError(errors: ClientTaskDraftErrors) {
    if (errors.name) nameRef.current?.focus();
    else if (errors.systemId) systemRef.current?.focus();
    else if (errors.requiredDate) dateRef.current?.focus();
    else if (errors.sourceLink) sourceRef.current?.focus();
    else if (errors.description) descriptionRef.current?.focus();
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setServerError(null);
    setCreatedTask(null);
    setCreatedFallback(false);
    const errors = validateClientTaskDraft(draft, options.systems);
    setFieldErrors(errors);
    if (Object.keys(errors).length > 0) {
      focusFirstError(errors);
      return;
    }
    mutation.mutate(buildClientTaskRequest(scope, options, draft));
  }

  const automaticNoteId = `${formId}-automatic`;
  const systemHintId = `${formId}-system-hint`;

  return (
    <form className="sup-client-form" onSubmit={handleSubmit} noValidate aria-label="Создание задачи">
      <p id={automaticNoteId} className="sup-client-note">
        Организация, автор и инициатор определяются автоматически по вашему клиентскому профилю и недоступны для изменения.
      </p>

      <div className="sup-client-form__grid">
        <p className="sup-client-form__field">
          <label htmlFor={`${formId}-employer`}>Заказчик</label>
          <input id={`${formId}-employer`} value="Ваша организация" disabled aria-describedby={automaticNoteId} readOnly />
        </p>
        <p className="sup-client-form__field">
          <label htmlFor={`${formId}-author`}>Автор</label>
          <input id={`${formId}-author`} value="Текущий сотрудник клиента" disabled aria-describedby={automaticNoteId} readOnly />
        </p>
        <p className="sup-client-form__field">
          <label htmlFor={`${formId}-initiator`}>Инициатор</label>
          <input id={`${formId}-initiator`} value="Текущий сотрудник клиента" disabled aria-describedby={automaticNoteId} readOnly />
        </p>
        <p className="sup-client-form__field">
          <label htmlFor={`${formId}-status`}>Статус</label>
          <input id={`${formId}-status`} value="Черновик" disabled aria-describedby={automaticNoteId} readOnly />
        </p>

        <p className="sup-client-form__field">
          <label htmlFor={`${formId}-system`}>Система</label>
          <select
            id={`${formId}-system`}
            ref={systemRef}
            value={draft.systemId}
            aria-describedby={systemHintId}
            aria-invalid={fieldErrors.systemId ? "true" : undefined}
            aria-errormessage={fieldErrors.systemId ? `${formId}-system-error` : undefined}
            onChange={(event) => update("systemId", event.currentTarget.value)}
          >
            <option value="">Не выбрана</option>
            {options.systems.map((system) => (
              <option key={system.id} value={system.id}>{system.label}</option>
            ))}
          </select>
          <span id={systemHintId} className="sup-client-hint">
            {selectedSystem?.projectLabel ? `Проект: ${selectedSystem.projectLabel}` : "Проект определяется по выбранной системе."}
          </span>
          {fieldErrors.systemId ? <span id={`${formId}-system-error`} className="sup-client-field-error">{fieldErrors.systemId}</span> : null}
        </p>

        <p className="sup-client-form__field">
          <label htmlFor={`${formId}-required-date`}>Требуемая дата</label>
          <input
            id={`${formId}-required-date`}
            ref={dateRef}
            type="date"
            value={draft.requiredDate}
            aria-invalid={fieldErrors.requiredDate ? "true" : undefined}
            aria-errormessage={fieldErrors.requiredDate ? `${formId}-required-date-error` : undefined}
            onChange={(event) => update("requiredDate", event.currentTarget.value)}
          />
          {fieldErrors.requiredDate ? <span id={`${formId}-required-date-error`} className="sup-client-field-error">{fieldErrors.requiredDate}</span> : null}
        </p>

        <p className="sup-client-form__field sup-client-form__field--wide">
          <label htmlFor={`${formId}-name`}>Краткое описание</label>
          <input
            id={`${formId}-name`}
            ref={nameRef}
            value={draft.name}
            maxLength={CLIENT_TASK_NAME_MAX}
            required
            aria-required="true"
            aria-invalid={fieldErrors.name ? "true" : undefined}
            aria-errormessage={fieldErrors.name ? `${formId}-name-error` : undefined}
            onChange={(event) => update("name", event.currentTarget.value)}
          />
          <span className="sup-client-hint">Не более {CLIENT_TASK_NAME_MAX} символов.</span>
          {fieldErrors.name ? <span id={`${formId}-name-error`} className="sup-client-field-error">{fieldErrors.name}</span> : null}
        </p>

        <p className="sup-client-form__field sup-client-form__field--wide">
          <label htmlFor={`${formId}-description`}>Описание проблемы</label>
          <textarea
            id={`${formId}-description`}
            ref={descriptionRef}
            value={draft.description}
            rows={6}
            maxLength={CLIENT_TASK_DESCRIPTION_MAX}
            aria-invalid={fieldErrors.description ? "true" : undefined}
            aria-errormessage={fieldErrors.description ? `${formId}-description-error` : undefined}
            onChange={(event) => update("description", event.currentTarget.value)}
          />
          {fieldErrors.description ? <span id={`${formId}-description-error`} className="sup-client-field-error">{fieldErrors.description}</span> : null}
        </p>

        <p className="sup-client-form__field sup-client-form__field--wide">
          <label htmlFor={`${formId}-source`}>Ссылка на источник</label>
          <input
            id={`${formId}-source`}
            ref={sourceRef}
            value={draft.sourceLink}
            maxLength={CLIENT_TASK_SOURCE_LINK_MAX}
            aria-invalid={fieldErrors.sourceLink ? "true" : undefined}
            aria-errormessage={fieldErrors.sourceLink ? `${formId}-source-error` : undefined}
            onChange={(event) => update("sourceLink", event.currentTarget.value)}
          />
          <span className="sup-client-hint">Необязательное поле, не более {CLIENT_TASK_SOURCE_LINK_MAX} символов.</span>
          {fieldErrors.sourceLink ? <span id={`${formId}-source-error`} className="sup-client-field-error">{fieldErrors.sourceLink}</span> : null}
        </p>
      </div>

      {serverError ? (
        <div className="sup-client-state sup-client-state--error" role="alert" tabIndex={-1} ref={alertRef}>
          <p>{serverError.message}</p>
          <code className="sup-client-state__code">{serverError.code}</code>
        </div>
      ) : null}

      {createdTask || createdFallback ? (
        <div className="sup-client-state" role="status">
          <p>{createdTask ? `Задача создана: № ${createdTask.number}.` : "Задача создана."}</p>
        </div>
      ) : null}

      <div className="sup-client-form__actions">
        <Button type="submit" variant="primary" disabled={mutation.isPending}>
          {mutation.isPending ? "Сохранение…" : "Создать задачу"}
        </Button>
        <Badge tone="info">Область: ваша организация</Badge>
      </div>
    </form>
  );
}
