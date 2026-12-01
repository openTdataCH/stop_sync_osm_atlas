/**
 * Mobile filter drawer toggle controller with optional outside-click and Escape closing.
 */
import { resolveElement } from '../shared/dom';

const DEFAULT_OVERLAY_SELECTOR = '.top-filters-overlay';

export interface MobileFiltersElements {
  overlay?: string | HTMLElement | null;
  toggle?: string | HTMLElement | null;
}

export interface MobileFiltersChangeMeta {
  source: string;
  event: Event | null;
}

export interface MobileFiltersOptions {
  elements?: MobileFiltersElements;
  isOpen?: boolean;
  closeOnOutsideClick?: boolean;
  closeOnEscape?: boolean;
  onOpenChange?: (isOpen: boolean, meta: MobileFiltersChangeMeta) => void;
}

export interface MobileFiltersController {
  setOpen(nextOpen: boolean, source?: string, event?: Event | null): void;
  toggle(source?: string, event?: Event | null): void;
  isOpen(): boolean;
  destroy(): void;
}

function applyOpenState(overlay: HTMLElement, toggle: HTMLElement, isOpen: boolean): void {
  overlay.classList.toggle('is-mobile-open', isOpen);
  toggle.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
}

/**
 * Bind one configured mobile-filter overlay/toggle pair.
 *
 * `elements.overlay` defaults to `.top-filters-overlay`; `elements.toggle` is required.
 */
export function bindMobileFilters(options: MobileFiltersOptions = {}): MobileFiltersController {
  const configured = options.elements ?? {};
  const resolvedOverlay = resolveElement<HTMLElement>(
    configured.overlay === undefined ? DEFAULT_OVERLAY_SELECTOR : configured.overlay,
  );
  const resolvedToggle = resolveElement<HTMLElement>(configured.toggle);

  if (!resolvedOverlay) {
    throw new Error('MobileFilters.bind requires an overlay element');
  }
  if (!resolvedToggle) {
    throw new Error('MobileFilters.bind requires a toggle element');
  }

  const overlay: HTMLElement = resolvedOverlay;
  const toggleEl: HTMLElement = resolvedToggle;

  let destroyed = false;
  let open =
    options.isOpen !== undefined
      ? Boolean(options.isOpen)
      : overlay.classList.contains('is-mobile-open');

  const closeOnOutsideClick = Boolean(options.closeOnOutsideClick);
  const closeOnEscape = Boolean(options.closeOnEscape);

  function notify(source?: string, event?: Event | null): void {
    options.onOpenChange?.(open, {
      source: source || 'api',
      event: event ?? null,
    });
  }

  function setOpen(nextOpen: boolean, source?: string, event?: Event | null): void {
    if (destroyed) return;
    const next = Boolean(nextOpen);
    const changed = open !== next;
    open = next;
    applyOpenState(overlay, toggleEl, open);
    if (changed) notify(source, event);
  }

  function toggle(source?: string, event?: Event | null): void {
    setOpen(!open, source || 'api', event);
  }

  const handleToggle = (event: MouseEvent): void => {
    event.preventDefault();
    toggle('toggle', event);
  };

  const handleOutsideClick = (event: MouseEvent): void => {
    if (!open) return;
    if (event.target instanceof Node && (overlay.contains(event.target) || toggleEl.contains(event.target))) {
      return;
    }
    setOpen(false, 'outside-click', event);
  };

  const handleKeydown = (event: KeyboardEvent): void => {
    if (open && event.key === 'Escape') {
      setOpen(false, 'escape', event);
    }
  };

  toggleEl.addEventListener('click', handleToggle);
  if (closeOnOutsideClick) {
    document.addEventListener('click', handleOutsideClick);
  }
  if (closeOnEscape) {
    document.addEventListener('keydown', handleKeydown);
  }

  applyOpenState(overlay, toggleEl, open);

  return {
    setOpen,
    toggle,
    isOpen(): boolean {
      return open;
    },
    destroy(): void {
      if (destroyed) return;
      destroyed = true;

      toggleEl.removeEventListener('click', handleToggle);
      if (closeOnOutsideClick) {
        document.removeEventListener('click', handleOutsideClick);
      }
      if (closeOnEscape) {
        document.removeEventListener('keydown', handleKeydown);
      }
    },
  };
}

export const MobileFilters = Object.freeze({
  bind: bindMobileFilters,
});
