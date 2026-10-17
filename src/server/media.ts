// ffmpeg / ffprobe / macOS `say` / Swift text-card helpers.
import { spawn, execFileSync } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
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
  return { duration: +j.format.duration || 0, size: +j.format.size || 0, video: v ? { codec: v.codec_name, width: v.width, height: v.height, fps: v.r_frame_rate } : null, audio: a ? { codec: a.codec_name, sampleRate: +a.sample_rate, channels: a.channels } : null };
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

export function voices(): { name: string; locale: string }[] {
  if (process.platform !== 'darwin') return [{ name: 'espeak-ng en-us', locale: 'en_US' }];
  try {
    return execFileSync('say', ['-v', '?']).toString().split('\n').map(l => l.match(/^(.+?)\s{2,}([a-z]{2}_[A-Z]{2})/)).filter(Boolean)
      .map(m => ({ name: m![1].trim(), locale: m![2] })).filter(v => v.locale.startsWith('en_'));
  } catch { return []; }
}

/** Synthesize narration with macOS TTS and normalize loudness. */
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
  const bin = path.join(DATA_DIR, 'bin', 'textcards');
  const candidates = [process.env.LV_TEXTCARDS, bin].filter(Boolean) as string[];
  for (const c of candidates) if (existsSync(c)) return (textcardsBin = c);
  const src = [process.env.LV_RESOURCES && path.join(process.env.LV_RESOURCES, 'textcards.swift'), path.join(process.cwd(), 'scripts', 'textcards.swift')].find(p => p && existsSync(p));
  if (!src) return null;
  try { execFileSync('mkdir', ['-p', path.dirname(bin)]); await run('swiftc', ['-O', src, '-o', bin], { timeoutMs: 180_000 }); return (textcardsBin = bin); }
  catch { return null; }
}

export type TextCard = { text: string; out: string; w: number; h: number; size: number; color: string; y: number; stroke?: number; shade?: boolean; maxWidth?: number; font?: string };
export async function renderTextCards(cards: TextCard[], specPath: string) {
  const bin = await textcards();
  if (!bin) throw new Error('Text renderer unavailable (Swift toolchain missing)');
  writeFileSync(specPath, JSON.stringify(cards));
  await run(bin, [specPath]);
}

export async function tools() {
  const ver = async (cmd: string, args: string[]) => { try { return (await run(cmd, args, { timeoutMs: 5000 })).stdout.split('\n')[0]; } catch { return null; } };
  return { ffmpeg: await ver('ffmpeg', ['-version']), ffprobe: await ver('ffprobe', ['-version']), say: voices().length > 0, tts: process.platform === 'darwin' ? 'macOS say' : 'espeak-ng', textRenderer: !!(await textcards()) };
}
