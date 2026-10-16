'use client';
import React, { useState } from 'react';
import { motion } from 'framer-motion';
import { Image as ImageIcon, Type, Hash, Calendar, CheckCircle, Send, AlertCircle } from 'lucide-react';
import { cn } from '@/lib/utils';

const MOCK_PACKAGE = {
  titles: [
    { candidate: "The Patek Philippe Grandmaster Chime: A Masterpiece of Time", explanation: "Direct and authoritative, focuses on the specific model." },
    { candidate: "Why the Grandmaster Chime is the Most Complex Watch Ever Made", explanation: "Curiosity gap; targets the 'engineering' audience." },
    { candidate: "Inside the Vault: Patek Philippe's Impossible Watch", explanation: "Strong brand identity ('The Vault'), creates mystery." },
  ],
  selectedTitle: "Inside the Vault: Patek Philippe's Impossible Watch",
  description: "Discover the intricate world of the Patek Philippe Grandmaster Chime. From its 20 complications to its historic auction record, we explore why this timepiece is the pinnacle of horological achievement. #PatekPhilippe #LuxuryWatches #Horology #GrandmasterChime",
  hashtags: ["#PatekPhilippe", "#LuxuryWatches", "#Horology", "#GrandmasterChime"],
  thumbnailUrl: 'https://images.unsplash.com/photo-1523170335258-f5ed11844a49?q=80&w=800',
};

export default function PublishingPage() {
  const [packageData, setPackageData] = useState(MOCK_PACKAGE);
  const [isPublishing, setIsPublishing] = useState(false);

  const handlePublish = () => {
    setIsPublishing(true);
    setTimeout(() => {
      alert("Video successfully published to YouTube!");
      setIsPublishing(false);
    }, 2000);
  };

  return (
    <div className="space-y-8">
      <header className="flex justify-between items-end">
        <div className="flex items-center gap-4">
          <div className="p-2 bg-vault-gray border border-vault-gold/30 rounded-sm">
            <Send className="w-6 h-6 text-vault-gold" />
          </div>
          <div>
            <h2 className="text-3xl font-serif font-bold text-vault-white">Publishing Suite</h2>
            <p className="text-vault-white/40 font-sans text-sm mt-1">Metadata optimization & delivery</p>
          </div>
        </div>
        <button 
          onClick={handlePublish}
          disabled={isPublishing}
          className="px-6 py-3 bg-vault-gold text-vault-black text-xs font-bold hover:bg-vault-goldLight transition-colors rounded-sm flex items-center gap-2 disabled:opacity-50"
        >
          {isPublishing ? <div className="w-3 h-3 border-2 border-vault-black border-t-transparent rounded-full animate-spin" /> : <CheckCircle className="w-3 h-3" />}
          {isPublishing ? 'PUBLISHING...' : 'CONFIRM & PUBLISH'}
        </button>
      </header>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8">
        {/* Metadata Editor */}
        <div className="lg:col-span-8 space-y-6">
          <div className="p-6 bg-vault-dark premium-border rounded-sm space-y-6">
            <div className="flex items-center gap-2 text-vault-white/40 mb-4">
              <Type className="w-4 h-4" />
              <span className="text-xs font-mono uppercase tracking-widest">Title Strategy</span>
            </div>
            <div className="space-y-3">
              {packageData.titles.map((t, i) => (
                <div 
                  key={i} 
                  className={cn(
                    "p-4 border rounded-sm cursor-pointer transition-all",
                    t.candidate === packageData.selectedTitle 
                      ? "border-vault-gold bg-vault-gold/5 text-vault-white" 
                      : "border-vault-gray text-vault-white/60 hover:border-vault-gold/30"
                  )}
                  onClick={() => setPackageData({...packageData, selectedTitle: t.candidate})}
                >
                  <div className="flex justify-between items-start mb-1">
                    <span className="text-sm font-medium">{t.candidate}</span>
                    {t.candidate === packageData.selectedTitle && <CheckCircle className="w-3 h-3 text-vault-gold" />}
                  </div>
                  <p className="text-[10px] text-vault-white/40 italic">{t.explanation}</p>
                </div>
              ))}
            </div>
          </div>

          <div className="p-6 bg-vault-dark premium-border rounded-sm space-y-6">
            <div className="flex items-center gap-2 text-vault-white/40 mb-4">
              <FileText className="w-4 h-4" />
              <span className="text-xs font-mono uppercase tracking-widest">Description & Tags</span>
            </div>
            <textarea 
              value={packageData.description}
              onChange={(e) => setPackageData({...packageData, description: e.target.value})}
              className="w-full h-32 bg-vault-black border border-vault-gray p-4 text-sm text-vault-white rounded-sm focus:outline-none focus:border-vault-gold/50 transition-all resize-none"
            />
            <div className="flex flex-wrap gap-2">
              {packageData.hashtags.map(tag => (
                <span key={tag} className="px-2 py-1 bg-vault-gray border border-vault-gray text-[10px] text-vault-gold rounded-sm font-mono flex items-center gap-1">
                  <Hash className="w-2 h-2" /> {tag}
                </span>
              ))}
              <button className="px-2 py-1 border border-dashed border-vault-gray text-[10px] text-vault-white/40 hover:text-vault-white transition-colors rounded-sm">
                + ADD TAG
              </button>
            </div>
          </div>
        </div>

        {/* Asset Preview */}
        <div className="lg:col-span-4 space-y-6">
          <div className="p-6 bg-vault-dark premium-border rounded-sm space-y-6">
            <div className="flex items-center gap-2 text-vault-white/40 mb-4">
              <ImageIcon className="w-4 h-4" />
              <span className="text-xs font-mono uppercase tracking-widest">Thumbnail Preview</span>
            </div>
            <div className="relative aspect-square bg-vault-black rounded-sm overflow-hidden border border-vault-gray group">
              <img src={packageData.thumbnailUrl} alt="Thumbnail" className="w-full h-full object-cover opacity-80 group-hover:opacity-100 transition-opacity" />
              <div className="absolute inset-0 flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity bg-black/40">
                <button className="px-3 py-1.5 bg-vault-gold text-vault-black text-[10px] font-bold rounded-sm">CHANGE IMAGE</button>
              </div>
            </div>
            <div className="p-3 bg-vault-black rounded-sm border border-vault-gray space-y-2">
              <div className="flex justify-between text-[10px] font-mono">
                <span className="text-vault-white/40">Consistency Score</span>
                <span className="text-green-500">98%</span>
              </div>
              <div className="w-full h-1 bg-vault-gray rounded-full overflow-hidden">
                <div className="w-[98%] h-full bg-green-500" />
              </div>
              <p className="text-[10px] text-vault-white/30 italic">Thumbnail matches script subject and video visual style.</p>
            </div>
          </div>

          <div className="p-6 bg-vault-dark premium-border rounded-sm space-y-4">
            <div className="flex items-center gap-2 text-vault-white/40 mb-2">
              <Calendar className="w-4 h-4" />
              <span className="text-xs font-mono uppercase tracking-widest">Scheduling</span>
            </div>
            <div className="space-y-3">
              <div className="flex justify-between items-center p-2 bg-vault-black rounded-sm border border-vault-gray">
                <span className="text-xs text-vault-white/60">Slot: Today, 3:00 PM</span>
                <div className="w-3 h-3 bg-vault-gold rounded-full" />
              </div>
              <button className="w-full py-2 text-xs font-medium text-vault-white/40 hover:text-vault-white transition-colors border border-dashed border-vault-gray rounded-sm">
                CHANGE SLOT
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
