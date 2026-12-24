import type { NativeRouteProps } from './registry';
import { Layout, Section, Questions, renderInlineLinks } from './Layout';
import './guides.css';

const GUIDE_CARDS = [
  {
    href: '/guides/browser-manual-repair-vs-cloud-ai-watermark-removal/',
    eyebrow: 'Technical Comparison',
    title: 'Browser Manual Repair vs. Cloud AI Watermark Removal',
    summary:
      'Compare 0-credit on-device brush repair against Cloud AI Standard (1 credit) and Pro HD with 2× upscale (3 credits) across texture fidelity, pixel resolution, turnaround time, and privacy.',
    meta: '0 cr vs. 1 cr vs. 3 cr · Benchmark table included',
  },
  {
    href: '/guides/clean-up-product-photos-and-upscale-for-ecommerce/',
    eyebrow: 'E-Commerce Workflow',
    title: 'Clean Up Product Photos & Upscale for E-Commerce',
    summary:
      'Clean white-backdrop and lifestyle product shots, hit 1600–2048 px Amazon, Shopify, and Etsy hover-zoom minimums, and run local batch QA with single-ZIP export.',
    meta: 'Marketplace pixel specs · 4-step batch checklist',
  },
];

export default function Guides({ content: c, route }: NativeRouteProps) {
  const tableSections = c.sections.filter((s) => s.id !== 'featured-guides');

  return (
    <Layout c={c} currentPath={route.path} hidePageHeader>
      <div className="guides-shell">
        <nav className="guide-breadcrumbs" aria-label="Breadcrumb">
          <a href="/">Remove Watermarks</a>
          <span aria-hidden="true">/</span>
          <span aria-current="page">Guides</span>
        </nav>

        <header className="guide-header">
          <h1>{c.h1}</h1>
          {c.heroText && <p className="guide-answer-lead">{renderInlineLinks(c.heroText)}</p>}
          <div className="guide-cta-row">
            <a href="/" className="cta-btn">Open Free Manual Editor</a>
            <a href="/pricing/" className="guide-secondary-btn">Compare Credit Packs</a>
          </div>
        </header>

        <section className="content-section guides-hub-section" aria-label="Practical guides">
          <div className="section-head">
            <h2>In-depth practical guides</h2>
            <p className="section-lead">
              Quantitative mode comparisons, exact credit math, and repeatable photo-review checklists.
            </p>
          </div>
          <div className="guides-card-grid">
            {GUIDE_CARDS.map((card) => (
              <article key={card.href} className="guide-index-card">
                <span className="guide-card-eyebrow">{card.eyebrow}</span>
                <h3>
                  <a href={card.href}>{card.title}</a>
                </h3>
                <p>{card.summary}</p>
                <div className="guide-card-foot">
                  <span className="guide-card-meta">{card.meta}</span>
                  <a href={card.href} className="guide-card-link">Read guide →</a>
                </div>
              </article>
            ))}
          </div>
        </section>

        {tableSections.map((s) => (
          <Section key={s.id} s={s} />
        ))}

        <Questions c={c} heading="Guide questions" />
      </div>
    </Layout>
  );
}
