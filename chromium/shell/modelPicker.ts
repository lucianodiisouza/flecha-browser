/** The list of models in the AI windows: Flecha's own choice, then each of them. */
import { chooseModel, chosenModel, type Models } from './models';

const group = (label: string, options: HTMLOptionElement[]) => {
  const el = Object.assign(document.createElement('optgroup'), { label });
  el.append(...options);
  return el;
};

export function fillPicker(select: HTMLSelectElement, models: Models) {
  select.replaceChildren(group('On this computer', [new Option('Automatic', ''), ...models.local.map((m) => new Option(`${m.name} · ${(m.size / 1e9).toFixed(1)} GB`, m.name))]));
  const chosen = chosenModel() ?? '';
  if ([...select.options].some((o) => o.value === chosen)) select.value = chosen;
}

/** Keeps what's picked, for every AI feature. */
export function onPick(select: HTMLSelectElement, changed: () => void) {
  select.addEventListener('change', () => {
    chooseModel(select.value);
    changed();
  });
}
