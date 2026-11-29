// START_CONTRACT: AuditPanel
/**
 * Read-only audit trail with bounded filters and a detail region. The `before`/`after` snapshots
 * from M-054 are deliberately never rendered: the detail states that the change body is withheld,
 * so passwords, tokens, hashes and internal payloads cannot leak through the audit screen.
 */
import { useId, useMemo, useState } from "react";
import { QueryClientProvider, useQuery } from "@tanstack/react-query";
import type { QueryClient } from "@tanstack/react-query";
import { Badge, Button } from "@sup/web/shell";
import {
  ADMIN_AUDIT_ACTIONS,
  ADMIN_AUDIT_OUTCOMES,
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
  createAdminQueryClient,
  describeAuditEntry,
  formatAdminDateTime,
  isBoundedErrorCode,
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

function AuditPanelBody({ api }: AuditPanelProps) {
  const actionId = useId();
  const outcomeId = useId();
  const targetId = useId();
  const [action, setAction] = useState<"all" | AdminAuditAction>("all");
  const [outcome, setOutcome] = useState<"all" | AdminAuditOutcome>("all");
  const [targetKind, setTargetKind] = useState<"all" | AdminAuditTargetKind>("all");
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const validation = useMemo(
    () =>
      validateAuditFilter({
        ...(action === "all" ? {} : { action }),
        ...(outcome === "all" ? {} : { outcome }),
        ...(targetKind === "all" ? {} : { targetKind }),
      }),
    [action, outcome, targetKind],
  );

  const auditQuery = useQuery({
    queryKey: [
      ...ADMIN_QUERY_ROOT,
      "audit",
      validation.ok ? validation.filter : "invalid",
    ],
    queryFn: () => api.listAudit(validation.ok ? validation.filter : undefined),
    enabled: validation.ok,
    retry: false,
    staleTime: 0,
    refetchOnWindowFocus: false,
  });

  const entries = auditQuery.data ?? [];
  const selected = selectedId === null ? null : entries.find((entry) => entry.id === selectedId) ?? null;

  const announce = !validation.ok
    ? "Фильтр аудита отклонён."
    : auditQuery.isPending
      ? "Загрузка журнала аудита."
      : auditQuery.isError
        ? "Не удалось загрузить журнал аудита."
        : `Записей аудита: ${entries.length}.`;

  function openDetail(entry: AdminAuditEntry): void {
    setSelectedId(entry.id);
  }

  return (
    <section className="sup-admin__section" aria-labelledby="admin-audit-title">
      <div className="sup-admin__section-header">
        <h2 id="admin-audit-title" className="sup-admin__section-title">
          Журнал аудита
        </h2>
        <p className="sup-admin__count">
          {auditQuery.data === undefined ? "Загрузка…" : `Записей: ${auditQuery.data.length}`}
        </p>
      </div>
      <p className="sup-admin__hint">
        Журнал доступен только для чтения. Состав изменения (значения до и после) не отображается, чтобы не
        раскрывать пароли, токены, хеши и внутренние данные.
      </p>

      <p className="sup-admin__announce" role="status" aria-live="polite">
        {announce}
      </p>

      <div className="sup-admin__filters" role="group" aria-label="Фильтры журнала аудита">
        <div className="sup-admin__field">
          <label className="sup-admin__label" htmlFor={actionId}>
            Действие
          </label>
          <select
            id={actionId}
            className="sup-admin__select"
            value={action}
            onChange={(event) => setAction(event.target.value as "all" | AdminAuditAction)}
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
            onChange={(event) => setOutcome(event.target.value as "all" | AdminAuditOutcome)}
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
          <label className="sup-admin__label" htmlFor={targetId}>
            Тип объекта
          </label>
          <select
            id={targetId}
            className="sup-admin__select"
            value={targetKind}
            onChange={(event) => setTargetKind(event.target.value as "all" | AdminAuditTargetKind)}
          >
            <option value="all">Все объекты</option>
            {ADMIN_AUDIT_TARGET_KINDS.map((value) => (
              <option key={value} value={value}>
                {ADMIN_AUDIT_TARGET_LABELS[value]}
              </option>
            ))}
          </select>
        </div>
      </div>

      {!validation.ok ? (
        <div className="sup-admin__state sup-admin__state--error" role="alert">
          <p>{validation.message}</p>
          <code className="sup-admin__code">{validation.code}</code>
        </div>
      ) : null}

      {validation.ok && auditQuery.isPending ? (
        <p className="sup-admin__state">Загрузка журнала аудита…</p>
      ) : null}

      {validation.ok && auditQuery.isError ? (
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

      {validation.ok && auditQuery.data !== undefined && entries.length === 0 ? (
        <p className="sup-admin__state">Записи аудита не найдены. Измените фильтры и повторите поиск.</p>
      ) : null}

      {validation.ok && entries.length > 0 ? (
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
                <th scope="col">Код ошибки</th>
                <th scope="col">Детали</th>
              </tr>
            </thead>
            <tbody>
              {entries.map((entry) => (
                <tr key={entry.id} className="sup-admin__row">
                  <th scope="row" className="sup-admin__numeric">
                    {formatAdminDateTime(entry.at)}
                  </th>
                  <td>{ADMIN_AUDIT_ACTION_LABELS[entry.action]}</td>
                  <td>
                    <Badge tone={entry.outcome === "failure" ? "warning" : "success"}>
                      {ADMIN_AUDIT_OUTCOME_LABELS[entry.outcome]}
                    </Badge>
                  </td>
                  <td>
                    {ADMIN_AUDIT_TARGET_LABELS[entry.targetKind]} · {entry.targetId}
                  </td>
                  <td>
                    {entry.actorKind === "client" ? "Клиент" : "Сотрудник"} · {entry.actorId}
                  </td>
                  <td className="sup-admin__numeric">{isBoundedErrorCode(entry.errorCode)}</td>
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
            <dd>{formatAdminDateTime(selected.at)}</dd>
            <dt>Действие</dt>
            <dd>{ADMIN_AUDIT_ACTION_LABELS[selected.action]}</dd>
            <dt>Результат</dt>
            <dd>{ADMIN_AUDIT_OUTCOME_LABELS[selected.outcome]}</dd>
            <dt>Объект</dt>
            <dd>
              {ADMIN_AUDIT_TARGET_LABELS[selected.targetKind]} · {selected.targetId}
            </dd>
            <dt>Инициатор</dt>
            <dd>
              {selected.actorKind === "client" ? "Клиент" : "Сотрудник"} · {selected.actorId}
            </dd>
            <dt>Корреляция</dt>
            <dd>{selected.correlationId}</dd>
            <dt>Код ошибки</dt>
            <dd>{isBoundedErrorCode(selected.errorCode)}</dd>
            <dt>Состав изменения</dt>
            <dd>Скрыт: значения до и после не отображаются.</dd>
          </dl>
        </section>
      )}
    </section>
  );
}
// END_CONTRACT: AuditPanel
