import { createHmac, timingSafeEqual } from 'node:crypto';
import { PRACTICE } from '../config/practice.js';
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

export async function notifyClinicBookingRequest(appointment, notifyEmail) {
  const urls = buildDecisionUrls(appointment);
  const email = buildClinicRequestEmail(appointment, urls);
  const whatsappText = buildClinicRequestWhatsApp(appointment);
  const tasks = [];
  if (notifyEmail) {
    tasks.push(sendEmail({
      to: notifyEmail,
      subject: email.subject,
      text: email.text,
      html: email.html,
    }));
  }
  const clinicNumber = (process.env.WHATSAPP_NOTIFY_NUMBER || PRACTICE.phoneE164).replace(/\D/g, '');
  if (clinicNumber) {
    tasks.push(sendWhatsApp(clinicNumber, whatsappText));
  }
  await Promise.allSettled(tasks);
}
