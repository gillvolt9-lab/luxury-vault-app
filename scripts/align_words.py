"""Word-level caption timing for Orpheus narration by forced alignment (Qwen3-ForcedAligner, local, mlx-audio).

Usage: python align_words.py spec.json
spec: {"wav": "...narration-vN.wav", "orpheus_json": "...orpheus.json", "orpheus_spec": "...orpheus-spec.json",
       "model": "mlx-community/Qwen3-ForcedAligner-0.6B-8bit", "out_json": "..."}
The segments are read from the Orpheus spec: exactly the text that was spoken (after pronunciation substitutions).
Orpheus records exact sentence boundaries; each sentence clip is aligned on its own (short clips align reliably) and
shifted into the narration timeline. A sentence whose alignment doesn't match its words keeps proportional timing
and is counted as unaligned — the result says exactly how many words carry real timestamps.
"""
import json, os, re, sys, time
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import numpy as np
from mlx_audio.stt import load
from mlx_audio.stt.utils import load_audio

SR = 16000
PAD = 0.12  # seconds of context around each sentence clip


def sentences(text):  # must match orpheus_tts.sentences (same split → same word order)
    parts = re.split(r'(?<=[.!?])\s+', text.strip())
    out = []
    for p in parts:
        while len(p) > 240:
            cut = p.rfind(',', 0, 200)
            cut = cut if cut > 60 else 200
            out.append(p[:cut + 1].strip()); p = p[cut + 1:].strip()
        if p: out.append(p)
    return out


def spoken(token):
    return re.sub(r"[^\w']", '', token)


def main(spec_path):
    spec = json.load(open(spec_path))
    t0 = time.time()
    meta = json.load(open(spec["orpheus_json"]))
    words = meta["words"]
    audio = np.array(load_audio(spec["wav"], sr=SR)).reshape(-1)
    model = load(spec.get("model", "mlx-community/Qwen3-ForcedAligner-0.6B-8bit"))
    out, aligned, k = [], 0, 0
    for si, seg in enumerate(json.load(open(spec["orpheus_spec"]))["segments"]):
        for sent in sentences(seg):
            toks = sent.split()
            span = words[k:k + len(toks)]
            k += len(toks)
            if len(span) != len(toks):
                raise RuntimeError(f"Timing file does not match the script at: {sent[:60]}")
            s0, s1 = span[0]["start"], span[-1]["end"]
            a, b = max(0, int((s0 - PAD) * SR)), min(len(audio), int((s1 + PAD) * SR))
            items = []
            try:
                items = list(model.generate(audio=audio[a:b], text=sent, language="English"))
            except Exception as e:  # one bad sentence never sinks the narration
                print(f"align failed: {e}", file=sys.stderr)
            keep = [t for t in toks if spoken(t)]
            ok = len(items) == len(keep) and all(items[i].end_time >= items[i].start_time for i in range(len(items)))
            if ok:
                it = iter(items)
                last = s0
                for t, w in zip(toks, span):
                    if spoken(t):
                        x = next(it)
                        st, en = a / SR + x.start_time, a / SR + x.end_time
                        st, en = max(st, last - 0.01), max(en, st + 0.04)
                        out.append({"word": t, "start": round(st, 3), "end": round(en, 3), "segment": si}); last = en
                    else:
                        out.append({"word": t, "start": round(last, 3), "end": round(last, 3), "segment": si})
                aligned += len(toks)
            else:
                out.extend({**w, "word": t, "segment": si} for t, w in zip(toks, span))
    json.dump({"words": out, "aligned_words": aligned, "total_words": len(out), "model": spec.get("model"),
               "elapsed_s": round(time.time() - t0, 1), "method": "forced alignment (Qwen3-ForcedAligner) per Orpheus sentence"},
              open(spec["out_json"], "w"))


if __name__ == "__main__":
    main(sys.argv[1])
