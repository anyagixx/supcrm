// START_CONTRACT: HistoryTimeline
/**
 * Read-only revision timeline. It renders immutable before/after snapshots only and never exposes
 * an input or a mutation affordance, matching the dump's "Лог" tab.
 */
import type { EditorHistoryRevision } from "./model";
import { formatDate } from "./model";

export interface HistoryTimelineProps {
  readonly revisions: readonly EditorHistoryRevision[];
  readonly emptyLabel?: string | undefined;
}

// START_BLOCK_RENDER_HISTORY
export function HistoryTimeline({ revisions, emptyLabel = "История изменений пуста." }: HistoryTimelineProps) {
  if (revisions.length === 0) {
    return <p className="sup-editor__empty">{emptyLabel}</p>;
  }
  const ordered = [...revisions].reverse();
  return (
    <div className="sup-editor__history">
      <p className="sup-editor__hint">История неизменяема и доступна только для чтения.</p>
      <ol className="sup-editor__history-list" aria-label="История изменений">
        {ordered.map((revision) => (
          <li key={`${revision.version}-${revision.changedAt}`} className="sup-editor__history-item">
            <div className="sup-editor__history-head">
              <span className="sup-editor__history-version">Версия {revision.version}</span>
              <span>{formatDate(revision.changedAt)}</span>
              <span>{revision.actorName}</span>
            </div>
            <p className="sup-editor__history-summary">{revision.summary}</p>
            {revision.changes.length === 0 ? null : (
              <dl className="sup-editor__history-changes">
                {revision.changes.map((change) => (
                  <div key={`${revision.version}-${change.field}`}>
                    <dt>{change.label}</dt>
                    <dd>
                      <span className="sup-editor__history-before">{change.before}</span>
                      <span aria-hidden="true"> → </span>
                      <span className="sup-editor__history-after">{change.after}</span>
                    </dd>
                  </div>
                ))}
              </dl>
            )}
          </li>
        ))}
      </ol>
    </div>
  );
}
// END_BLOCK_RENDER_HISTORY
// END_CONTRACT: HistoryTimeline
