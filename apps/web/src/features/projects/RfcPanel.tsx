// START_CONTRACT: RfcPanel
/**
 * RFC tab of the project detail. It lists the RFCs linked to this project, creates an RFC from
 * the permitted fields and changes an RFC status through the injected API with If-Match and an
 * idempotency key. Every action is gated by the shell permission helpers; a denied action renders
 * a typed refusal and performs no call.
 */
import { useId, useState, type FormEvent } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Badge, type ActorDto } from "@sup/web/shell";
import type { ProjectRecord, ProjectsApi, RfcRecord } from "./api";
import {
  EMPTY_RFC_DRAFT,
  RFC_STATUS_DEFINITIONS,
  buildCreateRfcBody,
  createIdempotencyKey,
  formatDate,
  invalidInputRefusal,
  presentAccessRefusal,
  presentProjectsError,
  resolveRfcActionAccess,
  rfcStatusLabel,
  validateRfcDraft,
  type ProjectsErrorPresentation,
  type ProjectsOptions,
  type RfcCreateDraft,
  type RfcStatus,
} from "./model";
import { ProjectsRefusal } from "./ui";

export interface RfcPanelProps {
  readonly actor: ActorDto | null;
  readonly api: ProjectsApi;
  readonly project: ProjectRecord;
  readonly rfcs: readonly RfcRecord[];
  readonly options: ProjectsOptions | undefined;
  readonly isLoading: boolean;
  readonly error: string | null;
  readonly onRetry: () => void;
}

function rfcTone(status: RfcStatus): "neutral" | "info" | "success" | "warning" {
  if (status === "Закрыт" || status === "Сделан") return "success";
  if (status === "Аннулирован" || status === "Отложен") return "warning";
  if (status === "ВРаботе") return "info";
  return "neutral";
}

export function RfcPanel({
  actor,
  api,
  project,
  rfcs,
  options,
  isLoading,
  error,
  onRetry,
}: RfcPanelProps) {
  const baseId = useId();
  const queryClient = useQueryClient();
  const [refusal, setRefusal] = useState<ProjectsErrorPresentation | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [draft, setDraft] = useState<RfcCreateDraft>(EMPTY_RFC_DRAFT);
  const [pendingCreate, setPendingCreate] = useState(false);
  const [targets, setTargets] = useState<Readonly<Record<string, RfcStatus>>>({});
  const [pendingRfcId, setPendingRfcId] = useState<string | null>(null);
  const systems = options?.systems ?? [];

  function update(patch: Partial<RfcCreateDraft>): void {
    setDraft((current) => ({ ...current, ...patch }));
  }

  function requestCreate(): void {
    const access = resolveRfcActionAccess(actor, "create");
    if (!access.allowed) {
      setRefusal(presentAccessRefusal(access));
      return;
    }
    setRefusal(null);
    setCreateOpen(true);
  }

  async function submitCreate(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (pendingCreate) return;
    const access = resolveRfcActionAccess(actor, "create");
    if (!access.allowed) {
      setRefusal(presentAccessRefusal(access));
      return;
    }
    const validation = validateRfcDraft(draft);
    if (!validation.ok) {
      setRefusal(invalidInputRefusal(validation.message));
      return;
    }
    setPendingCreate(true);
    setRefusal(null);
    try {
      await api.createRfc({
        body: buildCreateRfcBody(draft, project),
        idempotencyKey: createIdempotencyKey("rfc"),
      });
      await queryClient.invalidateQueries({ queryKey: ["projects", "rfcs"] });
      setDraft(EMPTY_RFC_DRAFT);
      setCreateOpen(false);
    } catch (caught) {
      setRefusal(presentProjectsError(caught));
    } finally {
      setPendingCreate(false);
    }
  }

  async function commitStatus(rfc: RfcRecord): Promise<void> {
    const access = resolveRfcActionAccess(actor, "update");
    if (!access.allowed) {
      setRefusal(presentAccessRefusal(access));
      return;
    }
    const target = targets[rfc.id] ?? rfc.status;
    if (target === rfc.status) {
      setRefusal(invalidInputRefusal("Выберите статус RFC, отличный от текущего."));
      return;
    }
    setPendingRfcId(rfc.id);
    setRefusal(null);
    try {
      await api.changeRfcStatus({
        rfcId: rfc.id,
        body: { status: target },
        expectedVersion: rfc.version,
        idempotencyKey: createIdempotencyKey("rfc-status"),
      });
      await queryClient.invalidateQueries({ queryKey: ["projects", "rfcs"] });
    } catch (caught) {
      setRefusal(presentProjectsError(caught));
    } finally {
      setPendingRfcId(null);
    }
  }

  return (
    <div className="sup-projects__rfc">
      <div className="sup-projects__rfc-header">
        <h3 className="sup-projects__section-title">RFC проекта</h3>
        <button
          type="button"
          className="sup-button sup-button--primary"
          aria-disabled={!resolveRfcActionAccess(actor, "create").allowed}
          onClick={requestCreate}
        >
          Создать RFC
        </button>
      </div>

      {refusal ? <ProjectsRefusal presentation={refusal} title="Действие с RFC отклонено" /> : null}

      {createOpen ? (
        <form className="sup-projects__form sup-projects__rfc-form" onSubmit={(event) => { void submitCreate(event); }} noValidate>
          <p className="sup-projects__field">
            <label className="sup-projects__label" htmlFor={`${baseId}-rfc-name`}>Наименование RFC *</label>
            <input
              id={`${baseId}-rfc-name`}
              className="sup-projects__input"
              type="text"
              maxLength={150}
              value={draft.name}
              required
              onChange={(event) => update({ name: event.currentTarget.value })}
            />
          </p>
          <p className="sup-projects__field">
            <label className="sup-projects__label" htmlFor={`${baseId}-rfc-system`}>Система RFC *</label>
            <select
              id={`${baseId}-rfc-system`}
              className="sup-projects__input"
              value={draft.systemId}
              required
              onChange={(event) => update({ systemId: event.currentTarget.value })}
            >
              <option value="">Выберите систему</option>
              {systems.map((option) => (
                <option key={option.id} value={option.id}>{option.label}</option>
              ))}
            </select>
          </p>
          <p className="sup-projects__field">
            <label className="sup-projects__label" htmlFor={`${baseId}-rfc-requiredDate`}>Требуемая дата</label>
            <input
              id={`${baseId}-rfc-requiredDate`}
              className="sup-projects__input"
              type="date"
              value={draft.requiredDate}
              onChange={(event) => update({ requiredDate: event.currentTarget.value })}
            />
          </p>
          <p className="sup-projects__field">
            <label className="sup-projects__label" htmlFor={`${baseId}-rfc-description`}>Описание</label>
            <textarea
              id={`${baseId}-rfc-description`}
              className="sup-projects__input sup-projects__textarea"
              value={draft.description}
              rows={3}
              onChange={(event) => update({ description: event.currentTarget.value })}
            />
          </p>
          <div className="sup-projects__form-actions">
            <button type="submit" className="sup-button sup-button--primary" disabled={pendingCreate}>
              {pendingCreate ? "Создание…" : "Создать RFC"}
            </button>
            <button
              type="button"
              className="sup-button sup-button--secondary"
              disabled={pendingCreate}
              onClick={() => setCreateOpen(false)}
            >
              Отмена
            </button>
          </div>
        </form>
      ) : null}

      {isLoading ? <p className="sup-projects__state" role="status">Загрузка RFC…</p> : null}

      {!isLoading && error !== null ? (
        <div className="sup-projects__state sup-projects__state--error" role="alert">
          <p>{error}</p>
          <button type="button" className="sup-button sup-button--secondary" onClick={onRetry}>Повторить</button>
        </div>
      ) : null}

      {!isLoading && error === null && rfcs.length === 0 ? (
        <p className="sup-projects__state" role="status">У проекта пока нет RFC.</p>
      ) : null}

      {!isLoading && error === null && rfcs.length > 0 ? (
        <div className="sup-projects__table-wrapper">
          <table className="sup-table sup-projects__table" aria-label="RFC проекта">
            <thead>
              <tr>
                <th scope="col">Наименование</th>
                <th scope="col">Статус</th>
                <th scope="col">Требуемая дата</th>
                <th scope="col">Согласовано клиентом</th>
                <th scope="col">Смена статуса</th>
              </tr>
            </thead>
            <tbody>
              {rfcs.map((rfc) => {
                const target = targets[rfc.id] ?? rfc.status;
                return (
                  <tr key={rfc.id} className="sup-projects__row">
                    <td>{rfc.name}</td>
                    <td><Badge tone={rfcTone(rfc.status)}>{rfcStatusLabel(rfc.status)}</Badge></td>
                    <td>{formatDate(rfc.requiredDate)}</td>
                    <td>{rfc.clientApproved ? "Да" : "Нет"}</td>
                    <td>
                      <div className="sup-projects__inline-action">
                        <select
                          className="sup-projects__input"
                          aria-label={`Новый статус RFC «${rfc.name}»`}
                          value={target}
                          disabled={pendingRfcId === rfc.id}
                          onChange={(event) =>
                            setTargets((current) => ({ ...current, [rfc.id]: event.currentTarget.value as RfcStatus }))
                          }
                        >
                          {RFC_STATUS_DEFINITIONS.map((definition) => (
                            <option key={definition.name} value={definition.name}>{definition.label}</option>
                          ))}
                        </select>
                        <button
                          type="button"
                          className="sup-button sup-button--secondary"
                          aria-label={`Сменить статус RFC «${rfc.name}»`}
                          aria-disabled={!resolveRfcActionAccess(actor, "update").allowed}
                          disabled={pendingRfcId === rfc.id}
                          onClick={() => { void commitStatus(rfc); }}
                        >
                          {pendingRfcId === rfc.id ? "Сохранение…" : "Сменить"}
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : null}
    </div>
  );
}
// END_CONTRACT: RfcPanel
