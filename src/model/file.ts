import { CARDS, linkKinds } from './links';
import { DIAGRAM_STATUSES, GATEWAYS, JUNCTIONS, KINDS, NOTATIONS, NOTATION_LIST, TRIGGERS } from './notation';
import { newModel, normalize, uid } from './ops';
import { AREA } from './sheet';
import { FORMAT, VERSION, type AbcSettings, type Arrow, type Box, type Diagram, type Endpoint, type EventTrigger, type GatewayType, type JunctionType, type LinkKind, type Model, type Notation, type Pt, type Side } from './types';

type JsonObject = Record<string, unknown>;

const SIDES: Side[] = ['left', 'top', 'right', 'bottom'];
const STATUSES = DIAGRAM_STATUSES.map(({ value }) => value);
const CARDINALITIES = CARDS.map(({ value }) => value);
const JUNCTION_TYPES = Object.keys(JUNCTIONS) as JunctionType[];
const GATEWAY_TYPES = Object.keys(GATEWAYS) as GatewayType[];
const EVENT_TRIGGERS = Object.keys(TRIGGERS) as EventTrigger[];

const isObject = (value: unknown): value is JsonObject => value !== null && typeof value === 'object' && !Array.isArray(value);
const objects = (value: unknown): JsonObject[] => Array.isArray(value) ? value.filter(isObject) : [];
const string = (value: unknown) => typeof value === 'string' ? value : undefined;
const text = (value: unknown, fallback = '') => typeof value === 'number' || typeof value === 'boolean' ? String(value) : string(value) ?? fallback;
const number = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? value : undefined;
const positive = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined;
const bool = (value: unknown) => typeof value === 'boolean' ? value : undefined;
const choice = <T extends string>(value: unknown, choices: readonly T[]) => choices.find(option => option === value);

export function serialize(model: Model): string {
  return JSON.stringify(model, null, 2);
}

function readPoint(value: unknown): Pt | undefined {
  if (!isObject(value)) return;
  const x = number(value.x);
  const y = number(value.y);
  if (x !== undefined && y !== undefined) return { x, y };
}

function readEndpoint(value: unknown): Endpoint {
  const fallback = { t: 'free', x: AREA.x + 40, y: AREA.y + 40 } as const;
  if (!isObject(value)) return fallback;
  const side = choice(value.side, SIDES);
  if (value.t === 'box' && typeof value.box === 'string' && side) return { t: 'box', box: value.box, side };
  const at = number(value.at);
  if (value.t === 'border' && side && at !== undefined) return { t: 'border', side, at, fixed: bool(value.fixed) };
  const point = readPoint(value);
  if (point && value.t === 'tap' && typeof value.arrow === 'string') return { t: 'tap', arrow: value.arrow, ...point };
  return point ? { t: 'free', ...point } : fallback;
}

function readBox(value: JsonObject, notation: Notation): Box {
  const kinds = NOTATIONS[notation].kinds;
  const kind = choice(value.kind, kinds) ?? kinds[0];
  const { w, h } = KINDS[kind];
  const costs: [string, number][] = [];
  if (isObject(value.costs)) {
    for (const [id, amount] of Object.entries(value.costs)) {
      const cost = number(amount);
      if (cost !== undefined) costs.push([id, cost]);
    }
  }
  return {
    id: string(value.id) || uid('b'),
    codeId: string(value.codeId),
    kind,
    name: text(value.name),
    note: text(value.note),
    x: number(value.x) ?? AREA.x + 40,
    y: number(value.y) ?? AREA.y + 40,
    w: positive(value.w) ?? w,
    h: positive(value.h) ?? h,
    child: string(value.child),
    junction: choice(value.junction, JUNCTION_TYPES),
    sync: bool(value.sync),
    trigger: choice(value.trigger, EVENT_TRIGGERS),
    gateway: choice(value.gateway, GATEWAY_TYPES),
    stereotype: string(value.stereotype),
    attrs: string(value.attrs),
    ops: string(value.ops),
    keys: string(value.keys),
    squiggleTo: string(value.squiggleTo),
    costs: costs.length ? Object.fromEntries(costs) : undefined,
    frequency: number(value.frequency),
    duration: number(value.duration),
    fontSize: positive(value.fontSize),
  };
}

function readRoute(value: unknown): Pt[] | undefined {
  if (!Array.isArray(value)) return;
  const points = value.map(readPoint);
  return points.every(point => point !== undefined) ? points : undefined;
}

function readArrow(value: JsonObject, links: LinkKind[]): Arrow {
  const labelAnchorRatio = number(value.labelAnchorRatio);
  return {
    id: string(value.id) || uid('a'),
    codeId: string(value.codeId),
    label: text(value.label),
    note: text(value.note),
    from: readEndpoint(value.from),
    to: readEndpoint(value.to),
    parent: string(value.parent),
    link: choice(value.link, links),
    bidir: bool(value.bidir),
    tunnel: bool(value.tunnel),
    color: string(value.color),
    squiggle: bool(value.squiggle),
    route: readRoute(value.route),
    labelDx: number(value.labelDx),
    labelDy: number(value.labelDy),
    mult0: string(value.mult0),
    mult1: string(value.mult1),
    card0: choice(value.card0, CARDINALITIES),
    card1: choice(value.card1, CARDINALITIES),
    seqY: number(value.seqY),
    offsetFrom: number(value.offsetFrom),
    offsetTo: number(value.offsetTo),
    labelAnchorRatio: labelAnchorRatio !== undefined && labelAnchorRatio >= 0 && labelAnchorRatio <= 1 ? labelAnchorRatio : undefined,
    fontSize: positive(value.fontSize),
    labelWidth: positive(value.labelWidth),
    labelHeight: positive(value.labelHeight),
  };
}

function readDiagram(value: JsonObject, id: string, notationHint?: Notation): Diagram {
  const notation = choice(value.notation, NOTATION_LIST) ?? notationHint ?? 'idef0';
  const parent = isObject(value.parent) ? value.parent : {};
  const links = linkKinds(notation);
  return {
    id,
    notation,
    parent: typeof parent.diagram === 'string' && typeof parent.box === 'string' ? { diagram: parent.diagram, box: parent.box } : undefined,
    status: choice(value.status, STATUSES) ?? 'working',
    boxes: objects(value.boxes).map(box => readBox(box, notation)),
    arrows: objects(value.arrows).map(arrow => readArrow(arrow, links)),
    tunneledArrows: Array.isArray(value.tunneledArrows) ? objects(value.tunneledArrows).map(arrow => readArrow(arrow, links)) : undefined,
  };
}

function declaredRoots(value: JsonObject, diagrams: Map<string, JsonObject>) {
  const roots = isObject(value.roots) ? value.roots : {};
  const ids = new Map<Notation, string>();
  for (const notation of NOTATION_LIST) {
    const id = roots[notation];
    if (typeof id === 'string' && diagrams.has(id)) ids.set(notation, id);
  }
  const legacyRoot = typeof value.root === 'string' ? diagrams.get(value.root) : undefined;
  if (!ids.size && legacyRoot && typeof value.root === 'string') {
    ids.set(choice(legacyRoot.notation, NOTATION_LIST) ?? 'idef0', value.root);
  }
  return ids;
}

function completeRoots(declared: Map<Notation, string>, diagrams: Map<string, Diagram>): Model['roots'] {
  let defaults: Model | undefined;
  const roots = {} as Model['roots'];
  for (const notation of NOTATION_LIST) {
    const declaredId = declared.get(notation);
    const root = declaredId === undefined ? undefined : diagrams.get(declaredId);
    if (root?.notation === notation) {
      roots[notation] = root.id;
      continue;
    }
    const existing = [...diagrams.values()].find(diagram => diagram.notation === notation && !diagram.parent);
    if (existing) {
      roots[notation] = existing.id;
      continue;
    }
    defaults ??= newModel();
    const id = defaults.roots[notation];
    diagrams.set(id, defaults.diagrams[id]);
    roots[notation] = id;
  }
  return roots;
}

function repairDecompositions(roots: Model['roots'], diagrams: Map<string, Diagram>) {
  const pending = Object.values(roots).map(id => diagrams.get(id)!);
  const reached = new Set(pending.map(diagram => diagram.id));
  for (const root of pending) delete root.parent;
  while (pending.length) {
    const diagram = pending.pop()!;
    for (const box of diagram.boxes) {
      if (!box.child) continue;
      const child = diagrams.get(box.child);
      if (
        !child || reached.has(child.id) || child.notation !== diagram.notation ||
        child.parent?.diagram !== diagram.id || child.parent.box !== box.id
      ) {
        delete box.child;
        continue;
      }
      reached.add(child.id);
      pending.push(child);
    }
  }
  for (const diagram of diagrams.values()) {
    if (reached.has(diagram.id)) continue;
    delete diagram.parent;
    for (const box of diagram.boxes) delete box.child;
  }
}

function readMeta(value: unknown): Model['meta'] {
  const meta = isObject(value) ? value : {};
  return {
    name: text(meta.name, 'Модель'),
    author: text(meta.author),
    purpose: text(meta.purpose),
    viewpoint: text(meta.viewpoint),
    created: text(meta.created),
    modified: text(meta.modified),
  };
}

function readAbc(value: unknown): AbcSettings {
  const abc = isObject(value) ? value : {};
  return {
    currency: text(abc.currency, '₽'),
    timeUnit: text(abc.timeUnit, 'ч'),
    show: bool(abc.show) ?? false,
    centers: objects(abc.centers).map(center => ({ id: text(center.id) || uid('c'), name: text(center.name), note: text(center.note) })),
  };
}

function parseJson(content: string): unknown {
  try {
    return JSON.parse(content);
  } catch {
    throw new Error('Файл повреждён или это не JSON.');
  }
}

export function parseModel(content: string): Model {
  const raw = parseJson(content);
  if (!isObject(raw) || raw.format !== FORMAT) throw new Error('Это не файл модели Idefka.');
  if (typeof raw.version !== 'number' || !Number.isInteger(raw.version) || raw.version < 0) throw new Error('В файле модели указана некорректная версия.');
  if (raw.version > VERSION) throw new Error('Файл создан более новой версией Idefka. Обновите страницу.');
  if (!isObject(raw.diagrams)) throw new Error('В файле нет диаграмм.');
  const source = new Map(Object.entries(raw.diagrams).filter((entry): entry is [string, JsonObject] => isObject(entry[1])));
  if (!source.size) throw new Error('В файле нет диаграмм.');

  const declared = declaredRoots(raw, source);
  const hints = new Map([...declared].map(([notation, id]) => [id, notation]));
  const diagrams = new Map([...source].map(([id, value]) => [id, readDiagram(value, id, hints.get(id))]));
  const roots = completeRoots(declared, diagrams);
  repairDecompositions(roots, diagrams);

  const model: Model = {
    format: FORMAT, version: VERSION, roots, diagrams: Object.fromEntries(diagrams),
    meta: readMeta(raw.meta), abc: readAbc(raw.abc),
  };
  normalize(model);
  return model;
}
