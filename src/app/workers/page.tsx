'use client';
import React from 'react';

export default function Page() {
  return (
    <div className="space-y-6">
      <header className="flex justify-between items-end">
        <div>
          <h1 className="text-3xl font-serif font-bold text-vault-white">Cloud & Local Workers</h1>
          <p className="text-vault-white/40">Infrastructure health and workload orchestration.</p>
        </div>
      </header>

      <div className="grid grid-cols-2 gap-6">
        <div className="bg-vault-gray/20 border border-vault-gray/30 rounded-xl p-6 space-y-4">
          <h3 className="text-sm font-bold uppercase tracking-widest text-vault-gold">Cloud Coordinator</h3>
          <div className="flex items-center gap-2 text-sm text-vault-white">
            <div className="w-2 h-2 rounded-full bg-green-500" />
            <span>Operational (Vercel)</span>
          </div>
        </div>
        <div className="bg-vault-gray/20 border border-vault-gray/30 rounded-xl p-6 space-y-4">
          <h3 className="text-sm font-bold uppercase tracking-widest text-vault-gold">Local Worker (Mac Studio)</h3>
          <div className="flex items-center gap-2 text-sm text-vault-white">
            <div className="w-2 h-2 rounded-full bg-green-500 animate-pulse" />
            <span>Active - Rendering Job #456</span>
          </div>
        </div>
      </div>
    </div>
  );
}
