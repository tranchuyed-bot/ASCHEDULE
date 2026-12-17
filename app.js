'use strict';

const DAY_LABELS = { '1': 'Thứ 2', '2': 'Thứ 3', '3': 'Thứ 4', '4': 'Thứ 5', '5': 'Thứ 6', '6': 'Thứ 7', '7': 'Chủ nhật' };
const DAY_SHORT = { '1': 'T2', '2': 'T3', '3': 'T4', '4': 'T5', '5': 'T6', '6': 'T7', '7': 'CN' };
const WORK_ISO_DAYS = new Set(['3', '5', '6']);
const WORK_START_MIN = 13 * 60;
const WORK_END_MIN = 17 * 60 + 30;
const PRESET_REMINDS = new Set([0, 5, 10, 15, 30, 60, 1440]);

const STORE_KEY = 'litemail_schedule_cfg_v1';
const CACHE_KEY = 'litemail_schedule_cache_v1';
const UI_KEY = 'litemail_schedule_ui_v1';
const DEFAULT_URL = '';

const MAX_SEMESTER_WEEKS = 60;
const FETCH_TIMEOUT_GET_MS = 20000;
const FETCH_TIMEOUT_POST_MS = 25000;

const PALETTE = [
  { color: '#dc2626', bg: '#fef2f2', border: '#fca5a5' },
  { color: '#2563eb', bg: '#eff6ff', border: '#93c5fd' },
  { color: '#7c3aed', bg: '#f5f3ff', border: '#c4b5fd' },
  { color: '#ea580c', bg: '#fff7ed', border: '#fdba74' },
  { color: '#0d9488', bg: '#f0fdfa', border: '#5eead4' },
  { color: '#16a34a', bg: '#f0fdf4', border: '#86efac' },
  { color: '#ca8a04', bg: '#fefce8', border: '#fde047' },
  { color: '#db2777', bg: '#fdf2f8', border: '#f9a8d4' }
];

let items = [];
let colorMap = {};
let isDemo = false;
let isUsingCache = false;
let cacheTimestamp = '';
let editingId = null;
let formType = 'weekly';
let formInitialSnap = '';
let serverMeta = null;
let isSaving = false;
let loadSeq = 0;
let lastRenderedMinute = '';

let currentDetailId = null;
let currentDetailOcc = '';

let weekMode = 'specific';
let selectedWeekMon = '';
let onceFilter = 'all';

// ==================== SAFE STORAGE ====================
function safeStorageGet(key, fallback) {
  try {
    const raw = window.localStorage.getItem(key);
    if (raw === null || raw === undefined) return fallback;
    const parsed = JSON.parse(raw);
    return (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) ? parsed : fallback;
  } catch (_err) {
    return fallback;
  }
}

function safeStorageSet(key, value) {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch (_err) {
    return false;
  }
}

function safeStorageRemove(key) {
  try {
    window.localStorage.removeItem(key);
    return true;
  } catch (_err) {
    return false;
  }
}

function saveUiPrefs() {
  safeStorageSet(UI_KEY, {
    showWork: Boolean(document.getElementById('toggleWork').checked),
    weekMode: weekMode
  });
}

function loadUiPrefs() {
  const ui = safeStorageGet(UI_KEY, {});
  if (ui.showWork) {
    document.getElementById('toggleWork').checked = true;
    document.body.classList.add('show-work');
  }
  if (ui.weekMode === 'overview' || ui.weekMode === 'specific') {
    weekMode = ui.weekMode;
  }
}

// ==================== DATE & TIME HELPERS (VIETNAM UTC+7) ====================
function isValidIsoDate(s) {
  const m = String(s || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return false;
  const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
  if (y < 1970 || y > 2100 || mo < 1 || mo > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.getUTCFullYear() === y && (dt.getUTCMonth() + 1) === mo && dt.getUTCDate() === d;
}

function getVNNowParts() {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Ho_Chi_Minh',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hour12: false
  }).formatToParts(new Date());
  const m = {};
  parts.forEach((p) => { m[p.type] = p.value; });
  const dateStr = `${m.year}-${m.month}-${m.day}`;
  const hh = m.hour === '24' ? '00' : m.hour;
  return {
    dateStr,
    isoDay: getIsoDayFromStr(dateStr),
    hm: `${hh}:${m.minute}`
  };
}

function addDaysStr(dateStr, days) {
  if (!isValidIsoDate(dateStr)) return dateStr;
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
}

function diffDaysStr(aStr, bStr) {
  if (!isValidIsoDate(aStr) || !isValidIsoDate(bStr)) return 0;
  const [ay, am, ad] = aStr.split('-').map(Number);
  const [by, bm, bd] = bStr.split('-').map(Number);
  return Math.round((Date.UTC(ay, am - 1, ad) - Date.UTC(by, bm - 1, bd)) / 86400000);
}

function getIsoDayFromStr(dateStr) {
  if (!isValidIsoDate(dateStr)) return '1';
  const [y, m, d] = dateStr.split('-').map(Number);
  const wd = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return String(wd === 0 ? 7 : wd);
}

function getWeekMondayStr(dateStr) {
  if (!isValidIsoDate(dateStr)) return getWeekMondayStr(getVNNowParts().dateStr);
  const iso = Number(getIsoDayFromStr(dateStr));
  return addDaysStr(dateStr, 1 - iso);
}

function getNextOccurrenceDate(isoDay, fromDateStr) {
  if (!/^[1-7]$/.test(String(isoDay)) || !isValidIsoDate(fromDateStr)) return '';
  let cur = fromDateStr;
  let guard = 0;
  while (getIsoDayFromStr(cur) !== String(isoDay) && guard < 7) {
    cur = addDaysStr(cur, 1);
    guard++;
  }
  return cur;
}

function formatDateVN(dateStr) {
  const p = String(dateStr || '').split('-');
  return p.length === 3 ? `${p[2]}/${p[1]}/${p[0]}` : String(dateStr || '');
}

function formatDM(dateStr) {
  const p = String(dateStr || '').split('-');
  return p.length === 3 ? `${p[2]}/${p[1]}` : String(dateStr || '');
}

function formatDMYShort(dateStr) {
  const p = String(dateStr || '').split('-');
  return p.length === 3 ? `${p[2]}/${p[1]}/${p[0].slice(-2)}` : String(dateStr || '');
}

function normTime(val) {
  const s = String(val || '').trim();
  if (!s) return '';
  const m = s.match(/^(\d{1,2}):(\d{2})(?::\d{2})?\s*(AM|PM|SA|CH)?$/i);
  if (!m) return '';
  let hh = Number(m[1]);
  const mm = Number(m[2]);
  const ap = (m[3] || '').toUpperCase();
  if ((ap === 'PM' || ap === 'CH') && hh < 12) hh += 12;
  if ((ap === 'AM' || ap === 'SA') && hh === 12) hh = 0;
  if (hh < 0 || hh > 23 || mm < 0 || mm > 59) return '';
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

function normDayOrDate(val, type) {
  const s = String(val || '').trim();
  if (type === 'weekly') {
    if (/^[1-7]$/.test(s)) return s;
    const low = s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    if (/^(cn|chu nhat|sun|sunday)$/.test(low)) return '7';
    const m = low.match(/(?:thu|t)\s*([2-7])/);
    if (m) return String(Number(m[1]) - 1);
    return '';
  }
  if (isValidIsoDate(s)) return s;
  const iso = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/);
  if (iso) {
    const cand = `${iso[1]}-${String(Number(iso[2])).padStart(2, '0')}-${String(Number(iso[3])).padStart(2, '0')}`;
    return isValidIsoDate(cand) ? cand : '';
  }
  const vn = s.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{2,4})$/);
  if (vn) {
    const y = vn[3].length === 2 ? `20${vn[3]}` : vn[3];
    const cand = `${y}-${String(Number(vn[2])).padStart(2, '0')}-${String(Number(vn[1])).padStart(2, '0')}`;
    return isValidIsoDate(cand) ? cand : '';
  }
  return '';
}

function toBool(v) {
  if (typeof v === 'boolean') return v;
  if (typeof v === 'number') return v !== 0;
  const s = String(v || '').trim().toLowerCase();
  return s !== '' && s !== 'false' && s !== '0' && s !== 'no' && s !== 'off';
}

function timeToMin(hm) {
  const m = String(hm || '').match(/^(\d{1,2}):(\d{2})$/);
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

function compareByTime(a, b) {
  const am = timeToMin(a.start_time);
  const bm = timeToMin(b.start_time);
  if (am === null && bm === null) return 0;
  if (am === null) return 1;
  if (bm === null) return -1;
  return am - bm;
}

function getSlotKey(startTime) {
  const mins = timeToMin(startTime);
  if (mins === null || mins < 720) return 'morning';
  if (mins < 1050) return 'afternoon';
  return 'evening';
}

function hitsWorkShift(it) {
  const sMin = timeToMin(it.start_time);
  if (sMin === null) return false;
  const eMin = timeToMin(it.end_time);
  if (eMin !== null && eMin > sMin) {
    return sMin < WORK_END_MIN && eMin > WORK_START_MIN;
  }
  return sMin >= 720 && sMin < WORK_END_MIN;
}

function getItemTimingState(it, today) {
  const nowMin = timeToMin(today.hm);
  const sMin = timeToMin(it.start_time);
  const eMin = timeToMin(it.end_time);
  if (nowMin === null || sMin === null) return 'upcoming';
  if (eMin !== null && eMin > sMin) {
    if (nowMin >= sMin && nowMin < eMin) return 'live';
    if (nowMin >= eMin) return 'past';
    return 'upcoming';
  }
  return nowMin > sMin ? 'past' : 'upcoming';
}

// ==================== NORMALIZE ITEMS ====================
function normalizeItem(raw, idx = 0) {
  if (!raw || typeof raw !== 'object') return null;
  const type = String(raw.type || 'weekly').trim().toLowerCase() === 'once' ? 'once' : 'weekly';
  const id = String(raw.id || `item_${idx}`).trim();
  const title = String(raw.title || '(Chưa đặt tên)').trim();
  const dayOrDate = normDayOrDate(raw.day_or_date, type);
  const startTime = normTime(raw.start_time);
  const endTime = normTime(raw.end_time);
  const rmNum = Number(raw.remind_min);
  const remindMin = Number.isFinite(rmNum) && rmNum >= 0 ? Math.min(10080, Math.round(rmNum)) : 15;
  return {
    id,
    type,
    title,
    day_or_date: dayOrDate,
    start_time: startTime,
    end_time: endTime,
    remind_min: remindMin,
    note: String(raw.note || '').trim(),
    active: toBool(raw.active),
    last_sent: String(raw.last_sent || '').trim(),
    created_at: String(raw.created_at || '').trim()
  };
}

function normalizeItemList(list) {
  if (!Array.isArray(list)) return [];
  return list.map((x, i) => normalizeItem(x, i)).filter(Boolean);
}

// ==================== NOTE / RANGE / METADATA HELPERS ====================
const RANGE_TAG_RE = /\[tu:(\d{4}-\d{2}-\d{2})\s+den:(\d{4}-\d{2}-\d{2})\]/i;
const RANGE_TAG_GLOBAL_RE = /\s*\[tu:\d{4}-\d{2}-\d{2}\s+den:\d{4}-\d{2}-\d{2}\]/gi;

function extractDateRange(note) {
  const m = String(note || '').match(RANGE_TAG_RE);
  if (!m) return null;
  if (!isValidIsoDate(m[1]) || !isValidIsoDate(m[2]) || m[1] > m[2]) return null;
  return { from: m[1], to: m[2] };
}

function isInDateRange(note, dateStr) {
  const r = extractDateRange(note);
  if (!r) return true;
  return dateStr >= r.from && dateStr <= r.to;
}

function cleanNoteText(note) {
  return String(note || '').replace(RANGE_TAG_GLOBAL_RE, '').trim();
}

function buildNoteWithRange(rawNote, fromStr, toStr) {
  const cleaned = cleanNoteText(rawNote);
  if (fromStr && toStr) {
    return (cleaned ? cleaned + ' ' : '') + `[tu:${fromStr} den:${toStr}]`;
  }
  return cleaned;
}

function getOccurrencesInRange(isoDay, fromStr, toStr) {
  const out = [];
  if (!/^[1-7]$/.test(String(isoDay)) || !isValidIsoDate(fromStr) || !isValidIsoDate(toStr) || fromStr > toStr) return out;
  let cur = fromStr;
  let guard = 0;
  while (getIsoDayFromStr(cur) !== String(isoDay) && guard < 7) {
    cur = addDaysStr(cur, 1);
    guard++;
  }
  let safety = 0;
  while (cur <= toStr && safety < 200) {
    out.push(cur);
    cur = addDaysStr(cur, 7);
    safety++;
  }
  return out;
}

function extractRoomFromNote(note) {
  const clean = cleanNoteText(note);
  const parts = clean.split(/\s*•\s*/).map((s) => s.trim()).filter(Boolean);
  for (const p of parts) {
    const m = p.match(/^(?:Phòng\/Sân|Phòng học|Phòng|Sân)\s*:\s*(.+)$/i) ||
              p.match(/^Phòng\s+([A-Za-z0-9.-]+)$/i) ||
              p.match(/^P\.\s*([A-Za-z0-9.-]+)$/i);
    if (m) {
      const val = m[1].trim();
      if (val && !/chưa có/i.test(val) && !/^https?:\/\//i.test(val)) return val;
    }
  }
  return '';
}

function extractCode(title) {
  const paren = String(title || '').match(/\(([A-Z]{2,6}\d{3,5})\)/i);
  if (paren) return paren[1].toUpperCase();
  const plain = String(title || '').match(/\b([A-Z]{2,6}\d{3,5})\b/i);
  return plain ? plain[1].toUpperCase() : '';
}

function displayTitle(title) {
  const code = extractCode(title);
  if (!code) return String(title || '');
  const stripped = String(title || '').replace(new RegExp(`\\s*\\(${code}\\)`, 'i'), '').trim();
  return stripped || String(title || '');
}

function getTypeBadge(it) {
  const t = String(it.title || '');
  if (it.type === 'once') {
    if (/thi|sát hạch|kiem tra|kiểm tra/i.test(t)) return { label: 'THI', cls: 'badge-tn' };
    return { label: '1 LẦN', cls: 'badge-once' };
  }
  if (/\(TH\)/i.test(t) && /thí nghiệm/i.test(t)) return { label: 'TN', cls: 'badge-tn' };
  if (/\(TH\)|thực hành/i.test(t)) return { label: 'TH', cls: 'badge-th' };
  return { label: 'LT', cls: 'badge-lt' };
}

function buildColorMap(list) {
  const keys = Array.from(new Set(list.map((it) => extractCode(it.title) || it.title.toLowerCase().trim()))).sort();
  const map = {};
  keys.forEach((k, idx) => { map[k] = PALETTE[idx % PALETTE.length]; });
  return map;
}

function getItemTheme(it) {
  if (it.type === 'once' && /thi|sát hạch/i.test(it.title)) {
    return { color: '#dc2626', bg: '#fef2f2', border: '#fca5a5' };
  }
  const key = extractCode(it.title) || it.title.toLowerCase().trim();
  return colorMap[key] || PALETTE[1];
}

function remindLabel(min) {
  const n = Number(min) || 0;
  if (n === 0) return 'Đúng giờ';
  if (n === 1440) return 'Trước 1 ngày';
  if (n > 1440 && n % 1440 === 0) return `Trước ${n / 1440} ngày`;
  if (n >= 60 && n % 60 === 0) return `Trước ${n / 60} giờ`;
  if (n >= 60) return `Trước ${Math.floor(n / 60)}g ${n % 60}p`;
  return `Trước ${n}p`;
}

function formatLastSent(raw) {
  const m = String(raw || '').match(/^(\d{4}-\d{2}-\d{2})\|(\d{2}:\d{2})\|(\d+)$/);
  if (!m) return String(raw || '');
  return `${formatDateVN(m[1])} lúc ${m[2]} (${remindLabel(Number(m[3]))})`;
}

function getSemesterInfo(list) {
  const ranges = list
    .filter((it) => it.type === 'weekly')
    .map((it) => extractDateRange(it.note))
    .filter(Boolean);
  if (!ranges.length) return null;
  const minFrom = ranges.map((r) => r.from).sort()[0];
  const maxTo = ranges.map((r) => r.to).sort().pop();
  const minMon = getWeekMondayStr(minFrom);
  const maxMon = getWeekMondayStr(maxTo);
  const rawWeeks = Math.floor(diffDaysStr(maxMon, minMon) / 7) + 1;
  const totalWeeks = Math.max(1, Math.min(MAX_SEMESTER_WEEKS, rawWeeks));
  return { minFrom, maxTo, minMon, maxMon, totalWeeks, truncated: rawWeeks > MAX_SEMESTER_WEEKS };
}

function countSessionsInWeek(weekMonStr) {
  let cnt = 0;
  let activeCnt = 0;
  for (let i = 0; i < 7; i++) {
    const dStr = addDaysStr(weekMonStr, i);
    const iso = getIsoDayFromStr(dStr);
    items.forEach((it) => {
      const hit = (it.type === 'weekly' && it.day_or_date === iso && isInDateRange(it.note, dStr)) ||
                  (it.type === 'once' && it.day_or_date === dStr);
      if (hit) {
        cnt++;
        if (it.active) activeCnt++;
      }
    });
  }
  return { cnt, activeCnt };
}

// ==================== SAFE ESCAPING & LINK FORMATTING ====================
function esc(s) {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatNote(note) {
  const raw = String(note || '');
  const re = /https?:\/\/[^\s<>"')]+/gi;
  let out = '';
  let last = 0;
  let m;
  while ((m = re.exec(raw)) !== null) {
    out += esc(raw.slice(last, m.index));
    let urlStr = m[0];
    let trail = '';
    while (urlStr.length > 0 && /[.,;:!?\]}>]$/.test(urlStr)) {
      trail = urlStr.slice(-1) + trail;
      urlStr = urlStr.slice(0, -1);
    }
    let validUrl = null;
    try {
      const parsed = new URL(urlStr);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        validUrl = parsed.href;
      }
    } catch (_err) {}
    if (validUrl) {
      out += `<a href="${esc(validUrl)}" target="_blank" rel="noopener noreferrer">${esc(urlStr)}</a>${esc(trail)}`;
    } else {
      out += esc(m[0]);
    }
    last = re.lastIndex;
  }
  return out + esc(raw.slice(last));
}

function toast(msg, kind = '') {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.className = 'toast show' + (kind ? ' ' + kind : '');
  clearTimeout(el._t);
  el._t = setTimeout(() => { el.classList.remove('show'); }, 3200);
}

// ==================== CONFIG, CACHE & API ====================
function normalizeWebAppUrl(raw) {
  const s = String(raw || '').replace(/\s+/g, '');
  if (!s) return '';
  if (/^AKfycb[A-Za-z0-9_-]{20,}$/.test(s)) {
    return `https://script.google.com/macros/s/${s}/exec`;
  }
  const base = s.split(/[?#]/)[0].replace(/\/+$/, '');
  if (/^https:\/\/script\.google\.com\/(?:a\/[^/]+\/)?macros\/s\/[^/]+\/exec$/i.test(base)) {
    return base;
  }
  return base;
}

function inspectUrl(raw) {
  const norm = normalizeWebAppUrl(raw);
  if (!norm) return { ok: false, url: '', hint: 'Hỗ trợ dán link /exec hoặc mã AKfycb... (tự động ghép URL).', cls: '' };
  if (/docs\.google\.com\/spreadsheets/i.test(norm)) {
    return { ok: false, url: norm, hint: 'Đây là link bảng tính Google Sheets, không phải Web App URL. Hãy lấy link ở Triển khai → Quản lý bản triển khai.', cls: 'warn' };
  }
  if (/\/dev$/i.test(norm)) {
    return { ok: false, url: norm, hint: 'Bạn đang dán link /dev (chỉ chạy cho chủ tài khoản). Hãy dùng link kết thúc bằng /exec.', cls: 'warn' };
  }
  if (!norm.startsWith('https://script.google.com/')) {
    return { ok: false, url: norm, hint: 'URL phải bắt đầu bằng https://script.google.com/ hoặc dán mã AKfycb...', cls: 'warn' };
  }
  if (!norm.endsWith('/exec')) {
    return { ok: false, url: norm, hint: 'URL triển khai đúng phải kết thúc bằng /exec.', cls: 'warn' };
  }
  return { ok: true, url: norm, hint: 'URL hợp lệ (/exec).', cls: 'ok' };
}

function getConfig() {
  return safeStorageGet(STORE_KEY, {});
}

function getActiveCreds() {
  const c = getConfig();
  return { url: normalizeWebAppUrl(c.url || DEFAULT_URL), key: String(c.key || '').trim() };
}

function hasConfig() {
  const c = getActiveCreds();
  return Boolean(c.url && c.key && inspectUrl(c.url).ok);
}

function saveCache(list, meta) {
  const savedAt = new Date().toISOString();
  safeStorageSet(CACHE_KEY, { items: list, meta: meta || null, savedAt });
  cacheTimestamp = savedAt;
  updateCacheInfoUI();
}

function loadCache() {
  const c = safeStorageGet(CACHE_KEY, null);
  if (!c || !Array.isArray(c.items)) return null;
  return { items: normalizeItemList(c.items), meta: c.meta || null, savedAt: String(c.savedAt || '') };
}

function formatCacheTime(isoStr) {
  if (!isoStr) return '';
  const d = new Date(isoStr);
  if (isNaN(d.getTime())) return '';
  return new Intl.DateTimeFormat('vi-VN', {
    timeZone: 'Asia/Ho_Chi_Minh',
    hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit'
  }).format(d);
}

function updateCacheInfoUI() {
  const el = document.getElementById('cacheInfoText');
  if (!el) return;
  const c = loadCache();
  if (c && c.savedAt) {
    el.textContent = `Bản lưu tạm trên máy: ${c.items.length} lịch (cập nhật lúc ${formatCacheTime(c.savedAt)}). Không lưu API_KEY trong bản sao lưu.`;
  } else {
    el.textContent = 'Chưa có bản lưu tạm trên trình duyệt này. Dữ liệu sẽ tự lưu sau khi kết nối thành công.';
  }
}

function getDemoItems() {
  const today = getVNNowParts();
  const nextWeek = addDaysStr(today.dateStr, 2);
  const hkStart = addDaysStr(getWeekMondayStr(today.dateStr), 14);
  const hkEnd = addDaysStr(hkStart, 42);
  return normalizeItemList([
    { id: 'demo_1', type: 'weekly', title: 'Tiếng Anh giao tiếp (ENG101) (mẫu)', day_or_date: today.isoDay, start_time: '07:00', end_time: '10:35', remind_min: 15, note: 'Phòng: B1.02 — mang giáo trình', active: true },
    { id: 'demo_2', type: 'weekly', title: 'Lập trình Web (WEB201) (mẫu)', day_or_date: '3', start_time: '13:00', end_time: '16:35', remind_min: 30, note: `Phòng: Lab 3 [tu:${hkStart} den:${hkEnd}]`, active: true },
    { id: 'demo_3', type: 'weekly', title: 'Thực hành Cơ sở dữ liệu (TH) (DB102) (mẫu)', day_or_date: '5', start_time: '13:00', end_time: '16:35', remind_min: 15, note: `Phòng: Máy 2 [tu:${hkStart} den:${hkEnd}]`, active: true },
    { id: 'demo_4', type: 'once', title: 'Hạn nộp bài tập lớn (mẫu)', day_or_date: today.dateStr, start_time: '19:30', end_time: '', remind_min: 60, note: 'Nộp PDF lên LMS', active: true },
    { id: 'demo_5', type: 'once', title: 'Thi giữa kỳ Toán (mẫu)', day_or_date: nextWeek, start_time: '07:30', end_time: '09:00', remind_min: 1440, note: 'Phòng: 2A27', active: true }
  ]);
}

async function fetchWithTimeout(url, options, timeoutMs) {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    throw new Error('Thiết bị đang ngoại tuyến (mất mạng). Kiểm tra Wi-Fi/4G rồi thử lại.');
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: ctrl.signal });
  } catch (err) {
    if (err && err.name === 'AbortError') {
      throw new Error('Quá thời gian chờ máy chủ Apps Script (timeout). Thử bấm Làm mới lại.');
    }
    throw new Error('Không kết nối được tới Apps Script (kiểm tra mạng hoặc quyền truy cập "Bất kỳ ai (Anyone)").');
  } finally {
    clearTimeout(timer);
  }
}

async function parseAppsScriptResponse(res) {
  const text = await res.text();
  if (!res.ok && !text.trim().startsWith('{')) {
    if (res.status === 401 || res.status === 403) {
      throw new Error(`Bị từ chối quyền (${res.status}). Đặt quyền truy cập Web App là "Bất kỳ ai (Anyone)".`);
    }
    if (res.status === 404) {
      throw new Error('Không tìm thấy Web App (404). Kiểm tra lại Deployment ID / URL /exec.');
    }
    throw new Error(`Lỗi máy chủ HTTP ${res.status}.`);
  }
  let data;
  try {
    data = JSON.parse(text);
  } catch (_err) {
    throw new Error('Máy chủ không trả về JSON. Kiểm tra URL kết thúc bằng /exec và quyền truy cập Web App là "Bất kỳ ai (Anyone)".');
  }
  if (!data || !data.ok) {
    throw new Error((data && data.error) || 'Lỗi không rõ từ Apps Script.');
  }
  return data;
}

async function apiGet(action, credsOverride = null) {
  const c = credsOverride || getActiveCreds();
  const url = `${c.url}?action=${encodeURIComponent(action)}&key=${encodeURIComponent(c.key)}&_t=${Date.now()}`;
  const res = await fetchWithTimeout(url, { method: 'GET', redirect: 'follow' }, FETCH_TIMEOUT_GET_MS);
  return parseAppsScriptResponse(res);
}

async function apiPost(payload) {
  const c = getActiveCreds();
  const res = await fetchWithTimeout(c.url, {
    method: 'POST',
    redirect: 'follow',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify({ ...payload, key: c.key })
  }, FETCH_TIMEOUT_POST_MS);
  return parseAppsScriptResponse(res);
}

function setConnStatus(dotCls, text) {
  document.getElementById('connDot').className = 'dot ' + dotCls;
  document.getElementById('connText').textContent = text;
}

function showSyncError(msg) {
  document.getElementById('syncErrorText').textContent = msg;
  document.getElementById('syncErrorBanner').classList.add('show');
}

function hideSyncError() {
  document.getElementById('syncErrorBanner').classList.remove('show');
}

async function loadData(opts = {}) {
  const seq = ++loadSeq;
  const demoBanner = document.getElementById('demoBanner');
  const settingsInfo = document.getElementById('settingsConnInfo');

  if (!hasConfig()) {
    isDemo = true;
    isUsingCache = false;
    hideSyncError();
    items = getDemoItems();
    colorMap = buildColorMap(items);
    demoBanner.classList.add('show');
    setConnStatus('demo', 'Chế độ xem thử');
    settingsInfo.className = 'info-box';
    settingsInfo.innerHTML =
      'Thông tin kết nối chỉ lưu cục bộ trên trình duyệt này (<b>localStorage</b>) — không nằm trong code GitHub. Người khác mở link công khai sẽ chỉ thấy dữ liệu mẫu.';
    renderAll();
    return;
  }

  isDemo = false;
  demoBanner.classList.remove('show');

  if (!opts.silent && items.length === 0) {
    const cached = loadCache();
    if (cached && cached.items.length > 0) {
      items = cached.items;
      serverMeta = cached.meta;
      cacheTimestamp = cached.savedAt;
      isUsingCache = true;
      colorMap = buildColorMap(items);
      setConnStatus('warn', `Bản tạm ${formatCacheTime(cached.savedAt)} • đang đồng bộ...`);
      renderAll();
    }
  }

  const btn = document.getElementById('btnRefresh');
  btn.disabled = true;
  if (!isUsingCache) setConnStatus('warn', 'Đang đồng bộ...');

  try {
    const data = await apiGet('list');
    if (seq !== loadSeq) return;
    items = normalizeItemList(data.items);
    colorMap = buildColorMap(items);
    serverMeta = { digestTime: data.digestTime || '07:00', serverTime: data.serverTime || '' };
    isUsingCache = false;
    saveCache(items, serverMeta);
    hideSyncError();
    setConnStatus('ok', `Đã đồng bộ • Bản tin ${serverMeta.digestTime}`);
    settingsInfo.className = 'info-box ok';
    settingsInfo.innerHTML =
      `<b>Đang kết nối Google Sheets thành công.</b> Giờ máy chủ VN: <code>${esc(serverMeta.serverTime)}</code> • Bản tin sáng: <b>${esc(serverMeta.digestTime)}</b>.`;
    renderAll();
  } catch (err) {
    if (seq !== loadSeq) return;
    const msg = err.message || 'Lỗi kết nối không xác định.';
    const cached = loadCache();
    if (items.length === 0 && cached && cached.items.length > 0) {
      items = cached.items;
      serverMeta = cached.meta;
      cacheTimestamp = cached.savedAt;
      isUsingCache = true;
      colorMap = buildColorMap(items);
      renderAll();
    }
    if (isUsingCache) {
      setConnStatus('warn', `Ngoại tuyến • bản tạm ${formatCacheTime(cacheTimestamp)}`);
      showSyncError(`Chưa đồng bộ được (${msg}) — đang hiển thị bản lưu tạm lúc ${formatCacheTime(cacheTimestamp)}.`);
    } else {
      setConnStatus('err', 'Lỗi kết nối');
      showSyncError('Lỗi đồng bộ Google Sheets: ' + msg);
    }
    settingsInfo.className = 'info-box err';
    settingsInfo.innerHTML = `<b>Chưa kết nối được:</b> ${esc(msg)}`;
    if (!opts.silent) toast('Lỗi tải dữ liệu: ' + msg, 'err');
  } finally {
    if (seq === loadSeq) btn.disabled = false;
  }
}

// ==================== NAVIGATION ====================
function switchTab(name) {
  document.querySelectorAll('.tab-btn').forEach((b) => {
    const active = b.dataset.tab === name;
    b.classList.toggle('active', active);
    b.setAttribute('aria-selected', active ? 'true' : 'false');
  });
  document.querySelectorAll('.panel').forEach((p) => {
    p.classList.toggle('active', p.id === `panel-${name}`);
  });
}

function jumpToSemesterStart() {
  const sem = getSemesterInfo(items);
  if (!sem) return;
  weekMode = 'specific';
  selectedWeekMon = sem.minMon;
  saveUiPrefs();
  switchTab('week');
  renderWeek(getVNNowParts());
}

// ==================== MASTER RENDER ====================
function renderAll() {
  try {
    const today = getVNNowParts();
    lastRenderedMinute = `${today.dateStr}|${today.hm}`;
    if (!selectedWeekMon || !isValidIsoDate(selectedWeekMon)) {
      selectedWeekMon = getWeekMondayStr(today.dateStr);
    }

    document.getElementById('todayLabel').textContent =
      `Hôm nay: ${DAY_LABELS[today.isoDay]}, ${formatDateVN(today.dateStr)} (UTC+7)`;

    renderKPIs(today);
    renderToday(today);
    renderWeek(today);
    renderOnce(today);
    updateWorkConflictPill();
    updateCacheInfoUI();
  } catch (err) {
    console.error('Render error:', err);
    toast('Có lỗi hiển thị dữ liệu. Kiểm tra lại định dạng bảng tính.', 'err');
  }
}

function updateWorkConflictPill() {
  const pill = document.getElementById('workCountPill');
  const conflicts = items.filter((it) => {
    if (!it.active || !it.start_time) return false;
    const iso = it.type === 'weekly' ? it.day_or_date : getIsoDayFromStr(it.day_or_date);
    return WORK_ISO_DAYS.has(iso) && hitsWorkShift(it);
  });
  pill.classList.add('has-value');
  if (conflicts.length === 0) {
    pill.classList.add('ok');
    pill.textContent = '✔ 0 lịch trùng ca chiều';
  } else {
    pill.classList.remove('ok');
    pill.textContent = `⚠️ ${conflicts.length} lịch trùng ca chiều`;
  }
}

function renderKPIs(today) {
  const todayList = items.filter((it) =>
    (it.type === 'weekly' && it.day_or_date === today.isoDay && isInDateRange(it.note, today.dateStr)) ||
    (it.type === 'once' && it.day_or_date === today.dateStr)
  );
  const activeTotal = items.filter((i) => i.active).length;
  const weeklyItems = items.filter((i) => i.type === 'weekly');
  const sem = getSemesterInfo(items);
  const upcomingOnce = items
    .filter((i) => i.type === 'once' && i.day_or_date && i.day_or_date >= today.dateStr)
    .sort((a, b) => a.day_or_date.localeCompare(b.day_or_date) || compareByTime(a, b));

  document.getElementById('statToday').textContent = `${todayList.length} mục`;
  document.getElementById('statTodaySub').textContent =
    `${todayList.filter((x) => x.active).length} đang bật • ${DAY_LABELS[today.isoDay]} (${formatDM(today.dateStr)})`;

  document.getElementById('statTotal').textContent = `${items.length} lịch`;
  document.getElementById('statTotalSub').textContent = `${activeTotal} đang bật nhắc Telegram`;

  if (sem) {
    document.getElementById('statSemester').textContent = `${formatDM(sem.minFrom)}–${formatDMYShort(sem.maxTo)}`;
    document.getElementById('statSemesterSub').textContent = `${weeklyItems.length} lịch tuần • ${sem.totalWeeks} tuần${sem.truncated ? '+' : ''}`;
  } else {
    document.getElementById('statSemester').textContent = `${weeklyItems.length} lịch tuần`;
    document.getElementById('statSemesterSub').textContent = weeklyItems.length ? 'Lặp hằng tuần cố định' : 'Chưa có lịch tuần';
  }

  document.getElementById('statOnce').textContent = `${upcomingOnce.length} mốc`;
  if (upcomingOnce.length) {
    const next = upcomingOnce[0];
    const diff = diffDaysStr(next.day_or_date, today.dateStr);
    const prefix = diff === 0 ? 'Hôm nay' : (diff === 1 ? 'Ngày mai' : formatDM(next.day_or_date));
    document.getElementById('statOnceSub').textContent = `${prefix}: ${displayTitle(next.title)}`;
  } else {
    document.getElementById('statOnceSub').textContent = 'Không có mốc sắp tới';
  }
}

// ==================== PANEL 1: TODAY & UPCOMING ====================
function renderHorizontalCard(it, occDateStr, extraBadges = '') {
  const theme = getItemTheme(it);
  const code = extractCode(it.title);
  const typeB = getTypeBadge(it);
  const cleanNote = cleanNoteText(it.note);
  const range = it.type === 'weekly' ? extractDateRange(it.note) : null;
  const isoDay = it.type === 'weekly' ? it.day_or_date : getIsoDayFromStr(occDateStr);
  const hitWork = WORK_ISO_DAYS.has(isoDay) && hitsWorkShift(it);
  const idAttr = esc(it.id);

  const timeSub = it.end_time ? `<span>→ ${esc(it.end_time)}</span>` : '';
  const whenBadge = it.type === 'weekly'
    ? `<span class="badge badge-lt">${DAY_LABELS[it.day_or_date] || '—'} • Hằng tuần</span>`
    : `<span class="badge badge-once">${formatDateVN(it.day_or_date)}</span>`;

  const rangeBadge = range
    ? `<span class="badge badge-muted">${formatDM(range.from)}–${formatDMYShort(range.to)}</span>`
    : '';

  const workWarn = hitWork
    ? `<div class="work-alert">⚠️ Trùng ca làm chiều ${DAY_LABELS[isoDay] || ''} (13:00–17:30)</div>`
    : '';

  return `
    <div class="item-card ${it.active ? '' : 'inactive'}"
         style="border-left-color:${theme.color};background:#fff;"
         data-action="detail" data-id="${idAttr}" data-occ="${esc(occDateStr)}">
      <div class="item-time" style="background:${theme.bg};color:${theme.color};border:1px solid ${theme.border};">
        ${esc(it.start_time || '--:--')}${timeSub}
      </div>
      <div class="item-main">
        <div class="item-title-row">
          ${code ? `<span class="cls-code" style="color:${theme.color};">${esc(code)}</span>` : ''}
          <span class="badge ${typeB.cls}">${typeB.label}</span>
          <span class="item-title">${esc(displayTitle(it.title))}</span>
        </div>
        <div style="display:flex;flex-wrap:wrap;gap:5px;margin-top:3px;">
          ${whenBadge}
          <span class="badge badge-remind">${remindLabel(it.remind_min)}</span>
          ${rangeBadge}
          ${extraBadges}
        </div>
        ${cleanNote ? `<div class="item-note">${formatNote(cleanNote)}</div>` : ''}
        ${workWarn}
      </div>
      <div class="item-actions">
        <label class="switch" title="Bật / Tắt nhắc Telegram">
          <input type="checkbox" ${it.active ? 'checked' : ''} data-action="toggle" data-id="${idAttr}">
          <span class="slider"></span>
        </label>
        <button type="button" class="btn btn-outline btn-sm" data-action="edit" data-id="${idAttr}">Sửa</button>
        <button type="button" class="btn btn-danger btn-sm" data-action="delete" data-id="${idAttr}">Xóa</button>
      </div>
    </div>
  `;
}

function renderToday(today) {
  document.getElementById('todayHeadTitle').textContent = `📍 Lịch hôm nay — ${DAY_LABELS[today.isoDay]}, ${formatDateVN(today.dateStr)}`;
  const list = items
    .filter((it) =>
      (it.type === 'weekly' && it.day_or_date === today.isoDay && isInDateRange(it.note, today.dateStr)) ||
      (it.type === 'once' && it.day_or_date === today.dateStr)
    )
    .sort(compareByTime);

  document.getElementById('todayCountBadge').textContent = `${list.length} mục`;
  const box = document.getElementById('todayList');
  if (!list.length) {
    box.innerHTML = `<div class="empty">Hôm nay bạn chưa có lịch học hoặc lịch trình nào đang diễn ra.<br>Bấm <b>“＋ Thêm lịch”</b> ở góc trên để thêm mới.</div>`;
  } else {
    box.innerHTML = `<div class="item-list">` + list.map((it) => {
      let extra = '';
      if (it.last_sent && String(it.last_sent).startsWith(today.dateStr + '|')) {
        extra += '<span class="badge badge-remind">✔ Đã nhắc</span>';
      }
      const state = getItemTimingState(it, today);
      if (state === 'live') extra += '<span class="badge badge-live">● Đang diễn ra</span>';
      else if (state === 'past') extra += '<span class="badge badge-past">Đã qua giờ</span>';
      return renderHorizontalCard(it, today.dateStr, extra);
    }).join('') + `</div>`;
  }

  const futureRanges = items
    .filter((it) => it.type === 'weekly' && it.active)
    .map((it) => extractDateRange(it.note))
    .filter((r) => r && r.from > today.dateStr);
  const jumpWrap = document.getElementById('hkJumpWrap');
  if (futureRanges.length) {
    const earliest = futureRanges.map((r) => r.from).sort()[0];
    jumpWrap.innerHTML = `
      <div class="jump-bar">
        <span>🎓 Có <b>${futureRanges.length}</b> lịch tuần kỳ tới đang bật (bắt đầu từ <b>${formatDateVN(earliest)}</b>) — tự ẩn khỏi hôm nay để không nhắc nhầm.</span>
        <button type="button" class="btn btn-navy btn-sm" data-ui="jump-semester">Xem tuần khai giảng →</button>
      </div>
    `;
  } else {
    jumpWrap.innerHTML = '';
  }

  const upcoming = [];
  for (let d = 1; d <= 14; d++) {
    const dStr = addDaysStr(today.dateStr, d);
    const iso = getIsoDayFromStr(dStr);
    items.forEach((it) => {
      if (
        (it.type === 'weekly' && it.day_or_date === iso && isInDateRange(it.note, dStr)) ||
        (it.type === 'once' && it.day_or_date === dStr)
      ) {
        upcoming.push({ it, dStr, diff: d });
      }
    });
  }
  upcoming.sort((a, b) => a.dStr.localeCompare(b.dStr) || compareByTime(a.it, b.it));
  document.getElementById('upcomingCountBadge').textContent = `${upcoming.length} mục`;
  const upBox = document.getElementById('upcomingList');
  if (!upcoming.length) {
    upBox.innerHTML = `<div class="empty">Không có lịch nào trong 14 ngày tới.</div>`;
  } else {
    upBox.innerHTML = `<div class="item-list">` + upcoming.map(({ it, dStr, diff }) => {
      const extra = diff === 1
        ? `<span class="badge badge-soon">Ngày mai</span>`
        : `<span class="badge badge-muted">Còn ${diff} ngày • ${formatDM(dStr)}</span>`;
      return renderHorizontalCard(it, dStr, extra);
    }).join('') + `</div>`;
  }
}

// ==================== PANEL 2: TIMETABLE GRID ====================
function buildGridCard(it, occDateStr, nthText) {
  const theme = getItemTheme(it);
  const code = extractCode(it.title);
  const typeB = getTypeBadge(it);
  const range = it.type === 'weekly' ? extractDateRange(it.note) : null;
  const cleanNote = cleanNoteText(it.note);
  const isoDay = it.type === 'weekly' ? it.day_or_date : getIsoDayFromStr(occDateStr);
  const hitWork = WORK_ISO_DAYS.has(isoDay) && hitsWorkShift(it);
  const timeRange = it.end_time ? `${it.start_time}–${it.end_time}` : (it.start_time || '--:--');

  let dateLine = '';
  if (nthText) {
    dateLine = `🕒 ${esc(timeRange)} • ${esc(nthText)}`;
  } else if (range) {
    dateLine = `📅 ${formatDM(range.from)}–${formatDMYShort(range.to)} • ${esc(timeRange)}`;
  } else if (it.type === 'once') {
    dateLine = `📅 ${formatDateVN(it.day_or_date)} • ${esc(timeRange)}`;
  } else {
    dateLine = `🕒 ${esc(timeRange)} • Hằng tuần`;
  }

  const workWarn = hitWork
    ? `<div class="work-alert">⚠️ Trùng ca làm chiều ${DAY_SHORT[isoDay] || ''} (13:00–17:30)</div>`
    : '';

  return `
    <div class="cls-card ${it.active ? '' : 'inactive'}"
         style="background:${theme.bg};border-left-color:${theme.color};border-top-color:${theme.border};border-right-color:${theme.border};border-bottom-color:${theme.border};"
         data-action="detail" data-id="${esc(it.id)}" data-occ="${esc(occDateStr || '')}">
      <div class="cls-top">
        <span class="cls-code" style="color:${theme.color};">${esc(code || (it.type === 'once' ? 'MỐC 1 LẦN' : 'HẰNG TUẦN'))}</span>
        <span class="badge ${typeB.cls}">${typeB.label}</span>
      </div>
      <div class="cls-name">${esc(displayTitle(it.title))}</div>
      <div class="cls-meta">
        <span>${dateLine}</span>
        ${cleanNote ? `<span>${esc(cleanNote.length > 52 ? cleanNote.slice(0, 50) + '…' : cleanNote)}</span>` : ''}
      </div>
      ${workWarn}
    </div>
  `;
}

function renderWeek(today) {
  document.getElementById('weekModeSpecific').classList.toggle('active', weekMode === 'specific');
  document.getElementById('weekModeOverview').classList.toggle('active', weekMode === 'overview');
  document.getElementById('weekControlsSpecific').style.display = weekMode === 'specific' ? 'flex' : 'none';

  const sem = getSemesterInfo(items);
  const semWrap = document.getElementById('weekSemWrap');
  const weekSel = document.getElementById('weekSelect');
  const pillsBox = document.getElementById('weekPills');

  if (sem) {
    semWrap.style.display = 'block';
    document.getElementById('weekSemLabel').textContent =
      `Nhảy nhanh tuần học kỳ (${formatDMYShort(sem.minFrom)} – ${formatDMYShort(sem.maxTo)}, ${sem.totalWeeks}${sem.truncated ? '+' : ''} tuần):`;
    const counts = [];
    let maxCnt = 0;
    for (let w = 0; w < sem.totalWeeks; w++) {
      const wMon = addDaysStr(sem.minMon, w * 7);
      const { cnt, activeCnt } = countSessionsInWeek(wMon);
      counts.push({ w, wMon, wSun: addDaysStr(wMon, 6), cnt, activeCnt });
      if (cnt > maxCnt) maxCnt = cnt;
    }
    const peakThreshold = Math.max(5, maxCnt - 1);
    pillsBox.innerHTML = counts.map((c) => {
      const isActive = weekMode === 'specific' && selectedWeekMon === c.wMon;
      const isPeak = c.cnt >= peakThreshold && c.cnt > 0;
      return `
        <button type="button" class="week-pill ${isPeak ? 'peak' : ''} ${isActive ? 'active' : ''}" data-week-mon="${c.wMon}" title="${formatDM(c.wMon)}–${formatDM(c.wSun)}: ${c.activeCnt}/${c.cnt} đang bật">
          <span class="wp-num">T${c.w + 1}</span>
          <span class="wp-cnt">${c.cnt}b</span>
        </button>
      `;
    }).join('');

    weekSel.style.display = 'inline-block';
    weekSel.innerHTML = `<option value="">-- Chọn tuần học kỳ --</option>` + counts.map((c) =>
      `<option value="${c.wMon}" ${selectedWeekMon === c.wMon ? 'selected' : ''}>Tuần ${c.w + 1} (${formatDM(c.wMon)}–${formatDM(c.wSun)}) • ${c.cnt} buổi</option>`
    ).join('');
  } else {
    semWrap.style.display = 'none';
    weekSel.style.display = 'none';
  }

  let renderedCount = 0;
  const entriesByDay = { '1': [], '2': [], '3': [], '4': [], '5': [], '6': [], '7': [] };
  const wMonSafe = isValidIsoDate(selectedWeekMon) ? selectedWeekMon : getWeekMondayStr(today.dateStr);

  if (weekMode === 'specific') {
    document.getElementById('weekDatePicker').value = wMonSafe;
    for (let i = 0; i < 7; i++) {
      const dStr = addDaysStr(wMonSafe, i);
      const iso = getIsoDayFromStr(dStr);
      items.forEach((it) => {
        if (it.type === 'weekly' && it.day_or_date === iso && isInDateRange(it.note, dStr)) {
          const range = extractDateRange(it.note);
          let nth = '';
          if (range) {
            const occs = getOccurrencesInRange(iso, range.from, range.to);
            const idx = occs.indexOf(dStr);
            if (idx !== -1) nth = `Buổi ${idx + 1}/${occs.length}`;
          }
          entriesByDay[iso].push({ it, occDateStr: dStr, nth });
          renderedCount++;
        } else if (it.type === 'once' && it.day_or_date === dStr) {
          entriesByDay[iso].push({ it, occDateStr: dStr, nth: '' });
          renderedCount++;
        }
      });
      entriesByDay[iso].sort((a, b) => compareByTime(a.it, b.it));
    }
    const wSun = addDaysStr(wMonSafe, 6);
    document.getElementById('weekSummary').textContent =
      `Tuần ${formatDM(wMonSafe)} – ${formatDMYShort(wSun)}: ${renderedCount} mục`;
  } else {
    items.filter((it) => it.type === 'weekly').forEach((it) => {
      if (!entriesByDay[it.day_or_date]) return;
      entriesByDay[it.day_or_date].push({ it, occDateStr: '', nth: '' });
      renderedCount++;
    });
    Object.keys(entriesByDay).forEach((d) => {
      entriesByDay[d].sort((a, b) => {
        const t = compareByTime(a.it, b.it);
        if (t !== 0) return t;
        const ra = extractDateRange(a.it.note);
        const rb = extractDateRange(b.it.note);
        return (ra ? ra.from : '').localeCompare(rb ? rb.from : '');
      });
    });
    document.getElementById('weekSummary').textContent =
      `Tổng quan: ${renderedCount} lịch hằng tuần`;
  }

  const showSunday = entriesByDay['7'].length > 0;
  const days = showSunday ? ['1', '2', '3', '4', '5', '6', '7'] : ['1', '2', '3', '4', '5', '6'];
  const showEvening = days.some((d) => entriesByDay[d].some((e) => getSlotKey(e.it.start_time) === 'evening'));
  const slots = [
    { key: 'morning', label: 'SÁNG', sub: 'Trước 12:00' },
    { key: 'afternoon', label: 'CHIỀU', sub: '12:00–17:29' }
  ];
  if (showEvening) slots.push({ key: 'evening', label: 'TỐI', sub: 'Từ 17:30' });

  // Build day-date map for specific mode
  const dayDates = {};
  days.forEach((d, i) => {
    dayDates[d] = weekMode === 'specific' ? addDaysStr(wMonSafe, i) : '';
  });

  // Build thead
  const thead = document.getElementById('weekThead');
  thead.innerHTML = '<tr><th>Buổi / Thứ</th>' + days.map((d) => {
    const dateStr = dayDates[d];
    const isToday = weekMode === 'specific' && dateStr === today.dateStr;
    const dateDisplay = weekMode === 'specific' ? `<span class="th-date">${formatDM(dateStr)}</span>` : '<span class="th-date">&nbsp;</span>';
    return `
      <th class="${isToday ? 'is-today' : ''}">
        <div class="th-top">${DAY_LABELS[d]}<button type="button" class="th-add" data-ui="open-add-day" data-day="${d}" title="Thêm lịch vào ${DAY_LABELS[d]}">＋</button></div>
        ${dateDisplay}
      </th>
    `;
  }).join('') + '</tr>';

  // Build tbody
  const tbody = document.getElementById('weekTbody');
  tbody.innerHTML = slots.map((slot) => {
    const cells = days.map((d) => {
      const dateStr = dayDates[d];
      const isToday = weekMode === 'specific' && dateStr === today.dateStr;
      const cellEntries = entriesByDay[d].filter((e) => getSlotKey(e.it.start_time) === slot.key);
      let cellContent;
      if (cellEntries.length === 0) {
        cellContent = `<div class="empty-slot">—</div>`;
      } else {
        cellContent = cellEntries.map((e) => buildGridCard(e.it, e.occDateStr, e.nth)).join('');
        // Add free pill in work mode when no conflict
        if (cellEntries.every((e) => !(WORK_ISO_DAYS.has(e.it.day_or_date || getIsoDayFromStr(e.occDateStr)) && hitsWorkShift(e.it)))) {
          if (slot.key === 'afternoon' && WORK_ISO_DAYS.has(d)) {
            cellContent += `<div class="work-free-pill">✔ Rảnh ca chiều</div>`;
          }
        }
      }
      return `<td class="${isToday ? 'col-today' : ''}">${cellContent}</td>`;
    }).join('');
    return `<tr><td class="slot-col">${slot.label}<small>${slot.sub}</small></td>${cells}</tr>`;
  }).join('');
}

// ==================== PANEL 3: ONCE ====================
function renderOnce(today) {
  const tbody = document.getElementById('onceTbody');
  if (!tbody) return;

  const searchTerm = (document.getElementById('onceSearch').value || '').trim().toLowerCase();

  let list = items.filter((it) => it.type === 'once');

  if (onceFilter === 'upcoming') {
    list = list.filter((it) => it.day_or_date >= today.dateStr);
  } else if (onceFilter === 'past') {
    list = list.filter((it) => it.day_or_date < today.dateStr);
  } else if (onceFilter === 'active') {
    list = list.filter((it) => it.active);
  }

  if (searchTerm) {
    list = list.filter((it) => {
      const haystack = [it.title, it.day_or_date, it.note, formatDateVN(it.day_or_date)].join(' ').toLowerCase();
      return haystack.includes(searchTerm);
    });
  }

  list.sort((a, b) => a.day_or_date.localeCompare(b.day_or_date) || compareByTime(a, b));

  if (!list.length) {
    tbody.innerHTML = `<tr><td colspan="7"><div class="empty">Không có lịch trình 1 lần nào phù hợp.</div></td></tr>`;
    return;
  }

  tbody.innerHTML = list.map((it) => {
    const isPast = it.day_or_date < today.dateStr;
    const rowCls = [isPast ? 'row-past' : '', !it.active ? 'row-inactive' : ''].filter(Boolean).join(' ');
    const typeB = getTypeBadge(it);
    const cleanNote = cleanNoteText(it.note);

    let statusBadge = '';
    const diff = diffDaysStr(it.day_or_date, today.dateStr);
    if (diff < 0) {
      statusBadge = `<span class="badge badge-past">Đã qua (${-diff} ngày)</span>`;
    } else if (diff === 0) {
      statusBadge = `<span class="badge badge-live">Hôm nay</span>`;
    } else if (diff === 1) {
      statusBadge = `<span class="badge badge-soon">Ngày mai</span>`;
    } else if (diff <= 7) {
      statusBadge = `<span class="badge badge-muted">Còn ${diff} ngày</span>`;
    } else {
      statusBadge = `<span class="badge badge-muted">${formatDMYShort(it.day_or_date)}</span>`;
    }

    const remindInfo = it.last_sent
      ? `<span class="badge badge-remind">✔ ${esc(formatLastSent(it.last_sent))}</span>`
      : `<span class="badge badge-muted">${remindLabel(it.remind_min)}</span>`;

    return `<tr class="${rowCls}">
      <td><span class="mono">${formatDateVN(it.day_or_date)}</span></td>
      <td><span class="mono">${esc(it.start_time || '--:--')}${it.end_time ? ' → ' + esc(it.end_time) : ''}</span></td>
      <td>
        <div class="once-title"><span class="badge ${typeB.cls}" style="margin-right:5px;">${typeB.label}</span>${esc(displayTitle(it.title))}</div>
        ${cleanNote ? `<div class="item-note" style="margin-top:4px;">${formatNote(cleanNote)}</div>` : ''}
      </td>
      <td>${statusBadge}</td>
      <td>${remindInfo}</td>
      <td style="text-align:center;">
        <label class="switch">
          <input type="checkbox" ${it.active ? 'checked' : ''} data-action="toggle" data-id="${esc(it.id)}">
          <span class="slider"></span>
        </label>
      </td>
      <td style="text-align:right;white-space:nowrap;">
        <button type="button" class="btn btn-outline btn-xs" data-action="detail" data-id="${esc(it.id)}" data-occ="${esc(it.day_or_date)}">Xem</button>
        <button type="button" class="btn btn-outline btn-xs" data-action="edit" data-id="${esc(it.id)}">Sửa</button>
        <button type="button" class="btn btn-danger btn-xs" data-action="delete" data-id="${esc(it.id)}">Xóa</button>
      </td>
    </tr>`;
  }).join('');
}

// ==================== DETAIL MODAL ====================
function openDetail(id, occ) {
  const it = items.find((x) => x.id === id);
  if (!it) return;
  currentDetailId = id;
  currentDetailOcc = occ || '';

  const theme = getItemTheme(it);
  const typeB = getTypeBadge(it);
  const range = it.type === 'weekly' ? extractDateRange(it.note) : null;
  const cleanNote = cleanNoteText(it.note);

  document.getElementById('detailTitle').textContent = displayTitle(it.title);
  document.getElementById('detailHead').style.background = theme.color;

  let bodyHTML = `<div class="detail-grid">
    <div><strong>Loại:</strong> <span class="badge ${typeB.cls}">${typeB.label}</span></div>
    <div><strong>Trạng thái:</strong> ${it.active ? '✅ Đang bật' : '⏸️ Đang tắt'}</div>
    <div><strong>Giờ:</strong> <span class="mono">${esc(it.start_time || '--:--')}${it.end_time ? ' → ' + esc(it.end_time) : ''}</span></div>
    <div><strong>Nhắc trước:</strong> ${remindLabel(it.remind_min)}</div>`;

  if (it.type === 'weekly') {
    bodyHTML += `<div><strong>Thứ:</strong> ${DAY_LABELS[it.day_or_date] || '—'}</div>`;
    if (range) {
      bodyHTML += `<div><strong>Khoảng áp dụng:</strong> ${formatDateVN(range.from)} – ${formatDateVN(range.to)}</div>`;
    }
  } else {
    bodyHTML += `<div><strong>Ngày:</strong> ${formatDateVN(it.day_or_date)}</div>`;
  }

  if (it.last_sent) {
    bodyHTML += `<div><strong>Đã nhắc:</strong> ${esc(formatLastSent(it.last_sent))}</div>`;
  }

  bodyHTML += `</div>`;

  if (cleanNote) {
    bodyHTML += `<div class="item-note" style="background:#f8fafc;padding:10px;border-radius:8px;border:1px solid var(--border);">${formatNote(cleanNote)}</div>`;
  }

  if (it.type === 'weekly' && range) {
    const occs = getOccurrencesInRange(it.day_or_date, range.from, range.to);
    if (occs.length && occs.length <= 60) {
      bodyHTML += `<div style="margin-top:14px;">
        <strong style="font-size:12.5px;">Các buổi (${occs.length}):</strong>
        <div class="dates-list">
          ${occs.map((d) => `<span class="date-chip ${d === currentDetailOcc ? 'is-today' : ''}">${formatDM(d)}</span>`).join('')}
        </div>
      </div>`;
    }
  }

  document.getElementById('detailBody').innerHTML = bodyHTML;

  document.getElementById('detailFoot').innerHTML = `
    <button type="button" class="btn btn-outline" data-ui="close-detail">Đóng</button>
    <button type="button" class="btn btn-outline" data-action="edit" data-id="${esc(it.id)}">✏️ Sửa</button>
    <button type="button" class="btn btn-danger" data-action="delete" data-id="${esc(it.id)}">🗑️ Xóa</button>
  `;

  document.getElementById('detailModal').classList.add('open');
}

function closeDetail() {
  document.getElementById('detailModal').classList.remove('open');
  currentDetailId = null;
  currentDetailOcc = '';
}

// ==================== FORM MODAL ====================
function snapForm() {
  return JSON.stringify({
    t: formType,
    d: document.getElementById('fDay').value,
    f: document.getElementById('fFrom').value,
    to: document.getElementById('fTo').value,
    dt: document.getElementById('fDate').value,
    s: document.getElementById('fStart').value,
    e: document.getElementById('fEnd').value,
    ti: document.getElementById('fTitle').value,
    r: document.getElementById('fRemind').value,
    n: document.getElementById('fNote').value,
    a: document.getElementById('fActive').checked
  });
}

function setFormType(t) {
  formType = t;
  document.getElementById('segWeekly').classList.toggle('active', t === 'weekly');
  document.getElementById('segOnce').classList.toggle('active', t === 'once');
  document.getElementById('grpDay').style.display = t === 'weekly' ? 'flex' : 'none';
  document.getElementById('grpRange').style.display = t === 'weekly' ? 'grid' : 'none';
  document.getElementById('grpDate').style.display = t === 'once' ? 'flex' : 'none';
  document.getElementById('rangePreview').classList.remove('show');
}

function openForm(id, prefill) {
  editingId = id || null;

  if (id) {
    const it = items.find((x) => x.id === id);
    if (!it) return;
    formType = it.type;
    setFormType(formType);
    document.getElementById('formTitle').textContent = '✏️ Sửa lịch';
    document.getElementById('fTitle').value = it.title;
    document.getElementById('fStart').value = it.start_time;
    document.getElementById('fEnd').value = it.end_time;
    document.getElementById('fRemind').value = String(PRESET_REMINDS.has(it.remind_min) ? it.remind_min : 15);
    document.getElementById('fActive').checked = it.active;
    document.getElementById('fNote').value = cleanNoteText(it.note);

    if (it.type === 'weekly') {
      document.getElementById('fDay').value = it.day_or_date;
      const range = extractDateRange(it.note);
      document.getElementById('fFrom').value = range ? range.from : '';
      document.getElementById('fTo').value = range ? range.to : '';
    } else {
      document.getElementById('fDate').value = it.day_or_date;
    }
  } else {
    const today = getVNNowParts();
    formType = (prefill && prefill.type === 'once') ? 'once' : 'weekly';
    setFormType(formType);
    document.getElementById('formTitle').textContent = '➕ Thêm lịch mới';
    document.getElementById('fTitle').value = '';
    document.getElementById('fStart').value = '07:00';
    document.getElementById('fEnd').value = '';
    document.getElementById('fRemind').value = '15';
    document.getElementById('fActive').checked = true;
    document.getElementById('fNote').value = '';
    document.getElementById('fDay').value = (prefill && prefill.day) || today.isoDay;
    document.getElementById('fFrom').value = '';
    document.getElementById('fTo').value = '';
    document.getElementById('fDate').value = (prefill && prefill.date) || today.dateStr;
  }

  updateRangePreview();
  formInitialSnap = snapForm();
  document.getElementById('formModal').classList.add('open');
}

function closeForm() {
  if (isSaving) return;
  if (snapForm() !== formInitialSnap) {
    if (!window.confirm('Bạn có thay đổi chưa lưu. Đóng và bỏ thay đổi?')) return;
  }
  document.getElementById('formModal').classList.remove('open');
  editingId = null;
  formInitialSnap = '';
}

function updateRangePreview() {
  const preview = document.getElementById('rangePreview');
  if (formType !== 'weekly') { preview.classList.remove('show'); return; }
  const from = document.getElementById('fFrom').value;
  const to = document.getElementById('fTo').value;
  if (!from && !to) { preview.classList.remove('show'); return; }
  if (from && to) {
    if (!isValidIsoDate(from) || !isValidIsoDate(to)) {
      preview.className = 'range-preview show warn';
      preview.textContent = '⚠️ Ngày không hợp lệ.';
      return;
    }
    if (from > to) {
      preview.className = 'range-preview show warn';
      preview.textContent = '⚠️ "Từ ngày" phải nhỏ hơn hoặc bằng "Đến ngày".';
      return;
    }
    const occs = getOccurrencesInRange(document.getElementById('fDay').value, from, to);
    preview.className = 'range-preview show ok';
    preview.textContent = `✔ Áp dụng từ ${formatDateVN(from)} đến ${formatDateVN(to)} — tổng cộng ${occs.length} buổi.`;
  } else {
    preview.className = 'range-preview show warn';
    preview.textContent = '⚠️ Cần nhập cả "Từ ngày" và "Đến ngày" để giới hạn, hoặc để trống cả hai để áp dụng mãi mãi.';
  }
}

async function saveItem() {
  if (isSaving) return;

  const title = document.getElementById('fTitle').value.trim();
  if (!title) { toast('Vui lòng nhập tên môn học / lịch trình.', 'err'); return; }

  const startTime = normTime(document.getElementById('fStart').value);
  if (!startTime) { toast('Vui lòng nhập giờ bắt đầu hợp lệ.', 'err'); return; }

  const endTime = normTime(document.getElementById('fEnd').value);

  const payload = {
    type: formType,
    title: title,
    start_time: startTime,
    end_time: endTime,
    remind_min: Number(document.getElementById('fRemind').value) || 15,
    active: document.getElementById('fActive').checked,
    note: ''
  };

  const rawNote = document.getElementById('fNote').value.trim();

  if (formType === 'weekly') {
    payload.day_or_date = document.getElementById('fDay').value;
    const from = document.getElementById('fFrom').value;
    const to = document.getElementById('fTo').value;

    if (from && to) {
      if (!isValidIsoDate(from) || !isValidIsoDate(to)) {
        toast('Ngày không hợp lệ.', 'err'); return;
      }
      if (from > to) {
        toast('"Từ ngày" phải nhỏ hơn hoặc bằng "Đến ngày".', 'err'); return;
      }
      payload.note = buildNoteWithRange(rawNote, from, to);
    } else if (from || to) {
      toast('Cần nhập cả hai ngày hoặc để trống cả hai.', 'err'); return;
    } else {
      payload.note = cleanNoteText(rawNote);
    }
  } else {
    const date = document.getElementById('fDate').value;
    if (!isValidIsoDate(date)) {
      toast('Vui lòng chọn ngày hợp lệ.', 'err'); return;
    }
    payload.day_or_date = date;
    payload.note = cleanNoteText(rawNote);
  }

  isSaving = true;
  const btn = document.getElementById('btnSaveItem');
  const origLabel = btn.textContent;
  btn.disabled = true;
  btn.textContent = '⏳ Đang lưu...';

  try {
    const action = editingId ? 'update' : 'add';
    const data = editingId ? { ...payload, id: editingId } : payload;
    await apiPost({ action: action, item: data });

    document.getElementById('formModal').classList.remove('open');
    editingId = null;
    formInitialSnap = '';
    toast('✔ Đã lưu lịch.', 'ok');
    await loadData({ silent: true });
  } catch (err) {
    toast('Lỗi lưu: ' + (err.message || err), 'err');
  } finally {
    isSaving = false;
    btn.disabled = false;
    btn.textContent = origLabel;
  }
}

// ==================== TOGGLE / DELETE ====================
async function toggleItem(id) {
  const it = items.find((x) => x.id === id);
  if (!it) return;
  const newActive = !it.active;
  it.active = newActive;
  renderAll();
  try {
    await apiPost({ action: 'update', item: { ...it, active: newActive } });
    toast(newActive ? '✔ Đã bật nhắc.' : '✔ Đã tắt nhắc.', 'ok');
  } catch (err) {
    it.active = !newActive;
    renderAll();
    toast('Lỗi cập nhật: ' + (err.message || err), 'err');
  }
}

async function deleteItem(id) {
  const it = items.find((x) => x.id === id);
  if (!it) return;
  if (!window.confirm(`Xóa lịch "${displayTitle(it.title)}"?`)) return;
  try {
    await apiPost({ action: 'delete', id: id });
    toast('✔ Đã xóa.', 'ok');
    closeDetail();
    await loadData({ silent: true });
  } catch (err) {
    toast('Lỗi xóa: ' + (err.message || err), 'err');
  }
}

// ==================== SETTINGS ACTIONS ====================
async function pingServer() {
  const url = normalizeWebAppUrl(document.getElementById('cfgUrl').value);
  const key = document.getElementById('cfgKey').value.trim();

  if (!url || !key) {
    toast('Nhập URL và API_KEY trước khi ping.', 'err');
    return;
  }

  const check = inspectUrl(url);
  if (!check.ok) {
    toast('URL không hợp lệ: ' + check.hint, 'err');
    return;
  }

  const btn = document.getElementById('btnPing');
  const orig = btn.textContent;
  btn.disabled = true;
  btn.textContent = '⏳ Đang kiểm tra...';

  try {
    await apiGet('ping', { url, key });
    toast('✔ Kết nối thành công!', 'ok');
  } catch (err) {
    toast('Lỗi kết nối: ' + (err.message || err), 'err');
  } finally {
    btn.disabled = false;
    btn.textContent = orig;
  }
}

async function testTelegram() {
  if (!hasConfig()) { toast('Cần cấu hình kết nối trước.', 'err'); return; }
  try {
    await apiPost({ action: 'test_tele' });
    toast('✔ Đã gửi tin nhắn test Telegram.', 'ok');
  } catch (err) {
    toast('Lỗi gửi Telegram: ' + (err.message || err), 'err');
  }
}

async function sendDigest() {
  if (!hasConfig()) { toast('Cần cấu hình kết nối trước.', 'err'); return; }
  if (!window.confirm('Gửi lịch hôm nay qua Telegram cho tất cả người đăng ký?')) return;
  try {
    await apiPost({ action: 'send_digest' });
    toast('✔ Đã gửi bản tin.', 'ok');
  } catch (err) {
    toast('Lỗi gửi bản tin: ' + (err.message || err), 'err');
  }
}

function saveSettings() {
  const url = normalizeWebAppUrl(document.getElementById('cfgUrl').value);
  const key = document.getElementById('cfgKey').value.trim();

  const check = inspectUrl(url);
  if (!check.ok) {
    toast('URL không hợp lệ: ' + check.hint, 'err');
    return;
  }
  if (!key) {
    toast('Nhập API_KEY.', 'err');
    return;
  }

  safeStorageSet(STORE_KEY, { url, key });
  toast('✔ Đã lưu cấu hình. Đang kết nối...', 'ok');
  loadData();
}

function clearSettings() {
  if (!window.confirm('Xóa URL và API_KEY đã lưu trên máy này?')) return;
  safeStorageRemove(STORE_KEY);
  document.getElementById('cfgUrl').value = '';
  document.getElementById('cfgKey').value = '';
  toast('✔ Đã xóa cấu hình.', 'ok');
  loadData();
}

function toggleKeyVisibility() {
  const inp = document.getElementById('cfgKey');
  const btn = document.getElementById('btnToggleKey');
  if (inp.type === 'password') {
    inp.type = 'text';
    btn.textContent = 'Ẩn';
  } else {
    inp.type = 'password';
    btn.textContent = 'Hiện';
  }
}

// ==================== EXPORT ====================
function escapeIcs(text) {
  return String(text || '')
    .replace(/\\/g, '\\\\')
    .replace(/\n/g, '\\n')
    .replace(/,/g, '\\,')
    .replace(/;/g, '\\;');
}

function exportIcs() {
  const now = getVNNowParts();
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Lich Hoc Ca Nhan//VI//',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH'
  ];

  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  const byday = { '1': 'MO', '2': 'TU', '3': 'WE', '4': 'TH', '5': 'FR', '6': 'SA', '7': 'SU' };

  items.forEach((it) => {
    if (!it.active) return;

    if (it.type === 'once') {
      const [y, m, d] = it.day_or_date.split('-');
      const [sh, sm] = (it.start_time || '00:00').split(':');
      const end = it.end_time ? it.end_time.split(':') : null;

      lines.push('BEGIN:VEVENT');
      lines.push(`UID:${it.id}@lichhoc`);
      lines.push(`DTSTAMP:${stamp}Z`);
      lines.push(`DTSTART;TZID=Asia/Ho_Chi_Minh:${y}${m}${d}T${sh}${sm}00`);
      if (end) {
        lines.push(`DTEND;TZID=Asia/Ho_Chi_Minh:${y}${m}${d}T${end[0]}${end[1]}00`);
      } else {
        lines.push(`DTEND;TZID=Asia/Ho_Chi_Minh:${y}${m}${d}T${sh}${sm}00`);
      }
      lines.push(`SUMMARY:${escapeIcs(it.title)}`);
      const note = cleanNoteText(it.note);
      if (note) lines.push(`DESCRIPTION:${escapeIcs(note)}`);
      lines.push('END:VEVENT');
    } else {
      const nextOcc = getNextOccurrenceDate(it.day_or_date, now.dateStr);
      if (!nextOcc) return;

      const range = extractDateRange(it.note);
      if (range && nextOcc > range.to) return;

      const [y, m, d] = nextOcc.split('-');
      const [sh, sm] = (it.start_time || '00:00').split(':');
      const end = it.end_time ? it.end_time.split(':') : null;
      const endStr = end ? `${end[0]}${end[1]}00` : `${sh}${sm}00`;

      lines.push('BEGIN:VEVENT');
      lines.push(`UID:${it.id}@lichhoc`);
      lines.push(`DTSTAMP:${stamp}Z`);
      lines.push(`DTSTART;TZID=Asia/Ho_Chi_Minh:${y}${m}${d}T${sh}${sm}00`);
      lines.push(`DTEND;TZID=Asia/Ho_Chi_Minh:${y}${m}${d}T${endStr}`);

      let rrule = `RRULE:FREQ=WEEKLY;BYDAY=${byday[it.day_or_date]}`;
      if (range) {
        const untilStr = range.to.replace(/-/g, '') + 'T235959';
        rrule += `;UNTIL=${untilStr}`;
      }
      lines.push(rrule);

      lines.push(`SUMMARY:${escapeIcs(it.title)}`);
      const note = cleanNoteText(it.note);
      if (note) lines.push(`DESCRIPTION:${escapeIcs(note)}`);
      lines.push('END:VEVENT');
    }
  });

  lines.push('END:VCALENDAR');

  const blob = new Blob([lines.join('\r\n')], { type: 'text/calendar;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `lich-hoc-${now.dateStr}.ics`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
  toast('✔ Đã tải file .ics', 'ok');
}

function exportJson() {
  const exportData = {
    exportedAt: new Date().toISOString(),
    items: items,
    meta: serverMeta
  };
  const blob = new Blob([JSON.stringify(exportData, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `backup-lichhoc-${getVNNowParts().dateStr}.json`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
  toast('✔ Đã tải sao lưu .json', 'ok');
}

function clearCache() {
  if (!window.confirm('Xóa bản lưu tạm trên máy này?')) return;
  safeStorageRemove(CACHE_KEY);
  cacheTimestamp = '';
  updateCacheInfoUI();
  toast('✔ Đã xóa bản lưu tạm.', 'ok');
}

// ==================== EVENT LISTENERS ====================
function setupEventListeners() {
  // Tabs
  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });

  // data-ui delegation
  document.addEventListener('click', (e) => {
    const target = e.target.closest('[data-ui]');
    if (!target) return;
    const ui = target.dataset.ui;

    switch (ui) {
      case 'open-add': openForm(); break;
      case 'open-add-once': openForm(null, { type: 'once' }); break;
      case 'open-add-day': openForm(null, { day: target.dataset.day }); break;
      case 'refresh': loadData(); break;
      case 'export-ics': exportIcs(); break;
      case 'export-json': exportJson(); break;
      case 'print': window.print(); break;
      case 'goto-settings': switchTab('settings'); break;
      case 'dismiss-err': hideSyncError(); break;
      case 'close-detail': closeDetail(); break;
      case 'close-form': closeForm(); break;
      case 'type-weekly': setFormType('weekly'); break;
      case 'type-once': setFormType('once'); break;
      case 'save-item': saveItem(); break;
      case 'toggle-key': toggleKeyVisibility(); break;
      case 'save-settings': saveSettings(); break;
      case 'ping': pingServer(); break;
      case 'test-tele': testTelegram(); break;
      case 'send-digest': sendDigest(); break;
      case 'clear-settings': clearSettings(); break;
      case 'clear-cache': clearCache(); break;
      case 'jump-semester': jumpToSemesterStart(); break;
    }
  });

  // data-action delegation (item-level)
  document.addEventListener('click', (e) => {
    const target = e.target.closest('[data-action]');
    if (!target) return;
    const action = target.dataset.action;
    const id = target.dataset.id;
    const occ = target.dataset.occ;

    if (action === 'toggle') return;

    switch (action) {
      case 'detail': openDetail(id, occ); break;
      case 'edit':
        closeDetail();
        openForm(id);
        break;
      case 'delete': deleteItem(id); break;
    }
  });

  // Toggle switch (change event)
  document.addEventListener('change', (e) => {
    const target = e.target.closest('[data-action="toggle"]');
    if (!target) return;
    toggleItem(target.dataset.id);
  });

  // Work toggle
  document.getElementById('toggleWork').addEventListener('change', (e) => {
    document.body.classList.toggle('show-work', e.target.checked);
    saveUiPrefs();
  });

  // Week nav
  document.getElementById('btnPrevWeek').addEventListener('click', () => {
    selectedWeekMon = addDaysStr(selectedWeekMon, -7);
    saveUiPrefs();
    renderWeek(getVNNowParts());
  });
  document.getElementById('btnNextWeek').addEventListener('click', () => {
    selectedWeekMon = addDaysStr(selectedWeekMon, 7);
    saveUiPrefs();
    renderWeek(getVNNowParts());
  });
  document.getElementById('btnJumpToday').addEventListener('click', () => {
    selectedWeekMon = getWeekMondayStr(getVNNowParts().dateStr);
    saveUiPrefs();
    renderWeek(getVNNowParts());
  });
  document.getElementById('weekDatePicker').addEventListener('change', (e) => {
    if (isValidIsoDate(e.target.value)) {
      selectedWeekMon = getWeekMondayStr(e.target.value);
      saveUiPrefs();
      renderWeek(getVNNowParts());
    }
  });
  document.getElementById('weekSelect').addEventListener('change', (e) => {
    if (e.target.value && isValidIsoDate(e.target.value)) {
      selectedWeekMon = e.target.value;
      saveUiPrefs();
      renderWeek(getVNNowParts());
    }
  });
  document.getElementById('weekModeSpecific').addEventListener('click', () => {
    weekMode = 'specific';
    saveUiPrefs();
    renderWeek(getVNNowParts());
  });
  document.getElementById('weekModeOverview').addEventListener('click', () => {
    weekMode = 'overview';
    saveUiPrefs();
    renderWeek(getVNNowParts());
  });

  // Week pills
  document.getElementById('weekPills').addEventListener('click', (e) => {
    const pill = e.target.closest('.week-pill');
    if (!pill) return;
    const wm = pill.dataset.weekMon;
    if (wm && isValidIsoDate(wm)) {
      selectedWeekMon = wm;
      weekMode = 'specific';
      saveUiPrefs();
      renderWeek(getVNNowParts());
    }
  });

  // Once filter chips
  document.querySelectorAll('.chip-filter').forEach((chip) => {
    chip.addEventListener('click', () => {
      document.querySelectorAll('.chip-filter').forEach((c) => c.classList.remove('active'));
      chip.classList.add('active');
      onceFilter = chip.dataset.filter;
      renderOnce(getVNNowParts());
    });
  });

  // Once search
  let searchTimer;
  document.getElementById('onceSearch').addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => renderOnce(getVNNowParts()), 200);
  });

  // Form range preview
  ['fFrom', 'fTo', 'fDay'].forEach((id) => {
    document.getElementById(id).addEventListener('change', updateRangePreview);
  });
  document.getElementById('fFrom').addEventListener('input', updateRangePreview);
  document.getElementById('fTo').addEventListener('input', updateRangePreview);

  // Modal close on backdrop
  document.getElementById('detailModal').addEventListener('click', (e) => {
    if (e.target.id === 'detailModal') closeDetail();
  });
  document.getElementById('formModal').addEventListener('click', (e) => {
    if (e.target.id === 'formModal') closeForm();
  });

  // ESC key
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (document.getElementById('detailModal').classList.contains('open')) closeDetail();
      else if (document.getElementById('formModal').classList.contains('open')) closeForm();
    }
  });

  // URL inspection hints
  document.getElementById('cfgUrl').addEventListener('input', (e) => {
    const hint = document.getElementById('cfgUrlHint');
    const check = inspectUrl(e.target.value);
    hint.textContent = check.hint;
    hint.className = 'field-hint' + (check.cls === 'ok' ? ' ok' : check.cls === 'warn' ? ' warn' : '');
  });
}

// ==================== INIT ====================
function init() {
  loadUiPrefs();
  setupEventListeners();

  const cfg = getConfig();
  if (cfg.url) document.getElementById('cfgUrl').value = cfg.url;
  if (cfg.key) document.getElementById('cfgKey').value = cfg.key;

  loadData();

  // Minute tick for live state
  setInterval(() => {
    const now = getVNNowParts();
    const key = `${now.dateStr}|${now.hm}`;
    if (key !== lastRenderedMinute) {
      lastRenderedMinute = key;
      renderAll();
    }
  }, 60000);

  // Full refresh every 10 min when visible
  setInterval(() => {
    if (hasConfig() && document.visibilityState === 'visible') {
      loadData({ silent: true });
    }
  }, 600000);
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init);
} else {
  init();
}

// ==================== ICS IMPORT (NEW FEATURE) ====================
(function setupIcsImport() {
  'use strict';
  const btnImport = document.getElementById('btnImportIcs');
  const fileInput = document.getElementById('icsFileInput');
  if (!btnImport || !fileInput) return;

  btnImport.addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', async (e) => {
    const file = e.target.files && e.target.files[0];
    e.target.value = '';
    if (!file) return;
    await handleIcsImport(file);
  });

  // ---- ICS parsing (RFC 5545, basic) ----
  function unfoldIcs(text) {
    return String(text || '').replace(/\r\n[ \t]/g, '').replace(/\n[ \t]/g, '');
  }
  function unescapeIcsText(s) {
    return String(s || '')
      .replace(/\\n/gi, '\n').replace(/\\,/g, ',').replace(/\\;/g, ';').replace(/\\\\/g, '\\')
      .trim();
  }
  function parseIcsDateTime(val) {
    if (!val) return null;
    const s = String(val).trim();
    if (/^\d{8}$/.test(s)) {
      return { date: `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`, time: '', isDate: true };
    }
    const m = s.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})?(Z)?$/);
    if (!m) return null;
    const Y = +m[1], Mo = +m[2], D = +m[3], H = +m[4], Mi = +m[5];
    const isUTC = !!m[7];
    if (isUTC) {
      const dt = new Date(Date.UTC(Y, Mo - 1, D, H, Mi));
      dt.setUTCHours(dt.getUTCHours() + 7);
      return {
        date: `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`,
        time: `${String(dt.getUTCHours()).padStart(2, '0')}:${String(dt.getUTCMinutes()).padStart(2, '0')}`,
        isDate: false
      };
    }
    return {
      date: `${Y}-${String(Mo).padStart(2, '0')}-${String(D).padStart(2, '0')}`,
      time: `${String(H).padStart(2, '0')}:${String(Mi).padStart(2, '0')}`,
      isDate: false
    };
  }
  function parseRrule(val) {
    if (!val) return null;
    const out = {};
    String(val).split(';').forEach((p) => {
      const i = p.indexOf('=');
      if (i > 0) out[p.slice(0, i).toUpperCase()] = p.slice(i + 1);
    });
    return out;
  }
  function parseIcsToItems(text) {
    const lines = unfoldIcs(text).split(/\r?\n/);
    const out = [];
    let cur = null;
    const KEEP = new Set(['SUMMARY', 'DTSTART', 'DTEND', 'LOCATION', 'DESCRIPTION', 'RRULE', 'UID']);
    for (const raw of lines) {
      const line = raw.trim();
      if (line === 'BEGIN:VEVENT') { cur = {}; continue; }
      if (line === 'END:VEVENT') {
        if (cur && cur.SUMMARY && cur.DTSTART) out.push(...convertEvent(cur));
        cur = null; continue;
      }
      if (!cur) continue;
      const m = line.match(/^([A-Z][A-Z0-9-]*)(;[^:]*)?:(.*)$/);
      if (!m) continue;
      const name = m[1].toUpperCase();
      if (KEEP.has(name)) cur[name] = m[3];
    }
    return out;
  }
  function convertEvent(ev) {
    const itemsOut = [];
    const summary = unescapeIcsText(ev.SUMMARY) || '(Chưa đặt tên)';
    const dtStart = parseIcsDateTime(ev.DTSTART);
    if (!dtStart || !dtStart.date) return itemsOut;

    const dtEnd = parseIcsDateTime(ev.DTEND);
    const loc = unescapeIcsText(ev.LOCATION);
    const desc = unescapeIcsText(ev.DESCRIPTION);

    let note = '';
    if (loc) note = loc;
    if (desc) note = note ? `${note} • ${desc}` : desc;
    note = note.replace(/\s+/g, ' ').trim();
    if (note.length > 500) note = note.slice(0, 497) + '...';

    const startTime = dtStart.time || '00:00';
    let endTime = '';
    if (dtEnd && dtEnd.time) {
      if (dtEnd.date === dtStart.date) endTime = dtEnd.time;
      else note = (note ? note + ' ' : '') + `(Kết thúc: ${formatDateVN(dtEnd.date)})`;
    }

    const rrule = parseRrule(ev.RRULE);
    const isWeekly = rrule && String(rrule.FREQ || '').toUpperCase() === 'WEEKLY';

    if (isWeekly) {
      let days = [getIsoDayFromStr(dtStart.date)];
      if (rrule.BYDAY) {
        const map = { MO: '1', TU: '2', WE: '3', TH: '4', FR: '5', SA: '6', SU: '7' };
        const parsed = String(rrule.BYDAY).split(',').map((x) => map[x.trim().toUpperCase()]).filter(Boolean);
        if (parsed.length) days = parsed;
      }
      let untilDate = '';
      if (rrule.UNTIL) {
        const u = parseIcsDateTime(rrule.UNTIL);
        if (u && u.date >= dtStart.date) untilDate = u.date;
      }
      for (const isoDay of days) {
        let finalNote = note;
        if (untilDate) finalNote = buildNoteWithRange(finalNote, dtStart.date, untilDate);
        itemsOut.push({
          type: 'weekly', title: summary, day_or_date: isoDay,
          start_time: startTime, end_time: endTime,
          remind_min: 15, note: finalNote, active: true
        });
      }
    } else {
      itemsOut.push({
        type: 'once', title: summary, day_or_date: dtStart.date,
        start_time: startTime, end_time: endTime,
        remind_min: 15, note: note, active: true
      });
    }
    return itemsOut;
  }

  // ---- Import handler ----
  async function handleIcsImport(file) {
    if (!hasConfig()) {
      toast('Cần kết nối Google Sheets trước khi nhập .ics.', 'err');
      return;
    }

    let text;
    try {
      text = await file.text();
    } catch (err) {
      toast('Không đọc được file: ' + (err.message || err), 'err');
      return;
    }

    let parsed;
    try {
      parsed = parseIcsToItems(text);
    } catch (err) {
      console.error('ICS parse error:', err);
      toast('File .ics không hợp lệ hoặc không đúng định dạng.', 'err');
      return;
    }

    if (!parsed.length) {
      toast('Không tìm thấy sự kiện nào trong file .ics.', 'err');
      return;
    }

    // Dedupe with existing
    const existing = new Set(
      items.map((it) => `${it.type}|${it.title}|${it.day_or_date}|${it.start_time}`)
    );
    const unique = parsed.filter((p) =>
      !existing.has(`${p.type}|${p.title}|${p.day_or_date}|${p.start_time}`)
    );
    const dupCount = parsed.length - unique.length;

    if (!unique.length) {
      toast(`Tất cả ${parsed.length} sự kiện đã tồn tại, không có gì mới để nhập.`, 'ok');
      return;
    }

    const msg = `File "${file.name}" có ${parsed.length} sự kiện.` +
      (dupCount ? ` (${dupCount} trùng — sẽ bỏ qua)` : '') +
      `\n\nNhập ${unique.length} sự kiện vào Google Sheets?`;

    if (!window.confirm(msg)) return;

    btnImport.disabled = true;
    const origLabel = btnImport.textContent;
    btnImport.textContent = `⏳ Đang nhập 0/${unique.length}...`;

    let success = 0, failed = 0;
    const errors = [];

    for (let i = 0; i < unique.length; i++) {
      btnImport.textContent = `⏳ Đang nhập ${i + 1}/${unique.length}...`;
      try {
        // Adjust this action name if your Code.gs uses a different one
        await apiPost({ action: 'add', item: unique[i] });
        success++;
      } catch (err) {
        failed++;
        errors.push(`${unique[i].title} (${unique[i].day_or_date}): ${err.message || err}`);
        console.error('ICS import add failed:', unique[i], err);
      }
    }

    btnImport.disabled = false;
    btnImport.textContent = origLabel;

    if (success > 0) {
      try { await loadData({ silent: true }); } catch (_e) {}
    }

    if (failed === 0) {
      toast(`✔ Đã nhập ${success} sự kiện từ "${file.name}".`, 'ok');
    } else if (success > 0) {
      toast(`Đã nhập ${success}/${unique.length}. ${failed} lỗi — xem Console (F12).`, 'err');
      console.warn('ICS import errors:', errors);
    } else {
      toast(`Không nhập được sự kiện nào. Lỗi đầu tiên: ${errors[0] || 'không rõ'}`, 'err');
    }
  }
})();
