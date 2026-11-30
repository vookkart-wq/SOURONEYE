import React, { useState } from 'react';
import { Building2 } from 'lucide-react';

interface CompanyLogoProps {
  logoUrl?: string | null;
  domain?: string | null;
  name?: string;
  size?: 'sm' | 'md' | 'lg';
}

export const CompanyLogo: React.FC<CompanyLogoProps> = ({ logoUrl, domain, name, size = 'md' }) => {
  const [failed, setFailed] = useState(false);

  const sizeClass =
    size === 'sm' ? 'w-7 h-7 text-xs' : size === 'lg' ? 'w-12 h-12 text-base' : 'w-9 h-9 text-xs';

  const fallbackLogo = domain ? `https://www.google.com/s2/favicons?domain=${encodeURIComponent(domain)}&sz=64` : '';
  const src = (!failed && logoUrl) || fallbackLogo;

  if (src && !failed) {
    return (
      <img
        src={src}
        alt={name || 'Company'}
        onError={() => setFailed(true)}
        className={`${sizeClass} rounded-lg object-contain bg-white border border-amber-200/70 p-0.5 shrink-0`}
      />
    );
  }

  return (
    <div
      className={`${sizeClass} rounded-lg bg-amber-50 border border-amber-200/80 text-amber-800 font-bold flex items-center justify-center shrink-0`}
    >
      {name ? name.slice(0, 2).toUpperCase() : <Building2 className="w-4 h-4" />}
    </div>
  );
};
