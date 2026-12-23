const MonacoWebpackPlugin = require('monaco-editor-webpack-plugin')
const webpack = require('webpack')
const path = require('path')

module.exports = {
  productionSourceMap: false,
  devServer: {
    hot: true,
    host: '0.0.0.0',
    disableHostCheck: true,
  },
  chainWebpack: (config) => {
    // Some dependencies use the .cjs extension, which Vue CLI's JavaScript rule
    // does not match by default.
    config.module.rule('js').test(/\.([cm]?js|jsx)$/)

    // Add a rule to handle .mjs files (JavaScript modules).
    // This ensures that .mjs files in node_modules are processed correctly.
    config.module
      .rule('mjs')
      .test(/\.mjs$/)
      .type('javascript/auto')
      .include.add(/node_modules/)
      .end()

    // Add a rule to handle .txt files as raw text
    config.module
      .rule('txt')
      .test(/\.txt$/)
      .use('raw-loader')
      .loader('raw-loader')
      .end()

    // The repository's published MQTTX CLI skill is Markdown; only handle skills/**/*.md as raw text
    config.module
      .rule('skill-markdown')
      .test(/\.md$/)
      .include.add(path.resolve(__dirname, 'skills'))
      .end()
      .use('raw-loader')
      .loader('raw-loader')
      .end()

    // Use Electron mock in test environment
    if (process.env.NODE_ENV === 'test') {
      config.resolve.alias.set(
        path.resolve(__dirname, 'src/store') + '$',
        path.resolve(__dirname, 'tests/unit/mocks/store.js'),
      )
      config.resolve.alias.set('electron', path.resolve(__dirname, 'tests/unit/mocks/electron.js'))
      config.resolve.alias.set('@electron/remote', path.resolve(__dirname, 'tests/unit/mocks/electron.js'))
      config.resolve.alias.set('electron-store', path.resolve(__dirname, 'tests/unit/mocks/electron-store.js'))
      // Use CommonJS so json-bigint receives the BigNumber constructor in tests.
      config.resolve.alias.set('bignumber.js$', path.resolve(__dirname, 'node_modules/bignumber.js/bignumber.js'))
      // Keep the native SQLite driver out of the webpack test bundle.
      config.externals({
        sqlite3: 'commonjs sqlite3',
        vm2: 'commonjs vm2',
        typescript: 'commonjs typescript',
        '@napi-rs/keyring': 'commonjs @napi-rs/keyring',
      })
    }
  },
  configureWebpack: {
    plugins: [
      // moment pulls every locale (~200KB+) although no code loads one.
      new webpack.IgnorePlugin(/^\.\/locale$/, /moment$/),
      new MonacoWebpackPlugin({
        output: 'static/',
        languages: ['json', 'javascript'],
        features: [
          '!accessibilityHelp',
          '!bracketMatching',
          'caretOperations',
          'clipboard',
          'codeAction',
          'codelens',
          'colorDetector',
          '!comment',
          'contextmenu',
          'coreCommands',
          'cursorUndo',
          '!dnd',
          '!find',
          '!folding',
          '!fontZoom',
          '!format',
          '!gotoError',
          '!gotoLine',
          '!gotoSymbol',
          '!hover',
          '!iPadShowKeyboard',
          '!inPlaceReplace',
          'inspectTokens',
          'linesOperations',
          '!links',
          '!multicursor',
          '!parameterHints',
          'quickCommand',
          'quickOutline',
          '!referenceSearch',
          '!rename',
          'smartSelect',
          'snippets',
          'suggest',
          '!toggleHighContrast',
          'toggleTabFocusMode',
          'transpose',
          'wordHighlighter',
          'wordOperations',
          'wordPartOperations',
        ],
      }),
    ],
  },
}
