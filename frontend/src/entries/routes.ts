/**
 * Routes & Non-GTFS Routes page entrypoint (templates/pages/routes.html).
 */
import { onReady } from '../shared/dom';
import { initRoutesPage } from '../pages/routes';
import { destroyRoutesComparison, initRoutesComparison } from '../pages/routes-comparison';

onReady(() => {
  // Render comparison stop rows first so preview maps measure the final card size.
  initRoutesComparison();
  const routesPage = initRoutesPage();
  window.addEventListener('pagehide', (event) => {
    if (event.persisted) return;
    routesPage.destroy();
    destroyRoutesComparison();
  });
});
