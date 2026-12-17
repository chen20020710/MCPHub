import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type { Request } from 'express';
import { getSettingsPath } from '../config/index.js';
import { logger } from '../utils/logger.js';

/**
 * Login-time security controls: graphic captcha challenge and per-IP brute-force
 * ban. Settings are persisted in a standalone JSON file (next to mcp_settings)
 * so the feature works in both file-based and database modes.
 */

export interface SecuritySettings {
  captchaEnabled: boolean;
  maxFailedAttempts: number;
  banDurationMinutes: number;
}

const DEFAULT_SETTINGS: SecuritySettings = {
  captchaEnabled: true,
  maxFailedAttempts: 5,
  banDurationMinutes: 15,
};

const CAPTCHA_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const CAPTCHA_LENGTH = 4;
const CAPTCHA_TTL_MS = 5 * 60 * 1000;
// Expire in-memory records so a long-running process does not grow unbounded.
const SWEEP_INTERVAL_MS = 10 * 60 * 1000;
const ATTEMPT_WINDOW_MS = 15 * 60 * 1000;

interface CaptchaChallenge {
  answer: string;
  expiresAt: number;
}

interface IpAttemptState {
  count: number;
  firstFailAt: number;
  bannedUntil: number;
}

const normalizeIp = (ip: string): string => {
  if (!ip) return 'unknown';
  let value = ip.trim();
  // IPv4-mapped IPv6 (e.g. ::ffff:1.2.3.4)
  const mapped = value.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i);
  if (mapped) value = mapped[1];
  return value || 'unknown';
};

function randInt(max: number): number {
  return Math.floor(Math.random() * max);
}

function pickChar(): string {
  return CAPTCHA_CHARS[randInt(CAPTCHA_CHARS.length)];
}

/**
 * Render a 4-character captcha as an SVG with mild rotation, noise lines and
 * dots. No external font/canvas dependency so it renders identically in every
 * environment.
 */
function renderCaptchaSvg(code: string): string {
  const width = 132;
  const height = 44;
  const chars = code.split('');
  const charWidth = width / (chars.length + 1);

  let textEls = '';
  chars.forEach((char, index) => {
    const x = charWidth * (index + 1);
    const y = height / 2 + randInt(6) - 3;
    const rotate = randInt(40) - 20;
    const color = `hsl(${randInt(360)}, 55%, ${30 + randInt(25)}%)`;
    const fontSize = 26 + randInt(6);
    textEls += `<text x="${x.toFixed(1)}" y="${y.toFixed(1)}" ` +
      `font-size="${fontSize}" font-family="Arial, Helvetica, sans-serif" ` +
      `font-weight="700" fill="${color}" text-anchor="middle" ` +
      `dominant-baseline="middle" transform="rotate(${rotate} ${x.toFixed(1)} ${y.toFixed(1)})">${char}</text>`;
  });

  let noise = '';
  for (let i = 0; i < 5; i += 1) {
    const x1 = randInt(width);
    const y1 = randInt(height);
    const x2 = randInt(width);
    const y2 = randInt(height);
    const color = `hsl(${randInt(360)}, 50%, ${40 + randInt(30)}%)`;
    noise += `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${color}" stroke-width="1" opacity="0.5"/>`;
  }
  for (let i = 0; i < 30; i += 1) {
    const cx = randInt(width);
    const cy = randInt(height);
    const color = `hsl(${randInt(360)}, 50%, ${40 + randInt(30)}%)`;
    noise += `<circle cx="${cx}" cy="${cy}" r="1" fill="${color}" opacity="0.6"/>`;
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" ` +
    `viewBox="0 0 ${width} ${height}" style="background:#fff;border-radius:6px;">` +
    `${noise}${textEls}</svg>`;
}

class SecurityService {
  private captchaStore = new Map<string, CaptchaChallenge>();
  private attemptStore = new Map<string, IpAttemptState>();
  private sweepTimer: NodeJS.Timeout | null = null;

  constructor() {
    this.startSweep();
  }

  private startSweep(): void {
    if (this.sweepTimer) return;
    this.sweepTimer = setInterval(() => {
      const now = Date.now();
      for (const [id, challenge] of this.captchaStore) {
        if (challenge.expiresAt < now) this.captchaStore.delete(id);
      }
      for (const [ip, state] of this.attemptStore) {
        const expired = state.bannedUntil < now && now - state.firstFailAt > ATTEMPT_WINDOW_MS;
        if (expired) this.attemptStore.delete(ip);
      }
    }, SWEEP_INTERVAL_MS);
    // Allow the process to exit cleanly in tests / dev reload.
    if (typeof this.sweepTimer.unref === 'function') this.sweepTimer.unref();
  }

  // ---------- settings persistence ----------

  private getFilePath(): string {
    return path.join(path.dirname(getSettingsPath()), 'security.json');
  }

  getSettings(): SecuritySettings {
    try {
      const file = this.getFilePath();
      if (!fs.existsSync(file)) return { ...DEFAULT_SETTINGS };
      const raw = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
      const parsed = JSON.parse(raw) as Partial<SecuritySettings>;
      return this.normalizeSettings(parsed);
    } catch (error) {
      logger.error('Failed to read security settings:', error);
      return { ...DEFAULT_SETTINGS };
    }
  }

  private normalizeSettings(input: Partial<SecuritySettings> | undefined): SecuritySettings {
    const base = { ...DEFAULT_SETTINGS };
    if (!input) return base;
    return {
      captchaEnabled: typeof input.captchaEnabled === 'boolean' ? input.captchaEnabled : base.captchaEnabled,
      maxFailedAttempts:
        Number.isInteger(input.maxFailedAttempts) && (input.maxFailedAttempts as number) > 0
          ? (input.maxFailedAttempts as number)
          : base.maxFailedAttempts,
      banDurationMinutes:
        Number.isInteger(input.banDurationMinutes) && (input.banDurationMinutes as number) > 0
          ? (input.banDurationMinutes as number)
          : base.banDurationMinutes,
    };
  }

  updateSettings(partial: Partial<SecuritySettings>): SecuritySettings {
    const current = this.getSettings();
    const merged = this.normalizeSettings({ ...current, ...partial });
    const file = this.getFilePath();
    const dir = path.dirname(file);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(file, JSON.stringify(merged, null, 2), 'utf8');
    return merged;
  }

  // ---------- client IP ----------

  getClientIp(req: Request): string {
    const forwarded = req.headers['x-forwarded-for'];
    if (typeof forwarded === 'string' && forwarded.length > 0) {
      return normalizeIp(forwarded.split(',')[0]);
    }
    return normalizeIp(req.ip || req.socket?.remoteAddress || 'unknown');
  }

  // ---------- captcha ----------

  isCaptchaEnabled(): boolean {
    return this.getSettings().captchaEnabled;
  }

  generateCaptcha(): { captchaId: string; svg: string } {
    const answer = Array.from({ length: CAPTCHA_LENGTH }, () => pickChar()).join('');
    const captchaId = crypto.randomUUID();
    this.captchaStore.set(captchaId, { answer, expiresAt: Date.now() + CAPTCHA_TTL_MS });
    return { captchaId, svg: renderCaptchaSvg(answer) };
  }

  /**
   * Verify a captcha attempt. The challenge is single-use: it is deleted whether
   * the answer matches or not, forcing a fresh challenge on the next attempt.
   */
  verifyCaptcha(captchaId: string | undefined, code: unknown): boolean {
    if (!captchaId || typeof code !== 'string') return false;
    const challenge = this.captchaStore.get(captchaId);
    if (!challenge) return false;
    this.captchaStore.delete(captchaId);
    if (challenge.expiresAt < Date.now()) return false;
    return challenge.answer === code.trim().toUpperCase();
  }

  // ---------- IP ban / failed attempts ----------

  getBanState(ip: string): { banned: boolean; remainingSeconds: number } {
    const state = this.attemptStore.get(ip);
    if (!state || state.bannedUntil <= Date.now()) return { banned: false, remainingSeconds: 0 };
    return { banned: true, remainingSeconds: Math.ceil((state.bannedUntil - Date.now()) / 1000) };
  }

  /**
   * Record a failed login attempt for an IP and ban it once the configured
   * threshold is reached. Returns the (possibly new) ban state.
   */
  recordFailedAttempt(ip: string): { banned: boolean; remainingSeconds: number } {
    const settings = this.getSettings();
    const now = Date.now();
    let state = this.attemptStore.get(ip);
    if (!state || now - state.firstFailAt > ATTEMPT_WINDOW_MS) {
      state = { count: 0, firstFailAt: now, bannedUntil: 0 };
    }
    state.count += 1;
    if (state.count >= settings.maxFailedAttempts) {
      state.bannedUntil = now + settings.banDurationMinutes * 60 * 1000;
    }
    this.attemptStore.set(ip, state);
    return this.getBanState(ip);
  }

  resetFailedAttempts(ip: string): void {
    this.attemptStore.delete(ip);
  }
}

export const securityService = new SecurityService();
