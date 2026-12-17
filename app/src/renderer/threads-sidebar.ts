import type {
  ProjectEntry,
  ThreadLifecycle,
  ThreadRecord,
  ThreadStateSnapshot,
} from '../shared/types';
import { HARNESS_LIST } from '../shared/types';
import { escapeHtmlText } from './tool-presenter';

function shortElapsed(ms: number): string {
  const secs = Math.max(0, Math.floor(ms / 1000));
  if (secs < 60) return `${secs}s`;
  const mins = Math.floor(secs / 60);
  const rem = secs % 60;
  return `${mins}m${rem > 0 ? ` ${rem}s` : ''}`;
}

function relativeAge(ts: number): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return 'now';
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h`;
  return `${Math.floor(hrs / 24)}d`;
}

function shortHarnessName(id: string): string {
  const meta = HARNESS_LIST.find((h) => h.id === id);
  if (!meta) return id;
  return meta.label.replace(/\s*\(ACP\)$/i, '');
}

export interface ThreadsSidebarCallbacks {
  onSelectThread: (threadId: string) => void;
  onCreateThread: (projectId: string) => void;
  onAddProject: () => void;
  onRemoveProject: (projectId: string) => void;
  onToggleProjectCollapsed: (projectId: string) => void;
  onSyncProject: (projectId: string) => void;
  onUpdateThread: (
    threadId: string,
    patch: { title?: string; pinned?: boolean; lifecycle?: ThreadLifecycle },
  ) => void;
  onDeleteThread: (threadId: string) => void;
  onCloseDrawer: () => void;
}

export interface ThreadsSidebarHandle {
  update: (snapshot: ThreadStateSnapshot) => void;
  setVisibilityState: (overlayVisible: boolean, sidebarOpen: boolean) => void;
  destroy: () => void;
}

export function createThreadsSidebar(
  container: HTMLElement,
  callbacks: ThreadsSidebarCallbacks,
): ThreadsSidebarHandle {
  let snapshot: ThreadStateSnapshot = {
    projects: [],
    threads: [],
    activeProjectId: null,
    activeThreadId: null,
  };
  let filterLifecycle: ThreadLifecycle = 'active';
  let searchQuery = '';
  let renamingThreadId: string | null = null;
  let overlayVisible = !document.hidden;
  let sidebarOpen = false;
  let tickerTimer: number | null = null;

  const stopTicker = () => {
    if (tickerTimer !== null) {
      window.clearInterval(tickerTimer);
      tickerTimer = null;
    }
  };

  const syncTicker = () => {
    const hasWorking = snapshot.threads.some((t) => t.status === 'working');
    if (overlayVisible && sidebarOpen && hasWorking) {
      if (tickerTimer === null) {
        tickerTimer = window.setInterval(() => {
          container.querySelectorAll<HTMLElement>('[data-working-since]').forEach((el) => {
            const since = Number(el.dataset.workingSince || 0);
            if (since > 0) {
              el.textContent = shortElapsed(Date.now() - since);
            }
          });
        }, 1000);
      }
    } else {
      stopTicker();
    }
  };

  const createThreadRow = (t: ThreadRecord, projName?: string): HTMLElement => {
    const row = document.createElement('div');
    const isActive = t.id === snapshot.activeThreadId;
    row.className = `thread-row${isActive ? ' active' : ''}${t.unread ? ' unread' : ''}`;
    row.dataset.threadId = t.id;

    // Status glyph column
    const glyph = document.createElement('span');
    glyph.className = `thread-status-glyph status-${t.status}`;
    if (t.status === 'working') {
      glyph.innerHTML = '<i class="codicon codicon-loading codicon-modifier-spin"></i>';
    } else if (t.status === 'waiting_approval') {
      glyph.innerHTML = '<span class="status-dot-amber"></span>';
      glyph.title = 'Waiting for approval';
    } else if (t.status === 'error') {
      glyph.innerHTML = '<span class="status-dot-red"></span>';
      glyph.title = t.statusLabel || 'Error';
    } else if (t.unread || t.status === 'done') {
      glyph.innerHTML = '<span class="status-dot-green"></span>';
    } else if (t.worktree?.enabled) {
      glyph.innerHTML = '<i class="codicon codicon-git-branch"></i>';
    } else {
      glyph.innerHTML = '<i class="codicon codicon-comment-discussion"></i>';
    }

    // Center info
    const info = document.createElement('div');
    info.className = 'thread-row-main';

    if (renamingThreadId === t.id) {
      const inp = document.createElement('input');
      inp.type = 'text';
      inp.className = 'thread-rename-input';
      inp.value = t.title || 'Untitled';
      let done = false;
      const finish = (save: boolean) => {
        if (done) return;
        done = true;
        renamingThreadId = null;
        const next = inp.value.trim();
        if (save && next && next !== t.title) {
          callbacks.onUpdateThread(t.id, { title: next });
        } else {
          render();
        }
      };
      inp.addEventListener('click', (e) => e.stopPropagation());
      inp.addEventListener('keydown', (e) => {
        e.stopPropagation();
        if (e.key === 'Enter') {
          e.preventDefault();
          finish(true);
        } else if (e.key === 'Escape') {
          e.preventDefault();
          finish(false);
        }
      });
      inp.addEventListener('blur', () => finish(true));
      info.appendChild(inp);
      requestAnimationFrame(() => {
        inp.focus();
        inp.select();
      });
    } else {
      const titleLine = document.createElement('div');
      titleLine.className = 'thread-row-title';
      titleLine.textContent = t.title || 'New thread';
      titleLine.title = t.title || 'New thread';

      const metaLine = document.createElement('div');
      metaLine.className = 'thread-row-meta';

      const metaParts: string[] = [];
      if (projName) {
        metaParts.push(`<span class="thread-meta-tag">${escapeHtmlText(projName)}</span>`);
      }
      if (t.worktree?.enabled && t.worktree.branch) {
        metaParts.push(
          `<span class="thread-meta-wt" title="${escapeHtmlText(t.worktree.branch)}"><i class="codicon codicon-git-branch"></i>${escapeHtmlText(t.worktree.branch.replace(/^chat\//, ''))}</span>`,
        );
      }
      metaParts.push(`<span>${escapeHtmlText(shortHarnessName(t.harness))}</span>`);

      if (t.status === 'working' && t.busyStartedAt) {
        metaParts.push(
          `<span class="thread-live-timer" data-working-since="${t.busyStartedAt}">${shortElapsed(Date.now() - t.busyStartedAt)}</span>`,
        );
      } else if (t.status === 'waiting_approval') {
        metaParts.push('<span class="thread-meta-approval">Approval</span>');
      } else {
        metaParts.push(`<span>${relativeAge(t.updatedAt)}</span>`);
      }

      metaLine.innerHTML = metaParts.join('<span class="thread-meta-sep">·</span>');
      info.append(titleLine, metaLine);
    }

    // Hover actions
    const actions = document.createElement('div');
    actions.className = 'thread-row-actions';

    const pinBtn = document.createElement('button');
    pinBtn.type = 'button';
    pinBtn.className = `icon-btn${t.pinned ? ' active' : ''}`;
    pinBtn.title = t.pinned ? 'Unpin thread' : 'Pin thread';
    pinBtn.innerHTML = '<i class="codicon codicon-pinned"></i>';
    pinBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      callbacks.onUpdateThread(t.id, { pinned: !t.pinned });
    });

    const settleBtn = document.createElement('button');
    settleBtn.type = 'button';
    settleBtn.className = 'icon-btn';
    settleBtn.title = t.lifecycle === 'settled' ? 'Reopen to Active' : 'Mark Settled';
    settleBtn.innerHTML = `<i class="codicon codicon-${t.lifecycle === 'settled' ? 'history' : 'check'}"></i>`;
    settleBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      callbacks.onUpdateThread(t.id, {
        lifecycle: t.lifecycle === 'settled' ? 'active' : 'settled',
      });
    });

    const renBtn = document.createElement('button');
    renBtn.type = 'button';
    renBtn.className = 'icon-btn';
    renBtn.title = 'Rename thread';
    renBtn.innerHTML = '<i class="codicon codicon-edit"></i>';
    renBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      renamingThreadId = t.id;
      render();
    });

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'icon-btn';
    delBtn.title = t.worktree?.enabled ? 'Delete thread & worktree' : 'Delete thread';
    delBtn.innerHTML = '<i class="codicon codicon-trash"></i>';
    delBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      callbacks.onDeleteThread(t.id);
    });

    actions.append(pinBtn, settleBtn, renBtn, delBtn);
    row.append(glyph, info, actions);

    row.addEventListener('click', () => {
      if (renamingThreadId === t.id) return;
      callbacks.onSelectThread(t.id);
    });

    return row;
  };

  const render = () => {
    container.innerHTML = '';

    // Top bar inside sidebar
    const head = document.createElement('div');
    head.className = 'sidebar-header';
    head.innerHTML = '<span class="sidebar-title">Threads</span>';

    const headBtns = document.createElement('div');
    headBtns.className = 'sidebar-header-actions';

    const addProjBtn = document.createElement('button');
    addProjBtn.type = 'button';
    addProjBtn.className = 'mini-action-btn';
    addProjBtn.title = 'Add project workspace folder';
    addProjBtn.innerHTML = '<i class="codicon codicon-add"></i><span>Project</span>';
    addProjBtn.addEventListener('click', callbacks.onAddProject);

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'icon-btn sidebar-drawer-close';
    closeBtn.title = 'Close sidebar (Ctrl+B)';
    closeBtn.innerHTML = '<i class="codicon codicon-close"></i>';
    closeBtn.addEventListener('click', callbacks.onCloseDrawer);

    headBtns.append(addProjBtn, closeBtn);
    head.appendChild(headBtns);

    // Search + Active/Settled tabs
    const controls = document.createElement('div');
    controls.className = 'sidebar-controls';

    const searchWrap = document.createElement('div');
    searchWrap.className = 'sidebar-search-wrap';
    const searchInp = document.createElement('input');
    searchInp.type = 'text';
    searchInp.className = 'sidebar-search-input';
    searchInp.placeholder = 'Filter threads or branches...';
    searchInp.value = searchQuery;
    searchInp.addEventListener('input', () => {
      searchQuery = searchInp.value;
      renderListOnly();
    });
    searchWrap.appendChild(searchInp);

    const tabs = document.createElement('div');
    tabs.className = 'sidebar-lifecycle-tabs';
    const activeCount = snapshot.threads.filter((t) => t.lifecycle === 'active').length;
    const settledCount = snapshot.threads.filter((t) => t.lifecycle === 'settled').length;

    for (const [key, label, count] of [
      ['active', 'Active', activeCount],
      ['settled', 'Settled', settledCount],
    ] as const) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = `sidebar-tab-btn${filterLifecycle === key ? ' active' : ''}`;
      b.textContent = `${label} (${count})`;
      b.addEventListener('click', () => {
        filterLifecycle = key;
        render();
      });
      tabs.appendChild(b);
    }

    controls.append(searchWrap, tabs);

    const scrollArea = document.createElement('div');
    scrollArea.className = 'sidebar-scroll';

    const renderListInto = (target: HTMLElement) => {
      target.innerHTML = '';
      const q = searchQuery.trim().toLowerCase();
      const projById = new Map<string, ProjectEntry>(snapshot.projects.map((p) => [p.id, p]));

      const visibleThreads = snapshot.threads.filter((t) => {
        if (t.lifecycle !== filterLifecycle) return false;
        if (!q) return true;
        const pName = projById.get(t.projectId)?.name || '';
        return (
          t.title.toLowerCase().includes(q) ||
          pName.toLowerCase().includes(q) ||
          (t.worktree?.branch || '').toLowerCase().includes(q)
        );
      });

      // Pinned section (shown on Active view when any thread is pinned)
      const pinned = filterLifecycle === 'active' ? visibleThreads.filter((t) => t.pinned) : [];
      if (pinned.length > 0) {
        const pinSec = document.createElement('div');
        pinSec.className = 'sidebar-group';
        const pinHdr = document.createElement('div');
        pinHdr.className = 'sidebar-group-header static';
        pinHdr.innerHTML = '<span>Pinned</span>';
        pinSec.appendChild(pinHdr);
        for (const t of pinned) {
          pinSec.appendChild(createThreadRow(t, projById.get(t.projectId)?.name));
        }
        target.appendChild(pinSec);
      }

      // Project sections
      for (const proj of snapshot.projects) {
        const projThreads = visibleThreads.filter(
          (t) => t.projectId === proj.id && !(filterLifecycle === 'active' && t.pinned),
        );
        if (q && projThreads.length === 0 && !proj.name.toLowerCase().includes(q)) {
          continue;
        }

        const group = document.createElement('div');
        group.className = `sidebar-group${proj.id === snapshot.activeProjectId ? ' current-project' : ''}`;

        const pHdr = document.createElement('div');
        pHdr.className = 'sidebar-group-header';

        const pToggle = document.createElement('button');
        pToggle.type = 'button';
        pToggle.className = 'sidebar-proj-toggle';
        pToggle.title = proj.path;
        pToggle.innerHTML = `<i class="codicon codicon-${proj.collapsed ? 'chevron-right' : 'chevron-down'}"></i>
          <i class="codicon codicon-folder"></i>
          <span class="sidebar-proj-name">${escapeHtmlText(proj.name)}</span>`;
        pToggle.addEventListener('click', () => {
          callbacks.onToggleProjectCollapsed(proj.id);
        });

        const pActions = document.createElement('div');
        pActions.className = 'sidebar-proj-actions';

        const syncBtn = document.createElement('button');
        syncBtn.type = 'button';
        syncBtn.className = 'icon-btn';
        syncBtn.title = 'Sync ACP sessions for this project';
        syncBtn.innerHTML = '<i class="codicon codicon-sync"></i>';
        syncBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          callbacks.onSyncProject(proj.id);
        });

        const newThrBtn = document.createElement('button');
        newThrBtn.type = 'button';
        newThrBtn.className = 'icon-btn';
        newThrBtn.title = `New thread in ${proj.name}`;
        newThrBtn.innerHTML = '<i class="codicon codicon-add"></i>';
        newThrBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          callbacks.onCreateThread(proj.id);
        });

        pActions.append(syncBtn, newThrBtn);

        if (snapshot.projects.length > 1) {
          const rmBtn = document.createElement('button');
          rmBtn.type = 'button';
          rmBtn.className = 'icon-btn';
          rmBtn.title = 'Remove project from sidebar (keeps files on disk)';
          rmBtn.innerHTML = '<i class="codicon codicon-close"></i>';
          rmBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            callbacks.onRemoveProject(proj.id);
          });
          pActions.appendChild(rmBtn);
        }

        pHdr.append(pToggle, pActions);
        group.appendChild(pHdr);

        if (!proj.collapsed) {
          if (projThreads.length === 0) {
            const empty = document.createElement('div');
            empty.className = 'sidebar-empty-hint';
            empty.textContent =
              filterLifecycle === 'settled' ? 'No settled threads' : 'No active threads yet';
            group.appendChild(empty);
          } else {
            for (const t of projThreads) {
              group.appendChild(createThreadRow(t));
            }
          }
        }
        target.appendChild(group);
      }
    };

    const renderListOnly = () => {
      renderListInto(scrollArea);
    };

    renderListInto(scrollArea);
    container.append(head, controls, scrollArea);
    syncTicker();
  };

  render();

  return {
    update: (next) => {
      snapshot = next;
      render();
    },
    setVisibilityState: (vis, open) => {
      overlayVisible = vis;
      sidebarOpen = open;
      syncTicker();
    },
    destroy: () => {
      stopTicker();
    },
  };
}
