// START_CONTRACT: UsersPanel
/**
 * Users table with an access-explanation entry point. Reads only through the injected AdminApi,
 * renders no credential value (only the fact that a vault reference exists) and refuses an
 * action without a call when the actor lost the user:manage permission.
 */
import { useCallback, useId, useMemo, useState } from "react";
import { QueryClientProvider, useQuery } from "@tanstack/react-query";
import { Badge, Button } from "@sup/web/shell";
import { presentAdminError, type AdminApi, type AdminUserRow, type AdminUsersRequest } from "./api";
import {
  ADMIN_QUERY_ROOT,
  ADMIN_USER_KIND_LABELS,
  createAdminQueryClient,
  describeSecretReferences,
  describeUserRoles,
  formatAdminDateTime,
} from "./model";
import { AccessDrawer } from "./AccessDrawer";

export interface UsersPanelProps {
  readonly api: AdminApi;
  readonly queryClient?: import("@tanstack/react-query").QueryClient | undefined;
  /** Defence in depth: the workspace already gates the screen on user:manage. */
  readonly canManage: boolean;
}

interface ActionNotice {
  readonly tone: "info" | "error";
  readonly text: string;
}

export function UsersPanel(props: UsersPanelProps) {
  const [fallbackClient] = useState(() => createAdminQueryClient());
  return (
    <QueryClientProvider client={props.queryClient ?? fallbackClient}>
      <UsersPanelBody {...props} />
    </QueryClientProvider>
  );
}

function UsersPanelBody({ api, canManage }: UsersPanelProps) {
  const searchId = useId();
  const statusId = useId();
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState<"all" | "active" | "disabled">("all");
  const [selectedUser, setSelectedUser] = useState<AdminUserRow | null>(null);
  const [notice, setNotice] = useState<ActionNotice | null>(null);

  const request = useMemo<AdminUsersRequest>(() => {
    const trimmed = search.trim();
    return {
      ...(trimmed === "" ? {} : { search: trimmed }),
      ...(status === "all" ? {} : { disabled: status === "disabled" }),
    };
  }, [search, status]);

  const usersQuery = useQuery({
    queryKey: [...ADMIN_QUERY_ROOT, "users", request],
    queryFn: () => api.listUsers(request),
    retry: false,
    staleTime: 0,
    refetchOnWindowFocus: false,
  });

  const closeDrawer = useCallback(() => setSelectedUser(null), []);

  const announce = usersQuery.isPending
    ? "Загрузка пользователей."
    : usersQuery.isError
      ? "Не удалось загрузить пользователей."
      : `Пользователей: ${usersQuery.data?.length ?? 0}.`;

  function openAccess(user: AdminUserRow): void {
    if (!canManage) {
      setNotice({ tone: "error", text: "Недостаточно прав: требуется user:manage." });
      return;
    }
    setNotice(null);
    setSelectedUser(user);
  }

  return (
    <section className="sup-admin__section" aria-labelledby="admin-users-title">
      <div className="sup-admin__section-header">
        <h2 id="admin-users-title" className="sup-admin__section-title">
          Пользователи и доступ
        </h2>
        <p className="sup-admin__count">
          {usersQuery.data === undefined ? "Загрузка…" : `Записей: ${usersQuery.data.length}`}
        </p>
      </div>
      <p className="sup-admin__hint">
        Отображаются логин, тип учётной записи, роли, активность и время последней активности. Пароли и токены
        не показываются — только факт наличия ссылки на хранилище.
      </p>

      <p className="sup-admin__announce" role="status" aria-live="polite">
        {announce}
      </p>

      <div className="sup-admin__filters" role="search" aria-label="Фильтры пользователей">
        <div className="sup-admin__field">
          <label className="sup-admin__label" htmlFor={searchId}>
            Поиск по логину или имени
          </label>
          <input
            id={searchId}
            className="sup-admin__input"
            type="search"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
        </div>
        <div className="sup-admin__field">
          <label className="sup-admin__label" htmlFor={statusId}>
            Статус учётной записи
          </label>
          <select
            id={statusId}
            className="sup-admin__select"
            value={status}
            onChange={(event) => setStatus(event.target.value as "all" | "active" | "disabled")}
          >
            <option value="all">Все</option>
            <option value="active">Активные</option>
            <option value="disabled">Отключённые</option>
          </select>
        </div>
      </div>

      {notice === null ? null : (
        <p className={`sup-admin__notice sup-admin__notice--${notice.tone === "error" ? "error" : "info"}`} role="status">
          {notice.text}
        </p>
      )}

      {usersQuery.isPending ? <p className="sup-admin__state">Загрузка пользователей…</p> : null}

      {usersQuery.isError ? (
        <div className="sup-admin__state sup-admin__state--error" role="alert">
          <p>{presentAdminError(usersQuery.error).message}</p>
          <code className="sup-admin__code">{presentAdminError(usersQuery.error).code}</code>
          <p>
            <Button variant="secondary" onClick={() => void usersQuery.refetch()}>
              Повторить
            </Button>
          </p>
        </div>
      ) : null}

      {usersQuery.data !== undefined && usersQuery.data.length === 0 ? (
        <p className="sup-admin__state">Пользователи не найдены. Измените фильтры и повторите поиск.</p>
      ) : null}

      {usersQuery.data !== undefined && usersQuery.data.length > 0 ? (
        <div className="sup-admin__table-wrapper">
          <table className="sup-admin__table">
            <caption>Пользователи и доступ</caption>
            <thead>
              <tr>
                <th scope="col">Логин</th>
                <th scope="col">Имя</th>
                <th scope="col">Тип</th>
                <th scope="col">Роли</th>
                <th scope="col">Активность</th>
                <th scope="col">Последняя активность</th>
                <th scope="col">Секреты</th>
                <th scope="col">Действия</th>
              </tr>
            </thead>
            <tbody>
              {usersQuery.data.map((user) => (
                <tr key={user.id} className="sup-admin__row">
                  <th scope="row">{user.login}</th>
                  <td>{user.displayName}</td>
                  <td>{ADMIN_USER_KIND_LABELS[user.kind]}</td>
                  <td className="sup-admin__roles">{describeUserRoles(user)}</td>
                  <td>
                    <Badge tone={user.disabled ? "neutral" : "success"}>
                      {user.disabled ? "Отключён" : "Активен"}
                    </Badge>
                  </td>
                  <td className="sup-admin__numeric">
                    {user.lastActivityAt === null || user.lastActivityAt === undefined
                      ? "Нет данных"
                      : formatAdminDateTime(user.lastActivityAt)}
                  </td>
                  <td className="sup-admin__secrets">{describeSecretReferences(user)}</td>
                  <td>
                    <div className="sup-admin__actions">
                      <Button
                        variant="secondary"
                        onClick={() => openAccess(user)}
                        ariaLabel={`Объяснить доступ для ${user.login}`}
                      >
                        Объяснить доступ
                      </Button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}

      {selectedUser === null ? null : (
        <AccessDrawer user={selectedUser} api={api} onClose={closeDrawer} />
      )}
    </section>
  );
}
// END_CONTRACT: UsersPanel
