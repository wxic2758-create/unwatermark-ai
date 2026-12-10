'use client';
import { useEffect, useState } from 'react';
import type { NativeRouteProps } from './registry';
import { trackEvent } from '../../lib/analytics';
import { Layout, Section, Questions } from './Layout';
import './pricing.css';

type PackCard = {
  id: string;
  name: string;
  badge?: string;
  fit: string;
  price: string;
  priceUsd: number;
  credits: number;
  unitPrice: string;
  standardCount: number;
  proHdCount: number;
  popular?: boolean;
};

const CREDIT_PACKS: PackCard[] = [
  {
    id: 'starter',
    name: 'Starter',
    fit: 'Occasional AI cleanups & upscales',
    price: '$4.99',
    priceUsd: 4.99,
    credits: 50,
    unitPrice: '$0.10 / credit',
    standardCount: 50,
    proHdCount: 16,
  },
  {
    id: 'value',
    name: 'Value',
    badge: 'Most popular',
    fit: 'Creators & online sellers',
    price: '$9.99',
    priceUsd: 9.99,
    credits: 150,
    unitPrice: '$0.067 / credit',
    standardCount: 150,
    proHdCount: 50,
    popular: true,
  },
  {
    id: 'pro',
    name: 'Pro Pack',
    fit: 'High-volume photo workflows',
    price: '$24.99',
    priceUsd: 24.99,
    credits: 500,
    unitPrice: '$0.05 / credit',
    standardCount: 500,
    proHdCount: 166,
  },
];

export default function Pricing({ content: c, route }: NativeRouteProps) {
  const [checkoutReady, setCheckoutReady] = useState(false);

  useEffect(() => {
    let active = true;
    fetch('/api/pay/status', {
      credentials: 'same-origin',
      headers: { accept: 'application/json' },
      cache: 'no-store',
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { keysBound?: boolean } | null) => {
        if (active && data?.keysBound) {
          setCheckoutReady(true);
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  const primaryCta = c.ctas[0] ?? { href: '/', label: 'Open the editor' };

  return (
    <Layout c={c} currentPath={route.path}>
      <div className="pricing-sheet">
        {c.sections.map((s) =>
          s.id !== 'plans' ? (
            <div key={s.id}>
              <Section s={s} />
              {s.id === 'faq' && <Questions c={c} />}
            </div>
          ) : (
            <section key={s.id} id="plans" className="content-section pricing-plans-section">
              <div className="plan-heading">
                <div>
                  <h2>{s.title}</h2>
                  <p className="section-lead">{s.body}</p>
                </div>
                <div className="credit-rules-pill" aria-label="Credit usage rates">
                  <span>
                    Local Manual: <strong>0 credits</strong>
                  </span>
                  <span>
                    Standard AI: <strong>1 credit</strong>
                  </span>
                  <span>
                    Pro HD: <strong>3 credits</strong>
                  </span>
                  <span>
                    HD Upscale: <strong>1 credit</strong>
                  </span>
                </div>
              </div>

              <div className="pricing-grid" data-credit-packs="">
                <article className="plan-card" data-pack="free">
                  <div className="plan-card-top">
                    <div className="plan-title-row">
                      <h3>Free</h3>
                      <span className="plan-badge">No account required</span>
                    </div>
                    <p className="plan-fit">Unlimited local mode + 3 free AI credits</p>
                  </div>

                  <div className="plan-rate">
                    <strong className="charge">$0</strong>
                    <div className="pack-credits-row">
                      <span className="pack-credits">Unlimited local + 3 AI</span>
                    </div>
                    <div className="pack-unit">Forever free on your device</div>
                  </div>

                  <ul className="plan-features">
                    <li>Unlimited Local Manual Mode (0 credits, zero uploads)</li>
                    <li>Sign in with Google to receive 3 free AI credits</li>
                    <li>Brush, eraser, rectangle, undo/redo &amp; before/after compare</li>
                    <li>Full-resolution PNG, JPEG &amp; WebP export</li>
                  </ul>

                  <a className="plan-cta plan-cta-secondary" href={primaryCta.href}>
                    {primaryCta.label}
                  </a>
                </article>

                {CREDIT_PACKS.map((pack) => (
                  <article
                    key={pack.id}
                    className={`plan-card ${pack.popular ? 'is-popular' : ''}`}
                    data-pack={pack.id}
                  >
                    <div className="plan-card-top">
                      <div className="plan-title-row">
                        <h3>{pack.name}</h3>
                        {pack.badge && (
                          <span className="plan-badge badge-popular">{pack.badge}</span>
                        )}
                      </div>
                      <p className="plan-fit">{pack.fit}</p>
                    </div>

                    <div className="plan-rate">
                      <strong className="charge">{pack.price}</strong>
                      <div className="pack-credits-row">
                        <span className="pack-credits">{pack.credits} credits</span>
                      </div>
                      <div className="pack-unit">One-time · {pack.unitPrice}</div>
                    </div>

                    <ul className="plan-features">
                      <li>
                        Up to {pack.standardCount} Standard AI removals or HD upscales
                      </li>
                      <li>Up to {pack.proHdCount} Pro HD (remove + true HD upscale) runs</li>
                      <li>Credits never expire · no recurring subscription</li>
                      <li>Automatic credit refund if an AI job fails</li>
                    </ul>

                    {checkoutReady ? (
                      <a
                        className={`plan-cta ${pack.popular ? 'plan-cta-primary' : 'plan-cta-dark'}`}
                        href={`/api/pay/checkout?pack=${encodeURIComponent(pack.id)}`}
                        data-product={pack.id}
                        onClick={() => {
                          trackEvent('upgrade_click', {
                            source: 'pricing_page',
                            pack: pack.id,
                          });
                          trackEvent('checkout', {
                            pack: pack.id,
                            credits: pack.credits,
                            priceUsd: pack.priceUsd,
                          });
                        }}
                      >
                        Buy {pack.name} — {pack.price}
                      </a>
                    ) : (
                      <button
                        type="button"
                        className={`plan-cta plan-cta-soon ${pack.popular ? 'is-popular-soon' : ''}`}
                        onClick={() => {
                          trackEvent('upgrade_click', {
                            source: 'pricing_coming_soon',
                            pack: pack.id,
                          });
                          window.location.href = '/contact/';
                        }}
                      >
                        Checkout coming soon · Request pack
                      </button>
                    )}
                  </article>
                ))}
              </div>
            </section>
          ),
        )}
      </div>
    </Layout>
  );
}
