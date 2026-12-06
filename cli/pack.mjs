#!/usr/bin/env node
// Repacks an existing .pfc: quantizes it and optionally thins it, no FBX needed.
//
//   cloud-dots-pack <in.pfc> -o <out.pfc> [options]
//
//   -o, --out <file>   output path (required; may be the input file)
//   --keep <f>         keep this fraction of points, 0-1 (same as the
//                      runtime `density` option, so preview it there first)
//   --target <n>       keep this many points instead of a fraction
//   --float            write full precision float32 instead of quantized

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { decodeCloud, encodeCloud } from '../src/format.js'

function fail(msg) {
  console.error(`cloud-dots-pack: ${msg}`)
  process.exit(1)
}

const argv = process.argv.slice(2)
const args = { _: [] }
for (let i = 0; i < argv.length; i++) {
  const a = argv[i]
  if (a === '-o' || a === '--out') args.out = argv[++i]
  else if (a === '--keep') args.keep = +argv[++i]
  else if (a === '--target') args.target = +argv[++i]
  else if (a === '--float') args.float = true
  else if (a === '-h' || a === '--help') { console.log(fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').slice(1, 11).map(l => l.replace(/^\/\/ ?/, '')).join('\n')); process.exit(0) }
  else if (a.startsWith('-')) fail(`unknown option ${a}`)
  else args._.push(a)
}

const INPUT = args._[0]
if (!INPUT || !args.out) fail('usage: cloud-dots-pack <in.pfc> -o <out.pfc> [--keep 0.6 | --target 200000] [--float]')
if (!fs.existsSync(INPUT)) fail(`input not found: ${INPUT}`)
if (args.keep !== undefined && args.target !== undefined) fail('pass --keep or --target, not both')
if (args.keep !== undefined && !(args.keep > 0 && args.keep <= 1)) fail('--keep must be greater than 0 and at most 1')
if (args.target !== undefined && !(Number.isInteger(args.target) && args.target > 0)) fail('--target must be a positive whole number')

const raw = fs.readFileSync(INPUT)
let cloud
try {
  cloud = decodeCloud(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength))
} catch (e) {
  fail(e.message)
}
const { stride, bbox } = cloud

// Points are stored in random sampling order, so the first N are a uniform
// thinning: exactly what `density` draws at runtime (it floors the same way).
let count = cloud.count
if (args.keep !== undefined) count = Math.floor(cloud.count * args.keep)
if (args.target !== undefined) count = Math.min(cloud.count, args.target)
if (count < 1) fail('that would keep no points')

const quantize = !args.float
if (quantize && stride !== 7) fail(`can only quantize stride 7 clouds, this one has stride ${stride}; pass --float`)

// bbox is kept as is even when thinning: the renderer centers on it, so the
// cloud stays exactly where it was.
const encoded = encodeCloud(
  { count, stride, bbox, data: cloud.data.subarray(0, count * stride) },
  { quantize }
)
fs.mkdirSync(path.dirname(path.resolve(args.out)), { recursive: true })
fs.writeFileSync(args.out, Buffer.from(encoded))
const mb = (n) => (n / 1e6).toFixed(1)
console.log(
  `${INPUT}: ${cloud.count} points, ${mb(raw.byteLength)} MB -> ` +
  `${args.out}: ${count} points, ${mb(encoded.byteLength)} MB (${quantize ? 'quantized' : 'float32'})`
)
