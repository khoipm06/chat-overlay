import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import type { GitActionResult } from '../shared/types';
import { appDataDir } from './app-paths';

const execFileAsync = promisify(execFile);
const GIT_TIMEOUT_MS = 20_000;

export interface WorktreeListEntry {
  path: string;
  branch: string;
  head: string;
  isMain: boolean;
}

export async function getRepoRootAndBranch(
  dir: string,
): Promise<{ root: string; branch: string } | null> {
  try {
    const { stdout: rootOut } = await execFileAsync('git', ['rev-parse', '--show-toplevel'], {
      cwd: dir,
      timeout: 5000,
    });
    const root = rootOut.trim();
    if (!root) return null;
    let branch = 'HEAD';
    try {
      const { stdout: brOut } = await execFileAsync(
        'git',
        ['-C', dir, 'symbolic-ref', '--short', 'HEAD'],
        { timeout: 3000 },
      );
      if (brOut.trim()) branch = brOut.trim();
    } catch {
      try {
        const { stdout: shaOut } = await execFileAsync(
          'git',
          ['-C', dir, 'rev-parse', '--short', 'HEAD'],
          { timeout: 3000 },
        );
        if (shaOut.trim()) branch = shaOut.trim();
      } catch {}
    }
    return { root: path.resolve(root), branch };
  } catch {
    return null;
  }
}

export async function isGitRepo(dir: string): Promise<boolean> {
  return (await getRepoRootAndBranch(dir)) !== null;
}

export async function listGitWorktrees(repoDir: string): Promise<WorktreeListEntry[]> {
  try {
    const { stdout } = await execFileAsync(
      'git',
      ['-C', repoDir, 'worktree', 'list', '--porcelain'],
      { timeout: 5000 },
    );
    const entries: WorktreeListEntry[] = [];
    let cur: Partial<WorktreeListEntry> = {};
    for (const rawLine of stdout.split('\n')) {
      const line = rawLine.trim();
      if (!line) {
        if (cur.path) {
          entries.push({
            path: path.resolve(cur.path),
            branch: cur.branch || 'detached',
            head: cur.head || '',
            isMain: entries.length === 0,
          });
        }
        cur = {};
        continue;
      }
      if (line.startsWith('worktree ')) {
        cur.path = line.slice('worktree '.length).trim();
      } else if (line.startsWith('HEAD ')) {
        cur.head = line.slice('HEAD '.length).trim();
      } else if (line.startsWith('branch ')) {
        cur.branch = line
          .slice('branch '.length)
          .trim()
          .replace(/^refs\/heads\//, '');
      }
    }
    if (cur.path) {
      entries.push({
        path: path.resolve(cur.path),
        branch: cur.branch || 'detached',
        head: cur.head || '',
        isMain: entries.length === 0,
      });
    }
    return entries;
  } catch {
    return [];
  }
}

function sanitizeBranchSlug(raw: string): string {
  return (
    raw
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 28) || 'task'
  );
}

export async function createThreadWorktree(
  repoDir: string,
  threadId: string,
  label?: string,
): Promise<{ ok: boolean; path?: string; branch?: string; baseBranch?: string; error?: string }> {
  const repoInfo = await getRepoRootAndBranch(repoDir);
  if (!repoInfo) {
    return { ok: false, error: 'Selected workspace is not a Git repository.' };
  }
  try {
    await execFileAsync('git', ['-C', repoInfo.root, 'rev-parse', '--verify', 'HEAD'], {
      timeout: 5000,
    });
  } catch {
    return {
      ok: false,
      error: 'Repository has no commits yet. Make an initial commit before using a worktree.',
    };
  }

  const repoHash = crypto.createHash('sha1').update(repoInfo.root).digest('hex').slice(0, 10);
  const shortId = threadId.replace(/[^a-z0-9]/gi, '').slice(-6) || String(Date.now()).slice(-6);
  const slug = sanitizeBranchSlug(label || 'thread');
  const branchName = `chat/${slug}-${shortId}`;
  const worktreesBase = path.join(appDataDir(), 'worktrees', repoHash);
  const destPath = path.join(worktreesBase, `${slug}-${shortId}`);

  try {
    await fs.mkdir(worktreesBase, { recursive: true });
    await fs.rm(destPath, { recursive: true, force: true });
    await execFileAsync(
      'git',
      ['-C', repoInfo.root, 'worktree', 'add', '-b', branchName, destPath, 'HEAD'],
      { timeout: GIT_TIMEOUT_MS },
    );
    return {
      ok: true,
      path: path.resolve(destPath),
      branch: branchName,
      baseBranch: repoInfo.branch,
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function removeThreadWorktree(
  repoDir: string,
  worktreePath: string,
  deleteBranch?: string,
): Promise<{ ok: boolean; message: string }> {
  if (!worktreePath) {
    return { ok: false, message: 'Missing worktree path.' };
  }
  const repoInfo = await getRepoRootAndBranch(repoDir);
  const gitRoot = repoInfo?.root || repoDir;
  try {
    await execFileAsync(
      'git',
      ['-C', gitRoot, 'worktree', 'remove', '--force', worktreePath],
      { timeout: GIT_TIMEOUT_MS },
    ).catch(async () => {
      await fs.rm(worktreePath, { recursive: true, force: true });
      await execFileAsync('git', ['-C', gitRoot, 'worktree', 'prune'], { timeout: 5000 }).catch(
        () => {},
      );
    });
    if (deleteBranch) {
      await execFileAsync('git', ['-C', gitRoot, 'branch', '-D', deleteBranch], {
        timeout: 5000,
      }).catch(() => {});
    }
    return { ok: true, message: `Removed worktree ${path.basename(worktreePath)}` };
  } catch (err) {
    return {
      ok: false,
      message: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function commitWorkspaceChanges(cwd: string, message: string): Promise<GitActionResult> {
  const cleanMsg = (message || '').trim();
  if (!cleanMsg) {
    return { ok: false, message: 'Commit message is required.' };
  }
  try {
    await execFileAsync('git', ['-C', cwd, 'add', '-A'], { timeout: GIT_TIMEOUT_MS });
    const { stdout: statusOut } = await execFileAsync(
      'git',
      ['-C', cwd, 'status', '--porcelain'],
      { timeout: 5000 },
    );
    if (!statusOut.trim()) {
      return { ok: false, message: 'No changes to commit.' };
    }
    await execFileAsync('git', ['-C', cwd, 'commit', '-m', cleanMsg], { timeout: GIT_TIMEOUT_MS });
    const { stdout: shaOut } = await execFileAsync(
      'git',
      ['-C', cwd, 'rev-parse', '--short', 'HEAD'],
      { timeout: 5000 },
    );
    const sha = shaOut.trim();
    return { ok: true, commitSha: sha, message: `Committed (${sha}): ${cleanMsg}` };
  } catch (err) {
    return {
      ok: false,
      message: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function pushWorkspaceBranch(cwd: string): Promise<GitActionResult> {
  try {
    const info = await getRepoRootAndBranch(cwd);
    const branch = info?.branch || 'HEAD';
    const { stdout, stderr } = await execFileAsync(
      'git',
      ['-C', cwd, 'push', '-u', 'origin', branch],
      { timeout: 45_000 },
    );
    return {
      ok: true,
      message: (stdout || stderr || `Pushed ${branch} to origin`).trim().slice(0, 180),
    };
  } catch (err) {
    return {
      ok: false,
      message: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function createGithubPullRequest(
  cwd: string,
  title: string,
  body = '',
): Promise<GitActionResult> {
  const cleanTitle = (title || '').trim();
  if (!cleanTitle) {
    return { ok: false, message: 'Pull request title is required.' };
  }
  try {
    const { stdout } = await execFileAsync(
      'gh',
      ['pr', 'create', '--title', cleanTitle, '--body', body || 'Created from Chat Overlay'],
      { cwd, timeout: 45_000 },
    );
    const prUrl = stdout
      .trim()
      .split('\n')
      .find((line) => /^https?:\/\//i.test(line.trim()))
      ?.trim();
    return {
      ok: true,
      prUrl,
      message: prUrl ? `Created PR: ${prUrl}` : stdout.trim() || 'Pull request created.',
    };
  } catch (err) {
    const raw = err instanceof Error ? err.message : String(err);
    const hint = /ENOENT/i.test(raw)
      ? 'GitHub CLI (`gh`) is not installed. Install `gh` and run `gh auth login` to create PRs.'
      : raw;
    return { ok: false, message: hint };
  }
}
