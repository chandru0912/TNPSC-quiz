import React from 'react'

interface Props {
  _token: string
  _adminUser: { id?: number; username: string; name?: string; role?: string } | null
  _onPublishedCountChange?: (count: number) => void
  _onNavigate?: (path: string) => void
}

export const AnalyticsActiveReportSection: React.FC<Props> = ({ _token, _adminUser, _onPublishedCountChange, _onNavigate }) => {
  // Suppress unused parameter warnings
  void _token; void _adminUser; void _onPublishedCountChange; void _onNavigate;
  return (
    <div className="admin-container">
      <div className="admin-header">
        <div className="admin-header-main">
          <h1 className="admin-title">Active Report & Export</h1>
          <p className="admin-subtitle">Executive performance & growth audit report</p>
        </div>
      </div>
      <div className="admin-content">Active Report Section - To be implemented</div>
    </div>
  )
}