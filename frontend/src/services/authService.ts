import {
  AuthResponse,
  LoginCredentials,
  RegisterCredentials,
  ChangePasswordCredentials,
  CaptchaChallenge,
} from '../types';
import { apiPost, apiGet } from '../utils/fetchInterceptor';
import { getToken, setToken, removeToken } from '../utils/interceptors';
import { createBetterAuthClient } from './betterAuthClient';

// Export token management functions
export { getToken, setToken, removeToken };

// Fetch a fresh graphic captcha challenge for the login form.
export const getCaptchaChallenge = async (): Promise<CaptchaChallenge> => {
  try {
    const response = await apiGet<{ success: boolean; data: CaptchaChallenge }>('/auth/captcha');
    if (response.success && response.data) return response.data;
    return { enabled: false };
  } catch {
    return { enabled: false };
  }
};

// Login user
export const login = async (credentials: LoginCredentials): Promise<AuthResponse> => {
  try {
    const response = await apiPost<AuthResponse>('/auth/login', credentials);

    // The auth API returns data directly, not wrapped in a data field
    if (response.success && response.token) {
      setToken(response.token);
      return response;
    }

    // Password step passed but TOTP MFA is still required. This is not a
    // failure: pass the challenge through so the login page can show the
    // second-factor form instead of reporting "unable to sign in".
    if (response.success && response.mfaRequired) {
      return response;
    }

    return {
      ...response,
      success: false,
      message: response.message || 'Login failed',
    };
  } catch (error) {
    console.error('Login error', { error });
    return {
      success: false,
      message: error instanceof Error ? error.message : 'An error occurred during login',
    };
  }
};

// Complete password login when TOTP multi-factor authentication is enabled
export const verifyLoginMfa = async (mfaToken: string, code: string): Promise<AuthResponse> => {
  try {
    const response = await apiPost<AuthResponse>('/auth/mfa/verify', { mfaToken, code });
    if (response.success && response.token) {
      setToken(response.token);
      return response;
    }
    return {
      success: false,
      message: response.message || 'MFA verification failed',
    };
  } catch (error) {
    console.error('MFA verification error', { error });
    return {
      success: false,
      message: error instanceof Error ? error.message : 'An error occurred during MFA verification',
    };
  }
};

// Register user
export const register = async (credentials: RegisterCredentials): Promise<AuthResponse> => {
  try {
    const response = await apiPost<AuthResponse>('/auth/register', credentials);

    if (response.success && response.token) {
      setToken(response.token);
      return response;
    }

    return {
      success: false,
      message: response.message || 'Registration failed',
    };
  } catch (error) {
    console.error('Register error', { error });
    return {
      success: false,
      message: error instanceof Error ? error.message : 'An error occurred during registration',
    };
  }
};

// Get current user
export const getCurrentUser = async (): Promise<AuthResponse> => {
  const token = getToken();

  if (!token) {
    return {
      success: false,
      message: 'No authentication token',
    };
  }

  try {
    const response = await apiGet<AuthResponse>('/auth/user');
    return response;
  } catch (error) {
    console.error('Get current user error', { error });
    return {
      success: false,
      message: 'An error occurred while fetching user data',
    };
  }
};

// Get current user via Better Auth session
export const getBetterAuthUser = async (): Promise<AuthResponse> => {
  try {
    const response = await apiGet<AuthResponse>('/better-auth/user');
    return response;
  } catch (error) {
    console.error('Get Better Auth user error', { error });
    return {
      success: false,
      message: 'An error occurred while fetching user data',
    };
  }
};

// Change password
export const changePassword = async (
  credentials: ChangePasswordCredentials,
): Promise<AuthResponse> => {
  const token = getToken();

  if (!token) {
    return {
      success: false,
      message: 'No authentication token',
    };
  }

  try {
    const response = await apiPost<AuthResponse>('/auth/change-password', credentials);
    return response;
  } catch (error) {
    console.error('Change password error', { error });
    return {
      success: false,
      message: 'An error occurred while changing password',
    };
  }
};

export const logout = async (betterAuth?: {
  enabled?: boolean;
  basePath?: string;
}): Promise<void> => {
  // A missing public config cannot rule out an active session cookie.
  if (betterAuth?.enabled !== false) {
    const { data, error } = await createBetterAuthClient(betterAuth?.basePath).signOut();
    if (error || data?.success !== true) {
      throw new Error('Better Auth did not confirm sign-out');
    }
  }
  removeToken();
};
