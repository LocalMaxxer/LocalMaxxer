import * as path from 'node:path';
import type { ControlLink } from './controlTypes';
import { cancellable, clean, Deps, Failure } from './cliIo';

/** What is used of ./opencode. */
export interface Opencode {
  opencodeDir(env?: NodeJS.ProcessEnv, home?: string): string;
  apiModels(baseURL: string): Promise<string[]>;
  addToOpencode(baseURL: string, downloaded: string[], dir?: string, context?: number): { ok: boolean; changed: boolean; files: string[]; backups: string[]; message: string };
}

export function loadOpencode(): Opencode {
  const file = './opencode';
  try {
    require.resolve(file);
  } catch {
    throw new Failure('lmx connect opencode is not available in this build');
  }
  return require(file) as Opencode;
}

export interface ConnectRequest {
  target: 'opencode';
  /** Write without asking. */
  write: boolean;
  /** Send the running API one request with a tool. */
  check: boolean;
}

export interface ConnectContext {
  d: Deps;
  json: boolean;
  link(): Promise<ControlLink>;
  print(line: string): void;
  show(value: unknown, human: () => string[]): void;
}

export const TOOLS = [{ id: 'opencode', about: 'The opencode coding agent in the terminal' }];

const reason = (body: string, status: number): string => {
  try {
    const e = (JSON.parse(body) as { error?: { message?: string } | string }).error;
    const text = typeof e === 'string' ? e : e?.message;
    if (text) return text;
  } catch {
  }
  return `HTTP ${status}`;
};

async function check(c: ConnectContext, baseURL: string, model: string): Promise<number> {
  if (!c.json) c.print(`Sending a test request to ${model}. The first one loads the model and can take a while.`);
  const tool = { type: 'function', function: { name: 'ping', description: 'Answers pong.', parameters: { type: 'object', properties: {} } } };
  const answer = await cancellable(c.d, async (signal) => {
    let res: Response;
    let body: string;
    try {
      res = await fetch(`${baseURL}/chat/completions`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model, messages: [{ role: 'user', content: 'Call the ping tool.' }], tools: [tool], max_tokens: 128 }), signal });
      body = await res.text();
    } catch (e) {
      const err = e as Error & { cause?: Error };
      throw new Failure(`The test request failed: ${err.cause?.message ?? err.message}`);
    }
    if (!res.ok) throw new Failure(`The test request failed: ${reason(body, res.status)}`);
    try {
      const message = (JSON.parse(body) as { choices?: { message?: { tool_calls?: unknown[] } }[] }).choices?.[0]?.message;
      if (message) return { ok: true, baseURL, model, toolCall: !!message.tool_calls?.length };
    } catch {
    }
    throw new Failure('The test request failed: the answer is not what an OpenAI-style API sends');
  });
  c.show(answer, () => [`ok  ${clean(model)} answered${answer.toolCall ? ' and called the tool' : ', but did not call the tool this time'}.`]);
  return 0;
}

/** Returns the exit code. */
export async function connect(request: ConnectRequest, c: ConnectContext): Promise<number> {
  const opencode = c.d.opencode();
  const status = await (await c.link()).run('status', {});
  const baseURL = `http://127.0.0.1:${status.api.port}/v1`;
  let models: string[];
  try {
    models = await opencode.apiModels(baseURL);
  } catch {
    throw new Failure(`The local API does not answer at ${baseURL}; start it with lmx launch`);
  }
  if (request.check) {
    const model = status.api.model && models.includes(status.api.model) ? status.api.model : models[0];
    if (!model) throw new Failure('No model is downloaded yet; get one with lmx models download');
    return check(c, baseURL, model);
  }
  const dir = opencode.opencodeDir(c.d.env);
  const context = status.api.state === 'on' ? status.api.context ?? 32768 : undefined;
  const plan = [`Config folder  ${clean(dir)}`, `Address        ${baseURL}`, `Models         ${models.map(clean).join(', ') || 'none downloaded'}`, `Context        ${context ? `${context} tokens` : 'the default'}`];
  const ask = !request.write && c.d.tty && !c.json;
  if (!request.write) {
    if (!ask) {
      c.show({ configDir: dir, baseURL, models, context: context ?? null, written: false }, () => [...plan, `Nothing was written. To add LocalMaxxer to ${clean(path.join(dir, 'opencode.json'))}, run lmx connect opencode --write.`]);
      return 0;
    }
    plan.forEach((l) => c.print(l));
    if (models.length && !/^\s*y(es)?\s*$/i.test(await c.d.ask('Write this into the opencode config? [y/N] '))) {
      c.print('Nothing was written.');
      return 0;
    }
  }
  const result = opencode.addToOpencode(baseURL, models, dir, context);
  if (!result.ok) throw new Failure(result.message);
  c.show(result, () => [clean(result.message)]);
  return 0;
}
