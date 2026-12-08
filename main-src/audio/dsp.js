// Small signal-processing helpers used by tempo, key and chord detection.
// Plain JavaScript with no dependencies, so it runs in Electron's main process and in tests.

// In-place radix-2 FFT. `re` and `im` are Float64Arrays whose length is a power of two.
export function fft(re, im) {
  const n = re.length
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1
    for (; j & bit; bit >>= 1) {
      j ^= bit
    }
    j ^= bit
    if (i < j) {
      let t = re[i]
      re[i] = re[j]
      re[j] = t
      t = im[i]
      im[i] = im[j]
      im[j] = t
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len
    const wRe = Math.cos(ang)
    const wIm = Math.sin(ang)
    const half = len >> 1
    for (let i = 0; i < n; i += len) {
      let curRe = 1
      let curIm = 0
      for (let k = 0; k < half; k++) {
        const aRe = re[i + k]
        const aIm = im[i + k]
        const bRe = re[i + k + half] * curRe - im[i + k + half] * curIm
        const bIm = re[i + k + half] * curIm + im[i + k + half] * curRe
        re[i + k] = aRe + bRe
        im[i + k] = aIm + bIm
        re[i + k + half] = aRe - bRe
        im[i + k + half] = aIm - bIm
        const nextRe = curRe * wRe - curIm * wIm
        curIm = curRe * wIm + curIm * wRe
        curRe = nextRe
      }
    }
  }
}

export function hann(n) {
  const w = new Float64Array(n)
  for (let i = 0; i < n; i++) {
    w[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n)
  }
  return w
}

// Calls `onFrame(magnitudes, frameIndex)` for each windowed frame of `signal`.
// `magnitudes` holds n/2 + 1 values and is reused between calls.
export function stft(signal, n, hop, onFrame) {
  const window = hann(n)
  const re = new Float64Array(n)
  const im = new Float64Array(n)
  const mags = new Float64Array(n / 2 + 1)
  const frameCount = Math.max(1, Math.floor((signal.length - n) / hop) + 1)
  for (let f = 0; f < frameCount; f++) {
    const start = f * hop
    for (let i = 0; i < n; i++) {
      const s = start + i < signal.length ? signal[start + i] : 0
      re[i] = s * window[i]
      im[i] = 0
    }
    fft(re, im)
    for (let k = 0; k <= n / 2; k++) {
      mags[k] = Math.hypot(re[k], im[k])
    }
    onFrame(mags, f)
  }
  return frameCount
}

export function l2Normalize(vec) {
  let sum = 0
  for (const v of vec) {
    sum += v * v
  }
  const norm = Math.sqrt(sum)
  if (norm > 0) {
    for (let i = 0; i < vec.length; i++) {
      vec[i] /= norm
    }
  }
  return norm
}

const LOW_MIDI = 28 // E1, the low string of a bass
const HIGH_MIDI = 96 // C7
const BASS_TOP_MIDI = 55 // G3

// Finds how far the recording sits from A = 440 Hz, in semitones (between -0.5 and 0.5),
// by looking at where the strongest spectral peaks fall between semitones.
export function estimateTuning(signal, sampleRate, { n = 8192, hop = 8192 } = {}) {
  const binHz = sampleRate / n
  let sx = 0
  let sy = 0
  stft(signal, n, hop, (mags) => {
    for (let k = 2; k < mags.length - 1; k++) {
      const f = k * binHz
      if (f < 80 || f > 2000) {
        continue
      }
      if (mags[k] > mags[k - 1] && mags[k] >= mags[k + 1]) {
        // Refine the peak position between bins.
        const a = mags[k - 1]
        const b = mags[k]
        const c = mags[k + 1]
        const denom = a - 2 * b + c
        const shift = denom !== 0 ? (0.5 * (a - c)) / denom : 0
        const midi = 69 + 12 * Math.log2(((k + shift) * binHz) / 440)
        const dev = midi - Math.round(midi)
        const w = b * b
        sx += w * Math.cos(2 * Math.PI * dev)
        sy += w * Math.sin(2 * Math.PI * dev)
      }
    }
  })
  if (sx === 0 && sy === 0) {
    return 0
  }
  return Math.atan2(sy, sx) / (2 * Math.PI)
}

// Pitch-class profiles ("chroma"): how much of each of the 12 notes sounds in each frame.
// Each frame is first turned into a note-by-note spectrum. Overtones of low notes are then
// taken back out, so a G (whose overtones include D and B) doesn't also add those notes'
// own overtones (A and F#) to the picture.
// Returns { chroma: Float64Array[12][], bass: Float64Array[12][], energy: number[], frameSeconds, windowSeconds, tuning }.
export function chromagram(signal, sampleRate, { n = 8192, hop = 2048, tuning = null } = {}) {
  const binHz = sampleRate / n
  const offset = tuning === null ? estimateTuning(signal, sampleRate) : tuning
  const bins = []
  for (let k = 1; k <= n / 2; k++) {
    const f = k * binHz
    // Shifting by the tuning offset lets a recording tuned a little sharp or flat land on the right notes.
    const midi = 69 + 12 * Math.log2(f / 440) - offset
    const nearest = Math.round(midi)
    if (nearest < LOW_MIDI || nearest > HIGH_MIDI) {
      continue
    }
    const weight = Math.max(0, 1 - 2 * Math.abs(midi - nearest))
    if (weight <= 0) {
      continue
    }
    bins.push({ k, note: nearest - LOW_MIDI, weight })
  }
  const noteCount = HIGH_MIDI - LOW_MIDI + 1
  const harmonicSteps = [2, 3, 4, 5, 6].map((h) => ({ h, step: Math.round(12 * Math.log2(h)) }))

  const chroma = []
  const bass = []
  const energy = []
  stft(signal, n, hop, (mags) => {
    const notes = new Float64Array(noteCount)
    let e = 0
    for (const bin of bins) {
      notes[bin.note] += mags[bin.k] * bin.weight
      e += mags[bin.k] * mags[bin.k]
    }
    for (let m = 0; m < noteCount; m++) {
      if (notes[m] <= 0) {
        continue
      }
      for (const { h, step } of harmonicSteps) {
        const target = m + step
        if (target < noteCount) {
          notes[target] = Math.max(0, notes[target] - (notes[m] * 0.8) / h)
        }
      }
    }
    const c = new Float64Array(12)
    const b = new Float64Array(12)
    for (let m = 0; m < noteCount; m++) {
      const pc = (m + LOW_MIDI) % 12
      const v = Math.sqrt(notes[m])
      c[pc] += v
      if (m + LOW_MIDI <= BASS_TOP_MIDI) {
        b[pc] += v
      }
    }
    chroma.push(c)
    bass.push(b)
    energy.push(e)
  })
  return { chroma, bass, energy, frameSeconds: hop / sampleRate, windowSeconds: n / sampleRate, tuning: offset }
}

export function median(values) {
  if (values.length === 0) {
    return 0
  }
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.floor(sorted.length / 2)]
}
