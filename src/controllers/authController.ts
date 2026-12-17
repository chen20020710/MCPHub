import { isValidLocalUsername } from '../utils/username.js';
import {
  DASHBOARD_TOKEN_EXPIRY,
  getUserSessionVersion,
  signDashboardToken,
} from '../utils/userSession.js';
import { Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { validationResult } from 'express-validator';
import {
  findUserByUsername,
  lookupUserByUsername,
  verifyPassword,
  createUser,
  updateUserPassword,
} from '../models/User.js';
import { getSystemConfigDao } from '../dao/DaoFactory.js';
import { isRegistrationUsernameReserved } from '../services/registrationService.js';
import { getDataService } from '../services/services.js';
import { DataService } from '../services/dataService.js';
import { JWT_SECRET } from '../config/jwt.js';
import { validatePasswordStrength, isDefaultPassword } from '../utils/passwordValidation.js';
import { getPackageVersion } from '../utils/version.js';
import { logger } from '../utils/logger.js';
import { getBetterAuthRuntimeConfig } from '../services/betterAuthConfig.js';
import {
  extractSafeAuditErrorCode,
  recordLoginAuditEvent,
} from '../services/auditService.js';
import { mfaService } from '../services/mfaService.js';
import { securityService } from '../services/securityService.js';

const dataService: DataService = getDataService();

const TOKEN_EXPIRY = DASHBOARD_TOKEN_EXPIRY;

const banResponse = (
  res: Response,
  remainingSeconds: number,
  t: (key: string) => string,
): void => {
  const minutes = Math.max(1, Math.ceil(remainingSeconds / 60));
  res.status(403).json({
    success: false,
    banned: true,
    banRemainingSeconds: remainingSeconds,
    message:
      (t('api.errors.ip_banned') || 'Too many failed attempts. Please try again in') +
      ` ${minutes} ${t('api.errors.minutes') || 'minute(s)'}`,
  });
};

// Login user
export const login = async (req: Request, res: Response): Promise<void> => {
  // Get translation function from request
  const t = (req as any).t;
  const clientIp = securityService.getClientIp(req);

  // Per-IP brute-force ban runs before any credential work.
  const ban = securityService.getBanState(clientIp);
  if (ban.banned) {
    banResponse(res, ban.remainingSeconds, t);
    return;
  }

  if ((await getBetterAuthRuntimeConfig()).disablePasswordLogin) {
    res.status(403).json({ success: false, message: t('api.errors.password_login_disabled') });
    return;
  }

  // Validate request
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    res.status(400).json({
      success: false,
      message: t('api.errors.validation_failed'),
      errors: errors.array(),
    });
    return;
  }

  const { username, password, captchaId, captchaCode } = req.body;

  // Graphic captcha gate (configurable via settings). A wrong captcha also
  // counts toward the per-IP failure budget to prevent captcha brute-forcing.
  if (securityService.isCaptchaEnabled()) {
    if (!securityService.verifyCaptcha(captchaId, captchaCode)) {
      const after = securityService.recordFailedAttempt(clientIp);
      if (after.banned) {
        banResponse(res, after.remainingSeconds, t);
        return;
      }
      res.status(401).json({
        success: false,
        captchaError: true,
        message: t('api.errors.invalid_captcha') || 'Invalid captcha code',
      });
      return;
    }
  }

  try {
    if (typeof username !== 'string') {
      await recordLoginAuditEvent(req, {
        outcome: 'failure',
        reason: 'unknown_user',
      });
      res.status(401).json({
        success: false,
        message: t('api.errors.invalid_credentials'),
      });
      return;
    }

    // Find user by username without masking DB lookup failures as unknown_user
    let user;
    try {
      user = await lookupUserByUsername(username);
    } catch (lookupError) {
      const reqId = (req as Request & { requestId?: unknown }).requestId;
      const errorName = lookupError instanceof Error ? lookupError.name : 'UnknownError';
      const errorCode = extractSafeAuditErrorCode(lookupError);
      logger.error('Login user lookup failed', {
        requestId: typeof reqId === 'string' && reqId.trim() ? reqId.trim().slice(0, 128) : 'none',
        errorName,
        ...(errorCode ? { errorCode } : {}),
      });
      await recordLoginAuditEvent(req, {
        outcome: 'failure',
        reason: 'lookup_error',
      });
      res.status(401).json({
        success: false,
        message: t('api.errors.invalid_credentials'),
      });
      return;
    }

    if (!user) {
      await recordLoginAuditEvent(req, {
        outcome: 'failure',
        reason: 'unknown_user',
      });
      const after = securityService.recordFailedAttempt(clientIp);
      if (after.banned) {
        banResponse(res, after.remainingSeconds, t);
        return;
      }
      res.status(401).json({
        success: false,
        message: t('api.errors.invalid_credentials'),
      });
      return;
    }

    if (user.disabled) {
      await recordLoginAuditEvent(req, {
        outcome: 'failure',
        reason: 'account_disabled',
        verifiedTargetUsername: user.username,
      });
      const after = securityService.recordFailedAttempt(clientIp);
      if (after.banned) {
        banResponse(res, after.remainingSeconds, t);
        return;
      }
      res.status(401).json({
        success: false,
        message: t('api.errors.invalid_credentials'),
      });
      return;
    }

    // Verify password
    const isPasswordValid =
      typeof password === 'string' && (await verifyPassword(password, user.password));

    if (!isPasswordValid) {
      await recordLoginAuditEvent(req, {
        outcome: 'failure',
        reason: 'invalid_password',
        verifiedTargetUsername: user.username,
      });
      const after = securityService.recordFailedAttempt(clientIp);
      if (after.banned) {
        banResponse(res, after.remainingSeconds, t);
        return;
      }
      res.status(401).json({
        success: false,
        message: t('api.errors.invalid_credentials'),
      });
      return;
    }

    // Password correct: clear the failure counter for this IP.
    securityService.resetFailedAttempts(clientIp);

    // Password passed but the account has TOTP MFA enabled: require the second factor.
    if (mfaService.isEnabled(user.username)) {
      const mfaToken = jwt.sign({ purpose: 'mfa', username: user.username }, JWT_SECRET, {
        expiresIn: '5m',
      } as any);
      res.json({ success: true, mfaRequired: true, mfaToken });
      return;
    }

    // Check if user is admin with default password
    const version = getPackageVersion();
    const isUsingDefaultPassword =
      user.username === 'admin' && user.isAdmin && isDefaultPassword(password) && version !== 'dev';

    const token = signDashboardToken(user);
    await recordLoginAuditEvent(req, {
      outcome: 'success',
      verifiedUsername: user.username,
    });

    res.json({
      success: true,
      message: t('api.success.login_successful'),
      token,
      user: {
        username: user.username,
        isAdmin: user.isAdmin,
        allowStdioInstall: Boolean(user.allowStdioInstall),
        permissions: dataService.getPermissions(user),
      },
      isUsingDefaultPassword,
    });
  } catch (error) {
    logger.error('Login error:', error);
    res.status(500).json({
      success: false,
      message: t('api.errors.server_error'),
    });
  }
};

// Register new user
export const register = async (req: Request, res: Response): Promise<void> => {
  // Get translation function from request
  const t = (req as any).t;

  // Validate request
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    res.status(400).json({
      success: false,
      message: t('api.errors.validation_failed'),
      errors: errors.array(),
    });
    return;
  }

  const { username, password } = req.body;

  try {
    const systemConfig = await getSystemConfigDao().get();
    const runtime = await getBetterAuthRuntimeConfig(systemConfig);
    if (systemConfig?.auth?.allowRegistration !== true || runtime.disablePasswordLogin) {
      res.status(403).json({ success: false, message: t('auth.error.signup_disabled') });
      return;
    }
    const strength = validatePasswordStrength(password);
    if (!strength.isValid) {
      res
        .status(400)
        .json({
          success: false,
          message: t('auth.passwordStrengthError'),
          errors: strength.errors,
        });
      return;
    }
    if (!isValidLocalUsername(username)) {
      res.status(400).json({ success: false, message: t('api.errors.validation_failed') });
      return;
    }
    if (await isRegistrationUsernameReserved(username)) {
      res.status(400).json({ success: false, message: t('auth.userAlreadyExists') });
      return;
    }
    // Create new user
    const newUser = await createUser({ username, password, isAdmin: false });

    if (!newUser) {
      res.status(400).json({ success: false, message: t('auth.userAlreadyExists') });
      return;
    }

    // Generate JWT token
    const payload = {
      user: {
        username: newUser.username,
        sessionVersion: getUserSessionVersion(newUser),
        isAdmin: newUser.isAdmin || false,
      },
    };

    jwt.sign(payload, JWT_SECRET, { expiresIn: TOKEN_EXPIRY }, (err, token) => {
      if (err) throw err;
      res.json({
        success: true,
        token,
        user: {
          username: newUser.username,
          isAdmin: newUser.isAdmin,
          allowStdioInstall: Boolean(newUser.allowStdioInstall),
          permissions: dataService.getPermissions(newUser),
        },
      });
    });
  } catch (error) {
    logger.error('Registration error:', error);
    res.status(500).json({ success: false, message: 'Server error' });
  }
};

// Get current user
export const getCurrentUser = (req: Request, res: Response): void => {
  try {
    // User is already attached to request by auth middleware
    const user = (req as any).user;

    res.json({
      success: true,
      user: {
        username: user.username,
        isAdmin: user.isAdmin,
        allowStdioInstall: Boolean(user.allowStdioInstall),
        permissions: dataService.getPermissions(user),
      },
    });
  } catch (error) {
    logger.error('Get current user error:', error);
    res.status(500).json({ success: false, message: 'Server error' });
  }
};

/**
 * Second login step: verify a TOTP code (or one-time backup code) against the
 * short-lived mfaToken issued by `login`, then issue the dashboard token.
 */
export const verifyLoginMfa = async (req: Request, res: Response): Promise<void> => {
  const t = (req as any).t;
  const { mfaToken, code } = req.body || {};
  if (!mfaToken || !code) {
    res.status(400).json({ success: false, message: 'mfaToken and code are required' });
    return;
  }

  let payload: any;
  try {
    payload = jwt.verify(String(mfaToken), JWT_SECRET);
  } catch {
    res.status(401).json({ success: false, message: 'MFA session expired, please login again' });
    return;
  }
  if (!payload || payload.purpose !== 'mfa' || !payload.username) {
    res.status(401).json({ success: false, message: 'Invalid MFA session' });
    return;
  }

  try {
    const user = await findUserByUsername(payload.username);
    if (!user || user.disabled) {
      res.status(401).json({ success: false, message: 'Invalid user' });
      return;
    }

    const verified = mfaService.verify(user.username, String(code));
    if (!verified.ok) {
      res.status(401).json({ success: false, message: 'Invalid verification code' });
      return;
    }

    const token = signDashboardToken(user);
    await recordLoginAuditEvent(req, {
      outcome: 'success',
      verifiedUsername: user.username,
    });
    res.json({
      success: true,
      message: t ? t('api.success.login_successful') : 'Login successful',
      token,
      user: {
        username: user.username,
        isAdmin: user.isAdmin,
        allowStdioInstall: Boolean(user.allowStdioInstall),
        permissions: dataService.getPermissions(user),
      },
      usedBackupCode: verified.usedBackupCode === true,
    });
  } catch (error) {
    logger.error('MFA verification error:', error);
    res.status(500).json({ success: false, message: 'Server error' });
  }
};

/** Current TOTP MFA state for the logged-in account */
export const getMfaStatus = (req: Request, res: Response): void => {
  const username = (req as any).user?.username;
  res.json({ success: true, data: { enabled: !!username && mfaService.isEnabled(username) } });
};

/** Start enrollment: generate a secret and otpauth URI (not yet enabled) */
export const startMfaSetup = (req: Request, res: Response): void => {
  const username = (req as any).user?.username;
  if (!username) {
    res.status(401).json({ success: false, message: 'Unauthorized' });
    return;
  }
  if (mfaService.isEnabled(username)) {
    res.status(400).json({ success: false, message: 'MFA is already enabled' });
    return;
  }
  try {
    res.json({ success: true, data: mfaService.beginSetup(username) });
  } catch (error) {
    logger.error('MFA setup error:', error);
    res.status(500).json({ success: false, message: 'Failed to start MFA setup' });
  }
};

/** Confirm enrollment with a code and return one-time backup codes */
export const enableMfa = (req: Request, res: Response): void => {
  const username = (req as any).user?.username;
  const { code } = req.body || {};
  if (!username) {
    res.status(401).json({ success: false, message: 'Unauthorized' });
    return;
  }
  if (!code) {
    res.status(400).json({ success: false, message: 'Verification code is required' });
    return;
  }
  const result = mfaService.enable(username, String(code));
  if (!result.ok) {
    res.status(400).json({ success: false, message: 'Invalid verification code' });
    return;
  }
  res.json({ success: true, data: { backupCodes: result.backupCodes } });
};

/** Disable MFA after re-verifying the account password */
export const disableMfa = async (req: Request, res: Response): Promise<void> => {
  const username = (req as any).user?.username;
  const { password } = req.body || {};
  if (!username) {
    res.status(401).json({ success: false, message: 'Unauthorized' });
    return;
  }
  const user = await findUserByUsername(username);
  if (!user || !(await verifyPassword(String(password || ''), user.password))) {
    res.status(400).json({ success: false, message: 'Password is incorrect' });
    return;
  }
  mfaService.disable(username);
  res.json({ success: true });
};

// Change password
export const changePassword = async (req: Request, res: Response): Promise<void> => {
  // Validate request
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    res.status(400).json({ success: false, errors: errors.array() });
    return;
  }

  const { currentPassword, newPassword } = req.body;
  const username = (req as any).user.username;

  try {
    // Validate new password strength
    const validationResult = validatePasswordStrength(newPassword);
    if (!validationResult.isValid) {
      res.status(400).json({
        success: false,
        message: 'Password does not meet security requirements',
        errors: validationResult.errors,
      });
      return;
    }

    // Find user by username
    const user = await findUserByUsername(username);

    if (!user) {
      res.status(404).json({ success: false, message: 'User not found' });
      return;
    }

    // Verify current password
    const isPasswordValid = await verifyPassword(currentPassword, user.password);

    if (!isPasswordValid) {
      res.status(401).json({ success: false, message: 'Current password is incorrect' });
      return;
    }

    // Update the password
    const updated = await updateUserPassword(username, newPassword);

    if (!updated) {
      res.status(500).json({ success: false, message: 'Failed to update password' });
      return;
    }

    res.json({ success: true, message: 'Password updated successfully' });
  } catch (error) {
    logger.error('Change password error:', error);
    res.status(500).json({ success: false, message: 'Server error' });
  }
};
