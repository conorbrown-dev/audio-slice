import { stft } from './dsp.js'

// Estimates a song's tempo in beats per minute.
// It finds where new sounds start (drum hits, picked notes), then looks for the
// gap between starts that repeats most strongly across the whole song.
export function detectTempo(signal, sampleRate, { minBpm = 60, maxBpm = 200 } = {}) {
  const n = 1024
  const hop = 128
  const fps = sampleRate / hop

  // 1. Onset strength: how much louder each frequency got since the previous frame.
  let prev = null
  const onset = []
  stft(signal, n, hop, (mags) => {
    const logMags = new Float64Array(mags.length)
    for (let k = 0; k < mags.length; k++) {
      // Gentle compression, so loud hits (kick, snare) still count for more than hi-hats.
      logMags[k] = Math.log1p(mags[k])
    }
    let flux = 0
    if (prev) {
      for (let k = 0; k < logMags.length; k++) {
        const d = logMags[k] - prev[k]
        if (d > 0) {
          flux += d
        }
      }
    }
    onset.push(flux)
    prev = logMags
  })

  // 2. Remove the slowly moving average so only the spikes remain.
  const win = Math.round(fps * 0.5)
  const env = new Float64Array(onset.length)
  let running = 0
  for (let i = 0; i < onset.length; i++) {
    running += onset[i]
    if (i >= win) {
      running -= onset[i - win]
    }
    const avg = running / Math.min(i + 1, win)
    env[i] = Math.max(0, onset[i] - avg)
  }

  // 3. Autocorrelation: for each possible gap between beats, how well does the
  // spike pattern line up with itself shifted by that gap?
  const maxLag = Math.ceil((60 * fps) / minBpm) * 4 + 2
  const acf = new Float64Array(maxLag + 1)
  for (let lag = 0; lag <= maxLag; lag++) {
    let sum = 0
    for (let i = lag; i < env.length; i++) {
      sum += env[i] * env[i - lag]
    }
    acf[lag] = sum
  }
  if (acf[0] <= 0) {
    return null
  }

  const at = (lag) => {
    const i = Math.floor(lag)
    const frac = lag - i
    if (i + 1 > maxLag) {
      return 0
    }
    return acf[i] * (1 - frac) + acf[i + 1] * frac
  }

  // 4. Score every tempo in 0.1 BPM steps. A real tempo also lines up at 2, 3 and 4 beats,
  // and a gentle preference toward 120 BPM settles half-time versus double-time.
  let best = null
  const scores = []
  for (let tenth = minBpm * 10; tenth <= maxBpm * 10; tenth++) {
    const bpm = tenth / 10
    const lag = (60 * fps) / bpm
    // A real beat lines up with itself 1, 2, 3 and 4 beats later. A wrong guess such as
    // two thirds of the real tempo only lines up on every other one of those.
    let s = 0
    for (let k = 1; k <= 4; k++) {
      s += at(lag * k)
    }
    const prior = Math.exp(-0.5 * Math.pow(Math.log2(bpm / 120) / 0.9, 2))
    const score = s * prior
    scores.push({ bpm, score })
    if (!best || score > best.score) {
      best = { bpm, score }
    }
  }

  const sorted = [...scores].sort((a, b) => b.score - a.score)
  const runnerUp = sorted.find((c) => Math.abs(c.bpm - best.bpm) > 3)
  const confidence = runnerUp ? 1 - runnerUp.score / best.score : 1

  return {
    bpm: Math.round(best.bpm * 10) / 10,
    confidence: Math.max(0, Math.min(1, confidence)),
    halfTime: Math.round((best.bpm / 2) * 10) / 10,
    doubleTime: Math.round(best.bpm * 2 * 10) / 10,
  }
}
