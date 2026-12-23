<div align="center">

# 🎬 Pastecut

### Paste an LLM's code. Preview it live. Render the video.

A local web studio that turns any AI chat reply into a real
[Remotion](https://remotion.dev) project — no API key, no limits,
nothing leaves your computer.

Made by [altzotify](https://github.com/altzotify-cell)

[![Node.js](https://img.shields.io/badge/Node.js-%E2%89%A518-339933?style=flat-square&logo=node.js&logoColor=white)](https://nodejs.org)
[![Remotion](https://img.shields.io/badge/Remotion-powered-0B84F3?style=flat-square)](https://remotion.dev)
![Platform](https://img.shields.io/badge/Platform-Windows%20%7C%20macOS%20%7C%20Linux-lightgrey?style=flat-square)
[![License: PolyForm Noncommercial 1.0.0](https://img.shields.io/badge/License-PolyForm%20Noncommercial%201.0.0-blue?style=flat-square)](LICENSE)

</div>

---

<div align="center">

## ▶️ Promo

![Pastecut demo](assets/pastecut-promo.gif)

<sub>Smoother, full 1080p version: <a href="assets/pastecut-promo.mp4">assets/pastecut-promo.mp4</a></sub>

</div>

---

<div align="center">

## ✨ How it works

</div>

```text
   ┌─────────────┐      ┌──────────────┐      ┌─────────────────┐
   │  LLM CHAT   │ ───► │  PASTECUT    │ ───► │  LIVE PREVIEW   │
   │ Claude ·    │ copy │  Paste tab   │apply │  Remotion       │
   │ ChatGPT ·   │      │  → Apply     │      │  composition    │
   │ Local LLM   │      └──────────────┘      └────────┬────────┘
   └─────────────┘                                     │
        ▲                                              ▼
        │  errors + files                ┌─────────────────────┐
        └────────── (Ask tab) ───────────│  RENDER → EXPORT    │
                                         │  MP4 · Premiere Pro │
                                         │  · VideoPad         │
                                         └─────────────────────┘
```

1. **Ask** — Copy the project rules into any LLM chat and describe your video.
2. **Paste** — Paste the reply in; every file is reviewed as `new / changed / same` with a diff.
3. **Preview** — Apply and watch the Remotion preview update live.
4. **Render** — Render to MP4 (or transparent formats), then export to your editor.

<div align="center">

## 🚀 Features

</div>

| Area | What you get |
|---|---|
| 🤖 **AI loop** | Chat → Paste → Apply → Preview → Render → Export, with undo at every step |
| 🎥 **Remotion** | Live-preview compositions (with 25%–200% preview quality scaling), batch & aspect-ratio renders |
| 🗣️ **Voice & captions** | Edge TTS, Kokoro, Pocket TTS, Chatterbox · word-timed captions · SRT / VTT export |
| 🔊 **SFX library** | Import Kenney packs, generated starter sounds, cue editing & trimming |
| 🎵 **Music** | Drag-and-drop beds, level control, ducking under speech, loudness mastering (−14 LUFS) |
| 🫧 **Transparent output** | PNG sequence · MOV PNG-alpha · ProRes 4444 alpha · WebM VP9 alpha |
| 🧊 **3D (optional)** | Three.js examples via `@remotion/three` — spinning cube, orbiting sphere |
| 🎬 **Editor export** | Premiere Pro XML & VideoPad project, with voice / music / SFX on separate tracks |

---

<div align="center">

## ⚡ Quick start

</div>

**Prerequisites:** [Node.js 18+](https://nodejs.org) (LTS recommended)

```bash
git clone https://github.com/altzotify-cell/pastecut.git
cd pastecut
```

```powershell
# Windows — double-click START.bat, or:
.\START.bat

# macOS / Linux
./start.sh
```

1. Open **http://localhost:3333** in your browser.
2. Click **Install dependencies** (downloads Remotion once — takes a few minutes).
3. The preview starts automatically with the **Hello** demo composition.

> Running on a busy port? Start with another: `set PORT=3400` (Windows)
> or `PORT=3400 ./start.sh` (macOS/Linux).

---

<div align="center">

## 🗂️ Project layout

</div>

| Path | What it is |
|---|---|
| `server.js` | HTTP server, render queue, `/api/*` routes |
| `web/` | Browser UI — Files, Render, Voice, Export, Music, SFX, Guide |
| `projects/` | Your video projects (compositions, assets, renders, exports) |
| `engine/` | Shared Remotion install (one `npm install` for every project) |
| `library/` | Shared music & SFX libraries |
| `assets/` | Promo demo (`pastecut-promo.gif` + full-res `.mp4`) |
| `START.bat` / `start.sh` | One-click launchers |

Full user documentation lives in **[GUIDE.md](GUIDE.md)**.

---

<div align="center">

## 🔒 Privacy & security

</div>

- Runs strictly on `127.0.0.1` (localhost only) with `Host`, `Origin`, and custom header guards against cross-site requests.
- Your projects, code, and renders stay on your machine — nothing is uploaded unless you opt into an external TTS provider.
- Optional API keys (ElevenLabs, MiniMax, Hugging Face) are stored locally in `keys.env` (gitignored).

---

<div align="center">

## 📄 License

[PolyForm Noncommercial 1.0.0](LICENSE) — free for personal and noncommercial use; commercial use and reselling are not permitted.

---

Made with ❤️ by [altzotify](https://github.com/altzotify-cell) · [Report an issue](https://github.com/altzotify-cell/pastecut/issues)

</div>
