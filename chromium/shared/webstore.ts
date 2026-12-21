/** The Chrome Web Store, for the agent's install_extension tool. Plain code, no dependencies, so the shell can use it. */

/** The 32-letter id in a Web Store URL, or the id itself; undefined when there is none. */
export function extensionId(value: string): string | undefined {
  const match = /(?:^|\/)([a-p]{32})(?:$|[/?#])/.exec(value.trim());
  return match?.[1];
}

/**
 * Finds the Web Store's Add button and marks it with `data-flecha-install`, in the page.
 * Returns the button's text, "installed" when the page offers Remove instead, "pending" when the
 * Add button is greyed out, because an install is already waiting to be confirmed or because the
 * store is still loading, or "" when there is no button.
 * The Web Store follows the browser's language, so the button's text is matched in the
 * languages Flecha's users are likeliest to have.
 */
export const FIND_WEBSTORE_BUTTON = `(() => {
  // textContent, not innerText: a page in a background tab may not be laid out yet.
  const buttons = [...document.querySelectorAll('button')];
  const label = (b) => (b.textContent || '').trim();
  const remove = /^(Remove from|Supprimer de|Aus .* entfernen|Quitar de|Rimuovi da|Remover do)/i;
  const add = /^(Add to|Ajouter à|Zu .* hinzufügen|Añadir a|Agregar a|Aggiungi a|Usar no|Adicionar ao)/i;
  if (buttons.some((b) => remove.test(label(b)))) return 'installed';
  const button = buttons.find((b) => add.test(label(b)));
  if (!button) return '';
  if (button.disabled) return 'pending';
  button.setAttribute('data-flecha-install', '');
  return label(button);
})()`;
