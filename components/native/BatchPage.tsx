import type { NativeRouteProps } from './registry';
import { Layout } from './Layout';
import Batch from './Batch';

export default function BatchPage({ content, route }: NativeRouteProps) {
  return (
    <Layout c={content} currentPath={route.path} hidePageHeader wide>
      {/* The shared route registry would otherwise preload the batch editor CSS on Home. */}
      <link rel="stylesheet" href="/studio/batch.css" precedence="batch" />
      <Batch title={content.h1} />
    </Layout>
  );
}
