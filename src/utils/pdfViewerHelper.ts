import { apiFetch } from './api';

export interface VerifiedPdfResult {
  blob: Blob;
  objectUrl: string;
  fileName: string;
}

function normalizePdfFileName(rawName?: string | null): string {
  const clean = String(rawName || 'textbook.pdf')
    .trim()
    .replace(/[\\/:*?"<>|]+/g, '_');
  return clean.toLowerCase().endsWith('.pdf') ? clean : `${clean}.pdf`;
}

function parseFilenameFromContentDisposition(headerValue: string | null): string | null {
  if (!headerValue) return null;
  const utf8Match = headerValue.match(/filename\*=UTF-8''([^;\r\n]+)/i);
  if (utf8Match?.[1]) {
    try {
      return decodeURIComponent(utf8Match[1].trim().replace(/^["']|["']$/g, ''));
    } catch {
      // fall through
    }
  }
  const basicMatch = headerValue.match(/filename="?([^";\r\n]+)"?/i);
  return basicMatch?.[1]?.trim() || null;
}

function mapFriendlyPdfError(status: number, serverMessage?: string): string {
  const clean = String(serverMessage || '').trim();
  if (status === 401) {
    return clean || 'Session or Google Drive authorization expired. Please log in or ask an administrator to reconnect Google Drive.';
  }
  if (status === 403) {
    return clean || 'Access denied: you do not have permission to open this textbook PDF.';
  }
  if (status === 404) {
    return clean || 'Original PDF file was not found or is currently unavailable in Google Drive.';
  }
  if (status === 502 || status === 503 || status === 504) {
    return clean || 'Google Drive PDF service is temporarily unavailable. Please click Retry.';
  }
  return clean || `Failed to load PDF document (HTTP ${status}).`;
}

/**
 * Fetches a PDF securely via authenticated `apiFetch`, verifies HTTP status,
 * validates MIME type (never accepts HTML/JSON error pages), verifies the `%PDF-`
 * binary header bytes, and returns a clean `Blob` + `objectUrl`.
 * Callers MUST revoke `objectUrl` with `URL.revokeObjectURL` when done.
 */
export async function fetchVerifiedPdfBlob(
  apiPath: string,
  options?: {
    signal?: AbortSignal;
    timeoutMs?: number;
    fallbackFileName?: string;
  }
): Promise<VerifiedPdfResult> {
  const res = await apiFetch(apiPath, {
    method: 'GET',
    headers: { Accept: 'application/pdf' },
    signal: options?.signal,
    timeoutMs: options?.timeoutMs ?? 120_000,
    cache: 'no-store',
  });

  const contentType = (res.headers.get('content-type') || '').toLowerCase();

  if (!res.ok) {
    let errMsg = '';
    try {
      const text = await res.text();
      if (text.trim().startsWith('{')) {
        const parsed = JSON.parse(text);
        errMsg = parsed?.message || parsed?.error || '';
      } else if (text && !text.trim().startsWith('<')) {
        errMsg = text.slice(0, 220);
      }
    } catch {
      // ignore parse errors
    }
    const error: any = new Error(mapFriendlyPdfError(res.status, errMsg));
    error.statusCode = res.status;
    throw error;
  }

  if (contentType.includes('text/html') || contentType.includes('application/json')) {
    let errMsg = '';
    try {
      const text = await res.text();
      if (text.trim().startsWith('{')) {
        const parsed = JSON.parse(text);
        errMsg = parsed?.message || parsed?.error || '';
      }
    } catch {
      // ignore
    }
    throw new Error(
      errMsg || 'Server returned an HTML/JSON response instead of a valid PDF binary stream.'
    );
  }

  const rawBlob = await res.blob();
  if (!rawBlob || rawBlob.size < 8) {
    throw new Error('Received an empty or incomplete PDF response from Google Drive.');
  }

  // Validate PDF magic header ("%PDF") in the first 16 bytes
  const headerSlice = await rawBlob.slice(0, 16).arrayBuffer();
  const headerText = new TextDecoder('ascii').decode(headerSlice);
  if (!headerText.includes('%PDF')) {
    throw new Error('Downloaded file does not contain a valid PDF binary signature (%PDF-).');
  }

  const pdfBlob =
    rawBlob.type === 'application/pdf'
      ? rawBlob
      : new Blob([rawBlob], { type: 'application/pdf' });

  const headerName = parseFilenameFromContentDisposition(res.headers.get('content-disposition'));
  const fileName = normalizePdfFileName(headerName || options?.fallbackFileName);
  const objectUrl = URL.createObjectURL(pdfBlob);

  return { blob: pdfBlob, objectUrl, fileName };
}

/**
 * Authenticated PDF download helper that guarantees an actual validated PDF binary
 * is saved rather than an HTML/JSON error page.
 */
export async function downloadVerifiedPdf(
  apiPath: string,
  fallbackFileName?: string
): Promise<void> {
  const { objectUrl, fileName } = await fetchVerifiedPdfBlob(apiPath, {
    fallbackFileName,
    timeoutMs: 180_000,
  });

  try {
    const link = document.createElement('a');
    link.href = objectUrl;
    link.download = fileName;
    link.rel = 'noopener noreferrer';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  } finally {
    window.setTimeout(() => {
      URL.revokeObjectURL(objectUrl);
    }, 60_000);
  }
}

/**
 * Opens an authenticated PDF Blob in a new browser tab cleanly.
 */
export async function openVerifiedPdfInTab(
  apiPath: string,
  fallbackFileName?: string
): Promise<void> {
  const { objectUrl } = await fetchVerifiedPdfBlob(apiPath, {
    fallbackFileName,
    timeoutMs: 120_000,
  });
  const win = window.open(objectUrl, '_blank', 'noopener,noreferrer');
  if (!win) {
    window.setTimeout(() => URL.revokeObjectURL(objectUrl), 10_000);
    throw new Error('Pop-up blocked by browser. Please allow pop-ups or use Download PDF.');
  }
  window.setTimeout(() => {
    URL.revokeObjectURL(objectUrl);
  }, 5 * 60 * 1000);
}
