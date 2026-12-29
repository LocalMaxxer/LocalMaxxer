import type { ApiState, ControlLink, LaunchOptions, ModelRow, SettingInfo } from './controlTypes';
import { findModel, findVariant, parseContext, parseNumber, versions } from './cliArgs';
import { cancellable, clean, Failure, Interrupted, size, table, UsageError } from './cliIo';
import { download } from './cliDownload';
import type { Ctx } from './cli';

const installed = (r: ModelRow): boolean => r.status === 'done';
const state = (r: ModelRow): string => (installed(r) ? 'installed' : r.status === 'paused' ? `paused, ${size(r.total - r.done)} left` : `${size(r.total - r.done)} to download`);
const tag = (r: ModelRow): string => clean(r.variant ? `${r.model} ${r.variant}` : r.model);

export const apiLines = (a: ApiState): string[] => [
  `Local API  ${a.state === 'error' ? `error: ${clean(a.error)}` : a.state}${a.owner ? ` (run by ${a.owner})` : ''}`,
  ...(a.state === 'on' || a.state === 'starting' ? [`Address    ${clean(a.url)}`] : []),
  ...(a.model ? [`Model      ${clean(a.model)}${a.variant ? ` ${clean(a.variant)}` : ''}`] : []),
  ...(a.context ? [`Context    ${a.context}`] : []),
  ...(a.note ? [clean(a.note)] : []),
];

async function choose(c: Ctx, rows: ModelRow[]): Promise<ModelRow> {
  c.print('');
  for (const l of table(rows.map((r, i) => [`${i + 1})`, clean(r.model), clean(r.label), state(r)]))) c.print(`  ${l}`);
  for (;;) {
    const a = (await c.d.ask(`\nModel [1]: `)).trim() || '1';
    const n = Number(a);
    if (Number.isInteger(n) && rows[n - 1]) return rows[n - 1];
    c.print(`Enter a number from 1 to ${rows.length}.`);
  }
}

async function value(c: Ctx, question: string, fallback: number, parse: (s: string) => number): Promise<number> {
  for (;;) {
    const a = (await c.d.ask(question)).trim();
    if (!a) return fallback;
    try {
      return parse(a);
    } catch (e) {
      if (!(e instanceof UsageError)) throw e;
      c.print(`${e.message}.`);
    }
  }
}

const setting = (list: SettingInfo[], key: string): number | undefined => {
  const v = list.find((s) => s.key.toLowerCase() === key.toLowerCase())?.value;
  return typeof v === 'number' ? v : undefined;
};

const FLAGS = '--model M --variant V --context 64k --port N';

/** What is true after Ctrl+C during the start. */
async function startedAfterAll(link: ControlLink): Promise<string> {
  const api = (await link.run('status', {})).api;
  if (api.state === 'on' || api.state === 'starting') return `The local API ${api.state === 'on' ? 'is running' : 'is still starting'} at ${clean(api.url)}. Stop it with: lmx launch --stop`;
  return 'The local API was not started';
}

export async function launch(c: Ctx): Promise<number> {
  const f = c.flags;
  const opts: LaunchOptions = {};
  if (typeof f.context === 'string') opts.context = parseContext(f.context);
  if (typeof f.port === 'string') opts.port = parseNumber(f.port, '--port', 1, 65535);
  if (typeof f.idle === 'string') opts.idleMins = parseNumber(f.idle, '--idle', 0, 100000);
  if (f.status && f.stop) throw new UsageError('Use either --status or --stop');
  if (f.variant !== undefined && f.model === undefined) throw new UsageError('--variant needs --model');
  const link = await c.link();
  if (f.status || f.stop) {
    const api = f.stop ? await link.run('api.stop', {}) : (await link.run('status', {})).api;
    c.show(api, () => apiLines(api));
    return api.state === 'error' ? 1 : 0;
  }
  const ask = c.d.tty && !c.json && !f.yes && !f['no-tui'];
  const bare = f.model === undefined && opts.context === undefined && opts.port === undefined && opts.idleMins === undefined;
  const guided = ask && bare;
  /** Someone may have expected questions: there is no terminal, and nothing says that none was wanted. */
  const unasked = bare && !c.d.tty && !c.json && !f.yes && !f['no-tui'] && !f.plan;
  const status = await link.run('status', {});
  const all = await link.run('models.list', {});
  const rows = all.filter((r) => r.kind === 'chat');
  const settings = await link.run('settings.list', {});
  const running = status.api.state === 'on' || status.api.state === 'starting';
  if (running && !f.plan && bare) {
    c.show(status.api, () => [...apiLines(status.api), 'It already runs. To change it, stop it first with: lmx launch --stop']);
    return 0;
  }
  const current = rows.find((r) => r.active) ?? rows.find((r) => r.model === status.model && r.variant === status.variant);

  let row: ModelRow;
  if (guided) {
    if (!rows.length) throw new Failure('There is no chat model to choose from');
    const rank = (r: ModelRow) => (installed(r) ? (r === current ? 0 : 1) : 2);
    const order = [...new Set(rows.map((r) => r.model))];
    row = await choose(c, [...rows].sort((a, b) => rank(a) - rank(b) || order.indexOf(a.model) - order.indexOf(b.model)));
  } else if (typeof f.model === 'string') {
    const named = findModel(all, f.model);
    const group = named.filter((r) => r.kind === 'chat');
    if (!group.length) throw new Failure(`The local API cannot use ${clean(named[0].label)}; it serves the downloadable chat models`);
    const want = typeof f.variant === 'string' ? findVariant(group, f.variant) : undefined;
    let found = want ?? (current && group.includes(current) && installed(current) ? current : undefined) ?? group.find(installed) ?? (group.length === 1 ? group[0] : undefined);
    if (!found && f.plan) found = group.find((r) => r.status === 'paused') ?? group[0];
    if (!found && !ask) throw new Failure(`${clean(group[0].model)} is not downloaded and has several versions; pick one with --variant (${versions(group)}) and pass --yes to download it`);
    row = found ?? (await choose(c, group));
  } else {
    let found = current && installed(current) ? current : rows.find(installed);
    if (!found && f.plan) found = rows.find((r) => r.status === 'paused') ?? rows[0];
    if (!found) throw new Failure(`No chat model is downloaded${c.d.tty ? '' : ' and there is no terminal to ask on'}; pass --model M --variant V --yes, or see lmx models`);
    row = found;
  }

  if (guided) {
    const context = setting(settings, 'context') ?? 32768;
    opts.context = await value(c, `Context size [${context % 1024 ? context : `${context / 1024}k`}]: `, context, parseContext);
    opts.port = await value(c, `Port [${status.api.port}]: `, status.api.port, (s) => parseNumber(s, 'The port', 1, 65535));
  }

  if (!running) {
    opts.context ??= setting(settings, 'context');
    opts.idleMins ??= setting(settings, 'idleMins');
  }
  const need = installed(row) ? 0 : Math.max(0, row.total - row.done);
  if (f.plan) {
    const plan = { model: row.model, variant: row.variant, installed: installed(row), download: need, context: opts.context ?? null, port: opts.port ?? status.api.port, idleMins: opts.idleMins ?? null, running };
    c.show(plan, () => [
      'Would do:',
      `  Model     ${tag(row)} (${clean(row.label)})`,
      `  Download  ${need ? size(need) : 'nothing, already installed'}`,
      `  Context   ${plan.context ?? 'the default'}`,
      `  Idle      ${plan.idleMins === null ? 'the default' : plan.idleMins === 0 ? 'never unload' : `unload after ${plan.idleMins} min`}`,
      `  Address   http://127.0.0.1:${plan.port}/v1`,
      ...(running ? [`  The local API already runs at ${clean(status.api.url)}. Changing it needs lmx launch --stop first.`] : []),
      ...(installed(row) || typeof f.variant === 'string' ? [] : ['  It is not downloaded. Run lmx launch on a terminal to choose, or pass --model, --variant and --yes.']),
      'Nothing was changed.',
    ]);
    return 0;
  }

  if (!installed(row)) {
    if (!f.yes) {
      if (!ask) throw new Failure(`${tag(row)} is not downloaded (${size(need)}); pass --yes to download it`);
      if (/^\s*n/i.test(await c.d.ask(`Download ${clean(row.label)} (${size(need)})? [Y/n] `))) {
        c.print('Nothing was changed.');
        return 0;
      }
    }
    try {
      await download(c.d, link, row.model, row.variant!, { background: false, quiet: c.json });
    } catch (e) {
      if (e instanceof Interrupted && !running) c.d.error('The local API was not started.\n');
      throw e;
    }
  }
  if (guided) await link.run('models.use', { model: row.model, variant: row.variant! });

  for (const k of ['context', 'idleMins'] as const) if (opts[k] === undefined) delete opts[k];
  if (!c.json) c.print('Starting the local API...');
  // A server that already runs is only compared with what was asked for by name.
  const which: LaunchOptions = running && f.model === undefined && !guided ? {} : { model: row.model, ...(row.variant !== null && (!running || guided || f.variant !== undefined) ? { variant: row.variant } : {}) };
  const api = await cancellable(c.d, (signal) => link.run('api.start', { ...opts, ...which }, undefined, signal), () => startedAfterAll(link));
  if (api.state !== 'on') throw new Failure(api.error ?? 'The local API did not start');
  const result = { ...api, model: api.model ?? which.model ?? null };
  c.show(result, () => [
    ...(unasked ? [`There is no terminal to ask on, so your settings were used. To choose, pass ${FLAGS}.`] : []),
    `Address  ${clean(api.url)}`,
    `Model    ${result.model ? clean(result.model) : 'chosen by each request'}`,
    `Version  ${api.variant ? clean(api.variant) : 'chosen by the engine'}`,
    ...(api.context ? [`Context  ${api.context}`] : []),
    ...(api.note ? [clean(api.note)] : []),
    'Next     lmx connect opencode',
    'Stop     lmx launch --stop',
  ]);
  return 0;
}
