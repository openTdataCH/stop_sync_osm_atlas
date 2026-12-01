import { initTheme, type ThemeController } from '../../frontend/src/shared/theme';

interface MockSystemTheme {
  change(nextDark: boolean): void;
}

function mockSystemTheme(dark: boolean): MockSystemTheme {
  const listeners: Array<() => void> = [];
  const media = {
    matches: dark,
    media: '(prefers-color-scheme: dark)',
    onchange: null,
    addEventListener: (_type: string, listener: () => void) => {
      listeners.push(listener);
    },
    removeEventListener: (_type: string, listener: () => void) => {
      const idx = listeners.indexOf(listener);
      if (idx >= 0) listeners.splice(idx, 1);
    },
    addListener: jest.fn(),
    removeListener: jest.fn(),
    dispatchEvent: jest.fn(() => true),
  } as unknown as MediaQueryList;

  Object.defineProperty(window, 'matchMedia', {
    value: jest.fn(() => media),
    writable: true,
    configurable: true,
  });

  return {
    change(nextDark: boolean) {
      Object.defineProperty(media, 'matches', { value: nextDark, configurable: true });
      listeners.slice().forEach((listener) => listener());
    },
  };
}

describe('Theme', () => {
  const originalMatchMedia = window.matchMedia;
  let controller: ThemeController | null = null;

  beforeEach(() => {
    window.localStorage.clear();
    document.documentElement.removeAttribute('data-bs-theme');
    document.body.innerHTML = `
      <i data-theme-icon class="fas fa-adjust"></i>
      <button data-theme-choice="system"></button>
      <button data-theme-choice="light"></button>
      <button data-theme-choice="dark"></button>
    `;
  });

  afterEach(() => {
    controller?.destroy();
    controller = null;
    delete window.Theme;
    Object.defineProperty(window, 'matchMedia', {
      value: originalMatchMedia,
      writable: true,
      configurable: true,
    });
  });

  test('follows the system preference when nothing is stored', () => {
    mockSystemTheme(true);
    controller = initTheme();

    expect(document.documentElement.getAttribute('data-bs-theme')).toBe('dark');
    expect(controller.choice()).toBe('system');
  });

  test('a stored choice overrides the system preference', () => {
    mockSystemTheme(true);
    window.localStorage.setItem('theme', 'light');
    controller = initTheme();

    expect(controller.current()).toBe('light');
  });

  test('a theme control stores the choice, applies it and announces the change', () => {
    mockSystemTheme(false);
    controller = initTheme();
    const changes: string[] = [];
    const onThemeChange = (event: CustomEvent<{ theme: string }>): void => {
      changes.push(event.detail.theme);
    };
    document.addEventListener('themechange', onThemeChange);

    try {
      const darkBtn = document.querySelector<HTMLButtonElement>('[data-theme-choice="dark"]');
      const systemBtn = document.querySelector<HTMLButtonElement>('[data-theme-choice="system"]');
      const icon = document.querySelector<HTMLElement>('[data-theme-icon]');

      darkBtn?.click();

      expect(window.localStorage.getItem('theme')).toBe('dark');
      expect(controller.current()).toBe('dark');
      expect(changes).toEqual(['dark']);
      expect(darkBtn?.getAttribute('aria-checked')).toBe('true');
      expect(systemBtn?.classList.contains('active')).toBe(false);
      expect(icon?.className).toBe('fas fa-moon');
    } finally {
      document.removeEventListener('themechange', onThemeChange);
    }
  });

  test('choosing system forgets the choice and follows later system changes', () => {
    const system = mockSystemTheme(false);
    window.localStorage.setItem('theme', 'dark');
    controller = initTheme();

    controller.choose('system');
    expect(window.localStorage.getItem('theme')).toBeNull();
    expect(controller.current()).toBe('light');

    system.change(true);
    expect(controller.current()).toBe('dark');
  });

  test('an unknown stored value or unavailable storage falls back to the system preference', () => {
    mockSystemTheme(false);
    window.localStorage.setItem('theme', 'sepia');
    controller = initTheme();
    expect(controller.choice()).toBe('system');

    const getItem = jest.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    try {
      expect(controller.choice()).toBe('system');
      expect(controller.resolve('light')).toBe('light');
    } finally {
      getItem.mockRestore();
    }
  });
});
