// Department station: lend, transfer and return terminals, and see the department's own terminals.
(() => {
  'use strict';

  const db = window.TMS_DB;
  const POLL_MS = 30 * 1000;
  const $ = (sel) => document.querySelector(sel);

  let state = { meds: [], history: [], inventory: [], employees: [] };
  let loaded = false;
  let busy = false; // a save is in progress
  let reloadPending = false; // a new app version is waiting for the form to be empty

  const session = db.getSession() || {};
  const myDeptId = session.id || '';

  // ---------- Elements ----------
  const historyList = $('#historyList');
  const emptyHistory = $('#emptyHistory');

  const signScreen = $('#signScreen');
  const signTitle = $('#signTitle');
  const signInstruction = $('#signInstruction');
  const signDateTime = $('#signDateTime');
  const signIssuer = $('#signIssuer');
  const signFromDeptRow = $('#signFromDeptRow');
  const signFromDept = $('#signFromDept');
  const signToDeptRow = $('#signToDeptRow');
  const signToDept = $('#signToDept');
  const signStatus = $('#signStatus');
  const signBackBtn = $('#signBackBtn');
  const issueSerial = $('#issueSerial');
  const issueError = $('#issueError');
  const receiverFields = $('#receiverFields');
  const recvDept = $('#recvDept');
  const recvName = $('#recvName');
  const recvPhone = $('#recvPhone');
  const scanConfirmBtn = $('#scanConfirmBtn');

  // ---------- Helpers ----------
  function formatDateTime(ts) {
    const d = new Date(ts);
    const date = d.toLocaleDateString('he-IL', { day: '2-digit', month: '2-digit', year: 'numeric' });
    const time = d.toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit' });
    return `${date} בשעה ${time}`;
  }

  function departmentLabel(dept) {
    return dept && dept.name ? dept.name : 'מחלקה לא מזוהה';
  }

  function receiverText(r) {
    return r && r.name ? `מקבל: ${r.name}${r.phone ? ` · טל' ${r.phone}` : ''}` : '';
  }

  // "בבית · ליקוט" or "הושאל · קבלה"
  function statusText(item) {
    return item.lent ? `הושאל · ${departmentLabel(item.holder)}` : `בבית · ${departmentLabel(item.home)}`;
  }

  function buildTerminalIconSVG() {
    return `<svg viewBox="0 0 48 48" xmlns="http://www.w3.org/2000/svg">
      <rect x="12" y="4" width="24" height="40" rx="4" fill="#dce3e9" stroke="#2b3944" stroke-width="1.6"/>
      <rect x="16" y="9" width="16" height="11" rx="1.5" fill="#3c4d5c"/>
      <rect x="16" y="24" width="4.5" height="4" rx="1" fill="#a9b8c4"/>
      <rect x="21.75" y="24" width="4.5" height="4" rx="1" fill="#a9b8c4"/>
      <rect x="27.5" y="24" width="4.5" height="4" rx="1" fill="#a9b8c4"/>
      <rect x="16" y="30" width="4.5" height="4" rx="1" fill="#a9b8c4"/>
      <rect x="21.75" y="30" width="4.5" height="4" rx="1" fill="#a9b8c4"/>
      <rect x="27.5" y="30" width="4.5" height="4" rx="1" fill="#a9b8c4"/>
      <rect x="16" y="36" width="16" height="4" rx="1" fill="#8fa3b3"/>
    </svg>`;
  }

  // ---------- Data ----------
  async function refresh() {
    if (busy) return;
    try {
      state = await db.load();
      loaded = true;
      render();
      if (!recvDept.value) fillDeptSelect();
      if (issueSerial.value) resolveSerial();
    } catch (err) {
      $('#deptLoading').textContent = err.message;
      $('#deptLoading').classList.remove('hidden');
    }
  }

  // ---------- Tabs ----------
  function showTab(name) {
    document.querySelectorAll('.tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === name));
    document.querySelectorAll('.tab-panel').forEach((p) => p.classList.toggle('active', p.id === 'tab-' + name));
  }
  document.querySelectorAll('.tab').forEach((btn) => {
    btn.addEventListener('click', () => showTab(btn.dataset.tab));
  });

  // ---------- Render ----------
  function render() {
    renderDept();
    renderHistory();
  }

  function card({ serial, chip, chipOut, lines, actions }) {
    const li = document.createElement('li');
    li.className = 'med-card';
    const header = document.createElement('div');
    header.className = 'med-header';
    const headerLeft = document.createElement('div');
    headerLeft.className = 'med-header-left';
    const icon = document.createElement('div');
    icon.className = 'med-icon';
    icon.innerHTML = buildTerminalIconSVG();
    const info = document.createElement('div');
    info.className = 'terminal-info';
    const name = document.createElement('h3');
    name.className = 'med-name';
    name.textContent = serial;
    info.append(name);
    lines.forEach(([text, cls]) => {
      if (!text) return;
      const s = document.createElement('span');
      s.className = 'terminal-sub' + (cls ? ' ' + cls : '');
      s.textContent = text;
      info.append(s);
    });
    headerLeft.append(icon, info);
    const status = document.createElement('span');
    status.className = 'status-chip' + (chipOut ? ' out' : '');
    status.textContent = chip;
    header.append(headerLeft, status);
    li.append(header);
    if (actions.length) {
      const bar = document.createElement('div');
      bar.className = 'med-actions';
      actions.forEach(([label, fn]) => {
        const b = document.createElement('button');
        b.className = 'took-btn';
        b.type = 'button';
        b.textContent = label;
        b.addEventListener('click', fn);
        bar.append(b);
      });
      li.append(bar);
    }
    return li;
  }

  function sinceText(serial) {
    const med = state.meds.find((m) => m.name === serial);
    if (!med) return '';
    const at = med.transferredAt || med.createdAt;
    return `${med.transferredAt ? 'הועבר' : 'הושאל'} ${formatDateTime(at)}`;
  }

  function renderDept() {
    $('#deptTitle').textContent = session.name ? `מחלקת ${session.name.replace(/^מחלקת\s+/, '')}` : 'המחלקה שלי';
    $('#deptLoading').classList.toggle('hidden', loaded);

    const own = state.inventory.filter((t) => t.home && t.home.id === myDeptId)
      .sort((a, b) => (a.lent === b.lent ? a.serial.localeCompare(b.serial) : a.lent ? 1 : -1));
    const borrowed = state.inventory.filter((t) => t.lent && t.holder && t.holder.id === myDeptId)
      .sort((a, b) => a.serial.localeCompare(b.serial));

    $('#statHome').textContent = own.filter((t) => !t.lent).length;
    $('#statLentOut').textContent = own.filter((t) => t.lent).length;
    $('#statBorrowed').textContent = borrowed.length;

    const ownList = $('#ownList');
    ownList.innerHTML = '';
    own.forEach((t) => {
      ownList.append(card({
        serial: t.serial,
        chip: t.lent ? 'הושאל' : 'בבית',
        chipOut: t.lent,
        lines: t.lent
          ? [[`אצל ${departmentLabel(t.holder)}`, 'terminal-emp'], [sinceText(t.serial)], [receiverText(t.receiver)]]
          : [['במחלקה']],
        actions: t.lent ? [['החזרה הביתה', () => openForm('return', t.serial)]] : [],
      }));
    });
    $('#emptyOwn').classList.toggle('hidden', !loaded || own.length > 0);

    const borrowedList = $('#borrowedList');
    borrowedList.innerHTML = '';
    borrowed.forEach((t) => {
      borrowedList.append(card({
        serial: t.serial,
        chip: 'הושאל אלינו',
        chipOut: true,
        lines: [[`שייך ל${departmentLabel(t.home)}`, 'terminal-emp'], [sinceText(t.serial)], [receiverText(t.receiver)]],
        actions: [['החזרה', () => openForm('return', t.serial)], ['העברה', () => openForm('transfer', t.serial)]],
      }));
    });
    $('#emptyBorrowed').classList.toggle('hidden', !loaded || borrowed.length > 0);
  }

  // Movements that involve this department
  function renderHistory() {
    historyList.innerHTML = '';
    const mine = state.history.filter((h) =>
      [h.fromEmployee, h.toEmployee].some((d) => d && d.id === myDeptId));
    emptyHistory.classList.toggle('hidden', mine.length > 0);

    [...mine].sort((a, b) => b.takenAt - a.takenAt).forEach((entry) => {
      const li = document.createElement('li');
      li.className = 'history-item';
      const left = document.createElement('div');
      left.className = 'history-left';
      const icon = document.createElement('div');
      icon.className = 'history-icon';
      icon.innerHTML = buildTerminalIconSVG();
      const info = document.createElement('div');
      info.className = 'history-info';
      const name = document.createElement('span');
      name.className = 'history-name';
      name.textContent = `${entry.name} · ${entry.action === 'נלקח' ? 'הושאל' : entry.action}`;
      info.append(name);
      const line = (text) => {
        if (!text) return;
        const s = document.createElement('span');
        s.className = 'history-time';
        s.textContent = text;
        info.append(s);
      };
      line(`מ${departmentLabel(entry.fromEmployee)} אל ${departmentLabel(entry.toEmployee)}`);
      line(receiverText(entry.receiver));
      line(formatDateTime(entry.takenAt));
      left.append(icon, info);
      li.append(left);
      historyList.append(li);
    });
  }

  // ---------- Lend / transfer / return form ----------
  let scanMode = 'take'; // 'take' (lend) | 'transfer' | 'return'
  let issueClockTimer = null;
  let deptOptions = [];

  const MODE_TEXT = {
    take: {
      title: 'השאלת מסופון',
      instruction: 'אני מאשר/ת בחתימתי כי קיבלתי את המסופון לידיי ואני אחראי/ת עליו עד להחזרתו.',
      button: 'אישור השאלה',
    },
    transfer: {
      title: 'העברת מסופון בין מחלקות',
      instruction: 'אני מאשר/ת בחתימתי את קבלת המסופון בהעברה ממחלקה אחרת, ומרגע זה הוא באחריותי עד להחזרתו.',
      button: 'אישור העברה',
    },
    return: {
      title: 'החזרת מסופון למחלקת הבית',
      instruction: 'אני מאשר/ת בחתימתי כי החזרתי את המסופון ומרגע זה הוא אינו באחריותי.',
      button: 'אישור החזרה',
    },
  };

  function fillDeptSelect() {
    deptOptions = state.employees.filter((e) => e.active !== false);
    const keep = recvDept.value;
    recvDept.innerHTML = '';
    const placeholder = document.createElement('option');
    placeholder.value = '';
    placeholder.textContent = deptOptions.length ? 'בחר מחלקה…' : 'אין מחלקות במערכת';
    recvDept.append(placeholder);
    deptOptions.forEach((d) => {
      const opt = document.createElement('option');
      opt.value = d.id;
      opt.textContent = d.name || `קוד ${d.code}`;
      recvDept.append(opt);
    });
    if (deptOptions.some((d) => d.id === keep)) recvDept.value = keep;
  }

  function selectedDept() {
    return deptOptions.find((d) => d.id === recvDept.value) || null;
  }

  function showIssueError(text) {
    issueError.textContent = text;
    issueError.classList.remove('hidden');
  }

  function hideIssueError() {
    issueError.classList.add('hidden');
  }

  // Checks the typed number against the current mode and shows the terminal's status
  function resolveSerial() {
    const serial = db.normalizeSerial(issueSerial.value);
    const setStatus = (text) => { signStatus.textContent = text; };
    signFromDept.textContent = '—';
    signToDept.textContent = '—';
    if (!serial) {
      setStatus('—');
      return { ok: false, serial };
    }
    if (!db.isValidSerial(serial)) {
      setStatus('—');
      return { ok: false, serial, error: 'יש להקליד 3 ספרות של מספר המסופון, למשל 692' };
    }
    const item = state.inventory.find((t) => t.serial === serial);
    if (!item) {
      setStatus('לא רשום במלאי');
      return { ok: false, serial, error: `${serial} אינו רשום במלאי – בדוק את המספר` };
    }
    setStatus(statusText(item));
    if (scanMode === 'take') {
      if (item.lent) {
        return { ok: false, serial, item, error: `${serial} כבר מושאל ל${departmentLabel(item.holder)} – יש להשתמש בהעברה` };
      }
      setStatus(`${statusText(item)} · זמין להשאלה ✓`);
      return { ok: true, serial, item };
    }
    // transfer / return: the terminal must be lent out
    if (!item.lent) {
      return {
        ok: false, serial, item,
        error: `${serial} נמצא בבית ב${departmentLabel(item.home)} – ${scanMode === 'transfer' ? 'יש להשתמש בהשאלה' : 'אין מה להחזיר'}`,
      };
    }
    signFromDept.textContent = departmentLabel(item.holder);
    signToDept.textContent = departmentLabel(item.home);
    return { ok: true, serial, item };
  }

  function setMode(mode) {
    scanMode = MODE_TEXT[mode] ? mode : 'take';
    document.querySelectorAll('.mode-picker .role-option').forEach((b) => {
      const on = b.dataset.mode === scanMode;
      b.classList.toggle('selected', on);
      b.setAttribute('aria-pressed', on);
    });
    const t = MODE_TEXT[scanMode];
    signTitle.textContent = t.title;
    signInstruction.textContent = t.instruction;
    scanConfirmBtn.textContent = t.button;
    signFromDeptRow.classList.toggle('hidden', scanMode === 'take');
    signToDeptRow.classList.toggle('hidden', scanMode !== 'return');
    receiverFields.classList.toggle('hidden', scanMode === 'return');
  }

  // Opens the form in a mode, optionally with a terminal number already filled in
  function openForm(mode, serial) {
    setMode(mode);
    signBackBtn.textContent = 'ניקוי';
    signIssuer.textContent = session.name || '—';
    const tick = () => { signDateTime.textContent = formatDateTime(Date.now()); };
    tick();
    clearInterval(issueClockTimer);
    issueClockTimer = setInterval(tick, 30 * 1000);

    issueSerial.value = serial ? serial.replace(/^RF/, '') : '';
    fillDeptSelect();
    recvDept.value = '';
    recvName.value = '';
    recvPhone.value = '';
    hideIssueError();
    resolveSerial();
    showTab('meds');
    if (serial) signScreen.scrollIntoView({ behavior: 'smooth', block: 'start' });
    requestAnimationFrame(() => {
      resizeSignaturePad();
      clearSignature();
      if (!serial) issueSerial.focus({ preventScroll: true });
      else if (scanMode !== 'return') recvName.focus({ preventScroll: true });
    });
  }

  document.querySelectorAll('.mode-picker .role-option').forEach((b) => {
    b.addEventListener('click', () => {
      setMode(b.dataset.mode);
      hideIssueError();
      const r = resolveSerial();
      if (issueSerial.value && !r.ok && r.error) showIssueError(r.error);
      updateConfirmState();
    });
  });

  function updateConfirmState() {
    const receiverOk = scanMode === 'return' || (recvName.value.trim() && selectedDept());
    scanConfirmBtn.disabled = busy || !(hasSignature && receiverOk && resolveSerial().ok);
  }

  recvName.addEventListener('input', updateConfirmState);
  recvPhone.addEventListener('input', updateConfirmState);
  recvDept.addEventListener('change', updateConfirmState);
  issueSerial.addEventListener('input', () => {
    // RF is shown in front of the field – keep only the digits (also when "RF692" is pasted)
    const digits = issueSerial.value.replace(/^\s*rf/i, '').replace(/\D/g, '').slice(0, 3);
    if (digits !== issueSerial.value) issueSerial.value = digits;
    hideIssueError();
    updateConfirmState();
  });
  issueSerial.addEventListener('blur', () => {
    const r = resolveSerial();
    if (!r.ok && r.error) showIssueError(r.error);
  });
  // Enter after typing the number: check it and move on
  issueSerial.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const r = resolveSerial();
    updateConfirmState();
    if (!r.ok) {
      if (r.error) showIssueError(r.error);
      return;
    }
    if (scanMode !== 'return') recvName.focus();
  });

  function resetForm() {
    openForm(scanMode);
    if (reloadPending) location.reload();
  }
  signBackBtn.addEventListener('click', resetForm);

  scanConfirmBtn.addEventListener('click', async () => {
    if (busy || !hasSignature) return;
    const resolved = resolveSerial();
    if (!resolved.ok) {
      showIssueError(resolved.error || 'יש להקליד מספר מסופון');
      return;
    }
    const dept = selectedDept();
    if (scanMode !== 'return') {
      if (!dept) { showIssueError('יש לבחור מחלקה מקבלת'); return; }
      const item = resolved.item;
      if (scanMode === 'take' && item.home && item.home.id === dept.id) {
        showIssueError(`${resolved.serial} כבר בבית ב${dept.name} – בחר מחלקה אחרת`);
        return;
      }
      if (scanMode === 'transfer' && item.holder && item.holder.id === dept.id) {
        showIssueError('המסופון כבר נמצא במחלקה שנבחרה');
        return;
      }
    }

    const params = { serial: resolved.serial, signature: exportSignature() };
    if (scanMode !== 'return') {
      params.toDeptId = dept.id;
      params.receiverName = recvName.value.trim();
      params.receiverPhone = recvPhone.value.trim();
    }

    busy = true;
    const label = scanConfirmBtn.textContent;
    scanConfirmBtn.textContent = 'שומר…';
    scanConfirmBtn.disabled = true;
    hideIssueError();
    try {
      if (scanMode === 'return') await db.returnDevice(params);
      else if (scanMode === 'transfer') await db.transfer(params);
      else await db.issue(params);
      busy = false;
      scanConfirmBtn.textContent = label;
      await refresh();
      resetForm();
    } catch (err) {
      busy = false;
      scanConfirmBtn.textContent = label;
      showIssueError(err.message);
      updateConfirmState();
    }
  });

  // ---------- Signature pad ----------
  const signaturePad = $('#signaturePad');
  const sigCtx = signaturePad.getContext('2d');
  let hasSignature = false;
  let sigDrawing = false;

  function resizeSignaturePad() {
    const ratio = window.devicePixelRatio || 1;
    const w = signaturePad.clientWidth;
    const h = signaturePad.clientHeight;
    if (!w || !h) return;
    signaturePad.width = w * ratio;
    signaturePad.height = h * ratio;
    sigCtx.setTransform(ratio, 0, 0, ratio, 0, 0);
    sigCtx.lineWidth = 2.2;
    sigCtx.lineCap = 'round';
    sigCtx.lineJoin = 'round';
    sigCtx.strokeStyle = '#1e293b';
  }

  function clearSignature() {
    sigCtx.save();
    sigCtx.setTransform(1, 0, 0, 1, 0, 0);
    sigCtx.clearRect(0, 0, signaturePad.width, signaturePad.height);
    sigCtx.restore();
    hasSignature = false;
    updateConfirmState();
  }

  // A small JPEG on white (a few KB) instead of a full-resolution PNG
  function exportSignature() {
    try {
      const maxW = 480;
      const scale = Math.min(1, maxW / signaturePad.width);
      const out = document.createElement('canvas');
      out.width = Math.round(signaturePad.width * scale);
      out.height = Math.round(signaturePad.height * scale);
      const ctx = out.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, out.width, out.height);
      ctx.drawImage(signaturePad, 0, 0, out.width, out.height);
      return out.toDataURL('image/jpeg', 0.7);
    } catch {
      return '';
    }
  }

  function sigPos(e) {
    const rect = signaturePad.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  }

  signaturePad.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    sigDrawing = true;
    try { signaturePad.setPointerCapture(e.pointerId); } catch {}
    const p = sigPos(e);
    sigCtx.beginPath();
    sigCtx.moveTo(p.x, p.y);
    sigCtx.lineTo(p.x + 0.1, p.y + 0.1);
    sigCtx.stroke();
    hasSignature = true;
    updateConfirmState();
  });
  signaturePad.addEventListener('pointermove', (e) => {
    if (!sigDrawing) return;
    const p = sigPos(e);
    sigCtx.lineTo(p.x, p.y);
    sigCtx.stroke();
  });
  ['pointerup', 'pointercancel', 'pointerleave'].forEach((ev) => {
    signaturePad.addEventListener(ev, () => { sigDrawing = false; });
  });
  $('#clearSignatureBtn').addEventListener('click', clearSignature);

  function formIsDirty() {
    return busy || hasSignature || issueSerial.value.trim() !== '' || recvName.value.trim() !== '';
  }

  // ---------- Settings, install, logout ----------
  const settingsModal = $('#settingsModal');
  function openSettings() {
    $('#settingsUser').textContent = session.name ? `מחובר כ: ${session.name}` : '';
    renderInstallSection();
    settingsModal.classList.remove('hidden');
  }
  function closeSettings() {
    settingsModal.classList.add('hidden');
  }
  $('#navSettings').addEventListener('click', openSettings);
  $('#settingsClose').addEventListener('click', closeSettings);
  settingsModal.addEventListener('click', (e) => { if (e.target === settingsModal) closeSettings(); });
  $('#logoutBtn').addEventListener('click', () => db.logout());
  $('#headerLogoutBtn').addEventListener('click', () => db.logout());

  document.addEventListener('click', (e) => {
    const closeBtn = e.target.closest && e.target.closest('.modal-close');
    if (!closeBtn) return;
    const modal = closeBtn.closest('.modal');
    if (modal) modal.classList.add('hidden');
  });

  let deferredInstallPrompt = null;
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredInstallPrompt = e;
  });
  window.addEventListener('appinstalled', () => { deferredInstallPrompt = null; });

  function renderInstallSection() {
    const section = document.querySelector('.install-section');
    const el = document.getElementById('installContent');
    const standalone = window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
    const ios = /iPad|iPhone|iPod/.test(navigator.userAgent) ||
      (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    const android = /Android/i.test(navigator.userAgent);
    section.classList.remove('hidden');
    if (standalone) {
      el.innerHTML = '<p class="install-status">✓ האפליקציה מותקנת ופועלת ממסך הבית.</p>';
    } else if (deferredInstallPrompt) {
      el.innerHTML = '<p>לחץ על הכפתור כדי להתקין את האפליקציה במכשיר:</p><button id="installBtnNow" type="button" class="primary-btn">התקן עכשיו</button>';
      el.querySelector('#installBtnNow').addEventListener('click', async () => {
        deferredInstallPrompt.prompt();
        try { await deferredInstallPrompt.userChoice; } catch {}
        deferredInstallPrompt = null;
        renderInstallSection();
      });
    } else if (ios) {
      el.innerHTML = '<p><strong>באייפון / אייפד:</strong></p><ol class="install-steps"><li>פתח את האתר ב-Safari.</li><li>לחץ על כפתור השיתוף בתחתית המסך.</li><li>בחר "הוסף למסך הבית".</li></ol>';
    } else if (android) {
      el.innerHTML = '<p><strong>באנדרואיד:</strong></p><ol class="install-steps"><li>פתח את האתר ב-Chrome.</li><li>לחץ על תפריט שלוש הנקודות.</li><li>בחר "הוסף למסך הבית" או "התקן אפליקציה".</li></ol>';
    } else {
      section.classList.add('hidden');
    }
  }

  // ---------- Service worker: update without losing a half-filled form ----------
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('sw.js').then((reg) => {
        setInterval(() => reg.update().catch(() => {}), 10 * 60 * 1000);
      }).catch(() => {});
      // The very first install also fires controllerchange – only a real update needs a reload
      const hadController = !!navigator.serviceWorker.controller;
      let refreshing = false;
      navigator.serviceWorker.addEventListener('controllerchange', () => {
        if (refreshing || !hadController) return;
        if (formIsDirty()) { reloadPending = true; return; }
        refreshing = true;
        location.reload();
      });
    });
  }

  // ---------- Init ----------
  openForm('take');
  refresh();
  setInterval(() => { if (document.visibilityState === 'visible') refresh(); }, POLL_MS);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') refresh();
  });
})();
