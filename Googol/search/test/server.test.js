const test = require('node:test');
const assert = require('node:assert/strict');

const environmentKeys = ['GOOGOL_EMBEDDED', 'HOST', 'PORT', 'GOOGOL_DB_PATH'];
const previousEnvironment = Object.fromEntries(
  environmentKeys.map(key => [key, process.env[key]])
);

process.env.GOOGOL_EMBEDDED = '1';
process.env.HOST = '127.0.0.1';
process.env.PORT = '0';
process.env.GOOGOL_DB_PATH = ':memory:';

const service = require('../server');

for (const key of environmentKeys) {
  if (previousEnvironment[key] === undefined) delete process.env[key];
  else process.env[key] = previousEnvironment[key];
}

test('embedded Googol serves its homepage and health endpoint on a local ephemeral port', async t => {
  t.after(() => service.close());
  const address = await service.ready;
  assert.equal(typeof address.port, 'number');
  assert.ok(address.port > 0);

  const baseUrl = `http://127.0.0.1:${address.port}`;
  const [homepage, health, logo] = await Promise.all([
    fetch(baseUrl),
    fetch(`${baseUrl}/api/health`),
    fetch(`${baseUrl}/googol-mark.svg`)
  ]);
  assert.equal(homepage.status, 200);
  assert.match(await homepage.text(), /Search the web, independently/);
  assert.deepEqual(await health.json(), { ok: true, service: 'Googol', index: 0 });
  assert.equal(logo.status, 200);
  assert.match(logo.headers.get('content-type'), /image\/svg\+xml/);
});
