"""Kokoro narration worker for Luxury Vault.

Usage: python kokoro_tts.py spec.json
spec: {"segments": ["text", ...], "voice": "am_adam", "speed": 1.0, "out_wav": "...", "out_json": "...", "pause": 0.18}
Writes a 24 kHz mono WAV and a JSON file with word-level timestamps and provenance.
"""
import json
import sys
import time

import numpy as np
import soundfile as sf
from kokoro import KPipeline, __version__ as KOKORO_VERSION

REPO = "hexgrad/Kokoro-82M"
SR = 24000


def main(spec_path: str) -> None:
    spec = json.load(open(spec_path))
    voice, speed, pause = spec.get("voice", "am_adam"), float(spec.get("speed", 1.0)), float(spec.get("pause", 0.18))
    lang = voice[0]  # 'a' = American English, 'b' = British English (Kokoro voice naming)
    t0 = time.time()
    pipe = KPipeline(lang_code=lang, repo_id=REPO)
    chunks, words, offset, segs = [], [], 0.0, []
    for si, text in enumerate(spec["segments"]):
        seg_start = offset
        for result in pipe(text, voice=voice, speed=speed, split_pattern=r"\n+"):
            audio = result.audio
            if audio is None:
                continue
            audio = audio.cpu().numpy() if hasattr(audio, "cpu") else np.asarray(audio)
            for tok in result.tokens or []:
                if tok.start_ts is None or tok.end_ts is None:
                    continue
                words.append({"word": tok.text, "start": round(offset + tok.start_ts, 3), "end": round(offset + tok.end_ts, 3), "ws": tok.whitespace, "segment": si})
            chunks.append(audio)
            offset += len(audio) / SR
        segs.append({"index": si, "start": round(seg_start, 3), "end": round(offset, 3)})
        if si < len(spec["segments"]) - 1 and pause > 0:
            chunks.append(np.zeros(int(pause * SR), dtype=np.float32))
            offset += pause
    if not chunks:
        raise SystemExit("Kokoro produced no audio")
    audio = np.concatenate(chunks)
    sf.write(spec["out_wav"], audio, SR)
    json.dump({
        "provider": "kokoro", "kokoro_version": KOKORO_VERSION, "model": REPO, "voice": voice, "speed": speed,
        "sample_rate": SR, "duration": round(len(audio) / SR, 3), "segments": segs, "words": words,
        "timed_words": len(words), "elapsed_s": round(time.time() - t0, 2),
    }, open(spec["out_json"], "w"))


if __name__ == "__main__":
    main(sys.argv[1])
