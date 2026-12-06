import { randomUUID } from 'node:crypto';
import { expandRecurrenceDates, splitRecurrenceDates } from './recurrence.js';
import { timeToMinutes } from './slotEngine.js';

function fail(code) {
  const err = new Error(code);
  err.code = code;
  return err;
}

function countKeptAppointments(database, dates, startTime, endTime) {
  if (!dates.length) return 0;
  const startMin = timeToMinutes(startTime);
  const endMin = timeToMinutes(endTime);
  const placeholders = dates.map(() => '?').join(',');
  const rows = database.prepare(`
    SELECT start_time, end_time FROM appointments
    WHERE date IN (${placeholders}) AND status IN ('pending', 'confirmed')
  `).all(...dates);
  return rows.filter((appt) => {
    const apptStart = timeToMinutes(appt.start_time);
    const apptEnd = timeToMinutes(appt.end_time);
    return apptStart < endMin && startMin < apptEnd;
  }).length;
}

export function insertBlockedSeries(database, {
  date,
  start_time,
  end_time,
  reason = null,
  recurrence = null,
  until = null,
}) {
  const dates = recurrence
    ? expandRecurrenceDates(date, recurrence, until)
    : [date];

  const taken = database.prepare(`
    SELECT date FROM blocked_slots
    WHERE start_time = ?
      AND date >= ?
      AND date <= ?
  `).all(start_time, dates[0], dates[dates.length - 1]).map((row) => row.date);

  const plan = splitRecurrenceDates(dates, taken);
  const seriesId = plan.create.length > 1 ? randomUUID() : null;
  const recurrenceValue = seriesId ? recurrence : null;
  const insert = database.prepare(`
    INSERT INTO blocked_slots (date, start_time, end_time, reason, series_id, recurrence)
    VALUES (?, ?, ?, ?, ?, ?)
  `);

  const created = [];
  for (const day of plan.create) {
    insert.run(day, start_time, end_time, reason, seriesId, recurrenceValue);
    const id = database.prepare('SELECT last_insert_rowid() AS id').get().id;
    created.push(database.prepare('SELECT * FROM blocked_slots WHERE id = ?').get(id));
  }

  return {
    created,
    skipped: plan.skipped,
    existing_appointments: countKeptAppointments(database, plan.create, start_time, end_time),
    series: recurrence
      ? {
          frequency: recurrence,
          until: created[created.length - 1].date,
          created_count: created.length,
          skipped: plan.skipped,
        }
      : null,
  };
}

export function deleteBlockedSlot(database, id) {
  const existing = database.prepare('SELECT id FROM blocked_slots WHERE id = ?').get(id);
  if (!existing) return null;
  database.prepare('DELETE FROM blocked_slots WHERE id = ?').run(id);
  return { deleted: 1 };
}

export function deleteFollowingBlockedSlots(database, id) {
  const existing = database.prepare('SELECT * FROM blocked_slots WHERE id = ?').get(id);
  if (!existing) return null;
  if (!existing.series_id) throw fail('NO_SERIES');
  const result = database.prepare(`
    DELETE FROM blocked_slots
    WHERE series_id = ? AND date >= ?
  `).run(existing.series_id, existing.date);
  return { deleted: result.changes };
}
