// Department station: issue, transfer and return terminals.
(() => {
  'use strict';

  const db = window.TMS_DB;
  const POLL_MS = 30 * 1000;
  const $ = (sel) => document.querySelector(sel);

  let state = { meds: [], history: [], inventory: [], employees: [] };
  let busy = false; // a save is in progress
  let reloadPending = false; // a new app version is waiting for the form to be empty

  // ---------- Elements ----------
  const medsList = $('#medsList');
  const historyList = $('#historyList');
  const emptyMeds = $('#emptyMeds');
  const emptyHistory = $('#emptyHistory');

  const signScreen = $('#signScreen');
  const signTitle = $('#signTitle');
  const signInstruction = $('#signInstruction');
  const signDateTime = $('#signDateTime');
  const signIssuer = $('#signIssuer');
  const signFromDeptRow = $('#signFromDeptRow');
  const signFromDept = $('#signFromDept');
  const signToDeptRow = $('#signToDeptRow');
  const signStatus = $('#signStatus');
  const signBackBtn = $('#signBackBtn');
  const issueSerial = $('#issueSerial');
  const issueError = $('#issueError');
  const receiverFields = $('#receiverFields');
  const recvDept = $('#recvDept');
  const recvName = $('#recvName');
  const recvPhone = $('#recvPhone');
  const scanConfirmBtn = $('#scanConfirmBtn');

  const session = db.getSession() || {};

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
      render();
      if (!recvDept.value) fillDeptSelect();
    } catch (err) {
      emptyMeds.textContent = err.message;
      emptyMeds.classList.remove('hidden');
    }
  }

  // ---------- Tabs ----------
  document.querySelectorAll('.tab').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.tab').forEach((b) => b.classList.remove('active'));
      document.querySelectorAll('.tab-panel').forEach((p) => p.classList.remove('active'));
      btn.classList.add('active');
      document.getElementById('tab-' + btn.dataset.tab).classList.add('active');
    });
  });

  // ---------- Render ----------
  function render() {
    renderMeds();
    renderHistory();
  }

  function renderMeds() {
    medsList.innerHTML = '';
    emptyMeds.textContent = 'אין מסופונים בשטח. ניפוק מסופון מתבצע בטופס שלמעלה.';
    emptyMeds.classList.toggle('hidden', state.meds.length > 0);

    state.meds.forEach((med) => {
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
      name.textContent = med.name;
      const sub = document.createElement('span');
      sub.className = 'terminal-sub';
      const since = med.transferredAt || med.createdAt;
      sub.textContent = `${med.transferredAt ? 'הועבר' : 'נלקח'} ${formatDateTime(since)}`;
      const dept = document.createElement('span');
      dept.className = 'terminal-sub terminal-emp';
      dept.textContent = departmentLabel(med.employee);
      info.append(name, sub, dept);
      if (med.receiver) {
        const recv = document.createElement('span');
        recv.className = 'terminal-sub';
        recv.textContent = receiverText(med.receiver);
        info.append(recv);
      }
      headerLeft.append(icon, info);

      const status = document.createElement('span');
      status.className = 'status-chip';
      status.textContent = 'בשטח';
      header.append(headerLeft, status);

      const actions = document.createElement('div');
      actions.className = 'med-actions';
      const returnBtn = document.createElement('button');
      returnBtn.className = 'took-btn';
      returnBtn.textContent = 'החזרת מסופון';
      returnBtn.addEventListener('click', () => openIssueScreen('return', med));
      actions.append(returnBtn);

      li.append(header, actions);
      medsList.append(li);
    });
  }

  function renderHistory() {
    historyList.innerHTML = '';
    emptyHistory.classList.toggle('hidden', state.history.length > 0);

    [...state.history].sort((a, b) => b.takenAt - a.takenAt).forEach((entry) => {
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
      name.textContent = `${entry.name} · ${entry.action}`;
      info.append(name);

      const line = (text) => {
        const s = document.createElement('span');
        s.className = 'history-time';
        s.textContent = text;
        info.append(s);
      };
      if (entry.action === 'הועבר' && entry.fromEmployee) {
        line(`ממחלקת ${departmentLabel(entry.fromEmployee)} אל ${departmentLabel(entry.employee)}`);
      } else {
        line(`מחלקה: ${departmentLabel(entry.employee)}`);
      }
      if (entry.receiver) line(receiverText(entry.receiver));
      line(formatDateTime(entry.takenAt));

      left.append(icon, info);
      li.append(left);
      historyList.append(li);
    });
  }

  // ---------- Issue / transfer / return form ----------
  let scanMode = 'take'; // 'take' | 'return' | 'transfer'
  let issueMed = null; // the terminal being returned
  let issueClockTimer = null;
  let deptOptions = [];

  function fillDeptSelect() {
    deptOptions = state.employees.filter((e) => e.active !== false);
    recvDept.innerHTML = '';
    const placeholder = document.createElement('option');
    placeholder.value = '';
    placeholder.textContent = deptOptions.length ? 'בחר מחלקה…' : 'אין מחלקות במערכת – הוסף בצד המנהל';
    recvDept.append(placeholder);
    deptOptions.forEach((d) => {
      const opt = document.createElement('option');
      opt.value = d.id;
      opt.textContent = d.name || `קוד ${d.code}`;
      recvDept.append(opt);
    });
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
    if (scanMode === 'return') return { ok: true, serial: issueMed.name };
    const serial = db.normalizeSerial(issueSerial.value);
    const setStatus = (text) => { signStatus.textContent = text; };
    if (!serial) {
      setStatus('—');
      if (scanMode === 'transfer') signFromDept.textContent = '—';
      return { ok: false, serial };
    }
    if (!db.isValidSerial(serial)) {
      setStatus('—');
      if (scanMode === 'transfer') signFromDept.textContent = '—';
      return { ok: false, serial, error: 'יש להקליד 3 ספרות של מספר המסופון, למשל 692' };
    }
    const out = state.meds.find((m) => m.name === serial);
    const item = state.inventory.find((t) => t.serial === serial);
    if (scanMode === 'transfer') {
      if (!out) {
        setStatus(item ? 'במחסן' : 'לא רשום במלאי');
        signFromDept.textContent = '—';
        return { ok: false, serial, error: `${serial} אינו בשטח – לא ניתן להעביר` };
      }
      setStatus(`בשטח · ${departmentLabel(out.employee)}`);
      signFromDept.textContent = departmentLabel(out.employee);
      return { ok: true, serial, source: out };
    }
    // take
    if (!item) {
      setStatus('לא רשום במלאי');
      return { ok: false, serial, error: `${serial} אינו רשום במלאי – בדוק את המספר` };
    }
    if (out) {
      setStatus(`בשטח · ${departmentLabel(out.employee)}`);
      return { ok: false, serial, error: `${serial} כבר בשטח אצל ${departmentLabel(out.employee)} – יש להשתמש בהעברה` };
    }
    setStatus('במחסן · זמין לניפוק ✓');
    return { ok: true, serial };
  }

  function openIssueScreen(mode, med) {
    scanMode = mode === 'return' || mode === 'transfer' ? mode : 'take';
    issueMed = scanMode === 'return' ? med : null;
    const isReturn = scanMode === 'return';
    const isTransfer = scanMode === 'transfer';

    signTitle.textContent = isReturn ? 'החזרת מסופון' : isTransfer ? 'קבלת מסופון בהעברה' : 'ניפוק מסופון';
    signInstruction.textContent = isReturn
      ? 'אני מאשר/ת בחתימתי כי החזרתי את המסופון ומרגע זה הוא אינו באחריותי.'
      : isTransfer
        ? 'אני מאשר/ת בחתימתי את קבלת המסופון בהעברה ממחלקה אחרת, ומרגע זה הוא באחריותי עד להחזרתו.'
        : 'אני מאשר/ת בחתימתי כי קיבלתי את המסופון לידיי ואני אחראי/ת עליו עד להחזרתו.';
    scanConfirmBtn.textContent = isReturn ? 'אישור החזרה' : isTransfer ? 'אישור העברה' : 'מסירת מסופון';
    signBackBtn.textContent = isReturn || isTransfer ? 'ביטול' : 'ניקוי';

    signIssuer.textContent = session.name || '—';
    const tick = () => { signDateTime.textContent = formatDateTime(Date.now()); };
    tick();
    clearInterval(issueClockTimer);
    issueClockTimer = setInterval(tick, 30 * 1000);

    signFromDeptRow.classList.toggle('hidden', !isTransfer);
    signFromDept.textContent = '—';
    signToDeptRow.classList.toggle('hidden', !isReturn);
    issueSerial.value = isReturn ? med.name.replace(/^RF/, '') : '';
    issueSerial.readOnly = isReturn;
    signStatus.textContent = isReturn ? `בשטח · ${departmentLabel(med.employee)}` : '—';
    receiverFields.classList.toggle('hidden', isReturn);
    fillDeptSelect();
    recvDept.value = '';
    recvName.value = '';
    recvPhone.value = '';
    hideIssueError();

    if (isReturn || isTransfer) signScreen.scrollIntoView({ behavior: 'smooth', block: 'start' });
    requestAnimationFrame(() => {
      resizeSignaturePad();
      clearSignature();
      if (!isReturn) issueSerial.focus({ preventScroll: !isTransfer });
    });
  }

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
  // Enter after typing the number: check it and move on to the receiver's name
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
    openIssueScreen('take');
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
    if (scanMode !== 'return' && !dept) {
      showIssueError('יש לבחור מחלקה מקבלת');
      return;
    }
    if (scanMode === 'transfer' && resolved.source.employee && resolved.source.employee.id === dept.id) {
      showIssueError('המסופון כבר נמצא במחלקה שנבחרה – אין צורך בהעברה');
      return;
    }

    const params = {
      serial: resolved.serial,
      signature: exportSignature(),
    };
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

  $('#transferBtn').addEventListener('click', () => openIssueScreen('transfer'));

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
  emptyMeds.textContent = 'טוען…';
  emptyMeds.classList.remove('hidden');
  openIssueScreen('take');
  refresh();
  setInterval(() => { if (document.visibilityState === 'visible') refresh(); }, POLL_MS);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') refresh();
  });
})();
