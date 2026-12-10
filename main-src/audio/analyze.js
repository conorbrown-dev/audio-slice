import childProcess from 'child_process'
import fs from 'fs/promises'
import path from 'path'
import { chromagram } from './dsp.js'
import { detectTempo } from './tempo.js'
import { detectKey } from './key.js'
import { detectChords } from './chords.js'
import { findStemFiles, HARMONIC_STEMS } from './stems.js'

export const ANALYSIS_SAMPLE_RATE = 11025
export const ANALYSIS_FILE = 'analysis.json'
export const CHORDS_FILE = 'chords.txt'

// Reads any audio file ffmpeg understands as mono samples at the analysis rate.
export function decodeMono(
  filePath,
  { ffmpeg = 'ffmpeg', env = process.env, sampleRate = ANALYSIS_SAMPLE_RATE } = {}
) {
  return new Promise((resolve, reject) => {
    const proc = childProcess.spawn(
      ffmpeg,
      ['-v', 'error', '-i', filePath, '-ac', '1', '-ar', String(sampleRate), '-f', 'f32le', 'pipe:1'],
      { env }
    )
    const chunks = []
    let stderr = ''
    proc.stdout.on('data', (d) => chunks.push(d))
    proc.stderr.on('data', (d) => (stderr += d))
    proc.on('error', reject)
    proc.on('close', (code) => {
      if (code !== 0) {
        reject(new Error(`ffmpeg could not read "${filePath}": ${stderr.trim()}`))
        return
      }
      const buf = Buffer.concat(chunks)
      const samples = new Float32Array(buf.length / 4)
      for (let i = 0; i < samples.length; i++) {
        samples[i] = buf.readFloatLE(i * 4)
      }
      resolve(samples)
    })
  })
}

function sumSignals(signals) {
  const length = Math.max(0, ...signals.map((s) => s.length))
  const out = new Float32Array(length)
  for (const s of signals) {
    for (let i = 0; i < s.length; i++) {
      out[i] += s[i]
    }
  }
  return out
}

// Detection on already-decoded signals: `rhythm` for tempo, `harmony` for key and chords.
export function analyzeSignals({ rhythm, harmony, sampleRate = ANALYSIS_SAMPLE_RATE }) {
  const tempo = detectTempo(rhythm, sampleRate)
  const chromaData = chromagram(harmony, sampleRate)
  const total = new Array(12).fill(0)
  for (let t = 0; t < chromaData.chroma.length; t++) {
    for (let i = 0; i < 12; i++) {
      total[i] += chromaData.chroma[t][i]
    }
  }
  const key = detectKey(total)
  const chords = detectChords(chromaData, key)
  return { tempo, key, chords }
}

// Runs detection on a finished song folder and writes analysis.json and chords.txt there.
// Tempo comes from the drums stem, key and chords from the pitched stems (no drums or
// vocals to confuse them). Without stems it falls back to `fallbackFile`.
export async function analyzeSongFolder(folderPath, { ffmpeg, env, fallbackFile = null, title = null } = {}) {
  const fileNames = await fs.readdir(folderPath)
  const stems = findStemFiles(fileNames)
  const byName = new Map(stems.map((s) => [s.name, path.join(folderPath, s.fileName)]))
  const decode = (p) => decodeMono(p, { ffmpeg, env })

  let rhythm
  let harmony
  const sources = {}
  const harmonicPaths = HARMONIC_STEMS.filter((n) => byName.has(n)).map((n) => byName.get(n))
  if (byName.has('drums') && harmonicPaths.length > 0) {
    rhythm = await decode(byName.get('drums'))
    harmony = sumSignals(await Promise.all(harmonicPaths.map(decode)))
    sources.tempo = ['drums']
    sources.harmony = HARMONIC_STEMS.filter((n) => byName.has(n))
  } else if (fallbackFile) {
    const full = await decode(fallbackFile)
    rhythm = full
    harmony = full
    sources.tempo = ['full mix']
    sources.harmony = ['full mix']
  } else {
    throw new Error('No stems found to analyze')
  }

  const result = analyzeSignals({ rhythm, harmony })
  const analysis = {
    version: 1,
    title,
    analyzedAt: new Date().toISOString(),
    sources,
    ...result,
  }
  await fs.writeFile(path.join(folderPath, ANALYSIS_FILE), JSON.stringify(analysis, null, 2))
  await fs.writeFile(path.join(folderPath, CHORDS_FILE), formatChordSheet(analysis))
  return analysis
}

export async function readAnalysis(folderPath) {
  try {
    return JSON.parse(await fs.readFile(path.join(folderPath, ANALYSIS_FILE), 'utf8'))
  } catch {
    return null
  }
}

export function formatTime(seconds) {
  const m = Math.floor(seconds / 60)
  const s = seconds - m * 60
  return `${m}:${s.toFixed(1).padStart(4, '0')}`
}

// A plain text sheet: key and tempo at the top, then one line per chord change.
export function formatChordSheet(analysis) {
  const lines = []
  if (analysis.title) {
    lines.push(analysis.title)
  }
  if (analysis.key) {
    lines.push(`Key: ${analysis.key.name} (relative ${analysis.key.relative})`)
  }
  if (analysis.tempo) {
    lines.push(`Tempo: ${analysis.tempo.bpm} BPM`)
  }
  lines.push('')
  for (const c of analysis.chords || []) {
    if (c.chord === 'N') {
      continue
    }
    lines.push(`${formatTime(c.start).padStart(7)}  ${c.chord}`)
  }
  return lines.join('\n') + '\n'
}
