import React, { useState, useEffect, useCallback, useRef } from 'react';
import { API_BASE } from '../apiBase';
import { Emoji } from './Icons';

// 냉동제품 출고 소요일 (쿠팡 전용).
// 쿠팡 상품명에 "냉동"이 들어간 상품(+수동 추가 − 수동 제외)의 출고 소요일을
// "출고 중단(N일)" ↔ "당일 출고"로 전환한다. 흐름은 채널 가격 반영과 같다:
// 미리보기에서 체크한 항목만 반영 → 서버가 반영 직전 값을 백업 → 항목별 성공/실패 표시 → 백업으로 되돌리기.
const HEADERS = { 'ngrok-skip-browser-warning': '69420' };
const JSON_HEADERS = { ...HEADERS, 'Content-Type': 'application/json' };

// 응답이 JSON이 아니어도(404 HTML 등) 상태 코드와 본문을 잃지 않게 받는다
async function fetchJson(url, options) {
  const res = await fetch(url, { headers: HEADERS, ...options });
  const text = await res.text();
  let result = null;
  try { result = JSON.parse(text); } catch { /* JSON 아님 — text로 표시 */ }
  return { ok: res.ok, status: res.status, result, text };
}

function describeError(prefix, status, result, text) {
  const body = result?.message || result?.detail || (text || '').slice(0, 200);
  const hint = status === 404 ? ' (서버에 이 기능이 아직 배포되지 않았을 수 있습니다)' : '';
  return `${prefix} — HTTP ${status}${body ? `: ${typeof body === 'string' ? body : JSON.stringify(body)}` : ''}${hint}`;
}

// 실제 판매 상태(옵션별 onSale/재고 기준). status_name은 승인 상태라 쓰지 않는다.
// 품절(판매 중인데 재고 0)은 판매 중으로 본다 — 재고가 다시 들어오면 그때의 출고 소요일 약속으로 바로 팔리기 때문.
const SALE_LABEL = { on: '판매중', soldout: '품절', stopped: '판매중지', unknown: '확인 실패' };
const SALE_COLOR = { on: 'var(--text)', soldout: 'var(--amber)', stopped: 'var(--text-3)', unknown: 'var(--danger)' };
const saleStatusOf = (p) => p.sale?.status || 'unknown';
const isSelling = (p) => ['on', 'soldout'].includes(saleStatusOf(p));

function modeLabel(p) {
  if (!p) return '-';
  let s;
  if (p.mode === 'sameday') s = `당일 출고 (${p.same_day?.hour}시 마감)`;
  else if (p.mode === 'd1') s = '1일 (D+1)';
  else if (p.mode === 'unknown') s = '값 없음';
  else s = `${p.days}일`;
  return p.uniform === false ? `${s} ⚠️ 옵션별 상이` : s;
}

// 목표 상태와 비교해서 미리보기 행을 만든다. 실제 반영 직전에 서버가 다시 조회해서 한 번 더 비교한다.
function previewOf(p, target, days, defaultCutoff) {
  if (target === 'hold') {
    const same = p.uniform !== false && p.days === days && !p.same_day?.active;
    return { after: `${days}일 (출고 중단)`, needed: !same, blocked: '' };
  }
  const hour = p.remembered_cutoff?.hour ?? (defaultCutoff !== '' ? Number(defaultCutoff) : null);
  if (hour == null) return { after: '마감시각 필요', needed: true, blocked: '원래 마감시각 기록 없음 — 기본 마감시각 입력 필요' };
  const same = p.uniform !== false && p.mode === 'sameday' && p.same_day?.hour === hour;
  return { after: `당일 출고 (${hour}시 마감)`, needed: !same, blocked: '' };
}

export default function FrozenShippingTab() {
  const [rows, setRows] = useState([]);
  const [failed, setFailed] = useState([]);
  const [excluded, setExcluded] = useState([]);
  const [checkedAt, setCheckedAt] = useState('');
  const [isLoading, setIsLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState('');
  const [refreshState, setRefreshState] = useState({});
  const [elapsed, setElapsed] = useState(null);

  const [target, setTarget] = useState('hold');
  const [days, setDays] = useState(2);
  const [defaultCutoff, setDefaultCutoff] = useState('');
  // "변경 필요" 항목은 기본 체크 — 사람이 체크를 해제한 것만 기억한다
  // 체크 기본값은 "변경 필요 + 판매 중(품절 포함)" — 사람이 바꾼 체크만 기억한다(true/false)
  const [checkOverride, setCheckOverride] = useState({});
  const [includeStopped, setIncludeStopped] = useState(false);

  const [job, setJob] = useState(null);
  const pollRef = useRef(null);
  const [backups, setBackups] = useState([]);

  const [searchQ, setSearchQ] = useState('');
  const [searchHits, setSearchHits] = useState([]);
  const [excludedOpen, setExcludedOpen] = useState(false);

  // 목록 조회는 서버가 백그라운드로 돌린다 — 여기서는 캐시된 결과 + 진행 상황만 받고, 진행 중이면 계속 폴링한다.
  const listPollRef = useRef(null);
  const fetchProducts = useCallback(async function load(refresh = false) {
    clearTimeout(listPollRef.current);
    try {
      const { ok, status, result, text } = await fetchJson(`${API_BASE}/api/frozen-shipping/products${refresh ? '?refresh=true' : ''}`);
      if (!ok || result?.status !== 'success') {
        setErrorMsg(describeError('조회 실패', status, result, text));
        setIsLoading(false);
        return;
      }
      setRows(result.data || []);
      setFailed(result.failed || []);
      setExcluded(result.excluded || []);
      setCheckedAt(result.checked_at || '');
      setElapsed(result.elapsed_sec);
      const r = result.refresh || {};
      setRefreshState(r);
      setErrorMsg(r.error ? `조회 실패 — ${r.error}` : '');
      if (r.running) {
        listPollRef.current = setTimeout(() => load(false), 2000);
      }
      setIsLoading(false);
    } catch (e) {
      console.error('냉동 상품 조회 실패', e);
      setErrorMsg(`조회 실패 — 서버에 연결하지 못했습니다(${e.message}). 터널 주소와 서버 상태를 확인해주세요.`);
      setIsLoading(false);
    }
  }, []);

  const fetchBackups = useCallback(async () => {
    try {
      const res = await fetch(`${API_BASE}/api/frozen-shipping/backups`, { headers: HEADERS });
      const result = await res.json();
      if (result.status === 'success') setBackups(result.data || []);
    } catch (e) {
      console.error('백업 목록 조회 실패', e);
    }
  }, []);

  useEffect(() => {
    (async () => { await Promise.all([fetchProducts(), fetchBackups()]); })();
    return () => { clearInterval(pollRef.current); clearTimeout(listPollRef.current); };
  }, [fetchProducts, fetchBackups]);

  const daysNum = Number(days);
  const visibleRows = includeStopped ? rows : rows.filter((p) => saleStatusOf(p) !== 'stopped');
  const hiddenStoppedCount = rows.length - visibleRows.length;
  const previews = visibleRows.map((p) => {
    const pv = previewOf(p, target, daysNum, defaultCutoff);
    const id = p.seller_product_id;
    const selectable = pv.needed && !pv.blocked;
    const isChecked = selectable && (checkOverride[id] ?? isSelling(p));
    return { p, ...pv, selectable, isChecked };
  });

  const selectedIds = previews.filter((x) => x.isChecked).map((x) => x.p.seller_product_id);
  const running = job && !job.done;

  const pollJob = (jobId) => {
    clearInterval(pollRef.current);
    pollRef.current = setInterval(async () => {
      try {
        const res = await fetch(`${API_BASE}/api/frozen-shipping/jobs/${jobId}`, { headers: HEADERS });
        const result = await res.json();
        if (result.status !== 'success') {
          clearInterval(pollRef.current);
          setJob((j) => ({ ...(j || {}), done: true, error: result.message }));
          return;
        }
        setJob(result.data);
        if (result.data.done) {
          clearInterval(pollRef.current);
          fetchProducts();
          fetchBackups();
        }
      } catch (e) {
        console.error('작업 상태 조회 실패', e);
      }
    }, 1500);
  };

  const startJob = async (url, body, confirmMsg) => {
    if (!window.confirm(confirmMsg)) return;
    try {
      const { ok, status, result, text } = await fetchJson(`${API_BASE}${url}`, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(body) });
      if (!ok || result?.status !== 'success') {
        window.alert(describeError('시작 실패', status, result, text));
        return;
      }
      setJob({ id: result.job_id, done: false, results: [], total: body.seller_product_ids?.length || 0 });
      pollJob(result.job_id);
    } catch (e) {
      console.error(e);
      window.alert(`서버 연결 실패 (${e.message})`);
    }
  };

  const handleApply = () => {
    if (!selectedIds.length) return;
    const label = target === 'hold' ? `${daysNum}일(출고 중단)` : '당일 출고';
    startJob('/api/frozen-shipping/apply', {
      target, days: daysNum, seller_product_ids: selectedIds,
      default_cutoff_hour: defaultCutoff === '' ? null : Number(defaultCutoff),
    }, `쿠팡 상품 ${selectedIds.length}개의 출고 소요일을 "${label}"로 반영합니다. 계속할까요?`);
  };

  const handleRestore = (b) => {
    startJob('/api/frozen-shipping/restore', { backup_id: b.id, seller_product_ids: b.entries.map((e) => e.seller_product_id) },
      `백업(${b.created_at}, ${b.entry_count}개)의 반영 전 값으로 되돌립니다. 계속할까요?`);
  };

  const listRequest = async (url, options) => {
    try {
      const { ok, status, result, text } = await fetchJson(url, options);
      if (!ok || result?.status !== 'success') window.alert(describeError('저장 실패', status, result, text));
    } catch (e) {
      window.alert(`서버 연결 실패 (${e.message})`);
    }
    fetchProducts();
  };
  const postList = (path, p) => listRequest(`${API_BASE}/api/frozen-shipping/${path}`, {
    method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ seller_product_id: p.seller_product_id, name: p.name }),
  });
  const deleteList = (path, id) => listRequest(`${API_BASE}/api/frozen-shipping/${path}/${id}`, { method: 'DELETE' });

  const handleSearch = async () => {
    if (!searchQ.trim()) return;
    try {
      const { ok, status, result, text } = await fetchJson(`${API_BASE}/api/frozen-shipping/search?q=${encodeURIComponent(searchQ.trim())}`);
      if (!ok) window.alert(describeError('검색 실패', status, result, text));
      setSearchHits(result?.data || []);
    } catch (e) {
      window.alert(`서버 연결 실패 (${e.message})`);
    }
  };

  const th = { padding: '10px 12px', fontSize: '12px', fontWeight: 600, color: 'var(--text-3)', textAlign: 'left', whiteSpace: 'nowrap' };
  const td = { padding: '10px 12px', fontSize: '13px', color: 'var(--text)' };
  const box = { border: '1px solid var(--border)', borderRadius: '8px', overflow: 'hidden', marginBottom: '16px' };
  const input = { padding: '6px 8px', borderRadius: '6px', border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text)', fontSize: '13px' };
  const listedIds = new Set(rows.map((r) => r.seller_product_id));

  return (
    <div>
      {isLoading && (
        <div className="reorder-loading-overlay">
          <div className="reorder-big-spinner" />
        </div>
      )}

      <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '12px', flexWrap: 'wrap' }}>
        <p style={{ margin: 0, fontSize: '12px', color: 'var(--text-3)' }}>
          쿠팡 상품명에 "냉동"이 들어간 상품의 출고 소요일입니다. 반영은 승인 불필요 API로 하고, 반영 직전 값은 백업됩니다
          {checkedAt && <> · 마지막 조회: {checkedAt}{elapsed != null && ` (${elapsed}초 소요)`}</>}.
        </p>
        <button onClick={() => fetchProducts(true)} disabled={isLoading || running || refreshState.running} className="tab-icon-btn" style={{ marginLeft: 'auto' }}>
          <Emoji>🔄</Emoji> {refreshState.running ? `쿠팡 조회 중 ${refreshState.done}/${refreshState.total || '?'}` : '새로고침'}
        </button>
      </div>

      {errorMsg && (
        <div style={{
          marginBottom: '12px', padding: '10px 14px', borderRadius: '8px',
          background: 'color-mix(in srgb, var(--amber) 10%, transparent)',
          border: '1px solid color-mix(in srgb, var(--amber) 35%, transparent)',
          color: 'var(--amber)', fontSize: '12px', fontWeight: 600,
        }}>
          <Emoji>⚠️</Emoji> {errorMsg}
        </div>
      )}

      <div style={{ display: 'flex', alignItems: 'center', gap: '12px', marginBottom: '12px', flexWrap: 'wrap', fontSize: '13px' }}>
        <label><input type="radio" checked={target === 'hold'} onChange={() => { setTarget('hold'); setCheckOverride({}); }} /> 출고 중단 (</label>
        <input type="number" min={2} max={20} value={days} onChange={(e) => setDays(e.target.value)} style={{ ...input, width: '56px' }} disabled={target !== 'hold'} />
        <span>일)로 바꾸기</span>
        <label style={{ marginLeft: '8px' }}><input type="radio" checked={target === 'sameday'} onChange={() => { setTarget('sameday'); setCheckOverride({}); }} /> 당일 출고로 되돌리기</label>
        {target === 'sameday' && (
          <span style={{ color: 'var(--text-3)' }}>
            기록 없는 상품의 기본 마감시각
            <input type="number" min={10} max={23} value={defaultCutoff} placeholder="예: 15" onChange={(e) => setDefaultCutoff(e.target.value)} style={{ ...input, width: '64px', margin: '0 4px' }} />시
          </span>
        )}
        <label style={{ marginLeft: 'auto', color: 'var(--text-3)' }}>
          <input type="checkbox" checked={includeStopped} onChange={(e) => setIncludeStopped(e.target.checked)} /> 판매 중지 상품 포함 보기
          {!includeStopped && hiddenStoppedCount > 0 && ` (${hiddenStoppedCount}개 숨김)`}
        </label>
        <button className="tab-icon-btn" onClick={handleApply} disabled={!selectedIds.length || running}>
          <Emoji>🚀</Emoji> 체크한 {selectedIds.length}개 쿠팡에 반영
        </button>
      </div>

      <div style={box}>
        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead style={{ background: 'var(--surface-2)' }}>
              <tr>
                <th style={th}></th>
                <th style={th}>상품명</th>
                <th style={th}>현재 출고 소요일</th>
                <th style={th}>변경 후</th>
                <th style={th}>판매 상태</th>
                <th style={th}></th>
              </tr>
            </thead>
            <tbody>
              {previews.length > 0 ? previews.map(({ p, after, needed, blocked, selectable, isChecked }) => (
                <tr key={p.seller_product_id} style={{ borderTop: '1px solid var(--border)', opacity: needed ? 1 : 0.55 }}>
                  <td style={td}>
                    <input type="checkbox" disabled={!selectable || running}
                      checked={isChecked}
                      onChange={(e) => setCheckOverride((c) => ({ ...c, [p.seller_product_id]: e.target.checked }))} />
                  </td>
                  <td style={{ ...td, fontWeight: 600 }}>
                    {p.name}
                    {p.source === 'added' && <span style={{ marginLeft: '6px', fontSize: '11px', color: 'var(--text-3)' }}>(수동 추가)</span>}
                    {p.option_count > 1 && <span style={{ marginLeft: '6px', fontSize: '11px', color: 'var(--text-3)' }}>옵션 {p.option_count}개</span>}
                  </td>
                  <td style={td}>{modeLabel(p)}</td>
                  <td style={{ ...td, color: blocked ? 'var(--danger)' : 'var(--text)' }}>
                    {needed ? (blocked || after) : '변경 불필요'}
                  </td>
                  <td style={{ ...td, color: SALE_COLOR[saleStatusOf(p)], fontWeight: 600 }}>
                    {p.sale ? SALE_LABEL[saleStatusOf(p)] : '조회 필요'}
                    {p.sale && p.sale.total > 1 && (
                      <div style={{ fontSize: '11px', fontWeight: 400, color: 'var(--text-3)' }}>옵션 {p.sale.total}개 중 {p.sale.on_sale}개 판매중</div>
                    )}
                    {p.sale?.failed > 0 && (
                      <div style={{ fontSize: '11px', fontWeight: 400, color: 'var(--danger)' }}>옵션 {p.sale.failed}개 조회 실패</div>
                    )}
                  </td>
                  <td style={td}>
                    <button className="tab-icon-btn" disabled={running} onClick={() => (p.source === 'added' ? deleteList('added', p.seller_product_id) : postList('excluded', p))}>
                      {p.source === 'added' ? '추가 취소' : '제외'}
                    </button>
                  </td>
                </tr>
              )) : (
                <tr>
                  <td colSpan="6" style={{ padding: '48px', textAlign: 'center', color: 'var(--text-3)', fontSize: '13px' }}>
                    {isLoading || refreshState.running ? `쿠팡에서 상품을 조회하는 중... (${refreshState.done || 0}/${refreshState.total || '?'})` : '대상 냉동 상품이 없습니다.'}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {failed.length > 0 && (
        <p style={{ fontSize: '12px', color: 'var(--danger)' }}>
          <Emoji>⚠️</Emoji> 상세 조회 실패 {failed.length}개: {failed.map((f) => `${f.name}${f.error ? ` (${f.error})` : ''}`).join(', ')}
        </p>
      )}

      {job && (
        <div style={{ ...box, padding: '12px 14px' }}>
          <div style={{ fontSize: '13px', fontWeight: 700, marginBottom: '8px' }}>
            {job.label || '반영 작업'} — {job.done ? '완료' : `진행 중 (${job.results?.length || 0}/${job.total})`}
            {job.done && job.results && (
              <span style={{ marginLeft: '8px', fontWeight: 600 }}>
                성공 {job.results.filter((r) => r.ok).length} · <span style={{ color: 'var(--danger)' }}>실패 {job.results.filter((r) => !r.ok).length}</span>
              </span>
            )}
          </div>
          {job.error && <div style={{ color: 'var(--danger)', fontSize: '12px', marginBottom: '6px' }}>오류: {job.error}</div>}
          {(job.results || []).map((r) => (
            <div key={r.seller_product_id} style={{ fontSize: '12px', padding: '3px 0', color: r.ok ? 'var(--text)' : 'var(--danger)' }}>
              {r.ok ? '✅' : '❌'} {r.name} — {r.message}
              {r.after && <span style={{ color: 'var(--text-3)' }}> (현재: {modeLabel(r.after)})</span>}
            </div>
          ))}
        </div>
      )}

      <div style={{ ...box, padding: '12px 14px' }}>
        <div style={{ fontSize: '13px', fontWeight: 700, marginBottom: '8px' }}>상품 직접 추가 (이름에 "냉동"이 없는 상품)</div>
        <div style={{ display: 'flex', gap: '8px' }}>
          <input value={searchQ} onChange={(e) => setSearchQ(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && handleSearch()} placeholder="쿠팡 상품명 검색" style={{ ...input, flex: 1 }} />
          <button className="tab-icon-btn" onClick={handleSearch}>검색</button>
        </div>
        {searchHits.map((h) => (
          <div key={h.seller_product_id} style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '12px', padding: '4px 0' }}>
            <span style={{ flex: 1 }}>{h.name}</span>
            {listedIds.has(h.seller_product_id)
              ? <span style={{ color: 'var(--text-3)' }}>이미 목록에 있음</span>
              : <button className="tab-icon-btn" onClick={() => postList('added', h)}>추가</button>}
          </div>
        ))}
        {excluded.length > 0 && (
          <div style={{ marginTop: '10px' }}>
            <button className="reorder-deadstock-toggle" onClick={() => setExcludedOpen((v) => !v)}>
              제외한 상품 ({excluded.length}개) {excludedOpen ? '▲' : '▼'}
            </button>
            {excludedOpen && excluded.map((e) => (
              <div key={e.seller_product_id} style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '12px', padding: '4px 0' }}>
                <span style={{ flex: 1 }}>{e.name}</span>
                <button className="tab-icon-btn" onClick={() => deleteList('excluded', e.seller_product_id)}>제외 취소</button>
              </div>
            ))}
          </div>
        )}
      </div>

      <div style={{ ...box, padding: '12px 14px' }}>
        <div style={{ fontSize: '13px', fontWeight: 700, marginBottom: '8px' }}>반영 백업 (최근 30개)</div>
        {backups.length === 0 && <div style={{ fontSize: '12px', color: 'var(--text-3)' }}>아직 반영 기록이 없습니다.</div>}
        {backups.map((b) => (
          <div key={b.id} style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '12px', padding: '4px 0', borderTop: '1px solid var(--border)' }}>
            <span style={{ flex: 1 }}>
              {b.created_at} · {b.label} · 변경 {b.entry_count}개 (성공 {b.ok_count} / 실패 {b.fail_count})
            </span>
            <button className="tab-icon-btn" disabled={running} onClick={() => handleRestore(b)}>반영 전 값으로 되돌리기</button>
          </div>
        ))}
      </div>
    </div>
  );
}
