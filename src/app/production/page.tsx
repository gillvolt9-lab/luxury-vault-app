'use client';
import React, { useState, useEffect } from 'react';
import { motion } from 'framer-motion';
import { Play, RotateCcw, FileVideo, Download, AlertCircle, CheckCircle2, HardDrive } from 'lucide-react';
import { cn } from '@/lib/utils';

const PROFILES = [
  { id: 'p1', name: 'YouTube Standard', resolution: '1080p', format: 'mp4' },
  { id: 'p2', name: 'TikTok/Shorts', resolution: 'Vertical', format: 'mp4' },
  { id: 'p3', name: 'Master Archive', resolution: '4K', format: 'mov' },
];

const INITIAL_JOBS = [
  { id: 'j1', storyId: 's1', title: 'The Legacy of Patek Philippe', status: 'completed', progress: 100, outputUrl: '/assets/videos/sample.mp4', profileId: 'p1' },
  { id: 'j2', storyId: 's2', title: 'Hypercar Evolution', status: 'rendering', progress: 42, profileId: 'p2' },
];

export default function ProductionPage() {
  const [jobs, setJobs] = useState(INITIAL_JOBS);
  const [selectedProfile, setSelectedProfile] = useState('p1');

  // Simulate render progress for active jobs
  useEffect(() => {
    const timer = setInterval(() => {
      setJobs(prev => prev.map(job => {
        if (job.status === 'rendering' && job.progress < 100) {
          const nextProgress = job.progress + Math.floor(Math.random() * 5);
          return { 
            ...job, 
            progress: nextProgress >= 100 ? 100 : nextProgress,
            status: nextProgress >= 100 ? 'completed' : 'rendering'
          };
        }
        return job;
      }));
    }, 2000);
    return () => clearInterval(timer);
  }, []);

  const startRender = () => {
    const newJob = {
      id: `j-${Date.now()}`,
      storyId: 's1',
      title: 'The Legacy of Patek Philippe',
      status: 'rendering',
      progress: 0,
      profileId: selectedProfile,
    };
    setJobs([newJob, ...jobs]);
  };

  return (
    <div className="space-y-8">
      <header className="flex justify-between items-end">
        <div className="flex items-center gap-4">
          <div className="p-2 bg-vault-gray border border-vault-gold/30 rounded-sm">
            <HardDrive className="w-6 h-6 text-vault-gold" />
          </div>
          <div>
            <h2 className="text-3xl font-serif font-bold text-vault-white">Production Engine</h2>
            <p className="text-vault-white/40 font-sans text-sm mt-1">Media assembly, encoding & export</p>
          </div>
        </div>
        <div className="flex gap-3">
          <select 
            value={selectedProfile} 
            onChange={(e) => setSelectedProfile(e.target.value)}
            className="bg-vault-dark border border-vault-gray text-xs font-mono text-vault-white p-2 rounded-sm focus:outline-none focus:border-vault-gold/50"
          >
            {PROFILES.map(p => <option key={p.id} value={p.id}>{p.name} ({p.resolution})</option>)}
          </select>
          <button 
            onClick={startRender}
            className="px-4 py-2 bg-vault-gold text-vault-black text-xs font-bold hover:bg-vault-goldLight transition-colors rounded-sm flex items-center gap-2"
          >
            <Play className="w-3 h-3 fill-current" /> TRIGGER RENDER
          </button>
        </div>
      </header>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
        <div className="lg:col-span-2 space-y-4">
          <h3 className="text-xs font-mono uppercase tracking-widest text-vault-white/40">Active & Recent Renders</h3>
          <div className="space-y-3">
            {jobs.map(job => (
              <motion.div 
                layout
                key={job.id} 
                className="p-4 bg-vault-dark premium-border rounded-sm flex items-center justify-between group hover:bg-vault-gray transition-all"
              >
                <div className="flex items-center gap-6">
                  <div className="w-10 h-10 bg-vault-black border border-vault-gray rounded-sm flex items-center justify-center">
                    {job.status === 'completed' ? <CheckCircle2 className="w-5 h-5 text-green-500" /> : <FileVideo className="w-5 h-5 text-vault-gold animate-pulse" />}
                  </div>
                  <div>
                    <div className="text-sm font-medium text-vault-white">{job.title}</div>
                    <div className="text-[10px] font-mono text-vault-white/40 uppercase">{PROFILES.find(p => p.id === job.profileId)?.name}</div>
                  </div>
                </div>

                <div className="flex items-center gap-8">
                  <div className="w-48 h-1.5 bg-vault-black rounded-full overflow-hidden">
                    <motion.div 
                      initial={{ width: 0 }}
                      animate={{ width: `${job.progress}%` }}
                      className={cn("h-full transition-all", job.status === 'completed' ? "bg-green-500" : "bg-vault-gold")}
                    />
                  </div>
                  <div className="text-xs font-mono text-vault-white/60 w-10 text-right">
                    {job.progress}%
                  </div>
                  <div className="flex gap-2">
                    {job.status === 'completed' && (
                      <button className="p-2 text-vault-white/40 hover:text-vault-gold transition-colors">
                        <Download className="w-4 h-4" />
                      </button>
                    )}
                    <button className="p-2 text-vault-white/20 hover:text-vault-white transition-colors">
                      <RotateCcw className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              </motion.div>
            ))}
          </div>
        </div>

        <div className="space-y-6">
          <div className="p-6 bg-vault-dark premium-border rounded-sm space-y-4">
            <h3 className="text-xs font-mono uppercase tracking-widest text-vault-white/40">Render Pipeline Status</h3>
            <div className="space-y-3">
              <div className="flex justify-between items-center text-xs">
                <span className="text-vault-white/60">FFmpeg Engine</span>
                <span className="text-green-500 font-mono uppercase text-[10px]">Ready</span>
              </div>
              <div className="flex justify-between items-center text-xs">
                <span className="text-vault-white/60">Audio Mixer</span>
                <span className="text-green-500 font-mono uppercase text-[10px]">Ready</span>
              </div>
              <div className="flex justify-between items-center text-xs">
                <span className="text-vault-white/60">Cloud Storage</span>
                <span className="text-vault-white/40 font-mono uppercase text-[10px]">Idle</span>
              </div>
            </div>
            <div className="pt-4 border-t border-vault-gray">
              <div className="flex items-center gap-2 text-vault-white/40 text-[10px] font-mono">
                <AlertCircle className="w-3 h-3" />
                Local Mac Worker: ACTIVE
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
