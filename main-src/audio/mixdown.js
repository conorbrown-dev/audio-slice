// Builds the ffmpeg arguments that add the chosen stems back together into one file.
// Stems are summed at full level (no normalising), so a mix with nothing muted
// matches the original song and a mix without vocals is the song minus the vocals.

const FORMAT_ARGS = {
  wav: ['-c:a', 'pcm_s16le'],
  flac: ['-compression_level', '5'],
  mp3: ['-q:a', '0'],
}

export const MIX_FORMATS = Object.keys(FORMAT_ARGS)

export function buildMixdownArgs(inputPaths, outputPath, format) {
  if (!inputPaths || inputPaths.length === 0) {
    throw new Error('Pick at least one stem to keep in the mix')
  }
  const formatArgs = FORMAT_ARGS[format]
  if (!formatArgs) {
    throw new Error(`Unsupported format: ${format}`)
  }
  const args = ['-y']
  for (const input of inputPaths) {
    args.push('-i', input)
  }
  if (inputPaths.length > 1) {
    args.push('-filter_complex', `amix=inputs=${inputPaths.length}:duration=longest:normalize=0`)
  }
  args.push(...formatArgs, outputPath)
  return args
}

// "Song - mix without vocals and drums", or "Song - vocals only" when one stem is kept.
export function mixFileName(songTitle, allStemNames, keptStemNames, format) {
  const muted = allStemNames.filter((name) => !keptStemNames.includes(name))
  let label
  if (muted.length === 0) {
    label = 'full mix'
  } else if (keptStemNames.length === 1) {
    label = `${keptStemNames[0]} only`
  } else {
    const list =
      muted.length === 1
        ? muted[0]
        : `${muted.slice(0, -1).join(', ')} and ${muted[muted.length - 1]}`
    label = `mix without ${list}`
  }
  const prefix = songTitle ? `${songTitle} - ` : ''
  return `${prefix}${label}.${format}`
}
