/**
 * Code quality dashboard, the panels: the HTML of the side panel, of the findings and figures under the map and of
 * the CI results. Everything is built from a context and returned; nothing here listens to the page.
 */
import type { CodeMapRoute, QualityModuleReport, QualityReport } from '../../types/api';
import { escapeHtml } from '../shared/utils';
import {
  FILE_BUDGET,
  addCount,
  baseName,
  blindSpots,
  coverageOf,
  drawn,
  fileLinks,
  pathOf,
  plural,
  repositoryOf,
  shortName,
  symbolFile,
  symbolLine,
  type DotLink,
  type MapLevel,
  type ModuleLink,
} from './code-map';
import {
  REPOSITORIES,
  kindsText,
  type DashboardState,
  type QualityContext,
  type QualityContextData,
  type QualityUnavailableData,
} from './graph';

export type LaneName = 'tests' | 'coverage' | 'duplication' | 'architecture';

export type StatusKey =
  | 'pass'
  | 'measured'
  | 'fail'
  | 'attention'
  | 'invalid'
  | 'not_measured'
  | 'not_applicable';

export interface LaneSummary {
  status: StatusKey;
  text: string;
  detail: string;
}

export interface RunStatusSummary {
  tone: 'good' | 'warn' | 'bad';
  label: string;
}

const UNMATCHED_KINDS: Record<string, string> = {
  url: 'URL',
  endpoint: 'url_for endpoint',
  template: 'template',
};
const DYNAMIC_KINDS: Record<string, string> = {
  request: 'request',
  url_for: 'url_for',
  render_template: 'render_template',
};

interface StatusMeta {
  label: string;
  icon: string;
  tone: 'good' | 'neutral' | 'bad' | 'warn' | 'muted';
}

const STATUS: Record<StatusKey, StatusMeta> = {
  pass: { label: 'Pass', icon: 'fa-check-circle', tone: 'good' },
  measured: { label: 'Measured', icon: '', tone: 'neutral' },
  fail: { label: 'Fail', icon: 'fa-times-circle', tone: 'bad' },
  attention: { label: 'Needs attention', icon: 'fa-exclamation-triangle', tone: 'warn' },
  invalid: { label: 'Invalid evidence', icon: 'fa-ban', tone: 'bad' },
  not_measured: { label: 'Not measured', icon: '', tone: 'muted' },
  not_applicable: { label: 'Not applicable', icon: '', tone: 'muted' },
};

function isStatusKey(value: string): value is StatusKey {
  return Object.hasOwn(STATUS, value);
}

const LANES: ReadonlyArray<readonly [LaneName, string]> = [
  ['tests', 'Tests'],
  ['coverage', 'Branch coverage'],
  ['duplication', 'Duplicated blocks'],
  ['architecture', 'Architecture'],
];

// A findings card shows this many rows; the rest fold away, so one long list does not set the height of the page.
const FINDING_ROWS = 6;

/** Plain-language value of one report lane, with its status. */
export function laneSummary(
  row: Partial<QualityModuleReport> | null | undefined,
  lane: LaneName,
): LaneSummary {
  const rawStatus = row?.[lane]?.status;
  const status: StatusKey = rawStatus && isStatusKey(rawStatus) ? rawStatus : 'not_measured';
  let text = STATUS[status].label;
  let detail = '';
  if (lane === 'tests') {
    const item = row?.tests;
    if (item && typeof item.count === 'number' && item.count) {
      text = plural(item.count, 'test');
      const notes: string[] = [];
      if (item.skipped) notes.push(`${item.skipped} skipped`);
      const missing = item.missing_files ?? [];
      if (missing.length) {
        notes.push(`${plural(missing.length, 'declared test file')} without results`);
      }
      detail = notes.join(', ');
    }
  } else if (lane === 'coverage') {
    const item = row?.coverage;
    if (item && typeof item.branches === 'number') {
      text = `${item.branches}%`;
      detail = typeof item.lines === 'number' ? `${item.lines}% of lines` : '';
    }
  } else if (lane === 'duplication') {
    const item = row?.duplication;
    if (item && typeof item.count === 'number') {
      text = String(item.count);
      detail = item.new
        ? `${item.new} new since the reviewed baseline`
        : 'none new since the reviewed baseline';
    }
  } else if (lane === 'architecture') {
    const item = row?.architecture;
    if (item && Array.isArray(item.violations) && item.violations.length) {
      text = plural(item.violations.length, 'forbidden import');
    }
  }
  return { status, text, detail };
}

/**
 * A value with its status. Only pass, fail and attention get an icon; missing values are muted text. The tooltip
 * names the status and its `detail`, so a table cell, which shows no detail, still says what its icon means. It is
 * drawn by CSS from `data-tip`, at once on hover; a `title` would wait for the browser.
 */
function statusBadge(status: string, text?: string, detail = ''): string {
  const meta = isStatusKey(status) ? STATUS[status] : STATUS.not_measured;
  const tip = meta.tone === 'muted' || detail ? [meta.label, detail].filter(Boolean).join(': ') : '';
  return (
    `<span class="quality-status quality-status--${meta.tone}"` +
    (tip ? ` data-tip="${escapeHtml(tip)}"` : '') +
    '>' +
    (meta.icon ? `<i class="fas ${meta.icon}" aria-hidden="true"></i>` : '') +
    `<span class="visually-hidden">${escapeHtml(meta.label)}: </span>${escapeHtml(text || meta.label)}` +
    // Screen readers do not read the CSS tooltip.
    (detail ? `<span class="visually-hidden">, ${escapeHtml(detail)}</span>` : '') +
    '</span>'
  );
}

function sourceLink(data: QualityContextData, fileId: string, line?: number | null): string {
  const base = data.source_urls?.[repositoryOf(fileId)];
  const label = pathOf(fileId) + (line ? `:${line}` : '');
  if (!base) return `<code>${escapeHtml(label)}</code>`;
  return (
    `<a href="${escapeHtml(base + pathOf(fileId) + (line ? `#L${line}` : ''))}" target="_blank" rel="noopener noreferrer"><code>` +
    `${escapeHtml(label)}</code></a>`
  );
}

function moduleButton(moduleId: string): string {
  return `<a href="#${escapeHtml(moduleId)}" class="quality-link" data-select-module="${escapeHtml(moduleId)}">${escapeHtml(shortName(moduleId))}</a>`;
}

function linkButton(link: Pick<ModuleLink, 'source' | 'target'>): string {
  return (
    `<a href="#${escapeHtml(`${link.source}>${link.target}`)}" class="quality-link" data-select-link="${escapeHtml(`${link.source}>${link.target}`)}">` +
    `${escapeHtml(shortName(link.source))} → ${escapeHtml(shortName(link.target))}</a>`
  );
}

type ListItem = string | [string, string] | [string, string, string];

/** Rows with dividers. An item is HTML, or `[main, aside]` to put a short value on the right. */
function list(items: readonly ListItem[], empty = ''): string {
  if (!items.length) return `<p class="quality-empty">${empty}</p>`;
  return (
    '<ul class="quality-rows">' +
    items
      .map(
        (item) =>
          '<li>' +
          (Array.isArray(item)
            ? `<div class="quality-rows__line"><span>${item[0]}</span><span>${item[1]}</span></div>` +
              (item[2] ? `<small>${item[2]}</small>` : '')
            : item) +
          '</li>',
      )
      .join('') +
    '</ul>'
  );
}

// The panel's × button always hides the whole panel; the ⓘ Details button in the toolbar brings it back.
const HIDE_PANEL_BUTTON =
  '<button type="button" class="quality-panel__close" data-hide-panel title="Hide the details panel" aria-label="Hide the details panel"><i class="fas fa-times" aria-hidden="true"></i></button>';
const PANEL_TABS: ReadonlyArray<readonly [MapLevel, string]> = [
  ['modules', 'Module'],
  ['files', 'Files'],
  ['symbols', 'Function'],
];

const GUIDE: Record<MapLevel, { title: string; steps: readonly string[] }> = {
  modules: {
    title: 'How to read the modules',
    steps: [
      '<strong>Circles</strong> are catalog modules sized by lines of code, stacked above their dependencies.',
      '<strong>Arcs</strong> point to what a module uses: orange dashed = undeclared, dotted grey = declared without code references, inner/upward = against layering.',
      '<strong>Purple diamonds</strong> are shared file contracts between repositories.',
      'Click a module or arc for details; double-click a module for its files. Drag to pan, <kbd>Ctrl</kbd>/<kbd>⌘</kbd>+scroll to zoom.',
    ],
  },
  files: {
    title: 'How to read the files',
    steps: [
      `<strong>Dots</strong> are files sized by line count inside each module's circle; ringed dots exceed ${FILE_BUDGET.toLocaleString('en')} lines.`,
      '<strong>Lines</strong> connect files that reference each other; dashed black lines mark copied code.',
      'Colour by <strong>Branch coverage</strong> for per-file coverage (grey = unmeasured).',
      'Click a file for details; double-click a file or module circle for its functions.',
    ],
  },
  symbols: {
    title: 'How to read the functions',
    steps: [
      '<strong>Dots</strong> are functions or classes sized by how many callers use them; hollow dots have no static references in production code.',
      '<strong>Lines</strong> show direct calls and references (calls through objects such as <code>self.save()</code> or <code>this.render()</code> are not traced).',
      'Click a module in the list or double-click its circle to isolate it; <kbd>Esc</kbd> or <strong>Reset</strong> shows all functions.',
      'Click a dot for callers and callees, or use <strong>Search</strong> to jump by name.',
    ],
  },
};

function panelHeaderHtml(level: MapLevel): string {
  return (
    '<div class="quality-panel__header">' +
    '<div class="quality-segmented quality-segmented--small" role="group" aria-label="Map level">' +
    PANEL_TABS.map(
      ([id, label]) =>
        `<button type="button" class="quality-segmented__option${id === level ? ' is-active' : ''}" data-panel-level="${id}" aria-pressed="${id === level}">${label}</button>`,
    ).join('') +
    `</div>${HIDE_PANEL_BUTTON}</div>`
  );
}

function guideStepsHtml(level: MapLevel): string {
  return `<ul class="quality-steps">${GUIDE[level].steps.map((step) => `<li>${step}</li>`).join('')}</ul>`;
}

function detailChrome(
  state: Partial<Pick<DashboardState, 'level'>> | null | undefined,
  eyebrow: string,
): string {
  const level: MapLevel = state?.level ?? 'modules';
  return (
    panelHeaderHtml(level) +
    `<details class="quality-panel__guide"><summary>${GUIDE[level].title}</summary>${guideStepsHtml(level)}</details>` +
    `<div class="quality-panel__context"><p class="c-eyebrow">${eyebrow}</p>` +
    '<button type="button" class="c-link-button quality-panel__clear" data-clear-selection title="Clear selection (Esc)">Clear</button></div>'
  );
}

export function overviewHtml(
  state?: Partial<Pick<DashboardState, 'level'>> | null,
): string {
  const level: MapLevel = state?.level ?? 'modules';
  return (
    panelHeaderHtml(level) +
    `<h2 class="quality-panel__title">${GUIDE[level].title}</h2>` +
    guideStepsHtml(level)
  );
}

function fileButton(fileId: string): string {
  return `<a href="#${escapeHtml(fileId)}" class="quality-link" data-select-file="${escapeHtml(fileId)}">${escapeHtml(baseName(fileId))}</a>`;
}

export function moduleHtml(context: QualityContext, moduleId: string): string {
  const module = context.modules[moduleId];
  if (!module) return '';
  const codeMap = context.data.code_map;
  const row = context.report.modules?.[moduleId];
  const interfaceRows = codeMap.interface?.[moduleId] ?? [];
  const outgoing = context.moduleLinks.filter((link) => link.source === moduleId);
  const incoming = context.moduleLinks.filter((link) => link.target === moduleId);
  const mine = (fileId: string): boolean => context.owners[fileId] === moduleId;
  const lanes = LANES.map(([lane, label]) => {
    const summary = laneSummary(row, lane);
    return (
      `<div><dt>${label}</dt><dd>${statusBadge(summary.status, summary.text)}` +
      (summary.detail ? `<small>${escapeHtml(summary.detail)}</small>` : '') +
      '</dd></div>'
    );
  }).join('');
  const count = (label: string, value: number): string =>
    `<div><dt>${label}</dt><dd>${value.toLocaleString('en')}</dd></div>`;
  const dependencyItem = (link: ModuleLink, other: string): [string, string] => [
    moduleButton(other),
    (link.count ? plural(link.count, 'reference') : 'no code reference') +
      (link.declared ? '' : ' · <strong class="quality-warn-text">not declared</strong>'),
  ];
  const used = interfaceRows.map(
    (symbol) =>
      `<code>${escapeHtml(symbol.name)}</code>` +
      (/^_[^_]/.test(symbol.name)
        ? ' <span class="quality-tag quality-tag--warn">private name</span>'
        : '') +
      `<small>${sourceLink(context.data, symbol.file, symbol.line)} · used by ${symbol.used_by.map(shortName).map(escapeHtml).join(', ')}</small>`,
  );
  const level = (id: MapLevel, icon: string, label: string): string =>
    context.state.level === id
      ? ''
      : `<button type="button" class="quality-button" data-go-level="${id}" data-go-module="${escapeHtml(moduleId)}"><i class="fas ${icon}" aria-hidden="true"></i> ${label}</button>`;
  return (
    detailChrome(
      context.state,
      `${escapeHtml(REPOSITORIES[module.repository]?.label ?? module.repository)} module`,
    ) +
    `<h2 class="quality-panel__title">${escapeHtml(module.title)}</h2>` +
    `<div class="quality-panel__meta"><code>${escapeHtml(module.id)}</code></div>` +
    `<p>${escapeHtml(module.responsibility ?? '')}</p>` +
    `<p class="quality-actions">${level('files', 'fa-file-code', 'Its files')}${level('symbols', 'fa-code', 'Its functions')}</p>` +
    (row ? `<h3 class="quality-panel__subtitle">CI results</h3><dl class="quality-kv">${lanes}</dl>` : '') +
    '<h3 class="quality-panel__subtitle">To clean up</h3><dl class="quality-kv">' +
    count(
      'Functions nothing mentions',
      context.tidy.unused.filter((symbol) => mine(symbol.file)).length,
    ) +
    (context.tidy.unreached.some((route) => mine(route.file))
      ? count(
          'Routes nothing reaches',
          context.tidy.unreached.filter((route) => mine(route.file)).length,
        )
      : '') +
    count(
      'Copied blocks',
      context.tidy.clones.filter((clone) => clone.files.some(mine)).length,
    ) +
    count(
      `Files over ${FILE_BUDGET.toLocaleString('en')} lines`,
      context.tidy.large.filter((file) => mine(file.id)).length,
    ) +
    '</dl>' +
    '<h3 class="quality-panel__subtitle">Depends on</h3>' +
    list(
      outgoing.map((link) => dependencyItem(link, link.target)),
      'Nothing.',
    ) +
    '<h3 class="quality-panel__subtitle">Used by</h3>' +
    list(
      incoming.map((link) => dependencyItem(link, link.source)),
      'No other module.',
    ) +
    `<h3 class="quality-panel__subtitle">Used from other modules (${interfaceRows.length})</h3>` +
    list(
      used,
      "No function or class is referenced from another module's code. Use may go through the database or a URL built at runtime, which the map does not see.",
    )
  );
}

export function moduleLinkHtml(context: QualityContext, link: ModuleLink): string {
  const symbols = (context.data.code_map.interface?.[link.target] ?? []).filter((symbol) =>
    symbol.used_by.includes(link.source),
  );
  const files: Record<string, { source: string; target: string; kinds: Record<string, number> }> =
    {};
  link.links.forEach((item) => {
    const key = `${item.source}>${item.target}`;
    let entry = files[key];
    if (!entry) {
      entry = { source: item.source, target: item.target, kinds: {} };
      files[key] = entry;
    }
    addCount(entry.kinds, item.kind, item.count);
  });
  const status =
    link.count === 0
      ? 'The catalog declares this dependency, but no code reference was found. It may go through the database or a URL built at runtime, which the map does not see, or the declaration is out of date.'
      : link.declared
        ? 'The catalog declares this dependency.'
        : '<strong class="quality-warn-text">The catalog does not declare this dependency.</strong> Either declare it in <code>quality/modules.json</code> or remove the reference.';
  return (
    detailChrome(context.state, 'Module dependency') +
    `<h2 class="quality-panel__title">${moduleButton(link.source)} → ${moduleButton(link.target)}</h2>` +
    `<p>${status}</p>` +
    (link.count
      ? `<p class="quality-muted">${plural(link.count, 'code reference')}: ${escapeHtml(kindsText(link.kinds))}.</p>`
      : '') +
    `<h3 class="quality-panel__subtitle">Names used (${symbols.length})</h3>` +
    list(
      symbols.map(
        (symbol) =>
          `<code>${escapeHtml(symbol.name)}</code><small>${sourceLink(context.data, symbol.file, symbol.line)}</small>`,
      ),
      'Only whole modules or files are referenced.',
    ) +
    '<h3 class="quality-panel__subtitle">Files</h3>' +
    list(
      Object.values(files).map(
        (item) =>
          `${sourceLink(context.data, item.source)} → ${sourceLink(context.data, item.target)}` +
          `<small>${escapeHtml(kindsText(item.kinds))}</small>`,
      ),
      'None.',
    )
  );
}

/** Several modules in focus: what they are and every dependency between them, the lines the map keeps lit. */
export function modulesHtml(context: QualityContext, moduleIds: readonly string[]): string {
  const chosen = new Set(moduleIds);
  const between = context.moduleLinks.filter(
    (link) => chosen.has(link.source) && chosen.has(link.target),
  );
  return (
    detailChrome(context.state, `${moduleIds.length} modules`) +
    `<h2 class="quality-panel__title">${moduleIds.map(moduleButton).join(' + ')}</h2>` +
    '<p class="quality-muted">The map keeps these modules and lights the lines that go from one to another. The others fade.</p>' +
    `<h3 class="quality-panel__subtitle">Dependencies between them (${between.length})</h3>` +
    list(
      between.map((link): [string, string, string] => [
        linkButton(link),
        link.count ? plural(link.count, 'reference') : 'declared only',
        link.declared ? '' : 'Not declared in the catalog',
      ]),
      'No code of one refers to code of another.',
    )
  );
}

export function fileHtml(context: QualityContext, fileId: string): string {
  const codeMap = context.data.code_map;
  const file = context.files[fileId];
  if (!file) return '';
  const owners = context.owners;
  const ends = (links: readonly DotLink[], end: 'source' | 'target'): string[] =>
    links.map((link) => {
      const targetId = link[end];
      const targetOwner = owners[targetId] ?? '';
      return (
        fileButton(targetId) +
        (targetOwner !== file.module
          ? ` <span class="quality-tag">${escapeHtml(shortName(targetOwner))}</span>`
          : '') +
        `<small>${escapeHtml(kindsText(link.kinds))}</small>`
      );
    });
  const links = context.fileLinks ?? fileLinks(codeMap);
  const used = (codeMap.interface?.[file.module] ?? []).filter((symbol) => symbol.file === fileId);
  const routes = (codeMap.routes ?? []).filter((route) => route.file === fileId);
  const pageLinks: Record<string, number> = {};
  codeMap.links
    .filter((link) => !drawn(link) && link.source === fileId)
    .forEach((link) => addCount(pageLinks, link.target, link.count));
  const coverage = context.report.files?.[fileId];
  const copies = (codeMap.clones ?? [])
    .map((clone, index) => ({ clone, index }))
    .filter(({ clone }) => clone.files.includes(fileId));
  const reached = (route: CodeMapRoute): string =>
    [
      route.requested_by.length
        ? `requested by ${route.requested_by.map(baseName).map(escapeHtml).join(', ')}`
        : '',
      route.linked_by.length
        ? `linked from ${route.linked_by.map(baseName).map(escapeHtml).join(', ')}`
        : '',
    ]
      .filter(Boolean)
      .join('; ') || 'Nothing in the code reaches it';
  const facts = [
    plural(file.lines ?? 0, 'line'),
    plural(file.symbols ?? 0, 'function or class', 'functions and classes'),
  ];
  if (coverage && coverageOf(coverage) !== null) {
    facts.push(
      typeof coverage.branches === 'number' ? `${coverage.branches}% branch coverage` : 'no branches',
    );
    if (typeof coverage.lines === 'number') facts.push(`${coverage.lines}% of lines covered`);
  }
  return (
    detailChrome(context.state, `File in ${escapeHtml(shortName(file.module))}`) +
    `<h2 class="quality-panel__title">${escapeHtml(baseName(fileId))}</h2>` +
    `<p>${sourceLink(context.data, fileId)}</p>` +
    `<p class="quality-muted">${facts.join(', ')}.</p>` +
    (file.symbols && context.state.level !== 'symbols'
      ? `<p class="quality-actions"><button type="button" class="quality-button" data-show-functions="${escapeHtml(fileId)}"><i class="fas fa-code" aria-hidden="true"></i> Its functions</button></p>`
      : '') +
    `<h3 class="quality-panel__subtitle">Used from other modules (${used.length})</h3>` +
    list(
      used.map(
        (symbol) =>
          `<code>${escapeHtml(symbol.name)}</code><small>by ${symbol.used_by.map(shortName).map(escapeHtml).join(', ')}</small>`,
      ),
      'Nothing in this file.',
    ) +
    (routes.length
      ? `<h3 class="quality-panel__subtitle">Routes (${routes.length})</h3>` +
        list(
          routes.map((route): [string, string, string] => [
            `<code>${escapeHtml(route.pattern)}</code>`,
            escapeHtml(route.methods.join(', ')),
            reached(route),
          ]),
          '',
        )
      : '') +
    '<h3 class="quality-panel__subtitle">Uses</h3>' +
    list(
      ends(
        links.filter((link) => link.source === fileId),
        'target',
      ),
      'No other file.',
    ) +
    '<h3 class="quality-panel__subtitle">Used by</h3>' +
    list(
      ends(
        links.filter((link) => link.target === fileId),
        'source',
      ),
      'No other file.',
    ) +
    (copies.length
      ? `<h3 class="quality-panel__subtitle">Copied code (${copies.length})</h3>` +
        list(
          copies.map(({ clone, index }): [string, string, string] => {
            const here = clone.locations.find((location) => location.file === fileId);
            const other = clone.locations.find((location) => location !== here);
            const range = here ? `Lines ${here.start}–${here.end}` : 'Copied block';
            return [
              `<a href="#clone" class="quality-link" data-select-clone="${index}">${range}</a>`,
              plural(clone.lines ?? 0, 'line'),
              other ? `also in ${sourceLink(context.data, other.file, other.start)}` : '',
            ];
          }),
          '',
        )
      : '') +
    (Object.keys(pageLinks).length
      ? '<h3 class="quality-panel__subtitle">Links to pages</h3>' +
        list(
          Object.keys(pageLinks)
            .sort()
            .map((target): [string, string] => [
              fileButton(target),
              plural(pageLinks[target] ?? 0, 'link'),
            ]),
          '',
        )
      : '')
  );
}

/** A function's callers and callees, each a link that selects it on the Functions level. */
export function functionHtml(context: QualityContext, symbolId: string): string {
  const codeMap = context.data.code_map;
  const symbol = context.symbols[symbolId];
  if (!symbol) return '';
  const moduleId = context.owners[symbol.file] ?? '';
  const route = (codeMap.routes ?? []).find((item) => item.symbol === symbolId);
  const usedBy = (codeMap.interface?.[moduleId] ?? []).find((item) => item.id === symbolId);
  const links = (codeMap.symbol_links ?? []).filter(
    (link) => link.source === symbolId || link.target === symbolId,
  );
  const end = (id: string): string => {
    const other = context.symbols[id];
    const file = other ? other.file : id;
    const otherOwner = context.owners[file] ?? '';
    const tag =
      otherOwner !== moduleId
        ? ` <span class="quality-tag">${escapeHtml(shortName(otherOwner))}</span>`
        : '';
    const name = other
      ? `<a href="#${escapeHtml(id)}" class="quality-link" data-select-function="${escapeHtml(id)}"><code>${escapeHtml(other.name)}</code></a>`
      : `${fileButton(id)} (file level)`;
    return `${name}${tag}<small>${sourceLink(context.data, file, other ? other.line : null)}</small>`;
  };
  const rows = (side: 'source' | 'target', other: 'source' | 'target'): Array<[string, string]> =>
    links
      .filter((link) => link[side] === symbolId)
      .sort((a, b) => a[other].localeCompare(b[other]) || a.kind.localeCompare(b.kind))
      .map((link) => [end(link[other]), escapeHtml(kindsText({ [link.kind]: link.count }))]);
  return (
    detailChrome(context.state, `Function in ${escapeHtml(baseName(symbol.file))}`) +
    `<h2 class="quality-panel__title"><code>${escapeHtml(symbol.name)}</code></h2>` +
    `<p>${sourceLink(context.data, symbol.file, symbol.line)}</p>` +
    `<p class="quality-muted">In ${fileButton(symbol.file)}, module ${moduleButton(moduleId)}.</p>` +
    (symbol.unused
      ? '<p class="quality-callout">Nothing else in the code of either repository mentions this name, tests aside. It is probably unused: check for a call the map cannot see before deleting it.</p>'
      : '') +
    (route
      ? `<p>Answers <code>${escapeHtml(`${route.methods.join(', ')} ${route.pattern}`)}</code>.</p>`
      : '') +
    (usedBy
      ? `<p class="quality-muted">Used from ${usedBy.used_by.map(shortName).map(escapeHtml).join(', ')}.</p>`
      : '') +
    '<h3 class="quality-panel__subtitle">Used by</h3>' +
    list(rows('target', 'source'), 'Nothing the map can see.') +
    '<h3 class="quality-panel__subtitle">Uses</h3>' +
    list(rows('source', 'target'), 'Nothing the map can see.')
  );
}

/** One pair of copied blocks: where each copy is. */
export function cloneHtml(context: QualityContext, index: number): string {
  const clone = context.data.code_map.clones?.[index];
  if (!clone) return '';
  return (
    detailChrome(context.state, 'Copied code') +
    `<h2 class="quality-panel__title">${plural(clone.lines ?? 0, 'line')} found twice</h2>` +
    '<p>The same block of code is in both places. One shared function would leave a single copy to change.</p>' +
    list(
      clone.locations.map((location): [string, string, string] => [
        `${fileButton(location.file)} <span class="quality-tag">${escapeHtml(shortName(context.owners[location.file] ?? ''))}</span>`,
        `lines ${location.start}–${location.end}`,
        sourceLink(context.data, location.file, location.start),
      ]),
      '',
    )
  );
}

export function contractHtml(context: QualityContext, contractId: string): string {
  const contract = (context.data.code_map.contracts ?? []).find(
    (item) => `contract:${item.id}` === contractId,
  );
  if (!contract) return '';
  return (
    detailChrome(context.state, 'Contract') +
    `<h2 class="quality-panel__title">${escapeHtml(contract.title)}</h2>` +
    `<p><code>${escapeHtml(contract.id)}</code></p>` +
    '<p>The repositories do not import each other. They agree on this versioned format instead, and contract tests check both sides.</p>' +
    '<h3 class="quality-panel__subtitle">Produced by</h3>' +
    list(contract.producers.map(moduleButton), 'Nobody.') +
    '<h3 class="quality-panel__subtitle">Consumed by</h3>' +
    list(contract.consumers.map(moduleButton), 'Nobody.')
  );
}

interface FindingGroup {
  title: string;
  lead: string;
  items: readonly ListItem[];
  warn?: boolean;
}

/**
 * Findings as cards, each a titled list with its count; `warn` marks a list as something to act on. A card shows
 * FINDING_ROWS rows and folds the rest away. The groups that found nothing share one card of one line each, so an
 * empty check never takes a card of its own.
 */
function findingGroups(groups: readonly FindingGroup[]): string {
  const card = ({ title, lead, items, warn = true }: FindingGroup): string =>
    `<div class="quality-finding${warn ? ' quality-finding--warn' : ''}">` +
    `<div class="quality-finding__head"><h3>${title}</h3><span class="quality-finding__count">${items.length}</span></div>` +
    `<p>${lead}</p>${list(items.slice(0, FINDING_ROWS))}` +
    (items.length > FINDING_ROWS
      ? `<details class="quality-more"><summary>Show ${items.length - FINDING_ROWS} more</summary>${list(items.slice(FINDING_ROWS))}</details>`
      : '') +
    '</div>';
  const clear = groups.filter((group) => !group.items.length);
  return (
    groups
      .filter((group) => group.items.length)
      .map(card)
      .join('') +
    (clear.length
      ? '<ul class="quality-clear">' +
        clear
          .map(
            (group) =>
              '<li><i class="fas fa-check" aria-hidden="true"></i>' +
              `<span><strong>${group.title}:</strong> none. <small>${group.lead}</small></span></li>`,
          )
          .join('') +
        '</ul>'
      : '')
  );
}

export function findingsHtml(context: QualityContext): string {
  const findings = context.findings;
  const privateItems: ListItem[] = findings.privateNames.map((symbol) => [
    `<code>${escapeHtml(symbol.name)}</code> in ${moduleButton(symbol.module)}`,
    `used by ${symbol.used_by.map(shortName).map(escapeHtml).join(', ')}`,
    sourceLink(context.data, symbol.file, symbol.line),
  ]);
  return findingGroups([
    {
      title: 'Undeclared module dependencies',
      lead: 'Code in one module references another module the catalog does not list as a dependency.',
      items: findings.undeclared.map((link): [string, string] => [
        linkButton(link),
        plural(link.count, 'reference'),
      ]),
    },
    {
      title: 'Modules that depend on each other',
      lead: 'Each of the two modules references the other, so neither can change in isolation.',
      items: findings.cycles.map(
        (link) => `${moduleButton(link.source)} ⇄ ${moduleButton(link.target)}`,
      ),
    },
    {
      title: 'Private names used across a boundary',
      lead: 'A name starting with <code>_</code> is internal to its module, but another module uses it.',
      items: privateItems,
    },
    {
      title: 'Declared dependencies without code references',
      lead: 'These may go through the database or a URL built at runtime, which the map does not see, or the declaration is out of date.',
      items: findings.unused.map(linkButton),
    },
  ]);
}

export function blindSpotsHtml(context: QualityContext): string {
  const data = context.data;
  const spots = blindSpots(data.code_map);
  const at = (row: { file: string; line: number }): string => sourceLink(data, row.file, row.line);
  return findingGroups([
    {
      title: 'References that reach nothing',
      lead: 'A URL, <code>url_for</code> endpoint or template name in the code that the app does not serve: a typo, a route that was removed, or a URL with a part the map could not follow.',
      items: spots.unmatched.map((row): [string, string, string] => [
        `<code>${escapeHtml(row.reference)}</code>`,
        escapeHtml(UNMATCHED_KINDS[row.kind] ?? row.kind),
        at(row),
      ]),
    },
    {
      title: 'URLs and templates chosen at runtime',
      lead: 'Here the code passes a variable, not a fixed text, to a request, <code>url_for</code> or <code>render_template</code>, so the map draws no arrow from this line. This is expected and not a defect: it only means an arrow may be missing.',
      items: spots.dynamic.map((row): [string, string, string] => [
        `<code>${escapeHtml(row.expression)}</code>`,
        escapeHtml(DYNAMIC_KINDS[row.kind] ?? row.kind),
        at(row),
      ]),
      warn: false,
    },
    {
      title: 'Browser names declared by several scripts',
      lead: 'Scripts share one global scope, so a reference to one of these names cannot be linked to one script; on a page loading several, the last one wins.',
      items: spots.sharedNames.map((row): [string, string, string] => [
        `<code>${escapeHtml(row.name)}</code>`,
        plural(row.symbols.length, 'script'),
        row.symbols
          .map((symbol) => sourceLink(data, symbolFile(symbol), symbolLine(symbol)))
          .join('<br>'),
      ]),
    },
  ]);
}

export function cleanupHtml(context: QualityContext): string {
  const data = context.data;
  const tidy = context.tidy;
  const moduleTag = (fileId: string): string =>
    ` <span class="quality-tag">${escapeHtml(shortName(context.owners[fileId] ?? ''))}</span>`;
  const repositoryTag = (files: string[]): string => {
    const [repository = '', ...others] = [...new Set(files.map(repositoryOf))];
    const label = others.length ? 'Across repositories' : (REPOSITORIES[repository]?.label ?? repository);
    return ` <span class="quality-tag">${escapeHtml(label)}</span>`;
  };
  const routeLink = (route: CodeMapRoute): string => {
    const label = `<code>${escapeHtml(route.pattern)}</code>`;
    return route.symbol && context.symbols[route.symbol]
      ? `<a href="#${escapeHtml(route.symbol)}" class="quality-link" data-select-function="${escapeHtml(route.symbol)}">${label}</a>`
      : `<a href="#${escapeHtml(route.file)}" class="quality-link" data-select-file="${escapeHtml(route.file)}">${label}</a>`;
  };
  return findingGroups([
    {
      title: 'Functions nothing mentions',
      warn: false,
      lead: 'The name of the function or class appears nowhere else in the code of either repository, tests aside. Probably unused: check for a call the map cannot see before deleting.',
      items: tidy.unused.map((symbol): [string, string, string] => [
        `<a href="#${escapeHtml(symbol.id)}" class="quality-link" data-select-function="${escapeHtml(symbol.id)}"><code>${escapeHtml(symbol.name)}</code></a>${moduleTag(symbol.file)}`,
        '',
        sourceLink(data, symbol.file, symbol.line),
      ]),
    },
    {
      title: 'Routes nothing in the code reaches',
      warn: false,
      lead: 'No script, template or view requests or links to these. They may serve outside clients, crawlers or links in the documentation, be reached through a URL built at runtime, or be unused.',
      items: tidy.unreached.map((route): [string, string, string] => [
        routeLink(route) + moduleTag(route.file),
        escapeHtml(route.methods.join(', ')),
        sourceLink(data, route.file, route.line),
      ]),
    },
    {
      title: 'Copied code',
      warn: false,
      lead: 'The same block of at least 10 lines in two places. Copies across repositories can be deliberate.',
      items: tidy.clones
        .map((clone, index) => ({ clone, index }))
        .sort((a, b) => (b.clone.lines ?? 0) - (a.clone.lines ?? 0))
        .map(({ clone, index }): [string, string, string] => [
          `<a href="#clone" class="quality-link" data-select-clone="${index}">${clone.files.map(baseName).map(escapeHtml).join(' ⇄ ')}</a>` +
            repositoryTag(clone.files),
          plural(clone.lines ?? 0, 'line'),
          clone.locations
            .map((location) => sourceLink(data, location.file, location.start))
            .join('<br>'),
        ]),
    },
    {
      title: `Files over ${FILE_BUDGET.toLocaleString('en')} lines`,
      warn: false,
      lead: 'Long files are hard to review.',
      items: tidy.large.map((file): [string, string, string] => [
        fileButton(file.id) + moduleTag(file.id),
        `${(file.lines ?? 0).toLocaleString('en')} lines`,
        sourceLink(data, file.id),
      ]),
    },
  ]);
}

export function figuresHtml(context: QualityContext): string {
  const codeMap = context.data.code_map;
  const findings = context.findings;
  const figure = (value: number, label: string, target: string, warn?: boolean): string =>
    `<a class="c-figure${warn && value ? ' c-figure--warn' : ''}" href="#${target}">` +
    `<strong class="c-figure__value">${value.toLocaleString('en')}</strong><span class="c-figure__label">${label}</span></a>`;
  return (
    figure(codeMap.modules.length, 'Modules', 'qualityMapTitle') +
    figure(codeMap.files.length, 'Files', 'qualityMapTitle') +
    figure((codeMap.symbols ?? []).length, 'Functions and classes', 'qualityMapTitle') +
    figure(
      findings.undeclared.length +
        findings.cycles.length +
        findings.privateNames.length +
        findings.unused.length,
      'Boundary findings',
      'qualityFindingsTitle',
      true,
    ) +
    figure(context.tidy.unused.length, 'Functions nothing mentions', 'qualityCleanupTitle') +
    figure(context.tidy.clones.length, 'Copied blocks', 'qualityCleanupTitle') +
    figure(
      context.tidy.large.length,
      `Files over ${FILE_BUDGET.toLocaleString('en')} lines`,
      'qualityCleanupTitle',
    )
  );
}

/** The CI results of every module: one row each, with a bar under its branch coverage. */
export function tableHtml(context: QualityContext): string {
  const report = context.report;
  const reportModules = report.modules ?? {};
  const head =
    '<thead><tr><th scope="col">Module</th>' +
    LANES.map(([, label]) => `<th scope="col">${label}</th>`).join('') +
    '</tr></thead>';
  return (
    head +
    '<tbody>' +
    Object.keys(reportModules)
      .sort()
      .map((moduleId) => {
        const row = reportModules[moduleId];
        if (!row) return '';
        const module = context.modules[moduleId];
        const cells = LANES.map(([lane]) => {
          const summary = laneSummary(row, lane);
          const share = lane === 'coverage' ? coverageOf(row.coverage) : null;
          return (
            `<td>${statusBadge(summary.status, summary.text, summary.detail)}` +
            (share === null
              ? ''
              : `<span class="quality-meter" aria-hidden="true"><span style="width:${share}%"></span></span>`) +
            '</td>'
          );
        }).join('');
        return (
          '<tr><th scope="row">' +
          (module
            ? moduleButton(moduleId) +
              `<span class="quality-table__repo">${escapeHtml(REPOSITORIES[module.repository]?.label ?? module.repository)}</span>`
            : escapeHtml(moduleId)) +
          `</th>${cells}</tr>`
        );
      })
      .join('') +
    '</tbody>'
  );
}

/** The pill beside the results: failed checks first, then whether every measurement is there. */
export function runStatus(report: Partial<QualityReport>): RunStatusSummary {
  if ((report.checks ?? []).some((check) => check.status === 'fail')) {
    return { tone: 'bad', label: 'Checks failed' };
  }
  if (report.completeness === 'complete') return { tone: 'good', label: 'Complete' };
  return {
    tone: 'warn',
    label: report.completeness
      ? report.completeness.charAt(0).toUpperCase() + report.completeness.slice(1)
      : 'Unknown',
  };
}

export function summaryHtml(data: QualityContextData): string {
  const report = data.report;
  if (!report) return '';
  const revision = report.revision ?? {};
  const checks = report.checks ?? [];
  const passed = checks.filter((check) => check.status === 'pass').length;
  const generated = report.generated_at ? new Date(report.generated_at) : null;
  const item = (label: string, value: string): string =>
    `<div class="quality-run__fact"><dt>${label}</dt><dd>${value}</dd></div>`;
  const commit = (repository: 'app' | 'engine'): string => {
    const sha = revision[repository];
    const base = data.source_urls?.[repository];
    if (!sha) return 'unknown';
    const label = `<code>${escapeHtml(sha.slice(0, 7))}</code>`;
    return base
      ? `<a href="${escapeHtml(base.replace(/\/blob\/[^/]+\/$/, `/commit/${sha}`))}" target="_blank" rel="noopener noreferrer">${label}</a>`
      : label;
  };
  return (
    item(
      'Required checks',
      !checks.length
        ? statusBadge('not_measured')
        : statusBadge(
            passed === checks.length ? 'pass' : 'fail',
            `${passed} of ${checks.length} passed`,
          ),
    ) +
    item('App commit', commit('app')) +
    item('Engine commit', commit('engine')) +
    item(
      'Measured',
      generated && !Number.isNaN(generated.getTime())
        ? escapeHtml(generated.toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' }))
        : 'unknown',
    ) +
    (data.run_url
      ? item(
          'Checks on GitHub',
          `<a href="${escapeHtml(data.run_url)}" target="_blank" rel="noopener noreferrer">CI run <i class="fas fa-external-link-alt" aria-hidden="true"></i></a>`,
        )
      : '')
  );
}

export function checksHtml(report: Partial<QualityReport>): string {
  const checks = report.checks ?? [];
  if (!checks.length) return '<p class="quality-empty">No check results recorded.</p>';
  return (
    '<ul class="quality-checks">' +
    checks
      .map((check) => `<li><code>${escapeHtml(check.name)}</code>${statusBadge(check.status)}</li>`)
      .join('') +
    '</ul>'
  );
}

/** Why there is nothing to show, in the words of the page. */
export function unavailableHtml(
  data: Pick<QualityUnavailableData, 'revision' | 'reason'> | null | undefined,
): string {
  const commit = data?.revision ? ` <code>${escapeHtml(String(data.revision).slice(0, 7))}</code>` : '';
  if (data?.reason === 'unknown_commit') {
    return '<strong>This server does not know which commit it runs.</strong> It finds the CI results by commit, from a Git checkout or a <code>REVISION</code> file.';
  }
  if (data?.reason === 'no_results') {
    return `<strong>No CI results for commit${commit} yet.</strong> They appear here a few minutes after the checks finish on GitHub. Missing results are not a passing result.`;
  }
  return '<strong>The code quality data could not be loaded.</strong> Missing results are not a passing result.';
}
