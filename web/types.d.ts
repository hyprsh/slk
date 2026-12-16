// What the bundler makes of an import that TypeScript does not know.

/** An SVG file imported `with { type: "text" }`: its text. */
declare module "*.svg" {
  const text: string;
  export default text;
}
