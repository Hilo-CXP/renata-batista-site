import { createHmac, timingSafeEqual } from 'node:crypto';
import { PRACTICE } from '../config/practice.js';
import { getDb, logAppointmentAudit } from '../db.js';
import { appointmentChanged } from '../events.js';
import { sendClientConfirmations } from '../notifications.js';
import { getJwtSecret } from '../secrets.js';
import { escapeHtml, formatDateBR, formatPhoneDisplay } from '../utils.js';
import { sendEmail } from './emailService.js';
import { sendWhatsApp } from './messagingService.js';

const TIME_ZONE = 'America/Sao_Paulo';
const ACTIONS = new Set(['accept', 'reject']);

function invalidToken() {
  const err = new Error('INVALID_TOKEN');
  err.code = 'INVALID_TOKEN';
  throw err;
}

function sign(payloadPart) {
  return createHmac('sha256', getJwtSecret()).update(payloadPart).digest();
}

function tzOffsetMs(instantMs) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(instantMs));
  const value = (type) => Number(parts.find((part) => part.type === type).value);
  const asUtc = Date.UTC(
    value('year'),
    value('month') - 1,
    value('day'),
    value('hour'),
    value('minute'),
    value('second')
  );
  return asUtc - instantMs;
}

export function createDecisionToken({ appointmentId, action }) {
  const payloadPart = Buffer.from(JSON.stringify({ id: appointmentId, action })).toString('base64url');
  const signature = sign(payloadPart).toString('base64url');
  return `${payloadPart}.${signature}`;
}

export function verifyDecisionToken(token) {
  if (typeof token !== 'string') invalidToken();
  const parts = token.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) invalidToken();

  const [payloadPart, signaturePart] = parts;
  let actual;
  try {
    actual = Buffer.from(signaturePart, 'base64url');
  } catch {
    invalidToken();
  }
  const expected = sign(payloadPart);
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) invalidToken();

  let parsed;
  try {
    parsed = JSON.parse(Buffer.from(payloadPart, 'base64url').toString('utf8'));
  } catch {
    invalidToken();
  }

  if (!parsed || !ACTIONS.has(parsed.action) || !Number.isInteger(parsed.id)) invalidToken();
  return { appointmentId: parsed.id, action: parsed.action };
}

export function appointmentExpiresAt(date, startTime) {
  const [year, month, day] = date.split('-').map(Number);
  const [hour, minute] = startTime.split(':').map(Number);
  const asUtc = Date.UTC(year, month - 1, day, hour, minute, 0);
  let offset = tzOffsetMs(asUtc);
  let instant = asUtc - offset;
  const refined = tzOffsetMs(instant);
  if (refined !== offset) instant = asUtc - refined;
  return new Date(instant);
}

export function planDecision({ method, tokenValid, status, expiresAt, now, action }) {
  if (!tokenValid) return { phase: 'invalid', mutate: false };
  if (now >= expiresAt) return { phase: 'expired', mutate: false };
  if (status !== 'pending') return { phase: 'already_resolved', mutate: false };
  if (method === 'GET') return { phase: 'prompt', mutate: false };
  return {
    phase: action === 'accept' ? 'accepted' : 'rejected',
    mutate: true,
  };
}

export function applyDecision(db, { appointmentId, action, now }) {
  const row = db.prepare('SELECT * FROM appointments WHERE id = ?').get(appointmentId);
  if (!row) return { outcome: 'not_found', appointment: null };

  if (now >= appointmentExpiresAt(row.date, row.start_time)) {
    return { outcome: 'expired', appointment: row };
  }

  const nextStatus = action === 'accept' ? 'confirmed' : 'cancelled';
  const updated = db.prepare(`
    UPDATE appointments
    SET status = ?, updated_at = ?
    WHERE id = ? AND status = 'pending'
  `).run(nextStatus, now.toISOString(), appointmentId);

  if (updated.changes === 0) {
    return { outcome: 'already_resolved', appointment: row };
  }

  const appointment = db.prepare('SELECT * FROM appointments WHERE id = ?').get(appointmentId);
  return {
    outcome: action === 'accept' ? 'accepted' : 'rejected',
    appointment,
  };
}

const DECISION_PATH = '/agendamento/decisao';

const PAGE_MESSAGES = {
  accepted: 'Pedido aceito. O cliente vai receber a confirmação.',
  rejected: 'Pedido recusado. O horário voltou a ficar livre e o cliente será avisado por e-mail.',
  accepted_unnotified: 'Pedido aceito, mas não foi possível avisar o cliente. Fale com ele pelo telefone.',
  rejected_unnotified: 'Pedido recusado, mas não foi possível avisar o cliente. Fale com ele pelo telefone.',
  already_resolved: 'Este pedido já foi resolvido.',
  expired: 'Este link não vale mais. O horário da consulta já passou.',
  invalid: 'Este link não é válido.',
};

const PAGE_STATUS = {
  invalid: 400,
  expired: 410,
};

export function renderDecisionPage({ phase, action, token }) {
  let body;
  if (phase === 'prompt') {
    const isAccept = action === 'accept';
    const question = isAccept
      ? 'Aceitar este pedido de agendamento?'
      : 'Recusar este pedido de agendamento?';
    const button = isAccept ? 'Aceitar' : 'Recusar';
    body = [
      `<p>${question}</p>`,
      `<form method="post" action="${DECISION_PATH}">`,
      `<input type="hidden" name="token" value="${escapeHtml(token)}">`,
      `<button type="submit">${button}</button>`,
      '</form>',
    ].join('\n');
  } else {
    body = `<p>${PAGE_MESSAGES[phase] || PAGE_MESSAGES.invalid}</p>`;
  }

  return [
    '<!DOCTYPE html>',
    '<html lang="pt-BR">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<meta name="robots" content="noindex">',
    '<title>Pedido de agendamento</title>',
    '<style>body{font-family:system-ui,sans-serif;max-width:32rem;margin:3rem auto;padding:0 1rem;color:#222}button{font-size:1rem;padding:.75rem 1.5rem;cursor:pointer}</style>',
    '</head>',
    '<body>',
    body,
    '</body>',
    '</html>',
  ].join('\n');
}

function decisionResponse(phase, action, token) {
  return {
    status: PAGE_STATUS[phase] || 200,
    html: renderDecisionPage({ phase, action, token }),
  };
}

function acceptNoticeSent(result) {
  return Boolean(result?.email?.sent || result?.mobile?.sent);
}

function rejectNoticeSent(result) {
  return Boolean(result?.sent);
}

function runHook(label, fn) {
  try {
    fn();
  } catch (err) {
    console.error(`[decisao] falha em ${label}:`, err?.message || err);
  }
}

export async function handleDecisionHttp({
  method,
  token,
  db,
  now,
  sendConfirmation,
  sendRejection,
  notifyChange,
  logAudit,
}) {
  let decision = null;
  try {
    decision = verifyDecisionToken(token);
  } catch {
    decision = null;
  }
  if (!decision) return decisionResponse('invalid', null, token);

  const { appointmentId, action } = decision;
  const row = db.prepare('SELECT * FROM appointments WHERE id = ?').get(appointmentId);
  if (!row) return decisionResponse('invalid', action, token);

  const plan = planDecision({
    method,
    tokenValid: true,
    status: row.status,
    expiresAt: appointmentExpiresAt(row.date, row.start_time),
    now,
    action,
  });
  if (!plan.mutate) return decisionResponse(plan.phase, action, token);

  const result = applyDecision(db, { appointmentId, action, now });
  if (result.outcome === 'accepted' || result.outcome === 'rejected') {
    const accepted = result.outcome === 'accepted';
    const changeAction = accepted ? 'confirmed' : 'cancelled';
    runHook('registro de auditoria', () => logAudit?.(db, {
      appointmentId,
      action: changeAction,
      actor: 'email-link',
      details: { previous_status: 'pending' },
    }));
    runHook('aviso ao painel', () => notifyChange?.(changeAction, result.appointment, { source: 'email' }));

    let notified = false;
    try {
      if (accepted) notified = acceptNoticeSent(await sendConfirmation(result.appointment));
      else notified = rejectNoticeSent(await sendRejection(result.appointment));
    } catch (err) {
      console.error(
        accepted ? '[decisao] falha ao enviar confirmação:' : '[decisao] falha ao enviar recusa:',
        err?.message || err
      );
    }
    const phase = `${result.outcome}${notified ? '' : '_unnotified'}`;
    return decisionResponse(phase, action, token);
  }
  if (result.outcome === 'expired') return decisionResponse('expired', action, token);
  if (result.outcome === 'already_resolved') return decisionResponse('already_resolved', action, token);
  return decisionResponse('invalid', action, token);
}

export async function decisionPageHandler(req, res) {
  const token = req.body?.token ?? req.query?.token;
  const result = await handleDecisionHttp({
    method: req.method === 'POST' ? 'POST' : 'GET',
    token: typeof token === 'string' ? token : '',
    db: getDb(),
    now: new Date(),
    sendConfirmation: sendClientConfirmations,
    sendRejection: sendClientRejection,
    notifyChange: appointmentChanged,
    logAudit: logAppointmentAudit,
  });
  res
    .status(result.status)
    .set({
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
    })
    .type('text/html')
    .send(result.html);
}

function siteBaseUrl() {
  return (process.env.SITE_URL || process.env.RENDER_EXTERNAL_URL || 'http://localhost:3000').replace(/\/$/, '');
}

function appointmentWhen(appointment) {
  return `${formatDateBR(appointment.date)} às ${appointment.start_time}`;
}

function attendanceLabel(type) {
  return type === 'online' ? 'Online' : 'Presencial';
}

export function buildDecisionUrls(appointment) {
  const base = siteBaseUrl();
  const acceptToken = createDecisionToken({ appointmentId: appointment.id, action: 'accept' });
  const rejectToken = createDecisionToken({ appointmentId: appointment.id, action: 'reject' });
  return {
    acceptUrl: `${base}/agendamento/decisao?token=${acceptToken}`,
    rejectUrl: `${base}/agendamento/decisao?token=${rejectToken}`,
  };
}

export function buildClinicRequestEmail(appointment, urls) {
  const when = appointmentWhen(appointment);
  const subject = `Solicitação de agendamento — ${appointment.patient_name}`;
  const text = [
    'Há uma solicitação de agendamento para aceite.',
    '',
    `Paciente: ${appointment.patient_name}`,
    `Telefone: ${formatPhoneDisplay(appointment.patient_phone)}`,
    appointment.patient_email ? `E-mail: ${appointment.patient_email}` : '',
    appointment.service_name ? `Serviço: ${appointment.service_name}` : '',
    `Atendimento: ${attendanceLabel(appointment.attendance_type)}`,
    `Data/hora: ${when}`,
    appointment.reference_code ? `Referência: ${appointment.reference_code}` : '',
    '',
    `Aceitar: ${urls.acceptUrl}`,
    `Recusar: ${urls.rejectUrl}`,
  ].filter(Boolean).join('\n');

  const html = [
    '<p>Há uma solicitação de agendamento para aceite.</p>',
    `<p>Paciente: ${escapeHtml(appointment.patient_name)}</p>`,
    `<p>Telefone: ${escapeHtml(formatPhoneDisplay(appointment.patient_phone))}</p>`,
    appointment.patient_email ? `<p>E-mail: ${escapeHtml(appointment.patient_email)}</p>` : '',
    appointment.service_name ? `<p>Serviço: ${escapeHtml(appointment.service_name)}</p>` : '',
    `<p>Atendimento: ${escapeHtml(attendanceLabel(appointment.attendance_type))}</p>`,
    `<p>Data/hora: ${escapeHtml(when)}</p>`,
    appointment.reference_code ? `<p>Referência: ${escapeHtml(appointment.reference_code)}</p>` : '',
    `<p>Aceitar: <a href="${escapeHtml(urls.acceptUrl)}">${escapeHtml(urls.acceptUrl)}</a></p>`,
    `<p>Recusar: <a href="${escapeHtml(urls.rejectUrl)}">${escapeHtml(urls.rejectUrl)}</a></p>`,
  ].filter(Boolean).join('\n');

  return { subject, text, html };
}

export function buildClinicRequestWhatsApp(appointment) {
  return `Solicitação de agendamento: ${appointment.patient_name} — ${appointmentWhen(appointment)}. Aceite ou recuse pelo e-mail.`;
}

export function buildClientRejectionEmail(appointment) {
  const when = appointmentWhen(appointment);
  const subject = `Horário não aceito — ${when}`;
  const text = [
    `Olá, ${appointment.patient_name}.`,
    '',
    'A Renata não pôde aceitar o horário pedido.',
    '',
    `Data/hora: ${when}`,
    appointment.reference_code ? `Referência: ${appointment.reference_code}` : '',
    appointment.service_name ? `Serviço: ${appointment.service_name}` : '',
    '',
    'Se quiser outro horário, responda este e-mail ou fale pelo WhatsApp.',
  ].filter(Boolean).join('\n');

  const html = [
    `<p>Olá, ${escapeHtml(appointment.patient_name)}.</p>`,
    '<p>A Renata não pôde aceitar o horário pedido.</p>',
    `<p>Data/hora: ${escapeHtml(when)}</p>`,
    appointment.reference_code ? `<p>Referência: ${escapeHtml(appointment.reference_code)}</p>` : '',
    appointment.service_name ? `<p>Serviço: ${escapeHtml(appointment.service_name)}</p>` : '',
    '<p>Se quiser outro horário, responda este e-mail ou fale pelo WhatsApp.</p>',
  ].filter(Boolean).join('\n');

  return { subject, text, html };
}

export async function sendClientRejection(appointment) {
  if (!appointment?.patient_email) {
    return { sent: false, reason: 'missing_email' };
  }
  const email = buildClientRejectionEmail(appointment);
  return sendEmail({
    to: appointment.patient_email,
    subject: email.subject,
    text: email.text,
    html: email.html,
  });
}

export function clientEmailOnAdminCancel(previousStatus) {
  return previousStatus === 'pending' ? 'rejection' : null;
}

export function buildPublicBookingResponse(appointment) {
  return {
    message: 'Seu pedido foi enviado e a consulta só fica confirmada quando a Renata aceitar.',
    appointment: {
      id: appointment.id,
      reference_code: appointment.reference_code,
      date: appointment.date,
      start_time: appointment.start_time,
      end_time: appointment.end_time,
      attendance_type: appointment.attendance_type,
      service_name: appointment.service_name,
      status: appointment.status,
    },
    notifications: {
      email: { sent: false },
      mobile: { sent: false },
    },
  };
}

export async function notifyClinicBookingRequest(
  appointment,
  notifyEmail,
  { sendEmailFn = sendEmail, sendWhatsAppFn = sendWhatsApp } = {}
) {
  const urls = buildDecisionUrls(appointment);
  const email = buildClinicRequestEmail(appointment, urls);
  const whatsappText = buildClinicRequestWhatsApp(appointment);
  const tasks = [];
  const to = notifyEmail || PRACTICE.email;
  if (to) {
    tasks.push((async () => {
      try {
        const result = await sendEmailFn({
          to,
          subject: email.subject,
          text: email.text,
          html: email.html,
        });
        if (!result?.sent) {
          console.error(
            `[agendamento] e-mail de aceite não enviado para a clínica (agendamento #${appointment.id}):`,
            result?.reason || 'unknown'
          );
        }
      } catch (err) {
        console.error(
          `[agendamento] erro ao enviar e-mail de aceite para a clínica (agendamento #${appointment.id}):`,
          err?.message || err
        );
      }
    })());
  }
  const clinicNumber = (process.env.WHATSAPP_NOTIFY_NUMBER || PRACTICE.phoneE164).replace(/\D/g, '');
  if (clinicNumber) {
    tasks.push(sendWhatsAppFn(clinicNumber, whatsappText));
  }
  await Promise.allSettled(tasks);
}
