import type { NativeRouteProps } from './registry';
import { Layout, Questions, renderInlineLinks } from './Layout';
import { OpenStudio } from './StudioExamples';
import HomeStudio from './HomeStudio';
import { StudioIcon } from './StudioIcon';
import { uiStringsFor } from '../../lib/ui-strings';
import { beforeEditor } from './beforeEditor';

export default function Home({ content: c, config }: NativeRouteProps) {
  return <HomeView c={c} t={uiStringsFor(config.language)} language={config.language} />;
}
export function HomeView({c, t, language}: {c: NativeRouteProps['content']; t: ReturnType<typeof uiStringsFor>; language: string}) {
  const sections = Object.fromEntries(c.sections.map(section => [section.id, section]));
  const guide = sections['repair-and-save'];
  return (
    <Layout c={c} currentPath="/" hidePageHeader wide>
      <link rel="preload" as="image" href="/studio/dune-portrait.avif" type="image/avif" media="(max-aspect-ratio: 1/1)" fetchPriority="high" />
      <link rel="preload" as="image" href="/studio/dune-wide.webp" media="(aspect-ratio > 1/1)" fetchPriority="high" />
      <link rel="preload" as="font" href="/studio/fonts/dm-sans.woff2" type="font/woff2" crossOrigin="anonymous" />
      <script dangerouslySetInnerHTML={{ __html: beforeEditor }} />
      <HomeStudio heroTitle={c.h1} heroText={c.heroText} t={t} language={language} />
      <div className="studio-journal">
        <section id={guide.id} className="repair-guide">
          <div className="guide-heading">
            <h2>{guide.title}</h2>
            <a id="batch-link" href="/batch/">Review a batch <StudioIcon name="arrow-up-right" size={18} /></a>
          </div>
          <ol>{guide.steps?.map((step,index)=><li key={step.title}>
            <span aria-hidden="true">0{index+1}</span>
            <div><h3>{step.title}</h3><p>{step.body}</p></div>
          </li>)}</ol>
        </section>
        <Questions c={c} heading="Common questions"/>
        <section id="return" className="last-frame">
          <h2>{sections.return.title}</h2>
          <OpenStudio label="Choose a photo"/>
          <p>{renderInlineLinks(sections.return.body)}</p>
        </section>
      </div>
    </Layout>
  );
}
