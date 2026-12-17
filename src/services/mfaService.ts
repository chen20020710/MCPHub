import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { getSettingsPath } from '../config/index.js';
import { logger } from '../utils/logger.js';

const ISSUER = 'MCPHub';
const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const STEP_SECONDS = 30;
const DIGITS = 6;
const BACKUP_CODE_COUNT = 8;

interface MfaRecord {
  secret: string;
  enabled: boolean;
  backupCodes: string[];
}

type MfaStore = Record<string, MfaRecord>;

const normalizeCode = (code: string) => String(code || '').replace(/[\s-]/g, '').toUpperCase();
const hashBackupCode = (code: string) =>
  crypto.createHash('sha256').update(normalizeCode(code)).digest('hex');

function base32Encode(buffer: Buffer): string {
  let bits = 0;
  let value = 0;
  let output = '';
  for (const byte of buffer) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  return output;
}

function base32Decode(input: string): Buffer {
  const clean = input.replace(/=+$/g, '').toUpperCase();
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const char of clean) {
    const index = BASE32_ALPHABET.indexOf(char);
    if (index === -1) continue;
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

function hotp(secretBytes: Buffer, counter: number): string {
  const buffer = Buffer.alloc(8);
  buffer.writeUInt32BE(Math.floor(counter / 0x100000000), 0);
  buffer.writeUInt32BE(counter % 0x100000000, 4);
  const hmac = crypto.createHmac('sha1', secretBytes).update(buffer).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const binary =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);
  return String(binary % 10 ** DIGITS).padStart(DIGITS, '0');
}

function verifyTotp(secret: string, code: string): boolean {
  const normalized = String(code || '').replace(/\s+/g, '');
  if (!/^\d{6}$/.test(normalized)) return false;
  const secretBytes = base32Decode(secret);
  const counter = Math.floor(Date.now() / 1000 / STEP_SECONDS);
  for (let drift = -1; drift <= 1; drift += 1) {
    if (hotp(secretBytes, counter + drift) === normalized) return true;
  }
  return false;
}

function generateBackupCode(): string {
  const raw = crypto.randomBytes(5).toString('hex').toUpperCase().slice(0, 8);
  return `${raw.slice(0, 4)}-${raw.slice(4, 8)}`;
}

/**
 * TOTP multi-factor authentication store.
 *
 * Kept in a standalone JSON file keyed by username so it works in both the
 * file-based and database modes without schema changes.
 */
class MfaService {
  private getFilePath(): string {
    return path.join(path.dirname(getSettingsPath()), 'mfa.json');
  }

  private load(): MfaStore {
    try {
      const file = this.getFilePath();
      if (!fs.existsSync(file)) return {};
      const raw = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? (parsed as MfaStore) : {};
    } catch (error) {
      logger.error('Failed to read MFA store:', error);
      return {};
    }
  }

  private save(store: MfaStore): void {
    const file = this.getFilePath();
    const dir = path.dirname(file);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(file, JSON.stringify(store, null, 2), 'utf8');
  }

  isEnabled(username: string): boolean {
    return this.load()[username]?.enabled === true;
  }

  beginSetup(username: string): { secret: string; otpauthUrl: string } {
    const secret = base32Encode(crypto.randomBytes(20));
    const store = this.load();
    store[username] = { secret, enabled: false, backupCodes: [] };
    this.save(store);
    const label = encodeURIComponent(`${ISSUER}:${username}`);
    const otpauthUrl =
      `otpauth://totp/${label}?secret=${secret}&issuer=${encodeURIComponent(ISSUER)}` +
      `&algorithm=SHA1&digits=${DIGITS}&period=${STEP_SECONDS}`;
    return { secret, otpauthUrl };
  }

  enable(username: string, code: string): { ok: boolean; backupCodes?: string[] } {
    const store = this.load();
    const record = store[username];
    if (!record || !record.secret) return { ok: false };
    if (!verifyTotp(record.secret, code)) return { ok: false };

    const backupCodes = Array.from({ length: BACKUP_CODE_COUNT }, () => generateBackupCode());
    record.enabled = true;
    record.backupCodes = backupCodes.map(hashBackupCode);
    store[username] = record;
    this.save(store);
    return { ok: true, backupCodes };
  }

  verify(username: string, code: string): { ok: boolean; usedBackupCode?: boolean } {
    const store = this.load();
    const record = store[username];
    if (!record || !record.enabled || !record.secret) return { ok: false };

    if (verifyTotp(record.secret, code)) return { ok: true };

    const hash = hashBackupCode(code);
    const index = record.backupCodes.indexOf(hash);
    if (index >= 0) {
      record.backupCodes.splice(index, 1);
      store[username] = record;
      this.save(store);
      return { ok: true, usedBackupCode: true };
    }
    return { ok: false };
  }

  disable(username: string): void {
    const store = this.load();
    delete store[username];
    this.save(store);
  }
}

export const mfaService = new MfaService();
