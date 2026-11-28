// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Provide the M-066 session seam implementations: an in-memory default and an opt-in per-tab sessionStorage copy.
// SCOPE: Opaque token + CSRF storage only; no actor, credential, cookie or localStorage access.
// DEPENDS: M-066 model types and the bounded token guard.
// LINKS: docs/modules/M-066.xml; docs/verification/V-M-066.xml
// INVARIANTS: Only opaque session tokens are persisted; the password is never stored; localStorage is never used;
//             malformed stored values are discarded instead of trusted.
// END_MODULE_CONTRACT

// START_MODULE_MAP
// createRuntimeSession -> memory (default) or sessionStorage-backed RuntimeSessionStore
// RuntimeSessionStore -> RuntimeSession plus subscribe/getSnapshot for React integration
// Token backend -> validated read/write/clear of {token, csrfToken} only
// END_MODULE_MAP

// START_CHANGE_SUMMARY
// - Add the default in-memory session store: no persistence at all, the safest choice for a demo stand.
// - Add an opt-in sessionStorage store scoped to one tab and cleared when the tab closes; localStorage is deliberately
//   rejected because it would keep bearer tokens after the browser session ends.
// - Validate every stored/read token and discard malformed values.
// END_CHANGE_SUMMARY

import { isRuntimeToken } from "./guards";
import type {
  RuntimeSession,
  RuntimeSessionSnapshot,
  RuntimeTokens,
} from "./model";

export type RuntimeSessionStorage = "memory" | "session";

export interface CreateRuntimeSessionOptions {
  /**
   * "memory" (default) keeps tokens in this JS module only. "session" mirrors them into sessionStorage so a
   * same-tab reload keeps the demo stand signed in; the value dies with the tab. localStorage is never used.
   */
  readonly storage?: RuntimeSessionStorage | undefined;
  readonly storageKey?: string | undefined;
}

export interface RuntimeSessionStore extends RuntimeSession {
  readonly subscribe: (listener: () => void) => () => void;
  readonly getSnapshot: () => RuntimeSessionSnapshot;
}

interface TokenBackend {
  read(): RuntimeTokens | null;
  write(tokens: RuntimeTokens): void;
  clear(): void;
}

function toTokens(value: unknown): RuntimeTokens | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (!isRuntimeToken(record.token) || !isRuntimeToken(record.csrfToken)) return null;
  return { token: record.token, csrfToken: record.csrfToken };
}

function createMemoryBackend(): TokenBackend {
  let current: RuntimeTokens | null = null;
  return {
    read: () => current,
    write: (tokens) => {
      current = tokens;
    },
    clear: () => {
      current = null;
    },
  };
}

function getSessionStorage(): Storage | null {
  try {
    const storage = globalThis.sessionStorage as Storage | undefined;
    if (storage === undefined || typeof storage.getItem !== "function") return null;
    return storage;
  } catch {
    return null;
  }
}

function createSessionStorageBackend(storageKey: string): TokenBackend {
  const storage = getSessionStorage();
  if (storage === null) return createMemoryBackend();
  return {
    read: () => {
      try {
        const raw = storage.getItem(storageKey);
        if (raw === null) return null;
        return toTokens(JSON.parse(raw) as unknown);
      } catch {
        return null;
      }
    },
    write: (tokens) => {
      try {
        storage.setItem(storageKey, JSON.stringify({ token: tokens.token, csrfToken: tokens.csrfToken }));
      } catch {
        // Storage may be full or blocked; the in-memory snapshot remains authoritative.
      }
    },
    clear: () => {
      try {
        storage.removeItem(storageKey);
      } catch {
        // Ignore a blocked removal; the in-memory snapshot is cleared regardless.
      }
    },
  };
}

// START_CONTRACT: createRuntimeSession
// INPUTS: Optional storage mode ("memory" default, "session" opt-in) and storage key.
// OUTPUTS: A session store whose snapshot is cached and whose listeners fire only on a real token change.
// ERRORS: Never throws; unavailable storage falls back to memory.
// END_CONTRACT: createRuntimeSession
export function createRuntimeSession(
  options: CreateRuntimeSessionOptions = {},
): RuntimeSessionStore {
  const storageKey = options.storageKey ?? "sup.runtime.session.v1";
  const backend =
    options.storage === "session" ? createSessionStorageBackend(storageKey) : createMemoryBackend();
  const listeners = new Set<() => void>();
  let snapshot: RuntimeSessionSnapshot = emptySnapshot(backend.read());

  function refresh(next: RuntimeTokens | null): void {
    const candidate: RuntimeSessionSnapshot = {
      token: next?.token ?? null,
      csrfToken: next?.csrfToken ?? null,
    };
    if (candidate.token === snapshot.token && candidate.csrfToken === snapshot.csrfToken) return;
    snapshot = candidate;
    for (const listener of listeners) listener();
  }

  return {
    getToken: () => snapshot.token,
    getCsrfToken: () => snapshot.csrfToken,
    getSnapshot: () => snapshot,
    setTokens: (tokens) => {
      const validated = toTokens(tokens);
      if (validated === null) return;
      backend.write(validated);
      refresh(validated);
    },
    clear: () => {
      backend.clear();
      refresh(null);
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

function emptySnapshot(tokens: RuntimeTokens | null): RuntimeSessionSnapshot {
  return { token: tokens?.token ?? null, csrfToken: tokens?.csrfToken ?? null };
}
