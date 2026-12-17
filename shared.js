// 모든 기기가 함께 쓰는 폴더의 상태. 웹은 web.csv에만 적고, 진행 중 세션은 current.json 하나다.

import { appendCsv, completeRecord, floorSecond, isoLocal, merge, missing, parseCsv, stopRecord } from './core.js';

const WEB = '/web.csv';
const CURRENT = '/current.json';
const OUTBOX = 'pomodoro.outbox';

export class Shared {
  #files = new Map(); // path → {rev, text, records, badLines}
  #current = null; // {rev, active}
  #outbox; // 아직 올리지 못한 기록과, 끝냈지만 아직 지우지 못한 세션
  #tail = Promise.resolve();

  constructor(dropbox, storage) {
    this.dropbox = dropbox;
    this.storage = storage;
    this.syncedAt = 0;
    this.#outbox = JSON.parse(storage.getItem(OUTBOX) ?? '{"records":[],"ended":null}');
  }

  get active() {
    const active = this.#current?.active ?? null;
    return active?.start === this.#outbox.ended ? null : active;
  }

  get records() {
    return merge([...[...this.#files.values()].flatMap((f) => f.records), ...this.#outbox.records]);
  }

  get badLines() {
    return [...this.#files.values()].reduce((sum, f) => sum + f.badLines, 0);
  }

  get unsent() {
    return this.#outbox.records.length;
  }

  /** 앞선 동기화가 끝난 뒤 한 번 더 돈다. 겹쳐 돌지 않는다. */
  sync() {
    const run = async () => {
      await this.#pull();
      await this.#pushRecords();
      await this.#clearEnded();
      this.syncedAt = Date.now();
    };
    const result = this.#tail.then(run);
    this.#tail = result.catch(() => {});
    return result;
  }

  async start(task, now = Date.now()) {
    const active = { task: task.trim(), start: isoLocal(floorSecond(now)), device: 'web' };
    await this.sync();
    if (this.active) throw new Error('이미 진행 중인 세션이 있습니다.');
    try {
      const rev = await this.dropbox.upload(CURRENT, JSON.stringify(active), null);
      this.#current = { rev, active };
    } catch (e) {
      if (e.status !== 409) throw e;
      await this.sync();
      throw new Error('다른 기기에서 먼저 시작했습니다.');
    }
  }

  stop(now = Date.now()) {
    return this.#end(stopRecord(this.active, now));
  }

  complete() {
    return this.#end(completeRecord(this.active));
  }

  /** 브라우저에 먼저 적어 두므로 연결이 끊겨 있어도 기록을 잃지 않는다. */
  #end(record) {
    if (record) this.#outbox.records.push(record);
    this.#outbox.ended = this.#current.active.start;
    this.#saveOutbox();
    return this.sync();
  }

  #saveOutbox() {
    this.storage.setItem(OUTBOX, JSON.stringify(this.#outbox));
  }

  async #pull() {
    const entries = await this.dropbox.list();
    const csv = entries.filter((e) => e.path.endsWith('.csv'));
    for (const path of this.#files.keys()) {
      if (!csv.some((e) => e.path === path)) this.#files.delete(path);
    }
    await Promise.all(csv.filter((e) => this.#files.get(e.path)?.rev !== e.rev)
      .map(async (e) => this.#put(e.path, e.rev, await this.dropbox.download(e.rev))));

    const current = entries.find((e) => e.path === CURRENT);
    if (!current) this.#current = null;
    else if (this.#current?.rev !== current.rev) {
      this.#current = { rev: current.rev, active: JSON.parse(await this.dropbox.download(current.rev)) };
    }
  }

  #put(path, rev, text) {
    this.#files.set(path, { rev, text, ...parseCsv(text) });
  }

  async #pushRecords() {
    const sending = [...this.#outbox.records];
    if (!sending.length) return;
    await this.#retryOnConflict(async () => {
      const web = this.#files.get(WEB);
      const fresh = missing(sending, web?.records ?? []);
      if (!fresh.length) return;
      const text = appendCsv(web?.text ?? '', fresh);
      this.#put(WEB, await this.dropbox.upload(WEB, text, web?.rev ?? null), text);
    });
    this.#outbox.records = this.#outbox.records.filter((r) => !sending.includes(r));
    this.#saveOutbox();
  }

  async #clearEnded() {
    const ended = this.#outbox.ended;
    if (!ended) return;
    await this.#retryOnConflict(async () => {
      if (this.#current?.active.start !== ended) return;
      await this.dropbox.remove(CURRENT, this.#current.rev);
      this.#current = null;
    });
    if (this.#outbox.ended === ended) this.#outbox.ended = null;
    this.#saveOutbox();
  }

  /** 다른 기기가 그사이 같은 파일을 고쳤으면 다시 읽고 이어서 한다. */
  async #retryOnConflict(work) {
    for (let left = 3; ; left--) {
      try {
        return await work();
      } catch (e) {
        if (e.status !== 409 || !left) throw e;
        await this.#pull();
      }
    }
  }
}
