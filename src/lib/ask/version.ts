import { createHash } from 'node:crypto';
import { catalogContent } from './catalog.ts';

/** Ties a gateway to the site build that shows its answers. */
export const corpusVersion = createHash('sha256')
  .update(catalogContent)
  .digest('base64url');
