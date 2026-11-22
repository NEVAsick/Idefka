import { useMemo, useState } from 'react';
import { applyDiagramCode, diagramCode } from '../model/diagramCode';
import { NOTATIONS } from '../model/notation';
import { commit, useStore } from '../store';
import { JsonEditor } from './JsonEditor';

const EXAMPLES = {
  idef0: `{
  "boxes": [
    {"id": "work", "kind": "activity", "name": "Обработать заказ", "x": 440, "y": 300}
  ],
  "arrows": [
    {"id": "input", "label": "Заказ",
     "from": {"t": "border", "side": "left", "at": 344},
     "to": {"t": "box", "box": "work", "side": "left"}}
  ]
}`,
  dfd: `{
  "boxes": [
    {"id": "client", "kind": "external", "name": "Клиент"},
    {"id": "orders", "kind": "process", "name": "Принять заказ"}
  ],
  "arrows": [
    {"id": "order", "label": "Заказ",
     "from": {"t": "box", "box": "client", "side": "right"},
     "to": {"t": "box", "box": "orders", "side": "left"}}
  ]
}`,
};

interface Draft {
  base: string;
  text: string;
  error?: string;
}

export function DiagramCodePanel({ visible }: { visible: boolean }) {
  const { model, diagramId } = useStore();
  const diagram = model.diagrams[diagramId];
  const current = useMemo(() => visible ? diagramCode(model, diagram) : '', [visible, model, diagram]);
  const [drafts, setDrafts] = useState(() => new Map<string, Draft>());
  const draft = drafts.get(diagramId);
  const notation = diagram.notation;
  if (!visible || (notation !== 'idef0' && notation !== 'dfd')) return null;

  const conflict = !!draft && draft.base !== current;
  const error = conflict ? 'Лист изменился на холсте. Скопируйте нужные правки и нажмите «Сбросить», чтобы загрузить текущий код.' : draft?.error;

  function updateDraft(next?: Draft) {
    setDrafts(previous => {
      const updated = new Map(previous);
      if (next) updated.set(diagramId, next);
      else updated.delete(diagramId);
      return updated;
    });
  }

  function apply() {
    if (!draft) return true;
    if (conflict) return false;
    try {
      commit(model => applyDiagramCode(model, diagramId, draft.text));
      updateDraft();
      return true;
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      updateDraft({ ...draft, error: e instanceof SyntaxError ? 'Ошибка синтаксиса JSON. ' + message : message });
      return false;
    }
  }

  return (
    <div className="diagram-code" onKeyDownCapture={e => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        apply();
      } else if ((e.ctrlKey || e.metaKey) && e.code === 'KeyS') {
        if (!apply()) {
          e.preventDefault();
          e.stopPropagation();
        }
      }
    }} onKeyDown={e => {
      if (!(e.ctrlKey || e.metaKey || e.altKey)) e.stopPropagation();
    }}>
      <details>
        <summary>Формат JSON и пример</summary>
        <p><code>boxes</code> — блоки ({NOTATIONS[notation].kinds.join(', ')}), <code>arrows</code> — стрелки. Дайте каждому элементу уникальный <code>id</code>. По нему стрелки находят блоки, а редактор сохраняет оформление и декомпозицию при правке.</p>
        <p>Координаты <code>x</code>, <code>y</code> и размеры <code>w</code>, <code>h</code> можно опустить. Конец стрелки может указывать на блок (box), рамку (border), другую стрелку (tap) или точку листа (free).
          {notation === 'dfd' && <> Для двунаправленного потока добавьте <code>"bidir": true</code>.</>}</p>
        <pre>{EXAMPLES[notation]}</pre>
      </details>
      <JsonEditor key={diagramId} label={'Код диаграммы ' + NOTATIONS[notation].short} invalid={!!error}
        value={draft?.text ?? current} onChange={text => updateDraft(text === current ? undefined : { base: draft?.base ?? current, text })} />
      {error && <p className="diagram-code-error" role="alert">{error}</p>}
      <div className="code-actions">
        <button className="btn" disabled={!draft} onClick={() => updateDraft()}>Сбросить</button>
        <button className="btn primary" disabled={!draft || conflict} onClick={apply} title="Ctrl+Enter">Применить</button>
      </div>
    </div>
  );
}
