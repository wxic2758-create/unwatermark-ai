'use client';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { useAccount } from '../AccountArea';
import type { NativeRouteProps } from './registry';
import { trackEvent, conversionHeaders } from '../../lib/analytics';
import { type UiStrings, formatMessage, formatNumber } from '../../lib/ui-strings';
import { Layout, Section, Questions } from './Layout';
import './pricing.css';

type PackCard = {
  id: 'starter' | 'value' | 'pro';
  name: string;
  fit: string;
  price: string;
  priceUsd: number;
  credits: number;
  unitPrice: string;
  standardCount: number;
  recommended?: boolean;
};

type PayMode = 'test' | 'prod';

type SignInPrompt = {
  packName: string;
  price: string;
  credits: number;
  packId: PackCard['id'];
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
  },
  {
    id: 'value',
    name: 'Value',
    fit: 'Creators & online sellers',
    price: '$9.99',
    priceUsd: 9.99,
    credits: 150,
    unitPrice: '$0.067 / credit',
    standardCount: 150,
    recommended: true,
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
  },
];

const BUY_INTENT = 'dwn-pending-pack';

export default function Pricing({ content: c, route, config, t }: NativeRouteProps & { t: UiStrings }) {
  const account = useAccount();
  const shown = useRef(new Set<string>());
  useEffect(() => {
    if (!('IntersectionObserver' in window)) return;
    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) {
        const pack = entry.target.getAttribute('data-pack');
        if (!entry.isIntersecting || !pack || shown.current.has(pack) || !Object.keys(conversionHeaders()).length) continue;
        shown.current.add(pack);
        trackEvent('paywall_shown', { pack });
      }
    });
    function observe() {
      observer.disconnect();
      document.querySelectorAll('article[data-pack]').forEach(el => observer.observe(el));
    }
    observe();
    window.addEventListener('dwn-analytics-status', observe);
    return () => { observer.disconnect(); window.removeEventListener('dwn-analytics-status', observe); };
  }, []);
  const [checkoutReady, setCheckoutReady] = useState<boolean | null>(null);
  const notice = useRef<HTMLDivElement>(null);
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
      .then((data: { keysBound?: boolean; ready?: boolean; mode?: string } | null) => {
        if (!active) return;
        setCheckoutReady(Boolean(data?.keysBound && data.ready));
        if (data?.mode === 'prod' || data?.mode === 'test') {
          setPayMode(data.mode);
        }
      })
      .catch(() => { if (active) setCheckoutReady(false); });
    const reset = () => setLoadingPackId(null);
    window.addEventListener('pageshow', reset);
    return () => {
      window.removeEventListener('pageshow', reset);
      active = false;
    };
  }, []);

  useEffect(() => {
    if (signInPrompt || checkoutError) notice.current?.scrollIntoView({ block: 'nearest' });
  }, [signInPrompt, checkoutError]);

  const continueCheckout = useEffectEvent((pack: PackCard) => { void handleBuyPack(pack, true); });
  useEffect(() => {
    if (account.status === 'loading' || checkoutReady === null) return;
    const url = new URL(window.location.href);
    if (!url.searchParams.has('buy')) return;
    const selected = CREDIT_PACKS.find(p => p.id === url.searchParams.get('buy'));
    url.searchParams.delete('buy');
    window.history.replaceState(window.history.state, '', url);
    // Resume only an explicit sign-in from this tab. A shared link cannot start an order.
    let intent: string | null = null;
    try {
      intent = sessionStorage.getItem(BUY_INTENT);
      sessionStorage.removeItem(BUY_INTENT);
    } catch { /* Storage disabled. The customer can still use the Buy button. */ }
    if (!selected || intent !== selected.id) return;
    if (account.status !== 'signed-in') {
      setCheckoutError('Sign-in was not completed. Please sign in again to buy your pack.');
    } else if (checkoutReady) {
      continueCheckout(selected);
    }
  }, [account.status, checkoutReady]);

  async function handleBuyPack(pack: PackCard, resumed = false) {
    if (loadingPackId) return;
    setCheckoutError(null);
    setSignInPrompt(null);
    if (!resumed) trackEvent('cta_click', { pack: pack.id });

    if (account.status === 'signed-out') {
      if (!account.signInReady) {
        setCheckoutError('Google sign-in is temporarily unavailable. Please try again later.');
        return;
      }
      setSignInPrompt({
        packName: pack.name,
        price: pack.price,
        credits: pack.credits,
        packId: pack.id,
      });
      return;
    }

    trackEvent('checkout', { pack: pack.id, credits: pack.credits, priceUsd: pack.priceUsd });
    setLoadingPackId(pack.id);
    try {
      const res = await fetch('/api/pay/checkout', {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          ...conversionHeaders(),
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({ packId: pack.id }),
      });

      const data = (await res.json().catch(() => null)) as {
        checkoutUrl?: string;
        error?: string;
      } | null;

      if (res.status === 401 || data?.error === 'sign_in_required') {
        setLoadingPackId(null);
        setSignInPrompt({
          packName: pack.name,
          price: pack.price,
          credits: pack.credits,
          packId: pack.id,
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
              </div>

              {signInPrompt && (
                <div
                  ref={notice}
                  className="pricing-callout pricing-signin-callout"
                  role="region"
                  aria-label="Sign in to continue to checkout"
                  data-pricing-signin-prompt=""
                >
                  <div className="pricing-callout-copy">
                    <strong>Sign in with Google to buy {signInPrompt.packName}</strong>
                    <p>
                      Sign in first so your {signInPrompt.credits} credits ({signInPrompt.price}) are
                      added to your account. After sign-in, you’ll continue to Waffo checkout.
                    </p>
                  </div>
                  <div className="pricing-callout-actions">
                    <a
                      href={`/api/auth/google/start?returnTo=${encodeURIComponent('/pricing/?buy=' + signInPrompt.packId)}`}
                      onClick={() => {
                        try { sessionStorage.setItem(BUY_INTENT, signInPrompt.packId); } catch { /* optional */ }
                      }}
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
                <div ref={notice} className="pricing-callout pricing-error-callout" role="alert">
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
                    <p className="plan-fit">Manual photo repair</p>
                  </div>

                  <div className="plan-rate">
                    <strong className="charge">$0</strong>
                    <div className="pack-credits-row">
                      <span className="pack-credits">0 credits per repair</span>
                    </div>
                    <div className="pack-unit">Runs in your browser</div>
                  </div>

                  <ul className="plan-features">
                    <li>Manual repair in your browser (0 credits)</li>
                    <li>Eligible accounts receive 3 AI credits on first Google sign-in</li>
                    <li>Brush, eraser, rectangle, undo/redo &amp; before/after compare</li>
                    <li>Single-photo PNG, JPEG &amp; WebP export</li>
                  </ul>

                  <a className="plan-cta plan-cta-secondary" href={primaryCta.href}>
                    {primaryCta.label}
                  </a>
                </article>

                {CREDIT_PACKS.map((pack) => {
                  const isLoading = loadingPackId === pack.id;
                  const isDisabled = Boolean(loadingPackId) || account.status === 'loading';
                  return (
                    <article
                      key={pack.id}
                      className={`plan-card ${pack.recommended ? 'is-recommended' : ''}`}
                      data-pack={pack.id}
                    >
                      <div className="plan-card-top">
                        <div className="plan-title-row">
                          <h3>{pack.name}</h3>
                          {pack.recommended && (
                            <span className="plan-badge badge-recommended">{t.pricingRecommended}</span>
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
                        <li>{formatMessage(t.pricingStandardRemovals, { count: formatNumber(pack.standardCount, config.language) })}</li>
                        <li>{t.pricingAllModes}</li>
                        <li>Credits never expire · no recurring subscription</li>
                        <li>Credits automatically restored if an AI job fails on our side</li>
                      </ul>

                      {checkoutReady ? (
                        <button
                          type="button"
                          className={`plan-cta ${pack.recommended ? 'plan-cta-primary' : 'plan-cta-dark'}`}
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
                          className={`plan-cta plan-cta-soon ${pack.recommended ? 'is-recommended-soon' : ''}`}
                          disabled={checkoutReady === null}
                          onClick={() => window.location.reload()}
                        >
                          {checkoutReady === null ? 'Checking checkout…' : 'Checkout unavailable · Retry'}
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

              <p className="pricing-currency-note">{t.pricingCurrencyNote}</p>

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
