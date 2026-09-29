import React, { useState } from 'react';
import { API_BASE } from '../apiBase';
import { Emoji } from './Icons';

// 재발주 알림 요약표 / 저재고 탭에서 공용으로 쓰는 "매입처 수정" 인라인 에디터.
// 저장하면 vendor_override.json에 기록되고, 이후 모든 재발주 관련 API가 자동매칭(실시간 매입전표/
// 과거 스냅샷)보다 이 값을 최우선으로 쓴다.
export default function VendorEditCell({ productName, vendor, vendorOptions, onSaved }) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState('');
  const [customMode, setCustomMode] = useState(false);
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  const startEdit = () => {
    setValue(vendor || '');
    setCustomMode(false);
    setErrorMsg('');
    setEditing(true);
  };

  const cancel = () => {
    setEditing(false);
    setErrorMsg('');
  };

  const save = async () => {
    const trimmed = value.trim();
    if (!trimmed) return;
    setSaving(true);
    setErrorMsg('');
    try {
      const res = await fetch(`${API_BASE}/api/reorder/vendor-overrides/${encodeURIComponent(productName)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ vendor: trimmed }),
      });
      const result = await res.json().catch(() => ({}));
      if (!res.ok || result.status !== 'success') {
        setErrorMsg(result.message || '저장 실패');
        setSaving(false);
        return;
      }
      onSaved?.(productName, trimmed);
      setEditing(false);
    } catch (e) {
      setErrorMsg(`저장 실패: ${e.message}`);
    }
    setSaving(false);
  };

  if (!editing) {
    return (
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
        {vendor || '-'}
        <button
          onClick={startEdit}
          title="매입처 수정"
          style={{ background: 'transparent', border: 'none', cursor: 'pointer', padding: 0, fontSize: '11px', color: 'var(--text-3)', lineHeight: 1 }}
        >
          <Emoji>✏️</Emoji>
        </button>
      </span>
    );
  }

  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', flexWrap: 'wrap' }}>
      {!customMode ? (
        <select
          value={vendorOptions.includes(value) ? value : ''}
          onChange={(e) => {
            if (e.target.value === '__custom__') { setCustomMode(true); setValue(''); }
            else setValue(e.target.value);
          }}
          style={{ fontSize: '12px', padding: '2px 4px', borderRadius: '4px', border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text)' }}
        >
          <option value="" disabled>매입처 선택</option>
          {vendorOptions.map((v) => <option key={v} value={v}>{v}</option>)}
          <option value="__custom__">직접 입력...</option>
        </select>
      ) : (
        <input
          autoFocus
          value={value}
          onChange={(e) => setValue(e.target.value)}
          placeholder="매입처명 입력"
          style={{ fontSize: '12px', padding: '2px 6px', borderRadius: '4px', border: '1px solid var(--border)', width: '110px' }}
        />
      )}
      <button onClick={save} disabled={saving || !value.trim()} className="tab-icon-btn" style={{ padding: '2px 8px', fontSize: '11px' }}>
        {saving ? '저장 중' : '저장'}
      </button>
      <button onClick={cancel} disabled={saving} className="tab-icon-btn" style={{ padding: '2px 8px', fontSize: '11px' }}>
        취소
      </button>
      {errorMsg && <span style={{ color: 'var(--danger)', fontSize: '11px' }}>{errorMsg}</span>}
    </span>
  );
}
