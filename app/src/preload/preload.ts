import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type {
  AppSettings,
  AppUpdateStatus,
  ChatAttachment,
  CloudSpeechProvider,
  CustomSpeechModelInput,
  DesktopAction,
  DesktopCapabilities,
  FilePreviewResult,
  GitActionResult,
  GitDiffReport,
  GitGlance,
  HarnessDiagnostic,
  HarnessKind,
  HeightPreset,
  MarkupAnnotation,
  McpToolHealthItem,
  MentionItem,
  SavedSession,
  ScreenshotQuality,
  SessionCatalog,
  SpeechEngineKind,
  SpeechInstallProgress,
  SpeechModelEntry,
  SpeechStatus,
  StoredTurn,
  StreamEvent,
  TerminalEvent,
  TerminalStateSnapshot,
  ThreadLifecycle,
  ThreadRecord,
  ThreadStateSnapshot,
  WidthPreset,
} from '../shared/types';
import type { CaptureKind } from '../main/capture';

export interface AgentOverlayApi {
  getSettings: () => Promise<AppSettings>;
  updateSettings: (patch: Partial<AppSettings>) => Promise<AppSettings>;
  inspectHarnesses: () => Promise<HarnessDiagnostic[]>;
  installHarness: (harness: HarnessKind) => Promise<{ ok: boolean; message: string }>;
  testHarness: (
    harness: HarnessKind,
  ) => Promise<{ ok: boolean; latencyMs: number; modelCount: number; message: string }>;
  clearSessionAllowedTools: () => Promise<void>;
  pickWorkspaceFolder: () => Promise<string | null>;
  getCatalog: () => Promise<SessionCatalog>;
  switchHarness: (harness: HarnessKind) => Promise<SessionCatalog>;
  setModel: (modelId: string) => Promise<SessionCatalog>;
  setThinkingEffort: (value: string) => Promise<SessionCatalog>;
  setMode: (modeId: string) => Promise<SessionCatalog>;
  resetSession: () => Promise<SessionCatalog>;
  sendPrompt: (prompt: string, attachments: ChatAttachment[]) => Promise<void>;
  cancelTurn: (threadId?: string) => Promise<void>;
  respondPermission: (requestId: string, optionId: string | null, threadId?: string) => Promise<void>;
  respondElicitation: (
    requestId: string,
    action: 'accept' | 'decline' | 'cancel',
    content?: Record<string, unknown>,
    threadId?: string,
  ) => Promise<void>;
  loadRemoteSession: (sessionId: string) => Promise<{ ok: boolean; turns?: StoredTurn[]; error?: string }>;
  getMentions: (query: string) => Promise<MentionItem[]>;
  readClipboardContext: (preferSelection?: boolean) => Promise<ChatAttachment | null>;
  readClipboardImageSync: () => ChatAttachment | null;
  readFilePreview: (filePath: string) => Promise<FilePreviewResult>;
  pickFileToAttach: () => Promise<ChatAttachment | null>;
  copyImageToClipboard: (dataUrl: string) => Promise<boolean>;
  copyTextToClipboard: (text: string) => Promise<boolean>;
  getFilePath: (file: File) => string;
  captureScreen: (kind: CaptureKind) => Promise<ChatAttachment>;
  openMarkupCapture: () => Promise<ChatAttachment | null>;
  clearAgentMarkup: () => Promise<void>;
  listSessions: () => Promise<SavedSession[]>;
  loadSessionTurns: (id: string) => Promise<StoredTurn[]>;
  saveSession: (session: SavedSession) => Promise<SavedSession[]>;
  deleteSession: (id: string) => Promise<SavedSession[]>;
  renameSession: (id: string, title: string) => Promise<SavedSession[]>;
  testMcpTools: () => Promise<McpToolHealthItem[]>;
  getGitGlance: (workspaceDir?: string) => Promise<GitGlance>;
  getGitDiffReport: (workspaceDir?: string, targetFile?: string) => Promise<GitDiffReport>;
  restoreGitFile: (
    filePath: string,
    workspaceDir?: string,
  ) => Promise<{ restored: boolean; message: string }>;
  commitGitChanges: (cwd: string | undefined, message: string) => Promise<GitActionResult>;
  pushGitBranch: (cwd?: string) => Promise<GitActionResult>;
  createGitPullRequest: (cwd: string | undefined, title: string, body?: string) => Promise<GitActionResult>;
  listGitWorktrees: (dir?: string) => Promise<Array<{ path: string; branch: string; head: string; isMain: boolean }>>;
  isGitRepo: (dir?: string) => Promise<{ root: string; branch: string } | null>;
  getThreadsState: () => Promise<ThreadStateSnapshot>;
  addProject: (dir?: string) => Promise<ThreadStateSnapshot>;
  selectProject: (projectId: string) => Promise<ThreadStateSnapshot>;
  removeProject: (projectId: string) => Promise<ThreadStateSnapshot>;
  toggleProjectCollapsed: (projectId: string) => Promise<ThreadStateSnapshot>;
  createThread: (opts?: {
    projectId?: string;
    harness?: HarnessKind;
    useWorktree?: boolean;
    title?: string;
  }) => Promise<ThreadRecord>;
  selectThread: (
    threadId: string,
  ) => Promise<{ thread: ThreadRecord; turns: StoredTurn[]; catalog: SessionCatalog } | null>;
  updateThread: (
    threadId: string,
    patch: {
      title?: string;
      pinned?: boolean;
      lifecycle?: ThreadLifecycle;
      harness?: HarnessKind;
      model?: string;
    },
  ) => Promise<ThreadRecord | null>;
  deleteThread: (threadId: string, removeWorktree?: boolean) => Promise<ThreadStateSnapshot>;
  syncProjectThreads: (projectId?: string | null) => Promise<ThreadStateSnapshot>;
  enableThreadWorktree: (
    threadId: string,
    label?: string,
  ) => Promise<{ ok: boolean; error?: string; thread?: ThreadRecord }>;
  sendThreadPrompt: (opts: {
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
  }) => Promise<ThreadRecord>;
  saveThreadTurns: (threadId: string, turns: StoredTurn[], title?: string) => Promise<ThreadStateSnapshot>;
  getTerminalState: (threadId?: string, cwd?: string) => Promise<TerminalStateSnapshot>;
  runTerminalCommand: (threadId: string | undefined, cwd: string | undefined, command: string) => Promise<TerminalStateSnapshot>;
  stopTerminalCommand: (threadId?: string) => Promise<boolean>;
  clearTerminalOutput: (threadId?: string, cwd?: string) => Promise<TerminalStateSnapshot>;
  onThreadsStateChanged: (cb: (snapshot: ThreadStateSnapshot) => void) => () => void;
  onTerminalEvent: (cb: (ev: TerminalEvent) => void) => () => void;
  captureCheckpoint: (workspaceDir?: string) => Promise<{
    id: string;
    isGit: boolean;
    workspaceDir: string;
    treeSha: string | null;
    headSha: string | null;
    error?: string;
  }>;
  restoreCheckpoint: (
    treeSha: string | null,
    workspaceDir?: string,
  ) => Promise<{ restored: boolean; message: string }>;
  hideWindow: () => Promise<void>;
  applyWindowLayout: (wPreset?: WidthPreset, hPreset?: HeightPreset) => Promise<void>;
  toggleGhostMode: () => Promise<boolean>;
  flashAttention: () => Promise<void>;
  notifyBackground: (title: string, body: string) => Promise<void>;
  getDesktopCapabilities: () => Promise<DesktopCapabilities>;
  previewDesktopActions: (actions: DesktopAction[]) => Promise<void>;
  executeDesktopAction: (
    action: DesktopAction,
    isUserSlashCommand?: boolean,
  ) => Promise<{ ok: boolean; message: string }>;
  panicStopDesktop: () => Promise<void>;
  transcribeAudio: (audioData: {
    data: string;
    mimeType: string;
    language?: string;
    mode?: 'auto' | 'local' | 'cloud';
    localUrl?: string;
    localCommand?: string;
  }) => Promise<{ ok: boolean; text?: string; error?: string; engine?: 'cloud' | 'local' | 'browser' }>;
  detectSpeechBackends?: () => Promise<{ available: boolean; engine: string; target?: string }>;
  getSpeechStatus: () => Promise<SpeechStatus>;
  installSpeechModel: (
    modelId: string,
  ) => Promise<{ ok: boolean; modelPath?: string; engineBinary?: string | null; error?: string }>;
  cancelSpeechInstall: () => Promise<void>;
  selectSpeechModel: (modelId: string) => Promise<SpeechStatus>;
  addSpeechModel: (
    input: CustomSpeechModelInput,
  ) => Promise<{ ok: boolean; model?: SpeechModelEntry; error?: string }>;
  updateSpeechModel: (
    id: string,
    patch: Partial<CustomSpeechModelInput>,
  ) => Promise<{ ok: boolean; model?: SpeechModelEntry; error?: string }>;
  deleteSpeechModel: (modelId: string, removeEntry?: boolean) => Promise<boolean>;
  pickSpeechModelFile: () => Promise<string | null>;
  pickSpeechModelDirectory: () => Promise<string | null>;
  uninstallSpeechRuntime: (engine?: SpeechEngineKind) => Promise<boolean>;
  saveCloudSpeechKey: (
    provider: CloudSpeechProvider,
    apiKey: string,
  ) => Promise<{ ok: boolean; error?: string }>;
  clearCloudSpeechKey: (provider: CloudSpeechProvider) => Promise<boolean>;
  onSpeechInstallProgress: (cb: (progress: SpeechInstallProgress) => void) => () => void;
  openExternal: (url: string) => Promise<void>;
  getAppVersion: () => Promise<string>;
  getUpdateStatus: () => Promise<AppUpdateStatus>;
  checkForUpdates: () => Promise<AppUpdateStatus>;
  downloadUpdate: () => Promise<AppUpdateStatus>;
  installUpdateNow: () => Promise<void>;
  onUpdateStatus: (cb: (status: AppUpdateStatus) => void) => () => void;
  auditCapture: (filename: string) => Promise<void>;
  auditDone: () => Promise<void>;
  onStreamEvent: (cb: (event: StreamEvent) => void) => () => void;
  onFocusComposer: (cb: () => void) => () => void;
  onGhostModeChanged: (cb: (enabled: boolean) => void) => () => void;
  onClipboardCompanion: (cb: (att: ChatAttachment | null) => void) => () => void;
  onDesktopPanic: (cb: () => void) => () => void;
  onSpeechProgress: (cb: (data: { token: string; text: string }) => void) => () => void;
  onWorkspaceChanged: (cb: (workspaceDir: string) => void) => () => void;
  onVisibilityChanged: (cb: (visible: boolean) => void) => () => void;
}

const api: AgentOverlayApi = {
  getSettings: () => ipcRenderer.invoke('app:get-settings'),
  updateSettings: (patch) => ipcRenderer.invoke('app:update-settings', patch),
  inspectHarnesses: () => ipcRenderer.invoke('settings:inspect-harnesses'),
  installHarness: (harness) => ipcRenderer.invoke('settings:install-harness', harness),
  testHarness: (harness) => ipcRenderer.invoke('acp:test-harness', harness),
  clearSessionAllowedTools: () => ipcRenderer.invoke('acp:clear-session-allowed'),
  pickWorkspaceFolder: () => ipcRenderer.invoke('app:pick-workspace'),
  getCatalog: () => ipcRenderer.invoke('acp:get-catalog'),
  switchHarness: (harness) => ipcRenderer.invoke('acp:switch-harness', harness),
  setModel: (modelId) => ipcRenderer.invoke('acp:set-model', modelId),
  setThinkingEffort: (value) => ipcRenderer.invoke('acp:set-effort', value),
  setMode: (modeId) => ipcRenderer.invoke('acp:set-mode', modeId),
  resetSession: () => ipcRenderer.invoke('acp:reset-session'),
  sendPrompt: (prompt, attachments) =>
    ipcRenderer.invoke('acp:send-prompt', prompt, attachments),
  cancelTurn: (threadId) => ipcRenderer.invoke('acp:cancel-turn', threadId),
  respondPermission: (requestId, optionId, threadId) =>
    ipcRenderer.invoke('acp:respond-permission', requestId, optionId, threadId),
  respondElicitation: (requestId, action, content, threadId) =>
    ipcRenderer.invoke('acp:respond-elicitation', requestId, action, content, threadId),
  loadRemoteSession: (sessionId) => ipcRenderer.invoke('sessions:load-remote', sessionId),
  getMentions: (query) => ipcRenderer.invoke('mentions:query', query),
  readClipboardContext: (preferSelection) =>
    ipcRenderer.invoke('context:clipboard', preferSelection),
  readClipboardImageSync: () => ipcRenderer.sendSync('context:clipboard-image-sync'),
  readFilePreview: (filePath) => ipcRenderer.invoke('context:read-file-preview', filePath),
  pickFileToAttach: () => ipcRenderer.invoke('context:pick-file'),
  copyImageToClipboard: (dataUrl) => ipcRenderer.invoke('clipboard:write-image', dataUrl),
  copyTextToClipboard: (text) => ipcRenderer.invoke('clipboard:write-text', text),
  getFilePath: (file) => {
    try {
      return webUtils.getPathForFile(file);
    } catch {
      return '';
    }
  },
  captureScreen: (kind) => ipcRenderer.invoke('capture:screen', kind),
  openMarkupCapture: () => ipcRenderer.invoke('capture:markup'),
  clearAgentMarkup: () => ipcRenderer.invoke('markup:clear-agent'),
  listSessions: () => ipcRenderer.invoke('sessions:list'),
  loadSessionTurns: (id) => ipcRenderer.invoke('sessions:load-turns', id),
  saveSession: (session) => ipcRenderer.invoke('sessions:save', session),
  deleteSession: (id) => ipcRenderer.invoke('sessions:delete', id),
  renameSession: (id, title) => ipcRenderer.invoke('sessions:rename', id, title),
  testMcpTools: () => ipcRenderer.invoke('mcp:test-tools'),
  getGitGlance: (workspaceDir) => ipcRenderer.invoke('git:glance', workspaceDir),
  getGitDiffReport: (workspaceDir, targetFile) =>
    ipcRenderer.invoke('git:diff-report', workspaceDir, targetFile),
  restoreGitFile: (filePath, workspaceDir) =>
    ipcRenderer.invoke('git:restore-file', filePath, workspaceDir),
  commitGitChanges: (cwd, message) => ipcRenderer.invoke('git:commit', cwd, message),
  pushGitBranch: (cwd) => ipcRenderer.invoke('git:push', cwd),
  createGitPullRequest: (cwd, title, body) => ipcRenderer.invoke('git:create-pr', cwd, title, body),
  listGitWorktrees: (dir) => ipcRenderer.invoke('git:list-worktrees', dir),
  isGitRepo: (dir) => ipcRenderer.invoke('git:is-repo', dir),
  getThreadsState: () => ipcRenderer.invoke('threads:get-state'),
  addProject: (dir) => ipcRenderer.invoke('threads:add-project', dir),
  selectProject: (projectId) => ipcRenderer.invoke('threads:select-project', projectId),
  removeProject: (projectId) => ipcRenderer.invoke('threads:remove-project', projectId),
  toggleProjectCollapsed: (projectId) =>
    ipcRenderer.invoke('threads:toggle-project-collapsed', projectId),
  createThread: (opts) => ipcRenderer.invoke('threads:create', opts),
  selectThread: (threadId) => ipcRenderer.invoke('threads:select', threadId),
  updateThread: (threadId, patch) => ipcRenderer.invoke('threads:update', threadId, patch),
  deleteThread: (threadId, removeWorktree) =>
    ipcRenderer.invoke('threads:delete', threadId, removeWorktree),
  syncProjectThreads: (projectId) => ipcRenderer.invoke('threads:sync-project', projectId),
  enableThreadWorktree: (threadId, label) =>
    ipcRenderer.invoke('threads:enable-worktree', threadId, label),
  sendThreadPrompt: (opts) => ipcRenderer.invoke('threads:send-prompt', opts),
  saveThreadTurns: (threadId, turns, title) =>
    ipcRenderer.invoke('threads:save-turns', threadId, turns, title),
  getTerminalState: (threadId, cwd) => ipcRenderer.invoke('terminal:get-state', threadId, cwd),
  runTerminalCommand: (threadId, cwd, command) =>
    ipcRenderer.invoke('terminal:run', threadId, cwd, command),
  stopTerminalCommand: (threadId) => ipcRenderer.invoke('terminal:stop', threadId),
  clearTerminalOutput: (threadId, cwd) => ipcRenderer.invoke('terminal:clear', threadId, cwd),
  onThreadsStateChanged: (cb) => {
    const handler = (_ev: Electron.IpcRendererEvent, snapshot: ThreadStateSnapshot) => cb(snapshot);
    ipcRenderer.on('threads:state-changed', handler);
    return () => ipcRenderer.off('threads:state-changed', handler);
  },
  onTerminalEvent: (cb) => {
    const handler = (_ev: Electron.IpcRendererEvent, ev: TerminalEvent) => cb(ev);
    ipcRenderer.on('terminal:event', handler);
    return () => ipcRenderer.off('terminal:event', handler);
  },
  captureCheckpoint: (workspaceDir) => ipcRenderer.invoke('checkpoint:capture', workspaceDir),
  restoreCheckpoint: (treeSha, workspaceDir) =>
    ipcRenderer.invoke('checkpoint:restore', treeSha, workspaceDir),
  hideWindow: () => ipcRenderer.invoke('window:hide'),
  applyWindowLayout: (wPreset, hPreset) =>
    ipcRenderer.invoke('window:apply-layout', wPreset, hPreset),
  toggleGhostMode: () => ipcRenderer.invoke('window:toggle-ghost'),
  flashAttention: () => ipcRenderer.invoke('window:flash-attention'),
  notifyBackground: (title, body) => ipcRenderer.invoke('window:notify', title, body),
  getDesktopCapabilities: () => ipcRenderer.invoke('desktop:capabilities'),
  previewDesktopActions: (actions) => ipcRenderer.invoke('desktop:preview-actions', actions),
  executeDesktopAction: (action, isUserSlashCommand) =>
    ipcRenderer.invoke('desktop:execute-action', action, isUserSlashCommand),
  panicStopDesktop: () => ipcRenderer.invoke('desktop:panic-stop'),
  transcribeAudio: (audioData) => ipcRenderer.invoke('speech:transcribe-audio', audioData),
  detectSpeechBackends: () => ipcRenderer.invoke('speech:detect-backends'),
  getSpeechStatus: () => ipcRenderer.invoke('speech:status'),
  installSpeechModel: (modelId) => ipcRenderer.invoke('speech:install-model', modelId),
  cancelSpeechInstall: () => ipcRenderer.invoke('speech:cancel-install'),
  selectSpeechModel: (modelId) => ipcRenderer.invoke('speech:select-model', modelId),
  addSpeechModel: (input) => ipcRenderer.invoke('speech:add-model', input),
  updateSpeechModel: (id, patch) => ipcRenderer.invoke('speech:update-model', id, patch),
  deleteSpeechModel: (modelId, removeEntry) =>
    ipcRenderer.invoke('speech:delete-model', modelId, removeEntry),
  pickSpeechModelFile: () => ipcRenderer.invoke('speech:pick-model-file'),
  pickSpeechModelDirectory: () => ipcRenderer.invoke('speech:pick-model-directory'),
  uninstallSpeechRuntime: (engine) => ipcRenderer.invoke('speech:uninstall-runtime', engine),
  saveCloudSpeechKey: (provider, apiKey) =>
    ipcRenderer.invoke('speech:save-cloud-key', provider, apiKey),
  clearCloudSpeechKey: (provider) => ipcRenderer.invoke('speech:clear-cloud-key', provider),
  onSpeechInstallProgress: (cb) => {
    const handler = (_ev: Electron.IpcRendererEvent, progress: SpeechInstallProgress) => cb(progress);
    ipcRenderer.on('speech:install-progress', handler);
    return () => ipcRenderer.off('speech:install-progress', handler);
  },
  openExternal: (url) => ipcRenderer.invoke('app:open-external', url),
  getAppVersion: () => ipcRenderer.invoke('app:get-version'),
  getUpdateStatus: () => ipcRenderer.invoke('updater:get-status'),
  checkForUpdates: () => ipcRenderer.invoke('updater:check'),
  downloadUpdate: () => ipcRenderer.invoke('updater:download'),
  installUpdateNow: () => ipcRenderer.invoke('updater:install'),
  onUpdateStatus: (cb) => {
    const handler = (_ev: Electron.IpcRendererEvent, status: AppUpdateStatus) => cb(status);
    ipcRenderer.on('updater:status', handler);
    return () => ipcRenderer.off('updater:status', handler);
  },
  auditCapture: (filename) => ipcRenderer.invoke('audit:capture', filename),
  auditDone: () => ipcRenderer.invoke('audit:done'),
  onStreamEvent: (cb) => {
    const handler = (_ev: Electron.IpcRendererEvent, event: StreamEvent) => cb(event);
    ipcRenderer.on('acp:stream-event', handler);
    return () => ipcRenderer.off('acp:stream-event', handler);
  },
  onFocusComposer: (cb) => {
    const handler = () => cb();
    ipcRenderer.on('window:focus-composer', handler);
    return () => ipcRenderer.off('window:focus-composer', handler);
  },
  onGhostModeChanged: (cb) => {
    const handler = (_ev: Electron.IpcRendererEvent, enabled: boolean) => cb(enabled);
    ipcRenderer.on('window:ghost-mode', handler);
    return () => ipcRenderer.off('window:ghost-mode', handler);
  },
  onClipboardCompanion: (cb) => {
    const handler = (_ev: Electron.IpcRendererEvent, att: ChatAttachment | null) => cb(att);
    ipcRenderer.on('context:clipboard-companion', handler);
    return () => ipcRenderer.off('context:clipboard-companion', handler);
  },
  onDesktopPanic: (cb) => {
    const handler = () => cb();
    ipcRenderer.on('desktop:panic', handler);
    return () => ipcRenderer.off('desktop:panic', handler);
  },
  onSpeechProgress: (cb) => {
    const handler = (_ev: Electron.IpcRendererEvent, data: { token: string; text: string }) => cb(data);
    ipcRenderer.on('speech:progress', handler);
    return () => ipcRenderer.off('speech:progress', handler);
  },
  onWorkspaceChanged: (cb) => {
    const handler = (_ev: Electron.IpcRendererEvent, dir: string) => cb(dir);
    ipcRenderer.on('app:workspace-changed', handler);
    return () => ipcRenderer.off('app:workspace-changed', handler);
  },
  onVisibilityChanged: (cb) => {
    const handler = (_ev: Electron.IpcRendererEvent, visible: boolean) => cb(visible);
    ipcRenderer.on('window:visibility-changed', handler);
    return () => ipcRenderer.off('window:visibility-changed', handler);
  },
};

const markupBridge = {
  onInit: (
    cb: (payload: {
      mode: 'annotate' | 'region' | 'agent';
      screenshotDataUrl?: string;
      quality?: ScreenshotQuality;
      annotations?: MarkupAnnotation[];
    }) => void,
  ) => {
    const handler = (
      _ev: Electron.IpcRendererEvent,
      payload: {
        mode: 'annotate' | 'region' | 'agent';
        screenshotDataUrl?: string;
        quality?: ScreenshotQuality;
        annotations?: MarkupAnnotation[];
      },
    ) => cb(payload);
    ipcRenderer.on('markup:init', handler);
    return () => ipcRenderer.off('markup:init', handler);
  },
  submitImage: (dataUrl: string, mimeType?: string) =>
    ipcRenderer.send('markup:submit-image', { dataUrl, mimeType }),
  cancel: () => ipcRenderer.send('markup:cancel'),
  setClickThrough: (ignore: boolean) => ipcRenderer.send('markup:set-click-through', ignore),
};

export type MarkupBridgeApi = typeof markupBridge;

contextBridge.exposeInMainWorld('agentOverlay', api);
contextBridge.exposeInMainWorld('markupBridge', markupBridge);
