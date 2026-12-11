import type { NativeRouteProps } from './registry';
import { Layout, Section, Questions } from './Layout';
import Editor from './Editor';
import Batch from './Batch';
import { uiStringsFor } from '../../lib/ui-strings';

const EXAMPLE_GALLERY = [
  {
    src: '/images/paper-backdrop.webp',
    width: 640,
    height: 480,
    label: 'Plain backdrop',
    note: 'Date stamps on smooth paper or studio walls blend seamlessly.',
  },
  {
    src: '/images/leather-seam.webp',
    width: 560,
    height: 420,
    label: 'Textured seam',
    note: 'Inspect stitching and grain closely after repairing fine texture.',
  },
  {
    src: '/images/catalog-bag.webp',
    width: 640,
    height: 480,
    label: 'Product detail',
    note: 'Keep logos, hardware, and packaging text outside your brush mask.',
  },
  {
    src: '/images/pottery-series.webp',
    width: 640,
    height: 480,
    label: 'Repeated objects',
    note: 'Great for matching catalog shots with marks in a consistent corner.',
  },
];

export default function Home({ content: c, route, config }: NativeRouteProps) {
  return (
    <Layout c={c} currentPath={route.path} hidePageHeader wide>
      <Editor heroTitle={c.h1} heroText={c.heroText} t={uiStringsFor(config.language)} language={config.language} />

      <div className="home-editorial-sections">
        {c.sections
          .filter((s) => s.id !== 'return')
          .map((s) => (
            <div key={s.id}>
              {s.id === 'examples-and-limits' ? (
                <section id={s.id} className="content-section section-examples-and-limits">
                  <div className="section-head">
                    <h2>{s.title}</h2>
                    {s.body && <p className="section-lead">{s.body}</p>}
                  </div>

                  <div className="subjects-gallery">
                    {EXAMPLE_GALLERY.map((item) => (
                      <figure key={item.src} className="subject-card">
                        <div className="subject-img-wrap">
                          <img
                            src={item.src}
                            alt={item.label}
                            width={item.width}
                            height={item.height}
                            loading="lazy"
                            decoding="async"
                          />
                        </div>
                        <figcaption>
                          <strong>{item.label}</strong>
                          <span>{item.note}</span>
                        </figcaption>
                      </figure>
                    ))}
                  </div>

                  {s.items && s.items.length > 0 && (
                    <div className="feature-cards-grid gallery-notes-grid">
                      {s.items.map((item) => (
                        <div key={item.title} className="feature-card">
                          <h3>{item.title}</h3>
                          <p>{item.body}</p>
                        </div>
                      ))}
                    </div>
                  )}
                </section>
              ) : (
                <Section s={s} />
              )}

              {s.id === 'batch' && <Batch />}
            </div>
          ))}

        <Questions c={c} heading="Frequently asked questions" />

        <section id="return" className="bottom-cta-banner">
          <div>
            <h2>Ready to clean your photo?</h2>
            <p>
              Start free on your device with Local Manual Mode, or sign in with Google for 3 free AI
              credits.
            </p>
          </div>
          <a href="#tool" className="cta-btn">
            Open Photo Studio
          </a>
        </section>
      </div>
    </Layout>
  );
}
