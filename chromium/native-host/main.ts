/**
 * What flecha-host.cjs runs: the native messaging host (host.ts), or a backup's writer when the
 * host starts this same file again for one (spacesBackup.ts).
 */
import { WRITER, runWriter } from './spacesBackup';

if (process.argv[2] === WRITER) void runWriter();
else void import('./host');
