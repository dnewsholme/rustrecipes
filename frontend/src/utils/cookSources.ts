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
