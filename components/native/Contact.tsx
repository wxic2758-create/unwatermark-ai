import type { NativeRouteProps } from './registry';
import { Layout, Section, Questions } from './Layout';
import Form from './Form';
import { uiStringsFor } from '../../lib/ui-strings';

export default function Contact({ content: c, route, config }: NativeRouteProps) {
  return (
    <Layout c={c} currentPath={route.path}>
      <article className="editorial-article">
        {c.sections.map((s) => (
          <div key={s.id}>
            <Section s={s} />
            {s.id === 'message-details' && <Form t={uiStringsFor(config.language)} />}
          </div>
        ))}
      </article>
      <Questions c={c} />
    </Layout>
  );
}
