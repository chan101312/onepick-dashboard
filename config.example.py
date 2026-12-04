"""
로컬에서만 사용하는 설정 예시 파일입니다.

- 실제 실행 시에는 이 파일을 복사해서 `config.py`를 만들고, 키 값을 채우세요.
- `config.py`는 `.gitignore`에 의해 커밋되지 않습니다.
"""

# -------------------------
# Naver Commerce API
# -------------------------
NAVER_COMMERCE_CLIENT_ID = "YOUR_NAVER_COMMERCE_CLIENT_ID"
NAVER_COMMERCE_CLIENT_SECRET = "YOUR_NAVER_COMMERCE_CLIENT_SECRET"

# -------------------------
# Naver Search OpenAPI (Datalab / Shop search)
# -------------------------
NAVER_SEARCH_CLIENT_ID = "YOUR_NAVER_SEARCH_CLIENT_ID"
NAVER_SEARCH_CLIENT_SECRET = "YOUR_NAVER_SEARCH_CLIENT_SECRET"

# -------------------------
# Naver Ads API (KeywordTool)
# -------------------------
NAVER_AD_LICENSE = "YOUR_NAVER_AD_LICENSE"
NAVER_AD_SECRET = "YOUR_NAVER_AD_SECRET"
NAVER_AD_CUSTOMER_ID = "YOUR_NAVER_AD_CUSTOMER_ID"

# -------------------------
# Coupang OpenAPI
# -------------------------
COUPANG_VENDOR_ID = "YOUR_COUPANG_VENDOR_ID"
COUPANG_ACCESS_KEY = "YOUR_COUPANG_ACCESS_KEY"
COUPANG_SECRET_KEY = "YOUR_COUPANG_SECRET_KEY"

# -------------------------
# LotteON OpenAPI
# -------------------------
LOTTEON_OPENAPI_KEY = "YOUR_LOTTEON_OPENAPI_KEY"

# -------------------------
# 대시보드 API 키 (/api/* 전체 인증, 요청 헤더 X-API-Key)
# 생성 예: python -c "import secrets; print(secrets.token_urlsafe(32))"
# 비어 있으면 서버가 모든 /api 요청을 503으로 막는다.
# -------------------------
DASHBOARD_API_KEY = ""

