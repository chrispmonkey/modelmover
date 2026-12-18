// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Christopher Price
// Licenses: one canonical id per license (SPDX for Creative Commons), and how each platform names it.
//
// Sketchfab slugs and labels are those of GET https://api.sketchfab.com/v3/licenses (December 2026).
// Lepoly has no license field: the license goes in the description footer and the local sidecar.

export const LICENSES = [
  { id: 'CC-BY-4.0', label: 'CC Attribution', fullName: 'Creative Commons Attribution 4.0', url: 'https://creativecommons.org/licenses/by/4.0/', sketchfab: 'by' },
  { id: 'CC-BY-SA-4.0', label: 'CC Attribution-ShareAlike', fullName: 'Creative Commons Attribution-ShareAlike 4.0', url: 'https://creativecommons.org/licenses/by-sa/4.0/', sketchfab: 'by-sa' },
  { id: 'CC-BY-ND-4.0', label: 'CC Attribution-NoDerivs', fullName: 'Creative Commons Attribution-NoDerivs 4.0', url: 'https://creativecommons.org/licenses/by-nd/4.0/', sketchfab: 'by-nd' },
  { id: 'CC-BY-NC-4.0', label: 'CC Attribution-NonCommercial', fullName: 'Creative Commons Attribution-NonCommercial 4.0', url: 'https://creativecommons.org/licenses/by-nc/4.0/', sketchfab: 'by-nc' },
  { id: 'CC-BY-NC-SA-4.0', label: 'CC Attribution-NonCommercial-ShareAlike', fullName: 'Creative Commons Attribution-NonCommercial-ShareAlike 4.0', url: 'https://creativecommons.org/licenses/by-nc-sa/4.0/', sketchfab: 'by-nc-sa' },
  { id: 'CC-BY-NC-ND-4.0', label: 'CC Attribution-NonCommercial-NoDerivs', fullName: 'Creative Commons Attribution-NonCommercial-NoDerivs 4.0', url: 'https://creativecommons.org/licenses/by-nc-nd/4.0/', sketchfab: 'by-nc-nd' },
  { id: 'CC0-1.0', label: 'CC0 Public Domain', fullName: 'Creative Commons Zero 1.0 (public domain)', url: 'https://creativecommons.org/publicdomain/zero/1.0/', sketchfab: 'cc0' },
  { id: 'sketchfab-standard', label: 'Standard', fullName: 'Sketchfab Standard license', url: 'https://sketchfab.com/licenses', sketchfab: 'st' },
  { id: 'sketchfab-free-standard', label: 'Free Standard', fullName: 'Sketchfab Free Standard license', url: 'https://sketchfab.com/licenses', sketchfab: 'free-st' },
  { id: 'sketchfab-editorial', label: 'Editorial', fullName: 'Sketchfab Editorial license', url: 'https://sketchfab.com/licenses', sketchfab: 'ed' },
  { id: 'all-rights-reserved', label: 'All rights reserved', fullName: 'All rights reserved', url: null, sketchfab: null },
];

const norm = (value) => String(value ?? '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/+$/, '').replace(/[\s_]+/g, '-');

/**
 * The canonical license for anything a platform or a sidecar calls it: canonical id, Sketchfab
 * slug, label, full name or URL. Unknown text becomes { id: 'custom', label: text }; nothing, null.
 */
export function resolveLicense(value) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'object') {
    if (value.id && value.id !== 'custom') return resolveLicense(value.id) ?? { id: 'custom', label: value.label ?? value.id, url: value.url ?? null };
    const resolved = resolveLicense(value.slug ?? value.label ?? value.fullName ?? value.url);
    // A custom license keeps the link it came with (resolving its label alone would drop it).
    if (resolved?.id === 'custom') return { ...resolved, url: value.url ?? resolved.url };
    return resolved ?? (value.label ? { id: 'custom', label: value.label, url: value.url ?? null } : null);
  }
  const wanted = norm(value);
  for (const license of LICENSES) {
    const names = [license.id, license.sketchfab, license.label, license.fullName, license.url, license.id.replace(/-\d\.\d$/, '')].filter(Boolean).map(norm);
    if (names.includes(wanted)) return { id: license.id, label: license.label, url: license.url };
  }
  // "CC BY 4.0", "cc-by-nc", "Creative Commons Attribution 3.0": match on the CC parts, newest version.
  const cc = /^(?:cc|creative-commons)-?(by(?:-nc)?(?:-sa|-nd)?|0|zero)/.exec(wanted.replace(/attribution/g, 'by').replace(/noncommercial/g, 'nc').replace(/sharealike/g, 'sa').replace(/noderivs|noderivatives/g, 'nd'));
  const version = /(\d\.\d)/.exec(wanted)?.[1];
  const zero = cc && (cc[1] === '0' || cc[1] === 'zero');
  // Another version (CC BY 3.0) is another license: keep its name rather than claim 4.0.
  if (cc && (!version || version === (zero ? '1.0' : '4.0'))) {
    const id = cc[1] === '0' || cc[1] === 'zero' ? 'CC0-1.0' : `CC-${cc[1].toUpperCase()}-4.0`;
    const license = LICENSES.find((l) => l.id === id);
    if (license) return { id: license.id, label: license.label, url: license.url };
  }
  return { id: 'custom', label: String(value).trim(), url: null };
}

/** The Sketchfab slug for a canonical license, or null when Sketchfab has no such license. */
export function sketchfabLicense(license) {
  const resolved = resolveLicense(license);
  return LICENSES.find((l) => l.id === resolved?.id)?.sketchfab ?? null;
}

/** "CC Attribution (https://…)": how a license reads in a description. */
export function licenseText(license) {
  const resolved = resolveLicense(license);
  if (!resolved) return null;
  return resolved.label;
}
