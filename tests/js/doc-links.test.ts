/// <reference types="node" />
import * as fs from 'node:fs';
import * as path from 'node:path';
import { generatePopupHtml } from '../../frontend/src/components/popup-renderer';
import { ALL_PROBLEM_TYPES, getProblemTypeMeta } from '../../frontend/src/shared/problem-types';

const FRONTEND_SRC = path.join(__dirname, '../../frontend/src');
const DOC_LINK_PATTERN = /['"]\/docs\/([^'"#]+)(?:#([^'"]+))?['"]/g;

function collectTypeScriptFiles(dir: string): string[] {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectTypeScriptFiles(fullPath));
    } else if (entry.isFile() && entry.name.endsWith('.ts')) {
      files.push(fullPath);
    }
  }
  return files;
}

// tests/test_docs_rendering.py checks that every linked section exists.
describe('Links to the docs section explaining what is shown', () => {
  function docLink(html: string): string | null {
    const link = html.match(/<a href="([^"]+)" class="doc-link"/);
    return link?.[1] ?? null;
  }

  function matchedPopup(matchType: string): string {
    return generatePopupHtml(
      {
        id: 1,
        stop_type: 'matched',
        sloid: 'ch:1:sloid:1:1',
        osm_node_id: '1',
        match_type: matchType,
      },
      'atlas',
    );
  }

  // One match type per rule; which section each link opens is checked by tests/test_docs_rendering.py.
  test.each([
    'sloid_identifier',
    'uic_two_sided_stop',
    'uic_reference_local_ref',
    'name_one_osm',
    'gtfs_shared_direction',
    'uic_ref_group_long_distance',
    'local_ref_distance',
    'distance_ratio',
  ])('a popup with match type %s names it and links to the docs', (matchType) => {
    const html = matchedPopup(matchType);

    expect(html).toContain(matchType);
    expect(docLink(html)).toMatch(/^\/docs\/\w+/);
  });

  test('a group distance type keyed by name links to the distance rule, not the name rule', () => {
    expect(docLink(matchedPopup('name_group_distance'))).toMatch(/^\/docs\/distance_matching#/);
  });

  test('a match type without a rule section has no doc link', () => {
    expect(docLink(matchedPopup('osm_pair_propagation'))).toBeNull();
  });

  test('the middle of a matched two-sided stop has no match type: its popup names it and links to the rule', () => {
    const html = generatePopupHtml(
      { id: 1, stop_type: 'effectively_matched', osm_node_id: '8', match_type: null },
      'osm',
    );

    expect(html).toContain('Middle of a matched two-sided stop');
    expect(docLink(html)).toBe('/docs/reference_matching#two-sided-stops-two_sided_stop');
  });

  test('every canonical problem type defines a valid documentation section anchor', () => {
    for (const type of ALL_PROBLEM_TYPES) {
      const meta = getProblemTypeMeta(type);
      expect(meta.docsAnchor).toMatch(/^[a-z0-9-]+$/);
    }
  });

  test('every /docs/... link literal in frontend/src/**/*.ts uses a well-formed slug and anchor', () => {
    const tsFiles = collectTypeScriptFiles(FRONTEND_SRC);
    const links: string[] = [];

    for (const filePath of tsFiles) {
      const content = fs.readFileSync(filePath, 'utf8');
      for (const match of content.matchAll(DOC_LINK_PATTERN)) {
        const slug = match[1] ?? '';
        const anchor = match[2];
        expect(slug).toMatch(/^\w+$/);
        if (anchor !== undefined) {
          expect(anchor).toMatch(/^[\w-]+$/);
        }
        links.push(anchor ? `/docs/${slug}#${anchor}` : `/docs/${slug}`);
      }
    }

    expect(links).toContain('/docs/reference_matching#two-sided-stops-two_sided_stop');
    expect(links).toContain('/docs/distance_matching#nearest-candidate-rules');
  });
});
