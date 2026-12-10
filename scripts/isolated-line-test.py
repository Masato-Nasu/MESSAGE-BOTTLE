"""Prompt locally, never print or pass credentials via command-line arguments."""
import getpass
import json
import re
import subprocess
import sys
from pathlib import Path

def main():
    if not sys.stdin.isatty(): raise SystemExit('STOP: Interactive terminal required')
    print('This test uses a disposable local D1 database and a synthetic letter.')
    print('OpenAI is mocked. Exactly one real LINE push is attempted, using one message quota.')
    print('Use only your own LINE user ID and the existing MESSAGE BOTTLE channel token.')
    print('Do not issue/revoke a token for this test. Do not paste credentials into chat.')
    user = getpass.getpass('Your own LINE user ID: ').strip()
    token = getpass.getpass('Existing LINE channel access token: ').strip()
    if not re.fullmatch(r'U[a-fA-F0-9]{32}',user) or not re.fullmatch(r'[!-~]{16,2048}',token):
        raise SystemExit('STOP: Invalid local input')
    if input('Type SEND TO MY OWN LINE to authorize one message: ')!='SEND TO MY OWN LINE':
        raise SystemExit('STOP: Not authorized')
    root=Path(__file__).resolve().parents[1]
    result=subprocess.run(['node','scripts/isolated-line-test.mjs','--real'],cwd=root,
        input=json.dumps({'recipient':user,'token':token,'confirm':True}),capture_output=True,text=True)
    # Never echo subprocess error bodies, diagnostic objects or credentials.
    lines=result.stdout.splitlines()
    for line in lines:
        if re.fullmatch(r'LINE_HTTP_STATUS=[0-9]{1,3}',line): print(line)
    if result.returncode==0 and 'ISOLATED_REAL_LINE_ACCEPTED' in lines:
        print('ISOLATED_REAL_LINE_ACCEPTED')
        print('Confirm actual arrival on your LINE separately.')
    else:
        raise SystemExit('ISOLATED_TEST_FAILED; do not repeat automatically or disclose credentials')

if __name__=='__main__': main()
