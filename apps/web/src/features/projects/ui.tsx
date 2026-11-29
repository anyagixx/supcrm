// START_CONTRACT: ProjectsRefusal
/**
 * Accessible typed refusal surface. It renders the canonical PROJECTSWORKSPACE_* code and a
 * stable localized message; server text, identifiers and payloads are never displayed here.
 */
import type { ProjectsErrorPresentation } from "./model";

export interface ProjectsRefusalProps {
  readonly presentation: ProjectsErrorPresentation;
  readonly title?: string | undefined;
  readonly onRetry?: (() => void) | undefined;
}

export function ProjectsRefusal({ presentation, title = "Действие отклонено", onRetry }: ProjectsRefusalProps) {
  return (
    <div className="sup-projects__refusal" role="alert">
      <p className="sup-projects__refusal-title">{title}</p>
      <p className="sup-projects__refusal-message">{presentation.message}</p>
      <code className="sup-state__code">{presentation.code}</code>
      {onRetry && presentation.retryable ? (
        <button type="button" className="sup-button sup-button--secondary" onClick={onRetry}>
          Повторить
        </button>
      ) : null}
    </div>
  );
}
// END_CONTRACT: ProjectsRefusal
