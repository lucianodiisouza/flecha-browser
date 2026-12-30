/**
 * Content script in the isolated world, in every frame: remembers the fields you typed in, for
 * the background to ask about before it puts the tab to sleep (tabSleep.ts). Once sent, a
 * field is empty or gone, so what is left is text still waiting. A field's default value
 * can't tell: React changes it along with what you type.
 *
 * What you choose (a list, a box, a file) or finish typing has no such sign, and the steps of a
 * form can leave the page before it is sent: once anything has changed, the page is kept as it is.
 */
const page = globalThis as { flechaTyped?: Set<Element>; flechaChanged?: boolean };
const fields = (page.flechaTyped = new Set<Element>());

/** What you searched for isn't waiting to be sent. */
const isSearch = (el: Element) =>
  (el as HTMLInputElement).type === 'search' || !!el.closest('search, [role=search], [role=searchbox]') || /^(q|query|search(_?query)?)$/i.test(el.getAttribute('name') ?? '');
/** Controls you pick from. Their `change` doesn't leave a web component; their `input` does. */
const isChoice = (el: Element) => el.localName === 'select' || (el.localName === 'input' && /^(checkbox|radio|file|range|color|date|datetime-local|month|week|time)$/.test((el as HTMLInputElement).type));

addEventListener(
  'input',
  (e) => {
    const field = e.composedPath()[0];
    if (!e.isTrusted || !(field instanceof Element) || isSearch(field)) return;
    if (isChoice(field)) page.flechaChanged = true;
    // Typed or pasted; a page or a password filled in by itself has no inputType.
    if (!(e as InputEvent).inputType) return;
    for (const old of fields) if (!old.isConnected) fields.delete(old);
    fields.add(field);
  },
  true,
);
addEventListener(
  'change',
  (e) => {
    const field = e.composedPath()[0];
    if (e.isTrusted && field instanceof Element && !isSearch(field)) page.flechaChanged = true;
  },
  true,
);
