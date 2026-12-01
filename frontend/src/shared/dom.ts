/**
 * Shared DOM, animation, form, and scroll-spy utilities.
 */

export function element<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string | number | null,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = String(text);
  return node;
}

export function resolveElement<T extends Element = HTMLElement>(
  target: string | T | null | undefined,
  root: ParentNode = document,
): T | null {
  if (!target) return null;
  if (typeof target === 'string') {
    return root.querySelector<T>(target);
  }
  return target;
}

export function byId<T extends HTMLElement = HTMLElement>(id: string): T | null {
  return document.getElementById(id) as T | null;
}

export function setText(target: Element | null, text: string): void {
  if (target) target.textContent = text;
}

export function setShown(
  target: HTMLElement | null,
  shown: boolean,
  mode: 'hidden' | 'display' = 'display',
): void {
  if (!target) return;
  if (mode === 'hidden') {
    target.hidden = !shown;
  } else {
    target.style.display = shown ? '' : 'none';
  }
}

/**
 * Restart a CSS animation/transition class cleanly by forcing reflow.
 */
export function replayAnimation(target: HTMLElement | null, className: string): void {
  if (!target) return;
  target.classList.remove(className);
  void target.offsetWidth;
  target.classList.add(className);
}

/**
 * Submit a GET filter form automatically when any matching select/control changes.
 */
export function bindAutoSubmit(
  formTarget: string | HTMLFormElement | null,
  controlSelector: string,
): () => void {
  const form = resolveElement<HTMLFormElement>(formTarget);
  if (!form) return () => {};

  const controls = Array.from(form.querySelectorAll<HTMLElement>(controlSelector));
  const onChange = (): void => {
    if (typeof form.requestSubmit === 'function') {
      form.requestSubmit();
    } else {
      form.submit();
    }
  };

  controls.forEach((control) => control.addEventListener('change', onChange));
  return () => {
    controls.forEach((control) => control.removeEventListener('change', onChange));
  };
}

/**
 * Run a callback immediately if the document is already parsed, otherwise on DOMContentLoaded.
 */
export function onReady(callback: () => void): void {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', callback, { once: true });
  } else {
    callback();
  }
}

export interface ScrollSpyOptions {
  /** Return the currently active key/index given the scroll position. */
  resolveActive: () => void;
  /** Optional resize callback; defaults to resolveActive. */
  onResize?: () => void;
  /** Listen on scroll in capture phase so scrolling sub-containers also trigger updates. */
  capture?: boolean;
}

export interface ScrollSpyHandle {
  schedule(): void;
  destroy(): void;
}

/**
 * Shared requestAnimationFrame-throttled scroll-spy listener used by Data Analytics and Docs TOC.
 */
export function createScrollSpy(options: ScrollSpyOptions): ScrollSpyHandle {
  const capture = options.capture !== false;
  let frame: number | null = null;
  let destroyed = false;

  const run = (): void => {
    frame = null;
    if (destroyed) return;
    options.resolveActive();
  };

  const schedule = (): void => {
    if (destroyed || frame !== null) return;
    frame = window.requestAnimationFrame(run);
  };

  const handleResize = (): void => {
    if (destroyed) return;
    if (options.onResize) {
      options.onResize();
    } else {
      schedule();
    }
  };

  window.addEventListener('scroll', schedule, { passive: true, capture });
  window.addEventListener('resize', handleResize, { passive: true });

  return {
    schedule,
    destroy(): void {
      if (destroyed) return;
      destroyed = true;
      if (frame !== null) {
        window.cancelAnimationFrame(frame);
        frame = null;
      }
      window.removeEventListener('scroll', schedule, { capture });
      window.removeEventListener('resize', handleResize);
    },
  };
}
