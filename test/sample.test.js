import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { poissonFilter } from '../src/sample.js'
import { rng } from './helpers.js'

function randomCandidates(n, stride, seed = 5) {
  const rand = rng(seed)
  const out = []
  for (let i = 0; i < n; i++) {
    out.push(rand(), rand(), rand())
    for (let s = 3; s < stride; s++) out.push(i * 10 + s) // tag extra fields with the index
  }
  return out
}

describe('poissonFilter', () => {
  test('keeps no two points closer than the minimum distance', () => {
    const minDist = 0.08
    const kept = poissonFilter(randomCandidates(5000, 3), 3, minDist)
    const n = kept.length / 3
    assert.ok(n > 100)
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const d = Math.hypot(kept[i * 3] - kept[j * 3], kept[i * 3 + 1] - kept[j * 3 + 1], kept[i * 3 + 2] - kept[j * 3 + 2])
        assert.ok(d >= minDist, `${i} and ${j} are ${d} apart`)
      }
    }
  })

  test('fills the space: every dropped candidate sits near a kept point', () => {
    const minDist = 0.1
    const cand = randomCandidates(3000, 3, 9)
    const kept = poissonFilter(cand, 3, minDist)
    for (let i = 0; i < cand.length; i += 3) {
      let near = false
      for (let j = 0; j < kept.length && !near; j += 3) {
        near = Math.hypot(cand[i] - kept[j], cand[i + 1] - kept[j + 1], cand[i + 2] - kept[j + 2]) < minDist
      }
      assert.ok(near, `candidate ${i / 3} was dropped with nothing nearby`)
    }
  })

  test('keeps whole points in sampling order, extra fields included', () => {
    const stride = 7
    const cand = randomCandidates(2000, stride)
    const kept = poissonFilter(cand, stride, 0.05)
    assert.equal(kept.length % stride, 0)
    let last = -1
    for (let i = 0; i < kept.length; i += stride) {
      const index = (kept[i + 3] - 3) / 10
      assert.ok(Number.isInteger(index) && index > last, 'order preserved')
      for (let s = 0; s < stride; s++) assert.equal(kept[i + s], cand[index * stride + s])
      last = index
    }
    // the very first candidate always survives
    assert.deepEqual(kept.slice(0, stride), cand.slice(0, stride))
  })

  test('passes sparse points through untouched', () => {
    const cand = [0, 0, 0, 1, 0, 0, 0, 1, 0, -1, -1, -1]
    assert.deepEqual(poissonFilter(cand, 3, 0.5), cand)
  })

  test('drops exact duplicates', () => {
    assert.deepEqual(poissonFilter([0.2, 0.2, 0.2, 0.2, 0.2, 0.2], 3, 0.01), [0.2, 0.2, 0.2])
  })

  test('works across negative coordinates and cell borders', () => {
    // just either side of the x = 0 cell boundary, closer than minDist
    assert.deepEqual(poissonFilter([-0.001, 0, 0, 0.001, 0, 0], 3, 0.1), [-0.001, 0, 0])
  })
})
