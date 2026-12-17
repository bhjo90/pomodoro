// 화면. 1초마다 남은 시간을 다시 계산하고, 10초마다 공유 폴더를 확인한다.

import * as dropbox from './dropbox.js';
import { bars, fmtMin, hideTip, pie } from './charts.js';
import { addDays, bounds, completionRate, dueMs, localDate, monthTotals, previous, suggestions, summarize, TOP_N, weekday } from './core.js';
import { Shared } from './shared.js';

const $ = (id) => document.getElementById(id);
const WEEKDAYS = ['월', '화', '수', '목', '금', '토', '일'];
const POLL_MS = 10000;
const HIDDEN_POLL_MS = 60000;

const shared = new Shared(dropbox, localStorage);
let period = 'day';
let pickedMonth = null; // 월 탭에서 고른 달 'YYYY-MM'. null이면 이번 달.
let lastSync = 0;
let syncing = false;
let message = '';
let ringing = null; // 이 화면에서 남은 시간을 본 세션의 시작 시각. 0이 되면 한 번 울린다.
let drawnDate = '';

// ---------- 알림 ----------

let audio = null;
// 브라우저는 사용자가 한 번 누른 뒤에만 소리를 허락한다.
addEventListener('pointerdown', () => {
  audio ??= new AudioContext();
  audio.resume();
});

function ring() {
  navigator.vibrate?.([300, 150, 300, 150, 300]);
  if (!audio) return;
  for (const [i, pitch] of [880, 1175, 1568].entries()) {
    const at = audio.currentTime + i * 0.35;
    const tone = audio.createOscillator(), volume = audio.createGain();
    tone.frequency.value = pitch;
    volume.gain.setValueAtTime(0.3, at);
    volume.gain.exponentialRampToValueAtTime(0.001, at + 1.2);
    tone.connect(volume).connect(audio.destination);
    tone.start(at);
    tone.stop(at + 1.2);
  }
}

// ---------- 동기화 ----------

/** 공유 폴더를 건드리는 일을 하고 결과를 화면에 옮긴다. */
async function run(work) {
  syncing = true;
  lastSync = Date.now();
  drawStatus();
  try {
    await work();
    message = '';
  } catch (e) {
    if (e instanceof dropbox.LoginExpired) return showLogin(e.message);
    message = e instanceof TypeError || e.name === 'TimeoutError' ? '연결이 끊겨 있습니다. 다시 시도합니다.' : e.message;
  } finally {
    syncing = false;
  }
  draw();
}

const refresh = () => run(() => shared.sync());

function tick() {
  if ($('app').hidden) return;
  const now = Date.now();
  drawClock(now);
  const active = shared.active;
  const left = active ? dueMs(active) - now : 0;
  if (active && left > 0) ringing = active.start;
  if (active && left <= 0 && ringing === active.start) {
    ringing = null;
    ring();
  }
  if (!syncing) {
    // 웹에서 시작한 세션만 웹이 완주로 적는다. 방금 확인한 상태일 때만 적어, 다른 기기의 정지를 덮지 않는다.
    if (active?.device === 'web' && left <= 0 && now - shared.syncedAt < 2 * POLL_MS) {
      run(() => shared.complete());
    } else if (now - lastSync >= (document.hidden ? HIDDEN_POLL_MS : POLL_MS)) {
      refresh();
    }
  }
  if (localDate(now) !== drawnDate) draw();
}

// ---------- 그리기 ----------

function clockText(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

function drawClock(now) {
  const active = shared.active;
  const text = active ? clockText(dueMs(active) - now) : '';
  $('clock').textContent = text;
  document.title = active ? `${text} · ${active.task}` : '뽀모도로';
}

function drawTimer() {
  const active = shared.active;
  $('running').hidden = !active;
  $('idle').hidden = !!active || !shared.syncedAt;
  if (active) {
    const due = new Date(dueMs(active));
    $('task').textContent = active.task;
    $('due').textContent = `${String(due.getHours()).padStart(2, '0')}:${String(due.getMinutes()).padStart(2, '0')} 종료 예정`;
  } else drawRecent();
}

let recent = '';
function drawRecent() {
  $('start').disabled = !$('input').value.trim();
  const tasks = suggestions(shared.records, $('input').value, 5);
  if (tasks.join('\n') === recent) return;
  recent = tasks.join('\n');
  $('recent').replaceChildren(...tasks.map((task) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = task;
    button.onclick = () => { $('input').value = task; drawRecent(); };
    return button;
  }));
}

function tile(label, value, sub) {
  const box = document.createElement('div');
  box.className = 'tile';
  const parts = [['span', label, 'weak'], ['strong', value, ''], ['span', sub, 'weak small']];
  box.append(...parts.map(([tag, text, cls]) => Object.assign(document.createElement(tag), { textContent: text, className: cls })));
  return box;
}

function signedMin(diff) {
  if (!diff) return '변화 없음';
  return (diff > 0 ? '+' : '−') + fmtMin(Math.abs(diff));
}

const monthDay = (date) => `${Number(date.slice(5, 7))}월 ${Number(date.slice(8))}일`;

function periodTitle(date) {
  const [start, end] = bounds(period, date);
  if (period === 'day') return `${date.slice(0, 4)}년 ${monthDay(date)} (${WEEKDAYS[weekday(date)]})`;
  if (period === 'week') return `${monthDay(start)} – ${monthDay(addDays(end, -1))}`;
  return `${date.slice(0, 4)}년 ${Number(date.slice(5, 7))}월`;
}

function xLabel(start, i) {
  if (period === 'day') return i % 3 === 0 ? String(i) : null;
  if (period === 'week') return WEEKDAYS[i];
  return i === 0 || (i + 1) % 5 === 0 ? String(i + 1) : null;
}

function bucketName(start, i) {
  if (period === 'day') return `${i}시`;
  const date = addDays(start, i);
  return period === 'week' ? `${WEEKDAYS[i]} ${Number(date.slice(5, 7))}/${Number(date.slice(8))}` : monthDay(date);
}

// ---------- 월 고르기 ----------

const monthButtons = Array.from({ length: 12 }, (_, i) => {
  const button = document.createElement('button');
  button.append(document.createElement('i'), Object.assign(document.createElement('b'), { textContent: `${i + 1}월` }),
    document.createElement('span'));
  $('months').append(button);
  return button;
});

function pickMonth(month) {
  pickedMonth = month;
  draw();
}

/** `month`가 든 해의 열두 달을 그린다. 첫 기록이 있는 달부터 이번 달까지 고를 수 있다. */
function drawMonths(records, month) {
  const now = localDate(Date.now()).slice(0, 7);
  const first = records[0]?.start.slice(0, 7) ?? now;
  const year = month.slice(0, 4);
  const totals = monthTotals(records, year);
  const longest = Math.max(1, ...totals);
  monthButtons.forEach((button, i) => {
    const [bar, , total] = button.children;
    const target = `${year}-${String(i + 1).padStart(2, '0')}`;
    const min = totals[i];
    bar.style.height = min ? `${Math.max(5, 100 * min / longest)}%` : '0';
    total.textContent = !min ? '–' : min < 60 ? `${min}분` : `${Math.round(min / 60)}시간`;
    button.disabled = target < first || target > now;
    button.setAttribute('aria-pressed', target === month);
    button.setAttribute('aria-label', `${year}년 ${i + 1}월 ${fmtMin(min)}`);
    button.onclick = () => pickMonth(target);
  });
  $('earlier').disabled = month <= first;
  $('later').disabled = month >= now;
  $('earlier').onclick = () => pickMonth(previous('month', `${month}-01`).slice(0, 7));
  $('later').onclick = () => pickMonth(bounds('month', `${month}-01`)[1].slice(0, 7));
}

function drawLegend(s, names) {
  const rows = s.slices.flatMap((min, g) => {
    if (!min) return [];
    const row = document.createElement('tr');
    const swatch = Object.assign(document.createElement('span'), { className: `swatch g${g}` });
    const name = g === TOP_N ? `기타 (${s.byTask.length - s.top.length}개 업무)` : names[g];
    for (const content of [swatch, name, fmtMin(min), `${Math.round(100 * min / Math.max(1, s.total))}%`]) {
      row.insertCell().append(content);
    }
    row.lastChild.className = 'weak';
    return [row];
  });
  $('legend').replaceChildren(...rows);
  $('others').textContent = s.byTask.slice(s.top.length).map(([task, min]) => `${task} ${fmtMin(min)}`).join(' · ');
}

function drawStats() {
  const today = drawnDate = localDate(Date.now());
  const picked = period === 'month' && pickedMonth !== null && pickedMonth !== today.slice(0, 7);
  const date = picked ? `${pickedMonth}-01` : today;
  const records = shared.records;
  const s = summarize(records, period, date);
  const before = summarize(records, period, previous(period, date));
  const beforeName = picked ? `${Number(previous(period, date).slice(5, 7))}월` : { day: '어제', week: '지난주', month: '지난달' }[period];
  const rate = completionRate(s);
  const names = [...Array.from({ length: TOP_N }, (_, i) => s.top[i] ?? ''), '기타'];

  for (const button of document.querySelectorAll('[data-period]')) {
    button.setAttribute('aria-pressed', button.dataset.period === period);
  }
  $('period-title').textContent = periodTitle(date);
  for (const id of ['months', 'earlier', 'later']) $(id).hidden = period !== 'month';
  if (period === 'month') drawMonths(records, date.slice(0, 7));
  $('tiles').replaceChildren(
    tile('작업 시간', fmtMin(s.total), `${s.sessions}세션`),
    tile('완주율', rate === null ? '–' : `${Math.round(100 * rate)}%`, `뽀모도로 ${s.sessions - s.tracked}세션 중 ${s.completed} 완주`),
    tile(`${beforeName} 대비`, signedMin(s.total - before.total), `${beforeName} ${fmtMin(before.total)}`));
  hideTip();
  pie($('pie'), s.slices, names);
  drawLegend(s, names);
  $('bars-title').textContent = period === 'day' ? '시간대별 작업 시간' : '날짜별 작업 시간';
  const [start] = bounds(period, date);
  bars($('bars'), s.buckets, names, (i) => xLabel(start, i), (i) => bucketName(start, i));
}

function drawStatus() {
  const parts = [];
  if (message) parts.push(message);
  else if (!shared.syncedAt) parts.push('불러오는 중…');
  else parts.push(`${new Date(shared.syncedAt).toTimeString().slice(0, 5)} 동기화됨`);
  if (shared.unsent) parts.push(`아직 올리지 못한 기록 ${shared.unsent}건`);
  if (shared.badLines) parts.push(`CSV에서 읽지 못한 줄 ${shared.badLines}개`);
  $('status').textContent = parts.join('  ·  ');
}

let drawn = '';
function draw() {
  document.body.classList.toggle('loading', !shared.syncedAt);
  drawTimer();
  drawClock(Date.now());
  drawStatus();
  // 10초마다 같은 그래프를 다시 그리면 툴팁이 사라지므로, 바뀐 것이 있을 때만 그린다.
  const state = JSON.stringify([shared.records, period, pickedMonth, localDate(Date.now()), $('bars').clientWidth]);
  if (state === drawn) return;
  drawn = state;
  drawStats();
}

// ---------- 시작 ----------

function showLogin(error = '') {
  $('app').hidden = true;
  $('login').hidden = false;
  $('login-error').textContent = error;
}

$('connect').onclick = dropbox.login;
$('input').oninput = drawRecent;
$('idle').onsubmit = async (e) => {
  e.preventDefault();
  const task = $('input').value;
  if (!task.trim() || $('start').disabled) return;
  $('start').disabled = true;
  await run(() => shared.start(task));
  if (shared.active) $('input').value = '';
};
$('stop').onclick = () => {
  // 눌린 즉시 화면에서 멈추고, 올리는 일은 뒤에서 한다.
  if (!shared.active) return;
  const stopping = run(() => shared.stop());
  draw();
  return stopping;
};
$('disconnect').onclick = async () => {
  if (shared.unsent && !confirm('아직 올리지 못한 기록이 있습니다. 그래도 연결을 끊을까요?')) return;
  await dropbox.logout().catch(() => {});
  showLogin();
};
for (const button of document.querySelectorAll('[data-period]')) {
  // 탭을 누르면 늘 지금(오늘·이번 주·이번 달)으로 돌아온다.
  button.onclick = () => { period = button.dataset.period; pickedMonth = null; draw(); };
}
addEventListener('resize', draw);
document.addEventListener('visibilitychange', () => { if (!document.hidden && !$('app').hidden && !syncing) refresh(); });

try {
  await dropbox.finishLogin();
  if (dropbox.loggedIn()) {
    $('app').hidden = false;
    draw();
    await refresh();
    setInterval(tick, 1000);
  } else showLogin();
} catch (e) {
  showLogin(e.message);
}
