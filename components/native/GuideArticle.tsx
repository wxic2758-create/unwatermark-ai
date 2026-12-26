import type { NativeRouteProps } from './registry';
import { Layout, Section, Questions, renderInlineLinks } from './Layout';
import './guides.css';

const RELATED_GUIDES = [
  {
    href: '/compare/',
    title: 'Compare DeWatermarkNow vs. HitPaw, Fotor, Canva & Photoshop (2026)',
  },
  {
    href: '/guides/browser-manual-repair-vs-cloud-ai-watermark-removal/',
    title: 'Browser Manual Repair vs. Cloud AI Watermark Removal',
  },
  {
    href: '/guides/clean-up-product-photos-and-upscale-for-ecommerce/',
    title: 'Clean Up Product Photos & Upscale for E-Commerce',
  },
  {
    href: '/guides/remove-camera-date-stamps-screenshot-text-and-scan-noise/',
    title: 'Remove Camera Date Stamps, Screenshot Text & Scan Noise',
  },
  {
    href: '/guides/ai-watermark-removal-vs-clone-stamp-and-content-aware-fill/',
    title: 'AI Watermark Removal vs. Clone Stamp & Content-Aware Fill',
  },
];

export default function GuideArticle({ content: c, route }: NativeRouteProps) {
  const otherGuides = RELATED_GUIDES.filter((g) => g.href !== route.path);

  return (
    <Layout c={c} currentPath={route.path} hidePageHeader>
      <article className="guides-shell guide-article">
        <nav className="guide-breadcrumbs" aria-label="Breadcrumb">
          <a href="/">Remove Watermarks</a>
          <span aria-hidden="true">/</span>
          <a href="/guides/">Guides</a>
          <span aria-hidden="true">/</span>
          <span aria-current="page">{route.navLabel || c.h1}</span>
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

        <Questions c={c} heading="Frequently asked questions" />

        <aside className="guide-next-cta" aria-label="Ready to edit your photo">
          <div>
            <h2>Ready to repair your photo?</h2>
            <p>
              Start free in your browser (0 credits, no upload) or unlock one-time Cloud AI packs
              starting at $4.99 with no subscription.
            </p>
          </div>
          <div className="guide-cta-row">
            <a href="/" className="cta-btn">Open Photo Editor</a>
            <a href="/pricing/" className="guide-secondary-btn">View Credit Packs</a>
          </div>
        </aside>

        {otherGuides.length > 0 && (
          <section className="guide-related" aria-label="More guides">
            <h2>More practical guides</h2>
            <div className="guide-related-links">
              <a href="/guides/">← All DeWatermarkNow Guides</a>
              {otherGuides.map((g) => (
                <a key={g.href} href={g.href}>{g.title} →</a>
              ))}
            </div>
          </section>
        )}
      </article>
    </Layout>
  );
}
