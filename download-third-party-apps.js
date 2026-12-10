// Fetches Demucs and its models, ffmpeg, yt-dlp and deno into win-extra-files (or
// mac-extra-files) and anyos-extra-files, for running Audio Slice from source.
// Safe to run again: it skips what's already there and always refreshes yt-dlp.
import process from 'process'
import path from 'path'
import { installParts, missingParts } from './main-src/setup/engine.js'
import { extract7z, extractZip } from './main-src/setup/extract.js'

async function main() {
  const platformDir = process.platform === 'win32' ? 'win-extra-files' : 'mac-extra-files'
  const dirs = {
    thirdPartyDir: path.resolve(platformDir, 'ThirdPartyApps'),
    modelsDir: path.resolve('anyos-extra-files', 'Models'),
  }
  const parts = await missingParts(dirs, { refreshYtDlp: true, maxAgeDays: 0 })
  if (parts.length === 0) {
    console.log('Everything is already installed.')
    return
  }
  let lastLine = ''
  await installParts(parts, dirs, {
    extractZip,
    extract7z,
    onProgress: ({ index, count, label, phase, done, total }) => {
      let line = `[${index + 1}/${count}] ${phase === 'unpack' ? 'Unpacking' : 'Downloading'} ${label}`
      if (phase === 'download' && total) {
        line += ` ${Math.floor((done / total) * 100)}%`
      }
      if (line !== lastLine) {
        console.log(line)
        lastLine = line
      }
    },
  })
  console.log('Done.')
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
