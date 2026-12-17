import re, shutil, tempfile, unittest
from runtime_sbom import *


class Inventory(unittest.TestCase):
    def test_closure(self):
        with tempfile.TemporaryDirectory() as d:
            root=Path(d)
            (root/'bin').mkdir()
            exe=Path('/bin/true')
            dest=root/'bin/postgrest'
            shutil.copy(exe,dest)
            for path in re.findall(r'(/[^ ]+) \(0x',subprocess.check_output(['ldd',str(exe)],text=True)):
                target=root/path[1:]
                target.parent.mkdir(parents=True,exist_ok=True)
                shutil.copy(path,target)
            sample=lambda src: ('fixture','1')
            self.assertTrue(inventory(root,exe,sha(exe),sample)['components'])
            if 'ID=ubuntu' in Path('/etc/os-release').read_text().splitlines():
                self.assertIn('libc6',[x['name'] for x in inventory(root,exe,sha(exe))['components']])
            target.write_bytes(b'changed')
            with self.assertRaisesRegex(ValueError,'Unverified runtime'):
                inventory(root,exe,sha(exe),sample)
            with self.assertRaisesRegex(ValueError,'Wrong binary'):
                inventory(root,exe,'a'*64,sample)
