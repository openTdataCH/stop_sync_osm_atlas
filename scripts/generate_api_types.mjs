#!/usr/bin/env node
/**
 * Generate frontend/types/api.d.ts from quality/api_schemas/*.json.
 *
 * Single-Source Schema Triangle:
 *   quality/api_schemas/*.json  --->  pytest contract tests (jsonschema)
 *                               --->  frontend/types/api.d.ts (tsc)
 *
 * Run with `--check` in CI / quality gates to fail if api.d.ts is out of sync.
 */
import { readdirSync, readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SCHEMA_DIR = join(ROOT, 'quality', 'api_schemas');
const OUTPUT_PATH = join(ROOT, 'frontend', 'types', 'api.d.ts');

const checkOnly = process.argv.includes('--check');

function propKey(name) {
    return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name) ? name : JSON.stringify(name);
}

function refName(ref) {
    const match = /#\/\$defs\/([A-Za-z0-9_]+)$/.exec(ref);
    if (!match) throw new Error(`Unsupported $ref format: ${ref}`);
    return match[1];
}

function toTsType(schema, depth = 0) {
    if (!schema || typeof schema !== 'object') return 'unknown';

    if (typeof schema.$ref === 'string') {
        return refName(schema.$ref);
    }

    if (Object.prototype.hasOwnProperty.call(schema, 'const')) {
        return JSON.stringify(schema.const);
    }

    if (Array.isArray(schema.enum)) {
        return schema.enum.map((v) => JSON.stringify(v)).join(' | ');
    }

    if (Array.isArray(schema.oneOf)) {
        return schema.oneOf.map((branch) => wrapUnionMember(toTsType(branch, depth))).join(' | ');
    }

    if (Array.isArray(schema.anyOf)) {
        return schema.anyOf.map((branch) => wrapUnionMember(toTsType(branch, depth))).join(' | ');
    }

    if (Array.isArray(schema.type)) {
        const types = schema.type.map((t) => toTsType({ ...schema, type: t }, depth));
        return types.join(' | ');
    }

    switch (schema.type) {
        case 'string':
            return 'string';
        case 'integer':
        case 'number':
            return 'number';
        case 'boolean':
            return 'boolean';
        case 'null':
            return 'null';
        case 'array': {
            if (Array.isArray(schema.prefixItems)) {
                const tuple = schema.prefixItems.map((item) => toTsType(item, depth));
                return `[${tuple.join(', ')}]`;
            }
            const itemType = toTsType(schema.items, depth);
            return needsParensForArray(itemType) ? `(${itemType})[]` : `${itemType}[]`;
        }
        case 'object': {
            const props = schema.properties || {};
            const required = new Set(schema.required || []);
            const propNames = Object.keys(props);
            const lines = [];

            for (const name of propNames) {
                const fieldSchema = props[name];
                const opt = required.has(name) ? '' : '?';
                const fieldType = toTsType(fieldSchema, depth + 1);
                lines.push(`${propKey(name)}${opt}: ${fieldType};`);
            }

            if (schema.additionalProperties && typeof schema.additionalProperties === 'object') {
                const valueType = toTsType(schema.additionalProperties, depth + 1);
                if (propNames.length === 0) {
                    return `Record<string, ${valueType}>`;
                }
                lines.push(`[key: string]: ${valueType};`);
            } else if (propNames.length === 0) {
                return schema.additionalProperties === false ? 'Record<string, never>' : 'Record<string, unknown>';
            }

            const pad = '  '.repeat(depth);
            const innerPad = '  '.repeat(depth + 1);
            return `{\n${lines.map((l) => innerPad + l).join('\n')}\n${pad}}`;
        }
        default:
            return 'unknown';
    }
}

function needsParensForArray(tsType) {
    return tsType.includes(' | ') || tsType.includes(' & ') || tsType.includes('\n');
}

function wrapUnionMember(tsType) {
    return tsType.includes('\n') ? `(${tsType})` : tsType;
}

function emitNamedType(name, schema) {
    const body = toTsType(schema, 0);
    if (body.startsWith('{')) {
        return `export interface ${name} ${body}`;
    }
    return `export type ${name} = ${body};`;
}

function generate() {
    const files = readdirSync(SCHEMA_DIR)
        .filter((file) => file.endsWith('.schema.json'))
        .sort();

    const sections = [
        '/* eslint-disable */',
        '// AUTO-GENERATED from quality/api_schemas/*.schema.json',
        '// Do not edit by hand — run `npm run generate:api-types`.',
        '',
    ];

    const emittedNames = new Set();

    for (const file of files) {
        const schema = JSON.parse(readFileSync(join(SCHEMA_DIR, file), 'utf8'));
        sections.push(`// --- ${file} ---`);

        if (schema.$defs && typeof schema.$defs === 'object') {
            for (const [defName, defSchema] of Object.entries(schema.$defs)) {
                if (emittedNames.has(defName)) {
                    throw new Error(`Duplicate $defs type name "${defName}" in ${file}`);
                }
                emittedNames.add(defName);
                sections.push(emitNamedType(defName, defSchema));
                sections.push('');
            }
        }

        const rootTitle = schema.title;
        const hasRootBody = Boolean(
            schema.type || schema.oneOf || schema.anyOf || schema.enum || Object.prototype.hasOwnProperty.call(schema, 'const'),
        );
        if (rootTitle && hasRootBody && !emittedNames.has(rootTitle)) {
            emittedNames.add(rootTitle);
            sections.push(emitNamedType(rootTitle, schema));
            sections.push('');
        }
    }

    return sections.join('\n').trimEnd() + '\n';
}

const content = generate();

if (checkOnly) {
    const existing = existsSync(OUTPUT_PATH) ? readFileSync(OUTPUT_PATH, 'utf8') : null;
    if (existing !== content) {
        console.error('frontend/types/api.d.ts is out of date with quality/api_schemas/*.schema.json.');
        console.error('Run `npm run generate:api-types` and commit the updated file.');
        process.exit(1);
    }
    console.log('frontend/types/api.d.ts is up to date with quality/api_schemas/*.schema.json.');
} else {
    mkdirSync(dirname(OUTPUT_PATH), { recursive: true });
    writeFileSync(OUTPUT_PATH, content, 'utf8');
    console.log(`Generated ${OUTPUT_PATH}`);
}
