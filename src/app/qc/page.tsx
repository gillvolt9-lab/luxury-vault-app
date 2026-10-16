'use client';
import React, { useState } from 'react';
import { motion } from 'framer-motion';
import { CheckCircle2, XCircle, AlertTriangle, FileSearch, RotateCcw, ShieldAlert, ArrowRight } from 'lucide-react';
import { cn } from '@/lib/utils';
import { QCVerdict, QCCheck } from '@/types/qc';

const MOCK_CHECKS: QCCheck[] = [
  { id: 'c1', category: 'Visual', label: 'Subject Relevance', status: 'pass', finding: 'Footage accurately depicts Patek Philippe Grandmaster Chime throughout.', severity: 'low', timestamp: Date.now() },
  { id: 'c2', category: 'Visual', label: 'Visual Polish', status: 'warn', finding: 'Minor flicker detected at 0:12 during transition.', severity: 'low', timestamp: Date.now() },
  { id: 'c3', category: 'Audio', label: 'Narration Clarity', status: 'pass', finding: 'AI voice is natural, intelligible, and well-paced.', severity: 'low', timestamp: Date.now() },
  { id: 'c4', category: 'Narrative', label: 'Factual Accuracy', status: 'fail', finding: 'Claim regarding 20 complications at 0:22 is disputed by latest specs.', severity: 'high', timestamp: Date.now() },
  { id: 'c5', category: 'Technical', label: 'Caption Alignment', status: 'pass', finding: 'Captions are synchronized with speech.', severity: 'low', timestamp: Date.now() },
];

export default function QCPage() {
  const [verdict, setVerdict] = useState<QCVerdict>('NEEDS_REVISION');
  const [checks, setChecks] = useState(MOCK_CHECKS);

  const handleFix = (checkId: string) => {
    alert(`Sending check ${checkId} back to Creative Studio for revision...`);
  };

  return (
    <div className="space-y-8">
      <header className="flex justify-between items-end">
        <div className="flex items-center gap-4">
          <div className="p-2 bg-vault-gray border border-vault-gold/30 rounded-sm">
            <ShieldAlert className="w-6 h-6 text-vault-gold" />
          </div>
          <div>
            <h2 className="text-3xl font-serif font-bold text-vault-white">Quality Control</h2>
            <p className="text-vault-white/40 font-sans text-sm mt-1">Final verification before publication</p>
          </div>
        </div>
        <div className="flex gap-3">
          <button className="px-4 py-2 bg-vault-gray border border-vault-gray text-xs font-medium text-vault-white hover:bg-vault-dark transition-colors rounded-sm">
            RE-RUN AI ANALYSIS
          </button>
          <button 
            disabled={verdict !== 'PASS' && verdict !== 'PASS_WARNING'}
            className={cn(
              "px-4 py-2 text-xs font-bold transition-colors rounded-sm flex items-center gap-2",
              (verdict === 'PASS' || verdict === 'PASS_WARNING') 
                ? "bg-vault-gold text-vault-black hover:bg-vault-goldLight" 
                : "bg-vault-gray text-vault-white/20 cursor-not-allowed"
            )}
          >
            <ArrowRight className="w-3 h-3" /> APPROVE FOR PUBLISHING
          </button>
        </div>
      </header>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8">
        {/* Verdict Panel */}
        <div className="lg:col-span-4 space-y-6">
          <div className="p-8 bg-vault-dark premium-border rounded-sm text-center space-y-6">
            <div className="text-xs font-mono uppercase tracking-widest text-vault-white/40">Final Verdict</div>
            
            <div className="flex justify-center">
              {verdict === 'PASS' && <CheckCircle2 className="w-20 h-20 text-green-500" />}
              {verdict === 'PASS_WARNING' && <AlertTriangle className="w-20 h-20 text-yellow-500" />}
              {verdict === 'NEEDS_REVISION' && <RotateCcw className="w-20 h-20 text-vault-gold" />}
              {verdict === 'BLOCKED' && <XCircle className="w-20 h-20 text-red-500" />}
            </div>

            <div className={cn(
              "text-4xl font-serif font-bold uppercase tracking-tighter",
              verdict === 'PASS' ? "text-green-500" : 
              verdict === 'PASS_WARNING' ? "text-yellow-500" : 
              verdict === 'NEEDS_REVISION' ? "text-vault-gold" : "text-red-500"
            )}>
              {verdict.replace('_', ' ')}
            </div>

            <div className="p-4 bg-vault-black rounded-sm border border-vault-gray text-left space-y-2">
              <div className="flex justify-between text-[10px] font-mono text-vault-white/40 uppercase">
                <span>AI Confidence Score</span>
                <span>84%</span>
              </div>
              <div className="w-full h-1 bg-vault-gray rounded-full overflow-hidden">
                <div className="w-[84%] h-full bg-vault-gold" />
              </div>
            </div>
          </div>

          <div className="p-6 bg-vault-dark premium-border rounded-sm space-y-4">
            <h3 className="text-xs font-mono uppercase tracking-widest text-vault-white/40">Summary</h3>
            <p className="text-sm text-vault-white/80 leading-relaxed italic">
              "Overall production value is high. However, a critical factual error regarding the movement complications prevents immediate publication. Visuals are excellent."
            </p>
          </div>
        </div>

        {/* Detailed Checklist */}
        <div className="lg:col-span-8 space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-mono uppercase tracking-widest text-vault-white/40">Verification Scorecard</h3>
            <div className="flex items-center gap-4 text-[10px] font-mono text-vault-white/40">
              <span className="flex items-center gap-1"><div className="w-2 h-2 bg-green-500 rounded-full" /> Pass</span>
              <span className="flex items-center gap-1"><div className="w-2 h-2 bg-yellow-500 rounded-full" /> Warning</span>
              <span className="flex items-center gap-1"><div className="w-2 h-2 bg-red-500 rounded-full" /> Fail</span>
            </div>
          </div>

          <div className="space-y-3">
            {checks.map((check) => (
              <motion.div 
                key={check.id} 
                className="p-4 bg-vault-dark premium-border rounded-sm flex items-start justify-between group hover:bg-vault-gray transition-all"
              >
                <div className="flex items-start gap-4">
                  <div className={cn(
                    "mt-1 p-1 rounded-full",
                    check.status === 'pass' ? "bg-green-500/20 text-green-500" : 
                    check.status === 'warn' ? "bg-yellow-500/20 text-yellow-500" : "bg-red-500/20 text-red-500"
                  )}>
                    {check.status === 'pass' ? <CheckCircle2 className="w-3 h-3" /> : 
                     check.status === 'warn' ? <AlertTriangle className="w-3 h-3" /> : <XCircle className="w-3 h-3" />}
                  </div>
                  <div className="space-y-1">
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-medium text-vault-white">{check.label}</span>
                      <span className="text-[10px] px-1.5 py-0.5 bg-vault-black rounded-sm border border-vault-gray text-vault-white/40 font-mono uppercase">
                        {check.category}
                      </span>
                    </div>
                    <p className="text-xs text-vault-white/60 leading-relaxed">{check.finding}</p>
                  </div>
                </div>

                <div className="flex items-center gap-3">
                  {check.status === 'fail' && (
                    <button 
                      onClick={() => handleFix(check.id)}
                      className="px-3 py-1.5 bg-vault-black border border-vault-gold/30 text-vault-gold text-[10px] font-bold hover:bg-vault-gold hover:text-vault-black transition-all rounded-sm flex items-center gap-1"
                    >
                      <RotateCcw className="w-3 h-3" /> FIX
                    </button>
                  )}
                </div>
              </motion.div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
