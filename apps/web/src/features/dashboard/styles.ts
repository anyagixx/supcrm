/**
 * M-050 workbench styles. They consume the M-008 shell tokens and are delivered inline by the
 * container (the same pattern as SHELL_STYLES) so no root stylesheet or shell edit is required.
 */
export const WORKBENCH_STYLES = String.raw`
  .sup-workbench { display: grid; gap: var(--sup-space-5); min-inline-size: 0; }
  .sup-workbench :where(button, input, summary, [tabindex]):focus-visible {
    outline: 3px solid var(--sup-color-focus);
    outline-offset: 3px;
  }

  .sup-workbench__tabs,
  .sup-workbench__scope,
  .sup-gantt__controls {
    display: flex;
    flex-wrap: wrap;
    gap: var(--sup-space-2);
    align-items: center;
  }

  .sup-workbench__scope-label { margin: 0; color: var(--sup-color-text-muted); font-size: 0.875rem; font-weight: 700; }

  .sup-workbench__kpi { display: grid; gap: var(--sup-space-3); min-inline-size: 0; }
  .sup-kpi-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 15rem), 1fr));
    gap: var(--sup-space-3);
  }
  .sup-kpi { padding: var(--sup-space-4); display: grid; gap: var(--sup-space-1); align-content: start; }
  .sup-kpi__label { margin: 0; font-size: 0.875rem; line-height: 1.35; color: var(--sup-color-text-muted); }
  .sup-kpi__value { margin: 0; font-size: 1.5rem; font-weight: 800; letter-spacing: -0.02em; font-variant-numeric: tabular-nums; }
  .sup-kpi__hint { margin: 0; font-size: 0.75rem; line-height: 1.4; color: var(--sup-color-text-muted); }

  .sup-grid { display: grid; gap: var(--sup-space-3); min-inline-size: 0; }
  .sup-grid__header { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: var(--sup-space-2); }
  .sup-grid__count { margin: 0; color: var(--sup-color-text-muted); font-size: 0.875rem; }
  .sup-grid__state {
    margin: 0;
    border: 1px dashed var(--sup-color-border);
    border-radius: var(--sup-radius-md);
    background: var(--sup-color-surface);
    padding: var(--sup-space-4);
    color: var(--sup-color-text-muted);
  }
  .sup-grid__state--error { border-style: solid; border-inline-start: 4px solid var(--sup-color-danger); color: var(--sup-color-text); }
  .sup-grid__state p { margin: 0 0 var(--sup-space-2); }

  .sup-toolbar {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-start;
    gap: var(--sup-space-4);
    border: 1px solid var(--sup-color-border);
    border-radius: var(--sup-radius-md);
    background: var(--sup-color-surface);
    padding: var(--sup-space-3) var(--sup-space-4);
  }
  .sup-toolbar__field { margin: 0; display: grid; gap: var(--sup-space-1); min-inline-size: min(100%, 16rem); }
  .sup-toolbar__label { color: var(--sup-color-text-muted); font-size: 0.8125rem; font-weight: 700; }
  .sup-toolbar__input {
    font: inherit;
    min-block-size: 2.5rem;
    border: 1px solid var(--sup-color-border);
    border-radius: var(--sup-radius-sm);
    background: var(--sup-color-surface);
    color: var(--sup-color-text);
    padding: 0.4rem 0.6rem;
    max-inline-size: 100%;
  }
  .sup-toolbar__filters { margin: 0; border: 0; padding: 0; min-inline-size: 0; }
  .sup-toolbar__fixed {
    margin: var(--sup-space-1) 0 0;
    display: inline-flex;
    border-radius: 999px;
    background: var(--sup-color-info-bg);
    color: var(--sup-color-info);
    padding: 0.15rem 0.625rem;
    font-size: 0.8125rem;
    font-weight: 700;
  }
  .sup-toolbar__filter-list { list-style: none; margin: var(--sup-space-1) 0 0; padding: 0; display: flex; flex-wrap: wrap; gap: var(--sup-space-2) var(--sup-space-4); }
  .sup-toolbar__filter-list--grouped { gap: var(--sup-space-2) var(--sup-space-5); }
  .sup-toolbar__filter-item { min-inline-size: 0; }
  .sup-toolbar__checkbox { display: inline-flex; align-items: center; gap: var(--sup-space-2); font-size: 0.875rem; }
  .sup-toolbar__checkbox input { inline-size: 1.1rem; block-size: 1.1rem; }

  .sup-grid__table-wrapper { overflow: auto; border: 1px solid var(--sup-color-border); border-radius: var(--sup-radius-md); background: var(--sup-color-surface); }
  .sup-table { border-collapse: collapse; inline-size: 100%; min-inline-size: 44rem; font-size: 0.875rem; }
  .sup-table th, .sup-table td { border-block-end: 1px solid var(--sup-color-border); padding: var(--sup-space-2) var(--sup-space-3); text-align: start; vertical-align: top; }
  .sup-table thead th { position: sticky; inset-block-start: 0; z-index: 1; background: var(--sup-color-surface-subtle); font-size: 0.75rem; font-weight: 800; white-space: nowrap; }
  .sup-grid__row:nth-child(even) td { background: rgb(244 247 251 / 55%); }
  .sup-grid__cell--end { text-align: end; font-variant-numeric: tabular-nums; white-space: nowrap; }
  .sup-grid__sort {
    appearance: none;
    border: 0;
    background: transparent;
    color: inherit;
    font: inherit;
    font-weight: 800;
    display: inline-flex;
    align-items: center;
    gap: 0.25rem;
    padding: 0;
    cursor: pointer;
  }
  .sup-grid__sort-indicator { color: var(--sup-color-text-muted); font-size: 0.7rem; }
  .sup-grid__pagination { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--sup-space-2); }
  .sup-grid__page-status { margin: 0; color: var(--sup-color-text-muted); font-size: 0.875rem; }

  .sup-kanban { display: grid; gap: var(--sup-space-3); min-inline-size: 0; }
  .sup-kanban__alert {
    border: 1px solid var(--sup-color-border);
    border-inline-start: 4px solid var(--sup-color-danger);
    border-radius: var(--sup-radius-md);
    background: var(--sup-color-surface);
    padding: var(--sup-space-3) var(--sup-space-4);
    display: grid;
    justify-items: start;
    gap: var(--sup-space-2);
  }
  .sup-kanban__alert p { margin: 0; }
  .sup-kanban__alert-target { color: var(--sup-color-text-muted); font-size: 0.875rem; }
  .sup-kanban__columns {
    display: grid;
    grid-auto-flow: column;
    grid-auto-columns: minmax(15rem, 1fr);
    gap: var(--sup-space-3);
    overflow-x: auto;
    padding-block-end: var(--sup-space-2);
    align-items: start;
  }
  .sup-kanban__column {
    min-inline-size: 0;
    border: 1px solid var(--sup-color-border);
    border-radius: var(--sup-radius-md);
    background: var(--sup-color-surface-subtle);
    padding: var(--sup-space-2);
    display: grid;
    gap: var(--sup-space-2);
  }
  .sup-kanban__column--rejected { border-color: var(--sup-color-danger); box-shadow: 0 0 0 2px var(--sup-color-danger-bg); }
  .sup-kanban__column-title { margin: 0; display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: var(--sup-space-1); font-size: 0.9375rem; }
  .sup-kanban__count { color: var(--sup-color-text-muted); font-size: 0.75rem; font-weight: 700; }
  .sup-kanban__list { list-style: none; margin: 0; padding: 0; display: grid; gap: var(--sup-space-2); }
  .sup-kanban__empty { margin: 0; padding: var(--sup-space-2); color: var(--sup-color-text-muted); font-size: 0.8125rem; }
  .sup-kanban__card {
    border: 1px solid var(--sup-color-border);
    border-radius: var(--sup-radius-sm);
    background: var(--sup-color-surface);
    box-shadow: var(--sup-shadow-sm);
    padding: var(--sup-space-2) var(--sup-space-3);
    display: grid;
    gap: var(--sup-space-1);
    min-inline-size: 0;
  }
  .sup-kanban__card[draggable="true"] { cursor: grab; }
  .sup-kanban__card--pending { opacity: 0.7; }
  .sup-kanban__card--selected { border-color: var(--sup-color-primary); }
  .sup-kanban__card--rejected { border-color: var(--sup-color-danger); }
  .sup-kanban__card-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--sup-space-1); }
  .sup-kanban__number { font-weight: 800; font-variant-numeric: tabular-nums; }
  .sup-kanban__name { margin: 0; overflow-wrap: anywhere; font-size: 0.875rem; }
  .sup-kanban__time { margin: 0; color: var(--sup-color-text-muted); font-size: 0.75rem; font-variant-numeric: tabular-nums; }
  .sup-kanban__pending { margin: 0; color: var(--sup-color-primary); font-size: 0.75rem; font-weight: 700; }
  .sup-kanban__actions { display: flex; flex-wrap: wrap; gap: var(--sup-space-1); }
  .sup-kanban__actions .sup-button { min-block-size: 2rem; padding: 0.25rem 0.5rem; font-size: 0.75rem; }
  .sup-kanban__menu { display: grid; gap: var(--sup-space-1); border-block-start: 1px dashed var(--sup-color-border); padding-block-start: var(--sup-space-2); }
  .sup-kanban__menu-item { min-block-size: 2rem; padding: 0.25rem 0.5rem; font-size: 0.75rem; justify-content: flex-start; }
  .sup-kanban__menu-item[aria-disabled="true"] { opacity: 0.5; cursor: not-allowed; }
  .sup-kanban__menu-hint { margin: 0; color: var(--sup-color-text-muted); font-size: 0.6875rem; }
  .sup-kanban__details { padding: var(--sup-space-4); }
  .sup-kanban__details-list { display: grid; grid-template-columns: minmax(10rem, auto) minmax(0, 1fr); gap: var(--sup-space-1) var(--sup-space-4); margin: 0; font-size: 0.875rem; }
  .sup-kanban__details-list dt { color: var(--sup-color-text-muted); font-weight: 700; }
  .sup-kanban__details-list dd { margin: 0; overflow-wrap: anywhere; }

  .sup-gantt { display: grid; gap: var(--sup-space-3); min-inline-size: 0; }
  .sup-gantt__range { margin: 0; color: var(--sup-color-text-muted); font-size: 0.875rem; }
  .sup-gantt__chart { overflow-x: auto; border: 1px solid var(--sup-color-border); border-radius: var(--sup-radius-md); background: var(--sup-color-surface); padding: var(--sup-space-3); display: grid; gap: var(--sup-space-2); }
  .sup-gantt__row { display: grid; grid-template-columns: minmax(12rem, 18rem) minmax(0, 1fr); gap: var(--sup-space-3); align-items: center; }
  .sup-gantt__label { display: grid; gap: 0.1rem; min-inline-size: 0; font-size: 0.8125rem; }
  .sup-gantt__number { font-weight: 800; font-variant-numeric: tabular-nums; }
  .sup-gantt__name { overflow-wrap: anywhere; color: var(--sup-color-text-muted); }
  .sup-gantt__track { position: relative; block-size: 1.75rem; border-block-end: 1px solid var(--sup-color-border); min-inline-size: 100%; }
  .sup-gantt__bar { position: absolute; inset-block: 0.35rem; border-radius: 999px; background: var(--sup-color-primary); opacity: 0.85; }
  .sup-gantt__milestone {
    position: absolute;
    inset-block-start: 0.1rem;
    inline-size: 0.7rem;
    block-size: 0.7rem;
    transform: rotate(45deg) translateX(-50%);
    background: var(--sup-color-warning);
    border: 1px solid var(--sup-color-text);
  }
  .sup-gantt__fallback { border: 1px solid var(--sup-color-border); border-radius: var(--sup-radius-md); background: var(--sup-color-surface); padding: var(--sup-space-3); }
  .sup-gantt__fallback summary { cursor: pointer; font-weight: 700; }
  .sup-gantt__fallback .sup-table { margin-block-start: var(--sup-space-3); min-inline-size: 0; }

  @media (max-width: 760px) {
    .sup-kanban__columns { grid-auto-flow: row; grid-auto-columns: auto; }
    .sup-gantt__row { grid-template-columns: minmax(0, 1fr); gap: var(--sup-space-1); }
  }

  @media (prefers-reduced-motion: reduce) {
    .sup-workbench *, .sup-workbench *::before, .sup-workbench *::after { transition: none !important; }
  }
`;
