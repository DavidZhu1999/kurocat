import sharp from 'sharp';
const [gen, out] = process.argv.slice(2);
const raw = async p => { const {data, info} = await sharp(p).ensureAlpha().raw().toBuffer({resolveWithObject: true}); return {d: data, w: info.width, h: info.height}; };

// 1) face-only composite onto idle (feathered ellipse) -> zero jitter between expressions
const base = await raw(`${gen}/idle.png`);
const W = base.w, H = base.h;
const FC = {x: 0.5 * W, y: 0.389 * H, rx: 0.215 * W, ry: 0.088 * H, feather: 0.03 * W};
function faceMerge(variant) {
  const o = Buffer.from(base.d);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const dx = (x - FC.x) / FC.rx, dy = (y - FC.y) / FC.ry;
    const r = Math.hypot(dx, dy);
    const edge = (1 - r) * Math.min(FC.rx, FC.ry) / FC.feather; // >1 inside
    const m = Math.max(0, Math.min(1, edge));
    if (m <= 0) continue;
    const i = (y * W + x) * 4;
    for (let c = 0; c < 3; c++) o[i + c] = Math.round(base.d[i + c] * (1 - m) + variant.d[i + c] * m);
  }
  return {d: o, w: W, h: H};
}

// 2) white background removal: border flood fill + white-unmix on the fringe
function removeBg(img) {
  const {d, w, h} = img;
  const isBg = i => { const r = d[i], g = d[i + 1], b = d[i + 2]; return Math.min(r, g, b) > 236 && Math.max(r, g, b) - Math.min(r, g, b) < 12; };
  const bg = new Uint8Array(w * h);
  const st = [];
  for (let x = 0; x < w; x++) { st.push(x, (h - 1) * w + x); }
  for (let y = 0; y < h; y++) { st.push(y * w, y * w + w - 1); }
  while (st.length) {
    const p = st.pop();
    if (bg[p] || !isBg(p * 4)) continue;
    bg[p] = 1;
    const x = p % w, y = (p / w) | 0;
    if (x > 0) st.push(p - 1); if (x < w - 1) st.push(p + 1);
    if (y > 0) st.push(p - w); if (y < h - 1) st.push(p + w);
  }
  // enclosed paper-white gaps (between hair strands) are background too: mean min-channel >= 249.5
  const seen = new Uint8Array(w * h);
  for (let s0 = 0; s0 < w * h; s0++) {
    if (bg[s0] || seen[s0] || !isBg(s0 * 4)) continue;
    const comp = [s0]; seen[s0] = 1; let sum = 0;
    for (let k = 0; k < comp.length; k++) {
      const p = comp[k], x = p % w, y = (p / w) | 0, i = p * 4;
      sum += Math.min(d[i], d[i + 1], d[i + 2]);
      for (const q of [x > 0 ? p - 1 : -1, x < w - 1 ? p + 1 : -1, y > 0 ? p - w : -1, y < h - 1 ? p + w : -1])
        if (q >= 0 && !seen[q] && !bg[q] && isBg(q * 4)) { seen[q] = 1; comp.push(q); }
    }
    if (comp.length > 60 && sum / comp.length >= 249.5) for (const p of comp) bg[p] = 1;
  }
  // distance (chebyshev, up to 3) to background for fringe unmixing
  const o = Buffer.from(d);
  const R = 3;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const p = y * w + x, i = p * 4;
    if (bg[p]) { o[i + 3] = 0; continue; }
    let near = false;
    for (let yy = Math.max(0, y - R); yy <= Math.min(h - 1, y + R) && !near; yy++)
      for (let xx = Math.max(0, x - R); xx <= Math.min(w - 1, x + R); xx++) if (bg[yy * w + xx]) { near = true; break; }
    if (!near) continue;
    const r = d[i], g = d[i + 1], b = d[i + 2];
    const a = Math.max(255 - r, 255 - g, 255 - b) / 255;
    const aa = Math.min(1, a * 1.6);
    if (aa < 0.02) { o[i + 3] = 0; continue; }
    for (let c = 0; c < 3; c++) o[i + c] = Math.max(0, Math.min(255, Math.round((d[i + c] - 255 * (1 - aa)) / aa)));
    o[i + 3] = Math.round(aa * 255);
  }
  return {d: o, w, h};
}

const toSharp = img => sharp(img.d, {raw: {width: img.w, height: img.h, channels: 4}});
// 3) fit into 896x1112 (4x of 224x278): ears top -> y=33, centered
const OW = 896, OH = 1112;
const cutIdle = removeBg(base);
let bx0 = W, bx1 = 0, by0 = H;
for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (cutIdle.d[(y * W + x) * 4 + 3] > 40) { bx0 = Math.min(bx0, x); bx1 = Math.max(bx1, x); by0 = Math.min(by0, y); }
const SC = Math.min(1.044, (OW - 24) / (bx1 - bx0 + 1));
console.log("bbox", bx0, bx1, by0, "scale", SC.toFixed(4));
const sw = Math.round(W * SC), sh = Math.round(H * SC);
const offX = Math.round(OW / 2 - ((bx0 + bx1) / 2) * SC), offY = Math.round(30 - by0 * SC);
const map = (x, y) => [((x * SC + offX) / OW).toFixed(3), ((y * SC + offY) / OH).toFixed(3)];
console.log("map", JSON.stringify({eyeL: map(365, 555), eyeR: map(660, 555), cheekL: map(300, 625), cheekR: map(724, 625), mouth: map(512, 600), shoulderL: map(415, 790), shoulderR: map(610, 790), sash: map(512, 905)}));
for (const name of ['idle', 'blink', 'shy', 'happy']) {
  const merged = name === 'idle' ? base : faceMerge(await raw(`${gen}/${name}.png`));
  const cut = name === "idle" ? cutIdle : removeBg(merged);
  const scaled = await toSharp(cut).resize(sw, sh).png().toBuffer();
  // extract the window [ -offX, -offY ] of size OW x OH from the scaled image
  const ex = await sharp(scaled).extract({left: -offX, top: -offY, width: OW, height: Math.min(OH, sh + offY)}).toBuffer();
  await sharp({create: {width: OW, height: OH, channels: 4, background: {r: 0, g: 0, b: 0, alpha: 0}}})
    .composite([{input: ex, left: 0, top: 0}]).png({compressionLevel: 9}).toFile(`${out}/changge_${name}.png`);
  await sharp(`${out}/changge_${name}.png`).webp({quality: 92, alphaQuality: 100}).toFile(`${out}/changge_${name}.webp`);
}
// balloon
const bal = removeBg(await raw(`${gen}/balloon.png`));
const trimmed = await toSharp(bal).png().toBuffer().then(b => sharp(b).trim({threshold: 1}).toBuffer({resolveWithObject: true}));
await sharp(trimmed.data).resize({width: 256}).png({compressionLevel: 9}).toFile(`${out}/changge_balloon.png`);
const meta = await sharp(`${out}/changge_balloon.png`).metadata();
console.log('balloon', meta.width, meta.height, 'trim offset', trimmed.info);
