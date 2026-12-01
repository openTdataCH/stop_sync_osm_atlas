/**
 * Colour theme controller.
 *
 * Bundled as a synchronous IIFE (`static/js/theme.js`) and loaded in <head>
 * before stylesheets so the page paints in the right theme with zero flash.
 * Also exports initTheme() cleanly for Jest unit tests.
 */
import type { ResolvedTheme, ThemeApi, ThemeChoice } from '../../types/vendor';

const STORAGE_KEY = 'theme';
const CHOICES: readonly ThemeChoice[] = ['system', 'light', 'dark'];
const ICONS: Record<ThemeChoice, string> = {
  system: 'fa-adjust',
  light: 'fa-sun',
  dark: 'fa-moon',
};

function isThemeChoice(value: string | null): value is ThemeChoice {
  return value === 'system' || value === 'light' || value === 'dark';
}

export interface ThemeController extends ThemeApi {
  destroy(): void;
}

export function initTheme(): ThemeController {
  const root = document.documentElement;
  const media =
    typeof window.matchMedia === 'function' ? window.matchMedia('(prefers-color-scheme: dark)') : null;

  const storedChoice = (): ThemeChoice => {
    try {
      const value = window.localStorage.getItem(STORAGE_KEY);
      return value === 'light' || value === 'dark' ? value : 'system';
    } catch {
      return 'system';
    }
  };

  const resolve = (choice: ThemeChoice): ResolvedTheme => {
    if (choice === 'light' || choice === 'dark') return choice;
    return media && media.matches ? 'dark' : 'light';
  };

  const syncControls = (choice: ThemeChoice): void => {
    document.querySelectorAll<HTMLElement>('[data-theme-choice]').forEach((control) => {
      const selected = control.getAttribute('data-theme-choice') === choice;
      control.classList.toggle('active', selected);
      control.setAttribute('aria-checked', selected ? 'true' : 'false');
    });
    document.querySelectorAll<HTMLElement>('[data-theme-icon]').forEach((icon) => {
      CHOICES.forEach((name) => icon.classList.remove(ICONS[name]));
      icon.classList.add(ICONS[choice]);
    });
  };

  const apply = (choice: ThemeChoice): void => {
    const theme = resolve(choice);
    if (root.getAttribute('data-bs-theme') !== theme) {
      root.setAttribute('data-bs-theme', theme);
      document.dispatchEvent(new CustomEvent('themechange', { detail: { theme } }));
    }
    syncControls(choice);
  };

  const choose = (choice: string | null): void => {
    const next: ThemeChoice = isThemeChoice(choice) ? choice : 'system';
    try {
      if (next === 'system') window.localStorage.removeItem(STORAGE_KEY);
      else window.localStorage.setItem(STORAGE_KEY, next);
    } catch {
      // Without storage the choice lasts for this page only.
    }
    apply(next);
  };

  apply(storedChoice());

  const followSystem = (): void => {
    if (storedChoice() === 'system') apply('system');
  };
  media?.addEventListener('change', followSystem);

  const onClick = (event: MouseEvent): void => {
    const target = event.target instanceof Element ? event.target : null;
    const control = target?.closest<HTMLElement>('[data-theme-choice]');
    if (control) choose(control.getAttribute('data-theme-choice'));
  };
  const onDomReady = (): void => {
    syncControls(storedChoice());
  };

  document.addEventListener('click', onClick);
  document.addEventListener('DOMContentLoaded', onDomReady);

  const api: ThemeController = {
    choose,
    choice: storedChoice,
    current: () => root.getAttribute('data-bs-theme'),
    resolve,
    destroy(): void {
      media?.removeEventListener('change', followSystem);
      document.removeEventListener('click', onClick);
      document.removeEventListener('DOMContentLoaded', onDomReady);
    },
  };

  window.Theme = api;
  return api;
}
