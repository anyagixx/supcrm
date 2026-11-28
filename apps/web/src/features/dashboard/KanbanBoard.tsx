// START_CONTRACT: KanbanBoard
/**
 * Eleven-column Kanban in the exact manager-form order. Drag-and-drop and the keyboard menu
 * produce transition intents only: the board never mutates task data. The parent owns the
 * optimistic update and rollback; a locally disallowed drop is rejected visually without a call.
 */
import { useEffect, useId, useRef, useState, type DragEvent } from "react";
import { Badge } from "@sup/web/shell";
import {
  KANBAN_COLUMNS,
  WORKBENCH_AUDIT_MARKERS,
  canStartDrag,
  computeKanbanTimeMinutes,
  evaluateDropTarget,
  findKanbanColumn,
  formatDate,
  formatMinutes,
  groupTasksByKanban,
  type KanbanColumnDefinition,
  type KanbanColumnId,
  type WorkbenchAuditEvent,
  type WorkbenchErrorCode,
  type WorkbenchTaskRow,
} from "./model";
import type { KanbanTransitionRequest } from "./api";

export interface KanbanRejection {
  readonly taskId: string;
  readonly columnId: KanbanColumnId;
  readonly code: WorkbenchErrorCode;
  readonly message: string;
}

export interface KanbanBoardProps {
  readonly tasks: readonly WorkbenchTaskRow[];
  readonly pendingTaskId: string | null;
  readonly rejection: KanbanRejection | null;
  readonly onRequestTransition: (request: KanbanTransitionRequest) => void;
  readonly onAudit?: ((event: WorkbenchAuditEvent) => void) | undefined;
  readonly isLoading: boolean;
  readonly error: string | null;
  readonly onRetry: (() => void) | undefined;
  readonly emptyMessage: string;
}

const REJECTION_MESSAGES: Readonly<Record<"not-permitted" | "not-allowed-target", string>> = Object.freeze({
  "not-permitted": "У вас нет права переводить эту задачу. Изменения не отправлены.",
  "not-allowed-target": "Для этой задачи переход в выбранную колонку не разрешён сервером.",
});

export function KanbanBoard({
  tasks,
  pendingTaskId,
  rejection,
  onRequestTransition,
  onAudit,
  isLoading,
  error,
  onRetry,
  emptyMessage,
}: KanbanBoardProps) {
  const headingId = useId();
  const [draggingTaskId, setDraggingTaskId] = useState<string | null>(null);
  const [localRejection, setLocalRejection] = useState<KanbanRejection | null>(null);
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const activeRejection = rejection ?? localRejection;

  useEffect(() => {
    setLocalRejection(null);
  }, [rejection]);

  const selectedTask = selectedTaskId === null ? undefined : tasks.find((task) => task.id === selectedTaskId);

  // START_BLOCK_REQUEST_TRANSITION
  // [WorkbenchUI][KanbanBoard][BLOCK_REQUEST_TRANSITION] Emit intent only; never write locally.
  function requestMove(task: WorkbenchTaskRow, column: KanbanColumnDefinition) {
    const decision = evaluateDropTarget(task, column.id);
    if (!decision.allowed) {
      if (decision.reason === "same-column") {
        setLocalRejection(null);
        return;
      }
      setLocalRejection({
        taskId: task.id,
        columnId: column.id,
        code: decision.code,
        message: REJECTION_MESSAGES[decision.reason === "not-permitted" ? "not-permitted" : "not-allowed-target"],
      });
      onAudit?.({ marker: WORKBENCH_AUDIT_MARKERS.requestTransition, outcome: "rejected" });
      return;
    }
    setLocalRejection(null);
    onAudit?.({ marker: WORKBENCH_AUDIT_MARKERS.requestTransition, outcome: "requested" });
    onRequestTransition({
      taskId: task.id,
      columnId: column.id,
      fromStatus: task.status,
      toStatus: decision.targetStatus,
      expectedVersion: task.version,
    });
  }

  function handleDrop(column: KanbanColumnDefinition, event: DragEvent<HTMLElement>) {
    event.preventDefault();
    const task = draggingTaskId === null ? undefined : tasks.find((candidate) => candidate.id === draggingTaskId);
    setDraggingTaskId(null);
    if (task) requestMove(task, column);
  }
  // END_BLOCK_REQUEST_TRANSITION

  const columns = groupTasksByKanban(tasks);
  const rejectionColumn = activeRejection ? findKanbanColumn(activeRejection.columnId) : undefined;

  return (
    <div className="sup-kanban" aria-labelledby={headingId}>
      <div className="sup-grid__header">
        <h2 id={headingId} className="sup-card__title">Канбан</h2>
        <p className="sup-grid__count" role="status">
          {isLoading ? "Загрузка задач…" : `Всего задач: ${tasks.length}`}
        </p>
      </div>

      {isLoading ? <p className="sup-grid__state" role="status">Загрузка задач…</p> : null}

      {!isLoading && error !== null ? (
        <div className="sup-grid__state sup-grid__state--error" role="alert">
          <p>{error}</p>
          {onRetry ? <button type="button" className="sup-button sup-button--secondary" onClick={onRetry}>Повторить</button> : null}
        </div>
      ) : null}

      {!isLoading && error === null && tasks.length === 0 ? (
        <p className="sup-grid__state" role="status">{emptyMessage}</p>
      ) : null}

      {!isLoading && error === null && tasks.length > 0 ? (
        <>
          {activeRejection ? (
            <div className="sup-kanban__alert" role="alert">
              <p>{activeRejection.message}</p>
              <code className="sup-state__code">{activeRejection.code}</code>
              {rejectionColumn ? <p className="sup-kanban__alert-target">{`Колонка: ${rejectionColumn.label}`}</p> : null}
            </div>
          ) : null}

          <div className="sup-kanban__columns">
            {columns.map(({ column, tasks: columnTasks }) => {
              const rejected = activeRejection?.columnId === column.id;
              return (
                <section
                  key={column.id}
                  className={`sup-kanban__column${rejected ? " sup-kanban__column--rejected" : ""}`}
                  aria-labelledby={`${headingId}-${column.id}`}
                  data-column-id={column.id}
                  data-rejected={rejected ? "true" : "false"}
                  onDragOver={(event) => event.preventDefault()}
                  onDrop={(event) => handleDrop(column, event)}
                >
                  <h3 id={`${headingId}-${column.id}`} className="sup-kanban__column-title">
                    {column.label}
                    <span className="sup-kanban__count">{`Задач: ${columnTasks.length}`}</span>
                  </h3>
                  <ul className="sup-kanban__list" aria-label={`Задачи в колонке «${column.label}»`}>
                    {columnTasks.map((task) => (
                      <KanbanCard
                        key={task.id}
                        task={task}
                        pending={pendingTaskId === task.id}
                        selected={selectedTaskId === task.id}
                        rejected={activeRejection?.taskId === task.id}
                        onSelect={() => setSelectedTaskId(selectedTaskId === task.id ? null : task.id)}
                        onMove={(target) => requestMove(task, target)}
                        onDragStart={() => setDraggingTaskId(task.id)}
                        onDragEnd={() => setDraggingTaskId(null)}
                      />
                    ))}
                  </ul>
                  {columnTasks.length === 0 ? <p className="sup-kanban__empty">Нет задач</p> : null}
                </section>
              );
            })}
          </div>

          {selectedTask ? (
            <section className="sup-card sup-kanban__details" aria-labelledby={`${headingId}-details`}>
              <h3 id={`${headingId}-details`} className="sup-card__title">Информация о задаче</h3>
              <dl className="sup-kanban__details-list">
                <dt>Номер</dt>
                <dd>{selectedTask.number}</dd>
                <dt>Ответственный</dt>
                <dd>{selectedTask.responsibleName ?? "—"}</dd>
                <dt>Ответственный: план</dt>
                <dd>{formatMinutes(selectedTask.plannedResponsibleMinutes)}</dd>
                <dt>Ответственный: факт</dt>
                <dd>{formatMinutes(selectedTask.actualResponsibleMinutes)}</dd>
                <dt>Исполнитель</dt>
                <dd>{selectedTask.executorName ?? "—"}</dd>
                <dt>Исполнитель: план</dt>
                <dd>{formatMinutes(selectedTask.plannedExecutorMinutes)}</dd>
                <dt>Исполнитель: факт</dt>
                <dd>{formatMinutes(selectedTask.actualExecutorMinutes)}</dd>
                <dt>Дата создания</dt>
                <dd>{formatDate(selectedTask.createdAt)}</dd>
                <dt>RFC / Проект</dt>
                <dd>{selectedTask.basisLabel ?? "—"}</dd>
                <dt>Краткое описание</dt>
                <dd>{selectedTask.name}</dd>
              </dl>
            </section>
          ) : null}
        </>
      ) : null}
    </div>
  );
}

interface KanbanCardProps {
  readonly task: WorkbenchTaskRow;
  readonly pending: boolean;
  readonly selected: boolean;
  readonly rejected: boolean;
  readonly onSelect: () => void;
  readonly onMove: (column: KanbanColumnDefinition) => void;
  readonly onDragStart: () => void;
  readonly onDragEnd: () => void;
}

function KanbanCard({
  task,
  pending,
  selected,
  rejected,
  onSelect,
  onMove,
  onDragStart,
  onDragEnd,
}: KanbanCardProps) {
  const menuId = useId();
  const [menuOpen, setMenuOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const firstTargetRef = useRef<HTMLButtonElement>(null);
  const time = computeKanbanTimeMinutes(task);
  const draggable = canStartDrag(task) && !pending;
  const firstAllowedId = KANBAN_COLUMNS.find((column) => evaluateDropTarget(task, column.id).allowed)?.id;

  useEffect(() => {
    if (menuOpen) firstTargetRef.current?.focus();
  }, [menuOpen]);

  function closeMenu() {
    setMenuOpen(false);
    triggerRef.current?.focus();
  }

  return (
    <li
      className={`sup-kanban__card${pending ? " sup-kanban__card--pending" : ""}${selected ? " sup-kanban__card--selected" : ""}${rejected ? " sup-kanban__card--rejected" : ""}`}
      aria-label={`Задача ${task.number}`}
      data-task-id={task.id}
      draggable={draggable}
      aria-busy={pending}
      onDragStart={(event) => {
        if (!draggable) {
          event.preventDefault();
          return;
        }
        event.dataTransfer?.setData("text/plain", task.id);
        onDragStart();
      }}
      onDragEnd={onDragEnd}
    >
      <div className="sup-kanban__card-head">
        <span className="sup-kanban__number">{task.number}</span>
        {task.priority ? <Badge tone="info">{task.priority}</Badge> : null}
      </div>
      <p className="sup-kanban__name">{task.name}</p>
      <p className="sup-kanban__time">{`Время: ${formatMinutes(time)}`}</p>
      {pending ? <p className="sup-kanban__pending" role="status">Сохранение…</p> : null}
      <div className="sup-kanban__actions">
        <button
          ref={triggerRef}
          type="button"
          className="sup-button sup-button--ghost"
          aria-expanded={menuOpen}
          aria-controls={menuId}
          aria-label={`Переместить задачу ${task.number}`}
          onClick={() => setMenuOpen(!menuOpen)}
          onKeyDown={(event) => {
            if (event.key === "Escape" && menuOpen) {
              event.preventDefault();
              closeMenu();
            }
          }}
        >
          Переместить
        </button>
        <button
          type="button"
          className="sup-button sup-button--ghost"
          aria-pressed={selected}
          aria-label={`Показать информацию о задаче ${task.number}`}
          onClick={onSelect}
        >
          Подробнее
        </button>
      </div>
      {menuOpen ? (
        <div
          id={menuId}
          className="sup-kanban__menu"
          role="group"
          aria-label={`Колонки для задачи ${task.number}`}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              closeMenu();
            }
          }}
        >
          {KANBAN_COLUMNS.map((column) => {
            const decision = evaluateDropTarget(task, column.id);
            const disabled = !decision.allowed;
            return (
              <button
                key={column.id}
                ref={column.id === firstAllowedId ? firstTargetRef : undefined}
                type="button"
                className="sup-button sup-button--secondary sup-kanban__menu-item"
                aria-disabled={disabled}
                disabled={disabled}
                onClick={() => {
                  if (disabled) return;
                  setMenuOpen(false);
                  onMove(column);
                }}
              >
                {column.label}
              </button>
            );
          })}
          <p className="sup-kanban__menu-hint">
            {`Права и допустимые переходы: ${task.permissions.canTransition ? "переходы ограничены сервером" : "переходы недоступны"}`}
          </p>
        </div>
      ) : null}
    </li>
  );
}
// END_CONTRACT: KanbanBoard
