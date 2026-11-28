import { getState, hasCodeDrafts, loadModel, markSaved, markUnsaved, setState, toast, type CodeDraft } from '../store';
import type { Model, Notation } from '../model/types';
import { newModel } from '../model/ops';
import { parseModel, serialize } from '../model/file';
import { NOTATIONS, NOTATION_LIST } from '../model/notation';
import { openFileDialog, openRecent, saveModelFile, setCurrentFile, type OpenedFile } from '../platform';
import { openDiagram } from './navigation';

const AUTOSAVE_KEY = 'cloneapp:autosave';

const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);

function firstUsedNotation(model: Model): Notation {
  const used = (notation: Notation) => {
    const root = model.diagrams[model.roots[notation]];
    if (!root) return false;
    if (notation === 'idef0') return root.arrows.length > 0 || root.boxes.length > 1 || root.boxes.some((b) => b.child);
    return root.boxes.length > 0 || root.arrows.length > 0;
  };
  return NOTATION_LIST.find(used) ?? 'idef0';
}

function show(model: Model, filePath: string | null, notation: Notation) {
  loadModel(model, filePath, notation);
  setState({ nodeKind: NOTATIONS[notation].kinds[0] });
}

async function confirmDiscard(): Promise<boolean> {
  const state = getState();
  const pendingCode = hasCodeDrafts(state);
  if (!state.dirty && !pendingCode) return true;
  if (state.dialog?.kind === 'unsaved') return false;
  const answer = await new Promise<'save' | 'discard' | 'cancel'>(resolve =>
    setState({ dialog: { kind: 'unsaved', hasCodeDrafts: pendingCode, resolve } }),
  );
  setState({ dialog: null });
  if (answer === 'cancel') return false;
  if (answer === 'save') return await save() && !getState().dirty && !hasCodeDrafts(getState());
  return true;
}

export async function newFile() {
  if (await confirmDiscard()) setState({ dialog: { kind: 'new' } });
}

export function createModel(name: string) {
  setCurrentFile(null);
  const { model, diagramId } = getState();
  const notation = model.diagrams[diagramId]?.notation ?? 'idef0';
  show(newModel(name.trim() || 'Новая модель'), null, notation);
  setState({ dialog: null });
  clearAutosave();
}

function openContent(file: OpenedFile) {
  try {
    const model = parseModel(file.content);
    setCurrentFile(file.handle);
    show(model, file.name, firstUsedNotation(model));
    clearAutosave();
  } catch (error) {
    toast(errorText(error));
  }
}

export async function openLaunchedFile(file: OpenedFile) {
  if (await confirmDiscard()) openContent(file);
}

export async function openFile() {
  if (!(await confirmDiscard())) return;
  try {
    const file = await openFileDialog();
    if (file) openContent(file);
  } catch (error) {
    toast(`Не удалось открыть файл: ${errorText(error)}`);
  }
}

export async function openRecentFile(name: string) {
  if (!(await confirmDiscard())) return;
  try {
    const file = await openRecent(name);
    if (file) openContent(file);
    else toast(`Нет доступа к файлу «${name}». Откройте его через «Открыть…».`);
  } catch {
    toast(`Файл «${name}» не найден — возможно, его переместили или удалили.`);
  }
}

let saving = false;

export async function save(saveAs = false): Promise<boolean> {
  if (saving) return false;
  const { model, documentVersion } = getState();
  saving = true;
  try {
    const file = await saveModelFile(serialize(model), saveAs, model.meta.name || 'Модель');
    if (!file || getState().documentVersion !== documentVersion) return false;
    setCurrentFile(file.handle);
    markSaved(model, file.name);
    autosave();
    const pendingCode = hasCodeDrafts(getState()) ? '. Черновик JSON ещё не применён.' : '';
    toast(`Сохранено: ${file.name}${pendingCode}`);
    return true;
  } catch (error) {
    toast(`Не удалось сохранить: ${errorText(error)}`);
    return false;
  } finally {
    saving = false;
  }
}

let draftWritten = false;

export function autosave() {
  const { dirty, filePath, model, diagramId, codeDrafts } = getState();
  const activeDrafts = [...codeDrafts].filter(([id]) => Object.hasOwn(model.diagrams, id));
  if (!dirty && !activeDrafts.length) {
    if (draftWritten) clearAutosave();
    return;
  }
  const draft = {
    filePath, model, diagramId, modelDirty: dirty, notation: model.diagrams[diagramId]?.notation, t: Date.now(),
    codeDrafts: activeDrafts.map(([id, { base, text }]) => [id, { base, text }]),
  };
  try {
    localStorage.setItem(AUTOSAVE_KEY, JSON.stringify(draft));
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

export function restoreAutosave(): boolean {
  try {
    const saved = localStorage.getItem(AUTOSAVE_KEY);
    if (!saved) return false;
    const draft = JSON.parse(saved);
    const model = parseModel(JSON.stringify(draft.model));
    const notation = NOTATION_LIST.find(value => value === draft.notation) ?? firstUsedNotation(model);
    const codeDrafts = restoreCodeDrafts(draft.codeDrafts, model);
    if (draft.modelDirty === false && !codeDrafts.size) return false;
    setCurrentFile(null);
    show(model, typeof draft.filePath === 'string' ? draft.filePath : null, notation);
    if (typeof draft.diagramId === 'string' && Object.hasOwn(model.diagrams, draft.diagramId)) openDiagram(draft.diagramId);
    if (draft.modelDirty !== false) markUnsaved();
    setState({ codeDrafts });
    if (codeDrafts.has(getState().diagramId)) setState({ explorerTab: 'code', explorerHidden: false });
    draftWritten = true;
    toast(codeDrafts.size ? 'Восстановлен черновик JSON во вкладке «Код».' : 'Восстановлен черновик. Чтобы записать его в файл, нажмите Ctrl+S.');
    return true;
  } catch {
    return false;
  }
}
