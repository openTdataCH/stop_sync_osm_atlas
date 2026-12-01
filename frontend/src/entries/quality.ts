/**
 * Code Quality Dashboard page entrypoint (templates/pages/quality.html).
 */
import { onReady } from '../shared/dom';
import { init } from '../quality/dashboard';

onReady(() => {
  const root = document.getElementById('qualityDashboard');
  if (!root) return;
  const dashboard = init(root);
  window.addEventListener('pagehide', (event) => {
    if (event.persisted) return;
    dashboard.destroy();
  });
});
