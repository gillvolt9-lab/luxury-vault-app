"""Local Orpheus narration (mlx-audio, Apple Silicon). Same contract as kokoro_tts.py so the voice stage is unchanged.

Usage: python orpheus_tts.py spec.json
spec: {"segments": ["text", ...], "voice": "dan", "model": "mlx-community/orpheus-3b-0.1-ft-4bit",
       "out_wav": "...", "out_json": "...", "pause": 0.35, "sentence_pause": 0.22}
The model is loaded once; each sentence is generated separately (Orpheus is most stable on sentence-length input).
Word timings are distributed within each sentence by character length — sentence boundaries are exact.
"""
import json, re, sys, time
import numpy as np
from mlx_audio.tts.utils import load_model
from mlx_audio.audio_io import write as audio_write


def sentences(text):
    parts = re.split(r'(?<=[.!?])\s+', text.strip())
    out = []
    for p in parts:
        while len(p) > 240:  # very long sentence: split at a comma near the middle
            cut = p.rfind(',', 0, 200)
            cut = cut if cut > 60 else 200
            out.append(p[:cut + 1].strip()); p = p[cut + 1:].strip()
        if p: out.append(p)
    return out


def main(spec_path):
    spec = json.load(open(spec_path))
    t0 = time.time()
    model = load_model(model_path=spec.get("model", "mlx-community/orpheus-3b-0.1-ft-4bit"))
    sr = model.sample_rate
    chunks, words, segs, offset = [], [], [], 0.0
    pause, spause = float(spec.get("pause", 0.35)), float(spec.get("sentence_pause", 0.22))
    for si, text in enumerate(spec["segments"]):
        seg_start = offset
        sents = sentences(text)
        for k, sent in enumerate(sents):
            pieces = [np.array(r.audio, dtype=np.float32).reshape(-1) for r in model.generate(text=sent, voice=spec.get("voice", "dan"), verbose=False)]
            audio = np.concatenate(pieces) if pieces else np.zeros(int(0.2 * sr), dtype=np.float32)
            if not np.isfinite(audio).all() or np.abs(audio).max() < 1e-4:
                raise RuntimeError(f"Empty or invalid audio for sentence: {sent[:60]}")
            dur = len(audio) / sr
            toks = sent.split()
            weights = [max(1, len(re.sub(r'\W', '', w))) for w in toks]
            total, acc = sum(weights), 0.0
            for w, wt in zip(toks, weights):  # proportional timing inside the sentence
                st = offset + dur * acc / total; acc += wt
                words.append({"word": w, "start": round(st, 3), "end": round(offset + dur * acc / total, 3), "segment": si})
            chunks.append(audio); offset += dur
            if k < len(sents) - 1:
                chunks.append(np.zeros(int(spause * sr), dtype=np.float32)); offset += spause
        segs.append({"index": si, "start": round(seg_start, 3), "end": round(offset, 3)})
        if si < len(spec["segments"]) - 1:
            chunks.append(np.zeros(int(pause * sr), dtype=np.float32)); offset += pause
    audio = np.concatenate(chunks)
    audio_write(spec["out_wav"], audio, sr, format="wav")
    json.dump({"provider": "orpheus", "kokoro_version": "mlx-audio", "model": spec.get("model"), "voice": spec.get("voice", "dan"), "speed": 1.0,
               "sample_rate": sr, "duration": round(len(audio) / sr, 3), "segments": segs, "words": words, "timed_words": len(words),
               "elapsed_s": round(time.time() - t0, 1), "timing": "sentence-exact, word-proportional"}, open(spec["out_json"], "w"))


if __name__ == "__main__":
    main(sys.argv[1])
