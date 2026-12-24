"""Lot-level supplier shortage rules, state, audit, and retender helpers."""

from __future__ import annotations

import sqlite3
import json
import uuid
import hashlib
from datetime import datetime, timedelta
from pathlib import Path
from types import SimpleNamespace


CLOSED = ("liubiao", "feibiao")
PHASES = {"registration": "报名截止", "opening": "开标响应", "qualification": "资格审查",
          "compliance": "符合性审查", "evaluation": "评审", "other": "其他"}
ALL_CLOSED = {"liubiao": "全部采购包已流标", "feibiao": "全部采购包已废标",
              "terminated": "全部采购包已结束（含流标和废标）"}

DEFAULT_MINIMUMS = {
    "公开招标": 3,
    "竞争性磋商": 3,
    "竞争性谈判": 3,
    "邀请招标": 3,
    "网上竞价": 3,
    "单一来源": 1,
    "遴选": 3,
    "直选": 1,
}


class ValidationError(ValueError):
    """A stable client-facing supplier risk validation error."""


def normalize_minimums(value) -> dict[str, int]:
    if not isinstance(value, dict) or set(value) != set(DEFAULT_MINIMUMS):
        raise ValidationError("采购方式供应商数量规则不完整")
    normalized = {}
    for method in DEFAULT_MINIMUMS:
        minimum = value[method]
        if isinstance(minimum, bool) or not isinstance(minimum, int) or not 1 <= minimum <= 99:
            raise ValidationError(f"{method}最低供应商数量必须为1至99的整数")
        normalized[method] = minimum
    return normalized


def effective_minimum(settings, project_method, control=None) -> tuple[int, str]:
    override = getattr(control, "minimum_supplier_override", None) if control else None
    if override is not None:
        if isinstance(override, bool) or not isinstance(override, int) or not 1 <= override <= 99:
            raise ValidationError("包级最低供应商数量必须为1至99的整数")
        if not str(getattr(control, "override_basis", "") or "").strip():
            raise ValidationError("包级规则必须填写调整依据")
        return override, "lot"
    configured = (settings or {}).get("supplier_minimums", DEFAULT_MINIMUMS)
    minimums = normalize_minimums(configured)
    if project_method not in minimums:
        return None, "unconfigured"
    return minimums[project_method], "method"


def _schema_sql(connection) -> None:
    connection.executescript(
        """
        CREATE TABLE IF NOT EXISTS lot_procurement_controls (
            lot_id INTEGER PRIMARY KEY,
            status TEXT NOT NULL DEFAULT 'active',
            procurement_method TEXT,
            minimum_supplier_override INTEGER,
            override_basis TEXT,
            terminated_source TEXT,
            terminated_reason TEXT,
            terminated_at TEXT,
            required_count_snapshot INTEGER,
            actual_count_snapshot INTEGER,
            response_count_snapshot INTEGER,
            deadline_snapshot TEXT,
            root_lot_id INTEGER,
            previous_lot_id INTEGER,
            round_number INTEGER NOT NULL DEFAULT 1,
            updated_at TEXT,
            FOREIGN KEY(lot_id) REFERENCES project_lots(id) ON DELETE CASCADE,
            FOREIGN KEY(root_lot_id) REFERENCES project_lots(id),
            FOREIGN KEY(previous_lot_id) REFERENCES project_lots(id)
        );
        CREATE TABLE IF NOT EXISTS lot_supplier_events (
            id INTEGER PRIMARY KEY,
            event_key TEXT NOT NULL UNIQUE,
            project_id INTEGER NOT NULL,
            lot_id INTEGER,
            event_type TEXT NOT NULL,
            payload_json TEXT NOT NULL,
            mail_status TEXT NOT NULL DEFAULT 'none',
            mail_attempts INTEGER NOT NULL DEFAULT 0,
            mail_last_error TEXT,
            sent_at TEXT,
            created_at TEXT NOT NULL,
            FOREIGN KEY(project_id) REFERENCES projects(id) ON DELETE CASCADE,
            FOREIGN KEY(lot_id) REFERENCES project_lots(id) ON DELETE CASCADE
        );
        CREATE TABLE IF NOT EXISTS lot_supplier_mail_deliveries (
            delivery_key TEXT PRIMARY KEY,
            event_id INTEGER NOT NULL,
            event_key TEXT NOT NULL,
            recipient TEXT NOT NULL,
            rules_fingerprint TEXT NOT NULL,
            event_json TEXT NOT NULL,
            delivery_json TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'pending',
            attempts INTEGER NOT NULL DEFAULT 0,
            last_attempt_at TEXT,
            next_attempt_at TEXT,
            error_code TEXT,
            sent_at TEXT,
            created_at TEXT NOT NULL,
            FOREIGN KEY(event_id) REFERENCES lot_supplier_events(id) ON DELETE CASCADE,
            UNIQUE(event_key, recipient, rules_fingerprint)
        );
        """
    )


def ensure_schema(database, *, commit=False) -> None:
    """Apply additive state tables without committing a caller-owned transaction."""
    if not isinstance(database, (str, Path)):
        session = database.session
        try:
            _execute(session, """
                CREATE TABLE IF NOT EXISTS lot_procurement_controls (
                    lot_id INTEGER PRIMARY KEY, status TEXT NOT NULL DEFAULT 'active',
                    procurement_method TEXT, minimum_supplier_override INTEGER,
                    override_basis TEXT, terminated_source TEXT, terminated_reason TEXT,
                    terminated_at TEXT, required_count_snapshot INTEGER,
                    actual_count_snapshot INTEGER, response_count_snapshot INTEGER,
                    deadline_snapshot TEXT, root_lot_id INTEGER, previous_lot_id INTEGER,
                    round_number INTEGER NOT NULL DEFAULT 1, updated_at TEXT,
                    FOREIGN KEY(lot_id) REFERENCES project_lots(id) ON DELETE CASCADE
                )
            """)
            _execute(session, """
                CREATE TABLE IF NOT EXISTS lot_supplier_events (
                    id INTEGER PRIMARY KEY, event_key TEXT NOT NULL UNIQUE,
                    project_id INTEGER NOT NULL, lot_id INTEGER, event_type TEXT NOT NULL,
                    payload_json TEXT NOT NULL, mail_status TEXT NOT NULL DEFAULT 'none',
                    mail_attempts INTEGER NOT NULL DEFAULT 0, mail_last_error TEXT,
                    sent_at TEXT, created_at TEXT NOT NULL,
                    FOREIGN KEY(project_id) REFERENCES projects(id) ON DELETE CASCADE,
                    FOREIGN KEY(lot_id) REFERENCES project_lots(id) ON DELETE CASCADE
                )
            """)
            _execute(session, """
                CREATE TABLE IF NOT EXISTS lot_supplier_mail_deliveries (
                    delivery_key TEXT PRIMARY KEY, event_id INTEGER NOT NULL,
                    event_key TEXT NOT NULL, recipient TEXT NOT NULL,
                    rules_fingerprint TEXT NOT NULL, event_json TEXT NOT NULL,
                    delivery_json TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending',
                    attempts INTEGER NOT NULL DEFAULT 0, last_attempt_at TEXT,
                    next_attempt_at TEXT, error_code TEXT, sent_at TEXT,
                    created_at TEXT NOT NULL,
                    FOREIGN KEY(event_id) REFERENCES lot_supplier_events(id) ON DELETE CASCADE,
                    UNIQUE(event_key, recipient, rules_fingerprint)
                )
            """)
            if commit:
                session.commit()
        except Exception:
            if commit:
                session.rollback()
            raise
        return
    connection = sqlite3.connect(str(database))
    try:
        connection.execute("PRAGMA foreign_keys=ON")
        connection.execute("BEGIN IMMEDIATE")
        _schema_sql(connection)
        connection.commit()
    except Exception:
        connection.rollback()
        raise
    finally:
        connection.close()


def _execute(session, statement: str, parameters=None):
    if getattr(session, "_lot_risk_raw_sql", False):
        return session.execute(statement, parameters or {})
    from sqlalchemy import text
    return session.execute(text(statement), parameters or {})


def _row_mapping(row):
    if row is None:
        return None
    if hasattr(row, "_mapping"):
        return dict(row._mapping)
    keys = (
        "lot_id", "status", "procurement_method", "minimum_supplier_override",
        "override_basis", "terminated_source", "terminated_reason", "terminated_at",
        "required_count_snapshot", "actual_count_snapshot", "response_count_snapshot",
        "deadline_snapshot", "root_lot_id", "previous_lot_id", "round_number", "updated_at",
    )
    return dict(zip(keys, row))


def _load_control(database, lot_id):
    if database is None or lot_id is None:
        return None
    row = _execute(
        database.session,
        "SELECT lot_id,status,procurement_method,minimum_supplier_override,override_basis,"
        "terminated_source,terminated_reason,terminated_at,required_count_snapshot,"
        "actual_count_snapshot,response_count_snapshot,deadline_snapshot,root_lot_id,"
        "previous_lot_id,round_number,updated_at FROM lot_procurement_controls WHERE lot_id=:lot_id",
        {"lot_id": lot_id},
    ).fetchone()
    mapping = _row_mapping(row)
    return SimpleNamespace(**mapping) if mapping else None


def _insert_event(database, event_key, project_id, lot_id, event_type, payload, now, mail_status="none"):
    result = _execute(
        database.session,
        "INSERT OR IGNORE INTO lot_supplier_events "
        "(event_key,project_id,lot_id,event_type,payload_json,mail_status,created_at) "
        "VALUES (:event_key,:project_id,:lot_id,:event_type,:payload_json,:mail_status,:created_at)",
        {
            "event_key": event_key,
            "project_id": project_id,
            "lot_id": lot_id,
            "event_type": event_type,
            "payload_json": json.dumps(payload, ensure_ascii=False, sort_keys=True),
            "mail_status": mail_status,
            "created_at": now.isoformat(timespec="seconds"),
        },
    )
    return getattr(result, "rowcount", 0) == 1


def _set_control(database, lot_id, now, **values):
    _execute(
        database.session,
        "INSERT OR IGNORE INTO lot_procurement_controls(lot_id,status,round_number,updated_at) "
        "VALUES (:lot_id,'active',1,:updated_at)",
        {"lot_id": lot_id, "updated_at": now.isoformat(timespec="seconds")},
    )
    allowed = {
        "status", "procurement_method", "minimum_supplier_override", "override_basis",
        "terminated_source", "terminated_reason", "terminated_at", "required_count_snapshot",
        "actual_count_snapshot", "response_count_snapshot", "deadline_snapshot", "root_lot_id",
        "previous_lot_id", "round_number",
    }
    assignments = []
    params = {"lot_id": lot_id, "updated_at": now.isoformat(timespec="seconds")}
    for key, value in values.items():
        if key not in allowed:
            raise ValueError(f"unsupported control field: {key}")
        assignments.append(f"{key}=:{key}")
        params[key] = value
    assignments.append("updated_at=:updated_at")
    _execute(
        database.session,
        f"UPDATE lot_procurement_controls SET {','.join(assignments)} WHERE lot_id=:lot_id",
        params,
    )


def batch_load_project_risk_data(database, projects) -> dict:
    """Batch-load stage snapshots, lot controls, and catalog/electronic rules for many projects."""
    if database is None or not projects:
        return {}
    project_ids = sorted({int(p.id) for p in projects if getattr(p, "id", None) is not None})
    if not project_ids:
        return {}
    lot_ids = sorted({
        int(lot.id)
        for p in projects
        for lot in (getattr(p, "lots", None) or ())
        if getattr(lot, "id", None) is not None
    })
    existing_tables = {
        str(r[0])
        for r in _execute(database.session, "SELECT name FROM sqlite_master WHERE type='table'").fetchall()
    }
    try:
        import schema_models
    except ModuleNotFoundError:
        from src.backend_patches import schema_models
    stage_cols = schema_models.table_columns(lambda sql: _execute(database.session, sql), "stages")
    has_stage_meta = {"project_id", "stage_key", "modules_json", "template_removed"} <= stage_cols

    stage_snapshots_by_pid: dict[int, dict[str, tuple[Any, bool]]] = {pid: {} for pid in project_ids}
    if has_stage_meta:
        for start in range(0, len(project_ids), 450):
            chunk = project_ids[start:start + 450]
            ph = ",".join(f":p{i}" for i in range(len(chunk)))
            params = {f"p{i}": pid for i, pid in enumerate(chunk)}
            for row in _execute(
                database.session,
                f"SELECT project_id,stage_key,modules_json,template_removed FROM stages WHERE project_id IN ({ph})",
                params,
            ).fetchall():
                stage_snapshots_by_pid.setdefault(int(row[0]), {})[str(row[1])] = (row[2], bool(row[3]))

    controls_by_lot_id: dict[int, Any] = {}
    has_controls_table = "lot_procurement_controls" in existing_tables
    if has_controls_table and lot_ids:
        for start in range(0, len(lot_ids), 450):
            chunk = lot_ids[start:start + 450]
            ph = ",".join(f":l{i}" for i in range(len(chunk)))
            params = {f"l{i}": lid for i, lid in enumerate(chunk)}
            for row in _execute(
                database.session,
                "SELECT lot_id,status,procurement_method,minimum_supplier_override,override_basis,"
                "terminated_source,terminated_reason,terminated_at,required_count_snapshot,"
                "actual_count_snapshot,response_count_snapshot,deadline_snapshot,root_lot_id,"
                f"previous_lot_id,round_number,updated_at FROM lot_procurement_controls WHERE lot_id IN ({ph})",
                params,
            ).fetchall():
                mapping = _row_mapping(row)
                if mapping:
                    controls_by_lot_id[int(mapping["lot_id"])] = SimpleNamespace(**mapping)

    catalog_active = False
    electronic_enabled_pids: set[int] = set()
    project_snapshots_by_pid: dict[int, dict] = {}
    lot_snapshots_by_lid: dict[int, dict] = {}
    quantity_overrides_by_scope: dict[tuple[int, int], tuple[dict, str, Any, int]] = {}
    if getattr(database, "engine", None) is not None:
        from sqlalchemy.engine import Engine
        if isinstance(database.engine, Engine):
            if __package__:
                from . import procurement_catalog
            else:
                import procurement_catalog
            catalog_active = procurement_catalog.ready(database)
            if catalog_active and "project_procurement_snapshots" in existing_tables:
                for start in range(0, len(project_ids), 450):
                    chunk = project_ids[start:start + 450]
                    ph = ",".join(f":p{i}" for i in range(len(chunk)))
                    params = {f"p{i}": pid for i, pid in enumerate(chunk)}
                    for row in _execute(
                        database.session,
                        f"SELECT project_id,snapshot_json,workflow_revision FROM project_procurement_snapshots WHERE project_id IN ({ph})",
                        params,
                    ).fetchall():
                        try:
                            snap = json.loads(row[1] or "{}")
                            snap["workflow_revision"] = row[2]
                            pid_int = int(row[0])
                            project_snapshots_by_pid[pid_int] = snap
                            if snap.get("electronic_tender"):
                                electronic_enabled_pids.add(pid_int)
                        except Exception:
                            pass
            if catalog_active and lot_ids and "lot_procurement_snapshots" in existing_tables:
                for start in range(0, len(lot_ids), 450):
                    chunk = lot_ids[start:start + 450]
                    ph = ",".join(f":l{i}" for i in range(len(chunk)))
                    params = {f"l{i}": lid for i, lid in enumerate(chunk)}
                    for row in _execute(
                        database.session,
                        f"SELECT lot_id,snapshot_json FROM lot_procurement_snapshots WHERE lot_id IN ({ph})",
                        params,
                    ).fetchall():
                        try:
                            lot_snapshots_by_lid[int(row[0])] = json.loads(row[1] or "{}")
                        except Exception:
                            pass
            if catalog_active and "procurement_quantity_overrides" in existing_tables:
                for start in range(0, len(project_ids), 450):
                    chunk = project_ids[start:start + 450]
                    ph = ",".join(f":p{i}" for i in range(len(chunk)))
                    params = {f"p{i}": pid for i, pid in enumerate(chunk)}
                    for row in _execute(
                        database.session,
                        f"SELECT project_id,lot_id,quantity_rule,reason,exception_id,revision FROM procurement_quantity_overrides WHERE project_id IN ({ph})",
                        params,
                    ).fetchall():
                        try:
                            quantity_overrides_by_scope[(int(row[0]), int(row[1] or 0))] = (
                                json.loads(row[2] or "{}"),
                                str(row[3] or ""),
                                row[4],
                                int(row[5] or 0),
                            )
                        except Exception:
                            pass

    electronic_ledgers_by_pid: dict[int, dict] = {}
    if catalog_active and electronic_enabled_pids and "electronic_tender_ledgers" in existing_tables:
        elec_list = sorted(electronic_enabled_pids)
        for start in range(0, len(elec_list), 450):
            chunk = elec_list[start:start + 450]
            ph = ",".join(f":e{i}" for i in range(len(chunk)))
            params = {f"e{i}": pid for i, pid in enumerate(chunk)}
            for row in _execute(
                database.session,
                f"SELECT project_id,revision,counts_json,quotes_json,cutoff_snapshot FROM electronic_tender_ledgers WHERE project_id IN ({ph})",
                params,
            ).fetchall():
                electronic_ledgers_by_pid[int(row[0])] = {
                    "revision": int(row[1] or 0),
                    "counts_json": row[2] or "[]",
                    "quotes_json": row[3] or "{}",
                    "cutoff_snapshot": row[4],
                }

    decision_scopes: set[tuple[int, int]] = set()
    if catalog_active and "supplier_quantity_decisions" in existing_tables:
        for start in range(0, len(project_ids), 450):
            chunk = project_ids[start:start + 450]
            ph = ",".join(f":d{i}" for i in range(len(chunk)))
            params = {f"d{i}": pid for i, pid in enumerate(chunk)}
            for row in _execute(
                database.session,
                f"SELECT DISTINCT project_id, lot_id FROM supplier_quantity_decisions WHERE project_id IN ({ph})",
                params,
            ).fetchall():
                decision_scopes.add((int(row[0]), int(row[1] or 0)))

    return {
        "stage_snapshots_by_pid": stage_snapshots_by_pid,
        "controls_by_lot_id": controls_by_lot_id,
        "has_controls_table": has_controls_table,
        "catalog_active": catalog_active,
        "electronic_enabled_pids": electronic_enabled_pids,
        "electronic_ledgers_by_pid": electronic_ledgers_by_pid,
        "decision_scopes": decision_scopes,
        "project_snapshots_by_pid": project_snapshots_by_pid,
        "lot_snapshots_by_lid": lot_snapshots_by_lid,
        "quantity_overrides_by_scope": quantity_overrides_by_scope,
        "has_stage_meta": has_stage_meta,
    }


def _prefetched_quantity_rule(prefetched: dict, project_id: int, lot_id, control) -> dict:
    snapshot = prefetched.get("project_snapshots_by_pid", {}).get(int(project_id))
    if not snapshot:
        return dict(mode="unfixed", minimum=None, rule_source="unconfigured", exceptions=[])
    if lot_id is not None:
        lot_snap = prefetched.get("lot_snapshots_by_lid", {}).get(int(lot_id))
        if lot_snap:
            snapshot = lot_snap
    result = {
        **snapshot.get("quantity_rule", {}),
        "rule_source": "project_snapshot",
        "exceptions": snapshot.get("exceptions", []),
        "method_id": snapshot.get("method_id"),
        "method_revision": snapshot.get("method_revision"),
    }
    if lot_id is not None and control is not None:
        override = getattr(control, "minimum_supplier_override", None)
        if override is not None:
            basis = str(getattr(control, "override_basis", "") or "").strip()
            if basis:
                result.update(mode="fixed", minimum=int(override), rule_source="lot", reason=basis)
    ov = prefetched.get("quantity_overrides_by_scope", {}).get((int(project_id), int(lot_id or 0)))
    if ov:
        qrule, reason, exc_id, rev = ov
        result.update(qrule, reason=reason, exception_id=exc_id, override_revision=rev, rule_source="exception")
    return result


def _prefetched_electronic_meets(prefetched: dict, project, lot_id, minimum):
    from datetime import timedelta, timezone
    row = prefetched.get("electronic_ledgers_by_pid", {}).get(int(project.id)) or {
        "counts_json": "[]",
        "cutoff_snapshot": None,
    }
    china_tz = timezone(timedelta(hours=8))
    pid_snaps = prefetched.get("stage_snapshots_by_pid", {}).get(int(project.id), {})
    try:
        import stage_templates
    except ModuleNotFoundError:
        from src.backend_patches import stage_templates
    stages_sorted = sorted(
        list(getattr(project, "stages", None) or []),
        key=lambda st: (getattr(st, "id", 0) or 0),
    )
    reg_stage = None
    for st in stages_sorted:
        sk = getattr(st, "stage_key", None) or getattr(st, "key", None)
        raw_mod, rem = pid_snaps.get(
            sk,
            (getattr(st, "modules_json", getattr(st, "modules", None)), bool(getattr(st, "template_removed", False))),
        )
        if rem:
            continue
        if isinstance(raw_mod, str):
            try:
                mods = json.loads(raw_mod)
            except (ValueError, TypeError):
                mods = []
        elif isinstance(raw_mod, list):
            mods = raw_mod
        else:
            mods = stage_templates.legacy_modules_for_stage(sk)
        if "registration" in mods:
            reg_stage = st
            break
    deadline = None
    if reg_stage is not None:
        raw = next(
            (getattr(reg_stage, k, None) for k in ("planned_datetime", "planned_at", "planned_date") if getattr(reg_stage, k, None)),
            None,
        )
        if raw is not None:
            try:
                val = raw.isoformat() if hasattr(raw, "isoformat") else str(raw)
                if len(val) == 10:
                    val += "T23:59:59.999999"
                parsed = datetime.fromisoformat(val.replace("Z", "+00:00"))
                deadline = parsed if parsed.tzinfo else parsed.replace(tzinfo=china_tz)
            except (TypeError, ValueError):
                deadline = None
    valid = bool(deadline and datetime.now(timezone.utc) >= deadline and row.get("cutoff_snapshot") == deadline.isoformat())
    try:
        counts = json.loads(row.get("counts_json") or "[]")
    except (ValueError, TypeError):
        counts = []
    entry = next((x for x in counts if isinstance(x, dict) and x.get("lot_id") == lot_id), {})
    if __package__:from . import electronic_tender
    else:import electronic_tender
    meets = electronic_tender.confirmed_result(entry, minimum)
    confirmed = valid and type(meets) is bool
    return meets if confirmed else None


def _deadline(project, database=None, *, prefetched=None):
    # V5's packaged ORM predates snapshot columns; read persisted metadata rather
    # than applying today's settings to an existing project's immutable stages.
    snapshots = {}
    if prefetched is not None and getattr(project, 'id', None) is not None:
        snapshots = prefetched.get("stage_snapshots_by_pid", {}).get(int(project.id), {})
    elif database is not None and getattr(project, 'id', None) is not None:
        try:
            import schema_models
        except ModuleNotFoundError:
            from src.backend_patches import schema_models
        columns = schema_models.table_columns(lambda sql: _execute(database.session, sql), 'stages')
        if {'project_id', 'stage_key', 'modules_json', 'template_removed'} <= columns:
            snapshots = {
                row[0]: (row[1], bool(row[2]))
                for row in _execute(database.session,
                    'SELECT stage_key,modules_json,template_removed FROM stages WHERE project_id=:pid',
                    {'pid': project.id})
            }
    for stage in list(getattr(project, "stages", None) or []):
        key = getattr(stage, "stage_key", None) or getattr(stage, "key", None)
        modules, removed = snapshots.get(key, (
            getattr(stage, 'modules', getattr(stage, 'modules_json', None)),
            bool(getattr(stage, 'template_removed', False)),
        ))
        if removed or getattr(stage, 'skipped', False) or getattr(stage, 'completed', False):
            continue
        if isinstance(modules, str):
            try:
                modules = json.loads(modules)
            except (ValueError, TypeError):
                continue  # Invalid explicit metadata must not trigger automation.
        if (modules is None and key != 'registration_end') or (modules is not None and (not isinstance(modules, list) or 'registration' not in modules)):
            continue
        value = (
            getattr(stage, "planned_datetime", None)
            or getattr(stage, "planned_at", None)
            or getattr(stage, "planned_date", None)
        )
        if isinstance(value, datetime):
            return value
        if value:
            return datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    return None


def _control(lot, database=None):
    attached = getattr(lot, "supplier_control", None) or getattr(lot, "procurement_control", None)
    return attached or _load_control(database, getattr(lot, "id", None))


def build_project_snapshot(database, project, now, settings, *, prefetched=None) -> dict:
    deadline = _deadline(project, database, prefetched=prefetched)
    lots = list(getattr(project, "lots", None) or [])
    registrations = list(getattr(project, "registrations", None) or [])
    result = {
        "deadline": deadline.isoformat() if deadline else None,
        "days_remaining": (deadline.date() - now.date()).days if deadline else None,
        "warning_count": 0,
        "flowed_count": 0,
        "voided_count": 0,
        "total_count": len(lots) if lots else 1,
        "blocked_reason": None,
        "unassigned_registration_ids": [],
        "items": [],
    }
    ended = bool(getattr(project, "is_terminated", False))
    if ended and not lots:
        return result
    if len(lots) > 1 and any(getattr(registration, "lot_id", None) is None for registration in registrations):
        result["blocked_reason"] = "存在未关联采购包的报名记录"
        result["unassigned_registration_ids"] = [
            getattr(registration, "id", None)
            for registration in registrations
            if getattr(registration, "lot_id", None) is None
        ]
        return result

    warning_window = bool(
        not ended and deadline
        and (deadline.date() - now.date()).days <= 1
    )
    candidates = lots or [None]
    items = []
    catalog_active = False
    registration_key = None
    if prefetched is not None:
        catalog_active = bool(prefetched.get("catalog_active"))
        if catalog_active:
            if __package__: from . import supplier_quantity, stage_templates
            else: import supplier_quantity, stage_templates
            pid_snaps = prefetched.get("stage_snapshots_by_pid", {}).get(int(project.id), {})
            for key, (raw, _rem) in pid_snaps.items():
                modules = json.loads(raw) if raw else stage_templates.legacy_modules_for_stage(key)
                if 'registration' in modules:
                    registration_key = key
                    break
        control_db = database if prefetched.get("has_controls_table") else None
        controls_map = prefetched.get("controls_by_lot_id", {})
        elec_pids = prefetched.get("electronic_enabled_pids", set())
    else:
        controls_map = None
        elec_pids = None
        if database is not None and getattr(database, 'engine', None) is not None:
            from sqlalchemy.engine import Engine
            if isinstance(database.engine, Engine):
                if __package__: from . import procurement_catalog, supplier_quantity, stage_templates
                else: import procurement_catalog, supplier_quantity, stage_templates
                catalog_active = procurement_catalog.ready(database)
                if catalog_active:
                    for key, raw in _execute(database.session,'SELECT stage_key,modules_json FROM stages WHERE project_id=:pid',{'pid': project.id}):
                        modules = json.loads(raw) if raw else stage_templates.legacy_modules_for_stage(key)
                        if 'registration' in modules:
                            registration_key = key
                            break
        # Older databases may not have persisted lot overrides yet. A detail read
        # must not initialize tables or promote its SQLite snapshot to a writer.
        control_db = database
        if lots and database is not None:
            exists = _execute(database.session, """
                SELECT 1 FROM sqlite_master WHERE type='table' AND name='lot_procurement_controls'
            """).fetchone()
            if exists is None:
                control_db = None
    for lot in candidates:
        lot_id = getattr(lot, "id", None) if lot else None
        if controls_map is not None:
            control = (getattr(lot, "supplier_control", None) or getattr(lot, "procurement_control", None) or controls_map.get(lot_id)) if lot else None
        else:
            control = _control(lot, control_db) if lot else None
        method = getattr(control, "procurement_method", None) or getattr(project, "method", "")
        required, source = effective_minimum(settings, method, control)
        if catalog_active:
            if prefetched is not None:
                rule = _prefetched_quantity_rule(prefetched, project.id, lot_id, control)
                required, source = rule['minimum'], rule['rule_source']
            else:
                rule = supplier_quantity.quantity_rule_for_scope(database, project, lot)
                required, source = rule['minimum'], rule['rule_source']
        count = sum(1 for registration in registrations if getattr(registration, "lot_id", None) == lot_id)
        electronic_count=False
        if catalog_active:
            is_elec = (project.id in elec_pids) if elec_pids is not None else False
            if elec_pids is None:
                if __package__:from . import electronic_tender
                else:import electronic_tender
                is_elec = electronic_tender.enabled(database,project.id)
            if is_elec:
                electronic_count = True
                if prefetched is not None and "electronic_ledgers_by_pid" in prefetched:
                    meets = _prefetched_electronic_meets(prefetched, project, lot_id, required)
                else:
                    if __package__: from . import electronic_tender
                    else: import electronic_tender
                    meets = electronic_tender.observation(database, project, lot_id)['meets_minimum']
                count = None
                source = 'electronic_registration'
        stored_status = getattr(control, "status", "active") if control else "active"
        missing = max(0, required - count) if required is not None and count is not None else None
        status = stored_status if stored_status in CLOSED else "pending_count" if electronic_count and meets is None else "warning" if warning_window and missing else "active"
        if status == 'warning' and catalog_active and registration_key:
            decision_scopes = prefetched.get("decision_scopes") if prefetched is not None else None
            if decision_scopes is None or (int(project.id), int(lot_id or 0)) in decision_scopes:
                checked = supplier_quantity.evaluate_quantity(database, project, registration_key, lot_id)
                if checked['status'] == 'confirmed':
                    status = 'confirmed'
        if status == "warning":
            result["warning_count"] += 1
        if status == "liubiao":
            result["flowed_count"] += 1
        if status == "feibiao":
            result["voided_count"] += 1
        items.append({
            "lot_id": lot_id,
            "lot_number": str(getattr(lot, "lot_number", "") or "") if lot else "",
            "lot_name": str(getattr(lot, "lot_name", "") or "未命名包") if lot else "项目整体",
            "status": status,
            "registration_count": count,
            **({"meets_minimum": meets} if electronic_count else {}),
            "required_count": required,
            "missing_count": missing,
            "method": method,
            "rule_source": source,
            "minimum_supplier_override": getattr(control, "minimum_supplier_override", None) if control else None,
            "override_basis": getattr(control, "override_basis", None) if control else None,
            **({"response_count": getattr(control,"response_count_snapshot",None),
                "phase_label": PHASES.get(getattr(control,"terminated_source",None),
                    "开标响应" if getattr(control,"terminated_source",None) == "response_shortage_manual" else "")}
               if status in CLOSED else {}),
            **({"previous_lot_id": control.previous_lot_id} if getattr(control,"previous_lot_id",None) else {}),
            "terminated_source": getattr(control, "terminated_source", None) if control else None,
            "terminated_reason": getattr(control, "terminated_reason", None) if control else None,
            "terminated_at": getattr(control, "terminated_at", None) if control else None,
            "round_number": int(getattr(control, "round_number", 1) or 1) if control else 1,
        })
    result["items"] = sorted(items, key=lambda item: (item["status"] != "warning", item["lot_number"], item["lot_id"] or 0))
    return result


def enrich_project_payload(database, payload, project, now, settings, *, prefetched=None) -> dict:
    enriched = dict(payload)
    enriched["lot_supplier_state"] = build_project_snapshot(
        database, project, now, settings, prefetched=prefetched
    )
    return enriched


def queue_due_warning_events(database, project, now, settings) -> list[dict]:
    ensure_schema(database)
    reminder_time = str((settings or {}).get("reminder_time") or "09:00")
    if now.strftime("%H:%M") != reminder_time:
        return []
    snapshot = build_project_snapshot(database, project, now, settings)
    if snapshot["blocked_reason"] or not snapshot["deadline"]:
        return []
    deadline = datetime.fromisoformat(snapshot["deadline"])
    days = (deadline.date() - now.date()).days
    if days not in (0, 1) or now >= deadline:
        return []
    risks = [item for item in snapshot["items"] if (item["missing_count"] or 0) > 0 and item["status"] == "warning"]
    if not risks:
        return []
    kind = "day_before_warning" if days == 1 else "same_day_warning"
    recipients = sorted({str(value).strip().casefold() for value in (settings or {}).get("reminder_recipients", []) if str(value).strip()})
    recipient_hash = hashlib.sha256("\n".join(recipients).encode("utf-8")).hexdigest()[:16]
    event_key = f"{kind}|{project.id}|{snapshot['deadline']}|{recipient_hash}"
    subject_prefix = "【数量预警】" if days == 1 else "【今日截止】"
    subject = f"{subject_prefix}{getattr(project, 'name', '') or '-'}：{len(risks)}个包报名供应商不足"
    lines = []
    for item in risks:
        lot_label = "项目整体" if item["lot_id"] is None else f"{item['lot_number']} {item['lot_name'] or '未命名包'}".strip()
        lines.append(
            f"{lot_label}：已报名{item['registration_count']}家，配置最低数量{item['required_count']}家，还差{item['missing_count']}家"
        )
    lines.append(f"报名截止：{deadline.strftime('%Y-%m-%d %H:%M')}")
    payload = {
        "subject": subject,
        "body": "\n".join(lines),
        "recipients": recipients,
        "deadline": snapshot["deadline"],
        "items": risks,
        "project_number": str(getattr(project, "number", "") or ""),
        "project_name": str(getattr(project, "name", "") or ""),
        "purchaser": str(getattr(project, "purchaser", "") or ""),
        "method": str(getattr(project, "method", "") or ""),
        "year": getattr(project, "year", "") or "",
    }
    if not _insert_event(database, event_key, project.id, None, kind, payload, now, "pending"):
        return []
    row = _execute(database.session, "SELECT id FROM lot_supplier_events WHERE event_key=:event_key", {"event_key": event_key}).fetchone()
    return [{"id": row[0], **payload}]


def pending_mail_events(database, limit=50) -> list[dict]:
    ensure_schema(database)
    rows = _execute(
        database.session,
        "SELECT id,event_type,payload_json,mail_attempts FROM lot_supplier_events "
        "WHERE mail_status='pending' AND mail_attempts<3 ORDER BY id LIMIT :limit",
        {"limit": int(limit)},
    )
    result = []
    for row in rows:
        payload = json.loads(row[2])
        result.append({"id": row[0], "event_type": row[1], "mail_attempts": row[3], **payload})
    return result


def claim_mail_deliveries(database, parent_event, event, deliveries, now) -> list[dict]:
    """Atomically create per-recipient claims for one supplier parent event."""
    ensure_schema(database)
    event_id = int(parent_event["id"])
    event_key = str(event.get("event_key") or "")
    if not event_key or event.get("event_type") != "supplier_shortage":
        raise ValidationError("供应商邮件事件格式不正确")
    created = []
    for delivery in deliveries:
        recipient = str(delivery.get("recipient") or "").strip().casefold()
        fingerprint = str(delivery.get("rules_fingerprint") or "")
        if not recipient or len(fingerprint) != 64:
            raise ValidationError("供应商邮件投递规则不正确")
        delivery_key = hashlib.sha256(
            (event_key + "\0" + recipient + "\0" + fingerprint).encode("utf-8")
        ).hexdigest()
        result = _execute(
            database.session,
            "INSERT OR IGNORE INTO lot_supplier_mail_deliveries "
            "(delivery_key,event_id,event_key,recipient,rules_fingerprint,event_json,"
            "delivery_json,status,attempts,next_attempt_at,created_at) VALUES "
            "(:delivery_key,:event_id,:event_key,:recipient,:rules_fingerprint,"
            ":event_json,:delivery_json,'pending',0,:next_attempt_at,:created_at)",
            {
                "delivery_key": delivery_key,
                "event_id": event_id,
                "event_key": event_key,
                "recipient": recipient,
                "rules_fingerprint": fingerprint,
                "event_json": json.dumps(event, ensure_ascii=False, sort_keys=True),
                "delivery_json": json.dumps(delivery, ensure_ascii=False, sort_keys=True),
                "next_attempt_at": now.isoformat(timespec="seconds"),
                "created_at": now.isoformat(timespec="seconds"),
            },
        )
        if getattr(result, "rowcount", 0) == 1:
            created.append(
                {
                    "delivery_key": delivery_key,
                    "event_id": event_id,
                    "event_key": event_key,
                    "recipient": recipient,
                    "event": dict(event),
                    "delivery": dict(delivery),
                    "status": "pending",
                    "attempts": 0,
                }
            )
    return created


def pending_mail_deliveries(database, now, limit=50) -> list[dict]:
    ensure_schema(database)
    rows = _execute(
        database.session,
        "SELECT delivery_key,event_id,event_key,recipient,event_json,delivery_json,"
        "status,attempts,last_attempt_at,next_attempt_at,error_code,created_at "
        "FROM lot_supplier_mail_deliveries WHERE status='pending' AND attempts<3 "
        "AND (next_attempt_at IS NULL OR next_attempt_at<=:now) "
        "ORDER BY created_at,delivery_key LIMIT :limit",
        {"now": now.isoformat(timespec="seconds"), "limit": int(limit)},
    )
    return [
        {
            "delivery_key": row[0],
            "event_id": row[1],
            "event_key": row[2],
            "recipient": row[3],
            "event": json.loads(row[4]),
            "delivery": json.loads(row[5]),
            "status": row[6],
            "attempts": row[7],
            "last_attempt_at": row[8],
            "next_attempt_at": row[9],
            "error_code": row[10],
            "created_at": row[11],
        }
        for row in rows
    ]


def mark_mail_delivery_result(database, delivery_key, result, now) -> None:
    allowed = {
        "SMTP_AUTH_FAILED",
        "SMTP_TLS_FAILED",
        "SMTP_CONNECTION_FAILED",
        "SMTP_SEND_FAILED",
    }
    row = _execute(
        database.session,
        "SELECT event_id,attempts FROM lot_supplier_mail_deliveries "
        "WHERE delivery_key=:delivery_key",
        {"delivery_key": delivery_key},
    ).fetchone()
    if row is None:
        raise ValidationError("供应商邮件投递不存在")
    event_id, attempts = int(row[0]), int(row[1]) + 1
    if result.get("status") == "sent":
        _execute(
            database.session,
            "UPDATE lot_supplier_mail_deliveries SET status='sent',attempts=:attempts,"
            "last_attempt_at=:now,next_attempt_at=NULL,error_code=NULL,sent_at=:now "
            "WHERE delivery_key=:delivery_key AND status='pending'",
            {
                "attempts": attempts,
                "now": now.isoformat(timespec="seconds"),
                "delivery_key": delivery_key,
            },
        )
    else:
        error_code = result.get("error_code")
        safe = error_code if error_code in allowed else "SMTP_SEND_FAILED"
        terminal = safe == "SMTP_AUTH_FAILED" or attempts >= 3
        _execute(
            database.session,
            "UPDATE lot_supplier_mail_deliveries SET status=:status,attempts=:attempts,"
            "last_attempt_at=:now,next_attempt_at=:next_attempt,error_code=:error "
            "WHERE delivery_key=:delivery_key AND status='pending'",
            {
                "status": "failed" if terminal else "pending",
                "attempts": 3 if safe == "SMTP_AUTH_FAILED" else attempts,
                "now": now.isoformat(timespec="seconds"),
                "next_attempt": None
                if terminal
                else (now + timedelta(minutes=15)).isoformat(timespec="seconds"),
                "error": safe,
                "delivery_key": delivery_key,
            },
        )

    counts = _execute(
        database.session,
        "SELECT COUNT(*),SUM(CASE WHEN status='sent' THEN 1 ELSE 0 END),"
        "MAX(attempts),MAX(error_code) FROM lot_supplier_mail_deliveries "
        "WHERE event_id=:event_id",
        {"event_id": event_id},
    ).fetchone()
    total, sent_count = int(counts[0] or 0), int(counts[1] or 0)
    if total and sent_count == total:
        _execute(
            database.session,
            "UPDATE lot_supplier_events SET mail_status='sent',sent_at=:sent_at,"
            "mail_last_error=NULL WHERE id=:id",
            {"id": event_id, "sent_at": now.isoformat(timespec="seconds")},
        )
    else:
        _execute(
            database.session,
            "UPDATE lot_supplier_events SET mail_status='pending',mail_attempts=:attempts,"
            "mail_last_error=:error WHERE id=:id",
            {"id": event_id, "attempts": int(counts[2] or 0), "error": counts[3]},
        )


def mark_mail_failed(database, event_id, error_code):
    allowed = {"SMTP_AUTH_FAILED", "SMTP_TLS_FAILED", "SMTP_CONNECTION_FAILED", "SMTP_SEND_FAILED"}
    safe = error_code if error_code in allowed else "SMTP_SEND_FAILED"
    _execute(
        database.session,
        "UPDATE lot_supplier_events SET mail_attempts=mail_attempts+1,mail_last_error=:error "
        "WHERE id=:id AND mail_status='pending'",
        {"id": event_id, "error": safe},
    )


def mark_mail_sent(database, event_id, sent_at):
    _execute(
        database.session,
        "UPDATE lot_supplier_events SET mail_status='sent',sent_at=:sent_at,mail_last_error=NULL "
        "WHERE id=:id AND mail_status='pending'",
        {"id": event_id, "sent_at": sent_at.isoformat(timespec="seconds")},
    )


def apply_registration_cutoff(database, project, now, settings, actor="system") -> list[dict]:
    """Record a cutoff warning. Quantity configuration never determines an outcome."""
    ensure_schema(database)
    snapshot = build_project_snapshot(database, project, now, settings)
    if snapshot["blocked_reason"] or not snapshot["deadline"] or now < datetime.fromisoformat(snapshot["deadline"]):
        return []
    risks = [item for item in snapshot["items"] if (item["missing_count"] or 0) > 0 and item["status"] not in ("liubiao", "feibiao", "confirmed")]
    fresh = []
    for item in risks:
        event_key = f"registration_cutoff_review|{project.id}|{item['lot_id'] or 'project'}|{snapshot['deadline']}"
        if _insert_event(database, event_key, project.id, item["lot_id"], "registration_shortage_review", {**item, "actor": actor, "deadline": snapshot["deadline"]}, now):
            fresh.append(item)
    if fresh:
        lines = [f"{item['lot_number'] or '项目整体'} {item['lot_name']}：已报名{item['registration_count']}家，配置最低数量{item['required_count']}家，待人工处理" for item in fresh]
        payload = dict(subject=f"【供应商数量待确认】{getattr(project, 'name', '') or '-'}", body="\n".join(lines),
            recipients=sorted({str(x).strip().casefold() for x in (settings or {}).get('reminder_recipients', []) if str(x).strip()}),
            deadline=snapshot['deadline'], items=fresh)
        _insert_event(database, f"registration_cutoff_review_mail|{project.id}|{snapshot['deadline']}",project.id,None,'registration_cutoff_review',payload,now,'pending')
    return []


def _roll_up_project(database, project):
    lots = list(getattr(project, "lots", None) or [])
    if not lots:
        return
    states = []
    for lot in lots:
        control = _load_control(database, lot.id)
        states.append(getattr(control, "status", "active") if control else "active")
    if states and all(state in CLOSED for state in states):
        project.is_terminated = True
        project.terminated_type = states[0] if len(set(states)) == 1 else "terminated"
        project.terminated_reason = ALL_CLOSED[project.terminated_type]


def _invalidate_ledger(database, pid):
    if _execute(database.session, "SELECT 1 FROM sqlite_master WHERE type='table' AND name='electronic_tender_ledgers'").fetchone():
        _execute(database.session, "UPDATE electronic_tender_ledgers SET revision=revision+1 WHERE project_id=:p", {"p": pid})


def _check_reopening(database, project, lot):
    if getattr(project, "is_terminated", False):
        reason = ALL_CLOSED.get(getattr(project, "terminated_type", None))
        if not reason or reason != getattr(project, "terminated_reason", ""):
            raise ValidationError("项目已单独关闭，请先核对并恢复项目")
    if _execute(database.session, "SELECT 1 FROM lot_procurement_controls WHERE previous_lot_id=:lid",
                {"lid": lot.id}).fetchone():
        raise ValidationError("已建立后续采购轮次，请在最新轮次处理")


def close_lot(database, project, lot, status, response_count, reason, actor_id, *,
              phase, occurred_at=None, electronic_registration=False):
    ensure_schema(database)
    if status not in CLOSED or phase not in PHASES:
        raise ValidationError("请选择处理类型和发生环节")
    if getattr(project, "is_terminated", False):
        raise ValidationError("项目已关闭，请刷新后核对")
    if getattr(_load_control(database, lot.id), "status", None) in CLOSED:
        raise ValidationError("采购包已处理，请刷新后核对")
    if any(getattr(item, "lot_id", None) == lot.id for item in getattr(project, "bid_results", []) or []):
        raise ValidationError("本包已有中标或成交结果，请先核对并处理原结果")
    if response_count is None and electronic_registration:
        pass
    elif type(response_count) is not int or not 0 <= response_count <= 999999:
        raise ValidationError("实际响应家数必须为0至999999的整数")
    if not isinstance(reason, str) or not 1 <= len(reason.strip()) <= 2000:
        raise ValidationError("请填写处理原因，最多2000字")
    reason = reason.strip()
    now = datetime.now()
    when = now
    if occurred_at is not None:
        try:
            when = datetime.strptime(occurred_at, "%Y-%m-%dT%H:%M")
        except (ValueError, TypeError):
            raise ValidationError("请填写有效的发生时间") from None
        if when > now:
            raise ValidationError("发生时间不能晚于当前时间")
    source = "response_shortage_manual" if status == "liubiao" and phase == "opening" else phase
    _set_control(database, lot.id, now, status=status, terminated_source=source,
                 terminated_reason=reason, terminated_at=when.isoformat(timespec="seconds"),
                 required_count_snapshot=None, actual_count_snapshot=None,
                 response_count_snapshot=response_count, deadline_snapshot=None)
    payload = dict(lot_id=lot.id, status=status, phase=phase, occurred_at=when.isoformat(timespec="seconds"),
                   response_count=response_count, reason=reason, actor_id=actor_id)
    _insert_event(database, f"manual_{status}|{project.id}|{lot.id}|{uuid.uuid4().hex}", project.id,
                  lot.id, "lot_feibiao" if status == "feibiao" else "response_shortage_manual", payload, now)
    _roll_up_project(database, project)
    if not electronic_registration:
        _invalidate_ledger(database, project.id)
    return {"lot_id": lot.id, "status": status, "source": source}


def manual_liubiao(database, project, lot, response_count, reason, actor_id, *, electronic_registration=False):
    return close_lot(database, project, lot, "liubiao", response_count, reason, actor_id,
                     phase="registration" if electronic_registration else "opening",
                     electronic_registration=electronic_registration)


def restore_lot(database, project, lot, reason, actor_id) -> dict:
    ensure_schema(database)
    previous = _load_control(database, lot.id)
    if not previous or previous.status not in CLOSED:
        raise ValidationError("该采购包没有可撤销的流标或废标记录")
    _check_reopening(database, project, lot)
    reason = str(reason or "").strip()
    if not 1 <= len(reason) <= 2000:
        raise ValidationError("请填写恢复原因，最多2000字")
    now = datetime.now()
    _set_control(
        database, lot.id, now,
        status="active", terminated_source=None, terminated_reason=None, terminated_at=None,
        required_count_snapshot=None, actual_count_snapshot=None,
        response_count_snapshot=None, deadline_snapshot=None,
    )
    _invalidate_ledger(database, project.id)
    payload = {"lot_id": lot.id, "reason": reason, "actor_id": actor_id,
               "previous_status": previous.status, "previous_reason": previous.terminated_reason}
    _insert_event(database, f"restore|{project.id}|{lot.id}|{uuid.uuid4().hex}", project.id, lot.id, "lot_restored", payload, now)
    return {"lot_id": lot.id, "status": "active"}


def save_lot_rule(database, project, lot, minimum, basis, actor_id) -> dict:
    ensure_schema(database)
    if minimum is not None:
        if isinstance(minimum, bool) or not isinstance(minimum, int) or not 1 <= minimum <= 99:
            raise ValidationError("包级最低供应商数量必须为1至99的整数")
        basis = str(basis or "").strip()
        if not basis:
            raise ValidationError("包级规则必须填写调整依据")
    else:
        basis = None
    now = datetime.now()
    _set_control(
        database, lot.id, now,
        minimum_supplier_override=minimum, override_basis=basis,
    )
    # A registration draft is an answer to the minimum shown when it opened.
    if _execute(database.session, "SELECT 1 FROM sqlite_master WHERE type='table' AND name='electronic_tender_ledgers'").fetchone():
        _execute(database.session, "UPDATE electronic_tender_ledgers SET revision=revision+1 WHERE project_id=:p", {"p": project.id})
    payload = {"minimum": minimum, "basis": basis, "actor_id": actor_id}
    _insert_event(database, f"lot_rule|{project.id}|{lot.id}|{uuid.uuid4().hex}", project.id, lot.id, "lot_rule_updated", payload, now)
    return {"lot_id": lot.id, "minimum_supplier_override": minimum, "override_basis": basis}


def create_reprocurement(database, project, source_lot, payload, actor_id) -> dict:
    ensure_schema(database)
    method = str(payload.get("procurement_method") or "").strip()
    selected=None
    from sqlalchemy.engine import Engine
    if isinstance(getattr(database,'engine',None),Engine):
        if __package__:from . import procurement_catalog as catalog
        else:import procurement_catalog as catalog
        if catalog.ready(database):
            catalog._lock(database)
            selected=catalog.resolve_method(database,payload.get('procurement_method_id'),method or None)
            method=selected['name']
    if selected is None and method not in DEFAULT_MINIMUMS:
        raise ValidationError("采购方式不受支持")
    now = datetime.now()
    source_control = _load_control(database, source_lot.id)
    if not source_control or source_control.status not in CLOSED:
        raise ValidationError("只有已流标或废标的采购包可以重新采购")
    _check_reopening(database, project, source_lot)
    _invalidate_ledger(database, project.id)
    cursor = _execute(
        database.session,
        "INSERT INTO project_lots(project_id,lot_number,lot_name,budget,notes) "
        "VALUES (:project_id,:lot_number,:lot_name,:budget,:notes)",
        {
            "project_id": project.id,
            "lot_number": str(payload.get("lot_number") or source_lot.lot_number).strip(),
            "lot_name": str(payload.get("lot_name") or source_lot.lot_name).strip(),
            "budget": payload.get("budget", source_lot.budget),
            "notes": str(payload.get("notes") or "").strip(),
        },
    )
    new_id = int(getattr(cursor, "lastrowid", 0))
    if selected:
        catalog._sql(database,'INSERT INTO lot_procurement_snapshots VALUES(:lid,:mid,:snapshot)',dict(lid=new_id,mid=selected['id'],snapshot=catalog._json(catalog._snapshot(selected))))
    root_id = source_control.root_lot_id or source_lot.id
    round_number = int(source_control.round_number or 1) + 1
    _set_control(
        database, new_id, now,
        status="active", procurement_method=method, root_lot_id=root_id,
        previous_lot_id=source_lot.id, round_number=round_number,
    )
    created = {
        "id": new_id, "project_id": project.id,
        "lot_number": str(payload.get("lot_number") or source_lot.lot_number).strip(),
        "lot_name": str(payload.get("lot_name") or source_lot.lot_name).strip(),
        "budget": payload.get("budget", source_lot.budget), "notes": str(payload.get("notes") or "").strip(),
        "procurement_method": method, "round_number": round_number,
    }
    _insert_event(database, f"reprocurement|{project.id}|{new_id}", project.id, new_id, "reprocurement_created", {**created, "actor_id": actor_id, "source_lot_id": source_lot.id}, now)
    if selected and getattr(project, "is_terminated", False):
        project.is_terminated = False
        project.terminated_type = None
        project.terminated_reason = ""
        catalog.record_project_end(database, project, True)
    return created
