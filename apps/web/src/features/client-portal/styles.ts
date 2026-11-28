/** M-052 client-portal styles. Inline delivery keeps jsdom and SSR behaviour deterministic. */
export const CLIENT_PORTAL_STYLES = String.raw`
  .sup-client-portal { display: grid; gap: var(--sup-space-4); }
  .sup-client-header { display: grid; gap: var(--sup-space-2); }
  .sup-client-nav { border: 1px solid var(--sup-color-border); border-radius: var(--sup-radius-md); background: var(--sup-color-surface); padding: var(--sup-space-2); }
  .sup-client-nav ul { list-style: none; margin: 0; padding: 0; display: flex; flex-wrap: wrap; gap: var(--sup-space-1); }
  .sup-client-nav a { display: inline-flex; align-items: center; min-block-size: 2.75rem; border-radius: var(--sup-radius-sm); padding: 0.5rem 0.875rem; color: var(--sup-color-text-muted); font-weight: 700; text-decoration: none; }
  .sup-client-nav a:hover { background: var(--sup-color-surface-subtle); color: var(--sup-color-text); }
  .sup-client-nav a[aria-current="page"] { background: var(--sup-color-info-bg); color: var(--sup-color-info); }
  .sup-client-breadcrumbs ol { list-style: none; margin: 0; padding: 0; display: flex; flex-wrap: wrap; gap: var(--sup-space-2); color: var(--sup-color-text-muted); font-size: 0.875rem; }
  .sup-client-breadcrumbs li + li::before { content: "/"; margin-inline-end: var(--sup-space-2); color: var(--sup-color-border); }
  .sup-client-breadcrumbs a { color: var(--sup-color-primary); }
  .sup-client-workspace-description { margin: 0; color: var(--sup-color-text-muted); max-inline-size: 70ch; }
  #client-portal-main { display: grid; gap: var(--sup-space-4); min-inline-size: 0; }
  #client-portal-main:focus { outline-offset: 6px; }
  .sup-client-master { display: grid; gap: var(--sup-space-3); min-inline-size: 0; }
  .sup-client-master__bar { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--sup-space-3); }
  .sup-client-section-title { margin: 0; font-size: 1.25rem; line-height: 1.3; overflow-wrap: anywhere; }
  .sup-client-section-title:focus { outline-offset: 2px; }
  .sup-client-subtitle { margin: var(--sup-space-2) 0 0; font-size: 1.05rem; }
  .sup-client-subsection { display: grid; gap: var(--sup-space-2); margin-block-start: var(--sup-space-3); }
  .sup-client-table-wrap { max-inline-size: 100%; overflow-x: auto; border: 1px solid var(--sup-color-border); border-radius: var(--sup-radius-md); background: var(--sup-color-surface); }
  .sup-client-table { inline-size: 100%; border-collapse: collapse; font-size: 0.9rem; }
  .sup-client-table caption { caption-side: top; padding: var(--sup-space-3) var(--sup-space-3) var(--sup-space-2); text-align: start; color: var(--sup-color-text-muted); font-weight: 700; }
  .sup-client-table th, .sup-client-table td { padding: 0.55rem var(--sup-space-3); border-block-end: 1px solid var(--sup-color-border); text-align: start; vertical-align: top; overflow-wrap: anywhere; }
  .sup-client-table th { background: var(--sup-color-surface-subtle); font-size: 0.8rem; letter-spacing: 0.02em; }
  .sup-client-table tbody tr:last-child td { border-block-end: 0; }
  .sup-client-table tbody tr:hover { background: var(--sup-color-surface-subtle); }
  .sup-client-table a { color: var(--sup-color-primary); font-weight: 650; }
  .sup-client-cell--end { text-align: end !important; white-space: nowrap; }
  .sup-client-state { display: grid; justify-items: start; gap: var(--sup-space-2); border: 1px solid var(--sup-color-border); border-radius: var(--sup-radius-md); background: var(--sup-color-surface); padding: var(--sup-space-4); }
  .sup-client-state--error { border-inline-start: 4px solid var(--sup-color-danger); }
  .sup-client-state__title { margin: 0; font-size: 1rem; }
  .sup-client-state p { margin: 0; color: var(--sup-color-text-muted); }
  .sup-client-state__code { border-radius: var(--sup-radius-sm); background: var(--sup-color-danger-bg); color: var(--sup-color-danger); padding: 0.2rem 0.45rem; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 0.75rem; font-weight: 700; }
  .sup-client-empty { margin: 0; padding: var(--sup-space-4); border: 1px dashed var(--sup-color-border); border-radius: var(--sup-radius-md); color: var(--sup-color-text-muted); background: var(--sup-color-surface); }
  .sup-client-detail { display: grid; gap: var(--sup-space-3); min-inline-size: 0; scroll-margin-block-start: var(--sup-space-4); }
  .sup-client-detail:focus { outline-offset: 4px; }
  .sup-client-detail__bar { display: flex; flex-wrap: wrap; gap: var(--sup-space-2); }
  .sup-client-back { color: var(--sup-color-primary); font-weight: 700; }
  .sup-client-fields { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 14rem), 1fr)); gap: var(--sup-space-3); margin: 0; }
  .sup-client-field { min-inline-size: 0; border: 1px solid var(--sup-color-border); border-radius: var(--sup-radius-sm); background: var(--sup-color-surface); padding: var(--sup-space-3); }
  .sup-client-field--wide { grid-column: 1 / -1; }
  .sup-client-field dt { color: var(--sup-color-text-muted); font-size: 0.75rem; font-weight: 800; letter-spacing: 0.04em; text-transform: uppercase; }
  .sup-client-field dd { margin: var(--sup-space-1) 0 0; overflow-wrap: anywhere; white-space: pre-wrap; }
  .sup-client-comments { display: grid; gap: var(--sup-space-2); margin-block-start: var(--sup-space-4); }
  .sup-client-comment-list { list-style: none; margin: 0; padding: 0; display: grid; gap: var(--sup-space-3); }
  .sup-client-comment { border: 1px solid var(--sup-color-border); border-radius: var(--sup-radius-sm); background: var(--sup-color-surface); padding: var(--sup-space-3); }
  .sup-client-comment__meta { display: flex; flex-wrap: wrap; justify-content: space-between; gap: var(--sup-space-2); margin: 0 0 var(--sup-space-1); color: var(--sup-color-text-muted); font-size: 0.8rem; font-weight: 700; }
  .sup-client-comment__body { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; }
  .sup-client-note, .sup-client-hint { margin: 0; color: var(--sup-color-text-muted); font-size: 0.875rem; }
  .sup-client-field-error { display: block; margin-block-start: var(--sup-space-1); color: var(--sup-color-danger); font-size: 0.85rem; font-weight: 700; }
  .sup-client-form { display: grid; gap: var(--sup-space-4); }
  .sup-client-form__grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 16rem), 1fr)); gap: var(--sup-space-3); }
  .sup-client-form__field { display: grid; gap: var(--sup-space-1); margin: 0; min-inline-size: 0; }
  .sup-client-form__field--wide { grid-column: 1 / -1; }
  .sup-client-form__field label { font-weight: 700; }
  .sup-client-form__field input, .sup-client-form__field select, .sup-client-form__field textarea { inline-size: 100%; border: 1px solid var(--sup-color-border); border-radius: var(--sup-radius-sm); padding: 0.55rem 0.65rem; font: inherit; background: var(--sup-color-surface); color: var(--sup-color-text); }
  .sup-client-form__field input:disabled { background: var(--sup-color-surface-subtle); color: var(--sup-color-text-muted); }
  .sup-client-form__field input[aria-invalid="true"], .sup-client-form__field select[aria-invalid="true"], .sup-client-form__field textarea[aria-invalid="true"] { border-color: var(--sup-color-danger); }
  .sup-client-form__actions { display: flex; flex-wrap: wrap; align-items: center; gap: var(--sup-space-3); }
  .sup-client-pagination { display: flex; flex-wrap: wrap; align-items: center; gap: var(--sup-space-3); }
  .sup-client-pagination p { margin: 0; color: var(--sup-color-text-muted); }
  @media (max-width: 760px) {
    .sup-client-table { font-size: 0.85rem; }
    .sup-client-form__field input, .sup-client-form__field select, .sup-client-form__field textarea { font-size: 1rem; }
  }
  @media (forced-colors: active) {
    .sup-client-nav a[aria-current="page"] { border: 1px solid Highlight; }
    .sup-client-table a { text-decoration: underline; }
  }
`;
