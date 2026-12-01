import { onReady } from '../shared/dom';
import { initOperatorsPage } from '../pages/operators';

onReady(() => {
  const destroy = initOperatorsPage();
  window.addEventListener('pagehide', (event) => {
    if (event.persisted) return;
    destroy();
  });
});
