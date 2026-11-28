// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Operator entry point that resets the stand schema on request, applies M-060 migrations, seeds and verifies.
// SCOPE: CLI argument parsing, DATABASE_URL/pg resolution, migration pass, runSeed/verifySeed invocation, one-time demo
//        credential table and verification summary. No business logic and no credential persistence.
// DEPENDS: seed/index public API, M-002 MigrationRunner, M-060 listMigrations, the `pg` driver already used by @sup/data.
// LINKS: docs/modules/M-064.xml; docs/verification/V-M-064.xml; M-067 stand deployment.
// END_MODULE_CONTRACT

// START_MODULE_MAP
// main -> parse flags, connect, migrate, seed, verify and exit non-zero on verification failure
// parseArguments -> profile/seed/verify-only/reset/json/help
// loadPg -> resolve the `pg` driver from the @sup/data package without adding a dependency here
// printCredentialTable -> prints the demo logins and one-time password to stdout only (never to a log file)
// printVerification -> prints check names and pass/fail plus counts, never rows or amounts
// END_MODULE_MAP

import { createRequire } from "node:module";
import { MigrationRunner } from "../../../data/src/foundation/index";
import { createPoolBackedClient } from "../../../data/src/postgres/testing/index";
import { createSeedPlan, runSeed, SEED_LOG_MARKERS, verifySeed } from "./index";
import type { SeedProfileName, SeedVerificationReport } from "./contract";
import { isSeedProfileName } from "./contract";
import { listMigrations } from "../../../data/src/schema/index";

interface CliOptions {
  readonly profile: SeedProfileName;
  readonly seedKey: string;
  readonly verifyOnly: boolean;
  readonly reset: boolean;
  readonly json: boolean;
  readonly help: boolean;
}

interface PgPoolLike {
  readonly query: (sql: string, params?: readonly unknown[]) => Promise<unknown>;
  readonly end: () => Promise<void>;
}

interface PgModuleLike {
  readonly Pool: new (config: { connectionString: string; max?: number }) => PgPoolLike;
}

const USAGE = [
  "Usage: bun run packages/testing/src/seed/cli.ts [options]",
  "",
  "Options:",
  "  --profile large   Volume profile (only the approved LARGE profile is supported).",
  "  --seed <key>      Deterministic seed key (default sup-stand-v1).",
  "  --verify-only     Skip seeding and only verify the existing dataset.",
  "  --reset           Drop and recreate the public schema of DATABASE_URL before migrating.",
  "  --json            Print the machine-readable report instead of the text summary.",
  "  --help            Show this help.",
  "",
  "Environment: DATABASE_URL (PostgreSQL 16). The demo password is printed once and never stored.",
].join("\n");

const DEFAULT_CLI_SEED = "sup-stand-v1";

function parseArguments(argv: readonly string[]): CliOptions {
  let profile: SeedProfileName = "large";
  let seedKey = DEFAULT_CLI_SEED;
  let verifyOnly = false;
  let reset = false;
  let json = false;
  let help = false;
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    switch (argument) {
      case "--profile": {
        const value = argv[index + 1] ?? "";
        if (!isSeedProfileName(value)) {
          throw new Error(`Unknown profile: ${value}`);
        }
        profile = value;
        index += 1;
        break;
      }
      case "--seed": {
        seedKey = argv[index + 1] ?? "";
        index += 1;
        break;
      }
      case "--verify-only":
        verifyOnly = true;
        break;
      case "--reset":
        reset = true;
        break;
      case "--json":
        json = true;
        break;
      case "--help":
        help = true;
        break;
      default:
        throw new Error(`Unknown argument: ${String(argument)}`);
    }
  }
  return { profile, seedKey, verifyOnly, reset, json, help };
}

function loadPg(): PgModuleLike {
  const requireFromData = createRequire(new URL("../../../data/package.json", import.meta.url));
  return requireFromData("pg") as PgModuleLike;
}

function printCredentialTable(plan: ReturnType<typeof createSeedPlan>): void {
  console.log("");
  console.log("One-time demo credentials (synthetic accounts; rotate before any real use)");
  console.log(`  password: ${plan.credentials.demoPassword}`);
  console.log("  login              kind      role                  employee");
  for (const account of plan.credentials.accounts) {
    const login = account.login.padEnd(18, " ");
    const kind = account.kind.padEnd(9, " ");
    const role = account.role.padEnd(21, " ");
    console.log(`  ${login} ${kind} ${role} ${account.employeeNumber ?? "—"}`);
  }
  console.log("");
}

function printVerification(report: SeedVerificationReport): void {
  const verdict = report.ok ? "PASS" : "FAIL";
  console.log(`Verification: ${verdict} (checks=${String(report.totals["checks"] ?? 0)} failures=${String(report.totals["failures"] ?? 0)})`);
  for (const failure of report.failures.slice(0, 20)) {
    console.log(`  FAIL ${failure.name}: expected ${failure.expected} actual ${failure.actual}${failure.detail === null ? "" : ` (${failure.detail})`}`);
  }
  if (report.failures.length > 20) {
    console.log(`  ... ${String(report.failures.length - 20)} more failures`);
  }
}

// START_CONTRACT: main
// INPUTS: process.argv flags and DATABASE_URL.
// OUTPUTS: seeded dataset plus a credential table and verification summary; exit code 1 on failure.
// ERRORS: DEMOSEED_MISSING_DATABASE_URL when the URL is absent; migration/seed/verification failures exit non-zero.
// END_CONTRACT: main
async function main(): Promise<number> {
  let options: CliOptions;
  try {
    options = parseArguments(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : "Invalid arguments.");
    console.error(USAGE);
    return 2;
  }
  if (options.help) {
    console.log(USAGE);
    return 0;
  }
  const databaseUrl = process.env["DATABASE_URL"];
  if (typeof databaseUrl !== "string" || databaseUrl.trim().length === 0) {
    console.error(`${SEED_LOG_MARKERS.runner} DEMOSEED_MISSING_DATABASE_URL DATABASE_URL is not set.`);
    return 1;
  }

  const plan = createSeedPlan(options.profile, options.seedKey);
  const { Pool } = loadPg();
  const pool = new Pool({ connectionString: databaseUrl.trim(), max: 4 });
  const client = createPoolBackedClient(pool as unknown as Parameters<typeof createPoolBackedClient>[0]);

  try {
    if (options.reset) {
      const connection = await client.connect();
      await connection.query("DROP SCHEMA IF EXISTS public CASCADE");
      await connection.query("CREATE SCHEMA public");
      await connection.close();
      console.log("Schema reset: public");
    }
    const runner = new MigrationRunner({ client, migrations: listMigrations() });
    const results = await runner.run();
    console.log(`Migrations: ${String(results.length)} applied or already present`);

    if (!options.verifyOnly) {
      const report = await runSeed({ executor: client, plan });
      console.log(
        `Seed: tables=${String(Object.keys(report.tables).length)} rows=${String(report.totals.planned)} inserted=${String(report.totals.inserted)} updated=${String(report.totals.updated)} skipped=${String(report.totals.skipped)}`,
      );
    }

    const verification = await verifySeed({ executor: client, plan });
    if (options.json) {
      console.log(
        JSON.stringify(
          {
            seedKey: plan.seedKey,
            profile: plan.profile.name,
            planHash: plan.hash,
            generatedAt: plan.generatedAt,
            tenantId: plan.mainTenant.tenantId,
            verification: { ok: verification.ok, totals: verification.totals, failures: verification.failures },
          },
          null,
          2,
        ),
      );
    } else {
      printCredentialTable(plan);
      printVerification(verification);
    }
    return verification.ok ? 0 : 1;
  } catch (error) {
    console.error(
      `${SEED_LOG_MARKERS.runner} failed: ${error instanceof Error ? `${error.name}: ${error.message}` : "unknown error"}`,
    );
    return 1;
  } finally {
    await pool.end();
  }
}

if (import.meta.main) {
  const code = await main();
  process.exit(code);
}

export { main, parseArguments };
