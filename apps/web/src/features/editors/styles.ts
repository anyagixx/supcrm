/**
 * M-051 editor styles. They consume the M-008 shell tokens and are delivered inline by the container
 * (the same pattern as SHELL_STYLES/WORKBENCH_STYLES), so no root stylesheet or shell edit is required.
 */
export const EDITOR_STYLES = String.raw`
  .sup-editor { display: grid; gap: var(--sup-space-4); min-inline-size: 0; }
  .sup-editor :where(button, input, select, textarea, summary, [tabindex]):focus-visible {
    outline: 3px solid var(--sup-color-focus);
    outline-offset: 2px;
  }

  .sup-editor__header {
    display: flex;
    flex-wrap: wrap;
    gap: var(--sup-space-3);
    align-items: flex-start;
    justify-content: space-between;
  }
  .sup-editor__title { margin: 0 0 var(--sup-space-1); font-size: 1.35rem; line-height: 1.3; }
  .sup-editor__meta { margin: 0; color: var(--sup-color-text-muted); font-size: 0.875rem; }
  .sup-editor__actions { display: flex; flex-wrap: wrap; gap: var(--sup-space-2); align-items: center; }

  .sup-editor__tablist {
    display: flex;
    flex-wrap: wrap;
    gap: var(--sup-space-1);
    padding-block-end: var(--sup-space-2);
    border-block-end: 1px solid var(--sup-color-border);
  }
  .sup-editor__tab {
    border: 1px solid var(--sup-color-border);
    background: var(--sup-color-surface);
    color: var(--sup-color-text);
    border-radius: var(--sup-radius-sm) var(--sup-radius-sm) 0 0;
    padding: var(--sup-space-2) var(--sup-space-3);
    font: inherit;
    font-size: 0.9rem;
    cursor: pointer;
    white-space: nowrap;
  }
  .sup-editor__tab--active {
    background: var(--sup-color-primary);
    border-color: var(--sup-color-primary);
    color: var(--sup-color-primary-contrast);
  }
  .sup-editor__tab-lock { font-size: 0.75rem; }

  .sup-editor__panel {
    display: grid;
    gap: var(--sup-space-4);
    padding: var(--sup-space-4);
    background: var(--sup-color-surface);
    border: 1px solid var(--sup-color-border);
    border-radius: var(--sup-radius-md);
    box-shadow: var(--sup-shadow-sm);
    min-inline-size: 0;
  }
  .sup-editor__panel:focus-visible { outline: 3px solid var(--sup-color-focus); outline-offset: 2px; }

  .sup-editor__grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 16rem), 1fr));
    gap: var(--sup-space-4);
    align-items: start;
  }
  .sup-editor__field { display: grid; gap: var(--sup-space-1); min-inline-size: 0; }
  .sup-editor__field--locked { padding-inline-start: var(--sup-space-2); border-inline-start: 3px solid var(--sup-color-border); }
  .sup-editor__field--computed { align-content: start; }
  .sup-editor__label { font-size: 0.875rem; font-weight: 700; color: var(--sup-color-text); }
  .sup-editor__required { color: var(--sup-color-danger); }
  .sup-editor__input,
  .sup-editor__checkbox {
    font: inherit;
    min-inline-size: 0;
  }
  .sup-editor__input {
    inline-size: 100%;
    padding: var(--sup-space-2);
    border: 1px solid var(--sup-color-border);
    border-radius: var(--sup-radius-sm);
    background: var(--sup-color-surface);
    color: var(--sup-color-text);
  }
  .sup-editor__input--textarea { resize: vertical; min-block-size: 5.5rem; }
  .sup-editor__input[readonly] { background: var(--sup-color-surface-subtle); color: var(--sup-color-text-muted); }
  .sup-editor__input:disabled, .sup-editor__checkbox:disabled { cursor: not-allowed; opacity: 0.75; }
  .sup-editor__input[aria-invalid="true"] { border-color: var(--sup-color-danger); box-shadow: 0 0 0 1px var(--sup-color-danger); }

  .sup-editor__checkbox-row { display: flex; gap: var(--sup-space-2); align-items: center; }
  .sup-editor__checklist { border: 1px solid var(--sup-color-border); border-radius: var(--sup-radius-sm); padding: var(--sup-space-2); }
  .sup-editor__checklist-list { list-style: none; margin: 0; padding: 0; display: grid; gap: var(--sup-space-1); }
  .sup-editor__checklist-item { display: flex; gap: var(--sup-space-2); align-items: center; font-size: 0.9rem; }

  .sup-editor__computed {
    display: block;
    padding: var(--sup-space-2);
    background: var(--sup-color-surface-subtle);
    border-radius: var(--sup-radius-sm);
    font-variant-numeric: tabular-nums;
  }
  .sup-editor__hint { margin: 0; font-size: 0.8rem; color: var(--sup-color-text-muted); }
  .sup-editor__reason { margin: 0; font-size: 0.8rem; color: var(--sup-color-warning); }
  .sup-editor__error { margin: 0; font-size: 0.8rem; color: var(--sup-color-danger); font-weight: 700; }
  .sup-editor__empty { margin: 0; color: var(--sup-color-text-muted); font-size: 0.9rem; }
  .sup-editor__notice { margin: 0; padding: var(--sup-space-2) var(--sup-space-3); background: var(--sup-color-info-bg); color: var(--sup-color-info); border-radius: var(--sup-radius-sm); }
  .sup-editor__status { margin: 0; padding: var(--sup-space-2) var(--sup-space-3); background: var(--sup-color-success-bg); color: var(--sup-color-success); border-radius: var(--sup-radius-sm); font-weight: 700; }
  .sup-editor__loading { margin: 0; color: var(--sup-color-text-muted); }

  .sup-editor__banner {
    display: grid;
    gap: var(--sup-space-2);
    padding: var(--sup-space-3);
    background: var(--sup-color-danger-bg);
    color: var(--sup-color-danger);
    border: 1px solid var(--sup-color-danger);
    border-radius: var(--sup-radius-sm);
  }
  .sup-editor__banner p { margin: 0; }
  .sup-editor__banner-list { margin: 0; padding-inline-start: var(--sup-space-5); font-size: 0.9rem; }

  .sup-editor__toolbar { display: flex; flex-wrap: wrap; gap: var(--sup-space-2); }

  .sup-editor__stack { display: grid; gap: var(--sup-space-2); }
  .sup-editor__panel-title { margin: 0; font-size: 1rem; }
  .sup-editor__comment-list { list-style: none; margin: 0; padding: 0; display: grid; gap: var(--sup-space-2); }
  .sup-editor__comment { padding: var(--sup-space-2); border: 1px solid var(--sup-color-border); border-radius: var(--sup-radius-sm); }
  .sup-editor__comment--internal { background: var(--sup-color-surface-subtle); }
  .sup-editor__comment-meta { margin: 0 0 var(--sup-space-1); font-size: 0.8rem; color: var(--sup-color-text-muted); }
  .sup-editor__comment-body { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; }

  .sup-editor__file-list, .sup-editor__journal, .sup-editor__related { list-style: none; margin: 0; padding: 0; display: grid; gap: var(--sup-space-2); }
  .sup-editor__file, .sup-editor__journal-row, .sup-editor__related-row { display: flex; flex-wrap: wrap; gap: var(--sup-space-2); align-items: baseline; }
  .sup-editor__file-name { font-weight: 700; }
  .sup-editor__file-meta, .sup-editor__related-status { color: var(--sup-color-text-muted); font-size: 0.85rem; }
  .sup-editor__related-type { font-weight: 700; }

  .sup-editor__table-wrap { overflow-x: auto; }
  .sup-editor__table { border-collapse: collapse; inline-size: 100%; font-size: 0.9rem; }
  .sup-editor__table caption { text-align: start; font-weight: 700; padding-block-end: var(--sup-space-2); }
  .sup-editor__table th, .sup-editor__table td { border: 1px solid var(--sup-color-border); padding: var(--sup-space-2); text-align: start; }
  .sup-editor__table th { background: var(--sup-color-surface-subtle); }

  .sup-editor__history { display: grid; gap: var(--sup-space-2); }
  .sup-editor__history-list { list-style: none; margin: 0; padding: 0; display: grid; gap: var(--sup-space-3); }
  .sup-editor__history-item { padding: var(--sup-space-3); border: 1px solid var(--sup-color-border); border-radius: var(--sup-radius-sm); }
  .sup-editor__history-head { display: flex; flex-wrap: wrap; gap: var(--sup-space-2); font-size: 0.85rem; color: var(--sup-color-text-muted); }
  .sup-editor__history-version { font-weight: 700; color: var(--sup-color-text); }
  .sup-editor__history-summary { margin: var(--sup-space-1) 0; }
  .sup-editor__history-changes { margin: 0; display: grid; gap: var(--sup-space-1); }
  .sup-editor__history-changes dt { font-size: 0.8rem; color: var(--sup-color-text-muted); }
  .sup-editor__history-changes dd { margin: 0; font-size: 0.9rem; }
  .sup-editor__history-before { text-decoration: line-through; color: var(--sup-color-text-muted); }

  .sup-editor__summary { margin: 0; display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 12rem), 1fr)); gap: var(--sup-space-2); }
  .sup-editor__summary dt { font-size: 0.8rem; color: var(--sup-color-text-muted); }
  .sup-editor__summary dd { margin: 0; }

  .sup-editor__dialog-backdrop {
    position: fixed; inset: 0; display: grid; place-items: center;
    background: rgb(23 32 51 / 45%); padding: var(--sup-space-4); z-index: 40;
  }
  .sup-editor__dialog {
    max-inline-size: 30rem; display: grid; gap: var(--sup-space-3);
    padding: var(--sup-space-5); background: var(--sup-color-surface);
    border-radius: var(--sup-radius-md); box-shadow: var(--sup-shadow-md);
  }
  .sup-editor__dialog h3 { margin: 0; }
  .sup-editor__dialog p { margin: 0; }
  .sup-editor__dialog-actions { display: flex; flex-wrap: wrap; gap: var(--sup-space-2); }

  .sup-editor__print {
    display: grid; gap: var(--sup-space-4); padding: var(--sup-space-5);
    background: #fff; color: #172033; border: 1px solid var(--sup-color-border); border-radius: var(--sup-radius-md);
  }
  .sup-editor__print-title { margin: 0; font-size: 1.25rem; }
  .sup-editor__print-meta { margin: 0; color: var(--sup-color-text-muted); font-size: 0.85rem; }
  .sup-editor__print-fields { margin: 0; display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 14rem), 1fr)); gap: var(--sup-space-3); }
  .sup-editor__print-fields dt { font-size: 0.8rem; color: var(--sup-color-text-muted); }
  .sup-editor__print-fields dd { margin: 0; overflow-wrap: anywhere; }
  .sup-editor__print-signatures { display: flex; flex-wrap: wrap; gap: var(--sup-space-6); border-block-start: 1px solid var(--sup-color-border); padding-block-start: var(--sup-space-4); }
  .sup-editor__signature { display: grid; gap: var(--sup-space-1); min-inline-size: 12rem; }
  .sup-editor__signature-role { font-weight: 700; font-size: 0.9rem; }
  .sup-editor__signature-line { display: block; border-block-end: 1px solid #172033; block-size: 1.5rem; }
  .sup-editor__signature-caption { font-size: 0.75rem; color: var(--sup-color-text-muted); }
  .sup-editor__print-note { margin: 0; font-size: 0.8rem; color: var(--sup-color-text-muted); }
`;
