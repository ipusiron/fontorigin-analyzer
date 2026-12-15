'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const Core = require('../core.js');

const script = fs.readFileSync(require.resolve('../script.js'), 'utf8');
const helpers = script.slice(script.indexOf('const CORPUS_KEY'), script.indexOf('function renderCorpus()'));
const importHandler = script.slice(script.indexOf("document.getElementById('importCorpus').addEventListener"), script.indexOf('/* ===== Toast ===== */'));
const entry = id => ({id, source: 'TXT', extra: 'local'});
const original = JSON.stringify([entry('original')]);

function setup() {
  const storage = {
    raw: original,
    getItem() { return this.raw; },
    setItem(key, value) { this.raw = value; }
  };
  const toasts = [];
  let handler;
  const context = {
    Core, localStorage: storage, renderCorpus() {}, t: key => key,
    showToast(key) { toasts.push(key); },
    confirm: () => true,
    readFileAsText: file => file,
    document: {getElementById: () => ({addEventListener(type, fn) { handler = fn; }})}
  };
  vm.runInNewContext(helpers + importHandler, context);
  const upload = file => handler({target: {files: [file]}});
  return {storage, context, toasts, upload};
}

test('denied reads and damaged records never become an empty saved corpus', () => {
  const {storage, context} = setup();
  for (const raw of ['bad', '{}', JSON.stringify([entry('one'), {}])]) {
    storage.raw = raw;
    assert.equal(context.readCorpus().error, 'corpusCorrupt');
    assert.equal(storage.raw, raw);
  }
  storage.getItem = () => { throw Error('denied'); };
  assert.equal(context.readCorpus().error, 'corpusUnavailable');
  assert.equal(context.writeCorpus(original, []), false);
});

test('concurrent edits cancel stale writes and unrelated fields survive deletion', () => {
  const {storage, context} = setup();
  const initial = context.readCorpus();
  storage.raw = JSON.stringify([entry('new'), entry('original')]);
  assert.equal(context.writeCorpus(initial.raw, []), false);
  const fresh = context.readCorpus();
  assert.equal(context.writeCorpus(fresh.raw, fresh.entries.slice(1)), true);
  assert.equal(storage.raw, original);
});

test('failed, invalid, declined and quota-limited imports preserve the saved list', async () => {
  const {storage, context, toasts, upload} = setup();
  await upload(Promise.reject(Error('read')));
  await upload('[{}]');
  await upload(JSON.stringify('[]'));
  context.confirm = () => false;
  await upload('[]');
  context.confirm = () => true;
  storage.setItem = () => { throw Error('quota'); };
  await upload(JSON.stringify([entry('valid')]));
  assert.equal(storage.raw, original);
  assert.deepEqual(toasts, ['toastImportFailed', 'toastImportFailed', 'toastImportFailed', 'toastCorpusWriteFailed']);
});

test('late imports never overwrite a newer import or an intervening edit', async () => {
  const {storage, upload, toasts} = setup();
  let finish;
  const earlier = upload(new Promise(resolve => { finish = resolve; }));
  await upload(JSON.stringify([entry('latest')]));
  finish('[]');
  await earlier;
  const [saved] = JSON.parse(storage.raw);
  assert.equal(saved.id, 'latest');
  assert.equal(saved.extra, undefined);
  const delayed = upload(new Promise(resolve => { finish = resolve; }));
  storage.raw = original;
  finish('[]');
  await delayed;
  assert.equal(storage.raw, original);
  assert.deepEqual(toasts, ['toastImportOk', 'toastCorpusChanged']);
});

test('the newest toast replaces the previous one and survives the old removal timer', () => {
  const shown = new Set();
  const timers = [];
  const context = {
    setTimeout: callback => timers.push(callback),
    document: {
      querySelector: () => [...shown][0] || null,
      createElement: () => ({
        classList: {add() {}, remove() {}}, setAttribute() {},
        remove() { shown.delete(this); }
      }),
      body: {appendChild: el => shown.add(el)}
    }
  };
  vm.runInNewContext(script.slice(script.indexOf('function showToast('), script.lastIndexOf('renderCorpus();')), context);
  context.showToast('earlier');
  context.showToast('latest', 'error');
  assert.deepEqual([...shown].map(el => el.textContent), ['latest']);
  timers[1]();
  timers.at(-1)();
  assert.deepEqual([...shown].map(el => el.textContent), ['latest']);
});
