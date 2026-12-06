import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { decodeCloud, encodeCloud } from '../src/format.js'

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
export const FIXTURES = path.join(ROOT, 'test', 'fixtures')

export function rng(seed = 1) {
  return () => {
    seed = (seed * 1664525 + 1013904223) >>> 0
    return seed / 4294967296
  }
}

/** A random stride 7 cloud inside `bbox`, with unit normals and brightness in 0..1. */
export function makeCloud(count, { seed = 1, bbox = { min: [-0.3, -0.5, -0.4], max: [0.3, 0.5, 0.4] } } = {}) {
  const rand = rng(seed)
  const data = new Float32Array(count * 7)
  for (let i = 0; i < count; i++) {
    const o = i * 7
    for (let k = 0; k < 3; k++) data[o + k] = bbox.min[k] + rand() * (bbox.max[k] - bbox.min[k])
    data[o + 3] = rand()
    const nx = rand() * 2 - 1, ny = rand() * 2 - 1, nz = rand() * 2 - 1
    const l = Math.hypot(nx, ny, nz) || 1
    data[o + 4] = nx / l
    data[o + 5] = ny / l
    data[o + 6] = nz / l
  }
  return { count, stride: 7, bbox: { min: [...bbox.min], max: [...bbox.max] }, data }
}

/** Decode a Node Buffer (which may sit at an odd offset in a shared pool). */
export function decodeBuffer(buf) {
  return decodeCloud(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength))
}

export function readPfc(file) {
  return decodeBuffer(fs.readFileSync(file))
}

export function writePfc(file, cloud, opts) {
  fs.writeFileSync(file, Buffer.from(encodeCloud(cloud, opts)))
}

export function versionOf(file) {
  return fs.readFileSync(file).readUint32LE(4)
}

export function tmpDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cloud-dots-test-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

export function runCli(name, args) {
  const res = spawnSync(process.execPath, [path.join(ROOT, 'cli', name), ...args], { encoding: 'utf8' })
  return { code: res.status, stdout: res.stdout, stderr: res.stderr }
}

/** Angle in degrees between two vectors. */
export function angleDeg(a, b) {
  const d = (a[0] * b[0] + a[1] * b[1] + a[2] * b[2]) / (Math.hypot(...a) * Math.hypot(...b))
  return (Math.acos(Math.min(1, Math.max(-1, d))) * 180) / Math.PI
}

/** Writes a JPEG whose luminance is `lum(u, v)` (0..1) at each pixel. */
export async function writeJpeg(file, width, height, lum) {
  const { default: jpeg } = await import('jpeg-js')
  const data = Buffer.alloc(width * height * 4)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const g = Math.round(255 * lum((x + 0.5) / width, 1 - (y + 0.5) / height))
      const i = (y * width + x) * 4
      data[i] = data[i + 1] = data[i + 2] = g
      data[i + 3] = 255
    }
  }
  fs.writeFileSync(file, jpeg.encode({ data, width, height }, 100).data)
}
