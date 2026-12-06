import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { makeCloud, readPfc, writePfc, versionOf, tmpDir, runCli } from './helpers.js'

const COUNT = 1001

// A float32 source cloud on disk, as an old bake would have written it.
function setup(t, { count = COUNT, quantize = false } = {}) {
  const dir = tmpDir(t)
  const src = path.join(dir, 'in.pfc')
  const cloud = makeCloud(count, { seed: 11 })
  writePfc(src, cloud, { quantize })
  return { dir, src, cloud, out: path.join(dir, 'out.pfc') }
}

function pack(...args) {
  const res = runCli('pack.mjs', args)
  return res
}

function assertPrefixOf(source, packed, { exact }) {
  for (let i = 0; i < packed.count; i++) {
    for (let k = 0; k < 7; k++) {
      const a = source.data[i * 7 + k], b = packed.data[i * 7 + k]
      if (exact) assert.equal(b, a, `point ${i}.${k}`)
      else assert.ok(Math.abs(a - b) < 0.02, `point ${i}.${k}: ${a} vs ${b}`)
    }
  }
}

describe('cloud-dots-pack', () => {
  test('quantizes every point by default', (t) => {
    const { src, out, cloud } = setup(t)
    const res = pack(src, '-o', out)
    assert.equal(res.code, 0, res.stderr)
    assert.match(res.stdout, /1001 points.*-> .*1001 points.*\(quantized\)/)
    assert.equal(versionOf(out), 2)
    assert.equal(fs.statSync(out).size, 40 + COUNT * 9)
    const packed = readPfc(out)
    assert.equal(packed.count, COUNT)
    assertPrefixOf(cloud, packed, { exact: false })
  })

  test('--keep keeps the same points the runtime density option draws', (t) => {
    const { src, out, cloud } = setup(t)
    for (const keep of [0.6, 0.333, 0.5, 1]) {
      const res = pack(src, '-o', out, '--keep', String(keep))
      assert.equal(res.code, 0, res.stderr)
      const packed = readPfc(out)
      // ParticleFace._applyDensity draws Math.floor(count * density) points
      assert.equal(packed.count, Math.floor(COUNT * keep), `keep ${keep}`)
      assertPrefixOf(cloud, packed, { exact: false })
    }
  })

  test('--target keeps that many points', (t) => {
    const { src, out } = setup(t)
    assert.equal(pack(src, '-o', out, '--target', '250').code, 0)
    assert.equal(readPfc(out).count, 250)
  })

  test('--target above the point count keeps everything', (t) => {
    const { src, out } = setup(t)
    assert.equal(pack(src, '-o', out, '--target', '999999').code, 0)
    assert.equal(readPfc(out).count, COUNT)
  })

  test('keeps the original bbox when thinning', (t) => {
    const { src, out } = setup(t)
    pack(src, '-o', out, '--keep', '0.1')
    assert.deepEqual(readPfc(out).bbox, readPfc(src).bbox)
  })

  test('--float with no thinning writes a byte identical file', (t) => {
    const { src, out } = setup(t)
    const res = pack(src, '-o', out, '--float')
    assert.equal(res.code, 0, res.stderr)
    assert.match(res.stdout, /\(float32\)/)
    assert.deepEqual(fs.readFileSync(out), fs.readFileSync(src))
  })

  test('--float thins without losing precision', (t) => {
    const { src, out, cloud } = setup(t)
    assert.equal(pack(src, '-o', out, '--float', '--keep', '0.5').code, 0)
    assert.equal(versionOf(out), 1)
    const packed = readPfc(out)
    assert.equal(packed.count, 500)
    assertPrefixOf(cloud, packed, { exact: true })
  })

  test('--float turns a quantized file back into float32', (t) => {
    const { src, out } = setup(t, { quantize: true })
    assert.equal(pack(src, '-o', out, '--float').code, 0)
    assert.equal(versionOf(out), 1)
    assertPrefixOf(readPfc(src), readPfc(out), { exact: true })
  })

  test('thins an already quantized file without moving points', (t) => {
    const { src, out } = setup(t, { quantize: true })
    assert.equal(pack(src, '-o', out, '--keep', '0.5').code, 0)
    const source = readPfc(src)
    const packed = readPfc(out)
    assert.equal(packed.count, 500)
    for (let i = 0; i < packed.count; i++) {
      for (let k = 0; k < 4; k++) assert.equal(packed.data[i * 7 + k], source.data[i * 7 + k])
    }
  })

  test('can overwrite its input', (t) => {
    const { src, out } = setup(t)
    pack(src, '-o', out)
    const res = pack(src, '-o', src)
    assert.equal(res.code, 0, res.stderr)
    assert.deepEqual(fs.readFileSync(src), fs.readFileSync(out))
  })

  test('creates missing output folders', (t) => {
    const { dir, src } = setup(t)
    const nested = path.join(dir, 'a', 'b', 'out.pfc')
    assert.equal(pack(src, '-o', nested).code, 0)
    assert.equal(readPfc(nested).count, COUNT)
  })

  test('--help prints usage and exits cleanly', () => {
    const res = pack('--help')
    assert.equal(res.code, 0)
    assert.match(res.stdout, /cloud-dots-pack <in.pfc> -o <out.pfc>/)
    assert.match(res.stdout, /--keep/)
    assert.match(res.stdout, /--target/)
    assert.match(res.stdout, /--float/)
    assert.doesNotMatch(res.stdout, /import/)
  })

  describe('fails clearly and writes nothing when', () => {
    const cases = [
      ['no arguments are given', () => [], /usage: cloud-dots-pack/],
      ['-o is missing', (s) => [s], /usage: cloud-dots-pack/],
      ['--keep is 0', (s, o) => [s, '-o', o, '--keep', '0'], /--keep must be greater than 0 and at most 1/],
      ['--keep is above 1', (s, o) => [s, '-o', o, '--keep', '1.5'], /--keep must be greater than 0 and at most 1/],
      ['--keep is not a number', (s, o) => [s, '-o', o, '--keep', 'abc'], /--keep must be greater than 0 and at most 1/],
      ['--keep rounds down to no points', (s, o) => [s, '-o', o, '--keep', '0.0001'], /would keep no points/],
      ['--target is not a whole number', (s, o) => [s, '-o', o, '--target', '1.5'], /--target must be a positive whole number/],
      ['--target is 0', (s, o) => [s, '-o', o, '--target', '0'], /--target must be a positive whole number/],
      ['--keep and --target are both given', (s, o) => [s, '-o', o, '--keep', '0.5', '--target', '3'], /pass --keep or --target, not both/],
      ['an option is unknown', (s, o) => [s, '-o', o, '--bogus'], /unknown option --bogus/],
      ['the input does not exist', (s, o) => [s + '.nope', '-o', o], /input not found/],
    ]
    for (const [name, args, message] of cases) {
      test(name, (t) => {
        const { src, out } = setup(t)
        const res = pack(...args(src, out))
        assert.equal(res.code, 1)
        assert.match(res.stderr, message)
        assert.equal(fs.existsSync(out), false)
      })
    }

    test('the input is not a .pfc file', (t) => {
      const { dir, out } = setup(t)
      const bogus = path.join(dir, 'bogus.pfc')
      fs.writeFileSync(bogus, 'definitely not a point cloud, just text')
      const res = pack(bogus, '-o', out)
      assert.equal(res.code, 1)
      assert.match(res.stderr, /bad magic/)
      assert.equal(fs.existsSync(out), false)
    })

    test('the input is truncated', (t) => {
      const { src, out } = setup(t)
      fs.truncateSync(src, fs.statSync(src).size - 3)
      const res = pack(src, '-o', out)
      assert.equal(res.code, 1)
      assert.match(res.stderr, /truncated .pfc file/)
      assert.equal(fs.existsSync(out), false)
    })

    test('quantizing a cloud whose stride is not 7', (t) => {
      const { dir, out } = setup(t)
      const odd = path.join(dir, 'odd.pfc')
      writePfc(odd, { count: 3, stride: 4, bbox: { min: [0, 0, 0], max: [1, 1, 1] }, data: new Float32Array(12) })
      const res = pack(odd, '-o', out)
      assert.equal(res.code, 1)
      assert.match(res.stderr, /can only quantize stride 7 clouds, this one has stride 4; pass --float/)
      assert.equal(fs.existsSync(out), false)
    })
  })

  test('a cloud whose stride is not 7 still thins with --float', (t) => {
    const { dir, out } = setup(t)
    const odd = path.join(dir, 'odd.pfc')
    const data = Float32Array.from({ length: 12 }, (_, i) => i)
    writePfc(odd, { count: 3, stride: 4, bbox: { min: [0, 0, 0], max: [1, 1, 1] }, data })
    assert.equal(pack(odd, '-o', out, '--float', '--target', '2').code, 0)
    const packed = readPfc(out)
    assert.equal(packed.stride, 4)
    assert.deepEqual(Array.from(packed.data), [0, 1, 2, 3, 4, 5, 6, 7])
  })
})
