// 세션 규칙, CSV, 집계. 화면·네트워크와 떨어진 순수 함수만 둔다.
// Rust 앱의 record.rs·session.rs·stats.rs와 같은 규칙이며, test/expected.json으로 양쪽을 대조한다.

export const SESSION_MINUTES = 60;
export const MIN_KEEP_MINUTES = 5;
export const TOP_N = 3;
export const RECENT = 5; // 일·주 탭에서 거슬러 볼 수 있는 기간 수

const HEADER = ['start', 'end', 'minutes', 'task', 'status'];
const STATUSES = ['completed', 'stopped', 'tracked'];
const RFC3339 = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?(Z|[+-]\d\d:\d\d)$/;

// ---------- 시각과 날짜 ----------

const pad = (n) => String(n).padStart(2, '0');

/** 이 기기의 시간대로 적은 RFC 3339 (초 단위). */
export function isoLocal(ms) {
  const d = new Date(ms);
  const offset = -d.getTimezoneOffset();
  const abs = Math.abs(offset);
  return `${localDate(ms)}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}` +
    `${offset < 0 ? '-' : '+'}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
}

export function localDate(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export const floorSecond = (ms) => Math.floor(ms / 1000) * 1000;

export function addDays(date, days) {
  return new Date(Date.parse(date) + days * 86400000).toISOString().slice(0, 10);
}

const daysBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000);

/** 월요일이 0. */
export const weekday = (date) => (new Date(date).getUTCDay() + 6) % 7;

/** 기간의 [시작, 끝) 날짜. 주는 월요일에 시작한다. */
export function bounds(period, date) {
  if (period === 'day') return [date, addDays(date, 1)];
  if (period === 'week') {
    const monday = addDays(date, -weekday(date));
    return [monday, addDays(monday, 7)];
  }
  const first = `${date.slice(0, 7)}-01`;
  return [first, `${addDays(first, 31).slice(0, 7)}-01`];
}

/** 바로 앞 기간 안의 날짜 하나 (어제, 지난주, 지난달). */
export const previous = (period, date) => addDays(bounds(period, date)[0], -1);

// ---------- 세션 ----------

export const startMs = (active) => Date.parse(active.start);
export const dueMs = (active) => startMs(active) + SESSION_MINUTES * 60000;

/** 60분을 다 채운 기록. */
export function completeRecord(active) {
  const offset = Date.parse(active.start.slice(0, 19) + 'Z') - startMs(active);
  const end = new Date(dueMs(active) + offset).toISOString().slice(0, 19) + active.start.slice(19);
  return { start: active.start, end, minutes: SESSION_MINUTES, task: active.task, status: 'completed' };
}

/** 사용자가 멈춘 경우. 5분 미만이면 기록하지 않으므로 null. */
export function stopRecord(active, now) {
  if (now >= dueMs(active)) return completeRecord(active);
  const minutes = Math.floor((now - startMs(active)) / 60000);
  if (minutes < MIN_KEEP_MINUTES) return null;
  return { start: active.start, end: isoLocal(now), minutes, task: active.task, status: 'stopped' };
}

// ---------- CSV ----------

/** 따옴표 안의 쉼표·줄바꿈·겹따옴표를 지키며 줄로 나눈다. 빈 줄은 건너뛴다. */
function csvRows(text) {
  const rows = [];
  let row = [], field = '', quoted = false, any = false;
  const endRow = () => {
    if (any) rows.push([...row, field]);
    row = []; field = ''; any = false;
  };
  for (let i = text.charCodeAt(0) === 0xfeff ? 1 : 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c !== '"') field += c;
      else if (text[i + 1] === '"') { field += '"'; i++; }
      else quoted = false;
    } else if (c === '\n' || c === '\r') endRow();
    else {
      any = true;
      if (c === ',') { row.push(field); field = ''; }
      else if (c === '"' && field === '') quoted = true;
      else field += c;
    }
  }
  endRow();
  return rows;
}

/** 읽지 못한 줄은 건너뛰되 개수를 돌려준다. */
export function parseCsv(text) {
  const [header, ...rows] = csvRows(text);
  const records = [];
  let badLines = 0;
  for (const row of rows) {
    const r = Object.fromEntries(header.map((name, i) => [name, row[i]]));
    const ok = row.length === header.length &&
      [r.start, r.end].every((t) => RFC3339.test(t) && !Number.isNaN(Date.parse(t))) &&
      /^\d+$/.test(r.minutes) && r.task !== undefined && STATUSES.includes(r.status);
    if (ok) records.push({ start: r.start, end: r.end, minutes: Number(r.minutes), task: r.task, status: r.status });
    else badLines++;
  }
  return { records, badLines };
}

const csvField = (v) => /[",\r\n]/.test(v) ? `"${v.replaceAll('"', '""')}"` : v;

/** 파일 끝에 기록을 붙인 새 내용. 비어 있으면 헤더부터 쓴다. */
export function appendCsv(text, records) {
  let out = text || HEADER.join(',') + '\n';
  if (!out.endsWith('\n')) out += '\n';
  for (const r of records) out += HEADER.map((name) => csvField(String(r[name]))).join(',') + '\n';
  return out;
}

// ---------- 합치기 ----------

const sessionKey = (r) => `${Date.parse(r.start)}\n${r.task}`;
const order = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/** 모든 기기의 기록을 합친다. 같은 세션이 겹치면 먼저 끝난 쪽(정지)을 남긴다. */
export function merge(records) {
  const seen = new Set();
  return [...records]
    .sort((a, b) => Date.parse(a.start) - Date.parse(b.start) || order(a.task, b.task) ||
      Date.parse(a.end) - Date.parse(b.end))
    .filter((r) => !seen.has(sessionKey(r)) && seen.add(sessionKey(r)));
}

/** `records`에 있고 `have`에 없는 세션. */
export function missing(records, have) {
  const keys = new Set(have.map(sessionKey));
  return records.filter((r) => !keys.has(sessionKey(r)) && keys.add(sessionKey(r)));
}

// ---------- 집계 ----------

/** 세션은 시작한 날(시작한 시각)에 센다. 자정을 넘겨도 마찬가지. */
export function summarize(records, period, date) {
  const [start, end] = bounds(period, date);
  const inside = records.filter((r) => {
    const d = r.start.slice(0, 10);
    return start <= d && d < end;
  });
  const minutes = new Map();
  for (const r of inside) minutes.set(r.task, (minutes.get(r.task) ?? 0) + r.minutes);
  const byTask = [...minutes].sort((a, b) => b[1] - a[1] || order(a[0], b[0]));
  const top = byTask.slice(0, TOP_N).map(([task]) => task);
  const group = (task) => (top.includes(task) ? top.indexOf(task) : TOP_N);

  const slices = Array(TOP_N + 1).fill(0);
  const buckets = Array.from({ length: period === 'day' ? 24 : daysBetween(start, end) },
    () => Array(TOP_N + 1).fill(0));
  for (const r of inside) {
    const i = period === 'day' ? Number(r.start.slice(11, 13)) : daysBetween(start, r.start.slice(0, 10));
    buckets[i][group(r.task)] += r.minutes;
    slices[group(r.task)] += r.minutes;
  }
  const count = (status) => inside.filter((r) => r.status === status).length;
  return {
    total: inside.reduce((sum, r) => sum + r.minutes, 0),
    sessions: inside.length,
    completed: count('completed'),
    tracked: count('tracked'),
    byTask, top, slices, buckets,
  };
}

/** 나란히 보여 줄 기간들의 첫날. 일·주는 지금과 그 앞 다섯, 월은 `date`가 든 해의 열두 달. */
export function choices(period, date, today) {
  if (period === 'month') return Array.from({ length: 12 }, (_, i) => `${date.slice(0, 4)}-${pad(i + 1)}-01`);
  const starts = [bounds(period, today)[0]];
  while (starts.length <= RECENT) starts.unshift(bounds(period, previous(period, starts[0]))[0]);
  return starts;
}

/** 게임을 뺀 완주율. 뽀모도로가 없으면 null. */
export function completionRate(s) {
  const pomodoros = s.sessions - s.tracked;
  return pomodoros > 0 ? s.completed / pomodoros : null;
}

/** 입력이 들어간 과거 업무명을 최근에 쓴 순서로. */
export function suggestions(records, input, limit) {
  const needle = input.trim().toLowerCase();
  const out = new Set();
  for (const r of [...records].sort((a, b) => Date.parse(b.start) - Date.parse(a.start))) {
    if (out.size >= limit) break;
    const lower = r.task.toLowerCase();
    if (lower.includes(needle) && lower !== needle) out.add(r.task);
  }
  return [...out];
}
