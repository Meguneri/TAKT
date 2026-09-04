import { generateKeyPairSync } from 'node:crypto';
import { constants } from 'node:fs';
import { access, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const outputArgument = process.argv.indexOf('--output');
if (outputArgument < 0 || !process.argv[outputArgument + 1]) {
  throw new Error('Usage: node scripts/generate-vapid-env.mjs --output <private-path>');
}

const output = resolve(process.argv[outputArgument + 1]);
try {
  await access(output, constants.F_OK);
  throw new Error(`Refusing to overwrite existing VAPID environment file: ${output}`);
} catch (error) {
  if (error?.code !== 'ENOENT') throw error;
}

const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const publicJwk = publicKey.export({ format: 'jwk' });
const publicRaw = Buffer.concat([
  Buffer.from([4]),
  Buffer.from(publicJwk.x, 'base64url'),
  Buffer.from(publicJwk.y, 'base64url'),
]).toString('base64url');
const privateDer = privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64url');
const contents = [
  `TAKT_VAPID_PUBLIC_KEY=${publicRaw}`,
  `TAKT_VAPID_PRIVATE_KEY=${privateDer}`,
  'TAKT_VAPID_SUBJECT=mailto:notifications@aestryon.com',
  '',
].join('\n');

await writeFile(output, contents, { encoding: 'ascii', flag: 'wx', mode: 0o600 });
console.log(`VAPID environment created at ${output}`);
