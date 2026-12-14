# /// script
# requires-python = ">=3.10,<3.14"
# dependencies = ["piper-tts>=1.3"]
# ///
#
# Records every place's name for the info sidebar's speaker button, from the
# list in src/say.js, with the Piper voice en_US-lessac-medium (downloaded on
# the first run). Writes public/say/<file>.mp3. Needs uv, node and ffmpeg.
#
#   npm run say            only the names without a recording yet
#   npm run say -- --all   every name again

import json
import subprocess
import sys
import tempfile
import urllib.request
import wave
from pathlib import Path

from piper import PiperVoice

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "public" / "say"
VOICE = "en_US-lessac-medium"
VOICE_URL = f"https://huggingface.co/rhasspy/piper-voices/resolve/main/en/en_US/lessac/medium/{VOICE}.onnx"
CACHE = Path.home() / ".cache" / "piper-voices"

# [name, file, what to read]: the name itself, or [[ IPA ]] where Piper
# would get the name wrong.
entries = json.loads(
    subprocess.check_output(
        [
            "node",
            "--input-type=module",
            "-e",
            'import { SAY, sayFile } from "./src/say.js";'
            "console.log(JSON.stringify(Object.entries(SAY).map(([n, e]) =>"
            " [n, sayFile(n), Array.isArray(e) ? `[[ ${e[1]} ]]` : n])));",
        ],
        cwd=ROOT,
    )
)

model = CACHE / f"{VOICE}.onnx"
for suffix in ("", ".json"):
    path = model.with_name(model.name + suffix)
    if not path.exists():
        CACHE.mkdir(parents=True, exist_ok=True)
        print(f"downloading {path.name}")
        urllib.request.urlretrieve(VOICE_URL + suffix, path)
voice = PiperVoice.load(model)

OUT.mkdir(parents=True, exist_ok=True)
redo = "--all" in sys.argv
made = 0
for name, file, text in entries:
    mp3 = OUT / f"{file}.mp3"
    if mp3.exists() and not redo:
        continue
    with tempfile.NamedTemporaryFile(suffix=".wav") as tmp:
        with wave.open(tmp.name, "wb") as w:
            voice.synthesize_wav(text, w)
        # Silence trimmed off both ends, so it speaks the moment it's tapped.
        trim = "silenceremove=start_periods=1:start_threshold=-50dB"
        subprocess.run(
            ["ffmpeg", "-loglevel", "error", "-y", "-i", tmp.name,
             "-af", f"{trim},areverse,{trim},areverse",
             "-ac", "1", "-codec:a", "libmp3lame", "-q:a", "5", str(mp3)],
            check=True,
        )
    made += 1

known = {f"{file}.mp3" for _, file, _ in entries}
for stale in OUT.glob("*.mp3"):
    if stale.name not in known:
        stale.unlink()
        print(f"removed {stale.name}")
size = sum(p.stat().st_size for p in OUT.glob("*.mp3"))
print(f"{made} recorded, {len(entries)} in all, {size // 1024} KB")
