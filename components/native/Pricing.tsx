'use client';
import {useState} from 'react';
import type {NativeRouteProps} from './registry';
import {Layout,Section,Questions} from './Layout';
export default function Pricing({content:c}:NativeRouteProps){
  const [yearly,setYearly]=useState(false);
  return <Layout c={c}>{c.sections.map(s=>s.id!=='plans'?<Section s={s} key={s.id}/>:<section id="plans" key={s.id}><h2>{s.title}</h2><p>{s.body}</p><fieldset className="interval"><legend>Billing interval</legend>{['Monthly','Yearly'].map((v,i)=><label key={v}><input type="radio" name="interval" checked={yearly===!!i} onChange={()=>setYearly(!!i)}/>{v}</label>)}</fieldset><div className="cards" aria-live="polite">
    <article><h3>Free</h3><strong className="charge">$0</strong><p>For occasional edits: repair and save one photo at a time without an account.</p><a href="/#tool">Repair a photo for free</a></article>
    <article><h3>Batch</h3><strong className="charge">{yearly?'$59.99':'$3.49'}</strong> {yearly?'per year':'first month'}<p>{yearly?'Equivalent to $5.00 per month. Save 17% compared with the regular monthly price.':'For new customers, then $5.99 per month.'}</p><p>Recommended for regular small catalog updates.</p><strong>Coming soon</strong></article>
    <article><h3>Studio</h3><strong className="charge">{yearly?'$95.99':'$9.99'}</strong> {yearly?'per year':'per month'}<p>{yearly?'Equivalent to $8.00 per month. Save 20% compared with monthly billing.':'For shops refreshing larger groups of product photos.'}</p><strong>Coming soon</strong></article>
    </div></section>)}<Questions c={c}/></Layout>;
}
