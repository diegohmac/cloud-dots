# cloud-dots

Render pre-baked 3D scans as animated particle clouds — the "dotted face" effect
seen on studio team pages. A scan becomes ~370k tiny dots whose density and
brightness follow the model's texture, with fake depth of field, per-dot idle
drift, an assemble-in entrance, ripple pulses, and mouse parallax.

**Live demo: https://diegohmac.github.io/cloud-dots/**

Runtime input is **pre-baked `.pfc` binaries only** (fast to load, one file);
the bundled CLI turns an FBX + texture into one.

## Install

```sh
npm i github:diegohmac/cloud-dots three
```

`three` is a peer dependency (>= 0.160).

## 1. Bake your model once

```sh
npx cloud-dots-bake model.fbx -o public/face.pfc --poisson
```

Samples millions of candidate points on the mesh surface (area-weighted),
keeps them with probability proportional to the basecolor texture's luminance
(bright skin = dense dots, shadows = sparse), and writes a single `.pfc` file
with positions, brightness, and normals. Output is quantized by default, about
a third the size of full float32 with no visible difference; pass `--float` to
keep full precision.

- The texture is auto-detected in the sibling `model.fbm/` folder, or pass
  `-t texture.jpg` (jpg only), or `--no-texture` for flat brightness.
- `--poisson` adds a blue-noise spacing pass: oversamples 12M candidates, then
  drops any point closer than a minimum distance to an already-kept one, so
  bright areas pack evenly (bubbly stipple) instead of clumping. Slower bake,
  nicer result.
- More knobs: `--candidates`, `--target`, `--gamma`, `--floor`, `--seed`
  (bakes are deterministic for a given seed).

## Shrink a file you already baked

```sh
npx cloud-dots-pack face.pfc -o face.pfc                 # quantize only
npx cloud-dots-pack face.pfc -o face-small.pfc --keep 0.6  # and keep 60% of points
```

Repacks an existing `.pfc` without the source FBX. A 370k point head scan goes
from 10.4 MB to 3.3 MB quantized, and to 2.0 MB at `--keep 0.6`. Quantized data
barely gzips, so these are close to transfer sizes too.

- `--keep <f>` keeps the first fraction of points, exactly what the runtime
  `density` option draws. Preview with `face.set({ density: 0.6 })` first.
- `--target <n>` keeps that many points instead.
- `--float` writes float32 (useful to thin without quantizing).

The bbox is kept as is when thinning, so the cloud doesn't shift.

## 2a. Drop-in viewer (no three.js setup needed)

```js
import { ParticleFaceViewer } from 'cloud-dots'

const viewer = new ParticleFaceViewer(containerOrCanvas, {
  src: '/face.pfc',
  background: '#0b0b0b',        // or 'transparent' to overlay your page
  position: [0, 0.12, 0.72],    // push the cloud toward/away from the camera
  rotationY: -Math.PI / 2,      // orientation fix if the scan doesn't face +Z
  offset: [0, -0.25, 0],        // move the pivot (e.g. rotate around the face)
  fade: { start: -0.38, end: 0, power: 1.6 }, // dissolve chest along local Y
  parallax: { x: 0.32, y: 0.14 }, // radians at screen edges; false disables
})

await viewer.ready
viewer.pulse()                  // ripple through the cloud
viewer.set({ size: 2.2 })       // any visual knob, live
viewer.load('/other.pfc')       // swap clouds (cached per URL)
viewer.dispose()
```

The viewer owns the canvas, camera, resize handling (ResizeObserver), pixel
ratio, and the render loop.

## 2b. Inside an existing three.js scene

```js
import { ParticleFace, loadCloud } from 'cloud-dots'

const cloud = await loadCloud('/face.pfc', (p) => console.log(p))
const face = new ParticleFace(cloud, { size: 1.7, fade: null })
scene.add(face.object3d)
face.setPixelRatio(renderer.getPixelRatio())

// in your render loop:
face.update(dt)
```

Works the same under React Three Fiber — create the `ParticleFace` in a memo,
add `face.object3d` via `<primitive>`, call `face.update(dt)` in `useFrame`.

## Visual knobs

| Option | Default | Meaning |
| --- | --- | --- |
| `size` | `1.7` | dot size (CSS px at 1 world unit away) |
| `drift` | `0.0042` | idle float amplitude — the "alive" wobble |
| `focus` | front of cloud | camera distance of the sharp plane |
| `dof` | `1` | fake depth-of-field strength, `0` = off |
| `density` | `1` | fraction of baked points drawn (uniform thinning) |
| `color` | `#f5f2ed` | dot tint |
| `fade` | `null` | `{ start, end, power }` dissolve along local Y |
| `assemble` | `2.6` | entrance duration in seconds, `0` = skip |
| `assembleStyle` | `'scatter'` | entrance style: `scatter`, `burst`, `rain`, `vortex`, `dissolve` |
| `rotationY` | `0` | base orientation fix |
| `offset` | `[0,0,0]` | pivot shift after bbox centering |

All except `assemble`/`rotationY`/`offset` can be changed live via `set()` —
switch `assembleStyle` and call `face.replay()` to watch a different entrance.

## The .pfc format

Little-endian binary: magic `PFC1`, uint32 version, uint32 count, uint32 stride
(7), float32[6] bbox, then the point data. Per point: x, y, z, brightness, nx,
ny, nz. Normals let the shader hide back-facing points (so the cloud reads as a
solid, not a see-through shell) and drive soft front lighting.

- Version 1: `count * stride` float32s, interleaved per point (28 bytes each).
- Version 2 (quantized, 9 bytes per point): uint16 x,y,z across the bbox for
  every point, then a uint8 brightness block, then a block of octahedral normals
  at 2 bytes each. Positions land within bbox / 131070 of the original, normals
  within about a degree.

`loadCloud` and `decodeCloud` read both and always return float32 data, so the
renderer is the same for either. Versions of cloud-dots before this format
can't read version 2 files, so update the package before shipping one.
Encode/decode helpers are exported (`encodeCloud(cloud, { quantize: true })`,
`decodeCloud`, `loadCloud`).

## Example

```sh
npm install
npm run dev
```

Serves `example/` — a full-screen cloud with a lil-gui panel exposing every
knob. The demo asset is a procedurally generated torus knot (regenerate it with
`node scripts/make-demo-asset.mjs`); no scan data ships with this repo. To view
your own bake, drop the file into `example/public/` and open
`/?src=/yourfile.pfc`.

`npm test` runs the unit tests (Node's built in runner, no extra
dependencies). They cover the format, both CLIs (the bake ones use a tiny hand
written FBX in `test/fixtures/`), the Poisson filter, and the renderer's density
and centering rules that `cloud-dots-pack` relies on.

The landing page in `site/` runs on the same library (`npm run dev:site`) and
deploys to GitHub Pages from `.github/workflows/deploy.yml`.

## Notes

- Bake input is FBX only for now (three's FBXLoader runs headless in Node with
  small DOM stubs). GLB support would need texture-decode work in Node.
- Point order in `.pfc` is sampling order (effectively random), which is what
  makes `density` thinning uniform — preserve that if you generate files
  yourself.
