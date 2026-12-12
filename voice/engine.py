"""Pastecut voice daemon.

One long-lived process that Pastecut's Node server talks to over stdin/stdout, one JSON object per line.
Models stay loaded between requests (Kokoro, Chatterbox and Pocket take 10-30 s to load, a clip takes seconds).

    -> {"id": 1, "cmd": "say_raw", "engine": "edge", "text": "...", "tts": {...}, "out": "x.wav"}
    <- {"id": 1, "ok": true, "seconds": 3.2, "bounds": [[0.0, 0.3, "Hello"], ...] | null}
    <- {"event": "log", "text": "..."}                       (progress lines, no id)

Commands: status, edge_voices, say_raw, words (Whisper word timings), quit.

Engines handled here: edge, kokoro, chatterbox, pocket (+ a hidden "tone" test engine).
ElevenLabs and MiniMax are plain web APIs and are handled by the Node server.
Final loudness / speed / padding is done by the Node server with ffmpeg, so this file only makes raw audio.

Everything libraries print goes to stderr; stdout carries the protocol only.
"""
import asyncio
import importlib.util
import json
import math
import os
import re
import shutil
import struct
import subprocess
import sys
import traceback
import wave

REAL_OUT = sys.stdout
sys.stdout = sys.stderr

BASE = os.path.dirname(os.path.abspath(__file__))          # .../Pastecut/voice
ROOT = os.path.dirname(BASE)                                # .../Pastecut
VENVS = os.path.join(ROOT, "venvs")
MODELS = os.path.join(ROOT, "models")
VOICES = os.path.join(ROOT, "voices")
FFMPEG = os.environ.get("PASTECUT_FFMPEG") or "ffmpeg"
KOKORO_FILES = ("kokoro-v1.0.onnx", "voices-v1.0.bin")

PAUSE_RE = re.compile(r"\[(long )?pause\]", re.I)
MAX_CHARS = {"edge": 3000, "kokoro": 3000, "chatterbox": 300, "pocket": 500, "tone": 400}
DEFAULT_GAP = {"edge": 0.2, "kokoro": 0.25, "chatterbox": 0.25, "pocket": 0.25, "tone": 0.2}


def reply(obj):
    REAL_OUT.write(json.dumps(obj) + "\n")
    REAL_OUT.flush()


def log(text):
    reply({"event": "log", "text": str(text)})


def fnum(v, default):
    try:
        return default if v in (None, "") else float(v)
    except (TypeError, ValueError):
        return default


def run_ff(args):
    r = subprocess.run([FFMPEG, "-hide_banner", "-nostdin", "-y", "-loglevel", "error"] + args,
                       stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    if r.returncode != 0:
        raise RuntimeError("ffmpeg failed: " + r.stderr.decode("utf-8", "replace").strip()[-300:])


def wav_seconds(path):
    with wave.open(path, "rb") as w:
        return w.getnframes() / float(w.getframerate())


def to_wav(src, dst):
    """Anything ffmpeg can read -> mono 16-bit wav."""
    run_ff(["-i", src, "-ac", "1", "-c:a", "pcm_s16le", dst])


# --------------------------------------------------------------------------------------
# text -> chunks, wav joining (ported from Recap Studio)
# --------------------------------------------------------------------------------------
def split_for_engine(text, max_chars):
    """-> list of ("text", str) / ("pause", seconds). [pause] / [long pause] become real silence; sentences are
    grouped into chunks <= max_chars (long clips drift or truncate on the small models)."""
    out, pos, pieces = [], 0, []
    for m in PAUSE_RE.finditer(text):
        pieces.append(("text", text[pos:m.start()]))
        pieces.append(("pause", 1.2 if m.group(1) else 0.6))
        pos = m.end()
    pieces.append(("text", text[pos:]))
    for kind, val in pieces:
        if kind == "pause":
            out.append((kind, val))
            continue
        val = " ".join(val.split())
        if not val:
            continue
        sents = re.split(r"(?<=[.!?\u2026])\s+", val)
        cur = ""
        for sn in sents:
            while len(sn) > max_chars:
                cut = max(sn.rfind(",", 0, max_chars), sn.rfind(";", 0, max_chars), sn.rfind(" ", 0, max_chars))
                cut = cut if cut > 40 else max_chars
                if cur:
                    out.append(("text", cur))
                    cur = ""
                out.append(("text", sn[:cut + 1].strip()))
                sn = sn[cut + 1:].strip()
            if not sn:
                continue
            if cur and len(cur) + 1 + len(sn) > max_chars:
                out.append(("text", cur))
                cur = sn
            else:
                cur = (cur + " " + sn).strip()
        if cur:
            out.append(("text", cur))
    return out


def wav_join(parts, out_wav):
    """parts: [("wav", path) | ("pause", seconds)] -> one mono 16-bit wav (all chunks share one sample rate)."""
    sr, frames = None, []
    for kind, val in parts:
        if kind == "wav":
            with wave.open(val, "rb") as w:
                if sr is None:
                    sr = w.getframerate()
                frames.append(w.readframes(w.getnframes()))
        else:
            frames.append(None if sr is None else b"\x00\x00" * int(sr * val))
    if sr is None:
        raise RuntimeError("the model returned no audio")
    with wave.open(out_wav, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(sr)
        for f in frames:
            if f:
                w.writeframes(f)
    return sr


# --------------------------------------------------------------------------------------
# reference voices (cloning)
# --------------------------------------------------------------------------------------
def clean_wav_ref(path):
    """Pocket TTS reads plain 16-bit WAV most reliably. Anything else is converted once to voices/_converted."""
    try:
        if path.lower().endswith(".wav"):
            with wave.open(path, "rb") as w:
                if w.getsampwidth() == 2:
                    return path
    except Exception:
        pass
    try:
        outdir = os.path.join(os.path.dirname(os.path.abspath(path)), "_converted")
        os.makedirs(outdir, exist_ok=True)
        out = os.path.join(outdir, os.path.splitext(os.path.basename(path))[0] + ".wav")
        if not (os.path.isfile(out) and os.path.getmtime(out) >= os.path.getmtime(path)):
            run_ff(["-i", path, "-ac", "1", "-ar", "24000", "-c:a", "pcm_s16le", out])
        return out
    except Exception:
        return path


def resolve_voice_ref(value, allow_builtin=False):
    v = str(value or "").strip()
    if not v:
        return ""
    if v.startswith(("hf://", "http://", "https://")):
        return v
    if os.path.isabs(v) and os.path.isfile(v):
        return clean_wav_ref(v)
    base = os.path.basename(v)                      # never walk out of voices/
    for cand in (base, base + ".wav", base + ".mp3", base + ".flac", base + ".m4a", base + ".ogg"):
        p = os.path.join(VOICES, cand)
        if os.path.isfile(p):
            return clean_wav_ref(p)
    if allow_builtin:
        return v
    raise RuntimeError(f"Reference voice '{v}' was not found. Upload a clean 5-15 second clip in the Voice tab.")


# --------------------------------------------------------------------------------------
# engines
# --------------------------------------------------------------------------------------
def venv_python(name):
    base = os.path.join(VENVS, name)
    for rel in (("Scripts", "python.exe"), ("bin", "python")):
        p = os.path.join(base, *rel)
        if os.path.isfile(p):
            return p
    return None


def installed_state():
    try:
        with open(os.path.join(MODELS, "engines.json"), "r", encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return {}


_KOKORO = {"obj": None}


def kokoro_model():
    if _KOKORO["obj"] is None:
        try:
            from kokoro_onnx import Kokoro
        except ImportError:
            raise RuntimeError("Kokoro is not installed. Open Voice > Setup and install it.")
        folder = os.path.join(MODELS, "kokoro")
        if not all(os.path.isfile(os.path.join(folder, f)) for f in KOKORO_FILES):
            raise RuntimeError("The Kokoro model is not downloaded. Open Voice > Setup and install Kokoro.")
        log("Loading Kokoro ...")
        _KOKORO["obj"] = Kokoro(os.path.join(folder, KOKORO_FILES[0]), os.path.join(folder, KOKORO_FILES[1]))
    return _KOKORO["obj"]


def synth_kokoro(text, out, t):
    import inspect
    import soundfile as sf
    k = kokoro_model()
    voice = t.get("kokoro_voice") or "am_michael"
    voice2 = t.get("kokoro_voice2") or ""
    mix = max(0.0, min(100.0, fnum(t.get("kokoro_mix"), 0))) / 100.0
    style = voice
    if voice2 and voice2 != voice and mix > 0:
        style = k.get_voice_style(voice) * (1 - mix) + k.get_voice_style(voice2) * mix
    lang = "en-gb" if voice.startswith("b") else "en-us"
    try:
        accepted = set(inspect.signature(k.create).parameters)
    except (TypeError, ValueError):
        accepted = set()
    extra = {}
    if "sentence_pause" in accepted:
        extra["sentence_pause"] = fnum(t.get("kokoro_sentence_pause"), 0.25)
    if "clause_pause" in accepted:
        extra["clause_pause"] = fnum(t.get("kokoro_clause_pause"), 0.1)
    samples, sr = k.create(text, voice=style, speed=fnum(t.get("kokoro_speed"), 1.0), lang=lang, **extra)
    sf.write(out, samples, sr)
    return {"bounds": None}


_RATE_RE = re.compile(r"^[+-]\d{1,3}%$")
_PITCH_RE = re.compile(r"^[+-]\d{1,3}Hz$")


def synth_edge(text, out, t):
    try:
        import edge_tts
    except ImportError:
        raise RuntimeError("Edge-TTS is not installed. Open Voice > Setup and install it.")
    voice = t.get("edge_voice") or "en-US-ChristopherNeural"
    rate = str(t.get("edge_rate") or "+0%")
    volume = str(t.get("edge_volume") or "+0%")
    pitch = str(t.get("edge_pitch") or "+0Hz")
    rate = rate if _RATE_RE.match(rate) else "+0%"
    volume = volume if _RATE_RE.match(volume) else "+0%"
    pitch = pitch if _PITCH_RE.match(pitch) else "+0Hz"
    mp3 = out + ".mp3"

    async def go():
        kw = dict(rate=rate, volume=volume, pitch=pitch)
        try:
            comm = edge_tts.Communicate(text, voice, boundary="WordBoundary", **kw)
        except TypeError:
            comm = edge_tts.Communicate(text, voice, **kw)
        bounds, nbytes = [], 0
        with open(mp3, "wb") as f:
            async for ch in comm.stream():
                if ch.get("type") == "audio":
                    f.write(ch["data"])
                    nbytes += len(ch["data"])
                elif ch.get("type") == "WordBoundary":
                    try:
                        bounds.append([ch["offset"] / 1e7, (ch["offset"] + ch["duration"]) / 1e7, ch["text"]])
                    except Exception:
                        pass
        if nbytes == 0:
            raise RuntimeError("Edge-TTS returned no audio (check your internet connection)")
        return bounds

    bounds = asyncio.run(go())
    try:
        to_wav(mp3, out)
    finally:
        try:
            os.remove(mp3)
        except OSError:
            pass
    return {"bounds": bounds or None}


def synth_tone(text, out, t):
    """Hidden test engine: a quiet tone as long as the text would take to say. Needs no models or internet."""
    words = text.split()
    sr = 24000
    secs = max(0.4, 0.32 * len(words))
    n = int(sr * secs)
    freq = 180 + (len(text) % 7) * 20
    with wave.open(out, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(sr)
        w.writeframes(b"".join(struct.pack("<h", int(3000 * math.sin(2 * math.pi * freq * i / sr))) for i in range(n)))
    per = secs / max(1, len(words))
    return {"bounds": [[i * per, (i + 1) * per * 0.9, wd] for i, wd in enumerate(words)]}


class Worker:
    """A tts_worker.py process inside an engine's own venv (Chatterbox / Pocket TTS)."""

    def __init__(self, engine, params):
        py = venv_python(engine)
        if not py:
            raise RuntimeError(f"{engine} is not installed yet. Open Voice > Setup and install it.")
        env = dict(os.environ)
        env.update({"PYTHONIOENCODING": "utf-8", "PYTHONUNBUFFERED": "1", "HF_HUB_DISABLE_SYMLINKS_WARNING": "1",
                    "HF_HOME": os.path.join(MODELS, "hf"), "TOKENIZERS_PARALLELISM": "false"})
        self.engine = engine
        self.proc = subprocess.Popen([py, os.path.join(BASE, "tts_worker.py")], stdin=subprocess.PIPE,
                                     stdout=subprocess.PIPE, stderr=None, text=True, encoding="utf-8",
                                     bufsize=1, env=env)
        log(f"Loading {engine} (the first run downloads the model, later runs take 10-30 s) ...")
        r = self._call({"cmd": "load", "engine": engine, "params": params})
        self.info = r.get("info", engine)
        log(self.info)

    def alive(self):
        return self.proc.poll() is None

    def _call(self, msg):
        try:
            self.proc.stdin.write(json.dumps(msg) + "\n")
            self.proc.stdin.flush()
            line = self.proc.stdout.readline()
        except (BrokenPipeError, OSError):
            line = ""
        if not line:
            raise RuntimeError(f"The {self.engine} worker stopped unexpectedly (a missing GPU driver or running out "
                               f"of memory are the usual causes). See the log for its message.")
        r = json.loads(line)
        if not r.get("ok"):
            raise RuntimeError(r.get("error", "unknown worker error"))
        return r

    def say(self, text, out, params):
        return self._call({"cmd": "say", "text": text, "out": out, "params": params})

    def close(self):
        try:
            if self.proc.poll() is None:
                self.proc.stdin.write(json.dumps({"cmd": "quit"}) + "\n")
                self.proc.stdin.flush()
                self.proc.wait(timeout=5)
        except Exception:
            try:
                self.proc.kill()
            except Exception:
                pass


WORKERS = {}     # engine -> (load-params key, Worker)


def get_worker(engine, load_params):
    key = json.dumps(load_params, sort_keys=True)
    cur = WORKERS.get(engine)
    if cur and cur[0] == key and cur[1].alive():
        return cur[1]
    if cur:
        cur[1].close()
    w = Worker(engine, load_params)
    WORKERS[engine] = (key, w)
    return w


def synth_worker(engine, text, out, t):
    if engine == "chatterbox":
        variant = t.get("chatterbox_variant") or "turbo"
        have = installed_state().get("chatterbox")
        if have is not None and variant not in have:
            raise RuntimeError(f"The Chatterbox '{variant}' model was not downloaded. Open Voice > Setup and tick it"
                               + (f" (installed: {', '.join(have)})." if have else "."))
        load = {"variant": variant, "device": t.get("chatterbox_device") or "auto"}
        say = {
            "voice_ref": resolve_voice_ref(t.get("chatterbox_voice")),
            "language": t.get("chatterbox_language") or "en",
            "exaggeration": t.get("chatterbox_exaggeration", 0.5), "cfg_weight": t.get("chatterbox_cfg_weight", 0.5),
            "temperature": t.get("chatterbox_temperature", 0.8), "seed": t.get("chatterbox_seed", 0),
            "repetition_penalty": t.get("chatterbox_repetition_penalty"), "top_p": t.get("chatterbox_top_p"),
            "top_k": t.get("chatterbox_top_k"),
        }
    else:
        load = {"temperature": t.get("pocket_temperature", 0.7), "lsd_decode_steps": t.get("pocket_lsd_steps", 1),
                "eos_threshold": t.get("pocket_eos_threshold", -4.0)}
        say = {"voice": resolve_voice_ref(t.get("pocket_voice") or "alba", allow_builtin=True)}
    worker = get_worker(engine, load)
    worker.say(text, out, say)
    return {"bounds": None}


def say_raw(msg):
    engine = msg.get("engine")
    if engine not in ("edge", "kokoro", "chatterbox", "pocket", "tone"):
        raise RuntimeError(f"unknown engine '{engine}'")
    text = str(msg.get("text") or "")
    t = msg.get("tts") or {}
    out = msg["out"]
    chunks = split_for_engine(text, MAX_CHARS[engine])
    if not any(k == "text" for k, _ in chunks):
        raise RuntimeError("nothing to speak")
    gap = fnum(t.get(f"{engine}_sentence_pause"), DEFAULT_GAP[engine])
    tmp = out + ".chunks"
    os.makedirs(tmp, exist_ok=True)
    parts, bounds, cursor, n = [], [], 0.0, 0
    try:
        for i, (kind, val) in enumerate(chunks):
            if kind == "pause":
                parts.append(("pause", val))
                cursor += val
                continue
            n += 1
            if parts and parts[-1][0] == "wav":
                parts.append(("pause", gap))
                cursor += gap
            wavp = os.path.join(tmp, f"c{i:03d}.wav")
            if engine == "edge":
                res = synth_edge(val, wavp, t)
            elif engine == "kokoro":
                res = synth_kokoro(val, wavp, t)
            elif engine == "tone":
                res = synth_tone(val, wavp, t)
            else:
                res = synth_worker(engine, val, wavp, t)
            for s, e, w in (res.get("bounds") or []):
                bounds.append([cursor + s, cursor + e, w])
            parts.append(("wav", wavp))
            cursor += wav_seconds(wavp)
        wav_join(parts, out)
    finally:
        shutil.rmtree(tmp, ignore_errors=True)
    return {"seconds": round(wav_seconds(out), 3), "bounds": bounds or None, "chunks": n}


# --------------------------------------------------------------------------------------
# Whisper word timings (optional) and Edge voice list
# --------------------------------------------------------------------------------------
_WHISPER = {"model": None, "name": None}


def whisper_words(path, name, language):
    from faster_whisper import WhisperModel
    import numpy as np
    if _WHISPER["model"] is None or _WHISPER["name"] != name:
        log(f"Loading the Whisper '{name}' model for word timings (the first time downloads it) ...")
        _WHISPER["model"] = WhisperModel(name, device="cpu", compute_type="int8")
        _WHISPER["name"] = name
    r = subprocess.run([FFMPEG, "-nostdin", "-loglevel", "error", "-i", path, "-f", "f32le", "-ac", "1", "-ar", "16000", "-"],
                       stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    audio = np.frombuffer(r.stdout, dtype=np.float32) if r.returncode == 0 and r.stdout else path
    segs, _ = _WHISPER["model"].transcribe(audio, word_timestamps=True, language=language or None, beam_size=1,
                                           vad_filter=False, condition_on_previous_text=False)
    out = []
    for s in segs:
        for w in (s.words or []):
            tok = w.word.strip()
            if tok:
                out.append([float(w.start), float(w.end), tok])
    return out


def edge_voices():
    import edge_tts
    voices = asyncio.run(edge_tts.list_voices())
    out = []
    for v in voices:
        tag = v.get("VoiceTag") or {}
        out.append({"id": v.get("ShortName"), "name": v.get("FriendlyName") or v.get("ShortName"),
                    "gender": v.get("Gender"), "locale": v.get("Locale"),
                    "tags": list(tag.get("VoicePersonalities") or []) + list(tag.get("ContentCategories") or [])})
    return sorted(out, key=lambda x: (x["locale"] or "", x["name"] or ""))


def status():
    def has(mod):
        try:
            return importlib.util.find_spec(mod) is not None
        except Exception:
            return False
    kfolder = os.path.join(MODELS, "kokoro")
    st = installed_state()
    return {
        "python": sys.version.split()[0],
        "edge": has("edge_tts"),
        "kokoro": has("kokoro_onnx") and has("soundfile") and all(os.path.isfile(os.path.join(kfolder, f)) for f in KOKORO_FILES),
        "whisper": has("faster_whisper"),
        "pocket": bool(venv_python("pocket")) and bool(st.get("pocket", True)),
        "chatterbox": list(st.get("chatterbox") or []) if venv_python("chatterbox") else [],
        "test_engine": bool(os.environ.get("PASTECUT_TEST_ENGINE")),
    }


def main():
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        rid = None
        try:
            msg = json.loads(line)
            rid = msg.get("id")
            cmd = msg.get("cmd")
            if cmd == "quit":
                for _, w in WORKERS.values():
                    w.close()
                reply({"id": rid, "ok": True})
                return
            if cmd == "status":
                res = status()
            elif cmd == "edge_voices":
                res = {"voices": edge_voices()}
            elif cmd == "say_raw":
                res = say_raw(msg)
            elif cmd == "words":
                res = {"words": whisper_words(msg["path"], msg.get("model") or "base", msg.get("language") or "")}
            else:
                raise RuntimeError(f"unknown command '{cmd}'")
            res = dict(res)
            res.update({"id": rid, "ok": True})
            reply(res)
        except Exception as e:
            traceback.print_exc(file=sys.stderr)
            reply({"id": rid, "ok": False, "error": f"{type(e).__name__}: {e}"})


if __name__ == "__main__":
    main()
