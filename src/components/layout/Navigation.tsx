'use client';
import React from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { LayoutDashboard, Search, Film, CheckCircle, Calendar, Settings, Activity, Zap } from 'lucide-react';
import { cn } from '@/lib/utils';

const NAV_ITEMS = [
  { name: 'Command Center', href: '/', icon: LayoutDashboard },
  { name: 'Discover', href: '/discover', icon: Search },
  { name: 'Create', href: '/create', icon: Film },
  { name: 'Production', href: '/production', icon: Activity },
  { name: 'QC', href: '/qc', icon: CheckCircle },
  { name: 'Calendar', href: '/calendar', icon: Calendar },
  { name: 'Automation', href: '/automation', icon: Zap },
  { name: 'Settings', href: '/settings', icon: Settings },
];

export default function Navigation() {
  const pathname = usePathname();

  return (
    <nav className="w-64 h-screen bg-vault-black border-r border-vault-gray fixed left-0 top-0 flex flex-col">
      <div className="p-6 mb-4">
        <h1 className="text-xl font-serif font-bold gold-gradient tracking-tighter">
          LUXURY VAULT
        </h1>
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
