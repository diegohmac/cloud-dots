import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { ParticleFace, buildGeometry } from '../src/core.js'
import { encodeCloud, decodeCloud } from '../src/format.js'
import { makeCloud } from './helpers.js'

describe('buildGeometry', () => {
  for (const quantize of [false, true]) {
    test(`maps a ${quantize ? 'quantized' : 'float32'} cloud onto position, brightness and normal`, () => {
      const cloud = decodeCloud(encodeCloud(makeCloud(20), { quantize }))
      const geo = buildGeometry(cloud)
      const pos = geo.getAttribute('position')
      const bright = geo.getAttribute('aBrightness')
      const norm = geo.getAttribute('aNormal')
      assert.equal(pos.count, 20)
      for (const i of [0, 7, 19]) {
        const o = i * 7
        assert.deepEqual([pos.getX(i), pos.getY(i), pos.getZ(i)], Array.from(cloud.data.subarray(o, o + 3)))
        assert.equal(bright.getX(i), cloud.data[o + 3])
        assert.deepEqual([norm.getX(i), norm.getY(i), norm.getZ(i)], Array.from(cloud.data.subarray(o + 4, o + 7)))
      }
    })
  }
})

describe('ParticleFace', () => {
  test('draws floor(count * density) points, the same cut cloud-dots-pack --keep makes', () => {
    const face = new ParticleFace(makeCloud(1001), { assemble: 0 })
    assert.equal(face.points.geometry.drawRange.count, 1001)
    for (const density of [0.6, 0.333, 0.5, 1]) {
      face.set({ density })
      assert.equal(face.points.geometry.drawRange.count, Math.floor(1001 * density))
      assert.equal(face.points.geometry.drawRange.start, 0)
    }
  })

  test('centers on the bbox, so a thinned file with the same bbox sits in the same place', () => {
    const full = makeCloud(100, { bbox: { min: [1, 2, 3], max: [3, 6, 5] } })
    const thinned = { ...full, count: 10, data: full.data.subarray(0, 70) }
    const a = new ParticleFace(full, { assemble: 0, offset: [0.1, 0, 0] })
    const b = new ParticleFace(thinned, { assemble: 0, offset: [0.1, 0, 0] })
    assert.deepEqual(a.points.position.toArray(), [-1.9, -4, -4])
    assert.deepEqual(b.points.position.toArray(), a.points.position.toArray())
  })

  test('setCloud swaps to a quantized cloud and keeps density', () => {
    const face = new ParticleFace(makeCloud(50), { assemble: 0, density: 0.5 })
    face.setCloud(decodeCloud(encodeCloud(makeCloud(200), { quantize: true })))
    assert.equal(face.points.geometry.drawRange.count, 100)
  })
})
