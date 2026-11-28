// START_CONTRACT: Editor panels
/**
 * Read-only panels for the files, comments, work, release, related and table tabs. They render
 * server-projected rows only; rich-text bodies are always rendered as text, never as markup.
 */
import type { ReactNode } from "react";
import type {
  EditorCommentRecord,
  EditorFileRecord,
  EditorRelatedRecord,
  EditorReleaseRecord,
  EditorTable,
  EditorWorkRecord,
} from "./model";
import { formatDate, formatMinutes } from "./model";

export interface EmptyStateProps {
  readonly children: ReactNode;
}

export function EmptyState({ children }: EmptyStateProps) {
  return <p className="sup-editor__empty">{children}</p>;
}

export interface CommentsPanelProps {
  readonly comments: readonly EditorCommentRecord[];
  readonly mode: "internal" | "client";
}

// START_BLOCK_SPLIT_COMMENTS
export function CommentsPanel({ comments, mode }: CommentsPanelProps) {
  const clientComments = comments.filter((comment) => comment.visibility === "client");
  const internalComments = mode === "client" ? [] : comments.filter((comment) => comment.visibility === "internal");
  return (
    <div className="sup-editor__comments">
      <section className="sup-editor__stack" aria-label="Комментарии для клиента">
        <h3 className="sup-editor__panel-title">Комментарии для клиента</h3>
        {clientComments.length === 0 ? (
          <EmptyState>Комментариев для клиента нет.</EmptyState>
        ) : (
          <ol className="sup-editor__comment-list">
            {clientComments.map((comment) => (
              <li key={comment.id} className="sup-editor__comment">
                <p className="sup-editor__comment-meta">
                  {comment.authorName} · {formatDate(comment.createdAt)}
                  {comment.deleted === true ? " · удалён" : ""}
                </p>
                <p className="sup-editor__comment-body">{comment.body}</p>
              </li>
            ))}
          </ol>
        )}
      </section>
      {mode === "internal" ? (
        <section className="sup-editor__stack" aria-label="Внутренние комментарии">
          <h3 className="sup-editor__panel-title">Внутренние комментарии</h3>
          <p className="sup-editor__hint">Внутренние комментарии никогда не передаются клиенту.</p>
          {internalComments.length === 0 ? (
            <EmptyState>Внутренних комментариев нет.</EmptyState>
          ) : (
            <ol className="sup-editor__comment-list">
              {internalComments.map((comment) => (
                <li key={comment.id} className="sup-editor__comment sup-editor__comment--internal">
                  <p className="sup-editor__comment-meta">
                    {comment.authorName} · {formatDate(comment.createdAt)}
                    {comment.deleted === true ? " · удалён" : ""}
                  </p>
                  <p className="sup-editor__comment-body">{comment.body}</p>
                </li>
              ))}
            </ol>
          )}
        </section>
      ) : null}
    </div>
  );
}
// END_BLOCK_SPLIT_COMMENTS

export interface FilesPanelProps {
  readonly files: readonly EditorFileRecord[];
}

export function FilesPanel({ files }: FilesPanelProps) {
  if (files.length === 0) return <EmptyState>Прикреплённых файлов нет.</EmptyState>;
  return (
    <ul className="sup-editor__file-list" aria-label="Прикреплённые файлы">
      {files.map((file) => (
        <li key={file.id} className="sup-editor__file">
          <span className="sup-editor__file-name">{file.name}</span>
          <span className="sup-editor__file-meta">
            {file.kind} · {file.sizeLabel} · {file.authorName} · {formatDate(file.uploadedAt)}
          </span>
        </li>
      ))}
    </ul>
  );
}

export interface TablePanelProps {
  readonly label: string;
  readonly table: EditorTable | undefined;
}

export function TablePanel({ label, table }: TablePanelProps) {
  if (!table || table.rows.length === 0) return <EmptyState>Строк нет.</EmptyState>;
  return (
    <div className="sup-editor__table-wrap">
      <table className="sup-editor__table">
        <caption className="sup-editor__table-caption">{label}</caption>
        <thead>
          <tr>
            {table.columns.map((column) => (
              <th key={column} scope="col">{column}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {table.rows.map((row) => (
            <tr key={row.id}>
              {row.cells.map((cell, index) => (
                <td key={`${row.id}-${index}`}>{cell}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export interface WorkPanelProps {
  readonly tables: Readonly<Record<string, EditorTable>>;
  readonly tableKeys: readonly string[];
  readonly label: string;
}

export function WorkPanel({ tables, tableKeys, label }: WorkPanelProps) {
  const present = tableKeys.filter((key) => tables[key] !== undefined);
  if (present.length === 0) return <EmptyState>Учётных записей нет.</EmptyState>;
  return (
    <div className="sup-editor__work">
      {present.map((key) => (
        <TablePanel key={key} label={label} table={tables[key]} />
      ))}
    </div>
  );
}

export interface WorkJournalProps {
  readonly entries: readonly EditorWorkRecord[];
}

export function WorkJournal({ entries }: WorkJournalProps) {
  if (entries.length === 0) return <EmptyState>Трудозатрат нет.</EmptyState>;
  return (
    <ul className="sup-editor__journal" aria-label="Трудозатраты">
      {entries.map((entry) => (
        <li key={entry.id} className="sup-editor__journal-row">
          <span>{formatDate(entry.date)}</span>
          <span>{entry.employeeName}</span>
          <span>{formatMinutes(entry.minutes)}</span>
          <span>{entry.description}</span>
        </li>
      ))}
    </ul>
  );
}

export interface ReleasePanelProps {
  readonly release: EditorReleaseRecord | null;
}

export function ReleasePanel({ release }: ReleasePanelProps) {
  if (release === null) return <EmptyState>Релиз не назначен.</EmptyState>;
  return (
    <dl className="sup-editor__summary" aria-label="Релиз">
      <div>
        <dt>Номер</dt>
        <dd>{release.number}</dd>
      </div>
      <div>
        <dt>Наименование</dt>
        <dd>{release.name}</dd>
      </div>
      <div>
        <dt>Статус</dt>
        <dd>{release.status}</dd>
      </div>
      <div>
        <dt>Плановая дата</dt>
        <dd>{formatDate(release.plannedDate)}</dd>
      </div>
    </dl>
  );
}

export interface RelatedDocumentsPanelProps {
  readonly documents: readonly EditorRelatedRecord[];
}

export function RelatedDocumentsPanel({ documents }: RelatedDocumentsPanelProps) {
  if (documents.length === 0) return <EmptyState>Связанных документов нет.</EmptyState>;
  return (
    <ul className="sup-editor__related" aria-label="Связанные документы">
      {documents.map((document) => (
        <li key={document.id} className="sup-editor__related-row">
          <span className="sup-editor__related-type">{document.entityLabel}</span>
          <span>{document.number}</span>
          <span>{document.title}</span>
          <span className="sup-editor__related-status">{document.status}</span>
        </li>
      ))}
    </ul>
  );
}
// END_CONTRACT: Editor panels
