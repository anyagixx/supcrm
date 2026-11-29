/**
 * M-069 service-desk styles. They consume the M-008 shell tokens and are delivered inline by the
 * workspace (the same pattern as SHELL_STYLES/WORKBENCH_STYLES), so no root stylesheet edit is required.
 */
export const SERVICE_DESK_STYLES = String.raw`
  .sup-service-desk { display: grid; gap: var(--sup-space-5); min-inline-size: 0; }
  .sup-service-desk :where(button, input, select, textarea, summary, [tabindex]):focus-visible {
    outline: 3px solid var(--sup-color-focus);
    outline-offset: 3px;
  }

  .sup-sd-visually-hidden {
    position: absolute !important;
    inline-size: 1px;
    block-size: 1px;
    padding: 0;
    margin: -1px;
    overflow: hidden;
    clip: rect(0 0 0 0);
    white-space: nowrap;
    border: 0;
  }

  .sup-sd-toolbar {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 13rem), 1fr));
    gap: var(--sup-space-3);
    border: 1px solid var(--sup-color-border);
    border-radius: var(--sup-radius-md);
    background: var(--sup-color-surface);
    padding: var(--sup-space-3) var(--sup-space-4);
    align-items: end;
  }
  .sup-sd-field { margin: 0; display: grid; gap: var(--sup-space-1); min-inline-size: 0; }
  .sup-sd-field__label { color: var(--sup-color-text-muted); font-size: 0.8125rem; font-weight: 700; }
  .sup-sd-input,
  .sup-sd-select,
  .sup-sd-textarea {
    font: inherit;
    inline-size: 100%;
    border: 1px solid var(--sup-color-border);
    border-radius: var(--sup-radius-sm);
    background: var(--sup-color-surface);
    color: var(--sup-color-text);
    padding: 0.4rem 0.6rem;
    max-inline-size: 100%;
  }
  .sup-sd-input,
  .sup-sd-select { min-block-size: 2.5rem; }
  .sup-sd-textarea { min-block-size: 5.5rem; resize: vertical; }
  .sup-sd-toolbar__actions { display: flex; flex-wrap: wrap; gap: var(--sup-space-2); }

  .sup-sd-queue { display: grid; gap: var(--sup-space-3); min-inline-size: 0; }
  .sup-sd-queue__summary { margin: 0; color: var(--sup-color-text-muted); font-size: 0.875rem; }
  .sup-sd-table-wrapper {
    overflow: auto;
    border: 1px solid var(--sup-color-border);
    border-radius: var(--sup-radius-md);
    background: var(--sup-color-surface);
  }
  .sup-sd-table { border-collapse: collapse; inline-size: 100%; min-inline-size: 52rem; font-size: 0.875rem; }
  .sup-sd-table th,
  .sup-sd-table td {
    border-block-end: 1px solid var(--sup-color-border);
    padding: var(--sup-space-2) var(--sup-space-3);
    text-align: start;
    vertical-align: top;
  }
  .sup-sd-table thead th {
    position: sticky;
    inset-block-start: 0;
    z-index: 1;
    background: var(--sup-color-surface-subtle);
    font-size: 0.75rem;
    font-weight: 800;
    white-space: nowrap;
  }
  .sup-sd-table tbody tr:nth-child(even) td { background: rgb(244 247 251 / 55%); }
  .sup-sd-table__number { font-variant-numeric: tabular-nums; white-space: nowrap; }
  .sup-sd-open {
    appearance: none;
    border: 0;
    background: transparent;
    color: var(--sup-color-primary);
    font: inherit;
    font-weight: 800;
    padding: 0;
    text-decoration: underline;
    text-underline-offset: 2px;
    cursor: pointer;
  }
  .sup-sd-badge {
    display: inline-flex;
    align-items: center;
    border-radius: 999px;
    background: var(--sup-color-info-bg);
    color: var(--sup-color-info);
    padding: 0.1rem 0.55rem;
    font-size: 0.75rem;
    font-weight: 700;
    white-space: nowrap;
  }
  .sup-sd-pagination {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: var(--sup-space-2);
  }
  .sup-sd-page-status { margin: 0; color: var(--sup-color-text-muted); font-size: 0.875rem; }

  .sup-sd-state {
    margin: 0;
    border: 1px dashed var(--sup-color-border);
    border-radius: var(--sup-radius-md);
    background: var(--sup-color-surface);
    padding: var(--sup-space-4);
    color: var(--sup-color-text-muted);
  }
  .sup-sd-state--error {
    border-style: solid;
    border-inline-start: 4px solid var(--sup-color-danger);
    color: var(--sup-color-text);
    display: grid;
    justify-items: start;
    gap: var(--sup-space-2);
  }
  .sup-sd-state p { margin: 0; }

  .sup-sd-detail { display: grid; gap: var(--sup-space-4); min-inline-size: 0; }
  .sup-sd-detail__head { display: grid; gap: var(--sup-space-1); }
  .sup-sd-detail__eyebrow { margin: 0; color: var(--sup-color-text-muted); font-size: 0.8125rem; font-weight: 700; }
  .sup-sd-detail__title { margin: 0; font-size: 1.5rem; line-height: 1.25; overflow-wrap: anywhere; }
  .sup-sd-detail__meta { display: flex; flex-wrap: wrap; gap: var(--sup-space-2); align-items: center; }
  .sup-sd-detail-list {
    display: grid;
    grid-template-columns: minmax(9rem, auto) minmax(0, 1fr);
    gap: var(--sup-space-2) var(--sup-space-4);
    margin: 0;
    border: 1px solid var(--sup-color-border);
    border-radius: var(--sup-radius-md);
    background: var(--sup-color-surface);
    padding: var(--sup-space-4);
    font-size: 0.875rem;
  }
  .sup-sd-detail-list div { display: contents; }
  .sup-sd-detail-list dt { color: var(--sup-color-text-muted); font-weight: 700; }
  .sup-sd-detail-list dd { margin: 0; overflow-wrap: anywhere; white-space: pre-wrap; }

  .sup-sd-links { display: grid; gap: var(--sup-space-2); }
  .sup-sd-section-title { margin: 0; font-size: 1.125rem; }
  .sup-sd-note { margin: 0; color: var(--sup-color-text-muted); font-size: 0.8125rem; line-height: 1.45; }
  .sup-sd-link-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 16rem), 1fr));
    gap: var(--sup-space-3);
  }
  .sup-sd-link-card {
    border: 1px solid var(--sup-color-border);
    border-radius: var(--sup-radius-md);
    background: var(--sup-color-surface);
    padding: var(--sup-space-3) var(--sup-space-4);
    display: grid;
    gap: var(--sup-space-1);
    font-size: 0.875rem;
  }
  .sup-sd-link-card__title { margin: 0; font-size: 0.9375rem; }
  .sup-sd-link-card dl { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 0.15rem var(--sup-space-3); margin: 0; }
  .sup-sd-link-card dt { color: var(--sup-color-text-muted); font-weight: 700; }
  .sup-sd-link-card dd { margin: 0; overflow-wrap: anywhere; }

  .sup-sd-action {
    border: 1px solid var(--sup-color-border);
    border-radius: var(--sup-radius-md);
    background: var(--sup-color-surface);
    padding: var(--sup-space-4);
    display: grid;
    gap: var(--sup-space-2);
    justify-items: start;
  }
  .sup-sd-action__row { display: flex; flex-wrap: wrap; gap: var(--sup-space-2); align-items: end; }
  .sup-sd-action__hint { margin: 0; color: var(--sup-color-text-muted); font-size: 0.8125rem; }
  .sup-sd-refusal {
    margin: 0;
    border-radius: var(--sup-radius-sm);
    border: 1px solid var(--sup-color-danger);
    background: var(--sup-color-danger-bg);
    color: var(--sup-color-text);
    padding: var(--sup-space-2) var(--sup-space-3);
    font-size: 0.875rem;
    display: grid;
    gap: 0.15rem;
  }
  .sup-sd-refusal__code { font-size: 0.75rem; font-weight: 800; letter-spacing: 0.02em; }
  .sup-sd-success { margin: 0; color: var(--sup-color-success, var(--sup-color-info)); font-size: 0.875rem; font-weight: 700; }

  .sup-sd-form {
    display: grid;
    gap: var(--sup-space-4);
    border: 1px solid var(--sup-color-border);
    border-radius: var(--sup-radius-md);
    background: var(--sup-color-surface);
    padding: var(--sup-space-4);
  }
  .sup-sd-form-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 15rem), 1fr));
    gap: var(--sup-space-3);
    margin: 0;
    border: 0;
    padding: 0;
  }
  .sup-sd-form-grid legend { padding: 0; margin-block-end: var(--sup-space-2); font-weight: 800; }
  .sup-sd-form__wide { grid-column: 1 / -1; }
  .sup-sd-form__actions { display: flex; flex-wrap: wrap; gap: var(--sup-space-2); }
  .sup-sd-field__error { color: var(--sup-color-danger); font-size: 0.75rem; font-weight: 700; }

  @media (max-width: 760px) {
    .sup-sd-detail-list { grid-template-columns: minmax(0, 1fr); gap: var(--sup-space-1); }
    .sup-sd-detail-list dd { margin-block-end: var(--sup-space-2); }
  }

  @media (prefers-reduced-motion: reduce) {
    .sup-service-desk *, .sup-service-desk *::before, .sup-service-desk *::after { transition: none !important; }
  }
`;
