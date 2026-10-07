# 쿠팡 Open API 문의 — 상품 수정(승인불필요) API로 당일출고(sameDayShipping) 켜기가 반영되지 않음

- 문의처: openapisupport@coupang.com (판매자 콜센터 1600-9879)
- 시험일: 2026-10-07 (KST)
- 판매자 ID: (문의 시 기입)

## 문의 요약

`PUT /v2/providers/seller_api/apis/api/v1/marketplace/seller-products/{sellerProductId}/partial`
("상품 수정 (승인불필요)")로 당일출고를 켜는 요청(`sameDayShipping.active=true`, `cutOffTimeHour=15`)을 보내면
`HTTP 200 {"code":"SUCCESS"}`가 오지만, 상품 조회(`GET .../seller-products/{sellerProductId}`) 결과
`items[].sameDayShipping.active`는 계속 `false`입니다. 모든 요청에는 `outboundShippingTimeDay`를 함께 넣었고,
이 값(2→1)은 정상 반영됩니다.
반대로 당일출고가 켜져 있던 상품을 2일로 바꾸면(`outboundShippingTimeDay: 2`와 `active: false`를 함께 보냄)
당일출고가 꺼지고 마감 시각이 0시로 지워집니다.

질문:
1. partial API로 당일출고(sameDayShipping)를 켤 수 있나요? 가능하다면 정확한 요청 바디 형식을 알려주세요.
   문서 파라미터 표에는 `outboundShippingTimeDay.sameDayShipping`으로 중첩된 것처럼 적혀 있으나,
   `outboundShippingTimeDay`를 객체로 보내면 `Integer` 역직렬화 오류(400)가 납니다(아래 B1).
2. partial API로 불가능하다면, 승인 재심사 없이 당일출고를 켤 수 있는 다른 API가 있나요?
3. 상품 수정(승인필요) API로 `items[].sameDayShipping`을 바꾸면 재심사 기간 동안 판매가 중지되나요?

## 참고: 당일출고가 켜져 있는 정상 상품의 조회 응답 (판매 중)

상품 조회 응답에서 `sameDayShipping`은 상품 루트가 아니라 `items[]`(옵션) 안에 있습니다.
아래는 Wing에서 당일출고를 켜 둔 상품의 조회 값입니다(이 상품에는 수정 요청을 보내지 않음).

```json
// sellerProductId 16388397663 「맷돌표 아주존 뉴슈가 60g 20개」 (onSale true, amountInStock 198)
{"outboundShippingTimeDay": 1, "sameDayShipping": {"active": true, "cutOffTimeHour": 15, "cutOffTimeMinute": 0, "cutOffTimeZone": "KR"}}
```

## 당일출고 켜기를 시험한 상품 (전부)

판매 상태·재고는 시험 직전(2026-10-07 18:47) "상품 아이템별 수량/가격/상태 조회" API 값입니다.

| sellerProductId | 상품명 | 판매 상태 (onSale) | 재고 (amountInStock) |
|---|---|---|---|
| 16311714592 | 냉동 가오리 날개 17kg 내외 무탈피 (옵션 2개) | 판매중지 (두 옵션 모두 false) | 10 / 0 |
| 15220801202 | 냉동 두솔 사각유부 300g 10개 | 판매 중 (true) | 1 |
| 14946556130 | 냉동 동림 날치알 골드 800g 10개 HACCP | 판매 중 (true) | 0 |

판매 중인 상품은 재고 1개, 0개인 상품만 시험했고, 재고가 넉넉한 판매 중 상품으로는 시험하지 않았습니다.
세 상품 모두 결과가 같았습니다(당일출고 미반영).

## 시험 상품 (요청 모양 비교)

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

세 요청 모두 바디에 `"outboundShippingTimeDay": 1`을 함께 넣었고, 재조회 값은 셋 다 1이었습니다(18:34:42·18:56:24는 2→1로 바뀜, 18:48:30은 이미 1).

| 시각 | sellerProductId | 판매 상태·재고 | 보낸 sameDayShipping | 응답 | 재조회 active |
|---|---|---|---|---|---|
| 18:34:42 | 16311714592 (옵션 2개) | 판매중지, 10/0 | `{"active":true,"cutOffTimeHour":15,"cutOffTimeMinute":0}` (Zone 없음) | HTTP 200, code 오류 아님 (응답 본문 기록 없음) | false (두 옵션 모두) |
| 18:48:30 | 16311714592 | 판매중지, 10/0 | `{"active":true,"cutOffTimeHour":15,"cutOffTimeMinute":0,"cutOffTimeZone":"KR"}` | `{"code":"SUCCESS","message":"","data":16311714592}` | false |
| 18:56:24 | 15220801202 | 판매 중, 1 | `{"active":true,"cutOffTimeHour":10,"cutOffTimeMinute":0,"cutOffTimeZone":"KR"}` | `{"code":"SUCCESS","message":"","data":15220801202}` | false |

## 참고: 2일로 바꿀 때 당일출고가 꺼짐

18:34:28에 당일출고가 켜져 있던 상품(16311714592, active=true·15시, 판매중지)에 아래 요청을 보냈습니다.
(14초 뒤 18:34:42에 보낸 당일 켜기 요청이 위 표의 첫 줄입니다.)

```json
{"sellerProductId": 16311714592, "outboundShippingTimeDay": 2, "sameDayShipping": {"active": false, "cutOffTimeHour": 15, "cutOffTimeMinute": 0}}
```

응답은 HTTP 200(code 오류 아님, 본문 기록 없음)이었고, 재조회 결과 두 옵션 모두
`{"outboundShippingTimeDay": 2, "sameDayShipping": {"active": false, "cutOffTimeHour": 0, "cutOffTimeMinute": 0, "cutOffTimeZone": ""}}`였습니다.
즉 2일로 바꾸면 당일출고가 꺼지고 마감 시각이 0시로 지워집니다. 요청에 `outboundShippingTimeDay: 2`가 같이 들어 있어서,
`active: false`만 따로 보냈을 때의 동작은 시험하지 않았습니다.

## 전체 요청 시각표 (2026-10-07 KST, partial API 쓰기 요청 전부)

시각은 서버 백업/작업 기록 기준입니다. 날치알 시험(⑥~⑨)은 스크립트가 시각을 남기지 않아 정확한 초 단위 기록이 없습니다.
"응답 본문 기록 없음"은 그 시점 코드가 성공 여부(code가 오류가 아님)만 남겼다는 뜻입니다.

| # | 시각 | 상품 (sellerProductId) | 보낸 outboundShippingTimeDay | 보낸 sameDayShipping | 응답 | 재조회 (items) |
|---|---|---|---|---|---|---|
| ① | 18:34:28 | 가오리 날개 (16311714592) | 2 | `{"active":false,"cutOffTimeHour":15,"cutOffTimeMinute":0}` | HTTP 200, code 오류 아님 (본문 기록 없음) | 2 / active false / 0시 (두 옵션) |
| ② | 18:34:42 | 가오리 날개 (16311714592) | 1 | `{"active":true,"cutOffTimeHour":15,"cutOffTimeMinute":0}` | HTTP 200, code 오류 아님 (본문 기록 없음) | 1 / active false / 0시 |
| ③ | 18:48:30 | 가오리 날개 (16311714592) | 1 | `{"active":true,"cutOffTimeHour":15,"cutOffTimeMinute":0,"cutOffTimeZone":"KR"}` | `{"code":"SUCCESS","message":"","data":16311714592}` | 1 / active false / 0시 |
| ④ | 18:56:24 | 사각유부 (15220801202) | 1 | `{"active":true,"cutOffTimeHour":10,"cutOffTimeMinute":0,"cutOffTimeZone":"KR"}` | `{"code":"SUCCESS","message":"","data":15220801202}` | 1 / active false / 0시 |
| ⑤ | 18:56:29 | 사각유부 (15220801202) | 2 | `{"active":false,"cutOffTimeHour":10,"cutOffTimeMinute":0}` | HTTP 200, code 오류 아님 (본문 기록 없음) | 2 / active false / 0시 |
| ⑥ | 19시경 | 날치알 골드 (14946556130) | 1 | `{"active":true,"cutOffTimeHour":15,"cutOffTimeMinute":0,"cutOffTimeZone":"KR"}` (A) | `{"code":"SUCCESS","message":"","data":14946556130}` | 1 / active false / 0시 |
| ⑦ | 19시경 | 날치알 골드 (14946556130) | 객체로 보냄 (B1) | `outboundShippingTimeDay` 객체 안 | HTTP 400 Integer 역직렬화 오류 | 1 / active false (변화 없음) |
| ⑧ | 19시경 | 날치알 골드 (14946556130) | 1 | `"outboundShippingTimeDay.sameDayShipping"` 키로 보냄 (B2) | `{"code":"SUCCESS","message":"","data":14946556130}` | 1 / active false / 0시 |
| ⑨ | 19시경 | 날치알 골드 (14946556130) | 2 | `{"active":false,"cutOffTimeHour":10,"cutOffTimeMinute":0}` (원복) | `{"code":"SUCCESS","message":"","data":14946556130}` | 2 / active false / 0시 |

