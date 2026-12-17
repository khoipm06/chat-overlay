import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type {
  AppSettings,
  HarnessDiagnostic,
  HarnessKind,
  SavedSession,
  SessionCatalog,
  StoredTurn,
  VerboseOutputMode,
} from '../shared/types';
import { HARNESS_LIST } from '../shared/types';
import { bundledBinDir, managedBinDir, sanitizeDefaultWorkspaceDir } from './app-paths';
import { installStandaloneOpenCode } from './harness-installer';

const execFileAsync = promisify(execFile);

export function resolveExecutable(configured: string): string {
  const trimmed = configured.trim();
  const isWin = process.platform === 'win32';
  const exts = isWin ? ['', '.exe', '.cmd', '.bat'] : [''];

  const isFile = (candidate: string): boolean => {
    try {
      return fs.statSync(candidate).isFile();
    } catch {
      return false;
    }
  };

  if (path.isAbsolute(trimmed) || trimmed.includes(path.sep)) {
    for (const ext of exts) {
      if (isFile(trimmed + ext)) return trimmed + ext;
    }
    return trimmed;
  }

  const pathDirs = (process.env.PATH ?? '').split(path.delimiter).filter(Boolean);
  const home = os.homedir();
  const bundled = bundledBinDir();
  const extraDirs = [
    ...(bundled ? [bundled] : []),
    managedBinDir(),
    path.join(home, '.local', 'bin'),
    path.join(home, '.opencode', 'bin'),
    path.join(home, '.bun', 'bin'),
    path.join(home, '.cargo', 'bin'),
    path.join(home, '.npm-global', 'bin'),
    path.join(home, '.local', 'share', 'mise', 'shims'),
    '/home/linuxbrew/.linuxbrew/bin',
    '/usr/local/bin',
  ];

  for (const dir of [...extraDirs, ...pathDirs]) {
    for (const ext of exts) {
      const candidate = path.join(dir, trimmed + ext);
      if (isFile(candidate)) return candidate;
    }
  }

  return trimmed;
}

export function defaultWorkspaceDir(): string {
  let cwd = process.cwd();
  try {
    if (fs.existsSync(cwd)) {
      cwd = fs.realpathSync(cwd);
    }
  } catch {}
  // When launched from /app, default to parent directory if present, else sanitized cwd
  if (path.basename(cwd) === 'app') {
    const parent = path.dirname(cwd);
    if (fs.existsSync(parent)) {
      try {
        return sanitizeDefaultWorkspaceDir(fs.realpathSync(parent));
      } catch {
        return sanitizeDefaultWorkspaceDir(parent);
      }
    }
  }
  return sanitizeDefaultWorkspaceDir(cwd);
}

export const CURRENT_LAYOUT_VERSION = 3;

export function defaultSettings(): AppSettings {
  return {
    layoutVersion: CURRENT_LAYOUT_VERSION,
    harness: 'agy_acp',
    workspaceDir: defaultWorkspaceDir(),
    commands: {
      agy_acp: { command: 'agy', args: ['acp'] },
      opencode_acp: { command: 'opencode', args: ['acp'] },
      codex_acp: { command: 'codex-acp', args: [] },
      claude_acp: { command: 'claude-agent-acp', args: [] },
      pi_acp: { command: 'pi-acp', args: [] },
    },
    harnessEnv: {},
    harnessModels: {},
    harnessEfforts: {},
    harnessModes: {},
    revertMode: 'workspace_and_chat',
    verboseOutput: 'all',
    mcpComputerUseEnabled: false,
    permissionPolicy: 'auto_read',
    desktopControlMode: 'confirm',
    autoApprovePermissions: false,
    autoApproveDesktopActions: true,
    speechMode: 'auto',
    speechConfigured: false,
    speechModel: 'large-v3-turbo-q5_0',
    speechLanguage: 'auto',
    localSpeechUrl: '',
    localSpeechCommand: '',
    autoSpeakReplies: false,
    followUpBehavior: 'queue',
    soundCues: true,
    flashOnAttention: true,
    backgroundNotifications: true,
    showGitGlance: true,
    screenshotQuality: 'compressed',
    markupAutoClearSeconds: 12,
    pinLiveScreen: false,
    autoHideOnBlur: false,
    dimOnBlur: false,
    opacity: 1,
    fontSize: 13,
    edge: 'right',
    sidebarOpen: false,
    widthPreset: 'wide_25',
    heightPreset: 'balanced_78',
    launchAtLogin: false,
    idleSleepMinutes: 3,
    shortcut: 'CommandOrControl+Alt+L',
    backupShortcut: 'Super+Shift+L',
    ghostShortcut: 'CommandOrControl+Alt+G',
    quickClipboardShortcut: 'CommandOrControl+Alt+Q',
    panicShortcut: 'CommandOrControl+Alt+X',
  };
}

export function resolveHarnessLaunch(
  settings: AppSettings,
  harness: HarnessKind,
): { binary: string; args: string[]; viaRunner: boolean; meta: (typeof HARNESS_LIST)[number] } {
  const meta = HARNESS_LIST.find((h) => h.id === harness) ?? HARNESS_LIST[0];
  const cmdCfg = settings.commands?.[harness] ?? {
    command: meta.defaultCommand,
    args: [...meta.defaultArgs],
  };
  const directCmd = cmdCfg.command || meta.defaultCommand;
  const resolved = resolveExecutable(directCmd);
  const directArgs = cmdCfg.args.length > 0 ? cmdCfg.args : [...meta.defaultArgs];

  if (fs.existsSync(resolved)) {
    return { binary: resolved, args: directArgs, viaRunner: false, meta };
  }

  if (meta.npmPackage) {
    const npx = resolveExecutable('npx');
    if (fs.existsSync(npx)) {
      return {
        binary: npx,
        args: ['-y', meta.npmPackage, ...directArgs],
        viaRunner: true,
        meta,
      };
    }
    const bunx = resolveExecutable('bunx');
    if (fs.existsSync(bunx)) {
      return {
        binary: bunx,
        args: [meta.npmPackage, ...directArgs],
        viaRunner: true,
        meta,
      };
    }
  }

  return { binary: resolved, args: directArgs, viaRunner: false, meta };
}

export async function installHarnessPackage(
  harness: HarnessKind,
): Promise<{ ok: boolean; message: string }> {
  if (harness === 'opencode_acp') {
    return installStandaloneOpenCode();
  }
  const meta = HARNESS_LIST.find((h) => h.id === harness);
  if (!meta?.npmPackage) {
    return { ok: false, message: 'No installable package configured for this harness.' };
  }
  const bunBin = resolveExecutable('bun');
  const npmBin = resolveExecutable('npm');
  const installer = fs.existsSync(bunBin) ? bunBin : npmBin;
  const installArgs = fs.existsSync(bunBin)
    ? ['add', '-g', meta.npmPackage]
    : ['install', '-g', meta.npmPackage];

  if (!fs.existsSync(installer)) {
    return { ok: false, message: 'Neither npm nor bun was found on PATH.' };
  }

  try {
    await execFileAsync(installer, installArgs, { timeout: 120_000 });
    return { ok: true, message: `Installed ${meta.npmPackage}` };
  } catch (err) {
    return {
      ok: false,
      message: `Install failed: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

export async function inspectHarnesses(settings: AppSettings): Promise<HarnessDiagnostic[]> {
  return Promise.all(
    HARNESS_LIST.map(async (meta) => {
      const cmd = settings.commands?.[meta.id]?.command || meta.defaultCommand;
      const resolvedPath = resolveExecutable(cmd);
      const installed = fs.existsSync(resolvedPath);
      const launch = resolveHarnessLaunch(settings, meta.id);
      let version: string | null = null;
      if (installed) {
        try {
          const { stdout } = await execFileAsync(resolvedPath, ['--version'], { timeout: 2000 });
          version = stdout.trim().split('\n')[0]?.slice(0, 48) || null;
        } catch {
          version = null;
        }
      }
      return {
        id: meta.id,
        label: meta.label,
        installed,
        resolvedPath: installed ? resolvedPath : launch.viaRunner ? `${launch.binary} ${launch.args.join(' ')}` : resolvedPath,
        version,
        viaRunner: !installed && launch.viaRunner,
        npmPackage: meta.npmPackage,
        standaloneInstaller: meta.standaloneInstaller,
      };
    }),
  );
}

export function configDir(): string {
  const base =
    process.env.XDG_CONFIG_HOME ||
    (process.platform === 'win32'
      ? process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming')
      : process.platform === 'darwin'
        ? path.join(os.homedir(), 'Library', 'Application Support')
        : path.join(os.homedir(), '.config'));
  return path.join(base, 'chat-overlay');
}

function legacyConfigDir(): string {
  return path.join(path.dirname(configDir()), 'agent-overlay');
}

function readWithMigration(filename: string): string | null {
  const primary = path.join(configDir(), filename);
  if (fs.existsSync(primary)) {
    return fs.readFileSync(primary, 'utf8');
  }
  const legacy = path.join(legacyConfigDir(), filename);
  if (fs.existsSync(legacy)) {
    return fs.readFileSync(legacy, 'utf8');
  }
  return null;
}

export function settingsFilePath(): string {
  return path.join(configDir(), 'settings.json');
}

export function sessionsFilePath(): string {
  return path.join(configDir(), 'sessions.json');
}

export function sessionsIndexFilePath(): string {
  return path.join(configDir(), 'sessions_index.json');
}

export function sessionsDirPath(): string {
  return path.join(configDir(), 'sessions');
}

function safeSessionFileName(id: string): string {
  return id.replace(/[^A-Za-z0-9._-]/g, '_') || 'session';
}

export function sessionTurnsFilePath(id: string): string {
  return path.join(sessionsDirPath(), `${safeSessionFileName(id)}.json`);
}

export function normalizeWorkspacePath(dir: string | undefined | null): string {
  const raw = (dir || '').trim();
  if (!raw) return '';
  try {
    if (fs.existsSync(raw)) {
      return fs.realpathSync(raw);
    }
  } catch {
    // ignore realpath failures
  }
  return path.resolve(raw);
}

const MAX_INLINE_DATA_URL_CHARS = 48 * 1024;

export function stripLargeTurnBlobs(turns: StoredTurn[]): StoredTurn[] {
  return turns.map((turn) => ({
    ...turn,
    attachments: (turn.attachments || []).map((att) => {
      if (att.dataUrl && att.dataUrl.length > MAX_INLINE_DATA_URL_CHARS) {
        return {
          id: att.id,
          kind: att.kind,
          name: att.name,
          mimeType: att.mimeType,
          path: att.path,
        };
      }
      return att;
    }),
  }));
}

export function writeAtomicJson(target: string, data: unknown): void {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const tmp = `${target}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data), 'utf8');
  fs.renameSync(tmp, target);
}

function writeSessionsIndex(entries: SavedSession[]): void {
  const stripped: SavedSession[] = entries.slice(0, 60).map((s) => ({
    id: s.id,
    title: s.title,
    harness: s.harness,
    workspaceDir: normalizeWorkspacePath(s.workspaceDir),
    updatedAt: s.updatedAt,
    turns: [],
    turnCount: s.turnCount ?? s.turns?.length ?? 0,
    isRemote: s.isRemote,
  }));
  writeAtomicJson(sessionsIndexFilePath(), stripped);
}

function migrateLegacySessionsIfNeeded(): void {
  const idxPath = sessionsIndexFilePath();
  if (fs.existsSync(idxPath)) return;
  const legacyRaw = readWithMigration('sessions.json');
  if (!legacyRaw) return;
  try {
    const parsed = JSON.parse(legacyRaw);
    if (!Array.isArray(parsed)) return;
    const legacy = parsed as SavedSession[];
    for (const s of legacy) {
      if (!s?.id) continue;
      if (Array.isArray(s.turns) && s.turns.length > 0) {
        writeAtomicJson(sessionTurnsFilePath(s.id), stripLargeTurnBlobs(s.turns));
      }
    }
    writeSessionsIndex(legacy);
  } catch {
    // ignore malformed legacy sessions
  }
}

export function loadSettings(): AppSettings {
  const defaults = defaultSettings();
  try {
    const raw = readWithMigration('settings.json');
    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as Partial<AppSettings>;
    const validHarness = HARNESS_LIST.some((h) => h.id === parsed.harness)
      ? (parsed.harness as HarnessKind)
      : defaults.harness;

    const prevLayout = parsed.layoutVersion ?? 1;
    const isLegacyLayout = prevLayout < CURRENT_LAYOUT_VERSION;
    const migratedBounds = isLegacyLayout ? undefined : parsed.windowBounds;
    const widthPreset = isLegacyLayout ? defaults.widthPreset : (parsed.widthPreset ?? defaults.widthPreset);
    const heightPreset = isLegacyLayout ? defaults.heightPreset : (parsed.heightPreset ?? defaults.heightPreset);
    const permissionPolicy =
      parsed.permissionPolicy ??
      (parsed.autoApprovePermissions ? 'yolo' : defaults.permissionPolicy);

    const mergedCommands = {
      ...defaults.commands,
      ...(parsed.commands ?? {}),
    };

    let workspaceDir = parsed.workspaceDir ?? defaults.workspaceDir;
    try {
      if (workspaceDir && fs.existsSync(workspaceDir)) {
        workspaceDir = fs.realpathSync(workspaceDir);
      }
    } catch {}

    // Migrate legacy default `pi acp` (unsupported in modern `pi` CLI) to the `pi-acp` adapter
    if (
      mergedCommands.pi_acp?.command === 'pi' &&
      mergedCommands.pi_acp.args?.length === 1 &&
      mergedCommands.pi_acp.args[0] === 'acp'
    ) {
      mergedCommands.pi_acp = { command: 'pi-acp', args: [] };
    }

    return {
      ...defaults,
      ...parsed,
      layoutVersion: CURRENT_LAYOUT_VERSION,
      widthPreset,
      heightPreset,
      windowBounds: migratedBounds,
      verboseOutput:
        parsed.verboseOutput && ['all', 'hide_thinking', 'answer_only'].includes(parsed.verboseOutput)
          ? (parsed.verboseOutput as VerboseOutputMode)
          : defaults.verboseOutput,
      mcpComputerUseEnabled:
        typeof parsed.mcpComputerUseEnabled === 'boolean'
          ? parsed.mcpComputerUseEnabled
          : defaults.mcpComputerUseEnabled,
      permissionPolicy,
      autoApproveDesktopActions: parsed.autoApproveDesktopActions ?? defaults.autoApproveDesktopActions,
      speechMode: (parsed.speechMode && ['auto', 'local', 'cloud'].includes(parsed.speechMode)
        ? (parsed.speechMode as AppSettings['speechMode'])
        : defaults.speechMode),
      speechConfigured: parsed.speechConfigured ?? defaults.speechConfigured,
      speechModel:
        typeof parsed.speechModel === 'string' && parsed.speechModel.trim()
          ? parsed.speechModel.trim()
          : defaults.speechModel,
      speechLanguage: parsed.speechLanguage ?? defaults.speechLanguage,
      localSpeechUrl:
        typeof parsed.localSpeechUrl === 'string'
          ? parsed.localSpeechUrl
          : defaults.localSpeechUrl,
      localSpeechCommand:
        typeof parsed.localSpeechCommand === 'string'
          ? parsed.localSpeechCommand
          : defaults.localSpeechCommand,
      autoSpeakReplies: parsed.autoSpeakReplies ?? defaults.autoSpeakReplies,
      harness: validHarness,
      commands: mergedCommands,
      harnessEnv: { ...(parsed.harnessEnv ?? {}) },
      harnessModels: { ...(parsed.harnessModels ?? {}) },
      harnessEfforts: { ...(parsed.harnessEfforts ?? {}) },
      harnessModes: { ...(parsed.harnessModes ?? {}) },
      workspaceDir,
    };
  } catch {
    return defaults;
  }
}

export function saveSettings(settings: AppSettings): void {
  fs.mkdirSync(configDir(), { recursive: true });
  fs.writeFileSync(settingsFilePath(), JSON.stringify(settings, null, 2), 'utf8');
}

export function loadSessionTurns(sessionId: string): StoredTurn[] {
  if (!sessionId) return [];
  migrateLegacySessionsIfNeeded();
  try {
    const p = sessionTurnsFilePath(sessionId);
    if (fs.existsSync(p)) {
      const parsed = JSON.parse(fs.readFileSync(p, 'utf8'));
      if (Array.isArray(parsed)) return parsed as StoredTurn[];
    }
  } catch {
    // ignore read error
  }
  return [];
}

export function loadSessions(workspaceDir?: string, harness?: HarnessKind): SavedSession[] {
  migrateLegacySessionsIfNeeded();
  try {
    const idxPath = sessionsIndexFilePath();
    if (!fs.existsSync(idxPath)) return [];
    const parsed = JSON.parse(fs.readFileSync(idxPath, 'utf8'));
    if (!Array.isArray(parsed)) return [];
    const targetWs = workspaceDir ? normalizeWorkspacePath(workspaceDir) : '';
    return (parsed as SavedSession[])
      .map((s) => ({
        ...s,
        workspaceDir: normalizeWorkspacePath(s.workspaceDir),
        turns: Array.isArray(s.turns) ? s.turns : [],
        turnCount: s.turnCount ?? s.turns?.length ?? 0,
      }))
      .filter((s) => {
        if (targetWs && s.workspaceDir !== targetWs) return false;
        if (harness && s.harness !== harness) return false;
        return true;
      });
  } catch {
    return [];
  }
}

export function saveSessionRecord(session: SavedSession): SavedSession[] {
  migrateLegacySessionsIfNeeded();
  unmarkDeletedSessionId(session.id);
  const normalizedWs = normalizeWorkspacePath(session.workspaceDir);
  const turns = Array.isArray(session.turns) ? stripLargeTurnBlobs(session.turns) : [];
  if (turns.length > 0) {
    writeAtomicJson(sessionTurnsFilePath(session.id), turns);
  }
  const indexEntry: SavedSession = {
    ...session,
    workspaceDir: normalizedWs,
    turns: [],
    turnCount: session.turnCount ?? turns.length,
  };
  const existing = loadSessions().filter((s) => s.id !== session.id);
  const next = [indexEntry, ...existing].slice(0, 60);
  writeSessionsIndex(next);
  return next;
}

export function pruneMissingRemoteSessions(
  harness: HarnessKind,
  workspaceDir: string,
  activeRemoteIds: Set<string>,
): void {
  migrateLegacySessionsIfNeeded();
  const targetWs = normalizeWorkspacePath(workspaceDir);
  const all = loadSessions();
  const kept: SavedSession[] = [];
  let changed = false;
  for (const s of all) {
    const sameScope = s.harness === harness && s.workspaceDir === targetWs;
    if (sameScope && !activeRemoteIds.has(s.id)) {
      changed = true;
      try {
        fs.rmSync(sessionTurnsFilePath(s.id), { force: true });
      } catch {}
      continue;
    }
    kept.push(s);
  }
  if (changed) {
    writeSessionsIndex(kept);
  }
}

export function deletedSessionsFilePath(): string {
  return path.join(configDir(), 'deleted_sessions.json');
}

export function loadDeletedSessionIds(): Set<string> {
  try {
    const raw = readWithMigration('deleted_sessions.json');
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? new Set(parsed.map(String)) : new Set();
  } catch {
    return new Set();
  }
}

export function recordDeletedSessionId(sessionId: string): void {
  try {
    const set = loadDeletedSessionIds();
    set.add(sessionId);
    fs.mkdirSync(configDir(), { recursive: true });
    const arr = Array.from(set).slice(-300);
    fs.writeFileSync(deletedSessionsFilePath(), JSON.stringify(arr, null, 2), 'utf8');
  } catch {
    // ignore
  }
}

export function unmarkDeletedSessionId(sessionId: string): void {
  try {
    const set = loadDeletedSessionIds();
    if (set.delete(sessionId)) {
      fs.mkdirSync(configDir(), { recursive: true });
      fs.writeFileSync(deletedSessionsFilePath(), JSON.stringify(Array.from(set), null, 2), 'utf8');
    }
  } catch {
    // ignore
  }
}

export function linuxAutostartFilePath(autostartDir?: string): string {
  const base =
    autostartDir ||
    path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'autostart');
  return path.join(base, 'chat-overlay.desktop');
}

export function syncLinuxAutostartDesktopFile(
  enabled: boolean,
  execLine: string,
  autostartDir?: string,
): void {
  const target = linuxAutostartFilePath(autostartDir);
  if (!enabled) {
    if (fs.existsSync(target)) {
      fs.rmSync(target, { force: true });
    }
    return;
  }
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const content = [
    '[Desktop Entry]',
    'Type=Application',
    'Version=1.0',
    'Name=Chat Overlay',
    'Comment=Universal cross-platform ACP coding and screen assistant overlay',
    `Exec=${execLine}`,
    'Icon=chat-overlay',
    'Terminal=false',
    'X-GNOME-Autostart-enabled=true',
    'X-KDE-DBUS-Restricted-Interfaces=org.kde.KWin.ScreenShot2',
    'StartupNotify=false',
    '',
  ].join('\n');
  fs.writeFileSync(target, content, 'utf8');
}

export function deleteSessionRecord(sessionId: string): SavedSession[] {
  migrateLegacySessionsIfNeeded();
  recordDeletedSessionId(sessionId);
  try {
    fs.rmSync(sessionTurnsFilePath(sessionId), { force: true });
  } catch {
    // ignore
  }
  const next = loadSessions().filter((s) => s.id !== sessionId);
  writeSessionsIndex(next);
  return next;
}

export function renameSessionRecord(sessionId: string, newTitle: string): SavedSession[] {
  migrateLegacySessionsIfNeeded();
  const clean = newTitle.trim();
  if (!clean) return loadSessions();
  saveSessionTitleOverride(sessionId, clean);
  const sessions = loadSessions();
  let changed = false;
  const next = sessions.map((s) => {
    if (s.id === sessionId) {
      changed = true;
      return { ...s, title: clean };
    }
    return s;
  });
  if (changed) {
    writeSessionsIndex(next);
  }
  return next;
}

export function sessionTitleOverridesFilePath(): string {
  return path.join(configDir(), 'session_titles.json');
}

export function loadSessionTitleOverrides(): Record<string, string> {
  try {
    const raw = readWithMigration('session_titles.json');
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, string>) : {};
  } catch {
    return {};
  }
}

export function saveSessionTitleOverride(sessionId: string, title: string): void {
  try {
    const map = loadSessionTitleOverrides();
    map[sessionId] = title.trim();
    fs.mkdirSync(configDir(), { recursive: true });
    fs.writeFileSync(sessionTitleOverridesFilePath(), JSON.stringify(map, null, 2), 'utf8');
  } catch {
    // ignore
  }
}

export function catalogCacheFilePath(): string {
  return path.join(configDir(), 'catalog_cache.json');
}

export function loadCachedCatalog(harness: HarnessKind): Partial<SessionCatalog> | null {
  try {
    const raw = readWithMigration('catalog_cache.json');
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Record<string, Partial<SessionCatalog>>;
    const entry = parsed?.[harness];
    if (entry && Array.isArray(entry.models) && entry.models.length > 0) {
      return entry;
    }
    return null;
  } catch {
    return null;
  }
}

export function saveCachedCatalog(harness: HarnessKind, catalog: SessionCatalog): void {
  try {
    if (!catalog.models || catalog.models.length === 0) return;
    let map: Record<string, Partial<SessionCatalog>> = {};
    try {
      const raw = readWithMigration('catalog_cache.json');
      if (raw) map = JSON.parse(raw);
    } catch {
      map = {};
    }
    map[harness] = {
      models: catalog.models,
      currentModel: catalog.currentModel,
      thinking: catalog.thinking,
      modes: catalog.modes,
      currentMode: catalog.currentMode,
      commands: catalog.commands,
    };
    fs.mkdirSync(configDir(), { recursive: true });
    fs.writeFileSync(catalogCacheFilePath(), JSON.stringify(map, null, 2), 'utf8');
  } catch {
    // ignore
  }
}
