import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');
const publicDir = path.join(rootDir, 'public');
const iconsDir = path.join(publicDir, 'icons');

fs.mkdirSync(iconsDir, { recursive: true });

const svgMarkup = fs.readFileSync(path.join(publicDir, 'logo.svg'), 'utf8');
const sizes = [180, 192, 512, 1024];

const browser = await chromium.launch({ headless: true });
try {
  for (const size of sizes) {
    const page = await browser.newPage({
      viewport: { width: size, height: size },
      deviceScaleFactor: 1,
    });
    await page.setContent(`<!doctype html><html><body style="margin:0;padding:0;overflow:hidden;background:#050507;width:${size}px;height:${size}px;">${svgMarkup.replace('width="512" height="512"', `width="${size}" height="${size}"`)}</body></html>`);
    const outPath = path.join(iconsDir, `icon-${size}.png`);
    await page.screenshot({ path: outPath, type: 'png' });
    await page.close();
    console.log(`[iOS Assets] Generated ${path.relative(rootDir, outPath)} (${size}x${size})`);
  }
} finally {
  await browser.close();
}

// Generate Native iOS Web Clip Configuration Profile (.mobileconfig)
const icon180Base64 = fs
  .readFileSync(path.join(iconsDir, 'icon-180.png'))
  .toString('base64')
  .replace(/(.{76})/g, '$1\n\t\t\t\t');

const mobileConfigXml = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>PayloadContent</key>
	<array>
		<dict>
			<key>FullScreen</key>
			<true/>
			<key>Icon</key>
			<data>
				${icon180Base64}
			</data>
			<key>IgnoreManifestScope</key>
			<false/>
			<key>IsRemovable</key>
			<true/>
			<key>Label</key>
			<string>AURA.WAV</string>
			<key>PayloadDescription</key>
			<string>تثبيت تطبيق AURA.WAV لنظام iOS</string>
			<key>PayloadDisplayName</key>
			<string>AURA.WAV</string>
			<key>PayloadIdentifier</key>
			<string>com.aurawav.player.webclip</string>
			<key>PayloadType</key>
			<string>com.apple.webClip.managed</string>
			<key>PayloadUUID</key>
			<string>7F42B6E9-8A12-4F55-B1C0-2A9E8D7F1001</string>
			<key>PayloadVersion</key>
			<integer>1</integer>
			<key>Precomposed</key>
			<true/>
			<key>URL</key>
			<string>https://abod6911.github.io/aura-wav/</string>
		</dict>
	</array>
	<key>PayloadDescription</key>
	<string>تثبيت تطبيق AURA.WAV بوضع الشاشة الكاملة على iPhone</string>
	<key>PayloadDisplayName</key>
	<string>AURA.WAV for iOS</string>
	<key>PayloadIdentifier</key>
	<string>com.aurawav.player.profile</string>
	<key>PayloadOrganization</key>
	<string>AURA.WAV</string>
	<key>PayloadRemovalDisallowed</key>
	<false/>
	<key>PayloadType</key>
	<string>Configuration</string>
	<key>PayloadUUID</key>
	<string>7F42B6E9-8A12-4F55-B1C0-2A9E8D7F1000</string>
	<key>PayloadVersion</key>
	<integer>1</integer>
</dict>
</plist>
`;

const mobileConfigPath = path.join(publicDir, 'AURA-WAV-iOS.mobileconfig');
fs.writeFileSync(mobileConfigPath, mobileConfigXml, 'utf8');
console.log(`[iOS Assets] Generated ${path.relative(rootDir, mobileConfigPath)}`);
