export type AuthStatus =
  | 'loading'
  | 'unauthenticated'
  | 'authenticated_admin'
  | 'authenticated_non_admin'
  | 'error';

export interface AuthUser {
  id: string;
  email: string;
  appMetadata?: Record<string, any>;
  userMetadata?: Record<string, any>;
  createdAt?: string;
}

export interface AuthSession {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  user: AuthUser;
}

export interface AdminProfile {
  userId: string;
  email?: string;
  role: 'auction_admin' | 'super_admin';
  notes?: string;
  grantedAt?: string;
}

export interface LoginResult {
  success: boolean;
  error?: string;
  isAdmin?: boolean;
}
