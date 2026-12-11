'use client';
import { useRef, useState } from 'react';
import { formatMessage, type UiStrings } from '../../lib/ui-strings';

type Topic = 'general' | 'billing' | 'privacy' | 'safety_report' | 'safety_appeal';
type Outcome = { kind: 'idle' | 'sending' | 'sent' | 'failed' } | { kind: 'case'; reference: string };

export default function Form({ t }: { t: UiStrings }) {
  const [topic, setTopic] = useState<Topic>('general');
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [outcome, setOutcome] = useState<Outcome>({ kind: 'idle' });
  const isReview = topic === 'safety_report' || topic === 'safety_appeal';
  const status = outcome.kind === 'case' ? formatMessage(t.contactCaseSent, { reference: outcome.reference })
    : outcome.kind === 'sending' ? t.contactSending
    : outcome.kind === 'sent' ? t.contactSent
    : outcome.kind === 'failed' ? t.contactFailed : '';

  return (
    <form
      id="support-form"
      data-shipsite-contact=""
      onSubmit={async (event) => {
        event.preventDefault();
        if (busyRef.current) return;
        busyRef.current = true;
        const form = event.currentTarget;
        const values = Object.fromEntries(new FormData(form));
        setBusy(true);
        setOutcome({ kind: 'sending' });
        try {
          const response = await fetch('/api/_site/contact', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify(values),
          });
          const result = await response.json().catch(() => null);
          if (!response.ok || result?.ok !== true) throw Error('contact_failed');
          if (isReview) {
            if (typeof result.caseReference !== 'string' || !/^[a-f0-9-]{36}$/i.test(result.caseReference)) {
              // Older responses cannot confirm that the review case was committed.
              throw Error('review_reference_missing');
            }
            setOutcome({ kind: 'case', reference: result.caseReference });
          } else {
            setOutcome({ kind: 'sent' });
          }
          form.reset();
          setTopic('general');
        } catch {
          setOutcome({ kind: 'failed' });
        } finally {
          busyRef.current = false;
          setBusy(false);
        }
      }}
    >
      <label>
        {t.contactTopic}
        <select name="topic" value={topic} disabled={busy} onChange={(event) => setTopic(event.target.value as Topic)}>
          <option value="general">{t.contactTopicGeneral}</option>
          <option value="billing">{t.contactTopicBilling}</option>
          <option value="privacy">{t.contactTopicPrivacy}</option>
          <option value="safety_report">{t.contactTopicSafetyReport}</option>
          <option value="safety_appeal">{t.contactTopicSafetyAppeal}</option>
        </select>
      </label>
      {isReview && (
        <>
          <label>
            {t.contactJobReference}
            <input name="jobReference" type="text" maxLength={128} pattern="[A-Za-z0-9_\-]{1,128}" autoComplete="off" aria-describedby="contact-reference-hint" data-clarity-mask="true" />
          </label>
          <p id="contact-reference-hint" className="contact-form-hint">{t.contactJobReferenceHint}</p>
        </>
      )}
      <label>{t.contactReplyEmail}<input name="email" type="email" required autoComplete="email" maxLength={254} data-clarity-mask="true" /></label>
      <label>{t.contactMessage}<textarea name="message" required maxLength={4000} rows={5} aria-describedby="contact-safety-note" data-clarity-mask="true" /></label>
      <p id="contact-safety-note" className="contact-form-hint">{t.contactSafetyNote}</p>
      <button type="submit" disabled={busy}>{busy ? t.contactSending : t.contactSend}</button>
      <output role="status" aria-live="polite" data-clarity-mask={outcome.kind === 'case' ? 'true' : undefined}>{status}</output>
    </form>
  );
}
