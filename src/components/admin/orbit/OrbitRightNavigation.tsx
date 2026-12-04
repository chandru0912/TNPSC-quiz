import React from 'react';
import {
  Orbit,
  Database,
  BookOpen,
  ClipboardCheck,
  FileText,
  Activity,
  History,
  AlertOctagon,
  Settings,
  PanelRightClose,
  PanelRightOpen,
  X,
} from 'lucide-react';

export type OrbitSubSection =
  | 'overview'
  | 'question-bank'
  | 'study-notes'
  | 'mock-tests'
  | 'previous-papers'
  | 'workflow-monitoring'
  | 'task-history'
  | 'error-logs'
  | 'agent-config';

interface OrbitRightNavigationProps {
  activeTab: OrbitSubSection;
  onSelectTab: (tab: OrbitSubSection) => void;
  collapsed: boolean;
  onToggleCollapse: () => void;
  mobileOpen: boolean;
  onCloseMobile: () => void;
  errorCount: number;
  activeAgentsCount: number;
  pendingApprovalsCount: number;
}

const NAV_ITEMS: Array<{
  id: OrbitSubSection;
  label: string;
  shortLabel: string;
  icon: React.ComponentType<{ size?: number; className?: string }>;
  group: 'COMMAND' | 'DEPARTMENTS' | 'OPERATIONS';
}> = [
  { id: 'overview', label: 'Orbit Overview', shortLabel: 'Overview', icon: Orbit, group: 'COMMAND' },
  { id: 'question-bank', label: 'Question Bank Team', shortLabel: 'Q-Bank', icon: Database, group: 'DEPARTMENTS' },
  { id: 'study-notes', label: 'Study Notes Team', shortLabel: 'Notes', icon: BookOpen, group: 'DEPARTMENTS' },
  { id: 'mock-tests', label: 'Mock Test Team', shortLabel: 'Mocks', icon: ClipboardCheck, group: 'DEPARTMENTS' },
  { id: 'previous-papers', label: 'Previous Year Papers Team', shortLabel: 'PYQ', icon: FileText, group: 'DEPARTMENTS' },
  { id: 'workflow-monitoring', label: 'Workflow Monitoring', shortLabel: 'Monitor', icon: Activity, group: 'OPERATIONS' },
  { id: 'task-history', label: 'Task History', shortLabel: 'History', icon: History, group: 'OPERATIONS' },
  { id: 'error-logs', label: 'Error Logs', shortLabel: 'Errors', icon: AlertOctagon, group: 'OPERATIONS' },
  { id: 'agent-config', label: 'Agent Configuration', shortLabel: 'Config', icon: Settings, group: 'OPERATIONS' },
];

export const OrbitRightNavigation: React.FC<OrbitRightNavigationProps> = ({
  activeTab,
  onSelectTab,
  collapsed,
  onToggleCollapse,
  mobileOpen,
  onCloseMobile,
  errorCount,
  activeAgentsCount,
  pendingApprovalsCount,
}) => {
  const handleSelect = (tab: OrbitSubSection) => {
    onSelectTab(tab);
    onCloseMobile();
  };

  const groups: Array<'COMMAND' | 'DEPARTMENTS' | 'OPERATIONS'> = [
    'COMMAND',
    'DEPARTMENTS',
    'OPERATIONS',
  ];

  return (
    <>
      {mobileOpen && (
        <div
          className="aorb-rnav-backdrop"
          onClick={onCloseMobile}
          aria-hidden="true"
        />
      )}
      <aside
        className={`aorb-rnav ${collapsed ? 'collapsed' : ''} ${mobileOpen ? 'mobile-open' : ''}`}
        aria-label="AI Aspirant Orbit Navigation"
      >
        <div className="aorb-rnav-top">
          {!collapsed && <span className="aorb-rnav-heading">ORBIT NAVIGATION</span>}
          <button
            type="button"
            className="aorb-rnav-collapse-btn aorb-hide-mobile"
            onClick={onToggleCollapse}
            title={collapsed ? 'Expand Navigation Panel' : 'Collapse to Icon Sidebar'}
            aria-label={collapsed ? 'Expand Navigation Panel' : 'Collapse Navigation Panel'}
          >
            {collapsed ? <PanelRightOpen size={15} /> : <PanelRightClose size={15} />}
          </button>
          <button
            type="button"
            className="aorb-rnav-collapse-btn aorb-show-mobile"
            onClick={onCloseMobile}
            aria-label="Close Navigation Drawer"
          >
            <X size={16} />
          </button>
        </div>

        <nav className="aorb-rnav-list" role="tablist" aria-orientation="vertical">
          {groups.map((group) => (
            <div key={group} className="aorb-rnav-group">
              {!collapsed && <div className="aorb-rnav-group-label">{group}</div>}
              {NAV_ITEMS.filter((item) => item.group === group).map((item) => {
                const Icon = item.icon;
                const isActive = activeTab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    role="tab"
                    aria-selected={isActive}
                    title={item.label}
                    className={`aorb-rnav-item ${isActive ? 'active' : ''}`}
                    onClick={() => handleSelect(item.id)}
                  >
                    <span className="aorb-rnav-active-bar" />
                    <Icon size={16} className="aorb-rnav-icon" />
                    {!collapsed && <span className="aorb-rnav-label">{item.label}</span>}
                    {item.id === 'error-logs' && errorCount > 0 && (
                      <span className="aorb-badge-err">{errorCount}</span>
                    )}
                    {!collapsed && item.id === 'workflow-monitoring' && activeAgentsCount > 0 && (
                      <span className="aorb-badge-live">{activeAgentsCount}</span>
                    )}
                  </button>
                );
              })}
            </div>
          ))}
        </nav>

        {!collapsed && (
          <div className="aorb-rnav-footer">
            <div className="aorb-rnav-stat">
              <span>Active Agents</span>
              <strong>{activeAgentsCount}</strong>
            </div>
            <div className="aorb-rnav-stat">
              <span>Pending Approvals</span>
              <strong style={{ color: pendingApprovalsCount > 0 ? '#fbbf24' : '#94a3b8' }}>
                {pendingApprovalsCount}
              </strong>
            </div>
          </div>
        )}
      </aside>
    </>
  );
};
