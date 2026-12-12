"""Permit only small documentation edits and literal CSS value changes."""
import re
import subprocess as sp
import sys

def git(*args):
    return sp.check_output(['git', *args])

def trivial(base, head):
    paths = git('diff','--no-renames','--name-only','-z',base,head).split(b'\0')[:-1]
    if not 0 < len(paths) <= 4:
        return False
    total = 0
    for raw in paths:
        path = raw.decode()
        if path not in ('README.md','CHANGELOG.md','src/app.css','src/lib/shared/components/editor/editor.css'):
            return False
        for rev in (base,head):
            if not git('ls-tree',rev,'--',path).startswith(b'100644 blob '):
                return False
        diff = git('diff','--no-ext-diff','--unified=0',base,head,'--',path)
        lines = [s[1:].strip() for s in diff.splitlines()[4:] if s.startswith((b'+',b'-'))]
        total += len(lines)
        if path.endswith('.css') and (not lines or not all(re.fullmatch(
            rb'(?:color|background-color|font-size|font-weight|line-height|border-radius|gap|padding|margin):\s*(?:#[a-fA-F0-9]{3,8}|[0-9.]+(?:px|rem|em|%)?);',s
        ) for s in lines)):
            return False
    return 0 < total <= 60

if __name__ == '__main__':
    sys.exit(0 if trivial(*sys.argv[1:]) else 1)
