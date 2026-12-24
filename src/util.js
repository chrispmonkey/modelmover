// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Christopher Price
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { rename, writeFile, mkdir } from 'node:fs/promises';
import { dirname, extname } from 'node:path';

/** Where copies and records go by default. Before 1.1 it was ./sketchfab-export, so an existing one is kept and runs resume there. */
export const DEFAULT_OUT_DIR = './modelmover-export';
export const LEGACY_OUT_DIR = './sketchfab-export';
export function defaultOutDir(exists = existsSync) {
  return !exists(DEFAULT_OUT_DIR) && exists(LEGACY_OUT_DIR) ? LEGACY_OUT_DIR : DEFAULT_OUT_DIR;
}

export function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  // Binary units, as lepoly's plans count them (its "500 MB" is 500 × 1024² bytes).
  const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  const value = bytes / 1024 ** i;
  return `${value >= 100 || i === 0 ? Math.round(value) : value.toFixed(1)} ${units[i]}`;
}

export const shortHash = (text) => createHash('sha256').update(text).digest('hex').slice(0, 16);

/** A file or folder name safe on every OS. */
export function safeName(name, fallback = 'model') {
  const cleaned = String(name)
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9._ -]+/g, '-')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '')
    .slice(0, 80);
  return cleaned || fallback;
}

/** The file name in a signed URL's path ("…/archives/<uid>/glb/nike_air.glb?X-Amz…" → "nike_air.glb"). */
export function fileNameFromUrl(url, fallback) {
  try {
    const last = decodeURIComponent(new URL(url).pathname.split('/').pop() || '');
    return last ? safeName(last.replace(/\.[^.]+$/, ''), 'model') + extname(last).toLowerCase() : fallback;
  } catch {
    return fallback;
  }
}

/** Writes JSON atomically, so a crash never leaves a half-written manifest. */
let tmpCount = 0;

export async function writeJsonAtomic(path, value) {
  await mkdir(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.${++tmpCount}.tmp`; // unique, so two writes in flight never share a file
  await writeFile(tmp, JSON.stringify(value, null, 2));
  await rename(tmp, path);
}

const DESCRIPTION_LIMIT = 5000;

/**
 * The lepoly description of a Sketchfab model: its own description, then a footer that keeps
 * what lepoly has no field for (tags, license, where it came from). Stays within lepoly's 5000 characters.
 */
export function buildDescription(model, { includeTags = true } = {}) {
  const facts = [`Imported from [Sketchfab](${model.viewerUrl})`];
  if (includeTags && model.tags?.length) facts.push(`Tags: ${model.tags.join(', ')}`);
  if (model.categories?.length) facts.push(`Categories: ${model.categories.join(', ')}`);
  if (model.license) facts.push(`License: ${model.license}`);
  const footer = `*${facts.join(' · ')}*`;
  const own = (model.description ?? '').replace(/\r\n/g, '\n').trim();
  const room = DESCRIPTION_LIMIT - footer.length - 2;
  if (room < 0) return footer.slice(0, DESCRIPTION_LIMIT);
  const body = own.length > room ? `${own.slice(0, Math.max(0, room - 1)).trimEnd()}…` : own;
  return body ? `${body}\n\n${footer}` : footer;
}

/** Text that a terminal or a list can show: control and direction characters (and line breaks) become spaces. */
export const plainText = (value) => String(value ?? '').replace(/[\p{Cc}\p{Bidi_Control}\u2028\u2029]/gu, ' ');

/** An endpoint as compared with another: scheme, host, port and path ('' for none, AWS). */
export function endpointKey(value) {
  if (!value) return '';
  try {
    const url = new URL(String(value).trim());
    return `${url.protocol}//${url.host}${url.pathname.replace(/\/+$/, '')}`;
  } catch {
    return String(value).trim();
  }
}
