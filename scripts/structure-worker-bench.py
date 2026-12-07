"""Offline acceptance for the shipped browser Workers. Requires Pillow and Playwright."""
import argparse
import base64
import hashlib
import json
from pathlib import Path
from statistics import median

from PIL import Image
from playwright.sync_api import sync_playwright

parser = argparse.ArgumentParser()
parser.add_argument('--out', type=Path, default=Path('output/core-0.6.0-acceptance'))
parser.add_argument('--browser', choices=['edge', 'firefox', 'chromium'], default='edge')
parser.add_argument('--executable', help='Optional local browser executable')
parser.add_argument('--runs', type=int, default=3)
args = parser.parse_args()
if args.runs < 1:
    parser.error('--runs must be positive')
metrics = json.loads((args.out / 'metrics.json').read_text(encoding='utf8'))
bundles = [('classic', Path('minitool-dist/assets/algo.worker.js')), ('module', Path('webapp/app/algo.worker.mjs'))]
run_js = """async ({subject, size, palette, requestId}) => {
  const image = window.sources[subject];
  const data = new Uint8ClampedArray(image.data);
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('Worker timeout')), 30000);
    const start = performance.now();
    let ticks = 0;
    const timer = setInterval(() => ticks++, 16);
    window.ww.onerror = e => reject(new Error(e.message));
    window.ww.onmessage = e => {
      const m = e.data;
      if (m.requestId !== requestId || m.type === 'progress') return;
      clearTimeout(timeout); clearInterval(timer);
      if (m.type !== 'done') return reject(new Error(m.message || m.type));
      resolve({ms:m.elapsedMs, wallMs:Math.round(performance.now()-start), ticks,
        grid:JSON.stringify(m.grid), version:m.algorithmVersion});
    };
    window.ww.postMessage({type:'generate',requestId,img:{data,width:image.width,height:image.height},
      params:{board:size+'x'+size,quality:'standard',palette,scene:'illustration',composition:{mode:'contain'}}},[data.buffer]);
  });
}"""
report = {'offline': True, 'runs': args.runs,
          'timing': 'ms is generation inside the worker; wallMs includes structured clone and messaging. Main-thread timer ticks every 16 ms.',
          'bundles': []}
with sync_playwright() as play:
    browser = (play.firefox.launch(executable_path=args.executable) if args.browser == 'firefox' else
               play.chromium.launch(executable_path=args.executable, channel='msedge' if args.browser == 'edge' else None))
    report['browser'] = args.browser + ' ' + browser.version
    context = browser.new_context()
    # Module Workers need a document origin. Fulfill the sole navigation
    # from memory; block all other network requests throughout the run.
    context.route('**/*', lambda route: route.fulfill(status=200, content_type='text/html', body='<!doctype html>')
                  if route.request.url == 'https://mirrorpin.test/' else route.abort())
    page = context.new_page()
    page.goto('https://mirrorpin.test/')
    context.set_offline(True)
    for name, path in [('mecha', args.out / 'mecha-source.png'), ('q13', Path('docs/assets/q13-source.png')),
                       ('mecha-4x', args.out / 'mecha-source.png')]:
        image = Image.open(path).convert('RGBA')
        if name == 'mecha-4x':
            image = image.resize((image.width * 4, image.height * 4), Image.Resampling.NEAREST)
        page.evaluate("""({name, raw, width, height}) => {
          window.sources ??= {};
          window.sources[name] = {width,height,data:Uint8Array.from(atob(raw), c => c.charCodeAt(0))};
        }""", dict(name=name, raw=base64.b64encode(image.tobytes()).decode(), width=image.width, height=image.height))
    for kind, bundle in bundles:
        page.evaluate("""({source,kind}) => {
          const url = URL.createObjectURL(new Blob([source], {type:'text/javascript'}));
          window.ww = new Worker(url, {type:kind}); window.workerUrl = url;
        }""", dict(source=bundle.read_text(encoding='utf8'), kind=kind))
        results = []
        for case in metrics['cases'] + metrics['stress']:
            subject, size, palette = (case[k] for k in ('subject', 'size', 'palette'))
            expected = case['versions'][-1]
            records = []
            for run in range(args.runs):
                out = page.evaluate(run_js, dict(subject=subject, size=size, palette=palette, requestId=str(run)))
                sha = hashlib.sha256(out.pop('grid').encode()).hexdigest()
                assert sha == expected['gridSha256'], (kind, subject, size, palette, sha)
                assert out.pop('version') == expected['version']
                records.append(out)
            result = dict(subject=subject, size=size, palette=palette, medianMs=median(r['ms'] for r in records),
                          gridSha256=expected['gridSha256'], runs=records)
            results.append(result)
            print(kind, subject, size, palette, result['medianMs'], flush=True)
        report['bundles'].append(dict(kind=kind, sha256=hashlib.sha256(bundle.read_bytes()).hexdigest(), results=results))
        page.evaluate('() => { window.ww.terminate(); URL.revokeObjectURL(window.workerUrl); }')
    context.close()
    browser.close()
(args.out / ('worker-' + args.browser + '.json')).write_text(json.dumps(report, indent=2) + '\n', encoding='utf8')
# The comparison report also carries timings alongside each measured grid.
metrics['definitions']['worker'] = 'Per shipped bundle: median and range of Worker generation milliseconds in an offline browser. Each run must reproduce the Node grid SHA-256.'
metrics.setdefault('workerEnvironments', {})[args.browser] = {
    'browser': report['browser'], 'offline': True, 'runs': args.runs,
    'bundles': {bundle['kind']: bundle['sha256'] for bundle in report['bundles']},
}
for case in metrics['cases'] + metrics['stress']:
    measurements = {}
    for bundle in report['bundles']:
        row = next(r for r in bundle['results'] if (r['subject'], r['size'], r['palette']) ==
                   (case['subject'], case['size'], case['palette']))
        times = [run['ms'] for run in row['runs']]
        measurements[bundle['kind']] = dict(medianMs=row['medianMs'], minMs=min(times), maxMs=max(times))
    case['versions'][-1].setdefault('worker', {})[args.browser] = measurements
updated = args.out / 'metrics.json.tmp'
updated.write_text(json.dumps(metrics, indent=2, ensure_ascii=False) + '\n', encoding='utf8')
updated.replace(args.out / 'metrics.json')
