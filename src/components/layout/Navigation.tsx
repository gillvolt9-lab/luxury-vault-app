'use client';
import React from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import {
  LayoutDashboard, Search, FileText, Microscope, PenTool,
  Video, Database, Clapperboard, Mic2, Cpu,
  CheckCircle, Image as ImageIcon, Calendar,
  Archive, BarChart3, Server
} from 'lucide-react';
import { cn } from '@/lib/utils';

const NAV_ITEMS = [
  { name: 'Dashboard', href: '/', icon: LayoutDashboard },
  { name: 'Automated Runner', href: '/automation', icon: Cpu },
  { name: 'Discover', href: '/discover', icon: Search },
  { name: 'Research', href: '/research', icon: Microscope },
  { name: 'Script Studio', href: '/create', icon: PenTool },
  { name: 'Footage Intelligence', href: '/production/footage', icon: Video },
  { name: 'Asset Library', href: '/assets', icon: Database },
  { name: 'Video Editor', href: '/editor', icon: Clapperboard },
  { name: 'Voice & Captions', href: '/voice', icon: Mic2 },
  { name: 'Render Queue', href: '/production', icon: Cpu },
  { name: 'Quality Control', href: '/qc', icon: CheckCircle },
  { name: 'Thumbnails & Metadata', href: '/publishing', icon: ImageIcon },
  { name: 'Publishing Calendar', href: '/calendar', icon: Calendar },
  { name: 'Published Videos', href: '/published', icon: Archive },
  { name: 'Analytics & Growth', href: '/analytics', icon: BarChart3 },
  { name: 'Cloud & Workers', href: '/workers', icon: Server },
];

export default function Navigation() {
  const pathname = usePathname();

  return (
    <nav className="w-64 h-screen bg-vault-black border-r border-vault-gold/20 fixed left-0 top-0 flex flex-col z-50 shadow-2xl">
      <div className="p-8 mb-6">
        <div className="flex flex-col items-center gap-2">
          <h1 className="text-2xl font-serif font-bold gold-gradient tracking-tighter text-center">
            LUXURY VAULT
          </h1>
          <div className="flex items-center gap-1">
            <div className="w-1 h-1 rounded-full bg-vault-gold" />
            <div className="w-1 h-1 rounded-full bg-vault-silver" />
            <div className="w-1 h-1 rounded-full bg-vault-gold" />
          </div>
        </div>
        <div className="mt-4 h-px w-full bg-gradient-to-r from-transparent via-vault-gold/30 to-transparent" />
      </div>
      
      <div className="flex-1 px-3 space-y-1">
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const isActive = pathname === item.href;
          return (
            <Link
              key={item.href}
              href={item.href}
              className={cn(
                "flex items-center gap-3 px-3 py-2 rounded-md text-sm font-medium transition-all group",
                isActive 
                  ? "bg-vault-gray text-vault-gold" 
                  : "text-vault-white/60 hover:bg-vault-gray hover:text-vault-white"
              )}
            >
              <Icon className={cn("w-4 h-4", isActive ? "text-vault-gold" : "text-vault-white/40 group-hover:text-vault-white")} />
              {item.name}
            </Link>
          );
        })}
      </div>

      <div className="p-4 border-t border-vault-gray">
        <div className="flex items-center gap-3 px-3 py-2">
          <div className="w-2 h-2 rounded-full bg-green-500 animate-pulse" />
          <span className="text-xs text-vault-white/40 font-mono">SYSTEM ONLINE</span>
        </div>
      </div>
    </nav>
  );
}
