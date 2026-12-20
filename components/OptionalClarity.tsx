'use client';

import { useEffect } from 'react';

export function ClarityVisit() {
  useEffect(() => {
    if (document.querySelector('script[src="/clarity-activity.js"]')) return;
    const script = document.createElement('script');
    script.src = '/clarity-activity.js';
    script.async = true;
    script.referrerPolicy = 'no-referrer';
    document.head.append(script);
  }, []);
  return null;
}
