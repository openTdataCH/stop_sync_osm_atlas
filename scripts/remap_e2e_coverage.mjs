#!/usr/bin/env node
/**
 * Zero-dependency V8 JS coverage -> TypeScript source-map remapper.
 *
 * Reads per-workflow Playwright V8 coverage dumps from `<traceDir>/v8-coverage/*.json`,
 * resolves same-origin `/static/js/*.js` bundles to their esbuild `.js.map` files,
 * flattens nested V8 coverage ranges so uncalled functions/branches are excluded,
 * and writes repo-relative `frontend/src/**\/*.ts` executed & mapped line sets.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_STATIC_JS_DIR = join(REPO_ROOT, 'static', 'js');
const DEFAULT_OUTPUT_PATH = join(REPO_ROOT, 'quality', 'raw', 'e2e-frontend-coverage.json');

const BASE64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const BASE64_LOOKUP = new Int8Array(128).fill(-1);
for (let i = 0; i < BASE64_CHARS.length; i += 1) {
  BASE64_LOOKUP[BASE64_CHARS.charCodeAt(i)] = i;
}

/**
 * Normalize a source-map source entry to a POSIX repo-relative `frontend/src/**\/*.ts` path,
 * or return null if the source is outside `frontend/src/`.
 */
function normalizeSourcePath(mapFilePath, sourceRoot, rawSource, repoRoot = REPO_ROOT) {
  if (!rawSource || typeof rawSource !== 'string') return null;
  const baseDir = dirname(mapFilePath);
  const joined = sourceRoot ? join(sourceRoot, rawSource) : rawSource;
  const absPath = isAbsolute(joined) ? joined : resolve(baseDir, joined);
  const relPath = relative(repoRoot, absPath).split('\\').join('/');
  if (!relPath.startsWith('frontend/src/') || !relPath.endsWith('.ts')) return null;
  return relPath;
}

/**
 * Decode a Source Map v3 `mappings` string into per-generated-line segments:
 * `Array<Array<{ genCol: number, sourcePath: string, origLine: number }>>`
 * where `genLine` and `genCol` are 0-based and `origLine` is 1-based.
 */
export function decodeSourceMap(mapJson, mapFilePath, repoRoot = REPO_ROOT) {
  const sources = Array.isArray(mapJson?.sources) ? mapJson.sources : [];
  const sourceRoot = typeof mapJson?.sourceRoot === 'string' ? mapJson.sourceRoot : '';
  const resolvedSources = sources.map((src) =>
    normalizeSourcePath(mapFilePath, sourceRoot, src, repoRoot),
  );
  const mappings = typeof mapJson?.mappings === 'string' ? mapJson.mappings : '';

  const lines = [[]];
  let genLine = 0;
  let genCol = 0;
  let sourceIdx = 0;
  let origLine = 0;
  let origCol = 0;
  let pos = 0;
  const len = mappings.length;

  const readVlq = () => {
    let result = 0;
    let shift = 0;
    while (pos < len) {
      const code = mappings.charCodeAt(pos);
      pos += 1;
      const digit = code < 128 ? BASE64_LOOKUP[code] : -1;
      if (digit === -1) break;
      result += (digit & 31) << shift;
      shift += 5;
      if ((digit & 32) === 0) {
        const magnitude = result >>> 1;
        return (result & 1) === 1 ? -magnitude : magnitude;
      }
    }
    return 0;
  };

  while (pos < len) {
    const ch = mappings.charCodeAt(pos);
    if (ch === 59) { // ';'
      genLine += 1;
      genCol = 0;
      lines.push([]);
      pos += 1;
      continue;
    }
    if (ch === 44) { // ','
      pos += 1;
      continue;
    }

    genCol += readVlq();
    let fields = 1;
    while (pos < len) {
      const next = mappings.charCodeAt(pos);
      if (next === 44 || next === 59) break;
      const delta = readVlq();
      if (fields === 1) sourceIdx += delta;
      else if (fields === 2) origLine += delta;
      else if (fields === 3) origCol += delta;
      fields += 1;
    }

    if (fields >= 4) {
      const sourcePath = resolvedSources[sourceIdx] ?? null;
      if (sourcePath) {
        lines[genLine].push({ genCol, sourcePath, origLine: origLine + 1 });
      }
    }
  }

  for (const row of lines) {
    if (row.length > 1) row.sort((a, b) => a.genCol - b.genCol);
  }
  return { lines, origCol };
}

/**
 * Compute 0-based character start offsets for every line in a JS bundle string.
 */
function computeLineStarts(sourceText) {
  const starts = [0];
  for (let i = 0; i < sourceText.length; i += 1) {
    if (sourceText.charCodeAt(i) === 10) { // '\n'
      starts.push(i + 1);
    }
  }
  return starts;
}

/**
 * Flatten nested V8 function ranges into sorted, disjoint executed intervals (`count > 0`).
 * Inner ranges override outer ranges so uncalled functions and untaken branches stay excluded.
 */
export function flattenExecutedIntervals(functions) {
  const ranges = [];
  for (const fn of Array.isArray(functions) ? functions : []) {
    for (const range of Array.isArray(fn?.ranges) ? fn.ranges : []) {
      const start = Number(range?.startOffset);
      const end = Number(range?.endOffset);
      const count = Number(range?.count);
      if (Number.isFinite(start) && Number.isFinite(end) && end > start) {
        ranges.push({ start, end, count: Number.isFinite(count) ? count : 0 });
      }
    }
  }
  if (ranges.length === 0) return [];

  // Sort outermost first (start ASC, end DESC) so nesting forms a clean stack.
  ranges.sort((a, b) => a.start - b.start || b.end - a.end);

  const executed = [];
  const stack = [];
  let cursor = 0;

  const emit = (start, end, count) => {
    if (end <= start || count <= 0) return;
    const prev = executed[executed.length - 1];
    if (prev && prev.end >= start) {
      if (end > prev.end) prev.end = end;
    } else {
      executed.push({ start, end });
    }
  };

  for (const range of ranges) {
    while (stack.length > 0 && stack[stack.length - 1].end <= range.start) {
      const top = stack.pop();
      emit(cursor, top.end, top.count);
      if (top.end > cursor) cursor = top.end;
    }

    if (stack.length > 0) {
      const top = stack[stack.length - 1];
      if (top.start === range.start && top.end === range.end) {
        top.count = Math.max(top.count, range.count);
        continue;
      }
      if (range.start > cursor) {
        emit(cursor, range.start, top.count);
        cursor = range.start;
      }
    } else if (range.start > cursor) {
      cursor = range.start;
    }

    stack.push({ ...range });
  }

  while (stack.length > 0) {
    const top = stack.pop();
    emit(cursor, top.end, top.count);
    if (top.end > cursor) cursor = top.end;
  }

  return executed;
}

/**
 * Extract relative path under `static/js/` from a coverage entry URL, or null if ignored.
 */
function resolveBundleRelPath(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  let pathname;
  try {
    pathname = new URL(rawUrl, 'http://localhost').pathname;
  } catch {
    return null;
  }
  if (!pathname.startsWith('/static/js/') || !pathname.endsWith('.js')) return null;
  const rel = pathname.slice('/static/js/'.length);
  if (!rel || rel.includes('..')) return null;
  return rel;
}

function listJsMapFiles(dir, baseDir = dir) {
  if (!existsSync(dir)) return [];
  const results = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...listJsMapFiles(full, baseDir));
    } else if (entry.isFile() && entry.name.endsWith('.js.map')) {
      results.push({ fullPath: full, relPath: relative(baseDir, full).split('\\').join('/') });
    }
  }
  return results;
}

function sortedNumbers(set) {
  return Array.from(set).sort((a, b) => a - b);
}

/**
 * Remap all V8 coverage JSON files under `<traceDir>/v8-coverage/` into repo-relative TS line sets.
 */
export function remapTraceDir({
  traceDir,
  staticJsDir = DEFAULT_STATIC_JS_DIR,
  repoRoot = REPO_ROOT,
}) {
  const decodedCache = new Map();
  const mappedLinesByFile = new Map();

  const loadDecodedBundle = (mapFullPath) => {
    let cached = decodedCache.get(mapFullPath);
    if (cached !== undefined) return cached;
    if (!existsSync(mapFullPath)) {
      decodedCache.set(mapFullPath, null);
      return null;
    }
    const mapJson = JSON.parse(readFileSync(mapFullPath, 'utf8'));
    const { lines } = decodeSourceMap(mapJson, mapFullPath, repoRoot);
    const jsPath = mapFullPath.slice(0, -4);
    const diskSource = existsSync(jsPath) ? readFileSync(jsPath, 'utf8') : null;
    cached = { lines, diskSource };
    decodedCache.set(mapFullPath, cached);
    return cached;
  };

  // Pre-scan all `.js.map` bundles under `static/js/` to compute total mapped executable lines.
  for (const { fullPath } of listJsMapFiles(staticJsDir)) {
    const decoded = loadDecodedBundle(fullPath);
    if (!decoded) continue;
    for (const row of decoded.lines) {
      for (const seg of row) {
        let lineSet = mappedLinesByFile.get(seg.sourcePath);
        if (!lineSet) {
          lineSet = new Set();
          mappedLinesByFile.set(seg.sourcePath, lineSet);
        }
        lineSet.add(seg.origLine);
      }
    }
  }

  const workflowFiles = new Map(); // workflow -> Map<tsPath, Set<number>>
  const executedByFile = new Map(); // tsPath -> Set<number>
  const workflowsByFile = new Map(); // tsPath -> Set<string>

  const coverageDir = join(traceDir, 'v8-coverage');
  if (existsSync(coverageDir)) {
    const jsonFiles = readdirSync(coverageDir)
      .filter((name) => name.endsWith('.json'))
      .sort();

    for (const filename of jsonFiles) {
      const payload = JSON.parse(readFileSync(join(coverageDir, filename), 'utf8'));
      const workflow = String(payload?.workflow || filename.replace(/\.json$/, ''));
      const entries = Array.isArray(payload?.entries) ? payload.entries : [];

      let wfMap = workflowFiles.get(workflow);
      if (!wfMap) {
        wfMap = new Map();
        workflowFiles.set(workflow, wfMap);
      }

      for (const entry of entries) {
        const relBundle = resolveBundleRelPath(entry?.url);
        if (!relBundle) continue;
        const mapFullPath = join(staticJsDir, `${relBundle}.map`);
        const decoded = loadDecodedBundle(mapFullPath);
        if (!decoded) continue;

        const sourceText = typeof entry.source === 'string' && entry.source.length > 0
          ? entry.source
          : decoded.diskSource;
        if (!sourceText) continue;

        const executedIntervals = flattenExecutedIntervals(entry.functions);
        if (executedIntervals.length === 0) continue;

        const lineStarts = computeLineStarts(sourceText);
        let intervalIdx = 0;

        for (let genLine = 0; genLine < decoded.lines.length; genLine += 1) {
          const lineStart = lineStarts[genLine];
          if (lineStart === undefined) break;
          const segments = decoded.lines[genLine];
          for (const seg of segments) {
            const offset = lineStart + seg.genCol;
            while (
              intervalIdx < executedIntervals.length &&
              executedIntervals[intervalIdx].end <= offset
            ) {
              intervalIdx += 1;
            }
            if (intervalIdx >= executedIntervals.length) break;
            const current = executedIntervals[intervalIdx];
            if (offset >= current.start && offset < current.end) {
              let wfLineSet = wfMap.get(seg.sourcePath);
              if (!wfLineSet) {
                wfLineSet = new Set();
                wfMap.set(seg.sourcePath, wfLineSet);
              }
              wfLineSet.add(seg.origLine);

              let fileLineSet = executedByFile.get(seg.sourcePath);
              if (!fileLineSet) {
                fileLineSet = new Set();
                executedByFile.set(seg.sourcePath, fileLineSet);
              }
              fileLineSet.add(seg.origLine);

              let fileWorkflows = workflowsByFile.get(seg.sourcePath);
              if (!fileWorkflows) {
                fileWorkflows = new Set();
                workflowsByFile.set(seg.sourcePath, fileWorkflows);
              }
              fileWorkflows.add(workflow);
            }
          }
          if (intervalIdx >= executedIntervals.length) break;
        }
      }
    }
  }

  const workflowsOut = {};
  for (const workflow of Array.from(workflowFiles.keys()).sort()) {
    const fileMap = workflowFiles.get(workflow);
    const filesObj = {};
    for (const filePath of Array.from(fileMap.keys()).sort()) {
      filesObj[filePath] = sortedNumbers(fileMap.get(filePath));
    }
    workflowsOut[workflow] = { files: filesObj };
  }

  const allFiles = new Set([...mappedLinesByFile.keys(), ...executedByFile.keys()]);
  const filesOut = {};
  for (const filePath of Array.from(allFiles).sort()) {
    filesOut[filePath] = {
      executed_lines: sortedNumbers(executedByFile.get(filePath) ?? new Set()),
      mapped_lines: sortedNumbers(mappedLinesByFile.get(filePath) ?? new Set()),
      workflows: Array.from(workflowsByFile.get(filePath) ?? new Set()).sort(),
    };
  }

  return {
    schema_version: 1,
    workflows: workflowsOut,
    files: filesOut,
  };
}

function parseCliArgs(argv) {
  let traceDir = process.env.E2E_TRACE_DIR || join(REPO_ROOT, 'quality', 'raw', 'e2e-trace');
  let outputPath = DEFAULT_OUTPUT_PATH;
  let staticJsDir = DEFAULT_STATIC_JS_DIR;
  const positional = [];

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--trace-dir' && argv[i + 1]) {
      traceDir = resolve(argv[++i]);
    } else if ((arg === '--output' || arg === '-o') && argv[i + 1]) {
      outputPath = resolve(argv[++i]);
    } else if (arg === '--static-dir' && argv[i + 1]) {
      staticJsDir = resolve(argv[++i]);
    } else if (!arg.startsWith('-')) {
      positional.push(arg);
    }
  }

  if (positional[0]) traceDir = resolve(positional[0]);
  if (positional[1]) outputPath = resolve(positional[1]);
  return { traceDir, outputPath, staticJsDir };
}

const isMain =
  process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;

if (isMain) {
  const { traceDir, outputPath, staticJsDir } = parseCliArgs(process.argv.slice(2));
  const report = remapTraceDir({ traceDir, staticJsDir, repoRoot: REPO_ROOT });
  mkdirSync(dirname(outputPath), { recursive: true });
  writeFileSync(outputPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  const workflowCount = Object.keys(report.workflows).length;
  const executedFiles = Object.values(report.files).filter((f) => f.executed_lines.length > 0).length;
  const totalFiles = Object.keys(report.files).length;
  console.log(
    `Remapped E2E V8 coverage: ${workflowCount} workflow(s), ${executedFiles}/${totalFiles} TS files executed -> ${outputPath}`,
  );
}
