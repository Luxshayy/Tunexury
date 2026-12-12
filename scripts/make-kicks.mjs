/**
 * Writes test-media/kicks.wav: 40 s of isolated kick drums at irregular intervals over
 * silence. The onsets are unambiguous, so the acceptance test can measure the lag between
 * a kick in the exported audio track and the visual reaction in the exported video.
 *   node scripts/make-kicks.mjs
 */
import { writeFileSync, mkdirSync } from 'node:fs';
const rate = 48000, seconds = 40, n = rate * seconds;
const pcm = new Float32Array(n);
let seed = 7;
const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
for (let t = 0.5; t < seconds - 1; t += 0.45 + rand() * 0.6) {
  const s0 = Math.round(t * rate);
  for (let i = 0; i < rate * 0.25 && s0 + i < n; i++) {
    const x = i / rate;
    const f = 50 + 90 * Math.exp(-x * 30);            // pitch drop
    pcm[s0 + i] += 0.9 * Math.sin(2 * Math.PI * f * x) * Math.exp(-x * 14);
  }
}
const buf = Buffer.alloc(44 + n * 2);
buf.write('RIFF', 0); buf.writeUInt32LE(36 + n * 2, 4); buf.write('WAVEfmt ', 8);
buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22);
buf.writeUInt32LE(rate, 24); buf.writeUInt32LE(rate * 2, 28); buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34);
buf.write('data', 36); buf.writeUInt32LE(n * 2, 40);
for (let i = 0; i < n; i++) buf.writeInt16LE(Math.max(-32767, Math.min(32767, Math.round(pcm[i] * 32767))), 44 + i * 2);
mkdirSync('test-media', { recursive: true });
writeFileSync('test-media/kicks.wav', buf);
console.log('test-media/kicks.wav written');
