import React from 'react';
import { useLocation } from 'react-router-dom';

export type AiOfficeBackdropVariant = 'campus' | 'library' | 'exam' | 'admin';

interface AiOfficeBackdropProps {
  variant?: AiOfficeBackdropVariant;
}

function inferVariantFromPath(pathname: string): AiOfficeBackdropVariant {
  const p = pathname.toLowerCase();
  if (p === '/admin' || p.startsWith('/admin/')) {
    return 'admin';
  }
  if (
    p.startsWith('/mcq-practice') ||
    p.startsWith('/practice') ||
    p.startsWith('/mock-tests') ||
    p.startsWith('/previous-papers') ||
    p.startsWith('/study-materials-practice') ||
    p.includes('/test/')
  ) {
    return 'exam';
  }
  if (
    p.startsWith('/study-materials') ||
    p.startsWith('/study-notes') ||
    p.startsWith('/school-materials') ||
    p.startsWith('/materials') ||
    p.startsWith('/group')
  ) {
    return 'library';
  }
  return 'campus';
}

function isAdminAgentOfficePath(pathname: string): boolean {
  const p = pathname.toLowerCase();
  return (
    p === '/admin/ai-aspirant-orbit' ||
    p.startsWith('/admin/ai-aspirant-orbit/') ||
    p === '/admin/ai-agent-workflow' ||
    p.startsWith('/admin/ai-agent-workflow/') ||
    p === '/admin/control-center' ||
    p.startsWith('/admin/control-center/')
  );
}

export const AiOfficeBackdrop: React.FC<AiOfficeBackdropProps> = ({ variant }) => {
  const location = useLocation();
  const resolvedVariant = variant || inferVariantFromPath(location.pathname);

  // Strictly isolate the Agent Office Setup image to Admin Agent Office / Control Center routes ONLY.
  // Never render or fetch the Agent Office image anywhere in Student View or Student Panel routes.
  const showAdminOfficeImage =
    resolvedVariant === 'admin' && (variant === 'admin' || isAdminAgentOfficePath(location.pathname));

  return (
    <div className={`ai-office-backdrop variant-${resolvedVariant}`} aria-hidden="true">
      {showAdminOfficeImage && (
        <img
          src="/assets/tnpsc-ai-office-bg.jpg"
          alt=""
          className="ai-office-backdrop-img"
          loading="eager"
          decoding="async"
        />
      )}
      <div className="ai-office-backdrop-overlay" />
      <div className="ai-office-backdrop-grid" />
      <div className="ai-office-ambient-glow glow-cyan" />
      <div className="ai-office-ambient-glow glow-purple" />
    </div>
  );
};

export default AiOfficeBackdrop;
