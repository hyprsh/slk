// A table of a reply, sortable by its columns as the design's: a column's header sorts its
// rows up, then down, then as they were written. Numbers by their value, the rest as words, numbers in them by value.
// A script of its own, loaded with the first table a thread shows, that draws its own icons.
import { Children, type ReactElement, type ReactNode, useState } from "react";

type Element = ReactElement<{ children?: ReactNode; style?: object }>;

/** What a node of the table shows, as text. */
const textOf = (node: ReactNode): string =>
  typeof node === "string" || typeof node === "number"
    ? String(node)
    : Array.isArray(node)
      ? node.map(textOf).join("")
      : node && typeof node === "object" && "props" in node
        ? textOf((node as Element).props.children)
        : "";
const cellsOf = (row: ReactNode) => Children.toArray((row as Element).props.children) as Element[];
/** A cell's number, when it begins with one: "556 kB" is 556, "1,200" is 1200. */
const valueOf = (text: string) =>
  Number(/^\s*([-+−]?(?:\d[\d,]*)?\.?\d+)/.exec(text)?.[1]?.replace(/,/g, "").replace("−", "-") ?? Number.NaN);
const words = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
/** Numbers before words, so that the order is one whatever the column holds. */
function compare(a: string, b: string) {
  const [x, y] = [valueOf(a), valueOf(b)];
  if (Number.isNaN(x) !== Number.isNaN(y)) return Number.isNaN(x) ? 1 : -1;
  return x - y || words.compare(a, b);
}

/** The parser's `thead` and `tbody`, as a table whose headers sort it. */
export function Sortable({ children }: { children?: ReactNode }) {
  const [head, body] = Children.toArray(children) as Element[];
  const [sort, setSort] = useState<{ column: number; up: boolean }>();
  const headers = cellsOf(head!.props.children);
  let rows = body ? Children.toArray(body.props.children) : [];
  if (sort) {
    const keyed = rows.map((row) => [row, textOf(cellsOf(row)[sort.column])] as const);
    keyed.sort(([, a], [, b]) => (sort.up ? compare(a, b) : compare(b, a)));
    rows = keyed.map(([row]) => row);
  }
  return (
    <table>
      <thead>
        <tr>
          {headers.map(({ props }, column) => {
            const sorted = sort?.column === column;
            return (
              // A header is its place in the row.
              <th
                key={column}
                style={props.style}
                aria-sort={sorted ? (sort.up ? "ascending" : "descending") : undefined}
              >
                <button
                  type="button"
                  aria-label={`Sort by ${textOf(props.children)}`}
                  onClick={() => setSort(!sorted ? { column, up: true } : sort.up ? { column, up: false } : undefined)}
                >
                  {props.children}
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    <path
                      d={
                        !sorted
                          ? "m7 15 5 5 5-5M7 9l5-5 5 5"
                          : sort.up
                            ? "M12 19V5m-7 7 7-7 7 7"
                            : "M12 5v14m7-7-7 7-7-7"
                      }
                    />
                  </svg>
                </button>
              </th>
            );
          })}
        </tr>
      </thead>
      {body && <tbody>{rows}</tbody>}
    </table>
  );
}
