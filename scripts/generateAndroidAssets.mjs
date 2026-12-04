import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');
const resDir = path.join(rootDir, 'android', 'app', 'src', 'main', 'res');
const svgMarkup = fs.readFileSync(path.join(rootDir, 'public', 'logo.svg'), 'utf8');

const mipmapSpecs = [
  { folder: 'mipmap-mdpi', icon: 48, fg: 108 },
  { folder: 'mipmap-hdpi', icon: 72, fg: 162 },
  { folder: 'mipmap-xhdpi', icon: 96, fg: 216 },
  { folder: 'mipmap-xxhdpi', icon: 144, fg: 324 },
  { folder: 'mipmap-xxxhdpi', icon: 192, fg: 432 },
];

const splashSpecs = [
  { folder: 'drawable', width: 480, height: 800 },
  { folder: 'drawable-port-mdpi', width: 320, height: 480 },
  { folder: 'drawable-port-hdpi', width: 480, height: 800 },
  { folder: 'drawable-port-xhdpi', width: 720, height: 1280 },
  { folder: 'drawable-port-xxhdpi', width: 960, height: 1600 },
  { folder: 'drawable-port-xxxhdpi', width: 1280, height: 1920 },
  { folder: 'drawable-land-mdpi', width: 480, height: 320 },
  { folder: 'drawable-land-hdpi', width: 800, height: 480 },
  { folder: 'drawable-land-xhdpi', width: 1280, height: 720 },
  { folder: 'drawable-land-xxhdpi', width: 1600, height: 960 },
  { folder: 'drawable-land-xxxhdpi', width: 1920, height: 1280 },
];

const browser = await chromium.launch({ headless: true });
try {
  // 1. Launcher icons & adaptive foregrounds
  for (const spec of mipmapSpecs) {
    const dir = path.join(resDir, spec.folder);
    fs.mkdirSync(dir, { recursive: true });

    // Square / full-bleed ic_launcher.png
    const pageIcon = await browser.newPage({ viewport: { width: spec.icon, height: spec.icon }, deviceScaleFactor: 1 });
    await pageIcon.setContent(`<!doctype html><html><body style="margin:0;padding:0;overflow:hidden;background:#09090B;width:${spec.icon}px;height:${spec.icon}px;">${svgMarkup.replace('width="512" height="512"', `width="${spec.icon}" height="${spec.icon}"`)}</body></html>`);
    await pageIcon.screenshot({ path: path.join(dir, 'ic_launcher.png'), type: 'png' });

    // Round ic_launcher_round.png
    await pageIcon.setContent(`<!doctype html><html><body style="margin:0;padding:0;overflow:hidden;background:transparent;width:${spec.icon}px;height:${spec.icon}px;"><div style="width:100%;height:100%;border-radius:50%;overflow:hidden;">${svgMarkup.replace('width="512" height="512"', `width="${spec.icon}" height="${spec.icon}"`)}</div></body></html>`);
    await pageIcon.screenshot({ path: path.join(dir, 'ic_launcher_round.png'), type: 'png', omitBackground: true });
    await pageIcon.close();

    // Adaptive foreground ic_launcher_foreground.png (66% safe zone centered on transparent canvas)
    const inner = Math.round(spec.fg * 0.62);
    const pageFg = await browser.newPage({ viewport: { width: spec.fg, height: spec.fg }, deviceScaleFactor: 1 });
    await pageFg.setContent(`<!doctype html><html><body style="margin:0;padding:0;width:${spec.fg}px;height:${spec.fg}px;background:transparent;display:flex;align-items:center;justify-content:center;">
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 44 44" width="${inner}" height="${inner}">
        <rect x="6" y="17" width="4" height="10" rx="2" fill="rgba(255,255,255,0.45)" />
        <rect x="13" y="11" width="4" height="22" rx="2" fill="rgba(255,255,255,0.82)" />
        <rect x="20" y="6" width="4" height="32" rx="2" fill="#FFFFFF" />
        <rect x="27" y="12" width="4" height="20" rx="2" fill="#1DB954" />
        <rect x="34" y="18" width="4" height="8" rx="2" fill="rgba(29,185,84,0.72)" />
      </svg>
    </body></html>`);
    await pageFg.screenshot({ path: path.join(dir, 'ic_launcher_foreground.png'), type: 'png', omitBackground: true });
    await pageFg.close();
  }

  // 2. Minimal pure-black native Android splash screens
  for (const s of splashSpecs) {
    const dir = path.join(resDir, s.folder);
    fs.mkdirSync(dir, { recursive: true });
    const badge = Math.round(Math.min(s.width, s.height) * 0.2);
    const svgSize = Math.round(badge * 0.56);
    const page = await browser.newPage({ viewport: { width: s.width, height: s.height }, deviceScaleFactor: 1 });
    await page.setContent(`<!doctype html><html><body style="margin:0;padding:0;width:${s.width}px;height:${s.height}px;background:#000000;display:flex;align-items:center;justify-content:center;">
      <div style="width:${badge}px;height:${badge}px;border-radius:${Math.round(badge * 0.27)}px;background:#111114;border:1px solid rgba(255,255,255,0.14);display:flex;align-items:center;justify-content:center;">
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 44 44" width="${svgSize}" height="${svgSize}">
          <rect x="6" y="17" width="4" height="10" rx="2" fill="rgba(255,255,255,0.45)" />
          <rect x="13" y="11" width="4" height="22" rx="2" fill="rgba(255,255,255,0.82)" />
          <rect x="20" y="6" width="4" height="32" rx="2" fill="#FFFFFF" />
          <rect x="27" y="12" width="4" height="20" rx="2" fill="#1DB954" />
          <rect x="34" y="18" width="4" height="8" rx="2" fill="rgba(29,185,84,0.72)" />
        </svg>
      </div>
    </body></html>`);
    await page.screenshot({ path: path.join(dir, 'splash.png'), type: 'png' });
    await page.close();
  }
  console.log('[Android Assets] Updated all mipmap launcher icons and native splash screens.');
} finally {
  await browser.close();
}
