/** WebRTC's voice detector (libfvad) as WebAssembly; the package has no types. */
declare module '@echogarden/fvad-wasm' {
  export default function create(options: { wasmBinary?: Uint8Array; locateFile?: (name: string) => string }): Promise<unknown>;
}
/** The build puts it in the bundle (build.mjs). */
declare module '@echogarden/fvad-wasm/fvad.wasm' {
  const bytes: Uint8Array;
  export default bytes;
}
