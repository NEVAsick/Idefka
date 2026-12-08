import { useEffect } from 'react';
import { getDocuments, getState, hasUnsavedChanges, subscribe, toast, useStore } from './store';
import { autosave, openLaunchedFile, restoreAutosave } from './actions';
import { onLaunchFile } from './platform';
import { handleKeyDown } from './shortcuts';
import { Canvas } from './components/canvas/Canvas';
import { TopBar, fileName } from './components/TopBar';
import { Explorer } from './components/Explorer';
import { Inspector } from './components/inspector/Inspector';
import { StatusBar } from './components/StatusBar';
import { Dialogs, Toast } from './components/dialogs/Dialogs';

const AUTOSAVE_DELAY_MS = 1200;
const ORDER_EXAMPLE_NAME = 'obrabotka-zakaza.idef';
const darkScheme = () => window.matchMedia('(prefers-color-scheme: dark)');

function applyTheme() {
  const pref = getState().theme;
  const dark = pref === 'dark' || (pref === 'system' && darkScheme().matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  const topbarColor = getComputedStyle(document.documentElement).getPropertyValue('--topbar').trim();
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', topbarColor || (dark ? '#191d23' : '#f6f7f9'));
}

async function openRequestedExample(signal: AbortSignal) {
  const url = new URL(location.href);
  if (signal.aborted || url.searchParams.get('example') !== 'idef0-order') return;

  const { documentId } = getState();
  try {
    url.searchParams.delete('example');
    history.replaceState(history.state, '', url);
    const response = await fetch('./idef0/' + ORDER_EXAMPLE_NAME, { signal });
    if (!response.ok) throw new Error(String(response.status));
    const content = await response.text();
    const current = getState();
    if (signal.aborted || current.documentId !== documentId || current.dialog) return;
    await openLaunchedFile({ name: ORDER_EXAMPLE_NAME, content, handle: null });
  } catch {
    if (!signal.aborted) toast('Не удалось загрузить пример «Обработка заказа».');
  }
}

function openInitialDocument() {
  const example = new AbortController();
  const timer = setTimeout(() => {
    restoreAutosave();
    onLaunchFile(file => {
      example.abort();
      return openLaunchedFile(file);
    }, error => toast('Не удалось прочитать файл: ' + String(error)));
    void openRequestedExample(example.signal);
  }, 0);
  return () => {
    clearTimeout(timer);
    example.abort();
  };
}

function autosaveOnChanges() {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let previous = getState();
  const unsubscribe = subscribe(() => {
    const current = getState();
    if (current.model === previous.model && current.codeDrafts === previous.codeDrafts && current.openDiagrams === previous.openDiagrams &&
      current.inactiveDocuments === previous.inactiveDocuments && current.diagramId === previous.diagramId) return;
    previous = current;
    clearTimeout(timer);
    timer = setTimeout(autosave, AUTOSAVE_DELAY_MS);
  });
  return () => {
    clearTimeout(timer);
    unsubscribe();
  };
}

function warnBeforeLeaving(event: BeforeUnloadEvent) {
  autosave();
  if (getDocuments().some(hasUnsavedChanges)) {
    event.preventDefault();
    event.returnValue = '';
  }
}

function saveWhenHidden() {
  if (document.hidden) autosave();
}

export function App() {
  const state = useStore();

  useEffect(() => {
    const scheme = darkScheme();
    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('beforeunload', warnBeforeLeaving);
    document.addEventListener('visibilitychange', saveWhenHidden);
    scheme.addEventListener('change', applyTheme);
    const cancelInitialDocument = openInitialDocument();
    const stopAutosave = autosaveOnChanges();
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('beforeunload', warnBeforeLeaving);
      document.removeEventListener('visibilitychange', saveWhenHidden);
      scheme.removeEventListener('change', applyTheme);
      cancelInitialDocument();
      stopAutosave();
    };
  }, []);

  useEffect(applyTheme, [state.theme]);

  const unsaved = hasUnsavedChanges(state);
  const title = `${fileName(state.filePath) ?? state.model.meta.name}${unsaved ? ' •' : ''} — Idefka`;
  useEffect(() => {
    document.title = title;
  }, [title]);

  return (
    <>
      <div className="app" inert={!!state.dialog}>
        <TopBar />
        <div className={state.inspectorHidden ? 'workspace inspector-hidden' : 'workspace'}>
          <Explorer />
          <Canvas key={`canvas-${state.documentId}`} />
          <Inspector key={`inspector-${state.documentId}`} hidden={state.inspectorHidden} />
        </div>
        <StatusBar />
      </div>
      <Dialogs />
      <Toast />
    </>
  );
}
