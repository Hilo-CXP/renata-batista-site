const WEEKDAYS = [
  'domingo',
  'segunda-feira',
  'terça-feira',
  'quarta-feira',
  'quinta-feira',
  'sexta-feira',
  'sábado',
];

export const MAX_RECURRENCE_SESSIONS = 52;

const STEPS = {
  weekly: 7,
  biweekly: 14,
};

function fail(code) {
  const err = new Error(code);
  err.code = code;
  return err;
}

export function isIsoDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year
    && date.getUTCMonth() === month - 1
    && date.getUTCDate() === day;
}

export function addDays(isoDate, days) {
  const [year, month, day] = isoDate.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

export function weekdayName(isoDate) {
  const [year, month, day] = isoDate.split('-').map(Number);
  return WEEKDAYS[new Date(Date.UTC(year, month - 1, day)).getUTCDay()];
}

export function formatDateBR(isoDate) {
  const [year, month, day] = isoDate.split('-');
  return `${day}/${month}/${year}`;
}

export function expandRecurrenceDates(startDate, frequency, until) {
  const step = STEPS[frequency];
  if (!step) throw fail('INVALID_RECURRENCE');
  if (!isIsoDate(startDate) || !isIsoDate(until)) throw fail('INVALID_DATE');
  if (until < startDate) throw fail('UNTIL_BEFORE_START');

  const dates = [];
  let cursor = startDate;
  while (cursor <= until) {
    if (dates.length >= MAX_RECURRENCE_SESSIONS) throw fail('TOO_MANY');
    dates.push(cursor);
    cursor = addDays(cursor, step);
  }
  return dates;
}

export function splitRecurrenceDates(dates, takenDates) {
  const taken = new Set(takenDates);
  if (taken.has(dates[0])) throw fail('SLOT_TAKEN');

  const create = [];
  const skipped = [];
  for (const date of dates) {
    if (taken.has(date)) skipped.push({ date, reason: 'occupied' });
    else create.push(date);
  }
  return { create, skipped };
}

export function recurrenceLabel(frequency, startDate) {
  const day = weekdayName(startDate);
  if (frequency === 'weekly') return `Semanal: cada ${day}`;
  if (frequency === 'biweekly') return `Quinzenal: a cada duas semanas, cada ${day}`;
  return '';
}

export function recurrenceNotice({ frequency, startDate, untilDate }) {
  if (frequency !== 'weekly' && frequency !== 'biweekly') return null;
  if (!untilDate || untilDate === startDate) return null;
  const day = weekdayName(startDate);
  const until = formatDateBR(untilDate);
  if (frequency === 'weekly') {
    return `Esta sessão se repete cada ${day}, no mesmo horário, até ${until}.`;
  }
  return `Esta sessão se repete a cada duas semanas, cada ${day}, no mesmo horário, até ${until}.`;
}
