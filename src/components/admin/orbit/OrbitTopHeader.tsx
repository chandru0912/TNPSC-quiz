import React from 'react';
import { Orbit, RefreshCw, Maximize2, Minimize2, Shield, Menu } from 'lucide-react';

interface OrbitTopHeaderProps {
  sseConnected: boolean;
  connectionLost: boolean;
  activeAgentsCount: number;
  adminUser?: { username?: string; name?: string; role?: string } | null;
  isFullScreen: boolean;
  onRefresh: () => void;
  onToggleFullScreen: () => void;
  onOpenMobileNav: () => void;
}

export const OrbitTopHeader: React.FC<OrbitTopHeaderProps> = ({
  sseConnected,
  connectionLost,
  activeAgentsCount,
  adminUser,
  isFullScreen,
  onRefresh,
  onToggleFullScreen,
  onOpenMobileNav,
}) => {
  const isLive = sseConnected && !connectionLost;
  const displayName = adminUser?.name || adminUser?.username || 'Administrator';
  const initials = displayName
    .split(/\s+/)
    .map((p) => p[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();

  return (
    <header className="aorb-fs-header" role="banner">
      {/* Left: Emblem + Title + Subtitle + System Status */}
      <div className="aorb-fs-header-left">
        <div className="aorb-orbit-emblem">
          <Orbit size={20} />
        </div>
        <div className="aorb-fs-brand">
          <div className="aorb-fs-title-row">
            <h1 className="aorb-fs-title">TNPSC ASPIRANT ORBIT</h1>
            <span className={`aorb-sys-badge ${isLive ? 'online' : 'degraded'}`}>
              <span className="aorb-dot" />
              {!isLive
                ? 'OFFLINE'
                : activeAgentsCount > 0
                  ? `${activeAgentsCount} ACTIVE`
                  : 'SYSTEM READY'}
            </span>
          </div>
          <p className="aorb-fs-subtitle">AI MULTI-AGENT COMMAND CENTER</p>
        </div>
      </div>

      {/* Right: SSE Indicator + Refresh + Exit Full-Screen + Admin Profile + Mobile Nav */}
      <div className="aorb-fs-header-right">
        <span
          className={`aorb-conn-pill ${isLive ? 'live' : 'lost'}`}
          title={isLive ? 'Connected to real-time SSE stream' : 'SSE connection lost — reconnecting'}
        >
          <span className="aorb-dot" />
          <span className="aorb-hide-xs">{isLive ? 'LIVE SSE STREAM' : 'CONNECTION LOST'}</span>
        </span>

        <button
          type="button"
          className="aorb-hdr-btn"
          onClick={onRefresh}
          title="Refresh Orbit telemetry from PostgreSQL"
        >
          <RefreshCw size={14} />
          <span className="aorb-hide-sm">Refresh</span>
        </button>

        <button
          type="button"
          className={`aorb-hdr-btn ${isFullScreen ? 'exit' : ''}`}
          onClick={onToggleFullScreen}
          title={
            isFullScreen
              ? 'Exit Full Screen & Restore Admin Panel Sidebar (Esc)'
              : 'Expand AI Assistant Orbit to Website Full Screen'
          }
        >
          {isFullScreen ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
          <span className="aorb-hide-sm">{isFullScreen ? 'Exit Full Screen' : 'Full Screen'}</span>
        </button>

        <div className="aorb-admin-chip" title={`Signed in as ${displayName}`}>
          <span className="aorb-admin-avatar">{initials || 'AD'}</span>
          <span className="aorb-admin-meta aorb-hide-md">
            <span className="aorb-admin-name">{displayName}</span>
            <span className="aorb-admin-role">
              <Shield size={10} /> {adminUser?.role || 'Admin'}
            </span>
          </span>
        </div>

        <button
          type="button"
          className="aorb-hdr-btn aorb-mobile-nav-trigger"
          onClick={onOpenMobileNav}
          aria-label="Open Orbit Navigation Panel"
        >
          <Menu size={16} />
        </button>
      </div>
    </header>
  );
};
