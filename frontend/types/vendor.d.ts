import type cytoscape from 'cytoscape';
import type mermaid from 'mermaid';
import type { PipelineStatusResponse } from './api';

export interface ReviewConfigCapabilities {
  routes?: boolean;
  gtfs_identity?: boolean;
  [key: string]: boolean | undefined;
}

export interface ReviewConfig {
  title?: string;
  source_label?: string;
  route_source_label?: string;
  source_id_label?: string;
  flag?: string;
  map_center?: [number, number];
  map_zoom?: number;
  map_bounds?: [[number, number], [number, number]] | null;
  map_min_zoom?: number;
  capabilities?: ReviewConfigCapabilities;
  source_url_template?: string | null;
  route_search_normalization?: string | null;
}

export interface BootstrapTooltipInstance {
  dispose(): void;
  hide?(): void;
  show?(): void;
}

export interface BootstrapTooltipStatic {
  getInstance(element: Element): BootstrapTooltipInstance | null;
  getOrCreateInstance(
    element: Element,
    config?: { trigger?: string; placement?: string; container?: string | Element },
  ): BootstrapTooltipInstance;
}

export interface BootstrapModalInstance {
  show(): void;
  hide(): void;
  dispose?(): void;
}

export interface BootstrapModalStatic {
  getInstance(element: Element): BootstrapModalInstance | null;
  getOrCreateInstance(element: Element): BootstrapModalInstance;
}

export interface BootstrapDropdownInstance {
  hide(): void;
  show(): void;
  toggle(): void;
}

export interface BootstrapDropdownStatic {
  getInstance(element: Element): BootstrapDropdownInstance | null;
  getOrCreateInstance(element: Element): BootstrapDropdownInstance;
}

export interface BootstrapCollapseInstance {
  show(): void;
  hide(): void;
  toggle(): void;
}

export interface BootstrapCollapseStatic {
  getInstance(element: Element): BootstrapCollapseInstance | null;
  getOrCreateInstance(element: Element, config?: { toggle?: boolean }): BootstrapCollapseInstance;
}

export interface BootstrapGlobal {
  Tooltip?: BootstrapTooltipStatic;
  Modal?: BootstrapModalStatic;
  Dropdown?: BootstrapDropdownStatic;
  Collapse?: BootstrapCollapseStatic;
}

export type ThemeChoice = 'system' | 'light' | 'dark';
export type ResolvedTheme = 'light' | 'dark';

export interface ThemeApi {
  choose(choice: string | null): void;
  choice(): ThemeChoice;
  current(): string | null;
  resolve(choice: ThemeChoice): ResolvedTheme;
}

declare global {
  interface Window {
    ReviewConfig?: ReviewConfig;
    initialPipelineStatus?: PipelineStatusResponse | Record<string, never>;
    latestPipelineStatus?: PipelineStatusResponse;
    bootstrap?: BootstrapGlobal;
    cytoscape?: typeof cytoscape;
    mermaid?: typeof mermaid;
    Theme?: ThemeApi;
  }

  interface DocumentEventMap {
    themechange: CustomEvent<{ theme: ResolvedTheme }>;
    'pipeline-status:update': CustomEvent<PipelineStatusResponse>;
  }
}

export {};
