import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { CheckCircle2, AlertTriangle, XCircle, Info, Loader2, X, Circle, MinusCircle } from 'lucide-react';

export const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ');

// ---------------- Button ----------------
type BtnVariant = 'primary' | 'secondary' | 'danger' | 'ghost' | 'success';
export function Button({ variant = 'primary', size = 'md', loading, icon, children, className, ...rest }:
  React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: BtnVariant; size?: 'sm' | 'md'; loading?: boolean; icon?: ReactNode }) {
  const styles: Record<BtnVariant, string> = {
    primary: 'bg-blue-600 text-white hover:bg-blue-700 shadow-sm',
    secondary: 'bg-white text-slate-700 border border-slate-300 hover:bg-slate-50 shadow-sm',
    danger: 'bg-red-600 text-white hover:bg-red-700 shadow-sm',
    success: 'bg-emerald-600 text-white hover:bg-emerald-700 shadow-sm',
    ghost: 'text-slate-600 hover:bg-slate-100',
  };
  return (
    <button
      {...rest}
      disabled={rest.disabled || loading}
      className={cx(
        'inline-flex items-center justify-center gap-2 rounded-lg font-medium transition-colors disabled:opacity-50 disabled:cursor-not-allowed whitespace-nowrap',
        size === 'sm' ? 'px-2.5 py-2 text-xs sm:py-1.5' : 'px-3.5 py-2.5 text-sm sm:py-2',
        styles[variant], className,
      )}
    >
      {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : icon}
      {children}
    </button>
  );
}

// ---------------- Card ----------------
export function Card({ title, subtitle, actions, children, className, bodyClass }:
  { title?: ReactNode; subtitle?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string; bodyClass?: string }) {
  return (
    <div className={cx('rounded-xl border border-slate-200 bg-white shadow-sm', className)}>
      {(title || actions) && (
        <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 border-b border-slate-100 px-4 py-3.5 sm:px-5">
          <div className="min-w-0">
            {title && <h3 className="text-sm font-semibold text-slate-900">{title}</h3>}
            {subtitle && <p className="mt-0.5 text-xs text-slate-500">{subtitle}</p>}
          </div>
          {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
        </div>
      )}
      <div className={cx('p-4 sm:p-5', bodyClass)}>{children}</div>
    </div>
  );
}

export function Stat({ label, value, icon, tone = 'slate', hint }: { label: string; value: ReactNode; icon?: ReactNode; tone?: string; hint?: string }) {
  const tones: Record<string, string> = {
    slate: 'bg-slate-100 text-slate-600', blue: 'bg-blue-100 text-blue-600', green: 'bg-emerald-100 text-emerald-600',
    red: 'bg-red-100 text-red-600', amber: 'bg-amber-100 text-amber-600', violet: 'bg-violet-100 text-violet-600',
  };
  return (
    <div className="min-w-0 rounded-xl border border-slate-200 bg-white p-3 shadow-sm sm:p-4">
      <div className="flex items-center gap-3">
        {icon && <div className={cx('shrink-0 rounded-lg p-2', tones[tone])}>{icon}</div>}
        <div className="min-w-0">
          <div className="text-xl font-semibold text-slate-900 sm:text-2xl">{value}</div>
          <div className="text-xs font-medium leading-tight text-slate-500">{label}</div>
        </div>
      </div>
      {hint && <div className="mt-2 text-xs text-slate-400">{hint}</div>}
    </div>
  );
}

// ---------------- Inputs ----------------
export function Field({ label, hint, children, error, plain }: { label: string; hint?: ReactNode; children: ReactNode; error?: string; plain?: boolean }) {
  // plain: use a <div> when the content holds buttons (a <label> would forward taps on the text to them)
  const Tag = plain ? 'div' : 'label';
  return (
    <Tag className="block">
      <span className="mb-1 block text-sm font-medium text-slate-700">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-xs text-slate-500">{hint}</span>}
      {error && <span className="mt-1 block text-xs text-red-600">{error}</span>}
    </Tag>
  );
}

export const inputCls = 'w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-base text-slate-900 sm:text-sm shadow-sm placeholder:text-slate-400 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500/20 disabled:bg-slate-50';
// A width passed by the caller (w-52, w-64…) replaces the default full width.
const fieldCls = (extra?: string) => cx(/(^|\s)w-/.test(extra ?? '') ? inputCls.replace('w-full ', '') : inputCls, extra);

export function Input(props: React.InputHTMLAttributes<HTMLInputElement>) {
  return <input {...props} className={fieldCls(props.className)} />;
}
export function Textarea(props: React.TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea {...props} className={fieldCls(props.className)} />;
}
export function Select(props: React.SelectHTMLAttributes<HTMLSelectElement>) {
  return <select {...props} className={fieldCls(cx('pr-8', props.className))} />;
}

export function Checkbox({ checked, onChange, label, description, disabled }:
  { checked: boolean; onChange: (v: boolean) => void; label: ReactNode; description?: ReactNode; disabled?: boolean }) {
  return (
    <label className={cx('flex items-start gap-3 rounded-lg p-2 -m-2', disabled ? 'opacity-60' : 'cursor-pointer hover:bg-slate-50')}>
      <input type="checkbox" className="mt-0.5 h-4 w-4 rounded border-slate-300 text-blue-600 accent-blue-600" checked={checked} disabled={disabled}
        onChange={(e) => onChange(e.target.checked)} />
      <span>
        <span className="block text-sm font-medium text-slate-800">{label}</span>
        {description && <span className="block text-xs text-slate-500">{description}</span>}
      </span>
    </label>
  );
}

export function Toggle({ checked, onChange, disabled }: { checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <button type="button" disabled={disabled} onClick={() => onChange(!checked)}
      className={cx('relative inline-flex h-5 w-9 shrink-0 rounded-full transition-colors', checked ? 'bg-blue-600' : 'bg-slate-300', disabled && 'opacity-50')}>
      <span className={cx('absolute top-0.5 h-4 w-4 rounded-full bg-white shadow transition-transform', checked ? 'translate-x-4' : 'translate-x-0.5')} />
    </button>
  );
}

// ---------------- Badges ----------------
const stateMeta: Record<string, { label: string; cls: string }> = {
  registered: { label: 'Registered', cls: 'bg-slate-100 text-slate-700 ring-slate-200' },
  ready: { label: 'Ready', cls: 'bg-emerald-50 text-emerald-700 ring-emerald-200' },
  not_ready: { label: 'Not ready', cls: 'bg-amber-50 text-amber-800 ring-amber-200' },
  queued: { label: 'Queued', cls: 'bg-indigo-50 text-indigo-700 ring-indigo-200' },
  migrating: { label: 'Migrating', cls: 'bg-blue-50 text-blue-700 ring-blue-200' },
  awaiting_logon: { label: 'Awaiting sign-in', cls: 'bg-violet-50 text-violet-700 ring-violet-200' },
  completed: { label: 'Completed', cls: 'bg-emerald-600 text-white ring-emerald-600' },
  failed: { label: 'Failed', cls: 'bg-red-50 text-red-700 ring-red-200' },
  rolled_back: { label: 'Rolled back', cls: 'bg-orange-50 text-orange-700 ring-orange-200' },
  uninstalling: { label: 'Uninstalling', cls: 'bg-slate-100 text-slate-600 ring-slate-200' },
  uninstalled: { label: 'Agent removed', cls: 'bg-slate-200 text-slate-600 ring-slate-300' },
  // migration statuses
  running: { label: 'Running', cls: 'bg-blue-50 text-blue-700 ring-blue-200' },
  succeeded: { label: 'Succeeded', cls: 'bg-emerald-600 text-white ring-emerald-600' },
  cancelled: { label: 'Cancelled', cls: 'bg-slate-100 text-slate-600 ring-slate-200' },
};
export const stateLabel = (s: string) => stateMeta[s]?.label ?? s;

export function StateBadge({ state }: { state: string }) {
  const m = stateMeta[state] ?? { label: state, cls: 'bg-slate-100 text-slate-700 ring-slate-200' };
  return (
    <span className={cx('inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset whitespace-nowrap', m.cls)}>
      {['migrating', 'running', 'queued', 'uninstalling'].includes(state) && <Loader2 className="h-3 w-3 animate-spin" />}
      {m.label}
    </span>
  );
}

export function Badge({ children, tone = 'slate' }: { children: ReactNode; tone?: 'slate' | 'blue' | 'green' | 'amber' | 'red' | 'violet' }) {
  const t = {
    slate: 'bg-slate-100 text-slate-700', blue: 'bg-blue-50 text-blue-700', green: 'bg-emerald-50 text-emerald-700',
    amber: 'bg-amber-50 text-amber-800', red: 'bg-red-50 text-red-700', violet: 'bg-violet-50 text-violet-700',
  }[tone];
  return <span className={cx('inline-flex items-center rounded-md px-1.5 py-0.5 text-xs font-medium', t)}>{children}</span>;
}

export function OnlineDot({ online }: { online: boolean }) {
  return (
    <span className="inline-flex items-center gap-1.5 text-xs text-slate-500">
      <span className={cx('h-2 w-2 rounded-full', online ? 'bg-emerald-500 shadow-[0_0_0_3px_rgba(16,185,129,0.15)]' : 'bg-slate-300')} />
      {online ? 'Online' : 'Offline'}
    </span>
  );
}

export function StatusIcon({ status, className = 'h-4 w-4' }: { status: string; className?: string }) {
  switch (status) {
    case 'pass': case 'succeeded': return <CheckCircle2 className={cx(className, 'text-emerald-600')} />;
    case 'warn': case 'warning': return <AlertTriangle className={cx(className, 'text-amber-500')} />;
    case 'fail': case 'failed': return <XCircle className={cx(className, 'text-red-600')} />;
    case 'running': return <Loader2 className={cx(className, 'animate-spin text-blue-600')} />;
    case 'skipped': return <MinusCircle className={cx(className, 'text-slate-400')} />;
    case 'info': return <Info className={cx(className, 'text-blue-500')} />;
    default: return <Circle className={cx(className, 'text-slate-300')} />;
  }
}

export function ProgressBar({ value, tone = 'blue' }: { value: number; tone?: 'blue' | 'green' | 'red' }) {
  const c = { blue: 'bg-blue-600', green: 'bg-emerald-500', red: 'bg-red-500' }[tone];
  return (
    <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-100">
      <div className={cx('h-full rounded-full transition-all', c)} style={{ width: `${Math.max(0, Math.min(100, value))}%` }} />
    </div>
  );
}

// ---------------- Modal ----------------
export function Modal({ open, onClose, title, children, footer, wide }:
  { open: boolean; onClose: () => void; title: ReactNode; children: ReactNode; footer?: ReactNode; wide?: boolean }) {
  useEffect(() => {
    if (!open) return;
    const h = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', h);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden'; // stop the page behind from scrolling (iOS)
    return () => { window.removeEventListener('keydown', h); document.body.style.overflow = prev; };
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-slate-900/40 backdrop-blur-[2px] sm:items-start sm:overflow-y-auto sm:p-4 sm:pt-[8vh]" onMouseDown={onClose}>
      <div role="dialog" aria-modal="true"
        className={cx('flex max-h-[92dvh] w-full flex-col rounded-t-2xl bg-white shadow-2xl sm:max-h-none sm:rounded-xl', wide ? 'sm:max-w-3xl' : 'sm:max-w-lg')}
        onMouseDown={(e) => e.stopPropagation()}>
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-slate-100 px-4 py-3.5 sm:px-5 sm:py-4">
          <h2 className="min-w-0 text-base font-semibold text-slate-900">{title}</h2>
          <button onClick={onClose} aria-label="Close" className="-mr-1 rounded p-2 text-slate-400 hover:bg-slate-100 hover:text-slate-600 sm:p-1"><X className="h-5 w-5 sm:h-4 sm:w-4" /></button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4 sm:overflow-visible sm:px-5">{children}</div>
        {footer && <div className="flex shrink-0 flex-wrap justify-end gap-2 border-t border-slate-100 bg-slate-50/60 px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:rounded-b-xl sm:px-5 sm:pb-3">{footer}</div>}
      </div>
    </div>
  );
}

export function Empty({ icon, title, children, action }: { icon?: ReactNode; title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-slate-300 bg-white px-5 py-10 text-center sm:px-6 sm:py-14">
      {icon && <div className="mb-3 rounded-full bg-slate-100 p-3 text-slate-500">{icon}</div>}
      <h3 className="text-sm font-semibold text-slate-900">{title}</h3>
      {children && <div className="mt-1 max-w-md text-sm text-slate-500">{children}</div>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

export function Spinner({ label }: { label?: string }) {
  return (
    <div className="flex items-center justify-center gap-2 py-16 text-sm text-slate-500">
      <Loader2 className="h-5 w-5 animate-spin" /> {label ?? 'Loading…'}
    </div>
  );
}

export function PageHeader({ title, subtitle, actions, icon }: { title: ReactNode; subtitle?: ReactNode; actions?: ReactNode; icon?: ReactNode }) {
  return (
    <div className="mb-5 flex flex-wrap items-start justify-between gap-3 sm:mb-6 sm:gap-4">
      <div className="flex min-w-0 items-center gap-3">
        {icon}
        <div className="min-w-0">
          <h1 className="break-words text-lg font-semibold text-slate-900 sm:text-xl">{title}</h1>
          {subtitle && <p className="mt-0.5 text-sm text-slate-500">{subtitle}</p>}
        </div>
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

export function Callout({ tone = 'blue', title, children }: { tone?: 'blue' | 'amber' | 'red' | 'green'; title?: ReactNode; children: ReactNode }) {
  const t = {
    blue: 'border-blue-200 bg-blue-50 text-blue-900',
    amber: 'border-amber-200 bg-amber-50 text-amber-900',
    red: 'border-red-200 bg-red-50 text-red-900',
    green: 'border-emerald-200 bg-emerald-50 text-emerald-900',
  }[tone];
  const icon = { blue: <Info className="h-4 w-4" />, amber: <AlertTriangle className="h-4 w-4" />, red: <XCircle className="h-4 w-4" />, green: <CheckCircle2 className="h-4 w-4" /> }[tone];
  return (
    <div className={cx('flex gap-3 rounded-lg border px-4 py-3 text-sm', t)}>
      <div className="mt-0.5 shrink-0">{icon}</div>
      <div className="min-w-0 break-words">{title && <div className="font-semibold">{title}</div>}<div className={title ? 'mt-0.5 opacity-90' : ''}>{children}</div></div>
    </div>
  );
}

// ---------------- Toasts ----------------
interface ToastItem { id: number; tone: 'success' | 'error' | 'info'; message: string }
const ToastCtx = createContext<(tone: ToastItem['tone'], message: string) => void>(() => {});
export const useToast = () => useContext(ToastCtx);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const push = useCallback((tone: ToastItem['tone'], message: string) => {
    const id = Date.now() + Math.random();
    setItems((s) => [...s, { id, tone, message }]);
    setTimeout(() => setItems((s) => s.filter((i) => i.id !== id)), tone === 'error' ? 7000 : 4000);
  }, []);
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div className="pointer-events-none fixed inset-x-3 bottom-[max(1rem,env(safe-area-inset-bottom))] z-[60] flex flex-col gap-2 sm:inset-x-auto sm:right-4 sm:w-80">
        {items.map((t) => (
          <div key={t.id} role="status" className={cx('pointer-events-auto flex items-start gap-2 rounded-lg border bg-white px-4 py-3 text-sm shadow-lg',
            t.tone === 'error' ? 'border-red-200' : t.tone === 'success' ? 'border-emerald-200' : 'border-slate-200')}>
            <StatusIcon status={t.tone === 'error' ? 'fail' : t.tone === 'success' ? 'pass' : 'info'} className="mt-0.5 h-4 w-4 shrink-0" />
            <span className="text-slate-700">{t.message}</span>
          </div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}

/** Keeps the selected tab visible in a sideways-scrolling tab bar (phones). */
export function useActiveTabInView(dep: unknown) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current?.querySelector<HTMLElement>('[aria-current="page"],[aria-selected="true"]');
    const bar = ref.current;
    if (el && bar && bar.scrollWidth > bar.clientWidth) bar.scrollTo({ left: el.offsetLeft - bar.clientWidth / 2 + el.clientWidth / 2, behavior: 'smooth' });
  }, [dep]);
  return ref;
}

export function Tabs({ tabs, value, onChange }: { tabs: { key: string; label: ReactNode }[]; value: string; onChange: (k: string) => void }) {
  const ref = useActiveTabInView(value);
  return (
    <div ref={ref} role="tablist" className="no-scrollbar -mx-4 flex gap-1 overflow-x-auto border-b border-slate-200 px-4 sm:mx-0 sm:px-0">
      {tabs.map((t) => (
        <button key={t.key} role="tab" aria-selected={value === t.key} onClick={() => onChange(t.key)}
          className={cx('-mb-px shrink-0 whitespace-nowrap border-b-2 px-2.5 py-2.5 text-sm font-medium sm:px-3 sm:py-2', value === t.key ? 'border-blue-600 text-blue-700' : 'border-transparent text-slate-500 hover:text-slate-800')}>
          {t.label}
        </button>
      ))}
    </div>
  );
}

export function CopyBox({ value, multiline }: { value: string; multiline?: boolean }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="relative">
      <pre className={cx('rounded-lg bg-slate-900 p-3 pr-20 text-xs text-slate-100', multiline ? 'max-h-80 overflow-auto' : 'overflow-x-auto whitespace-pre-wrap break-all')}>{value}</pre>
      <button className="absolute right-2 top-2 rounded-md bg-slate-700 px-2 py-1 text-xs text-white hover:bg-slate-600"
        onClick={async () => {
          try { await navigator.clipboard.writeText(value); } catch { return; }
          setCopied(true); setTimeout(() => setCopied(false), 1500);
        }}>
        {copied ? 'Copied!' : 'Copy'}
      </button>
    </div>
  );
}
