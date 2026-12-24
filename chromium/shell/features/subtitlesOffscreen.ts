/**
 * The offscreen page of the subtitles: a background has no sound, so this hidden page listens to a
 * tab, or reads a recording, when the page's own content script may not (a video from another site).
 * It is there only while that lasts.
 */
import { OFFSCREEN_PORT, type FromOffscreen, type ToOffscreen } from '../lib/subtitlesPort';
import { Unread, listenTo, readRecording } from './subtitlesSound';

const port = chrome.runtime.connect({ name: OFFSCREEN_PORT });
const say = (message: FromOffscreen) => port.postMessage(message);
let next: (() => void) | undefined;
let volume: GainNode | undefined;

async function listen(stream: string, audible: boolean) {
  const mandatory = { chromeMediaSource: 'tab', chromeMediaSourceId: stream };
  const tab = await navigator.mediaDevices.getUserMedia({ audio: { mandatory } as MediaTrackConstraints });
  // Captured, the tab is silent: it's heard from here instead, unless the tab is muted.
  const speakers = new AudioContext();
  volume = speakers.createGain();
  volume.gain.value = audible ? 1 : 0;
  speakers.createMediaStreamSource(tab).connect(volume).connect(speakers.destination);
  const [track] = tab.getAudioTracks();
  listenTo(track.clone(), (pcm, at, peak) => say({ op: 'audio', at, pcm, peak }), () => say({ op: 'unheard', detail: 'ended' }));
}

port.onMessage.addListener((message: ToOffscreen) => {
  if (message.op === 'listen') void listen(message.stream, message.audible).catch((err) => say({ op: 'unheard', detail: String(err) }));
  else if (message.op === 'audible') {
    if (volume) volume.gain.value = message.audible ? 1 : 0;
  } else if (message.op === 'next') next?.();
  else if (message.op === 'read') {
    const send = (data: string, last: boolean) =>
      new Promise<void>((resolve) => {
        next = resolve;
        say({ op: 'part', data, last });
      });
    void readRecording(message.url, message.as, send, new AbortController().signal).catch((err) => say({ op: 'unread', why: err instanceof Unread ? err.why : 'blocked' }));
  }
});
