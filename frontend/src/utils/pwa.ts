import { api } from '../api';
import type { ShoppingListItem } from '../types';

const OFFLINE_SHOPPING_KEY = 'rustrecipes_offline_shopping_queue';

export function queueOfflineShoppingList(items: ShoppingListItem[]): void {
  try {
    localStorage.setItem(OFFLINE_SHOPPING_KEY, JSON.stringify({ items, ts: Date.now() }));
  } catch {
    // ignore storage quota errors
  }
}

export function hasPendingShoppingSync(): boolean {
  try {
    return !!localStorage.getItem(OFFLINE_SHOPPING_KEY);
  } catch {
    return false;
  }
}

export async function flushOfflineShoppingQueue(): Promise<boolean> {
  if (!navigator.onLine) return false;
  try {
    const raw = localStorage.getItem(OFFLINE_SHOPPING_KEY);
    if (!raw) return false;
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed?.items)) {
      localStorage.removeItem(OFFLINE_SHOPPING_KEY);
      return false;
    }
    await api.updateShoppingList(parsed.items);
    localStorage.removeItem(OFFLINE_SHOPPING_KEY);
    return true;
  } catch {
    return false;
  }
}

export function requestTimerNotificationPermission(): void {
  if (typeof Notification !== 'undefined' && Notification.permission === 'default') {
    Notification.requestPermission().catch(() => {});
  }
}

export async function showTimerNotification(label: string): Promise<void> {
  if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
    try {
      navigator.vibrate([200, 100, 200, 100, 200]);
    } catch {}
  }
  if (typeof Notification === 'undefined' || Notification.permission !== 'granted') {
    return;
  }
  const title = 'Timer Finished';
  const options: NotificationOptions = {
    body: `${label} is done!`,
    icon: './icon-192.png',
    badge: './icon-192.png',
    tag: `timer-${label}`,
    requireInteraction: true,
  };
  try {
    if ('serviceWorker' in navigator) {
      const reg = await navigator.serviceWorker.getRegistration();
      if (reg && typeof reg.showNotification === 'function') {
        await reg.showNotification(title, options);
        return;
      }
    }
    new Notification(title, options);
  } catch {
    // ignore notification errors on unsupported contexts
  }
}

export function updateAppBadge(count: number): void {
  const nav = navigator as Navigator & {
    setAppBadge?: (c?: number) => Promise<void>;
    clearAppBadge?: () => Promise<void>;
  };
  if (count > 0 && typeof nav.setAppBadge === 'function') {
    nav.setAppBadge(count).catch(() => {});
  } else if (typeof nav.clearAppBadge === 'function') {
    nav.clearAppBadge().catch(() => {});
  }
}
