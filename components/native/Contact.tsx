import type { NativeRouteProps } from './registry';
import { Layout, Section, Questions } from './Layout';
import Form from './Form';

export default function Contact({ content: c, route }: NativeRouteProps) {
  return (
    <Layout c={c} currentPath={route.path}>
      <article className="editorial-article">
        {c.sections.map((s) => (
          <div key={s.id}>
            <Section s={s} />
            {s.id === 'message-details' && <Form />}
          </div>
        ))}
      </article>
      <Questions c={c} />
    </Layout>
  );
}
