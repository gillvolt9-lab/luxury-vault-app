import './env';
import { kv } from '../src/server/db';
process.stdout.write(kv.get('marker', { v: 'none' }).v);
