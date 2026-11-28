import { useImperativeHandle, useLayoutEffect, useRef, useState, type Ref } from 'react';
import { EditorState, Transaction } from '@codemirror/state';
import { EditorView, highlightActiveLine, highlightActiveLineGutter, keymap, lineNumbers } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, indentWithTab, isolateHistory } from '@codemirror/commands';
import { autocompletion, closeBrackets, closeBracketsKeymap, closeCompletion, completionKeymap } from '@codemirror/autocomplete';
import { bracketMatching, foldGutter, indentOnInput, indentUnit, syntaxHighlighting } from '@codemirror/language';
import { json } from '@codemirror/lang-json';
import { forEachDiagnostic, lintGutter, lintKeymap, linter, setDiagnostics } from '@codemirror/lint';
import { classHighlighter } from '@lezer/highlight';
import type { Model } from '../model/types';
import { diagramCodeCompletion, diagramCodeDiagnostics } from './diagramCodeLanguage';

export interface JsonEditorActions {
  format(): void;
  revealError(): void;
}

interface Props {
  value: string;
  invalid: boolean;
  label: string;
  model: Model;
  diagramId: string;
  onChange: (value: string) => void;
  ref: Ref<JsonEditorActions>;
}

export function JsonEditor({ value, invalid, label, model, diagramId, onChange, ref }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<EditorView | null>(null);
  const initialValue = useRef(value);
  const onDocumentChange = useRef(onChange);
  const currentModel = useRef(model);
  const notation = model.diagrams[diagramId].notation;
  const [position, setPosition] = useState({ line: 1, column: 1 });
  const [problem, setProblem] = useState<{ line: number; message: string } | null>(null);

  useLayoutEffect(() => {
    onDocumentChange.current = onChange;
    currentModel.current = model;
  }, [onChange, model]);

  function revealError() {
    const view = editor.current;
    if (!view) return;
    closeCompletion(view);
    const issues = diagramCodeDiagnostics(view, currentModel.current, diagramId);
    view.dispatch(setDiagnostics(view.state, issues));
    if (issues.length) {
      view.dispatch({ selection: { anchor: issues[0].from }, scrollIntoView: true });
    }
    view.focus();
  }

  useImperativeHandle(ref, () => ({
    revealError,
    format() {
      const view = editor.current;
      if (!view) return;
      const text = view.state.doc.toString();
      let formatted: string;
      try {
        formatted = JSON.stringify(JSON.parse(text), null, 2);
      } catch {
        revealError();
        return;
      }
      closeCompletion(view);
      if (text !== formatted) {
        view.dispatch({
          changes: { from: 0, to: view.state.doc.length, insert: formatted },
          selection: { anchor: Math.min(view.state.selection.main.head, formatted.length) },
          annotations: isolateHistory.of('full'),
        });
      }
      view.focus();
    },
  }));

  useLayoutEffect(() => {
    const view = new EditorView({
      parent: host.current!,
      doc: initialValue.current,
      extensions: [
        json(),
        syntaxHighlighting(classHighlighter),
        lineNumbers(),
        highlightActiveLineGutter(),
        highlightActiveLine(),
        bracketMatching(),
        foldGutter(),
        indentOnInput(),
        indentUnit.of('  '),
        EditorState.tabSize.of(2),
        history(),
        closeBrackets(),
        autocompletion({ override: [diagramCodeCompletion(notation)] }),
        lintGutter(),
        linter(view => diagramCodeDiagnostics(view, currentModel.current, diagramId), { delay: 400 }),
        keymap.of([...completionKeymap, ...closeBracketsKeymap, indentWithTab, ...lintKeymap, ...historyKeymap, ...defaultKeymap]),
        EditorView.contentAttributes.of({ 'aria-label': label, spellcheck: 'false' }),
        EditorView.updateListener.of(update => {
          if (update.docChanged && !update.transactions.some(t => t.annotation(Transaction.remote))) {
            onDocumentChange.current(update.state.doc.toString());
          }
          if (update.selectionSet || update.docChanged) {
            const head = update.state.selection.main.head;
            const line = update.state.doc.lineAt(head);
            setPosition({ line: line.number, column: head - line.from + 1 });
          }
          const problems: { line: number; message: string }[] = [];
          forEachDiagnostic(update.state, (diagnostic, from) => {
            problems.push({ line: update.state.doc.lineAt(from).number, message: diagnostic.message });
          });
          const first = problems[0] ?? null;
          setProblem(previous => previous?.message === first?.message && previous?.line === first?.line ? previous : first);
        }),
      ],
    });
    editor.current = view;
    return () => {
      view.destroy();
      editor.current = null;
    };
  }, [diagramId, label, notation]);

  useLayoutEffect(() => {
    const view = editor.current!;
    if (value !== view.state.doc.toString()) {
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: value },
        annotations: [Transaction.remote.of(true), Transaction.addToHistory.of(false)],
      });
    }
    view.contentDOM.setAttribute('aria-invalid', String(invalid || !!problem));
  }, [value, invalid, problem, label, diagramId, notation]);

  return <>
    <div className="json-editor" ref={host} />
    <div className="code-status">
      <span className="code-position">Строка {position.line}, столбец {position.column}</span>
      {problem && <button className="code-problem" title={problem.message} aria-label={'Перейти к ошибке. ' + problem.message} onClick={revealError}>Ошибка в строке {problem.line}</button>}
    </div>
  </>;
}
