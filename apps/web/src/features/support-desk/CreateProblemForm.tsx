// START_CONTRACT: CreateProblemForm
/**
 * M-069 create form: exactly the M-065 createProblemBody fields (no status-link or ownership
 * shortcuts outside the permitted payload), local required-field validation, idempotency key and a
 * typed refusal surface. A caller without task:create never reaches the submit path.
 */
import { useState, type FormEvent } from "react";
import { useMutation } from "@tanstack/react-query";
import type { ActorDto } from "@sup/web/shell";
import {
  ServiceDeskRequestError,
  isServiceDeskRequestError,
  type ServiceDeskApi,
  type ServiceDeskProblem,
  type ServiceDeskWriteOutcome,
} from "./api";
import {
  PROBLEM_STATUS_OPTIONS,
  SERVICE_DESK_ERROR_CODES,
  SERVICE_DESK_MESSAGES,
  canCreateProblem,
  refusalFor,
  type ProblemStatus,
  type ServiceDeskRefusal,
} from "./model";

export interface CreateProblemFormProps {
  readonly api: ServiceDeskApi;
  readonly actor: ActorDto | null;
  readonly onCancel: () => void;
  readonly onCreated: (problem: ServiceDeskProblem) => void;
  readonly createIdempotencyKey: () => string;
}

type RequiredField = "number" | "name" | "systemId" | "ownerEmployeeId" | "clientId" | "classId";

interface CreateFormState {
  readonly number: string;
  readonly name: string;
  readonly description: string;
  readonly solutionDescription: string;
  readonly comment: string;
  readonly systemId: string;
  readonly ownerEmployeeId: string;
  readonly clientId: string;
  readonly classId: string;
  readonly status: ProblemStatus;
}

const EMPTY_FORM: CreateFormState = {
  number: "",
  name: "",
  description: "",
  solutionDescription: "",
  comment: "",
  systemId: "",
  ownerEmployeeId: "",
  clientId: "",
  classId: "",
  status: "Формализация",
};

const REQUIRED_FIELDS: readonly RequiredField[] = Object.freeze([
  "number",
  "name",
  "systemId",
  "ownerEmployeeId",
  "clientId",
  "classId",
]);

const FIELD_LABELS: Readonly<Record<RequiredField, string>> = Object.freeze({
  number: "Номер",
  name: "Название",
  systemId: "Система",
  ownerEmployeeId: "Ответственный",
  clientId: "Клиент",
  classId: "Класс проблемы",
});

type FieldErrors = Readonly<Partial<Record<RequiredField, string>>>;

function validateForm(form: CreateFormState): FieldErrors {
  const errors: Partial<Record<RequiredField, string>> = {};
  for (const field of REQUIRED_FIELDS) {
    if (form[field].trim().length === 0) errors[field] = `Заполните поле «${FIELD_LABELS[field]}».`;
  }
  if (form.number.trim().length > 9 && errors.number === undefined) {
    errors.number = "Номер не длиннее 9 символов.";
  }
  return errors;
}

function requireOutcome(outcome: ServiceDeskWriteOutcome): ServiceDeskProblem {
  if (!outcome.ok) throw new ServiceDeskRequestError(outcome.code, outcome.message);
  return outcome.problem;
}

// START_CONTRACT: CreateProblemForm
// INPUTS: Injected API, actor, cancel/created callbacks and the idempotency-key factory.
// OUTPUTS: One POST-shaped CreateProblemRequest with the permitted fields only, then the created row.
// ERRORS: Local validation returns SERVICEDESKWORKSPACE_INVALID_INPUT without an API call.
// END_CONTRACT: CreateProblemForm
export function CreateProblemForm({
  api,
  actor,
  onCancel,
  onCreated,
  createIdempotencyKey,
}: CreateProblemFormProps) {
  const canCreate = canCreateProblem(actor);
  const [form, setForm] = useState<CreateFormState>(EMPTY_FORM);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [refusal, setRefusal] = useState<ServiceDeskRefusal | null>(null);

  const createMutation = useMutation<ServiceDeskProblem, ServiceDeskRequestError, void>({
    mutationFn: async () =>
      requireOutcome(
        await api.createProblem({
          number: form.number.trim(),
          name: form.name.trim(),
          description: form.description.trim(),
          solutionDescription: form.solutionDescription.trim(),
          comment: form.comment.trim(),
          systemId: form.systemId.trim(),
          ownerEmployeeId: form.ownerEmployeeId.trim(),
          clientId: form.clientId.trim(),
          classId: form.classId.trim(),
          status: form.status,
          idempotencyKey: createIdempotencyKey(),
        }),
      ),
    onSuccess: (problem) => onCreated(problem),
    onError: (error) => {
      setRefusal({
        code: isServiceDeskRequestError(error)
          ? error.code
          : SERVICE_DESK_ERROR_CODES.policyViolation,
        message: isServiceDeskRequestError(error) ? error.message : SERVICE_DESK_MESSAGES.createFailed,
      });
    },
  });

  function update<K extends keyof CreateFormState>(field: K, value: CreateFormState[K]): void {
    setForm((current) => ({ ...current, [field]: value }));
    if (field in FIELD_LABELS) {
      setFieldErrors((current) => {
        if (current[field as RequiredField] === undefined) return current;
        const next = { ...current };
        delete next[field as RequiredField];
        return next;
      });
    }
  }

  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (!canCreate) {
      setRefusal(refusalFor("create"));
      return;
    }
    const errors = validateForm(form);
    setFieldErrors(errors);
    if (Object.keys(errors).length > 0) {
      setRefusal({
        code: SERVICE_DESK_ERROR_CODES.invalidInput,
        message: "Проверьте обязательные поля формы.",
      });
      return;
    }
    setRefusal(null);
    createMutation.mutate();
  }

  if (!canCreate) {
    return (
      <section className="sup-sd-detail" aria-labelledby="service-desk-create-title">
        <h2 className="sup-sd-detail__title" id="service-desk-create-title">
          Новая проблема
        </h2>
        <div className="sup-sd-state sup-sd-state--error" role="alert">
          <p>{SERVICE_DESK_MESSAGES.deniedCreate}</p>
          <code>{refusalFor("create").code}</code>
          <button type="button" className="sup-button sup-button--secondary" onClick={onCancel}>
            Назад к очереди
          </button>
        </div>
      </section>
    );
  }

  function fieldProps(field: RequiredField) {
    const error = fieldErrors[field];
    return {
      "aria-invalid": error !== undefined,
      "aria-describedby": error === undefined ? undefined : `service-desk-create-${field}-error`,
    } as const;
  }

  return (
    <section className="sup-sd-detail" aria-labelledby="service-desk-create-title">
      <div className="sup-sd-detail__head">
        <h2 className="sup-sd-detail__title" id="service-desk-create-title">
          Новая проблема
        </h2>
        <p className="sup-sd-note">
          Доступны только поля, разрешённые серверной схемой создания проблемы. Связи источника и
          решения и статус задаются после создания.
        </p>
      </div>

      <form className="sup-sd-form" onSubmit={submit} noValidate aria-label="Создание проблемы">
        <fieldset className="sup-sd-form-grid">
          <legend>Обязательные поля</legend>

          <label className="sup-sd-field" htmlFor="service-desk-create-number">
            <span className="sup-sd-field__label">Номер</span>
            <input
              className="sup-sd-input"
              id="service-desk-create-number"
              type="text"
              maxLength={9}
              value={form.number}
              autoComplete="off"
              required
              {...fieldProps("number")}
              onChange={(event) => update("number", event.currentTarget.value)}
            />
            {fieldErrors.number !== undefined ? (
              <span className="sup-sd-field__error" id="service-desk-create-number-error">
                {fieldErrors.number}
              </span>
            ) : null}
          </label>

          <label className="sup-sd-field sup-sd-form__wide" htmlFor="service-desk-create-name">
            <span className="sup-sd-field__label">Название</span>
            <input
              className="sup-sd-input"
              id="service-desk-create-name"
              type="text"
              value={form.name}
              autoComplete="off"
              required
              {...fieldProps("name")}
              onChange={(event) => update("name", event.currentTarget.value)}
            />
            {fieldErrors.name !== undefined ? (
              <span className="sup-sd-field__error" id="service-desk-create-name-error">
                {fieldErrors.name}
              </span>
            ) : null}
          </label>

          <label className="sup-sd-field" htmlFor="service-desk-create-class">
            <span className="sup-sd-field__label">Класс проблемы</span>
            <input
              className="sup-sd-input"
              id="service-desk-create-class"
              type="text"
              value={form.classId}
              autoComplete="off"
              required
              {...fieldProps("classId")}
              onChange={(event) => update("classId", event.currentTarget.value)}
            />
            {fieldErrors.classId !== undefined ? (
              <span className="sup-sd-field__error" id="service-desk-create-classId-error">
                {fieldErrors.classId}
              </span>
            ) : null}
          </label>

          <label className="sup-sd-field" htmlFor="service-desk-create-system">
            <span className="sup-sd-field__label">Система</span>
            <input
              className="sup-sd-input"
              id="service-desk-create-system"
              type="text"
              value={form.systemId}
              autoComplete="off"
              required
              {...fieldProps("systemId")}
              onChange={(event) => update("systemId", event.currentTarget.value)}
            />
            {fieldErrors.systemId !== undefined ? (
              <span className="sup-sd-field__error" id="service-desk-create-systemId-error">
                {fieldErrors.systemId}
              </span>
            ) : null}
          </label>

          <label className="sup-sd-field" htmlFor="service-desk-create-owner">
            <span className="sup-sd-field__label">Ответственный</span>
            <input
              className="sup-sd-input"
              id="service-desk-create-owner"
              type="text"
              value={form.ownerEmployeeId}
              autoComplete="off"
              required
              {...fieldProps("ownerEmployeeId")}
              onChange={(event) => update("ownerEmployeeId", event.currentTarget.value)}
            />
            {fieldErrors.ownerEmployeeId !== undefined ? (
              <span className="sup-sd-field__error" id="service-desk-create-ownerEmployeeId-error">
                {fieldErrors.ownerEmployeeId}
              </span>
            ) : null}
          </label>

          <label className="sup-sd-field" htmlFor="service-desk-create-client">
            <span className="sup-sd-field__label">Клиент</span>
            <input
              className="sup-sd-input"
              id="service-desk-create-client"
              type="text"
              value={form.clientId}
              autoComplete="off"
              required
              {...fieldProps("clientId")}
              onChange={(event) => update("clientId", event.currentTarget.value)}
            />
            {fieldErrors.clientId !== undefined ? (
              <span className="sup-sd-field__error" id="service-desk-create-clientId-error">
                {fieldErrors.clientId}
              </span>
            ) : null}
          </label>

          <label className="sup-sd-field" htmlFor="service-desk-create-status">
            <span className="sup-sd-field__label">Статус</span>
            <select
              className="sup-sd-select"
              id="service-desk-create-status"
              value={form.status}
              onChange={(event) => update("status", event.currentTarget.value as ProblemStatus)}
            >
              {PROBLEM_STATUS_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
        </fieldset>

        <fieldset className="sup-sd-form-grid">
          <legend>Описание</legend>

          <label className="sup-sd-field sup-sd-form__wide" htmlFor="service-desk-create-description">
            <span className="sup-sd-field__label">Описание</span>
            <textarea
              className="sup-sd-textarea"
              id="service-desk-create-description"
              value={form.description}
              onChange={(event) => update("description", event.currentTarget.value)}
            />
          </label>

          <label className="sup-sd-field sup-sd-form__wide" htmlFor="service-desk-create-solution">
            <span className="sup-sd-field__label">Решение</span>
            <textarea
              className="sup-sd-textarea"
              id="service-desk-create-solution"
              value={form.solutionDescription}
              onChange={(event) => update("solutionDescription", event.currentTarget.value)}
            />
          </label>

          <label className="sup-sd-field sup-sd-form__wide" htmlFor="service-desk-create-comment">
            <span className="sup-sd-field__label">Комментарий</span>
            <textarea
              className="sup-sd-textarea"
              id="service-desk-create-comment"
              value={form.comment}
              onChange={(event) => update("comment", event.currentTarget.value)}
            />
          </label>
        </fieldset>

        <div className="sup-sd-form__actions">
          <button
            type="submit"
            className="sup-button sup-button--primary"
            disabled={createMutation.isPending}
          >
            {createMutation.isPending ? "Создание…" : "Создать проблему"}
          </button>
          <button type="button" className="sup-button sup-button--secondary" onClick={onCancel}>
            Отмена
          </button>
        </div>

        {refusal !== null ? (
          <p className="sup-sd-refusal" role="alert">
            <span className="sup-sd-refusal__code">{refusal.code}</span>
            <span>{refusal.message}</span>
          </p>
        ) : null}
      </form>
    </section>
  );
}
