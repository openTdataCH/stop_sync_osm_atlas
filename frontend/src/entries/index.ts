/**
 * Main Map page entrypoint (templates/pages/index.html).
 */
import { onReady } from '../shared/dom';
import { initIndexMapPage } from '../pages/main';

onReady(() => {
  const page = initIndexMapPage();
  window.addEventListener('pagehide', (event) => {
    if (event.persisted) return;
    page.destroy();
  });
});
