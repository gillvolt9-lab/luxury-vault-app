'use client';
import React from 'react';

export default function Page() {
  return (
    <div className="space-y-6">
      <header className="flex justify-between items-end">
        <div>
          <h1 className="text-3xl font-serif font-bold text-vault-white">Research & Fact-Check</h1>
          <p className="text-vault-white/40">Verify claims and build an evidence base for your stories.</p>
        </div>
      </header>

      <div className="grid grid-cols-12 gap-6">
        <div className="col-span-8 space-y-4">
          <div className="bg-vault-gray/20 border border-vault-gray/30 rounded-xl p-6 min-h-[400px] flex items-center justify-center text-vault-white/20 italic">
          Select a story to begin research...
          </div>
        </div>
        <div className="col-span-4 space-y-4">
          <div className="bg-vault-gray/20 border border-vault-gray/30 rounded-xl p-6">
            <h3 className="text-sm font-bold uppercase tracking-widest text-vault-gold mb-4">Evidence Score</h3>
            <div className="text-4xl font-serif font-bold text-vault-white">--%</div>
          </div>
        </div>
      </div>
    </div>
  );
}
