import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const requiredPackage = 'chat.meguneri.takt';

function decodeBase64(value, label, maximumBytes) {
  if (typeof value !== 'string' || !value || value.length > maximumBytes * 2) {
    throw new Error(`${label} отсутствует или имеет недопустимый размер.`);
  }
  const bytes = Buffer.from(value, 'base64');
  if (!bytes.length || bytes.length > maximumBytes || bytes.toString('base64').replace(/=+$/, '') !== value.replace(/=+$/, '')) {
    throw new Error(`${label} не является корректным base64.`);
  }
  return bytes;
}

export function validateAndroidSigning(raw) {
  let value;
  try { value = JSON.parse(raw); } catch { throw new Error('Некорректный Android signing bundle.'); }
  if (value?.schema !== 1 || typeof value.alias !== 'string' || !value.alias || value.alias.length > 128 ||
      typeof value.password !== 'string' || !value.password || value.password.length > 1024 ||
      typeof value.certificateSha256 !== 'string' || !/^[0-9a-f]{64}$/i.test(value.certificateSha256)) {
    throw new Error('Android signing bundle не прошёл проверку метаданных.');
  }
  const keyStore = decodeBase64(value.keyStoreBase64, 'Android keystore', 2 * 1024 * 1024);
  const firebase = decodeBase64(value.firebaseConfigBase64, 'Firebase config', 1024 * 1024);
  let firebaseJson;
  try { firebaseJson = JSON.parse(firebase.toString('utf8')); } catch { throw new Error('Firebase config не является JSON.'); }
  const packageNames = (firebaseJson.client || []).map(item => item?.client_info?.android_client_info?.package_name);
  if (!packageNames.includes(requiredPackage)) throw new Error('Firebase config относится к другому Android-приложению.');
  return { ...value, certificateSha256: value.certificateSha256.toUpperCase(), keyStore, firebase };
}

function protectedDirectory(directory) {
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const stat = fs.lstatSync(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink() || (process.getuid && stat.uid !== process.getuid())) {
    throw new Error('Каталог Android signing должен принадлежать текущему пользователю и не быть ссылкой.');
  }
  fs.chmodSync(directory, 0o700);
}

function writeProtected(filename, bytes) {
  try { fs.writeFileSync(filename, bytes, { flag: 'wx', mode: 0o600 }); }
  catch (error) { if (error.code !== 'EEXIST') throw error; }
  const stat = fs.lstatSync(filename);
  if (!stat.isFile() || stat.isSymbolicLink() || (process.getuid && (stat.uid !== process.getuid() || (stat.mode & 0o077)))) {
    throw new Error(`Signing-файл должен быть закрыт для других пользователей: ${filename}`);
  }
  if (!fs.readFileSync(filename).equals(bytes)) throw new Error(`Сохранённый signing-файл не совпадает с постоянным ключом: ${filename}`);
}

export function loadAndroidSigning({ directory, firebaseDirectory, fetchRemote }) {
  protectedDirectory(directory);
  protectedDirectory(firebaseDirectory);
  const bundlePath = path.join(directory, 'android-release.json');
  let raw;
  try {
    const stat = fs.lstatSync(bundlePath);
    if (!stat.isFile() || stat.isSymbolicLink() || (process.getuid && (stat.uid !== process.getuid() || (stat.mode & 0o077))) || stat.size > 5 * 1024 * 1024) {
      throw new Error('Android signing bundle должен иметь права 600 и принадлежать текущему пользователю.');
    }
    raw = fs.readFileSync(bundlePath, 'utf8');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    raw = fetchRemote();
    fs.writeFileSync(bundlePath, raw, { flag: 'wx', mode: 0o600 });
  }
  const value = validateAndroidSigning(raw);
  const keyStorePath = path.join(directory, 'takt-android-release.p12');
  const firebasePath = path.join(firebaseDirectory, 'google-services.json');
  writeProtected(keyStorePath, value.keyStore);
  writeProtected(firebasePath, value.firebase);
  return { ...value, keyStorePath, firebasePath };
}

function main() {
  const directory = path.join(os.homedir(), 'Library', 'Application Support', 'Takt', 'signing');
  const firebaseDirectory = path.join(os.homedir(), 'Library', 'Application Support', 'Takt', 'firebase');
  const value = loadAndroidSigning({ directory, firebaseDirectory, fetchRemote() {
    const target = process.env.TAKT_SIGNING_SSH_TARGET || 'root@151.243.181.177';
    if (!/^[A-Za-z0-9._-]+@[A-Za-z0-9.-]+$/.test(target)) throw new Error('Некорректный SSH-адрес хранилища подписи.');
    const identity = process.env.TAKT_SIGNING_SSH_KEY
      || path.join(os.homedir(), '.ssh', 'takt_vps_codex_ed25519');
    const sshArgs = ['-T', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15'];
    if (fs.existsSync(identity)) {
      const stat = fs.lstatSync(identity);
      if (!stat.isFile() || stat.isSymbolicLink() || (process.getuid && (stat.uid !== process.getuid() || (stat.mode & 0o077)))) {
        throw new Error('SSH-ключ Android signing должен принадлежать текущему пользователю и иметь права 600.');
      }
      sshArgs.push('-o', 'IdentitiesOnly=yes', '-i', identity);
    }
    sshArgs.push(target, 'cat /root/.config/takt/release-signing/android-release.json');
    console.error('Получаю постоянный Android signing bundle с VPS по SSH.');
    const result = spawnSync('ssh', sshArgs,
    { stdio: ['inherit', 'pipe', 'inherit'], encoding: 'utf8', maxBuffer: 6 * 1024 * 1024 });
    if (result.error || result.status !== 0) throw new Error('Не удалось получить Android signing bundle с VPS.');
    return result.stdout;
  } });
  const [command, ...args] = process.argv.slice(2);
  if (!command) throw new Error('Не указана команда Android-сборки.');
  const result = spawnSync(command, args, { stdio: 'inherit', env: { ...process.env,
    TAKT_ANDROID_KEYSTORE_PATH: value.keyStorePath,
    TAKT_ANDROID_KEY_ALIAS: value.alias,
    TAKT_ANDROID_KEY_PASSWORD: value.password,
    TAKT_ANDROID_CERT_SHA256: value.certificateSha256,
    TAKT_FIREBASE_CONFIG_PATH: value.firebasePath,
  } });
  if (result.error) throw new Error('Не удалось запустить Android-сборку.');
  process.exitCode = result.status ?? 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { main(); } catch (error) { console.error(error.message); process.exitCode = 1; }
}
