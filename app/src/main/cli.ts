import * as path from 'node:path';
import * as readline from 'node:readline';
import type { ControlLink, ModelRow, SettingInfo } from './controlTypes';
import { Args, findModel, findVariant, parseArgs, parseContext, unknownWord, versions } from './cliArgs';
import { connect, loadOpencode, TOOLS } from './cliConnect';
import { doctor, system } from './cliDoctor';
import { download, progressText } from './cliDownload';
import { cancellable, clean, Deps, Failure, Interrupted, paint, sentence, size, table, UsageError } from './cliIo';
import { apiLines, launch } from './cliLaunch';
import { appVersion, enginePath, parseSetting, specOf } from './settings';

export interface Ctx {
  d: Deps;
  json: boolean;
  args: string[];
  flags: Args['flags'];
  link(): Promise<ControlLink>;
  print(line: string): void;
  /** The result of a command: one JSON document, or the lines for a person. */
  show(value: unknown, human: () => string[]): void;
}

interface Command {
  usage: string[];
  about: string;
  more?: string[];
  flags?: string[];
  run(c: Ctx): Promise<number>;
}

const need = (c: Ctx, min: number, max: number, usage: string): string[] => {
  if (c.args.length < min || c.args.length > max) throw new UsageError(`Usage: lmx ${usage}`);
  return c.args;
};

const rowsOf = async (c: Ctx): Promise<ModelRow[]> => (await c.link()).run('models.list', {});

const STATUS: Record<ModelRow['status'], string> = { missing: 'not downloaded', 'missing-file': 'file is missing', downloading: 'downloading', checking: 'checking', verifying: 'verifying', preparing: 'preparing', paused: 'paused', done: 'installed', error: 'error' };

const stateOf = (r: ModelRow): string => (r.status !== 'done' && r.status !== 'missing' && r.done > 0 && r.total > 0 ? `${STATUS[r.status]} ${Math.floor((r.done / r.total) * 100)}%` : STATUS[r.status]);

const named = (model: string, variant?: string | null): { model: string; variant?: string } => ({ model, ...(variant ? { variant } : {}) });

/** The one row a command acts on. Without a version, `likely` narrows the model's versions down. */
function pick(rows: ModelRow[], model: string, variant: string | undefined, likely: (r: ModelRow) => boolean, exact = false): ModelRow {
  const group = findModel(rows, model, exact);
  if (variant !== undefined) return findVariant(group, variant, exact);
  if (group.length === 1) return group[0];
  const some = group.filter(likely);
  if (some.length === 1) return some[0];
  throw new Failure(`Name a version of ${clean(group[0].model)}: ${versions(some.length ? some : group.filter((r) => r.kind !== 'part'))}`);
}

const MODELS: Record<string, (c: Ctx, args: string[]) => Promise<number>> = {
  async list(c, args) {
    if (args.length) throw new UsageError('Usage: lmx models list');
    const all = await rowsOf(c);
    const order = [...new Set(all.map((r) => r.model))];
    const rows = [...all].sort((a, b) => order.indexOf(a.model) - order.indexOf(b.model));
    c.show(rows, () => [
      ...table([[' ', 'MODEL', 'VERSION', 'NAME', 'SIZE', 'STATUS'], ...rows.map((r) => [r.active ? '*' : ' ', clean(r.model), clean(r.variant ?? '-'), clean(r.label), size(r.total), stateOf(r)])]),
      ...(rows.some((r) => r.active) ? ['', '* is the model in use'] : []),
    ]);
    return 0;
  },
  async use(c, args) {
    if (args.length < 1 || args.length > 2) throw new UsageError('Usage: lmx models use MODEL [VERSION]');
    const rows = await rowsOf(c);
    const group = findModel(rows, args[0]);
    const variant = args[1] === undefined ? undefined : findVariant(group, args[1]).variant;
    const row = await (await c.link()).run('models.use', named(group[0].model, variant));
    c.show(row, () => [`Now using ${clean(row.model)}${row.variant ? ` ${clean(row.variant)}` : ''}.`]);
    return 0;
  },
  async download(c, args) {
    if (args.length < 1 || args.length > 2) throw new UsageError('Usage: lmx models download MODEL [VERSION] [--background]');
    const row = pick(await rowsOf(c), args[0], args[1], (r) => r.kind !== 'part' && r.status === 'paused');
    if (row.variant === null) throw new Failure(`${clean(row.label)} is an imported model, there is nothing to download`);
    const background = !!c.flags.background;
    if (!c.json && !background) c.print(`Downloading ${clean(row.label)} (${size(row.total)}). Press Ctrl+C to pause.`);
    const s = await download(c.d, await c.link(), row.model, row.variant, { background, quiet: c.json });
    c.show(s, () => [s.status === 'done' ? `${clean(row.label)} is installed.` : `Downloading ${clean(row.label)} in the background. Check it with lmx downloads.`]);
    return 0;
  },
  async pause(c, args) {
    if (args.length < 1 || args.length > 2) throw new UsageError('Usage: lmx models pause MODEL [VERSION]');
    const row = pick(await rowsOf(c), args[0], args[1], (r) => r.status === 'downloading' || r.status === 'checking' || r.status === 'verifying' || r.status === 'preparing');
    if (row.variant === null) throw new Failure(`${clean(row.label)} is an imported model, there is no download to pause`);
    await (await c.link()).run('download.pause', { model: row.model, variant: row.variant });
    c.show(null, () => [`Paused ${clean(row.label)}. Continue with: lmx models download ${clean(row.model)} ${clean(row.variant)}`]);
    return 0;
  },
  async remove(c, args) {
    if (args.length < 1 || args.length > 2) throw new UsageError('Usage: lmx models remove MODEL [VERSION] [--yes]');
    const row = pick(await rowsOf(c), args[0], args[1], (r) => r.status !== 'missing', true);
    const imported = row.kind === 'imported';
    const what = imported
      ? `the list entry of ${clean(row.label)}; the file ${clean(row.path ?? 'you imported')} stays`
      : `the downloaded files of ${clean(row.label)} (${size(row.done)}${row.path ? ` in ${clean(row.path)}` : ''})`;
    if (!imported && row.status === 'missing') throw new Failure(`${clean(row.label)} is not downloaded`);
    if (!c.flags.yes) {
      if (!c.d.tty || c.json) throw new Failure(`Removing needs --yes when lmx cannot ask; it deletes ${what}`);
      if (!/^\s*y(es)?\s*$/i.test(await c.d.ask(`This deletes ${what}. Continue? [y/N] `))) {
        c.print('Nothing was removed.');
        return 1;
      }
    }
    const done = await (await c.link()).run('models.remove', named(row.model, row.variant));
    c.show(done, () => [`Removed ${what}.`, ...(done ? [clean(done.note)] : [])]);
    return 0;
  },
  async import(c, args) {
    if (args.length !== 1) throw new UsageError('Usage: lmx models import PATH [--name NAME]');
    const name = typeof c.flags.name === 'string' ? { name: c.flags.name } : {};
    const link = await c.link();
    let last = '';
    const file = path.resolve(c.d.cwd, args[0]);
    const m = await cancellable(
      c.d,
      (signal) =>
        link.run('models.import', { path: file, ...name }, (p) => {
          const line = `${clean(p.text)}${p.total ? ` ${Math.floor(((p.done ?? 0) / p.total) * 10) * 10}%` : ''}`;
          if (!c.json && line !== last) c.print((last = line));
        }, signal),
      async () => ((await link.run('models.list', {})).some((r) => r.kind === 'imported' && r.path === file) ? `${clean(file)} is in your model list` : 'Nothing was imported'),
    );
    c.show(m, () => [`Imported ${clean(m.name)} as ${clean(m.id)}.`]);
    return 0;
  },
  async rename(c, args) {
    if (args.length !== 2) throw new UsageError('Usage: lmx models rename ID NAME');
    const group = findModel((await rowsOf(c)).filter((r) => r.kind === 'imported'), args[0]);
    await (await c.link()).run('models.rename', { model: group[0].model, name: args[1] });
    c.show(null, () => [`Renamed ${clean(group[0].label)} to ${clean(args[1])}.`]);
    return 0;
  },
};

const shown = (v: unknown): string => (v === null || v === undefined || v === '' ? '-' : clean(typeof v === 'object' ? JSON.stringify(v) : v));

async function findSetting(c: Ctx, key: string): Promise<SettingInfo> {
  const list = await (await c.link()).run('settings.list', {});
  const found = list.find((s) => s.key.toLowerCase() === key.toLowerCase());
  if (!found) throw new UsageError(unknownWord('setting', key, list.map((s) => s.key)));
  return found;
}

/** Only the shell's own shorthands are resolved here. A value the setting cannot take is wrong usage; the op checks the rest. */
function typed(c: Ctx, s: SettingInfo, text: string): unknown {
  if (s.readOnly) return text;
  const value = s.type === 'path' && text !== '' ? path.resolve(c.d.cwd, text) : s.key === 'context' && /^\d+[km]$/i.test(text) ? parseContext(text) : text;
  const spec = specOf(s.key);
  try {
    if (spec) parseSetting(spec, value);
  } catch (e) {
    throw new UsageError((e as Error).message);
  }
  return value;
}

const SETTINGS: Record<string, (c: Ctx, args: string[]) => Promise<number>> = {
  async list(c, args) {
    if (args.length) throw new UsageError('Usage: lmx settings list');
    const list = await (await c.link()).run('settings.list', {});
    c.show(list, () => table([['KEY', 'VALUE', 'ABOUT'], ...list.map((s) => [clean(s.key), shown(s.value), clean(s.help) + (s.choices ? ` (${s.choices.map(clean).join(', ')})` : '') + (s.readOnly ? ' [read-only, change it in the app]' : '')])]));
    return 0;
  },
  async get(c, args) {
    if (args.length !== 1) throw new UsageError('Usage: lmx settings get KEY');
    const s = await findSetting(c, args[0]);
    c.show(s, () => [shown(s.value)]);
    return 0;
  },
  async set(c, args) {
    if (args.length !== 2) throw new UsageError('Usage: lmx settings set KEY VALUE');
    const found = await findSetting(c, args[0]);
    const value = typed(c, found, args[1]);
    const s = await (await c.link()).run('settings.set', { key: found.key, value }).catch((e: Error) => {
      throw /^There is no (folder|model) /.test(e.message) ? new UsageError(e.message) : e;
    });
    c.show(s, () => [`${clean(s.key)} = ${shown(s.value)}`]);
    return 0;
  },
  async reset(c, args) {
    if (args.length !== 1) throw new UsageError('Usage: lmx settings reset KEY');
    const found = await findSetting(c, args[0]);
    const s = await (await c.link()).run('settings.reset', { key: found.key });
    c.show(s, () => [`${clean(s.key)} = ${shown(s.value)} (default)`]);
    return 0;
  },
};

const group = (subs: Record<string, (c: Ctx, args: string[]) => Promise<number>>) => (c: Ctx): Promise<number> => {
  const [sub = 'list', ...rest] = c.args;
  if (!Object.hasOwn(subs, sub)) throw new UsageError(unknownWord('command', sub, Object.keys(subs)));
  return subs[sub](c, rest);
};

const COMMANDS: Record<string, Command> = {
  launch: {
    usage: ['launch [--model M [--variant V]] [--context SIZE] [--port N] [--idle MIN] [--yes] [--no-tui] [--plan]', 'launch --status | --stop'],
    about: 'Start the local API with a chat model',
    more: [
      'Without options on a terminal it asks for the model, context size and port.',
      'With --yes, --no-tui or no terminal it asks nothing and uses the options and your settings.',
      '--variant picks the version of the model, as lmx models shows it.',
      '--context takes 32k, 64k, 128k or a number. --idle unloads the model after that many minutes, 0 never.',
      '--yes also allows a download. --plan shows what would happen and changes nothing.',
    ],
    flags: ['model', 'variant', 'context', 'port', 'idle', 'yes', 'no-tui', 'plan', 'status', 'stop'],
    run: (c) => {
      need(c, 0, 0, 'launch [options]');
      return launch(c);
    },
  },
  connect: {
    usage: ['connect', 'connect opencode [--write] [--check]'],
    about: 'Set up another program to use the local API',
    more: [
      'Without a name it lists the programs it knows.',
      'connect opencode shows the config folder, address and models, and asks before it writes.',
      '--write writes without asking. Without a terminal and without --write nothing is written.',
      '--check sends the running API one small request with a tool.',
    ],
    flags: ['write', 'check'],
    run: (c) => {
      const [target] = need(c, 0, 1, 'connect [opencode] [--write] [--check]');
      if (c.flags.write && c.flags.check) throw new UsageError('Use either --write or --check');
      if (target === undefined) {
        if (c.flags.write || c.flags.check) throw new UsageError('Name the program, as in lmx connect opencode');
        c.show(TOOLS, () => [...table(TOOLS.map((t) => [t.id, t.about])), '', 'Set one up with: lmx connect opencode']);
        return Promise.resolve(0);
      }
      if (target.toLowerCase() !== 'opencode') throw new UsageError(unknownWord('program', target, TOOLS.map((t) => t.id)));
      return connect({ target: 'opencode', write: !!c.flags.write, check: !!c.flags.check }, c);
    },
  },
  models: {
    usage: ['models [list]', 'models use MODEL [VERSION]', 'models download MODEL [VERSION] [--background]', 'models pause MODEL [VERSION]', 'models remove MODEL [VERSION] [--yes]', 'models import PATH [--name NAME]', 'models rename ID NAME'],
    about: 'List, choose, download, import and remove models',
    more: ['MODEL and VERSION are the names in lmx models list, in any case.', 'remove asks first. For an imported model it only removes the list entry, your file stays.'],
    flags: ['background', 'yes', 'name'],
    run: (c) => {
      const sub = c.args[0] ?? 'list';
      for (const [flag, of] of [['background', 'download'], ['yes', 'remove'], ['name', 'import']]) if (c.flags[flag] !== undefined && sub !== of) throw new UsageError(`--${flag} belongs to lmx models ${of}`);
      return group(MODELS)(c);
    },
  },
  downloads: {
    usage: ['downloads'],
    about: 'Show unfinished downloads',
    run: async (c) => {
      need(c, 0, 0, 'downloads');
      const list = (await (await c.link()).run('status', {})).downloads.filter((s) => s.status !== 'missing' && s.status !== 'done');
      c.show(list, () => (list.length ? table(list.map((s) => [clean(s.model), clean(s.variant), progressText(s) + (s.error ? `  ${clean(s.error)}` : '')])) : ['No downloads are running or paused.']));
      return 0;
    },
  },
  settings: {
    usage: ['settings [list]', 'settings get KEY', 'settings set KEY VALUE', 'settings reset KEY'],
    about: 'Read and change settings',
    run: group(SETTINGS),
  },
  status: {
    usage: ['status'],
    about: 'Show the app, the model, the local API and the folders',
    run: async (c) => {
      need(c, 0, 0, 'status');
      const s = await (await c.link()).run('status', {});
      const busy = s.downloads.filter((x) => x.status !== 'missing' && x.status !== 'done').length;
      c.show(s, () => [
        `LocalMaxxer ${clean(s.version)}`,
        `App        ${s.app ? 'running' : 'not running'}`,
        `Chat model ${s.model ? `${clean(s.model)}${s.variant ? ` ${clean(s.variant)}` : ''}` : 'none chosen'}`,
        ...apiLines(s.api),
        `Port       ${s.api.port}`,
        `Models     ${clean(s.modelsDir)}`,
        `Settings   ${clean(s.userData)}`,
        `Downloads  ${busy ? `${busy} unfinished, see lmx downloads` : 'none'}`,
      ]);
      return 0;
    },
  },
  doctor: {
    usage: ['doctor'],
    about: 'Check the engine, the models folder, the port and the graphics card',
    run: (c) => {
      need(c, 0, 0, 'doctor');
      return doctor(c);
    },
  },
};

export function help(name: string | undefined, color = false): string[] {
  const names = Object.keys(COMMANDS);
  if (name !== undefined && name !== 'help') {
    if (!Object.hasOwn(COMMANDS, name)) throw new UsageError(unknownWord('command', name, names));
    const cmd = COMMANDS[name];
    return [cmd.about + '.', '', ...cmd.usage.map((u) => `  lmx ${u}`), ...(cmd.more ? ['', ...cmd.more] : []), '', '--output json prints the result as JSON.'];
  }
  return [
    `${paint(color, 1, 'lmx')}  LocalMaxxer from the terminal`,
    '',
    ...table(names.map((n) => [n, COMMANDS[n].about])).map((l) => `  ${l}`),
    '',
    '  lmx help COMMAND   details of one command',
    '  lmx --version      the version',
    '  --output json      print the result as JSON',
  ];
}

export async function main(argv: string[], d: Deps): Promise<number> {
  let link: Promise<ControlLink> | null = null;
  const print = (line: string) => d.write(`${line}\n`);
  try {
    const { pos, flags } = parseArgs(argv);
    if (flags.output !== undefined && flags.output !== 'json' && flags.output !== 'human') throw new UsageError('--output takes json or human');
    const json = flags.output === 'json';
    const show = (value: unknown, human: () => string[]) => (json ? print(JSON.stringify(value, null, 2)) : human().forEach(print));
    const [name, ...args] = pos;
    if (flags.version) {
      show({ version: d.version }, () => [`lmx ${d.version}`]);
      return 0;
    }
    if (name === undefined || name === 'help' || flags.help) {
      const topic = name === 'help' ? args[0] : name;
      const lines = help(topic, d.color && !json);
      show({ help: lines }, () => lines);
      return 0;
    }
    if (!Object.hasOwn(COMMANDS, name)) throw new UsageError(unknownWord('command', name, [...Object.keys(COMMANDS), 'help']));
    const cmd = COMMANDS[name];
    const wrong = Object.keys(flags).find((f) => f !== 'output' && !cmd.flags?.includes(f));
    if (wrong) throw new UsageError(`lmx ${name} has no option --${wrong}`);
    return await cmd.run({ d, json, args, flags, print: json ? () => {} : print, show, link: () => (link ??= d.open()) });
  } catch (e) {
    if (e instanceof Interrupted) return 130;
    const usage = e instanceof UsageError;
    d.error(`lmx: ${sentence((e as Error).message || String(e))}${usage ? ' See lmx help.' : ''}\n`);
    return usage ? 2 : 1;
  } finally {
    const open = link as Promise<ControlLink> | null;
    if (open) await open.then((l) => l.close()).catch(() => {});
  }
}

function realDeps(): Deps {
  let gone = false;
  for (const stream of [process.stdout, process.stderr]) {
    stream.on('error', (e: NodeJS.ErrnoException) => {
      if (e.code !== 'EPIPE') throw e;
      gone = true;
    });
  }
  const waiting = new Set<() => void>();
  let pressed = 0;
  process.on('SIGINT', () => {
    if (++pressed > 1 || !waiting.size) process.exit(130);
    for (const fn of waiting) fn();
  });
  const terminal = !!process.stdout.isTTY;
  return {
    write: (s) => void (gone || process.stdout.write(s)),
    error: (s) => void (gone || process.stderr.write(s)),
    tty: terminal && !!process.stdin.isTTY,
    color: terminal && !process.env.NO_COLOR,
    env: process.env,
    cwd: process.cwd(),
    version: appVersion(),
    open: async () => (await import('./control')).openControl(),
    ask: (question) =>
      new Promise((resolve, reject) => {
        const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
        let answered = false;
        rl.on('SIGINT', () => rl.close());
        rl.on('close', () => {
          if (answered) return;
          process.stdout.write('\n');
          reject(new Interrupted());
        });
        rl.question(question, (a) => {
          answered = true;
          rl.close();
          resolve(a);
        });
      }),
    onInterrupt: (fn) => {
      waiting.add(fn);
      return () => void waiting.delete(fn);
    },
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    system: system(() => enginePath()),
    opencode: loadOpencode,
  };
}

if (require.main === module) {
  delete process.env.ELECTRON_RUN_AS_NODE;
  void main(process.argv.slice(2), realDeps()).then((code) => {
    process.exitCode = code;
  });
}
