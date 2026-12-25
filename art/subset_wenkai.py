"""Self-host the regular web subset of LXGW WenKai 1.530 (SIL OFL)."""
from pathlib import Path
from fontTools import subset
from hashlib import sha256
import sys,shutil
source=Path(sys.argv[1])
assert sha256(source.read_bytes()).hexdigest()=='2d73eea94ad808999d90c0000c239a84a33b09d4bc6ab6c5b8bbf1eda8a7fc8b'
site=Path(__file__).resolve().parents[1]/"public"
text=(site/'locale.js').read_text()
# The most frequently used GB2312 characters cover names and handwritten wishes.
chars={ord(c) for c in text if ord(c)>=0x2E80}
for row in range(0xB0,0xD8):
    for cell in range(0xA1,0xFF):
        chars.update(map(ord,bytes([row,cell]).decode("gb2312",errors="ignore")))
chars.update(range(0x3000,0x3040))
chars.update(range(0xFF01,0xFF60))
options=subset.Options()
options.flavor="woff2"
options.name_IDs=["*"]
options.name_languages=["*"]
font=subset.load_font(str(source),options)
worker=subset.Subsetter(options=options)
worker.populate(unicodes=chars)
worker.subset(font)
dest=site/'assets/wenkai.woff2'
subset.save_font(font,str(dest),options)
shutil.copyfile(source.parent/'OFL.txt',site/'assets/WenKai-OFL.txt')
print("Chinese web subset",dest.stat().st_size)
