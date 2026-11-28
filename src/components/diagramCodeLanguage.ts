import type { Completion, CompletionContext, CompletionSource } from '@codemirror/autocomplete';
import { jsonLanguage, jsonParseLinter } from '@codemirror/lang-json';
import { ensureSyntaxTree, syntaxTree } from '@codemirror/language';
import type { Diagnostic } from '@codemirror/lint';
import type { EditorState } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import { DiagramCodeError, validateDiagramCode } from '../model/diagramCode';
import { CARDS, linkKinds, LINKS } from '../model/links';
import { GATEWAYS, JUNCTIONS, KINDS, NOTATIONS, TRIGGERS } from '../model/notation';
import type { Model, Notation } from '../model/types';

type JsonNode = ReturnType<typeof syntaxTree>['topNode'];

function stringAt(state: EditorState, node: JsonNode | null) {
  if (!node || (node.name !== 'String' && node.name !== 'PropertyName')) return;
  try {
    const value: unknown = JSON.parse(state.sliceDoc(node.from, node.to));
    if (typeof value === 'string') return value;
  } catch {
    return undefined;
  }
}

function propertyNamed(state: EditorState, node: JsonNode, name: string) {
  return node.getChildren('Property').find(property => stringAt(state, property.getChild('PropertyName')) === name);
}

function references(state: EditorState, root: JsonNode, array: 'boxes' | 'arrows'): Completion[] {
  const object = root.getChild('Object');
  const rows = object && propertyNamed(state, object, array)?.getChild('Array');
  if (!rows) return [];
  const options = new Map<string, Completion>();
  for (const item of rows.getChildren('Object')) {
    const id = propertyNamed(state, item, 'id')?.getChild('String') ?? null;
    const label = stringAt(state, id);
    if (!label) continue;
    const name = propertyNamed(state, item, array === 'boxes' ? 'name' : 'label')?.getChild('String') ?? null;
    options.set(label, { label, detail: stringAt(state, name)?.split('\n')[0], type: 'variable' });
  }
  return [...options.values()];
}

function valueAtCursor(context: CompletionContext) {
  const { state, pos } = context;
  const tree = syntaxTree(state);
  let token = tree.resolveInner(pos, -1);
  if (token.name === 'Object') {
    let previous = pos;
    while (previous > token.from && /\s/.test(state.sliceDoc(previous - 1, previous))) previous--;
    token = tree.resolveInner(previous, -1);
  }
  const property = token.name === 'Property' ? token : token.parent?.name === 'Property' ? token.parent : null;
  if (!property) return;

  const key = stringAt(state, property.getChild('PropertyName'));
  const colon = property.getChild(':');
  if (!key || !colon || pos < colon.to) return;
  const text = state.sliceDoc(colon.to, pos);
  const typed = text.trimStart();
  const quoted = typed.startsWith('"');
  if (quoted ? !/^"(?:[^"\\\r\n]|\\.)*$/.test(typed) : !/^[\p{L}\p{N}_.-]*$/u.test(typed)) return;

  const value = property.getChild('String');
  const from = pos - typed.length + (quoted ? 1 : 0);
  const to = value ? value.to - 1 : pos;
  if (to < pos) return;
  return { key, from, to, quoted, closed: !!value };
}

export function diagramCodeCompletion(notation: Notation): CompletionSource {
  const variants = (values: string[]): Completion[] => values.map(label => ({ label, type: 'enum' }));
  const choices: Record<string, Completion[]> = {
    kind: NOTATIONS[notation].kinds.map(label => ({ label, detail: KINDS[label].title, type: 'enum' })),
    link: linkKinds(notation).map(label => ({ label, detail: LINKS[notation]?.find(option => option.value === label)?.label, type: 'enum' })),
    t: variants(['box', 'border', 'tap', 'free']),
    side: variants(['left', 'top', 'right', 'bottom']),
    junction: variants(Object.keys(JUNCTIONS)),
    gateway: variants(Object.keys(GATEWAYS)),
    trigger: variants(Object.keys(TRIGGERS)),
    card0: variants(CARDS.map(({ value }) => value)),
    card1: variants(CARDS.map(({ value }) => value)),
  };
  return context => {
    const value = valueAtCursor(context);
    if (!value) return null;
    const { key, from, to, quoted, closed } = value;
    let options: Completion[];
    if (key === 'box' || key === 'arrow') {
      const { state } = context;
      const tree = ensureSyntaxTree(state, state.doc.length, 30) ?? syntaxTree(state);
      options = references(state, tree.topNode, key === 'box' ? 'boxes' : 'arrows');
    } else {
      options = Object.hasOwn(choices, key) ? choices[key] : [];
    }
    if (!options.length) return null;
    return {
      from, to,
      options: options.map(option => {
        const json = JSON.stringify(option.label);
        return { ...option, apply: !quoted ? json : closed ? json.slice(1, -1) : json.slice(1) };
      }),
    };
  };
}

function nodeForPath(state: EditorState, root: JsonNode, path?: string) {
  let node = root.firstChild ?? root;
  for (const part of path?.match(/[^.[\]]+|\[\d+\]/g) ?? []) {
    if (part.startsWith('[') && node.name === 'Array') {
      const index = Number(part.slice(1, -1));
      const values = [];
      for (let child = node.firstChild; child; child = child.nextSibling) {
        if (child.name !== '[' && child.name !== ']' && child.name !== ',') values.push(child);
      }
      if (!values[index]) break;
      node = values[index];
    } else {
      const property = propertyNamed(state, node, part);
      if (!property?.lastChild) break;
      node = property.lastChild;
    }
  }
  return node;
}

const syntaxDiagnostics = jsonParseLinter();

export function diagramCodeDiagnostics(view: EditorView, model: Model, diagramId: string): Diagnostic[] {
  const { state } = view;
  const code = state.doc.toString();
  try {
    validateDiagramCode(model, diagramId, code);
    return [];
  } catch (error) {
    const tree = ensureSyntaxTree(state, state.doc.length, 50) ?? jsonLanguage.parser.parse(code);
    let from: number;
    let to: number;
    let message: string;
    if (error instanceof SyntaxError) {
      const native = syntaxDiagnostics(view)[0];
      const cursor = tree.cursor();
      while (!cursor.type.isError && cursor.next()) {}
      from = native?.from || (cursor.type.isError ? cursor.from : 0);
      to = Math.min(from + 1, state.doc.length);
      message = 'Ошибка синтаксиса JSON. ' + (native?.message ?? error.message);
    } else if (error instanceof DiagramCodeError) {
      const node = nodeForPath(state, tree.topNode, error.path);
      from = node.from;
      to = node.to;
      message = error.message;
    } else {
      throw error;
    }
    const line = state.doc.lineAt(from);
    return [{
      from, to: Math.min(to, line.to), severity: 'error',
      message: `Строка ${line.number}, столбец ${from - line.from + 1}. ${message}`,
    }];
  }
}
