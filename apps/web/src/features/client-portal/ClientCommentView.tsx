// START_CONTRACT: ClientCommentView
/**
 * Render only the client-visible comment stream (КомментарииКлиента). Internal-stream records and
 * records from another employer are dropped as a display guard; bodies are rendered as text, never
 * as HTML. The audit marker carries a fixed outcome only and never comment text or authors.
 */
import { useEffect, useId, useRef } from "react";
import {
  CLIENT_PORTAL_AUDIT_MARKERS,
  projectVisibleComments,
  type ClientComment,
  type ClientPortalAuditEvent,
  type ClientPortalScope,
} from "./model";

export interface ClientCommentViewProps {
  readonly comments: readonly ClientComment[] | null;
  readonly scope: ClientPortalScope;
  readonly isLoading: boolean;
  readonly isError: boolean;
  readonly onRetry?: (() => void) | undefined;
  readonly onAudit?: ((event: ClientPortalAuditEvent) => void) | undefined;
}

// START_CONTRACT: ClientCommentView
// [ClientPortal][ClientCommentView][BLOCK_RENDER_VISIBLE_COMMENTS]
export function ClientCommentView({ comments, scope, isLoading, isError, onRetry, onAudit }: ClientCommentViewProps) {
  const headingId = useId();
  const auditRef = useRef(onAudit);
  auditRef.current = onAudit;
  const raw = comments ?? [];
  const visible = projectVisibleComments(scope, raw);
  const loaded = !isLoading && !isError && comments !== null;

  useEffect(() => {
    if (!loaded) return;
    auditRef.current?.({
      marker: CLIENT_PORTAL_AUDIT_MARKERS.renderComments,
      outcome: visible.length > 0 ? "rendered" : "empty",
    });
  }, [loaded, visible.length]);

  return (
    <section className="sup-client-comments" aria-labelledby={headingId}>
      <h3 id={headingId} className="sup-client-subtitle">Комментарии</h3>
      {isLoading ? <p className="sup-client-state" role="status">Загрузка комментариев…</p> : null}
      {!isLoading && isError ? (
        <div className="sup-client-state sup-client-state--error" role="alert">
          <p>Не удалось загрузить комментарии.</p>
          {onRetry ? <button type="button" className="sup-button sup-button--secondary" onClick={onRetry}>Повторить</button> : null}
        </div>
      ) : null}
      {loaded && visible.length === 0 ? <p className="sup-client-empty" role="status">Комментариев пока нет.</p> : null}
      {loaded && visible.length > 0 ? (
        <ol className="sup-client-comment-list">
          {visible.map((comment) => (
            <li key={comment.id} className="sup-client-comment">
              <p className="sup-client-comment__meta">
                <span>{comment.authorLabel}</span>
                {comment.createdAt ? <span>{comment.createdAt.slice(0, 10)}</span> : null}
              </p>
              <p className="sup-client-comment__body">{comment.body}</p>
            </li>
          ))}
        </ol>
      ) : null}
    </section>
  );
}
// END_CONTRACT: ClientCommentView
