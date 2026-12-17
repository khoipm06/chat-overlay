import fs from 'node:fs';
import path from 'node:path';
import type {
  AppSettings,
  ChatAttachment,
  HarnessKind,
  MarkupAnnotation,
  ProjectEntry,
  SessionCatalog,
  StoredTurn,
  StreamEvent,
  ThreadLifecycle,
  ThreadRecord,
  ThreadStateSnapshot,
  ThreadStatus,
} from '../shared/types';
import { HARNESS_LIST } from '../shared/types';
import { AcpAgentController } from './acp-client';
import {
  configDir,
  loadDeletedSessionIds,
  loadSessions,
  loadSessionTitleOverrides,
  loadSessionTurns,
  normalizeWorkspacePath,
  pruneMissingRemoteSessions,
  recordDeletedSessionId,
  saveSessionTitleOverride,
  sessionTurnsFilePath,
  stripLargeTurnBlobs,
  unmarkDeletedSessionId,
  writeAtomicJson,
} from './settings';
import { createThreadWorktree, removeThreadWorktree } from './worktree-manager';

const MAX_LIVE_CONTROLLERS = 4;
const DRAFT_POOL_KEY_PREFIX = '__project_draft__:';

interface ControllerSlot {
  ctrl: AcpAgentController;
  lastUsedAt: number;
  workspaceDir: string;
  harness: HarnessKind;
}

interface PersistedThreadsIndex {
  activeProjectId: string | null;
  activeThreadId: string | null;
  threads: ThreadRecord[];
}

function projectNameFromPath(dir: string): string {
  const norm = dir.replace(/\\/g, '/').replace(/\/+$/, '');
  const seg = norm.split('/').filter(Boolean).pop();
  return seg || dir || 'Workspace';
}

function makeProjectId(normalizedPath: string): string {
  let hash = 2166136261;
  for (let i = 0; i < normalizedPath.length; i++) {
    hash ^= normalizedPath.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `proj_${(hash >>> 0).toString(36)}`;
}

export class ThreadManager {
  private projects: ProjectEntry[] = [];
  private threads: ThreadRecord[] = [];
  private activeProjectId: string | null = null;
  private activeThreadId: string | null = null;

  private controllers = new Map<string, ControllerSlot>();
  private liveTurns = new Map<string, StoredTurn[]>();
  private liveThoughtStartedAt = new Map<string, number>();

  private onStreamEvent: (ev: StreamEvent) => void;
  private onStateChanged: (snapshot: ThreadStateSnapshot) => void;
  private onMarkupAnnotations: (annotations: MarkupAnnotation[]) => void;
  private getComputerUseBridge?: () => { url: string; token: string } | null;

  constructor(
    initialSettings: AppSettings,
    callbacks: {
      onStreamEvent: (ev: StreamEvent) => void;
      onStateChanged: (snapshot: ThreadStateSnapshot) => void;
      onMarkupAnnotations: (annotations: MarkupAnnotation[]) => void;
      getComputerUseBridge?: () => { url: string; token: string } | null;
    },
  ) {
    this.onStreamEvent = callbacks.onStreamEvent;
    this.onStateChanged = callbacks.onStateChanged;
    this.onMarkupAnnotations = callbacks.onMarkupAnnotations;
    this.getComputerUseBridge = callbacks.getComputerUseBridge;
    this.loadOrMigrate(initialSettings);
  }

  private projectsFilePath(): string {
    return path.join(configDir(), 'projects.json');
  }

  private threadsIndexFilePath(): string {
    return path.join(configDir(), 'threads_index.json');
  }

  private loadOrMigrate(settings: AppSettings): void {
    const pFile = this.projectsFilePath();
    const tFile = this.threadsIndexFilePath();
    const defaultWs = normalizeWorkspacePath(settings.workspaceDir);

    if (fs.existsSync(pFile) && fs.existsSync(tFile)) {
      try {
        const rawP = JSON.parse(fs.readFileSync(pFile, 'utf8'));
        const rawT = JSON.parse(fs.readFileSync(tFile, 'utf8')) as Partial<PersistedThreadsIndex>;
        if (Array.isArray(rawP)) {
          this.projects = rawP
            .filter((p): p is ProjectEntry => Boolean(p && p.id && p.path))
            .map((p) => ({
              ...p,
              path: normalizeWorkspacePath(p.path),
            }));
        }
        if (Array.isArray(rawT?.threads)) {
          this.threads = rawT.threads.map((t) => ({
            ...t,
            projectPath: normalizeWorkspacePath(t.projectPath),
            workingDir: normalizeWorkspacePath(t.workingDir || t.projectPath),
            // Process restarts reset transient streaming state to idle (or error if interrupted mid-flight)
            status: t.status === 'working' || t.status === 'waiting_approval' ? 'idle' : t.status || 'idle',
            busyStartedAt: null,
            turns: [],
          }));
          this.activeProjectId = rawT.activeProjectId ?? null;
          this.activeThreadId = rawT.activeThreadId ?? null;
        }
      } catch {
        this.projects = [];
        this.threads = [];
      }
    } else {
      // Migrate from legacy sessions_index.json / sessions.json cleanly
      const legacySessions = loadSessions();
      const deletedIds = loadDeletedSessionIds();
      const titles = loadSessionTitleOverrides();
      const projMap = new Map<string, ProjectEntry>();

      const addOrGetProj = (rawDir: string, ts: number): ProjectEntry => {
        const norm = normalizeWorkspacePath(rawDir) || defaultWs;
        const id = makeProjectId(norm);
        let existing = projMap.get(id);
        if (!existing) {
          existing = {
            id,
            name: projectNameFromPath(norm),
            path: norm,
            addedAt: ts || Date.now(),
            lastUsedAt: ts || Date.now(),
          };
          projMap.set(id, existing);
        } else if (ts > existing.lastUsedAt) {
          existing.lastUsedAt = ts;
        }
        return existing;
      };

      if (defaultWs) {
        addOrGetProj(defaultWs, Date.now());
      }

      const migratedThreads: ThreadRecord[] = [];
      for (const s of legacySessions) {
        if (!s?.id || deletedIds.has(s.id)) continue;
        const count = s.turnCount ?? s.turns?.length ?? 0;
        if (count <= 0 && !s.isRemote) continue;
        const proj = addOrGetProj(s.workspaceDir || defaultWs, s.updatedAt || Date.now());
        migratedThreads.push({
          id: s.id,
          title: titles[s.id] || s.title || 'Conversation',
          projectId: proj.id,
          projectPath: proj.path,
          workingDir: proj.path,
          harness: s.harness,
          remoteSessionId: s.isRemote ? s.id : null,
          worktree: null,
          pinned: false,
          lifecycle: 'active',
          status: 'idle',
          unread: false,
          busyStartedAt: null,
          updatedAt: s.updatedAt || Date.now(),
          createdAt: s.updatedAt || Date.now(),
          turnCount: count,
          isRemote: Boolean(s.isRemote),
        });
      }

      this.projects = Array.from(projMap.values());
      this.threads = migratedThreads.sort((a, b) => b.updatedAt - a.updatedAt);
      const defaultProj = this.ensureProjectInternal(defaultWs, false);
      this.activeProjectId = defaultProj.id;
      this.activeThreadId = null;
      this.persistAll();
    }

    if (defaultWs) {
      const p = this.ensureProjectInternal(defaultWs, false);
      if (!this.activeProjectId || !this.projects.some((x) => x.id === this.activeProjectId)) {
        this.activeProjectId = p.id;
      }
    } else if (!this.activeProjectId && this.projects.length > 0) {
      this.activeProjectId = this.projects[0].id;
    }

    if (this.activeThreadId && !this.threads.some((t) => t.id === this.activeThreadId)) {
      this.activeThreadId = null;
    }
  }

  private persistProjects(): void {
    writeAtomicJson(this.projectsFilePath(), this.projects);
  }

  private persistThreads(): void {
    const cleanThreads: ThreadRecord[] = this.threads.slice(0, 200).map((t) => ({
      ...t,
      turns: undefined,
    }));
    const payload: PersistedThreadsIndex = {
      activeProjectId: this.activeProjectId,
      activeThreadId: this.activeThreadId,
      threads: cleanThreads,
    };
    writeAtomicJson(this.threadsIndexFilePath(), payload);
  }

  private persistAll(): void {
    this.persistProjects();
    this.persistThreads();
  }

  private emitState(): void {
    this.onStateChanged(this.getState());
  }

  getState(): ThreadStateSnapshot {
    return {
      projects: this.projects.map((p) => ({ ...p })),
      threads: this.threads.map((t) => ({
        ...t,
        turns: undefined,
      })),
      activeProjectId: this.activeProjectId,
      activeThreadId: this.activeThreadId,
    };
  }

  getActiveThread(): ThreadRecord | null {
    if (!this.activeThreadId) return null;
    return this.threads.find((t) => t.id === this.activeThreadId) || null;
  }

  getActiveProject(): ProjectEntry | null {
    if (this.activeProjectId) {
      const p = this.projects.find((x) => x.id === this.activeProjectId);
      if (p) return p;
    }
    return this.projects[0] || null;
  }

  getActiveWorkingDir(fallbackWorkspace: string): string {
    const activeThread = this.getActiveThread();
    if (activeThread?.workingDir) return activeThread.workingDir;
    const activeProj = this.getActiveProject();
    if (activeProj?.path) return activeProj.path;
    return normalizeWorkspacePath(fallbackWorkspace);
  }

  private ensureProjectInternal(dir: string, emit = true): ProjectEntry {
    const norm = normalizeWorkspacePath(dir);
    const existing = this.projects.find((p) => p.path === norm);
    if (existing) {
      existing.lastUsedAt = Date.now();
      if (emit) {
        this.persistProjects();
        this.emitState();
      }
      return existing;
    }
    const id = makeProjectId(norm);
    const entry: ProjectEntry = {
      id,
      name: projectNameFromPath(norm),
      path: norm,
      addedAt: Date.now(),
      lastUsedAt: Date.now(),
    };
    this.projects.unshift(entry);
    this.persistProjects();
    if (emit) this.emitState();
    return entry;
  }

  addProject(dir: string): ProjectEntry {
    const entry = this.ensureProjectInternal(dir, false);
    this.activeProjectId = entry.id;
    this.persistAll();
    this.emitState();
    return entry;
  }

  selectProject(projectId: string): ThreadStateSnapshot {
    const proj = this.projects.find((p) => p.id === projectId);
    if (proj) {
      proj.lastUsedAt = Date.now();
      this.activeProjectId = proj.id;
      const curThread = this.getActiveThread();
      if (curThread && curThread.projectId !== proj.id) {
        this.activeThreadId = null;
      }
      this.persistAll();
      this.emitState();
    }
    return this.getState();
  }

  removeProject(projectId: string): ThreadStateSnapshot {
    if (this.projects.length <= 1) return this.getState();
    const removedIds = this.threads.filter((t) => t.projectId === projectId).map((t) => t.id);
    for (const tid of removedIds) {
      this.disposeControllerSlot(tid);
      this.liveTurns.delete(tid);
      try {
        fs.rmSync(sessionTurnsFilePath(tid), { force: true });
      } catch {}
    }
    this.threads = this.threads.filter((t) => t.projectId !== projectId);
    this.projects = this.projects.filter((p) => p.id !== projectId);
    if (this.activeProjectId === projectId) {
      this.activeProjectId = this.projects[0]?.id || null;
      this.activeThreadId = null;
    }
    this.persistAll();
    this.emitState();
    return this.getState();
  }

  toggleProjectCollapsed(projectId: string): ThreadStateSnapshot {
    const p = this.projects.find((x) => x.id === projectId);
    if (p) {
      p.collapsed = !p.collapsed;
      this.persistProjects();
      this.emitState();
    }
    return this.getState();
  }

  private evictIdleControllersIfNeeded(reserveForKey?: string): void {
    while (this.controllers.size >= MAX_LIVE_CONTROLLERS) {
      let candidateKey: string | null = null;
      let oldestTs = Infinity;
      for (const [key, slot] of this.controllers.entries()) {
        if (key === reserveForKey) continue;
        const thread = this.threads.find((t) => t.id === key);
        if (slot.ctrl.isBusy() || thread?.status === 'waiting_approval') continue;
        if (slot.lastUsedAt < oldestTs) {
          oldestTs = slot.lastUsedAt;
          candidateKey = key;
        }
      }
      if (!candidateKey) break;
      this.disposeControllerSlot(candidateKey);
    }
  }

  private disposeControllerSlot(key: string): void {
    const slot = this.controllers.get(key);
    if (!slot) return;
    this.controllers.delete(key);
    slot.ctrl.dispose();
  }

  private createControllerForKey(
    key: string,
    workspaceDir: string,
    harness: HarnessKind,
    settings: AppSettings,
  ): AcpAgentController {
    this.evictIdleControllersIfNeeded(key);
    const effectiveSettings: AppSettings = {
      ...settings,
      workspaceDir,
      harness,
    };
    const ctrl = new AcpAgentController(
      effectiveSettings,
      (ev) => this.handleSlotEvent(key, ev),
      this.onMarkupAnnotations,
      this.getComputerUseBridge,
    );
    this.controllers.set(key, {
      ctrl,
      lastUsedAt: Date.now(),
      workspaceDir,
      harness,
    });
    return ctrl;
  }

  private handleSlotEvent(slotKey: string, ev: StreamEvent): void {
    const isDraftSlot = slotKey.startsWith(DRAFT_POOL_KEY_PREFIX);
    const thread = isDraftSlot ? null : this.threads.find((t) => t.id === slotKey) || null;
    let stateDirty = false;

    if (thread) {
      const turns = this.liveTurns.get(thread.id);
      const activeTurn = turns && turns.length > 0 ? turns[turns.length - 1] : null;

      switch (ev.type) {
        case 'catalog': {
          if (ev.catalog.sessionId && thread.remoteSessionId !== ev.catalog.sessionId) {
            thread.remoteSessionId = ev.catalog.sessionId;
            thread.isRemote = true;
            stateDirty = true;
          }
          if (ev.catalog.currentModel && thread.model !== ev.catalog.currentModel) {
            thread.model = ev.catalog.currentModel;
            stateDirty = true;
          }
          break;
        }
        case 'status': {
          if (thread.statusLabel !== ev.label) {
            thread.statusLabel = ev.label;
            if (ev.phase !== 'idle' && thread.status === 'idle') {
              thread.status = 'working';
              if (!thread.busyStartedAt) thread.busyStartedAt = Date.now();
            }
            stateDirty = true;
          }
          break;
        }
        case 'session_title': {
          if (ev.title && thread.title !== ev.title) {
            thread.title = ev.title;
            saveSessionTitleOverride(thread.id, ev.title);
            stateDirty = true;
          }
          break;
        }
        case 'permission_request':
        case 'elicitation_request': {
          thread.status = 'waiting_approval';
          thread.statusLabel = 'Needs approval';
          if (thread.id !== this.activeThreadId) {
            thread.unread = true;
          }
          stateDirty = true;
          break;
        }
        case 'thinking_delta': {
          if (activeTurn) {
            if (!this.liveThoughtStartedAt.has(thread.id)) {
              this.liveThoughtStartedAt.set(thread.id, Date.now());
            }
            activeTurn.thinkingText += ev.text;
            if (!activeTurn.segments) activeTurn.segments = [];
            const last = activeTurn.segments[activeTurn.segments.length - 1];
            if (last && last.kind === 'thought' && (!ev.messageId || last.id === ev.messageId)) {
              last.text += ev.text;
            } else {
              activeTurn.segments.push({ kind: 'thought', id: ev.messageId, text: ev.text });
            }
          }
          break;
        }
        case 'text_delta': {
          if (activeTurn) {
            const thoughtStart = this.liveThoughtStartedAt.get(thread.id);
            if (thoughtStart) {
              const dur = Date.now() - thoughtStart;
              activeTurn.thinkingDurationMs += dur;
              this.liveThoughtStartedAt.delete(thread.id);
              const lastThought = activeTurn.segments?.[activeTurn.segments.length - 1];
              if (lastThought && lastThought.kind === 'thought' && !lastThought.durationMs) {
                lastThought.durationMs = dur;
              }
            }
            activeTurn.assistantMarkdown += ev.text;
            if (!activeTurn.segments) activeTurn.segments = [];
            const last = activeTurn.segments[activeTurn.segments.length - 1];
            if (last && last.kind === 'text') {
              last.text += ev.text;
              last.markdown = last.text;
            } else {
              activeTurn.segments.push({ kind: 'text', text: ev.text, markdown: ev.text });
            }
          }
          break;
        }
        case 'tool_start': {
          if (activeTurn) {
            const thoughtStart = this.liveThoughtStartedAt.get(thread.id);
            if (thoughtStart) {
              const dur = Date.now() - thoughtStart;
              activeTurn.thinkingDurationMs += dur;
              this.liveThoughtStartedAt.delete(thread.id);
            }
            activeTurn.tools.push({
              id: ev.id,
              name: ev.name,
              title: ev.title,
              args: ev.args,
              status: 'running',
              output: '',
            });
            if (!activeTurn.segments) activeTurn.segments = [];
            activeTurn.segments.push({
              kind: 'tool',
              id: ev.id,
              toolId: ev.id,
              name: ev.name,
              title: ev.title,
              args: ev.args,
              status: 'running',
            });
          }
          break;
        }
        case 'tool_update': {
          if (activeTurn) {
            const tModel = activeTurn.tools.find((x) => x.id === ev.id);
            if (tModel) {
              tModel.status = ev.status;
              if (ev.title) tModel.title = ev.title;
              if (ev.args) tModel.args = ev.args;
              if (ev.output) tModel.output = ev.output;
              if (ev.durationMs) tModel.durationMs = ev.durationMs;
            }
            const seg = activeTurn.segments?.find((x) => x.kind === 'tool' && x.id === ev.id);
            if (seg && seg.kind === 'tool') {
              seg.status = ev.status;
              if (ev.title) seg.title = ev.title;
              if (ev.args) seg.args = ev.args;
              if (ev.output) seg.output = ev.output;
              if (ev.durationMs) seg.durationMs = ev.durationMs;
            }
          }
          break;
        }
        case 'metrics': {
          if (activeTurn) {
            activeTurn.metrics = {
              inputTokens: ev.inputTokens,
              outputTokens: ev.outputTokens,
              thoughtTokens: ev.thoughtTokens,
              cachedReadTokens: ev.cachedReadTokens,
              totalTokens: ev.totalTokens,
              contextSize: ev.contextSize,
              durationMs: ev.durationMs,
            };
          }
          break;
        }
        case 'error': {
          if (activeTurn) {
            activeTurn.errorMessage = ev.message;
          }
          thread.status = 'error';
          thread.statusLabel = ev.message.slice(0, 60);
          stateDirty = true;
          break;
        }
        case 'done': {
          this.liveThoughtStartedAt.delete(thread.id);
          thread.busyStartedAt = null;
          thread.status = ev.stopReason === 'error' ? 'error' : 'done';
          thread.statusLabel = ev.stopReason === 'cancelled' ? 'Cancelled' : 'Done';
          thread.updatedAt = Date.now();
          if (thread.id !== this.activeThreadId) {
            thread.unread = true;
          }
          if (turns) {
            thread.turnCount = turns.length;
            this.saveThreadTurns(thread.id, turns);
          }
          stateDirty = true;
          break;
        }
      }
    }

    if (stateDirty) {
      this.persistThreads();
      this.emitState();
    }

    const mappedThreadId = thread ? thread.id : undefined;
    // Forward live stream events for the active thread (or draft slot when no thread selected)
    if (
      (mappedThreadId && mappedThreadId === this.activeThreadId) ||
      (isDraftSlot && !this.activeThreadId)
    ) {
      this.onStreamEvent({ ...ev, threadId: mappedThreadId });
    } else if (ev.type === 'permission_request' || ev.type === 'elicitation_request' || ev.type === 'done' || ev.type === 'error') {
      // Forward completion/approval signals for background threads so notifications still trigger
      this.onStreamEvent({ ...ev, threadId: mappedThreadId });
    }
  }

  private saveThreadTurns(threadId: string, turns: StoredTurn[]): void {
    const cleaned = stripLargeTurnBlobs(turns);
    if (cleaned.length > 0) {
      writeAtomicJson(sessionTurnsFilePath(threadId), cleaned);
    }
  }

  loadThreadTurns(threadId: string): StoredTurn[] {
    const live = this.liveTurns.get(threadId);
    if (live && live.length > 0) {
      return structuredClone(live);
    }
    return loadSessionTurns(threadId);
  }

  private getSlotKeyForActive(settings: AppSettings): {
    key: string;
    workspaceDir: string;
    harness: HarnessKind;
  } {
    const t = this.getActiveThread();
    if (t) {
      return {
        key: t.id,
        workspaceDir: t.workingDir || t.projectPath,
        harness: t.harness || settings.harness,
      };
    }
    const p = this.getActiveProject();
    const ws = p?.path || normalizeWorkspacePath(settings.workspaceDir);
    return {
      key: `${DRAFT_POOL_KEY_PREFIX}${p?.id || 'default'}`,
      workspaceDir: ws,
      harness: settings.harness,
    };
  }

  private getOrCreateController(
    key: string,
    workspaceDir: string,
    harness: HarnessKind,
    settings: AppSettings,
  ): AcpAgentController {
    const existing = this.controllers.get(key);
    if (existing) {
      existing.lastUsedAt = Date.now();
      return existing.ctrl;
    }
    return this.createControllerForKey(key, workspaceDir, harness, settings);
  }

  getActiveController(settings: AppSettings): AcpAgentController {
    const info = this.getSlotKeyForActive(settings);
    return this.getOrCreateController(info.key, info.workspaceDir, info.harness, settings);
  }

  getActiveCatalog(settings: AppSettings): SessionCatalog {
    const info = this.getSlotKeyForActive(settings);
    const slot = this.controllers.get(info.key);
    if (slot) return slot.ctrl.getCatalog();
    const meta = HARNESS_LIST.find((h) => h.id === info.harness) ?? HARNESS_LIST[0];
    return {
      harness: info.harness,
      status: 'idle',
      statusMessage: `Waiting to connect (${meta.shortLabel})`,
      sessionId: null,
      models: [],
      currentModel: settings.harnessModels[info.harness] || '',
      thinking: { configId: null, supported: false, currentValue: '', options: [] },
      modes: [],
      currentMode: settings.harnessModes[info.harness] || '',
      commands: [],
    };
  }

  async warmupActive(settings: AppSettings): Promise<SessionCatalog> {
    const info = this.getSlotKeyForActive(settings);
    const ctrl = this.getOrCreateController(info.key, info.workspaceDir, info.harness, settings);
    return ctrl.warmup({
      ...settings,
      workspaceDir: info.workspaceDir,
      harness: info.harness,
    });
  }

  async switchActiveHarness(harness: HarnessKind, settings: AppSettings): Promise<SessionCatalog> {
    const t = this.getActiveThread();
    if (t) {
      t.harness = harness;
      this.disposeControllerSlot(t.id);
      this.persistThreads();
      this.emitState();
    } else {
      const p = this.getActiveProject();
      const draftKey = `${DRAFT_POOL_KEY_PREFIX}${p?.id || 'default'}`;
      this.disposeControllerSlot(draftKey);
    }
    return this.warmupActive({ ...settings, harness });
  }

  async detachToDraft(settings: AppSettings): Promise<SessionCatalog> {
    this.activeThreadId = null;
    this.persistThreads();
    this.emitState();
    return this.warmupActive(settings);
  }

  async createThread(
    opts: {
      projectId?: string;
      harness?: HarnessKind;
      useWorktree?: boolean;
      title?: string;
    },
    settings: AppSettings,
  ): Promise<ThreadRecord> {
    const proj =
      (opts.projectId && this.projects.find((p) => p.id === opts.projectId)) ||
      this.getActiveProject() ||
      this.ensureProjectInternal(settings.workspaceDir, false);
    const now = Date.now();
    const id = `thr_${now}_${Math.random().toString(36).slice(2, 6)}`;
    let workingDir = proj.path;
    let worktree: ThreadRecord['worktree'] = null;

    if (opts.useWorktree) {
      const wt = await createThreadWorktree(proj.path, id, opts.title || 'task');
      if (wt.ok && wt.path && wt.branch) {
        workingDir = wt.path;
        worktree = {
          enabled: true,
          branch: wt.branch,
          path: wt.path,
          baseBranch: wt.baseBranch,
        };
      }
    }

    const thread: ThreadRecord = {
      id,
      title: (opts.title || 'New thread').trim(),
      projectId: proj.id,
      projectPath: proj.path,
      workingDir,
      harness: opts.harness || settings.harness,
      model: settings.harnessModels[opts.harness || settings.harness],
      remoteSessionId: null,
      worktree,
      pinned: false,
      lifecycle: 'active',
      status: 'idle',
      unread: false,
      busyStartedAt: null,
      updatedAt: now,
      createdAt: now,
      turnCount: 0,
      isRemote: false,
    };
    this.threads.unshift(thread);
    this.activeProjectId = proj.id;
    this.activeThreadId = thread.id;
    this.persistThreads();
    this.emitState();
    return thread;
  }

  async enableThreadWorktree(threadId: string, label?: string): Promise<{ ok: boolean; error?: string; thread?: ThreadRecord }> {
    const thread = this.threads.find((t) => t.id === threadId);
    if (!thread) return { ok: false, error: 'Thread not found.' };
    if (thread.worktree?.enabled) return { ok: true, thread };
    const wt = await createThreadWorktree(thread.projectPath, thread.id, label || thread.title);
    if (!wt.ok || !wt.path || !wt.branch) {
      return { ok: false, error: wt.error || 'Could not create worktree.' };
    }
    thread.worktree = {
      enabled: true,
      branch: wt.branch,
      path: wt.path,
      baseBranch: wt.baseBranch,
    };
    thread.workingDir = wt.path;
    // Reset any idle controller so the next turn starts cleanly inside the worktree cwd
    const slot = this.controllers.get(thread.id);
    if (slot && !slot.ctrl.isBusy()) {
      this.disposeControllerSlot(thread.id);
    }
    this.persistThreads();
    this.emitState();
    return { ok: true, thread };
  }

  async selectThread(
    threadId: string,
    settings: AppSettings,
  ): Promise<{ thread: ThreadRecord; turns: StoredTurn[]; catalog: SessionCatalog } | null> {
    const thread = this.threads.find((t) => t.id === threadId);
    if (!thread) return null;

    this.activeProjectId = thread.projectId;
    this.activeThreadId = thread.id;
    thread.unread = false;
    if (thread.status === 'done') {
      thread.status = 'idle';
    }

    const slot = this.controllers.get(thread.id);
    let turns = this.loadThreadTurns(thread.id);
    const ctrl = this.getOrCreateController(
      thread.id,
      thread.workingDir || thread.projectPath,
      thread.harness,
      settings,
    );

    // If this is a remote ACP session and wasn't fetched locally yet (or remote is newer), sync from ACP server
    if (thread.isRemote && (!turns.length || !slot)) {
      if (ctrl.getCatalog().status !== 'ready') {
        await ctrl.warmup({
          ...settings,
          workspaceDir: thread.workingDir || thread.projectPath,
          harness: thread.harness,
        });
      }
      const remoteRes = await ctrl.loadRemoteSession(thread.remoteSessionId || thread.id);
      if (remoteRes.ok && Array.isArray(remoteRes.turns) && remoteRes.turns.length > 0) {
        turns = remoteRes.turns;
        thread.turnCount = turns.length;
        this.saveThreadTurns(thread.id, turns);
      }
    } else if (!slot) {
      // Warm up lazily in background so model picker updates fast
      void ctrl.warmup({
        ...settings,
        workspaceDir: thread.workingDir || thread.projectPath,
        harness: thread.harness,
      });
    }

    this.persistThreads();
    this.emitState();
    return { thread: { ...thread }, turns, catalog: ctrl.getCatalog() };
  }

  async updateThread(
    threadId: string,
    patch: {
      title?: string;
      pinned?: boolean;
      lifecycle?: ThreadLifecycle;
      harness?: HarnessKind;
      model?: string;
    },
  ): Promise<ThreadRecord | null> {
    const thread = this.threads.find((t) => t.id === threadId);
    if (!thread) return null;
    if (typeof patch.title === 'string' && patch.title.trim()) {
      const clean = patch.title.trim();
      thread.title = clean;
      saveSessionTitleOverride(thread.id, clean);
      const slot = this.controllers.get(thread.id);
      if (slot && thread.remoteSessionId) {
        void slot.ctrl.renameRemoteSession(thread.remoteSessionId, clean);
      }
    }
    if (typeof patch.pinned === 'boolean') thread.pinned = patch.pinned;
    if (patch.lifecycle) thread.lifecycle = patch.lifecycle;
    if (patch.harness && patch.harness !== thread.harness) {
      thread.harness = patch.harness;
      this.disposeControllerSlot(thread.id);
    }
    if (typeof patch.model === 'string') thread.model = patch.model;
    thread.updatedAt = Date.now();
    this.persistThreads();
    this.emitState();
    return { ...thread };
  }

  async deleteThread(
    threadId: string,
    removeWorktree = true,
  ): Promise<ThreadStateSnapshot> {
    const thread = this.threads.find((t) => t.id === threadId);
    if (!thread) return this.getState();

    const remoteId = thread.remoteSessionId || (thread.isRemote ? thread.id : null);
    const slot = this.controllers.get(thread.id);
    if (remoteId && slot) {
      await slot.ctrl.deleteRemoteSession(remoteId).catch(() => {});
    }
    this.disposeControllerSlot(thread.id);
    this.liveTurns.delete(thread.id);
    this.liveThoughtStartedAt.delete(thread.id);
    recordDeletedSessionId(thread.id);
    if (remoteId && remoteId !== thread.id) {
      recordDeletedSessionId(remoteId);
    }
    try {
      fs.rmSync(sessionTurnsFilePath(thread.id), { force: true });
    } catch {}

    if (removeWorktree && thread.worktree?.enabled && thread.worktree.path) {
      await removeThreadWorktree(
        thread.projectPath,
        thread.worktree.path,
        thread.worktree.branch,
      ).catch(() => {});
    }

    this.threads = this.threads.filter((t) => t.id !== threadId);
    if (this.activeThreadId === threadId) {
      const sibling = this.threads.find(
        (t) => t.projectId === thread.projectId && t.lifecycle === 'active',
      );
      this.activeThreadId = sibling ? sibling.id : null;
    }
    this.persistThreads();
    this.emitState();
    return this.getState();
  }

  async sendPromptToThread(
    opts: {
      threadId?: string | null;
      projectId?: string | null;
      prompt: string;
      displayPrompt?: string;
      attachments: ChatAttachment[];
      useWorktree?: boolean;
      harness?: HarnessKind;
      model?: string;
      checkpointBefore?: string | null;
      background?: boolean;
    },
    settings: AppSettings,
  ): Promise<ThreadRecord> {
    let thread =
      (opts.threadId && this.threads.find((t) => t.id === opts.threadId)) || null;

    const targetProject =
      (opts.projectId && this.projects.find((p) => p.id === opts.projectId)) ||
      (thread && this.projects.find((p) => p.id === thread!.projectId)) ||
      this.getActiveProject() ||
      this.ensureProjectInternal(settings.workspaceDir, false);

    if (!thread) {
      const now = Date.now();
      const id = `thr_${now}_${Math.random().toString(36).slice(2, 6)}`;
      const titleSource = (opts.displayPrompt || opts.prompt || 'New thread').trim();
      const title = titleSource.length > 36 ? `${titleSource.slice(0, 36)}…` : titleSource;
      let workingDir = targetProject.path;
      let worktree: ThreadRecord['worktree'] = null;

      if (opts.useWorktree) {
        const wt = await createThreadWorktree(targetProject.path, id, title);
        if (wt.ok && wt.path && wt.branch) {
          workingDir = wt.path;
          worktree = {
            enabled: true,
            branch: wt.branch,
            path: wt.path,
            baseBranch: wt.baseBranch,
          };
        }
      }

      const hKind = opts.harness || settings.harness;
      thread = {
        id,
        title,
        projectId: targetProject.id,
        projectPath: targetProject.path,
        workingDir,
        harness: hKind,
        model: opts.model || settings.harnessModels[hKind],
        remoteSessionId: null,
        worktree,
        pinned: false,
        lifecycle: 'active',
        status: 'idle',
        unread: false,
        busyStartedAt: null,
        updatedAt: now,
        createdAt: now,
        turnCount: 0,
        isRemote: false,
      };
      this.threads.unshift(thread);

      // Move warmed draft controller onto this new thread if matching
      const draftKey = `${DRAFT_POOL_KEY_PREFIX}${targetProject.id}`;
      const draftSlot = this.controllers.get(draftKey);
      if (
        draftSlot &&
        !opts.useWorktree &&
        draftSlot.workspaceDir === workingDir &&
        draftSlot.harness === hKind
      ) {
        this.controllers.delete(draftKey);
        this.controllers.set(thread.id, draftSlot);
      }

      if (!opts.background) {
        this.activeProjectId = targetProject.id;
        this.activeThreadId = thread.id;
      }
    } else {
      if (opts.useWorktree && !thread.worktree?.enabled && thread.turnCount === 0) {
        await this.enableThreadWorktree(thread.id, thread.title);
      }
      if (thread.turnCount === 0 && (opts.displayPrompt || opts.prompt)) {
        const rawT = (opts.displayPrompt || opts.prompt).trim();
        thread.title = rawT.length > 36 ? `${rawT.slice(0, 36)}…` : rawT;
      }
      if (!opts.background) {
        this.activeProjectId = thread.projectId;
        this.activeThreadId = thread.id;
      }
    }

    unmarkDeletedSessionId(thread.id);

    const existingTurns = this.liveTurns.get(thread.id) ?? loadSessionTurns(thread.id);
    const newTurn: StoredTurn = {
      id: `turn_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
      userText: opts.displayPrompt || opts.prompt,
      attachments: opts.attachments,
      checkpointBefore: opts.checkpointBefore,
      thinkingText: '',
      thinkingDurationMs: 0,
      tools: [],
      assistantMarkdown: '',
      segments: [],
    };
    const nextTurns = [...existingTurns, newTurn];
    this.liveTurns.set(thread.id, nextTurns);
    this.liveThoughtStartedAt.delete(thread.id);

    thread.status = 'working';
    thread.statusLabel = 'Thinking...';
    thread.busyStartedAt = Date.now();
    thread.updatedAt = Date.now();
    thread.lifecycle = 'active';
    thread.turnCount = nextTurns.length;
    this.persistThreads();
    this.emitState();

    const effectiveSettings: AppSettings = {
      ...settings,
      workspaceDir: thread.workingDir || thread.projectPath,
      harness: thread.harness,
      ...(thread.model
        ? { harnessModels: { ...settings.harnessModels, [thread.harness]: thread.model } }
        : {}),
    };

    const ctrl = this.getOrCreateController(
      thread.id,
      thread.workingDir || thread.projectPath,
      thread.harness,
      effectiveSettings,
    );

    // Run turn cleanly and emit updated state even if warmup throws
    void (async () => {
      if (thread!.remoteSessionId && !ctrl.getCatalog().sessionId) {
        if (ctrl.getCatalog().status !== 'ready') {
          await ctrl.warmup(effectiveSettings);
        }
        await ctrl.loadRemoteSession(thread!.remoteSessionId).catch(() => {});
      }
      await ctrl.sendPrompt(opts.prompt, opts.attachments, effectiveSettings);
    })();

    return { ...thread };
  }

  async cancelThreadTurn(threadId?: string | null): Promise<void> {
    const tid = threadId || this.activeThreadId;
    if (!tid) return;
    const slot = this.controllers.get(tid);
    if (slot) {
      await slot.ctrl.cancelTurn();
    }
    const thread = this.threads.find((t) => t.id === tid);
    if (thread && (thread.status === 'working' || thread.status === 'waiting_approval')) {
      thread.status = 'idle';
      thread.busyStartedAt = null;
      this.persistThreads();
      this.emitState();
    }
  }

  respondPermission(requestId: string, optionId: string | null, threadId?: string): void {
    const entries = threadId
      ? [[threadId, this.controllers.get(threadId)] as const]
      : [...this.controllers.entries()];
    for (const [tid, slot] of entries) {
      if (!slot) continue;
      slot.ctrl.respondPermission(requestId, optionId);
      const t = this.threads.find((x) => x.id === tid);
      if (t && t.status === 'waiting_approval') {
        t.status = 'working';
        t.statusLabel = 'Running...';
        this.persistThreads();
        this.emitState();
      }
    }
  }

  respondElicitation(
    requestId: string,
    action: 'accept' | 'decline' | 'cancel',
    content?: Record<string, unknown>,
    threadId?: string,
  ): void {
    const entries = threadId
      ? [[threadId, this.controllers.get(threadId)] as const]
      : [...this.controllers.entries()];
    for (const [tid, slot] of entries) {
      if (!slot) continue;
      slot.ctrl.respondElicitation(requestId, action, content);
      const t = this.threads.find((x) => x.id === tid);
      if (t && t.status === 'waiting_approval') {
        t.status = 'working';
        t.statusLabel = 'Running...';
        this.persistThreads();
        this.emitState();
      }
    }
  }

  updateAllControllersPolicy(settings: AppSettings): void {
    for (const slot of this.controllers.values()) {
      slot.ctrl.setPermissionPolicy(settings.permissionPolicy);
      slot.ctrl.setDesktopSettings(
        settings.desktopControlMode,
        settings.autoApproveDesktopActions,
        settings.mcpComputerUseEnabled,
      );
    }
  }

  async setMcpComputerUseEnabledAll(enabled: boolean): Promise<SessionCatalog> {
    for (const slot of this.controllers.values()) {
      await slot.ctrl.setMcpComputerUseEnabled(enabled);
    }
    return this.getActiveCatalogFromAny();
  }

  private getActiveCatalogFromAny(): SessionCatalog {
    const t = this.getActiveThread();
    if (t) {
      const slot = this.controllers.get(t.id);
      if (slot) return slot.ctrl.getCatalog();
    }
    const p = this.getActiveProject();
    if (p) {
      const slot = this.controllers.get(`${DRAFT_POOL_KEY_PREFIX}${p.id}`);
      if (slot) return slot.ctrl.getCatalog();
    }
    return {
      harness: 'agy_acp',
      status: 'idle',
      statusMessage: 'Ready',
      sessionId: null,
      models: [],
      currentModel: '',
      thinking: { configId: null, supported: false, currentValue: '', options: [] },
      modes: [],
      currentMode: '',
      commands: [],
    };
  }

  async syncProjectRemoteSessions(
    projectId: string | null,
    settings: AppSettings,
  ): Promise<ThreadStateSnapshot> {
    const proj =
      (projectId && this.projects.find((p) => p.id === projectId)) || this.getActiveProject();
    if (!proj) return this.getState();

    // Find an existing live controller on this project or warm up the draft slot
    let targetCtrl: AcpAgentController | null = null;
    for (const [key, slot] of this.controllers.entries()) {
      const matchesDraft = key === `${DRAFT_POOL_KEY_PREFIX}${proj.id}`;
      const thr = !matchesDraft ? this.threads.find((t) => t.id === key) : null;
      if ((matchesDraft || thr?.projectId === proj.id) && slot.workspaceDir === proj.path) {
        targetCtrl = slot.ctrl;
        break;
      }
    }
    if (!targetCtrl) {
      targetCtrl = this.getOrCreateController(
        `${DRAFT_POOL_KEY_PREFIX}${proj.id}`,
        proj.path,
        settings.harness,
        settings,
      );
    }
    if (targetCtrl.getCatalog().status !== 'ready') {
      await targetCtrl.warmup({ ...settings, workspaceDir: proj.path, harness: settings.harness });
    }

    const remoteRes = await targetCtrl.listRemoteSessions();
    if (!remoteRes.supported) return this.getState();

    const deletedIds = loadDeletedSessionIds();
    const titles = loadSessionTitleOverrides();
    const remoteIds = new Set(remoteRes.sessions.map((r) => r.id));
    pruneMissingRemoteSessions(settings.harness, proj.path, remoteIds);

    let changed = false;
    for (const rem of remoteRes.sessions) {
      if (deletedIds.has(rem.id)) continue;
      const existing = this.threads.find(
        (t) => (t.id === rem.id || t.remoteSessionId === rem.id) && t.projectId === proj.id,
      );
      const resolvedTitle = titles[rem.id] || rem.title || existing?.title || 'ACP Session';
      if (existing) {
        if (existing.title !== resolvedTitle || rem.updatedAt > existing.updatedAt) {
          existing.title = resolvedTitle;
          existing.updatedAt = Math.max(existing.updatedAt, rem.updatedAt);
          existing.isRemote = true;
          existing.remoteSessionId = rem.id;
          changed = true;
        }
      } else {
        this.threads.push({
          id: rem.id,
          title: resolvedTitle,
          projectId: proj.id,
          projectPath: proj.path,
          workingDir: proj.path,
          harness: settings.harness,
          remoteSessionId: rem.id,
          worktree: null,
          pinned: false,
          lifecycle: 'active',
          status: 'idle',
          unread: false,
          busyStartedAt: null,
          updatedAt: rem.updatedAt,
          createdAt: rem.updatedAt,
          turnCount: 0,
          isRemote: true,
        });
        changed = true;
      }
    }

    // Prune remote threads removed on harness side
    const beforeLen = this.threads.length;
    this.threads = this.threads.filter((t) => {
      if (t.projectId !== proj.id || t.harness !== settings.harness || !t.isRemote) return true;
      const rid = t.remoteSessionId || t.id;
      if (!remoteIds.has(rid) && t.status !== 'working' && t.status !== 'waiting_approval') {
        if (this.activeThreadId === t.id) {
          this.activeThreadId = null;
        }
        try {
          fs.rmSync(sessionTurnsFilePath(t.id), { force: true });
        } catch {}
        return false;
      }
      return true;
    });
    if (this.threads.length !== beforeLen) changed = true;

    if (changed) {
      this.threads.sort((a, b) => b.updatedAt - a.updatedAt);
      this.persistThreads();
      this.emitState();
    }
    return this.getState();
  }

  saveLocalThreadTurns(threadId: string, turns: StoredTurn[], title?: string): void {
    const thread = this.threads.find((t) => t.id === threadId);
    if (!thread) return;
    this.liveTurns.set(threadId, structuredClone(turns));
    thread.turnCount = turns.length;
    thread.updatedAt = Date.now();
    if (title) thread.title = title;
    this.saveThreadTurns(threadId, turns);
    this.persistThreads();
    this.emitState();
  }

  sleepAllIdleControllers(): number {
    let slept = 0;
    for (const [key, slot] of [...this.controllers.entries()]) {
      const t = this.threads.find((x) => x.id === key);
      if (slot.ctrl.isBusy() || t?.status === 'waiting_approval') {
        continue;
      }
      if (slot.ctrl.sleepIfIdle()) {
        slept++;
      }
      this.controllers.delete(key);
    }
    return slept;
  }

  disposeAll(): void {
    for (const slot of this.controllers.values()) {
      slot.ctrl.dispose();
    }
    this.controllers.clear();
  }
}
