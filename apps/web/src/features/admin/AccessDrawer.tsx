// START_CONTRACT: AccessDrawer
/**
 * Keyboard-navigable drawer that explains one user's effective access. The report is loaded
 * through the injected API, rendered as a derivation chain (role grants, group grants, row
 * scope) and never contains credential, token or hash values.
 */
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Badge, Button } from "@sup/web/shell";
import { presentAdminError, type AdminAccessRequest, type AdminApi } from "./api";
import {
  ADMIN_PERMISSION,
  ADMIN_QUERY_ROOT,
  ADMIN_SUBJECT_KIND_LABELS,
  ADMIN_SUBJECT_OPTIONS,
  buildAccessDerivation,
  buildAccessRequest,
  describeRowScope,
  describeSources,
  formatAdminDateTime,
  type AdminSubjectOption,
} from "./model";

export interface AccessDrawerProps {
  readonly user: { readonly id: string; readonly login: string; readonly displayName: string };
  readonly api: AdminApi;
  readonly onClose: () => void;
}

export function AccessDrawer({ user, api, onClose }: AccessDrawerProps) {
  const titleId = useId();
  const descriptionId = useId();
  const subjectKindId = useId();
  const subjectIdId = useId();
  const subjectErrorId = useId();
  const drawerRef = useRef<HTMLDivElement>(null);
  const [subjectKind, setSubjectKind] = useState<AdminSubjectOption>("none");
  const [subjectId, setSubjectId] = useState("");
  const [request, setRequest] = useState<AdminAccessRequest>({ userId: user.id });
  const [subjectError, setSubjectError] = useState<string | null>(null);

  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const node = drawerRef.current;
    const heading = node?.querySelector<HTMLElement>("h2");
    heading?.focus();

    function onKeyDown(event: KeyboardEvent): void {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onClose();
        return;
      }
      if (event.key !== "Tab" || node === null) return;
      const focusables = Array.from(
        node.querySelectorAll<HTMLElement>(
          'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])',
        ),
      );
      if (focusables.length === 0) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (first === undefined || last === undefined) return;
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }

    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      previous?.focus();
    };
  }, [onClose]);

  const accessQuery = useQuery({
    queryKey: [
      ...ADMIN_QUERY_ROOT,
      "access",
      request.userId,
      request.subjectKind ?? "none",
      request.subjectId ?? "",
    ],
    queryFn: () => api.explainAccess(request),
    retry: false,
    staleTime: 0,
    refetchOnWindowFocus: false,
  });

  const derivation = useMemo(
    () => (accessQuery.data === undefined ? [] : buildAccessDerivation(accessQuery.data)),
    [accessQuery.data],
  );

  const announce =
    accessQuery.isPending
      ? "Строим объяснение доступа."
      : accessQuery.isError
        ? "Не удалось построить объяснение доступа."
        : accessQuery.data === undefined
          ? ""
          : `Объяснение доступа готово: прав ${accessQuery.data.effectivePermissions.length}, отказов ${accessQuery.data.deniedPermissions.length}.`;

  function applySubject(): void {
    const built = buildAccessRequest(user.id, subjectKind, subjectId);
    if (!built.ok) {
      setSubjectError(built.message);
      return;
    }
    setSubjectError(null);
    setRequest(built.request);
  }

  return (
    <div
      className="sup-admin__drawer-layer"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        className="sup-admin__drawer"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descriptionId}
        ref={drawerRef}
        data-admin-access-drawer={user.id}
      >
        <div className="sup-admin__drawer-header">
          <div>
            <h2 id={titleId} className="sup-admin__drawer-title" tabIndex={-1}>
              Объяснение доступа
            </h2>
            <p className="sup-admin__drawer-meta">
              {user.displayName} · {user.login}
            </p>
          </div>
          <Button variant="ghost" onClick={onClose} ariaLabel="Закрыть объяснение доступа">
            Закрыть
          </Button>
        </div>

        <p id={descriptionId} className="sup-admin__description">
          Цепочка вывода показывает, какие роли и группы выдают право{" "}
          <code className="sup-admin__code">{ADMIN_PERMISSION}</code>, и как ограничена область строк.
        </p>

        <p className="sup-admin__announce" role="status" aria-live="polite">
          {announce}
        </p>

        <section className="sup-admin__section" aria-labelledby={`${subjectKindId}-heading`}>
          <h3 id={`${subjectKindId}-heading`} className="sup-admin__section-title">
            Объект проверки (необязательно)
          </h3>
          <div className="sup-admin__filters">
            <div className="sup-admin__field">
              <label className="sup-admin__label" htmlFor={subjectKindId}>
                Тип объекта
              </label>
              <select
                id={subjectKindId}
                className="sup-admin__select"
                value={subjectKind}
                onChange={(event) => {
                  const next = event.target.value as AdminSubjectOption;
                  setSubjectKind(next);
                  setSubjectError(null);
                }}
              >
                {ADMIN_SUBJECT_OPTIONS.map((option) => (
                  <option key={option} value={option}>
                    {option === "none" ? "Без объекта" : ADMIN_SUBJECT_KIND_LABELS[option]}
                  </option>
                ))}
              </select>
            </div>
            <div className="sup-admin__field">
              <label className="sup-admin__label" htmlFor={subjectIdId}>
                Идентификатор объекта
              </label>
              <input
                id={subjectIdId}
                className="sup-admin__input"
                value={subjectId}
                disabled={subjectKind === "none"}
                aria-invalid={subjectError !== null}
                aria-describedby={subjectError === null ? undefined : subjectErrorId}
                placeholder="project-1"
                onChange={(event) => setSubjectId(event.target.value)}
              />
            </div>
            <Button variant="secondary" onClick={applySubject}>
              Объяснить для объекта
            </Button>
          </div>
          {subjectError === null ? null : (
            <p id={subjectErrorId} className="sup-admin__notice sup-admin__notice--error" role="alert">
              {subjectError}
            </p>
          )}
        </section>

        {accessQuery.isPending ? <p className="sup-admin__state">Загрузка объяснения доступа…</p> : null}

        {accessQuery.isError ? (
          <div className="sup-admin__state sup-admin__state--error" role="alert">
            <p>{presentAdminError(accessQuery.error).message}</p>
            <code className="sup-admin__code">{presentAdminError(accessQuery.error).code}</code>
            <p>
              <Button variant="secondary" onClick={() => void accessQuery.refetch()}>
                Повторить
              </Button>
            </p>
          </div>
        ) : null}

        {accessQuery.data === undefined ? null : (
          <>
            <section className="sup-admin__section" aria-labelledby={`${titleId}-summary`}>
              <h3 id={`${titleId}-summary`} className="sup-admin__section-title">
                Итог
              </h3>
              <dl className="sup-admin__detail-list">
                <dt>Пользователь</dt>
                <dd>
                  {accessQuery.data.userLogin}
                  {accessQuery.data.userDisabled ? " · отключён" : " · активен"}
                </dd>
                <dt>Объект</dt>
                <dd>
                  {accessQuery.data.subject === null
                    ? "Без объекта"
                    : `${ADMIN_SUBJECT_KIND_LABELS[accessQuery.data.subject.kind]} · ${accessQuery.data.subject.id}`}
                </dd>
                <dt>Сформировано</dt>
                <dd>{formatAdminDateTime(accessQuery.data.generatedAt)}</dd>
                <dt>Разрешённые права</dt>
                <dd>
                  <span className="sup-admin__badges">
                    {accessQuery.data.effectivePermissions.length === 0
                      ? "—"
                      : accessQuery.data.effectivePermissions.map((permission) => (
                          <Badge key={permission} tone="success">
                            {permission}
                          </Badge>
                        ))}
                  </span>
                </dd>
                <dt>Отклонённые права</dt>
                <dd>
                  <span className="sup-admin__badges">
                    {accessQuery.data.deniedPermissions.length === 0
                      ? "—"
                      : accessQuery.data.deniedPermissions.map((permission) => (
                          <Badge key={permission} tone="neutral">
                            {permission}
                          </Badge>
                        ))}
                  </span>
                </dd>
              </dl>
            </section>

            <section className="sup-admin__section" aria-labelledby={`${titleId}-chain`}>
              <h3 id={`${titleId}-chain`} className="sup-admin__section-title">
                Цепочка вывода
              </h3>
              <ol className="sup-admin__chain" aria-label="Цепочка вывода доступа">
                {accessQuery.data.chain.map((step, index) => (
                  <li key={`${index}-${step}`}>{step}</li>
                ))}
              </ol>
            </section>

            <section className="sup-admin__section" aria-labelledby={`${titleId}-sources`}>
              <h3 id={`${titleId}-sources`} className="sup-admin__section-title">
                Права и источники
              </h3>
              <div className="sup-admin__table-wrapper">
                <table className="sup-admin__table">
                  <caption>Источники прав доступа</caption>
                  <thead>
                    <tr>
                      <th scope="col">Право</th>
                      <th scope="col">Статус</th>
                      <th scope="col">Роли (grant)</th>
                      <th scope="col">Группы (grant)</th>
                      <th scope="col">Область строк</th>
                      <th scope="col">Пояснение</th>
                    </tr>
                  </thead>
                  <tbody>
                    {derivation.map((row) => (
                      <tr key={row.permission} className="sup-admin__row">
                        <th scope="row">{row.permission}</th>
                        <td>
                          <Badge tone={row.granted ? "success" : "neutral"}>
                            {row.granted ? "Разрешено" : "Запрещено"}
                          </Badge>
                        </td>
                        <td className="sup-admin__roles">{describeSources(row.roleSources)}</td>
                        <td className="sup-admin__roles">{describeSources(row.groupSources)}</td>
                        <td>{describeRowScope(row.rowScope)}</td>
                        <td>{row.explanation.join(" ")}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          </>
        )}
      </div>
    </div>
  );
}
// END_CONTRACT: AccessDrawer
