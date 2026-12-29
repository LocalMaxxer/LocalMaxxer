#!/usr/bin/env node
'use strict';
const fs = require('node:fs');
const net = require('node:net');
const args = process.argv.slice(2);
if (process.env.FAKE_LOG) fs.appendFileSync(process.env.FAKE_LOG, `${JSON.stringify({ pid: process.pid, args, node: process.env.ELECTRON_RUN_AS_NODE ?? null, models: process.env.LMX_MODELS ?? null })}\n`);
if (args[0] === 'api') {
  const port = Number(args[args.indexOf('--port') + 1]);
  const parent = args.includes('--parent-pid');
  if (parent) setInterval(() => { if (process.ppid === 1) process.exit(0); }, 200);
  const s = net.createServer((c) => c.end());
  s.on('error', (e) => {
    process.stderr.write(`cannot bind 127.0.0.1:${port}: Address already in use (os error ${e.code === 'EADDRINUSE' ? 98 : 13})\n`);
    process.exit(1);
  });
  setTimeout(() => s.listen(port, '127.0.0.1', () => process.stderr.write(`[info] lmx-engine 0 api listening on http://127.0.0.1:${port}/v1\n`)), 100);
} else if (args[0] === 'download') {
  const job = args[1];
  let n = 0;
  const put = (status) => {
    fs.writeFileSync(`${job}.status.new`, JSON.stringify({ pid: process.pid, beat: Date.now() + n++, status, done: 4, total: 10, speed: 1, note: null, error: null }));
    fs.renameSync(`${job}.status.new`, `${job}.status`);
  };
  setTimeout(() => {
    put('downloading');
    setInterval(() => {
      if (!fs.existsSync(`${job}.stop`) && fs.existsSync(job)) return put('downloading');
      put('paused');
      process.exit(0);
    }, 100);
  }, 200);
}
