'use client';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { accountNow, refreshAccount, useAccount } from '../AccountArea';
import type { NativeRouteProps } from './registry';
import { trackEvent, conversionHeaders } from '../../lib/analytics';
import { type UiStrings, formatMessage, formatNumber } from '../../lib/ui-strings';
import { Layout, Section, Questions, renderInlineLinks } from './Layout';
import { StudioIcon } from './StudioIcon';
import './pricing.css';

type PackId = 'starter' | 'value' | 'pro';

type PackCard = {
  id: PackId;
  name: string;
  ctaLabel: string;
  fit: string;
  price: string;
  priceUsd: number;
  credits: number;
  unitPrice: string;
  standardCount: number;
  recommended?: boolean;
};

type PayMode = 'test' | 'prod';

const CREDIT_PACKS: PackCard[] = [
  {
    id: 'starter',
    name: 'Starter',
    ctaLabel: 'Get Starter — $4.99 →',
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
    ctaLabel: 'Get Value Pack — $9.99 →',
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
    ctaLabel: 'Get Pro Pack — $24.99 →',
    fit: 'High-volume photo workflows',
    price: '$24.99',
    priceUsd: 24.99,
    credits: 500,
    unitPrice: '$0.05 / credit',
    standardCount: 500,
  },
];

const ALLOWED_PACK_IDS = new Set<PackId>(['starter', 'value', 'pro']);
const OAUTH_ATTEMPT_KEY = 'dwn-autocheckout-oauth';

function parseAutoCheckoutPack(search: string): { hasParam: boolean; pack: PackCard | null } {
  const params = new URLSearchParams(search);
  const hasParam = params.has('autocheckout') || params.has('buy');
  if (!hasParam) return { hasParam: false, pack: null };
  const raw = (params.get('autocheckout') ?? params.get('buy') ?? '').trim();
  if (!ALLOWED_PACK_IDS.has(raw as PackId)) return { hasParam: true, pack: null };
  return { hasParam: true, pack: CREDIT_PACKS.find((p) => p.id === raw) ?? null };
}

function cleanAutoCheckoutUrl() {
  const url = new URL(window.location.href);
  if (!url.searchParams.has('autocheckout') && !url.searchParams.has('buy')) return;
  url.searchParams.delete('autocheckout');
  url.searchParams.delete('buy');
  window.history.replaceState(window.history.state, '', url.toString());
}

export default function Pricing({ content: c, route, config, t }: NativeRouteProps & { t: UiStrings }) {
  const account = useAccount();
  const shown = useRef(new Set<string>());
  const autoCheckoutHandledRef = useRef(false);
  const notice = useRef<HTMLDivElement>(null);

  // Render ready checkout CTAs immediately in SSR & first paint; degrade only
  // when /api/pay/status explicitly reports checkout unavailable.
  const [checkoutState, setCheckoutState] = useState<'ready' | 'unavailable'>('ready');
  const [payMode, setPayMode] = useState<PayMode | null>(null);
  const [loadingPackId, setLoadingPackId] = useState<PackId | null>(null);
  const [checkoutError, setCheckoutError] = useState<string | null>(null);
  const [checkoutNotice, setCheckoutNotice] = useState<string | null>(null);

  useEffect(() => {
    if (!('IntersectionObserver' in window)) return;
    const observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        const pack = entry.target.getAttribute('data-pack');
        if (!entry.isIntersecting || !pack || shown.current.has(pack) || !Object.keys(conversionHeaders()).length) continue;
        shown.current.add(pack);
        trackEvent('paywall_shown', { pack });
      }
    });
    function observe() {
      observer.disconnect();
      document.querySelectorAll('article[data-pack]').forEach((el) => observer.observe(el));
    }
    observe();
    window.addEventListener('dwn-analytics-status', observe);
    return () => {
      observer.disconnect();
      window.removeEventListener('dwn-analytics-status', observe);
    };
  }, []);

  useEffect(() => {
    let active = true;
    fetch('/api/pay/status', {
      credentials: 'same-origin',
      headers: { accept: 'application/json' },
      cache: 'no-store',
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { keysBound?: boolean; ready?: boolean; mode?: string } | null) => {
        if (!active || !data) return;
        if (data.keysBound === false || data.ready === false) {
          setCheckoutState('unavailable');
        } else if (data.keysBound && data.ready) {
          setCheckoutState('ready');
        }
        if (data.mode === 'prod' || data.mode === 'test') {
          setPayMode(data.mode);
        }
      })
      .catch(() => {
        /* Keep optimistic ready state on transient status-check failure. */
      });
    const reset = () => setLoadingPackId(null);
    window.addEventListener('pageshow', reset);
    return () => {
      window.removeEventListener('pageshow', reset);
      active = false;
    };
  }, []);

  useEffect(() => {
    if (checkoutError || checkoutNotice) notice.current?.scrollIntoView({ block: 'nearest' });
  }, [checkoutError, checkoutNotice]);

  function startGoogleOAuthForPack(pack: PackCard) {
    try {
      sessionStorage.setItem(OAUTH_ATTEMPT_KEY, pack.id);
    } catch {
      /* optional */
    }
    setLoadingPackId(pack.id);
    const returnTo = `/pricing/?autocheckout=${encodeURIComponent(pack.id)}`;
    window.location.href = `/api/auth/google/start?returnTo=${encodeURIComponent(returnTo)}`;
  }

  const continueCheckout = useEffectEvent((pack: PackCard) => {
    void handleBuyPack(pack, true);
  });

  useEffect(() => {
    if (autoCheckoutHandledRef.current) return;
    const { hasParam, pack } = parseAutoCheckoutPack(window.location.search);
    if (!hasParam) return;
    if (!pack) {
      autoCheckoutHandledRef.current = true;
      cleanAutoCheckoutUrl();
      return;
    }
    if (account.status === 'loading') return;

    autoCheckoutHandledRef.current = true;
    cleanAutoCheckoutUrl();

    if (account.status === 'signed-in') {
      try {
        sessionStorage.removeItem(OAUTH_ATTEMPT_KEY);
      } catch {
        /* optional */
      }
      if (checkoutState === 'unavailable') {
        setCheckoutError('Checkout is temporarily unavailable. Please try again in a moment.');
      } else {
        continueCheckout(pack);
      }
      return;
    }

    // Signed out after returning from Google OAuth or arriving from an external link.
    let oauthAttempted: string | null = null;
    try {
      oauthAttempted = sessionStorage.getItem(OAUTH_ATTEMPT_KEY);
      sessionStorage.removeItem(OAUTH_ATTEMPT_KEY);
    } catch {
      /* optional */
    }
    if (oauthAttempted) {
      setCheckoutNotice('Sign-in was not completed. Click any credit pack button when you are ready to continue to checkout.');
      return;
    }
    if (account.signInReady) {
      startGoogleOAuthForPack(pack);
    } else {
      setCheckoutError('Google sign-in is temporarily unavailable. Please try again later.');
    }
  }, [account.status, account.status === 'signed-out' ? account.signInReady : false, checkoutState]);

  async function handleBuyPack(pack: PackCard, resumed = false) {
    if (loadingPackId) return;
    setCheckoutError(null);
    setCheckoutNotice(null);
    if (!resumed) trackEvent('cta_click', { pack: pack.id });

    let resolvedAccount = account;
    if (resolvedAccount.status === 'loading') {
      setLoadingPackId(pack.id);
      await refreshAccount();
      resolvedAccount = accountNow();
    }

    if (resolvedAccount.status === 'signed-out') {
      if (!resolvedAccount.signInReady) {
        setLoadingPackId(null);
        setCheckoutError('Google sign-in is temporarily unavailable. Please try again later.');
        return;
      }
      // Single-step redirect: Google OAuth -> callback to /pricing/?autocheckout=<pack> -> Waffo checkout.
      startGoogleOAuthForPack(pack);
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
        startGoogleOAuthForPack(pack);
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
  const plansSection = c.sections.find((s) => s.id === 'plans');
  const comparisonSection = c.sections.find((s) => s.id === 'comparison');
  const policySections = c.sections.filter((s) => s.id === 'ai-models-disclosure' || s.id === 'refunds-summary');
  const faqSection = c.sections.find((s) => s.id === 'faq');
  const otherSections = c.sections.filter(
    (s) => !['plans', 'comparison', 'ai-models-disclosure', 'refunds-summary', 'faq'].includes(s.id),
  );

  return (
    <Layout c={c} currentPath={route.path} hidePageHeader>
      <div className="pricing-sheet">
        <header className="pricing-hero">
          <div className="pricing-hero-row">
            <h1>{c.h1}</h1>
            <span className="pricing-hero-pill">One-time packs · No subscription</span>
          </div>
          <p className="pricing-hero-lead">
            Manual repair is free (0 credits). Credits never expire and auto-restore if an AI job fails.
          </p>
        </header>

        <section id="plans" className="content-section pricing-plans-section" aria-label={plansSection?.title ?? 'AI credit packs'}>
          {checkoutNotice && (
            <div ref={notice} className="pricing-callout" role="status">
              <div className="pricing-callout-copy">
                <strong>Sign-in not completed</strong>
                <p>{checkoutNotice}</p>
              </div>
              <button
                type="button"
                className="pricing-callout-dismiss"
                onClick={() => setCheckoutNotice(null)}
              >
                Dismiss
              </button>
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
            <article className="plan-card plan-card-free" data-pack="free">
              <div className="plan-card-top">
                <div className="plan-title-row">
                  <h3>Free</h3>
                  <span className="plan-badge">No account required</span>
                </div>
                <p className="plan-fit">Manual photo repair</p>
              </div>

              <div className="plan-rate">
                <div className="plan-price-line">
                  <strong className="charge">$0</strong>
                  <span className="pack-credits">0 credits / repair</span>
                </div>
                <div className="pack-unit">Runs privately in your browser</div>
              </div>

              <ul className="plan-features">
                <li>Unlimited manual brush &amp; box repair (0 credits)</li>
                <li>3 free AI credits on first Google sign-in</li>
                <li>Full-size PNG, JPEG &amp; WebP export</li>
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
                  className={`plan-card plan-card-${pack.id} ${pack.recommended ? 'is-recommended' : ''}`}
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
                    <div className="plan-price-line">
                      <strong className="charge">{pack.price}</strong>
                      <span className="pack-credits">{pack.credits} credits</span>
                    </div>
                    <div className="pack-unit">One-time · {pack.unitPrice}</div>
                  </div>

                  <ul className="plan-features">
                    <li>{formatMessage(t.pricingStandardRemovals, { count: formatNumber(pack.standardCount, config.language) })}</li>
                    <li>{t.pricingAllModes}</li>
                    <li>Credits never expire · auto-restored if AI fails</li>
                  </ul>

                  {checkoutState === 'ready' ? (
                    <button
                      type="button"
                      className={`plan-cta ${pack.recommended ? 'plan-cta-primary' : 'plan-cta-dark'}`}
                      data-product={pack.id}
                      data-checkout-ready="true"
                      disabled={isDisabled}
                      onClick={() => void handleBuyPack(pack)}
                    >
                      {isLoading ? 'Opening checkout…' : pack.ctaLabel}
                    </button>
                  ) : (
                    <button
                      type="button"
                      className={`plan-cta plan-cta-soon ${pack.recommended ? 'is-recommended-soon' : ''}`}
                      data-product={pack.id}
                      data-checkout-ready="false"
                      onClick={() => window.location.reload()}
                    >
                      Checkout unavailable · Retry
                    </button>
                  )}
                </article>
              );
            })}
          </div>

          <div className="pricing-trust-strip" role="note" aria-label="Purchase and refund information">
            <span>Credits never expire</span>
            <span className="trust-sep" aria-hidden="true">·</span>
            <span>No auto-renewal</span>
            <span className="trust-sep" aria-hidden="true">·</span>
            <span>Failed AI runs auto-restored</span>
            <span className="trust-sep" aria-hidden="true">·</span>
            <a href="/refunds/">Unused packs refundable within 7 days</a>
          </div>

          <p className="pricing-currency-note">{t.pricingCurrencyNote}</p>

          {checkoutState === 'ready' && payMode === 'test' && (
            <p className="pricing-test-mode-note" data-pay-test-mode="true">
              Sandbox test mode is currently active — checkout uses Waffo test cards and no real
              payment is charged.
            </p>
          )}
        </section>

        {comparisonSection && <Section s={comparisonSection} />}

        {otherSections.map((s) => (
          <Section key={s.id} s={s} />
        ))}

        {policySections.length > 0 && (
          <section className="content-section pricing-policy-section" aria-label="AI models and refund details">
            <div className="section-head">
              <h2>AI models, safety &amp; refund details</h2>
            </div>
            <div className="faq-list pricing-policy-list">
              {policySections.map((section) => (
                <details key={section.id} id={section.id} className="faq-item">
                  <summary className="faq-summary">
                    <span>{section.title}</span>
                    <span className="faq-toggle"><StudioIcon name="plus" size={20} /></span>
                  </summary>
                  <div className="faq-answer">
                    <p>{renderInlineLinks(section.body)}</p>
                  </div>
                </details>
              ))}
            </div>
          </section>
        )}

        {faqSection && (
          <div id="faq">
            <Section s={faqSection} />
            <Questions c={c} />
          </div>
        )}
      </div>
    </Layout>
  );
}
