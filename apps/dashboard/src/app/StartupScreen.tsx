import { Button } from '@cofy-x/axv-nextstep';

export function StartupScreen({
  bootError,
  onRetry,
}: {
  bootError: string;
  onRetry: () => void;
}) {
  return (
    <main className="startup-screen">
      <section
        className="startup-panel"
        aria-label="AXV startup"
        data-failed={bootError ? true : undefined}
      >
        <div className="startup-title">AXV</div>
        <div className="startup-content">
          <div className="startup-computer" aria-hidden="true">
            <img src="/startup-computer.svg" width="120" height="100" alt="" />
            <span className="startup-cursor" />
            <span className="startup-power" />
          </div>
          <div className="startup-message">
            <p className="startup-status" role="status">
              {bootError ? 'Unable to open workspace' : 'Opening workspace…'}
            </p>
            <p className="startup-description">Personal cloud workstation</p>
          </div>
        </div>
        {bootError && (
          <div className="startup-error">
            <p role="alert">{bootError}</p>
            <Button primary onClick={onRetry}>
              Retry
            </Button>
          </div>
        )}
      </section>
    </main>
  );
}
