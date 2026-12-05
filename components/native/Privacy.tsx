import type {NativeRouteProps} from './registry';
import {Layout,Section,Questions} from './Layout';

export default function Privacy({content:c}:NativeRouteProps){return <Layout c={c}><article>{c.sections.map(s=><div key={s.id}><Section s={s}/></div>)}<Questions c={c}/><a href="/contact/">Contact support</a></article></Layout>}
