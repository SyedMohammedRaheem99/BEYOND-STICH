'use client';

import { useState, useEffect, useCallback } from 'react';
import styles from '../products/page.module.css';
import LoadState from '@/components/LoadState';
import fetchJson from '@/lib/fetchJson';

export default function AdminSettings() {
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState('');
  const [enabled, setEnabled] = useState(false);
  const [amount, setAmount] = useState('99');

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError('');
    try {
      const data = await fetchJson('/api/settings');
      setEnabled(data.settings?.codAdvanceEnabled === true);
      setAmount(String(data.settings?.codAdvanceAmount ?? 99));
    } catch (err) {
      console.error('Fetch settings error:', err);
      setLoadError(err.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => { if (!cancelled) await load(); })();
    return () => { cancelled = true; };
  }, [load]);

  const save = async () => {
    setSaving(true);
    setSaved('');
    try {
      await fetchJson('/api/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          codAdvanceEnabled: enabled,
          codAdvanceAmount: Number(amount),
        }),
      });
      setSaved(
        enabled
          ? `Saved. COD customers now pay ₹${Number(amount)} up front.`
          : 'Saved. COD is back to pay-everything-on-delivery.'
      );
    } catch (err) {
      alert(err.message || 'Failed to save');
    } finally {
      setSaving(false);
    }
  };

  if (loading || loadError) {
    return (
      <div>
        <div className={styles.header}>
          <h1 className={styles.title}>SETTINGS</h1>
        </div>
        <LoadState
          loading={loading}
          error={loadError}
          onRetry={load}
          loadingText="Loading settings…"
        />
      </div>
    );
  }

  return (
    <div>
      <div className={styles.header}>
        <div>
          <h1 className={styles.title}>SETTINGS</h1>
          <p style={{ color: '#888', fontSize: '13px', marginTop: '4px' }}>
            Store-wide rules. These change what customers are charged, so they
            take effect on the next order immediately.
          </p>
        </div>
      </div>

      <div style={card}>
        <h2 style={cardTitle}>CASH ON DELIVERY ADVANCE</h2>
        <p style={cardHint}>
          Ask COD customers to pay a small amount up front, with the rest
          collected on delivery. This filters out orders placed casually and
          refused at the door — which cost you the courier fee both ways.
        </p>

        <label style={check}>
          <input
            type="checkbox"
            checked={enabled}
            onChange={(e) => { setEnabled(e.target.checked); setSaved(''); }}
          />
          Require an advance on Cash on Delivery orders
        </label>

        <div style={{ marginTop: '18px', opacity: enabled ? 1 : 0.45 }}>
          <label style={label}>Advance amount (₹)</label>
          <input
            style={{ ...input, maxWidth: '200px' }}
            inputMode="numeric"
            value={amount}
            disabled={!enabled}
            onChange={(e) => {
              setAmount(e.target.value.replace(/\D/g, ''));
              setSaved('');
            }}
          />
          <p style={cardHint}>Between ₹1 and ₹5000.</p>
        </div>

        {/* Say plainly what the customer will see, so this is never a
            surprise after saving. */}
        <div style={preview}>
          <div style={{ color: '#888', fontSize: '11px', letterSpacing: '0.06em', marginBottom: '8px' }}>
            WHAT A COD CUSTOMER SEES ON A ₹2,400 ORDER
          </div>
          {enabled && Number(amount) > 0 ? (
            <>
              <div style={{ fontWeight: 700 }}>
                Pay ₹{Number(amount)} now to confirm
              </div>
              <div style={{ color: '#A0A0A0', fontSize: '13px', marginTop: '4px' }}>
                ₹{(2400 - Number(amount)).toLocaleString('en-IN')} due on delivery
              </div>
            </>
          ) : (
            <div style={{ fontWeight: 700 }}>₹2,400 — pay everything on delivery</div>
          )}
        </div>

        <button
          onClick={save}
          disabled={saving}
          style={{
            marginTop: '22px', minHeight: '44px', padding: '12px 24px',
            background: saving ? '#555' : '#22C55E', color: '#0A0A0A',
            border: 'none', borderRadius: '6px', fontWeight: 800,
            fontSize: '13px', letterSpacing: '0.08em',
            cursor: saving ? 'default' : 'pointer',
          }}
        >
          {saving ? 'SAVING…' : 'SAVE SETTINGS'}
        </button>

        {saved && (
          <p style={{ color: '#22C55E', fontSize: '13px', marginTop: '12px' }}>{saved}</p>
        )}

        <p style={{ ...cardHint, marginTop: '20px', borderTop: '1px solid #2A2A2A', paddingTop: '16px' }}>
          Turning this off does not affect orders already placed. Advances
          already collected stay recorded on those orders and are refundable
          from the order page.
        </p>
      </div>
    </div>
  );
}

const card = {
  background: '#111', border: '1px solid #2A2A2A', borderRadius: '10px',
  padding: '28px', maxWidth: '640px',
};
const cardTitle = {
  fontSize: '15px', fontWeight: 800, letterSpacing: '0.06em', marginBottom: '10px',
};
const cardHint = {
  color: '#777', fontSize: '12px', lineHeight: 1.6, marginTop: '6px',
};
const label = {
  display: 'block', color: '#888', fontSize: '11px',
  letterSpacing: '0.06em', marginBottom: '6px',
};
const input = {
  minHeight: '44px', padding: '10px 12px', background: '#0F0F0F',
  border: '1px solid #333', borderRadius: '4px', color: '#F5F5F5',
  fontSize: '13px', width: '100%',
};
const check = {
  display: 'flex', alignItems: 'center', gap: '10px',
  color: '#F5F5F5', fontSize: '14px', cursor: 'pointer', minHeight: '44px',
  marginTop: '18px',
};
const preview = {
  marginTop: '22px', padding: '16px', borderRadius: '8px',
  background: '#0F0F0F', border: '1px solid #2A2A2A',
};
