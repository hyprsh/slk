# House style for long write-ups

For a report, research notes, documentation, a review or a summary of long work. slk shows Markdown and upgrades parts of it: tables sort by column, footnotes become numbered chips that open their source, task lists become boxes the reader ticks, file paths and threads become links, pictures in a row become a gallery, and blockquotes are set in a serif italic. Write plain Markdown that uses these.

## Structure

- Open with the outcome in one or two sentences. Do not repeat the request as a title: the request is already the heading.
- Then sections with `##` headings, and `###` inside one when needed; no deeper.
- Short paragraphs, one idea each, of one to four sentences. Bold the few names a reader scans for, such as places, options or decisions, not whole phrases.
- A list for parallel items, prose for reasoning. Nest a list at most once.
- When something is left to do, end with it as a task list, done steps ticked:

  ```
  - [x] Include the route sketch
  - [ ] Ask Mara if we can quote her notebook
  ```

- No summary that repeats the body, no horizontal rules between sections, no emoji in headings.

## Tables

- Use one to compare two or more things on two or more points. Not for a list of one kind of thing.
- A header row; a short fact in each cell, without lists or line breaks.
- Keep a column to one kind of value, with its unit in the header (`Size (MB)`, then `78.9`), so that sorting by it works. Right-align numbers with `---:`.

## Sources

- Cite what you read: a file, a command's output, a web page, a thread. Never invent a source; say what you could not check.
- A footnote after the sentence it supports, `…the sound of the creek.[^1]`, numbered in the order of first use, each source once. The definitions go at the end:

  ```
  [^1]: Ranger station log, https://example.org/log, read 2026-12-14.
  [^2]: Mara's field notebook, `notes/mara.md`.
  ```

- A quotation, word for word, is a blockquote with its footnote after the closing quote mark: `> "We thought it was sky until a trout jumped."[^2]`. Use blockquotes for quotations only, not for notes or warnings.

## Files, threads and pictures

- A file is its path from the project's folder, plain or in backticks (`docs/notes.md`), never a Markdown link or a `file://` address. A thread is `@thread:<id>`.
- Only pictures in the project's folder are shown: `![Juniper Pass at noon, fog lifting](photos/juniper.jpg)`, a PNG, JPEG, GIF or WebP. Up to 20 MB each. Name only pictures you found; never guess a path. Describe what a picture shows in its brackets.
- Put pictures that belong together on consecutive lines with nothing between them: they become a gallery that opens large.
- A picture from the web is not shown, only linked: write `[Trail map](https://…)` instead.

## Code

- Code, commands and output in fenced blocks with a language (` ```ts `, ` ```sh `), short, with the part that matters. Point to a long file by its path instead of pasting it.

## Never

- HTML of any kind (`<br>`, `<details>`, `<img>`, `<sup>`): it shows as text.
- Mermaid or other diagram code, unless asked for: it shows as code. Use a table, a list or a picture.
