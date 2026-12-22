import { useEffect, useState } from 'react';

export type ToggleableSection =
  | 'meal_plan'
  | 'shopping'
  | 'temps'
  | 'combustion'
  | 'history';

export const TOGGLEABLE_SECTIONS: Array<{
  key: ToggleableSection;
  label: string;
  description: string;
}> = [
  { key: 'meal_plan', label: 'Meal Plan', description: 'Weekly meal planner & schedule' },
  { key: 'shopping', label: 'Shopping List', description: 'Combined ingredient shopping list' },
  { key: 'temps', label: 'Cooking Temps', description: 'Meat doneness & USDA Log 7 guide' },
  { key: 'combustion', label: 'Combustion Probe', description: 'Live BLE thermometer & probe logs' },
  { key: 'history', label: 'Cooking History', description: 'Past cooks, ratings, and fun insights' },
];

const STORAGE_KEY = 'hidden_sections';
const EVENT_NAME = 'hidden-sections-change';

export function getHiddenSections(): Set<ToggleableSection> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return new Set();
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return new Set();
    return new Set(arr.filter((v): v is ToggleableSection => typeof v === 'string'));
  } catch {
    return new Set();
  }
}

export function setSectionHidden(key: ToggleableSection, hidden: boolean): void {
  const next = getHiddenSections();
  if (hidden) {
    next.add(key);
  } else {
    next.delete(key);
  }
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(Array.from(next)));
  } catch {}
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(EVENT_NAME));
  }
}

export function useHiddenSections(): Set<ToggleableSection> {
  const [hidden, setHidden] = useState<Set<ToggleableSection>>(() => getHiddenSections());

  useEffect(() => {
    const sync = () => setHidden(getHiddenSections());
    window.addEventListener(EVENT_NAME, sync);
    window.addEventListener('storage', sync);
    return () => {
      window.removeEventListener(EVENT_NAME, sync);
      window.removeEventListener('storage', sync);
    };
  }, []);

  return hidden;
}
