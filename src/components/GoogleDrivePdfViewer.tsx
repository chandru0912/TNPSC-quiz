import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  X,
  FileText,
  ExternalLink,
  Download,
  Maximize2,
  Minimize2,
  Loader2,
  AlertCircle,
  RotateCcw,
} from 'lucide-react';
import { fetchVerifiedPdfBlob, downloadVerifiedPdf } from '../utils/pdfViewerHelper';
import { useScrollLock } from '../hooks/useScrollLock';
import './GoogleDrivePdfViewer.css';

export interface GoogleDriveMaterialItem {
  id: number;
  fileName: string;
  originalFileName?: string;
  fileSize?: number;
  group?: string;
  subject?: string;
  standard?: number | string;
  term?: string;
  unit?: number;
  lesson?: string;
  lessonId?: string;
  viewUrl?: string;
  downloadUrl?: string;
  uploadStatus?: string;
  createdAt?: string;
  applicableGroups?: string[];
  extractedToc?: any[];
  confidenceScore?: number;
  medium?: string;
  pdfType?: string;
  totalPages?: number;
  nativePages?: number;
  ocrPages?: number;
  failedPages?: number;
  completionPercentage?: number;
  extractionStatus?: string;
  extractionMethod?: string;
  extractionError?: string;
  extractedAt?: string;
}

interface GoogleDrivePdfViewerProps {
  isOpen: boolean;
  onClose: () => void;
  material: GoogleDriveMaterialItem | null;
}

export const GoogleDrivePdfViewer: React.FC<GoogleDrivePdfViewerProps> = ({
  isOpen,
  onClose,
  material,
}) => {
  useScrollLock(isOpen);

  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const [resolvedFileName, setResolvedFileName] = useState<string>('textbook.pdf');
  const [downloading, setDownloading] = useState<boolean>(false);
  const [isFullscreen, setIsFullscreen] = useState<boolean>(false);
  const [retryCount, setRetryCount] = useState<number>(0);
  const activeObjectUrlRef = useRef<string | null>(null);

  const rawViewUrl = material ? (material.viewUrl || `/api/drive/view/${material.id}`) : '';
  const rawDownloadUrl = material ? (material.downloadUrl || rawViewUrl) : '';

  const revokeActiveBlobUrl = useCallback(() => {
    if (activeObjectUrlRef.current) {
      URL.revokeObjectURL(activeObjectUrlRef.current);
      activeObjectUrlRef.current = null;
    }
  }, []);

  useEffect(() => {
    if (!isOpen || !material || !rawViewUrl) {
      revokeActiveBlobUrl();
      setBlobUrl(null);
      setIsLoading(false);
      setErrorMessage(null);
      return;
    }

    const controller = new AbortController();
    let cancelled = false;

    revokeActiveBlobUrl();
    setBlobUrl(null);
    setErrorMessage(null);
    setIsLoading(true);

    void (async () => {
      try {
        const res = await fetchVerifiedPdfBlob(rawViewUrl, {
          signal: controller.signal,
          fallbackFileName: material.fileName,
          timeoutMs: 120_000,
        });
        if (cancelled) {
          URL.revokeObjectURL(res.objectUrl);
          return;
        }
        activeObjectUrlRef.current = res.objectUrl;
        setResolvedFileName(res.fileName);
        setBlobUrl(res.objectUrl);
        setIsLoading(false);
      } catch (err: any) {
        if (cancelled || err?.name === 'AbortError' || controller.signal.aborted) {
          return;
        }
        setErrorMessage(
          err?.message || 'Failed to stream PDF from Google Drive. Please retry.'
        );
        setIsLoading(false);
      }
    })();

    return () => {
      cancelled = true;
      controller.abort();
      revokeActiveBlobUrl();
    };
  }, [isOpen, material?.id, rawViewUrl, material?.fileName, retryCount, revokeActiveBlobUrl]);

  if (!isOpen || !material) return null;

  const formatFileSize = (bytes?: number): string => {
    if (!bytes) return '';
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  };

  const toggleFullscreen = () => {
    setIsFullscreen(!isFullscreen);
  };

  const handleOpenInTab = () => {
    if (!blobUrl) return;
    window.open(blobUrl, '_blank', 'noopener,noreferrer');
  };

  const handleDownloadPdf = async () => {
    setDownloading(true);
    setErrorMessage(null);
    try {
      if (blobUrl) {
        const link = document.createElement('a');
        link.href = blobUrl;
        link.download = resolvedFileName || material.fileName || 'textbook.pdf';
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
      } else if (rawDownloadUrl) {
        await downloadVerifiedPdf(rawDownloadUrl, material.fileName);
      }
    } catch (err: any) {
      setErrorMessage(err?.message || 'Failed to download PDF file.');
    } finally {
      setDownloading(false);
    }
  };

  return (
    <div className="gdrive-pdf-overlay" onClick={onClose}>
      <div
        className="gdrive-pdf-container"
        style={isFullscreen ? { maxWidth: '100vw', height: '100vh', borderRadius: 0 } : undefined}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <header className="gdrive-pdf-header">
          <div className="gdrive-pdf-title-box">
            <div className="gdrive-pdf-icon-badge">
              <FileText size={20} />
            </div>
            <div className="gdrive-pdf-title-text">
              <h3 className="gdrive-pdf-title" title={material.fileName}>
                {material.fileName}
              </h3>
              <p className="gdrive-pdf-subtitle">
                {material.standard ? <span>Class {material.standard}</span> : null}
                {material.subject ? <span>• {material.subject}</span> : null}
                {material.term ? <span>• {material.term}</span> : null}
                {material.totalPages ? <span>• {material.totalPages} Pages</span> : null}
                {material.fileSize ? <span>• {formatFileSize(material.fileSize)}</span> : null}
              </p>
            </div>
          </div>

          <div className="gdrive-pdf-controls">
            <button
              type="button"
              onClick={handleOpenInTab}
              disabled={!blobUrl || isLoading}
              className="gdrive-pdf-btn"
              title="Open PDF in new browser tab"
            >
              <ExternalLink size={14} />
              <span>Open Tab</span>
            </button>

            <button
              type="button"
              onClick={() => void handleDownloadPdf()}
              disabled={downloading || isLoading}
              className="gdrive-pdf-btn gdrive-pdf-btn-gold"
              title="Save or Download PDF"
            >
              {downloading ? <Loader2 size={14} className="animate-spin" /> : <Download size={14} />}
              <span>{downloading ? 'Downloading...' : 'Download'}</span>
            </button>

            <button
              type="button"
              className="gdrive-pdf-btn"
              onClick={toggleFullscreen}
              title={isFullscreen ? 'Exit Fullscreen' : 'View Fullscreen'}
            >
              {isFullscreen ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
            </button>

            <button
              type="button"
              className="gdrive-pdf-close-btn"
              onClick={onClose}
              title="Close PDF Viewer"
            >
              <X size={18} />
            </button>
          </div>
        </header>

        {/* PDF Viewer Body */}
        <div className="gdrive-pdf-body">
          {isLoading && !errorMessage && (
            <div className="gdrive-pdf-loading">
              <Loader2 size={36} className="animate-spin" style={{ color: '#ffd700' }} />
              <span>Streaming verified PDF from Google Drive...</span>
            </div>
          )}

          {errorMessage ? (
            <div className="gdrive-pdf-error-box">
              <AlertCircle size={44} />
              <h3>Failed to load PDF from Google Drive</h3>
              <p>{errorMessage}</p>
              <button
                type="button"
                className="gdrive-pdf-btn gdrive-pdf-btn-gold"
                onClick={() => setRetryCount((c) => c + 1)}
              >
                <RotateCcw size={14} />
                <span>Retry</span>
              </button>
            </div>
          ) : blobUrl ? (
            <iframe
              key={blobUrl}
              src={`${blobUrl}#toolbar=1&navpanes=1&statusbar=1&view=FitH`}
              className="gdrive-pdf-iframe"
              title={material.fileName}
              onLoad={() => setIsLoading(false)}
              onError={() => {
                setIsLoading(false);
                setErrorMessage('Browser PDF renderer could not display this document.');
              }}
            />
          ) : null}
        </div>
      </div>
    </div>
  );
};

export default GoogleDrivePdfViewer;
