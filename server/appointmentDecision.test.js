import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';

process.env.JWT_SECRET = 'test-secret-for-appointment-decisions';

const {
  createDecisionToken,
  verifyDecisionToken,
  planDecision,
  applyDecision,
  buildDecisionUrls,
  buildClinicRequestEmail,
  buildClinicRequestWhatsApp,
  buildClientRejectionEmail,
  sendClientRejection,
  notifyClinicBookingRequest,
} = await import('./services/appointmentDecision.js');

function sampleAppointment() {
  return {
    id: 21,
    patient_name: 'hilo costa',
    patient_email: 'hilo@example.com',
    patient_phone: '5511987654321',
    service_name: 'Psicoterapia',
    attendance_type: 'presencial',
    date: '2026-12-02',
    start_time: '18:00',
    reference_code: 'RB-20261202-0021',
  };
}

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

describe('textos do pedido', () => {
  it('pede o aceite sem dizer que a consulta já está confirmada', () => {
    const urls = {
      acceptUrl: 'http://localhost:3000/agendamento/decisao?token=aceitar',
      rejectUrl: 'http://localhost:3000/agendamento/decisao?token=recusar',
    };
    const email = buildClinicRequestEmail(sampleAppointment(), urls);
    assert.equal(email.subject, 'Solicitação de agendamento — hilo costa');
    assert.equal(email.text.includes('consulta confirmada'), false);
    assert.equal(email.text.includes(urls.acceptUrl), true);
    assert.equal(email.text.includes(urls.rejectUrl), true);
    assert.equal(email.text.includes('Aceitar:'), true);
    assert.equal(email.text.includes('Recusar:'), true);
    assert.equal(email.text.includes('RB-20261202-0021'), true);
  });

  it('avisa a Renata no WhatsApp sem o link da decisão', () => {
    const text = buildClinicRequestWhatsApp(sampleAppointment());
    assert.equal(text, 'Solicitação de agendamento: hilo costa — 02/12/2026 às 18:00. Aceite ou recuse pelo e-mail.');
    assert.equal(/https?:\/\//.test(text), false);
  });

  it('explica ao cliente que o horário não foi aceito', () => {
    const email = buildClientRejectionEmail(sampleAppointment());
    assert.equal(email.subject, 'Horário não aceito — 02/12/2026 às 18:00');
    assert.equal(email.text.includes('A Renata não pôde aceitar o horário pedido.'), true);
    assert.equal(email.text.includes('confirmada'), false);
    assert.equal(email.text.includes('RB-20261202-0021'), true);
  });

  it('monta os links de aceite e recusa a partir do token', () => {
    const previous = process.env.SITE_URL;
    process.env.SITE_URL = 'https://renatapsicoarte.com.br/';
    try {
      const urls = buildDecisionUrls({ id: 21 });
      assert.equal(
        urls.acceptUrl.startsWith('https://renatapsicoarte.com.br/agendamento/decisao?token='),
        true
      );
      assert.equal(
        urls.rejectUrl.startsWith('https://renatapsicoarte.com.br/agendamento/decisao?token='),
        true
      );
      const acceptToken = urls.acceptUrl.slice(urls.acceptUrl.indexOf('token=') + 6);
      const rejectToken = urls.rejectUrl.slice(urls.rejectUrl.indexOf('token=') + 6);
      assert.deepEqual(verifyDecisionToken(acceptToken), { appointmentId: 21, action: 'accept' });
      assert.deepEqual(verifyDecisionToken(rejectToken), { appointmentId: 21, action: 'reject' });
    } finally {
      if (previous === undefined) delete process.env.SITE_URL;
      else process.env.SITE_URL = previous;
    }
  });

  it('repete o conteúdo do e-mail da clínica no HTML com os links escapados', () => {
    const urls = {
      acceptUrl: 'http://localhost:3000/agendamento/decisao?token=aceitar&x=1',
      rejectUrl: 'http://localhost:3000/agendamento/decisao?token=recusar&y=2',
    };
    const email = buildClinicRequestEmail(sampleAppointment(), urls);
    assert.equal(email.html.includes(urls.acceptUrl), false);
    assert.equal(email.html.includes('token=aceitar&amp;x=1'), true);
    assert.equal(email.html.includes('token=recusar&amp;y=2'), true);
    assert.equal(email.html.includes('consulta confirmada'), false);
    assert.equal(email.html.includes('RB-20261202-0021'), true);
  });

  it('não envia recusa ao cliente sem e-mail', async () => {
    const result = await sendClientRejection({ ...sampleAppointment(), patient_email: '' });
    assert.deepEqual(result, { sent: false, reason: 'missing_email' });
  });

  it('notifica a clínica do pedido sem lançar', async () => {
    await notifyClinicBookingRequest(sampleAppointment(), 'renata@example.com');
  });
});
