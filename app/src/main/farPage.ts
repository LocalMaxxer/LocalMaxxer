interface Target {
  type: string;
  url: string;
  title: string;
  webSocketDebuggerUrl?: string;
}

const isPage = (t: Target): boolean => t.type === 'page' && !!t.webSocketDebuggerUrl && !/^(devtools|chrome-extension):/.test(t.url);

export async function farTargets(origin: string): Promise<Target[]> {
  try {
    const r = await fetch(`${origin}/json/list`, { signal: AbortSignal.timeout(1_200) });
    const list = r.ok ? ((await r.json()) as Target[]) : [];
    return Array.isArray(list) ? list.filter(isPage) : [];
  } catch {
    return [];
  }
}

export class FarPage {
  url = '';
  title = '';
  notes: string[] = [];
  open = true;
  private count = 0;
  private waiting = new Map<number, { yes: (v: any) => void; no: (e: Error) => void }>();

  private constructor(readonly origin: string, readonly address: string, private readonly ws: WebSocket) {
    ws.onmessage = (e) => this.hear(JSON.parse(String(e.data)) as { id?: number; result?: unknown; error?: { message: string }; method?: string; params?: any });
    ws.onclose = () => {
      this.open = false;
      for (const w of this.waiting.values()) w.no(new Error('The program was closed, so its window is gone. Start it again, then open the same address.'));
      this.waiting.clear();
    };
  }

  static async attach(origin: string, target: Target): Promise<FarPage> {
    const address = target.webSocketDebuggerUrl ?? '';
    const ws = new WebSocket(address);
    await new Promise<void>((yes, no) => {
      ws.onopen = () => yes();
      ws.onerror = () => no(new Error('The window of the program did not answer.'));
      setTimeout(() => no(new Error('The window of the program did not answer.')), 4_000);
    });
    const page = new FarPage(origin, address, ws);
    [page.url, page.title] = [target.url, target.title];
    await page.send('Runtime.enable');
    await page.send('Page.enable').catch(() => undefined);
    await page.send('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => undefined);
    return page;
  }

  private note(text: string): void {
    const line = text.replace(/%c/g, '').replace(/\s+/g, ' ').slice(0, 300);
    if (line && this.notes.length < 12 && !this.notes.includes(line)) this.notes.push(line);
  }

  private hear(m: { id?: number; result?: unknown; error?: { message: string }; method?: string; params?: any }): void {
    if (m.id !== undefined) {
      const w = this.waiting.get(m.id);
      this.waiting.delete(m.id);
      if (m.error) w?.no(new Error(m.error.message));
      else w?.yes(m.result);
      return;
    }
    if (m.method === 'Runtime.exceptionThrown') this.note(String(m.params?.exceptionDetails?.exception?.description ?? m.params?.exceptionDetails?.text ?? 'error'));
    if (m.method === 'Runtime.consoleAPICalled' && m.params?.type === 'error') this.note((m.params.args as { value?: unknown; description?: string }[]).map((a) => String(a.description ?? a.value ?? '')).join(' '));
    if (m.method === 'Page.javascriptDialogOpening') {
      this.note(`A dialog asked: "${String(m.params?.message)}". It was answered with OK.`);
      void this.send('Page.handleJavaScriptDialog', { accept: true }).catch(() => undefined);
    }
    if (m.method === 'Page.frameNavigated' && !m.params?.frame?.parentId) this.url = String(m.params.frame.url);
  }

  send(method: string, params: Record<string, unknown> = {}, ms = 10_000): Promise<any> {
    if (!this.open) return Promise.reject(new Error('The program was closed, so its window is gone. Start it again, then open the same address.'));
    const id = ++this.count;
    return new Promise((yes, no) => {
      this.waiting.set(id, { yes, no });
      this.ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => {
        if (this.waiting.delete(id)) no(new Error('The window of the program stopped responding.'));
      }, ms);
    });
  }

  async js<T>(code: string, ms: number): Promise<T> {
    const r = await this.send('Runtime.evaluate', { expression: code, awaitPromise: true, returnByValue: true, userGesture: true }, ms);
    if (r?.exceptionDetails) throw new Error(String(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text ?? 'The script failed.'));
    return r?.result?.value as T;
  }

  close(): void {
    this.open = false;
    this.ws.close();
  }
}
