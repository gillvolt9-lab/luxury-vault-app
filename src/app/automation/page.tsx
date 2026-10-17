'use client';
import { useState, useEffect } from 'react';
import { motion } from 'framer-motion';
import { Zap, Cpu, Globe, Bell, Lock, Clock, Activity, ShieldCheck } from 'lucide-react';
import { cn } from '@/lib/utils';
import { db } from '@/lib/db';


export default function AutomationPage() {
  const [isAutoMode, setIsAutoMode] = useState(false);
  const [workers, setWorkers] = useState<any[]>([]);

  useEffect(() => {
    async function fetchWorkers() {
      // In a real app, this would hit /api/workers/status
      // For now we simulate the heartbeat retrieval
      setWorkers([
        { id: 'MAC-STUDIO-01', type: 'Local', status: 'online', load: 12 },
        { id: 'AWS-PROD-C1', type: 'Cloud', status: 'idle', load: 0 },
      ]);
    }
    fetchWorkers();
  }, []);

  const toggleAutoMode = async () => {
    const newState = !isAutoMode;
    setIsAutoMode(newState);
    // API call to update coordinator state
    console.log(`[Automation] Setting autonomous mode to: ${newState}`);
  };

  return (
    <div className="space-y-8">
      <header className="flex justify-between items-end">
        <div className="flex items-center gap-4">
          <div className="p-2 bg-vault-gray border border-vault-gold/30 rounded-sm">
            <Zap className="w-6 h-6 text-vault-gold" />
          </div>
          <div>
            <h2 className="text-3xl font-serif font-bold text-vault-white">Automation Control</h2>
            <p className="text-vault-white/40 font-sans text-sm mt-1">Autonomous orchestration & worker coordination</p>
          </div>
        </div>
        <div className="flex items-center gap-3">
          <span className={cn(
            "text-xs font-mono uppercase tracking-widest px-2 py-1 rounded-sm",
            isAutoMode ? "bg-green-500/20 text-green-500" : "bg-red-500/20 text-red-500"
          )}>
            {isAutoMode ? 'Autonomous Active' : 'Manual Mode'}
          </span>
          <button
            onClick={toggleAutoMode}
            className={cn(
              "relative inline-flex h-6 w-11 items-center rounded-full transition-colors focus:outline-none",
              isAutoMode ? "bg-vault-gold" : "bg-vault-gray"
            )}
          >
            <span className={cn(
              "inline-block h-4 w-4 transform rounded-full bg-vault-white transition-transform",
              isAutoMode ? "translate-x-6" : "translate-x-1"
            )} />
          </button>
        </div>
      </header>


      <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
        {/* Settings Panel */}
        <div className="lg:col-span-2 space-y-6">
          <div className="p-6 bg-vault-dark premium-border rounded-sm space-y-8">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-8">
              <div className="space-y-4">
                <h3 className="text-xs font-mono uppercase tracking-widest text-vault-white/40">Production Schedule</h3>
                <div className="space-y-3">
                  <div className="flex justify-between items-center p-3 bg-vault-black border border-vault-gray rounded-sm">
                    <span className="text-xs text-vault-white/60">Daily Start Time</span>
                    <input type="time" defaultValue="09:00" className="bg-transparent text-xs text-vault-gold font-mono outline-none" />
                  </div>
                  <div className="space-y-2">
                    <span className="text-[10px] text-vault-white/40 uppercase font-mono">Publication Slots</span>
                    <div className="grid grid-cols-3 gap-2">
                      {['09:00', '12:00', '15:00', '18:00', '21:00'].map(slot => (
                        <div key={slot} className="px-2 py-1 bg-vault-black border border-vault-gray text-[10px] text-center text-vault-white/60 rounded-sm">
                          {slot}
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              </div>
              <div className="space-y-4">
                <h3 className="text-xs font-mono uppercase tracking-widest text-vault-white/40">Guardrails</h3>
                <div className="space-y-3">
                  <div className="flex justify-between items-center p-3 bg-vault-black border border-vault-gray rounded-sm">
                    <span className="text-xs text-vault-white/60">Daily Quota</span>
                    <div className="flex items-center gap-2">
                      <button className="w-6 h-6 bg-vault-gray rounded-sm text-vault-white text-xs">-</button>
                      <span className="text-xs font-mono text-vault-gold">3</span>
                      <button className="w-6 h-6 bg-vault-gray rounded-sm text-vault-white text-xs">+</button>
                    </div>
                  </div>
                  <div className="flex justify-between items-center p-3 bg-vault-black border border-vault-gray rounded-sm">
                    <span className="text-xs text-vault-white/60">Quality Threshold</span>
                    <span className="text-xs font-mono text-vault-gold">85%</span>
                  </div>
                </div>
              </div>
            </div>

            <div className="pt-6 border-t border-vault-gray space-y-4">
              <div className="flex items-center justify-between p-4 bg-vault-black border border-vault-gold/20 rounded-sm">
                <div className="flex items-center gap-3">
                  <ShieldCheck className="w-4 h-4 text-vault-gold" />
                  <div className="space-y-1">
                    <div className="text-xs font-medium text-vault-white">Automatic Publication</div>
                    <div className="text-[10px] text-vault-white/40">Only videos with PASS verdict and 90%+ confidence</div>
                  </div>
                </div>
                <div className="w-10 h-5 bg-vault-gold/20 rounded-full relative cursor-pointer">
                  <div className="absolute right-1 top-1 w-3 h-3 bg-vault-gold rounded-full" />
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Worker Management */}
        <div className="space-y-6">
          <div className="p-6 bg-vault-dark premium-border rounded-sm space-y-6">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-mono uppercase tracking-widest text-vault-white/40">Active Workers</h3>
              <div className="text-[10px] text-green-500 font-mono">2 ONLINE</div>
            </div>
            <div className="space-y-3">
              {workers.map(worker => (
                <div key={worker.id} className="p-3 bg-vault-black border border-vault-gray rounded-sm space-y-2">
                  <div className="flex justify-between items-center">
                    <div className="flex items-center gap-2">
                      <Cpu className={cn("w-3 h-3", worker.type === 'Local' ? "text-vault-gold" : "text-vault-white/40")} />
                      <span className="text-xs font-medium text-vault-white">{worker.id}</span>
                    </div>
                    <span className={cn("text-[10px] font-mono", worker.status === 'online' ? "text-green-500" : "text-vault-white/40")}>{worker.status.toUpperCase()}</span>
                  </div>
                  <div className="flex justify-between text-[10px] text-vault-white/40 font-mono">
                    <span>Type: {worker.type}</span>
                    <span>Load: {worker.load}%</span>
                  </div>
                </div>
              ))}
            </div>

            <button className="w-full py-2 border border-dashed border-vault-gray text-vault-white/40 text-xs hover:text-vault-white transition-colors rounded-sm">
              ADD WORKER NODE
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
