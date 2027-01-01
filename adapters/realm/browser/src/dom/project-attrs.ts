import type { ElementDescriptor } from '@reticlehq/core';
import { REDACTED_VALUE } from '@reticlehq/core/page';
import { isSensitiveKey } from '@/security/serialization.js';

/** Longest attribute value returned; one enormous href must not blow the response budget. */
export const ATTR_VALUE_MAX = 512;
/** Most attributes projected per element - a guard against a caller asking for everything. */
const ATTR_KEYS_MAX = 12;

/**
 * Read the requested attributes off an element.
 *
 * Absent attributes are OMITTED rather than returned empty, so "not present" and "present but blank"
 * stay distinguishable. Credential-bearing names are redacted with the same rule the network and
 * storage paths use - a projection API must not become an exfiltration path. A value that is cut
 * reports its full length in `attrsTruncated`.
 */
export function projectAttrs(
  el: Element,
  keys: readonly string[],
): Pick<ElementDescriptor, 'attrs' | 'attrsTruncated'> {
  const attrs: Record<string, string> = {};
  const attrsTruncated: Record<string, number> = {};
  for (const key of keys.slice(0, ATTR_KEYS_MAX)) {
    const raw = el.getAttribute(key);
    if (null === raw) {
      continue;
    }
    if (isSensitiveKey(key)) {
      attrs[key] = REDACTED_VALUE;
      continue;
    }
    attrs[key] = raw.slice(0, ATTR_VALUE_MAX);
    if (raw.length > ATTR_VALUE_MAX) {
      attrsTruncated[key] = raw.length;
    }
  }
  return {
    ...(Object.keys(attrs).length > 0 ? { attrs } : {}),
    ...(Object.keys(attrsTruncated).length > 0 ? { attrsTruncated } : {}),
  };
}
