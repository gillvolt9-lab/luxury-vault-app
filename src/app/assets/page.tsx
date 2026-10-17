'use client';
import React from 'react';

export default function Page() {
  return (
    <div className="space-y-6">
      <header className="flex justify-between items-end">
        <div>
          <h1 className="text-3xl font-serif font-bold text-vault-white">Asset Library</h1>
          <p className="text-vault-white/40">Central repository for all luxury media assets.</p>
        </div>
      </header>

      <div className="grid grid-cols-4 gap-4">
        {[1,2,3,4,5,6,7,8].map(i => (
          <div key={i} className="aspect-video bg-vault-gray/20 border border-vault-gray/30 rounded-lg flex items-center justify-center text-vault-white/20">
            Asset {i}
          </div>
        ))}
      </div>
    </div>
  );
}
