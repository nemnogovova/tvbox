// Builds the Android APK of the remote (Capacitor).
// Usage: npm run apk            (from the repo root)
// Needs: Android SDK + JDK 17 (Android Studio ships both).
import { execFileSync, execSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const rc = path.join(root, 'apps', 'remote-client');
const android = path.join(rc, 'android');
const native = path.join(rc, 'native-android');
const isWin = process.platform === 'win32';

const run = (cmd, cwd = root, env = process.env) => {
  console.log(`\n> ${cmd}`);
  execSync(cmd, { cwd, stdio: 'inherit', env });
};

// ---------------------------------------------------------------- toolchain
const env = { ...process.env };
// Gradle 8.2.1 (Capacitor 6) runs only on Java 17–20: a newer JAVA_HOME (21, 25…) fails with
// "Unsupported class file major version". Pick a suitable JDK among the installed ones.
const GRADLE_JAVA = { min: 17, max: 20 };
/** Major Java version of a JDK folder, from its `release` file ("17.0.1" → 17, "1.8.0" → 8). */
export function jdkMajor(home) {
  try {
    const m = /JAVA_VERSION="([\d.]+)/.exec(fs.readFileSync(path.join(home, 'release'), 'utf-8'));
    if (!m) return null;
    const p = m[1].split('.').map(Number);
    return p[0] === 1 ? p[1] : p[0];
  } catch {
    return null;
  }
}
function jdkCandidates() {
  const list = [];
  if (process.env.JAVA_HOME) list.push(process.env.JAVA_HOME);
  const roots = isWin
    ? [
        'C:\\Program Files\\Android\\Android Studio\\jbr',
        path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Android Studio', 'jbr'),
        'C:\\Program Files\\Eclipse Adoptium',
        'C:\\Program Files\\Microsoft',
        'C:\\Program Files\\Java',
        'C:\\Program Files\\Zulu',
        'C:\\Program Files\\Amazon Corretto',
        path.join(os.homedir(), '.jdks'),
      ]
    : ['/opt/android-studio/jbr', '/Applications/Android Studio.app/Contents/jbr/Contents/Home', '/usr/lib/jvm', path.join(os.homedir(), '.jdks')];
  for (const r of roots) {
    if (!fs.existsSync(r)) continue;
    if (fs.existsSync(path.join(r, 'release'))) list.push(r);
    else for (const d of fs.readdirSync(r)) list.push(path.join(r, d));
  }
  return list;
}
const okJdk = (h) => {
  const v = jdkMajor(h);
  return v !== null && v >= GRADLE_JAVA.min && v <= GRADLE_JAVA.max;
};
const jdk = jdkCandidates().find(okJdk);
if (jdk) {
  if (jdk !== process.env.JAVA_HOME) console.log(`Java для Gradle: ${jdk} (${process.env.JAVA_HOME ? `JAVA_HOME=${process.env.JAVA_HOME} — Java ${jdkMajor(process.env.JAVA_HOME)}` : 'JAVA_HOME не задан, в PATH другая Java'}; Gradle нужна Java ${GRADLE_JAVA.min}–${GRADLE_JAVA.max})`);
  env.JAVA_HOME = jdk;
  // Windows spells it "Path": keep the one key the system uses, or the child gets two
  const pathKey = Object.keys(env).find((k) => k.toUpperCase() === 'PATH') || 'PATH';
  env[pathKey] = `${path.join(jdk, 'bin')}${path.delimiter}${env[pathKey] || ''}`;
} else {
  console.error(`\nНе найдена Java ${GRADLE_JAVA.min}–${GRADLE_JAVA.max} для сборки APK (сейчас JAVA_HOME=${process.env.JAVA_HOME || 'не задан'}, Java ${process.env.JAVA_HOME ? jdkMajor(process.env.JAVA_HOME) : '?'}).`);
  console.error('Установите JDK 17 (например, Eclipse Temurin 17) — скрипт найдёт её сам.');
  process.exit(1);
}
// `node scripts/build-apk.mjs --check-java` — only show which Java will be used
if (process.argv.includes('--check-java')) {
  console.log(`Java ${jdkMajor(jdk)}: ${jdk}`);
  process.exit(0);
}
const sdk =
  env.ANDROID_HOME ||
  env.ANDROID_SDK_ROOT ||
  (isWin ? path.join(env.LOCALAPPDATA || '', 'Android', 'Sdk') : path.join(os.homedir(), 'Android', 'Sdk'));

// ---------------------------------------------------------------- web build
run('npm run build:shared');
run('npm run build -w @tvbox/remote-client');

if (!fs.existsSync(path.join(android, 'app'))) run('npx cap add android', rc);
run('npx cap sync android', rc);

// ---------------------------------------------------------------- native sources
const javaDir = path.join(android, 'app', 'src', 'main', 'java', 'com', 'nemnogovova', 'tvbox');
fs.mkdirSync(javaDir, { recursive: true });
for (const f of ['MainActivity.java', 'TvboxNativePlugin.java', 'RemoteService.java']) fs.copyFileSync(path.join(native, f), path.join(javaDir, f));
fs.copyFileSync(path.join(native, 'AndroidManifest.xml'), path.join(android, 'app', 'src', 'main', 'AndroidManifest.xml'));
fs.copyFileSync(path.join(native, 'strings.xml'), path.join(android, 'app', 'src', 'main', 'res', 'values', 'strings.xml'));
// Direct Share target ("На телевизор" in the share sheet)
fs.mkdirSync(path.join(android, 'app', 'src', 'main', 'res', 'xml'), { recursive: true });
fs.copyFileSync(path.join(native, 'shortcuts.xml'), path.join(android, 'app', 'src', 'main', 'res', 'xml', 'shortcuts.xml'));

// App icon. Android 8+: an adaptive icon — a full-bleed dark tile and the cube on top, so the launcher
// masks it to its own shape (circle, squircle) instead of shrinking a square picture inside a white plate.
// Older Android: the rounded tile as a plain picture. Drawn by scripts/icon/make-icons.mjs.
const res = path.join(android, 'app', 'src', 'main', 'res');
const iconDir = path.join(native, 'icon');
for (const d of fs.readdirSync(res)) {
  if (!d.startsWith('mipmap-')) continue;
  if (d.includes('anydpi')) {
    await fs.promises.rm(path.join(res, d), { recursive: true, force: true });
    continue;
  }
  for (const f of ['ic_launcher.png', 'ic_launcher_round.png']) fs.copyFileSync(path.join(iconDir, 'ic_launcher_legacy.png'), path.join(res, d, f));
  await fs.promises.rm(path.join(res, d, 'ic_launcher_foreground.png'), { force: true });
}
// 432 px = 108 dp at xxxhdpi; Android scales it for the other densities
fs.copyFileSync(path.join(iconDir, 'ic_launcher_foreground.png'), path.join(res, 'mipmap-xxxhdpi', 'tvbox_icon_fg.png'));
fs.copyFileSync(path.join(iconDir, 'ic_launcher_background.png'), path.join(res, 'mipmap-xxxhdpi', 'tvbox_icon_bg.png'));
fs.mkdirSync(path.join(res, 'mipmap-anydpi-v26'), { recursive: true });
const adaptive = `<?xml version="1.0" encoding="utf-8"?>
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
    <background android:drawable="@mipmap/tvbox_icon_bg" />
    <foreground android:drawable="@mipmap/tvbox_icon_fg" />
    <monochrome android:drawable="@mipmap/tvbox_icon_fg" />
</adaptive-icon>
`;
for (const f of ['ic_launcher.xml', 'ic_launcher_round.xml']) fs.writeFileSync(path.join(res, 'mipmap-anydpi-v26', f), adaptive);

// ---------------------------------------------------------------- gradle patches: version + androidx.media
const version = JSON.parse(fs.readFileSync(path.join(rc, 'package.json'), 'utf-8')).version;
const [maj, min, pat] = version.split('.').map((x) => parseInt(x, 10) || 0);
const versionCode = maj * 10000 + min * 100 + pat;
const appGradle = path.join(android, 'app', 'build.gradle');
let gradle = fs.readFileSync(appGradle, 'utf-8');
gradle = gradle.replace(/versionCode\s+\d+/, `versionCode ${versionCode}`).replace(/versionName\s+"[^"]*"/, `versionName "${version}"`);
if (!gradle.includes('androidx.media:media')) {
  gradle = gradle.replace(/dependencies\s*\{/, `dependencies {\n    implementation "androidx.media:media:1.7.0"`);
}
// Release signing with our own key (kept next to the repo, NOT in git). A release (non-debuggable)
// build installs on old / vendor-skinned phones whose installers hang on debug builds.
const keyFile = path.join(root, '.android-release.jks');
const keyInfoFile = path.join(root, '.android-release.json');
if (!fs.existsSync(keyFile) || !fs.existsSync(keyInfoFile)) {
  const pass = crypto.randomBytes(12).toString('hex');
  const keytool = env.JAVA_HOME ? path.join(env.JAVA_HOME, 'bin', isWin ? 'keytool.exe' : 'keytool') : 'keytool';
  await fs.promises.rm(keyFile, { force: true });
  execFileSync(keytool, ['-genkeypair', '-noprompt', '-keystore', keyFile, '-storetype', 'JKS', '-alias', 'tvbox', '-keyalg', 'RSA', '-keysize', '2048', '-validity', '10000',
    '-storepass', pass, '-keypass', pass, '-dname', 'CN=TVBox, O=TVBox, C=RS'], { stdio: 'inherit', env });
  fs.writeFileSync(keyInfoFile, JSON.stringify({ alias: 'tvbox', password: pass }, null, 2));
  console.log(`\nСоздан ключ подписи APK: ${keyFile} — сохраните его, без него не выпустить обновление поверх установленного приложения.`);
}
const keyInfo = JSON.parse(fs.readFileSync(keyInfoFile, 'utf-8'));
// relative to app/ (app → android → remote-client → apps → repo): an absolute path may hold non-ASCII letters
const keyPath = path.relative(path.join(android, 'app'), keyFile).replace(/\\/g, '/');
gradle = gradle.replace(/\n\s*signingConfigs\s*\{[\s\S]*?\n    \}\n/, '\n');
gradle = gradle.replace(/(\n    buildTypes\s*\{)/, `
    signingConfigs {
        tvbox {
            storeFile file('${keyPath}')
            storePassword '${keyInfo.password}'
            keyAlias '${keyInfo.alias}'
            keyPassword '${keyInfo.password}'
            v1SigningEnabled true
            v2SigningEnabled true
        }
    }$1`);
if (!/release\s*\{[^}]*signingConfig/.test(gradle)) gradle = gradle.replace(/(release\s*\{)/, `$1\n            signingConfig signingConfigs.tvbox`);
fs.writeFileSync(appGradle, gradle);
console.log(`\nAndroid app version ${version} (${versionCode})`);

const localProps = path.join(android, 'local.properties');
if (!fs.existsSync(localProps) && fs.existsSync(sdk)) {
  fs.writeFileSync(localProps, `sdk.dir=${sdk.replace(/\\/g, '\\\\').replace(/:/g, '\\:')}\n`);
}

// ---------------------------------------------------------------- gradle
// The Android build tools break on non-ASCII paths (C:\\всё\\…). On Windows the repo is then reached
// through a temporary drive letter (subst), which is a plain ASCII path to the same files.
let gradleDir = android;
let substDrive = null;
if (isWin && /[^\x20-\x7e]/.test(root)) {
  for (const letter of 'TUVWXYZRSQPON') {
    if (fs.existsSync(`${letter}:\\`)) continue;
    try {
      execFileSync('subst', [`${letter}:`, root], { stdio: 'ignore' });
      substDrive = `${letter}:`;
      gradleDir = path.join(`${letter}:\\`, path.relative(root, android));
      console.log(`Путь проекта содержит не латинские буквы — Android собирается через временный диск ${substDrive}`);
      break;
    } catch {
      // letter taken by something subst can not see: try the next one
    }
  }
}
const dropSubst = () => {
  if (!substDrive) return;
  try {
    execFileSync('subst', [substDrive, '/d'], { stdio: 'ignore' });
  } catch {
    // already gone
  }
  substDrive = null;
};
process.on('exit', dropSubst);
const gradleArgs = substDrive || !isWin || !/[^\x20-\x7e]/.test(root) ? '' : ' -Pandroid.overridePathCheck=true';
const gradlew = isWin ? 'gradlew.bat' : './gradlew';
/** Stops the Gradle daemons (they keep build files locked) and clears the app's build folder. */
async function resetGradle() {
  try {
    execSync(`${gradlew} --stop`, { cwd: gradleDir, stdio: 'ignore', env });
  } catch {
    // no daemon running
  }
  // the previous failed builds (other paths, other Java) may have left locked leftovers
  await fs.promises.rm(path.join(android, 'app', 'build'), { recursive: true, force: true, maxRetries: 8, retryDelay: 700 });
}
try {
  // Daemons of earlier attempts hold files in app/build: AccessDeniedException in dexBuilderRelease
  await resetGradle();
  try {
    run(`${gradlew} assembleRelease${gradleArgs}`, gradleDir, env);
  } catch (e) {
    // Windows: antivirus / indexer may still hold a file for a moment. One clean retry.
    console.log('\nGradle не справился — останавливаю его процессы, чищу папку сборки и пробую ещё раз…');
    await resetGradle();
    run(`${gradlew} assembleRelease${gradleArgs}`, gradleDir, env);
  }
} finally {
  // the daemon would keep the temporary drive busy
  try {
    execSync(`${gradlew} --stop`, { cwd: gradleDir, stdio: 'ignore', env });
  } catch {
    // ignore
  }
  dropSubst();
}

const apk = path.join(android, 'app', 'build', 'outputs', 'apk', 'release', 'app-release.apk');
const outDir = path.join(root, 'release');
fs.mkdirSync(outDir, { recursive: true });
const out = path.join(outDir, `TVBox-Remote-${version}.apk`);
for (const f of fs.readdirSync(outDir)) if (/^TVBox-Remote.*\.apk$/.test(f)) await fs.promises.rm(path.join(outDir, f), { force: true });
fs.copyFileSync(apk, out);
console.log(`\nAPK ready: ${out}`);
