/**
 * Marks a file as one that came from the web, as a browser's downloads are. macOS checks what is
 * marked before it opens, and Office opens it protected, with its macros off: a file written by
 * this helper would otherwise pass for one the person made.
 */
import { execFile } from 'node:child_process';
import fs from 'node:fs';

/** Whether the file has its mark now; Linux has none to give. */
export async function markFromWeb(file: string): Promise<boolean> {
  try {
    if (process.platform === 'darwin') {
      const mark = `0081;${Math.floor(Date.now() / 1000).toString(16)};Flecha;`;
      await new Promise<void>((resolve, reject) => execFile('/usr/bin/xattr', ['-w', 'com.apple.quarantine', mark, file], (err) => (err ? reject(err) : resolve())));
    } else if (process.platform === 'win32') {
      // Zone 3 is the internet.
      await fs.promises.writeFile(`${file}:Zone.Identifier`, '[ZoneTransfer]\r\nZoneId=3\r\n');
    }
    return true;
  } catch {
    return false;
  }
}
