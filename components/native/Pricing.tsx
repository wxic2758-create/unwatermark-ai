'use client';
import { useEffect, useState } from 'react';
import { useAccount } from '../AccountArea';
import type { NativeRouteProps } from './registry';
import { trackEvent } from '../../lib/analytics';
import { Layout, Section, Questions } from './Layout';
import './pricing.css';

type PackCard = {
  id: 'starter' | 'value' | 'pro';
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

type PayMode = 'test' | 'prod';

type SignInPrompt = {
  packName: string;
  price: string;
  credits: number;
  loginUrl: string;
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

const DEFAULT_LOGIN_URL = '/api/auth/google/start?returnTo=%2Fpricing%2F';

export default function Pricing({ content: c, route }: NativeRouteProps) {
  const account = useAccount();
  const [checkoutReady, setCheckoutReady] = useState(false);
  const [payMode, setPayMode] = useState<PayMode | null>(null);
  const [loadingPackId, setLoadingPackId] = useState<string | null>(null);
  const [signInPrompt, setSignInPrompt] = useState<SignInPrompt | null>(null);
  const [checkoutError, setCheckoutError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    fetch('/api/pay/status', {
      credentials: 'same-origin',
      headers: { accept: 'application/json' },
      cache: 'no-store',
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { keysBound?: boolean; mode?: string } | null) => {
        if (!active || !data) return;
        if (data.keysBound) {
          setCheckoutReady(true);
        }
        if (data.mode === 'prod' || data.mode === 'test') {
          setPayMode(data.mode);
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (account.status === 'signed-in') {
      setSignInPrompt(null);
    }
  }, [account.status]);

  async function handleBuyPack(pack: PackCard) {
    if (loadingPackId) return;
    setCheckoutError(null);
    setSignInPrompt(null);

    trackEvent('upgrade_click', {
      source: 'pricing_page',
      pack: pack.id,
    });
    trackEvent('checkout', {
      pack: pack.id,
      credits: pack.credits,
      priceUsd: pack.priceUsd,
    });

    if (account.status === 'signed-out') {
      if (!account.signInReady) {
        setCheckoutError('Google sign-in is temporarily unavailable. Please try again later.');
        return;
      }
      setSignInPrompt({
        packName: pack.name,
        price: pack.price,
        credits: pack.credits,
        loginUrl: DEFAULT_LOGIN_URL,
      });
      return;
    }

    setLoadingPackId(pack.id);
    try {
      const res = await fetch('/api/pay/checkout', {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({ packId: pack.id }),
      });

      const data = (await res.json().catch(() => null)) as {
        checkoutUrl?: string;
        error?: string;
        loginUrl?: string;
      } | null;

      if (res.status === 401 || data?.error === 'sign_in_required') {
        setLoadingPackId(null);
        setSignInPrompt({
          packName: pack.name,
          price: pack.price,
          credits: pack.credits,
          loginUrl:
            typeof data?.loginUrl === 'string' && data.loginUrl.startsWith('/')
              ? data.loginUrl
              : DEFAULT_LOGIN_URL,
        });
        return;
      }

      if (!res.ok || typeof data?.checkoutUrl !== 'string' || !data.checkoutUrl.startsWith('https://')) {
        setLoadingPackId(null);
        setCheckoutError('Could not start checkout right now. Please try again in a moment.');
        return;
      }

      // Direct same-tab redirect per Waffo checkout guidelines (never async window.open)
      window.location.href = data.checkoutUrl;
    } catch {
      setLoadingPackId(null);
      setCheckoutError('Network error while starting checkout. Please check your connection and try again.');
    }
  }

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

              {signInPrompt && (
                <div
                  className="pricing-callout pricing-signin-callout"
                  role="region"
                  aria-label="Sign in to continue to checkout"
                  data-pricing-signin-prompt=""
                >
                  <div className="pricing-callout-copy">
                    <strong>Sign in with Google to buy {signInPrompt.packName}</strong>
                    <p>
                      Sign in first so your {signInPrompt.credits} credits ({signInPrompt.price}) are
                      added directly to your account. You will return right back to this page after
                      signing in.
                    </p>
                  </div>
                  <div className="pricing-callout-actions">
                    <a
                      href={signInPrompt.loginUrl}
                      className="pricing-callout-btn"
                      data-pricing-google-signin=""
                    >
                      Sign in with Google
                    </a>
                    <button
                      type="button"
                      className="pricing-callout-dismiss"
                      onClick={() => setSignInPrompt(null)}
                    >
                      Dismiss
                    </button>
                  </div>
                </div>
              )}

              {checkoutError && (
                <div className="pricing-callout pricing-error-callout" role="alert">
                  <div className="pricing-callout-copy">
                    <strong>Checkout unavailable</strong>
                    <p>{checkoutError}</p>
                  </div>
                  <button
                    type="button"
                    className="pricing-callout-dismiss"
                    onClick={() => setCheckoutError(null)}
                  >
                    Dismiss
                  </button>
                </div>
              )}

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

                {CREDIT_PACKS.map((pack) => {
                  const isLoading = loadingPackId === pack.id;
                  const isDisabled = Boolean(loadingPackId);
                  return (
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
                        <li>Credits automatically restored if an AI job fails on our side</li>
                      </ul>

                      {checkoutReady ? (
                        <button
                          type="button"
                          className={`plan-cta ${pack.popular ? 'plan-cta-primary' : 'plan-cta-dark'}`}
                          data-product={pack.id}
                          data-checkout-ready="true"
                          disabled={isDisabled}
                          onClick={() => void handleBuyPack(pack)}
                        >
                          {isLoading
                            ? 'Opening checkout…'
                            : `Buy ${pack.name} — ${pack.price}`}
                        </button>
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
                  );
                })}
              </div>

              <div className="pricing-trust-strip" role="note" aria-label="Purchase and refund information">
                <span>Credits never expire</span>
                <span className="trust-sep" aria-hidden="true">·</span>
                <span>Credits restored on failed AI runs</span>
                <span className="trust-sep" aria-hidden="true">·</span>
                <a href="/refunds/">Fully unused paid packs refundable within 7 days</a>
              </div>

              {checkoutReady && payMode === 'test' && (
                <p className="pricing-test-mode-note" data-pay-test-mode="true">
                  Sandbox test mode is currently active — checkout uses Waffo test cards and no real
                  payment is charged.
                </p>
              )}
            </section>
          ),
        )}
      </div>
    </Layout>
  );
}
