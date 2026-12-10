// Turns a separated drum stem into MIDI notes: kick, snare and closed hi-hat.
//
// How it works, step by step:
// 1. Cut the audio into short overlapping slices (about 23 ms each, a new one every 6 ms)
//    and measure how much energy each slice has in four frequency bands:
//    low (kick), low-mid (snare body), mid-high (snare rattle) and high (hi-hat).
// 2. For each band, look for moments where its energy jumps up sharply compared with the
//    slices just before. A drum hit is exactly that: a sudden jump in its band.
// 3. Decide which drum each jump belongs to. A kick is a jump in the low band. For a jump in
//    the mid-high or high band, compare how much energy per hertz it adds up top against the
//    middle: a hi-hat sits almost only at the top, while a snare's rattle spreads across both.
//    When a hi-hat and a snare land together, the snare wins and that hi-hat is left out.
// 4. How loud the band gets right after the jump, compared with the loudest hits of that drum
//    in the song, becomes the MIDI velocity.
import { stft } from './dsp.js'

export const DRUM_SAMPLE_RATE = 22050
export const DRUM_NOTES = { kick: 36, snare: 38, hihat: 42 }

const N = 512
const HOP = 128
const HAT_RATIO = 12
const CLICK_RATIO = 0.01
const HAT_WITH_KICK_RATIO = 2
const BANDS = {
  low: [30, 150],
  body: [150, 500],
  rattle: [1000, 4000],
  high: [6000, 10500],
}

function bandEnergies(signal, sampleRate) {
  const binHz = sampleRate / N
  const ranges = Object.fromEntries(
    Object.entries(BANDS).map(([name, [lo, hi]]) => [
      name,
      [Math.max(1, Math.round(lo / binHz)), Math.min(N / 2, Math.round(hi / binHz))],
    ])
  )
  const frames = Math.max(1, Math.floor((signal.length - N) / HOP) + 1)
  const energy = Object.fromEntries(Object.keys(BANDS).map((b) => [b, new Float64Array(frames)]))
  stft(signal, N, HOP, (mags, f) => {
    for (const [name, [lo, hi]] of Object.entries(ranges)) {
      let sum = 0
      for (let k = lo; k <= hi; k++) {
        sum += mags[k] * mags[k]
      }
      energy[name][f] = sum
    }
  })
  return { energy, frames }
}

function percentile(values, p) {
  const sorted = Float64Array.from(values).sort()
  return sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))]
}

// How sharply a band's energy rises at each slice, in log units (1.0 is about 4.3 dB),
// compared with the louder of the two slices before it. Quiet slices count as no rise.
function rises(energy, floor) {
  const out = new Float64Array(energy.length)
  for (let f = 2; f < energy.length; f++) {
    if (energy[f] < floor) {
      continue
    }
    const before = Math.max(energy[f - 1], energy[f - 2], floor)
    out[f] = Math.max(0, Math.log(energy[f] / before))
  }
  return out
}

// Slices where the rise is a local peak above the threshold, at least minGap slices apart.
function pickPeaks(rise, threshold, minGap) {
  const peaks = []
  for (let f = 1; f < rise.length - 1; f++) {
    if (rise[f] < threshold || rise[f] < rise[f - 1] || rise[f] < rise[f + 1]) {
      continue
    }
    const last = peaks[peaks.length - 1]
    if (last !== undefined && f - last < minGap) {
      if (rise[f] > rise[last]) {
        peaks[peaks.length - 1] = f
      }
      continue
    }
    peaks.push(f)
  }
  return peaks
}

// The band's loudest energy shortly after slice f, relative to the song's loud hits in that band.
function levelAfter(energy, f, reference) {
  let peak = 0
  for (let i = f; i < Math.min(energy.length, f + 4); i++) {
    peak = Math.max(peak, energy[i])
  }
  return reference > 0 ? peak / reference : 0
}

// How much each band's energy grows from just before slice f to its peak just after.
function increase(energy, f) {
  const out = {}
  for (const band of Object.keys(energy)) {
    const e = energy[band]
    const before = Math.min(e[Math.max(0, f - 2)], e[Math.max(0, f - 1)])
    let peak = 0
    for (let i = f; i < Math.min(e.length, f + 4); i++) {
      peak = Math.max(peak, e[i])
    }
    out[band] = Math.max(0, peak - before)
  }
  return out
}

function velocityFor(level) {
  // Energy is amplitude squared, so the square root follows how loud the hit sounds.
  return Math.max(20, Math.min(127, Math.round(30 + 97 * Math.sqrt(Math.min(1, level)))))
}

// Returns [{ time (seconds), drum ('kick' | 'snare' | 'hihat'), note, velocity }] sorted by time.
export function transcribeDrums(signal, sampleRate = DRUM_SAMPLE_RATE) {
  const { energy, frames } = bandEnergies(signal, sampleRate)
  if (frames < 4) {
    return []
  }
  const ref = {}
  const floor = {}
  const rise = {}
  for (const band of Object.keys(BANDS)) {
    ref[band] = percentile(energy[band], 0.98) || 1e-12
    floor[band] = ref[band] * 1e-3 // ignore anything 30 dB below the loud hits
    rise[band] = rises(energy[band], floor[band])
  }
  const width = Object.fromEntries(
    Object.entries(BANDS).map(([name, [lo, hi]]) => [name, hi - lo])
  )
  const secondsPerFrame = HOP / sampleRate
  const minGap = Math.round(0.05 / secondsPerFrame) // two hits on one drum need 50 ms between them
  const near = Math.round(0.02 / secondsPerFrame)
  // The rise shows up once the hit is inside the slice; this shifts the time back to the hit itself.
  const timeOf = (f) => Math.max(0, (f * HOP + N * 0.75) / sampleRate - 0.003)

  const hits = []
  for (const f of pickPeaks(rise.low, 1.0, minGap)) {
    const level = levelAfter(energy.low, f, ref.low)
    if (level > 0.08) {
      hits.push({ frame: f, drum: 'kick', level })
    }
  }

  // Snares and hi-hats: find sharp rises in the mid-high or high band, then sort each one by
  // the shape of its spectrum. Bands are compared per hertz so a wide band doesn't win just by
  // being wide. A hi-hat puts far more energy per hertz at the top than in the middle; a snare's
  // rattle is spread out, so its two bands come out much closer.
  const bright = new Float64Array(frames)
  for (let f = 0; f < frames; f++) {
    bright[f] = Math.max(rise.rattle[f], rise.high[f])
  }
  const kickFrames = hits.map((h) => h.frame)
  for (const f of pickPeaks(bright, 1.0, Math.round(0.04 / secondsPerFrame))) {
    const inc = increase(energy, f)
    const rattleDensity = inc.rattle / width.rattle
    const highDensity = inc.high / width.high
    const lowDensity = inc.low / width.low
    const ratio = highDensity / Math.max(rattleDensity, 1e-20)
    if (ratio > HAT_RATIO) {
      const level = levelAfter(energy.high, f, ref.high)
      if (level > 0.05) {
        hits.push({ frame: f, drum: 'hihat', level })
      }
      continue
    }
    // Close to a kick, a small mid-high bump is the beater's click, not a snare. The click can
    // hide a hi-hat played with the kick, so still take one if the top clearly rose as well.
    const withKick = kickFrames.some((k) => Math.abs(k - f) <= near)
    if (withKick && rattleDensity < CLICK_RATIO * lowDensity) {
      const level = levelAfter(energy.high, f, ref.high)
      if (ratio > HAT_WITH_KICK_RATIO && level > 0.05) {
        hits.push({ frame: f, drum: 'hihat', level })
      }
      continue
    }
    const level = levelAfter(energy.rattle, f, ref.rattle)
    if (level > 0.08) {
      hits.push({ frame: f, drum: 'snare', level })
    }
  }

  return hits
    .map(({ frame, drum, level }) => ({
      time: timeOf(frame),
      drum,
      note: DRUM_NOTES[drum],
      velocity: velocityFor(level),
    }))
    .sort((a, b) => a.time - b.time || a.note - b.note)
}

// --- MIDI file writing (Standard MIDI File, format 0, General MIDI drums on channel 10) ---

const PPQ = 480

function varLen(value) {
  const bytes = [value & 0x7f]
  value >>= 7
  while (value > 0) {
    bytes.unshift((value & 0x7f) | 0x80)
    value >>= 7
  }
  return bytes
}

export function secondsToTicks(seconds, bpm) {
  return Math.round(seconds * (bpm / 60) * PPQ)
}

// hits: output of transcribeDrums. bpm: the song's tempo, so the notes line up with the grid
// when the file is dragged into a DAW set to the same tempo.
export function buildDrumMidi(hits, { bpm = 120, name = 'Drums' } = {}) {
  const tempoBpm = bpm > 0 ? bpm : 120
  const noteTicks = Math.round(PPQ / 8) // a 32nd note; drum samplers ignore note length anyway
  const events = []
  for (const hit of hits) {
    const on = secondsToTicks(hit.time, tempoBpm)
    events.push({ tick: on, order: 1, bytes: [0x99, hit.note, hit.velocity] })
    events.push({ tick: on + noteTicks, order: 0, bytes: [0x89, hit.note, 0] })
  }
  events.sort((a, b) => a.tick - b.tick || a.order - b.order)

  const track = []
  const nameBytes = Array.from(Buffer.from(name, 'utf8')).slice(0, 120)
  track.push(0x00, 0xff, 0x03, ...varLen(nameBytes.length), ...nameBytes)
  const microsPerBeat = Math.round(60000000 / tempoBpm)
  track.push(0x00, 0xff, 0x51, 0x03, (microsPerBeat >> 16) & 0xff, (microsPerBeat >> 8) & 0xff, microsPerBeat & 0xff)
  track.push(0x00, 0xff, 0x58, 0x04, 4, 2, 24, 8) // 4/4
  let lastTick = 0
  for (const event of events) {
    track.push(...varLen(event.tick - lastTick), ...event.bytes)
    lastTick = event.tick
  }
  track.push(0x00, 0xff, 0x2f, 0x00)

  const header = [0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 0, 0, 1, (PPQ >> 8) & 0xff, PPQ & 0xff]
  const len = track.length
  const trackHeader = [0x4d, 0x54, 0x72, 0x6b, (len >>> 24) & 0xff, (len >> 16) & 0xff, (len >> 8) & 0xff, len & 0xff]
  return Buffer.from([...header, ...trackHeader, ...track])
}

export function countHits(hits) {
  const counts = { kick: 0, snare: 0, hihat: 0 }
  for (const hit of hits) {
    counts[hit.drum]++
  }
  return counts
}
