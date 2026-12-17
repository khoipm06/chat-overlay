export type HarnessKind = 'agy_acp' | 'opencode_acp' | 'codex_acp' | 'claude_acp' | 'pi_acp';

export interface HarnessInfo {
  id: HarnessKind;
  label: string;
  shortLabel: string;
  defaultCommand: string;
  defaultArgs: string[];
  npmPackage?: string;
  standaloneInstaller?: boolean;
}

export const HARNESS_LIST: readonly HarnessInfo[] = [
  {
    id: 'agy_acp',
    label: 'Antigravity (ACP)',
    shortLabel: 'agy acp',
    defaultCommand: 'agy',
    defaultArgs: ['acp'],
  },
  {
    id: 'opencode_acp',
    label: 'OpenCode (ACP)',
    shortLabel: 'opencode acp',
    defaultCommand: 'opencode',
    defaultArgs: ['acp'],
    standaloneInstaller: true,
  },
  {
    id: 'codex_acp',
    label: 'Codex (ACP)',
    shortLabel: 'codex-acp',
    defaultCommand: 'codex-acp',
    defaultArgs: [],
    npmPackage: '@agentclientprotocol/codex-acp',
  },
  {
    id: 'claude_acp',
    label: 'Claude Code (ACP)',
    shortLabel: 'claude-acp',
    defaultCommand: 'claude-agent-acp',
    defaultArgs: [],
    npmPackage: '@agentclientprotocol/claude-agent-acp',
  },
  {
    id: 'pi_acp',
    label: 'Pi (ACP)',
    shortLabel: 'pi-acp',
    defaultCommand: 'pi-acp',
    defaultArgs: [],
    npmPackage: 'pi-acp',
  },
] as const;

export interface ModelOption {
  id: string;
  name: string;
  description?: string;
}

export interface ThinkingOption {
  value: string;
  label: string;
}

export interface ThinkingEffortState {
  configId: string | null;
  supported: boolean;
  currentValue: string;
  options: ThinkingOption[];
}

export interface ModeOption {
  id: string;
  name: string;
  description?: string;
}

export interface SlashCommandEntry {
  name: string;
  description: string;
  isLocal?: boolean;
  template?: string;
}

export type CatalogStatus = 'idle' | 'connecting' | 'warming' | 'ready' | 'error';

export interface SessionCatalog {
  harness: HarnessKind;
  status: CatalogStatus;
  statusMessage: string;
  sessionId: string | null;
  models: ModelOption[];
  currentModel: string;
  thinking: ThinkingEffortState;
  modes: ModeOption[];
  currentMode: string;
  commands: SlashCommandEntry[];
  errorDetail?: string;
}

export interface PermissionOption {
  optionId: string;
  name: string;
  kind?: string;
}

export interface PermissionRequest {
  requestId: string;
  toolTitle: string;
  toolKind?: string;
  detail: string;
  options: PermissionOption[];
}

export interface ElicitationOption {
  const?: unknown;
  value?: unknown;
  title?: string;
  label?: string;
  description?: string;
}

export interface ElicitationProperty {
  type?: string;
  title?: string;
  description?: string;
  enum?: string[];
  oneOf?: ElicitationOption[];
  anyOf?: ElicitationOption[];
  items?: {
    type?: string;
    anyOf?: ElicitationOption[];
    oneOf?: ElicitationOption[];
    enum?: string[];
  };
  minimum?: number;
  maximum?: number;
  default?: unknown;
}

export interface ElicitationSchema {
  type?: string;
  properties?: Record<string, ElicitationProperty>;
  required?: string[];
}

export interface ElicitationRequest {
  requestId: string;
  mode: 'form' | 'url';
  message: string;
  requestedSchema?: ElicitationSchema | null;
  schema?: ElicitationSchema | null;
  toolCallId?: string;
}

export interface ChatAttachment {
  id: string;
  kind: 'file' | 'image' | 'text';
  name: string;
  path?: string;
  mimeType?: string;
  dataUrl?: string;
  content?: string;
}

export interface MarkupAnnotation {
  kind: 'box' | 'arrow';
  x?: number;
  y?: number;
  w?: number;
  h?: number;
  x1?: number;
  y1?: number;
  x2?: number;
  y2?: number;
  label?: string;
  step?: number;
  pulse?: boolean;
}

export interface MentionItem {
  insert: string;
  label: string;
  detail: string;
  isContext: boolean;
  filePath?: string;
}

export type RevertMode = 'workspace_and_chat' | 'chat_only';
export type VerboseOutputMode = 'all' | 'hide_thinking' | 'answer_only';
export type PermissionPolicy = 'ask' | 'auto_read' | 'auto_workspace' | 'yolo';
export type DesktopControlMode = 'off' | 'confirm' | 'preview_auto' | 'auto';
export type SpeechMode = 'auto' | 'local' | 'cloud';
export type SpeechEngineKind = 'whisper_cpp' | 'sherpa_onnx';
export type SherpaModelKind =
  | 'whisper'
  | 'qwen3_asr'
  | 'sense_voice'
  | 'nemo_transducer'
  | 'funasr_nano'
  | 'cohere_transcribe';
export type CloudSpeechProvider = 'gemini' | 'openai' | 'groq' | 'dashscope';
export type BuiltinSpeechModelId =
  | 'tiny-q5_1'
  | 'base-q5_1'
  | 'small-q5_1'
  | 'medium-q5_0'
  | 'large-v3-turbo-q5_0'
  | 'large-v3-turbo-q8_0'
  | 'large-v3-q5_0'
  | 'large-v3'
  | 'sherpa-whisper-tiny'
  | 'sherpa-whisper-base'
  | 'sherpa-whisper-small'
  | 'sherpa-whisper-turbo'
  | 'sherpa-whisper-large-v3'
  | 'sherpa-sense-voice-int8'
  | 'sherpa-parakeet-tdt-0.6b-v3-int8'
  | 'sherpa-funasr-nano-int8'
  | 'sherpa-qwen3-asr-0.6b-int8'
  | 'sherpa-cohere-transcribe-14-lang-int8'
  | 'sherpa-qwen3-asr-1.7b-int8';
export type WhisperModelId = BuiltinSpeechModelId;
export type SpeechModelSource = 'builtin' | 'custom_url' | 'custom_local';
export type FollowUpBehavior = 'queue' | 'steer';

export interface WhisperModelSpec {
  id: BuiltinSpeechModelId;
  engine: SpeechEngineKind;
  sherpaKind?: SherpaModelKind;
  modelFormat?: 'file' | 'archive' | 'hf_repo' | 'directory';
  fileName: string;
  sizeBytes: number;
  url: string;
  hfRepo?: string;
  label: string;
  description: string;
  recommended: boolean;
}

export interface SpeechModelEntry {
  id: string;
  engine: SpeechEngineKind;
  sherpaKind?: SherpaModelKind;
  modelFormat?: 'file' | 'archive' | 'hf_repo' | 'directory';
  label: string;
  description: string;
  fileName: string;
  sizeBytes?: number;
  source: SpeechModelSource;
  url?: string;
  hfRepo?: string;
  localPath?: string;
  installed: boolean;
  resolvedPath: string | null;
  active: boolean;
  recommended?: boolean;
}

export interface CustomSpeechModelInput {
  engine?: SpeechEngineKind;
  sherpaKind?: SherpaModelKind;
  label: string;
  description?: string;
  source: 'custom_url' | 'custom_local';
  url?: string;
  localPath?: string;
}

export interface SpeechRuntimeInfo {
  installed: boolean;
  path: string | null;
}

export interface SpeechStatus {
  hasCloudKey: boolean;
  cloudProviders: {
    gemini: boolean;
    openai: boolean;
    groq: boolean;
    dashscope: boolean;
  };
  hasLocalEngine: boolean;
  hasCustomLocalBackend: boolean;
  hasLocalModel: boolean;
  managedRuntimeInstalled: boolean;
  managedRuntimePath: string | null;
  runtimes: {
    whisperCpp: SpeechRuntimeInfo;
    sherpaOnnx: SpeechRuntimeInfo;
  };
  installedModels: string[];
  activeModelId: string | null;
  activeModelPath: string | null;
  activeEngine: SpeechEngineKind | null;
  engineBinary: string | null;
  catalog: WhisperModelSpec[];
  models: SpeechModelEntry[];
}

export interface McpToolHealthItem {
  tool: string;
  ok: boolean;
  latencyMs: number;
  detail: string;
}

export interface SpeechInstallProgress {
  modelId: string;
  stage: 'installing_engine' | 'downloading_model' | 'verifying' | 'done' | 'error';
  percent: number;
  downloadedBytes?: number;
  totalBytes?: number;
  detail: string;
}

export type DesktopActionKind =
  | 'click'
  | 'double_click'
  | 'right_click'
  | 'move'
  | 'scroll'
  | 'type'
  | 'key'
  | 'os'
  | 'list_windows'
  | 'list_apps'
  | 'active_window'
  | 'screenshot';

export interface DesktopAction {
  id?: string;
  kind: DesktopActionKind;
  x?: number;
  y?: number;
  delta?: number;
  text?: string;
  combo?: string;
  action?: string;
  target?: string;
  value?: number;
  label?: string;
}

export interface DesktopCapabilities {
  platform: string;
  inputDriver: string | null;
  themeControl: boolean;
  audioControl: boolean;
  windowSnap: boolean;
  notes?: string;
}
export type WidthPreset = 'narrow_15' | 'balanced_20' | 'wide_25' | 'custom';
export type HeightPreset = 'compact_72' | 'balanced_78' | 'full' | 'custom';
export type ScreenshotQuality = 'compressed' | 'original';

export type HarnessAcpState = 'unverified' | 'checking' | 'ok' | 'failed';

export interface HarnessDiagnostic {
  id: HarnessKind;
  label: string;
  installed: boolean;
  resolvedPath: string;
  version: string | null;
  viaRunner?: boolean;
  npmPackage?: string;
  standaloneInstaller?: boolean;
}

export type AppUpdateState =
  | 'idle'
  | 'checking'
  | 'available'
  | 'downloading'
  | 'downloaded'
  | 'not-available'
  | 'error';

export interface AppUpdateStatus {
  state: AppUpdateState;
  version?: string;
  percent?: number;
  message?: string;
}

export interface FilePreviewResult {
  ok: boolean;
  name: string;
  resolvedPath: string;
  content: string;
  truncated: boolean;
  totalBytes: number;
  error?: string;
}

export interface GitGlance {
  isRepo: boolean;
  branch: string;
  changedFiles: string[];
  stagedCount: number;
  modifiedCount: number;
  insertions: number;
  deletions: number;
}

export interface GitDiffLine {
  kind: 'ctx' | 'add' | 'del';
  text: string;
}

export interface GitDiffHunk {
  header: string;
  lines: GitDiffLine[];
}

export interface GitFileDiff {
  filePath: string;
  status: 'modified' | 'added' | 'deleted' | 'untracked';
  additions: number;
  deletions: number;
  hunks: GitDiffHunk[];
  truncated?: boolean;
}

export interface GitDiffReport {
  isRepo: boolean;
  branch: string;
  files: GitFileDiff[];
}

export interface AppSettings {
  layoutVersion?: number;
  harness: HarnessKind;
  workspaceDir: string;
  commands: Record<HarnessKind, { command: string; args: string[] }>;
  harnessEnv: Partial<Record<HarnessKind, Record<string, string>>>;
  harnessModels: Partial<Record<HarnessKind, string>>;
  harnessEfforts: Partial<Record<HarnessKind, string>>;
  harnessModes: Partial<Record<HarnessKind, string>>;
  revertMode: RevertMode;
  verboseOutput: VerboseOutputMode;
  mcpComputerUseEnabled: boolean;
  permissionPolicy: PermissionPolicy;
  desktopControlMode: DesktopControlMode;
  autoApprovePermissions: boolean;
  autoApproveDesktopActions: boolean;
  speechMode: SpeechMode;
  speechConfigured?: boolean;
  speechModel?: string;
  speechLanguage: string;
  localSpeechUrl: string;
  localSpeechCommand: string;
  autoSpeakReplies: boolean;
  followUpBehavior: FollowUpBehavior;
  soundCues: boolean;
  flashOnAttention: boolean;
  backgroundNotifications: boolean;
  showGitGlance: boolean;
  screenshotQuality: ScreenshotQuality;
  markupAutoClearSeconds: number;
  pinLiveScreen: boolean;
  autoHideOnBlur: boolean;
  dimOnBlur: boolean;
  opacity: number;
  fontSize: number;
  edge: 'right' | 'left';
  sidebarOpen?: boolean;
  widthPreset: WidthPreset;
  heightPreset: HeightPreset;
  launchAtLogin: boolean;
  idleSleepMinutes: number;
  windowBounds?: {
    x: number;
    y: number;
    width: number;
    height: number;
  };
  shortcut: string;
  backupShortcut: string;
  ghostShortcut: string;
  quickClipboardShortcut: string;
  panicShortcut: string;
}

export interface TurnMetrics {
  inputTokens?: number;
  outputTokens?: number;
  thoughtTokens?: number;
  cachedReadTokens?: number;
  totalTokens?: number;
  contextSize?: number;
  durationMs: number;
}

export type TurnSegment =
  | {
      kind: 'thought';
      id?: string;
      text: string;
      durationMs?: number;
    }
  | {
      kind: 'tool';
      id: string;
      toolId?: string;
      name?: string;
      title?: string;
      args?: string;
      status?: 'running' | 'completed' | 'failed';
      output?: string;
      durationMs?: number;
    }
  | {
      kind: 'text';
      id?: string;
      text: string;
      markdown?: string;
    };

export interface StoredTurn {
  id: string;
  userText: string;
  attachments: ChatAttachment[];
  checkpointBefore?: string | null;
  thinkingText: string;
  thinkingDurationMs: number;
  tools: Array<{
    id: string;
    name: string;
    title?: string;
    args: string;
    status: 'running' | 'completed' | 'failed';
    output: string;
    durationMs?: number;
  }>;
  assistantMarkdown: string;
  segments?: TurnSegment[];
  metrics?: TurnMetrics;
  errorMessage?: string;
}

export interface SavedSession {
  id: string;
  title: string;
  harness: HarnessKind;
  workspaceDir: string;
  updatedAt: number;
  turns: StoredTurn[];
  turnCount?: number;
  isRemote?: boolean;
}

export type StreamPhase =
  | 'connecting'
  | 'warming'
  | 'thinking'
  | 'tool'
  | 'streaming'
  | 'retrying'
  | 'idle';

export type StreamEvent = (
  | { type: 'status'; phase: StreamPhase; label: string }
  | { type: 'catalog'; catalog: SessionCatalog }
  | { type: 'thinking_delta'; text: string; messageId?: string }
  | { type: 'text_delta'; text: string }
  | {
      type: 'tool_start';
      id: string;
      name: string;
      title?: string;
      kind?: string;
      args: string;
    }
  | {
      type: 'tool_update';
      id: string;
      status: 'running' | 'completed' | 'failed';
      title?: string;
      args?: string;
      output?: string;
      durationMs?: number;
    }
  | { type: 'permission_request'; request: PermissionRequest }
  | { type: 'elicitation_request'; request: ElicitationRequest }
  | { type: 'session_title'; title: string }
  | {
      type: 'metrics';
      inputTokens?: number;
      outputTokens?: number;
      thoughtTokens?: number;
      cachedReadTokens?: number;
      totalTokens?: number;
      contextSize?: number;
      durationMs: number;
    }
  | { type: 'desktop_actions'; actions: DesktopAction[] }
  | { type: 'error'; message: string }
  | { type: 'done'; stopReason?: string }
) & { threadId?: string };

export interface ProjectEntry {
  id: string;
  name: string;
  path: string;
  addedAt: number;
  lastUsedAt: number;
  pinned?: boolean;
  collapsed?: boolean;
}

export type ThreadStatus = 'idle' | 'working' | 'waiting_approval' | 'done' | 'error';

export type ThreadLifecycle = 'active' | 'settled';

export interface ThreadWorktreeInfo {
  enabled: boolean;
  branch: string;
  path: string;
  baseBranch?: string;
}

export interface ThreadRecord {
  id: string;
  title: string;
  projectId: string;
  projectPath: string;
  workingDir: string;
  harness: HarnessKind;
  model?: string;
  remoteSessionId?: string | null;
  worktree?: ThreadWorktreeInfo | null;
  pinned: boolean;
  lifecycle: ThreadLifecycle;
  status: ThreadStatus;
  unread: boolean;
  busyStartedAt?: number | null;
  statusLabel?: string;
  updatedAt: number;
  createdAt: number;
  turnCount: number;
  turns?: StoredTurn[];
  isRemote?: boolean;
}

export interface ThreadStateSnapshot {
  projects: ProjectEntry[];
  threads: ThreadRecord[];
  activeProjectId: string | null;
  activeThreadId: string | null;
}

export interface GitActionResult {
  ok: boolean;
  message: string;
  commitSha?: string;
  prUrl?: string;
}

export interface TerminalEvent {
  threadId: string;
  type: 'data' | 'exit' | 'status';
  data?: string;
  exitCode?: number;
  running?: boolean;
  cwd?: string;
}

export interface TerminalStateSnapshot {
  cwd: string;
  running: boolean;
  output: string;
  history: string[];
}
