import { z } from 'zod';

/**
 * A Spotlight line the platform pushes on the impact snapshot: a team line ("Your team ran 120
 * checks this week") or a sponsored line. The OSS decides only WHEN a line may show (see the
 * browser's `spotlight.ts`); WHAT a pushed line says is the platform's. A sponsored line is always
 * drawn with a "Sponsored" label, so it is never mistaken for Reticle's own words.
 */
export const SpotlightPushKind = {
  TEAM: 'team',
  SPONSORED: 'sponsored',
} as const;
export type SpotlightPushKind = (typeof SpotlightPushKind)[keyof typeof SpotlightPushKind];

function isHttps(raw: string): boolean {
  try {
    return 'https:' === new URL(raw).protocol;
  } catch {
    return false;
  }
}

export const SpotlightLineSchema = z.object({
  kind: z.enum([SpotlightPushKind.TEAM, SpotlightPushKind.SPONSORED]),
  /** Stable per message: a line the person closed with × is not shown again. */
  id: z.string().regex(/^[a-z0-9-]{1,48}$/),
  text: z.string().min(1).max(90),
  sub: z.string().min(1).max(90).optional(),
  /** Opened in a new tab when the line is clicked. https only. */
  url: z.string().refine(isHttps).optional(),
});
export type SpotlightLine = z.infer<typeof SpotlightLineSchema>;

/** The valid lines of a pushed list. A bad line is dropped on its own. */
export function readSpotlightLines(raw: unknown): SpotlightLine[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  return raw.flatMap((item) => {
    const parsed = SpotlightLineSchema.safeParse(item);
    return parsed.success ? [parsed.data] : [];
  });
}
