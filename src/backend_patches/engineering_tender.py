"""engineering-tender-v1: per-lot engineering opening and candidate review drafts."""
from __future__ import annotations

import hashlib
import ipaddress
import json
import re
import secrets
from dataclasses import dataclass
from pathlib import Path

from flask import current_app, jsonify, request, send_file, session
from sqlalchemy.exc import SQLAlchemyError

if __package__:
    from . import account_permissions, electronic_tender, procurement_catalog as c, recycle_bin, tender_guarantee
else:
    import account_permissions, electronic_tender, procurement_catalog as c, recycle_bin, tender_guarantee


DEFAULT_SETTINGS = dict(location='', scope='', days='', quality='', ceiling='', pricing='amount',
                        document_ref='', ranked=False)
EMPTY_BID = dict(manager='', certificate='', offered_days='', offered_quality='', source='',
                 candidate=False, rank=None)
MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'


def ensure_schema(db):
    c._sql(db, """CREATE TABLE IF NOT EXISTS engineering_tender_lots(
        project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        lot_key INTEGER NOT NULL, revision INTEGER NOT NULL, settings_json TEXT NOT NULL,
        bidders_json TEXT NOT NULL, roster_token TEXT NOT NULL, PRIMARY KEY(project_id,lot_key))""")


def referenced_registration(db, pid, rid):
    # Both editors share the ledger. A quote, including zero, reserves its bidder
    # even before the first engineering settings save.
    quote = json.loads(electronic_tender.ledger(db, pid)['quotes_json']).get(str(rid))
    if quote not in (None, ''):
        return True
    rows = c._sql(db, 'SELECT bidders_json FROM engineering_tender_lots WHERE project_id=:p', dict(p=pid))
    return any(str(rid) in json.loads(bidders) for bidders, in rows)


def referenced_lot(db, pid, lid):
    params = dict(p=pid, k=lid)
    saved = c._sql(db, """SELECT settings_json,bidders_json FROM engineering_tender_lots
        WHERE project_id=:p AND lot_key=:k""", params).first()
    if saved and (json.loads(saved.settings_json) != DEFAULT_SETTINGS or json.loads(saved.bidders_json)):
        return True
    return c._sql(db, """SELECT 1 FROM supplier_registrations r JOIN electronic_tender_ledgers q
        ON q.project_id=r.project_id JOIN json_each(q.quotes_json) v ON v.key=CAST(r.id AS TEXT)
        WHERE r.project_id=:p AND COALESCE(r.lot_id,0)=:k AND v.value!='' LIMIT 1""", params).first() is not None


def purge_empty_lot(db, pid, lid):
    if referenced_lot(db, pid, lid):
        raise c.CatalogError('LOT_IN_USE', '该标段已有工程台账，请先核对并清空登记', 409)
    c._sql(db, 'DELETE FROM engineering_tender_lots WHERE project_id=:p AND lot_key=:k', dict(p=pid, k=lid))


def purge_project(db, pid):
    for table in ('engineering_tender_lots', 'electronic_tender_ledgers'):
        c._sql(db, f'DELETE FROM {table} WHERE project_id=:p', dict(p=pid))


def _has_table(db, name):
    return bool(c._sql(db, "SELECT 1 FROM sqlite_master WHERE type='table' AND name=:name", dict(name=name)).first())


def _registrations(db, project):
    """Read the same bidder identities as the guarantee ledger without serializing attachments or running migrations."""
    registrations = {r.id: dict(id=r.id, lot_id=r.lot_id, company_name=r.company_name,
                                 bidder_type='standalone', consortium_members=[]) for r in project.registrations}
    if registrations and _has_table(db, 'registration_consortium_members'):
        members = c._sql(db, """SELECT r.id,r.bidder_type,m.company_name FROM supplier_registrations r
            LEFT JOIN registration_consortium_members m ON m.registration_id=r.id
            WHERE r.project_id=:p AND r.bidder_type='consortium' ORDER BY r.id,m.sort_order,m.id""",
            dict(p=project.id))
        for rid, kind, name in members:
            if rid in registrations:
                registrations[rid]['bidder_type'] = kind
                if name is not None:
                    registrations[rid]['consortium_members'].append(dict(company_name=name))
    return sorted(registrations.values(), key=lambda row: row['id'])


def _eligibility(db, project, lot_id, roster):
    if not _has_table(db, 'tender_ledgers'):
        return {}, False
    _, data, fingerprint, _ = tender_guarantee._load(db, project.id)
    stale = bool(fingerprint and fingerprint != tender_guarantee.roster_fingerprint(roster))
    allowed = set(tender_guarantee.eligible_ids(dict(data, stale=stale), roster, lot_id, no_deposit=bool(project.no_deposit)))
    statuses = {}
    for row in data.get('records', []):
        rid = row['registration_id']
        if rid in allowed:
            statuses[rid] = 'valid'
        elif (row.get('participation') in ('absent', 'rejected', 'no_documents') or row.get('validity') == 'invalid'
              or not stale and data.get('confirmed') and row.get('participation') == 'submitted' and row.get('validity') == 'valid'):
            statuses[rid] = 'invalid'
    return statuses, stale


@dataclass
class LotReview:
    state: dict
    bidder_details: dict
    quotes: dict


def _review(db, project, key):
    pid = project.id
    if recycle_bin.is_deleted(db, 'project', pid):
        raise c.CatalogError('PROJECT_NOT_FOUND', '项目不存在', 404)
    if key > 2**63 - 1:
        raise c.CatalogError('LOT_NOT_FOUND', '该标段不属于本项目', 404)
    saved = c._sql(db, """SELECT * FROM engineering_tender_lots WHERE project_id=:p AND lot_key=:k""",
                   dict(p=pid, k=key)).mappings().first()
    lots = {lot.id: lot for lot in project.lots}
    historical = key == 0 and bool(lots)
    if (key and key not in lots) or (historical and not saved):
        raise c.CatalogError('LOT_NOT_FOUND', '请选择本项目的标段', 404)
    lot = lots.get(key)
    lid = key or None
    settings = json.loads(saved['settings_json']) if saved else DEFAULT_SETTINGS.copy()
    details = json.loads(saved['bidders_json']) if saved else {}
    active = electronic_tender.enabled(db, pid)
    quotes = json.loads(electronic_tender.ledger(db, pid)['quotes_json'])
    closed = key in electronic_tender.closed_lot_ids(db, pid)
    locked = False
    show_bids = True
    if active:
        observed = electronic_tender.observations(db, project, set(lots) | {lid})
        confirmed = all(info['confirmed'] for info in observed.values())
        locked = not (confirmed and observed[lid]['meets_minimum']) or closed
        show_bids = not locked
        if locked and (closed and confirmed or historical):
            # A later shortage can supersede a confirmed opening. Preserve its evidence for inspection.
            show_bids = bool(observed[lid]['meets_minimum'] or c._sql(db, """SELECT 1 FROM procurement_config_audit a,
                json_each(a.payload_json,'$.after') e WHERE a.action='electronic_registration' AND a.scope=:p
                AND COALESCE(json_extract(e.value,'$.lot_id'),0)=:k AND
                (json_extract(e.value,'$.meets_minimum')=1 OR json_extract(e.value,'$.count')>=3) LIMIT 1""",
                dict(p=str(pid), k=key)).first())
    roster = _registrations(db, project)
    eligibility, stale = _eligibility(db, project, lid, roster)
    scope = [r for r in roster if r['lot_id'] == lid]
    inputs, bidders = [], []
    for row in scope:
        rid = str(row['id'])
        fact = eligibility.get(row['id'], 'pending')
        quote = quotes.get(rid, '')
        inputs.append((row, fact, quote))
        bid = {**EMPTY_BID, **details.get(rid, {})} if show_bids else EMPTY_BID.copy()
        bidders.append(dict(bid, registration_id=row['id'], name=row['company_name'], eligibility=fact,
                            quote=quote if show_bids else ''))
    lot_name = getattr(lot, 'lot_name', '') or ''
    lot_number = getattr(lot, 'lot_number', '') or ''
    identities = [pid, key, project.name, project.number, lot_name, lot_number, inputs, stale, active, locked]
    token = hashlib.sha256(c._json(identities).encode('utf-8')).hexdigest()
    reason = ''
    if project.is_terminated:
        reason = '项目已终止，保留原台账供核对'
    elif closed:
        reason = '该标段已流标或废标，保留原台账供核对'
    elif historical:
        reason = '项目已分标，保留原整体台账供核对'
    elif ('account_permissions' in current_app.extensions
          and not account_permissions.request_can(current_app, 'edit_projects')):
        reason = '当前账号仅可查看工程台账'
    state = dict(lot_id=lid, project_name=project.name, project_number=project.number, lot_name=lot_name,
                 lot_number=lot_number, revision=saved['revision'] if saved else 0, roster_token=token,
                 read_only=bool(reason), read_only_reason=reason, electronic=active, opening_locked=locked,
                 needs_review=bool(saved and saved['roster_token'] != token), stale_validity=stale,
                 settings=settings, bidders=bidders)
    return LotReview(state, details, quotes)


def _text(value, label, limit):
    if not isinstance(value, str) or len(value) > limit or re.search(r'[\x00-\x08\x0b\x0c\x0e-\x1f\ud800-\udfff\ufffe\uffff]', value):
        raise c.CatalogError('INVALID_TEXT', f'请核对{label}，最多可填{limit}字')
    return value.strip()


def _days(value, label):
    if value in ('', None):
        return ''
    if type(value) not in (int, str) or not re.fullmatch(r'[1-9][0-9]{0,4}', str(value)):
        raise c.CatalogError('INVALID_DAYS', f'{label}须为1至99999的整数天数')
    return str(value)


def _settings(value):
    if not isinstance(value, dict) or not DEFAULT_SETTINGS.keys() <= value.keys():
        raise c.CatalogError('INVALID_SETTINGS', '请提交完整的工程标段设置')
    pricing = value['pricing']
    if pricing not in ('amount', 'reduction', 'rate') or type(value['ranked']) is not bool:
        raise c.CatalogError('INVALID_SETTINGS', '请核对标段计价方式和候选人排序设置')
    return dict(location=_text(value['location'], '工程地点', 500), scope=_text(value['scope'], '招标范围', 4000),
                days=_days(value['days'], '要求工期'), quality=_text(value['quality'], '质量要求', 1000),
                ceiling=electronic_tender.quote_amount(value['ceiling']), pricing=pricing,
                document_ref=_text(value['document_ref'], '招标文件依据', 1000), ranked=value['ranked'])


def _bids(review, settings, raw):
    current = {b['registration_id']: b for b in review.state['bidders']}
    if not isinstance(raw, list) or len(raw) != len(current) or len(raw) > 1000:
        raise c.CatalogError('INVALID_ROSTER', '请提交本标段的完整投标人名单（最多1000家）')
    seen, ranks, details, quotes = set(), set(), {}, {}
    for row in raw:
        if not isinstance(row, dict) or not (EMPTY_BID.keys() | {'registration_id', 'quote'}) <= row.keys():
            raise c.CatalogError('INVALID_BID', '请提交完整的投标响应行')
        rid = row['registration_id']
        if type(rid) is not int or rid not in current or rid in seen:
            raise c.CatalogError('INVALID_ROSTER', '投标人重复或不属于本标段')
        seen.add(rid)
        key = str(rid)
        candidate, rank = row['candidate'], row['rank']
        if type(candidate) is not bool:
            raise c.CatalogError('INVALID_BID', '候选人标志须为勾选状态')
        if settings['ranked'] and candidate:
            if type(rank) is not int or not 1 <= rank <= 99999 or rank in ranks:
                raise c.CatalogError('INVALID_RANK', '排序候选人的名次须为不重复的1至99999正整数')
            ranks.add(rank)
        elif rank is not None:
            raise c.CatalogError('INVALID_RANK', '非候选人及不排序的候选人须留空名次')
        if candidate and current[rid]['eligibility'] == 'invalid':
            raise c.CatalogError('INELIGIBLE', '已判定无效或未参与投标的单位不能列入候选人', 409)
        detail = dict(candidate=candidate, rank=rank, manager=_text(row['manager'], '项目负责人', 120),
                      certificate=_text(row['certificate'], '证书编号', 160),
                      offered_days=_days(row['offered_days'], '响应工期'),
                      offered_quality=_text(row['offered_quality'], '响应质量', 1000),
                      source=_text(row['source'], '响应来源', 1000))
        quote = electronic_tender.quote_value(row['quote'], settings['pricing'])
        if review.state['opening_locked'] and (quote or detail != EMPTY_BID):
            raise c.CatalogError('OPENING_LOCKED', '电子标开标前只能维护标段设置', 409)
        if detail != EMPTY_BID:
            details[key] = detail
        quotes[key] = quote
    return details, quotes


def _save(db, project, key, review, body):
    state = review.state
    if state['read_only']:
        raise c.CatalogError('READ_ONLY', state['read_only_reason'], 409)
    if type(body.get('revision')) is not int or body['revision'] != state['revision'] or body.get('roster_token') != state['roster_token']:
        raise c.CatalogError('REVISION_CONFLICT', '台账、报名名单或开标数据已变化，请重新读取后核对', 409)
    settings = _settings(body.get('settings'))
    old_pricing = state['settings']['pricing']
    if old_pricing != settings['pricing'] and any(review.quotes.get(str(r['registration_id'])) not in (None, '')
                                                  for r in state['bidders']):
        raise c.CatalogError('PRICING_CONFLICT', '标段已有报价，请先按原单位清空并保存，再更改计价方式', 409)
    details, quotes = _bids(review, settings, body.get('bidders'))
    if state['opening_locked']:
        if settings['ranked'] != state['settings']['ranked'] and any(b['candidate'] for b in review.bidder_details.values()):
            raise c.CatalogError('OPENING_LOCKED', '已有候选人，请在开标后核对排序设置', 409)
        details = review.bidder_details
        changes = {}
    else:
        changes = {rid: value for rid, value in quotes.items() if value != review.quotes.get(rid, '')}
    if not state['revision'] and settings == DEFAULT_SETTINGS and not details and not changes and not any(
            review.quotes.get(str(b['registration_id'])) for b in state['bidders']):
        return state
    if changes or old_pricing != settings['pricing']:
        electronic_tender.store_quotes(db, project.id, {**review.quotes, **changes})
    params = dict(p=project.id, k=key, rev=state['revision'] + 1, s=c._json(settings), b=c._json(details))
    c._sql(db, """INSERT INTO engineering_tender_lots(project_id,lot_key,revision,settings_json,bidders_json,roster_token)
        VALUES(:p,:k,:rev,:s,:b,'') ON CONFLICT(project_id,lot_key) DO UPDATE SET
        revision=excluded.revision,settings_json=excluded.settings_json,bidders_json=excluded.bidders_json""", params)
    current = _review(db, project, key).state
    c._sql(db, 'UPDATE engineering_tender_lots SET roster_token=:t WHERE project_id=:p AND lot_key=:k',
           dict(params, t=current['roster_token']))
    current['needs_review'] = False
    changed_settings = {k: dict(before=state['settings'][k], after=v) for k, v in settings.items()
                        if state['settings'][k] != v}
    changed_details = {rid: dict(before=review.bidder_details.get(rid), after=details.get(rid))
                       for rid in review.bidder_details.keys() | details.keys() if review.bidder_details.get(rid) != details.get(rid)}
    changed_quotes = {rid: dict(before=review.quotes.get(rid, ''), after=v) for rid, v in changes.items()}
    c._audit(db, 'engineering_tender_save', project.id, dict(lot_id=state['lot_id'], revision=current['revision'],
             pricing=settings['pricing'], settings=changed_settings, bidders=changed_details, quotes=changed_quotes),
             session['user_id'])
    return current


def _export_input(review, options):
    state = review.state
    if ('revision' in options and str(options['revision']) != str(state['revision'])
            or 'roster_token' in options and options['roster_token'] != state['roster_token']):
        raise c.CatalogError('REVISION_CONFLICT', '台账或名单已变化，请刷新核对后导出', 409)
    if state['opening_locked']:
        raise c.CatalogError('OPENING_LOCKED', '电子标开标前不能导出候选人核对底稿', 409)
    if state['stale_validity']:
        raise c.CatalogError('VALIDITY_STALE', '参与名单已变化，请先在实际参与名单中重新确认投标有效性', 409)
    if state['needs_review']:
        raise c.CatalogError('ROSTER_CHANGED', '报名名单、投标有效性或报价已变化，请核对并重新保存后导出', 409)
    chosen = [b for b in state['bidders'] if b['candidate']]
    if not chosen or any(b['eligibility'] == 'invalid' for b in chosen):
        raise c.CatalogError('CANDIDATE_REQUIRED', '请先核对并保存本标段的中标候选人', 409)
    return state


def _desktop_destination(app, models):
    try:
        ip = ipaddress.ip_address(request.remote_addr or '')
        local = ip.is_loopback or bool(getattr(ip, 'ipv4_mapped', None) and ip.ipv4_mapped.is_loopback)
    except ValueError:
        local = False
    if not app.config.get('IS_DESKTOP') or not local:
        raise c.CatalogError('DESKTOP_ONLY', '本地保存仅适用于本机桌面客户端，浏览器可下载工作簿', 403)
    resolve = models.get('get_export_dir')
    if not callable(resolve):
        raise c.CatalogError('EXPORT_DIRECTORY_UNAVAILABLE', '请检查文件保存位置', 503)
    return Path(resolve()).resolve()


def _write_workbook(directory, filename, stream):
    directory.mkdir(parents=True, exist_ok=True)
    for attempt in range(16):
        name = filename if attempt == 0 else f'{Path(filename).stem}_{secrets.token_hex(4)}.xlsx'
        target = directory / name
        try:
            dest = target.open('xb')
        except FileExistsError:
            continue
        try:
            with dest:
                dest.write(stream.getbuffer())
        except OSError:
            target.unlink(missing_ok=True)
            raise
        return dict(path=str(target), filename=name)
    raise OSError('Could not reserve a unique export filename')


def register(app, db, models, authorize):
    if app.extensions.get('engineering_tender'):
        return
    with app.app_context():
        ensure_schema(db)
        db.session.commit()
    app.extensions['engineering_tender'] = True
    base = '/api/projects/<int:pid>/engineering-lots/<int:key>'

    def dispatch(pid, key, export=False):
        project, denied = authorize(models, write=request.method in ('PUT', 'POST'), pid=pid)
        if denied:
            return denied
        try:
            if request.method == 'PUT':
                c._lock(db)
            else:
                connection = db.session.connection()
                if connection.dialect.name == 'sqlite' and not connection.connection.driver_connection.in_transaction:
                    connection.exec_driver_sql('BEGIN')
            db.session.refresh(project)
            review = _review(db, project, key)
            if request.method == 'PUT':
                body = request.get_json(silent=True)
                if not isinstance(body, dict):
                    raise c.CatalogError('INVALID_INPUT', '请提交工程标段台账')
                value = _save(db, project, key, review, body)
                db.session.commit()
                return jsonify(value)
            if not export:
                db.session.rollback()
                return jsonify(review.state)
            options = request.get_json(silent=True) if request.method == 'POST' else request.args
            if options is not None and not isinstance(options, dict):
                raise c.CatalogError('INVALID_INPUT', '导出参数格式无效')
            state = _export_input(review, options or {})
            db.session.rollback()
            folder = None
            if request.method == 'POST':
                if request.args.get('save') != '1':
                    raise c.CatalogError('INVALID_INPUT', '桌面保存需要指定保存操作')
                folder = _desktop_destination(app, models)
            if __package__:
                from .engineering_review_export import build_workbook
            else:
                from engineering_review_export import build_workbook
            stream = build_workbook(state)
            label = f"{state['project_number']}_{state['lot_number'] or '整体'}"
            label = re.sub(r'[<>:"/\\|?*\x00-\x1f\x7f]', '_', label).strip(' .')[:90]
            filename = f'工程评标公示核对底稿_{label}.xlsx'
            if folder is not None:
                return jsonify(_write_workbook(folder, filename, stream))
            stream.seek(0)
            return send_file(stream, mimetype=MIME, as_attachment=True, download_name=filename)
        except c.CatalogError as error:
            db.session.rollback()
            return jsonify(error=str(error), code=error.code), error.status
        except ValueError as error:
            db.session.rollback()
            return jsonify(error=str(error), code='INVALID_INPUT'), 400
        except (SQLAlchemyError, OSError):
            db.session.rollback()
            app.logger.exception('工程标段台账处理失败')
            return jsonify(error='工程台账读写失败，请检查文件保存位置或重新载入后核对'), 503

    app.add_url_rule(base, 'engineering_tender_state', dispatch, methods=['GET', 'PUT'])
    app.add_url_rule(base + '/export', 'engineering_tender_export', dispatch, defaults=dict(export=True),
                     methods=['GET', 'POST'])
