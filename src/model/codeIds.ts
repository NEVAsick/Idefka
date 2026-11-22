import type { Arrow, Box, Diagram } from './types';

export function assignCodeIds(diagram: Diagram) {
  if (diagram.notation !== 'idef0' && diagram.notation !== 'dfd') return;
  const elements: (Box | Arrow)[] = [...diagram.boxes, ...diagram.arrows, ...(diagram.tunneledArrows ?? [])];
  const internalIds = new Set(elements.map(item => item.id));
  const used = new Set<string>();
  const unnamed: (Box | Arrow)[] = [];
  for (const item of elements) {
    const generated = /^[ab][a-z0-9]{12,}$/.test(item.id);
    const name = item.codeId ?? (generated ? undefined : item.id);
    if (typeof name === 'string' && name.trim() && !used.has(name) && (name === item.id || !internalIds.has(name))) {
      item.codeId = name;
      used.add(name);
    } else {
      unnamed.push(item);
    }
  }
  const counters = new Map<string, number>();
  for (const item of unnamed) {
    const prefix = 'kind' in item ? (item.kind === 'activity' ? 'process' : item.kind) : 'arrow';
    let n = counters.get(prefix) ?? 0;
    let name: string;
    do {
      n++;
      name = prefix + n;
    } while (used.has(name) || internalIds.has(name));
    item.codeId = name;
    used.add(name);
    counters.set(prefix, n);
  }
}
