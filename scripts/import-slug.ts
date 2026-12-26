/**
 * Blogger reuses the bare filename across years (e.g. /2023/12/x.html and
 * /2026/12/x.html), so a new post's slug can match an older post's slug.
 * Add the publish year, then a counter, until the slug is free.
 */
export function uniqueSlug(slug: string, publishedDate: string, taken: Set<string>): string {
  if (!taken.has(slug)) return slug;
  const withYear = `${slug}-${publishedDate.slice(0, 4)}`;
  let candidate = withYear;
  for (let n = 2; taken.has(candidate); n++) candidate = `${withYear}-${n}`;
  return candidate;
}
