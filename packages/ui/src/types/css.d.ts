/** Side-effect CSS imports (bundler-resolved), e.g. the terminal
 *  emulator stylesheet loaded with the terminal pane chunk. */
declare module '*.css' {
  const css: string;
  export default css;
}
