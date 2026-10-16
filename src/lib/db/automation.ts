import { db } from './index';

export async function setEmergencyStop(enabled: boolean) {
  // For the JSON DB, we'll just use a special story record or separate file
  // In a real app, this is a global config flag.
  await db.saveStory({
    id: 'SYSTEM_CONFIG',
    title: 'SYSTEM_CONFIG',
    description: 'Global settings',
    status: enabled ? 'blocked' : 'ready',
    priority: 'High',
    createdAt: new Date(),
    updatedAt: new Date(),
  });
}

export async function isEmergencyStopActive() {
  const stories = await db.getStories();
  const config = stories.find((s: any) => s.id === 'SYSTEM_CONFIG');
  return config?.status === 'blocked';
}
