import js from '@eslint/js'
import tseslint from 'typescript-eslint'
import prettier from 'eslint-config-prettier'

export default tseslint.config(
  {
    ignores: [
      '.claude/**',
      '**/dist/**',
      '**/node_modules/**',
      '**/generated/**',
      '**/.turbo/**',
      '**/.wrangler/**',
      '**/target/**',
      '**/pkg/**',
      'app/**',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  prettier,
)
