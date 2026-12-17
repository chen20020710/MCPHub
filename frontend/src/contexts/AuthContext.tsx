import React, { createContext, useContext, useState, useRef, useEffect, ReactNode } from 'react';
import { AuthState, AuthResponse } from '../types';
import * as authService from '../services/authService';
import { getPublicConfig } from '../services/configService';
import { signInWithPasskey, type PasskeySignInResult } from '../services/passkeyService';

// Initial auth state
const initialState: AuthState = {
  isAuthenticated: false,
  loading: true,
  user: null,
  error: null,
};

// Create auth context
const AuthContext = createContext<{
  auth: AuthState;
  login: (
    username: string,
    password: string,
    extra?: { captchaId?: string; captchaCode?: string },
  ) => Promise<AuthResponse>;
  loginWithMfa: (mfaToken: string, code: string) => Promise<AuthResponse>;
  loginWithPasskey: () => Promise<PasskeySignInResult>;
  register: (username: string, password: string, isAdmin?: boolean) => Promise<boolean>;
  logout: () => Promise<void>;
}>({
  auth: initialState,
  login: async () => ({ success: false }),
  loginWithMfa: async () => ({ success: false }),
  loginWithPasskey: async () => ({ success: false }),
  register: async () => false,
  logout: async () => {},
});

// Auth provider component
export const AuthProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
  const [auth, setAuth] = useState<AuthState>(initialState);

  const betterAuth = useRef<Awaited<ReturnType<typeof getPublicConfig>>['betterAuth']>(undefined);

  // Load user if token exists
  useEffect(() => {
    const loadUser = async () => {
      // First check if authentication should be skipped
      const config = await getPublicConfig();
      betterAuth.current = config.betterAuth;
      const { skipAuth, permissions } = config;

      if (skipAuth) {
        // If authentication is disabled, set user as authenticated with a dummy user
        setAuth({
          isAuthenticated: true,
          loading: false,
          user: {
            username: 'guest',
            isAdmin: true,
            permissions,
          },
          error: null,
        });
        return;
      }

      // Normal authentication flow
      const token = authService.getToken();

      if (!token) {
        const betterAuthResponse = await authService.getBetterAuthUser();
        if (betterAuthResponse.success && betterAuthResponse.user) {
          setAuth({
            isAuthenticated: true,
            loading: false,
            user: betterAuthResponse.user,
            error: null,
          });
          return;
        }

        setAuth({
          ...initialState,
          loading: false,
        });
        return;
      }

      try {
        const response = await authService.getCurrentUser();

        if (response.success && response.user) {
          setAuth({
            isAuthenticated: true,
            loading: false,
            user: response.user,
            error: null,
          });
        } else {
          authService.removeToken();
          const betterAuthResponse = await authService.getBetterAuthUser();
          if (betterAuthResponse.success && betterAuthResponse.user) {
            setAuth({
              isAuthenticated: true,
              loading: false,
              user: betterAuthResponse.user,
              error: null,
            });
          } else {
            setAuth({
              ...initialState,
              loading: false,
            });
          }
        }
      } catch (error) {
        authService.removeToken();
        const betterAuthResponse = await authService.getBetterAuthUser();
        if (betterAuthResponse.success && betterAuthResponse.user) {
          setAuth({
            isAuthenticated: true,
            loading: false,
            user: betterAuthResponse.user,
            error: null,
          });
        } else {
          setAuth({
            ...initialState,
            loading: false,
          });
        }
      }
    };

    loadUser();
  }, []);

  // Login function
  const login = async (
    username: string,
    password: string,
    extra?: { captchaId?: string; captchaCode?: string },
  ): Promise<AuthResponse> => {
    try {
      const response = await authService.login({ username, password, ...extra });

      if (response.success && response.token && response.user) {
        setAuth({
          isAuthenticated: true,
          loading: false,
          user: response.user,
          error: null,
        });
        return {
          ...response,
          success: true,
          isUsingDefaultPassword: response.isUsingDefaultPassword,
        };
      }

      // Password step passed but TOTP MFA is required to finish signing in.
      // This is not an authentication failure, so surface the mfa fields.
      if (response.success && response.mfaRequired) {
        setAuth({ ...initialState, loading: false, error: null });
        return response;
      }

      setAuth({
        ...initialState,
        loading: false,
        error: response.message || 'Authentication failed',
      });
      return {
        ...response,
        success: false,
        message: response.message || 'Authentication failed',
      };
    } catch (error) {
      setAuth({
        ...initialState,
        loading: false,
        error: 'Authentication failed',
      });
      return { success: false, message: error instanceof Error ? error.message : undefined };
    }
  };

  // Complete the second login step (TOTP) and mark the session authenticated.
  // Without this the token would be stored but the app would still believe the
  // user is signed out, bouncing them back to the login page.
  const loginWithMfa = async (mfaToken: string, code: string): Promise<AuthResponse> => {
    try {
      const response = await authService.verifyLoginMfa(mfaToken, code);

      if (response.success && response.user) {
        setAuth({
          isAuthenticated: true,
          loading: false,
          user: response.user,
          error: null,
        });
        return response;
      }

      return {
        ...response,
        success: false,
        message: response.message || 'MFA verification failed',
      };
    } catch (error) {
      return { success: false, message: error instanceof Error ? error.message : undefined };
    }
  };

  // Passkey login function. A dismissed browser prompt leaves the auth state untouched.
  const loginWithPasskey = async (): Promise<PasskeySignInResult> => {
    const result = await signInWithPasskey();
    if (result.success && result.user) {
      setAuth({
        isAuthenticated: true,
        loading: false,
        user: result.user,
        error: null,
      });
    }
    return result;
  };

  // Register function
  const register = async (
    username: string,
    password: string,
    isAdmin = false,
  ): Promise<boolean> => {
    try {
      const response = await authService.register({ username, password, isAdmin });

      if (response.success && response.token && response.user) {
        setAuth({
          isAuthenticated: true,
          loading: false,
          user: response.user,
          error: null,
        });
        return true;
      } else {
        setAuth({
          ...initialState,
          loading: false,
          error: response.message || 'Registration failed',
        });
        return false;
      }
    } catch (error) {
      setAuth({
        ...initialState,
        loading: false,
        error: 'Registration failed',
      });
      return false;
    }
  };

  // Logout function
  const logout = async (): Promise<void> => {
    await authService.logout(betterAuth.current ?? (await getPublicConfig()).betterAuth);
    setAuth({
      ...initialState,
      loading: false,
    });
  };

  return (
    <AuthContext.Provider value={{ auth, login, loginWithMfa, loginWithPasskey, register, logout }}>
      {children}
    </AuthContext.Provider>
  );
};

// Custom hook to use auth context
export const useAuth = () => useContext(AuthContext);
