import React, { useEffect, useState } from 'react';
import { X, CheckCircle2, AlertCircle, Info } from 'lucide-react';

export interface ToastMessage {
  id: string;
  text: string;
  kind?: 'success' | 'error' | 'info';
  actionLabel?: string;
  onAction?: () => void;
  durationMs?: number;
}

const EVENT_NAME = 'rr-toast';

export function showToast(
  text: string,
  opts?: Omit<ToastMessage, 'id' | 'text'>
) {
  const detail: ToastMessage = {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    text,
    kind: opts?.kind ?? 'info',
    actionLabel: opts?.actionLabel,
    onAction: opts?.onAction,
    durationMs: opts?.durationMs ?? 4000,
  };
  window.dispatchEvent(new CustomEvent(EVENT_NAME, { detail }));
}

export const ToastContainer: React.FC = () => {
  const [toasts, setToasts] = useState<ToastMessage[]>([]);

  useEffect(() => {
    const onToast = (e: Event) => {
      const msg = (e as CustomEvent<ToastMessage>).detail;
      setToasts((prev) => [...prev.slice(-4), msg]);
      window.setTimeout(() => {
        setToasts((prev) => prev.filter((t) => t.id !== msg.id));
      }, msg.durationMs || 4000);
    };
    window.addEventListener(EVENT_NAME, onToast);
    return () => window.removeEventListener(EVENT_NAME, onToast);
  }, []);

  if (toasts.length === 0) return null;

  return (
    <div
      className="toast-container no-print"
      style={{
        position: 'fixed',
        bottom: 20,
        left: '50%',
        transform: 'translateX(-50%)',
        zIndex: 2500,
        display: 'flex',
        flexDirection: 'column',
        gap: '0.5rem',
        width: 'min(92vw, 420px)',
        pointerEvents: 'none',
      }}
    >
      {toasts.map((t) => {
        const color =
          t.kind === 'error'
            ? 'var(--danger)'
            : t.kind === 'success'
              ? '#22c55e'
              : 'var(--accent)';
        const Icon =
          t.kind === 'error' ? AlertCircle : t.kind === 'success' ? CheckCircle2 : Info;
        return (
          <div
            key={t.id}
            role="status"
            style={{
              pointerEvents: 'auto',
              display: 'flex',
              alignItems: 'center',
              gap: '0.6rem',
              padding: '0.65rem 0.9rem',
              borderRadius: '10px',
              background: 'var(--bg-secondary)',
              border: `1px solid ${color}`,
              boxShadow: 'var(--shadow-lg)',
              color: 'var(--text-primary)',
              fontSize: '0.86rem',
              animation: 'slideUp 0.2s ease-out',
            }}
          >
            <Icon size={16} color={color} style={{ flexShrink: 0 }} />
            <span style={{ flex: 1, minWidth: 0 }}>{t.text}</span>
            {t.actionLabel && t.onAction && (
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                style={{ padding: '0.2rem 0.5rem', fontSize: '0.78rem' }}
                onClick={() => {
                  t.onAction?.();
                  setToasts((prev) => prev.filter((x) => x.id !== t.id));
                }}
              >
                {t.actionLabel}
              </button>
            )}
            <button
              type="button"
              aria-label="Dismiss notification"
              onClick={() => setToasts((prev) => prev.filter((x) => x.id !== t.id))}
              style={{
                background: 'transparent',
                border: 'none',
                color: 'var(--text-muted)',
                cursor: 'pointer',
                padding: '0.15rem',
                display: 'flex',
              }}
            >
              <X size={14} />
            </button>
          </div>
        );
      })}
    </div>
  );
};
