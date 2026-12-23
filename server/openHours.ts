const KOLKATA_TIME_ZONE = 'Asia/Kolkata';

const kolkataFormatter = new Intl.DateTimeFormat('en-GB', {
  timeZone: KOLKATA_TIME_ZONE,
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

const OPEN_HOURS_PATTERN = /^(\d{2}):(\d{2})-(\d{2}):(\d{2})$/;

function parseMinutesOfDay(hoursText: string, minutesText: string): number | null {
  const hours = Number(hoursText);
  const minutes = Number(minutesText);
  if (
    !Number.isInteger(hours) ||
    !Number.isInteger(minutes) ||
    hours < 0 ||
    hours > 23 ||
    minutes < 0 ||
    minutes > 59
  ) {
    return null;
  }
  return hours * 60 + minutes;
}

export function parseOpenHoursWindow(openHours: string): { startMinutes: number; endMinutes: number } | null {
  const match = OPEN_HOURS_PATTERN.exec(openHours.trim());
  if (!match) {
    return null;
  }
  const startMinutes = parseMinutesOfDay(match[1], match[2]);
  const endMinutes = parseMinutesOfDay(match[3], match[4]);
  if (startMinutes === null || endMinutes === null) {
    return null;
  }
  return { startMinutes, endMinutes };
}

export function getMinutesOfDayInKolkata(now: Date): number {
  const parts = kolkataFormatter.formatToParts(now);
  const hourPart = parts.find((part) => part.type === 'hour')?.value;
  const minutePart = parts.find((part) => part.type === 'minute')?.value;
  if (!hourPart || !minutePart) {
    throw new Error('Failed to extract Asia/Kolkata time');
  }
  const hours = Number(hourPart) % 24;
  const minutes = Number(minutePart);
  return hours * 60 + minutes;
}

export function isOpenNowInKolkata(openHours: string, now: Date = new Date()): boolean {
  const window = parseOpenHoursWindow(openHours);
  if (!window) {
    return false;
  }

  const currentMinutes = getMinutesOfDayInKolkata(now);
  const { startMinutes, endMinutes } = window;

  if (startMinutes === endMinutes) {
    return true;
  }
  if (startMinutes < endMinutes) {
    return currentMinutes >= startMinutes && currentMinutes < endMinutes;
  }
  return currentMinutes >= startMinutes || currentMinutes < endMinutes;
}

export function isEnforceOpenHoursEnabled(): boolean {
  return process.env.ENFORCE_OPEN_HOURS === 'true';
}

export function canTakeOrders(
  isOpen: boolean,
  openHours: string,
  options?: { enforceOpenHours?: boolean; now?: Date },
): boolean {
  if (!isOpen) {
    return false;
  }
  const enforce = options?.enforceOpenHours ?? isEnforceOpenHoursEnabled();
  if (!enforce) {
    return true;
  }
  return isOpenNowInKolkata(openHours, options?.now);
}
