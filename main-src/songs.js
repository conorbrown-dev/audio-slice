// What the song panel needs: the stems of a finished song, its detected key, tempo
// and chords, and exporting a mix with some stems muted.
import childProcess from 'child_process'
import fs from 'fs/promises'
import path from 'path'
import sanitizeFilename from 'sanitize-filename'
import * as processQueue from './processQueue.js'
import { analyzeSongFolder, readAnalysis } from './audio/analyze.js'
import { findStemFiles } from './audio/stems.js'
import { buildMixdownArgs, mixFileName, MIX_FORMATS } from './audio/mixdown.js'

async function songFolder(videoId) {
  const folder = processQueue.getVideoPath(videoId)
  if (!folder) {
    return null
  }
  try {
    await fs.access(folder)
    return folder
  } catch {
    return null
  }
}

export async function getSongDetails(videoId) {
  const folder = await songFolder(videoId)
  if (!folder) {
    return null
  }
  const stems = findStemFiles(await fs.readdir(folder))
  return {
    folder,
    stems: stems.map((s) => s.name),
    analysis: await readAnalysis(folder),
    formats: MIX_FORMATS,
  }
}

function runFfmpeg(args) {
  return new Promise((resolve, reject) => {
    const proc = childProcess.spawn(processQueue.FFMPEG_COMMAND, ['-v', 'error', ...args], {
      env: processQueue.getChildProcessEnv(),
    })
    let stderr = ''
    proc.stderr.on('data', (d) => (stderr += d))
    proc.on('error', reject)
    proc.on('close', (code) =>
      code === 0 ? resolve() : reject(new Error(`ffmpeg failed: ${stderr.trim()}`))
    )
  })
}

// keep: names of the stems to keep in the mix; the rest are muted.
export async function exportMix(videoId, { keep, format, title }) {
  const folder = await songFolder(videoId)
  if (!folder) {
    throw new Error('The folder for this song was moved or deleted')
  }
  const stems = findStemFiles(await fs.readdir(folder))
  const kept = stems.filter((s) => keep.includes(s.name))
  const fileName = sanitizeFilename(
    mixFileName(
      title,
      stems.map((s) => s.name),
      kept.map((s) => s.name),
      format
    )
  )
  const outputPath = path.join(folder, fileName)
  const args = buildMixdownArgs(
    kept.map((s) => path.join(folder, s.fileName)),
    outputPath,
    format
  )
  await runFfmpeg(args)
  return outputPath
}

export async function reanalyzeSong(videoId, title) {
  const folder = await songFolder(videoId)
  if (!folder) {
    throw new Error('The folder for this song was moved or deleted')
  }
  return analyzeSongFolder(folder, {
    ffmpeg: processQueue.FFMPEG_COMMAND,
    env: processQueue.getChildProcessEnv(),
    title,
  })
}
