// tools/schedule.ts — SPEC §8.1: `next_run_at` for a Schedule in the owner's zone (`settings.timezone`); `manual` → null.
// Shared by `goal_create` (tools/maeve.ts) and the scheduler (background/).
import type { Schedule } from '../protocol.ts';

const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const formatters = new Map<string, Intl.DateTimeFormat>();
const formatter = (tz: string): Intl.DateTimeFormat => {
  let f = formatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric', weekday: 'short' });
    formatters.set(tz, f);
  }
  return f;
};
/** `tz` when it is a valid IANA name, else the process zone. */
export function safeTz(tz: string | null | undefined): string {
  try {
    if (tz) {
      formatter(tz);
      return tz;
    }
  } catch { /* invalid zone */ }
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}
export interface LocalParts { y: number; m: number; d: number; hh: number; mm: number; ss: number; dow: number }
export function localParts(tz: string, t: number): LocalParts {
  const o: Record<string, string> = {};
  for (const p of formatter(tz).formatToParts(new Date(t))) o[p.type] = p.value;
  return { y: +o.year!, m: +o.month!, d: +o.day!, hh: +o.hour! % 24, mm: +o.minute!, ss: +o.second!, dow: DOW.indexOf(o.weekday!) };
}
/** The instant of wall time `y-m-d hh:mm` in `tz` (a DST gap resolves forward). */
export function localToInstant(tz: string, y: number, m: number, d: number, hh: number, mm: number): number {
  const target = Date.UTC(y, m - 1, d, hh, mm);
  let t = target;
  for (let i = 0; i < 2; i++) {
    const p = localParts(tz, t);
    t += target - Date.UTC(p.y, p.m - 1, p.d, p.hh, p.mm, p.ss);
  }
  return t;
}
/** Local midnight of the day containing `t` (SPEC §7 daily cap window). */
export function localMidnight(tz: string, t = Date.now()): number {
  const p = localParts(tz, t);
  return localToInstant(tz, p.y, p.m, p.d, 0, 0);
}

export interface Cron { min: Set<number>; hour: Set<number>; dom: Set<number>; mon: Set<number>; dow: Set<number>; domAny: boolean; dowAny: boolean }
function field(spec: string, lo: number, hi: number): Set<number> | null {
  const out = new Set<number>();
  for (const part of spec.split(',')) {
    const m = /^(\*|\d+(?:-\d+)?)(?:\/(\d+))?$/.exec(part);
    if (!m) return null;
    const step = m[2] ? Number(m[2]) : 1;
    let a = lo;
    let b = hi;
    if (m[1] !== '*') {
      const [x, y] = m[1]!.split('-').map(Number) as [number, number | undefined];
      a = x;
      b = y ?? (m[2] ? hi : x);
    }
    if (step < 1 || a < lo || b > hi || a > b) return null;
    for (let v = a; v <= b; v += step) out.add(v);
  }
  return out;
}
/** Five-field cron (`min hour dom mon dow`; `*`, lists, ranges, steps; `7` = Sunday). Null when invalid. */
export function parseCron(expr: string): Cron | null {
  const f = expr.trim().split(/\s+/);
  if (f.length !== 5) return null;
  const min = field(f[0]!, 0, 59);
  const hour = field(f[1]!, 0, 23);
  const dom = field(f[2]!, 1, 31);
  const mon = field(f[3]!, 1, 12);
  const dow = field(f[4]!.replace(/(^|[,-])7(?=$|[,-])/g, '$10'), 0, 6);
  if (!min || !hour || !dom || !mon || !dow) return null;
  return { min, hour, dom, mon, dow, domAny: f[2] === '*', dowAny: f[4] === '*' };
}

const DAY = 86_400_000;
/** First run strictly after `from` (ms); `manual` and an unparsable cron → null. */
export function nextRunAt(schedule: Schedule, from: number = Date.now(), tz?: string | null): string | null {
  const zone = safeTz(tz);
  switch (schedule.type) {
    case 'manual':
      return null;
    case 'interval':
      return new Date(from + schedule.minutes * 60_000).toISOString();
    case 'daily':
    case 'weekly': {
      const [hh, mm] = schedule.at.split(':').map(Number) as [number, number];
      for (let d = 0; d <= 8; d++) {
        const p = localParts(zone, from + d * DAY);
        if (schedule.type === 'weekly' && !schedule.days.includes(p.dow)) continue;
        const t = localToInstant(zone, p.y, p.m, p.d, hh, mm);
        if (t > from) return new Date(t).toISOString();
      }
      return null;
    }
    case 'cron': {
      const c = parseCron(schedule.expr);
      if (!c) return null;
      const hours = [...c.hour].sort((a, b) => a - b);
      const mins = [...c.min].sort((a, b) => a - b);
      for (let d = 0; d <= 366; d++) {
        const p = localParts(zone, from + d * DAY);
        if (!c.mon.has(p.m)) continue;
        const domOk = c.dom.has(p.d);
        const dowOk = c.dow.has(p.dow);
        if (!(c.domAny || c.dowAny ? domOk && dowOk : domOk || dowOk)) continue;
        for (const hh of hours) for (const mm of mins) {
          const t = localToInstant(zone, p.y, p.m, p.d, hh, mm);
          if (t > from) return new Date(t).toISOString();
        }
      }
      return null;
    }
  }
}
