/** M-008 design tokens and component styles. Inline delivery keeps jsdom and SSR behavior deterministic. */
export const SHELL_STYLES = String.raw`
  :root {
    color-scheme: light;
    --sup-font-sans: Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    --sup-color-bg: #f4f7fb;
    --sup-color-surface: #ffffff;
    --sup-color-surface-subtle: #eef3f9;
    --sup-color-text: #172033;
    --sup-color-text-muted: #58657a;
    --sup-color-border: #d5deea;
    --sup-color-primary: #2457d6;
    --sup-color-primary-hover: #1944b4;
    --sup-color-primary-contrast: #ffffff;
    --sup-color-focus: #b42318;
    --sup-color-success: #166534;
    --sup-color-success-bg: #dcfce7;
    --sup-color-warning: #92400e;
    --sup-color-warning-bg: #fef3c7;
    --sup-color-danger: #b42318;
    --sup-color-danger-bg: #fee4e2;
    --sup-color-info-bg: #dbeafe;
    --sup-color-info: #1e40af;
    --sup-shadow-sm: 0 1px 2px rgb(23 32 51 / 6%);
    --sup-shadow-md: 0 12px 32px rgb(23 32 51 / 10%);
    --sup-radius-sm: 0.5rem;
    --sup-radius-md: 0.875rem;
    --sup-radius-lg: 1.25rem;
    --sup-space-1: 0.25rem;
    --sup-space-2: 0.5rem;
    --sup-space-3: 0.75rem;
    --sup-space-4: 1rem;
    --sup-space-5: 1.5rem;
    --sup-space-6: 2rem;
    --sup-space-8: 3rem;
    --sup-content-max: 78rem;
  }

  *, *::before, *::after { box-sizing: border-box; }

  .sup-shell {
    min-block-size: 100vh;
    min-block-size: 100dvh;
    display: grid;
    grid-template-rows: auto 1fr auto;
    background: var(--sup-color-bg);
    color: var(--sup-color-text);
    font-family: var(--sup-font-sans);
    font-size: 1rem;
    line-height: 1.55;
    -webkit-font-smoothing: antialiased;
  }

  .sup-shell :where(a, button, input, select, textarea, summary, [tabindex]):focus {
    outline: 3px solid var(--sup-color-focus);
    outline-offset: 3px;
  }

  .sup-shell :where(a, button, input, select, textarea, summary, [tabindex]):focus:not(:focus-visible) {
    outline: 3px solid var(--sup-color-focus);
    outline-offset: 3px;
  }

  .sup-skip-link {
    position: fixed;
    inset-block-start: var(--sup-space-2);
    inset-inline-start: var(--sup-space-2);
    z-index: 100;
    transform: translateY(-180%);
    border-radius: var(--sup-radius-sm);
    background: var(--sup-color-primary-contrast);
    color: var(--sup-color-primary);
    padding: var(--sup-space-3) var(--sup-space-4);
    font-weight: 700;
    text-decoration: none;
  }

  .sup-skip-link:focus { transform: translateY(0); }

  .sup-header {
    position: sticky;
    inset-block-start: 0;
    z-index: 20;
    border-block-end: 1px solid var(--sup-color-border);
    background: rgb(255 255 255 / 96%);
    backdrop-filter: blur(12px);
  }

  .sup-header__inner {
    inline-size: min(100%, var(--sup-content-max));
    margin-inline: auto;
    padding: var(--sup-space-3) var(--sup-space-5);
    display: flex;
    align-items: center;
    gap: var(--sup-space-4);
    min-inline-size: 0;
  }

  .sup-brand {
    display: inline-flex;
    align-items: center;
    gap: var(--sup-space-3);
    min-inline-size: 0;
    color: var(--sup-color-text);
    font-weight: 800;
    letter-spacing: -0.02em;
    text-decoration: none;
  }

  .sup-brand__mark {
    display: grid;
    place-items: center;
    flex: 0 0 auto;
    inline-size: 2.25rem;
    block-size: 2.25rem;
    border-radius: 0.75rem;
    background: linear-gradient(135deg, #2457d6, #6d5bd0);
    color: var(--sup-color-primary-contrast);
    font-size: 0.8rem;
    letter-spacing: 0.04em;
  }

  .sup-brand__text { overflow-wrap: anywhere; }

  .sup-header__actions {
    margin-inline-start: auto;
    display: flex;
    align-items: center;
    gap: var(--sup-space-2);
    min-inline-size: 0;
  }

  .sup-actor {
    max-inline-size: 18rem;
    overflow-wrap: anywhere;
    color: var(--sup-color-text-muted);
    font-size: 0.875rem;
  }

  .sup-button {
    appearance: none;
    border: 1px solid transparent;
    border-radius: var(--sup-radius-sm);
    min-block-size: 2.75rem;
    padding: 0.625rem 1rem;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: var(--sup-space-2);
    max-inline-size: 100%;
    font: inherit;
    font-weight: 700;
    line-height: 1.25;
    text-align: center;
    text-decoration: none;
    cursor: pointer;
    transition: background-color 150ms ease, border-color 150ms ease, color 150ms ease;
  }

  .sup-button--primary {
    background: var(--sup-color-primary);
    color: var(--sup-color-primary-contrast);
  }

  .sup-button--primary:hover { background: var(--sup-color-primary-hover); }

  .sup-button--secondary {
    border-color: var(--sup-color-border);
    background: var(--sup-color-surface);
    color: var(--sup-color-text);
  }

  .sup-button--secondary:hover { background: var(--sup-color-surface-subtle); }

  .sup-button--ghost {
    background: transparent;
    color: var(--sup-color-text-muted);
  }

  .sup-button--ghost:hover { background: var(--sup-color-surface-subtle); }

  .sup-button:disabled { cursor: wait; opacity: 0.65; }

  .sup-icon-button {
    position: relative;
    inline-size: 2.75rem;
    block-size: 2.75rem;
    padding: 0;
    flex: 0 0 auto;
  }

  .sup-mobile-toggle { display: none; }

  .sup-layout {
    inline-size: min(100%, var(--sup-content-max));
    margin-inline: auto;
    display: grid;
    grid-template-columns: minmax(14rem, 17rem) minmax(0, 1fr);
    gap: var(--sup-space-6);
    padding: var(--sup-space-6) var(--sup-space-5);
    min-inline-size: 0;
  }

  .sup-sidebar { min-inline-size: 0; }

  .sup-nav {
    position: sticky;
    inset-block-start: 5.5rem;
    border: 1px solid var(--sup-color-border);
    border-radius: var(--sup-radius-lg);
    background: var(--sup-color-surface);
    box-shadow: var(--sup-shadow-sm);
    padding: var(--sup-space-3);
  }

  .sup-nav__title {
    margin: 0;
    padding: var(--sup-space-2) var(--sup-space-3) var(--sup-space-3);
    color: var(--sup-color-text-muted);
    font-size: 0.75rem;
    font-weight: 800;
    letter-spacing: 0.09em;
    text-transform: uppercase;
  }

  .sup-nav__list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    gap: var(--sup-space-1);
  }

  .sup-nav__link {
    display: flex;
    align-items: center;
    gap: var(--sup-space-3);
    min-block-size: 2.75rem;
    border-radius: var(--sup-radius-sm);
    padding: 0.625rem var(--sup-space-3);
    color: var(--sup-color-text-muted);
    font-weight: 650;
    text-decoration: none;
    overflow-wrap: anywhere;
  }

  .sup-nav__link:hover { background: var(--sup-color-surface-subtle); color: var(--sup-color-text); }

  .sup-nav__link[aria-current="page"] {
    background: var(--sup-color-info-bg);
    color: var(--sup-color-info);
  }

  .sup-nav__empty {
    margin: 0;
    padding: var(--sup-space-3);
    color: var(--sup-color-text-muted);
    overflow-wrap: anywhere;
  }

  .sup-main {
    min-inline-size: 0;
    overflow-wrap: anywhere;
    border-radius: var(--sup-radius-lg);
  }

  .sup-main:focus { outline-offset: 6px; }

  .sup-page {
    display: grid;
    gap: var(--sup-space-5);
    max-inline-size: 100%;
  }

  .sup-page__header {
    display: grid;
    gap: var(--sup-space-2);
    padding: var(--sup-space-1) 0;
  }

  .sup-eyebrow {
    margin: 0;
    color: var(--sup-color-primary);
    font-size: 0.75rem;
    font-weight: 800;
    letter-spacing: 0.09em;
    text-transform: uppercase;
  }

  .sup-title {
    margin: 0;
    max-inline-size: 100%;
    font-size: clamp(1.65rem, 4vw, 2.5rem);
    line-height: 1.15;
    letter-spacing: -0.035em;
    overflow-wrap: anywhere;
  }

  .sup-description {
    margin: 0;
    max-inline-size: 65ch;
    color: var(--sup-color-text-muted);
    font-size: 1rem;
  }

  .sup-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 18rem), 1fr));
    gap: var(--sup-space-4);
    min-inline-size: 0;
  }

  .sup-card {
    min-inline-size: 0;
    border: 1px solid var(--sup-color-border);
    border-radius: var(--sup-radius-md);
    background: var(--sup-color-surface);
    box-shadow: var(--sup-shadow-sm);
    padding: var(--sup-space-5);
  }

  .sup-card--accent { border-inline-start: 4px solid var(--sup-color-primary); }

  .sup-card__title {
    margin: 0 0 var(--sup-space-2);
    font-size: 1.05rem;
    line-height: 1.35;
    overflow-wrap: anywhere;
  }

  .sup-card__text {
    margin: 0;
    color: var(--sup-color-text-muted);
    overflow-wrap: anywhere;
  }

  .sup-card__footer {
    margin-block-start: var(--sup-space-4);
    display: flex;
    flex-wrap: wrap;
    gap: var(--sup-space-2);
  }

  .sup-badge {
    display: inline-flex;
    align-items: center;
    gap: 0.25rem;
    max-inline-size: 100%;
    border-radius: 999px;
    padding: 0.25rem 0.625rem;
    font-size: 0.75rem;
    font-weight: 800;
    line-height: 1.4;
    overflow-wrap: anywhere;
  }

  .sup-badge--neutral { background: var(--sup-color-surface-subtle); color: var(--sup-color-text-muted); }
  .sup-badge--info { background: var(--sup-color-info-bg); color: var(--sup-color-info); }
  .sup-badge--success { background: var(--sup-color-success-bg); color: var(--sup-color-success); }
  .sup-badge--warning { background: var(--sup-color-warning-bg); color: var(--sup-color-warning); }

  .sup-list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    gap: var(--sup-space-3);
  }

  .sup-list__item {
    min-inline-size: 0;
    border-block-end: 1px solid var(--sup-color-border);
    padding-block: var(--sup-space-2);
    overflow-wrap: anywhere;
  }

  .sup-list__item:last-child { border-block-end: 0; }

  .sup-notification { position: relative; }

  .sup-notification__count {
    position: absolute;
    inset-block-start: -0.25rem;
    inset-inline-end: -0.25rem;
    min-inline-size: 1.25rem;
    block-size: 1.25rem;
    border-radius: 999px;
    background: var(--sup-color-primary);
    color: var(--sup-color-primary-contrast);
    display: grid;
    place-items: center;
    padding-inline: 0.25rem;
    font-size: 0.7rem;
    font-weight: 800;
  }

  .sup-notification__panel {
    position: absolute;
    inset-block-start: calc(100% + var(--sup-space-3));
    inset-inline-end: 0;
    inline-size: min(22rem, calc(100vw - 2rem));
    max-inline-size: calc(100vw - 2rem);
    border: 1px solid var(--sup-color-border);
    border-radius: var(--sup-radius-md);
    background: var(--sup-color-surface);
    box-shadow: var(--sup-shadow-md);
    padding: var(--sup-space-4);
  }

  .sup-notification__title { margin: 0; font-size: 1rem; }
  .sup-notification__text { margin: var(--sup-space-2) 0 0; color: var(--sup-color-text-muted); }

  .sup-state {
    display: grid;
    justify-items: start;
    gap: var(--sup-space-3);
    border: 1px solid var(--sup-color-border);
    border-radius: var(--sup-radius-lg);
    background: var(--sup-color-surface);
    padding: var(--sup-space-6);
    max-inline-size: 100%;
  }

  .sup-state--denied { border-inline-start: 4px solid var(--sup-color-danger); }
  .sup-state--missing { border-inline-start: 4px solid var(--sup-color-warning); }

  .sup-state__code {
    margin: 0;
    border-radius: var(--sup-radius-sm);
    background: var(--sup-color-danger-bg);
    color: var(--sup-color-danger);
    padding: 0.25rem 0.5rem;
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 0.75rem;
    font-weight: 700;
  }

  .sup-session-status { margin: var(--sup-space-2) 0 0; color: var(--sup-color-danger); font-size: 0.875rem; }

  .sup-design-system { display: grid; gap: var(--sup-space-4); }
  .sup-design-system__row { display: flex; flex-wrap: wrap; gap: var(--sup-space-2); align-items: center; }
  .sup-token-list { display: flex; flex-wrap: wrap; gap: var(--sup-space-2); margin: 0; padding: 0; list-style: none; }
  .sup-token { border: 1px solid var(--sup-color-border); border-radius: var(--sup-radius-sm); padding: var(--sup-space-1) var(--sup-space-2); background: var(--sup-color-surface-subtle); font-size: 0.75rem; }

  .sup-footer {
    border-block-start: 1px solid var(--sup-color-border);
    background: var(--sup-color-surface);
    color: var(--sup-color-text-muted);
    font-size: 0.8125rem;
  }

  .sup-footer__inner {
    inline-size: min(100%, var(--sup-content-max));
    margin-inline: auto;
    padding: var(--sup-space-3) var(--sup-space-5);
    display: flex;
    flex-wrap: wrap;
    gap: var(--sup-space-2) var(--sup-space-4);
  }

  [hidden] { display: none !important; }

  @media (max-width: 760px) {
    .sup-header__inner { padding: var(--sup-space-3) var(--sup-space-4); flex-wrap: wrap; }
    .sup-header__actions { order: 3; inline-size: 100%; justify-content: flex-end; }
    .sup-actor { max-inline-size: none; flex: 1 1 8rem; }
    .sup-mobile-toggle { display: inline-flex; }
    .sup-layout { grid-template-columns: minmax(0, 1fr); gap: var(--sup-space-4); padding: var(--sup-space-4); }
    .sup-nav { position: static; }
    .sup-main { padding: 0; }
    .sup-card { padding: var(--sup-space-4); }
    .sup-state { padding: var(--sup-space-4); }
    /* Keep the panel below its notification container; a wrapped header has no fixed height. */
  }

  @media (prefers-reduced-motion: reduce) {
    .sup-shell *, .sup-shell *::before, .sup-shell *::after { transition: none !important; scroll-behavior: auto !important; }
  }

  @media (forced-colors: active) {
    .sup-shell :where(a, button, [tabindex]):focus { outline: 3px solid Highlight; }
    .sup-nav__link[aria-current="page"] { border: 1px solid Highlight; }
  }
`;
