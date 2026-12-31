import { h, icon, logo, PC } from './dom.js';
import { t } from './i18n.js';
import * as store from './store.js';

export interface PinPadOpts {
  title: string;
  sub?: string;
  submitLabel?: string;
  onSubmit(pin: string): Promise<string | null>;
}

export function pinPad(opts: PinPadOpts): { el: HTMLElement; destroy(): void; reset(title?: string, sub?: string): void } {
  let pin = '';
  let busy = false;
  const title = h('div', { class: 'pin-title' }, opts.title);
  const sub = h('div', { class: 'pin-sub' }, opts.sub ?? '');
  const dots = h('div', { class: 'pin-dots' });
  const msg = h('div', { class: 'pin-msg' });
  const render = () => {
    dots.replaceChildren(...Array.from({ length: Math.max(4, Math.min(8, pin.length + (pin.length < 8 ? 1 : 0))) }, (_, i) => h('span', { class: `pin-dot ${i < pin.length ? 'on' : ''}` })));
  };
  const submit = async () => {
    if (busy || pin.length < 4) {
      if (pin.length < 4) msg.textContent = t('Use 4 to 8 digits.');
      return;
    }
    busy = true;
    el.classList.add('busy');
    const err = await opts.onSubmit(pin);
    busy = false;
    el.classList.remove('busy');
    pin = '';
    render();
    if (err) {
      msg.textContent = err;
      el.classList.remove('shake');
      void el.offsetWidth;
      el.classList.add('shake');
    } else msg.textContent = '';
  };
  const press = (k: string) => {
    if (busy) return;
    if (k === 'back') pin = pin.slice(0, -1);
    else if (k === 'ok') {
      void submit();
      return;
    } else if (pin.length < 8) pin += k;
    msg.textContent = '';
    render();
  };
  const key = (label: string | Node, k: string, cls = '') => h('button', { class: `pin-key ${cls}`, type: 'button', 'aria-label': k === 'back' ? 'Delete' : k === 'ok' ? 'Continue' : k, onclick: () => press(k) }, label);
  const pad = h('div', { class: 'pin-pad' },
    ...['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((d) => key(d, d)),
    key(icon('close', 16), 'back', 'aux'),
    key('0', '0'),
    key(icon('arrowRight', 18), 'ok', 'go'),
  );
  const el = h('div', { class: 'pin' }, title, sub, dots, msg, pad);
  const onKey = (e: KeyboardEvent) => {
    if (/^\d$/.test(e.key)) press(e.key);
    else if (e.key === 'Backspace') press('back');
    else if (e.key === 'Enter') press('ok');
    else return;
    e.preventDefault();
  };
  document.addEventListener('keydown', onKey);
  render();
  return {
    el,
    destroy: () => document.removeEventListener('keydown', onKey),
    reset: (nextTitle?: string, nextSub?: string) => {
      pin = '';
      if (nextTitle) title.textContent = t(nextTitle);
      if (nextSub !== undefined) sub.textContent = t(nextSub);
      msg.textContent = '';
      render();
    },
  };
}

export function lockScreen(root: HTMLElement, max: number, fails: number): Promise<Record<string, unknown>> {
  return new Promise((resolve) => {
    const left = max - fails;
    const pad = pinPad({
      title: 'LocalMaxxer is locked',
      sub: left < max ? t(left === 1 ? '{left} try left before everything on this {pc} is erased.' : '{left} tries left before everything on this {pc} is erased.', { left, pc: PC }) : 'Enter your PIN to open your chats and bots.',
      onSubmit: async (pin) => {
        const r = await window.lmx.unlock(pin);
        if (r.ok) {
          pad.destroy();
          resolve(r.data);
          return null;
        }
        if (r.wipe) {
          pad.destroy();
          root.replaceChildren(h('div', { class: 'lock-screen' }, h('div', { class: 'pin' }, h('div', { class: 'pin-title' }, 'Erasing everything'), h('div', { class: 'pin-sub' }, 'Too many wrong PINs. LocalMaxxer is deleting its models, chats and caches, then it restarts fresh.'), h('span', { class: 'spinner-sm' }))));
          return null;
        }
        return t(r.left === 1 ? 'Wrong PIN. {left} try left before everything is erased.' : 'Wrong PIN. {left} tries left before everything is erased.', { left: r.left });
      },
    });
    root.replaceChildren(h('div', { class: 'lock-screen' }, h('div', { class: 'lock-logo' }, logo(44)), pad.el));
  });
}

function modal(content: HTMLElement, onClose: () => void): { close(): void } {
  const back = h('div', { class: 'modal-back' }, h('div', { class: 'modal' }, h('button', { class: 'modal-x', type: 'button', 'aria-label': 'Close', onclick: () => close() }, icon('close', 15)), content));
  const close = () => {
    back.remove();
    document.removeEventListener('keydown', esc);
    onClose();
  };
  const esc = (e: KeyboardEvent) => {
    if (e.key === 'Escape') close();
  };
  back.addEventListener('mousedown', (e) => {
    if (e.target === back) close();
  });
  document.addEventListener('keydown', esc);
  document.body.append(back);
  return { close };
}

export function setupPin(onPin: (pin: string) => Promise<boolean>): Promise<boolean> {
  return new Promise((resolve) => {
    let first = '';
    let done = false;
    const pad = pinPad({
      title: 'Choose a PIN',
      sub: '4 to 8 digits. 6 or more is much harder to guess.',
      onSubmit: async (pin) => {
        if (!first) {
          first = pin;
          pad.reset('Enter it again', 'There is no way to recover a forgotten PIN.');
          return null;
        }
        if (pin !== first) {
          first = '';
          pad.reset('Choose a PIN', '4 to 8 digits. 6 or more is much harder to guess.');
          return t('The PINs did not match. Start again.');
        }
        const ok = await onPin(pin);
        if (!ok) return t('Could not turn on the lock.');
        done = true;
        m.close();
        return null;
      },
    });
    const m = modal(h('div', { class: 'modal-body' }, pad.el, h('div', { class: 'pin-note' }, icon('lock', 13), 'Chats and bots are encrypted with AES-256 using a key made from your PIN. Three wrong PINs erase everything.')), () => {
      pad.destroy();
      resolve(done);
    });
  });
}

export function askPin(title: string, sub: string, check: (pin: string) => Promise<string | null>): Promise<boolean> {
  return new Promise((resolve) => {
    let done = false;
    const pad = pinPad({
      title,
      sub,
      onSubmit: async (pin) => {
        const err = await check(pin);
        if (err) return err;
        done = true;
        m.close();
        return null;
      },
    });
    const m = modal(h('div', { class: 'modal-body' }, pad.el), () => {
      pad.destroy();
      resolve(done);
    });
  });
}

export function confirmPanic(): Promise<boolean> {
  return new Promise((resolve) => {
    let done = false;
    let timer: number | undefined;
    const fill = h('span', { class: 'hold-fill' });
    const label = h('span', { class: 'hold-label' }, 'Hold to erase everything');
    const btn = h('button', { class: 'hold-btn', type: 'button' }, fill, label);
    const start = (e: Event) => {
      e.preventDefault();
      btn.classList.add('holding');
      timer = window.setTimeout(() => {
        done = true;
        label.textContent = t('Erasing…');
        btn.classList.add('fired');
        void window.lmx.panic().then(() => m.close());
      }, 2000);
    };
    const cancel = () => {
      if (done) return;
      window.clearTimeout(timer);
      btn.classList.remove('holding');
    };
    btn.addEventListener('pointerdown', start);
    btn.addEventListener('pointerup', cancel);
    btn.addEventListener('pointerleave', cancel);
    const m = modal(
      h('div', { class: 'modal-body panic-body' },
        h('div', { class: 'panic-ic' }, icon('alert', 22)),
        h('div', { class: 'pin-title' }, 'Erase everything?'),
        h('div', { class: 'panic-text' }, t('This deletes all downloaded models, every chat and job, the agent browser profile with its logins, your settings and all caches from this {pc}. LocalMaxxer then restarts like new. Files made by AI models in your folders stay. This cannot be undone.', { pc: PC })),
        btn,
      ),
      () => {
        window.clearTimeout(timer);
        resolve(done);
      },
    );
  });
}

export async function lockOrSetup(): Promise<void> {
  const st = await window.lmx.lockState() as { enabled?: boolean } | null;
  if (st?.enabled) {
    store.flushNow();
    window.setTimeout(() => void window.lmx.lockNow(), 450);
    return;
  }
  await setupPin(async (pin) => {
    const data = store.secureData();
    const ok = await window.lmx.lockEnable(pin, data, store.plainSnapshot());
    if (ok) store.useVault(data);
    return ok;
  });
}
