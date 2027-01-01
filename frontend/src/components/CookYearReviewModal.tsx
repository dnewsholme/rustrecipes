import React, { useEffect, useMemo, useState } from 'react';
import {
  Award,
  Calendar,
  ChevronLeft,
  ChevronRight,
  Clock,
  Copy,
  Flame,
  Sparkles,
  Thermometer,
  UtensilsCrossed,
  X,
} from 'lucide-react';
import type { Recipe, RecentCookLogEntry } from '../types';
import { resolveMediaUrl } from '../api';
import {
  formatCookTemp,
  formatDurationCompact,
  getCookSourceStyle,
  isLiveFireCookSource,
} from '../utils/cookSources';
import { showToast } from './Toast';

const ORDERED_WEEKDAYS = [1, 2, 3, 4, 5, 6, 0]; // Mon -> Sun
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export interface ChefPersona {
  title: string;
  subtitle: string;
  color: string;
}

export function computeChefPersona(params: {
  totalCount: number;
  uniqueCount: number;
  repeatRatePct: number;
  probeCount: number;
  weekendPct: number;
  topCookSource: string | null;
  liveFireCount: number;
}): ChefPersona {
  const { totalCount, repeatRatePct, probeCount, weekendPct, topCookSource, liveFireCount } = params;
  if (totalCount === 0) {
    return {
      title: 'Kitchen Explorer',
      subtitle: 'Log your first cook to unlock your persona',
      color: '#60a5fa',
    };
  }
  if (liveFireCount >= Math.max(2, Math.ceil(totalCount * 0.35))) {
    return {
      title: 'Pitmaster',
      subtitle: 'Smoke, live fire & bold crusts are your signature',
      color: '#f97316',
    };
  }
  if (topCookSource && /air fryer/i.test(topCookSource)) {
    return {
      title: 'Air Fryer Virtuoso',
      subtitle: 'Fast, crispy, weeknight perfection every time',
      color: '#a78bfa',
    };
  }
  if (probeCount >= Math.max(2, Math.ceil(totalCount * 0.45))) {
    return {
      title: 'Precision Probe Scientist',
      subtitle: 'Every degree, carryover & rest timed to perfection',
      color: '#10b981',
    };
  }
  if (weekendPct >= 55 && totalCount >= 3) {
    return {
      title: 'Weekend Banquet Host',
      subtitle: 'Making Saturday & Sunday dinners the main event',
      color: '#f59e0b',
    };
  }
  if (repeatRatePct >= 50 && totalCount >= 4) {
    return {
      title: 'Comfort-Food Loyalist',
      subtitle: 'Mastering the classics you know and love',
      color: '#60a5fa',
    };
  }
  return {
    title: 'Culinary Explorer',
    subtitle: 'Always trying something fresh in the kitchen',
    color: '#22d3ee',
  };
}

function dayKey(epochSec: number): string {
  const d = new Date(epochSec * 1000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function timeOfDayLabel(hour: number): string {
  if (hour >= 5 && hour < 11) return 'Morning';
  if (hour >= 11 && hour < 15) return 'Lunchtime';
  if (hour >= 15 && hour < 18) return 'Afternoon';
  if (hour >= 18 && hour < 22) return 'Dinner Time';
  return 'Late Night';
}

function longestStreakDays(entries: RecentCookLogEntry[]): number {
  const days = Array.from(new Set(entries.map((e) => dayKey(e.made_at)))).sort();
  if (days.length === 0) return 0;
  const toEpochDay = (k: string) => {
    const [y, m, d] = k.split('-').map(Number);
    return Math.floor(Date.UTC(y, m - 1, d) / 86_400_000);
  };
  let best = 1;
  let run = 1;
  for (let i = 1; i < days.length; i++) {
    if (toEpochDay(days[i]) - toEpochDay(days[i - 1]) === 1) {
      run += 1;
      if (run > best) best = run;
    } else {
      run = 1;
    }
  }
  return best;
}

interface CookYearReviewModalProps {
  history: RecentCookLogEntry[];
  recipes: Recipe[];
  tempUnit: 'c' | 'f';
  onClose: () => void;
  onSelectRecipe: (recipeId: string) => void;
}

const SLIDE_GRADIENTS = [
  'linear-gradient(135deg, #1e1b4b 0%, #7c2d12 55%, #b45309 100%)',
  'linear-gradient(135deg, #422006 0%, #9a3412 55%, #d97706 100%)',
  'linear-gradient(135deg, #0f172a 0%, #1e3a5f 55%, #0f766e 100%)',
  'linear-gradient(135deg, #3b0764 0%, #9a3412 60%, #ea580c 100%)',
  'linear-gradient(135deg, #064e3b 0%, #0f766e 55%, #1d4ed8 100%)',
  'linear-gradient(135deg, #0f172a 0%, #312e81 48%, #9a3412 100%)',
];

const SLIDE_COUNT = 6;

export const CookYearReviewModal: React.FC<CookYearReviewModalProps> = ({
  history,
  recipes,
  tempUnit,
  onClose,
  onSelectRecipe,
}) => {
  const availableYears = useMemo(() => {
    const years = new Set<number>();
    for (const h of history) {
      years.add(new Date(h.made_at * 1000).getFullYear());
    }
    return Array.from(years).sort((a, b) => b - a);
  }, [history]);

  const [selectedYear, setSelectedYear] = useState<string>(() =>
    availableYears.length > 0 ? String(availableYears[0]) : 'all'
  );
  const [slideIdx, setSlideIdx] = useState(0);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      else if (e.key === 'ArrowRight') setSlideIdx((s) => Math.min(SLIDE_COUNT - 1, s + 1));
      else if (e.key === 'ArrowLeft') setSlideIdx((s) => Math.max(0, s - 1));
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const recipeMap = useMemo(() => new Map(recipes.map((r) => [r.id, r])), [recipes]);

  const replay = useMemo(() => {
    const entries =
      selectedYear === 'all'
        ? history
        : history.filter((h) => String(new Date(h.made_at * 1000).getFullYear()) === selectedYear);

    const assigned = entries.filter((e) => e.recipe_id !== 'unassigned');
    const recipeCounts = new Map<string, { id: string; title: string; count: number; ratings: number[] }>();
    const weekdayCounts = new Array(7).fill(0);
    const weekdayRecipes: Array<Map<string, { id: string; title: string; count: number }>> =
      Array.from({ length: 7 }, () => new Map());
    const hourBuckets: Record<string, number> = {};
    const sourceCounts = new Map<string, number>();
    const fuelCounts = new Map<string, number>();
    let liveFireCount = 0;
    let totalCookSec = 0;
    let probeCount = 0;
    let photoCount = 0;
    let weekendCount = 0;
    let outcomeTagged = 0;
    let outcomeWins = 0;
    let hottestSet: RecentCookLogEntry | null = null;
    let highestPeak: RecentCookLogEntry | null = null;
    let biggestCarry: RecentCookLogEntry | null = null;
    let longestCook: RecentCookLogEntry | null = null;
    const allRatings: number[] = [];

    for (const e of entries) {
      const d = new Date(e.made_at * 1000);
      const dow = d.getDay();
      weekdayCounts[dow] += 1;
      if (dow === 0 || dow === 6) weekendCount += 1;
      const tb = timeOfDayLabel(d.getHours());
      hourBuckets[tb] = (hourBuckets[tb] || 0) + 1;

      if (e.rating != null) allRatings.push(e.rating);
      if (e.combustion_csv) probeCount += 1;
      if (e.cook_photo) photoCount += 1;
      if (e.cook_duration_sec != null && e.cook_duration_sec > 0) {
        totalCookSec += e.cook_duration_sec;
        if (!longestCook || e.cook_duration_sec > (longestCook.cook_duration_sec ?? 0)) {
          longestCook = e;
        }
      }
      if (e.cook_source) {
        sourceCounts.set(e.cook_source, (sourceCounts.get(e.cook_source) || 0) + 1);
        if (isLiveFireCookSource(e.cook_source)) liveFireCount += 1;
      }
      if (e.fuel_setup) {
        fuelCounts.set(e.fuel_setup, (fuelCounts.get(e.fuel_setup) || 0) + 1);
      }
      if (e.outcome) {
        outcomeTagged += 1;
        if (e.outcome === 'Best Yet' || e.outcome === 'Spot On') outcomeWins += 1;
      }
      if (e.cook_temp_c != null && (!hottestSet || e.cook_temp_c > (hottestSet.cook_temp_c ?? -Infinity))) {
        hottestSet = e;
      }
      if (e.peak_temp_c != null && (!highestPeak || e.peak_temp_c > (highestPeak.peak_temp_c ?? -Infinity))) {
        highestPeak = e;
      }
      if (e.carryover_c != null && (!biggestCarry || e.carryover_c > (biggestCarry.carryover_c ?? -Infinity))) {
        biggestCarry = e;
      }
      if (e.recipe_id !== 'unassigned') {
        const cur = recipeCounts.get(e.recipe_id) || {
          id: e.recipe_id,
          title: e.recipe_title,
          count: 0,
          ratings: [],
        };
        cur.count += 1;
        if (e.rating != null) cur.ratings.push(e.rating);
        recipeCounts.set(e.recipe_id, cur);

        const dm = weekdayRecipes[dow];
        const dc = dm.get(e.recipe_id) || { id: e.recipe_id, title: e.recipe_title, count: 0 };
        dc.count += 1;
        dm.set(e.recipe_id, dc);
      }
    }

    const topDishes = Array.from(recipeCounts.values())
      .map((r) => ({
        ...r,
        avgRating: r.ratings.length ? r.ratings.reduce((a, b) => a + b, 0) / r.ratings.length : null,
      }))
      .sort((a, b) => b.count - a.count || (b.avgRating ?? 0) - (a.avgRating ?? 0))
      .slice(0, 5);

    const uniqueCount = recipeCounts.size;
    const repeatRatePct =
      assigned.length > 0 ? Math.round(((assigned.length - uniqueCount) / assigned.length) * 100) : 0;
    const avgRating = allRatings.length ? allRatings.reduce((a, b) => a + b, 0) / allRatings.length : null;
    const weekendPct = entries.length > 0 ? Math.round((weekendCount / entries.length) * 100) : 0;
    const outcomeWinRatePct = outcomeTagged > 0 ? Math.round((outcomeWins / outcomeTagged) * 100) : null;

    const topMethods = Array.from(sourceCounts.entries())
      .map(([source, count]) => ({ source, count }))
      .sort((a, b) => b.count - a.count || a.source.localeCompare(b.source))
      .slice(0, 4);

    const topFuel = Array.from(fuelCounts.entries()).sort((a, b) => b[1] - a[1])[0] || null;
    const maxWd = Math.max(...weekdayCounts);
    const busiestDayIdx = maxWd > 0 ? weekdayCounts.indexOf(maxWd) : null;
    const favTime = Object.entries(hourBuckets).sort((a, b) => b[1] - a[1])[0]?.[0] || null;

    const mealByDay = ORDERED_WEEKDAYS.map((dow) => {
      const top = Array.from(weekdayRecipes[dow].values()).sort((a, b) => b.count - a.count)[0] || null;
      return {
        dow,
        day: WEEKDAYS[dow],
        total: weekdayCounts[dow],
        topTitle: top?.title || null,
        topCount: top?.count || 0,
      };
    });

    const persona = computeChefPersona({
      totalCount: entries.length,
      uniqueCount,
      repeatRatePct,
      probeCount,
      weekendPct,
      topCookSource: topMethods[0]?.source || null,
      liveFireCount,
    });

    return {
      totalCount: entries.length,
      uniqueCount,
      totalCookHours: totalCookSec / 3600,
      longestStreak: longestStreakDays(entries),
      avgRating,
      probeCount,
      photoCount,
      weekendPct,
      weekdayPct: entries.length > 0 ? 100 - weekendPct : 0,
      outcomeWinRatePct,
      outcomeTagged,
      topDishes,
      topMethods,
      topFuel,
      busiestDay: busiestDayIdx != null ? WEEKDAYS[busiestDayIdx] : null,
      busiestDayCount: maxWd,
      favTime,
      mealByDay,
      hottestSet,
      highestPeak,
      biggestCarry,
      longestCook,
      persona,
    };
  }, [history, selectedYear]);

  const fmtTemp = (c: number | null | undefined) =>
    c == null || !Number.isFinite(c)
      ? '—'
      : `${(tempUnit === 'f' ? (c * 9) / 5 + 32 : c).toFixed(1)}°${tempUnit.toUpperCase()}`;

  const fmtDelta = (c: number | null | undefined) =>
    c == null || !Number.isFinite(c)
      ? '—'
      : `+${(tempUnit === 'f' ? (c * 9) / 5 : c).toFixed(1)}°${tempUnit.toUpperCase()}`;

  const labelYear = selectedYear === 'all' ? 'All Time' : selectedYear;

  const handleCopySummary = async () => {
    const lines = [
      `🔥 RustRecipes Kitchen Replay — ${labelYear}`,
      `Persona: ${replay.persona.title}`,
      `Cooks: ${replay.totalCount} (${replay.uniqueCount} unique recipes)`,
      replay.topDishes[0] ? `#1 Dish: ${replay.topDishes[0].title} (${replay.topDishes[0].count}×)` : null,
      replay.topMethods[0] ? `Top Method: ${replay.topMethods[0].source} (${replay.topMethods[0].count}×)` : null,
      replay.busiestDay ? `Busiest Day: ${replay.busiestDay} (${replay.busiestDayCount} cooks)` : null,
      replay.totalCookHours > 0 ? `Active Cook Time: ${replay.totalCookHours.toFixed(1)}h` : null,
      replay.outcomeWinRatePct != null ? `Nailed It Rate: ${replay.outcomeWinRatePct}%` : null,
      replay.avgRating != null ? `Avg Rating: ${replay.avgRating.toFixed(1)} ★` : null,
    ].filter(Boolean);
    try {
      await navigator.clipboard.writeText(lines.join('\n'));
      showToast('Kitchen Replay summary copied!');
    } catch {
      showToast('Could not copy summary.', { kind: 'error' });
    }
  };

  return (
    <div
      id="cook-year-review-modal"
      role="dialog"
      aria-modal="true"
      aria-label={`Kitchen Replay ${labelYear}`}
      onClick={onClose}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 2100,
        background: 'rgba(2, 6, 23, 0.85)',
        backdropFilter: 'blur(6px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '1rem',
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          width: 'min(95vw, 560px)',
          minHeight: 500,
          maxHeight: '90vh',
          borderRadius: 20,
          background: SLIDE_GRADIENTS[slideIdx],
          color: '#f8fafc',
          boxShadow: '0 30px 90px rgba(0, 0, 0, 0.65)',
          border: '1px solid rgba(255, 255, 255, 0.16)',
          display: 'grid',
          gridTemplateRows: 'auto 1fr auto',
          overflow: 'hidden',
          position: 'relative',
        }}
      >
        {/* Top Progress Bar + Controls */}
        <div style={{ padding: '0.9rem 1.1rem 0.5rem', display: 'grid', gap: '0.65rem' }}>
          <div style={{ display: 'grid', gridTemplateColumns: `repeat(${SLIDE_COUNT}, 1fr)`, gap: 5 }}>
            {Array.from({ length: SLIDE_COUNT }).map((_, i) => (
              <button
                key={i}
                type="button"
                aria-label={`Go to slide ${i + 1}`}
                onClick={() => setSlideIdx(i)}
                style={{
                  height: 4,
                  borderRadius: 999,
                  border: 'none',
                  padding: 0,
                  cursor: 'pointer',
                  background: i <= slideIdx ? '#fbbf24' : 'rgba(255, 255, 255, 0.25)',
                }}
              />
            ))}
          </div>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <Sparkles size={15} style={{ color: '#fbbf24' }} />
              <span style={{ fontSize: '0.74rem', fontWeight: 800, letterSpacing: '0.09em', textTransform: 'uppercase', opacity: 0.9 }}>
                Kitchen Replay
              </span>
              <select
                aria-label="Replay year"
                value={selectedYear}
                onChange={(e) => {
                  setSelectedYear(e.target.value);
                  setSlideIdx(0);
                }}
                style={{
                  background: 'rgba(15, 23, 42, 0.45)',
                  color: '#f8fafc',
                  border: '1px solid rgba(255,255,255,0.28)',
                  borderRadius: 999,
                  fontSize: '0.74rem',
                  fontWeight: 700,
                  padding: '0.15rem 0.55rem',
                }}
              >
                {availableYears.map((y) => (
                  <option key={y} value={String(y)} style={{ color: '#0f172a' }}>{y}</option>
                ))}
                <option value="all" style={{ color: '#0f172a' }}>All Time</option>
              </select>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close Year in Review"
              style={{
                background: 'rgba(255,255,255,0.14)',
                border: '1px solid rgba(255,255,255,0.2)',
                color: '#f8fafc',
                borderRadius: 999,
                width: 30,
                height: 30,
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                cursor: 'pointer',
              }}
            >
              <X size={16} />
            </button>
          </div>
        </div>

        {/* Slide Body */}
        <div style={{ padding: '0.75rem 1.35rem 1rem', overflowY: 'auto', display: 'flex', flexDirection: 'column', justifyContent: 'center', gap: '0.9rem' }}>
          {slideIdx === 0 && (
            <div style={{ textAlign: 'center', display: 'grid', gap: '0.85rem', justifyItems: 'center' }}>
              <div style={{ fontSize: '0.8rem', fontWeight: 700, letterSpacing: '0.12em', textTransform: 'uppercase', color: '#fde68a' }}>
                {labelYear} In Your Kitchen
              </div>
              <div style={{ fontSize: '4.1rem', fontWeight: 900, lineHeight: 1, letterSpacing: '-0.03em', fontVariantNumeric: 'tabular-nums' }}>
                {replay.totalCount}
              </div>
              <div style={{ fontSize: '1.15rem', fontWeight: 700, opacity: 0.95 }}>
                {replay.totalCount === 1 ? 'cook logged' : 'cooks logged'} across {replay.uniqueCount} unique {replay.uniqueCount === 1 ? 'recipe' : 'recipes'}
              </div>
              <div
                style={{
                  marginTop: '0.35rem',
                  padding: '0.75rem 1.2rem',
                  borderRadius: 14,
                  background: 'rgba(15, 23, 42, 0.38)',
                  border: '1px solid rgba(255, 255, 255, 0.2)',
                  display: 'grid',
                  gap: 4,
                }}
              >
                <div style={{ fontSize: '0.68rem', textTransform: 'uppercase', letterSpacing: '0.09em', color: '#fcd34d', fontWeight: 700 }}>
                  Your Chef Persona
                </div>
                <div style={{ fontSize: '1.35rem', fontWeight: 800, color: replay.persona.color }}>
                  {replay.persona.title}
                </div>
                <div style={{ fontSize: '0.84rem', opacity: 0.88 }}>{replay.persona.subtitle}</div>
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem', justifyContent: 'center', fontSize: '0.78rem' }}>
                {replay.longestStreak > 0 && (
                  <span style={{ padding: '0.25rem 0.65rem', borderRadius: 999, background: 'rgba(255,255,255,0.14)' }}>
                    {replay.longestStreak}d best streak
                  </span>
                )}
                {replay.avgRating != null && (
                  <span style={{ padding: '0.25rem 0.65rem', borderRadius: 999, background: 'rgba(255,255,255,0.14)' }}>
                    {replay.avgRating.toFixed(1)} ★ avg rating
                  </span>
                )}
                {replay.photoCount > 0 && (
                  <span style={{ padding: '0.25rem 0.65rem', borderRadius: 999, background: 'rgba(255,255,255,0.14)' }}>
                    {replay.photoCount} cook photos
                  </span>
                )}
              </div>
            </div>
          )}

          {slideIdx === 1 && (
            <div style={{ display: 'grid', gap: '0.85rem' }}>
              <div style={{ textAlign: 'center' }}>
                <div style={{ fontSize: '0.74rem', textTransform: 'uppercase', letterSpacing: '0.1em', color: '#fde68a', fontWeight: 700 }}>
                  Your Signature Dishes
                </div>
                <h3 style={{ margin: '0.25rem 0 0', fontSize: '1.45rem', fontWeight: 800 }}>
                  {replay.topDishes[0] ? replay.topDishes[0].title : 'No ranked dishes yet'}
                </h3>
              </div>
              {replay.topDishes.length > 0 ? (
                <div style={{ display: 'grid', gap: '0.5rem' }}>
                  {replay.topDishes.map((dish, idx) => {
                    const rec = recipeMap.get(dish.id);
                    const thumb = rec?.image ? resolveMediaUrl(rec.image) : null;
                    return (
                      <button
                        key={dish.id}
                        type="button"
                        onClick={() => {
                          onClose();
                          onSelectRecipe(dish.id);
                        }}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: '0.7rem',
                          padding: '0.55rem 0.75rem',
                          borderRadius: 12,
                          border: idx === 0 ? '1px solid rgba(251, 191, 36, 0.55)' : '1px solid rgba(255,255,255,0.14)',
                          background: idx === 0 ? 'rgba(251, 191, 36, 0.16)' : 'rgba(15, 23, 42, 0.34)',
                          color: '#f8fafc',
                          cursor: 'pointer',
                          textAlign: 'left',
                        }}
                      >
                        <span style={{ fontWeight: 900, fontSize: '1rem', color: idx === 0 ? '#fbbf24' : 'rgba(255,255,255,0.65)', width: 22 }}>
                          #{idx + 1}
                        </span>
                        <span style={{ width: 38, height: 38, borderRadius: 8, overflow: 'hidden', background: 'rgba(255,255,255,0.1)', flexShrink: 0, display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}>
                          {thumb ? <img src={thumb} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} /> : <UtensilsCrossed size={16} />}
                        </span>
                        <span style={{ flex: 1, minWidth: 0, fontWeight: 700, fontSize: '0.92rem', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {dish.title}
                        </span>
                        <span style={{ fontSize: '0.82rem', fontWeight: 800, color: '#fde68a', fontVariantNumeric: 'tabular-nums' }}>
                          {dish.count}×
                        </span>
                      </button>
                    );
                  })}
                </div>
              ) : (
                <div style={{ textAlign: 'center', opacity: 0.8, fontSize: '0.9rem' }}>
                  Cook a few recipes to build your Top 5 leaderboard.
                </div>
              )}
            </div>
          )}

          {slideIdx === 2 && (
            <div style={{ display: 'grid', gap: '0.85rem' }}>
              <div style={{ textAlign: 'center' }}>
                <div style={{ fontSize: '0.74rem', textTransform: 'uppercase', letterSpacing: '0.1em', color: '#7dd3fc', fontWeight: 700, display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                  <Calendar size={13} /> Weekly Rhythm
                </div>
                <h3 style={{ margin: '0.25rem 0 0', fontSize: '1.38rem', fontWeight: 800 }}>
                  {replay.busiestDay ? `${replay.busiestDay} is your big cook day` : 'Most Cooked Meal by Day'}
                </h3>
                <div style={{ fontSize: '0.82rem', opacity: 0.86, marginTop: 4 }}>
                  {replay.weekdayPct}% Weekdays · {replay.weekendPct}% Weekends
                  {replay.favTime ? ` · Peak: ${replay.favTime}` : ''}
                </div>
              </div>
              <div style={{ display: 'grid', gap: '0.35rem' }}>
                {replay.mealByDay.map((d) => (
                  <div
                    key={d.day}
                    style={{
                      display: 'grid',
                      gridTemplateColumns: '42px 1fr auto',
                      alignItems: 'center',
                      gap: '0.6rem',
                      padding: '0.42rem 0.65rem',
                      borderRadius: 10,
                      background: d.day === replay.busiestDay ? 'rgba(56, 189, 248, 0.2)' : 'rgba(15, 23, 42, 0.32)',
                      border: d.day === replay.busiestDay ? '1px solid rgba(125, 211, 252, 0.45)' : '1px solid rgba(255,255,255,0.1)',
                      fontSize: '0.82rem',
                    }}
                  >
                    <span style={{ fontWeight: 800, color: d.day === replay.busiestDay ? '#7dd3fc' : 'rgba(255,255,255,0.8)' }}>
                      {d.day}
                    </span>
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', opacity: d.topTitle ? 0.95 : 0.45 }}>
                      {d.topTitle || 'No cooks yet'}
                    </span>
                    <span style={{ fontVariantNumeric: 'tabular-nums', fontWeight: 700, opacity: 0.85, fontSize: '0.76rem' }}>
                      {d.total > 0 ? `${d.total} cook${d.total === 1 ? '' : 's'}` : '—'}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {slideIdx === 3 && (
            <div style={{ display: 'grid', gap: '0.9rem' }}>
              <div style={{ textAlign: 'center' }}>
                <div style={{ fontSize: '0.74rem', textTransform: 'uppercase', letterSpacing: '0.1em', color: '#fdba74', fontWeight: 700, display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                  <Flame size={13} /> Heat, Fire &amp; Technique
                </div>
                <h3 style={{ margin: '0.25rem 0 0', fontSize: '1.4rem', fontWeight: 800 }}>
                  {replay.topMethods[0] ? `${replay.topMethods[0].source} ruled your kitchen` : 'Track your cook methods'}
                </h3>
              </div>
              {replay.topMethods.length > 0 && (
                <div style={{ display: 'grid', gap: '0.45rem' }}>
                  {replay.topMethods.map((m) => {
                    const max = replay.topMethods[0].count;
                    const pct = Math.max(12, Math.round((m.count / max) * 100));
                    const st = getCookSourceStyle(m.source);
                    return (
                      <div key={m.source} style={{ display: 'grid', gap: 4 }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.84rem', fontWeight: 700 }}>
                          <span>{m.source}</span>
                          <span style={{ fontVariantNumeric: 'tabular-nums', color: '#fde68a' }}>{m.count}×</span>
                        </div>
                        <div style={{ height: 10, borderRadius: 999, background: 'rgba(255,255,255,0.14)', overflow: 'hidden' }}>
                          <div style={{ width: `${pct}%`, height: '100%', borderRadius: 999, background: st.color }} />
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.6rem' }}>
                <div style={{ padding: '0.75rem', borderRadius: 12, background: 'rgba(15, 23, 42, 0.36)', border: '1px solid rgba(255,255,255,0.14)' }}>
                  <div style={{ fontSize: '0.68rem', textTransform: 'uppercase', letterSpacing: '0.07em', opacity: 0.72 }}>Hottest Set Temp</div>
                  <div style={{ fontSize: '1.25rem', fontWeight: 800, color: '#fdba74', marginTop: 3, fontVariantNumeric: 'tabular-nums' }}>
                    {replay.hottestSet?.cook_temp_c != null ? formatCookTemp(replay.hottestSet.cook_temp_c, tempUnit) : '—'}
                  </div>
                  {replay.hottestSet && (
                    <div style={{ fontSize: '0.72rem', opacity: 0.8, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {replay.hottestSet.recipe_title}
                    </div>
                  )}
                </div>
                <div style={{ padding: '0.75rem', borderRadius: 12, background: 'rgba(15, 23, 42, 0.36)', border: '1px solid rgba(255,255,255,0.14)' }}>
                  <div style={{ fontSize: '0.68rem', textTransform: 'uppercase', letterSpacing: '0.07em', opacity: 0.72 }}>Favorite Fuel / Smoke</div>
                  <div style={{ fontSize: '1.08rem', fontWeight: 800, color: '#fcd34d', marginTop: 3 }}>
                    {replay.topFuel ? replay.topFuel[0] : '—'}
                  </div>
                  {replay.topFuel && (
                    <div style={{ fontSize: '0.72rem', opacity: 0.8 }}>Used {replay.topFuel[1]}×</div>
                  )}
                </div>
              </div>
            </div>
          )}

          {slideIdx === 4 && (
            <div style={{ display: 'grid', gap: '0.9rem' }}>
              <div style={{ textAlign: 'center' }}>
                <div style={{ fontSize: '0.74rem', textTransform: 'uppercase', letterSpacing: '0.1em', color: '#6ee7b7', fontWeight: 700, display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                  <Thermometer size={13} /> Probe &amp; Precision Records
                </div>
                <h3 style={{ margin: '0.25rem 0 0', fontSize: '1.4rem', fontWeight: 800 }}>
                  {replay.totalCookHours > 0 ? `${replay.totalCookHours.toFixed(1)} hours on the clock` : 'Your Personal Bests'}
                </h3>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.65rem', fontVariantNumeric: 'tabular-nums' }}>
                <div style={{ padding: '0.8rem', borderRadius: 12, background: 'rgba(15, 23, 42, 0.36)', border: '1px solid rgba(255,255,255,0.14)' }}>
                  <div style={{ fontSize: '0.68rem', textTransform: 'uppercase', opacity: 0.75 }}>Highest Peak Core</div>
                  <div style={{ fontSize: '1.35rem', fontWeight: 800, color: '#fca5a5', marginTop: 2 }}>
                    {fmtTemp(replay.highestPeak?.peak_temp_c)}
                  </div>
                  <div style={{ fontSize: '0.72rem', opacity: 0.8, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {replay.highestPeak?.recipe_title || 'No probe cooks yet'}
                  </div>
                </div>
                <div style={{ padding: '0.8rem', borderRadius: 12, background: 'rgba(15, 23, 42, 0.36)', border: '1px solid rgba(255,255,255,0.14)' }}>
                  <div style={{ fontSize: '0.68rem', textTransform: 'uppercase', opacity: 0.75 }}>Biggest Carryover</div>
                  <div style={{ fontSize: '1.35rem', fontWeight: 800, color: '#6ee7b7', marginTop: 2 }}>
                    {fmtDelta(replay.biggestCarry?.carryover_c)}
                  </div>
                  <div style={{ fontSize: '0.72rem', opacity: 0.8, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {replay.biggestCarry?.recipe_title || '—'}
                  </div>
                </div>
                <div style={{ padding: '0.8rem', borderRadius: 12, background: 'rgba(15, 23, 42, 0.36)', border: '1px solid rgba(255,255,255,0.14)' }}>
                  <div style={{ fontSize: '0.68rem', textTransform: 'uppercase', opacity: 0.75, display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                    <Clock size={11} /> Longest Cook
                  </div>
                  <div style={{ fontSize: '1.35rem', fontWeight: 800, color: '#93c5fd', marginTop: 2 }}>
                    {replay.longestCook?.cook_duration_sec ? formatDurationCompact(replay.longestCook.cook_duration_sec) : '—'}
                  </div>
                  <div style={{ fontSize: '0.72rem', opacity: 0.8, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {replay.longestCook?.recipe_title || '—'}
                  </div>
                </div>
                <div style={{ padding: '0.8rem', borderRadius: 12, background: 'rgba(15, 23, 42, 0.36)', border: '1px solid rgba(255,255,255,0.14)' }}>
                  <div style={{ fontSize: '0.68rem', textTransform: 'uppercase', opacity: 0.75, display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                    <Award size={11} /> Nailed It Rate
                  </div>
                  <div style={{ fontSize: '1.35rem', fontWeight: 800, color: '#fde047', marginTop: 2 }}>
                    {replay.outcomeWinRatePct != null ? `${replay.outcomeWinRatePct}%` : '—'}
                  </div>
                  <div style={{ fontSize: '0.72rem', opacity: 0.8 }}>
                    {replay.outcomeTagged > 0 ? 'Best Yet / Spot On' : 'Tag outcomes to track'}
                  </div>
                </div>
              </div>
            </div>
          )}

          {slideIdx === 5 && (
            <div style={{ display: 'grid', gap: '0.85rem', textAlign: 'center' }}>
              <div style={{ fontSize: '0.74rem', textTransform: 'uppercase', letterSpacing: '0.12em', color: '#fde68a', fontWeight: 800 }}>
                RustRecipes Replay · {labelYear}
              </div>
              <div
                style={{
                  padding: '1.1rem',
                  borderRadius: 16,
                  background: 'rgba(15, 23, 42, 0.48)',
                  border: '1px solid rgba(255, 255, 255, 0.22)',
                  display: 'grid',
                  gap: '0.65rem',
                  textAlign: 'left',
                }}
              >
                <div style={{ fontSize: '1.25rem', fontWeight: 900, color: replay.persona.color }}>
                  {replay.persona.title}
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.5rem', fontSize: '0.84rem', fontVariantNumeric: 'tabular-nums' }}>
                  <div><div style={{ opacity: 0.65, fontSize: '0.68rem', textTransform: 'uppercase' }}>Cooks</div><strong>{replay.totalCount}</strong></div>
                  <div><div style={{ opacity: 0.65, fontSize: '0.68rem', textTransform: 'uppercase' }}>Unique Recipes</div><strong>{replay.uniqueCount}</strong></div>
                  <div><div style={{ opacity: 0.65, fontSize: '0.68rem', textTransform: 'uppercase' }}>#1 Dish</div><strong>{replay.topDishes[0]?.title || '—'}</strong></div>
                  <div><div style={{ opacity: 0.65, fontSize: '0.68rem', textTransform: 'uppercase' }}>Top Method</div><strong>{replay.topMethods[0]?.source || '—'}</strong></div>
                  <div><div style={{ opacity: 0.65, fontSize: '0.68rem', textTransform: 'uppercase' }}>Busiest Day</div><strong>{replay.busiestDay || '—'}</strong></div>
                  <div><div style={{ opacity: 0.65, fontSize: '0.68rem', textTransform: 'uppercase' }}>Avg Rating</div><strong>{replay.avgRating != null ? `${replay.avgRating.toFixed(1)} ★` : '—'}</strong></div>
                </div>
              </div>
              <button
                type="button"
                id="year-review-copy-btn"
                onClick={handleCopySummary}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 7,
                  padding: '0.65rem 1.2rem',
                  borderRadius: 999,
                  border: 'none',
                  background: '#fbbf24',
                  color: '#0f172a',
                  fontWeight: 800,
                  fontSize: '0.88rem',
                  cursor: 'pointer',
                  justifySelf: 'center',
                }}
              >
                <Copy size={15} /> Copy Summary
              </button>
            </div>
          )}
        </div>

        {/* Navigation Footer */}
        <div
          style={{
            padding: '0.75rem 1.1rem',
            borderTop: '1px solid rgba(255, 255, 255, 0.14)',
            background: 'rgba(15, 23, 42, 0.28)',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
          }}
        >
          <button
            type="button"
            disabled={slideIdx === 0}
            onClick={() => setSlideIdx((s) => Math.max(0, s - 1))}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              padding: '0.4rem 0.75rem',
              borderRadius: 999,
              border: '1px solid rgba(255,255,255,0.22)',
              background: 'rgba(255,255,255,0.1)',
              color: '#f8fafc',
              cursor: slideIdx === 0 ? 'default' : 'pointer',
              opacity: slideIdx === 0 ? 0.4 : 1,
              fontSize: '0.82rem',
              fontWeight: 600,
            }}
          >
            <ChevronLeft size={15} /> Previous
          </button>
          <span style={{ fontSize: '0.74rem', opacity: 0.75, fontVariantNumeric: 'tabular-nums' }}>
            {slideIdx + 1} / {SLIDE_COUNT}
          </span>
          <button
            type="button"
            onClick={() => (slideIdx === SLIDE_COUNT - 1 ? onClose() : setSlideIdx((s) => s + 1))}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              padding: '0.4rem 0.85rem',
              borderRadius: 999,
              border: 'none',
              background: slideIdx === SLIDE_COUNT - 1 ? '#fbbf24' : 'rgba(255,255,255,0.22)',
              color: slideIdx === SLIDE_COUNT - 1 ? '#0f172a' : '#f8fafc',
              cursor: 'pointer',
              fontSize: '0.82rem',
              fontWeight: 700,
            }}
          >
            {slideIdx === SLIDE_COUNT - 1 ? 'Done' : <>Next <ChevronRight size={15} /></>}
          </button>
        </div>
      </div>
    </div>
  );
};
