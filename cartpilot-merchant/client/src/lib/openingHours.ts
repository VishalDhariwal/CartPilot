export const DAY_KEYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;
export type DayKey = (typeof DAY_KEYS)[number];

const DAY_FULL_KEYS: Record<DayKey, string> = {
  mon: "monday",
  tue: "tuesday",
  wed: "wednesday",
  thu: "thursday",
  fri: "friday",
  sat: "saturday",
  sun: "sunday",
};

export const DAY_LABELS: Record<DayKey, string> = {
  mon: "Monday",
  tue: "Tuesday",
  wed: "Wednesday",
  thu: "Thursday",
  fri: "Friday",
  sat: "Saturday",
  sun: "Sunday",
};

export const DAY_SHORT_LABELS: Record<DayKey, string> = {
  mon: "Mon",
  tue: "Tue",
  wed: "Wed",
  thu: "Thu",
  fri: "Fri",
  sat: "Sat",
  sun: "Sun",
};

export interface DayHours {
  closed: boolean;
  open: string;
  close: string;
}

export type WeekOpeningHours = Record<DayKey, DayHours>;

export const DEFAULT_OPEN_TIME = "08:00";
export const DEFAULT_CLOSE_TIME = "22:00";

const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

export function isValidTimeHHMM(val: string): boolean {
  return TIME_RE.test(val.trim());
}

export function createDefaultWeekHours(
  open = DEFAULT_OPEN_TIME,
  close = DEFAULT_CLOSE_TIME
): WeekOpeningHours {
  return DAY_KEYS.reduce((acc, day) => {
    acc[day] = { closed: false, open, close };
    return acc;
  }, {} as WeekOpeningHours);
}

/**
 * Normalizes both canonical (`{"mon": [["07:00", "22:30"]]}`) and legacy
 * (`{"monday": {"open": "07:00", "close": "22:00"}}`) opening_hours payloads.
 */
export function parseOpeningHours(raw: unknown): WeekOpeningHours {
  const result = createDefaultWeekHours();
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return result;
  }
  const obj = raw as Record<string, any>;

  for (const day of DAY_KEYS) {
    const full = DAY_FULL_KEYS[day];
    const entry =
      obj[day] ??
      obj[full] ??
      obj[day.charAt(0).toUpperCase() + day.slice(1)] ??
      obj[full.charAt(0).toUpperCase() + full.slice(1)];

    if (entry === undefined) continue;

    if (Array.isArray(entry)) {
      if (entry.length === 0) {
        result[day] = { closed: true, open: DEFAULT_OPEN_TIME, close: DEFAULT_CLOSE_TIME };
      } else if (Array.isArray(entry[0]) && entry[0].length >= 2) {
        const open = String(entry[0][0] || DEFAULT_OPEN_TIME).slice(0, 5);
        const close = String(entry[0][1] || DEFAULT_CLOSE_TIME).slice(0, 5);
        result[day] = {
          closed: false,
          open: isValidTimeHHMM(open) ? open : DEFAULT_OPEN_TIME,
          close: isValidTimeHHMM(close) ? close : DEFAULT_CLOSE_TIME,
        };
      }
    } else if (entry && typeof entry === "object") {
      if (entry.closed === true || entry.is_open === false) {
        result[day] = { closed: true, open: DEFAULT_OPEN_TIME, close: DEFAULT_CLOSE_TIME };
      } else {
        const open = String(entry.open || entry.start || DEFAULT_OPEN_TIME).slice(0, 5);
        const close = String(entry.close || entry.end || DEFAULT_CLOSE_TIME).slice(0, 5);
        result[day] = {
          closed: false,
          open: isValidTimeHHMM(open) ? open : DEFAULT_OPEN_TIME,
          close: isValidTimeHHMM(close) ? close : DEFAULT_CLOSE_TIME,
        };
      }
    }
  }

  return result;
}

export function validateWeekHours(schedule: WeekOpeningHours): string | null {
  for (const day of DAY_KEYS) {
    const d = schedule[day];
    if (d.closed) continue;
    if (!isValidTimeHHMM(d.open) || !isValidTimeHHMM(d.close)) {
      return `${DAY_LABELS[day]} must use 24-hour HH:MM timings (e.g. 08:00 to 22:00)`;
    }
    if (d.open === d.close) {
      return `${DAY_LABELS[day]} opening and closing time cannot be the same`;
    }
  }
  return null;
}

export function serializeOpeningHours(schedule: WeekOpeningHours): Record<string, string[][]> {
  const out: Record<string, string[][]> = {};
  for (const day of DAY_KEYS) {
    const d = schedule[day];
    out[day] = d.closed ? [] : [[d.open.trim(), d.close.trim()]];
  }
  return out;
}
