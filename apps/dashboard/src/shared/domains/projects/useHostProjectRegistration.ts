import { desktopDatabase } from '../../api/desktop';
import { projectsAPI } from './api';
import type { Project } from './api';

/**
 * Registers a host project directory and verifies that the active desktop
 * database identity did not change while the request was in flight.
 */
export async function registerHostProject(rootPath: string): Promise<Project> {
  const { project } = await projectsAPI.register(rootPath);
  desktopDatabase.assertUnchanged();
  return project;
}
