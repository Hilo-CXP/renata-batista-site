import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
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
  handleDecisionHttp,
  renderDecisionPage,
  buildPublicBookingResponse,
  clientEmailOnAdminCancel,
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

function pendingRow() {
  return { id: 21, status: 'pending', date: '2026-12-02', start_time: '18:00' };
}

describe('página do link', () => {
  const now = new Date('2026-12-01T12:00:00.000Z');

  it('não confirma a consulta quando o link só é aberto', async () => {
    const db = memoryDb({ id: 21, status: 'pending', date: '2026-12-02', start_time: '18:00' });
    const token = createDecisionToken({ appointmentId: 21, action: 'accept' });
    let confirmations = 0;
    const result = await handleDecisionHttp({
      method: 'GET',
      token,
      db,
      now,
      sendConfirmation: async () => { confirmations += 1; },
      sendRejection: async () => { confirmations += 1; },
    });
    assert.equal(confirmations, 0);
    assert.equal(result.html.includes('Aceitar este pedido de agendamento?'), true);
    assert.equal(db.prepare('SELECT status FROM appointments WHERE id = 21').get().status, 'pending');
  });

  it('confirma e avisa o cliente só no aceite', async () => {
    const db = memoryDb(pendingRow());
    const token = createDecisionToken({ appointmentId: 21, action: 'accept' });
    const seen = [];
    await handleDecisionHttp({
      method: 'POST',
      token,
      db,
      now,
      sendConfirmation: async (row) => { seen.push(['confirm', row.status]); },
      sendRejection: async () => { seen.push('reject'); },
    });
    assert.deepEqual(seen, [['confirm', 'confirmed']]);
    assert.equal(db.prepare('SELECT status FROM appointments WHERE id = 21').get().status, 'confirmed');
  });

  it('recusa, libera o horário e não manda confirmação', async () => {
    const db = memoryDb(pendingRow());
    const token = createDecisionToken({ appointmentId: 21, action: 'reject' });
    const seen = [];
    const result = await handleDecisionHttp({
      method: 'POST',
      token,
      db,
      now,
      sendConfirmation: async () => { seen.push('confirm'); },
      sendRejection: async () => { seen.push('reject'); },
    });
    assert.deepEqual(seen, ['reject']);
    assert.equal(result.status, 200);
    assert.equal(result.html.includes('Pedido recusado.'), true);
    assert.equal(db.prepare('SELECT status FROM appointments WHERE id = 21').get().status, 'cancelled');
  });

  it('o segundo POST com o token oposto não envia nada', async () => {
    const db = memoryDb(pendingRow());
    const seen = [];
    const senders = {
      sendConfirmation: async () => { seen.push('confirm'); },
      sendRejection: async () => { seen.push('reject'); },
    };
    await handleDecisionHttp({
      method: 'POST',
      token: createDecisionToken({ appointmentId: 21, action: 'accept' }),
      db,
      now,
      ...senders,
    });
    const second = await handleDecisionHttp({
      method: 'POST',
      token: createDecisionToken({ appointmentId: 21, action: 'reject' }),
      db,
      now,
      ...senders,
    });
    assert.deepEqual(seen, ['confirm']);
    assert.equal(second.html.includes('Este pedido já foi resolvido.'), true);
    assert.equal(db.prepare('SELECT status FROM appointments WHERE id = 21').get().status, 'confirmed');
  });

  it('token inválido devolve a página de link inválido', async () => {
    const db = memoryDb(pendingRow());
    let sent = 0;
    const result = await handleDecisionHttp({
      method: 'POST',
      token: 'lixo.lixo',
      db,
      now,
      sendConfirmation: async () => { sent += 1; },
      sendRejection: async () => { sent += 1; },
    });
    assert.equal(sent, 0);
    assert.equal(result.html.includes('Este link não é válido.'), true);
    assert.equal(db.prepare('SELECT status FROM appointments WHERE id = 21').get().status, 'pending');
  });

  it('consulta ausente devolve link inválido', async () => {
    const db = memoryDb();
    const result = await handleDecisionHttp({
      method: 'GET',
      token: createDecisionToken({ appointmentId: 99, action: 'accept' }),
      db,
      now,
      sendConfirmation: async () => {},
      sendRejection: async () => {},
    });
    assert.equal(result.html.includes('Este link não é válido.'), true);
  });

  it('depois do horário diz que o link expirou, mesmo já resolvido', async () => {
    const db = memoryDb({ id: 21, status: 'confirmed', date: '2026-12-02', start_time: '18:00' });
    const result = await handleDecisionHttp({
      method: 'POST',
      token: createDecisionToken({ appointmentId: 21, action: 'reject' }),
      db,
      now: new Date('2026-12-02T21:00:00.000Z'),
      sendConfirmation: async () => {},
      sendRejection: async () => {},
    });
    assert.equal(result.html.includes('Este link não vale mais. O horário da consulta já passou.'), true);
  });

  it('só a fase prompt tem formulário, e o token é escapado', () => {
    const prompt = renderDecisionPage({ phase: 'prompt', action: 'reject', token: 'a"b<c' });
    assert.equal(prompt.includes('method="post"'), true);
    assert.equal(prompt.includes('action="/agendamento/decisao"'), true);
    assert.equal(prompt.includes('name="token"'), true);
    assert.equal(prompt.includes('a&quot;b&lt;c'), true);
    assert.equal(prompt.includes('Recusar este pedido de agendamento?'), true);
    for (const phase of ['accepted', 'rejected', 'already_resolved', 'expired', 'invalid']) {
      assert.equal(renderDecisionPage({ phase, action: 'accept', token: 'x' }).includes('<form'), false);
    }
    assert.equal(
      renderDecisionPage({ phase: 'accepted', action: 'accept', token: 'x' })
        .includes('Pedido aceito. O cliente vai receber a confirmação.'),
      true
    );
  });
});

describe('pedido público', () => {
  it('responde ao cliente que o pedido espera a Renata', () => {
    const body = buildPublicBookingResponse({
      id: 21,
      reference_code: 'RB-20261202-0021',
      date: '2026-12-02',
      start_time: '18:00',
      end_time: '18:50',
      attendance_type: 'presencial',
      service_name: 'Psicoterapia',
      status: 'pending',
    });
    assert.equal(body.message, 'Seu pedido foi enviado e a consulta só fica confirmada quando a Renata aceitar.');
    assert.equal(body.appointment.status, 'pending');
    assert.equal(body.notifications.email.sent, false);
    assert.equal(body.notifications.mobile.sent, false);
    assert.equal(JSON.stringify(body).includes('Sessão registrada com sucesso'), false);
  });

  it('o insert público usa pending e a rota não confirma o cliente', () => {
    const slotEngine = readFileSync(new URL('./slotEngine.js', import.meta.url), 'utf8');
    const insert = slotEngine.match(/INSERT INTO appointments[\s\S]*?VALUES \(([^)]*)\)/);
    assert.ok(insert, 'expected public INSERT VALUES clause');
    assert.equal(insert[1].includes("'pending'"), true);
    assert.equal(insert[1].includes("'confirmed'"), false);

    const publicRoutes = readFileSync(new URL('./routes/public.js', import.meta.url), 'utf8');
    assert.equal(publicRoutes.includes('sendClientConfirmations'), false);
  });
});

describe('cancelamento pelo painel', () => {
  it('só avisa o cliente da recusa quando o painel cancela um pedido pendente', () => {
    assert.equal(clientEmailOnAdminCancel('pending'), 'rejection');
    assert.equal(clientEmailOnAdminCancel('confirmed'), null);
    assert.equal(clientEmailOnAdminCancel('cancelled'), null);
  });

  it('a rota de cancelar do painel avisa o cliente e mantém o aviso da clínica', () => {
    const adminRoutes = readFileSync(new URL('./routes/admin.js', import.meta.url), 'utf8');
    const start = adminRoutes.indexOf("router.post('/appointments/:id/cancel'");
    const end = adminRoutes.indexOf("router.post('/appointments/:id/cancel-following'");
    const route = adminRoutes.slice(start, end);
    assert.equal(route.includes('clientEmailOnAdminCancel(existing.status)'), true);
    assert.equal(route.includes('sendClientRejection(existing)'), true);
    assert.equal(route.includes('notifyCancellation(existing'), true);
  });
});

describe('tela do cliente', () => {
  const booking = readFileSync(new URL('../js/booking.js', import.meta.url), 'utf8');

  it('mostra o pedido como solicitação que espera o aceite', () => {
    for (const phrase of [
      'Solicitação de agendamento enviada',
      'Seu pedido foi enviado e a consulta só fica confirmada quando a Renata aceitar.',
      'Enviar solicitação',
      'Enviando sua solicitação...',
      'Falar com o consultório',
      'booking__summary',
    ]) {
      assert.equal(booking.includes(phrase), true, phrase);
    }
    assert.equal(booking.includes('Agendamento registrado!'), false);
    assert.equal(booking.includes('Confirmação por e-mail enviada'), false);
  });

  it('o painel chama o status pending de Aguardando aceite', () => {
    const admin = readFileSync(new URL('../admin/js/admin.js', import.meta.url), 'utf8');
    assert.equal(admin.includes("pending: 'Aguardando aceite'"), true);
  });
});
