import type { Page, Route } from '@playwright/test';
import { expect } from './helpers';

export type RouteJSON = (value: unknown, status?: number) => Promise<void>;

export interface ComputeRouteContext {
  route: Route;
  url: URL;
  path: string;
  json: RouteJSON;
}

export interface ComputeRouteMockOptions {
  hostId: string;
  projectPrefix: string;
  machines?: () => unknown[];
  volumes?: () => unknown[];
  projects?: (ctx: ComputeRouteContext) => Promise<void>;
  onProjectRoute: (ctx: ComputeRouteContext) => Promise<void>;
}

/**
 * Installs a `/api/compute/**` route mock that serves the standard compute
 * discovery endpoints (`/info`, `/machines`, `/volumes`, optional `/projects`)
 * and verifies `X-AXV-Host-ID` before delegating project-scoped routes.
 */
export async function installComputeRouteMock(
  page: Page,
  options: ComputeRouteMockOptions,
) {
  await page.route('**/api/compute/**', async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    const json: RouteJSON = (value, status = 200) =>
      route.fulfill({ status, json: value });
    if (path === '/api/compute/info')
      return json({
        configured: true,
        hostId: options.hostId,
        providers: [],
        images: [],
      });
    if (path === '/api/compute/machines')
      return json({ machines: options.machines?.() ?? [] });
    if (path === '/api/compute/volumes')
      return json({ volumes: options.volumes?.() ?? [] });
    if (path === '/api/compute/projects' && options.projects)
      return options.projects({ route, url, path, json });
    if (!path.startsWith(options.projectPrefix)) return route.continue();
    expect(route.request().headers()['x-axv-host-id']).toBe(options.hostId);
    return options.onProjectRoute({ route, url, path, json });
  });
}
