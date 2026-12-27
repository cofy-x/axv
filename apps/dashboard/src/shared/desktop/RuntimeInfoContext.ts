import { createContext, useContext } from 'react';

export interface RuntimeInfo {
  version?: string;
}

export const RuntimeInfoContext = createContext<RuntimeInfo>({});

export function useRuntimeInfo() {
  return useContext(RuntimeInfoContext);
}
