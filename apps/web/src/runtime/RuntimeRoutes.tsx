// START_MODULE_CONTRACT (PURPOSE, SCOPE, DEPENDS, LINKS)
// PURPOSE: Render the M-066 runtime inside the M-008 shell: session gate, route guards, feature mounts and error surfaces.
// SCOPE: Controlled composition component only; adapters come from createRuntimeRoutes and business rules stay in features.
// DEPENDS: M-008 AppShell/model helpers, M-066 wiring/guards/surfaces and the M-050/M-051/M-052 public components.
// LINKS: docs/modules/M-066.xml; docs/verification/V-M-066.xml
// INVARIANTS: One deny-by-default resolver decides the mount; focus moves to the runtime region on route/state change;
//             tokens never render; auth expiry replaces the surface with a re-login panel; audit events stay payload-free.
// END_MODULE_CONTRACT

// START_MODULE_MAP
// RuntimeRoutes -> controlled shell-mounted runtime with session gate and deny-by-default routing
// session subscription -> host session changes re-create adapters with the current token
// auth-expired/unavailable callbacks -> M-065 transport failures become accessible runtime states
// route focus effect -> focus management on path and state change inside AppShell's main landmark
// END_MODULE_MAP

// START_CHANGE_SUMMARY
// - Add the RuntimeRoutes component that mounts features inside AppShell with the shell route catalogue and sign-out seam.
// - Add the session gate: no token/actor renders the demo login panel; 401 replaces content with an accessible re-login panel.
// - Add the server-unavailable retry surface and the deny-by-default neutral 403/404 states.
// - Add focus management and a live announcement on path/state changes; emit the route marker only on state changes.
// END_CHANGE_SUMMARY

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  APP_ROUTES,
  AppShell,
  findRoute,
  normalizePath,
  resolveLandingPath,
  type ActorDto,
} from "../shell/index";
import { resolveRuntimePath } from "./guards";
import {
  RUNTIME_AUDIT_MARKERS,
  type RuntimeAuditMarker,
  type RuntimeAuditOutcome,
  type RuntimeLoginFailureCode,
  type RuntimeRouteContext,
  type RuntimeSession,
  type RuntimeTokens,
} from "./model";
import {
  RuntimeAuthPanel,
  RuntimeDeniedPanel,
  RuntimeNotFoundPanel,
  RuntimeUnavailablePanel,
  RUNTIME_STYLES,
  type RuntimeAuthMode,
} from "./surfaces";
import { createRuntimeRoutes, type CreateRuntimeOptions } from "./wiring";

const ROUTE_MARKER = RUNTIME_AUDIT_MARKERS[0];

type RuntimeStatus = "idle" | "expired" | "unavailable";

function readTokens(session: RuntimeSession): RuntimeTokens | null {
  const token = session.getToken();
  if (token === null) return null;
  return { token, csrfToken: session.getCsrfToken() ?? "" };
}

export interface RuntimeRoutesProps extends CreateRuntimeOptions {
  readonly path: string;
  readonly onNavigate: (path: string) => void;
  /** Secret-free actor supplied by the host (or issued by the demo login). */
  readonly actor?: ActorDto | null | undefined;
  readonly employeeId?: string | null | undefined;
  readonly clientEmployeeId?: string | null | undefined;
  readonly employerIds?: readonly string[] | null | undefined;
  readonly queryClient?: QueryClient | undefined;
}

function routeAnnouncement(path: string, resolutionStatus: string): string {
  if (resolutionStatus === "forbidden") return "Доступ запрещён";
  if (resolutionStatus === "unknown") return "Страница не найдена";
  if (resolutionStatus === "unauthenticated") return "Требуется вход";
  if (resolutionStatus === "invalid-session") return "Сеанс недействителен";
  return findRoute(path, APP_ROUTES)?.title ?? "Раздел";
}

// START_CONTRACT: RuntimeRoutes
// INPUTS: Session seam, injected fetch/transport, current path, navigation callback and optional actor/crosswalk/query client.
// OUTPUTS: The M-008 shell with the authorized feature mount, or an explicit login/expired/unavailable/403/404 surface.
// ERRORS: No throw during render; configuration errors surface at createRuntimeRoutes construction.
// END_CONTRACT: RuntimeRoutes
export function RuntimeRoutes(props: RuntimeRoutesProps) {
  const {
    session,
    http,
    transport,
    baseUrl,
    loginPath,
    path,
    onNavigate,
  } = props;

  const [fallbackQueryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
      }),
  );
  const queryClient = props.queryClient ?? fallbackQueryClient;

  const [actor, setActor] = useState<ActorDto | null>(props.actor ?? null);
  const [tokens, setTokens] = useState<RuntimeTokens | null>(() => readTokens(session));
  const [status, setStatus] = useState<RuntimeStatus>("idle");
  const [attempt, setAttempt] = useState(0);
  const statusRef = useRef<RuntimeStatus>(status);
  statusRef.current = status;
  const auditRef = useRef(props.onAudit);
  auditRef.current = props.onAudit;
  const contentRef = useRef<HTMLDivElement>(null);

  const emit = useCallback(
    (outcome: RuntimeAuditOutcome, marker: RuntimeAuditMarker = ROUTE_MARKER) => {
      auditRef.current?.({ marker, outcome });
    },
    [],
  );

  useEffect(() => {
    if (props.actor !== undefined) setActor(props.actor ?? null);
  }, [props.actor]);

  useEffect(() => {
    const subscribe = session.subscribe;
    if (subscribe === undefined) return () => undefined;
    return subscribe(() => setTokens(readTokens(session)));
  }, [session]);

  const handleAuthExpired = useCallback(() => {
    if (statusRef.current === "expired") return;
    statusRef.current = "expired";
    session.clear();
    setTokens(null);
    setActor(null);
    setStatus("expired");
    emit("session-expired");
  }, [emit, session]);

  const handleUnavailable = useCallback(() => {
    if (statusRef.current !== "idle") return;
    statusRef.current = "unavailable";
    setStatus("unavailable");
    emit("server-unavailable");
  }, [emit]);

  const handleIssued = useCallback(
    (issued: { readonly tokens: RuntimeTokens; readonly actor: ActorDto }) => {
      session.setTokens(issued.tokens);
      setTokens(issued.tokens);
      setActor(issued.actor);
      statusRef.current = "idle";
      setStatus("idle");
      emit("login-issued");
    },
    [emit, session],
  );

  const handleLoginFailure = useCallback(
    (_code: RuntimeLoginFailureCode) => {
      emit("login-failed");
    },
    [emit],
  );

  const handleSignOut = useCallback(async () => {
    session.clear();
    setTokens(null);
    setActor(null);
    statusRef.current = "idle";
    setStatus("idle");
    emit("signed-out");
  }, [emit, session]);

  const handleRetry = useCallback(() => {
    statusRef.current = "idle";
    setStatus("idle");
    setAttempt((current) => current + 1);
  }, []);

  const token = tokens?.token ?? null;
  const csrfToken = tokens?.csrfToken ?? null;

  const wiring = useMemo(
    () =>
      createRuntimeRoutes({
        session,
        ...(http === undefined ? {} : { http }),
        ...(transport === undefined ? {} : { transport }),
        ...(baseUrl === undefined ? {} : { baseUrl }),
        ...(loginPath === undefined ? {} : { loginPath }),
        onAudit: (event) => auditRef.current?.(event),
        onAuthExpired: handleAuthExpired,
        onUnavailable: handleUnavailable,
      }),
    [
      baseUrl,
      csrfToken,
      handleAuthExpired,
      handleUnavailable,
      http,
      loginPath,
      session,
      token,
      transport,
    ],
  );

  const normalizedPath = normalizePath(path);
  const landingPath = resolveLandingPath(actor, APP_ROUTES);
  const effectivePath = normalizedPath === "/" ? (landingPath ?? "/") : normalizedPath;

  useEffect(() => {
    if (normalizedPath === "/" && landingPath !== undefined && landingPath !== path) {
      onNavigate(landingPath);
    }
  }, [landingPath, normalizedPath, onNavigate, path]);

  const resolution = useMemo(
    () => resolveRuntimePath(actor, effectivePath, wiring.routes),
    [actor, effectivePath, wiring],
  );

  useEffect(() => {
    if (resolution.status === "mounted") emit("mounted");
    else if (resolution.status === "forbidden") emit("denied");
    else if (resolution.status === "unknown") emit("not-found");
    else if (resolution.status === "unauthenticated") emit("unauthenticated");
    else emit("invalid-session");
  }, [effectivePath, emit, resolution.status]);

  // START_BLOCK_MOUNT_ROUTE
  // [WebRuntimeWiring][RuntimeRoutes][BLOCK_MOUNT_ROUTE] Mount exactly one state: login, expired, unavailable, 403, 404 or an authorized feature.
  let content: ReactNode;
  let stateKey: string;
  let announcement: string;
  const needsLogin = tokens === null || actor === null;

  if (status === "expired" || (needsLogin && status !== "unavailable")) {
    const mode: RuntimeAuthMode =
      status === "expired"
        ? "expired"
        : resolution.status === "invalid-session"
          ? "invalid"
          : "signin";
    content = (
      <RuntimeAuthPanel
        mode={mode}
        login={wiring.login}
        transportAvailable={http !== undefined}
        onIssued={handleIssued}
        onFailure={handleLoginFailure}
      />
    );
    stateKey = mode === "expired" ? "expired" : mode === "invalid" ? "invalid-session" : "login";
    announcement =
      mode === "expired" ? "Сеанс истёк" : mode === "invalid" ? "Сеанс недействителен" : "Требуется вход";
  } else if (status === "unavailable") {
    content = <RuntimeUnavailablePanel onRetry={handleRetry} />;
    stateKey = "unavailable";
    announcement = "Сервер недоступен";
  } else if (resolution.status === "mounted" && actor !== null) {
    const context: RuntimeRouteContext = {
      actor,
      adapters: wiring.adapters,
      ...(props.employeeId === undefined ? {} : { employeeId: props.employeeId }),
      ...(props.clientEmployeeId === undefined ? {} : { clientEmployeeId: props.clientEmployeeId }),
      ...(props.employerIds === undefined ? {} : { employerIds: props.employerIds }),
      queryClient,
      onNavigate,
    };
    content = (
      <QueryClientProvider client={queryClient}>
        <div
          key={attempt}
          className="sup-runtime__mount"
          data-runtime-route={resolution.route.id}
          data-runtime-feature={resolution.route.module}
        >
          {resolution.route.render(resolution.match, context)}
        </div>
      </QueryClientProvider>
    );
    stateKey = `route:${resolution.route.id}`;
    announcement = routeAnnouncement(effectivePath, resolution.status);
  } else if (resolution.status === "forbidden") {
    content = <RuntimeDeniedPanel />;
    stateKey = "forbidden";
    announcement = "Доступ запрещён";
  } else if (resolution.status === "unknown") {
    content = <RuntimeNotFoundPanel />;
    stateKey = "not-found";
    announcement = "Страница не найдена";
  } else if (resolution.status === "invalid-session") {
    content = (
      <RuntimeAuthPanel
        mode="invalid"
        login={wiring.login}
        transportAvailable={http !== undefined}
        onIssued={handleIssued}
        onFailure={handleLoginFailure}
      />
    );
    stateKey = "invalid-session";
    announcement = "Сеанс недействителен";
  } else {
    content = (
      <RuntimeAuthPanel
        mode="signin"
        login={wiring.login}
        transportAvailable={http !== undefined}
        onIssued={handleIssued}
        onFailure={handleLoginFailure}
      />
    );
    stateKey = "login";
    announcement = "Требуется вход";
  }

  // END_BLOCK_MOUNT_ROUTE

  useEffect(() => {
    contentRef.current?.focus({ preventScroll: true });
  }, [effectivePath, stateKey]);

  return (
    <AppShell
      actor={actor}
      currentPath={effectivePath}
      routes={APP_ROUTES}
      onNavigate={onNavigate}
      onSignOut={tokens === null ? undefined : handleSignOut}
    >
      <style>{RUNTIME_STYLES}</style>
      <div
        ref={contentRef}
        className="sup-runtime"
        data-runtime-content="true"
        data-runtime-state={stateKey}
        tabIndex={-1}
        aria-live="polite"
      >
        <p className="sup-runtime__announce" role="status">
          {announcement}
        </p>
        {content}
      </div>
    </AppShell>
  );
}
