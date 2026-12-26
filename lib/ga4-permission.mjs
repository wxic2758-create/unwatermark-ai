// The decision is computed on the current request and never cached.
const priorConsentCountries = new Set(
  "AT BE BG BR CH CY CZ DE DK EE ES FI FR GB GR HR HU IE IS IT LI LT LU LV MT NL NO PL PT RO SE SI SK".split(" ")
);

export function ga4Permission(request) {
  const privacySignal = /^(?:1|yes)$/i.test(request.headers.get("DNT") || "") ||
    request.headers.get("Sec-GPC") === "1";
  const country = request.cf?.country;
  const defaultAllowed = /^[A-Z]{2}$/.test(country || "") &&
    !["XX", "T1"].includes(country) && request.cf?.isEUCountry !== "1" &&
    !priorConsentCountries.has(country);
  return {
    available: !privacySignal,
    defaultAllowed: !privacySignal && defaultAllowed,
  };
}

const siteOrigin = "https://dewatermarknow.com";
const measurementId = "G-TJC3TGDBL0";
const pageTitle = "DeWatermarkNow";
const publicRoutes = new Set([
  '/',
  '/about/',
  '/pricing/',
  '/compare/',
  '/guides/',
  '/guides/browser-manual-repair-vs-cloud-ai-watermark-removal/',
  '/guides/clean-up-product-photos-and-upscale-for-ecommerce/',
  '/guides/remove-camera-date-stamps-screenshot-text-and-scan-noise/',
  '/guides/ai-watermark-removal-vs-clone-stamp-and-content-aware-fill/',
  '/terms/',
  '/refunds/',
]);

export function ga4Frame(request, env) {
  const url = new URL(request.url);
  const headers = { "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer", "X-Robots-Tag": "noindex, nofollow" };
  const { available, defaultAllowed } = ga4Permission(request);
  const signedIn = /(?:^|;\s*)(?:__Host-)?(?:shipsite|fbs)_session(?:_hint)?=/.test(request.headers.get("Cookie") || "");
  if (url.origin !== siteOrigin || env.SHIPSITE_ENVIRONMENT !== "production") return new Response(null, { status: 404, headers });
  if (request.method === "HEAD") {
    return new Response(null, { status: 204, headers: {
      ...headers, "X-GA4-Available": available && !signedIn ? "1" : "0",
      "X-GA4-Default": defaultAllowed && !signedIn ? "1" : "0",
    } });
  }
  const path = url.searchParams.get("page");
  const optedIn = url.searchParams.get("consent") === "1";
  if (request.method !== "GET" || request.headers.get("Sec-Fetch-Dest") !== "iframe" ||
      !available || signedIn || !publicRoutes.has(path) || !(optedIn || defaultAllowed)) {
    return new Response(null, { status: 404, headers });
  }
  // Start the tag in an empty document with a fixed page location.
  // Enhanced measurement listeners attach to this document.
  const page = JSON.stringify({ page_location: siteOrigin + path, page_referrer: "", page_title: pageTitle });
  return new Response(`<!doctype html><meta charset="utf-8"><script>
window.dataLayer = [];
function gtag() { window.dataLayer.push(arguments); }
gtag('consent', 'default', {ad_storage:'denied',ad_user_data:'denied',ad_personalization:'denied'});
gtag('set', {...${page},ignore_referrer:true,send_page_view:false,allow_google_signals:false,allow_ad_personalization_signals:false});
gtag('js', new Date());
gtag('config', '${measurementId}', {send_page_view:false});
gtag('event', 'page_view', {...${page},send_to:'${measurementId}'});
</script><script async src="https://www.googletagmanager.com/gtag/js?id=${measurementId}"></script>`, {
    headers: {
      ...headers, "Content-Type": "text/html; charset=utf-8", "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "sandbox allow-scripts allow-same-origin; default-src 'none'; script-src 'unsafe-inline' https://www.googletagmanager.com; connect-src https://*.google-analytics.com https://*.analytics.google.com; img-src https://*.google-analytics.com; frame-ancestors 'self'; base-uri 'none'; form-action 'none'",
    },
  });
}
