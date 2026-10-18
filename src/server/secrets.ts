// Secrets live in the macOS Keychain (never in the DB, logs, or the UI).
// Env vars override for headless/cloud deployments.
import { execFileSync } from 'node:child_process';

const SERVICE = 'com.luxuryvault.app';
export const SECRET_KEYS = ['OPENAI_API_KEY', 'GEMINI_API_KEY', 'NVIDIA_API_KEY', 'ANTHROPIC_API_KEY', 'OPENROUTER_API_KEY', 'GROQ_API_KEY', 'TOGETHER_API_KEY', 'DEEPSEEK_API_KEY', 'MISTRAL_API_KEY', 'CEREBRAS_API_KEY', 'RESEND_API_KEY', 'S3_ACCESS_KEY_ID', 'S3_SECRET_ACCESS_KEY', 'CLOUD_ADMIN_TOKEN', 'PEXELS_API_KEY', 'YOUTUBE_API_KEY', 'YOUTUBE_CLIENT_ID', 'YOUTUBE_CLIENT_SECRET', 'YOUTUBE_REFRESH_TOKEN', 'WORKER_AUTH_TOKEN'] as const;
export type SecretKey = typeof SECRET_KEYS[number];

const cache = new Map<string, string | null>();

export function getSecret(key: SecretKey): string | null {
  if (process.env[key]) return process.env[key]!;
  if (cache.has(key)) return cache.get(key)!;
  let v: string | null = null;
  if (process.platform === 'darwin' && !process.env.LV_NO_KEYCHAIN) {
    try { v = execFileSync('security', ['find-generic-password', '-s', SERVICE, '-a', key, '-w'], { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim() || null; }
    catch { v = null; }
  }
  cache.set(key, v);
  return v;
}

export function setSecret(key: SecretKey, value: string | null) {
  if (process.platform !== 'darwin' || process.env.LV_NO_KEYCHAIN) throw new Error('Keychain storage unavailable here; use environment variables instead.');
  cache.delete(key);
  try { execFileSync('security', ['delete-generic-password', '-s', SERVICE, '-a', key], { stdio: 'ignore' }); } catch { /* absent */ }
  if (value) execFileSync('security', ['add-generic-password', '-s', SERVICE, '-a', key, '-w', value, '-U'], { stdio: 'ignore' });
}

export function secretStatus() {
  return Object.fromEntries(SECRET_KEYS.map(k => [k, { configured: !!getSecret(k), source: process.env[k] ? 'env' : getSecret(k) ? 'keychain' : null }]));
}
