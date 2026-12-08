// The page's layout primitives (Shipsite's starter; the site's engineer owns the file once it is in the tree).
// Owner, 2026-12-04, on BPM Finder and Mashup Maker at 1440 ("这布局怎么又乱七八糟的…从根上优化一下"; "跟狗啃的一样"):
// pages hand-rolled their own containers and spacing, so one page carried two container widths and two left edges,
// a heading column beside three items, a lone card in a three-column grid, blocks glued to the next section, list
// dots above their titles and a second closing button. Composed from these, a page cannot come out that way:
//
//   - Container: the one page container (--container, about 1200px) and its one left edge. The header, the hero and
//     the tool sit in it too.
//   - Section: one section of the page in that container, its heading on top and its parts stacked with the system's
//     spacing (--space-section between sections, --space-group between parts, --space-related inside one), so nothing
//     glues and every gap is the same. Prose keeps the left edge at 72ch; `aside` is the one way to set content
//     beside it, and `band` paints the section's own ground with its content inside its padding.
//   - Points: a list whose markers sit on the first line of their item; four or more items flow into two columns.
//   - Cards: a grid that fills its rows: one card is a full row, four are two by two, never one alone in a row of three.
//   - Closing: the page's one closing section, one line and one action.
//
// The look is the site's: every value is one of its CSS variables (the fallbacks only keep a tree without them
// readable), and the rules sit in the components layer, so the site's own classes and utilities win.

import { Children } from "react";
import type { ReactNode } from "react";

const LAYOUT_CSS = `@layer theme, base, components, utilities;
@layer components {
.ss-container{box-sizing:border-box;width:100%;max-width:var(--container,1200px);margin-inline:auto;padding-inline:var(--gutter,clamp(16px,4vw,32px))}
.ss-section{padding-block:var(--space-section,clamp(56px,8vw,96px))}
.ss-section:not(.ss-band)+.ss-section:not(.ss-band){padding-block-start:0}
.ss-band{background:var(--surface-alt,var(--surface,transparent))}
.ss-section>.ss-container{display:flex;flex-direction:column;gap:var(--space-group,clamp(20px,3vw,32px))}
.ss-head,.ss-flow,.ss-point{display:flex;flex-direction:column;gap:var(--space-related,12px);min-width:0}
.ss-head{max-width:880px}
.ss-head>*,.ss-flow>*,.ss-point>*{margin-block:0}
.ss-flow>p{max-width:72ch}
.ss-body{display:grid;gap:var(--space-group,clamp(20px,3vw,32px))}
.ss-points{list-style:none;margin:0;padding:0;display:grid;gap:var(--space-group,24px)}
.ss-points>li{display:grid;grid-template-columns:1.25em minmax(0,1fr);align-items:baseline}
.ss-points>li::before{content:"\\2022";color:var(--accent,currentColor);font-weight:700}
ol.ss-points{counter-reset:ss-point}
ol.ss-points>li{counter-increment:ss-point;grid-template-columns:1.75em minmax(0,1fr)}
ol.ss-points>li::before{content:counter(ss-point) "."}
.ss-point-title{font-weight:600}
.ss-cards{display:grid;gap:var(--space-group,24px);grid-template-columns:repeat(var(--ss-columns,1),minmax(0,1fr))}
.ss-cards[data-lone]>:last-child{grid-column:1/-1}
.ss-closing-action{display:flex;flex-wrap:wrap;gap:var(--space-related,12px)}
@media (min-width:720px){.ss-points[data-columns="2"]{grid-template-columns:repeat(2,minmax(0,1fr))}}
@media (min-width:900px){.ss-body[data-aside]{grid-template-columns:minmax(0,1.6fr) minmax(0,1fr);align-items:start}}
@media (max-width:719px){.ss-cards{grid-template-columns:minmax(0,1fr)}}
}`;

/** The primitives' stylesheet: React hoists it into the head once, however many primitives the page renders. */
function LayoutStyles() {
  return <style href="shipsite-layout" precedence="default">{LAYOUT_CSS}</style>;
}

const join = (...names: Array<string | false | null | undefined>) => names.filter(Boolean).join(" ");

/** The one page container: the header, the hero, the tool and every section share its width and left edge. */
export function Container({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <>
      <LayoutStyles />
      <div className={join("ss-container", className)}>{children}</div>
    </>
  );
}

export type SectionProps = {
  /** The section's anchor; its heading gets `${id}-title`. */
  id?: string;
  title?: ReactNode;
  /** One or two sentences under the heading. */
  lead?: ReactNode;
  /** Real content beside the prose (a figure, an example, key facts) that holds about as much as the prose does. */
  aside?: ReactNode;
  /** Paint the section's own ground (the system's --surface-alt). */
  band?: boolean;
  /** 2 by default; 1 only for a page whose h1 is the section's heading. */
  level?: 1 | 2 | 3;
  className?: string;
  children?: ReactNode;
};

/** One section of the page: the heading on top, the parts below it, the system's spacing between and around them. */
export function Section({ id, title, lead, aside, band, level = 2, className, children }: SectionProps) {
  const Heading = `h${level}` as "h1" | "h2" | "h3";
  const titleId = id && title ? `${id}-title` : undefined;
  const body = Children.toArray(children);
  return (
    <section id={id} aria-labelledby={titleId} className={join("ss-section", band && "ss-band", className)}>
      <Container>
        {title || lead ? (
          <div className="ss-head">
            {title ? <Heading id={titleId}>{title}</Heading> : null}
            {lead ? <p className="ss-lead lead">{lead}</p> : null}
          </div>
        ) : null}
        {body.length || aside ? (
          <div className="ss-body" data-aside={aside ? "" : undefined}>
            <div className="ss-flow">{body}</div>
            {aside ? <aside className="ss-flow">{aside}</aside> : null}
          </div>
        ) : null}
      </Container>
    </section>
  );
}

export type Point = { title?: ReactNode; text?: ReactNode; key?: string };

/** A list whose markers sit on their item's first line; four or more items flow into two columns. */
export function Points({ items, ordered, className }: { items: readonly Point[]; ordered?: boolean; className?: string }) {
  if (!items.length) return null;
  const List = ordered ? "ol" : "ul";
  return (
    <>
      <LayoutStyles />
      <List className={join("ss-points", className)} data-columns={!ordered && items.length >= 4 ? "2" : "1"}>
        {items.map((item, index) => (
          <li key={item.key ?? index}>
            <div className="ss-point">
              {item.title ? <strong className="ss-point-title">{item.title}</strong> : null}
              {item.text ? <span>{item.text}</span> : null}
            </div>
          </li>
        ))}
      </List>
    </>
  );
}

/** How many columns `count` cards take so a row seldom holds one card alone (one card is a full row; see Cards). */
export function cardColumns(count: number): number {
  if (count <= 3) return Math.max(1, count);
  if (count === 4) return 2;
  for (const columns of [3, 4]) if (count % columns !== 1) return columns;
  return 3;
}

/** A set of cards that fills its rows (one per child; the cards' own look is the site's). */
export function Cards({ children, className }: { children: ReactNode; className?: string }) {
  const cards = Children.toArray(children);
  if (!cards.length) return null;
  const columns = cardColumns(cards.length);
  // A count no column count divides well (13, 25) gives its last card the whole row.
  const lone = cards.length > 1 && cards.length % columns === 1;
  return (
    <>
      <LayoutStyles />
      <div className={join("ss-cards", className)} data-lone={lone ? "" : undefined} style={{ ["--ss-columns" as string]: columns }}>{cards}</div>
    </>
  );
}

/** The page's one closing section: its heading, one line, one action (the site's own button, back to the tool). */
export function Closing({ id, title, line, action, className }: { id?: string; title: ReactNode; line?: ReactNode; action: ReactNode; className?: string }) {
  return (
    <Section id={id} title={title} lead={line} band className={join("ss-closing", className)}>
      <div className="ss-closing-action">{action}</div>
    </Section>
  );
}
