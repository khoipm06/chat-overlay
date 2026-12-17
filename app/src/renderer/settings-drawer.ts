import { HARNESS_LIST } from '../shared/types';
import type {
  AppSettings,
  AppUpdateStatus,
  CloudSpeechProvider,
  DesktopCapabilities,
  DesktopControlMode,
  FollowUpBehavior,
  HarnessDiagnostic,
  HarnessKind,
  HeightPreset,
  McpToolHealthItem,
  PermissionPolicy,
  RevertMode,
  ScreenshotQuality,
  SpeechStatus,
  VerboseOutputMode,
  WidthPreset,
} from '../shared/types';
import { escapeHtmlText } from './tool-presenter';

function basename(p: string): string {
  const parts = p.replace(/\\/g, '/').split('/').filter(Boolean);
  return parts[parts.length - 1] || p;
}

type SettingsTab = 'general' | 'agent' | 'voice' | 'shortcuts';

export function renderTabbedSettingsDrawer(opts: {
  container: HTMLElement;
  settings: AppSettings;
  onUpdateSettings: (patch: Partial<AppSettings>) => Promise<AppSettings>;
  onClose: () => void;
  initialTab?: SettingsTab;
}): void {
  let activeTab: SettingsTab = opts.initialTab || 'general';
  let current = opts.settings;
  let diagnostics: HarnessDiagnostic[] = [];
  let diagnosticsLoading = true;
  let desktopCaps: DesktopCapabilities | null = null;
  let mcpHealth: McpToolHealthItem[] | null = null;
  let mcpTesting = false;
  let speechStatus: SpeechStatus | null = null;
  let saveFlashTimer: ReturnType<typeof setTimeout> | null = null;
  let inputDebounceTimer: ReturnType<typeof setTimeout> | null = null;
  let pendingDebouncedPatch: Partial<AppSettings> = {};
  const harnessAcpState = new Map<
    HarnessKind,
    { tested: boolean; ok: boolean; latencyMs?: number; message?: string }
  >();

  const setSaveIndicator = (text: string, strong = false) => {
    const el = opts.container.querySelector<HTMLElement>('#settings-save-status');
    if (!el) return;
    el.textContent = text;
    el.style.color = strong ? '#4ade80' : '';
  };

  const commitPatch = async (patch: Partial<AppSettings>) => {
    current = await opts.onUpdateSettings(patch);
    setSaveIndicator('Saved ✓', true);
    if (saveFlashTimer) clearTimeout(saveFlashTimer);
    saveFlashTimer = setTimeout(() => {
      setSaveIndicator('Changes apply immediately', false);
    }, 1500);
  };

  const scheduleDebouncedPatch = (patch: Partial<AppSettings>) => {
    pendingDebouncedPatch = { ...pendingDebouncedPatch, ...patch };
    if (inputDebounceTimer) clearTimeout(inputDebounceTimer);
    setSaveIndicator('Saving...', false);
    inputDebounceTimer = setTimeout(() => {
      const toSend = pendingDebouncedPatch;
      pendingDebouncedPatch = {};
      inputDebounceTimer = null;
      void commitPatch(toSend);
    }, 240);
  };

  const flushDebouncedPatch = async () => {
    if (inputDebounceTimer) {
      clearTimeout(inputDebounceTimer);
      inputDebounceTimer = null;
    }
    if (Object.keys(pendingDebouncedPatch).length > 0) {
      const toSend = pendingDebouncedPatch;
      pendingDebouncedPatch = {};
      await commitPatch(toSend);
    }
  };

  const render = () => {
    opts.container.innerHTML = '';

    const tabsBar = document.createElement('div');
    tabsBar.className = 'settings-tabs';
    const tabDefs: Array<{ id: SettingsTab; label: string; icon: string }> = [
      { id: 'general', label: 'General', icon: 'codicon-settings' },
      { id: 'agent', label: 'Agent & MCP', icon: 'codicon-plug' },
      { id: 'voice', label: 'Voice & ASR', icon: 'codicon-mic' },
      { id: 'shortcuts', label: 'Shortcuts', icon: 'codicon-keyboard' },
    ];
    for (const t of tabDefs) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `settings-tab-btn${t.id === activeTab ? ' active' : ''}`;
      btn.innerHTML = `<i class="codicon ${t.icon}"></i><span>${t.label}</span>`;
      btn.addEventListener('click', () => {
        activeTab = t.id;
        render();
      });
      tabsBar.appendChild(btn);
    }

    const body = document.createElement('div');
    body.className = 'settings-tab-content';

    if (activeTab === 'general') {
      body.innerHTML = `
        <div class="settings-section-card">
          <div class="settings-section-title">Workspace &amp; Output</div>
          <div class="field-group">
            <label>Active Workspace Directory</label>
            <div style="display:flex;gap:6px;align-items:center;">
              <input id="set-workspace-dir" type="text" class="field-input" readonly value="${escapeHtmlText(current.workspaceDir || '')}" style="flex:1;cursor:default;" />
              <button id="btn-browse-workspace" type="button" class="mini-action-btn" style="white-space:nowrap;padding:4px 10px;font-size:12px;">Browse...</button>
            </div>
            <div class="field-hint" style="font-size:11px;opacity:0.8;margin-top:3px;">Header chip displays: <strong>${escapeHtmlText(basename(current.workspaceDir || 'workspace'))}</strong></div>
          </div>
          <div class="field-group">
            <label>Verbose Output</label>
            <select id="set-verbose-output" class="field-select">
              <option value="all" ${current.verboseOutput === 'all' ? 'selected' : ''}>Show All (Thinking + Tools + Answer)</option>
              <option value="hide_thinking" ${current.verboseOutput === 'hide_thinking' ? 'selected' : ''}>Hide Thinking (Tools + Answer)</option>
              <option value="answer_only" ${current.verboseOutput === 'answer_only' ? 'selected' : ''}>Minimal (Answer Only — Hide Thinking &amp; Tools)</option>
            </select>
          </div>
          <div class="field-group">
            <label>Follow-up While Streaming</label>
            <select id="set-followup" class="field-select">
              <option value="queue" ${current.followUpBehavior === 'queue' ? 'selected' : ''}>Queue until current turn finishes</option>
              <option value="steer" ${current.followUpBehavior === 'steer' ? 'selected' : ''}>Steer immediately (Cancel &amp; redirect)</option>
            </select>
          </div>
          <div class="field-group">
            <label>Screen Capture Quality</label>
            <select id="set-shot-quality" class="field-select">
              <option value="compressed" ${current.screenshotQuality === 'compressed' ? 'selected' : ''}>Fast JPEG (~200 KB, max 1600px)</option>
              <option value="original" ${current.screenshotQuality === 'original' ? 'selected' : ''}>Lossless PNG (Full resolution)</option>
            </select>
          </div>
        </div>

        <div class="settings-section-card">
          <div class="settings-section-title">Sidebar Layout &amp; Appearance</div>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
            <div class="field-group">
              <label>Dock Edge</label>
              <select id="set-edge" class="field-select">
                <option value="right" ${current.edge === 'right' ? 'selected' : ''}>Right Edge</option>
                <option value="left" ${current.edge === 'left' ? 'selected' : ''}>Left Edge</option>
              </select>
            </div>
            <div class="field-group">
              <label>Font Size (px)</label>
              <input id="set-font-size" type="number" min="11" max="18" class="field-input" value="${current.fontSize}" />
            </div>
            <div class="field-group">
              <label>Width Preset</label>
              <select id="set-width-preset" class="field-select">
                <option value="narrow_15" ${current.widthPreset === 'narrow_15' ? 'selected' : ''}>15% Compact</option>
                <option value="balanced_20" ${current.widthPreset === 'balanced_20' ? 'selected' : ''}>20% Balanced</option>
                <option value="wide_25" ${current.widthPreset === 'wide_25' ? 'selected' : ''}>25% Wide</option>
                <option value="custom" ${current.widthPreset === 'custom' ? 'selected' : ''}>Custom</option>
              </select>
            </div>
            <div class="field-group">
              <label>Height Preset</label>
              <select id="set-height-preset" class="field-select">
                <option value="compact_72" ${current.heightPreset === 'compact_72' ? 'selected' : ''}>72% Floating</option>
                <option value="balanced_78" ${current.heightPreset === 'balanced_78' ? 'selected' : ''}>78% Balanced</option>
                <option value="full" ${current.heightPreset === 'full' ? 'selected' : ''}>Full Height</option>
                <option value="custom" ${current.heightPreset === 'custom' ? 'selected' : ''}>Custom</option>
              </select>
            </div>
          </div>
          <div class="field-group">
            <label id="set-opacity-label">Opacity (${Math.round((current.opacity ?? 1) * 100)}%)</label>
            <input id="set-opacity" type="range" min="70" max="100" value="${Math.round((current.opacity ?? 1) * 100)}" />
          </div>
          <label class="toggle-row">
            <span>Show Git branch &amp; diff glance</span>
            <input id="set-git-glance" type="checkbox" ${current.showGitGlance ? 'checked' : ''} />
          </label>
          <label class="toggle-row">
            <span>Dim slightly when unfocused</span>
            <input id="set-dim-blur" type="checkbox" ${current.dimOnBlur ? 'checked' : ''} />
          </label>
          <label class="toggle-row">
            <span>Auto-hide when unfocused</span>
            <input id="set-auto-hide" type="checkbox" ${current.autoHideOnBlur ? 'checked' : ''} />
          </label>
          <label class="toggle-row">
            <span>Always attach live @screen with prompts</span>
            <input id="set-pin-screen" type="checkbox" ${current.pinLiveScreen ? 'checked' : ''} />
          </label>
        </div>

        <div class="settings-section-card">
          <div class="settings-section-title">Power, Startup &amp; Notifications</div>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
            <div class="field-group">
              <label>Sleep Idle Agent (min, 0 = off)</label>
              <input id="set-idle-sleep" type="number" min="0" max="180" class="field-input" value="${current.idleSleepMinutes}" />
            </div>
            <div class="field-group">
              <label>Annotation Auto-clear (s)</label>
              <input id="set-markup-clear" type="number" min="0" max="120" class="field-input" value="${current.markupAutoClearSeconds}" />
            </div>
          </div>
          <label class="toggle-row">
            <span>Launch at system login (minimized to tray)</span>
            <input id="set-launch-login" type="checkbox" ${current.launchAtLogin ? 'checked' : ''} />
          </label>
          <label class="toggle-row">
            <span>Audio chime on completion &amp; approvals</span>
            <input id="set-sound-cues" type="checkbox" ${current.soundCues ? 'checked' : ''} />
          </label>
          <label class="toggle-row">
            <span>Flash taskbar on approval request</span>
            <input id="set-flash-attn" type="checkbox" ${current.flashOnAttention ? 'checked' : ''} />
          </label>
          <label class="toggle-row">
            <span>Desktop notification when hidden</span>
            <input id="set-bg-notify" type="checkbox" ${current.backgroundNotifications ? 'checked' : ''} />
          </label>
        </div>

        <div class="diag-card">
          <div class="diag-card-top">
            <strong>App &amp; Updates</strong>
            <span id="app-version-badge" class="badge">v...</span>
          </div>
          <div id="app-update-status" class="diag-card-sub" style="margin:4px 0 6px;">Checking update status...</div>
          <div style="display:flex;gap:6px;flex-wrap:wrap;">
            <button id="btn-check-updates" type="button" class="mini-action-btn">Check for Updates</button>
            <button id="btn-install-updates" type="button" class="mini-action-btn primary hidden">Download Update</button>
          </div>
        </div>
      `;
    } else if (activeTab === 'agent') {
      body.innerHTML = `
        <div class="settings-section-card">
          <div class="settings-section-title">ACP Harness</div>
          <div class="field-group">
            <label>Default ACP Agent</label>
            <select id="set-harness" class="field-select">
              ${HARNESS_LIST.map(
                (h) =>
                  `<option value="${h.id}" ${h.id === current.harness ? 'selected' : ''}>${escapeHtmlText(h.label)}</option>`,
              ).join('')}
            </select>
          </div>
          <div class="diag-list" id="diag-list"></div>
        </div>

        <div class="settings-section-card">
          <div class="settings-section-title" style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
            <span>Computer-Use MCP Integration</span>
            <span class="badge" style="${current.mcpComputerUseEnabled ? 'color:#4ade80;border-color:rgba(74,222,128,0.4);' : ''}">
              ${current.mcpComputerUseEnabled ? 'Integrated (ACP Only)' : 'Off'}
            </span>
          </div>
          <div class="settings-hint">
            Injected per session via ACP <code>mcpServers</code> across all harnesses. Standalone CLI sessions outside Chat Overlay automatically keep this MCP off.
          </div>
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-top:2px;">
            <button id="btn-toggle-mcp-now" type="button" class="mini-action-btn ${current.mcpComputerUseEnabled ? 'danger' : 'primary'}">
              ${current.mcpComputerUseEnabled ? 'Disconnect MCP' : 'Integrate Computer-Use MCP'}
            </button>
            <button id="btn-test-mcp-tools" type="button" class="mini-action-btn" ${mcpTesting ? 'disabled' : ''}>
              ${mcpTesting ? 'Probing MCP Tools...' : 'Test MCP Tools'}
            </button>
          </div>
          <div id="mcp-health-output" class="mcp-health-list"></div>
        </div>

        <div class="settings-section-card">
          <div class="settings-section-title">Permissions, Desktop Control &amp; Local Revert</div>
          <div class="field-group">
            <label>Tool Permission Policy</label>
            <select id="set-perm-policy" class="field-select">
              <option value="auto_read" ${current.permissionPolicy === 'auto_read' ? 'selected' : ''}>Auto-approve Read-Only (Recommended)</option>
              <option value="auto_workspace" ${current.permissionPolicy === 'auto_workspace' ? 'selected' : ''}>Auto-approve Workspace Edits &amp; Reads</option>
              <option value="ask" ${current.permissionPolicy === 'ask' ? 'selected' : ''}>Ask before every tool</option>
              <option value="yolo" ${current.permissionPolicy === 'yolo' ? 'selected' : ''}>Auto-approve all tools</option>
            </select>
          </div>
          <div class="field-group">
            <label>Desktop Control Policy</label>
            <select id="set-desktop-mode" class="field-select">
              <option value="confirm" ${current.desktopControlMode === 'confirm' ? 'selected' : ''}>Confirm UI / OS actions (Recommended)</option>
              <option value="preview_auto" ${current.desktopControlMode === 'preview_auto' ? 'selected' : ''}>Visual Preview + Auto-Run</option>
              <option value="auto" ${current.desktopControlMode === 'auto' ? 'selected' : ''}>Auto-run immediately</option>
              <option value="off" ${current.desktopControlMode === 'off' ? 'selected' : ''}>Disabled</option>
            </select>
          </div>
          <label class="toggle-row">
            <span>Auto-approve quick desktop actions</span>
            <input id="set-auto-desktop" type="checkbox" ${current.autoApproveDesktopActions ? 'checked' : ''} />
          </label>
          <div class="diag-card-sub" style="margin-top:2px;">${
            desktopCaps
              ? `Drivers: ${escapeHtmlText(desktopCaps.platform)} · Input: ${escapeHtmlText(desktopCaps.inputDriver || 'unavailable')} · Theme: ${desktopCaps.themeControl ? 'ready' : 'n/a'} · Audio: ${desktopCaps.audioControl ? 'ready' : 'n/a'}${desktopCaps.notes ? ` · ${escapeHtmlText(desktopCaps.notes)}` : ''}`
              : 'Detecting desktop input drivers...'
          }</div>
          <div class="field-group">
            <label>Local Revert Mode (Git Checkpoint · Client Only)</label>
            <select id="set-revert-mode" class="field-select">
              <option value="workspace_and_chat" ${current.revertMode === 'workspace_and_chat' ? 'selected' : ''}>Workspace Files + Local Chat (Git Checkpoint)</option>
              <option value="chat_only" ${current.revertMode === 'chat_only' ? 'selected' : ''}>Local Chat Only (Leave Files Untouched)</option>
            </select>
          </div>
          <div style="display:flex;justify-content:flex-start;">
            <button id="btn-clear-trusted" type="button" class="mini-action-btn">Clear Remembered Tool Approvals</button>
          </div>
        </div>
      `;

      const mcpHealthEl = body.querySelector<HTMLElement>('#mcp-health-output')!;
      if (mcpHealth) {
        for (const item of mcpHealth) {
          const row = document.createElement('div');
          row.className = 'mcp-health-row';
          row.innerHTML = `
            <span style="min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">
              <strong>${escapeHtmlText(item.tool)}</strong> · ${escapeHtmlText(item.detail)}
            </span>
            <span class="${item.ok ? 'ok' : 'err'}" style="white-space:nowrap;font-weight:500;">
              ${item.ok ? `OK (${item.latencyMs}ms)` : `FAIL (${item.latencyMs}ms)`}
            </span>
          `;
          mcpHealthEl.appendChild(row);
        }
      }

      body.querySelector('#btn-toggle-mcp-now')?.addEventListener('click', async () => {
        const nextVal = !current.mcpComputerUseEnabled;
        current = await opts.onUpdateSettings({ mcpComputerUseEnabled: nextVal });
        render();
      });

      body.querySelector('#btn-test-mcp-tools')?.addEventListener('click', async () => {
        mcpTesting = true;
        render();
        try {
          mcpHealth = await window.agentOverlay.testMcpTools();
        } finally {
          mcpTesting = false;
          if (opts.container.isConnected) render();
        }
      });

      body.querySelector('#btn-clear-trusted')?.addEventListener('click', async (e) => {
        const b = e.currentTarget as HTMLButtonElement;
        await window.agentOverlay.clearSessionAllowedTools();
        b.textContent = 'Cleared ✓';
      });

      const diagList = body.querySelector<HTMLElement>('#diag-list')!;
      if (diagnosticsLoading) {
        const loading = document.createElement('div');
        loading.className = 'diag-card-sub';
        loading.textContent = 'Checking installed ACP harnesses...';
        diagList.appendChild(loading);
      }
      for (const d of diagnostics) {
        const card = document.createElement('div');
        card.className = 'diag-card';
        const top = document.createElement('div');
        top.className = 'diag-card-top';
        const left = document.createElement('div');
        const testState = harnessAcpState.get(d.id);
        const dotCls = testState
          ? testState.ok
            ? 'ready'
            : 'error'
          : d.installed || d.viaRunner
            ? 'warming'
            : 'error';
        left.innerHTML = `<span class="harness-dot ${dotCls}" style="display:inline-block;margin-right:6px;"></span><strong>${escapeHtmlText(d.label)}</strong>`;

        const btns = document.createElement('div');
        btns.style.cssText = 'display:inline-flex;align-items:center;gap:5px;';

        const pingBtn = document.createElement('button');
        pingBtn.type = 'button';
        pingBtn.className = 'mini-action-btn';
        pingBtn.textContent = testState
          ? testState.ok
            ? `OK ${testState.latencyMs}ms`
            : 'Failed'
          : d.installed || d.viaRunner
            ? 'Test ACP'
            : 'Missing';
        pingBtn.disabled = !d.installed && !d.viaRunner;

        const detail = document.createElement('div');
        detail.className = 'diag-card-sub';
        detail.textContent = testState
          ? testState.ok
            ? `${testState.message || 'Ready'} · ${testState.latencyMs}ms`
            : testState.message || 'ACP handshake failed'
          : d.installed
            ? `${d.resolvedPath}${d.version ? ` (${d.version})` : ''}`
            : d.viaRunner
              ? `Auto-run via ${d.resolvedPath}`
              : `${d.resolvedPath} not found on PATH`;

        pingBtn.addEventListener('click', async () => {
          pingBtn.disabled = true;
          pingBtn.textContent = 'Testing...';
          const res = await window.agentOverlay.testHarness(d.id);
          harnessAcpState.set(d.id, {
            tested: true,
            ok: res.ok,
            latencyMs: res.latencyMs,
            message: res.message,
          });
          render();
        });

        if (!d.installed && (d.npmPackage || d.standaloneInstaller)) {
          const installBtn = document.createElement('button');
          installBtn.type = 'button';
          installBtn.className = 'mini-action-btn primary';
          installBtn.textContent = d.standaloneInstaller ? 'Install Standalone' : 'Install';
          installBtn.addEventListener('click', async () => {
            installBtn.disabled = true;
            installBtn.textContent = 'Installing...';
            const res = await window.agentOverlay.installHarness(d.id);
            detail.textContent = res.message;
            if (res.ok) {
              diagnostics = await window.agentOverlay.inspectHarnesses();
              render();
            } else {
              installBtn.disabled = false;
              installBtn.textContent = 'Retry';
            }
          });
          btns.appendChild(installBtn);
        }

        btns.appendChild(pingBtn);
        top.append(left, btns);
        card.append(top, detail);
        diagList.appendChild(card);
      }
    } else if (activeTab === 'voice') {
      const providers = speechStatus?.cloudProviders;
      const cloudReadyList = providers
        ? [
            providers.gemini ? 'Gemini' : '',
            providers.openai ? 'OpenAI' : '',
            providers.groq ? 'Groq' : '',
            providers.dashscope ? 'DashScope/Qwen' : '',
          ].filter(Boolean)
        : [];
      const activeEntry = speechStatus?.models?.find((m) => m.active);
      body.innerHTML = `
        <div class="settings-section-card">
          <div class="settings-section-title">Speech Routing &amp; Language</div>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;">
            <div class="field-group">
              <label>Recognition Mode</label>
              <select id="set-speech-mode" class="field-select">
                <option value="auto" ${current.speechMode === 'auto' ? 'selected' : ''}>Auto (Cloud → Local)</option>
                <option value="local" ${current.speechMode === 'local' ? 'selected' : ''}>Local ASR Only</option>
                <option value="cloud" ${current.speechMode === 'cloud' ? 'selected' : ''}>Cloud API Only</option>
              </select>
            </div>
            <div class="field-group">
              <label>Language Hint</label>
              <select id="set-speech-lang" class="field-select">
                <option value="auto" ${current.speechLanguage === 'auto' ? 'selected' : ''}>Auto-detect</option>
                <option value="en-US" ${current.speechLanguage === 'en-US' ? 'selected' : ''}>English (en-US)</option>
                <option value="vi-VN" ${current.speechLanguage === 'vi-VN' ? 'selected' : ''}>Vietnamese (vi-VN)</option>
                <option value="zh-CN" ${current.speechLanguage === 'zh-CN' ? 'selected' : ''}>Chinese (zh-CN)</option>
                <option value="ja-JP" ${current.speechLanguage === 'ja-JP' ? 'selected' : ''}>Japanese (ja-JP)</option>
                <option value="ko-KR" ${current.speechLanguage === 'ko-KR' ? 'selected' : ''}>Korean (ko-KR)</option>
                <option value="es-ES" ${current.speechLanguage === 'es-ES' ? 'selected' : ''}>Spanish (es-ES)</option>
                <option value="fr-FR" ${current.speechLanguage === 'fr-FR' ? 'selected' : ''}>French (fr-FR)</option>
                <option value="de-DE" ${current.speechLanguage === 'de-DE' ? 'selected' : ''}>German (de-DE)</option>
                <option value="pt-BR" ${current.speechLanguage === 'pt-BR' ? 'selected' : ''}>Portuguese (pt-BR)</option>
              </select>
            </div>
          </div>
          <label class="toggle-row">
            <span>Read assistant replies aloud after voice prompts</span>
            <input id="set-auto-speak" type="checkbox" ${current.autoSpeakReplies ? 'checked' : ''} />
          </label>
        </div>

        <div class="settings-section-card">
          <div class="settings-section-title">Cloud Speech Providers (Zero Local Storage)</div>
          <div class="field-hint" style="font-size:11.5px;">
            Active keys: <strong>${cloudReadyList.length ? cloudReadyList.join(', ') : 'None configured'}</strong>
          </div>
          <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
            <select id="set-cloud-provider" class="field-select" style="width:auto;min-width:140px;">
              <option value="gemini">Google Gemini</option>
              <option value="openai">OpenAI Whisper</option>
              <option value="groq">Groq Whisper Turbo</option>
              <option value="dashscope">Qwen / DashScope ASR</option>
            </select>
            <input id="set-cloud-key" type="password" class="field-input" style="flex:1;min-width:140px;" placeholder="Paste API key..." />
            <button id="btn-save-cloud-key" type="button" class="mini-action-btn primary">Save Key</button>
            <button id="btn-clear-cloud-key" type="button" class="mini-action-btn danger">Clear</button>
          </div>
          <div id="voice-cloud-msg" class="field-hint" style="font-size:11px;min-height:12px;"></div>
        </div>

        <div class="settings-section-card">
          <div class="settings-section-title">Local Inference Engines &amp; Models</div>
          <div class="diag-card-sub">
            whisper.cpp: <strong>${speechStatus?.runtimes?.whisperCpp?.installed ? 'Installed' : 'On demand'}</strong> ·
            sherpa-onnx: <strong>${speechStatus?.runtimes?.sherpaOnnx?.installed ? 'Installed' : 'On demand'}</strong>
          </div>
          <div class="diag-card-sub">
            Active model: <strong>${activeEntry ? escapeHtmlText(activeEntry.label) : 'None downloaded'}</strong>
            ${speechStatus?.installedModels?.length ? ` (${speechStatus.installedModels.length} ready)` : ''}
          </div>
          <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:2px;">
            <button id="btn-setup-local-speech" type="button" class="mini-action-btn primary">Manage Engines &amp; Models...</button>
            <button id="btn-open-voice-picker" type="button" class="mini-action-btn">Full Voice Wizard...</button>
          </div>
        </div>

        <div class="settings-section-card">
          <div class="settings-section-title">Custom Local Server / CLI (Optional)</div>
          <div class="field-group">
            <label>HTTP Server Endpoint</label>
            <input id="set-local-speech-url" type="text" class="field-input" placeholder="http://127.0.0.1:8080/inference" value="${escapeHtmlText(current.localSpeechUrl || '')}" />
          </div>
          <div class="field-group">
            <label>CLI Command Template</label>
            <input id="set-local-speech-cmd" type="text" class="field-input" placeholder="whisper-cli -f {file}" value="${escapeHtmlText(current.localSpeechCommand || '')}" />
          </div>
        </div>
      `;

      const msgEl = body.querySelector<HTMLElement>('#voice-cloud-msg')!;
      const provSel = body.querySelector<HTMLSelectElement>('#set-cloud-provider')!;
      const keyInp = body.querySelector<HTMLInputElement>('#set-cloud-key')!;
      body.querySelector('#btn-save-cloud-key')?.addEventListener('click', async () => {
        const res = await window.agentOverlay.saveCloudSpeechKey(
          provSel.value as CloudSpeechProvider,
          keyInp.value,
        );
        if (!res.ok) {
          msgEl.textContent = res.error || 'Failed to save key';
          msgEl.style.color = '#f87171';
          return;
        }
        keyInp.value = '';
        speechStatus = await window.agentOverlay.getSpeechStatus();
        render();
      });
      body.querySelector('#btn-clear-cloud-key')?.addEventListener('click', async () => {
        await window.agentOverlay.clearCloudSpeechKey(provSel.value as CloudSpeechProvider);
        speechStatus = await window.agentOverlay.getSpeechStatus();
        render();
      });
      body.querySelector('#btn-setup-local-speech')?.addEventListener('click', () => {
        opts.onClose();
        window.dispatchEvent(new CustomEvent('chat-overlay:open-voice-setup'));
      });
      body.querySelector('#btn-open-voice-picker')?.addEventListener('click', () => {
        opts.onClose();
        window.dispatchEvent(new CustomEvent('chat-overlay:open-voice-picker'));
      });
    } else {
      body.innerHTML = `
        <div class="settings-section-card">
          <div class="settings-section-title">Overlay-Only Shortcuts (Active When Chat Focused)</div>
          <div class="shortcut-grid">
            <div class="shortcut-row"><span>Toggle Projects &amp; Threads</span><code>Ctrl+B / Ctrl+H</code></div>
            <div class="shortcut-row"><span>Send in Background Thread</span><code>Ctrl+Enter</code></div>
            <div class="shortcut-row"><span>Toggle Workspace Terminal</span><code>Ctrl+J</code></div>
            <div class="shortcut-row"><span>Diff, Commit &amp; Push Drawer</span><code>Ctrl+D</code></div>
            <div class="shortcut-row"><span>Voice Input (Mic Start / Stop)</span><code>Alt+M / Ctrl+Shift+M</code></div>
            <div class="shortcut-row"><span>New Thread</span><code>Ctrl+N</code></div>
            <div class="shortcut-row"><span>Open / Close Settings</span><code>Ctrl+,</code></div>
            <div class="shortcut-row"><span>Model Picker</span><code>Ctrl+.</code></div>
            <div class="shortcut-row"><span>Cycle Verbose Output</span><code>Ctrl+Shift+V</code></div>
            <div class="shortcut-row"><span>Focus Composer</span><code>Ctrl+L</code></div>
            <div class="shortcut-row"><span>Paste Clipboard Image</span><code>Ctrl+V</code></div>
            <div class="shortcut-row"><span>Local Undo / Redo Revert</span><code>Ctrl+Shift+Z / Y</code></div>
            <div class="shortcut-row"><span>Cancel / Close / Hide</span><code>Esc</code></div>
          </div>
        </div>
        <div class="settings-section-card">
          <div class="settings-section-title">System Global Shortcuts</div>
          <div class="shortcut-grid">
            <div class="shortcut-row"><span>Show / Hide Overlay</span><code>${escapeHtmlText(current.shortcut)}</code></div>
            <div class="shortcut-row"><span>Backup Overlay Toggle</span><code>${escapeHtmlText(current.backupShortcut)}</code></div>
            <div class="shortcut-row"><span>Toggle Ghost Click-Through</span><code>${escapeHtmlText(current.ghostShortcut)}</code></div>
            <div class="shortcut-row"><span>Clipboard Companion</span><code>${escapeHtmlText(current.quickClipboardShortcut)}</code></div>
            <div class="shortcut-row"><span>Desktop Panic Stop</span><code>${escapeHtmlText(current.panicShortcut)}</code></div>
          </div>
        </div>
      `;
    }

    const footer = document.createElement('div');
    footer.className = 'settings-footer';
    const saveStatus = document.createElement('span');
    saveStatus.id = 'settings-save-status';
    saveStatus.className = 'diag-card-sub';
    saveStatus.style.cssText = 'margin:0;flex:1;';
    saveStatus.textContent = 'Changes apply immediately';

    const footerActions = document.createElement('div');
    footerActions.style.cssText = 'display:flex;align-items:center;gap:8px;';

    const snapBtn = document.createElement('button');
    snapBtn.type = 'button';
    snapBtn.className = 'mini-action-btn';
    snapBtn.textContent = 'Snap Sidebar Layout';
    snapBtn.addEventListener('click', async () => {
      await window.agentOverlay.applyWindowLayout(
        current.widthPreset === 'custom' ? 'wide_25' : current.widthPreset,
        current.heightPreset === 'custom' ? 'balanced_78' : current.heightPreset,
      );
    });

    const doneBtn = document.createElement('button');
    doneBtn.type = 'button';
    doneBtn.className = 'perm-btn primary';
    doneBtn.textContent = 'Done';
    doneBtn.addEventListener('click', async () => {
      await flushDebouncedPatch();
      opts.onClose();
    });

    footerActions.append(snapBtn, doneBtn);
    footer.append(saveStatus, footerActions);
    opts.container.append(tabsBar, body, footer);

    if (activeTab === 'general') {
      const bindSelect = <K extends keyof AppSettings>(sel: string, key: K) => {
        body.querySelector<HTMLSelectElement>(sel)?.addEventListener('change', (e) => {
          const val = (e.currentTarget as HTMLSelectElement).value as AppSettings[K];
          void commitPatch({ [key]: val } as Partial<AppSettings>);
        });
      };
      const bindCheck = <K extends keyof AppSettings>(sel: string, key: K) => {
        body.querySelector<HTMLInputElement>(sel)?.addEventListener('change', (e) => {
          const checked = (e.currentTarget as HTMLInputElement).checked as AppSettings[K];
          void commitPatch({ [key]: checked } as Partial<AppSettings>);
        });
      };

      bindSelect('#set-verbose-output', 'verboseOutput');
      bindSelect('#set-followup', 'followUpBehavior');
      bindSelect('#set-shot-quality', 'screenshotQuality');
      bindSelect('#set-edge', 'edge');
      bindSelect('#set-width-preset', 'widthPreset');
      bindSelect('#set-height-preset', 'heightPreset');
      bindCheck('#set-git-glance', 'showGitGlance');
      bindCheck('#set-dim-blur', 'dimOnBlur');
      bindCheck('#set-auto-hide', 'autoHideOnBlur');
      bindCheck('#set-pin-screen', 'pinLiveScreen');
      bindCheck('#set-launch-login', 'launchAtLogin');
      bindCheck('#set-sound-cues', 'soundCues');
      bindCheck('#set-flash-attn', 'flashOnAttention');
      bindCheck('#set-bg-notify', 'backgroundNotifications');

      const opacityInput = body.querySelector<HTMLInputElement>('#set-opacity');
      const opacityLabel = body.querySelector<HTMLElement>('#set-opacity-label');
      opacityInput?.addEventListener('input', () => {
        const pct = Number(opacityInput.value) || 100;
        if (opacityLabel) opacityLabel.textContent = `Opacity (${pct}%)`;
        scheduleDebouncedPatch({ opacity: pct / 100 });
      });

      const fontInput = body.querySelector<HTMLInputElement>('#set-font-size');
      fontInput?.addEventListener('input', () => {
        const px = Math.min(18, Math.max(11, Number(fontInput.value) || 13));
        scheduleDebouncedPatch({ fontSize: px });
      });

      const idleInput = body.querySelector<HTMLInputElement>('#set-idle-sleep');
      idleInput?.addEventListener('input', () => {
        const mins = Math.max(0, Number(idleInput.value) || 0);
        scheduleDebouncedPatch({ idleSleepMinutes: mins });
      });

      const markupInput = body.querySelector<HTMLInputElement>('#set-markup-clear');
      markupInput?.addEventListener('input', () => {
        const secs = Math.max(0, Number(markupInput.value) || 0);
        scheduleDebouncedPatch({ markupAutoClearSeconds: secs });
      });
    } else if (activeTab === 'agent') {
      body.querySelector<HTMLSelectElement>('#set-harness')?.addEventListener('change', (e) => {
        void commitPatch({ harness: (e.currentTarget as HTMLSelectElement).value as HarnessKind });
      });
      body.querySelector<HTMLSelectElement>('#set-perm-policy')?.addEventListener('change', (e) => {
        const policy = (e.currentTarget as HTMLSelectElement).value as PermissionPolicy;
        void commitPatch({ permissionPolicy: policy, autoApprovePermissions: policy === 'yolo' });
      });
      body.querySelector<HTMLSelectElement>('#set-desktop-mode')?.addEventListener('change', (e) => {
        void commitPatch({
          desktopControlMode: (e.currentTarget as HTMLSelectElement).value as DesktopControlMode,
        });
      });
      body.querySelector<HTMLInputElement>('#set-auto-desktop')?.addEventListener('change', (e) => {
        void commitPatch({
          autoApproveDesktopActions: (e.currentTarget as HTMLInputElement).checked,
        });
      });
      body.querySelector<HTMLSelectElement>('#set-revert-mode')?.addEventListener('change', (e) => {
        void commitPatch({ revertMode: (e.currentTarget as HTMLSelectElement).value as RevertMode });
      });
    } else if (activeTab === 'voice') {
      body.querySelector<HTMLSelectElement>('#set-speech-mode')?.addEventListener('change', (e) => {
        void commitPatch({
          speechMode: ((e.currentTarget as HTMLSelectElement).value as AppSettings['speechMode']) || 'auto',
        });
      });
      body.querySelector<HTMLSelectElement>('#set-speech-lang')?.addEventListener('change', (e) => {
        void commitPatch({ speechLanguage: (e.currentTarget as HTMLSelectElement).value || 'auto' });
      });
      body.querySelector<HTMLInputElement>('#set-auto-speak')?.addEventListener('change', (e) => {
        void commitPatch({ autoSpeakReplies: (e.currentTarget as HTMLInputElement).checked });
      });
      body.querySelector<HTMLInputElement>('#set-local-speech-url')?.addEventListener('input', (e) => {
        scheduleDebouncedPatch({
          localSpeechUrl: (e.currentTarget as HTMLInputElement).value.trim(),
        });
      });
      body.querySelector<HTMLInputElement>('#set-local-speech-cmd')?.addEventListener('input', (e) => {
        scheduleDebouncedPatch({
          localSpeechCommand: (e.currentTarget as HTMLInputElement).value.trim(),
        });
      });
    }

    if (activeTab === 'general') {
      body.querySelector('#btn-browse-workspace')?.addEventListener('click', async () => {
        const chosen = await window.agentOverlay.pickWorkspaceFolder();
        if (chosen) {
          current.workspaceDir = chosen;
          const input = body.querySelector('#set-workspace-dir') as HTMLInputElement;
          if (input) input.value = chosen;
          current = await opts.onUpdateSettings({ workspaceDir: chosen });
          render();
        }
      });

      const verBadge = body.querySelector<HTMLElement>('#app-version-badge');
      const updStatusEl = body.querySelector<HTMLElement>('#app-update-status');
      const checkBtn = body.querySelector<HTMLButtonElement>('#btn-check-updates');
      const installBtn = body.querySelector<HTMLButtonElement>('#btn-install-updates');

      window.agentOverlay.getAppVersion?.().then((v) => {
        if (verBadge) verBadge.textContent = `v${v}`;
      }).catch(() => {});

      const applyUpdateStatus = (st: AppUpdateStatus) => {
        if (!updStatusEl) return;
        updStatusEl.textContent = st.message || 'Ready';
        if (installBtn) {
          if (st.state === 'available') {
            installBtn.classList.remove('hidden');
            installBtn.disabled = false;
            installBtn.textContent = st.version ? `Download v${st.version}` : 'Download Update';
          } else if (st.state === 'downloaded') {
            installBtn.classList.remove('hidden');
            installBtn.disabled = false;
            installBtn.textContent = 'Restart & Install';
          } else if (st.state === 'downloading') {
            installBtn.classList.remove('hidden');
            installBtn.disabled = true;
            installBtn.textContent = `Downloading ${st.percent ?? 0}%`;
          } else {
            installBtn.classList.add('hidden');
          }
        }
      };

      window.agentOverlay.getUpdateStatus?.().then(applyUpdateStatus).catch(() => {});
      const unsubUpd = window.agentOverlay.onUpdateStatus?.((st) => {
        if (!opts.container.isConnected) {
          unsubUpd?.();
          return;
        }
        applyUpdateStatus(st);
      });

      checkBtn?.addEventListener('click', async () => {
        if (checkBtn) {
          checkBtn.disabled = true;
          checkBtn.textContent = 'Checking...';
        }
        try {
          const st = await window.agentOverlay.checkForUpdates();
          applyUpdateStatus(st);
        } finally {
          if (checkBtn) {
            checkBtn.disabled = false;
            checkBtn.textContent = 'Check for Updates';
          }
        }
      });

      installBtn?.addEventListener('click', async () => {
        const cur = await window.agentOverlay.getUpdateStatus();
        if (cur.state === 'downloaded') {
          await window.agentOverlay.installUpdateNow();
        } else if (cur.state === 'available') {
          await window.agentOverlay.downloadUpdate();
        }
      });
    }
  };

  render();
  void window.agentOverlay
    .inspectHarnesses()
    .then((res) => {
      diagnostics = res;
      diagnosticsLoading = false;
      if (activeTab === 'agent' && opts.container.isConnected) render();
      if (current.harness) {
        void window.agentOverlay.testHarness(current.harness).then((testRes) => {
          harnessAcpState.set(current.harness, {
            tested: true,
            ok: testRes.ok,
            latencyMs: testRes.latencyMs,
            message: testRes.message,
          });
          if (activeTab === 'agent' && opts.container.isConnected) render();
        });
      }
    })
    .catch(() => {
      diagnosticsLoading = false;
    });
  void window.agentOverlay
    .getDesktopCapabilities()
    .then((caps) => {
      desktopCaps = caps;
      if (activeTab === 'agent' && opts.container.isConnected) render();
    })
    .catch(() => {});
  void window.agentOverlay
    .getSpeechStatus?.()
    .then((st) => {
      speechStatus = st;
      if (activeTab === 'voice' && opts.container.isConnected) render();
    })
    .catch(() => {});
}
