/**
 * GTFS stop_id <-> ATLAS SLOID map page entrypoint (templates/pages/routes.html).
 */
import { onReady } from '../shared/dom';
import { initRoutesGtfsStopIdSloidMap } from '../pages/routes-gtfs-stop-id-sloid';

onReady(() => {
  const controller = initRoutesGtfsStopIdSloidMap();
  if (!controller) return;
  window.addEventListener('pagehide', (event) => {
    if (event.persisted) return;
    controller.destroy();
  });
});
