'use client';
import React from 'react';

export default function Page() {
  return (
    <div className="space-y-6">
      <header className="flex justify-between items-end">
        <div>
          <h1 className="text-3xl font-serif font-bold text-vault-white">Published Videos</h1>
          <p className="text-vault-white/40">Archive of all released luxury content.</p>
        </div>
      </header>

      <div className="grid grid-cols-3 gap-6">
        {[1,2,3].map(i => (
          <div key={i} className="bg-vault-gray/20 border border-vault-gray/30 rounded-xl overflow-hidden">
            <div className="aspect-video bg-vault-gray/40 flex items-center justify-center text-vault-white/20">Thumbnail</div>
            <div className="p-4">
              <div className="font-bold text-vault-white">Published Video {i}</div>
              <div className="text-xs text-vault-white/40">Published Oct 16, 2026</div>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
