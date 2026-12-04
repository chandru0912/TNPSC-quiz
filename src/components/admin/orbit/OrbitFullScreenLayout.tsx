import React from 'react';

interface OrbitFullScreenLayoutProps {
  shellRef?: React.RefObject<HTMLDivElement | null>;
  isFullScreen: boolean;
  header: React.ReactNode;
  rightNavigation: React.ReactNode;
  workspaceClassName?: string;
  children: React.ReactNode;
}

export const OrbitFullScreenLayout: React.FC<OrbitFullScreenLayoutProps> = ({
  shellRef,
  isFullScreen,
  header,
  rightNavigation,
  workspaceClassName = '',
  children,
}) => {
  return (
    <div
      ref={shellRef}
      className={`aorb-fs-shell ${isFullScreen ? 'fullscreen' : 'embedded'}`}
    >
      {header}
      <div className="aorb-fs-body">
        <main className={`aorb-fs-workspace ${workspaceClassName}`.trim()} role="main">
          {children}
        </main>
        {rightNavigation}
      </div>
    </div>
  );
};
