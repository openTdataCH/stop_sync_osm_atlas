/**
 * Shared base entrypoint loaded on every page via templates/layouts/base.html.
 */
import { onReady } from '../shared/dom';
import { initPageTabs } from '../shared/page-tabs';
import { initPipelineStatus } from '../shared/pipeline-status';

onReady(() => {
  const stopTabs = initPageTabs();
  const pipeline = initPipelineStatus();
  window.addEventListener('pagehide', (event) => {
    if (event.persisted) return;
    stopTabs();
    pipeline.destroy();
  });
});
