import type {NativeRouteProps} from './registry';
import {Layout,Section,Questions} from './Layout';

export default function Pricing({content:c}:NativeRouteProps){return <Layout c={c}>{c.sections.map(s=><div key={s.id}><Section s={s}/></div>)}<Questions c={c}/></Layout>}
