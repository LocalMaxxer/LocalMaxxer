import type { ApiStatus } from './apiServer';
import type { DlState } from './downloads';
import type { LocalModel } from './localModels';

export interface SettingInfo {
  key: string;
  type: 'boolean' | 'number' | 'string' | 'path' | 'choice';
  choices?: (string | number)[];
  min?: number;
  max?: number;
  /** Shown by `lmx`, but only the app can change it. */
  readOnly?: boolean;
  value: unknown;
  default: unknown;
  help: string;
}

export interface ModelRow {
  model: string;
  variant: string | null;
  label: string;
  note: string;
  kind: 'chat' | 'image' | 'voice' | 'part' | 'imported';
  status: DlState['status'] | 'missing-file';
  done: number;
  total: number;
  error: string | null;
  active: boolean;
  path: string | null;
}

export interface ApiState extends ApiStatus {
  port: number;
  owner: 'app' | 'lmx' | null;
  model: string | null;
  /** The version of `model` it loads. Null when the engine chooses. */
  variant: string | null;
  /** Null when the engine uses its default. */
  context: number | null;
}

export interface StatusInfo {
  version: string;
  app: boolean;
  modelsDir: string;
  userData: string;
  model: string | null;
  variant: string | null;
  api: ApiState;
  /** Downloads that run, are paused or failed. */
  downloads: DlState[];
}

export interface LaunchOptions {
  port?: number;
  model?: string;
  /** Needs `model`. Without it, the version chosen in the settings is used if it is downloaded. */
  variant?: string;
  context?: number;
  idleMins?: number;
}

/** Everything `lmx` can ask for. The running app and the CLI on its own answer the same requests. */
export interface Ops {
  status: { args: Record<string, never>; result: StatusInfo };
  'settings.list': { args: Record<string, never>; result: SettingInfo[] };
  'settings.set': { args: { key: string; value: unknown }; result: SettingInfo };
  'settings.reset': { args: { key: string }; result: SettingInfo };
  'models.list': { args: Record<string, never>; result: ModelRow[] };
  'models.use': { args: { model: string; variant?: string }; result: ModelRow };
  /** `note` says that the API is off now, because it served the removed model. */
  'models.remove': { args: { model: string; variant?: string }; result: { note: string } | null };
  'models.rename': { args: { model: string; name: string }; result: null };
  'models.import': { args: { path: string; name?: string }; result: LocalModel };
  'download.start': { args: { model: string; variant: string }; result: DlState };
  /** Reads the state of a download without changing its files. */
  'download.state': { args: { model: string; variant: string }; result: DlState };
  'download.pause': { args: { model: string; variant: string }; result: null };
  'api.start': { args: LaunchOptions; result: ApiState };
  'api.stop': { args: Record<string, never>; result: ApiState };
}

export type OpName = keyof Ops;

export interface Progress {
  text: string;
  done?: number;
  total?: number;
}

export interface ControlLink {
  /** True when the running app answers, false when this process does the work itself. */
  app: boolean;
  run<K extends OpName>(op: K, args: Ops[K]['args'], onProgress?: (p: Progress) => void, signal?: AbortSignal): Promise<Ops[K]['result']>;
  /** Reads the state of a download without changing its files, so it is safe next to a running app. */
  watch(model: string, variant: string): Promise<DlState>;
  close(): Promise<void>;
}
