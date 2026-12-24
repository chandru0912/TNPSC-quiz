import { Router, Request, Response, NextFunction } from 'express';
import pool from '../db';
import { verifyAdminToken, requireStudentOrAdminAuth, AuthenticatedRequest } from '../middleware/auth';
import {
  applyDriveTextbookWorkflowAction,
  auditAllDriveTextbooksAccess,
  createDriveAuthorizationUrl,
  disconnectDriveConnection,
  DRIVE_OAUTH_SCOPES,
  getConnectedDriveAccountIdentity,
  getDriveConnectionSummary,
  getDriveSyncLogs,
  handleDriveOAuthCallback,
  listDriveFolders,
  listDriveTextbooksForAdmin,
  mapGoogleOAuthErrorToDiagnostic,
  openDriveTextbookPdfStream,
  resolveCanonicalRedirectUri,
  resolveSafeFrontendOrigin,
  resyncSingleDriveTextbook,
  sendDrivePdfHttpResponse,
  syncDriveTextbooksMetadata,
  updateDriveTextbookMetadataById,
  validateDriveOAuthConfig,
  verifyLiveDriveConnection,
  verifySignedOAuthState,
} from '../services/driveOAuthService';
import {
  bulkPublishDriveTextbooks,
  bulkSoftDeleteDriveTextbooks,
  bulkUnpublishDriveTextbooks,
  BulkSelectionScope,
  getDriveTextbookAuditLogs,
  getDriveTextbookCounts,
  queryDriveTextbooksPaginated,
  restoreTrashedDriveTextbooks,
} from '../services/driveBulkTextbookService';
import {
  extractAndPersistPdf,
  getExtractionStatus,
  getExtractedPages,
  extractAllPendingMaterials,
  getOverallExtractionOverview,
  retryAllFailedPages,
} from '../services/pdfExtractionService';
import {
  initiateResumableUpload,
  verifyUploadedFile,
  deleteDriveFile,
} from '../services/googleDriveService';
import { classifyPdf } from '../services/bulkClassificationService';

const router = Router();

/**
 * Strict Admin authentication for all Google Drive OAuth, Sync & Textbook Review routes.
 */
export function requireDriveAdminAuth(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  const authHeader = req.headers.authorization;
  let token = '';
  if (authHeader && authHeader.startsWith('Bearer ')) {
    token = authHeader.substring(7).trim();
  } else if (typeof req.query?.token === 'string' && req.query.token.trim()) {
    token = req.query.token.trim();
  }

  if (!token) {
    return res.status(401).json({
      status: 'error',
      message: 'Unauthorized: Administrator authentication is required for Google Drive management.',
    });
  }

  const verified = verifyAdminToken(token);
  if (!verified) {
    return res.status(401).json({
      status: 'error',
      message: 'Unauthorized: Invalid or expired administrator session token.',
    });
  }

  const role = String(verified.role || '').toLowerCase();
  if (!['admin', 'super_admin', 'editor'].includes(role)) {
    return res.status(403).json({
      status: 'error',
      message: 'Forbidden: Only authorized administrators may manage Google Drive integration.',
    });
  }

  req.adminUser = verified;
  return next();
}

/**
 * Strict Super Admin authorization for global / destructive bulk textbook operations.
 */
export function requireSuperAdminDriveAuth(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  return requireDriveAdminAuth(req, res, () => {
    const role = String(req.adminUser?.role || '').toLowerCase();
    if (role !== 'super_admin') {
      return res.status(403).json({
        status: 'error',
        message: 'Forbidden: Only Super Admin can perform bulk publish, unpublish, or deletion operations.',
      });
    }
    return next();
  });
}

router.use((_req: Request, res: Response, next: NextFunction) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  next();
});

router.get(['/oauth/start', '/auth/url'], requireDriveAdminAuth, (req: AuthenticatedRequest, res: Response) => {
  try {
    const reqHost = String(req.headers['x-forwarded-host'] || req.headers.host || '');
    const originHint =
      typeof req.query.origin === 'string' && req.query.origin.trim()
        ? req.query.origin.trim()
        : typeof req.headers.referer === 'string'
        ? req.headers.referer
        : undefined;

    const { authUrl, redirectUri } = createDriveAuthorizationUrl({
      adminId: Number((req.adminUser as any)?.id ?? (req.adminUser as any)?.adminId) || null,
      adminUsername: req.adminUser?.username || 'admin',
      frontendOrigin: originHint,
      reqHostHint: reqHost,
    });

    return res.status(200).json({ status: 'success', data: { authUrl, redirectUri } });
  } catch (err: any) {
    return res.status(err?.statusCode || 500).json({
      status: 'error',
      message: err?.message || 'Failed to initiate Google Drive OAuth flow.',
    });
  }
});

router.get(['/oauth/diagnose', '/config-check'], requireDriveAdminAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const reqHost = String(req.headers['x-forwarded-host'] || req.headers.host || '');
    const cfg = validateDriveOAuthConfig(reqHost);
    const summary = await getDriveConnectionSummary(reqHost);
    const maskedClientId = cfg.clientId
      ? `${cfg.clientId.slice(0, 14)}...${cfg.clientId.slice(-24)}`
      : null;

    return res.status(200).json({
      status: 'success',
      data: {
        valid: cfg.valid,
        environment: cfg.environment,
        maskedClientId,
        redirectUri: cfg.redirectUri,
        scopes: DRIVE_OAUTH_SCOPES,
        errors: cfg.errors,
        connection: summary,
      },
    });
  } catch (err: any) {
    return res.status(500).json({ status: 'error', message: err?.message || 'Diagnostics failed.' });
  }
});

router.get(['/oauth/callback', '/callback'], async (req: Request, res: Response) => {
  const { code, state, error: googleError } = req.query;
  const reqHost = String(req.headers['x-forwarded-host'] || req.headers.host || '');
  const canonicalRedirect = resolveCanonicalRedirectUri(reqHost);

  let safeFrontend = resolveSafeFrontendOrigin(null);
  if (typeof state === 'string' && state.trim()) {
    const preCheck = verifySignedOAuthState(state.trim());
    if (preCheck.valid && preCheck.payload?.frontendOrigin) {
      safeFrontend = resolveSafeFrontendOrigin(preCheck.payload.frontendOrigin);
    }
  }

  const textbookMgmtUrl = `${safeFrontend}/admin/textbook-management`;

  if (googleError) {
    const diagnostic = mapGoogleOAuthErrorToDiagnostic(String(googleError), canonicalRedirect);
    return res.redirect(`${textbookMgmtUrl}?drive_status=error&drive_error=${encodeURIComponent(diagnostic)}`);
  }

  if (typeof code !== 'string' || !code.trim() || typeof state !== 'string' || !state.trim()) {
    return res.redirect(
      `${textbookMgmtUrl}?drive_status=error&drive_error=${encodeURIComponent('Missing authorization code or OAuth state parameter.')}`
    );
  }

  try {
    const result = await handleDriveOAuthCallback({
      code: code.trim(),
      state: state.trim(),
      reqHostHint: reqHost,
    });

    const redirectBase = `${resolveSafeFrontendOrigin(result.frontendOrigin)}/admin/textbook-management`;
    return res.redirect(
      `${redirectBase}?drive_status=connected&verified=${result.verified ? '1' : '0'}&email=${encodeURIComponent(result.email)}`
    );
  } catch (err: any) {
    const diagnostic = mapGoogleOAuthErrorToDiagnostic(
      err?.message || 'Google Drive OAuth callback failed.',
      canonicalRedirect
    );
    return res.redirect(`${textbookMgmtUrl}?drive_status=error&drive_error=${encodeURIComponent(diagnostic)}`);
  }
});

router.get('/status', requireDriveAdminAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const reqHost = String(req.headers['x-forwarded-host'] || req.headers.host || '');
    const forceVerify = req.query.verify === 'true' || req.query.refresh === 'true';
    let summary;
    if (forceVerify) {
      try {
        summary = await verifyLiveDriveConnection(reqHost);
      } catch {
        summary = await getDriveConnectionSummary(reqHost);
      }
    } else {
      summary = await getDriveConnectionSummary(reqHost);
    }

    const isTrulyConnected = Boolean(
      summary.connected && summary.oauthVerified && summary.driveApiAccessible && summary.folderAccessible
    );
    const connectionState = isTrulyConnected
      ? 'CONNECTED'
      : summary.oauthStatus === 'DRIVE_PERMISSION_ERROR' ||
        summary.status === 'DRIVE_PERMISSION_ERROR' ||
        (summary.oauthVerified && summary.driveApiAccessible && !summary.folderAccessible)
      ? 'DRIVE_PERMISSION_ERROR'
      : summary.tokenStatus === 'MISSING' || summary.status === 'NOT_CONNECTED' || summary.status === 'DISCONNECTED'
      ? 'DISCONNECTED'
      : summary.status === 'REAUTHORIZATION_REQUIRED'
      ? 'REAUTHORIZATION_REQUIRED'
      : summary.status === 'REFRESH_FAILED'
      ? 'REFRESH_FAILED'
      : summary.status === 'QUOTA_EXCEEDED'
      ? 'QUOTA_EXCEEDED'
      : summary.status === 'DRIVE_API_UNAVAILABLE'
      ? 'DRIVE_API_UNAVAILABLE'
      : summary.tokenStatus === 'EXPIRED' || summary.status === 'TOKEN_EXPIRED'
      ? 'TOKEN_EXPIRED'
      : 'DRIVE_API_UNAVAILABLE';

    const liveDrivePdfCount = isTrulyConnected ? summary.liveDrivePdfCount : 0;
    const liveDriveStorageBytes = isTrulyConnected ? summary.liveDriveStorageBytes : null;

    return res.status(200).json({
      status: 'success',
      data: {
        ...summary,
        connected: isTrulyConnected,
        driveConnected: isTrulyConnected,
        driveApiVerified: isTrulyConnected,
        countsVisible: isTrulyConnected,
        oauthStatus: isTrulyConnected ? summary.oauthStatus : connectionState,
        oauthRequired: !isTrulyConnected,
        email: isTrulyConnected ? summary.accountEmail : null,
        connectedAccountEmail: isTrulyConnected ? summary.accountEmail : null,
        disconnectedMessage: isTrulyConnected
          ? null
          : summary.disconnectedMessage ||
            'Connect your Google Drive account to view and manage your PDF textbooks.',
        connectionState,
        error: summary.lastError,
        liveDrivePdfCount,
        liveDrivePdfCountAvailable: isTrulyConnected && summary.liveDrivePdfCountAvailable,
        liveDriveStorageBytes,
        accessibleFilesCount: isTrulyConnected ? summary.accessibleFilesCount : 0,
        inaccessibleFilesCount: isTrulyConnected ? summary.inaccessibleFilesCount : 0,
        cachedMetadataCount: isTrulyConnected ? summary.cachedMetadata.totalRecords : 0,
        publishedMetadataCount: isTrulyConnected ? summary.cachedMetadata.publishedRecords : 0,
        unavailableMetadataCount: isTrulyConnected ? summary.cachedMetadata.unavailableRecords : 0,
        cachedStorageBytes: isTrulyConnected ? summary.cachedMetadata.cachedStorageBytes : 0,
        pdfCount: liveDrivePdfCount,
        totalFiles: liveDrivePdfCount,
        storageUsedBytes: liveDriveStorageBytes,
      },
    });
  } catch (err: any) {
    return res.status(err?.statusCode || 500).json({
      status: 'error',
      message: err?.message || 'Failed to read Google Drive connection status.',
    });
  }
});

router.post('/verify', requireDriveAdminAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const reqHost = String(req.headers['x-forwarded-host'] || req.headers.host || '');
    const summary = await verifyLiveDriveConnection(reqHost);
    return res.status(200).json({ status: 'success', data: summary });
  } catch (err: any) {
    return res.status(err?.statusCode || 500).json({
      status: 'error',
      uiStatus: err?.uiStatus,
      message: err?.message || 'Failed to verify Google Drive connection.',
    });
  }
});

router.post('/verify-pdfs', requireDriveAdminAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const onlyAvailable = req.query.onlyAvailable === 'true' || Boolean(req.body?.onlyAvailable);
    const report = await auditAllDriveTextbooksAccess({ onlyAvailable });
    return res.status(200).json({ status: 'success', data: report });
  } catch (err: any) {
    return res.status(err?.statusCode || 500).json({
      status: 'error',
      uiStatus: err?.uiStatus,
      message: err?.message || 'Failed to audit Google Drive textbook PDFs.',
    });
  }
});

router.get('/folders', requireDriveAdminAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const parentId = typeof req.query.parentId === 'string' && req.query.parentId.trim()
      ? req.query.parentId.trim()
      : undefined;
    const folders = await listDriveFolders(parentId);
    return res.status(200).json({ status: 'success', data: folders });
  } catch (err: any) {
    return res.status(err?.statusCode || 500).json({
      status: 'error',
      message: err?.message || 'Failed to browse Google Drive folders.',
    });
  }
});

router.post('/sync', requireDriveAdminAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const folderId = typeof req.body?.folderId === 'string' && req.body.folderId.trim() ? req.body.folderId.trim() : undefined;
    const folderName = typeof req.body?.folderName === 'string' && req.body.folderName.trim() ? req.body.folderName.trim() : undefined;

    const result = await syncDriveTextbooksMetadata({
      adminId: Number((req.adminUser as any)?.id ?? (req.adminUser as any)?.adminId) || null,
      adminUsername: req.adminUser?.username || 'admin',
      folderId,
      folderName,
    });

    return res.status(200).json({ status: 'success', data: result });
  } catch (err: any) {
    return res.status(err?.statusCode || 500).json({
      status: 'error',
      uiStatus: err?.uiStatus || 'CONNECTION_FAILED',
      message: err?.message || 'Google Drive textbook synchronization failed.',
    });
  }
});

router.get('/files', requireDriveAdminAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const files = await listDriveTextbooksForAdmin({
      search: typeof req.query.search === 'string' ? req.query.search : undefined,
      standard: typeof req.query.standard === 'string' ? req.query.standard : undefined,
      termOrVolume: typeof req.query.termOrVolume === 'string' ? req.query.termOrVolume : undefined,
      subject: typeof req.query.subject === 'string' ? req.query.subject : undefined,
      medium: typeof req.query.medium === 'string' ? req.query.medium : undefined,
      publicationStatus: typeof req.query.publicationStatus === 'string' ? req.query.publicationStatus : undefined,
    });
    return res.status(200).json({ status: 'success', data: files });
  } catch (err: any) {
    return res.status(500).json({ status: 'error', message: err?.message || 'Failed to list Drive textbooks.' });
  }
});

router.put('/files/:id(\\d+)', requireDriveAdminAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const updated = await updateDriveTextbookMetadataById(Number(req.params.id), req.body || {});
    if (!updated) {
      return res.status(404).json({ status: 'error', message: 'Drive textbook record not found.' });
    }
    return res.status(200).json({ status: 'success', data: updated });
  } catch (err: any) {
    return res.status(err?.statusCode || 500).json({ status: 'error', message: err?.message || 'Failed to update metadata.' });
  }
});

router.post('/files/:id(\\d+)/resync', requireDriveAdminAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const updated = await resyncSingleDriveTextbook(Number(req.params.id));
    if (!updated) {
      return res.status(404).json({ status: 'error', message: 'Drive textbook record not found.' });
    }
    return res.status(200).json({ status: 'success', data: updated });
  } catch (err: any) {
    return res.status(err?.statusCode || 500).json({ status: 'error', message: err?.message || 'Failed to resync Drive file.' });
  }
});

router.post('/files/:id(\\d+)/review', requireDriveAdminAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const action = req.body?.action as 'mark_review' | 'approve' | 'reject' | 'publish' | 'unpublish';
    if (!['mark_review', 'approve', 'reject', 'publish', 'unpublish'].includes(action)) {
      return res.status(400).json({ status: 'error', message: 'Invalid review action.' });
    }
    const result = await applyDriveTextbookWorkflowAction({
      ids: [Number(req.params.id)],
      action,
      adminUsername: req.adminUser?.username || 'admin',
    });
    if (result.updatedCount === 0 && result.failed.length > 0) {
      return res.status(400).json({ status: 'error', message: result.failed[0].reason, data: result });
    }
    return res.status(200).json({ status: 'success', data: result });
  } catch (err: any) {
    return res.status(err?.statusCode || 500).json({ status: 'error', message: err?.message || 'Review action failed.' });
  }
});

router.post('/files/bulk-action', requireDriveAdminAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const ids = Array.isArray(req.body?.ids) ? req.body.ids : [];
    const action = req.body?.action as 'mark_review' | 'approve' | 'reject' | 'publish' | 'unpublish';
    if (!['mark_review', 'approve', 'reject', 'publish', 'unpublish'].includes(action)) {
      return res.status(400).json({ status: 'error', message: 'Invalid bulk action.' });
    }
    const result = await applyDriveTextbookWorkflowAction({
      ids,
      action,
      adminUsername: req.adminUser?.username || 'admin',
    });
    return res.status(200).json({ status: 'success', data: result });
  } catch (err: any) {
    return res.status(err?.statusCode || 500).json({ status: 'error', message: err?.message || 'Bulk action failed.' });
  }
});

router.get('/files/:id(\\d+)/preview', requireDriveAdminAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const rangeHeader = typeof req.headers.range === 'string' ? req.headers.range : undefined;
    const isDownload = req.query.download === '1' || req.query.download === 'true';
    const streamed = await openDriveTextbookPdfStream({
      textbookId: Number(req.params.id),
      isAdmin: true,
      rangeHeader,
    });
    sendDrivePdfHttpResponse(req, res, streamed, isDownload);
  } catch (err: any) {
    return res.status(err?.statusCode || 500).json({
      status: 'error',
      uiStatus: err?.uiStatus,
      message: err?.message || 'Unable to preview PDF from Google Drive.',
    });
  }
});

router.post('/disconnect', requireDriveAdminAuth, async (_req: AuthenticatedRequest, res: Response) => {
  try {
    const result = await disconnectDriveConnection();
    return res.status(200).json({ status: 'success', data: result });
  } catch (err: any) {
    return res.status(err?.statusCode || 500).json({
      status: 'error',
      message: err?.message || 'Failed to disconnect Google Drive.',
    });
  }
});

router.get('/sync-logs', requireDriveAdminAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const limit = typeof req.query.limit === 'string' ? parseInt(req.query.limit, 10) : 20;
    const logs = await getDriveSyncLogs(limit);
    return res.status(200).json({ status: 'success', data: logs });
  } catch (err: any) {
    return res.status(500).json({ status: 'error', message: err?.message || 'Failed to load Google Drive sync logs.' });
  }
});

// ============================================================================
// SCALABLE BULK TEXTBOOK MANAGEMENT APIs (PAGINATED, TRANSACTIONAL, AUDITED)
// ============================================================================

const ALLOWED_SCOPES: BulkSelectionScope[] = ['selected', 'filtered', 'all', 'pending_review', 'published'];

router.get('/textbooks/counts', requireDriveAdminAuth, async (_req: AuthenticatedRequest, res: Response) => {
  try {
    const counts = await getDriveTextbookCounts();
    return res.status(200).json({ status: 'success', data: counts });
  } catch (err: any) {
    return res.status(500).json({ status: 'error', message: err?.message || 'Failed to fetch textbook counts.' });
  }
});

router.get('/textbooks', requireDriveAdminAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const result = await queryDriveTextbooksPaginated({
      page: typeof req.query.page === 'string' ? parseInt(req.query.page, 10) : 1,
      pageSize: typeof req.query.pageSize === 'string' ? parseInt(req.query.pageSize, 10) : 25,
      sortBy: typeof req.query.sortBy === 'string' ? req.query.sortBy : 'standard',
      sortDir: req.query.sortDir === 'desc' ? 'desc' : 'asc',
      filters: {
        search: typeof req.query.search === 'string' ? req.query.search : undefined,
        standard: typeof req.query.standard === 'string' ? req.query.standard : undefined,
        termOrVolume: typeof req.query.termOrVolume === 'string' ? req.query.termOrVolume : undefined,
        subject: typeof req.query.subject === 'string' ? req.query.subject : undefined,
        medium: typeof req.query.medium === 'string' ? req.query.medium : undefined,
        publicationStatus: typeof req.query.publicationStatus === 'string' ? req.query.publicationStatus : undefined,
        includeTrashed: req.query.trashed === 'true',
      },
    });
    return res.status(200).json({ status: 'success', data: result });
  } catch (err: any) {
    return res.status(500).json({ status: 'error', message: err?.message || 'Failed to query textbooks.' });
  }
});

router.post('/textbooks/bulk-publish', requireSuperAdminDriveAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const scope = String(req.body?.scope || 'selected') as BulkSelectionScope;
    if (!ALLOWED_SCOPES.includes(scope)) {
      return res.status(400).json({ status: 'error', message: 'Invalid bulk selection scope.' });
    }
    const result = await bulkPublishDriveTextbooks({
      scope,
      selectedIds: Array.isArray(req.body?.selectedIds) ? req.body.selectedIds : [],
      excludedIds: Array.isArray(req.body?.excludedIds) ? req.body.excludedIds : [],
      filters: req.body?.filters || undefined,
      approvePending: Boolean(req.body?.approvePending),
      dryRun: Boolean(req.body?.dryRun),
      adminUsername: req.adminUser?.username || 'super_admin',
      adminRole: req.adminUser?.role || 'super_admin',
    });
    return res.status(200).json({ status: 'success', data: result });
  } catch (err: any) {
    return res.status(err?.statusCode || 500).json({
      status: 'error',
      message: err?.message || 'Bulk publish failed.',
    });
  }
});

router.post('/textbooks/bulk-unpublish', requireSuperAdminDriveAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const scope = String(req.body?.scope || 'selected') as BulkSelectionScope;
    if (!ALLOWED_SCOPES.includes(scope)) {
      return res.status(400).json({ status: 'error', message: 'Invalid bulk selection scope.' });
    }
    const result = await bulkUnpublishDriveTextbooks({
      scope,
      selectedIds: Array.isArray(req.body?.selectedIds) ? req.body.selectedIds : [],
      excludedIds: Array.isArray(req.body?.excludedIds) ? req.body.excludedIds : [],
      filters: req.body?.filters || undefined,
      dryRun: Boolean(req.body?.dryRun),
      adminUsername: req.adminUser?.username || 'super_admin',
      adminRole: req.adminUser?.role || 'super_admin',
    });
    return res.status(200).json({ status: 'success', data: result });
  } catch (err: any) {
    return res.status(err?.statusCode || 500).json({
      status: 'error',
      message: err?.message || 'Bulk unpublish failed.',
    });
  }
});

router.post('/textbooks/bulk-delete', requireSuperAdminDriveAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const scope = String(req.body?.scope || 'selected') as BulkSelectionScope;
    if (!ALLOWED_SCOPES.includes(scope)) {
      return res.status(400).json({ status: 'error', message: 'Invalid bulk selection scope.' });
    }
    const result = await bulkSoftDeleteDriveTextbooks({
      scope,
      selectedIds: Array.isArray(req.body?.selectedIds) ? req.body.selectedIds : [],
      excludedIds: Array.isArray(req.body?.excludedIds) ? req.body.excludedIds : [],
      filters: req.body?.filters || undefined,
      dryRun: Boolean(req.body?.dryRun),
      confirmPhrase: typeof req.body?.confirmPhrase === 'string' ? req.body.confirmPhrase : undefined,
      adminUsername: req.adminUser?.username || 'super_admin',
      adminRole: req.adminUser?.role || 'super_admin',
    });
    return res.status(200).json({ status: 'success', data: result });
  } catch (err: any) {
    return res.status(err?.statusCode || 500).json({
      status: 'error',
      message: err?.message || 'Bulk delete failed.',
    });
  }
});

router.post('/textbooks/restore', requireSuperAdminDriveAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const result = await restoreTrashedDriveTextbooks({
      ids: Array.isArray(req.body?.ids) ? req.body.ids : [],
      restoreAll: Boolean(req.body?.restoreAll),
      adminUsername: req.adminUser?.username || 'super_admin',
      adminRole: req.adminUser?.role || 'super_admin',
    });
    return res.status(200).json({ status: 'success', data: result });
  } catch (err: any) {
    return res.status(err?.statusCode || 500).json({
      status: 'error',
      message: err?.message || 'Restore from trash failed.',
    });
  }
});

router.get('/textbooks/audit-logs', requireDriveAdminAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const limit = typeof req.query.limit === 'string' ? parseInt(req.query.limit, 10) : 30;
    const logs = await getDriveTextbookAuditLogs(limit);
    return res.status(200).json({ status: 'success', data: logs });
  } catch (err: any) {
    return res.status(500).json({ status: 'error', message: err?.message || 'Failed to load audit logs.' });
  }
});

// ============================================================================
// PDF MATERIALS, EXTRACTION OVERVIEW & UPLOAD COMPATIBILITY ROUTES
// Preserves all Admin Dashboard PDF Materials & Student Viewer integrations.
// ============================================================================

router.get('/extraction-overview', async (_req: Request, res: Response) => {
  try {
    const overview = await getOverallExtractionOverview();
    return res.status(200).json({ status: 'success', data: overview });
  } catch (err: any) {
    return res.status(500).json({
      status: 'error',
      message: err?.message || 'Failed to compute PDF extraction overview.',
    });
  }
});

router.get('/materials', async (req: Request, res: Response) => {
  try {
    const group = typeof req.query.group === 'string' ? req.query.group.trim() : '';
    const standard = typeof req.query.standard === 'string' ? req.query.standard.trim() : '';
    const subject = typeof req.query.subject === 'string' ? req.query.subject.trim() : '';
    const term = typeof req.query.term === 'string' ? req.query.term.trim() : '';
    const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';
    const limit = Math.min(500, Math.max(1, parseInt(String(req.query.limit || '200'), 10) || 200));

    const driveIdentity = await getConnectedDriveAccountIdentity().catch(() => ({
      connected: false,
      accountEmail: null,
      accountId: null,
      connectionStatus: 'NOT_CONNECTED' as const,
    }));

    // Enforce account isolation and disconnected gating for Drive-backed materials
    const where: string[] = ['deleted_at IS NULL'];
    const params: any[] = [];
    if (driveIdentity.connected && driveIdentity.accountEmail) {
      params.push(driveIdentity.accountEmail);
      where.push(
        `(google_drive_file_id IS NULL OR (LOWER(COALESCE(drive_account_email, '')) = LOWER($${params.length}) AND COALESCE(drive_available, true) = true AND COALESCE(is_invalid_pdf, false) = false))`
      );
    } else {
      where.push('google_drive_file_id IS NULL');
    }
    if (group && group !== 'all') {
      params.push(group.toLowerCase());
      where.push(`LOWER(COALESCE(group_id, 'group4')) = $${params.length}`);
    }
    if (standard && standard !== 'all') {
      const stdNum = parseInt(standard.replace(/\D/g, ''), 10);
      if (Number.isFinite(stdNum)) {
        params.push(stdNum);
        where.push(`standard = $${params.length}`);
      }
    }
    if (subject && subject !== 'all') {
      params.push(`%${subject.toLowerCase()}%`);
      where.push(`LOWER(COALESCE(subject, '')) LIKE $${params.length}`);
    }
    if (term && term !== 'all') {
      params.push(`%${term.toLowerCase()}%`);
      where.push(`(LOWER(COALESCE(term, '')) LIKE $${params.length} OR LOWER(COALESCE(volume, '')) LIKE $${params.length})`);
    }
    if (search) {
      params.push(`%${search.toLowerCase()}%`);
      where.push(`(LOWER(COALESCE(book_name, '')) LIKE $${params.length} OR LOWER(COALESCE(file_name, '')) LIKE $${params.length} OR LOWER(COALESCE(subject, '')) LIKE $${params.length})`);
    }
    params.push(limit);

    const rowsRes = await pool.query(
      `SELECT id, group_id, book_name, standard, term, volume, subject, medium, unit,
              file_name, mime_type, file_size, google_drive_file_id, publication_status,
              review_status, created_at, updated_at
       FROM textbooks
       WHERE ${where.join(' AND ')}
       ORDER BY standard ASC, subject ASC, id DESC
       LIMIT $${params.length}`,
      params
    );

    const data = rowsRes.rows.map((r: any) => ({
      id: r.id,
      textbookId: r.id,
      title: r.book_name || r.file_name,
      bookName: r.book_name || r.file_name,
      fileName: r.file_name,
      group: r.group_id || 'group4',
      groupId: r.group_id || 'group4',
      standard: r.standard,
      subject: r.subject,
      term: r.term || r.volume || '',
      volume: r.volume || '',
      medium: r.medium || 'English',
      unit: r.unit,
      fileSize: Number(r.file_size || 0),
      mimeType: r.mime_type || 'application/pdf',
      googleDriveFileId: r.google_drive_file_id,
      publicationStatus: r.publication_status,
      reviewStatus: r.review_status,
      viewUrl: `/api/drive/view/${r.id}`,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    }));

    const summary = await getDriveConnectionSummary();
    return res.status(200).json({
      status: 'success',
      source: 'cached_postgresql_metadata',
      driveConnected: summary.driveConnected,
      liveDrivePdfCount: summary.liveDrivePdfCount,
      liveDriveStorageBytes: summary.liveDriveStorageBytes,
      cachedMetadataCount: data.length,
      cachedStorageBytes: summary.cachedMetadata.cachedStorageBytes,
      total: data.length,
      data,
    });
  } catch (err: any) {
    return res.status(500).json({
      status: 'error',
      message: err?.message || 'Failed to fetch Google Drive PDF materials.',
    });
  }
});

router.get('/view/:id(\\d+)', requireStudentOrAdminAuth, async (req: Request, res: Response) => {
  try {
    const isAdmin = Boolean((req as any).adminUser);
    const rangeHeader = typeof req.headers.range === 'string' ? req.headers.range : undefined;
    const isDownload = req.query.download === '1' || req.query.download === 'true';
    const streamed = await openDriveTextbookPdfStream({
      textbookId: Number(req.params.id),
      isAdmin,
      rangeHeader,
      incrementDownloadCount: isDownload,
    });
    sendDrivePdfHttpResponse(req, res, streamed, isDownload);
  } catch (err: any) {
    return res.status(err?.statusCode || 500).json({
      status: 'error',
      uiStatus: err?.uiStatus,
      message: err?.message || 'Unable to stream PDF from Google Drive.',
    });
  }
});

router.post(['/extract/:id(\\d+)', '/materials/:id(\\d+)/extract'], requireDriveAdminAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const id = Number(req.params.id);
    const result = await extractAndPersistPdf({
      textbookId: id,
      forceReExtract: req.query.force === 'true' || Boolean(req.body?.force),
    });
    return res.status(200).json({ status: 'success', data: result });
  } catch (err: any) {
    return res.status(err?.statusCode || 500).json({
      status: 'error',
      message: err?.message || 'PDF extraction failed.',
    });
  }
});

router.get(['/extract/:id(\\d+)/status', '/materials/:id(\\d+)/extraction-status'], async (req: Request, res: Response) => {
  try {
    const status = await getExtractionStatus({ textbookId: Number(req.params.id) });
    return res.status(200).json({ status: 'success', data: status });
  } catch (err: any) {
    return res.status(err?.statusCode || 500).json({
      status: 'error',
      message: err?.message || 'Failed to read extraction status.',
    });
  }
});

router.get(['/extract/:id(\\d+)/pages', '/materials/:id(\\d+)/extracted-pages'], requireStudentOrAdminAuth, async (req: Request, res: Response) => {
  try {
    const pages = await getExtractedPages({ textbookId: Number(req.params.id) });
    return res.status(200).json({ status: 'success', data: pages });
  } catch (err: any) {
    return res.status(err?.statusCode || 500).json({
      status: 'error',
      message: err?.message || 'Failed to read extracted pages.',
    });
  }
});

router.post(['/extract/:id(\\d+)/retry-failed', '/materials/:id(\\d+)/retry-failed'], requireDriveAdminAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const result = await extractAndPersistPdf({
      textbookId: Number(req.params.id),
      forceReExtract: false,
    });
    return res.status(200).json({ status: 'success', data: result });
  } catch (err: any) {
    return res.status(err?.statusCode || 500).json({
      status: 'error',
      message: err?.message || 'Retry failed pages operation failed.',
    });
  }
});

router.post('/extract-all-pending', requireDriveAdminAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const chunked = req.query.chunked === 'true' || Boolean(req.body?.chunked);
    const limit = parseInt(String(req.query.limit || req.body?.limit || '10'), 10) || 10;
    const result = await extractAllPendingMaterials({ chunked, limit });
    return res.status(200).json({ status: 'success', data: result });
  } catch (err: any) {
    return res.status(err?.statusCode || 500).json({
      status: 'error',
      message: err?.message || 'Bulk PDF extraction failed.',
    });
  }
});

router.post('/retry-all-failed', requireDriveAdminAuth, async (_req: AuthenticatedRequest, res: Response) => {
  try {
    const result = await retryAllFailedPages();
    return res.status(200).json({ status: 'success', data: result });
  } catch (err: any) {
    return res.status(err?.statusCode || 500).json({
      status: 'error',
      message: err?.message || 'Failed to retry failed extraction pages.',
    });
  }
});

router.post('/upload/initiate', requireDriveAdminAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const { fileName, mimeType, fileSize, group, standard, subject, term } = req.body || {};
    if (!fileName || typeof fileName !== 'string') {
      return res.status(400).json({ status: 'error', message: 'fileName is required to initiate Drive upload.' });
    }
    const result = await initiateResumableUpload({
      fileName: fileName.trim(),
      mimeType: typeof mimeType === 'string' && mimeType ? mimeType : 'application/pdf',
      fileSize: Number(fileSize) || 0,
      origin: typeof req.headers.origin === 'string' ? req.headers.origin : undefined,
      group: typeof group === 'string' ? group : undefined,
      subject: typeof subject === 'string' ? subject : undefined,
    });
    return res.status(200).json({ status: 'success', data: result });
  } catch (err: any) {
    return res.status(err?.statusCode || 500).json({
      status: 'error',
      message: err?.message || 'Failed to initiate Google Drive resumable upload.',
    });
  }
});

router.post('/upload/complete', requireDriveAdminAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const { fileId } = req.body || {};
    if (!fileId || typeof fileId !== 'string') {
      return res.status(400).json({ status: 'error', message: 'fileId is required to complete Drive upload.' });
    }
    const verified = await verifyUploadedFile(fileId.trim());
    return res.status(200).json({ status: 'success', data: verified });
  } catch (err: any) {
    return res.status(err?.statusCode || 500).json({
      status: 'error',
      message: err?.message || 'Failed to verify completed Google Drive upload.',
    });
  }
});

router.post('/bulk/classify', requireDriveAdminAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const files = Array.isArray(req.body?.files) ? req.body.files : [];
    const results = files.map((f: any) =>
      classifyPdf({
        fileName: String(f?.fileName || f?.name || ''),
        fileSize: Number(f?.fileSize || f?.size || 0),
      })
    );
    return res.status(200).json({ status: 'success', data: results });
  } catch (err: any) {
    return res.status(400).json({ status: 'error', message: err?.message || 'Bulk PDF classification failed.' });
  }
});

router.delete('/materials/:id(\\d+)', requireDriveAdminAuth, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const id = Number(req.params.id);
    const existing = await pool.query(`SELECT id, google_drive_file_id FROM textbooks WHERE id = $1`, [id]);
    if (existing.rows.length === 0) {
      return res.status(404).json({ status: 'error', message: 'Material record not found.' });
    }
    await pool.query(`UPDATE textbooks SET deleted_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP WHERE id = $1`, [id]);
    if (req.query.deleteFromDrive === 'true' && existing.rows[0].google_drive_file_id) {
      await deleteDriveFile(String(existing.rows[0].google_drive_file_id)).catch(() => {});
    }
    return res.status(200).json({ status: 'success', message: 'Material moved to trash.' });
  } catch (err: any) {
    return res.status(500).json({ status: 'error', message: err?.message || 'Failed to delete material.' });
  }
});

export default router;
