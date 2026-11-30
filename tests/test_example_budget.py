import contextlib
import io
import json
from pathlib import Path
import struct
import tempfile
import unittest

from scripts.check_example_budget import check, IMAGE_LIMIT, MODEL_LIMIT, POSTER_LIMIT


class ExampleBudgetTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        for name in ('local', 'saas', 'commerce'):
            folder = self.root / 'docs/examples' / name
            (folder / 'models').mkdir(parents=True)
            (folder / 'config.js').write_text("export const CONFIG = { modelUrl: 'models/model.glb' };")
            self.write_model(name, {'asset': {'version': '2.0'}})

    def write_model(self, name, doc):
        chunk = json.dumps(doc).encode()
        chunk += b' ' * (-len(chunk) % 4)
        data = struct.pack('<4sIIII', b'glTF', 2, len(chunk) + 20, len(chunk), 0x4e4f534a) + chunk
        path = self.root / 'docs/examples' / name / 'models/model.glb'
        path.write_bytes(data)
        return path

    def errors(self):
        with contextlib.redirect_stdout(io.StringIO()):
            return check(self.root)

    def test_valid_self_contained_models(self):
        self.assertEqual(self.errors(), [])

    def test_external_texture_cannot_bypass_budget(self):
        self.write_model('local', {'images': [{'uri': 'outside.png'}]})
        self.assertTrue(any('URI' in error for error in self.errors()))

    def test_oversized_model_fails(self):
        path = self.write_model('local', {})
        path.write_bytes(b'x' * (MODEL_LIMIT + 1))
        self.assertTrue(any('exceeds' in error for error in self.errors()))

    def test_missing_referenced_model_fails(self):
        (self.root / 'docs/examples/local/models/model.glb').unlink()
        self.assertTrue(any('does not exist' in error for error in self.errors()))

    def test_unreferenced_model_fails(self):
        (self.root / 'docs/examples/saas/config.js').write_text('export const CONFIG = {};')
        self.assertTrue(any('saas/model.glb: not referenced' in error for error in self.errors()))

    def add_images(self, sizes, name='local'):
        """Give an example a poster page and images of the given byte sizes."""
        folder = self.root / 'docs/examples' / name
        (folder / 'images').mkdir(exist_ok=True)
        for image, size in sizes.items():
            (folder / 'images' / image).write_bytes(b'x' * size)
        (folder / 'index.html').write_text(
            '<img class="hero__poster" src="images/poster.webp" alt="" />'
            '<img src="images/card.webp" alt="" />')

    def test_unreferenced_image_fails(self):
        self.add_images({'poster.webp': 1, 'card.webp': 1, 'orphan.webp': 1})
        self.assertEqual([e for e in self.errors() if 'orphan.webp' not in e], [])
        self.assertTrue(any('orphan.webp: not referenced' in error for error in self.errors()))
        (self.root / 'docs/examples/local/config.js').write_text(
            "export const CONFIG = { modelUrl: 'models/model.glb', image: 'images/orphan.webp' };")
        self.assertEqual(self.errors(), [])

    def test_images_at_their_ceilings_pass(self):
        self.add_images({'poster.webp': POSTER_LIMIT, 'card.webp': IMAGE_LIMIT})
        self.assertEqual(self.errors(), [])

    def test_oversized_image_fails(self):
        self.add_images({'poster.webp': 1, 'card.webp': IMAGE_LIMIT + 1})
        self.assertEqual(len(self.errors()), 1)
        self.assertIn('local/images/card.webp: image is', self.errors()[0])

    def test_poster_gets_the_tighter_ceiling(self):
        self.add_images({'poster.webp': POSTER_LIMIT + 1, 'card.webp': 1})
        self.assertEqual(len(self.errors()), 1)
        self.assertIn('local/images/poster.webp: poster is', self.errors()[0])

    def test_page_without_a_recognisable_poster_fails(self):
        self.add_images({'card.webp': 1})
        (self.root / 'docs/examples/local/index.html').write_text('<img src="images/card.webp" alt="" />')
        self.assertTrue(any('poster ceiling cannot be checked' in error for error in self.errors()))

    def test_missing_poster_file_fails(self):
        self.add_images({'card.webp': 1})
        self.assertTrue(any('poster images/poster.webp does not exist' in error for error in self.errors()))

    def test_master_is_exempt_unless_a_page_loads_it(self):
        self.add_images({'poster.webp': 1, 'card.webp': 1, 'card.jpg': IMAGE_LIMIT + 1})
        (self.root / 'docs/image-optimization.json').write_text(json.dumps(
            [{'source': 'docs/examples/local/images/card.jpg', 'output': 'docs/examples/local/images/card.webp'}]))
        self.assertEqual(self.errors(), [])
        page = self.root / 'docs/examples/local/index.html'
        page.write_text(page.read_text().replace('images/card.webp', 'images/card.jpg'))
        errors = self.errors()
        self.assertTrue(any('card.jpg: a page loads this master' in error for error in errors))

    def test_example_without_models_passes(self):
        (self.root / 'docs/examples/saas/models/model.glb').unlink()
        (self.root / 'docs/examples/saas/config.js').write_text('export const CONFIG = {};')
        self.assertEqual(self.errors(), [])
