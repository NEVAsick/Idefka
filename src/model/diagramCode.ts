import { neededHeight } from './compartments';
import { CARDS, defaultLink, LINKS, linkKinds } from './links';
import { hasCompartments, isLifeline, lifelineHead, GATEWAYS, JUNCTIONS, KINDS, NOTATIONS, TRIGGERS } from './notation';
import { uid } from './ops';
import { CONTEXT_ROLE_HINT, contextArrowRoles, isContext, labelOf } from './query';
import type { Arrow, Box, Diagram, Endpoint, EventTrigger, GatewayType, JunctionType, Model, NodeKind, Notation, Side } from './types';

const codeId = (item: Box | Arrow) => item.codeId ?? item.id;

const BOX_TEXT_OPTIONS = ['attrs', 'ops', 'keys', 'stereotype'] as const;
type BoxOption = 'junction' | 'sync' | 'trigger' | 'gateway' | (typeof BOX_TEXT_OPTIONS)[number];
const BOX_OPTIONS: Partial<Record<NodeKind, BoxOption[]>> = {
  junction: ['junction', 'sync'],
  gateway: ['gateway'],
  startEvent: ['trigger'],
  intermediateEvent: ['trigger'],
  endEvent: ['trigger'],
  epcConnector: ['junction'],
  class: ['attrs', 'ops', 'stereotype'],
  interface: ['attrs', 'ops', 'stereotype'],
  enumeration: ['attrs', 'ops', 'stereotype'],
  fragment: ['stereotype'],
  deployNode: ['stereotype'],
  device: ['stereotype'],
  component: ['stereotype'],
  artifact: ['stereotype'],
  entity: ['keys', 'attrs'],
};

const BOX_FIELDS = ['id', 'kind', 'name', 'x', 'y', 'w', 'h'];
const ARROW_OPTIONS: Partial<Record<Notation, ('mult0' | 'mult1' | 'card0' | 'card1' | 'seqY')[]>> = {
  class: ['mult0', 'mult1'],
  erd: ['card0', 'card1'],
  sequence: ['seqY'],
};
const CARD_VALUES = CARDS.map(({ value }) => value);

function translateEnd(end: Endpoint, ids: Map<string, string>): Endpoint {
  if (end.t === 'box') return { ...end, box: ids.get(end.box) ?? end.box };
  if (end.t === 'tap') return { ...end, arrow: ids.get(end.arrow) ?? end.arrow };
  return end;
}

function localIds(diagram: Diagram) {
  return new Map([...diagram.boxes, ...diagram.arrows].map(item => [item.id, codeId(item)]));
}

function localDiagram(diagram: Diagram, ids: Map<string, string>, model?: Model): Diagram {
  return {
    ...diagram,
    boxes: diagram.boxes.map(box => ({ ...box, id: codeId(box) })),
    arrows: diagram.arrows.map(arrow => ({
      ...arrow, id: codeId(arrow), label: model && arrow.parent ? labelOf(model, arrow) : arrow.label,
      from: translateEnd(arrow.from, ids), to: translateEnd(arrow.to, ids),
    })),
  };
}

export function diagramCode(model: Model, diagram: Diagram): string {
  return serializeCode(localDiagram(diagram, localIds(diagram), model));
}

function serializeCode(diagram: Diagram): string {
  const boxes = diagram.boxes.map(box => {
    const { id, kind, name, x, y, w, h } = box;
    const options = Object.fromEntries((BOX_OPTIONS[kind] ?? []).map(field => [field, box[field]]));
    return { id, kind, name, x, y, w, h, ...options };
  });
  const arrows = diagram.arrows.map(arrow => {
    const { id, label, from, to, bidir, link } = arrow;
    const options = Object.fromEntries((ARROW_OPTIONS[diagram.notation] ?? []).map(field => [field, arrow[field]]));
    return {
      id, label, from, to,
      ...(diagram.notation === 'dfd' && bidir ? { bidir } : {}),
      ...(LINKS[diagram.notation] ? { link } : {}),
      ...options,
    };
  });
  return JSON.stringify({ boxes, arrows }, null, 2);
}

export class DiagramCodeError extends Error {
  constructor(message: string, readonly path?: string) {
    super(message);
  }
}

function fail(message: string, path?: string): never {
  throw new DiagramCodeError(message, path);
}

function invalid(path: string, message: string): never {
  fail(path + ' — ' + message, path);
}

function object(value: unknown, path: string, fields: string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid(path, 'нужен объект.');
  for (const key of Object.keys(value)) {
    if (!fields.includes(key)) fail(path + ': неизвестное поле «' + key + '».', path + '.' + key);
  }
  return value as Record<string, unknown>;
}

function list(value: unknown, path: string): unknown[] {
  if (!Array.isArray(value)) invalid(path, 'нужен массив.');
  return value;
}

function string(value: unknown, path: string): string {
  if (typeof value !== 'string') invalid(path, 'нужна строка.');
  return value;
}

function number(value: unknown, path: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) invalid(path, 'нужно конечное число.');
  return value;
}

function choice<T extends string>(value: unknown, path: string, options: readonly T[]): T {
  const selected = options.find(option => option === value);
  if (selected === undefined) invalid(path, 'допустимы ' + options.join(', ') + '.');
  return selected;
}

function boolean(value: unknown, path: string): boolean {
  if (typeof value !== 'boolean') invalid(path, 'укажите true или false.');
  return value;
}

function endpoint(value: unknown, path: string): Endpoint {
  const type = (value as { t?: unknown } | null)?.t;
  if (type === 'tap' || type === 'free') {
    const end = object(value, path, type === 'tap' ? ['t', 'arrow', 'x', 'y'] : ['t', 'x', 'y']);
    const point = { x: number(end.x, path + '.x'), y: number(end.y, path + '.y') };
    return type === 'tap' ? { t: type, arrow: string(end.arrow, path + '.arrow'), ...point } : { t: type, ...point };
  }
  if (type !== 'box' && type !== 'border') invalid(path + '.t', 'допустимы box, border, tap, free.');
  const end = object(value, path, type === 'box' ? ['t', 'box', 'side'] : ['t', 'side', 'at', 'fixed']);
  const side = string(end.side, path + '.side') as Side;
  if (!['left', 'right', 'top', 'bottom'].includes(side)) invalid(path + '.side', 'допустимы left, right, top, bottom.');
  if (type === 'box') return { t: type, box: string(end.box, path + '.box'), side };
  if (end.fixed !== undefined && typeof end.fixed !== 'boolean') invalid(path + '.fixed', 'укажите true или false.');
  return { t: type, side, at: number(end.at, path + '.at'), ...(end.fixed !== undefined ? { fixed: end.fixed } : {}) };
}

function checkReferences(boxes: Box[], arrows: Arrow[]) {
  const boxIds = new Set(boxes.map(b => b.id));
  const indices = new Map(arrows.map((arrow, index) => [arrow.id, index]));
  const pending = new Set<string>();
  const done = new Set<string>();
  function visit(arrow: Arrow, index: number) {
    const path = 'arrows[' + index + ']';
    if (done.has(arrow.id)) return;
    if (pending.has(arrow.id)) fail('Циклическая ссылка между ветвями у стрелки «' + arrow.id + '».', path);
    pending.add(arrow.id);
    for (const key of ['from', 'to'] as const) {
      const end = arrow[key];
      const endPath = path + '.' + key;
      if (end.t === 'box' && !boxIds.has(end.box)) fail('Стрелка «' + arrow.id + '»: нет блока «' + end.box + '».', endPath + '.box');
      if (end.t === 'tap') {
        const target = indices.get(end.arrow);
        if (target === undefined) fail('Стрелка «' + arrow.id + '»: нет стрелки «' + end.arrow + '».', endPath + '.arrow');
        visit(arrows[target], target);
      }
    }
    pending.delete(arrow.id);
    done.add(arrow.id);
  }
  arrows.forEach(visit);
}

function defaultMessageY(boxes: Map<string, Box>, arrow: Arrow, nextY: number): number | undefined {
  if (arrow.link === 'anchor' || arrow.from.t !== 'box' || arrow.to.t !== 'box') return;
  const source = boxes.get(arrow.from.box);
  const target = boxes.get(arrow.to.box);
  if (!source || !target) return;
  if ((!isLifeline(source.kind) && source.kind !== 'activation') || (!isLifeline(target.kind) && target.kind !== 'activation')) return;
  const top = (box: Box) => box.y + (isLifeline(box.kind) ? lifelineHead(box.kind) + 8 : 0);
  const start = Math.max(top(source), top(target));
  const end = Math.min(source.y + source.h, target.y + target.h) - 8;
  return Math.max(start, Math.min(end, nextY));
}

function readDiagramCode(model: Model, diagramId: string, code: string) {
  const sheet = model.diagrams[diagramId];
  if (!sheet) fail('Лист диаграммы не найден.');
  const ids = localIds(sheet);
  const diagram = localDiagram(sheet, ids);
  const data = object(JSON.parse(code), 'Диаграмма', ['boxes', 'arrows']);
  const oldBoxes = new Map(diagram.boxes.map(b => [b.id, b]));
  const oldArrows = new Map(sheet.arrows.map(a => [codeId(a), a]));
  const used = new Set(sheet.tunneledArrows?.flatMap(a => [a.id, codeId(a)]));
  function idFor(value: unknown, path: string) {
    const input = string(value, path + '.id');
    const id = ids.get(input) ?? input;
    if (!id.trim() || used.has(id)) invalid(path + '.id', 'нужен непустой уникальный идентификатор. Указано «' + id + '».');
    used.add(id);
    return id;
  }

  const boxes = list(data.boxes, 'boxes').map((value, index): Box => {
    const path = 'boxes[' + index + ']';
    const kind = choice((value as { kind?: unknown } | null)?.kind, path + '.kind', NOTATIONS[diagram.notation].kinds);
    const row = object(value, path, [...BOX_FIELDS, ...(BOX_OPTIONS[kind] ?? [])]);
    const id = idFor(row.id, path);
    const old = oldBoxes.get(id);
    const w = number(row.w === undefined ? old?.w ?? KINDS[kind].w : row.w, path + '.w');
    const h = number(row.h === undefined ? old?.h ?? KINDS[kind].h : row.h, path + '.h');
    if (w <= 0 || h <= 0) fail(path + ' — ширина и высота должны быть больше нуля.', path + (w <= 0 ? '.w' : '.h'));
    const box: Box = {
      note: '', ...old, id, kind, w, h,
      name: row.name === undefined && KINDS[kind].noName ? '' : string(row.name, path + '.name'),
      x: number(row.x === undefined ? old?.x ?? 100 + (index % 3) * 300 : row.x, path + '.x'),
      y: number(row.y === undefined ? old?.y ?? 160 + Math.floor(index / 3) * 130 : row.y, path + '.y'),
    };
    if (row.junction !== undefined) box.junction = choice(row.junction, path + '.junction', Object.keys(JUNCTIONS) as JunctionType[]);
    if (row.sync !== undefined) box.sync = boolean(row.sync, path + '.sync');
    if (row.gateway !== undefined) box.gateway = choice(row.gateway, path + '.gateway', Object.keys(GATEWAYS) as GatewayType[]);
    if (row.trigger !== undefined) box.trigger = choice(row.trigger, path + '.trigger', Object.keys(TRIGGERS) as EventTrigger[]);
    for (const field of BOX_TEXT_OPTIONS) {
      if (row[field] !== undefined) box[field] = string(row[field], path + '.' + field);
    }
    if (kind === 'entity' && !old && row.keys === undefined) box.keys = 'id';
    if (hasCompartments(kind) && (row.h === undefined || (old && h === old.h && BOX_TEXT_OPTIONS.some(field => box[field] !== old[field])))) {
      box.h = Math.max(box.h, neededHeight(box));
    }
    return box;
  });
  for (const box of diagram.boxes) {
    if (box.child && !boxes.some(b => b.id === box.id && b.kind === box.kind)) {
      const index = boxes.findIndex(item => item.id === box.id);
      fail('У блока «' + box.id + '» есть декомпозиция. Сохраните его id и kind.', index < 0 ? 'boxes' : 'boxes[' + index + '].kind');
    }
  }
  if (isContext(diagram) && boxes.filter(b => b.kind === 'activity').length !== 1) fail('На A-0 должна быть ровно одна работа (activity).', 'boxes');

  const arrowFields = ['id', 'label', 'from', 'to', ...(ARROW_OPTIONS[diagram.notation] ?? [])];
  const links = linkKinds(sheet.notation);
  if (diagram.notation === 'dfd') arrowFields.push('bidir');
  if (links.length) arrowFields.push('link');
  const diagramWithBoxes = { ...diagram, boxes };
  const boxesById = new Map(boxes.map(box => [box.id, box]));
  let nextMessageY = -Infinity;
  const arrows = list(data.arrows, 'arrows').map((value, index): Arrow => {
    const path = 'arrows[' + index + ']';
    const row = object(value, path, arrowFields);
    const id = idFor(row.id, path);
    const old = oldArrows.get(id);
    const arrow = {
      note: '', ...old, id, label: row.label === undefined ? '' : string(row.label, path + '.label'),
      from: translateEnd(endpoint(row.from, path + '.from'), ids), to: translateEnd(endpoint(row.to, path + '.to'), ids),
    };
    if (old?.parent) {
      if (arrow.label !== old.label && arrow.label !== labelOf(model, old)) fail('Подпись стрелки «' + id + '» задаётся на родительском листе.', path + '.label');
      arrow.label = old.label;
      for (const key of ['from', 'to'] as const) {
        const before = old[key], after = arrow[key];
        if (before.t === 'border' && (after.t !== 'border' || after.side !== before.side)) {
          fail('Сторона рамки для стрелки «' + id + '» задаётся на родительском листе.', path + '.' + key);
        }
      }
    }
    if (links.length) {
      if (row.link !== undefined) arrow.link = choice(row.link, path + '.link', links);
      else if (!old) arrow.link = defaultLink(diagramWithBoxes, arrow);
    }
    if (diagram.notation === 'dfd') {
      if (row.bidir !== undefined && boolean(row.bidir, path + '.bidir')) arrow.bidir = true;
      else delete arrow.bidir;
    }
    if (row.mult0 !== undefined) arrow.mult0 = string(row.mult0, path + '.mult0');
    if (row.mult1 !== undefined) arrow.mult1 = string(row.mult1, path + '.mult1');
    if (row.card0 !== undefined) arrow.card0 = choice(row.card0, path + '.card0', CARD_VALUES);
    if (row.card1 !== undefined) arrow.card1 = choice(row.card1, path + '.card1', CARD_VALUES);
    if (diagram.notation === 'sequence') {
      if (row.seqY !== undefined) arrow.seqY = number(row.seqY, path + '.seqY');
      else if (!old) arrow.seqY = defaultMessageY(boxesById, arrow, nextMessageY);
      if (arrow.seqY !== undefined) nextMessageY = Math.max(nextMessageY, arrow.seqY + 40);
    }
    return arrow;
  });
  const arrowIds = new Set(arrows.map(a => a.id));
  for (const old of diagram.arrows) {
    if (old.parent && !arrowIds.has(old.id)) fail('Граничная стрелка «' + old.id + '» связана с родительским листом. Сохраните её id.', 'arrows');
  }
  checkReferences(boxes, arrows);
  const next = { ...diagramWithBoxes, arrows };
  for (const [id, role] of contextArrowRoles(next)) {
    if (role === 'conflict') fail('Стрелка «' + id + '». ' + CONTEXT_ROLE_HINT, 'arrows[' + arrows.findIndex(arrow => arrow.id === id) + ']');
  }
  return { sheet, diagram, next };
}

export function validateDiagramCode(model: Model, diagramId: string, code: string) {
  readDiagramCode(model, diagramId, code);
}

export function applyDiagramCode(model: Model, diagramId: string, code: string): boolean {
  const { sheet, diagram, next } = readDiagramCode(model, diagramId, code);
  if (serializeCode(next) === serializeCode(diagram)) return false;
  const { boxes, arrows } = next;
  const boxIds = new Map(sheet.boxes.map(box => [codeId(box), box.id]));
  const existingArrowIds = new Map(sheet.arrows.map(arrow => [codeId(arrow), arrow.id]));
  const internal = new Map<string, string>();
  for (const box of boxes) internal.set(box.id, boxIds.get(box.id) ?? uid('b'));
  for (const arrow of arrows) internal.set(arrow.id, existingArrowIds.get(arrow.id) ?? uid('a'));
  sheet.boxes = boxes.map(box => ({ ...box, codeId: box.id, id: internal.get(box.id)! }));
  sheet.arrows = arrows.map(arrow => ({
    ...arrow, codeId: arrow.id, id: internal.get(arrow.id)!,
    from: translateEnd(arrow.from, internal), to: translateEnd(arrow.to, internal),
  }));
  return true;
}
