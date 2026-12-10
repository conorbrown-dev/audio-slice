import childProcess from 'child_process'

// Anything quieter than this at its loudest point is treated as silence.
export const SILENCE_DB = -60

// Reads ffmpeg's volumedetect output: "max_volume: -3.2 dB" (or "-inf dB" for digital silence).
export function parseMaxVolume(stderr) {
  const match = /max_volume:\s*(-?inf|-?[\d.]+)\s*dB/.exec(stderr)
  if (!match) {
    return null
  }
  return match[1].endsWith('inf') ? -Infinity : parseFloat(match[1])
}

// The loudest point of a file in dB (0 is full scale), or null when ffmpeg can't tell.
export function measurePeakDb(filePath, { ffmpeg = 'ffmpeg', env = process.env } = {}) {
  return new Promise((resolve) => {
    const proc = childProcess.spawn(
      ffmpeg,
      ['-hide_banner', '-nostats', '-i', filePath, '-vn', '-af', 'volumedetect', '-f', 'null', '-'],
      { env }
    )
    let stderr = ''
    proc.stderr.on('data', (d) => (stderr += d))
    proc.on('error', () => resolve(null))
    proc.on('close', () => resolve(parseMaxVolume(stderr)))
  })
}

export async function isSilent(filePath, options) {
  const peak = await measurePeakDb(filePath, options)
  return peak !== null && peak < SILENCE_DB
}

// True when every file is silent. Files ffmpeg can't measure don't count as silent.
export async function allSilent(filePaths, options) {
  if (filePaths.length === 0) {
    return false
  }
  for (const filePath of filePaths) {
    if (!(await isSilent(filePath, options))) {
      return false
    }
  }
  return true
}
