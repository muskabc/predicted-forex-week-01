// Entrypoint used inside the scoring sandbox.
//
// Its whole job is delivery of the bind receipt: take PREDICTED.json from
// the directory containing this file and place an identical copy in the
// output folder named by the harness. No network, no transformation.
import { chmodSync, copyFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const sourceDir = dirname(fileURLToPath(import.meta.url));
const destinationDir = process.env.MAKEFUN_OUTPUT_DIR || '/output';

mkdirSync(destinationDir, { recursive: true });

const receiptPath = join(destinationDir, 'PREDICTED.json');
copyFileSync(join(sourceDir, 'PREDICTED.json'), receiptPath);

// Permissions are a courtesy for whoever reads the output next; a failure
// here does not undo the copy, so it is deliberately swallowed.
try {
  chmodSync(receiptPath, 0o644);
} catch {
  /* ignore */
}

console.log('PREDICTED.json copied to output');
