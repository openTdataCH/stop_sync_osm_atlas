import {
  buildDirectionDropdownHtml,
  buildOrGroupHtml,
  buildRemovableChip,
  FilterChipUtils,
  generateOperatorChipsHtml,
  generateProblemChipGroups,
  joinWithAndHtml,
  renderProblemChips,
} from '../../frontend/src/components/filter-chip-utils';
import { escapeHtml } from '../../frontend/src/shared/utils';

describe('FilterChipUtils', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  test('supports an accessible label on removable chip actions', () => {
    const container = document.createElement('div');
    container.innerHTML = buildRemovableChip({
      label: 'UIC: 8507000',
      removeClass: 'remove-search',
      closeChar: '×',
      removeLabel: 'Clear identifier search',
    });

    const remove = container.querySelector<HTMLAnchorElement>('.remove-search');
    expect(remove?.textContent).toBe('×');
    expect(remove?.getAttribute('aria-label')).toBe('Clear identifier search');
    expect(remove?.getAttribute('title')).toBe('Clear identifier search');
  });

  test('escapes quotes in HTML and data attributes so selectors round-trip intact', () => {
    expect(escapeHtml(`<a title="x" data-k='y'>&</a>`)).toBe(
      '&lt;a title=&quot;x&quot; data-k=&#39;y&#39;&gt;&amp;&lt;/a&gt;',
    );

    const container = document.createElement('div');
    const selector = '.filter-problem-type[value="distance"]';
    container.innerHTML = buildRemovableChip({
      label: 'Problem: "Distance"',
      data: { type: 'problem', target: selector },
    });

    const remove = container.querySelector<HTMLAnchorElement>('.remove-filter');
    expect(remove?.dataset.type).toBe('problem');
    expect(remove?.dataset.target).toBe(selector);
  });

  test('joins OR and AND chip groups cleanly', () => {
    expect(buildOrGroupHtml([])).toBe('');
    expect(buildOrGroupHtml(['<span>A</span>'])).toBe('<span>A</span>');
    expect(buildOrGroupHtml(['<span>A</span>', '<span>B</span>'])).toContain('OR');

    expect(joinWithAndHtml([])).toBe('');
    expect(joinWithAndHtml(['<span>A</span>'])).toBe('<span>A</span>');
    expect(joinWithAndHtml(['<span>A</span>', '<span>B</span>'])).toContain('AND');
  });

  test('builds problem chips with shared problem type labels and wires removal callbacks', () => {
    window.ReviewConfig = { source_id_label: 'StopID' };
    const groups = generateProblemChipGroups(['distance', 'identifier'], [1, 2]);
    expect(groups).toHaveLength(2);
    expect(groups[0]).toContain('Distance');
    expect(groups[0]).toContain('OSM StopID');
    expect(groups[1]).toContain('Priority P1');

    const container = document.createElement('div');
    container.id = 'chips';
    document.body.appendChild(container);

    const onRemoveType = jest.fn();
    const onRemovePriority = jest.fn();
    const onRemoveOperator = jest.fn();
    const onRemoveArea = jest.fn();

    renderProblemChips('#chips', {
      problemTypes: ['distance'],
      priorities: ['2'],
      operators: ['SBB'],
      area: true,
      onRemoveType,
      onRemovePriority,
      onRemoveOperator,
      onRemoveArea,
    });

    container.querySelector<HTMLAnchorElement>('a.remove-type-chip')?.click();
    container.querySelector<HTMLAnchorElement>('a.remove-priority-chip')?.click();
    container.querySelector<HTMLAnchorElement>('a.remove-operator-chip')?.click();
    container.querySelector<HTMLAnchorElement>('a.remove-area-chip')?.click();

    expect(onRemoveType).toHaveBeenCalledWith('distance');
    expect(onRemovePriority).toHaveBeenCalledWith('2');
    expect(onRemoveOperator).toHaveBeenCalledWith('SBB');
    expect(onRemoveArea).toHaveBeenCalledTimes(1);

    renderProblemChips(container, {});
    expect(container.textContent).toContain('All entries');
  });

  test('builds operator chips and direction dropdowns safely', () => {
    const html = generateOperatorChipsHtml(['SBB & Co'], { context: 'index' });
    expect(html).toContain('SBB &amp; Co');
    expect(html).toContain('data-type="atlasOperator"');

    const dropdown = buildDirectionDropdownHtml({
      direction: ', 1, 0',
      mapIndex: 0,
      routeLabel: 'Route <14>',
      routeId: '91-14',
      showClose: true,
    });
    expect(dropdown).toContain('Route &lt;14&gt;');
    expect(dropdown).toContain('Dir: 1');
    expect(dropdown).toContain('data-route-id="91-14"');
    expect(dropdown).toContain('data-index="0"');
    expect(FilterChipUtils.buildRemovableChip).toBe(buildRemovableChip);
  });
});
