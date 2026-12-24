import React, { lazy, Suspense } from 'react'

interface Props {
  _token: string
  _adminUser: { id?: number; username: string; name?: string; role?: string } | null
  _onPublishedCountChange?: (count: number) => void
  _onNavigate?: (path: string) => void
}

// Heavy 3D component - lazy loaded
const AiAspirantOrbit = lazy(() => import('../../../../components/admin/AiAspirantOrbit'))

export const AiAspirantOrbitSection: React.FC<Props> = ({ _token, _adminUser, _onPublishedCountChange, _onNavigate }) => {
  // Suppress unused parameter warnings
  void _token; void _adminUser; void _onPublishedCountChange; void _onNavigate;
  return (
    <div className="admin-container">
      <div className="admin-header">
        <div className="admin-header-main">
          <h1 className="admin-title">AI Assistant Orbit</h1>
          <p className="admin-subtitle">3D Multi-Agent Command Center</p>
        </div>
      </div>
      <Suspense fallback={
        <div style={{
          minHeight: '540px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          borderRadius: '18px',
          background: '#030612',
          border: '1px solid rgba(56, 189, 248, 0.3)',
          color: '#7dd3fc',
          fontSize: '0.95rem',
        }}>
          Loading TNPSC Aspirant Orbit (3D)...
        </div>
      }>
        <AiAspirantOrbit
          token={_token}
          adminUser={_adminUser}
        />
      </Suspense>
    </div>
  )
}