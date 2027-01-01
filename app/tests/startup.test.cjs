const assert = require('node:assert/strict');
const { mkdtempSync, rmSync } = require('node:fs');
const http = require('node:http');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { test } = require('node:test');
const { DeviceManager } = require('../dist/main/devices.js');

test('reopening restores only remote devices left on, once each', async () => {
  const requests = [];
  const server = http.createServer((req, res) => {
    requests.push(req.url);
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ data: [{ id: 'selected-model' }] }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const profile = mkdtempSync(path.join(tmpdir(), 'lmx-device-startup-'));
  try {
    const first = new DeviceManager(profile);
    first.setEnabled(true);
    const save = (id) => first.saveDevice({
      id, name: id, type: 'http', selectedModel: 'selected-model',
      http: { baseUrl: `http://127.0.0.1:${server.address().port}/${id}` },
    });
    for (const id of ['on', 'off', 'untouched']) assert.equal(save(id).ok, true);
    assert.equal((await first.loadDevice('on')).ok, true);
    assert.equal((await first.loadDevice('off')).ok, true);
    await first.unloadDevice('off');
    assert.equal(save('on').device.resumeOnStart, true);
    assert.equal(save('off').device.resumeOnStart, false);
    await first.shutdownAll();
    requests.length = 0;

    const second = new DeviceManager(profile);
    await Promise.all([second.restorePoweredDevices(), second.restorePoweredDevices()]);
    assert.deepEqual(requests, ['/on/v1/models']);
    const snapshot = second.snapshot();
    assert.equal(snapshot.devices.find((d) => d.id === 'on').loadedModel, 'selected-model');
    assert.equal(snapshot.devices.find((d) => d.id === 'off').resumeOnStart, false);
    second.setEnabled(false);
    requests.length = 0;
    const disabled = new DeviceManager(profile);
    await disabled.restorePoweredDevices();
    assert.deepEqual(requests, []);
    assert.equal(disabled.snapshot().devices.find((d) => d.id === 'on').resumeOnStart, true);
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    assert.equal(path.dirname(profile), path.resolve(tmpdir()));
    rmSync(profile, { recursive: true, force: true });
  }
});
