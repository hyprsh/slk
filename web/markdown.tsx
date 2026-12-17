// A reply's Markdown as elements, with @tanstack/markdown. The base set: headings, emphasis, lists, links, quotes,
// inline code and fenced code, which is the design's code card. And what the client makes of plain Markdown:
// a table is sortable, pictures alone in a paragraph are a gallery, a footnote is a
// numbered chip, a task list's boxes can be ticked, and a file's path or `@thread:<id>` is a reference. Each of those is
// a script of its own, loaded with the first reply that has one, and drawn as the parser gives it until then.
//
// What the model writes is never trusted: raw HTML is shown as text, a link is followed only to
// an address of the web or of mail, in a new tab, and an image of the web is a link: only a picture of the thread's
// folder is loaded, through the host. Nothing here sets HTML.
import { autolinksExtension } from "@tanstack/markdown/extensions/autolinks";
import { streamingMarkdownExtension } from "@tanstack/markdown/extensions/streaming";
import type { BlockNode, InlineNode } from "@tanstack/markdown";
import { parseMarkdown } from "@tanstack/markdown/parser";
import { type MarkdownReactOptions, renderMarkdownReact } from "@tanstack/markdown/react";
import { Check, Copy, FileCode2 } from "lucide-react";
import {
  Children,
  type ComponentProps,
  createContext,
  isValidElement,
  memo,
  type ReactElement,
  type ReactNode,
  useContext,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import { definitionsOf, splitBlocks } from "./blocks.ts";
import { QuietButton } from "./controls.tsx";
import { colour, loadedGrammars, readFence } from "./highlight.ts";
import { Decide, Later } from "./permission.tsx";
import type { Ticks } from "./transcript.ts";

/**
 * A button that copies a text, and says for a moment that it did. Without `children` it is the icon alone. When the
 * browser refuses, the button stays as it is, and the browser's console has the reason.
 */
export function CopyButton({
  text,
  label,
  children,
  ...props
}: Omit<ComponentProps<typeof QuietButton>, "children"> & { text: () => string; label: string; children?: boolean }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1700);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <QuietButton
      aria-label={copied ? "Copied" : label}
      onClick={() => void navigator.clipboard.writeText(text()).then(() => setCopied(true))}
      {...props}
    >
      {copied ? <Check className="text-pass" /> : <Copy />}
      {children && <span aria-live="polite">{copied ? "Copied" : "Copy"}</span>}
    </QuietButton>
  );
}

/**
 * A fenced code block as the design's code card: the file's name, or else the language, a button that copies the
 * code, and the code in the colours of its language once the grammar is there.
 */
function CodeCard({
  children,
  "data-lang": lang,
  "data-meta": meta,
}: {
  children?: ReactNode;
  "data-lang"?: string;
  "data-meta"?: string;
}) {
  // The parser's `code` element holds the text: whole, or in runs of lines while it grows.
  const inner = (children as ReactElement<{ children?: string | string[] }>).props.children ?? "";
  const code = typeof inner === "string" ? inner : inner.join("");
  const { file, language, grammar } = readFence(lang, meta);
  // The grammar of the language is asked for when its first block is shown. A card is rendered again when its own
  // grammar arrives, and not for another one.
  const ready = useSyncExternalStore(
    loadedGrammars.subscribe,
    () => grammar !== undefined && loadedGrammars.has(grammar),
  );
  useEffect(() => {
    if (grammar !== undefined) loadedGrammars.load(grammar);
  }, [grammar]);
  const coloured = ready && grammar !== undefined ? colour(code, grammar) : undefined;
  return (
    <figure className="code-card">
      <figcaption>
        {file && <FileCode2 />}
        <span className="truncate">{file ?? language}</span>
        <CopyButton
          text={() => code}
          label="Copy code"
          className="ml-auto p-[7px] [&_svg:not([class*='size-'])]:size-[15px]"
        />
      </figcaption>
      <pre>
        <code>
          {coloured
            ? coloured.map((token, index) =>
                token.className ? (
                  // A token is its place in the block.
                  <span key={index} className={`tok-${token.className}`}>
                    {token.value}
                  </span>
                ) : (
                  token.value
                ),
              )
            : code}
        </code>
      </pre>
    </figure>
  );
}

/** A link of a reply: followed only to an address of the web or of mail, in a new tab that knows nothing of this one. */
function Link({ href, title, children }: ComponentProps<"a">) {
  return href && /^(https?:\/\/|mailto:)/i.test(href) ? (
    <a href={href} title={title} target="_blank" rel="noreferrer noopener">
      {children}
    </a>
  ) : (
    children
  );
}

/**
 * An image of a reply. One of the web is a link to it, because loading it would tell its server what the address
 * carries. Any other is a path, of a picture in the thread's folder, which the host serves (`/api/file`):
 * its description where the host has none to show, or where there is no thread, as in an issue's text.
 */
/** Where the host serves a picture of the thread's folder. */
const fileOf = (thread: string, path: string) => `/api/file?thread=${thread}&path=${encodeURIComponent(path)}`;
const ofWeb = (src: string | undefined) => !!src && /^https?:\/\//i.test(src);

function Picture({ src, alt, title }: ComponentProps<"img">) {
  const { thread } = useContext(Decide);
  // The address that the host had no picture for: while a reply streams, its first part is not the path.
  const [missing, setMissing] = useState<string>();
  const text = alt || src;
  return ofWeb(src) ? (
    <a href={src} title={title} target="_blank" rel="noreferrer noopener">
      {text}
    </a>
  ) : thread && src && src !== missing ? (
    <img
      src={fileOf(thread, src)}
      alt={alt}
      title={title}
      onError={() => setMissing(src)}
      className="max-w-full rounded-[9px]"
    />
  ) : (
    text
  );
}

/**
 * What a reply's boxes are drawn with: the boxes of its task lists that were ticked or unticked (`ticks`, by their
 * place in the reply), what ticks one, and whether the reply is still written, which none can be then. Given by the
 * thread for each reply.
 */
export type Ticking = {
  ticks: Ticks;
  tick(box: number, ticked: boolean): Promise<unknown>;
  writing: boolean;
};
export const Rich = createContext<Ticking>({ ticks: {}, tick: async () => {}, writing: false });

/** The definitions of a reply's text: of links by their labels, and of footnotes in their order (web/blocks.ts). */
type Notes = ReturnType<typeof definitionsOf>;
const none = definitionsOf("");
/** What a footnote's own text is parsed with: the links, and no footnotes, which could refer to each other for ever. */
const inNote = (notes: Notes): Notes => ({ ...notes, footnotes: none.footnotes, order: none.order });
const Notes = createContext(none);

const tables = () => import("./table.tsx");
const galleries = () => import("./gallery.tsx");
const cites = () => import("./cite.tsx");
const boxes = () => import("./ticks.tsx");
const mentions = () => import("./mentions.tsx");

/** A table, sortable by its columns once its script is there. */
function Table({ children }: { children?: ReactNode }) {
  "use no memo";
  return (
    <div className="matrix">
      <Later load={tables} show={({ Sortable }) => <Sortable>{children}</Sortable>} or={<table>{children}</table>} />
    </div>
  );
}

/** A paragraph: one of two or more pictures of the folder and nothing else is a gallery. */
function Paragraph({ children }: { children?: ReactNode }) {
  "use no memo";
  const { thread } = useContext(Decide);
  const kids = Children.toArray(children);
  const shown = kids.filter(
    (kid): kid is ReactElement<ComponentProps<"img">> => isValidElement(kid) && kid.type === Picture,
  );
  const gallery =
    thread !== "" &&
    shown.length > 1 &&
    shown.every(({ props }) => props.src && !ofWeb(props.src)) &&
    kids.every(
      (kid) =>
        (isValidElement(kid) && kid.type === Picture) ||
        (typeof kid === "string" && kid.trim() === "") ||
        (isValidElement(kid) && kid.type === "br"),
    );
  return !gallery ? (
    <p>{children}</p>
  ) : (
    <Later
      load={galleries}
      show={({ Gallery }) => (
        <Gallery
          pictures={shown.map(({ props }) => ({
            src: fileOf(thread, props.src!),
            name: props.title || props.alt || props.src!,
          }))}
        />
      )}
      or={<p>{children}</p>}
    />
  );
}

/** A footnote's reference, as the parser draws it: its number, which opens the footnote as the design's chip does. */
function Sup({ children }: { children?: ReactNode }) {
  "use no memo";
  const notes = useContext(Notes);
  const { href, children: number } = (children as ReactElement<{ href: string; children: number }>).props;
  const note = notes.footnotes[href.slice(17)];
  return note ? (
    <Later
      load={cites}
      show={({ Cite }) => (
        <Cite number={number}>
          <Block source={note.content} notes={inNote(notes)} />
        </Cite>
      )}
      or={<span className="cite">{number}</span>}
    />
  ) : (
    <sup>{children}</sup>
  );
}

/** A box of a task list, which can be ticked once its script is there. */
function Box({ checked }: ComponentProps<"input">) {
  "use no memo";
  const ticking = useContext(Rich);
  return (
    <Later
      load={boxes}
      show={({ Box }) => <Box checked={checked === true} {...ticking} />}
      or={<input type="checkbox" data-box="" checked={checked} disabled readOnly />}
    />
  );
}

/** A file's path or a thread that a reply names, which is a reference when it leads to something (web/mentions.tsx). */
function Ref({ path, thread: named, children }: { path?: string; thread?: string; children?: ReactNode }) {
  "use no memo";
  const { thread, sync } = useContext(Decide);
  const { writing } = useContext(Rich);
  return (
    <Later
      load={mentions}
      show={({ Reference }) => (
        <Reference path={path} thread={thread} named={named} sync={sync} writing={writing}>
          {children}
        </Reference>
      )}
      or={children}
    />
  );
}

/** The entities that a reply may write by name, which the parser leaves as they are. */
const entities: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: "\u00a0",
  mdash: "—",
  ndash: "–",
  hellip: "…",
  rarr: "→",
};
/** A text with its entities decoded, as CommonMark has them: by number, or by one of the names above. */
const decode = (text: string) =>
  text.replace(/&(?:#(\d{1,7})|#[xX]([\da-fA-F]{1,6})|([A-Za-z]{2,6}));/g, (whole, decimal, hex, name) => {
    if (name) return entities[name] ?? whole;
    const point = decimal ? +decimal : Number.parseInt(hex, 16);
    return point === 0 || point > 0x10ffff || (point >= 0xd800 && point < 0xe000)
      ? "\ufffd"
      : String.fromCodePoint(point);
  });

/**
 * What may be a file's path in a text, which the host is asked about (web/references.tsx): a word with a slash, or a
 * name with an extension that begins with a letter. A full stop after it ends a sentence. And a thread, `@thread:<id>`.
 */
const named = /@thread:(\d{1,15})\b|(?<![\w@/.~-])(?:[\w~.-]*(?:\/[\w.-]+)+|[\w-][\w.-]*\.[A-Za-z]\w{0,9}(?![\w/-]))/g;
/** A code span that is a path alone. */
const pathAlone = /^[\w~.-]*(?:\/[\w.-]+)+$|^[\w-][\w.-]*\.[A-Za-z]\w{0,9}$/;
const reference = (properties: Record<string, string>, child: InlineNode): InlineNode => ({
  type: "inlineComponent",
  name: "ref",
  tagName: "slk-ref",
  attributes: {},
  properties,
  children: [child],
});

/** A text's inline nodes with their entities decoded, and what may be a path or names a thread as a reference. */
function upgradeInline(nodes: InlineNode[], linked = false): InlineNode[] {
  return nodes.flatMap((node): InlineNode[] => {
    if (node.type === "text") {
      const value = decode(node.value);
      if (linked) return [{ type: "text", value }];
      const out: InlineNode[] = [];
      let at = 0;
      for (const found of value.matchAll(named)) {
        const word = found[1] ? found[0] : found[0].replace(/\.+$/, "");
        out.push({ type: "text", value: value.slice(at, found.index) });
        out.push(reference(found[1] ? { thread: found[1] } : { path: word }, { type: "text", value: word }));
        at = found.index + word.length;
      }
      out.push({ type: "text", value: value.slice(at) });
      return out;
    }
    if (node.type === "inlineCode")
      return [!linked && pathAlone.test(node.value) ? reference({ path: node.value }, node) : node];
    if ("children" in node) node.children = upgradeInline(node.children, linked || node.type === "link");
    return [node];
  });
}
function upgrade(nodes: readonly BlockNode[]) {
  for (const node of nodes) {
    if (node.type === "heading" || node.type === "paragraph") node.children = upgradeInline(node.children);
    else if (node.type === "list") for (const item of node.items) upgrade(item.children);
    else if (node.type === "blockquote") upgrade(node.children);
    else if (node.type === "table")
      for (const cell of [...node.header, ...node.rows.flat()]) cell.children = upgradeInline(cell.children);
  }
}

const options: MarkdownReactOptions = {
  // A list item, a heading or a quote that has no text yet is left out, and an address written out is a link.
  extensions: [streamingMarkdownExtension(), autolinksExtension()],
  frontmatter: false,
  // No ids from a reply's text: they would be ids of the page.
  headingIds: false,
  components: {
    // The prompts are the document's first and second level, so a reply's headings begin at the third.
    h1: "h3",
    h2: "h3",
    h3: "h4",
    h4: "h5",
    h5: "h6",
    a: Link,
    img: Picture,
    pre: CodeCard,
    p: Paragraph,
    table: Table,
    sup: Sup,
    input: Box,
    "slk-ref": Ref,
    // The parser's frame around a code block with a title: the card shows the title itself.
    figure: ({ children }: { children?: ReactNode }) => children,
    figcaption: () => null,
  },
};

/**
 * One block of a reply, with what its text's definitions define. It is parsed when its text changes, which a finished
 * block's never does, or the definitions, which only a block that may refer to one is given.
 */
const Block = memo(function Block({ source, notes }: { source: string; notes: Notes }) {
  const document = parseMarkdown(source, {
    ...options,
    references: notes.references,
    footnotes: notes.footnotes,
    // The parser adds a footnote it does not know to these, and counts the references: its own, for each block.
    footnoteOrder: [...notes.order],
    footnoteCounts: Object.create(null),
  });
  upgrade(document.children);
  return renderMarkdownReact(document, options);
});

/**
 * A reply's Markdown. It is cut into blocks, and while it streams only the last one changes: the blocks before it
 * are neither parsed nor rendered again. The definitions of links and footnotes are given to
 * the blocks that may refer to one, and the footnotes are listed at the end, closed, as the design's sources.
 */
export const Markdown = memo(function Markdown({ text, writing }: { text: string; writing: boolean }) {
  const { blocks, definitions } = splitBlocks(text, writing);
  const notes = useMemo(() => (definitions ? definitionsOf(definitions) : none), [definitions]);
  return (
    <Notes value={notes}>
      {blocks.map((block, index) => (
        // A block is its place in the reply.
        <Block key={index} source={block} notes={block.includes("[") ? notes : none} />
      ))}
      {notes.order.length > 0 && (
        <Later
          load={cites}
          show={({ Sources }) => (
            <Sources>
              {notes.order.map((key) => (
                <li key={key}>
                  <Block source={notes.footnotes[key]!.content} notes={inNote(notes)} />
                </li>
              ))}
            </Sources>
          )}
        />
      )}
    </Notes>
  );
});
