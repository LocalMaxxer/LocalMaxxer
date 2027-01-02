import { BrowserWindow, globalShortcut, ipcMain, screen } from 'electron';
import * as path from 'node:path';

export interface Alert {
  id: string;
  name: string;
  label: string;
  look: { color: number };
  text: string;
  theme: string;
  trial?: boolean;
  ask?: boolean;
  attention?: string;
}

export class BotAlerts {
  private line: Alert[] = [];
  private win: BrowserWindow | null = null;

  constructor(private origin: string, private open: (id: string, attention?: string) => void) {
    const mine = (e: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent) => !!this.win && e.sender === this.win.webContents;
    ipcMain.handle('alert:data', (e) => (mine(e) ? { ...this.line[0], more: this.line.length - 1 } : null));
    ipcMain.on('alert:close', (e) => mine(e) && this.next());
    ipcMain.on('alert:open', (e) => {
      if (!mine(e)) return;
      const a = this.line[0];
      this.next();
      if (a) this.open(a.id, a.attention);
    });
  }

  show(a: Alert): void {
    this.line.push(a);
    if (this.win) {
      this.win.webContents.send('alert:data', { ...this.line[0], more: this.line.length - 1 });
      return;
    }
    const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).bounds;
    const win = new BrowserWindow({
      ...area, frame: false, transparent: true, backgroundColor: '#00000000', resizable: false, movable: false, minimizable: false, maximizable: false, fullscreenable: false, skipTaskbar: true, hasShadow: false, thickFrame: false, alwaysOnTop: true, show: false, title: 'MaxxBot',
      ...(process.platform === 'darwin' ? { type: 'panel', enableLargerThanScreen: true } : {}),
      webPreferences: { preload: path.join(__dirname, 'alertPreload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false, devTools: false, spellcheck: false, backgroundThrottling: false },
    });
    this.win = win;
    win.setAlwaysOnTop(true, 'screen-saver');
    if (process.platform === 'darwin') win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    win.on('page-title-updated', (e) => e.preventDefault());
    win.once('ready-to-show', () => {
      win.setBounds(area);
      win.show();
      win.focus();
    });
    globalShortcut.register('Escape', () => this.next());
    win.on('closed', () => {
      globalShortcut.unregister('Escape');
      this.win = null;
    });
    void win.loadURL(`${this.origin}/alert.html`);
  }

  private next(): void {
    this.line.shift();
    if (!this.win) return;
    if (this.line.length) this.win.webContents.send('alert:data', { ...this.line[0], more: this.line.length - 1 });
    else this.win.destroy();
  }

  clear(): void {
    this.line = [];
    this.win?.destroy();
  }
}
