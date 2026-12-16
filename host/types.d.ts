// What the bundler makes of an import that TypeScript does not know.

/** A Markdown file imported `with { type: "text" }`: its text. */
declare module "*.md" {
  const text: string;
  export default text;
}
