// ESLint over every script in the repository: eslint:recommended, and React's rules of hooks for the UI Kit pages.
import js from '@eslint/js';
import reactHooks from 'eslint-plugin-react-hooks';
import globals from 'globals';

// `const { dropped, ...rest } = x` is how a copy leaves a key out
const UNUSED = { ignoreRestSiblings: true };

export default [
  { ignores: ['reports/', '.stryker-tmp/', 'demo/dist/'] },
  js.configs.recommended,
  { languageOptions: { globals: globals.node }, rules: { 'no-unused-vars': ['error', UNUSED] } },
  {
    files: ['src/frontend/**/*.{js,jsx}'],
    ...reactHooks.configs.flat.recommended,
    languageOptions: { globals: globals.browser, parserOptions: { ecmaFeatures: { jsx: true } } },
    rules: {
      ...reactHooks.configs.flat.recommended.rules,
      // React stays in scope for the JSX: Forge bundles the pages itself, and may compile JSX to React.createElement
      'no-unused-vars': ['error', { ...UNUSED, varsIgnorePattern: '^React$' }],
    },
  },
];
