import {
  createPdfDialog,
  createSidebar,
  createToc,
  initDocsPortal,
  type DocsPdfDialogHandle,
  type DocsPdfExportParams,
  type DocsPortalHandle,
  type DocsSidebarHandle,
  type DocsTocHandle,
} from '../../frontend/src/docs/portal';
import type { DocsPartialResponse } from '../../frontend/types/api';

type NavItemSpec = readonly [slug: string, number: string, title: string];

function navLink(slug: string, number: string, title: string, extra = ''): string {
  const numberHtml = number ? `<span class="docs-nav-number">${number}</span> ` : '';
  return `<a class="docs-nav-link ${extra}" href="/docs/${slug}" data-doc-slug="${slug}">${numberHtml}<span class="docs-nav-title">${title}</span></a>`;
}

function section(key: string, root: NavItemSpec, items: readonly NavItemSpec[] = []): string {
  const toggle = items.length
    ? '<button class="docs-toggle" type="button" aria-expanded="false"><i></i></button>'
    : '';
  const subitems = items.length
    ? `<div class="docs-subitems collapse">${items.map((item) => navLink(...item)).join('')}</div>`
    : '';
  return `<div class="docs-section" data-section="${key}">
      <div class="docs-section-header">${navLink(...root, 'docs-section-link').replace('<a ', `<a data-section-link="${key}" `)}${toggle}</div>
      ${subitems}
    </div>`;
}

function sidebarHtml(): string {
  return `<nav id="docsSidebar">
    <input id="docsSidebarFilter">
    <div class="docs-collection" id="overview">
      ${section('overview-0', ['intro', '0', 'User guide'], [
        ['working_through_problems', '0.1', 'Working through problems'],
        ['glossary', '0.4', 'Glossary'],
      ])}
    </div>
    <p class="docs-audience-heading" data-audience="For developers">For developers</p>
    <div class="docs-collection" id="engine" data-audience="For developers">
      <div class="docs-collection-heading"><span class="docs-collection-label">Matching engine</span></div>
      ${section('engine-2', ['matching_process', 'E.2', 'Matching process'], [
        ['reference_matching', 'E.2.1', 'Reference matching'],
        ['name_matching', 'E.2.2', 'Name matching'],
      ])}
      ${section('engine-3', ['routes', 'E.3', 'Routes'], [
        ['route_pipeline_data_flow', 'E.3.1', 'Route pipeline data flow'],
      ])}
      ${section('engine-extra-changelog', ['engine_changelog', '', 'Matching engine changelog'])}
    </div>
    <p id="docsFilterEmpty" hidden>No pages match.</p>
  </nav>`;
}

const sectionEl = (key: string): HTMLElement =>
  document.querySelector<HTMLElement>(`.docs-section[data-section="${key}"]`)!;
const header = (key: string): HTMLElement =>
  sectionEl(key).querySelector<HTMLElement>('.docs-section-header')!;
const isOpen = (key: string): boolean =>
  sectionEl(key).querySelector('.docs-subitems')!.classList.contains('show');
const link = (slug: string): HTMLAnchorElement =>
  document.querySelector<HTMLAnchorElement>(`[data-doc-slug="${slug}"]`)!;
const stored = (): string[] =>
  JSON.parse(localStorage.getItem('docsSidebarExpanded') || '[]') as string[];
const visibleSections = (): Array<string | undefined> =>
  Array.from(document.querySelectorAll<HTMLElement>('.docs-section'))
    .filter((el) => !el.hidden)
    .map((el) => el.dataset.section);

describe('DocsPage sidebar', () => {
  let sidebar: DocsSidebarHandle;
  let input: HTMLInputElement;

  function type(text: string): void {
    input.value = text;
    input.dispatchEvent(new Event('input'));
  }

  function clickToggle(key: string): void {
    sectionEl(key)
      .querySelector('.docs-toggle')!
      .dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  }

  beforeEach(() => {
    localStorage.clear();
    document.body.innerHTML = sidebarHtml();
    input = document.getElementById('docsSidebarFilter') as HTMLInputElement;
    sidebar = createSidebar({
      sidebar: document.getElementById('docsSidebar'),
      input,
      empty: document.getElementById('docsFilterEmpty'),
    });
  });

  afterEach(() => {
    sidebar.destroy();
    document.body.innerHTML = '';
  });

  test('marks the page being read and opens its section', () => {
    sidebar.markActive('reference_matching', 'engine-2');

    const current = Array.from(document.querySelectorAll('[aria-current="page"]'));
    expect(current).toEqual([link('reference_matching')]);
    expect(link('reference_matching').classList).toContain('active');
    expect(header('engine-2').classList).toContain('is-current');
    // Only the page is highlighted, not the section holding it.
    expect(header('engine-2').classList).not.toContain('active');
    expect(isOpen('engine-2')).toBe(true);
    expect(isOpen('engine-3')).toBe(false);
    expect(sectionEl('engine-2').querySelector('.docs-toggle')?.getAttribute('aria-expanded')).toBe(
      'true',
    );
    expect(stored()).toEqual(['engine-2']);

    // A section's own page highlights the section row.
    sidebar.markActive('routes', 'engine-3');
    expect(header('engine-3').classList).toContain('active');
    expect(header('engine-2').classList).not.toContain('is-current');
    expect(link('reference_matching').hasAttribute('aria-current')).toBe(false);
  });

  test('toggles open and close sections and remember them', () => {
    clickToggle('engine-3');
    expect(isOpen('engine-3')).toBe(true);
    expect(stored()).toEqual(['engine-3']);

    clickToggle('engine-3');
    expect(isOpen('engine-3')).toBe(false);
    expect(stored()).toEqual([]);
  });

  test('following a section page keeps its section open', () => {
    document.addEventListener('click', (event) => event.preventDefault(), { once: true });
    link('routes').click();
    expect(stored()).toEqual(['engine-3']);
  });

  test('the filter shows only matching pages, with their sections open', () => {
    type('  REFERENCE ');

    expect(visibleSections()).toEqual(['engine-2']);
    expect(isOpen('engine-2')).toBe(true);
    expect(link('reference_matching').hidden).toBe(false);
    expect(link('name_matching').hidden).toBe(true);
    expect(document.getElementById('overview')?.hidden).toBe(true);
    expect(document.getElementById('engine')?.hidden).toBe(false);
    expect(document.getElementById('docsFilterEmpty')?.hidden).toBe(true);
  });

  test('filtering skips reading localStorage on every keystroke', () => {
    const getItemSpy = jest.spyOn(Storage.prototype, 'getItem');
    try {
      type('reference');
      expect(getItemSpy).not.toHaveBeenCalled();
    } finally {
      getItemSpy.mockRestore();
    }
  });

  test('the filter matches page numbers', () => {
    type('e.2.2');
    expect(visibleSections()).toEqual(['engine-2']);
    expect(link('name_matching').hidden).toBe(false);
    expect(link('reference_matching').hidden).toBe(true);
  });

  test('a section found by its own title keeps its pages, collapsed', () => {
    type('routes');
    expect(visibleSections()).toEqual(['engine-3']);
    expect(isOpen('engine-3')).toBe(false);
    expect(link('route_pipeline_data_flow').hidden).toBe(false);
  });

  test('the developers heading hides with the collections below it', () => {
    const audience = document.querySelector<HTMLElement>('.docs-audience-heading')!;
    type('glossary');
    expect(audience.hidden).toBe(true);
    type('name matching');
    expect(audience.hidden).toBe(false);
  });

  test('without matches the filter says so', () => {
    type('zzz');
    expect(visibleSections()).toEqual([]);
    expect(document.getElementById('engine')?.hidden).toBe(true);
    expect(document.getElementById('docsFilterEmpty')?.hidden).toBe(false);
  });

  test('sections opened while filtering are not remembered', () => {
    type('routes');
    clickToggle('engine-3');
    expect(isOpen('engine-3')).toBe(true);
    expect(stored()).toEqual([]);
  });

  test('Escape clears the filter and restores the remembered sections', () => {
    clickToggle('engine-3');
    type('reference');
    expect(isOpen('engine-3')).toBe(false);

    const escape = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true });
    input.dispatchEvent(escape);

    expect(escape.defaultPrevented).toBe(true);
    expect(input.value).toBe('');
    expect(visibleSections()).toHaveLength(4);
    expect(isOpen('engine-3')).toBe(true);
    expect(isOpen('engine-2')).toBe(false);
    expect(link('name_matching').hidden).toBe(false);
    expect(document.getElementById('docsFilterEmpty')?.hidden).toBe(true);
  });

  test('slash focuses the filter unless the reader is typing elsewhere', () => {
    const slash = (): KeyboardEvent =>
      new KeyboardEvent('keydown', { key: '/', bubbles: true, cancelable: true });

    const fromPage = slash();
    document.body.dispatchEvent(fromPage);
    expect(fromPage.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(input);

    const other = document.createElement('textarea');
    document.body.appendChild(other);
    other.focus();
    const fromTextarea = slash();
    other.dispatchEvent(fromTextarea);
    expect(fromTextarea.defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(other);

    const withModifier = new KeyboardEvent('keydown', {
      key: '/',
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    document.body.dispatchEvent(withModifier);
    expect(document.activeElement).toBe(other);
  });

  test('ignores unreadable stored sections', () => {
    localStorage.setItem('docsSidebarExpanded', '{"not": "a list"}');
    sidebar.markActive('', '');
    expect(visibleSections()).toHaveLength(4);
    expect(isOpen('engine-2')).toBe(false);

    localStorage.setItem('docsSidebarExpanded', 'not json');
    sidebar.markActive('', '');
    expect(isOpen('engine-2')).toBe(false);
  });
});

describe('DocsPage "On this page"', () => {
  let toc: DocsTocHandle;
  let rail: HTMLElement;
  let inline: HTMLDetailsElement;
  let frames: FrameRequestCallback[];

  function contentHtml(headings: ReadonlyArray<readonly [string, string, string]>): string {
    return headings.map(([tag, id, text]) => `<${tag} id="${id}">${text}</${tag}><p>Text</p>`).join('');
  }

  function setup(headings: ReadonlyArray<readonly [string, string, string]>): void {
    document.body.innerHTML = `
      <nav id="rail" hidden><ul class="docs-toc-list"></ul></nav>
      <details id="inline" hidden><summary>On this page</summary><ul class="docs-toc-list"></ul></details>
      <div id="content">${contentHtml(headings)}</div>`;
    rail = document.getElementById('rail')!;
    inline = document.getElementById('inline') as HTMLDetailsElement;
    toc = createToc({ content: document.getElementById('content'), containers: [rail, inline] });
  }

  function setTops(tops: Record<string, number>): void {
    for (const [id, top] of Object.entries(tops)) {
      document.getElementById(id)!.getBoundingClientRect = () => ({ top }) as DOMRect;
    }
  }

  const entries = (container: HTMLElement): Array<[string, string | null, string | null]> =>
    Array.from(container.querySelectorAll('li')).map((item) => [
      item.className,
      item.querySelector('a')!.getAttribute('href'),
      item.textContent,
    ]);
  const current = (container: HTMLElement): Array<string | null> =>
    Array.from(container.querySelectorAll('a[aria-current="location"]')).map((anchor) =>
      anchor.getAttribute('href'),
    );

  beforeEach(() => {
    frames = [];
    jest.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => frames.push(callback));
    jest.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});
  });

  afterEach(() => {
    toc.destroy();
    jest.restoreAllMocks();
    document.body.innerHTML = '';
  });

  test('lists the h2 and h3 sections in both places', () => {
    setup([
      ['h2', 'setup', 'Set <code>up</code>\n  now'],
      ['h3', 'details', 'Details'],
      ['h4', 'deep', 'Deep'],
      ['h2', 'usage', 'Usage'],
    ]);
    toc.build();

    for (const container of [rail, inline]) {
      expect(container.hidden).toBe(false);
      expect(entries(container)).toEqual([
        ['docs-toc-item docs-toc-item--h2', '#setup', 'Set up now'],
        ['docs-toc-item docs-toc-item--h3', '#details', 'Details'],
        ['docs-toc-item docs-toc-item--h2', '#usage', 'Usage'],
      ]);
    }
  });

  test('stays hidden for pages with fewer than two sections', () => {
    setup([
      ['h2', 'only', 'Only section'],
      ['h2', 'empty', ' '],
    ]);
    toc.build();

    expect(rail.hidden).toBe(true);
    expect(inline.hidden).toBe(true);
    expect(entries(rail)).toEqual([]);
  });

  test('marks the last section that has scrolled under the navbar', () => {
    setup([
      ['h2', 'setup', 'Setup'],
      ['h3', 'details', 'Details'],
      ['h2', 'usage', 'Usage'],
    ]);
    setTops({ setup: -200, details: 50, usage: 400 });
    toc.build();
    expect(current(rail)).toEqual(['#details']);
    expect(current(inline)).toEqual(['#details']);
    expect(rail.querySelector('a[href="#details"]')?.classList).toContain('active');

    setTops({ setup: 500, details: 700, usage: 900 });
    toc.update();
    expect(current(rail)).toEqual([]);
  });

  test('at the bottom of the page the last section is current', () => {
    setup([
      ['h2', 'setup', 'Setup'],
      ['h2', 'usage', 'Usage'],
    ]);
    setTops({ setup: -50, usage: 600 });
    const body = document.body;
    Object.defineProperty(body, 'scrollTop', { configurable: true, value: 1000 });
    Object.defineProperty(body, 'scrollHeight', { configurable: true, value: 1800 });
    Object.defineProperty(body, 'clientHeight', { configurable: true, value: 800 });
    try {
      toc.build();
      expect(current(rail)).toEqual(['#usage']);
    } finally {
      Reflect.deleteProperty(body, 'scrollTop');
      Reflect.deleteProperty(body, 'scrollHeight');
      Reflect.deleteProperty(body, 'clientHeight');
    }
  });

  test('scrolling the page updates the current section once per frame', () => {
    setup([
      ['h2', 'setup', 'Setup'],
      ['h2', 'usage', 'Usage'],
    ]);
    setTops({ setup: 300, usage: 600 });
    toc.build();
    expect(current(rail)).toEqual([]);

    // The page scrolls inside <body>, whose scroll events do not bubble.
    document.body.dispatchEvent(new Event('scroll'));
    document.body.dispatchEvent(new Event('scroll'));
    window.dispatchEvent(new Event('resize'));
    expect(frames).toHaveLength(1);

    setTops({ setup: 20, usage: 600 });
    frames.shift()?.(0);
    expect(current(rail)).toEqual(['#setup']);

    document.body.dispatchEvent(new Event('scroll'));
    expect(frames).toHaveLength(1);
  });

  test('destroy stops listening and cancels a pending frame', () => {
    setup([
      ['h2', 'setup', 'Setup'],
      ['h2', 'usage', 'Usage'],
    ]);
    toc.build();
    document.body.dispatchEvent(new Event('scroll'));
    expect(frames).toHaveLength(1);

    toc.destroy();
    expect(window.cancelAnimationFrame).toHaveBeenCalledTimes(1);
    document.body.dispatchEvent(new Event('scroll'));
    expect(frames).toHaveLength(1);
  });

  test('choosing a section closes the list above the article', () => {
    setup([
      ['h2', 'setup', 'Setup'],
      ['h2', 'usage', 'Usage'],
    ]);
    toc.build();
    inline.open = true;
    const stopNavigation = (event: Event): void => event.preventDefault();
    document.addEventListener('click', stopNavigation);
    try {
      inline.querySelector<HTMLAnchorElement>('a[href="#usage"]')?.click();
      expect(inline.open).toBe(false);
      rail.querySelector<HTMLAnchorElement>('a[href="#usage"]')?.click();
      expect(rail.hidden).toBe(false);
    } finally {
      document.removeEventListener('click', stopNavigation);
    }
  });
});

describe('DocsPage PDF dialog', () => {
  let dialog: DocsPdfDialogHandle;
  let modal: HTMLElement;
  let submitted: DocsPdfExportParams[];

  function setup({ withPage = true } = {}): void {
    const pageButton = withPage
      ? `<button data-pdf-scope="page" data-page-slug="reference_matching" data-page-section="engine-2"
           data-page-label="E.2.1 Reference matching">Download PDF</button>`
      : '';
    document.body.innerHTML = `
      <header id="docs-page-header">${pageButton}</header>
      <button id="sidebarDownload" data-pdf-scope="all">Download the documentation</button>
      <div id="docsPdfModal">
        <form>
          <label><input type="radio" name="scope" value="page"><span data-pdf-page-label></span></label>
          <label><input type="radio" name="scope" value="all"></label>
          <label><input type="radio" name="scope" value="sections"></label>
          <div data-pdf-sections hidden>
            <input type="checkbox" name="section" value="engine:1" data-section="engine-inputs-1">
            <input type="checkbox" name="section" value="engine:2" data-section="engine-2">
            <input type="checkbox" name="section" value="app:1" data-section="app-1">
          </div>
          <p data-pdf-error hidden>Choose at least one section.</p>
          <button type="submit">Download</button>
        </form>
      </div>`;
    modal = document.getElementById('docsPdfModal')!;
    submitted = [];
    dialog = createPdfDialog({
      modal,
      pageTrigger: '#docs-page-header [data-pdf-scope="page"]',
      onSubmit: (params) => submitted.push(params),
    });
  }

  // Bootstrap's show.bs.modal names the button that opened the dialog.
  function showFrom(trigger: Element | null): void {
    const event = new Event('show.bs.modal') as Event & { relatedTarget?: Element | null };
    event.relatedTarget = trigger;
    modal.dispatchEvent(event);
  }

  const scope = (): string =>
    modal.querySelector<HTMLInputElement>('input[name="scope"]:checked')!.value;
  const scopeInput = (value: string): HTMLInputElement =>
    modal.querySelector<HTMLInputElement>(`input[name="scope"][value="${value}"]`)!;
  const box = (value: string): HTMLInputElement =>
    modal.querySelector<HTMLInputElement>(`input[name="section"][value="${value}"]`)!;
  const sectionList = (): HTMLElement => modal.querySelector<HTMLElement>('[data-pdf-sections]')!;
  const error = (): HTMLElement => modal.querySelector<HTMLElement>('[data-pdf-error]')!;

  function choose(value: string): void {
    scopeInput(value).checked = true;
    scopeInput(value).dispatchEvent(new Event('change', { bubbles: true }));
  }

  function submit(): void {
    modal.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
  }

  afterEach(() => {
    dialog.destroy();
    document.body.innerHTML = '';
  });

  test('the page header opens it on the page being read', () => {
    setup();
    showFrom(document.querySelector('#docs-page-header button'));

    expect(scope()).toBe('page');
    expect(modal.querySelector('[data-pdf-page-label]')?.textContent).toBe(
      'E.2.1 Reference matching',
    );
    expect(sectionList().hidden).toBe(true);
    submit();
    expect(submitted).toEqual([
      { included_pages: ['reference_matching'], include_cover: false, selected_only: true },
    ]);
  });

  test('the sidebar opens it on the whole documentation', () => {
    setup();
    showFrom(document.getElementById('sidebarDownload'));

    expect(scope()).toBe('all');
    expect(scopeInput('page').disabled).toBe(false);
    submit();
    expect(submitted).toEqual([
      { included_sections: null, include_cover: true, selected_only: false },
    ]);
  });

  test('chosen sections start from the section being read', () => {
    setup();
    showFrom(document.getElementById('sidebarDownload'));
    choose('sections');

    expect(sectionList().hidden).toBe(false);
    expect([box('engine:1'), box('engine:2'), box('app:1')].map((input) => input.checked)).toEqual([
      false,
      true,
      false,
    ]);
    box('app:1').checked = true;
    submit();
    expect(submitted).toEqual([
      { included_sections: ['engine:2', 'app:1'], include_cover: false, selected_only: true },
    ]);
  });

  test('every section is the whole documentation', () => {
    setup();
    showFrom(null);
    choose('sections');
    ['engine:1', 'engine:2', 'app:1'].forEach((value) => {
      box(value).checked = true;
    });
    submit();
    expect(submitted).toEqual([
      { included_sections: null, include_cover: true, selected_only: false },
    ]);
  });

  test('without a section it says so instead of exporting', () => {
    setup();
    dialog.open('sections');
    box('engine:2').checked = false;
    submit();

    expect(submitted).toEqual([]);
    expect(error().hidden).toBe(false);
    // Changing the choice clears the message.
    box('app:1').checked = true;
    box('app:1').dispatchEvent(new Event('change', { bubbles: true }));
    expect(error().hidden).toBe(true);
  });

  test('without a page only the documentation can be chosen', () => {
    setup({ withPage: false });
    dialog.open('page');

    expect(scope()).toBe('all');
    expect(scopeInput('page').disabled).toBe(true);
    expect(modal.querySelectorAll('input[name="section"]:checked')).toHaveLength(0);
    expect(dialog.selection()).toEqual({
      included_sections: null,
      include_cover: true,
      selected_only: false,
    });
  });
});

describe('DocsPage navigation and lifecycle (initDocsPortal)', () => {
  const originalFetch = window.fetch;
  let portal: DocsPortalHandle | null = null;
  let scrollToSpy: jest.SpyInstance;

  interface PendingPartial {
    url: string;
    signal: AbortSignal | undefined;
    headers: Record<string, string> | undefined;
    resolve: (payload: DocsPartialResponse) => void;
    reject: (err: unknown) => void;
  }

  let pending: PendingPartial[];

  const flush = async (): Promise<void> => {
    for (let i = 0; i < 10; i += 1) {
      await Promise.resolve();
    }
  };

  function setupPortalDom(): void {
    document.body.innerHTML = `
      <div id="docsSidebarBackdrop"></div>
      <button id="mobileSidebarToggle" type="button"></button>
      <div id="docsPage" data-docs-root="/docs" data-active-section="overview-0" data-active-slug="intro">
        ${sidebarHtml()}
        <header id="docs-page-header"></header>
        <details id="docsTocInline" hidden><ul class="docs-toc-list"></ul></details>
        <div id="docs-content-html">
          <h2 id="initial">Initial</h2>
          <p><a id="linkMalformed" href="/docs/glossary#%E0%A4%A">Malformed hash link</a></p>
        </div>
        <div id="docs-nav"></div>
        <nav id="docsTocRail" hidden><ul class="docs-toc-list"></ul></nav>
      </div>`;
  }

  beforeEach(() => {
    localStorage.clear();
    pending = [];
    window.history.replaceState(null, '', '/docs/intro');
    scrollToSpy = jest.spyOn(window, 'scrollTo').mockImplementation(() => {});
    window.fetch = jest.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      return new Promise<Response>((resolve, reject) => {
        pending.push({
          url,
          signal: init?.signal ?? undefined,
          headers: init?.headers as Record<string, string> | undefined,
          resolve: (payload) =>
            resolve({
              ok: true,
              status: 200,
              json: () => Promise.resolve(payload),
            } as unknown as Response),
          reject,
        });
      });
    }) as unknown as typeof window.fetch;
  });

  afterEach(() => {
    portal?.destroy();
    portal = null;
    scrollToSpy.mockRestore();
    window.fetch = originalFetch;
    window.history.replaceState(null, '', '/');
    document.body.innerHTML = '';
  });

  test('cancels in-flight navigation via AbortController and ignores stale out-of-order responses', async () => {
    setupPortalDom();
    portal = initDocsPortal();

    // Start first navigation (page A)
    link('reference_matching').click();
    expect(pending).toHaveLength(1);
    expect(pending[0]?.url).toBe('/docs/reference_matching');
    expect(pending[0]?.headers?.['X-Docs-Partial']).toBe('1');
    expect(pending[0]?.signal?.aborted).toBe(false);

    // Start second navigation (page B) before page A settles
    link('name_matching').click();
    expect(pending).toHaveLength(2);
    expect(pending[0]?.signal?.aborted).toBe(true);
    expect(pending[1]?.url).toBe('/docs/name_matching');
    expect(pending[1]?.signal?.aborted).toBe(false);

    // Page B resolves first
    pending[1]?.resolve({
      content_html: '<h2 id="b-1">Name matching</h2><h2 id="b-2">Details</h2>',
      active_slug: 'name_matching',
      active_section: 'engine-2',
      title: 'Name matching',
      canonical_url: '/docs/name_matching',
      prev_page: { slug: 'reference_matching', title: 'Reference matching' },
    });
    await flush();

    expect(document.getElementById('docs-content-html')?.textContent).toContain('Name matching');
    expect(document.getElementById('docsPage')?.dataset.activeSlug).toBe('name_matching');
    expect(document.getElementById('docsPage')?.dataset.activeSection).toBe('engine-2');
    expect(document.title).toBe('Name matching | OSM & ATLAS Documentation');
    expect(window.location.pathname).toBe('/docs/name_matching');

    // Stale page A resolves late (even ignoring abort) -> must NOT overwrite page B!
    pending[0]?.resolve({
      content_html: '<h2 id="a-1">Stale Reference matching</h2>',
      active_slug: 'reference_matching',
      active_section: 'engine-2',
      title: 'Reference matching',
      canonical_url: '/docs/reference_matching',
    });
    await flush();

    expect(document.getElementById('docs-content-html')?.textContent).toContain('Name matching');
    expect(document.getElementById('docs-content-html')?.textContent).not.toContain('Stale');
    expect(document.title).toBe('Name matching | OSM & ATLAS Documentation');
    expect(window.location.pathname).toBe('/docs/name_matching');

    // Aborted navigation rejecting with AbortError must not trigger fallback reload or unhandled error
    link('glossary').click();
    link('routes').click();
    const abortErr = new Error('The user aborted a request.');
    abortErr.name = 'AbortError';
    pending[2]?.reject(abortErr);
    pending[3]?.resolve({
      content_html: '<h2 id="r">Routes</h2>',
      active_slug: 'routes',
      active_section: 'engine-3',
      title: 'Routes',
    });
    await flush();
    expect(document.getElementById('docs-content-html')?.textContent).toContain('Routes');
  });

  test('guards against malformed percent-encoded URL hashes without throwing URIError', async () => {
    window.history.replaceState(null, '', '/docs/intro#%E0%A4%A');
    setupPortalDom();

    expect(() => {
      portal = initDocsPortal();
    }).not.toThrow();

    document.getElementById('linkMalformed')?.click();
    expect(pending).toHaveLength(1);
    pending[0]?.resolve({
      content_html: '<h2 id="glossary-top">Glossary</h2>',
      active_slug: 'glossary',
      active_section: 'overview-0',
      title: 'Glossary',
      canonical_url: '/docs/glossary',
    });
    await flush();

    expect(document.getElementById('docs-content-html')?.textContent).toContain('Glossary');
    expect(scrollToSpy).toHaveBeenCalled();
  });

  test('destroy removes listeners, aborts active fetch, and cancels mobile sidebar timer', () => {
    jest.useFakeTimers();
    const originalWidth = window.innerWidth;
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 500 });
    try {
      setupPortalDom();
      portal = initDocsPortal();

      // Open mobile drawer and click a sidebar link to schedule both fetch and 150ms close timer
      document.getElementById('mobileSidebarToggle')?.click();
      expect(document.getElementById('docsSidebar')?.classList.contains('mobile-expanded')).toBe(
        true,
      );
      link('glossary').click();
      expect(pending).toHaveLength(1);
      expect(pending[0]?.signal?.aborted).toBe(false);

      portal.destroy();
      expect(pending[0]?.signal?.aborted).toBe(true);
      expect(document.getElementById('docsSidebar')?.classList.contains('mobile-expanded')).toBe(
        false,
      );
      expect(jest.getTimerCount()).toBe(0);

      // Clicks after destroy do not start new partial loads
      document.addEventListener('click', (event) => event.preventDefault(), { once: true });
      link('routes').click();
      expect(pending).toHaveLength(1);
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: originalWidth });
      jest.useRealTimers();
    }
  });
});
