// Sandbox entrypoint: hand the bind receipt to the scorer, nothing else.
// Reads PREDICTED.json beside this file (mounted at /bot) and writes it
// byte-for-byte into the output directory the harness names.
import { chmodSync, copyFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const outDir = process.env.MAKEFUN_OUTPUT_DIR || '/output';
mkdirSync(outDir, { recursive: true });
const dest = join(outDir, 'PREDICTED.json');
copyFileSync(join(here, 'PREDICTED.json'), dest);
try {
  chmodSync(dest, 0o644);
} catch {
  // best effort only; the copy above is what counts
}
console.log('PREDICTED.json copied to output');
