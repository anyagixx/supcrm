/**
 * Shared async/refusal surfaces for M-070. Every asynchronous state is announced through an
 * ARIA live region or alert, and a refused section renders the typed code plus its reason
 * without issuing any request.
 */
import type { ReactNode } from "react";
import { Button } from "@sup/web/shell";
import type { FinanceErrorCode, FinanceRefusalReason } from "./model";

export interface FinanceStatusProps {
  readonly children: ReactNode;
}

// START_CONTRACT: FinanceStatus
/** Polite live region for loading/empty async states. */
export function FinanceStatus({ children }: FinanceStatusProps) {
  return (
    <p className="sup-finance__state" role="status" aria-live="polite">
      {children}
    </p>
  );
}
// END_CONTRACT: FinanceStatus

export interface FinanceErrorStateProps {
  readonly message: string;
  readonly onRetry: (() => void) | undefined;
  readonly retryLabel?: string | undefined;
}

export function FinanceErrorState({ message, onRetry, retryLabel = "Повторить" }: FinanceErrorStateProps) {
  return (
    <div className="sup-finance__state sup-finance__state--error" role="alert">
      <p>{message}</p>
      {onRetry === undefined ? null : (
        <Button variant="secondary" onClick={onRetry}>
          {retryLabel}
        </Button>
      )}
    </div>
  );
}

export interface FinanceNoteProps {
  readonly children: ReactNode;
}

export function FinanceNote({ children }: FinanceNoteProps) {
  return <p className="sup-finance__note">{children}</p>;
}

export interface FinanceRefusalProps {
  readonly title: string;
  readonly message: string;
  readonly code: FinanceErrorCode;
  readonly reason: FinanceRefusalReason;
}

// START_CONTRACT: FinanceRefusal
/** Accessible, typed refusal: the reason and the M-070 error code stay visible as text. */
export function FinanceRefusal({ title, message, code, reason }: FinanceRefusalProps) {
  return (
    <section className="sup-state sup-state--denied" role="alert" aria-label={title}>
      <p className="sup-eyebrow">Доступ ограничен</p>
      <h2 className="sup-title">{title}</h2>
      <p className="sup-description">{message}</p>
      <p className="sup-finance__refusal-reason">
        Причина: <span className="sup-finance__code">{reason}</span>
      </p>
      <p className="sup-finance__refusal-reason">
        Код: <code className="sup-state__code">{code}</code>
      </p>
    </section>
  );
}
// END_CONTRACT: FinanceRefusal
