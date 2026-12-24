// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Christopher Price
// electron-builder configuration for Model Mover's desktop app.
//
// Signing and notarization come only from the environment of the machine or CI job that builds a
// release; nothing secret is in this repository:
//   macOS     CSC_LINK + CSC_KEY_PASSWORD (a Developer ID Application certificate, .p12), or a
//             Developer ID identity in the build machine's keychain. Notarization runs when one of
//             these sets is present: APPLE_API_KEY + APPLE_API_KEY_ID + APPLE_API_ISSUER (preferred),
//             APPLE_ID + APPLE_APP_SPECIFIC_PASSWORD + APPLE_TEAM_ID, or APPLE_KEYCHAIN_PROFILE
//             (with APPLE_KEYCHAIN for a keychain other than the default).
//   Windows   WIN_CSC_LINK + WIN_CSC_KEY_PASSWORD (or a cloud signing setup), and
//             MODELMOVER_WIN_PUBLISHER, the certificate's subject name: auto-update checks that an
//             update is signed by that publisher before installing it.
// Without them a build is unsigned (fine for trying it locally; set CSC_IDENTITY_AUTO_DISCOVERY=false
// so electron-builder doesn't pick a certificate from your keychain by itself).
//
// App id com.upleveltech.modelmover is an assumption, to be confirmed before the first release:
// changing it later makes macOS and Windows treat the app as a different one.

const env = process.env;
const has = (...names) => names.every((name) => Boolean(env[name]?.trim()));
const notarize = has('APPLE_API_KEY', 'APPLE_API_KEY_ID', 'APPLE_API_ISSUER') || has('APPLE_ID', 'APPLE_APP_SPECIFIC_PASSWORD', 'APPLE_TEAM_ID') || has('APPLE_KEYCHAIN_PROFILE');
const winPublisher = env.MODELMOVER_WIN_PUBLISHER?.trim();

/** @type {import('electron-builder').Configuration} */
module.exports = {
  appId: 'com.upleveltech.modelmover',
  productName: 'Model Mover',
  copyright: 'Copyright 2026 Christopher Price',
  artifactName: 'ModelMover-${version}-${os}-${arch}.${ext}',
  directories: { output: 'dist', buildResources: 'build' },
  files: ['main.js', 'lib/**/*.js', 'assets/**', 'engine/**', 'package.json', '!**/*.map', '!**/{test,tests,__tests__}/**', '!**/*.{md,markdown}', 'engine/docs/**/*.md', { from: 'node_modules/three/examples/jsm', to: 'node_modules/three/examples/jsm' }],
  // electron-builder drops folders called "examples" from dependencies, and three keeps the viewer's
  // loaders and passes in one: the last entry of `files` copies them back in.
  asar: true,
  npmRebuild: false, // no native modules
  // Electron fuses, flipped before signing: no running as plain Node.js, no NODE_OPTIONS, no
  // --inspect, the app only from its ASAR archive and that archive checked against the hash signed
  // into the app, file:// with no extra privileges.
  // Cookie encryption is off on purpose: it makes macOS keep a "Model Mover Safe Storage" key in the
  // keychain (and ask for the password when a differently signed copy made it), to protect nothing:
  // the app's only cookie is the session secret, which is never written to disk.
  electronFuses: {
    runAsNode: false,
    enableCookieEncryption: false,
    enableNodeOptionsEnvironmentVariable: false,
    enableNodeCliInspectArguments: false,
    enableEmbeddedAsarIntegrityValidation: true,
    onlyLoadAppFromAsar: true,
    loadBrowserProcessSpecificV8Snapshot: false,
    grantFileProtocolExtraPrivileges: false,
  },
  publish: [{ provider: 'github', owner: 'chrispmonkey', repo: 'modelmover', releaseType: 'release' }],

  mac: {
    category: 'public.app-category.utilities',
    icon: 'build/icon.icns',
    target: [
      { target: 'dmg', arch: ['universal'] },
      { target: 'zip', arch: ['universal'] }, // the zip is what auto-update downloads on macOS
    ],
    hardenedRuntime: true,
    gatekeeperAssess: false,
    entitlements: 'build/entitlements.mac.plist',
    entitlementsInherit: 'build/entitlements.mac.plist',
    notarize,
    minimumSystemVersion: '12.0',
    extendInfo: {
      NSHumanReadableCopyright: 'Copyright 2026 Christopher Price. Apache-2.0.',
      // What macOS shows under its own question, the first time each of these is reached.
      NSDownloadsFolderUsageDescription: 'Model Mover looks in Downloads only for records of earlier copies, or for models you point it at.',
      NSDesktopFolderUsageDescription: 'Model Mover looks in the Desktop folder only for records of earlier copies, or for models you point it at.',
      NSDocumentsFolderUsageDescription: 'Model Mover looks in Documents only for records of earlier copies, or for models you point it at.',
      NSLocalNetworkUsageDescription: 'Model Mover uses your local network only to reach storage you set up there.',
    },
  },
  dmg: {
    title: 'Model Mover ${version}',
    writeUpdateInfo: false,
    background: 'build/background.png',
    window: { width: 660, height: 420 },
    iconSize: 128,
    contents: [
      { x: 170, y: 220, type: 'file' },
      { x: 490, y: 220, type: 'link', path: '/Applications' },
    ],
  },

  win: {
    icon: 'build/icon.ico',
    target: [{ target: 'nsis', arch: ['x64', 'arm64'] }],
    ...(winPublisher ? { signtoolOptions: { publisherName: [winPublisher] } } : {}),
    verifyUpdateCodeSignature: true,
  },
  nsis: {
    oneClick: false,
    perMachine: false,
    allowToChangeInstallationDirectory: true,
    createDesktopShortcut: true,
    createStartMenuShortcut: true,
    shortcutName: 'Model Mover',
    uninstallDisplayName: 'Model Mover',
    deleteAppDataOnUninstall: false, // the records of what was copied stay
  },

  linux: {
    icon: 'build/icons',
    category: 'Utility',
    synopsis: 'Copy your 3D models between platforms',
    description: 'Copy your 3D models between Sketchfab, lepoly, Thingiverse, Google Drive, Dropbox, S3, local folders and more. Runs on your computer; keys never leave it.',
    maintainer: 'Christopher Price',
    vendor: 'Christopher Price',
    executableName: 'modelmover-desktop',
    target: [
      { target: 'AppImage', arch: ['x64', 'arm64'] },
      { target: 'deb', arch: ['x64', 'arm64'] },
    ],
  },
  deb: {
    // The keyring on Linux is reached through secret-tool.
    recommends: ['libsecret-tools'],
  },
};
