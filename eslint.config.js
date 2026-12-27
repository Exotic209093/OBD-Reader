// Lint: catches misspelt names, leftovers and accidental globals. No style rules.
const fs = require('node:fs');
const path = require('node:path');
const js = require('@eslint/js');
const globals = require('globals');

// The page's scripts share one global scope, so a name declared at the top of
// one file is known in the others.
const RENDERER = path.join(__dirname, 'renderer');
const shared = {};
for (const file of fs.readdirSync(RENDERER).filter((f) => f.endsWith('.js'))) {
  const source = fs.readFileSync(path.join(RENDERER, file), 'utf8');
  for (const [, kind, name] of source.matchAll(/^(const|let|class|function|async function) ([\w$]+)/gm)) shared[name] = kind === 'let' ? 'writable' : 'readonly';
}

const rules = {
  ...js.configs.recommended.rules,
  'no-unused-vars': ['error', { args: 'after-used', argsIgnorePattern: '^_', caughtErrors: 'none', ignoreRestSiblings: true }],
  'no-empty': ['error', { allowEmptyCatch: true }],
};

module.exports = [
  { ignores: ['dist/', 'out/', 'node_modules/'] },
  {
    files: ['**/*.js'],
    ignores: ['renderer/**'],
    languageOptions: { sourceType: 'commonjs', globals: globals.node },
    rules,
  },
  {
    files: ['renderer/**/*.js'],
    languageOptions: { sourceType: 'script', globals: { ...globals.browser, ...shared } },
    rules: {
      ...rules,
      'no-redeclare': ['error', { builtinGlobals: false }],
      // Top-level names may be used by another file; test/page.test.js looks for unused ones.
      'no-unused-vars': ['error', { ...rules['no-unused-vars'][1], vars: 'local' }],
    },
  },
];
