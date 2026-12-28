import { z } from 'zod';

/**
 * The agent bridge's tools: names, descriptions and inputs, as the Electron version had
 * them: the native host serves them and the shell extension runs them. Needs no Node.
 */

export interface AgentTab {
  id: string;
  title: string;
  url: string;
  space: string;
  zone: 'favorites' | 'pinned' | 'today';
  active: boolean;
}

/** Who asked for a tool (native-host/agentPeer.ts): a session of a program. */
export interface AgentPeer {
  /** The same for as long as the session lasts. */
  id: string;
  /** What blocking it goes by, so that merely starting again doesn't get it back in. */
  lock: string;
  /** "Claude Code", "Cursor"… */
  app: string;
  /** `app` is what the program calls itself, which any program can. */
  said?: boolean;
  /** Its executable, as the system tells it. */
  program?: string;
  /** The app it runs in, when that is another one: "Terminal". */
  inside?: string;
  /** The session's name, when its app gives it one. */
  name?: string;
  /** The folder it works in. */
  folder?: string;
  /** The other computer it comes from, by its address; undefined on this one. */
  device?: string;
  /** What carries it from there: "sshd". */
  tunnel?: string;
  /** The system couldn't say which program it is: only the name it gives itself is known. */
  unseen?: boolean;
  /** It could have, but didn't this time: whether you blocked it can't be known. */
  unsure?: boolean;
}

export type AgentResult = {
  content: Array<{ type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string }>;
  isError?: boolean;
};

export { fail, text } from './agentResult';

const tabId = z.string().optional().describe('Flecha tab id from list_tabs; defaults to the active tab');

/** Every tool a coding agent gets, by name. */
/** The default is filled in, so the host waits that much longer for the shell too. */
const ANSWER_TIMEOUT = z.number().default(120000).describe('How long to wait for the person’s answer (default 120000, at most 300000)');

export const AGENT_TOOLS = {
  list_tabs: { description: 'List open tabs in Flecha with their ids, titles, URLs, Space and whether they are active.' },
  open_tab: {
    description: 'Open a URL in a new tab and return its id.',
    inputSchema: { url: z.string(), background: z.boolean().optional().describe('Open without switching to it') },
  },
  activate_tab: { description: 'Bring a tab on screen.', inputSchema: { tabId: z.string() } },
  close_tab: { description: 'Close a tab (pinned tabs and favorites are unloaded instead).', inputSchema: { tabId: z.string() } },
  navigate: {
    description: 'Load a URL in a tab, or go back/forward/reload, and wait for the page to settle.',
    inputSchema: { tabId, url: z.string().optional(), action: z.enum(['back', 'forward', 'reload']).optional() },
  },
  read_page: {
    description: "Read a tab's content: visible text (default), full HTML, or its links.",
    inputSchema: { tabId, format: z.enum(['text', 'html', 'links']).optional(), maxChars: z.number().optional() },
  },
  read_pages: {
    description:
      'Read many web pages in one call, for research: they load side by side in background tabs that never take the screen and close once read. Returns the title, address and main text of each, and why any wasn’t read. Far quicker than open_tab and read_page for each. It goes easy on sites (a few pages of one site at a time); one that says "too many requests" or asks for a CAPTCHA is left alone: don’t try to get around it, tell the person.',
    inputSchema: {
      urls: z.array(z.string()).min(1).max(40).describe('Up to 40 web addresses'),
      maxChars: z.number().int().min(200).max(100_000).optional().describe('The most text to return of each page (default 6000)'),
      timeoutMs: z.number().int().min(5000).max(240_000).default(90_000).describe('How long the whole call may take; pages it doesn’t get to are listed'),
    },
  },
  web_search: {
    description:
      'Search the web for one or more queries and return the title, address and summary of the results. Uses the person’s search engine in background tabs, or the search service they set in Flecha. Read the results with read_pages.',
    inputSchema: {
      queries: z.array(z.string()).min(1).max(20).describe('Up to 20 searches, done one after the other'),
      limit: z.number().int().min(1).max(20).optional().describe('Results for each query (default 8)'),
      timeoutMs: z.number().int().min(5000).max(240_000).default(90_000).describe('How long the whole call may take'),
    },
  },
  screenshot: { description: 'Screenshot a tab, also one in the background.', inputSchema: { tabId } },
  console_logs: {
    description: "A tab's recent console messages (errors, warnings, logs), newest last.",
    inputSchema: { tabId, level: z.enum(['error', 'warning', 'info', 'debug']).optional(), limit: z.number().optional() },
  },
  click: {
    description:
      'Click the element matching a CSS selector. In a tab that is on screen it is a real mouse event; one in the background is clicked from within the page, without taking the screen, which nearly every page takes just as well (activate_tab first for one that doesn’t).',
    inputSchema: { tabId, selector: z.string() },
  },
  type: {
    description: 'Type text into the element matching a selector (or the focused one), optionally clearing it first and pressing Enter.',
    inputSchema: { tabId, selector: z.string().optional(), text: z.string(), clear: z.boolean().optional(), submit: z.boolean().optional() },
  },
  press_key: { description: 'Press a key such as Enter, Tab, Escape or ArrowDown in a tab.', inputSchema: { tabId, key: z.string() } },
  evaluate: {
    description: "Run JavaScript in a tab's page and return the result (promises are awaited, values are JSON-serialized).",
    inputSchema: { tabId, expression: z.string() },
  },
  wait_for: {
    description: 'Wait until an element matching a selector exists (or the page finishes loading when no selector is given).',
    inputSchema: { tabId, selector: z.string().optional(), timeoutMs: z.number().optional() },
  },
  save_boost: {
    description:
      "Create or replace a Boost: CSS or TypeScript that Flecha applies to one site and its subdomains. Styles apply at once; a script reloads the site's open tabs. Replaces the whole file. The person confirms each save in Flecha's own dialog.",
    inputSchema: {
      name: z.string().describe('The site and kind, like github.com.css or github.com.ts'),
      code: z.string(),
      timeoutMs: ANSWER_TIMEOUT,
    },
  },
  delete_boost: {
    description:
      "Delete a site's Boost for good. Styles come off at once; a script keeps running on the site's open tabs until they reload. The person confirms it in Flecha's own dialog.",
    inputSchema: { name: z.string().describe('The site and kind, like github.com.css or github.com.ts'), timeoutMs: ANSWER_TIMEOUT },
  },
  list_extensions: { description: 'List the extensions installed in Flecha: id, name, version and whether each is enabled.' },
  install_extension: {
    description:
      "Install an extension from the Chrome Web Store, by its id or its Web Store URL. Opens its page, presses Add and waits for it to be installed. The person confirms the install in Flecha's own dialog, which the tool never answers: it says so and keeps waiting until timeoutMs.",
    inputSchema: {
      extension: z.string().describe('The extension id (32 letters a-p) or its chromewebstore.google.com URL'),
      timeoutMs: z.number().optional().describe('How long to wait for the install, confirmation included (default 60000, at most 300000)'),
    },
  },
} as const;

export type AgentToolName = keyof typeof AGENT_TOOLS;
