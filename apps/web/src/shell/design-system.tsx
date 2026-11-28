import { forwardRef, useId, useRef, useState, type CSSProperties, type KeyboardEventHandler, type ReactNode } from "react";
import { Bell, Check, Info, ShieldCheck, X } from "lucide-react";

export type BadgeTone = "neutral" | "info" | "success" | "warning";

export interface BadgeProps {
  readonly children: ReactNode;
  readonly tone?: BadgeTone | undefined;
}

// START_CONTRACT: Badge
/** Compact status label with a non-colour-only text alternative. */
export function Badge({ children, tone = "neutral" }: BadgeProps) {
  return <span className={`sup-badge sup-badge--${tone}`}>{children}</span>;
}
// END_CONTRACT: Badge

export interface CardProps {
  readonly title: string;
  readonly children: ReactNode;
  readonly accent?: boolean | undefined;
  readonly footer?: ReactNode;
}

// START_CONTRACT: Card
/** Responsive surface primitive; content is never clipped to a fixed width. */
export function Card({ title, children, accent = false, footer }: CardProps) {
  return (
    <section className={`sup-card${accent ? " sup-card--accent" : ""}`} aria-label={title}>
      <h2 className="sup-card__title">{title}</h2>
      <div className="sup-card__text">{children}</div>
      {footer ? <div className="sup-card__footer">{footer}</div> : null}
    </section>
  );
}
// END_CONTRACT: Card

export interface ButtonProps {
  readonly children: ReactNode;
  readonly onClick?: (() => void | Promise<void>) | undefined;
  readonly variant?: "primary" | "secondary" | "ghost" | undefined;
  readonly disabled?: boolean | undefined;
  readonly type?: "button" | "submit" | undefined;
  readonly ariaLabel?: string | undefined;
  readonly ariaControls?: string | undefined;
  readonly ariaExpanded?: boolean | undefined;
  readonly className?: string | undefined;
  readonly onKeyDown?: KeyboardEventHandler<HTMLButtonElement> | undefined;
  readonly style?: CSSProperties | undefined;
}

// START_CONTRACT: Button
/** Keyboard-native button primitive using the shared focus treatment. */
export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button({
  children,
  onClick,
  variant = "secondary",
  disabled = false,
  type = "button",
  ariaLabel,
  ariaControls,
  ariaExpanded,
  className,
  onKeyDown,
  style,
}, ref) {
  return (
    <button
      ref={ref}
      type={type}
      className={`sup-button sup-button--${variant}${className ? ` ${className}` : ""}`}
      onClick={onClick}
      disabled={disabled}
      aria-label={ariaLabel}
      aria-controls={ariaControls}
      aria-expanded={ariaExpanded}
      onKeyDown={onKeyDown}
      style={style}
    >
      {children}
    </button>
  );
});
// END_CONTRACT: Button

export interface NotificationCenterProps {
  readonly count?: number | undefined;
  readonly onOpenChange?: ((open: boolean) => void) | undefined;
}

// START_CONTRACT: NotificationCenter
/** Accessible notification-centre placeholder. It accepts counts only, never notification payloads. */
export function NotificationCenter({ count = 0, onOpenChange }: NotificationCenterProps) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const buttonRef = useRef<HTMLButtonElement>(null);
  const safeCount = Number.isFinite(count) ? Math.max(0, Math.min(99, Math.floor(count))) : 0;
  const label = safeCount === 0 ? "Уведомления: нет новых" : safeCount === 99 ? "Уведомления: 99 или больше" : `Уведомления: новых ${safeCount}`;

  function setOpenState(next: boolean) {
    setOpen(next);
    onOpenChange?.(next);
  }

  function closeAndRestoreFocus() {
    setOpenState(false);
    buttonRef.current?.focus();
  }

  return (
    <div
      className="sup-notification"
      onKeyDown={(event) => {
        if (event.key === "Escape" && open) {
          event.preventDefault();
          closeAndRestoreFocus();
        }
      }}
    >
      <button
        ref={buttonRef}
        type="button"
        className="sup-button sup-button--ghost sup-icon-button"
        aria-label={label}
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpenState(!open)}
      >
        <Bell aria-hidden="true" size={20} strokeWidth={2} />
        <span className="sup-notification__count" aria-hidden="true">{safeCount === 99 ? "99+" : safeCount}</span>
      </button>
      {open ? (
        <section id={panelId} className="sup-notification__panel" role="region" aria-label="Центр уведомлений">
          <div className="sup-design-system__row">
            <h2 className="sup-notification__title">Центр уведомлений</h2>
            <Button variant="ghost" ariaLabel="Закрыть центр уведомлений" onClick={closeAndRestoreFocus}>
              <X aria-hidden="true" size={18} />
            </Button>
          </div>
          <p className="sup-notification__text">Новых уведомлений нет. Этот раздел готов к подключению событий.</p>
        </section>
      ) : null}
    </div>
  );
}
// END_CONTRACT: NotificationCenter

export interface DesignSystemProps {
  readonly compact?: boolean | undefined;
  readonly onPrimaryAction?: (() => void) | undefined;
}

// START_CONTRACT: DesignSystem
/** Live token and primitive specimen for the approved modern Russian-language visual system. */
export function DesignSystem({ compact = false, onPrimaryAction }: DesignSystemProps) {
  const titleId = useId();
  return (
    <section className="sup-card sup-design-system" aria-labelledby={titleId}>
      <div>
        <p className="sup-eyebrow">M-008 · Дизайн-система</p>
        <h2 id={titleId} className="sup-card__title">Единый визуальный язык</h2>
        <p className="sup-card__text">Токены цвета, типографики, радиусов и отступов задают единый контракт интерфейса.</p>
      </div>
      <ul className="sup-token-list" aria-label="Токены дизайн-системы">
        <li className="sup-token">Основной · #2457D6</li>
        <li className="sup-token">Поверхность · #FFFFFF</li>
        <li className="sup-token">Текст · #172033</li>
        <li className="sup-token">Фокус · #B42318</li>
        {!compact ? <li className="sup-token">Шаг сетки · 4 px</li> : null}
      </ul>
      <div className="sup-design-system__row" aria-label="Примеры кнопок">
        <Button variant="primary" onClick={onPrimaryAction}>
          <Check aria-hidden="true" size={18} />
          Основное действие
        </Button>
        <Button variant="secondary">
          <Info aria-hidden="true" size={18} />
          Дополнительное
        </Button>
      </div>
      <div className="sup-design-system__row" aria-label="Примеры статусов">
        <Badge tone="success"><ShieldCheck aria-hidden="true" size={14} /> Доступно</Badge>
        <Badge tone="info">Информация</Badge>
        <Badge tone="warning">Требует внимания</Badge>
        <Badge>Обычный статус</Badge>
      </div>
    </section>
  );
}
// END_CONTRACT: DesignSystem
