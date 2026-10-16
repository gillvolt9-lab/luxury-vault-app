'use client';
import React from 'react';
import { motion } from 'framer-motion';
import { Play, AlertCircle, Clock, CheckCircle2 } from 'lucide-react';

const MOCK_PRODUCTION = [
  { id: '1', title: 'The Legacy of Patek Philippe', stage: 'Footage Sourcing', progress: 65, status: 'processing', priority: 'High' },
  { id: '2', title: 'Hypercar Evolution: Bugatti vs Koenigsegg', stage: 'AI Quality Assessment', progress: 90, status: 'qc', priority: 'Medium' },
  { id: '3', title: 'Inside the M Penthouse', stage: 'Scripting', progress: 20, status: 'scripting', priority: 'Low' },
];

export default function CommandCenter() {
  return (
    <div className="space-y-8">
      <header className="flex justify-between items-end">
        <div>
          <h2 className="text-3xl font-serif font-bold text-vault-white">Command Center</h2>
          <p className="text-vault-white/40 font-sans text-sm mt-1">System orchestration & active production queue</p>
        </div>
        <div className="flex gap-3">
          <button className="px-4 py-2 bg-vault-gray border border-vault-gray text-xs font-medium text-vault-white hover:bg-vault-dark transition-colors rounded-sm">
            EXPORT LOGS
          </button>
          <button className="px-4 py-2 bg-vault-gold text-vault-black text-xs font-bold hover:bg-vault-goldLight transition-colors rounded-sm flex items-center gap-2">
            <Play className="w-3 h-3 fill-current" /> NEW STORY
          </button>
        </div>
      </header>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
        <div className="p-6 bg-vault-dark premium-border rounded-sm space-y-2">
          <div className="text-vault-white/40 text-xs font-mono uppercase tracking-widest">Active Jobs</div>
          <div className="text-4xl font-serif font-bold text-vault-gold">3</div>
        </div>
        <div className="p-6 bg-vault-dark premium-border rounded-sm space-y-2">
          <div className="text-vault-white/40 text-xs font-mono uppercase tracking-widest">Next Publication</div>
          <div className="text-xl font-serif font-medium text-vault-white">Today, 3:00 PM EST</div>
        </div>
        <div className="p-6 bg-vault-dark premium-border rounded-sm space-y-2">
          <div className="text-vault-white/40 text-xs font-mono uppercase tracking-widest">System Health</div>
          <div className="text-xl font-serif font-medium text-green-500 flex items-center gap-2">
            <CheckCircle2 className="w-5 h-5" /> Nominal
          </div>
        </div>
      </div>

      <section className="space-y-4">
        <h3 className="text-lg font-serif text-vault-white/80">Current Production Queue</h3>
        <div className="space-y-3">
          {MOCK_PRODUCTION.map((item) => (
            <motion.div 
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              key={item.id} 
              className="p-4 bg-vault-dark premium-border rounded-sm flex items-center justify-between group hover:bg-vault-gray transition-all"
            >
              <div className="flex items-center gap-6">
                <div className="w-12 h-12 bg-vault-black rounded-sm border border-vault-gray flex items-center justify-center text-vault-gold font-serif italic">
                  {item.title[0]}
                </div>
                <div>
                  <div className="text-sm font-medium text-vault-white group-hover:text-vault-gold transition-colors">{item.title}</div>
                  <div className="text-xs text-vault-white/40 flex items-center gap-2 mt-1">
                    <span className="px-1.5 py-0.5 bg-vault-black rounded-sm border border-vault-gray text-[10px] font-mono">{item.priority}</span>
                    <span className="flex items-center gap-1"><Clock className="w-3 h-3" /> {item.stage}</span>
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-8">
                <div className="w-48 h-1.5 bg-vault-black rounded-full overflow-hidden">
                  <motion.div 
                    initial={{ width: 0 }}
                    animate={{ width: `${item.progress}%` }}
                    className="h-full bg-vault-gold"
                  />
                </div>
                <div className="text-xs font-mono text-vault-white/60 w-10 text-right">
                  {item.progress}%
                </div>
                <button className="p-2 text-vault-white/20 hover:text-vault-gold transition-colors">
                  <AlertCircle className="w-4 h-4" />
                </button>
              </div>
            </motion.div>
          ))}
        </div>
      </section>
    </div>
  );
}
