import type { IconName } from '@cofy-x/axv-nextstep';

export type QuickSwitcherGroup =
  | 'Action needed'
  | 'Open windows'
  | 'Codex'
  | 'Virtual Machines'
  | 'Projects'
  | 'Applications'
  | 'Actions';

export type QuickSwitcherFilter = 'all' | 'attention';

export interface QuickSwitcherItem {
  id: string;
  group: QuickSwitcherGroup;
  title: string;
  subtitle?: string;
  badge?: string;
  keywords?: string;
  icon: IconName;
  iconSrc?: string;
  onSelect: () => void;
}

const GROUP_PRIORITY: Record<QuickSwitcherGroup, number> = {
  'Action needed': 0,
  'Open windows': 1,
  Codex: 2,
  'Virtual Machines': 3,
  Projects: 4,
  Applications: 5,
  Actions: 6,
};

function scoreItem(item: QuickSwitcherItem, tokens: string[]): number {
  if (tokens.length === 0) return 100 - GROUP_PRIORITY[item.group] * 10;
  const title = item.title.toLowerCase();
  const haystack = [
    item.title,
    item.subtitle,
    item.badge,
    item.keywords,
    item.group,
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();

  let score = 0;
  for (const token of tokens) {
    const idx = haystack.indexOf(token);
    if (idx < 0) return -1;
    if (title === token) score += 60;
    else if (title.startsWith(token)) score += 40;
    else if (title.includes(token)) score += 25;
    else score += 10;
  }
  return score - GROUP_PRIORITY[item.group] * 2;
}

export function filterQuickSwitcherItems(
  items: QuickSwitcherItem[],
  query: string,
  filter: QuickSwitcherFilter = 'all',
): QuickSwitcherItem[] {
  const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const pool =
    filter === 'attention' && tokens.length === 0
      ? items.filter((item) => item.group === 'Action needed')
      : items;
  return pool
    .map((item, index) => ({ item, index, score: scoreItem(item, tokens) }))
    .filter((entry) => entry.score >= 0)
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map((entry) => entry.item);
}
