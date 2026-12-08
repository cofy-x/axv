import { Button } from '@cofy-x/axv-nextstep';
import type { DesktopAPI } from '@cofy-x/axv-nextstep';
import type { HostInfo, ImageInfo, Machine, Operation } from '../api';
import { resourceBusy } from '../creation/form-state';
import { humanize } from '../presentation';

export async function showImageDetails({
  desktop,
  image,
  imageMachines,
  administratorImages,
  canRemove,
  onRemove,
}: {
  desktop: DesktopAPI;
  image: ImageInfo;
  imageMachines: Machine[];
  administratorImages: boolean;
  canRemove: boolean;
  onRemove: (image: ImageInfo) => Promise<void>;
}) {
  const answer = await desktop.dialog({
    title: 'Image Details',
    showIcon: false,
    message: (
      <div className="machines-resource-details">
        <strong>{image.name}</strong>
        <dl className="info-list">
          <dt>Source</dt>
          <dd>
            {image.source || (image.managed ? 'Managed' : 'Host configuration')}
          </dd>
          {!!image.minRootGiB && (
            <>
              <dt>Minimum root disk</dt>
              <dd>{image.minRootGiB} GiB</dd>
            </>
          )}
          {!!image.sizeBytes && (
            <>
              <dt>Image size</dt>
              <dd>{(image.sizeBytes / 1024 ** 2).toFixed(0)} MiB</dd>
            </>
          )}
          <dt>Image ID</dt>
          <dd>
            <code>{image.id}</code>
          </dd>
          {image.sha256 && (
            <>
              <dt>SHA-256</dt>
              <dd>
                <code>{image.sha256}</code>
              </dd>
            </>
          )}
        </dl>
        {administratorImages && !!imageMachines.length && (
          <p>
            Used by{' '}
            {imageMachines.map((machine) => machine.spec.name).join(', ')}.
          </p>
        )}
      </div>
    ),
    buttons: [
      ...(administratorImages && canRemove
        ? [{ label: 'Remove', value: 'remove' }]
        : []),
      { label: 'Close', value: 'close', default: true, cancel: true },
    ],
  });
  if (answer?.button === 'remove') await onRemove(image);
}

export function canRemoveManagedImage(
  image: ImageInfo,
  hasUsers: boolean,
  locked: boolean,
  editing: boolean,
  hasError: boolean,
  operations: Operation[],
) {
  return (
    !locked &&
    !editing &&
    !hasError &&
    !resourceBusy(operations, image.id) &&
    !hasUsers
  );
}

export function ImageInventoryTable({
  images,
  providers,
  hostArch,
  selected,
  administratorImages,
  onSelect,
  onShowDetails,
}: {
  images: ImageInfo[];
  providers: NonNullable<HostInfo['providers']>;
  hostArch: string;
  selected?: ImageInfo;
  administratorImages: boolean;
  onSelect: (image: ImageInfo) => void;
  onShowDetails: (image: ImageInfo) => void;
}) {
  return (
    <table className="machines-table machines-inventory-table">
      <colgroup>
        <col />
        <col className="machines-inventory-secondary-column" />
        <col className="machines-details-column" />
      </colgroup>
      <thead>
        <tr>
          <th scope="col">Image</th>
          <th scope="col">Status</th>
          <th scope="col" aria-label="Details" />
        </tr>
      </thead>
      <tbody>
        {images.map((image) => {
          const imageStatus =
            !image.status ||
            image.status === 'configured' ||
            image.status === 'ready'
              ? providers.some(
                  (provider) =>
                    provider.provider === image.provider && provider.available,
                ) &&
                (!hostArch || image.arch === hostArch)
                ? 'Ready'
                : 'Registered'
              : humanize(image.status);
          const dotStatus =
            imageStatus === 'Ready'
              ? 'running'
              : image.status === 'failed'
                ? 'failed'
                : imageStatus === 'Registered'
                  ? 'stopped'
                  : 'transitioning';
          return (
            <tr key={image.id} data-selected={selected?.id === image.id}>
              <td>
                {administratorImages ? (
                  <strong>{image.name}</strong>
                ) : (
                  <button
                    className="machines-select"
                    aria-pressed={selected?.id === image.id}
                    onClick={() => onSelect(image)}
                  >
                    {image.name}
                  </button>
                )}
                <small>
                  {image.guestVersion ? `${image.guestVersion} · ` : ''}
                  {humanize(image.provider)} · {image.arch}
                </small>
              </td>
              <td>
                <span className="machines-status-dot" data-status={dotStatus}>
                  {imageStatus}
                </span>
                {image.reason && (
                  <small className="machines-failure">{image.reason}</small>
                )}
              </td>
              <td className="machines-inventory-action">
                <Button
                  className="machines-text-button"
                  aria-label={`Image details for ${image.name}`}
                  aria-haspopup="dialog"
                  onClick={() => onShowDetails(image)}
                >
                  Details
                </Button>
              </td>
            </tr>
          );
        })}
        {!images.length && (
          <tr>
            <td colSpan={3}>
              {administratorImages
                ? 'No Firecracker guest images are registered.'
                : 'No registered images. Add a verified Linux cloud image.'}
            </td>
          </tr>
        )}
      </tbody>
    </table>
  );
}
