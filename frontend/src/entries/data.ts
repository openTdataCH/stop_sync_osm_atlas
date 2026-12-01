/**
 * Data page entrypoint (templates/pages/data.html — both Analytics and Export views).
 */
import { initDataAnalytics, type DataAnalyticsHandle } from '../pages/data-analytics';
import { initReportGeneration } from '../pages/report';
import { byId, onReady } from '../shared/dom';

onReady(() => {
  const report = initReportGeneration();
  let analytics: DataAnalyticsHandle | null = null;

  if (byId('pipelineRunCard') || document.querySelector('.stats-section-nav')) {
    analytics = initDataAnalytics();
  }

  window.addEventListener('pagehide', (event) => {
    if (event.persisted) return;
    report.destroy();
    analytics?.destroy();
  });
});
