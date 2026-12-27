"""Build Raasta Maps' offline speed breaker and toll plaza data for India from OpenStreetMap.

Writes maps/data/hz/<lat>_<lon>.json for every 1-degree cell with data:
  {"b": [[lat, lng], ...], "t": [[lat, lng, "name"], ...]}
and maps/data/hz/index.json listing the cells. Run by .github/workflows/raasta-hazards.yml.
"""
import json, os, sys, time, urllib.parse, urllib.request

OUT = os.path.join(os.path.dirname(__file__), '..', 'data', 'hz')
SERVERS = ['https://overpass-api.de/api/interpreter', 'https://overpass.kumi.systems/api/interpreter',
           'https://maps.mail.ru/osm/tools/overpass/api/interpreter']
# Rough outline of India (lon, lat) to skip cells that are only sea or other countries.
INDIA = [(68.2,23.7),(70.2,20.9),(72.8,19.0),(73.5,15.8),(74.9,12.8),(76.3,9.5),(77.5,8.1),(78.2,8.9),(79.9,10.3),(80.3,13.3),(80.1,15.9),(82.3,16.6),(84.9,19.3),(86.9,20.8),(88.2,21.7),(89.0,22.0),(88.6,26.3),(92.0,26.8),(94.6,27.6),(97.3,28.2),(96.1,29.4),(91.6,27.8),(88.8,27.3),(88.1,26.8),(85.8,26.6),(80.9,28.6),(79.1,30.9),(78.8,32.5),(79.8,35.5),(77.8,35.5),(74.4,34.8),(73.9,33.7),(74.6,32.0),(75.4,30.3),(73.4,29.0),(71.0,27.9),(69.5,26.7),(70.6,25.0)]
EXTRA = [(92.0, 6.0, 94.0, 14.0)]  # Andaman and Nicobar (lon/lat box), outside the outline

def inside(x, y):
    c = False
    for i in range(len(INDIA)):
        x1, y1 = INDIA[i]; x2, y2 = INDIA[i - 1]
        if (y1 > y) != (y2 > y) and x < (x2 - x1) * (y - y1) / (y2 - y1) + x1: c = not c
    return c or any(a <= x <= c2 and b <= y <= d for a, b, c2, d in EXTRA)

def cell_near_india(lat, lon):
    return any(inside(lon + dx, lat + dy) for dx in (0, .25, .5, .75, 1) for dy in (0, .25, .5, .75, 1))

def query(q):
    data = urllib.parse.urlencode({'data': q}).encode()
    for attempt in range(6):
        url = SERVERS[attempt % len(SERVERS)]
        try:
            req = urllib.request.Request(url, data=data, headers={'User-Agent': 'raasta-maps-hazards/1.0 (github.com/sharanuvl1-png)'})
            with urllib.request.urlopen(req, timeout=180) as r:
                return json.load(r)
        except Exception as e:
            print('  retry', attempt + 1, url.split('/')[2], str(e)[:80], flush=True)
            time.sleep(10 + attempt * 10)
    raise RuntimeError('all servers failed')

def write_index(index, failed, empty):
    with open(os.path.join(OUT, 'index.json'), 'w') as f:
        json.dump({'built': time.strftime('%Y-%m-%d'), 'cells': index, 'failed': failed, 'empty': sorted(empty)}, f, separators=(',', ':'))

def main():
    os.makedirs(OUT, exist_ok=True)
    only = sys.argv[1:]  # optional "lat_lon" cells for a quick test
    cells = [(lat, lon) for lat in range(6, 37) for lon in range(68, 98) if cell_near_india(lat, lon)]
    if only: cells = [tuple(map(int, c.split('_'))) for c in only]
    # Keep what earlier runs got, and do the cells they missed or failed first, so a run cut short
    # by the time limit still fills the gaps.
    try: prev = json.load(open(os.path.join(OUT, 'index.json')))
    except Exception: prev = {}
    index, empty = dict(prev.get('cells', {})), set(prev.get('empty', []))
    done = set(index) | empty
    if not only: cells.sort(key=lambda c: f'{c[0]}_{c[1]}' in done)
    print(len(cells), 'cells,', len([c for c in cells if f'{c[0]}_{c[1]}' not in done]), 'not done yet', flush=True)
    failed = []
    for n, (lat, lon) in enumerate(cells):
        bb = f'{lat},{lon},{lat + 1},{lon + 1}'
        q = (f'[out:json][timeout:170];(node["traffic_calming"~"^(bump|hump|table|cushion|rumble_strip|dip|yes)$"]({bb});'
             f'node["barrier"="toll_booth"]({bb});way["barrier"="toll_booth"]({bb}););out center tags;')
        try: d = query(q)
        except Exception:
            failed.append(f'{lat}_{lon}'); continue
        b, t = [], []
        for e in d['elements']:
            la, lo = e.get('lat', e.get('center', {}).get('lat')), e.get('lon', e.get('center', {}).get('lon'))
            if la is None: continue
            if e.get('tags', {}).get('barrier') == 'toll_booth': t.append([round(la, 5), round(lo, 5), e['tags'].get('name', '')])
            else: b.append([round(la, 5), round(lo, 5)])
        path = os.path.join(OUT, f'{lat}_{lon}.json')
        if b or t:
            with open(path, 'w') as f: json.dump({'b': b, 't': t}, f, separators=(',', ':'))
            index[f'{lat}_{lon}'] = [len(b), len(t)]; empty.discard(f'{lat}_{lon}')
        else:
            index.pop(f'{lat}_{lon}', None); empty.add(f'{lat}_{lon}')
            if os.path.exists(path): os.remove(path)
        print(f'{n + 1}/{len(cells)} {lat}_{lon}: {len(b)} bumps, {len(t)} tolls', flush=True)
        if not only: write_index(index, failed, empty)  # after every cell, so a run cut short still leaves usable data
        time.sleep(2)
    if not only: write_index(index, failed, empty)
    print('done; failed cells:', failed)

if __name__ == '__main__':
    main()
