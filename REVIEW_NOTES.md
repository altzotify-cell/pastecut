# REVIEW_NOTES

> Made by [altzotify](https://github.com/altzotify-cell)

Working file. User answers and verify results per phase.

## Phase 0
- User skipped the intake: "when we get to the specific phase I'll tell you what's wrong with it."
  Do NOT pre-collect a bug dump; ask in each phase's own ritual step 2.
- Phase A: user says it was built by the assistant (not GPT), it was already good. Removed from the review plan. Accepted, not reviewed again unless a later phase finds a regression.
- Verify results (sandbox, no network, so no engine install):
  - `node --check` all server and web JS: verified.
  - Server boots headless, no exceptions; GET /api/state, primer, phase-g/state, errors, renders, render-packs, projects all 200: verified.
  - Playwright load of all 8 tabs: 1 console error (404 for /favicon.ico). Fixed (server serves pastecut.ico). Verified.
  - POST /api/engine/test with no engine installed returns a clean "not installed yet" report: verified. (react/typescript showed "found" only because the sandbox has global copies; ignore.)
  - Shared node_modules for Studio, tsc and render; one real render into renders/: COULD NOT CHECK HERE (Bash has no network, so engine/ cannot be installed). Needs a chat with package installs allowed, or the user's Windows machine.
  - START.bat already checks for Node and prints a message: checked in code only.
- Windows version / START.bat result: not asked (user skipped).

## Phase B
User answers (chat):
- Render speed was normal. Exports: "transparent exports for vpj all wrong, how does Recap Studio handle it?"
- Bug: after clicking Render, the progress bar only appears after reloading the page.
- Asked: does it download a headless Chrome for every new project / render? (Answer: once per shared engine, stored in engine/node_modules/.remotion; checked in docs, not observed here because PASTECUT_BROWSER was set.)
- Does not know which formats are best. Wants Render and Export pages less cluttered. Free plan: keep work small.
- Recap Studio: each transparent clip is its own .mov layer (QuickTime Animation qtrle by default, PNG-in-MOV as smaller option, ProRes "not for VideoPad") on its own video track above the picture. GPT's Pastecut had no overlay tracks at all (Premiere clips were alphatype none, VPJ had one video track).
Verify results (real engine, Remotion 4.0.547, sandbox Linux):
- --width/--height on `remotion render`: verified (540x960 from 640x360).
- ProRes 4444 alpha: verified corner pixel (0,0,0,0), centre opaque. VP9 alpha: verified (decode with libvpx-vp9). PNG-in-MOV: verified (png/rgba, corner (0,0,0,0)). PNG sequence: verified RGBA, files are `element-N.png` (unpadded for <10 frames).
- GPT's sequence output: FAILED (wrote nothing; `-[frame].png` pattern is wrong). Fixed: output is a folder of element-N.png.
- GPT's matte pair: FAILED. The bundled ffmpeg has no alphaextract/overlay/geq/extractplanes. Removed; legacy 'matte' maps to PNG-in-MOV.
- Bundled ffmpeg has no rawvideo muxer either (use PNG output for pixel checks).
- Queue: cancel, skip-existing and failure (invalid format/background combo) verified through the browser click-through. A cancelled item no longer counts as failed.
- Progress bar bug: COULD NOT REPRODUCE (SSE events flow, bar shows in a fresh page). Added a status poll fallback while rendering, a light /api/status endpoint, an SSE heartbeat and an immediate status sync on click. Needs the user's check on Windows.
- Found and fixed outside Phase B: `src/lib/voice.tsx` line 97 failed `tsc` (Phase D file, one-line type cast).
- Remotion Studio already draws a checkerboard behind transparent compositions (seen in screenshot), so no wrapper was built.
- Not checked: VideoPad / Premiere reading alpha; Windows. VideoPad .vpj with overlay passes the structural self-check.

## Phase C1
User answers (chat):
- Phase B Windows checks passed: progress bar OK, transparent test overlays OK.
- SFX tab "borderline unusable", dead buttons: scrap GPT's version and rebuild.
- Has Kenney packs (digital-audio, sci-fi, music-jingles, interface, rpg, impact; zips plus one extracted folder) in Downloads/audio. Wants them as the default library; no auditioning (trims in VideoPad/Premiere, or Pastecut trimmer when a project/LLM pulls the sound).
- Wants: import, delete, better imports and trimming, a way to give the LLM all sound ids (md file or copy button), preview pane to take less space.
- Word-synced cues: left to my judgement. Decision: not built (see handoff).
Verify results (real Remotion 4.0.547 bundled ffmpeg, Linux sandbox, fake Kenney tree of 25 ogg files in 6 zips + 1 duplicate folder):
- Ids stable and unique across rescans/reimports; zip+folder duplicates imported once: verified.
- GPT's analysis/waveform FAILED on the bundled ffmpeg (no f32le muxer). Replaced by wav-on-pipe decode: verified.
- GPT's starter synthesis FAILED for 8 of 12 sounds (no anoisesrc/tremolo in bundled ffmpeg). Replaced by JS synthesis: 12 sounds verified (durations, peaks).
- GPT's /api/sfx/import threw ReferenceError (undefined `s`). Replaced.
- GPT's cue panel (picks) never changed render; only export. Replaced by editing the composition literal: verified in file, render and tsc.
- Real render (h264, Hello composition, 2 cues + 1 muted): audio loudest points at 1.51 s and 2.50 s for at=1.5 and 2.5; muted cue silent: verified.
- Prompt catalog: about 12 tokens per 4 sounds (grouped per category); about 2.5k tokens for 500 sounds (estimated from the 25-sound sample, not measured on real Kenney).
- Unknown id / bad time / bad vol paste warnings: verified. url-import rejects file:// : verified.
- Playwright click-through of every control in the tab (30 checks): all pass. One console error is a blocked external request not from this tab.

## Phase C2
User report (chat): LLM tagged cues `missing`, user imported sounds, cue panel showed all 6 cues, but nothing played in Remotion.
- Cause: WebWalkthrough.tsx had `export const sfx` and the `SfxTrack` import but never rendered `<SfxTrack cues={sfx} />`. The panel reads the literal from file text, so it showed cues anyway.
- Fix: collectCues warns (`kind:'no-track'`) when a composition has an sfx list but no `<SfxTrack`; button "Add it for me" calls `POST /api/sfx/add-track` (inserts element inside the root of the last `return (<Tag>` plus the import, with undo snapshot). Verified on a real server with a stripped Hello.tsx and a fixture; tsc of the result not run.
- Cue panel feedback: amber outline + "Unsaved … press Enter or click away (Esc to undo)" while typing, "Saving…", green "✓ Time saved in X" with a row flash, red "Not saved: …" on error. Verified with Playwright (typing, Enter, Esc).
- Other trimmer / export items from the C2 list: not yet addressed.
## Phase D
(empty)
## Phase E
User answers (chat): music must work like the SFX tab: trim, delete, drag and drop. Asked whether music can go into compositions and not only exports, because an imported song could not be put into the video in the preview (answer: it only existed in Export; no composition support at all). Separate tracks preferred for editing. Wants a music volume setting in the music menu with a way to hear the change, and a way to hear the level in Export too (there was none).
Verify results (real Remotion 4.0.547, Linux sandbox, bundled ffmpeg):
- `loudnorm` two-pass: verified, previews measured -14.1 and -14.4 LUFS for a -14 target (ebur128).
- Final mix FAILED before this phase: the bundled ffmpeg has no `alimiter`, so `buildMixdown` always errored ("Final audio mixdown failed", only a warning). Fixed (limiter removed; loudnorm holds TP at -1.5).
- Ducking: verified in the preview mix and in a real Remotion render (music 0.07 -> 0.014 while speaking at duckTo 0.2, attack about 0.2 s, release about 0.7 s, short gaps do not release).
- Fades via `volume` expressions: verified (render and music bed).
- Music import/scan: ids stable, licence stays `unknown`/`unverified`: verified; no change.
Replaced/fixed: see HANDOFF section 2c.
## Phase F
User answers: "go" (no reports, no extra components asked for). Own audit, see HANDOFF 2d.
Verify first (real engine, Remotion 4.0.547): tsc clean for all nine; stills rendered at 16:9 and 9:16 (LowerThird, TitleCard, Glitch): verified. Found by the real engine: ColorFlood crashed with hold=0 (non-increasing inputRange): fixed.
Found by reading: TitleCard font size `8%` (about 1 px), Glitch hid most of its children, Wipe/ShapeReveal never uncovered, LowerThird/TitleCard never left, Primer said to copy before importing but nothing did it.
Console error ERR_NAME_NOT_RESOLVED seen once in the Playwright pass (sandbox has no DNS); not traced, not from Phase F code.
## Phase G
User answers: Phase F tested on Windows, scratch it off. Then "go" (no reports): own audit, see HANDOFF 2e.
Verify results (real Remotion 4.0.547, Linux sandbox):
- Scaffold from a voice fixture type-checks (tsc clean): verified. Second click duplicated every scene (Scene-intro-3 ...): FAILED, fixed (marker comment + legacy file-name check), re-verified (second and third click create nothing).
- Local font: uploaded ttf appears in `fonts.generated.tsx`, a real still renders in that font (not the fallback): verified. Reference upload, serving at /project-public/ (200), traversal 403, bad extension rejected: verified.
- Optional packages: lottie, rive, google-fonts installed through the endpoint at 4.0.547, import of all three type-checks, a plain Hello still still renders afterwards, allowlist rejects other names: verified. Google font actually loading at render time: could not check here (no DNS).
- Deleting fonts/references (and ANY binary asset in the Assets card) FAILED: `file-action` only allowed text extensions. Fixed; undo of a binary delete verified.
- Playwright click-through of the Phase G card (9 starter cards and thumbnails, upload font and reference, copy usage / copy snippet / Lottie / Rive example, delete font and reference, copy transition, installed labels): no page errors.

- C2 closed (user): trimmer fine now, SFX appear on A3 in Premiere (user-tested), URL import not used: removed from the ⋯ menu, only in the Advanced fold. Not tested: VideoPad track 3.

## Phase D
User answers (chat): Find Kenney packs and VideoPad track 3 both work (C1/C2 notes updated in HANDOFF). Captions "look amazing"; wants everyday styles: plain white text, spoken word recoloured, spoken word in a pill-shaped highlight, others; the LLM may choose the style; add quality and ease-of-use improvements; "just go on with D, finish it".
Verify results (real Remotion 4.0.547, Linux sandbox):
- Respelling does not reach captions: verified (captions use script tokens; respelling only goes to TTS). Dictionary change marks segments stale (signature includes the respelled text): verified in code and via state (`stale`).
- Alignment with respelled text (GPT-4 as "G P T four", number, punctuation): verified, monotonic, gaps interpolated.
- SRT/VTT vs word timings: verified.
- All styles compile (tsc clean) and render a frame; 9:16 safe zone placement: verified for pill; stills of the others at 16:9.
- Engines honouring inline phonemes: not checked here; UI only promises plain respelling.
- Whisper transcription: could not check here. Real TTS audio: could not check here (no voice engine).
Replaced/fixed: see HANDOFF section 2b.

- D and E closed (user): tested captions (Phase D) and the music tab / composition music / export mix (Phase E) on Windows, reported fine, no issues raised. Next: Phase F.


## Phase H (Three.js)
User said "start the next phase" (no bug reports, no questions asked). Verify results (real Remotion 4.0.547, Linux sandbox, no GPU):
- Install route installs `@remotion/three@4.0.547`, `three@0.180.0`, `@react-three/fiber@9.4.0` (React 19 compatible) and `@types/three`; engine and a plain project unaffected: verified (plain engine restored by `npm prune` before the test, install ran through the real API).
- Spin3D example (copied from the app button text): type-checks (tsc clean), still and h264 render OK, image checked by eye.
- Texture via `useLoader(TextureLoader, staticFile(...))` inside ThreeCanvas: renders correctly.
- `--gl=angle` (Auto) and `--gl=swangle` both render here. Speed test (30 frames 1920x1080, after a warm-up render): swangle 8.2 s, angle 7.9 s. There is no GPU here, so this says nothing about a real GPU; the Windows number is the one that matters.
- Bad WebGL mode string rejected (400).
- Not checked: Windows; a real GPU; `egl`, `vulkan`, `angle-egl`, `swiftshader` modes.
