import type { NativeRouteProps } from './registry';
import type { PageImage, PageSection } from '../../lib/content';
import { Layout } from './Layout';
import Batch from './Batch';

function SelectionExamples({ image, items }: { image: PageImage; items: NonNullable<PageSection['items']> }) {
  // The local coffee fixture is credited in RepairReview. Show three distinct
  // crops; the last pair keeps the crop fixed to isolate the box adjustment.
  const pairs = [
    [{ crop: 'wide', mark: 'low', box: 'low' }, { crop: 'close', mark: 'low', box: 'low' }],
    [{ crop: 'shifted', mark: 'high', box: 'miss' }, { crop: 'shifted', mark: 'high', box: 'high' }],
  ];
  return (
    <div className="batch-examples">
      {pairs.map((pair, index) => (
        <figure key={items[index].title}>
          <div className="batch-example-pair" aria-hidden="true">
            {pair.map(({ crop, mark, box }) => (
              <div className="batch-example-frame" key={`${crop}-${box}`} data-crop={crop} data-mark={mark} data-box={box}>
                <img src={image.src} alt="" width={1200} height={646} loading="lazy" decoding="async" draggable={false}/>
                <span>{image.caption}</span>
              </div>
            ))}
          </div>
          <figcaption><strong>{items[index].title}</strong>{items[index].body}</figcaption>
        </figure>
      ))}
      <p className="batch-example-credit">{image.credit}</p>
    </div>
  );
}

export default function BatchPage({ content, route }: NativeRouteProps) {
  const picker = content.sections.find(section => section.id === 'choose-photos');
  return (
    <Layout c={content} currentPath={route.path} hidePageHeader wide>
      {/* The shared route registry would otherwise preload the batch editor CSS on Home. */}
      <link rel="stylesheet" href="/studio/batch.css" precedence="batch" />
      <Batch title={content.h1} picker={picker}>
        <p>{content.heroText}</p>
        {content.sections.map(section => section === picker ? null : (
          <section key={section.id}>
            <h2>{section.title}</h2>
            <p>{section.body}</p>
            {section.id === 'shared-selection' && section.image && section.items && section.items.length >= 2 && (
              <SelectionExamples image={section.image} items={section.items}/>
            )}
          </section>
        ))}
      </Batch>
    </Layout>
  );
}
