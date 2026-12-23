/**
 * Content script in the isolated world, in every frame: remembers the fields you typed in, for
 * the background to ask about before it puts the tab to sleep (tabSleep.ts). Once sent, a
 * field is empty or gone, so what is left is text still waiting. A field's default value
 * can't tell: React changes it along with what you type.
 */
const fields = new Set<Element>();
(globalThis as { flechaTyped?: Set<Element> }).flechaTyped = fields;

addEventListener(
  'input',
  (e) => {
    // Typed or pasted; a page or a password filled in by itself has no inputType.
    if (!e.isTrusted || !(e as InputEvent).inputType) return;
    const field = e.composedPath()[0];
    for (const old of fields) if (!old.isConnected) fields.delete(old);
    if (field instanceof Element) fields.add(field);
  },
  true,
);
