# SUP

SUP is a Bun + TypeScript modular monolith. This workspace currently implements
`M-001 RuntimeTooling`; application and domain modules are added under `apps/*`
and `packages/*` as their contracts are approved.

## Prerequisites

- Bun `1.4.5` (the version used by CI and `packageManager`).
- PostgreSQL connection details supplied through environment variables.
- MyGRACE CLI `3.8.0` is installed as a locked workspace development dependency
  from upstream
  [commit](https://github.com/anyagixx/MyGrace_DS4pro/commit/5aadbf4b60dfd747f64d6821f55d4c29f3c4e46e)
  `5aadbf4b60dfd747f64d6821f55d4c29f3c4e46e`.

## Local setup

1. Install exactly the locked dependencies, including the pinned MyGRACE CLI:

   ```sh
   bun install --frozen-lockfile
   ```

2. Create a local environment file and replace all placeholders:

   ```sh
   cp .env.example .env
   ```

3. Set the required values:

   | Variable | Requirement |
   | --- | --- |
   | `NODE_ENV` | `development`, `test`, `staging`, or `production` |
   | `LOG_LEVEL` | `debug`, `info`, `warn`, or `error` |
   | `BUSINESS_TIME_ZONE` | A valid IANA time zone, for example `Europe/Moscow` |
   | `DATABASE_URL` | A PostgreSQL URL with host, database, username, and password |

   `SESSION_SECRET_REF`, `ENCRYPTION_KEY_REF`, and
   `OBJECT_STORAGE_SECRET_ACCESS_KEY_REF` are optional secret-manager references.
   They are never raw secret values. Empty, placeholder, or whitespace-containing
   references fail validation.

Production requires a non-local database host, non-placeholder credentials, and
TLS through `sslmode=require`, `verify-ca`, or `verify-full` (or `ssl=true`).
Production also rejects `LOG_LEVEL=debug`. No required value has an implicit
fallback.

## Runtime configuration boundary

`loadRuntimeConfig` returns a server-only `ServerRuntimeConfig`. Never import or
serialize that object into browser code, and never log it.

Use `createPublicRuntimeConfig` when a non-server consumer needs configuration.
It accepts only `environment`, `logLevel`, and `businessTimeZone`; extra fields
such as `DATABASE_URL`, passwords, tokens, and secret references are rejected by
both TypeScript and runtime validation.

```ts
import {
  createAppContext,
  createPublicRuntimeConfig,
  loadRuntimeConfig,
} from "@sup/runtime";

const serverConfig = loadRuntimeConfig();
const publicConfig = createPublicRuntimeConfig({
  environment: serverConfig.publicConfig.environment,
  logLevel: serverConfig.publicConfig.logLevel,
  businessTimeZone: serverConfig.publicConfig.businessTimeZone,
});
const context = createAppContext(serverConfig);
```

`createAppContext` exposes only public configuration, environment, runtime
versions, timezone, `startedAt`, and correlation support. Configuration failures
are typed `RuntimeConfigError` instances with a field name and corrective action;
messages do not include environment values.

## Commands

```sh
bun run typecheck
bun test
bun run mygrace:lint
bun run mygrace:verify
```

`bun run mygrace:verify` is the documented local M-001 verification command and
runs its canonical Bun tests plus strict typecheck. MyGRACE commands are
trust-gated. If verification is refused or the trust record is stale, stop and
ask the controller to review and re-record trust; do not bypass the gate.

CI installs with `--frozen-lockfile`, runs the TypeScript check, runs all
implemented workspace tests, and runs strict MyGRACE lint. Tests use reserved
dummy values, not credentials.

## Public repository and the 1C dump

This repository is published without `sup_conf_xml/`, the exported 1C
configuration. That dump is proprietary metadata and stays local; it is listed in
`.gitignore` and must never be pushed.

The parity work is still fully reproducible for anyone holding the dump:

- with `sup_conf_xml/` present, `bun run test` runs the strict parity checks
  (621/621 metadata coverage, 21 golden scenarios, report fixtures);
- without it, those dump-dependent checks are skipped with an explicit message
  (`sup_conf_xml dump unavailable — ...`) instead of failing, and the remaining
  suite still runs.

To verify parity locally, place the dump at `sup_conf_xml/` in the workspace root
and run:

```sh
bun run test
mygrace ci --path .
```

## Demo stand

The current demo environment is reachable at http://2.29.123.24. It runs the
Docker Compose stack from `deploy/` (PostgreSQL 16, migrations, deterministic
seed, API, web, Caddy). Demo accounts and the reset procedure are documented in
[deploy/README.md](deploy/README.md); the stand smoke test is
`BASE_URL=http://2.29.123.24 SUP_DEMO_PASSWORD=<demo password> ./deploy/smoke.sh`.
