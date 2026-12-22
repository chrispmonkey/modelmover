// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Christopher Price
// The routes used lately (source account → destination account), newest first, five at most. Kept by
// the app, not a browser, so every screen that picks a route (the desktop, a paired phone) offers the
// same ones. Account ids only: never a name, a key or a folder.

import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

const MAX = 5;
const ID = /^[A-Za-z0-9_-]{1,64}$/;

export class RecentRoutes {
  /** `file`: where the list is kept (null keeps it in memory only). */
  constructor(file) {
    this.file = file;
    this.routes = [];
    if (!file) return;
    try {
      const list = JSON.parse(readFileSync(file, 'utf8'));
      if (Array.isArray(list)) this.routes = list.filter((r) => ID.test(r?.source ?? '') && ID.test(r?.destination ?? '')).slice(0, MAX).map((r) => ({ source: r.source, destination: r.destination }));
    } catch {
      // Missing or unreadable: start empty.
    }
  }

  /** Notes a route as the latest (moving it to the front if it was already there). */
  note(source, destination) {
    if (!ID.test(source ?? '') || !ID.test(destination ?? '') || source === destination) return;
    const first = this.routes[0];
    if (first?.source === source && first?.destination === destination) return;
    this.routes = [{ source, destination }, ...this.routes.filter((r) => !(r.source === source && r.destination === destination))].slice(0, MAX);
    this.#save();
  }

  /** The routes whose two accounts still exist, other than `current` (the route in use). */
  list({ exists = () => true, current = null } = {}) {
    return this.routes.filter((r) => exists(r.source) && exists(r.destination) && !(current && r.source === current.source && r.destination === current.destination)).map((r) => ({ ...r }));
  }

  #save() {
    if (!this.file) return;
    try {
      mkdirSync(dirname(this.file), { recursive: true });
      const tmp = `${this.file}.tmp`;
      writeFileSync(tmp, JSON.stringify(this.routes), { mode: 0o600 });
      renameSync(tmp, this.file);
    } catch {
      // A list that can't be written is only a convenience lost.
    }
  }
}

/** The one line the Route step says about what a route does. */
export function routeSummary(sourceName, sourceProvider) {
  return `A copy, not a move: nothing on ${sourceName} is deleted, changed or unpublished${sourceProvider === 'sketchfab' ? ', unless you turn on “Make them downloadable just for this copy”' : ''}.`;
}
