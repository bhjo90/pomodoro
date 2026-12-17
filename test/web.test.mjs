// node --test web/test/web.test.mjs
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';

import { appendCsv, bounds, completeRecord, merge, monthTotals, parseCsv, previous, stopRecord, suggestions, summarize } from '../core.js';
import { Shared } from '../shared.js';

process.env.TZ = 'Asia/Seoul';
const at = (text) => Date.parse(`2026-12-17T${text}+09:00`);
const here = (name) => new URL(name, import.meta.url);

test('Rust 앱과 같은 통계를 낸다', () => {
  const parsed = readdirSync(here('records/')).map((f) => parseCsv(readFileSync(here(`records/${f}`), 'utf8')));
  const records = merge(parsed.flatMap((p) => p.records));
  const expected = JSON.parse(readFileSync(here('expected.json'), 'utf8'));
  assert.equal(records.length, expected.records);
  assert.equal(parsed.reduce((n, p) => n + p.badLines, 0), expected.badLines);
  assert.deepEqual(suggestions(records, '', 5), expected.suggestions);
  for (const { period, date, ...rest } of expected.periods) {
    assert.deepEqual(summarize(records, period, date), rest, `${period} ${date}`);
  }
});

test('기간 경계', () => {
  assert.deepEqual(bounds('month', '2026-02-14'), ['2026-02-01', '2026-03-01']);
  assert.deepEqual(bounds('month', '2026-12-31'), ['2026-12-01', '2027-01-01']);
  assert.deepEqual(bounds('week', '2026-11-08'), ['2026-11-02', '2026-11-09']);
  assert.equal(previous('month', '2026-01-10'), '2025-12-31');
});

test('달마다 합계는 그 달 통계와 같다', () => {
  const on = (date, minutes) => ({ start: `${date}T23:30:00+09:00`, end: '', minutes, task: 'a', status: 'tracked' });
  const records = [on('2025-12-31', 5), on('2026-01-01', 10), on('2026-11-30', 20), on('2026-11-01', 3), on('2026-12-31', 40)];
  const totals = monthTotals(records, '2026');
  assert.deepEqual(totals, [10, 0, 0, 0, 0, 0, 0, 0, 0, 0, 23, 40]);
  totals.forEach((total, i) => {
    assert.equal(total, summarize(records, 'month', `2026-${String(i + 1).padStart(2, '0')}-01`).total);
  });
});

const session = { task: '논문, "수정"', start: '2026-12-17T09:00:00+09:00', device: 'web' };

test('정지와 완주', () => {
  assert.equal(stopRecord(session, at('09:04:59')), null);
  assert.deepEqual(stopRecord(session, at('09:37:30')),
    { start: session.start, end: '2026-12-17T09:37:30+09:00', minutes: 37, task: session.task, status: 'stopped' });
  assert.deepEqual(stopRecord(session, at('10:03:00')), completeRecord(session));
  assert.equal(completeRecord(session).end, '2026-12-17T10:00:00+09:00');
});

test('CSV에 붙이고 다시 읽는다', () => {
  const a = completeRecord(session), b = stopRecord({ ...session, start: '2026-12-17T11:00:00+09:00' }, at('11:30:00'));
  const text = appendCsv(appendCsv('', [a]).trimEnd(), [b]);
  assert.equal(text.split('\n')[0], 'start,end,minutes,task,status');
  assert.deepEqual(parseCsv(text), { records: [a, b], badLines: 0 });
});

// ---------- 공유 폴더 ----------

/** rev 검사까지 흉내 내는 Dropbox. */
class FakeDropbox {
  files = new Map();
  #rev = 0;
  offline = false;
  beforeUpload = null;

  write(path, text) {
    this.files.set(path, { rev: `r${++this.#rev}`, text });
    return this.files.get(path).rev;
  }
  #check() { if (this.offline) throw new TypeError('Failed to fetch'); }
  #conflict() { throw Object.assign(new Error('conflict'), { status: 409 }); }

  async list() { this.#check(); return [...this.files].map(([path, { rev }]) => ({ path, rev })); }
  async download(rev) { this.#check(); return [...this.files.values()].find((f) => f.rev === rev).text; }
  async upload(path, text, rev) {
    this.#check();
    const hook = this.beforeUpload;
    this.beforeUpload = null;
    hook?.();
    if ((this.files.get(path)?.rev ?? null) !== rev) this.#conflict();
    return this.write(path, text);
  }
  async remove(path, rev) {
    this.#check();
    if (this.files.get(path)?.rev !== rev) this.#conflict();
    this.files.delete(path);
  }
}

class FakeStorage {
  #items = new Map();
  getItem(key) { return this.#items.get(key) ?? null; }
  setItem(key, value) { this.#items.set(key, value); }
}

const webRows = (dropbox) => parseCsv(dropbox.files.get('/web.csv')?.text ?? '').records;

test('갤럭시에서 시작하고 다른 브라우저에서 정지한다', async () => {
  const dropbox = new FakeDropbox();
  const phone = new Shared(dropbox, new FakeStorage()), pc = new Shared(dropbox, new FakeStorage());
  await phone.start(' 논문 ', at('09:00:00') + 400);
  await pc.sync();
  assert.deepEqual(pc.active, { task: '논문', start: '2026-12-17T09:00:00+09:00', device: 'web' });
  await pc.stop(at('09:30:00'));
  await phone.sync();
  assert.equal(phone.active, null);
  assert.equal(dropbox.files.has('/current.json'), false);
  assert.deepEqual(phone.records.map((r) => [r.minutes, r.status]), [[30, 'stopped']]);
});

test('5분 미만은 기록 없이 세션만 끝낸다', async () => {
  const dropbox = new FakeDropbox();
  const web = new Shared(dropbox, new FakeStorage());
  await web.start('논문', at('09:00:00'));
  await web.stop(at('09:03:00'));
  assert.equal(dropbox.files.size, 0);
});

test('다른 기기가 먼저 시작했으면 그 세션을 덮지 않는다', async () => {
  const dropbox = new FakeDropbox();
  const web = new Shared(dropbox, new FakeStorage());
  dropbox.beforeUpload = () => dropbox.write('/current.json', JSON.stringify({ ...session, device: 'mac' }));
  await assert.rejects(web.start('메일', at('09:00:05')), /먼저 시작/);
  assert.equal(web.active.device, 'mac');
});

test('연결이 끊긴 채 정지해도 기록이 남고, 브라우저를 다시 열면 올라간다', async () => {
  const dropbox = new FakeDropbox(), storage = new FakeStorage();
  const web = new Shared(dropbox, storage);
  await web.start('논문', at('09:00:00'));
  dropbox.offline = true;
  await assert.rejects(web.stop(at('09:20:00')), TypeError);
  assert.equal(web.active, null);
  assert.equal(web.records.length, 1);

  const reopened = new Shared(dropbox, storage);
  assert.equal(reopened.unsent, 1);
  dropbox.offline = false;
  await reopened.sync();
  assert.equal(reopened.unsent, 0);
  assert.deepEqual(webRows(dropbox).map((r) => r.minutes), [20]);
  assert.equal(dropbox.files.has('/current.json'), false);
});

test('다른 브라우저가 그사이 web.csv에 적어도 둘 다 남는다', async () => {
  const dropbox = new FakeDropbox();
  const web = new Shared(dropbox, new FakeStorage());
  await web.start('논문', at('09:00:00'));
  const other = completeRecord({ ...session, start: '2026-12-16T09:00:00+09:00' });
  dropbox.beforeUpload = () => dropbox.write('/web.csv', appendCsv('', [other]));
  await web.stop(at('09:20:00'));
  assert.deepEqual(webRows(dropbox).map((r) => r.minutes), [60, 20]);
});

test('두 브라우저가 같은 완주를 적어도 한 줄만 남는다', async () => {
  const dropbox = new FakeDropbox();
  const a = new Shared(dropbox, new FakeStorage()), b = new Shared(dropbox, new FakeStorage());
  await a.start('논문', at('09:00:00'));
  await b.sync();
  await Promise.all([a.complete(), b.complete()]);
  assert.equal(webRows(dropbox).length, 1);
  assert.equal(dropbox.files.has('/current.json'), false);
});

test('정지하는 사이 다른 기기가 새로 시작한 세션은 지우지 않는다', async () => {
  const dropbox = new FakeDropbox();
  const web = new Shared(dropbox, new FakeStorage());
  await web.start('논문', at('09:00:00'));
  const next = { ...session, start: '2026-12-17T09:20:05+09:00', device: 'mac' };
  dropbox.beforeUpload = () => dropbox.write('/current.json', JSON.stringify(next));
  await web.stop(at('09:20:00'));
  assert.deepEqual(web.active, next);
});
