// Change feed: what changed in a route since a published version (PLAN Decisions 2026-12-09).
//
// Publish records each POI entry's JSON and the version it last changed in (route_entries).
// GET /<routeId>/changes?since=N returns the entries changed after N plus the ids removed,
// small enough for karoo-ext's phone link in the usual case. The Karoo applies them to its
// copy of version N and gets exactly version `to`.

/** Entries to write after a publish, from the last published entries and the new ones. Pure. */
export function diffEntries(
  previous: Map<string, string | null>,
  next: Array<{ id: string; entry: string }>,
): { upsert: Array<{ id: string; entry: string }>; remove: string[] } {
  const upsert: Array<{ id: string; entry: string }> = [];
  const seen = new Set<string>();
  for (const e of next) {
    seen.add(e.id);
    if (previous.get(e.id) !== e.entry) upsert.push(e);
  }
  const remove: string[] = [];
  for (const [id, entry] of previous) if (entry !== null && !seen.has(id)) remove.push(id);
  return { upsert, remove };
}

export interface ChangesHead {
  routeId: string;
  from: number;
  to: number;
  generatedAt: string;
  timezoneStrategy: string;
  hoursWindow?: [number, number];
  updateUrl: string;
  /** POIs in version `to`, so the Karoo can check the merged result. */
  count: number;
}

/** The /changes body. Entries are already JSON, so this is string work. */
export function changesBody(head: ChangesHead, upserts: string[], removes: string[]): string {
  return JSON.stringify(head).slice(0, -1) + `,"upsert":[${upserts.join(",")}],"remove":${JSON.stringify(removes)}}`;
}

/** karoo-ext's MakeHttpRequest caps bodies at 100,000 bytes; above this the Karoo should use the full file. */
export const CHANGES_LIMIT = 90_000;
