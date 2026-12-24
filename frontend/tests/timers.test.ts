import assert from 'node:assert/strict';
import test from 'node:test';

function hydrateTimers(raw: string | null, now: number) {
  if (!raw) return [];
  const parsed = JSON.parse(raw);
  if (!Array.isArray(parsed)) return [];
  return parsed
    .filter((t) => t && typeof t.id === 'string' && typeof t.label === 'string')
    .map((t) => {
      const isRunning = Boolean(t.isRunning);
      const endAtMs = typeof t.endAtMs === 'number' ? t.endAtMs : null;
      const remainingSeconds =
        isRunning && endAtMs != null
          ? Math.max(0, Math.ceil((endAtMs - now) / 1000))
          : Math.max(0, Number(t.remainingSeconds) || 0);
      return {
        id: t.id,
        label: t.label,
        totalSeconds: Math.max(1, Number(t.totalSeconds) || remainingSeconds || 1),
        remainingSeconds,
        isRunning: isRunning && remainingSeconds > 0,
        endAtMs: isRunning && remainingSeconds > 0 ? endAtMs : null,
      };
    })
    .filter((t) => t.remainingSeconds > 0);
}

test('hydrates running, paused, and drops expired timers across page reload', () => {
  const now = 1_000_000;
  const saved = JSON.stringify([
    { id: 'run', label: 'Bake Bread', totalSeconds: 600, remainingSeconds: 600, isRunning: true, endAtMs: now + 45_200 },
    { id: 'pause', label: 'Rest', totalSeconds: 300, remainingSeconds: 120, isRunning: false, endAtMs: null },
    { id: 'done', label: 'Expired', totalSeconds: 60, remainingSeconds: 10, isRunning: true, endAtMs: now - 5_000 },
  ]);

  const hydrated = hydrateTimers(saved, now);
  assert.equal(hydrated.length, 2);
  assert.deepEqual(hydrated[0], {
    id: 'run',
    label: 'Bake Bread',
    totalSeconds: 600,
    remainingSeconds: 46,
    isRunning: true,
    endAtMs: now + 45_200,
  });
  assert.deepEqual(hydrated[1], {
    id: 'pause',
    label: 'Rest',
    totalSeconds: 300,
    remainingSeconds: 120,
    isRunning: false,
    endAtMs: null,
  });
});

function hydrateHeaderTimer(raw: string | null, now: number) {
  if (!raw) return { remaining: 0, running: false, endAtMs: null, alarm: false };
  const p = JSON.parse(raw);
  const running = Boolean(p?.running);
  const endAtMs = typeof p?.endAtMs === 'number' ? p.endAtMs : null;
  if (running && endAtMs != null) {
    const rem = Math.max(0, Math.ceil((endAtMs - now) / 1000));
    if (rem === 0) return { remaining: 0, running: false, endAtMs: null, alarm: true };
    return { remaining: rem, running: true, endAtMs, alarm: false };
  }
  return {
    remaining: Math.max(0, Number(p?.remaining) || 0),
    running: false,
    endAtMs: null,
    alarm: Boolean(p?.alarm),
  };
}

test('hydrates Header Cooking Timer across reload and marks expired running timer as alarm', () => {
  const now = 5_000_000;
  assert.deepEqual(
    hydrateHeaderTimer(JSON.stringify({ remaining: 300, running: true, endAtMs: now + 119_100, alarm: false }), now),
    { remaining: 120, running: true, endAtMs: now + 119_100, alarm: false }
  );
  assert.deepEqual(
    hydrateHeaderTimer(JSON.stringify({ remaining: 60, running: true, endAtMs: now - 1000, alarm: false }), now),
    { remaining: 0, running: false, endAtMs: null, alarm: true }
  );
});
