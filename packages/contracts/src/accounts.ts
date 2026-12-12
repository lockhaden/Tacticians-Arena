import { z } from 'zod';
import { RIOT_PLATFORMS } from './constants.js';

export { RIOT_PLATFORMS, profileIconUrl } from './constants.js';

export const riotPlatformSchema = z.enum(RIOT_PLATFORMS);
export type RiotPlatform = z.infer<typeof riotPlatformSchema>;

export const ROLES = ['PLAYER', 'ORGANIZER', 'ADMIN'] as const;
export const roleSchema = z.enum(ROLES);
export type Role = z.infer<typeof roleSchema>;

/** Usernames that could be mistaken for staff or system accounts. */
export const RESERVED_USERNAMES = [
  'admin',
  'administrator',
  'moderator',
  'mod',
  'staff',
  'support',
  'system',
  'root',
  'riot',
  'riotgames',
  'tacticiansarena',
  'tacticians_arena',
  'organizer',
  'me',
  'null',
  'undefined',
] as const;

export const emailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .max(254)
  .pipe(z.email({ message: 'Enter a valid email address.' }));

export const usernameSchema = z
  .string()
  .trim()
  .min(3, 'Usernames are 3 to 20 characters.')
  .max(20, 'Usernames are 3 to 20 characters.')
  .regex(/^[A-Za-z0-9_]+$/, 'Use letters, numbers and underscores only.')
  .refine((name) => !(RESERVED_USERNAMES as readonly string[]).includes(name.toLowerCase()), {
    message: 'This username is reserved.',
  });

/** argon2 hashes any length, but very long inputs are a cheap way to burn CPU. */
export const passwordSchema = z
  .string()
  .min(10, 'Passwords need at least 10 characters.')
  .max(128, 'Passwords can be at most 128 characters.');

export const countrySchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z]{2}$/, 'Use a two-letter country code, for example BG.');

/** Opaque tokens from emailed links: 32 random bytes, base64url. */
export const emailTokenSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/, 'This link is not valid.');

export const registerRequestSchema = z.object({
  email: emailSchema,
  username: usernameSchema,
  password: passwordSchema,
  acceptTerms: z.literal(true, { message: 'You need to accept the terms to sign up.' }),
  /** Needed while sign-up is invite-only (GET /v1/config). */
  inviteCode: z.string().trim().max(64).optional(),
});
export type RegisterRequest = z.infer<typeof registerRequestSchema>;

/** POST /v1/auth/google/complete: finishes a Google sign-up after the Google step. */
export const googleSignupRequestSchema = z.object({
  username: usernameSchema,
  acceptTerms: z.literal(true, { message: 'You need to accept the terms to sign up.' }),
  /** Needed while sign-up is invite-only (GET /v1/config). */
  inviteCode: z.string().trim().max(64).optional(),
});
export type GoogleSignupRequest = z.infer<typeof googleSignupRequestSchema>;

/** GET /v1/auth/google/pending: the Google sign-up waiting for a username. */
export const pendingGoogleSignupSchema = z.object({ email: z.string() });
export type PendingGoogleSignup = z.infer<typeof pendingGoogleSignupSchema>;

/**
 * Codes the Google sign-in redirects back to /login?error= with. The web app
 * turns them into messages.
 */
export const GOOGLE_SIGN_IN_ERRORS = [
  'google_off',
  'google_cancelled',
  'google_failed',
  'google_email_unverified',
  'google_account_mismatch',
] as const;
export type GoogleSignInError = (typeof GOOGLE_SIGN_IN_ERRORS)[number];

export const loginRequestSchema = z.object({
  email: emailSchema,
  // No length rules on login: old passwords stay valid if the rules change.
  password: z.string().min(1).max(1024),
});
export type LoginRequest = z.infer<typeof loginRequestSchema>;

export const verifyEmailRequestSchema = z.object({ token: emailTokenSchema });
export type VerifyEmailRequest = z.infer<typeof verifyEmailRequestSchema>;

export const forgotPasswordRequestSchema = z.object({ email: emailSchema });
export type ForgotPasswordRequest = z.infer<typeof forgotPasswordRequestSchema>;

export const resetPasswordRequestSchema = z.object({
  token: emailTokenSchema,
  password: passwordSchema,
});
export type ResetPasswordRequest = z.infer<typeof resetPasswordRequestSchema>;

export const changePasswordRequestSchema = z.object({
  currentPassword: z.string().min(1).max(1024),
  newPassword: passwordSchema,
});
export type ChangePasswordRequest = z.infer<typeof changePasswordRequestSchema>;

export const updateProfileRequestSchema = z
  .object({
    username: usernameSchema,
    country: countrySchema.nullable(),
    bio: z.string().trim().max(280).nullable(),
  })
  .partial();
export type UpdateProfileRequest = z.infer<typeof updateProfileRequestSchema>;

/**
 * The key two Riot IDs are compared by. Unicode NFC first, so the same name
 * typed with a precomposed letter (é) or a letter plus accent (e + ´) matches,
 * then lowercase, as Riot IDs are case-insensitive.
 */
export function normalizeRiotId(gameName: string, tagLine: string): string {
  return `${gameName}#${tagLine}`.normalize('NFC').toLowerCase();
}

/** Riot IDs: game name 3 to 16 characters, tag line 3 to 5 letters or digits. */
export const riotAccountRequestSchema = z.object({
  gameName: z
    .string()
    .trim()
    .transform((name) => name.normalize('NFC'))
    .pipe(z.string().min(3).max(16)),
  tagLine: z
    .string()
    .trim()
    .transform((tag) => tag.replace(/^#/, '').normalize('NFC'))
    .pipe(z.string().regex(/^[\p{L}\p{N}]{3,5}$/u, 'Tag lines are 3 to 5 letters or digits.')),
  platform: riotPlatformSchema,
});
export type RiotAccountRequest = z.infer<typeof riotAccountRequestSchema>;

/**
 * Icons a player may be asked to switch to for the Riot ID check: the
 * starter icons 0 to 28, which every League and TFT account owns.
 */
export const VERIFICATION_ICON_IDS: readonly number[] = Array.from({ length: 29 }, (_, i) => i);

/** How long a player has to switch icons once a check starts. */
export const RIOT_ICON_CHECK_MINUTES = 10;

export const riotIconCheckSchema = z.object({
  iconId: z.number().int(),
  expiresAt: z.string(),
});
export type RiotIconCheck = z.infer<typeof riotIconCheckSchema>;

export const riotAccountSchema = z.object({
  gameName: z.string(),
  tagLine: z.string(),
  platform: riotPlatformSchema,
  verified: z.boolean(),
  verificationMethod: z.enum(['ICON', 'ADMIN', 'RSO']).nullable(),
  /** An icon check that is waiting for the player to switch icons. */
  pendingCheck: riotIconCheckSchema.nullable(),
});
export type RiotAccount = z.infer<typeof riotAccountSchema>;

/** The signed-in user, as returned by GET /v1/me. */
export const meResponseSchema = z.object({
  id: z.string(),
  email: z.string(),
  emailVerified: z.boolean(),
  username: z.string(),
  roles: z.array(roleSchema),
  country: z.string().nullable(),
  bio: z.string().nullable(),
  hasPassword: z.boolean(),
  riotAccount: riotAccountSchema.nullable(),
  createdAt: z.string(),
});
export type MeResponse = z.infer<typeof meResponseSchema>;

/** Error body for every non-2xx response. */
export const errorResponseSchema = z.object({
  statusCode: z.number(),
  code: z.string(),
  message: z.string(),
  fieldErrors: z.record(z.string(), z.array(z.string())).optional(),
});
export type ErrorResponse = z.infer<typeof errorResponseSchema>;

/** Plain acknowledgement for actions that return no data. */
export const okResponseSchema = z.object({ ok: z.literal(true) });
export type OkResponse = z.infer<typeof okResponseSchema>;

/** Accounts with a password must confirm it to delete themselves. */
export const deleteAccountRequestSchema = z.object({
  password: z.string().max(1024).optional(),
});
export type DeleteAccountRequest = z.infer<typeof deleteAccountRequestSchema>;

/** How Riot last answered with the app's API key. */
export const RIOT_KEY_STATES = ['ok', 'rejected', 'rate_limited'] as const;
export type RiotKeyState = (typeof RIOT_KEY_STATES)[number];

/** Response of GET /v1/admin/riot-status. */
export const riotStatusResponseSchema = z.object({
  /** False when no RIOT_API_KEY is set. */
  configured: z.boolean(),
  /** Null until the first Riot call since the API started. */
  state: z.enum(RIOT_KEY_STATES).nullable(),
  at: z.string().nullable(),
});
export type RiotStatusResponse = z.infer<typeof riotStatusResponseSchema>;
