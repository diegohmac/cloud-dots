import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { FIXTURES, readPfc, versionOf, tmpDir, runCli, writeJpeg } from './helpers.js'

// The fixture is a 2x2 plane in z = 0 facing +z, with u running along x.
const PLANE = path.join(FIXTURES, 'plane.fbx')

function bake(...args) {
  return runCli('bake.mjs', args)
}

function points(cloud) {
  const out = []
  for (let i = 0; i < cloud.count; i++) out.push(Array.from(cloud.data.subarray(i * 7, i * 7 + 7)))
  return out
}

describe('cloud-dots-bake', () => {
  test('writes a quantized file by default', (t) => {
    const out = path.join(tmpDir(t), 'plane.pfc')
    const res = bake(PLANE, '-o', out, '--no-texture', '--candidates', '4000')
    assert.equal(res.code, 0, res.stderr)
    assert.match(res.stdout, /quantized\)/)
    assert.equal(versionOf(out), 2)
    const cloud = readPfc(out)
    assert.ok(cloud.count > 0)
    assert.equal(fs.statSync(out).size, 40 + cloud.count * 9)
  })

  test('--float writes the same points at full precision', (t) => {
    const dir = tmpDir(t)
    const q = path.join(dir, 'q.pfc')
    const f = path.join(dir, 'f.pfc')
    bake(PLANE, '-o', q, '--no-texture', '--candidates', '4000')
    const res = bake(PLANE, '-o', f, '--no-texture', '--candidates', '4000', '--float')
    assert.equal(res.code, 0, res.stderr)
    assert.match(res.stdout, /float32\)/)
    assert.equal(versionOf(f), 1)
    const a = readPfc(f), b = readPfc(q)
    assert.equal(a.count, b.count)
    assert.deepEqual(a.bbox, b.bbox)
    for (let i = 0; i < a.data.length; i++) assert.ok(Math.abs(a.data[i] - b.data[i]) < 0.01)
  })

  test('samples the mesh surface with its normals', (t) => {
    const out = path.join(tmpDir(t), 'plane.pfc')
    bake(PLANE, '-o', out, '--no-texture', '--candidates', '4000', '--float')
    for (const [x, y, z, b, nx, ny, nz] of points(readPfc(out))) {
      assert.ok(x >= -1 && x <= 1 && y >= -1 && y <= 1, `(${x}, ${y}) is on the plane`)
      assert.equal(z, 0)
      // flat brightness: 0.25 + 0.7
      assert.ok(Math.abs(b - 0.95) < 1e-6)
      assert.deepEqual([nx, ny, nz], [0, 0, 1])
    }
  })

  test('is deterministic for a seed and changes with it', (t) => {
    const dir = tmpDir(t)
    const files = ['a', 'b', 'c'].map((n) => path.join(dir, `${n}.pfc`))
    bake(PLANE, '-o', files[0], '--no-texture', '--candidates', '3000')
    bake(PLANE, '-o', files[1], '--no-texture', '--candidates', '3000')
    bake(PLANE, '-o', files[2], '--no-texture', '--candidates', '3000', '--seed', '42')
    assert.deepEqual(fs.readFileSync(files[0]), fs.readFileSync(files[1]))
    assert.notDeepEqual(fs.readFileSync(files[0]), fs.readFileSync(files[2]))
  })

  test('--floor 1 keeps every candidate', (t) => {
    const out = path.join(tmpDir(t), 'plane.pfc')
    bake(PLANE, '-o', out, '--no-texture', '--candidates', '2500', '--floor', '1')
    assert.equal(readPfc(out).count, 2500)
  })

  test('bright texture areas get dense, bright dots and dark areas sparse, dim ones', async (t) => {
    const dir = tmpDir(t)
    const tex = path.join(dir, 'tex.jpg')
    await writeJpeg(tex, 64, 64, (u) => (u < 0.5 ? 0 : 1))
    const out = path.join(dir, 'plane.pfc')
    const res = bake(PLANE, '-o', out, '-t', tex, '--candidates', '6000', '--float')
    assert.equal(res.code, 0, res.stderr)
    const pts = points(readPfc(out))
    // stay clear of the seam where JPEG blurs the edge
    const dark = pts.filter((p) => p[0] < -0.2)
    const bright = pts.filter((p) => p[0] > 0.2)
    assert.ok(bright.length > 20 * Math.max(1, dark.length), `${bright.length} bright vs ${dark.length} dark`)
    for (const p of bright) assert.ok(p[3] > 0.95, `bright dot at ${p[3]}`)
    for (const p of dark) assert.ok(p[3] < 0.3, `dark dot at ${p[3]}`)
  })

  test('finds the texture in the sibling .fbm folder', async (t) => {
    const dir = tmpDir(t)
    const fbx = path.join(dir, 'model.fbx')
    fs.copyFileSync(PLANE, fbx)
    fs.mkdirSync(path.join(dir, 'model.fbm'))
    await writeJpeg(path.join(dir, 'model.fbm', 'basecolor.jpg'), 16, 16, () => 1)
    const res = bake(fbx, '--candidates', '2000')
    assert.equal(res.code, 0, res.stderr)
    assert.match(res.stdout, /Decoding texture .*basecolor\.jpg/)
    // default output sits next to the input
    const cloud = readPfc(path.join(dir, 'model.pfc'))
    for (const [, , , b] of points(cloud)) assert.ok(b > 0.95)
  })

  test('--poisson spaces dots at least the minimum distance apart', (t) => {
    const out = path.join(tmpDir(t), 'plane.pfc')
    const target = 300
    const res = bake(PLANE, '-o', out, '--no-texture', '--poisson', '--candidates', '20000', '--target', String(target), '--float')
    assert.equal(res.code, 0, res.stderr)
    const minDist = Math.sqrt((0.55 * 4 * 0.5) / target) // plane area is 4
    const pts = points(readPfc(out))
    assert.ok(pts.length > 50)
    for (let i = 0; i < pts.length; i++) {
      for (let j = i + 1; j < pts.length; j++) {
        const d = Math.hypot(pts[i][0] - pts[j][0], pts[i][1] - pts[j][1], pts[i][2] - pts[j][2])
        assert.ok(d >= minDist, `points ${i} and ${j} are ${d} apart`)
      }
    }
  })

  test('--help prints usage including --float and exits cleanly', () => {
    const res = bake('--help')
    assert.equal(res.code, 0)
    assert.match(res.stdout, /cloud-dots-bake <model.fbx>/)
    assert.match(res.stdout, /--float/)
    assert.doesNotMatch(res.stdout, /import/)
  })

  describe('fails clearly when', () => {
    test('no input is given', () => {
      const res = bake()
      assert.equal(res.code, 1)
      assert.match(res.stderr, /usage: cloud-dots-bake/)
    })

    test('the input does not exist', (t) => {
      const res = bake(path.join(tmpDir(t), 'nope.fbx'))
      assert.equal(res.code, 1)
      assert.match(res.stderr, /input not found/)
    })

    test('the input is not an FBX', (t) => {
      const file = path.join(tmpDir(t), 'model.obj')
      fs.writeFileSync(file, '')
      const res = bake(file)
      assert.equal(res.code, 1)
      assert.match(res.stderr, /only .fbx input is supported/)
    })

    test('no texture is found', (t) => {
      const dir = tmpDir(t)
      const fbx = path.join(dir, 'model.fbx')
      fs.copyFileSync(PLANE, fbx)
      const res = bake(fbx)
      assert.equal(res.code, 1)
      assert.match(res.stderr, /no texture found; pass -t <file.jpg> or --no-texture/)
      assert.equal(fs.existsSync(path.join(dir, 'model.pfc')), false)
    })

    test('an option is unknown', () => {
      const res = bake(PLANE, '--bogus')
      assert.equal(res.code, 1)
      assert.match(res.stderr, /unknown option --bogus/)
    })
  })
})
