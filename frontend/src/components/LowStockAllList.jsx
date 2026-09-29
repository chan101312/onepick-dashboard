import React, { useState, useEffect, useCallback } from 'react';
import { API_BASE } from '../apiBase';
import { parseBoxUnit } from './reorderAlertUtils';
import { Emoji } from './Icons';
import VendorEditCell from './VendorEditCell';

// 재발주 탭 > "재고 10박스 이하" 서브탭.
// /api/reorder-alerts와 달리 판매량/소진일수 필터를 전혀 안 거치고, E상인 등록 상품 전체를
// "지금 재고가 몇 박스 남았는지"만으로 판정한다 — 판매가 뜸해서 알림에 안 잡히는 상품도 드러내기 위함.
// 박스 환산은 기존 재발주 알림과 동일하게 reorderAlertUtils의 parseBoxUnit()을 그대로 재사용한다.
const BOX_THRESHOLD = 10;

export default function LowStockAllList() {
  const [products, setProducts] = useState([]);
  const [lastUpdated, setLastUpdated] = useState('');
  const [isLoading, setIsLoading] = useState(true); // 마운트 시 바로 조회하므로 true로 시작
  const [errorMsg, setErrorMsg] = useState('');
  const [unparsedOpen, setUnparsedOpen] = useState(false);
  const [vendorOptions, setVendorOptions] = useState([]);

  useEffect(() => {
    (async () => {
      try {
        const res = await fetch(`${API_BASE}/api/reorder/vendor-list`, {
          headers: { 'ngrok-skip-browser-warning': '69420' },
        });
        const result = await res.json();
        if (result.status === 'success') setVendorOptions(Array.isArray(result.data) ? result.data : []);
      } catch (e) {
        console.error('매입처 목록 조회 실패', e);
      }
    })();
  }, []);

  // 매입처 수정 저장 성공 시 전체 재조회 없이 해당 상품의 vendor만 낙관적으로 갱신
  const handleVendorSaved = (productName, vendor) => {
    setProducts((prev) => prev.map((p) => (p.product_name === productName ? { ...p, vendor } : p)));
  };

  const fetchProducts = useCallback(async () => {
    setIsLoading(true);
    try {
      const res = await fetch(`${API_BASE}/api/reorder/all-stock`, {
        headers: { 'ngrok-skip-browser-warning': '69420' },
      });
      const result = await res.json();
      if (result.error) {
        setErrorMsg(result.error);
        setProducts([]);
        setLastUpdated('');
      } else {
        setErrorMsg('');
        setProducts(Array.isArray(result.products) ? result.products : []);
        setLastUpdated(result.last_updated || '');
      }
    } catch (e) {
      console.error('전체 재고 조회 실패', e);
      setErrorMsg('전체 재고를 불러오지 못했습니다. 서버 연결을 확인해주세요.');
    }
    setIsLoading(false);
  }, []);

  useEffect(() => {
    (async () => { await fetchProducts(); })();
  }, [fetchProducts]);

  // 규격에서 박스 배수를 못 뽑는 상품은 "몇 박스인지" 자체를 알 수 없으므로 따로 분리한다.
  // (조용히 제외하면 규격 파싱 실패율이 25%나 되는 만큼 진짜 위험 상품을 놓칠 수 있음.)
  const withBoxUnit = [];
  const unparsed = [];
  products.forEach((p) => {
    const boxUnit = parseBoxUnit(p.spec);
    if (boxUnit) {
      withBoxUnit.push({ ...p, boxUnit, boxes: Math.ceil(Math.max(p.current_stock, 0) / boxUnit) });
    } else {
      unparsed.push(p);
    }
  });

  const lowStock = withBoxUnit
    .filter((p) => p.boxes <= BOX_THRESHOLD)
    .sort((a, b) => a.boxes - b.boxes || a.current_stock - b.current_stock);

  const unparsedSorted = [...unparsed].sort((a, b) => a.current_stock - b.current_stock);

  const th = {
    padding: '13px 14px', textAlign: 'left', color: 'var(--text-3)', fontSize: '13px',
    fontWeight: 700, whiteSpace: 'nowrap', borderBottom: '1px solid var(--border)',
  };
  const td = { padding: '13px 14px', fontSize: '13px', color: 'var(--text)', verticalAlign: 'middle' };
  // 상품명/규격/매입처는 표에서 실제로 읽어야 하는 핵심 텍스트라 눈에 띄게 키운다
  // (현재재고 컬럼은 이미 fontWeight 700 + 색상으로 강조돼 있어 건드리지 않음).
  const tdName = { ...td, fontSize: '16px', fontWeight: 600 };
  const tdSpec = { ...td, fontSize: '15px', color: 'var(--text-3)' };
  const tdVendor = { ...td, fontSize: '15px', color: 'var(--text-3)' };

  return (
    <div>
      {isLoading && (
        <div className="reorder-loading-overlay">
          <div className="reorder-big-spinner" />
        </div>
      )}

      <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '12px', flexWrap: 'wrap' }}>
        <p style={{ margin: 0, fontSize: '12px', color: 'var(--text-3)' }}>
          판매량/소진일수 계산과 무관하게, 재고가 {BOX_THRESHOLD}박스 이하로 남은 상품을 전부 보여줍니다
          {lastUpdated && <> · 마지막 업데이트: {lastUpdated}</>}.
        </p>
        <button
          onClick={fetchProducts}
          disabled={isLoading}
          className="tab-icon-btn"
          style={{ marginLeft: 'auto' }}
        >
          <Emoji>🔄</Emoji> {isLoading ? '불러오는 중...' : '새로고침'}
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

      <div style={{ border: '1px solid var(--border)', borderRadius: '8px', overflow: 'hidden', marginBottom: '16px' }}>
        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead style={{ background: 'var(--surface-2)' }}>
              <tr>
                <th style={th}>상품명</th>
                <th style={th}>규격</th>
                <th style={{ ...th, textAlign: 'right' }}>현재 재고</th>
                <th style={th}>매입처</th>
              </tr>
            </thead>
            <tbody>
              {lowStock.length > 0 ? (
                lowStock.map((p) => (
                  <tr key={p.id} style={{ borderTop: '1px solid var(--border)' }}>
                    <td style={tdName}>{p.product_name}</td>
                    <td style={tdSpec}>{p.spec || '-'}</td>
                    <td style={{ ...td, textAlign: 'right' }}>
                      <span style={{ fontWeight: 700, color: p.current_stock <= 0 ? 'var(--danger)' : 'var(--text)' }}>
                        {p.current_stock}개 ({p.boxes}박스)
                      </span>
                    </td>
                    <td style={tdVendor}>
                      <VendorEditCell productName={p.product_name} vendor={p.vendor} vendorOptions={vendorOptions} onSaved={handleVendorSaved} />
                    </td>
                  </tr>
                ))
              ) : (
                <tr>
                  <td colSpan="4" style={{ padding: '48px', textAlign: 'center', color: 'var(--text-3)', fontSize: '13px' }}>
                    {isLoading ? '불러오는 중...' : `재고 ${BOX_THRESHOLD}박스 이하인 상품이 없습니다.`}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {unparsed.length > 0 && (
        <div className="reorder-deadstock-wrap">
          <button className="reorder-deadstock-toggle" onClick={() => setUnparsedOpen((v) => !v)}>
            <Emoji>📦</Emoji> 박스 환산 불가 — 규격 확인 필요 ({unparsed.length}개) {unparsedOpen ? '▲' : '▼'}
          </button>
          {unparsedOpen && (
            <div style={{ border: '1px solid var(--border)', borderRadius: '8px', overflow: 'hidden', marginTop: '8px' }}>
              <div style={{ overflowX: 'auto' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                  <thead style={{ background: 'var(--surface-2)' }}>
                    <tr>
                      <th style={th}>상품명</th>
                      <th style={th}>규격</th>
                      <th style={{ ...th, textAlign: 'right' }}>현재 재고(개수)</th>
                      <th style={th}>매입처</th>
                    </tr>
                  </thead>
                  <tbody>
                    {unparsedSorted.map((p) => (
                      <tr key={p.id} style={{ borderTop: '1px solid var(--border)' }}>
                        <td style={tdName}>{p.product_name}</td>
                        <td style={tdSpec}>{p.spec || '-'}</td>
                        <td style={{ ...td, textAlign: 'right' }}>
                          <span style={{ fontWeight: 700, color: p.current_stock <= 0 ? 'var(--danger)' : 'var(--text)' }}>
                            {p.current_stock}개
                          </span>
                        </td>
                        <td style={tdVendor}>
                          <VendorEditCell productName={p.product_name} vendor={p.vendor} vendorOptions={vendorOptions} onSaved={handleVendorSaved} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
