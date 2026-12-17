import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  globalShortcut,
  ipcMain,
  Menu,
  nativeImage,
  Notification,
  screen,
  session,
  shell,
  Tray,
} from 'electron';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type {
  AppSettings,
  ChatAttachment,
  CloudSpeechProvider,
  CustomSpeechModelInput,
  DesktopAction,
  FilePreviewResult,
  HarnessKind,
  HeightPreset,
  MarkupAnnotation,
  McpToolHealthItem,
  SavedSession,
  SpeechEngineKind,
  StreamEvent,
  TerminalEvent,
  ThreadLifecycle,
  ThreadRecord,
  ThreadStateSnapshot,
  WidthPreset,
} from '../shared/types';
import { resolveComputerUseMcpPath, testHarnessConnection } from './acp-client';
import { captureScreenDataUrl, captureScreenNativeImage, encodeNativeImage, type CaptureKind } from './capture';
import { startComputerUseBridge, type ComputerUseBridgeHandle } from './computer-use-bridge';
import { resolveLinuxLaunchExecutable, syncLinuxAppImageDesktopEntry } from './desktop-integration';
import { checkForUpdates, downloadUpdate, getUpdateStatus, initAutoUpdater, installUpdateNow } from './updater';
import {
  captureWorkspaceCheckpoint,
  getGitDiffReport,
  getGitGlance,
  restoreGitFile,
  restoreWorkspaceCheckpoint,
} from './checkpoint';
import { detectDesktopCapabilities, executeDesktopAction } from './desktop-actions';
import { indexWorkspaceFiles, matchMentionItems } from './mentions';
import { TerminalManager } from './terminal-manager';
import { ThreadManager } from './thread-manager';
import {
  commitWorkspaceChanges,
  createGithubPullRequest,
  getRepoRootAndBranch,
  listGitWorktrees,
  pushWorkspaceBranch,
} from './worktree-manager';
import {
  deleteSessionRecord,
  inspectHarnesses,
  installHarnessPackage,
  loadDeletedSessionIds,
  loadSessions,
  loadSessionTitleOverrides,
  loadSessionTurns,
  loadSettings,
  normalizeWorkspacePath,
  pruneMissingRemoteSessions,
  renameSessionRecord,
  resolveExecutable,
  saveSessionRecord,
  saveSettings,
  syncLinuxAutostartDesktopFile,
} from './settings';
import {
  clearCloudSpeechKey,
  detectLocalSpeechBackend,
  saveCloudSpeechKey,
  transcribeAudio,
} from './speech';
import {
  addCustomSpeechModel,
  cancelLocalWhisperInstall,
  deleteLocalWhisperModel,
  getSpeechStatus,
  installLocalWhisper,
  shutdownManagedWhisperServer,
  uninstallLocalWhisperRuntime,
  updateCustomSpeechModel,
} from './speech-manager';

let mainWindow: BrowserWindow | null = null;
let markupWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let settings: AppSettings = loadSettings();
let workspaceFileCache: string[] = [];
let cacheWorkspaceDir = '';
let threadManager: ThreadManager;
let terminalManager: TerminalManager;
let computerUseBridge: ComputerUseBridgeHandle | null = null;
let ipcSocketServer: net.Server | null = null;
let markupAutoClearTimer: NodeJS.Timeout | null = null;
let idleSleepTimer: NodeJS.Timeout | null = null;
let ghostMode = false;
let quitting = false;
let interactiveCaptureActive = false;

const START_HIDDEN = process.argv.includes('--daemon');
const AUDIT_ARG = process.argv.find((a) => a.startsWith('--audit-dir='));
const AUDIT_DIR = AUDIT_ARG ? AUDIT_ARG.slice('--audit-dir='.length) : null;

function sendStreamEvent(ev: StreamEvent): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('acp:stream-event', ev);
  }
}

function sendThreadsStateChanged(snapshot: ThreadStateSnapshot): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('threads:state-changed', snapshot);
  }
}

function sendTerminalEvent(ev: TerminalEvent): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('terminal:event', ev);
  }
}

function getTrayIconPath(): string | null {
  const candidates = [
    path.join(__dirname, '../../resources/icons/tray.png'),
    path.join(__dirname, '../resources/icons/tray.png'),
    path.join(app.getAppPath(), 'resources/icons/tray.png'),
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return null;
}

function getAppIconPath(): string | null {
  const candidates = [
    path.join(__dirname, '../../resources/icons/icon.png'),
    path.join(__dirname, '../resources/icons/icon.png'),
    path.join(app.getAppPath(), 'resources/icons/icon.png'),
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return null;
}

function createTrayIcon(): Electron.NativeImage {
  const iconPath = getTrayIconPath();
  if (iconPath) {
    const img = nativeImage.createFromPath(iconPath);
    if (!img.isEmpty()) return img;
  }
  // Fallback 16x16 minimal crisp dark badge PNG (encoded dynamically via minimal SVG data URL)
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 24 24">
    <rect x="2" y="2" width="20" height="20" rx="5" fill="#18181b" stroke="#0078d4" stroke-width="1.6"/>
    <path d="M8 9l4 3-4 3m5 0h3" stroke="#e4e4e7" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" fill="none"/>
  </svg>`;
  return nativeImage.createFromDataURL(
    `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`,
  );
}

function presetRatio(preset: WidthPreset): number {
  switch (preset) {
    case 'narrow_15':
      return 0.15;
    case 'balanced_20':
      return 0.2;
    case 'wide_25':
      return 0.25;
    default:
      return 0.25;
  }
}

function heightRatio(preset: HeightPreset): number {
  switch (preset) {
    case 'compact_72':
      return 0.72;
    case 'balanced_78':
      return 0.78;
    case 'full':
      return 1;
    default:
      return 0.78;
  }
}

function computePresetBounds(
  wPreset: WidthPreset = settings.widthPreset,
  hPreset: HeightPreset = settings.heightPreset,
): {
  x: number;
  y: number;
  width: number;
  height: number;
} {
  const display = screen.getPrimaryDisplay();
  const wa = display.workArea;
  const edgeGap = 12;
  const minW = wPreset === 'narrow_15' ? 264 : 300;
  const width = Math.max(
    minW,
    Math.min(Math.round(wa.width * 0.45), Math.round(wa.width * presetRatio(wPreset))),
  );
  const height =
    hPreset === 'full'
      ? Math.max(480, wa.height - 16)
      : Math.max(440, Math.round(wa.height * heightRatio(hPreset)));
  const x =
    settings.edge === 'left' ? wa.x + edgeGap : wa.x + wa.width - width - edgeGap;
  const y =
    hPreset === 'full'
      ? wa.y + 8
      : wa.y + Math.round((wa.height - height) / 2);
  return { x, y, width, height };
}

function computeDefaultBounds(): { x: number; y: number; width: number; height: number } {
  const wCustom = settings.widthPreset === 'custom';
  const hCustom = settings.heightPreset === 'custom';
  if ((!wCustom && !hCustom) || !settings.windowBounds) {
    return computePresetBounds(settings.widthPreset, settings.heightPreset);
  }
  return settings.windowBounds;
}

function applyWindowLayout(wPreset?: WidthPreset, hPreset?: HeightPreset): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const wp = wPreset && wPreset !== 'custom' ? wPreset : settings.widthPreset;
  const hp = hPreset && hPreset !== 'custom' ? hPreset : settings.heightPreset;
  const b = computePresetBounds(wp, hp);
  mainWindow.setBounds(b);
  mainWindow.setOpacity(Math.min(1, Math.max(0.5, settings.opacity ?? 1)));
}

function clearIdleSleepTimer(): void {
  if (idleSleepTimer) {
    clearTimeout(idleSleepTimer);
    idleSleepTimer = null;
  }
}

function scheduleIdleSleep(): void {
  clearIdleSleepTimer();
  const mins = settings.idleSleepMinutes ?? 0;
  if (mins <= 0 || AUDIT_DIR || !threadManager) return;
  idleSleepTimer = setTimeout(() => {
    threadManager.sleepAllIdleControllers();
  }, mins * 60_000);
}

function wakeAcpIfSleeping(): void {
  clearIdleSleepTimer();
  if (!threadManager) return;
  const cat = threadManager.getActiveCatalog(settings);
  if (cat.status === 'idle' && !cat.sessionId) {
    void threadManager.warmupActive(settings);
  }
}

function applyLaunchAtLoginSetting(enabled: boolean): void {
  if (AUDIT_DIR) return;
  if (process.platform === 'linux') {
    let execLine: string;
    if (process.env.APPIMAGE) {
      execLine = `"${process.env.APPIMAGE}" --daemon`;
    } else if (app.isPackaged) {
      execLine = `"${process.execPath}" --daemon`;
    } else {
      const localLauncher = path.join(os.homedir(), '.local', 'bin', 'chat-overlay');
      execLine = fs.existsSync(localLauncher)
        ? `${localLauncher} --daemon`
        : `"${process.execPath}" "${app.getAppPath()}" --daemon`;
    }
    syncLinuxAutostartDesktopFile(enabled, execLine);
    return;
  }
  app.setLoginItemSettings({
    openAtLogin: enabled,
    args: ['--daemon'],
  });
}

function readClipboardAttachment(preferSelection = false): ChatAttachment | null {
  if (preferSelection && process.platform === 'linux') {
    const sel = clipboard.readText('selection').trim();
    if (sel) {
      return {
        id: `att_${Date.now()}`,
        kind: 'text',
        name: 'selection.txt',
        content: sel,
      };
    }
  }
  const img = clipboard.readImage();
  if (!img.isEmpty()) {
    const encoded = encodeNativeImage(img, settings.screenshotQuality);
    return {
      id: `att_${Date.now()}`,
      kind: 'image',
      name: `clipboard-${Date.now()}.${encoded.mimeType === 'image/png' ? 'png' : 'jpg'}`,
      mimeType: encoded.mimeType,
      dataUrl: encoded.dataUrl,
    };
  }
  const text = clipboard.readText().trim();
  if (text) {
    return {
      id: `att_${Date.now()}`,
      kind: 'text',
      name: 'clipboard.txt',
      content: text,
    };
  }
  if (!preferSelection && process.platform === 'linux') {
    const sel = clipboard.readText('selection').trim();
    if (sel) {
      return {
        id: `att_${Date.now()}`,
        kind: 'text',
        name: 'selection.txt',
        content: sel,
      };
    }
  }
  return null;
}

function triggerClipboardCompanion(): void {
  const att = readClipboardAttachment(true);
  showAndFocusOverlay();
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const send = () => mainWindow?.webContents.send('context:clipboard-companion', att);
  if (mainWindow.webContents.isLoading()) {
    mainWindow.webContents.once('did-finish-load', send);
  } else {
    send();
  }
}

function setGhostMode(enabled: boolean): void {
  ghostMode = enabled;
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.setIgnoreMouseEvents(ghostMode, { forward: true });
  mainWindow.setOpacity(ghostMode ? 0.7 : Math.min(1, Math.max(0.5, settings.opacity ?? 1)));
  mainWindow.webContents.send('window:ghost-mode', ghostMode);
}

function createMainWindow(): void {
  const bounds = computeDefaultBounds();
  const appIconPath = getAppIconPath();
  mainWindow = new BrowserWindow({
    x: bounds.x,
    y: bounds.y,
    width: bounds.width,
    height: bounds.height,
    minWidth: 250,
    minHeight: 420,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    alwaysOnTop: true,
    resizable: true,
    show: !START_HIDDEN,
    title: 'Chat Overlay',
    icon: appIconPath ? nativeImage.createFromPath(appIconPath) : undefined,
    webPreferences: {
      preload: path.join(__dirname, '../preload/preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      backgroundThrottling: true,
    },
  });

  mainWindow.webContents.on('did-finish-load', () => {
    const visible = Boolean(mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible());
    mainWindow?.webContents.send('window:visibility-changed', visible);
    if (!visible) {
      mainWindow?.webContents.setBackgroundThrottling(true);
    }
  });

  mainWindow.setOpacity(Math.min(1, Math.max(0.5, settings.opacity ?? 1)));
  mainWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  mainWindow.loadFile(path.join(__dirname, '../renderer/index.html'), {
    query: AUDIT_DIR ? { audit: '1' } : undefined,
  });

  if (AUDIT_DIR) {
    mainWindow.webContents.on('console-message', (_e, level, msg) => {
      if (level >= 2) {
        console.error(`[renderer-console level=${level}] ${msg}`);
      }
    });
  }

  const saveBounds = () => {
    if (AUDIT_DIR || !mainWindow || mainWindow.isDestroyed()) return;
    const b = mainWindow.getBounds();
    settings = { ...settings, windowBounds: b };
    saveSettings(settings);
  };
  mainWindow.on('moved', saveBounds);
  mainWindow.on('resized', saveBounds);

  mainWindow.on('show', () => {
    mainWindow?.webContents.setBackgroundThrottling(false);
    mainWindow?.webContents.send('window:visibility-changed', true);
    wakeAcpIfSleeping();
  });

  mainWindow.on('hide', () => {
    mainWindow?.webContents.setBackgroundThrottling(true);
    mainWindow?.webContents.send('window:visibility-changed', false);
    shutdownManagedWhisperServer();
    scheduleIdleSleep();
  });

  mainWindow.on('focus', () => {
    if (!ghostMode && mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.setOpacity(Math.min(1, Math.max(0.5, settings.opacity ?? 1)));
    }
  });

  mainWindow.on('blur', () => {
    if (interactiveCaptureActive) return;
    if (mainWindow && !mainWindow.isDestroyed() && !markupWindow) {
      if (settings.autoHideOnBlur) {
        mainWindow.hide();
      } else if (settings.dimOnBlur && !ghostMode) {
        mainWindow.setOpacity(Math.max(0.65, (settings.opacity ?? 1) * 0.85));
      }
    }
  });

  mainWindow.on('close', (e) => {
    if (!quitting) {
      e.preventDefault();
      mainWindow?.hide();
    }
  });
}

function showAndFocusOverlay(): void {
  const created = !mainWindow || mainWindow.isDestroyed();
  if (created) {
    createMainWindow();
    void refreshWorkspaceMentions();
    void threadManager.warmupActive(settings);
  }
  if (!mainWindow) return;
  mainWindow.show();
  mainWindow.focus();
  wakeAcpIfSleeping();
  mainWindow.webContents.send('window:focus-composer');
}

function toggleOverlay(): void {
  if (!mainWindow || mainWindow.isDestroyed()) {
    showAndFocusOverlay();
    return;
  }
  if (mainWindow.isVisible() && mainWindow.isFocused()) {
    mainWindow.hide();
  } else {
    showAndFocusOverlay();
  }
}

function registerShortcuts(): void {
  globalShortcut.unregisterAll();
  for (const accel of [settings.shortcut, settings.backupShortcut]) {
    if (!accel) continue;
    try {
      globalShortcut.register(accel, () => toggleOverlay());
    } catch {
      // Wayland compositors may restrict global grabs; CLI / tray toggle still works
    }
  }
  if (settings.ghostShortcut) {
    try {
      globalShortcut.register(settings.ghostShortcut, () => setGhostMode(!ghostMode));
    } catch {
      // Optional on compositor
    }
  }
  if (settings.quickClipboardShortcut) {
    try {
      globalShortcut.register(settings.quickClipboardShortcut, () => triggerClipboardCompanion());
    } catch {
      // Optional on compositor
    }
  }
  if (settings.panicShortcut) {
    try {
      globalShortcut.register(settings.panicShortcut, () => {
        closeMarkupWindow();
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('desktop:panic');
        }
      });
    } catch {
      // Optional on compositor
    }
  }
}

function setupUnixToggleSocket(): void {
  if (process.platform === 'win32') return;
  const runtimeDir = process.env.XDG_RUNTIME_DIR || os.tmpdir();
  const sockPath = path.join(runtimeDir, 'chat-overlay.sock');
  try {
    fs.unlinkSync(sockPath);
  } catch {
    // ignore missing socket
  }
  ipcSocketServer = net.createServer((conn) => {
    conn.on('data', (buf) => {
      const cmd = buf.toString('utf8').trim();
      if (cmd === 'show') {
        showAndFocusOverlay();
      } else if (cmd === 'hide') {
        mainWindow?.hide();
      } else if (cmd === 'clipboard') {
        triggerClipboardCompanion();
      } else {
        toggleOverlay();
      }
      conn.end('ok\n');
    });
  });
  ipcSocketServer.listen(sockPath);
}

function closeMarkupWindow(): void {
  if (markupAutoClearTimer) {
    clearTimeout(markupAutoClearTimer);
    markupAutoClearTimer = null;
  }
  if (markupWindow && !markupWindow.isDestroyed()) {
    markupWindow.close();
  }
  markupWindow = null;
}

function openAgentMarkupOverlay(annotations: MarkupAnnotation[]): void {
  closeMarkupWindow();
  const display = screen.getPrimaryDisplay();
  const { x, y, width, height } = display.bounds;

  markupWindow = new BrowserWindow({
    x,
    y,
    width,
    height,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    alwaysOnTop: true,
    hasShadow: false,
    focusable: false,
    skipTaskbar: true,
    webPreferences: {
      preload: path.join(__dirname, '../preload/preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  markupWindow.setIgnoreMouseEvents(true, { forward: true });
  markupWindow.loadFile(path.join(__dirname, '../renderer/markup.html'));
  markupWindow.webContents.once('did-finish-load', () => {
    markupWindow?.webContents.send('markup:init', {
      mode: 'agent',
      annotations,
    });
  });

  if (settings.markupAutoClearSeconds > 0) {
    markupAutoClearTimer = setTimeout(() => {
      closeMarkupWindow();
    }, settings.markupAutoClearSeconds * 1000);
  }
}

async function openInteractiveScreenOverlay(
  overlayMode: 'annotate' | 'region',
): Promise<ChatAttachment | null> {
  interactiveCaptureActive = true;
  const wasVisible = Boolean(mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible());
  if (wasVisible && mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.setOpacity(0);
    await new Promise((r) => setTimeout(r, 45));
    mainWindow.hide();
    await new Promise((r) => setTimeout(r, 30));
  }

  let shot: { dataUrl: string; mimeType: string; name: string };
  try {
    // Capture fullscreen directly without calling captureScreenDataUrl's auto-show so overlay doesn't flash twice
    shot = await captureScreenDataUrl('fullscreen', null, settings.screenshotQuality, settings.opacity ?? 1);
  } catch (err) {
    interactiveCaptureActive = false;
    if (wasVisible && mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.setOpacity(0);
      mainWindow.show();
      mainWindow.setOpacity(Math.min(1, Math.max(0.5, settings.opacity ?? 1)));
      mainWindow.focus();
    }
    throw err;
  }

  closeMarkupWindow();
  const display = screen.getPrimaryDisplay();
  const { x, y, width, height } = display.bounds;

  return new Promise((resolve) => {
    let settled = false;
    const finish = (att: ChatAttachment | null) => {
      if (settled) return;
      settled = true;
      ipcMain.removeListener('markup:submit-image', onSubmit);
      ipcMain.removeListener('markup:cancel', onCancel);
      closeMarkupWindow();
      if (wasVisible && mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.setOpacity(0);
        mainWindow.show();
        mainWindow.setOpacity(Math.min(1, Math.max(0.5, settings.opacity ?? 1)));
        mainWindow.focus();
      }
      setTimeout(() => {
        interactiveCaptureActive = false;
      }, 120);
      resolve(att);
    };

    const onSubmit = (
      _ev: Electron.IpcMainEvent,
      payload: string | { dataUrl: string; mimeType?: string },
    ) => {
      const dataUrl = typeof payload === 'string' ? payload : payload.dataUrl;
      const mimeType =
        (typeof payload === 'string' ? undefined : payload.mimeType) || 'image/jpeg';
      const ext = mimeType === 'image/png' ? 'png' : 'jpg';
      const prefix = overlayMode === 'region' ? 'region' : 'markup';
      finish({
        id: `att_${Date.now()}`,
        kind: 'image',
        name: `${prefix}-${Date.now()}.${ext}`,
        mimeType,
        dataUrl,
      });
    };

    const onCancel = () => finish(null);

    ipcMain.once('markup:submit-image', onSubmit);
    ipcMain.once('markup:cancel', onCancel);

    markupWindow = new BrowserWindow({
      x,
      y,
      width,
      height,
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      alwaysOnTop: true,
      skipTaskbar: true,
      webPreferences: {
        preload: path.join(__dirname, '../preload/preload.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
      },
    });

    markupWindow.on('closed', () => finish(null));
    markupWindow.loadFile(path.join(__dirname, '../renderer/markup.html'));
    markupWindow.webContents.once('did-finish-load', () => {
      markupWindow?.webContents.send('markup:init', {
        mode: overlayMode,
        screenshotDataUrl: shot.dataUrl,
        quality: settings.screenshotQuality,
      });
    });
  });
}

async function refreshWorkspaceMentions(): Promise<void> {
  const activeDir = threadManager?.getActiveWorkingDir(settings.workspaceDir) || settings.workspaceDir;
  cacheWorkspaceDir = activeDir;
  workspaceFileCache = await indexWorkspaceFiles(activeDir);
}

function registerIpcHandlers(): void {
  ipcMain.handle('app:get-settings', () => settings);

  ipcMain.handle('app:update-settings', async (_ev, patch: Partial<AppSettings>) => {
    const prevWorkspace = normalizeWorkspacePath(settings.workspaceDir);
    const prevHarness = settings.harness;
    const prevDesktopMode = settings.desktopControlMode;
    const prevMcpEnabled = settings.mcpComputerUseEnabled;
    const prevEdge = settings.edge;
    const prevWPreset = settings.widthPreset;
    const prevHPreset = settings.heightPreset;
    const prevLaunch = settings.launchAtLogin;
    const mergedWorkspace = patch.workspaceDir
      ? normalizeWorkspacePath(patch.workspaceDir)
      : settings.workspaceDir;
    settings = {
      ...settings,
      ...patch,
      workspaceDir: mergedWorkspace,
      commands: { ...settings.commands, ...(patch.commands ?? {}) },
      harnessEnv: { ...settings.harnessEnv, ...(patch.harnessEnv ?? {}) },
      harnessModels: { ...settings.harnessModels, ...(patch.harnessModels ?? {}) },
      harnessEfforts: { ...settings.harnessEfforts, ...(patch.harnessEfforts ?? {}) },
      harnessModes: { ...settings.harnessModes, ...(patch.harnessModes ?? {}) },
    };
    saveSettings(settings);
    threadManager.updateAllControllersPolicy(settings);

    if (patch.launchAtLogin !== undefined && patch.launchAtLogin !== prevLaunch) {
      applyLaunchAtLoginSetting(settings.launchAtLogin);
    }
    if (
      patch.shortcut !== undefined ||
      patch.backupShortcut !== undefined ||
      patch.ghostShortcut !== undefined ||
      patch.quickClipboardShortcut !== undefined ||
      patch.panicShortcut !== undefined
    ) {
      registerShortcuts();
    }
    if (
      (patch.edge !== undefined && patch.edge !== prevEdge) ||
      (patch.widthPreset !== undefined && patch.widthPreset !== prevWPreset) ||
      (patch.heightPreset !== undefined && patch.heightPreset !== prevHPreset) ||
      patch.opacity !== undefined
    ) {
      applyWindowLayout(settings.widthPreset, settings.heightPreset);
    }
    if (settings.mcpComputerUseEnabled !== prevMcpEnabled) {
      if (settings.mcpComputerUseEnabled) {
        await ensureComputerUseBridge();
      } else {
        await stopComputerUseBridge();
      }
    }
    if (normalizeWorkspacePath(settings.workspaceDir) !== prevWorkspace) {
      threadManager.addProject(settings.workspaceDir);
      void refreshWorkspaceMentions();
      void threadManager.warmupActive(settings);
      mainWindow?.webContents.send('app:workspace-changed', settings.workspaceDir);
    } else if (settings.harness !== prevHarness) {
      await threadManager.switchActiveHarness(settings.harness, settings);
    } else if (
      (prevDesktopMode === 'off') !== (settings.desktopControlMode === 'off') ||
      settings.mcpComputerUseEnabled !== prevMcpEnabled
    ) {
      await threadManager.setMcpComputerUseEnabledAll(settings.mcpComputerUseEnabled);
    }
    return settings;
  });

  ipcMain.handle('settings:inspect-harnesses', () => inspectHarnesses(settings));
  ipcMain.handle('settings:install-harness', (_ev, harness: HarnessKind) =>
    installHarnessPackage(harness),
  );
  ipcMain.handle('acp:test-harness', (_ev, harness: HarnessKind) =>
    testHarnessConnection(settings, harness),
  );
  ipcMain.handle('acp:clear-session-allowed', () => {
    threadManager.getActiveController(settings).clearSessionAllowedTools();
  });

  ipcMain.handle('app:pick-workspace', async () => {
    if (!mainWindow) return null;
    const res = await dialog.showOpenDialog(mainWindow, {
      title: 'Select Workspace Directory',
      defaultPath: settings.workspaceDir,
      properties: ['openDirectory'],
    });
    if (res.canceled || res.filePaths.length === 0) return null;
    const chosen = normalizeWorkspacePath(res.filePaths[0]);
    settings = { ...settings, workspaceDir: chosen };
    saveSettings(settings);
    threadManager.addProject(chosen);
    void refreshWorkspaceMentions();
    void threadManager.warmupActive(settings);
    mainWindow.webContents.send('app:workspace-changed', chosen);
    return chosen;
  });

  ipcMain.handle('acp:get-catalog', () => threadManager.getActiveCatalog(settings));

  ipcMain.handle('acp:switch-harness', async (_ev, harness: HarnessKind) => {
    settings = { ...settings, harness };
    saveSettings(settings);
    return threadManager.switchActiveHarness(harness, settings);
  });

  ipcMain.handle('acp:set-model', async (_ev, modelId: string) => {
    settings = {
      ...settings,
      harnessModels: { ...settings.harnessModels, [settings.harness]: modelId },
    };
    saveSettings(settings);
    const active = threadManager.getActiveThread();
    if (active) {
      void threadManager.updateThread(active.id, { model: modelId });
    }
    return threadManager.getActiveController(settings).setModel(modelId, settings);
  });

  ipcMain.handle('acp:set-effort', async (_ev, value: string) => {
    settings = {
      ...settings,
      harnessEfforts: { ...settings.harnessEfforts, [settings.harness]: value },
    };
    saveSettings(settings);
    return threadManager.getActiveController(settings).setThinkingEffort(value);
  });

  ipcMain.handle('acp:set-mode', async (_ev, modeId: string) => {
    settings = {
      ...settings,
      harnessModes: { ...settings.harnessModes, [settings.harness]: modeId },
    };
    saveSettings(settings);
    return threadManager.getActiveController(settings).setMode(modeId);
  });

  ipcMain.handle('acp:reset-session', async () => {
    return threadManager.detachToDraft(settings);
  });

  ipcMain.handle('acp:send-prompt', async (_ev, prompt: string, attachments: ChatAttachment[]) => {
    await threadManager.sendPromptToThread(
      {
        threadId: threadManager.getActiveThread()?.id ?? null,
        projectId: threadManager.getActiveProject()?.id ?? null,
        prompt,
        attachments,
      },
      settings,
    );
  });

  ipcMain.handle('acp:cancel-turn', (_ev, threadId?: string) =>
    threadManager.cancelThreadTurn(threadId),
  );

  ipcMain.handle(
    'acp:respond-permission',
    (_ev, requestId: string, optionId: string | null, threadId?: string) => {
      threadManager.respondPermission(requestId, optionId, threadId);
    },
  );

  ipcMain.handle(
    'acp:respond-elicitation',
    (
      _ev,
      requestId: string,
      action: 'accept' | 'decline' | 'cancel',
      content?: Record<string, unknown>,
      threadId?: string,
    ) => {
      threadManager.respondElicitation(requestId, action, content, threadId);
    },
  );

  ipcMain.handle('mentions:query', async (_ev, query: string) => {
    const activeDir = threadManager.getActiveWorkingDir(settings.workspaceDir);
    if (cacheWorkspaceDir !== activeDir || workspaceFileCache.length === 0) {
      await refreshWorkspaceMentions();
    }
    return matchMentionItems(query, workspaceFileCache);
  });

  ipcMain.handle('threads:get-state', () => threadManager.getState());

  ipcMain.handle('threads:add-project', async (_ev, dir?: string) => {
    let targetDir = dir ? normalizeWorkspacePath(dir) : '';
    if (!targetDir) {
      if (!mainWindow) return threadManager.getState();
      const res = await dialog.showOpenDialog(mainWindow, {
        title: 'Add Project Workspace',
        defaultPath: settings.workspaceDir,
        properties: ['openDirectory'],
      });
      if (res.canceled || res.filePaths.length === 0) return threadManager.getState();
      targetDir = normalizeWorkspacePath(res.filePaths[0]);
    }
    settings = { ...settings, workspaceDir: targetDir };
    saveSettings(settings);
    threadManager.addProject(targetDir);
    void refreshWorkspaceMentions();
    void threadManager.warmupActive(settings);
    return threadManager.getState();
  });

  ipcMain.handle('threads:select-project', (_ev, projectId: string) => {
    const snap = threadManager.selectProject(projectId);
    const proj = threadManager.getActiveProject();
    if (proj) {
      settings = { ...settings, workspaceDir: proj.path };
      saveSettings(settings);
      void refreshWorkspaceMentions();
      void threadManager.warmupActive(settings);
    }
    return snap;
  });

  ipcMain.handle('threads:remove-project', (_ev, projectId: string) => {
    const snap = threadManager.removeProject(projectId);
    const proj = threadManager.getActiveProject();
    if (proj) {
      settings = { ...settings, workspaceDir: proj.path };
      saveSettings(settings);
    }
    return snap;
  });

  ipcMain.handle('threads:toggle-project-collapsed', (_ev, projectId: string) => {
    return threadManager.toggleProjectCollapsed(projectId);
  });

  ipcMain.handle(
    'threads:create',
    async (
      _ev,
      opts?: { projectId?: string; harness?: HarnessKind; useWorktree?: boolean; title?: string },
    ): Promise<ThreadRecord> => {
      const thr = await threadManager.createThread(opts || {}, settings);
      void refreshWorkspaceMentions();
      return thr;
    },
  );

  ipcMain.handle('threads:select', async (_ev, threadId: string) => {
    const res = await threadManager.selectThread(threadId, settings);
    if (res) {
      settings = { ...settings, workspaceDir: res.thread.projectPath };
      saveSettings(settings);
      void refreshWorkspaceMentions();
    }
    return res;
  });

  ipcMain.handle(
    'threads:update',
    (
      _ev,
      threadId: string,
      patch: {
        title?: string;
        pinned?: boolean;
        lifecycle?: ThreadLifecycle;
        harness?: HarnessKind;
        model?: string;
      },
    ) => threadManager.updateThread(threadId, patch),
  );

  ipcMain.handle('threads:delete', (_ev, threadId: string, removeWorktree = true) =>
    threadManager.deleteThread(threadId, removeWorktree),
  );

  ipcMain.handle('threads:sync-project', (_ev, projectId?: string | null) =>
    threadManager.syncProjectRemoteSessions(projectId ?? null, settings),
  );

  ipcMain.handle('threads:enable-worktree', async (_ev, threadId: string, label?: string) => {
    const res = await threadManager.enableThreadWorktree(threadId, label);
    if (res.ok) void refreshWorkspaceMentions();
    return res;
  });

  ipcMain.handle(
    'threads:send-prompt',
    (
      _ev,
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
    ) => threadManager.sendPromptToThread(opts, settings),
  );

  ipcMain.handle('threads:save-turns', (_ev, threadId: string, turns: any[], title?: string) => {
    threadManager.saveLocalThreadTurns(threadId, turns, title);
    return threadManager.getState();
  });

  ipcMain.handle('context:clipboard', (_ev, preferSelection?: boolean): ChatAttachment | null => {
    return readClipboardAttachment(Boolean(preferSelection));
  });

  ipcMain.on('context:clipboard-image-sync', (ev) => {
    try {
      const img = clipboard.readImage();
      if (!img.isEmpty()) {
        const encoded = encodeNativeImage(img, settings.screenshotQuality);
        ev.returnValue = {
          id: `att_paste_${Date.now()}`,
          kind: 'image',
          name: `clipboard-${Date.now()}.${encoded.mimeType === 'image/png' ? 'png' : 'jpg'}`,
          mimeType: encoded.mimeType,
          dataUrl: encoded.dataUrl,
        } satisfies ChatAttachment;
        return;
      }
    } catch {
      // ignore clipboard read failure
    }
    ev.returnValue = null;
  });

  ipcMain.handle(
    'context:read-file-preview',
    async (_ev, targetPath: string): Promise<FilePreviewResult> => {
      try {
        const activeDir = threadManager?.getActiveWorkingDir(settings.workspaceDir) || settings.workspaceDir;
        const resolved = path.isAbsolute(targetPath)
          ? path.resolve(targetPath)
          : path.resolve(activeDir, targetPath);
        const stat = await fs.promises.stat(resolved);
        const maxBytes = 400 * 1024; // 400 KB cap for instant preview
        const fd = await fs.promises.open(resolved, 'r');
        const buf = Buffer.alloc(Math.min(stat.size, maxBytes));
        await fd.read(buf, 0, buf.length, 0);
        await fd.close();
        const content = buf.toString('utf8');
        return {
          ok: true,
          name: path.basename(resolved),
          resolvedPath: resolved,
          content,
          truncated: stat.size > maxBytes,
          totalBytes: stat.size,
        };
      } catch (err) {
        return {
          ok: false,
          name: path.basename(targetPath),
          resolvedPath: targetPath,
          content: '',
          truncated: false,
          totalBytes: 0,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    },
  );

  ipcMain.handle('context:pick-file', async (): Promise<ChatAttachment | null> => {
    if (!mainWindow || mainWindow.isDestroyed()) return null;
    const res = await dialog.showOpenDialog(mainWindow, {
      title: 'Attach File or Image to Chat',
      defaultPath: settings.workspaceDir,
      properties: ['openFile', 'showHiddenFiles'],
    });
    if (res.canceled || res.filePaths.length === 0) return null;
    const picked = res.filePaths[0];
    const name = path.basename(picked);
    const ext = path.extname(picked).toLowerCase();
    const isImg = ['.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg'].includes(ext);
    if (isImg) {
      try {
        const img = nativeImage.createFromPath(picked);
        if (!img.isEmpty()) {
          const encoded = encodeNativeImage(img, settings.screenshotQuality);
          return {
            id: `att_${Date.now()}`,
            kind: 'image',
            name,
            mimeType: encoded.mimeType,
            dataUrl: encoded.dataUrl,
            path: picked,
          };
        }
      } catch {
        // Fall back to file
      }
    }
    return {
      id: `att_${Date.now()}`,
      kind: 'file',
      name,
      mimeType: 'text/plain',
      path: picked,
    };
  });

  ipcMain.handle('clipboard:write-image', (_ev, dataUrl: string): boolean => {
    const img = nativeImage.createFromDataURL(dataUrl);
    clipboard.writeImage(img);
    return true;
  });

  ipcMain.handle('clipboard:write-text', (_ev, text: string): boolean => {
    clipboard.writeText(text);
    return true;
  });

  ipcMain.handle('capture:screen', async (_ev, kind: CaptureKind): Promise<ChatAttachment> => {
    interactiveCaptureActive = true;
    try {
      if (kind === 'region') {
        const att = await openInteractiveScreenOverlay('region');
        if (!att) {
          throw new Error('Region capture cancelled');
        }
        return att;
      }
      const shot = await captureScreenDataUrl(kind, mainWindow, settings.screenshotQuality, settings.opacity ?? 1);
      return {
        id: `att_${Date.now()}`,
        kind: 'image',
        name: shot.name,
        mimeType: shot.mimeType,
        dataUrl: shot.dataUrl,
      };
    } finally {
      setTimeout(() => {
        interactiveCaptureActive = false;
      }, 100);
    }
  });

  ipcMain.handle('capture:markup', () => openInteractiveScreenOverlay('annotate'));
  ipcMain.handle('markup:clear-agent', () => closeMarkupWindow());

  ipcMain.on('markup:set-click-through', (_ev, ignore: boolean) => {
    if (markupWindow && !markupWindow.isDestroyed()) {
      markupWindow.setIgnoreMouseEvents(ignore, { forward: true });
    }
  });

  ipcMain.handle('sessions:list', async () => {
    const deletedIds = loadDeletedSessionIds();
    const titleOverrides = loadSessionTitleOverrides();
    const currentWs = normalizeWorkspacePath(settings.workspaceDir);
    const local = loadSessions(currentWs, settings.harness)
      .filter((s) => !deletedIds.has(s.id) && (s.turnCount ?? s.turns?.length ?? 0) > 0)
      .map((s) => (titleOverrides[s.id] ? { ...s, title: titleOverrides[s.id] } : s));
    try {
      const remoteRes = await threadManager.getActiveController(settings).listRemoteSessions();
      if (remoteRes.supported) {
        const remoteIds = new Set(remoteRes.sessions.map((r) => r.id));
        pruneMissingRemoteSessions(settings.harness, currentWs, remoteIds);
        const localById = new Map(local.map((s) => [s.id, s]));
        const merged: SavedSession[] = [];
        for (const rem of remoteRes.sessions) {
          if (deletedIds.has(rem.id)) continue;
          const loc = localById.get(rem.id);
          const resolvedTitle = titleOverrides[rem.id] || rem.title || loc?.title || 'ACP Session';
          merged.push({
            id: rem.id,
            title: resolvedTitle,
            harness: settings.harness,
            workspaceDir: currentWs,
            updatedAt: loc ? Math.max(loc.updatedAt, rem.updatedAt) : rem.updatedAt,
            turns: [],
            turnCount: loc?.turnCount ?? loc?.turns?.length ?? 0,
            isRemote: true,
          });
        }
        return merged.sort((a, b) => b.updatedAt - a.updatedAt);
      }
    } catch {
      // ignore remote error and return workspace-scoped local list
    }
    return local.sort((a, b) => b.updatedAt - a.updatedAt);
  });
  ipcMain.handle('sessions:load-turns', (_ev, sessionId: string) => {
    return loadSessionTurns(sessionId);
  });
  ipcMain.handle('sessions:load-remote', async (_ev, sessionId: string) => {
    const res = await threadManager.getActiveController(settings).loadRemoteSession(sessionId);
    if (res.ok && res.turns && res.turns.length > 0) {
      const titleOverrides = loadSessionTitleOverrides();
      const currentWs = normalizeWorkspacePath(settings.workspaceDir);
      const local = loadSessions(currentWs, settings.harness);
      let existing = local.find((s) => s.id === sessionId);
      if (!existing) {
        existing = {
          id: sessionId,
          title: titleOverrides[sessionId] || `ACP Session ${sessionId.slice(0, 8)}`,
          harness: settings.harness,
          workspaceDir: currentWs,
          updatedAt: Date.now(),
          turns: res.turns,
          turnCount: res.turns.length,
        };
      } else {
        existing.turns = res.turns;
        existing.turnCount = res.turns.length;
        if (titleOverrides[sessionId]) existing.title = titleOverrides[sessionId];
        existing.updatedAt = Date.now();
      }
      saveSessionRecord(existing);
    }
    return res;
  });
  ipcMain.handle('sessions:save', (_ev, session: SavedSession) => {
    if (!session?.id || !session.turns || session.turns.length === 0) {
      return loadSessions();
    }
    return saveSessionRecord(session);
  });
  ipcMain.handle('sessions:delete', async (_ev, id: string) => {
    const ctrl = threadManager.getActiveController(settings);
    const wasActive = ctrl.getCatalog().sessionId === id;
    try {
      await ctrl.deleteRemoteSession(id);
    } catch {
      // ignore
    }
    if (wasActive) {
      await ctrl.detachActiveSession();
    }
    await threadManager.deleteThread(id, false).catch(() => {});
    return deleteSessionRecord(id);
  });
  ipcMain.handle('sessions:rename', async (_ev, id: string, title: string) => {
    try {
      await threadManager.getActiveController(settings).renameRemoteSession(id, title);
    } catch {
      // ignore
    }
    await threadManager.updateThread(id, { title }).catch(() => {});
    return renameSessionRecord(id, title);
  });
  ipcMain.handle('speech:transcribe', (_ev, audioData: any) =>
    transcribeAudio(audioData, settings, (token, text) => {
      mainWindow?.webContents.send('speech:progress', { token, text });
    }),
  );
  ipcMain.handle('speech:transcribe-audio', (_ev, audioData: any) =>
    transcribeAudio(audioData, settings, (token, text) => {
      mainWindow?.webContents.send('speech:progress', { token, text });
    }),
  );
  ipcMain.handle('speech:detect-backends', () => detectLocalSpeechBackend(settings));
  ipcMain.handle('speech:status', () => getSpeechStatus(settings));
  ipcMain.handle('speech:install-model', async (_ev, modelId: string) => {
    const res = await installLocalWhisper(modelId, (progress) => {
      mainWindow?.webContents.send('speech:install-progress', progress);
    });
    if (res.ok) {
      settings = { ...settings, speechModel: modelId, speechConfigured: true };
      saveSettings(settings);
    }
    return res;
  });
  ipcMain.handle('speech:cancel-install', () => {
    cancelLocalWhisperInstall();
  });
  ipcMain.handle('speech:select-model', (_ev, modelId: string) => {
    if (settings.speechModel !== modelId) {
      shutdownManagedWhisperServer();
    }
    settings = { ...settings, speechModel: modelId, speechConfigured: true };
    saveSettings(settings);
    return getSpeechStatus(settings);
  });
  ipcMain.handle('speech:add-model', (_ev, input: CustomSpeechModelInput) => {
    return addCustomSpeechModel(input);
  });
  ipcMain.handle(
    'speech:update-model',
    (_ev, id: string, patch: Partial<CustomSpeechModelInput>) => {
      return updateCustomSpeechModel(id, patch);
    },
  );
  ipcMain.handle('speech:delete-model', (_ev, modelId: string, removeEntry = false) => {
    const deleted = deleteLocalWhisperModel(modelId, Boolean(removeEntry));
    if (settings.speechModel === modelId) {
      const nextStatus = getSpeechStatus({ ...settings, speechModel: '' });
      settings = { ...settings, speechModel: nextStatus.activeModelId || '' };
      saveSettings(settings);
    }
    return deleted;
  });
  ipcMain.handle('speech:pick-model-file', async (): Promise<string | null> => {
    if (!mainWindow || mainWindow.isDestroyed()) return null;
    const res = await dialog.showOpenDialog(mainWindow, {
      title: 'Select Speech Model File',
      defaultPath: settings.workspaceDir,
      properties: ['openFile'],
      filters: [{ name: 'ASR Model Files', extensions: ['bin', 'gguf', 'ggml', 'onnx'] }],
    });
    if (res.canceled || res.filePaths.length === 0) return null;
    return res.filePaths[0];
  });
  ipcMain.handle('speech:pick-model-directory', async (): Promise<string | null> => {
    if (!mainWindow || mainWindow.isDestroyed()) return null;
    const res = await dialog.showOpenDialog(mainWindow, {
      title: 'Select Extracted Sherpa-ONNX Model Directory',
      defaultPath: settings.workspaceDir,
      properties: ['openDirectory'],
    });
    if (res.canceled || res.filePaths.length === 0) return null;
    return res.filePaths[0];
  });
  ipcMain.handle('speech:uninstall-runtime', (_ev, engine?: SpeechEngineKind) => {
    return uninstallLocalWhisperRuntime(engine);
  });
  ipcMain.handle(
    'speech:save-cloud-key',
    (_ev, provider: CloudSpeechProvider, apiKey: string) => {
      const res = saveCloudSpeechKey(provider, apiKey);
      if (res.ok) {
        settings = { ...settings, speechConfigured: true };
        saveSettings(settings);
      }
      return res;
    },
  );
  ipcMain.handle('speech:clear-cloud-key', (_ev, provider: CloudSpeechProvider) => {
    return clearCloudSpeechKey(provider);
  });

  ipcMain.handle('mcp:test-tools', async (): Promise<McpToolHealthItem[]> => {
    return runMcpHealthProbe();
  });

  ipcMain.handle('git:glance', (_ev, workspaceDir?: string) =>
    getGitGlance(workspaceDir || threadManager.getActiveWorkingDir(settings.workspaceDir)),
  );
  ipcMain.handle('git:diff-report', (_ev, workspaceDir?: string, targetFile?: string) =>
    getGitDiffReport(workspaceDir || threadManager.getActiveWorkingDir(settings.workspaceDir), targetFile),
  );
  ipcMain.handle('git:restore-file', (_ev, filePath: string, workspaceDir?: string) =>
    restoreGitFile(workspaceDir || threadManager.getActiveWorkingDir(settings.workspaceDir), filePath),
  );
  ipcMain.handle('git:commit', (_ev, cwd: string | undefined, message: string) =>
    commitWorkspaceChanges(cwd || threadManager.getActiveWorkingDir(settings.workspaceDir), message),
  );
  ipcMain.handle('git:push', (_ev, cwd?: string) =>
    pushWorkspaceBranch(cwd || threadManager.getActiveWorkingDir(settings.workspaceDir)),
  );
  ipcMain.handle('git:create-pr', (_ev, cwd: string | undefined, title: string, body?: string) =>
    createGithubPullRequest(
      cwd || threadManager.getActiveWorkingDir(settings.workspaceDir),
      title,
      body || '',
    ),
  );
  ipcMain.handle('git:list-worktrees', (_ev, dir?: string) =>
    listGitWorktrees(dir || threadManager.getActiveWorkingDir(settings.workspaceDir)),
  );
  ipcMain.handle('git:is-repo', (_ev, dir?: string) =>
    getRepoRootAndBranch(dir || threadManager.getActiveWorkingDir(settings.workspaceDir)),
  );
  ipcMain.handle('checkpoint:capture', (_ev, workspaceDir?: string) =>
    captureWorkspaceCheckpoint(workspaceDir || threadManager.getActiveWorkingDir(settings.workspaceDir)),
  );
  ipcMain.handle(
    'checkpoint:restore',
    (_ev, treeSha: string | null, workspaceDir?: string) =>
      restoreWorkspaceCheckpoint(
        workspaceDir || threadManager.getActiveWorkingDir(settings.workspaceDir),
        treeSha,
      ),
  );

  ipcMain.handle('terminal:get-state', (_ev, threadId?: string, cwd?: string) => {
    const tid = threadId || threadManager.getActiveThread()?.id || 'draft';
    const targetCwd = cwd || threadManager.getActiveWorkingDir(settings.workspaceDir);
    return terminalManager.getState(tid, targetCwd);
  });
  ipcMain.handle('terminal:run', (_ev, threadId: string | undefined, cwd: string | undefined, command: string) => {
    const tid = threadId || threadManager.getActiveThread()?.id || 'draft';
    const targetCwd = cwd || threadManager.getActiveWorkingDir(settings.workspaceDir);
    return terminalManager.runCommand(tid, targetCwd, command, sendTerminalEvent);
  });
  ipcMain.handle('terminal:stop', (_ev, threadId?: string) => {
    const tid = threadId || threadManager.getActiveThread()?.id || 'draft';
    return terminalManager.stopCommand(tid);
  });
  ipcMain.handle('terminal:clear', (_ev, threadId?: string, cwd?: string) => {
    const tid = threadId || threadManager.getActiveThread()?.id || 'draft';
    const targetCwd = cwd || threadManager.getActiveWorkingDir(settings.workspaceDir);
    return terminalManager.clearOutput(tid, targetCwd);
  });

  ipcMain.handle('window:hide', () => {
    mainWindow?.hide();
  });
  ipcMain.handle(
    'window:apply-layout',
    (_ev, wPreset?: WidthPreset, hPreset?: HeightPreset) => {
      applyWindowLayout(wPreset, hPreset);
    },
  );
  ipcMain.handle('window:toggle-ghost', () => {
    setGhostMode(!ghostMode);
    return ghostMode;
  });
  ipcMain.handle('window:flash-attention', () => {
    if (settings.flashOnAttention && mainWindow && !mainWindow.isDestroyed() && !mainWindow.isFocused()) {
      mainWindow.flashFrame(true);
    }
  });
  ipcMain.handle('window:notify', (_ev, title: string, body: string) => {
    if (!settings.backgroundNotifications || AUDIT_DIR) return;
    if (mainWindow && !mainWindow.isDestroyed() && mainWindow.isFocused() && mainWindow.isVisible()) {
      return;
    }
    if (Notification.isSupported()) {
      const n = new Notification({
        title: title || 'Chat Overlay',
        body: body.slice(0, 160),
        silent: true,
      });
      n.on('click', () => showAndFocusOverlay());
      n.show();
    }
  });

  ipcMain.handle('desktop:capabilities', () => detectDesktopCapabilities());

  ipcMain.handle('desktop:preview-actions', (_ev, actions: DesktopAction[]) => {
    const anns: MarkupAnnotation[] = actions
      .filter((a) => typeof a.x === 'number' && typeof a.y === 'number')
      .map((a, idx) => ({
        kind: 'box',
        x: Math.max(0, (a.x ?? 50) - 2.5),
        y: Math.max(0, (a.y ?? 50) - 3.5),
        w: 5,
        h: 7,
        step: idx + 1,
        pulse: true,
        label: a.label || `${a.kind} (${Math.round(a.x ?? 0)}%, ${Math.round(a.y ?? 0)}%)`,
      }));
    if (anns.length > 0) {
      openAgentMarkupOverlay(anns);
    }
  });

  ipcMain.handle(
    'desktop:execute-action',
    async (_ev, action: DesktopAction, isUserSlashCommand = false) => {
      if (settings.desktopControlMode === 'off' && !isUserSlashCommand) {
        return { ok: false, message: 'Desktop Control is disabled in Settings > Safety.' };
      }
      if (action.kind !== 'os' && mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible()) {
        // Hide markup preview overlay right before pointer/key injection so clicks land underneath cleanly
        closeMarkupWindow();
      }
      const bounds = screen.getPrimaryDisplay().bounds;
      return executeDesktopAction(action, bounds);
    },
  );

  ipcMain.handle('desktop:panic-stop', () => {
    closeMarkupWindow();
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('desktop:panic');
    }
  });

  ipcMain.handle('audit:capture', async (_ev, filename: string) => {
    if (!AUDIT_DIR || !mainWindow || mainWindow.isDestroyed()) return;
    fs.mkdirSync(AUDIT_DIR, { recursive: true });
    await new Promise((r) => setTimeout(r, 150));
    const img = await mainWindow.webContents.capturePage();
    fs.writeFileSync(path.join(AUDIT_DIR, filename), img.toPNG());
  });

  ipcMain.handle('audit:done', () => {
    if (!AUDIT_DIR) return;
    quitting = true;
    app.quit();
  });

  ipcMain.handle('app:open-external', (_ev, url: string) => {
    if (/^https?:\/\//i.test(url)) {
      return shell.openExternal(url);
    }
    return Promise.resolve();
  });

  ipcMain.handle('app:get-version', () => app.getVersion());
  ipcMain.handle('updater:get-status', () => getUpdateStatus());
  ipcMain.handle('updater:check', () => checkForUpdates());
  ipcMain.handle('updater:download', () => downloadUpdate());
  ipcMain.handle('updater:install', () => {
    quitting = true;
    installUpdateNow();
  });
}

function getVirtualDesktopMetrics() {
  const displays = screen.getAllDisplays();
  const primary = screen.getPrimaryDisplay();
  const sf = primary.scaleFactor || 1;
  if (!displays.length) {
    return {
      width: primary.size.width,
      height: primary.size.height,
      scaleFactor: sf,
      pixelWidth: Math.round(primary.size.width * sf),
      pixelHeight: Math.round(primary.size.height * sf),
    };
  }
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const d of displays) {
    minX = Math.min(minX, d.bounds.x);
    minY = Math.min(minY, d.bounds.y);
    maxX = Math.max(maxX, d.bounds.x + d.bounds.width);
    maxY = Math.max(maxY, d.bounds.y + d.bounds.height);
  }
  const width = Number.isFinite(minX) && maxX > minX ? Math.round(maxX - minX) : primary.size.width;
  const height = Number.isFinite(minY) && maxY > minY ? Math.round(maxY - minY) : primary.size.height;
  return {
    width,
    height,
    scaleFactor: sf,
    pixelWidth: Math.round(width * sf),
    pixelHeight: Math.round(height * sf),
  };
}

async function ensureComputerUseBridge(): Promise<ComputerUseBridgeHandle | null> {
  if (computerUseBridge) return computerUseBridge;
  try {
    computerUseBridge = await startComputerUseBridge({
      getScreenInfo: () => getVirtualDesktopMetrics(),
      captureScreenshot: async (opts) => {
        const desktop = getVirtualDesktopMetrics();
        let img = await captureScreenNativeImage(
          'fullscreen',
          mainWindow,
          settings.opacity ?? 1,
        );
        let size = img.getSize();
        const screenWidth = size.width;
        const screenHeight = size.height;
        if (opts.region) {
          const x = Math.max(0, Math.min(screenWidth - 1, Math.round(opts.region.x)));
          const y = Math.max(0, Math.min(screenHeight - 1, Math.round(opts.region.y)));
          const width = Math.max(1, Math.min(screenWidth - x, Math.round(opts.region.width)));
          const height = Math.max(1, Math.min(screenHeight - y, Math.round(opts.region.height)));
          img = img.crop({ x, y, width, height });
          size = img.getSize();
        }
        const maxWidth =
          typeof opts.maxWidth === 'number'
            ? Math.max(320, Math.min(2560, Math.round(opts.maxWidth)))
            : 1440;
        if (size.width > maxWidth) {
          img = img.resize({ width: maxWidth, quality: 'good' });
          size = img.getSize();
        }
        const jpeg = img.toJPEG(82);
        return {
          ok: true,
          screenWidth,
          screenHeight,
          logicalScreenWidth: desktop.width,
          logicalScreenHeight: desktop.height,
          imageWidth: size.width,
          imageHeight: size.height,
          mimeType: 'image/jpeg',
          data: jpeg.toString('base64'),
        };
      },
      readClipboard: () => clipboard.readText(),
      writeClipboard: (text) => clipboard.writeText(text),
      openUrl: async (url) => {
        await shell.openExternal(url);
      },
      notify: (title, body) => {
        if (Notification.isSupported()) {
          new Notification({ title, body }).show();
        }
      },
      annotateMarkup: (annotations) => {
        openAgentMarkupOverlay(annotations);
      },
      clearMarkup: () => {
        closeMarkupWindow();
      },
    });
  } catch {
    computerUseBridge = null;
  }
  return computerUseBridge;
}

async function stopComputerUseBridge(): Promise<void> {
  if (!computerUseBridge) return;
  const old = computerUseBridge;
  computerUseBridge = null;
  await old.close().catch(() => {});
}

async function runMcpHealthProbe(): Promise<McpToolHealthItem[]> {
  const mcpPath = resolveComputerUseMcpPath();
  if (!mcpPath) {
    return [{ tool: 'mcp-server', ok: false, latencyMs: 0, detail: 'mcp-computer-use.js not found' }];
  }
  const bridge = await ensureComputerUseBridge();
  const sysNode = resolveExecutable('node');
  const useNode = Boolean(sysNode && fs.existsSync(sysNode));
  const env: NodeJS.ProcessEnv = { ...process.env };
  if (!useNode) env.ELECTRON_RUN_AS_NODE = '1';
  if (bridge) {
    env.CHAT_OVERLAY_BRIDGE_URL = bridge.url;
    env.CHAT_OVERLAY_BRIDGE_TOKEN = bridge.token;
  }

  return new Promise<McpToolHealthItem[]>((resolve) => {
    const child = spawn(useNode ? sysNode : process.execPath, [mcpPath], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env,
    });
    const startedAt = new Map<number, number>();
    const results: McpToolHealthItem[] = [];
    let buffer = '';
    let settled = false;

    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(globalTimer);
      try {
        child.kill('SIGTERM');
      } catch {}
      resolve(results);
    };

    const globalTimer = setTimeout(() => {
      results.push({ tool: 'probe-timeout', ok: false, latencyMs: 10000, detail: 'MCP health probe timed out' });
      finish();
    }, 10_000);

    const call = (id: number, method: string, params: Record<string, unknown>) => {
      startedAt.set(id, Date.now());
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    };

    const probes: Array<{ id: number; tool: string; args: Record<string, unknown> }> = [
      { id: 3, tool: 'desktop_list_windows', args: {} },
      { id: 4, tool: 'desktop_clipboard', args: { action: 'read' } },
      { id: 5, tool: 'desktop_screenshot', args: { maxWidth: 640 } },
      { id: 6, tool: 'desktop_mouse', args: { action: 'move', x: 500, y: 500 } },
    ];
    let probeIdx = 0;

    const runNextProbe = () => {
      if (probeIdx >= probes.length) {
        finish();
        return;
      }
      const p = probes[probeIdx++];
      call(p.id, 'tools/call', { name: p.tool, arguments: p.args });
    };

    child.on('error', (err) => {
      results.push({ tool: 'mcp-spawn', ok: false, latencyMs: 0, detail: err.message });
      finish();
    });

    child.stdout.on('data', (chunk: Buffer) => {
      buffer += chunk.toString('utf8');
      let nl = buffer.indexOf('\n');
      while (nl >= 0) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        nl = buffer.indexOf('\n');
        if (!line) continue;
        let msg: Record<string, unknown>;
        try {
          msg = JSON.parse(line);
        } catch {
          continue;
        }
        const id = typeof msg.id === 'number' ? msg.id : -1;
        if (id < 0) continue;
        const latencyMs = Date.now() - (startedAt.get(id) ?? Date.now());

        if (id === 1) {
          call(2, 'tools/list', {});
        } else if (id === 2) {
          const r = msg.result as { tools?: Array<{ name: string }> } | undefined;
          const count = Array.isArray(r?.tools) ? r.tools.length : 0;
          results.push({ tool: 'tools/list', ok: count > 0, latencyMs, detail: `${count} tools registered` });
          runNextProbe();
        } else {
          const p = probes.find((x) => x.id === id);
          if (p) {
            const r = msg.result as { isError?: boolean; content?: Array<{ text?: string }> } | undefined;
            const ok = !msg.error && r?.isError !== true;
            const detail =
              r?.content?.find((c) => typeof c.text === 'string')?.text?.slice(0, 140) ||
              (ok ? 'OK' : 'Failed');
            results.push({ tool: p.tool, ok, latencyMs, detail });
            runNextProbe();
          }
        }
      }
    });

    child.once('spawn', () => {
      call(1, 'initialize', { protocolVersion: '2024-11-05' });
    });
  });
}

const gotLock = AUDIT_DIR ? true : app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  if (!AUDIT_DIR) {
    app.on('second-instance', (_ev, argv) => {
      if (argv.includes('--daemon')) return;
      toggleOverlay();
    });
  }

  app.whenReady().then(async () => {
    session.defaultSession.setPermissionRequestHandler((_webContents, permission, callback) => {
      if (permission === 'media') {
        callback(true);
        return;
      }
      callback(true);
    });
    session.defaultSession.setPermissionCheckHandler((_webContents, permission) => {
      return true;
    });

    if (settings.mcpComputerUseEnabled) {
      await ensureComputerUseBridge();
    }

    terminalManager = new TerminalManager();
    threadManager = new ThreadManager(settings, {
      onStreamEvent: sendStreamEvent,
      onStateChanged: sendThreadsStateChanged,
      onMarkupAnnotations: (annotations) => {
        openAgentMarkupOverlay(annotations);
      },
      getComputerUseBridge: () =>
        computerUseBridge ? { url: computerUseBridge.url, token: computerUseBridge.token } : null,
    });

    if (!AUDIT_DIR && process.platform === 'linux' && process.env.APPIMAGE) {
      syncLinuxAppImageDesktopEntry({
        execPath: resolveLinuxLaunchExecutable(),
        iconSourcePath: getAppIconPath(),
      });
    }
    if (!AUDIT_DIR && process.platform === 'linux' && settings.launchAtLogin) {
      applyLaunchAtLoginSetting(true);
    }

    initAutoUpdater((status) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('updater:status', status);
      }
    });
    if (!AUDIT_DIR && app.isPackaged) {
      setTimeout(() => {
        void checkForUpdates();
      }, 15_000);
    }

    registerIpcHandlers();
    if (!START_HIDDEN || AUDIT_DIR) {
      createMainWindow();
      void refreshWorkspaceMentions();
      void threadManager.warmupActive(settings);
    }
    if (!AUDIT_DIR) {
      registerShortcuts();
      setupUnixToggleSocket();

      tray = new Tray(createTrayIcon());
      tray.setToolTip('Chat Overlay (ACP)');
      const switchTrayHarness = async (harness: HarnessKind) => {
        settings = { ...settings, harness };
        saveSettings(settings);
        await threadManager.switchActiveHarness(harness, settings);
      };
      const updateTrayMenu = () => {
        if (!tray) return;
        const harnessSubmenu = (
          [
            ['opencode_acp', 'OpenCode (ACP)'],
            ['agy_acp', 'Antigravity (ACP)'],
            ['codex_acp', 'Codex (ACP)'],
            ['claude_acp', 'Claude Code (ACP)'],
            ['pi_acp', 'Pi (ACP)'],
          ] as Array<[HarnessKind, string]>
        ).map(([id, label]) => ({
          label,
          type: 'radio' as const,
          checked: settings.harness === id,
          click: async () => {
            await switchTrayHarness(id);
            updateTrayMenu();
          },
        }));
        tray.setContextMenu(
          Menu.buildFromTemplate([
            { label: 'Toggle Overlay', accelerator: 'Ctrl+Alt+L', click: () => toggleOverlay() },
            {
              label: 'New Thread',
              accelerator: 'Ctrl+N',
              click: () => {
                showAndFocusOverlay();
                mainWindow?.webContents.send('window:new-chat');
              },
            },
            {
              label: 'Quick Clipboard Companion',
              accelerator: 'Ctrl+Alt+Q',
              click: () => triggerClipboardCompanion(),
            },
            {
              label: 'Ghost Mode (Click-Through)',
              type: 'checkbox',
              checked: ghostMode,
              click: () => {
                setGhostMode(!ghostMode);
                updateTrayMenu();
              },
            },
            { type: 'separator' },
            {
              label: 'Harness',
              submenu: harnessSubmenu,
            },
            {
              label: 'Screen Tools',
              submenu: [
                {
                  label: 'Capture Screen & Attach',
                  click: async () => {
                    showAndFocusOverlay();
                    mainWindow?.webContents.send('action:capture-screen');
                  },
                },
                {
                  label: 'Annotate Screen Area',
                  click: async () => {
                    showAndFocusOverlay();
                    mainWindow?.webContents.send('action:annotate-screen');
                  },
                },
                {
                  label: 'Clear Screen Markups',
                  click: () => closeMarkupWindow(),
                },
              ],
            },
            {
              label: 'Workspace',
              submenu: [
                {
                  label: 'Open in File Manager',
                  click: () => shell.openPath(settings.workspaceDir),
                },
                {
                  label: 'Change Workspace Directory...',
                  click: () => {
                    showAndFocusOverlay();
                    mainWindow?.webContents.send('action:pick-workspace');
                  },
                },
              ],
            },
            { type: 'separator' },
            {
              label: 'Settings...',
              click: () => {
                showAndFocusOverlay();
                mainWindow?.webContents.send('window:open-settings');
              },
            },
            {
              label: 'Check for Updates...',
              click: async () => {
                showAndFocusOverlay();
                await checkForUpdates();
                mainWindow?.webContents.send('window:open-settings');
              },
            },
            {
              label: 'ACP Specification & Docs',
              click: () => shell.openExternal('https://agentclientprotocol.com'),
            },
            { type: 'separator' },
            {
              label: 'Quit',
              accelerator: 'Ctrl+Q',
              click: () => {
                quitting = true;
                app.quit();
              },
            },
          ]),
        );
      };
      updateTrayMenu();
      tray.on('click', () => toggleOverlay());
    }
  });

  app.on('before-quit', () => {
    quitting = true;
    clearIdleSleepTimer();
    shutdownManagedWhisperServer();
    void computerUseBridge?.close();
    terminalManager?.disposeAll();
    threadManager?.disposeAll();
    globalShortcut.unregisterAll();
    ipcSocketServer?.close();
  });
}
