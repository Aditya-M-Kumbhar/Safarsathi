import typescript from 'typescript-eslint';

export default [
  { ignores: ['**/dist/**', '**/node_modules/**', '.safar-data/**', 'test-results/**', 'playwright-report/**'] },
  ...typescript.configs.recommended,
  {
    files: ['**/*.ts', '**/*.tsx'],
    rules: { '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }] }
  }
];
