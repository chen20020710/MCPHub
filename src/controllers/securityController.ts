import type { Request, Response } from 'express';
import { securityService, type SecuritySettings } from '../services/securityService.js';
import { logger } from '../utils/logger.js';

/**
 * Public captcha challenge endpoint. Called by the login page before submitting
 * credentials. When captcha is disabled it reports `enabled: false` so the
 * login form knows not to require a code.
 */
export const getCaptcha = async (req: Request, res: Response): Promise<void> => {
  try {
    if (!securityService.isCaptchaEnabled()) {
      res.setHeader('Cache-Control', 'no-store');
      res.json({ success: true, data: { enabled: false } });
      return;
    }
    const { captchaId, svg } = securityService.generateCaptcha();
    res.setHeader('Cache-Control', 'no-store');
    res.json({ success: true, data: { enabled: true, captchaId, svg } });
  } catch (error) {
    logger.error('Error generating captcha:', error);
    res.status(500).json({ success: false, message: 'Failed to generate captcha' });
  }
};

const isAdmin = (req: Request): boolean => (req as any).user?.isAdmin === true;

/** Admin-only: read current login-security settings. */
export const getSecuritySettings = async (req: Request, res: Response): Promise<void> => {
  if (!isAdmin(req)) {
    res.status(403).json({ success: false, message: 'Admin privileges required' });
    return;
  }
  try {
    res.json({ success: true, data: securityService.getSettings() });
  } catch (error) {
    logger.error('Error reading security settings:', error);
    res.status(500).json({ success: false, message: 'Failed to read security settings' });
  }
};

/** Admin-only: update login-security settings. */
export const updateSecuritySettings = async (req: Request, res: Response): Promise<void> => {
  if (!isAdmin(req)) {
    res.status(403).json({ success: false, message: 'Admin privileges required' });
    return;
  }
  try {
    const body = (req.body || {}) as Partial<SecuritySettings>;
    const patch: Partial<SecuritySettings> = {};

    if (body.captchaEnabled !== undefined) {
      if (typeof body.captchaEnabled !== 'boolean') {
        res.status(400).json({ success: false, message: 'captchaEnabled must be a boolean' });
        return;
      }
      patch.captchaEnabled = body.captchaEnabled;
    }
    if (body.maxFailedAttempts !== undefined) {
      const value = Number(body.maxFailedAttempts);
      if (!Number.isInteger(value) || value < 1 || value > 1000) {
        res
          .status(400)
          .json({ success: false, message: 'maxFailedAttempts must be an integer between 1 and 1000' });
        return;
      }
      patch.maxFailedAttempts = value;
    }
    if (body.banDurationMinutes !== undefined) {
      const value = Number(body.banDurationMinutes);
      if (!Number.isInteger(value) || value < 1 || value > 10080) {
        res
          .status(400)
          .json({ success: false, message: 'banDurationMinutes must be an integer between 1 and 10080' });
        return;
      }
      patch.banDurationMinutes = value;
    }

    if (Object.keys(patch).length === 0) {
      res.status(400).json({ success: false, message: 'No valid security settings provided' });
      return;
    }

    const updated = securityService.updateSettings(patch);
    res.json({ success: true, data: updated });
  } catch (error) {
    logger.error('Error updating security settings:', error);
    res.status(500).json({ success: false, message: 'Failed to update security settings' });
  }
};
