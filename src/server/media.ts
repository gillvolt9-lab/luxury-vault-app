// ffmpeg / ffprobe / macOS `say` / Swift text-card helpers.
import { spawn, execFileSync } from 'node:child_process';
import { existsSync, writeFileSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from './db';

// GUI apps get a minimal PATH; include Homebrew locations.
process.env.PATH = [process.env.PATH, '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin'].filter(Boolean).join(':');

export function run(cmd: string, args: string[], opts: { onLine?: (l: string) => void; timeoutMs?: number } = {}): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    const t = setTimeout(() => { p.kill('SIGKILL'); reject(new Error(`${cmd} timed out`)); }, opts.timeoutMs ?? 30 * 60_000);
    p.stdout.on('data', d => { stdout += d; if (opts.onLine) d.toString().split('\n').forEach(opts.onLine); });
    p.stderr.on('data', d => { stderr += d; if (stderr.length > 2e6) stderr = stderr.slice(-1e6); });
    p.on('error', e => { clearTimeout(t); reject(e); });
    p.on('close', code => { clearTimeout(t); code === 0 ? resolve({ stdout, stderr }) : reject(new Error(`${cmd} exited ${code}: ${stderr.split('\n').filter(Boolean).slice(-3).join(' | ')}`)); });
  });
}

export async function probe(file: string) {
  const { stdout } = await run('ffprobe', ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file]);
  const j = JSON.parse(stdout);
  const v = j.streams.find((s: any) => s.codec_type === 'video'), a = j.streams.find((s: any) => s.codec_type === 'audio');
  return { duration: +j.format.duration || 0, videoDuration: v?.duration ? +v.duration : null, audioDuration: a?.duration ? +a.duration : null, size: +j.format.size || 0, video: v ? { codec: v.codec_name, width: v.width, height: v.height, fps: v.r_frame_rate } : null, audio: a ? { codec: a.codec_name, sampleRate: +a.sample_rate, channels: a.channels } : null };
}

/** Run ffmpeg reporting 0-100 progress against an expected duration. */
export function ffmpeg(args: string[], expectedSec: number, onProgress?: (pct: number) => void) {
  return run('ffmpeg', ['-hide_banner', '-y', '-progress', 'pipe:1', '-nostats', ...args], {
    onLine: l => { const m = l.match(/^out_time_us=(\d+)/); if (m && onProgress && expectedSec > 0) onProgress(Math.min(99, (+m[1] / 1e6 / expectedSec) * 100)); },
  });
}

export async function loudness(file: string) {
  const { stderr } = await run('ffmpeg', ['-hide_banner', '-nostats', '-i', file, '-af', 'ebur128=peak=true', '-f', 'null', '-']);
  const sum = stderr.slice(stderr.lastIndexOf('Summary:'));
  return { integratedLufs: +(sum.match(/I:\s+(-?[\d.]+) LUFS/)?.[1] ?? NaN), truePeak: +(sum.match(/Peak:\s+(-?[\d.]+) dBFS/)?.[1] ?? NaN), lra: +(sum.match(/LRA:\s+(-?[\d.]+) LU/)?.[1] ?? NaN) };
}

/** Detect black frames, frozen frames, and silence in one decode pass each. */
export async function defects(file: string) {
  const v = await run('ffmpeg', ['-hide_banner', '-nostats', '-i', file, '-vf', 'blackdetect=d=0.5:pix_th=0.08,freezedetect=n=0.002:d=2.5', '-an', '-f', 'null', '-']);
  const black = [...v.stderr.matchAll(/black_start:([\d.]+) black_end:([\d.]+)/g)].map(m => ({ start: +m[1], end: +m[2] }));
  const fs = [...v.stderr.matchAll(/freeze_start: ([\d.]+)/g)].map(m => +m[1]);
  const fe = [...v.stderr.matchAll(/freeze_end: ([\d.]+)/g)].map(m => +m[1]);
  const frozen = fs.map((s, i) => ({ start: s, end: fe[i] ?? null }));
  const a = await run('ffmpeg', ['-hide_banner', '-nostats', '-i', file, '-af', 'silencedetect=noise=-45dB:d=1.2', '-vn', '-f', 'null', '-']);
  const ss = [...a.stderr.matchAll(/silence_start: ([\d.]+)/g)].map(m => +m[1]);
  const se = [...a.stderr.matchAll(/silence_end: ([\d.]+)/g)].map(m => +m[1]);
  return { black, frozen, silence: ss.map((s, i) => ({ start: s, end: se[i] ?? null })) };
}

/** Silent spans (below -45 dB) of at least `minDur` seconds; open-ended silence runs to the end of the file. */
export async function silences(file: string, minDur = 0.3) {
  const a = await run('ffmpeg', ['-hide_banner', '-nostats', '-i', file, '-af', `silencedetect=noise=-45dB:d=${minDur}`, '-vn', '-f', 'null', '-']);
  const ss = [...a.stderr.matchAll(/silence_start: (-?[\d.]+)/g)].map(m => Math.max(0, +m[1]));
  const se = [...a.stderr.matchAll(/silence_end: ([\d.]+)/g)].map(m => +m[1]);
  return ss.map((s, i) => ({ start: s, end: se[i] ?? Infinity }));
}

/** Keep only the given time ranges of an audio file (tightens long pauses without touching speech). */
export async function keepRanges(input: string, out: string, ranges: { start: number; end: number }[]) {
  const expr = ranges.map(r => `between(t,${r.start.toFixed(3)},${r.end.toFixed(3)})`).join('+');
  await run('ffmpeg', ['-hide_banner', '-y', '-i', input, '-af', `aselect='${expr}',asetpts=N/SR/TB`, out]);
  return out;
}

/** Narration + music bed. The bed sits `volumeDb` under full scale and is side-chain ducked whenever the narrator speaks. */
export function duckFilter(narIn: string, musIn: string, duration: number, volumeDb = -20) {
  return `[${narIn}]asplit=2[nar][key];[${musIn}]aresample=48000,aformat=channel_layouts=stereo,volume=${volumeDb}dB,afade=t=in:d=1.2,afade=t=out:st=${Math.max(0, duration - 2).toFixed(2)}:d=2[mus];` +
    `[mus][key]sidechaincompress=threshold=0.03:ratio=4:attack=15:release=350[duck];[nar][duck]amix=inputs=2:duration=first:normalize=0[aout]`;
}

export function voices(): { name: string; locale: string }[] {
  if (process.platform !== 'darwin') return [{ name: 'espeak-ng en-us', locale: 'en_US' }];
  try {
    return execFileSync('say', ['-v', '?']).toString().split('\n').map(l => l.match(/^(.+?)\s{2,}([a-z]{2}_[A-Z]{2})/)).filter(Boolean)
      .map(m => ({ name: m![1].trim(), locale: m![2] })).filter(v => v.locale.startsWith('en_'));
  } catch { return []; }
}

/** Synthesize narration with macOS TTS and normalize loudness. */
/** Two-pass-free loudness normalization of any narration file to AAC stereo 48 kHz. */
/** Measured-gain loudness normalization for speech: apply gain, measure the actual stereo output, correct once.
 *  A limiter (≈ -2 dBFS) holds peaks, so short, peaky TTS can reach the target without clipping. */
export async function normalizeAudio(input: string, out: string, targetLufs: number) {
  const encode = (gainDb: number) => run('ffmpeg', ['-hide_banner', '-y', '-i', input, '-af', `aresample=48000,pan=stereo|c0=c0|c1=c0,volume=${gainDb.toFixed(2)}dB,alimiter=limit=0.79:attack=5:release=50:level=false`, '-c:a', 'aac', '-b:a', '192k', out]);
  const first = await loudness(input);
  if (!Number.isFinite(first.integratedLufs)) throw new Error('Could not measure narration loudness');
  let gain = targetLufs - first.integratedLufs;
  await encode(gain);
  const got = await loudness(out);
  if (Number.isFinite(got.integratedLufs) && Math.abs(got.integratedLufs - targetLufs) > 0.5) { gain += targetLufs - got.integratedLufs; await encode(gain); }
  return out;
}

// ---------------------------------------------------------------- Kokoro TTS (local, Apache-2.0 model hexgrad/Kokoro-82M)
// The Kokoro env lives with the installed app's data; dev/test services (other data dirs) reuse it read-only.
const KOKORO_DIR = process.env.LV_KOKORO_DIR || [path.join(DATA_DIR, 'kokoro'), path.join(process.env.HOME || '', 'Library/Application Support/com.luxuryvault.app.main/kokoro')].find(d => existsSync(path.join(d, 'venv'))) || path.join(DATA_DIR, 'kokoro');
const KOKORO_PY = path.join(KOKORO_DIR, 'venv', 'bin', 'python');
const kokoroScript = () => [process.env.LV_RESOURCES && path.join(process.env.LV_RESOURCES, 'kokoro_tts.py'), path.join(process.cwd(), 'scripts', 'kokoro_tts.py')].find(p => p && existsSync(p)) || null;
export function kokoroStatus() {
  const script = kokoroScript();
  const model = existsSync(path.join(KOKORO_DIR, 'hf', 'hub', 'models--hexgrad--Kokoro-82M'));
  return { installed: existsSync(KOKORO_PY) && !!script, modelCached: model, python: existsSync(KOKORO_PY), script: !!script, dir: KOKORO_DIR };
}
export type KokoroResult = { provider: 'kokoro'; kokoro_version: string; model: string; voice: string; speed: number; sample_rate: number; duration: number; segments: { index: number; start: number; end: number }[]; words: { word: string; start: number; end: number; segment: number }[]; timed_words: number; elapsed_s: number };
/** Synthesize segments with Kokoro; writes the raw WAV and returns word timings + provenance. */
export async function kokoroSynthesize(segments: string[], wavOut: string, voice: string, speed: number): Promise<KokoroResult> {
  const st = kokoroStatus();
  if (!st.installed) throw new Error('Kokoro is not installed (expected a Python env in the app data folder)');
  const spec = wavOut.replace(/\.wav$/, '.kokoro-spec.json'), meta = wavOut.replace(/\.wav$/, '.kokoro.json');
  writeFileSync(spec, JSON.stringify({ segments, voice, speed, out_wav: wavOut, out_json: meta, pause: 0.18 }));
  await new Promise<void>((resolve, reject) => {
    const p = spawn(KOKORO_PY, [kokoroScript()!, spec], { env: { ...process.env, HF_HOME: path.join(KOKORO_DIR, 'hf'), HF_HUB_OFFLINE: st.modelCached ? '1' : '0', TOKENIZERS_PARALLELISM: 'false', PYTHONWARNINGS: 'ignore' }, stdio: ['ignore', 'ignore', 'pipe'] });
    let err = ''; p.stderr.on('data', d => { err = (err + d).slice(-4000); });
    const t = setTimeout(() => { p.kill('SIGKILL'); reject(new Error('Kokoro timed out')); }, 10 * 60_000);
    p.on('error', e => { clearTimeout(t); reject(e); });
    p.on('close', code => { clearTimeout(t); code === 0 ? resolve() : reject(new Error(`Kokoro exited ${code}: ${err.split('\n').filter(l => /Error|error:/.test(l)).slice(-2).join(' | ') || err.slice(-300)}`)); });
  });
  return JSON.parse(readFileSync(meta, 'utf8'));
}

// ---------------------------------------------------------------- Orpheus (long-form narration, local, Apple Silicon)
const ORPHEUS_DIR = process.env.LV_ORPHEUS_DIR || path.join(DATA_DIR, 'tts', 'orpheus');
const ORPHEUS_PY = path.join(ORPHEUS_DIR, 'venv', 'bin', 'python');
const resource = (name: string) => [process.env.LV_RESOURCES && path.join(process.env.LV_RESOURCES, name), path.join(process.cwd(), 'scripts', name)].find(p => p && existsSync(p)) || null;
const orpheusScript = () => resource('orpheus_tts.py');
export const ALIGNER_MODEL = 'mlx-community/Qwen3-ForcedAligner-0.6B-8bit';
export const alignerReady = () => existsSync(ORPHEUS_PY) && !!resource('align_words.py') && existsSync(path.join(ORPHEUS_DIR, 'hf', 'hub', `models--${ALIGNER_MODEL.replace('/', '--')}`));
export function orpheusStatus() {
  const script = orpheusScript();
  const modelCached = existsSync(path.join(ORPHEUS_DIR, 'hf', 'hub', 'models--mlx-community--orpheus-3b-0.1-ft-4bit'));
  return { installed: existsSync(ORPHEUS_PY) && !!script, modelCached, dir: ORPHEUS_DIR, script };
}
/** Local Orpheus synthesis with the same result contract as Kokoro (sentence-exact, word-proportional timings). */
export async function orpheusSynthesize(segments: string[], wavOut: string, voice: string, model: string): Promise<KokoroResult> {
  const st = orpheusStatus();
  if (!st.installed) throw new Error(`Orpheus narration is not installed (expected ${ORPHEUS_DIR}/venv and scripts/orpheus_tts.py)`);
  const spec = wavOut.replace(/\.wav$/, '.orpheus-spec.json'), meta = wavOut.replace(/\.wav$/, '.orpheus.json');
  writeFileSync(spec, JSON.stringify({ segments, voice, model, out_wav: wavOut, out_json: meta, pause: 0.35, sentence_pause: 0.22 }));
  await new Promise<void>((resolve, reject) => {
    const p = spawn(ORPHEUS_PY, ['-I', st.script!, spec], { env: { ...process.env, HF_HOME: path.join(ORPHEUS_DIR, 'hf'), HF_HUB_OFFLINE: st.modelCached ? '1' : '0', TOKENIZERS_PARALLELISM: 'false', PYTHONWARNINGS: 'ignore' }, stdio: ['ignore', 'ignore', 'pipe'] });
    let err = ''; p.stderr.on('data', d => { err = (err + d).slice(-4000); });
    const t = setTimeout(() => { p.kill('SIGKILL'); reject(new Error('Orpheus timed out after 90 min')); }, 90 * 60_000); // ~2× real time; 15-min script ≈ 30 min
    p.on('error', e => { clearTimeout(t); reject(e); });
    p.on('close', code => { clearTimeout(t); code === 0 ? resolve() : reject(new Error(`Orpheus exited ${code}: ${err.split('\n').filter(l => /Error|error:/.test(l)).slice(-2).join(' | ') || err.slice(-300)}`)); });
  });
  return JSON.parse(readFileSync(meta, 'utf8'));
}

/** Real word timestamps for an Orpheus narration: each spoken sentence force-aligned to its text (local, ~35 s for 8 min). */
export async function orpheusAlign(wav: string): Promise<{ words: { word: string; start: number; end: number; segment: number }[]; aligned_words: number; total_words: number; method: string; elapsed_s: number }> {
  if (!alignerReady()) throw new Error(`Forced aligner not installed (${ALIGNER_MODEL} in ${ORPHEUS_DIR}/hf)`);
  const base = wav.replace(/\.wav$/, ''), spec = `${base}.align-spec.json`, out = `${base}.aligned.json`;
  writeFileSync(spec, JSON.stringify({ wav, orpheus_json: `${base}.orpheus.json`, orpheus_spec: `${base}.orpheus-spec.json`, model: ALIGNER_MODEL, out_json: out }));
  await new Promise<void>((resolve, reject) => {
    const p = spawn(ORPHEUS_PY, ['-I', resource('align_words.py')!, spec], { env: { ...process.env, HF_HOME: path.join(ORPHEUS_DIR, 'hf'), HF_HUB_OFFLINE: '1', TOKENIZERS_PARALLELISM: 'false', PYTHONWARNINGS: 'ignore' } });
    let err = ''; p.stderr.on('data', d => { err = (err + d).slice(-4000); });
    const t = setTimeout(() => { p.kill('SIGKILL'); reject(new Error('Forced alignment timed out after 20 min')); }, 20 * 60_000);
    p.on('error', e => { clearTimeout(t); reject(e); });
    p.on('close', code => { clearTimeout(t); code === 0 ? resolve() : reject(new Error(`Aligner exited ${code}: ${err.split('\n').filter(l => /Error/.test(l)).slice(-2).join(' | ') || err.slice(-300)}`)); });
  });
  return JSON.parse(readFileSync(out, 'utf8'));
}

export async function narrate(text: string, out: string, voice: string, rate: number, targetLufs: number) {
  const aiff = out.replace(/\.\w+$/, '.aiff');
  const txt = out.replace(/\.\w+$/, '.txt');
  writeFileSync(txt, text);
  if (process.platform === 'darwin') await run('say', ['-v', voice, '-r', String(rate), '-o', aiff, '-f', txt]);
  else await run('espeak-ng', ['-v', 'en-us', '-s', String(Math.round(rate * 0.95)), '-w', aiff, '-f', txt]); // cloud/Linux fallback: lower quality voice
  await run('ffmpeg', ['-hide_banner', '-y', '-i', aiff, '-af', `loudnorm=I=${targetLufs}:TP=-1.5:LRA=11,aresample=48000`, '-ac', '2', '-c:a', 'aac', '-b:a', '192k', out]);
  return out;
}

let textcardsBin: string | null = null;
/** Compile the Swift text renderer once; null if Swift is unavailable. */
export async function textcards(): Promise<string | null> {
  if (textcardsBin && existsSync(textcardsBin)) return textcardsBin;
  const bin = path.join(DATA_DIR, 'bin', 'textcards-v2'); // bump when scripts/textcards.swift changes
  const candidates = [process.env.LV_TEXTCARDS, bin].filter(Boolean) as string[];
  for (const c of candidates) if (existsSync(c)) return (textcardsBin = c);
  const src = [process.env.LV_RESOURCES && path.join(process.env.LV_RESOURCES, 'textcards.swift'), path.join(process.cwd(), 'scripts', 'textcards.swift')].find(p => p && existsSync(p));
  if (!src) return null;
  try { execFileSync('mkdir', ['-p', path.dirname(bin)]); await run('swiftc', ['-O', src, '-o', bin], { timeoutMs: 180_000 }); return (textcardsBin = bin); }
  catch { return null; }
}

export type TextCard = { text: string; out: string; w: number; h: number; size: number; color: string; y: number; stroke?: number; shade?: boolean; maxWidth?: number; font?: string; highlight?: string; highlightColor?: string; shadeAlpha?: number };
export async function renderTextCards(cards: TextCard[], specPath: string) {
  const bin = await textcards();
  if (!bin) throw new Error('Text renderer unavailable (Swift toolchain missing)');
  writeFileSync(specPath, JSON.stringify(cards));
  const { stdout } = await run(bin, [specPath]);
  // The renderer prints the drawn text box of each card (pixels, top-left origin) for safe-area checks.
  try { return JSON.parse(stdout.trim().split('\n').pop() || '[]') as { out: string; x: number; y: number; w: number; h: number; fontSize: number }[]; } catch { return []; }
}

export async function tools() {
  const ver = async (cmd: string, args: string[]) => { try { return (await run(cmd, args, { timeoutMs: 5000 })).stdout.split('\n')[0]; } catch { return null; } };
  return { ffmpeg: await ver('ffmpeg', ['-version']), ffprobe: await ver('ffprobe', ['-version']), say: voices().length > 0, tts: process.platform === 'darwin' ? 'macOS say' : 'espeak-ng', textRenderer: !!(await textcards()) };
}

/** Final audio mix: narration on top; music bed ducked by narration (depth per setting) with optional
 *  breaths (music dips) ; effects bus ducked lightly so speech always stays in front; true-peak-safe limiter. */
export function mixGraph(o: { nar: string; music?: string; accents?: string; textures?: string; duration: number; musicGain: number; duck: 'light' | 'normal' | 'strong'; breaths: { start: number; end: number }[] }) {
  const ratio = { light: 2.5, normal: 4, strong: 8 }[o.duck] ?? 4;
  const parts = [`[${o.nar}]asplit=3[nar][k1][k2]`], mix = ['[nar]'];
  if (o.music) {
    const breath = o.breaths.map(z => `between(t,${z.start},${z.end})`).join('+');
    parts.push(`[${o.music}]aresample=48000,aformat=channel_layouts=stereo,volume=${o.musicGain}dB${breath ? `,volume='if(${breath},0.25,1)':eval=frame` : ''},afade=t=in:d=1.2,afade=t=out:st=${Math.max(0, o.duration - 2).toFixed(2)}:d=2[mus]`, `[mus][k1]sidechaincompress=threshold=0.03:ratio=${ratio}:attack=15:release=350[mduck]`);
    mix.push('[mduck]');
  } else parts.push('[k1]anullsink');
  if (o.textures) { parts.push(`[${o.textures}][k2]sidechaincompress=threshold=0.03:ratio=2.5:attack=15:release=300[tduck]`); mix.push('[tduck]'); }
  else parts.push('[k2]anullsink');
  if (o.accents) mix.push(`[${o.accents}]`);
  parts.push(`${mix.join('')}amix=inputs=${mix.length}:duration=first:normalize=0,alimiter=limit=0.89:attack=5:release=50:level=false:latency=1[aout]`);
  return parts.join(';');
}

/** Sample peak in dBFS (volumedetect). Used to level short accents, where integrated LUFS under-reads. */
export async function peakDb(file: string) {
  const { stderr } = await run('ffmpeg', ['-hide_banner', '-nostats', '-i', file, '-af', 'volumedetect', '-f', 'null', '-']);
  return +(stderr.match(/max_volume: (-?[\d.]+) dB/)?.[1] ?? NaN);
}
