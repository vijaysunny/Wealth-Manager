import { gcm } from '@noble/ciphers/aes';
import { pbkdf2 } from '@noble/hashes/pbkdf2';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, hexToBytes, utf8ToBytes, bytesToUtf8 } from '@noble/hashes/utils';
import { getRandomBytes } from 'expo-crypto';
const ITERATIONS = 210000;
const HEADER = {
  app: 'WealthManager',
  encrypted: true,
  version: 1,
  kdf: 'PBKDF2-SHA256',
  iterations: ITERATIONS,
};
const derive = (password, salt) => pbkdf2(sha256, utf8ToBytes(password), salt, { c: ITERATIONS, dkLen: 32 });
const checkPassword = (password) => {
  if (String(password || '').length < 10)
    throw new Error('Use a backup passphrase of at least 10 characters');
};
/**
 * The slow step (PBKDF2), done once: { salt, key } as hex. Drive auto-backup keeps this in
 * SecureStore so a daily backup only runs AES-GCM. Same envelope format as encryptBackup.
 */
export const deriveBackupKey = (password, saltHex = null) => {
  checkPassword(password);
  const salt = saltHex ? hexToBytes(saltHex) : getRandomBytes(16);
  return { salt: bytesToHex(salt), key: bytesToHex(derive(password, salt)) };
};
export const encryptBackupWithKey = (data, { salt, key }) => {
  const nonce = getRandomBytes(12);
  const aad = utf8ToBytes(JSON.stringify(HEADER));
  const ciphertext = gcm(hexToBytes(key), nonce, aad).encrypt(utf8ToBytes(JSON.stringify(data)));
  return { ...HEADER, salt, nonce: bytesToHex(nonce), ciphertext: bytesToHex(ciphertext) };
};
export const encryptBackup = (data, password) => encryptBackupWithKey(data, deriveBackupKey(password));
const checkEnvelope = (envelope) => {
  if (
    envelope?.app !== 'WealthManager' ||
    envelope.version !== 1 ||
    envelope.kdf !== 'PBKDF2-SHA256' ||
    envelope.iterations !== ITERATIONS
  )
    throw new Error('Unsupported encrypted backup');
};
/** Decrypt with a key from deriveBackupKey (its salt must match the envelope's). */
export const decryptBackupWithKey = (envelope, key) => {
  checkEnvelope(envelope);
  try {
    const nonce = hexToBytes(envelope.nonce);
    if (hexToBytes(envelope.salt).length !== 16 || nonce.length !== 12) throw new Error('Invalid backup');
    return JSON.parse(
      bytesToUtf8(
        gcm(hexToBytes(key), nonce, utf8ToBytes(JSON.stringify(HEADER))).decrypt(
          hexToBytes(envelope.ciphertext)
        )
      )
    );
  } catch {
    throw new Error('Wrong passphrase or damaged backup');
  }
};
export const decryptBackup = (envelope, password) => {
  checkEnvelope(envelope);
  let key;
  try {
    key = bytesToHex(derive(password, hexToBytes(envelope.salt)));
  } catch {
    throw new Error('Wrong passphrase or damaged backup');
  }
  return decryptBackupWithKey(envelope, key);
};
