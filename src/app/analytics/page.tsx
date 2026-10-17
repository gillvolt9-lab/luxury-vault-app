'use client';
import React from 'react';

export default function Page() {
  return (
    <div className="space-y-6">
      <header className="flex justify-between items-end">
        <div>
          <h1 className="text-3xl font-serif font-bold text-vault-white">Analytics & Growth</h1>
          <p className="text-vault-white/40">Performance metrics and audience intelligence.</p>
        </div>
      </header>

      <div className="grid grid-cols-3 gap-6">
        <div className="bg-vault-gray/20 border border-vault-gray/30 rounded-xl p-6">
          <div className="text-xs uppercase tracking-widest text-vault-white/40 mb-1">Total Views</div>
          <div className="text-3xl font-serif font-bold text-vault-white">1.2M</div>
        </div>
        <div className="bg-vault-gray/20 border border-vault-gray/30 rounded-xl p-6">
          <div className="text-xs uppercase tracking-widest text-vault-white/40 mb-1">CTR</div>
          <div className="text-3xl font-serif font-bold text-vault-white">8.4%</div>
        </div>
        <div className="bg-vault-gray/20 border border-vault-gray/30 rounded-xl p-6">
          <div className="text-xs uppercase tracking-widest text-vault-white/40 mb-1">Avg. Retention</div>
          <div className="text-3xl font-serif font-bold text-vault-white">62%</div>
        </div>
      </div>
    </div>
  );
}
