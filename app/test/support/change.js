'use strict';
const { openControl } = require('../../dist/main/control.js');
(async () => {
  const link = await openControl();
  const [prefix, count] = [process.argv[2], Number(process.argv[3])];
  const { model } = await link.run('status', {});
  if (model) throw new Error('not a new profile');
  for (let i = 0; i < count; i++) await link.run('settings.set', prefix === 'a' ? { key: 'idleMins', value: [0, 5, 30, 60][i % 4] } : { key: ['theme', 'voiceLang', 'videoSound', 'effort'][i % 4], value: ['light', 'de', 'off', 'high'][i % 4] });
  await link.close();
})().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
