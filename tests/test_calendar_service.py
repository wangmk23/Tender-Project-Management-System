import sqlite3
import tempfile
import unittest
from types import SimpleNamespace
from flask import Flask
from sqlalchemy import create_engine, event, text
from sqlalchemy.orm import Session
from src.backend_patches import calendar_service as cs
from src.backend_patches import stage_templates

class CalendarServiceTests(unittest.TestCase):
    def test_calendar_uses_each_projects_snapshot_even_without_a_venue(self):
        engine = create_engine('sqlite://')
        with tempfile.TemporaryDirectory() as folder, Session(engine) as session:
            session.execute(text('CREATE TABLE stages(project_id INTEGER, stage_key TEXT, '
                                 'planned_datetime TEXT, stage_name TEXT, modules_json TEXT, '
                                 'opening_location TEXT, template_removed INTEGER)'))
            session.execute(text('INSERT INTO stages VALUES '
                                 '(:pid,:key,:at,:name,:modules,:venue,:removed)'), [
                dict(pid=1, key='session', at='1999-12-12 08:00', name='第一标开标',
                     modules='["bid_opening"]', venue='', removed=0),
                dict(pid=2, key='session', at='1999-12-12 08:00', name='原项目评审',
                     modules='["evaluation"]', venue='旧地址', removed=1),
                dict(pid=3, key='session', at='1999-11-12 08:00', name='上月开标',
                     modules='["bid_opening"]', venue='上月地址', removed=0),
            ])
            session.commit()
            app = Flask(__name__)

            @app.get('/api/calendar')
            def calendar_data():
                rows = [dict(project_id=pid, stage_key='session', stage_name='session') for pid in (1, 2)]
                rows.append(dict(rows[0], kind='business_deadline', stage_name='答复期限'))
                return {'cells': [{'date_str': '1999-12-12', 'events': rows}]}

            cs.register(app, SimpleNamespace(session=session), {'Project': object, 'DATA_DIR': folder})
            stage_reads = []

            @event.listens_for(engine, 'before_cursor_execute')
            def count_stage_reads(_conn, _cursor, sql, _params, _context, _many):
                if 'FROM STAGES' in sql.upper():
                    stage_reads.append(sql)

            data = app.test_client().get('/api/calendar?year=1999&month=12').get_json()
            opening, evaluation, deadline = data['cells'][0]['events']
            self.assertEqual(opening['stage_name'], '第一标开标')
            self.assertIs(opening['is_opening'], True)
            self.assertFalse(opening.get('opening_location'))
            self.assertEqual(evaluation['stage_name'], '原项目评审')
            self.assertIs(evaluation['is_opening'], False)
            self.assertIs(evaluation['template_removed'], True)
            self.assertNotIn('opening_location', evaluation)
            self.assertEqual(deadline, dict(project_id=1, stage_key='session', stage_name='答复期限', kind='business_deadline'))
            self.assertEqual(len(stage_reads), 1)

    def test_older_calendar_and_final_month_keep_their_stage_venues(self):
        with tempfile.TemporaryDirectory() as folder, Session(create_engine('sqlite://')) as session:
            session.execute(text('CREATE TABLE stages(project_id INTEGER,stage_key TEXT,planned_datetime TEXT,opening_location TEXT)'))
            for year in (1999,9999):
                session.execute(text("INSERT INTO stages VALUES (1,'bid_opening',:plan,'公司')"), {'plan':f'{year}-12-31 09:30:00'})
            app = Flask(__name__)
            @app.get('/api/calendar')
            def calendar_data():
                stage = {'project_id':1,'stage_key':'bid_opening'}
                return {'cells':[{'events':[stage,dict(stage,kind='business_deadline')]}]}
            cs.register(app, SimpleNamespace(session=session), {'Project':object,'DATA_DIR':folder})
            for year in (1999,9999):
                data = app.test_client().get(f'/api/calendar?year={year}&month=12').get_json()
                stage, deadline = data['cells'][0]['events']
                self.assertEqual(stage.get('opening_location'),'公司',year)
                self.assertNotIn('opening_location',deadline)

    def test_opening_locations_follow_the_month_project_and_opening_module(self):
        con = sqlite3.connect(':memory:')
        self.addCleanup(con.close)
        con.row_factory = sqlite3.Row
        con.execute('CREATE TABLE stages(project_id INTEGER, stage_key TEXT, planned_datetime TEXT)')
        def month_locations():
            return stage_templates.calendar_opening_locations(con, str, 2026, 12)
        self.assertEqual(month_locations(), {})
        con.execute('ALTER TABLE stages ADD COLUMN opening_location TEXT')
        con.execute("INSERT INTO stages VALUES (1,'bid_opening','2026-12-09 09:30:00','公司')")
        self.assertEqual(month_locations(), {(1,'bid_opening'):'公司'})
        con.execute('ALTER TABLE stages ADD COLUMN modules_json TEXT')
        con.executemany('INSERT INTO stages VALUES (?,?,?,?,?)', [
            (2,'custom','2026-12-09 09:30:00','  二楼会议室  ','["bid_opening"]'),
            (2,'evaluation','2026-12-09 10:30:00','旧地点','["evaluation"]'),
            (3,'bid_opening','2026-12-09 09:30:00','已改模块','["evaluation"]'),
            (4,'bid_opening','2027-01-01 00:00:00','下一月',None),
        ])
        self.assertEqual(month_locations(), {(1,'bid_opening'):'公司',(2,'custom'):'二楼会议室'})
        con.execute("UPDATE stages SET opening_location='' WHERE project_id=1")
        self.assertNotIn((1,'bid_opening'), month_locations())

    def test_holiday_makeup_and_cash_events_share_cells(self):
        raw=dict(cells=[dict(empty=False,date_str='2026-10-01',day=1,events=[]),dict(empty=False,date_str='2026-10-10',day=10,events=[])])
        event=dict(event_id='cash:1',date_str='2026-10-10',stage_name='保证金退还截止')
        result=cs.enrich_calendar(raw,2026,10,[event])
        self.assertEqual(result['cells'][0]['holiday']['status'],'holiday')
        self.assertEqual(result['cells'][1]['holiday']['label'],'班')
        self.assertEqual(result['cells'][1]['events'],[event])
        self.assertEqual(raw['cells'][1]['events'],[])
        self.assertTrue(result['holiday_calendar']['confirmed'])

    def test_unknown_year_stays_explicit_and_no_duplicates(self):
        raw=dict(cells=[dict(empty=False,date_str='2027-01-01',events=[dict(event_id='cash:1')])])
        result=cs.enrich_calendar(raw,2027,1,[dict(event_id='cash:1',date_str='2027-01-01')])
        self.assertEqual(len(result['cells'][0]['events']),1)
        self.assertFalse(result['holiday_calendar']['confirmed'])

if __name__=='__main__':unittest.main()
