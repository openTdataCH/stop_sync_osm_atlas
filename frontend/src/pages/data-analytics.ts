/**
 * Data Analytics page: live pipeline timeline, self-describing substage cards,
 * hover/focus stage reveal, and sticky section navigation with scroll-spy.
 */
import type {
  PipelinePhaseHistoryEntry,
  PipelineStageSpec,
  PipelineStageState,
  PipelineStatusResponse,
} from '../../types/api';
import { formatDuration, toDate } from '../shared/date';
import { byId, createScrollSpy, element } from '../shared/dom';
import { isScrolledToBottom } from '../shared/utils';

const DEFAULT_STAGES: readonly string[] = [
  'source_check',
  'source_files',
  'matching_inputs',
  'stop_matching',
  'route_matching',
  'bundle',
  'database',
  'publish',
];

const STATUS_LABELS: Record<string, string> = {
  waiting: 'Waiting',
  running: 'Running',
  complete: 'Complete',
  reused: 'Reused',
  skipped: 'Skipped',
  failed: 'Failed',
};

function prefersReducedMotion(): boolean {
  return (
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

function setTextIfChanged(el: Element | null, value: string): void {
  if (el && el.textContent !== value) el.textContent = value;
}

function setHtmlIfChanged(el: Element | null, value: string): void {
  if (el && el.innerHTML !== value) el.innerHTML = value;
}

function formatTime(value: string | null | undefined): string {
  const date = toDate(value);
  if (!date) return '—';
  return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function setStageTimestamp(
  el: Element | null,
  value: string | null | undefined,
  meaning: string,
): void {
  if (!el) return;
  const date = toDate(value);
  el.textContent = date ? formatTime(value) : '—';
  if (!date) {
    el.removeAttribute('title');
    el.removeAttribute('aria-label');
    return;
  }
  const description = `${meaning} ${date.toLocaleString()}`;
  el.setAttribute('title', description);
  el.setAttribute('aria-label', description);
}

function elapsedSeconds(value: string | null | undefined): number {
  const started = toDate(value);
  if (!started) return 0;
  return Math.max(0, (Date.now() - started.getTime()) / 1000);
}

function setStageWeight(
  stageElement: HTMLElement,
  seconds: number | null,
  useTemplateWeight: boolean,
): void {
  if (useTemplateWeight) {
    stageElement.style.removeProperty('flex-grow');
    return;
  }
  const weight = typeof seconds === 'number' ? Math.max(0.001, seconds) : 0.001;
  stageElement.style.flexGrow = weight.toFixed(3);
}

function progressStateParts(state: PipelineStageState): {
  label: string;
  details: string[];
  ariaLabel: string;
} {
  const status = state.status || 'waiting';
  const statusWord = STATUS_LABELS[status] ?? 'Waiting';
  const details: string[] = [];
  let seconds: number | null = null;
  if (status === 'running' && state.started_at) seconds = elapsedSeconds(state.started_at);
  else if (typeof state.duration_seconds === 'number') seconds = state.duration_seconds;

  if (seconds !== null && status !== 'reused' && status !== 'skipped' && status !== 'waiting') {
    details.push(formatDuration(seconds));
  }
  if (typeof state.processed === 'number' && typeof state.total === 'number' && state.total > 0) {
    details.push(`${state.processed}/${state.total}`);
  }

  let label = '';
  if (status === 'reused' || status === 'skipped' || status === 'failed') {
    label = statusWord;
  } else if (status === 'running' && details.length === 0) {
    label = statusWord;
  }

  const ariaLabel = details.length ? `${statusWord}, ${details.join(', ')}` : statusWord;
  return { label, details, ariaLabel };
}

function renderProgressState(el: Element | null, state: PipelineStageState): string {
  const parts = progressStateParts(state);
  if (!el) return parts.ariaLabel;
  const metaText = parts.details.length
    ? `${parts.label ? ' · ' : ''}${parts.details.join(' · ')}`
    : '';
  const hasVisibleText = Boolean(parts.label || metaText);
  setTextIfChanged(el.querySelector('.pipeline-substage__status-label'), parts.label);
  setTextIfChanged(el.querySelector('.pipeline-substage__status-meta'), metaText);
  el.classList.toggle('is-empty', !hasVisibleText);
  el.setAttribute('aria-label', parts.ariaLabel);
  return parts.ariaLabel;
}

function ensureStageGroup(container: HTMLElement, phase: PipelineStageSpec): HTMLElement {
  const existing = Array.from(container.children).find(
    (item): item is HTMLElement =>
      item instanceof HTMLElement && item.getAttribute('data-progress-phase') === phase.id,
  );
  if (existing) return existing;

  const group = element('section', 'pipeline-stage-detail');
  group.setAttribute('data-progress-phase', phase.id);
  const summary = element('div', 'pipeline-stage-detail__summary');
  summary.append(
    element('span', 'pipeline-stage-detail__label'),
    element('span', 'pipeline-stage-detail__count'),
  );
  const list = element('ul', 'pipeline-substage-list');
  group.append(summary, list);
  container.appendChild(group);
  return group;
}

function ensureSubstage(list: Element, spec: PipelineStageSpec): HTMLElement {
  const existing = Array.from(list.children).find(
    (child): child is HTMLElement =>
      child instanceof HTMLElement && child.getAttribute('data-progress-stage') === spec.id,
  );
  if (existing) return existing;

  const item = element('li', 'pipeline-substage');
  item.setAttribute('data-progress-stage', spec.id);
  const marker = element('span', 'pipeline-substage__marker');
  marker.setAttribute('aria-hidden', 'true');
  const body = element('span', 'pipeline-substage__body');
  const state = element('span', 'pipeline-substage__status');
  state.append(
    element('span', 'pipeline-substage__status-label'),
    element('span', 'pipeline-substage__status-meta'),
  );
  body.append(element('span', 'pipeline-substage__label'), state);
  item.append(marker, body);
  list.appendChild(item);
  return item;
}

function placeChild(parent: Element, child: Element, index: number): void {
  if (parent.children[index] === child) return;
  const focused = document.activeElement;
  const restoreFocus = focused instanceof HTMLElement && child.contains(focused);
  parent.insertBefore(child, parent.children[index] || null);
  if (restoreFocus) focused.focus({ preventScroll: true });
}

function rootStages(status: PipelineStatusResponse): PipelineStageSpec[] {
  const plan = Array.isArray(status.stage_plan) ? status.stage_plan : [];
  return plan
    .filter((spec) => Boolean(spec) && spec.parent_id === null)
    .toSorted((a, b) => (a.order ?? 0) - (b.order ?? 0));
}

function failureDetails(
  status: PipelineStatusResponse,
): { reason: string; error: string; where: string } | null {
  const failedStage = status.failed_stage;
  const state = failedStage ? status.stage_states?.[failedStage] : null;
  if (!state?.error) return null;
  const plan = Array.isArray(status.stage_plan) ? status.stage_plan : [];
  const spec = plan.find((item) => item.id === failedStage);
  const phase = spec?.parent_id ? plan.find((item) => item.id === spec.parent_id) : undefined;
  const error = String(state.error);
  const firstLine = error.split('\n')[0] ?? error;
  const whereParts = [spec?.label || failedStage, phase?.label].filter(Boolean).join(' · ');
  return {
    reason: firstLine,
    error,
    where: `${whereParts} · failed at ${formatTime(state.finished_at || status.finished_at)}`,
  };
}

function syncStageLabelTooltips(): void {
  document.querySelectorAll<HTMLElement>('[data-stage-label]').forEach((label) => {
    const fullLabel = label.getAttribute('data-stage-label-full') || (label.textContent ?? '').trim();
    const truncated = label.clientWidth > 0 && label.scrollWidth > label.clientWidth + 1;
    const tooltipApi = window.bootstrap?.Tooltip;
    label.classList.toggle('is-truncated', truncated);

    if (truncated) {
      label.setAttribute('aria-label', fullLabel);
      label.setAttribute('tabindex', '0');
      if (!label.hasAttribute('data-stage-tooltip-bound')) {
        label.setAttribute('title', fullLabel);
        label.setAttribute('data-bs-title', fullLabel);
        tooltipApi?.getOrCreateInstance(label, { trigger: 'hover focus', placement: 'top' });
        label.setAttribute('data-stage-tooltip-bound', 'true');
      }
      return;
    }

    if (label.hasAttribute('data-stage-tooltip-bound') && tooltipApi) {
      tooltipApi.getInstance(label)?.dispose();
    }
    label.removeAttribute('data-stage-tooltip-bound');
    label.removeAttribute('data-bs-title');
    label.removeAttribute('data-bs-original-title');
    label.removeAttribute('title');
    label.removeAttribute('aria-label');
    label.removeAttribute('tabindex');
  });
}

export interface DataAnalyticsHandle {
  renderPipeline(status: PipelineStatusResponse): void;
  destroy(): void;
}

export function initDataAnalytics(): DataAnalyticsHandle {
  let stages: string[] = [...DEFAULT_STAGES];
  let latestStatus: PipelineStatusResponse | null = null;
  let progressTimer: ReturnType<typeof setInterval> | null = null;
  let hoveredPipelineStage: HTMLElement | null = null;
  let hoveredPhase: string | null = null;
  let stageRevealTimer: ReturnType<typeof setTimeout> | null = null;
  const cleanups: Array<() => void> = [];
  let destroyed = false;

  const normalizedPhase = (phase: string | null | undefined): string => {
    if (phase && stages.includes(phase)) return phase;
    if (phase === 'idle') return 'publish';
    return stages[0] ?? 'source_check';
  };

  const historyByPhase = (
    status: PipelineStatusResponse,
  ): Record<string, PipelinePhaseHistoryEntry> => {
    const result: Record<string, PipelinePhaseHistoryEntry> = {};
    for (const entry of status.phase_history ?? []) {
      if (!entry) continue;
      const phase = normalizedPhase(entry.phase);
      if (stages.includes(phase)) result[phase] = entry;
    }
    return result;
  };

  const timelineStageFrom = (target: EventTarget | null): HTMLElement | null => {
    if (!(target instanceof Element)) return null;
    const stage = target.closest<HTMLElement>('[data-pipeline-stage]');
    return stage && stage.closest('#pipelineRunCard') ? stage : null;
  };

  // The phase a pointer or focus target stands for: a timeline segment or a stage detail card.
  const highlightPhaseFrom = (target: EventTarget | null | undefined): string | null => {
    const stage = timelineStageFrom(target ?? null);
    if (stage) return stage.getAttribute('data-pipeline-stage');
    if (!(target instanceof Element)) return null;
    const group = target.closest<HTMLElement>('#pipelineStageDetails [data-progress-phase]');
    return group?.getAttribute('data-progress-phase') ?? null;
  };

  const syncStageHighlight = (focusedTarget?: EventTarget | null): void => {
    const resolvedFocus = focusedTarget === undefined ? document.activeElement : focusedTarget;
    const phase = hoveredPhase ?? highlightPhaseFrom(resolvedFocus);

    document.querySelectorAll<HTMLElement>('#pipelineRunCard [data-pipeline-stage]').forEach((seg) => {
      seg.classList.toggle('is-highlighted', seg.getAttribute('data-pipeline-stage') === phase);
    });
    document.querySelectorAll<HTMLElement>('#pipelineStageDetails [data-progress-phase]').forEach((group) => {
      group.classList.toggle('is-highlighted', group.getAttribute('data-progress-phase') === phase);
    });
  };

  const revealStageCard = (stage: HTMLElement | null): void => {
    if (stageRevealTimer) {
      clearTimeout(stageRevealTimer);
      stageRevealTimer = null;
    }
    if (!stage || destroyed) return;
    stageRevealTimer = setTimeout(() => {
      stageRevealTimer = null;
      if (destroyed || !stage.isConnected) return;
      const phase = stage.getAttribute('data-pipeline-stage');
      const group = Array.from(
        document.querySelectorAll<HTMLElement>('#pipelineStageDetails [data-progress-phase]'),
      ).find((item) => item.getAttribute('data-progress-phase') === phase);
      if (!group) return;

      const bounds = group.getBoundingClientRect();
      const topInset = parseFloat(window.getComputedStyle(group).scrollMarginTop) || 16;
      const availableHeight = window.innerHeight - topInset - 16;
      const visibleHeight = Math.min(bounds.height, availableHeight);
      if (bounds.top >= topInset && bounds.top + visibleHeight <= window.innerHeight - 16) return;

      const timeline = stage.closest<HTMLElement>('#analyticsPipelineTimeline');
      if (!timeline) return;

      const currentY = window.scrollY;
      let targetY =
        bounds.top < topInset || bounds.height > availableHeight
          ? currentY + bounds.top - topInset
          : currentY + bounds.bottom + 16 - window.innerHeight;
      const barLimit = Math.max(0, currentY + timeline.getBoundingClientRect().top - topInset);
      targetY = Math.max(0, Math.min(targetY, barLimit));
      if (Math.abs(targetY - currentY) < 1) return;

      window.scrollTo({ top: targetY, behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
    }, 180);
  };

  const initStageHighlight = (): void => {
    const card = byId('pipelineRunCard');
    if (!card) return;

    const onMouseOver = (event: MouseEvent): void => {
      const nextStage = timelineStageFrom(event.target);
      if (nextStage !== hoveredPipelineStage) revealStageCard(nextStage);
      hoveredPipelineStage = nextStage;
      hoveredPhase = highlightPhaseFrom(event.target);
      syncStageHighlight();
    };
    const onMouseOut = (event: MouseEvent): void => {
      const nextStage = timelineStageFrom(event.relatedTarget);
      if (nextStage !== hoveredPipelineStage) revealStageCard(nextStage);
      hoveredPipelineStage = nextStage;
      hoveredPhase = highlightPhaseFrom(event.relatedTarget);
      syncStageHighlight();
    };
    const onFocusIn = (event: FocusEvent): void => {
      syncStageHighlight();
      revealStageCard(timelineStageFrom(event.target));
    };
    const onFocusOut = (event: FocusEvent): void => {
      syncStageHighlight(event.relatedTarget);
      revealStageCard(hoveredPipelineStage || timelineStageFrom(event.relatedTarget));
    };

    card.addEventListener('mouseover', onMouseOver);
    card.addEventListener('mouseout', onMouseOut);
    card.addEventListener('focusin', onFocusIn);
    card.addEventListener('focusout', onFocusOut);

    cleanups.push(() => {
      card.removeEventListener('mouseover', onMouseOver);
      card.removeEventListener('mouseout', onMouseOut);
      card.removeEventListener('focusin', onFocusIn);
      card.removeEventListener('focusout', onFocusOut);
      if (stageRevealTimer) {
        clearTimeout(stageRevealTimer);
        stageRevealTimer = null;
      }
    });
  };

  const syncTimelinePlan = (status: PipelineStatusResponse): void => {
    const timeline = byId('analyticsPipelineTimeline');
    const roots = rootStages(status);
    if (!timeline || !roots.length) return;

    stages = roots.map((spec) => spec.id);
    roots.forEach((spec, index) => {
      let stageEl = Array.from(timeline.children).find(
        (item): item is HTMLElement =>
          item instanceof HTMLElement && item.getAttribute('data-pipeline-stage') === spec.id,
      );
      if (!stageEl) {
        stageEl = element('div', 'pipeline-timeline__stage');
        stageEl.tabIndex = 0;
        stageEl.setAttribute('data-pipeline-stage', spec.id);
        stageEl.style.setProperty('--stage-size', '1');

        const labelWrap = element('div', 'pipeline-timeline__label');
        const labelSpan = element('span');
        labelSpan.setAttribute('data-stage-label', '');
        labelWrap.appendChild(labelSpan);

        const track = element('div', 'pipeline-timeline__track');
        const fill = element('span', 'pipeline-timeline__fill');
        const dur = element('strong');
        dur.setAttribute('data-stage-duration', '');
        const stateIcon = element('span', 'pipeline-timeline__state');
        stateIcon.setAttribute('data-stage-state', '');
        stateIcon.setAttribute('aria-hidden', 'true');
        track.append(fill, dur, stateIcon);

        const time = element('div', 'pipeline-timeline__time');
        time.setAttribute('data-stage-time', '');

        stageEl.append(labelWrap, track, time);
      }
      const label = stageEl.querySelector('[data-stage-label]');
      if (label) {
        setTextIfChanged(label, spec.label);
        label.setAttribute('data-stage-label-full', spec.label);
      }
      placeChild(timeline, stageEl, index);
    });

    Array.from(timeline.children).forEach((child) => {
      const id = child.getAttribute('data-pipeline-stage');
      if (!id || !stages.includes(id)) child.remove();
    });
  };

  const renderStageDetails = (status: PipelineStatusResponse): void => {
    const container = byId('pipelineStageDetails');
    if (!container) return;

    const plan = Array.isArray(status.stage_plan) ? status.stage_plan : [];
    const states = status.stage_states ?? {};
    const roots = rootStages(status);
    const visiblePhases = new Set<string>();
    let phaseIndex = 0;

    for (const phase of roots) {
      const children = plan
        .filter((spec) => Boolean(spec) && spec.parent_id === phase.id)
        .toSorted((a, b) => (a.order ?? 0) - (b.order ?? 0));
      if (!children.length) continue;

      visiblePhases.add(phase.id);
      const group = ensureStageGroup(container, phase);
      placeChild(container, group, phaseIndex++);

      const summaryLabel = group.querySelector('.pipeline-stage-detail__label');
      const summaryCount = group.querySelector('.pipeline-stage-detail__count');
      const list = group.querySelector('.pipeline-substage-list');
      setTextIfChanged(summaryLabel, phase.label);
      group.setAttribute('title', phase.description || phase.label);
      if (!list) continue;

      let finished = 0;
      let failed = false;
      let live = false;
      const childIds = new Set<string>();

      children.forEach((spec, index) => {
        childIds.add(spec.id);
        const state: PipelineStageState = states[spec.id] ?? { status: 'waiting' };
        const item = ensureSubstage(list, spec);
        placeChild(list, item, index);
        const statusName = state.status || 'waiting';
        item.className = `pipeline-substage is-${statusName}`;
        item.setAttribute('title', state.error || state.reason || spec.description || spec.label);
        setTextIfChanged(item.querySelector('.pipeline-substage__label'), spec.label);
        const statusSummary = renderProgressState(item.querySelector('.pipeline-substage__status'), state);
        item.setAttribute('aria-label', `${spec.label}: ${statusSummary}`);
        const markerText =
          statusName === 'complete'
            ? '✓'
            : statusName === 'failed'
              ? '!'
              : statusName === 'reused'
                ? '♻︎'
                : statusName === 'skipped'
                  ? '–'
                  : '';
        setTextIfChanged(item.querySelector('.pipeline-substage__marker'), markerText);
        if (statusName === 'complete' || statusName === 'reused' || statusName === 'skipped') {
          finished += 1;
        }
        if (statusName === 'failed') failed = true;
        if (statusName === 'running') live = true;
      });

      Array.from(list.querySelectorAll('[data-progress-stage]')).forEach((item) => {
        const id = item.getAttribute('data-progress-stage');
        if (!id || !childIds.has(id)) item.remove();
      });

      const waiting = !live && !failed && finished === 0;
      const complete = !live && !failed && finished === children.length;
      const countText = failed ? 'Failed' : `${finished}/${children.length}`;
      const countDescription = failed
        ? 'Needs attention'
        : live
          ? `Running · ${finished} of ${children.length} finished`
          : waiting
            ? `Waiting · 0 of ${children.length} finished`
            : `${finished} of ${children.length} finished`;
      setTextIfChanged(summaryCount, countText);
      if (summaryCount) {
        summaryCount.setAttribute('title', countDescription);
        summaryCount.setAttribute('aria-label', countDescription);
      }
      group.classList.toggle('is-active', live);
      group.classList.toggle('is-failed', failed);
      group.classList.toggle('is-complete', complete);
      group.classList.toggle('is-waiting', waiting);
    }

    Array.from(container.querySelectorAll('[data-progress-phase]')).forEach((group) => {
      const id = group.getAttribute('data-progress-phase');
      if (!id || !visiblePhases.has(id)) group.remove();
    });
    container.style.setProperty(
      '--pipeline-stage-count',
      String(Math.max(1, Math.min(visiblePhases.size, 8))),
    );
    container.hidden = visiblePhases.size === 0;
    syncStageHighlight();
  };

  const stageDurationSeconds = (
    entry: { duration_seconds?: number | null } | null | undefined,
    active: boolean,
    status: PipelineStatusResponse,
  ): number | null => {
    if (entry && typeof entry.duration_seconds === 'number') {
      return Math.max(0, entry.duration_seconds);
    }
    if (active) {
      return elapsedSeconds(status.phase_started_at || status.started_at);
    }
    return null;
  };

  const renderPipeline = (status: PipelineStatusResponse): void => {
    const card = byId('pipelineRunCard');
    if (!card || !status) return;

    latestStatus = status;
    syncTimelinePlan(status);
    const running = status.status === 'running';
    const failed = status.status === 'failed';
    const currentPhase = normalizedPhase(failed ? status.failed_phase : status.phase);
    const currentIndex = stages.indexOf(currentPhase);
    const history = historyByPhase(status);
    const outcomes = status.phase_outcomes ?? {};
    const completedAt =
      status.finished_at ||
      status.last_pipeline_data_import_ended_at ||
      card.getAttribute('data-last-completed');
    const successful = !running && !failed && Boolean(completedAt);
    const warnings = status.warnings ?? [];
    const title = byId('analyticsPipelineTitle');
    const message = byId('analyticsPipelineMessage');
    const badge = byId('analyticsPipelineStatus');
    const elapsed = byId('analyticsPipelineElapsed');
    const detail = byId('analyticsPipelineDetail');
    const failure = failed ? failureDetails(status) : null;

    const setMessage = (text: string): void => {
      if (!message) return;
      setTextIfChanged(message, text);
      message.hidden = !text;
    };

    card.classList.toggle('is-running', running);
    card.classList.toggle('is-failed', failed);

    if (running) {
      setTextIfChanged(title, 'Pipeline update in progress');
      setMessage(status.message || 'Preparing the next analytics snapshot.');
      setHtmlIfChanged(badge, '<span class="pipeline-run-card__dot"></span>Running');
      const runStarted = toDate(status.started_at);
      setTextIfChanged(
        elapsed,
        runStarted ? `Elapsed ${formatDuration((Date.now() - runStarted.getTime()) / 1000)}` : 'Running',
      );
    } else if (failed) {
      setTextIfChanged(
        title,
        status.dataset_published
          ? 'Dataset published; follow-up failed'
          : 'Latest pipeline run failed',
      );
      setMessage(
        failure
          ? failure.reason
          : status.last_error ||
              status.message ||
              'The previous analytics snapshot remains available below.',
      );
      setHtmlIfChanged(badge, '<span class="pipeline-run-card__dot"></span>Needs attention');
      setTextIfChanged(
        elapsed,
        status.finished_at ? `Stopped ${formatTime(status.finished_at)}` : 'Stopped',
      );
    } else if (successful) {
      setTextIfChanged(
        title,
        warnings.length
          ? status.dataset_published
            ? 'Dataset published with warnings'
            : 'Latest run needs attention'
          : 'Latest run complete',
      );
      setMessage(warnings.join('\n'));
      setHtmlIfChanged(
        badge,
        `<span class="pipeline-run-card__dot"></span>${warnings.length ? 'Needs attention' : 'Complete'}`,
      );
      const completedDate = toDate(completedAt);
      setTextIfChanged(
        elapsed,
        completedDate ? `Completed ${completedDate.toLocaleString()}` : 'Completion time unknown',
      );
    } else {
      setTextIfChanged(title, 'Waiting for first pipeline run');
      setMessage('');
      setHtmlIfChanged(badge, '<span class="pipeline-run-card__dot"></span>Waiting');
      setTextIfChanged(elapsed, 'Not started');
    }

    if (message) {
      if (failure) message.title = failure.error;
      else message.removeAttribute('title');
    }
    if (detail) {
      setTextIfChanged(detail, failure ? failure.where : '');
      detail.hidden = !failure;
    }

    card.querySelectorAll<HTMLElement>('[data-pipeline-stage]').forEach((stageElement) => {
      const phase = stageElement.getAttribute('data-pipeline-stage') ?? '';
      const index = stages.indexOf(phase);
      let entry: { duration_seconds?: number | null; started_at?: string | null; status?: string | null } | null =
        history[phase] ?? null;
      let outcome: string | null = outcomes[phase] ?? null;
      const rootState = status.stage_states?.[phase];
      let complete =
        successful ||
        outcome === 'reused' ||
        outcome === 'skipped' ||
        ((running || failed) && (index < currentIndex || (Boolean(entry) && entry?.status !== 'failed')));
      let active = running && index === currentIndex;
      let stageFailed = failed && index === currentIndex;

      if (rootState) {
        complete =
          rootState.status === 'complete' ||
          rootState.status === 'reused' ||
          rootState.status === 'skipped';
        active = running && rootState.status === 'running';
        stageFailed = rootState.status === 'failed';
        outcome =
          rootState.status === 'reused' || rootState.status === 'skipped' ? rootState.status : null;
        entry = rootState.finished_at ? rootState : null;
      }

      const stageSeconds = stageDurationSeconds(entry, active || stageFailed, status);
      // Use CSS template weights only when idle with no recorded duration from either history or stage_states.
      const useTemplateWeight = !running && !failed && !entry;
      const progress = complete || active || stageFailed ? 1 : 0;
      const fill = stageElement.querySelector<HTMLElement>('.pipeline-timeline__fill');
      const duration = stageElement.querySelector<HTMLElement>('[data-stage-duration]');
      const timestamp = stageElement.querySelector<HTMLElement>('[data-stage-time]');
      const stateIcon = stageElement.querySelector<HTMLElement>('[data-stage-state]');

      const waitingStage = !complete && !active && !stageFailed;
      stageElement.classList.toggle('is-complete', complete);
      stageElement.classList.toggle('is-active', active);
      stageElement.classList.toggle('is-failed', stageFailed);
      stageElement.classList.toggle('is-waiting', waitingStage);
      if (fill) fill.style.width = `${(progress * 100).toFixed(1)}%`;
      setStageWeight(stageElement, stageSeconds, useTemplateWeight);
      if (stateIcon) {
        stateIcon.classList.toggle('is-complete', complete);
        stateIcon.classList.toggle('is-active', active);
        stateIcon.classList.toggle('is-failed', stageFailed);
        stateIcon.textContent = complete ? '✓' : stageFailed ? '!' : '';
      }

      if (outcome === 'reused') {
        setTextIfChanged(duration, 'Reused');
        setStageTimestamp(timestamp, entry?.started_at, 'Reuse decided at');
      } else if (outcome === 'skipped') {
        setTextIfChanged(duration, 'Skipped');
        setStageTimestamp(timestamp, entry?.started_at, 'Skip decided at');
      } else if (entry) {
        setTextIfChanged(duration, formatDuration(entry.duration_seconds));
        setStageTimestamp(timestamp, entry.started_at, 'Started at');
      } else if (active) {
        setTextIfChanged(duration, stageSeconds ? formatDuration(stageSeconds) : '0s');
        setStageTimestamp(timestamp, status.phase_started_at || status.started_at, 'Started at');
      } else if (complete) {
        setTextIfChanged(duration, 'Complete');
        setStageTimestamp(timestamp, null, 'Started at');
      } else if (stageFailed) {
        setTextIfChanged(duration, 'Failed');
        setStageTimestamp(timestamp, status.finished_at, 'Stopped at');
      } else {
        setTextIfChanged(duration, 'Waiting');
        setStageTimestamp(timestamp, null, 'Started at');
      }
    });

    renderStageDetails(status);
    syncStageLabelTooltips();
  };

  const initSectionNavigation = (): void => {
    const nav = document.querySelector<HTMLElement>('.stats-section-nav');
    if (!nav) return;
    const links = Array.from(nav.querySelectorAll<HTMLAnchorElement>('.stats-section-nav__link'));
    if (!links.length) return;

    const stickyShell = nav.closest<HTMLElement>('.stats-section-nav-shell') ?? nav;
    const indicator = nav.querySelector<HTMLElement>('.stats-section-nav__indicator');
    let scrollTimer: ReturnType<typeof setTimeout> | null = null;
    let indicatorFrame: number | null = null;
    let observerLockedUntil = 0;

    const sections = links
      .map((link) => {
        const href = link.getAttribute('href');
        return href ? document.querySelector<HTMLElement>(href) : null;
      })
      .filter((sec): sec is HTMLElement => sec !== null);

    const syncSectionScrollOffset = (): void => {
      const stickyTop = parseFloat(window.getComputedStyle(stickyShell).top) || 0;
      const offsetOwner = nav.closest<HTMLElement>('.stats-page') ?? document.documentElement;
      offsetOwner.style.setProperty(
        '--stats-section-scroll-offset',
        `${Math.ceil(stickyTop + stickyShell.offsetHeight + 16)}px`,
      );
    };

    const keepLinkVisible = (link: HTMLElement, smooth: boolean): void => {
      if (nav.scrollWidth <= nav.clientWidth) return;
      const targetLeft = link.offsetLeft - (nav.clientWidth - link.offsetWidth) / 2;
      if (typeof nav.scrollTo === 'function') {
        nav.scrollTo({
          left: Math.max(0, targetLeft),
          behavior: smooth && !prefersReducedMotion() ? 'smooth' : 'auto',
        });
      }
    };

    const moveIndicator = (link: HTMLElement | null, animate: boolean): void => {
      if (!indicator || !link) return;
      if (!animate) nav.classList.remove('is-ready');
      nav.style.setProperty('--stats-nav-indicator-x', `${link.offsetLeft}px`);
      nav.style.setProperty('--stats-nav-indicator-width', `${link.offsetWidth}px`);
      if (!animate) {
        if (indicatorFrame !== null) window.cancelAnimationFrame(indicatorFrame);
        indicatorFrame = window.requestAnimationFrame(() => {
          indicatorFrame = null;
          nav.classList.add('is-ready');
        });
      } else {
        nav.classList.add('is-ready');
      }
    };

    const setActiveLink = (
      link: HTMLAnchorElement,
      options: { animate?: boolean } = {},
    ): void => {
      links.forEach((candidate) => {
        const active = candidate === link;
        candidate.classList.toggle('is-active', active);
        if (active) candidate.setAttribute('aria-current', 'location');
        else candidate.removeAttribute('aria-current');
      });
      moveIndicator(link, options.animate !== false);
      keepLinkVisible(link, options.animate !== false);
    };

    const hashLink = links.find((link) => link.getAttribute('href') === window.location.hash);
    const initialLink =
      hashLink ?? links.find((link) => link.classList.contains('is-active')) ?? links[0];
    syncSectionScrollOffset();
    if (initialLink) setActiveLink(initialLink, { animate: false });

    const linkHandlers: Array<[HTMLAnchorElement, (event: MouseEvent) => void]> = [];
    for (const link of links) {
      const onClick = (event: MouseEvent): void => {
        const href = link.getAttribute('href');
        const target = href ? document.querySelector<HTMLElement>(href) : null;
        if (!target || !href) return;
        event.preventDefault();
        if (scrollTimer) clearTimeout(scrollTimer);
        const reduced = prefersReducedMotion();
        syncSectionScrollOffset();
        setActiveLink(link, { animate: true });
        observerLockedUntil = Date.now() + (reduced ? 0 : 700);
        window.history.replaceState(null, '', href);
        scrollTimer = setTimeout(() => {
          scrollTimer = null;
          target.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'start' });
        }, reduced ? 0 : 80);
      };
      link.addEventListener('click', onClick);
      linkHandlers.push([link, onClick]);
    }

    const syncActiveSection = (): void => {
      if (Date.now() < observerLockedUntil || !sections.length) return;
      const line = stickyShell.getBoundingClientRect().bottom + 24;
      let current = sections[0];
      if (isScrolledToBottom()) {
        current = sections[sections.length - 1];
      } else {
        for (const section of sections) {
          if (section.getBoundingClientRect().top <= line) current = section;
        }
      }
      if (!current) return;
      const activeLink = links.find((link) => link.getAttribute('href') === `#${current.id}`);
      if (activeLink && !activeLink.classList.contains('is-active')) {
        setActiveLink(activeLink, { animate: true });
      }
    };

    const onResize = (): void => {
      const active = nav.querySelector<HTMLElement>('.stats-section-nav__link.is-active');
      syncSectionScrollOffset();
      moveIndicator(active, false);
    };

    const spy = createScrollSpy({
      resolveActive: syncActiveSection,
      onResize,
      capture: true,
    });

    cleanups.push(() => {
      if (scrollTimer) {
        clearTimeout(scrollTimer);
        scrollTimer = null;
      }
      if (indicatorFrame !== null) {
        window.cancelAnimationFrame(indicatorFrame);
        indicatorFrame = null;
      }
      linkHandlers.forEach(([link, handler]) => link.removeEventListener('click', handler));
      spy.destroy();
    });
  };

  initSectionNavigation();
  initStageHighlight();

  const onStatusUpdate = (event: CustomEvent<PipelineStatusResponse>): void => {
    renderPipeline(event.detail ?? ({} as PipelineStatusResponse));
  };
  document.addEventListener('pipeline-status:update', onStatusUpdate);

  if (window.latestPipelineStatus) {
    renderPipeline(window.latestPipelineStatus);
  }

  progressTimer = setInterval(() => {
    if (latestStatus && latestStatus.status === 'running') {
      renderPipeline(latestStatus);
    }
  }, 1000);

  window.addEventListener('resize', syncStageLabelTooltips);

  const destroy = (): void => {
    if (destroyed) return;
    destroyed = true;
    document.removeEventListener('pipeline-status:update', onStatusUpdate);
    window.removeEventListener('resize', syncStageLabelTooltips);
    window.removeEventListener('pagehide', onPageHide);
    if (progressTimer) {
      clearInterval(progressTimer);
      progressTimer = null;
    }
    cleanups.reverse().forEach((fn) => fn());
  };

  const onPageHide = (event: PageTransitionEvent): void => {
    if (event.persisted) return;
    destroy();
  };
  window.addEventListener('pagehide', onPageHide);

  return { renderPipeline, destroy };
}
