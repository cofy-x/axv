import { createContext, useContext } from 'react';
import type { CodexSessionRecord } from '../domains/codex/api';
import type { ReviewJobSummary } from '../domains/github-review/inbox';
import type { AttentionPillSummary, DesktopAttentionItem } from './attention';

export interface DesktopAttentionState {
  items: DesktopAttentionItem[];
  summary: AttentionPillSummary;
  codexSessions: CodexSessionRecord[];
  reviewJobs: ReviewJobSummary[];
  refresh: () => void;
}

const EMPTY_DESKTOP_ATTENTION: DesktopAttentionState = {
  items: [],
  summary: { label: '', ariaLabel: '', hasApproval: false },
  codexSessions: [],
  reviewJobs: [],
  refresh: () => {},
};

export const DesktopAttentionContext = createContext<DesktopAttentionState>(
  EMPTY_DESKTOP_ATTENTION,
);

export function useSharedDesktopAttention(): DesktopAttentionState {
  return useContext(DesktopAttentionContext);
}
