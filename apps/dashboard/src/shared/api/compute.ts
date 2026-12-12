/** Pin a compute request to the captured host and, when available, its runtime generation. */
export function computeHostHeaders(
  hostId: string | undefined,
  generation?: number,
): Record<string, string> {
  const headers: Record<string, string> = {};
  if (hostId !== undefined) headers['X-AXV-Host-ID'] = hostId;
  if (generation !== undefined)
    headers['X-AXV-Compute-Generation'] = String(generation);
  return headers;
}
