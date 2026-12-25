"""Bundle the declared site files and the Pages gateway for direct upload."""
import pathlib, shutil, zipfile, os
from pathlib import Path
folder=Path(__file__).resolve().parent
os.chdir(folder)
source=folder.parent/'build'
dest=folder/'public'
dest.mkdir(exist_ok=True)
assert dest.resolve()==dest
files=[f.relative_to(source) for f in source.rglob('*') if f.is_file()]
assert len(files)==24 and Path('index.html') in files
for name in files:
    target=dest/name
    assert target.resolve()==target and (source/name).resolve()==source/name
    target.parent.mkdir(exist_ok=True,parents=True)
    shutil.copyfile(source/name,target)
shutil.copyfile('gateway.mjs',dest/'_worker.js')
(dest/'_routes.json').write_text('{"version":1,"include":["/api/*","/healthz","/_move","/_worker.js","/_routes.json"],"exclude":[]}')
files.extend(map(Path,['_worker.js','_routes.json']))
assert set(files)=={f.relative_to(dest) for f in dest.rglob('*') if f.is_file()}
out=folder.parent/'.cf-test'/'xmas-tree.zip'
out.parent.mkdir(exist_ok=True)
with zipfile.ZipFile(out,'w',compression=zipfile.ZIP_DEFLATED) as z:
    for name in files:
        data=(dest/name).read_bytes()
        assert not any(marker in data.lower() for marker in (b'.workers.dev',b'/users/',b'railway.app',b'#manage=',b'authorization: bearer'))
        z.writestr(str(name),data)
print(len(files),'name-free files ready')
