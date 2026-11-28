// START_CONTRACT: EntityEditorShell
/**
 * Generic tabbed editor shell: dump-derived tab set, active tab with keyboard navigation and focus
 * handoff, dirty-state guard, policy-driven field grid, panels and the save/cancel lifecycle.
 */
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Button } from "@sup/web/shell";
import type { EditorSaveError } from "./api";
import { presentEditorError } from "./api";
import { FieldRenderer } from "./FieldRenderer";
import { HistoryTimeline } from "./HistoryTimeline";
import { CommentsPanel, FilesPanel, RelatedDocumentsPanel, ReleasePanel, TablePanel, WorkJournal, WorkPanel } from "./panels";
import { PrintDocumentView } from "./PrintDocumentView";
import type {
  EditorAuditEvent,
  EditorFieldError,
  EditorFieldValue,
  EditorRecord,
  EditorTabDefinition,
  EditorTabId,
  EditorValues,
} from "./model";
import {
  EDITOR_AUDIT_MARKERS,
  RFC_CLOSED_STATUS,
  buildEditorSchema,
  deriveStatusLock,
  resolveTabFields,
  validateEditorDraft,
} from "./model";

export interface EntityEditorShellProps {
  readonly record: EditorRecord;
  readonly initialTab?: EditorTabId | undefined;
  readonly readOnly?: boolean | undefined;
  readonly saving?: boolean | undefined;
  readonly saveError?: EditorSaveError | null | undefined;
  readonly statusMessage?: string | undefined;
  readonly onSave: (values: Readonly<Record<string, EditorFieldValue>>) => void;
  readonly onCancel: () => void;
  readonly onReload?: (() => void) | undefined;
  readonly onAudit?: ((event: EditorAuditEvent) => void) | undefined;
}

function toDraft(record: EditorRecord): Record<string, EditorFieldValue> {
  const draft: Record<string, EditorFieldValue> = {};
  for (const [key, value] of Object.entries(record.fields)) draft[key] = value;
  return draft;
}

function isDirty(draft: EditorValues, record: EditorRecord): boolean {
  for (const [key, value] of Object.entries(draft)) {
    const initial = record.fields[key];
    if (Array.isArray(value) || Array.isArray(initial)) {
      const left = Array.isArray(value) ? value.join("\u0000") : String(value ?? "");
      const right = Array.isArray(initial) ? initial.join("\u0000") : String(initial ?? "");
      if (left !== right) return true;
      continue;
    }
    if ((value ?? null) !== (initial ?? null)) return true;
  }
  return false;
}

// START_BLOCK_RENDER_SHELL
export function EntityEditorShell({
  record,
  initialTab,
  readOnly = false,
  saving = false,
  saveError = null,
  statusMessage,
  onSave,
  onCancel,
  onReload,
  onAudit,
}: EntityEditorShellProps) {
  const schema = useMemo(() => buildEditorSchema(record.entityType, record.mode), [record.entityType, record.mode]);
  const statusLock = useMemo(
    () => deriveStatusLock(record.entityType, { status: record.status, posted: record.posted }),
    [record.entityType, record.posted, record.status],
  );
  const [draft, setDraft] = useState<Record<string, EditorFieldValue>>(() => toDraft(record));
  const [activeTab, setActiveTab] = useState<EditorTabId>(() => {
    if (initialTab !== undefined && schema.tabs.some((tab) => tab.id === initialTab)) return initialTab;
    const first = schema.tabs[0];
    return first === undefined ? "main" : first.id;
  });
  const [localErrors, setLocalErrors] = useState<readonly EditorFieldError[]>([]);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [showPrint, setShowPrint] = useState(false);
  const baseId = useId();
  const panelRef = useRef<HTMLElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const firstRender = useRef(true);
  const auditRef = useRef(onAudit);
  auditRef.current = onAudit;

  const dirty = useMemo(() => isDirty(draft, record), [draft, record]);

  useEffect(() => {
    setDraft(toDraft(record));
    setLocalErrors([]);
  }, [record.id, record.version]);

  useEffect(() => {
    // [EntityEditors][DynamicFormSchema][BLOCK_RENDER_POLICY] Fixed marker/outcome only.
    auditRef.current?.({ marker: EDITOR_AUDIT_MARKERS.renderPolicy, outcome: "rendered" });
  }, [schema, statusLock, record.version]);

  useEffect(() => {
    if (firstRender.current) {
      firstRender.current = false;
      return;
    }
    panelRef.current?.focus();
  }, [activeTab, showPrint]);

  useEffect(() => {
    if (!confirmDiscard) return;
    dialogRef.current?.querySelector<HTMLButtonElement>("button")?.focus();
  }, [confirmDiscard]);

  const serverFieldErrors = saveError === null ? [] : saveError.fieldErrors;
  const errorByField = useMemo(() => {
    const map = new Map<string, string>();
    for (const error of serverFieldErrors) map.set(error.field, error.message);
    for (const error of localErrors) if (!map.has(error.field)) map.set(error.field, error.message);
    return map;
  }, [localErrors, serverFieldErrors]);

  const presentation = saveError === null ? null : presentEditorError(saveError.code, saveError.message, saveError.fieldErrors);

  function updateField(key: string, value: EditorFieldValue) {
    setDraft((current) => ({ ...current, [key]: value }));
    setLocalErrors((current) => current.filter((error) => error.field !== key));
  }

  function requestSave() {
    const errors = validateEditorDraft(schema, record.policy, draft, statusLock);
    setLocalErrors(errors);
    if (errors.length > 0) {
      const first = errors[0];
      const target = first === undefined ? null : document.querySelector<HTMLElement>(`[data-field-key="${first.field}"] :is(input, textarea, select)`);
      target?.focus();
      return;
    }
    auditRef.current?.({ marker: EDITOR_AUDIT_MARKERS.save, outcome: "requested" });
    onSave(Object.freeze({ ...draft }));
  }

  function requestCancel() {
    if (dirty) {
      setConfirmDiscard(true);
      return;
    }
    onCancel();
  }

  function discardChanges() {
    setDraft(toDraft(record));
    setLocalErrors([]);
    setConfirmDiscard(false);
    auditRef.current?.({ marker: EDITOR_AUDIT_MARKERS.save, outcome: "rejected" });
    onCancel();
  }

  function selectTabByOffset(offset: number) {
    const index = schema.tabs.findIndex((tab) => tab.id === activeTab);
    if (index < 0) return;
    const next = schema.tabs[(index + offset + schema.tabs.length) % schema.tabs.length];
    if (next !== undefined) setActiveTab(next.id);
  }

  function handleTabKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === "ArrowRight") {
      event.preventDefault();
      selectTabByOffset(1);
    } else if (event.key === "ArrowLeft") {
      event.preventDefault();
      selectTabByOffset(-1);
    } else if (event.key === "Home") {
      event.preventDefault();
      const first = schema.tabs[0];
      if (first !== undefined) setActiveTab(first.id);
    } else if (event.key === "End") {
      event.preventDefault();
      const last = schema.tabs[schema.tabs.length - 1];
      if (last !== undefined) setActiveTab(last.id);
    }
  }

  const activeDefinition = schema.tabs.find((tab) => tab.id === activeTab);
  const tabPanelId = `${baseId}-panel-${activeTab}`;

  function renderPanel(tab: EditorTabDefinition, content: ReactNode) {
    return (
      <section
        ref={panelRef}
        id={tabPanelId}
        role="tabpanel"
        aria-labelledby={`${baseId}-tab-${tab.id}`}
        tabIndex={-1}
        className="sup-editor__panel"
      >
        {content}
      </section>
    );
  }

  if (showPrint) {
    return (
      <div className="sup-editor">
        <div className="sup-editor__toolbar">
          <Button variant="secondary" onClick={() => setShowPrint(false)}>Вернуться к форме</Button>
        </div>
        {renderPanel(activeDefinition ?? { id: "main", label: "Печать", kind: "form" }, <PrintDocumentView record={record} onAudit={onAudit} />)}
      </div>
    );
  }

  const tabFields = activeDefinition === undefined ? [] : resolveTabFields(schema, activeDefinition.id, record.policy, draft, statusLock);
  const visibleFields = tabFields.filter((resolved) => resolved.visible);

  let panelContent: ReactNode;
  if (activeDefinition === undefined) {
    panelContent = <p className="sup-editor__empty">Раздел не определён.</p>;
  } else {
    const tab = activeDefinition;
    panelContent = (
      <>
        {tab.kind === "comments" && record.entityType === "rfc" && record.status === RFC_CLOSED_STATUS ? (
          <p className="sup-editor__notice">Документ закрыт: добавление комментариев недоступно.</p>
        ) : null}
        {visibleFields.length === 0 ? null : (
          <div className="sup-editor__grid">
            {visibleFields.map((resolved) => (
              <FieldRenderer
                key={resolved.definition.key}
                resolved={resolved}
                value={draft[resolved.definition.key]}
                error={errorByField.get(resolved.definition.key)}
                linkOptions={record.linkOptions[resolved.definition.checklistOptionsKey ?? resolved.definition.key]}
                readOnly={readOnly || saving}
                onChange={updateField}
              />
            ))}
          </div>
        )}
        {tab.kind === "comments" ? <CommentsPanel comments={record.comments} mode={record.mode} /> : null}
        {tab.kind === "files" ? <FilesPanel files={record.files} /> : null}
        {tab.kind === "history" ? <HistoryTimeline revisions={record.history} /> : null}
        {tab.kind === "related" ? <RelatedDocumentsPanel documents={record.related} /> : null}
        {tab.kind === "release" ? (
          <>
            <ReleasePanel release={record.release} />
            {record.work.length === 0 ? null : <WorkJournal entries={record.work} />}
          </>
        ) : null}
        {tab.kind === "work" ? <WorkPanel tables={record.tables} tableKeys={tab.tableKeys ?? []} label={tab.label} /> : null}
        {tab.kind === "table" ? (tab.tableKeys ?? []).map((key) => (
          <TablePanel key={key} label={tab.label} table={record.tables[key]} />
        )) : null}
      </>
    );
  }

  return (
    <div className="sup-editor">
      <header className="sup-editor__header">
        <div>
          <p className="sup-eyebrow">{record.mode === "client" ? "Клиентский редактор" : "Редактор документа"}</p>
          <h2 className="sup-editor__title">{record.title}</h2>
          <p className="sup-editor__meta">
            Версия {record.version}
            {record.status === null ? "" : ` · ${record.status}`}
            {dirty ? " · есть несохранённые изменения" : ""}
          </p>
        </div>
        <div className="sup-editor__actions">
          {readOnly || record.mode === "client" ? (
            <Button variant="secondary" onClick={onCancel}>Закрыть</Button>
          ) : (
            <>
              <Button variant="primary" onClick={requestSave} disabled={saving || !dirty}>
                {saving ? "Сохранение…" : "Сохранить"}
              </Button>
              <Button variant="secondary" onClick={requestCancel} disabled={saving}>Отмена</Button>
            </>
          )}
          <Button variant="ghost" onClick={() => setShowPrint(true)}>Печать</Button>
        </div>
      </header>

      {readOnly ? <p className="sup-editor__notice" role="note">Режим только для чтения: изменения недоступны.</p> : null}
      {presentation === null ? null : (
        <div className="sup-editor__banner" role="alert" data-error-code={saveError?.code}>
          <p>{presentation.message}</p>
          {presentation.fieldErrors.length > 0 ? (
            <ul className="sup-editor__banner-list">
              {presentation.fieldErrors.map((error) => (
                <li key={error.field}>{error.message}</li>
              ))}
            </ul>
          ) : null}
          {onReload !== undefined && presentation.reloadable ? (
            <Button variant="secondary" onClick={onReload}>Загрузить актуальную версию</Button>
          ) : null}
        </div>
      )}
      {statusMessage === undefined ? null : <p className="sup-editor__status" role="status">{statusMessage}</p>}

      <div className="sup-editor__tablist" role="tablist" aria-label="Разделы документа" onKeyDown={handleTabKeyDown}>
        {schema.tabs.map((tab) => {
          const selected = tab.id === activeTab;
          return (
            <button
              key={tab.id}
              id={`${baseId}-tab-${tab.id}`}
              type="button"
              role="tab"
              aria-selected={selected}
              aria-controls={selected ? `${baseId}-panel-${tab.id}` : undefined}
              tabIndex={selected ? 0 : -1}
              className={`sup-editor__tab${selected ? " sup-editor__tab--active" : ""}`}
              onClick={() => setActiveTab(tab.id)}
            >
              {tab.label}
              {tab.readOnly === true ? <span className="sup-editor__tab-lock" aria-hidden="true"> 🔒</span> : null}
            </button>
          );
        })}
        {schema.tabs.length === 0 ? <p className="sup-editor__empty">Форма для этого режима в конфигурации не определена.</p> : null}
      </div>

      {schema.tabs.length === 0 ? null : renderPanel(activeDefinition ?? schema.tabs[0] ?? { id: "main", label: "Основная", kind: "form" }, panelContent)}

      {confirmDiscard ? (
        <div className="sup-editor__dialog-backdrop">
          <div
            ref={dialogRef}
            className="sup-editor__dialog"
            role="alertdialog"
            aria-modal="true"
            aria-labelledby={`${baseId}-discard-title`}
            aria-describedby={`${baseId}-discard-text`}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.preventDefault();
                setConfirmDiscard(false);
              }
            }}
          >
            <h3 id={`${baseId}-discard-title`}>Несохранённые изменения</h3>
            <p id={`${baseId}-discard-text`}>Изменения будут потеряны. Продолжить?</p>
            <div className="sup-editor__dialog-actions">
              <Button variant="primary" onClick={() => setConfirmDiscard(false)}>Продолжить редактирование</Button>
              <Button variant="secondary" onClick={discardChanges}>Отменить изменения</Button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
// END_BLOCK_RENDER_SHELL
// END_CONTRACT: EntityEditorShell
