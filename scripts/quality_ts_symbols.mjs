#!/usr/bin/env node
/**
 * Whole-program TypeScript/JavaScript symbol and call-graph extractor for the Code Map.
 *
 * Uses the TypeScript Compiler API (`ts.createProgram` + `ts.TypeChecker`) instead of
 * file-by-file syntax parsing:
 *   - Resolves static ES module imports (`import ... from './...'`)
 *   - Resolves calls through `this.method()`, object methods, imported functions, and
 *     inferred return types (e.g. `mapCore.invalidateSize()`)
 *   - Skips ambient `.d.ts` declarations (`lib.dom.d.ts`, Leaflet, Cytoscape, Mermaid)
 *   - Tracks true semantic references to detect unused functions/methods per symbol
 *   - Extracts HTTP requests (`fetch`, `fetchJson`, `fetchApi`, `postApi`) and `/...` URL strings
 *
 * Reads a JSON array of absolute file paths on stdin and writes one JSON object keyed by path.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import ts from 'typescript';

const PLACEHOLDER = '{}';
const REQUEST_FUNCTIONS = new Set(['fetch', 'fetchJson', 'fetchApi', 'postApi']);
const WRAPPER_FUNCTIONS = new Set(['fetchJson', 'fetchApi', 'postApi']);
const GLOBAL_OBJECTS = new Set(['window', 'globalThis', 'self', 'global']);

function commonDir(paths) {
    if (!paths.length) return process.cwd();
    const parts = paths.map((p) => resolve(p).split('/'));
    const shared = [];
    for (let i = 0; i < parts[0].length; i++) {
        const segment = parts[0][i];
        if (parts.every((p) => p[i] === segment)) shared.push(segment);
        else break;
    }
    return shared.join('/') || '/';
}

function findTsConfig(paths) {
    let dir = commonDir(paths);
    while (dir && dir !== dirname(dir)) {
        const appConfig = join(dir, 'tsconfig.app.json');
        if (existsSync(appConfig)) return appConfig;
        const baseConfig = join(dir, 'tsconfig.json');
        if (existsSync(baseConfig)) return baseConfig;
        dir = dirname(dir);
    }
    return null;
}

function createProgramForPaths(paths) {
    const resolved = paths.map((p) => resolve(p));
    const configPath = findTsConfig(resolved);
    if (configPath) {
        const { config, error } = ts.readConfigFile(configPath, ts.sys.readFile);
        if (!error && config) {
            const parsed = ts.parseJsonConfigFileContent(config, ts.sys, dirname(configPath));
            const rootNames = Array.from(new Set([...parsed.fileNames, ...resolved]));
            const options = {
                ...parsed.options,
                allowJs: true,
                noEmit: true,
                skipLibCheck: true,
            };
            return ts.createProgram(rootNames, options);
        }
    }
    return ts.createProgram(resolved, {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.ESNext,
        moduleResolution: ts.ModuleResolutionKind.Bundler,
        allowJs: true,
        noEmit: true,
        skipLibCheck: true,
    });
}

function isStringPart(node) {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateExpression(node)) {
        return true;
    }
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
        return isStringPart(node.left) || isStringPart(node.right);
    }
    return false;
}

function stringShape(node) {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
        return node.text;
    }
    if (ts.isTemplateExpression(node)) {
        let result = node.head.text;
        for (const span of node.templateSpans) {
            result += PLACEHOLDER + span.literal.text;
        }
        return result;
    }
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
        return stringShape(node.left) + stringShape(node.right);
    }
    return PLACEHOLDER;
}

function requestUrlArg(call) {
    const expr = call.expression;
    if (ts.isIdentifier(expr) && REQUEST_FUNCTIONS.has(expr.text)) {
        return call.arguments[0] || null;
    }
    if (ts.isPropertyAccessExpression(expr)) {
        const prop = expr.name.text;
        if (
            prop === 'fetch' &&
            ts.isIdentifier(expr.expression) &&
            GLOBAL_OBJECTS.has(expr.expression.text)
        ) {
            return call.arguments[0] || null;
        }
        if (WRAPPER_FUNCTIONS.has(prop)) {
            return call.arguments[0] || null;
        }
    }
    return null;
}

function enclosingFunctionName(node) {
    if ((ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node)) && node.name) {
        return node.name.getText();
    }
    if ((ts.isArrowFunction(node) || ts.isFunctionExpression(node)) && node.parent) {
        if (ts.isVariableDeclaration(node.parent) && ts.isIdentifier(node.parent.name)) {
            return node.parent.name.text;
        }
        if (ts.isPropertyAssignment(node.parent) && ts.isIdentifier(node.parent.name)) {
            return node.parent.name.text;
        }
    }
    return null;
}

function isInsideRequestWrapper(call, urlArg) {
    for (let current = call.parent; current; current = current.parent) {
        if (!ts.isFunctionLike(current)) continue;
        const name = enclosingFunctionName(current);
        if (name && WRAPPER_FUNCTIONS.has(name)) return true;
        if (
            ts.isIdentifier(urlArg) &&
            current.parameters.some((p) => ts.isIdentifier(p.name) && p.name.text === urlArg.text)
        ) {
            return true;
        }
    }
    return false;
}

function isExported(node) {
    const modifiers = ts.canHaveModifiers(node) ? ts.getModifiers(node) : undefined;
    return Boolean(modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword));
}

function isCallableInitializer(init) {
    return Boolean(
        init &&
            (ts.isArrowFunction(init) || ts.isFunctionExpression(init) || ts.isClassExpression(init)),
    );
}

function lineNumber(sourceFile, pos) {
    return sourceFile.getLineAndCharacterOfPosition(pos).line + 1;
}

function isDeclarationNameNode(node) {
    const parent = node.parent;
    if (!parent) return false;
    if (
        (ts.isFunctionDeclaration(parent) ||
            ts.isClassDeclaration(parent) ||
            ts.isMethodDeclaration(parent) ||
            ts.isVariableDeclaration(parent) ||
            ts.isParameter(parent) ||
            ts.isPropertyDeclaration(parent) ||
            ts.isPropertySignature(parent) ||
            ts.isMethodSignature(parent) ||
            ts.isInterfaceDeclaration(parent) ||
            ts.isTypeAliasDeclaration(parent) ||
            ts.isEnumDeclaration(parent) ||
            ts.isEnumMember(parent) ||
            ts.isGetAccessorDeclaration(parent) ||
            ts.isSetAccessorDeclaration(parent) ||
            ts.isImportSpecifier(parent) ||
            ts.isImportClause(parent) ||
            ts.isNamespaceImport(parent) ||
            ts.isExportSpecifier(parent) ||
            ts.isPropertyAssignment(parent)) &&
        parent.name === node
    ) {
        return true;
    }
    return false;
}

function isInTypePosition(node) {
    for (let cur = node; cur; cur = cur.parent) {
        if (
            ts.isTypeNode(cur) ||
            ts.isInterfaceDeclaration(cur) ||
            ts.isTypeAliasDeclaration(cur) ||
            ts.isTypeParameterDeclaration(cur)
        ) {
            return true;
        }
        if (ts.isImportDeclaration(cur) && cur.importClause?.isTypeOnly) {
            return true;
        }
    }
    return false;
}

const inputPaths = JSON.parse(readFileSync(0, 'utf8'));
const resolvedToInput = new Map();
for (const rawPath of inputPaths) {
    resolvedToInput.set(resolve(rawPath), rawPath);
}

const program = createProgramForPaths(inputPaths);
const checker = program.getTypeChecker();

// Verify syntax errors fail the run visibly (matching previous espree contract).
for (const resolvedPath of resolvedToInput.keys()) {
    const sf = program.getSourceFile(resolvedPath);
    if (!sf) {
        process.stderr.write(`${resolvedPath}: TypeScript could not load file\n`);
        process.exit(1);
    }
    const syntaxErrors = program.getSyntacticDiagnostics(sf);
    if (syntaxErrors.length > 0) {
        const msg = ts.flattenDiagnosticMessageText(syntaxErrors[0].messageText, '\n');
        process.stderr.write(`${resolvedPath}: ${msg}\n`);
        process.exit(1);
    }
}

// Pass 1: Collect all symbols per file and build declaration -> { file, index } map.
const fileState = new Map();
const declToSymbol = new Map();
const ifaceMemberToImpls = new Map();

function registerIfaceImpl(ifaceType, propName, target, visitedTypes = new Set()) {
    if (!ifaceType || visitedTypes.has(ifaceType)) return;
    visitedTypes.add(ifaceType);
    if (ifaceType.isUnionOrIntersection()) {
        for (const member of ifaceType.types) {
            registerIfaceImpl(member, propName, target, visitedTypes);
        }
        return;
    }
    if (ifaceType.symbol?.name === 'ThisType') {
        const typeArgs = checker.getTypeArguments(ifaceType);
        if (typeArgs?.[0]) {
            registerIfaceImpl(typeArgs[0], propName, target, visitedTypes);
        }
        return;
    }
    const propSym = ifaceType.getProperty(propName);
    if (propSym) {
        const decls = [propSym.valueDeclaration, ...(propSym.declarations || [])].filter(Boolean);
        if (decls.some((d) => d.getSourceFile().isDeclarationFile)) {
            // Overrides an ambient library/framework lifecycle hook (e.g. Leaflet Popup.onAdd / onRemove).
            const targetState = fileState.get(target.file);
            if (targetState) targetState.symbols[target.index].used = true;
        }
        for (const decl of decls) {
            let list = ifaceMemberToImpls.get(decl);
            if (!list) {
                list = [];
                ifaceMemberToImpls.set(decl, list);
            }
            if (!list.some((item) => item.file === target.file && item.index === target.index)) {
                list.push(target);
            }
        }
    }
    const baseTypes = ifaceType.getBaseTypes?.();
    if (baseTypes) {
        for (const base of baseTypes) {
            registerIfaceImpl(base, propName, target, visitedTypes);
        }
    }
}

function enclosingFunctionReturnType(node) {
    for (let cur = node.parent; cur; cur = cur.parent) {
        if (ts.isFunctionLike(cur)) {
            const sig = checker.getSignatureFromDeclaration(cur);
            return sig ? checker.getReturnTypeOfSignature(sig) : null;
        }
    }
    return null;
}

function collectCandidateTypesForObjectLiteral(obj) {
    const types = [];
    const contextual = checker.getContextualType(obj);
    if (contextual) types.push(contextual);
    const parent = obj.parent;
    if (parent) {
        if (ts.isVariableDeclaration(parent) && parent.initializer === obj) {
            types.push(checker.getTypeAtLocation(parent.name));
        } else if (
            ts.isBinaryExpression(parent) &&
            parent.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
            parent.right === obj
        ) {
            types.push(checker.getTypeAtLocation(parent.left));
        } else if (ts.isReturnStatement(parent) && parent.expression === obj) {
            const ret = enclosingFunctionReturnType(parent);
            if (ret) types.push(ret);
        } else if ((ts.isAsExpression(parent) || ts.isSatisfiesExpression(parent)) && parent.expression === obj) {
            types.push(checker.getTypeAtLocation(parent));
        }
    }
    for (const prop of obj.properties) {
        const fnNode = ts.isMethodDeclaration(prop)
            ? prop
            : ts.isPropertyAssignment(prop) && ts.isFunctionExpression(prop.initializer)
              ? prop.initializer
              : null;
        if (fnNode && fnNode.parameters.length > 0) {
            const firstParam = fnNode.parameters[0];
            if (ts.isIdentifier(firstParam.name) && firstParam.name.text === 'this') {
                types.push(checker.getTypeAtLocation(firstParam));
            }
        }
    }
    return types;
}

for (const [resolvedPath, inputPath] of resolvedToInput.entries()) {
    const sf = program.getSourceFile(resolvedPath);
    const symbols = [];
    const ranges = [];

    const addSymbol = (name, node, callable, nameNode, exported = false) => {
        const index = symbols.push({
            name,
            line: lineNumber(sf, node.getStart(sf)),
            callable,
            exported,
            used: false,
        }) - 1;
        ranges.push([node.getStart(sf), node.getEnd()]);
        declToSymbol.set(node, { file: inputPath, index });
        if (nameNode) declToSymbol.set(nameNode, { file: inputPath, index });
        return index;
    };

    const collect = (node) => {
        const topLevel = node.parent === sf;
        if ((ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node)) && node.name) {
            addSymbol(node.name.text, node, true, node.name, isExported(node));
        } else if (
            (ts.isMethodDeclaration(node) || ts.isGetAccessorDeclaration(node) || ts.isSetAccessorDeclaration(node)) &&
            node.name &&
            ts.isIdentifier(node.name)
        ) {
            const ownerClass = ts.isClassLike(node.parent) && node.parent.name ? node.parent.name.text : null;
            const symName = ownerClass ? `${ownerClass}.${node.name.text}` : node.name.text;
            addSymbol(symName, node, true, node.name, false);
        } else if (ts.isVariableStatement(node)) {
            const exported = isExported(node);
            const stmtTopLevel = node.parent === sf;
            for (const decl of node.declarationList.declarations) {
                if (!ts.isIdentifier(decl.name)) continue;
                const callable = isCallableInitializer(decl.initializer);
                if (callable) {
                    const idx = addSymbol(decl.name.text, decl, true, decl.name, exported);
                    if (decl.initializer) {
                        declToSymbol.set(decl.initializer, { file: inputPath, index: idx });
                    }
                } else if (stmtTopLevel && exported) {
                    addSymbol(decl.name.text, decl, false, decl.name, true);
                }
            }
        } else if (
            ts.isPropertyAssignment(node) &&
            ts.isIdentifier(node.name) &&
            isCallableInitializer(node.initializer)
        ) {
            const idx = addSymbol(node.name.text, node, true, node.name, false);
            declToSymbol.set(node.initializer, { file: inputPath, index: idx });
        } else if (topLevel && ts.isExpressionStatement(node)) {
            // Keep visiting children normally.
        }
        ts.forEachChild(node, collect);
    };

    collect(sf);

    fileState.set(inputPath, {
        sf,
        resolvedPath,
        symbols,
        ranges,
        imports: [],
        links: [],
        requests: [],
        strings: [],
        mentions: Object.create(null),
    });
}

function enclosingSymbolIndex(ranges, node, sf) {
    const start = node.getStart(sf);
    const end = node.getEnd();
    let found = null;
    for (let i = 0; i < ranges.length; i++) {
        const [rStart, rEnd] = ranges[i];
        if (rStart <= start && end <= rEnd) {
            if (found === null || ranges[found][0] <= rStart) {
                found = i;
            }
        }
    }
    return found;
}

function resolveDeclarationToSymbol(decl) {
    if (!decl) return null;
    const direct = declToSymbol.get(decl);
    if (direct) return direct;
    if (decl.parent) {
        const parentMatch = declToSymbol.get(decl.parent);
        if (parentMatch) return parentMatch;
    }
    return null;
}

function resolveTsSymbolTargets(sym) {
    if (!sym) return [];
    let resolved = sym;
    if (resolved.flags & ts.SymbolFlags.Alias) {
        try {
            resolved = checker.getAliasedSymbol(resolved);
        } catch {
            return [];
        }
    }
    const candidates = [
        resolved.valueDeclaration,
        ...(resolved.declarations || []),
    ].filter(Boolean);

    const direct = [];
    const viaInterface = [];
    for (const decl of candidates) {
        if (!decl.getSourceFile().isDeclarationFile) {
            const mapped = resolveDeclarationToSymbol(decl);
            if (mapped && !direct.some((item) => item.file === mapped.file && item.index === mapped.index)) {
                direct.push(mapped);
            }
        }
        const impls = ifaceMemberToImpls.get(decl);
        if (impls) {
            for (const impl of impls) {
                if (!viaInterface.some((item) => item.file === impl.file && item.index === impl.index)) {
                    viaInterface.push(impl);
                }
            }
        }
    }
    return direct.length > 0 ? direct : viaInterface;
}

function resolveCallTargets(call) {
    const signature = checker.getResolvedSignature(call);
    const sigDecl = signature?.getDeclaration();
    if (sigDecl && !sigDecl.getSourceFile().isDeclarationFile) {
        const mapped = resolveDeclarationToSymbol(sigDecl);
        if (mapped) return [mapped];
        const impls = ifaceMemberToImpls.get(sigDecl);
        if (impls && impls.length > 0) return impls;
    }
    const sym = checker.getSymbolAtLocation(call.expression);
    return resolveTsSymbolTargets(sym);
}

// Pass 1b: Link object-literal and class implementations to their contextual/interface member symbols.
for (const [, state] of fileState.entries()) {
    const linkInterfaces = (node) => {
        if (ts.isObjectLiteralExpression(node)) {
            const candidateTypes = collectCandidateTypesForObjectLiteral(node);
            if (candidateTypes.length > 0) {
                for (const prop of node.properties) {
                    if (!prop.name || !ts.isIdentifier(prop.name)) continue;
                    const target = declToSymbol.get(prop);
                    if (!target) continue;
                    for (const t of candidateTypes) {
                        registerIfaceImpl(t, prop.name.text, target);
                    }
                }
            }
        } else if ((ts.isClassDeclaration(node) || ts.isClassExpression(node)) && node.heritageClauses) {
            const baseTypes = [];
            for (const clause of node.heritageClauses) {
                for (const expr of clause.types) {
                    baseTypes.push(checker.getTypeAtLocation(expr));
                }
            }
            for (const member of node.members) {
                if (!member.name || !ts.isIdentifier(member.name)) continue;
                const target = declToSymbol.get(member);
                if (!target) continue;
                for (const t of baseTypes) {
                    registerIfaceImpl(t, member.name.text, target);
                }
            }
        }
        ts.forEachChild(node, linkInterfaces);
    };
    linkInterfaces(state.sf);
}

// Pass 2: Extract imports, TypeChecker-resolved calls & references, requests, strings, and semantic usage.
for (const [inputPath, state] of fileState.entries()) {
    const { sf, ranges, imports, links, requests, strings, mentions } = state;
    const mention = (name) => {
        mentions[name] = (mentions[name] || 0) + 1;
    };
    const seenLinks = new Set();

    const recordLink = (sourceIdx, target, kind, line) => {
        if (!target) return;
        const targetState = fileState.get(target.file);
        if (!targetState) return;
        if (target.file === inputPath && sourceIdx === target.index) return;
        targetState.symbols[target.index].used = true;
        const dedupKey = `${sourceIdx ?? 'file'}>${target.file}#${target.index}:${kind}:${line}`;
        if (seenLinks.has(dedupKey)) return;
        seenLinks.add(dedupKey);
        links.push({
            source: sourceIdx,
            targetFile: target.file,
            target: target.index,
            kind,
            line,
        });
    };

    const visit = (node) => {
        if (ts.isIdentifier(node)) {
            mention(node.text);
        } else if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
            (node.text.match(/[A-Za-z_$][\w$]*/g) || []).forEach(mention);
        } else if (ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) {
            (node.text.match(/[A-Za-z_$][\w$]*/g) || []).forEach(mention);
        }

        // Static ES imports & re-exports
        if (
            (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
            node.moduleSpecifier &&
            ts.isStringLiteral(node.moduleSpecifier)
        ) {
            const isTypeOnly =
                (ts.isImportDeclaration(node) && Boolean(node.importClause?.isTypeOnly)) ||
                (ts.isExportDeclaration(node) && node.isTypeOnly);
            if (!isTypeOnly) {
                const modSym = checker.getSymbolAtLocation(node.moduleSpecifier);
                const decl = modSym?.valueDeclaration ?? modSym?.declarations?.[0];
                const targetPath = decl ? resolvedToInput.get(resolve(decl.getSourceFile().fileName)) : null;
                if (targetPath && targetPath !== inputPath) {
                    imports.push({
                        target: targetPath,
                        line: lineNumber(sf, node.getStart(sf)),
                    });
                }
            }
        }

        // Re-exporting a symbol (`export { foo } from './bar'` or `export { foo }`) marks it used when imported elsewhere,
        // and `export const X = { fn }` visits `fn` as a value reference below.
        if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
            const targets = resolveCallTargets(node);
            if (targets.length > 0) {
                const sourceIdx = enclosingSymbolIndex(ranges, node, sf);
                const callLine = lineNumber(sf, node.getStart(sf));
                for (const target of targets) {
                    recordLink(sourceIdx, target, 'calls', callLine);
                }
            }
            if (ts.isCallExpression(node)) {
                const urlArg = requestUrlArg(node);
                if (urlArg) {
                    const value = isStringPart(urlArg) ? stringShape(urlArg) : PLACEHOLDER;
                    if (!(value.startsWith(PLACEHOLDER) && isInsideRequestWrapper(node, urlArg))) {
                        requests.push({
                            line: lineNumber(sf, node.getStart(sf)),
                            url: value.startsWith(PLACEHOLDER) ? null : value,
                            expression: urlArg.getText(sf).replace(/\s+/g, ' ').slice(0, 120),
                        });
                    }
                }
            }
        } else if (
            (ts.isIdentifier(node) || ts.isPropertyAccessExpression(node)) &&
            !isInTypePosition(node) &&
            !isDeclarationNameNode(node)
        ) {
            // Skip the callee expression itself (already recorded as `calls`) and the left side of a property access
            // when it's just the receiver object, unless it is an imported symbol/object itself.
            const parent = node.parent;
            const isCallee =
                parent &&
                (ts.isCallExpression(parent) || ts.isNewExpression(parent)) &&
                parent.expression === node;
            const isPropertyName =
                ts.isIdentifier(node) && parent && ts.isPropertyAccessExpression(parent) && parent.name === node;

            if (!isCallee && !isPropertyName) {
                const sym =
                    parent && ts.isShorthandPropertyAssignment(parent) && parent.name === node
                        ? checker.getShorthandAssignmentValueSymbol(parent)
                        : checker.getSymbolAtLocation(node);
                const targets = resolveTsSymbolTargets(sym);
                if (targets.length > 0) {
                    const sourceIdx = enclosingSymbolIndex(ranges, node, sf);
                    const refLine = lineNumber(sf, node.getStart(sf));
                    for (const target of targets) {
                        recordLink(sourceIdx, target, 'uses', refLine);
                    }
                }
            }
        }

        // Record URL-like string expressions starting with `/` (once at top of concatenation).
        if (
            isStringPart(node) &&
            !isInTypePosition(node) &&
            !(
                node.parent &&
                ts.isBinaryExpression(node.parent) &&
                node.parent.operatorToken.kind === ts.SyntaxKind.PlusToken
            ) &&
            !(
                node.parent &&
                (ts.isImportDeclaration(node.parent) || ts.isExportDeclaration(node.parent)) &&
                node.parent.moduleSpecifier === node
            )
        ) {
            const value = stringShape(node);
            if (value.startsWith('/') && !value.startsWith('//') && value.length > 1) {
                strings.push({ value, line: lineNumber(sf, node.getStart(sf)) });
            }
        }

        ts.forEachChild(node, visit);
    };

    visit(sf);
}

const output = {};
for (const [inputPath, state] of fileState.entries()) {
    output[inputPath] = {
        symbols: state.symbols,
        imports: state.imports,
        links: state.links,
        requests: state.requests,
        strings: state.strings,
        mentions: state.mentions,
    };
}

process.stdout.write(JSON.stringify(output));
