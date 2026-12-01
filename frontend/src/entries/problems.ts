/**
 * Problems page entrypoint (templates/pages/problems.html).
 */
import { onReady } from '../shared/dom';
import { initProblemsPage } from '../pages/problems';

onReady(() => {
  const page = initProblemsPage();
  window.addEventListener('pagehide', (event) => {
    if (event.persisted) return;
    page.destroy();
  });
});
