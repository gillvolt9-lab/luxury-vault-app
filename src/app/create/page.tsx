'use client';
import React, { useState } from 'react';
import { motion } from 'framer-motion';
import { Save, Wand2, FileText, MessageSquare, ArrowLeft, CheckCircle } from 'lucide-react';
import { cn } from '@/lib/utils';

export default function CreatePage() {
  const [script, setScript] = useState<string>("");
  const [isGenerating, setIsGenerating] = useState(false);
  const [activeTab, setActiveTab] = useState<'script' | 'structure'>('script');

  const handleGenerate = async () => {
    setIsGenerating(true);
    // Simulating AI Script Generation
    setTimeout(() => {
      setScript(
        "HOOK: (0:00-0:10)\nVisual: Slow pan across the Patek Philippe Grandmaster Chime.\nAudio: 'The pinnacle of horology isn\'t just about telling time; it\'s about capturing history.'\n\nBODY: (0:10-0:45)\nVisual: Macro shots of the complications, the chime mechanism.\nAudio: 'With 20 complications and two independent dials, the Grandmaster Chime represents a decade of engineering...'\n\nOUTRO: (0:45-1:00)\nVisual: Logo fade out.\nAudio: 'Luxury isn\'t what you buy, it\'s what you preserve. Welcome to the Vault.'"
      );
      setIsGenerating(false);
    }, 2000);
  };

  return (
    <div className="space-y-8">
      <header className="flex justify-between items-end">
        <div className="flex items-center gap-4">
          <button className="p-2 text-vault-white/40 hover:text-vault-white transition-colors">
            <ArrowLeft className="w-5 h-5" />
          </button>
          <div>
            <h2 className="text-3xl font-serif font-bold text-vault-white">Creative Studio</h2>
            <p className="text-vault-white/40 font-sans text-sm mt-1">Story: The Legacy of Patek Philippe</p>
          </div>
        </div>
        <div className="flex gap-3">
          <button className="px-4 py-2 bg-vault-gray border border-vault-gray text-xs font-medium text-vault-white hover:bg-vault-dark transition-colors rounded-sm">
            SAVE DRAFT
          </button>
          <button className="px-4 py-2 bg-vault-gold text-vault-black text-xs font-bold hover:bg-vault-goldLight transition-colors rounded-sm flex items-center gap-2">
            <CheckCircle className="w-3 h-3" /> APPROVE SCRIPT
          </button>
        </div>
      </header>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8">
        {/* Left Panel: Story Structure */}
        <div className="lg:col-span-4 space-y-6">
          <div className="p-6 bg-vault-dark premium-border rounded-sm space-y-6">
            <div className="flex gap-4 border-b border-vault-gray pb-4">
              <button 
                onClick={() => setActiveTab('structure')}
                className={cn("text-xs font-bold uppercase tracking-widest transition-colors", activeTab === 'structure' ? "text-vault-gold" : "text-vault-white/40 hover:text-vault-white")}
              >
                Structure
              </button>
              <button 
                onClick={() => setActiveTab('script')}
                className={cn("text-xs font-bold uppercase tracking-widest transition-colors", activeTab === 'script' ? "text-vault-gold" : "text-vault-white/40 hover:text-vault-white")}
              >
                Details
              </button>
            </div>

            {activeTab === 'structure' ? (
              <div className="space-y-4">
                {[
                  { label: 'The Hook', duration: '10s', status: 'done' },
                  { label: 'Historical Context', duration: '30s', status: 'done' },
                  { label: 'Technical Deep-Dive', duration: '40s', status: 'pending' },
                  { label: 'The Verdict', duration: '20s', status: 'pending' },
                ].map((step, i) => (
                  <div key={i} className="flex items-center justify-between p-3 bg-vault-black border border-vault-gray rounded-sm">
                    <div className="flex items-center gap-3">
                      <div className={cn("w-4 h-4 rounded-full border", step.status === 'done' ? "bg-vault-gold border-vault-gold" : "border-vault-gray")} />
                      <span className="text-xs font-medium text-vault-white">{step.label}</span>
                    </div>
                    <span className="text-[10px] font-mono text-vault-white/40">{step.duration}</span>
                  </div>
                ))}
              </div>
            ) : (
              <div className="space-y-4">
                <div className="space-y-2">
                  <label className="text-[10px] font-mono uppercase text-vault-white/40">Target Tone</label>
                  <select className="w-full bg-vault-black border border-vault-gray p-2 text-xs text-vault-white rounded-sm">
                    <option>Sophisticated & Reserved</option>
                    <option>Dramatic & High-Energy</option>
                    <option>Analytical & Academic</option>
                  </select>
                </div>
                <div className="space-y-2">
                  <label className="text-[10px] font-mono uppercase text-vault-white/40">Core Narrative Angle</label>
                  <textarea 
                    className="w-full bg-vault-black border border-vault-gray p-2 text-xs text-vault-white rounded-sm h-24 resize-none"
                    placeholder="e.g. Focus on the rarity of the movement over the brand name..."
                  />
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Right Panel: Script Editor */}
        <div className="lg:col-span-8 space-y-4">
          <div className="flex justify-between items-center">
            <div className="flex items-center gap-2 text-vault-white/40">
              <FileText className="w-4 h-4" />
              <span className="text-xs font-mono uppercase tracking-wider">Production Script v1.0</span>
            </div>
            <button 
              onClick={handleGenerate}
              disabled={isGenerating}
              className="px-4 py-2 bg-vault-gray border border-vault-gold/30 text-vault-gold text-xs font-bold hover:bg-vault-gold hover:text-vault-black transition-all rounded-sm flex items-center gap-2 disabled:opacity-50"
            >
              {isGenerating ? <div className="w-3 h-3 border-2 border-vault-gold border-t-transparent rounded-full animate-spin" /> : <Wand2 className="w-3 h-3" />}
              AI GENERATE SCRIPT
            </button>
          </div>

          <div className="relative group">
            <textarea 
              value={script}
              onChange={(e) => setScript(e.target.value)}
              className="w-full h-[600px] bg-vault-dark border border-vault-gray rounded-sm p-8 text-lg font-serif leading-relaxed text-vault-white placeholder:text-vault-white/10 focus:outline-none focus:border-vault-gold/50 transition-all resize-none"
              placeholder="The script will appear here after generation..."
            />
            <div className="absolute bottom-4 right-4 flex gap-2">
               <button className="p-2 bg-vault-black/50 backdrop-blur border border-vault-gray text-vault-white/40 hover:text-vault-white transition-colors rounded-full">
                 <MessageSquare className="w-4 h-4" />
               </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
