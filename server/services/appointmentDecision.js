import { createHmac, timingSafeEqual } from 'node:crypto';
import { getJwtSecret } from '../secrets.js';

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
