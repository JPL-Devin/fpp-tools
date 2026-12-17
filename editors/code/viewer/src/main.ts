/**
 * Stand-alone FPP diagram viewer: the extension's diagram panel in a plain
 * browser page, opened from `file://` with no server.
 *
 * The page hosts the same sprotty container and views as the VS Code webview
 * (`webview/src/di.config.ts`, `views.tsx`, `diagram.css`). What the extension
 * host does for the webview is done here in the page: the model comes from the
 * graphs embedded in `models.js` instead of the language server, and the
 * extension's ELK layout (`FppLayoutEngine`, `FppDiagramConfig`) runs in the
 * browser on label sizes measured in the DOM.
 */
import 'reflect-metadata';

import ELK from 'elkjs/lib/elk.bundled.js';
import { injectable } from 'inversify';
import { ActionHandlerRegistry, LocalModelSource, MouseListener, SModelElementImpl, TYPES } from 'sprotty';
import {
    Action, applyBounds, ComputedBoundsAction, FitToScreenAction, OpenAction, RequestBoundsAction, SelectAction,
    SelectAllAction, SetViewportAction, SGraph, SModelElement, SModelRoot,
} from 'sprotty-protocol';
import { FppSEdge, TopologySNode } from '../../common/models';
import {
    componentVariant, topologyVariant, ViewerData, ViewerOptions, VIEWER_DATA_GLOBAL,
} from '../../common/viewer-data';
import { FppLayoutEngine } from '../../src/diagram/layout';
import { DiagramType, FppDiagramConfig } from '../../src/diagram/layout-config';
import { createFppContainer } from '../../webview/src/di.config';

const BASE_DIV = 'sprotty';

/** One step of the trail: a topology or a component diagram. */
interface Page {
    kind: 'topology' | 'component';
    name: string;
}

/**
 * The model source of the page. As the extension host does, every model is
 * first rendered invisibly to measure its labels, then laid out by ELK.
 */
@injectable()
class FppLocalModelSource extends LocalModelSource {
    /** Called with the ids of the selected elements when the selection changes. */
    onSelect: (ids: string[]) => void = () => undefined;
    private readonly selected = new Set<string>();

    override initialize(registry: ActionHandlerRegistry): void {
        super.initialize(registry);
        // `open` is what the webview sends to the extension host; here OpenOnDoubleClick does the work.
        registry.register(OpenAction.KIND, this);
        registry.register(SelectAction.KIND, this);
        registry.register(SelectAllAction.KIND, this);
    }

    override handle(action: Action): void {
        switch (action.kind) {
            case OpenAction.KIND:
                break;
            case SelectAction.KIND: {
                const select = action as SelectAction;
                select.deselectedElementsIDs.forEach(id => this.selected.delete(id));
                select.selectedElementsIDs.forEach(id => this.selected.add(id));
                this.onSelect([...this.selected]);
                break;
            }
            case SelectAllAction.KIND:
                // Selecting everything says nothing about one element.
                this.selected.clear();
                this.onSelect([]);
                break;
            default:
                super.handle(action);
        }
    }

    /** Forget the selection: a new model is drawn. */
    clearSelection(): void {
        this.selected.clear();
    }

    protected override async submitModel(newRoot: SModelRoot, update: boolean, cause?: Action): Promise<void> {
        unsized(newRoot);
        const bounds = await this.actionDispatcher.request<ComputedBoundsAction>(RequestBoundsAction.create(newRoot));
        applyBounds(newRoot, bounds);
        await this.doSubmitModel(newRoot, update, cause);
    }
}

/**
 * Give the elements the lowering leaves without a size an empty one for the
 * measuring pass. Sprotty's default is -1, which the views would write into
 * `<rect>` attributes; the browser reports that as an error and draws nothing,
 * exactly as it does for 0, so the measured bounds are the same.
 */
function unsized(element: SModelElement): void {
    const e = element as SModelElement & { size?: { width: number; height: number } };
    if (e.type.startsWith('node') && e.size === undefined) {
        e.size = { width: 0, height: 0 };
    }
    element.children?.forEach(unsized);
}

let openElement: (elementId: string) => void = () => undefined;

/** Double-clicking a collapsed topology or a component instance, or anything in it, opens its diagram. */
@injectable()
class OpenOnDoubleClick extends MouseListener {
    override doubleClick(target: SModelElementImpl): Action[] {
        openElement(target.id);
        return [];
    }
}

function byId<T extends HTMLElement>(id: string): T {
    return document.getElementById(id) as T;
}

function start(data: ViewerData): void {
    const options: ViewerOptions = { ...data.defaults };
    const config = new FppDiagramConfig();
    const engine = new FppLayoutEngine(() => new ELK(), undefined, config);

    const container = createFppContainer(BASE_DIV);
    container.bind(TYPES.IModelLayoutEngine).toConstantValue(engine);
    container.bind(TYPES.ModelSource).to(FppLocalModelSource).inSingletonScope();
    container.bind(OpenOnDoubleClick).toSelf().inSingletonScope();
    container.bind(TYPES.MouseListener).toService(OpenOnDoubleClick);
    const source = container.get<FppLocalModelSource>(TYPES.ModelSource);

    let trail: Page[] = [];
    let current: SGraph | undefined;
    let drawing = Promise.resolve();

    // --- trail <-> location hash, so the browser's Back button works too ---

    const encode = (pages: Page[]) => '#' + pages.map(p => (p.kind === 'component' ? 'c:' : '') + p.name).join('/');
    function decode(hash: string): Page[] {
        const pages: Page[] = [];
        for (const part of decodeURIComponent(hash.replace(/^#/, '')).split('/')) {
            const page: Page = part.startsWith('c:')
                ? { kind: 'component', name: part.substring(2) } : { kind: 'topology', name: part };
            if ((page.kind === 'topology' ? data.topologies : data.components)[page.name] === undefined) {
                return [{ kind: 'topology', name: data.top }];
            }
            pages.push(page);
        }
        return pages;
    }
    function go(pages: Page[]): void {
        const hash = encode(pages);
        if (location.hash === hash) {
            show();
        } else {
            location.hash = hash; // fires hashchange -> show()
        }
    }

    /** The chain of imports from the top topology to `name`. */
    function importPath(name: string): Page[] {
        const parent = new Map<string, string | undefined>([[data.top, undefined]]);
        const queue = [data.top];
        while (queue.length > 0) {
            const t = queue.shift() as string;
            for (const sub of data.topologies[t]?.imports ?? []) {
                if (!parent.has(sub)) {
                    parent.set(sub, t);
                    queue.push(sub);
                }
            }
        }
        const path: Page[] = [];
        for (let t: string | undefined = name; t !== undefined; t = parent.get(t)) {
            path.unshift({ kind: 'topology', name: t });
        }
        return path;
    }

    /** What an element of the current diagram opens, if anything. */
    function target(element: SModelElement): Page | undefined {
        if (element.type === 'node:topology') {
            const name = (element as TopologySNode).qualifiedName;
            return data.topologies[name] ? { kind: 'topology', name } : undefined;
        }
        if (element.type === 'node:component') {
            // An instance node carries its component's qualified name as its second label.
            const label = (element.children ?? []).find(c => c.id === `${element.id}.label.class`);
            const name = (label as { text?: string } | undefined)?.text;
            return name !== undefined && data.components[name] ? { kind: 'component', name } : undefined;
        }
        return undefined;
    }

    function open(page: Page): void {
        const here = trail[trail.length - 1];
        if (here.kind === page.kind && here.name === page.name) {
            return;
        }
        go([...trail, page]);
    }

    openElement = elementId => {
        const found = current?.children.find(c => c.id === elementId || findElement(c, elementId) !== undefined);
        const page = found && target(found);
        if (page) {
            open(page);
        }
    };

    // --- drawing ---

    function graphOf(page: Page): SGraph {
        const index = page.kind === 'topology'
            ? data.topologies[page.name].variants[topologyVariant(options)]
            : data.components[page.name].variants[componentVariant(options)];
        // Layout writes positions into the graph: work on a copy.
        return JSON.parse(JSON.stringify(data.graphs[index])) as SGraph;
    }

    function draw(): void {
        const page = trail[trail.length - 1];
        const graph = graphOf(page);
        config.currentDiagramType = page.kind === 'topology' ? DiagramType.topology : DiagramType.component;
        config.fullyQualifiedName = page.name;
        config.hideUnusedPorts = options.hideUnusedPorts;
        config.collapseSubtopologies = options.collapsed;
        config.bundleEdges = options.bundleEdges;
        drawing = drawing.then(async () => {
            current = graph;
            source.clearSelection();
            await source.setModel(graph);
            await source.actionDispatcher.dispatch(FitToScreenAction.create([], { animate: false, padding: 20 }));
        }).catch(e => {
            info.textContent = '';
            const span = document.createElement('span');
            span.className = 'error';
            span.textContent = `Could not draw ${page.name}: ${e}`;
            info.appendChild(span);
        });
    }

    function show(): void {
        trail = decode(location.hash);
        const page = trail[trail.length - 1];
        document.title = `${page.name} - FPP diagrams`;
        const nav = byId('trail');
        nav.textContent = '';
        trail.forEach((p, i) => {
            if (i > 0) {
                nav.appendChild(document.createTextNode(' \u203a '));
            }
            if (i === trail.length - 1) {
                nav.appendChild(document.createTextNode(p.name));
                return;
            }
            const a = document.createElement('a');
            a.textContent = p.name;
            a.addEventListener('click', () => go(trail.slice(0, i + 1)));
            nav.appendChild(a);
        });
        byId<HTMLSelectElement>('jump').value = (page.kind === 'component' ? 'c:' : 't:') + page.name;
        byId('topology-options').hidden = page.kind !== 'topology';
        byId('component-options').hidden = page.kind !== 'component';
        describe([]);
        draw();
    }

    // --- controls ---

    const jump = byId<HTMLSelectElement>('jump');
    const group = (label: string, prefix: string, names: string[]) => {
        const g = document.createElement('optgroup');
        g.label = label;
        for (const name of names) {
            const o = document.createElement('option');
            o.value = prefix + name;
            o.textContent = name;
            g.appendChild(o);
        }
        jump.appendChild(g);
    };
    group('Topologies', 't:', [data.top, ...Object.keys(data.topologies).filter(n => n !== data.top).sort()]);
    group('Components', 'c:', Object.keys(data.components).sort());
    jump.addEventListener('change', () => {
        const name = jump.value.substring(2);
        go(jump.value.startsWith('c:')
            ? [{ kind: 'topology', name: data.top }, { kind: 'component', name }]
            : importPath(name));
    });

    const toggles: (keyof ViewerOptions)[] = ['collapsed', 'hideUnusedPorts', 'bundleEdges',
        'hidePatternConnections', 'compactPorts', 'hideSpecialPorts'];
    for (const key of toggles) {
        const box = byId<HTMLInputElement>(`opt-${key}`);
        box.checked = options[key] as boolean;
        box.addEventListener('change', () => {
            (options[key] as boolean) = box.checked;
            describe([]);
            draw();
        });
    }

    const setTheme = (theme: 'dark' | 'light') => {
        options.theme = theme;
        document.documentElement.setAttribute('data-theme', theme);
    };
    setTheme(options.theme);
    byId('btn-theme').addEventListener('click', () => setTheme(options.theme === 'dark' ? 'light' : 'dark'));
    byId('btn-fit').addEventListener('click', () => {
        void source.actionDispatcher.dispatch(FitToScreenAction.create([], { animate: true, padding: 20 }));
    });
    const zoom = async (factor: number) => {
        const viewport = await source.getViewport();
        const canvasBounds = viewport.canvasBounds;
        // Keep the centre of the canvas where it is.
        const cx = viewport.scroll.x + canvasBounds.width / 2 / viewport.zoom;
        const cy = viewport.scroll.y + canvasBounds.height / 2 / viewport.zoom;
        const z = viewport.zoom * factor;
        await source.actionDispatcher.dispatch(SetViewportAction.create(current?.id ?? '', {
            zoom: z,
            scroll: { x: cx - canvasBounds.width / 2 / z, y: cy - canvasBounds.height / 2 / z },
        }, { animate: true }));
    };
    byId('btn-zoom-in').addEventListener('click', () => void zoom(1.25));
    byId('btn-zoom-out').addEventListener('click', () => void zoom(0.8));

    // --- selection: say what is selected and offer to open it ---

    const info = byId('info');
    const HINT = 'Drag to pan, wheel to zoom. Click a node or a connection to select it; '
        + 'double-click a component instance or an imported topology to open it.';
    function describe(ids: string[]): void {
        info.textContent = '';
        const selected = ids.map(id => findElement(current, id)).filter((e): e is SModelElement => e !== undefined);
        if (selected.length === 0) {
            const hint = document.createElement('span');
            hint.className = 'hint';
            hint.textContent = HINT;
            info.appendChild(hint);
            return;
        }
        for (const element of selected) {
            const line = document.createElement('div');
            const title = document.createElement('b');
            line.appendChild(title);
            if (element.type.startsWith('edge')) {
                const edge = element as FppSEdge;
                title.textContent = `${edge.sourceId} \u2192 ${edge.targetId}`;
                const count = edge.count ?? 1;
                const wires = (edge.detail ?? '').split('\n').filter(w => w !== '');
                line.appendChild(document.createTextNode(count > 1 ? `bus of ${count} connections` : 'connection'));
                if (wires.length > 0 && !(wires.length === 1 && count === 1 && wires[0] === title.textContent)) {
                    line.appendChild(document.createTextNode('\n' + wires.join('\n')));
                }
            } else {
                title.textContent = element.id;
                const page = target(element);
                if (page) {
                    line.appendChild(document.createTextNode(page.kind === 'topology'
                        ? `imported topology ${page.name}` : `instance of ${page.name}`));
                    const button = document.createElement('button');
                    button.textContent = 'Open';
                    button.addEventListener('click', () => open(page));
                    line.appendChild(button);
                } else {
                    const kind = (element as { kind?: string }).kind;
                    line.appendChild(document.createTextNode(kind ?? ''));
                }
            }
            info.appendChild(line);
        }
    }
    source.onSelect = describe;

    window.addEventListener('hashchange', show);
    show();
}

function findElement(parent: SModelElement | undefined, id: string): SModelElement | undefined {
    if (parent === undefined || parent.id === id) {
        return parent;
    }
    for (const child of parent.children ?? []) {
        const found = findElement(child, id);
        if (found) {
            return found;
        }
    }
    return undefined;
}

const data = (window as unknown as Record<string, ViewerData | undefined>)[VIEWER_DATA_GLOBAL];
if (data === undefined) {
    document.body.textContent = 'models.js is missing or did not load: this page needs the whole viewer folder.';
} else {
    start(data);
}
