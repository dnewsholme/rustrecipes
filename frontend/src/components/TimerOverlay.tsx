import React, { useEffect, useRef, useState } from 'react';
import { Bell, Clock, Pause, Play, RotateCcw, Volume2, VolumeX, X } from 'lucide-react';
import type { ActiveTimer } from '../types';
import { formatTimerSeconds } from '../utils/durations';

interface TimerOverlayProps {
  timers: ActiveTimer[];
  onToggleTimer: (id: string) => void;
  onResetTimer: (id: string) => void;
  onRemoveTimer: (id: string) => void;
  onToggleMuteTimer: (id: string) => void;
}

export const TimerOverlay: React.FC<TimerOverlayProps> = ({
  timers,
  onToggleTimer,
  onResetTimer,
  onRemoveTimer,
  onToggleMuteTimer,
}) => {
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (expandedId && !timers.some((t) => t.id === expandedId)) {
      setExpandedId(null);
    }
  }, [timers, expandedId]);

  useEffect(() => {
    if (!expandedId) return;
    const onPointerDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setExpandedId(null);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, [expandedId]);

  if (timers.length === 0) return null;

  return (
    <div ref={containerRef} className="timer-overlay-container">
      {timers.map((timer) => {
        const isDone = timer.remainingSeconds === 0;
        const isExpanded = expandedId === timer.id;
        return (
          <div
            key={timer.id}
            style={{
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'flex-end',
              gap: '0.45rem',
            }}
          >
            {isExpanded && (
              <div
                className="card glass timer-popover"
                style={{
                  width: 'min(290px, calc(100vw - 24px))',
                  padding: '0.85rem 0.95rem',
                  background: isDone ? 'rgba(239, 68, 68, 0.95)' : 'var(--bg-secondary)',
                  border: isDone ? '1px solid #ef4444' : '1px solid var(--accent)',
                  boxShadow: 'var(--shadow-lg)',
                  animation: 'slideUp 0.15s ease-out',
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: '0.5rem',
                    marginBottom: '0.4rem',
                  }}
                >
                  <span
                    style={{
                      fontSize: '0.85rem',
                      fontWeight: 600,
                      color: isDone ? '#fff' : 'var(--text-primary)',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {timer.label}
                  </span>
                  <button
                    type="button"
                    aria-label="Collapse timer controls"
                    onClick={() => setExpandedId(null)}
                    style={{
                      background: 'transparent',
                      border: 'none',
                      color: isDone ? '#fff' : 'var(--text-muted)',
                      cursor: 'pointer',
                      padding: '0.15rem',
                      display: 'flex',
                    }}
                  >
                    <X size={15} />
                  </button>
                </div>

                <div
                  style={{
                    fontSize: '1.5rem',
                    fontWeight: 800,
                    fontFamily: 'monospace',
                    color: isDone ? '#fff' : 'var(--accent)',
                    marginBottom: '0.6rem',
                  }}
                >
                  {formatTimerSeconds(timer.remainingSeconds)}
                </div>

                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.4rem' }}>
                  {!isDone && (
                    <button
                      type="button"
                      onClick={() => onToggleTimer(timer.id)}
                      className="btn btn-secondary btn-sm"
                      style={{ flex: 1, minWidth: 0, justifyContent: 'center', gap: '0.3rem' }}
                      title={timer.isRunning ? 'Pause' : 'Resume'}
                    >
                      {timer.isRunning ? <Pause size={14} /> : <Play size={14} />}
                      <span>{timer.isRunning ? 'Pause' : 'Resume'}</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => onToggleMuteTimer(timer.id)}
                    className="btn btn-secondary btn-sm"
                    style={{ justifyContent: 'center', gap: '0.3rem' }}
                    title={timer.muted ? 'Unmute alarm' : 'Mute alarm'}
                  >
                    {timer.muted ? <VolumeX size={14} /> : <Volume2 size={14} />}
                    <span>{timer.muted ? 'Unmute' : 'Mute'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => onResetTimer(timer.id)}
                    className="btn btn-secondary btn-sm"
                    style={{ padding: '0.35rem 0.55rem' }}
                    title="Reset timer"
                    aria-label="Reset timer"
                  >
                    <RotateCcw size={14} />
                  </button>
                  <button
                    type="button"
                    onClick={() => onRemoveTimer(timer.id)}
                    className="btn btn-danger btn-sm"
                    style={{ justifyContent: 'center', gap: '0.25rem' }}
                    title="Cancel timer"
                  >
                    <X size={14} />
                    <span>Cancel</span>
                  </button>
                </div>
              </div>
            )}

            <button
              type="button"
              className={`timer-pill ${isDone ? 'alarm-pulsing' : ''}`}
              onClick={() => setExpandedId(isExpanded ? null : timer.id)}
              title={`${timer.label} — click for options`}
              aria-expanded={isExpanded}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '0.4rem',
                padding: '0.42rem 0.72rem',
                borderRadius: '9999px',
                background: isDone ? 'rgba(239, 68, 68, 0.95)' : 'var(--bg-secondary)',
                color: isDone ? '#fff' : 'var(--text-primary)',
                border: isDone
                  ? '1px solid #ef4444'
                  : isExpanded
                    ? '1px solid var(--accent)'
                    : '1px solid var(--border)',
                boxShadow: 'var(--shadow-lg)',
                cursor: 'pointer',
                fontFamily: 'monospace',
                fontWeight: 700,
                fontSize: '0.88rem',
                lineHeight: 1,
              }}
            >
              {isDone ? (
                <Bell size={14} color="#fff" />
              ) : (
                <Clock size={14} color={timer.isRunning ? 'var(--accent)' : 'var(--text-muted)'} />
              )}
              <span>{formatTimerSeconds(timer.remainingSeconds)}</span>
              {timer.muted && <VolumeX size={13} color={isDone ? '#fff' : 'var(--text-muted)'} />}
            </button>
          </div>
        );
      })}
    </div>
  );
};
