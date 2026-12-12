import type { ReactNode } from 'react';
import type { PageContent, PageSection } from '../../lib/content';
import { AccountArea } from '../AccountArea';
import { AnalyticsTracker } from '../AnalyticsTracker';
import './layout.css';
import './studio.css';
import './finishing.css';

export function renderInlineLinks(text: string) {
  return text.split(/(\[[^\]]+\]\([^)]+\))/g).map((segment, i) => {
    const match = segment.match(/^\[([^\]]+)\]\(([^)]+)\)$/);
    return match ? (
      <a key={i} href={match[2]}>
        {match[1]}
      </a>
    ) : (
      segment
    );
  });
}

export function BrandLogo({ size = 28 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      fill="none"
      className="brand-logo"
      aria-hidden="true"
    >
      <rect width="64" height="64" rx="16" fill="#0F5A4A" />
      <rect x="13" y="15" width="38" height="34" rx="7" stroke="#FFFFFF" strokeWidth="3.2" />
      <path
        d="M18 42l9-10 7 7 6-6 6 9"
        stroke="#FFFFFF"
        strokeWidth="3"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx="24.5" cy="24.5" r="3" fill="#7DE2C6" />
      <path
        d="M47 10l2.1 5.4L54.5 17.5l-5.4 2.1L47 25l-2.1-5.4-5.4-2.1 5.4-2.1L47 10z"
        fill="#7DE2C6"
      />
    </svg>
  );
}

function normalizePath(path?: string): string {
  if (!path || path === '/') return '/';
  const clean = path.replace(/\/+$/, '');
  return clean || '/';
}

const NAV_ITEMS = [
  { label: 'How it works', href: '/#repair-and-save' },
  { label: 'Examples', href: '/#watermark-types' },
  { label: 'Batch', href: '/#batch' },
  { label: 'Pricing', href: '/pricing/' },
  { label: 'Support', href: '/contact/' },
];

export function Layout({
  c,
  currentPath = '/',
  hidePageHeader = false,
  wide = false,
  children,
}: {
  c: PageContent;
  currentPath?: string;
  hidePageHeader?: boolean;
  wide?: boolean;
  children: ReactNode;
}) {
  const active = normalizePath(currentPath);

  return (
    <div className={`repair-site ${wide ? 'is-wide' : ''}`}>
      <a href="#main" className="skip">
        Skip to content
      </a>

      <header className="site-header">
        <div className="site-header-inner">
          <a href="/" className="brand" aria-label="DeWatermarkNow home">
            <BrandLogo size={34} />
            <span className="brand-wordmark">DeWatermarkNow</span>
          </a>
          <div className="header-actions">
            <nav aria-label="Primary navigation">
              {NAV_ITEMS.map((item) => {
                const isCurrent = normalizePath(item.href) === active;
                return (
                  <a
                    key={item.href}
                    href={active === '/' && item.href.includes('#') ? item.href.slice(1) : item.href}
                    className={`nav-link ${item.href.includes("#") ? "nav-section" : ""} ${isCurrent ? 'is-current' : ''}`}
                    aria-current={isCurrent ? 'page' : undefined}
                  >
                    {item.label}
                  </a>
                );
              })}
            </nav>
            <AccountArea billingModel="credits" />
          </div>
        </div>
      </header>

      <main id="main" className="site-main">
        {!hidePageHeader && (
          <div className="page-intro">
            <h1>{c.h1}</h1>
            {c.heroText && <p className="lede">{renderInlineLinks(c.heroText)}</p>}
          </div>
        )}
        {children}
      </main>

      <footer className="site-footer">
        <div className="site-footer-inner">
          <div className="footer-brand-col">
            <a href="/" className="brand footer-brand">
              <BrandLogo size={26} />
              <span className="brand-wordmark">DeWatermarkNow</span>
            </a>
            <p className="footer-tagline">
              Remove text, logos and dates from photos you own or have permission to edit.
            </p>
          </div>
          <div className="footer-links-grid">
            <div className="footer-col">
              <span className="footer-col-title">Product</span>
              <a href="/">Remove Watermarks</a>
              <a href="/#watermark-types">Watermark examples</a>
              <a href="/#examples-and-limits">Before and after</a>
              <a href="/#batch">Batch review</a>
              <a href="/pricing/">Pricing</a>
            </div>
            <div className="footer-col">
              <span className="footer-col-title">Support</span>
              <a href="/about/">About</a>
              <a href="/contact/">Contact Support</a>
              <a href="mailto:hello@dewatermarknow.com" style={{ overflowWrap: 'anywhere' }}>hello@dewatermarknow.com</a>
            </div>
            <div className="footer-col">
              <span className="footer-col-title">Legal</span>
              <a href="/privacy/">Privacy Policy</a>
              <a href="/terms/">Terms of Service</a>
              <a href="/refunds/">Refunds</a>
            </div>
            <AnalyticsTracker />
          </div>
        </div>
        <div className="site-footer-bottom">
          <span>DeWatermarkNow · dewatermarknow.com</span>
          <span>Photo watermark remover</span>
        </div>
      </footer>
    </div>
  );
}

export function Section({ s }: { s: PageSection }) {
  const hasSteps = Boolean(s.steps?.length);
  const items = s.items ?? s.steps;

  return (
    <section
      id={s.id === 'tool' ? 'using-the-editor' : s.id}
      className={`content-section section-${s.id}`}
    >
      <div className="section-head">
        <h2>{s.title}</h2>
        {s.body && <p className="section-lead">{renderInlineLinks(s.body)}</p>}
      </div>

      {items && items.length > 0 && (
        <div className={hasSteps ? 'steps-grid' : 'feature-cards-grid'}>
          {items.map((item, index) => (
            <div key={item.title} className={hasSteps ? 'step-card' : 'feature-card'}>
              {hasSteps && (
                <span className="step-number" aria-hidden="true">
                  {String(index + 1).padStart(2, '0')}
                </span>
              )}
              <h3>{item.title}</h3>
              <p>{renderInlineLinks(item.body)}</p>
            </div>
          ))}
        </div>
      )}

      {s.table && (
        <div className="tablewrap">
          <table>
            <caption>{s.table.caption}</caption>
            <thead>
              <tr>
                {s.table.columns.map((col) => (
                  <th key={col}>{col}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {s.table.rows.map((row, rowIdx) => (
                <tr key={rowIdx}>
                  {row.cells.map((cell, cellIdx) => (
                    <td key={cellIdx}>{renderInlineLinks(cell)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

export function Questions({ c, heading }: { c: PageContent; heading?: string }) {
  if (!c.faq || c.faq.length === 0) return null;
  return (
    <section className="content-section faq-section" id="questions">
      {heading && (
        <div className="section-head">
          <h2>{heading}</h2>
        </div>
      )}
      <div className="faq-list">
        {c.faq.map((q) => (
          <details key={q.question} className="faq-item">
            <summary className="faq-summary">
              <span>{q.question}</span>
              <span className="faq-toggle" aria-hidden="true" />
            </summary>
            <div className="faq-answer">
              <p>{renderInlineLinks(q.answer)}</p>
            </div>
          </details>
        ))}
      </div>
    </section>
  );
}
