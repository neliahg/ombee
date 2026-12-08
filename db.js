// Data layer: every read and write goes through here, to the Apps Script web app
// that sits in front of the "TMS Database" Google Sheet.
(() => {
  'use strict';

  // Paste the web app's /exec URL here after deploying apps-script/Code.gs
  const API_URL = 'https://script.google.com/macros/s/AKfycbyeV5uWlHT8myRsohaoJCLpJ2f-BAG8QBlqRJzvT8snFC5Ud4JSDexGiE3_hTvsYSRq/exec';

  const SESSION_KEY = 'tms.session.v1';

  // Departments shown on the login screen. The ids must match dept_id in the
  // sheet's Departments tab; each department also needs a password there.
  const DEPARTMENTS = [
    { id: 'D001', name: 'התאמות' },
    { id: 'D002', name: 'ליקוט' },
    { id: 'D003', name: 'קבלה' },
    { id: 'D004', name: 'הפצה' },
    { id: 'D005', name: 'מדיק' },
    { id: 'D006', name: 'רוש' },
    { id: 'D007', name: 'מלאי' },
    { id: 'D008', name: 'החזרות' },
    { id: 'D009', name: 'כספת' },
  ];

  // Terminal numbers are always RF + 3 digits, e.g. RF692
  const SERIAL_RE = /^RF\d{3}$/;

  /** "rf 692", " RF692", "692" → "RF692" */
  function normalizeSerial(v) {
    const s = String(v || '').replace(/\s+/g, '').toUpperCase();
    return /^\d+$/.test(s) ? 'RF' + s : s;
  }

  function getSession() {
    try { return JSON.parse(localStorage.getItem(SESSION_KEY)); } catch { return null; }
  }

  function setSession(s) {
    try { localStorage.setItem(SESSION_KEY, JSON.stringify(s)); } catch {}
  }

  function clearSession() {
    try { localStorage.removeItem(SESSION_KEY); } catch {}
  }

  async function call(action, params = {}) {
    if (!API_URL || API_URL.indexOf('http') !== 0) {
      throw new Error('המערכת עדיין לא חוברה לשרת (API_URL ב-db.js)');
    }
    const session = getSession();
    let res;
    try {
      // text/plain keeps this a "simple" request, so the browser sends no CORS preflight
      res = await fetch(API_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({ action, token: session && session.token, ...params }),
      });
    } catch {
      throw new Error('אין חיבור לשרת – בדוק את החיבור לאינטרנט ונסה שוב');
    }
    let data;
    try { data = await res.json(); } catch { throw new Error('תשובה לא תקינה מהשרת'); }
    if (!data.ok) {
      if (data.error === 'SESSION_EXPIRED') {
        clearSession();
        // Send the user to the login page only from inside the app, never from the
        // login page itself – otherwise a server that rejects a request loops forever.
        const onLogin = /login\.html$/.test(location.pathname) || !(session && session.token);
        if (!onLogin) location.replace('login.html');
        throw new Error(onLogin ? 'השרת לא זיהה את הבקשה – ייתכן שהסקריפט לא עודכן' : 'פג תוקף ההתחברות – יש להתחבר מחדש');
      }
      throw new Error(data.error || 'שגיאה לא ידועה');
    }
    return data;
  }

  async function login(params) {
    const r = await call('login', params);
    setSession({ token: r.token, role: r.role, name: r.name, id: r.id, loginAt: new Date().toISOString() });
    return r;
  }

  async function logout() {
    try { await call('logout'); } catch {}
    clearSession();
    location.replace('login.html');
  }

  // Turns the sheet data into the shape the screens render:
  //   inventory – every terminal: { serial, home, holder, lent }
  //   meds      – terminals currently lent out (holder ≠ home)
  //   history   – movements, oldest first
  //   employees – departments
  // A department ref is { id, code, name }.
  function toViewState(data) {
    const depts = new Map(data.departments.map((d) => [d.id, d]));
    const deptRef = (id) => {
      if (!id) return null;
      const d = depts.get(id);
      return d ? { id: d.id, code: d.code, name: d.name } : { id, code: '', name: id };
    };
    const movements = [...data.movements].sort((a, b) => a.timestamp - b.timestamp);
    const isLend = (a) => a === 'הושאל' || a === 'נלקח';

    const history = movements.map((m) => ({
      id: m.id,
      name: m.serial,
      action: m.action,
      // the department the movement is "about": who got it, or for a return who gave it back
      employee: deptRef(m.action === 'הוחזר' ? m.fromDepartmentId : m.toDepartmentId),
      fromEmployee: deptRef(m.fromDepartmentId),
      toEmployee: deptRef(m.toDepartmentId),
      receiver: m.receiverName ? { name: m.receiverName, phone: m.receiverPhone } : null,
      issuer: m.issuedBy ? { code: '', name: m.issuedBy } : null,
      signatureFileId: m.signatureFileId,
      takenAt: m.timestamp,
    }));

    const inventory = data.devices.map((d) => ({
      id: d.serial,
      serial: d.serial,
      home: deptRef(d.homeDepartmentId),
      holder: d.lent ? deptRef(d.holderDepartmentId) : null,
      lent: !!d.lent,
      receiver: d.lent && d.receiverName ? { name: d.receiverName, phone: d.receiverPhone } : null,
      lastMovementAt: d.lastMovementAt,
    }));

    const meds = inventory.filter((d) => d.lent).map((d) => {
      const mine = history.filter((h) => h.name === d.serial);
      const lastLend = [...mine].reverse().find((h) => isLend(h.action));
      const lastTransfer = [...mine].reverse().find((h) => h.action === 'הועבר');
      const transferred = lastTransfer && (!lastLend || lastTransfer.takenAt > lastLend.takenAt) ? lastTransfer : null;
      const lastMove = transferred || lastLend;
      return {
        id: d.serial,
        name: d.serial,
        home: d.home,
        employee: d.holder,
        receiver: d.receiver,
        createdAt: (lastLend && lastLend.takenAt) || d.lastMovementAt || Date.now(),
        transferredAt: transferred ? transferred.takenAt : null,
        transferredFrom: transferred ? transferred.fromEmployee : null,
        signatureFileId: lastMove ? lastMove.signatureFileId : '',
      };
    });

    return {
      meds,
      history,
      inventory,
      employees: data.departments.map((d) => ({ id: d.id, code: d.code, name: d.name, active: d.active })),
    };
  }

  window.TMS_DB = {
    normalizeSerial,
    isValidSerial: (v) => SERIAL_RE.test(normalizeSerial(v)),
    getSession,
    clearSession,
    login,
    logout,
    DEPARTMENTS,
    load: async () => toViewState(await call('load')),
    issue: (p) => call('issue', p),
    transfer: (p) => call('transfer', p),
    returnDevice: (p) => call('return', p),
    getSignature: async (fileId) => (await call('getSignature', { fileId })).dataUrl,
    addDevice: (serial, homeDeptId) => call('addDevice', { serial, homeDeptId }),
    importDevices: (rows) => call('importDevices', { rows }),
    removeDevice: (serial) => call('removeDevice', { serial }),
    addDepartment: (p) => call('addDepartment', p),
    importDepartments: (rows) => call('importDepartments', { rows }),
    setDepartmentActive: (id, active) => call('setDepartmentActive', { id, active }),
    removeDepartment: (id) => call('removeDepartment', { id }),
    setDepartmentPassword: (id, password) => call('setDepartmentPassword', { id, password }),
    listAdmins: async () => (await call('listAdmins')).admins,
    addAdmin: (p) => call('addAdmin', p),
    setAdminActive: (id, active) => call('setAdminActive', { id, active }),
    setAdminPassword: (id, password) => call('setAdminPassword', { id, password }),
  };
})();
