// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Christopher Price
// The app menu, as a template for Menu.buildFromTemplate: the standard roles of each system, plus
// Open Export Folder, Help, Permissions and Setup, Check for Updates and About. No Electron import, so it can be tested.

export const REPO_URL = 'https://github.com/chrispmonkey/modelmover';

/**
 * actions: { openExportFolder, openRecordsFolder, showHelp, showWelcome, showLicenses, checkForUpdates (or null when updates are
 * off), about (Windows and Linux; macOS uses the standard About panel), openExternal }.
 */
export function menuTemplate({ platform = process.platform, name = 'Model Mover', devTools = false, actions }) {
  const mac = platform === 'darwin';
  const updates = actions.checkForUpdates ? [{ label: 'Check for Updates…', click: () => actions.checkForUpdates() }] : [];
  const about = mac ? [] : [{ type: 'separator' }, { label: `About ${name}`, click: () => actions.about() }];
  return [
    ...(mac
      ? [
          {
            label: name,
            submenu: [{ role: 'about', label: `About ${name}` }, ...updates, { type: 'separator' }, { role: 'services' }, { type: 'separator' }, { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' }, { type: 'separator' }, { role: 'quit' }],
          },
        ]
      : []),
    {
      label: 'File',
      submenu: [
        { label: 'Open Export Folder', accelerator: 'CmdOrCtrl+Shift+E', click: () => actions.openExportFolder() },
        { label: 'Open Records Folder', click: () => actions.openRecordsFolder() },
        { type: 'separator' },
        mac ? { role: 'close' } : { role: 'quit' },
      ],
    },
    { role: 'editMenu' },
    {
      label: 'View',
      submenu: [{ role: 'reload' }, ...(devTools ? [{ role: 'toggleDevTools' }] : []), { type: 'separator' }, { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { type: 'separator' }, { role: 'togglefullscreen' }],
    },
    { role: 'windowMenu' },
    {
      role: 'help',
      submenu: [
        { label: `${name} Help`, click: () => actions.showHelp() },
        { label: 'Permissions and Setup…', click: () => actions.showWelcome() },
        { label: 'Report a Problem', click: () => actions.openExternal(`${REPO_URL}/issues`) },
        { label: 'Open Source Licences', click: () => actions.showLicenses() },
        { label: 'Source Code', click: () => actions.openExternal(REPO_URL) },
        ...(mac ? [] : updates),
        ...about,
      ],
    },
  ];
}

/** The labels and roles of a template, flattened (for the tests). */
export function flatten(template) {
  return template.flatMap((item) => [item, ...(Array.isArray(item.submenu) ? flatten(item.submenu) : [])]);
}
