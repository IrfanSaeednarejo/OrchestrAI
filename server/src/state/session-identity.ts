// src/state/session-identity.ts
// Phase 24 (Stabilization) Step 1a: Pure helper resolving session identity for graph turns.
// Bearer users receive LIGHTLY_VERIFIED with verificationMethod: 'session'.
// Guests and x-user-id callers receive UNVERIFIED.
// An existing VERIFIED identity is preserved only if verifiedAt is within 15-minute TTL.
// This helper NEVER emits a new VERIFIED identity.

import type { IdentityState } from './conversation-state.js';

export const VERIFIED_TTL_MS = 15 * 60 * 1000; // 15 minutes
export const USER_VERIFIED_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours (cross-conversation OTP cache)

export type AuthMethod = 'bearer' | 'x-user-id' | 'guest';

export function resolveSessionIdentity(
  authMethod: AuthMethod | undefined,
  currentIdentity: IdentityState | null | undefined,
  now: Date = new Date(),
  userVerifiedAt?: string | null,
): IdentityState {
  // If already VERIFIED in checkpoint, check TTL
  if (currentIdentity?.status === 'VERIFIED') {
    if (currentIdentity.verifiedAt) {
      const verifiedTimestamp = new Date(currentIdentity.verifiedAt).getTime();
      if (!Number.isNaN(verifiedTimestamp) && now.getTime() - verifiedTimestamp < VERIFIED_TTL_MS) {
        return currentIdentity;
      }
    }
    // Expired VERIFIED drops to LIGHTLY_VERIFIED for bearer, or UNVERIFIED otherwise
    if (authMethod === 'bearer') {
      return {
        status: 'LIGHTLY_VERIFIED',
        verificationMethod: 'session',
        verifiedAt: now.toISOString(),
      };
    }
    return {
      status: 'UNVERIFIED',
      verificationMethod: null,
      verifiedAt: null,
    };
  }

  // Restore cross-conversation OTP verification for authenticated Bearer users (within 24h)
  if (authMethod === 'bearer' && userVerifiedAt) {
    const otpTs = new Date(userVerifiedAt).getTime();
    if (!Number.isNaN(otpTs) && now.getTime() - otpTs < USER_VERIFIED_TTL_MS) {
      return {
        status: 'VERIFIED',
        verificationMethod: 'email_otp',
        verifiedAt: userVerifiedAt,
      };
    }
  }

  // Bearer users -> LIGHTLY_VERIFIED / session
  if (authMethod === 'bearer') {
    return {
      status: 'LIGHTLY_VERIFIED',
      verificationMethod: 'session',
      verifiedAt: now.toISOString(),
    };
  }

  // Guest / x-user-id / undefined -> UNVERIFIED
  return {
    status: 'UNVERIFIED',
    verificationMethod: null,
    verifiedAt: null,
  };
}

