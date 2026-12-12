import type { NativeRouteProps } from './registry';
import { Layout, Questions, renderInlineLinks } from './Layout';
import { FieldTest, WatermarkGuide, OpenStudio } from './StudioExamples';
import Editor from './Editor';
import Batch from './Batch';
import { uiStringsFor } from '../../lib/ui-strings';

export default function Home({ content: c, route, config }: NativeRouteProps) {
  const sections = Object.fromEntries(c.sections.map(section => [section.id, section]));
  const guide = sections['repair-and-save'];
  return (
    <Layout c={c} currentPath={route.path} hidePageHeader wide>
      <Editor heroTitle={c.h1} heroText={c.heroText} t={uiStringsFor(config.language)} language={config.language} />
      <div className="studio-journal">
        <section id={guide.id} className="repair-guide">
          <div>
            <div className="chapter-label">How it works</div>
            <h2>{guide.title}</h2>
            <p>{guide.body}</p>
            <ol>{guide.steps?.map((step,index)=><li key={step.title}>
              <span aria-hidden="true">0{index+1}</span>
              <div><h3>{step.title}</h3><p>{step.body}</p></div>
            </li>)}</ol>
            <OpenStudio action="text" label="Try removing text"/>
            <p className="practice-note">The sea and cat are AI-generated practice photos. We added the marks and used the same free remover you can try here.</p>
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
