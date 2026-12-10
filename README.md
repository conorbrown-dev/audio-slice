# Audio Slice

Audio Slice splits a song into stems on your own computer, lets you mute any of them and export the rest as one file, and reads the song's key, tempo and chords. There's no subscription and no cap on how many songs or stems you split.

It is built on [StemRoller](https://github.com/stemrollerapp/stemroller), which runs Meta's [Demucs](https://github.com/facebookresearch/demucs) model locally. On Windows it uses an NVIDIA GPU through CUDA when one is present.

## What it does

- **6 stems by default:** vocals, drums, bass, guitar, piano and other. You can switch to the 4-stem models in Preferences.
- **Mute and export:** click a finished song to open it, mute any stems (vocals, say) and export the rest as WAV, FLAC or MP3.
- **Key, tempo and chords:** detected after each split and saved next to the stems as `analysis.json` and `chords.txt`. Tempo comes from the drum stem, and key and chords from the bass, guitar, piano and other stems.
- **Drums to MIDI:** in a song with a drums stem, press **Drums to MIDI** to save `<song> - drums.mid` next to the stems. It holds kick (note 36), snare (38) and closed hi-hat (42) on the General MIDI drum channel, at the detected tempo, ready to drag into a DAW.
- **Local files or YouTube search:** drop an audio file on the window, or search and click **Split**.

Detection is heuristic. Tempo can come out at half or double the real value, so the app shows both. Chords cover major, minor, power chords, 7, m7 and maj7. Drums to MIDI only knows kick, snare and closed hi-hat, so toms and cymbals come out as one of those or not at all, and a hi-hat played on the same beat as a snare is usually left out.

## Run it on Windows

You need [Git](https://git-scm.com/download/win) and [Node.js](https://nodejs.org/) 22 or newer.

```
git clone https://github.com/conorbrown-dev/audio-slice.git
cd audio-slice
npm ci
npm run download-third-party-apps
npm run dev
```

`download-third-party-apps` fetches the CUDA build of Demucs, the models, ffmpeg and yt-dlp, a few GB in all. Running it again skips what you already have and updates yt-dlp, which is worth doing if YouTube downloads start failing.

To build a standalone app instead of running from source:

```
npm run build:win
```

The app lands in `dist/win-unpacked/Audio Slice.exe`.

Stems and mixes are saved under `Music\Audio Slice` unless you pick another folder in Preferences.

## macOS

The same steps work with `npm run build:mac`. The Mac build is x64 and runs on Apple Silicon through Rosetta, on the CPU, so it's much slower than a Windows PC with an NVIDIA card.

## Tests

```
npm test
```

The detection tests use synthesized audio. The ffmpeg tests run only when `ffmpeg` is on your PATH.

## License

StemRoller is released under your choice of the Unlicense or MIT No Attribution. Audio Slice keeps the same terms. See [LICENSE](LICENSE).
