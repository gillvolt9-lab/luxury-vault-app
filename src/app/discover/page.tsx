'use client';
import React, { useState } from 'react';
import { motion } from 'framer-motion';
import { Search, Sparkles, ArrowRight, Trash2, CheckCircle } from 'lucide-react';
import { cn } from '@/lib/utils';

const MOCK_IDEAS = [
  { id: 'idea-1', title: 'The Secret Vaults of the Vatican', category: 'Art & History', potential: 'High', reason: 'Trending search for hidden luxury archives' },
  { id: 'idea-2', title: 'The World\'s Most Expensive Private Jets', category: 'Aviation', potential: 'Medium', reason: 'Quarterly luxury travel report' },
  { id: 'idea-3', title: 'Rare Blue Diamonds: The Hope Diamond Legacy', category: 'Jewelry', potential: 'High', reason: 'Upcoming high-profile auction' },
  { id: 'idea-4', title: 'Sustainable Luxury: The Rise of Lab-Grown Gems', category: 'Ethics', potential: 'Low', reason: 'Niche interest but high growth' },
];

export default function DiscoverPage() {
  const [ideas, setIdeas] = useState(MOCK_IDEAS);
  const [isSearching, setIsSearching] = useState(false);

  const handlePromote = (id: string) => {
    alert(`Story promoted to production: ${ideas.find(i => i.id === id)?.title}`);
  };

  const handleRemove = (id: string) => {
    setIdeas(ideas.filter(i => i.id !== id));
  };

  const handleDiscover = () => {
    setIsSearching(true);
    setTimeout(() => {
      const newIdea = {
        id: `idea-${Date.now()}`,
        title: 'Exclusive Look: The 2027 Concept Hypercars',
        category: 'Automotive',
        potential: 'High',
        reason: 'Leaked prototype images surfacing'
      };
      setIdeas([newIdea, ...ideas]);
      setIsSearching(false);
    }, 1500);
  };

  return (
    <div className="space-y-8">
      <header className="flex justify-between items-end">
        <div>
          <h2 className="text-3xl font-serif font-bold text-vault-white">Discovery</h2>
          <p className="text-vault-white/40 font-sans text-sm mt-1">AI-driven story mining & luxury trend analysis</p>
        </div>
        <button 
          onClick={handleDiscover}
          disabled={isSearching}
          className="px-4 py-2 bg-vault-gold text-vault-black text-xs font-bold hover:bg-vault-goldLight transition-colors rounded-sm flex items-center gap-2 disabled:opacity-50"
        >
          {isSearching ? <div className="w-3 h-3 border-2 border-vault-black border-t-transparent rounded-full animate-spin" /> : <Sparkles className="w-3 h-3" />}
          {isSearching ? 'MINING...' : 'GENERATE IDEAS'}
        </button>
      </header>

      <div className="grid grid-cols-1 lg:grid-cols-4 gap-6">
        <div className="lg:col-span-1 space-y-4">
          <div className="p-4 bg-vault-dark premium-border rounded-sm space-y-4">
            <h3 className="text-xs font-mono uppercase tracking-widest text-vault-white/40">Filters</h3>
            <div className="space-y-2">
              {['All', 'Aviation', 'Jewelry', 'Automotive', 'Real Estate'].map(cat => (
                <label key={cat} className="flex items-center gap-2 text-sm text-vault-white/60 hover:text-vault-gold cursor-pointer transition-colors">
                  <input type="checkbox" className="accent-vault-gold bg-vault-black border-vault-gray" /> {cat}
                </label>
              ))}
            </div>
          </div>
        </div>

        <div className="lg:col-span-3 space-y-4">
          <div className="relative">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-vault-white/30" />
            <input 
              type="text" 
              placeholder="Search luxury archives..." 
              className="w-full bg-vault-dark border border-vault-gray rounded-sm py-2 pl-10 pr-4 text-sm text-vault-white placeholder:text-vault-white/20 focus:outline-none focus:border-vault-gold/50 transition-colors"
            />
          </div>

          <div className="grid grid-cols-1 gap-3">
            {ideas.map((idea, idx) => (
              <motion.div 
                initial={{ opacity: 0, x: -10 }}
                animate={{ opacity: 1, x: 0 }}
                transition={{ delay: idx * 0.05 }}
                key={idea.id} 
                className="p-4 bg-vault-dark premium-border rounded-sm flex items-center justify-between group hover:bg-vault-gray transition-all"
              >
                <div className="flex items-center gap-6">
                  <div className="text-right min-w-[80px]">
                    <span className={cn(
                      "text-[10px] font-bold px-2 py-0.5 rounded-full uppercase",
                      idea.potential === 'High' ? "bg-vault-gold/20 text-vault-gold" : "bg-vault-white/10 text-vault-white/60"
                    )}>
                      {idea.potential}
                    </span>
                  </div>
                  <div className="space-y-1">
                    <div className="text-sm font-medium text-vault-white">{idea.title}</div>
                    <div className="text-xs text-vault-white/40 flex items-center gap-2">
                      <span className="text-vault-gold/60">{idea.category}</span>
                      <span>•</span>
                      <span className="text-vault-white/60">{idea.reason}</span>
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  <button 
                    onClick={() => handleRemove(idea.id)}
                    className="p-2 text-vault-white/20 hover:text-red-400 transition-colors"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                  <button 
                    onClick={() => handlePromote(idea.id)}
                    className="px-3 py-1.5 bg-vault-gray border border-vault-gray text-vault-white text-[10px] font-bold hover:bg-vault-gold hover:text-vault-black transition-all rounded-sm flex items-center gap-1"
                  >
                    PROMOTE <ArrowRight className="w-3 h-3" />
                  </button>
                </div>
              </motion.div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
