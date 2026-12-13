import type { NativeRouteProps } from './registry';
import { Layout, Questions, renderInlineLinks } from './Layout';
import { FieldTest, WatermarkGuide, OpenStudio } from './StudioExamples';
import Editor from './Editor';
import Batch from './Batch';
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
      <Editor heroTitle={c.h1} heroText={c.heroText} t={t} language={language} />
      <div className="studio-journal">
        <section id={guide.id} className="repair-guide">
          <div className="guide-heading">
            <h2>{guide.title}</h2>
            <span>JPEG, PNG and WebP</span>
          </div>
          <div>
            <p>{guide.body}</p>
            <ol>{guide.steps?.map((step,index)=><li key={step.title}>
              <span aria-hidden="true">0{index+1}</span>
              <div><h3>{step.title}</h3><p>{step.body}</p></div>
            </li>)}</ol>
            <OpenStudio action="text" label="Try removing text"/>
          </div>
          <FieldTest section={sections['examples-and-limits']} />
        </section>
        <WatermarkGuide section={sections['watermark-types']}/>
        <section id="batch" className="studio-batch">
          <div><h2>{sections.batch.title}</h2><p>{sections.batch.body}</p></div>
          <Batch/>
        </section>
        <Questions c={c} heading="Common questions"/>
        <section id="return" className="last-frame">
          <h2>{sections.return.title}</h2>
          <OpenStudio action="open" label="Choose a photo"/>
          <p>{renderInlineLinks(sections.return.body)}</p>
        </section>
      </div>
    </Layout>
  );
}
