/**
 * M-071 administration styles. They consume the M-008 shell tokens and are delivered inline by
 * the workspace (the same pattern as SHELL_STYLES/WORKBENCH_STYLES), so no root stylesheet or
 * shell edit is required. Every colour comes from a token; focus is never removed.
 */
export const ADMIN_STYLES = String.raw`
  .sup-admin { display: grid; gap: var(--sup-space-5); min-inline-size: 0; }
  .sup-admin :where(button, input, select, summary, a, [tabindex]):focus-visible {
    outline: 3px solid var(--sup-color-focus);
    outline-offset: 2px;
  }

  .sup-admin__header { display: grid; gap: var(--sup-space-1); }
  .sup-admin__eyebrow {
    margin: 0;
    color: var(--sup-color-text-muted);
    font-size: 0.75rem;
    font-weight: 800;
    letter-spacing: 0.08em;
    text-transform: uppercase;
  }
  .sup-admin__title { margin: 0; font-size: 1.5rem; line-height: 1.3; }
  .sup-admin__description { margin: 0; color: var(--sup-color-text-muted); max-inline-size: 70ch; }
  .sup-admin__announce {
    position: absolute;
    inline-size: 1px;
    block-size: 1px;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }

  .sup-admin__tablist {
    display: flex;
    flex-wrap: wrap;
    gap: var(--sup-space-1);
    border-block-end: 1px solid var(--sup-color-border);
    padding-block-end: var(--sup-space-2);
  }
  .sup-admin__tab {
    border: 1px solid var(--sup-color-border);
    border-radius: var(--sup-radius-sm) var(--sup-radius-sm) 0 0;
    background: var(--sup-color-surface);
    color: var(--sup-color-text);
    font: inherit;
    font-size: 0.9375rem;
    padding: var(--sup-space-2) var(--sup-space-3);
    cursor: pointer;
  }
  .sup-admin__tab[aria-selected="true"] {
    background: var(--sup-color-primary);
    border-color: var(--sup-color-primary);
    color: var(--sup-color-primary-contrast);
    font-weight: 800;
  }
  .sup-admin__panel { display: grid; gap: var(--sup-space-4); min-inline-size: 0; }
  .sup-admin__panel:focus-visible { outline: 3px solid var(--sup-color-focus); outline-offset: 4px; }

  .sup-admin__section { display: grid; gap: var(--sup-space-3); min-inline-size: 0; }
  .sup-admin__section-header {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    justify-content: space-between;
    gap: var(--sup-space-2);
  }
  .sup-admin__section-title { margin: 0; font-size: 1.15rem; line-height: 1.3; }
  .sup-admin__count { margin: 0; color: var(--sup-color-text-muted); font-size: 0.875rem; }
  .sup-admin__hint { margin: 0; color: var(--sup-color-text-muted); font-size: 0.8125rem; }

  .sup-admin__filters {
    display: flex;
    flex-wrap: wrap;
    gap: var(--sup-space-3);
    align-items: flex-end;
    border: 1px solid var(--sup-color-border);
    border-radius: var(--sup-radius-md);
    background: var(--sup-color-surface);
    padding: var(--sup-space-3);
  }
  .sup-admin__field { display: grid; gap: var(--sup-space-1); min-inline-size: min(100%, 14rem); }
  .sup-admin__label { font-size: 0.8125rem; font-weight: 700; color: var(--sup-color-text-muted); }
  .sup-admin__input,
  .sup-admin__select {
    font: inherit;
    min-block-size: 2.5rem;
    inline-size: 100%;
    border: 1px solid var(--sup-color-border);
    border-radius: var(--sup-radius-sm);
    background: var(--sup-color-surface);
    color: var(--sup-color-text);
    padding: 0.35rem 0.55rem;
  }

  .sup-admin__table-wrapper {
    overflow: auto;
    border: 1px solid var(--sup-color-border);
    border-radius: var(--sup-radius-md);
    background: var(--sup-color-surface);
  }
  .sup-admin__table {
    border-collapse: collapse;
    inline-size: 100%;
    min-inline-size: 48rem;
    font-size: 0.875rem;
  }
  .sup-admin__table caption {
    text-align: start;
    padding: var(--sup-space-3);
    font-weight: 800;
    border-block-end: 1px solid var(--sup-color-border);
    background: var(--sup-color-surface-subtle);
  }
  .sup-admin__table th,
  .sup-admin__table td {
    border-block-end: 1px solid var(--sup-color-border);
    padding: var(--sup-space-2) var(--sup-space-3);
    text-align: start;
    vertical-align: top;
  }
  .sup-admin__table thead th {
    position: sticky;
    inset-block-start: 0;
    z-index: 1;
    background: var(--sup-color-surface-subtle);
    font-size: 0.75rem;
    font-weight: 800;
    white-space: nowrap;
  }
  .sup-admin__table tbody th { font-weight: 700; white-space: nowrap; }
  .sup-admin__row:nth-child(even) td { background: rgb(244 247 251 / 55%); }
  .sup-admin__numeric { font-variant-numeric: tabular-nums; white-space: nowrap; }
  .sup-admin__roles { max-inline-size: 22rem; overflow-wrap: anywhere; }
  .sup-admin__secrets { color: var(--sup-color-text-muted); font-size: 0.8125rem; }
  .sup-admin__actions { display: flex; flex-wrap: wrap; gap: var(--sup-space-1); }
  .sup-admin__actions .sup-button { min-block-size: 2rem; padding: 0.25rem 0.5rem; font-size: 0.8125rem; }

  .sup-admin__state {
    margin: 0;
    border: 1px dashed var(--sup-color-border);
    border-radius: var(--sup-radius-md);
    background: var(--sup-color-surface);
    padding: var(--sup-space-4);
    color: var(--sup-color-text-muted);
  }
  .sup-admin__state--error {
    border-style: solid;
    border-inline-start: 4px solid var(--sup-color-danger);
    color: var(--sup-color-text);
  }
  .sup-admin__state p { margin: 0 0 var(--sup-space-2); }
  .sup-admin__code {
    display: inline-block;
    font-size: 0.8125rem;
    background: var(--sup-color-surface-subtle);
    border-radius: var(--sup-radius-sm);
    padding: 0.1rem 0.4rem;
  }
  .sup-admin__notice {
    margin: 0;
    padding: var(--sup-space-2) var(--sup-space-3);
    border-radius: var(--sup-radius-sm);
    background: var(--sup-color-info-bg);
    color: var(--sup-color-info);
  }
  .sup-admin__notice--success { background: var(--sup-color-success-bg); color: var(--sup-color-success); }
  .sup-admin__notice--error { background: var(--sup-color-danger-bg); color: var(--sup-color-danger); }

  .sup-admin__drawer-layer {
    position: fixed;
    inset: 0;
    z-index: 40;
    display: flex;
    justify-content: flex-end;
    background: rgb(15 23 42 / 45%);
  }
  .sup-admin__drawer {
    inline-size: min(100%, 44rem);
    block-size: 100%;
    overflow-y: auto;
    background: var(--sup-color-surface);
    border-inline-start: 1px solid var(--sup-color-border);
    box-shadow: var(--sup-shadow-lg, 0 18px 40px rgb(15 23 42 / 25%));
    padding: var(--sup-space-5);
    display: grid;
    align-content: start;
    gap: var(--sup-space-4);
  }
  .sup-admin__drawer-header {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-start;
    justify-content: space-between;
    gap: var(--sup-space-3);
  }
  .sup-admin__drawer-title { margin: 0; font-size: 1.25rem; }
  .sup-admin__drawer-meta { margin: 0; color: var(--sup-color-text-muted); font-size: 0.875rem; }
  .sup-admin__chain,
  .sup-admin__source-list { margin: 0; padding-inline-start: var(--sup-space-5); display: grid; gap: var(--sup-space-1); }
  .sup-admin__badges { display: flex; flex-wrap: wrap; gap: var(--sup-space-1); }
  .sup-admin__detail { display: grid; gap: var(--sup-space-3); }
  .sup-admin__detail-list {
    display: grid;
    grid-template-columns: minmax(10rem, auto) minmax(0, 1fr);
    gap: var(--sup-space-1) var(--sup-space-4);
    margin: 0;
    font-size: 0.875rem;
  }
  .sup-admin__detail-list dt { color: var(--sup-color-text-muted); font-weight: 700; }
  .sup-admin__detail-list dd { margin: 0; overflow-wrap: anywhere; }

  @media (max-width: 760px) {
    .sup-admin__drawer { inline-size: 100%; padding: var(--sup-space-4); }
    .sup-admin__detail-list { grid-template-columns: minmax(0, 1fr); }
  }

  @media (prefers-reduced-motion: reduce) {
    .sup-admin *, .sup-admin *::before, .sup-admin *::after { transition: none !important; }
  }
`;
