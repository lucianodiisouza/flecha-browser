/** The list of models in the AI windows: Flecha's own choice among the local ones, each of them, then Claude or how to set it up. */
import { invoke } from './client';
import { CLAUDE_MODELS } from './lib/localAi';
import { chooseModel, chosenModel, type Models } from './models';

/** The last entry when there's no API key: it opens Settings instead of being a model. */
const SET_UP = 'set-up-claude';

const group = (label: string, options: HTMLOptionElement[]) => {
  const el = Object.assign(document.createElement('optgroup'), { label });
  el.append(...options);
  return el;
};

export function fillPicker(select: HTMLSelectElement, models: Models) {
  const groups = [group('Claude', models.claude ? CLAUDE_MODELS.map((m) => new Option(m.name, m.id)) : [new Option('Set up Claude…', SET_UP)])];
  if (models.local.length) groups.unshift(group('On this computer', [new Option('Automatic', ''), ...models.local.map((m) => new Option(`${m.name} · ${(m.size / 1e9).toFixed(1)} GB`, m.name))]));
  select.replaceChildren(...groups);
  const chosen = chosenModel() ?? '';
  if ([...select.options].some((o) => o.value === chosen)) select.value = chosen;
}

/** Keeps what's picked, for every AI feature. `changed` runs when it really is a model. */
export function onPick(select: HTMLSelectElement, changed: () => void) {
  select.addEventListener('change', () => {
    if (select.value === SET_UP) {
      select.value = chosenModel() ?? '';
      return void invoke('openSettings', 'ai');
    }
    chooseModel(select.value);
    changed();
  });
}
