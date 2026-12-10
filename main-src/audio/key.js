// Estimates the key by comparing the song's overall note balance to the classic
// Krumhansl-Kessler profiles: how strongly each note belongs to a major or minor key.

export const SHARP_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B']
export const FLAT_NAMES = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B']

const MAJOR_PROFILE = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88]
const MINOR_PROFILE = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17]

// Keys that are normally written with flats.
const FLAT_MAJOR_TONICS = new Set([5, 10, 3, 8, 1, 6]) // F Bb Eb Ab Db Gb
const FLAT_MINOR_TONICS = new Set([2, 7, 0, 5, 10, 3]) // Dm Gm Cm Fm Bbm Ebm

export function usesFlats(key) {
  if (!key) {
    return false
  }
  return key.mode === 'major' ? FLAT_MAJOR_TONICS.has(key.tonic) : FLAT_MINOR_TONICS.has(key.tonic)
}

export function noteName(pc, flats) {
  return (flats ? FLAT_NAMES : SHARP_NAMES)[((pc % 12) + 12) % 12]
}

function correlation(a, b) {
  const n = a.length
  let ma = 0
  let mb = 0
  for (let i = 0; i < n; i++) {
    ma += a[i]
    mb += b[i]
  }
  ma /= n
  mb /= n
  let num = 0
  let da = 0
  let db = 0
  for (let i = 0; i < n; i++) {
    num += (a[i] - ma) * (b[i] - mb)
    da += (a[i] - ma) ** 2
    db += (b[i] - mb) ** 2
  }
  return da > 0 && db > 0 ? num / Math.sqrt(da * db) : 0
}

// `totalChroma` is a 12-value array: how much of each note sounds across the song.
export function detectKey(totalChroma) {
  const candidates = []
  for (let tonic = 0; tonic < 12; tonic++) {
    for (const [mode, profile] of [
      ['major', MAJOR_PROFILE],
      ['minor', MINOR_PROFILE],
    ]) {
      const rotated = new Array(12)
      for (let i = 0; i < 12; i++) {
        rotated[(i + tonic) % 12] = profile[i]
      }
      candidates.push({ tonic, mode, score: correlation(totalChroma, rotated) })
    }
  }
  candidates.sort((a, b) => b.score - a.score)
  const best = candidates[0]
  const key = { tonic: best.tonic, mode: best.mode }
  const flats = usesFlats(key)
  const relative =
    best.mode === 'major'
      ? { tonic: (best.tonic + 9) % 12, mode: 'minor' }
      : { tonic: (best.tonic + 3) % 12, mode: 'major' }
  return {
    tonic: best.tonic,
    mode: best.mode,
    name: `${noteName(best.tonic, flats)} ${best.mode}`,
    relative: `${noteName(relative.tonic, usesFlats(relative))} ${relative.mode}`,
    confidence: Math.max(0, Math.min(1, (best.score - candidates[1].score) * 5)),
    alternatives: candidates.slice(1, 3).map((c) => ({
      name: `${noteName(c.tonic, usesFlats(c))} ${c.mode}`,
      score: Math.round(c.score * 1000) / 1000,
    })),
  }
}
