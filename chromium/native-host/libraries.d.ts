/** The parts of these libraries the host uses; they come without types of their own. */
declare module 'css-tree/tokenizer' {
  export function tokenize(source: string, onToken: (type: number, start: number, end: number) => void): void;
  export const tokenTypes: Record<
    'AtKeyword' | 'Semicolon' | 'RightCurlyBracket' | 'LeftCurlyBracket' | 'Function' | 'LeftParenthesis' | 'RightParenthesis' | 'Url' | 'String',
    number
  >;
}

declare module 'css-tree/utils' {
  interface Coder {
    decode(text: string): string;
    encode(text: string): string;
  }
  export const ident: Coder;
  export const url: Coder;
  export const string: Coder;
}

declare module 'm3u8-parser' {
  interface Piece {
    uri: string;
    resolvedUri?: string;
  }
  interface Segment extends Piece {
    duration?: number;
    discontinuity?: boolean;
    map?: Piece;
  }
  export interface ManifestPlaylist {
    uri: string;
    resolvedUri?: string;
    endList?: boolean;
    segments?: Segment[];
    /** DASH: the pieces are ranges of one file, listed in an index inside it. */
    sidx?: object;
    attributes?: { BANDWIDTH?: number; AUDIO?: string; RESOLUTION?: { width: number; height: number } };
  }
  export interface Manifest {
    endList?: boolean;
    duration?: number;
    segments?: Segment[];
    playlists?: ManifestPlaylist[];
    mediaGroups?: { AUDIO?: Record<string, Record<string, { default?: boolean; uri?: string; playlists?: ManifestPlaylist[] }>> };
  }
  export class Parser {
    push(text: string): void;
    end(): void;
    manifest: Manifest;
  }
}

declare module 'mpd-parser' {
  export function parse(text: string, options: { manifestUri: string }): import('m3u8-parser').Manifest;
}

declare module 'mux.js' {
  class Transmuxer {
    constructor(options?: { remux?: boolean; keepOriginalTimestamps?: boolean });
    on(event: 'data', fn: (piece: { initSegment: Uint8Array; data: Uint8Array }) => void): void;
    push(bytes: Uint8Array): void;
    flush(): void;
  }
  const muxjs: {
    mp4: {
      Transmuxer: typeof Transmuxer;
      probe: {
        /** The contents of the boxes at a path, as views into `data`. */
        findBox(data: Uint8Array, path: string[]): Uint8Array[];
        /** Units per second, by track. */
        timescale(head: Uint8Array): Record<number, number> | null;
        startTime(scales: Record<number, number>, fragment: Uint8Array): number;
      };
    };
  };
  export default muxjs;
}
