import fs from 'node:fs';
import { GifReader } from 'omggif';

const gifFile = process.argv[2];
const rawFile = process.argv[3];
const r = new GifReader(fs.readFileSync(gifFile));
const W = r.width, H = r.height;
const px = new Uint8Array(W * H * 4);
const raw = fs.readFileSync(rawFile);
const fb = W * H * 4;
const n = Math.min(r.numFrames(), Math.floor(raw.length / fb));

let worst = { frame: -1, mae: 0 };
let sumMae = 0;
let prevClip = null;
let flatFrames = 0;
for (let f = 0; f < n; f++) {
  r.decodeAndBlitFrameRGBA(f, px);
  // clamp to a valid raw frame
  const off = Math.min(f, Math.floor(raw.length / fb) - 1) * fb;
  let d = 0;
  let minL = 255, maxL = 0;
  for (let i = 0; i < px.length; i += 4) {
    const l = 0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2];
    if (l < minL) minL = l;
    if (l > maxL) maxL = l;
    d += Math.abs(px[i] - raw[off + i]) + Math.abs(px[i + 1] - raw[off + i + 1]) + Math.abs(px[i + 2] - raw[off + i + 2]);
  }
  const mae = d / (px.length / 4 * 3);
  sumMae += mae;
  if (mae > worst.mae) worst = { frame: f, mae: +mae.toFixed(2) };
  if (maxL - minL < 4) flatFrames++;
  prevClip = px;
}
console.log(JSON.stringify({ gif: gifFile, W, H, frames: r.numFrames(), avgMaeVsSource: +(sumMae / n).toFixed(2), worst, flatFrames }));
