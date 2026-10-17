'use client';
import React from 'react';

export default function Page() {
  return (
    <div className="space-y-6">
      <header className="flex justify-between items-end">
        <div>
          <h1 className="text-3xl font-serif font-bold text-vault-white">Voice & Captions</h1>
          <p className="text-vault-white/40">Synthesize narration and refine subtitles.</p>
        </div>
      </header>

      <div className="grid grid-cols-2 gap-6">
        <div className="bg-vault-gray/20 border border-vault-gray/30 rounded-xl p-6 space-y-4">
          <h3 className="text-sm font-bold uppercase tracking-widest text-vault-gold">Narration</h3>
          <div className="space-y-2">
            <div className="p-3 bg-vault-gray/30 rounded border border-vault-gray/40 text-sm text-vault-white/60">Select Voice Profile...</div>
            <div className="p-3 bg-vault-gray/30 rounded border border-vault-gray/40 text-sm text-vault-white/60">Adjust Pacing...</div>
          </div>
        </div>
        <div className="bg-vault-gray/20 border border-vault-gray/30 rounded-xl p-6 space-y-4">
          <h3 className="text-sm font-bold uppercase tracking-widest text-vault-gold">Captions</h3>
          <div className="p-3 bg-vault-gray/30 rounded border border-vault-gray/40 text-sm text-vault-white/60 h-32">Caption Preview...</div>
        </div>
      </div>
    </div>
  );
}
