import { AXV_HEADERS } from './headers';

/** Pin a compute request to the captured host and, when available, its runtime generation. */
export function computeHostHeaders(
  hostId: string | undefined,
  generation?: number,
): Record<string, string> {
  const headers: Record<string, string> = {};
  if (hostId !== undefined) headers[AXV_HEADERS.hostId] = hostId;
  if (generation !== undefined)
    headers[AXV_HEADERS.computeGeneration] = String(generation);
  return headers;
}
