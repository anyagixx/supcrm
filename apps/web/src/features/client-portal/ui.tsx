// START_CONTRACT: Client portal UI primitives
/**
 * Shared presentational primitives for M-052: semantic master tables, breadcrumbs, detail focus
 * management and explicit loading/error/empty/denied states. Everything renders as text; no HTML
 * injection is used anywhere.
 */
import { useEffect, useId, useRef, type ReactNode, type RefObject } from "react";
import { Button } from "@sup/web/shell";
import {
  clientPortalHash,
  type ClientPortalRoute,
  type ClientTableColumn,
} from "./model";

export interface PortalBreadcrumbsProps {
  readonly workspaceLabel: string;
  readonly detail: boolean;
  readonly onNavigate: (route: ClientPortalRoute) => void;
  readonly workspace: ClientPortalRoute["workspace"];
}

export function PortalBreadcrumbs({ workspaceLabel, workspace, detail, onNavigate }: PortalBreadcrumbsProps) {
  return (
    <nav className="sup-client-breadcrumbs" aria-label="Хлебные крошки">
      <ol>
        <li>
          <a href="#/client/projects" onClick={(event) => navigate(event, onNavigate, { workspace: "projects", entityId: null, creating: false })}>
            Кабинет клиента
          </a>
        </li>
        <li>
          {detail ? (
            <a href={clientPortalHash({ workspace, entityId: null, creating: false })} onClick={(event) => navigate(event, onNavigate, { workspace, entityId: null, creating: false })}>
              {workspaceLabel}
            </a>
          ) : (
            <span aria-current="page">{workspaceLabel}</span>
          )}
        </li>
        {detail ? <li><span aria-current="page">Карточка</span></li> : null}
      </ol>
    </nav>
  );
}

function navigate(
  event: { preventDefault: () => void; button?: number; metaKey?: boolean; ctrlKey?: boolean; shiftKey?: boolean; altKey?: boolean },
  onNavigate: (route: ClientPortalRoute) => void,
  route: ClientPortalRoute,
): void {
  if (event.button !== undefined && event.button !== 0) return;
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  onNavigate(route);
}

export interface ClientTableProps<T> {
  readonly caption: string;
  readonly columns: readonly ClientTableColumn<T>[];
  readonly rows: readonly T[];
  readonly rowRoute?: ((row: T) => ClientPortalRoute) | undefined;
  readonly onNavigate?: ((route: ClientPortalRoute) => void) | undefined;
  readonly emptyMessage: string;
}

// START_CONTRACT: ClientTable
/** Semantic table with row-level deep links; the first link column carries the accessible row name. */
export function ClientTable<T extends { readonly id: string }>({
  caption,
  columns,
  rows,
  rowRoute,
  onNavigate,
  emptyMessage,
}: ClientTableProps<T>) {
  if (rows.length === 0) return <p className="sup-client-empty" role="status">{emptyMessage}</p>;
  return (
    <div className="sup-client-table-wrap">
      <table className="sup-client-table">
        <caption>{caption}</caption>
        <thead>
          <tr>
            {columns.map((column) => (
              <th
                key={column.id}
                scope="col"
                className={column.align === "end" ? "sup-client-cell--end" : undefined}
              >
                {column.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.id}>
              {columns.map((column) => {
                const value = column.format(row);
                const link = column.isLink && rowRoute && onNavigate;
                return (
                  <td key={column.id} className={column.align === "end" ? "sup-client-cell--end" : undefined}>
                    {link ? (
                      <a
                        href={clientPortalHash(rowRoute(row))}
                        onClick={(event) => navigate(event, onNavigate, rowRoute(row))}
                      >
                        {value}
                      </a>
                    ) : (
                      value
                    )}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
// END_CONTRACT: ClientTable

export interface MasterTableProps<T> extends ClientTableProps<T> {
  readonly title: string;
  readonly isLoading: boolean;
  readonly error: string | null;
  readonly onRetry: () => void;
  readonly headingRef?: RefObject<HTMLHeadingElement | null> | undefined;
}

export function MasterTable<T extends { readonly id: string }>({
  title,
  isLoading,
  error,
  onRetry,
  headingRef,
  ...table
}: MasterTableProps<T>) {
  const headingId = useId();
  return (
    <section className="sup-client-master" aria-labelledby={headingId}>
      <h2 id={headingId} ref={headingRef} className="sup-client-section-title" tabIndex={-1}>{title}</h2>
      {isLoading ? <p className="sup-client-state" role="status">Загрузка…</p> : null}
      {!isLoading && error !== null ? (
        <div className="sup-client-state sup-client-state--error" role="alert">
          <p>{error}</p>
          <Button variant="secondary" onClick={onRetry}>Повторить</Button>
        </div>
      ) : null}
      {!isLoading && error === null ? <ClientTable {...table} /> : null}
    </section>
  );
}

export type PortalStateKind = "loading" | "error" | "empty" | "not-found" | "forbidden";

export interface PortalStateMessageProps {
  readonly kind: PortalStateKind;
  readonly message: string;
  readonly code?: string | undefined;
  readonly onRetry?: (() => void) | undefined;
}

// START_CONTRACT: PortalStateMessage
/** One accessible state surface per condition; errors and denials are announced immediately. */
export function PortalStateMessage({ kind, message, code, onRetry }: PortalStateMessageProps) {
  const isAlert = kind === "error" || kind === "not-found" || kind === "forbidden";
  const title =
    kind === "forbidden"
      ? "Доступ ограничен"
      : kind === "not-found"
        ? "Запись не найдена"
        : kind === "error"
          ? "Не удалось загрузить данные"
          : null;
  return (
    <div
      className={`sup-client-state${isAlert ? " sup-client-state--error" : ""}`}
      role={isAlert ? "alert" : "status"}
      aria-live={isAlert ? "assertive" : "polite"}
    >
      {title ? <h3 className="sup-client-state__title">{title}</h3> : null}
      <p>{message}</p>
      {code ? <code className="sup-client-state__code">{code}</code> : null}
      {onRetry ? <Button variant="secondary" onClick={onRetry}>Повторить</Button> : null}
    </div>
  );
}
// END_CONTRACT: PortalStateMessage

export interface ClientDetailProps {
  readonly heading: string;
  readonly workspace: ClientPortalRoute["workspace"];
  readonly entityId: string;
  readonly isBusy: boolean;
  readonly onNavigate: (route: ClientPortalRoute) => void;
  readonly detailRef: RefObject<HTMLElement | null>;
  readonly children: ReactNode;
}

// START_CONTRACT: ClientDetail
/** Detail region with breadcrumbs, a back link and managed focus when a card is opened. */
export function ClientDetail({
  heading,
  workspace,
  entityId,
  isBusy,
  onNavigate,
  detailRef,
  children,
}: ClientDetailProps) {
  const headingId = useId();
  return (
    <section
      className="sup-client-detail"
      role="region"
      aria-labelledby={headingId}
      aria-busy={isBusy}
      tabIndex={-1}
      ref={detailRef as RefObject<HTMLElement>}
    >
      <div className="sup-client-detail__bar">
        <a
          className="sup-client-back"
          href={clientPortalHash({ workspace, entityId: null, creating: false })}
          onClick={(event) => navigate(event, onNavigate, { workspace, entityId: null, creating: false })}
        >
          ← Назад к списку
        </a>
      </div>
      <h2 id={headingId} className="sup-client-section-title">{heading}</h2>
      <div data-entity-id={entityId}>{children}</div>
    </section>
  );
}
// END_CONTRACT: ClientDetail

export interface DetailField {
  readonly id: string;
  readonly label: string;
  readonly value: string | null | undefined;
  readonly wide?: boolean | undefined;
}

export function DetailFields({ fields }: { readonly fields: readonly DetailField[] }) {
  return (
    <dl className="sup-client-fields">
      {fields.map((field) => (
        <div key={field.id} className={field.wide ? "sup-client-field sup-client-field--wide" : "sup-client-field"}>
          <dt>{field.label}</dt>
          <dd>{field.value && field.value.length > 0 ? field.value : "—"}</dd>
        </div>
      ))}
    </dl>
  );
}

// START_CONTRACT: useDetailFocus
/** Focus the opened detail region and restore focus to the master heading after going back. */
export function useDetailFocus(entityId: string | null): {
  readonly detailRef: RefObject<HTMLElement | null>;
  readonly masterRef: RefObject<HTMLHeadingElement | null>;
} {
  const detailRef = useRef<HTMLElement>(null);
  const masterRef = useRef<HTMLHeadingElement>(null);
  const previousEntity = useRef<string | null>(entityId);

  useEffect(() => {
    if (entityId !== null) detailRef.current?.focus();
    else if (previousEntity.current !== null) masterRef.current?.focus();
    previousEntity.current = entityId;
  }, [entityId]);

  return { detailRef, masterRef };
}
// END_CONTRACT: useDetailFocus
