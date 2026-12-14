import { Button } from '@cofy-x/axv-nextstep';
import type { APIError } from '../shared/api/http';

export function DesktopStatusOverlay({
  databaseError,
  identityError,
  authenticationError,
  persistenceError,
  onRetryAuthentication,
  onRetryPersistence,
}: {
  databaseError: APIError | null;
  identityError: string;
  authenticationError: string;
  persistenceError: string;
  onRetryAuthentication: () => void;
  onRetryPersistence: () => void;
}) {
  if (
    !databaseError &&
    !identityError &&
    !persistenceError &&
    !authenticationError
  )
    return null;

  return (
    <div className="desktop-warnings">
      {databaseError && (
        <div className="persistence-warning" role="alert">
          <span>
            {databaseError.code === 'database_changed'
              ? 'The AXV desktop database changed.'
              : 'This page can no longer verify its AXV desktop database.'}{' '}
            Keep this page open to preserve unsaved work.
          </span>
          <a
            className="ns-button"
            href="/"
            target="_blank"
            rel="noopener"
            title="Open in a new window"
          >
            Open current AXV
          </a>
        </div>
      )}
      {identityError && (
        <div className="persistence-warning" role="alert">
          <span>{identityError}</span>
        </div>
      )}
      {authenticationError && !databaseError && (
        <div className="persistence-warning" role="alert">
          <span>
            Authorization is required. Restore access for this browser or
            installed app, then retry. Keep this page open to preserve drafts.
          </span>
          <div className="desktop-warning-actions">
            <a
              className="ns-button"
              href="/"
              target="_blank"
              rel="noopener"
              title="Open in a new window"
            >
              Open AXV
            </a>
            <Button onClick={onRetryAuthentication}>Retry</Button>
          </div>
        </div>
      )}
      {persistenceError && !databaseError && !authenticationError && (
        <div className="persistence-warning" role="alert">
          <span>{persistenceError}</span>
          <Button onClick={onRetryPersistence}>Retry</Button>
        </div>
      )}
    </div>
  );
}
