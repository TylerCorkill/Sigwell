import reactHooks from 'eslint-plugin-react-hooks'
import globals from 'globals'
import rootConfig from '../../eslint.config.js'

export default [
  ...rootConfig,
  { ignores: ['playwright-report/**', 'test-results/**'] },
  {
    files: ['**/*.{ts,tsx}'],
    languageOptions: { globals: globals.browser },
  },
  {
    files: ['**/*.tsx'],
    ...reactHooks.configs.flat.recommended,
  },
]
