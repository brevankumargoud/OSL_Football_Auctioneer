export type AuthStatus =
  | 'loading'
  | 'unauthenticated'
  | 'authenticated_admin'
  | 'authenticated_captain'
  | 'authenticated_non_admin'
  | 'error';

export type AuthRole = 'admin' | 'captain';

export interface CaptainProfile {
  userId: string;
  teamId: string;
  teamName: string;
  captainName: string;
  email: string;
}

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
  isCaptain?: boolean;
  captainProfile?: CaptainProfile | null;
}
