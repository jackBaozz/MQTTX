const prepareKeyring = require('./scripts/prepare-keyring')

// msgpackr-extract is an optional native addon for msgpackr (falls back to pure JS).
// Setting MSGPACKR_EXTRACT tells node-gyp-build-optional-packages' build-test.js to exit 0
// during cross-arch rebuilds instead of invoking node-gyp on Python 3.12 (no distutils).
if (!process.env.MSGPACKR_EXTRACT) {
  process.env.MSGPACKR_EXTRACT = '1'
}

const isLinuxHost = process.platform === 'linux'
const appFiles = ['dist/**/*', 'package.json']

/** @type {import('electron-builder').Configuration} */
module.exports = {
  beforePack: prepareKeyring,
  productName: 'MQTTX',
  directories: {
    output: 'dist_electron',
  },
  publish: [
    {
      provider: 'generic',
      url: 'https://www.emqx.com/en/downloads/MQTTX',
    },
  ],
  nsis: {
    oneClick: false,
    allowElevation: true,
    allowToChangeInstallationDirectory: true,
    createDesktopShortcut: true,
    createStartMenuShortcut: true,
    artifactName: 'MQTTX-Setup-${version}-${arch}.${ext}',
  },
  win: {
    files: [
      ...appFiles,
      '!node_modules/@napi-rs/keyring-!(win32-${arch}-msvc)/**/*',
      '!node_modules/@msgpackr-extract/msgpackr-extract-!(win32-${arch})/**/*',
      '!node_modules/sqlite3/lib/binding/!(napi-v*-win32-*-${arch})/**/*',
    ],
    artifactName: 'MQTTX-${version}-${arch}-win.${ext}',
    icon: './public/icons/app.ico',
    target: [
      {
        target: 'nsis',
        arch: [
          'x64',
          'ia32',
          // FIXME: sqlite3 does not provide prebuilt binaries for Windows ARM64, needs to be compiled manually
          // Issue: https://github.com/TryGhost/node-sqlite3/issues/1799
          // 'arm64'
        ],
      },
      {
        target: 'zip',
        arch: ['x64', 'ia32'],
      },
    ],
  },
  mac: {
    files: [
      ...appFiles,
      '!node_modules/@napi-rs/keyring-!(darwin-${arch})/**/*',
      '!node_modules/@msgpackr-extract/msgpackr-extract-!(darwin-${arch})/**/*',
      '!node_modules/sqlite3/lib/binding/!(napi-v*-darwin-*-${arch})/**/*',
    ],
    artifactName: 'MQTTX-${version}-${arch}-mac.${ext}',
    icon: './public/icons/mac/Icon.icns',
    target: [
      {
        target: 'dmg',
        arch: ['x64', 'arm64'],
      },
      // FIXME: pkg target is not working, it will cause the app to crash when built.
      // Issue: https://github.com/electron-userland/electron-builder/issues/6015
      // {
      //   target: 'pkg',
      //   arch: ['x64', 'arm64'],
      // },
      {
        target: 'zip',
        arch: ['x64', 'arm64'],
      },
    ],
  },
  linux: {
    files: [
      ...appFiles,
      '!node_modules/@napi-rs/keyring-!(linux-${arch}-gnu)/**/*',
      '!node_modules/@msgpackr-extract/msgpackr-extract-!(linux-${arch})/**/*',
      '!node_modules/sqlite3/lib/binding/!(napi-v*-linux-*-${arch})/**/*',
    ],
    // The directory lets electron-builder infer the icon size from its filename.
    icon: './public/icons',
    target: [
      { target: 'AppImage', arch: ['x64', 'arm64'] },
      { target: 'deb', arch: ['x64', 'arm64'] },
      ...(isLinuxHost
        ? [
            { target: 'rpm', arch: ['x64', 'arm64'] },
            { target: 'snap', arch: ['x64'] },
          ]
        : []),
    ],
  },
}
