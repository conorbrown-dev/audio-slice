// The small window the release exe shows on first launch while it downloads Demucs, the models,
// ffmpeg, yt-dlp and deno. It also refreshes yt-dlp when it's a couple of weeks old.
import path from 'path'
import { BrowserWindow, ipcMain } from 'electron'
import { installParts, missingParts } from './engine.js'
import { extract7z, extractZip } from './extract.js'

function errorText(err) {
  const message = String((err && err.message) || err)
  const cause = err && err.cause && (err.cause.code || err.cause.message)
  if (cause && /fetch failed/i.test(message)) {
    return `couldn't reach the download server (${cause}). Check your internet connection.`
  }
  return message
}

// Resolves true once everything is in place, or false if the person closed the window.
export async function runFirstLaunchSetup(dirs, { platform = process.platform } = {}) {
  const required = await missingParts(dirs, { platform })
  const stale = await missingParts(dirs, { platform, refreshYtDlp: true })
  if (stale.length === 0) {
    return true
  }
  // When only yt-dlp is out of date, the app still works if refreshing it fails (offline, say).
  const optional = required.length === 0

  const win = new BrowserWindow({
    title: 'Audio Slice setup',
    width: 560,
    height: 340,
    resizable: false,
    backgroundColor: '#0F172A',
    show: false,
    webPreferences: {
      sandbox: true,
      preload: path.join(import.meta.dirname, 'setupPreload.cjs'),
    },
  })
  win.setMenuBarVisibility(false)
  await win.loadFile(path.join(import.meta.dirname, 'setup.html'))
  win.show()

  let closed = false
  let retry = null
  win.on('closed', () => {
    closed = true
    if (retry) retry(false)
  })
  const send = (channel, data) => {
    if (!closed) win.webContents.send(channel, data)
  }
  const onRetry = () => retry && retry(true)
  ipcMain.on('setupRetry', onRetry)

  send('setupIntro', {
    firstTime: !optional,
    items: [...new Set(stale.map((p) => p.label))],
  })

  try {
    for (;;) {
      try {
        const parts = await missingParts(dirs, { platform, refreshYtDlp: true })
        await installParts(parts, dirs, {
          extractZip,
          extract7z,
          onProgress: (progress) => {
            if (closed) {
              throw new Error('Setup window closed')
            }
            send('setupProgress', progress)
          },
        })
        break
      } catch (err) {
        console.error('Setup failed:', err)
        if (closed) return false
        if (optional) break
        send('setupError', errorText(err))
        const again = await new Promise((resolve) => (retry = resolve))
        retry = null
        if (!again) return false
      }
    }
    return true
  } finally {
    ipcMain.removeListener('setupRetry', onRetry)
    if (!closed) {
      closed = true
      win.destroy()
    }
  }
}
