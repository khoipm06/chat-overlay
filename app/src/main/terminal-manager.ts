import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { TerminalEvent, TerminalStateSnapshot } from '../shared/types';

interface ThreadTerminalSession {
  cwd: string;
  running: boolean;
  output: string;
  history: string[];
  proc: ChildProcess | null;
}

const MAX_OUTPUT_CHARS = 120_000;
const MAX_HISTORY_ITEMS = 50;

function trimOutput(text: string): string {
  if (text.length <= MAX_OUTPUT_CHARS) return text;
  return text.slice(text.length - MAX_OUTPUT_CHARS);
}

function expandHome(inputPath: string): string {
  if (inputPath === '~') return os.homedir();
  if (inputPath.startsWith('~/') || inputPath.startsWith('~\\')) {
    return path.join(os.homedir(), inputPath.slice(2));
  }
  return inputPath;
}

export class TerminalManager {
  private sessions = new Map<string, ThreadTerminalSession>();

  private ensureSession(threadId: string, fallbackCwd: string): ThreadTerminalSession {
    let s = this.sessions.get(threadId);
    if (!s) {
      const initialCwd =
        fallbackCwd && fs.existsSync(fallbackCwd) ? fallbackCwd : os.homedir();
      s = {
        cwd: initialCwd,
        running: false,
        output: '',
        history: [],
        proc: null,
      };
      this.sessions.set(threadId, s);
    }
    return s;
  }

  getState(threadId: string, fallbackCwd: string): TerminalStateSnapshot {
    const s = this.ensureSession(threadId, fallbackCwd);
    return {
      cwd: s.cwd,
      running: s.running,
      output: s.output,
      history: [...s.history],
    };
  }

  syncCwd(threadId: string, nextCwd: string): void {
    const s = this.sessions.get(threadId);
    if (s && !s.running && nextCwd && fs.existsSync(nextCwd)) {
      s.cwd = nextCwd;
    }
  }

  clearOutput(threadId: string, fallbackCwd = os.homedir()): TerminalStateSnapshot {
    const s = this.ensureSession(threadId, fallbackCwd);
    s.output = '';
    return this.getState(threadId, fallbackCwd);
  }

  runCommand(
    threadId: string,
    fallbackCwd: string,
    rawCommand: string,
    onEvent: (ev: TerminalEvent) => void,
  ): TerminalStateSnapshot {
    const s = this.ensureSession(threadId, fallbackCwd);
    const cmd = (rawCommand || '').trim();
    if (!cmd) return this.getState(threadId, fallbackCwd);

    if (s.running && s.proc) {
      const msg = '\n[Command still running — press Stop or Ctrl+C first]\n';
      s.output = trimOutput(s.output + msg);
      onEvent({ threadId, type: 'data', data: msg });
      return this.getState(threadId, fallbackCwd);
    }

    if (s.history[0] !== cmd) {
      s.history = [cmd, ...s.history.filter((h) => h !== cmd)].slice(0, MAX_HISTORY_ITEMS);
    }

    if (cmd === 'clear' || cmd === 'cls') {
      s.output = '';
      onEvent({ threadId, type: 'status', running: false, cwd: s.cwd });
      return this.getState(threadId, fallbackCwd);
    }

    const header = `\n$ ${cmd}\n`;
    s.output = trimOutput(s.output + header);
    onEvent({ threadId, type: 'data', data: header });

    // Built-in `cd` updates persisted directory for subsequent commands in this thread
    const cdMatch = cmd.match(/^cd(?:\s+(.+))?$/);
    if (cdMatch) {
      const rawArg = (cdMatch[1] || '~').trim().replace(/^["']|["']$/g, '');
      const candidate = expandHome(rawArg);
      const resolved = path.isAbsolute(candidate)
        ? path.resolve(candidate)
        : path.resolve(s.cwd, candidate);
      try {
        if (fs.statSync(resolved).isDirectory()) {
          s.cwd = resolved;
          onEvent({ threadId, type: 'status', running: false, cwd: s.cwd });
          onEvent({ threadId, type: 'exit', exitCode: 0, running: false, cwd: s.cwd });
        } else {
          const errMsg = `cd: not a directory: ${rawArg}\n`;
          s.output = trimOutput(s.output + errMsg);
          onEvent({ threadId, type: 'data', data: errMsg });
          onEvent({ threadId, type: 'exit', exitCode: 1, running: false, cwd: s.cwd });
        }
      } catch {
        const errMsg = `cd: no such file or directory: ${rawArg}\n`;
        s.output = trimOutput(s.output + errMsg);
        onEvent({ threadId, type: 'data', data: errMsg });
        onEvent({ threadId, type: 'exit', exitCode: 1, running: false, cwd: s.cwd });
      }
      return this.getState(threadId, fallbackCwd);
    }

    const isWin = process.platform === 'win32';
    const shellBin = isWin ? 'powershell.exe' : process.env.SHELL || '/bin/bash';
    const shellArgs = isWin
      ? ['-NoProfile', '-NonInteractive', '-Command', cmd]
      : ['-lc', cmd];

    s.running = true;
    onEvent({ threadId, type: 'status', running: true, cwd: s.cwd });

    const proc = spawn(shellBin, shellArgs, {
      cwd: fs.existsSync(s.cwd) ? s.cwd : os.homedir(),
      env: {
        ...process.env,
        NO_COLOR: '1',
        FORCE_COLOR: '0',
        TERM: 'dumb',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    s.proc = proc;

    const appendChunk = (buf: Buffer) => {
      const text = buf.toString('utf8');
      if (!text) return;
      s.output = trimOutput(s.output + text);
      onEvent({ threadId, type: 'data', data: text });
    };

    proc.stdout?.on('data', appendChunk);
    proc.stderr?.on('data', appendChunk);
    proc.on('error', (err) => {
      const msg = `\n[spawn error: ${err.message}]\n`;
      s.output = trimOutput(s.output + msg);
      s.running = false;
      s.proc = null;
      onEvent({ threadId, type: 'data', data: msg });
      onEvent({ threadId, type: 'exit', exitCode: 1, running: false, cwd: s.cwd });
    });
    proc.on('close', (code) => {
      s.running = false;
      s.proc = null;
      onEvent({
        threadId,
        type: 'exit',
        exitCode: typeof code === 'number' ? code : 0,
        running: false,
        cwd: s.cwd,
      });
    });

    return this.getState(threadId, fallbackCwd);
  }

  stopCommand(threadId: string): boolean {
    const s = this.sessions.get(threadId);
    if (!s?.proc || !s.running) return false;
    const proc = s.proc;
    try {
      proc.kill('SIGTERM');
    } catch {}
    setTimeout(() => {
      if (s.proc === proc && s.running) {
        try {
          proc.kill('SIGKILL');
        } catch {}
      }
    }, 800);
    return true;
  }

  disposeThread(threadId: string): void {
    this.stopCommand(threadId);
    this.sessions.delete(threadId);
  }

  disposeAll(): void {
    for (const tid of [...this.sessions.keys()]) {
      this.disposeThread(tid);
    }
  }
}
