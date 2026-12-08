import path from 'path'

// The stems Demucs writes, in the order the mixer shows them.
export const STEM_ORDER = ['vocals', 'drums', 'bass', 'guitar', 'piano', 'other']
export const AUDIO_EXTENSIONS = ['.wav', '.flac', '.mp3']

// Stems that carry pitch, used for key and chord detection.
export const HARMONIC_STEMS = ['bass', 'guitar', 'piano', 'other']

// Finds the stem files in a song folder. Stem files are named after the stem
// ("drums.wav"), optionally prefixed with the song name ("My Song - drums.wav").
// Mixes the app wrote itself (instrumental, original, exported mixes) are left out.
export function findStemFiles(fileNames) {
  const found = new Map()
  for (const fileName of fileNames) {
    const ext = path.extname(fileName).toLowerCase()
    if (!AUDIO_EXTENSIONS.includes(ext)) {
      continue
    }
    const base = path.basename(fileName, path.extname(fileName))
    const stemName = base.includes(' - ') ? base.slice(base.lastIndexOf(' - ') + 3) : base
    const key = stemName.toLowerCase()
    if (!STEM_ORDER.includes(key)) {
      continue
    }
    // Prefer WAV when the same stem exists in several formats.
    const existing = found.get(key)
    if (!existing || (ext === '.wav' && path.extname(existing).toLowerCase() !== '.wav')) {
      found.set(key, fileName)
    }
  }
  return STEM_ORDER.filter((name) => found.has(name)).map((name) => ({
    name,
    fileName: found.get(name),
  }))
}
