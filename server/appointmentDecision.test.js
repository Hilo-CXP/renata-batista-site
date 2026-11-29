import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';

process.env.JWT_SECRET = 'test-secret-for-appointment-decisions';

const {
  createDecisionToken,
  verifyDecisionToken,
  planDecision,
  applyDecision,
} = await import('./services/appointmentDecision.js');

function memoryDb(row) {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE appointments (
      id INTEGER PRIMARY KEY,
      status TEXT NOT NULL,
      date TEXT NOT NULL,
      start_time TEXT NOT NULL,
      updated_at TEXT
    )
  `);
  if (row) {
    db.prepare(`
      INSERT INTO appointments (id, status, date, start_time)
      VALUES (?, ?, ?, ?)
    `).run(row.id, row.status, row.date, row.start_time);
  }
  return db;
}

describe('decision token', () => {
  it('rejeita token adulterado', () => {
    const token = createDecisionToken({ appointmentId: 21, action: 'accept' });
    assert.throws(
      () => verifyDecisionToken(token.slice(0, -2) + (token.endsWith('a') ? 'b' : 'a')),
      (err) => err.code === 'INVALID_TOKEN'
    );
  });

  it('reconhece o pedido e a ação dentro do token', () => {
    const token = createDecisionToken({ appointmentId: 21, action: 'accept' });
    assert.deepEqual(verifyDecisionToken(token), { appointmentId: 21, action: 'accept' });
  });
});

describe('planDecision', () => {
  it('não deixa o GET mudar a consulta', () => {
    const plan = planDecision({
      method: 'GET',
      tokenValid: true,
      status: 'pending',
      expiresAt: new Date('2026-12-02T21:00:00.000Z'),
      now: new Date('2026-12-02T18:00:00.000Z'),
      action: 'accept',
    });
    assert.deepEqual(plan, { phase: 'prompt', mutate: false });
  });

  it('recusa token sem assinatura válida', () => {
    const plan = planDecision({
      method: 'POST',
      tokenValid: false,
      status: 'pending',
      expiresAt: new Date('2026-12-02T21:00:00.000Z'),
      now: new Date('2026-12-01T12:00:00.000Z'),
      action: 'accept',
    });
    assert.deepEqual(plan, { phase: 'invalid', mutate: false });
  });

  it('autoriza a gravação só no envio do formulário', () => {
    const future = {
      tokenValid: true,
      status: 'pending',
      expiresAt: new Date('2026-12-02T21:00:00.000Z'),
      now: new Date('2026-12-01T12:00:00.000Z'),
    };
    assert.deepEqual(planDecision({ ...future, method: 'POST', action: 'accept' }), { phase: 'accepted', mutate: true });
    assert.deepEqual(planDecision({ ...future, method: 'POST', action: 'reject' }), { phase: 'rejected', mutate: true });
  });
});

describe('applyDecision', () => {
  it('não confirma nem cancela quando o horário chegou', () => {
    const db = memoryDb({ id: 4, status: 'pending', date: '2026-12-02', start_time: '18:00' });
    const result = applyDecision(db, {
      appointmentId: 4,
      action: 'accept',
      now: new Date('2026-12-02T21:00:00.000Z'),
    });
    assert.equal(result.outcome, 'expired');
    assert.equal(db.prepare('SELECT status FROM appointments WHERE id = 4').get().status, 'pending');
  });

  it('não desfaz um aceite com o link de recusa', () => {
    const db = memoryDb({ id: 4, status: 'confirmed', date: '2026-12-02', start_time: '18:00' });
    const result = applyDecision(db, {
      appointmentId: 4,
      action: 'reject',
      now: new Date('2026-12-01T12:00:00.000Z'),
    });
    assert.equal(result.outcome, 'already_resolved');
    assert.equal(db.prepare('SELECT status FROM appointments WHERE id = 4').get().status, 'confirmed');
  });

  it('grava aceite e recusa enquanto o pedido está pendente', () => {
    const now = new Date('2026-12-01T12:00:00.000Z');
    const accepted = memoryDb({ id: 4, status: 'pending', date: '2026-12-02', start_time: '18:00' });
    assert.equal(applyDecision(accepted, { appointmentId: 4, action: 'accept', now }).outcome, 'accepted');
    assert.equal(accepted.prepare('SELECT status FROM appointments WHERE id = 4').get().status, 'confirmed');
    const rejected = memoryDb({ id: 4, status: 'pending', date: '2026-12-02', start_time: '18:00' });
    assert.equal(applyDecision(rejected, { appointmentId: 4, action: 'reject', now }).outcome, 'rejected');
    assert.equal(rejected.prepare('SELECT status FROM appointments WHERE id = 4').get().status, 'cancelled');
  });

  it('não inventa consulta para um id ausente', () => {
    const db = memoryDb();
    const result = applyDecision(db, {
      appointmentId: 99,
      action: 'accept',
      now: new Date('2026-12-01T12:00:00.000Z'),
    });
    assert.equal(result.outcome, 'not_found');
    assert.equal(result.appointment, null);
  });
});
