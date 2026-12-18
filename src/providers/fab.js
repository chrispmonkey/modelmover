// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Christopher Price
// Epic Games Fab as a provider: a source only, read from a folder on this computer.
//
// Fab has no public API for a library (https://dev.epicgames.com/documentation/fab). The Epic Games
// Launcher's Fab tab can export an asset to "Custom (disk location)", the Export Location set in Fab
// settings, in an exchange format (FBX, glTF/GLB, OBJ, USD). This adapter reads that folder the way
// the Local folder adapter does, and marks every model as coming from Fab. Fab writes no metadata
// beside the files, so names come from file and folder names.
//
// Most of a Fab library is other people's work under Fab's licenses, which allow use in projects
// but generally not redistribution of the files: every download carries a note saying so.

import { LocalProvider } from './local.js';

export const FAB_CAPABILITIES = {
  source: true,
  destination: false,
  formats: { in: [], out: ['as stored'] },
  metadata: { name: true, description: false, tags: false, license: false, categories: false, collections: false, versions: false, visibility: false, thumbnail: true, noAI: false },
  idempotent: true,
  maxFileBytes: null,
  auth: 'folder',
};

export const FAB_LICENSE_NOTE = 'From your Fab library: check its Fab license before sharing or re-selling it.';

export class FabProvider extends LocalProvider {
  /** config: { path } — the Fab Export Location (or any folder of Fab exports). */
  constructor(config = {}) {
    super(config);
    this.id = 'fab';
    this.name = 'Fab (export folder)';
    this.capabilities = { ...FAB_CAPABILITIES };
  }

  async listModels(options) {
    const models = await super.listModels(options);
    return models.map((model) => ({ ...model, sourceProvider: 'fab', url: null, extra: { ...model.extra, fab: true } }));
  }

  async download(model, options) {
    const pkg = await super.download(model, options);
    return { ...pkg, note: [pkg.note, FAB_LICENSE_NOTE].filter(Boolean).join(' ') };
  }

  async collections() {
    return [];
  }
}
