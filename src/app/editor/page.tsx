'use client';
import React from 'react';

export default function Page() {
  return (
    <div className="space-y-6">
      <header className="flex justify-between items-end">
        <div>
          <h1 className="text-3xl font-serif font-bold text-vault-white">Video Editor</h1>
          <p className="text-vault-white/40">Arrange scenes and polish the final cut.</p>
        </div>
      </header>

      <div className="bg-vault-gray/20 border border-vault-gray/30 rounded-xl p-6 min-h-[600px] flex flex-col">
        <div className="flex-1 bg-black rounded-lg mb-4 flex items-center justify-center text-vault-white/20 italic">
          Video Preview Window
        </div>
        <div className="h-32 bg-vault-gray/30 rounded-lg p-4 overflow-x-auto flex gap-2">
          {[1,2,3,4,5].map(i => (
            <div key={i} className="w-32 h-full bg-vault-gray/50 rounded border border-vault-gray/40 flex-shrink-0 flex items-center justify-center text-xs text-vault-white/40">
              Scene {i}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
