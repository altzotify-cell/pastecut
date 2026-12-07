'use strict';
/* The in-app guide. It lives in its own view (#guideView), opened from the home page, the project "..." menu, the
   Appearance window or the ? key, so it never adds anything to the workspace top bar.
   Content is plain data below: edit the SECTIONS array to change the guide. The search box filters the sections. */
(() => {
  const ASK_PROMPT = [
    "I'm attaching the full Pastecut folder as a zip. Pastecut is a local video studio (Node.js + Remotion) where I paste LLM replies and get a live preview, renders and editor exports.",
    '',
    'Please read GUIDE.md, HANDOFF.md and prompts/PRIMER.md first. Whenever you need the exact behaviour of a tab or button, look in web/ (the interface) and server.js (what it does).',
    '',
    'Then answer my question. Name the tab and the button to click, keep it short and practical, and if the files do not cover something, say so instead of guessing.',
    '',
    'My question: ',
  ].join('\n');

  const SECTIONS = [
    {
      id: 'start', title: 'Start here', html: `
      <div class="eyebrow">The idea</div>
      <h2>Chat with any LLM, paste the reply, get a real video project</h2>
      <p>Pastecut is a local web app that wraps <b>Remotion</b>. You describe a video to any LLM (Claude, ChatGPT, Gemini or a local model), copy its reply, and paste it into Pastecut. The code lands in a real Remotion project with a live preview, then you render it or hand it to your video editor. There is no API key and nothing leaves your computer except what you paste into your own chat.</p>
      <div class="g-flow"><span>LLM chat</span><i>&rarr;</i><span>Paste tab</span><i>&rarr;</i><span>Apply</span><i>&rarr;</i><span>Live preview</span><i>&rarr;</i><span>Render</span><i>&rarr;</i><span>mp4 / mov / editor project</span></div>
      <p class="muted small">Something not working or unclear? <a class="link" data-goto="ask-ai">Drop the whole Pastecut zip into an AI and ask it</a>: it can read every file and answer for your exact setup.</p>` },

    {
      id: 'first-run', title: 'First run', html: `
      <h2>First run</h2>
      <p>You need <b>Node.js 18 or newer</b> (the LTS version from nodejs.org). Nothing else.</p>
      <ol class="g-steps">
        <li><span class="g-num">1</span><div>Unzip the Pastecut folder somewhere permanent (for example <code>Documents</code>), not in Downloads.</div></li>
        <li><span class="g-num">2</span><div>Windows: double-click <code>START.bat</code>. Mac or Linux: run <code>./start.sh</code>. A black window opens and stays open while Pastecut runs.</div></li>
        <li><span class="g-num">3</span><div>Your browser opens <code>http://localhost:3333</code>. If it does not, open that address yourself.</div></li>
        <li><span class="g-num">4</span><div>Open a project, then click <b>Install deps</b> in the top bar. This downloads Remotion once and takes a few minutes. When it ends the preview starts by itself with a demo video called Hello.</div></li>
      </ol>
      <p><b>Port 3333 busy?</b> An old Pastecut window is probably still open: close it. Or start on another port: set <code>PORT=3400</code> first (Windows: <code>set PORT=3400</code>).</p>
      <p><b>Desktop icon (Windows).</b> Move the folder somewhere permanent, then double-click <code>CREATE_SHORTCUT.bat</code>. Use the new Desktop icon from now on. If you move the folder, run it again.</p>
      <p><b>Updating.</b> Close the old black window before unzipping a new version over the old one, then start again. A yellow "server is out of date" bar means the old server is still running.</p>` },

    {
      id: 'loop', title: 'The loop', html: `
      <h2>The loop, step by step</h2>
      <ol class="g-steps">
        <li><span class="g-num">1</span><div><b>Give the LLM the rules (once per chat).</b> <i>Ask</i> tab &rarr; <b>Copy project rules</b>, paste it as your first message. It teaches the LLM the reply format, how Remotion works, which packages exist and what is already in your project. It answers "ready".</div></li>
        <li><span class="g-num">2</span><div><b>Ask for what you want.</b> Plain words, a script or a storyboard. Say the size and length: "vertical 1080x1920, 12 seconds, bold intro title, then three stats that slide in".</div></li>
        <li><span class="g-num">3</span><div><b>Paste the reply.</b> Copy the whole reply into the <i>Paste</i> tab. Pastecut reads it and shows one card per file: <b>new</b>, <b>changed</b> or <b>same</b> (click <b>changes</b> for a line diff). Paths are editable. Yellow warnings flag things that break Remotion (<code>Math.random</code>, <code>Date.now</code>, timers, CSS animations, a missing <code>export default</code>, a file that looks cut off). Packages the LLM asked for appear as chips; <code>@remotion/*</code> ones are ticked, tick others only if you recognise them.</div></li>
        <li><span class="g-num">4</span><div><b>Apply.</b> Click <b>Apply</b> or press <kbd>Ctrl</kbd>+<kbd>Enter</kbd>. The preview reloads within a second or two.</div></li>
        <li><span class="g-num">5</span><div><b>Fix and iterate.</b> On the <i>Ask</i> tab type what you want changed, tick the files that matter (or <b>All compositions</b>) and <b>Copy prompt</b>. If something broke click <b>Grab latest errors</b> first. Paste it into the same chat. Don't like the result? <b>Undo</b> in the top bar restores the files from before the last apply, as many times as you need.</div></li>
        <li><span class="g-num">6</span><div><b>Render.</b> <i>Render</i> tab &rarr; pick the composition and format &rarr; <b>Render</b>. Use <i>More options &rarr; Half size</i> for fast drafts. The first render downloads a small headless browser (about 100 MB) once.</div></li>
      </ol>
      <h3>Safe paste</h3>
      <p>If a pasted file uses an id another video already has, Pastecut asks: <b>Replace the old one</b>, <b>Keep both</b> (new id) or <b>Skip</b>. After writing, it checks the project; if the check fails it puts everything back by itself and offers <b>Copy fix prompt</b> (a ready message for your LLM), <b>Apply anyway</b>, or applying with the broken file disabled.</p>` },

    {
      id: 'tabs', title: 'The tabs', html: `
      <h2>What each tab is for</h2>
      <p>The tabs sit under the top bar. A thin divider separates the everyday tabs (Paste, Ask, Files), the output tabs (Render, Voice, Export) and the two libraries.</p>
      <div class="g-grid">
        <div class="g-mini"><b>Paste</b><p>Paste an LLM reply, review the files and Apply. <i>Deep check after applying</i> also asks Remotion to list the compositions (slower, catches more).</p></div>
        <div class="g-mini"><b>Ask</b><p>Builds prompts for the LLM: project rules, your request, current files and errors, ready to copy.</p></div>
        <div class="g-mini"><b>Files</b><p>Project notes and brand kit, compositions (disable / delete), assets, creative tools (Phase G), all source files and History.</p></div>
        <div class="g-mini"><b>Render</b><p>MP4, WebM, GIF, ProRes, transparent overlays and PNG stills. Batch sizes, saved packs.</p></div>
        <div class="g-mini"><b>Voice</b><p>Optional. Record a voiceover from a script with several engines, captions, pronunciation, transcription.</p></div>
        <div class="g-mini"><b>Export</b><p>Optional. Premiere Pro or VideoPad project with voice, music and SFX on their own tracks, plus a mastered mix.</p></div>
        <div class="g-mini"><b>SFX Library</b><p>A local sound-effect catalog (Kenney packs and your own), trimmer and per-project cues.</p></div>
        <div class="g-mini"><b>Music Library</b><p>Local music beds with live level, trim, ducking under speech and "use in composition".</p></div>
      </div>

      <h3>Files tab in detail</h3>
      <ul>
        <li><b>Project card:</b> notes for the LLM and a brand kit (colors, fonts, logo, tone). The LLM receives them with Copy project rules, and <code>src/lib/theme.ts</code> is generated so videos can use them. <b>Check setup</b> tests that the shared install works.</li>
        <li><b>Compositions:</b> <b>disable / enable</b> takes a video out of the preview without deleting it; <b>delete</b> removes a file (undoable).</li>
        <li><b>Assets in public/:</b> drop images, video, audio and fonts. Tell the LLM the file name (the Ask prompts list them) and it loads them with <code>staticFile('name.png')</code>.</li>
        <li><b>Phase G · Creative tools</b> (collapsed): <b>Create scenes from voice</b> and <b>Refresh timing</b> (updates scene lengths after you change the voice), starter transitions and lower-thirds with previews and <b>copy example</b>, optional Lottie / Rive / GIF / media-utils installs, <b>3D with Three.js</b> (install, copy a working example, choose the WebGL mode), reference footage in <code>public/references/</code>, local fonts (upload, rename, weight) and Google Fonts suggestions.</li>
        <li><b>All source files</b> and <b>History</b> (every undo snapshot) are collapsed too. <b>Open project folder</b> opens it in your file manager.</li>
      </ul>

      <h3>Render tab in detail</h3>
      <ul>
        <li><b>Type:</b> Video or Single frame (PNG). <b>Format:</b> normal video (MP4 H.264 / H.265, WebM, ProRes, GIF) or transparent: <b>MOV &middot; PNG alpha</b> (try first in VideoPad; large), <b>ProRes 4444 alpha</b> (Premiere / After Effects), <b>WebM VP9 alpha</b> (browsers, OBS), <b>PNG sequence</b>.</li>
        <li><b>More options:</b> size (quarter to 2x), frame range like <code>0-89</code>, background (<b>Auto</b> follows <code>meta.transparent</code>, Opaque, Transparent) and <b>Mute audio</b> (silent picture, for editors).</li>
        <li><b>Batch</b> (collapsed): tick several compositions and aspect ratios (16:9, 9:16, 1:1, 4:5), choose a quick preset, save a selection as a pack, <b>Preview sizes (frame 0)</b> for a contact sheet, then <b>Render selected</b>. One at a time, continues past failures, can skip outputs that already exist.</li>
      </ul>` },

    {
      id: 'projects', title: 'Projects', html: `
      <h2>Projects</h2>
      <p>Open Pastecut and you land on the <b>home page</b>: pick a project card, or press <b>Open active project</b>. Inside the workspace the project switcher is in the top bar. Each project has its own videos, assets, voice script, renders, exports and undo history.</p>
      <ul>
        <li><b>+ New</b> starts a project. Pick a starting point (for example Social short 9:16); it only sets the size and a few lines in the LLM rules.</li>
        <li><b>The &ctdot; menu</b> next to it: Duplicate, Rename, Export as zip, Import a zip, Open project folder, Move to trash (nothing is deleted, it goes to <code>trash/</code>), and this guide.</li>
        <li>Click the <b>Pastecut logo</b> (top left) to go back to the home page at any time.</li>
      </ul>` },

    {
      id: 'topbar', title: 'Top bar & layout', html: `
      <h2>Top bar and layout</h2>
      <table>
        <tr><th>Control</th><th>What it does</th></tr>
        <tr><td>Status dot</td><td>Shows whether the Remotion preview is running.</td></tr>
        <tr><td>Install deps</td><td>Runs <code>npm install</code> once in <code>engine/</code>, shared by every project. First run only; hidden afterwards.</td></tr>
        <tr><td>Restart</td><td>Restarts the preview process (after new packages, or if the preview freezes).</td></tr>
        <tr><td>Hide preview</td><td>Gives the tabs the full width. Remembered.</td></tr>
        <tr><td>Check types</td><td>Runs the TypeScript checker. The preview does not type-check, so this catches mistakes it ignores. Errors are not always fatal.</td></tr>
        <tr><td>Undo</td><td>Reverts the last apply, delete or disable. Press again to go further back.</td></tr>
        <tr><td>&#9881;</td><td>Appearance: style, theme, accent and glass.</td></tr>
      </table>
      <p>Drag the thin bar between the tabs and the preview to resize (double-click it to reset; with the bar focused, arrow keys nudge it). The <b>Log</b> strip under the preview shows server and build output; a red dot means an error arrived while it was collapsed.</p>` },

    {
      id: 'voice', title: 'Voice & captions', html: `
      <h2>Voice and captions (optional)</h2>
      <p>If you never open the Voice or Export tabs, Pastecut behaves exactly as before.</p>
      <h3>Set it up once</h3>
      <ol>
        <li>Open <b>Voice</b>. The Setup card checks for Python (3.10 or newer from python.org, "Add python.exe to PATH" ticked; <b>Chatterbox needs 3.11 or 3.10</b>).</li>
        <li>Tick the engines you want and <b>Install selected</b>. Models download once into <code>models/</code>, engines into <code>venvs/</code>.</li>
      </ol>
      <table>
        <tr><th>Engine</th><th>Cost</th><th>Runs</th><th>Notes</th></tr>
        <tr><td>Edge TTS</td><td>free</td><td>online</td><td>400+ voices, tiny download.</td></tr>
        <tr><td>Kokoro</td><td>free</td><td>your PC</td><td>~350 MB, fast and natural, can blend two voices.</td></tr>
        <tr><td>Pocket TTS</td><td>free</td><td>your PC</td><td>~1 GB, works on CPU, can clone a voice (needs a free Hugging Face token).</td></tr>
        <tr><td>Chatterbox</td><td>free</td><td>your PC</td><td>1 to 3 GB per model, best cloning and emotion, GPU recommended.</td></tr>
        <tr><td>ElevenLabs / MiniMax</td><td>paid</td><td>online</td><td>Add your key under Setup &rarr; API keys.</td></tr>
        <tr><td>Whisper (word timing)</td><td>free</td><td>your PC</td><td>~150 MB, exact word timing and transcribing speech from files.</td></tr>
      </table>
      <p>API keys are saved in <code>keys.env</code>, never shown again and never sent to your browser. Never share that file.</p>
      <h3>Record a script</h3>
      <p>Each segment in the <b>Script</b> card is one voice clip. Add them one by one or use <b>Paste a whole script</b> (split at blank lines or <code>---</code>). <code>[pause]</code> and <code>[long pause]</code> add silence. <b>Generate missing and changed</b> records only what is new, so a second click costs nothing. Changing a voice setting marks every segment <i>changed</i>. <b>Build one full voiceover file</b> joins everything.</p>
      <h3>Use it in a video</h3>
      <ul>
        <li><code>&lt;Voiceover /&gt;</code> plays every segment at the right time (add once to the main composition).</li>
        <li><code>&lt;Captions style="karaoke" /&gt;</code>: styles <code>plain</code>, <code>clean</code>, <code>bold</code>, <code>karaoke</code>, <code>pop</code>, <code>pill</code>, <code>boxed</code>, <code>oneword</code>.</li>
        <li><code>useSegment('intro')</code> gives timing for one scene; <code>voice.total</code> is the voiceover length.</li>
      </ul>
      <p>Once a voiceover exists, the Ask prompts include a short VOICEOVER section so the LLM knows the segment ids and helpers. The <b>Captions</b> card has a live 16:9 / 9:16 preview, placement, words per cue and SRT / VTT export. <b>Say it differently</b> is the pronunciation dictionary (<code>SQL = sequel</code>): it changes only what is spoken, never the caption spelling. <b>Transcribe imported speech</b> (Whisper) turns footage speech into timed captions.</p>` },

    {
      id: 'editors', title: 'Premiere & VideoPad', html: `
      <h2>Take it into Premiere Pro or VideoPad</h2>
      <ol class="g-steps">
        <li><span class="g-num">1</span><div><b>Render</b> tab: tick <b>Mute audio</b> (silent picture) and render.</div></li>
        <li><span class="g-num">2</span><div><b>Export</b> tab: pick that render, choose Premiere, VideoPad or both, optionally add a music bed (from the Music Library, or "From composition"), then <b>Build export</b>.</div></li>
        <li><span class="g-num">3</span><div>Everything goes into the project's <code>exports/&lt;name&gt;-&lt;date&gt;/</code> with a <code>media/</code> folder. Keep that folder together.</div></li>
        <li><span class="g-num">4</span><div><b>Premiere:</b> File &rarr; Import and choose the <code>.xml</code>. Voice segments also appear as markers.</div></li>
        <li><span class="g-num">5</span><div><b>VideoPad:</b> File &rarr; Open Project and choose the <code>.vpj</code>. It says the file is damaged: click <b>Try Load</b>. That only means VideoPad did not save it itself.</div></li>
      </ol>
      <p>Tracks: <b>V1</b> your render, <b>A1</b> voiceover (one clip per segment), <b>A2</b> music bed, <b>A3</b> sound effects. Transparent renders can be placed as overlay tracks (V2, V3 ...) from the Export tab's overlay card. <b>Hear the mix</b> builds a short excerpt with the same ducking and loudness as the final mix. <b>Also create a mastered final_mix.wav</b> adds one ready-mixed file (default -14 LUFS, -1.5 dBTP) next to the editable tracks.</p>` },

    {
      id: 'audio', title: 'SFX & Music libraries', html: `
      <h2>Sound effects and music</h2>
      <h3>SFX Library</h3>
      <ol>
        <li><b>Import.</b> <b>Find Kenney packs on this PC</b> (looks in Downloads, Desktop, Documents), paste a folder or zip path, or drop zips and sound files in. The same sound found twice is imported once. Nothing is re-encoded.</li>
        <li><b>Give the LLM the ids.</b> <b>Copy list for LLM</b> copies a compact list with cue instructions; the Ask prompt includes it automatically. <b>Save SOUNDS.md</b> writes it to <code>library/sfx/</code>.</li>
        <li><b>Pick and fix.</b> Click a row to play (<kbd>Space</kbd>, <kbd>&uarr;</kbd> <kbd>&darr;</kbd> work). Star favourites; delete one, several or a whole pack (your downloads are untouched).</li>
        <li><b>Trim.</b> The scissors open a small trimmer: drag the gold handles, set fades and volume, Save. It creates a NEW sound and leaves the original.</li>
        <li><b>In this project</b> lists every cue found in your compositions: change time, swap the sound, volume, mute or remove. Edits are written into the composition, so preview, render and export agree. If the list warns that a composition never renders <code>&lt;SfxTrack&gt;</code>, press <b>Add it for me</b>.</li>
      </ol>
      <p>The &ctdot; menu there can generate twelve starter sounds (whooshes, risers, hits, UI) made in code, because Kenney has few whooshes.</p>
      <h3>Music Library</h3>
      <p>Drag songs onto the tab (several at once) or press <b>Import music</b>; WAV, MP3, M4A, OGG, FLAC and AAC up to 80 MB. Press <b>Play</b> and drag the <b>Level</b> slider to hear a different volume while it plays; <b>Save as default level</b> remembers it. Record licence and author under Details. Pastecut never searches for or downloads music.</p>
      <p>To put a song in a video, pick a composition in <b>Use in</b> and press <b>Use in composition</b>. <b>In this project</b> then edits level, start, fades, ducking under the voice, loop and mute. It plays in the preview, in renders and in the export.</p>` },

    {
      id: 'appearance', title: 'Appearance', html: `
      <h2>Appearance</h2>
      <p>Open it with <b>&#9881; Appearance</b> on the home page, the gear in the workspace top bar, or the guide header. Everything is remembered in your browser.</p>
      <div class="g-grid">
        <div class="g-mini"><b>Style: Rounded (pills)</b><p>The default. Pill-shaped buttons and fields, soft corners, glass surfaces.</p></div>
        <div class="g-mini"><b>Style: Sustainable (straight edges)</b><p>A plain, flat look based on sustainable web design: square corners, solid colours, system fonts (no font download), no blur, shadows, background art or animation. Lighter on the GPU and battery. Glass settings are ignored while it is on.</p></div>
        <div class="g-mini"><b>Theme</b><p>Original (navy), Dark or Light, with any accent colour you like.</p></div>
        <div class="g-mini"><b>Liquid Glass</b><p>Solid, Frosted, Matte, Liquid and Pure. Liquid and Pure bend what is behind the glass at its edges like a real lens (Chrome, Edge and other Chromium browsers; other browsers show the same glass without the bending).</p></div>
      </div>
      <p>Glass tint colours the glass itself. <b>Reset appearance</b> returns every setting to the default.</p>` },

    {
      id: 'shortcuts', title: 'Shortcuts', html: `
      <h2>Keyboard shortcuts</h2>
      <table>
        <tr><th>Keys</th><th>Where</th><th>Does</th></tr>
        <tr><td><kbd>Ctrl</kbd> + <kbd>Enter</kbd></td><td>Paste box</td><td>Read the reply and Apply.</td></tr>
        <tr><td><kbd>?</kbd></td><td>Anywhere (not while typing)</td><td>Open this guide.</td></tr>
        <tr><td><kbd>Esc</kbd></td><td>Guide, dialogs</td><td>Close / go back.</td></tr>
        <tr><td><kbd>&larr;</kbd> <kbd>&rarr;</kbd> (<kbd>Shift</kbd> = bigger steps)</td><td>Panel divider</td><td>Resize the tabs / preview split. <kbd>Enter</kbd> or <kbd>Home</kbd> resets.</td></tr>
        <tr><td><kbd>Space</kbd>, <kbd>&uarr;</kbd>, <kbd>&darr;</kbd></td><td>SFX list</td><td>Play, move between sounds.</td></tr>
        <tr><td><kbd>Enter</kbd></td><td>Test word (Voice)</td><td>Play the pronunciation test.</td></tr>
        <tr><td><kbd>Esc</kbd></td><td>A cue field (SFX)</td><td>Undo the edit in that field.</td></tr>
      </table>` },

    {
      id: 'fixes', title: 'If something breaks', html: `
      <h2>If something breaks</h2>
      <details><summary>The preview goes blank or shows a build error after Apply</summary><p>One broken file stops the whole bundle. Click <b>Undo</b>, or <b>disable</b> the new composition on the Files tab, or use <i>Ask &rarr; Grab latest errors</i> and send the LLM the fix prompt.</p></details>
      <details><summary>"Module not found" for a package</summary><p>The LLM used a package without an <code>NPM:</code> line. Paste <code>NPM: package-name</code> into the Paste box and click Read reply, or run <code>npm install package-name</code> inside <code>engine/</code>, then click Restart.</p></details>
      <details><summary>The render flickers or differs from the preview</summary><p>Almost always <code>Math.random()</code>, <code>Date.now()</code>, CSS transitions or <code>setTimeout</code>. Ask the LLM to remove them and animate only from <code>useCurrentFrame()</code>.</p></details>
      <details><summary>Render cannot download the browser</summary><p>The first render needs internet. Or point Pastecut at a Chrome you already have: set <code>PASTECUT_BROWSER</code> to the full path of <code>chrome.exe</code> before starting.</p></details>
      <details><summary>Port 3123 (the preview) is busy</summary><p>Pastecut picks the next free port by itself and says so in the log. Usually an old preview is still running; it goes away after a restart.</p></details>
      <details><summary>Voice: "Python was not found" / Chatterbox will not install</summary><p>Install Python from python.org with "Add python.exe to PATH" ticked and restart Pastecut. Chatterbox needs Python 3.11 (or 3.10): install it next to your current one.</p></details>
      <details><summary>Voice: Pocket TTS cloning fails / Edge TTS network error</summary><p>Cloning needs a free Hugging Face token (Voice &rarr; Setup &rarr; API keys) and you must accept the model terms once on its page. Edge voices are generated online; check your connection or use Kokoro, which runs offline.</p></details>
      <details><summary>Caption words look off</summary><p>Word timing comes from the engine when possible, then Whisper, then an even estimate. Install <b>Word timing (Whisper)</b> for the best result.</p></details>
      <details><summary>VideoPad says the project is damaged / Premiere cannot find the media</summary><p>VideoPad: click <b>Try Load</b>. Premiere: keep the whole export folder together and import the <code>.xml</code> from inside it.</p></details>
      <details><summary>I updated Pastecut but nothing changed</summary><p>The old server is still running. Close its black window (or press <kbd>Ctrl</kbd>+<kbd>C</kbd> in it), start again and refresh the page.</p></details>
      <details><summary>The "&ctdot;" menu or a button looks wrong after changing the style</summary><p>Refresh the page once. If it still looks odd, open Appearance and press <b>Reset appearance</b>.</p></details>` },

    {
      id: 'tips', title: 'Prompt tips', html: `
      <h2>Prompts that get better results</h2>
      <ul>
        <li>Say the size and duration: "1080x1920, 10 seconds, 30 fps".</li>
        <li>Ask for one composition per reply at first, then combine. Big multi-scene requests are more likely to be cut off.</li>
        <li>Ask for a shared <code>src/lib/theme.ts</code> (colors, fonts, spacing) early so later scenes match.</li>
        <li>If a reply is cut off mid-file, say "continue, resend the full file from the beginning". Pastecut warns about unclosed code blocks.</li>
        <li>For a tweak, send the Ask prompt with the file attached, not a description from memory.</li>
        <li>When the chat gets long and the LLM forgets things, start a new chat, paste the project rules again and send the current files with Ask.</li>
      </ul>
      <h3>Good to know</h3>
      <ul>
        <li>Each project is a normal Remotion project in <code>projects/</code>: <code>src/compositions/</code> (one video per file), <code>public/</code> (assets), <code>renders/</code>, <code>exports/</code>, <code>.history/</code> (undo). The shared install lives in <code>engine/</code>.</li>
        <li>Pastecut never overwrites <code>src/Root.tsx</code>, <code>src/index.ts</code> or the generated registry, and only writes inside <code>src/</code> and <code>public/</code>.</li>
        <li>The server listens on your machine only. Pasted code runs in the preview and render browsers, so treat LLM code like any code you paste. Packages run install scripts, which is why non-Remotion packages start unticked.</li>
        <li>Remotion is free for individuals and small teams; larger companies need a license (remotion.dev/license).</li>
        <li>Undo does not remove packages that were already installed.</li>
      </ul>` },

    {
      id: 'ask-ai', title: 'Ask an AI anything', callout: true, html: `
      <div class="eyebrow">Still stuck?</div>
      <h2>Drop the whole zip into an AI and ask</h2>
      <p>Whatever this guide does not explain, or you still do not understand, can be answered by an LLM that has the whole Pastecut folder in front of it. The files describe the app exactly (the guide, the hand-off notes, the interface code and the server), so it can tell you which tab and button to use for <i>your</i> situation, and why something is failing.</p>
      <ol class="g-steps">
        <li><span class="g-num">1</span><div><b>Zip the Pastecut folder</b> (right-click &rarr; Send to &rarr; Compressed folder on Windows). The zip you downloaded works as it is. <b>Leave <code>keys.env</code> out</b> (it holds your API keys) and skip the big folders <code>engine/node_modules</code>, <code>models</code>, <code>venvs</code> and any <code>renders</code> / <code>exports</code>, so the zip stays small.</div></li>
        <li><span class="g-num">2</span><div><b>Drop the zip into a new chat</b> with Claude, ChatGPT, Gemini or any assistant that accepts file uploads.</div></li>
        <li><span class="g-num">3</span><div><b>Send the starter prompt below</b>, then finish it with your question: "why does my render have no sound?", "how do I put a song under my voiceover?", "what does Batch do?".</div></li>
      </ol>
      <pre id="askPromptText"></pre>
      <div class="g-btn-row"><button class="btn primary" id="btnCopyAskPrompt" type="button">Copy starter prompt</button><span class="muted small">Then add your question after "My question:".</span></div>
      <p class="muted small" style="margin-top:12px">If the assistant refuses a zip, unzip it and attach <code>GUIDE.md</code>, <code>HANDOFF.md</code>, <code>prompts/PRIMER.md</code> and the <code>web</code> folder instead. For bugs, also paste the red text from Ask &rarr; Grab latest errors.</p>` },

    {
      id: 'about', title: 'About', html: `
      <div class="eyebrow">Pastecut</div>
      <h2>Made by altzotify</h2>
      <p>Pastecut is made by <a class="link" href="https://github.com/altzotify-cell" target="_blank" rel="noopener noreferrer">altzotify</a>. Source and updates: <a class="link" href="https://github.com/altzotify-cell" target="_blank" rel="noopener noreferrer">github.com/altzotify-cell</a>.</p>` },
  ];

  const body = document.getElementById('guideBody');
  const toc = document.getElementById('guideToc');
  const search = document.getElementById('guideSearch');
  if (!body || !toc) return;

  /* ---- build ---- */
  const hero = document.createElement('div');
  hero.className = 'guide-hero';
  hero.innerHTML = '<h1>How to use Pastecut</h1><p>A short, practical walkthrough: what to click, in what order, and what to do when something goes wrong. Use the list on the left or the search box to jump around.</p>';
  body.appendChild(hero);

  const cards = new Map();
  for (const s of SECTIONS) {
    const c = document.createElement('section');
    c.className = 'guide-card' + (s.callout ? ' callout' : '');
    c.id = 'g-' + s.id;
    c.dataset.title = s.title;
    c.innerHTML = s.html;
    body.appendChild(c);
    cards.set(s.id, c);
    c.__plain = c.textContent.toLowerCase();
  }
  const empty = document.createElement('div');
  empty.className = 'g-empty'; empty.hidden = true;
  empty.textContent = 'Nothing in the guide matches that. Try a simpler word, or ask an AI with the zip (last section).';
  body.appendChild(empty);

  const label = document.createElement('div'); label.className = 'toc-label'; label.textContent = 'Contents'; toc.appendChild(label);
  const links = new Map();
  for (const s of SECTIONS) {
    const a = document.createElement('a');
    a.textContent = s.title; a.dataset.for = s.id; a.href = '#guide/' + s.id;
    a.addEventListener('click', (e) => { e.preventDefault(); goto(s.id); });
    toc.appendChild(a); links.set(s.id, a);
  }

  function goto(id) {
    if (search && search.value) { search.value = ''; filter(''); }
    const c = cards.get(id); if (!c) return;
    c.scrollIntoView({ block: 'start', behavior: 'smooth' });
    mark(id);
    setTimeout(onScroll, 700);
  }
  function mark(id) { for (const [k, a] of links) a.classList.toggle('on', k === id); }

  body.addEventListener('click', (e) => {
    const g = e.target.closest('[data-goto]'); if (g) { e.preventDefault(); goto(g.dataset.goto); }
  });

  /* ---- ask-ai prompt ---- */
  const pre = document.getElementById('askPromptText');
  if (pre) pre.textContent = ASK_PROMPT;
  document.getElementById('btnCopyAskPrompt')?.addEventListener('click', async () => {
    let ok = false;
    try { await navigator.clipboard.writeText(ASK_PROMPT); ok = true; }
    catch {
      const ta = document.createElement('textarea'); ta.value = ASK_PROMPT; ta.style.cssText = 'position:fixed;opacity:0'; document.body.appendChild(ta); ta.select();
      try { ok = document.execCommand('copy'); } catch { ok = false; } ta.remove();
    }
    if (typeof toast === 'function') toast(ok ? 'Starter prompt copied. Paste it after dropping the zip into your chat.' : 'Could not copy. Select the text and copy it by hand.', ok ? 'ok' : 'err');
  });

  /* ---- search ---- */
  function filter(q) {
    q = q.trim().toLowerCase();
    let shown = 0;
    for (const s of SECTIONS) {
      const c = cards.get(s.id);
      const hit = !q || c.__plain.includes(q) || s.title.toLowerCase().includes(q);
      c.hidden = !hit; links.get(s.id).hidden = !hit;
      if (hit) shown++;
      if (q && hit) c.querySelectorAll('details').forEach((d) => { d.open = d.textContent.toLowerCase().includes(q); });
      else c.querySelectorAll('details').forEach((d) => { d.open = false; });
    }
    hero.hidden = !!q;
    empty.hidden = shown > 0;
  }
  search?.addEventListener('input', () => filter(search.value));
  search?.addEventListener('keydown', (e) => { if (e.key !== 'Escape') return; if (search.value) { search.value = ''; filter(''); } else search.blur(); e.stopPropagation(); });

  /* ---- highlight the section being read ---- */
  let ticking = false;
  const onScroll = () => {
    if (ticking) return; ticking = true;
    requestAnimationFrame(() => {
      ticking = false;
      if (body.offsetParent === null) return;
      const top = body.getBoundingClientRect().top + 90;
      let cur = SECTIONS[0].id;
      for (const s of SECTIONS) { const c = cards.get(s.id); if (!c.hidden && c.getBoundingClientRect().top <= top) cur = s.id; }
      if (body.scrollTop + body.clientHeight >= body.scrollHeight - 6) { const vis = SECTIONS.filter((s) => !cards.get(s.id).hidden); if (vis.length) cur = vis[vis.length - 1].id; }
      mark(cur);
    });
  };
  body.addEventListener('scroll', onScroll, { passive: true });
  mark(SECTIONS[0].id);

  window.PastecutGuide = { goto, sections: SECTIONS.map((s) => s.id), focusSearch: () => search && search.focus() };
})();
