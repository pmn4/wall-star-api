/** Binary admin branding files live beside this module under ./static (copied to dist on build). */

import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const staticDir = join(dirname(fileURLToPath(import.meta.url)), "static");

export async function readAdminStatic(filename: string): Promise<Buffer> {
  return readFile(join(staticDir, filename));
}