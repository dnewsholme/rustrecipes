import React, { useState, useEffect } from 'react';
import { Plus, Trash2, CheckCircle2, Circle, Sparkles, ChevronLeft, Users, Share2, WifiOff } from 'lucide-react';
import type { ShoppingListItem } from '../types';
import { api } from '../api';
import { queueOfflineShoppingList } from '../utils/pwa';
import { cacheShoppingList, getCachedShoppingList } from '../utils/offlineSync';
import { shareNativeOrWeb } from '../utils/nativeBle';

const AISLE_ORDER = [
  'Produce',
  'Meat & Fish',
  'Dairy & Eggs',
  'Bakery',
  'Pantry',
  'Spices & Herbs',
  'Frozen',
  'Drinks',
  'Other',
];

function categorizeIngredient(rawName: string): string {
  const s = rawName.toLowerCase();
  if (/(chicken|beef|pork|lamb|salmon|cod|tuna|shrimp|prawn|bacon|sausage|turkey|steak|mince|ham|duck|fish)/.test(s)) {
    return 'Meat & Fish';
  }
  if (/(milk|butter|cheese|cream|yogurt|yoghurt|egg|mozzarella|parmesan|cheddar|feta|ricotta|creme fraiche|ghee)/.test(s)) {
    return 'Dairy & Eggs';
  }
  if (/(onion|garlic|tomato|potato|carrot|pepper|lemon|lime|apple|banana|lettuce|spinach|kale|broccoli|cucumber|mushroom|zucchini|courgette|aubergine|eggplant|celery|leek|shallot|avocado|ginger|chilli|chili|herb|parsley|coriander|cilantro|basil|thyme|rosemary|mint|spring onion|scallion|berry|orange)/.test(s)) {
    return 'Produce';
  }
  if (/(bread|bun|roll|bagel|tortilla|pita|naan|baguette|sourdough|wrap|croissant|ciabatta)/.test(s)) {
    return 'Bakery';
  }
  if (/(frozen|ice cream|peas|sweetcorn)/.test(s)) {
    return 'Frozen';
  }
  if (/(juice|wine|beer|coffee|tea|soda|water|broth|stock|coconut milk)/.test(s)) {
    return 'Drinks';
  }
  if (/(salt|pepper|cumin|paprika|turmeric|cinnamon|oregano|thyme|rosemary|coriander|cardamom|clove|nutmeg|curry|chili powder|cayenne|garam masala|mustard seed|bay leaf|spice|seasoning)/.test(s)) {
    return 'Spices & Herbs';
  }
  if (/(flour|sugar|rice|pasta|noodle|oil|vinegar|soy sauce|honey|syrup|lentil|bean|chickpea|tin|can|sauce|paste|ketchup|mayo|mustard|baking|yeast|oat|cereal|nut|seed|almond|peanut|chocolate|cocoa|cornstarch|cornflour)/.test(s)) {
    return 'Pantry';
  }
  return 'Other';
}

export function formatShoppingItemForDisplay(rawText: string, unitSystem: 'metric' | 'imperial'): string {
  const trimmed = rawText.trim();
  if (!trimmed) return rawText;

  const regex = /^(\d+\s*[-–—]\s*\d+|\d+\s*[\/⁄]\s*\d+|\d+[\s\-]*[½⅓⅔¼¾⅕⅖⅗⅘⅙⅚⅛⅜⅝⅞]|[½⅓⅔¼¾⅕⅖⅗⅘⅙⅚⅛⅜⅝⅞]|\d*\.\d+|\d+)\s*([a-zA-Z]+)?\b\s*(.*)$/;
  const match = trimmed.match(regex);
  if (!match) return rawText;

  const numPart = match[1];
  const unitPart = (match[2] || '').toLowerCase();
  const remainder = match[3] || '';

  const parseNum = (str: string): number => {
    const unicodeMap: Record<string, number> = {
      '½': 0.5, '⅓': 0.333, '⅔': 0.666, '¼': 0.25, '¾': 0.75,
      '⅕': 0.2, '⅖': 0.4, '⅗': 0.6, '⅘': 0.8, '⅙': 0.166,
      '⅚': 0.833, '⅛': 0.125, '⅜': 0.375, '⅝': 0.625, '⅞': 0.875,
    };
    for (const [char, val] of Object.entries(unicodeMap)) {
      if (str.includes(char)) {
        const rest = str.replace(char, '').trim();
        return (parseFloat(rest) || 0) + val;
      }
    }
    if (str.includes('/')) {
      const parts = str.split(/[\s\-]/).filter(Boolean);
      if (parts.length === 2) {
        const [num, den] = parts[1].split('/');
        return (parseFloat(parts[0]) || 0) + (parseFloat(num) / (parseFloat(den) || 1));
      }
      const [num, den] = str.split('/');
      return parseFloat(num) / (parseFloat(den) || 1);
    }
    return parseFloat(str) || 0;
  };

  const amount = parseNum(numPart);
  if (amount <= 0) return rawText;

  const formatNum = (n: number): string => {
    if (Math.abs(n - Math.round(n)) < 0.05) return Math.round(n).toString();
    const s = n.toFixed(1);
    return s.endsWith('.0') ? s.slice(0, -2) : s;
  };

  if (unitSystem === 'imperial') {
    if (unitPart === 'ml' || unitPart === 'milliliter' || unitPart === 'milliliters') {
      const cups = amount / 240.0;
      if (cups >= 0.2) {
        const roundedCups = formatNum(cups);
        const unitLabel = roundedCups === '1' ? 'cup' : 'cups';
        return `${roundedCups} ${unitLabel} ${remainder}`.trim();
      } else if (amount >= 14.0) {
        const tbsp = formatNum(amount / 15.0);
        return `${tbsp} tbsp ${remainder}`.trim();
      } else {
        const tsp = formatNum(amount / 5.0);
        return `${tsp} tsp ${remainder}`.trim();
      }
    } else if (unitPart === 'l' || unitPart === 'liter' || unitPart === 'liters') {
      const cups = formatNum((amount * 1000.0) / 240.0);
      return `${cups} cups ${remainder}`.trim();
    } else if (unitPart === 'g' || unitPart === 'gram' || unitPart === 'grams') {
      if (amount >= 453.6) {
        const lbs = formatNum(amount / 453.6);
        const unitLabel = lbs === '1' ? 'lb' : 'lbs';
        return `${lbs} ${unitLabel} ${remainder}`.trim();
      } else {
        const oz = formatNum(amount / 28.35);
        return `${oz} oz ${remainder}`.trim();
      }
    } else if (unitPart === 'kg' || unitPart === 'kilogram' || unitPart === 'kilograms') {
      const lbs = formatNum(amount * 2.20462);
      const unitLabel = lbs === '1' ? 'lb' : 'lbs';
      return `${lbs} ${unitLabel} ${remainder}`.trim();
    }
  } else {
    if (unitPart === 'cup' || unitPart === 'cups' || unitPart === 'c') {
      const ml = formatNum(amount * 240.0);
      return `${ml} ml ${remainder}`.trim();
    } else if (unitPart === 'tbsp' || unitPart === 'tablespoon' || unitPart === 'tablespoons') {
      const ml = formatNum(amount * 15.0);
      return `${ml} ml ${remainder}`.trim();
    } else if (unitPart === 'tsp' || unitPart === 'teaspoon' || unitPart === 'teaspoons') {
      const ml = formatNum(amount * 5.0);
      return `${ml} ml ${remainder}`.trim();
    } else if (unitPart === 'lb' || unitPart === 'lbs' || unitPart === 'pound' || unitPart === 'pounds') {
      const g = formatNum(amount * 453.6);
      return `${g} g ${remainder}`.trim();
    } else if (unitPart === 'oz' || unitPart === 'ounce' || unitPart === 'ounces') {
      const g = formatNum(amount * 28.35);
      return `${g} g ${remainder}`.trim();
    } else if (unitPart === 'stick' || unitPart === 'sticks') {
      const g = formatNum(amount * 113.0);
      return `${g} g ${remainder}`.trim();
    }
  }

  return rawText;
}

interface ShoppingListViewProps {
  defaultUnit?: 'original' | 'metric' | 'imperial';
  defaultGroupByAisle?: boolean;
  excludedPantry?: string;
  onItemCountChange?: (count: number) => void;
  onBack?: () => void;
}

export const ShoppingListView: React.FC<ShoppingListViewProps> = ({
  defaultUnit = 'original',
  defaultGroupByAisle,
  excludedPantry = '',
  onItemCountChange,
  onBack,
}) => {
  const initialCache = getCachedShoppingList();
  const [items, setItems] = useState<ShoppingListItem[]>(() => initialCache?.items ?? []);
  const [newItemName, setNewItemName] = useState('');
  const [spices, setSpices] = useState<Set<string>>(new Set());
  const [excludeSpices, setExcludeSpices] = useState(false);
  const [loading, setLoading] = useState(() => !initialCache);
  const [isOfflineMode, setIsOfflineMode] = useState(false);
  const [shareFeedback, setShareFeedback] = useState<string | null>(null);
  const [groupByAisle, setGroupByAisle] = useState<boolean>(() => {
    if (defaultGroupByAisle !== undefined) return defaultGroupByAisle;
    return localStorage.getItem('shopping_group_by_aisle') !== 'false';
  });
  const pantrySet = new Set(
    (excludedPantry || '')
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean)
  );
  const [aisleOrder, setAisleOrder] = useState<string[]>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem('shopping_aisle_order') || '[]');
      if (Array.isArray(saved) && saved.length > 0) {
        return [...saved, ...AISLE_ORDER.filter((a) => !saved.includes(a))];
      }
    } catch {
      // ignore
    }
    return [...AISLE_ORDER];
  });
  const [showAisleEditor, setShowAisleEditor] = useState(false);
  const [aisleOverrides, setAisleOverrides] = useState<Record<string, string>>(() => {
    try {
      return JSON.parse(localStorage.getItem('shopping_aisle_overrides') || '{}');
    } catch {
      return {};
    }
  });
  React.useEffect(() => {
    api.getAislePrefs().then((prefs) => {
      if (Array.isArray(prefs.aisle_order) && prefs.aisle_order.length > 0) {
        const merged = [...prefs.aisle_order, ...AISLE_ORDER.filter((a) => !prefs.aisle_order.includes(a))];
        setAisleOrder(merged);
        localStorage.setItem('shopping_aisle_order', JSON.stringify(merged));
      }
      if (prefs.ingredient_overrides && Object.keys(prefs.ingredient_overrides).length > 0) {
        setAisleOverrides(prefs.ingredient_overrides);
        localStorage.setItem('shopping_aisle_overrides', JSON.stringify(prefs.ingredient_overrides));
      }
    }).catch(() => {});
  }, []);
  const moveAisle = (idx: number, dir: -1 | 1) => {
    setAisleOrder((prev) => {
      const target = idx + dir;
      if (target < 0 || target >= prev.length) return prev;
      const next = [...prev];
      [next[idx], next[target]] = [next[target], next[idx]];
      localStorage.setItem('shopping_aisle_order', JSON.stringify(next));
      api.saveAislePrefs({ aisle_order: next, ingredient_overrides: aisleOverrides }).catch(() => {});
      return next;
    });
  };
  const getItemAisle = (name: string): string => {
    const key = name.trim().toLowerCase();
    return aisleOverrides[key] || categorizeIngredient(name);
  };
  const setItemAisle = (name: string, aisle: string) => {
    const key = name.trim().toLowerCase();
    setAisleOverrides((prev) => {
      const next = { ...prev, [key]: aisle };
      localStorage.setItem('shopping_aisle_overrides', JSON.stringify(next));
      api.saveAislePrefs({ aisle_order: aisleOrder, ingredient_overrides: next }).catch(() => {});
      return next;
    });
  };
  const [household, setHousehold] = useState<any | null>(null);
  const [showHousehold, setShowHousehold] = useState(false);
  const [hhName, setHhName] = useState('');
  const [hhCode, setHhCode] = useState('');
  const [hhError, setHhError] = useState<string | null>(null);
  const [unitSystem, setUnitSystem] = useState<'metric' | 'imperial'>(() => {
    if (defaultUnit === 'metric' || defaultUnit === 'imperial') return defaultUnit;
    return (localStorage.getItem('shopping_unit_system') as 'metric' | 'imperial') || 'metric';
  });

  const handleToggleGroupByAisle = () => {
    const next = !groupByAisle;
    setGroupByAisle(next);
    localStorage.setItem('shopping_group_by_aisle', String(next));
  };

  const handleToggleUnitSystem = () => {
    const next = unitSystem === 'metric' ? 'imperial' : 'metric';
    setUnitSystem(next);
    localStorage.setItem('shopping_unit_system', next);
  };

  const loadList = async () => {
    try {
      const data = await api.getShoppingList();
      // Keep unchecked first, checked last
      const sorted = [
        ...data.filter((i) => !i.checked),
        ...data.filter((i) => i.checked),
      ];
      setItems(sorted);
      cacheShoppingList(sorted);
      setIsOfflineMode(false);
      onItemCountChange?.(sorted.filter((i) => !i.checked).length);
    } catch (err) {
      const cached = getCachedShoppingList();
      if (cached) {
        setItems(cached.items);
        setIsOfflineMode(true);
        onItemCountChange?.(cached.items.filter((i) => !i.checked).length);
      }
      console.error('Failed to load shopping list', err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadList();
    api.getSpices().then((list) => {
      setSpices(new Set(list.map((s) => s.toLowerCase())));
    }).catch(() => {});
    api.getHousehold().then((res) => setHousehold(res.household)).catch(() => {});
  }, []);

  const saveList = async (updated: ShoppingListItem[]) => {
    setItems(updated);
    cacheShoppingList(updated);
    onItemCountChange?.(updated.filter((i) => !i.checked).length);
    try {
      await api.updateShoppingList(updated);
      setIsOfflineMode(false);
    } catch (err) {
      queueOfflineShoppingList(updated);
      setIsOfflineMode(true);
      console.warn('Offline: queued shopping list sync for later', err);
    }
  };

  const handleShareList = async () => {
    const unchecked = items.filter((i) => !i.checked);
    const lines = (unchecked.length > 0 ? unchecked : items).map((i) => `- ${i.name}`);
    const body = lines.join('\n');
    if (!body) return;
    const outcome = await shareNativeOrWeb({ title: 'Shopping List', text: body });
    if (outcome === 'shared' || outcome === 'copied') {
      setShareFeedback(outcome === 'copied' ? 'Copied!' : 'Shared!');
      window.setTimeout(() => setShareFeedback(null), 2000);
    }
  };

  const handleToggle = (index: number) => {
    const visible = getVisibleItems();
    const clickedItem = visible[index];
    if (!clickedItem) return;

    // Toggle checked status on original items
    const updated = items.map((it) => {
      if (it === clickedItem || (it.name === clickedItem.name && it.checked === clickedItem.checked)) {
        return { ...it, checked: !it.checked };
      }
      return it;
    });

    // Reorder: unchecked items first, checked items moved to bottom
    const sorted = [
      ...updated.filter((i) => !i.checked),
      ...updated.filter((i) => i.checked),
    ];
    saveList(sorted);
  };

  const handleAddItem = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newItemName.trim()) return;
    const newItem = { name: newItemName.trim(), checked: false };
    // Insert new item before checked items
    const unchecked = items.filter((i) => !i.checked);
    const checked = items.filter((i) => i.checked);
    const updated = [...unchecked, newItem, ...checked];
    setNewItemName('');
    saveList(updated);
  };

  const handleDeleteItem = (itemToDelete: ShoppingListItem) => {
    const updated = items.filter((it) => it !== itemToDelete);
    saveList(updated);
  };

  const handleClearChecked = () => {
    const updated = items.filter((i) => !i.checked);
    saveList(updated);
  };

  const handleClearAll = async () => {
    if (confirm('Are you sure you want to clear your shopping list?')) {
      await api.clearShoppingList();
      setItems([]);
      onItemCountChange?.(0);
    }
  };

  const isSpiceInPantry = (name: string) => {
    const lower = name.toLowerCase();
    for (const spice of spices) {
      if (lower.includes(spice)) return true;
    }
    return false;
  };

  const isExcludedPantry = (itemName: string): boolean => {
    if (pantrySet.size === 0) return false;
    const lower = itemName.toLowerCase();
    for (const staple of pantrySet) {
      if (lower.includes(staple)) return true;
    }
    return false;
  };

  const getVisibleItems = () => {
    return items.filter((item) => {
      if (excludeSpices && isSpiceInPantry(item.name)) return false;
      if (isExcludedPantry(item.name)) return false;
      return true;
    });
  };

  if (loading) {
    return <div style={{ padding: '3rem', textAlign: 'center', color: 'var(--text-secondary)' }}>Loading shopping list...</div>;
  }

  const visibleItems = getVisibleItems();
  const uncheckedItems = items.filter((i) => !i.checked);
  const checkedItems = items.filter((i) => i.checked);

  return (
    <div style={{ maxWidth: 750, margin: '0 auto', animation: 'fadeIn 0.2s ease-out' }}>
      {/* Top back button */}
      <div style={{ marginBottom: '1rem' }}>
        <button
          onClick={onBack}
          className="btn btn-secondary btn-sm"
          style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}
        >
          <ChevronLeft size={16} />
          <span>Back to Recipes</span>
        </button>
      </div>

      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '1.5rem', flexWrap: 'wrap', gap: '1rem' }}>
        <div>
          <h1 style={{ fontSize: '1.75rem', fontWeight: 800 }}>Shopping List</h1>
          <p style={{ color: 'var(--text-secondary)', fontSize: '0.9rem', display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap' }}>
            <span>{uncheckedItems.length} {uncheckedItems.length === 1 ? 'item' : 'items'} remaining</span>
            {isOfflineMode && (
              <span
                id="shopping-offline-badge"
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '0.25rem',
                  fontSize: '0.75rem',
                  padding: '0.1rem 0.45rem',
                  borderRadius: 999,
                  background: 'rgba(245, 158, 11, 0.16)',
                  color: 'var(--accent)',
                  fontWeight: 600,
                }}
              >
                <WifiOff size={12} /> Offline cache
              </span>
            )}
          </p>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap' }}>
          <button
            id="share-shopping-list-btn"
            type="button"
            onClick={handleShareList}
            disabled={items.length === 0}
            className="btn btn-secondary btn-sm"
            style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}
          >
            <Share2 size={14} />
            <span>{shareFeedback || 'Share'}</span>
          </button>
          {/* Imperial / Metric Unit Toggle */}
          <button
            id="unit-toggle-btn"
            type="button"
            onClick={handleToggleUnitSystem}
            className="btn btn-secondary btn-sm"
            style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem', fontWeight: 600 }}
            title="Toggle between Metric and Imperial units"
          >
            <span>{unitSystem === 'metric' ? 'Show Imperial' : 'Show Metric'}</span>
          </button>
          <div
            id="unit-system-selector"
            style={{
              display: 'inline-flex',
              borderRadius: 'var(--radius-md)',
              overflow: 'hidden',
              border: '1px solid var(--border)',
            }}
          >
            <button
              id="unit-metric-btn"
              type="button"
              onClick={() => {
                setUnitSystem('metric');
                localStorage.setItem('shopping_unit_system', 'metric');
              }}
              className={`btn btn-sm ${unitSystem === 'metric' ? 'btn-primary' : 'btn-ghost'}`}
              style={{ borderRadius: 0, padding: '0.2rem 0.6rem', fontSize: '0.8rem' }}
            >
              Metric
            </button>
            <button
              id="unit-imperial-btn"
              type="button"
              onClick={() => {
                setUnitSystem('imperial');
                localStorage.setItem('shopping_unit_system', 'imperial');
              }}
              className={`btn btn-sm ${unitSystem === 'imperial' ? 'btn-primary' : 'btn-ghost'}`}
              style={{ borderRadius: 0, padding: '0.2rem 0.6rem', fontSize: '0.8rem' }}
            >
              Imperial
            </button>
          </div>

          <label style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', fontSize: '0.85rem', cursor: 'pointer', userSelect: 'none' }}>
            <input
              type="checkbox"
              id="exclude-spices-checkbox"
              checked={excludeSpices}
              onChange={(e) => setExcludeSpices(e.target.checked)}
              style={{ accentColor: 'var(--accent)' }}
            />
            <span>Exclude Spices</span>
          </label>

          <button
            type="button"
            onClick={handleToggleGroupByAisle}
            className={`btn btn-sm ${groupByAisle ? 'btn-primary' : 'btn-secondary'}`}
          >
            {groupByAisle ? 'Grouped by Aisle' : 'Group by Aisle'}
          </button>
          <button
            type="button"
            id="reorder-aisles-btn"
            onClick={() => setShowAisleEditor((v) => !v)}
            className="btn btn-secondary btn-sm"
          >
            Aisle Order
          </button>
          <button
            type="button"
            onClick={() => setShowHousehold((v) => !v)}
            className="btn btn-secondary btn-sm"
          >
            <Users size={14} /> {household ? household.name : 'Household'}
          </button>
          {checkedItems.length > 0 && (
            <button onClick={handleClearChecked} className="btn btn-secondary btn-sm">
              Clear Completed ({checkedItems.length})
            </button>
          )}
          {items.length > 0 && (
            <button onClick={handleClearAll} className="btn btn-danger btn-sm">
              <Trash2 size={14} /> Clear List
            </button>
          )}
        </div>
      </div>

      {/* Shared Household Panel (#6) */}
      {showAisleEditor && (
        <div
          id="aisle-order-panel"
          className="card"
          style={{ marginBottom: '1rem', padding: '0.85rem 1rem', display: 'grid', gap: '0.4rem' }}
        >
          <div style={{ fontSize: '0.85rem', fontWeight: 600, marginBottom: '0.2rem' }}>
            Customize Supermarket Aisle Order
          </div>
          {aisleOrder.map((a, idx) => (
            <div key={a} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '0.25rem 0.5rem', borderRadius: '6px', background: 'var(--bg-secondary)', fontSize: '0.85rem' }}>
              <span>{a}</span>
              <div style={{ display: 'flex', gap: '0.25rem' }}>
                <button type="button" className="btn btn-ghost btn-sm" disabled={idx === 0} onClick={() => moveAisle(idx, -1)}>↑</button>
                <button type="button" className="btn btn-ghost btn-sm" disabled={idx === aisleOrder.length - 1} onClick={() => moveAisle(idx, 1)}>↓</button>
              </div>
            </div>
          ))}
        </div>
      )}
      {showHousehold && (
        <div className="card" style={{ padding: '1rem 1.25rem', marginBottom: '1rem' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.75rem' }}>
            <strong style={{ fontSize: '0.95rem' }}>Shared Household (Meal Plan & Shopping List)</strong>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setShowHousehold(false)}>Close</button>
          </div>
          {hhError && (
            <div style={{ color: 'var(--danger)', fontSize: '0.85rem', marginBottom: '0.5rem' }}>{hhError}</div>
          )}
          {household ? (
            <div style={{ display: 'grid', gap: '0.5rem', fontSize: '0.88rem' }}>
              <div>
                Household: <strong>{household.name}</strong> &middot; Invite Code:{' '}
                <code style={{ padding: '0.15rem 0.45rem', background: 'var(--bg-input)', borderRadius: '6px' }}>
                  {household.invite_code}
                </code>
              </div>
              <div style={{ color: 'var(--text-secondary)' }}>
                Members: {(household.members || []).map((m: any) => m.email).join(', ')}
              </div>
              <div>
                <button
                  type="button"
                  className="btn btn-danger btn-sm"
                  onClick={async () => {
                    await api.leaveHousehold();
                    setHousehold(null);
                    loadList();
                  }}
                >
                  Leave Household
                </button>
              </div>
            </div>
          ) : (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.75rem' }}>
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  setHhError(null);
                  try {
                    const res = await api.createHousehold(hhName || 'My Household');
                    setHousehold(res.household);
                    setHhName('');
                    loadList();
                  } catch (err: any) {
                    setHhError(err.message || 'Failed to create household');
                  }
                }}
                style={{ display: 'flex', gap: '0.4rem' }}
              >
                <input className="input" placeholder="Household name" value={hhName} onChange={(e) => setHhName(e.target.value)} style={{ width: '160px' }} />
                <button type="submit" className="btn btn-primary btn-sm">Create</button>
              </form>
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  setHhError(null);
                  try {
                    const res = await api.joinHousehold(hhCode);
                    setHousehold(res.household);
                    setHhCode('');
                    loadList();
                  } catch (err: any) {
                    setHhError(err.message || 'Invalid invite code');
                  }
                }}
                style={{ display: 'flex', gap: '0.4rem' }}
              >
                <input className="input" placeholder="Invite code" value={hhCode} onChange={(e) => setHhCode(e.target.value)} style={{ width: '140px' }} />
                <button type="submit" className="btn btn-secondary btn-sm">Join</button>
              </form>
            </div>
          )}
        </div>
      )}

      {/* Add Item Input Form */}
      <form onSubmit={handleAddItem} className="card" style={{ padding: '0.75rem 1rem', display: 'flex', gap: '0.75rem', marginBottom: '1.5rem' }}>
        <input
          id="new-item-input"
          type="text"
          value={newItemName}
          onChange={(e) => setNewItemName(e.target.value)}
          placeholder="Add an item (e.g., 2 cups milk, sourdough flour)..."
          className="input"
          style={{ border: 'none', background: 'transparent', padding: '0.4rem 0', flex: 1 }}
        />
        <button type="submit" className="btn btn-primary btn-sm" style={{ flexShrink: 0 }}>
          <Plus size={16} />
          <span>Add</span>
        </button>
      </form>

      {/* Shopping List Items */}
      <div className="card" style={{ padding: '1.5rem' }}>
        <ul
          id="shopping-list-ul"
          style={{
            listStyle: 'none',
            padding: 0,
            margin: 0,
            display: 'flex',
            flexDirection: 'column',
            gap: '0.5rem',
          }}
        >
          {visibleItems.length === 0 ? (
            <li style={{ padding: '2rem', textAlign: 'center', color: 'var(--text-muted)' }}>
              No ingredients found
            </li>
          ) : groupByAisle ? (
            (() => {
              const groups = new Map<string, Array<{ item: ShoppingListItem; idx: number }>>();
              visibleItems.forEach((item, idx) => {
                const cat = item.checked ? 'Completed' : getItemAisle(item.name);
                if (!groups.has(cat)) groups.set(cat, []);
                groups.get(cat)!.push({ item, idx });
              });
              const orderedKeys = [...aisleOrder.filter((k) => groups.has(k)), ...Array.from(groups.keys()).filter((k) => k !== 'Completed' && !aisleOrder.includes(k)), ...(groups.has('Completed') ? ['Completed'] : [])];
              return orderedKeys.map((cat) => (
                <li key={cat} style={{ marginBottom: '0.75rem' }}>
                  <div
                    style={{
                      fontSize: '0.75rem',
                      fontWeight: 700,
                      textTransform: 'uppercase',
                      letterSpacing: '0.06em',
                      color: cat === 'Completed' ? 'var(--text-muted)' : 'var(--accent)',
                      padding: '0.25rem 0.5rem 0.35rem',
                    }}
                  >
                    {cat} ({groups.get(cat)!.length})
                  </div>
                  <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
                    {groups.get(cat)!.map(({ item, idx }) => {
                      const spiceMatch = isSpiceInPantry(item.name);
                      return (
                        <li
                          key={`${item.name}-${idx}`}
                          className={`shopping-item ${item.checked ? 'purchased' : ''}`}
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            padding: '0.65rem 0.75rem',
                            borderRadius: 'var(--radius-md)',
                            background: item.checked ? 'transparent' : 'var(--bg-input)',
                            transition: 'var(--transition)',
                            cursor: 'pointer',
                          }}
                          onClick={() => handleToggle(idx)}
                        >
                          <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', flex: 1, userSelect: 'none' }}>
                            {item.checked ? <CheckCircle2 size={20} color="var(--success)" /> : <Circle size={20} color="var(--text-muted)" />}
                            <span
                              className="shopping-item-name"
                              style={{
                                fontSize: '0.95rem',
                                color: item.checked ? 'var(--text-muted)' : 'var(--text-primary)',
                                textDecoration: item.checked ? 'line-through' : 'none',
                              }}
                            >
                              {formatShoppingItemForDisplay(item.name, unitSystem)}
                            </span>
                            {spiceMatch && !item.checked && (
                              <span className="badge" title="Pantry spice detected" style={{ fontSize: '0.7rem' }}>
                                <Sparkles size={12} color="var(--accent)" />
                                Pantry
                              </span>
                            )}
                          </div>
                          {!item.checked && (
                            <select
                              aria-label={`Aisle for ${item.name}`}
                              value={cat}
                              onClick={(e) => e.stopPropagation()}
                              onChange={(e) => {
                                e.stopPropagation();
                                setItemAisle(item.name, e.target.value);
                              }}
                              style={{
                                background: 'transparent',
                                color: 'var(--text-muted)',
                                border: '1px solid var(--border)',
                                borderRadius: '6px',
                                fontSize: '0.7rem',
                                padding: '0.12rem 0.25rem',
                                marginRight: '0.35rem',
                                cursor: 'pointer',
                              }}
                            >
                              {AISLE_ORDER.map((a) => (
                                <option key={a} value={a}>{a}</option>
                              ))}
                            </select>
                          )}
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              handleDeleteItem(item);
                            }}
                            className="btn btn-ghost btn-sm"
                            style={{ padding: '0.3rem', color: 'var(--text-muted)' }}
                            title="Delete item"
                          >
                            <Trash2 size={15} />
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </li>
              ));
            })()
          ) : (
            visibleItems.map((item, idx) => {
              const spiceMatch = isSpiceInPantry(item.name);
              return (
                <li
                  key={`${item.name}-${idx}`}
                  className={`shopping-item ${item.checked ? 'purchased' : ''}`}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    padding: '0.65rem 0.75rem',
                    borderRadius: 'var(--radius-md)',
                    background: item.checked ? 'transparent' : 'var(--bg-input)',
                    transition: 'var(--transition)',
                    cursor: 'pointer',
                  }}
                  onClick={() => handleToggle(idx)}
                >
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: '0.75rem',
                      flex: 1,
                      userSelect: 'none',
                    }}
                  >
                    {item.checked ? (
                      <CheckCircle2 size={20} color="var(--success)" />
                    ) : (
                      <Circle size={20} color="var(--text-muted)" />
                    )}
                    <span
                      className="shopping-item-name"
                      style={{
                        fontSize: '0.95rem',
                        color: item.checked ? 'var(--text-muted)' : 'var(--text-primary)',
                        textDecoration: item.checked ? 'line-through' : 'none',
                      }}
                    >
                      {formatShoppingItemForDisplay(item.name, unitSystem)}
                    </span>
                    {spiceMatch && !item.checked && (
                      <span className="badge" title="Pantry spice detected" style={{ fontSize: '0.7rem' }}>
                        <Sparkles size={12} color="var(--accent)" />
                        Pantry
                      </span>
                    )}
                  </div>

                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      handleDeleteItem(item);
                    }}
                    className="btn btn-ghost btn-sm"
                    style={{ padding: '0.3rem', color: 'var(--text-muted)' }}
                    title="Delete item"
                  >
                    <Trash2 size={15} />
                  </button>
                </li>
              );
            }))}
          </ul>
      </div>
    </div>
  );
};
