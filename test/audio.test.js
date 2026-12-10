import test from 'node:test'
import assert from 'node:assert/strict'
import { SR, chordTrack, clickTrack, drumTrack } from './synth.js'
import { detectTempo } from '../main-src/audio/tempo.js'
import { analyzeSignals, formatChordSheet } from '../main-src/audio/analyze.js'
import { findStemFiles } from '../main-src/audio/stems.js'
import { buildMixdownArgs, mixFileName } from '../main-src/audio/mixdown.js'
import { buildDrumMidi, countHits, secondsToTicks, transcribeDrums } from '../main-src/audio/drums.js'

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

// Drum detection is checked on synthetic drums: a pitched-down sine kick, a noisy snare
// and a bright, short hi-hat. A hit counts when the detected time is within 30 ms.
function drumScore(found, truth, drum) {
  const want = truth.filter((h) => h.drum === drum)
  const got = found.filter((h) => h.drum === drum)
  const used = new Set()
  let hits = 0
  for (const w of want) {
    const i = got.findIndex((g, j) => !used.has(j) && Math.abs(g.time - w.time) < 0.03)
    if (i >= 0) {
      used.add(i)
      hits++
    }
  }
  return { want: want.length, got: got.length, hits }
}

for (const bpm of [90, 120, 150]) {
  test(`drums: kick and snare found at ${bpm} BPM, hi-hats mostly found`, () => {
    const { signal, truth, sr } = drumTrack({ bpm, bars: 4 })
    const found = transcribeDrums(signal, sr)
    const kick = drumScore(found, truth, 'kick')
    const snare = drumScore(found, truth, 'snare')
    const hat = drumScore(found, truth, 'hihat')
    assert.equal(kick.hits, kick.want, `kick ${JSON.stringify(kick)}`)
    assert.ok(kick.got <= kick.want + 1, `kick ${JSON.stringify(kick)}`)
    assert.equal(snare.hits, snare.want, `snare ${JSON.stringify(snare)}`)
    assert.ok(snare.got <= snare.want + 1, `snare ${JSON.stringify(snare)}`)
    // Hats that land on a snare hit are left out, so 24 of the 32 is the expected floor.
    assert.ok(hat.hits >= 22, `hihat ${JSON.stringify(hat)}`)
    assert.ok(hat.got - hat.hits <= 2, `hihat ${JSON.stringify(hat)}`)
  })
}

test('drums: hi-hats without a snare are not read as snares', () => {
  const pattern = ['k', '', 'h', '', 'k', '', 'h', '', 'k', '', 'h', '', 'k', '', 'h', '']
  const { signal, sr } = drumTrack({ bpm: 110, bars: 4, pattern })
  const counts = countHits(transcribeDrums(signal, sr))
  assert.deepEqual(counts, { kick: 16, snare: 0, hihat: 16 })
})

test('drums: MIDI file has the right header, tempo and drum notes', () => {
  const hits = [
    { time: 0, drum: 'kick', note: 36, velocity: 100 },
    { time: 0.5, drum: 'snare', note: 38, velocity: 90 },
    { time: 0.5, drum: 'hihat', note: 42, velocity: 60 },
  ]
  const midi = buildDrumMidi(hits, { bpm: 120, name: 'Song - drums' })
  assert.equal(midi.subarray(0, 4).toString('latin1'), 'MThd')
  assert.equal(midi.readUInt32BE(4), 6)
  assert.equal(midi.readUInt16BE(8), 0) // format 0
  assert.equal(midi.readUInt16BE(10), 1) // one track
  assert.equal(midi.readUInt16BE(12), 480) // ticks per beat
  assert.equal(midi.subarray(14, 18).toString('latin1'), 'MTrk')
  assert.equal(midi.readUInt32BE(18), midi.length - 22)
  const tempoAt = midi.indexOf(Buffer.from([0xff, 0x51, 0x03]))
  assert.ok(tempoAt > 0)
  assert.equal(midi.readUIntBE(tempoAt + 3, 3), 500000) // 120 BPM
  const ons = []
  for (let i = 0; i < midi.length - 2; i++) {
    if (midi[i] === 0x99) ons.push([midi[i + 1], midi[i + 2]])
  }
  assert.deepEqual(ons, [
    [36, 100],
    [38, 90],
    [42, 60],
  ])
  assert.deepEqual([...midi.subarray(-4)], [0x00, 0xff, 0x2f, 0x00])
  // At 120 BPM half a second is one beat, 480 ticks.
  assert.equal(secondsToTicks(0.5, 120), 480)
})
