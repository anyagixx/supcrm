// START_CONTRACT: PrintDocumentView
/**
 * Approved print/read-only document view for agreements, acceptance and billing documents.
 * It prints only dump-defined fields, never renders HTML and never offers an input.
 */
import { useEffect, useRef } from "react";
import type { EditorAuditEvent, EditorEntityType, EditorMode, EditorRecord } from "./model";
import { EDITOR_AUDIT_MARKERS, buildEditorSchema, formatDate, formatDecimal, formatMinutes } from "./model";

const PRINT_TITLES: Readonly<Record<Exclude<EditorEntityType, "workforce">, string>> = Object.freeze({
  project: "Проект · стандартная печатная форма",
  rfc: "RFC (Задание) · стандартная печатная форма",
  task: "Задача · стандартная печатная форма",
  luvr: "Лист учёта · печатная форма документа",
});

const PRINT_FIELD_KEYS: Readonly<Record<Exclude<EditorEntityType, "workforce">, readonly string[]>> = Object.freeze({
  project: ["number", "date", "status", "name", "client", "responsible", "initiator", "agreedHours", "prepaidHours", "description"],
  rfc: ["number", "date", "status", "name", "client", "project", "system", "responsible", "initiator", "agreedHours", "prepaidHours", "requiredDate", "description"],
  task: ["number", "status", "taskType", "client", "responsible", "executor", "requestDate", "requiredDate", "clientTimeMinutes", "shortDescription", "problemDescription", "executorDescription", "clientDescription", "finalCommentClient"],
  luvr: ["number", "date", "status", "client", "period", "responsible", "totalMinutes", "totalRfcMinutes", "totalProjectTaskMinutes", "earned", "billed"],
});

const SIGNATURES: Partial<Readonly<Record<EditorEntityType, readonly string[]>>> = Object.freeze({
  project: ["Руководитель проекта", "Представитель заказчика"],
  rfc: ["Ответственный исполнитель", "Представитель заказчика"],
  luvr: ["Исполнитель", "Представитель заказчика"],
});

export interface PrintDocumentViewProps {
  readonly record: EditorRecord;
  readonly mode?: EditorMode | undefined;
  readonly onAudit?: ((event: EditorAuditEvent) => void) | undefined;
}

function displayValue(record: EditorRecord, key: string): string {
  const definition = buildEditorSchema(record.entityType, record.mode).fields[key];
  if (!definition) return "—";
  const value = record.fields[key];
  if (typeof value !== "string") {
    if (typeof value === "boolean") return value ? "Да" : "Нет";
    if (value === null || value === undefined) return "—";
    return value.length === 0 ? "—" : value.join(", ");
  }
  if (definition.kind === "number" || definition.kind === "decimal") {
    return formatDecimal(value, definition.scale ?? 0);
  }
  if (definition.kind === "date" || definition.kind === "datetime") return formatDate(value);
  if (key.endsWith("Minutes")) return formatMinutes(value);
  const option = definition.options?.find((candidate) => candidate.value === value);
  return option?.label ?? value;
}

// START_BLOCK_RENDER_DOCUMENT
export function PrintDocumentView({ record, mode = record.mode, onAudit }: PrintDocumentViewProps) {
  const auditRef = useRef(onAudit);
  auditRef.current = onAudit;

  useEffect(() => {
    // [EntityEditors][PrintDocumentView][BLOCK_RENDER_DOCUMENT] Fixed marker/outcome only.
    auditRef.current?.({ marker: EDITOR_AUDIT_MARKERS.renderDocument, outcome: "rendered" });
  }, [record.id, record.version]);

  if (record.entityType === "workforce") {
    return (
      <section className="sup-editor__print" aria-label="Печатная форма">
        <p className="sup-editor__empty">Для карточки сотрудника печатная форма в конфигурации не определена.</p>
      </section>
    );
  }

  const title = PRINT_TITLES[record.entityType];
  const keys = PRINT_FIELD_KEYS[record.entityType];
  const schema = buildEditorSchema(record.entityType, mode);
  const visibleKeys = keys.filter((key) => schema.fields[key] !== undefined);
  const signatures = SIGNATURES[record.entityType];

  return (
    <article className="sup-editor__print" aria-label="Печатная форма">
      <header className="sup-editor__print-head">
        <p className="sup-eyebrow">SUP · M-051</p>
        <h2 className="sup-editor__print-title">{title}</h2>
        <p className="sup-editor__print-meta">
          Документ {record.fields["number"] !== undefined ? String(record.fields["number"]) : "—"} · версия {record.version}
        </p>
      </header>
      <dl className="sup-editor__print-fields">
        {visibleKeys.map((key) => {
          const definition = schema.fields[key];
          if (!definition) return null;
          return (
            <div key={key}>
              <dt>{definition.label}</dt>
              <dd>{displayValue(record, key)}</dd>
            </div>
          );
        })}
      </dl>
      {signatures === undefined ? null : (
        <footer className="sup-editor__print-signatures">
          {signatures.map((role) => (
            <div key={role} className="sup-editor__signature">
              <span className="sup-editor__signature-role">{role}</span>
              <span className="sup-editor__signature-line" aria-hidden="true" />
              <span className="sup-editor__signature-caption">подпись / расшифровка</span>
            </div>
          ))}
        </footer>
      )}
      <p className="sup-editor__print-note">Печатная форма только для чтения; данные не изменяются.</p>
    </article>
  );
}
// END_BLOCK_RENDER_DOCUMENT
// END_CONTRACT: PrintDocumentView
