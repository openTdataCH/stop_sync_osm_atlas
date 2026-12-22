/**
 * Documentation portal (documentation/2.8 Documentation portal.md):
 * partial page loads, the sidebar (expanded sections, active page, filter),
 * the "On this page" contents and the PDF export dialog.
 */
import type { DocsPartialResponse } from '../../types/api';
import { openExportOverlay, startExport } from '../components/export-progress';
import { byId, createScrollSpy, element, setText } from '../shared/dom';
import { fetchJson, isAbortError, isScrolledToBottom } from '../shared/utils';

const STORAGE_KEY = 'docsSidebarExpanded';
// A heading becomes the current section once its top passes this line,
// which lies below the sticky navbar and the headings' scroll margin.
const CURRENT_SECTION_OFFSET = 96;
// The page's own headings (h2, h3) listed in "On this page".
const TOC_HEADINGS = 'h2[id], h3[id]';
const TOC_MIN_SECTIONS = 2;

export interface DocsSidebarOptions {
  sidebar: HTMLElement | null;
  input?: HTMLInputElement | null;
  empty?: HTMLElement | null;
}

export interface DocsSidebarHandle {
  markActive(slug: string, sectionKey: string): void;
  filter(text: string): void;
  destroy(): void;
}

export interface DocsTocOptions {
  content: HTMLElement | null;
  containers: readonly HTMLElement[];
}

export interface DocsTocHandle {
  build(): void;
  update(): void;
  destroy(): void;
}

export type DocsPdfExportParams =
  | {
      included_pages: string[];
      include_cover: false;
      selected_only: true;
    }
  | {
      included_sections: string[];
      include_cover: false;
      selected_only: true;
    }
  | {
      included_sections: null;
      include_cover: true;
      selected_only: false;
    };

export interface DocsPdfDialogOptions {
  modal: HTMLElement | null;
  pageTrigger: string;
  onSubmit: (params: DocsPdfExportParams) => void;
}

export interface DocsPdfDialogHandle {
  open(requested?: string): void;
  selection(): DocsPdfExportParams | null;
  destroy(): void;
}

export interface DocsPortalHandle {
  destroy(): void;
}

interface DocsNavPage {
  slug: string;
  title?: string;
}

interface BootstrapModalShowEvent extends Event {
  relatedTarget?: EventTarget | null;
}

function normalize(text: string | null | undefined): string {
  return String(text ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function readExpanded(): string[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]');
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === 'string')
      : [];
  } catch {
    return [];
  }
}

function writeExpanded(keys: string[]): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(keys));
  } catch {
    // Without storage the sidebar simply forgets its sections.
  }
}

function setSectionOpen(section: Element, open: boolean): void {
  const subitems = section.querySelector('.docs-subitems');
  const toggle = section.querySelector('.docs-toggle');
  if (subitems) subitems.classList.toggle('show', open);
  if (toggle) toggle.setAttribute('aria-expanded', String(open));
}

function isSectionOpen(section: Element): boolean {
  const subitems = section.querySelector('.docs-subitems');
  return Boolean(subitems?.classList.contains('show'));
}

/**
 * Sidebar: remembered sections, the active page and the filter.
 * While the filter has text it decides which pages show; clearing it
 * restores the remembered sections.
 */
export function createSidebar(options: DocsSidebarOptions): DocsSidebarHandle {
  const sidebar = options.sidebar;
  const input = options.input ?? null;
  const empty = options.empty ?? null;
  if (!sidebar) {
    return {
      markActive: () => {},
      filter: () => {},
      destroy: () => {},
    };
  }

  let query = '';

  const matches = (el: Element | null): boolean =>
    Boolean(el) && normalize(el?.textContent).includes(query);

  const render = (): void => {
    const expanded = query ? [] : readExpanded();
    let visibleSections = 0;

    sidebar.querySelectorAll<HTMLElement>('.docs-collection').forEach((collection) => {
      let visibleInCollection = 0;
      collection.querySelectorAll<HTMLElement>('.docs-section').forEach((section) => {
        const header = section.querySelector<HTMLElement>('.docs-section-header');
        const items = Array.from(
          section.querySelectorAll<HTMLElement>('.docs-subitems .docs-nav-link'),
        );
        const matchingItems = query ? items.filter(matches) : [];
        const visible = !query || matches(header) || matchingItems.length > 0;
        // A section found by its own title keeps all its pages, collapsed.
        items.forEach((item) => {
          item.hidden = matchingItems.length > 0 && !matchingItems.includes(item);
        });
        section.hidden = !visible;
        const sectionKey = section.dataset.section ?? '';
        setSectionOpen(section, query ? matchingItems.length > 0 : expanded.includes(sectionKey));
        if (visible) visibleInCollection += 1;
      });
      collection.hidden = visibleInCollection === 0;
      visibleSections += visibleInCollection;
    });

    // An audience heading goes with the collections below it.
    const audienceCollections = Array.from(
      sidebar.querySelectorAll<HTMLElement>('.docs-collection[data-audience]'),
    );
    sidebar.querySelectorAll<HTMLElement>('.docs-audience-heading').forEach((heading) => {
      const audience = heading.dataset.audience;
      heading.hidden = !audienceCollections.some(
        (collection) => collection.dataset.audience === audience && !collection.hidden,
      );
    });

    if (empty) empty.hidden = visibleSections > 0;
  };

  const remember = (key: string, open: boolean): void => {
    const expanded = readExpanded().filter((value) => value !== key);
    if (open) expanded.push(key);
    writeExpanded(expanded);
  };

  const markActive = (slug: string, sectionKey: string): void => {
    sidebar.querySelectorAll<HTMLElement>('.docs-nav-link').forEach((link) => {
      const active = Boolean(slug) && link.dataset.docSlug === slug;
      link.classList.toggle('active', active);
      if (active) {
        link.setAttribute('aria-current', 'page');
      } else {
        link.removeAttribute('aria-current');
      }
    });
    sidebar.querySelectorAll<HTMLElement>('.docs-section').forEach((section) => {
      const header = section.querySelector<HTMLElement>('.docs-section-header');
      if (!header) return;
      const rootLink = header.querySelector<HTMLElement>('.docs-nav-link');
      header.classList.toggle(
        'is-current',
        Boolean(sectionKey) && section.dataset.section === sectionKey,
      );
      header.classList.toggle('active', Boolean(rootLink?.classList.contains('active')));
    });
    if (sectionKey) remember(sectionKey, true);
    render();
  };

  const filter = (text: string): void => {
    query = normalize(text);
    render();
  };

  const onClick = (event: MouseEvent): void => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;

    const toggle = target.closest('.docs-toggle');
    if (toggle) {
      event.preventDefault();
      const section = toggle.closest<HTMLElement>('.docs-section');
      if (!section) return;
      const open = !isSectionOpen(section);
      setSectionOpen(section, open);
      // Opening a section while filtering is not remembered.
      const sectionKey = section.dataset.section;
      if (!query && sectionKey) remember(sectionKey, open);
      return;
    }

    const rootLink = target.closest<HTMLElement>('[data-section-link]');
    const sectionLink = rootLink?.dataset.sectionLink;
    if (sectionLink && !query) remember(sectionLink, true);
  };

  const onInput = (): void => {
    if (input) filter(input.value);
  };

  const onInputKeydown = (event: KeyboardEvent): void => {
    if (input && event.key === 'Escape' && input.value) {
      event.preventDefault();
      input.value = '';
      filter('');
    }
  };

  const onDocumentKeydown = (event: KeyboardEvent): void => {
    if (
      !input ||
      event.key !== '/' ||
      event.defaultPrevented ||
      event.metaKey ||
      event.ctrlKey ||
      event.altKey
    ) {
      return;
    }
    const target = event.target;
    if (
      (target instanceof HTMLElement && target.isContentEditable) ||
      (target instanceof Element && Boolean(target.closest('input, textarea, select')))
    ) {
      return;
    }
    event.preventDefault();
    input.focus();
  };

  sidebar.addEventListener('click', onClick);
  if (input) {
    input.addEventListener('input', onInput);
    input.addEventListener('keydown', onInputKeydown);
    document.addEventListener('keydown', onDocumentKeydown);
  }

  return {
    markActive,
    filter,
    destroy(): void {
      sidebar.removeEventListener('click', onClick);
      if (input) {
        input.removeEventListener('input', onInput);
        input.removeEventListener('keydown', onInputKeydown);
        document.removeEventListener('keydown', onDocumentKeydown);
      }
    },
  };
}

/**
 * "On this page": the article's h2 and h3 headings, shown when there are
 * at least two, with the section being read marked as current. The same
 * list fills every container (beside the article on wide screens, above
 * it on narrow ones); CSS shows one of them.
 */
export function createToc(options: DocsTocOptions): DocsTocHandle {
  const content = options.content;
  const containers = options.containers;
  if (!content) {
    return {
      build: () => {},
      update: () => {},
      destroy: () => {},
    };
  }

  let headings: HTMLElement[] = [];

  const lists = (): HTMLElement[] =>
    containers
      .map((container) => container.querySelector<HTMLElement>('.docs-toc-list'))
      .filter((list): list is HTMLElement => list !== null);

  const entry = (heading: HTMLElement): HTMLLIElement => {
    const item = element('li', `docs-toc-item docs-toc-item--${heading.tagName.toLowerCase()}`);
    const link = element('a', undefined, (heading.textContent ?? '').replace(/\s+/g, ' ').trim());
    link.href = `#${heading.id}`;
    item.appendChild(link);
    return item;
  };

  const currentIndex = (): number => {
    if (!headings.length) return -1;
    if (isScrolledToBottom()) return headings.length - 1;
    let index = -1;
    for (let i = 0; i < headings.length; i += 1) {
      const heading = headings[i];
      if (!heading || heading.getBoundingClientRect().top > CURRENT_SECTION_OFFSET) break;
      index = i;
    }
    return index;
  };

  const update = (): void => {
    const index = currentIndex();
    lists().forEach((list) => {
      list.querySelectorAll<HTMLAnchorElement>('a').forEach((link, i) => {
        const current = i === index;
        link.classList.toggle('active', current);
        if (current) {
          link.setAttribute('aria-current', 'location');
        } else {
          link.removeAttribute('aria-current');
        }
      });
    });
  };

  const build = (): void => {
    headings = Array.from(content.querySelectorAll<HTMLElement>(TOC_HEADINGS)).filter(
      (heading) => normalize(heading.textContent) !== '',
    );
    const shown = headings.length >= TOC_MIN_SECTIONS;
    lists().forEach((list) => {
      list.replaceChildren(...(shown ? headings.map(entry) : []));
    });
    containers.forEach((container) => {
      container.hidden = !shown;
    });
    update();
  };

  const onClick = (event: MouseEvent): void => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target?.closest('a')) return;
    // The list above the article closes once a section is chosen.
    containers.forEach((container) => {
      if (container instanceof HTMLDetailsElement && container.contains(target)) {
        container.open = false;
      }
    });
  };

  const spy = createScrollSpy({
    resolveActive: update,
    capture: true,
  });

  containers.forEach((container) => {
    container.addEventListener('click', onClick);
  });

  return {
    build,
    update,
    destroy(): void {
      spy.destroy();
      containers.forEach((container) => {
        container.removeEventListener('click', onClick);
      });
    },
  };
}

function createNavButton(
  id: string,
  page: DocsNavPage | null | undefined,
  direction: 'prev' | 'next',
  docsRoot: string,
): HTMLAnchorElement | null {
  if (!page?.slug) return null;

  const anchor = element('a', 'docs-nav-btn');
  anchor.id = id;
  anchor.href = `${docsRoot}/${page.slug}`;

  const text = element('span', direction === 'prev' ? 'text-start' : 'text-end');
  text.append(
    element('span', 'nav-label', direction === 'prev' ? 'Previous' : 'Next'),
    element('span', 'nav-title', page.title || ''),
  );

  const icon = element('i', direction === 'prev' ? 'fas fa-arrow-left' : 'fas fa-arrow-right');
  icon.setAttribute('aria-hidden', 'true');

  if (direction === 'prev') {
    anchor.append(icon, text);
  } else {
    anchor.append(text, icon);
  }
  return anchor;
}

function renderNav(
  nav: HTMLElement,
  prevPage: DocsNavPage | null | undefined,
  nextPage: DocsNavPage | null | undefined,
  docsRoot: string,
): void {
  nav.replaceChildren();
  nav.appendChild(createNavButton('docs-prev', prevPage, 'prev', docsRoot) ?? element('span'));
  const next = createNavButton('docs-next', nextPage, 'next', docsRoot);
  if (next) nav.appendChild(next);
}

// Draws the article's diagrams; the promise settles once they are drawn.
async function renderMermaid(content: HTMLElement): Promise<void> {
  const nodes = content.querySelectorAll<HTMLElement>('.mermaid');
  const mermaidApi = window.mermaid;
  if (!nodes.length || !mermaidApi || typeof mermaidApi.run !== 'function') return;
  try {
    await mermaidApi.run({ nodes });
  } catch (err: unknown) {
    console.warn('Mermaid render failed:', err);
  }
}

function initMobileSidebar(sidebar: HTMLElement, pdfModal: HTMLElement | null): () => void {
  const toggle = byId('mobileSidebarToggle');
  const closeBtn = byId('closeMobileSidebar');
  const backdrop = byId('docsSidebarBackdrop');
  let closeTimer: ReturnType<typeof setTimeout> | null = null;

  const clearCloseTimer = (): void => {
    if (closeTimer !== null) {
      clearTimeout(closeTimer);
      closeTimer = null;
    }
  };

  const show = (open: boolean): void => {
    sidebar.classList.toggle('mobile-expanded', open);
    if (backdrop) backdrop.classList.toggle('active', open);
    document.body.style.overflow = open ? 'hidden' : '';
  };

  const openDrawer = (): void => show(true);
  const closeDrawer = (): void => show(false);

  // Close the drawer once a page is chosen; the delay lets the fetch start.
  const onSidebarClick = (event: MouseEvent): void => {
    const target = event.target instanceof Element ? event.target : null;
    if (window.innerWidth >= 768 || !target?.closest('a')) return;
    clearCloseTimer();
    closeTimer = setTimeout(() => {
      closeTimer = null;
      show(false);
    }, 150);
  };

  toggle?.addEventListener('click', openDrawer);
  closeBtn?.addEventListener('click', closeDrawer);
  backdrop?.addEventListener('click', closeDrawer);
  // The drawer would cover the PDF dialog opened from it.
  pdfModal?.addEventListener('show.bs.modal', closeDrawer);
  sidebar.addEventListener('click', onSidebarClick);

  return () => {
    clearCloseTimer();
    toggle?.removeEventListener('click', openDrawer);
    closeBtn?.removeEventListener('click', closeDrawer);
    backdrop?.removeEventListener('click', closeDrawer);
    pdfModal?.removeEventListener('show.bs.modal', closeDrawer);
    sidebar.removeEventListener('click', onSidebarClick);
    if (sidebar.classList.contains('mobile-expanded')) {
      show(false);
    }
  };
}

/**
 * PDF export dialog: this page, the whole documentation or chosen
 * sections. The button that opens it picks the choice (data-pdf-scope);
 * the page header's button describes the page being read.
 */
export function createPdfDialog(options: DocsPdfDialogOptions): DocsPdfDialogHandle {
  const modal = options.modal;
  const form = modal?.querySelector<HTMLFormElement>('form') ?? null;
  if (!modal || !form) {
    return {
      open: () => {},
      selection: () => null,
      destroy: () => {},
    };
  }

  const sectionList = modal.querySelector<HTMLElement>('[data-pdf-sections]');
  const pageLabel = modal.querySelector<HTMLElement>('[data-pdf-page-label]');
  const error = modal.querySelector<HTMLElement>('[data-pdf-error]');
  let page: { slug: string; section: string; label: string } | null = null;

  const sectionBoxes = (): HTMLInputElement[] =>
    Array.from(form.querySelectorAll<HTMLInputElement>('input[name="section"]'));

  const scopeInput = (value: string): HTMLInputElement | null =>
    form.querySelector<HTMLInputElement>(`input[name="scope"][value="${value}"]`);

  const scope = (): string => {
    const checked = form.querySelector<HTMLInputElement>('input[name="scope"]:checked');
    return checked ? checked.value : 'all';
  };

  const render = (): void => {
    if (sectionList) sectionList.hidden = scope() !== 'sections';
    if (error) error.hidden = true;
  };

  const open = (requested?: string): void => {
    const trigger = document.querySelector<HTMLElement>(options.pageTrigger);
    const pageSlug = trigger?.dataset.pageSlug;
    page = pageSlug
      ? {
          slug: pageSlug,
          section: trigger.dataset.pageSection ?? '',
          label: trigger.dataset.pageLabel ?? '',
        }
      : null;

    const pageInput = scopeInput('page');
    if (pageInput) pageInput.disabled = !page;
    setText(pageLabel, page ? page.label : '');

    const value = requested === 'sections' || (requested === 'page' && page) ? requested : 'all';
    const targetScope = scopeInput(value);
    if (targetScope) targetScope.checked = true;

    // Chosen sections start from the page being read.
    sectionBoxes().forEach((box) => {
      box.checked = Boolean(page) && box.dataset.section === page?.section;
    });
    render();
  };

  /** The export request for the current choice, or null after showing why not. */
  const selection = (): DocsPdfExportParams | null => {
    const value = scope();
    if (value === 'page' && page) {
      return { included_pages: [page.slug], include_cover: false, selected_only: true };
    }
    if (value === 'sections') {
      const boxes = sectionBoxes();
      const chosen = boxes.filter((box) => box.checked);
      if (!chosen.length) {
        if (error) error.hidden = false;
        return null;
      }
      if (chosen.length < boxes.length) {
        return {
          included_sections: chosen.map((box) => box.value),
          include_cover: false,
          selected_only: true,
        };
      }
    }
    // Every section is the whole documentation, which is cached.
    return { included_sections: null, include_cover: true, selected_only: false };
  };

  const onShow = (event: Event): void => {
    const trigger = (event as BootstrapModalShowEvent).relatedTarget;
    const requestedScope = trigger instanceof HTMLElement ? trigger.dataset.pdfScope : undefined;
    open(requestedScope ?? 'all');
  };

  const onSubmit = (event: Event): void => {
    event.preventDefault();
    const params = selection();
    if (params) options.onSubmit(params);
  };

  modal.addEventListener('show.bs.modal', onShow);
  form.addEventListener('change', render);
  form.addEventListener('submit', onSubmit);

  return {
    open,
    selection,
    destroy(): void {
      modal.removeEventListener('show.bs.modal', onShow);
      form.removeEventListener('change', render);
      form.removeEventListener('submit', onSubmit);
    },
  };
}

function startPdfExport(modal: HTMLElement, params: DocsPdfExportParams): void {
  const modalApi = window.bootstrap?.Modal;
  if (modalApi) {
    (modalApi.getInstance(modal) ?? modalApi.getOrCreateInstance(modal)).hide();
  }
  openExportOverlay('Generating Documentation PDF');
  startExport({
    generateUrl: '/api/docs/generate_pdf_async',
    params: { ...params },
  });
}

function sectionOf(hash: string): HTMLElement | null {
  if (!hash) return null;
  try {
    const id = decodeURIComponent(hash.slice(1));
    return id ? document.getElementById(id) : null;
  } catch {
    return null;
  }
}

export function initDocsPortal(rootEl?: HTMLElement | null): DocsPortalHandle {
  const root = rootEl === undefined ? byId('docsPage') : rootEl;
  const content = byId('docs-content-html');
  if (!root || !content) {
    return { destroy: () => {} };
  }

  const docsRoot = root.dataset.docsRoot || '/docs';
  const header = byId('docs-page-header');
  const nav = byId('docs-nav');
  const sidebarEl = byId('docsSidebar');

  const sidebar = createSidebar({
    sidebar: sidebarEl,
    input: byId<HTMLInputElement>('docsSidebarFilter'),
    empty: byId('docsFilterEmpty'),
  });

  const tocContainers = ['docsTocRail', 'docsTocInline']
    .map((id) => byId(id))
    .filter((node): node is HTMLElement => node !== null);

  const toc = createToc({
    content,
    containers: tocContainers,
  });

  let activeController: AbortController | null = null;
  let loadSequence = 0;
  let destroyed = false;

  const isRoutableDocsPath = (pathname: string): boolean => {
    if (pathname !== docsRoot && !pathname.startsWith(`${docsRoot}/`)) return false;
    return !pathname.startsWith(`${docsRoot}/assets/`) && !pathname.startsWith(`${docsRoot}/data/`);
  };

  const scrollToTop = (): void => {
    window.scrollTo({ top: 0, behavior: 'auto' });
    document.body.scrollTop = 0;
  };

  // A drawn diagram is hundreds of pixels taller than its source, so the
  // section named in the address is scrolled to once the diagrams are drawn.
  const renderDiagramsThenScrollTo = (
    section: HTMLElement | null,
    behavior: ScrollBehavior,
    seq: number,
  ): void => {
    void renderMermaid(content).then(() => {
      if (destroyed || seq !== loadSequence) return;
      if (section) section.scrollIntoView({ behavior, block: 'start' });
    });
  };

  const load = async (url: URL, pushState: boolean): Promise<boolean> => {
    activeController?.abort();
    const controller = new AbortController();
    activeController = controller;
    const seq = ++loadSequence;

    try {
      const payload = await fetchJson<DocsPartialResponse>(
        `${url.pathname}${url.search}`,
        null,
        {
          headers: { 'X-Docs-Partial': '1' },
          signal: controller.signal,
        },
      );

      if (destroyed || seq !== loadSequence || controller.signal.aborted) {
        return false;
      }

      if (!payload || typeof payload.content_html !== 'string') {
        throw new Error('Invalid documentation payload');
      }

      content.innerHTML = payload.content_html;
      if (header && typeof payload.header_html === 'string') {
        header.innerHTML = payload.header_html;
      }
      root.dataset.activeSlug = payload.active_slug || '';
      root.dataset.activeSection = payload.active_section || '';
      sidebar.markActive(payload.active_slug || '', payload.active_section || '');
      if (nav) renderNav(nav, payload.prev_page, payload.next_page, docsRoot);
      toc.build();
      if (payload.title) document.title = `${payload.title} | OSM & ATLAS Documentation`;

      let canonicalUrl = payload.canonical_url || `${url.pathname}${url.search}`;
      const canonicalLink = document.querySelector<HTMLLinkElement>('link[rel="canonical"]');
      if (canonicalLink) {
        canonicalLink.href = new URL(canonicalUrl, window.location.origin).href;
      }
      if (url.hash) canonicalUrl += url.hash;
      if (pushState) history.pushState({ docs: true }, '', canonicalUrl);

      const target = sectionOf(url.hash);
      if (!target) scrollToTop();
      renderDiagramsThenScrollTo(target, 'smooth', seq);
      return true;
    } catch (err: unknown) {
      if (destroyed || seq !== loadSequence || isAbortError(err) || controller.signal.aborted) {
        return false;
      }
      throw err;
    } finally {
      if (activeController === controller) {
        activeController = null;
      }
    }
  };

  sidebar.markActive(root.dataset.activeSlug || '', root.dataset.activeSection || '');
  toc.build();
  renderDiagramsThenScrollTo(sectionOf(window.location.hash), 'auto', loadSequence);

  const historyState = history.state as { docs?: boolean } | null;
  if (!historyState?.docs) {
    history.replaceState({ docs: true }, '', window.location.href);
  }

  const onDocumentClick = (event: MouseEvent): void => {
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    ) {
      return;
    }
    const target = event.target instanceof Element ? event.target : null;
    const link = target?.closest<HTMLAnchorElement>('a[href]') ?? null;
    if (!link || (link.target && link.target !== '_self')) return;

    let url: URL;
    try {
      url = new URL(link.href, window.location.href);
    } catch {
      return;
    }
    if (url.origin !== window.location.origin || !isRoutableDocsPath(url.pathname)) return;
    // Keep same-page hash navigation native for heading jumps.
    if (url.pathname === window.location.pathname && url.hash) return;

    event.preventDefault();
    load(url, true).catch(() => {
      window.location.href = `${url.pathname}${url.search}${url.hash}`;
    });
  };

  const onPopState = (): void => {
    const url = new URL(window.location.href);
    if (!isRoutableDocsPath(url.pathname)) return;
    load(url, false).catch(() => {
      window.location.reload();
    });
  };

  document.addEventListener('click', onDocumentClick);
  window.addEventListener('popstate', onPopState);

  const pdfModal = byId('docsPdfModal');
  const destroyMobileSidebar = sidebarEl ? initMobileSidebar(sidebarEl, pdfModal) : () => {};
  const pdfDialog = pdfModal
    ? createPdfDialog({
        modal: pdfModal,
        pageTrigger: '#docs-page-header [data-pdf-scope="page"]',
        onSubmit: (params) => startPdfExport(pdfModal, params),
      })
    : null;

  return {
    destroy(): void {
      if (destroyed) return;
      destroyed = true;
      activeController?.abort();
      activeController = null;
      document.removeEventListener('click', onDocumentClick);
      window.removeEventListener('popstate', onPopState);
      sidebar.destroy();
      toc.destroy();
      destroyMobileSidebar();
      pdfDialog?.destroy();
    },
  };
}

export const DocsPage = Object.freeze({
  createSidebar,
  createToc,
  createPdfDialog,
  initDocsPortal,
});
