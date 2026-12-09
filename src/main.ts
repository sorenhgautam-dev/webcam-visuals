import '@fontsource-variable/archivo/wdth.css';
import './style.css';
import { App } from './app/App';

const root = document.getElementById('app');
if (!root) throw new Error('Missing #app element');

const app = new App(root);
void app.start();

// Development only: lets local browser tests read live state. Stripped from production builds.
if (import.meta.env.DEV) (window as unknown as { __app: App }).__app = app;
