import type { AppDefinition } from '@cofy-x/axv-nextstep';
import { deferWindow } from '../../shared/desktop/defer-window';

const Gallery = deferWindow(() =>
  import('./Gallery').then((module) => module.Gallery),
);

export const galleryApp: AppDefinition = {
  id: 'gallery',
  title: 'Component Gallery',
  icon: 'gallery',
  defaultPinned: false,
  component: Gallery,
  defaultSize: { width: 440, height: 460 },
  minSize: { width: 310, height: 310 },
};
