// START_CONTRACT: AuditPanel
/**
 * Read-only administration audit trail backed by GET /api/v1/admin/audit (M-072). The server projects a
 * payload-free row, so this panel renders only bounded metadata: no before/after snapshot, reason text,
 * secret, hash or error payload can reach the DOM. Filters, pagination and the empty/refusal states are
 * fully driven by the injected AdminApi; the browser never calls fetch itself.
 */
import { useId, useMemo, useState } from "react";
import { QueryClientProvider, useQuery } from "@tanstack/react-query";
import type { QueryClient } from "@tanstack/react-query";
import { Badge, Button } from "@sup/web/shell";
import {
  ADMIN_AUDIT_ACTIONS,
  ADMIN_AUDIT_OUTCOMES,
  ADMIN_AUDIT_PAGE_SIZE,
  ADMIN_AUDIT_TARGET_KINDS,
  presentAdminError,
  type AdminApi,
  type AdminAuditAction,
  type AdminAuditEntry,
  type AdminAuditOutcome,
  type AdminAuditTargetKind,
} from "./api";
import {
  ADMIN_AUDIT_ACTION_LABELS,
  ADMIN_AUDIT_OUTCOME_LABELS,
  ADMIN_AUDIT_TARGET_LABELS,
  ADMIN_QUERY_ROOT,
  auditActionLabel,
  auditTargetLabel,
  createAdminQueryClient,
  describeAuditEntry,
  formatAdminDateTime,
  validateAuditFilter,
} from "./model";

export interface AuditPanelProps {
  readonly api: AdminApi;
  readonly queryClient?: QueryClient | undefined;
  /** Defence in depth: the workspace already gates the screen on user:manage. */
  readonly canManage: boolean;
}

export function AuditPanel(props: AuditPanelProps) {
  const [fallbackClient] = useState(() => createAdminQueryClient());
  return (
    <QueryClientProvider client={props.queryClient ?? fallbackClient}>
      <AuditPanelBody {...props} />
    </QueryClientProvider>
  );
}

function AuditPanelBody({ api, canManage }: AuditPanelProps) {
  const actionId = useId();
  const outcomeId = useId();
  const targetKindId = useId();
  const targetIdId = useId();
  const actorIdId = useId();
  const fromId = useId();
  const toId = useId();
  const [action, setAction] = useState<"all" | AdminAuditAction>("all");
  const [outcome, setOutcome] = useState<"all" | AdminAuditOutcome>("all");
  const [targetKind, setTargetKind] = useState<"all" | AdminAuditTargetKind>("all");
  const [targetId, setTargetId] = useState("");
  const [actorId, setActorId] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [offset, setOffset] = useState(0);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const validation = useMemo(
    () =>
      validateAuditFilter({
        ...(action === "all" ? {} : { action }),
        ...(outcome === "all" ? {} : { outcome }),
        ...(targetKind === "all" ? {} : { targetKind }),
        ...(targetId.trim().length === 0 ? {} : { targetId }),
        ...(actorId.trim().length === 0 ? {} : { actorId }),
        ...(from.length === 0 ? {} : { from }),
        ...(to.length === 0 ? {} : { to }),
        limit: ADMIN_AUDIT_PAGE_SIZE,
        offset,
      }),
    [action, outcome, targetKind, targetId, actorId, from, to, offset],
  );

  const auditQuery = useQuery({
    queryKey: [
      ...ADMIN_QUERY_ROOT,
      "audit",
      validation.ok ? validation.filter : "invalid",
    ],
    queryFn: () => api.listAudit(validation.ok ? validation.filter : undefined),
    enabled: validation.ok && canManage,
    retry: false,
    staleTime: 0,
    refetchOnWindowFocus: false,
  });

  const page = auditQuery.data;
  const entries = page?.rows ?? [];
  const total = page?.total ?? 0;
  const selected =
    selectedId === null ? null : entries.find((entry) => entry.id === selectedId) ?? null;

  const announce = !canManage
    ? "Журнал аудита недоступен: нет права user:manage."
    : !validation.ok
      ? "Фильтр аудита отклонён."
      : auditQuery.isPending
        ? "Загрузка журнала аудита."
        : auditQuery.isError
          ? "Не удалось загрузить журнал аудита."
          : `Записей аудита: ${String(total)}.`;

  function resetPage(): void {
    setOffset(0);
    setSelectedId(null);
  }

  function openDetail(entry: AdminAuditEntry): void {
    setSelectedId(entry.id);
  }

  const hasPrevious = offset > 0;
  const hasNext = page !== undefined && offset + entries.length < total;

  return (
    <section className="sup-admin__section" aria-labelledby="admin-audit-title">
      <div className="sup-admin__section-header">
        <h2 id="admin-audit-title" className="sup-admin__section-title">
          Журнал аудита
        </h2>
        <p className="sup-admin__count">
          {page === undefined ? "Загрузка…" : `Записей: ${String(total)}`}
        </p>
      </div>
      <p className="sup-admin__hint">
        Журнал доступен только для чтения. Сервер возвращает только метаданные записи: состав изменения
        (значения до и после), текст причины, пароли, токены и хеши в ответ не попадают.
      </p>

      <p className="sup-admin__announce" role="status" aria-live="polite">
        {announce}
      </p>

      {!canManage ? (
        <div className="sup-admin__state sup-admin__state--error" role="alert">
          <p>Раздел администрирования доступен только администратору с правом user:manage.</p>
          <code className="sup-admin__code">ADMINWORKSPACE_POLICY_VIOLATION</code>
        </div>
      ) : null}

      <div className="sup-admin__filters" role="group" aria-label="Фильтры журнала аудита">
        <div className="sup-admin__field">
          <label className="sup-admin__label" htmlFor={actionId}>
            Действие
          </label>
          <select
            id={actionId}
            className="sup-admin__select"
            value={action}
            onChange={(event) => {
              setAction(event.target.value as "all" | AdminAuditAction);
              resetPage();
            }}
          >
            <option value="all">Все действия</option>
            {ADMIN_AUDIT_ACTIONS.map((value) => (
              <option key={value} value={value}>
                {ADMIN_AUDIT_ACTION_LABELS[value]}
              </option>
            ))}
          </select>
        </div>
        <div className="sup-admin__field">
          <label className="sup-admin__label" htmlFor={outcomeId}>
            Результат
          </label>
          <select
            id={outcomeId}
            className="sup-admin__select"
            value={outcome}
            onChange={(event) => {
              setOutcome(event.target.value as "all" | AdminAuditOutcome);
              resetPage();
            }}
          >
            <option value="all">Все результаты</option>
            {ADMIN_AUDIT_OUTCOMES.map((value) => (
              <option key={value} value={value}>
                {ADMIN_AUDIT_OUTCOME_LABELS[value]}
              </option>
            ))}
          </select>
        </div>
        <div className="sup-admin__field">
          <label className="sup-admin__label" htmlFor={targetKindId}>
            Тип объекта
          </label>
          <select
            id={targetKindId}
            className="sup-admin__select"
            value={targetKind}
            onChange={(event) => {
              setTargetKind(event.target.value as "all" | AdminAuditTargetKind);
              resetPage();
            }}
          >
            <option value="all">Все объекты</option>
            {ADMIN_AUDIT_TARGET_KINDS.map((value) => (
              <option key={value} value={value}>
                {ADMIN_AUDIT_TARGET_LABELS[value]}
              </option>
            ))}
          </select>
        </div>
        <div className="sup-admin__field">
          <label className="sup-admin__label" htmlFor={targetIdId}>
            Идентификатор объекта
          </label>
          <input
            id={targetIdId}
            className="sup-admin__input"
            type="text"
            value={targetId}
            maxLength={200}
            placeholder="Например, job-run"
            onChange={(event) => {
              setTargetId(event.target.value);
              resetPage();
            }}
          />
        </div>
        <div className="sup-admin__field">
          <label className="sup-admin__label" htmlFor={actorIdId}>
            Инициатор (ID)
          </label>
          <input
            id={actorIdId}
            className="sup-admin__input"
            type="text"
            value={actorId}
            maxLength={200}
            placeholder="Идентификатор сотрудника"
            onChange={(event) => {
              setActorId(event.target.value);
              resetPage();
            }}
          />
        </div>
        <div className="sup-admin__field">
          <label className="sup-admin__label" htmlFor={fromId}>
            С даты
          </label>
          <input
            id={fromId}
            className="sup-admin__input"
            type="date"
            value={from}
            onChange={(event) => {
              setFrom(event.target.value);
              resetPage();
            }}
          />
        </div>
        <div className="sup-admin__field">
          <label className="sup-admin__label" htmlFor={toId}>
            По дату
          </label>
          <input
            id={toId}
            className="sup-admin__input"
            type="date"
            value={to}
            onChange={(event) => {
              setTo(event.target.value);
              resetPage();
            }}
          />
        </div>
      </div>

      {!validation.ok ? (
        <div className="sup-admin__state sup-admin__state--error" role="alert">
          <p>{validation.message}</p>
          <code className="sup-admin__code">{validation.code}</code>
        </div>
      ) : null}

      {validation.ok && canManage && auditQuery.isPending ? (
        <p className="sup-admin__state">Загрузка журнала аудита…</p>
      ) : null}

      {validation.ok && canManage && auditQuery.isError ? (
        <div className="sup-admin__state sup-admin__state--error" role="alert">
          <p>{presentAdminError(auditQuery.error).message}</p>
          <code className="sup-admin__code">{presentAdminError(auditQuery.error).code}</code>
          <p>
            <Button variant="secondary" onClick={() => void auditQuery.refetch()}>
              Повторить
            </Button>
          </p>
        </div>
      ) : null}

      {validation.ok && canManage && page !== undefined && entries.length === 0 ? (
        <p className="sup-admin__state">
          Записи аудита не найдены. Измените фильтры и повторите поиск.
        </p>
      ) : null}

      {validation.ok && canManage && entries.length > 0 ? (
        <div className="sup-admin__table-wrapper">
          <table className="sup-admin__table">
            <caption>Журнал аудита</caption>
            <thead>
              <tr>
                <th scope="col">Время</th>
                <th scope="col">Действие</th>
                <th scope="col">Результат</th>
                <th scope="col">Объект</th>
                <th scope="col">Инициатор</th>
                <th scope="col">Причина</th>
                <th scope="col">Детали</th>
              </tr>
            </thead>
            <tbody>
              {entries.map((entry) => (
                <tr key={entry.id} className="sup-admin__row">
                  <th scope="row" className="sup-admin__numeric">
                    {formatAdminDateTime(entry.occurredAt)}
                  </th>
                  <td>{auditActionLabel(entry.action)}</td>
                  <td>
                    <Badge tone={outcomeTone(entry.outcome)}>
                      {ADMIN_AUDIT_OUTCOME_LABELS[entry.outcome]}
                    </Badge>
                  </td>
                  <td>
                    {auditTargetLabel(entry.targetKind)} · {entry.targetId ?? "—"}
                  </td>
                  <td>{entry.actorId ?? "—"}</td>
                  <td>{entry.reasonPresent ? "указана" : "скрыта"}</td>
                  <td>
                    <div className="sup-admin__actions">
                      <Button
                        variant="secondary"
                        onClick={() => openDetail(entry)}
                        ariaLabel={`Открыть детали записи ${entry.id}`}
                      >
                        Детали
                      </Button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <nav className="sup-admin__actions" aria-label="Постраничный просмотр журнала аудита">
            <Button
              variant="secondary"
              disabled={!hasPrevious}
              onClick={() => {
                setOffset(Math.max(0, offset - ADMIN_AUDIT_PAGE_SIZE));
                setSelectedId(null);
              }}
            >
              Назад
            </Button>
            <span aria-live="polite">
              {`Показаны ${String(offset + 1)}–${String(offset + entries.length)} из ${String(total)}`}
            </span>
            <Button
              variant="secondary"
              disabled={!hasNext}
              onClick={() => {
                setOffset(offset + ADMIN_AUDIT_PAGE_SIZE);
                setSelectedId(null);
              }}
            >
              Дальше
            </Button>
          </nav>
        </div>
      ) : null}

      {selected === null ? null : (
        <section className="sup-admin__detail" aria-labelledby="admin-audit-detail-title">
          <div className="sup-admin__section-header">
            <h3 id="admin-audit-detail-title" className="sup-admin__section-title">
              Детали записи аудита
            </h3>
            <Button variant="ghost" onClick={() => setSelectedId(null)}>
              Закрыть детали
            </Button>
          </div>
          <dl className="sup-admin__detail-list">
            <dt>Сводка</dt>
            <dd>{describeAuditEntry(selected)}</dd>
            <dt>Идентификатор записи</dt>
            <dd>{selected.id}</dd>
            <dt>Время</dt>
            <dd>{formatAdminDateTime(selected.occurredAt)}</dd>
            <dt>Действие</dt>
            <dd>{auditActionLabel(selected.action)}</dd>
            <dt>Результат</dt>
            <dd>{ADMIN_AUDIT_OUTCOME_LABELS[selected.outcome]}</dd>
            <dt>Объект</dt>
            <dd>
              {auditTargetLabel(selected.targetKind)} · {selected.targetId ?? "—"}
            </dd>
            <dt>Инициатор</dt>
            <dd>{selected.actorId ?? "—"}</dd>
            <dt>Причина</dt>
            <dd>{selected.reasonPresent ? "указана (текст не передаётся)" : "скрыта"}</dd>
            <dt>Состав изменения</dt>
            <dd>Сервер не передаёт значения до и после: журнал не содержит полезной нагрузки.</dd>
          </dl>
        </section>
      )}
    </section>
  );
}

function outcomeTone(outcome: AdminAuditOutcome): "success" | "warning" | "neutral" {
  if (outcome === "failure") return "warning";
  if (outcome === "denied") return "neutral";
  return "success";
}
// END_CONTRACT: AuditPanel
