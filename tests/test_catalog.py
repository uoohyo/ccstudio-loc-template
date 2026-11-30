import importlib.util
import json
import tempfile
import unittest
from pathlib import Path

spec = importlib.util.spec_from_file_location('catalog', Path(__file__).resolve().parents[1] / 'tools/catalog.py')
catalog = importlib.util.module_from_spec(spec)
spec.loader.exec_module(catalog)


class CatalogTests(unittest.TestCase):
    def test_duplicate_keys_rejected(self):
        with self.assertRaises(ValueError):
            json.loads('{"a":1,"a":2}', object_pairs_hook=catalog.unique)

    def test_flattened_collision_rejected(self):
        for data in [{'a/b':'one', 'a':{'b':'two'}}, {'a':{'b':'two'}, 'a/b':'one'}]:
            with self.assertRaises(ValueError):
                catalog.flatten(data)

    def test_theia_namespace_is_preserved(self):
        actual = catalog.theia_pack({'theia': {'menu': {'nested/key': 'Hello'}}, 'plain': 'Unrepresentable'})
        self.assertEqual(actual['contents'], {'menu': {'nested/key': 'Hello'}})

    def test_placeholder_order_may_change(self):
        self.assertEqual(catalog.validate_translation({'x':'{0} to {1}'}, {'x':'{1}에서 {0}'}, 'test'), (1,1))

    def test_placeholder_loss_rejected(self):
        with self.assertRaises(ValueError):
            catalog.validate_translation({'x':'{0} to {1}'}, {'x':'{0}'}, 'test')

    def test_unknown_key_rejected(self):
        with self.assertRaises(ValueError):
            catalog.validate_translation({'x':'hello'}, {'y':'안녕'}, 'test')

    def test_partial_translation_falls_back(self):
        self.assertEqual(catalog.validate_translation({'x':'Hello','y':'World'}, {'x':'안녕'}, 'test'), (1,2))

    def test_nonempty_output_preserved(self):
        from argparse import Namespace
        with tempfile.TemporaryDirectory() as directory:
            output=Path(directory)
            original=output/'existing.txt'
            original.write_text('keep')
            with self.assertRaises(ValueError):
                catalog.initialize(Namespace(output=output))
            self.assertEqual(original.read_text(), 'keep')


if __name__ == '__main__':
    unittest.main()
