import { Button } from '@cofy-x/axv-nextstep';
import type { HostInfo, ImageInfo } from '../../../shared/domains/machines/api';
import { humanize } from '../../../shared/domains/machines/presentation';

export function ImageInventoryTable({
  images,
  providers,
  hostArch,
  selectedId,
  administratorImages,
  onSelect,
  onShowDetails,
}: {
  images: ImageInfo[];
  providers: NonNullable<HostInfo['providers']>;
  hostArch: string;
  selectedId?: string;
  administratorImages: boolean;
  onSelect: (imageId: string) => void;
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
            <tr key={image.id} data-selected={selectedId === image.id}>
              <td>
                {administratorImages ? (
                  <strong>{image.name}</strong>
                ) : (
                  <button
                    className="machines-select"
                    aria-pressed={selectedId === image.id}
                    onClick={() => onSelect(image.id)}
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
