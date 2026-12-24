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

export interface PwaManifestHealth {
  ok: boolean;
  reason?: string;
}

/**
 * Checks whether the web app manifest is present, fetchable, and valid JSON.
 * Detects cases where ad blockers or HTTPS-filtering tools (e.g. AdGuard for Android)
 * strip or interfere with `<link rel="manifest">` and break PWA installation / share targets.
 */
export async function checkPwaManifestHealth(): Promise<PwaManifestHealth> {
  if (typeof document === 'undefined' || typeof fetch === 'undefined') {
    return { ok: true };
  }
  const link = document.querySelector<HTMLLinkElement>('link[rel="manifest"]');
  const href = link?.getAttribute('href')?.trim();
  if (!href) {
    return {
      ok: false,
      reason:
        'The web app manifest tag is missing from the page. An ad blocker or HTTPS filter (such as AdGuard) may be modifying the HTML — try adding this domain to its exclusions.',
    };
  }
  try {
    const res = await fetch(href, { cache: 'no-store' });
    if (!res.ok) {
      return {
        ok: false,
        reason: `Could not load manifest.json (HTTP ${res.status}). Check your proxy or ad-blocker HTTPS filtering exclusions.`,
      };
    }
    const contentType = res.headers.get('content-type') || '';
    if (!contentType.includes('json') && !contentType.includes('manifest')) {
      return {
        ok: false,
        reason: `manifest.json returned unexpected content-type "${contentType}". An ad blocker or proxy may be intercepting it.`,
      };
    }
    const data = await res.json();
    if (!data || typeof data !== 'object' || !data.name || !data.start_url || !Array.isArray(data.icons) || data.icons.length === 0) {
      return {
        ok: false,
        reason: 'manifest.json is missing required PWA fields (name, start_url, or icons).',
      };
    }
    return { ok: true };
  } catch {
    return {
      ok: false,
      reason:
        'manifest.json was blocked or could not be parsed. If you use AdGuard or an ad blocker with HTTPS filtering, exclude this domain and reload.',
    };
  }
}
