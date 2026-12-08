import test from 'node:test'
import assert from 'node:assert/strict'
import childProcess from 'child_process'
import fs from 'fs/promises'
import os from 'os'
import path from 'path'
import { SR, chordTrack, clickTrack, wavBytes } from './synth.js'
import { analyzeSongFolder, decodeMono, readAnalysis } from '../main-src/audio/analyze.js'
import { buildMixdownArgs } from '../main-src/audio/mixdown.js'

const hasFfmpeg = childProcess.spawnSync('ffmpeg', ['-version']).status === 0

async function makeSongFolder() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'audio-slice-test-'))
  const played = []
  for (let i = 0; i < 3; i++) {
    played.push(['Em', 2], ['C', 2], ['G', 2], ['D', 2])
  }
  const harmony = chordTrack(played)
  const drums = clickTrack(128, 24)
  const vocals = new Float32Array(drums.length)
  for (let i = 0; i < vocals.length; i++) {
    vocals[i] = 0.1 * Math.sin((2 * Math.PI * 659 * i) / SR)
  }
  await fs.writeFile(path.join(dir, 'Test Song - drums.wav'), wavBytes(drums))
  await fs.writeFile(path.join(dir, 'Test Song - guitar.wav'), wavBytes(harmony))
  await fs.writeFile(path.join(dir, 'Test Song - vocals.wav'), wavBytes(vocals))
  await fs.writeFile(path.join(dir, 'Test Song - instrumental.wav'), wavBytes(drums))
  return { dir, drums, harmony, vocals }
}

test('analyzes a song folder and writes analysis.json and chords.txt', { skip: !hasFfmpeg }, async () => {
  const { dir } = await makeSongFolder()
  const analysis = await analyzeSongFolder(dir, { title: 'Test Song' })
  assert.deepEqual(analysis.sources, { tempo: ['drums'], harmony: ['guitar'] })
  assert.ok(Math.abs(analysis.tempo.bpm - 128) <= 1, `tempo ${analysis.tempo.bpm}`)
  assert.ok(['E minor', 'G major'].includes(analysis.key.name), analysis.key.name)
  const saved = await readAnalysis(dir)
  assert.equal(saved.key.name, analysis.key.name)
  const sheet = await fs.readFile(path.join(dir, 'chords.txt'), 'utf8')
  assert.match(sheet, /^Test Song\nKey: /)
  assert.match(sheet, /Em\n/)
})

test('ffmpeg mixdown without vocals equals drums plus guitar', { skip: !hasFfmpeg }, async () => {
  const { dir, drums, harmony } = await makeSongFolder()
  const out = path.join(dir, 'mix.wav')
  const args = buildMixdownArgs(
    [path.join(dir, 'Test Song - drums.wav'), path.join(dir, 'Test Song - guitar.wav')],
    out,
    'wav'
  )
  const run = childProcess.spawnSync('ffmpeg', ['-v', 'error', ...args])
  assert.equal(run.status, 0, run.stderr.toString())
  const mixed = await decodeMono(out)
  let err = 0
  for (let i = 1000; i < 50000; i++) {
    err = Math.max(err, Math.abs(mixed[i] - (drums[i] + harmony[i])))
  }
  assert.ok(err < 0.01, `max difference ${err}`)
})
