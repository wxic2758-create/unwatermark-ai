'use client';
import {useState} from 'react';
import type {NativeRouteProps} from './registry';
import {Layout,Section,Questions} from './Layout';
import './pricing.css';

const tiers = [
  {name:'Batch', fit:'Regular catalog updates', monthly:'$3.49', yearly:'$59.99', equivalent:'$5.00', saving:'17%', batch:10, quota:100, intro:true},
  {name:'Studio', fit:'Larger product catalogs', monthly:'$9.99', yearly:'$95.99', equivalent:'$8.00', saving:'20%', batch:30, quota:300, intro:false},
];
export default function Pricing({content:c}:NativeRouteProps){
  const [yearly,setYearly]=useState(false);
  return <Layout c={c}><div className="pricing-sheet">{c.sections.map(s=>s.id!=='plans'?<div key={s.id}><Section s={s}/>{s.id==='faq'&&<Questions c={c}/>}</div>:<section key={s.id} id="plans">
    <div className="plan-heading"><div><h2>{s.title}</h2><p>{s.body}</p></div>
      <fieldset className="interval"><legend>Billing interval</legend>{['Monthly','Yearly'].map((v,i)=><label key={v}><input type="radio" name="interval" checked={yearly===Boolean(i)} onChange={()=>setYearly(Boolean(i))}/>{v}</label>)}</fieldset>
    </div>
    <div className="cards"><article><h3>Free</h3><span>Individual photos</span><div className="rate"><strong className="charge">$0</strong></div>
      <ul><li>Open a JPEG, PNG or WebP</li><li>Mark the watermark and preview the repair</li><li>Save a PNG at its original dimensions</li></ul>
      <a className="repair-link" href={c.ctas[0].href}>{c.ctas[0].label}</a></article>
      {tiers.map(p=><article key={p.name}><h3>{p.name}{p.intro&&<small>Recommended</small>}</h3><span>{p.fit}</span>
        <div className="rate" aria-live="polite"><strong className="charge">{yearly?p.yearly:p.monthly}</strong> {yearly?'per year':p.intro?'first month':'per month'}
          {yearly?<div>{p.equivalent}/month equivalent · save {p.saving} vs. regular monthly billing</div>:p.intro&&<div>For new customers, then $5.99 per month.</div>}
        </div><ul><li>Export reviewed repairs in one ZIP</li><li>Up to {p.batch} images per batch</li><li>{p.quota} batch images per month</li></ul><strong className="plan-status">Coming soon</strong>
      </article>)}
    </div></section>)}</div></Layout>;
}
