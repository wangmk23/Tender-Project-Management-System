import copy
import json
import unittest
from concurrent.futures import ThreadPoolExecutor
from io import BytesIO
from pathlib import Path
from threading import Barrier
from types import ModuleType
from unittest.mock import patch

from sqlalchemy import event, text

from src.backend_patches import electronic_tender, engineering_tender, procurement_api, recycle_bin, tender_guarantee
from tests import test_electronic_tender as electronic_fixture
from tests import test_procurement_method_api as fixture


class EngineeringTenderTests(unittest.TestCase):
    login = fixture.ProcurementMethodApiTests.login
    tearDown = fixture.ProcurementMethodApiTests.tearDown
    catalog = fixture.ProcurementMethodApiTests.catalog
    create = fixture.ProcurementMethodApiTests.create
    public_project = electronic_fixture.ElectronicTenderTests.project
    electronic_state = electronic_fixture.ElectronicTenderTests.state

    def setUp(self):
        fixture.ProcurementMethodApiTests.setUp(self)
        db = self.db

        class Lot(db.Model):
            __tablename__ = 'project_lots'
            id = db.Column(db.Integer, primary_key=True)
            project_id = db.Column(db.Integer, db.ForeignKey('projects.id'))
            lot_number = db.Column(db.String)
            lot_name = db.Column(db.String)

        class Bidder(db.Model):
            __tablename__ = 'supplier_registrations'
            id = db.Column(db.Integer, primary_key=True)
            project_id = db.Column(db.Integer, db.ForeignKey('projects.id'))
            lot_id = db.Column(db.Integer, db.ForeignKey('project_lots.id'))
            company_name = db.Column(db.String)
            bidder_type = db.Column(db.String, default='standalone')

        del self.Project.lots, self.Project.registrations
        self.Project.lots = db.relationship(Lot)
        self.Project.registrations = db.relationship(Bidder)
        self.Lot, self.Bidder = Lot, Bidder
        db.session.execute(text('ALTER TABLE project_lots ADD COLUMN lot_name TEXT'))
        db.create_all()
        tender_guarantee.ensure_schema(db)
        recycle_bin.ensure_schema(db)
        db.session.commit()
        self.models = self.app.extensions['procurement_catalog']
        self.models['get_export_dir'] = lambda: Path(self.tmp.name) / '导出'
        self.app.config['IS_DESKTOP'] = True
        engineering_tender.register(self.app, db, self.models, procurement_api.authorize)
        self.pid = 1

    def set_lots(self):
        self.db.session.add_all([
            self.Lot(id=21, project_id=self.pid, lot_number='一标', lot_name='施工'),
            self.Lot(id=22, project_id=self.pid, lot_number='二标', lot_name='监理')])
        self.db.session.commit()

    def bidder(self, rid=11, name='施工甲', lot=None):
        self.db.session.add(self.Bidder(id=rid, project_id=self.pid, lot_id=lot, company_name=name))
        self.db.session.commit()

    def url(self, lot=0):
        return f'/api/projects/{self.pid}/engineering-lots/{lot}'

    def read(self, lot=0):
        response = self.client.get(self.url(lot))
        self.assertEqual(response.status_code, 200, response.get_data(as_text=True))
        return response.json

    def put(self, draft, lot=0):
        return self.client.put(self.url(lot), json={k: draft[k] for k in
            ('settings', 'bidders', 'revision', 'roster_token')}, headers=self.headers)

    def confirm_opening(self):
        state = self.electronic_state(self.pid)
        response = self.client.put(f'/api/projects/{self.pid}/electronic-tender/registration',
            headers=self.headers, json=dict(revision=state['revision'], record_version=state['record_version'],
            results=[dict(lot_id=l.id, meets_minimum=True) for l in self.db.session.get(self.Project, self.pid).lots]
                    or [dict(lot_id=None, meets_minimum=True)]))
        self.assertEqual(response.status_code, 200, response.json)

    def quote(self, rid, value, pricing=None):
        state = self.electronic_state(self.pid)
        body = dict(revision=state['revision'], record_version=state['record_version'],
                    quotes=[dict(registration_id=rid, amount=value)])
        if pricing is not None:
            body['pricing_by_lot'] = pricing
        return self.client.put(f'/api/projects/{self.pid}/electronic-tender/quotes', json=body, headers=self.headers)

    def record_validity(self, records, stale=False, amounts=None):
        project = self.db.session.get(self.Project, self.pid)
        roster = tender_guarantee.roster_fingerprint(tender_guarantee._registrations(project))
        data = dict(confirmed=True, records=records, amounts=amounts or [], rules=[])
        self.db.session.execute(text('INSERT OR REPLACE INTO tender_ledgers VALUES(:pid,1,:d,:r,\'[]\')'),
                                dict(pid=self.pid, d=json.dumps(data), r='prior' if stale else roster))
        self.db.session.commit()

    def test_empty_read_has_no_writes_and_scope_is_explicit(self):
        self.set_lots()
        self.bidder(15, '后一家', 21)
        self.bidder(12, '先一家', 21)
        self.bidder(13, '另一标段', 22)
        statements = []
        def capture(conn, cursor, statement, params, context, many):
            statements.append(statement.lstrip().split()[0].upper())
        event.listen(self.db.engine, 'before_cursor_execute', capture)
        try:
            data = self.read(21)
            self.assertEqual(self.client.get(self.url(0)).status_code, 404)
            self.assertEqual(self.client.get(self.url(99)).status_code, 404)
        finally:
            event.remove(self.db.engine, 'before_cursor_execute', capture)
        self.assertTrue(set(statements) <= {'SELECT', 'PRAGMA', 'BEGIN'}, statements)
        self.assertEqual((data['lot_id'], data['lot_name'], data['revision']), (21, '施工', 0))
        self.assertEqual([r['registration_id'] for r in data['bidders']], [12, 15])
        self.assertEqual(data['settings']['pricing'], 'amount')
        self.assertEqual([r['eligibility'] for r in data['bidders']], ['pending', 'pending'])

    def test_two_lots_keep_independent_revisions_prices_and_candidates(self):
        self.set_lots()
        self.bidder(11, lot=21)
        self.bidder(12, lot=22)
        a, b = self.read(21), self.read(22)
        a['settings'].update(location='一期', days='120', ceiling='100', pricing='reduction', ranked=True)
        a['bidders'][0].update(quote='0', candidate=True, rank=1, manager='负责人甲', source='开标记录')
        r = self.put(a, 21)
        self.assertEqual(r.status_code, 200, r.json)
        self.assertEqual(r.json['bidders'][0]['quote'], '0')
        self.assertEqual(self.put(b, 22).status_code, 200)
        self.assertEqual(self.read(22)['bidders'][0]['quote'], '')
        self.assertEqual(self.put(a, 21).status_code, 409)
        self.assertEqual(self.read(21)['bidders'][0]['rank'], 1)
        rows = self.db.session.execute(text('SELECT action FROM procurement_config_audit')).scalars().all()
        self.assertIn('engineering_tender_save', rows)

    def test_invalid_ids_types_rank_and_quotes_are_atomic(self):
        self.bidder()
        self.bidder(12)
        data = self.read()
        for label, mutate in [
            ('missing', lambda d: d['bidders'].pop()),
            ('foreign', lambda d: d['bidders'][0].update(registration_id=999)),
            ('duplicate', lambda d: d['bidders'][0].update(registration_id=12)),
            ('boolean id', lambda d: d['bidders'][0].update(registration_id=True)),
            ('settings type', lambda d: d['settings'].update(ranked='true')),
            ('candidate type', lambda d: d['bidders'][0].update(candidate=1)),
            ('unexpected rank', lambda d: d['bidders'][0].update(candidate=True, rank=1)),
            ('bad money', lambda d: d['bidders'][0].update(quote='1.009')),
            ('bad field', lambda d: d['bidders'][0].update(source=['记录'])),
            ('oversize', lambda d: d['settings'].update(scope='长' * 4001)),
            ('zero days', lambda d: d['bidders'][0].update(offered_days=0)),
            ('bad rate', lambda d: (d['settings'].update(pricing='rate'), d['bidders'][0].update(quote='100.1'))),
            ('rank required', lambda d: (d['settings'].update(ranked=True), d['bidders'][0].update(candidate=True))),
            ('duplicate ranks', lambda d: (d['settings'].update(ranked=True),
                [b.update(candidate=True, rank=1) for b in d['bidders']])),
        ]:
            with self.subTest(label=label):
                draft = copy.deepcopy(data)
                mutate(draft)
                self.assertIn(self.put(draft).status_code, (400, 409))
                self.assertEqual(self.read()['revision'], 0)

    def test_roster_change_invalidates_save_and_export_until_reviewed(self):
        self.bidder()
        draft = self.read()
        draft['bidders'][0].update(candidate=True, quote='10.55')
        self.assertEqual(self.put(draft).status_code, 200)
        old = self.read()
        self.bidder(12, '新增投标人')
        self.assertEqual(self.put(old).status_code, 409)
        self.assertEqual(self.client.get(self.url() + '/export').status_code, 409)
        reviewed = self.read()
        self.assertTrue(reviewed['needs_review'])
        self.assertNotEqual(old['roster_token'], reviewed['roster_token'])
        confirmed = self.put(reviewed)
        self.assertEqual(confirmed.status_code, 200)
        self.assertFalse(confirmed.json['needs_review'])

    def test_changed_validity_and_insufficient_deposit_cannot_enter_candidate_draft(self):
        self.bidder()
        self.bidder(12)
        old = self.read()
        records = [dict(registration_id=11, participation='submitted', validity='valid'),
                   dict(registration_id=12, participation='absent', validity='pending')]
        self.record_validity(records)
        self.assertEqual(self.put(old).status_code, 409)
        draft = self.read()
        self.assertEqual([r['eligibility'] for r in draft['bidders']], ['valid', 'invalid'])
        draft['bidders'][1].update(candidate=True, eligibility='valid')
        self.assertEqual(self.put(draft).status_code, 409)
        records[0].update(deposit_status='unpaid', deposit_amount='0')
        self.record_validity(records, amounts=[dict(lot_id=None, amount='30')])
        self.assertEqual(self.read()['bidders'][0]['eligibility'], 'invalid')
        self.record_validity(records, stale=True)
        draft = self.read()
        self.assertTrue(draft['stale_validity'])
        self.assertEqual([b['eligibility'] for b in draft['bidders']], ['pending', 'invalid'])
        draft['bidders'][0].update(candidate=True)
        self.assertEqual(self.put(draft).status_code, 200)
        self.assertEqual(self.client.get(self.url() + '/export').json['code'], 'VALIDITY_STALE')

    def test_view_auth_csrf_termination_and_recycled_project(self):
        self.bidder()
        draft = self.read()
        self.assertEqual(self.client.put(self.url(), json=draft).status_code, 403)
        self.models['can_access_project'] = lambda user, project: False
        self.assertEqual(self.client.get(self.url()).status_code, 403)
        self.models['can_access_project'] = lambda user, project: True
        self.db.session.get(self.Project, self.pid).is_terminated = True
        self.db.session.commit()
        self.assertTrue(self.read()['read_only'])
        self.assertEqual(self.put(draft).status_code, 409)
        self.db.session.execute(text("INSERT INTO recycle_bin_items(entity_type,entity_id,project_id,deleted_at) VALUES('project',1,1,'2026-01-01')"))
        self.db.session.commit()
        for response in (self.client.get(self.url()), self.put(draft), self.client.get(self.url() + '/export')):
            self.assertEqual(response.status_code, 404)

    def test_scoping_after_first_lot_and_deletion_references(self):
        self.bidder()
        draft = self.read()
        draft['bidders'][0].update(candidate=True)
        self.assertEqual(self.put(draft).status_code, 200)
        self.set_lots()
        old = self.read()
        self.assertTrue(old['read_only'])
        self.assertEqual([b['registration_id'] for b in old['bidders']], [11])
        self.assertEqual(self.put(old).status_code, 409)
        self.assertTrue(engineering_tender.referenced_registration(self.db, self.pid, 11))
        self.assertFalse(engineering_tender.referenced_lot(self.db, self.pid, 21))
        self.assertEqual(self.put(self.read(21), 21).status_code, 200)
        self.assertEqual(self.read(21)['revision'], 0)
        changed = self.read(21)
        changed['settings']['location'] = '工程现场'
        self.assertEqual(self.put(changed, 21).status_code, 200)
        self.assertTrue(engineering_tender.referenced_lot(self.db, self.pid, 21))
        cleared = self.read(21)
        cleared['settings']['location'] = ''
        self.assertEqual(self.put(cleared, 21).status_code, 200)
        self.assertFalse(engineering_tender.referenced_lot(self.db, self.pid, 21))
        engineering_tender.purge_empty_lot(self.db, self.pid, 21)
        engineering_tender.purge_project(self.db, self.pid)
        self.assertFalse(engineering_tender.referenced_registration(self.db, self.pid, 11))
        self.db.session.rollback()
        self.assertTrue(engineering_tender.referenced_registration(self.db, self.pid, 11))

    def test_electronic_quote_reserves_bidder_and_lot_without_engineering_settings(self):
        self.set_lots()
        self.bidder(11, '施工单位', 21)
        for quote, used in [('0.00', True), ('50.00', True), ('', False)]:
            electronic_tender.store_quotes(self.db, self.pid, {'11': quote})
            self.assertEqual(engineering_tender.referenced_registration(self.db, self.pid, 11), used)
            self.assertEqual(engineering_tender.referenced_lot(self.db, self.pid, 21), used)
            self.assertFalse(engineering_tender.referenced_lot(self.db, self.pid, 22))

    def test_engineering_and_electronic_quotes_share_unit_and_optimistic_state(self):
        self.pid, _ = self.public_project()
        self.bidder()
        before_open = self.read()
        self.assertTrue(before_open['opening_locked'])
        before_open['bidders'][0].update(quote='1')
        self.assertEqual(self.put(before_open).status_code, 409)
        self.confirm_opening()
        self.assertEqual(self.quote(11, '50.15').status_code, 200)
        draft = self.read()
        self.assertEqual(draft['bidders'][0]['quote'], '50.15')
        draft['settings']['pricing'] = 'rate'
        self.assertEqual(self.put(draft).status_code, 409)
        draft['settings']['pricing'] = 'amount'
        draft['bidders'][0]['quote'] = ''
        self.assertEqual(self.put(draft).status_code, 200)
        draft = self.read()
        draft['settings']['pricing'] = 'rate'
        draft['bidders'][0]['quote'] = '0.001235'
        self.assertEqual(self.put(draft).status_code, 200)
        state = self.electronic_state(self.pid)
        self.assertEqual(state['pricing_by_lot'], {'0':'rate'})
        self.assertEqual(state['quotes']['11'], '0.001235')
        self.assertEqual(self.quote(11, '3').status_code, 409)
        self.assertEqual(self.quote(11, '3', {'0':'amount'}).status_code, 409)
        old = self.read()
        self.assertEqual(self.quote(11, '0', {'0':'rate'}).status_code, 200)
        self.assertEqual(self.put(old).status_code, 409)
        self.assertEqual(self.read()['bidders'][0]['quote'], '0')
        self.assertEqual(self.client.get(self.url() + '/export').status_code, 409)

    def test_ordinary_engineering_quote_survives_mode_switch_and_opening_gate(self):
        self.pid, payload = self.public_project(electronic=False)
        self.bidder()
        draft = self.read()
        draft['settings']['pricing'] = 'reduction'
        draft['bidders'][0]['quote'] = '2.5678'
        self.assertEqual(self.put(draft).status_code, 200)
        project_url = f'/api/projects/{self.pid}'
        switched = self.client.put(project_url, headers=self.headers,
            json=dict(procurement_method_id=payload['procurement']['method_id'], electronic_tender=True,
                      record_version=self.electronic_state(self.pid)['record_version']))
        self.assertEqual(switched.status_code, 200, switched.json)
        locked = self.read()
        self.assertTrue(locked['opening_locked'])
        self.assertEqual(locked['bidders'][0]['quote'], '')
        locked['settings']['location'] = '仍可编辑标段'
        self.assertEqual(self.put(locked).status_code, 200)
        self.confirm_opening()
        self.assertEqual(self.electronic_state(self.pid)['quotes']['11'], '2.5678')
        self.assertEqual(self.read()['bidders'][0]['quote'], '2.5678')

    def test_existing_count_confirmation_gates_both_entry_points_and_closed_lots(self):
        self.pid, _ = self.public_project()
        self.set_lots()
        self.bidder(11, lot=21)
        self.bidder(12, lot=22)
        draft = self.read(21)
        self.assertTrue(draft['opening_locked'])
        draft['bidders'][0].update(candidate=True)
        self.assertEqual(self.put(draft, 21).status_code, 409)
        self.assertEqual(self.quote(11, '123').status_code, 409)
        state = self.electronic_state(self.pid)
        response = self.client.put(f'/api/projects/{self.pid}/electronic-tender/registration',
            headers=self.headers, json=dict(revision=state['revision'], record_version=state['record_version'],
                results=[dict(lot_id=21, meets_minimum=False), dict(lot_id=22, meets_minimum=True)], confirm_shortage=True))
        self.assertEqual(response.status_code, 200, response.json)
        self.assertTrue(self.read(21)['read_only'])
        self.assertTrue(self.read(21)['opening_locked'])
        self.assertFalse(self.read(22)['opening_locked'])
        self.assertEqual(self.quote(11, '123').status_code, 409)
        self.assertEqual(self.quote(12, '123').status_code, 200)

    def test_lot_closed_after_opening_preserves_recorded_response_for_read_only_review(self):
        self.pid, _ = self.public_project()
        self.set_lots()
        self.bidder(11, lot=21)
        self.confirm_opening()
        draft = self.read(21)
        draft['bidders'][0].update(candidate=True, manager='施工负责人', quote='72.18')
        self.assertEqual(self.put(draft, 21).status_code, 200)
        state = self.electronic_state(self.pid)
        response = self.client.put(f'/api/projects/{self.pid}/electronic-tender/registration',
            headers=self.headers, json=dict(revision=state['revision'], record_version=state['record_version'],
                results=[dict(lot_id=21, meets_minimum=False), dict(lot_id=22, meets_minimum=True)], confirm_shortage=True))
        self.assertEqual(response.status_code, 200, response.json)
        closed = self.read(21)
        self.assertTrue(closed['read_only'])
        self.assertEqual((closed['bidders'][0]['manager'], closed['bidders'][0]['quote']), ('施工负责人', '72.18'))
        self.assertEqual(self.put(closed, 21).status_code, 409)
        self.assertEqual(self.client.get(self.url(21)+'/export').status_code, 409)

    def test_concurrent_editors_commit_only_one_draft_for_same_revision(self):
        self.bidder()
        original = self.read()
        barrier = Barrier(2)
        def edit(location):
            client = self.app.test_client()
            with client.session_transaction() as cookie:
                cookie.update(user_id=1, is_admin=True, csrf_token='test-token')
            draft = copy.deepcopy(original)
            draft['settings']['location'] = location
            barrier.wait(timeout=8)
            return client.put(self.url(), json=draft, headers=self.headers).status_code
        with ThreadPoolExecutor(max_workers=2) as executor:
            statuses = list(executor.map(edit, ('甲现场', '乙现场')))
        self.assertEqual(sorted(statuses), [200, 409])
        self.assertEqual(self.read()['revision'], 1)

    def test_export_requires_reviewed_candidate_and_saves_collision_safe_files(self):
        self.bidder()
        self.assertEqual(self.client.get(self.url() + '/export').status_code, 409)
        draft = self.read()
        draft['bidders'][0].update(candidate=True)
        saved = self.put(draft)
        self.assertEqual(saved.status_code, 200, saved.json)
        module = ModuleType('src.backend_patches.engineering_review_export')
        def workbook(state):
            self.assertEqual(state['bidders'][0]['eligibility'], 'pending')
            return BytesIO(b'isolated workbook')
        module.build_workbook = workbook
        export = self.url() + '/export'
        with patch.dict('sys.modules', {module.__name__: module}):
            result = self.client.get(export)
            self.assertEqual(result.status_code, 200)
            self.assertEqual(result.data, b'isolated workbook')
            self.assertIn('attachment', result.headers['Content-Disposition'])
            self.assertEqual(self.client.get(export+'?revision=0').status_code, 409)
            self.assertEqual(self.client.post(export+'?save=1').status_code, 403)
            directory = self.models['get_export_dir']()
            self.assertEqual(self.client.get(export+'?save=1').status_code, 200)
            remote = self.client.post(export+'?save=1', headers=self.headers, environ_base={'REMOTE_ADDR':'192.0.2.8'})
            self.assertEqual(remote.status_code, 403)
            self.assertFalse(directory.exists())
            paths = []
            for _ in range(2):
                r = self.client.post(export+'?save=1', headers=self.headers,
                    json=dict(revision=saved.json['revision'], roster_token=saved.json['roster_token']))
                self.assertEqual(r.status_code, 200, r.json)
                output = Path(r.json['path'])
                self.assertEqual(output.name, r.json['filename'])
                # A Windows runner can expose TEMP as an 8.3 alias of the selected export folder.
                self.assertTrue(output.parent.samefile(directory), (output.parent, directory))
                self.assertEqual(output.read_bytes(), b'isolated workbook')
                paths.append(output)
            self.assertNotEqual(*paths)
