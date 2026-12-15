# -*- coding: utf-8 -*-
"""把 classes.dex 加入 aapt2 生成的 APK（保持已有资源条目不变）。用法：python zip_add_dex.py base.apk classes.dex out.apk"""
import sys
import zipfile

src, dex, out = sys.argv[1:4]
with zipfile.ZipFile(src) as zin:
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as zout:
        for item in zin.infolist():
            zout.writestr(item, zin.read(item.filename))
        zout.write(dex, "classes.dex")
print("added classes.dex ->", out)
