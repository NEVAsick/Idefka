import {
  activateDocument, activeNotation, getDocument, getDocuments, getState, hasCodeDrafts, hasUnsavedChanges,
  loadModel, markSaved, markUnsaved, removeDocument, removeOpenDiagram, setState, toast, type CodeDraft, type OpenDocument,
} from '../store';
import type { Model, Notation } from '../model/types';
import { newModel } from '../model/ops';
import { parseModel, serialize } from '../model/file';
import { NOTATION_LIST } from '../model/notation';
import { hasNotationContent } from '../model/query';
import { modelSaveTarget, openFileDialog, openRecent, rememberRecent, saveModelFile, type FileHandle, type OpenedFile } from '../platform';
import { openDiagram } from './navigation';

const AUTOSAVE_KEY = 'cloneapp:autosave';

const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);

function initialNotation(model: Model, preferred?: Notation): Notation {
  if (preferred && hasNotationContent(model, preferred)) return preferred;
  return NOTATION_LIST.find(notation => hasNotationContent(model, notation)) ?? 'idef0';
}

async function confirmClose(id: number): Promise<boolean> {
  const document = getDocument(id);
  if (!document) return false;
  const pendingCode = hasCodeDrafts(document);
  if (!document.dirty && !pendingCode) return true;
  const answer = await new Promise<'save' | 'discard' | 'cancel'>(resolve =>
    setState({ dialog: { kind: 'unsaved', documentId: id, hasCodeDrafts: pendingCode, resolve } }),
  );
  setState({ dialog: null });
  if (answer === 'discard') return true;
  if (answer !== 'save' || !await saveDocument(id)) return false;
  const saved = getDocument(id);
  return !!saved && !hasUnsavedChanges(saved);
}

async function closeDocument(id: number) {
  if (getState().dialog || savingDocument === id || !await confirmClose(id)) return;
  removeDocument(id);
  autosave();
}

export async function closeOpenDiagram(id: number, notation: Notation) {
  if (getState().dialog || !getDocument(id)?.openDiagrams[notation]) return;
  if (removeOpenDiagram(id, notation)) autosave();
  else await closeDocument(id);
}

export function newFile() {
  if (!getState().dialog) setState({ dialog: { kind: 'new' } });
}

export function createModel(name: string) {
  const notation = activeNotation();
  setState({ dialog: null });
  loadModel(newModel(name.trim() || 'Новая модель'), null, notation);
}

async function documentForFile(handle: FileHandle | null, except?: number) {
  if (!handle) return;
  for (const { documentId, fileHandle } of getDocuments()) {
    if (!fileHandle || documentId === except) continue;
    const same = fileHandle === handle || await handle.isSameEntry?.(fileHandle).catch(() => false);
    if (same && getDocument(documentId)?.fileHandle === fileHandle) return documentId;
  }
}

let fileOperations: Promise<unknown> = Promise.resolve();

function inFileOrder<T>(action: () => Promise<T>): Promise<T> {
  const result = fileOperations.then(action);
  fileOperations = result.catch(() => undefined);
  return result;
}

export function openLaunchedFile(file: OpenedFile, preferred?: Notation): Promise<void> {
  return inFileOrder(async () => {
    try {
      const id = await documentForFile(file.handle);
      const existing = id === undefined ? undefined : getDocument(id);
      if (!existing) {
        const model = parseModel(file.content);
        loadModel(model, file.name, initialNotation(model, preferred), file.handle);
      } else if (!getState().editing) {
        const canShowPreferred = preferred && (existing.openDiagrams[preferred] || hasNotationContent(existing.model, preferred));
        activateDocument(existing.documentId, canShowPreferred ? preferred : undefined);
      }
      if (file.handle) void rememberRecent(file.handle).catch(() => undefined);
    } catch (error) {
      toast(errorText(error));
    }
  });
}

export async function openFile() {
  const preferred = activeNotation();
  try {
    const file = await openFileDialog();
    if (file) await openLaunchedFile(file, preferred);
  } catch (error) {
    toast(`Не удалось открыть файл: ${errorText(error)}`);
  }
}

export async function openRecentFile(name: string) {
  const preferred = activeNotation();
  try {
    const file = await openRecent(name);
    if (file) await openLaunchedFile(file, preferred);
    else toast(`Нет доступа к файлу «${name}». Откройте его через «Открыть…».`);
  } catch {
    toast(`Файл «${name}» не найден — возможно, его переместили или удалили.`);
  }
}

let savingDocument: number | null = null;

async function saveDocument(id: number, saveAs = false): Promise<boolean> {
  const document = getDocument(id);
  if (savingDocument !== null || !document) return false;
  const { model, fileHandle } = document;
  savingDocument = id;
  try {
    const file = await modelSaveTarget(saveAs ? null : fileHandle, model.meta.name || 'Модель');
    if (!file) return false;
    return await inFileOrder(async () => {
      if (await documentForFile(file.handle, id) !== undefined) {
        toast('Этот файл открыт в другой модели. Выберите другой файл для сохранения.');
        return false;
      }
      await saveModelFile(serialize(model), file);
      if (!markSaved(id, model, file.name, file.handle)) return false;
      if (file.handle) void rememberRecent(file.handle).catch(() => undefined);
      autosave();
      const saved = getDocument(id);
      const pendingCode = saved && hasCodeDrafts(saved) ? '. Черновик JSON ещё не применён.' : '';
      toast(`Сохранено: ${file.name}${pendingCode}`);
      return true;
    });
  } catch (error) {
    toast(`Не удалось сохранить: ${errorText(error)}`);
    return false;
  } finally {
    savingDocument = null;
  }
}

export function save(saveAs = false): Promise<boolean> {
  return saveDocument(getState().documentId, saveAs);
}

let draftWritten = false;

export function autosave() {
  const state = getState();
  const documents = getDocuments(state).filter(hasUnsavedChanges);
  if (!documents.length) {
    if (draftWritten) clearAutosave();
    return;
  }
  const drafts = documents.map(({ dirty, filePath, model, diagramId, openDiagrams, codeDrafts }) => ({
    filePath, model, diagramId, openDiagrams, modelDirty: dirty, notation: model.diagrams[diagramId]?.notation,
    codeDrafts: [...codeDrafts].flatMap(([id, { base, text }]) => Object.hasOwn(model.diagrams, id) ? [[id, { base, text }]] : []),
  }));
  const active = documents.findIndex((document) => document.documentId === state.documentId);
  try {
    localStorage.setItem(AUTOSAVE_KEY, JSON.stringify({ documents: drafts, active, t: Date.now() }));
    draftWritten = true;
  } catch {
    return;
  }
}

function clearAutosave() {
  draftWritten = false;
  try {
    localStorage.removeItem(AUTOSAVE_KEY);
  } catch {
    return;
  }
}

function restoreCodeDrafts(value: unknown, model: Model): Map<string, CodeDraft> {
  const drafts = new Map<string, CodeDraft>();
  if (!Array.isArray(value)) return drafts;
  for (const entry of value) {
    if (!Array.isArray(entry)) continue;
    const [id, draft] = entry;
    if (typeof id === 'string' && Object.hasOwn(model.diagrams, id) && typeof draft?.base === 'string' && typeof draft?.text === 'string') {
      drafts.set(id, { base: draft.base, text: draft.text });
    }
  }
  return drafts;
}

function restoreOpenDiagrams(value: unknown, model: Model): OpenDocument['openDiagrams'] {
  const diagrams: OpenDocument['openDiagrams'] = {};
  if (!value || typeof value !== 'object') return diagrams;
  for (const [key, id] of Object.entries(value)) {
    const notation = NOTATION_LIST.find(type => type === key);
    if (!notation || typeof id !== 'string') continue;
    diagrams[notation] = model.diagrams[id]?.notation === notation ? id : model.roots[notation];
  }
  return diagrams;
}

function restoreDraft(value: unknown): number | undefined {
  try {
    if (!value || typeof value !== 'object' || !('model' in value)) return;
    const draft = value as {
      model: unknown; notation?: unknown; codeDrafts?: unknown; openDiagrams?: unknown;
      modelDirty?: unknown; filePath?: unknown; diagramId?: unknown;
    };
    const model = parseModel(JSON.stringify(draft.model));
    const codeDrafts = restoreCodeDrafts(draft.codeDrafts, model);
    if (draft.modelDirty === false && !codeDrafts.size) return;
    const openDiagrams = restoreOpenDiagrams(draft.openDiagrams, model);
    const savedDiagram = typeof draft.diagramId === 'string' && Object.hasOwn(model.diagrams, draft.diagramId) ? model.diagrams[draft.diagramId] : undefined;
    const preferred = savedDiagram?.notation ?? NOTATION_LIST.find(type => type === draft.notation);
    const preferredIsOpen = preferred && (openDiagrams[preferred] || hasNotationContent(model, preferred) || codeDrafts.has(savedDiagram?.id ?? ''));
    const lastOpen = (Object.keys(openDiagrams) as Notation[]).at(-1);
    const notation = preferredIsOpen ? preferred : lastOpen ?? initialNotation(model);
    const diagramId = savedDiagram?.notation === notation ? savedDiagram.id : openDiagrams[notation] ?? model.roots[notation];
    const id = loadModel(model, typeof draft.filePath === 'string' ? draft.filePath : null, notation);
    setState({ openDiagrams: { ...openDiagrams, [notation]: diagramId } });
    openDiagram(diagramId);
    if (draft.modelDirty !== false) markUnsaved();
    setState({ codeDrafts, explorerTab: codeDrafts.has(getState().diagramId) ? 'code' : 'tree' });
    return id;
  } catch {
    return;
  }
}

export function restoreAutosave(): boolean {
  try {
    const raw = localStorage.getItem(AUTOSAVE_KEY);
    if (!raw || getState().dialog || getState().editing) return false;
    const saved = JSON.parse(raw);
    const drafts: unknown[] = Array.isArray(saved?.documents) ? saved.documents : [saved];
    const restored = drafts.map(restoreDraft);
    const count = restored.filter((id) => id !== undefined).length;
    if (!count) return false;
    const active = restored[Number.isInteger(saved?.active) ? saved.active : 0];
    activateDocument(active ?? getState().documentId);
    const code = getState().explorerTab === 'code';
    if (code) setState({ explorerHidden: false });
    draftWritten = true;
    if (count > 1) toast('Восстановлены черновики открытых моделей.');
    else toast(code ? 'Восстановлен черновик JSON во вкладке «Код».' : 'Восстановлен черновик. Чтобы записать его в файл, нажмите Ctrl+S.');
    return true;
  } catch {
    return false;
  }
}
