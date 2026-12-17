/** The keys the agent's press_key knows by name: their code, Windows key code and the text they type. */
const NAMED: Record<string, [code: string, keyCode: number, text?: string]> = {
  Enter: ['Enter', 13, '\r'],
  Tab: ['Tab', 9],
  Escape: ['Escape', 27],
  Backspace: ['Backspace', 8],
  Delete: ['Delete', 46],
  ArrowLeft: ['ArrowLeft', 37],
  ArrowUp: ['ArrowUp', 38],
  ArrowRight: ['ArrowRight', 39],
  ArrowDown: ['ArrowDown', 40],
  Home: ['Home', 36],
  End: ['End', 35],
  PageUp: ['PageUp', 33],
  PageDown: ['PageDown', 34],
  ' ': ['Space', 32, ' '],
};

/** What chrome.debugger needs to press `key`; throws for one it can't press, rather than doing nothing. */
export function agentKey(key: string): { code: string; keyCode: number; text?: string } {
  if (Object.hasOwn(NAMED, key)) {
    const [code, keyCode, text] = NAMED[key];
    return { code, keyCode, text };
  }
  const f = /^F([1-9]|1[0-2])$/.exec(key);
  if (f) return { code: key, keyCode: 111 + Number(f[1]) };
  if (/^[a-z]$/i.test(key)) return { code: `Key${key.toUpperCase()}`, keyCode: key.toUpperCase().charCodeAt(0), text: key };
  if (/^\d$/.test(key)) return { code: `Digit${key}`, keyCode: key.charCodeAt(0), text: key };
  // Where the rest sit depends on the keyboard. Their character codes aren't key codes: "." is 46, which is Delete.
  if ([...key].length === 1) return { code: '', keyCode: 0, text: key };
  throw new Error(`Can’t press ${key}: use one character, F1 to F12, or ${Object.keys(NAMED).filter((k) => k !== ' ').join(', ')}`);
}
