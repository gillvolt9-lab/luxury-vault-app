// Imported first by every test: isolated data dir, no Keychain, no notifications.
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
process.env.LV_DATA_DIR ||= mkdtempSync(path.join(os.tmpdir(), 'lv-test-'));
process.env.LV_NO_KEYCHAIN = '1';
process.env.LV_NO_LOOPS = '1'; // also disables the caffeinate sleep guard
process.env.NODE_NO_WARNINGS = '1';
export const DATA = process.env.LV_DATA_DIR!;
