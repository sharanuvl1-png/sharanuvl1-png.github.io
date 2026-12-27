"""Build Raasta Maps' built-in list of Indian cities, towns and city areas from OpenStreetMap.

Writes maps/data/places.json: {"built": date, "p": [[name, lat, lng, kind, "other names|..."], ...]}
The app matches searches against it with spelling forgiveness, so a misspelt place is still found
when the online search services are slow or strict. Run by .github/workflows/raasta-places.yml.
"""
import json, os, time, urllib.parse, urllib.request

OUT = os.path.join(os.path.dirname(__file__), '..', 'data', 'places.json')
SERVERS = ['https://overpass-api.de/api/interpreter', 'https://overpass.kumi.systems/api/interpreter']
Q = ('[out:json][timeout:600];area["ISO3166-1"="IN"][admin_level=2]->.in;'
     '(node["place"~"^(city|town|suburb)$"](area.in);'
     'nwr["tourism"~"^(attraction|viewpoint|theme_park|zoo|museum)$"]["wikidata"](area.in);'
     'node["tourism"~"^(attraction|viewpoint)$"]["name:en"](area.in);'
     'node["natural"~"^(peak|hill)$"]["wikidata"](area.in);'
     'nwr["leisure"~"^(park|nature_reserve)$"]["wikidata"](area.in);'
     'nwr["waterway"="waterfall"]["name"](area.in);node["natural"="waterfall"]["name"](area.in);'
     'nwr["natural"~"^(beach|water)$"]["wikidata"](area.in);'
     'nwr["amenity"="place_of_worship"]["wikidata"](area.in););out tags center;')
KIND = {'city': 'c', 'town': 't', 'suburb': 's'}

def query(q):
    data = urllib.parse.urlencode({'data': q}).encode()
    for attempt in range(6):
        url = SERVERS[attempt % len(SERVERS)]
        try:
            req = urllib.request.Request(url, data=data, headers={'User-Agent': 'raasta-maps-places/1.0 (github.com/sharanuvl1-png)'})
            with urllib.request.urlopen(req, timeout=700) as r:
                return json.load(r)
        except Exception as e:
            print('retry', attempt + 1, url, str(e)[:100], flush=True)
            time.sleep(30)
    raise RuntimeError('all servers failed')

def main():
    d = query(Q)
    out, seen = [], set()
    for e in d['elements']:
        t = e.get('tags', {})
        name = t.get('name:en') or t.get('name')
        if not name or not name.isascii(): name = t.get('name:en') or t.get('int_name')
        if not name: continue
        lat, lng = e.get('lat', e.get('center', {}).get('lat')), e.get('lon', e.get('center', {}).get('lon'))
        if lat is None: continue
        kind = KIND.get(t.get('place'), 'p')
        key = (name.lower(), round(lat, 2), round(lng, 2))
        if key in seen: continue
        seen.add(key)
        alts = {t.get(k) for k in ('name', 'old_name', 'alt_name', 'official_name', 'old_name:en', 'alt_name:en', 'short_name') if t.get(k)}
        alts = sorted(a for s in alts for a in s.split(';') if a.isascii() and a.lower() != name.lower())
        out.append([name, round(lat, 4), round(lng, 4), kind, '|'.join(alts)])
    rank = {'c': 0, 't': 1, 's': 2, 'p': 3}
    out.sort(key=lambda r: rank[r[3]])
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with open(OUT, 'w') as f:
        json.dump({'built': time.strftime('%Y-%m-%d'), 'p': out}, f, separators=(',', ':'), ensure_ascii=False)
    print(len(out), 'places', os.path.getsize(OUT) // 1024, 'KB')

if __name__ == '__main__':
    main()
