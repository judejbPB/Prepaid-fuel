// After `cap sync android`, give each app flavor its own Capacitor config so the Station app opens the
// station terminal and the Wallet app opens the employee wallet. APP_URL overrides the server.
// Each app adds "ALFA-Wallet/<build>" or "ALFA-Station/<build>" to its user agent (VERSION_CODE, the same
// number as the Android versionCode), so the server can ask an outdated build to update.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';

const base = (process.env.APP_URL ?? 'https://bousol-prepaid-fuel.vercel.app').replace(/\/$/, '');
const build = /^\d+$/.test(process.env.VERSION_CODE ?? '') ? process.env.VERSION_CODE : '1';
const main = 'android/app/src/main/assets/capacitor.config.json';
const config = JSON.parse(readFileSync(main, 'utf8'));
for (const [flavor, path, marker] of [['station', '/station', 'ALFA-Station'], ['wallet', '/employee', 'ALFA-Wallet']]) {
  const dir = `android/app/src/${flavor}/assets`;
  mkdirSync(dir, { recursive: true });
  writeFileSync(`${dir}/capacitor.config.json`, JSON.stringify({ ...config, appendUserAgent: `${marker}/${build}`, server: { ...config.server, url: base + path } }, null, 2));
  console.log(`${flavor}: ${base + path} (${marker}/${build})`);
}
rmSync(main);
