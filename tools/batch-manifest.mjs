#!/usr/bin/env node
/**
 * Create a v1.5 batch approval manifest. This never approves anything.
 *
 * Input JSON:
 * {
 *   "batchId": "ga-20261115-001",
 *   "host": "0.2.2-rc.3",
 *   "items": [{ "slug": "...", "recipe": "...", "spec": {...}, "securityReport": {...} }]
 * }
 *
 * Output: batch manifest with per-item specHash/securityHash and manifestHash.
 */
import { writeFileSync, mkdirSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { createBatchManifest } from '../lib/approval.js'

const argv = process.argv.slice(2)
const input = argv[0] ?? '/tmp/batch-input.json'
const out = resolve(argv[1] ?? '/tmp/batch-manifest.json')
const { readFileSync } = await import('node:fs')
const payload = JSON.parse(readFileSync(input, 'utf8'))
const manifest = createBatchManifest(payload)
mkdirSync(dirname(out), { recursive: true })
writeFileSync(out, JSON.stringify(manifest, null, 2))
console.log(
  JSON.stringify(
    { batchId: manifest.batchId, entries: manifest.entries.length, manifestHash: manifest.manifestHash },
    null,
    2
  )
)
