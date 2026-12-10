import './styles/main.css';
import { App } from './app/App';
import { log } from './app/log';

const root = document.getElementById('app');
if (!root) throw new Error('#app element missing');

try {
  const app = new App(root);
  void app.start();
} catch (e) {
  // WebGL2 unavailable or similar: show it instead of a blank page.
  log.error('showroom failed to start', e);
  root.textContent = `The showroom could not start: ${(e as Error).message}`;
  root.className = 'fatal';
}
