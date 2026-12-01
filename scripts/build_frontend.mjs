#!/usr/bin/env node
/**
 * Bundle TypeScript frontend entries into static/js/ using esbuild.
 *
 * Reads frontend/entries.json (shared with scripts/quality.py so templates link
 * cleanly to TypeScript entrypoints on the Code Map). Type-checking is performed
 * separately by `npm run typecheck` (`tsc --noEmit`).
 */
import { readFileSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const MANIFEST_PATH = join(ROOT, 'frontend', 'entries.json');
const OUT_DIR = join(ROOT, 'static', 'js');

const args = new Set(process.argv.slice(2));
const watch = args.has('--watch');
const minify = args.has('--minify') || process.env.NODE_ENV === 'production';

const manifest = JSON.parse(readFileSync(MANIFEST_PATH, 'utf8'));
const entries = manifest.entries;

if (!watch) {
    rmSync(OUT_DIR, { recursive: true, force: true });
}

/** @param {Array<{ output: string, source: string, format: 'iife' | 'esm' }>} group */
function buildOptions(format, group) {
    const entryPoints = Object.fromEntries(
        group.map((entry) => [
            entry.output.replace(/^js\//, '').replace(/\.js$/, ''),
            join(ROOT, entry.source),
        ]),
    );
    return {
        entryPoints,
        outdir: OUT_DIR,
        bundle: true,
        format,
        target: ['es2022'],
        platform: 'browser',
        sourcemap: true,
        minify,
        logLevel: 'info',
    };
}

const byFormat = new Map();
for (const entry of entries) {
    if (!byFormat.has(entry.format)) byFormat.set(entry.format, []);
    byFormat.get(entry.format).push(entry);
}

if (watch) {
    const contexts = [];
    for (const [format, group] of byFormat.entries()) {
        const ctx = await esbuild.context(buildOptions(format, group));
        await ctx.watch();
        contexts.push(ctx);
    }
    console.log(`Watching ${entries.length} TypeScript frontend entries...`);
    process.on('SIGINT', async () => {
        await Promise.all(contexts.map((ctx) => ctx.dispose()));
        process.exit(0);
    });
} else {
    const started = performance.now();
    await Promise.all(
        Array.from(byFormat.entries(), ([format, group]) => esbuild.build(buildOptions(format, group))),
    );
    const elapsedMs = Math.round(performance.now() - started);
    console.log(`Built ${entries.length} frontend bundles into static/js/ in ${elapsedMs}ms.`);
}
