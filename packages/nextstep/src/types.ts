import type { ComponentType, ReactNode } from 'react';

export type IconName =
  | 'computer'
  | 'welcome-door'
  | 'folder'
  | 'project'
  | 'document'
  | 'notes'
  | 'trash'
  | 'appearance'
  | 'gallery'
  | 'applications'
  | 'checklist'
  | 'workflow'
  | 'code-review'
  | 'image'
  | 'network'
  | 'cloud-tunnel'
  | 'mesh-network'
  | 'virtual-machines'
  | 'virtual-machine'
  | 'new-virtual-machine'
  | 'virtual-machine-inspector'
  | 'info'
  | 'notification-bell'
  | 'sliders'
  | 'document-return'
  | 'save'
  | 'inspector'
  | 'workspace'
  | 'terminal'
  | 'guest-terminal'
  | 'companion'
  | 'clock';

export type WindowParams = Record<string, string>;
export type Point = { x: number; y: number };
export type Size = { width: number; height: number };
export type Viewport = Size & { coarsePointer?: boolean };
export type Bounds = Point & Size;

export interface DesktopWindow extends Bounds {
  id: string;
  appId: string;
  title: string;
  params: WindowParams;
  workspaceId: string;
  sticky: boolean;
  minimized: boolean;
  viewState: Record<string, unknown>;
  shaded: boolean;
  zoomed: boolean;
  restoreBounds?: Bounds;
}

export interface ClipShortcut {
  id: string;
  appId: string;
  title: string;
  params: WindowParams;
}

export interface Workspace {
  id: string;
  /** An empty name uses the workspace's number as its label. */
  name: string;
  order: string[];
  activeWindowId: string | null;
  clip: ClipShortcut[];
}

export interface NextstepLayout {
  version: 2;
  windows: DesktopWindow[];
  activeWindowId: string | null;
  icons: Record<string, Point>;
  compactIcons: Record<string, Point>;
  /** Explicit per-application visibility overrides; omitted entries inherit desktop defaults. */
  desktopApplications?: Record<string, boolean>;
  workspaces: Workspace[];
  currentWorkspaceId: string;
  dock: { appId: string; pinned: boolean }[];
}

export type DesktopLayout = NextstepLayout;

export interface MenuOptions {
  title?: string;
  /** Bind commands to their original window while its menu is available. */
  ownerWindowId?: string;
  /** Title-bar commands also apply to visible folded or inactive windows. */
  ownerArea?: 'titlebar';
  align?: 'start' | 'end';
  width?: 'wide';
}

export interface MenuItem {
  id?: string;
  label?: string;
  description?: string;
  title?: string;
  separator?: boolean;
  disabled?: boolean;
  checked?: boolean;
  shortcut?: string;
  action?: () => void;
  children?: MenuItem[];
}

export interface MenuGroup {
  id: string;
  label: string;
  items: MenuItem[];
  /** Show in the application panel; false keeps shared commands available to other menu surfaces. */
  applicationMenu?: boolean;
}

export interface DialogOptions {
  title: string;
  message?: ReactNode;
  /** Show the dialog's information icon. Defaults to true. */
  showIcon?: boolean;
  /** Dialog width preset. Defaults to 'default'. */
  size?: 'default' | 'wide';
  input?: { label: string; value?: string };
  buttons?: {
    label: string;
    value: string;
    default?: boolean;
    cancel?: boolean;
  }[];
}

export type DialogResult = { button: string; value: string } | null;

/** A pure updater is evaluated against the latest queued window state. */
export type WindowStateUpdate =
  | Record<string, unknown>
  | ((current: Readonly<Record<string, unknown>>) => Record<string, unknown>);

export interface DesktopAPI {
  windows: DesktopWindow[];
  activeWindowId: string | null;
  workspaces: Workspace[];
  currentWorkspaceId: string;
  launchApp: (appId: string) => void;
  isApplicationOnDesktop: (appId: string) => boolean;
  showDesktopApplication: (appId: string, shown: boolean) => void;
  updateWindowState: (id: string, update: WindowStateUpdate) => void;
  switchWorkspace: (id: string) => void;
  renameWorkspace: (id: string, name: string) => void;
  moveWindow: (id: string, workspaceId: string) => void;
  setWindowSticky: (id: string, sticky: boolean) => void;
  minimizeWindow: (id: string) => void;
  toggleShade: (id: string) => void;
  toggleZoom: (id: string) => void;
  snapWindow: (id: string, side: 'left' | 'right') => void;
  addClipShortcut: (shortcut: Omit<ClipShortcut, 'id'>) => void;
  removeClipShortcut: (id: string) => void;
  openApp: (
    appId: string,
    params?: WindowParams,
    options?: { title?: string },
  ) => string;
  closeWindow: (id: string) => Promise<boolean>;
  focusWindow: (id: string) => void;
  setTitle: (id: string, title: string) => void;
  showAllWindows: () => void;
  arrangeIcons: () => void;
  contextMenu: (items: MenuItem[], point: Point, options?: MenuOptions) => void;
  dialog: (options: DialogOptions) => Promise<DialogResult>;
  isOverlayOpen?: (kind?: 'any' | 'dialog' | 'menu') => boolean;
  beforeClose: (
    id: string,
    handler: () => boolean | Promise<boolean>,
  ) => () => void;
}

export interface AppWindowProps {
  window: DesktopWindow;
  desktop: DesktopAPI;
  /** Whether content is presented for use, independently of activation and overview thumbnails. */
  visible?: boolean;
  /** Keyboard input is suspended for inactive, hidden, folded or covered content. */
  interactive?: boolean;
}

export interface AppDefinition {
  id: string;
  title: string;
  icon: IconName;
  /** Optional safe image URL rendered via <img> instead of the built-in vector icon. */
  iconSrc?: string;
  /** Keep saved application references while preventing unavailable code from running. */
  unavailable?: string;
  /** Whether application launchers can create a window; explicit openApp calls remain available. Defaults to true. */
  launchable?: boolean;
  /** Pin a launchable application in a new layout's Dock; defaults to true. */
  defaultPinned?: boolean;
  /** Offer a desktop launcher by default without overriding saved visibility choices. */
  defaultDesktop?: boolean;
  launch?: (desktop: DesktopAPI) => void | Promise<void>;
  kind?: 'application' | 'panel';
  /** Place a newly opened window beside its active source when there is space. */
  initialPlacement?: 'beside-active';
  defaultSize?: Size;
  minSize?: Size;
  windowKey?: (params: WindowParams) => string;
  /** Short identifier for a shared title in compact Window Overview. */
  overviewReference?: (window: DesktopWindow) => string | undefined;
  component: ComponentType<AppWindowProps>;
  menu?: (window: DesktopWindow, desktop: DesktopAPI) => MenuGroup[];
}

export interface DesktopIcon {
  /** Stable host identity. The application: prefix is reserved for generated application shortcuts. */
  id: string;
  label: string;
  icon: IconName;
  iconSrc?: string;
  appId?: string;
  /** A pure application launcher, independent of resource icons opening the same application. */
  applicationLauncher?: boolean;
  params?: WindowParams;
  status?: {
    label: string;
    tone: 'neutral' | 'success' | 'warning' | 'error';
  };
  onOpen?: () => void;
}

export interface DesktopProps {
  apps: AppDefinition[];
  icons: DesktopIcon[];
  initialLayout?: DesktopLayout;
  initialLayoutError?: string;
  /** New-layout defaults only; a saved layout always keeps its visibility choices. */
  initialDesktopApplications?: Record<string, boolean>;
  /** Order fresh-layout pinned entries without replacing a saved Dock. */
  initialDockOrder?: string[];
  initialWindows?: { appId: string; params?: WindowParams; title?: string }[];
  workspaceMenuIcon?: ReactNode;
  /** Optional host-supplied quick action controls rendered in the top status bar. */
  headerActions?: ReactNode;
  onLayoutChange?: (layout: DesktopLayout) => void;
  onDesktopMenu?: (ids: string[], desktop: DesktopAPI) => MenuItem[];
  wallpaper?: 'slate' | 'dither' | 'solid';
  clock24Hour?: boolean;
  iconSnap?: boolean;
  connectionStatus?: 'connected' | 'connecting' | 'offline';
  /** Host-owned status content, kept clear of the Dock and blocked by transient UI. */
  statusOverlay?: ReactNode;
  onAppearance?: () => void;
  onAbout?: () => void;
  onHelp?: () => void;
  helpLabel?: string;
  onReady?: (desktop: DesktopAPI) => void;
}
