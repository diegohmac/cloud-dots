import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { encodeCloud, decodeCloud, loadCloud } from '../src/format.js'
import { makeCloud, angleDeg } from './helpers.js'

const HEADER = 40
const POS_STEPS = 65535

function header(buf) {
  const v = new DataView(buf)
  return {
    magic: v.getUint32(0, true),
    version: v.getUint32(4, true),
    count: v.getUint32(8, true),
    stride: v.getUint32(12, true),
  }
}

function point(cloud, i) {
  const o = i * cloud.stride
  return Array.from(cloud.data.subarray(o, o + cloud.stride))
}

describe('float32 (version 1)', () => {
  test('round trips bit for bit', () => {
    const cloud = makeCloud(500)
    const buf = encodeCloud(cloud)
    assert.equal(buf.byteLength, HEADER + 500 * 7 * 4)
    assert.deepEqual(header(buf), { magic: 0x31434650, version: 1, count: 500, stride: 7 })
    const out = decodeCloud(buf)
    assert.equal(out.count, 500)
    assert.equal(out.stride, 7)
    assert.deepEqual(out.data, cloud.data)
    assert.deepEqual(out.bbox.min, cloud.bbox.min.map(Math.fround))
    assert.deepEqual(out.bbox.max, cloud.bbox.max.map(Math.fround))
  })

  test('is the default when no options are given', () => {
    assert.equal(header(encodeCloud(makeCloud(3))).version, 1)
    assert.equal(header(encodeCloud(makeCloud(3), { quantize: false })).version, 1)
  })

  test('keeps strides other than 7', () => {
    const data = new Float32Array([1, 2, 3, 4, 5, 6, 7, 8])
    const out = decodeCloud(encodeCloud({ count: 2, stride: 4, bbox: { min: [0, 0, 0], max: [1, 1, 1] }, data }))
    assert.equal(out.stride, 4)
    assert.deepEqual(Array.from(out.data), Array.from(data))
  })
})

describe('quantized (version 2)', () => {
  test('writes version 2 at 9 bytes per point', () => {
    const buf = encodeCloud(makeCloud(1000), { quantize: true })
    assert.equal(buf.byteLength, HEADER + 1000 * 9)
    assert.deepEqual(header(buf), { magic: 0x31434650, version: 2, count: 1000, stride: 7 })
  })

  test('decodes to stride 7 float32 data within the documented error', () => {
    const cloud = makeCloud(5000, { seed: 7 })
    const out = decodeCloud(encodeCloud(cloud, { quantize: true }))
    assert.equal(out.count, 5000)
    assert.equal(out.stride, 7)
    assert.ok(out.data instanceof Float32Array)
    assert.equal(out.data.length, 5000 * 7)

    const ext = [0, 1, 2].map((k) => cloud.bbox.max[k] - cloud.bbox.min[k])
    for (let i = 0; i < cloud.count; i++) {
      const a = point(cloud, i)
      const b = point(out, i)
      for (let k = 0; k < 3; k++) {
        // half a quantization step, plus float32 slack
        assert.ok(Math.abs(a[k] - b[k]) <= ext[k] / (2 * POS_STEPS) + 1e-6, `pos ${i}.${k}`)
      }
      assert.ok(Math.abs(a[3] - b[3]) <= 0.5 / 255 + 1e-6, `brightness ${i}`)
      assert.ok(angleDeg(a.slice(4), b.slice(4)) < 1.2, `normal ${i}`)
      assert.ok(Math.abs(Math.hypot(b[4], b[5], b[6]) - 1) < 1e-6, `unit normal ${i}`)
    }
  })

  test('keeps the bbox exactly as float32, so centering does not move', () => {
    const cloud = makeCloud(10)
    const out = decodeCloud(encodeCloud(cloud, { quantize: true }))
    assert.deepEqual(out.bbox.min, cloud.bbox.min.map(Math.fround))
    assert.deepEqual(out.bbox.max, cloud.bbox.max.map(Math.fround))
  })

  test('points on the bbox corners decode exactly onto them', () => {
    const bbox = { min: [-1.25, 0.5, -3], max: [2, 4.75, 1] }
    const data = new Float32Array([
      ...bbox.min, 0, 0, 0, 1,
      ...bbox.max, 1, 0, 0, 1,
    ])
    const out = decodeCloud(encodeCloud({ count: 2, stride: 7, bbox, data }, { quantize: true }))
    assert.deepEqual(point(out, 0).slice(0, 4), [...bbox.min, 0])
    assert.deepEqual(point(out, 1).slice(0, 4), [...bbox.max, 1])
  })

  test('clamps points and brightness outside their range instead of wrapping', () => {
    const bbox = { min: [0, 0, 0], max: [1, 1, 1] }
    const data = new Float32Array([
      -0.5, 2, 0.5, 1.7, 0, 1, 0,
      1.5, -1, 0.5, -0.3, 0, 1, 0,
    ])
    const out = decodeCloud(encodeCloud({ count: 2, stride: 7, bbox, data }, { quantize: true }))
    assert.deepEqual(point(out, 0).slice(0, 4), [0, 1, 0.5000076293945312, 1])
    assert.deepEqual(point(out, 1).slice(0, 4), [1, 0, 0.5000076293945312, 0])
  })

  test('handles a flat bbox axis without NaN', () => {
    // a plane in z = 0.25: the z extent is zero
    const bbox = { min: [0, 0, 0.25], max: [1, 1, 0.25] }
    const data = new Float32Array([0.3, 0.6, 0.25, 0.5, 0, 0, 1])
    const out = decodeCloud(encodeCloud({ count: 1, stride: 7, bbox, data }, { quantize: true }))
    const p = point(out, 0)
    assert.ok(p.every(Number.isFinite), `got ${p}`)
    assert.equal(p[2], 0.25)
    assert.ok(Math.abs(p[0] - 0.3) < 1e-5 && Math.abs(p[1] - 0.6) < 1e-5)
  })

  test('encodes normals in every octant, on the poles and along each axis', () => {
    const normals = [
      [0, 0, 1], [0, 0, -1], [1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0],
    ]
    for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) {
      normals.push([sx * 0.3, sy * 0.5, sz * 0.81])
      normals.push([sx * 0.9, sy * 0.1, sz * 0.42])
    }
    const data = new Float32Array(normals.length * 7)
    normals.forEach((n, i) => {
      const l = Math.hypot(...n)
      data.set([0.5, 0.5, 0.5, 0.5, n[0] / l, n[1] / l, n[2] / l], i * 7)
    })
    const bbox = { min: [0, 0, 0], max: [1, 1, 1] }
    const out = decodeCloud(encodeCloud({ count: normals.length, stride: 7, bbox, data }, { quantize: true }))
    normals.forEach((n, i) => {
      const got = point(out, i).slice(4)
      assert.ok(angleDeg(n, got) < 1.2, `normal ${n} decoded as ${got}`)
    })
    // the poles and axes land exactly
    for (let i = 0; i < 6; i++) {
      assert.deepEqual(point(out, i).slice(4).map((v) => Math.round(v * 1e6) / 1e6 + 0), normals[i])
    }
  })

  test('requantizing a decoded file keeps positions and brightness exactly', () => {
    const once = decodeCloud(encodeCloud(makeCloud(2000, { seed: 3 }), { quantize: true }))
    const twice = decodeCloud(encodeCloud(once, { quantize: true }))
    for (let i = 0; i < once.count; i++) {
      assert.deepEqual(point(twice, i).slice(0, 4), point(once, i).slice(0, 4))
      assert.ok(angleDeg(point(once, i).slice(4), point(twice, i).slice(4)) < 0.1)
    }
  })

  test('encodes only the first count points of a longer array', () => {
    const cloud = makeCloud(10)
    const out = decodeCloud(encodeCloud({ ...cloud, count: 4 }, { quantize: true }))
    assert.equal(out.count, 4)
    assert.equal(out.data.length, 4 * 7)
  })

  test('handles an empty cloud', () => {
    const out = decodeCloud(encodeCloud({ ...makeCloud(0) }, { quantize: true }))
    assert.equal(out.count, 0)
    assert.equal(out.data.length, 0)
  })

  test('refuses to quantize a stride other than 7', () => {
    const cloud = { count: 1, stride: 4, bbox: { min: [0, 0, 0], max: [1, 1, 1] }, data: new Float32Array(4) }
    assert.throws(() => encodeCloud(cloud, { quantize: true }), /needs stride 7, got 4/)
  })
})

describe('decodeCloud rejects bad input', () => {
  test('wrong magic', () => {
    const buf = encodeCloud(makeCloud(2))
    new DataView(buf).setUint32(0, 0x12345678, true)
    assert.throws(() => decodeCloud(buf), /bad magic/)
  })

  test('a buffer shorter than the header', () => {
    assert.throws(() => decodeCloud(new ArrayBuffer(12)), /bad magic/)
  })

  test('an unknown version', () => {
    const buf = encodeCloud(makeCloud(2))
    new DataView(buf).setUint32(4, 3, true)
    assert.throws(() => decodeCloud(buf), /unsupported .pfc version 3/)
  })

  test('a truncated float32 file', () => {
    const buf = encodeCloud(makeCloud(5)).slice(0, -1)
    assert.throws(() => decodeCloud(buf), /truncated .pfc file \(179 < 180 bytes\)/)
  })

  test('a truncated quantized file', () => {
    const buf = encodeCloud(makeCloud(5), { quantize: true }).slice(0, -1)
    assert.throws(() => decodeCloud(buf), /truncated .pfc file \(84 < 85 bytes\)/)
  })

  test('a quantized file that claims a stride other than 7', () => {
    const buf = encodeCloud(makeCloud(5), { quantize: true })
    new DataView(buf).setUint32(12, 8, true)
    assert.throws(() => decodeCloud(buf), /needs stride 7, got 8/)
  })
})

describe('loadCloud', () => {
  // A fake fetch that serves `bytes` in chunks of the given sizes.
  function serve(bytes, { chunks = [bytes.length], status = 200, length = true, body = true } = {}) {
    return async () => {
      const parts = []
      let off = 0
      for (const n of chunks) {
        parts.push(bytes.slice(off, off + n))
        off += n
      }
      if (off < bytes.length) parts.push(bytes.slice(off))
      return {
        ok: status >= 200 && status < 300,
        status,
        headers: { get: (h) => (h === 'content-length' && length ? String(bytes.length) : null) },
        arrayBuffer: async () => bytes.slice().buffer,
        body: body
          ? { getReader: () => ({ read: async () => (parts.length ? { done: false, value: parts.shift() } : { done: true }) }) }
          : null,
      }
    }
  }

  function withFetch(t, fake) {
    const real = globalThis.fetch
    globalThis.fetch = fake
    t.after(() => { globalThis.fetch = real })
  }

  for (const quantize of [false, true]) {
    const label = quantize ? 'quantized' : 'float32'

    test(`loads a ${label} file without progress`, async (t) => {
      const cloud = makeCloud(50)
      const bytes = new Uint8Array(encodeCloud(cloud, { quantize }))
      withFetch(t, serve(bytes))
      const out = await loadCloud('/x.pfc')
      assert.deepEqual(out, decodeCloud(bytes.slice().buffer))
    })

    test(`streams a ${label} file in odd sized chunks and reports progress`, async (t) => {
      const cloud = makeCloud(50)
      const bytes = new Uint8Array(encodeCloud(cloud, { quantize }))
      withFetch(t, serve(bytes, { chunks: [7, 1, 33, 101] }))
      const seen = []
      const out = await loadCloud('/x.pfc', (p) => seen.push(p))
      assert.deepEqual(out, decodeCloud(bytes.slice().buffer))
      assert.equal(seen.at(-1), 1)
      assert.ok(seen.length > 2, 'reported progress along the way')
      for (let i = 1; i < seen.length; i++) assert.ok(seen[i] >= seen[i - 1], 'progress never goes back')
    })
  }

  test('only reports completion when content-length is missing', async (t) => {
    const bytes = new Uint8Array(encodeCloud(makeCloud(20), { quantize: true }))
    withFetch(t, serve(bytes, { chunks: [10, 10, 10], length: false }))
    const seen = []
    await loadCloud('/x.pfc', (p) => seen.push(p))
    assert.deepEqual(seen, [1])
  })

  test('falls back to arrayBuffer when there is no body stream', async (t) => {
    const bytes = new Uint8Array(encodeCloud(makeCloud(20), { quantize: true }))
    withFetch(t, serve(bytes, { body: false }))
    const out = await loadCloud('/x.pfc', () => {})
    assert.equal(out.count, 20)
  })

  test('throws on an HTTP error', async (t) => {
    withFetch(t, serve(new Uint8Array(0), { status: 404 }))
    await assert.rejects(loadCloud('/missing.pfc'), /failed to fetch \/missing.pfc \(404\)/)
  })
})
