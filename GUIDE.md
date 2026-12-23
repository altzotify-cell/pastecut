# Pastecut guide

> Made by [altzotify](https://github.com/altzotify-cell)

Pastecut is a local web app. You chat with any LLM (Claude, ChatGPT, Gemini, a local model), paste its reply into Pastecut, and the code lands in a real Remotion project with a live preview. There is no API key, no limit on what the LLM can write, and nothing leaves your computer except what you paste into your own chat.

```
LLM chat  --(you copy)-->  Paste tab  --(Apply)-->  projects/<name>/src  -->  live preview  -->  Render  -->  projects/<name>/renders/*.mp4
    ^                                                                      |
    +-------------------(Ask tab: errors + files, you copy)----------------+
```

## 1. First run

You need **Node.js 18 or newer** (get the LTS version at nodejs.org). Nothing else.

1. Unzip the folder anywhere.
2. Windows: double-click `START.bat`. Mac or Linux: run `./start.sh`.
3. Your browser opens Pastecut at `http://localhost:3333`.
4. Click **Install dependencies** (top right). This downloads Remotion once and takes a few minutes. When it finishes, the preview starts by itself and shows a demo video called Hello.

If port 3333 is busy, an old Pastecut window is probably still open. Close it. Or start on another port with `PORT=3400` (Windows: `set PORT=3400` before running).

### Desktop icon (Windows)

1. Move the Pastecut folder somewhere permanent first, for example `Documents` or `C:\Pastecut`. The Downloads folder is easy to clear by accident.
2. Double-click `CREATE_SHORTCUT.bat`. A Pastecut icon appears on your Desktop.
3. From now on, double-click that icon. It starts Pastecut and opens your browser. The black window waits in the taskbar, and closing it stops Pastecut.

The shortcut points at the folder it was made from. If you move the folder, run `CREATE_SHORTCUT.bat` again. To pin it to the taskbar or Start menu, right-click the Desktop icon and choose "Pin to taskbar" or "Pin to Start".

## 2. The loop

### Step 1: give the LLM the rules (once per chat)

Go to the **Ask** tab and click **Copy project rules**. Paste that into a fresh chat as your first message. It teaches the LLM the reply format, how Remotion works, which packages are installed, and what is already in your project. The LLM will answer "ready".

### Step 2: ask for what you want

Describe the video in plain words, or paste a script, a storyboard, anything. Be specific about size and length, for example "vertical 1080x1920, 12 seconds, a bold intro title, then three stats that slide in".

### Step 3: paste the reply

Copy the whole reply and paste it into the **Paste** tab. Pastecut reads it automatically and shows one card per file:

- **new / changed / same** tells you what will happen to that file. Click **changes** to see a line diff.
- The path is editable. If the LLM forgot a path, Pastecut guesses one and says so.
- Yellow warnings flag things that break Remotion: `Math.random`, `Date.now`, timers, CSS animations, missing `export default`, or a file that looks cut off or partial.
- **npm packages** the LLM asked for appear as chips. `@remotion/*` packages are ticked by default. Tick others only if you recognise them, because LLMs sometimes invent package names.

Click **Apply** (or press Ctrl+Enter). The preview reloads within a second or two.

### Step 4: fix and iterate

- If something looks wrong, go to **Ask**, type what you want changed, tick the files that matter (or **All compositions**), and click **Copy prompt**. Paste it into the same chat. The prompt contains your current code, so the LLM edits the real thing.
- If something broke, click **Grab latest errors** first. It collects the bundler output, type-check output, and failed render output. If the error only appears in the preview itself (a red overlay), copy it from there and paste it into the Errors box.
- Don't like the result? **Undo** (top right) restores the files from before the last apply. You can undo repeatedly.

### Step 5: render

Open the **Render** tab, pick the composition, choose a format, and click **Render**. Use "Half size" for fast drafts. Finished files appear in the list, play inside Pastecut, and are saved in the project's `renders/` folder. The first render downloads a small headless browser (about 100 MB) once.

**Transparent output.** Set Background to **Auto** to follow `meta.transparent: true` in the composition (Auto switches a normal format to **MOV · PNG alpha**, or VP9 to VP9 Alpha). The Format list is split into "Normal video" and "Transparent (alpha)": **MOV · PNG alpha** (try first in VideoPad; large files), **ProRes 4444 alpha** (Premiere / After Effects), **WebM VP9 alpha** (browsers, OBS) and **PNG sequence** (a folder of images). The composition must actually leave the background unpainted. Remotion Studio's preview already shows a checkerboard behind transparent compositions.

**Overlays in the Export tab.** Card 2 lists transparent .mov / .webm renders. Tick the ones to place above the picture and set each start time; each gets its own track (V2, V3, ...) in the Premiere XML and the VideoPad project.

**Preview quality.** The selector above the live preview (25% to 200%) makes the preview lighter or sharper. It only affects the preview and the "Open in a new tab" page, never your renders, and compositions still see their real width and height. Use 25 to 50% when a heavy composition makes playback stutter.

**Render packs and variants.** Tick multiple compositions (use Select all / Select none, and Refresh list if something you added is missing), choose one or more aspect ratios (16:9, 9:16, 1:1, 4:5), then render the selection. Pastecut renders one item at a time, continues past failures, and can skip existing outputs when you resume a batch. Save a selection as a named pack and load it later. Use **Preview sizes (frame 0)** first to render a contact sheet of stills and compare crops before spending time on full videos. Width and height are overridden at render time; your source composition files are not rewritten. For the best results, design responsive compositions using `useVideoConfig()` rather than fixed pixel positions.

## 2b. Projects

The bar at the top has a **project switcher**. Each project has its own videos, assets, voice script, renders, exports and undo history. Click **+ New** to start one (pick a starting point such as Social short 9:16: it only sets the size and a few lines in the LLM rules), or use the **...** menu to duplicate, rename, export as zip, import a zip, or move a project to the `trash/` folder (nothing is deleted). On the **Files** tab, the **Project** card holds notes for the LLM and a **brand kit** (colors, fonts, logo, tone). The LLM receives them with "Copy project rules", and `src/lib/theme.ts` is generated so videos can use them.

**Upgrading from build 5:** extract this zip over your old folder (or copy your old `project/`, `renders/` and `voices/` folders next to the new files) and start Pastecut. It moves everything into `projects/default` and keeps a backup in `backup-build5/`.

**Safe paste.** If a pasted file uses an id another video already has, Pastecut asks: *Replace the old one*, *Keep both* (new id), or *Skip*. After writing, Pastecut checks the project; if the check fails it puts everything back automatically and offers **Copy fix prompt** (a ready message for your LLM), **Apply anyway**, or applying with the broken file disabled. **Files > Project > Check setup** tests that the shared install works.

## 3. Using your own images, video, audio and fonts

On the **Files** tab, drop files into the asset box. They go to the project's `public/` folder. Tell the LLM the file name (the **Ask** tab prompts list your assets automatically), and it will load them with `staticFile('name.png')`.

## 4. Voice and video-editor export (optional)

Pastecut can record a voiceover from a script and hand your video to Premiere Pro or VideoPad with the voice on its own track. It is completely optional: if you never open the **Voice** or **Export** tabs, Pastecut behaves exactly as before. Separate voice, music and SFX tracks are available when needed.

### 4.1 Set up the voice (once)

1. Open the **Voice** tab. The **Setup** card checks for Python. If it is missing, install Python 3.10 or newer from python.org and tick "Add python.exe to PATH". **Chatterbox needs Python 3.11 (or 3.10)**, not 3.12 or newer.
2. Tick the engines you want and click **Install selected**. Progress shows in the log at the bottom. Models download once into `models/`, engines go into `venvs/`. Nothing else on your PC is touched.
3. Pick your engine in the **Voice** card and tune it. Use **Voice lab** to hear a line before committing.

| Engine | Cost | Runs | Download | Notes |
|---|---|---|---|---|
| Edge TTS | free | online | ~1 MB | 400+ voices. "Load all voices" lists every language. |
| Kokoro | free | on your PC | ~350 MB | Fast, very natural, blend two voices. |
| Pocket TTS | free | on your PC | ~1 GB | Light, works on CPU, can clone a voice. Cloning needs a free Hugging Face token and accepting the model terms. |
| Chatterbox | free | on your PC | 1 to 3 GB per model | Best cloning and emotion. Nano and Turbo perform tags like `[laugh]`. A GPU is strongly recommended. |
| ElevenLabs | paid (small free tier) | online | none | Most expressive. Add your key under Setup > API keys. |
| MiniMax | paid | online | none | Add your key under Setup > API keys. |
| Word timing (Whisper) | free | on your PC | ~150 MB | Only for exact word timing when the engine cannot provide it. |

**API keys** are saved in `keys.env` next to `server.js`, never shown again and never sent to your browser. You can paste several keys separated by commas. Pastecut switches to the next one when one runs out. Never share `keys.env`.

**Cloning a voice.** Upload a clean recording of one person, 5 to 15 seconds, no music, ideally a mono 16-bit `.wav`. Other formats are converted for you. Then pick it as the reference voice (Chatterbox) or the voice (Pocket).

### 4.2 Record a script

In the **Script** card each segment is one voice clip. Add segments one by one, or open **Paste a whole script** and split it at blank lines or `---`. Type `[pause]` or `[long pause]` inside a segment for silence. **Generate missing and changed** records only what is new or edited, so a second click costs nothing. **Generate all** re-records everything. Each segment shows **ready**, **changed** or **missing**, plays on its own and can be re-recorded alone. **Build one full voiceover file** joins everything into `public/audio/_voiceover_full.wav`.

Changing a voice setting marks every segment **changed**, because the audio no longer matches.

### 4.3 Use the voice in your animation

Once there is a voiceover, **Copy project rules** and **Copy prompt** on the Ask tab include a short VOICEOVER section, so the LLM knows the segment ids, their times and the helpers:

- `<Voiceover />` plays every segment at the right time. Add it once inside the main composition.
- `<Captions style="karaoke" />` shows word-by-word captions (`plain`, `clean`, `bold`, `karaoke`, `pop`, `pill`, `boxed`, `oneword`).
- `useSegment('intro')` gives `{from, durationInFrames, localFrame, progress, activeWord}` to build a scene around one segment.
- `voice.total` is the voiceover length in seconds, for sizing the video.

The helpers live in `src/lib/voice.tsx` of the project. The timing file `src/voice.generated.ts` is managed by Pastecut and cannot be overwritten by pasted code.

### 4.4 Take it into Premiere Pro or VideoPad

1. On the **Render** tab, tick **Mute audio** (the picture is rendered without sound) and render.
2. On the **Export** tab pick that render, choose Premiere, VideoPad or both, add an optional music bed from the shared **Music Library** or from the project's `public/` assets, then click **Build export**.
3. Everything goes into the project's `exports/<name>-<date>/`, with the project files and a `media/` folder. Keep that folder together.
4. **Premiere Pro:** File > Import and choose the `.xml`. The voice segments also appear as markers.
5. **VideoPad:** File > Open Project and choose the `.vpj`. VideoPad says the file is damaged: click **Try Load**. That only means VideoPad did not save it itself.

Tracks: V1 is your render, A1 is the voiceover (one clip per segment), A2 is the music bed. Audio modes: **Separate tracks** (recommended), **Use the render's own audio** (render without Mute audio) and **Picture only**.

### 4.5 Music ducking and final mix

The **Music Library** tab stores music beds locally in the shared `library/music/` folder. Drag songs onto the tab (several at once) or press **Import music**; WAV, MP3, M4A, OGG, FLAC and AAC work, up to 80 MB each. You can also place pack files in `library/music/packs/` and click **Scan packs folder**. Tracks receive stable ids and are converted to 48 kHz stereo at a matched level. Press **Play** on a track and drag its **Level** slider to hear a different volume while it plays; **Save as default level** remembers it. The scissors trim a song into a new track, the bin deletes it (select several to delete together). Record the licence and author under Details; scanned files start as unverified and imported files default to unknown. Pastecut does not search for or download music.

**Putting music in a video.** Pick a composition in **Use in** and press **Use in composition** on a track. Pastecut adds `export const music = {...}` and `<MusicTrack {...music} />` to that composition, so the song plays in the live preview, in renders and in the export. **In this project** (top of the tab) edits it: level, where it starts, fades, whether it lowers under the voiceover and how far, repeat, mute, trim, remove. Ducking follows the generated voiceover. LLMs can write the same literal; the Ask prompt lists your music ids.

**Hearing the export mix.** In **Export**, choose **From composition** (or any library track), then press **Preview the mix**: it builds a short excerpt with the voice, music and SFX at the levels you set, with the same ducking and loudness as the final mix, and plays it right there. It updates when you change a level. If you want the music as its own track in Premiere or VideoPad, render with **Mute audio** ticked first, otherwise the render already contains it.

In Export, enable **Also create a mastered final_mix.wav** to add a single mixed file to the export's `media/` folder. With **Lower music under speech** enabled, Pastecut detects voice activity and smoothly ducks the music bed during narration. It then measures and masters the mix to the selected loudness target (default **-14 LUFS**, with a -1.5 dBTP true-peak ceiling). The editable voice, music and SFX tracks in the Premiere/VideoPad project remain separate; `final_mix.wav` is an additional ready-mixed file.

## In-app guide and Appearance

Open the guide from the home page (Guide), the project "..." menu (Guide & help) or by pressing `?`. It covers everything in this file and has a search box. **Appearance** (gear, or the home page button) now has a **Style** switch: *Rounded* (pill-shaped, default) or *Sustainable* (straight edges, flat, system fonts, no blur or animation, light on the GPU). Liquid Glass levels Liquid and Pure bend what is behind the glass like a real lens in Chrome and Edge.

**Stuck on something this file does not explain?** Zip the Pastecut folder (leave out `keys.env` and the big `engine/node_modules`, `models`, `venvs` folders), drop it into any LLM chat and ask. The guide page has a ready-made starter prompt.

## 5. What each button does

| Where | Button | What it does |
|---|---|---|
| Top | Install dependencies | Runs `npm install` once in `engine/`, shared by every project. First run only. |
| Top | Restart preview | Restarts the Remotion Studio process (use after new packages or if the preview freezes). |
| Top | Check types | Runs the TypeScript checker. The preview does not type-check, so this catches mistakes the preview ignores. Errors are not always fatal. |
| Top | Undo | Reverts the last apply, delete, or disable. |
| Files | disable / enable | Takes a composition out of the preview without deleting it. |
| Files | delete | Deletes a file (undoable). |
| Render | Background | Auto follows `meta.transparent`; Opaque discards alpha; Transparent requests an alpha-capable output. |
| Render | Render selected | Queues the selected compositions and aspect variants one at a time. |
| Render | Preview variants | Renders frame-zero stills into a contact sheet before full renders. |
| Render | Mute audio | Renders the picture without sound, for editors. |
| Voice | Install selected | Installs the voice engines you ticked. |
| Voice | Generate missing and changed | Records only what is new or edited. |
| Export | Build export | Writes the Premiere / VideoPad project, copies the media and optionally creates a ducked, loudness-mastered `final_mix.wav`. |
| Music Library | Import music / drop files / Scan packs folder | Adds local music beds to the shared catalog. Use in composition puts a song into the preview, render and export. |

## 6. If something breaks

**The whole preview goes blank or shows a build error after an apply.** One broken file stops the whole bundle. Fix it by clicking **Undo**, or **disable** the new composition on the Files tab, or use **Ask > Grab latest errors** and send the LLM the fix prompt.

**"Module not found" for a package.** The LLM used a package without an `NPM:` line. Add the package by pasting `NPM: package-name` into the Paste box and clicking Read reply, or run `npm install package-name` inside `engine/` yourself, then click Restart preview.

**The video flickers or looks different in render than in preview.** Almost always `Math.random()`, `Date.now()`, CSS transitions, or `setTimeout`. Pastecut warns about these when you paste. Ask the LLM to remove them and animate only from `useCurrentFrame()`.

**Render says it cannot download the browser.** You need internet for the first render. Or point Pastecut at a Chrome you already have: set the environment variable `PASTECUT_BROWSER` to the full path of `chrome.exe` before starting.

**Port 3123 is busy** (the preview). Pastecut now picks the next free port by itself and tells you in the log. This usually means an old preview from a previous session is still running. It is harmless, and it goes away when you restart your computer.

**Voice: "Python was not found".** Install Python from python.org with "Add python.exe to PATH" ticked, then close and restart Pastecut.

**Voice: Chatterbox will not install.** It needs Python 3.11 (or 3.10). Install that version next to your current one and restart Pastecut.

**Voice: Pocket TTS cloning fails.** Cloning needs a free Hugging Face token (Voice > Setup > API keys) and you must accept the model terms on its Hugging Face page once.

**Voice: Edge TTS fails with a network error.** Edge voices are generated online. Check your connection, or use Kokoro, which runs offline.

**Voice: the words in captions are off.** Word timing comes from the engine when it can, then Whisper, then an even estimate. Install the Word timing (Whisper) option for the best result.

**VideoPad says the project is damaged.** Click **Try Load**. It only means VideoPad did not save the file itself.

**Premiere cannot find the media.** Keep the whole export folder together and import the `.xml` from inside it.

**You updated Pastecut but nothing changed, or you see a yellow "server is out of date" bar.** The old server is still running. Close its black window (or press Ctrl+C in it), start it again, and refresh the page. Always close the old window before unzipping a new version over the old one.

## 7. Good to know

- **Where things live.** Each project is a folder in `projects/`. Inside it, `src/compositions/` holds your videos (one file each, registered automatically), `public/` holds assets, `renders/` and `exports/` hold output, `.history/` holds the undo snapshots. `engine/` holds the one shared install. `library/voices/`, `models/`, `venvs/` and `keys.env` belong to the optional voice module and are shared by all projects.
- **Edit by hand any time.** A project folder is a normal Remotion project. Open it in VS Code whatever you like, but run Remotion through Pastecut (the install is shared in `engine/`). Pastecut just watches the folder.
- **Pastecut will not overwrite** `src/Root.tsx`, `src/index.ts` or the generated registry, and only writes inside `src/` and `public/`. It refuses paths that try to escape the project. `src/voice.generated.ts` is also managed by the voice module.
- **Security.** The server listens on your machine only and rejects requests from other websites. Pasted code runs in the preview browser and in the render browser, so treat code from an LLM like any code you paste: read what it does if you did not ask for it. Packages run install scripts, which is why non-Remotion packages start unticked.
- **Remotion licensing.** Remotion is free for individuals and small teams. Larger companies need a paid license. Check remotion.dev/license if you use this for a business.
- **Undo does not remove packages** that were already installed.
- **Long videos and heavy effects** render slowly. If a render takes forever, ask the LLM to reduce blur, particle counts, or large shadows, or render at half size first.

## 8. Prompt tips that get better results

- Say the size and duration: "1080x1920, 10 seconds, 30 fps".
- Ask for one composition per reply at first, then combine. Large multi-scene requests are more likely to be cut off.
- Ask for a shared `src/lib/theme.ts` (colors, fonts, spacing) early, so later scenes match.
- If a reply is cut off mid-file, say "continue, resend the full file from the beginning". Pastecut warns about unclosed code blocks.
- When you want a tweak, send the Ask prompt with the file attached, not a description from memory.
- You can use the same chat for a whole video. When the chat gets long and the LLM starts forgetting things, start a new chat, paste the project rules again, and send the current files with Ask.


## Sound Effects Library

The **SFX Library** tab is a local sound catalog. No API, account or online search. Tip: **Hide preview** (top bar) gives the tabs the full width.

1. **Import sounds.** Click **Find Kenney packs on this PC** (looks in Downloads, Desktop, Documents), or paste a folder or zip path, or drop zips and sound files in. Zips and extracted folders both work; the same sound found twice is imported once, and importing again skips everything already there. Packs are kept as they came (no re-encoding, no auditioning). Kenney packs are marked CC0.
2. **Give the LLM the sound ids.** **Copy list for LLM** copies a compact list (one line per category) with the cue instructions. **Save SOUNDS.md** writes the same list to `library/sfx/SOUNDS.md`. The Ask tab prompt includes it automatically.
3. **Pick or fix sounds.** Click a row to play it (Space / arrow keys work). Star favorites, delete one, several (tick the boxes) or a whole pack. Deleting only removes Pastecut's copy; your downloads are untouched.
4. **Trim (optional).** The scissors on a sound, or on a cue, opens a small trimmer: drag the gold handles, set fades and volume, **Save**. It creates a new sound and leaves the original. From a cue it also switches the cue to the trimmed copy.
5. **In this project** lists every cue found in the compositions. Change the time, swap the sound (type or pick an id), volume, mute, remove. These edits are written into the composition's `sfx` list (Undo in the top bar reverts them), so the preview, the render and the export always agree. Cues the LLM could not fill appear as "Needs a sound": pick one from the library, or drag a sound file you downloaded straight onto the row: it is imported, registered and set on that cue.
6. In a composition the LLM writes a literal cue array and renders it with `SfxTrack`:

   ```tsx
   import {SfxTrack} from '../lib/sfx';

   export const sfx = [
     {at: 1.2, id: 'impact/glass-heavy-01', vol: 0.8},
     {at: 4.0, missing: 'glass shatter'},
   ];

   // Inside the composition JSX:
   <SfxTrack cues={sfx} />
   ```

   `at` is the time (in seconds) where the sound's loudest moment lands. Sounds are level-matched on import (a stored `gain`), so `vol: 1` means "normal" for every sound. Unknown ids are warned about on Paste and never replaced.
7. The Export tab adds one clip per cue on **A3** (SFX) in separate-audio mode. Muted cues are skipped. Non-CC0 or unknown licenses go into the generated credits.

The library lives in `library/sfx/` (packs, mine, starter, catalog.json). Only sounds used by the active project are copied into its `public/sfx/`.

**Generated starter sounds** (menu ⋯): twelve whooshes, risers, hits and UI sounds made in code. Useful because Kenney has few whooshes or risers.


## 7. Captions and pronunciation (Phase D)

### Caption presets

The Voice tab now includes project-wide caption defaults: **plain** (white text), **clean**, **bold** (spoken word recoloured), **karaoke**, **pop**, **pill** (spoken word in a pill-shaped box, with its own text colour), **boxed**, **oneword** (one big word at a time), or **off**. A live preview (16:9 or 9:16) sits in the Captions card. Choose top/middle/bottom placement, max words per cue, relative font size, text/highlight colors, uppercase, and portrait safe-zone placement. Each voice segment can override its preset. The Remotion helper `Captions` reads the recorded word timings; it does not invent timing. You can also write a fully custom caption design using `useSegment(id).words`.

Use `<Captions />` for the project preset, or override it in a composition, for example `<Captions style="boxed" position="bottom" maxWords={4} />`. For fully custom styling, use the segment's `words` and frame timing.

**Pronunciation:** rules are `word = respelling`, whole words, not case sensitive, longest rule first; project rules beat global. **Test word** plays your rules without saving (type `word = respelling` to try one first). **Suggest candidates** lists names, acronyms and numbers from the script as chips; click one to add it to the project rules.

**SRT / VTT:** use Export SRT or Export VTT in the Captions card. The files are built from the voice word timings and use the real script spelling.

### Pronunciation dictionary

The **Say it differently** card has a shared global dictionary and a project override. Add one rule per line as `word = respelling`, for example `SQL = sequel`. Matching is case-insensitive and uses word boundaries. The replacement is sent to TTS only: the segment text and captions retain the original spelling. A dictionary change marks only segments whose spoken text is affected as changed. Use **Test word** to audition a candidate and **Suggest candidates** to scan the script for likely names, acronyms and numbers.

### Transcribe imported speech

Install **Word timing (Whisper)** in Voice > Setup, then use **Transcribe imported speech** to select an audio or video file. Whisper runs locally and Pastecut adds the extracted speech as a timed segment, so the normal caption presets and SRT/VTT export work on footage speech as well as generated voiceovers. The imported audio is retained in the project and plays as a voice segment.


### Importing a sound from a URL (optional)
Open **SFX Library**, menu ⋯, **Add from a URL (advanced)**. If yt-dlp is not installed, click **Install yt-dlp**; Pastecut installs it into its own `venvs/core` environment. Paste a public video/audio URL and click **Download audio**. Pastecut extracts audio only as WAV and opens it in the trimmer. Drag the gold handles around the moment you need and click **Save as new sound**.

URL imports are marked **unknown (personal use)** unless you edit the license. Audio from online videos may be copyrighted; only use material you have permission to use. URL import is optional and does not affect normal Pastecut use when yt-dlp is absent.

## Phase G: creative helpers

Open Files > Phase G for one-click scene scaffolds from generated voice segments, reusable transition/lower-third components, optional Lottie/Rive installation, reference-media uploads and local fonts. Scene scaffolds are separate editable compositions with duration and original voice-segment timing noted in the scene. Click **Create scenes from voice** again after adding segments: segments that already have a scene are skipped, nothing is duplicated. Starter components are copied into `src/components/transitions/` and then imported by named export. Each starter shows a preview still, its props and a **copy example** button; if you paste code that imports a starter, Apply copies it for you. **Update to latest starter** replaces your copy with the current version (History can undo). Colour covers (Wipe, ShapeReveal, ColorFlood) cover the screen and then uncover it: `duration` is frames per half, so give the Sequence twice that, and cut your scene at the middle. The props table is in `library/transitions/CATALOG.md`. Reference media lives in `public/references/` (each thumbnail has **copy snippet** and **delete**); fonts live in `public/fonts/` and update `src/lib/fonts.generated.tsx` (each font has **copy usage** and **delete**). The Lottie, Rive and Google Fonts buttons show ✓ installed once the package is in the shared engine, and **Copy Lottie example** / **Copy Rive example** give a starting snippet. The optional Google Fonts helper provides suggested families but needs internet when fonts are loaded; local font uploads are offline. Each font also has **rename / weight**: give Regular and Bold files the same family name and set weight 400 / 700 so `fontWeight` picks the right file (settings live in `fonts.json`). **Install GIF support** and **Install media utilities** add the optional `@remotion/gif` and `@remotion/media-utils`. Render quick presets select the matching aspect variant and output format; they do not automatically redesign a composition for a new ratio. See `reference/PHASE_G_CHARACTER_ANIMATION.md` for character-animation patterns.

## Refresh timing (scenes from voice)

**Create scenes from voice** makes one scene per voice segment. If you later change the script and regenerate the voice, click **Refresh timing** next to it: every scene made from a segment gets the new length. Only the duration changes; your scene code stays as it is. Scenes whose segment no longer exists are listed and left alone.

## 3D with Three.js (optional)

Files > Phase G > **3D with Three.js**. Plain projects never need it.

1. **Install 3D support** (needs internet, once). It adds `@remotion/three`, `three` and `@react-three/fiber` to the shared engine at versions that work together with this Remotion.
2. **Copy 3D example**, paste it to your LLM or into the Paste tab: a spinning cube and an orbiting sphere, driven only by the frame number. The AI primer already tells your LLM the rules (no live clocks, no orbit controls, textures through `staticFile`, one 3D canvas at a time).
3. **WebGL mode** controls how Chrome draws 3D when rendering. *Auto* uses `angle` only when a composition imports `@remotion/three`; everything else renders as before. If a 3D render comes out black or fails, try `swangle` (CPU) or `egl`.

## About

Pastecut is made by [altzotify](https://github.com/altzotify-cell) (https://github.com/altzotify-cell).
