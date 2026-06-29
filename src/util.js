import { CONFIG } from './config.js';

/**
 * Race a promise against a timeout. Rejects with a clear Error on timeout,
 * but the underlying work is NOT cancelled (JS can't cancel most promises) —
 * that's fine; we just unblock the await so the graph keeps moving.
 */
export function withTimeout(promise, ms, label = 'operation') {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Timeout (${label}) after ${ms}ms`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/** Convenience: timeout by named config key, e.g. withTimeoutKey(x, 'pathfinder'). */
export function withTimeoutKey(promise, key, label) {
  return withTimeout(promise, CONFIG.timeouts[key], label || key);
}

/** Like sleep, but unstoppable. */
export const sleep = (ms) => new Promise(r => setTimeout(r, ms));

/**
 * Humanized jitter helper. Returns a duration roughly proportional to a base,
 * with a small random factor so repeated actions don't look mechanical.
 */
export function jitter(base, spread = 0.15) {
  return Math.round(base * (1 + (Math.random() - 0.5) * spread * 2));
}

/**
 * Split a string into "typing" chunks (sent as separate chat lines).
 */
export function chunkMessage(text, maxLen = 100) {
  const clean = (text || '').trim();
  if (!clean) return [];
  if (clean.length <= maxLen) return [clean];
  const sentences = clean.split(/(?<=[.!?])\s+/);
  const out = [];
  let buf = '';
  for (const s of sentences) {
    if ((buf + ' ' + s).trim().length > maxLen && buf) {
      out.push(buf.trim());
      buf = s;
    } else {
      buf = (buf ? buf + ' ' : '') + s;
    }
  }
  if (buf.trim()) out.push(buf.trim());
  return out;
}
