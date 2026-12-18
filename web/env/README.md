# Lighting environments for the 3D viewer

Three photographed HDR environments (1k, Radiance `.hdr`). The viewer (`web/viewer.js`) loads one only
when it is picked under Look → Lighting → Environment, turns it into a prefiltered (PMREM) map and frees
the file's pixels straight away.

| File | Viewer name | Preset key | Source | Author |
| --- | --- | --- | --- | --- |
| `studio_small_09_1k.hdr` | Photo studio | `hdri-studio` | <https://polyhaven.com/a/studio_small_09> | Sergej Majboroda |
| `kloofendal_overcast_puresky_1k.hdr` | Overcast sky | `hdri-overcast` | <https://polyhaven.com/a/kloofendal_overcast_puresky> | Greg Zaal |
| `lebombo_1k.hdr` | Warm interior | `hdri-interior` | <https://polyhaven.com/a/lebombo> | Greg Zaal |

Downloaded from `https://dl.polyhaven.org/file/ph-assets/HDRIs/hdr/1k/<name>_1k.hdr` in December 2026,
unchanged.

## Licence

All three are from [Poly Haven](https://polyhaven.com) and released under
[CC0 1.0 Universal](https://creativecommons.org/publicdomain/zero/1.0/) (public domain dedication):
free to use, change and redistribute for any purpose, with no attribution required. The credits above
are a courtesy. See <https://polyhaven.com/license>.
