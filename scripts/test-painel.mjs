// Runs the real panel script against a stubbed DOM/extension API and checks what a
// fill would send to the portal page: amounts, descrição and competência.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const root = new URL('..', import.meta.url);
const src = fs.readFileSync(new URL('src/popup.js', root), 'utf8');
const html = fs.readFileSync(new URL('src/popup.html', root), 'utf8');
const profile = JSON.parse(fs.readFileSync(new URL('src/config.example.json', root), 'utf8'));
const CNPJ = '00000000000100';
const tick = () => new Promise((r) => setTimeout(r, 30));

async function openPanel(session = {}) {
  const els = {};
  const el = (id) => {
    // Unknown ids return null, as in the browser: a control missing from the HTML must fail.
    if (!html.includes(`id="${id}"`)) return null;
    return (els[id] ??= {
      value: '',
      textContent: '',
      style: {},
      classList: { add() {}, remove() {}, toggle() {} },
      on: {},
      addEventListener(type, fn) {
        this.on[type] = fn;
      },
      setAttribute() {},
      querySelectorAll: () => [],
    });
  };
  const store = (data) => ({
    get: async (k) => ({ [k]: data[k] }),
    set: async (o) => void Object.assign(data, structuredClone(o)),
    remove: async (k) => void delete data[k],
  });
  const event = { addListener() {} };
  const tab = { id: 1, active: true, url: 'https://www.nfse.gov.br/EmissorNacional/DPS/Servico' };
  const fills = [];
  const chrome = {
    storage: {
      local: store({ profiles: { [CNPJ]: profile } }),
      session: store(session),
      onChanged: event,
    },
    tabs: {
      query: async () => [tab],
      sendMessage: async (_id, m) =>
        m.action === 'resolveFill'
          ? { ok: true, pageId: 'servico', cfg: structuredClone(profile) }
          : { ok: true, pageId: 'servico', identity: { cnpj: CNPJ, name: 'X' }, portalVersion: '1.8.0.0' },
      onActivated: event,
      onUpdated: event,
      onRemoved: event,
    },
    scripting: {
      executeScript: async (o) => {
        if (o.args) fills.push(structuredClone({ cfg: o.args[1], state: o.args[2] }));
        return [{ result: { ok: true, results: [] } }];
      },
    },
    runtime: { getURL: (p) => p },
    permissions: { contains: async () => true, onAdded: event, onRemoved: event },
  };
  const document = { getElementById: el, querySelectorAll: () => [], addEventListener() {} };
  const ctx = {
    chrome,
    document,
    fetch: async () => ({ json: async () => null }),
    setTimeout: (fn, ms) => setTimeout(fn, ms).unref(), // the panel's 60s watchdog must not hold the test open
    clearTimeout,
    URL,
    console,
  };
  ctx.window = ctx;
  vm.runInNewContext(src, ctx);
  await tick();
  return {
    els,
    fills,
    session,
    type(id, v) {
      el(id).value = v;
      el(id).on.input();
    },
    async fill() {
      await el('fill').on.click();
      return fills.at(-1);
    },
  };
}

const p = await openPanel();
p.type('competencia', '07/01/2027');
assert.equal(p.els.descricao.value, 'Desenvolvimento de software 2026-12'); // previous month, crossing the year
p.type('competencia', '31/03/2027');
assert.equal(p.els.descricao.value, 'Desenvolvimento de software 2027-02');

p.type('usd', '1.000,00');
await p.fill();
assert.equal(p.fills.length, 0); // no BRL received → nothing is filled
assert.match(p.els.status.textContent, /valor recebido/);

p.type('recebido', '5.012,34');
let sent = await p.fill();
assert.ok(sent, p.els.status.textContent);
assert.equal(sent.state.usd, 1000);
assert.equal(sent.state.valorBRL, 5012.34);
assert.equal(sent.state.competencia, '31/03/2027');
assert.equal(sent.cfg.servico.descricao, 'Desenvolvimento de software 2027-02');

p.type('descricao', 'Texto meu');
p.type('competencia', '07/04/2027');
assert.equal(p.els.descricao.value, 'Texto meu'); // an edit survives a date change

const reopened = await openPanel(p.session);
sent = await reopened.fill();
assert.ok(sent, reopened.els.status.textContent);
assert.equal(sent.state.valorBRL, 5012.34);
assert.equal(sent.cfg.servico.descricao, 'Texto meu');

reopened.type('descricao', ' ');
await reopened.fill();
assert.equal(reopened.fills.length, 1); // empty descrição → nothing is filled
console.log('ok');
