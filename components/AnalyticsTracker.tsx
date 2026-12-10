'use client';

import { useEffect, useRef } from 'react';
import { trackEvent } from '../lib/analytics';

export function AnalyticsTracker() {
  const sent = useRef(false);

  useEffect(() => {
    if (sent.current) return;
    sent.current = true;
    const path = window.location.pathname || '/';
    trackEvent('page_view', { entrance: true, path });
  }, []);

  return null;
}
