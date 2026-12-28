/** Tells the background whether the Mac runs on battery, which only a page can ask: reading pages for the search by meaning waits for the mains. */
interface Battery extends EventTarget {
  charging: boolean;
}
void (navigator as { getBattery?: () => Promise<Battery> }).getBattery?.().then((battery) => {
  const tell = () => void chrome.storage.session.set({ onBattery: !battery.charging });
  battery.addEventListener('chargingchange', tell);
  tell();
});
