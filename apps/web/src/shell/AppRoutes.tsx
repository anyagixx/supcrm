import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { AlertTriangle, ArrowLeft, LockKeyhole, ShieldCheck } from "lucide-react";
import { AppShell } from "./AppShell";
import { Badge, Button, Card } from "./design-system";
import {
  APP_ROUTES,
  PERSONA_ALIAS_LABELS,
  checkPermissionAccess,
  checkRouteAccess,
  findRoute,
  normalizePath,
  parseActorDto,
  resolveLandingPath,
  type ActorDto,
  type AppRoute,
  type AuthAdapter,
  type PermissionCheckResult,
  type RouteAccess,
  type RouteAudience,
  type ShellAuditEvent,
} from "./model";

const ROUTE_CHECK_MARKER = "[AppShell][PermissionGate][BLOCK_CHECK_ROUTE]" as const;
const RENDER_SHELL_MARKER = "[AppShell][AppRoutes][BLOCK_RENDER_SHELL]" as const;

function auditOutcome(access: PermissionCheckResult): ShellAuditEvent["outcome"] {
  if (access.allowed) return "allowed";
  return access.code === "APPSHELL_INVALID_INPUT" ? "invalid" : "denied";
}

function accessCode(access: PermissionCheckResult): "APPSHELL_INVALID_INPUT" | "APPSHELL_POLICY_VIOLATION" {
  return access.allowed ? "APPSHELL_POLICY_VIOLATION" : access.code;
}

export interface PermissionGateProps {
  readonly actor: ActorDto | null;
  readonly route?: AppRoute | undefined;
  readonly permission?: string | undefined;
  readonly audience?: RouteAudience | undefined;
  readonly children: ReactNode;
  readonly fallback?: ReactNode;
  readonly onAudit?: ((event: ShellAuditEvent) => void) | undefined;
}

// START_BLOCK_CHECK_ROUTE
// START_CONTRACT: PermissionGate
// [AppShell][PermissionGate][BLOCK_CHECK_ROUTE] Render children only after the explicit route/permission decision.
export function PermissionGate({
  actor,
  route,
  permission,
  audience,
  children,
  fallback,
  onAudit,
}: PermissionGateProps) {
  const access = route
    ? checkRouteAccess(actor, route)
    : checkPermissionAccess(actor, permission, audience);
  const outcome = auditOutcome(access);
  useEffect(() => {
    onAudit?.({ marker: ROUTE_CHECK_MARKER, outcome });
  }, [actor, audience, onAudit, outcome, permission, route]);

  if (access.allowed) return <>{children}</>;
  if (accessCode(access) === "APPSHELL_INVALID_INPUT") {
    return <>{fallback ?? <DeniedState access={access} invalidSession />}</>;
  }
  if (fallback !== undefined) return <>{fallback}</>;
  return <DeniedState access={access} />;
}
// END_CONTRACT: PermissionGate
// END_BLOCK_CHECK_ROUTE

interface DeniedStateProps {
  readonly access: PermissionCheckResult;
  readonly invalidSession?: boolean | undefined;
  readonly onReturn?: (() => void) | undefined;
}

function DeniedState({ access, invalidSession = false, onReturn }: DeniedStateProps) {
  const titleId = useId();
  const invalid = invalidSession || (!access.allowed && accessCode(access) === "APPSHELL_INVALID_INPUT");
  return (
    <section className={`sup-state ${invalidSession || invalid ? "sup-state--missing" : "sup-state--denied"}`} role="alert" aria-labelledby={titleId}>
      <Badge tone={invalidSession || invalid ? "warning" : "neutral"}>{invalidSession || invalid ? "Сессия" : "403"}</Badge>
      <h1 id={titleId} className="sup-title">{invalidSession || invalid ? "Сессия недействительна" : "Доступ запрещён"}</h1>
      <p className="sup-description">
        {invalidSession || invalid
          ? "Не удалось подтвердить данные сеанса. Обновите страницу или войдите повторно."
          : "У вас нет разрешения на просмотр этого раздела. Скрытые пункты навигации не отображаются."}
      </p>
      <code className="sup-state__code">{invalidSession || invalid ? "APPSHELL_INVALID_INPUT" : "APPSHELL_POLICY_VIOLATION"}</code>
      {onReturn ? (
        <Button variant="secondary" onClick={onReturn}>
          <ArrowLeft aria-hidden="true" size={18} />
          Вернуться в рабочее место
        </Button>
      ) : null}
    </section>
  );
}

function NotFoundState({ onReturn }: { readonly onReturn?: (() => void) | undefined }) {
  const titleId = useId();
  return (
    <section className="sup-state sup-state--missing" role="alert" aria-labelledby={titleId}>
      <Badge tone="warning">404</Badge>
      <h1 id={titleId} className="sup-title">Страница не найдена</h1>
      <p className="sup-description">Проверьте адрес или вернитесь в доступное рабочее место.</p>
      <code className="sup-state__code">APPSHELL_INVALID_INPUT</code>
      {onReturn ? (
        <Button variant="secondary" onClick={onReturn}>
          <ArrowLeft aria-hidden="true" size={18} />
          Вернуться в рабочее место
        </Button>
      ) : null}
    </section>
  );
}

function NoAccessState() {
  const titleId = useId();
  return (
    <section className="sup-state sup-state--denied" role="alert" aria-labelledby={titleId}>
      <Badge tone="neutral">403</Badge>
      <h1 id={titleId} className="sup-title">Нет доступных разделов</h1>
      <p className="sup-description">Сервер не предоставил этой учётной записи разрешений на разделы приложения. Обратитесь к администратору или войдите под другой учётной записью.</p>
      <code className="sup-state__code">APPSHELL_POLICY_VIOLATION</code>
    </section>
  );
}

function SignInState() {
  const titleId = useId();
  return (
    <section className="sup-state sup-state--missing" role="alert" aria-labelledby={titleId}>
      <Badge tone="warning">401</Badge>
      <h1 id={titleId} className="sup-title">Требуется вход</h1>
      <p className="sup-description">Войдите в систему, чтобы открыть разделы, доступные вашей учётной записи.</p>
      <code className="sup-state__code">APPSHELL_POLICY_VIOLATION</code>
    </section>
  );
}

interface AccessDetailsProps {
  readonly route: AppRoute;
}

function AccessDetails({ route }: AccessDetailsProps) {
  const [open, setOpen] = useState(false);
  const detailsId = useId();
  return (
    <div className="sup-card__footer">
      <Button
        variant="primary"
        ariaLabel="Показать сведения о доступе"
        ariaControls={detailsId}
        ariaExpanded={open}
        onClick={() => setOpen(!open)}
      >
        <ShieldCheck aria-hidden="true" size={18} />
        Сведения о доступе
      </Button>
      {open ? (
        <div id={detailsId} role="region" aria-label="Сведения о доступе" className="sup-card__text">
          <LockKeyhole aria-hidden="true" size={18} /> Доступ к разделу «{route.label}» подтверждён серверным разрешением <code>{route.permission}</code>. Данные и ресурсные области проверяет сервер.
        </div>
      ) : null}
    </div>
  );
}

interface RouteViewProps {
  readonly route: AppRoute;
}

function RouteView({ route }: RouteViewProps) {
  const titleId = useId();
  const roleLabel = route.persona ? PERSONA_ALIAS_LABELS[route.persona] : "Рабочий раздел";
  return (
    <div className="sup-page">
      <div className="sup-page__header">
        <p className="sup-eyebrow">{roleLabel}</p>
        <h1 id={titleId} className="sup-title">{route.title}</h1>
        <p className="sup-description">{route.description}</p>
        <div><Badge tone={route.badge ?? "neutral"}>{route.persona ? "Рабочее место" : "Раздел готовится"}</Badge></div>
      </div>

      <div className="sup-grid">
        <Card title="Область работы" accent footer={<AccessDetails route={route} />}>
          <ul className="sup-list">
            <li className="sup-list__item">Только разрешённые сервером разделы.</li>
            <li className="sup-list__item">Доменные экраны подключаются отдельными модулями.</li>
            <li className="sup-list__item">Данные не загружаются в этом каркасе.</li>
          </ul>
        </Card>
        <Card title="Безопасность и изоляция">
          <ul className="sup-list">
            <li className="sup-list__item"><ShieldCheck aria-hidden="true" size={16} /> Решения о доступе принимает сервер.</li>
            <li className="sup-list__item"><LockKeyhole aria-hidden="true" size={16} /> Токены не передаются в состояние интерфейса.</li>
            <li className="sup-list__item"><AlertTriangle aria-hidden="true" size={16} /> Запрещённые маршруты возвращают 403.</li>
          </ul>
        </Card>
      </div>
    </div>
  );
}

export interface AppRoutesProps {
  readonly actor: ActorDto | null;
  readonly path: string;
  readonly onNavigate: (path: string) => void;
  readonly routes?: readonly AppRoute[] | undefined;
  readonly authAdapter?: AuthAdapter | undefined;
  readonly notificationCount?: number | undefined;
  readonly onAudit?: ((event: ShellAuditEvent) => void) | undefined;
}

// START_CONTRACT: AppRoutes
/** Controlled route renderer with permission-aware persona landing resolution and one gate for navigation/content. */
export function AppRoutes({
  actor,
  path,
  onNavigate,
  routes = APP_ROUTES,
  authAdapter,
  notificationCount = 0,
  onAudit,
}: AppRoutesProps) {
  const normalizedPath = normalizePath(path);
  const parsedActor = actor ? parseActorDto(actor) : null;
  const invalidSession = Boolean(actor && parsedActor && !parsedActor.ok);
  const landingPath = resolveLandingPath(actor, routes);
  const effectivePath = normalizedPath === "/" && landingPath ? landingPath : normalizedPath;
  const requestedLanding = useRef<string | undefined>(undefined);
  const auditHandler = useRef(onAudit);
  auditHandler.current = onAudit;

  useEffect(() => {
    auditHandler.current?.({ marker: RENDER_SHELL_MARKER, outcome: "rendered" });
  }, [effectivePath]);

  useEffect(() => {
    if (normalizedPath === "/" && landingPath && requestedLanding.current !== landingPath) {
      requestedLanding.current = landingPath;
      onNavigate(landingPath);
    }
  }, [landingPath, normalizedPath, onNavigate]);

  const route = findRoute(effectivePath, routes);
  const returnToLanding = landingPath ? () => onNavigate(landingPath) : undefined;
  let content: ReactNode;
  if (invalidSession) {
    const invalidAccess: RouteAccess = { allowed: false, code: "APPSHELL_INVALID_INPUT", reason: "invalid-actor" };
    content = <DeniedState access={invalidAccess} invalidSession onReturn={returnToLanding} />;
  } else if (normalizedPath === "/" && !actor) {
    content = <SignInState />;
  } else if (normalizedPath === "/" && !landingPath) {
    content = <NoAccessState />;
  } else if (!route) {
    content = <NotFoundState onReturn={returnToLanding} />;
  } else {
    const access = checkRouteAccess(actor, route);
    content = (
      <PermissionGate
        actor={actor}
        route={route}
        onAudit={onAudit}
        fallback={<DeniedState access={access} onReturn={returnToLanding} />}
      >
        {actor ? <RouteView route={route} /> : null}
      </PermissionGate>
    );
  }

  return (
    <AppShell
      actor={actor}
      currentPath={effectivePath}
      routes={routes}
      onNavigate={onNavigate}
      onSignOut={authAdapter ? () => authAdapter.signOut() : undefined}
      notificationCount={notificationCount}
    >
      {/* START_BLOCK_RENDER_SHELL */}
      {/* [AppShell][AppRoutes][BLOCK_RENDER_SHELL] Render only the authorized route view inside the semantic shell. */}
      {content}
      {/* END_BLOCK_RENDER_SHELL */}
    </AppShell>
  );
}
// END_CONTRACT: AppRoutes
