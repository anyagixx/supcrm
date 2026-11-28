// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Render PostgreSQL identifiers deterministically so reserved words and mixed case can never break generated DDL.
// SCOPE: Identifier validation and quoting only; no schema shape, metadata or SQL semantics live here.
// DEPENDS: ./errors for typed validation failures.
// LINKS: docs/modules/M-060.xml; docs/verification/V-M-060.xml
// END_MODULE_CONTRACT

import { DatabaseSchemaError } from "./errors";

/** Every M-060 table lives in the fixed public schema; only the object name is user/schema-defined. */
const PUBLIC_SCHEMA = "public";

// START_CONTRACT: quoteIdentifier
// INPUTS: A single unqualified PostgreSQL identifier from the Drizzle registry.
// OUTPUTS: The double-quoted identifier with embedded quotes doubled (SQL-standard escaping).
// ERRORS: DATABASESCHEMA_INVALID_INPUT for an empty identifier or one containing NUL.
// END_CONTRACT: quoteIdentifier
export function quoteIdentifier(identifier: string): string {
  if (identifier.length === 0 || identifier.includes("\u0000")) {
    throw new DatabaseSchemaError(
      "DATABASESCHEMA_INVALID_INPUT",
      "SQL identifiers must be non-empty and free of NUL characters.",
      { field: "identifier" },
    );
  }
  return `"${identifier.replaceAll('"', '""')}"`;
}

// START_CONTRACT: quoteSchemaObject
// INPUTS: An unqualified table, index, constraint or policy object name.
// OUTPUTS: `public."name"` — the fixed schema stays unquoted, the object name is always quoted and escaped.
// ERRORS: DATABASESCHEMA_INVALID_INPUT from quoteIdentifier.
// END_CONTRACT: quoteSchemaObject
export function quoteSchemaObject(identifier: string): string {
  return `${PUBLIC_SCHEMA}.${quoteIdentifier(identifier)}`;
}
