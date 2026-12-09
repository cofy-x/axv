import type { AppDefinition } from '@cofy-x/axv-nextstep';
import { deferWindow } from '../../shared/desktop/defer-window';

const CloudflarePanel = deferWindow(() =>
  import('./CloudflarePanel').then((module) => module.CloudflarePanel),
);

export const cloudflareApp: AppDefinition = {
  id: 'cloudflare',
  title: 'Cloudflare',
  icon: 'cloud-tunnel',
  kind: 'panel',
  launchable: true,
  defaultPinned: false,
  defaultDesktop: true,
  windowKey: () => 'main',
  component: CloudflarePanel,
  defaultSize: { width: 620, height: 560 },
  minSize: { width: 300, height: 290 },
};
