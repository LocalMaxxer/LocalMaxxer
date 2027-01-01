import type { Step } from './agent.js';

export type StageStatus = 'pending' | 'active' | 'done' | 'blocked';
export type ProjectPhase = 'planning' | 'running' | 'paused' | 'waiting_user' | 'done' | 'blocked';

export interface ProjectStage {
  id: string;
  title: string;
  objective: string;
  verification: string;
  status: StageStatus;
  summary?: string;
  artifacts: string[];
  verifiedBy?: string;
  attempts: number;
  rollovers: number;
}

export interface ProjectState {
  version: 1;
  chatId: string;
  goal: string;
  planFile?: string;
  phase: ProjectPhase;
  stages: ProjectStage[];
  activeIndex: number;
  facts: string[];
  decisions: string[];
  deadEnds: string[];
  artifacts: string[];
  totalRollovers: number;
  stageNoProgressTurns: number;
  progressPath?: string;
  lastNote?: string;
  updatedAt: number;
}

export interface WorkspaceBriefInput {
  folder: string;
  entries: { name: string; kind: 'file' | 'dir'; bytes?: number }[];
  notes: { file: string; text: string; truncated?: boolean }[];
  existingProgress?: string;
}

export interface ParsedStageDraft {
  title: string;
  objective: string;
  verification?: string;
  done?: boolean;
}

export interface StageHandoff {
  status: 'done' | 'continue' | 'blocked';
  summary: string;
  artifacts: string[];
  facts: string[];
  decisions: string[];
  deadEnds: string[];
  verified: string;
  addStages: ParsedStageDraft[];
}

export interface StepHarvest {
  toolCount: number;
  meaningfulTools: number;
  editedFiles: string[];
  readFiles: string[];
  shellFacts: string[];
  hasErrors: boolean;
}

export interface AutonomousDecision {
  action: 'advance_stage' | 'continue_stage' | 'compact_and_continue' | 'complete_project' | 'wait_user' | 'blocked' | 'pause_stagnated';
  rollover: boolean;
  prompt?: string;
  reason?: string;
}

const MAX_STAGES = 100;
const MAX_FACTS = 80;
const MAX_ARTIFACTS = 80;
const MAX_DECISIONS = 40;
const MAX_DEAD_ENDS = 40;
export const MAX_STAGE_NO_PROGRESS = 3;
export const STAGE_ROLLOVER_CTX_FRAC = 0.42;
export const MID_STAGE_COMPACT_CTX_FRAC = 0.72;

function dedupeAppend(existing: string[], incoming: string[], limit: number): string[] {
  const seen = new Set(existing.map((x) => x.trim().toLowerCase()).filter(Boolean));
  const out = [...existing];
  for (const raw of incoming) {
    const clean = raw.replace(/\s+/g, ' ').trim();
    if (!clean || clean.length < 2) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean.slice(0, 320));
  }
  return out.length > limit ? out.slice(-limit) : out;
}

function cleanLine(text: string, max = 260): string {
  return text.replace(/\s+/g, ' ').trim().slice(0, max);
}

export function extractExplicitPlanFile(goal: string): string | undefined {
  const match = /\b(?:follow|use|from|work\s+(?:from|through)|read|execute|complete|continue|remaining\s+(?:items|tasks|stages|work)(?:\s+\w+){0,3}\s+(?:in|from))\s+(?:`([^`\r\n]+\.md)`|"([^"\r\n]+\.md)"|([\w./\\-]+\.md))(?=$|[\s.,;:)])/i.exec(goal);
  const picked = match?.[1] ?? match?.[2] ?? match?.[3];
  return picked?.replace(/\\/g, '/').replace(/^\.\//, '');
}

export function createInitialProjectState(chatId: string, goal: string, planFile?: string): ProjectState {
  return {
    version: 1,
    chatId,
    goal: goal.trim(),
    planFile,
    phase: 'planning',
    stages: [],
    activeIndex: 0,
    facts: [],
    decisions: [],
    deadEnds: [],
    artifacts: [],
    totalRollovers: 0,
    stageNoProgressTurns: 0,
    updatedAt: Date.now(),
  };
}

export function hydrateProjectState(raw: unknown): ProjectState | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Partial<ProjectState>;
  if (typeof obj.goal !== 'string' || !Array.isArray(obj.stages)) return null;
  const stages: ProjectStage[] = obj.stages
    .filter((s): s is ProjectStage => !!s && typeof s.title === 'string' && s.title.trim().length > 0)
    .slice(0, MAX_STAGES)
    .map((s, idx) => ({
      id: typeof s.id === 'string' && s.id ? s.id : `S${idx + 1}`,
      title: s.title.trim(),
      objective: typeof s.objective === 'string' && s.objective.trim() ? s.objective.trim() : s.title.trim(),
      verification: typeof s.verification === 'string' ? s.verification.trim() : '',
      status: s.status === 'done' || s.status === 'active' || s.status === 'blocked' ? s.status : 'pending',
      summary: typeof s.summary === 'string' ? s.summary : undefined,
      artifacts: Array.isArray(s.artifacts) ? s.artifacts.filter((x): x is string => typeof x === 'string') : [],
      verifiedBy: typeof s.verifiedBy === 'string' ? s.verifiedBy : undefined,
      attempts: Number(s.attempts) || 0,
      rollovers: Number(s.rollovers) || 0,
    }));
  const nextActive = stages.findIndex((s) => s.status === 'active');
  const firstPending = stages.findIndex((s) => s.status === 'pending');
  const activeIndex = typeof obj.activeIndex === 'number' && obj.activeIndex >= 0 && obj.activeIndex < stages.length
    ? obj.activeIndex
    : nextActive >= 0 ? nextActive : firstPending >= 0 ? firstPending : Math.max(0, stages.length - 1);
  return {
    version: 1,
    chatId: typeof obj.chatId === 'string' ? obj.chatId : '',
    goal: obj.goal,
    planFile: typeof obj.planFile === 'string' ? obj.planFile : undefined,
    phase: obj.phase === 'planning' || obj.phase === 'running' || obj.phase === 'paused' || obj.phase === 'waiting_user' || obj.phase === 'done' || obj.phase === 'blocked' ? obj.phase : (stages.length ? 'paused' : 'planning'),
    stages,
    activeIndex,
    facts: Array.isArray(obj.facts) ? obj.facts.filter((x): x is string => typeof x === 'string').slice(-MAX_FACTS) : [],
    decisions: Array.isArray(obj.decisions) ? obj.decisions.filter((x): x is string => typeof x === 'string').slice(-MAX_DECISIONS) : [],
    deadEnds: Array.isArray(obj.deadEnds) ? obj.deadEnds.filter((x): x is string => typeof x === 'string').slice(-MAX_DEAD_ENDS) : [],
    artifacts: Array.isArray(obj.artifacts) ? obj.artifacts.filter((x): x is string => typeof x === 'string').slice(-MAX_ARTIFACTS) : [],
    totalRollovers: Number(obj.totalRollovers) || 0,
    stageNoProgressTurns: Number(obj.stageNoProgressTurns) || 0,
    progressPath: typeof obj.progressPath === 'string' ? obj.progressPath : undefined,
    lastNote: typeof obj.lastNote === 'string' ? obj.lastNote : undefined,
    updatedAt: Number(obj.updatedAt) || Date.now(),
  };
}

export function extractStagesFromMarkdown(markdown: string): ParsedStageDraft[] {
  const lines = markdown.split(/\r?\n/);
  const headingRe = /^(#{1,6})\s+(.+?)\s*#*\s*$/;

  // 1) Look for explicit Stage / Phase / Milestone headings (e.g. "## Stage 1: ROM Header & Boot")
  const stageHeadings: ParsedStageDraft[] = [];
  for (let i = 0; i < lines.length; i++) {
    const h = headingRe.exec(lines[i].trim());
    if (!h) continue;
    const rawTitle = h[2].trim();
    if (!/^(?:stage|phase|milestone|step)\s+\d+\b/i.test(rawTitle)) continue;
    const depth = h[1].length;
    const done = /(?:\[x\]|\(done\)|✅|✓|\bcompleted?\b)/i.test(rawTitle);
    const title = rawTitle
      .replace(/^\[[ xX]\]\s*/, '')
      .replace(/\s*(?:\(done\)|✅|✓)\s*$/i, '')
      .trim();
    const bodyLines: string[] = [];
    let verification = '';
    for (let j = i + 1; j < lines.length; j++) {
      const next = headingRe.exec(lines[j].trim());
      if (next && next[1].length <= depth) break;
      const trimmed = lines[j].trim();
      if (!trimmed) continue;
      const verMatch = /^(?:[-*+]\s*)?(?:\*\*)?(?:verify|verification|done when|check|acceptance)(?:\*\*)?:\s*(.+)$/i.exec(trimmed);
      if (verMatch) verification = verMatch[1].trim();
      else if (bodyLines.length < 12) bodyLines.push(trimmed.replace(/^[-*+]\s+/, ''));
    }
    stageHeadings.push({
      title: cleanLine(title, 140),
      objective: cleanLine(bodyLines.join(' ') || title, 1200),
      verification: cleanLine(verification, 320),
      done,
    });
  }
  if (stageHeadings.length >= 2) return stageHeadings.slice(0, MAX_STAGES);

  // 2) Look for a task/plan/open/roadmap section with checklist or numbered items
  const sectionIdx = lines.findIndex((line) => {
    const h = headingRe.exec(line.trim());
    return h && /^(?:open|remaining|unfinished|pending|plan|stages|phases|roadmap|milestones|tasks|checklist|next\s+steps?)(?:\s+(?:items|tasks|work|stages|plan))?$/i.test(h[2].trim());
  });
  const scanLines = (() => {
    if (sectionIdx < 0) return lines;
    const depth = headingRe.exec(lines[sectionIdx].trim())![1].length;
    const out: string[] = [];
    for (let i = sectionIdx + 1; i < lines.length; i++) {
      const next = headingRe.exec(lines[i].trim());
      if (next && next[1].length <= depth) break;
      out.push(lines[i]);
    }
    return out;
  })();

  const items: ParsedStageDraft[] = [];
  let current: { text: string; done: boolean; indent: number } | null = null;
  const flush = () => {
    if (!current) return;
    const clean = cleanLine(current.text.replace(/\*\*|`/g, ''), 360);
    if (clean.length >= 4) {
      const title = clean.length > 96 ? `${clean.slice(0, 93).trimEnd()}…` : clean;
      items.push({ title, objective: clean, done: current.done });
    }
    current = null;
  };

  for (const line of scanLines) {
    const m = /^(\s*)(?:(?:\d+[.)])|[-*+])\s+(?:\[([ xX])\]\s+)?(.+)$/.exec(line);
    if (m) {
      const indent = m[1].length;
      if (!current || indent <= current.indent) {
        flush();
        current = { text: m[3].trim(), done: m[2]?.toLowerCase() === 'x', indent };
      } else {
        current.text += ` ${m[3].trim()}`;
      }
    } else if (current && line.trim() && /^\s/.test(line)) {
      current.text += ` ${line.trim()}`;
    } else if (!line.trim()) {
      flush();
    }
  }
  flush();

  return items.slice(0, MAX_STAGES);
}

function parseJsonObject(raw: string): Record<string, unknown> | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const start = trimmed.indexOf('{');
  const end = trimmed.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    const parsed = JSON.parse(trimmed.slice(start, end + 1));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function draftsFromJson(obj: Record<string, unknown> | null): ParsedStageDraft[] {
  if (!obj) return [];
  const rawList = Array.isArray(obj.stages) ? obj.stages : Array.isArray(obj.items) ? obj.items : Array.isArray(obj.plan) ? obj.plan : null;
  if (!rawList) return [];
  const out: ParsedStageDraft[] = [];
  for (const row of rawList) {
    if (typeof row === 'string' && row.trim().length >= 3) {
      const clean = cleanLine(row, 320);
      out.push({ title: clean.slice(0, 110), objective: clean });
      continue;
    }
    if (!row || typeof row !== 'object') continue;
    const item = row as Record<string, unknown>;
    const title = typeof item.title === 'string' ? item.title.trim()
      : typeof item.name === 'string' ? item.name.trim()
        : typeof item.requirement === 'string' ? item.requirement.trim() : '';
    const objective = typeof item.objective === 'string' && item.objective.trim() ? item.objective.trim()
      : typeof item.description === 'string' && item.description.trim() ? item.description.trim()
        : title;
    if (!title && !objective) continue;
    const verification = typeof item.verification === 'string' ? item.verification.trim()
      : typeof item.verify === 'string' ? item.verify.trim() : '';
    const done = item.done === true || item.status === 'done';
    out.push({
      title: cleanLine(title || objective, 120),
      objective: cleanLine(objective || title, 360),
      verification: cleanLine(verification, 240),
      done,
    });
  }
  return out.slice(0, MAX_STAGES);
}

export function parseProjectPlan(text: string): { stages: ParsedStageDraft[]; facts: string[] } {
  const tagMatch = /<project_plan>([\s\S]*?)<\/project_plan>/i.exec(text);
  const block = tagMatch?.[1] ?? '';
  if (block) {
    const obj = parseJsonObject(block);
    const stages = draftsFromJson(obj);
    const facts = Array.isArray(obj?.facts) ? obj.facts.filter((x): x is string => typeof x === 'string').map((x) => cleanLine(x, 260)) : [];
    if (stages.length) return { stages, facts };
    const mdStages = extractStagesFromMarkdown(block);
    if (mdStages.length) return { stages: mdStages, facts };
  }

  for (const fence of text.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)) {
    const obj = parseJsonObject(fence[1]);
    const stages = draftsFromJson(obj);
    if (stages.length) {
      const facts = Array.isArray(obj?.facts) ? obj.facts.filter((x): x is string => typeof x === 'string').map((x) => cleanLine(x, 260)) : [];
      return { stages, facts };
    }
  }

  return { stages: extractStagesFromMarkdown(text), facts: [] };
}

export function summarizePlanGoal(prompt: string): string {
  const trimmed = prompt.trim();
  const stageIdx = trimmed.search(/^#{1,6}\s+(?:stage|phase|milestone|step)\s+\d+\b/im);
  const head = stageIdx > 0 ? trimmed.slice(0, stageIdx).trim() : trimmed;
  if (head.length <= 1200) return head || trimmed.slice(0, 600);
  return `${head.slice(0, 1180).trimEnd()}…`;
}

export function setProjectStages(state: ProjectState, drafts: ParsedStageDraft[], initialFacts: string[] = []): ProjectState {
  const stages: ProjectStage[] = drafts.slice(0, MAX_STAGES).map((d, idx) => ({
    id: `S${idx + 1}`,
    title: cleanLine(d.title, 120),
    objective: cleanLine(d.objective || d.title, 1200),
    verification: cleanLine(d.verification ?? '', 320),
    status: d.done ? 'done' : 'pending',
    artifacts: [],
    attempts: 0,
    rollovers: 0,
  }));
  const firstOpen = stages.findIndex((s) => s.status !== 'done');
  if (firstOpen >= 0) stages[firstOpen].status = 'active';
  return {
    ...state,
    phase: firstOpen >= 0 ? 'running' : stages.length ? 'done' : 'planning',
    stages,
    activeIndex: firstOpen >= 0 ? firstOpen : Math.max(0, stages.length - 1),
    facts: dedupeAppend(state.facts, initialFacts, MAX_FACTS),
    stageNoProgressTurns: 0,
    updatedAt: Date.now(),
  };
}

function splitListField(value: string): string[] {
  return value
    .split(/[\n,]/)
    .map((x) => x.replace(/^[-*•]\s*/, '').trim())
    .filter((x) => x.length >= 2 && !/^(?:none|n\/a|-)$/i.test(x));
}

export function parseStageHandoff(text: string): StageHandoff | null {
  const matches = [...text.matchAll(/<stage_handoff>([\s\S]*?)<\/stage_handoff>/gi)];
  const raw = matches[matches.length - 1]?.[1]?.trim();
  if (!raw) return null;

  const jsonObj = parseJsonObject(raw);
  if (jsonObj) {
    const rawStatus = String(jsonObj.status ?? 'continue').trim().toLowerCase();
    const status: StageHandoff['status'] = rawStatus === 'done' || rawStatus === 'complete' || rawStatus === 'completed'
      ? 'done'
      : rawStatus === 'blocked' ? 'blocked' : 'continue';
    const strArr = (v: unknown): string[] => Array.isArray(v)
      ? v.filter((x): x is string => typeof x === 'string').map((x) => x.trim()).filter(Boolean)
      : typeof v === 'string' ? splitListField(v) : [];
    const addStages = draftsFromJson({ stages: jsonObj.add_stages ?? jsonObj.addStages ?? [] });
    return {
      status,
      summary: cleanLine(String(jsonObj.summary ?? ''), 500),
      artifacts: strArr(jsonObj.artifacts),
      facts: strArr(jsonObj.facts),
      decisions: strArr(jsonObj.decisions),
      deadEnds: strArr(jsonObj.dead_ends ?? jsonObj.deadEnds),
      verified: cleanLine(String(jsonObj.verified ?? jsonObj.verification ?? ''), 320),
      addStages,
    };
  }

  let status: StageHandoff['status'] = 'continue';
  let summary = '';
  let verified = '';
  const artifacts: string[] = [];
  const facts: string[] = [];
  const decisions: string[] = [];
  const deadEnds: string[] = [];
  const addStages: ParsedStageDraft[] = [];

  type Section = 'none' | 'summary' | 'artifacts' | 'facts' | 'decisions' | 'dead_ends' | 'verified' | 'add_stages';
  let section: Section = 'none';

  // Normalize inline keys (e.g. "status: done summary: ... artifacts: ... facts:") onto separate lines
  const normalizedRaw = raw.replace(
    /(^|[\s.;])((?:\*\*)?(?:status|summary|artifacts?|facts?|findings?|decisions?|dead[_ ]?ends?|verified|verification|add[_ ]?stages?|new[_ ]?stages?)(?:\*\*)?\s*:)/gi,
    (_m, sep: string, key: string) => `${sep ? `${sep.trim()}\n` : ''}${key}`,
  );

  for (const rawLine of normalizedRaw.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const keyMatch = /^(?:\*\*)?(status|summary|artifacts?|facts?|findings?|decisions?|dead[_ ]?ends?|verified|verification|add[_ ]?stages?|new[_ ]?stages?)(?:\*\*)?\s*:\s*(.*)$/i.exec(line);
    if (keyMatch) {
      const k = keyMatch[1].toLowerCase().replace(/[\s-]+/g, '_');
      const v = keyMatch[2].trim();
      if (k === 'status') {
        section = 'none';
        if (/^(?:done|complete|completed)\b/i.test(v)) status = 'done';
        else if (/^blocked\b/i.test(v)) status = 'blocked';
        else status = 'continue';
      } else if (k === 'summary') {
        section = 'summary';
        if (v) summary = v;
      } else if (k.startsWith('artifact')) {
        section = 'artifacts';
        if (v) artifacts.push(...splitListField(v));
      } else if (k.startsWith('fact') || k.startsWith('finding')) {
        section = 'facts';
        if (v && !/^(?:none|n\/a)$/i.test(v)) facts.push(v);
      } else if (k.startsWith('decision')) {
        section = 'decisions';
        if (v && !/^(?:none|n\/a)$/i.test(v)) decisions.push(v);
      } else if (k.startsWith('dead')) {
        section = 'dead_ends';
        if (v && !/^(?:none|n\/a)$/i.test(v)) deadEnds.push(v);
      } else if (k.startsWith('verif')) {
        section = 'verified';
        if (v) verified = v;
      } else if (k.startsWith('add_') || k.startsWith('new_')) {
        section = 'add_stages';
        if (v && !/^(?:none|n\/a|\[\])$/i.test(v)) {
          const clean = v.replace(/^[-*•\d.)]+\s*/, '').trim();
          if (clean.length >= 4) addStages.push({ title: clean.slice(0, 110), objective: clean });
        }
      }
      continue;
    }

    const item = line.replace(/^[-*•]\s*/, '').trim();
    if (!item || /^(?:none|n\/a)$/i.test(item)) continue;
    if (section === 'summary') summary = summary ? `${summary} ${item}` : item;
    else if (section === 'verified') verified = verified ? `${verified} ${item}` : item;
    else if (section === 'artifacts') artifacts.push(...splitListField(item));
    else if (section === 'facts') facts.push(item);
    else if (section === 'decisions') decisions.push(item);
    else if (section === 'dead_ends') deadEnds.push(item);
    else if (section === 'add_stages') {
      const clean = item.replace(/^\d+[.)]\s*/, '').trim();
      if (clean.length >= 4) {
        const [t, ...rest] = clean.split(/\s+—\s+|\s+-\s+|:\s+/);
        addStages.push({ title: cleanLine(t, 110), objective: cleanLine(rest.length ? `${t}: ${rest.join(' - ')}` : clean, 320) });
      }
    }
  }

  return {
    status,
    summary: cleanLine(summary, 500),
    artifacts: dedupeAppend([], artifacts, 40),
    facts: dedupeAppend([], facts, 40),
    decisions: dedupeAppend([], decisions, 20),
    deadEnds: dedupeAppend([], deadEnds, 20),
    verified: cleanLine(verified, 320),
    addStages: addStages.slice(0, 20),
  };
}

export function harvestStepProgress(steps: Step[] | undefined): StepHarvest {
  const edited = new Set<string>();
  const read = new Set<string>();
  const shellFacts: string[] = [];
  let toolCount = 0;
  let meaningfulTools = 0;
  let hasErrors = false;

  for (const s of steps ?? []) {
    if (s.t !== 'tool' || !s.name || s.status === 'prep') continue;
    toolCount++;
    if (s.status === 'error') hasErrors = true;
    if (s.status === 'done') {
      if (s.kind !== 'skill' && s.kind !== 'ask') meaningfulTools++;
      const p = (s.path ?? s.args?.path ?? '').trim();
      if (s.kind === 'edit' && p) edited.add(p);
      else if (s.kind === 'read' && p) read.add(p);
      else if (s.kind === 'exec') {
        const cmd = cleanLine(s.args?.command ?? s.title ?? '', 120);
        const out = cleanLine(s.detail ?? s.model ?? '', 180);
        if (cmd) shellFacts.push(out ? `Ran \`${cmd}\` -> ${out}` : `Ran \`${cmd}\``);
      }
    }
  }

  return {
    toolCount,
    meaningfulTools,
    editedFiles: [...edited],
    readFiles: [...read],
    shellFacts: shellFacts.slice(-10),
    hasErrors,
  };
}

export function activeStage(state: ProjectState): ProjectStage | null {
  if (!state.stages.length) return null;
  if (state.activeIndex >= 0 && state.activeIndex < state.stages.length) {
    return state.stages[state.activeIndex];
  }
  return state.stages.find((s) => s.status === 'active' || s.status === 'pending') ?? null;
}

export function applyStepHarvestToProject(state: ProjectState, harvest: StepHarvest, note?: string): ProjectState {
  const cur = activeStage(state);
  const stages = state.stages.map((s, idx) => {
    if (!cur || idx !== state.activeIndex) return s;
    return {
      ...s,
      artifacts: dedupeAppend(s.artifacts, harvest.editedFiles, 30),
    };
  });
  return {
    ...state,
    stages,
    artifacts: dedupeAppend(state.artifacts, harvest.editedFiles, MAX_ARTIFACTS),
    facts: dedupeAppend(state.facts, harvest.shellFacts.slice(-4), MAX_FACTS),
    lastNote: note ?? state.lastNote,
    updatedAt: Date.now(),
  };
}

export function applyHandoffToProject(state: ProjectState, handoff: StageHandoff, harvest: StepHarvest): ProjectState {
  const cur = activeStage(state);
  let stages = state.stages.map((s, idx) => {
    if (!cur || idx !== state.activeIndex) return s;
    const nextArtifacts = dedupeAppend(s.artifacts, [...harvest.editedFiles, ...handoff.artifacts], 30);
    return {
      ...s,
      status: handoff.status === 'done' ? 'done' as const : handoff.status === 'blocked' ? 'blocked' as const : 'active' as const,
      summary: handoff.summary || s.summary,
      verifiedBy: handoff.verified || s.verifiedBy,
      artifacts: nextArtifacts,
    };
  });

  if (handoff.addStages.length && stages.length < MAX_STAGES) {
    const existingTitles = new Set(stages.map((s) => s.title.toLowerCase()));
    const extras: ProjectStage[] = [];
    for (const draft of handoff.addStages) {
      if (stages.length + extras.length >= MAX_STAGES) break;
      const title = cleanLine(draft.title, 120);
      if (!title || existingTitles.has(title.toLowerCase())) continue;
      existingTitles.add(title.toLowerCase());
      extras.push({
        id: `S${stages.length + extras.length + 1}`,
        title,
        objective: cleanLine(draft.objective || title, 360),
        verification: cleanLine(draft.verification ?? '', 240),
        status: 'pending',
        artifacts: [],
        attempts: 0,
        rollovers: 0,
      });
    }
    if (extras.length) stages = [...stages, ...extras];
  }

  let activeIndex = state.activeIndex;
  let phase: ProjectPhase = state.phase;
  if (handoff.status === 'done') {
    const nextOpen = stages.findIndex((s, i) => i > state.activeIndex && s.status !== 'done');
    const anyOpen = nextOpen >= 0 ? nextOpen : stages.findIndex((s) => s.status !== 'done');
    if (anyOpen >= 0) {
      activeIndex = anyOpen;
      stages = stages.map((s, i) => (i === anyOpen ? { ...s, status: 'active' } : s));
      phase = 'running';
    } else {
      phase = 'done';
    }
  } else if (handoff.status === 'blocked') {
    phase = 'blocked';
  }

  return {
    ...state,
    phase,
    stages,
    activeIndex,
    facts: dedupeAppend(state.facts, [...handoff.facts, ...harvest.shellFacts.slice(-3)], MAX_FACTS),
    decisions: dedupeAppend(state.decisions, handoff.decisions, MAX_DECISIONS),
    deadEnds: dedupeAppend(state.deadEnds, handoff.deadEnds, MAX_DEAD_ENDS),
    artifacts: dedupeAppend(state.artifacts, [...harvest.editedFiles, ...handoff.artifacts], MAX_ARTIFACTS),
    stageNoProgressTurns: handoff.status === 'done' ? 0 : state.stageNoProgressTurns,
    lastNote: handoff.summary || state.lastNote,
    updatedAt: Date.now(),
  };
}

export function looksLikePrematureStop(text: string): boolean {
  const cleaned = text.replace(/```[\s\S]*?```/g, ' ').trim();
  if (!cleaned) return true;
  const tail = cleaned.slice(-900).trim();
  if (/(?:^|\n)\s*(?:\*\*|#{1,4}\s*)?(?:(?:proposed|recommended|suggested|planned|upcoming|immediate)\s+)?(?:next\s+steps?|remaining\s+(?:work|tasks?|stages?|items?)|up\s+next|what'?s\s+next|todo)\s*:?\s*(?:\*\*)?/i.test(tail)) {
    return true;
  }
  const paragraphs = tail.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
  const last = paragraphs[paragraphs.length - 1] || tail;
  if (/\b(?:would\s+you\s+like\s+me\s+to|do\s+you\s+want\s+me\s+to|should\s+i|shall\s+i|ready\s+for\s+me\s+to)\s+(?:now\s+)?(?:proceed|continue|move\s+on|start|begin|implement|work\s+on|tackle|go\s+ahead)\b/i.test(last)) {
    return true;
  }
  if (/\b(?:i(?:'ll|\s+will|\s+am\s+going\s+to|'m\s+going\s+to)|next,?\s+i(?:'ll|\s+will))\s+(?:now\s+)?(?:start|begin|proceed|continue|move\s+on|disassemble|analyze|inspect|implement|update|edit|write|create|build|test|verify)\b/i.test(last)) {
    return true;
  }
  return false;
}

export function explicitQuestionIn(text: string): string | null {
  const match = /^\W*QUESTION:\s*(.+)$/im.exec(text);
  return match?.[1]?.trim() || null;
}

export function decideAutonomousNext(
  state: ProjectState,
  turn: {
    text: string;
    handoff: StageHandoff | null;
    harvest: StepHarvest;
    ctxFrac: number;
  },
): AutonomousDecision {
  const question = explicitQuestionIn(turn.text);
  if (question) {
    return { action: 'wait_user', rollover: false, reason: question };
  }

  const cur = activeStage(state);
  if (!cur) {
    return { action: 'complete_project', rollover: false };
  }

  if (turn.handoff?.status === 'blocked') {
    return {
      action: 'blocked',
      rollover: false,
      reason: turn.handoff.summary || `Stage ${cur.id} (${cur.title}) reported a blocker.`,
    };
  }

  if (turn.handoff?.status === 'done') {
    // Guard against claiming a stage done with zero tools ever run on this stage
    if (turn.harvest.meaningfulTools === 0 && cur.attempts === 0 && cur.artifacts.length === 0 && !turn.handoff.verified) {
      return {
        action: 'continue_stage',
        rollover: false,
        prompt: `You marked stage ${cur.id} (${cur.title}) done without running any tools or recording verification evidence in this stage. Use your tools right now to perform and verify stage ${cur.id}, then emit <stage_handoff> with concrete artifacts, facts, and what verified it.`,
      };
    }
    const nextIdx = state.stages.findIndex((s, i) => i > state.activeIndex && s.status !== 'done');
    const anyLeft = nextIdx >= 0 || state.stages.some((s, i) => i !== state.activeIndex && s.status !== 'done');
    if (!anyLeft) {
      return { action: 'complete_project', rollover: false };
    }
    const shouldRollover = turn.ctxFrac >= STAGE_ROLLOVER_CTX_FRAC || cur.rollovers > 0;
    return { action: 'advance_stage', rollover: shouldRollover };
  }

  const madeProgress = turn.harvest.meaningfulTools > 0 || turn.harvest.editedFiles.length > 0 || (turn.handoff?.facts.length ?? 0) > 0 || (turn.handoff?.artifacts.length ?? 0) > 0;
  const nextNoProgress = madeProgress ? 0 : state.stageNoProgressTurns + 1;
  if (nextNoProgress >= MAX_STAGE_NO_PROGRESS) {
    return {
      action: 'pause_stagnated',
      rollover: false,
      reason: `Paused on stage ${cur.id} (${cur.title}) after ${nextNoProgress} turns without new tool progress. Send a note or click Resume to continue.`,
    };
  }

  const needsCompact = turn.ctxFrac >= MID_STAGE_COMPACT_CTX_FRAC;
  const prompt = turn.handoff?.status === 'continue'
    ? `Continue stage ${cur.id}: ${cur.title}. Pick up directly from your checkpoint, use tools to finish and verify this stage, and emit <stage_handoff> with status: done once verified.`
    : `Continue stage ${cur.id}: ${cur.title}. Do not stop or ask for permission between steps — invoke your tools right now to finish and verify this stage's objective (${cur.objective}). When stage ${cur.id} is complete and verified, end your message with a <stage_handoff> block (status: done). Only write QUESTION: if you truly cannot proceed without user input.`;

  return {
    action: needsCompact ? 'compact_and_continue' : 'continue_stage',
    rollover: needsCompact,
    prompt,
  };
}

export function renderProgressMarkdown(state: ProjectState): string {
  const doneCount = state.stages.filter((s) => s.status === 'done').length;
  const lines: string[] = [
    '# LocalMaxxer Autonomous Project Progress',
    '',
    `- **Phase:** ${state.phase}`,
    `- **Progress:** ${doneCount} / ${state.stages.length} stages completed`,
    `- **Context rollovers:** ${state.totalRollovers}`,
    ...(state.planFile ? [`- **Plan file:** \`${state.planFile}\``] : []),
    '',
    '## Goal',
    state.goal,
    '',
    '## Stages',
  ];

  if (!state.stages.length) {
    lines.push('_Planning stages…_');
  } else {
    for (const s of state.stages) {
      const box = s.status === 'done' ? '[x]' : s.status === 'active' ? '[>]' : s.status === 'blocked' ? '[!]' : '[ ]';
      lines.push(`- ${box} **${s.id}: ${s.title}**`);
      if (s.objective && s.objective !== s.title) lines.push(`  - Objective: ${s.objective}`);
      if (s.verification) lines.push(`  - Verify: ${s.verification}`);
      if (s.summary) lines.push(`  - Result: ${s.summary}`);
      if (s.verifiedBy) lines.push(`  - Verified by: ${s.verifiedBy}`);
      if (s.artifacts.length) lines.push(`  - Artifacts: ${s.artifacts.map((a) => `\`${a}\``).join(', ')}`);
    }
  }

  if (state.artifacts.length) {
    lines.push('', '## Key Workspace Artifacts');
    for (const a of state.artifacts) lines.push(`- \`${a}\``);
  }
  if (state.facts.length) {
    lines.push('', '## Verified Facts & Technical Findings');
    for (const f of state.facts) lines.push(`- ${f}`);
  }
  if (state.decisions.length) {
    lines.push('', '## Decisions');
    for (const d of state.decisions) lines.push(`- ${d}`);
  }
  if (state.deadEnds.length) {
    lines.push('', '## Ruled-Out Approaches / Dead Ends');
    for (const d of state.deadEnds) lines.push(`- ${d}`);
  }

  lines.push('');
  return lines.join('\n');
}

export function buildPlanningSystemNote(state: ProjectState, brief: WorkspaceBriefInput | null): string {
  const fileSummary = brief?.entries.length
    ? brief.entries.slice(0, 40).map((e) => (e.kind === 'dir' ? `${e.name}/` : `${e.name}${e.bytes !== undefined ? ` (${e.bytes} bytes)` : ''}`)).join(', ')
    : '(empty folder)';
  const notesSummary = brief?.notes.length
    ? brief.notes.map((n) => `### ${n.file}${n.truncated ? ' (truncated)' : ''}\n${n.text.slice(0, 3000)}`).join('\n\n')
    : '';

  return [
    'AUTONOMOUS PROJECT MODE — STAGE 0: DISCOVERY & MULTI-STAGE PLANNING',
    'You are running inside LocalMaxxer’s main-chat autonomous project harness. The harness persists your stage plan and verified technical findings to `.localmaxxer/PROGRESS.md` on disk and automatically rolls over context between stages so you can complete huge multi-hour projects (including binary reverse engineering, compilers, engines, and multi-file apps) without losing progress.',
    `Project goal:\n${state.goal}`,
    `Workspace inventory: ${fileSummary}`,
    notesSummary ? `Existing workspace notes/plans:\n${notesSummary}` : '',
    brief?.existingProgress ? `Existing .localmaxxer/PROGRESS.md:\n${brief.existingProgress.slice(0, 2500)}` : '',
    [
      'Your task in this planning turn:',
      '1. Use tools first to inspect ONLY the current working folder (never recursively scan parent folders like C:\\Users\\...) — check files, headers, sizes, layout, available compilers/disassemblers/Python tools, and any existing plan files so your plan is grounded in real facts.',
      '2. Break the full project into as many concrete, ordered stages as the work genuinely requires (no arbitrary 6- or 8-step cap — use 4, 10, 15, or 25 stages if needed, where each stage produces verifiable workspace artifacts/files so progress carries cleanly to the next stage).',
      '3. For large technical projects (like reverse engineering a binary/ROM), design stages so each stage writes its structured findings (memory maps, symbol tables, scripts, disassembly notes, decompiled modules, verification scripts) to files in the workspace rather than leaving them only in chat.',
      '4. End this turn with a `<project_plan>` JSON block:',
      '<project_plan>',
      '{"stages":[{"title":"Short stage name","objective":"Exact deliverables and files to produce","verification":"Concrete check/command/comparison proving this stage is complete"}],"facts":["Concrete initial facts discovered during inspection"]}',
      '</project_plan>',
      'Do NOT ask the user for permission to begin — as soon as you output `<project_plan>`, the harness will save it to disk and automatically launch Stage 1.',
    ].join('\n'),
  ].filter(Boolean).join('\n\n');
}

export function buildStageSystemNote(state: ProjectState): string {
  const cur = activeStage(state);
  const done = state.stages.filter((s) => s.status === 'done');
  const upcoming = state.stages.filter((s, i) => i > state.activeIndex && s.status !== 'done');
  const completedLines = done.slice(-16).map((s) => `- ${s.id} (${s.title}): ${s.summary || 'done'}${s.artifacts.length ? ` [${s.artifacts.slice(0, 4).join(', ')}]` : ''}`);
  const upcomingLines = upcoming.slice(0, 8).map((s) => `- ${s.id}: ${s.title}`);

  return [
    `AUTONOMOUS PROJECT MODE — EXECUTING ${cur ? `${cur.id} OF ${state.stages.length}` : 'FINAL CHECK'}`,
    `Overall Project Goal:\n${state.goal}`,
    `Durable progress dossier on disk: \`.localmaxxer/PROGRESS.md\` (${done.length}/${state.stages.length} stages done, ${state.totalRollovers} context rollovers). Read it anytime if you need full details, and store bulky tables/maps/disassemblies/scripts in workspace files so they never get lost across context rollovers.`,
    completedLines.length ? `Completed stages (${done.length} total):\n${completedLines.join('\n')}` : '',
    cur ? [
      `ACTIVE STAGE — ${cur.id}: ${cur.title}`,
      `Objective: ${cur.objective}`,
      cur.verification ? `Verification required: ${cur.verification}` : 'Verification required: verify outputs with real tool checks/commands/inspections before closing this stage.',
      cur.artifacts.length ? `Artifacts touched in this stage so far: ${cur.artifacts.join(', ')}` : '',
    ].filter(Boolean).join('\n') : '',
    upcomingLines.length ? `Upcoming stages (${upcoming.length} remaining after this):\n${upcomingLines.join('\n')}${upcoming.length > 8 ? `\n- … and ${upcoming.length - 8} more stages` : ''}` : 'This is the final stage of the project.',
    state.facts.length ? `Verified Technical Facts Ledger (carry forward accurately — do NOT re-discover these):\n${state.facts.slice(-30).map((f) => `- ${f}`).join('\n')}` : '',
    state.artifacts.length ? `Key Workspace Files:\n${state.artifacts.slice(-24).map((a) => `- ${a}`).join('\n')}` : '',
    state.decisions.length ? `Locked Decisions:\n${state.decisions.slice(-12).map((d) => `- ${d}`).join('\n')}` : '',
    state.deadEnds.length ? `Already Ruled Out (do NOT repeat):\n${state.deadEnds.slice(-12).map((d) => `- ${d}`).join('\n')}` : '',
    [
      'Execution Rules:',
      '- Focus on completing and verifying the ACTIVE STAGE right now using your tools. Never stop to ask permission to proceed or output a "Next Steps" list and stop.',
      '- If you discover the project needs additional stages (e.g., extra overlays, subsystems, or assets), include them in `add_stages` inside `<stage_handoff>` so the roadmap expands dynamically.',
      '- Only stop and ask the user if you hit a genuine external blocker or ambiguity that cannot be resolved from the workspace; if so, write `QUESTION: <your question>`.',
      '- When the ACTIVE STAGE is complete and verified (or if you need a clean checkpoint before continuing), end your reply with:',
      '<stage_handoff>',
      'status: done | continue | blocked',
      'summary: concise summary of what was built/discovered in this stage',
      'artifacts: path/to/file1, path/to/file2',
      'facts:',
      '- concrete verified facts, hex addresses/offsets, symbol names, commands, or metrics to carry into the next stage',
      'decisions:',
      '- important technical choices made (optional)',
      'dead_ends:',
      '- approaches ruled out (optional)',
      'verified: exact command/check/inspection and observed result proving completion',
      'add_stages:',
      '- optional newly discovered stage title: objective',
      '</stage_handoff>',
    ].join('\n'),
  ].filter(Boolean).join('\n\n');
}

export function buildStageRolloverSummary(state: ProjectState, justFinished?: ProjectStage | null): string {
  const cur = activeStage(state);
  const doneCount = state.stages.filter((s) => s.status === 'done').length;
  const parts: string[] = [
    `Autonomous project checkpoint (${doneCount}/${state.stages.length} stages completed). Full dossier is saved on disk at \`.localmaxxer/PROGRESS.md\`.`,
    `Goal: ${state.goal}`,
  ];
  if (justFinished) {
    parts.push(`Just finished ${justFinished.id} (${justFinished.title}): ${justFinished.summary || 'Completed.'}${justFinished.verifiedBy ? ` Verified: ${justFinished.verifiedBy}` : ''}${justFinished.artifacts.length ? ` Artifacts: ${justFinished.artifacts.join(', ')}` : ''}`);
  }
  if (cur) {
    parts.push(`Next active stage: ${cur.id} — ${cur.title}\nObjective: ${cur.objective}${cur.verification ? `\nVerification: ${cur.verification}` : ''}`);
  }
  if (state.facts.length) {
    parts.push(`Verified technical facts carried forward:\n${state.facts.slice(-24).map((f) => `- ${f}`).join('\n')}`);
  }
  if (state.artifacts.length) {
    parts.push(`Workspace artifacts created/updated:\n${state.artifacts.slice(-20).map((a) => `- ${a}`).join('\n')}`);
  }
  if (state.deadEnds.length) {
    parts.push(`Ruled out (do not retry):\n${state.deadEnds.slice(-8).map((d) => `- ${d}`).join('\n')}`);
  }
  return parts.join('\n\n');
}

export interface FormattedDisplayText {
  visible: string;
  handoff: StageHandoff | null;
  handoffPending: boolean;
  planSaved: boolean;
  planPending: boolean;
}

export function formatAutonomousDisplayText(text: string): FormattedDisplayText {
  const handoff = parseStageHandoff(text);
  const planSaved = /<project_plan>[\s\S]*?<\/project_plan>/i.test(text);
  let visible = text
    .replace(/<stage_handoff>[\s\S]*?<\/stage_handoff>/gi, '')
    .replace(/<project_plan>[\s\S]*?<\/project_plan>/gi, '');

  const handoffOpen = /<stage_handoff\b[\s\S]*$/i.test(visible);
  const planOpen = /<project_plan\b[\s\S]*$/i.test(visible);
  if (handoffOpen) visible = visible.replace(/<stage_handoff\b[\s\S]*$/i, '');
  if (planOpen) visible = visible.replace(/<project_plan\b[\s\S]*$/i, '');

  return {
    visible: visible.replace(/\n{3,}/g, '\n\n').trim(),
    handoff,
    handoffPending: handoffOpen && !handoff,
    planSaved,
    planPending: planOpen && !planSaved,
  };
}

export function buildStageStartPrompt(state: ProjectState, previousStage?: ProjectStage | null): string {
  const cur = activeStage(state);
  if (!cur) return 'Summarize the completed project, all verified stages, and key files produced.';
  const intro = previousStage
    ? `Stage ${previousStage.id} (${previousStage.title}) is complete and saved to \`.localmaxxer/PROGRESS.md\`. Context has been rolled over cleanly so you have full room for the next stage.`
    : `Your multi-stage plan is saved to \`.localmaxxer/PROGRESS.md\` (${state.stages.length} stages total).`;
  return `${intro}\n\nBegin ${cur.id}: ${cur.title}.\nObjective: ${cur.objective}${cur.verification ? `\nVerification: ${cur.verification}` : ''}\n\nStart immediately with your tools. When ${cur.id} is complete and verified, finish with a <stage_handoff> block.`;
}
