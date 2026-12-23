import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import App from './App.tsx';

// Register PWA service worker if supported
if ('serviceWorker' in navigator && window.location.protocol.startsWith('http')) {
  window.addEventListener('load', () => {
    const appBase = (document.querySelector('meta[name="app-base"]')?.getAttribute('content') || '').replace(/\/+$/, '');
    const swUrl = `${appBase}/sw.js`;
    const swScope = `${appBase}/`;
    navigator.serviceWorker
      .register(swUrl, { scope: swScope, updateViaCache: 'none' })
      .then((reg) => {
        reg.update().catch(() => {});
        const notifyUpdate = (worker: ServiceWorker | null) => {
          if (worker && navigator.serviceWorker.controller) {
            window.dispatchEvent(new CustomEvent('pwa-update-available', { detail: worker }));
          }
        };
        if (reg.waiting) {
          notifyUpdate(reg.waiting);
        }
        reg.addEventListener('updatefound', () => {
          const installing = reg.installing;
          if (!installing) return;
          installing.addEventListener('statechange', () => {
            if (installing.state === 'installed') {
              notifyUpdate(installing);
            }
          });
        });
        console.debug('PWA ServiceWorker registered with scope:', reg.scope);
      })
      .catch((err) => {
        console.debug('PWA ServiceWorker registration failed:', err);
      });
  });
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
