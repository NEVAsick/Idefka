import { useSyncExternalStore } from 'react';
import type { Model, NodeKind, Notation } from './model/types';
import { NOTATIONS } from './model/notation';
import { newModel, normalize } from './model/ops';
import { hasNotationContent, invalidateIndex } from './model/query';
import type { FileHandle } from './platform';

export type Tool = 'select' | 'node' | 'arrow' | 'hand';
export type ThemePref = 'system' | 'light' | 'dark';

export interface Selection {
  boxes: string[];
  arrows: string[];
}

export interface Editing {
  kind: 'box' | 'arrow';
  id: string;
}

export interface CodeDraft {
  base: string;
  text: string;
  error?: string;
}

export type DialogState =
  | { kind: 'decompose'; boxId: string }
  | { kind: 'new' }
  | { kind: 'abc' }
  | { kind: 'unsaved'; documentId: number; hasCodeDrafts: boolean; resolve: (answer: 'save' | 'discard' | 'cancel') => void }
  | { kind: 'about' }
  | { kind: 'shortcuts' };

export interface OpenDocument {
  documentId: number;
  model: Model;
  savedModel: Model | null;
  explorerTab: 'tree' | 'arrows' | 'code';
  codeDrafts: ReadonlyMap<string, CodeDraft>;
  diagramId: string;
  openDiagrams: Partial<Record<Notation, string>>;
  sel: Selection;
  tool: Tool;
  nodeKind: NodeKind;
  filePath: string | null;
  fileHandle: FileHandle | null;
  dirty: boolean;
  past: Model[];
  future: Model[];
  placeholder: boolean;
}

export interface State extends OpenDocument {
  inactiveDocuments: readonly OpenDocument[];
  explorerHidden: boolean;
  inspectorHidden: boolean;
  editing: Editing | null;
  theme: ThemePref;
  showGrid: boolean;
  showFrame: boolean;
  dialog: DialogState | null;
  toast: { text: string; id: number } | null;
  zoom: number;
}

type Prefs = Partial<Pick<State, 'theme' | 'showGrid' | 'showFrame' | 'inspectorHidden'>>;

const PREFS_KEY = 'cloneapp:prefs';
const HISTORY_LIMIT = 300;
const COALESCE_MS = 1500;
const TOAST_MS = 3200;

const THEMES: ThemePref[] = ['system', 'light', 'dark'];

let nextDocumentId = 0;

function makeDocument(model: Model, filePath: string | null, notation: Notation, fileHandle: FileHandle | null, placeholder = false): OpenDocument {
  const diagramId = model.roots[notation];
  return {
    documentId: nextDocumentId++,
    model,
    savedModel: model,
    explorerTab: 'tree',
    codeDrafts: new Map(),
    diagramId,
    openDiagrams: placeholder ? {} : { [notation]: diagramId },
    sel: { boxes: [], arrows: [] },
    tool: 'select',
    nodeKind: NOTATIONS[notation].kinds[0],
    filePath,
    fileHandle,
    dirty: false,
    past: [],
    future: [],
    placeholder,
  };
}

const prefs = loadPrefs();

let state: State = {
  ...makeDocument(newModel(), null, 'idef0', null, true),
  inactiveDocuments: [],
  explorerHidden: false,
  inspectorHidden: prefs.inspectorHidden ?? false,
  editing: null,
  theme: prefs.theme ?? 'system',
  showGrid: prefs.showGrid ?? true,
  showFrame: prefs.showFrame ?? true,
  dialog: null,
  toast: null,
  zoom: 1,
};

const listeners = new Set<() => void>();

export const getState = () => state;

export function getDocuments(current = state): OpenDocument[] {
  return [...current.inactiveDocuments, current].sort((a, b) => a.documentId - b.documentId);
}

export function getDocument(id: number, current = state): OpenDocument | undefined {
  return current.documentId === id ? current : current.inactiveDocuments.find((document) => document.documentId === id);
}

export function activeNotation(document: OpenDocument = state): Notation {
  return document.model.diagrams[document.diagramId]?.notation ?? 'idef0';
}

export function diagramForNotation({ model, openDiagrams }: OpenDocument, notation: Notation): string {
  const id = openDiagrams[notation];
  return id && model.diagrams[id]?.notation === notation ? id : model.roots[notation];
}

function rememberDiagram(document: OpenDocument, diagramId: string): OpenDocument['openDiagrams'] {
  const { model, openDiagrams } = document;
  const notation = model.diagrams[diagramId]?.notation;
  if (!notation || openDiagrams[notation] === diagramId) return openDiagrams;
  return { ...openDiagrams, [notation]: diagramId };
}

function diagramNavigation(document: OpenDocument, diagramId: string, selectBox?: string) {
  const kinds = NOTATIONS[document.model.diagrams[diagramId].notation].kinds;
  return {
    diagramId,
    sel: { boxes: selectBox ? [selectBox] : [], arrows: [] },
    nodeKind: kinds.includes(document.nodeKind) ? document.nodeKind : kinds[0],
    tool: document.tool === 'node' ? 'select' as const : document.tool,
  };
}

export function openDiagram(id: string, selectBox?: string) {
  const diagram = state.model.diagrams[id];
  if (!diagram) return;
  const showInList = state.openDiagrams[diagram.notation] || hasNotationContent(state.model, diagram.notation);
  setState({
    ...diagramNavigation(state, id, selectBox),
    openDiagrams: showInList ? rememberDiagram(state, id) : state.openDiagrams,
    editing: null,
  });
}

export function setState(patch: Partial<State>) {
  state = { ...state, ...patch };
  if ('theme' in patch || 'showGrid' in patch || 'showFrame' in patch || 'inspectorHidden' in patch) savePrefs();
  listeners.forEach((listener) => listener());
}

export function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useStore(): State {
  return useSyncExternalStore(subscribe, getState, getState);
}

export function hasCodeDrafts({ model, codeDrafts }: Pick<OpenDocument, 'model' | 'codeDrafts'>): boolean {
  for (const id of codeDrafts.keys()) {
    if (Object.hasOwn(model.diagrams, id)) return true;
  }
  return false;
}

export function hasUnsavedChanges(document: OpenDocument): boolean {
  return document.dirty || hasCodeDrafts(document);
}

export function setCodeDraft(id: string, draft?: CodeDraft) {
  const drafts = new Map(state.codeDrafts);
  if (draft) drafts.set(id, draft);
  else if (!drafts.delete(id)) return;
  setState({ codeDrafts: drafts, openDiagrams: draft ? rememberDiagram(state, id) : state.openDiagrams });
}

let lastCoalesce: { key: string; time: number } | null = null;
let gestureStart: Model | null = null;

function changedModel(change: (model: Model) => unknown): Model | null {
  const next = structuredClone(state.model);
  invalidateIndex(next);
  if (change(next) === false) return null;
  normalize(next);
  next.meta.modified = new Date().toISOString();
  return next;
}

const withHistory = (model: Model) => [...state.past.slice(-HISTORY_LIMIT + 1), model];

export function commit<T>(change: (model: Model) => T, coalesceKey?: string): T | undefined {
  let result: T | undefined;
  const next = changedModel((model) => (result = change(model)));
  if (!next) return undefined;

  const now = Date.now();
  const merge = coalesceKey && lastCoalesce?.key === coalesceKey && now - lastCoalesce.time < COALESCE_MS;
  lastCoalesce = coalesceKey ? { key: coalesceKey, time: now } : null;

  setState({
    model: next,
    openDiagrams: rememberDiagram(state, state.diagramId),
    past: merge ? state.past : withHistory(state.model),
    future: [],
    dirty: true,
    sel: pruneSelection(next, state.diagramId, state.sel),
  });
  return result;
}

export function beginGesture() {
  gestureStart = state.model;
}

export function live(change: (model: Model) => void | false) {
  const next = changedModel(change);
  if (next) setState({ model: next, openDiagrams: rememberDiagram(state, state.diagramId), dirty: true });
}

export function endGesture() {
  if (gestureStart && gestureStart !== state.model) setState({ past: withHistory(gestureStart), future: [] });
  gestureStart = null;
  lastCoalesce = null;
}

function travelTo(model: Model, past: Model[], future: Model[]) {
  const diagramId = model.diagrams[state.diagramId] ? state.diagramId : model.roots[activeNotation()];
  setState({ model, past, future, dirty: model !== state.savedModel, diagramId, sel: pruneSelection(model, diagramId, state.sel), editing: null });
  lastCoalesce = null;
}

export function undo() {
  const previous = state.past[state.past.length - 1];
  if (previous) travelTo(previous, state.past.slice(0, -1), [state.model, ...state.future]);
}

export function redo() {
  const [next, ...rest] = state.future;
  if (next) travelTo(next, [...state.past, state.model], rest);
}

function pruneSelection(model: Model, diagramId: string, selection: Selection): Selection {
  const diagram = model.diagrams[diagramId];
  if (!diagram) return { boxes: [], arrows: [] };
  const boxIds = new Set(diagram.boxes.map((b) => b.id));
  const arrowIds = new Set(diagram.arrows.map((a) => a.id));
  const boxes = selection.boxes.filter((id) => boxIds.has(id));
  const arrows = selection.arrows.filter((id) => arrowIds.has(id));
  const unchanged = boxes.length === selection.boxes.length && arrows.length === selection.arrows.length;
  return unchanged ? selection : { boxes, arrows };
}

export function markSaved(id: number, model: Model, filePath: string, fileHandle: FileHandle | null): boolean {
  const document = getDocument(id);
  if (!document) return false;
  const openDiagrams = Object.keys(document.openDiagrams).length ? document.openDiagrams : rememberDiagram(document, document.diagramId);
  updateDocument(id, { savedModel: model, filePath, fileHandle, dirty: document.model !== model, placeholder: false, openDiagrams });
  return true;
}

export function markUnsaved() {
  setState({ savedModel: null, dirty: true });
}

function snapshotDocument(): OpenDocument {
  const {
    documentId, model, savedModel, explorerTab, codeDrafts, diagramId, openDiagrams, sel, tool,
    nodeKind, filePath, fileHandle, dirty, past, future, placeholder,
  } = state;
  return {
    documentId, model, savedModel, explorerTab, codeDrafts, diagramId, openDiagrams, sel, tool,
    nodeKind, filePath, fileHandle, dirty, past, future, placeholder,
  };
}

function updateDocument(id: number, patch: Partial<OpenDocument>) {
  if (state.documentId === id) setState(patch);
  else setState({ inactiveDocuments: state.inactiveDocuments.map(item => item.documentId === id ? { ...item, ...patch } : item) });
}

function inactiveAfterSwitch(except?: number): OpenDocument[] {
  const others = state.inactiveDocuments.filter(document => document.documentId !== except);
  if (state.placeholder && !Object.keys(state.openDiagrams).length && !hasUnsavedChanges(state) && !state.past.length && !state.future.length) return others;
  return [...others, snapshotDocument()];
}

function lastOpenNotation(openDiagrams: OpenDocument['openDiagrams']): Notation | undefined {
  return (Object.keys(openDiagrams) as Notation[]).at(-1);
}

function showDocument(document: OpenDocument, inactiveDocuments: readonly OpenDocument[], notation?: Notation) {
  const current = activeNotation(document);
  const selected = notation ?? (document.openDiagrams[current] ? current : lastOpenNotation(document.openDiagrams));
  const diagramId = selected ? diagramForNotation(document, selected) : document.diagramId;
  const openDiagrams = notation ? rememberDiagram(document, diagramId) : document.openDiagrams;
  const location = diagramId === document.diagramId ? {} : diagramNavigation(document, diagramId);
  if (document.documentId === state.documentId) {
    if (diagramId !== state.diagramId || openDiagrams !== state.openDiagrams) setState({ ...location, openDiagrams, editing: null });
    return;
  }
  setState({ ...document, ...location, openDiagrams, inactiveDocuments, editing: null });
}

export function loadModel(model: Model, filePath: string | null, notation: Notation = 'idef0', fileHandle: FileHandle | null = null): number {
  const document = makeDocument(model, filePath, notation, fileHandle);
  if (state.dialog || state.editing) {
    setState({ inactiveDocuments: [...state.inactiveDocuments, document] });
  } else {
    endGesture();
    showDocument(document, inactiveAfterSwitch());
  }
  return document.documentId;
}

export function activateDocument(id: number, notation?: Notation) {
  if (state.dialog) return;
  const document = getDocument(id);
  if (!document) return;
  endGesture();
  showDocument(document, id === state.documentId ? state.inactiveDocuments : inactiveAfterSwitch(id), notation);
}

export function removeOpenDiagram(id: number, notation: Notation): boolean {
  const document = getDocument(id);
  if (!document) return false;
  const { [notation]: closed, ...openDiagrams } = document.openDiagrams;
  const next = lastOpenNotation(openDiagrams);
  if (!closed || !next) return false;
  if (activeNotation(document) !== notation) {
    updateDocument(id, { openDiagrams });
    return true;
  }
  const location = diagramNavigation(document, diagramForNotation(document, next));
  if (state.documentId === id) {
    endGesture();
    setState({ ...location, openDiagrams, editing: null });
  } else {
    updateDocument(id, { ...location, openDiagrams });
  }
  return true;
}

export function removeDocument(id: number) {
  if (state.documentId !== id) {
    setState({ inactiveDocuments: state.inactiveDocuments.filter((item) => item.documentId !== id) });
    return;
  }
  endGesture();
  const others = [...state.inactiveDocuments].sort((a, b) => a.documentId - b.documentId);
  const next = others.find((document) => document.documentId > id) ?? others.at(-1);
  const document = next ?? makeDocument(newModel(), null, 'idef0', null, true);
  showDocument(document, others.filter((item) => item.documentId !== document.documentId));
}

export function select(selection: Partial<Selection>) {
  setState({ sel: { boxes: selection.boxes ?? [], arrows: selection.arrows ?? [] } });
}

let toastCounter = 0;

export function toast(text: string) {
  const id = ++toastCounter;
  setState({ toast: { text, id } });
  setTimeout(() => {
    if (state.toast?.id === id) setState({ toast: null });
  }, TOAST_MS);
}

function loadPrefs(): Prefs {
  try {
    const saved = JSON.parse(localStorage.getItem(PREFS_KEY) || '{}');
    if (!saved || typeof saved !== 'object') return {};
    return {
      theme: THEMES.includes(saved.theme) ? saved.theme : undefined,
      showGrid: typeof saved.showGrid === 'boolean' ? saved.showGrid : undefined,
      showFrame: typeof saved.showFrame === 'boolean' ? saved.showFrame : undefined,
      inspectorHidden: typeof saved.inspectorHidden === 'boolean' ? saved.inspectorHidden : undefined,
    };
  } catch {
    return {};
  }
}

function savePrefs() {
  const { theme, showGrid, showFrame, inspectorHidden } = state;
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify({ theme, showGrid, showFrame, inspectorHidden }));
  } catch {
    return;
  }
}
