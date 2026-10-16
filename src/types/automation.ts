export interface AutomationSettings {
  autonomousMode: boolean;
  dailyQuota: number;
  productionStartTime: string; // HH:mm
  publicationSlots: string[]; // ['09:00', '12:00', ...]
  timezone: string;
  qualityThreshold: number; // 0-100
  approvalRules: 'strict' | 'balanced' | 'permissive';
  spendingLimit: number;
}

export interface WorkerStatus {
  id: string;
  name: string;
  type: 'local' | 'cloud';
  status: 'online' | 'offline' | 'busy';
  capabilities: string[];
  lastSeen: Date;
}
