const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

// Exercise the real Axios client and its interceptors without a browser or network.
function loadModule(filename, localRequire, storage, window) {
  const source = fs.readFileSync(path.join(__dirname, '../src', filename), 'utf8')
    .replace('import.meta.env.VITE_API_BASE', "'https://legacy.test/api'");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, esModuleInterop: true },
  });
  const mod = { exports: {} };
  new Function('require', 'module', 'exports', 'localStorage', 'window', outputText)(
    localRequire, mod, mod.exports, storage, window,
  );
  return mod.exports;
}

function api(pathname = '/', checkSession) {
  const storage = { getItem: () => 'legacy-browser-token', removeItem() {} };
  const sessionData = new Map();
  const redirects = [];
  const window = {
    location: { pathname, search: '', hash: '', href: pathname, replace: url => redirects.push(url) },
    fetch: checkSession,
    sessionStorage: { getItem: (key) => sessionData.get(key) ?? null, removeItem: (key) => sessionData.delete(key) },
  };
  const portal = loadModule('portal.ts', require, storage, window);
  const localRequire = (id) => id === '../portal' ? portal : require(id);
  const client = loadModule('api/client.ts', localRequire, storage, window).default;
  const calls = [];
  client.defaults.adapter = async (config) => {
    calls.push(config);
    return { data: { revision: calls.length }, status: 200, statusText: 'OK', headers: {}, config };
  };
  return { client, calls, portal, sessionData, redirects };
}

test('customer duplicate checks preserve loaded channel options', async () => {
  const { client, calls } = api();
  const first = await client.get('/channels/options');
  await client.post('/customers/check-duplicate', { name: 'sample' });
  const second = await client.get('/channels/options');
  assert.deepEqual(second.data, first.data);
  assert.equal(calls.filter((request) => request.method === 'get').length, 1);
});

test('actual mutations still refresh cached options and business data', async () => {
  for (const method of ['post', 'patch', 'put', 'delete']) {
    const { client } = api();
    const first = await client.get('/channels/options');
    await client[method]('/channels/2', {});
    const second = await client.get('/channels/options');
    assert.notDeepEqual(second.data, first.data);
  }
});

test('financial requests marked noCache always fetch fresh records', async () => {
  const { client } = api();
  const first = await client.get('/commissions', { noCache: true });
  const second = await client.get('/commissions', { noCache: true });
  assert.notDeepEqual(second.data, first.data);
});

test('TYAI uses its own origin, rechecks cached reads and ignores standalone credentials', async () => {
  const { client, calls } = api('/crm/customers/12');
  await client.get('/customers/12', { headers: { Authorization: 'Bearer old' } });
  await client.get('/customers/12');
  assert.equal(calls.length, 2);
  for (const call of calls) {
    assert.equal(call.baseURL, '/crm/api');
    assert.equal(call.headers.get('Authorization'), undefined);
    assert.equal(call.headers.get('X-TYAI-Request'), '1');
  }
});

test('only a CRM impersonation token from the current portal tab is forwarded', async () => {
  const { client, calls, portal, sessionData } = api('/crm/');
  sessionData.set(portal.impersonationKey, 'test-impersonation');
  await client.get('/auth/me');
  assert.equal(calls[0].headers.get('Authorization'), 'Bearer test-impersonation');
  assert.equal(portal.portalLoginUrl(), '/?next=%2Fcrm%2F');
});

test('standalone CRM keeps its existing API and login token', async () => {
  const { client, calls } = api('/orders/5');
  await client.get('/orders/5');
  assert.equal(calls[0].baseURL, 'https://legacy.test/api');
  assert.equal(calls[0].headers.get('Authorization'), 'Bearer legacy-browser-token');
});

test('S Profile order navigation checks both current module grants and the bound active site account', async () => {
  const crm = { app: 'crm', local_id: '17', enabled: true };
  const profile = { app: 's-profile', local_id: 'staff-a', enabled: true };
  for (const [grants, siteAccount, expected, siteChecks] of [
    [[crm, profile], 'staff-a', true, 1],
    [[crm], 'staff-a', false, 0],
    [[profile], 'staff-a', false, 0],
    [[crm, { ...profile, enabled: false }], 'staff-a', false, 0],
    [[{ ...crm, local_id: '18' }, profile], 'staff-a', false, 0],
    [[crm, profile], null, false, 1],
    [[crm, profile], 'another-account', false, 1],
  ]) {
    let siteReads = 0;
    const { portal } = api('/crm/orders/5', async (url, options) => {
      assert.equal(options.cache, 'no-store');
      assert.equal(options.credentials, 'same-origin');
      if (url === '/api/session') return Response.json({ user: { id: 'person', admin: true }, grants });
      assert.equal(url, '/s-profile/api/access');
      siteReads++;
      return siteAccount ? Response.json({ user: { id: siteAccount } }) : new Response(null, { status: 403 });
    });
    assert.equal(await portal.canOpenSProfile(17), expected);
    assert.equal(siteReads, siteChecks);
  }
  assert.equal(await api('/orders/5').portal.canOpenSProfile(17), false);
});

test('module rejection keeps the current page and identity when the portal session is active or unavailable', async () => {
  for (const checkSession of [
    async () => ({ ok: true, json: async () => ({ user: { id: 'staff' } }) }),
    async () => ({ ok: false }),
    async () => { throw new Error('offline'); },
  ]) {
    const { client, portal, sessionData, redirects } = api('/crm/orders', checkSession);
    sessionData.set(portal.impersonationKey, 'current-tab');
    let attempts = 0;
    client.defaults.adapter = async config => {
      attempts++;
      throw Object.assign(new Error('module rejected identity'), { config, response: { status: 401 } });
    };
    await assert.rejects(client.post('/orders/7/start-service'));
    assert.equal(attempts, 1);
    assert.deepEqual(redirects, []);
    assert.equal(sessionData.get(portal.impersonationKey), 'current-tab');
  }
});

test('simultaneous expired requests share one portal session check and one login navigation', async () => {
  let resolveSession, checks = 0;
  const session = new Promise(resolve => { resolveSession = resolve; });
  const { client, portal, redirects, sessionData } = api('/crm/orders', (url, options) => {
    checks++;
    assert.equal(url, '/api/session');
    assert.equal(options.cache, 'no-store');
    return session;
  });
  sessionData.set(portal.impersonationKey, 'old-tab');
  client.defaults.adapter = async config => {
    throw Object.assign(new Error('expired'), { config, response: { status: 401 } });
  };
  const requests = Promise.allSettled([client.get('/orders'), client.get('/notifications/unread-count')]);
  await new Promise(setImmediate);
  assert.equal(checks, 1);
  resolveSession({ ok: true, json: async () => ({ user: null }) });
  assert.ok((await requests).every(result => result.status === 'rejected'));
  await portal.redirectIfPortalSessionExpired();
  assert.equal(checks, 1);
  assert.deepEqual(redirects, ['/?next=%2Fcrm%2Forders']);
  assert.equal(sessionData.has(portal.impersonationKey), false);
});

function customerOverview() {
  const { client, calls } = api('/crm/customers');
  const { CustomerOverviewRequests } = loadModule('api/customerOverview.ts',
    (id) => id === './client' ? client : require(id));
  return { requests: new CustomerOverviewRequests(), client, calls };
}

test('an explicit click starts one fresh overview, and back navigation and retries recheck it', async () => {
  const { requests, calls } = customerOverview();
  const ticket = requests.start('51');
  await new Promise(setImmediate);
  assert.equal(calls.length, 1);
  const signal = new AbortController().signal;
  const opened = await requests.read('51', signal, ticket);
  assert.equal(opened.revision, 1);
  assert.equal((await requests.read('51', signal, ticket)).revision, 2);
  assert.equal((await requests.read('51')).revision, 3);
  for (const request of calls) {
    assert.equal(request.url, '/customers/51');
    assert.equal(request.params.view, 'overview');
    assert.equal(request.noCache, true);
    assert.equal(request.headers.get('X-TYAI-Request'), '1');
  }
});

test('superseded clicks and abandoned routes release their requests', async () => {
  const { requests, calls } = customerOverview();
  const first = requests.start('42');
  await new Promise(setImmediate);
  const second = requests.start('43');
  await new Promise(setImmediate);
  assert.equal(calls[0].signal.aborted, true);
  requests.discardUnless(second);
  assert.equal(calls[1].signal.aborted, false);
  assert.equal((await requests.read('42', new AbortController().signal, first)).revision, 3);
  assert.equal((await requests.read('42', new AbortController().signal, second)).revision, 4);
  requests.discardUnless();
  assert.equal(calls[1].signal.aborted, true);
  assert.equal((await requests.read('43', new AbortController().signal, second)).revision, 5);
});

test('leaving the detail aborts its claimed request and a failure can be retried', async () => {
  const { requests, client } = customerOverview();
  let called;
  const sent = new Promise((resolve) => { called = resolve; });
  client.defaults.adapter = (config) => new Promise((_, reject) => {
    called();
    config.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
  });
  const ticket = requests.start('21');
  const page = new AbortController();
  const opening = requests.read('21', page.signal, ticket);
  await sent;
  page.abort();
  await assert.rejects(opening);
  client.defaults.adapter = async () => { throw new Error('offline'); };
  const failed = requests.start('21');
  await new Promise(setImmediate);
  await assert.rejects(requests.read('21', new AbortController().signal, failed), /offline/);
  client.defaults.adapter = async (config) => ({ data: { fresh: true }, status: 200, headers: {}, config });
  assert.equal((await requests.read('21')).fresh, true);
});
