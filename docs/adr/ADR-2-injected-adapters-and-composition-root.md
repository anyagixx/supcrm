# ADR-2 — Injected adapters and API-owned composition root

**Status:** accepted (v1.0.0)

## Context

M-001 intentionally exposes only secret-free runtime metadata through `AppContext`; it does not own a database pool, transaction, policy engine or request actor. M-002 requires a live PostgreSQL adapter, while M-003 and later services require replaceable repositories and providers. Hiding these dependencies in global state would make tests, shutdown and secret boundaries unreliable.

## Decision

M-007 owns the server composition root. At startup it reads `ServerRuntimeConfig`, constructs the PostgreSQL adapter and infrastructure services, injects a `PgClient` into M-002, and injects identity/configuration services into API controllers. Per-request code passes a narrow `FoundationContext` and reuses the transaction-bound `UnitOfWork`; live clients, transactions, credentials and request actors never enter `AppContext`. Background workers use an explicit worker composition root with the same injected adapter and own their shutdown lifecycle.

## Consequences

Database and provider adapters remain testable with fakes, secrets stay outside public context, and transaction ownership is explicit. The API entry point becomes the lifecycle owner for pool shutdown and worker startup, so deployment and integration tests must verify graceful shutdown and no duplicate job execution.
