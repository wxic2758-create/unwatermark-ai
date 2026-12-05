import type {NativeRouteProps} from './registry';
import {Layout,Section,Questions} from './Layout';
import Editor from './Editor';
export default function Home({content:c}:NativeRouteProps){return <Layout c={c}><Editor/>{c.sections.map(s=><div key={s.id}><Section s={s}/>{s.id==='examples-and-limits'&&<div className="subjects">{[["paper-backdrop","Plain backdrop"],["leather-seam","Textured seam"],["catalog-bag","Product detail"],["pottery-series","Repeated objects"]].map(([src,label])=><figure key={src}><img src={`/images/${src}.jpg`} alt={label}/><figcaption>{label}</figcaption></figure>)}</div>}</div>)}<Questions c={c}/><a href="#tool">Open a photo</a></Layout>}
