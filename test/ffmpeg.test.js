import test from 'node:test'
import assert from 'node:assert/strict'
import childProcess from 'child_process'
import fs from 'fs/promises'
import os from 'os'
import path from 'path'
import { SR, chordTrack, clickTrack, drumTrack, wavBytes } from './synth.js'
import { analyzeSongFolder, decodeMono, readAnalysis } from '../main-src/audio/analyze.js'
import { buildMixdownArgs } from '../main-src/audio/mixdown.js'
import { buildDrumMidi, countHits, DRUM_SAMPLE_RATE, transcribeDrums } from '../main-src/audio/drums.js'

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

test('silence detection tells a silent file from a real one', { skip: !hasFfmpeg }, async () => {
  const { measurePeakDb, allSilent, parseMaxVolume } = await import('../main-src/audio/levels.js')
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'as-levels-'))
  const loud = path.join(dir, 'loud.wav')
  const quiet = path.join(dir, 'quiet.wav')
  const tone = new Float32Array(SR)
  for (let i = 0; i < SR; i++) tone[i] = 0.5 * Math.sin((2 * Math.PI * 440 * i) / SR)
  await fs.writeFile(loud, wavBytes(tone))
  await fs.writeFile(quiet, wavBytes(new Float32Array(SR)))
  const peak = await measurePeakDb(loud)
  assert.ok(peak > -8 && peak < -4, `peak ${peak}`)
  assert.equal(await allSilent([quiet]), true)
  assert.equal(await allSilent([quiet, loud]), false)
  assert.equal(parseMaxVolume('max_volume: -inf dB'), -Infinity)
  await fs.rm(dir, { recursive: true, force: true })
})

test('drums to MIDI from a 44.1 kHz WAV decoded the way the app does it', { skip: !hasFfmpeg }, async () => {
  const { signal, truth } = drumTrack({ bpm: 120, bars: 4, sr: 44100 })
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'audio-slice-test-'))
  const file = path.join(dir, 'Test Song - drums.wav')
  await fs.writeFile(file, wavBytes(signal, 44100))
  const decoded = await decodeMono(file, { sampleRate: DRUM_SAMPLE_RATE })
  const counts = countHits(transcribeDrums(decoded, DRUM_SAMPLE_RATE))
  const want = countHits(truth)
  assert.equal(counts.kick, want.kick)
  assert.equal(counts.snare, want.snare)
  // Hi-hats played on a snare hit are left out.
  assert.ok(counts.hihat >= want.hihat - 8 && counts.hihat <= want.hihat, JSON.stringify(counts))
  const midi = buildDrumMidi(transcribeDrums(decoded, DRUM_SAMPLE_RATE), { bpm: 120 })
  assert.equal(midi.subarray(0, 4).toString('latin1'), 'MThd')
})
