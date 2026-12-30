/**
 * An address in a field, in the letters people read. The page's own address is kept beside it:
 * left as it is, the field opens and copies that one, which any app takes.
 */
import { readableUrl } from '../../shared/unicode.ts';

export function addressField(input: HTMLInputElement) {
  let own = '';
  let shown = '';
  const untouched = () => input.value === shown;
  const copy = (e: ClipboardEvent) => {
    if (!untouched() || own === shown || input.selectionStart !== 0 || input.selectionEnd !== shown.length) return;
    e.preventDefault();
    e.clipboardData?.setData('text/plain', own);
    if (e.type === 'cut') input.setRangeText('');
  };
  input.addEventListener('copy', copy);
  input.addEventListener('cut', copy);
  return {
    show(url: string) {
      own = url;
      input.value = shown = readableUrl(url);
    },
    untouched,
    /** What was typed, or the page's own address when nothing was. */
    value: () => (untouched() ? own : input.value.trim()),
  };
}
