import type { NativeRouteProps } from './registry';
import { Layout, Section, Questions, renderInlineLinks } from './Layout';
import './guides.css';

const RELATED_LINKS = [
  {
    href: '/guides/browser-manual-repair-vs-cloud-ai-watermark-removal/',
    title: 'Browser Manual Repair vs. Cloud AI Watermark Removal',
  },
  {
    href: '/guides/ai-watermark-removal-vs-clone-stamp-and-content-aware-fill/',
    title: 'AI Removal vs. Clone Stamp & Content-Aware Fill',
  },
  {
    href: '/guides/remove-camera-date-stamps-screenshot-text-and-scan-noise/',
    title: 'Remove Camera Date Stamps, Screenshot Text & Scan Noise',
  },
  {
    href: '/guides/clean-up-product-photos-and-upscale-for-ecommerce/',
    title: 'Clean Up Product Photos & Upscale for E-Commerce',
  },
];

export default function Compare({ content: c, route }: NativeRouteProps) {
  return (
    <Layout c={c} currentPath={route.path} hidePageHeader>
      <article className="guides-shell guide-article">
        <nav className="guide-breadcrumbs" aria-label="Breadcrumb">
          <a href="/">Remove Watermarks</a>
          <span aria-hidden="true">/</span>
          <span aria-current="page">Compare Tools</span>
        </nav>

        <header className="guide-header">
          {c.eyebrow && <span className="guide-card-eyebrow">{c.eyebrow}</span>}
          <h1>{c.h1}</h1>
          {c.heroText && (
            <div className="guide-answer-box">
              <p>{renderInlineLinks(c.heroText)}</p>
            </div>
          )}
          <div className="guide-cta-row">
            {c.ctas.map((cta, idx) => (
              <a
                key={cta.href + cta.label}
                href={cta.href}
                className={idx === 0 || cta.primary ? 'cta-btn' : 'guide-secondary-btn'}
              >
                {cta.label}
              </a>
            ))}
          </div>
        </header>

        <div className="guide-article-body">
          {c.sections.map((s) => (
            <Section key={s.id} s={s} />
          ))}
        </div>

        <Questions c={c} heading="Comparison FAQ" />

        <aside className="guide-next-cta" aria-label="Try DeWatermarkNow free">
          <div>
            <h2>Test on your own photo in 10 seconds</h2>
            <p>
              Start free in your browser (0 credits, 0 bytes uploaded, original pixel size) or
              unlock one-time Cloud AI packs from $4.99 with no subscription.
            </p>
          </div>
          <div className="guide-cta-row">
            <a href="/" className="cta-btn">Open Free Editor</a>
            <a href="/batch/" className="guide-secondary-btn">Try Batch Review</a>
            <a href="/pricing/" className="guide-secondary-btn">View Pricing</a>
          </div>
        </aside>

        <section className="guide-related" aria-label="Deep-dive guides">
          <h2>Technical benchmarks &amp; workflow guides</h2>
          <div className="guide-related-links">
            <a href="/guides/">All Guides →</a>
            {RELATED_LINKS.map((item) => (
              <a key={item.href} href={item.href}>{item.title} →</a>
            ))}
          </div>
        </section>
      </article>
    </Layout>
  );
}
