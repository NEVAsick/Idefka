import { useLayoutEffect, useRef, useState } from 'react';
import { EditorState, Transaction } from '@codemirror/state';
import { EditorView, highlightActiveLine, highlightActiveLineGutter, keymap, lineNumbers } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { bracketMatching, foldGutter, indentOnInput, indentUnit, syntaxHighlighting } from '@codemirror/language';
import { json } from '@codemirror/lang-json';
import { classHighlighter } from '@lezer/highlight';

interface Props {
  value: string;
  invalid: boolean;
  label: string;
  onChange: (value: string) => void;
}

export function JsonEditor({ value, invalid, label, onChange }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<EditorView | null>(null);
  const initialValue = useRef(value);
  const notify = useRef(onChange);
  const [position, setPosition] = useState({ line: 1, column: 1 });

  useLayoutEffect(() => { notify.current = onChange; }, [onChange]);
  useLayoutEffect(() => {
    const view = new EditorView({
      parent: host.current!,
      doc: initialValue.current,
      extensions: [
        json(), syntaxHighlighting(classHighlighter), lineNumbers(), highlightActiveLineGutter(),
        highlightActiveLine(), bracketMatching(), foldGutter(), indentOnInput(), indentUnit.of('  '),
        EditorState.tabSize.of(2), history(), keymap.of([indentWithTab, ...historyKeymap, ...defaultKeymap]),
        EditorView.contentAttributes.of({ 'aria-label': label, spellcheck: 'false' }),
        EditorView.updateListener.of(update => {
          if (update.docChanged && !update.transactions.some(t => t.annotation(Transaction.remote))) {
            notify.current(update.state.doc.toString());
          }
          if (update.selectionSet || update.docChanged) {
            const head = update.state.selection.main.head;
            const line = update.state.doc.lineAt(head);
            setPosition({ line: line.number, column: head - line.from + 1 });
          }
        }),
      ],
    });
    editor.current = view;
    return () => { view.destroy(); editor.current = null; };
  }, [label]);

  useLayoutEffect(() => {
    const view = editor.current!;
    if (value !== view.state.doc.toString()) {
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: value },
        annotations: [Transaction.remote.of(true), Transaction.addToHistory.of(false)],
      });
    }
    view.contentDOM.setAttribute('aria-invalid', String(invalid));
  }, [value, invalid, label]);

  return <>
    <div className="json-editor" ref={host} />
    <div className="code-position">Строка {position.line}, столбец {position.column}</div>
  </>;
}
