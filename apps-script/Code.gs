/**
 * Terminal Management System – Google Sheets backend (Apps Script web app).
 *
 * Setup (once):
 *  1. Open the "TMS Database" sheet → Extensions → Apps Script, paste this file as Code.gs.
 *  2. Run `setup` once from the editor and approve the permissions.
 *  3. Deploy → New deployment → Web app. Execute as: Me. Who has access: Anyone.
 *  4. Copy the /exec URL into API_URL in db.js.
 *
 * Every call is a POST with a JSON body sent as text/plain:
 *   { "action": "...", "token": "...", ...params }
 * Every response is JSON: { ok: true, ...data } or { ok: false, error: "..." }.
 */

// Bump on every change; shown when the /exec URL is opened, to confirm which code is deployed
const VERSION = '2026-12-08.2';

const SIGNATURES_FOLDER_ID = '1XpfwmPgqcfAEOBLOKYRDo06whQmVOTej';
const SESSION_DAYS = 30;

// Every terminal has a home department (Devices.department_id). It is either at home,
// or lent to another department (Devices.holder_department_id).
const STATUS_HOME = 'בבית';
const STATUS_LENT = 'הושאל';
const ACTION_LEND = 'הושאל';
const ACTION_RETURN = 'הוחזר';
const ACTION_TRANSFER = 'הועבר';

// Columns stored as plain text so values like "0501234567" or "00123" keep their leading zeros
const TEXT_COLUMNS = ['admin_id', 'username', 'password', 'dept_id', 'code', 'serial',
  'department_id', 'holder_department_id', 'receiver_phone', 'movement_id', 'from_department_id', 'to_department_id',
  'signature_file_id'];
const DATE_COLUMNS = ['created_at', 'added_at', 'last_movement_at', 'timestamp'];

// Terminal numbers are always RF + 3 digits, e.g. RF692
const SERIAL_RE = /^RF\d{3}$/;
const SERIAL_FORMAT_ERROR = 'מספר מסופון צריך להיות RF ואחריו 3 ספרות, למשל RF692';

/** "rf 692", " RF692", "692" → "RF692" */
function normalizeSerial_(v) {
  const s = clean_(v).replace(/\s+/g, '').toUpperCase();
  return /^\d+$/.test(s) ? 'RF' + s : s;
}

// ---------- Entry points ----------

function doGet() {
  return json_({ ok: true, app: 'TMS', version: VERSION, time: new Date().toISOString() });
}

function doPost(e) {
  let req;
  try {
    req = JSON.parse((e && e.postData && e.postData.contents) || '{}');
  } catch (err) {
    return json_({ ok: false, error: 'בקשה לא תקינה' });
  }
  try {
    return json_(Object.assign({ ok: true }, handle_(req)));
  } catch (err) {
    return json_({ ok: false, error: String(err && err.message ? err.message : err) });
  }
}

function handle_(req) {
  const action = req.action;
  if (action === 'login') return login_(req);
  if (action === 'loginDepartments') return loginDepartments_();

  const session = getSession_(req.token);
  if (!session) throw new Error('SESSION_EXPIRED');
  ensureSchema_();
  const managerOnly = () => {
    if (session.role !== 'manager') throw new Error('פעולה זו מותרת למנהל בלבד');
  };

  switch (action) {
    case 'logout': deleteSession_(req.token); return {};
    case 'load': return load_();
    case 'issue': return withLock_(() => issue_(session, req));
    case 'transfer': return withLock_(() => transfer_(session, req));
    case 'return': return withLock_(() => return_(session, req));

    case 'getSignature': managerOnly(); return getSignature_(req.fileId);
    case 'addDevice': managerOnly(); return withLock_(() => importDevices_([{ serial: req.serial, home: req.homeDeptId }]));
    case 'importDevices': managerOnly(); return withLock_(() => importDevices_(req.rows || []));
    case 'removeDevice': managerOnly(); return withLock_(() => removeDevice_(req.serial));
    case 'addDepartment': managerOnly(); return withLock_(() => importDepartments_([req], true));
    case 'importDepartments': managerOnly(); return withLock_(() => importDepartments_(req.rows || [], false));
    case 'setDepartmentActive': managerOnly(); return withLock_(() => setDepartmentActive_(req.id, req.active));
    case 'removeDepartment': managerOnly(); return withLock_(() => removeDepartment_(req.id));
    case 'setDepartmentPassword': managerOnly(); return withLock_(() => setPassword_('Departments', 'dept_id', req.id, req.password));

    case 'listAdmins': managerOnly(); return listAdmins_();
    case 'addAdmin': managerOnly(); return withLock_(() => addAdmin_(req));
    case 'setAdminActive': managerOnly(); return withLock_(() => setAdminActive_(session, req.id, req.active));
    case 'setAdminPassword': managerOnly(); return withLock_(() => setPassword_('Admins', 'admin_id', req.id, req.password));
    default: throw new Error('פעולה לא מוכרת: ' + action);
  }
}

/** Run once from the editor: formats the text/date columns and triggers the permission prompt. */
function setup() {
  const ss = SpreadsheetApp.getActive();
  ['Admins', 'Departments', 'Devices', 'Movements'].forEach((name) => {
    const sh = ss.getSheetByName(name);
    if (!sh) throw new Error('Missing tab: ' + name);
    const headers = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
    headers.forEach((h, i) => {
      const col = sh.getRange(2, i + 1, sh.getMaxRows() - 1, 1);
      if (TEXT_COLUMNS.indexOf(h) >= 0) col.setNumberFormat('@');
      if (DATE_COLUMNS.indexOf(h) >= 0) col.setNumberFormat('yyyy-mm-dd hh:mm');
    });
  });
  DriveApp.getFolderById(SIGNATURES_FOLDER_ID).getName();
}

/**
 * Run from the editor to see why a manager login fails. Passwords are not printed.
 * Change the username below, then Run → debugLogin and open the Execution log.
 */
function debugLogin() {
  const username = 'neliahg';
  const ss = SpreadsheetApp.getActive();
  Logger.log('Sheet: "%s" (%s)', ss.getName(), ss.getId());
  const rows = readTable_('Admins');
  Logger.log('Admins rows: %s', rows.length);
  rows.forEach((a) => {
    const pw = a.password;
    Logger.log('row %s: username=%s matches=%s active=%s (%s, counts as active: %s) password: type=%s length=%s',
      a._row, JSON.stringify(String(a.username)), clean_(a.username).toLowerCase() === username.toLowerCase(),
      JSON.stringify(a.active), typeof a.active, isActive_(a.active), typeof pw, clean_(pw).length);
  });
}

// ---------- Auth ----------

function login_(req) {
  const password = String(req.password || '').trim();
  if (!password) throw new Error('יש למלא את כל השדות');
  cleanupSessions_();

  if (req.role === 'manager') {
    const username = String(req.username || '').trim().toLowerCase();
    const admin = readTable_('Admins').find((a) =>
      clean_(a.username).toLowerCase() === username && isActive_(a.active));
    if (!admin || clean_(admin.password) !== password) throw new Error('פרטי ההתחברות של המנהל שגויים');
    return createSession_({ role: 'manager', id: String(admin.admin_id), name: String(admin.full_name || admin.username) });
  }

  const deptId = String(req.deptId || '').trim();
  const code = String(req.code || '').trim();
  const dept = readTable_('Departments').find((d) =>
    (deptId && clean_(d.dept_id) === deptId) || (!deptId && code && clean_(d.code) === code));
  if (!dept || clean_(dept.password) === '' || clean_(dept.password) !== password) {
    throw new Error('סיסמה שגויה');
  }
  if (!isActive_(dept.active)) throw new Error('המחלקה אינה פעילה במערכת – יש לפנות למנהל');
  return createSession_({ role: 'station', id: String(dept.dept_id), name: String(dept.name) });
}

/** Names for the login dropdown: active departments that have a password. No login needed. */
function loginDepartments_() {
  return {
    departments: readTable_('Departments')
      .filter((d) => isActive_(d.active) && clean_(d.password) !== '')
      .map((d) => ({ id: clean_(d.dept_id), name: clean_(d.name) }))
      .sort((a, b) => a.name.localeCompare(b.name, 'he')),
  };
}

function createSession_(info) {
  const token = Utilities.getUuid();
  const session = Object.assign({}, info, { exp: Date.now() + SESSION_DAYS * 86400000 });
  PropertiesService.getScriptProperties().setProperty('sess_' + token, JSON.stringify(session));
  return { token: token, role: session.role, name: session.name, id: session.id };
}

function getSession_(token) {
  if (!token) return null;
  const raw = PropertiesService.getScriptProperties().getProperty('sess_' + token);
  if (!raw) return null;
  const s = JSON.parse(raw);
  if (s.exp < Date.now()) { deleteSession_(token); return null; }
  // A deactivated or deleted account is signed out on its next request
  const table = s.role === 'manager' ? readTable_('Admins') : readTable_('Departments');
  const idCol = s.role === 'manager' ? 'admin_id' : 'dept_id';
  const rec = table.find((r) => String(r[idCol]) === s.id);
  if (!rec || !isActive_(rec.active)) { deleteSession_(token); return null; }
  return s;
}

function deleteSession_(token) {
  if (token) PropertiesService.getScriptProperties().deleteProperty('sess_' + token);
}

function cleanupSessions_() {
  const props = PropertiesService.getScriptProperties();
  const all = props.getProperties();
  Object.keys(all).forEach((k) => {
    if (k.indexOf('sess_') !== 0) return;
    try { if (JSON.parse(all[k]).exp < Date.now()) props.deleteProperty(k); } catch (e) { props.deleteProperty(k); }
  });
}

// ---------- Read ----------

function load_() {
  return {
    departments: readTable_('Departments').map((d) => ({
      id: String(d.dept_id), name: String(d.name), code: String(d.code), active: isActive_(d.active),
    })),
    devices: readTable_('Devices').map((d) => ({
      serial: String(d.serial),
      homeDepartmentId: clean_(d.department_id),
      holderDepartmentId: isLent_(d) ? clean_(d.holder_department_id) : '',
      lent: isLent_(d),
      receiverName: String(d.receiver_name), receiverPhone: String(d.receiver_phone),
      lastMovementAt: ts_(d.last_movement_at), notes: String(d.notes), addedAt: ts_(d.added_at),
    })),
    movements: readTable_('Movements').map((m) => ({
      id: String(m.movement_id), timestamp: ts_(m.timestamp), action: String(m.action),
      serial: String(m.serial),
      fromDepartmentId: String(m.from_department_id), toDepartmentId: String(m.to_department_id),
      receiverName: String(m.receiver_name), receiverPhone: String(m.receiver_phone),
      issuedBy: String(m.issued_by), signatureFileId: String(m.signature_file_id), notes: String(m.notes),
    })),
  };
}

/** Lent = held by a department other than its home department. */
function isLent_(d) {
  const holder = clean_(d.holder_department_id);
  return holder !== '' && holder !== clean_(d.department_id);
}

/**
 * One-time upgrade of the Devices tab: adds the holder_department_id column and
 * switches the status values/dropdown to בבית / הושאל.
 */
function ensureSchema_() {
  const props = PropertiesService.getScriptProperties();
  if (props.getProperty('schema') === '2') return;
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) return;
  try {
    if (props.getProperty('schema') === '2') return;
    const sh = sheet_('Devices');
    let headers = headers_(sh);
    if (headers.indexOf('holder_department_id') < 0) {
      const col = headers.length + 1;
      const cell = sh.getRange(1, col);
      try { sh.getRange(1, headers.length).copyTo(cell, { formatOnly: true }); } catch (e) {}
      cell.setValue('holder_department_id');
      headers = headers_(sh);
    }
    const statusCol = headers.indexOf('status') + 1;
    if (statusCol > 0) {
      readTable_('Devices').forEach((d) => {
        const want = isLent_(d) ? STATUS_LENT : STATUS_HOME;
        if (String(d.status) !== want) sh.getRange(d._row, statusCol).setValue(want);
      });
      try {
        const rule = SpreadsheetApp.newDataValidation()
          .requireValueInList([STATUS_HOME, STATUS_LENT], true).setAllowInvalid(true).build();
        sh.getRange(2, statusCol, sh.getMaxRows() - 1, 1).setDataValidation(rule);
      } catch (e) {}
    }
    props.setProperty('schema', '2');
  } finally {
    lock.releaseLock();
  }
}

// ---------- Movements ----------

// Lend: from the home department to another department
function issue_(session, req) {
  const serial = normalizeSerial_(req.serial);
  const dept = requireActiveDept_(req.toDeptId);
  const receiver = requireReceiver_(req);
  const device = findDevice_(serial);
  if (!device) throw new Error('מסופון ' + serial + ' אינו רשום במלאי');
  const home = clean_(device.department_id);
  if (isLent_(device)) {
    throw new Error(serial + ' כבר מושאל ל' + deptName_(device.holder_department_id) + ' – יש להשתמש בהעברה');
  }
  if (home === clean_(dept.dept_id)) throw new Error(serial + ' כבר בבית במחלקה ' + dept.name);
  const now = new Date();
  const signatureId = saveSignature_(req.signature, serial, ACTION_LEND, now);
  updateRow_('Devices', device._row, {
    status: STATUS_LENT, holder_department_id: dept.dept_id, receiver_name: receiver.name,
    receiver_phone: receiver.phone, last_movement_at: now,
  });
  appendMovement_(now, ACTION_LEND, device, home, dept.dept_id, receiver, session, signatureId);
  return {};
}

// Transfer: from the department holding it straight to another one (back home counts as a return)
function transfer_(session, req) {
  const serial = normalizeSerial_(req.serial);
  const dept = requireActiveDept_(req.toDeptId);
  const device = findDevice_(serial);
  if (!device) throw new Error('מסופון ' + serial + ' אינו רשום במלאי');
  if (!isLent_(device)) throw new Error(serial + ' נמצא בבית – יש להשתמש בהשאלה');
  const from = clean_(device.holder_department_id);
  if (from === clean_(dept.dept_id)) throw new Error('המסופון כבר נמצא במחלקה שנבחרה');
  if (clean_(device.department_id) === clean_(dept.dept_id)) return return_(session, req);
  const receiver = requireReceiver_(req);
  const now = new Date();
  const signatureId = saveSignature_(req.signature, serial, ACTION_TRANSFER, now);
  updateRow_('Devices', device._row, {
    status: STATUS_LENT, holder_department_id: dept.dept_id, receiver_name: receiver.name,
    receiver_phone: receiver.phone, last_movement_at: now,
  });
  appendMovement_(now, ACTION_TRANSFER, device, from, dept.dept_id, receiver, session, signatureId);
  return {};
}

// Return: back to the home department
function return_(session, req) {
  const serial = normalizeSerial_(req.serial);
  const device = findDevice_(serial);
  if (!device) throw new Error('מסופון ' + serial + ' אינו רשום במלאי');
  if (!isLent_(device)) throw new Error(serial + ' כבר בבית');
  const now = new Date();
  const from = clean_(device.holder_department_id);
  const receiver = { name: String(device.receiver_name), phone: String(device.receiver_phone) };
  const signatureId = saveSignature_(req.signature, serial, ACTION_RETURN, now);
  updateRow_('Devices', device._row, {
    status: STATUS_HOME, holder_department_id: '', receiver_name: '', receiver_phone: '', last_movement_at: now,
  });
  appendMovement_(now, ACTION_RETURN, device, from, clean_(device.department_id), receiver, session, signatureId);
  return {};
}

function appendMovement_(now, action, device, fromId, toId, receiver, session, signatureId) {
  appendRow_('Movements', {
    movement_id: 'M' + Utilities.getUuid().replace(/-/g, '').slice(0, 10),
    timestamp: now, action: action, serial: device.serial,
    from_department_id: fromId, to_department_id: toId,
    receiver_name: receiver.name, receiver_phone: receiver.phone,
    issued_by: session.name, signature_file_id: signatureId, notes: '',
  });
}

function requireActiveDept_(id) {
  const dept = readTable_('Departments').find((d) => String(d.dept_id) === String(id));
  if (!dept) throw new Error('יש לבחור מחלקה מקבלת');
  if (!isActive_(dept.active)) throw new Error('המחלקה שנבחרה אינה פעילה');
  return dept;
}

function requireReceiver_(req) {
  const name = String(req.receiverName || '').trim();
  if (!name) throw new Error('יש למלא את שם המקבל');
  return { name: name, phone: String(req.receiverPhone || '').trim() };
}

function findDevice_(serial) {
  serial = normalizeSerial_(serial);
  if (!serial) throw new Error('יש להקליד מספר מסופון');
  if (!SERIAL_RE.test(serial)) throw new Error(SERIAL_FORMAT_ERROR);
  return readTable_('Devices').find((d) => normalizeSerial_(d.serial) === serial) || null;
}

function deptName_(id) {
  const d = readTable_('Departments').find((x) => String(x.dept_id) === String(id));
  return d ? String(d.name) : 'מחלקה לא מזוהה';
}

// ---------- Signatures ----------

function saveSignature_(dataUrl, serial, action, when) {
  if (!dataUrl) return '';
  const m = /^data:(image\/(?:png|jpeg));base64,(.+)$/.exec(String(dataUrl));
  if (!m) throw new Error('חתימה לא תקינה');
  const ext = m[1] === 'image/png' ? 'png' : 'jpg';
  const stamp = Utilities.formatDate(when, Session.getScriptTimeZone(), 'yyyy-MM-dd_HHmmss');
  const name = stamp + '_' + serial.replace(/[^\w-]/g, '_') + '_' + action + '.' + ext;
  const blob = Utilities.newBlob(Utilities.base64Decode(m[2]), m[1], name);
  return DriveApp.getFolderById(SIGNATURES_FOLDER_ID).createFile(blob).getId();
}

function getSignature_(fileId) {
  if (!fileId) return { dataUrl: '' };
  const file = DriveApp.getFileById(String(fileId));
  const parents = file.getParents();
  let inFolder = false;
  while (parents.hasNext()) if (parents.next().getId() === SIGNATURES_FOLDER_ID) inFolder = true;
  if (!inFolder) throw new Error('החתימה לא נמצאה');
  const blob = file.getBlob();
  return { dataUrl: 'data:' + blob.getContentType() + ';base64,' + Utilities.base64Encode(blob.getBytes()) };
}

// ---------- Devices ----------

// rows: [{ serial, home }] – home is the home department's id or name
function importDevices_(rows) {
  const existing = new Set(readTable_('Devices').map((d) => normalizeSerial_(d.serial)));
  const depts = readTable_('Departments');
  const findHome = (v) => {
    const key = clean_(v);
    const d = depts.find((x) => clean_(x.dept_id) === key || clean_(x.name) === key);
    return d ? clean_(d.dept_id) : '';
  };
  let added = 0;
  let skipped = 0;
  const invalid = [];
  const noHome = [];
  const now = new Date();
  rows.forEach((r) => {
    const raw = clean_(r.serial);
    if (!raw) return;
    const serial = normalizeSerial_(raw);
    if (!SERIAL_RE.test(serial)) { invalid.push(raw); return; }
    const home = findHome(r.home);
    if (!home) { noHome.push(serial); return; }
    if (existing.has(serial)) { skipped++; return; }
    existing.add(serial);
    appendRow_('Devices', {
      serial: serial, status: STATUS_HOME, department_id: home, holder_department_id: '',
      receiver_name: '', receiver_phone: '', last_movement_at: '', notes: '', added_at: now,
    });
    added++;
  });
  if (rows.length === 1) {
    if (invalid.length) throw new Error(SERIAL_FORMAT_ERROR);
    if (noHome.length) throw new Error('יש לבחור מחלקת בית למסופון');
    if (skipped) throw new Error('מסופון ' + normalizeSerial_(rows[0].serial) + ' כבר קיים במלאי');
  }
  return {
    added: added, skipped: skipped, invalid: invalid.slice(0, 10), invalidCount: invalid.length,
    noHome: noHome.slice(0, 10), noHomeCount: noHome.length,
  };
}

function removeDevice_(serial) {
  const device = findDevice_(serial);
  if (!device) throw new Error('המסופון לא נמצא');
  if (isLent_(device)) throw new Error('לא ניתן להסיר מסופון מושאל – יש להחזיר אותו קודם');
  SpreadsheetApp.getActive().getSheetByName('Devices').deleteRow(device._row);
  return {};
}

// ---------- Departments ----------

function importDepartments_(rows, single) {
  const depts = readTable_('Departments');
  const codes = new Set(depts.map((d) => String(d.code).trim()).filter(String));
  const names = new Set(depts.map((d) => String(d.name).trim()));
  let nextNum = depts.reduce((max, d) => {
    const n = parseInt(String(d.dept_id).replace(/\D/g, ''), 10);
    return isNaN(n) ? max : Math.max(max, n);
  }, 0) + 1;
  let added = 0;
  let skipped = 0;
  const now = new Date();
  rows.forEach((r) => {
    const name = String(r.name || '').trim();
    const code = String(r.code || '').trim();
    if (!name) return;
    if ((code && codes.has(code)) || names.has(name)) {
      if (single) throw new Error(code && codes.has(code) ? 'קוד מחלקה ' + code + ' כבר קיים ברשימה' : 'המחלקה ' + name + ' כבר קיימת ברשימה');
      skipped++;
      return;
    }
    if (code) codes.add(code);
    if (name) names.add(name);
    appendRow_('Departments', {
      dept_id: 'D' + ('00' + nextNum++).slice(-3), name: name, code: code,
      password: String(r.password || '').trim(), active: true, created_at: now,
    });
    added++;
  });
  return { added: added, skipped: skipped };
}

function setDepartmentActive_(id, active) {
  const dept = readTable_('Departments').find((d) => String(d.dept_id) === String(id));
  if (!dept) throw new Error('המחלקה לא נמצאה');
  updateRow_('Departments', dept._row, { active: !!active });
  return {};
}

function removeDepartment_(id) {
  const dept = readTable_('Departments').find((d) => String(d.dept_id) === String(id));
  if (!dept) throw new Error('המחלקה לא נמצאה');
  const holds = readTable_('Devices').some((d) =>
    clean_(d.department_id) === String(id) || clean_(d.holder_department_id) === String(id));
  if (holds) throw new Error('למחלקה יש מסופונים (בבית או מושאלים) – לא ניתן להסיר אותה');
  const used = readTable_('Movements').some((m) =>
    String(m.from_department_id) === String(id) || String(m.to_department_id) === String(id));
  if (used) throw new Error('למחלקה יש היסטוריית תנועות – אפשר רק להפוך אותה ללא פעילה');
  SpreadsheetApp.getActive().getSheetByName('Departments').deleteRow(dept._row);
  return {};
}

// ---------- Managers ----------

function listAdmins_() {
  return {
    admins: readTable_('Admins').map((a) => ({
      id: String(a.admin_id), username: String(a.username), fullName: String(a.full_name),
      active: isActive_(a.active), createdAt: ts_(a.created_at),
    })),
  };
}

function addAdmin_(req) {
  const username = String(req.username || '').trim();
  const password = String(req.password || '').trim();
  const fullName = String(req.fullName || '').trim();
  if (!username || !password) throw new Error('יש להזין שם משתמש וסיסמה');
  if (password.length < 4) throw new Error('הסיסמה צריכה להכיל לפחות 4 תווים');
  const admins = readTable_('Admins');
  if (admins.some((a) => String(a.username).trim().toLowerCase() === username.toLowerCase())) {
    throw new Error('שם המשתמש ' + username + ' כבר קיים');
  }
  const nextNum = admins.reduce((max, a) => {
    const n = parseInt(String(a.admin_id).replace(/\D/g, ''), 10);
    return isNaN(n) ? max : Math.max(max, n);
  }, 0) + 1;
  appendRow_('Admins', {
    admin_id: 'A' + ('00' + nextNum).slice(-3), username: username, password: password,
    full_name: fullName || username, active: true, created_at: new Date(),
  });
  return {};
}

function setAdminActive_(session, id, active) {
  const admins = readTable_('Admins');
  const admin = admins.find((a) => String(a.admin_id) === String(id));
  if (!admin) throw new Error('המנהל לא נמצא');
  if (!active) {
    if (String(id) === session.id) throw new Error('לא ניתן להשבית את המשתמש שאיתו התחברת');
    const othersActive = admins.filter((a) => isActive_(a.active) && String(a.admin_id) !== String(id)).length;
    if (othersActive === 0) throw new Error('חייב להישאר לפחות מנהל פעיל אחד');
  }
  updateRow_('Admins', admin._row, { active: !!active });
  return {};
}

function setPassword_(tab, idCol, id, password) {
  const pw = String(password || '').trim();
  if (pw.length < 4) throw new Error('הסיסמה צריכה להכיל לפחות 4 תווים');
  const rec = readTable_(tab).find((r) => String(r[idCol]) === String(id));
  if (!rec) throw new Error('המשתמש לא נמצא');
  updateRow_(tab, rec._row, { password: pw });
  return {};
}

// ---------- Sheet helpers ----------

function sheet_(name) {
  const sh = SpreadsheetApp.getActive().getSheetByName(name);
  if (!sh) throw new Error('Missing tab: ' + name);
  return sh;
}

function headers_(sh) {
  return sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].map(String);
}

function readTable_(name) {
  const sh = sheet_(name);
  const values = sh.getDataRange().getValues();
  const headers = values[0].map(String);
  return values.slice(1).map((row, i) => {
    const o = { _row: i + 2 };
    headers.forEach((h, j) => { o[h] = row[j] === null || row[j] === undefined ? '' : row[j]; });
    return o;
  }).filter((o) => headers.some((h) => o[h] !== ''));
}

function appendRow_(name, obj) {
  const sh = sheet_(name);
  const headers = headers_(sh);
  const row = sh.getLastRow() + 1;
  writeRow_(sh, headers, row, headers.map((h) => (obj[h] === undefined ? '' : obj[h])));
}

// Writes only the changed cells, so formulas and extra columns you add to the row are left alone
function updateRow_(name, rowNum, changes) {
  const sh = sheet_(name);
  const headers = headers_(sh);
  headers.forEach((h, i) => {
    if (!(h in changes)) return;
    const cell = sh.getRange(rowNum, i + 1);
    let v = changes[h];
    if (TEXT_COLUMNS.indexOf(h) >= 0) { cell.setNumberFormat('@'); if (v !== '') v = String(v); }
    if (DATE_COLUMNS.indexOf(h) >= 0) cell.setNumberFormat('yyyy-mm-dd hh:mm');
    cell.setValue(v);
  });
}

function writeRow_(sh, headers, rowNum, values) {
  headers.forEach((h, i) => {
    if (TEXT_COLUMNS.indexOf(h) >= 0) sh.getRange(rowNum, i + 1).setNumberFormat('@');
    if (DATE_COLUMNS.indexOf(h) >= 0) sh.getRange(rowNum, i + 1).setNumberFormat('yyyy-mm-dd hh:mm');
  });
  sh.getRange(rowNum, 1, 1, headers.length).setValues([values.map((v, i) =>
    TEXT_COLUMNS.indexOf(headers[i]) >= 0 && v !== '' ? String(v) : v)]);
}

// ---------- Small helpers ----------

function withLock_(fn) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) throw new Error('המערכת עמוסה כרגע – נסה שוב בעוד רגע');
  try {
    return fn();
  } finally {
    SpreadsheetApp.flush();
    lock.releaseLock();
  }
}

function isActive_(v) {
  return v === true || ['TRUE', 'YES', '1', 'כן'].indexOf(clean_(v).toUpperCase()) >= 0;
}

// Sheet cell as text, without stray spaces or invisible characters (e.g. pasted RTL marks)
function clean_(v) {
  return String(v === null || v === undefined ? '' : v).replace(/[\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g, '').trim();
}

function ts_(v) {
  if (v instanceof Date) return v.getTime();
  if (!v) return 0;
  const t = new Date(v).getTime();
  return isNaN(t) ? 0 : t;
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
