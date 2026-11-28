// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Provide the browser entry for the demo stand: mount the M-008 shell with the M-066 runtime against the
//          same-origin M-065 API (/api/v1) and surface the documented demo access hints.
// SCOPE: Browser bootstrap only — history/path plumbing, session seam, fetch injection and a secret-free demo hint
//        panel that reads GET /api/v1/stand/demo. No business rule, token storage beyond the opt-in per-tab session
//        copy and no credential embedded in the bundle.
// DEPENDS: M-066 runtime public API (@sup/web runtime entry), React 19 and the M-067 stand demo endpoint.
// LINKS: docs/modules/M-067.xml; apps/web/index.html; deploy/README.md.
// INVARIANTS: Same-origin requests only (/api/v1); the demo password is never bundled or rendered; only opaque session
//             tokens are stored (sessionStorage, per tab); unknown paths stay deny-by-default inside the runtime.
// END_MODULE_CONTRACT

// START_MODULE_MAP
// StandDemoAccount/StandDemoDirectory -> secret-free demo access metadata from /api/v1/stand/demo
// readLocationPath -> pathname-based routing without a hash router
// navigate -> pushState + popstate integration for the shell
// DemoAccessHints -> collapsible logins/tenant hint panel (no password)
// StandApp -> RuntimeRoutes with the session seam and injected fetch
// END_MODULE_MAP

// START_CHANGE_SUMMARY
// 2026-11-29 | M-067 stand web entry.
// - Mount the real M-008 shell + M-066 runtime instead of a placeholder: RuntimeRoutes handles login, guards, retry and
//   the feature mounts; this file only supplies the session seam, the same-origin transport and navigation.
// - Opt into the per-tab sessionStorage token copy so a reload keeps the demo signed in; localStorage is never used.
// - Fetch /api/v1/stand/demo once for the tenant id and role logins and show a collapsible hint panel. The password is
//   documented in deploy/README.md and is never embedded in the bundle or rendered.
// END_CHANGE_SUMMARY

import { StrictMode, useCallback, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { RuntimeRoutes, createRuntimeSession } from "./runtime/index";
import "./stand.css";

interface StandDemoAccount {
  readonly role: string;
  readonly login: string;
  readonly kind: "internal" | "client";
  readonly employerId: string;
}

interface StandDemoDirectory {
  readonly tenantId: string;
  readonly seedKey: string;
  readonly passwordSource: string;
  readonly accounts: readonly StandDemoAccount[];
}

function readLocationPath(): string {
  const path = globalThis.location?.pathname ?? "/";
  return path.length === 0 ? "/" : path;
}

function isDemoDirectory(value: unknown): value is StandDemoDirectory {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record["tenantId"] === "string" &&
    Array.isArray(record["accounts"]) &&
    record["accounts"].every(
      (account) =>
        typeof account === "object" &&
        account !== null &&
        typeof (account as Record<string, unknown>)["login"] === "string" &&
        typeof (account as Record<string, unknown>)["employerId"] === "string",
    )
  );
}

function DemoAccessHints({ directory }: { readonly directory: StandDemoDirectory | null }) {
  if (directory === null) return null;
  return (
    <details className="sup-stand-hints" data-stand-hints="true">
      <summary>Демо-доступы</summary>
      <p>
        Организация (employerId): <code>{directory.tenantId}</code>
      </p>
      <ul>
        {directory.accounts.map((account) => (
          <li key={account.login}>
            <strong>{account.role}</strong> · {account.login} ·{" "}
            {account.kind === "client" ? "клиент" : "сотрудник"}
            {account.employerId === directory.tenantId ? null : (
              <>
                {" "}
                · организация клиента: <code>{account.employerId}</code>
              </>
            )}
          </li>
        ))}
      </ul>
      <p>
        Пароль задаётся переменной <code>SUP_DEMO_PASSWORD</code> и указан в{" "}
        <code>deploy/README.md</code>.
      </p>
      <p>Набор данных: {directory.seedKey}</p>
    </details>
  );
}

function StandApp() {
  const [session] = useState(() => createRuntimeSession({ storage: "session" }));
  const [path, setPath] = useState(readLocationPath);
  const [directory, setDirectory] = useState<StandDemoDirectory | null>(null);

  const navigate = useCallback((next: string) => {
    const target = next.startsWith("/") ? next : `/${next}`;
    if (globalThis.location?.pathname !== target) {
      globalThis.history?.pushState(null, "", target);
    }
    setPath(target);
  }, []);

  useEffect(() => {
    const onPopState = (): void => setPath(readLocationPath());
    globalThis.addEventListener?.("popstate", onPopState);
    return () => globalThis.removeEventListener?.("popstate", onPopState);
  }, []);

  useEffect(() => {
    let cancelled = false;
    const load = async (): Promise<void> => {
      try {
        const response = await fetch("/api/v1/stand/demo", {
          headers: { accept: "application/json" },
        });
        if (!response.ok) return;
        const payload: unknown = await response.json();
        if (!cancelled && isDemoDirectory(payload)) setDirectory(payload);
      } catch {
        // The hint panel is optional; the login panel already reports API unavailability.
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <>
      <DemoAccessHints directory={directory} />
      <RuntimeRoutes
        session={session}
        http={(input, init) => fetch(input, init)}
        path={path}
        onNavigate={navigate}
        onAudit={(event) => {
          // Payload-free marker only; the password and tokens never reach this callback.
          console.info(`${event.marker} ${event.outcome}`);
        }}
      />
    </>
  );
}

const container = document.getElementById("root");
if (container === null) {
  throw new Error("The stand root element is missing.");
}
createRoot(container).render(
  <StrictMode>
    <StandApp />
  </StrictMode>,
);
