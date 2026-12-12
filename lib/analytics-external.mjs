import { cleanEvent, productionOrigin } from './analytics-policy.mjs';

// Independent projection. No caller-supplied URL, title, metadata or props object is forwarded.
export function plausibleEvent(input, enabled) {
  if (enabled !== true) return null;
  const clean = cleanEvent(input);
  if (!clean) return null;
  const { event, props, path } = clean;
  const payload = { name: event, domain: 'dewatermarknow.com', url: productionOrigin + path };
  switch (event) {
    case 'page_view': return { ...payload, name: 'pageview' };
    case 'image_selected': return { ...payload, props: { workspace: props.workspace, source: props.source === 'sample' ? 'sample' : 'non_sample' } };
    case 'task_start':
    case 'task_complete':
      if (!props.workspace) return null;
      return { ...payload, props: { workspace: props.workspace, mode: props.mode === 'local' ? 'local' : 'cloud' } };
    case 'export_requested': return { ...payload, props: { workspace: props.workspace, format: props.format } };
    case 'checkout': return payload;
    default: return null;
  }
}
