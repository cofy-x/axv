import { createContext, useContext } from 'react';
import type { CodexSessionRecord } from '../features/codex/api';
import type { ReviewJob } from '../features/github-review/types';
import type {
  AttentionPillSummary,
  DesktopAttentionItem,
} from './useDesktopAttention';

export interface DesktopAttentionState {
  items: DesktopAttentionItem[];
  summary: AttentionPillSummary;
  codexSessions: CodexSessionRecord[];
  reviewJobs: ReviewJob[];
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
