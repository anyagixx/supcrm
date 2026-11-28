// START_CONTRACT: Entity editor API boundary
/**
 * Injected transport for M-051. Components never call fetch; the editor container receives these
 * typed functions as props. The server owns authorization, redaction, field policy and optimistic
 * versioning, and answers with the canonical ENTITYEDITORS_* codes only.
 */
import type {
  EditorEntityType,
  EditorFieldError,
  EditorFieldValue,
  EditorMode,
  EditorRecord,
} from "./model";

export interface EditorLoadRequest {
  readonly entityType: EditorEntityType;
  readonly entityId: string;
  readonly mode: EditorMode;
}

export interface EditorSaveRequest {
  readonly entityType: EditorEntityType;
  readonly entityId: string;
  readonly mode: EditorMode;
  /** Optimistic version the editor loaded; a stale value produces ENTITYEDITORS_VERSION_CONFLICT. */
  readonly expectedVersion: string;
  readonly values: Readonly<Record<string, EditorFieldValue>>;
}

export type EditorErrorCode =
  | "ENTITYEDITORS_INVALID_INPUT"
  | "ENTITYEDITORS_POLICY_VIOLATION"
  | "ENTITYEDITORS_VALIDATION_FAILED"
  | "ENTITYEDITORS_VERSION_CONFLICT"
  | "ENTITYEDITORS_FORBIDDEN"
  | "ENTITYEDITORS_NOT_FOUND"
  | "ENTITYEDITORS_UNKNOWN_REFERENCE"
  | "ENTITYEDITORS_TRANSACTION_FAILED";

export const EDITOR_ERROR_CODES: readonly EditorErrorCode[] = Object.freeze([
  "ENTITYEDITORS_INVALID_INPUT",
  "ENTITYEDITORS_POLICY_VIOLATION",
  "ENTITYEDITORS_VALIDATION_FAILED",
  "ENTITYEDITORS_VERSION_CONFLICT",
  "ENTITYEDITORS_FORBIDDEN",
  "ENTITYEDITORS_NOT_FOUND",
  "ENTITYEDITORS_UNKNOWN_REFERENCE",
  "ENTITYEDITORS_TRANSACTION_FAILED",
]);

export type EditorSaveOutcome =
  | { readonly ok: true; readonly record: EditorRecord }
  | {
      readonly ok: false;
      readonly code: EditorErrorCode;
      readonly message: string;
      readonly fieldErrors?: readonly EditorFieldError[] | undefined;
    };

export interface EntityApi {
  readonly loadEditor: (request: EditorLoadRequest) => Promise<EditorRecord>;
  readonly saveEditor: (request: EditorSaveRequest) => Promise<EditorSaveOutcome>;
}

export type EditorErrorCategory = "validation" | "conflict" | "forbidden" | "notFound" | "unknownReference" | "transaction" | "invalid";

export interface EditorErrorPresentation {
  readonly category: EditorErrorCategory;
  readonly message: string;
  readonly reloadable: boolean;
  readonly fieldErrors: readonly EditorFieldError[];
}

const ERROR_MESSAGES: Readonly<Record<EditorErrorCode, string>> = Object.freeze({
  ENTITYEDITORS_INVALID_INPUT: "Данные формы некорректны. Проверьте заполненные поля.",
  ENTITYEDITORS_POLICY_VIOLATION: "Действие запрещено политикой доступа.",
  ENTITYEDITORS_VALIDATION_FAILED: "Проверьте выделенные поля: сервер отклонил сохранение.",
  ENTITYEDITORS_VERSION_CONFLICT: "Документ изменён другим пользователем. Загрузите актуальную версию и повторите правку.",
  ENTITYEDITORS_FORBIDDEN: "Недостаточно прав для изменения этого документа.",
  ENTITYEDITORS_NOT_FOUND: "Документ не найден или недоступен.",
  ENTITYEDITORS_UNKNOWN_REFERENCE: "Одно из связанных значений больше не существует. Проверьте ссылки.",
  ENTITYEDITORS_TRANSACTION_FAILED: "Не удалось сохранить изменения. Повторите попытку.",
});

const ERROR_CATEGORIES: Readonly<Record<EditorErrorCode, EditorErrorCategory>> = Object.freeze({
  ENTITYEDITORS_INVALID_INPUT: "invalid",
  ENTITYEDITORS_POLICY_VIOLATION: "forbidden",
  ENTITYEDITORS_VALIDATION_FAILED: "validation",
  ENTITYEDITORS_VERSION_CONFLICT: "conflict",
  ENTITYEDITORS_FORBIDDEN: "forbidden",
  ENTITYEDITORS_NOT_FOUND: "notFound",
  ENTITYEDITORS_UNKNOWN_REFERENCE: "unknownReference",
  ENTITYEDITORS_TRANSACTION_FAILED: "transaction",
});

export function isEditorErrorCode(value: unknown): value is EditorErrorCode {
  return typeof value === "string" && (EDITOR_ERROR_CODES as readonly string[]).includes(value);
}

/** Map a typed server refusal to the localized message, category and reload affordance. */
export function presentEditorError(
  code: EditorErrorCode,
  overrideMessage?: string,
  fieldErrors?: readonly EditorFieldError[],
): EditorErrorPresentation {
  const category = ERROR_CATEGORIES[code];
  return {
    category,
    message: overrideMessage !== undefined && overrideMessage !== "" ? overrideMessage : ERROR_MESSAGES[code],
    reloadable: category === "conflict" || category === "notFound" || category === "unknownReference" || category === "transaction",
    fieldErrors: fieldErrors ?? [],
  };
}

// START_CONTRACT: EditorSaveError
/** Typed refusal raised from a non-ok transport outcome so TanStack Query can surface it. */
export class EditorSaveError extends Error {
  readonly code: EditorErrorCode;
  readonly fieldErrors: readonly EditorFieldError[];

  constructor(code: EditorErrorCode, message: string, fieldErrors: readonly EditorFieldError[] = []) {
    super(message);
    this.name = "EditorSaveError";
    this.code = code;
    this.fieldErrors = fieldErrors;
  }
}
// END_CONTRACT: EditorSaveError

export function isEditorSaveError(value: unknown): value is EditorSaveError {
  return value instanceof EditorSaveError;
}

// START_CONTRACT: EditorApiError
/** Typed load refusal carrying the same canonical code vocabulary as save. */
export class EditorApiError extends Error {
  readonly code: EditorErrorCode;

  constructor(code: EditorErrorCode, message: string) {
    super(message);
    this.name = "EditorApiError";
    this.code = code;
  }
}
// END_CONTRACT: EditorApiError

export function isEditorApiError(value: unknown): value is EditorApiError {
  return value instanceof EditorApiError;
}
// END_CONTRACT: Entity editor API boundary
