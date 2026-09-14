import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export function validateSigning(raw, expectedPublicKey) {
  let value;
  try { value = JSON.parse(raw); } catch { throw new Error('Некорректный файл подписи обновлений.'); }
  if (value?.schema !== 1 || !['privateKey', 'publicKey', 'password'].every(key =>
    typeof value[key] === 'string' && value[key].length > 0 && value[key].length < 16384 && !value[key].includes('\0')) ||
    value.publicKey.trim() !== expectedPublicKey.trim()) {
    throw new Error('Ключ подписи не соответствует постоянной подписи Такта.');
  }
  return value;
}

export function loadSigning({ directory, expectedPublicKey, fetchRemote }) {
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const stat = fs.lstatSync(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink() || (process.getuid && stat.uid !== process.getuid())) {
    throw new Error('Каталог подписи должен принадлежать текущему пользователю и не быть ссылкой.');
  }
  fs.chmodSync(directory, 0o700);
  const filename = path.join(directory, 'desktop-updater.json');
  function readLocal() {
    const fd = fs.openSync(filename, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
    try {
      const file = fs.fstatSync(fd);
      if (!file.isFile() || file.size > 65536 || (process.getuid && (file.uid !== process.getuid() || (file.mode & 0o077)))) {
        throw new Error('Файл подписи должен быть закрыт для других пользователей (chmod 600).');
      }
      return validateSigning(fs.readFileSync(fd, 'utf8'), expectedPublicKey);
    } finally { fs.closeSync(fd); }
  }
  try { return readLocal(); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  const value = validateSigning(fetchRemote(), expectedPublicKey);
  try { fs.writeFileSync(filename, JSON.stringify(value), { flag: 'wx', mode: 0o600 }); }
  catch (error) { if (error.code !== 'EEXIST') throw error; }
  return readLocal();
}

function main() {
  const expectedPublicKey = fs.readFileSync(new URL('./takt-updater.pub', import.meta.url), 'utf8');
  const names = ['TAURI_SIGNING_PRIVATE_KEY', 'TAURI_SIGNING_PRIVATE_KEY_PASSWORD', 'TAKT_UPDATER_PUBLIC_KEY'];
  if (names.some(name => process.env[name])) {
    throw new Error('Задана только часть переменных подписи. Уберите их из окружения: сборка загрузит полный комплект автоматически.');
  }
  const directory = path.join(os.homedir(), 'Library', 'Application Support', 'Takt', 'signing');
  const value = loadSigning({ directory, expectedPublicKey, fetchRemote() {
    const target = process.env.TAKT_SIGNING_SSH_TARGET || 'root@151.243.181.177';
    if (!/^[A-Za-z0-9._-]+@[A-Za-z0-9.-]+$/.test(target)) throw new Error('Некорректный SSH-адрес хранилища подписи.');
    console.error('Первая сборка: получаю постоянный ключ Такта с VPS по SSH. Может потребоваться вход на VPS.');
    const result = spawnSync('ssh', ['-T', '-o', 'ConnectTimeout=15', target,
      'cat /root/.config/takt/release-signing/desktop-updater.json'],
    { stdio: ['inherit', 'pipe', 'inherit'], encoding: 'utf8', maxBuffer: 65536 });
    if (result.error || result.status !== 0) throw new Error('Не удалось войти на VPS. Настройте SSH-доступ с этого Mac к ' + target + ' и повторите сборку. Код с Windows не нужен.');
    return result.stdout;
  } });
  const [command, ...args] = process.argv.slice(2);
  if (!command) throw new Error('Не указана команда сборки.');
  const result = spawnSync(command, args, { stdio: 'inherit', env: { ...process.env,
    TAURI_SIGNING_PRIVATE_KEY: value.privateKey,
    TAURI_SIGNING_PRIVATE_KEY_PASSWORD: value.password,
    TAKT_UPDATER_PUBLIC_KEY: value.publicKey,
  } });
  if (result.error) throw new Error('Не удалось запустить сборку.');
  process.exitCode = result.status ?? 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { main(); } catch (error) { console.error(error.message); process.exitCode = 1; }
}
