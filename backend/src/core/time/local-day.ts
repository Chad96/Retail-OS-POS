/**
 * Calendar days in a business's own time zone.
 *
 * "Sales on 5 December" means 5 December where the shop is, not in UTC, so a
 * sale rung up at 00:30 in Johannesburg belongs to the new day. The database
 * stores instants; this turns a local calendar day into the instants that
 * bound it.
 */

/** How far the zone is ahead of UTC at this instant, in milliseconds. */
function offsetMs(instant: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(new Date(instant));
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  const asUtc = Date.UTC(
    get('year'),
    get('month') - 1,
    get('day'),
    get('hour'),
    get('minute'),
    get('second'),
  );
  return asUtc - Math.floor(instant / 1000) * 1000;
}

/** The instant the given local day (`YYYY-MM-DD`) starts in the zone, as an ISO string. */
export function localDayStart(day: string, timeZone: string): string {
  const [year, month, date] = day.split('-').map(Number) as [number, number, number];
  const wallClock = Date.UTC(year, month - 1, date);
  // The offset can differ either side of a daylight-saving change, so settle on it twice.
  let instant = wallClock - offsetMs(wallClock, timeZone);
  instant = wallClock - offsetMs(instant, timeZone);
  return new Date(instant).toISOString();
}

/** The instant the day AFTER the given local day starts: an exclusive upper bound. */
export function localDayEnd(day: string, timeZone: string): string {
  const next = new Date(Date.parse(`${day}T00:00:00Z`) + 24 * 60 * 60 * 1000);
  return localDayStart(next.toISOString().slice(0, 10), timeZone);
}
