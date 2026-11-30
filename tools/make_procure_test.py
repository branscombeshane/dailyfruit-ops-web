#!/usr/bin/env python3
"""Build procure-test/index.html: the live Procurement page (branscombeshane/DailyFruitProcure index.html) pointed at the
new Supabase server, for checking before the switch. Usage: python3 -I tools/make_procure_test.py <path to DailyFruitProcure/index.html>
Changes only: API_URL, icons loaded from procure.dailyfruit.co.za, no manifest (not installable), a red TEST strip, noindex."""
import re, sys, os
src = open(sys.argv[1], encoding='utf-8').read()
NEW_API = 'https://cswxhdjnpnnfidouhcpd.supabase.co/functions/v1/procure'
def one(pattern, repl, s, flags=0):
    out, n = re.subn(pattern, repl, s, count=1, flags=flags)
    if n != 1: raise SystemExit('pattern not found: ' + pattern)
    return out
s = one(r'const API_URL = "[^"]*";', 'const API_URL = "' + NEW_API + '"; // TEST COPY: new Supabase server', src)
s = s.replace('"icons/', '"https://procure.dailyfruit.co.za/icons/')
s = one(r'\s*<link rel="manifest" href="manifest.json">', '', s)
s = one(r'<title>[^<]*</title>', '<title>TEST - Procurement (new server)</title>\n<meta name="robots" content="noindex, nofollow">', s)
s = one(r'<body>', '<body>\n<div style="position:fixed;top:0;left:0;right:0;z-index:99999;background:#c62828;color:#fff;font:600 12px/20px sans-serif;'
        'text-align:center;pointer-events:none;">TEST COPY on the new server - changes here do not reach the live Procurement app</div>', s)
os.makedirs('procure-test', exist_ok=True)
open('procure-test/index.html', 'w', encoding='utf-8').write(s)
print('procure-test/index.html written,', len(s), 'bytes')
