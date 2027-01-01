export interface CookSourceGroup {
  label: string;
  options: string[];
}

export const COOK_SOURCE_GROUPS: CookSourceGroup[] = [
  {
    label: 'Oven & Baking',
    options: [
      'Convection Oven',
      'Conventional Oven',
      'Pizza Oven',
      'Combi / Steam Oven',
      'Grill / Broiler',
    ],
  },
  {
    label: 'Fry & Stovetop',
    options: [
      'Air Fryer',
      'Pan Fry',
      'Deep Fry',
      'Hob / Stovetop',
      'Induction',
      'Wok / Stir-Fry',
      'Cast Iron',
    ],
  },
  {
    label: 'BBQ & Live Fire',
    options: ['Charcoal BBQ', 'Gas BBQ', 'Smoker', 'Pellet Grill', 'Kamado'],
  },
  {
    label: 'Precision & Slow',
    options: ['Sous Vide', 'Slow Cooker', 'Pressure Cooker', 'Steamer', 'Microwave'],
  },
];

export interface CookSourceBadgeStyle {
  bg: string;
  border: string;
  color: string;
}

export function getCookSourceStyle(source?: string | null): CookSourceBadgeStyle {
  const s = (source || '').toLowerCase();
  if (/bbq|smoker|kamado|pellet|charcoal|pizza|grill|broiler/.test(s)) {
    return {
      bg: 'rgba(249, 115, 22, 0.14)',
      border: 'rgba(249, 115, 22, 0.35)',
      color: '#f97316',
    };
  }
  if (/oven/.test(s)) {
    return {
      bg: 'rgba(245, 158, 11, 0.14)',
      border: 'rgba(245, 158, 11, 0.35)',
      color: '#f59e0b',
    };
  }
  if (/air fryer|pressure cooker/.test(s)) {
    return {
      bg: 'rgba(139, 92, 246, 0.14)',
      border: 'rgba(139, 92, 246, 0.35)',
      color: '#a78bfa',
    };
  }
  if (/sous vide|steam|slow cooker/.test(s)) {
    return {
      bg: 'rgba(6, 182, 212, 0.14)',
      border: 'rgba(6, 182, 212, 0.35)',
      color: '#22d3ee',
    };
  }
  if (/pan|deep fry|hob|stovetop|induction|wok|cast iron/.test(s)) {
    return {
      bg: 'rgba(16, 185, 129, 0.14)',
      border: 'rgba(16, 185, 129, 0.35)',
      color: '#10b981',
    };
  }
  return {
    bg: 'rgba(148, 163, 184, 0.14)',
    border: 'rgba(148, 163, 184, 0.3)',
    color: 'var(--text-secondary)',
  };
}

export function formatCookTemp(tempC: number | null | undefined, unit: 'c' | 'f'): string {
  if (tempC == null || !Number.isFinite(tempC)) return '';
  const val = unit === 'f' ? (tempC * 9) / 5 + 32 : tempC;
  const rounded = Math.round(val * 10) / 10;
  const formatted = Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
  return `${formatted}°${unit.toUpperCase()}`;
}

export function parseCookTempToC(raw: string, unit: 'c' | 'f'): { value: number | null; error?: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { value: null };
  const parsed = Number.parseFloat(trimmed);
  if (!Number.isFinite(parsed)) {
    return { value: null, error: 'Enter a valid cook temperature.' };
  }
  const cVal = unit === 'f' ? ((parsed - 32) * 5) / 9 : parsed;
  const rounded = Math.round(cVal * 10) / 10;
  if (rounded < 0 || rounded > 600) {
    return { value: null, error: 'Cook temperature must be between 0 and 600 °C.' };
  }
  return { value: rounded };
}

export function formatCookTempForInput(tempC: number | null | undefined, unit: 'c' | 'f'): string {
  if (tempC == null || !Number.isFinite(tempC)) return '';
  const val = unit === 'f' ? (tempC * 9) / 5 + 32 : tempC;
  const rounded = Math.round(val * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

export const COOK_OUTCOMES = [
  'Best Yet',
  'Spot On',
  'Slightly Under',
  'Slightly Over',
  'Too Dry',
  'Needs Tweaking',
] as const;

export function getOutcomeStyle(outcome?: string | null): CookSourceBadgeStyle {
  const s = (outcome || '').toLowerCase();
  if (s === 'best yet') {
    return {
      bg: 'rgba(245, 158, 11, 0.16)',
      border: 'rgba(245, 158, 11, 0.42)',
      color: '#f59e0b',
    };
  }
  if (s === 'spot on') {
    return {
      bg: 'rgba(16, 185, 129, 0.14)',
      border: 'rgba(16, 185, 129, 0.38)',
      color: '#10b981',
    };
  }
  if (s === 'slightly under') {
    return {
      bg: 'rgba(59, 130, 246, 0.14)',
      border: 'rgba(59, 130, 246, 0.38)',
      color: '#60a5fa',
    };
  }
  if (s === 'slightly over') {
    return {
      bg: 'rgba(249, 115, 22, 0.14)',
      border: 'rgba(249, 115, 22, 0.38)',
      color: '#f97316',
    };
  }
  if (s === 'too dry') {
    return {
      bg: 'rgba(239, 68, 68, 0.14)',
      border: 'rgba(239, 68, 68, 0.38)',
      color: '#ef4444',
    };
  }
  if (s === 'needs tweaking') {
    return {
      bg: 'rgba(168, 85, 247, 0.14)',
      border: 'rgba(168, 85, 247, 0.38)',
      color: '#c084fc',
    };
  }
  return {
    bg: 'rgba(148, 163, 184, 0.14)',
    border: 'rgba(148, 163, 184, 0.3)',
    color: 'var(--text-secondary)',
  };
}

export function isLiveFireCookSource(source?: string | null): boolean {
  return /bbq|smoker|kamado|pellet|charcoal|pizza|grill|broiler/i.test(source || '');
}

export function formatDurationCompact(sec?: number | null): string {
  if (sec == null || !Number.isFinite(sec) || sec <= 0) return '';
  const totalMin = Math.round(sec / 60);
  if (totalMin < 1) return '<1m';
  if (totalMin < 60) return `${totalMin}m`;
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  return m === 0 ? `${h}h` : `${h}h ${m}m`;
}

export function parseDurationMinutesToSec(raw: string): { value: number | null; error?: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { value: null };
  const parsed = Number.parseFloat(trimmed);
  if (!Number.isFinite(parsed)) {
    return { value: null, error: 'Enter a valid cook duration in minutes.' };
  }
  if (parsed <= 0) return { value: null };
  if (parsed > 10080) {
    return { value: null, error: 'Cook duration must be 10,080 minutes (7 days) or less.' };
  }
  return { value: Math.round(parsed * 60) };
}
