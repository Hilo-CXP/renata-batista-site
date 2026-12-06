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

function shiftMonth(isoDate, months) {
  const [year, month, day] = isoDate.split('-').map(Number);
  const index = month - 1 + months;
  const targetYear = year + Math.floor(index / 12);
  const targetMonth = ((index % 12) + 12) % 12;
  const lastDay = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate();
  const mm = String(targetMonth + 1).padStart(2, '0');
  return {
    monthStart: `${targetYear}-${mm}-01`,
    date: day > lastDay ? null : `${targetYear}-${mm}-${String(day).padStart(2, '0')}`,
  };
}

export function weekdayName(isoDate) {
  const [year, month, day] = isoDate.split('-').map(Number);
  return WEEKDAYS[new Date(Date.UTC(year, month - 1, day)).getUTCDay()];
}

export function formatDateBR(isoDate) {
  const [year, month, day] = isoDate.split('-');
  return `${day}/${month}/${year}`;
}

function assertScheduleYear(isoDate) {
  const year = Number(isoDate.slice(0, 4));
  if (year < 2000 || year > 2100) throw fail('INVALID_DATE');
}

export function expandRecurrenceDates(startDate, frequency, until) {
  if (!isIsoDate(startDate) || !isIsoDate(until)) throw fail('INVALID_DATE');
  assertScheduleYear(startDate);
  assertScheduleYear(until);
  if (until < startDate) throw fail('UNTIL_BEFORE_START');

  if (frequency === 'monthly') {
    const dates = [];
    let offset = 0;
    let shifted = shiftMonth(startDate, offset);
    while (shifted.monthStart <= until) {
      if (shifted.date && shifted.date <= until) {
        if (dates.length >= MAX_RECURRENCE_SESSIONS) throw fail('TOO_MANY');
        dates.push(shifted.date);
      }
      offset += 1;
      shifted = shiftMonth(startDate, offset);
    }
    return dates;
  }

  const step = STEPS[frequency];
  if (!step) throw fail('INVALID_RECURRENCE');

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
  if (frequency === 'monthly') return `Mensal: todo dia ${Number(startDate.slice(8, 10))}`;
  return '';
}

export function recurrenceNotice({ frequency, startDate, untilDate }) {
  if (frequency !== 'weekly' && frequency !== 'biweekly' && frequency !== 'monthly') return null;
  if (!untilDate || untilDate === startDate) return null;
  const day = weekdayName(startDate);
  const until = formatDateBR(untilDate);
  if (frequency === 'weekly') {
    return `Esta sessão se repete cada ${day}, no mesmo horário, até ${until}.`;
  }
  if (frequency === 'monthly') {
    return `Esta sessão se repete todo dia ${Number(startDate.slice(8, 10))} de cada mês, no mesmo horário, até ${until}.`;
  }
  return `Esta sessão se repete a cada duas semanas, cada ${day}, no mesmo horário, até ${until}.`;
}
