'use client';
import React, { useState } from 'react';
import { motion } from 'framer-motion';
import { Search, CheckCircle, XCircle, AlertTriangle, ExternalLink, Film, Layers } from 'lucide-react';
import { cn } from '@/lib/utils';
import { FootageCandidate } from '@/types/footage';

const MOCK_CANDIDATES: FootageCandidate[] = [
  { id: 'f1', storyId: 's1', sceneIndex: 0, query: 'Patek Philippe Grandmaster Chime pan', url: 'https://example.com/v1', thumbnailUrl: 'https://images.unsplash.com/photo-1523170335258-f5ed11844a49?q=80&w=400', source: 'YouTube', duration: 12, relevanceScore: 0.98, status: 'candidate', rightsCleared: false, attribution: 'Patek Philippe Official' },
  { id: 'f2', storyId: 's1', sceneIndex: 0, query: 'luxury watch close up', url: 'https://example.com/v2', thumbnailUrl: 'https://images.unsplash.com/photo-1547996160-817eb9957693?q=80&w=400', source: 'Stock', duration: 8, relevanceScore: 0.75, status: 'candidate', rightsCleared: true, attribution: 'Getty Images' },
  { id: 'f3', storyId: 's1', sceneIndex: 1, query: 'watch complications macro', url: 'https://example.com/v3', thumbnailUrl: 'https://images.unsplash.com/photo-1509048191087-357715973071?q=80&w=400', source: 'YouTube', duration: 15, relevanceScore: 0.92, status: 'candidate', rightsCleared: false, attribution: 'Horology Channel' },
];

export default function FootageDiscoveryPage() {
  const [candidates, setCandidates] = useState(MOCK_CANDIDATES);

  const updateStatus = (id: string, status: 'approved' | 'rejected') => {
    setCandidates(prev => prev.map(c => c.id === id ? { ...c, status } : c));
  };

  return (
    <div className="space-y-8">
      <header className="flex justify-between items-end">
        <div className="flex items-center gap-4">
          <div className="p-2 bg-vault-gray border border-vault-gold/30 rounded-sm">
            <Film className="w-6 h-6 text-vault-gold" />
          </div>
          <div>
            <h2 className="text-3xl font-serif font-bold text-vault-white">Footage Discovery</h2>
            <p className="text-vault-white/40 font-sans text-sm mt-1">Story: The Legacy of Patek Philippe</p>
          </div>
        </div>
        <div className="flex gap-3">
          <button className="px-4 py-2 bg-vault-gray border border-vault-gray text-xs font-medium text-vault-white hover:bg-vault-dark transition-colors rounded-sm">
            RE-SCAN SCRIPT
          </button>
          <button className="px-4 py-2 bg-vault-gold text-vault-black text-xs font-bold hover:bg-vault-goldLight transition-colors rounded-sm flex items-center gap-2">
            <Layers className="w-3 h-3" /> MATCH TO TIMELINE
          </button>
        </div>
      </header>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
        {/* Scene Guide */}
        <div className="lg:col-span-1 space-y-4">
          <div className="p-6 bg-vault-dark premium-border rounded-sm space-y-4">
            <h3 className="text-xs font-mono uppercase tracking-widest text-vault-white/40 mb-4">Scene Requirements</h3>
            {[
              { index: 0, text: "Slow pan across the Patek Philippe Grandmaster Chime", status: 'matched' },
              { index: 1, text: "Macro shots of the complications, the chime mechanism", status: 'searching' },
              { index: 2, text: "Logo fade out with a dark background", status: 'missing' },
            ].map((scene) => (
              <div key={scene.index} className="p-3 bg-vault-black border border-vault-gray rounded-sm space-y-2">
                <div className="flex justify-between items-center">
                  <span className="text-[10px] font-mono text-vault-white/40 uppercase">Scene {scene.index + 1}</span>
                  <span className={cn(
                    "text-[10px] px-1.5 py-0.5 rounded-sm font-bold uppercase",
                    scene.status === 'matched' ? "bg-green-500/20 text-green-500" : 
                    scene.status === 'searching' ? "bg-vault-gold/20 text-vault-gold" : "bg-red-500/20 text-red-500"
                  )}>
                    {scene.status}
                  </span>
                </div>
                <p className="text-xs text-vault-white/80 leading-relaxed">{scene.text}</p>
              </div>
            ))}
          </div>
        </div>

        {/* Candidate Grid */}
        <div className="lg:col-span-2 space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-mono uppercase tracking-widest text-vault-white/40">AI-Matched Candidates</h3>
            <div className="flex items-center gap-2 text-[10px] text-vault-white/40">
              <span className="flex items-center gap-1"><div className="w-2 h-2 bg-vault-gold rounded-full" /> High Relevance</span>
              <span className="flex items-center gap-1 ml-3"><div className="w-2 h-2 bg-vault-white/20 rounded-full" /> Low Relevance</span>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {candidates.map((clip) => (
              <motion.div 
                key={clip.id} 
                className="bg-vault-dark premium-border rounded-sm overflow-hidden group hover:border-vault-gold/50 transition-all"
              >
                <div className="relative aspect-video bg-vault-black">
                  <img src={clip.thumbnailUrl} alt="Clip preview" className="w-full h-full object-cover opacity-80 group-hover:opacity-100 transition-opacity" />
                  <div className="absolute top-2 right-2 flex gap-1">
                    <span className="px-2 py-1 bg-black/60 backdrop-blur text-[10px] text-vault-white rounded-sm font-mono">
                      {clip.duration}s
                    </span>
                  </div>
                  <div className="absolute bottom-2 left-2">
                    <span className="px-2 py-1 bg-vault-gold text-vault-black text-[10px] font-bold rounded-sm uppercase">
                      {clip.source}
                    </span>
                  </div>
                </div>
                <div className="p-4 space-y-3">
                  <div className="flex justify-between items-start gap-4">
                    <div className="space-y-1">
                      <div className="text-xs font-medium text-vault-white truncate max-w-[150px]">{clip.query}</div>
                      <div className="text-[10px] text-vault-white/40 truncate max-w-[150px]">Attrib: {clip.attribution}</div>
                    </div>
                    <div className="text-right">
                      <div className="text-lg font-serif font-bold text-vault-gold">{Math.round(clip.relevanceScore * 100)}%</div>
                      <div className="text-[8px] font-mono text-vault-white/30 uppercase">Match</div>
                    </div>
                  </div>

                  <div className="flex items-center justify-between pt-3 border-t border-vault-gray">
                    <div className="flex items-center gap-2">
                      {!clip.rightsCleared && (
                        <div className="flex items-center gap-1 text-red-400 text-[10px] font-medium">
                          <AlertTriangle className="w-3 h-3" /> Rights Unverified
                        </div>
                      )}
                      {clip.rightsCleared && (
                        <div className="flex items-center gap-1 text-green-400 text-[10px] font-medium">
                          <CheckCircle className="w-3 h-3" /> Cleared
                        </div>
                      )}
                    </div>
                    <div className="flex gap-2">
                      <a href={clip.url} target="_blank" className="p-2 text-vault-white/40 hover:text-vault-white transition-colors">
                        <ExternalLink className="w-4 h-4" />
                      </a>
                      <button 
                        onClick={() => updateStatus(clip.id, 'rejected')}
                        className={cn("p-2 rounded-sm transition-colors", clip.status === 'rejected' ? "bg-red-500/20 text-red-500" : "text-vault-white/20 hover:text-red-400")}
                      >
                        <XCircle className="w-4 h-4" />
                      </button>
                      <button 
                        onClick={() => updateStatus(clip.id, 'approved')}
                        className={cn("p-2 rounded-sm transition-colors", clip.status === 'approved' ? "bg-vault-gold text-vault-black" : "text-vault-white/20 hover:text-vault-gold")}
                      >
                        <CheckCircle className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                </div>
              </motion.div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
