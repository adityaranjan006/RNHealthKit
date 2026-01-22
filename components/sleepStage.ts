// sleep-stages.ts
import dayjs from 'dayjs';
import {
  queryCategorySamples, // v9 exports the category query
} from '@kingstinct/react-native-healthkit';

type SleepValue =
  | 'inBed'
  | 'asleep'
  | 'awake'
  | 'asleepUnspecified'
  | 'asleepCore'
  | 'asleepDeep'
  | 'asleepREM';

export type SleepInterval = {
  startDate: Date;
  endDate: Date;
  value: SleepValue;
  sourceName?: string;
  wasUserEntered?: boolean;
  uuid?: string;
};

export type MinuteStage = { time: Date; value: SleepValue | null };

// ---- Windows ----
export function calendarDayWindow(day: Date) {
  return {
    startDate: dayjs(day).startOf('day').toDate(),
    endDate: dayjs(day).endOf('day').toDate(),
  };
}

// “Night window”: 18:00 → next-day 12:00 (helps keep one sleep episode together)
export function nightWindow(day: Date, startHour = 18, endHourNextDay = 12) {
  const start = dayjs(day).hour(startHour).minute(0).second(0).millisecond(0);
  const end = start.add(1, 'day').hour(endHourNextDay);
  return { startDate: start.toDate(), endDate: end.toDate() };
}

// ---- Mapping HK numeric values → labels ----
// Apple values: inBed=0, asleep=1, awake=2, asleepUnspecified=3, core=4, deep=5, rem=6
export function toSleepValue(n: number): SleepValue {
  switch (n) {
    case 0: return 'inBed';
    case 1: return 'asleep';
    case 2: return 'awake';
    case 3: return 'asleepUnspecified';
    case 4: return 'asleepCore';
    case 5: return 'asleepDeep';
    case 6: return 'asleepREM';
    default: return 'asleepUnspecified';
  }
}

// ---- Source filter (Apple Watch only) ----
function onlyAppleWatch<T extends { sourceName?: string }>(arr: T[]) {
  return arr.filter(s =>
    (s.sourceName ?? '').toLowerCase().includes('apple watch')
  );
}

// ---- Core fetcher: raw stage intervals for any window ----
export async function getSleepStagesForWindow(params: {
  startDate: Date;
  endDate: Date;
  appleWatchOnly?: boolean;
  excludeUserEntered?: boolean;
}): Promise<SleepInterval[]> {
  const res = await queryCategorySamples(
    'HKCategoryTypeIdentifierSleepAnalysis',
  );

  let items: SleepInterval[] = res.map((s: any) => ({
    uuid: s.uuid,
    startDate: new Date(s.startDate),
    endDate: new Date(s.endDate),
    value: toSleepValue(Number(s.value)),
    sourceName: s.sourceName ?? s.sourceRevision?.source?.name,
    wasUserEntered: s.metadata?.HKWasUserEntered === true,
  }));

  if (params.appleWatchOnly) items = onlyAppleWatch(items);
  if (params.excludeUserEntered) items = items.filter(i => !i.wasUserEntered);

  // Health can return overlapping intervals from multiple sources. Keep sorted.
  items.sort((a, b) => +a.startDate - +b.startDate);
  return items;
}

// Convenience wrappers
export async function getSleepStagesForCalendarDay(
  day: Date,
  opts?: { appleWatchOnly?: boolean; excludeUserEntered?: boolean }
) {
  const { startDate, endDate } = calendarDayWindow(day);
  return getSleepStagesForWindow({ startDate, endDate, ...opts });
}

export async function getSleepStagesForNight(
  day: Date, // the "evening" date
  opts?: { appleWatchOnly?: boolean; excludeUserEntered?: boolean; startHour?: number; endHourNextDay?: number }
) {
  const { startHour = 18, endHourNextDay = 12 } = opts ?? {};
  const { startDate, endDate } = nightWindow(day, startHour, endHourNextDay);
  return getSleepStagesForWindow({ startDate, endDate, ...opts });
}

// ---- Optional: convert intervals → per-minute timeline ----
// When overlapping intervals exist, pick the "highest priority" stage.
// Priority: REM > Deep > Core > Asleep > Awake > InBed > AsleepUnspecified (tweak as you like)
const PRIORITY: Record<SleepValue, number> = {
  asleepREM: 6,
  asleepDeep: 5,
  asleepCore: 4,
  asleep: 3,
  awake: 2,
  inBed: 1,
  asleepUnspecified: 0,
};

export function toPerMinuteStages(
  intervals: SleepInterval[],
  windowStart: Date,
  windowEnd: Date
): MinuteStage[] {
  const start = dayjs(windowStart);
  const minutes = Math.max(0, dayjs(windowEnd).diff(start, 'minute'));
  const out: MinuteStage[] = Array.from({ length: minutes }, (_, i) => ({
    time: start.add(i, 'minute').toDate(),
    value: null,
  }));

  for (const iv of intervals) {
    // clamp to window
    const s = Math.max(0, dayjs(iv.startDate).diff(start, 'minute'));
    const e = Math.min(minutes, dayjs(iv.endDate).diff(start, 'minute'));
    for (let i = s; i < e; i += 1) {
      const bucket = out[i];
      if (!bucket) continue;
      const current = bucket.value;
      if (current === null) {
        bucket.value = iv.value;
      } else if (PRIORITY[iv.value] > PRIORITY[current]) {
        bucket.value = iv.value;
      }
    }
  }
  return out;
}
