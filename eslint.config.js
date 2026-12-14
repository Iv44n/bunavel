// ESLint runs one rule that oxlint and bun fmt don't have: blank lines between statements, so
// it is easy to see where one statement ends and the next starts. Everything else is oxlint's.
import stylistic from '@stylistic/eslint-plugin';
import tsParser from '@typescript-eslint/parser';

const blocks = ['if', 'for', 'while', 'do', 'try', 'switch', 'block-like'];

export default [
  // Flat config doesn't read .gitignore: agent worktrees under .claude/ are skipped here.
  {
    ignores: [
      '**/dist/**',
      '**/node_modules/**',
      '.claude/**',
      'docs/.next/**',
      'docs/.source/**',
      'docs/out/**',
      '**/src/generated/**',
    ],
  },
  {
    files: ['**/*.ts', '**/*.tsx', '**/*.js', '**/*.mjs', '**/*.cjs'],
    languageOptions: { parser: tsParser, ecmaVersion: 'latest', sourceType: 'module' },
    linterOptions: { reportUnusedDisableDirectives: 'off' },
    plugins: { '@stylistic': stylistic },
    rules: {
      '@stylistic/padding-line-between-statements': [
        'error',
        // A blank line before every return that isn't first in its block.
        { blankLine: 'always', prev: '*', next: 'return' },
        // After a run of declarations; consecutive declarations stay together.
        { blankLine: 'always', prev: ['const', 'let', 'var'], next: '*' },
        { blankLine: 'any', prev: ['const', 'let', 'var'], next: ['const', 'let', 'var'] },
        // Around if, loops, try, switch and other block statements.
        { blankLine: 'always', prev: '*', next: blocks },
        { blankLine: 'always', prev: blocks, next: '*' },
      ],
    },
  },
  { files: ['**/*.cjs'], languageOptions: { sourceType: 'commonjs' } },
];
