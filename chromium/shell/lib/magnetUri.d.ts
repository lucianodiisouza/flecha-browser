/** magnet-uri comes without types; this is what lib/torrents.ts uses of it. */
declare module 'magnet-uri' {
  export default function decode(uri: string): { name?: string | string[]; infoHash?: string; infoHashV2?: string };
}
