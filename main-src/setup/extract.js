// Unpacking .zip and .7z files, from source or inside the packaged app.
import path from 'path'
import extractZipLib from 'extract-zip'
import sevenBin from '7zip-bin'
import node7z from 'node-7z'

export function extractZip(archivePath, outDir) {
  return extractZipLib(archivePath, { dir: path.resolve(outDir) })
}

export function extract7z(archivePath, outDir) {
  // Inside the packaged app the 7-Zip program sits in app.asar.unpacked, because Windows
  // can't run a program from inside the app.asar archive.
  const bin = sevenBin.path7za.replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`)
  return new Promise((resolve, reject) => {
    const seven = node7z.extractFull(archivePath, path.resolve(outDir), { $bin: bin })
    seven.on('end', resolve)
    seven.on('error', reject)
  })
}
