import fs from 'node:fs';
import gifenc from 'gifenc';
const { GIFEncoder, applyPalette, quantize } = gifenc;

// mirrors src/lib/gif.ts dither
function ditherToIndices(rgba, palette, width, height) {
  const out = new Uint8Array(width * height);
  const errR = new Float32Array(width + 2), errG = new Float32Array(width + 2), errB = new Float32Array(width + 2);
  const nextR = new Float32Array(width + 2), nextG = new Float32Array(width + 2), nextB = new Float32Array(width + 2);
  for (let y = 0; y < height; y++) {
    nextR.fill(0); nextG.fill(0); nextB.fill(0);
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const r = Math.max(0, Math.min(255, rgba[i] + errR[x + 1]));
      const g = Math.max(0, Math.min(255, rgba[i + 1] + errG[x + 1]));
      const b = Math.max(0, Math.min(255, rgba[i + 2] + errB[x + 1]));
      let best = 0, bd = Infinity;
      for (let p = 0; p < palette.length; p++) {
        const c = palette[p];
        const d = (c[0] - r) ** 2 + (c[1] - g) ** 2 + (c[2] - b) ** 2;
        if (d < bd) { bd = d; best = p; }
      }
      out[y * width + x] = best;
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

const W = Number(process.env.W), H = Number(process.env.H);
const src = fs.readFileSync(process.env.RAW);
const frameBytes = W * H * 4;
const total = src.length / frameBytes;
const fps = Number(process.env.FPS || 15);
const mode = process.env.MODE || 'per-frame-dither';
const targetFrames = Number(process.env.NFRAMES || total);

function paletteFor(rgba, colors) {
  return quantize(rgba, colors, { format: 'rgb444' });
}

// build global palette from sample of frames (evenly spaced 6)
let globalPalette = null;
if (mode.startsWith('global')) {
  const samples = 6;
  const samplePixels = [];
  for (let s = 0; s < samples; s++) {
    const idx = Math.floor((s * (total - 1)) / Math.max(1, samples - 1));
    const off = idx * frameBytes;
    const rgba = src.subarray(off, off + frameBytes);
    // subsample every 4th pixel to keep it cheap
    for (let i = 0; i < rgba.length; i += 16) samplePixels.push(rgba[i], rgba[i + 1], rgba[i + 2], 255);
  }
  const arr = new Uint8Array(samplePixels.length);
  arr.set(samplePixels);
  globalPalette = paletteFor(arr, 256);
}

const gif = GIFEncoder();
let frames = 0;
for (let f = 0; f < Math.min(total, targetFrames); f++) {
  const off = f * frameBytes;
  const rgba = src.subarray(off, off + frameBytes);
  let palette, indices;
  if (mode === 'per-frame-dither') {
    palette = paletteFor(rgba, 256);
    indices = ditherToIndices(rgba, palette, W, H);
  } else if (mode === 'per-frame-nodither') {
    palette = paletteFor(rgba, 256);
    indices = applyPalette(rgba, palette, 'rgb444');
  } else if (mode === 'global-dither') {
    palette = globalPalette;
    indices = ditherToIndices(rgba, palette, W, H);
  } else if (mode === 'global-nodither') {
    palette = globalPalette;
    indices = applyPalette(rgba, palette, 'rgb444');
  } else if (mode === 'global128-dither') {
    palette = globalPalette;
    indices = ditherToIndices(rgba, palette, W, H);
  }
  gif.writeFrame(indices, W, H, {
    palette: mode.startsWith('global') && f > 0 ? null : palette,
    delay: Math.round(1000 / fps),
    repeat: f === 0 ? 0 : undefined,
    dispose: 1,
  });
  frames++;
}
gif.finish();
const bytes = gif.bytes();
const out = process.env.OUT || 'diag/out.gif';
fs.writeFileSync(out, bytes);
console.log(JSON.stringify({ out, W, H, fps, frames, mode, bytes: bytes.length, MB: +(bytes.length / 1048576).toFixed(2), bpp: +(bytes.length / (W * H * frames)).toFixed(3) }));
