// Real WebGL2 (headless Chromium / SwiftShader) vs CPU reference. Run: node scripts/gl_parity.mjs
import { build } from 'esbuild';
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright');
import { writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const dir = mkdtempSync(join(tmpdir(), 'glp-'));
await build({ stdin: { contents: "export * from '/home/user/Color-Season-App/src/engine/lighting/gl.ts'; export * from '/home/user/Color-Season-App/src/engine/lighting/spectral.ts';", resolveDir: '/home/user/Color-Season-App', loader: 'ts' }, bundle: true, format: 'iife', globalName: 'L', outfile: join(dir, 'b.js') });
const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--no-sandbox'] });
const page = await browser.newPage();
await page.addScriptTag({ path: join(dir, 'b.js') });
const res = await page.evaluate(() => {
  const N = 16, img = new ImageData(N * N, 1); // 256 colours incl. edges
  for (let i = 0; i < N * N; i++) { img.data[i * 4] = (i % 16) * 17; img.data[i * 4 + 1] = Math.floor(i / 16) * 17; img.data[i * 4 + 2] = (i * 37) % 256; img.data[i * 4 + 3] = 255; }
  const cv = document.createElement('canvas'), gl = new L.LightingGL(cv); gl.setImage(img, N * N, 1);
  const out = {};
  for (const [id, D] of [['D65', 0.75], ['A', 0.75], ['A', 0.5], ['LED-B3', 0.75], ['D50', 1]]) {
    gl.render({ id, D }, { id, D }, 1.01); const px = gl.readPixels(), cpu = L.relightImage(img, L.lightSetup(id, D)); let m = 0;
    for (let i = 0; i < px.length; i += 4) for (let c = 0; c < 3; c++) m = Math.max(m, Math.abs(px[i + c] - cpu[i + c]));
    let moved = 0; for (let i = 0; i < px.length; i += 4) moved = Math.max(moved, Math.abs(px[i] - img.data[i]), Math.abs(px[i + 2] - img.data[i + 2]));
    out[`${id}@${D}`] = m; out[`${id}@${D} moved`] = moved;
  }
  return out;
});
console.log(JSON.stringify(res)); await browser.close();
if (!(res['A@0.75 moved'] > 20) || res['D65@0.75 moved'] !== 0) { console.error('GL output did not change as expected'); process.exit(1); }
const worst = Math.max(...Object.entries(res).filter(([k]) => !k.endsWith('moved')).map(([, v]) => v)); if (res['D65@0.75'] !== 0 || worst > 2) { console.error('PARITY FAIL (8-bit levels)'); process.exit(1); } console.log('parity ok, worst 8-bit diff', worst);
