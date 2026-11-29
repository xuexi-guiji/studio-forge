/**
 * ESLint flat config — 只做「会真出 bug」的规则，不做排版洁癖。
 * 排版交给 Prettier；语义问题（未定义变量、未使用变量、误用 ==、重复键）交给 ESLint。
 */
export default [
  {
    ignores: ['node_modules/**', '*.tgz', 'lib/slots.json']
  },
  {
    files: ['**/*.js', '**/*.mjs'],
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: 'module',
      globals: {
        process: 'readonly',
        console: 'readonly',
        Buffer: 'readonly',
        setTimeout: 'readonly',
        clearTimeout: 'readonly',
        setInterval: 'readonly',
        clearInterval: 'readonly',
        URL: 'readonly',
        URLSearchParams: 'readonly',
        AbortController: 'readonly',
        fetch: 'readonly',
        TextEncoder: 'readonly',
        TextDecoder: 'readonly',
        structuredClone: 'readonly',
        __dirname: 'readonly',
        __filename: 'readonly'
      }
    },
    rules: {
      'no-undef': 'error',
      'no-unused-vars': ['error', { args: 'none', ignoreRestSiblings: true }],
      'no-dupe-keys': 'error',
      'no-dupe-args': 'error',
      'no-unreachable': 'error',
      'no-constant-condition': ['error', { checkLoops: false }],
      'no-empty': ['error', { allowEmptyCatch: true }],
      eqeqeq: ['error', 'smart'],
      'prefer-const': 'error',
      'no-var': 'error',
      'no-throw-literal': 'error',
      'no-self-assign': 'error',
      'no-async-promise-executor': 'error',
      'require-atomic-updates': 'off'
    }
  },
  {
    // 面板与浏览器探针：这些文件在 Web 宿主里执行，不是 Node 环境
    files: ['lib/client.js', 'tools/*probe*.mjs'],
    languageOptions: {
      globals: {
        document: 'readonly',
        window: 'readonly',
        navigator: 'readonly',
        location: 'readonly',
        getComputedStyle: 'readonly',
        CSS: 'readonly',
        requestAnimationFrame: 'readonly',
        MutationObserver: 'readonly',
        localStorage: 'readonly'
      }
    }
  }
]
