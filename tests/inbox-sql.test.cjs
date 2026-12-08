// Exact CRM SQL fixtures in in-memory PostgreSQL; no live Neon or CRM connection.
const { test, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
const { PGlite } = require('@electric-sql/pglite');
const { NextResponse } = require('next/server');

function load(file, deps = {}) {
  const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
  const mod = { exports: {} };
  new Function('require', 'module', 'exports', code)(name => deps[name] || require(name), mod, mod.exports);
  return mod.exports;
}
const keys = ['LEADS_SUBMISSION_MODE', 'LEADS_DATABASE_URL', 'LEADS_WAKE_TOKEN', 'LEADS_WAKE_URL', 'LANDING_ID', 'LANDING_URL', 'LANDING_PRODUCT_ID'];
const saved = Object.fromEntries(keys.map(k => [k, process.env[k]]));
const originalFetch = global.fetch;
let db, tasks, offline, httpCalls;
const universal = load('src/lib/lead-inbox/landing-submit.ts');
const server = load('src/lib/lead-inbox/landing-server.ts', {
  'server-only': {}, './landing-submit': universal,
  '@neondatabase/serverless': { neon: () => ({ query: async (sql, values) => {
    if (offline) throw new Error('isolated storage outage');
    return (await db.query(sql, values)).rows;
  } }) },
});
const inbox = load('src/lib/inbox-order.ts', { 'server-only': {}, 'next/server': { after: fn => tasks.push(fn) }, './lead-inbox/landing-server': server });
const { POST } = load('src/app/api/order/route.ts', {
  '@/lib/order': load('src/lib/order.ts'), '@/lib/tracking': load('src/lib/tracking.ts'), '@/lib/inbox-order': inbox,
});
const id = '5be74584-3f47-434b-b141-dc99d87e8b1c';
const request = (body = {}) => new Request('https://led-lamp.onrender.com/api/order', {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ name: 'Тестова Заявка', phone: '0671234567', requestId: id, ...body }),
});
async function stored() {
  await db.exec('SET SESSION AUTHORIZATION postgres');
  try { return (await db.query('SELECT * FROM public.lead_inbox')).rows; }
  finally { await db.exec('SET SESSION AUTHORIZATION test_led_lamp_writer'); }
}

before(async () => {
  db = new PGlite();
  await db.exec(fs.readFileSync('tests/fixtures/001_inbox.sql', 'utf8'));
  await db.exec(fs.readFileSync('tests/fixtures/002_scoped_writer.sql', 'utf8'));
  await db.exec('CREATE ROLE test_led_lamp_writer LOGIN; GRANT USAGE ON SCHEMA public TO test_led_lamp_writer; GRANT EXECUTE ON FUNCTION public.submit_landing_lead(uuid,text,text,text,text,text,integer) TO test_led_lamp_writer;');
  await db.query("INSERT INTO public.lead_inbox_writer(role_name,landing_id,landing_url,product_id) VALUES ('test_led_lamp_writer','led-lamp','https://led-lamp.onrender.com','cmwpgamza0001ukr2ru9od6km')");
});
beforeEach(async () => {
  await db.exec('SET SESSION AUTHORIZATION postgres');
  await db.exec('TRUNCATE lead_inbox,lead_inbox_counter');
  await db.exec('SET SESSION AUTHORIZATION test_led_lamp_writer');
  tasks = []; offline = false; httpCalls = 0;
  Object.assign(process.env, {
    LEADS_SUBMISSION_MODE: 'inbox', LEADS_DATABASE_URL: 'postgresql://test_led_lamp_writer:fake@isolated.invalid/neondb',
    LEADS_WAKE_TOKEN: 'isolated-wake-token-'.repeat(3), LEADS_WAKE_URL: 'https://crm.invalid/api/lead-inbox/wake',
    LANDING_ID: 'led-lamp', LANDING_URL: 'https://led-lamp.onrender.com', LANDING_PRODUCT_ID: 'cmwpgamza0001ukr2ru9od6km',
  });
  global.fetch = async () => { httpCalls++; throw new Error('CRM intentionally unavailable'); };
});
after(async () => {
  await db?.close(); global.fetch = originalFetch;
  for (const key of keys) { if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key]; }
});

test('SQL receives one PENDING lead through restricted function while CRM is offline', async () => {
  const response = await POST(request()); assert.equal(response.status, 200);
  assert.equal((await response.json()).accepted, true); assert.equal(httpCalls, 0);
  const rows = await stored(); assert.equal(rows.length, 1);
  assert.equal(rows[0].id, id); assert.equal(rows[0].status, 'PENDING'); assert.equal(rows[0].customer_phone, '+380671234567');
  assert.equal(rows[0].quantity, 1); assert.equal(rows[0].landing_id, 'led-lamp'); assert.equal(rows[0].crm_order_id, null);
  await tasks[0](); assert.equal(httpCalls, 1); assert.equal((await stored()).length, 1);
});

test('real SQL deduplicates repeated and parallel calls with the same UUID', async () => {
  const responses = await Promise.all([POST(request()), POST(request({ phone: '+380 (67) 123-45-67' }))]);
  assert.ok(responses.every(r => r.status === 200)); assert.deepEqual(await responses[0].json(), await responses[1].json());
  assert.equal((await stored()).length, 1);
  assert.equal((await POST(request({ name: 'Інше Ім’я' }))).status, 502);
  assert.equal((await stored())[0].customer_name, 'Тестова Заявка');
});

test('SQL scope enforcement rejects forged server binding and storage outage has no wake or fallback', async () => {
  process.env.LANDING_PRODUCT_ID = 'not-the-bound-product';
  assert.equal((await POST(request())).status, 502); assert.equal((await stored()).length, 0);
  process.env.LANDING_PRODUCT_ID = 'cmwpgamza0001ukr2ru9od6km'; offline = true;
  assert.equal((await POST(request())).status, 502); assert.equal(tasks.length, 0); assert.equal(httpCalls, 0); assert.equal((await stored()).length, 0);
});
