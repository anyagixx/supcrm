/**
 * M-070 finance workspace styles. They consume the M-008 shell tokens and are delivered inline
 * by the container (the same pattern as SHELL_STYLES / WORKBENCH_STYLES), so no root stylesheet
 * or shell edit is required.
 */
export const FINANCE_STYLES = String.raw`
  .sup-finance { display: grid; gap: var(--sup-space-5); min-inline-size: 0; }
  .sup-finance :where(button, select, input, [tabindex]):focus-visible {
    outline: 3px solid var(--sup-color-focus);
    outline-offset: 3px;
  }

  .sup-finance__toolbar {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-end;
    gap: var(--sup-space-3) var(--sup-space-5);
    border: 1px solid var(--sup-color-border);
    border-radius: var(--sup-radius-md);
    background: var(--sup-color-surface);
    padding: var(--sup-space-3) var(--sup-space-4);
  }
  .sup-finance__field { margin: 0; display: grid; gap: var(--sup-space-1); min-inline-size: min(100%, 15rem); }
  .sup-finance__label { color: var(--sup-color-text-muted); font-size: 0.8125rem; font-weight: 700; }
  .sup-finance__select {
    font: inherit;
    min-block-size: 2.5rem;
    border: 1px solid var(--sup-color-border);
    border-radius: var(--sup-radius-sm);
    background: var(--sup-color-surface);
    color: var(--sup-color-text);
    padding: 0.35rem 0.6rem;
    max-inline-size: 100%;
  }
  .sup-finance__period { margin: 0; color: var(--sup-color-text-muted); font-size: 0.875rem; font-variant-numeric: tabular-nums; }

  .sup-finance__nav { display: flex; flex-wrap: wrap; gap: var(--sup-space-2); align-items: center; }

  .sup-finance__section { display: grid; gap: var(--sup-space-4); min-inline-size: 0; }
  .sup-finance__section-header { display: grid; gap: var(--sup-space-1); }
  .sup-finance__section-title { margin: 0; font-size: 1.125rem; }
  .sup-finance__section-description { margin: 0; color: var(--sup-color-text-muted); font-size: 0.875rem; }

  .sup-finance__cards {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 14rem), 1fr));
    gap: var(--sup-space-3);
  }
  .sup-finance__card {
    display: grid;
    gap: var(--sup-space-1);
    align-content: start;
    border: 1px solid var(--sup-color-border);
    border-radius: var(--sup-radius-md);
    background: var(--sup-color-surface);
    box-shadow: var(--sup-shadow-sm);
    padding: var(--sup-space-4);
    min-inline-size: 0;
  }
  .sup-finance__card-label { margin: 0; color: var(--sup-color-text-muted); font-size: 0.8125rem; font-weight: 700; }
  .sup-finance__amount {
    margin: 0;
    font-size: 1.375rem;
    font-weight: 800;
    letter-spacing: -0.01em;
    font-variant-numeric: tabular-nums;
    overflow-wrap: anywhere;
  }
  .sup-finance__hint { margin: 0; color: var(--sup-color-text-muted); font-size: 0.75rem; line-height: 1.4; }

  .sup-finance__reconcile {
    display: grid;
    gap: var(--sup-space-1);
    border: 1px solid var(--sup-color-border);
    border-inline-start: 4px solid var(--sup-color-text-muted);
    border-radius: var(--sup-radius-md);
    background: var(--sup-color-surface);
    padding: var(--sup-space-3) var(--sup-space-4);
  }
  .sup-finance__reconcile--reconciled { border-inline-start-color: var(--sup-color-success); }
  .sup-finance__reconcile--empty { border-inline-start-color: var(--sup-color-text-muted); }
  .sup-finance__reconcile--mismatch { border-inline-start-color: var(--sup-color-warning); background: var(--sup-color-warning-bg); }
  .sup-finance__reconcile--unavailable { border-inline-start-color: var(--sup-color-danger); background: var(--sup-color-danger-bg); }
  .sup-finance__reconcile-title { margin: 0; font-size: 0.9375rem; }
  .sup-finance__reconcile-label { margin: 0; font-weight: 700; }
  .sup-finance__reconcile-detail { margin: 0; color: var(--sup-color-text-muted); font-size: 0.8125rem; line-height: 1.45; }
  .sup-finance__reconcile-diagnostic {
    display: grid;
    gap: 2px;
    margin: var(--sup-space-1) 0 0;
    font-size: 0.8125rem;
    font-variant-numeric: tabular-nums;
  }
  .sup-finance__reconcile-row { display: flex; justify-content: space-between; gap: var(--sup-space-3); }
  .sup-finance__reconcile-row dt { color: var(--sup-color-text-muted); }
  .sup-finance__reconcile-row dd { margin: 0; font-weight: 700; overflow-wrap: anywhere; }

  .sup-finance__state {
    margin: 0;
    border: 1px dashed var(--sup-color-border);
    border-radius: var(--sup-radius-md);
    background: var(--sup-color-surface);
    padding: var(--sup-space-4);
    color: var(--sup-color-text-muted);
  }
  .sup-finance__state--error {
    border-style: solid;
    border-inline-start: 4px solid var(--sup-color-danger);
    color: var(--sup-color-text);
  }
  .sup-finance__state p { margin: 0 0 var(--sup-space-2); }
  .sup-finance__state p:last-child { margin-block-end: 0; }

  .sup-finance__note {
    margin: 0;
    border-radius: var(--sup-radius-sm);
    background: var(--sup-color-info-bg);
    color: var(--sup-color-info);
    padding: var(--sup-space-2) var(--sup-space-3);
    font-size: 0.8125rem;
  }

  .sup-finance__table-wrapper {
    overflow: auto;
    border: 1px solid var(--sup-color-border);
    border-radius: var(--sup-radius-md);
    background: var(--sup-color-surface);
  }
  .sup-finance__table { border-collapse: collapse; inline-size: 100%; min-inline-size: 40rem; font-size: 0.875rem; }
  .sup-finance__table caption {
    caption-side: top;
    text-align: start;
    padding: var(--sup-space-2) var(--sup-space-3);
    font-weight: 800;
    border-block-end: 1px solid var(--sup-color-border);
  }
  .sup-finance__table th, .sup-finance__table td {
    border-block-end: 1px solid var(--sup-color-border);
    padding: var(--sup-space-2) var(--sup-space-3);
    text-align: start;
    vertical-align: top;
  }
  .sup-finance__table thead th {
    background: var(--sup-color-surface-subtle);
    font-size: 0.75rem;
    font-weight: 800;
    white-space: nowrap;
  }
  .sup-finance__table tfoot th, .sup-finance__table tfoot td {
    background: var(--sup-color-surface-subtle);
    font-weight: 800;
    border-block-start: 2px solid var(--sup-color-border);
    border-block-end: 0;
  }
  .sup-finance__table tbody tr:nth-child(even) td { background: rgb(244 247 251 / 55%); }
  .sup-finance__cell--end { text-align: end; font-variant-numeric: tabular-nums; white-space: nowrap; }

  .sup-finance__deferred {
    display: grid;
    gap: var(--sup-space-2);
    border: 1px solid var(--sup-color-border);
    border-inline-start: 4px solid var(--sup-color-warning);
    border-radius: var(--sup-radius-md);
    background: var(--sup-color-warning-bg);
    padding: var(--sup-space-4);
  }
  .sup-finance__deferred-title { margin: 0; font-size: 1rem; }
  .sup-finance__deferred p { margin: 0; line-height: 1.5; }
  .sup-finance__blocked { margin: 0; padding-inline-start: var(--sup-space-5); display: grid; gap: var(--sup-space-1); }
  .sup-finance__report-meta { margin: 0; color: var(--sup-color-text-muted); font-size: 0.8125rem; }
  .sup-finance__report-toolbar { display: flex; flex-wrap: wrap; align-items: flex-end; gap: var(--sup-space-3); }
  .sup-finance__actions { display: flex; flex-wrap: wrap; gap: var(--sup-space-2); }
  .sup-finance__refusal-reason { margin: 0; font-size: 0.8125rem; color: var(--sup-color-text-muted); }
  .sup-finance__code { font-variant-numeric: tabular-nums; }

  @media (max-width: 720px) {
    .sup-finance__toolbar { align-items: stretch; }
    .sup-finance__field { min-inline-size: 100%; }
  }

  @media (prefers-reduced-motion: reduce) {
    .sup-finance *, .sup-finance *::before, .sup-finance *::after { transition: none !important; }
  }
`;
