import fs from 'node:fs';
import { GifReader } from 'omggif';

const file = process.argv[2];
const buf = fs.readFileSync(file);
const r = new GifReader(buf);
const W = r.width, H = r.height;
const px = new Uint8Array(W * H * 4);
const frames = [];

function luma(i) { return 0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2]; }

let prev = null;
for (let f = 0; f < r.numFrames(); f++) {
  r.decodeAndBlitFrameRGBA(f, px);
  let sum = 0, dark = 0, n = W * H;
  for (let i = 0; i < n * 4; i += 4) {
    const l = luma(i);
    sum += l;
    if (l < 16) dark++;
  }
  const mean = sum / n;
  let diff = 0;
  if (prev) {
    let d = 0;
    for (let i = 0; i < n * 4; i += 4) d += Math.abs(px[i] - prev[i]) + Math.abs(px[i + 1] - prev[i + 1]) + Math.abs(px[i + 2] - prev[i + 2]);
    diff = d / (n * 3);
  }
  const info = r.frameInfo(f);
  frames.push({ f, mean: +mean.toFixed(2), darkPct: +((dark / n) * 100).toFixed(1), diff: +diff.toFixed(2), delay: info.delay, disposal: info.disposal, transparent: info.transparent_index });
  prev = Uint8Array.from(px);
}

const means = frames.map((x) => x.mean);
const diffs = frames.map((x) => x.diff).slice(1);
const sorted = [...diffs].sort((a, b) => a - b);
const med = sorted[Math.floor(sorted.length / 2)] || 0;
const mad = sorted.map((d) => Math.abs(d - med)).sort((a, b) => a - b)[Math.floor(sorted.length / 2)] || 0;

console.log(JSON.stringify({
  file, W, H, frames: r.numFrames(),
  meanRange: [Math.min(...means), Math.max(...means)],
  meanStd: +std(means).toFixed(2),
  darkFrames: frames.filter((x) => x.darkPct > 50).length,
  lowMeanFrames: frames.filter((x) => x.mean < 12).length,
  diffMedian: +med.toFixed(2),
  diffMax: +Math.max(...diffs).toFixed(2),
  spikes: frames.slice(1).filter((x) => x.diff > med + Math.max(6, 6 * mad) && x.diff > 8).map((x) => x.f),
  delays: [...new Set(frames.map((x) => x.delay))],
  disposals: [...new Set(frames.map((x) => x.disposal))],
  transparent: [...new Set(frames.map((x) => x.transparent))],
}, null, 1));
if (process.env.SERIES) console.log(frames.map((x) => `${x.f}:${x.mean}/${x.diff}`).join(' '));

function std(a) { const m = a.reduce((s, v) => s + v, 0) / a.length; return Math.sqrt(a.reduce((s, v) => s + (v - m) ** 2, 0) / a.length); }
