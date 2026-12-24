import {
  createContext, forwardRef, useCallback, useContext, useEffect, useId, useMemo, useRef, useState,
  type ButtonHTMLAttributes, type InputHTMLAttributes, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
} from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion } from "framer-motion";
import {
  AlertTriangle, Check, CheckCircle2, ChevronDown, Copy, Info, Loader2, RefreshCw, ShieldAlert,
  X, XCircle,
} from "lucide-react";
import { usePrefersReducedMotion } from "../lib/hooks";

/* ------------------------------------------------------------------ */
/* Buttons                                                             */
/* ------------------------------------------------------------------ */
type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: "primary" | "secondary" | "ghost" | "danger" | "subtle" | "outline";
  size?: "sm" | "md" | "lg";
  loading?: boolean;
  icon?: ReactNode;
  iconAfter?: ReactNode;
  block?: boolean;
};

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = "secondary", size = "md", loading = false, icon, iconAfter, block, className = "", children, disabled, type, ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type ?? "button"}
      className={`btn btn-${variant} btn-${size}${block ? " btn-block" : ""}${loading ? " is-loading" : ""} ${className}`.trim()}
      disabled={disabled || loading}
      {...rest}
    >
      {loading ? <Loader2 size={size === "sm" ? 14 : 16} className="spin" aria-hidden="true" /> : icon}
      {children !== undefined && <span className="btn-label">{children}</span>}
      {iconAfter}
    </button>
  );
});

type IconButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  label: string;
  variant?: "ghost" | "surface" | "danger";
  size?: "sm" | "md";
  badge?: number;
};

export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  { label, variant = "surface", size = "md", badge, className = "", children, type, ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type ?? "button"}
      className={`icon-btn icon-btn-${variant} icon-btn-${size} ${className}`.trim()}
      aria-label={label}
      title={label}
      {...rest}
    >
      {children}
      {badge !== undefined && badge > 0 && <span className="icon-badge" aria-hidden="true">{badge > 99 ? "99+" : badge}</span>}
    </button>
  );
});

/* ------------------------------------------------------------------ */
/* Surfaces                                                            */
/* ------------------------------------------------------------------ */
export function Card({
  children, className = "", as: Tag = "div", ...rest
}: { children: ReactNode; className?: string; as?: "div" | "section" | "article" } & Record<string, unknown>) {
  return <Tag className={`card ${className}`.trim()} {...rest}>{children}</Tag>;
}

export function SectionHeader({
  eyebrow, title, subtitle, actions, className = "",
}: { eyebrow?: string; title: ReactNode; subtitle?: ReactNode; actions?: ReactNode; className?: string }) {
  return (
    <div className={`section-head ${className}`.trim()}>
      <div className="section-head-text">
        {eyebrow && <p className="eyebrow">{eyebrow}</p>}
        <h2 className="section-title">{title}</h2>
        {subtitle && <p className="section-sub">{subtitle}</p>}
      </div>
      {actions && <div className="section-actions">{actions}</div>}
    </div>
  );
}

export function PageHeader({
  eyebrow, title, subtitle, actions,
}: { eyebrow?: string; title: string; subtitle?: ReactNode; actions?: ReactNode }) {
  return (
    <header className="page-header">
      <div>
        {eyebrow && <p className="eyebrow">{eyebrow}</p>}
        <h1 className="page-title">{title}</h1>
        {subtitle && <p className="page-sub">{subtitle}</p>}
      </div>
      {actions && <div className="page-actions">{actions}</div>}
    </header>
  );
}

export function Badge({
  children, tone = "neutral", icon, dot, className = "",
}: { children: ReactNode; tone?: "neutral" | "green" | "amber" | "red" | "blue" | "violet" | "critical" | "warning" | "info" | "outline"; icon?: ReactNode; dot?: boolean; className?: string }) {
  return (
    <span className={`badge badge-${tone} ${className}`.trim()}>
      {dot && <span className="badge-dot" aria-hidden="true" />}
      {icon}
      {children}
    </span>
  );
}

export function InlineAlert({
  tone = "info", title, children, action, className = "",
}: { tone?: "info" | "success" | "warning" | "danger"; title?: string; children: ReactNode; action?: ReactNode; className?: string }) {
  const icons = {
    info: <Info size={17} aria-hidden="true" />,
    success: <CheckCircle2 size={17} aria-hidden="true" />,
    warning: <AlertTriangle size={17} aria-hidden="true" />,
    danger: <ShieldAlert size={17} aria-hidden="true" />,
  };
  const role = tone === "danger" || tone === "warning" ? "alert" : "status";
  return (
    <div className={`inline-alert inline-alert-${tone} ${className}`.trim()} role={role}>
      <span className="inline-alert-icon">{icons[tone]}</span>
      <div className="inline-alert-body">
        {title && <strong>{title}</strong>}
        <div>{children}</div>
      </div>
      {action && <div className="inline-alert-action">{action}</div>}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Form controls                                                       */
/* ------------------------------------------------------------------ */
export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement> & { invalid?: boolean }>(
  function Input({ className = "", invalid, ...rest }, ref) {
    return <input ref={ref} className={`input${invalid ? " is-invalid" : ""} ${className}`.trim()} {...rest} />;
  },
);

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaHTMLAttributes<HTMLTextAreaElement> & { invalid?: boolean }>(
  function Textarea({ className = "", invalid, rows = 3, ...rest }, ref) {
    return <textarea ref={ref} rows={rows} className={`input textarea${invalid ? " is-invalid" : ""} ${className}`.trim()} {...rest} />;
  },
);

export const Select = forwardRef<HTMLSelectElement, SelectHTMLAttributes<HTMLSelectElement> & { invalid?: boolean }>(
  function Select({ className = "", invalid, children, ...rest }, ref) {
    return (
      <span className="select-wrap">
        <select ref={ref} className={`input select${invalid ? " is-invalid" : ""} ${className}`.trim()} {...rest}>
          {children}
        </select>
        <ChevronDown size={15} className="select-chevron" aria-hidden="true" />
      </span>
    );
  },
);

export function Field({
  label, hint, error, required, children, htmlFor, className = "",
}: { label: ReactNode; hint?: ReactNode; error?: string | null; required?: boolean; children: ReactNode; htmlFor?: string; className?: string }) {
  return (
    <div className={`field ${className}`.trim()}>
      <label className="field-label" htmlFor={htmlFor}>
        {label}
        {required && <span className="req" aria-label="required"> *</span>}
      </label>
      {children}
      {hint && !error && <p className="field-hint">{hint}</p>}
      {error && <p className="field-error" role="alert">{error}</p>}
    </div>
  );
}

export function Toggle({
  checked, onChange, label, description, disabled = false, id,
}: { checked: boolean; onChange: (next: boolean) => void; label: ReactNode; description?: ReactNode; disabled?: boolean; id?: string }) {
  const generated = useId();
  const inputId = id || generated;
  return (
    <div className={`toggle-row${disabled ? " is-disabled" : ""}`}>
      <div className="toggle-copy">
        <label htmlFor={inputId} className="toggle-label">{label}</label>
        {description && <p className="field-hint">{description}</p>}
      </div>
      <button
        id={inputId}
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={typeof label === "string" ? label : undefined}
        disabled={disabled}
        className={`switch${checked ? " is-on" : ""}`}
        onClick={() => onChange(!checked)}
      >
        <span className="switch-thumb" />
      </button>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Modal / Drawer                                                      */
/* ------------------------------------------------------------------ */
function useFocusTrap(open: boolean, onClose: () => void) {
  const ref = useRef<HTMLDivElement | null>(null);
  const previous = useRef<Element | null>(null);
  // Keep the latest close handler in a ref so re-renders of a modal form (every
  // keystroke) do not re-run the trap effect and steal focus back to the first field.
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  useEffect(() => {
    if (!open) return;
    previous.current = document.activeElement;
    const node = ref.current;
    const focusable = () => {
      if (!node) return [] as HTMLElement[];
      return Array.from(node.querySelectorAll<HTMLElement>(
        'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), [tabindex]:not([tabindex="-1"])',
      )).filter((el) => el.offsetParent !== null || el === document.activeElement);
    };
    const t = window.setTimeout(() => {
      const target = node?.querySelector<HTMLElement>("[data-autofocus]") || focusable()[0] || node;
      target?.focus();
    }, 30);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        e.preventDefault();
        onCloseRef.current();
      }
      if (e.key === "Tab") {
        const items = focusable();
        if (!items.length) { e.preventDefault(); return; }
        const first = items[0];
        const last = items[items.length - 1];
        if (e.shiftKey && (document.activeElement === first || !node?.contains(document.activeElement))) {
          e.preventDefault(); last.focus();
        } else if (!e.shiftKey && (document.activeElement === last || !node?.contains(document.activeElement))) {
          e.preventDefault(); first.focus();
        }
      }
    };
    document.addEventListener("keydown", onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.clearTimeout(t);
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = prevOverflow;
      if (previous.current instanceof HTMLElement && document.contains(previous.current)) previous.current.focus();
    };
  }, [open]);
  return ref;
}

export function Modal({
  open, onClose, title, description, children, footer, size = "md", className = "",
}: {
  open: boolean; onClose: () => void; title: ReactNode; description?: ReactNode; children: ReactNode;
  footer?: ReactNode; size?: "sm" | "md" | "lg" | "xl"; className?: string;
}) {
  const trapRef = useFocusTrap(open, onClose);
  const reduced = usePrefersReducedMotion();
  const titleId = useId();
  if (typeof document === "undefined") return null;
  return createPortal(
    <AnimatePresence>
      {open && (
        <motion.div
          className="overlay"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: reduced ? 0 : 0.18 }}
          onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}
        >
          <motion.div
            ref={trapRef}
            className={`modal modal-${size} ${className}`.trim()}
            role="dialog"
            aria-modal="true"
            aria-labelledby={titleId}
            tabIndex={-1}
            initial={reduced ? { opacity: 0 } : { opacity: 0, y: 18, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={reduced ? { opacity: 0 } : { opacity: 0, y: 12, scale: 0.98 }}
            transition={{ duration: reduced ? 0 : 0.22, ease: [0.2, 0.8, 0.2, 1] }}
          >
            <div className="modal-head">
              <div>
                <h2 id={titleId} className="modal-title">{title}</h2>
                {description && <p className="modal-desc">{description}</p>}
              </div>
              <IconButton label="Close dialog" onClick={onClose} variant="ghost" size="sm"><X size={17} /></IconButton>
            </div>
            <div className="modal-body">{children}</div>
            {footer && <div className="modal-foot">{footer}</div>}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>,
    document.body,
  );
}

export function Drawer({
  open, onClose, title, description, children, footer, width = "md",
}: {
  open: boolean; onClose: () => void; title: ReactNode; description?: ReactNode; children: ReactNode;
  footer?: ReactNode; width?: "md" | "lg";
}) {
  const trapRef = useFocusTrap(open, onClose);
  const reduced = usePrefersReducedMotion();
  const titleId = useId();
  if (typeof document === "undefined") return null;
  return createPortal(
    <AnimatePresence>
      {open && (
        <motion.div
          className="overlay drawer-overlay"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: reduced ? 0 : 0.18 }}
          onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}
        >
          <motion.aside
            ref={trapRef}
            className={`drawer drawer-${width}`}
            role="dialog"
            aria-modal="true"
            aria-labelledby={titleId}
            tabIndex={-1}
            initial={reduced ? { opacity: 0 } : { x: "100%" }}
            animate={{ x: 0, opacity: 1 }}
            exit={reduced ? { opacity: 0 } : { x: "100%" }}
            transition={{ duration: reduced ? 0 : 0.3, ease: [0.2, 0.8, 0.2, 1] }}
          >
            <div className="drawer-head">
              <div>
                <h2 id={titleId} className="modal-title">{title}</h2>
                {description && <p className="modal-desc">{description}</p>}
              </div>
              <IconButton label="Close panel" onClick={onClose} variant="ghost" size="sm"><X size={18} /></IconButton>
            </div>
            <div className="drawer-body">{children}</div>
            {footer && <div className="drawer-foot">{footer}</div>}
          </motion.aside>
        </motion.div>
      )}
    </AnimatePresence>,
    document.body,
  );
}

export function ConfirmDialog({
  open, onClose, onConfirm, title, children, confirmLabel = "Confirm", tone = "danger", busy = false,
}: {
  open: boolean; onClose: () => void; onConfirm: () => void; title: string; children: ReactNode;
  confirmLabel?: string; tone?: "danger" | "primary"; busy?: boolean;
}) {
  return (
    <Modal
      open={open}
      onClose={busy ? () => { /* locked while busy */ } : onClose}
      title={title}
      size="sm"
      footer={(
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button variant={tone === "danger" ? "danger" : "primary"} loading={busy} onClick={onConfirm}>{confirmLabel}</Button>
        </>
      )}
    >
      <div className="confirm-copy">{children}</div>
    </Modal>
  );
}

/* ------------------------------------------------------------------ */
/* States                                                              */
/* ------------------------------------------------------------------ */
export function Spinner({ size = 18, label }: { size?: number; label?: string }) {
  return (
    <span className="spinner-wrap" role={label ? "status" : undefined} aria-label={label}>
      <Loader2 size={size} className="spin" aria-hidden="true" />
    </span>
  );
}

export function Skeleton({ className = "", width, height, radius }: { className?: string; width?: string | number; height?: string | number; radius?: number }) {
  return <div className={`skeleton ${className}`.trim()} style={{ width, height, borderRadius: radius }} aria-hidden="true" />;
}

export function LoadingBlock({ label = "Loading…", rows = 3 }: { label?: string; rows?: number }) {
  return (
    <div className="loading-block" role="status" aria-live="polite">
      <span className="sr-only">{label}</span>
      {Array.from({ length: rows }).map((_, i) => (
        <Skeleton key={i} height={i === 0 ? 22 : 44} width={i === 0 ? "38%" : "100%"} />
      ))}
    </div>
  );
}

export function ErrorState({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div className="state-box state-error" role="alert">
      <span className="state-icon"><XCircle size={22} /></span>
      <div>
        <strong>Something went wrong</strong>
        <p>{message}</p>
      </div>
      {onRetry && <Button variant="secondary" size="sm" icon={<RefreshCw size={14} />} onClick={onRetry}>Retry</Button>}
    </div>
  );
}

export function EmptyState({
  icon, title, description, action, compact = false,
}: { icon?: ReactNode; title: string; description?: ReactNode; action?: ReactNode; compact?: boolean }) {
  return (
    <div className={`empty-state${compact ? " is-compact" : ""}`}>
      {icon && <span className="empty-icon">{icon}</span>}
      <strong>{title}</strong>
      {description && <p>{description}</p>}
      {action && <div className="empty-action">{action}</div>}
    </div>
  );
}

export function Tabs({
  tabs, value, onChange, ariaLabel,
}: { tabs: Array<{ id: string; label: string; icon?: ReactNode; badge?: number }>; value: string; onChange: (id: string) => void; ariaLabel?: string }) {
  const baseId = useId();
  const refs = useRef<Array<HTMLButtonElement | null>>([]);
  const activeIndex = Math.max(0, tabs.findIndex((t) => t.id === value));
  const select = (index: number) => {
    const next = tabs[(index + tabs.length) % tabs.length];
    if (!next) return;
    onChange(next.id);
    refs.current[(index + tabs.length) % tabs.length]?.focus();
  };
  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!tabs.length) return;
    if (e.key === "ArrowRight") { e.preventDefault(); select(activeIndex + 1); }
    else if (e.key === "ArrowLeft") { e.preventDefault(); select(activeIndex - 1); }
    else if (e.key === "Home") { e.preventDefault(); select(0); }
    else if (e.key === "End") { e.preventDefault(); select(tabs.length - 1); }
  };
  return (
    <div className="tabs" role="tablist" aria-label={ariaLabel} onKeyDown={onKeyDown}>
      {tabs.map((tab, index) => {
        const selected = value === tab.id;
        return (
          <button
            key={tab.id}
            ref={(el) => { refs.current[index] = el; }}
            id={`${baseId}-tab-${tab.id}`}
            role="tab"
            type="button"
            aria-selected={selected}
            tabIndex={selected ? 0 : -1}
            className={`tab${selected ? " is-active" : ""}`}
            onClick={() => onChange(tab.id)}
          >
            {tab.icon}
            <span>{tab.label}</span>
            {tab.badge !== undefined && tab.badge > 0 && <span className="tab-badge">{tab.badge}</span>}
          </button>
        );
      })}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Copy / secret reveal                                                */
/* ------------------------------------------------------------------ */
export function CopyButton({ value, label = "Copy", copiedLabel = "Copied" }: { value: string; label?: string; copiedLabel?: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(value);
      } else {
        const ta = document.createElement("textarea");
        ta.value = value;
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        document.execCommand("copy");
        ta.remove();
      }
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  };
  return (
    <Button size="sm" variant="ghost" icon={copied ? <Check size={14} /> : <Copy size={14} />} onClick={copy} aria-live="polite">
      {copied ? copiedLabel : label}
    </Button>
  );
}

export function SecretRow({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="secret-row">
      <div className="secret-meta">
        <span className="secret-label">{label}</span>
        {hint && <span className="secret-hint">{hint}</span>}
      </div>
      <code className="secret-value">{value}</code>
      <CopyButton value={value} />
    </div>
  );
}

export function InlineCode({ children }: { children: ReactNode }) {
  return <code className="inline-code">{children}</code>;
}

/* ------------------------------------------------------------------ */
/* Toasts                                                              */
/* ------------------------------------------------------------------ */
type ToastTone = "success" | "error" | "info";
type ToastItem = { id: number; message: string; tone: ToastTone };
type ToastContextValue = { push: (message: string, tone?: ToastTone) => void };
const ToastContext = createContext<ToastContextValue | null>(null);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const reduced = usePrefersReducedMotion();
  const seq = useRef(0);
  const remove = useCallback((id: number) => setItems((prev) => prev.filter((x) => x.id !== id)), []);
  const push = useCallback((message: string, tone: ToastTone = "info") => {
    const id = ++seq.current;
    setItems((prev) => [...prev.slice(-3), { id, message, tone }]);
    window.setTimeout(() => remove(id), tone === "error" ? 6500 : 4200);
  }, [remove]);
  const value = useMemo(() => ({ push }), [push]);
  return (
    <ToastContext.Provider value={value}>
      {children}
      {typeof document !== "undefined" && createPortal(
        <div className="toast-stack" aria-live="polite" aria-atomic="false">
          <AnimatePresence initial={false}>
            {items.map((item) => (
              <motion.div
                key={item.id}
                layout
                className={`toast toast-${item.tone}`}
                role={item.tone === "error" ? "alert" : "status"}
                initial={reduced ? { opacity: 0 } : { opacity: 0, y: 12, scale: 0.97 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={reduced ? { opacity: 0 } : { opacity: 0, y: 8, scale: 0.97 }}
                transition={{ duration: reduced ? 0 : 0.2 }}
              >
                <span className="toast-icon" aria-hidden="true">
                  {item.tone === "success" ? <CheckCircle2 size={17} /> : item.tone === "error" ? <AlertTriangle size={17} /> : <Info size={17} />}
                </span>
                <span className="toast-message">{item.message}</span>
                <button type="button" className="toast-close" aria-label="Dismiss notification" onClick={() => remove(item.id)}>
                  <X size={14} />
                </button>
              </motion.div>
            ))}
          </AnimatePresence>
        </div>,
        document.body,
      )}
    </ToastContext.Provider>
  );
}

export function useToast(): ToastContextValue {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error("useToast must be used within ToastProvider");
  return ctx;
}

/* ------------------------------------------------------------------ */
/* Misc                                                                */
/* ------------------------------------------------------------------ */
export function StatusDot({ tone = "green", pulse = false }: { tone?: "green" | "amber" | "red" | "neutral" | "blue"; pulse?: boolean }) {
  return <span className={`status-dot status-dot-${tone}${pulse ? " is-pulsing" : ""}`} aria-hidden="true" />;
}

export function MetaRow({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <div className="meta-row">
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

export function DefinitionGrid({ children, columns = 2 }: { children: ReactNode; columns?: 1 | 2 | 3 }) {
  return <dl className={`meta-grid meta-grid-${columns}`}>{children}</dl>;
}

export function CheckList({ items }: { items: Array<{ done: boolean; label: string; hint?: string }> }) {
  return (
    <ul className="check-list">
      {items.map((item) => (
        <li key={item.label} className={item.done ? "is-done" : ""}>
          <span className="check-mark" aria-hidden="true">{item.done ? <Check size={13} /> : null}</span>
          <div>
            <strong>{item.label}</strong>
            {item.hint && <span>{item.hint}</span>}
          </div>
        </li>
      ))}
    </ul>
  );
}
