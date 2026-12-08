// No .env or real HTTP/DB. Exercise the real route + unchanged CRM universal module.
const { test, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
const { NextResponse } = require('next/server');

function load(file, dependencies = {}) {
  const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  const mod = { exports: {} };
  new Function('require', 'module', 'exports', code)(name => dependencies[name] || require(name), mod, mod.exports);
  return mod.exports;
}

const keys = ['LEADS_SUBMISSION_MODE', 'LEADS_DATABASE_URL', 'LEADS_WAKE_TOKEN', 'LEADS_WAKE_URL', 'LANDING_ID', 'LANDING_URL', 'LANDING_PRODUCT_ID', 'CRM_LEADS_ENDPOINT', 'LANDING_API_KEY', 'SITE_URL'];
const savedEnv = Object.fromEntries(keys.map(key => [key, process.env[key]]));
const savedFetch = global.fetch;
const id = 'dc06ae55-a844-4c80-88ed-d944b72d8249';
const valid = { name: 'Тестове Ім’я', phone: '067 123 45 67', requestId: id };
let rows, sqlCalls, httpCalls, tasks, storageDown, wakeDown, badAck, loseAck;

const universal = load('src/lib/lead-inbox/landing-submit.ts');
const adapter = load('src/lib/lead-inbox/landing-server.ts', {
  'server-only': {}, './landing-submit': universal,
  '@neondatabase/serverless': {
    neon: (url, options) => ({ query: async (query, args) => {
      sqlCalls.push({ url, options, query, args });
      if (storageDown) throw new Error('private-storage-credentials-and-details');
      assert.ok(query.startsWith('SELECT * FROM public.submit_landing_lead('));
      const [leadId, landingId, landingUrl, productId, name, phone, quantity] = args;
      assert.equal(landingId, 'led-lamp');
      assert.equal(landingUrl, 'https://led-lamp.onrender.com');
      assert.equal(productId, 'cmwpgamza0001ukr2ru9od6km');
      assert.equal(quantity, 1);
      const payload = JSON.stringify({ landingId, landingUrl, productId, name, phone, quantity });
      const previous = rows.get(leadId);
      if (previous && previous.payload !== payload) throw new Error('LEAD_ID_CONFLICT');
      if (!previous) rows.set(leadId, { payload, number: String(rows.size + 1) });
      if (loseAck) { loseAck = false; throw new Error('Commit succeeded but response was lost'); }
      if (badAck) return [{ lead_id: 'wrong-id', landing_number: '0' }];
      return [{ lead_id: leadId, landing_number: rows.get(leadId).number }];
    } }),
  },
});
const inbox = load('src/lib/inbox-order.ts', {
  'server-only': {}, 'next/server': { after: task => { tasks.push(task); } }, './lead-inbox/landing-server': adapter,
});
const order = load('src/lib/order.ts');
const tracking = load('src/lib/tracking.ts');
const { POST } = load('src/app/api/order/route.ts', { '@/lib/order': order, '@/lib/tracking': tracking, '@/lib/inbox-order': inbox });

beforeEach(() => {
  rows = new Map(); sqlCalls = []; httpCalls = []; tasks = [];
  storageDown = false; wakeDown = false; badAck = false; loseAck = false;
  Object.assign(process.env, {
    LEADS_SUBMISSION_MODE: 'inbox', LEADS_DATABASE_URL: 'postgresql://scoped:test-only@leads.invalid/neondb',
    LEADS_WAKE_TOKEN: 'unit-test-wake-token-'.repeat(3), LEADS_WAKE_URL: 'https://crm.invalid/api/lead-inbox/wake',
    LANDING_ID: 'led-lamp', LANDING_URL: 'https://led-lamp.onrender.com', LANDING_PRODUCT_ID: 'cmwpgamza0001ukr2ru9od6km',
    CRM_LEADS_ENDPOINT: 'https://crm.invalid/api/leads', LANDING_API_KEY: 'unit-test-legacy-key', SITE_URL: 'https://led-lamp.onrender.com',
  });
  global.fetch = async (url, options) => {
    httpCalls.push({ url: String(url), options });
    if (wakeDown) throw new Error('CRM offline');
    return Response.json({ success: true, orderId: 'test-only-order-id' });
  };
});
after(() => {
  global.fetch = savedFetch;
  for (const key of keys) { if (savedEnv[key] === undefined) delete process.env[key]; else process.env[key] = savedEnv[key]; }
});
const request = (body = valid) => new Request('https://led-lamp.onrender.com/api/order', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

test('inbox saves trusted scope first and schedules wake after the customer response', async () => {
  const response = await POST(request({ ...valid, quantity: 999, productId: 'forged', price: 1, landingId: 'forged', landingUrl: 'https://evil.invalid', mode: 'legacy' }));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { success: true, accepted: true, leadId: id, landingNumber: '1' });
  assert.equal(rows.size, 1); assert.equal(sqlCalls.length, 1); assert.equal(httpCalls.length, 0); assert.equal(tasks.length, 1);
  assert.equal(sqlCalls[0].args[5], '+380671234567');
  await tasks[0]();
  assert.equal(httpCalls.length, 1); assert.equal(httpCalls[0].url, 'https://crm.invalid/api/lead-inbox/wake');
  assert.equal(httpCalls[0].options.body, undefined);
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
});

test('manual retry preserves UUID and inserts one stored lead', async () => {
  const first = await POST(request()); const second = await POST(request());
  assert.equal(first.status, 200); assert.equal(second.status, 200); assert.equal(rows.size, 1);
  assert.deepEqual(await first.json(), await second.json());
  assert.equal(sqlCalls[0].args[0], sqlCalls[1].args[0]);
});

test('lost storage acknowledgement is safe to retry with the same UUID, without legacy fallback', async () => {
  loseAck = true;
  assert.equal((await POST(request())).status, 502);
  assert.equal(rows.size, 1); assert.equal(tasks.length, 0); assert.equal(httpCalls.length, 0);
  assert.equal((await POST(request())).status, 200);
  assert.equal(rows.size, 1); assert.equal(tasks.length, 1);
});

test('storage outage returns error, never wakes CRM and never falls back to old API', async () => {
  storageDown = true;
  const response = await POST(request()); const payload = await response.json();
  assert.equal(response.status, 502); assert.equal(payload.success, false);
  assert.equal(rows.size, 0); assert.equal(tasks.length, 0); assert.equal(httpCalls.length, 0);
  assert.ok(!JSON.stringify(payload).includes('private-storage'));
});

test('CRM unavailable after durable save does not cancel success or stored data', async () => {
  wakeDown = true;
  const response = await POST(request());
  assert.equal(response.status, 200); assert.equal((await response.json()).success, true);
  await tasks[0](); assert.equal(rows.size, 1); assert.equal(httpCalls.length, 1);
});

test('wake 401/500/503 and timeout do not change the accepted order', async () => {
  for (const status of [401, 500, 503]) {
    global.fetch = async () => new Response(null, { status });
    const response = await POST(request()); assert.equal((await response.json()).accepted, true); await tasks.at(-1)();
  }
  global.fetch = async () => { throw new DOMException('Timeout', 'TimeoutError'); };
  const response = await POST(request()); await tasks.at(-1)(); assert.equal((await response.json()).success, true); assert.equal(rows.size, 1);
});

test('invalid or unconfirmed storage response never produces success or wake', async () => {
  badAck = true;
  assert.equal((await POST(request())).status, 502); assert.equal(tasks.length, 0); assert.equal(httpCalls.length, 0);
});

test('Ukrainian local/international formatting normalizes to the same phone and UUID receipt', async () => {
  for (const phone of ['0671234567', '(067) 123-45-67', '380671234567', '+380 67 123 45 67']) {
    assert.equal((await POST(request({ ...valid, phone }))).status, 200);
  }
  assert.equal(rows.size, 1); assert.ok(sqlCalls.every(call => call.args[5] === '+380671234567'));
});

test('invalid phones and names fail before storage and wake', async () => {
  for (const phone of ['', '123', '0000000000', '+380abc671234567', '1234567890123456']) assert.equal((await POST(request({ ...valid, phone }))).status, 400);
  assert.equal((await POST(request({ ...valid, name: '123' }))).status, 400);
  assert.equal(sqlCalls.length, 0); assert.equal(tasks.length, 0); assert.equal(httpCalls.length, 0);
});

test('conflicting contacts with same UUID do not overwrite the first stored lead', async () => {
  await POST(request()); const before = rows.get(id).payload;
  assert.equal((await POST(request({ ...valid, name: 'Інше Ім’я' }))).status, 502);
  assert.equal(rows.size, 1); assert.equal(rows.get(id).payload, before);
});

test('default/missing flag remains legacy and does not execute Neon code', async () => {
  delete process.env.LEADS_SUBMISSION_MODE;
  assert.equal((await POST(request())).status, 200);
  assert.equal(httpCalls.length, 1); assert.equal(httpCalls[0].url, 'https://crm.invalid/api/leads');
  assert.equal(sqlCalls.length, 0); assert.equal(tasks.length, 0);
  process.env.LEADS_SUBMISSION_MODE = 'legacy';
  assert.equal((await POST(request({ ...valid, mode: 'inbox' }))).status, 200);
  assert.equal(httpCalls.length, 2); assert.equal(sqlCalls.length, 0);
});

test('invalid mode fails closed without either mechanism', async () => {
  process.env.LEADS_SUBMISSION_MODE = 'typo';
  assert.equal((await POST(request())).status, 503);
  assert.equal(sqlCalls.length, 0); assert.equal(httpCalls.length, 0);
});

test('inbox requires its own configuration, not the legacy CRM credentials', async () => {
  delete process.env.LANDING_API_KEY; delete process.env.CRM_LEADS_ENDPOINT;
  assert.equal((await POST(request())).status, 200);
  for (const key of ['LEADS_DATABASE_URL', 'LEADS_WAKE_TOKEN', 'LEADS_WAKE_URL', 'LANDING_ID', 'LANDING_URL', 'LANDING_PRODUCT_ID']) {
    const value = process.env[key]; delete process.env[key];
    assert.equal((await POST(request())).status, 503);
    process.env[key] = value;
  }
});
