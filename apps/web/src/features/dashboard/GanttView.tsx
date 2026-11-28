// START_CONTRACT: GanttView
/**
 * Read-only Gantt timeline over the authored task dates. Zoom changes the day scale; milestone
 * markers are the dump's lifecycle dates. A details/summary table is always available as the
 * accessible fallback, and the chart uses text labels rather than injected HTML.
 */
import { useId, useMemo } from "react";
import {
  GANTT_ZOOM_LEVELS,
  buildGanttModel,
  computeGanttRange,
  formatDate,
  ganttOffsetDays,
  type GanttZoom,
  type WorkbenchTaskRow,
} from "./model";

export interface GanttViewProps {
  readonly tasks: readonly WorkbenchTaskRow[];
  readonly zoom: GanttZoom;
  readonly onZoomChange: (zoom: GanttZoom) => void;
  readonly isLoading: boolean;
  readonly error: string | null;
  readonly onRetry: (() => void) | undefined;
  readonly emptyMessage: string;
}

export function GanttView({
  tasks,
  zoom,
  onZoomChange,
  isLoading,
  error,
  onRetry,
  emptyMessage,
}: GanttViewProps) {
  const headingId = useId();
  const model = useMemo(() => buildGanttModel(tasks), [tasks]);
  const range = useMemo(() => computeGanttRange(model), [model]);
  const pixelsPerDay = GANTT_ZOOM_LEVELS.find((level) => level.id === zoom)?.pixelsPerDay ?? 8;
  const chartWidth = Math.max(240, range.days * pixelsPerDay);

  return (
    <div className="sup-gantt" aria-labelledby={headingId}>
      <div className="sup-grid__header">
        <h2 id={headingId} className="sup-card__title">Диаграмма Ганта</h2>
        <p className="sup-grid__count" role="status">
          {isLoading ? "Загрузка диаграммы…" : `Задач на диаграмме: ${model.length}`}
        </p>
      </div>

      <div className="sup-gantt__controls" role="group" aria-label="Масштаб диаграммы">
        {GANTT_ZOOM_LEVELS.map((level) => (
          <button
            key={level.id}
            type="button"
            className={`sup-button ${zoom === level.id ? "sup-button--primary" : "sup-button--secondary"}`}
            aria-pressed={zoom === level.id}
            onClick={() => onZoomChange(level.id)}
          >
            {level.label}
          </button>
        ))}
      </div>

      {isLoading ? <p className="sup-grid__state" role="status">Загрузка диаграммы…</p> : null}

      {!isLoading && error !== null ? (
        <div className="sup-grid__state sup-grid__state--error" role="alert">
          <p>{error}</p>
          {onRetry ? <button type="button" className="sup-button sup-button--secondary" onClick={onRetry}>Повторить</button> : null}
        </div>
      ) : null}

      {!isLoading && error === null && tasks.length === 0 ? (
        <p className="sup-grid__state" role="status">{emptyMessage}</p>
      ) : null}

      {!isLoading && error === null && tasks.length > 0 && model.length === 0 ? (
        <p className="sup-grid__state" role="status">Нет задач с датами для диаграммы.</p>
      ) : null}

      {!isLoading && error === null && model.length > 0 ? (
        <>
          <p className="sup-gantt__range">
            {`Период: ${formatDate(range.start)} — ${formatDate(range.end)}`}
          </p>
          <div
            className="sup-gantt__chart"
            role="group"
            aria-label="Диаграмма Ганта задач: плановые и требуемые даты"
          >
            {model.map((row) => {
              const startOffset = ganttOffsetDays(range, row.startDate);
              const endOffset = ganttOffsetDays(range, row.endDate);
              const barWidth = Math.max(1, endOffset - startOffset + 1);
              return (
                <div key={row.task.id} className="sup-gantt__row">
                  <div className="sup-gantt__label">
                    <span className="sup-gantt__number">{row.task.number}</span>
                    <span className="sup-gantt__name">{row.task.name}</span>
                  </div>
                  <div className="sup-gantt__track" style={{ width: `${chartWidth}px` }}>
                    <div
                      className="sup-gantt__bar"
                      role="img"
                      aria-label={`Задача ${row.task.number}: ${row.task.name}, с ${formatDate(row.startDate)} по ${formatDate(row.endDate)}`}
                      style={{
                        left: `${startOffset * pixelsPerDay}px`,
                        width: `${barWidth * pixelsPerDay}px`,
                      }}
                    />
                    {row.milestones.map((milestone) => (
                      <span
                        key={`${row.task.id}-${milestone.label}-${milestone.date}`}
                        className="sup-gantt__milestone"
                        role="img"
                        aria-label={`${milestone.label}: ${formatDate(milestone.date)}`}
                        title={`${milestone.label}: ${formatDate(milestone.date)}`}
                        style={{ left: `${ganttOffsetDays(range, milestone.date) * pixelsPerDay}px` }}
                      />
                    ))}
                  </div>
                </div>
              );
            })}
          </div>

          <details className="sup-gantt__fallback">
            <summary>Доступное представление диаграммы</summary>
            <table className="sup-table" aria-label="Доступный список задач диаграммы Ганта">
              <thead>
                <tr>
                  <th scope="col">Задача</th>
                  <th scope="col">Начало</th>
                  <th scope="col">Плановое окончание</th>
                  <th scope="col">Вехи</th>
                </tr>
              </thead>
              <tbody>
                {model.map((row) => (
                  <tr key={`fallback-${row.task.id}`}>
                    <td>{`${row.task.number} · ${row.task.name}`}</td>
                    <td>{formatDate(row.startDate)}</td>
                    <td>{formatDate(row.endDate)}</td>
                    <td>
                      {row.milestones.length === 0
                        ? "—"
                        : row.milestones.map((milestone) => `${milestone.label}: ${formatDate(milestone.date)}`).join("; ")}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </details>
        </>
      ) : null}
    </div>
  );
}
// END_CONTRACT: GanttView
