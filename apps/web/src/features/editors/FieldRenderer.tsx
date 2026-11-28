// START_CONTRACT: FieldRenderer
/**
 * Policy-aware field renderer. Every control is labelled, validation errors are wired through
 * aria-invalid/aria-describedby, and a policy denial renders a locked control with a visible,
 * referenced reason. No rich text is injected as HTML.
 */
import { useId } from "react";
import type { EditorFieldValue, EditorLinkOption, EditorResolvedField } from "./model";
import { formatFieldValue } from "./model";

export interface FieldRendererProps {
  readonly resolved: EditorResolvedField;
  readonly value: EditorFieldValue | undefined;
  readonly error: string | undefined;
  readonly linkOptions: readonly EditorLinkOption[] | undefined;
  /** Form-level read-only mode (print preview, saving or an explicit read-only request). */
  readonly readOnly: boolean;
  readonly onChange: (key: string, value: EditorFieldValue) => void;
}

function asText(value: EditorFieldValue | undefined): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "string") return value;
  return value.join(", ");
}

// START_BLOCK_RENDER_POLICY
export function FieldRenderer({ resolved, value, error, linkOptions, readOnly, onChange }: FieldRendererProps) {
  const generatedId = useId();
  const { definition, editable, required, reason } = resolved;
  const inputId = `editor-field-${definition.key}-${generatedId}`;
  const errorId = `${inputId}-error`;
  const reasonId = `${inputId}-reason`;
  const describedBy = [
    error !== undefined ? errorId : "",
    !editable && reason !== undefined ? reasonId : "",
    definition.kind === "decimal" || definition.kind === "number" ? `${inputId}-format` : "",
  ]
    .filter((part) => part !== "")
    .join(" ");
  const locked = readOnly || !editable;
  const common = {
    id: inputId,
    "aria-invalid": error !== undefined,
    "aria-describedby": describedBy === "" ? undefined : describedBy,
    "aria-required": required,
    "data-field-key": definition.key,
  } as const;

  if (definition.kind === "computed") {
    return (
      <div className="sup-editor__field sup-editor__field--computed" data-field-key={definition.key}>
        <span className="sup-editor__label" id={`${inputId}-label`}>{definition.label}</span>
        <output className="sup-editor__computed" aria-labelledby={`${inputId}-label`}>
          {formatFieldValue(resolved, value)}
        </output>
        {!editable && reason !== undefined ? (
          <p className="sup-editor__reason" id={reasonId}>{reason}</p>
        ) : null}
      </div>
    );
  }

  const label = (
    <label className="sup-editor__label" htmlFor={inputId}>
      {definition.label}
      {required ? <span className="sup-editor__required" aria-hidden="true"> *</span> : null}
    </label>
  );

  const lockedNote = !editable && reason !== undefined ? (
    <p className="sup-editor__reason" id={reasonId}>
      <span aria-hidden="true">🔒 </span>
      {reason}
    </p>
  ) : null;

  const errorNote = error !== undefined ? (
    <p className="sup-editor__error" id={errorId} role="alert">{error}</p>
  ) : null;

  const formatNote = definition.kind === "decimal" || definition.kind === "number" ? (
    <p className="sup-editor__hint" id={`${inputId}-format`}>
      {definition.scale !== undefined && definition.scale > 0
        ? `Число, не более ${definition.scale} знаков после запятой.`
        : "Целое число."}
      {definition.unit !== undefined ? ` Единица: ${definition.unit}.` : ""}
    </p>
  ) : null;

  let control;
  switch (definition.kind) {
    case "textarea":
      control = (
        <textarea
          {...common}
          className="sup-editor__input sup-editor__input--textarea"
          rows={4}
          value={asText(value)}
          readOnly={locked}
          onChange={(event) => onChange(definition.key, event.currentTarget.value)}
        />
      );
      break;
    case "select":
    case "entityLink": {
      const options = definition.kind === "entityLink" ? (linkOptions ?? []) : (definition.options ?? []);
      control = (
        <select
          {...common}
          className="sup-editor__input"
          value={asText(value)}
          disabled={locked}
          onChange={(event) => onChange(definition.key, event.currentTarget.value)}
        >
          <option value="">— не выбрано —</option>
          {options.map((option) => (
            <option key={option.value} value={option.value}>{option.label}</option>
          ))}
        </select>
      );
      break;
    }
    case "checkbox":
      control = (
        <input
          {...common}
          type="checkbox"
          className="sup-editor__checkbox"
          checked={value === true}
          disabled={locked}
          onChange={(event) => onChange(definition.key, event.currentTarget.checked)}
        />
      );
      break;
    case "checklist": {
      const options = linkOptions ?? [];
      control = (
        <div className="sup-editor__checklist" role="group" aria-labelledby={`${inputId}-legend`} aria-describedby={describedBy === "" ? undefined : describedBy}>
          <ul className="sup-editor__checklist-list">
            {options.length === 0 ? <li className="sup-editor__empty">Справочник недоступен.</li> : null}
            {options.map((option, index) => {
              const selected = Array.isArray(value) ? value.includes(option.value) : false;
              return (
                <li key={option.value}>
                  <label className="sup-editor__checklist-item" htmlFor={`${inputId}-${index}`}>
                    <input
                      id={`${inputId}-${index}`}
                      type="checkbox"
                      checked={selected}
                      disabled={locked}
                      onChange={(event) => {
                        const current = Array.isArray(value) ? [...value] : [];
                        const next = event.currentTarget.checked
                          ? [...current, option.value]
                          : current.filter((entry) => entry !== option.value);
                        onChange(definition.key, next);
                      }}
                    />
                    {option.label}
                  </label>
                </li>
              );
            })}
          </ul>
        </div>
      );
      break;
    }
    case "number":
    case "decimal":
      control = (
        <input
          {...common}
          type="text"
          inputMode="decimal"
          className="sup-editor__input"
          value={asText(value)}
          readOnly={locked}
          onChange={(event) => onChange(definition.key, event.currentTarget.value)}
        />
      );
      break;
    case "date":
      control = (
        <input
          {...common}
          type="date"
          className="sup-editor__input"
          value={asText(value)}
          readOnly={locked}
          onChange={(event) => onChange(definition.key, event.currentTarget.value)}
        />
      );
      break;
    case "time":
      control = (
        <input
          {...common}
          type="time"
          className="sup-editor__input"
          value={asText(value)}
          readOnly={locked}
          onChange={(event) => onChange(definition.key, event.currentTarget.value)}
        />
      );
      break;
    case "datetime":
      control = (
        <input
          {...common}
          type="datetime-local"
          className="sup-editor__input"
          value={asText(value)}
          readOnly={locked}
          onChange={(event) => onChange(definition.key, event.currentTarget.value)}
        />
      );
      break;
    case "text":
    default:
      control = (
        <input
          {...common}
          type="text"
          className="sup-editor__input"
          value={asText(value)}
          readOnly={locked}
          onChange={(event) => onChange(definition.key, event.currentTarget.value)}
        />
      );
      break;
  }

  return (
    <div className={`sup-editor__field${editable ? "" : " sup-editor__field--locked"}`} data-field-key={definition.key}>
      {definition.kind === "checkbox" ? (
        <div className="sup-editor__checkbox-row">
          {control}
          {label}
        </div>
      ) : (
        <>
          {definition.kind === "checklist" ? (
            <span className="sup-editor__label" id={`${inputId}-legend`}>
              {definition.label}
              {required ? <span className="sup-editor__required" aria-hidden="true"> *</span> : null}
            </span>
          ) : (
            label
          )}
          {control}
        </>
      )}
      {formatNote}
      {lockedNote}
      {errorNote}
    </div>
  );
}
// END_BLOCK_RENDER_POLICY
// END_CONTRACT: FieldRenderer
