// START_CONTRACT: TaskGrid
/**
 * Presentational task grid: sortable columns, authored filter groups, pagination and explicit
 * loading/error/empty states. It only renders the server-projected rows it receives; sorting,
 * filtering and paging are intent callbacks.
 */
import { useId } from "react";
import { Button } from "@sup/web/shell";
import type { FilterMode, StatusFilterGroupDefinition, TaskGridColumn, TaskSort } from "./model";

export interface TaskGridSearchControl {
  readonly label: string;
  readonly value: string;
  readonly placeholder?: string | undefined;
  readonly onChange: (value: string) => void;
}

export interface TaskGridStatusFilterControl {
  readonly legend: string;
  readonly mode: FilterMode;
  readonly groups: readonly StatusFilterGroupDefinition[];
  readonly selectedIds: readonly string[];
  readonly onToggle?: ((filterId: string) => void) | undefined;
}

export interface TaskGridProps<TRow> {
  readonly title: string;
  readonly columns: readonly TaskGridColumn<TRow>[];
  readonly rows: readonly TRow[];
  readonly total: number;
  readonly page: number;
  readonly pageSize: number;
  readonly sort: TaskSort;
  readonly onSortChange: (columnId: string) => void;
  readonly search?: TaskGridSearchControl | undefined;
  readonly statusFilters?: TaskGridStatusFilterControl | undefined;
  readonly onPageChange: (page: number) => void;
  readonly isLoading: boolean;
  readonly error: string | null;
  readonly onRetry: (() => void) | undefined;
  readonly emptyMessage: string;
}

const SORT_INDICATOR = Object.freeze({ ascending: "▲", descending: "▼", none: "↕" });

function sortIndicator(sort: TaskSort, columnId: string): string {
  if (sort.columnId !== columnId) return SORT_INDICATOR.none;
  return sort.direction === "asc" ? SORT_INDICATOR.ascending : SORT_INDICATOR.descending;
}

export function TaskGrid<TRow>({
  title,
  columns,
  rows,
  total,
  page,
  pageSize,
  sort,
  onSortChange,
  search,
  statusFilters,
  onPageChange,
  isLoading,
  error,
  onRetry,
  emptyMessage,
}: TaskGridProps<TRow>) {
  const headingId = useId();
  const lastPage = Math.max(1, Math.ceil(total / pageSize));
  const from = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const to = Math.min(page * pageSize, total);
  const showTable = !isLoading && error === null && rows.length > 0;

  return (
    <div className="sup-grid" aria-labelledby={headingId}>
      <div className="sup-grid__header">
        <h2 id={headingId} className="sup-card__title">{title}</h2>
        <p className="sup-grid__count" role="status">
          {isLoading ? "Загрузка задач…" : `Найдено задач: ${total}`}
        </p>
      </div>

      {search || statusFilters ? (
        <div className="sup-toolbar">
          {search ? (
            <p className="sup-toolbar__field">
              <label className="sup-toolbar__label" htmlFor={`${headingId}-search`}>{search.label}</label>
              <input
                id={`${headingId}-search`}
                className="sup-toolbar__input"
                type="search"
                value={search.value}
                placeholder={search.placeholder ?? ""}
                onChange={(event) => search.onChange(event.currentTarget.value)}
              />
            </p>
          ) : null}
          {statusFilters ? (
            <fieldset className="sup-toolbar__filters">
              <legend className="sup-toolbar__label">{statusFilters.legend}</legend>
              {statusFilters.mode === "fixed" ? (
                <p className="sup-toolbar__fixed">
                  {statusFilters.groups[0]?.label ?? ""}
                </p>
              ) : (
                <ul
                  className={`sup-toolbar__filter-list${statusFilters.mode === "grouped" ? " sup-toolbar__filter-list--grouped" : ""}`}
                >
                  {statusFilters.groups.map((group) => (
                    <li key={group.id} className="sup-toolbar__filter-item">
                      <label className="sup-toolbar__checkbox">
                        <input
                          type="checkbox"
                          checked={statusFilters.selectedIds.includes(group.id)}
                          onChange={() => statusFilters.onToggle?.(group.id)}
                        />
                        <span>{group.label}</span>
                      </label>
                    </li>
                  ))}
                </ul>
              )}
            </fieldset>
          ) : null}
        </div>
      ) : null}

      {isLoading ? <p className="sup-grid__state" role="status">Загрузка задач…</p> : null}

      {!isLoading && error !== null ? (
        <div className="sup-grid__state sup-grid__state--error" role="alert">
          <p>{error}</p>
          {onRetry ? <Button variant="secondary" onClick={onRetry}>Повторить</Button> : null}
        </div>
      ) : null}

      {!isLoading && error === null && rows.length === 0 ? (
        <p className="sup-grid__state" role="status">{emptyMessage}</p>
      ) : null}

      {showTable ? (
        <>
          <div className="sup-grid__table-wrapper">
            <table className="sup-table sup-grid__table" aria-label={title}>
              <thead>
                <tr>
                  {columns.map((column) => {
                    const active = sort.columnId === column.id;
                    return (
                      <th
                        key={column.id}
                        scope="col"
                        className={column.align === "end" ? "sup-grid__cell--end" : undefined}
                        aria-sort={
                          column.sortable
                            ? active
                              ? sort.direction === "asc"
                                ? "ascending"
                                : "descending"
                              : "none"
                            : undefined
                        }
                      >
                        {column.sortable ? (
                          <button
                            type="button"
                            className="sup-grid__sort"
                            aria-label={`Сортировать по «${column.label}»`}
                            onClick={() => onSortChange(column.id)}
                          >
                            <span>{column.label}</span>
                            <span className="sup-grid__sort-indicator" aria-hidden="true">
                              {sortIndicator(sort, column.id)}
                            </span>
                          </button>
                        ) : (
                          <span>{column.label}</span>
                        )}
                      </th>
                    );
                  })}
                </tr>
              </thead>
              <tbody>
                {rows.map((row, index) => (
                  <tr key={rowKey(row, index)} className="sup-grid__row">
                    {columns.map((column) => (
                      <td
                        key={column.id}
                        className={column.align === "end" ? "sup-grid__cell--end" : undefined}
                      >
                        {column.format(row)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <nav className="sup-grid__pagination" aria-label="Постраничная навигация">
            <Button
              variant="secondary"
              disabled={page <= 1}
              onClick={() => onPageChange(page - 1)}
              ariaLabel="Предыдущая страница"
            >
              Назад
            </Button>
            <p className="sup-grid__page-status" role="status">
              {`Записи ${from}–${to} из ${total}`}
            </p>
            <Button
              variant="secondary"
              disabled={page >= lastPage}
              onClick={() => onPageChange(page + 1)}
              ariaLabel="Следующая страница"
            >
              Вперёд
            </Button>
          </nav>
        </>
      ) : null}
    </div>
  );
}

function rowKey(row: unknown, index: number): string {
  if (typeof row === "object" && row !== null && "id" in row && typeof (row as { id: unknown }).id === "string") {
    return (row as { id: string }).id;
  }
  return `row-${index}`;
}
// END_CONTRACT: TaskGrid
