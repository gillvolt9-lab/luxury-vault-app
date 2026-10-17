// Prepares native-app resources: compiled Swift text renderer + the Node runtime
// that runs the local service (so the .app does not depend on a system Node).
import { execFileSync } from 'node:child_process';
import { mkdirSync, copyFileSync, chmodSync } from 'node:fs';

mkdirSync('server-dist/bin', { recursive: true });
mkdirSync('server-dist/node', { recursive: true });
execFileSync('swiftc', ['-O', 'scripts/textcards.swift', '-o', 'server-dist/bin/textcards'], { stdio: 'inherit' });
const [major, minor] = process.versions.node.split('.').map(Number);
if (major < 22 || (major === 22 && minor < 5)) throw new Error(`Node ${process.version} lacks node:sqlite; build with Node 22.5+`);
copyFileSync(process.execPath, 'server-dist/node/node');
chmodSync('server-dist/node/node', 0o755);
console.log(`Bundled Node ${process.version} from ${process.execPath}`);
