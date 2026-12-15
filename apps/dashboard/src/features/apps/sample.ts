import manifestRaw from '../../../../../examples/apps/checklist/axv-app.json?raw';
import indexRaw from '../../../../../examples/apps/checklist/index.html?raw';
import appRaw from '../../../../../examples/apps/checklist/app.js?raw';
import stylesRaw from '../../../../../examples/apps/checklist/styles.css?raw';
import iconRaw from '../../../../../examples/apps/checklist/icon.svg?raw';
import { buildZipArchive } from './zip-builder';

let cachedChecklistZip: Uint8Array | undefined;

export function getChecklistBundleZip(): Uint8Array {
  if (!cachedChecklistZip) {
    cachedChecklistZip = buildZipArchive({
      'axv-app.json': manifestRaw,
      'index.html': indexRaw,
      'app.js': appRaw,
      'styles.css': stylesRaw,
      'icon.svg': iconRaw,
    });
  }
  return cachedChecklistZip;
}
