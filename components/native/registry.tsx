import Home from './Home';
import BatchPage from './BatchPage';
import PricingPage from './Pricing';
import Compare from './Compare';
import Guides from './Guides';
import GuideArticle from './GuideArticle';
import { uiStringsFor } from '../../lib/ui-strings';
import About from './About';
import Contact from './Contact';
import Privacy from './Privacy';
import Terms from './Terms';
import Refunds from './Refunds';
import type { ComponentType } from "react";
import type { Route, SiteConfig } from "../../lib/site-config";
import type { PageContent } from "../../lib/content";

// The native authoring agent's route mount point — the one platform file that
// ships empty on purpose.
//
// PageRenderer (pinned platform code) statically imports this registry and,
// while rendering a primary-language route, looks up nativeRoutes by the
// route's engine-normalized path (trailing slash: "/", "/pricing/"). On a hit
// it renders the registered component as the whole page body inside the
// document shell (head metadata and SEO/schema). Everything visible and every
// script on the page (skip link, navigation, footer, sign-in, checkout,
// analytics, ads, the preview notice) is the registered component's own.
//
// Authoring contract:
// - Author route components as sibling files under components/native/ and
//   register them here; an unregistered component is dead code.
// - Read every word from the `content` prop (frozen copy) and style through
//   the design tokens; interactive tool surfaces must call the
//   capabilityRunners exported by ../../lib/capabilities and satisfy the
//   data-capability/data-operation attribute contract.
// - This module must always compile with `nativeRoutes` exported: the default
//   is an empty map, and an empty map renders the deterministic composition
//   for every route.

export type NativeRouteProps = {
  route: Route;
  content: PageContent;
  config: SiteConfig;
};

// Resolve the locale at export time, as Home and Contact do. Importing the
// dictionaries in a client component would put them in the shared route JS.
function Pricing(props: NativeRouteProps) {
  return <PricingPage {...props} t={uiStringsFor(props.config.language)} />;
}

export const nativeRoutes: Record<string, ComponentType<NativeRouteProps>> = {
  "/": Home,
  "/batch/": BatchPage,
  "/pricing/": Pricing,
  "/compare/": Compare,
  "/guides/": Guides,
  "/guides/browser-manual-repair-vs-cloud-ai-watermark-removal/": GuideArticle,
  "/guides/clean-up-product-photos-and-upscale-for-ecommerce/": GuideArticle,
  "/guides/remove-camera-date-stamps-screenshot-text-and-scan-noise/": GuideArticle,
  "/guides/ai-watermark-removal-vs-clone-stamp-and-content-aware-fill/": GuideArticle,
  "/about/": About,
  "/contact/": Contact,
  "/privacy/": Privacy,
  "/terms/": Terms,
  "/refunds/": Refunds,
};
