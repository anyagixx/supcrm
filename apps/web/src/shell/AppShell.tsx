import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { LogOut, Menu, X } from "lucide-react";
import { Button, NotificationCenter } from "./design-system";
import { getPermittedNavigation, resolveActorPersona, type ActorDto, type AppRoute } from "./model";
import { SHELL_STYLES } from "./styles";

const NARROW_VIEWPORT_QUERY = "(max-width: 760px)";

function subscribeToViewport(onStoreChange: () => void): () => void {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return () => undefined;
  const mediaQuery = window.matchMedia(NARROW_VIEWPORT_QUERY);
  mediaQuery.addEventListener("change", onStoreChange);
  return () => mediaQuery.removeEventListener("change", onStoreChange);
}

function getNarrowViewportSnapshot(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
  return window.matchMedia(NARROW_VIEWPORT_QUERY).matches;
}

function getNarrowViewportServerSnapshot(): boolean {
  return false;
}

export interface AppShellProps {
  readonly actor: ActorDto | null;
  readonly currentPath: string;
  readonly children: ReactNode;
  readonly routes?: readonly AppRoute[] | undefined;
  readonly onNavigate: (path: string) => void;
  readonly onSignOut?: (() => Promise<void>) | undefined;
  readonly notificationCount?: number | undefined;
  readonly brand?: string | undefined;
}

// START_CONTRACT: AppShell
/** Semantic responsive frame. Navigation is filtered from explicit effective permissions before rendering. */
export function AppShell({
  actor,
  currentPath,
  children,
  routes,
  onNavigate,
  onSignOut,
  notificationCount = 0,
  brand = "SUP",
}: AppShellProps) {
  const navigation = getPermittedNavigation(actor, routes);
  const persona = resolveActorPersona(actor);
  const narrowViewport = useSyncExternalStore(
    subscribeToViewport,
    getNarrowViewportSnapshot,
    getNarrowViewportServerSnapshot,
  );
  const [mobileNavigationOpen, setMobileNavigationOpen] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [signOutError, setSignOutError] = useState(false);
  const navigationId = useId();
  const navigationButtonRef = useRef<HTMLButtonElement>(null);
  const restoreNavigationFocusRef = useRef(false);
  const mainRef = useRef<HTMLElement>(null);

  useEffect(() => {
    if (!narrowViewport) setMobileNavigationOpen(false);
  }, [narrowViewport]);

  useEffect(() => {
    if (!mobileNavigationOpen && restoreNavigationFocusRef.current) {
      restoreNavigationFocusRef.current = false;
      navigationButtonRef.current?.focus();
    }
  }, [mobileNavigationOpen]);

  const closeMobileNavigation = useCallback((restoreFocus = false) => {
    if (restoreFocus) restoreNavigationFocusRef.current = true;
    setMobileNavigationOpen(false);
  }, []);

  const navigate = useCallback((path: string) => {
    onNavigate(path);
    if (narrowViewport) closeMobileNavigation();
    mainRef.current?.focus({ preventScroll: true });
  }, [closeMobileNavigation, narrowViewport, onNavigate]);

  async function signOut() {
    if (!onSignOut || signingOut) return;
    setSigningOut(true);
    setSignOutError(false);
    try {
      await onSignOut();
    } catch {
      setSignOutError(true);
    } finally {
      setSigningOut(false);
    }
  }

  return (
    <div className="sup-shell" lang="ru">
      <style>{SHELL_STYLES}</style>
      <a className="sup-skip-link" href="#sup-main-content">Перейти к содержимому</a>
      <header className="sup-header">
        <div className="sup-header__inner">
          <a className="sup-brand" href="/" aria-label={`${brand} — на главную`} onClick={(event) => {
            event.preventDefault();
            navigate("/");
          }}>
            <span className="sup-brand__mark" aria-hidden="true">SUP</span>
            <span className="sup-brand__text">{brand}</span>
          </a>
          <Button
            ref={navigationButtonRef}
            variant="secondary"
            className="sup-mobile-toggle"
            style={{ display: narrowViewport ? "inline-flex" : "none" }}
            ariaLabel={mobileNavigationOpen ? "Закрыть навигацию" : "Открыть навигацию"}
            ariaControls={navigationId}
            ariaExpanded={mobileNavigationOpen}
            disabled={false}
            onClick={() => {
              if (mobileNavigationOpen) closeMobileNavigation(true);
              else setMobileNavigationOpen(true);
            }}
          >
            {mobileNavigationOpen ? <X aria-hidden="true" size={20} /> : <Menu aria-hidden="true" size={20} />}
            {mobileNavigationOpen ? "Закрыть" : "Меню"}
          </Button>
          <div className="sup-header__actions">
            <span className="sup-actor">
              {actor
                ? persona
                  ? `${persona.label} · ${actor.kind === "client" ? "Клиентское пространство" : "Пространство сотрудника"}`
                  : actor.kind === "client"
                    ? "Клиентское пространство"
                    : "Пространство сотрудника"
                : "Пространство сотрудника"}
            </span>
            <NotificationCenter count={notificationCount} />
            {onSignOut ? (
              <Button variant="ghost" onClick={signOut} disabled={signingOut} ariaLabel={signingOut ? "Завершение сеанса" : "Выйти"}>
                <LogOut aria-hidden="true" size={18} />
                <span>{signingOut ? "Выход…" : "Выйти"}</span>
              </Button>
            ) : null}
          </div>
        </div>
      </header>

      <div className="sup-layout">
        <aside className="sup-sidebar">
          {/* START_BLOCK_RESPONSIVE_NAVIGATION */}
          <nav
            id={navigationId}
            className="sup-nav"
            aria-label="Основная навигация"
            hidden={narrowViewport && !mobileNavigationOpen}
            onKeyDown={(event) => {
              if (event.key === "Escape" && mobileNavigationOpen) {
                event.preventDefault();
                closeMobileNavigation(true);
              }
            }}
          >
            <p className="sup-nav__title">Разделы</p>
            {navigation.length > 0 ? (
              <ul className="sup-nav__list">
                {navigation.map((route) => (
                  <li key={route.id}>
                    <a
                      className="sup-nav__link"
                      href={route.path}
                      aria-current={currentPath === route.path ? "page" : undefined}
                      onClick={(event) => {
                        event.preventDefault();
                        navigate(route.path);
                      }}
                    >
                      {route.label}
                    </a>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="sup-nav__empty">Нет доступных разделов.</p>
            )}
          </nav>
          {/* END_BLOCK_RESPONSIVE_NAVIGATION */}
        </aside>

        <main ref={mainRef} id="sup-main-content" className="sup-main" tabIndex={-1}>
          {children}
          {signOutError ? <p className="sup-session-status" role="alert">Не удалось завершить сеанс. Попробуйте ещё раз.</p> : null}
          {signingOut ? <p className="sup-session-status" role="status">Завершаем сеанс…</p> : null}
        </main>
      </div>

      <footer className="sup-footer">
        <div className="sup-footer__inner">
          <span>SUP · Интерфейс M-008</span>
          <span>Доступ определяется серверными разрешениями</span>
        </div>
      </footer>
    </div>
  );
}
// END_CONTRACT: AppShell
