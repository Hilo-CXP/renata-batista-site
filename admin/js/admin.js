(() => {
  const content = document.getElementById('content');
  const modal = document.getElementById('modal');
  const modalBody = document.getElementById('modalBody');
  const lockBadge = document.getElementById('lockBadge');
  const btnLock = document.getElementById('btnLockSchedule');

  const state = {
    view: 'calendar',
    calView: 'month',
    currentDate: new Date(),
    selectedDate: new Date().toISOString().slice(0, 10),
    settings: null,
    appointments: [],
    waitingList: [],
    services: [],
    syncConnected: false,
    syncTimer: null,
    eventSource: null,
  };

  const MONTHS = ['Janeiro','Fevereiro','Março','Abril','Maio','Junho','Julho','Agosto','Setembro','Outubro','Novembro','Dezembro'];
  const DAYS = ['Dom','Seg','Ter','Qua','Qui','Sex','Sáb'];
  const DAY_FULL = ['Domingo','Segunda','Terça','Quarta','Quinta','Sexta','Sábado'];

  async function api(path, options = {}) {
    const res = await fetch(`/api/admin${path}`, {
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      ...options,
    });
    if (res.status === 401) {
      window.location.href = '/admin/login';
      throw new Error('Sessão expirada');
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data.error || 'Erro');
      err.code = data.code;
      err.suggestions = data.suggestions;
      throw err;
    }
    return data;
  }

  function fmtDate(d) {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  function fmtBR(dateStr) {
    const [y, m, d] = dateStr.split('-');
    return `${d}/${m}/${y}`;
  }

  function clockValue(value) {
    const match = /^(\d{1,2}):(\d{2})/.exec(String(value || '').trim());
    if (!match) return '';
    const hour = Number(match[1]);
    const minute = Number(match[2]);
    if (hour > 23 || minute > 59) return '';
    return `${String(hour).padStart(2, '0')}:${match[2]}`;
  }

  function clockField(name, value, required) {
    return `<input class="clock24" name="${name}" type="text" inputmode="numeric" maxlength="5" placeholder="14:00" autocomplete="off" spellcheck="false" title="Horário em 24 horas, por exemplo 14:00" value="${escapeHtml(clockValue(value))}"${required ? ' required' : ''}>`;
  }

  function bindClockFields(root) {
    root.querySelectorAll('form').forEach((form) => {
      if (form.dataset.clockBound) return;
      form.dataset.clockBound = '1';
      form.addEventListener('submit', (event) => {
        let invalid = null;
        form.querySelectorAll('input.clock24').forEach((input) => {
          const trimmed = input.value.trim();
          const normalized = clockValue(trimmed);
          if ((trimmed && !normalized) || (input.required && !normalized)) {
            input.setCustomValidity('Use o relógio de 24 horas, como 14:00.');
            invalid = invalid || input;
          } else {
            input.value = normalized;
            input.setCustomValidity('');
          }
        });
        if (invalid) {
          event.preventDefault();
          event.stopPropagation();
          invalid.reportValidity();
        }
      }, true);
    });

    root.querySelectorAll('input.clock24').forEach((input) => {
      input.addEventListener('input', () => {
        const digits = input.value.replace(/\D/g, '').slice(0, 4);
        const next = digits.length > 2 ? `${digits.slice(0, 2)}:${digits.slice(2)}` : digits;
        if (input.value !== next) input.value = next;
        input.setCustomValidity('');
      });
      input.addEventListener('blur', () => {
        if (!input.value.trim()) return;
        const normalized = clockValue(input.value);
        input.value = normalized;
        input.setCustomValidity(normalized ? '' : 'Use o relógio de 24 horas, como 14:00.');
      });
    });
  }

  function openModal(html) {
    modalBody.innerHTML = html;
    applyScheduleBounds(modalBody);
    bindClockFields(modalBody);
    modal.hidden = false;
    modal.querySelectorAll('[data-close]').forEach((el) => {
      el.addEventListener('click', closeModal);
    });
  }

  function closeModal() {
    modal.hidden = true;
    modalBody.innerHTML = '';
  }

  function notify(message) {
    const el = document.getElementById('adminNotice');
    if (!el) return;
    el.textContent = message;
    el.hidden = false;
    clearTimeout(notify.timer);
    const ms = Math.min(20000, 4000 + String(message).length * 45);
    notify.timer = setTimeout(() => { el.hidden = true; }, ms);
  }

  function askConfirm(message, { danger = false } = {}) {
    const root = document.getElementById('adminConfirm');
    const text = document.getElementById('adminConfirmText');
    const yes = document.getElementById('adminConfirmYes');
    const no = document.getElementById('adminConfirmNo');
    text.textContent = message;
    yes.textContent = danger ? 'Excluir' : 'Confirmar';
    yes.classList.toggle('btn--danger', danger);
    yes.classList.toggle('btn--primary', !danger);
    root.hidden = false;
    yes.focus();
    return new Promise((resolve) => {
      const finish = (value) => {
        root.hidden = true;
        yes.removeEventListener('click', onYes);
        no.removeEventListener('click', onNo);
        resolve(value);
      };
      const onYes = () => finish(true);
      const onNo = () => finish(false);
      yes.addEventListener('click', onYes);
      no.addEventListener('click', onNo);
    });
  }

  function updateLockUI() {
    const locked = state.settings?.schedule_locked;
    lockBadge.textContent = locked ? 'Agenda fechada' : 'Agenda aberta';
    lockBadge.classList.toggle('locked', !!locked);
    btnLock.textContent = locked ? 'Abrir agenda' : 'Fechar agenda';
    btnLock.classList.toggle('unlocked', !!locked);
  }

  async function loadSettings() {
    state.settings = await api('/settings');
    updateLockUI();
  }

  async function loadAppointments(from, to) {
    state.appointments = await api(`/appointments?from=${from}&to=${to}`);
  }

  function apptsForDate(dateStr) {
    return state.appointments
      .filter((a) => a.date === dateStr)
      .sort((a, b) => a.start_time.localeCompare(b.start_time));
  }

  function apptChipClass(appt) {
    return `appt-chip status-${appt.status || 'pending'}`;
  }

  function statusLabel(s) {
    return {
      pending: 'Aguardando aceite',
      confirmed: 'Confirmada',
      completed: 'Concluída',
      cancelled: 'Cancelada',
      rescheduled: 'Reagendada',
      waiting: 'Aguardando',
      contacted: 'Contactado',
      scheduled: 'Agendado',
    }[s] || s;
  }

  function escapeHtml(value) {
    return String(value ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function attendanceLabel(type) {
    return type === 'online' ? 'Online' : 'Presencial';
  }

  const WEEKDAY_LONG = [
    'domingo', 'segunda-feira', 'terça-feira', 'quarta-feira',
    'quinta-feira', 'sexta-feira', 'sábado',
  ];
  const MAX_SERIES = 52;

  function utcDate(year, month, day) {
    const date = new Date(Date.UTC(2000, month - 1, day));
    date.setUTCFullYear(year);
    return date;
  }

  function isoFromUtc(date) {
    const year = String(date.getUTCFullYear()).padStart(4, '0');
    const month = String(date.getUTCMonth() + 1).padStart(2, '0');
    const day = String(date.getUTCDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  }

  function canonicalizeDate(iso) {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || '');
    if (!match) return '';
    let year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    if (year < 100) year += 2000;
    const date = utcDate(year, month, day);
    if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
      return '';
    }
    return isoFromUtc(date);
  }

  function todayIso() {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  }

  function weekdayName(isoDate) {
    const canonical = canonicalizeDate(isoDate);
    if (!canonical) return '…';
    const [year, month, day] = canonical.split('-').map(Number);
    return WEEKDAY_LONG[utcDate(year, month, day).getUTCDay()];
  }

  function addIsoDays(isoDate, days) {
    const canonical = canonicalizeDate(isoDate);
    if (!canonical) return '';
    const [year, month, day] = canonical.split('-').map(Number);
    const date = utcDate(year, month, day);
    date.setUTCDate(date.getUTCDate() + days);
    return isoFromUtc(date);
  }

  const scheduleBounds = {
    min: addIsoDays(todayIso(), -365),
    max: addIsoDays(todayIso(), 365 * 15),
  };

  function applyScheduleBounds(root) {
    root.querySelectorAll('input[type="date"]').forEach((input) => {
      input.min = scheduleBounds.min;
      input.max = scheduleBounds.max;
    });
  }

  function readScheduleDate(input) {
    const canonical = canonicalizeDate(input.value);
    const min = input.min || scheduleBounds.min;
    const max = input.max || scheduleBounds.max;
    if (!canonical || canonical < min || canonical > max) {
      if (input.value) input.value = '';
      return '';
    }
    if (input.value !== canonical) input.value = canonical;
    return canonical;
  }

  function yearRangeMessage() {
    return `Escolha um ano entre ${scheduleBounds.min.slice(0, 4)} e ${scheduleBounds.max.slice(0, 4)}.`;
  }

  function seriesError(code) {
    const err = new Error(code);
    err.code = code;
    throw err;
  }

  function shiftMonth(isoDate, months) {
    const [year, month, day] = isoDate.split('-').map(Number);
    const index = month - 1 + months;
    const targetYear = year + Math.floor(index / 12);
    const targetMonth = ((index % 12) + 12) % 12;
    const endOfMonth = new Date(Date.UTC(2000, targetMonth + 1, 0));
    endOfMonth.setUTCFullYear(targetYear, targetMonth + 1, 0);
    const lastDay = endOfMonth.getUTCDate();
    const mm = String(targetMonth + 1).padStart(2, '0');
    return {
      monthStart: `${targetYear}-${mm}-01`,
      date: day > lastDay ? null : `${targetYear}-${mm}-${String(day).padStart(2, '0')}`,
    };
  }

  function expandSeriesDates(startDate, frequency, until) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate) || !/^\d{4}-\d{2}-\d{2}$/.test(until)) {
      seriesError('INVALID_DATE');
    }
    if (until < startDate) seriesError('UNTIL_BEFORE_START');

    if (frequency === 'monthly') {
      const dates = [];
      let offset = 0;
      let shifted = shiftMonth(startDate, offset);
      while (shifted.monthStart <= until) {
        if (shifted.date && shifted.date <= until) {
          if (dates.length >= MAX_SERIES) seriesError('TOO_MANY');
          dates.push(shifted.date);
        }
        offset += 1;
        shifted = shiftMonth(startDate, offset);
      }
      return dates;
    }

    const step = frequency === 'weekly' ? 7 : frequency === 'biweekly' ? 14 : null;
    if (!step) seriesError('INVALID_RECURRENCE');
    const dates = [];
    let cursor = startDate;
    while (cursor <= until) {
      if (dates.length >= MAX_SERIES) seriesError('TOO_MANY');
      dates.push(cursor);
      cursor = addIsoDays(cursor, step);
    }
    return dates;
  }

  function seriesPhrase(frequency, startDate) {
    const day = weekdayName(startDate);
    if (frequency === 'weekly') return `cada ${day}`;
    if (frequency === 'biweekly') return `a cada duas semanas, cada ${day}`;
    if (frequency === 'monthly') return `todo dia ${Number(startDate.slice(8, 10))}`;
    return '';
  }

  function seriesTag(appt) {
    if (appt.recurrence === 'weekly') return '<span class="series-tag">Semanal</span>';
    if (appt.recurrence === 'biweekly') return '<span class="series-tag">Quinzenal</span>';
    if (appt.recurrence === 'monthly') return '<span class="series-tag">Mensal</span>';
    return '';
  }

  const SERIES_ERRORS = {
    INVALID_RECURRENCE: 'Repetição inválida.',
    INVALID_DATE: 'Informe uma data final válida.',
    UNTIL_BEFORE_START: 'A data final precisa ser no dia da primeira consulta ou depois.',
    TOO_MANY: 'Esse período gera mais de 52 consultas. Escolha uma data final mais próxima.',
  };

  const BLOCK_SERIES_ERRORS = {
    INVALID_RECURRENCE: 'Repetição inválida.',
    INVALID_DATE: 'Informe uma data final válida.',
    UNTIL_BEFORE_START: 'A data final precisa ser no dia do primeiro bloqueio ou depois.',
    TOO_MANY: 'Esse período gera mais de 52 bloqueios. Escolha uma data final mais próxima.',
  };

  function apptForm(appt = {}) {
    const attendance = appt.attendance_type || 'presencial';
    const svcOpts = state.services.map((s) =>
      `<option value="${s.id}" ${appt.service_id === s.id ? 'selected' : ''}>${escapeHtml(s.name)}</option>`
    ).join('');
    const statuses = ['pending', 'confirmed', 'completed', 'cancelled'];
    return `
      <h3>${appt.id ? 'Editar consulta' : 'Nova consulta'}</h3>
      <form id="apptForm">
        <div class="field"><label>Nome *</label><input name="patient_name" value="${escapeHtml(appt.patient_name || '')}" required></div>
        <div class="field"><label>Telefone *</label><input name="patient_phone" value="${escapeHtml(appt.patient_phone || '')}" required></div>
        <div class="field"><label>E-mail</label><input name="patient_email" type="email" value="${escapeHtml(appt.patient_email || '')}"></div>
        <div class="field"><label>Serviço</label><select name="service_id"><option value="">—</option>${svcOpts}</select></div>
        <div class="field">
          <label>Tipo de atendimento *</label>
          <select name="attendance_type" required>
            <option value="presencial" ${attendance === 'presencial' ? 'selected' : ''}>Presencial</option>
            <option value="online" ${attendance === 'online' ? 'selected' : ''}>Online</option>
          </select>
        </div>
        <div class="field"><label>Link da reunião (online)</label><input name="meeting_link" type="url" placeholder="https://..." value="${escapeHtml(appt.meeting_link || '')}"></div>
        <div class="field"><label>Data *</label><input name="date" type="date" value="${appt.date || state.selectedDate}" required></div>
        <div class="field"><label>Horário *</label>${clockField('start_time', appt.start_time, true)}</div>
        ${repeatFields(appt)}
        <div class="field"><label>Status</label>
          <select name="status">
            ${statuses.map((s) => `<option value="${s}" ${appt.status === s ? 'selected' : ''}>${statusLabel(s)}</option>`).join('')}
          </select>
        </div>
        <div class="field"><label>Observações</label><textarea name="notes" rows="3">${escapeHtml(appt.notes || '')}</textarea></div>
        <button type="submit" class="btn btn--primary btn--full">Salvar</button>
      </form>
    `;
  }

  function repeatFields(appt) {
    if (appt.id) {
      if (!appt.series_id) return '';
      const kind = appt.recurrence === 'biweekly' ? 'quinzenal' : 'semanal';
      return `<p class="field-hint">Esta consulta faz parte de uma série ${kind}. Salvar aqui muda só este dia.</p>`;
    }
    return `
      <div class="field">
        <label>Repetir</label>
        <select name="recurrence">
          <option value="">Não se repete</option>
          <option value="weekly">Semanal</option>
          <option value="biweekly">Quinzenal</option>
        </select>
      </div>
      <div class="field" id="repeatUntilField" hidden>
        <label>Até</label>
        <input name="recurrence_until" type="date">
        <p class="field-hint" id="recurrencePreview"></p>
      </div>
    `;
  }

  function bindRecurrenceFields(form) {
    const dateInput = form.querySelector('[name="date"]');
    const select = form.querySelector('[name="recurrence"]');
    const untilWrap = form.querySelector('#repeatUntilField');
    const untilInput = form.querySelector('[name="recurrence_until"]');
    const preview = form.querySelector('#recurrencePreview');
    if (!select || !untilWrap) return;
    let untilTouched = false;

    const refresh = () => {
      const start = readScheduleDate(dateInput);
      const frequency = select.value;
      const day = start ? weekdayName(start) : '…';
      select.options[1].textContent = `Semanal: cada ${day}`;
      select.options[2].textContent = `Quinzenal: a cada duas semanas, cada ${day}`;
      const repeating = frequency === 'weekly' || frequency === 'biweekly';
      untilWrap.hidden = !repeating;
      untilInput.required = repeating;
      untilInput.min = start || scheduleBounds.min;
      untilInput.max = scheduleBounds.max;
      if (!repeating) {
        preview.textContent = '';
        return;
      }
      let until = readScheduleDate(untilInput);
      if (start && (!untilTouched || !until || until < start)) {
        const suggested = addIsoDays(start, 84);
        untilInput.value = suggested > scheduleBounds.max ? scheduleBounds.max : suggested;
        untilTouched = false;
        until = untilInput.value;
      }
      if (!start || !until) {
        preview.textContent = start
          ? yearRangeMessage()
          : `Informe a data. O ano pode ir de ${scheduleBounds.min.slice(0, 4)} até ${scheduleBounds.max.slice(0, 4)}.`;
        return;
      }
      try {
        const dates = expandSeriesDates(start, frequency, until);
        const noun = dates.length === 1 ? 'consulta' : 'consultas';
        preview.textContent = `${dates.length} ${noun}, ${seriesPhrase(frequency, start)}, até ${fmtBR(dates[dates.length - 1])}. O site deixa esses horários ocupados.`;
      } catch (err) {
        preview.textContent = SERIES_ERRORS[err.code] || 'Não foi possível calcular a repetição.';
      }
    };

    select.addEventListener('change', refresh);
    dateInput.addEventListener('change', refresh);
    untilInput.addEventListener('change', () => {
      untilTouched = true;
      refresh();
    });
    refresh();
  }

  async function saveAppt(e, id) {
    e.preventDefault();
    const fd = new FormData(e.target);
    const body = Object.fromEntries(fd);
    body.attendance_type = fd.get('attendance_type') || 'presencial';
    body.service_id = parseServiceId(body.service_id);
    if (body.service_id === null) delete body.service_id;
    body.notes = (fd.get('notes') || '').trim() || null;
    if (id || !body.recurrence) {
      delete body.recurrence;
      delete body.recurrence_until;
    } else {
      let dates;
      try {
        dates = expandSeriesDates(body.date, body.recurrence, body.recurrence_until);
      } catch (err) {
        notify(SERIES_ERRORS[err.code] || 'Não foi possível calcular a repetição.');
        return;
      }
      if (dates.length > 1) {
        const ok = await askConfirm(
          `Criar ${dates.length} consultas, ${seriesPhrase(body.recurrence, body.date)}, até ${fmtBR(dates[dates.length - 1])}? Os horários que já estiverem ocupados serão pulados.`
        );
        if (!ok) return;
      }
    }
    try {
      const saved = id
        ? await api(`/appointments/${id}`, { method: 'PUT', body: JSON.stringify(body) })
        : await api('/appointments', { method: 'POST', body: JSON.stringify(body) });
      closeModal();
      await render();
      const skipped = saved.series?.skipped || [];
      if (saved.series && (saved.series.created_count > 1 || skipped.length)) {
        const count = saved.series.created_count;
        let msg = count === 1
          ? '1 consulta criada.'
          : `${count} consultas criadas. Esses horários ficam ocupados no site.`;
        if (skipped.length) {
          msg += `\nNão criadas, horário ocupado:\n${skipped.map((item) => fmtBR(item.date)).join('\n')}`;
        }
        notify(msg);
      }
    } catch (err) {
      let msg = err.message;
      if (err.suggestions?.length) {
        msg += '\n\nSugestões:\n' + err.suggestions
          .map((s) => `${fmtBR(s.date)} às ${s.start_time}`)
          .join('\n');
      }
      notify(msg);
    }
  }

  function parseServiceId(value) {
    if (value === undefined || value === null || value === '') return null;
    const id = Number(value);
    return Number.isFinite(id) ? id : null;
  }

  function showApptModal(appt = {}) {
    openModal(apptForm(appt));
    const form = document.getElementById('apptForm');
    form.addEventListener('submit', (e) => saveAppt(e, appt.id));
    if (!appt.id) bindRecurrenceFields(form);
  }

  /* ---- Calendar views ---- */

  async function renderCalendar() {
    const range = calendarRange();
    await loadAppointments(range.from, range.to);

    content.innerHTML = `
      <div class="toolbar">
        <div class="view-tabs">
          <button class="view-tab ${state.calView === 'day' ? 'active' : ''}" data-cal="day">Dia</button>
          <button class="view-tab ${state.calView === 'week' ? 'active' : ''}" data-cal="week">Semana</button>
          <button class="view-tab ${state.calView === 'month' ? 'active' : ''}" data-cal="month">Mês</button>
        </div>
        <span title="Sincronização em tempo real"><span class="sync-dot ${state.syncConnected ? 'live' : 'reconnecting'}"></span>${state.syncConnected ? 'Ao vivo' : 'Reconectando…'}</span>
        <button class="btn btn--primary btn--sm" id="btnNewAppt">+ Nova consulta</button>
      </div>
      <div class="card" id="calContainer"></div>
    `;

    content.querySelectorAll('[data-cal]').forEach((btn) => {
      btn.addEventListener('click', () => { state.calView = btn.dataset.cal; renderCalendar(); });
    });
    document.getElementById('btnNewAppt').addEventListener('click', () => showApptModal());

    const container = document.getElementById('calContainer');
    const d = state.currentDate;
    const y = d.getFullYear();
    const m = d.getMonth();
    if (state.calView === 'month') container.innerHTML = renderMonth(y, m);
    else if (state.calView === 'week') container.innerHTML = renderWeek();
    else container.innerHTML = renderDay();

    bindCalEvents(container);
  }

  function calendarRange() {
    if (state.calView === 'week') {
      const d = new Date(state.currentDate);
      const dow = d.getDay();
      const weekStart = new Date(d);
      weekStart.setDate(d.getDate() - dow);
      const weekEnd = new Date(weekStart);
      weekEnd.setDate(weekStart.getDate() + 6);
      return { from: fmtDate(weekStart), to: fmtDate(weekEnd) };
    }
    if (state.calView === 'day') {
      return { from: state.selectedDate, to: state.selectedDate };
    }
    const d = state.currentDate;
    const y = d.getFullYear();
    const m = d.getMonth();
    return {
      from: fmtDate(new Date(y, m, 1)),
      to: fmtDate(new Date(y, m + 1, 0)),
    };
  }

  function renderMonth(y, m) {
    const first = new Date(y, m, 1);
    const last = new Date(y, m + 1, 0);
    const startPad = first.getDay();
    const today = fmtDate(new Date());

    let html = `
      <div class="cal-nav">
        <button class="btn btn--outline btn--sm" id="prevMonth">←</button>
        <h2>${MONTHS[m]} ${y}</h2>
        <button class="btn btn--outline btn--sm" id="nextMonth">→</button>
      </div>
      <div class="cal-month">
        ${DAYS.map((d) => `<div class="cal-head">${d}</div>`).join('')}
    `;

    for (let i = 0; i < startPad; i++) html += `<div class="cal-day other"></div>`;

    for (let day = 1; day <= last.getDate(); day++) {
      const dateStr = fmtDate(new Date(y, m, day));
      const appts = apptsForDate(dateStr);
      const cls = [dateStr === today ? 'today' : '', dateStr === state.selectedDate ? 'selected' : ''].filter(Boolean).join(' ');
      html += `
        <div class="cal-day ${cls}" data-date="${dateStr}">
          <div class="num">${day}</div>
          ${appts.length ? `<div class="count">${appts.length} consulta${appts.length > 1 ? 's' : ''}</div>` : ''}
        </div>`;
    }
    html += '</div>';
    return html;
  }

  function renderWeek() {
    const d = new Date(state.currentDate);
    const dow = d.getDay();
    const weekStart = new Date(d);
    weekStart.setDate(d.getDate() - dow);

    let html = `
      <div class="cal-nav">
        <button class="btn btn--outline btn--sm" id="prevWeek">←</button>
        <h2>Semana de ${fmtBR(fmtDate(weekStart))}</h2>
        <button class="btn btn--outline btn--sm" id="nextWeek">→</button>
      </div>
      <div class="cal-week">
    `;

    for (let i = 0; i < 7; i++) {
      const day = new Date(weekStart);
      day.setDate(weekStart.getDate() + i);
      const dateStr = fmtDate(day);
      const appts = apptsForDate(dateStr);
      html += `
        <div class="cal-week-col">
          <h4>${DAYS[i]} ${day.getDate()}/${day.getMonth() + 1}</h4>
          ${appts.map((a) => `
            <div class="${apptChipClass(a)}" data-appt="${a.id}">
              <strong>${a.start_time}</strong> ${escapeHtml(a.patient_name)}
              <span class="status status-${a.status}">${statusLabel(a.status)}</span>
              <span class="attendance-tag attendance-tag--${a.attendance_type || 'presencial'}">${attendanceLabel(a.attendance_type)}</span>
              ${seriesTag(a)}
            </div>
          `).join('') || '<span style="font-size:0.75rem;color:#999">—</span>'}
        </div>`;
    }
    html += '</div>';
    return html;
  }

  function renderDay() {
    const dateStr = state.selectedDate;
    const appts = apptsForDate(dateStr);
    const [y, mo, d] = dateStr.split('-').map(Number);
    const dayName = DAY_FULL[new Date(y, mo - 1, d).getDay()];

    return `
      <div class="cal-nav">
        <button class="btn btn--outline btn--sm" id="prevDay">←</button>
        <h2>${dayName}, ${fmtBR(dateStr)}</h2>
        <button class="btn btn--outline btn--sm" id="nextDay">→</button>
      </div>
      <div class="cal-day-view">
        ${appts.length ? appts.map((a) => `
          <div class="card ${apptChipClass(a)}" data-appt="${a.id}" style="cursor:pointer">
            <strong>${a.start_time} – ${a.end_time}</strong> · ${escapeHtml(a.patient_name)}
            <span class="attendance-tag attendance-tag--${a.attendance_type || 'presencial'}">${attendanceLabel(a.attendance_type)}</span>
            ${seriesTag(a)}<br>
            <small>${escapeHtml(a.patient_phone)} ${a.service_name ? '· ' + escapeHtml(a.service_name) : ''}</small>
            <span class="status status-${a.status}">${statusLabel(a.status)}</span>
          </div>
        `).join('') : '<div class="empty">Nenhuma consulta neste dia</div>'}
      </div>
    `;
  }

  function bindCalEvents(container) {
    container.querySelector('#prevMonth')?.addEventListener('click', () => {
      state.currentDate.setMonth(state.currentDate.getMonth() - 1);
      renderCalendar();
    });
    container.querySelector('#nextMonth')?.addEventListener('click', () => {
      state.currentDate.setMonth(state.currentDate.getMonth() + 1);
      renderCalendar();
    });
    container.querySelector('#prevWeek')?.addEventListener('click', () => {
      state.currentDate.setDate(state.currentDate.getDate() - 7);
      renderCalendar();
    });
    container.querySelector('#nextWeek')?.addEventListener('click', () => {
      state.currentDate.setDate(state.currentDate.getDate() + 7);
      renderCalendar();
    });
    container.querySelector('#prevDay')?.addEventListener('click', () => {
      const d = new Date(state.selectedDate + 'T12:00:00');
      d.setDate(d.getDate() - 1);
      state.selectedDate = fmtDate(d);
      renderCalendar();
    });
    container.querySelector('#nextDay')?.addEventListener('click', () => {
      const d = new Date(state.selectedDate + 'T12:00:00');
      d.setDate(d.getDate() + 1);
      state.selectedDate = fmtDate(d);
      renderCalendar();
    });

    container.querySelectorAll('.cal-day[data-date]').forEach((el) => {
      el.addEventListener('click', () => {
        state.selectedDate = el.dataset.date;
        state.calView = 'day';
        renderCalendar();
      });
    });

    container.querySelectorAll('[data-appt]').forEach((el) => {
      el.addEventListener('click', () => {
        const appt = state.appointments.find((a) => a.id === Number(el.dataset.appt));
        if (appt) showApptDetail(appt);
      });
    });
  }

  function showApptDetail(appt) {
    const canAct = appt.status !== 'cancelled' && appt.status !== 'completed';
    openModal(`
      <h3>${escapeHtml(appt.patient_name)}</h3>
      <p>
        ${appt.reference_code ? `<strong>Referência:</strong> ${escapeHtml(appt.reference_code)}<br>` : ''}
        <strong>Data:</strong> ${fmtBR(appt.date)} às ${escapeHtml(appt.start_time)}–${escapeHtml(appt.end_time)}<br>
        ${appt.recurrence ? `<strong>Repetição:</strong> ${escapeHtml(seriesPhrase(appt.recurrence, appt.date))}<br>` : ''}
        <strong>Atendimento:</strong> ${attendanceLabel(appt.attendance_type)}<br>
        ${appt.meeting_link ? `<strong>Link:</strong> <a href="${escapeHtml(appt.meeting_link)}" target="_blank" rel="noopener noreferrer">${escapeHtml(appt.meeting_link)}</a><br>` : ''}
        <strong>Telefone:</strong> ${escapeHtml(appt.patient_phone)}<br>
        ${appt.patient_email ? `<strong>E-mail:</strong> ${escapeHtml(appt.patient_email)}<br>` : ''}
        ${appt.service_name ? `<strong>Serviço:</strong> ${escapeHtml(appt.service_name)}<br>` : ''}
        ${appt.notes ? `<strong>Observações:</strong> ${escapeHtml(appt.notes)}<br>` : ''}
        <span class="status status-${appt.status}">${statusLabel(appt.status)}</span>
      </p>
      <div class="detail-meta">
        Criada em ${escapeHtml(appt.created_at || '—')}
        ${appt.booking_ip ? ` · IP ${escapeHtml(appt.booking_ip)}` : ''}
      </div>
      <div class="detail-actions actions">
        <button class="btn btn--outline btn--sm" id="editAppt">Editar</button>
        ${appt.status === 'pending' ? `<button class="btn btn--primary btn--sm" id="confirmAppt">Confirmar</button>` : ''}
        ${canAct ? `<button class="btn btn--outline btn--sm" id="rescheduleAppt">Reagendar</button>` : ''}
        ${canAct ? `<button class="btn btn--outline btn--sm" id="completeAppt">Marcar concluída</button>` : ''}
        ${appt.status !== 'cancelled' ? `<button class="btn btn--outline btn--sm btn--warn" id="cancelAppt">Cancelar</button>` : ''}
        ${appt.series_id && canAct ? `<button class="btn btn--outline btn--sm btn--warn" id="cancelFollowing">Cancelar esta e as seguintes</button>` : ''}
        <button class="btn btn--outline btn--sm" id="resendConfirm">Reenviar confirmação</button>
        ${canAct ? `<button class="btn btn--outline btn--sm" id="sendReminder">Enviar lembrete</button>` : ''}
        <button class="btn btn--danger btn--sm" id="deleteAppt">Excluir</button>
      </div>
    `);

    document.getElementById('editAppt').addEventListener('click', () => { closeModal(); showApptModal(appt); });

    document.getElementById('confirmAppt')?.addEventListener('click', async () => {
      await api(`/appointments/${appt.id}/confirm`, { method: 'POST' });
      closeModal();
      render();
    });

    document.getElementById('completeAppt')?.addEventListener('click', async () => {
      if (!(await askConfirm('Marcar esta consulta como concluída?'))) return;
      await api(`/appointments/${appt.id}/complete`, { method: 'POST' });
      closeModal();
      render();
    });

    document.getElementById('rescheduleAppt')?.addEventListener('click', () => {
      closeModal();
      showRescheduleModal(appt);
    });

    document.getElementById('cancelAppt')?.addEventListener('click', async () => {
      if (!(await askConfirm('Cancelar esta consulta? O registro será mantido para controle.'))) return;
      await api(`/appointments/${appt.id}/cancel`, { method: 'POST' });
      closeModal();
      render();
    });

    document.getElementById('cancelFollowing')?.addEventListener('click', async () => {
      if (!(await askConfirm('Cancelar esta consulta e todas as seguintes desta série? As anteriores permanecem na agenda.'))) return;
      try {
        const result = await api(`/appointments/${appt.id}/cancel-following`, { method: 'POST' });
        closeModal();
        await render();
        notify(result.cancelled === 1
          ? '1 consulta cancelada.'
          : `${result.cancelled} consultas canceladas.`);
      } catch (err) {
        notify(err.message);
      }
    });

    document.getElementById('resendConfirm')?.addEventListener('click', async () => {
      try {
        const result = await api(`/appointments/${appt.id}/resend-confirmation`, { method: 'POST' });
        const emailOk = result.notifications?.email?.sent;
        const mobileOk = result.notifications?.mobile?.sent;
        notify(`Confirmação reenviada.\nE-mail: ${emailOk ? 'enviado' : 'falhou/não enviado'}\nCelular: ${mobileOk ? 'enviado' : 'falhou/não enviado'}`);
      } catch (err) {
        notify(err.message);
      }
    });

    document.getElementById('sendReminder')?.addEventListener('click', async () => {
      try {
        const result = await api(`/appointments/${appt.id}/send-reminder`, { method: 'POST' });
        const emailOk = result.notifications?.email?.sent;
        const mobileOk = result.notifications?.mobile?.sent;
        notify(`Lembrete enviado.\nE-mail: ${emailOk ? 'enviado' : 'falhou/não enviado'}\nCelular: ${mobileOk ? 'enviado' : 'falhou/não enviado'}`);
      } catch (err) {
        notify(err.message);
      }
    });

    document.getElementById('deleteAppt').addEventListener('click', async () => {
      if (!(await askConfirm('Excluir permanentemente esta consulta? Esta ação não pode ser desfeita.', { danger: true }))) return;
      await api(`/appointments/${appt.id}`, { method: 'DELETE' });
      closeModal();
      render();
    });
  }

  function showRescheduleModal(appt) {
    openModal(`
      <h3>Reagendar — ${escapeHtml(appt.patient_name)}</h3>
      <form id="rescheduleForm">
        <div class="field"><label>Nova data *</label><input name="date" type="date" value="${appt.date}" required></div>
        <div class="field"><label>Novo horário *</label>${clockField('start_time', appt.start_time, true)}</div>
        <button type="submit" class="btn btn--primary btn--full">Salvar reagendamento</button>
      </form>
    `);
    document.getElementById('rescheduleForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      try {
        await api(`/appointments/${appt.id}/reschedule`, {
          method: 'POST',
          body: JSON.stringify({
            date: fd.get('date'),
            start_time: fd.get('start_time'),
          }),
        });
        closeModal();
        await render();
      } catch (err) {
        let msg = err.message;
        if (err.suggestions?.length) {
          msg += '\n\nSugestões:\n' + err.suggestions
            .map((s) => `${fmtBR(s.date)} às ${s.start_time}`)
            .join('\n');
        }
        notify(msg);
      }
    });
  }

  /* ---- Appointments list ---- */

  async function renderAppointments() {
    const from = fmtDate(new Date(Date.now() - 30 * 86400000));
    const to = fmtDate(new Date(Date.now() + 370 * 86400000));
    await loadAppointments(from, to);

    const rows = [...state.appointments].sort((a, b) => {
      const d = a.date.localeCompare(b.date);
      return d !== 0 ? d : a.start_time.localeCompare(b.start_time);
    });

    content.innerHTML = `
      <div class="toolbar">
        <h2 style="flex:1;color:var(--purple-dark)">Consultas</h2>
        <button class="btn btn--primary btn--sm" id="btnNewAppt">+ Nova consulta</button>
      </div>
      <div class="card table-wrap">
        ${rows.length ? `<table>
          <thead><tr><th>Ref.</th><th>Data</th><th>Horário</th><th>Paciente</th><th>Atendimento</th><th>Contato</th><th>Serviço</th><th>Status</th><th></th></tr></thead>
          <tbody>${rows.map((a) => `
            <tr class="${a.status === 'cancelled' ? 'row-cancelled' : ''}">
              <td><code>${escapeHtml(a.reference_code || '—')}</code></td>
              <td>${fmtBR(a.date)}${seriesTag(a)}</td>
              <td>${a.start_time}</td>
              <td><button class="btn btn--outline btn--sm" data-view="${a.id}">${escapeHtml(a.patient_name)}</button></td>
              <td><span class="attendance-tag attendance-tag--${a.attendance_type || 'presencial'}">${attendanceLabel(a.attendance_type)}</span></td>
              <td>${escapeHtml(a.patient_phone)}</td>
              <td>${escapeHtml(a.service_name || '—')}</td>
              <td><span class="status status-${a.status}">${statusLabel(a.status)}</span></td>
              <td class="actions">
                <button class="btn btn--outline btn--sm" data-edit="${a.id}">Editar</button>
                ${a.status === 'pending' ? `<button class="btn btn--primary btn--sm" data-confirm="${a.id}">Confirmar</button>` : ''}
                ${a.status !== 'cancelled' && a.status !== 'completed' ? `<button class="btn btn--outline btn--sm" data-complete="${a.id}">Concluir</button>` : ''}
                ${a.status !== 'cancelled' ? `<button class="btn btn--outline btn--sm btn--warn" data-cancel="${a.id}">Cancelar</button>` : ''}
                <button class="btn btn--danger btn--sm" data-delete="${a.id}">Excluir</button>
              </td>
            </tr>
          `).join('')}</tbody>
        </table>` : '<div class="empty">Nenhuma consulta encontrada</div>'}
      </div>
    `;

    document.getElementById('btnNewAppt').addEventListener('click', () => showApptModal());
    content.querySelectorAll('[data-view]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const a = state.appointments.find((x) => x.id === Number(btn.dataset.view));
        if (a) showApptDetail(a);
      });
    });
    content.querySelectorAll('[data-edit]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const a = state.appointments.find((x) => x.id === Number(btn.dataset.edit));
        showApptModal(a);
      });
    });
    content.querySelectorAll('[data-confirm]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        await api(`/appointments/${btn.dataset.confirm}/confirm`, { method: 'POST' });
        renderAppointments();
      });
    });
    content.querySelectorAll('[data-complete]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        if (!(await askConfirm('Marcar esta consulta como concluída?'))) return;
        await api(`/appointments/${btn.dataset.complete}/complete`, { method: 'POST' });
        renderAppointments();
      });
    });
    content.querySelectorAll('[data-cancel]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        if (!(await askConfirm('Cancelar esta consulta? O registro será mantido para controle de pagamentos.'))) return;
        await api(`/appointments/${btn.dataset.cancel}/cancel`, { method: 'POST' });
        renderAppointments();
      });
    });
    content.querySelectorAll('[data-delete]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        if (!(await askConfirm('Excluir permanentemente esta consulta? Esta ação não pode ser desfeita.', { danger: true }))) return;
        await api(`/appointments/${btn.dataset.delete}`, { method: 'DELETE' });
        renderAppointments();
      });
    });
  }

  /* ---- Waiting list ---- */

  async function renderWaiting() {
    state.waitingList = await api('/waiting-list');

    content.innerHTML = `
      <div class="toolbar"><h2 style="color:var(--purple-dark)">Lista de espera</h2></div>
      <div class="card table-wrap">
        ${state.waitingList.length ? `<table>
          <thead><tr><th>Nome</th><th>Contato</th><th>Preferência</th><th>Obs.</th><th>Status</th><th></th></tr></thead>
          <tbody>${state.waitingList.map((w) => `
            <tr>
              <td>${w.name}</td>
              <td>${w.phone}${w.email ? '<br><small>' + w.email + '</small>' : ''}</td>
              <td>${[w.preferred_day, w.preferred_time].filter(Boolean).join(' · ') || '—'}</td>
              <td>${w.note || '—'}</td>
              <td><span class="status status-${w.status}">${statusLabel(w.status)}</span></td>
              <td>
                <select data-wl="${w.id}" class="wl-status">
                  ${['waiting','contacted','scheduled','cancelled'].map((s) =>
                    `<option value="${s}" ${w.status === s ? 'selected' : ''}>${statusLabel(s)}</option>`
                  ).join('')}
                </select>
              </td>
            </tr>
          `).join('')}</tbody>
        </table>` : '<div class="empty">Nenhuma solicitação na lista de espera</div>'}
      </div>
    `;

    content.querySelectorAll('.wl-status').forEach((sel) => {
      sel.addEventListener('change', async () => {
        await api(`/waiting-list/${sel.dataset.wl}`, {
          method: 'PUT',
          body: JSON.stringify({ status: sel.value }),
        });
      });
    });
  }

  /* ---- Settings ---- */

  async function renderSettings() {
    const [hours, breaks, unavail, blocked] = await Promise.all([
      api('/working-hours'),
      api('/breaks'),
      api('/unavailable-dates'),
      api('/blocked-slots'),
    ]);

    content.innerHTML = `
      <h2 style="color:var(--purple-dark);margin-bottom:20px">Configurações</h2>
      <div class="settings-grid">
        <div class="card">
          <h2>Sessão</h2>
          <form id="settingsForm">
            <div class="field"><label>Duração (min)</label><input name="session_duration_minutes" type="number" value="${state.settings.session_duration_minutes}"></div>
            <div class="field"><label>Intervalo entre sessões (min)</label><input name="buffer_minutes" type="number" value="${state.settings.buffer_minutes}"></div>
            <div class="field"><label>E-mail para notificações</label><input name="notify_email" type="email" value="${state.settings.notify_email || ''}"></div>
            <button type="submit" class="btn btn--primary">Salvar</button>
          </form>
        </div>
        <div class="card">
          <h2>Horários de trabalho</h2>
          <form id="hoursForm">
            ${hours.map((h) => `
              <div class="wh-row">
                <span>${DAY_FULL[h.day_of_week]}</span>
                ${clockField(`start_${h.day_of_week}`, h.start_time)}
                ${clockField(`end_${h.day_of_week}`, h.end_time)}
                <label><input type="checkbox" name="enabled_${h.day_of_week}" ${h.enabled ? 'checked' : ''}></label>
              </div>
            `).join('')}
            <button type="submit" class="btn btn--primary" style="margin-top:12px">Salvar horários</button>
          </form>
        </div>
      </div>

      <div class="settings-grid">
        <div class="card">
          <h2>Pausas / intervalos</h2>
          <form id="breakForm">
            <div class="field"><label>Dia (opcional)</label>
              <select name="day_of_week"><option value="">Todos os dias</option>
                ${DAY_FULL.map((d, i) => `<option value="${i}">${d}</option>`).join('')}
              </select>
            </div>
            <div class="field"><label>Início</label>${clockField('start_time', '', true)}</div>
            <div class="field"><label>Fim</label>${clockField('end_time', '', true)}</div>
            <button type="submit" class="btn btn--primary btn--sm">Adicionar pausa</button>
          </form>
          ${breaks.length ? `<ul style="margin-top:16px;font-size:0.85rem">${breaks.map((b) => `
            <li style="display:flex;justify-content:space-between;padding:6px 0;border-bottom:1px solid var(--border)">
              ${b.day_of_week != null ? DAY_FULL[b.day_of_week] : 'Todos'}: ${b.start_time}–${b.end_time}
              <button class="btn btn--danger btn--sm" data-del-break="${b.id}">×</button>
            </li>
          `).join('')}</ul>` : ''}
        </div>
        <div class="card">
          <h2>Datas indisponíveis</h2>
          <form id="unavailForm">
            <div class="field"><label>Data</label><input name="date" type="date" required></div>
            <div class="field"><label>Motivo</label><input name="reason" placeholder="Férias, feriado..."></div>
            <button type="submit" class="btn btn--primary btn--sm">Bloquear data</button>
          </form>
          ${unavail.length ? `<ul style="margin-top:16px;font-size:0.85rem">${unavail.map((u) => `
            <li style="display:flex;justify-content:space-between;padding:6px 0;border-bottom:1px solid var(--border)">
              ${fmtBR(u.date)} ${u.reason ? '— ' + u.reason : ''}
              <button class="btn btn--danger btn--sm" data-del-unavail="${u.id}">×</button>
            </li>
          `).join('')}</ul>` : ''}
        </div>
      </div>

      <div class="card">
        <h2>Bloquear horário específico</h2>
        <p class="block-form__hint">Informe início e fim. Nesse intervalo a cliente não consegue marcar consulta.</p>
        <form id="blockForm" class="block-form">
          <div class="block-form__when">
            <div class="field"><label>Data</label><input name="date" type="date" required></div>
            <div class="field"><label>Início</label>${clockField('start_time', '', true)}</div>
            <div class="field"><label>Fim</label>${clockField('end_time', '', true)}</div>
            <div class="field"><label>Motivo</label><input name="reason" placeholder="Reunião, compromisso..."></div>
          </div>
          <div class="block-form__repeat">
            <div class="field">
              <label>Repetir</label>
              <select name="recurrence">
                <option value="">Não se repete</option>
                <option value="weekly">Semanal</option>
                <option value="biweekly">Quinzenal</option>
                <option value="monthly">Mensal</option>
              </select>
            </div>
            <div class="field" id="blockUntilField" hidden>
              <label>Até</label>
              <input name="recurrence_until" type="date">
            </div>
            <button type="submit" class="btn btn--primary btn--sm">Bloquear</button>
          </div>
          <p class="field-hint block-form__preview" id="blockRecurrencePreview" hidden></p>
        </form>
        ${blocked.length ? `<ul class="block-list">${blocked.slice(0, 20).map((b) => `
          <li class="block-list__item">
            <span>${fmtBR(b.date)} ${String(b.start_time).slice(0, 5)}${b.end_time ? '–' + String(b.end_time).slice(0, 5) : ''} ${b.reason ? '— ' + escapeHtml(b.reason) : ''} ${seriesTag(b)}</span>
            <span class="block-list__actions">
              ${b.series_id ? `<button type="button" class="btn btn--outline btn--sm btn--warn" data-del-block-following="${b.id}">esta e as seguintes</button>` : ''}
              <button type="button" class="btn btn--danger btn--sm" data-del-block="${b.id}">×</button>
            </span>
          </li>
        `).join('')}</ul>` : ''}
      </div>
    `;

    bindClockFields(content);

    document.getElementById('settingsForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      state.settings = await api('/settings', {
        method: 'PUT',
        body: JSON.stringify({
          session_duration_minutes: Number(fd.get('session_duration_minutes')),
          buffer_minutes: Number(fd.get('buffer_minutes')),
          notify_email: fd.get('notify_email'),
        }),
      });
      notify('Salvo!');
    });

    document.getElementById('hoursForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const hoursData = DAY_FULL.map((_, i) => ({
        day_of_week: i,
        start_time: fd.get(`start_${i}`),
        end_time: fd.get(`end_${i}`),
        enabled: fd.has(`enabled_${i}`),
      }));
      await api('/working-hours', { method: 'PUT', body: JSON.stringify({ hours: hoursData }) });
      notify('Horários salvos!');
    });

    document.getElementById('breakForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const body = {
        start_time: fd.get('start_time'),
        end_time: fd.get('end_time'),
      };
      const day = fd.get('day_of_week');
      if (day !== '') body.day_of_week = Number(day);
      await api('/breaks', { method: 'POST', body: JSON.stringify(body) });
      renderSettings();
    });

    document.getElementById('unavailForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      await api('/unavailable-dates', { method: 'POST', body: JSON.stringify(Object.fromEntries(fd)) });
      renderSettings();
    });

    applyScheduleBounds(content);
    const blockForm = document.getElementById('blockForm');
    bindBlockRecurrence(blockForm);
    blockForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const body = Object.fromEntries(fd);
      const start = String(body.start_time || '');
      const end = String(body.end_time || '');
      if (!end || end <= start) {
        notify('O fim precisa ser depois do início.');
        return;
      }
      if (!body.recurrence) {
        delete body.recurrence;
        delete body.recurrence_until;
      } else {
        let dates;
        try {
          dates = expandSeriesDates(body.date, body.recurrence, body.recurrence_until);
        } catch (err) {
          notify(BLOCK_SERIES_ERRORS[err.code] || 'Não foi possível calcular a repetição.');
          return;
        }
        if (dates.length > 1) {
          const ok = await askConfirm(
            `Bloquear ${dates.length} horários, ${seriesPhrase(body.recurrence, body.date)}, até ${fmtBR(dates[dates.length - 1])}? Os dias que já tiverem bloqueio nesse início serão pulados.`
          );
          if (!ok) return;
        }
      }
      try {
        const saved = await api('/blocked-slots', { method: 'POST', body: JSON.stringify(body) });
        const skipped = saved.series?.skipped || [];
        const kept = Number(saved.existing_appointments) || 0;
        if (saved.series && (saved.series.created_count > 1 || skipped.length)) {
          const count = saved.series.created_count;
          let msg = count === 1
            ? '1 horário bloqueado.'
            : `${count} horários bloqueados. A cliente não consegue marcar nesses intervalos.`;
          if (skipped.length) {
            msg += `\nNão bloqueados, início já ocupado:\n${skipped.map((item) => fmtBR(item.date)).join('\n')}`;
          }
          if (kept) {
            msg += `\n${kept} consulta(s) já marcada(s) nesses intervalos continua(m) na agenda.`;
          }
          notify(msg);
        } else {
          notify(kept
            ? `Horário bloqueado. ${kept} consulta(s) já marcada(s) nesse intervalo continua(m) na agenda.`
            : 'Horário bloqueado. A cliente não consegue agendar nesse intervalo.');
        }
        renderSettings();
      } catch (err) {
        notify(err.message || 'Não foi possível bloquear o horário.');
      }
    });

    content.querySelectorAll('[data-del-break]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        await api(`/breaks/${btn.dataset.delBreak}`, { method: 'DELETE' });
        renderSettings();
      });
    });
    content.querySelectorAll('[data-del-unavail]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        await api(`/unavailable-dates/${btn.dataset.delUnavail}`, { method: 'DELETE' });
        renderSettings();
      });
    });
    content.querySelectorAll('[data-del-block]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        await api(`/blocked-slots/${btn.dataset.delBlock}`, { method: 'DELETE' });
        renderSettings();
      });
    });
    content.querySelectorAll('[data-del-block-following]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const ok = await askConfirm(
          'Excluir este bloqueio e todos os seguintes desta série? Os anteriores permanecem.',
          { danger: true }
        );
        if (!ok) return;
        await api(`/blocked-slots/${btn.dataset.delBlockFollowing}/delete-following`, { method: 'POST' });
        renderSettings();
      });
    });
  }

  function bindBlockRecurrence(form) {
    const dateInput = form.querySelector('[name="date"]');
    const select = form.querySelector('[name="recurrence"]');
    const untilWrap = form.querySelector('#blockUntilField');
    const untilInput = form.querySelector('[name="recurrence_until"]');
    const preview = form.querySelector('#blockRecurrencePreview');
    if (!select || !untilWrap) return;
    let untilTouched = false;

    const refresh = () => {
      const start = readScheduleDate(dateInput);
      const frequency = select.value;
      const day = start ? weekdayName(start) : '…';
      const monthDay = start ? Number(start.slice(8, 10)) : '…';
      select.options[1].textContent = `Semanal: cada ${day}`;
      select.options[2].textContent = `Quinzenal: a cada duas semanas, cada ${day}`;
      select.options[3].textContent = `Mensal: todo dia ${monthDay}`;
      const repeating = frequency === 'weekly' || frequency === 'biweekly' || frequency === 'monthly';
      untilWrap.hidden = !repeating;
      untilInput.required = repeating;
      untilInput.min = start || scheduleBounds.min;
      untilInput.max = scheduleBounds.max;
      if (!repeating) {
        preview.hidden = true;
        preview.textContent = '';
        return;
      }
      let until = readScheduleDate(untilInput);
      if (start && (!untilTouched || !until || until < start)) {
        const suggested = addIsoDays(start, 84);
        untilInput.value = suggested > scheduleBounds.max ? scheduleBounds.max : suggested;
        untilTouched = false;
        until = untilInput.value;
      }
      if (!start || !until) {
        preview.hidden = false;
        preview.textContent = start
          ? yearRangeMessage()
          : `Informe a data. O ano pode ir de ${scheduleBounds.min.slice(0, 4)} até ${scheduleBounds.max.slice(0, 4)}.`;
        return;
      }
      try {
        const dates = expandSeriesDates(start, frequency, until);
        const noun = dates.length === 1 ? 'bloqueio' : 'bloqueios';
        preview.hidden = false;
        preview.textContent = `${dates.length} ${noun}, ${seriesPhrase(frequency, start)}, até ${fmtBR(dates[dates.length - 1])}. A cliente não consegue marcar nesses horários.`;
      } catch (err) {
        preview.hidden = false;
        preview.textContent = BLOCK_SERIES_ERRORS[err.code] || 'Não foi possível calcular a repetição.';
      }
    };

    select.addEventListener('change', refresh);
    dateInput.addEventListener('change', refresh);
    untilInput.addEventListener('change', () => {
      untilTouched = true;
      refresh();
    });
    refresh();
  }

  /* ---- Navigation ---- */

  async function render() {
    if (state.view === 'calendar') await renderCalendar();
    else if (state.view === 'appointments') await renderAppointments();
    else if (state.view === 'waiting') await renderWaiting();
    else if (state.view === 'settings') await renderSettings();
  }

  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.nav-item').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      state.view = btn.dataset.view;
      document.getElementById('sidebar').classList.remove('open');
      render();
    });
  });

  btnLock.addEventListener('click', async () => {
    const locked = state.settings?.schedule_locked;
    const msg = locked
      ? 'Abrir agenda para novos agendamentos?'
      : 'Fechar agenda? Visitantes verão apenas a lista de espera.';
    if (!(await askConfirm(msg))) return;
    if (locked) await api('/schedule/unlock', { method: 'POST' });
    else await api('/schedule/lock', { method: 'POST' });
    await loadSettings();
  });

  document.getElementById('btnLogout').addEventListener('click', async () => {
    await api('/logout', { method: 'POST' });
    window.location.href = '/admin/login';
  });

  document.getElementById('menuBtn').addEventListener('click', () => {
    document.getElementById('sidebar').classList.toggle('open');
  });

  function connectLiveSync() {
    if (state.eventSource) {
      try { state.eventSource.close(); } catch { /* ignore */ }
    }

    const es = new EventSource('/api/admin/events', { withCredentials: true });
    state.eventSource = es;

    es.addEventListener('connected', () => {
      state.syncConnected = true;
      updateSyncIndicator();
    });

    es.addEventListener('appointment', () => {
      if (state.view === 'calendar' || state.view === 'appointments') {
        clearTimeout(state.syncTimer);
        state.syncTimer = setTimeout(() => {
          render().catch(() => {});
        }, 250);
      }
    });

    es.onerror = () => {
      state.syncConnected = false;
      updateSyncIndicator();
    };
  }

  function updateSyncIndicator() {
    const dot = content?.querySelector('.sync-dot');
    if (!dot) return;
    dot.classList.toggle('live', state.syncConnected);
    dot.classList.toggle('reconnecting', !state.syncConnected);
    const label = dot.parentElement;
    if (label && label.childNodes.length) {
      // keep text node after the dot
      const text = [...label.childNodes].find((n) => n.nodeType === Node.TEXT_NODE);
      if (text) text.textContent = state.syncConnected ? 'Ao vivo' : 'Reconectando…';
    }
  }

  async function init() {
    try {
      const me = await api('/me');
      document.getElementById('adminUser').textContent = me.username;
      state.services = await api('/services');
      await loadSettings();
      connectLiveSync();
      render();
    } catch {
      window.location.href = '/admin/login';
    }
  }

  init();
})();
