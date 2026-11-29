// START_CONTRACT: ProblemQueue
/**
 * M-069 problem queue: status/system/client filters, search, pagination and the loading, empty and
 * error states. Rows are opened with a real button so Tab/Enter work natively; Arrow/Home/End move
 * focus between row buttons without leaving the table.
 */
import { useMemo, type KeyboardEvent } from "react";
import type { ServiceDeskProblem } from "./api";
import {
  PROBLEM_STATUS_OPTIONS,
  SERVICE_DESK_MESSAGES,
  collectClientIds,
  collectSystemIds,
  displayOrDash,
  filterProblems,
  formatDateTime,
  paginateProblems,
  problemStatusLabel,
  type ServiceDeskQueueFilters,
} from "./model";

export interface ProblemQueueProps {
  readonly problems: readonly ServiceDeskProblem[];
  readonly filters: ServiceDeskQueueFilters;
  readonly pageSize: number;
  readonly isLoading: boolean;
  readonly error: string | null;
  readonly onFiltersChange: (patch: Partial<ServiceDeskQueueFilters>) => void;
  readonly onOpen: (problemId: string) => void;
  readonly onRetry: () => void;
}

const ALL_OPTION_LABEL = "Все";
const ROW_BUTTON_SELECTOR = "button[data-problem-open]";

// START_CONTRACT: ProblemQueue
// INPUTS: The caller-scoped problem list, queue filters, page size and load/error state.
// OUTPUTS: An accessible table with derived filter options and a clamped page window.
// END_CONTRACT: ProblemQueue
export function ProblemQueue({
  problems,
  filters,
  pageSize,
  isLoading,
  error,
  onFiltersChange,
  onOpen,
  onRetry,
}: ProblemQueueProps) {
  const systemIds = useMemo(() => collectSystemIds(problems), [problems]);
  const clientIds = useMemo(() => collectClientIds(problems), [problems]);
  const filtered = useMemo(() => filterProblems(problems, filters), [problems, filters]);
  const page = useMemo(
    () => paginateProblems(filtered, filters.page, pageSize),
    [filtered, filters.page, pageSize],
  );

  function handleRowsKeyDown(event: KeyboardEvent<HTMLTableSectionElement>): void {
    if (
      event.key !== "ArrowDown" &&
      event.key !== "ArrowUp" &&
      event.key !== "Home" &&
      event.key !== "End"
    ) {
      return;
    }
    const buttons = Array.from(
      event.currentTarget.querySelectorAll<HTMLButtonElement>(ROW_BUTTON_SELECTOR),
    );
    const currentIndex = buttons.findIndex((button) => button === event.currentTarget.ownerDocument.activeElement);
    if (currentIndex < 0) return;
    event.preventDefault();
    const lastIndex = buttons.length - 1;
    let nextIndex = currentIndex;
    if (event.key === "ArrowDown") nextIndex = Math.min(lastIndex, currentIndex + 1);
    if (event.key === "ArrowUp") nextIndex = Math.max(0, currentIndex - 1);
    if (event.key === "Home") nextIndex = 0;
    if (event.key === "End") nextIndex = lastIndex;
    buttons[nextIndex]?.focus();
  }

  return (
    <section className="sup-sd-queue" aria-labelledby="service-desk-queue-title" aria-busy={isLoading}>
      <div className="sup-sd-queue__head">
        <h2 className="sup-sd-section-title" id="service-desk-queue-title">
          Очередь проблем
        </h2>
        <p className="sup-sd-queue__summary" aria-live="polite">
          {isLoading ? "Загрузка…" : `Найдено проблем: ${page.total}`}
        </p>
      </div>

      <div className="sup-sd-toolbar" role="search" aria-label="Фильтры очереди проблем">
        <label className="sup-sd-field" htmlFor="service-desk-search">
          <span className="sup-sd-field__label">Поиск</span>
          <input
            className="sup-sd-input"
            id="service-desk-search"
            type="search"
            value={filters.search}
            placeholder="Номер или название"
            autoComplete="off"
            onChange={(event) => onFiltersChange({ search: event.currentTarget.value })}
          />
        </label>

        <label className="sup-sd-field" htmlFor="service-desk-status-filter">
          <span className="sup-sd-field__label">Статус проблемы</span>
          <select
            className="sup-sd-select"
            id="service-desk-status-filter"
            value={filters.status}
            onChange={(event) =>
              onFiltersChange({
                status: event.currentTarget.value === "" ? "" : (event.currentTarget.value as ServiceDeskQueueFilters["status"]),
              })
            }
          >
            <option value="">{ALL_OPTION_LABEL}</option>
            {PROBLEM_STATUS_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </label>

        <label className="sup-sd-field" htmlFor="service-desk-system-filter">
          <span className="sup-sd-field__label">Система</span>
          <select
            className="sup-sd-select"
            id="service-desk-system-filter"
            value={filters.systemId}
            onChange={(event) => onFiltersChange({ systemId: event.currentTarget.value })}
          >
            <option value="">{ALL_OPTION_LABEL}</option>
            {systemIds.map((systemId) => (
              <option key={systemId} value={systemId}>
                {systemId}
              </option>
            ))}
          </select>
        </label>

        <label className="sup-sd-field" htmlFor="service-desk-client-filter">
          <span className="sup-sd-field__label">Клиент</span>
          <select
            className="sup-sd-select"
            id="service-desk-client-filter"
            value={filters.clientId}
            onChange={(event) => onFiltersChange({ clientId: event.currentTarget.value })}
          >
            <option value="">{ALL_OPTION_LABEL}</option>
            {clientIds.map((clientId) => (
              <option key={clientId} value={clientId}>
                {clientId}
              </option>
            ))}
          </select>
        </label>

        <div className="sup-sd-toolbar__actions">
          <button
            type="button"
            className="sup-button sup-button--secondary"
            onClick={() =>
              onFiltersChange({ status: "", systemId: "", clientId: "", search: "", page: 1 })
            }
          >
            Сбросить фильтры
          </button>
        </div>
      </div>

      {isLoading ? (
        <p className="sup-sd-state" role="status" aria-live="polite">
          Загрузка проблем…
        </p>
      ) : error !== null ? (
        <div className="sup-sd-state sup-sd-state--error" role="alert">
          <p>{error}</p>
          <button type="button" className="sup-button sup-button--secondary" onClick={onRetry}>
            Повторить
          </button>
        </div>
      ) : page.total === 0 ? (
        <p className="sup-sd-state" role="status" aria-live="polite">
          {SERVICE_DESK_MESSAGES.emptyQueue}
        </p>
      ) : (
        <>
          <div className="sup-sd-table-wrapper">
            <table className="sup-table sup-sd-table" aria-label="Очередь проблем">
              <caption className="sup-sd-visually-hidden">
                Очередь проблем сервис-деска с фильтрами и постраничным выводом
              </caption>
              <thead>
                <tr>
                  <th scope="col">Номер</th>
                  <th scope="col">Название</th>
                  <th scope="col">Статус</th>
                  <th scope="col">Класс</th>
                  <th scope="col">Система</th>
                  <th scope="col">Клиент</th>
                  <th scope="col">Создана</th>
                </tr>
              </thead>
              <tbody onKeyDown={handleRowsKeyDown}>
                {page.rows.map((problem) => (
                  <tr key={problem.id}>
                    <th scope="row" className="sup-sd-table__number">
                      <button
                        type="button"
                        className="sup-sd-open"
                        data-problem-open={problem.id}
                        aria-label={`Открыть проблему ${problem.number}: ${problem.name}`}
                        onClick={() => onOpen(problem.id)}
                      >
                        {problem.number}
                      </button>
                    </th>
                    <td>{problem.name}</td>
                    <td>
                      <span className="sup-sd-badge">{problemStatusLabel(problem.status)}</span>
                    </td>
                    <td>{displayOrDash(problem.classId)}</td>
                    <td>{displayOrDash(problem.systemId)}</td>
                    <td>{displayOrDash(problem.clientId)}</td>
                    <td>{formatDateTime(problem.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <nav className="sup-sd-pagination" aria-label="Постраничный вывод проблем">
            <button
              type="button"
              className="sup-button sup-button--secondary"
              disabled={page.page <= 1}
              onClick={() => onFiltersChange({ page: page.page - 1 })}
            >
              Предыдущая страница
            </button>
            <p className="sup-sd-page-status" aria-live="polite">
              Страница {page.page} из {page.pageCount} · всего {page.total}
            </p>
            <button
              type="button"
              className="sup-button sup-button--secondary"
              disabled={page.page >= page.pageCount}
              onClick={() => onFiltersChange({ page: page.page + 1 })}
            >
              Следующая страница
            </button>
          </nav>
        </>
      )}
    </section>
  );
}
