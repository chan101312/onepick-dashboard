import os
import json
import time
import uuid
from datetime import datetime, timedelta, timezone
from threading import Lock, Thread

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
        "mode": _mode_of(st["days"], st["same_day"]),
    }


@router.get("/api/frozen-shipping/products")
def get_frozen_products(refresh: bool = False):
    products = _all_coupang_products(force=refresh)
    if not products:
        return {"status": "error", "message": "쿠팡 상품 목록을 가져오지 못했습니다. 서버 로그의 [쿠팡 재고조회] 라인을 확인하세요."}
    lst = _load_list()
    by_id = {str(p["sellerProductId"]): p["sellerProductName"] for p in products}
    targets = {pid: name for pid, name in by_id.items() if "냉동" in name and pid not in lst["excluded"]}
    for pid, name in lst["added"].items():
        if pid not in lst["excluded"]:
            targets[pid] = by_id.get(pid, name)

    cutoffs = _load_json(STATE_FILE, {}).get("sameday_cutoff", {})
    rows, failed = [], []
    for pid, name in sorted(targets.items(), key=lambda x: x[1]):
        snap = _snapshot(pid, name)
        time.sleep(0.15)
        if not snap:
            failed.append({"seller_product_id": pid, "name": name})
            continue
        snap["source"] = "added" if pid in lst["added"] else "auto"
        snap["remembered_cutoff"] = cutoffs.get(pid) or (
            {"hour": snap["same_day"]["hour"], "minute": snap["same_day"].get("minute") or 0}
            if snap["mode"] == "sameday" else None)
        rows.append(snap)
    excluded = [{"seller_product_id": pid, "name": name} for pid, name in lst["excluded"].items()]
    return {"status": "success", "data": rows, "failed": failed, "excluded": excluded,
            "total_products": len(products), "checked_at": _now_str()}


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
    return {"status": "success"}


# ---------- 반영 / 복원 ----------
def _target_spec(target, days, default_cutoff, pid, before):
    """목표 상태(days, same_day)를 만든다. 실패 시 (None, 사유)."""
    if target == "hold":
        prev = (before or {}).get("same_day") or {}
        # 마감시각 값은 건드리지 않고 active만 끈다 — 되돌릴 때 원래 시각을 그대로 쓰기 위함
        return {"days": days, "same_day": {"active": False, "hour": prev.get("hour") or 10, "minute": prev.get("minute") or 0}}, None
    cut = _load_json(STATE_FILE, {}).get("sameday_cutoff", {}).get(str(pid))
    if not cut and default_cutoff is not None:
        cut = {"hour": default_cutoff, "minute": 0}
    if not cut:
        return None, "원래 당일 마감시각 기록이 없습니다 — '기본 마감시각'을 입력하고 다시 반영하세요."
    return {"days": 1, "same_day": {"active": True, "hour": cut["hour"], "minute": 0}}, None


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
            before = _snapshot(it["pid"], it["name"])
            time.sleep(CALL_INTERVAL_SEC)
            if not before:
                res["message"] = "반영 전 조회 실패"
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
                res["message"] = "API는 성공했지만 재조회 값이 목표와 다릅니다 — 쿠팡 반영 지연 또는 옵션별 값 차이 확인 필요"
    except Exception as e:
        job["error"] = f"{type(e).__name__}: {e}"
    finally:
        backup["results"] = [{k: r[k] for k in ("seller_product_id", "name", "ok", "message")} for r in job["results"]]
        if backup["entries"]:
            _save_backup(backup)
        else:
            job["backup_id"] = None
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
    if payload.target not in ("hold", "sameday"):
        return {"status": "error", "message": "target은 hold 또는 sameday여야 합니다."}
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
    items = []
    for e in backup["entries"]:
        if wanted and e["seller_product_id"] not in wanted:
            continue
        if e["days"] is None:
            continue
        spec = {"days": e["days"], "same_day": e["same_day"] or {"active": False, "hour": 10, "minute": 0}}
        items.append({"pid": e["seller_product_id"], "name": e["name"], "spec_fn": (lambda before, spec=spec: (spec, None))})
    if not items:
        return {"status": "error", "message": "복원할 항목이 없습니다."}
    return _start_job("restore", f"백업 {backup['id']} 복원", items)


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
