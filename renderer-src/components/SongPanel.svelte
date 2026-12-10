<script>
  import { onMount } from 'svelte'
  import Button from '$components/Button.svelte'
  import XIcon from '$icons/outline/XIcon.svelte'
  import MusicNoteIcon from '$icons/outline/MusicNoteIcon.svelte'
  import VolumeUpIcon from '$icons/solid/VolumeUpIcon.svelte'
  import VolumeOffIcon from '$icons/solid/VolumeOffIcon.svelte'
  import SaveIcon from '$icons/solid/SaveIcon.svelte'
  import FolderOpenIcon from '$icons/solid/FolderOpenIcon.svelte'
  import RefreshIcon from '$icons/solid/RefreshIcon.svelte'
  import DocumentDownloadIcon from '$icons/solid/DocumentDownloadIcon.svelte'

  export let video = null,
    onCloseClick = null

  let details = null
  let loading = true
  let kept = {}
  let format = 'wav'
  let exporting = false
  let exportResult = null
  let exportError = null
  let detecting = false
  let detectError = null
  let midiBusy = false
  let midiResult = null
  let midiError = null

  const STEM_LABELS = {
    vocals: 'Vocals',
    drums: 'Drums',
    bass: 'Bass',
    guitar: 'Guitar',
    piano: 'Piano',
    other: 'Other',
  }

  async function load() {
    loading = true
    details = await window.getSongDetails(video.videoId)
    if (details) {
      const next = {}
      for (const stem of details.stems) {
        next[stem] = kept[stem] ?? true
      }
      kept = next
    }
    loading = false
  }

  onMount(load)

  function toggle(stem) {
    kept = { ...kept, [stem]: !kept[stem] }
    exportResult = null
  }

  function only(mutedStems) {
    const next = {}
    for (const stem of details.stems) {
      next[stem] = !mutedStems.includes(stem)
    }
    kept = next
    exportResult = null
  }

  $: keptList = details ? details.stems.filter((s) => kept[s]) : []

  async function handleExport() {
    exporting = true
    exportError = null
    exportResult = null
    try {
      exportResult = await window.exportMix(video.videoId, {
        keep: keptList,
        format,
        title: video.title,
      })
    } catch (err) {
      exportError = String(err.message || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
    }
    exporting = false
  }

  async function handleDetect() {
    detecting = true
    detectError = null
    try {
      await window.reanalyzeSong(video.videoId, video.title)
      await load()
    } catch (err) {
      detectError = String(err.message || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
    }
    detecting = false
  }

  async function handleDrumMidi() {
    midiBusy = true
    midiError = null
    midiResult = null
    try {
      midiResult = await window.exportDrumMidi(video.videoId, video.title)
    } catch (err) {
      midiError = String(err.message || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
    }
    midiBusy = false
  }

  function formatTime(seconds) {
    const m = Math.floor(seconds / 60)
    const s = Math.floor(seconds - m * 60)
    return `${m}:${String(s).padStart(2, '0')}`
  }

  function fileName(p) {
    return p.split(/[\\/]/).pop()
  }

  $: analysis = details ? details.analysis : null
  $: chords = analysis ? analysis.chords.filter((c) => c.chord !== 'N') : []
</script>

<div
  class="fixed inset-0 z-[9998] flex items-center justify-center bg-slate-950/70 p-4"
  on:click|self={onCloseClick}
  on:keydown={(event) => event.key === 'Escape' && onCloseClick()}
  role="presentation"
>
  <div
    class="flex flex-col w-full max-w-2xl max-h-full overflow-hidden drop-shadow-lg bg-slate-800 text-slate-300 rounded-md border-solid border border-slate-700"
    role="dialog"
    aria-label={video.title}
  >
    <div class="space-x-2 flex flex-row items-center px-4 py-3 border-b border-slate-700">
      <div class="w-6 h-6 grow-0 shrink-0"><MusicNoteIcon /></div>
      <div class="font-bold text-xl truncate">{video.title}</div>
      <div class="w-full grow-1 shrink-1"></div>
      <button class="w-6 h-6 grow-0 shrink-0" on:click={onCloseClick} aria-label="Close">
        <XIcon />
      </button>
    </div>

    <div class="overflow-y-auto px-4 py-3 space-y-4">
      {#if loading && !details}
        <p class="italic">Loading…</p>
      {:else if !details}
        <p>The folder for this song was moved or deleted. Split the song again to get its stems back.</p>
      {:else}
        <section>
          <div class="flex flex-row items-center mb-1">
            <div class="text-lg font-bold">Key, tempo and chords</div>
            <div class="flex-1"></div>
            <button
              class="flex flex-row items-center space-x-1 text-sm text-slate-400 hover:text-slate-200 disabled:opacity-50"
              on:click={handleDetect}
              disabled={detecting}
            >
              <span class="w-4 h-4"><RefreshIcon /></span>
              <span>{detecting ? 'Detecting…' : analysis ? 'Detect again' : 'Detect'}</span>
            </button>
          </div>
          {#if detectError}
            <p class="text-red-400 text-sm mb-1">{detectError}</p>
          {/if}
          {#if analysis}
            <div class="flex flex-row flex-wrap gap-2 mb-2">
              {#if analysis.key}
                <div class="px-3 py-1 rounded-md bg-slate-900 border border-slate-700">
                  <span class="text-slate-400">Key</span>
                  <span class="font-semibold text-slate-100">{analysis.key.name}</span>
                  <span class="text-slate-500 text-sm">(relative {analysis.key.relative})</span>
                </div>
              {/if}
              {#if analysis.tempo}
                <div class="px-3 py-1 rounded-md bg-slate-900 border border-slate-700">
                  <span class="text-slate-400">Tempo</span>
                  <span class="font-semibold text-slate-100">{analysis.tempo.bpm} BPM</span>
                  <span class="text-slate-500 text-sm"
                    >(or {analysis.tempo.halfTime} / {analysis.tempo.doubleTime})</span
                  >
                </div>
              {/if}
            </div>
            {#if chords.length > 0}
              <div class="flex flex-row flex-wrap gap-1 max-h-40 overflow-y-auto">
                {#each chords as c}
                  <div class="px-2 py-0.5 rounded bg-slate-900 text-sm" title={`${c.start}s to ${c.end}s`}>
                    <span class="text-slate-500">{formatTime(c.start)}</span>
                    <span class="font-semibold text-cyan-300">{c.chord}</span>
                  </div>
                {/each}
              </div>
              <p class="text-xs text-slate-500 mt-1">
                Also saved as chords.txt and analysis.json in the song's folder.
              </p>
            {/if}
          {:else if !detecting}
            <p class="italic text-slate-400">Not detected yet for this song.</p>
          {/if}
        </section>

        <section>
          <div class="text-lg font-bold mb-1">Mix</div>
          <p class="text-sm text-slate-400 mb-2">Mute any stems, then export the rest as one file.</p>
          <div class="flex flex-row flex-wrap gap-2 mb-2">
            {#each details.stems as stem}
              <button
                class={'flex flex-row items-center space-x-2 px-3 py-1.5 rounded-md border transition-all ' +
                  (kept[stem]
                    ? 'bg-slate-900 border-cyan-500 text-slate-100'
                    : 'bg-slate-900/40 border-slate-700 text-slate-500 line-through')}
                on:click={() => toggle(stem)}
                aria-pressed={!kept[stem]}
                title={kept[stem] ? 'Click to mute' : 'Click to unmute'}
              >
                <span class="w-4 h-4">
                  {#if kept[stem]}<VolumeUpIcon />{:else}<VolumeOffIcon />{/if}
                </span>
                <span>{STEM_LABELS[stem] || stem}</span>
              </button>
            {/each}
          </div>
          <div class="flex flex-row flex-wrap gap-3 text-sm mb-3">
            <button class="text-slate-400 hover:text-slate-200 underline" on:click={() => only(['vocals'])}
              >Mute vocals</button
            >
            <button class="text-slate-400 hover:text-slate-200 underline" on:click={() => only(['drums'])}
              >Mute drums</button
            >
            <button class="text-slate-400 hover:text-slate-200 underline" on:click={() => only(['guitar'])}
              >Mute guitar</button
            >
            <button class="text-slate-400 hover:text-slate-200 underline" on:click={() => only([])}
              >Unmute all</button
            >
          </div>
          <div class="flex flex-row items-center space-x-2">
            <select
              class="border-solid border border-slate-700 bg-slate-900 text-slate-300 focus:outline-none focus:ring focus:ring-cyan-300 px-2 py-2 rounded-md"
              bind:value={format}
            >
              <option value="wav">WAV</option>
              <option value="flac">FLAC</option>
              <option value="mp3">MP3</option>
            </select>
            <Button
              Icon={SaveIcon}
              text={exporting ? 'Exporting…' : 'Export mix'}
              disabled={exporting || keptList.length === 0}
              onClick={exporting || keptList.length === 0 ? null : handleExport}
            />
            <Button Icon={FolderOpenIcon} text="Open folder" onClick={() => window.openStemsPath(video)} />
          </div>
          {#if keptList.length === 0}
            <p class="text-sm text-amber-400 mt-2">Unmute at least one stem to export.</p>
          {/if}
          {#if exportError}
            <p class="text-sm text-red-400 mt-2">{exportError}</p>
          {/if}
          {#if exportResult}
            <p class="text-sm text-slate-300 mt-2">
              Saved <span class="font-semibold">{fileName(exportResult)}</span>.
              <button class="underline text-cyan-300" on:click={() => window.showFileInFolder(exportResult)}
                >Show in folder</button
              >
            </p>
          {/if}
        </section>

        {#if details.stems.includes('drums')}
          <section>
            <div class="text-lg font-bold mb-1">Drums to MIDI</div>
            <p class="text-sm text-slate-400 mb-2">
              Writes the kick, snare and closed hi-hat from the drums stem as a MIDI file at the song's tempo.
            </p>
            <Button
              Icon={DocumentDownloadIcon}
              text={midiBusy ? 'Converting…' : 'Drums to MIDI'}
              disabled={midiBusy}
              onClick={midiBusy ? null : handleDrumMidi}
            />
            {#if midiError}
              <p class="text-sm text-red-400 mt-2">{midiError}</p>
            {/if}
            {#if midiResult}
              <p class="text-sm text-slate-300 mt-2">
                Saved <span class="font-semibold">{fileName(midiResult.path)}</span> at {midiResult.bpm} BPM:
                {midiResult.counts.kick} kicks, {midiResult.counts.snare} snares, {midiResult.counts.hihat} hi-hats.
                <button class="underline text-cyan-300" on:click={() => window.showFileInFolder(midiResult.path)}
                  >Show in folder</button
                >
              </p>
            {/if}
          </section>
        {/if}
      {/if}
    </div>
  </div>
</div>
