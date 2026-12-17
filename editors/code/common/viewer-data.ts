/**
 * The data a stand-alone diagram viewer folder embeds (`models.js`), shared by
 * the CLI that writes it and the browser page that reads it.
 */
import type { SGraph } from "sprotty-protocol";

/** Bits of a topology variant index: one lowered graph per combination. */
export const TOPOLOGY_BITS = { collapsed: 1, hideUnusedPorts: 2, bundleEdges: 4, hidePatternConnections: 8 } as const;
export const TOPOLOGY_VARIANTS = 16;

/** Bits of a component variant index. */
export const COMPONENT_BITS = { compactPorts: 1, hideSpecialPorts: 2 } as const;
export const COMPONENT_VARIANTS = 4;

export interface ViewerOptions {
    collapsed: boolean;
    hideUnusedPorts: boolean;
    bundleEdges: boolean;
    hidePatternConnections: boolean;
    compactPorts: boolean;
    hideSpecialPorts: boolean;
    theme: "dark" | "light";
}

export interface ViewerData {
    version: 1;
    /** The topology the viewer opens on. */
    top: string;
    /** The fpp-tools commit that produced the folder. */
    commit: string;
    /** Initial state of the toggles. */
    defaults: ViewerOptions;
    /** Every topology reachable from `top` by imports; `variants[i]` indexes `graphs`. */
    topologies: Record<string, { imports: string[]; variants: number[] }>;
    /** Every component instantiated in those topologies. */
    components: Record<string, { variants: number[] }>;
    /** Lowered, not yet laid out graphs; identical variants share one entry. */
    graphs: SGraph[];
}

export const VIEWER_DATA_GLOBAL = "FPP_VIEWER_DATA";

export function topologyVariant(o: ViewerOptions): number {
    return (o.collapsed ? TOPOLOGY_BITS.collapsed : 0) | (o.hideUnusedPorts ? TOPOLOGY_BITS.hideUnusedPorts : 0) |
        (o.bundleEdges ? TOPOLOGY_BITS.bundleEdges : 0) |
        (o.hidePatternConnections ? TOPOLOGY_BITS.hidePatternConnections : 0);
}

export function componentVariant(o: ViewerOptions): number {
    return (o.compactPorts ? COMPONENT_BITS.compactPorts : 0) | (o.hideSpecialPorts ? COMPONENT_BITS.hideSpecialPorts : 0);
}
