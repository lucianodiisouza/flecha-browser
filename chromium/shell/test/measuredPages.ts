/**
 * What the two measures of finding a page in other words go by: 48 public pages among about 200 on
 * nearby subjects, 38 questions half in French, and ten that no page answers. The pages are fetched
 * once, then kept in the temporary folder.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { MAX_READ, type KeptPage } from '../lib/pageSearch.ts';

export type Language = 'fr' | 'en';
export type Page = KeptPage & { language: Language };

const wiki = (site: string, names: string) => names.split(' ').map((name) => `https://${site}/wiki/${name}`);
const PAGES: Record<Language, string[]> = {
  fr: [
    ...wiki('fr.wikipedia.org', "Crédit_immobilier Taux_directeur Assurance-vie Fondue_moitié-moitié Ratatouille Levain Apnée_du_sommeil Permaculture Pompe_à_chaleur Panneau_solaire Tour_du_Mont-Blanc Glacier_d'Aletsch Syndrome_de_l'imposteur Procrastination Garamond Horlogerie Hameçonnage Télétravail"),
    ...wiki('fr.wikivoyage.org', 'Lisbonne Kyoto'),
    'https://developer.mozilla.org/fr/docs/Web/CSS/Guides/Grid_layout/Basic_concepts',
    'https://developer.mozilla.org/fr/docs/Web/HTTP/Guides/CORS',
    'https://www.service-public.fr/particuliers/vosdroits/F21760',
    'https://www.service-public.fr/particuliers/vosdroits/F14860',
  ],
  en: [
    ...wiki('en.wikipedia.org', 'Mortgage Index_fund Inflation Sourdough Kimchi Insomnia Heat_pump Composting Beekeeping Spaced_repetition Kerning Tourbillon Password_manager Noise-cancelling_headphones Four-day_workweek Apollo_13'),
    ...wiki('en.wikivoyage.org', 'Reykjavík Marrakech'),
    'https://developer.mozilla.org/en-US/docs/Web/CSS/CSS_flexible_box_layout/Basic_concepts_of_flexbox',
    'https://developer.mozilla.org/en-US/docs/Web/API/Web_Workers_API/Using_web_workers',
    'https://docs.python.org/3/library/venv.html',
    'https://www.sqlite.org/whentouse.html',
    'https://www.gov.uk/renew-adult-passport',
    'https://git-scm.com/book/en/v2/Git-Branching-Rebasing',
  ],
};

/** What is typed, and a part of the address of the page meant. */
export const QUESTIONS: Record<Language, Array<[string, string]>> = {
  fr: [
    ['emprunter à la banque pour acheter sa maison', 'Crédit_immobilier'],
    ['plat au fromage fondu avec du vacherin', 'Fondue_moitié'],
    ['faire son pain sans levure du commerce', 'wiki/Levain'],
    ['arrêter de respirer la nuit en ronflant', 'Apnée'],
    ['se chauffer sans mazout ni gaz', 'Pompe_à_chaleur'],
    ['randonnée de plusieurs jours en montagne avec refuges', 'Tour_du_Mont'],
    ['sentiment de ne pas mériter sa réussite', 'imposteur'],
    ['toujours remettre au lendemain', 'Procrastination'],
    ['faux mails qui volent les mots de passe', 'Hameçonnage'],
    ['placer des éléments en lignes et colonnes sur une page web', 'Grid_layout'],
    ['erreur requête bloquée par le navigateur vers un autre domaine', 'CORS'],
    ['que voir dans la capitale du Portugal', 'Lisbonne'],
    ['investir en bourse avec peu de frais', 'Index_fund'],
    ['pourquoi tout devient plus cher', 'wiki/Inflation'],
    ['chou fermenté coréen', 'Kimchi'],
    ['élever des abeilles et récolter du miel', 'Beekeeping'],
    ['retenir du vocabulaire avec des cartes à réviser', 'Spaced_repetition'],
    ['mission lunaire qui a failli tourner au drame', 'Apollo_13'],
    ["casque audio qui coupe le bruit dans l'avion", 'Noise-cancelling'],
    ['travailler moins de jours pour le même salaire', 'Four-day'],
  ],
  en: [
    ['the article about home loans', 'en.wikipedia.org/wiki/Mortgage'],
    ["can't fall asleep at night", 'Insomnia'],
    ['turning kitchen scraps into soil', 'Composting'],
    ['space between letters in typography', 'Kerning'],
    ['watch mechanism against gravity', 'Tourbillon'],
    ['app that remembers all my logins', 'Password_manager'],
    ['things to do in Iceland', 'Reykjavík'],
    ['run javascript in a background thread', 'web_workers'],
    ['isolate project dependencies in python', 'venv'],
    ['which database for a small website', 'sqlite'],
    ['travel document about to expire', 'passport'],
    ['clean up commit history before merging', 'Rebasing'],
    ['temples and gardens in Japan', 'Kyoto'],
    ['working from home', 'Télétravail'],
    ['central bank interest rates', 'Taux_directeur'],
    ['losing my job, what benefits can I get', 'F14860'],
    ['provençal vegetable stew', 'Ratatouille'],
    ['longest ice river in the Alps', 'Aletsch'],
  ],
};
/** No page is about these: nothing should show. */
export const NOTHING = [
  'recette de tiramisu', 'horaires de train Genève Lausanne', 'réparer un lave-vaisselle qui fuit', 'cours de guitare pour débutant', 'prix des croquettes pour chat',
  'how to tie a bow tie', 'best running shoes for flat feet', 'chess openings for black', 'baby names starting with k', 'football results yesterday',
];
/** Subjects near those of the pages, so the right one has neighbours to be taken for. */
const NEARBY: Record<Language, string[]> = {
  fr: ['banque crédit', 'recette cuisine plat', 'santé sommeil', 'informatique sécurité', 'ville tourisme montagne', 'énergie chauffage'],
  en: ['loan bank tax', 'bread cheese dish', 'sleep health disease', 'computer software security', 'tourism city island', 'farming insects'],
};

// ---- the pages, fetched once ----------------------------------------------------------------

const headers = { 'user-agent': 'page-search-measure/1.0' };
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const made = (language: Language, url: string, title: string, text: string): Page => ({ space: '', language, url, title, extract: text.slice(0, MAX_READ), at: 0 });

interface Introductions {
  pages: Array<{ title: string; extract?: string }>;
  /** Where each title asked for led. */
  moved: Map<string, string>;
}

/** Wikimedia's API gives the text itself, twenty pages at a time; it asks for few requests, with pauses. */
async function introductions(host: string, params: string): Promise<Introductions> {
  for (let attempt = 0; attempt < 4; attempt++) {
    await pause(1500);
    const res = await fetch(`https://${host}/w/api.php?format=json&action=query&redirects=1&prop=extracts&exintro=1&explaintext=1&exlimit=20&${params}`, { headers });
    if (res.ok) {
      const { query } = (await res.json()) as { query?: { pages?: object; normalized?: Array<{ from: string; to: string }>; redirects?: Array<{ from: string; to: string }> } };
      return { pages: Object.values(query?.pages ?? {}), moved: new Map([...(query?.normalized ?? []), ...(query?.redirects ?? [])].map((m) => [m.from, m.to])) };
    }
    await pause(1000 * (Number(res.headers.get('retry-after')) || 8));
  }
  throw new Error(`${host} asks to come back later`);
}

const bare = (html: string) =>
  html
    .replace(/<(script|style|noscript|svg|template|head|nav)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();

const nameOf = (title: string, host: string) => `${title} — ${host.includes('voyage') ? 'Wikivoyage' : host.startsWith('fr') ? 'Wikipédia' : 'Wikipedia'}`;

/** The set's pages on other sites, all at once. */
const others = (language: Language) =>
  PAGES[language]
    .filter((url) => !url.includes('/wiki/'))
    .map(async (url) => {
      const html = await (await fetch(url, { headers })).text();
      return made(language, url, bare(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? ''), bare(/<main\b[\s\S]*<\/main>/i.exec(html)?.[0] ?? html));
    });

/** The set's pages on Wikimedia's sites and their neighbours, one request after the other. */
async function wikis(language: Language) {
  const all: Page[] = [];
  for (const host of [`${language}.wikipedia.org`, `${language}.wikivoyage.org`]) {
    const urls = PAGES[language].filter((url) => url.startsWith(`https://${host}/`));
    const titles = urls.map((url) => url.split('/wiki/')[1]);
    const { pages, moved } = await introductions(host, `titles=${encodeURIComponent(titles.join('|'))}`);
    urls.forEach((url, i) => {
      let title = titles[i];
      while (moved.has(title)) title = moved.get(title)!;
      all.push(made(language, url, nameOf(title, host), pages.find((page) => page.title === title)?.extract ?? ''));
    });
  }
  const host = `${language}.wikipedia.org`;
  for (const subject of NEARBY[language]) {
    for (const { title, extract = '' } of (await introductions(host, `generator=search&gsrlimit=20&gsrsearch=${encodeURIComponent(subject)}`)).pages) {
      if (extract.length > 100 && !all.some((page) => page.title === nameOf(title, host))) all.push(made(language, `https://${host}/wiki/${title.replace(/ /g, '_')}`, nameOf(title, host), extract));
    }
  }
  return all;
}

async function gather(): Promise<Page[]> {
  const elsewhere = Promise.all([...others('fr'), ...others('en')]);
  return [...(await wikis('fr')), ...(await wikis('en')), ...(await elsewhere)];
}

/** All of them, from the first run's copy after that. */
export async function measuredPages(): Promise<Page[]> {
  const saved = path.join(os.tmpdir(), 'flecha-page-search-measure.json');
  if (!fs.existsSync(saved)) {
    console.log('Fetching the pages, about a minute…');
    fs.writeFileSync(saved, JSON.stringify(await gather()));
  }
  const pages = JSON.parse(fs.readFileSync(saved, 'utf8')) as Page[];
  const empty = pages.filter((page) => !page.extract).map((page) => page.url);
  if (empty.length) console.log('No text for', empty);
  return pages;
}

/** Every question with the page it means. */
export const questionsFor = (pages: Page[]) =>
  (['fr', 'en'] as const).flatMap((language) => QUESTIONS[language].map(([text, part]) => ({ language, text, target: pages.find((p) => decodeURIComponent(p.url).includes(part))! })));

/** Counts the right pages by the languages of question and page, and says how it went. */
export function report(label: string, pages: Page[], find: (question: string) => Page[]) {
  const found: Record<string, [number, number]> = {};
  let misleading = 0;
  for (const { language, text, target } of questionsFor(pages)) {
    const shown = find(text);
    const count = (found[`${language} → ${target.language}`] ??= [0, 0]);
    count[1]++;
    if (shown.includes(target)) count[0]++;
    else if (shown.length) misleading++;
  }
  const silent = NOTHING.filter((text) => !find(text).length).length;
  console.log(`${label}:`, Object.entries(found).map(([pair, [n, of]]) => `${pair} ${n}/${of}`).join(', '), `· only wrong pages ${misleading} · nothing shown when nothing fits ${silent}/${NOTHING.length}`);
}
