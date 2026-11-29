// START_CONTRACT: ProjectCreateForm
/**
 * Create-project form. It renders only fields the actor may set: the core draft always, and the
 * finance/contract/internal block only with full rights (user:manage). Client and system pickers
 * come from injected options; the submit callback receives exactly createProjectBody.
 */
import { useId, useState, type FormEvent } from "react";
import type { CreateProjectBody } from "./api";
import {
  EMPTY_PROJECT_DRAFT,
  PROJECT_STATUS_DEFINITIONS,
  buildCreateProjectBody,
  invalidInputRefusal,
  validateProjectDraft,
  type ProjectCreateDraft,
  type ProjectsErrorPresentation,
  type ProjectsOptions,
} from "./model";
import { ProjectsRefusal } from "./ui";

export interface ProjectCreateFormProps {
  readonly options: ProjectsOptions;
  readonly fullRights: boolean;
  readonly pending: boolean;
  readonly refusal: ProjectsErrorPresentation | null;
  readonly onSubmit: (body: CreateProjectBody) => void;
  readonly onCancel: () => void;
}

export function ProjectCreateForm({
  options,
  fullRights,
  pending,
  refusal,
  onSubmit,
  onCancel,
}: ProjectCreateFormProps) {
  const baseId = useId();
  const titleId = `${baseId}-title`;
  const [draft, setDraft] = useState<ProjectCreateDraft>(EMPTY_PROJECT_DRAFT);
  const [localRefusal, setLocalRefusal] = useState<ProjectsErrorPresentation | null>(null);
  const clients = options.clients ?? [];
  const systems = options.systems ?? [];
  const employees = options.employees ?? [];
  const contracts = options.contracts ?? [];
  const organizations = options.organizations ?? [];

  function update(patch: Partial<ProjectCreateDraft>): void {
    setDraft((current) => ({ ...current, ...patch }));
  }

  function toggleSystem(systemId: string): void {
    setDraft((current) => ({
      ...current,
      systemIds: current.systemIds.includes(systemId)
        ? current.systemIds.filter((id) => id !== systemId)
        : [...current.systemIds, systemId],
    }));
  }

  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (pending) return;
    const validation = validateProjectDraft(draft);
    if (!validation.ok) {
      setLocalRefusal(invalidInputRefusal(validation.message));
      return;
    }
    setLocalRefusal(null);
    onSubmit(buildCreateProjectBody(draft, fullRights));
  }

  const activeRefusal = refusal ?? localRefusal;

  return (
    <section className="sup-projects__form-section" aria-labelledby={titleId}>
      <h2 id={titleId} className="sup-card__title">Новый проект</h2>
      <p className="sup-projects__hint">
        Обязательны клиент, наименование и требуемая дата. Остальные поля — по политике доступа.
      </p>
      {activeRefusal ? <ProjectsRefusal presentation={activeRefusal} title="Проект не создан" /> : null}
      <form className="sup-projects__form" onSubmit={submit} noValidate>
        <div className="sup-projects__form-grid">
          <p className="sup-projects__field">
            <label className="sup-projects__label" htmlFor={`${baseId}-client`}>Клиент *</label>
            <select
              id={`${baseId}-client`}
              className="sup-projects__input"
              value={draft.clientId}
              required
              onChange={(event) => update({ clientId: event.currentTarget.value })}
            >
              <option value="">Выберите клиента</option>
              {clients.map((option) => (
                <option key={option.id} value={option.id}>{option.label}</option>
              ))}
            </select>
          </p>

          <p className="sup-projects__field">
            <label className="sup-projects__label" htmlFor={`${baseId}-name`}>Наименование *</label>
            <input
              id={`${baseId}-name`}
              className="sup-projects__input"
              type="text"
              maxLength={150}
              value={draft.name}
              required
              onChange={(event) => update({ name: event.currentTarget.value })}
            />
          </p>

          <p className="sup-projects__field">
            <label className="sup-projects__label" htmlFor={`${baseId}-requiredDate`}>Требуемая дата *</label>
            <input
              id={`${baseId}-requiredDate`}
              className="sup-projects__input"
              type="date"
              value={draft.requiredDate}
              required
              onChange={(event) => update({ requiredDate: event.currentTarget.value })}
            />
          </p>

          <p className="sup-projects__field">
            <label className="sup-projects__label" htmlFor={`${baseId}-status`}>Начальный статус</label>
            <select
              id={`${baseId}-status`}
              className="sup-projects__input"
              value={draft.status}
              onChange={(event) =>
                update({ status: event.currentTarget.value === "" ? "" : (event.currentTarget.value as ProjectCreateDraft["status"]) })
              }
            >
              <option value="">По умолчанию (сервер)</option>
              {PROJECT_STATUS_DEFINITIONS.map((definition) => (
                <option key={definition.name} value={definition.name}>{definition.label}</option>
              ))}
            </select>
          </p>

          <p className="sup-projects__field">
            <label className="sup-projects__label" htmlFor={`${baseId}-description`}>Описание</label>
            <textarea
              id={`${baseId}-description`}
              className="sup-projects__input sup-projects__textarea"
              value={draft.description}
              rows={3}
              onChange={(event) => update({ description: event.currentTarget.value })}
            />
          </p>

          <p className="sup-projects__field">
            <label className="sup-projects__label" htmlFor={`${baseId}-responsible`}>Ответственный</label>
            <select
              id={`${baseId}-responsible`}
              className="sup-projects__input"
              value={draft.responsibleEmployeeId}
              onChange={(event) => update({ responsibleEmployeeId: event.currentTarget.value })}
            >
              <option value="">Не выбран</option>
              {employees.map((option) => (
                <option key={option.id} value={option.id}>{option.label}</option>
              ))}
            </select>
          </p>

          <p className="sup-projects__field">
            <label className="sup-projects__label" htmlFor={`${baseId}-initiator`}>Инициатор</label>
            <select
              id={`${baseId}-initiator`}
              className="sup-projects__input"
              value={draft.initiatorClientEmployeeId}
              onChange={(event) => update({ initiatorClientEmployeeId: event.currentTarget.value })}
            >
              <option value="">Не выбран</option>
              {employees.map((option) => (
                <option key={option.id} value={option.id}>{option.label}</option>
              ))}
            </select>
          </p>

          <p className="sup-projects__field">
            <label className="sup-projects__label" htmlFor={`${baseId}-agreedHours`}>Согласованные часы</label>
            <input
              id={`${baseId}-agreedHours`}
              className="sup-projects__input"
              type="text"
              inputMode="decimal"
              value={draft.agreedHours}
              onChange={(event) => update({ agreedHours: event.currentTarget.value })}
            />
          </p>

          <p className="sup-projects__field">
            <label className="sup-projects__label" htmlFor={`${baseId}-prepaidHours`}>Предоплаченные часы</label>
            <input
              id={`${baseId}-prepaidHours`}
              className="sup-projects__input"
              type="text"
              inputMode="decimal"
              value={draft.prepaidHours}
              onChange={(event) => update({ prepaidHours: event.currentTarget.value })}
            />
          </p>

          <p className="sup-projects__field">
            <label className="sup-projects__label" htmlFor={`${baseId}-nextContact`}>Следующий контакт</label>
            <input
              id={`${baseId}-nextContact`}
              className="sup-projects__input"
              type="date"
              value={draft.nextContactDate}
              onChange={(event) => update({ nextContactDate: event.currentTarget.value })}
            />
          </p>

          <p className="sup-projects__field">
            <label className="sup-projects__label" htmlFor={`${baseId}-comment`}>Комментарий</label>
            <textarea
              id={`${baseId}-comment`}
              className="sup-projects__input sup-projects__textarea"
              value={draft.comment}
              rows={2}
              onChange={(event) => update({ comment: event.currentTarget.value })}
            />
          </p>
        </div>

        {systems.length > 0 ? (
          <fieldset className="sup-projects__fieldset">
            <legend className="sup-projects__label">Системы</legend>
            <ul className="sup-projects__check-list">
              {systems.map((option) => (
                <li key={option.id}>
                  <label className="sup-projects__checkbox">
                    <input
                      type="checkbox"
                      checked={draft.systemIds.includes(option.id)}
                      onChange={() => toggleSystem(option.id)}
                    />
                    <span>{option.label}</span>
                  </label>
                </li>
              ))}
            </ul>
          </fieldset>
        ) : null}

        {fullRights ? (
          <fieldset className="sup-projects__fieldset">
            <legend className="sup-projects__label">Финансы и договор (полные права)</legend>
            <div className="sup-projects__form-grid">
              <p className="sup-projects__field">
                <label className="sup-projects__label" htmlFor={`${baseId}-contract`}>Договор</label>
                <select
                  id={`${baseId}-contract`}
                  className="sup-projects__input"
                  value={draft.contractId}
                  onChange={(event) => update({ contractId: event.currentTarget.value })}
                >
                  <option value="">Не выбран</option>
                  {contracts.map((option) => (
                    <option key={option.id} value={option.id}>{option.label}</option>
                  ))}
                </select>
              </p>
              <p className="sup-projects__field">
                <label className="sup-projects__label" htmlFor={`${baseId}-organization`}>Организация</label>
                <select
                  id={`${baseId}-organization`}
                  className="sup-projects__input"
                  value={draft.organizationId}
                  onChange={(event) => update({ organizationId: event.currentTarget.value })}
                >
                  <option value="">Не выбрана</option>
                  {organizations.map((option) => (
                    <option key={option.id} value={option.id}>{option.label}</option>
                  ))}
                </select>
              </p>
              <p className="sup-projects__field">
                <label className="sup-projects__label" htmlFor={`${baseId}-finController`}>Финконтролер</label>
                <select
                  id={`${baseId}-finController`}
                  className="sup-projects__input"
                  value={draft.finControllerEmployeeId}
                  onChange={(event) => update({ finControllerEmployeeId: event.currentTarget.value })}
                >
                  <option value="">Не выбран</option>
                  {employees.map((option) => (
                    <option key={option.id} value={option.id}>{option.label}</option>
                  ))}
                </select>
              </p>
            </div>
            <ul className="sup-projects__check-list">
              <li>
                <label className="sup-projects__checkbox">
                  <input
                    type="checkbox"
                    checked={draft.isInternal}
                    onChange={(event) => update({ isInternal: event.currentTarget.checked })}
                  />
                  <span>Внутренний проект</span>
                </label>
              </li>
              <li>
                <label className="sup-projects__checkbox">
                  <input
                    type="checkbox"
                    checked={draft.approvedByFinControl}
                    onChange={(event) => update({ approvedByFinControl: event.currentTarget.checked })}
                  />
                  <span>Одобрено финконтролем</span>
                </label>
              </li>
              <li>
                <label className="sup-projects__checkbox">
                  <input
                    type="checkbox"
                    checked={draft.budgetControlEnabled}
                    onChange={(event) => update({ budgetControlEnabled: event.currentTarget.checked })}
                  />
                  <span>Контроль бюджета</span>
                </label>
              </li>
            </ul>
          </fieldset>
        ) : null}

        <div className="sup-projects__form-actions">
          <button type="submit" className="sup-button sup-button--primary" disabled={pending}>
            {pending ? "Создание…" : "Создать"}
          </button>
          <button type="button" className="sup-button sup-button--secondary" onClick={onCancel} disabled={pending}>
            Отмена
          </button>
        </div>
      </form>
    </section>
  );
}
// END_CONTRACT: ProjectCreateForm
