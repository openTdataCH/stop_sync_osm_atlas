import {
  bindMobileFilters,
  MobileFilters,
  type MobileFiltersController,
} from '../../frontend/src/components/mobile-filters';

describe('MobileFilters', () => {
  const controllers: MobileFiltersController[] = [];

  beforeEach(() => {
    document.body.innerHTML = `
      <div class="top-filters-overlay">
        <button id="mobileFiltersToggle" aria-expanded="false">Filters</button>
        <div class="mobile-filters-panel"></div>
      </div>
      <button id="outside">Outside</button>
    `;
  });

  afterEach(() => {
    controllers.splice(0).forEach((controller) => controller.destroy());
    document.body.innerHTML = '';
  });

  test('exposes MobileFilters.bind matching bindMobileFilters', () => {
    expect(MobileFilters.bind).toBe(bindMobileFilters);
  });

  test('binds configurable elements and emits open-state changes', () => {
    const onOpenChange = jest.fn();
    const controller = bindMobileFilters({
      elements: {
        overlay: document.querySelector<HTMLElement>('.top-filters-overlay'),
        toggle: '#mobileFiltersToggle',
      },
      onOpenChange,
    });
    controllers.push(controller);

    document.getElementById('mobileFiltersToggle')?.click();

    expect(controller.isOpen()).toBe(true);
    expect(document.querySelector('.top-filters-overlay')?.classList.contains('is-mobile-open')).toBe(
      true,
    );
    expect(document.getElementById('mobileFiltersToggle')?.getAttribute('aria-expanded')).toBe(
      'true',
    );
    expect(onOpenChange).toHaveBeenCalledWith(
      true,
      expect.objectContaining({ source: 'toggle', event: expect.any(Event) }),
    );

    controller.setOpen(false);

    expect(controller.isOpen()).toBe(false);
    expect(document.querySelector('.top-filters-overlay')?.classList.contains('is-mobile-open')).toBe(
      false,
    );
    expect(document.getElementById('mobileFiltersToggle')?.getAttribute('aria-expanded')).toBe(
      'false',
    );
    expect(onOpenChange).toHaveBeenLastCalledWith(
      false,
      expect.objectContaining({ source: 'api', event: null }),
    );
  });

  test('defaults overlay to .top-filters-overlay and closes on outside click and Escape', () => {
    const onOpenChange = jest.fn();
    const controller = bindMobileFilters({
      elements: { toggle: '#mobileFiltersToggle' },
      closeOnOutsideClick: true,
      closeOnEscape: true,
      onOpenChange,
    });
    controllers.push(controller);

    controller.setOpen(true);
    document.getElementById('outside')?.click();

    expect(controller.isOpen()).toBe(false);
    expect(onOpenChange).toHaveBeenLastCalledWith(
      false,
      expect.objectContaining({ source: 'outside-click' }),
    );

    controller.setOpen(true);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));

    expect(controller.isOpen()).toBe(false);
    expect(onOpenChange).toHaveBeenLastCalledWith(
      false,
      expect.objectContaining({ source: 'escape' }),
    );
  });

  test('destroy removes toggle and document listeners even if options are mutated later', () => {
    const onOpenChange = jest.fn();
    const options = {
      elements: { toggle: '#mobileFiltersToggle' },
      isOpen: true,
      closeOnOutsideClick: true,
      closeOnEscape: true,
      onOpenChange,
    };
    const controller = bindMobileFilters(options);

    options.closeOnOutsideClick = false;
    options.closeOnEscape = false;

    controller.destroy();
    document.getElementById('mobileFiltersToggle')?.click();
    document.getElementById('outside')?.click();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));

    expect(controller.isOpen()).toBe(true);
    expect(document.querySelector('.top-filters-overlay')?.classList.contains('is-mobile-open')).toBe(
      true,
    );
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  test('fails clearly when the configured pair is incomplete', () => {
    expect(() =>
      bindMobileFilters({
        elements: { overlay: '#missing-overlay', toggle: '#mobileFiltersToggle' },
      }),
    ).toThrow('MobileFilters.bind requires an overlay element');

    expect(() =>
      bindMobileFilters({
        elements: { overlay: '.top-filters-overlay', toggle: '#missing-toggle' },
      }),
    ).toThrow('MobileFilters.bind requires a toggle element');
  });
});
