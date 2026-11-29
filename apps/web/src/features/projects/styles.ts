/**
 * M-068 project workspace styles. They consume the M-008 shell tokens and are delivered inline by
 * the container (the same pattern as SHELL_STYLES), so no shell or root stylesheet edit is needed.
 */
export const PROJECTS_STYLES = String.raw`
  .sup-projects { display: grid; gap: var(--sup-space-5); min-inline-size: 0; }
  .sup-projects :where(button, input, select, textarea, [tabindex]):focus-visible {
    outline: 3px solid var(--sup-color-focus);
    outline-offset: 3px;
  }

  .sup-projects__list,
  .sup-projects__detail,
  .sup-projects__form-section {
    display: grid;
    gap: var(--sup-space-4);
    min-inline-size: 0;
  }

  .sup-projects__list-header,
  .sup-projects__detail-header,
  .sup-projects__rfc-header {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: var(--sup-space-3);
  }

  .sup-projects__count,
  .sup-projects__page-status,
  .sup-projects__hint {
    margin: 0;
    color: var(--sup-color-text-muted);
    font-size: 0.875rem;
  }

  .sup-projects__toolbar {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-end;
    gap: var(--sup-space-4);
    border: 1px solid var(--sup-color-border);
    border-radius: var(--sup-radius-md);
    background: var(--sup-color-surface);
    padding: var(--sup-space-3) var(--sup-space-4);
  }

  .sup-projects__field { margin: 0; display: grid; gap: var(--sup-space-1); min-inline-size: min(100%, 16rem); }
  .sup-projects__label { color: var(--sup-color-text-muted); font-size: 0.8125rem; font-weight: 700; }
  .sup-projects__input {
    font: inherit;
    min-block-size: 2.5rem;
    border: 1px solid var(--sup-color-border);
    border-radius: var(--sup-radius-sm);
    background: var(--sup-color-surface);
    color: var(--sup-color-text);
    padding: 0.4rem 0.6rem;
    max-inline-size: 100%;
  }
  .sup-projects__textarea { min-block-size: 4.5rem; resize: vertical; }

  .sup-projects__state {
    margin: 0;
    border: 1px dashed var(--sup-color-border);
    border-radius: var(--sup-radius-md);
    background: var(--sup-color-surface);
    padding: var(--sup-space-4);
    color: var(--sup-color-text-muted);
  }
  .sup-projects__state--error {
    border-style: solid;
    border-inline-start: 4px solid var(--sup-color-danger);
    color: var(--sup-color-text);
    display: grid;
    justify-items: start;
    gap: var(--sup-space-2);
  }
  .sup-projects__state p { margin: 0; }

  .sup-projects__table-wrapper {
    overflow: auto;
    border: 1px solid var(--sup-color-border);
    border-radius: var(--sup-radius-md);
    background: var(--sup-color-surface);
  }
  .sup-projects__table { border-collapse: collapse; inline-size: 100%; min-inline-size: 48rem; font-size: 0.875rem; }
  .sup-projects__table th,
  .sup-projects__table td {
    border-block-end: 1px solid var(--sup-color-border);
    padding: var(--sup-space-2) var(--sup-space-3);
    text-align: start;
    vertical-align: top;
  }
  .sup-projects__table thead th {
    position: sticky;
    inset-block-start: 0;
    z-index: 1;
    background: var(--sup-color-surface-subtle);
    font-size: 0.75rem;
    font-weight: 800;
    white-space: nowrap;
  }
  .sup-projects__row:nth-child(even) td { background: rgb(244 247 251 / 55%); }

  .sup-projects__sort {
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
  .sup-projects__sort-indicator { color: var(--sup-color-text-muted); font-size: 0.7rem; }

  .sup-projects__open { min-block-size: 2rem; padding: 0.2rem 0.6rem; font-size: 0.8125rem; }
  .sup-projects__pagination {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: var(--sup-space-2);
  }

  .sup-projects__refusal {
    border: 1px solid var(--sup-color-border);
    border-inline-start: 4px solid var(--sup-color-danger);
    border-radius: var(--sup-radius-md);
    background: var(--sup-color-surface);
    padding: var(--sup-space-3) var(--sup-space-4);
    display: grid;
    justify-items: start;
    gap: var(--sup-space-2);
  }
  .sup-projects__refusal-title { margin: 0; font-weight: 800; }
  .sup-projects__refusal-message { margin: 0; }

  .sup-projects__form { display: grid; gap: var(--sup-space-4); margin: 0; }
  .sup-projects__form-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 16rem), 1fr));
    gap: var(--sup-space-3) var(--sup-space-4);
  }
  .sup-projects__fieldset {
    margin: 0;
    border: 1px solid var(--sup-color-border);
    border-radius: var(--sup-radius-md);
    padding: var(--sup-space-3) var(--sup-space-4);
    min-inline-size: 0;
  }
  .sup-projects__fieldset .sup-projects__form-grid { margin-block-start: var(--sup-space-2); }
  .sup-projects__check-list {
    list-style: none;
    margin: var(--sup-space-2) 0 0;
    padding: 0;
    display: flex;
    flex-wrap: wrap;
    gap: var(--sup-space-2) var(--sup-space-5);
  }
  .sup-projects__checkbox { display: inline-flex; align-items: center; gap: var(--sup-space-2); font-size: 0.875rem; }
  .sup-projects__checkbox input { inline-size: 1.1rem; block-size: 1.1rem; }
  .sup-projects__form-actions { display: flex; flex-wrap: wrap; gap: var(--sup-space-2); }

  .sup-projects__tabs { display: flex; flex-wrap: wrap; gap: var(--sup-space-2); align-items: center; }
  .sup-projects__panel { display: grid; gap: var(--sup-space-4); min-inline-size: 0; }

  .sup-projects__status,
  .sup-projects__fields,
  .sup-projects__team,
  .sup-projects__timeline-section,
  .sup-projects__rfc {
    border: 1px solid var(--sup-color-border);
    border-radius: var(--sup-radius-md);
    background: var(--sup-color-surface);
    padding: var(--sup-space-4);
    display: grid;
    gap: var(--sup-space-3);
    min-inline-size: 0;
  }
  .sup-projects__current-status { margin: 0; font-weight: 700; display: flex; flex-wrap: wrap; align-items: center; gap: var(--sup-space-2); }
  .sup-projects__status-action {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-end;
    gap: var(--sup-space-2);
    border-block-start: 1px dashed var(--sup-color-border);
    padding-block-start: var(--sup-space-3);
  }
  .sup-projects__status-action .sup-projects__input { min-inline-size: min(100%, 16rem); }
  .sup-projects__section-title { margin: 0; font-size: 1rem; }

  .sup-projects__definition-list {
    display: grid;
    grid-template-columns: minmax(10rem, auto) minmax(0, 1fr);
    gap: var(--sup-space-1) var(--sup-space-4);
    margin: 0;
    font-size: 0.875rem;
  }
  .sup-projects__definition-list dt { color: var(--sup-color-text-muted); font-weight: 700; }
  .sup-projects__definition-list dd { margin: 0; overflow-wrap: anywhere; }

  .sup-projects__team-list { list-style: none; margin: 0; padding: 0; display: grid; gap: var(--sup-space-2); }
  .sup-projects__team-item {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: var(--sup-space-2) var(--sup-space-3);
    font-size: 0.875rem;
  }
  .sup-projects__team-role { font-weight: 800; }
  .sup-projects__team-source { color: var(--sup-color-text-muted); font-size: 0.75rem; }

  .sup-projects__timeline {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    gap: var(--sup-space-2);
    counter-reset: project-status;
  }
  .sup-projects__timeline-step {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: var(--sup-space-2) var(--sup-space-3);
    border-inline-start: 4px solid var(--sup-color-border);
    padding: var(--sup-space-1) var(--sup-space-3);
    font-size: 0.875rem;
  }
  .sup-projects__timeline-step--passed { border-inline-start-color: var(--sup-color-success); }
  .sup-projects__timeline-step--current {
    border-inline-start-color: var(--sup-color-primary);
    background: var(--sup-color-surface-subtle);
    font-weight: 700;
  }
  .sup-projects__timeline-step--upcoming { color: var(--sup-color-text-muted); }
  .sup-projects__timeline-label { font-weight: 700; }
  .sup-projects__timeline-step--current .sup-projects__timeline-label { font-weight: 800; }
  .sup-projects__timeline-state { color: var(--sup-color-text-muted); font-size: 0.75rem; }
  .sup-projects__timeline-step time { font-variant-numeric: tabular-nums; }

  .sup-projects__rfc-header { justify-content: space-between; }
  .sup-projects__rfc-form {
    border-block-start: 1px dashed var(--sup-color-border);
    padding-block-start: var(--sup-space-3);
  }
  .sup-projects__inline-action { display: flex; flex-wrap: wrap; gap: var(--sup-space-2); align-items: center; }
  .sup-projects__inline-action .sup-projects__input { min-block-size: 2rem; padding: 0.2rem 0.4rem; }
  .sup-projects__inline-action .sup-button { min-block-size: 2rem; padding: 0.2rem 0.6rem; font-size: 0.8125rem; }

  @media (max-width: 760px) {
    .sup-projects__definition-list { grid-template-columns: minmax(0, 1fr); }
    .sup-projects__definition-list dt { margin-block-start: var(--sup-space-2); }
  }

  @media (prefers-reduced-motion: reduce) {
    .sup-projects *, .sup-projects *::before, .sup-projects *::after { transition: none !important; }
  }
`;
