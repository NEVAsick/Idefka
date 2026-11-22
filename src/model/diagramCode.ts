import { KINDS, NOTATIONS } from './notation';
import { uid } from './ops';
import { CONTEXT_ROLE_HINT, contextArrowRoles, isContext, labelOf } from './query';
import type { Arrow, Box, Diagram, Endpoint, Model, NodeKind, Side } from './types';

const codeId = (item: Box | Arrow) => item.codeId ?? item.id;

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
  const boxes = diagram.boxes.map(({ id, kind, name, x, y, w, h }) => ({ id, kind, name, x, y, w, h }));
  const arrows = diagram.arrows.map(({ id, label, from, to, bidir }) => ({
    id, label, from, to, ...(diagram.notation === 'dfd' && bidir ? { bidir } : {}),
  }));
  return JSON.stringify({ boxes, arrows }, null, 2);
}

function fail(message: string): never {
  throw new Error(message);
}

function object(value: unknown, path: string, fields: string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(path + ' — нужен объект.');
  for (const key of Object.keys(value)) {
    if (!fields.includes(key)) fail(path + ': неизвестное поле «' + key + '».');
  }
  return value as Record<string, unknown>;
}

function list(value: unknown, path: string): unknown[] {
  if (!Array.isArray(value)) fail(path + ' — нужен массив.');
  return value;
}

function string(value: unknown, path: string): string {
  if (typeof value !== 'string') fail(path + ' — нужна строка.');
  return value;
}

function number(value: unknown, path: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) fail(path + ' — нужно конечное число.');
  return value;
}

function endpoint(value: unknown, path: string): Endpoint {
  const type = (value as { t?: unknown } | null)?.t;
  if (type === 'tap' || type === 'free') {
    const end = object(value, path, type === 'tap' ? ['t', 'arrow', 'x', 'y'] : ['t', 'x', 'y']);
    const point = { x: number(end.x, path + '.x'), y: number(end.y, path + '.y') };
    return type === 'tap' ? { t: type, arrow: string(end.arrow, path + '.arrow'), ...point } : { t: type, ...point };
  }
  if (type !== 'box' && type !== 'border') fail(path + '.t — допустимы box, border, tap, free.');
  const end = object(value, path, type === 'box' ? ['t', 'box', 'side'] : ['t', 'side', 'at', 'fixed']);
  const side = string(end.side, path + '.side') as Side;
  if (!['left', 'right', 'top', 'bottom'].includes(side)) fail(path + '.side — допустимы left, right, top, bottom.');
  if (type === 'box') return { t: type, box: string(end.box, path + '.box'), side };
  if (end.fixed !== undefined && typeof end.fixed !== 'boolean') fail(path + '.fixed — укажите true или false.');
  return { t: type, side, at: number(end.at, path + '.at'), ...(end.fixed !== undefined ? { fixed: end.fixed } : {}) };
}

function checkReferences(boxes: Box[], arrows: Arrow[]) {
  const boxIds = new Set(boxes.map(b => b.id));
  const byId = new Map(arrows.map(a => [a.id, a]));
  const pending = new Set<string>();
  const done = new Set<string>();
  function visit(arrow: Arrow) {
    if (done.has(arrow.id)) return;
    if (pending.has(arrow.id)) fail('Циклическая ссылка между ветвями у стрелки «' + arrow.id + '».');
    pending.add(arrow.id);
    for (const end of [arrow.from, arrow.to]) {
      if (end.t === 'box' && !boxIds.has(end.box)) fail('Стрелка «' + arrow.id + '»: нет блока «' + end.box + '».');
      if (end.t === 'tap') {
        const target = byId.get(end.arrow);
        if (!target) fail('Стрелка «' + arrow.id + '»: нет стрелки «' + end.arrow + '».');
        visit(target);
      }
    }
    pending.delete(arrow.id);
    done.add(arrow.id);
  }
  arrows.forEach(visit);
}

export function applyDiagramCode(model: Model, diagramId: string, code: string): boolean {
  const sheet = model.diagrams[diagramId];
  if (!sheet || (sheet.notation !== 'idef0' && sheet.notation !== 'dfd')) fail('Выберите лист IDEF0 или DFD.');
  const ids = localIds(sheet);
  const diagram = localDiagram(sheet, ids);
  const data = object(JSON.parse(code), 'Диаграмма', ['boxes', 'arrows']);
  const oldBoxes = new Map(diagram.boxes.map(b => [b.id, b]));
  const oldArrows = new Map(sheet.arrows.map(a => [codeId(a), a]));
  const used = new Set(sheet.tunneledArrows?.flatMap(a => [a.id, codeId(a)]));
  function idFor(value: unknown, path: string) {
    const input = string(value, path + '.id');
    const id = ids.get(input) ?? input;
    if (!id.trim() || used.has(id)) fail(path + '.id — нужен непустой уникальный идентификатор. Указано «' + id + '».');
    used.add(id);
    return id;
  }

  const boxes = list(data.boxes, 'boxes').map((value, index): Box => {
    const path = 'boxes[' + index + ']';
    const row = object(value, path, ['id', 'kind', 'name', 'x', 'y', 'w', 'h']);
    const id = idFor(row.id, path);
    const old = oldBoxes.get(id);
    const kind = string(row.kind, path + '.kind') as NodeKind;
    const kinds = NOTATIONS[diagram.notation].kinds;
    if (!kinds.includes(kind)) fail(path + '.kind — допустимы ' + kinds.join(', ') + '.');
    const w = number(row.w === undefined ? old?.w ?? KINDS[kind].w : row.w, path + '.w');
    const h = number(row.h === undefined ? old?.h ?? KINDS[kind].h : row.h, path + '.h');
    if (w <= 0 || h <= 0) fail(path + ' — ширина и высота должны быть больше нуля.');
    return {
      note: '', ...old, id, kind, name: string(row.name, path + '.name'), w, h,
      x: number(row.x === undefined ? old?.x ?? 100 + (index % 3) * 300 : row.x, path + '.x'),
      y: number(row.y === undefined ? old?.y ?? 160 + Math.floor(index / 3) * 130 : row.y, path + '.y'),
    };
  });
  for (const box of diagram.boxes) {
    if (box.child && !boxes.some(b => b.id === box.id && b.kind === box.kind)) {
      fail('У блока «' + box.id + '» есть декомпозиция. Сохраните его id и kind.');
    }
  }
  if (isContext(diagram) && boxes.filter(b => b.kind === 'activity').length !== 1) fail('На A-0 должна быть ровно одна работа (activity).');

  const arrowFields = ['id', 'label', 'from', 'to'];
  if (diagram.notation === 'dfd') arrowFields.push('bidir');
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
      if (arrow.label !== old.label && arrow.label !== labelOf(model, old)) fail('Подпись стрелки «' + id + '» задаётся на родительском листе.');
      arrow.label = old.label;
      for (const key of ['from', 'to'] as const) {
        const before = old[key], after = arrow[key];
        if (before.t === 'border' && (after.t !== 'border' || after.side !== before.side)) {
          fail('Сторона рамки для стрелки «' + id + '» задаётся на родительском листе.');
        }
      }
    }
    if (row.bidir !== undefined && typeof row.bidir !== 'boolean') fail(path + '.bidir — укажите true или false.');
    if (diagram.notation === 'dfd') {
      if (row.bidir) arrow.bidir = true;
      else delete arrow.bidir;
    }
    return arrow;
  });
  const arrowIds = new Set(arrows.map(a => a.id));
  for (const old of diagram.arrows) {
    if (old.parent && !arrowIds.has(old.id)) fail('Граничная стрелка «' + old.id + '» связана с родительским листом. Сохраните её id.');
  }
  checkReferences(boxes, arrows);
  const next = { ...diagram, boxes, arrows };
  for (const [id, role] of contextArrowRoles(next)) {
    if (role === 'conflict') fail('Стрелка «' + id + '». ' + CONTEXT_ROLE_HINT);
  }
  if (serializeCode(next) === serializeCode(diagram)) return false;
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
