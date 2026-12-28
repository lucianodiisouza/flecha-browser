/** A stylesheet imported as its text (build.mjs loads .css that way). */
declare module '*.css' {
  const text: string;
  export default text;
}
