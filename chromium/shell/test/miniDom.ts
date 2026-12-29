/**
 * Just enough of a page for tests to run DOM code on small HTML fixtures without a browser:
 * elements, attributes, text, declarative shadow roots, and the selectors lib/cookieBanner.ts
 * uses (tag, #id, .class, [attribute], descendant and child, lists).
 */
const VOID = new Set(['input', 'br', 'img', 'hr']);

interface Compound {
  child: boolean;
  tests: Array<(el: El) => boolean>;
}

function parseSelector(selector: string): Compound[][] {
  return selector.split(',').map((part) => {
    const compounds: Compound[] = [];
    let child = false;
    for (const token of part.trim().match(/(?:\[[^\]]*\]|[^\s>[])+|>/g) ?? []) {
      if (token === '>') {
        child = true;
        continue;
      }
      const tests: Compound['tests'] = [];
      for (const [, sign, name, attribute, operator, value, insensitive] of token.matchAll(/([#.]?)([\w-]+|\*)(?![^[]*\])|\[([\w-]+)(?:([*^]?=)"([^"]*)"( i)?)?\]/g)) {
        if (attribute) {
          tests.push((el) => {
            let actual = el.getAttribute(attribute);
            if (actual === null || !operator) return actual !== null;
            if (insensitive) actual = actual.toLowerCase();
            return operator === '=' ? actual === value : operator === '^=' ? actual.startsWith(value) : actual.includes(value);
          });
        } else if (sign === '#') tests.push((el) => el.id === name);
        else if (sign === '.') tests.push((el) => (el.getAttribute('class') ?? '').split(/\s+/).includes(name));
        else if (name !== '*') tests.push((el) => el.tagName === name.toUpperCase());
      }
      compounds.push({ child, tests });
      child = false;
    }
    return compounds;
  });
}

function matches(el: El, compounds: Compound[]): boolean {
  const last = compounds.at(-1)!;
  if (!last.tests.every((test) => test(el))) return false;
  const rest = compounds.slice(0, -1);
  if (!rest.length) return true;
  for (let up = el.parentElement; up; up = up.parentElement) {
    if (matches(up, rest)) return true;
    if (last.child) return false;
  }
  return false;
}

class Parent {
  children: Array<El | string> = [];

  get textContent(): string {
    return this.children.map((child) => (typeof child === 'string' ? child : child.textContent)).join('');
  }

  querySelectorAll(selector: string): El[] {
    const lists = parseSelector(selector);
    const found: El[] = [];
    const walk = (parent: Parent) => {
      for (const child of parent.children) {
        if (typeof child === 'string') continue;
        if (lists.some((compounds) => matches(child, compounds))) found.push(child);
        walk(child);
      }
    };
    walk(this);
    return found;
  }

  querySelector(selector: string): El | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}

export class Root extends Parent {
  host?: El;
}

export class El extends Parent {
  shadow: Root | null = null;
  checked: boolean;
  disabled: boolean;
  readonly tagName: string;
  readonly attributes: Record<string, string>;
  readonly parent: Parent;
  constructor(tagName: string, attributes: Record<string, string>, parent: Parent) {
    super();
    this.tagName = tagName;
    this.attributes = attributes;
    this.parent = parent;
    this.checked = 'checked' in attributes;
    this.disabled = 'disabled' in attributes;
  }

  get id() {
    return this.attributes.id ?? '';
  }
  get value() {
    return this.attributes.value ?? '';
  }
  get parentElement(): El | null {
    return this.parent instanceof El ? this.parent : null;
  }
  getAttribute(name: string): string | null {
    return this.attributes[name] ?? null;
  }
  getRootNode(): Root {
    return this.parent instanceof El ? this.parent.getRootNode() : (this.parent as Root);
  }
  /** Hidden by its own or an ancestor's `hidden`. */
  get shown(): boolean {
    if ('hidden' in this.attributes) return false;
    return (this.parentElement ?? this.getRootNode().host)?.shown ?? true;
  }
}

/** The page `html` describes, inside html and body. `<template shadowrootmode>` gives its parent a shadow root. */
export function parsePage(html: string): Root {
  const document = new Root();
  let at: Parent = document;
  for (const [, comment, close, open, attributes, text] of `<html><body>${html}</body></html>`.matchAll(/(<!--[\s\S]*?-->)|<\/([\w-]+)>|<([\w-]+)((?:\s+[\w-]+(?:="[^"]*")?)*)\s*\/?>|([^<]+)/g)) {
    if (comment) continue;
    if (text) at.children.push(text.replace(/&nbsp;/g, '\u00a0').replace(/&amp;/g, '&'));
    else if (close) at = at instanceof El ? at.parent : (at as Root).host!;
    else {
      const attrs = Object.fromEntries([...attributes.matchAll(/([\w-]+)(?:="([^"]*)")?/g)].map(([, name, value]) => [name, value ?? '']));
      if (open === 'template' && 'shadowrootmode' in attrs && at instanceof El) {
        at.shadow = new Root();
        at.shadow.host = at;
        at = at.shadow;
        continue;
      }
      const el: El = new El(open.toUpperCase(), attrs, at);
      at.children.push(el);
      if (!VOID.has(open)) at = el;
    }
  }
  return document;
}
