export type TerminalPhase =
  'connecting' | 'connected' | 'ended' | 'error' | 'unsupported';

export interface TerminalState {
  phase: TerminalPhase;
  shell?: string;
  message?: string;
}
