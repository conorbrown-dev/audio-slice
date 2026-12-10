import test from 'node:test'
import assert from 'node:assert/strict'
import { SR, chordTrack, clickTrack } from './synth.js'
import { detectTempo } from '../main-src/audio/tempo.js'
import { analyzeSignals, formatChordSheet } from '../main-src/audio/analyze.js'
import { findStemFiles } from '../main-src/audio/stems.js'
import { buildMixdownArgs, mixFileName } from '../main-src/audio/mixdown.js'

// Share of the song's time where the detected chord matches the one that was played.
function chordAccuracy(detected, played) {
  let t = 0
  let correct = 0
  const step = 0.05
  const total = played.reduce((s, [, d]) => s + d, 0)
  for (; t < total; t += step) {
    let acc = 0
    let truth = null
    for (const [label, d] of played) {
      if (t < acc + d) {
        truth = label
        break
      }
      acc += d
    }
    const hit = detected.find((c) => t >= c.start && t < c.end)
    if (hit && hit.chord === truth) {
      correct++
    }
  }
  return correct / Math.round(total / step)
}

for (const bpm of [92, 120, 128, 140, 165]) {
  test(`tempo: finds ${bpm} BPM from a click track`, () => {
    const result = detectTempo(clickTrack(bpm, 30), SR)
    assert.ok(Math.abs(result.bpm - bpm) <= 1, `expected ~${bpm}, got ${result.bpm}`)
  })
}

test('key and chords: G major pop progression', () => {
  const played = []
  for (let i = 0; i < 3; i++) {
    played.push(['G', 2], ['D', 2], ['Em', 2], ['C', 2])
  }
  const harmony = chordTrack(played)
  const result = analyzeSignals({ rhythm: clickTrack(100, 24), harmony })
  assert.equal(result.key.name, 'G major')
  const acc = chordAccuracy(result.chords, played)
  assert.ok(acc > 0.8, `chord accuracy ${acc}`)
})

test('key and chords: minor key with flats is spelled with flats', () => {
  const played = []
  for (let i = 0; i < 3; i++) {
    played.push(['Cm', 2], ['Ab', 2], ['Fm', 2], ['G', 2])
  }
  const result = analyzeSignals({ rhythm: clickTrack(100, 24), harmony: chordTrack(played) })
  assert.equal(result.key.name, 'C minor')
  const acc = chordAccuracy(result.chords, played)
  assert.ok(acc > 0.8, `chord accuracy ${acc}`)
})

test('chords: power chords read as 5 chords', () => {
  const played = []
  for (let i = 0; i < 3; i++) {
    played.push(['E5', 1.5], ['G5', 1.5], ['A5', 1.5], ['C5', 1.5])
  }
  const result = analyzeSignals({ rhythm: clickTrack(140, 18), harmony: chordTrack(played) })
  const acc = chordAccuracy(result.chords, played)
  assert.ok(acc > 0.7, `chord accuracy ${acc}: ${result.chords.map((c) => c.chord).join(' ')}`)
})

test('chord sheet lists key, tempo and changes', () => {
  const sheet = formatChordSheet({
    title: 'Song',
    key: { name: 'E minor', relative: 'G major' },
    tempo: { bpm: 128 },
    chords: [
      { start: 0, end: 0.5, chord: 'N' },
      { start: 0.5, end: 2, chord: 'Em' },
      { start: 62.25, end: 64, chord: 'C' },
    ],
  })
  assert.match(sheet, /Key: E minor \(relative G major\)/)
  assert.match(sheet, /Tempo: 128 BPM/)
  assert.match(sheet, /0:00\.5 {2}Em/)
  assert.match(sheet, /1:02\.3 {2}C|1:02\.2 {2}C/)
  assert.doesNotMatch(sheet, / N$/m)
})

test('stems: finds stems with or without a song-name prefix, skips mixes', () => {
  const stems = findStemFiles([
    'My Song - vocals.wav',
    'My Song - drums.wav',
    'My Song - bass.mp3',
    'My Song - bass.wav',
    'My Song - instrumental.wav',
    'My Song - mix without vocals.wav',
    'guitar.flac',
    'analysis.json',
    'other.wav',
    'piano.wav',
  ])
  assert.deepEqual(
    stems.map((s) => `${s.name}:${s.fileName}`),
    [
      'vocals:My Song - vocals.wav',
      'drums:My Song - drums.wav',
      'bass:My Song - bass.wav',
      'guitar:guitar.flac',
      'piano:piano.wav',
      'other:other.wav',
    ]
  )
})

test('mixdown: sums kept stems without normalising', () => {
  const args = buildMixdownArgs(['a.wav', 'b.wav', 'c.wav'], 'out.mp3', 'mp3')
  assert.deepEqual(args, [
    '-y', '-i', 'a.wav', '-i', 'b.wav', '-i', 'c.wav',
    '-filter_complex', 'amix=inputs=3:duration=longest:normalize=0',
    '-q:a', '0', 'out.mp3',
  ])
  assert.deepEqual(buildMixdownArgs(['a.wav'], 'o.wav', 'wav'), ['-y', '-i', 'a.wav', '-c:a', 'pcm_s16le', 'o.wav'])
  assert.throws(() => buildMixdownArgs([], 'o.wav', 'wav'))
  assert.throws(() => buildMixdownArgs(['a.wav'], 'o.ogg', 'ogg'))
})

test('mixdown: names the file after what was muted', () => {
  const all = ['vocals', 'drums', 'bass', 'guitar', 'piano', 'other']
  assert.equal(mixFileName('Song', all, ['drums', 'bass', 'guitar', 'piano', 'other'], 'wav'), 'Song - mix without vocals.wav')
  assert.equal(mixFileName('Song', all, ['bass', 'guitar', 'piano', 'other'], 'mp3'), 'Song - mix without vocals and drums.mp3')
  assert.equal(mixFileName('Song', all, ['guitar', 'piano', 'other'], 'wav'), 'Song - mix without vocals, drums and bass.wav')
  assert.equal(mixFileName('Song', all, ['drums'], 'wav'), 'Song - drums only.wav')
  assert.equal(mixFileName('Song', all, all, 'flac'), 'Song - full mix.flac')
})
