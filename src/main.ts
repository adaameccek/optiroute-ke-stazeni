import '@fontsource-variable/schibsted-grotesk';
import 'leaflet/dist/leaflet.css';
import './style.css';
import { startApp } from './ui/app';

const root = document.getElementById('app');
if (!root) throw new Error('Chybí kořenový element #app');
startApp(root);

// Offline studený start: service worker drží appku i poslední jízdní řád.
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => undefined);
  });
}
