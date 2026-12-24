"""Exercise the real source routes with a temporary project database."""
import unittest
from tests import test_standalone_integration as fixture


class LotOutcomes(unittest.TestCase):
    setUp = fixture.StandaloneIntegrationTests.setUp
    tearDown = fixture.StandaloneIntegrationTests.tearDown

    def save(self, path, payload, method='PUT', status=None):
        response = self.client.open('/api/projects'+path, method=method, json=payload, headers=self.headers)
        if status is None:
            self.assertIn(response.status_code, (200,201), response.json)
        else:
            self.assertEqual(response.status_code,status,response.json)
        return response.json

    def read(self, path=''):
        response = self.client.get('/api/projects'+self.uri+path)
        self.assertEqual(response.status_code,200,response.json)
        return response.json

    def prepare(self, electronic=False):
        self.client.get('/')
        with self.client.session_transaction() as session:
            self.headers = {'X-CSRFToken': session['csrf_token']}
        project = self.save('', dict(number='TEST',name='分包验证',year=2026,method='公开招标',
                                     electronic_tender=electronic,no_deposit=True),'POST')
        self.uri = '/'+str(project['id'])
        self.save(self.uri+'/stages/registration_end',dict(planned_at='2000-01-01T10:00'))
        self.ids = [self.save(self.uri+'/lots',dict(lot_number=str(i),lot_name='测试包'+str(i)),'POST')['id'] for i in (1,2)]
        self.a,self.b = [self.uri+'/lots/'+str(lid) for lid in self.ids]
        self.void = dict(lot_action='manual_feibiao',phase='qualification',response_count=0,
                         occurred_at='2025-01-01T11:00',reason='资格审查后不足')

    def electronic(self, action, **kw):
        current = self.read('/electronic-tender')
        return self.save(self.uri+'/electronic-tender/'+action,
                         dict(revision=current['revision'],record_version=current['record_version'],**kw))

    def test_partial_void_keeps_registration_quotes_and_award_for_other_lot(self):
        self.prepare(True)
        a,b = self.ids
        self.save(self.a,self.void)
        p=self.read()
        self.assertFalse(p['is_terminated'])
        self.assertEqual(p['lot_supplier_state']['voided_count'],1)
        self.assertTrue(self.read('/engineering-lots/'+str(a))['opening_locked'])
        self.assertTrue(self.electronic('registration',results=[dict(lot_id=b,meets_minimum=True)])['registration_confirmed'])
        self.save(self.uri+'/registrations',dict(company_name='禁止登记',lot_id=a),'POST',409)
        ids=[self.save(self.uri+'/registrations',dict(company_name='供应商'+str(i),lot_id=b),'POST')['id'] for i in range(3)]
        self.electronic('quotes',quotes=[dict(registration_id=rid,amount=str(500+i)) for i,rid in enumerate(ids)])
        tg=self.read('/tender-guarantee')
        tg['data'].update(confirmed=True,records=[dict(registration_id=rid,participation='submitted',validity='valid') for rid in ids])
        self.save(self.uri+'/tender-guarantee',dict(revision=tg['revision'],data=tg['data'],reason='核对名单'))
        self.save(self.uri+'/special-results?lot_id='+str(a)+'&format=mode',
                  dict(lot_id=a,revision=0,mode='no_award',notes='无成交',entries=[],items=[]))
        award=dict(lot_id=b,winning_supplier='供应商0',winning_amount='500')
        self.save(self.uri+'/bid-results',dict(award,lot_id=a),'POST',400)
        self.assertFalse(self.read()['bid_results'])
        self.save(self.uri+'/bid-results',award,'POST')
        self.assertEqual(self.read()['bid_results'][0]['lot_id'],b)
        self.save(self.b,self.void,status=400)
        self.assertFalse(self.read()['is_terminated'])

    def test_mixed_rollup_admin_restore_and_new_round(self):
        self.prepare()
        self.save(self.a,self.void)
        self.save(self.b,dict(self.void,expected_open=self.ids),status=409)
        self.save(self.b,dict(self.void,lot_action='manual_liubiao'))
        p=self.read()
        self.assertTrue(p['is_terminated'])
        self.assertEqual(p['terminated_type'],'terminated')
        self.assertEqual(len(p['lot_supplier_state']['items']),2)
        self.save(self.uri,dict(is_terminated=False),status=409)
        self.save(self.a,dict(lot_action='restore',reason='更正'))
        self.assertFalse(self.read()['is_terminated'])
        events=self.read('/lots/'+str(self.ids[0])+'/outcomes')['events']
        self.assertEqual([x['kind'] for x in events],['lot_restored','lot_feibiao'])
        self.assertEqual(events[1]['data']['response_count'],0)
        self.save(self.a,self.void)
        new=dict(reprocurement_source_lot_id=self.ids[0],lot_number='1-2',lot_name='重采',procurement_method='公开招标')
        self.save(self.uri+'/lots',new,'POST')
        self.assertFalse(self.read()['is_terminated'])
        self.assertEqual(len(self.read()['lots']),3)
        self.save(self.uri+'/lots',new,'POST',400)
        self.save(self.a,dict(lot_action='restore',reason='撤销'),status=400)

    def test_invalid_inputs_and_all_void(self):
        self.prepare()
        for arg in [dict(response_count=None),dict(response_count=-1),dict(phase='invalid'),
                    dict(occurred_at='2999-12-31T23:59'),dict(reason=' ')]:
            self.save(self.a,dict(self.void,**arg),status=400)
        self.save(self.a,self.void)
        self.save(self.a,self.void,status=400)
        self.save(self.a,{},'DELETE',409)
        self.save(self.b,self.void)
        self.assertEqual(self.read()['terminated_type'],'feibiao')

    def test_admin_only_restore_and_retry_after_all_flow(self):
        self.prepare()
        for path in [self.a,self.b]:
            self.save(path,dict(self.void,lot_action='manual_liubiao'))
        self.assertEqual(self.read()['terminated_type'],'liubiao')
        with self.app.app_context():
            self.ctx['User'].query.filter_by(username='tester').one().is_admin=False
            self.db.session.commit()
        self.save(self.a,dict(lot_action='restore',reason='核对'),status=403)
        self.save(self.uri+'/lots',dict(reprocurement_source_lot_id=self.ids[0],
                                      procurement_method='公开招标'),'POST',403)
        self.assertTrue(self.read()['is_terminated'])

    def test_electronic_shortage_preserved_when_other_package_is_reconfirmed(self):
        self.prepare(True)
        a,b=self.ids
        self.electronic('registration',results=[dict(lot_id=a,meets_minimum=False),
                                               dict(lot_id=b,meets_minimum=True)],confirm_shortage=True)
        self.electronic('registration',results=[dict(lot_id=b,meets_minimum=True)])
        self.assertFalse(self.read()['is_terminated'])
        self.assertEqual(self.read('/electronic-tender')['closed_lot_ids'],[a])
        self.assertEqual(len(self.read('/lots/'+str(a)+'/outcomes')['events']),1)
        self.save(self.b,{},'DELETE',409)

    def test_history_reads_only_live_package_attachments(self):
        from io import BytesIO
        self.prepare()
        self.save(self.a,self.void)
        files=dict(files=(BytesIO(b'sample'),'test.txt'),description='【采购包处理 #'+str(self.ids[0])+'】 采购包1')
        upload=self.client.post('/api/projects'+self.uri+'/attachments',data=files,headers=self.headers)
        self.assertEqual(upload.status_code,200,upload.json)
        aid=upload.json['uploaded'][0]['id']
        def history(lid):
            return self.read('/lots/'+str(lid)+'/outcomes')['files']
        self.assertEqual(history(self.ids[0]),[dict(id=aid, filename='test.txt')])
        self.assertEqual(history(self.ids[1]),[])
