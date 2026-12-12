"""Pastecut voice engine installer (adapted from Recap Studio's setup_engines.py).

Started by the app's Voice > Setup button. Uses only the Python standard library, so it runs before anything else is installed.

    python voice/setup_voice.py --engines edge,kokoro,pocket,chatterbox,whisper --variants nano,turbo --gpu auto
    python voice/setup_voice.py --engines edge --dry-run        (prints what it would do, installs nothing)

What it makes (all inside the Pastecut folder, nothing system-wide):
    venvs/core         Python environment the voice daemon runs in (Edge-TTS, Kokoro, Whisper live here)
    venvs/pocket       Pocket TTS + PyTorch (CPU)
    venvs/chatterbox   Chatterbox + PyTorch
    models/            Kokoro model, Hugging Face cache, engines.json (what is installed)
"""
import argparse
import json
import os
import shutil
import subprocess
import sys
import urllib.request

BASE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(BASE)
MODELS = os.path.join(ROOT, "models")
STATE_FILE = os.path.join(MODELS, "engines.json")
VENVS = os.path.join(ROOT, "venvs")
HF_HOME = os.path.join(MODELS, "hf")

KOKORO_BASE = "https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/"
KOKORO_FILES = ("kokoro-v1.0.onnx", "voices-v1.0.bin")
CHATTERBOX_VARIANTS = ("nano", "turbo", "english", "multilingual")
ENGINES = ("edge", "kokoro", "pocket", "chatterbox", "whisper")

DRY = False


def say(msg=""):
    print(msg, flush=True)


def run(cmd, env=None):
    say("   > " + " ".join(f'"{c}"' if " " in c else c for c in cmd))
    if DRY:
        return 0
    return subprocess.call(cmd, env=env)


def load_state():
    st = {"core": False, "edge": False, "kokoro": False, "pocket": False, "chatterbox": [], "whisper": False}
    try:
        with open(STATE_FILE, "r", encoding="utf-8") as f:
            st.update(json.load(f))
    except Exception:
        pass
    return st


def save_state(st):
    if DRY:
        say(f"   (dry run) would write {STATE_FILE}: {json.dumps(st)}")
        return
    os.makedirs(MODELS, exist_ok=True)
    with open(STATE_FILE, "w", encoding="utf-8") as f:
        json.dump(st, f, indent=2)


def venv_python(name):
    base = os.path.join(VENVS, name)
    for rel in (("Scripts", "python.exe"), ("bin", "python")):
        p = os.path.join(base, *rel)
        if os.path.isfile(p):
            return p
    return None


def model_env():
    env = dict(os.environ)
    env.update({"HF_HOME": HF_HOME, "HF_HUB_DISABLE_SYMLINKS_WARNING": "1", "PYTHONIOENCODING": "utf-8"})
    return env


def find_python(versions):
    """First available interpreter among e.g. ['3.12', '3.11'] -> command list, or None."""
    for v in versions:
        for c in (["py", f"-{v}"], [f"python{v}"]):
            if shutil.which(c[0]) is None:
                continue
            try:
                r = subprocess.run(c + ["--version"], capture_output=True, text=True)
                if r.returncode == 0 and v in (r.stdout + r.stderr):
                    return c
            except OSError:
                pass
    return None


def has_nvidia():
    return shutil.which("nvidia-smi") is not None


def make_venv(name, py_cmd):
    if venv_python(name):
        say(f"   Environment venvs/{name} already exists - reusing it.")
        return True
    os.makedirs(VENVS, exist_ok=True)
    return run(py_cmd + ["-m", "venv", os.path.join(VENVS, name)]) == 0


def pip(vpy, *args):
    return run([vpy, "-m", "pip", "install"] + list(args)) == 0


def download_file(url, dest):
    if os.path.isfile(dest) and os.path.getsize(dest) > 1_000_000:
        say(f"   {os.path.basename(dest)} already downloaded.")
        return
    say(f"   Downloading {os.path.basename(dest)} ...")
    if DRY:
        return
    tmp = dest + ".part"
    with urllib.request.urlopen(url, timeout=60) as r, open(tmp, "wb") as f:
        total = int(r.headers.get("Content-Length") or 0)
        got, last = 0, -10
        while True:
            chunk = r.read(1 << 20)
            if not chunk:
                break
            f.write(chunk)
            got += len(chunk)
            if total and got * 100 // total >= last + 10:
                last = got * 100 // total
                say(f"   {last}%  ({got // (1 << 20)} / {total // (1 << 20)} MB)")
    os.replace(tmp, dest)


def download_models(vpy, spec):
    cmd = [vpy, os.path.join(BASE, "tts_worker.py"), "--download", spec]
    if DRY:
        say("   > " + " ".join(cmd) + "   (HF_HOME=" + HF_HOME + ")")
        return True
    return subprocess.call(cmd, env=model_env()) == 0


def has_hf_token():
    if os.environ.get("HF_TOKEN") or os.environ.get("HUGGING_FACE_HUB_TOKEN"):
        return True
    try:
        for line in open(os.path.join(ROOT, "keys.env"), "r", encoding="utf-8"):
            line = line.strip()
            if line.startswith("HF_TOKEN=") and line.split("=", 1)[1].strip() not in ("", "paste_your_token_here"):
                return True
    except OSError:
        pass
    return False


# ---------------------------------------------------------------- the core environment
def ensure_core(st, packages):
    say("\n=== Core environment (runs the voice engine) ===")
    py = find_python(["3.12", "3.11", "3.13", "3.10"]) or [sys.executable]
    if not make_venv("core", py):
        return False
    vpy = venv_python("core") or os.path.join(VENVS, "core", "Scripts", "python.exe")
    if not pip(vpy, "--upgrade", "pip"):
        return False
    if packages and not pip(vpy, "--upgrade", *packages):
        return False
    st["core"] = True
    return True


def install_kokoro_model(st):
    folder = os.path.join(MODELS, "kokoro")
    if not DRY:
        os.makedirs(folder, exist_ok=True)
    try:
        for name in KOKORO_FILES:
            download_file(KOKORO_BASE + name, os.path.join(folder, name))
    except Exception as e:
        say(f"   [!] Download failed: {e}")
        return False
    st["kokoro"] = True
    return True


def install_pocket(st):
    say("\n=== Pocket TTS (offline, CPU-friendly, voice cloning) ===")
    py = find_python(["3.12", "3.11", "3.13", "3.10"]) or [sys.executable]
    if not make_venv("pocket", py):
        return False
    vpy = venv_python("pocket") or os.path.join(VENVS, "pocket", "Scripts", "python.exe")
    ok = (pip(vpy, "--upgrade", "pip", "wheel")
          and pip(vpy, "torch", "--index-url", "https://download.pytorch.org/whl/cpu")
          and pip(vpy, "pocket-tts", "soundfile"))
    if not ok:
        return False
    say("   Downloading the Pocket TTS model and its built-in voices ...")
    if not download_models(vpy, "pocket"):
        return False
    st["pocket"] = True
    if not has_hf_token():
        say("\n   NOTE: Pocket TTS voice CLONING needs a free Hugging Face token.\n"
            "   1) Accept the terms at https://huggingface.co/kyutai/pocket-tts\n"
            "   2) Make a Read token at https://huggingface.co/settings/tokens\n"
            "   3) Paste it in Voice > Setup > API keys, then install Pocket TTS again.\n"
            "   Built-in voices work without it.")
    return True


def install_chatterbox(st, variants, gpu):
    say("\n=== Chatterbox (offline, voice cloning, emotion) ===")
    py = find_python(["3.11", "3.10"])
    if py is None:
        say("   Chatterbox needs Python 3.11 (3.10 also works); 3.12+ is not supported yet.")
        if os.name == "nt":
            say("   Install it with:  winget install -e --id Python.Python.3.11\n"
                "   Then close Pastecut, start it again and install Chatterbox again.")
        return False
    if not make_venv("chatterbox", py):
        return False
    vpy = venv_python("chatterbox") or os.path.join(VENVS, "chatterbox", "Scripts", "python.exe")
    index = "cu124" if gpu else "cpu"
    ok = (pip(vpy, "--upgrade", "pip", "setuptools<81", "wheel")
          and pip(vpy, "torch", "torchaudio", "--index-url", f"https://download.pytorch.org/whl/{index}")
          and pip(vpy, "--upgrade", "chatterbox-tts"))
    if not ok:
        return False
    if "nano" in variants and not DRY:
        probe = ("import inspect; from chatterbox.tts_turbo import ChatterboxTurboTTS as C; "
                 "ok = 'nano' in inspect.signature(C.from_pretrained).parameters or 'nano' in inspect.getsource(C.from_pretrained); "
                 "raise SystemExit(0 if ok else 1)")
        if subprocess.call([vpy, "-c", probe]) != 0:
            say("   The PyPI release of chatterbox-tts has no Nano - installing the GitHub 'master' version over it.")
            done = False
            for branch in ("master", "main"):
                if pip(vpy, "--force-reinstall", "--no-deps",
                       f"https://github.com/resemble-ai/chatterbox/archive/refs/heads/{branch}.zip"):
                    done = True
                    break
            if not done or subprocess.call([vpy, "-c", probe]) != 0:
                say("   [!] Could not get a Chatterbox build with Nano. The other models are unaffected.")
                variants = [v for v in variants if v != "nano"]
    if not variants:
        return False
    say(f"   Downloading model weights: {', '.join(variants)} (this is the big download) ...")
    if not download_models(vpy, "chatterbox:" + ",".join(variants)):
        return False
    st["chatterbox"] = sorted(set(st.get("chatterbox", [])) | set(variants))
    return True


def main():
    global DRY
    ap = argparse.ArgumentParser()
    ap.add_argument("--engines", default="")
    ap.add_argument("--variants", default="")
    ap.add_argument("--gpu", default="auto", choices=["auto", "yes", "no"])
    ap.add_argument("--dry-run", action="store_true")
    a = ap.parse_args()
    DRY = a.dry_run

    engines = [e for e in a.engines.split(",") if e in ENGINES]
    variants = [v for v in a.variants.split(",") if v in CHATTERBOX_VARIANTS]
    if "chatterbox" in engines and not variants:
        variants = ["nano"]
    gpu = has_nvidia() if a.gpu == "auto" else a.gpu == "yes"
    if not engines:
        say("Nothing selected.")
        return 0

    st = load_state()
    say("=" * 60)
    say("  Pastecut voice setup: " + ", ".join(engines) + (f" (Chatterbox: {', '.join(variants)})" if variants else ""))
    say("=" * 60)

    results = {}
    core_pkgs = []
    if "edge" in engines:
        core_pkgs.append("edge-tts")
    if "kokoro" in engines:
        core_pkgs += ["kokoro-onnx", "soundfile", "numpy"]
    if "whisper" in engines:
        core_pkgs.append("faster-whisper")
    ok_core = ensure_core(st, core_pkgs)
    save_state(st)
    if not ok_core:
        say("\n[!] Could not create the core environment. Is Python 3.10 or newer installed? https://www.python.org/downloads/")
        return 1
    if "edge" in engines:
        st["edge"] = True
        results["Edge-TTS"] = True
    if "whisper" in engines:
        st["whisper"] = True
        results["Word timing (Whisper)"] = True
    if "kokoro" in engines:
        say("\n=== Kokoro (offline, ~350 MB model) ===")
        results["Kokoro"] = install_kokoro_model(st)
    save_state(st)
    if "pocket" in engines:
        results["Pocket TTS"] = install_pocket(st)
        save_state(st)
    if "chatterbox" in engines:
        results["Chatterbox"] = install_chatterbox(st, variants, gpu)
        save_state(st)

    say("\n" + "=" * 60)
    for name, ok in results.items():
        say(f"  {'OK    ' if ok else 'FAILED'}  {name}")
    say("=" * 60)
    if not all(results.values()):
        say("Something failed. Read the messages above, fix it (internet / disk space) and run setup again.")
        return 1
    say("Done. Pick your engine in the Voice tab.")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except KeyboardInterrupt:
        say("\nCancelled.")
        sys.exit(1)
