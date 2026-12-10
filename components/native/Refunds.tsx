import type { NativeRouteProps } from './registry';
import { Layout, Section, Questions } from './Layout';

export default function Refunds({ content: c, route }: NativeRouteProps) {
  return (
    <Layout c={c} currentPath={route.path}>
      <article className="editorial-article">
        {c.sections.map((s) => (
          <Section key={s.id} s={s} />
        ))}
        <Questions c={c} />
        <div className="article-footer-cta">
          <a href="/contact/" className="cta-btn">
            Contact Support
          </a>
        </div>
      </article>
    </Layout>
  );
}
