import type { TerminalEvent, TerminalStateSnapshot } from '../shared/types';
import { escapeHtmlText } from './tool-presenter';

function shortPath(p: string): string {
  const parts = p.replace(/\\/g, '/').split('/').filter(Boolean);
  if (parts.length <= 2) return p;
  return `…/${parts.slice(-2).join('/')}`;
}

export interface TerminalDrawerHandle {
  bindThread: (threadId: string, cwd: string, worktreeBranch?: string | null) => Promise<void>;
  handleEvent: (ev: TerminalEvent) => void;
  focusInput: () => void;
}

export function createTerminalDrawer(
  container: HTMLElement,
  opts: {
    onClose: () => void;
  },
): TerminalDrawerHandle {
  let activeThreadId = 'draft';
  let activeCwd = '';
  let activeBranch: string | null = null;
  let state: TerminalStateSnapshot = { cwd: '', running: false, output: '', history: [] };
  let historyIdx = -1;

  container.innerHTML = `
    <div class="terminal-header">
      <div class="terminal-header-left">
        <i class="codicon codicon-terminal"></i>
        <span class="terminal-title">Terminal</span>
        <span id="term-cwd-pill" class="terminal-cwd-pill"></span>
        <span id="term-running-pill" class="terminal-running-pill hidden">Running</span>
      </div>
      <div class="terminal-header-actions">
        <button id="btn-term-stop" type="button" class="mini-action-btn danger hidden" title="Stop command (Ctrl+C)">Stop</button>
        <button id="btn-term-clear" type="button" class="icon-btn" title="Clear terminal output">
          <i class="codicon codicon-clear-all"></i>
        </button>
        <button id="btn-term-close" type="button" class="icon-btn" title="Hide Terminal (Ctrl+J)">
          <i class="codicon codicon-close"></i>
        </button>
      </div>
    </div>
    <pre id="term-output" class="terminal-output"></pre>
    <div class="terminal-input-row">
      <span class="terminal-prompt-glyph">$</span>
      <input id="term-input" type="text" class="terminal-input" placeholder="Run shell command in active workspace (Enter)..." spellcheck="false" autocomplete="off" />
    </div>
  `;

  const cwdPill = container.querySelector<HTMLElement>('#term-cwd-pill')!;
  const runningPill = container.querySelector<HTMLElement>('#term-running-pill')!;
  const stopBtn = container.querySelector<HTMLButtonElement>('#btn-term-stop')!;
  const clearBtn = container.querySelector<HTMLButtonElement>('#btn-term-clear')!;
  const closeBtn = container.querySelector<HTMLButtonElement>('#btn-term-close')!;
  const outputEl = container.querySelector<HTMLPreElement>('#term-output')!;
  const inputEl = container.querySelector<HTMLInputElement>('#term-input')!;

  const syncHeader = () => {
    const shownCwd = state.cwd || activeCwd || '~';
    cwdPill.textContent = activeBranch ? `${shortPath(shownCwd)} · ${activeBranch}` : shortPath(shownCwd);
    cwdPill.title = shownCwd;
    runningPill.classList.toggle('hidden', !state.running);
    stopBtn.classList.toggle('hidden', !state.running);
  };

  const renderOutput = (scrollToBottom = true) => {
    if (!state.output.trim()) {
      outputEl.innerHTML = `<span class="terminal-empty">Ready in ${escapeHtmlText(shortPath(state.cwd || activeCwd || '~'))}. Run tests, builds, or git commands without leaving the overlay.</span>`;
    } else {
      outputEl.textContent = state.output;
    }
    if (scrollToBottom) {
      outputEl.scrollTop = outputEl.scrollHeight;
    }
  };

  stopBtn.addEventListener('click', async () => {
    await window.agentOverlay.stopTerminalCommand(activeThreadId);
  });

  clearBtn.addEventListener('click', async () => {
    state = await window.agentOverlay.clearTerminalOutput(activeThreadId, activeCwd);
    renderOutput(true);
  });

  closeBtn.addEventListener('click', () => opts.onClose());

  inputEl.addEventListener('keydown', async (e) => {
    if (e.ctrlKey && e.key.toLowerCase() === 'c' && state.running) {
      e.preventDefault();
      await window.agentOverlay.stopTerminalCommand(activeThreadId);
      return;
    }
    if (e.key === 'ArrowUp') {
      if (state.history.length > 0) {
        e.preventDefault();
        historyIdx = Math.min(state.history.length - 1, historyIdx + 1);
        inputEl.value = state.history[historyIdx] || '';
      }
      return;
    }
    if (e.key === 'ArrowDown') {
      if (historyIdx > 0) {
        e.preventDefault();
        historyIdx--;
        inputEl.value = state.history[historyIdx] || '';
      } else if (historyIdx === 0) {
        e.preventDefault();
        historyIdx = -1;
        inputEl.value = '';
      }
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      const cmd = inputEl.value.trim();
      if (!cmd) return;
      inputEl.value = '';
      historyIdx = -1;
      state = await window.agentOverlay.runTerminalCommand(activeThreadId, activeCwd, cmd);
      syncHeader();
      renderOutput(true);
    }
  });

  return {
    bindThread: async (threadId, cwd, worktreeBranch = null) => {
      activeThreadId = threadId || 'draft';
      activeCwd = cwd;
      activeBranch = worktreeBranch;
      historyIdx = -1;
      state = await window.agentOverlay.getTerminalState(activeThreadId, activeCwd);
      syncHeader();
      renderOutput(true);
    },
    handleEvent: (ev) => {
      if (ev.threadId !== activeThreadId) return;
      if (typeof ev.running === 'boolean') state.running = ev.running;
      if (ev.cwd) state.cwd = ev.cwd;
      if (ev.type === 'data' && ev.data) {
        state.output += ev.data;
        if (state.output.length > 120_000) {
          state.output = state.output.slice(state.output.length - 120_000);
        }
        renderOutput(true);
      } else if (ev.type === 'exit') {
        state.running = false;
        if (typeof ev.exitCode === 'number' && ev.exitCode !== 0) {
          state.output += `\n[exit ${ev.exitCode}]\n`;
          renderOutput(true);
        }
      }
      syncHeader();
    },
    focusInput: () => {
      inputEl.focus();
    },
  };
}
