import type { AppDefinition } from '@cofy-x/axv-nextstep';
import { deferWindow } from '../../shared/desktop/defer-window';

const Appearance = deferWindow(() =>
  import('./Appearance').then((module) => module.Appearance),
);

export { openRemoteAccessPreferences } from './navigation';

export const appearanceApp: AppDefinition = {
  id: 'appearance',
  title: 'Preferences',
  icon: 'appearance',
  defaultPinned: false,
  component: Appearance,
  defaultSize: { width: 440, height: 450 },
  minSize: { width: 320, height: 320 },
};
