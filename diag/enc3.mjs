import fs from 'node:fs';
import gifenc from 'gifenc';
const { GIFEncoder, applyPalette, quantize } = gifenc;

const W = Number(process.env.W), H = Number(process.env.H);
const FPS = Number(process.env.FPS || 15);
const T = Number(process.env.T || 0); // delta threshold (0 = off)
const COLORS = Number(process.env.COLORS || 255);
const DITHER = process.env.DITHER !== '0';
const RAW = process.env.RAW;
const NFRAMES = process.env.NFRAMES ? Number(process.env.NFRAMES) : undefined;

const src = fs.readFileSync(RAW);
const frameBytes = W * H * 4;
const total = Math.min(src.length / frameBytes, NFRAMES || Infinity);

function ditherToIndices(rgba, palette, skip) {
  const out = new Uint8Array(W * H);
  const errR = new Float32Array(W + 2), errG = new Float32Array(W + 2), errB = new Float32Array(W + 2);
  const nextR = new Float32Array(W + 2), nextG = new Float32Array(W + 2), nextB = new Float32Array(W + 2);
  for (let y = 0; y < H; y++) {
    nextR.fill(0); nextG.fill(0); nextB.fill(0);
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      if (skip && skip[y * W + x]) { out[y * W + x] = 255; continue; }
      const r = Math.max(0, Math.min(255, rgba[i] + errR[x + 1]));
      const g = Math.max(0, Math.min(255, rgba[i + 1] + errG[x + 1]));
      const b = Math.max(0, Math.min(255, rgba[i + 2] + errB[x + 1]));
      let best = 0, bd = Infinity;
      for (let p = 0; p < palette.length; p++) {
        const c = palette[p];
        const d = (c[0] - r) ** 2 + (c[1] - g) ** 2 + (c[2] - b) ** 2;
        if (d < bd) { bd = d; best = p; }
      }
      out[y * W + x] = best;
      const p = palette[best];
      const er = r - p[0], eg = g - p[1], eb = b - p[2];
      errR[x + 2] += (er * 7) / 16; errG[x + 2] += (eg * 7) / 16; errB[x + 2] += (eb * 7) / 16;
      nextR[x] += (er * 3) / 16; nextG[x] += (eg * 3) / 16; nextB[x] += (eb * 3) / 16;
      nextR[x + 1] += (er * 5) / 16; nextG[x + 1] += (eg * 5) / 16; nextB[x + 1] += (eb * 5) / 16;
      nextR[x + 2] += (er * 1) / 16; nextG[x + 2] += (eg * 1) / 16; nextB[x + 2] += (eb * 1) / 16;
    }
    errR.set(nextR); errG.set(nextG); errB.set(nextB);
  }
  return out;
}

const gif = GIFEncoder();
let prev = null;
let frames = 0;
let skippedTotal = 0;
for (let f = 0; f < total; f++) {
  const off = f * frameBytes;
  const rgba = new Uint8ClampedArray(src.subarray(off, off + frameBytes));
  const palette = quantize(rgba, COLORS, { format: 'rgb444' });
  while (palette.length < 256) palette.push([0, 0, 0]);
  let skip = null;
  if (T > 0 && prev) {
    skip = new Uint8Array(W * H);
    for (let p = 0, i = 0; p < W * H; p++, i += 4) {
      const dr = Math.abs(rgba[i] - prev[i]);
      const dg = Math.abs(rgba[i + 1] - prev[i + 1]);
      const db = Math.abs(rgba[i + 2] - prev[i + 2]);
      if (dr <= T && dg <= T && db <= T) { skip[p] = 1; skippedTotal++; }
    }
  }
  const indices = DITHER ? ditherToIndices(rgba, palette, skip) : applyPalette(rgba, palette, 'rgb444');
  if (!DITHER && skip) for (let p = 0; p < W * H; p++) if (skip[p]) indices[p] = 255;
  gif.writeFrame(indices, W, H, {
    palette,
    delay: Math.round(1000 / FPS),
    repeat: f === 0 ? 0 : undefined,
    transparent: !!skip,
    transparentIndex: 255,
    dispose: 1,
  });
  prev = Uint8Array.from(rgba);
  frames++;
}
gif.finish();
const bytes = gif.bytes();
const out = process.env.OUT || 'diag/out.gif';
fs.writeFileSync(out, bytes);
console.log(JSON.stringify({ out, W, H, FPS, T, frames, MB: +(bytes.length / 1048576).toFixed(2), bpp: +(bytes.length / (W * H * frames)).toFixed(3), skipPct: +((skippedTotal / (W * H * Math.max(1, frames - 1))) * 100).toFixed(1) }));
