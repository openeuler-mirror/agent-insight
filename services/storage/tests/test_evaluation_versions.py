import copy
import hashlib
import json
import unittest

from services.storage.control import Conflict
from services.storage.evaluation_versions import EvaluationVersions
from services.storage.iam import Forbidden
from services.storage.tests import test_datasets as fixtures


def version(record):
    text = json.dumps(record, ensure_ascii=False, sort_keys=True, separators=(',', ':'))
    return dict(contentJson=text,contentHash=hashlib.sha256(text.encode()).hexdigest())


class EvaluationVersionTests(unittest.TestCase):
    def setUp(self):
        self.fixture = fixtures.DatasetTests()
        self.fixture.setUp()
        self.addCleanup(self.fixture.doCleanups)
        self.versions = EvaluationVersions(self.fixture.control)

    def test_draft_publish_is_atomic_with_native_release_and_frozen_read(self):
        item = fixtures.record()
        saved = self.fixture.save(item)
        def invoke(action, **fields):
            return self.versions.dispatch(self.fixture.token, 'w', dict(kind='dataset',businessId=item['id'],
                sourceRelease=saved['release_id'],user='alice',action=action,**fields))
        published = invoke('ensure',version=version(item))
        draft = invoke('draft-create')['draft']
        edited = copy.deepcopy(item)
        edited['cases'][0]['expectedOutput']='second'
        updated = invoke('draft-save',revision=draft['revision'],contentJson=version(edited)['contentJson'])['draft']
        with self.assertRaises(Conflict):
            invoke('publish',revision=draft['revision'],dataset=edited,version=version(edited))
        self.assertEqual(self.fixture.service().get(self.fixture.token,'w','dataset')['dataset']['cases'],item['cases'])
        self.assertEqual(invoke('publish',revision=updated['revision'],dataset=edited,version=version(edited))['version']['version'],2)
        view=invoke('view',versionId=published['version']['id'])
        self.assertIsNone(view['draft'])
        self.assertEqual(view['selectedVersion']['content']['cases'],item['cases'])
        self.assertEqual(self.fixture.service().get(self.fixture.token,'w','dataset')['dataset']['cases'],edited['cases'])
        with self.assertRaises(Forbidden):
            self.versions.dispatch(self.fixture.bob,'w',dict(kind='dataset',businessId='dataset',action='view',user='bob'))

    def test_first_view_after_three_native_saves_preserves_middle_version_and_archive(self):
        fixture = self.fixture
        releases = []
        for number in range(3):
            item = fixtures.record(name=f'edition-{number}')
            saved = fixture.save(item,key=str(number),expected_revision=number or None)
            releases.append(saved['release_id'])

        def request(action, **params):
            return self.versions.dispatch(fixture.token,'w',dict(kind='dataset',businessId='dataset',
                user='alice',sourceRelease=releases[-1],action=action,**params))
        self.assertEqual(request('history'),releases)
        for number, release in enumerate(releases):
            content = request('historical-content',historicalRelease=release)
            self.assertEqual(content['name'],f'edition-{number}')
            request('ensure',historicalRelease=release,version=version(content))
        self.assertEqual(request('history'),[])
        rows = request('view')['versions']
        self.assertEqual(len(rows),3)
        self.assertEqual(request('view',versionId=rows[1]['id'])['selectedVersion']['content']['name'],'edition-1')
        fixture.service().remove(fixture.token,'w','dataset',operation_key='remove',expected_revision=3)
        self.assertTrue(request('view')['head']['archived'])
