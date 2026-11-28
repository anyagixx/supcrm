// START_CONTRACT: EntityEditors
/**
 * M-051 containers: one TanStack Query load and one optimistic-version save per editor, with the
 * typed EntityApi injected. The client mode projects the payload again so forbidden payroll, rate
 * and internal-comment fields can never reach the DOM.
 */
import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient, type QueryKey } from "@tanstack/react-query";
import { Button } from "@sup/web/shell";
import type { EditorSaveRequest, EntityApi } from "./api";
import { EditorSaveError, isEditorApiError, isEditorSaveError, presentEditorError } from "./api";
import { EntityEditorShell } from "./EntityEditorShell";
import type {
  EditorAuditEvent,
  EditorEntityType,
  EditorFieldValue,
  EditorMode,
  EditorRecord,
  EditorTabId,
} from "./model";
import { buildEditorSchema, collectSaveValues, deriveStatusLock, projectClientRecord } from "./model";

export interface EntityEditorProps {
  readonly api: EntityApi;
  readonly entityId: string;
  /** Defaults to the internal employee editor. */
  readonly mode?: EditorMode | undefined;
  readonly initialTab?: EditorTabId | undefined;
  readonly readOnly?: boolean | undefined;
  readonly onClose?: (() => void) | undefined;
  readonly onSaved?: ((record: EditorRecord) => void) | undefined;
  readonly onAudit?: ((event: EditorAuditEvent) => void) | undefined;
}

export interface EntityEditorFactoryProps extends EntityEditorProps {
  readonly entityType: EditorEntityType;
}

export const EDITOR_QUERY_ROOT = "entity-editor" as const;

function editorQueryKey(entityType: EditorEntityType, entityId: string, mode: EditorMode): QueryKey {
  return [EDITOR_QUERY_ROOT, entityType, entityId, mode];
}

interface EntityEditorViewProps extends EntityEditorProps {
  readonly entityType: EditorEntityType;
}

// START_BLOCK_LOAD_EDITOR
function EntityEditorView({ api, entityId, entityType, mode = "internal", initialTab, readOnly = false, onClose, onSaved, onAudit }: EntityEditorViewProps) {
  const queryClient = useQueryClient();
  const queryKey = useMemo(() => editorQueryKey(entityType, entityId, mode), [entityId, entityType, mode]);
  const [statusMessage, setStatusMessage] = useState<string | undefined>(undefined);

  const editorQuery = useQuery<EditorRecord>({
    queryKey,
    queryFn: async () => api.loadEditor({ entityType, entityId, mode }),
  });

  const record = useMemo<EditorRecord | undefined>(() => {
    if (editorQuery.data === undefined) return undefined;
    // Defence in depth: the API already returns a redacted payload for client mode.
    return mode === "client" ? projectClientRecord(editorQuery.data) : editorQuery.data;
  }, [editorQuery.data, mode]);

  const mutation = useMutation<EditorRecord, Error, EditorSaveRequest>({
    mutationFn: async (request) => {
      const outcome = await api.saveEditor(request);
      if (!outcome.ok) {
        throw new EditorSaveError(outcome.code, outcome.message, outcome.fieldErrors ?? []);
      }
      return outcome.record;
    },
    onSuccess: (saved) => {
      queryClient.setQueryData(queryKey, saved);
      setStatusMessage("Изменения сохранены.");
      onSaved?.(saved);
    },
    onError: () => setStatusMessage(undefined),
  });

  const saveError = useMemo<EditorSaveError | null>(() => {
    if (mutation.error === null) return null;
    if (isEditorSaveError(mutation.error)) return mutation.error;
    return new EditorSaveError("ENTITYEDITORS_TRANSACTION_FAILED", mutation.error.message);
  }, [mutation.error]);

  if (editorQuery.isPending) {
    return (
      <div className="sup-editor">
        <p className="sup-editor__loading" role="status">Загрузка документа…</p>
      </div>
    );
  }

  if (editorQuery.isError || record === undefined) {
    const error = editorQuery.error;
    const presentation = presentEditorError(
      isEditorApiError(error) ? error.code : "ENTITYEDITORS_TRANSACTION_FAILED",
      error?.message,
    );
    return (
      <div className="sup-editor">
        <div className="sup-editor__banner" role="alert">
          <p>{presentation.message}</p>
          <Button variant="secondary" onClick={() => void editorQuery.refetch()}>
            Повторить загрузку
          </Button>
        </div>
      </div>
    );
  }

  const schema = buildEditorSchema(record.entityType, record.mode);
  const statusLock = deriveStatusLock(record.entityType, { status: record.status, posted: record.posted });

  function handleSave(values: Readonly<Record<string, EditorFieldValue>>) {
    if (record === undefined) return;
    const projected = collectSaveValues(schema, record.policy, values, statusLock);
    mutation.mutate({
      entityType: record.entityType,
      entityId: record.id,
      mode: record.mode,
      expectedVersion: record.version,
      values: projected,
    });
  }

  return (
    <EntityEditorShell
      record={record}
      initialTab={initialTab}
      readOnly={readOnly}
      saving={mutation.isPending}
      saveError={saveError}
      statusMessage={statusMessage}
      onSave={handleSave}
      onCancel={onClose ?? (() => undefined)}
      onReload={() => {
        void queryClient.invalidateQueries({ queryKey });
        setStatusMessage(undefined);
      }}
      onAudit={onAudit}
    />
  );
}
// END_BLOCK_LOAD_EDITOR

// START_BLOCK_ENTITY_EDITORS
export function TaskEditor(props: EntityEditorProps) {
  return <EntityEditorView {...props} entityType="task" />;
}

export function RfcEditor(props: EntityEditorProps) {
  return <EntityEditorView {...props} entityType="rfc" />;
}

export function ProjectEditor(props: EntityEditorProps) {
  return <EntityEditorView {...props} entityType="project" />;
}

export function LuvrEditor(props: EntityEditorProps) {
  return <EntityEditorView {...props} entityType="luvr" />;
}

export function WorkforceEditor(props: EntityEditorProps) {
  return <EntityEditorView {...props} entityType="workforce" />;
}

/** Public factory the shell routes to by entity type. */
export function EntityEditorFactory({ entityType, ...props }: EntityEditorFactoryProps) {
  return <EntityEditorView {...props} entityType={entityType} />;
}
// END_BLOCK_ENTITY_EDITORS
// END_CONTRACT: EntityEditors
