// START_CONTRACT: ProjectList
/**
 * Presentational project list: status/client filters, sortable columns, pagination and explicit
 * loading/empty/error states. It renders only server rows and raises intent callbacks; filtering,
 * sorting and paging are view-state owned by the container.
 */
import { useId } from "react";
import { Badge } from "@sup/web/shell";
import type { ProjectRecord } from "./api";
import {
  PROJECT_COLUMNS,
  PROJECT_STATUS_NAMES,
  formatDate,
  optionLabel,
  projectStatusLabel,
  type ProjectListFilters,
  type ProjectPage,
  type ProjectSort,
  type ProjectSortColumn,
  type ProjectsErrorPresentation,
  type ProjectsOption,
  type ProjectsOptions,
} from "./model";
import { ProjectsRefusal } from "./ui";

export interface ProjectListProps {
  readonly page: ProjectPage;
  readonly filters: ProjectListFilters;
  readonly sort: ProjectSort;
  readonly clientOptions: readonly ProjectsOption[];
  readonly options: ProjectsOptions | undefined;
  readonly canCreate: boolean;
  readonly isLoading: boolean;
  readonly error: string | null;
  readonly refusal: ProjectsErrorPresentation | null;
  readonly onRetry: () => void;
  readonly onFilterChange: (filters: ProjectListFilters) => void;
  readonly onSortChange: (column: ProjectSortColumn) => void;
  readonly onPageChange: (page: number) => void;
  readonly onOpen: (projectId: string) => void;
  readonly onCreate: () => void;
}

const SORT_INDICATOR = Object.freeze({ ascending: "▲", descending: "▼", none: "↕" });

function sortIndicator(sort: ProjectSort, columnId: string): string {
  if (sort.column !== columnId) return SORT_INDICATOR.none;
  return sort.direction === "asc" ? SORT_INDICATOR.ascending : SORT_INDICATOR.descending;
}

function statusTone(status: ProjectRecord["status"]): "neutral" | "info" | "success" | "warning" {
  if (status === "Сдан" || status === "Закрыт") return "success";
  if (status === "Расторгнут") return "warning";
  if (status === "ВРаботе") return "info";
  return "neutral";
}

export function ProjectList({
  page,
  filters,
  sort,
  clientOptions,
  options,
  canCreate,
  isLoading,
  error,
  refusal,
  onRetry,
  onFilterChange,
  onSortChange,
  onPageChange,
  onOpen,
  onCreate,
}: ProjectListProps) {
  const headingId = useId();
  const statusId = useId();
  const clientId = useId();
  const rows = page.rows;
  const showTable = !isLoading && error === null && rows.length > 0;

  return (
    <section className="sup-projects__list" aria-labelledby={headingId}>
      <div className="sup-projects__list-header">
        <h2 id={headingId} className="sup-card__title">Список проектов</h2>
        <p className="sup-projects__count" role="status">
          {isLoading ? "Загрузка проектов…" : `Найдено проектов: ${page.total}`}
        </p>
        <button
          type="button"
          className="sup-button sup-button--primary"
          aria-disabled={!canCreate}
          onClick={onCreate}
        >
          Создать проект
        </button>
      </div>

      {refusal ? <ProjectsRefusal presentation={refusal} title="Создание проекта недоступно" /> : null}

      <div className="sup-projects__toolbar">
        <p className="sup-projects__field">
          <label className="sup-projects__label" htmlFor={statusId}>Статус</label>
          <select
            id={statusId}
            className="sup-projects__input"
            value={filters.status}
            onChange={(event) =>
              onFilterChange({
                ...filters,
                status: event.currentTarget.value === "all" ? "all" : (event.currentTarget.value as ProjectRecord["status"]),
              })
            }
          >
            <option value="all">Все статусы</option>
            {PROJECT_STATUS_NAMES.map((status) => (
              <option key={status} value={status}>{projectStatusLabel(status)}</option>
            ))}
          </select>
        </p>
        <p className="sup-projects__field">
          <label className="sup-projects__label" htmlFor={clientId}>Клиент</label>
          <select
            id={clientId}
            className="sup-projects__input"
            value={filters.clientId}
            onChange={(event) => onFilterChange({ ...filters, clientId: event.currentTarget.value })}
          >
            <option value="all">Все клиенты</option>
            {clientOptions.map((option) => (
              <option key={option.id} value={option.id}>{option.label}</option>
            ))}
          </select>
        </p>
      </div>

      {isLoading ? <p className="sup-projects__state" role="status">Загрузка проектов…</p> : null}

      {!isLoading && error !== null ? (
        <div className="sup-projects__state sup-projects__state--error" role="alert">
          <p>{error}</p>
          <button type="button" className="sup-button sup-button--secondary" onClick={onRetry}>Повторить</button>
        </div>
      ) : null}

      {!isLoading && error === null && page.total === 0 ? (
        <p className="sup-projects__state" role="status">Проекты не найдены.</p>
      ) : null}

      {showTable ? (
        <>
          <div className="sup-projects__table-wrapper">
            <table className="sup-table sup-projects__table" aria-label="Проекты">
              <thead>
                <tr>
                  {PROJECT_COLUMNS.map((column) => {
                    const active = sort.column === column.id;
                    return (
                      <th
                        key={column.id}
                        scope="col"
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
                            className="sup-projects__sort"
                            aria-label={`Сортировать по «${column.label}»`}
                            onClick={() => onSortChange(column.id as ProjectSortColumn)}
                          >
                            <span>{column.label}</span>
                            <span className="sup-projects__sort-indicator" aria-hidden="true">
                              {sortIndicator(sort, column.id)}
                            </span>
                          </button>
                        ) : (
                          <span>{column.label}</span>
                        )}
                      </th>
                    );
                  })}
                  <th scope="col">Действия</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((project) => (
                  <tr key={project.id} className="sup-projects__row">
                    <td>{project.name}</td>
                    <td>{optionLabel(clientOptions, project.clientId)}</td>
                    <td>
                      <Badge tone={statusTone(project.status)}>{projectStatusLabel(project.status)}</Badge>
                    </td>
                    <td>{formatDate(project.requiredDate)}</td>
                    <td>
                      {optionLabel(
                        options?.employees,
                        project.responsibleEmployeeId ?? project.team?.managerEmployeeId ?? null,
                      )}
                    </td>
                    <td>
                      <button
                        type="button"
                        className="sup-button sup-button--secondary sup-projects__open"
                        aria-label={`Открыть проект «${project.name}»`}
                        onClick={() => onOpen(project.id)}
                      >
                        Открыть
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <nav className="sup-projects__pagination" aria-label="Постраничная навигация проектов">
            <button
              type="button"
              className="sup-button sup-button--secondary"
              disabled={page.page <= 1}
              aria-label="Предыдущая страница"
              onClick={() => onPageChange(page.page - 1)}
            >
              Назад
            </button>
            <p className="sup-projects__page-status" role="status">
              {`Записи ${page.from}–${page.to} из ${page.total}`}
            </p>
            <button
              type="button"
              className="sup-button sup-button--secondary"
              disabled={page.page >= page.lastPage}
              aria-label="Следующая страница"
              onClick={() => onPageChange(page.page + 1)}
            >
              Вперёд
            </button>
          </nav>
        </>
      ) : null}
    </section>
  );
}
// END_CONTRACT: ProjectList
