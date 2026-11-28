// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Render the M-066 accessible session/error surfaces and the explicit "not yet available" reporting placeholder.
// SCOPE: Presentational React components only: login/re-login, unavailable+retry, neutral denial, 404 and unavailable feature.
// DEPENDS: M-008 design-system primitives and the M-066 login client types; no transport of its own.
// LINKS: docs/modules/M-066.xml; docs/verification/V-M-066.xml
// INVARIANTS: No credential, token, route label or entity identifier is rendered in denial/expiry states; the login form
//             starts empty and the password is cleared after every attempt; the placeholder never fabricates data.
// END_MODULE_CONTRACT

// START_MODULE_MAP
// RUNTIME_STYLES -> small token-driven styles for the runtime form/announcement only
// RuntimeAuthPanel -> sign-in / expired / invalid session form with generic errors and keyboard support
// RuntimeUnavailablePanel -> role=alert retry surface for an unreachable API
// RuntimeDeniedPanel -> neutral 403 without route labels (no existence leak)
// RuntimeNotFoundPanel -> deny-by-default 404
// RuntimeUnavailableFeature -> explicit "not yet available" reporting placeholder, no fake rows
// END_MODULE_MAP

// START_CHANGE_SUMMARY
// - Add the accessible login/re-login panel that exchanges credentials through the injected login client only.
// - Add explicit unavailable+retry, neutral 403 and 404 surfaces for the runtime error states.
// - Add the typed reporting placeholder that states the area is not yet available instead of showing invented data.
// END_CHANGE_SUMMARY

import { useId, useState } from "react";
import { Badge, Button } from "../shell/index";
import { RuntimeLoginError } from "./http";
import type {
  IssuedRuntimeSession,
  RuntimeLoginClient,
  RuntimeLoginFailureCode,
} from "./model";

export const RUNTIME_STYLES = `
  .sup-runtime { outline: none; }
  .sup-runtime__announce {
    position: absolute; inline-size: 1px; block-size: 1px; overflow: hidden;
    clip-path: inset(50%); white-space: nowrap;
  }
  .sup-runtime__form {
    display: grid; gap: var(--sup-space-3); max-inline-size: 28rem;
    margin-block-start: var(--sup-space-4);
  }
  .sup-runtime__field { display: grid; gap: var(--sup-space-1); }
  .sup-runtime__field > span { font-weight: 600; }
  .sup-runtime__field input,
  .sup-runtime__field select {
    inline-size: 100%; padding: var(--sup-space-2) var(--sup-space-3);
    border: 1px solid var(--sup-color-border); border-radius: var(--sup-radius-md);
    background: var(--sup-color-surface); color: var(--sup-color-text);
    font: inherit;
  }
  .sup-runtime__error { color: var(--sup-color-danger, #b42318); font-weight: 600; }
  .sup-runtime__mount { display: block; }
`;

export type RuntimeAuthMode = "signin" | "expired" | "invalid";

export interface RuntimeAuthPanelProps {
  readonly mode: RuntimeAuthMode;
  readonly login: RuntimeLoginClient;
  readonly transportAvailable: boolean;
  readonly onIssued: (issued: IssuedRuntimeSession) => void;
  readonly onFailure: (code: RuntimeLoginFailureCode) => void;
}

const AUTH_HEADINGS: Readonly<Record<RuntimeAuthMode, string>> = Object.freeze({
  signin: "Вход в демонстрационный стенд",
  expired: "Сеанс истёк",
  invalid: "Сеанс недействителен",
});

const AUTH_DESCRIPTIONS: Readonly<Record<RuntimeAuthMode, string>> = Object.freeze({
  signin: "Введите учётные данные демонстрационного стенда. Пароль не сохраняется.",
  expired: "Сервер больше не принимает текущий сеанс. Войдите повторно, чтобы продолжить.",
  invalid: "Сервер не подтвердил данные сеанса. Войдите повторно.",
});

const LOGIN_ERROR_TEXT: Readonly<Record<RuntimeLoginFailureCode, string>> = Object.freeze({
  WEBRUNTIME_INVALID_INPUT: "Проверьте тип учётной записи, организацию, логин и пароль.",
  WEBRUNTIME_AUTH_FAILED: "Неверный логин или пароль.",
  WEBRUNTIME_UNAVAILABLE: "Сервер недоступен. Повторите попытку.",
});

// START_CONTRACT: RuntimeAuthPanel
// INPUTS: Panel mode, injected login client, transport availability and issued/failure callbacks.
// OUTPUTS: Accessible form with labelled fields; on success only opaque tokens/actor leave through onIssued.
// ERRORS: Every login failure maps to a generic message; server messages are never rendered.
// END_CONTRACT: RuntimeAuthPanel
export function RuntimeAuthPanel({
  mode,
  login,
  transportAvailable,
  onIssued,
  onFailure,
}: RuntimeAuthPanelProps) {
  const titleId = useId();
  const descriptionId = useId();
  const kindId = useId();
  const employerIdField = useId();
  const loginId = useId();
  const passwordId = useId();
  const errorId = useId();

  const [kind, setKind] = useState<"internal" | "client">("internal");
  const [employerId, setEmployerId] = useState("");
  const [loginName, setLoginName] = useState("");
  const [password, setPassword] = useState("");
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<RuntimeLoginFailureCode | null>(null);

  const state = mode === "expired" ? "expired" : mode === "invalid" ? "invalid-session" : "login";

  async function submit(): Promise<void> {
    if (pending || !transportAvailable) return;
    setPending(true);
    setFailure(null);
    try {
      const issued = await login({ kind, employerId, login: loginName, password });
      setPassword("");
      onIssued(issued);
    } catch (cause) {
      const code: RuntimeLoginFailureCode =
        cause instanceof RuntimeLoginError ? cause.code : "WEBRUNTIME_UNAVAILABLE";
      setPassword("");
      setFailure(code);
      onFailure(code);
    } finally {
      setPending(false);
    }
  }

  return (
    <section className="sup-state" data-runtime-state={state} aria-labelledby={titleId} aria-describedby={descriptionId}>
      <Badge tone={mode === "signin" ? "info" : "warning"}>
        {mode === "signin" ? "401" : "Сессия"}
      </Badge>
      <h1 id={titleId} className="sup-title" tabIndex={-1}>
        {AUTH_HEADINGS[mode]}
      </h1>
      <p id={descriptionId} className="sup-description">
        {AUTH_DESCRIPTIONS[mode]}
      </p>
      {transportAvailable ? null : (
        <p className="sup-description" data-runtime-login-unavailable="true">
          Форма входа недоступна: стенд не подключил транспорт сессии.
        </p>
      )}
      <form
        className="sup-runtime__form"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <label className="sup-runtime__field" htmlFor={kindId}>
          <span>Тип учётной записи</span>
          <select
            id={kindId}
            value={kind}
            disabled={pending || !transportAvailable}
            onChange={(event) => setKind(event.target.value === "client" ? "client" : "internal")}
          >
            <option value="internal">Сотрудник</option>
            <option value="client">Клиент</option>
          </select>
        </label>
        <label className="sup-runtime__field" htmlFor={employerIdField}>
          <span>Организация</span>
          <input
            id={employerIdField}
            name="employerId"
            autoComplete="organization"
            required
            value={employerId}
            disabled={pending || !transportAvailable}
            onChange={(event) => setEmployerId(event.target.value)}
          />
        </label>
        <label className="sup-runtime__field" htmlFor={loginId}>
          <span>Логин</span>
          <input
            id={loginId}
            name="login"
            autoComplete="username"
            required
            value={loginName}
            disabled={pending || !transportAvailable}
            onChange={(event) => setLoginName(event.target.value)}
          />
        </label>
        <label className="sup-runtime__field" htmlFor={passwordId}>
          <span>Пароль</span>
          <input
            id={passwordId}
            name="password"
            type="password"
            autoComplete="current-password"
            required
            value={password}
            disabled={pending || !transportAvailable}
            onChange={(event) => setPassword(event.target.value)}
          />
        </label>
        {failure === null ? null : (
          <p id={errorId} className="sup-runtime__error" role="alert" data-runtime-login-error={failure}>
            {LOGIN_ERROR_TEXT[failure]}
          </p>
        )}
        <Button type="submit" variant="primary" disabled={pending || !transportAvailable}>
          {pending ? "Вход…" : "Войти"}
        </Button>
      </form>
    </section>
  );
}

export interface RuntimeUnavailablePanelProps {
  readonly onRetry: () => void;
}

// START_CONTRACT: RuntimeUnavailablePanel
// INPUTS: Retry callback.
// OUTPUTS: Alert surface that offers an explicit retry instead of rendering stale or invented data.
// ERRORS: No error payload is displayed; the server message is never trusted or echoed.
// END_CONTRACT: RuntimeUnavailablePanel
export function RuntimeUnavailablePanel({ onRetry }: RuntimeUnavailablePanelProps) {
  const titleId = useId();
  return (
    <section className="sup-state sup-state--missing" data-runtime-state="unavailable" role="alert" aria-labelledby={titleId}>
      <Badge tone="warning">503</Badge>
      <h1 id={titleId} className="sup-title">
        Сервер недоступен
      </h1>
      <p className="sup-description">
        Не удалось связаться с API. Проверьте подключение и повторите попытку — данные не подставляются.
      </p>
      <Button variant="primary" onClick={onRetry}>
        Повторить
      </Button>
    </section>
  );
}

// START_CONTRACT: RuntimeDeniedPanel
// INPUTS: None.
// OUTPUTS: Neutral 403 surface that never names the requested route or entity.
// ERRORS: None; this is the terminal denial state.
// END_CONTRACT: RuntimeDeniedPanel
export function RuntimeDeniedPanel() {
  const titleId = useId();
  return (
    <section className="sup-state sup-state--denied" data-runtime-state="forbidden" role="alert" aria-labelledby={titleId}>
      <Badge tone="neutral">403</Badge>
      <h1 id={titleId} className="sup-title">
        Доступ запрещён
      </h1>
      <p className="sup-description">
        У вашей учётной записи нет разрешения на этот раздел. Вернитесь в доступное рабочее место.
      </p>
      <code className="sup-state__code">WEBRUNTIME_POLICY_VIOLATION</code>
    </section>
  );
}

// START_CONTRACT: RuntimeNotFoundPanel
// INPUTS: None.
// OUTPUTS: Deny-by-default 404 for every path outside the runtime catalogue.
// ERRORS: None; unknown paths are never mounted.
// END_CONTRACT: RuntimeNotFoundPanel
export function RuntimeNotFoundPanel() {
  const titleId = useId();
  return (
    <section className="sup-state sup-state--missing" data-runtime-state="not-found" role="alert" aria-labelledby={titleId}>
      <Badge tone="warning">404</Badge>
      <h1 id={titleId} className="sup-title">
        Страница не найдена
      </h1>
      <p className="sup-description">Проверьте адрес или вернитесь в доступное рабочее место.</p>
      <code className="sup-state__code">WEBRUNTIME_INVALID_INPUT</code>
    </section>
  );
}

export interface RuntimeUnavailableFeatureProps {
  readonly module: string;
  readonly title: string;
  readonly description: string;
}

// START_CONTRACT: RuntimeUnavailableFeature
// INPUTS: Reporting/feature module id, heading and description supplied by the route catalogue.
// OUTPUTS: Explicit "not yet available" surface with no rows, metrics or placeholder values.
// ERRORS: None; the state is informational and does not fabricate data.
// END_CONTRACT: RuntimeUnavailableFeature
export function RuntimeUnavailableFeature({
  module,
  title,
  description,
}: RuntimeUnavailableFeatureProps) {
  const titleId = useId();
  return (
    <section className="sup-page" data-runtime-unavailable={module} aria-labelledby={titleId}>
      <div className="sup-page__header">
        <p className="sup-eyebrow">{module} · WEBRUNTIME_NOT_AVAILABLE</p>
        <h1 id={titleId} className="sup-title">
          {title}
        </h1>
        <p className="sup-description">{description}</p>
        <Badge tone="warning">Раздел пока недоступен</Badge>
      </div>
      <p className="sup-description">
        Раздел ещё не подключён к стенду. Данные не запрашиваются и не подставляются; как только появится
        реализация, здесь откроется рабочий экран.
      </p>
      <code className="sup-state__code">WEBRUNTIME_NOT_AVAILABLE</code>
    </section>
  );
}
