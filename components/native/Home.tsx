import type {NativeRouteProps} from './registry';
import {Layout,Section,Questions} from './Layout';
import Editor from './Editor';
import Batch from './Batch';
export default function Home({content:c}:NativeRouteProps){return <Layout c={c}><Editor/>{c.sections.filter(s=>s.id!=='return').map(s=><div key={s.id}><Section s={s}/>{s.id==='batch'&&<Batch/>}{s.id==='examples-and-limits'&&<div className="subjects">{[["paper-backdrop","Plain backdrop"],["leather-seam","Textured seam"],["catalog-bag","Product detail"],["pottery-series","Repeated objects"]].map(([src,label])=><figure key={src}><img src={`/images/${src}.jpg`} alt={label}/><figcaption>{label}</figcaption></figure>)}</div>}</div>)}<Questions c={c}/><section id="return"><h2>Ready to repair a photo?</h2><a href="#tool">Open a photo</a></section></Layout>}
