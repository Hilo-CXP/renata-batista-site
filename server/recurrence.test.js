import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  expandRecurrenceDates,
  splitRecurrenceDates,
  recurrenceNotice,
  recurrenceLabel,
} from './recurrence.js';

describe('expandRecurrenceDates', () => {
  it('repeats weekly on the same weekday through the end date', () => {
    const dates = expandRecurrenceDates('2026-11-30', 'weekly', '2026-12-21');
    assert.deepEqual(dates, [
      '2026-11-30',
      '2026-12-07',
      '2026-12-14',
      '2026-12-21',
    ]);
  });

  it('repeats every 14 days and keeps the weekday', () => {
    const dates = expandRecurrenceDates('2026-11-30', 'biweekly', '2026-12-28');
    assert.deepEqual(dates, ['2026-11-30', '2026-12-14', '2026-12-28']);
  });

  it('includes the start when the end date is the same day', () => {
    assert.deepEqual(
      expandRecurrenceDates('2026-11-30', 'weekly', '2026-11-30'),
      ['2026-11-30']
    );
  });

  it('rejects an end date before the first session', () => {
    assert.throws(
      () => expandRecurrenceDates('2026-11-30', 'weekly', '2026-11-23'),
      (err) => err.code === 'UNTIL_BEFORE_START'
    );
  });

  it('rejects a series longer than 52 sessions', () => {
    assert.throws(
      () => expandRecurrenceDates('2026-11-30', 'weekly', '2028-11-30'),
      (err) => err.code === 'TOO_MANY'
    );
  });

  it('rejects an unknown frequency', () => {
    assert.throws(
      () => expandRecurrenceDates('2026-11-30', 'daily', '2026-12-30'),
      (err) => err.code === 'INVALID_RECURRENCE'
    );
  });
});

describe('splitRecurrenceDates', () => {
  it('skips later dates already taken and keeps the free ones', () => {
    const result = splitRecurrenceDates(
      ['2026-11-30', '2026-12-07', '2026-12-14'],
      ['2026-12-07']
    );
    assert.deepEqual(result.create, ['2026-11-30', '2026-12-14']);
    assert.deepEqual(result.skipped, [{ date: '2026-12-07', reason: 'occupied' }]);
  });

  it('fails when the first date is already taken', () => {
    assert.throws(
      () => splitRecurrenceDates(['2026-11-30', '2026-12-07'], ['2026-11-30']),
      (err) => err.code === 'SLOT_TAKEN'
    );
  });
});

describe('recurrenceNotice', () => {
  it('describes a weekly series through the last booked date', () => {
    assert.equal(
      recurrenceNotice({
        frequency: 'weekly',
        startDate: '2026-11-30',
        untilDate: '2026-12-21',
      }),
      'Esta sessão se repete cada segunda-feira, no mesmo horário, até 21/12/2026.'
    );
  });

  it('describes a biweekly series without moving the weekday', () => {
    assert.equal(
      recurrenceNotice({
        frequency: 'biweekly',
        startDate: '2026-11-30',
        untilDate: '2026-12-28',
      }),
      'Esta sessão se repete a cada duas semanas, cada segunda-feira, no mesmo horário, até 28/12/2026.'
    );
  });

  it('says nothing for a single session', () => {
    assert.equal(recurrenceNotice({
      frequency: 'weekly',
      startDate: '2026-11-30',
      untilDate: '2026-11-30',
    }), null);
    assert.equal(recurrenceNotice({
      frequency: null,
      startDate: '2026-11-30',
      untilDate: '2026-12-21',
    }), null);
  });
});

describe('recurrenceLabel', () => {
  it('uses the weekday of the first session', () => {
    assert.equal(recurrenceLabel('weekly', '2026-11-30'), 'Semanal: cada segunda-feira');
    assert.equal(
      recurrenceLabel('biweekly', '2026-11-30'),
      'Quinzenal: a cada duas semanas, cada segunda-feira'
    );
  });
});
