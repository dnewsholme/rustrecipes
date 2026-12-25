import { useEffect, useState } from 'react';
import type { UserPreferences } from '../types';

export type ToggleableSection =
  | 'meal_plan'
  | 'shopping'
  | 'temps'
  | 'combustion'
  | 'history';

export const TOGGLEABLE_SECTIONS: Array<{
  key: ToggleableSection;
  label: string;
  shortLabel: string;
  description: string;
}> = [
  { key: 'meal_plan', label: 'Meal Plan', shortLabel: 'Plan', description: 'Weekly meal planner & schedule' },
  { key: 'shopping', label: 'Shopping List', shortLabel: 'Shop', description: 'Combined ingredient shopping list' },
  { key: 'temps', label: 'Cooking Temps', shortLabel: 'Temps', description: 'Meat doneness & USDA Log 7 guide' },
  { key: 'combustion', label: 'Combustion Probe', shortLabel: 'Probe', description: 'Live BLE thermometer & probe logs' },
  { key: 'history', label: 'Cooking History', shortLabel: 'History', description: 'Past cooks, ratings, and fun insights' },
];

const STORAGE_KEY = 'hidden_sections';
const ORDER_STORAGE_KEY = 'section_order';
const MOBILE_NAV_STORAGE_KEY = 'mobile_nav_items';
const EVENT_NAME = 'hidden-sections-change';

export const DEFAULT_SECTION_ORDER: ToggleableSection[] = TOGGLEABLE_SECTIONS.map((s) => s.key);
export const DEFAULT_MOBILE_NAV_ITEMS: ToggleableSection[] = ['meal_plan', 'shopping', 'combustion'];

function isValidKey(v: unknown): v is ToggleableSection {
  return typeof v === 'string' && DEFAULT_SECTION_ORDER.includes(v as ToggleableSection);
}

function emitChange(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(EVENT_NAME));
  }
}

export function getHiddenSections(): Set<ToggleableSection> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return new Set();
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return new Set();
    return new Set(arr.filter(isValidKey));
  } catch {
    return new Set();
  }
}

export function setSectionHidden(key: ToggleableSection, hidden: boolean): void {
  const next = getHiddenSections();
  if (hidden) next.add(key);
  else next.delete(key);
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(Array.from(next)));
  } catch {}
  emitChange();
}

export function getSectionOrder(): ToggleableSection[] {
  try {
    const raw = localStorage.getItem(ORDER_STORAGE_KEY);
    if (!raw) return [...DEFAULT_SECTION_ORDER];
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return [...DEFAULT_SECTION_ORDER];
    const valid = arr.filter(isValidKey);
    for (const k of DEFAULT_SECTION_ORDER) {
      if (!valid.includes(k)) valid.push(k);
    }
    return valid;
  } catch {
    return [...DEFAULT_SECTION_ORDER];
  }
}

export function setSectionOrder(order: ToggleableSection[]): void {
  const valid = order.filter(isValidKey);
  for (const k of DEFAULT_SECTION_ORDER) {
    if (!valid.includes(k)) valid.push(k);
  }
  try {
    localStorage.setItem(ORDER_STORAGE_KEY, JSON.stringify(valid));
  } catch {}
  emitChange();
}

export function moveSection(key: ToggleableSection, dir: -1 | 1): void {
  const order = getSectionOrder();
  const idx = order.indexOf(key);
  const nextIdx = idx + dir;
  if (idx < 0 || nextIdx < 0 || nextIdx >= order.length) return;
  const copy = [...order];
  [copy[idx], copy[nextIdx]] = [copy[nextIdx], copy[idx]];
  setSectionOrder(copy);
}

export function reorderSection(fromKey: ToggleableSection, toKey: ToggleableSection): void {
  if (fromKey === toKey) return;
  const order = getSectionOrder();
  const fromIdx = order.indexOf(fromKey);
  const toIdx = order.indexOf(toKey);
  if (fromIdx < 0 || toIdx < 0) return;
  const copy = [...order];
  const [moved] = copy.splice(fromIdx, 1);
  copy.splice(toIdx, 0, moved);
  setSectionOrder(copy);
}

export function getMobileNavItems(): ToggleableSection[] {
  try {
    const raw = localStorage.getItem(MOBILE_NAV_STORAGE_KEY);
    if (!raw) return [...DEFAULT_MOBILE_NAV_ITEMS];
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return [...DEFAULT_MOBILE_NAV_ITEMS];
    const valid = arr.filter(isValidKey);
    return valid.length > 0 ? valid.slice(0, 3) : [...DEFAULT_MOBILE_NAV_ITEMS];
  } catch {
    return [...DEFAULT_MOBILE_NAV_ITEMS];
  }
}

export function toggleMobileNavItem(key: ToggleableSection): void {
  const cur = getMobileNavItems();
  let next: ToggleableSection[];
  if (cur.includes(key)) {
    if (cur.length <= 1) return; // keep at least 1 shortcut
    next = cur.filter((k) => k !== key);
  } else {
    next = cur.length >= 3 ? [...cur.slice(1), key] : [...cur, key];
  }
  try {
    localStorage.setItem(MOBILE_NAV_STORAGE_KEY, JSON.stringify(next));
  } catch {}
  emitChange();
}

export function resetSectionsLayout(): void {
  try {
    localStorage.removeItem(STORAGE_KEY);
    localStorage.removeItem(ORDER_STORAGE_KEY);
    localStorage.removeItem(MOBILE_NAV_STORAGE_KEY);
  } catch {}
  emitChange();
}

export function serializeLayoutPrefs(): {
  hidden_sections: string;
  section_order: string;
  mobile_nav_items: string;
} {
  return {
    hidden_sections: Array.from(getHiddenSections()).join(','),
    section_order: getSectionOrder().join(','),
    mobile_nav_items: getMobileNavItems().join(','),
  };
}

export function hydrateLayoutFromPreferences(prefs?: Partial<UserPreferences> | null): void {
  if (!prefs) return;
  let changed = false;
  if (typeof prefs.hidden_sections === 'string') {
    const items = prefs.hidden_sections.split(',').map((s) => s.trim()).filter(isValidKey);
    if (items.length > 0 || prefs.hidden_sections === '') {
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(items));
        changed = true;
      } catch {}
    }
  }
  if (typeof prefs.section_order === 'string' && prefs.section_order.trim() !== '') {
    const items = prefs.section_order.split(',').map((s) => s.trim()).filter(isValidKey);
    if (items.length > 0) {
      for (const k of DEFAULT_SECTION_ORDER) {
        if (!items.includes(k)) items.push(k);
      }
      try {
        localStorage.setItem(ORDER_STORAGE_KEY, JSON.stringify(items));
        changed = true;
      } catch {}
    }
  }
  if (typeof prefs.mobile_nav_items === 'string' && prefs.mobile_nav_items.trim() !== '') {
    const items = prefs.mobile_nav_items.split(',').map((s) => s.trim()).filter(isValidKey);
    if (items.length > 0) {
      try {
        localStorage.setItem(MOBILE_NAV_STORAGE_KEY, JSON.stringify(items.slice(0, 3)));
        changed = true;
      } catch {}
    }
  }
  if (changed) emitChange();
}

export function computeMobileNavigation(
  sectionOrder: ToggleableSection[],
  hiddenSections: Set<ToggleableSection>,
  mobileNavItems: ToggleableSection[]
): {
  bottomBarItems: ToggleableSection[];
  overflowMenuItems: ToggleableSection[];
} {
  const visibleOrdered = sectionOrder.filter((k) => !hiddenSections.has(k));
  const bottomBarItems = visibleOrdered
    .filter((k) => mobileNavItems.includes(k))
    .slice(0, 3);
  const overflowMenuItems = visibleOrdered.filter((k) => !bottomBarItems.includes(k));
  return { bottomBarItems, overflowMenuItems };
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

export function useSectionOrder(): ToggleableSection[] {
  const [order, setOrder] = useState<ToggleableSection[]>(() => getSectionOrder());
  useEffect(() => {
    const sync = () => setOrder(getSectionOrder());
    window.addEventListener(EVENT_NAME, sync);
    window.addEventListener('storage', sync);
    return () => {
      window.removeEventListener(EVENT_NAME, sync);
      window.removeEventListener('storage', sync);
    };
  }, []);
  return order;
}

export function useMobileNavItems(): ToggleableSection[] {
  const [items, setItems] = useState<ToggleableSection[]>(() => getMobileNavItems());
  useEffect(() => {
    const sync = () => setItems(getMobileNavItems());
    window.addEventListener(EVENT_NAME, sync);
    window.addEventListener('storage', sync);
    return () => {
      window.removeEventListener(EVENT_NAME, sync);
      window.removeEventListener('storage', sync);
    };
  }, []);
  return items;
}
