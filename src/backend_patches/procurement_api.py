"""procurement-api-v1: protected catalog routes and atomic project lifecycle."""
from __future__ import annotations
import hmac
import json
from datetime import date
from functools import wraps
from flask import current_app, jsonify, request, session
from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError

if __package__:
    from . import procurement_catalog as catalog, stage_templates, stage_workflow, no_deposit_workflow, electronic_tender
    from .business_input_validation import validate_business_input
else:
    import procurement_catalog as catalog, stage_templates, stage_workflow, no_deposit_workflow, electronic_tender
    from business_input_validation import validate_business_input


def authorize(models, *, write=False, admin=False, pid=None):
    if not session.get('user_id'):
        return None, (jsonify(error='请先登录'), 401)
    db = models['db']
    User = models.get('User')
    user = db.session.get(User, session['user_id']) if User else None
    if User and (not user or not bool(getattr(user, 'is_active', True))):
        return None, (jsonify(error='账号不可用，请重新登录'), 401)
    if admin and not (bool(getattr(user, 'is_admin', False)) if User else session.get('is_admin')):
        return None, (jsonify(error='只有管理员可以修改采购方式和默认流程'), 403)
    if write:
        expected, supplied = str(session.get('csrf_token') or ''), str(request.headers.get('X-CSRFToken') or '')
        if not expected or not hmac.compare_digest(expected.encode(), supplied.encode()):
            return None, (jsonify(error='请求已过期，请刷新后重试'), 403)
    project = db.session.get(models['Project'], pid) if pid is not None else None
    if pid is not None:
        if not project:
            return None, (jsonify(error='项目不存在'), 404)
        access = models.get('can_access_project') or current_app.extensions.get('deadline_project_access')
        if access and not access(user, project):
            return None, (jsonify(error='无权访问此项目'), 403)
    return project, None


def body():
    value = request.get_json(silent=True)
    if not isinstance(value, dict) or len(json.dumps(value, ensure_ascii=False)) > 131072:
        raise catalog.CatalogError('INVALID_BODY', '请求须为有效的配置对象，且不能超过允许长度')
    return value


def fail(db, error):
    db.session.rollback()
    if isinstance(error, catalog.CatalogError):
        return jsonify(error=str(error), code=error.code, **error.details), error.status
    if isinstance(error, (ValueError, TypeError)):
        return jsonify(error=str(error), code='INVALID_INPUT'), 400
    current_app.logger.warning('采购配置操作失败: %s', type(error).__name__)
    return jsonify(error='采购配置暂时无法保存，原记录已保留，请重新读取后重试', code='CATALOG_STORAGE_FAILED'), 503


def projection(db):
    cat = catalog.load_catalog(db)
    owned = [m for m in cat['methods'] if m['user_owned']]
    names = [m['name'] for m in owned]
    unique = [m for m in owned if names.count(m['name']) == 1]
    return dict(procurement_catalog=cat,
        stage_templates={m['name']: catalog.method_stages(db, m) for m in unique},
        supplier_minimums={m['name']: m['quantity_rule']['minimum'] for m in unique},
        stage_module_catalog=stage_templates.module_catalog_payload())


def project_payload(models, project):
    db = models['db']
    payload = stage_templates.serialize_v5_project_payload(db.session, text, project, project.to_dict(),
        {}, stage_templates.PROCUREMENT_METHODS, models.get('STAGES', []))
    payload = catalog.enrich_project(db, project, payload)
    payload = catalog.enrich_project_timeline(db, dict(payload,
        is_terminated=bool(project.is_terminated), terminated_type=project.terminated_type))
    payload['online_bidding_enabled'] = bool(catalog.is_online_bidding(project, payload) and stage_templates.online_bidding_enabled(db.session, text, project.id))
    return payload


def create_project(models):
    db, Project = models['db'], models['Project']
    _, denied = authorize(models, write=True)
    if denied:
        return denied
    try:
        data = body()
        error = validate_business_input('api_create_project', data, [m['name'] for m in catalog.load_catalog(db)['methods']])
        if error:
            raise ValueError(error)
        number, name = str(data.get('number') or '').strip(), str(data.get('name') or '').strip()
        if not number or not name:
            raise ValueError('项目编号和名称不能为空')
        catalog._lock(db)
        if Project.query.filter_by(number=number).first():
            raise ValueError('项目编号已存在')
        method = catalog.resolve_method(db, data.get('procurement_method_id'), data.get('method'), data.get('procurement_regime'))
        year = int(data.get('year') or date.today().year)
        if not 1900 <= year <= 9999:
            raise ValueError('年度格式不正确')
        project = Project(number=number, name=name, purchaser=str(data.get('purchaser') or ''), method=method['name'],
            budget=str(data.get('budget') or ''), year=year, no_deposit=data.get('no_deposit', False),
            prepare_owner=str(data.get('prepare_owner') or ''), review_owner=str(data.get('review_owner') or ''))
        db.session.add(project)
        db.session.flush()
        project.ensure_stages()
        db.session.flush()
        rows = catalog.method_stages(db, method)
        stage_templates.replace_v5_project_stage_snapshot(db.session, text, project.id, rows)
        catalog.bind_project(db, project, method)
        electronic_tender.initialize(db,project,method,data.get('electronic_tender',False))
        catalog.initialize_project_business_defaults(db,project,rows)
        if __package__:from . import tender_guarantee
        else:import tender_guarantee
        tender_guarantee.ensure_schema(db);tender_guarantee.policy_for(db,project)
        if method['builtin_kind'] == '网上竞价' or any('online_bidding' in r['modules'] for r in rows):
            stage_templates.initialize_online_bidding_scope(db.session, text, project.id, '网上竞价')
        transition = no_deposit_workflow.apply(db, project.id, True, new_project=True) if project.no_deposit else None
        if 'deposit_required_amount' in data and not project.no_deposit:
            if __package__:from . import tender_guarantee
            else:import tender_guarantee
            tender_guarantee.set_document_amount(db, project, data['deposit_required_amount'], actor=session['user_id'])
        catalog._audit(db, 'project_method_bind', project.id, dict(method_id=method['id']), session['user_id'])
        db.session.commit()
        db.session.expire(project, ['stages'])
        payload = project_payload(models, project)
        if transition is not None:payload['no_deposit_transition'] = transition
        logger = models.get('log_operation')
        if callable(logger):
            logger('create_project', 'project', project.id, f'创建项目：{project.number} {project.name}')
        return jsonify(payload), 201
    except (catalog.CatalogError, ValueError, TypeError, SQLAlchemyError) as error:
        return fail(db, error)


def update_project(models, pid):
    db, Project = models['db'], models['Project']
    project, denied = authorize(models, write=True, pid=pid)
    if denied:
        return denied
    try:
        data = body()
        if 'sync_method_flow' in data and type(data['sync_method_flow']) is not bool:
            raise ValueError('流程同步标志必须为布尔值')
        sync_method_flow = data.get('sync_method_flow', False)
        if sync_method_flow and not data.get('procurement_method_id'):
            raise ValueError('请明确选择需要同步流程的采购方式')
        names = [m['name'] for m in catalog.load_catalog(db)['methods']]
        # Existing name snapshots remain valid after a rename or disabling.
        names.append(project.method)
        error = validate_business_input('api_update_project', data, names)
        if error:
            raise ValueError(error)
        catalog._lock(db)
        db.session.refresh(project, ['is_terminated'])
        was_terminated = bool(project.is_terminated)
        if was_terminated and {'is_terminated','terminated_type','terminated_reason'}.intersection(data):
            closed = electronic_tender.closed_lot_ids(db,project.id)
            if closed and all(lot.id in closed for lot in project.lots):
                raise catalog.CatalogError('LOTS_ENDED','所有包均已结束，请由管理员在对应包撤销或重新采购',409)
        if 'number' in data:
            data['number'] = str(data['number']).strip()
            duplicate = Project.query.filter(Project.number == data['number'], Project.id != project.id).first()
            if duplicate:
                raise ValueError('项目编号已存在')
        if 'name' in data:
            data['name'] = data['name'].strip()
        if 'procurement_method_id' in data or 'method' in data:
            before = catalog.project_snapshot(db, project.id)
            same_legacy_name = not data.get('procurement_method_id') and data.get('method') == project.method
            if not same_legacy_name:
                method = catalog.resolve_method(db, data.get('procurement_method_id'), data.get('method'), data.get('procurement_regime'), existing_project=project)
                method_changed = not before or before['method_id'] != method['id']
                if method_changed or sync_method_flow:
                    if __package__:from . import project_workflow_editor
                    else:import project_workflow_editor
                    rows = catalog.method_stages(db, method)
                    next_online = method['builtin_kind'] == '网上竞价' or any('online_bidding' in row['modules'] for row in rows)
                    if not next_online:
                        tables = db.session.execute(text("SELECT name FROM sqlite_master WHERE type='table' AND name IN ('online_bidding_ledgers','online_bidding_history')")).scalars()
                        if any(db.session.execute(text(f'SELECT 1 FROM {table} WHERE project_id=:pid LIMIT 1'),{'pid':pid}).first() for table in list(tables)):
                            raise catalog.CatalogError('FLOW_DEPENDENCIES','项目已有网上竞价台账或历史记录，不能直接更改为不含竞价的采购方式',409)
                    impact = project_workflow_editor.apply_method_flow(db, project, method,
                        data.get('method_flow_fingerprint'), session['user_id'], explicit_sync=sync_method_flow)
                    # Flow-only reconciliation must not silently adopt newer
                    # quantity/exception policies from the shared method catalog.
                    if method_changed:
                        # A different method needs a fresh platform decision. Keep quotes
                        # and the original registration data available for review.
                        catalog._sql(db, '''UPDATE electronic_tender_ledgers
                            SET cutoff_snapshot=NULL,revision=revision+1
                            WHERE project_id=:pid AND cutoff_snapshot IS NOT NULL''', {'pid':pid})
                        catalog.bind_project(db, project, method)
                        project.method = method['name']
                    if next_online:
                        stage_templates.initialize_online_bidding_scope(db.session, text, project.id, '网上竞价')
                    if project.no_deposit and 'no_deposit' not in data:
                        no_deposit_workflow.apply(db, project.id, True)
                    if method_changed:
                        catalog._audit(db, 'project_method_change', project.id, dict(before=before, after=catalog.project_snapshot(db, project.id)), session['user_id'])
                    if sync_method_flow:
                        catalog._audit(db, 'project_method_flow_sync', project.id,
                            dict(method_id=method['id'], method_revision=method['revision'], archived_history=impact['archived_history'],
                                 preserved_completed=impact['preserved_completed']), session['user_id'])
        if 'electronic_tender' in data:
            electronic_tender.change_mode(db,project,data['electronic_tender'],session['user_id'])
        for field in ('name', 'number', 'purchaser', 'budget', 'notes', 'prepare_owner', 'review_owner'):
            if field in data:
                setattr(project, field, data[field])
        if 'year' in data:
            project.year = int(data['year'])
        if 'is_terminated' in data:
            project.is_terminated = data['is_terminated']
            project.terminated_type = data.get('terminated_type') or 'terminated' if project.is_terminated else ''
            if not project.is_terminated:
                project.terminated_reason = ''
        elif 'terminated_type' in data:
            project.terminated_type = data['terminated_type'] or ''
            project.is_terminated = bool(project.terminated_type)
        if 'terminated_reason' in data:
            project.terminated_reason = str(data['terminated_reason'] or '')
        if 'second_tender_id' in data:
            value = data['second_tender_id']
            target = None if value in (None, '') else int(value)
            if target == project.id:
                raise ValueError('不能将项目自身关联为二次招标')
            if target is not None and db.session.get(Project, target) is None:
                raise ValueError('二次招标关联的项目不存在')
            project.second_tender_id = target
        transition = None
        if 'no_deposit' in data:
            project.no_deposit = data['no_deposit']
            transition = no_deposit_workflow.apply(db, pid, project.no_deposit)
        if 'procurement_archive_sent' in data:
            value = data['procurement_archive_sent']
            if value != project.procurement_archive_sent:
                project.procurement_archive_sent_date = date.today() if value else None
            project.procurement_archive_sent = value
            sync = models.get('_sync_archive_checklist')
            if callable(sync):sync(project)
        catalog.record_project_end(db, project, was_terminated)
        db.session.commit()
        db.session.expire(project, ['stages'])
        payload = project_payload(models, project)
        if transition is not None:payload['no_deposit_transition'] = transition
        return jsonify(payload)
    except (catalog.CatalogError, ValueError, TypeError, SQLAlchemyError) as error:
        return fail(db, error)


def add_result_scopes(database, rows):
    """Fetch special results once per page, including groups without a winning supplier."""
    by_id = {row['id']: row for row in rows if isinstance(row, dict) and row.get('id')}
    ids = list(by_id)
    for start in range(0, len(ids), 500):
        page = ids[start:start + 500]
        params = {f'id{i}': pid for i, pid in enumerate(page)}
        placeholders = ','.join(':' + key for key in params)
        scopes = catalog._sql(database,
            f'SELECT project_id, lot_key, revision, scenario FROM special_result_scopes '
            f'WHERE project_id IN ({placeholders}) ORDER BY project_id,lot_key', params)
        for pid, lot_key, revision, mode in scopes:
            row = by_id[pid]
            row.setdefault('special_results', []).append(dict(lot_id=lot_key or None, mode=mode, revision=revision))
            for bid in row.get('bid_results', []):
                if (bid.get('lot_id') or 0) == lot_key:
                    bid['special_result_mode'] = mode


def _register_lot_outcomes(app, db, models):
    """Enforce the same lot boundaries in the source and legacy desktop routes."""
    import re
    if __package__:
        from . import lot_supplier_risk as risk, account_permissions, recycle_bin
    else:
        import lot_supplier_risk as risk, account_permissions, recycle_bin

    @app.get('/api/projects/<int:pid>/lots/<int:lid>/outcomes')
    def lot_outcomes(pid, lid):
        project, denied = authorize(models, pid=pid)
        if denied:
            return denied
        if not any(l.id == lid for l in project.lots) or recycle_bin.is_deleted(db, 'project', pid):
            return jsonify(error='采购包不存在'), 404
        # The project view can be refreshed before the separate file upload finishes.
        # Read only this package's visible attachment metadata on each history open.
        hidden=recycle_bin.deleted_ids(db,'attachment',project_id=pid)
        files=[dict(id=row[0],filename=row[1]) for row in catalog._sql(db,
            "SELECT id,filename FROM attachments WHERE project_id=:pid AND description LIKE :prefix ORDER BY id",
            dict(pid=pid,prefix=f'【采购包处理 #{lid}】%')) if row[0] not in hidden]
        if not catalog._sql(db, "SELECT 1 FROM sqlite_master WHERE type='table' AND name='lot_supplier_events'").first():
            return jsonify(events=[],files=files)
        rows = catalog._sql(db, """SELECT event_type,created_at,payload_json FROM lot_supplier_events
            WHERE project_id=:pid AND lot_id=:lid AND event_type IN
            ('response_shortage_manual','lot_feibiao','lot_restored') ORDER BY id DESC""",dict(pid=pid,lid=lid))
        return jsonify(files=files,events=[dict(kind=r[0], created_at=r[1], data=json.loads(r[2])) for r in rows])

    @app.before_request
    def check_lot_outcome():
        if request.method not in ('POST','PUT','PATCH','DELETE'):
            return None
        match = re.fullmatch(r'/api/projects/(\d+)/(lots|registrations|bid-results|notice-deliveries)(?:/(\d+))?', request.path)
        if not match:
            return None
        pid, group, key = int(match[1]), match[2], int(match[3] or 0)
        data = request.get_json(silent=True) or {}
        if not isinstance(data,dict):
            return jsonify(error='请核对提交内容'),400
        action = data.get('lot_action') if group == 'lots' else None
        reprocure = group == 'lots' and data.get('reprocurement_source_lot_id')
        project, denied = authorize(models, pid=pid, write=True, admin=bool(reprocure or action=='restore'))
        if denied:
            return denied
        if 'account_permissions' in app.extensions and not account_permissions.request_can(app,'edit_projects'):
            return jsonify(error='没有项目编辑权限'),403
        try:
            catalog._lock(db)
            db.session.refresh(project)
            if recycle_bin.is_deleted(db,'project',pid):
                return jsonify(error='项目不存在'),404
            closed = electronic_tender.closed_lot_ids(db,pid)
            if group != 'lots':
                if not closed:
                    return None
                collection={'registrations':'registrations','bid-results':'bid_results','notice-deliveries':'notice_deliveries'}[group]
                old=next((r for r in getattr(project,collection,[]) if r.id==key),None)
                previous=getattr(old,'lot_id',None)
                target=int(data.get('lot_id',previous) or 0)
                if previous in closed or target in closed:
                    raise catalog.CatalogError('LOT_CLOSED','该采购包已流标或废标，历史记录仅供核对',409)
                if not target and request.method!='DELETE':
                    raise ValueError('请指定仍在采购的包')
                return None
            if not key:
                return None
            lot=next((l for l in project.lots if l.id==key),None)
            if not lot:
                return jsonify(error='采购包不存在'),404
            if action not in ('manual_liubiao','manual_feibiao','restore'):
                if request.method=='DELETE' and closed and key not in closed and len(closed)+1==len(project.lots):
                    raise catalog.CatalogError('LAST_ACTIVE_LOT','不能删除最后一个在采包，请核对流标或废标记录',409)
                if key in closed:
                    raise catalog.CatalogError('LOT_CLOSED','该采购包已结束，保留原包资料和处理记录',409)
                return None
            if request.method!='PUT':
                raise ValueError('操作方式不正确')
            previous=bool(project.is_terminated)
            if action=='restore':
                if data.get('expected_status') and data['expected_status'] != getattr(risk._load_control(db,key),'status',None):
                    raise catalog.CatalogError('LOT_CONFLICT','采购包状态已变化，请刷新后核对',409)
                result=risk.restore_lot(db,project,lot,data.get('reason'),session['user_id'])
                project.is_terminated=False
                project.terminated_type=None
                project.terminated_reason=''
            else:
                if 'expected_open' in data and sorted(data['expected_open']) != sorted(l.id for l in project.lots if l.id not in closed):
                    raise catalog.CatalogError('LOT_CONFLICT','采购包范围已变化，请刷新后重新核对',409)
                result=risk.close_lot(db,project,lot,action.removeprefix('manual_'),data.get('response_count'),
                    data.get('reason'),session['user_id'],phase=data.get('phase','opening'),occurred_at=data.get('occurred_at'))
            catalog.record_project_end(db,project,previous)
            db.session.commit()
            return jsonify(result)
        except (catalog.CatalogError,ValueError,TypeError,SQLAlchemyError) as error:
            return fail(db,error)


def register(app, database, models):
    if app.extensions.get('procurement_catalog'):
        return
    models = dict(models, db=database)
    if __package__:from . import project_record_versions
    else:import project_record_versions
    project_record_versions.register(app, database, models, authorize)
    if __package__:from . import supplier_quantity as quantity
    else:import supplier_quantity as quantity
    with app.app_context():
        try:
            catalog.migrate_legacy(database, models['load_app_settings'](), models.get('STAGES', []))
            catalog.install_center_methods(database)
            quantity.ensure_schema(database)
            database.session.commit()
        except Exception:
            database.session.rollback()
            raise
    if __package__:
        from . import special_results, special_result_files, engineering_tender
    else:
        import special_results, special_result_files, engineering_tender
    _register_lot_outcomes(app, database, models)
    electronic_tender.register(app,database,models,authorize)
    engineering_tender.register(app, database, models, authorize)
    special_results.register(app, database, models, authorize)
    special_result_files.register(app, database, models, authorize)
    def referenced_registration(pid, rid):
        catalog._lock(database)
        return catalog._sql(database, 'SELECT 1 FROM special_result_entries '
            'WHERE project_id=:pid AND registration_id=:rid LIMIT 1', dict(pid=pid, rid=rid)).first() is not None

    def referenced_lot(pid, lid):
        catalog._lock(database)
        return catalog._sql(database, 'SELECT 1 FROM special_result_scopes '
            'WHERE project_id=:pid AND lot_key=:lid', dict(pid=pid, lid=lid)).first() is not None

    def purge_result_scopes(pid):
        for table in ('special_result_entries', 'special_result_revisions', 'special_result_scopes'):
            catalog._sql(database, f'DELETE FROM {table} WHERE project_id=:pid', dict(pid=pid))

    app.extensions['special_result_registration_used'] = referenced_registration
    app.extensions['special_result_lot_used'] = referenced_lot
    app.extensions['special_result_purge'] = purge_result_scopes

    def engineering_registration_used(pid, rid):
        catalog._lock(database)
        return engineering_tender.referenced_registration(database, pid, rid)

    def engineering_lot_used(pid, lid):
        catalog._lock(database)
        return engineering_tender.referenced_lot(database, pid, lid)

    app.extensions['engineering_registration_used'] = engineering_registration_used
    app.extensions['engineering_lot_used'] = engineering_lot_used
    def purge_empty_lot(pid, lid):
        catalog._lock(database)
        engineering_tender.purge_empty_lot(database, pid, lid)
        # Lot keys may be reused. Remove only this lot's decisions, in the
        # deletion transaction, after checking references and retaining an audit.
        params = dict(p=pid, l=lid)
        row = electronic_tender.ledger(database, pid)
        entries = json.loads(row['counts_json'])
        removed = [e for e in entries if e.get('lot_id') == lid]
        if removed:
            catalog._audit(database, 'electronic_lot_removed', pid, removed, session['user_id'])
        catalog._sql(database, """UPDATE electronic_tender_ledgers SET counts_json=:counts,
            revision=revision+1 WHERE project_id=:p""",
            dict(p=pid, counts=catalog._json([e for e in entries if e.get('lot_id') != lid])))
        for table in ('procurement_quantity_overrides', 'supplier_quantity_decisions'):
            scope = ' WHERE project_id=:p AND lot_id=:l'
            saved = [dict(r) for r in catalog._sql(database, 'SELECT * FROM '+table+scope, params).mappings()]
            if saved:
                catalog._audit(database, 'lot_removed_'+table, pid, saved, session['user_id'])
                catalog._sql(database, 'DELETE FROM '+table+scope, params)

    app.extensions['engineering_purge_empty_lot'] = purge_empty_lot
    app.extensions['engineering_purge'] = lambda pid: engineering_tender.purge_project(database, pid)
    app.extensions['procurement_catalog'] = models

    def protected(admin=False):
        def decorate(fn):
            @wraps(fn)
            def wrapped(*args, **kwargs):
                _, denied = authorize(models, write=request.method != 'GET', admin=admin)
                if denied:return denied
                try:return fn(*args, **kwargs)
                except (catalog.CatalogError, ValueError, TypeError, SQLAlchemyError) as error:return fail(database, error)
            return wrapped
        return decorate

    @protected()
    def listing():
        if request.method == 'GET':
            return jsonify({**catalog.load_catalog(database), 'stage_module_catalog': stage_templates.module_catalog_payload()})
        _, denied = authorize(models, write=True, admin=True)
        if denied:return denied
        value = body();revision = value.pop('revision', None)
        row = catalog.save_method(database, value, revision, session['user_id'])
        database.session.commit()
        return jsonify(method=row, revision=catalog.load_catalog(database)['revision']), 201

    @protected(admin=True)
    def modifying(mid):
        value = body();revision = value.pop('revision', None)
        if request.method == 'DELETE':
            catalog.delete_method(database, mid, revision, session['user_id']);row = None
        else:
            row = catalog.save_method(database, value, revision, session['user_id'], mid)
        database.session.commit()
        return jsonify(method=row, revision=catalog.load_catalog(database)['revision'])

    @protected(admin=True)
    def reorder():
        value = body()
        result = catalog.reorder_methods(database, value.get('ids'), value.get('revision'), session['user_id'])
        database.session.commit()
        return jsonify(result)

    @protected(admin=True)
    def common_flow():
        value = body()
        result = catalog.save_common_flow(database, value.get('stages'), value.get('revision'), session['user_id'])
        database.session.commit()
        return jsonify(result)

    app.add_url_rule('/api/procurement-methods', 'procurement_methods', listing, methods=['GET','POST'])
    app.add_url_rule('/api/procurement-methods/<mid>', 'procurement_method', modifying, methods=['PATCH','DELETE'])
    app.add_url_rule('/api/procurement-methods/reorder', 'procurement_method_reorder', reorder, methods=['POST'])
    app.add_url_rule('/api/procurement-common-flow', 'procurement_common_flow', common_flow, methods=['PUT'])

    @protected()
    def project_flow(pid, action):
        project, denied = authorize(models, write=True, pid=pid)
        if denied:return denied
        if __package__:from . import project_workflow_editor as editor
        else:import project_workflow_editor as editor
        value = body()
        if action == 'preview':
            if value.get('mode') == 'method':
                method = catalog.resolve_method(database, value.get('procurement_method_id'), existing_project=project)
                if not method['enabled']:
                    raise catalog.CatalogError('METHOD_DISABLED', '采购方式已停用，请重新选择', 409)
                return jsonify(editor.preview_method_flow(database, project, method))
            return jsonify(editor.preview_project_flow(database, project, value.get('stages')))
        result = editor.apply_project_flow(database, project, value.get('stages'), value.get('base_fingerprint'), session['user_id'])
        database.session.commit()
        database.session.expire(project, ['stages'])
        return jsonify(preview=result, project=project_payload(models, project))

    for action in ('preview','commit'):
        app.add_url_rule('/api/projects/<int:pid>/workflow/'+action, 'project_workflow_'+action,
                         project_flow, defaults={'action':action}, methods=['POST'])

    @protected()
    def quantity_status(pid):
        project, denied = authorize(models, write=request.method != 'GET', pid=pid)
        if denied:return denied
        if request.method == 'GET':
            return jsonify(stage_key=request.args.get('stage_key'), items=quantity.stage_quantities(database, project, request.args.get('stage_key')))
        result = quantity.confirm_quantity(database, project, body(), session['user_id'])
        database.session.commit()
        return jsonify(item=result)

    app.add_url_rule('/api/projects/<int:pid>/supplier-quantity', 'supplier_quantity_status', quantity_status, methods=['GET'])
    app.add_url_rule('/api/projects/<int:pid>/supplier-quantity/confirm', 'supplier_quantity_confirm', quantity_status, methods=['POST'])

    @app.before_request
    def guard_quantity_completion():
        import re
        if request.method not in ('POST','PUT','PATCH'):return None
        single = re.fullmatch(r'/api/projects/(\d+)/stages/([^/]+)', request.path)
        batch = request.path == '/api/batch/advance-stage'
        if not single and not batch:return None
        value = request.get_json(silent=True)
        if not isinstance(value, dict):return None
        if single and not (value.get('completed') or value.get('skipped')):return None
        _, denied = authorize(models, write=True)
        if denied:return denied
        try:
            ids = value.get('project_ids') if batch else [int(single[1])]
            key = value.get('stage_key') if batch else single[2]
            if not isinstance(ids, list) or len(ids) > 500 or not all(type(x) is int and x > 0 for x in ids):
                raise ValueError('项目标识列表不正确')
            # Keep authoritative quantity reads and the downstream stage write
            # in the same SQLite transaction, including the complete batch.
            catalog._lock(database)
            database.session.expire_all()
            problems = []
            for pid in dict.fromkeys(ids):
                project, denied = authorize(models, pid=pid)
                if denied:return denied
                stage = next((s for s in project.stages if s.stage_key == key), None)
                if stage and (stage.completed or stage.skipped):continue
                problem = quantity.validate_stage_advance(database, project, key, actor=session['user_id'])
                if problem:problems.append(dict(project_id=pid, **problem))
            if problems:
                if batch:return jsonify(error='所选项目有数量事项待人工确认，本次未批量推进',code='SUPPLIER_QUANTITY_CONFIRMATION_REQUIRED',projects=problems),409
                return jsonify(problems[0]),409
        except (catalog.CatalogError, ValueError, TypeError, SQLAlchemyError) as error:return fail(database, error)
        return None

    @app.before_request
    def compatibility_settings():
        if request.path != '/api/settings' or request.method != 'PATCH':return None
        value = request.get_json(silent=True)
        if not isinstance(value, dict) or not {'stage_templates','supplier_minimums','stage_template_sync_method'}.intersection(value):return None
        _, denied = authorize(models, write=True, admin=True)
        if denied:return denied
        try:
            if 'stage_template_sync_method' in value:
                raise catalog.CatalogError('BULK_FLOW_DISABLED', '默认模板只影响新项目；请在需要调整的单个项目内预览并修改流程', 409)
            if set(value) - {'stage_templates','supplier_minimums','catalog_revision'}:
                raise catalog.CatalogError('MIXED_SETTINGS', '采购方式规则须单独保存，不能与其他系统设置混合提交')
            catalog._lock(database)
            cat = catalog.load_catalog(database)
            catalog._revision(cat['revision'], value.get('catalog_revision'))
            for field in ('stage_templates','supplier_minimums'):
                if field not in value:continue
                if not isinstance(value[field], dict):raise ValueError('兼容配置格式不正确')
                for name, item in value[field].items():
                    candidates = [m for m in catalog.load_catalog(database)['methods'] if m['name'] == name]
                    if len(candidates) != 1:raise catalog.CatalogError('AMBIGUOUS_METHOD', '采购方式名称不能唯一匹配，请使用新版目录编辑')
                    method = candidates[0]
                    change = dict(template_mode='independent', stages=item) if field == 'stage_templates' else dict(quantity_rule=dict(mode='unfixed' if item is None else 'fixed', minimum=item))
                    catalog.save_method(database, change, method['revision'], session['user_id'], method['id'])
            database.session.commit()
            return jsonify(settings=projection(database))
        except (catalog.CatalogError, ValueError, TypeError, SQLAlchemyError) as error:return fail(database, error)

    @app.after_request
    def add_catalog_metadata(response):
        # Static JSON distributions may be streamed. Restrict enrichment before
        # reading a body so the reader's locale map stays an untouched file.
        path = request.path
        detail = path.startswith('/api/projects/') and path.removeprefix('/api/projects/').isdigit()
        if not (detail or (request.method == 'GET' and path in ('/api/settings','/api/projects'))):
            return response
        if response.status_code >= 400 or not response.is_json:return response
        value = response.get_json()
        if request.path == '/api/settings' and request.method == 'GET' and isinstance(value, dict):
            value.update(projection(database))
        elif request.path == '/api/projects' and request.method == 'GET' and (
            isinstance(value, list) or (isinstance(value, dict) and isinstance(value.get('items'), list))
        ):
            target_rows = value if isinstance(value, list) else value['items']
            add_result_scopes(database, target_rows)
            snapshots = {r[0]: json.loads(r[1]) | {'workflow_revision':r[2]} for r in catalog._sql(database, 'SELECT project_id,snapshot_json,workflow_revision FROM project_procurement_snapshots')}
            current = {m['id']:m for m in catalog.load_catalog(database)['methods']}
            end_dates = {r[0]:(r[1],r[2]) for r in catalog._sql(database,
                'SELECT project_id,created_at_snapshot,ended_at FROM project_end_dates')}
            for row in target_rows:
                snap = snapshots.get(row.get('id'))
                if snap and snap['method_id'] in current:
                    method = current[snap['method_id']]
                    row['procurement'] = {**snap, 'current_name':method['name'], 'current_enabled':method['enabled']}
                    row['method'] = catalog.project_method_label(snap, row.get('method', method['name']))
                row.update(catalog.enrich_project_timeline(database, row, end_dates))
        elif request.path.startswith('/api/projects/') and request.path.removeprefix('/api/projects/').isdigit() and isinstance(value, dict) and 'id' in value:
            project = database.session.get(models['Project'], value['id'])
            if project:
                add_result_scopes(database, [value])
                value["engineering_lots"] = [
                    {"lot_id": key or None, "pricing": pricing}
                    for key, pricing in catalog._sql(database,
                        "SELECT lot_key,json_extract(settings_json,'$.pricing') FROM engineering_tender_lots WHERE project_id=:pid ORDER BY lot_key",
                        {"pid": project.id})
                ]
                if any('modules' not in row for row in value.get('stages',[])):
                    value=stage_templates.serialize_v5_project_payload(database.session,text,project,value,{},stage_templates.PROCUREMENT_METHODS,models.get('STAGES',[]))
                value = catalog.enrich_project(database, project, value)
                value = catalog.enrich_project_timeline(database, dict(value,
                    is_terminated=bool(project.is_terminated), terminated_type=project.terminated_type))
        else:return response
        response.set_data(json.dumps(value, ensure_ascii=False))
        response.headers.pop('Content-Length', None)
        return response
