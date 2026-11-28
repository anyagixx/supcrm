// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Provide typed, data-free schema and migration planning errors.
// SCOPE: Error codes, violation payloads and safe messages; never includes SQL parameters or data values.
// DEPENDS: M-002 error style.
// LINKS: docs/modules/M-060.xml; docs/verification/V-M-060.xml
// END_MODULE_CONTRACT

export type DatabaseSchemaErrorCode =
  | "DATABASESCHEMA_INVALID_INPUT"
  | "DATABASESCHEMA_CONVENTION_VIOLATION"
  | "DATABASESCHEMA_DUPLICATE_TABLE"
  | "DATABASESCHEMA_MISSING_FK_TARGET";

export interface SchemaViolation {
  readonly rule: string;
  readonly table: string;
  readonly column?: string;
  readonly detail: string;
}

export interface DatabaseSchemaErrorOptions {
  readonly field?: string;
  readonly table?: string;
  readonly column?: string;
  readonly violations?: readonly SchemaViolation[];
}

export class DatabaseSchemaError extends Error {
  readonly code: DatabaseSchemaErrorCode;
  readonly field: string | undefined;
  readonly table: string | undefined;
  readonly column: string | undefined;
  readonly violations: readonly SchemaViolation[];

  constructor(
    code: DatabaseSchemaErrorCode,
    message: string,
    options: DatabaseSchemaErrorOptions = {},
  ) {
    super(message);
    this.name = new.target.name;
    this.code = code;
    this.field = options.field;
    this.table = options.table;
    this.column = options.column;
    this.violations = Object.freeze([...(options.violations ?? [])]);
  }
}
