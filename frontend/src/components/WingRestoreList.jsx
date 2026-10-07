import React, { useState, useEffect, useCallback } from 'react';
import { API_BASE } from '../apiBase';
import { Emoji } from './Icons';

// 냉동제품 출고 소요일 탭 > "Wing 당일 출고 복원 목록".
// 쿠팡 승인불필요 수정 API는 당일출고 켜기를 SUCCESS로 응답하고 실제로는 무시한다(2026-10-07 실측).
// 그래서 당일로 되돌리기는 Wing에서 사람이 직접 하고, 여기서는 켜야 할 상품과 원래 마감시각을 한 번에 복사하게 해준다.
// 원래 마감시각은 2일로 바꾸기 직전 백업 값(없으면 탭이 당일출고 상태를 조회하며 기억해 둔 값)을 쓴다.
const HEADERS = { 'ngrok-skip-browser-warning': '69420' };
const SOURCE_LABEL = { backup: '백업', observed: '조회 기록' };

export default function WingRestoreList({ refreshKey, includeStopped }) {
  const [rows, setRows] = useState([]);
  const [errorMsg, setErrorMsg] = useState('');
  const [bulkCutoff, setBulkCutoff] = useState('');
  const [checkOverride, setCheckOverride] = useState({});
  const [copied, setCopied] = useState('');

  const fetchList = useCallback(async () => {
    try {
      const res = await fetch(`${API_BASE}/api/frozen-shipping/wing-restore-list`, { headers: HEADERS });
      const text = await res.text();
      let result = null;
      try { result = JSON.parse(text); } catch { /* JSON 아님 */ }
      if (!res.ok || result?.status !== 'success') {
        setErrorMsg(`복원 목록 조회 실패 — HTTP ${res.status}: ${result?.message || result?.detail || text.slice(0, 200)}`);
        return;
      }
      setErrorMsg('');
      setRows(result.data || []);
    } catch (e) {
      setErrorMsg(`복원 목록 조회 실패 — 서버 연결 실패(${e.message})`);
    }
  }, []);

  useEffect(() => {
    (async () => { await fetchList(); })();
  }, [fetchList, refreshKey]);

  const visible = includeStopped ? rows : rows.filter((r) => r.sale?.status !== 'stopped');
  const cutoffOf = (r) => r.original_cutoff?.hour ?? (bulkCutoff !== '' ? Number(bulkCutoff) : null);
  // 기본 체크: 원래 마감시각 기록이 있는 상품(=원래 당일 출고였던 게 확실한 상품)만
  const isChecked = (r) => checkOverride[r.seller_product_id] ?? !!r.original_cutoff;
  const selected = visible.filter(isChecked);
  const missingCutoff = selected.filter((r) => cutoffOf(r) == null).length;

  const handleCopy = async () => {
    const lines = ['상품명\t쿠팡 상품ID\t당일출고 마감', ...selected.map((r) => {
      const h = cutoffOf(r);
      return `${r.name}\t${r.seller_product_id}\t${h == null ? '마감시각 확인 필요' : `${h}시`}`;
    })];
    const text = lines.join('\n');
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
    }
    setCopied(`${selected.length}개 복사됨 — 엑셀/메모장에 붙여넣기 하세요`);
    setTimeout(() => setCopied(''), 4000);
  };

  const th = { padding: '8px 10px', fontSize: '12px', fontWeight: 600, color: 'var(--text-3)', textAlign: 'left', whiteSpace: 'nowrap' };
  const td = { padding: '8px 10px', fontSize: '13px', color: 'var(--text)' };
  const input = { padding: '6px 8px', borderRadius: '6px', border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text)', fontSize: '13px' };

  return (
    <div style={{ border: '1px solid var(--border)', borderRadius: '8px', padding: '12px 14px', marginBottom: '16px' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap', marginBottom: '8px' }}>
        <div style={{ fontSize: '13px', fontWeight: 700 }}><Emoji>📋</Emoji> Wing 당일 출고 복원 목록</div>
        <span style={{ fontSize: '12px', color: 'var(--text-3)' }}>
          당일 출고는 쿠팡 API로 켤 수 없어 Wing에서 직접 켜야 합니다. Wing에서 켠 뒤 새로고침하면 목록에서 빠집니다.
        </span>
      </div>

      {errorMsg && <div style={{ color: 'var(--danger)', fontSize: '12px', marginBottom: '8px' }}>{errorMsg}</div>}

      <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', fontSize: '12px', marginBottom: '8px' }}>
        <span style={{ color: 'var(--text-3)' }}>
          기록 없는 상품의 마감시각
          <input type="number" min={10} max={23} value={bulkCutoff} placeholder="예: 15" onChange={(e) => setBulkCutoff(e.target.value)} style={{ ...input, width: '64px', margin: '0 4px' }} />시
        </span>
        <button className="tab-icon-btn" onClick={handleCopy} disabled={!selected.length} style={{ marginLeft: 'auto' }}>
          <Emoji>📋</Emoji> 체크한 {selected.length}개 복사
        </button>
      </div>
      {missingCutoff > 0 && (
        <div style={{ color: 'var(--amber)', fontSize: '12px', marginBottom: '8px' }}>
          <Emoji>⚠️</Emoji> 체크한 상품 중 {missingCutoff}개는 원래 마감시각 기록이 없어 "마감시각 확인 필요"로 복사됩니다. 위에 마감시각을 입력하면 그 값으로 채웁니다.
        </div>
      )}
      {copied && <div style={{ color: 'var(--text-3)', fontSize: '12px', marginBottom: '8px' }}>{copied}</div>}

      <div style={{ overflowX: 'auto', maxHeight: '420px', overflowY: 'auto' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse' }}>
          <thead style={{ background: 'var(--surface-2)', position: 'sticky', top: 0 }}>
            <tr>
              <th style={th}></th>
              <th style={th}>상품명</th>
              <th style={th}>현재</th>
              <th style={th}>판매 상태</th>
              <th style={th}>원래 마감시각</th>
            </tr>
          </thead>
          <tbody>
            {visible.length > 0 ? visible.map((r) => (
              <tr key={r.seller_product_id} style={{ borderTop: '1px solid var(--border)' }}>
                <td style={td}>
                  <input type="checkbox" checked={isChecked(r)}
                    onChange={(e) => setCheckOverride((c) => ({ ...c, [r.seller_product_id]: e.target.checked }))} />
                </td>
                <td style={{ ...td, fontWeight: 600 }}>{r.name}</td>
                <td style={td}>{r.mode === 'd1' ? '1일 (D+1)' : `${r.days ?? '-'}일`}</td>
                <td style={{ ...td, color: 'var(--text-3)' }}>
                  {{ on: '판매중', soldout: '품절', stopped: '판매중지' }[r.sale?.status] || '확인 실패'}
                </td>
                <td style={td}>
                  {r.original_cutoff
                    ? <>{r.original_cutoff.hour}시 <span style={{ fontSize: '11px', color: 'var(--text-3)' }}>({SOURCE_LABEL[r.original_cutoff.source]}{r.original_cutoff.at ? ` ${r.original_cutoff.at}` : ''})</span></>
                    : <span style={{ color: 'var(--amber)' }}>기록 없음</span>}
                </td>
              </tr>
            )) : (
              <tr>
                <td colSpan="5" style={{ padding: '24px', textAlign: 'center', color: 'var(--text-3)', fontSize: '13px' }}>
                  Wing에서 당일 출고를 켤 상품이 없습니다.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
