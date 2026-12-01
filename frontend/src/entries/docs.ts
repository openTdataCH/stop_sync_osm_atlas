/**
 * Documentation portal page entrypoint (templates/pages/docs.html).
 */
import { initDocsPortal } from '../docs/portal';
import { onReady } from '../shared/dom';
import { initMermaidConfig } from '../shared/mermaid-config';

onReady(() => {
  initMermaidConfig();
  const portal = initDocsPortal();

  window.addEventListener('pagehide', (event) => {
    if (event.persisted) return;
    portal.destroy();
  });
});
