'use client';
import { StudioIcon } from './StudioIcon';

export function PracticeLink() {
  return <a href="/#practice" onClick={event => {
    // An open editor replaces the gallery. Keep any edits in their current tab.
    if (!document.getElementById('practice') && location.pathname === '/') {
      event.preventDefault();
      window.open(event.currentTarget.href, '_blank', 'noopener,noreferrer');
    }
  }}>Watermark examples</a>;
}

export function OpenStudio({ label }: { label: string }) {
  return <button type="button" className="chapter-link" data-studio-action="open" onClick={()=>{
    window.dispatchEvent(new CustomEvent('studio-open', {detail: {action: 'open'}}));
  }}><span>{label}</span><span className="return-to-work">Back to my photo</span><StudioIcon name="arrow-right" size={18}/></button>;
}
