import os
import json
import time
import uuid
from datetime import datetime, timedelta, timezone
from threading import Lock, Thread
from concurrent.futures import ThreadPoolExecutor

from typing import Optional

from fastapi import APIRouter, Query
from pydantic import BaseModel

from apis import coupang_api

# ==========================================
# 🧊 냉동제품 출고 소요일 — 쿠팡 전용
# 쿠팡 상품명에 "냉동"이 들어간 상품을 모아서 출고 소요일을 "2일(출고 중단)" ↔ "당일 출고"로 수동 전환한다.
# 반영은 "상품 수정(승인불필요)" partial API만 쓴다(재심사 없음). 반영 직전 값은 백업 파일로 남기고,
# 반영 후에는 상품을 다시 조회해서 실제로 바뀌었는지 확인한 결과를 항목별로 돌려준다.
# 반영 작업은 상품 수 × 3회(조회/수정/재조회) 호출이라 Cloudflare 터널 응답 제한(100초)을 넘길 수 있어
# 백그라운드 스레드로 돌리고, 프론트는 job id로 진행 상황을 폴링한다.
# ==========================================

router = APIRouter()

SAMEDAY_UNSUPPORTED = ("당일 출고는 Wing에서 직접 켜야 합니다 — 쿠팡 승인불필요 수정 API는 당일출고 켜기 요청에 "
                       "SUCCESS로 응답하지만 실제로 반영하지 않습니다(2026-10-07 실측). 'Wing 당일 출고 복원 목록'을 사용하세요.")

LIST_FILE = "frozen_shipping_list.json"          # {"excluded": {id: name}, "added": {id: name}}
STATE_FILE = "frozen_shipping_state.json"        # {"sameday_cutoff": {id: {"hour", "minute"}}} — 원래 당일 마감시각 기억
BACKUP_DIR = "frozen_shipping_backups"
MAX_BACKUPS = 30
CALL_INTERVAL_SEC = 0.5  # 쿠팡 API 호출 간격 (공식 문서에 속도 제한 수치가 없어 보수적으로)
PRODUCT_LIST_TTL_SEC = 600

KST = timezone(timedelta(hours=9))
_lock = Lock()
_apply_lock = Lock()  # 반영/복원은 동시에 하나만
_jobs = {}
_product_cache = {"at": 0.0, "data": []}


def _now_str():
    return datetime.now(KST).strftime("%Y-%m-%d %H:%M:%S")


def _load_json(path, default):
    if not os.path.exists(path):
        return default
    try:
        with open(path, "r", encoding="utf-8") as f:
            return json.load(f)
    except Exception as e:
        print(f"[ERR] {path} load failed: {e}")
        return default


def _save_json(path, data):
    with open(path, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)


def _load_list():
    data = _load_json(LIST_FILE, {})
    return {"excluded": data.get("excluded") or {}, "added": data.get("added") or {}}


def _all_coupang_products(force=False):
    if force or not _product_cache["data"] or time.time() - _product_cache["at"] > PRODUCT_LIST_TTL_SEC:
        products = coupang_api.get_coupang_products()
        if products:
            _product_cache["data"] = products
            _product_cache["at"] = time.time()
    return _product_cache["data"]


def _remember_cutoff(pid, same_day):
    """당일출고가 켜져 있는 걸 본 적이 있으면 그 마감시각을 기억해 둔다 — '당일로 되돌리기' 때 복원용."""
    if not same_day or not same_day.get("active") or same_day.get("hour") is None:
        return
    with _lock:
        state = _load_json(STATE_FILE, {})
        cut = state.setdefault("sameday_cutoff", {})
        new = {"hour": same_day["hour"], "minute": same_day.get("minute") or 0}
        if cut.get(str(pid)) != new:
            cut[str(pid)] = new
            _save_json(STATE_FILE, state)


def _mode_of(days, same_day):
    if days == 1 and same_day and same_day.get("active"):
        return "sameday"
    if days == 1:
        return "d1"
    if days is None:
        return "unknown"
    return f"{days}day"


def _snapshot(pid, name):
    detail = coupang_api.get_coupang_product_detail(pid)
    if not detail:
        return None
    st = coupang_api.extract_shipping_state(detail)
    _remember_cutoff(pid, st["same_day"])
    return {
        "seller_product_id": str(pid),
        "name": name or detail.get("sellerProductName", ""),
        "status_name": detail.get("statusName", ""),
        "days": st["days"],
        "same_day": st["same_day"],
        "uniform": st["uniform"],
        "location": st["location"],
        "option_count": len(detail.get("items") or []),
        "vendor_item_ids": [it.get("vendorItemId") for it in (detail.get("items") or []) if it.get("vendorItemId")],
        "mode": _mode_of(st["days"], st["same_day"]),
    }


def _sale_state(vendor_item_ids):
    """옵션별 판매 상태를 모아 상품 단위로 판정한다.
    on: 판매 중인 옵션 중 재고가 있는 게 하나라도 있음 / soldout: 판매 중인 옵션은 있지만 재고가 모두 0 /
    stopped: 판매 중인 옵션이 하나도 없음 / unknown: 조회 실패로 판단 불가.
    옵션 일부만 판매 중이어도 상품은 판매 중으로 본다(그 옵션으로 주문이 들어오므로)."""
    items, failed = [], 0
    for vid in vendor_item_ids:
        data = coupang_api.get_coupang_item_inventory(vid)
        time.sleep(0.15)
        on_sale = data.get("onSale") if isinstance(data, dict) else None
        if on_sale is None:
            failed += 1
            items.append({"vendorItemId": vid, "onSale": None, "amountInStock": None})
            continue
        if isinstance(on_sale, str):
            on_sale = on_sale.strip().lower() in ("true", "y", "yes", "1")
        items.append({"vendorItemId": vid, "onSale": bool(on_sale), "amountInStock": data.get("amountInStock")})
    on = [i for i in items if i["onSale"]]
    in_stock = [i for i in on if (i["amountInStock"] or 0) > 0]
    if in_stock:
        status = "on"
    elif on:
        status = "soldout"
    elif failed:
        status = "unknown"
    else:
        status = "stopped"
    return {"status": status, "on_sale": len(on), "total": len(items), "failed": failed, "items": items}


def _coupang_error(prefix):
    e = coupang_api.LAST_ERROR
    if not e:
        return prefix
    return f"{prefix} — {e.get('where', '')}: HTTP {e.get('status')} {e.get('message', '')}"


def _row_of(pid, name, lst, cutoffs, with_sale=True):
    snap = _snapshot(pid, name)
    if not snap:
        return None
    if with_sale:
        snap["sale"] = _sale_state(snap["vendor_item_ids"])
    snap["source"] = "added" if pid in lst["added"] else "auto"
    snap["remembered_cutoff"] = cutoffs.get(pid) or (
        {"hour": snap["same_day"]["hour"], "minute": snap["same_day"].get("minute") or 0}
        if snap["mode"] == "sameday" else None)
    return snap


# ---------- 목록 조회 (백그라운드 + 캐시) ----------
# 냉동 상품마다 상세 조회 1번 + 옵션마다 판매상태 조회 1번이 필요하다. 쿠팡 상품 목록 API에는 판매상태 필터가
# 없어서(승인상태 status만 있음) 상세 조회 전에 걸러낼 수 없다. 실측 상세 조회만으로 122개에 93.4초였다.
# 그래서 조회는 백그라운드 스레드로 돌리고, 결과는 캐시 파일에 남겨 탭을 열면 바로 마지막 결과를 보여준다.
# 캐시가 오래됐거나(10분) 새로고침을 누르면 백그라운드 재조회를 시작하고, 프론트는 진행 상황만 폴링한다.
CACHE_FILE = "frozen_shipping_cache.json"
LIST_REFRESH_TTL_SEC = 600
_refresh = {"running": False, "done": 0, "total": 0, "error": None, "started_at": None, "finished_at": None}
_refresh_lock = Lock()
REFRESH_WORKERS = 2


def _load_cache():
    return _load_json(CACHE_FILE, {"rows": [], "failed": [], "checked_at": "", "checked_ts": 0, "total_products": 0, "elapsed_sec": None})


def _save_cache(cache):
    with _lock:
        _save_json(CACHE_FILE, cache)


def _update_cache_rows(snaps):
    """반영/추가 후 바뀐 상품만 캐시에 덮어쓴다(전체 재조회 없이)."""
    if not snaps:
        return
    cache = _load_cache()
    by_id = {r["seller_product_id"]: r for r in cache["rows"]}
    for snap in snaps:
        old = by_id.get(snap["seller_product_id"], {})
        by_id[snap["seller_product_id"]] = {**old, **snap}
    cache["rows"] = sorted(by_id.values(), key=lambda r: r.get("name", ""))
    _save_cache(cache)


def _run_refresh():
    t0 = time.time()
    try:
        products = _all_coupang_products(force=True)
        if not products:
            _refresh["error"] = _coupang_error("쿠팡 상품 목록을 가져오지 못했습니다")
            return
        lst = _load_list()
        by_id = {str(p["sellerProductId"]): p["sellerProductName"] for p in products}
        targets = {pid: name for pid, name in by_id.items() if "냉동" in name and pid not in lst["excluded"]}
        for pid, name in lst["added"].items():
            if pid not in lst["excluded"]:
                targets[pid] = by_id.get(pid, name)
        _refresh["total"] = len(targets)

        cutoffs = _load_json(STATE_FILE, {}).get("sameday_cutoff", {})
        rows, failed = [], []
        done_lock = Lock()

        def work(item):
            pid, name = item
            err = None
            try:
                row = _row_of(pid, name, lst, cutoffs)
                if not row:
                    e = dict(coupang_api.LAST_ERROR)
                    err = f"HTTP {e.get('status')} {e.get('message', '')}".strip() if e else "응답 없음"
            except Exception as e:
                row, err = None, f"{type(e).__name__}: {e}"
            with done_lock:
                if row:
                    rows.append(row)
                else:
                    failed.append({"seller_product_id": pid, "name": name, "error": err})
                _refresh["done"] += 1

        # 2개씩 동시에 조회한다(각 작업 안에서 호출마다 0.15초 간격 → 전체 초당 약 4~6회).
        # 쿠팡 문서에 속도 제한 수치가 없어 보수적으로 2로 둔다. 429가 나면 실패 목록에 원인이 그대로 표시된다.
        with ThreadPoolExecutor(max_workers=REFRESH_WORKERS) as pool:
            list(pool.map(work, sorted(targets.items(), key=lambda x: x[1])))
        rows.sort(key=lambda r: r.get("name", ""))
        _save_cache({"rows": rows, "failed": failed, "checked_at": _now_str(), "checked_ts": time.time(),
                     "total_products": len(products), "elapsed_sec": round(time.time() - t0, 1)})
        if not rows and failed:
            _refresh["error"] = f"냉동 상품 {len(failed)}개 상세 조회가 모두 실패했습니다 — 예: {failed[0]['error']}"
    except Exception as e:
        _refresh["error"] = f"{type(e).__name__}: {e}"
    finally:
        _refresh["running"] = False
        _refresh["finished_at"] = _now_str()


def _start_refresh():
    with _refresh_lock:
        if _refresh["running"]:
            return
        _refresh.update({"running": True, "done": 0, "total": 0, "error": None, "started_at": _now_str(), "finished_at": None})
    Thread(target=_run_refresh, daemon=True).start()


@router.get("/api/frozen-shipping/products")
def get_frozen_products(refresh: bool = False):
    """캐시된 마지막 조회 결과 + 백그라운드 재조회 진행 상황을 바로 돌려준다(오래 걸리는 작업은 여기서 안 함)."""
    cache = _load_cache()
    if refresh or not cache["checked_ts"] or time.time() - cache["checked_ts"] > LIST_REFRESH_TTL_SEC:
        _start_refresh()
    lst = _load_list()
    cutoffs = _load_json(STATE_FILE, {}).get("sameday_cutoff", {})
    rows = []
    for r in cache["rows"]:
        pid = r["seller_product_id"]
        if pid in lst["excluded"] or (pid not in lst["added"] and "냉동" not in r.get("name", "")):
            continue  # 제외했거나, 수동 추가를 취소한 상품
        r["source"] = "added" if pid in lst["added"] else "auto"
        r["remembered_cutoff"] = cutoffs.get(pid) or (
            {"hour": r["same_day"]["hour"], "minute": r["same_day"].get("minute") or 0} if r.get("mode") == "sameday" else None)
        rows.append(r)
    excluded = [{"seller_product_id": pid, "name": name} for pid, name in lst["excluded"].items()]
    return {"status": "success", "data": rows, "failed": cache["failed"], "excluded": excluded,
            "total_products": cache["total_products"], "checked_at": cache["checked_at"],
            "elapsed_sec": cache.get("elapsed_sec"), "refresh": dict(_refresh)}


@router.get("/api/frozen-shipping/search")
def search_coupang_products(q: str = Query(..., min_length=1)):
    q = q.strip()
    hits = [{"seller_product_id": str(p["sellerProductId"]), "name": p["sellerProductName"]}
            for p in _all_coupang_products() if q in p["sellerProductName"]]
    return {"status": "success", "data": hits[:50]}


class ListItemIn(BaseModel):
    seller_product_id: str
    name: str = ""


@router.post("/api/frozen-shipping/added")
def add_product(payload: ListItemIn):
    with _lock:
        lst = _load_list()
        lst["added"][payload.seller_product_id] = payload.name
        lst["excluded"].pop(payload.seller_product_id, None)
        _save_json(LIST_FILE, lst)
    coupang_api.LAST_ERROR.clear()
    row = _row_of(payload.seller_product_id, payload.name, lst, _load_json(STATE_FILE, {}).get("sameday_cutoff", {}))
    if not row:
        return {"status": "error", "message": _coupang_error("목록에는 추가했지만 상품 조회에 실패했습니다")}
    _update_cache_rows([row])
    return {"status": "success"}


@router.delete("/api/frozen-shipping/added/{seller_product_id}")
def remove_added(seller_product_id: str):
    with _lock:
        lst = _load_list()
        lst["added"].pop(seller_product_id, None)
        _save_json(LIST_FILE, lst)
    return {"status": "success"}


@router.post("/api/frozen-shipping/excluded")
def exclude_product(payload: ListItemIn):
    with _lock:
        lst = _load_list()
        lst["excluded"][payload.seller_product_id] = payload.name
        lst["added"].pop(payload.seller_product_id, None)
        _save_json(LIST_FILE, lst)
    return {"status": "success"}


@router.delete("/api/frozen-shipping/excluded/{seller_product_id}")
def unexclude_product(seller_product_id: str):
    with _lock:
        lst = _load_list()
        lst["excluded"].pop(seller_product_id, None)
        _save_json(LIST_FILE, lst)
    if not any(r["seller_product_id"] == seller_product_id for r in _load_cache()["rows"]):
        row = _row_of(seller_product_id, "", lst, _load_json(STATE_FILE, {}).get("sameday_cutoff", {}))
        _update_cache_rows([row] if row else [])
    return {"status": "success"}


# ---------- 반영 / 복원 ----------
def _target_spec(target, days, default_cutoff, pid, before):
    """목표 상태(days, same_day)를 만든다. 실패 시 (None, 사유).
    당일 출고 켜기(target=sameday)는 쿠팡 partial API가 SUCCESS 응답 후 무시해서 지원하지 않는다(apply에서 막음)."""
    if target != "hold":
        return None, SAMEDAY_UNSUPPORTED
    prev = (before or {}).get("same_day") or {}
    # 마감시각 값은 건드리지 않고 active만 끈다(쿠팡이 0시로 지우긴 함) — 원래 시각은 백업에 남는다
    return {"days": days, "same_day": {"active": False, "hour": prev.get("hour") or 10, "minute": prev.get("minute") or 0}}, None


def _matches(snap, spec):
    if not snap or not snap["uniform"] or snap["days"] != spec["days"]:
        return False
    sd = snap["same_day"] or {}
    if bool(sd.get("active")) != spec["same_day"]["active"]:
        return False
    return not spec["same_day"]["active"] or sd.get("hour") == spec["same_day"]["hour"]


def _save_backup(backup):
    os.makedirs(BACKUP_DIR, exist_ok=True)
    _save_json(os.path.join(BACKUP_DIR, f"{backup['id']}.json"), backup)
    files = sorted(f for f in os.listdir(BACKUP_DIR) if f.endswith(".json"))
    for old in files[:-MAX_BACKUPS]:
        try:
            os.remove(os.path.join(BACKUP_DIR, old))
        except OSError:
            pass


def _run_job(job, items):
    """items: [{"pid", "name", "spec_fn": before -> (spec, err)}]"""
    backup = {"id": job["backup_id"], "created_at": _now_str(), "action": job["action"], "label": job["label"], "entries": []}
    try:
        for it in items:
            res = {"seller_product_id": it["pid"], "name": it["name"], "ok": False, "message": "", "before": None, "after": None}
            job["results"].append(res)
            coupang_api.LAST_ERROR.clear()
            before = _snapshot(it["pid"], it["name"])
            time.sleep(CALL_INTERVAL_SEC)
            if not before:
                res["message"] = _coupang_error("반영 전 조회 실패")
                continue
            res["before"] = before
            spec, err = it["spec_fn"](before)
            if err:
                res["message"] = err
                continue
            if _matches(before, spec):
                res["ok"], res["message"], res["after"] = True, "변경 불필요(이미 같은 값)", before
                continue
            backup["entries"].append({"seller_product_id": it["pid"], "name": before["name"],
                                      "days": before["days"], "same_day": before["same_day"]})
            _save_backup(backup)  # 쿠팡에 쓰기 전에 먼저 백업이 디스크에 있어야 한다
            ok, msg = coupang_api.update_coupang_shipping_partial(it["pid"], spec["days"], spec["same_day"])
            time.sleep(CALL_INTERVAL_SEC)
            if not ok:
                res["message"] = msg
                continue
            after = _snapshot(it["pid"], it["name"])
            time.sleep(CALL_INTERVAL_SEC)
            res["after"] = after
            if _matches(after, spec):
                res["ok"], res["message"] = True, "반영 확인"
            else:
                res["message"] = f"API는 성공했지만 재조회 값이 목표와 다릅니다 — {msg}"
    except Exception as e:
        job["error"] = f"{type(e).__name__}: {e}"
    finally:
        backup["results"] = [{k: r[k] for k in ("seller_product_id", "name", "ok", "message")} for r in job["results"]]
        if backup["entries"]:
            _save_backup(backup)
        else:
            job["backup_id"] = None
        _update_cache_rows([r["after"] for r in job["results"] if r.get("after")])
        job["done"] = True
        job["finished_at"] = _now_str()
        _apply_lock.release()


def _start_job(action, label, items):
    if not _apply_lock.acquire(blocking=False):
        return {"status": "error", "message": "다른 반영/복원 작업이 진행 중입니다. 끝난 뒤 다시 시도하세요."}
    job_id = uuid.uuid4().hex[:12]
    job = {"id": job_id, "action": action, "label": label, "total": len(items), "results": [], "done": False,
           "error": None, "started_at": _now_str(), "finished_at": None,
           "backup_id": datetime.now(KST).strftime("%Y%m%d-%H%M%S") + "-" + job_id[:4]}
    _jobs[job_id] = job
    for old in list(_jobs)[:-20]:
        _jobs.pop(old, None)
    Thread(target=_run_job, args=(job, items), daemon=True).start()
    return {"status": "success", "job_id": job_id}


class ApplyIn(BaseModel):
    target: str  # "hold"(출고 중단: N일) | "sameday"(당일 출고)
    seller_product_ids: list[str]
    days: int = 2
    default_cutoff_hour: Optional[int] = None


@router.post("/api/frozen-shipping/apply")
def apply_shipping(payload: ApplyIn):
    if payload.target == "sameday":
        return {"status": "error", "message": SAMEDAY_UNSUPPORTED}
    if payload.target != "hold":
        return {"status": "error", "message": "target은 hold여야 합니다."}
    if payload.target == "hold" and not (2 <= payload.days <= 20):
        return {"status": "error", "message": "출고 소요일은 2~20일 사이로 입력하세요."}
    if payload.default_cutoff_hour is not None and not (10 <= payload.default_cutoff_hour <= 23):
        return {"status": "error", "message": "당일 마감시각은 10~23시만 가능합니다(쿠팡 제한)."}
    if not payload.seller_product_ids:
        return {"status": "error", "message": "반영할 상품을 선택하세요."}

    names = {str(p["sellerProductId"]): p["sellerProductName"] for p in _all_coupang_products()}
    items = []
    for pid in payload.seller_product_ids:
        pid = str(pid)
        items.append({"pid": pid, "name": names.get(pid, ""),
                      "spec_fn": (lambda before, pid=pid: _target_spec(payload.target, payload.days, payload.default_cutoff_hour, pid, before))})
    label = f"{payload.days}일(출고 중단)로 변경" if payload.target == "hold" else "당일 출고로 되돌리기"
    return _start_job(payload.target, label, items)


class RestoreIn(BaseModel):
    backup_id: str
    seller_product_ids: Optional[list[str]] = None


@router.post("/api/frozen-shipping/restore")
def restore_backup(payload: RestoreIn):
    path = os.path.join(BACKUP_DIR, f"{os.path.basename(payload.backup_id)}.json")
    backup = _load_json(path, None)
    if not backup:
        return {"status": "error", "message": "백업 파일을 찾을 수 없습니다."}
    wanted = set(payload.seller_product_ids or [])
    items, wing_needed = [], []
    for e in backup["entries"]:
        if wanted and e["seller_product_id"] not in wanted:
            continue
        if e["days"] is None:
            continue
        if (e.get("same_day") or {}).get("active"):
            # API로 당일출고를 켤 수 없으므로 복원 대상에서 빼고 Wing 복원 목록으로 안내한다
            wing_needed.append(f"{e['name']} ({e['same_day'].get('hour')}시 마감)")
            continue
        spec = {"days": e["days"], "same_day": e["same_day"] or {"active": False, "hour": 10, "minute": 0}}
        items.append({"pid": e["seller_product_id"], "name": e["name"], "spec_fn": (lambda before, spec=spec: (spec, None))})
    if not items:
        msg = "API로 복원할 수 있는 항목이 없습니다."
        if wing_needed:
            msg += f" 당일 출고였던 {len(wing_needed)}개는 Wing에서 직접 켜야 합니다: " + ", ".join(wing_needed)
        return {"status": "error", "message": msg}
    result = _start_job("restore", f"백업 {backup['id']} 복원", items)
    result["wing_needed"] = wing_needed
    return result


def _original_cutoffs():
    """상품별 '원래 당일 마감시각'. 2일로 바꾸기 직전 백업(최신 우선)을 먼저 쓰고,
    백업이 없으면 탭이 당일출고 켜진 상태를 조회하면서 기억해 둔 값(frozen_shipping_state.json)을 쓴다."""
    out = {}
    if os.path.isdir(BACKUP_DIR):
        for f in sorted(os.listdir(BACKUP_DIR), reverse=True):
            b = _load_json(os.path.join(BACKUP_DIR, f), None) if f.endswith(".json") else None
            for e in (b or {}).get("entries") or []:
                sd = e.get("same_day") or {}
                if sd.get("active") and e["seller_product_id"] not in out:
                    out[e["seller_product_id"]] = {"hour": sd.get("hour"), "source": "backup", "at": b.get("created_at")}
    for pid, cut in _load_json(STATE_FILE, {}).get("sameday_cutoff", {}).items():
        out.setdefault(pid, {"hour": cut.get("hour"), "source": "observed", "at": None})
    return out


@router.get("/api/frozen-shipping/wing-restore-list")
def wing_restore_list():
    """Wing에서 당일 출고를 직접 켜야 할 상품 목록 — 지금 당일 출고가 아닌 냉동 상품 + 원래 마감시각.
    (쿠팡 partial API는 당일출고 켜기를 SUCCESS로 응답하고 무시한다 — 2026-10-07 실측, docs/coupang_sameday_inquiry.md)"""
    cache = _load_cache()
    lst = _load_list()
    cutoffs = _original_cutoffs()
    rows = []
    for r in cache["rows"]:
        pid = r["seller_product_id"]
        if pid in lst["excluded"] or (pid not in lst["added"] and "냉동" not in r.get("name", "")):
            continue
        if r.get("mode") == "sameday":
            continue
        rows.append({"seller_product_id": pid, "name": r.get("name", ""), "mode": r.get("mode"), "days": r.get("days"),
                     "sale": r.get("sale"), "original_cutoff": cutoffs.get(pid)})
    return {"status": "success", "data": rows, "checked_at": cache["checked_at"]}


@router.get("/api/frozen-shipping/jobs/{job_id}")
def get_job(job_id: str):
    job = _jobs.get(job_id)
    if not job:
        return {"status": "error", "message": "작업을 찾을 수 없습니다(서버 재시작 시 사라짐). 백업 목록에서 결과를 확인하세요."}
    return {"status": "success", "data": job}


@router.get("/api/frozen-shipping/backups")
def list_backups():
    if not os.path.isdir(BACKUP_DIR):
        return {"status": "success", "data": []}
    out = []
    for f in sorted(os.listdir(BACKUP_DIR), reverse=True):
        if not f.endswith(".json"):
            continue
        b = _load_json(os.path.join(BACKUP_DIR, f), None)
        if not b:
            continue
        results = b.get("results") or []
        out.append({"id": b["id"], "created_at": b.get("created_at"), "label": b.get("label"),
                    "entry_count": len(b.get("entries") or []),
                    "ok_count": sum(1 for r in results if r.get("ok")),
                    "fail_count": sum(1 for r in results if not r.get("ok")),
                    "entries": b.get("entries") or []})
    return {"status": "success", "data": out}
