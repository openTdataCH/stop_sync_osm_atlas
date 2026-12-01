import globals from 'globals';
import tseslint from 'typescript-eslint';

const correctness = {
    'constructor-super': 'error',
    'for-direction': 'error',
    'getter-return': 'error',
    'no-async-promise-executor': 'error',
    'no-const-assign': 'error',
    'no-dupe-args': 'error',
    'no-dupe-else-if': 'error',
    'no-dupe-keys': 'error',
    'no-duplicate-case': 'error',
    'no-func-assign': 'error',
    'no-import-assign': 'error',
    'no-unreachable': 'error',
    'no-unsafe-finally': 'error',
    'no-unsafe-negation': 'error',
    // Messages use notify(), a toast that does not block the page.
    'no-alert': 'error',
    'valid-typeof': 'error',
};

export default [
    {
        ignores: [
            'static/js/**',
            'static/vendor/**',
            'node_modules/**',
            'quality/raw/**',
            'frontend/types/api.d.ts',
        ],
    },
    {
        files: ['frontend/src/**/*.ts', 'tests/js/**/*.ts'],
        languageOptions: {
            parser: tseslint.parser,
            parserOptions: {
                ecmaVersion: 'latest',
                sourceType: 'module',
            },
            globals: {
                ...globals.browser,
                L: 'readonly',
            },
        },
        plugins: {
            '@typescript-eslint': tseslint.plugin,
        },
        rules: {
            ...correctness,
            'no-undef': 'off',
            'no-unused-vars': 'off',
            '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', caughtErrors: 'none' }],
            '@typescript-eslint/no-explicit-any': 'error',
            '@typescript-eslint/consistent-type-imports': ['error', { prefer: 'type-imports' }],
            'no-eval': 'error',
            'no-implied-eval': 'error',
        },
    },
    {
        files: ['tests/js/**/*.ts'],
        languageOptions: {
            globals: {
                ...globals.browser,
                ...globals.node,
                ...globals.jest,
                L: 'readonly',
            },
        },
        rules: {
            // Tests occasionally cast partial Leaflet/DOM mocks; keep `any` banned even in tests.
            '@typescript-eslint/no-explicit-any': 'error',
        },
    },
    {
        files: ['tests/e2e/**/*.mjs', 'playwright.config.mjs'],
        languageOptions: {
            sourceType: 'module',
            globals: { ...globals.node, ...globals.browser },
        },
        rules: {
            ...correctness,
            'no-undef': 'error',
            'no-unused-vars': ['error', { vars: 'local', args: 'none', caughtErrors: 'none' }],
        },
    },
    {
        files: ['scripts/**/*.mjs', 'scripts/**/*.cjs', 'scripts/**/*.js', 'tests/js/**/*.cjs'],
        languageOptions: {
            globals: globals.node,
        },
        rules: {
            ...correctness,
            'no-undef': 'error',
            'no-unused-vars': ['error', { vars: 'local', args: 'none', caughtErrors: 'none' }],
        },
    },
];
