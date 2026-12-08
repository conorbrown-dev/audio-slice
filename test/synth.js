// Builds simple test songs in memory: chords made of notes with overtones, and drum clicks.

export const SR = 11025
const NAMES = { C: 0, 'C#': 1, Db: 1, D: 2, 'D#': 3, Eb: 3, E: 4, F: 5, 'F#': 6, Gb: 6, G: 7, 'G#': 8, Ab: 8, A: 9, 'A#': 10, Bb: 10, B: 11 }
const SHAPES = { '': [0, 4, 7], m: [0, 3, 7], 5: [0, 7, 12], 7: [0, 4, 7, 10] }

export function parseChord(label) {
  const m = label.match(/^([A-G][#b]?)(m|5|7)?$/)
  return { root: NAMES[m[1]], shape: SHAPES[m[2] || ''] }
}

function addNote(buf, midi, start, dur, amp = 0.15) {
  const f0 = 440 * Math.pow(2, (midi - 69) / 12)
  const s0 = Math.floor(start * SR)
  const len = Math.floor(dur * SR)
  for (let i = 0; i < len && s0 + i < buf.length; i++) {
    const t = i / SR
    const env = Math.min(1, t / 0.01) * Math.exp(-t * 1.2)
    let v = 0
    for (let h = 1; h <= 6; h++) {
      v += Math.sin(2 * Math.PI * f0 * h * t) / h
    }
    buf[s0 + i] += amp * env * v
  }
}

// chords: [['G', 2], ['C', 2], ...] (label, seconds). Notes voiced around octave 3-4, bass an octave below.
export function chordTrack(chords) {
  const total = chords.reduce((s, [, d]) => s + d, 0)
  const buf = new Float32Array(Math.ceil(total * SR))
  let t = 0
  for (const [label, dur] of chords) {
    const { root, shape } = parseChord(label)
    const base = 48 + root // C3 + root
    for (const iv of shape) {
      addNote(buf, base + iv, t, dur)
    }
    addNote(buf, base - 12, t, dur, 0.2)
    t += dur
  }
  return buf
}

// A drum-like click on every beat, louder on the first beat of each bar.
export function clickTrack(bpm, seconds, seed = 1) {
  const buf = new Float32Array(Math.ceil(seconds * SR))
  let rng = seed
  const rand = () => ((rng = (rng * 1103515245 + 12345) % 2147483648) / 2147483648) * 2 - 1
  const beat = 60 / bpm
  for (let b = 0; b * beat < seconds; b++) {
    const s0 = Math.floor(b * beat * SR)
    const amp = b % 4 === 0 ? 0.9 : 0.5
    for (let i = 0; i < 0.06 * SR && s0 + i < buf.length; i++) {
      const env = Math.exp((-i / SR) * 60)
      buf[s0 + i] += amp * env * (0.6 * rand() + 0.4 * Math.sin(2 * Math.PI * 80 * (i / SR)))
    }
    // a hi-hat on the off-beat
    const off = Math.floor((b + 0.5) * beat * SR)
    for (let i = 0; i < 0.02 * SR && off + i < buf.length; i++) {
      buf[off + i] += 0.15 * Math.exp((-i / SR) * 150) * rand()
    }
  }
  return buf
}

// 16-bit mono WAV bytes for a Float32Array of samples.
export function wavBytes(samples, sampleRate = SR) {
  const buf = Buffer.alloc(44 + samples.length * 2)
  buf.write('RIFF', 0)
  buf.writeUInt32LE(36 + samples.length * 2, 4)
  buf.write('WAVEfmt ', 8)
  buf.writeUInt32LE(16, 16)
  buf.writeUInt16LE(1, 20)
  buf.writeUInt16LE(1, 22)
  buf.writeUInt32LE(sampleRate, 24)
  buf.writeUInt32LE(sampleRate * 2, 28)
  buf.writeUInt16LE(2, 32)
  buf.writeUInt16LE(16, 34)
  buf.write('data', 36)
  buf.writeUInt32LE(samples.length * 2, 40)
  for (let i = 0; i < samples.length; i++) {
    buf.writeInt16LE(Math.round(Math.max(-1, Math.min(1, samples[i])) * 32767), 44 + i * 2)
  }
  return buf
}
