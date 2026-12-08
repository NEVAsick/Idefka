import { useEffect, useRef } from 'react';
import { closeOpenDiagram, newFile } from '../actions';
import { NOTATIONS } from '../model/notation';
import type { Notation } from '../model/types';
import { activateDocument, activeNotation, getDocuments, hasUnsavedChanges, useStore } from '../store';
import { Icon } from './icons';
import { fileName } from './TopBar';

export function OpenDiagrams() {
  const state = useStore();
  const notation = activeNotation(state);
  const activeDiagram = state.openDiagrams[notation];
  const activeRow = useRef<HTMLDivElement>(null);

  useEffect(() => {
    activeRow.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [state.documentId, notation, activeDiagram, state.explorerHidden]);

  return (
    <nav className="open-diagrams" aria-label="Открытые диаграммы">
      <div className="open-diagrams-head">
        <span>Открытые диаграммы</span>
        <button className="open-diagram-action" aria-label="Новая модель" title="Новая модель" onClick={newFile}>
          <Icon.plus />
        </button>
      </div>
      <div className="open-diagrams-list">
        {getDocuments(state).flatMap(document => {
          const { documentId, filePath, model, openDiagrams } = document;
          const name = (fileName(filePath) ?? model.meta.name) || 'Без имени';
          const unsaved = hasUnsavedChanges(document);
          return (Object.keys(openDiagrams) as Notation[]).map(type => {
            const short = NOTATIONS[type].short;
            const active = documentId === state.documentId && type === notation;
            const label = `${short} · ${name}`;
            return (
              <div key={`${documentId}-${type}`} ref={active ? activeRow : undefined} className={'open-diagram' + (active ? ' on' : '')}>
                <button
                  className="open-diagram-select"
                  aria-pressed={active}
                  aria-label={unsaved ? `${label}, изменено` : label}
                  title={`${short} · ${filePath ?? name}`}
                  onClick={() => activateDocument(documentId, type)}
                >
                  <span className="open-diagram-notation">{short}</span>
                  <span className="open-diagram-name">{name}</span>
                  {unsaved && <span className="dirty-dot" aria-hidden />}
                </button>
                <button className="open-diagram-action" aria-label={`Закрыть ${label}`} title="Закрыть диаграмму"
                  onClick={() => void closeOpenDiagram(documentId, type)}>
                  <Icon.close />
                </button>
              </div>
            );
          });
        })}
      </div>
    </nav>
  );
}
