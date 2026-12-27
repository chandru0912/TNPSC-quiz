import crypto from 'crypto';
import path from 'path';
import { Readable } from 'stream';
import dotenv from 'dotenv';
import { google } from 'googleapis';
import type { OAuth2Client } from 'google-auth-library';
import pool from '../db';

// Load backend/.env first so local Drive OAuth config is never shadowed by root .env.local
dotenv.config({ path: path.resolve(__dirname, '../.env') });
dotenv.config({ path: path.resolve(process.cwd(), 'backend', '.env') });
dotenv.config({ path: path.resolve(__dirname, '../../backend/.env') });
dotenv.config();

export const LOCAL_BACKEND_URL = 'http://localhost:5000';
export const PRODUCTION_BACKEND_URL = 'https://tnpsc-quiz-lval.vercel.app';
export const DEFAULT_LOCAL_FRONTEND_URL = 'http://localhost:5173';
export const DEFAULT_TEXTBOOKS_FOLDER_NAME = 'TNPSC Study Hub Textbooks';

// Least-privilege scopes: openid/email/profile for admin identity & allowlist verification,
// plus drive.readonly to discover folders, read PDF metadata, and stream published PDFs.
export const DRIVE_OAUTH_SCOPES = [
  'openid',
  'email',
  'profile',
  'https://www.googleapis.com/auth/drive.readonly',
] as const;

export type DriveUiStatus =
  | 'NOT_CONNECTED'
  | 'DISCONNECTED'
  | 'CONNECTING'
  | 'CONNECTED'
  | 'VERIFIED'
  | 'TOKEN_EXPIRED'
  | 'REAUTHORIZATION_REQUIRED'
  | 'REFRESH_FAILED'
  | 'DRIVE_PERMISSION_ERROR'
  | 'QUOTA_EXCEEDED'
  | 'DRIVE_API_UNAVAILABLE'
  | 'CONNECTION_FAILED';

export type ReviewStatus =
  | 'DISCOVERED'
  | 'SYNCED'
  | 'NEEDS_REVIEW'
  | 'PENDING_REVIEW'
  | 'APPROVED'
  | 'REJECTED';

export type PublicationStatus =
  | 'PENDING_REVIEW'
  | 'PUBLISHED'
  | 'UNPUBLISHED'
  | 'REJECTED'
  | 'UNAVAILABLE';

export interface DriveOAuthConfigValidation {
  valid: boolean;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  errors: string[];
  environment: 'production' | 'development';
}

export interface DriveConnectionSummary {
  status: DriveUiStatus;
  oauthStatus: DriveUiStatus;
  connected: boolean;
  driveConnected: boolean;
  driveApiVerified: boolean;
  countsVisible: boolean;
  verified: boolean;
  oauthRequired: boolean;
  configured: boolean;
  accountEmail: string | null;
  accountId: string | null;
  accountName: string | null;
  disconnectedMessage: string | null;
  adminId: number | null;
  adminUsername: string | null;
  oauthVerified: boolean;
  driveApiAccessible: boolean;
  tokenStatus: 'VALID' | 'EXPIRED' | 'REVOKED' | 'MISSING';
  folderAccessible: boolean;
  folderId: string | null;
  folderName: string;
  redirectUri: string;
  scopes: readonly string[];
  connectedAt: string | null;
  lastVerifiedAt: string | null;
  lastSyncAt: string | null;
  lastSuccessfulSyncAt: string | null;
  lastPdfTestAt: string | null;
  liveDriveScannedAt: string | null;
  liveDrivePdfCount: number;
  liveDrivePdfCountAvailable: boolean;
  liveDriveStorageBytes: number | null;
  accessiblePdfsCount: number;
  inaccessiblePdfsCount: number;
  accessibleFilesCount: number;
  inaccessibleFilesCount: number;
  lastError: string | null;
  cachedMetadata: {
    totalRecords: number;
    publishedRecords: number;
    pendingReviewRecords: number;
    approvedRecords: number;
    rejectedRecords: number;
    unavailableRecords: number;
    cachedStorageBytes: number;
  };
  counts: {
    drivePdfsDiscovered: number;
    synchronizedBooks: number;
    pendingReview: number;
    approved: number;
    publishedTextbooks: number;
    rejected: number;
    failedSync: number;
    unavailableFiles: number;
  };
  verifiedCounts: {
    actualDrivePdfCount: number;
    validMetadataCount: number;
    pendingReviewCount: number;
    publishedCount: number;
    duplicateFilesCount: number;
    missingDriveFilesCount: number;
    invalidPdfCount: number;
    standardsCoveredCount: number;
  };
}

export interface DriveSyncResult {
  logId: number;
  status: 'SYNC_COMPLETED' | 'SYNC_FAILED';
  accountEmail?: string | null;
  folderId: string;
  folderName: string;
  discoveredCount: number;
  insertedCount: number;
  updatedCount: number;
  unchangedCount: number;
  duplicateCount: number;
  invalidPdfCount: number;
  missingCount: number;
  failedCount: number;
  errors: string[];
}

export interface DriveTextbookRow {
  id: number;
  groupId: string;
  bookName: string;
  standard: number;
  term: string | null;
  volume: string | null;
  subject: string;
  medium: 'Tamil' | 'English';
  unit: number | null;
  fileName: string;
  mimeType: string;
  fileSize: number;
  googleDriveFileId: string;
  googleDriveParentFolderId: string | null;
  driveFolderPath: string | null;
  driveModifiedTime: string | null;
  driveAvailable: boolean;
  reviewStatus: ReviewStatus;
  publicationStatus: PublicationStatus;
  publishedAt: string | null;
  publishedBy: string | null;
  lastSyncedAt: string | null;
  downloadCount: number;
}

export interface DiscoveredDrivePdf {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  modifiedTime: string | null;
  parentFolderId: string | null;
  folderSegments: string[];
}

export function cleanEnvValue(raw?: string | null): string {
  if (!raw || typeof raw !== 'string') return '';
  return raw
    .trim()
    .replace(/^["']+|["']+$/g, '')
    .replace(/[\r\n\t]/g, '')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .trim();
}

export function isProductionRuntime(): boolean {
  return process.env.NODE_ENV === 'production' || Boolean(process.env.VERCEL);
}

/**
 * Resolves the canonical server-side OAuth redirect URI.
 * Never accepts arbitrary frontend-supplied redirect URIs and never emits localhost in production.
 */
export function resolveCanonicalRedirectUri(reqHostHint?: string): string {
  const normalize = (v: string) => cleanEnvValue(v).replace(/\/+$/, '');
  const configured = normalize(process.env.GOOGLE_DRIVE_REDIRECT_URI || process.env.GOOGLE_REDIRECT_URI || '');
  const prod = isProductionRuntime();

  if (!prod) {
    if (
      configured &&
      /^http:\/\/(localhost|127\.0\.0\.1):5000\/api\/drive\/oauth\/callback$/i.test(configured)
    ) {
      return configured;
    }
    return `${LOCAL_BACKEND_URL}/api/drive/oauth/callback`;
  }

  if (configured && /^https:\/\/[^/]+\/api\/drive\/oauth\/callback$/i.test(configured) && !configured.includes('localhost')) {
    return configured;
  }
  const backendUrl = normalize(process.env.BACKEND_URL || '');
  if (backendUrl && /^https:\/\//i.test(backendUrl) && !backendUrl.includes('localhost')) {
    return `${backendUrl}/api/drive/oauth/callback`;
  }
  const cleanHost = cleanEnvValue(reqHostHint);
  if (cleanHost && !cleanHost.includes('localhost') && !cleanHost.includes('127.0.0.1')) {
    return `https://${cleanHost}/api/drive/oauth/callback`;
  }
  return `${PRODUCTION_BACKEND_URL}/api/drive/oauth/callback`;
}

export function validateDriveOAuthConfig(reqHostHint?: string): DriveOAuthConfigValidation {
  // Admin Drive uses its own OAuth client only; never fall back to the student login client.
  const clientId = cleanEnvValue(process.env.GOOGLE_DRIVE_CLIENT_ID);
  const clientSecret = cleanEnvValue(process.env.GOOGLE_DRIVE_CLIENT_SECRET);
  const redirectUri = resolveCanonicalRedirectUri(reqHostHint);
  const prod = isProductionRuntime();
  const errors: string[] = [];

  if (!clientId || !clientId.endsWith('.apps.googleusercontent.com')) {
    errors.push('GOOGLE_DRIVE_CLIENT_ID is missing or malformed. Set the dedicated admin Drive OAuth client; the student GOOGLE_CLIENT_ID is not used for Drive.');
  }
  if (!clientSecret || clientSecret.includes('your_') || clientSecret.includes('YOUR_')) {
    errors.push('GOOGLE_DRIVE_CLIENT_SECRET is missing or set to a placeholder. Set the dedicated admin Drive OAuth client secret.');
  }
  if (!redirectUri || !/\/api\/drive\/oauth\/callback$/i.test(redirectUri)) {
    errors.push('GOOGLE_REDIRECT_URI must end with /api/drive/oauth/callback.');
  }
  if (prod && redirectUri.includes('localhost')) {
    errors.push('Production GOOGLE_REDIRECT_URI must not point to localhost.');
  }

  return {
    valid: errors.length === 0,
    clientId,
    clientSecret,
    redirectUri,
    errors,
    environment: prod ? 'production' : 'development',
  };
}

export function resolveSafeFrontendOrigin(candidateOrigin?: string | null): string {
  const configured = cleanEnvValue(process.env.FRONTEND_URL).replace(/\/+$/, '');
  const allowedOrigins = new Set<string>([
    DEFAULT_LOCAL_FRONTEND_URL,
    'http://127.0.0.1:5173',
    PRODUCTION_BACKEND_URL,
  ]);
  if (configured && /^https?:\/\//i.test(configured)) {
    allowedOrigins.add(configured);
  }
  const extraCors = cleanEnvValue(process.env.ALLOWED_ORIGINS || process.env.CORS_ORIGINS);
  for (const part of extraCors.split(',').map((s) => s.trim().replace(/\/+$/, '')).filter(Boolean)) {
    if (/^https?:\/\//i.test(part)) allowedOrigins.add(part);
  }

  const candidate = cleanEnvValue(candidateOrigin).replace(/\/+$/, '');
  if (candidate) {
    try {
      const origin = new URL(candidate).origin;
      if (
        allowedOrigins.has(origin) ||
        /^https:\/\/[a-z0-9-]+(?:-[a-z0-9-]+)*\.vercel\.app$/i.test(origin) ||
        (!isProductionRuntime() && /^http:\/\/(localhost|127\.0\.0\.1):\d+$/i.test(origin))
      ) {
        return origin;
      }
    } catch {
      // ignore invalid URL
    }
  }

  if (configured && /^https?:\/\//i.test(configured)) {
    return configured;
  }
  return isProductionRuntime() ? PRODUCTION_BACKEND_URL : DEFAULT_LOCAL_FRONTEND_URL;
}

interface EncryptionKeyCandidate {
  source: string;
  key: Buffer;
  isDedicatedPrimary: boolean;
}

function deriveAes256Key(raw: string): Buffer {
  return crypto.createHash('sha256').update(raw).digest();
}

function getEncryptionKey(): Buffer {
  const raw =
    cleanEnvValue(process.env.GOOGLE_TOKEN_ENCRYPTION_KEY) ||
    cleanEnvValue(process.env.ADMIN_JWT_SECRET) ||
    'tnpsc_study_hub_drive_oauth_fallback_key_2026';
  return deriveAes256Key(raw);
}

/**
 * Ordered key ring for backward-compatible token decryption across deployments
 * and environment key rotations (never logs or exposes raw key material).
 */
function getDecryptionKeyRing(): EncryptionKeyCandidate[] {
  const candidates: Array<{ source: string; raw: string; isDedicatedPrimary: boolean }> = [];
  const dedicated = cleanEnvValue(process.env.GOOGLE_TOKEN_ENCRYPTION_KEY);
  const previous = cleanEnvValue(process.env.GOOGLE_TOKEN_ENCRYPTION_KEY_PREVIOUS);
  const adminSecret = cleanEnvValue(process.env.ADMIN_JWT_SECRET);
  const jwtSecret = cleanEnvValue(process.env.JWT_SECRET);

  if (dedicated) candidates.push({ source: 'GOOGLE_TOKEN_ENCRYPTION_KEY', raw: dedicated, isDedicatedPrimary: true });
  if (previous) candidates.push({ source: 'GOOGLE_TOKEN_ENCRYPTION_KEY_PREVIOUS', raw: previous, isDedicatedPrimary: false });
  if (adminSecret) candidates.push({ source: 'ADMIN_JWT_SECRET', raw: adminSecret, isDedicatedPrimary: false });
  if (jwtSecret) candidates.push({ source: 'JWT_SECRET', raw: jwtSecret, isDedicatedPrimary: false });
  // Legacy compatibility keys used by earlier deployments when GOOGLE_TOKEN_ENCRYPTION_KEY was unset
  candidates.push({
    source: 'legacy_drive_oauth_fallback',
    raw: 'tnpsc_study_hub_drive_oauth_fallback_key_2026',
    isDedicatedPrimary: false,
  });
  candidates.push({
    source: 'legacy_admin_jwt_fallback',
    raw: 'tnpsc_quiz_admin_jwt_secret_key_2026',
    isDedicatedPrimary: false,
  });

  const seen = new Set<string>();
  const ring: EncryptionKeyCandidate[] = [];
  for (const item of candidates) {
    if (!item.raw || seen.has(item.raw)) continue;
    seen.add(item.raw);
    ring.push({
      source: item.source,
      key: deriveAes256Key(item.raw),
      isDedicatedPrimary: item.isDedicatedPrimary,
    });
  }
  return ring;
}

export function encryptTokenValue(
  plaintext: string,
  overrideKey?: Buffer
): { ciphertext: string; iv: string; authTag: string } {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', overrideKey || getEncryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return {
    ciphertext: encrypted.toString('base64'),
    iv: iv.toString('base64'),
    authTag: authTag.toString('base64'),
  };
}

export function decryptTokenValueWithKeyInfo(
  ciphertext: string,
  ivB64: string,
  authTagB64: string
): { plaintext: string; matchedKey: Buffer; keySource: string; isDedicatedPrimary: boolean } {
  const ring = getDecryptionKeyRing();
  const iv = Buffer.from(ivB64, 'base64');
  const authTag = Buffer.from(authTagB64, 'base64');
  const data = Buffer.from(ciphertext, 'base64');

  let lastErr: unknown = null;
  for (const candidate of ring) {
    try {
      const decipher = crypto.createDecipheriv('aes-256-gcm', candidate.key, iv);
      decipher.setAuthTag(authTag);
      const decrypted = Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
      if (decrypted) {
        return {
          plaintext: decrypted,
          matchedKey: candidate.key,
          keySource: candidate.source,
          isDedicatedPrimary: candidate.isDedicatedPrimary,
        };
      }
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr || new Error('Token decryption failed across all configured keys.');
}

export function decryptTokenValue(ciphertext: string, ivB64: string, authTagB64: string): string {
  return decryptTokenValueWithKeyInfo(ciphertext, ivB64, authTagB64).plaintext;
}

function getStateSigningSecret(): string {
  return cleanEnvValue(process.env.ADMIN_JWT_SECRET) || 'tnpsc_quiz_admin_jwt_secret_key_2026';
}

export interface OAuthStatePayload {
  adminId: number | null;
  adminUsername: string;
  frontendOrigin: string;
  redirectUri: string;
  timestamp: number;
  nonce: string;
}

export function generateSignedOAuthState(params: {
  adminId: number | null;
  adminUsername: string;
  frontendOrigin: string;
  redirectUri: string;
}): string {
  const payload: OAuthStatePayload = {
    adminId: params.adminId,
    adminUsername: params.adminUsername,
    frontendOrigin: resolveSafeFrontendOrigin(params.frontendOrigin),
    redirectUri: params.redirectUri,
    timestamp: Date.now(),
    nonce: crypto.randomBytes(16).toString('hex'),
  };
  const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto.createHmac('sha256', getStateSigningSecret()).update(encoded).digest('hex');
  return `${encoded}.${sig}`;
}

export function verifySignedOAuthState(state: string): { valid: boolean; payload?: OAuthStatePayload; error?: string } {
  if (!state || typeof state !== 'string') {
    return { valid: false, error: 'Missing OAuth state parameter.' };
  }
  const parts = state.split('.');
  if (parts.length !== 2) {
    return { valid: false, error: 'Malformed OAuth state parameter.' };
  }
  const [encoded, sig] = parts;
  const expected = crypto.createHmac('sha256', getStateSigningSecret()).update(encoded).digest('hex');
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expected);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return { valid: false, error: 'Invalid OAuth state signature (CSRF check failed).' };
  }
  try {
    const payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as OAuthStatePayload;
    if (!payload.timestamp || Date.now() - payload.timestamp > 15 * 60 * 1000) {
      return { valid: false, error: 'OAuth state expired. Please retry connecting Google Drive.' };
    }
    return { valid: true, payload };
  } catch {
    return { valid: false, error: 'Failed to decode OAuth state payload.' };
  }
}

export function isAllowedAdminGoogleEmail(email: string): boolean {
  const normalized = cleanEnvValue(email).toLowerCase();
  if (!normalized || !normalized.includes('@')) return false;
  const allowlistRaw = cleanEnvValue(process.env.GOOGLE_DRIVE_ALLOWED_EMAILS);
  if (!allowlistRaw) return true;
  const allowed = allowlistRaw
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
  return allowed.includes(normalized);
}

let driveSchemaReady = false;

/**
 * Idempotently creates Drive OAuth connection, sync logs, and metadata-only textbook columns.
 * Never drops tables, never deletes existing textbook data, and never stores PDF binaries in PostgreSQL.
 */
export async function ensureDriveOAuthSchema(): Promise<void> {
  if (driveSchemaReady) return;

  await pool.query(`
    CREATE TABLE IF NOT EXISTS google_drive_connections (
      id SERIAL PRIMARY KEY,
      admin_id INTEGER,
      admin_username VARCHAR(150) NOT NULL,
      account_email VARCHAR(255) NOT NULL,
      account_name VARCHAR(255),
      encrypted_refresh_token TEXT NOT NULL,
      refresh_token_iv VARCHAR(64) NOT NULL,
      refresh_token_auth_tag VARCHAR(64) NOT NULL,
      encrypted_access_token TEXT,
      access_token_iv VARCHAR(64),
      access_token_auth_tag VARCHAR(64),
      token_expiry BIGINT,
      scope TEXT,
      folder_id VARCHAR(255),
      folder_name VARCHAR(255) DEFAULT 'TNPSC Study Hub Textbooks',
      connection_status VARCHAR(40) NOT NULL DEFAULT 'CONNECTED',
      drive_api_accessible BOOLEAN DEFAULT false,
      folder_accessible BOOLEAN DEFAULT false,
      last_verified_at TIMESTAMP WITH TIME ZONE,
      last_error TEXT,
      connected_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
    );

    ALTER TABLE google_drive_connections ADD COLUMN IF NOT EXISTS drive_api_accessible BOOLEAN DEFAULT false;
    ALTER TABLE google_drive_connections ADD COLUMN IF NOT EXISTS folder_accessible BOOLEAN DEFAULT false;
    ALTER TABLE google_drive_connections ADD COLUMN IF NOT EXISTS last_verified_at TIMESTAMP WITH TIME ZONE;
    ALTER TABLE google_drive_connections ADD COLUMN IF NOT EXISTS last_pdf_test_at TIMESTAMP WITH TIME ZONE;
    ALTER TABLE google_drive_connections ADD COLUMN IF NOT EXISTS accessible_pdfs_count INTEGER DEFAULT 0;
    ALTER TABLE google_drive_connections ADD COLUMN IF NOT EXISTS inaccessible_pdfs_count INTEGER DEFAULT 0;
    ALTER TABLE google_drive_connections ADD COLUMN IF NOT EXISTS last_audit_summary JSONB;
    ALTER TABLE google_drive_connections ADD COLUMN IF NOT EXISTS live_drive_pdf_count INTEGER;
    ALTER TABLE google_drive_connections ADD COLUMN IF NOT EXISTS live_drive_storage_bytes BIGINT;
    ALTER TABLE google_drive_connections ADD COLUMN IF NOT EXISTS live_drive_scanned_at TIMESTAMP WITH TIME ZONE;
    ALTER TABLE google_drive_connections ADD COLUMN IF NOT EXISTS account_id VARCHAR(255);
    ALTER TABLE google_drive_connections ADD COLUMN IF NOT EXISTS duplicate_files_count INTEGER DEFAULT 0;
    ALTER TABLE google_drive_connections ADD COLUMN IF NOT EXISTS invalid_pdf_count INTEGER DEFAULT 0;
    ALTER TABLE google_drive_connections ADD COLUMN IF NOT EXISTS missing_files_count INTEGER DEFAULT 0;

    CREATE TABLE IF NOT EXISTS google_drive_textbook_sync_logs (
      id SERIAL PRIMARY KEY,
      admin_id INTEGER,
      admin_username VARCHAR(150),
      account_email VARCHAR(320),
      account_id VARCHAR(255),
      folder_id VARCHAR(255),
      folder_name VARCHAR(255),
      status VARCHAR(40) NOT NULL DEFAULT 'SYNCING',
      discovered_count INTEGER NOT NULL DEFAULT 0,
      inserted_count INTEGER NOT NULL DEFAULT 0,
      updated_count INTEGER NOT NULL DEFAULT 0,
      unchanged_count INTEGER NOT NULL DEFAULT 0,
      duplicate_count INTEGER NOT NULL DEFAULT 0,
      invalid_pdf_count INTEGER NOT NULL DEFAULT 0,
      missing_count INTEGER NOT NULL DEFAULT 0,
      failed_count INTEGER NOT NULL DEFAULT 0,
      error_details TEXT,
      started_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
      completed_at TIMESTAMP WITH TIME ZONE
    );

    ALTER TABLE google_drive_textbook_sync_logs ADD COLUMN IF NOT EXISTS account_email VARCHAR(320);
    ALTER TABLE google_drive_textbook_sync_logs ADD COLUMN IF NOT EXISTS account_id VARCHAR(255);
    ALTER TABLE google_drive_textbook_sync_logs ADD COLUMN IF NOT EXISTS duplicate_count INTEGER DEFAULT 0;
    ALTER TABLE google_drive_textbook_sync_logs ADD COLUMN IF NOT EXISTS invalid_pdf_count INTEGER DEFAULT 0;

    ALTER TABLE textbooks ADD COLUMN IF NOT EXISTS google_drive_file_id VARCHAR(255);
    ALTER TABLE textbooks ADD COLUMN IF NOT EXISTS google_drive_parent_folder_id VARCHAR(255);
    ALTER TABLE textbooks ADD COLUMN IF NOT EXISTS drive_account_email VARCHAR(320);
    ALTER TABLE textbooks ADD COLUMN IF NOT EXISTS drive_account_id VARCHAR(255);
    ALTER TABLE textbooks ADD COLUMN IF NOT EXISTS is_invalid_pdf BOOLEAN DEFAULT false;
    ALTER TABLE textbooks ADD COLUMN IF NOT EXISTS cleanup_reason TEXT;
    ALTER TABLE textbooks ADD COLUMN IF NOT EXISTS archived_at TIMESTAMP WITH TIME ZONE;
    ALTER TABLE textbooks ADD COLUMN IF NOT EXISTS volume VARCHAR(50);
    ALTER TABLE textbooks ADD COLUMN IF NOT EXISTS file_name TEXT;
    ALTER TABLE textbooks ADD COLUMN IF NOT EXISTS mime_type VARCHAR(120) DEFAULT 'application/pdf';
    ALTER TABLE textbooks ADD COLUMN IF NOT EXISTS drive_modified_time TIMESTAMP WITH TIME ZONE;
    ALTER TABLE textbooks ADD COLUMN IF NOT EXISTS drive_folder_path TEXT;
    ALTER TABLE textbooks ADD COLUMN IF NOT EXISTS drive_available BOOLEAN DEFAULT true;
    ALTER TABLE textbooks ADD COLUMN IF NOT EXISTS review_status VARCHAR(40) DEFAULT 'PENDING_REVIEW';
    ALTER TABLE textbooks ADD COLUMN IF NOT EXISTS publication_status VARCHAR(40) DEFAULT 'PENDING_REVIEW';
    ALTER TABLE textbooks ADD COLUMN IF NOT EXISTS published_at TIMESTAMP WITH TIME ZONE;
    ALTER TABLE textbooks ADD COLUMN IF NOT EXISTS published_by VARCHAR(150);
    ALTER TABLE textbooks ADD COLUMN IF NOT EXISTS last_synced_at TIMESTAMP WITH TIME ZONE;
    ALTER TABLE textbooks ADD COLUMN IF NOT EXISTS download_count INTEGER DEFAULT 0;
    ALTER TABLE textbooks ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMP WITH TIME ZONE;
    ALTER TABLE textbooks ADD COLUMN IF NOT EXISTS deleted_by VARCHAR(150);

    CREATE TABLE IF NOT EXISTS google_drive_textbook_audit_logs (
      id SERIAL PRIMARY KEY,
      admin_username VARCHAR(150) NOT NULL,
      admin_role VARCHAR(50),
      action VARCHAR(60) NOT NULL,
      scope VARCHAR(40) NOT NULL,
      affected_count INTEGER NOT NULL DEFAULT 0,
      skipped_count INTEGER NOT NULL DEFAULT 0,
      failed_count INTEGER NOT NULL DEFAULT 0,
      details JSONB,
      created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
    );

    DROP INDEX IF EXISTS uq_textbooks_google_drive_file_id;
    DROP INDEX IF EXISTS idx_textbooks_drive_file_id_unique;
    CREATE UNIQUE INDEX IF NOT EXISTS uq_textbooks_account_drive_file_id
      ON textbooks (LOWER(COALESCE(drive_account_email, '')), google_drive_file_id)
      WHERE google_drive_file_id IS NOT NULL AND deleted_at IS NULL;
    CREATE INDEX IF NOT EXISTS idx_textbooks_drive_account_email
      ON textbooks (LOWER(drive_account_email))
      WHERE deleted_at IS NULL;
  `);

  driveSchemaReady = true;
}

export function createDriveOAuth2Client(redirectUri?: string): OAuth2Client {
  const cfg = validateDriveOAuthConfig();
  return new google.auth.OAuth2(cfg.clientId, cfg.clientSecret, redirectUri || cfg.redirectUri);
}

export function createDriveAuthorizationUrl(params: {
  adminId: number | null;
  adminUsername: string;
  frontendOrigin?: string;
  reqHostHint?: string;
}): { authUrl: string; redirectUri: string; state: string } {
  const cfg = validateDriveOAuthConfig(params.reqHostHint);
  if (!cfg.valid) {
    const err: any = new Error(`Google Drive OAuth configuration invalid: ${cfg.errors.join(' ')}`);
    err.statusCode = 500;
    throw err;
  }

  const safeFrontendOrigin = resolveSafeFrontendOrigin(params.frontendOrigin);
  const state = generateSignedOAuthState({
    adminId: params.adminId,
    adminUsername: params.adminUsername,
    frontendOrigin: safeFrontendOrigin,
    redirectUri: cfg.redirectUri,
  });

  const oauth2Client = createDriveOAuth2Client(cfg.redirectUri);
  const authUrl = oauth2Client.generateAuthUrl({
    access_type: 'offline',
    prompt: 'select_account consent',
    scope: [...DRIVE_OAUTH_SCOPES],
    state,
    include_granted_scopes: true,
  });

  return { authUrl, redirectUri: cfg.redirectUri, state };
}

export function extractGoogleProjectNumber(clientId?: string | null): string | null {
  const clean = cleanEnvValue(clientId);
  const match = clean.match(/^(\d+)-/);
  return match ? match[1] : null;
}

export function diagnoseDriveOAuthError(
  rawError: string,
  redirectUri: string
): {
  category: 'unapproved_test_user' | 'incorrect_oauth_client' | 'invalid_scope' | 'redirect_uri_mismatch' | 'token_revoked' | 'unknown';
  message: string;
} {
  const lower = String(rawError || '').toLowerCase();
  if (lower.includes('redirect_uri_mismatch')) {
    return {
      category: 'redirect_uri_mismatch',
      message: `redirect_uri_mismatch: Register exact URI "${redirectUri}" under Authorized redirect URIs in Google Cloud Console.`,
    };
  }
  if (lower.includes('access_denied')) {
    return {
      category: 'unapproved_test_user',
      message: '403 access_denied: Account denied or not listed under Google Auth Platform -> Audience -> Test users.',
    };
  }
  if (lower.includes('invalid_client')) {
    return {
      category: 'incorrect_oauth_client',
      message: 'Google OAuth client credentials rejected (invalid_client). Verify GOOGLE_DRIVE_CLIENT_ID and GOOGLE_DRIVE_CLIENT_SECRET.',
    };
  }
  if (lower.includes('invalid_scope')) {
    return {
      category: 'invalid_scope',
      message: 'Google rejected the requested OAuth scope (invalid_scope). Ensure Google Drive API is enabled.',
    };
  }
  if (lower.includes('invalid_grant')) {
    return {
      category: 'token_revoked',
      message: 'OAuth refresh token expired or revoked (invalid_grant). Please reconnect Google Drive.',
    };
  }
  return {
    category: 'unknown',
    message: rawError || 'Google Drive OAuth authorization failed.',
  };
}

export function mapGoogleOAuthErrorToDiagnostic(rawError: string, redirectUri: string): string {
  return diagnoseDriveOAuthError(rawError, redirectUri).message;
}

export async function runDriveOAuthDiagnostics(reqHostHint?: string) {
  const cfg = validateDriveOAuthConfig(reqHostHint);
  const projectNum = extractGoogleProjectNumber(cfg.clientId);
  let clientCredentialsStatus: 'valid_client_credentials' | 'invalid_client' | 'unconfigured' | 'error' = cfg.valid
    ? 'valid_client_credentials'
    : 'unconfigured';
  let redirectUriStatus: 'registered' | 'mismatch' | 'unknown' = 'unknown';
  let diagnosedBlocker = 'none';

  if (cfg.valid) {
    try {
      const tokenProbe = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          code: 'diagnostic_probe_invalid_code',
          client_id: cfg.clientId,
          client_secret: cfg.clientSecret,
          redirect_uri: cfg.redirectUri,
          grant_type: 'authorization_code',
        }),
        signal: AbortSignal.timeout(8000),
      });
      const data: any = await tokenProbe.json().catch(() => ({}));
      const errCode = String(data?.error || '').toLowerCase();
      if (errCode === 'invalid_client') {
        clientCredentialsStatus = 'invalid_client';
        diagnosedBlocker = 'invalid_client';
      } else if (errCode === 'redirect_uri_mismatch') {
        redirectUriStatus = 'mismatch';
        diagnosedBlocker = 'redirect_uri_mismatch';
      } else {
        clientCredentialsStatus = 'valid_client_credentials';
        redirectUriStatus = 'registered';
      }
    } catch {
      clientCredentialsStatus = 'error';
      diagnosedBlocker = 'network_error';
    }
  } else {
    diagnosedBlocker = cfg.errors[0] || 'unconfigured';
  }

  return {
    googleCloudProjectNumber: projectNum,
    clientCredentialsStatus,
    redirectUriStatus,
    scopeValid: DRIVE_OAUTH_SCOPES.includes('https://www.googleapis.com/auth/drive.readonly'),
    diagnosedBlocker,
    adminOnlyDriveAccess: true,
    redirectUri: cfg.redirectUri,
  };
}

export async function handleDriveOAuthCallback(params: {
  code: string;
  state: string;
  reqHostHint?: string;
  oauthClientFactory?: (redirectUri: string) => OAuth2Client;
}): Promise<{ email: string; name: string | null; frontendOrigin: string; verified: boolean }> {
  await ensureDriveOAuthSchema();

  const stateCheck = verifySignedOAuthState(params.state);
  if (!stateCheck.valid || !stateCheck.payload) {
    const err: any = new Error(stateCheck.error || 'Invalid OAuth state.');
    err.statusCode = 400;
    throw err;
  }

  const { adminId, adminUsername, frontendOrigin, redirectUri } = stateCheck.payload;
  const canonicalRedirect = redirectUri || resolveCanonicalRedirectUri(params.reqHostHint);
  const oauth2Client = params.oauthClientFactory
    ? params.oauthClientFactory(canonicalRedirect)
    : createDriveOAuth2Client(canonicalRedirect);

  const tokenRes = await oauth2Client.getToken({
    code: params.code,
    redirect_uri: canonicalRedirect,
  });
  const tokens = tokenRes.tokens;
  if (!tokens.access_token && !tokens.refresh_token) {
    throw new Error('Google OAuth token exchange returned no usable tokens.');
  }

  oauth2Client.setCredentials(tokens);

  const oauth2 = google.oauth2({ version: 'v2', auth: oauth2Client });
  const profileRes = await oauth2.userinfo.get();
  const email = cleanEnvValue(profileRes.data.email).toLowerCase();
  const accountId = cleanEnvValue(profileRes.data.id) || email;
  const name = cleanEnvValue(profileRes.data.name) || null;

  if (!email) {
    throw new Error('Could not determine Google account email from OAuth profile.');
  }

  if (!isAllowedAdminGoogleEmail(email)) {
    const err: any = new Error(
      `Unauthorized Google account (${email}). Only approved administrator emails may connect Google Drive.`
    );
    err.statusCode = 403;
    throw err;
  }

  let effectiveRefreshToken = tokens.refresh_token || '';
  if (!effectiveRefreshToken) {
    const existing = await pool.query(
      `SELECT encrypted_refresh_token, refresh_token_iv, refresh_token_auth_tag
       FROM google_drive_connections
       WHERE LOWER(account_email) = LOWER($1)
       ORDER BY updated_at DESC LIMIT 1`,
      [email]
    );
    if (existing.rows.length > 0) {
      effectiveRefreshToken = decryptTokenValue(
        existing.rows[0].encrypted_refresh_token,
        existing.rows[0].refresh_token_iv,
        existing.rows[0].refresh_token_auth_tag
      );
    }
  }

  if (!effectiveRefreshToken) {
    throw new Error(
      'Google did not return a refresh token. Please revoke prior app access in Google Account Security and reconnect.'
    );
  }

  const encRefresh = encryptTokenValue(effectiveRefreshToken);
  const encAccess = tokens.access_token ? encryptTokenValue(tokens.access_token) : null;
  const folderName = cleanEnvValue(process.env.GOOGLE_DRIVE_TEXTBOOKS_FOLDER_NAME) || DEFAULT_TEXTBOOKS_FOLDER_NAME;
  const configuredFolderId = cleanEnvValue(process.env.GOOGLE_DRIVE_TEXTBOOKS_FOLDER_ID) || null;

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('DELETE FROM google_drive_connections');
    await client.query(
      `INSERT INTO google_drive_connections (
         admin_id, admin_username, account_email, account_id, account_name,
         encrypted_refresh_token, refresh_token_iv, refresh_token_auth_tag,
         encrypted_access_token, access_token_iv, access_token_auth_tag,
         token_expiry, scope, folder_id, folder_name, connection_status,
         drive_api_accessible, folder_accessible, last_error,
         connected_at, updated_at
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,'CONNECTED',false,false,NULL,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)`,
      [
        adminId,
        adminUsername,
        email,
        accountId,
        name,
        encRefresh.ciphertext,
        encRefresh.iv,
        encRefresh.authTag,
        encAccess?.ciphertext || null,
        encAccess?.iv || null,
        encAccess?.authTag || null,
        tokens.expiry_date || null,
        tokens.scope || DRIVE_OAUTH_SCOPES.join(' '),
        configuredFolderId,
        folderName,
      ]
    );
    await client.query('COMMIT');
  } catch (txErr) {
    await client.query('ROLLBACK');
    throw txErr;
  } finally {
    client.release();
  }

  // Immediately perform real Drive API verification so status transitions to VERIFIED if Drive API succeeds
  let verified = false;
  try {
    const verifyRes = await verifyLiveDriveConnection();
    verified = verifyRes.verified;
  } catch {
    verified = false;
  }

  return { email, name, frontendOrigin, verified };
}

// Single in-flight token refresh promise so concurrent PDF requests coalesce cleanly
let inFlightDriveRefresh: Promise<{ accessToken: string | undefined; credentials: any }> | null = null;

export async function getAuthenticatedDriveClient(options?: {
  oauthClientFactory?: (redirectUri: string) => OAuth2Client;
  forceRefresh?: boolean;
}): Promise<{ client: OAuth2Client; connection: any; accessToken?: string }> {
  await ensureDriveOAuthSchema();

  const res = await pool.query(
    `SELECT * FROM google_drive_connections ORDER BY updated_at DESC LIMIT 1`
  );
  if (res.rows.length === 0) {
    const err: any = new Error('Google Drive is not connected. Click "Connect Google Drive" to authorize.');
    err.statusCode = 401;
    err.uiStatus = 'REAUTHORIZATION_REQUIRED';
    throw err;
  }

  const conn = res.rows[0];
  let refreshToken: string;
  let accessToken: string | undefined;
  let persistEncryptionKey: Buffer = getEncryptionKey();
  try {
    const decryptedRefresh = decryptTokenValueWithKeyInfo(
      conn.encrypted_refresh_token,
      conn.refresh_token_iv,
      conn.refresh_token_auth_tag
    );
    refreshToken = decryptedRefresh.plaintext;
    if (!refreshToken || !refreshToken.trim()) {
      throw new Error('Refresh token missing.');
    }
    // If GOOGLE_TOKEN_ENCRYPTION_KEY is explicitly configured, migrate to it;
    // otherwise preserve the matched key so shared DB stays readable across environments.
    persistEncryptionKey = cleanEnvValue(process.env.GOOGLE_TOKEN_ENCRYPTION_KEY)
      ? getEncryptionKey()
      : decryptedRefresh.matchedKey;

    accessToken =
      conn.encrypted_access_token && conn.access_token_iv && conn.access_token_auth_tag
        ? decryptTokenValueWithKeyInfo(
            conn.encrypted_access_token,
            conn.access_token_iv,
            conn.access_token_auth_tag
          ).plaintext
        : undefined;
  } catch {
    const err: any = new Error(
      'Google Drive authorization needs to be renewed (stored token invalid or encryption key mismatch). Click "Connect Google Drive" in Admin Panel → Google Drive to reconnect.'
    );
    err.statusCode = 401;
    err.uiStatus = 'REAUTHORIZATION_REQUIRED';
    throw err;
  }

  const cfg = validateDriveOAuthConfig();
  if (!cfg.valid) {
    const err: any = new Error(`Google Drive OAuth configuration invalid: ${cfg.errors.join(' ')}`);
    err.statusCode = 500;
    err.uiStatus = 'REFRESH_FAILED';
    throw err;
  }

  const oauth2Client = options?.oauthClientFactory
    ? options.oauthClientFactory(cfg.redirectUri)
    : createDriveOAuth2Client(cfg.redirectUri);

  oauth2Client.setCredentials({
    refresh_token: refreshToken,
    access_token: options?.forceRefresh ? undefined : accessToken,
    expiry_date: options?.forceRefresh ? undefined : conn.token_expiry ? Number(conn.token_expiry) : undefined,
  });

  const expiryMs = conn.token_expiry ? Number(conn.token_expiry) : 0;
  const needsRefresh =
    Boolean(options?.forceRefresh) ||
    !accessToken ||
    !expiryMs ||
    expiryMs <= Date.now() + 2 * 60 * 1000;

  if (needsRefresh) {
    const runRefresh = async () => {
      try {
        const refreshed = await oauth2Client.refreshAccessToken();
        const newCreds = refreshed.credentials;
        if (!newCreds.access_token) {
          throw new Error('Google OAuth refresh returned no access_token.');
        }
        const newAccess = encryptTokenValue(newCreds.access_token, persistEncryptionKey);
        const newRefresh = newCreds.refresh_token
          ? encryptTokenValue(newCreds.refresh_token, persistEncryptionKey)
          : encryptTokenValue(refreshToken, persistEncryptionKey);

        await pool.query(
          `UPDATE google_drive_connections
           SET encrypted_access_token = COALESCE($1, encrypted_access_token),
               access_token_iv = COALESCE($2, access_token_iv),
               access_token_auth_tag = COALESCE($3, access_token_auth_tag),
               encrypted_refresh_token = COALESCE($4, encrypted_refresh_token),
               refresh_token_iv = COALESCE($5, refresh_token_iv),
               refresh_token_auth_tag = COALESCE($6, refresh_token_auth_tag),
               token_expiry = COALESCE($7, token_expiry),
               connection_status = CASE WHEN drive_api_accessible THEN 'VERIFIED' ELSE 'CONNECTED' END,
               last_error = NULL,
               updated_at = CURRENT_TIMESTAMP
           WHERE id = $8`,
          [
            newAccess.ciphertext,
            newAccess.iv,
            newAccess.authTag,
            newRefresh.ciphertext,
            newRefresh.iv,
            newRefresh.authTag,
            newCreds.expiry_date || Date.now() + 55 * 60 * 1000,
            conn.id,
          ]
        );
        return { accessToken: newCreds.access_token, credentials: newCreds };
      } catch (refreshErr: any) {
        const msg = String(
          refreshErr?.response?.data?.error_description ||
            refreshErr?.response?.data?.error ||
            refreshErr?.message ||
            'Token refresh failed'
        );
        const isRevoked = /invalid_grant|revoked|unauthorized_client|deleted_client/i.test(msg);
        const isExpired = /expired/i.test(msg);
        const nextStatus: DriveUiStatus = isRevoked
          ? 'REAUTHORIZATION_REQUIRED'
          : isExpired
          ? 'TOKEN_EXPIRED'
          : 'REFRESH_FAILED';

        await pool.query(
          `UPDATE google_drive_connections
           SET connection_status = $1,
               drive_api_accessible = false,
               last_error = $2,
               updated_at = CURRENT_TIMESTAMP
           WHERE id = $3`,
          [nextStatus, mapGoogleOAuthErrorToDiagnostic(msg, cfg.redirectUri), conn.id]
        );

        const err: any = new Error(mapGoogleOAuthErrorToDiagnostic(msg, cfg.redirectUri));
        err.statusCode = 401;
        err.uiStatus = nextStatus;
        throw err;
      }
    };

    // Coalesce concurrent refresh requests when using standard client factory
    let refreshedResult: { accessToken: string | undefined; credentials: any };
    if (!options?.oauthClientFactory) {
      if (!inFlightDriveRefresh) {
        inFlightDriveRefresh = runRefresh().finally(() => {
          inFlightDriveRefresh = null;
        });
      }
      refreshedResult = await inFlightDriveRefresh;
    } else {
      refreshedResult = await runRefresh();
    }

    oauth2Client.setCredentials({
      refresh_token: refreshedResult.credentials.refresh_token || refreshToken,
      access_token: refreshedResult.accessToken,
      expiry_date: refreshedResult.credentials.expiry_date,
    });
    accessToken = refreshedResult.accessToken;
  }

  return { client: oauth2Client, connection: conn, accessToken };
}

/**
 * Executes a Drive API operation with automatic single-retry on HTTP 401 (expired/revoked access token)
 * and prevents infinite retry loops.
 */
export async function executeWithDriveAuthRetry<T>(
  operation: (ctx: { client: OAuth2Client; accessToken: string; connection: any }) => Promise<T>,
  options?: { oauthClientFactory?: (redirectUri: string) => OAuth2Client }
): Promise<T> {
  const firstCtx = await getAuthenticatedDriveClient(options);
  const firstToken =
    firstCtx.accessToken ||
    (await firstCtx.client.getAccessToken().catch(() => ({ token: null })))?.token ||
    '';

  try {
    return await operation({ client: firstCtx.client, accessToken: firstToken, connection: firstCtx.connection });
  } catch (err: any) {
    const httpStatus = Number(err?.response?.status || err?.statusCode || err?.status || err?.code || 0);
    const errMsg = String(err?.message || '').toLowerCase();
    const isUnauthorized =
      httpStatus === 401 ||
      /invalid_token|invalid credentials|unauthorized|token expired|unauthenticated/i.test(errMsg);

    if (!isUnauthorized) {
      throw err;
    }

    // Retry ONCE after forcing a clean token refresh (no infinite loops)
    const refreshedCtx = await getAuthenticatedDriveClient({
      ...options,
      forceRefresh: true,
    });
    const refreshedToken =
      refreshedCtx.accessToken ||
      (await refreshedCtx.client.getAccessToken().catch(() => ({ token: null })))?.token ||
      '';
    return await operation({
      client: refreshedCtx.client,
      accessToken: refreshedToken,
      connection: refreshedCtx.connection,
    });
  }
}

export async function getConnectedDriveAccountIdentity(): Promise<{
  connected: boolean;
  driveApiVerified: boolean;
  folderAccessible: boolean;
  accountEmail: string | null;
  accountId: string | null;
  connectionStatus: DriveUiStatus;
}> {
  await ensureDriveOAuthSchema();
  const res = await pool.query(
    `SELECT account_email, account_id, connection_status,
            COALESCE(drive_api_accessible, false) AS drive_api_accessible,
            COALESCE(folder_accessible, false) AS folder_accessible
     FROM google_drive_connections
     ORDER BY updated_at DESC LIMIT 1`
  );
  if (res.rows.length === 0) {
    return {
      connected: false,
      driveApiVerified: false,
      folderAccessible: false,
      accountEmail: null,
      accountId: null,
      connectionStatus: 'NOT_CONNECTED',
    };
  }
  const row = res.rows[0];
  const st = String(row.connection_status || 'CONNECTED').toUpperCase() as DriveUiStatus;
  const oauthActive = ['CONNECTED', 'VERIFIED'].includes(st);
  const folderAccessible = Boolean(row.folder_accessible);
  const driveApiVerified = Boolean(oauthActive && row.drive_api_accessible && folderAccessible);
  return {
    connected: driveApiVerified,
    driveApiVerified,
    folderAccessible,
    accountEmail: row.account_email ? String(row.account_email).trim().toLowerCase() : null,
    accountId: row.account_id ? String(row.account_id).trim() : null,
    connectionStatus: oauthActive && row.drive_api_accessible && !folderAccessible ? 'DRIVE_PERMISSION_ERROR' : st,
  };
}

export async function withDriveApiRetry<T>(
  operation: () => Promise<T>,
  options?: {
    maxAttempts?: number;
    baseDelayMs?: number;
    maxDelayMs?: number;
    sleepFn?: (ms: number) => Promise<void>;
  }
): Promise<T> {
  const maxAttempts = Math.max(1, options?.maxAttempts ?? 4);
  const baseDelayMs = Math.max(10, options?.baseDelayMs ?? 400);
  const maxDelayMs = Math.max(baseDelayMs, options?.maxDelayMs ?? 10_000);
  const sleep = options?.sleepFn ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));

  let lastErr: any;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await operation();
    } catch (err: any) {
      lastErr = err;
      const status = Number(err?.response?.status || err?.statusCode || err?.status || 0);
      const reason = String(err?.response?.data?.error?.errors?.[0]?.reason || '').toLowerCase();
      const msg = String(err?.response?.data?.error?.message || err?.message || '').toLowerCase();

      const isQuotaOrRateLimit =
        status === 429 ||
        (status === 403 && /ratelimit|quota|userratelimit/i.test(`${reason} ${msg}`)) ||
        /rate\s*limit|too many requests|quota exceeded/i.test(msg);
      const isTransient =
        isQuotaOrRateLimit ||
        [500, 502, 503, 504].includes(status) ||
        /econnreset|etimedout|econnrefused|socket hang up|fetch failed|timeout|temporarily unavailable/i.test(msg);

      if (!isTransient || attempt >= maxAttempts) {
        throw err;
      }

      const retryAfterRaw = err?.response?.headers?.['retry-after'];
      const retryAfterSec = retryAfterRaw ? Number(retryAfterRaw) : NaN;
      const expDelay = Math.min(maxDelayMs, baseDelayMs * Math.pow(2, attempt - 1));
      const jitter = Math.floor(Math.random() * Math.min(250, Math.max(10, Math.floor(expDelay * 0.25))));
      const waitMs = Number.isFinite(retryAfterSec) && retryAfterSec > 0
        ? Math.min(maxDelayMs, retryAfterSec * 1000)
        : expDelay + jitter;

      await sleep(waitMs);
    }
  }
  throw lastErr;
}

export function classifyDriveApiErrorForHttp(err: any): {
  statusCode: number;
  uiStatus: DriveUiStatus;
  errorCategory: string;
  message: string;
  transient?: boolean;
} {
  if (err?.uiStatus && err?.statusCode) {
    return {
      statusCode: Number(err.statusCode),
      uiStatus: err.uiStatus as DriveUiStatus,
      errorCategory: String(err.uiStatus),
      message: String(err.message || 'Google Drive error.'),
      transient: ['QUOTA_EXCEEDED', 'DRIVE_API_UNAVAILABLE'].includes(String(err.uiStatus)),
    };
  }
  const status = Number(err?.response?.status || err?.statusCode || err?.status || 0);
  const reason = String(err?.response?.data?.error?.errors?.[0]?.reason || '').toLowerCase();
  const rawMsg = String(
    err?.response?.data?.error?.message ||
      err?.response?.data?.error_description ||
      (typeof err?.response?.data?.error === 'string' ? err.response.data.error : '') ||
      err?.message ||
      'Google Drive request failed.'
  );
  const lower = rawMsg.toLowerCase();

  if (status === 429 || (status === 403 && /ratelimit|quota|userratelimit/i.test(`${reason} ${lower}`)) || /quota exceeded|rate limit|too many requests/i.test(lower)) {
    return {
      statusCode: 429,
      uiStatus: 'QUOTA_EXCEEDED',
      errorCategory: 'QUOTA_EXCEEDED',
      message: `Google Drive API quota exceeded: ${rawMsg}`,
      transient: true,
    };
  }
  if (status === 401 || /invalid_grant|token has been expired or revoked|unauthorized/i.test(lower)) {
    const isRevoked = /invalid_grant|revoked/i.test(lower);
    return {
      statusCode: 401,
      uiStatus: isRevoked ? 'REAUTHORIZATION_REQUIRED' : 'TOKEN_EXPIRED',
      errorCategory: isRevoked ? 'REAUTHORIZATION_REQUIRED' : 'TOKEN_EXPIRED',
      message: rawMsg,
      transient: false,
    };
  }
  if (status === 403 || /insufficientpermissions|cannotdownloadfile|forbidden|permission/i.test(lower)) {
    return {
      statusCode: 403,
      uiStatus: 'DRIVE_PERMISSION_ERROR',
      errorCategory: 'PERMISSION_DENIED',
      message: `Google Drive permission denied: ${rawMsg}`,
      transient: false,
    };
  }
  if (status === 404 || /file not found|notfound/i.test(lower)) {
    return {
      statusCode: 404,
      uiStatus: 'CONNECTION_FAILED',
      errorCategory: 'MISSING_FILE',
      message: `PDF file not found in Google Drive: ${rawMsg}`,
      transient: false,
    };
  }
  if ([500, 502, 503, 504].includes(status) || /timeout|timedout|etimedout|aborted|econn|enotfound|fetch failed/i.test(lower)) {
    return {
      statusCode: 503,
      uiStatus: 'DRIVE_API_UNAVAILABLE',
      errorCategory: 'DRIVE_API_UNAVAILABLE',
      message: `Google Drive API temporarily unavailable: ${rawMsg}`,
      transient: true,
    };
  }
  return {
    statusCode: status >= 400 && status < 600 ? status : 502,
    uiStatus: 'CONNECTION_FAILED',
    errorCategory: 'API_ERROR',
    message: rawMsg,
    transient: false,
  };
}

export interface LiveDrivePdfScanResult {
  folderId: string;
  folderName: string;
  accountEmail: string | null;
  accountId: string | null;
  foldersScanned: number;
  liveDrivePdfCount: number;
  duplicateFilesCount: number;
  invalidPdfCount: number;
  liveDriveStorageBytes: number;
  accessibleFilesCount: number;
  inaccessibleFilesCount: number;
  files: DiscoveredDrivePdf[];
  scannedAt: string;
}

/**
 * Queries the real Google Drive API v3 (recursive BFS with full nextPageToken pagination)
 * to discover ONLY non-trashed PDF files (`mimeType = 'application/pdf'`), deduplicated by `file.id`.
 * Never includes folders, Google Docs/Sheets/Slides, non-PDF files, or trashed files.
 */
export async function listLiveDriveFolderPdfs(options?: {
  folderId?: string;
  folderName?: string;
  discoveredPdfsOverride?: DiscoveredDrivePdf[];
  accountEmailOverride?: string;
  persistStats?: boolean;
}): Promise<LiveDrivePdfScanResult> {
  await ensureDriveOAuthSchema();

  const targetFolderName =
    cleanEnvValue(options?.folderName) ||
    cleanEnvValue(process.env.GOOGLE_DRIVE_TEXTBOOKS_FOLDER_NAME) ||
    DEFAULT_TEXTBOOKS_FOLDER_NAME;

  let folderId =
    cleanEnvValue(options?.folderId) ||
    cleanEnvValue(process.env.GOOGLE_DRIVE_TEXTBOOKS_FOLDER_ID) ||
    '';

  const seenFileIds = new Set<string>();
  const files: DiscoveredDrivePdf[] = [];
  let foldersScanned = 1;
  let liveDriveStorageBytes = 0;
  let accessibleFilesCount = 0;
  let inaccessibleFilesCount = 0;
  let duplicateFilesCount = 0;
  let invalidPdfCount = 0;

  if (options?.discoveredPdfsOverride) {
    const connIdent = await getConnectedDriveAccountIdentity();
    const effectiveEmail =
      cleanEnvValue(options.accountEmailOverride).toLowerCase() || connIdent.accountEmail || null;
    for (const f of options.discoveredPdfsOverride) {
      if (!f?.id || !f?.name) continue;
      if (seenFileIds.has(f.id)) {
        duplicateFilesCount += 1;
        continue;
      }
      const isPdf = f.mimeType === 'application/pdf' && f.name.toLowerCase().endsWith('.pdf');
      if (!isPdf) {
        invalidPdfCount += 1;
        continue;
      }
      seenFileIds.add(f.id);
      const size = Math.max(0, Number(f.size || 0));
      files.push({
        id: f.id,
        name: f.name,
        mimeType: 'application/pdf',
        size,
        modifiedTime: f.modifiedTime || null,
        parentFolderId: f.parentFolderId || null,
        folderSegments: f.folderSegments || [targetFolderName],
      });
      liveDriveStorageBytes += size;
      accessibleFilesCount += 1;
    }
    return {
      folderId: folderId || 'mock_root_folder',
      folderName: targetFolderName,
      accountEmail: effectiveEmail,
      accountId: connIdent.accountId || effectiveEmail,
      foldersScanned,
      liveDrivePdfCount: files.length,
      duplicateFilesCount,
      invalidPdfCount,
      liveDriveStorageBytes,
      accessibleFilesCount,
      inaccessibleFilesCount,
      files,
      scannedAt: new Date().toISOString(),
    };
  }

  const { client, connection } = await getAuthenticatedDriveClient();
  const drive = google.drive({ version: 'v3', auth: client });

  if (!folderId && connection.folder_id && (!options?.folderName || options.folderName === connection.folder_name)) {
    folderId = connection.folder_id;
  }
  if (!folderId) {
    const escaped = targetFolderName.replace(/'/g, "\\'");
    const folderRes = await withDriveApiRetry(() =>
      drive.files.list({
        q: `name = '${escaped}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false`,
        fields: 'files(id, name)',
        pageSize: 10,
        supportsAllDrives: true,
        includeItemsFromAllDrives: true,
      })
    );
    const match = folderRes.data.files?.[0];
    if (!match?.id) {
      throw new Error(
        `Google Drive folder "${targetFolderName}" was not found. Select a folder from the folder picker or create/share "${targetFolderName}" in ${connection.account_email}.`
      );
    }
    folderId = match.id;
  }

  const queue: Array<{ id: string; segments: string[] }> = [{ id: folderId, segments: [targetFolderName] }];
  const visitedFolders = new Set<string>([folderId]);
  foldersScanned = 0;

  while (queue.length > 0) {
    const current = queue.shift()!;
    foldersScanned += 1;
    let pageToken: string | undefined;
    do {
      const listRes = await withDriveApiRetry(() =>
        drive.files.list({
          q: `'${current.id}' in parents and trashed = false`,
          fields: 'nextPageToken, files(id, name, mimeType, size, modifiedTime, parents, trashed, capabilities(canDownload))',
          pageSize: 1000,
          pageToken,
          supportsAllDrives: true,
          includeItemsFromAllDrives: true,
        })
      );
      for (const f of listRes.data.files || []) {
        if (!f.id || !f.name || f.trashed) continue;
        if (f.mimeType === 'application/vnd.google-apps.folder') {
          if (!visitedFolders.has(f.id)) {
            visitedFolders.add(f.id);
            queue.push({ id: f.id, segments: [...current.segments, f.name] });
          }
        } else if (f.mimeType === 'application/pdf') {
          if (seenFileIds.has(f.id)) {
            duplicateFilesCount += 1;
            continue;
          }
          seenFileIds.add(f.id);
          const size = Math.max(0, Number(f.size || 0));
          const canDownload = f.capabilities?.canDownload !== false;
          if (canDownload) accessibleFilesCount += 1;
          else inaccessibleFilesCount += 1;
          liveDriveStorageBytes += size;
          files.push({
            id: f.id,
            name: f.name,
            mimeType: 'application/pdf',
            size,
            modifiedTime: f.modifiedTime || null,
            parentFolderId: f.parents?.[0] || current.id,
            folderSegments: current.segments,
          });
        } else {
          invalidPdfCount += 1;
        }
      }
      pageToken = listRes.data.nextPageToken || undefined;
    } while (pageToken);
  }

  const scannedAt = new Date().toISOString();
  if (options?.persistStats !== false && connection?.id) {
    await pool
      .query(
        `UPDATE google_drive_connections
         SET folder_id = COALESCE($1, folder_id),
             folder_accessible = true,
             live_drive_pdf_count = $2,
             live_drive_storage_bytes = $3,
             accessible_pdfs_count = $4,
             inaccessible_pdfs_count = $5,
             duplicate_files_count = $6,
             invalid_pdf_count = $7,
             live_drive_scanned_at = CURRENT_TIMESTAMP,
             updated_at = CURRENT_TIMESTAMP
         WHERE id = $8`,
        [
          folderId,
          files.length,
          liveDriveStorageBytes,
          accessibleFilesCount,
          inaccessibleFilesCount,
          duplicateFilesCount,
          invalidPdfCount,
          connection.id,
        ]
      )
      .catch(() => {});
  }

  return {
    folderId,
    folderName: targetFolderName,
    accountEmail: connection?.account_email ? String(connection.account_email).toLowerCase() : null,
    accountId: connection?.account_id || connection?.account_email || null,
    foldersScanned,
    liveDrivePdfCount: files.length,
    duplicateFilesCount,
    invalidPdfCount,
    liveDriveStorageBytes,
    accessibleFilesCount,
    inaccessibleFilesCount,
    files,
    scannedAt,
  };
}

/**
 * Performs a real authenticated Google Drive API v3 verification request:
 * 1) Confirms Drive API is accessible and checks authenticated email
 * 2) Checks whether the configured textbook folder is accessible
 * 3) Counts live PDFs and storage bytes when folder is accessible
 * 4) Marks connection_status = 'VERIFIED' only when live Drive API call succeeds.
 */
export async function verifyLiveDriveConnection(reqHostHint?: string): Promise<DriveConnectionSummary> {
  await ensureDriveOAuthSchema();

  const { client, connection } = await getAuthenticatedDriveClient();
  const drive = google.drive({ version: 'v3', auth: client });

  try {
    const aboutRes = await withDriveApiRetry(() => drive.about.get({ fields: 'user(emailAddress,displayName)' }));
    const driveEmail = cleanEnvValue(aboutRes.data.user?.emailAddress).toLowerCase() || connection.account_email;
    const driveName = cleanEnvValue(aboutRes.data.user?.displayName) || connection.account_name;
    const driveAccountId = cleanEnvValue((aboutRes.data.user as any)?.permissionId) || connection.account_id || driveEmail;

    let folderId: string | null = connection.folder_id || cleanEnvValue(process.env.GOOGLE_DRIVE_TEXTBOOKS_FOLDER_ID) || null;
    const folderName: string = connection.folder_name || cleanEnvValue(process.env.GOOGLE_DRIVE_TEXTBOOKS_FOLDER_NAME) || DEFAULT_TEXTBOOKS_FOLDER_NAME;
    let folderAccessible = false;

    if (folderId) {
      try {
        const fMeta = await withDriveApiRetry(() =>
          drive.files.get({
            fileId: folderId!,
            fields: 'id, name, trashed',
            supportsAllDrives: true,
          })
        );
        folderAccessible = Boolean(fMeta.data.id && !fMeta.data.trashed);
      } catch {
        folderAccessible = false;
      }
    } else {
      const escaped = folderName.replace(/'/g, "\\'");
      const folderSearch = await withDriveApiRetry(() =>
        drive.files.list({
          q: `name = '${escaped}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false`,
          fields: 'files(id, name)',
          pageSize: 5,
          supportsAllDrives: true,
          includeItemsFromAllDrives: true,
        })
      );
      const found = folderSearch.data.files?.[0];
      if (found?.id) {
        folderId = found.id;
        folderAccessible = true;
      }
    }

    await pool.query(
      `UPDATE google_drive_connections
       SET account_email = $1,
           account_id = COALESCE($2, account_id),
           account_name = $3,
           folder_id = COALESCE($4, folder_id),
           connection_status = 'VERIFIED',
           drive_api_accessible = true,
           folder_accessible = $5,
           last_verified_at = CURRENT_TIMESTAMP,
           last_error = NULL,
           updated_at = CURRENT_TIMESTAMP
       WHERE id = $6`,
      [driveEmail, driveAccountId, driveName, folderId, folderAccessible, connection.id]
    );

    if (folderAccessible && folderId) {
      await listLiveDriveFolderPdfs({ folderId, folderName, persistStats: true }).catch(() => {});
    } else {
      await pool
        .query(
          `UPDATE google_drive_connections
           SET live_drive_pdf_count = 0,
               live_drive_storage_bytes = NULL,
               live_drive_scanned_at = NULL,
               updated_at = CURRENT_TIMESTAMP
           WHERE id = $1`,
          [connection.id]
        )
        .catch(() => {});
    }
  } catch (verifyErr: any) {
    const classified = classifyDriveApiErrorForHttp(verifyErr);
    await pool.query(
      `UPDATE google_drive_connections
       SET connection_status = $1,
           drive_api_accessible = false,
           live_drive_pdf_count = 0,
           live_drive_storage_bytes = NULL,
           live_drive_scanned_at = NULL,
           last_error = $2,
           updated_at = CURRENT_TIMESTAMP
       WHERE id = $3`,
      [classified.uiStatus, classified.message, connection.id]
    );
  }

  return getDriveConnectionSummary(reqHostHint);
}

/**
 * Lists folders in My Drive / Shared Drives so the Admin can select or browse textbook folders.
 */
export async function listDriveFolders(parentFolderId?: string): Promise<Array<{ id: string; name: string; parentId: string | null }>> {
  const { client } = await getAuthenticatedDriveClient();
  const drive = google.drive({ version: 'v3', auth: client });

  const q = parentFolderId
    ? `'${parentFolderId.replace(/'/g, "\\'")}' in parents and mimeType = 'application/vnd.google-apps.folder' and trashed = false`
    : `mimeType = 'application/vnd.google-apps.folder' and trashed = false`;

  const folders: Array<{ id: string; name: string; parentId: string | null }> = [];
  let pageToken: string | undefined;

  do {
    const res = await drive.files.list({
      q,
      fields: 'nextPageToken, files(id, name, parents)',
      orderBy: 'name',
      pageSize: 200,
      pageToken,
      supportsAllDrives: true,
      includeItemsFromAllDrives: true,
    });
    for (const f of res.data.files || []) {
      if (f.id && f.name) {
        folders.push({ id: f.id, name: f.name, parentId: f.parents?.[0] || null });
      }
    }
    pageToken = res.data.nextPageToken || undefined;
  } while (pageToken && folders.length < 500);

  return folders;
}

/**
 * Smart metadata classifier: only assigns Standard/Subject/Unit when confidently detected;
 * otherwise flags needsReview = true so the Admin verifies before publishing.
 */
export function classifyTextbookFromDrivePath(fileName: string, folderSegments: string[]) {
  const combined = [...folderSegments, fileName].join(' ').replace(/[_.-]+/g, ' ');

  let standard: number | null = null;
  const stdMatch = combined.match(/(?:class|std|standard)?\s*(12|11|10|9|8|7|6)(?:th)?\b/i);
  if (stdMatch) standard = parseInt(stdMatch[1], 10);

  const medium: 'Tamil' | 'English' =
    /tamil\s*medium|\btm\b|தமிழ்/i.test(combined) ? 'Tamil' : 'English';

  let term: string | null = null;
  let volume: string | null = null;
  if (standard !== null && standard <= 10) {
    const tm = combined.match(/\bterm\s*([1-3])\b/i);
    if (tm) term = `Term ${tm[1]}`;
  } else if (standard !== null && standard >= 11) {
    const vm = combined.match(/\bvol(?:ume)?\s*([1-3])\b/i);
    if (vm) volume = `Volume ${vm[1]}`;
  }

  let unit: number | null = null;
  const unitMatch = combined.match(/\bunit\s*(\d{1,2})\b/i);
  if (unitMatch) unit = parseInt(unitMatch[1], 10);

  const subjectHint = [
    ...folderSegments.filter((s) => !/medium|term|vol|standard|std|class|textbook/i.test(s)),
    fileName.replace(/\.pdf$/i, '').replace(/[_.-]+/g, ' ').replace(/english\s*medium|tamil\s*medium/gi, ''),
  ].join(' ');

  const subjectRules: Array<[RegExp, string]> = [
    [/social\s*science/i, 'Social Science'],
    [/computer\s*science/i, 'Computer Science'],
    [/political\s*science/i, 'Political Science'],
    [/math(?:ematics|s)?/i, 'Mathematics'],
    [/physics/i, 'Physics'],
    [/chemistry/i, 'Chemistry'],
    [/botany/i, 'Botany'],
    [/zoology/i, 'Zoology'],
    [/biology/i, 'Biology'],
    [/science/i, 'Science'],
    [/history/i, 'History'],
    [/geography/i, 'Geography'],
    [/economics/i, 'Economics'],
    [/commerce/i, 'Commerce'],
    [/accountancy/i, 'Accountancy'],
    [/\btamil\b/i, 'Tamil'],
    [/\benglish\b/i, 'English'],
  ];

  let subject: string | null = null;
  for (const [pat, label] of subjectRules) {
    if (pat.test(subjectHint)) {
      subject = label;
      break;
    }
  }

  const confident = standard !== null && subject !== null;
  const resolvedStandard = standard ?? 6;
  const resolvedSubject = subject ?? 'Unclassified';
  const baseName = fileName.replace(/\.pdf$/i, '').replace(/[_]+/g, ' ').trim();
  const bookName = baseName || `${resolvedStandard}th ${resolvedSubject} (${medium})`;

  return {
    standard: resolvedStandard,
    medium,
    term,
    volume,
    unit,
    subject: resolvedSubject,
    bookName,
    reviewStatus: (confident ? 'PENDING_REVIEW' : 'NEEDS_REVIEW') as ReviewStatus,
  };
}

/**
 * Metadata-only recursive Google Drive PDF textbook synchronization into PostgreSQL.
 * Supports pagination (>100 files), My Drive + Shared Drives, skips unchanged files,
 * prevents duplicates via unique google_drive_file_id, and never auto-publishes.
 */
export async function syncDriveTextbooksMetadata(params: {
  adminId: number | null;
  adminUsername: string;
  folderId?: string;
  folderName?: string;
  discoveredPdfsOverride?: DiscoveredDrivePdf[];
  accountEmailOverride?: string;
  accountIdOverride?: string;
  folderIdOverride?: string;
  reconcileMissingPrefix?: string;
}): Promise<DriveSyncResult> {
  await ensureDriveOAuthSchema();

  const targetFolderName =
    cleanEnvValue(params.folderName) ||
    cleanEnvValue(process.env.GOOGLE_DRIVE_TEXTBOOKS_FOLDER_NAME) ||
    DEFAULT_TEXTBOOKS_FOLDER_NAME;

  const connIdent = await getConnectedDriveAccountIdentity();
  const activeAccountEmail =
    cleanEnvValue(params.accountEmailOverride).toLowerCase() || connIdent.accountEmail || null;
  const activeAccountId =
    cleanEnvValue(params.accountIdOverride) || connIdent.accountId || activeAccountEmail || null;

  const logIns = await pool.query(
    `INSERT INTO google_drive_textbook_sync_logs (admin_id, admin_username, account_email, account_id, folder_name, status)
     VALUES ($1, $2, $3, $4, $5, 'SYNCING')
     RETURNING id`,
    [params.adminId, params.adminUsername, activeAccountEmail, activeAccountId, targetFolderName]
  );
  const logId = Number(logIns.rows[0].id);

  let folderId =
    cleanEnvValue(params.folderId) ||
    params.folderIdOverride ||
    cleanEnvValue(process.env.GOOGLE_DRIVE_TEXTBOOKS_FOLDER_ID) ||
    '';
  const errors: string[] = [];

  try {
    let discovered: DiscoveredDrivePdf[] = [];
    let resolvedEmail = activeAccountEmail;
    let resolvedAccountId = activeAccountId;
    let duplicateCount = 0;
    let invalidPdfCount = 0;

    if (params.discoveredPdfsOverride) {
      const scanSeen = new Set<string>();
      for (const f of params.discoveredPdfsOverride) {
        if (!f?.id || !f?.name) {
          invalidPdfCount += 1;
          continue;
        }
        if (scanSeen.has(f.id)) {
          duplicateCount += 1;
          continue;
        }
        const isPdf = f.mimeType === 'application/pdf' && f.name.toLowerCase().endsWith('.pdf');
        if (!isPdf) {
          invalidPdfCount += 1;
          continue;
        }
        scanSeen.add(f.id);
        discovered.push(f);
      }
      folderId = folderId || 'mock_root_folder';
    } else {
      const liveScan = await listLiveDriveFolderPdfs({
        folderId: folderId || undefined,
        folderName: targetFolderName,
        persistStats: true,
      });
      discovered = liveScan.files;
      folderId = liveScan.folderId;
      resolvedEmail = liveScan.accountEmail || resolvedEmail;
      resolvedAccountId = liveScan.accountId || resolvedAccountId;
      duplicateCount = liveScan.duplicateFilesCount;
      invalidPdfCount = liveScan.invalidPdfCount;

      await pool.query(
        `UPDATE google_drive_connections
         SET folder_id = $1,
             folder_name = $2,
             folder_accessible = true,
             drive_api_accessible = true,
             connection_status = 'VERIFIED',
             last_verified_at = CURRENT_TIMESTAMP,
             last_error = NULL,
             updated_at = CURRENT_TIMESTAMP`,
        [folderId, targetFolderName]
      );
    }

    // Scope strictly to the active connected Google account (+ adopt untagged legacy rows on match).
    // NEVER modify or mark missing rows belonging to another Google account!
    const existingRes = await pool.query(
      `SELECT id, google_drive_file_id, drive_account_email, file_size, drive_modified_time, drive_available, deleted_at
       FROM textbooks
       WHERE google_drive_file_id IS NOT NULL
         AND deleted_at IS NULL
         AND (
           LOWER(COALESCE(drive_account_email, '')) = LOWER(COALESCE($1, ''))
           OR drive_account_email IS NULL
         )`,
      [resolvedEmail || '']
    );
    const existingByDriveId = new Map<string, any>();
    for (const row of existingRes.rows) {
      // Prefer row already explicitly owned by resolvedEmail if somehow both exist
      const prev = existingByDriveId.get(row.google_drive_file_id);
      if (!prev || (row.drive_account_email && !prev.drive_account_email)) {
        existingByDriveId.set(row.google_drive_file_id, row);
      }
    }

    const seenDriveIds = new Set<string>();
    let insertedCount = 0;
    let updatedCount = 0;
    let unchangedCount = 0;
    let failedCount = 0;

    for (const pdf of discovered) {
      if (seenDriveIds.has(pdf.id)) {
        duplicateCount += 1;
        continue;
      }
      seenDriveIds.add(pdf.id);

      try {
        const existing = existingByDriveId.get(pdf.id);
        const remoteModIso = pdf.modifiedTime ? new Date(pdf.modifiedTime).toISOString() : null;
        const localModIso = existing?.drive_modified_time
          ? new Date(existing.drive_modified_time).toISOString()
          : null;

        if (
          existing &&
          Number(existing.file_size || 0) === Number(pdf.size || 0) &&
          localModIso === remoteModIso &&
          existing.drive_available === true &&
          (existing.drive_account_email || '') === (resolvedEmail || '')
        ) {
          unchangedCount += 1;
          await pool.query(`UPDATE textbooks SET last_synced_at = CURRENT_TIMESTAMP WHERE id = $1`, [existing.id]);
          continue;
        }

        const meta = classifyTextbookFromDrivePath(pdf.name, pdf.folderSegments);
        const folderPath = [...pdf.folderSegments, pdf.name].join('/');

        if (existing) {
          await pool.query(
            `UPDATE textbooks
             SET file_name = $1,
                 mime_type = $2,
                 file_size = $3,
                 google_drive_parent_folder_id = $4,
                 drive_modified_time = $5,
                 drive_folder_path = $6,
                 drive_available = true,
                 is_invalid_pdf = false,
                 drive_account_email = COALESCE($7, drive_account_email),
                 drive_account_id = COALESCE($8, drive_account_id),
                 last_synced_at = CURRENT_TIMESTAMP,
                 updated_at = CURRENT_TIMESTAMP
             WHERE id = $9`,
            [
              pdf.name,
              pdf.mimeType,
              pdf.size,
              pdf.parentFolderId,
              remoteModIso,
              folderPath,
              resolvedEmail,
              resolvedAccountId,
              existing.id,
            ]
          );
          updatedCount += 1;
        } else {
          const insRes = await pool.query(
            `INSERT INTO textbooks (
               group_id, standard, subject, medium, term, volume, unit, book_name,
               file_path, file_name, mime_type, file_size,
               google_drive_file_id, google_drive_parent_folder_id,
               drive_account_email, drive_account_id, is_invalid_pdf,
               drive_modified_time, drive_folder_path, drive_available,
               review_status, publication_status, status, last_synced_at, updated_at
             ) VALUES (
               'group1', $1, $2, $3, $4, $5, $6, $7,
               $8, $9, $10, $11,
               $12, $13,
               $14, $15, false,
               $16, $17, true,
               $18, 'PENDING_REVIEW', 'uploaded', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
             )
             ON CONFLICT (LOWER(COALESCE(drive_account_email, '')), google_drive_file_id)
               WHERE google_drive_file_id IS NOT NULL AND deleted_at IS NULL
             DO NOTHING
             RETURNING id`,
            [
              meta.standard,
              meta.subject,
              meta.medium,
              meta.term || (meta.standard >= 11 ? meta.volume || 'Full Book' : 'Full Year'),
              meta.volume,
              meta.unit,
              meta.bookName,
              `gdrive://${pdf.id}`,
              pdf.name,
              pdf.mimeType,
              pdf.size,
              pdf.id,
              pdf.parentFolderId,
              resolvedEmail,
              resolvedAccountId,
              remoteModIso,
              folderPath,
              meta.reviewStatus,
            ]
          );
          if (insRes.rowCount && insRes.rowCount > 0) {
            insertedCount += 1;
          } else {
            unchangedCount += 1;
          }
        }
      } catch (itemErr: any) {
        failedCount += 1;
        errors.push(`${pdf.name}: ${itemErr?.message || 'Sync error'}`);
      }
    }

    let missingCount = 0;
    // Never mark unrelated accounts' books or non-matching prefixes unavailable during overrides
    if (!params.discoveredPdfsOverride || params.reconcileMissingPrefix) {
      for (const [driveId, row] of existingByDriveId.entries()) {
        if (params.reconcileMissingPrefix && !driveId.startsWith(params.reconcileMissingPrefix)) continue;
        // Strict account check before marking missing
        if (resolvedEmail && row.drive_account_email && row.drive_account_email.toLowerCase() !== resolvedEmail.toLowerCase()) {
          continue;
        }
        if (!row.drive_account_email && !params.reconcileMissingPrefix) {
          // Do not mark untagged legacy rows missing unless explicitly owned or prefixed
          continue;
        }
        if (!seenDriveIds.has(driveId) && row.drive_available !== false) {
          await pool.query(
            `UPDATE textbooks
             SET drive_available = false,
                 cleanup_reason = 'MISSING_OR_DELETED_IN_DRIVE',
                 publication_status = CASE WHEN UPPER(publication_status) = 'PUBLISHED' THEN 'UNAVAILABLE' ELSE publication_status END,
                 updated_at = CURRENT_TIMESTAMP
             WHERE id = $1`,
            [row.id]
          );
          missingCount += 1;
        }
      }
    }

    await pool
      .query(
        `UPDATE google_drive_connections
         SET missing_files_count = $1,
             duplicate_files_count = $2,
             invalid_pdf_count = $3,
             updated_at = CURRENT_TIMESTAMP
         WHERE LOWER(account_email) = LOWER(COALESCE($4, account_email))`,
        [missingCount, duplicateCount, invalidPdfCount, resolvedEmail]
      )
      .catch(() => {});

    await pool.query(
      `UPDATE google_drive_textbook_sync_logs
       SET folder_id = $1,
           account_email = COALESCE($2, account_email),
           account_id = COALESCE($3, account_id),
           status = 'SYNC_COMPLETED',
           discovered_count = $4,
           inserted_count = $5,
           updated_count = $6,
           unchanged_count = $7,
           duplicate_count = $8,
           invalid_pdf_count = $9,
           missing_count = $10,
           failed_count = $11,
           error_details = $12,
           completed_at = CURRENT_TIMESTAMP
       WHERE id = $13`,
      [
        folderId,
        resolvedEmail,
        resolvedAccountId,
        discovered.length,
        insertedCount,
        updatedCount,
        unchangedCount,
        duplicateCount,
        invalidPdfCount,
        missingCount,
        failedCount,
        errors.length > 0 ? errors.join('\n') : null,
        logId,
      ]
    );

    return {
      logId,
      status: 'SYNC_COMPLETED',
      accountEmail: resolvedEmail,
      folderId,
      folderName: targetFolderName,
      discoveredCount: discovered.length,
      insertedCount,
      updatedCount,
      unchangedCount,
      duplicateCount,
      invalidPdfCount,
      missingCount,
      failedCount,
      errors,
    };
  } catch (err: any) {
    const errMsg = err?.message || 'Google Drive synchronization failed.';
    await pool.query(
      `UPDATE google_drive_textbook_sync_logs
       SET folder_id = COALESCE($1, folder_id),
           status = 'SYNC_FAILED',
           error_details = $2,
           completed_at = CURRENT_TIMESTAMP
       WHERE id = $3`,
      [folderId || null, errMsg, logId]
    );
    throw err;
  }
}

function mapTextbookRow(r: any): DriveTextbookRow {
  const pubRaw = String(r.publication_status || 'PENDING_REVIEW').toUpperCase();
  const revRaw = String(r.review_status || 'PENDING_REVIEW').toUpperCase();
  return {
    id: Number(r.id),
    groupId: String(r.group_id || 'group1'),
    bookName: String(r.book_name || r.file_name || 'Untitled Textbook'),
    standard: Number(r.standard || 6),
    term: r.term || null,
    volume: r.volume || null,
    subject: String(r.subject || 'Unclassified'),
    medium: String(r.medium || '').toLowerCase().includes('tamil') ? 'Tamil' : 'English',
    unit: r.unit !== null && r.unit !== undefined ? Number(r.unit) : null,
    fileName: String(r.file_name || `${r.book_name || 'textbook'}.pdf`),
    mimeType: String(r.mime_type || 'application/pdf'),
    fileSize: Number(r.file_size || 0),
    googleDriveFileId: String(r.google_drive_file_id),
    googleDriveParentFolderId: r.google_drive_parent_folder_id || null,
    driveFolderPath: r.drive_folder_path || null,
    driveModifiedTime: r.drive_modified_time ? new Date(r.drive_modified_time).toISOString() : null,
    driveAvailable: r.drive_available !== false,
    reviewStatus: revRaw as ReviewStatus,
    publicationStatus: pubRaw as PublicationStatus,
    publishedAt: r.published_at ? new Date(r.published_at).toISOString() : null,
    publishedBy: r.published_by || null,
    lastSyncedAt: r.last_synced_at ? new Date(r.last_synced_at).toISOString() : null,
    downloadCount: Number(r.download_count || 0),
  };
}

export async function listDriveTextbooksForAdmin(filters?: {
  search?: string;
  standard?: string;
  termOrVolume?: string;
  subject?: string;
  medium?: string;
  publicationStatus?: string;
}): Promise<DriveTextbookRow[]> {
  await ensureDriveOAuthSchema();

  const identity = await getConnectedDriveAccountIdentity();
  if (!identity.connected || !identity.accountEmail) {
    return [];
  }

  const clauses = [
    'google_drive_file_id IS NOT NULL',
    'deleted_at IS NULL',
    `LOWER(COALESCE(drive_account_email, '')) = LOWER($1)`,
  ];
  const params: any[] = [identity.accountEmail];
  let idx = 2;

  if (filters?.standard && filters.standard !== 'all') {
    clauses.push(`standard = $${idx++}`);
    params.push(Number(filters.standard));
  }
  if (filters?.medium && filters.medium !== 'all') {
    clauses.push(`LOWER(medium) = LOWER($${idx++})`);
    params.push(filters.medium);
  }
  if (filters?.subject && filters.subject !== 'all') {
    clauses.push(`LOWER(subject) = LOWER($${idx++})`);
    params.push(filters.subject);
  }
  if (filters?.termOrVolume && filters.termOrVolume !== 'all') {
    clauses.push(`(LOWER(COALESCE(term, '')) = LOWER($${idx}) OR LOWER(COALESCE(volume, '')) = LOWER($${idx}))`);
    params.push(filters.termOrVolume);
    idx += 1;
  }
  if (filters?.publicationStatus && filters.publicationStatus !== 'all') {
    clauses.push(`UPPER(COALESCE(publication_status, 'PENDING_REVIEW')) = UPPER($${idx++})`);
    params.push(filters.publicationStatus);
  }
  if (filters?.search && filters.search.trim()) {
    clauses.push(`(book_name ILIKE $${idx} OR file_name ILIKE $${idx} OR subject ILIKE $${idx} OR COALESCE(drive_folder_path, '') ILIKE $${idx})`);
    params.push(`%${filters.search.trim()}%`);
    idx += 1;
  }

  const res = await pool.query(
    `SELECT * FROM textbooks
     WHERE ${clauses.join(' AND ')}
     ORDER BY standard ASC, subject ASC, book_name ASC`,
    params
  );
  return res.rows.map(mapTextbookRow);
}

export async function updateDriveTextbookMetadataById(
  id: number,
  updates: {
    groupId?: string;
    bookName?: string;
    standard?: number;
    term?: string | null;
    volume?: string | null;
    subject?: string;
    medium?: string;
    unit?: number | null;
    reviewStatus?: ReviewStatus;
  }
): Promise<DriveTextbookRow | null> {
  await ensureDriveOAuthSchema();

  const existing = await pool.query(`SELECT * FROM textbooks WHERE id = $1 AND google_drive_file_id IS NOT NULL`, [id]);
  if (existing.rows.length === 0) return null;

  const cur = existing.rows[0];
  const nextStd = updates.standard !== undefined ? Number(updates.standard) : Number(cur.standard);
  const nextTerm = nextStd <= 10 ? (updates.term !== undefined ? updates.term : cur.term) : null;
  const nextVol = nextStd >= 11 ? (updates.volume !== undefined ? updates.volume : cur.volume) : null;
  const nextUnit = updates.unit !== undefined ? (updates.unit === null ? null : Number(updates.unit)) : cur.unit;

  const res = await pool.query(
    `UPDATE textbooks
     SET group_id = $1,
         book_name = $2,
         standard = $3,
         term = $4,
         volume = $5,
         subject = $6,
         medium = $7,
         unit = $8,
         review_status = COALESCE($9, review_status),
         updated_at = CURRENT_TIMESTAMP
     WHERE id = $10
     RETURNING *`,
    [
      updates.groupId || cur.group_id || 'group1',
      (updates.bookName || cur.book_name).trim(),
      nextStd,
      nextTerm || (nextStd >= 11 ? nextVol || 'Full Book' : 'Full Year'),
      nextVol,
      (updates.subject || cur.subject).trim(),
      updates.medium || cur.medium || 'English',
      Number.isFinite(nextUnit) ? nextUnit : null,
      updates.reviewStatus || null,
      id,
    ]
  );
  return mapTextbookRow(res.rows[0]);
}

export async function resyncSingleDriveTextbook(id: number): Promise<DriveTextbookRow | null> {
  await ensureDriveOAuthSchema();
  const res = await pool.query(`SELECT * FROM textbooks WHERE id = $1 AND google_drive_file_id IS NOT NULL`, [id]);
  if (res.rows.length === 0) return null;

  const row = res.rows[0];
  const { client } = await getAuthenticatedDriveClient();
  const drive = google.drive({ version: 'v3', auth: client });

  try {
    const meta = await drive.files.get({
      fileId: row.google_drive_file_id,
      fields: 'id, name, mimeType, size, modifiedTime, trashed, parents',
      supportsAllDrives: true,
    });
    const available = Boolean(meta.data.id && !meta.data.trashed);
    const upd = await pool.query(
      `UPDATE textbooks
       SET file_name = COALESCE($1, file_name),
           file_size = COALESCE($2, file_size),
           drive_modified_time = COALESCE($3, drive_modified_time),
           drive_available = $4,
           publication_status = CASE WHEN $4 = false AND UPPER(publication_status) = 'PUBLISHED' THEN 'UNAVAILABLE' ELSE publication_status END,
           last_synced_at = CURRENT_TIMESTAMP,
           updated_at = CURRENT_TIMESTAMP
       WHERE id = $5
       RETURNING *`,
      [
        meta.data.name || null,
        meta.data.size ? Number(meta.data.size) : null,
        meta.data.modifiedTime ? new Date(meta.data.modifiedTime).toISOString() : null,
        available,
        id,
      ]
    );
    return mapTextbookRow(upd.rows[0]);
  } catch {
    const upd = await pool.query(
      `UPDATE textbooks
       SET drive_available = false,
           publication_status = CASE WHEN UPPER(publication_status) = 'PUBLISHED' THEN 'UNAVAILABLE' ELSE publication_status END,
           last_synced_at = CURRENT_TIMESTAMP,
           updated_at = CURRENT_TIMESTAMP
       WHERE id = $1
       RETURNING *`,
      [id]
    );
    return mapTextbookRow(upd.rows[0]);
  }
}

export async function applyDriveTextbookWorkflowAction(params: {
  ids: number[];
  action: 'mark_review' | 'approve' | 'reject' | 'publish' | 'unpublish';
  adminUsername: string;
  skipDriveCheck?: boolean;
}): Promise<{ updatedCount: number; failed: Array<{ id: number; reason: string }> }> {
  await ensureDriveOAuthSchema();
  const cleanIds = Array.from(new Set(params.ids.map(Number).filter((n) => Number.isInteger(n) && n > 0)));
  if (cleanIds.length === 0) return { updatedCount: 0, failed: [] };

  const failed: Array<{ id: number; reason: string }> = [];
  let updatedCount = 0;

  let driveClient: ReturnType<typeof google.drive> | null = null;
  if (params.action === 'publish' && !params.skipDriveCheck) {
    const { client } = await getAuthenticatedDriveClient();
    driveClient = google.drive({ version: 'v3', auth: client });
  }

  const dbClient = await pool.connect();
  try {
    await dbClient.query('BEGIN');
    for (const id of cleanIds) {
      const rowRes = await dbClient.query(
        `SELECT * FROM textbooks WHERE id = $1 AND google_drive_file_id IS NOT NULL`,
        [id]
      );
      if (rowRes.rows.length === 0) {
        failed.push({ id, reason: 'Textbook record not found.' });
        continue;
      }
      const tb = rowRes.rows[0];

      if (params.action === 'publish') {
        if (!tb.book_name || !tb.subject || String(tb.subject).toLowerCase() === 'unclassified') {
          failed.push({ id, reason: 'Metadata incomplete: assign Subject & Title before publishing.' });
          continue;
        }
        if (driveClient) {
          try {
            const check = await driveClient.files.get({
              fileId: tb.google_drive_file_id,
              fields: 'id, trashed',
              supportsAllDrives: true,
            });
            if (!check.data.id || check.data.trashed) {
              failed.push({ id, reason: 'Original PDF is trashed or missing in Google Drive.' });
              continue;
            }
          } catch (driveErr: any) {
            failed.push({ id, reason: `Drive accessibility check failed: ${driveErr?.message || 'Inaccessible'}` });
            continue;
          }
        }
        await dbClient.query(
          `UPDATE textbooks
           SET review_status = 'APPROVED',
               publication_status = 'PUBLISHED',
               drive_available = true,
               published_by = $1,
               published_at = CURRENT_TIMESTAMP,
               updated_at = CURRENT_TIMESTAMP
           WHERE id = $2`,
          [params.adminUsername, id]
        );
        updatedCount += 1;
      } else if (params.action === 'unpublish') {
        await dbClient.query(
          `UPDATE textbooks
           SET publication_status = 'UNPUBLISHED',
               updated_at = CURRENT_TIMESTAMP
           WHERE id = $1`,
          [id]
        );
        updatedCount += 1;
      } else if (params.action === 'approve') {
        await dbClient.query(
          `UPDATE textbooks
           SET review_status = 'APPROVED',
               updated_at = CURRENT_TIMESTAMP
           WHERE id = $1`,
          [id]
        );
        updatedCount += 1;
      } else if (params.action === 'reject') {
        await dbClient.query(
          `UPDATE textbooks
           SET review_status = 'REJECTED',
               publication_status = 'REJECTED',
               updated_at = CURRENT_TIMESTAMP
           WHERE id = $1`,
          [id]
        );
        updatedCount += 1;
      } else if (params.action === 'mark_review') {
        await dbClient.query(
          `UPDATE textbooks
           SET review_status = 'PENDING_REVIEW',
               publication_status = CASE WHEN UPPER(publication_status) = 'PUBLISHED' THEN 'PENDING_REVIEW' ELSE publication_status END,
               updated_at = CURRENT_TIMESTAMP
           WHERE id = $1`,
          [id]
        );
        updatedCount += 1;
      }
    }
    await dbClient.query('COMMIT');
  } catch (txErr) {
    await dbClient.query('ROLLBACK');
    throw txErr;
  } finally {
    dbClient.release();
  }

  return { updatedCount, failed };
}

function normalizeMediumParam(raw?: string): string | null {
  if (!raw || raw === 'all') return null;
  const lower = raw.toLowerCase().trim();
  if (lower.includes('tamil')) return 'Tamil';
  if (lower.includes('english')) return 'English';
  return raw.trim();
}

/**
 * Student Textbook Library query: strictly returns ONLY publication_status = 'PUBLISHED'
 * AND drive_available = true AND deleted_at IS NULL. Supports medium, standard, subject,
 * term, volume, termOrVolume, search, page, and limit.
 */
export async function listPublishedStudentTextbooks(filters?: {
  group?: string;
  standard?: string;
  subject?: string;
  medium?: string;
  term?: string;
  volume?: string;
  termOrVolume?: string;
  unit?: string;
  search?: string;
  page?: number;
  limit?: number;
}): Promise<DriveTextbookRow[]> {
  const result = await queryPublishedStudentTextbooksPaginated(filters);
  return result.items;
}

export async function queryPublishedStudentTextbooksPaginated(filters?: {
  group?: string;
  standard?: string;
  subject?: string;
  medium?: string;
  term?: string;
  volume?: string;
  termOrVolume?: string;
  unit?: string;
  search?: string;
  page?: number;
  limit?: number;
}): Promise<{
  items: DriveTextbookRow[];
  pagination: { page: number; limit: number; total: number; totalPages: number };
}> {
  await ensureDriveOAuthSchema();

  const clauses = [
    'google_drive_file_id IS NOT NULL',
    'deleted_at IS NULL',
    "UPPER(COALESCE(publication_status, '')) = 'PUBLISHED'",
    'COALESCE(drive_available, true) = true',
  ];
  const params: any[] = [];
  let idx = 1;

  if (filters?.group && filters.group !== 'all') {
    clauses.push(`LOWER(group_id) = LOWER($${idx++})`);
    params.push(filters.group);
  }
  if (filters?.standard && filters.standard !== 'all') {
    clauses.push(`standard = $${idx++}`);
    params.push(Number(filters.standard));
  }
  if (filters?.subject && filters.subject !== 'all') {
    clauses.push(`LOWER(subject) = LOWER($${idx++})`);
    params.push(filters.subject.trim());
  }
  const normMed = normalizeMediumParam(filters?.medium);
  if (normMed) {
    clauses.push(`LOWER(medium) = LOWER($${idx++})`);
    params.push(normMed);
  }
  if (filters?.term && filters.term !== 'all') {
    clauses.push(`LOWER(COALESCE(term, '')) = LOWER($${idx++})`);
    params.push(filters.term.trim());
  }
  if (filters?.volume && filters.volume !== 'all') {
    clauses.push(`(LOWER(COALESCE(volume, '')) = LOWER($${idx}) OR LOWER(COALESCE(term, '')) = LOWER($${idx}))`);
    params.push(filters.volume.trim());
    idx += 1;
  }
  if (filters?.termOrVolume && filters.termOrVolume !== 'all') {
    clauses.push(`(LOWER(COALESCE(term, '')) = LOWER($${idx}) OR LOWER(COALESCE(volume, '')) = LOWER($${idx}))`);
    params.push(filters.termOrVolume.trim());
    idx += 1;
  }
  if (filters?.unit && filters.unit !== 'all') {
    clauses.push(`unit = $${idx++}`);
    params.push(Number(filters.unit));
  }
  if (filters?.search && filters.search.trim()) {
    clauses.push(`(book_name ILIKE $${idx} OR file_name ILIKE $${idx} OR subject ILIKE $${idx})`);
    params.push(`%${filters.search.trim()}%`);
    idx += 1;
  }

  const whereSql = clauses.join(' AND ');
  const page = Math.max(1, Number(filters?.page) || 1);
  const limit = Math.min(200, Math.max(1, Number(filters?.limit) || 100));
  const offset = (page - 1) * limit;

  const [countRes, rowsRes] = await Promise.all([
    pool.query(`SELECT COUNT(*)::int AS total FROM textbooks WHERE ${whereSql}`, params),
    pool.query(
      `SELECT * FROM textbooks
       WHERE ${whereSql}
       ORDER BY standard ASC, subject ASC, term ASC NULLS LAST, volume ASC NULLS LAST, book_name ASC
       LIMIT $${idx} OFFSET $${idx + 1}`,
      [...params, limit, offset]
    ),
  ]);

  const total = Number(countRes.rows[0]?.total || 0);
  return {
    items: rowsRes.rows.map(mapTextbookRow),
    pagination: {
      page,
      limit,
      total,
      totalPages: Math.max(1, Math.ceil(total / limit)),
    },
  };
}

/**
 * Dynamic cascading filter options derived strictly from PUBLISHED, Drive-available textbooks.
 */
export async function getPublishedStudentTextbookFilters(filters?: {
  medium?: string;
  standard?: string;
  subject?: string;
  term?: string;
  volume?: string;
}) {
  await ensureDriveOAuthSchema();

  const baseWhere = `
    google_drive_file_id IS NOT NULL
    AND deleted_at IS NULL
    AND UPPER(COALESCE(publication_status, '')) = 'PUBLISHED'
    AND COALESCE(drive_available, true) = true
  `;

  const normMed = normalizeMediumParam(filters?.medium);
  const stdNum = filters?.standard && filters.standard !== 'all' ? Number(filters.standard) : null;
  const subj = filters?.subject && filters.subject !== 'all' ? filters.subject.trim() : null;

  // 1. Mediums across all published textbooks
  const mediumsRes = await pool.query(`
    SELECT
      CASE WHEN LOWER(medium) LIKE '%tamil%' THEN 'Tamil' ELSE 'English' END AS medium,
      COUNT(*)::int AS count
    FROM textbooks
    WHERE ${baseWhere}
    GROUP BY 1
    ORDER BY 1 ASC
  `);

  // 2. Standards available for selected medium
  const stdParams: any[] = [];
  let stdClause = baseWhere;
  if (normMed) {
    stdParams.push(normMed);
    stdClause += ` AND LOWER(medium) = LOWER($${stdParams.length})`;
  }
  const standardsRes = await pool.query(
    `SELECT standard::int AS standard, COUNT(*)::int AS count
     FROM textbooks
     WHERE ${stdClause}
     GROUP BY standard
     ORDER BY standard ASC`,
    stdParams
  );

  // 3. Subjects available for selected medium + standard
  const subjParams: any[] = [...stdParams];
  let subjClause = stdClause;
  if (stdNum && Number.isInteger(stdNum)) {
    subjParams.push(stdNum);
    subjClause += ` AND standard = $${subjParams.length}`;
  }
  const subjectsRes = await pool.query(
    `SELECT subject, COUNT(*)::int AS count
     FROM textbooks
     WHERE ${subjClause} AND subject IS NOT NULL AND TRIM(subject) <> ''
     GROUP BY subject
     ORDER BY subject ASC`,
    subjParams
  );

  // 4. Terms & Volumes available for selected medium + standard + subject
  const tvParams: any[] = [...subjParams];
  let tvClause = subjClause;
  if (subj) {
    tvParams.push(subj);
    tvClause += ` AND LOWER(subject) = LOWER($${tvParams.length})`;
  }
  const tvRes = await pool.query(
    `SELECT term, volume, COUNT(*)::int AS count
     FROM textbooks
     WHERE ${tvClause}
     GROUP BY term, volume`,
    tvParams
  );

  const termCounts = new Map<string, number>();
  const volumeCounts = new Map<string, number>();

  for (const r of tvRes.rows) {
    const t = String(r.term || '').trim();
    const v = String(r.volume || '').trim();
    const cnt = Number(r.count || 0);

    if (/^term\s*\d+/i.test(t)) {
      termCounts.set(t, (termCounts.get(t) || 0) + cnt);
    }
    if (/^vol(?:ume)?\s*\d+/i.test(v)) {
      volumeCounts.set(v, (volumeCounts.get(v) || 0) + cnt);
    } else if (/^vol(?:ume)?\s*\d+/i.test(t)) {
      volumeCounts.set(t, (volumeCounts.get(t) || 0) + cnt);
    }
  }

  const sortNumLabel = (a: string, b: string) => {
    const na = parseInt(a.replace(/\D/g, ''), 10) || 99;
    const nb = parseInt(b.replace(/\D/g, ''), 10) || 99;
    return na - nb || a.localeCompare(b);
  };

  const terms = Array.from(termCounts.entries())
    .sort(([a], [b]) => sortNumLabel(a, b))
    .map(([label, count]) => ({ label, count }));

  const volumes = Array.from(volumeCounts.entries())
    .sort(([a], [b]) => sortNumLabel(a, b))
    .map(([label, count]) => ({ label, count }));

  const structureType: 'term' | 'volume' | 'both' | 'none' =
    terms.length > 0 && volumes.length > 0
      ? 'both'
      : terms.length > 0
        ? 'term'
        : volumes.length > 0
          ? 'volume'
          : 'none';

  const totalPublished = mediumsRes.rows.reduce((sum, r) => sum + Number(r.count || 0), 0);

  return {
    totalPublished,
    mediums: mediumsRes.rows.map((r) => ({ medium: r.medium as 'Tamil' | 'English', count: Number(r.count) })),
    standards: standardsRes.rows.map((r) => ({ standard: Number(r.standard), count: Number(r.count) })),
    subjects: subjectsRes.rows.map((r) => ({ subject: String(r.subject), count: Number(r.count) })),
    terms,
    volumes,
    structureType,
  };
}

export async function getPublishedStudentTextbookById(id: number): Promise<DriveTextbookRow | null> {
  await ensureDriveOAuthSchema();
  const res = await pool.query(
    `SELECT * FROM textbooks
     WHERE id = $1
       AND google_drive_file_id IS NOT NULL
       AND deleted_at IS NULL
       AND UPPER(COALESCE(publication_status, '')) = 'PUBLISHED'
       AND COALESCE(drive_available, true) = true
     LIMIT 1`,
    [id]
  );
  return res.rows.length > 0 ? mapTextbookRow(res.rows[0]) : null;
}

export interface DrivePdfStreamResult {
  stream: Readable;
  fileName: string;
  fileSize: number;
  contentLength?: number;
  contentRange?: string;
  mimeType: string;
  statusCode: number;
}

/**
 * Verifies Google Drive file metadata & streams binary media via Bearer token with HTTP Range support
 * and single automatic retry on HTTP 401 after forced token refresh.
 */
export async function streamDriveFileById(params: {
  fileId: string;
  fallbackFileName?: string;
  fallbackFileSize?: number;
  rangeHeader?: string;
  oauthClientFactory?: (redirectUri: string) => OAuth2Client;
}): Promise<DrivePdfStreamResult> {
  const fileId = String(params.fileId || '').trim();
  if (!fileId) {
    const err: any = new Error('Google Drive file ID is missing.');
    err.statusCode = 404;
    throw err;
  }

  try {
    return await executeWithDriveAuthRetry(
      async ({ client, accessToken }) => {
        const drive = google.drive({ version: 'v3', auth: client });
        const meta = await drive.files.get({
          fileId,
          fields: 'id, name, mimeType, size, trashed, capabilities(canDownload)',
          supportsAllDrives: true,
        });

        if (!meta.data?.id || meta.data.trashed) {
          const err: any = new Error('PDF file does not exist or has been trashed in Google Drive.');
          err.statusCode = 404;
          err.uiStatus = 'CONNECTION_FAILED';
          throw err;
        }

        const driveMime = String(meta.data.mimeType || 'application/pdf').toLowerCase();
        const driveName = String(meta.data.name || params.fallbackFileName || 'textbook.pdf').trim();
        if (driveMime !== 'application/pdf' && !driveName.toLowerCase().endsWith('.pdf')) {
          const err: any = new Error(`Expected PDF file in Google Drive, found MIME type "${driveMime}".`);
          err.statusCode = 422;
          throw err;
        }

        const totalSize = meta.data.size ? Number(meta.data.size) : Number(params.fallbackFileSize || 0);
        const safeName = driveName.toLowerCase().endsWith('.pdf') ? driveName : `${driveName}.pdf`;

        const bearerToken =
          accessToken || (await client.getAccessToken().catch(() => ({ token: null })))?.token || '';
        if (!bearerToken) {
          const err: any = new Error('Failed to acquire Google Drive OAuth access token.');
          err.statusCode = 401;
          err.uiStatus = 'TOKEN_EXPIRED';
          throw err;
        }

        const requestHeaders: Record<string, string> = {
          Authorization: `Bearer ${bearerToken}`,
        };
        if (params.rangeHeader) {
          requestHeaders['Range'] = params.rangeHeader;
        }

        const mediaUrl = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media&supportsAllDrives=true`;
        const driveRes = await fetch(mediaUrl, {
          method: 'GET',
          headers: requestHeaders,
          signal: AbortSignal.timeout(45_000),
        });

        if (driveRes.status === 401) {
          const err: any = new Error('Google Drive returned 401 Unauthorized on media stream.');
          err.statusCode = 401;
          throw err;
        }

        if (!driveRes.ok && driveRes.status !== 206) {
          const errText = await driveRes.text().catch(() => '');
          const err: any = new Error(
            `Google Drive media stream failed (HTTP ${driveRes.status}): ${errText.slice(0, 200)}`
          );
          err.statusCode = driveRes.status;
          throw err;
        }

        if (!driveRes.body) {
          const err: any = new Error('Google Drive returned an empty PDF response body.');
          err.statusCode = 502;
          throw err;
        }

        const contentRange = driveRes.headers.get('content-range') || undefined;
        const contentLengthHeader = driveRes.headers.get('content-length');
        const contentLength = contentLengthHeader
          ? parseInt(contentLengthHeader, 10)
          : totalSize > 0
          ? totalSize
          : undefined;
        const statusCode = driveRes.status === 206 && contentRange ? 206 : 200;

        return {
          stream: Readable.fromWeb(driveRes.body as any),
          fileName: safeName,
          fileSize: totalSize,
          contentLength,
          contentRange,
          mimeType: 'application/pdf',
          statusCode,
        };
      },
      { oauthClientFactory: params.oauthClientFactory }
    );
  } catch (err: any) {
    const classified = classifyDriveApiErrorForHttp(err);
    const outErr: any = new Error(classified.message);
    outErr.statusCode = classified.statusCode;
    outErr.uiStatus = classified.uiStatus;
    outErr.errorCategory = classified.errorCategory;
    throw outErr;
  }
}

/**
 * Streams a Google Drive PDF directly as a Node Readable stream (zero full-file buffering in RAM).
 * Enforces publication_status = 'PUBLISHED' for student requests!
 */
export async function openDriveTextbookPdfStream(params: {
  textbookId: number;
  isAdmin: boolean;
  rangeHeader?: string;
  incrementDownloadCount?: boolean;
}): Promise<DrivePdfStreamResult> {
  await ensureDriveOAuthSchema();

  const res = await pool.query(
    `SELECT id, book_name, file_name, file_size, google_drive_file_id, publication_status, drive_available
     FROM textbooks
     WHERE id = $1 AND google_drive_file_id IS NOT NULL AND deleted_at IS NULL
     LIMIT 1`,
    [params.textbookId]
  );
  if (res.rows.length === 0) {
    const err: any = new Error('Textbook not found.');
    err.statusCode = 404;
    throw err;
  }

  const row = res.rows[0];
  if (!params.isAdmin && String(row.publication_status || '').toUpperCase() !== 'PUBLISHED') {
    const err: any = new Error('This textbook is not published in the Student Textbook Library.');
    err.statusCode = 403;
    throw err;
  }
  if (row.drive_available === false) {
    const err: any = new Error('Original Google Drive PDF is currently unavailable.');
    err.statusCode = 404;
    throw err;
  }

  const rawName = String(row.file_name || `${row.book_name || 'textbook'}.pdf`).trim();
  const safeName = rawName.toLowerCase().endsWith('.pdf') ? rawName : `${rawName}.pdf`;

  const streamed = await streamDriveFileById({
    fileId: row.google_drive_file_id,
    fallbackFileName: safeName,
    fallbackFileSize: Number(row.file_size || 0),
    rangeHeader: params.rangeHeader,
  });

  if (params.incrementDownloadCount) {
    pool
      .query(`UPDATE textbooks SET download_count = COALESCE(download_count, 0) + 1 WHERE id = $1`, [row.id])
      .catch(() => {});
  }

  return streamed;
}

/**
 * Shared Express HTTP streamer for PDF preview (`inline`) and download (`attachment`).
 * Supports HTTP Range (`206 Partial Content`), safe filenames, Content-Length, Accept-Ranges,
 * private caching for preview streams, and safe stream teardown on client disconnect.
 */
export function sendDrivePdfHttpResponse(
  req: { on: (event: string, listener: () => void) => void },
  res: {
    status: (code: number) => any;
    setHeader: (name: string, value: string) => void;
    headersSent: boolean;
    json: (body: any) => any;
    end: () => void;
  },
  streamed: DrivePdfStreamResult,
  isDownload: boolean
): void {
  const safeAscii = streamed.fileName.replace(/["\\\r\n]/g, '_');
  const effectiveLength = streamed.contentLength ?? (streamed.fileSize > 0 ? streamed.fileSize : undefined);

  res.status(streamed.statusCode === 206 && streamed.contentRange ? 206 : 200);
  res.setHeader('Content-Type', streamed.mimeType || 'application/pdf');
  res.setHeader(
    'Content-Disposition',
    `${isDownload ? 'attachment' : 'inline'}; filename="${safeAscii}"; filename*=UTF-8''${encodeURIComponent(streamed.fileName)}`
  );
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader(
    'Cache-Control',
    isDownload ? 'private, no-store' : 'private, max-age=300'
  );
  if (effectiveLength && effectiveLength > 0) {
    res.setHeader('Content-Length', String(effectiveLength));
  }
  if (streamed.contentRange) {
    res.setHeader('Content-Range', streamed.contentRange);
  }

  req.on('close', () => {
    if (typeof (streamed.stream as any).destroy === 'function') {
      (streamed.stream as any).destroy();
    }
  });
  streamed.stream.on('error', () => {
    if (!res.headersSent) {
      res.status(502).json({ status: 'error', message: 'Failed to stream PDF from Google Drive.' });
    } else {
      res.end();
    }
  });
  streamed.stream.pipe(res as any);
}

export interface TextbookDriveAuditItem {
  id: number;
  bookName: string;
  standard: number;
  subject: string;
  medium: string;
  publicationStatus: string;
  googleDriveFileId: string;
  accessible: boolean;
  mimeType: string | null;
  fileSize: number;
  trashed: boolean;
  canDownload: boolean;
  failureCategory: string | null;
  errorMessage: string | null;
}

export interface TextbookDriveAuditReport {
  testedAt: string;
  accountEmail: string | null;
  totalChecked: number;
  accessibleCount: number;
  inaccessibleCount: number;
  failureBreakdown: Record<string, number>;
  items: TextbookDriveAuditItem[];
}

/**
 * Lightweight batch verification of all active textbook records in PostgreSQL against Google Drive
 * (verifies existence, read permission, MIME type = application/pdf, trashed = false, canDownload, and size)
 * without downloading all full PDF payloads. Persists summary metrics to google_drive_connections.
 */
export async function auditAllDriveTextbooksAccess(options?: {
  onlyAvailable?: boolean;
  sampleStreamBytesCheckCount?: number;
}): Promise<TextbookDriveAuditReport> {
  await ensureDriveOAuthSchema();

  const whereExtra = options?.onlyAvailable ? 'AND COALESCE(drive_available, true) = true' : '';
  const rowsRes = await pool.query(
    `SELECT id, book_name, standard, subject, medium, publication_status, google_drive_file_id, file_size, drive_available
     FROM textbooks
     WHERE google_drive_file_id IS NOT NULL AND deleted_at IS NULL ${whereExtra}
     ORDER BY standard ASC, medium ASC, subject ASC, id ASC`
  );

  const { client, connection } = await getAuthenticatedDriveClient();
  const drive = google.drive({ version: 'v3', auth: client });

  const items: TextbookDriveAuditItem[] = [];
  const failureBreakdown: Record<string, number> = {};
  let accessibleCount = 0;
  let inaccessibleCount = 0;

  const CONCURRENCY = 6;
  const rows = rowsRes.rows;

  for (let i = 0; i < rows.length; i += CONCURRENCY) {
    const chunk = rows.slice(i, i + CONCURRENCY);
    const results = await Promise.all(
      chunk.map(async (row: any): Promise<TextbookDriveAuditItem> => {
        const fileId = String(row.google_drive_file_id || '');
        try {
          const meta = await drive.files.get({
            fileId,
            fields: 'id, name, mimeType, size, trashed, capabilities(canDownload)',
            supportsAllDrives: true,
          });
          const mimeType = String(meta.data?.mimeType || '');
          const trashed = Boolean(meta.data?.trashed);
          const canDownload = meta.data?.capabilities?.canDownload !== false;
          const fileSize = Number(meta.data?.size || row.file_size || 0);

          let failureCategory: string | null = null;
          let errorMessage: string | null = null;

          if (trashed) {
            failureCategory = 'TRASHED';
            errorMessage = 'File is in Google Drive Trash.';
          } else if (mimeType !== 'application/pdf') {
            failureCategory = 'INVALID_MIME_TYPE';
            errorMessage = `Unexpected MIME type: ${mimeType || 'unknown'}`;
          } else if (!canDownload) {
            failureCategory = 'DOWNLOAD_DISABLED';
            errorMessage = 'Google Drive file capabilities forbid download.';
          }

          const accessible = !failureCategory;
          if (accessible && fileSize > 0 && Number(row.file_size || 0) !== fileSize) {
            pool
              .query(`UPDATE textbooks SET file_size = $1 WHERE id = $2`, [fileSize, row.id])
              .catch(() => {});
          }

          return {
            id: Number(row.id),
            bookName: String(row.book_name || ''),
            standard: Number(row.standard || 6),
            subject: String(row.subject || ''),
            medium: String(row.medium || 'English'),
            publicationStatus: String(row.publication_status || 'PENDING_REVIEW'),
            googleDriveFileId: fileId,
            accessible,
            mimeType,
            fileSize,
            trashed,
            canDownload,
            failureCategory,
            errorMessage,
          };
        } catch (err: any) {
          const classified = classifyDriveApiErrorForHttp(err);
          return {
            id: Number(row.id),
            bookName: String(row.book_name || ''),
            standard: Number(row.standard || 6),
            subject: String(row.subject || ''),
            medium: String(row.medium || 'English'),
            publicationStatus: String(row.publication_status || 'PENDING_REVIEW'),
            googleDriveFileId: fileId,
            accessible: false,
            mimeType: null,
            fileSize: Number(row.file_size || 0),
            trashed: false,
            canDownload: false,
            failureCategory: classified.errorCategory,
            errorMessage: classified.message,
          };
        }
      })
    );

    for (const item of results) {
      items.push(item);
      if (item.accessible) {
        accessibleCount += 1;
      } else {
        inaccessibleCount += 1;
        const cat = item.failureCategory || 'UNKNOWN';
        failureBreakdown[cat] = (failureBreakdown[cat] || 0) + 1;
      }
    }
  }

  const testedAt = new Date().toISOString();
  await pool
    .query(
      `UPDATE google_drive_connections
       SET last_pdf_test_at = CURRENT_TIMESTAMP,
           accessible_pdfs_count = $1,
           inaccessible_pdfs_count = $2,
           last_audit_summary = $3::jsonb,
           updated_at = CURRENT_TIMESTAMP
       WHERE id = $4`,
      [
        accessibleCount,
        inaccessibleCount,
        JSON.stringify({ testedAt, totalChecked: items.length, accessibleCount, inaccessibleCount, failureBreakdown }),
        connection.id,
      ]
    )
    .catch(() => {});

  return {
    testedAt,
    accountEmail: connection?.account_email || null,
    totalChecked: items.length,
    accessibleCount,
    inaccessibleCount,
    failureBreakdown,
    items,
  };
}

export async function getDriveConnectionSummary(reqHostHint?: string): Promise<DriveConnectionSummary> {
  await ensureDriveOAuthSchema();
  const cfg = validateDriveOAuthConfig(reqHostHint);

  const connRes = await pool.query(`SELECT * FROM google_drive_connections ORDER BY updated_at DESC LIMIT 1`);
  const conn = connRes.rows[0] || null;
  const connEmail = conn?.account_email ? String(conn.account_email).trim().toLowerCase() : null;

  const [countsRes, lastLogRes, lastSuccessRes, failedLogsRes] = await Promise.all([
    pool.query(
      `
      SELECT
        COUNT(*) FILTER (WHERE google_drive_file_id IS NOT NULL AND deleted_at IS NULL)::int AS synced_total,
        COUNT(*) FILTER (WHERE google_drive_file_id IS NOT NULL AND deleted_at IS NULL AND COALESCE(drive_available, true) = true AND COALESCE(is_invalid_pdf, false) = false)::int AS valid_metadata_total,
        COUNT(*) FILTER (WHERE google_drive_file_id IS NOT NULL AND deleted_at IS NULL AND UPPER(COALESCE(publication_status, 'PENDING_REVIEW')) = 'PENDING_REVIEW')::int AS pending_review,
        COUNT(*) FILTER (WHERE google_drive_file_id IS NOT NULL AND deleted_at IS NULL AND UPPER(COALESCE(review_status, '')) = 'APPROVED')::int AS approved,
        COUNT(*) FILTER (WHERE google_drive_file_id IS NOT NULL AND deleted_at IS NULL AND UPPER(COALESCE(publication_status, '')) = 'PUBLISHED' AND COALESCE(drive_available, true) = true AND COALESCE(is_invalid_pdf, false) = false)::int AS published,
        COUNT(*) FILTER (WHERE google_drive_file_id IS NOT NULL AND deleted_at IS NULL AND UPPER(COALESCE(publication_status, '')) = 'REJECTED')::int AS rejected,
        COUNT(*) FILTER (WHERE google_drive_file_id IS NOT NULL AND deleted_at IS NULL AND (drive_available = false OR UPPER(COALESCE(publication_status, '')) = 'UNAVAILABLE'))::int AS unavailable_files,
        COUNT(*) FILTER (WHERE google_drive_file_id IS NOT NULL AND deleted_at IS NULL AND COALESCE(is_invalid_pdf, false) = true)::int AS invalid_pdf_count,
        COUNT(DISTINCT standard) FILTER (WHERE google_drive_file_id IS NOT NULL AND deleted_at IS NULL AND COALESCE(drive_available, true) = true)::int AS standards_covered,
        COALESCE(SUM(file_size) FILTER (WHERE google_drive_file_id IS NOT NULL AND deleted_at IS NULL), 0)::bigint AS cached_storage_bytes,
        COUNT(*) FILTER (WHERE google_drive_file_id IS NOT NULL AND deleted_at IS NULL AND $1::text IS NOT NULL AND LOWER(COALESCE(drive_account_email, '')) = LOWER($1))::int AS acct_total,
        COUNT(*) FILTER (WHERE google_drive_file_id IS NOT NULL AND deleted_at IS NULL AND $1::text IS NOT NULL AND LOWER(COALESCE(drive_account_email, '')) = LOWER($1) AND COALESCE(drive_available, true) = true AND COALESCE(is_invalid_pdf, false) = false)::int AS acct_valid,
        COUNT(*) FILTER (WHERE google_drive_file_id IS NOT NULL AND deleted_at IS NULL AND $1::text IS NOT NULL AND LOWER(COALESCE(drive_account_email, '')) = LOWER($1) AND COALESCE(drive_available, true) = true AND UPPER(COALESCE(publication_status, 'PENDING_REVIEW')) = 'PENDING_REVIEW')::int AS acct_pending,
        COUNT(*) FILTER (WHERE google_drive_file_id IS NOT NULL AND deleted_at IS NULL AND $1::text IS NOT NULL AND LOWER(COALESCE(drive_account_email, '')) = LOWER($1) AND COALESCE(drive_available, true) = true AND UPPER(COALESCE(publication_status, '')) = 'PUBLISHED' AND COALESCE(is_invalid_pdf, false) = false)::int AS acct_published,
        COUNT(*) FILTER (WHERE google_drive_file_id IS NOT NULL AND $1::text IS NOT NULL AND LOWER(COALESCE(drive_account_email, '')) = LOWER($1) AND ((deleted_at IS NULL AND (drive_available = false OR UPPER(COALESCE(publication_status, '')) = 'UNAVAILABLE')) OR cleanup_reason = 'MISSING_OR_DELETED_IN_DRIVE'))::int AS acct_missing,
        COUNT(*) FILTER (WHERE google_drive_file_id IS NOT NULL AND $1::text IS NOT NULL AND LOWER(COALESCE(drive_account_email, '')) = LOWER($1) AND (COALESCE(is_invalid_pdf, false) = true OR cleanup_reason = 'INVALID_OR_UNSUPPORTED_FILE_TYPE'))::int AS acct_invalid_pdf,
        COUNT(DISTINCT standard) FILTER (WHERE google_drive_file_id IS NOT NULL AND deleted_at IS NULL AND $1::text IS NOT NULL AND LOWER(COALESCE(drive_account_email, '')) = LOWER($1) AND COALESCE(drive_available, true) = true)::int AS acct_standards
      FROM textbooks
      `,
      [connEmail]
    ),
    pool.query(`
      SELECT status, discovered_count, duplicate_count, invalid_pdf_count, completed_at, started_at, error_details
      FROM google_drive_textbook_sync_logs
      ORDER BY started_at DESC LIMIT 1
    `),
    pool.query(`
      SELECT completed_at, started_at, discovered_count
      FROM google_drive_textbook_sync_logs
      WHERE status = 'SYNC_COMPLETED'
      ORDER BY completed_at DESC NULLS LAST, started_at DESC LIMIT 1
    `),
    pool.query(`
      SELECT COUNT(*)::int AS failed_runs
      FROM google_drive_textbook_sync_logs
      WHERE status = 'SYNC_FAILED'
    `),
  ]);

  const countsRow = countsRes.rows[0] || {};
  const lastLog = lastLogRes.rows[0] || null;
  const lastSuccess = lastSuccessRes.rows[0] || null;

  let uiStatus: DriveUiStatus = 'NOT_CONNECTED';
  let oauthStatus: DriveUiStatus = 'DISCONNECTED';
  let tokenStatus: 'VALID' | 'EXPIRED' | 'REVOKED' | 'MISSING' = 'MISSING';

  if (!conn) {
    uiStatus = 'NOT_CONNECTED';
    oauthStatus = 'DISCONNECTED';
    tokenStatus = 'MISSING';
  } else if (conn.connection_status === 'REAUTHORIZATION_REQUIRED') {
    uiStatus = 'REAUTHORIZATION_REQUIRED';
    oauthStatus = 'REAUTHORIZATION_REQUIRED';
    tokenStatus = 'REVOKED';
  } else if (conn.connection_status === 'TOKEN_EXPIRED') {
    uiStatus = 'TOKEN_EXPIRED';
    oauthStatus = 'TOKEN_EXPIRED';
    tokenStatus = 'EXPIRED';
  } else if (
    conn.connection_status === 'REFRESH_FAILED' ||
    conn.connection_status === 'DRIVE_PERMISSION_ERROR' ||
    conn.connection_status === 'QUOTA_EXCEEDED' ||
    conn.connection_status === 'DRIVE_API_UNAVAILABLE'
  ) {
    uiStatus = conn.connection_status as DriveUiStatus;
    oauthStatus = uiStatus;
    tokenStatus = conn.connection_status === 'REFRESH_FAILED' ? 'EXPIRED' : 'VALID';
  } else if (conn.connection_status === 'CONNECTION_FAILED') {
    uiStatus = 'CONNECTION_FAILED';
    oauthStatus = 'CONNECTION_FAILED';
    tokenStatus = 'VALID';
  } else if (conn.connection_status === 'VERIFIED' && conn.drive_api_accessible) {
    uiStatus = 'VERIFIED';
    oauthStatus = 'VERIFIED';
    tokenStatus = 'VALID';
  } else {
    uiStatus = 'CONNECTED';
    oauthStatus = 'CONNECTED';
    tokenStatus = 'VALID';
  }

  const isOAuthConnected = Boolean(conn && ['CONNECTED', 'VERIFIED'].includes(uiStatus));
  const folderAccessible = Boolean(conn?.folder_accessible);
  const driveApiAccessible = Boolean(conn?.drive_api_accessible);
  const driveApiVerified = Boolean(isOAuthConnected && driveApiAccessible && folderAccessible);
  const isConnected = driveApiVerified;

  if (isOAuthConnected && driveApiAccessible && !folderAccessible) {
    uiStatus = 'DRIVE_PERMISSION_ERROR';
    oauthStatus = 'DRIVE_PERMISSION_ERROR';
  }

  const syncedTotal = Number(countsRow.synced_total || 0);
  const cachedStorageBytes = Number(countsRow.cached_storage_bytes || 0);

  // Strictly separate live Drive counts/bytes from cached PostgreSQL metadata!
  // Never report cached DB rows (e.g. 256) as live Google Drive counts when disconnected or unverified.
  const hasLiveScan = Boolean(isConnected && conn?.live_drive_scanned_at);
  const liveDrivePdfCount = hasLiveScan ? Number(conn?.live_drive_pdf_count ?? 0) : 0;
  const liveDriveStorageBytes = hasLiveScan
    ? conn?.live_drive_storage_bytes != null
      ? Number(conn.live_drive_storage_bytes)
      : 0
    : null;
  const accessibleFilesCount = isConnected ? Number(conn?.accessible_pdfs_count ?? 0) : 0;
  const inaccessibleFilesCount = isConnected ? Number(conn?.inaccessible_pdfs_count ?? 0) : 0;

  const lastSuccessTs = lastSuccess?.completed_at || lastSuccess?.started_at || null;
  const folderNameResolved =
    conn?.folder_name || cleanEnvValue(process.env.GOOGLE_DRIVE_TEXTBOOKS_FOLDER_NAME) || DEFAULT_TEXTBOOKS_FOLDER_NAME;
  const disconnectedMessage = isConnected
    ? null
    : uiStatus === 'DRIVE_PERMISSION_ERROR'
    ? `Google Drive Folder Inaccessible — Target folder "${folderNameResolved}" is inaccessible or lacks read permission. Check folder sharing/permissions and retry.`
    : uiStatus === 'TOKEN_EXPIRED' || uiStatus === 'REAUTHORIZATION_REQUIRED' || uiStatus === 'REFRESH_FAILED'
    ? 'Google Drive Authorization Expired — Reauthorize your Google Drive account to view and manage your PDF textbooks.'
    : 'Google Drive Not Connected — Connect your Google Drive account to view and manage your PDF textbooks.';

  const duplicateFilesCount = isConnected
    ? Number(conn?.duplicate_files_count ?? lastLog?.duplicate_count ?? 0)
    : 0;
  const missingDriveFilesCount = isConnected
    ? Math.max(Number(countsRow.acct_missing || 0), Number(conn?.missing_files_count ?? 0))
    : 0;
  const invalidPdfCount = isConnected
    ? Number(countsRow.acct_invalid_pdf || 0) + Number(conn?.invalid_pdf_count ?? 0)
    : 0;

  return {
    status: uiStatus,
    oauthStatus,
    connected: isConnected,
    driveConnected: isConnected,
    driveApiVerified,
    countsVisible: isConnected,
    verified: isConnected && uiStatus === 'VERIFIED',
    oauthRequired: !isConnected,
    configured: cfg.valid,
    accountEmail: isConnected ? connEmail : conn?.account_email || null,
    accountId: isConnected ? conn?.account_id || connEmail : conn?.account_id || null,
    accountName: conn?.account_name || null,
    disconnectedMessage,
    adminId: conn?.admin_id ?? null,
    adminUsername: conn?.admin_username || null,
    oauthVerified: isOAuthConnected,
    driveApiAccessible: isOAuthConnected ? driveApiAccessible : false,
    tokenStatus,
    folderAccessible: isConnected ? folderAccessible : false,
    folderId: conn?.folder_id || cleanEnvValue(process.env.GOOGLE_DRIVE_TEXTBOOKS_FOLDER_ID) || null,
    folderName: conn?.folder_name || cleanEnvValue(process.env.GOOGLE_DRIVE_TEXTBOOKS_FOLDER_NAME) || DEFAULT_TEXTBOOKS_FOLDER_NAME,
    redirectUri: cfg.redirectUri,
    scopes: DRIVE_OAUTH_SCOPES,
    connectedAt: conn?.connected_at ? new Date(conn.connected_at).toISOString() : null,
    lastVerifiedAt: conn?.last_verified_at ? new Date(conn.last_verified_at).toISOString() : null,
    lastSyncAt: lastLog?.completed_at || lastLog?.started_at || null,
    lastSuccessfulSyncAt: lastSuccessTs ? new Date(lastSuccessTs).toISOString() : null,
    lastPdfTestAt: conn?.last_pdf_test_at ? new Date(conn.last_pdf_test_at).toISOString() : null,
    liveDriveScannedAt: hasLiveScan && conn?.live_drive_scanned_at ? new Date(conn.live_drive_scanned_at).toISOString() : null,
    liveDrivePdfCount,
    liveDrivePdfCountAvailable: hasLiveScan,
    liveDriveStorageBytes,
    accessiblePdfsCount: accessibleFilesCount,
    inaccessiblePdfsCount: inaccessibleFilesCount,
    accessibleFilesCount,
    inaccessibleFilesCount,
    lastError: conn?.last_error || (lastLog?.status === 'SYNC_FAILED' ? lastLog.error_details : null) || (!cfg.valid ? cfg.errors.join(' ') : null),
    cachedMetadata: {
      totalRecords: syncedTotal,
      publishedRecords: Number(countsRow.published || 0),
      pendingReviewRecords: Number(countsRow.pending_review || 0),
      approvedRecords: Number(countsRow.approved || 0),
      rejectedRecords: Number(countsRow.rejected || 0),
      unavailableRecords: Number(countsRow.unavailable_files || 0),
      cachedStorageBytes,
    },
    counts: {
      drivePdfsDiscovered: liveDrivePdfCount,
      synchronizedBooks: isConnected ? Number(countsRow.acct_valid || 0) : 0,
      pendingReview: isConnected ? Number(countsRow.acct_pending || 0) : 0,
      approved: isConnected ? Number(countsRow.approved || 0) : 0,
      publishedTextbooks: isConnected ? Number(countsRow.acct_published || 0) : 0,
      rejected: isConnected ? Number(countsRow.rejected || 0) : 0,
      failedSync: Number(failedLogsRes.rows[0]?.failed_runs || 0),
      unavailableFiles: isConnected ? missingDriveFilesCount : 0,
    },
    verifiedCounts: {
      actualDrivePdfCount: liveDrivePdfCount,
      validMetadataCount: isConnected ? Number(countsRow.acct_valid || 0) : 0,
      pendingReviewCount: isConnected ? Number(countsRow.acct_pending || 0) : 0,
      publishedCount: isConnected ? Number(countsRow.acct_published || 0) : 0,
      duplicateFilesCount,
      missingDriveFilesCount,
      invalidPdfCount,
      standardsCoveredCount: isConnected ? Number(countsRow.acct_standards || 0) : 0,
    },
  };
}

export async function getDriveSyncLogs(limit = 20) {
  await ensureDriveOAuthSchema();
  const safeLimit = Math.min(100, Math.max(1, Number(limit) || 20));
  const res = await pool.query(
    `SELECT id, admin_id, admin_username, folder_id, folder_name, status,
            discovered_count, inserted_count, updated_count, unchanged_count,
            missing_count, failed_count, error_details, started_at, completed_at
     FROM google_drive_textbook_sync_logs
     ORDER BY started_at DESC
     LIMIT $1`,
    [safeLimit]
  );
  return res.rows;
}

export async function disconnectDriveConnection(): Promise<{ disconnected: boolean }> {
  await ensureDriveOAuthSchema();
  const res = await pool.query(`DELETE FROM google_drive_connections RETURNING id`);
  return { disconnected: res.rows.length > 0 };
}
