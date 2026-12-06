// The .pfc ("particle face cloud") single-file binary format.
//
// Header (little-endian, both versions):
//   bytes  0-3   magic "PFC1"
//   bytes  4-7   uint32  format version (1 = float32, 2 = quantized)
//   bytes  8-11  uint32  point count
//   bytes 12-15  uint32  stride (floats per point once decoded; 7 = x,y,z,brightness,nx,ny,nz)
//   bytes 16-39  float32[6] bbox: minX,minY,minZ,maxX,maxY,maxZ
//
// Version 1 body:
//   float32[count*stride] point data, interleaved per point
//
// Version 2 body (stride must be 7), one block per attribute:
//   uint16[count*3]  x,y,z mapped linearly from the bbox to 0..65535
//   uint8[count]     brightness * 255
//   uint8[count*2]   normal, octahedral encoded, each component mapped to 0..254
//                    (odd range so 0 and the axes land exactly on a value)
//
// Version 2 is ~3x smaller and decodes back to the same float32 layout, so the
// renderer never sees the difference. Position error is at most bbox / 131070
// per axis (well under a dot's size); normals are within about a degree.

const MAGIC = 0x31434650 // "PFC1" read as LE uint32
const HEADER_BYTES = 40
const POS_MAX = 65535
const BYTE_MAX = 255
const NORM_MAX = 254

export function encodeCloud({ count, stride, bbox, data }, { quantize = false } = {}) {
  if (quantize && stride !== 7) {
    throw new Error(`cloud-dots: quantized .pfc needs stride 7, got ${stride}`)
  }
  const bodyBytes = quantize ? count * 9 : count * stride * 4
  const buf = new ArrayBuffer(HEADER_BYTES + bodyBytes)
  const view = new DataView(buf)
  view.setUint32(0, MAGIC, true)
  view.setUint32(4, quantize ? 2 : 1, true)
  view.setUint32(8, count, true)
  view.setUint32(12, stride, true)
  const flat = [...bbox.min, ...bbox.max]
  for (let i = 0; i < 6; i++) view.setFloat32(16 + i * 4, flat[i], true)
  if (quantize) quantizeInto(buf, count, readBbox(view), data)
  else new Float32Array(buf, HEADER_BYTES).set(data)
  return buf
}

export function decodeCloud(buf) {
  const view = new DataView(buf)
  if (buf.byteLength < HEADER_BYTES || view.getUint32(0, true) !== MAGIC) {
    throw new Error('cloud-dots: not a .pfc file (bad magic)')
  }
  const version = view.getUint32(4, true)
  if (version !== 1 && version !== 2) {
    throw new Error(`cloud-dots: unsupported .pfc version ${version}`)
  }
  const count = view.getUint32(8, true)
  const stride = view.getUint32(12, true)
  const bbox = readBbox(view)
  if (version === 2 && stride !== 7) {
    throw new Error(`cloud-dots: quantized .pfc needs stride 7, got ${stride}`)
  }
  const expected = HEADER_BYTES + (version === 2 ? count * 9 : count * stride * 4)
  if (buf.byteLength < expected) {
    throw new Error(`cloud-dots: truncated .pfc file (${buf.byteLength} < ${expected} bytes)`)
  }
  const data = version === 2
    ? dequantize(buf, count, bbox)
    : new Float32Array(buf, HEADER_BYTES, count * stride)
  return { count, stride, bbox, data }
}

function readBbox(view) {
  const b = []
  for (let i = 0; i < 6; i++) b.push(view.getFloat32(16 + i * 4, true))
  return { min: b.slice(0, 3), max: b.slice(3) }
}

// Block offsets inside a version 2 file. 40 is even, so the uint16 block is aligned.
function blocks(buf, count) {
  const posOff = HEADER_BYTES
  const brightOff = posOff + count * 6
  const normOff = brightOff + count
  return {
    pos: new Uint16Array(buf, posOff, count * 3),
    bright: new Uint8Array(buf, brightOff, count),
    norm: new Uint8Array(buf, normOff, count * 2),
  }
}

// Quantize against the bbox as stored in the header (float32), so encode and
// decode use exactly the same numbers.
function quantizeInto(buf, count, bbox, data) {
  const { pos, bright, norm } = blocks(buf, count)
  const min = bbox.min
  const scale = [0, 1, 2].map((k) => {
    const ext = bbox.max[k] - min[k]
    return ext > 0 ? POS_MAX / ext : 0
  })
  for (let i = 0; i < count; i++) {
    const o = i * 7
    for (let k = 0; k < 3; k++) {
      const q = Math.round((data[o + k] - min[k]) * scale[k])
      pos[i * 3 + k] = q < 0 ? 0 : q > POS_MAX ? POS_MAX : q
    }
    const b = Math.round(data[o + 3] * BYTE_MAX)
    bright[i] = b < 0 ? 0 : b > BYTE_MAX ? BYTE_MAX : b
    // octahedral normal: project onto the L1 unit sphere, fold the lower half
    let nx = data[o + 4], ny = data[o + 5]
    const nz = data[o + 6]
    const l1 = Math.abs(nx) + Math.abs(ny) + Math.abs(nz) || 1
    nx /= l1
    ny /= l1
    if (nz < 0) {
      const fx = (1 - Math.abs(ny)) * (nx < 0 ? -1 : 1)
      const fy = (1 - Math.abs(nx)) * (ny < 0 ? -1 : 1)
      nx = fx
      ny = fy
    }
    norm[i * 2] = Math.round((nx * 0.5 + 0.5) * NORM_MAX)
    norm[i * 2 + 1] = Math.round((ny * 0.5 + 0.5) * NORM_MAX)
  }
}

function dequantize(buf, count, bbox) {
  const { pos, bright, norm } = blocks(buf, count)
  const out = new Float32Array(count * 7)
  const min = bbox.min
  const step = [0, 1, 2].map((k) => (bbox.max[k] - min[k]) / POS_MAX)
  for (let i = 0; i < count; i++) {
    const o = i * 7
    out[o] = min[0] + pos[i * 3] * step[0]
    out[o + 1] = min[1] + pos[i * 3 + 1] * step[1]
    out[o + 2] = min[2] + pos[i * 3 + 2] * step[2]
    out[o + 3] = bright[i] / BYTE_MAX
    let x = (norm[i * 2] / NORM_MAX) * 2 - 1
    let y = (norm[i * 2 + 1] / NORM_MAX) * 2 - 1
    const z = 1 - Math.abs(x) - Math.abs(y)
    if (z < 0) {
      const fx = (1 - Math.abs(y)) * (x < 0 ? -1 : 1)
      const fy = (1 - Math.abs(x)) * (y < 0 ? -1 : 1)
      x = fx
      y = fy
    }
    const len = Math.hypot(x, y, z) || 1
    out[o + 4] = x / len
    out[o + 5] = y / len
    out[o + 6] = z / len
  }
  return out
}

export async function loadCloud(url, onProgress) {
  const res = await fetch(url)
  if (!res.ok) throw new Error(`cloud-dots: failed to fetch ${url} (${res.status})`)
  if (!onProgress || !res.body) {
    return decodeCloud(await res.arrayBuffer())
  }
  const total = +res.headers.get('content-length') || 0
  const reader = res.body.getReader()
  const chunks = []
  let received = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    chunks.push(value)
    received += value.length
    if (total) onProgress(Math.min(1, received / total))
  }
  const buf = new Uint8Array(received)
  let off = 0
  for (const c of chunks) {
    buf.set(c, off)
    off += c.length
  }
  onProgress(1)
  return decodeCloud(buf.buffer)
}
