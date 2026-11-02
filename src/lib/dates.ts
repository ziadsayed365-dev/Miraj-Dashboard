// Egypt observes daylight saving time: UTC+2 in winter, UTC+3 in summer. These
// helpers read the real Africa/Cairo timezone instead of a fixed offset, so the
// day a timestamp falls on stays correct across the spring/autumn switch.
const EGYPT_TZ = "Africa/Cairo";
const egyptDayFmt = new Intl.DateTimeFormat("en-CA", {
  timeZone: EGYPT_TZ,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

/** The Egypt calendar day (YYYY-MM-DD) a moment falls on. Defaults to now. */
export function egyptDay(value: string | number | Date = Date.now()): string {
  return egyptDayFmt.format(value instanceof Date ? value : new Date(value));
}

/** Egypt's UTC offset on a given calendar day: "+02:00" (winter) or "+03:00" (summer). */
export function egyptOffset(dateStr: string): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: EGYPT_TZ,
    timeZoneName: "longOffset",
  }).formatToParts(new Date(`${dateStr}T12:00:00Z`));
  const name = parts.find((p) => p.type === "timeZoneName")?.value ?? "";
  const match = name.match(/([+-]\d{2}:\d{2})/);
  return match ? match[1] : "+02:00";
}

export function egyptToday(): string {
  return egyptDay();
}

export function daysAgo(n: number): string {
  return addDays(egyptDay(), -n);
}

export function addDays(dateStr: string, days: number): string {
  const d = new Date(dateStr + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function firstOfMonth(dateStr: string): string {
  return dateStr.slice(0, 7) + "-01";
}

export function firstOfNextMonth(dateStr: string): string {
  const d = new Date(firstOfMonth(dateStr) + "T00:00:00Z");
  d.setUTCMonth(d.getUTCMonth() + 1);
  return d.toISOString().slice(0, 10);
}

export function daysInMonth(dateStr: string): number {
  const start = new Date(firstOfMonth(dateStr) + "T00:00:00Z");
  const end = new Date(firstOfNextMonth(dateStr) + "T00:00:00Z");
  return Math.round((end.getTime() - start.getTime()) / 86_400_000);
}
