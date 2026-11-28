# ADR-1 — Functional parity over literal 1C cloning

**Status:** accepted (v1.0.0)

## Context

SUP 2.05 is a large 1C managed application with 621 top-level metadata objects and about 108,000 lines of BSL. The supplied dump contains configuration and code, but no infobase records, effective ACL assignments, attachments or runtime settings. A literal runtime clone would preserve platform coupling, unsafe credential handling and unresolved legacy defects without proving business equivalence.

## Decision

Build a TypeScript/Bun modular monolith with a React client, Hono API and PostgreSQL. Preserve confirmed active business behavior and configuration through a complete metadata crosswalk, normalized aggregates, append-only history/status periods, ledger movements and a transactional outbox. Replace 1C platform mechanisms with web equivalents and require golden 1C scenarios, all-report comparisons, security tests and migration reconciliation before cutover. Legacy fixes are separate approved changes.

## Consequences

The web system can modernize UX and deployment while retaining auditable functional parity. Exact claims are limited to behavior demonstrated against representative runtime data. Metadata-only work cannot prove report totals, effective permissions or data migration completeness, and production cutover remains blocked until those inputs and checks exist.
