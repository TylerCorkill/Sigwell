import js from '@eslint/js'
import tseslint from 'typescript-eslint'
import prettier from 'eslint-config-prettier'
import globals from 'globals'

export default tseslint.config(
  {
    ignores: [
      '.claude/**',
      '**/dist/**',
      '**/dist-deploy/**',
      '**/node_modules/**',
      '**/generated/**',
      '**/.turbo/**',
      '**/.wrangler/**',
      '**/target/**',
      '**/pkg/**',
      '**/pkg-debug/**',
      'app/**',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  { files: ['**/*.{js,mjs,ts}'], languageOptions: { globals: globals.node } },
  prettier,
)
