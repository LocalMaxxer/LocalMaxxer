'use strict';
const { Control, ControlHost, createCore } = require('../../dist/main/control.js');
const { userDataDir, enginePath } = require('../../dist/main/settings.js');
const core = createCore(userDataDir, false);
const told = [];
core.api.on('port', (localApiPort) => core.settings.patch({ localApiPort }));
let busy = null;
const control = new Control(core, { app: true, engine: () => enginePath(false), busy: () => busy, unload: async () => {}, restartEngine: () => told.push({ type: 'engine_restart' }), tell: (m) => told.push(m) });
let late = 0;
const host = new ControlHost(userDataDir, () => {
  core.settings.load();
  late += 1;
});
const does = {
  patch: (v) => core.settings.patch(v),
  data: () => core.settings.data,
  told: () => told.splice(0),
  late: () => late,
  busy: (v) => void (busy = v),
  api: () => ({ ...core.api.status, running: core.api.running }),
  downloads: () => core.downloads.list(),
  switchApi: async (on) => {
    await control.switchApi(on);
    return core.api.settled();
  },
  quit: async () => {
    host.close();
    core.downloads.release();
    await core.api.leave();
    setTimeout(() => process.exit(0), 20);
  },
};
process.on('message', async ({ id, what, value }) => {
  try {
    process.send({ id, result: (await does[what](value)) ?? null });
  } catch (e) {
    process.send({ id, error: e.message });
  }
});
(async () => {
  const owned = await host.open(Number(process.env.APP_WAIT ?? 5000));
  core.settings.load();
  await host.serve(control);
  process.send({ ready: owned });
})();
