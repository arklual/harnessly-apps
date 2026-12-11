import importlib.util
import json
import os
import pathlib
import tempfile
import types
import unittest
from unittest.mock import patch
from pathlib import Path
ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('tested_feeder', ROOT / 'feeder.py')
feeder = importlib.util.module_from_spec(spec)
spec.loader.exec_module(feeder)

class FeederTests(unittest.TestCase):
    def test_records_are_not_reopened_until_changed(self):
        with tempfile.TemporaryDirectory() as td:
            p = pathlib.Path(td) / 'record.json'
            p.write_text('{"state":"idle"}')
            c = feeder.JSONCache()
            with patch('builtins.open', wraps=open) as opened:
                self.assertEqual(c.load(str(p))['state'], 'idle')
                self.assertEqual(c.load(str(p))['state'], 'idle')
                self.assertEqual(opened.call_count, 1)
            before = p.stat()
            q = p.with_suffix('.tmp')
            q.write_text('{"state":"busy"}')
            os.utime(q, ns=(before.st_atime_ns, before.st_mtime_ns))
            os.replace(q, p)
            self.assertEqual(c.load(str(p))['state'], 'busy')
            p.write_text('{')
            self.assertIsNone(c.load(str(p)))
            p.write_text('{"state":"idle"}')
            self.assertEqual(c.load(str(p))['state'], 'idle')
            p.unlink()
            self.assertIsNone(c.load(str(p)))

    def test_record_cache_is_bounded(self):
        with tempfile.TemporaryDirectory() as td:
            c = feeder.JSONCache(limit=2)
            for i in range(4):
                p = pathlib.Path(td) / str(i)
                p.write_text('{}')
                c.load(str(p))
            self.assertEqual(len(c.entries), 2)

    def test_snapshot_heartbeat_and_changes_keep_both_outputs_fresh(self):
        with tempfile.TemporaryDirectory() as td, patch.object(feeder, 'DATA', td):
            now = [0.0]
            w = feeder.SnapshotWriter(clock=lambda: now[0])
            dirs = [td + '/work']
            def data(at, state='idle'):
                return {'updatedAt': at, 'agents': [{'id':'a','state':state}]}
            self.assertTrue(w.publish(dirs, data(1)))
            target = pathlib.Path(td) / 'apps/storage/klodik.coworking/install/area.json'
            now[0] = 1
            self.assertFalse(w.publish(dirs, data(2)))
            self.assertEqual(json.loads(target.read_text())['snapshot']['updatedAt'], 1)
            now[0] = 2
            self.assertTrue(w.publish(dirs, data(3, 'busy')))
            now[0] = 6.9
            self.assertFalse(w.publish(dirs, data(4, 'busy')))
            now[0] = 7
            self.assertTrue(w.publish(dirs, data(5, 'busy')))
            self.assertEqual(json.loads(target.read_text())['snapshot'], json.loads(pathlib.Path(td, 'work/.coworking/agents.json').read_text()))
            self.assertTrue(w.publish(dirs, data(6, 'busy'), force=True))

    def test_music_changes_publish_on_next_poll(self):
        with tempfile.TemporaryDirectory() as td, patch.object(feeder, 'DATA', td):
            music = types.SimpleNamespace(state={'locked':True})
            music.snapshot = lambda: dict(music.state)
            w = feeder.SnapshotWriter(clock=lambda: 0)
            d = {'updatedAt':1,'agents':[]}
            self.assertTrue(w.publish([], d, music))
            self.assertFalse(w.publish([], dict(d,updatedAt=2), music))
            music.state = {'locked':False,'track':42}
            self.assertTrue(w.publish([], dict(d,updatedAt=3), music))
            p=pathlib.Path(td,'apps/storage/klodik.coworking/install/area.json')
            self.assertEqual(json.loads(p.read_text())['ym'], music.state)

if __name__ == '__main__': unittest.main()
