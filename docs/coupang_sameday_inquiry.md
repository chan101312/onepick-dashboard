# 쿠팡 Open API 문의 — 상품 수정(승인불필요) API로 당일출고(sameDayShipping) 켜기가 반영되지 않음

- 문의처: openapisupport@coupang.com (판매자 콜센터 1600-9879)
- 시험일: 2026-10-07 (KST)
- 판매자 ID: (문의 시 기입)

## 문의 요약

`PUT /v2/providers/seller_api/apis/api/v1/marketplace/seller-products/{sellerProductId}/partial`
("상품 수정 (승인불필요)")로 당일출고를 켜는 요청(`sameDayShipping.active=true`, `cutOffTimeHour=15`)을 보내면
`HTTP 200 {"code":"SUCCESS"}`가 오지만, 상품 조회(`GET .../seller-products/{sellerProductId}`) 결과
`items[].sameDayShipping.active`는 계속 `false`입니다. 같은 요청의 `outboundShippingTimeDay` 값(1↔2)은 정상 반영됩니다.
당일출고를 끄는 요청(active=false)도 정상 반영됩니다.

질문:
1. partial API로 당일출고(sameDayShipping)를 켤 수 있나요? 가능하다면 정확한 요청 바디 형식을 알려주세요.
   문서 파라미터 표에는 `outboundShippingTimeDay.sameDayShipping`으로 중첩된 것처럼 적혀 있으나,
   `outboundShippingTimeDay`를 객체로 보내면 `Integer` 역직렬화 오류(400)가 납니다(아래 B1).
2. partial API로 불가능하다면, 승인 재심사 없이 당일출고를 켤 수 있는 다른 API가 있나요?
3. 상품 수정(승인필요) API로 `items[].sameDayShipping`을 바꾸면 재심사 기간 동안 판매가 중지되나요?

## 참고: 당일출고가 켜져 있는 정상 상품의 조회 응답 (판매 중)

상품 조회 응답에서 `sameDayShipping`은 상품 루트가 아니라 `items[]`(옵션) 안에 있습니다.

```json
// sellerProductId 16388397663 (판매 중, 재고 198)
{"outboundShippingTimeDay": 1, "sameDayShipping": {"active": true, "cutOffTimeHour": 15, "cutOffTimeMinute": 0, "cutOffTimeZone": "KR"}}
```

## 시험 상품

- sellerProductId `14946556130` (옵션 1개, vendorItemId `90284384793`, 판매 중·재고 0)
- 시험 전 조회 값(items[0]):

```json
{"outboundShippingTimeDay": 2, "sameDayShipping": {"active": false, "cutOffTimeHour": 0, "cutOffTimeMinute": 0, "cutOffTimeZone": ""}}
```

각 요청 후 2초 뒤 상품 조회로 확인했습니다.

### A. 상품 루트에 sameDayShipping

요청 `PUT .../seller-products/14946556130/partial`

```json
{"sellerProductId": 14946556130, "outboundShippingTimeDay": 1, "sameDayShipping": {"active": true, "cutOffTimeHour": 15, "cutOffTimeMinute": 0, "cutOffTimeZone": "KR"}}
```

응답 `HTTP 200`

```json
{"code":"SUCCESS","message":"","data":14946556130}
```

재조회(items[0]) — outboundShippingTimeDay만 반영, sameDayShipping 미반영

```json
{"outboundShippingTimeDay": 1, "sameDayShipping": {"active": false, "cutOffTimeHour": 0, "cutOffTimeMinute": 0, "cutOffTimeZone": ""}}
```

### B1. outboundShippingTimeDay 객체 안에 sameDayShipping

요청

```json
{"sellerProductId": 14946556130, "outboundShippingTimeDay": {"outboundShippingTimeDay": 1, "sameDayShipping": {"active": true, "cutOffTimeHour": 15, "cutOffTimeMinute": 0, "cutOffTimeZone": "KR"}}}
```

응답 `HTTP 400`

```json
{"code":"ERROR","message":"JSON parse error: Cannot deserialize value of type `java.lang.Integer` from Object value (token `JsonToken.START_OBJECT`)"}
```

재조회(items[0]) — 변화 없음

```json
{"outboundShippingTimeDay": 1, "sameDayShipping": {"active": false, "cutOffTimeHour": 0, "cutOffTimeMinute": 0, "cutOffTimeZone": ""}}
```

### B2. 문서 경로 그대로(점 표기 키)

요청

```json
{"sellerProductId": 14946556130, "outboundShippingTimeDay": 1, "outboundShippingTimeDay.sameDayShipping": {"active": true, "cutOffTimeHour": 15, "cutOffTimeMinute": 0, "cutOffTimeZone": "KR"}}
```

응답 `HTTP 200`

```json
{"code":"SUCCESS","message":"","data":14946556130}
```

재조회(items[0]) — sameDayShipping 미반영

```json
{"outboundShippingTimeDay": 1, "sameDayShipping": {"active": false, "cutOffTimeHour": 0, "cutOffTimeMinute": 0, "cutOffTimeZone": ""}}
```

### 시험 후 원복 (정상 반영됨)

```json
{"sellerProductId": 14946556130, "outboundShippingTimeDay": 2, "sameDayShipping": {"active": false, "cutOffTimeHour": 10, "cutOffTimeMinute": 0}}
```

응답 `HTTP 200 {"code":"SUCCESS","message":"","data":14946556130}` → 재조회 `outboundShippingTimeDay: 2`, `active: false`

## 같은 날 추가로 확인한 사례 (A와 같은 모양, 모두 미반영)

| 시각 | sellerProductId | 상품 상태 | 보낸 sameDayShipping | 응답 | 재조회 active |
|---|---|---|---|---|---|
| 18:34 | 16311714592 (옵션 2개) | 판매중지 | `{"active":true,"cutOffTimeHour":15,"cutOffTimeMinute":0}` (Zone 없음) | HTTP 200, code 오류 아님 | false (두 옵션 모두) |
| 18:48 | 16311714592 | 판매중지 | `{"active":true,"cutOffTimeHour":15,"cutOffTimeMinute":0,"cutOffTimeZone":"KR"}` | `{"code":"SUCCESS","message":"","data":16311714592}` | false |
| 18:56 | 15220801202 | 판매 중 | `{"active":true,"cutOffTimeHour":10,"cutOffTimeMinute":0,"cutOffTimeZone":"KR"}` | `{"code":"SUCCESS","message":"","data":15220801202}` | false |

참고로 같은 partial API로 당일출고가 켜져 있던 상품(16311714592, active=true·15시)에
`{"outboundShippingTimeDay": 2, "sameDayShipping": {"active": false, ...}}`를 보내면 정상 반영되며,
이때 `cutOffTimeHour`/`cutOffTimeZone`은 0/""으로 초기화됩니다.
