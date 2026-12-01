import type { ProblemStatsResponse } from '../../frontend/types/api';
import { ProblemsData } from '../../frontend/src/pages/problems-data';
import { ProblemsState } from '../../frontend/src/pages/problems-state';
import * as Utils from '../../frontend/src/shared/utils';

interface ControlledRequest<T> {
  promise: Promise<T>;
  aborted: boolean;
  resolve: (value: T) => Promise<void>;
}

const flush = async (): Promise<void> => {
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
};

function createControlledRequest<T>(signal?: AbortSignal | null): ControlledRequest<T> {
  let resolveFn!: (value: T) => void;
  const promise = new Promise<T>((resolve) => {
    resolveFn = resolve;
  });
  return {
    promise,
    get aborted() {
      return Boolean(signal?.aborted);
    },
    resolve(value: T) {
      resolveFn(value);
      return flush();
    },
  };
}

describe('problems type filter sync', () => {
  beforeEach(() => {
    document.body.innerHTML = `
      <button id="typeFilterButtonProblems"></button>
      <input type="checkbox" id="filterProblemTypeAll" />
      <span id="typeCountAll"></span>
      <input type="checkbox" id="filterProblemTypeAttributes" />
      <span id="typeCountAttributes"></span>
      <input type="checkbox" id="filterProblemTypeContradictsRouteMatching" />
      <span id="typeCountContradictsRouteMatching"></span>
      <input type="checkbox" id="filterProblemTypeDistance" />
      <span id="typeCountDistance"></span>
      <input type="checkbox" id="filterProblemTypeDuplicates" />
      <span id="typeCountDuplicates"></span>
      <input type="checkbox" id="filterProblemTypeUnmatched" />
      <span id="typeCountUnmatched"></span>
      <input type="checkbox" id="filterProblemTypeDisused" />
      <span id="typeCountDisused"></span>
      <input type="checkbox" id="filterProblemTypeIdentifier" />
      <span id="typeCountIdentifier"></span>
    `;
    ProblemsState.resetAll();
  });

  afterEach(() => {
    ProblemsData.destroy();
    ProblemsState.resetAll();
    document.body.innerHTML = '';
    jest.restoreAllMocks();
  });

  const checkbox = (selector: string): HTMLInputElement =>
    document.querySelector<HTMLInputElement>(selector)!;

  test('all state checks the master and all problem type checkboxes', () => {
    ProblemsData.updateTypeButtonDisplay();

    expect(document.querySelector('#typeFilterButtonProblems')?.textContent).toBe('Type: All');
    expect(checkbox('#filterProblemTypeAll').checked).toBe(true);
    expect(checkbox('#filterProblemTypeAttributes').checked).toBe(true);
    expect(checkbox('#filterProblemTypeContradictsRouteMatching').checked).toBe(true);
    expect(checkbox('#filterProblemTypeDistance').checked).toBe(true);
    expect(checkbox('#filterProblemTypeDuplicates').checked).toBe(true);
    expect(checkbox('#filterProblemTypeUnmatched').checked).toBe(true);
    expect(checkbox('#filterProblemTypeDisused').checked).toBe(true);
    expect(checkbox('#filterProblemTypeIdentifier').checked).toBe(true);
  });

  test('unchecking one type from the all state expands to the remaining explicit selection', () => {
    const next = ProblemsData.computeNextProblemTypeSelection([], 'distance', false);

    expect(next).toEqual([
      'attributes',
      'contradicts_route_matching',
      'duplicates',
      'unmatched',
      'disused',
      'identifier',
    ]);
  });

  test('checking the last missing type collapses back to the all state', () => {
    const next = ProblemsData.computeNextProblemTypeSelection(
      [
        'attributes',
        'contradicts_route_matching',
        'duplicates',
        'unmatched',
        'disused',
        'identifier',
      ],
      'distance',
      true,
    );

    expect(next).toEqual([]);
  });

  test('initializeProblemTypeFilter aborts stale /api/problems/stats requests and ignores out-of-order responses', async () => {
    const requests: ControlledRequest<ProblemStatsResponse>[] = [];
    jest.spyOn(Utils, 'fetchJson').mockImplementation((_url, _params, options) => {
      const req = createControlledRequest<ProblemStatsResponse>(options?.signal);
      requests.push(req);
      return req.promise as Promise<never>;
    });

    const first = ProblemsData.initializeProblemTypeFilter();
    const second = ProblemsData.initializeProblemTypeFilter();

    expect(requests).toHaveLength(2);
    expect(requests[0]?.aborted).toBe(true);
    expect(requests[1]?.aborted).toBe(false);

    await requests[1]!.resolve({
      all: { all: 42 },
      distance: { all: 12 },
      disused: { all: 5 },
    });
    await second;

    expect(document.getElementById('typeCountAll')?.textContent).toBe('42');
    expect(document.getElementById('typeCountDistance')?.textContent).toBe('12');
    expect(document.getElementById('typeCountDisused')?.textContent).toBe('5');

    // A late answer from the superseded first request must not overwrite newer counts.
    await requests[0]!.resolve({
      all: { all: 999 },
      distance: { all: 888 },
      disused: { all: 777 },
    });
    await first;

    expect(document.getElementById('typeCountAll')?.textContent).toBe('42');
    expect(document.getElementById('typeCountDistance')?.textContent).toBe('12');
    expect(document.getElementById('typeCountDisused')?.textContent).toBe('5');
  });
});
