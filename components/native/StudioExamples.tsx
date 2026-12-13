'use client';
import { useEffect, useRef, useState } from 'react';
import { type PageSection } from '../../lib/content';
import { StudioIcon } from './StudioIcon';

type Action = 'open' | 'text' | 'date' | 'logo' | 'coffee' | 'bag' | 'pottery';
export function OpenStudio({ action, label }: { action: Action; label: string }) {
  return <button type="button" className="chapter-link" data-studio-action={action} onClick={()=>{
    window.dispatchEvent(new CustomEvent('studio-open', {detail: {action}}));
  }}><span>{label}</span>{action==='open' && <span className="return-to-work">Back to my photo</span>}<StudioIcon name="arrow-right" size={18}/></button>;
}

const cases = [
  { name: 'sky', source: '20210313_Views_from_Rechelkopf_03.jpg', title: 'Views from Rechelkopf' },
  { name: 'shore', source: '20250703_Playa_de_Los_Abriguitos_02.jpg', title: 'Playa de Los Abriguitos' },
];

export function FieldTest({ section }: { section: PageSection }) {
  const [id, choose] = useState(1);
  const [step, show] = useState(0);
  const figure = useRef<HTMLElement>(null);
  const [near, setNear] = useState(false);
  useEffect(() => {
    // Native lazy loading can download all six stacked images when the user
    // is still on the practice photo. Warm these views as the section approaches.
    if (!figure.current || !('IntersectionObserver' in window)) {
      setNear(true);
      return;
    }
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) {
        setNear(true);
        observer.disconnect();
      }
    }, { rootMargin: '320px' });
    observer.observe(figure.current);
    return () => observer.disconnect();
  }, []);
  const versions = [
    {side: 'before', label: 'Original', alt: ' with a test date stamp'},
    {side: 'after', label: 'Box only', alt: ' after repairing a rectangular selection'},
    {side: 'fit', label: 'Fit to text', alt: ' after fitting the selection to the date and repairing'},
  ];
  const selected = cases[id];
  const shots = section.items!;
  return <figure ref={figure} id={section.id} className="field-test">
    <div className="proof-head">
      <h3>{section.title}</h3>
      <div role="group" aria-label="Real photo test scene">
        {shots.map((item,i)=><button key={item.title} type="button" aria-pressed={i===id} onClick={()=>{setNear(true);choose(i);show(0)}}>{item.title}</button>)}
      </div>
    </div>
    <div className="field-preview">
      <noscript><img width={428} height={230} loading="lazy" src="/studio/shore-before.webp"
        alt={shots[1].title + versions[0].alt} /></noscript>
      {near && cases.map(({name}, index)=>versions.map(({side, alt}, i)=>
        <img key={name+side} width={428} height={230} loading="lazy"
          fetchPriority={index===id && step===i ? 'auto' : 'low'}
          src={'/studio/'+name+'-'+side+'.webp'} alt={shots[index].title + alt}
          aria-hidden={index!==id || step!==i}/>
      ))}
    </div>
    <div className="field-switch" role="group" aria-label="Compare watermark removal methods">
      {versions.map(({side,label},i)=><button type="button" key={side} aria-pressed={step===i}
        onClick={()=>{setNear(true);show(i)}}>{label}</button>)}
    </div>
    <figcaption aria-live="polite">
      <p>{shots[id].body}</p>
      <p className="test-credit">{section.body}{' '}
        <a href={'https://commons.wikimedia.org/wiki/File:'+selected.source} target="_blank" rel="noreferrer">{selected.title}</a>
        {' '}by Flocci Nivis · <a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noreferrer">CC BY 4.0</a>
      </p>
    </figcaption>
  </figure>;
}


export function WatermarkGuide({section}: {section: PageSection}) {
  const demos = ['text', 'date', 'logo'] as const;
  return <section id={section.id} className="mark-guide">
    <h2>{section.title}</h2>
    <div className="mark-lessons">
      {section.items?.map((item,i)=><article key={item.title}>
        <img src={['/studio/text-detail.webp','/studio/date-detail.webp','/studio/logo-detail.webp'][i]}
          width="500" height="240" alt={item.title+' before removal'} loading="lazy"/>
        <h3>{item.title}</h3>
        <p>{item.body}</p>
        <OpenStudio action={demos[i]} label={'Try '+['text removal','date removal','logo removal'][i]}/>
      </article>)}
    </div>
    <div className="practice-photos">
      <h3>Practice without a selection</h3>
      {([
        ['coffee','Coffee','/images/sample-coffee-thumb.webp'],
        ['bag','Bag','/images/sample-bag-thumb.webp'],
        ['pottery','Mugs','/images/sample-pottery-thumb.webp'],
      ] as const).map(([action, name, src]) =>
        <button key={action} type="button" className="film-frame" data-sample-id={action}
          onClick={() => window.dispatchEvent(new CustomEvent('studio-open', {detail:{action}}))}>
          <img src={src} alt="" width="55" height="42" loading="lazy" draggable={false} />{name}
        </button>
      )}
    </div>
    <p className="test-credit">{section.body}{' '}
      <a href="https://commons.wikimedia.org/wiki/File:Coffee_cup.jpg" target="_blank" rel="noreferrer">Coffee cup</a> by Egien · <a href="https://creativecommons.org/licenses/by/2.5/" target="_blank" rel="noreferrer">CC BY 2.5</a>
    </p>
  </section>;
}
