import { useMemo, useRef } from 'react';
import { applyDiagramCode, diagramCode } from '../model/diagramCode';
import { linkKinds } from '../model/links';
import { NOTATIONS } from '../model/notation';
import type { Notation } from '../model/types';
import { commit, setCodeDraft, toast, useStore, type CodeDraft } from '../store';
import { JsonEditor, type JsonEditorActions } from './JsonEditor';

const EXAMPLES: Record<Notation, string> = {
  idef0: `{
  "boxes": [
    {"id": "work", "kind": "activity", "name": "Обработать заказ", "x": 440, "y": 300}
  ],
  "arrows": [
    {"id": "input", "label": "Заказ",
     "from": {"t": "border", "side": "left", "at": 344},
     "to": {"t": "box", "box": "work", "side": "left"}},
    {"id": "rules", "label": "Правила обработки",
     "from": {"t": "border", "side": "top", "at": 524},
     "to": {"t": "box", "box": "work", "side": "top"}},
    {"id": "result", "label": "Обработанный заказ",
     "from": {"t": "box", "box": "work", "side": "right"},
     "to": {"t": "border", "side": "right", "at": 344}}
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
     "to": {"t": "box", "box": "orders", "side": "left"}, "bidir": true}
  ]
}`,
  idef3: `{
  "boxes": [
    {"id": "receive", "kind": "uow", "name": "Принять заказ", "x": 120, "y": 300},
    {"id": "split", "kind": "junction", "junction": "and", "sync": true, "x": 410, "y": 308},
    {"id": "check", "kind": "uow", "name": "Проверить оплату", "x": 650, "y": 190},
    {"id": "pack", "kind": "uow", "name": "Собрать заказ", "x": 650, "y": 410}
  ],
  "arrows": [
    {"id": "a1", "link": "precedence",
     "from": {"t": "box", "box": "receive", "side": "right"},
     "to": {"t": "box", "box": "split", "side": "left"}},
    {"id": "a2", "link": "precedence",
     "from": {"t": "box", "box": "split", "side": "right"},
     "to": {"t": "box", "box": "check", "side": "left"}},
    {"id": "a3", "link": "precedence",
     "from": {"t": "box", "box": "split", "side": "right"},
     "to": {"t": "box", "box": "pack", "side": "left"}}
  ]
}`,
  bpmn: `{
  "boxes": [
    {"id": "start", "kind": "startEvent", "name": "Заказ получен", "trigger": "message", "x": 160, "y": 326},
    {"id": "review", "kind": "task", "name": "Проверить заказ", "x": 390, "y": 304},
    {"id": "end", "kind": "endEvent", "name": "Заказ проверен", "x": 700, "y": 326}
  ],
  "arrows": [
    {"id": "a1", "link": "sequence",
     "from": {"t": "box", "box": "start", "side": "right"},
     "to": {"t": "box", "box": "review", "side": "left"}},
    {"id": "a2", "link": "sequence",
     "from": {"t": "box", "box": "review", "side": "right"},
     "to": {"t": "box", "box": "end", "side": "left"}}
  ]
}`,
  epc: `{
  "boxes": [
    {"id": "received", "kind": "epcEvent", "name": "Заказ получен", "x": 150, "y": 300},
    {"id": "review", "kind": "epcFunction", "name": "Проверить заказ", "x": 440, "y": 300},
    {"id": "checked", "kind": "epcEvent", "name": "Заказ проверен", "x": 730, "y": 300}
  ],
  "arrows": [
    {"id": "a1", "link": "control",
     "from": {"t": "box", "box": "received", "side": "right"},
     "to": {"t": "box", "box": "review", "side": "left"}},
    {"id": "a2", "link": "control",
     "from": {"t": "box", "box": "review", "side": "right"},
     "to": {"t": "box", "box": "checked", "side": "left"}}
  ]
}`,
  usecase: `{
  "boxes": [
    {"id": "system", "kind": "systemBoundary", "name": "Магазин", "x": 350, "y": 180, "w": 450, "h": 340},
    {"id": "customer", "kind": "actor", "name": "Покупатель", "x": 160, "y": 306},
    {"id": "order", "kind": "useCase", "name": "Оформить заказ", "x": 500, "y": 310}
  ],
  "arrows": [
    {"id": "a1", "link": "assoc",
     "from": {"t": "box", "box": "customer", "side": "right"},
     "to": {"t": "box", "box": "order", "side": "left"}}
  ]
}`,
  class: String.raw`{
  "boxes": [
    {"id": "customer", "kind": "class", "name": "Покупатель", "attrs": "- id: int\n- name: string", "x": 180, "y": 270},
    {"id": "order", "kind": "class", "name": "Заказ", "attrs": "- total: decimal", "ops": "+ pay(): void", "x": 620, "y": 270}
  ],
  "arrows": [
    {"id": "a1", "link": "assoc", "mult0": "1", "mult1": "0..*",
     "from": {"t": "box", "box": "customer", "side": "right"},
     "to": {"t": "box", "box": "order", "side": "left"}}
  ]
}`,
  sequence: `{
  "boxes": [
    {"id": "customer", "kind": "actorLine", "name": "Покупатель", "x": 180, "y": 140},
    {"id": "shop", "kind": "lifeline", "name": "Магазин", "x": 620, "y": 140}
  ],
  "arrows": [
    {"id": "request", "link": "sync", "label": "Оформить заказ", "seqY": 270,
     "from": {"t": "box", "box": "customer", "side": "right"},
     "to": {"t": "box", "box": "shop", "side": "left"}},
    {"id": "reply", "link": "reply", "label": "Номер заказа", "seqY": 360,
     "from": {"t": "box", "box": "shop", "side": "left"},
     "to": {"t": "box", "box": "customer", "side": "right"}}
  ]
}`,
  activity: `{
  "boxes": [
    {"id": "start", "kind": "initialNode", "x": 160, "y": 306},
    {"id": "review", "kind": "action", "name": "Проверить заказ", "x": 440, "y": 292},
    {"id": "end", "kind": "finalNode", "x": 770, "y": 304}
  ],
  "arrows": [
    {"id": "a1", "link": "flow",
     "from": {"t": "box", "box": "start", "side": "right"},
     "to": {"t": "box", "box": "review", "side": "left"}},
    {"id": "a2", "link": "flow",
     "from": {"t": "box", "box": "review", "side": "right"},
     "to": {"t": "box", "box": "end", "side": "left"}}
  ]
}`,
  deployment: `{
  "boxes": [
    {"id": "web", "kind": "deployNode", "name": "Веб-сервер", "x": 150, "y": 230},
    {"id": "db", "kind": "device", "name": "Сервер БД", "x": 650, "y": 238},
    {"id": "app", "kind": "artifact", "name": "store.jar", "x": 188, "y": 300}
  ],
  "arrows": [
    {"id": "network", "link": "assoc", "label": "TCP",
     "from": {"t": "box", "box": "web", "side": "right"},
     "to": {"t": "box", "box": "db", "side": "left"}}
  ]
}`,
  erd: String.raw`{
  "boxes": [
    {"id": "customers", "kind": "entity", "name": "Покупатели", "keys": "id", "attrs": "name\nemail", "x": 180, "y": 270},
    {"id": "orders", "kind": "entity", "name": "Заказы", "keys": "id", "attrs": "customer_id (FK)\ntotal", "x": 620, "y": 270}
  ],
  "arrows": [
    {"id": "a1", "link": "nonIdentifying", "card0": "1", "card1": "0n",
     "from": {"t": "box", "box": "customers", "side": "right"},
     "to": {"t": "box", "box": "orders", "side": "left"}}
  ]
}`,
};

export function DiagramCodePanel({ visible }: { visible: boolean }) {
  const { model, diagramId, codeDrafts } = useStore();
  const diagram = model.diagrams[diagramId];
  const current = useMemo(() => visible ? diagramCode(model, diagram) : '', [visible, model, diagram]);
  const draft = codeDrafts.get(diagramId);
  const notation = diagram.notation;
  const editor = useRef<JsonEditorActions>(null);
  const exampleText = useRef<HTMLPreElement>(null);
  if (!visible) return null;

  const links = linkKinds(notation);
  const conflict = !!draft && draft.base !== current;
  const error = conflict ? 'Лист изменился на холсте. Скопируйте нужные правки и нажмите «Сбросить», чтобы загрузить текущий код.' : draft?.error;

  const updateDraft = (next?: CodeDraft) => setCodeDraft(diagramId, next);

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
      editor.current?.revealError();
      return false;
    }
  }

  async function copyExample() {
    try {
      await navigator.clipboard.writeText(EXAMPLES[notation]);
      toast('Пример скопирован.');
    } catch {
      const selection = document.getSelection();
      if (!selection || !exampleText.current) return;
      const range = document.createRange();
      range.selectNodeContents(exampleText.current);
      selection.removeAllRanges();
      selection.addRange(range);
      exampleText.current.scrollIntoView({ block: 'nearest' });
      toast('Пример выделен. Нажмите Ctrl+C.');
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
        <button className="btn" onClick={copyExample}>Скопировать пример</button>
        <p><code>boxes</code> — блоки ({NOTATIONS[notation].kinds.join(', ')}), <code>arrows</code> — стрелки. Дайте каждому элементу уникальный <code>id</code>. По нему стрелки находят блоки, а редактор сохраняет оформление и декомпозицию при правке.</p>
        <p>Координаты <code>x</code>, <code>y</code> и размеры <code>w</code>, <code>h</code> можно опустить. Конец стрелки может указывать на блок (box), рамку (border), другую стрелку (tap) или точку листа (free).
          {notation === 'dfd' && <> Для двунаправленного потока добавьте <code>"bidir": true</code>.</>}</p>
        {notation === 'idef3' && <p>Для перекрёстка укажите <code>junction</code> (<code>and</code>, <code>or</code>, <code>xor</code>) и <code>sync</code> (<code>true</code> для синхронного).</p>}
        {notation === 'bpmn' && <p>У событий есть <code>trigger</code> (<code>none</code>, <code>message</code>, <code>timer</code>, <code>error</code>, <code>signal</code>, <code>terminate</code>), у шлюзов — <code>gateway</code> (<code>xor</code>, <code>and</code>, <code>or</code>, <code>event</code>).</p>}
        {notation === 'epc' && <p>Для оператора <code>epcConnector</code> задайте <code>junction</code> со значением <code>and</code>, <code>or</code> или <code>xor</code>.</p>}
        {notation === 'class' && <p>Поля <code>attrs</code> и <code>ops</code> задают атрибуты и операции. Разделяйте строки через <code>{'\\n'}</code>. Поля <code>mult0</code> и <code>mult1</code> задают кратность в начале и конце связи.</p>}
        {notation === 'sequence' && <p><code>seqY</code> задаёт вертикальную координату сообщения. Если её опустить, новые сообщения между линиями жизни располагаются сверху вниз. Для фрагмента <code>stereotype</code> задаёт оператор, например <code>alt</code> или <code>loop</code>.</p>}
        {notation === 'erd' && <p><code>keys</code> и <code>attrs</code> задают ключи и атрибуты через <code>{'\\n'}</code>. Для <code>card0</code> и <code>card1</code> допустимы <code>1</code>, <code>01</code>, <code>1n</code> и <code>0n</code>.</p>}
        {links.length > 0 && <p>Поле <code>link</code> задаёт тип связи ({links.join(', ')}).</p>}
        <pre ref={exampleText}>{EXAMPLES[notation]}</pre>
      </details>
      <JsonEditor key={diagramId} ref={editor} model={model} diagramId={diagramId} label={'Код диаграммы ' + NOTATIONS[notation].short} invalid={!!error}
        value={draft?.text ?? current} onChange={text => updateDraft(text === current ? undefined : { base: draft?.base ?? current, text })} />
      {error && <p className="diagram-code-error" role="alert">{error}</p>}
      <div className="code-actions">
        <button className="btn" onClick={() => editor.current?.format()}>Форматировать</button>
        <button className="btn" disabled={!draft} onClick={() => updateDraft()}>Сбросить</button>
        <button className="btn primary" disabled={!draft || conflict} onClick={apply} title="Ctrl+Enter">Применить</button>
      </div>
    </div>
  );
}
