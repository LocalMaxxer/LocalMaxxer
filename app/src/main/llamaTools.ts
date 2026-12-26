import { randomBytes } from 'node:crypto';

type Msg = Record<string, unknown>;
type Tool = { function: { name: string; parameters: { properties: Record<string, { type: string }>; required: string[] } } };
type Call = { id: string; type: 'function'; function: { name: string; arguments: string } };

function callId(): string {
  return randomBytes(5).toString('hex').slice(0, 9);
}

function validArg(type: string, value: unknown): boolean {
  if (type === 'string') return typeof value === 'string';
  if (type === 'integer') return Number.isSafeInteger(value) || (typeof value === 'string' && /^-?\d+$/.test(value) && Number.isSafeInteger(Number(value)));
  if (type === 'boolean') return typeof value === 'boolean' || value === 'true' || value === 'false';
  return false;
}

// When tools are off, keep old results in the assistant turn that requested them.
export function plainHistory(history: Msg[]): Msg[] {
  const messages: Msg[] = [];
  let turn: Msg | undefined;
  for (const { role, content, tool_calls } of history) {
    const text = String(content ?? '');
    if (role === 'tool' || (role === 'assistant' && turn)) {
      if (turn) turn.content = [turn.content, role === 'tool' ? '[Tool result]\n' + text : text].filter(Boolean).join('\n\n');
      continue;
    }
    const m = { role, content: text };
    messages.push(m);
    turn = role === 'assistant' && Array.isArray(tool_calls) && tool_calls.length ? m : undefined;
  }
  return messages;
}

// Stored chat history pairs each assistant call with the next tool result, without IDs.
export function toolHistory(history: Msg[], system: string): Msg[] {
  const messages: Msg[] = [];
  const ids: string[] = [];
  let n = 0;
  for (const { role, content, tool_calls } of history) {
    const text = String(content ?? '');
    if (role === 'system') system += '\n\n' + text;
    else if (role === 'tool') {
      if (ids.length) messages.push({ role, content: text, tool_call_id: ids.shift() });
    } else if (role === 'assistant' && Array.isArray(tool_calls) && tool_calls.length) {
      const calls = tool_calls.map(({ name, args }) => {
        const id = String(++n).padStart(9, '0');
        ids.push(id);
        return { id, type: 'function', function: { name, arguments: JSON.stringify(args) } };
      });
      messages.push({ role, content: text, tool_calls: calls });
    } else messages.push({ role, content: text });
  }
  return [{ role: 'system', content: system }, ...messages];
}

export class ToolCalls {
  private calls = new Map<number, Call>();

  add(delta: { index?: number; id?: string; type?: string; function?: { name?: string; arguments?: string } }): void {
    const { index = 0, id, function: fn } = delta;
    if (!Number.isInteger(index) || index < 0 || index >= 120) throw new Error('Invalid tool call index.');
    if ((delta.type != null && delta.type !== 'function') || (fn?.name != null && typeof fn.name !== 'string')
      || (fn?.arguments != null && typeof fn.arguments !== 'string')) throw new Error('Invalid tool call.');
    const call = this.calls.get(index) ?? { id: '', type: 'function', function: { name: '', arguments: '' } };
    if (id) {
      if (typeof id !== 'string' || (call.id && call.id !== id)) throw new Error('Invalid tool call ID.');
      call.id = id;
    }
    if (fn?.name) call.function.name += fn.name;
    if (fn?.arguments) call.function.arguments += fn.arguments;
    this.calls.set(index, call);
  }

  // Check the whole turn before handing any action to the engine.
  finish(reason: string, tools?: Tool[]) {
    if (!this.calls.size && reason !== 'tool_calls') return [];
    if (!tools || !this.calls.size || reason !== 'tool_calls') throw new Error('Incomplete tool call. Try a shorter request.');
    const ids = new Set<string>();
    return Array.from({ length: this.calls.size }, (_, index) => {
      const call = this.calls.get(index);
      if (!call) throw new Error('Missing tool call.');
      const { name, arguments: raw } = call.function;
      const schema = tools.find((t) => t.function.name === name)?.function.parameters;
      if (!schema) throw new Error('The model requested an unknown tool.');
      let args;
      try {
        args = JSON.parse(raw || '{}');
      } catch {
        throw new Error(`Could not read the arguments for ${name}.`);
      }
      if (!args || typeof args !== 'object' || Array.isArray(args) || schema.required.some((key) => !Object.hasOwn(args, key))
        || Object.entries(args).some(([k, v]) => !Object.hasOwn(schema.properties, k) || !validArg(schema.properties[k].type, v))) {
        throw new Error(`Invalid arguments for ${name}.`);
      }
      call.id ||= callId();
      if (ids.has(call.id)) throw new Error('Duplicate tool call ID.');
      ids.add(call.id);
      return { call, name, args: Object.fromEntries(Object.entries(args).map(([k, v]) => [k, String(v)])) };
    });
  }
}

export class ToolAgent {
  private pending?: { call?: string; resolve: (m: Msg) => void; reject: (e: Error) => void };
  tools?: Tool[];

  constructor(readonly id: string, private send: (msg: Msg) => boolean) {}

  private request(msg: Msg, call?: string): Promise<Msg> {
    return new Promise((resolve, reject) => {
      this.pending = { call, resolve, reject };
      if (!this.send({ ...msg, id: this.id, call })) reject(new Error('The LocalMaxxer engine is unavailable.'));
    });
  }

  async start(agent: unknown, context: number): Promise<string> {
    const timer = setTimeout(() => this.pending?.reject(new Error('Update the LocalMaxxer engine to use GGUF tools.')), 15000);
    try {
      const ready = await this.request({ type: 'gguf_agent', agent, context });
      if (!Array.isArray(ready.tools) || !ready.tools.length) throw new Error('The engine did not list any tools.');
      this.tools = ready.tools;
      return ready.system + '\nUse relative paths in the working folder. Copy filenames exactly as given by the user.';
    } finally {
      clearTimeout(timer);
    }
  }

  run(call: string, name: string, args: Record<string, string>): Promise<Msg> {
    return this.request({ type: 'gguf_tool', name, args }, call);
  }

  owns(m: Msg): boolean {
    return m.id === this.id && m.call === this.pending?.call;
  }

  message(m: Msg): void {
    const p = this.pending;
    if (!p || m.id !== this.id) return;
    if (p.call ? m.type !== 'tool_result' || m.call !== p.call : m.type !== 'gguf_ready') return;
    this.pending = undefined;
    p.resolve(m);
  }

  stop(): void {
    this.pending?.reject(new Error('Stopped'));
    this.send({ type: 'cancel', id: this.id });
  }
}
