import { l2Normalize, median } from './dsp.js'
import { noteName, usesFlats } from './key.js'

// Chord shapes, as semitones above the root. "5" is a power chord (root and fifth),
// common in rock and metal where the third is left out.
export const CHORD_TYPES = [
  { id: 'maj', suffix: '', intervals: [0, 4, 7], bias: 0 },
  { id: 'min', suffix: 'm', intervals: [0, 3, 7], bias: 0 },
  { id: '5', suffix: '5', intervals: [0, 7], bias: -0.03 },
  { id: '7', suffix: '7', intervals: [0, 4, 7, 10], bias: -0.04 },
  { id: 'm7', suffix: 'm7', intervals: [0, 3, 7, 10], bias: -0.04 },
  { id: 'maj7', suffix: 'maj7', intervals: [0, 4, 7, 11], bias: -0.05 },
]

function buildTemplates() {
  const templates = []
  for (let root = 0; root < 12; root++) {
    for (const type of CHORD_TYPES) {
      const t = new Float64Array(12)
      for (const iv of type.intervals) {
        t[(root + iv) % 12] = 1
      }
      // A little weight on the root, since it usually sounds loudest.
      t[root] += 0.3
      l2Normalize(t)
      templates.push({ root, type, vector: t })
    }
  }
  return templates
}

const TEMPLATES = buildTemplates()

export function chordLabel(root, typeId, flats) {
  const type = CHORD_TYPES.find((t) => t.id === typeId)
  return `${noteName(root, flats)}${type ? type.suffix : ''}`
}

// Turns frame-by-frame note balance into a list of chords with start and end times.
// `chroma` and `bass` are arrays of 12-value frames; `energy` is each frame's loudness.
export function detectChords({ chroma, bass, energy, frameSeconds, windowSeconds = 0 }, key, opts = {}) {
  const { switchPenalty = 0.35, bassWeight = 0.12, minSeconds = 0.4 } = opts
  const T = chroma.length
  if (T === 0) {
    return []
  }
  const silenceLevel = median(energy) * 0.02
  const S = TEMPLATES.length + 1 // last state means "no chord"
  const NO_CHORD = S - 1

  // How well each chord fits each frame.
  const emission = new Array(T)
  for (let t = 0; t < T; t++) {
    const row = new Float64Array(S)
    const c = Float64Array.from(chroma[t])
    const cNorm = l2Normalize(c)
    const b = Float64Array.from(bass[t])
    l2Normalize(b)
    const silent = energy[t] <= silenceLevel || cNorm === 0
    for (let s = 0; s < TEMPLATES.length; s++) {
      const tpl = TEMPLATES[s]
      let dot = 0
      for (let i = 0; i < 12; i++) {
        dot += c[i] * tpl.vector[i]
      }
      row[s] = silent ? -1 : dot + tpl.type.bias + bassWeight * b[tpl.root]
    }
    row[NO_CHORD] = silent ? 1 : 0.55
    emission[t] = row
  }

  // Pick the best chord sequence, charging a cost for every change, so a chord
  // holds steady through passing notes instead of flickering.
  const score = new Float64Array(S)
  const back = new Array(T)
  for (let s = 0; s < S; s++) {
    score[s] = emission[0][s]
  }
  back[0] = null
  for (let t = 1; t < T; t++) {
    let bestPrev = 0
    for (let s = 1; s < S; s++) {
      if (score[s] > score[bestPrev]) {
        bestPrev = s
      }
    }
    const bestPrevScore = score[bestPrev]
    const ptr = new Int16Array(S)
    const next = new Float64Array(S)
    for (let s = 0; s < S; s++) {
      const stay = score[s]
      const move = bestPrevScore - switchPenalty
      if (stay >= move) {
        next[s] = stay + emission[t][s]
        ptr[s] = s
      } else {
        next[s] = move + emission[t][s]
        ptr[s] = bestPrev
      }
    }
    score.set(next)
    back[t] = ptr
  }
  let state = 0
  for (let s = 1; s < S; s++) {
    if (score[s] > score[state]) {
      state = s
    }
  }
  const path = new Int16Array(T)
  for (let t = T - 1; t >= 0; t--) {
    path[t] = state
    if (t > 0) {
      state = back[t][state]
    }
  }

  // Collapse frames into segments. Frame t covers the window centred on t*hop + window/2.
  const offset = windowSeconds / 2 - frameSeconds / 2
  const timeOf = (frame) => Math.max(0, frame * frameSeconds + offset)
  const flats = usesFlats(key)
  let segments = []
  let startFrame = 0
  for (let t = 1; t <= T; t++) {
    if (t === T || path[t] !== path[startFrame]) {
      const s = path[startFrame]
      segments.push({
        start: timeOf(startFrame),
        end: t === T ? timeOf(T - 1) + frameSeconds + Math.max(0, offset) : timeOf(t),
        state: s,
      })
      startFrame = t
    }
  }

  // Fold very short blips into the chord before them.
  const merged = []
  for (const seg of segments) {
    const prev = merged[merged.length - 1]
    if (prev && (seg.end - seg.start < minSeconds || prev.state === seg.state)) {
      prev.end = seg.end
    } else {
      merged.push({ ...seg })
    }
  }
  segments = merged

  if (segments.length > 0) {
    segments[0].start = 0
  }

  return segments.map((seg) => {
    const start = Math.round(seg.start * 100) / 100
    const end = Math.round(seg.end * 100) / 100
    if (seg.state === NO_CHORD) {
      return { start, end, chord: 'N', root: null, type: null }
    }
    const tpl = TEMPLATES[seg.state]
    return {
      start,
      end,
      chord: chordLabel(tpl.root, tpl.type.id, flats),
      root: noteName(tpl.root, flats),
      type: tpl.type.id,
    }
  })
}
