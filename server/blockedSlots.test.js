import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import {
  insertBlockedSeries,
  deleteBlockedSlot,
  deleteFollowingBlockedSlots,
} from './blockedSlots.js';

function memoryDb() {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE blocked_slots (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      date TEXT NOT NULL,
      start_time TEXT NOT NULL,
      end_time TEXT,
      reason TEXT,
      series_id TEXT,
      recurrence TEXT,
      UNIQUE(date, start_time)
    );
    CREATE TABLE appointments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      date TEXT NOT NULL,
      start_time TEXT NOT NULL,
      end_time TEXT NOT NULL,
      status TEXT NOT NULL
    );
  `);
  return db;
}

function rowsOf(db, sql) {
  return db.prepare(sql).all().map((row) => ({ ...row }));
}

function block(db, fields) {
  return insertBlockedSeries(db, {
    date: '2026-12-07',
    start_time: '14:00',
    end_time: '16:00',
    reason: 'Reunião',
    recurrence: null,
    until: null,
    ...fields,
  });
}

describe('insertBlockedSeries', () => {
  it('creates one block on each weekly date through the end date', () => {
    const db = memoryDb();
    const result = block(db, { recurrence: 'weekly', until: '2026-12-28' });
    const rows = rowsOf(db, `
      SELECT date, start_time, end_time, reason, recurrence
      FROM blocked_slots ORDER BY date
    `);

    assert.deepEqual(rows, [
      { date: '2026-12-07', start_time: '14:00', end_time: '16:00', reason: 'Reunião', recurrence: 'weekly' },
      { date: '2026-12-14', start_time: '14:00', end_time: '16:00', reason: 'Reunião', recurrence: 'weekly' },
      { date: '2026-12-21', start_time: '14:00', end_time: '16:00', reason: 'Reunião', recurrence: 'weekly' },
      { date: '2026-12-28', start_time: '14:00', end_time: '16:00', reason: 'Reunião', recurrence: 'weekly' },
    ]);
    const series = db.prepare('SELECT DISTINCT series_id FROM blocked_slots').all();
    assert.equal(series.length, 1);
    assert.equal(typeof series[0].series_id, 'string');
    assert.equal(result.created.length, 4);
    assert.deepEqual(result.skipped, []);
  });

  it('skips a later date that already has the same start time', () => {
    const db = memoryDb();
    db.prepare(`
      INSERT INTO blocked_slots (date, start_time, end_time, reason)
      VALUES ('2026-12-14', '14:00', '15:00', 'Já existia')
    `).run();

    const result = block(db, { recurrence: 'weekly', until: '2026-12-28' });
    const rows = rowsOf(db, 'SELECT date, reason, series_id FROM blocked_slots ORDER BY date');

    assert.deepEqual(rows.map((row) => row.date), [
      '2026-12-07',
      '2026-12-14',
      '2026-12-21',
      '2026-12-28',
    ]);
    assert.equal(rows[1].reason, 'Já existia');
    assert.equal(rows[1].series_id, null);
    assert.equal(rows[0].series_id, rows[2].series_id);
    assert.deepEqual(result.skipped, [{ date: '2026-12-14', reason: 'occupied' }]);
    assert.equal(result.created.length, 3);
  });

  it('blocks nothing when the first date is already taken', () => {
    const db = memoryDb();
    db.prepare(`
      INSERT INTO blocked_slots (date, start_time, end_time)
      VALUES ('2026-12-07', '14:00', '15:00')
    `).run();

    assert.throws(
      () => block(db, { recurrence: 'weekly', until: '2026-12-28' }),
      (err) => err.code === 'SLOT_TAKEN'
    );
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM blocked_slots').get().c, 1);
  });

  it('stores a monthly block on the same day and skips a month without that day', () => {
    const db = memoryDb();
    block(db, {
      date: '2026-01-31',
      recurrence: 'monthly',
      until: '2026-03-31',
    });
    assert.deepEqual(
      rowsOf(db, 'SELECT date, recurrence FROM blocked_slots ORDER BY date'),
      [
        { date: '2026-01-31', recurrence: 'monthly' },
        { date: '2026-03-31', recurrence: 'monthly' },
      ]
    );
  });

  it('stores a single block without a series when it does not repeat', () => {
    const db = memoryDb();
    const result = block(db, {});
    const row = { ...db.prepare('SELECT date, series_id, recurrence FROM blocked_slots').get() };
    assert.deepEqual(row, { date: '2026-12-07', series_id: null, recurrence: null });
    assert.equal(result.series, null);
  });

  it('counts appointments already inside the new blocks and leaves them in place', () => {
    const db = memoryDb();
    const insert = db.prepare(`
      INSERT INTO appointments (date, start_time, end_time, status)
      VALUES (?, ?, ?, ?)
    `);
    insert.run('2026-12-07', '14:30', '15:30', 'confirmed');
    insert.run('2026-12-14', '10:00', '11:00', 'confirmed');
    insert.run('2026-12-21', '15:00', '17:00', 'pending');
    insert.run('2026-12-21', '15:00', '17:00', 'cancelled');

    const result = block(db, { recurrence: 'weekly', until: '2026-12-28' });

    assert.equal(result.existing_appointments, 2);
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM appointments').get().c, 4);
  });

  it('inserts nothing when the end date is before the first block', () => {
    const db = memoryDb();
    assert.throws(
      () => block(db, { recurrence: 'weekly', until: '2026-12-01' }),
      (err) => err.code === 'UNTIL_BEFORE_START'
    );
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM blocked_slots').get().c, 0);
  });
});

describe('deleteFollowingBlockedSlots', () => {
  it('removes this block and the later ones in the series', () => {
    const db = memoryDb();
    block(db, { recurrence: 'weekly', until: '2026-12-28' });
    const target = db.prepare(`SELECT id FROM blocked_slots WHERE date = '2026-12-14'`).get();

    const result = deleteFollowingBlockedSlots(db, target.id);
    assert.equal(result.deleted, 3);
    assert.deepEqual(
      rowsOf(db, 'SELECT date FROM blocked_slots ORDER BY date'),
      [{ date: '2026-12-07' }]
    );
  });

  it('refuses to remove following dates when the block is not a series', () => {
    const db = memoryDb();
    block(db, {});
    const target = db.prepare('SELECT id FROM blocked_slots').get();
    assert.throws(
      () => deleteFollowingBlockedSlots(db, target.id),
      (err) => err.code === 'NO_SERIES'
    );
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM blocked_slots').get().c, 1);
  });
});

describe('deleteBlockedSlot', () => {
  it('removes only the chosen date from a series', () => {
    const db = memoryDb();
    block(db, { recurrence: 'weekly', until: '2026-12-28' });
    const target = db.prepare(`SELECT id FROM blocked_slots WHERE date = '2026-12-14'`).get();

    assert.deepEqual(deleteBlockedSlot(db, target.id), { deleted: 1 });
    assert.deepEqual(
      db.prepare('SELECT date FROM blocked_slots ORDER BY date').all().map((row) => row.date),
      ['2026-12-07', '2026-12-21', '2026-12-28']
    );
  });
});
