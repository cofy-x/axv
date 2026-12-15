import { createContext, useContext } from 'react';
import type { BuiltinApplication } from './types';

export const ApplicationCatalogContext = createContext<{
  builtins: BuiltinApplication[];
  clientId: string;
  wallpaper: string;
}>({ builtins: [], clientId: '', wallpaper: 'slate' });

export const useApplicationCatalog = () =>
  useContext(ApplicationCatalogContext);
