import { hostCodexSessions } from '../../shared/domains/codex/session-api';
import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Button, PixelIcon } from '@cofy-x/axv-nextstep';
import type { AppDefinition, DesktopAPI } from '@cofy-x/axv-nextstep';
import type { DesktopAttentionItem } from '../../shared/desktop/attention';
import type { CodexSessionRecord } from '../../shared/domains/codex/api';
import {
  listVMSessions,
  vmCodexTargets,
} from '../../shared/domains/codex/vm-api';
import { fetchReviewInbox } from '../../shared/domains/github-review/inbox';
import type { ReviewJobSummary } from '../../shared/domains/github-review/inbox';
import { computeStore } from '../../shared/domains/machines/compute-store';
import { projectsAPI } from '../../shared/domains/projects/api';
import type { Project } from '../../shared/domains/projects/api';
import { vmProjectsAPI } from '../../shared/domains/projects/vm-api';
import type { VMProject } from '../../shared/domains/projects/vm-api';
import { buildQuickSwitcherItems } from './build-items';
import { filterQuickSwitcherItems } from './items';
import type { QuickSwitcherFilter, QuickSwitcherItem } from './items';
import './quick-switcher.css';

interface QuickSwitcherProps {
  apps: AppDefinition[];
  desktop: DesktopAPI;
  initialFilter?: QuickSwitcherFilter;
  initialAttention?: DesktopAttentionItem[];
  onClose: () => void;
}

export function QuickSwitcher({
  apps,
  desktop,
  initialFilter = 'all',
  initialAttention = [],
  onClose,
}: QuickSwitcherProps) {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<QuickSwitcherFilter>(initialFilter);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [sessions, setSessions] = useState<CodexSessionRecord[]>(() =>
    initialAttention.flatMap((item) =>
      item.kind === 'codex' ? [item.session] : [],
    ),
  );
  const [reviewJobs, setReviewJobs] = useState<ReviewJobSummary[]>(() =>
    initialAttention.flatMap((item) =>
      item.kind === 'github-review' ? [item.job] : [],
    ),
  );
  const [hostProjects, setHostProjects] = useState<Project[]>([]);
  const [vmProjects, setVMProjects] = useState<VMProject[]>([]);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const listId = useId();

  useLayoutEffect(() => {
    const opener = document.activeElement;
    const input = inputRef.current;
    input?.focus();
    return () => {
      if (
        opener instanceof HTMLElement &&
        input?.closest('[role="dialog"]')?.contains(document.activeElement)
      )
        opener.focus({ preventScroll: true });
    };
  }, []);

  const compute = computeStore.getDesktopSnapshot();
  const hostId = compute.info?.configured ? compute.info.hostId || '' : '';

  useEffect(() => {
    const controller = new AbortController();
    void Promise.allSettled([
      hostCodexSessions.list(controller.signal),
      fetchReviewInbox('action', '', controller.signal),
      projectsAPI.list(),
      hostId
        ? vmProjectsAPI.list(hostId, controller.signal)
        : Promise.resolve({ projects: [] as VMProject[] }),
      listVMSessions(vmCodexTargets(compute.machines), controller.signal),
    ]).then(([hostCodex, reviewInbox, hostProj, vmProj, vmCodex]) => {
      if (controller.signal.aborted) return;
      if (hostCodex.status === 'fulfilled' || vmCodex.status === 'fulfilled') {
        const hostSessions =
          hostCodex.status === 'fulfilled' &&
          Array.isArray(hostCodex.value?.sessions)
            ? hostCodex.value.sessions
            : null;
        const vmSessions =
          vmCodex.status === 'fulfilled' ? vmCodex.value.flat() : null;
        setSessions((previous) => {
          const nextHost =
            hostSessions ?? previous.filter((item) => !item.machineId);
          const nextVM =
            vmSessions ?? previous.filter((item) => !!item.machineId);
          return [...nextHost, ...nextVM];
        });
      }
      if (
        reviewInbox.status === 'fulfilled' &&
        Array.isArray(reviewInbox.value?.jobs)
      ) {
        setReviewJobs(reviewInbox.value.jobs);
      }
      if (
        hostProj.status === 'fulfilled' &&
        Array.isArray(hostProj.value?.projects)
      )
        setHostProjects(hostProj.value.projects);
      if (
        vmProj.status === 'fulfilled' &&
        Array.isArray(vmProj.value?.projects)
      )
        setVMProjects(vmProj.value.projects);
    });

    return () => controller.abort();
  }, [compute.machines, hostId]);

  const allItems = useMemo<QuickSwitcherItem[]>(
    () =>
      buildQuickSwitcherItems({
        apps,
        desktop,
        sessions,
        reviewJobs,
        attention: initialAttention,
        hostProjects,
        vmProjects,
        machines: compute.machines,
        onClose,
      }),
    [
      apps,
      compute.machines,
      desktop,
      hostProjects,
      initialAttention,
      onClose,
      reviewJobs,
      sessions,
      vmProjects,
    ],
  );

  const filtered = useMemo(
    () => filterQuickSwitcherItems(allItems, query, filter),
    [allItems, filter, query],
  );
  const clampedIndex = Math.min(
    selectedIndex,
    Math.max(0, filtered.length - 1),
  );

  useEffect(() => {
    const active = listRef.current?.querySelector<HTMLElement>(
      '.quick-switcher-item.is-selected',
    );
    active?.scrollIntoView?.({ block: 'nearest' });
  }, [clampedIndex, filtered.length]);

  const showingAttentionOnly = filter === 'attention' && !query.trim();

  return (
    <div
      className="quick-switcher-backdrop"
      data-testid="quick-switcher"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          event.preventDefault();
          onClose();
        }
      }}
    >
      <div
        className="quick-switcher-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="Quick Switcher"
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            onClose();
          } else if (event.key === 'Tab') {
            const controls = Array.from(
              event.currentTarget.querySelectorAll<HTMLElement>(
                'input, button:not([tabindex="-1"])',
              ),
            );
            const current = controls.indexOf(event.target as HTMLElement);
            const next =
              (current + (event.shiftKey ? -1 : 1) + controls.length) %
              controls.length;
            event.preventDefault();
            controls[next]?.focus();
          } else if (event.target !== inputRef.current) {
            return;
          } else if (event.key === 'ArrowDown') {
            event.preventDefault();
            setSelectedIndex(
              filtered.length ? (clampedIndex + 1) % filtered.length : 0,
            );
          } else if (event.key === 'ArrowUp') {
            event.preventDefault();
            setSelectedIndex(
              filtered.length
                ? (clampedIndex - 1 + filtered.length) % filtered.length
                : 0,
            );
          } else if (event.key === 'Enter' && filtered[clampedIndex]) {
            event.preventDefault();
            filtered[clampedIndex].onSelect();
          }
        }}
      >
        <div className="quick-switcher-header">
          <input
            ref={inputRef}
            type="search"
            className="quick-switcher-input"
            placeholder="Search workspace…"
            aria-label="Search workspace"
            aria-controls={listId}
            aria-activedescendant={
              filtered.length ? `${listId}-${clampedIndex}` : undefined
            }
            value={query}
            onChange={(event) => {
              const value = event.target.value;
              setQuery(value);
              if (value.trim() && filter !== 'all') setFilter('all');
              setSelectedIndex(0);
            }}
          />
          <Button onClick={onClose}>Close</Button>
        </div>
        {showingAttentionOnly && (
          <div className="quick-switcher-filter-bar" role="status">
            <span>Showing action needed ({filtered.length})</span>
            <button
              type="button"
              className="ns-button"
              onClick={() => {
                setFilter('all');
                setSelectedIndex(0);
                inputRef.current?.focus();
              }}
            >
              Show all
            </button>
          </div>
        )}
        <ul
          ref={listRef}
          id={listId}
          className="quick-switcher-list"
          role="listbox"
          aria-label="Quick Switcher results"
        >
          {filtered.length === 0 ? (
            <li className="quick-switcher-empty">
              {showingAttentionOnly
                ? 'No items need attention.'
                : 'No matching items.'}
            </li>
          ) : (
            filtered.map((item, index) => {
              const selected = index === clampedIndex;
              const prevGroup = index > 0 ? filtered[index - 1]!.group : null;
              return (
                <li key={item.id} role="presentation">
                  {item.group !== prevGroup && (
                    <div
                      className="quick-switcher-group-header"
                      role="presentation"
                    >
                      {item.group}
                    </div>
                  )}
                  <button
                    type="button"
                    id={`${listId}-${index}`}
                    role="option"
                    aria-selected={selected}
                    tabIndex={-1}
                    className={`quick-switcher-item${selected ? ' is-selected' : ''}`}
                    onMouseMove={() => setSelectedIndex(index)}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={item.onSelect}
                  >
                    <PixelIcon name={item.icon} src={item.iconSrc} size={24} />
                    <span className="quick-switcher-item-body">
                      <span className="quick-switcher-item-title">
                        {item.title}
                      </span>
                      {item.subtitle && (
                        <span className="quick-switcher-item-subtitle">
                          {item.subtitle}
                        </span>
                      )}
                    </span>
                    {item.badge && (
                      <span className="quick-switcher-badge">{item.badge}</span>
                    )}
                  </button>
                </li>
              );
            })
          )}
        </ul>
        <div className="quick-switcher-footer">
          <span>↑↓ Navigate · Enter Open · Esc Close</span>
          <span>⌘K / Ctrl+Shift+K</span>
        </div>
      </div>
    </div>
  );
}
