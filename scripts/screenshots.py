"""Screenshots of all main screens at 390/768/1280/1440 + JS/API error collection.
Usage: python3 scripts/screenshots.py [BASE] [OUT_DIR]   (server with demo data must be running; synthetic data only)
"""
import asyncio, sys, os, json
from playwright.async_api import async_playwright

B = sys.argv[1] if len(sys.argv) > 1 else 'http://127.0.0.1:8080'
OUT = sys.argv[2] if len(sys.argv) > 2 else 'docs/screenshots'
PW = 'tura-demo-2026'
NEWPW = ['Semya-Demo-2027-x']  # synthetic demo only
CHANGED = {}
WIDTHS = [390, 768, 1280, 1440]
DESK = [('owner', 'owner@tura.test', [
    ('01-dashboard', '/'), ('02-crm', '/crm'), ('03-patients', '/patients'), ('05-dispatch', '/dispatch'), ('06-marketplace', '/marketplace'),
    ('07-retention', '/retention'), ('08-quality', '/quality'), ('09-finance-pnl', '/finance/pnl'), ('10-finance-cash', '/finance/cash'),
    ('11-finance-budget', '/finance/budget'), ('12-finance-centers', '/finance/centers'), ('13-units', '/units'), ('14-connect', '/partners'),
    ('15-settings', '/settings'), ('16-account', '/account')])]
MOBILE = [('instructor', 'instructor1@tura.test', [('20-pro-today', '/pro/today'), ('21-pro-patients', '/pro/patients'), ('22-pro-offers', '/pro/offers'), ('23-pro-money', '/pro/money'), ('24-pro-profile', '/pro/profile')]),
          ('family', 'family@tura.test', [('30-family-home', '/family/home'), ('31-family-schedule', '/family/schedule'), ('32-family-progress', '/family/progress'), ('33-family-docs', '/family/documents'), ('34-family-support', '/family/support')]),
          ('partner', 'neurologist@partner.test', [('40-partner-portal', '/partner')])]

async def login(ctx, email, issues):
    p = await ctx.new_page()
    p.on('pageerror', lambda e: issues.append(f'JS {email}: {e}'))
    p.on('console', lambda m: m.type == 'error' and '401' not in m.text and issues.append(f'console {email}: {m.text}'))
    p.on('response', lambda r: r.status >= 400 and '/api/' in r.url and not r.url.endswith('/auth/me') and issues.append(f'HTTP {r.status} {email}: {r.url}'))
    await p.goto(B + '/')
    await p.fill('input[autocomplete=username]', email); await p.fill('input[type=password]', CHANGED.get(email, PW))
    await p.click('button.primary'); await p.wait_for_timeout(1200)
    if email not in CHANGED and await p.query_selector('input[autocomplete=username]'):  # password already changed in an earlier run
        CHANGED[email] = NEWPW[0]; await p.fill('input[type=password]', NEWPW[0]); await p.click('button.primary'); await p.wait_for_timeout(1200)
    if await p.query_selector('text=Смените временный пароль'):  # staff-created family account: first-login password change
        pws = await p.query_selector_all('input[type=password]')
        await pws[0].fill(PW); await pws[1].fill(NEWPW[0]); await pws[2].fill(NEWPW[0])
        await p.click('button.primary'); await p.wait_for_timeout(1200)
        CHANGED[email] = NEWPW[0]
    return p

async def shot(p, path, name, w):
    await p.goto(B + '/#' + path); await p.wait_for_timeout(1100)
    # horizontal overflow check (layout must fit the viewport)
    ow = await p.evaluate('document.documentElement.scrollWidth - window.innerWidth')
    await p.screenshot(path=f'{OUT}/{name}-{w}.png', full_page=True)
    return ow

async def main():
    os.makedirs(OUT, exist_ok=True)
    issues, overflow = [], []
    async with async_playwright() as pw:
        b = await pw.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
        for role, email, screens in DESK + MOBILE:
            for w in WIDTHS:
                if role != 'owner' and w > 768: continue  # mobile-first cabinets: phone + tablet
                ctx = await b.new_context(viewport={'width': w, 'height': 900 if w > 768 else 844}, is_mobile=w <= 768, device_scale_factor=1)
                p = await login(ctx, email, issues)
                for name, path in screens:
                    ow = await shot(p, path, name, w)
                    if ow > 2: overflow.append(f'{name}@{w}: +{ow}px')
                if role == 'owner':  # patient card + drill-down
                    await p.goto(B + '/#/patients'); await p.wait_for_timeout(800)
                    rows = await p.query_selector_all('tr.click')
                    if rows: await rows[0].click(); await p.wait_for_timeout(1000); await p.screenshot(path=f'{OUT}/04-patient-card-{w}.png', full_page=True)
                if role == 'instructor':
                    await p.goto(B + '/#/pro/today'); await p.wait_for_timeout(900)
                    item = await p.query_selector('.list-item >> nth=0')
                    if item: await item.click(); await p.wait_for_timeout(1100); await p.screenshot(path=f'{OUT}/25-pro-report-{w}.png', full_page=True)
                await ctx.close()
        await b.close()
    json.dump({'issues': issues, 'overflow': overflow}, open(f'{OUT}/_report.json', 'w'), ensure_ascii=False, indent=1)
    print('ISSUES', len(issues)); [print(' ', i) for i in issues[:40]]
    print('OVERFLOW', overflow)

asyncio.run(main())
