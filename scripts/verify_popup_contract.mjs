#!/usr/bin/env node
/**
 * Bundle frontend/src/components/popup-renderer.ts in memory with esbuild and
 * render an array of `{ stop, viewType, options }` payloads read from stdin.
 *
 * Used by pytest cross-boundary contract tests to verify real Flask
 * `/api/stop_popup` JSON directly against the real TypeScript popup renderer.
 */
import { build } from 'esbuild';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const ENTRY = join(ROOT, 'frontend', 'src', 'components', 'popup-renderer.ts');

async function readStdin() {
    const chunks = [];
    for await (const chunk of process.stdin) {
        chunks.push(chunk);
    }
    return Buffer.concat(chunks).toString('utf8');
}

async function loadPopupRenderer() {
    const bundled = await build({
        entryPoints: [ENTRY],
        bundle: true,
        write: false,
        format: 'esm',
        platform: 'node',
        target: 'node20',
    });
    const code = bundled.outputFiles[0]?.text;
    if (!code) {
        throw new Error(`esbuild produced no output for ${ENTRY}`);
    }
    const dataUrl = `data:text/javascript;base64,${Buffer.from(code, 'utf8').toString('base64')}`;
    return import(dataUrl);
}

async function main() {
    const raw = await readStdin();
    const items = JSON.parse(raw);
    if (!Array.isArray(items)) {
        throw new Error('Expected a JSON array of { stop, viewType, options } items on stdin.');
    }
    const { generatePopupHtml } = await loadPopupRenderer();
    const rendered = items.map((item) => generatePopupHtml(item.stop, item.viewType, item.options ?? {}));
    process.stdout.write(JSON.stringify(rendered));
}

main().catch((error) => {
    console.error(error);
    process.exit(1);
});
