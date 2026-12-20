/**
 * Flow-name listing over `.reticle/flows/`, namespaces included.
 *
 * A directory under that folder is a project (`app-a/signup`) OR a namespace
 * (`onboarding/signup`), and a one-level scan could not tell them apart. The file's own name is the
 * evidence: a project file says `signup`, a namespaced file says `onboarding/signup`.
 */
import { join } from 'node:path';
import type { FileSystemPort } from '@/memory/project/fs/fs-port.js';

const FLOW_SUFFIX = '.json';

/** Flow names at any depth under `dir`. `onboarding/signup.json` is `onboarding/signup`. */
export async function namesDeep(fs: FileSystemPort, dir: string, prefix = ''): Promise<string[]> {
  if (!(await fs.exists(dir))) {
    return [];
  }
  let entries: string[];
  try {
    entries = await fs.readdir(dir);
  } catch {
    return [];
  }
  const names: string[] = [];
  for (const entry of entries) {
    const relative = '' === prefix ? entry : `${prefix}/${entry}`;
    if (entry.endsWith(FLOW_SUFFIX)) {
      names.push(relative.slice(0, -FLOW_SUFFIX.length));
      continue;
    }
    names.push(...(await namesDeep(fs, join(dir, entry), relative)));
  }
  return names;
}

/** Every flow under `flowsDir`, named the way it was saved. */
export async function unscopedNames(fs: FileSystemPort, flowsDir: string): Promise<string[]> {
  const relative = await namesDeep(fs, flowsDir);
  const names = await Promise.all(
    relative.map(async (rel) => {
      if (!rel.includes('/')) {
        return rel;
      }
      let text: string;
      try {
        text = await fs.readFile(join(flowsDir, `${rel}.json`));
      } catch {
        return nameFromListing(rel);
      }
      return flowNameInText(text) ?? nameFromListing(rel);
    }),
  );
  return [...new Set(names)].sort();
}

/** The name a flow file claims, when the text parses and the field is a non-empty string. */
function flowNameInText(text: string): string | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return undefined;
  }
  if ('object' !== typeof parsed || null === parsed || Array.isArray(parsed)) {
    return undefined;
  }
  const name = (parsed as Record<string, unknown>)['name'];
  return 'string' === typeof name && name.length > 0 ? name : undefined;
}

/**
 * Drop the first directory of a path under `.reticle/flows/`.
 *
 * That directory is a project id for `app-a/signup`, and the flow's name is `signup`. For
 * `app-a/onboarding/signup` the rest is already the namespaced name. A file that says its own name
 * wins; this is only the fallback when it does not.
 */
function nameFromListing(relative: string): string {
  const slash = relative.indexOf('/');
  return -1 === slash ? relative : relative.slice(slash + 1);
}
