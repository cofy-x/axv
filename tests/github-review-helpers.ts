import type { Locator } from '@playwright/test';
import { expect } from './helpers';

export async function showEvidence(panel: Locator) {
  const evidence = panel.locator('details.github-review-overview');
  if ((await evidence.getAttribute('open')) === null)
    await evidence.getByText('View evidence', { exact: true }).click();
}

export function configureRepository(panel: Locator, repository: string) {
  return panel.getByRole('button', {
    name: `Configure ${repository}`,
    exact: true,
  });
}

export function backToRepositories(panel: Locator) {
  return panel.getByRole('button', {
    name: 'Back to repositories',
    exact: true,
  });
}

export async function openRepositorySettings(
  panel: Locator,
  repository: string,
) {
  const back = backToRepositories(panel);
  if (await back.isVisible()) await back.click();
  await configureRepository(panel, repository).click();
}

export async function openPolicySection(panel: Locator, label: string) {
  const summary = panel.locator('summary').filter({
    hasText: new RegExp(`^${label}`),
  });
  if ((await summary.locator('..').getAttribute('open')) === null)
    await summary.click();
}

export async function showStageDetails(panel: Locator, title: string) {
  await showEvidence(panel);
  const stage = panel.getByRole('region', { name: title, exact: true });
  await expect(stage).toBeVisible();
  const collapsed = stage
    .getByRole('button', { name: `${title} details`, exact: true })
    .and(stage.locator('[aria-expanded="false"]'));
  if (await collapsed.count()) await collapsed.click();
  return stage;
}
