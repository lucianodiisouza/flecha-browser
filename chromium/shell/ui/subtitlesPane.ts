/**
 * Settings › Subtitles: whether whisper.cpp and FFmpeg are on this computer and how to get them,
 * the models found and those that can be downloaded, and how the text looks. Nothing is
 * downloaded without a click on its button.
 */
import type { SubtitlesDownload, SubtitlesSettings } from '../../shared/types';
import { LANGUAGES, OFFERED_MODELS, canTranslate, englishOnly, type FoundModel, type SubtitlePrefs, type SubtitleSize } from '../../shared/subtitles';
import { ICONS } from './icons.js';

const PANE = 'subtitles';

/** How to install a program, where there is one good way. */
const INSTALL: Record<string, { engine?: string; ffmpeg?: string }> = {
  darwin: { engine: 'brew install whisper-cpp', ffmpeg: 'brew install ffmpeg' },
  linux: { engine: 'brew install whisper-cpp', ffmpeg: 'brew install ffmpeg' },
  win32: { ffmpeg: 'winget install ffmpeg' },
};

const megabytes = (bytes: number) => (bytes < 1e9 ? `${Math.round(bytes / 1e6)} MB` : `${(bytes / 1e9).toFixed(1)} GB`);

/** `confirmed`: Settings' own yes-or-no dialog. */
export function setupSubtitlesPane(confirmed: (message: string, detail: string, yes: string) => Promise<boolean>) {
  const api = window.settings;
  const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
  const models = $('subtitlesModels');
  const language = $<HTMLSelectElement>('subtitlesLanguage');
  const translate = $<HTMLInputElement>('subtitlesTranslate');
  const size = $<HTMLSelectElement>('subtitlesSize');
  let now: SubtitlesSettings | undefined;

  const names = new Intl.DisplayNames([document.documentElement.lang || 'en'], { type: 'language' });
  const named = LANGUAGES.map((code) => ({ code, name: names.of(code) ?? code }));
  named.sort((a, b) => a.name.localeCompare(b.name, document.documentElement.lang || 'en'));
  for (const { code, name } of named) language.append(new Option(name[0].toLocaleUpperCase() + name.slice(1), code));

  const el = (tag: string, className = '', text = '') => {
    const made = document.createElement(tag);
    if (className) made.className = className;
    if (text) made.textContent = text;
    return made;
  };
  const button = (text: string, run: () => void, extra = '') => {
    const made = el('button', `button${extra}`, text) as HTMLButtonElement;
    made.type = 'button';
    made.addEventListener('click', run);
    return made;
  };
  const row = (title: string, detail: string, ...rest: HTMLElement[]) => {
    const made = el('div', 'row');
    const text = el('div', 'row-text');
    text.append(el('strong', '', title), el('small', '', detail));
    made.append(text, ...rest);
    return made;
  };
  const check = () => {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 16 16');
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', ICONS.check);
    svg.append(path);
    return svg;
  };

  const set = async (patch: SubtitlePrefs) => render(await api.setSubtitles(patch));
  const nameOf = (id: string) => OFFERED_MODELS.find((m) => m.id === id)?.name ?? id;

  function found(model: FoundModel, used: boolean) {
    const where = model.app ? `from ${model.app}` : model.own ? 'downloaded by Flecha' : model.path;
    const limits = englishOnly(model.id) ? ' · English only' : canTranslate(model.id) ? '' : ' · can’t translate';
    const rest: HTMLElement[] = [];
    if (used) {
      const mark = el('span', 'model-used');
      mark.append(check(), 'In use');
      rest.push(mark);
    } else rest.push(button('Use', () => void set({ model: model.path })));
    if (model.own) {
      rest.push(
        button(
          'Delete…',
          () =>
            void confirmed(`Delete the model “${nameOf(model.id)}”?`, 'You can download it again later.', 'Delete').then(async (yes) => {
              if (!yes) return;
              await api.removeSubtitlesModel(model.path);
              refresh();
            }),
          ' danger',
        ),
      );
    }
    return row(nameOf(model.id), `${megabytes(model.size)} · ${where}${limits}`, ...rest);
  }

  function offered(model: (typeof OFFERED_MODELS)[number], download: SubtitlesDownload | undefined) {
    const mine = download?.model === model.id ? download : undefined;
    const detail = `${megabytes(model.size)} · ${model.note}`;
    if (mine && !mine.done && !mine.problem) {
      const made = row(model.name, `${megabytes(mine.received)} of ${megabytes(model.size)}`, button('Cancel', () => void api.cancelSubtitlesDownload()));
      const bar = el('div', 'model-progress');
      const fill = el('span');
      fill.style.width = `${(mine.received / model.size) * 100}%`;
      bar.append(fill);
      made.firstElementChild!.append(bar);
      return made;
    }
    const start = button(`Download ${megabytes(model.size)}`, () => {
      if (now) render({ ...now, download: { op: 'download', model: model.id, received: 0, size: model.size } });
      void api.downloadSubtitlesModel(model.id);
    });
    start.disabled = !!download && !download.done && !download.problem;
    const why = { 'no-room': 'There isn’t enough room on the disk.', checksum: 'The file arrived damaged and was thrown away.' } as Record<string, string>;
    return row(model.name, mine?.problem ? `${why[mine.problem] ?? 'The download failed.'} ${mine.detail ?? ''}`.trim() : detail, start);
  }

  function render(view: SubtitlesSettings) {
    now = view;
    const { prefs, status, download } = view;
    const install = INSTALL[status.platform] ?? {};
    const tilde = (path: string) => path.replace(/^\/Users\/[^/]+|^\/home\/[^/]+/, '~');
    $('subtitlesEngine').textContent = status.engine
      ? `Found: ${tilde(status.engine)}`
      : install.engine
        ? `Not installed. In Terminal, with Homebrew: ${install.engine}`
        : 'Not found. Put whisper-server, from whisper.cpp’s releases on GitHub, in a folder on your PATH.';
    $('subtitlesEngineCopy').hidden = !!status.engine || !install.engine;
    $('subtitlesEngineCopy').onclick = () => void api.copy(install.engine!);
    $('subtitlesAgain').hidden = !!status.engine && !!status.ffmpeg;
    $('subtitlesFfmpeg').textContent = status.ffmpeg
      ? `Found: ${tilde(status.ffmpeg)}`
      : `Optional: for whole videos over 400 MB, files from your disk, and formats Flecha can’t read by itself.${install.ffmpeg ? ` ${install.ffmpeg}` : ''}`;
    $('subtitlesFfmpegCopy').hidden = !!status.ffmpeg || !install.ffmpeg;
    $('subtitlesFfmpegCopy').onclick = () => void api.copy(install.ffmpeg!);

    models.replaceChildren(
      ...status.models.map((m) => found(m, m.path === status.model)),
      ...OFFERED_MODELS.filter((o) => !status.models.some((m) => m.id === o.id)).map((o) => offered(o, download)),
    );
    $('subtitlesFileStatus').textContent = status.badFile
      ? `Not a whisper.cpp model, or gone: ${tilde(prefs.file ?? '')}`
      : 'A whisper.cpp model that is somewhere else on this computer (ggml-….bin).';
    // Only macOS has a file picker the helper can show; an extension page isn't told where a file is.
    $('subtitlesChoose').parentElement!.hidden = status.platform !== 'darwin';

    language.value = prefs.language ?? '';
    translate.checked = !!prefs.translate;
    size.value = prefs.size ?? 'medium';
    const used = status.models.find((m) => m.path === status.model);
    $('subtitlesTranslateNote').textContent =
      prefs.translate && used && !canTranslate(used.id)
        ? `The model ${nameOf(used.id)} can’t translate: choose another one above.`
        : 'Whisper translates from every language it knows, into English only.';
  }

  function refresh() {
    api
      .subtitles()
      .then(render)
      .catch(() => {
        $('subtitlesEngine').textContent = 'Flecha’s helper isn’t registered. Quit and reopen Flecha to register it.';
        $('subtitlesAgain').hidden = false;
      });
  }

  language.addEventListener('change', () => void set({ language: language.value }));
  translate.addEventListener('change', () => void set({ translate: translate.checked }));
  size.addEventListener('change', () => void set({ size: size.value as SubtitleSize }));
  $('subtitlesAgain').addEventListener('click', refresh);
  $('subtitlesChoose').addEventListener('click', async () => {
    const file = await api.chooseSubtitlesModel('Choose a whisper.cpp model');
    if (file) await set({ file, model: file });
  });
  api.onSubtitlesDownload((download) => {
    if (!now) return;
    if (download.done || download.problem) {
      now = { ...now, download: download.problem ? download : undefined };
      return refresh();
    }
    render({ ...now, download });
  });

  // The computer is only looked at once the pane is shown, and again each time it is.
  const pane = document.querySelector<HTMLElement>(`.pane[data-pane="${PANE}"]`)!;
  new MutationObserver(() => !pane.hidden && refresh()).observe(pane, { attributes: true, attributeFilter: ['hidden'] });
  // Settings shows its first pane right after this.
  setTimeout(() => !pane.hidden && refresh(), 0);
}
