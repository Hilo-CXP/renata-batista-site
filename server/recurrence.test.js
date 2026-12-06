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

  it('rejects a series dated in 1926', () => {
    assert.throws(
      () => expandRecurrenceDates('1926-07-12', 'weekly', '1926-10-04'),
      (err) => err.code === 'INVALID_DATE'
    );
  });

  it('rejects an unknown frequency', () => {
    assert.throws(
      () => expandRecurrenceDates('2026-11-30', 'daily', '2026-12-30'),
      (err) => err.code === 'INVALID_RECURRENCE'
    );
  });

  it('repeats monthly on the same day of the month', () => {
    assert.deepEqual(
      expandRecurrenceDates('2026-01-06', 'monthly', '2026-04-06'),
      ['2026-01-06', '2026-02-06', '2026-03-06', '2026-04-06']
    );
  });

  it('skips a month that has no such day and continues after it', () => {
    assert.deepEqual(
      expandRecurrenceDates('2026-01-31', 'monthly', '2026-03-31'),
      ['2026-01-31', '2026-03-31']
    );
  });

  it('stops before a monthly date that falls after the end date', () => {
    assert.deepEqual(
      expandRecurrenceDates('2026-01-31', 'monthly', '2026-03-15'),
      ['2026-01-31']
    );
  });

  it('rejects a monthly series longer than 52 dates', () => {
    assert.throws(
      () => expandRecurrenceDates('2026-01-15', 'monthly', '2030-05-15'),
      (err) => err.code === 'TOO_MANY'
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

  it('describes a monthly series on the same day of the month', () => {
    assert.equal(
      recurrenceNotice({
        frequency: 'monthly',
        startDate: '2026-01-06',
        untilDate: '2026-04-06',
      }),
      'Esta sessão se repete todo dia 6 de cada mês, no mesmo horário, até 06/04/2026.'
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
    assert.equal(recurrenceLabel('monthly', '2026-01-06'), 'Mensal: todo dia 6');
  });
});
