'use client';

import { useEffect, useRef } from 'react';
import { trackEvent } from '../lib/analytics';

export function AnalyticsTracker() {
  const sent = useRef(false);

  useEffect(() => {
    if (sent.current) return;
    sent.current = true;
    trackEvent('page_view', { entrance: true });
  }, []);

  return null;
}
