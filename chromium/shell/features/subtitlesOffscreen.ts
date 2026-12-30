/**
 * The offscreen page of the subtitles: a background has no sound, so this hidden page listens to a
 * tab when the page's own content script may not (a video from another site).
 * It is there only while that lasts.
 */
import { OFFSCREEN_PORT, type FromOffscreen, type ToOffscreen } from '../lib/subtitlesPort';
import { listenTo } from './subtitlesSound';

const port = chrome.runtime.connect({ name: OFFSCREEN_PORT });
const say = (message: FromOffscreen) => port.postMessage(message);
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
  }
});
